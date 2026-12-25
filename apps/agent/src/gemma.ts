import type { FunctionDeclaration, Schema } from '@google/genai';
import type { LlmClientLike, LlmTurnInput, LlmTurnOutput, McpToolDefinition } from './types.js';

const UNSUPPORTED_SCHEMA_KEYS = new Set([
  '$schema',
  'additionalProperties',
  '$id',
  'default',
  'exclusiveMinimum',
  'exclusiveMaximum',
]);

/**
 * Strips JSON Schema keywords rejected by Google AI Studio / Gemma function declarations.
 */
export function cleanSchemaForGenAi(schema: unknown): Schema {
  if (schema === null || typeof schema !== 'object') {
    return { type: 'OBJECT' as Schema['type'] };
  }
  if (Array.isArray(schema)) {
    return schema.map(cleanSchemaForGenAi) as unknown as Schema;
  }

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (UNSUPPORTED_SCHEMA_KEYS.has(key)) continue;
    if (key === 'properties' && value && typeof value === 'object') {
      const props: Record<string, unknown> = {};
      for (const [pKey, pVal] of Object.entries(value as Record<string, unknown>)) {
        props[pKey] = cleanSchemaForGenAi(pVal);
      }
      out.properties = props;
    } else if (key === 'items' && value && typeof value === 'object') {
      out.items = cleanSchemaForGenAi(value);
    } else if (key === 'type' && typeof value === 'string') {
      out.type = value.toUpperCase();
    } else {
      out[key] = value;
    }
  }
  return out as Schema;
}

export function toFunctionDeclarations(tools: McpToolDefinition[]): FunctionDeclaration[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description ?? '',
    parameters: cleanSchemaForGenAi(t.inputSchema),
  }));
}

/** The model could not be reached or did not answer. Its message never holds the API key. */
export class ModelUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelUnavailableError';
  }
}

/** Removes API keys from text that goes into an error or a log: the model key travels in the request URL. */
export function redactSecrets(text: string, secrets: Array<string | undefined> = []): string {
  let out = text;
  for (const secret of [...secrets, process.env.GEMINI_API_KEY, process.env.GOOGLE_API_KEY]) {
    if (secret) out = out.split(secret).join('[redacted]');
  }
  return out.replace(/([?&]key=)[^&\s"']+/gi, '$1[redacted]');
}

const GENERATE_BUDGET_MS = 45_000;
const ATTEMPT_TIMEOUT_MS = 20_000;
const RETRY_PAUSE_MS = 1000;

type GenerateResponse = {
  candidates?: Array<{
    content?: {
      parts?: Array<Record<string, unknown>>;
    };
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
};

export function createGemmaClient(options?: {
  apiKey?: string;
  model?: string;
  fallbackModel?: string;
  /** For tests: replaces the global fetch, the pause between attempts and the clock. */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): LlmClientLike {
  const apiKey = options?.apiKey ?? process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
  const model = options?.model ?? process.env.GEMMA_MODEL ?? 'gemma-4-31b-it';
  const fallbackRaw =
    options?.fallbackModel ??
    process.env.GEMMA_FALLBACK_MODEL ??
    'gemma-4-26b-a4b-it,gemini-3.1-flash-lite-preview,gemini-3-flash-preview';
  const fallbackModels = fallbackRaw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== model);
  const sleep = options?.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options?.now ?? Date.now;

  if (!apiKey) {
    throw new Error('GEMINI_API_KEY (or GOOGLE_API_KEY) is required for Gemma 4 client.');
  }

  const clean = (text: string) => redactSecrets(text, [apiKey]).slice(0, 300);

  return {
    async generate(input: LlmTurnInput): Promise<LlmTurnOutput> {
      const fetchFn = options?.fetch ?? fetch;
      const modelsToTry = [model, ...fallbackModels];
      let activeModel = model;
      let data: GenerateResponse | undefined;
      let lastFailure = 'no attempt was made';
      const deadline = now() + GENERATE_BUDGET_MS;

      const bodyPayload = JSON.stringify({
        systemInstruction: { parts: [{ text: input.systemInstruction }] },
        contents: input.contents,
        generationConfig: { temperature: 0 },
        ...(input.tools.length > 0
          ? { tools: [{ functionDeclarations: toFunctionDeclarations(input.tools) }] }
          : {}),
      });

      outer: for (const candidateModel of modelsToTry) {
        activeModel = candidateModel;
        for (let attempt = 0; attempt < 2; attempt++) {
          const remaining = deadline - now();
          if (remaining <= 0) break outer;

          // Timeout and 404 (model gone): the same model will not do better, go to the next one.
          let nextModel = false;
          let fatal = false;
          try {
            const res = await fetchFn(
              `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
              {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: bodyPayload,
                signal: AbortSignal.timeout(Math.min(ATTEMPT_TIMEOUT_MS, remaining)),
              },
            );
            if (res.ok) {
              data = (await res.json()) as GenerateResponse;
              break outer;
            }
            const errBody = await res.text().catch(() => '');
            lastFailure = clean(`Google AI Studio ${res.status} (${candidateModel}): ${errBody}`);
            nextModel = res.status === 404;
            fatal = res.status < 500 && res.status !== 429 && res.status !== 404;
          } catch (err) {
            const name = err instanceof Error ? err.name : '';
            const isTimeout = name === 'TimeoutError' || name === 'AbortError';
            const detail = err instanceof Error ? err.message : String(err);
            lastFailure = clean(
              isTimeout ? `timed out (${candidateModel})` : `connection failed (${candidateModel}): ${detail}`,
            );
            nextModel = isTimeout;
          }
          if (fatal) break outer;
          if (nextModel) break;
          if (attempt === 0) {
            const pause = Math.min(RETRY_PAUSE_MS, deadline - now());
            if (pause > 0) await sleep(pause);
          }
        }
      }
      if (!data) {
        throw new ModelUnavailableError(`Model call failed: ${lastFailure}`);
      }

      const rawParts = data.candidates?.[0]?.content?.parts ?? [];
      const functionCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
      const textChunks: string[] = [];

      for (const p of rawParts) {
        if (typeof p.text === 'string') {
          textChunks.push(p.text);
        }
        const fc = p.functionCall as { name?: string; args?: Record<string, unknown> } | undefined;
        if (fc && typeof fc.name === 'string') {
          functionCalls.push({
            name: fc.name,
            args: fc.args ?? {},
          });
        }
      }

      const usageMeta = data.usageMetadata;
      const promptTokens = usageMeta?.promptTokenCount ?? 0;
      const completionTokens = usageMeta?.candidatesTokenCount ?? 0;
      const totalTokens = usageMeta?.totalTokenCount ?? promptTokens + completionTokens;

      return {
        text: textChunks.length > 0 ? textChunks.join('') : undefined,
        functionCalls,
        ...(rawParts.length > 0 ? { rawParts } : {}),
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: totalTokens,
          model: activeModel,
        },
      };
    },
  };
}

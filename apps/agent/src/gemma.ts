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

export function createGemmaClient(options?: {
  apiKey?: string;
  model?: string;
  fallbackModel?: string;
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

  if (!apiKey) {
    throw new Error('GEMINI_API_KEY (or GOOGLE_API_KEY) is required for Gemma 4 client.');
  }

  return {
    async generate(input: LlmTurnInput): Promise<LlmTurnOutput> {
      const modelsToTry = [model, ...fallbackModels];
      let activeModel = model;
      let data:
        | {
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
          }
        | undefined;
      let lastErr: unknown;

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
          try {
            const res = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
              {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: bodyPayload,
                signal: AbortSignal.timeout(20_000),
              },
            );
            if (!res.ok) {
              const errBody = await res.text().catch(() => '');
              const isTransient = res.status === 503 || res.status === 429;
              const err = new Error(`Google AI Studio ${res.status} (${candidateModel}): ${errBody}`);
              if (!isTransient) {
                throw err;
              }
              lastErr = err;
              if (attempt === 0) {
                await new Promise((r) => setTimeout(r, 1000));
              }
              continue;
            }
            data = (await res.json()) as typeof data;
            break outer;
          } catch (err) {
            lastErr = err;
            const msg = err instanceof Error ? err.message : String(err);
            const isTransient = msg.includes('503') || msg.includes('429') || msg.includes('UNAVAILABLE');
            if (!isTransient) {
              throw err;
            }
            if (attempt === 0) {
              await new Promise((r) => setTimeout(r, 1000));
            }
          }
        }
      }
      if (!data) {
        throw lastErr;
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

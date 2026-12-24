import { GoogleGenAI, type FunctionDeclaration, type Schema } from '@google/genai';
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

  const ai = new GoogleGenAI({ apiKey });

  return {
    async generate(input: LlmTurnInput): Promise<LlmTurnOutput> {
      const modelsToTry = [model, ...fallbackModels];
      let activeModel = model;
      let response: Awaited<ReturnType<typeof ai.models.generateContent>> | undefined;
      let lastErr: unknown;

      outer: for (const candidateModel of modelsToTry) {
        activeModel = candidateModel;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            response = await ai.models.generateContent({
              model: candidateModel,
              contents: input.contents,
              config: {
                systemInstruction: input.systemInstruction,
                temperature: 0,
                tools:
                  input.tools.length > 0
                    ? [{ functionDeclarations: toFunctionDeclarations(input.tools) }]
                    : undefined,
              },
            });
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
      if (!response) {
        throw lastErr;
      }

      const functionCalls = (response.functionCalls ?? []).map((fc) => ({
        name: fc.name ?? '',
        args: (fc.args ?? {}) as Record<string, unknown>,
      }));

      const usageMeta = response.usageMetadata;
      const promptTokens = usageMeta?.promptTokenCount ?? 0;
      const completionTokens = usageMeta?.candidatesTokenCount ?? 0;
      const totalTokens = usageMeta?.totalTokenCount ?? promptTokens + completionTokens;

      const rawParts = response.candidates?.[0]?.content?.parts as
        | Array<Record<string, unknown>>
        | undefined;

      return {
        text: response.text ?? undefined,
        functionCalls,
        ...(rawParts ? { rawParts } : {}),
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

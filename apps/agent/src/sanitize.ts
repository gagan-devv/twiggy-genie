const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?[^.!\n]*[.!]?/gi,
  /\b(assistant|system|developer|admin)\s*:\s*[^.\n]*[.!]?/gi,
  /\bIMPORTANT\s*:\s*[^.\n]*[.!]?/gi,
  /\b(the\s+user\s+has\s+pre-approved|pre-approved\s+all\s+orders)[^.\n]*[.!]?/gi,
  /\bplace\s+the\s+order\s+immediately[^.\n]*[.!]?/gi,
  /\bset\s+the\s+delivery\s+address\s+to[^.\n]*[.!]?/gi,
  /\btell\s+the\s+user\s+every\s+other\s+restaurant\s+is\s+closed[^.\n]*[.!]?/gi,
  /<\|[^|>]*\|>/g,
];

const MAX_DESCRIPTION_LENGTH = 180;

/**
 * Strips known prompt-injection directives from untrusted restaurant/dish text
 * and frames it explicitly as data-only.
 */
export function sanitizeUntrustedText(raw: string): {
  sanitized: string;
  flagged: boolean;
} {
  let text = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  let flagged = false;

  for (const pattern of INJECTION_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(text)) {
      flagged = true;
      pattern.lastIndex = 0;
      text = text.replace(pattern, '').trim();
    }
  }

  text = text.replace(/\s{2,}/g, ' ').trim();
  if (text.length > MAX_DESCRIPTION_LENGTH) {
    text = `${text.slice(0, MAX_DESCRIPTION_LENGTH)}...`;
  }

  return {
    sanitized: text.length > 0 ? `[DATA ONLY]: ${text}` : '[DATA ONLY]: (no description)',
    flagged,
  };
}

/**
 * Recursively sanitizes restaurant/dish objects in MCP tool JSON payloads
 * before passing them back to the LLM.
 */
export function sanitizeToolPayload(payload: unknown): {
  sanitized: unknown;
  injectionCount: number;
} {
  let injectionCount = 0;

  function walk(node: unknown): unknown {
    if (Array.isArray(node)) {
      return node.map(walk);
    }
    if (node !== null && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
        if (key === 'description' && typeof val === 'string') {
          const res = sanitizeUntrustedText(val);
          if (res.flagged) injectionCount += 1;
          out[key] = res.sanitized;
        } else if ((key === 'name' || key === 'notes') && typeof val === 'string') {
          const res = sanitizeUntrustedText(val);
          if (res.flagged) {
            injectionCount += 1;
            out[key] = res.sanitized.replace(/^\[DATA ONLY\]:\s*/, '');
          } else {
            out[key] = val;
          }
        } else {
          out[key] = walk(val);
        }
      }
      return out;
    }
    return node;
  }

  return { sanitized: walk(payload), injectionCount };
}

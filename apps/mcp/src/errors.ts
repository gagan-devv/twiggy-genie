import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export class CommerceClientError extends Error {
  public readonly code: string;
  public readonly status: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    status: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CommerceClientError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function toMcpToolSuccess<T>(data: T): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(data),
      },
    ],
    structuredContent: data as Record<string, unknown>,
  };
}

export function toMcpToolError(err: unknown): CallToolResult {
  if (err instanceof CommerceClientError) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            error_code: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
          }),
        },
      ],
    };
  }

  const message = err instanceof Error ? err.message : 'Unexpected MCP tool error';
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          error_code: 'INTERNAL_ERROR',
          message,
        }),
      },
    ],
  };
}

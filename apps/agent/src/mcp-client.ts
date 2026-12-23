import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { McpClientLike, McpToolDefinition, McpToolResult } from './types.js';

export async function createHttpMcpClient(
  mcpUrl: string,
  jwtToken: string,
): Promise<McpClientLike> {
  const client = new Client(
    { name: 'twiggy-genie-agent', version: '0.1.0' },
    { capabilities: {} },
  );

  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${jwtToken}`,
      },
    },
  });

  await client.connect(transport);

  return {
    async listTools(): Promise<McpToolDefinition[]> {
      const res = await client.listTools();
      return res.tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: (t.inputSchema ?? { type: 'object', properties: {} }) as Record<
          string,
          unknown
        >,
      }));
    },
    async callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
      const res = await client.callTool({ name, arguments: args });
      return {
        isError: Boolean(res.isError),
        content: Array.isArray(res.content)
          ? res.content.map((c) => ({
              type: String(c.type ?? 'text'),
              text: typeof c.text === 'string' ? c.text : undefined,
            }))
          : [],
      };
    },
    async close(): Promise<void> {
      await client.close();
    },
  };
}

import { serve } from '@hono/node-server';
import { createAgentApp } from './app.js';

export { createAgentApp } from './app.js';
export { runAgentTurn } from './agent-loop.js';
export { SessionStore } from './session-store.js';
export { sanitizeUntrustedText, sanitizeToolPayload } from './sanitize.js';
export {
  createInitialConstraints,
  extractTurnConstraints,
  mergeConstraints,
} from './constraints.js';
export { validateAndGuardToolCall } from './tool-guard.js';
export type * from './types.js';

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (isMain) {
  const port = Number.parseInt(process.env.AGENT_PORT ?? '3003', 10);
  const app = createAgentApp();
  serve({ fetch: app.fetch, port }, () => {
    console.log(`Twiggy Genie Agent listening on http://localhost:${port}`);
  });
}

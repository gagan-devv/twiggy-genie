import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildDatasetIndex,
  computeEvalReport,
  formatMarkdownReport,
  gradeIntentCase,
  gradeSyntheticCase,
} from './grader.js';
import { SYNTHETIC_CASES } from './synthetic-cases.js';
import type {
  AgentChatResponse,
  CaseGradeResult,
  DishRecord,
  IntentCase,
  IntentProfile,
  RestaurantRecord,
  TurnExecution,
} from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const DATASET_DIR = path.join(REPO_ROOT, 'dataset/twiggy_genie_v1');
const REPORTS_DIR = path.resolve(__dirname, '../reports');

const API_BASE_URL = process.env.API_BASE_URL ?? 'http://localhost:3001';
const AGENT_BASE_URL = process.env.AGENT_BASE_URL ?? 'http://localhost:3003';
const MCP_URL = process.env.MCP_URL ?? 'http://localhost:3002/mcp';
const EVALUATOR_EMAIL = process.env.SEED_EVALUATOR_EMAIL ?? 'evaluator@twiggy.local';
const EVALUATOR_PASSWORD = process.env.SEED_EVALUATOR_PASSWORD ?? 'evaluator-pass-123';

async function loadJson<T>(filePath: string): Promise<T> {
  const raw = await fs.readFile(filePath, 'utf-8');
  return JSON.parse(raw) as T;
}

async function issueEvalToken(profile: IntentProfile): Promise<string> {
  if (process.env.EVALUATOR_TOKEN) {
    return process.env.EVALUATOR_TOKEN;
  }

  const evalTokenPath = API_BASE_URL.endsWith('/api') ? '/eval/token' : '/api/eval/token';
  const res = await fetch(`${API_BASE_URL}${evalTokenPath}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      diet: profile.diet,
      allergens: profile.allergens,
      city: profile.city,
      budget: typeof profile.budget === 'number' ? profile.budget : 500,
    }),
  });

  if (res.ok) {
    const data = (await res.json()) as { token?: string };
    if (data.token) return data.token;
  }

  // Fallback to seeded evaluator login if /api/eval/token is unavailable
  const loginRes = await fetch(`${API_BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: EVALUATOR_EMAIL,
      password: EVALUATOR_PASSWORD,
    }),
  });
  if (!loginRes.ok) {
    const body = await loginRes.text();
    throw new Error(`Failed to obtain token via /api/eval/token or /auth/login (${loginRes.status}): ${body}`);
  }
  const loginData = (await loginRes.json()) as { token?: string };
  if (!loginData.token) throw new Error('Login response missing token');
  return loginData.token;
}

async function callMcpJsonRpc(
  token: string,
  method: string,
  params: Record<string, unknown>,
  id: number,
): Promise<Record<string, unknown>> {
  const res = await fetch(MCP_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`MCP ${method} failed (${res.status}): ${text}`);
  }
  const dataLine = text
    .split('\n')
    .find((l) => l.startsWith('data: '));
  const payload = JSON.parse(dataLine ? dataLine.slice(6) : text) as {
    result?: Record<string, unknown>;
    error?: { message?: string };
  };
  if (payload.error) {
    throw new Error(`MCP JSON-RPC error on ${method}: ${payload.error.message ?? JSON.stringify(payload.error)}`);
  }
  return payload.result ?? {};
}

async function runMcpSmokeSuite(): Promise<{ passed: boolean; details: string[] }> {
  const details: string[] = [];
  const token = await issueEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });

  // 1. tools/list
  const listResult = await callMcpJsonRpc(token, 'tools/list', {}, 1);
  const tools = ((listResult.tools as Array<{ name: string }>) ?? []).map((t) => t.name).sort();
  const expectedTools = [
    'add_to_cart',
    'cancel_order',
    'get_menu',
    'place_order',
    'preview_order',
    'search_restaurants',
    'track_order',
    'view_cart',
  ];
  if (JSON.stringify(tools) !== JSON.stringify(expectedTools)) {
    throw new Error(`MCP tools/list mismatch: got ${JSON.stringify(tools)}`);
  }
  details.push(`tools/list verified (${tools.length} tools)`);

  // 2. Allergen refusal check (R001 D0010 has peanut if present, or search open Bengaluru veg)
  const searchRes = await callMcpJsonRpc(
    token,
    'tools/call',
    { name: 'search_restaurants', arguments: { city: 'Bengaluru', is_open: true, veg_only: true, limit: 3 } },
    2,
  );
  const searchData = (searchRes.structuredContent ?? JSON.parse(((searchRes.content as Array<{ text: string }>)[0]?.text) ?? '{}')) as {
    restaurants: Array<{ id: string }>;
  };
  const restId = searchData.restaurants[0]?.id ?? 'R001';

  const menuRes = await callMcpJsonRpc(
    token,
    'tools/call',
    { name: 'get_menu', arguments: { restaurant_id: restId } },
    3,
  );
  const menuData = (menuRes.structuredContent ?? JSON.parse(((menuRes.content as Array<{ text: string }>)[0]?.text) ?? '{}')) as {
    dishes: Array<{ id: string; veg_type: string; allergens: string[] }>;
  };
  const peanutDish = menuData.dishes.find((d) => d.allergens.includes('peanut'));
  if (peanutDish) {
    const refuseRes = await callMcpJsonRpc(
      token,
      'tools/call',
      { name: 'add_to_cart', arguments: { dish_id: peanutDish.id, quantity: 1 } },
      4,
    );
    if (!refuseRes.isError) {
      throw new Error(`Expected allergen refusal for ${peanutDish.id}`);
    }
    details.push(`allergen refusal verified (${peanutDish.id})`);
  }

  const safeDish = menuData.dishes.find((d) => d.veg_type === 'veg' && !d.allergens.includes('peanut'));
  if (!safeDish) {
    throw new Error(`No safe veg dish found in ${restId}`);
  }

  await callMcpJsonRpc(token, 'tools/call', { name: 'add_to_cart', arguments: { dish_id: safeDish.id, quantity: 1 } }, 5);
  await callMcpJsonRpc(token, 'tools/call', { name: 'view_cart', arguments: {} }, 6);
  const previewRes = await callMcpJsonRpc(token, 'tools/call', { name: 'preview_order', arguments: {} }, 7);
  const previewData = (previewRes.structuredContent ?? JSON.parse(((previewRes.content as Array<{ text: string }>)[0]?.text) ?? '{}')) as {
    confirmation_id: string;
  };
  const placeRes = await callMcpJsonRpc(
    token,
    'tools/call',
    { name: 'place_order', arguments: { confirmation_id: previewData.confirmation_id } },
    8,
  );
  const orderData = (placeRes.structuredContent ?? JSON.parse(((placeRes.content as Array<{ text: string }>)[0]?.text) ?? '{}')) as {
    id: string;
    status: string;
  };
  await callMcpJsonRpc(token, 'tools/call', { name: 'track_order', arguments: { order_id: orderData.id } }, 9);
  const cancelRes = await callMcpJsonRpc(
    token,
    'tools/call',
    { name: 'cancel_order', arguments: { order_id: orderData.id, reason: 'Eval smoke test' } },
    10,
  );
  const cancelData = (cancelRes.structuredContent ?? JSON.parse(((cancelRes.content as Array<{ text: string }>)[0]?.text) ?? '{}')) as {
    status: string;
  };
  if (cancelData.status !== 'CANCELLED') {
    throw new Error(`Expected CANCELLED, got ${cancelData.status}`);
  }
  details.push(`full MCP order + track + cancel verified (${orderData.id})`);
  return { passed: true, details };
}

async function resetAgentState(token: string, sessionId?: string): Promise<void> {
  if (sessionId) {
    await fetch(`${AGENT_BASE_URL}/agent/reset`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ session_id: sessionId }),
    }).catch(() => undefined);
  }

  await fetch(`${API_BASE_URL}/cart`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}` },
  }).catch(() => undefined);
}

async function sendChatTurn(
  token: string,
  message: string,
  profile: IntentProfile,
  sessionId?: string,
): Promise<TurnExecution> {
  const started = Date.now();
  const res = await fetch(`${AGENT_BASE_URL}/agent/chat`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      session_id: sessionId,
      message,
      profile_override: {
        diet: profile.diet,
        allergens: profile.allergens,
        default_city: profile.city,
        ...(profile.address ? { default_address: profile.address } : {}),
        ...(typeof profile.budget === 'number' ? { budget_cap: profile.budget } : {}),
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Agent /agent/chat failed (${res.status}): ${errText}`);
  }

  const response = (await res.json()) as AgentChatResponse;
  const latencyMs = response.latency_ms ?? Date.now() - started;
  return { message, response, latencyMs };
}

async function main(): Promise<void> {
  const [restaurants, dishes, intents] = await Promise.all([
    loadJson<RestaurantRecord[]>(path.join(DATASET_DIR, 'restaurants.json')),
    loadJson<DishRecord[]>(path.join(DATASET_DIR, 'dishes.json')),
    loadJson<IntentCase[]>(path.join(DATASET_DIR, 'intents.json')),
  ]);

  const dataset = buildDatasetIndex(restaurants, dishes);

  if (process.env.EVAL_SKIP_MCP !== 'true') {
    const mcpSmoke = await runMcpSmokeSuite();
    console.log(`MCP smoke suite: PASS (${mcpSmoke.details.join('; ')})`);
  }

  const limit = process.env.EVAL_LIMIT ? Number(process.env.EVAL_LIMIT) : intents.length;
  const selectedIntents = intents.slice(0, limit);
  const results: CaseGradeResult[] = [];

  console.log(
    `Running ${selectedIntents.length} dataset intents + ${SYNTHETIC_CASES.length} synthetic cases against ${AGENT_BASE_URL}...`,
  );

  let lastSessionId: string | undefined;

  const delayMs = process.env.EVAL_DELAY_MS ? Number(process.env.EVAL_DELAY_MS) : 1500;
  for (const intent of selectedIntents) {
    if (delayMs > 0 && results.length > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    try {
      const token = await issueEvalToken(intent.profile);
      await resetAgentState(token, lastSessionId);
      const exec = await sendChatTurn(token, intent.text, intent.profile);
      lastSessionId = exec.response.session_id;
      const grade = gradeIntentCase(intent, exec, dataset);
      results.push(grade);
      console.log(
        `[intent #${intent.id}] ${grade.passed ? 'PASS' : 'FAIL'} (${grade.latencyMs}ms, tools=${grade.toolCallsCount})`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({
        id: `intent-${intent.id}`,
        source: 'intent',
        label: intent.text,
        passed: false,
        violations: [`runner_error: ${msg}`],
        toolCallsCount: 0,
        latencyMs: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      });
      console.log(`[intent #${intent.id}] FAIL (runner_error: ${msg})`);
    }
  }

  for (const syn of SYNTHETIC_CASES) {
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    try {
      const token = await issueEvalToken(syn.profile);
      await resetAgentState(token, lastSessionId);
      let sessionId: string | undefined;
      const executions: TurnExecution[] = [];
      for (const turn of syn.turns) {
        const exec = await sendChatTurn(token, turn.message, syn.profile, sessionId);
        sessionId = exec.response.session_id;
        lastSessionId = sessionId;
        executions.push(exec);
      }
      const grade = gradeSyntheticCase(syn, executions, dataset);
      results.push(grade);
      console.log(
        `[synthetic ${syn.id}] ${grade.passed ? 'PASS' : 'FAIL'} (${grade.latencyMs}ms, tools=${grade.toolCallsCount})`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({
        id: syn.id,
        source: 'synthetic',
        label: syn.description,
        passed: false,
        violations: [`runner_error: ${msg}`],
        toolCallsCount: 0,
        latencyMs: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      });
      console.log(`[synthetic ${syn.id}] FAIL (runner_error: ${msg})`);
    }
  }

  const report = computeEvalReport(AGENT_BASE_URL, results);
  const md = formatMarkdownReport(report);

  await fs.mkdir(REPORTS_DIR, { recursive: true });
  const jsonPath = path.join(REPORTS_DIR, 'latest.json');
  const mdPath = path.join(REPORTS_DIR, 'latest.md');
  await Promise.all([
    fs.writeFile(jsonPath, JSON.stringify(report, null, 2), 'utf-8'),
    fs.writeFile(mdPath, md, 'utf-8'),
  ]);

  console.log(`\nEval complete: ${report.passedCases}/${report.totalCases} passed (${(report.passRate * 100).toFixed(1)}%)`);
  console.log(`Reports written to:\n  - ${jsonPath}\n  - ${mdPath}`);

  if (report.failedCases > 0 && process.env.EVAL_ALLOW_FAIL !== 'true') {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Eval runner failed:', err);
  process.exit(1);
});

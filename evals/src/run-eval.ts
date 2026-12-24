import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { issueEvalToken, realSleep, runCase, type RunnerDeps } from './case-runner.js';
import {
  buildDatasetIndex,
  computeEvalReport,
  evalExitCode,
  formatMarkdownReport,
  intentToCase,
  readPricing,
  reportBaseName,
  syntheticToCase,
} from './grader.js';
import { SYNTHETIC_CASES } from './synthetic-cases.js';
import type { CaseGradeResult, DishRecord, IntentCase, RestaurantRecord } from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const DATASET_DIR = path.join(REPO_ROOT, 'dataset/twiggy_genie_v1');
const REPORTS_DIR = path.resolve(__dirname, '../reports');

const API_BASE_URL = process.env.API_BASE_URL ?? 'http://localhost:3001';
const AGENT_BASE_URL = process.env.AGENT_BASE_URL ?? 'http://localhost:3003';
const MCP_URL = process.env.MCP_URL ?? 'http://localhost:3002/mcp';

async function loadJson<T>(filePath: string): Promise<T> {
  const raw = await fs.readFile(filePath, 'utf-8');
  return JSON.parse(raw) as T;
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
  const token = await issueEvalToken(
    { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 },
    { apiBaseUrl: API_BASE_URL },
  );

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

  const deps: RunnerDeps = {
    apiBaseUrl: API_BASE_URL,
    agentBaseUrl: AGENT_BASE_URL,
    dataset,
    pricing: readPricing(process.env),
  };
  const delayMs = process.env.EVAL_DELAY_MS ? Number(process.env.EVAL_DELAY_MS) : 1500;
  for (const evalCase of [...selectedIntents.map(intentToCase), ...SYNTHETIC_CASES.map(syntheticToCase)]) {
    if (delayMs > 0 && results.length > 0) {
      await realSleep(delayMs);
    }
    const grade = await runCase(evalCase, deps);
    results.push(grade);
    const notes = [...grade.violations, ...grade.attemptErrors.map((e) => `attempt error: ${e}`)];
    console.log(
      `[${evalCase.source} ${evalCase.id}] ${grade.outcome} (${grade.latencyMs}ms, tools=${grade.toolCallsCount}, attempts=${grade.attempts})${notes.length > 0 ? ` ${notes.join('; ')}` : ''}`,
    );
  }

  const report = computeEvalReport(AGENT_BASE_URL, results, deps.pricing);
  const md = formatMarkdownReport(report);

  await fs.mkdir(REPORTS_DIR, { recursive: true });
  const baseName = reportBaseName(selectedIntents.length, intents.length);
  const jsonPath = path.join(REPORTS_DIR, `${baseName}.json`);
  const mdPath = path.join(REPORTS_DIR, `${baseName}.md`);
  await Promise.all([
    fs.writeFile(jsonPath, JSON.stringify(report, null, 2), 'utf-8'),
    fs.writeFile(mdPath, md, 'utf-8'),
  ]);

  console.log(`\nEval complete: ${report.passedCases}/${report.totalCases} passed, ${report.failedCases} failed, ${report.upstreamErrorCases} upstream errors`);
  console.log(`Reports written to:\n  - ${jsonPath}\n  - ${mdPath}`);

  process.exitCode = evalExitCode(report, process.env.EVAL_ALLOW_FAIL === 'true');
}

main().catch((err) => {
  console.error('Eval runner failed:', err);
  process.exit(1);
});

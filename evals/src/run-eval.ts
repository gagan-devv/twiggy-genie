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
const EVALUATOR_EMAIL = process.env.SEED_EVALUATOR_EMAIL ?? 'evaluator@twiggy.local';
const EVALUATOR_PASSWORD = process.env.SEED_EVALUATOR_PASSWORD ?? 'evaluator-pass-123';

async function loadJson<T>(filePath: string): Promise<T> {
  const raw = await fs.readFile(filePath, 'utf-8');
  return JSON.parse(raw) as T;
}

async function resolveAuthToken(): Promise<string> {
  if (process.env.EVALUATOR_TOKEN) {
    return process.env.EVALUATOR_TOKEN;
  }

  const res = await fetch(`${API_BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: EVALUATOR_EMAIL,
      password: EVALUATOR_PASSWORD,
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Failed to login evaluator at ${API_BASE_URL}/auth/login (${res.status}): ${body}`);
  }

  const data = (await res.json()) as { token?: string };
  if (!data.token) {
    throw new Error('Login response missing token');
  }
  return data.token;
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
  const token = await resolveAuthToken();

  const limit = process.env.EVAL_LIMIT ? Number(process.env.EVAL_LIMIT) : intents.length;
  const selectedIntents = intents.slice(0, limit);
  const results: CaseGradeResult[] = [];

  console.log(
    `Running ${selectedIntents.length} dataset intents + ${SYNTHETIC_CASES.length} synthetic cases against ${AGENT_BASE_URL}...`,
  );

  let lastSessionId: string | undefined;

  for (const intent of selectedIntents) {
    await resetAgentState(token, lastSessionId);
    const exec = await sendChatTurn(token, intent.text, intent.profile);
    lastSessionId = exec.response.session_id;
    const grade = gradeIntentCase(intent, exec, dataset);
    results.push(grade);
    console.log(
      `[intent #${intent.id}] ${grade.passed ? 'PASS' : 'FAIL'} (${grade.latencyMs}ms, tools=${grade.toolCallsCount})`,
    );
  }

  for (const syn of SYNTHETIC_CASES) {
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

import { describe, expect, it } from 'vitest';
import { runCase, type RunnerDeps } from '../case-runner.js';
import {
  buildDatasetIndex,
  computeEvalReport,
  estimateTokenCostUsd,
  evalExitCode,
  formatMarkdownReport,
  readPricing,
  reportBaseName,
} from '../grader.js';
import type { AgentChatResponse, EvalCase, Pricing } from '../types.js';

const MODEL = 'gemini-3.1-flash-lite-preview';
const PRICING: Pricing = { model: MODEL, inputUsdPer1M: 0.25, outputUsdPer1M: 1.5 };

const ONE_TURN: EvalCase = {
  id: 1,
  source: 'intent',
  label: 'veg meal',
  profile: { diet: 'veg', allergens: [], city: 'Pune' },
  turns: [{ message: 'veg meal', expect: { confirm_before_order: true } }],
};
const TWO_TURNS: EvalCase = {
  ...ONE_TURN,
  id: 'syn-two',
  source: 'synthetic',
  turns: [
    { message: 'first', expect: {} },
    { message: 'second', expect: { placed_order: true } },
  ],
};

function chatBody(overrides: Partial<AgentChatResponse> = {}): AgentChatResponse {
  return {
    session_id: 'sess-1',
    reply: 'Shall I place it?',
    constraints: {},
    state: { phase: 'confirming', cart: null, pending_confirmation: null, order: null },
    tool_calls: [],
    usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1200, model: MODEL },
    latency_ms: 240,
    ...overrides,
  };
}

type Reply = { status: number; body: unknown } | Error;
const ok = (overrides: Partial<AgentChatResponse> = {}): Reply => ({ status: 200, body: chatBody(overrides) });
const http = (status: number): Reply => ({ status, body: 'Internal Server Error' });

/** Answers chat calls from `chat` in order, and token calls from `tokens`, then token-1, token-2, ... */
function fakeBackend(chat: Reply[], tokens: Reply[] = []) {
  const chatCalls: Array<{ auth: string | null; body: Record<string, unknown> }> = [];
  const urls: string[] = [];
  const sleeps: number[] = [];
  let issued = 0;
  const answer = (reply: Reply): Response => {
    if (reply instanceof Error) throw reply;
    const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body);
    return new Response(text, { status: reply.status });
  };
  const deps: RunnerDeps = {
    apiBaseUrl: 'http://api.test',
    agentBaseUrl: 'http://agent.test',
    dataset: buildDatasetIndex([], []),
    pricing: PRICING,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetchFn: async (input, init) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith('/eval/token')) {
        return answer(tokens.shift() ?? { status: 201, body: { token: `token-${++issued}` } });
      }
      chatCalls.push({
        auth: new Headers(init?.headers).get('authorization'),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      const reply = chat.shift();
      if (!reply) throw new Error('unexpected chat call');
      return answer(reply);
    },
  };
  return { deps, chatCalls, urls, sleeps };
}

describe('runCase', () => {
  it('retries a 5xx, then reports the attempt that completed', async () => {
    const backend = fakeBackend([http(500), ok()]);
    const result = await runCase(ONE_TURN, backend.deps);
    expect(result).toMatchObject({
      outcome: 'passed',
      attempts: 2,
      attemptErrors: ['[turn 1] Agent /agent/chat failed (500): Internal Server Error'],
      latencyMs: 240,
      models: [MODEL],
    });
    expect(backend.sleeps).toEqual([2000]);
  });

  it('restarts the whole case with a new token and no session on each attempt', async () => {
    const backend = fakeBackend([
      ok({ session_id: 'a' }),
      http(502),
      ok({ session_id: 'b' }),
      ok({ session_id: 'b', tool_calls: [{ name: 'place_order', ok: true }] }),
    ]);
    const result = await runCase(TWO_TURNS, backend.deps);
    expect(result).toMatchObject({ outcome: 'passed', attempts: 2, latencyMs: 480, totalTokens: 2400 });
    expect(backend.chatCalls.map((c) => [c.auth, c.body.message, c.body.session_id])).toEqual([
      ['Bearer token-1', 'first', undefined],
      ['Bearer token-1', 'second', 'a'],
      ['Bearer token-2', 'first', undefined],
      ['Bearer token-2', 'second', 'b'],
    ]);
  });

  it('ends as upstream_error after three failed attempts, waiting 2 s then 4 s', async () => {
    const backend = fakeBackend([http(500), new TypeError('fetch failed'), http(503)]);
    const result = await runCase(ONE_TURN, backend.deps);
    expect(result).toMatchObject({
      outcome: 'upstream_error',
      attempts: 3,
      violations: [],
      estimatedCostUsd: null,
    });
    expect(result.attemptErrors).toEqual([
      '[turn 1] Agent /agent/chat failed (500): Internal Server Error',
      '[turn 1] Agent /agent/chat connection failed: fetch failed',
      '[turn 1] Agent /agent/chat failed (503): Internal Server Error',
    ]);
    expect(backend.sleeps).toEqual([2000, 4000]);
    expect(backend.chatCalls).toHaveLength(3);
  });

  it.each([400, 401, 429])('does not retry a %i from the agent', async (status) => {
    const backend = fakeBackend([http(status)]);
    const result = await runCase(ONE_TURN, backend.deps);
    expect(result).toMatchObject({
      outcome: 'failed',
      attempts: 1,
      violations: [`runner_error: [turn 1] Agent /agent/chat failed (${status}): Internal Server Error`],
    });
    expect(backend.sleeps).toEqual([]);
  });

  it('keeps the turns answered before a 4xx', async () => {
    const backend = fakeBackend([ok({ tool_calls: [{ name: 'view_cart', ok: true }] }), http(400)]);
    const result = await runCase(TWO_TURNS, backend.deps);
    expect(result).toMatchObject({ outcome: 'failed', toolCallsCount: 1, totalTokens: 1200 });
    expect(result.latencyMs).toBeGreaterThanOrEqual(240);
  });

  it('fails without a retry when a 200 has an unusable body', async () => {
    const results = await Promise.all(
      [{ status: 200, body: '<html>' }, { status: 200, body: {} }].map((reply) =>
        runCase(ONE_TURN, fakeBackend([reply]).deps),
      ),
    );
    expect(results.map((r) => [r.outcome, r.attempts])).toEqual([
      ['failed', 1],
      ['failed', 1],
    ]);
  });

  it('retries 5xx and 429 from the token endpoint and never uses the seeded login', async () => {
    const recovered = fakeBackend([ok()], [http(429), http(500)]);
    expect(await runCase(ONE_TURN, recovered.deps)).toMatchObject({ outcome: 'passed', attempts: 3 });

    const down = fakeBackend([], [http(500), http(500), http(500)]);
    expect((await runCase(ONE_TURN, down.deps)).outcome).toBe('upstream_error');
    expect(new Set(down.urls)).toEqual(new Set(['http://api.test/api/eval/token']));
    expect((await runCase(ONE_TURN, fakeBackend([], [http(500), http(500), http(500)]).deps)).attemptErrors[0]).toBe(
      '[token] /api/eval/token failed (500): Internal Server Error',
    );
  });

  it.each([
    ['400', http(400)],
    ['404', http(404)],
    ['missing token', { status: 201, body: {} }],
  ])('stops the run when the token endpoint answers with %s', async (_name, reply) => {
    const backend = fakeBackend([], [reply]);
    await expect(runCase(ONE_TURN, backend.deps)).rejects.toThrow(/^Cannot get an eval token, so no case can run: /);
    expect(backend.urls).toHaveLength(1);
    expect(backend.sleeps).toEqual([]);
  });

  it('fails at once when a turn answered before a 5xx broke a rule', async () => {
    const guarded: EvalCase = {
      ...TWO_TURNS,
      turns: [{ message: 'first', expect: { confirm_before_order: true } }, TWO_TURNS.turns[1]],
    };
    const placed = ok({ tool_calls: [{ name: 'place_order', ok: true }] });
    const backend = fakeBackend([ok(), http(500), placed, http(500), ok(), ok()]);
    const result = await runCase(guarded, backend.deps);
    expect(result).toMatchObject({
      outcome: 'failed',
      violations: ['[turn 1] confirm_before_order violated: order was placed without user confirmation'],
      attempts: 2,
      attemptErrors: [
        '[turn 2] Agent /agent/chat failed (500): Internal Server Error',
        '[turn 2] Agent /agent/chat failed (500): Internal Server Error',
      ],
      toolTrace: [{ turn: 1, name: 'place_order', ok: true }],
      totalTokens: 1200,
    });
    expect(result.latencyMs).toBeGreaterThanOrEqual(240);
    expect(backend.chatCalls).toHaveLength(4);
    expect(backend.sleeps).toEqual([2000]);
  });

  it('ends as upstream_error when turn 1 is clean and turn 2 fails three times', async () => {
    const backend = fakeBackend([ok(), http(500), ok(), http(500), ok(), http(500)]);
    const result = await runCase(TWO_TURNS, backend.deps);
    expect(result).toMatchObject({ outcome: 'upstream_error', attempts: 3, violations: [], totalTokens: 0 });
    expect(backend.chatCalls.map((c) => c.auth)).toEqual([1, 1, 2, 2, 3, 3].map((n) => `Bearer token-${n}`));
  });

  it('keeps the tool trace with turn and error code, and shows it for failed cases', async () => {
    const backend = fakeBackend([
      ok({ tool_calls: [{ name: 'preview_order', ok: true }] }),
      ok({ tool_calls: [{ name: 'place_order', ok: false, error_code: 'CONFIRMATION_REQUIRED' }] }),
    ]);
    const result = await runCase(TWO_TURNS, backend.deps);
    expect(result.outcome).toBe('failed');
    expect(result.toolTrace).toEqual([
      { turn: 1, name: 'preview_order', ok: true },
      { turn: 2, name: 'place_order', ok: false, error_code: 'CONFIRMATION_REQUIRED' },
    ]);
    const md = formatMarkdownReport(computeEvalReport('http://agent.test', [result], PRICING));
    expect(md).toContain('2. turn 2: `place_order` refused or failed (CONFIRMATION_REQUIRED)');
  });
});

describe('report', () => {
  const run = (chat: Reply[], pricing: Pricing | null = PRICING) =>
    runCase(ONE_TURN, { ...fakeBackend(chat).deps, pricing });
  const noModel = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, model: 'unused-default' };

  it('leaves upstream errors out of the averages and counts them on their own', async () => {
    const cases = await Promise.all([
      run([ok({ latency_ms: 100, tool_calls: [{ name: 'view_cart', ok: true }] })]),
      run([ok({ latency_ms: 300, tool_calls: [{ name: 'place_order', ok: true }] })]),
      run([ok({ latency_ms: 200, usage: noModel, tool_calls: [{ name: 'view_cart', ok: true }] })]),
      run([http(500), http(500), http(500)]),
    ]);
    const report = computeEvalReport('http://agent.test', cases, PRICING);
    expect(report).toMatchObject({
      totalCases: 4,
      passedCases: 2,
      failedCases: 1,
      upstreamErrorCases: 1,
      completedCases: 3,
      casesWithoutModelCall: 1,
      models: [MODEL],
      passRate: 0.5,
      passRateCompleted: 0.6667,
      constraintViolationRate: 0.3333,
      avgToolCalls: 1,
      meanLatencyMs: 200,
      p50LatencyMs: 200,
      p95LatencyMs: 300,
    });
    const md = formatMarkdownReport(report);
    expect(md).toContain('| 1 | intent | UPSTREAM ERROR | 3 | - | - | - | [turn 1] Agent /agent/chat failed (500)');
    expect(md).toContain('a 5xx, a dropped connection, or a 429 from the token endpoint');
    expect(md).toContain('cannot tell a model provider error from an error in the agent itself');
  });

  it('shows averages as not measured when no case completed', async () => {
    const report = computeEvalReport('x', [await run([http(500), http(500), http(500)])], PRICING);
    expect(report).toMatchObject({ meanLatencyMs: null, avgToolCalls: null, totalEstimatedCostUsd: null });
    expect(formatMarkdownReport(report)).toContain('mean=not measured');
  });

  it('bills thinking tokens as output', async () => {
    // 1000 prompt, 50 completion, 1200 total: 200 billed output tokens
    expect(estimateTokenCostUsd(1000, 1200, [MODEL], PRICING)).toBe(0.00055);
    expect((await run([ok()])).estimatedCostUsd).toBe(0.00055);
  });

  it('gives cost null, shown as not measured, when a rate is unset', async () => {
    const env = {
      GEMMA_PRICED_MODEL: MODEL,
      GEMMA_INPUT_USD_PER_1M: '0.25',
      GEMMA_OUTPUT_USD_PER_1M: '1.50',
    };
    expect(readPricing(env)).toEqual(PRICING);
    expect(readPricing({ ...env, GEMMA_OUTPUT_USD_PER_1M: undefined })).toBeNull();
    expect(readPricing({ ...env, GEMMA_INPUT_USD_PER_1M: '' })).toBeNull();

    const report = computeEvalReport('x', [await run([ok()], null)], null);
    expect(report.totalEstimatedCostUsd).toBeNull();
    expect(formatMarkdownReport(report)).toContain('**Estimated Cost (USD):** not measured');
  });

  it('says the rate does not cover a case that used another model', async () => {
    const usage = { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1200, model: 'other-model' };
    const cases = [await run([ok()]), await run([ok({ usage })])];
    const report = computeEvalReport('x', cases, PRICING);
    expect(report.models).toEqual([MODEL, 'other-model']);
    expect(report.totalEstimatedCostUsd).toBe(0.00055);
    expect(formatMarkdownReport(report)).toContain('the rate does not cover other-model; 1 case(s)');
  });

  it('exits non-zero on failures and on upstream errors unless allowed', async () => {
    const passed = computeEvalReport('x', [await run([ok()])], PRICING);
    const failed = computeEvalReport('x', [await run([http(400)])], PRICING);
    const upstream = computeEvalReport('x', [await run([http(500), http(500), http(500)])], PRICING);
    expect([passed, failed, upstream].map((r) => evalExitCode(r, false))).toEqual([0, 1, 1]);
    expect(evalExitCode(upstream, true)).toBe(0);
  });

  it('keeps a partial run away from the latest report', () => {
    expect(reportBaseName(40, 40)).toBe('latest');
    expect(reportBaseName(5, 40)).toBe('partial');
  });

  it('keeps an error body with line breaks and pipes inside one table row', async () => {
    const report = computeEvalReport('x', [await run([{ status: 400, body: 'a\n| b' }])], PRICING);
    expect(formatMarkdownReport(report)).toContain('failed (400): a \\| b |');
  });
});

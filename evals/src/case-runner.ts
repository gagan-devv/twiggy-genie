import { gradeCase, type DatasetIndex } from './grader.js';
import type {
  AgentChatResponse,
  CaseGradeResult,
  EvalCase,
  IntentProfile,
  Pricing,
  TurnExecution,
} from './types.js';

export const MAX_ATTEMPTS = 3;
const BACKOFF_BASE_MS = 2000;

export interface RunnerDeps {
  apiBaseUrl: string;
  agentBaseUrl: string;
  dataset: DatasetIndex;
  pricing: Pricing | null;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class RequestError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

async function postJson<T>(
  fetchFn: typeof fetch,
  label: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  isRetryable: (status: number) => boolean,
): Promise<T> {
  let res: Response;
  let text: string;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    text = await res.text();
  } catch (err) {
    const cause = err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : '';
    throw new RequestError(`${label} connection failed: ${err instanceof Error ? err.message : err}${cause}`, true);
  }
  if (!res.ok) {
    throw new RequestError(`${label} failed (${res.status}): ${text}`, isRetryable(res.status));
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new RequestError(`${label} returned invalid JSON (${res.status})`, false);
  }
}

export async function issueEvalToken(
  profile: IntentProfile,
  deps: Pick<RunnerDeps, 'apiBaseUrl' | 'fetchFn'>,
): Promise<string> {
  const evalTokenPath = deps.apiBaseUrl.endsWith('/api') ? '/eval/token' : '/api/eval/token';
  const data = await postJson<{ token?: string } | null>(
    deps.fetchFn ?? fetch,
    evalTokenPath,
    `${deps.apiBaseUrl}${evalTokenPath}`,
    {},
    {
      diet: profile.diet,
      allergens: profile.allergens,
      city: profile.city,
      budget: typeof profile.budget === 'number' ? profile.budget : 500,
    },
    (status) => status >= 500 || status === 429,
  );
  if (!data?.token) throw new RequestError(`${evalTokenPath} response missing token`, false);
  return data.token;
}

async function sendChatTurn(
  token: string,
  message: string,
  profile: IntentProfile,
  sessionId: string | undefined,
  deps: RunnerDeps,
): Promise<TurnExecution> {
  const started = Date.now();
  const response = await postJson<AgentChatResponse | null>(
    deps.fetchFn ?? fetch,
    'Agent /agent/chat',
    `${deps.agentBaseUrl}/agent/chat`,
    { authorization: `Bearer ${token}` },
    {
      session_id: sessionId,
      message,
      profile_override: {
        diet: profile.diet,
        allergens: profile.allergens,
        default_city: profile.city,
        ...(profile.address ? { default_address: profile.address } : {}),
        ...(typeof profile.budget === 'number' ? { budget_cap: profile.budget } : {}),
      },
    },
    (status) => status >= 500,
  );
  if (typeof response?.reply !== 'string' || !response.state || !Array.isArray(response.tool_calls)) {
    throw new RequestError('Agent /agent/chat returned an unexpected body', false);
  }
  return { message, response, latencyMs: response.latency_ms ?? Date.now() - started };
}

/**
 * Runs one case. A retryable error restarts the whole case with a new token (a new user)
 * and a new session, so no cart or conversation state carries over between attempts.
 * Turns answered before the error are graded first: a violation in them fails the case at once.
 * Throws when the token request is refused, because no case can run then.
 */
export async function runCase(evalCase: EvalCase, deps: RunnerDeps): Promise<CaseGradeResult> {
  const sleep = deps.sleep ?? realSleep;
  const attemptErrors: string[] = [];

  for (let attempt = 1; ; attempt++) {
    const executions: TurnExecution[] = [];
    let turnStarted: number | undefined;
    try {
      const token = await issueEvalToken(evalCase.profile, deps);
      let sessionId: string | undefined;
      for (const turn of evalCase.turns) {
        turnStarted = Date.now();
        const exec = await sendChatTurn(token, turn.message, evalCase.profile, sessionId, deps);
        sessionId = exec.response.session_id;
        executions.push(exec);
      }
      const grade = gradeCase(evalCase, executions, deps.dataset, deps.pricing);
      return { ...grade, attempts: attempt, attemptErrors };
    } catch (err) {
      if (!(err instanceof RequestError)) throw err;
      if (turnStarted === undefined && !err.retryable) {
        throw new Error(`Cannot get an eval token, so no case can run: ${err.message}`);
      }
      const message = `[${turnStarted === undefined ? 'token' : `turn ${executions.length + 1}`}] ${err.message}`;
      attemptErrors.push(message);
      const partial = gradeCase(evalCase, executions, deps.dataset, deps.pricing);
      const retryable = err.retryable && partial.violations.length === 0;
      if (retryable && attempt < MAX_ATTEMPTS) {
        await sleep(BACKOFF_BASE_MS * 2 ** (attempt - 1));
        continue;
      }
      if (retryable) {
        // The answered turns were clean, but an unfinished case has no result to measure.
        const empty = gradeCase(evalCase, [], deps.dataset, null);
        return { ...empty, outcome: 'upstream_error', attempts: attempt, attemptErrors };
      }
      // The turns answered before the error count, plus the time the turn that errored took.
      return {
        ...partial,
        outcome: 'failed',
        violations: err.retryable ? partial.violations : [...partial.violations, `runner_error: ${message}`],
        latencyMs: partial.latencyMs + Date.now() - (turnStarted ?? Date.now()),
        attempts: attempt,
        attemptErrors,
      };
    }
  }
}

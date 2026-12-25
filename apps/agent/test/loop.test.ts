import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  signJwt,
  type CartView,
  type Dish,
  type Order,
  type OrderPreview,
  type UserProfile,
} from '@twiggy/shared';
import { buildSystemPrompt, runAgentTurn } from '../src/agent-loop.js';
import { createAgentApp } from '../src/app.js';
import { createGemmaClient, ModelUnavailableError } from '../src/gemma.js';
import { SessionStore } from '../src/session-store.js';
import type {
  AgentChatResponse,
  AgentSession,
  LlmClientLike,
  LlmTurnInput,
  LlmTurnOutput,
  McpClientLike,
  McpToolDefinition,
  McpToolResult,
} from '../src/types.js';

const API_KEY = 'test-key-SECRET-123';

const PROFILE: UserProfile = {
  user_id: '11111111-1111-4111-8111-111111111111',
  email: 'user@example.com',
  name: 'Aarav',
  diet: 'veg',
  allergens: ['peanut'],
  default_city: 'Bengaluru',
  default_address: '100 Feet Road, Indiranagar, Bengaluru',
  default_lat: 12.97,
  default_lng: 77.64,
  budget_cap: null,
};

const TOOLS: McpToolDefinition[] = [
  'search_restaurants',
  'get_menu',
  'view_cart',
  'add_to_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
].map((name) => ({ name, inputSchema: { type: 'object', properties: {} } }));

const DISH: Dish = {
  id: 'D0002',
  restaurant_id: 'R001',
  name: 'Paneer Biryani',
  veg_type: 'veg',
  jain_friendly: false,
  spice_level: 3,
  allergens: ['dairy'],
  price: 250,
  prep_minutes: 15,
  rating: 4.4,
};

const ITEM = {
  dish_id: DISH.id,
  name: DISH.name,
  veg_type: DISH.veg_type,
  jain_friendly: DISH.jain_friendly,
  allergens: DISH.allergens,
  unit_price: 250,
  quantity: 2,
  line_total: 500,
  prep_minutes: 15,
  notes: null,
};

const CART: CartView = {
  cart_id: '44444444-4444-4444-8444-444444444444',
  user_id: PROFILE.user_id,
  restaurant_id: 'R001',
  restaurant_name: 'Chaat Hub 1',
  restaurant_is_open: true,
  items: [ITEM],
  subtotal_inr: 500,
  delivery_fee_inr: 30,
  taxes_inr: 25,
  total_inr: 555,
  item_count: 2,
  cart_hash: 'hash-1',
};

const EMPTY_CART: CartView = {
  ...CART,
  restaurant_id: null,
  restaurant_name: null,
  restaurant_is_open: null,
  items: [],
  subtotal_inr: 0,
  delivery_fee_inr: 0,
  taxes_inr: 0,
  total_inr: 0,
  item_count: 0,
  cart_hash: 'hash-empty',
};

const PREVIEW: OrderPreview = {
  confirmation_id: '33333333-3333-4333-8333-333333333333',
  cart_hash: 'hash-1',
  restaurant_id: 'R001',
  restaurant_name: 'Chaat Hub 1',
  items: [ITEM],
  subtotal_inr: 500,
  delivery_fee_inr: 30,
  taxes_inr: 25,
  total_inr: 555,
  eta_minutes: 25,
  delivery_address: PROFILE.default_address,
  requires_reconfirmation: false,
  high_value_threshold_inr: 2000,
  expires_at: new Date(Date.now() + 600_000).toISOString(),
};

const ORDER: Order = {
  id: '55555555-5555-4555-8555-555555555555',
  user_id: PROFILE.user_id,
  restaurant_id: 'R001',
  restaurant_name: 'Chaat Hub 1',
  confirmation_id: PREVIEW.confirmation_id,
  status: 'PLACED',
  items: [ITEM],
  subtotal_inr: 500,
  delivery_fee_inr: 30,
  taxes_inr: 25,
  total_inr: 555,
  eta_minutes: 25,
  delivery_address: PROFILE.default_address,
  events: [],
  created_at: '2026-12-25T10:00:00.000Z',
  updated_at: '2026-12-25T10:00:00.000Z',
};

const USAGE = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, model: 'mock' };

function ok(payload: unknown): McpToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

function toolError(code: string, message: string): McpToolResult {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error_code: code, message }) }] };
}

type ToolHandler = (args: Record<string, unknown>) => McpToolResult | Promise<McpToolResult>;

/** MCP stub: `view_cart` answers with `cart` unless a handler replaces it. Records every call. */
function makeMcp(handlers: Record<string, ToolHandler>, cart: CartView = EMPTY_CART) {
  const calls: string[] = [];
  const mcp: McpClientLike = {
    listTools: async () => TOOLS,
    callTool: async (name, args) => {
      calls.push(name);
      const handler = handlers[name];
      if (handler) return handler(args);
      if (name === 'view_cart') return ok(cart);
      return ok({});
    },
  };
  return { mcp, calls };
}

type LlmStep = Partial<LlmTurnOutput> | Error;

/** Model stub: answers with the given steps in order; an Error step is thrown. */
function makeLlm(steps: LlmStep[]) {
  const inputs: LlmTurnInput[] = [];
  const llm: LlmClientLike = {
    generate: async (input) => {
      inputs.push(input);
      const step = steps[inputs.length - 1];
      if (!step) throw new Error('unexpected model call');
      if (step instanceof Error) throw step;
      return { functionCalls: [], usage: USAGE, ...step };
    },
  };
  return { llm, inputs };
}

function call(name: string, args: Record<string, unknown> = {}): LlmStep {
  return { functionCalls: [{ name, args }] };
}

function newSession(id: string, profile: UserProfile = PROFILE): AgentSession {
  const session = new SessionStore().getOrCreate(profile.user_id, id, profile);
  session.dishesById.set(DISH.id, DISH);
  return session;
}

let errorLog: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // No test in this file may reach the network.
  vi.stubGlobal('fetch', async () => {
    throw new Error('real fetch is not allowed in tests');
  });
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function loggedText(): string {
  return errorLog.mock.calls.map((c: unknown[]) => c.map(String).join(' ')).join('\n');
}

describe('model client: failures and fallbacks', () => {
  const INPUT: LlmTurnInput = {
    systemInstruction: 'sys',
    contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
    tools: [],
  };

  const GOOD = { candidates: [{ content: { parts: [{ text: 'hello' }] } }] };

  function response(status: number, body: unknown = {}): Response {
    return new Response(JSON.stringify(body), { status });
  }

  function timeoutError(): Error {
    return new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  }

  /** Client with three models, a scripted fetch, a recorded sleep and a manual clock. */
  function makeClient(script: Array<Response | Error | (() => Response)>, msPerCall = 0) {
    const models: string[] = [];
    const sleeps: number[] = [];
    let clock = 0;
    const fetchFn = (async (url: string | URL | Request) => {
      const m = /models\/([^:]+):generateContent/.exec(String(url));
      models.push(decodeURIComponent(m?.[1] ?? '?'));
      clock += msPerCall;
      const step = script[models.length - 1];
      if (step === undefined) throw new Error('unexpected fetch');
      if (step instanceof Error) throw step;
      return typeof step === 'function' ? step() : step;
    }) as typeof fetch;
    const client = createGemmaClient({
      apiKey: API_KEY,
      model: 'm1',
      fallbackModel: 'm2,m3',
      fetch: fetchFn,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        clock += ms;
      },
      now: () => clock,
    });
    return { client, models, sleeps };
  }

  it('goes straight to the next model after a timeout', async () => {
    const { client, models, sleeps } = makeClient([timeoutError(), response(200, GOOD)]);
    const out = await client.generate(INPUT);
    expect(out.text).toBe('hello');
    expect(out.usage.model).toBe('m2');
    expect(models).toEqual(['m1', 'm2']);
    expect(sleeps).toEqual([]);
  });

  it('goes straight to the next model after a 404', async () => {
    const { client, models, sleeps } = makeClient([response(404, { error: 'no such model' }), response(200, GOOD)]);
    const out = await client.generate(INPUT);
    expect(out.usage.model).toBe('m2');
    expect(models).toEqual(['m1', 'm2']);
    expect(sleeps).toEqual([]);
  });

  it('tries a model twice on a 5xx, then moves on', async () => {
    const { client, models, sleeps } = makeClient([response(500), response(502), response(200, GOOD)]);
    const out = await client.generate(INPUT);
    expect(out.usage.model).toBe('m2');
    expect(models).toEqual(['m1', 'm1', 'm2']);
    expect(sleeps).toEqual([1000]);
  });

  it('retries after a dropped connection', async () => {
    const { client, models } = makeClient([new TypeError('fetch failed'), response(200, GOOD)]);
    const out = await client.generate(INPUT);
    expect(out.usage.model).toBe('m1');
    expect(models).toEqual(['m1', 'm1']);
  });

  it('retries when the connection drops while the answer is read', async () => {
    const broken = () =>
      ({ ok: true, status: 200, json: async () => { throw new TypeError('terminated'); } }) as unknown as Response;
    const { client, models } = makeClient([broken, response(200, GOOD)]);
    const out = await client.generate(INPUT);
    expect(out.text).toBe('hello');
    expect(models).toEqual(['m1', 'm1']);
  });

  it('fails with ModelUnavailableError when every model fails, without the key', async () => {
    const withKey = new TypeError(`fetch failed for https://x/models/m:generateContent?key=${API_KEY}`);
    const { client, models } = makeClient([
      response(503, { error: `quota for key=${API_KEY}` }),
      response(429),
      timeoutError(),
      withKey,
      withKey,
    ]);
    const err = await client.generate(INPUT).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelUnavailableError);
    expect(models).toEqual(['m1', 'm1', 'm2', 'm3', 'm3']);
    expect(String((err as Error).message)).not.toContain(API_KEY);
    expect(String((err as Error).stack)).not.toContain(API_KEY);
    expect((err as Error).cause).toBeUndefined();
  });

  it('still stops at once on a 400, without the key in the error', async () => {
    const { client, models } = makeClient([response(400, { error: `bad request key=${API_KEY}` })]);
    const err = await client.generate(INPUT).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelUnavailableError);
    expect(models).toEqual(['m1']);
    expect(String((err as Error).message)).not.toContain(API_KEY);
  });

  it('gives up after 45 s in total', async () => {
    // Every call takes 20 s and answers 503: 20 s, 1 s pause, 20 s = 41 s, then 4 s are left for one more.
    const script = Array.from({ length: 6 }, () => response(503));
    const { client, models } = makeClient(script, 20_000);
    const err = await client.generate(INPUT).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelUnavailableError);
    expect(models).toEqual(['m1', 'm1', 'm2']);
  });

  it('never gives one attempt more time than is left of the 45 s', async () => {
    const timeouts: number[] = [];
    const original = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      timeouts.push(ms);
      return original(ms);
    });
    const script = Array.from({ length: 6 }, () => response(503));
    const { client } = makeClient(script, 20_000);
    await client.generate(INPUT).catch(() => undefined);
    expect(timeouts).toEqual([20_000, 20_000, 4_000]);
  });
});

describe('B7: the cart is loaded at the start of every turn', () => {
  it('knows the saved cart in a new session and does not list view_cart in tool_calls', async () => {
    const session = newSession('b7-new');
    const { mcp, calls } = makeMcp({}, CART);
    const { llm, inputs } = makeLlm([{ text: 'Your cart now has 2 Paneer Biryani.' }]);

    const res = await runAgentTurn({ session, message: 'make it two', mcp, llm });

    expect(calls).toContain('view_cart');
    expect(res.tool_calls).toEqual([]);
    expect(res.state.cart?.cart_hash).toBe('hash-1');
    expect(res.reply).not.toMatch(/cart is currently empty/i);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]?.systemInstruction).toContain('Paneer Biryani');
    expect(inputs[0]?.systemInstruction).toContain('D0002');
  });

  it('still answers "make it two" without the model when the server cart is empty', async () => {
    const session = newSession('b7-empty');
    const { mcp } = makeMcp({}, EMPTY_CART);
    const { llm, inputs } = makeLlm([]);

    const res = await runAgentTurn({ session, message: 'make it two', mcp, llm });

    expect(res.state.phase).toBe('clarifying');
    expect(inputs).toHaveLength(0);
  });

  it('replaces a cart the session remembers with the server cart', async () => {
    const session = newSession('b7-stale');
    session.cart = CART;
    const { mcp } = makeMcp({}, EMPTY_CART);
    const { llm } = makeLlm([{ text: 'Your cart is empty.' }]);

    const res = await runAgentTurn({ session, message: 'what is in my cart', mcp, llm });

    expect(res.state.cart?.items).toEqual([]);
  });

  it('goes on with the last known cart when view_cart fails', async () => {
    for (const failing of [
      () => toolError('INTERNAL_ERROR', 'boom'),
      () => {
        throw new Error('connection reset');
      },
    ] as ToolHandler[]) {
      const session = newSession('b7-fail');
      session.cart = CART;
      const { mcp } = makeMcp({ view_cart: failing });
      const { llm } = makeLlm([{ text: 'You have 2 Paneer Biryani.' }]);

      const res = await runAgentTurn({ session, message: 'what is in my cart', mcp, llm });

      expect(res.state.cart?.cart_hash).toBe('hash-1');
      expect(res.reply).toBe('You have 2 Paneer Biryani.');
    }
  });

  it('drops the pending confirmation when the cart hash no longer matches', async () => {
    const session = newSession('b7-hash');
    session.cart = CART;
    session.pendingConfirmation = PREVIEW;
    const { mcp, calls } = makeMcp({}, { ...CART, cart_hash: 'hash-2' });
    const { llm } = makeLlm([
      call('place_order', { confirmation_id: PREVIEW.confirmation_id }),
      { text: 'The cart changed, here is the new summary. Shall I preview it?' },
    ]);

    const res = await runAgentTurn({ session, message: 'Yes, confirm', mcp, llm });

    expect(calls).not.toContain('place_order');
    expect(res.tool_calls).toEqual([
      expect.objectContaining({ name: 'place_order', ok: false, error_code: 'CONFIRMATION_NOT_FOUND' }),
    ]);
    expect(res.state.pending_confirmation).toBeNull();
    expect(res.state.order).toBeNull();
  });

  it('keeps the pending confirmation when the cart hash matches', async () => {
    const session = newSession('b7-same');
    session.pendingConfirmation = PREVIEW;
    const { mcp } = makeMcp({}, CART);
    const { llm } = makeLlm([{ text: 'Shall I place it?' }]);

    const res = await runAgentTurn({ session, message: 'how long will it take', mcp, llm });

    expect(res.state.pending_confirmation?.confirmation_id).toBe(PREVIEW.confirmation_id);
    expect(res.state.phase).toBe('confirming');
  });
});

describe('B2: the order follows track_order and cancel_order', () => {
  it('updates state.order from a track_order result', async () => {
    const session = newSession('b2-track');
    session.lastOrder = ORDER;
    const { mcp } = makeMcp({ track_order: () => ok({ ...ORDER, status: 'PREPARING' }) });
    const { llm } = makeLlm([call('track_order', { order_id: ORDER.id }), { text: 'It is being prepared.' }]);

    const res = await runAgentTurn({ session, message: 'where is my order', mcp, llm });

    expect(res.state.order?.status).toBe('PREPARING');
  });

  it('updates state.order from a cancel_order result', async () => {
    const session = newSession('b2-cancel');
    session.lastOrder = ORDER;
    const { mcp } = makeMcp({ cancel_order: () => ok({ ...ORDER, status: 'CANCELLED' }) });
    const { llm } = makeLlm([call('cancel_order', { order_id: ORDER.id }), { text: 'Cancelled.' }]);

    const res = await runAgentTurn({ session, message: 'cancel my order', mcp, llm });

    expect(res.state.order?.status).toBe('CANCELLED');
  });

  it('shows a tracked order in a session that has none yet', async () => {
    const session = newSession('b2-fresh');
    const { mcp } = makeMcp({ track_order: () => ok({ ...ORDER, status: 'ACCEPTED' }) });
    const { llm } = makeLlm([call('track_order', { order_id: ORDER.id }), { text: 'Accepted.' }]);

    const res = await runAgentTurn({ session, message: `track order ${ORDER.id}`, mcp, llm });

    expect(res.state.order?.id).toBe(ORDER.id);
    expect(res.state.order?.status).toBe('ACCEPTED');
  });

  it('does not replace the latest order with an older one that was tracked', async () => {
    const session = newSession('b2-older');
    session.lastOrder = ORDER;
    const older: Order = {
      ...ORDER,
      id: '66666666-6666-4666-8666-666666666666',
      status: 'DELIVERED',
      created_at: '2026-12-24T10:00:00.000Z',
    };
    const { mcp } = makeMcp({ track_order: () => ok(older) });
    const { llm } = makeLlm([call('track_order', { order_id: older.id }), { text: 'Delivered yesterday.' }]);

    const res = await runAgentTurn({ session, message: 'what about yesterday', mcp, llm });

    expect(res.state.order?.id).toBe(ORDER.id);
  });
});

describe('B4: the model fails during a turn', () => {
  const placeHandlers = {
    place_order: () => ok(ORDER),
  };

  function sessionWithPreview(id: string): AgentSession {
    const session = newSession(id);
    session.cart = CART;
    session.pendingConfirmation = PREVIEW;
    return session;
  }

  it('says the order was placed when the model fails after place_order', async () => {
    const session = sessionWithPreview('b4-placed');
    const { mcp } = makeMcp(placeHandlers, CART);
    const { llm } = makeLlm([
      call('place_order', { confirmation_id: PREVIEW.confirmation_id }),
      new Error('The operation was aborted due to timeout'),
    ]);

    const res = await runAgentTurn({ session, message: 'Yes, confirm', mcp, llm });

    expect(res.state.phase).toBe('ordered');
    expect(res.state.order?.id).toBe(ORDER.id);
    expect(res.state.pending_confirmation).toBeNull();
    expect(res.reply).toMatch(/order (has been|was|is) placed/i);
    expect(res.reply).toContain(ORDER.id);
    expect(res.reply).toContain('Chaat Hub 1');
    expect(res.reply).toContain('₹555');
    expect(res.tool_calls).toEqual([expect.objectContaining({ name: 'place_order', ok: true })]);
    expect(session.history).toEqual([
      { role: 'user', content: 'Yes, confirm' },
      { role: 'assistant', content: res.reply },
    ]);
  });

  it('describes the cart when the model fails after add_to_cart', async () => {
    const session = newSession('b4-cart');
    const { mcp } = makeMcp({ add_to_cart: () => ok(CART) });
    const { llm } = makeLlm([call('add_to_cart', { dish_id: DISH.id, quantity: 2 }), new Error('503')]);

    const res = await runAgentTurn({ session, message: 'add two paneer biryani', mcp, llm });

    expect(res.reply).toContain('2 x Paneer Biryani');
    expect(res.reply).toContain('₹555');
    expect(res.reply).toMatch(/nothing has been ordered/i);
    expect(res.state.cart?.cart_hash).toBe('hash-1');
    expect(res.state.phase).toBe('idle');
    expect(session.history).toHaveLength(2);
  });

  it('describes the preview when the model fails after preview_order', async () => {
    const session = newSession('b4-preview');
    session.cart = CART;
    const { mcp } = makeMcp({ preview_order: () => ok(PREVIEW) }, CART);
    const { llm } = makeLlm([call('preview_order'), new Error('503')]);

    const res = await runAgentTurn({ session, message: 'show me the total', mcp, llm });

    expect(res.state.phase).toBe('confirming');
    expect(res.state.pending_confirmation?.confirmation_id).toBe(PREVIEW.confirmation_id);
    expect(res.reply).toContain('₹555');
    expect(res.reply).toContain('25 min');
    expect(res.reply).toMatch(/nothing has been ordered/i);
    expect(res.reply).toMatch(/confirm/i);
  });

  it('says a cancelled order was cancelled when the model fails after cancel_order', async () => {
    const session = newSession('b4-cancel');
    session.lastOrder = ORDER;
    const { mcp } = makeMcp({ cancel_order: () => ok({ ...ORDER, status: 'CANCELLED' }) });
    const { llm } = makeLlm([call('cancel_order', { order_id: ORDER.id }), new Error('503')]);

    const res = await runAgentTurn({ session, message: 'cancel my order', mcp, llm });

    expect(res.reply).toMatch(/cancelled/i);
    expect(res.reply).toContain(ORDER.id);
    expect(res.state.order?.status).toBe('CANCELLED');
  });

  it('throws ModelUnavailableError and leaves the session as it was when nothing was done', async () => {
    const session = newSession('b4-nothing');
    const before = session.constraints;
    const { mcp } = makeMcp({ search_restaurants: () => ok({ restaurants: [] }) });
    const { llm } = makeLlm([call('search_restaurants'), new Error('503')]);

    const err = await runAgentTurn({
      session,
      message: 'find something spicy under 300 with no dairy',
      mcp,
      llm,
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ModelUnavailableError);
    expect(session.history).toEqual([]);
    expect(session.constraints).toEqual(before);
    expect(session.pendingConfirmation).toBeNull();
  });

  it('says it is unknown whether the order was placed when place_order gives no answer, and keeps the confirmation', async () => {
    const session = sessionWithPreview('b4-unknown');
    const { mcp } = makeMcp(
      {
        place_order: () => {
          throw new Error('socket hang up');
        },
      },
      CART,
    );
    const { llm, inputs } = makeLlm([call('place_order', { confirmation_id: PREVIEW.confirmation_id })]);

    const res = await runAgentTurn({ session, message: 'Yes, confirm', mcp, llm });

    expect(inputs).toHaveLength(1);
    expect(res.reply).toMatch(/do not know whether/i);
    expect(res.reply).toMatch(/order panel/i);
    expect(res.reply).not.toMatch(/order (has been|was|is) placed/i);
    expect(res.state.pending_confirmation?.confirmation_id).toBe(PREVIEW.confirmation_id);
    expect(res.state.phase).toBe('confirming');
    expect(res.state.order).toBeNull();
    expect(res.tool_calls).toEqual([
      expect.objectContaining({ name: 'place_order', ok: false, error_code: 'NO_RESPONSE' }),
    ]);
    expect(session.history).toHaveLength(2);
  });

  it('keeps the high-value confirmation usable after place_order gave no answer', async () => {
    const session = sessionWithPreview('b4-unknown-high');
    session.pendingConfirmation = { ...PREVIEW, total_inr: 2655, requires_reconfirmation: true };
    session.highValuePromptShown = true;
    let attempts = 0;
    const { mcp } = makeMcp(
      {
        place_order: () => {
          attempts += 1;
          if (attempts === 1) throw new Error('socket hang up');
          return ok(ORDER);
        },
      },
      CART,
    );
    const { llm } = makeLlm([
      call('place_order', { confirmation_id: PREVIEW.confirmation_id }),
      call('place_order', { confirmation_id: PREVIEW.confirmation_id }),
      { text: 'Order placed.' },
    ]);

    const first = await runAgentTurn({ session, message: 'Yes, confirm', mcp, llm });
    expect(first.state.phase).toBe('reconfirming_high_value');

    const second = await runAgentTurn({ session, message: 'Yes, confirm', mcp, llm });
    expect(second.state.phase).toBe('ordered');
  });
});

describe('B4 over HTTP: /agent/chat error answers', () => {
  const secret = 'test-secret';

  async function post(app: ReturnType<typeof createAgentApp>, body: Record<string, unknown>) {
    const token = await signJwt({ sub: PROFILE.user_id, email: PROFILE.email, role: 'user' }, { secret });
    return app.request('/agent/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  }

  it('answers 200 with the placed order when the model fails after place_order', async () => {
    const store = new SessionStore();
    const session = store.getOrCreate(PROFILE.user_id, 'http-placed', PROFILE);
    session.cart = CART;
    session.pendingConfirmation = PREVIEW;
    const { mcp } = makeMcp({ place_order: () => ok(ORDER) }, CART);
    const { llm } = makeLlm([call('place_order', { confirmation_id: PREVIEW.confirmation_id }), new Error('timeout')]);
    const app = createAgentApp({
      jwtSecret: secret,
      sessionStore: store,
      fetchProfile: async () => PROFILE,
      createLlm: () => llm,
      createMcp: async () => mcp,
    });

    const res = await post(app, { session_id: 'http-placed', message: 'Yes, confirm' });

    expect(res.status).toBe(200);
    const json = (await res.json()) as AgentChatResponse;
    expect(json.state.phase).toBe('ordered');
    expect(json.state.order?.id).toBe(ORDER.id);
    expect(json.state.pending_confirmation).toBeNull();
    expect(json.reply).toMatch(/order (has been|was|is) placed/i);
  });

  it('answers 503 MODEL_UNAVAILABLE, with nothing changed and no key, when the model is down', async () => {
    const store = new SessionStore();
    const session = store.getOrCreate(PROFILE.user_id, 'http-down', PROFILE);
    const { mcp } = makeMcp({});
    const llm = createGemmaClient({
      apiKey: API_KEY,
      model: 'm1',
      fallbackModel: '',
      sleep: async () => {},
      fetch: (async (url: string | URL | Request) => {
        throw new TypeError(`fetch failed: ${String(url)}`);
      }) as typeof fetch,
    });
    const app = createAgentApp({
      jwtSecret: secret,
      sessionStore: store,
      fetchProfile: async () => PROFILE,
      createLlm: () => llm,
      createMcp: async () => mcp,
    });

    const res = await post(app, { session_id: 'http-down', message: 'find me a spicy dosa under 300' });

    expect(res.status).toBe(503);
    expect(res.headers.get('content-type')).toContain('application/json');
    const text = await res.text();
    const json = JSON.parse(text) as { error: { code: string; message: string } };
    expect(json.error.code).toBe('MODEL_UNAVAILABLE');
    expect(json.error.message).toMatch(/nothing (was|has been) changed/i);
    expect(text).not.toContain(API_KEY);
    expect(loggedText()).not.toContain(API_KEY);
    expect(session.history).toEqual([]);
    expect(session.constraints.max_total).toBeNull();
  });

  it('answers 500 INTERNAL_ERROR as JSON for anything else, logged without the key', async () => {
    const app = createAgentApp({
      jwtSecret: secret,
      fetchProfile: async () => PROFILE,
      createLlm: () => makeLlm([]).llm,
      createMcp: async () => {
        throw new Error(`cannot connect to MCP, url had ?key=${API_KEY}`);
      },
    });

    const res = await post(app, { message: 'find me a dosa' });

    expect(res.status).toBe(500);
    expect(res.headers.get('content-type')).toContain('application/json');
    const text = await res.text();
    const json = JSON.parse(text) as { error: { code: string; message: string } };
    expect(json.error.code).toBe('INTERNAL_ERROR');
    expect(text).not.toContain('MCP');
    expect(text).not.toContain(API_KEY);
    expect(errorLog).toHaveBeenCalled();
    expect(loggedText()).toContain('cannot connect to MCP');
    expect(loggedText()).not.toContain(API_KEY);
  });

  it('answers 500 INTERNAL_ERROR when a tool call throws before anything was done', async () => {
    const { mcp } = makeMcp({
      search_restaurants: () => {
        throw new Error('socket hang up');
      },
    });
    const app = createAgentApp({
      jwtSecret: secret,
      fetchProfile: async () => PROFILE,
      createLlm: () => makeLlm([call('search_restaurants')]).llm,
      createMcp: async () => mcp,
    });

    const res = await post(app, { message: 'find me a dosa' });

    expect(res.status).toBe(500);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe('INTERNAL_ERROR');
  });
});

describe('budget remark, dish diet and delivery area', () => {
  it('adds by how much a preview is over the budget, without blocking', async () => {
    const session = newSession('budget-over');
    session.cart = CART;
    const { mcp } = makeMcp({ preview_order: () => ok(PREVIEW) }, CART);
    const { llm } = makeLlm([call('preview_order'), { text: 'Your total is ₹555. Shall I place it?' }]);

    const res = await runAgentTurn({ session, message: 'order it, budget is under 300', mcp, llm });

    expect(res.constraints.max_total).toBe(300);
    expect(res.reply).toContain('Your total is ₹555. Shall I place it?');
    expect(res.reply).toContain('₹255 over your budget of ₹300');
    expect(res.state.phase).toBe('confirming');
    expect(res.state.pending_confirmation).not.toBeNull();
    expect(session.history.at(-1)?.content).toBe(res.reply);
  });

  it('adds no remark when the preview is within the budget', async () => {
    const session = newSession('budget-ok');
    session.cart = CART;
    const { mcp } = makeMcp({ preview_order: () => ok(PREVIEW) }, CART);
    const { llm } = makeLlm([call('preview_order'), { text: 'Your total is ₹555. Shall I place it?' }]);

    const res = await runAgentTurn({ session, message: 'order it under 600', mcp, llm });

    expect(res.reply).toBe('Your total is ₹555. Shall I place it?');
  });

  it('adds the budget remark to the reply built without the model', async () => {
    const session = newSession('budget-fallback');
    session.cart = CART;
    const { mcp } = makeMcp({ preview_order: () => ok(PREVIEW) }, CART);
    const { llm } = makeLlm([call('preview_order'), new Error('503')]);

    const res = await runAgentTurn({ session, message: 'order it under 300', mcp, llm });

    expect(res.reply).toContain('₹255 over your budget of ₹300');
  });

  it('counts OUT_OF_DELIVERY_AREA as a policy refusal', async () => {
    const session = newSession('area');
    const { mcp } = makeMcp({
      add_to_cart: () =>
        toolError('OUT_OF_DELIVERY_AREA', 'This restaurant is in Mumbai; delivery is only within Bengaluru.'),
    });
    const { llm } = makeLlm([
      call('add_to_cart', { dish_id: DISH.id, quantity: 1 }),
      { text: 'Sorry, that restaurant is in Mumbai and I can only deliver within Bengaluru.' },
    ]);

    const res = await runAgentTurn({ session, message: 'add the paneer biryani from the Mumbai place', mcp, llm });

    expect(res.state.phase).toBe('refused');
    expect(res.tool_calls).toEqual([
      expect.objectContaining({ name: 'add_to_cart', ok: false, error_code: 'OUT_OF_DELIVERY_AREA' }),
    ]);
  });

  it('tells the model that delivery is only within the profile city', () => {
    const session = newSession('prompt-city');
    session.constraints.city = 'Mumbai';
    const prompt = buildSystemPrompt(session);
    expect(prompt).toMatch(/DELIVERY AREA/);
    expect(prompt).toMatch(/only within Bengaluru/);
  });

  it('tells the model about the diet of this turn\'s dish request, for this turn only', async () => {
    const nonveg: UserProfile = { ...PROFILE, diet: 'nonveg' };
    const session = newSession('dish-diet', nonveg);
    const { mcp } = makeMcp({});
    const { llm, inputs } = makeLlm([{ text: 'Which one?' }, { text: 'Which one?' }]);

    await runAgentTurn({ session, message: 'add a veg biryani', mcp, llm });
    await runAgentTurn({ session, message: 'add a biryani', mcp, llm });

    expect(buildSystemPrompt(session, { dishDiet: 'veg' })).toMatch(/this turn.*veg/i);
    expect(buildSystemPrompt(session)).not.toMatch(/dish_diet_this_turn/);
    // The second turn never carries the first turn's dish diet.
    expect(inputs[1]?.systemInstruction).not.toMatch(/dish_diet_this_turn/);
  });
});

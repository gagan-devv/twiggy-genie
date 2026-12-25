// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CartItemView, CartView, Order, OrderPreview, OrderStatus } from '@twiggy/shared';
import { App } from '../src/App';
import { apiClient } from '../src/api/client';
import { AuthGate } from '../src/components/AuthGate';
import { pickRecordingType } from '../src/components/ChatPanel';

type Reply = { status?: number; body: unknown };
type Handler = (init?: RequestInit) => Reply | Promise<Reply>;

const routes = new Map<string, Handler>();
const calls: { key: string; body: unknown }[] = [];

function route(key: string, reply: Reply | Handler) {
  routes.set(key, typeof reply === 'function' ? reply : () => reply);
}

function countCalls(key: string): number {
  return calls.filter((c) => c.key === key).length;
}

function deferred() {
  let resolve!: (reply: Reply) => void;
  const promise = new Promise<Reply>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ORDER_ID = '44444444-4444-4444-8444-444444444444';

const AUTH = {
  token: 'token-1',
  profile: {
    user_id: USER_ID,
    email: 'aarav@example.com',
    name: 'Aarav',
    diet: 'veg',
    allergens: [],
    default_city: 'Bengaluru',
    default_address: 'MG Road, Bengaluru',
    default_lat: 12.97,
    default_lng: 77.59,
    budget_cap: null,
  },
};

function item(dishId: string, name: string, price: number): CartItemView {
  return {
    dish_id: dishId,
    name,
    veg_type: 'veg',
    jain_friendly: false,
    allergens: [],
    unit_price: price,
    quantity: 1,
    line_total: price,
    prep_minutes: 15,
    notes: null,
  };
}

const BIRYANI = item('D0002', 'Paneer Biryani', 250);
const RAITA = item('D0003', 'Boondi Raita', 60);

function cartOf(items: CartItemView[]): CartView {
  const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
  return {
    cart_id: '22222222-2222-4222-8222-222222222222',
    user_id: USER_ID,
    restaurant_id: items.length ? 'R001' : null,
    restaurant_name: items.length ? 'Chaat Hub 1' : null,
    restaurant_is_open: items.length ? true : null,
    items,
    subtotal_inr: subtotal,
    delivery_fee_inr: 0,
    taxes_inr: 0,
    total_inr: subtotal,
    item_count: items.length,
    cart_hash: `hash-${items.map((i) => i.dish_id).join('-')}`,
  };
}

function orderOf(
  status: OrderStatus,
  id = ORDER_ID,
  createdAt = '2026-12-25T10:00:00.000Z',
): Order {
  return {
    id,
    user_id: USER_ID,
    restaurant_id: 'R001',
    restaurant_name: 'Chaat Hub 1',
    confirmation_id: '33333333-3333-4333-8333-333333333333',
    status,
    items: [BIRYANI],
    subtotal_inr: 250,
    delivery_fee_inr: 30,
    taxes_inr: 13,
    total_inr: 293,
    eta_minutes: 25,
    delivery_address: 'MG Road, Bengaluru',
    events: [],
    created_at: createdAt,
    updated_at: createdAt,
  };
}

function previewOf(cart: CartView): OrderPreview {
  return {
    confirmation_id: '33333333-3333-4333-8333-333333333333',
    cart_hash: cart.cart_hash,
    restaurant_id: 'R001',
    restaurant_name: 'Chaat Hub 1',
    items: cart.items,
    subtotal_inr: cart.subtotal_inr,
    delivery_fee_inr: 30,
    taxes_inr: 13,
    total_inr: cart.subtotal_inr + 43,
    eta_minutes: 25,
    delivery_address: 'MG Road, Bengaluru',
    requires_reconfirmation: false,
    high_value_threshold_inr: 2000,
    expires_at: '2026-12-25T10:10:00.000Z',
  };
}

function chatReply(
  reply: string,
  state: { cart?: CartView | null; pending_confirmation?: OrderPreview | null; order?: Order | null },
) {
  return {
    session_id: '55555555-5555-4555-8555-555555555555',
    reply,
    constraints: {
      city: 'Bengaluru',
      diet: 'veg',
      allergens: [],
      max_total: null,
      max_eta: null,
      min_spice: null,
      delivery_address: 'MG Road, Bengaluru',
    },
    state: { phase: 'idle', cart: null, pending_confirmation: null, order: null, ...state },
    tool_calls: [],
    latency_ms: 5,
  };
}

async function signIn() {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'aarav@example.com' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret-1' } });
  fireEvent.submit(screen.getByLabelText('Email').closest('form')!);
  await screen.findByText('Sign Out');
  await settle();
}

async function say(text: string) {
  fireEvent.change(screen.getByLabelText('Chat message'), { target: { value: text } });
  fireEvent.submit(screen.getByLabelText('Chat message').closest('form')!);
  await settle();
}

function sidebar() {
  return within(screen.getByLabelText('Cart and order summary'));
}

beforeEach(() => {
  routes.clear();
  calls.length = 0;
  route('POST /auth/login', { body: AUTH });
  route('GET /api/cart', { body: cartOf([]) });
  route('GET /api/orders', { body: { orders: [] } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${url}`;
      calls.push({ key, body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body });
      const handler = routes.get(key);
      const reply = handler
        ? await handler(init)
        : { status: 404, body: { error: { code: 'NOT_FOUND', message: `No route ${key}` } } };
      const status = reply.status ?? 200;
      return { ok: status < 400, status, json: async () => reply.body };
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});

describe('cart and order after sign-in, New Chat and a failed message (B2, B7)', () => {
  it('shows the saved cart and the running order after sign-in', async () => {
    route('GET /api/cart', { body: cartOf([BIRYANI]) });
    route('GET /api/orders', {
      body: {
        orders: [
          orderOf('DELIVERED', '66666666-6666-4666-8666-666666666666'),
          orderOf('PREPARING'),
          orderOf('PLACED', '77777777-7777-4777-8777-777777777777'),
        ],
      },
    });
    render(<App />);
    await signIn();

    expect(sidebar().getByText('1x Paneer Biryani')).toBeInTheDocument();
    const status = within(screen.getByLabelText('Order status'));
    expect(status.getByText('PREPARING')).toBeInTheDocument();
    expect(status.getByText(`Order #${ORDER_ID.slice(0, 8)}`)).toBeInTheDocument();
  });

  it('shows no order after sign-in when none is still running', async () => {
    route('GET /api/orders', { body: { orders: [orderOf('CANCELLED'), orderOf('DELIVERED')] } });
    render(<App />);
    await signIn();

    expect(countCalls('GET /api/orders')).toBe(1);
    expect(screen.queryByLabelText('Order status')).not.toBeInTheDocument();
  });

  it('loads the cart again after New Chat', async () => {
    render(<App />);
    await signIn();
    expect(sidebar().getByText('Your cart is empty.')).toBeInTheDocument();

    route('GET /api/cart', { body: cartOf([BIRYANI]) });
    fireEvent.click(screen.getByText('New Chat'));
    await settle();

    expect(sidebar().getByText('1x Paneer Biryani')).toBeInTheDocument();
  });

  it('after a failed message shows the server text, puts the text back and reloads cart and order (B4)', async () => {
    render(<App />);
    await signIn();
    route('POST /agent/chat', {
      status: 503,
      body: {
        error: {
          code: 'MODEL_UNAVAILABLE',
          message: 'The assistant is not available right now. Nothing was changed.',
        },
      },
    });
    route('GET /api/cart', { body: cartOf([BIRYANI]) });
    route('GET /api/orders', { body: { orders: [orderOf('PLACED')] } });

    await say('add a paneer biryani');

    expect(screen.getByRole('alert')).toHaveTextContent(
      'The assistant is not available right now. Nothing was changed.',
    );
    expect(screen.getByLabelText('Chat message')).toHaveValue('add a paneer biryani');
    expect(screen.getByLabelText('Chat message')).toBeEnabled();
    expect(screen.queryByText('You')).not.toBeInTheDocument();
    expect(sidebar().getByText('1x Paneer Biryani')).toBeInTheDocument();
    expect(sidebar().getByText('PLACED')).toBeInTheDocument();
  });

  it('drops a shown confirmation when the reloaded cart is a different one', async () => {
    const cart = cartOf([BIRYANI]);
    route('GET /api/cart', { body: cart });
    render(<App />);
    await signIn();
    route('POST /agent/chat', {
      body: chatReply('Shall I place it?', { cart, pending_confirmation: previewOf(cart) }),
    });
    await say('order it');
    expect(screen.getByLabelText('Order confirmation')).toBeInTheDocument();

    route('POST /agent/chat', {
      status: 500,
      body: { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.' } },
    });
    route('GET /api/cart', { body: cartOf([]) });
    route('GET /api/orders', { body: { orders: [orderOf('PLACED')] } });
    await say('yes, confirm');

    expect(screen.queryByLabelText('Order confirmation')).not.toBeInTheDocument();
    expect(sidebar().getByText('PLACED')).toBeInTheDocument();
  });
});

describe('order panel and chat replies', () => {
  it('keeps the shown order when a chat reply carries no order', async () => {
    route('GET /api/orders', { body: { orders: [orderOf('PREPARING')] } });
    render(<App />);
    await signIn();
    expect(sidebar().getByText('PREPARING')).toBeInTheDocument();

    route('POST /agent/chat', { body: chatReply('Hello.', { order: null }) });
    await say('hi');

    expect(screen.getByText('Hello.')).toBeInTheDocument();
    expect(sidebar().getByText('PREPARING')).toBeInTheDocument();
  });

  it('reloads cart and order when a tool call got no answer, over an older finished order', async () => {
    const cart = cartOf([BIRYANI]);
    const oldId = '66666666-6666-4666-8666-666666666666';
    route('GET /api/cart', { body: cart });
    render(<App />);
    await signIn();
    route('POST /agent/chat', {
      body: chatReply('Your earlier order was delivered.', { cart, order: orderOf('DELIVERED', oldId) }),
    });
    await say('where is my last order?');
    expect(sidebar().getByText('DELIVERED')).toBeInTheDocument();

    route('POST /agent/chat', {
      body: {
        ...chatReply('I could not find out whether the order was placed. Check the order panel.', {
          cart,
          pending_confirmation: previewOf(cart),
          order: orderOf('DELIVERED', oldId),
        }),
        tool_calls: [{ name: 'place_order', args: {}, ok: false, error_code: 'NO_RESPONSE' }],
      },
    });
    route('GET /api/cart', { body: cartOf([]) });
    route('GET /api/orders', { body: { orders: [orderOf('PLACED'), orderOf('DELIVERED', oldId)] } });
    await say('yes, confirm');

    const status = within(screen.getByLabelText('Order status'));
    expect(status.getByText('PLACED')).toBeInTheDocument();
    expect(status.getByText(`Order #${ORDER_ID.slice(0, 8)}`)).toBeInTheDocument();
    expect(sidebar().getByText('Your cart is empty.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Order confirmation')).not.toBeInTheDocument();
  });
});

describe('an order never goes back (R3)', () => {
  const OLD_ID = '66666666-6666-4666-8666-666666666666';
  const EARLIER = '2026-12-25T08:00:00.000Z';

  async function reply(order: Order) {
    route('POST /agent/chat', { body: chatReply('Here you are.', { order }) });
    await say('where is my order?');
  }

  function shown() {
    const status = within(screen.getByLabelText('Order status'));
    return {
      status: status.getByText(/^[A-Z_]+$/).textContent,
      id: status.getByText(/^Order #/).textContent,
    };
  }
  const CURRENT = `Order #${ORDER_ID.slice(0, 8)}`;

  it('keeps DELIVERED from the status reads against the older copy in a chat reply', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    route('GET /api/orders', { body: { orders: [orderOf('PLACED')] } });
    route(`GET /api/orders/${ORDER_ID}`, { body: orderOf('DELIVERED') });
    render(<App />);
    await signIn();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    await settle();
    expect(shown().status).toBe('DELIVERED');

    await reply(orderOf('PLACED'));
    expect(shown().status).toBe('DELIVERED');
  });

  it.each<[OrderStatus, OrderStatus]>([
    ['ACCEPTED', 'PLACED'],
    ['OUT_FOR_DELIVERY', 'PREPARING'],
    ['CANCELLED', 'OUT_FOR_DELIVERY'],
    ['CANCELLED', 'DELIVERED'],
    ['DELIVERED', 'CANCELLED'],
  ])('keeps %s when a chat reply says %s', async (now, stale) => {
    render(<App />);
    await signIn();
    await reply(orderOf(now));
    await reply(orderOf(stale));
    expect(shown().status).toBe(now);
  });

  it('moves on to a later status and to a newer order from a chat reply', async () => {
    render(<App />);
    await signIn();
    await reply(orderOf('DELIVERED', OLD_ID, EARLIER));
    await reply(orderOf('PLACED'));
    expect(shown()).toEqual({ status: 'PLACED', id: CURRENT });
    await reply(orderOf('PREPARING'));
    expect(shown().status).toBe('PREPARING');
  });

  it('does not replace a newer order by an older one from a chat reply', async () => {
    route('GET /api/orders', { body: { orders: [orderOf('PREPARING')] } });
    render(<App />);
    await signIn();
    await reply(orderOf('PLACED', OLD_ID, EARLIER));
    expect(shown()).toEqual({ status: 'PREPARING', id: CURRENT });
  });

  async function loadList(...orders: Order[]) {
    route('GET /api/orders', { body: { orders } });
    fireEvent.click(screen.getByText('New Chat'));
    await settle();
  }
  const OLD = `Order #${OLD_ID.slice(0, 8)}`;

  it.each<OrderStatus>(['CANCELLED', 'DELIVERED'])(
    'replaces a newer %s order by an older running one from the order list (S3)',
    async (ended) => {
      render(<App />);
      await signIn();
      await reply(orderOf(ended));
      await loadList(orderOf(ended), orderOf('PREPARING', OLD_ID, EARLIER));
      expect(shown()).toEqual({ status: 'PREPARING', id: OLD });
    },
  );

  it('shows an older running order when the list says that the shown one has ended (S3)', async () => {
    render(<App />);
    await signIn();
    await reply(orderOf('PLACED'));
    await loadList(orderOf('CANCELLED'), orderOf('PREPARING', OLD_ID, EARLIER));
    expect(shown()).toEqual({ status: 'PREPARING', id: OLD });
  });

  it('replaces a newer finished order by an older running one from a chat reply (S3)', async () => {
    render(<App />);
    await signIn();
    await reply(orderOf('DELIVERED'));
    await reply(orderOf('PREPARING', OLD_ID, EARLIER));
    expect(shown()).toEqual({ status: 'PREPARING', id: OLD });
  });

  it('does not replace a running order by a newer finished one from a chat reply (S3)', async () => {
    route('GET /api/orders', { body: { orders: [orderOf('PREPARING', OLD_ID, EARLIER)] } });
    render(<App />);
    await signIn();
    await reply(orderOf('CANCELLED'));
    expect(shown()).toEqual({ status: 'PREPARING', id: OLD });
  });

  it('does not bring a finished order back by an old copy after the panel has moved on (S3)', async () => {
    render(<App />);
    await signIn();
    await reply(orderOf('CANCELLED'));
    await loadList(orderOf('CANCELLED'), orderOf('PREPARING', OLD_ID, EARLIER));
    await reply(orderOf('PLACED'));
    expect(shown()).toEqual({ status: 'PREPARING', id: OLD });
    await loadList(orderOf('PLACED'), orderOf('PREPARING', OLD_ID, EARLIER));
    expect(shown()).toEqual({ status: 'PREPARING', id: OLD });
  });

  it('keeps an order that ends in the panel, also when a newer one had ended before', async () => {
    render(<App />);
    await signIn();
    await reply(orderOf('CANCELLED'));
    await reply(orderOf('PREPARING', OLD_ID, EARLIER));
    await reply(orderOf('DELIVERED', OLD_ID, EARLIER));
    expect(shown()).toEqual({ status: 'DELIVERED', id: OLD });
  });

  it.each<OrderStatus>(['CANCELLED', 'DELIVERED'])(
    'reads the order list once when a chat reply says %s, and shows the order still running (U5)',
    async (ended) => {
      render(<App />);
      await signIn();
      await reply(orderOf('PLACED'));
      route('GET /api/orders', {
        body: { orders: [orderOf(ended), orderOf('PREPARING', OLD_ID, EARLIER)] },
      });
      const before = countCalls('GET /api/orders');
      await reply(orderOf(ended));
      expect(shown()).toEqual({ status: 'PREPARING', id: OLD });
      await reply(orderOf(ended));
      expect(countCalls('GET /api/orders')).toBe(before + 1);
    },
  );

  it('reads the order list once when a status read says that the order ended (U5)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    route('GET /api/orders', { body: { orders: [orderOf('PLACED')] } });
    route(`GET /api/orders/${ORDER_ID}`, { body: orderOf('DELIVERED') });
    render(<App />);
    await signIn();
    // The list may still hold the old copy of the order that ended.
    route('GET /api/orders', {
      body: { orders: [orderOf('PLACED'), orderOf('PREPARING', OLD_ID, EARLIER)] },
    });
    route(`GET /api/orders/${OLD_ID}`, { body: orderOf('PREPARING', OLD_ID, EARLIER) });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    await settle();
    expect(shown()).toEqual({ status: 'PREPARING', id: OLD });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await settle();
    expect(countCalls('GET /api/orders')).toBe(2);
    expect(countCalls(`GET /api/orders/${OLD_ID}`)).toBe(2);
  });

  it('keeps showing the order that ended when no other one is running (U5)', async () => {
    render(<App />);
    await signIn();
    await reply(orderOf('PLACED'));
    route('GET /api/orders', {
      body: { orders: [orderOf('CANCELLED'), orderOf('DELIVERED', OLD_ID, EARLIER)] },
    });
    await reply(orderOf('CANCELLED'));
    expect(countCalls('GET /api/orders')).toBe(2);
    expect(shown()).toEqual({ status: 'CANCELLED', id: CURRENT });
  });

  it('keeps the status against an older copy in the order list', async () => {
    render(<App />);
    await signIn();
    await reply(orderOf('OUT_FOR_DELIVERY'));
    route('GET /api/orders', { body: { orders: [orderOf('ACCEPTED')] } });
    fireEvent.click(screen.getByText('New Chat'));
    await settle();
    expect(shown().status).toBe('OUT_FOR_DELIVERY');
  });
});

describe('quick prompts (R6)', () => {
  const PROMPT = 'Show me open restaurants near me';

  function failChat() {
    route('POST /agent/chat', {
      status: 503,
      body: { error: { code: 'MODEL_UNAVAILABLE', message: 'Not available right now.' } },
    });
  }

  it('puts the text in the input when the message fails', async () => {
    render(<App />);
    await signIn();
    failChat();
    fireEvent.click(screen.getByRole('button', { name: PROMPT }));
    await settle();

    expect(screen.getByRole('alert')).toHaveTextContent('Not available right now.');
    expect(screen.getByLabelText('Chat message')).toHaveValue(PROMPT);
  });

  it('does not overwrite text the user had already typed', async () => {
    render(<App />);
    await signIn();
    failChat();
    fireEvent.change(screen.getByLabelText('Chat message'), { target: { value: 'no onions' } });
    fireEvent.click(screen.getByRole('button', { name: PROMPT }));
    await settle();

    expect(screen.getByLabelText('Chat message')).toHaveValue('no onions');
    expect(screen.getByRole('button', { name: PROMPT })).toBeEnabled();
  });
});

describe('session of a failed message (S4)', () => {
  const SESSION = '88888888-8888-4888-8888-888888888888';

  async function failFirst(body: object) {
    render(<App />);
    await signIn();
    route('POST /agent/chat', {
      status: 503,
      body: { error: { code: 'MODEL_UNAVAILABLE', message: 'Not available right now.' }, ...body },
    });
    await say('I am allergic to dairy');
    expect(screen.getByRole('alert')).toHaveTextContent('Not available right now.');
    route('POST /agent/chat', { body: chatReply('Hello.', {}) });
  }

  const sent = () => calls.filter((c) => c.key === 'POST /agent/chat').map((c) => c.body);

  it('goes on with the session id of the error body', async () => {
    await failFirst({ session_id: SESSION });
    await say('hi');
    expect(sent()[1]).toEqual({ session_id: SESSION, message: 'hi' });
  });

  it('sends no session id when the error body has none', async () => {
    await failFirst({});
    await say('hi');
    expect(sent()[1]).toEqual({ message: 'hi' });
  });

  it('starts fresh after New Chat, and resets the kept session', async () => {
    await failFirst({ session_id: SESSION });
    route('POST /agent/reset', { body: { ok: true } });
    fireEvent.click(screen.getByText('New Chat'));
    await settle();
    expect(calls.find((c) => c.key === 'POST /agent/reset')?.body).toEqual({ session_id: SESSION });
    await say('hi');
    expect(sent()[1]).toEqual({ message: 'hi' });
  });
});

describe('New Chat while the reset is running (R12)', () => {
  async function startReset() {
    const cart = cartOf([BIRYANI]);
    route('GET /api/cart', { body: cart });
    render(<App />);
    await signIn();
    route('POST /agent/chat', {
      body: chatReply('Shall I place it?', { cart, pending_confirmation: previewOf(cart) }),
    });
    await say('order it');
    const reset = deferred();
    route('POST /agent/reset', () => reset.promise);
    fireEvent.click(screen.getByText('New Chat'));
    await settle();
    expect(countCalls('POST /agent/reset')).toBe(1);
    return reset;
  }

  it('sends nothing until the reset is finished, then starts a new session', async () => {
    const reset = await startReset();

    expect(screen.getByLabelText('Chat message')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Confirm Order' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Empty cart' })).toBeDisabled();
    expect(screen.getByText('New Chat')).toBeDisabled();
    await say('make it two');
    expect(countCalls('POST /agent/chat')).toBe(1);

    reset.resolve({ body: { ok: true } });
    await settle();
    expect(screen.queryByLabelText('Order confirmation')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Chat message')).toBeEnabled();

    route('POST /agent/chat', { body: chatReply('Hello.', {}) });
    await say('hi');
    const sent = calls.filter((c) => c.key === 'POST /agent/chat');
    expect(sent).toHaveLength(2);
    expect(sent[1].body).toEqual({ message: 'hi' });
    expect(screen.getByText('Hello.')).toBeInTheDocument();
  });

  it('can send again when the reset fails', async () => {
    const reset = await startReset();
    reset.resolve({ status: 500, body: { error: { code: 'INTERNAL_ERROR', message: 'No.' } } });
    await settle();
    expect(screen.getByLabelText('Chat message')).toBeEnabled();
    expect(screen.queryByText('Shall I place it?')).not.toBeInTheDocument();
  });

  it('does not block the next sign-in after signing out during a reset', async () => {
    const reset = await startReset();
    fireEvent.click(screen.getByText('Sign Out'));
    await signIn();
    expect(screen.getByLabelText('Chat message')).toBeEnabled();

    reset.resolve({ body: { ok: true } });
    await settle();
    expect(screen.getByLabelText('Chat message')).toBeEnabled();
  });
});

describe('order status while an order is running (B2)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    route('GET /api/orders', { body: { orders: [orderOf('PLACED')] } });
  });

  async function wait(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
    await settle();
  }

  it('reads the status every 15 s and stops at DELIVERED', async () => {
    render(<App />);
    await signIn();
    route(`GET /api/orders/${ORDER_ID}`, { body: orderOf('PREPARING') });

    await wait(14_000);
    expect(countCalls(`GET /api/orders/${ORDER_ID}`)).toBe(0);
    await wait(1_000);
    expect(countCalls(`GET /api/orders/${ORDER_ID}`)).toBe(1);
    expect(sidebar().getByText('PREPARING')).toBeInTheDocument();

    route(`GET /api/orders/${ORDER_ID}`, { body: orderOf('DELIVERED') });
    await wait(15_000);
    expect(sidebar().getByText('DELIVERED')).toBeInTheDocument();
    await wait(60_000);
    expect(countCalls(`GET /api/orders/${ORDER_ID}`)).toBe(2);
  });

  it('stops at CANCELLED', async () => {
    render(<App />);
    await signIn();
    route(`GET /api/orders/${ORDER_ID}`, { body: orderOf('CANCELLED') });

    await wait(15_000);
    expect(sidebar().getByText('CANCELLED')).toBeInTheDocument();
    await wait(60_000);
    expect(countCalls(`GET /api/orders/${ORDER_ID}`)).toBe(1);
  });

  it('does not read in a hidden tab, and reads again when the tab is shown', async () => {
    render(<App />);
    await signIn();
    route(`GET /api/orders/${ORDER_ID}`, { body: orderOf('PREPARING') });

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    await wait(45_000);
    expect(countCalls(`GET /api/orders/${ORDER_ID}`)).toBe(0);

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    fireEvent(document, new Event('visibilitychange'));
    await settle();
    expect(countCalls(`GET /api/orders/${ORDER_ID}`)).toBe(1);
    expect(sidebar().getByText('PREPARING')).toBeInTheDocument();
  });

  it('shows the order state of a chat reply and keeps it against a late status answer', async () => {
    render(<App />);
    await signIn();
    const late = deferred();
    route(`GET /api/orders/${ORDER_ID}`, () => late.promise);
    await wait(15_000);
    expect(countCalls(`GET /api/orders/${ORDER_ID}`)).toBe(1);

    route('POST /agent/chat', {
      body: chatReply('Your order is cancelled.', { order: orderOf('CANCELLED') }),
    });
    await say('cancel my order');
    expect(sidebar().getByText('CANCELLED')).toBeInTheDocument();

    late.resolve({ body: orderOf('PREPARING') });
    await settle();
    expect(sidebar().getByText('CANCELLED')).toBeInTheDocument();
    expect(sidebar().queryByText('PREPARING')).not.toBeInTheDocument();
  });

  it('stops reading after sign-out', async () => {
    render(<App />);
    await signIn();
    fireEvent.click(screen.getByText('Sign Out'));
    await wait(60_000);
    expect(countCalls(`GET /api/orders/${ORDER_ID}`)).toBe(0);
  });
});

describe('late answers', () => {
  it('does not show a cart that arrives after sign-out', async () => {
    const late = deferred();
    route('GET /api/cart', () => late.promise);
    render(<App />);
    await signIn();
    fireEvent.click(screen.getByText('Sign Out'));

    route('GET /api/cart', { body: cartOf([]) });
    await signIn();
    late.resolve({ body: cartOf([BIRYANI]) });
    await settle();

    expect(sidebar().getByText('Your cart is empty.')).toBeInTheDocument();
    expect(sidebar().queryByText('1x Paneer Biryani')).not.toBeInTheDocument();
  });

  it('does not show a chat reply that arrives after sign-out', async () => {
    const late = deferred();
    route('POST /agent/chat', () => late.promise);
    render(<App />);
    await signIn();
    await say('add a paneer biryani');
    fireEvent.click(screen.getByText('Sign Out'));

    await signIn();
    expect(screen.getByLabelText('Chat message')).toBeEnabled();
    late.resolve({ body: chatReply('Added one Paneer Biryani.', { cart: cartOf([BIRYANI]) }) });
    await settle();

    expect(screen.queryByText('Added one Paneer Biryani.')).not.toBeInTheDocument();
    expect(sidebar().getByText('Your cart is empty.')).toBeInTheDocument();
    expect(screen.getByLabelText('Chat message')).toBeEnabled();
  });

  it('keeps the cart of a chat reply against an older cart read', async () => {
    render(<App />);
    await signIn();
    const late = deferred();
    route('GET /api/cart', () => late.promise);
    fireEvent.click(screen.getByText('New Chat'));
    await settle();

    route('POST /agent/chat', {
      body: chatReply('Added one Paneer Biryani.', { cart: cartOf([BIRYANI]) }),
    });
    await say('add a paneer biryani');
    late.resolve({ body: cartOf([]) });
    await settle();

    expect(sidebar().getByText('1x Paneer Biryani')).toBeInTheDocument();
  });
});

describe('cart buttons', () => {
  async function openWithConfirmation() {
    const cart = cartOf([BIRYANI, RAITA]);
    route('GET /api/cart', { body: cart });
    render(<App />);
    await signIn();
    route('POST /agent/chat', {
      body: chatReply('Shall I place it?', { cart, pending_confirmation: previewOf(cart) }),
    });
    await say('order it');
    expect(screen.getByLabelText('Order confirmation')).toBeInTheDocument();
  }

  it('removes one dish and clears the shown confirmation', async () => {
    await openWithConfirmation();
    route('PATCH /api/cart/items/D0002', { body: cartOf([RAITA]) });

    const remove = screen.getByRole('button', { name: 'Remove Paneer Biryani from cart' });
    expect(remove.tagName).toBe('BUTTON');
    expect(remove).toHaveAttribute('type', 'button');
    fireEvent.click(remove);
    await settle();

    expect(calls.find((c) => c.key === 'PATCH /api/cart/items/D0002')?.body).toEqual({
      quantity: 0,
    });
    expect(sidebar().queryByText('1x Paneer Biryani')).not.toBeInTheDocument();
    expect(sidebar().getByText('1x Boondi Raita')).toBeInTheDocument();
    expect(screen.queryByLabelText('Order confirmation')).not.toBeInTheDocument();
  });

  it('empties the cart and clears the shown confirmation', async () => {
    await openWithConfirmation();
    route('DELETE /api/cart', { body: cartOf([]) });

    fireEvent.click(screen.getByRole('button', { name: 'Empty cart' }));
    await settle();

    expect(countCalls('DELETE /api/cart')).toBe(1);
    expect(sidebar().getByText('Your cart is empty.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Empty cart' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Order confirmation')).not.toBeInTheDocument();
  });

  it('are disabled while a message is being sent', async () => {
    await openWithConfirmation();
    const pending = deferred();
    route('POST /agent/chat', () => pending.promise);
    await say('make it two');

    expect(screen.getByRole('button', { name: 'Remove Paneer Biryani from cart' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Empty cart' })).toBeDisabled();

    pending.resolve({ body: chatReply('Done.', { cart: cartOf([BIRYANI, RAITA]) }) });
    await settle();
    expect(screen.getByRole('button', { name: 'Empty cart' })).toBeEnabled();
  });

  it('block sending and confirming until the cart change is answered', async () => {
    await openWithConfirmation();
    const pending = deferred();
    route('DELETE /api/cart', () => pending.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Empty cart' }));
    await settle();

    expect(screen.getByLabelText('Chat message')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Confirm Order' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove Boondi Raita from cart' })).toBeDisabled();

    pending.resolve({ body: cartOf([]) });
    await settle();
    expect(screen.getByLabelText('Chat message')).toBeEnabled();
  });

  it('show the server text and the real cart when a change is refused', async () => {
    await openWithConfirmation();
    route('DELETE /api/cart', {
      status: 500,
      body: { error: { code: 'INTERNAL_ERROR', message: 'Could not empty the cart.' } },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Empty cart' }));
    await settle();

    expect(screen.getByRole('alert')).toHaveTextContent('Could not empty the cart.');
    expect(screen.getByRole('button', { name: 'Remove Paneer Biryani from cart' })).toBeEnabled();
    expect(countCalls('GET /api/cart')).toBe(2);
  });
});

describe('register form (B8)', () => {
  function openRegister() {
    render(<AuthGate onAuthenticated={() => {}} />);
    fireEvent.click(screen.getByText('Create Account'));
  }

  it('sets the default address of the chosen city', () => {
    openRegister();
    expect(screen.getByLabelText('Delivery Address')).toHaveValue('MG Road, Bengaluru');

    fireEvent.change(screen.getByLabelText('City'), { target: { value: 'Mumbai' } });
    expect(screen.getByLabelText('Delivery Address')).toHaveValue('Bandra West, Mumbai');

    fireEvent.change(screen.getByLabelText('City'), { target: { value: 'Pune' } });
    expect(screen.getByLabelText('Delivery Address')).toHaveValue('Koregaon Park, Pune');
  });

  it('keeps an address the user typed', () => {
    openRegister();
    fireEvent.change(screen.getByLabelText('Delivery Address'), {
      target: { value: '12 Linking Road, Mumbai' },
    });
    fireEvent.change(screen.getByLabelText('City'), { target: { value: 'Mumbai' } });
    expect(screen.getByLabelText('Delivery Address')).toHaveValue('12 Linking Road, Mumbai');
  });

  it('follows the city again once the typed address is cleared', () => {
    openRegister();
    fireEvent.change(screen.getByLabelText('Delivery Address'), { target: { value: 'x' } });
    fireEvent.change(screen.getByLabelText('Delivery Address'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('City'), { target: { value: 'Delhi' } });
    expect(screen.getByLabelText('Delivery Address')).toHaveValue('Connaught Place, Delhi');
  });
});

describe('voice recording type (B1)', () => {
  function supporting(...types: string[]) {
    vi.stubGlobal('MediaRecorder', { isTypeSupported: (t: string) => types.includes(t) });
  }

  it('takes the first supported type of webm with opus, webm, mp4', () => {
    supporting('audio/webm;codecs=opus', 'audio/webm', 'audio/mp4');
    expect(pickRecordingType()).toBe('audio/webm;codecs=opus');
    supporting('audio/webm', 'audio/mp4');
    expect(pickRecordingType()).toBe('audio/webm');
    supporting('audio/mp4');
    expect(pickRecordingType()).toBe('audio/mp4');
  });

  it('leaves the choice to the browser when none is supported', () => {
    supporting();
    expect(pickRecordingType()).toBeUndefined();
  });

  it('uploads the base type with a fitting file name', async () => {
    route('POST /api/voice/transcribe', { body: { transcript: 'paneer', language_code: 'en-IN' } });
    await apiClient.transcribeVoice('token-1', new Blob(['x'], { type: 'audio/mp4' }), 2);
    await apiClient.transcribeVoice('token-1', new Blob(['x'], { type: 'audio/webm;codecs=opus' }));

    const files = calls.map((c) => (c.body as FormData).get('file') as File);
    expect(files.map((f) => [f.name, f.type])).toEqual([
      ['recording.mp4', 'audio/mp4'],
      ['recording.webm', 'audio/webm'],
    ]);
  });
});

describe('New Chat during voice input (m7)', () => {
  const stopTrack = vi.fn();

  class FakeRecorder {
    static isTypeSupported = () => true;
    state = 'inactive';
    mimeType = 'audio/webm';
    ondataavailable: ((ev: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['x']) });
      this.onstop?.();
    }
  }

  beforeEach(() => {
    stopTrack.mockClear();
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => ({ getTracks: () => [{ stop: stopTrack }] }) },
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'mediaDevices');
  });

  async function click(name: string) {
    fireEvent.click(screen.getByRole('button', { name }));
    await settle();
  }

  async function transcribe() {
    const late = deferred();
    route('POST /api/voice/transcribe', () => late.promise);
    await click('Start voice input');
    await click('Stop recording');
    expect(countCalls('POST /api/voice/transcribe')).toBe(1);
    return late;
  }

  it('puts the text in the input of the same chat', async () => {
    render(<App />);
    await signIn();
    const late = await transcribe();
    late.resolve({ body: { transcript: 'paneer biryani', language_code: 'en-IN' } });
    await settle();
    expect(screen.getByLabelText('Chat message')).toHaveValue('paneer biryani');
  });

  it('drops a text that arrives after New Chat, and voice input works again', async () => {
    render(<App />);
    await signIn();
    const late = await transcribe();
    await click('New Chat');
    late.resolve({ body: { transcript: 'paneer biryani', language_code: 'en-IN' } });
    await settle();
    expect(screen.getByLabelText('Chat message')).toHaveValue('');

    calls.length = 0;
    const next = await transcribe();
    next.resolve({ body: { transcript: 'masala dosa', language_code: 'en-IN' } });
    await settle();
    expect(screen.getByLabelText('Chat message')).toHaveValue('masala dosa');
  });

  it('drops a text that arrives while the reset is still running', async () => {
    render(<App />);
    await signIn();
    route('POST /agent/chat', { body: chatReply('Hello.', {}) });
    await say('hi');
    const late = await transcribe();
    const reset = deferred();
    route('POST /agent/reset', () => reset.promise);
    await click('New Chat');
    late.resolve({ body: { transcript: 'paneer biryani', language_code: 'en-IN' } });
    await settle();
    reset.resolve({ body: { ok: true } });
    await settle();
    expect(screen.getByLabelText('Chat message')).toHaveValue('');
  });

  it('drops an error that arrives after New Chat', async () => {
    render(<App />);
    await signIn();
    const late = await transcribe();
    await click('New Chat');
    late.resolve({ status: 502, body: { error: { code: 'X', message: 'Voice failed.' } } });
    await settle();
    expect(screen.queryByText('Voice failed.')).not.toBeInTheDocument();
  });

  it.each(['New Chat', 'Sign Out'])('%s stops a running recording and does not upload it', async (name) => {
    render(<App />);
    await signIn();
    await click('Start voice input');
    await click(name);
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(countCalls('POST /api/voice/transcribe')).toBe(0);
  });

  describe('while the browser asks for the microphone (U5)', () => {
    let allow!: () => void;
    let deny!: () => void;
    const start = vi.spyOn(FakeRecorder.prototype, 'start');

    beforeEach(() => {
      start.mockClear();
      navigator.mediaDevices.getUserMedia = () =>
        new Promise((resolve, reject) => {
          allow = () => resolve({ getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream);
          deny = () => reject(new Error('denied'));
        });
    });

    it.each(['New Chat', 'Sign Out'])('records nothing when allowed after %s', async (name) => {
      render(<App />);
      await signIn();
      await click('Start voice input');
      await click(name);
      allow();
      await settle();
      expect(stopTrack).toHaveBeenCalledTimes(1);
      expect(start).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Stop recording' })).not.toBeInTheDocument();
      expect(countCalls('POST /api/voice/transcribe')).toBe(0);
    });

    it('shows no error in the new chat when denied after New Chat', async () => {
      render(<App />);
      await signIn();
      await click('Start voice input');
      await click('New Chat');
      deny();
      await settle();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('records when allowed in the same chat', async () => {
      render(<App />);
      await signIn();
      await click('Start voice input');
      allow();
      await settle();
      expect(start).toHaveBeenCalledTimes(1);
      expect(stopTrack).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Stop recording' })).toBeInTheDocument();
    });
  });
});

describe('message list', () => {
  it('scrolls to the newest message', async () => {
    render(<App />);
    await signIn();
    const list = document.querySelector('.message-list') as HTMLElement;
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => 900 });
    route('POST /agent/chat', { body: chatReply('Hello.', {}) });
    await say('hi');

    await waitFor(() => expect(list.scrollTop).toBe(900));
  });
});

import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { and, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppError } from '@twiggy/shared';
import { createApp } from '../src/app.js';
import { CommerceService } from '../src/commerce/service.js';
import type { Database } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { seedDatabase } from '../src/db/seed.js';
import { transcribeWithSarvam } from '../src/voice/sarvam.js';

const MIGRATION = readFileSync(
  new URL('../drizzle/0000_stale_gideon.sql', import.meta.url),
  'utf8',
).replaceAll('--> statement-breakpoint', '');

describe('platform fixes: API', () => {
  let db: Database;
  let app: ReturnType<typeof createApp>;
  let userCount = 0;

  beforeAll(async () => {
    const pg = new PGlite();
    await pg.exec(MIGRATION);
    db = drizzle(pg, { schema }) as unknown as Database;
    await seedDatabase(db);
    app = createApp(db);
  });

  async function register(extra: Record<string, unknown> = {}) {
    userCount += 1;
    return app.request('/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: `fixes-${userCount}@twiggy.local`,
        password: 'password123',
        name: 'Fixes Tester',
        ...extra,
      }),
    });
  }

  async function newUser(extra: Record<string, unknown> = {}) {
    const res = await register(extra);
    expect(res.status).toBe(201);
    const { token } = await res.json();
    return { 'content-type': 'application/json', authorization: `Bearer ${token}` };
  }

  function post(path: string, headers: Record<string, string>, body: unknown = {}) {
    return app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
  }

  // D0001 is a veg dish without allergens at R001, an open Bengaluru restaurant.
  async function placeOrder(headers: Record<string, string>): Promise<string> {
    expect((await post('/cart/items', headers, { dish_id: 'D0001', quantity: 1 })).status).toBe(200);
    const preview = await (await post('/orders/preview', headers)).json();
    const res = await post('/orders', headers, { confirmation_id: preview.confirmation_id });
    expect(res.status).toBe(201);
    return (await res.json()).id;
  }

  async function eventStatuses(orderId: string): Promise<string[]> {
    const rows = await db
      .select({ status: schema.orderEvents.status })
      .from(schema.orderEvents)
      .where(eq(schema.orderEvents.orderId, orderId));
    return rows.map((r) => r.status).sort();
  }

  async function openMumbaiDish(): Promise<string> {
    const [row] = await db
      .select({ id: schema.dishes.id })
      .from(schema.dishes)
      .innerJoin(schema.restaurants, eq(schema.dishes.restaurantId, schema.restaurants.id))
      .where(
        and(
          eq(schema.restaurants.city, 'Mumbai'),
          eq(schema.restaurants.isOpen, true),
          eq(schema.dishes.vegType, 'veg'),
        ),
      )
      .limit(1);
    return row.id;
  }

  describe('B8 delivery area', () => {
    it('refuses adding a dish from a restaurant in another city', async () => {
      const headers = await newUser();
      const res = await post('/cart/items', headers, { dish_id: await openMumbaiDish(), quantity: 1 });
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.error.code).toBe('OUT_OF_DELIVERY_AREA');
      expect(body.error.message).toContain('Mumbai');
      expect(body.error.message).toContain('Bengaluru');
      expect((await (await app.request('/cart', { headers })).json()).items).toEqual([]);
    });

    it('refuses preview and place when the profile city no longer matches the cart', async () => {
      const headers = await newUser();
      await post('/cart/items', headers, { dish_id: 'D0001', quantity: 1 });
      const preview = await (await post('/orders/preview', headers)).json();
      expect(preview.confirmation_id).toBeTypeOf('string');

      const moved = await app.request('/me/profile', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ default_city: 'Mumbai' }),
      });
      expect(moved.status).toBe(200);

      const placeRes = await post('/orders', headers, { confirmation_id: preview.confirmation_id });
      expect(placeRes.status).toBe(409);
      expect((await placeRes.json()).error.code).toBe('OUT_OF_DELIVERY_AREA');

      const previewRes = await post('/orders/preview', headers);
      expect(previewRes.status).toBe(409);
      const body = await previewRes.json();
      expect(body.error.code).toBe('OUT_OF_DELIVERY_AREA');
      expect(body.error.message).toContain('Mumbai');
      expect(body.error.message).toContain('Bengaluru');

      expect((await (await app.request('/orders', { headers })).json()).orders).toEqual([]);
    });

    it('refuses a register address that names another supported city', async () => {
      const res = await register({ default_city: 'Mumbai', default_address: 'Indiranagar, Bengaluru' });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(body.error.message).toContain('Mumbai');
      expect(body.error.message).toContain('Bengaluru');

      // Old spelling of another city counts too.
      const alias = await register({ default_city: 'Mumbai', default_address: 'Indiranagar, Bangalore' });
      expect(alias.status).toBe(400);
    });

    it('accepts register addresses in the own city or without a city name', async () => {
      for (const extra of [
        { default_city: 'Mumbai', default_address: 'Bandra West, Mumbai' },
        { default_city: 'Mumbai', default_address: '14 Hill Road, near Delhi Darbar, Mumbai' },
        { default_city: 'Bengaluru', default_address: '12 Main Road, Indiranagar, Bangalore' },
        { default_city: 'Pune', default_address: 'Flat 4, FC Road' },
        { default_address: '80 Feet Road, Koramangala' },
      ]) {
        expect((await register(extra)).status, JSON.stringify(extra)).toBe(201);
      }
    });

    it('N10 takes the last city name as the city and ignores one that is part of a name', async () => {
      const accepted = [
        { default_city: 'Bengaluru', default_address: 'Delhi Public School Road, Whitefield' },
        { default_city: 'Bengaluru', default_address: '4 Mumbai House, Chennai Street, Bengaluru 560001' },
        { default_city: 'Mumbai', default_address: 'MG Road Mumbai' },
        { default_city: 'Mumbai', default_address: 'Bandra West, Mumbai - 400050' },
        { default_city: 'Delhi', default_address: 'Hyderabad House, New Delhi' },
        { default_city: 'Pune', default_address: 'Near Bombay Bakery, FC Road' },
      ];
      for (const extra of accepted) {
        expect((await register(extra)).status, JSON.stringify(extra)).toBe(201);
      }

      const refused = [
        { default_city: 'Hyderabad', default_address: 'Hyderabad House, New Delhi', named: 'Delhi' },
        { default_city: 'Bengaluru', default_address: 'MG Road Mumbai', named: 'Mumbai' },
        { default_city: 'Bengaluru', default_address: 'Bengaluru Bakery, Bandra West, Mumbai 400050', named: 'Mumbai' },
      ];
      for (const { named, ...extra } of refused) {
        const res = await register(extra);
        expect(res.status, JSON.stringify(extra)).toBe(400);
        const { error } = await res.json();
        expect(error.message).toContain(named);
        expect(error.message).toContain(extra.default_city);
      }
    });

    it.each([
      // A state, "India" or a PIN after the city still ends the address
      ['Bengaluru', 'Baner, Pune Maharashtra', 'Pune'],
      ['Bengaluru', 'Flat 3, Mumbai Maharashtra 400001', 'Mumbai'],
      ['Bengaluru', 'T Nagar, Chennai, Tamil Nadu, India', 'Chennai'],
      ['Bengaluru', 'T Nagar, Chennai 600017 Tamil Nadu India', 'Chennai'],
      ['Bengaluru', 'Andheri Mumbai India', 'Mumbai'],
      ['Mumbai', 'Indiranagar, Bangalore Karnataka PIN 560038', 'Bengaluru'],
      // The own city does not count when a later part is only another city
      ['Bengaluru', 'Bengaluru, Mumbai', 'Mumbai'],
      ['Hyderabad', 'Hyderabad, New Delhi 110001', 'Delhi'],
      ['Bengaluru', 'Bengaluru, Bandra, Mumbai Maharashtra', 'Mumbai'],
      // A landmark names no city, also not the own one
      ['Bengaluru', 'near Hotel Bengaluru, Bandra West, Mumbai', 'Mumbai'],
      ['Bengaluru', 'Andheri, Mumbai, near Hotel Bengaluru', 'Mumbai'],
    ])('S7 refuses for %s: %s', async (default_city, default_address, named) => {
      const res = await register({ default_city, default_address });
      expect(res.status).toBe(400);
      const { error } = await res.json();
      expect(error.message).toContain(`The address is in ${named}`);
    });

    it.each([
      ['Pune', 'Baner, Pune Maharashtra'],
      ['Mumbai', 'Flat 3, Mumbai Maharashtra 400001'],
      ['Bengaluru', 'Mumbai House, Whitefield'],
      ['Bengaluru', 'Mumbai Indian Restaurant Road, Whitefield'],
      ['Bengaluru', 'Koramangala, Bengaluru, near Hotel Delhi'],
      ['Bengaluru', 'Koramangala, Bengaluru, Opposite Hotel Delhi'],
      ['Bengaluru', 'Koramangala, Bengaluru, behind Hotel Delhi'],
      ['Bengaluru', 'Koramangala, Bengaluru, next to Hotel Delhi'],
      ['Bengaluru', 'near Hotel Delhi, Koramangala'],
      // The own city as a part of its own is enough
      ['Bengaluru', 'Koramangala, Bengaluru 560034, Hotel Delhi'],
      ['Bengaluru', 'Koramangala, Bengaluru Karnataka, Hotel Delhi'],
      ['Mumbai', 'Vashi, Navi Mumbai'],
    ])('S7 accepts for %s: %s', async (default_city, default_address) => {
      expect((await register({ default_city, default_address })).status).toBe(201);
    });

    it('applies the same address rule to profile updates', async () => {
      const headers = await newUser();
      const put = (body: unknown) =>
        app.request('/me/profile', { method: 'PUT', headers, body: JSON.stringify(body) });

      const wrong = await put({ default_address: 'Bandra West, Mumbai' });
      expect(wrong.status).toBe(400);
      expect((await wrong.json()).error.message).toContain('Mumbai');
      const unchanged = await (await app.request('/me/profile', { headers })).json();
      expect(unchanged.default_address).toBe('MG Road, Bengaluru');

      expect((await put({ default_address: 'Indiranagar, Bengaluru' })).status).toBe(200);
      expect(
        (await put({ default_city: 'Mumbai', default_address: 'Indiranagar, Bengaluru' })).status,
      ).toBe(400);

      const moved = await put({ default_city: 'Mumbai', default_address: 'Bandra West, Mumbai' });
      expect(moved.status).toBe(200);
      const profile = await moved.json();
      expect(profile.default_city).toBe('Mumbai');
      expect(profile.default_lat).toBeCloseTo(19.076);
    });
  });

  describe('B10 order lifecycle under parallel requests', () => {
    it('writes each lifecycle event once when several reads arrive together', async () => {
      const headers = await newUser();
      const orderId = await placeOrder(headers);
      // 60 s old: ACCEPTED (15 s) and PREPARING (40 s) are both due.
      await db
        .update(schema.orders)
        .set({ createdAt: new Date(Date.now() - 60_000) })
        .where(eq(schema.orders.id, orderId));

      const responses = await Promise.all([
        app.request(`/orders/${orderId}`, { headers }),
        app.request(`/orders/${orderId}`, { headers }),
        app.request('/orders', { headers }),
        app.request(`/orders/${orderId}`, { headers }),
        app.request('/orders', { headers }),
      ]);
      expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      expect((await responses[0].json()).status).toBe('PREPARING');
      expect(await eventStatuses(orderId)).toEqual(['ACCEPTED', 'PLACED', 'PREPARING']);
    });

    it('lets only one of two parallel cancels through', async () => {
      const headers = await newUser();
      const orderId = await placeOrder(headers);

      const responses = await Promise.all([
        post(`/orders/${orderId}/cancel`, headers),
        post(`/orders/${orderId}/cancel`, headers),
      ]);
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
      const refused = responses.find((r) => r.status === 409)!;
      expect((await refused.json()).error.code).toBe('ORDER_CANNOT_CANCEL');
      expect(await eventStatuses(orderId)).toEqual(['CANCELLED', 'PLACED']);
    });
  });

  it('R10 the sweeper goes on with the other orders when one of them fails', async () => {
    const orderIds = [await placeOrder(await newUser()), await placeOrder(await newUser())];
    await db
      .update(schema.orders)
      .set({ createdAt: new Date(Date.now() - 60_000) })
      .where(inArray(schema.orders.id, orderIds));
    const advanced = async () =>
      (await Promise.all(orderIds.map(eventStatuses))).filter((e) => e.includes('PREPARING')).length;

    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The first order that needs a write fails once, as on a lost connection.
    vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('connection lost'));
    const sweeper = new CommerceService(db);

    await expect(sweeper.syncAllActiveOrders()).resolves.toBeUndefined();
    expect(await advanced()).toBeGreaterThanOrEqual(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0].join(' ')).toContain('connection lost');

    await sweeper.syncAllActiveOrders();
    expect(await advanced()).toBe(2);
    vi.restoreAllMocks();
  });

  it('B11 cancels the order named in the path, not one named in the body', async () => {
    const headers = await newUser();
    const orderA = await placeOrder(headers);
    const orderB = await placeOrder(headers);

    const res = await post(`/orders/${orderA}/cancel`, headers, { order_id: orderB, reason: 'x' });
    expect(res.status).toBe(200);
    expect((await res.json()).id).toBe(orderA);

    const a = await (await app.request(`/orders/${orderA}`, { headers })).json();
    const b = await (await app.request(`/orders/${orderB}`, { headers })).json();
    expect(a.status).toBe('CANCELLED');
    expect(b.status).toBe('PLACED');
  });

  describe('B12 first cart requests of a new user', () => {
    it('answers parallel first reads with the same cart', async () => {
      const headers = await newUser();
      const responses = await Promise.all(
        Array.from({ length: 5 }, () => app.request('/cart', { headers })),
      );
      expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      const ids = new Set(await Promise.all(responses.map(async (r) => (await r.json()).cart_id)));
      expect(ids.size).toBe(1);
    });

    it('accepts parallel first adds and counts every one', async () => {
      const headers = await newUser();
      const responses = await Promise.all(
        Array.from({ length: 4 }, () => post('/cart/items', headers, { dish_id: 'D0001', quantity: 1 })),
      );
      expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      const cart = await (await app.request('/cart', { headers })).json();
      expect(cart.items).toHaveLength(1);
      expect(cart.items[0].quantity).toBe(4);
    });
  });
});

describe('B1 audio sent to the speech provider', () => {
  afterEach(() => vi.restoreAllMocks());

  function capture(response: () => Response | Promise<Response>) {
    const sent: { file?: File } = {};
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      sent.file = (init?.body as FormData).get('file') as File;
      return response();
    }) as typeof fetch;
    return { sent, fetchImpl };
  }

  const ok = () => Response.json({ transcript: 'ek dosa', language_code: 'hi-IN' });

  it.each([
    ['audio/webm;codecs=opus', 'recording.webm', 'audio/webm', '.webm'],
    ['audio/webm', 'recording.webm', 'audio/webm', '.webm'],
    ['audio/mp4;codecs=mp4a.40.2', 'recording.webm', 'audio/mp4', '.mp4'],
    ['Audio/OGG; codecs=opus', 'blob', 'audio/ogg', '.ogg'],
  ])('sends %s as its base type with a fitting name', async (type, name, sentType, ext) => {
    const { sent, fetchImpl } = capture(ok);
    const result = await transcribeWithSarvam({
      file: new File([new Uint8Array([1, 2, 3])], name, { type }),
      apiKey: 'test-key',
      fetchImpl,
    });
    expect(result).toEqual({ transcript: 'ek dosa', language_code: 'hi-IN' });
    expect(sent.file!.type).toBe(sentType);
    expect(sent.file!.name.endsWith(ext)).toBe(true);
    expect(sent.file!.size).toBe(3);
  });

  it('answers a provider error with a short plain message and logs the details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const providerBody = JSON.stringify({
      error: { message: 'Invalid file type: audio/webm;codecs=opus', request_id: 'req_123' },
    });
    const { fetchImpl } = capture(() => new Response(providerBody, { status: 400 }));

    const err = await transcribeWithSarvam({
      file: new File([new Uint8Array([1, 2, 3])], 'recording.webm', { type: 'audio/webm' }),
      apiKey: 'test-key',
      fetchImpl,
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppError);
    const message = (err as AppError).message;
    expect(message).not.toMatch(/req_123|request_id|Invalid file type|[{}]|Sarvam/);
    expect(message.length).toBeLessThan(120);
    expect((err as AppError).status).toBe(400);
    const logged = log.mock.calls.flat().join(' ');
    expect(logged).toContain('req_123');
    expect(logged).not.toContain('test-key');
  });

  it.each([
    ['a page that is not JSON', '<html>secret upstream page</html>'],
    ['JSON that is not an object', 'null'],
  ])('N13 answers a 200 with %s with 502 and the plain message, logging the status only', async (_name, body) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { fetchImpl } = capture(() => new Response(body, { status: 200 }));

    const err = await transcribeWithSarvam({
      file: new File([new Uint8Array([1, 2, 3])], 'recording.webm', { type: 'audio/webm' }),
      apiKey: 'test-key',
      fetchImpl,
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).status).toBe(502);
    expect((err as AppError).message).toBe(
      'Could not transcribe the recording. Please try again or type your message.',
    );
    const logged = log.mock.calls.flat().join(' ');
    expect(logged).toContain('200');
    expect(logged).not.toMatch(/secret|html|null|test-key/);
  });

  it('answers an unreachable provider with 502 and the same plain message', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchImpl = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;

    const err = await transcribeWithSarvam({
      file: new File([new Uint8Array([1, 2, 3])], 'recording.webm', { type: 'audio/webm' }),
      apiKey: 'test-key',
      fetchImpl,
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).status).toBe(502);
    expect((err as AppError).message).not.toContain('fetch failed');
    expect(log).toHaveBeenCalled();
  });
});

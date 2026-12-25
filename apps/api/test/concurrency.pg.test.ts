// Parallel-request tests. PGlite runs one statement at a time and cannot show these races,
// so this file needs a real, disposable PostgreSQL database and is skipped without one:
//   TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/twiggy_test npx vitest run test/concurrency.pg.test.ts
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { serve, type ServerType } from '@hono/node-server';
import { eq } from 'drizzle-orm';
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createDb, type Database } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { seedDatabase } from '../src/db/seed.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const ROUNDS = 3;

describe.skipIf(!databaseUrl)('parallel requests against PostgreSQL', () => {
  let db: Database;
  let sql: postgres.Sql;
  let server: ServerType;
  let base: string;

  beforeAll(async () => {
    ({ db, sql } = createDb(databaseUrl));
    const [{ present }] = await sql`SELECT to_regclass('public.users') IS NOT NULL AS present`;
    if (!present) {
      const migration = readFileSync(
        new URL('../drizzle/0000_stale_gideon.sql', import.meta.url),
        'utf8',
      );
      await sql.unsafe(migration.replaceAll('--> statement-breakpoint', ''));
    }
    await seedDatabase(db);
    server = serve({ fetch: createApp(db).fetch, port: 0, hostname: '127.0.0.1' });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    await new Promise((resolve) => server?.close(resolve));
    await sql?.end();
  });

  async function newUser(): Promise<Record<string, string>> {
    const res = await fetch(`${base}/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: `parallel-${randomUUID()}@twiggy.local`,
        password: 'password123',
        name: 'Parallel Tester',
      }),
    });
    expect(res.status).toBe(201);
    const { token } = await res.json();
    return { 'content-type': 'application/json', authorization: `Bearer ${token}` };
  }

  const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });
  const post = (path: string, headers: Record<string, string>, body: unknown = {}) =>
    fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const statuses = (responses: Response[]) => responses.map((r) => r.status);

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

  it('B12 answers parallel first cart reads of a new user with one cart', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const headers = await newUser();
      const responses = await Promise.all(Array.from({ length: 8 }, () => get('/cart', headers)));
      expect(statuses(responses)).toEqual(Array(8).fill(200));
      const ids = new Set(await Promise.all(responses.map(async (r) => (await r.json()).cart_id)));
      expect(ids.size).toBe(1);
    }
  });

  it('B12 accepts parallel first adds of a new user and counts every one', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const headers = await newUser();
      const responses = await Promise.all(
        Array.from({ length: 6 }, () => post('/cart/items', headers, { dish_id: 'D0001', quantity: 1 })),
      );
      expect(statuses(responses)).toEqual(Array(6).fill(200));
      const cart = await (await get('/cart', headers)).json();
      expect(cart.items).toHaveLength(1);
      expect(cart.items[0].quantity).toBe(6);
    }
  });

  it('B10 writes each lifecycle event once when reads arrive together', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const headers = await newUser();
      const orderId = await placeOrder(headers);
      // 60 s old: ACCEPTED (15 s) and PREPARING (40 s) are both due.
      await db
        .update(schema.orders)
        .set({ createdAt: new Date(Date.now() - 60_000) })
        .where(eq(schema.orders.id, orderId));

      const responses = await Promise.all(
        Array.from({ length: 8 }, (_, i) => get(i % 2 ? '/orders' : `/orders/${orderId}`, headers)),
      );
      expect(statuses(responses)).toEqual(Array(8).fill(200));
      expect((await responses[0].json()).status).toBe('PREPARING');
      expect(await eventStatuses(orderId)).toEqual(['ACCEPTED', 'PLACED', 'PREPARING']);
    }
  });

  it('B10 lets exactly one of several parallel cancels through', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const headers = await newUser();
      const orderId = await placeOrder(headers);

      const responses = await Promise.all(
        Array.from({ length: 4 }, () => post(`/orders/${orderId}/cancel`, headers)),
      );
      expect(statuses(responses).sort()).toEqual([200, 409, 409, 409]);
      const refused = responses.find((r) => r.status === 409)!;
      expect((await refused.json()).error.code).toBe('ORDER_CANNOT_CANCEL');
      expect(await eventStatuses(orderId)).toEqual(['CANCELLED', 'PLACED']);
    }
  });

  // Cart writes and placing an order lock rows of `carts`, `cart_items` and
  // `order_confirmations`. Taken in different orders they deadlock, which PostgreSQL
  // ends after a second by failing one request (a 500 here).
  const RACE_ROUNDS = 6;
  const patch = (path: string, headers: Record<string, string>, body: unknown) =>
    fetch(`${base}${path}`, { method: 'PATCH', headers, body: JSON.stringify(body) });
  const add = (headers: Record<string, string>, dishId: string) =>
    post('/cart/items', headers, { dish_id: dishId, quantity: 1 });

  it('R9 add against place: no request fails with a deadlock', async () => {
    for (let round = 0; round < RACE_ROUNDS; round += 1) {
      const headers = await newUser();
      expect((await add(headers, 'D0001')).status).toBe(200);
      const preview = await (await post('/orders/preview', headers)).json();

      const responses = await Promise.all([
        add(headers, 'D0001'),
        add(headers, 'D0001'),
        post('/orders', headers, { confirmation_id: preview.confirmation_id }),
        add(headers, 'D0001'),
        add(headers, 'D0001'),
      ]);
      // An add is always accepted; the order is placed or refused because the cart changed.
      expect(statuses(responses).filter((_, i) => i !== 2)).toEqual([200, 200, 200, 200]);
      expect([201, 409]).toContain(responses[2].status);
    }
  }, 60_000);

  it('R9 add against clear and remove: no request fails with a deadlock', async () => {
    for (let round = 0; round < RACE_ROUNDS; round += 1) {
      const headers = await newUser();
      expect((await add(headers, 'D0001')).status).toBe(200);

      const responses = await Promise.all([
        add(headers, 'D0001'),
        fetch(`${base}/cart`, { method: 'DELETE', headers }),
        add(headers, 'D0001'),
        patch('/cart/items/D0001', headers, { quantity: 0 }),
        add(headers, 'D0001'),
      ]);
      // Removing a dish that a clear has just taken out is a 404; nothing else may fail.
      expect(statuses(responses).filter((_, i) => i !== 3)).toEqual([200, 200, 200, 200]);
      expect([200, 404]).toContain(responses[3].status);
    }
  }, 60_000);

  it('R9 two confirmations of one cart, placed together, make exactly one order', async () => {
    for (let round = 0; round < RACE_ROUNDS; round += 1) {
      const headers = await newUser();
      expect((await add(headers, 'D0001')).status).toBe(200);
      const first = await (await post('/orders/preview', headers)).json();
      const second = await (await post('/orders/preview', headers)).json();
      expect(second.confirmation_id).not.toBe(first.confirmation_id);

      const responses = await Promise.all([
        post('/orders', headers, { confirmation_id: first.confirmation_id }),
        post('/orders', headers, { confirmation_id: second.confirmation_id }),
      ]);
      expect(statuses(responses).sort()).toEqual([201, 400]);
      const refused = responses.find((r) => r.status === 400)!;
      expect((await refused.json()).error.code).toBe('CART_EMPTY');
      expect((await (await get('/orders', headers)).json()).orders).toHaveLength(1);
    }
  }, 60_000);

  it('R9 place against add of a new dish: the dish is ordered or still in the cart', async () => {
    for (let round = 0; round < RACE_ROUNDS * 2; round += 1) {
      const headers = await newUser();
      expect((await add(headers, 'D0001')).status).toBe(200);
      const preview = await (await post('/orders/preview', headers)).json();

      // D0002 is another dish of R001.
      const [placed, added] = await Promise.all([
        post('/orders', headers, { confirmation_id: preview.confirmation_id }),
        add(headers, 'D0002'),
      ]);
      expect(added.status).toBe(200);
      expect([201, 409]).toContain(placed.status);

      const cart = await (await get('/cart', headers)).json();
      const inCart = cart.items.map((i: { dish_id: string }) => i.dish_id).sort();
      if (placed.status === 201) {
        // Placed first: the order is the previewed cart, the new dish starts the next cart.
        const order = await placed.json();
        expect(order.items.map((i: { dish_id: string }) => i.dish_id)).toEqual(['D0001']);
        expect(inCart).toEqual(['D0002']);
      } else {
        expect((await placed.json()).error.code).toBe('CART_MODIFIED');
        expect(inCart).toEqual(['D0001', 'D0002']);
      }
    }
  }, 60_000);

  it('B10 keeps one event per status when a cancel races with reads of a due order', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const headers = await newUser();
      const orderId = await placeOrder(headers);
      await db
        .update(schema.orders)
        .set({ createdAt: new Date(Date.now() - 60_000) })
        .where(eq(schema.orders.id, orderId));

      const responses = await Promise.all([
        get(`/orders/${orderId}`, headers),
        post(`/orders/${orderId}/cancel`, headers),
        get('/orders', headers),
        get(`/orders/${orderId}`, headers),
      ]);
      expect(statuses(responses)).toEqual([200, 200, 200, 200]);
      expect(await eventStatuses(orderId)).toEqual(['ACCEPTED', 'CANCELLED', 'PLACED', 'PREPARING']);
      expect((await (await get(`/orders/${orderId}`, headers)).json()).status).toBe('CANCELLED');
    }
  });
});

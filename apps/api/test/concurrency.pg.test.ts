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

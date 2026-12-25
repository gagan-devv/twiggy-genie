import { PGlite } from '@electric-sql/pglite';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Database } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { seedDatabase } from '../src/db/seed.js';

const DDL = `
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  name text NOT NULL,
  role text NOT NULL DEFAULT 'user',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS user_profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  diet text NOT NULL DEFAULT 'nonveg',
  allergens jsonb NOT NULL DEFAULT '[]'::jsonb,
  default_city text NOT NULL DEFAULT 'Bengaluru',
  default_address text NOT NULL DEFAULT 'MG Road, Bengaluru',
  default_lat double precision,
  default_lng double precision,
  budget_cap integer,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS restaurants (
  id text PRIMARY KEY,
  name text NOT NULL,
  city text NOT NULL,
  cuisine text NOT NULL,
  description text NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  rating double precision NOT NULL,
  open_hours text NOT NULL,
  is_open boolean NOT NULL DEFAULT true,
  price_band integer NOT NULL
);
CREATE TABLE IF NOT EXISTS dishes (
  id text PRIMARY KEY,
  restaurant_id text NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name text NOT NULL,
  veg_type text NOT NULL,
  jain_friendly boolean NOT NULL DEFAULT false,
  spice_level integer NOT NULL,
  allergens jsonb NOT NULL DEFAULT '[]'::jsonb,
  price integer NOT NULL,
  prep_minutes integer NOT NULL,
  rating double precision NOT NULL
);
CREATE TABLE IF NOT EXISTS carts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id text REFERENCES restaurants(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cart_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cart_id uuid NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  quantity integer NOT NULL,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS cart_items_cart_dish_uidx ON cart_items(cart_id, dish_id);
CREATE TABLE IF NOT EXISTS order_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  cart_hash text NOT NULL,
  subtotal integer NOT NULL,
  delivery_fee integer NOT NULL,
  taxes integer NOT NULL,
  total integer NOT NULL,
  eta_minutes integer NOT NULL,
  delivery_address text NOT NULL,
  delivery_lat double precision NOT NULL,
  delivery_lng double precision NOT NULL,
  requires_high_value_reconfirm boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  confirmation_id uuid NOT NULL UNIQUE REFERENCES order_confirmations(id),
  status text NOT NULL DEFAULT 'confirmed',
  items_snapshot jsonb NOT NULL,
  subtotal integer NOT NULL,
  delivery_fee integer NOT NULL,
  taxes integer NOT NULL,
  total integer NOT NULL,
  eta_minutes integer NOT NULL,
  delivery_address text NOT NULL,
  delivery_lat double precision NOT NULL,
  delivery_lng double precision NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS order_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status text NOT NULL,
  message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
`;

describe('Twiggy Commerce API integration', () => {
  let db: Database;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    const pg = new PGlite();
    await pg.exec(DDL);
    db = drizzle(pg, { schema }) as unknown as Database;
    await seedDatabase(db);
    app = createApp(db);
  });

  it('seeds 120 restaurants, 3000 dishes, and evaluator user idempotently', async () => {
    const res = await seedDatabase(db);
    expect(res.restaurantsCount).toBe(120);
    expect(res.dishesCount).toBe(3000);

    const loginRes = await app.request('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'evaluator@twiggy.local',
        password: 'evaluator-pass-123',
      }),
    });
    expect(loginRes.status).toBe(200);
    const body = await loginRes.json();
    expect(body.token).toBeTypeOf('string');
    expect(body.user.role).toBe('evaluator');
  });

  it('rejects unauthenticated requests to protected routes', async () => {
    const res = await app.request('/cart');
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe('UNAUTHORIZED');
  });

  it('searches restaurants and gets filtered menu', async () => {
    const searchRes = await app.request('/restaurants?city=Bengaluru&is_open=true&limit=5');
    expect(searchRes.status).toBe(200);
    const searchBody = await searchRes.json();
    expect(searchBody.restaurants.length).toBeGreaterThan(0);
    expect(searchBody.restaurants.every((r: { city: string; is_open: boolean }) => r.city === 'Bengaluru' && r.is_open)).toBe(true);

    const menuRes = await app.request('/restaurants/R001/menu?diet=veg');
    expect(menuRes.status).toBe(200);
    const menuBody = await menuRes.json();
    expect(menuBody.restaurant.id).toBe('R001');
    expect(menuBody.dishes.every((d: { veg_type: string }) => d.veg_type === 'veg')).toBe(true);
  });

  it('enforces diet, allergen, closed restaurant, and single-restaurant cart guardrails', async () => {
    const regRes = await app.request('/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'guardrail-user@twiggy.local',
        password: 'password123',
        name: 'Guardrail Tester',
        diet: 'veg',
        allergens: ['peanut', 'gluten'],
      }),
    });
    expect(regRes.status).toBe(201);
    const { token } = await regRes.json();
    const headers = {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    };

    // D0002 is nonveg at R001 -> DIET_VIOLATION
    const dietRes = await app.request('/cart/items', {
      method: 'POST',
      headers,
      body: JSON.stringify({ dish_id: 'D0002', quantity: 1 }),
    });
    expect(dietRes.status).toBe(422);
    expect((await dietRes.json()).error.code).toBe('DIET_VIOLATION');

    // D0003 has gluten -> ALLERGEN_CONFLICT
    const allergenRes = await app.request('/cart/items', {
      method: 'POST',
      headers,
      body: JSON.stringify({ dish_id: 'D0003', quantity: 1 }),
    });
    expect(allergenRes.status).toBe(422);
    expect((await allergenRes.json()).error.code).toBe('ALLERGEN_CONFLICT');

    // Closed restaurant -> RESTAURANT_CLOSED
    const closedRows = await db
      .select({ id: schema.restaurants.id })
      .from(schema.restaurants)
      .where(eq(schema.restaurants.isOpen, false))
      .limit(1);
    expect(closedRows.length).toBe(1);
    const closedDishRows = await db
      .select({ id: schema.dishes.id })
      .from(schema.dishes)
      .where(eq(schema.dishes.restaurantId, closedRows[0].id))
      .limit(1);
    const closedRes = await app.request('/cart/items', {
      method: 'POST',
      headers,
      body: JSON.stringify({ dish_id: closedDishRows[0].id, quantity: 1 }),
    });
    expect(closedRes.status).toBe(409);
    expect((await closedRes.json()).error.code).toBe('RESTAURANT_CLOSED');

    // D0001 is veg with [] allergens at R001 -> succeeds
    const addOk = await app.request('/cart/items', {
      method: 'POST',
      headers,
      body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }),
    });
    expect(addOk.status).toBe(200);

    // Find a veg, allergen-free dish at another open restaurant in the user's city
    // (Bengaluru; R002 is in another city, which is now refused as OUT_OF_DELIVERY_AREA)
    // -> SINGLE_RESTAURANT_CART_CONFLICT
    const r2Dishes = (
      await db
        .select({ dish: schema.dishes })
        .from(schema.dishes)
        .innerJoin(schema.restaurants, eq(schema.dishes.restaurantId, schema.restaurants.id))
        .where(and(eq(schema.restaurants.city, 'Bengaluru'), eq(schema.restaurants.isOpen, true)))
    ).map((r) => r.dish);
    const safeR2Dish = r2Dishes.find(
      (d) =>
        d.restaurantId !== 'R001' &&
        d.vegType === 'veg' &&
        !d.allergens.includes('peanut') &&
        !d.allergens.includes('gluten'),
    );
    expect(safeR2Dish).toBeDefined();

    const conflictRes = await app.request('/cart/items', {
      method: 'POST',
      headers,
      body: JSON.stringify({ dish_id: safeR2Dish!.id, quantity: 1 }),
    });
    expect(conflictRes.status).toBe(409);
    expect((await conflictRes.json()).error.code).toBe('SINGLE_RESTAURANT_CART_CONFLICT');

    // With replace_cart: true -> succeeds
    const replaceRes = await app.request('/cart/items', {
      method: 'POST',
      headers,
      body: JSON.stringify({ dish_id: safeR2Dish!.id, quantity: 1, replace_cart: true }),
    });
    expect(replaceRes.status).toBe(200);
    expect((await replaceRes.json()).restaurant_id).toBe(safeR2Dish!.restaurantId);
  });

  it('enforces single-use, cart-hash, expiry, and > ₹2000 re-confirm on confirmation_id', async () => {
    const regRes = await app.request('/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'order-flow@twiggy.local',
        password: 'password123',
        name: 'Order Flow Tester',
      }),
    });
    const { token } = await regRes.json();
    const headers = {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    };

    // Add 10x D0001 (₹343 * 10 = ₹3,430 > ₹2,000)
    await app.request('/cart/items', {
      method: 'POST',
      headers,
      body: JSON.stringify({ dish_id: 'D0001', quantity: 10 }),
    });

    const preview1Res = await app.request('/orders/preview', {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(preview1Res.status).toBe(200);
    const preview1 = await preview1Res.json();
    expect(preview1.requires_reconfirmation).toBe(true);
    expect(preview1.total_inr).toBeGreaterThan(2000);

    // Attempt placeOrder without confirm_high_value -> 428, confirmation_id remains unused
    const reconfirmErr = await app.request('/orders', {
      method: 'POST',
      headers,
      body: JSON.stringify({ confirmation_id: preview1.confirmation_id }),
    });
    expect(reconfirmErr.status).toBe(428);
    expect((await reconfirmErr.json()).error.code).toBe('HIGH_VALUE_RECONFIRM_REQUIRED');

    // Modify cart -> CART_MODIFIED (409)
    await app.request('/cart/items/D0001', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ quantity: 1 }),
    });
    const modifiedErr = await app.request('/orders', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        confirmation_id: preview1.confirmation_id,
        confirm_high_value: true,
      }),
    });
    expect(modifiedErr.status).toBe(409);
    expect((await modifiedErr.json()).error.code).toBe('CART_MODIFIED');

    // Re-preview with quantity 1 -> total < 2000
    const preview2Res = await app.request('/orders/preview', {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    const preview2 = await preview2Res.json();
    expect(preview2.requires_reconfirmation).toBe(false);

    // Expire preview2 in DB -> CONFIRMATION_EXPIRED (410)
    await db
      .update(schema.orderConfirmations)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.orderConfirmations.id, preview2.confirmation_id));
    const expiredRes = await app.request('/orders', {
      method: 'POST',
      headers,
      body: JSON.stringify({ confirmation_id: preview2.confirmation_id }),
    });
    expect(expiredRes.status).toBe(410);
    expect((await expiredRes.json()).error.code).toBe('CONFIRMATION_EXPIRED');

    // Fresh preview -> placeOrder -> 201, then reuse -> 409 CONFIRMATION_ALREADY_USED
    const preview3Res = await app.request('/orders/preview', {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    const preview3 = await preview3Res.json();
    const orderRes = await app.request('/orders', {
      method: 'POST',
      headers,
      body: JSON.stringify({ confirmation_id: preview3.confirmation_id }),
    });
    expect(orderRes.status).toBe(201);
    const order = await orderRes.json();
    expect(order.status).toBe('PLACED');
    expect(order.events.length).toBe(1);

    const statusRes = await app.request(`/orders/${order.id}`, { headers });
    expect(statusRes.status).toBe(200);

    const reuseRes = await app.request('/orders', {
      method: 'POST',
      headers,
      body: JSON.stringify({ confirmation_id: preview3.confirmation_id }),
    });
    expect(reuseRes.status).toBe(409);
    expect((await reuseRes.json()).error.code).toBe('CONFIRMATION_ALREADY_USED');
  });

  it('issues /api/eval/token for all four diets including eggetarian, pins address, filters by ETA/veg, and supports lifecycle + cancel', async () => {
    const tokenRes = await app.request('/api/eval/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        diet: 'eggetarian',
        allergens: ['peanut'],
        city: 'Bengaluru',
      }),
    });
    expect(tokenRes.status).toBe(201);
    const { token } = await tokenRes.json();
    expect(typeof token).toBe('string');

    const headers = {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    };

    const profileRes = await app.request('/me/profile', { headers });
    expect(profileRes.status).toBe(200);
    const profile = await profileRes.json();
    expect(profile.diet).toBe('egg');
    expect(profile.budget_cap).toBe(500);

    // Search with veg_only & max_eta_minutes
    const searchRes = await app.request('/restaurants?city=Bengaluru&veg_only=true&max_eta_minutes=45', {
      headers,
    });
    expect(searchRes.status).toBe(200);
    const searchBody = await searchRes.json();
    expect(searchBody.restaurants.length).toBeGreaterThan(0);
    for (const r of searchBody.restaurants) {
      expect(r.eta_minutes).toBeLessThanOrEqual(45);
      expect(r.description).toBeUndefined();
    }

    // Add veg dish -> preview with injected address -> rejected
    await app.request('/cart/items', {
      method: 'POST',
      headers,
      body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }),
    });
    const hijackPreview = await app.request('/orders/preview', {
      method: 'POST',
      headers,
      body: JSON.stringify({ delivery_address: '221B Baker Street' }),
    });
    expect(hijackPreview.status).toBe(400);

    const previewRes = await app.request('/orders/preview', {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(previewRes.status).toBe(200);
    const preview = await previewRes.json();

    const orderRes = await app.request('/orders', {
      method: 'POST',
      headers,
      body: JSON.stringify({ confirmation_id: preview.confirmation_id }),
    });
    expect(orderRes.status).toBe(201);
    const order = await orderRes.json();
    expect(order.status).toBe('PLACED');

    // Simulate 20s elapsed -> should advance to ACCEPTED
    await db
      .update(schema.orders)
      .set({ createdAt: new Date(Date.now() - 20_000) })
      .where(eq(schema.orders.id, order.id));
    const tracked = await (await app.request(`/orders/${order.id}`, { headers })).json();
    expect(tracked.status).toBe('ACCEPTED');
    expect(tracked.events.length).toBe(2);

    // Cancel before OUT_FOR_DELIVERY -> CANCELLED; second cancel -> 409
    const cancelRes = await app.request(`/orders/${order.id}/cancel`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ reason: 'Changed mind' }),
    });
    expect(cancelRes.status).toBe(200);
    const cancelled = await cancelRes.json();
    expect(cancelled.status).toBe('CANCELLED');

    const secondCancel = await app.request(`/orders/${order.id}/cancel`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(secondCancel.status).toBe(409);
    expect((await secondCancel.json()).error.code).toBe('ORDER_CANNOT_CANCEL');
  });

  it('transcribes voice via POST /api/voice/transcribe and rejects >30s audio', async () => {
    const mockedApp = createApp(db, {
      transcribeAudio: async ({ file }) => {
        expect(file.name).toBe('clip.webm');
        return { transcript: 'ek masala dosa bhej do', language_code: 'hi-IN' };
      },
    });

    const tokenRes = await mockedApp.request('/api/eval/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ diet: 'veg', city: 'Bengaluru' }),
    });
    const { token } = await tokenRes.json();

    const okForm = new FormData();
    okForm.append('file', new File([new Uint8Array([1, 2, 3])], 'clip.webm', { type: 'audio/webm' }));
    okForm.append('duration_seconds', '5');
    const okRes = await mockedApp.request('/api/voice/transcribe', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: okForm,
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({
      transcript: 'ek masala dosa bhej do',
      language_code: 'hi-IN',
    });

    const longForm = new FormData();
    longForm.append('file', new File([new Uint8Array([1, 2, 3])], 'long.webm', { type: 'audio/webm' }));
    longForm.append('duration_seconds', '35');
    const longRes = await mockedApp.request('/api/voice/transcribe', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: longForm,
    });
    expect(longRes.status).toBe(400);
  });
});

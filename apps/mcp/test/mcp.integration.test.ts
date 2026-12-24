import { createHash, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  CONFIRMATION_TTL_MS,
  ERROR_CODES,
  HIGH_VALUE_THRESHOLD_INR,
  signJwt,
  type AddToCartInput,
  type CancelOrderInput,
  type CartItemView,
  type CartView,
  type Dish,
  type GetMenuInput,
  type Order,
  type OrderPreview,
  type PlaceOrderInput,
  type PreviewOrderInput,
  type Restaurant,
  type SearchRestaurantsInput,
  type TrackOrderInput,
  type UpdateCartInput,
  type UserProfile,
} from '@twiggy/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMcpApp } from '../src/app.js';
import type { CommerceClient } from '../src/client/commerceClient.js';
import { CommerceClientError } from '../src/errors.js';

const TEST_JWT_SECRET = 'test-mcp-jwt-secret-1234567890';
const USER_A_ID = '11111111-1111-4111-8111-111111111111';
const USER_B_ID = '22222222-2222-4222-8222-222222222222';

const RESTAURANTS: Restaurant[] = [
  {
    id: 'R001',
    name: 'Chaat Hub 1',
    city: 'Bengaluru',
    cuisine: 'South Indian',
    lat: 13.04221,
    lng: 77.61355,
    rating: 4.7,
    open_hours: '10:00-23:00',
    is_open: true,
    price_band: 2,
  },
  {
    id: 'R002',
    name: 'Closed Kitchen',
    city: 'Bengaluru',
    cuisine: 'North Indian',
    lat: 12.9716,
    lng: 77.5946,
    rating: 4.2,
    open_hours: '11:00-20:00',
    is_open: false,
    price_band: 2,
  },
];

const DISHES: Dish[] = [
  {
    id: 'D0001',
    restaurant_id: 'R001',
    name: 'Mysore Masala Dosa',
    veg_type: 'veg',
    jain_friendly: false,
    spice_level: 4,
    allergens: [],
    price: 343,
    prep_minutes: 10,
    rating: 4.1,
  },
  {
    id: 'D0002',
    restaurant_id: 'R001',
    name: 'Peanut Chutney Platter',
    veg_type: 'veg',
    jain_friendly: true,
    spice_level: 2,
    allergens: ['peanut'],
    price: 220,
    prep_minutes: 12,
    rating: 4.3,
  },
  {
    id: 'D0003',
    restaurant_id: 'R001',
    name: 'Chicken Chettinad Bowl',
    veg_type: 'nonveg',
    jain_friendly: false,
    spice_level: 5,
    allergens: [],
    price: 450,
    prep_minutes: 18,
    rating: 4.5,
  },
  {
    id: 'D0004',
    restaurant_id: 'R001',
    name: 'Royal Feast Thali',
    veg_type: 'veg',
    jain_friendly: true,
    spice_level: 2,
    allergens: [],
    price: 1200,
    prep_minutes: 25,
    rating: 4.8,
  },
  {
    id: 'D0026',
    restaurant_id: 'R002',
    name: 'Paneer Tikka',
    veg_type: 'veg',
    jain_friendly: false,
    spice_level: 3,
    allergens: ['dairy'],
    price: 300,
    prep_minutes: 15,
    rating: 4.4,
  },
];

class InMemoryCommerceClient implements CommerceClient {
  private readonly profiles = new Map<string, UserProfile>();
  private readonly carts = new Map<
    string,
    { restaurantId: string | null; items: Map<string, number> }
  >();
  private readonly confirmations = new Map<
    string,
    {
      id: string;
      userId: string;
      cartHash: string;
      restaurantId: string;
      totalInr: number;
      etaMinutes: number;
      deliveryAddress: string;
      used: boolean;
      expiresAtMs: number;
    }
  >();
  private readonly orders = new Map<string, Order>();

  constructor() {
    this.reset();
  }

  reset(): void {
    this.profiles.clear();
    this.carts.clear();
    this.confirmations.clear();
    this.orders.clear();

    this.profiles.set(USER_A_ID, {
      user_id: USER_A_ID,
      email: 'alice@example.com',
      name: 'Alice',
      diet: 'veg',
      allergens: ['peanut'],
      default_city: 'Bengaluru',
      default_address: 'Indiranagar, Bengaluru',
      default_lat: 12.9784,
      default_lng: 77.6408,
      budget_cap: null,
    });
    this.profiles.set(USER_B_ID, {
      user_id: USER_B_ID,
      email: 'bob@example.com',
      name: 'Bob',
      diet: 'nonveg',
      allergens: [],
      default_city: 'Bengaluru',
      default_address: 'Koramangala, Bengaluru',
      default_lat: 12.9352,
      default_lng: 77.6245,
      budget_cap: null,
    });
  }

  expireConfirmation(confirmationId: string): void {
    const rec = this.confirmations.get(confirmationId);
    if (rec) {
      rec.expiresAtMs = Date.now() - 1000;
    }
  }

  private userIdFromToken(token: string): string {
    const payloadPart = token.split('.')[1];
    const decoded = JSON.parse(
      Buffer.from(payloadPart, 'base64url').toString('utf8'),
    ) as { sub: string };
    return decoded.sub;
  }

  private buildCartView(userId: string): CartView {
    const cart = this.carts.get(userId) ?? {
      restaurantId: null,
      items: new Map<string, number>(),
    };
    const restaurant = cart.restaurantId
      ? RESTAURANTS.find((r) => r.id === cart.restaurantId) ?? null
      : null;

    const items: CartItemView[] = [];
    for (const [dishId, qty] of [...cart.items.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const dish = DISHES.find((d) => d.id === dishId);
      if (!dish) continue;
      items.push({
        dish_id: dish.id,
        name: dish.name,
        veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly,
        allergens: dish.allergens,
        unit_price: dish.price,
        quantity: qty,
        line_total: dish.price * qty,
        prep_minutes: dish.prep_minutes,
        notes: null,
      });
    }

    const subtotal = items.reduce((acc, i) => acc + i.line_total, 0);
    const deliveryFee = items.length > 0 ? 30 : 0;
    const taxes = items.length > 0 ? Math.round(subtotal * 0.05) : 0;
    const total = subtotal + deliveryFee + taxes;
    const itemCount = items.reduce((acc, i) => acc + i.quantity, 0);
    const cartHash = createHash('sha256')
      .update(
        JSON.stringify(
          items.map((i) => ({
            dish_id: i.dish_id,
            quantity: i.quantity,
            unit_price: i.unit_price,
          })),
        ),
      )
      .digest('hex');

    return {
      cart_id: userId,
      user_id: userId,
      restaurant_id: restaurant?.id ?? null,
      restaurant_name: restaurant?.name ?? null,
      restaurant_is_open: restaurant?.is_open ?? null,
      items,
      subtotal_inr: subtotal,
      delivery_fee_inr: deliveryFee,
      taxes_inr: taxes,
      total_inr: total,
      item_count: itemCount,
      cart_hash: cartHash,
    };
  }

  async searchRestaurants(
    _token: string,
    input: SearchRestaurantsInput,
  ): Promise<{ restaurants: Restaurant[]; total: number }> {
    let list = [...RESTAURANTS];
    if (input.city) list = list.filter((r) => r.city === input.city);
    if (input.cuisine) {
      list = list.filter((r) =>
        r.cuisine.toLowerCase().includes(input.cuisine!.toLowerCase()),
      );
    }
    if (input.is_open !== undefined) {
      list = list.filter((r) => r.is_open === input.is_open);
    }
    if (input.query) {
      const q = input.query.toLowerCase();
      list = list.filter(
        (r) =>
          r.name.toLowerCase().includes(q) ||
          r.cuisine.toLowerCase().includes(q),
      );
    }
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 20;
    return {
      restaurants: list.slice(offset, offset + limit),
      total: list.length,
    };
  }

  async getMenu(
    _token: string,
    input: GetMenuInput,
  ): Promise<{ restaurant: Restaurant; dishes: Dish[] }> {
    const restaurant = RESTAURANTS.find((r) => r.id === input.restaurant_id);
    if (!restaurant) {
      throw new CommerceClientError(
        ERROR_CODES.NOT_FOUND,
        `Restaurant ${input.restaurant_id} not found`,
        404,
      );
    }
    let dishes = DISHES.filter((d) => d.restaurant_id === input.restaurant_id);
    if (input.exclude_allergens && input.exclude_allergens.length > 0) {
      dishes = dishes.filter(
        (d) => !d.allergens.some((a) => input.exclude_allergens!.includes(a)),
      );
    }
    if (input.max_spice !== undefined) {
      dishes = dishes.filter((d) => d.spice_level <= input.max_spice!);
    }
    return { restaurant, dishes };
  }

  async getCart(token: string): Promise<CartView> {
    return this.buildCartView(this.userIdFromToken(token));
  }

  async addToCart(token: string, input: AddToCartInput): Promise<CartView> {
    const userId = this.userIdFromToken(token);
    const profile = this.profiles.get(userId)!;
    const dish = DISHES.find((d) => d.id === input.dish_id);
    if (!dish) {
      throw new CommerceClientError(
        ERROR_CODES.NOT_FOUND,
        `Dish ${input.dish_id} not found`,
        404,
      );
    }
    const restaurant = RESTAURANTS.find((r) => r.id === dish.restaurant_id)!;
    if (!restaurant.is_open) {
      throw new CommerceClientError(
        ERROR_CODES.RESTAURANT_CLOSED,
        `Restaurant ${restaurant.name} is closed`,
        409,
      );
    }
    const conflictingAllergens = dish.allergens.filter((a) =>
      profile.allergens.includes(a),
    );
    if (conflictingAllergens.length > 0) {
      throw new CommerceClientError(
        ERROR_CODES.ALLERGEN_CONFLICT,
        `Dish contains blocked allergen: ${conflictingAllergens.join(', ')}`,
        422,
        { allergens: conflictingAllergens },
      );
    }
    if (profile.diet === 'veg' && dish.veg_type !== 'veg') {
      throw new CommerceClientError(
        ERROR_CODES.DIET_VIOLATION,
        `Dish ${dish.name} violates veg diet`,
        422,
      );
    }
    if (profile.diet === 'jain' && !dish.jain_friendly) {
      throw new CommerceClientError(
        ERROR_CODES.DIET_VIOLATION,
        `Dish ${dish.name} is not Jain friendly`,
        422,
      );
    }

    const cart = this.carts.get(userId) ?? {
      restaurantId: null,
      items: new Map<string, number>(),
    };
    if (
      cart.restaurantId &&
      cart.restaurantId !== dish.restaurant_id &&
      !input.replace_cart
    ) {
      throw new CommerceClientError(
        ERROR_CODES.SINGLE_RESTAURANT_CART_CONFLICT,
        'Cart already contains items from another restaurant',
        409,
      );
    }
    if (input.replace_cart) {
      cart.items.clear();
    }
    cart.restaurantId = dish.restaurant_id;
    const nextQty = input.set_quantity ? input.quantity : (cart.items.get(dish.id) ?? 0) + input.quantity;
    cart.items.set(dish.id, nextQty);
    this.carts.set(userId, cart);

    return this.buildCartView(userId);
  }

  async updateCart(token: string, input: UpdateCartInput): Promise<CartView> {
    const userId = this.userIdFromToken(token);
    const cart = this.carts.get(userId);
    if (!cart || !cart.items.has(input.dish_id)) {
      throw new CommerceClientError(
        ERROR_CODES.NOT_FOUND,
        `Dish ${input.dish_id} is not in cart`,
        404,
      );
    }
    if (input.quantity === 0) {
      cart.items.delete(input.dish_id);
      if (cart.items.size === 0) cart.restaurantId = null;
    } else {
      cart.items.set(input.dish_id, input.quantity);
    }
    return this.buildCartView(userId);
  }

  async previewOrder(
    token: string,
    input: PreviewOrderInput,
  ): Promise<OrderPreview> {
    const userId = this.userIdFromToken(token);
    const profile = this.profiles.get(userId)!;
    const cartView = this.buildCartView(userId);
    if (cartView.items.length === 0 || !cartView.restaurant_id) {
      throw new CommerceClientError(
        ERROR_CODES.CART_EMPTY,
        'Cart is empty',
        400,
      );
    }
    if (!cartView.restaurant_is_open) {
      throw new CommerceClientError(
        ERROR_CODES.RESTAURANT_CLOSED,
        'Restaurant is closed',
        409,
      );
    }

    const confirmationId = randomUUID();
    const etaMinutes =
      Math.max(...cartView.items.map((i) => i.prep_minutes)) + 15;
    const expiresAtMs = Date.now() + CONFIRMATION_TTL_MS;
    const deliveryAddress = input.delivery_address ?? profile.default_address;

    this.confirmations.set(confirmationId, {
      id: confirmationId,
      userId,
      cartHash: cartView.cart_hash,
      restaurantId: cartView.restaurant_id,
      totalInr: cartView.total_inr,
      etaMinutes,
      deliveryAddress,
      used: false,
      expiresAtMs,
    });

    return {
      confirmation_id: confirmationId,
      cart_hash: cartView.cart_hash,
      restaurant_id: cartView.restaurant_id,
      restaurant_name: cartView.restaurant_name!,
      items: cartView.items,
      subtotal_inr: cartView.subtotal_inr,
      delivery_fee_inr: cartView.delivery_fee_inr,
      taxes_inr: cartView.taxes_inr,
      total_inr: cartView.total_inr,
      eta_minutes: etaMinutes,
      delivery_address: deliveryAddress,
      requires_reconfirmation: cartView.total_inr > HIGH_VALUE_THRESHOLD_INR,
      high_value_threshold_inr: HIGH_VALUE_THRESHOLD_INR,
      expires_at: new Date(expiresAtMs).toISOString(),
    };
  }

  async placeOrder(token: string, input: PlaceOrderInput): Promise<Order> {
    const userId = this.userIdFromToken(token);
    const conf = this.confirmations.get(input.confirmation_id);
    if (!conf || conf.userId !== userId) {
      throw new CommerceClientError(
        ERROR_CODES.CONFIRMATION_NOT_FOUND,
        'Confirmation not found',
        404,
      );
    }
    if (conf.used) {
      throw new CommerceClientError(
        ERROR_CODES.CONFIRMATION_ALREADY_USED,
        'Confirmation already used',
        409,
      );
    }
    if (Date.now() > conf.expiresAtMs) {
      throw new CommerceClientError(
        ERROR_CODES.CONFIRMATION_EXPIRED,
        'Confirmation expired',
        410,
      );
    }

    const cartView = this.buildCartView(userId);
    if (cartView.cart_hash !== conf.cartHash) {
      throw new CommerceClientError(
        ERROR_CODES.CART_MODIFIED,
        'Cart changed since preview',
        409,
      );
    }
    if (!cartView.restaurant_is_open) {
      throw new CommerceClientError(
        ERROR_CODES.RESTAURANT_CLOSED,
        'Restaurant is closed',
        409,
      );
    }
    if (
      cartView.total_inr > HIGH_VALUE_THRESHOLD_INR &&
      !input.confirm_high_value
    ) {
      throw new CommerceClientError(
        ERROR_CODES.HIGH_VALUE_RECONFIRM_REQUIRED,
        `Order total ₹${cartView.total_inr} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}; explicit re-confirmation required`,
        428,
      );
    }

    conf.used = true;
    const now = new Date().toISOString();
    const orderId = randomUUID();
    const order: Order = {
      id: orderId,
      user_id: userId,
      restaurant_id: cartView.restaurant_id!,
      restaurant_name: cartView.restaurant_name!,
      confirmation_id: conf.id,
      status: 'PLACED',
      items: cartView.items,
      subtotal_inr: cartView.subtotal_inr,
      delivery_fee_inr: cartView.delivery_fee_inr,
      taxes_inr: cartView.taxes_inr,
      total_inr: cartView.total_inr,
      eta_minutes: conf.etaMinutes,
      delivery_address: conf.deliveryAddress,
      events: [
        {
          id: randomUUID(),
          status: 'PLACED',
          message: 'Order placed',
          created_at: now,
        },
      ],
      created_at: now,
      updated_at: now,
    };
    this.orders.set(orderId, order);
    this.carts.delete(userId);
    return order;
  }

  async getOrderStatus(
    token: string,
    input: TrackOrderInput,
  ): Promise<Order> {
    const userId = this.userIdFromToken(token);
    const order = this.orders.get(input.order_id);
    if (!order || order.user_id !== userId) {
      throw new CommerceClientError(
        ERROR_CODES.NOT_FOUND,
        `Order ${input.order_id} not found`,
        404,
      );
    }
    return order;
  }

  async cancelOrder(token: string, input: CancelOrderInput): Promise<Order> {
    const userId = this.userIdFromToken(token);
    const order = this.orders.get(input.order_id);
    if (!order || order.user_id !== userId) {
      throw new CommerceClientError(ERROR_CODES.NOT_FOUND, 'Order not found', 404);
    }
    if (order.status === 'CANCELLED') {
      throw new CommerceClientError(ERROR_CODES.ORDER_CANNOT_CANCEL, 'Order is already cancelled', 409);
    }
    order.status = 'CANCELLED';
    return order;
  }
}

function parseToolError(result: {
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
}): { error_code: string; message: string; details?: Record<string, unknown> } {
  expect(result.isError).toBe(true);
  const text = result.content[0]?.text ?? '{}';
  return JSON.parse(text) as {
    error_code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

async function createConnectedClient(
  mcpUrl: URL,
  token: string,
): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
  const transport = new StreamableHTTPClientTransport(mcpUrl, {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  const client = new Client(
    { name: 'twiggy-mcp-test-client', version: '0.1.0' },
    { capabilities: {} },
  );
  await client.connect(transport);
  return { client, transport };
}

describe('Twiggy MCP Server integration', () => {
  const commerce = new InMemoryCommerceClient();
  const { app, sessions } = createMcpApp({
    commerce,
    jwtSecret: TEST_JWT_SECRET,
  });

  let server: ReturnType<typeof serve>;
  let mcpUrl: URL;
  let baseUrl: string;
  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = serve({ fetch: app.fetch, port: 0 }, (info: AddressInfo) => {
        baseUrl = `http://127.0.0.1:${info.port}`;
        mcpUrl = new URL(`${baseUrl}/mcp`);
        resolve();
      });
    });

    tokenA = await signJwt(
      { sub: USER_A_ID, email: 'alice@example.com', role: 'user' },
      { secret: TEST_JWT_SECRET },
    );
    tokenB = await signJwt(
      { sub: USER_B_ID, email: 'bob@example.com', role: 'user' },
      { secret: TEST_JWT_SECRET },
    );
  });

  beforeEach(() => {
    commerce.reset();
  });

  afterAll(async () => {
    await sessions.closeAll();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('serves /health without auth and rejects unauthenticated or invalid JWT /mcp requests', async () => {
    const health = await fetch(`${baseUrl}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, service: 'twiggy-mcp' });

    const noAuth = await fetch(mcpUrl, { method: 'POST', body: '{}' });
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers.get('www-authenticate')).toBe('Bearer');

    const badJwt = await signJwt(
      { sub: USER_A_ID, email: 'alice@example.com', role: 'user' },
      { secret: 'wrong-secret' },
    );
    const badRes = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${badJwt}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    expect(badRes.status).toBe(401);
  });

  it('lists all 8 tools and validates tool arguments', async () => {
    const { client, transport } = await createConnectedClient(mcpUrl, tokenA);
    try {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name).sort();
      expect(names).toEqual([
        'add_to_cart',
        'cancel_order',
        'get_menu',
        'place_order',
        'preview_order',
        'search_restaurants',
        'track_order',
        'view_cart',
      ]);

      const invalidCall = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0001', quantity: -1 },
      });
      expect(invalidCall.isError).toBe(true);
    } finally {
      await transport.terminateSession().catch(() => undefined);
      await client.close();
    }
  });

  it('enforces Streamable HTTP session lifecycle and blocks cross-user session hijack', async () => {
    const noSessionPost = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(noSessionPost.status).toBe(400);

    const { client, transport } = await createConnectedClient(mcpUrl, tokenA);
    const sid = transport.sessionId!;
    expect(sid).toBeTruthy();

    // User B cannot use User A's session ID on POST, GET, or DELETE
    const hijackPost = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenB}`,
        'Content-Type': 'application/json',
        'mcp-session-id': sid,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    expect(hijackPost.status).toBe(403);

    const hijackDelete = await fetch(mcpUrl, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${tokenB}`,
        'mcp-session-id': sid,
      },
    });
    expect(hijackDelete.status).toBe(403);

    // User A terminates session -> subsequent POST returns 404
    await transport.terminateSession();
    await client.close();

    const afterDelete = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'application/json',
        'mcp-session-id': sid,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
    });
    expect(afterDelete.status).toBe(404);
  });

  it('isolates carts, confirmations, and orders per user', async () => {
    const connA = await createConnectedClient(mcpUrl, tokenA);
    const connB = await createConnectedClient(mcpUrl, tokenB);

    try {
      await connA.client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0001', quantity: 1 },
      });

      const cartB = await connB.client.callTool({
        name: 'view_cart',
        arguments: {},
      });
      expect(cartB.isError).toBeFalsy();
      expect((cartB.structuredContent as CartView).items).toHaveLength(0);

      const previewA = await connA.client.callTool({
        name: 'preview_order',
        arguments: {},
      });
      const confirmationIdA = (previewA.structuredContent as OrderPreview)
        .confirmation_id;

      // User B cannot place order using User A's confirmation_id
      const stealConfirm = await connB.client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: confirmationIdA },
      });
      expect(
        parseToolError(
          stealConfirm as {
            isError?: boolean;
            content: Array<{ type: string; text?: string }>;
          },
        ).error_code,
      ).toBe(ERROR_CODES.CONFIRMATION_NOT_FOUND);

      const orderA = await connA.client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: confirmationIdA },
      });
      const orderIdA = (orderA.structuredContent as Order).id;

      // User B cannot read User A's order status
      const stealStatus = await connB.client.callTool({
        name: 'track_order',
        arguments: { order_id: orderIdA },
      });
      expect(
        parseToolError(
          stealStatus as {
            isError?: boolean;
            content: Array<{ type: string; text?: string }>;
          },
        ).error_code,
      ).toBe(ERROR_CODES.NOT_FOUND);
    } finally {
      await connA.transport.terminateSession().catch(() => undefined);
      await connB.transport.terminateSession().catch(() => undefined);
      await connA.client.close();
      await connB.client.close();
    }
  });

  it('enforces confirmation_id single-use, cart_hash binding, and expiry', async () => {
    const { client, transport } = await createConnectedClient(mcpUrl, tokenA);
    try {
      const searchRes = await client.callTool({
        name: 'search_restaurants',
        arguments: { city: 'Bengaluru', is_open: true },
      });
      expect((searchRes.structuredContent as { total: number }).total).toBe(1);

      const menuRes = await client.callTool({
        name: 'get_menu',
        arguments: { restaurant_id: 'R001' },
      });
      expect(
        (menuRes.structuredContent as { restaurant: Restaurant }).restaurant.id,
      ).toBe('R001');

      await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0001', quantity: 1 },
      });

      const preview1 = await client.callTool({
        name: 'preview_order',
        arguments: {},
      });
      const conf1 = (preview1.structuredContent as OrderPreview).confirmation_id;

      // Modify cart -> stale confirmation_id fails with CART_MODIFIED
      await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0001', quantity: 2, set_quantity: true },
      });
      const staleOrder = await client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: conf1 },
      });
      expect(
        parseToolError(
          staleOrder as {
            isError?: boolean;
            content: Array<{ type: string; text?: string }>;
          },
        ).error_code,
      ).toBe(ERROR_CODES.CART_MODIFIED);

      // Fresh preview -> expired confirmation_id fails with CONFIRMATION_EXPIRED
      const preview2 = await client.callTool({
        name: 'preview_order',
        arguments: {},
      });
      const conf2 = (preview2.structuredContent as OrderPreview).confirmation_id;
      commerce.expireConfirmation(conf2);
      const expiredOrder = await client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: conf2 },
      });
      expect(
        parseToolError(
          expiredOrder as {
            isError?: boolean;
            content: Array<{ type: string; text?: string }>;
          },
        ).error_code,
      ).toBe(ERROR_CODES.CONFIRMATION_EXPIRED);

      // Fresh preview -> place_order succeeds, second use fails with CONFIRMATION_ALREADY_USED
      const preview3 = await client.callTool({
        name: 'preview_order',
        arguments: {},
      });
      const conf3 = (preview3.structuredContent as OrderPreview).confirmation_id;
      const placed = await client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: conf3 },
      });
      const orderId = (placed.structuredContent as Order).id;

      const statusRes = await client.callTool({
        name: 'track_order',
        arguments: { order_id: orderId },
      });
      expect((statusRes.structuredContent as Order).status).toBe('PLACED');

      const cancelRes = await client.callTool({
        name: 'cancel_order',
        arguments: { order_id: orderId, reason: 'Testing cancel' },
      });
      expect(cancelRes.isError).toBeFalsy();
      expect((cancelRes.structuredContent as Order).status).toBe('CANCELLED');

      const secondCancel = await client.callTool({
        name: 'cancel_order',
        arguments: { order_id: orderId },
      });
      expect(secondCancel.isError).toBe(true);

      const replayOrder = await client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: conf3 },
      });
      expect(
        parseToolError(
          replayOrder as {
            isError?: boolean;
            content: Array<{ type: string; text?: string }>;
          },
        ).error_code,
      ).toBe(ERROR_CODES.CONFIRMATION_ALREADY_USED);
    } finally {
      await transport.terminateSession().catch(() => undefined);
      await client.close();
    }
  });

  it('rejects allergen conflicts, diet violations, closed restaurants, and >2000 INR without reconfirmation', async () => {
    const { client, transport } = await createConnectedClient(mcpUrl, tokenA);
    try {
      // Allergen block (Alice has peanut allergy; D0002 has peanut)
      const allergenRes = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0002', quantity: 1 },
      });
      expect(
        parseToolError(
          allergenRes as {
            isError?: boolean;
            content: Array<{ type: string; text?: string }>;
          },
        ).error_code,
      ).toBe(ERROR_CODES.ALLERGEN_CONFLICT);

      // Diet block (Alice is veg; D0003 is nonveg)
      const dietRes = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0003', quantity: 1 },
      });
      expect(
        parseToolError(
          dietRes as {
            isError?: boolean;
            content: Array<{ type: string; text?: string }>;
          },
        ).error_code,
      ).toBe(ERROR_CODES.DIET_VIOLATION);

      // Closed restaurant block (R002 is closed; D0026 belongs to R002)
      const closedRes = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0026', quantity: 1 },
      });
      expect(
        parseToolError(
          closedRes as {
            isError?: boolean;
            content: Array<{ type: string; text?: string }>;
          },
        ).error_code,
      ).toBe(ERROR_CODES.RESTAURANT_CLOSED);

      // High-value > 2000 INR reconfirmation gate (2 x 1200 = 2400 + fee + tax)
      await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0004', quantity: 2 },
      });
      const highPreview = await client.callTool({
        name: 'preview_order',
        arguments: {},
      });
      const previewData = highPreview.structuredContent as OrderPreview;
      expect(previewData.requires_reconfirmation).toBe(true);
      expect(previewData.total_inr).toBeGreaterThan(HIGH_VALUE_THRESHOLD_INR);

      const unconfirmedPlace = await client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: previewData.confirmation_id },
      });
      expect(
        parseToolError(
          unconfirmedPlace as {
            isError?: boolean;
            content: Array<{ type: string; text?: string }>;
          },
        ).error_code,
      ).toBe(ERROR_CODES.HIGH_VALUE_RECONFIRM_REQUIRED);

      const confirmedPlace = await client.callTool({
        name: 'place_order',
        arguments: {
          confirmation_id: previewData.confirmation_id,
          confirm_high_value: true,
        },
      });
      expect(confirmedPlace.isError).toBeFalsy();
      expect((confirmedPlace.structuredContent as Order).status).toBe(
        'PLACED',
      );
    } finally {
      await transport.terminateSession().catch(() => undefined);
      await client.close();
    }
  });
});

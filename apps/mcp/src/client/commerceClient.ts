import {
  type AddToCartInput,
  type CancelOrderInput,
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
} from '@twiggy/shared';
import { CommerceClientError } from '../errors.js';

export interface CommerceClient {
  searchRestaurants(
    token: string,
    input: SearchRestaurantsInput,
  ): Promise<{ restaurants: Restaurant[]; total: number }>;
  getMenu(
    token: string,
    input: GetMenuInput,
  ): Promise<{ restaurant: Restaurant; dishes: Dish[] }>;
  getCart(token: string): Promise<CartView>;
  addToCart(token: string, input: AddToCartInput): Promise<CartView>;
  updateCart(token: string, input: UpdateCartInput): Promise<CartView>;
  previewOrder(token: string, input: PreviewOrderInput): Promise<OrderPreview>;
  placeOrder(token: string, input: PlaceOrderInput): Promise<Order>;
  getOrderStatus(token: string, input: TrackOrderInput): Promise<Order>;
  cancelOrder(token: string, input: CancelOrderInput): Promise<Order>;
}

export class HttpCommerceClient implements CommerceClient {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(options?: { baseUrl?: string; fetchImpl?: typeof fetch }) {
    this.baseUrl = (
      options?.baseUrl ??
      process.env.API_BASE_URL ??
      'http://localhost:3001'
    ).replace(/\/+$/, '');
    this.fetchFn = options?.fetchImpl ?? globalThis.fetch;
  }

  private async request<T>(
    path: string,
    token: string,
    init?: RequestInit,
  ): Promise<T> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    });

    if (!res.ok) {
      let code = 'INTERNAL_ERROR';
      let message = `Upstream API error (${res.status})`;
      let details: Record<string, unknown> | undefined;

      try {
        const body = (await res.json()) as {
          error?: {
            code?: string;
            message?: string;
            details?: Record<string, unknown>;
          };
        };
        if (body?.error?.code) code = body.error.code;
        if (body?.error?.message) message = body.error.message;
        if (body?.error?.details) details = body.error.details;
      } catch {
        // Ignore non-JSON error body
      }

      throw new CommerceClientError(code, message, res.status, details);
    }

    return (await res.json()) as T;
  }

  async searchRestaurants(
    token: string,
    input: SearchRestaurantsInput,
  ): Promise<{ restaurants: Restaurant[]; total: number }> {
    const params = new URLSearchParams();
    if (input.city !== undefined) params.set('city', input.city);
    if (input.cuisine !== undefined) params.set('cuisine', input.cuisine);
    if (input.query !== undefined) params.set('query', input.query);
    if (input.is_open !== undefined) params.set('is_open', String(input.is_open));
    if (input.veg_only !== undefined) params.set('veg_only', String(input.veg_only));
    if (input.max_price !== undefined) params.set('max_price', String(input.max_price));
    if (input.max_eta_minutes !== undefined) {
      params.set('max_eta_minutes', String(input.max_eta_minutes));
    }
    if (input.max_price_band !== undefined) {
      params.set('max_price_band', String(input.max_price_band));
    }
    if (input.min_rating !== undefined) {
      params.set('min_rating', String(input.min_rating));
    }
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    if (input.offset !== undefined) params.set('offset', String(input.offset));

    const qs = params.toString();
    return this.request(`/restaurants${qs ? `?${qs}` : ''}`, token);
  }

  async getMenu(
    token: string,
    input: GetMenuInput,
  ): Promise<{ restaurant: Restaurant; dishes: Dish[] }> {
    const params = new URLSearchParams();
    if (input.diet !== undefined) params.set('diet', input.diet);
    if (input.exclude_allergens && input.exclude_allergens.length > 0) {
      params.set('exclude_allergens', input.exclude_allergens.join(','));
    }
    if (input.max_spice !== undefined) {
      params.set('max_spice', String(input.max_spice));
    }
    if (input.max_price !== undefined) {
      params.set('max_price', String(input.max_price));
    }
    if (input.max_prep_minutes !== undefined) {
      params.set('max_prep_minutes', String(input.max_prep_minutes));
    }
    if (input.query !== undefined) params.set('query', input.query);

    const qs = params.toString();
    return this.request(
      `/restaurants/${encodeURIComponent(input.restaurant_id)}/menu${qs ? `?${qs}` : ''}`,
      token,
    );
  }

  async getCart(token: string): Promise<CartView> {
    return this.request('/cart', token);
  }

  async addToCart(token: string, input: AddToCartInput): Promise<CartView> {
    return this.request('/cart/items', token, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async updateCart(token: string, input: UpdateCartInput): Promise<CartView> {
    return this.request(
      `/cart/items/${encodeURIComponent(input.dish_id)}`,
      token,
      {
        method: 'PATCH',
        body: JSON.stringify({ quantity: input.quantity }),
      },
    );
  }

  async previewOrder(
    token: string,
    input: PreviewOrderInput,
  ): Promise<OrderPreview> {
    return this.request('/orders/preview', token, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async placeOrder(token: string, input: PlaceOrderInput): Promise<Order> {
    return this.request('/orders', token, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async getOrderStatus(
    token: string,
    input: TrackOrderInput,
  ): Promise<Order> {
    return this.request(
      `/orders/${encodeURIComponent(input.order_id)}`,
      token,
    );
  }

  async cancelOrder(
    token: string,
    input: CancelOrderInput,
  ): Promise<Order> {
    return this.request(
      `/orders/${encodeURIComponent(input.order_id)}/cancel`,
      token,
      {
        method: 'POST',
        body: JSON.stringify(input.reason ? { reason: input.reason } : {}),
      },
    );
  }
}

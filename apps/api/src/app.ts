import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import {
  AddToCartInputSchema,
  AppError,
  CancelOrderInputSchema,
  ERROR_CODES,
  EvalTokenInputSchema,
  GetMenuInputSchema,
  GetOrderStatusInputSchema,
  LoginInputSchema,
  PlaceOrderInputSchema,
  PreviewOrderInputSchema,
  RegisterInputSchema,
  SearchRestaurantsInputSchema,
  UpdateCartInputSchema,
  UpdateProfileInputSchema,
  verifyJwt,
} from '@twiggy/shared';
import { requireAuth, type AuthVariables } from './auth/middleware.js';
import { AuthService } from './auth/service.js';
import { CommerceService } from './commerce/service.js';
import type { Database } from './db/client.js';
import { transcribeWithSarvam, type TranscribeAudioFn } from './voice/sarvam.js';

export interface CreateAppOptions {
  transcribeAudio?: TranscribeAudioFn;
}

function parseOrThrow<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'Invalid request payload', {
      issues: result.error.issues,
    });
  }
  return result.data;
}

export function createApp(db: Database, options?: CreateAppOptions): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const authService = new AuthService(db);
  const commerce = new CommerceService(db);
  const transcribeFn: TranscribeAudioFn =
    options?.transcribeAudio ?? ((params) => transcribeWithSarvam(params));

  // Sliding-window rate limit for public /eval/token (60 req / 60s per IP)
  const evalTokenHits = new Map<string, number[]>();
  const checkEvalTokenRateLimit = (ip: string): void => {
    const now = Date.now();
    const cutoff = now - 60_000;
    const recent = (evalTokenHits.get(ip) ?? []).filter((t) => t > cutoff);
    if (recent.length >= 60) {
      throw new AppError(
        ERROR_CODES.RATE_LIMITED,
        'Too many eval token requests; please retry shortly',
      );
    }
    recent.push(now);
    evalTokenHits.set(ip, recent);
  };

  app.use('*', cors());

  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json(err.toJSON(), err.status as ContentfulStatusCode);
    }
    if (err instanceof SyntaxError) {
      return c.json(
        new AppError(ERROR_CODES.VALIDATION_ERROR, 'Malformed JSON body').toJSON(),
        400,
      );
    }
    console.error('Unhandled API error:', err);
    return c.json(
      { error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } },
      500,
    );
  });

  app.get('/health', (c) => c.json({ ok: true, service: 'twiggy-api' }));

  // Auth routes
  app.post('/auth/register', async (c) => {
    const body = await c.req.json();
    const input = parseOrThrow(RegisterInputSchema, body);
    const res = await authService.register(input);
    return c.json(res, 201);
  });

  app.post('/auth/login', async (c) => {
    const body = await c.req.json();
    const input = parseOrThrow(LoginInputSchema, body);
    const res = await authService.login(input);
    return c.json(res, 200);
  });

  // Public test-token endpoint (both /eval/token for Caddy-stripped /api/* and /api/eval/token direct)
  const handleEvalToken = async (c: import('hono').Context) => {
    const ip =
      c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
      c.req.header('x-real-ip') ||
      'unknown';
    checkEvalTokenRateLimit(ip);
    const body = await c.req.json();
    const input = parseOrThrow(EvalTokenInputSchema, body);
    const res = await authService.createEvalToken(input);
    return c.json(res, 201);
  };
  app.post('/eval/token', handleEvalToken);
  app.post('/api/eval/token', handleEvalToken);

  // Profile routes
  app.get('/me/profile', requireAuth, async (c) => {
    const { sub } = c.get('auth');
    const profile = await authService.getProfile(sub);
    return c.json(profile);
  });

  app.put('/me/profile', requireAuth, async (c) => {
    const { sub } = c.get('auth');
    const body = await c.req.json();
    const input = parseOrThrow(UpdateProfileInputSchema, body);
    const profile = await authService.updateProfile(sub, input);
    return c.json(profile);
  });

  // Catalog routes
  app.get('/restaurants', async (c) => {
    const q = c.req.query();
    const parsed = parseOrThrow(SearchRestaurantsInputSchema, {
      city: q.city || undefined,
      cuisine: q.cuisine || undefined,
      query: q.query || undefined,
      is_open: q.is_open === undefined ? undefined : q.is_open === 'true',
      veg_only: q.veg_only === undefined ? undefined : q.veg_only === 'true',
      max_price: q.max_price ? Number(q.max_price) : undefined,
      max_eta_minutes: q.max_eta_minutes ? Number(q.max_eta_minutes) : undefined,
      max_price_band: q.max_price_band ? Number(q.max_price_band) : undefined,
      min_rating: q.min_rating ? Number(q.min_rating) : undefined,
      limit: q.limit ? Number(q.limit) : undefined,
      offset: q.offset ? Number(q.offset) : undefined,
    });
    let userId: string | undefined;
    const authHeader = c.req.header('authorization');
    if (authHeader?.startsWith('Bearer ')) {
      try {
        const payload = await verifyJwt(authHeader.slice(7).trim());
        userId = payload.sub;
      } catch {
        // Optional auth on catalog search; ignore invalid token
      }
    }
    const res = await commerce.searchRestaurants(parsed, userId);
    return c.json(res);
  });

  app.get('/restaurants/:id/description', async (c) => {
    const res = await commerce.getRestaurantDescription(c.req.param('id'));
    return c.json(res);
  });

  app.get('/restaurants/:id/menu', async (c) => {
    const q = c.req.query();
    const parsed = parseOrThrow(GetMenuInputSchema, {
      restaurant_id: c.req.param('id'),
      diet: q.diet || undefined,
      exclude_allergens: q.exclude_allergens
        ? q.exclude_allergens.split(',').filter(Boolean)
        : undefined,
      max_spice: q.max_spice ? Number(q.max_spice) : undefined,
      max_price: q.max_price ? Number(q.max_price) : undefined,
      max_prep_minutes: q.max_prep_minutes ? Number(q.max_prep_minutes) : undefined,
      query: q.query || undefined,
    });
    const res = await commerce.getMenu(parsed);
    return c.json(res);
  });

  // Cart routes
  app.get('/cart', requireAuth, async (c) => {
    const { sub } = c.get('auth');
    const cart = await commerce.getCart(sub);
    return c.json(cart);
  });

  app.post('/cart/items', requireAuth, async (c) => {
    const { sub } = c.get('auth');
    const body = await c.req.json();
    const input = parseOrThrow(AddToCartInputSchema, body);
    const cart = await commerce.addToCart(sub, input);
    return c.json(cart);
  });

  app.patch('/cart/items/:dishId', requireAuth, async (c) => {
    const { sub } = c.get('auth');
    const body = await c.req.json();
    const quantitySchema = z.object({ quantity: z.number().int().min(0).max(50) });
    const { quantity } = parseOrThrow(quantitySchema, body);
    const input = parseOrThrow(UpdateCartInputSchema, {
      dish_id: c.req.param('dishId'),
      quantity,
    });
    const cart = await commerce.updateCart(sub, input);
    return c.json(cart);
  });

  app.delete('/cart', requireAuth, async (c) => {
    const { sub } = c.get('auth');
    const cart = await commerce.clearCart(sub);
    return c.json(cart);
  });

  // Order routes
  app.post('/orders/preview', requireAuth, async (c) => {
    const { sub } = c.get('auth');
    const rawBody = await c.req.text();
    const body = rawBody ? JSON.parse(rawBody) : {};
    const input = parseOrThrow(PreviewOrderInputSchema, body);
    const preview = await commerce.previewOrder(sub, input);
    return c.json(preview);
  });

  app.post('/orders', requireAuth, async (c) => {
    const { sub } = c.get('auth');
    const body = await c.req.json();
    const input = parseOrThrow(PlaceOrderInputSchema, body);
    const order = await commerce.placeOrder(sub, input);
    return c.json(order, 201);
  });

  app.get('/orders', requireAuth, async (c) => {
    const { sub } = c.get('auth');
    const list = await commerce.listOrders(sub);
    return c.json({ orders: list });
  });

  app.get('/orders/:id', requireAuth, async (c) => {
    const { sub } = c.get('auth');
    const { order_id } = parseOrThrow(GetOrderStatusInputSchema, {
      order_id: c.req.param('id'),
    });
    const order = await commerce.getOrderStatus(sub, order_id);
    return c.json(order);
  });

  app.post('/orders/:id/cancel', requireAuth, async (c) => {
    const { sub } = c.get('auth');
    const rawBody = await c.req.text();
    const body = rawBody ? JSON.parse(rawBody) : {};
    // The path names the order; an order_id in the body is ignored.
    const { order_id, reason } = parseOrThrow(CancelOrderInputSchema, {
      ...(typeof body === 'object' && body !== null ? body : {}),
      order_id: c.req.param('id'),
    });
    const order = await commerce.cancelOrder(sub, order_id, reason);
    return c.json(order);
  });

  // Voice transcription route (both /voice/transcribe for Caddy-stripped /api/* and /api/voice/transcribe)
  const handleVoiceTranscribe = async (c: import('hono').Context) => {
    const form = await c.req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'Missing multipart audio field "file"');
    }
    const durationRaw = form.get('duration_seconds');
    if (typeof durationRaw === 'string' && durationRaw.trim() !== '') {
      const duration = Number(durationRaw);
      if (Number.isFinite(duration) && duration > 30) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          'Audio duration exceeds 30 seconds limit',
        );
      }
    }
    const modeRaw = form.get('mode');
    const mode =
      modeRaw === 'transcribe' || modeRaw === 'codemix' || modeRaw === 'translate'
        ? modeRaw
        : 'codemix';
    const langRaw = form.get('language_code');
    const languageCode = typeof langRaw === 'string' && langRaw.trim() ? langRaw.trim() : 'unknown';

    const result = await transcribeFn({ file, mode, languageCode });
    return c.json(result);
  };
  app.post('/voice/transcribe', requireAuth, handleVoiceTranscribe);
  app.post('/api/voice/transcribe', requireAuth, handleVoiceTranscribe);

  return app;
}

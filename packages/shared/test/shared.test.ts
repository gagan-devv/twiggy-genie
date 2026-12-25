import { describe, expect, it } from 'vitest';
import {
  AppError,
  CITY_DEFAULT_COORDS,
  ERROR_CODES,
  EvalTokenInputSchema,
  HIGH_VALUE_THRESHOLD_INR,
  OrderStatusSchema,
  computeCartHash,
  computeDeliveryEtaMinutes,
  findMatchingAllergens,
  isDishAllowedForDiet,
  normalizeDiet,
  signJwt,
  verifyJwt,
} from '../src/index.js';

describe('@twiggy/shared', () => {
  it('enforces diet rules for jain, veg, egg, eggetarian, and nonveg', () => {
    const jainDish = { veg_type: 'veg' as const, jain_friendly: true };
    const vegDish = { veg_type: 'veg' as const, jain_friendly: false };
    const eggDish = { veg_type: 'egg' as const, jain_friendly: false };
    const nonvegDish = { veg_type: 'nonveg' as const, jain_friendly: false };

    expect(isDishAllowedForDiet(jainDish, 'jain')).toBe(true);
    expect(isDishAllowedForDiet(vegDish, 'jain')).toBe(false);
    expect(isDishAllowedForDiet(eggDish, 'jain')).toBe(false);

    expect(isDishAllowedForDiet(vegDish, 'veg')).toBe(true);
    expect(isDishAllowedForDiet(eggDish, 'veg')).toBe(false);

    expect(isDishAllowedForDiet(eggDish, 'egg')).toBe(true);
    expect(isDishAllowedForDiet(eggDish, 'eggetarian')).toBe(true);
    expect(isDishAllowedForDiet(nonvegDish, 'egg')).toBe(false);
    expect(isDishAllowedForDiet(nonvegDish, 'eggetarian')).toBe(false);
    expect(normalizeDiet('eggetarian')).toBe('egg');

    expect(isDishAllowedForDiet(nonvegDish, 'nonveg')).toBe(true);

    const parsedToken = EvalTokenInputSchema.parse({ diet: 'eggetarian', city: 'Bengaluru' });
    expect(parsedToken.allergens).toEqual([]);
    expect(parsedToken.budget).toBe(500);
    expect(OrderStatusSchema.options).toEqual([
      'PLACED',
      'ACCEPTED',
      'PREPARING',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'CANCELLED',
    ]);
  });

  it('detects matching allergens', () => {
    expect(findMatchingAllergens(['dairy', 'peanut'], ['peanut', 'soy'])).toEqual(['peanut']);
    expect(findMatchingAllergens(['dairy'], ['soy'])).toEqual([]);
  });

  it('computes deterministic cart hash independent of item ordering', () => {
    const h1 = computeCartHash('R001', [
      { dish_id: 'D0001', quantity: 2, unit_price: 343 },
      { dish_id: 'D0003', quantity: 1, unit_price: 200 },
    ]);
    const h2 = computeCartHash('R001', [
      { dish_id: 'D0003', quantity: 1, unit_price: 200 },
      { dish_id: 'D0001', quantity: 2, unit_price: 343 },
    ]);
    const h3 = computeCartHash('R001', [
      { dish_id: 'D0003', quantity: 2, unit_price: 200 },
      { dish_id: 'D0001', quantity: 2, unit_price: 343 },
    ]);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(h1).toHaveLength(64);
  });

  it('computes delivery ETA from prep_minutes and coordinates', () => {
    const city = CITY_DEFAULT_COORDS.Bengaluru;
    const eta = computeDeliveryEtaMinutes({
      maxPrepMinutes: 18,
      restaurantLat: 13.04221,
      restaurantLng: 77.61355,
      deliveryLat: city.lat,
      deliveryLng: city.lng,
    });
    expect(eta.prep_minutes).toBe(18);
    expect(eta.travel_minutes).toBeGreaterThanOrEqual(5);
    expect(eta.eta_minutes).toBe(eta.prep_minutes + eta.travel_minutes);
  });

  it('signs and verifies HS256 JWT tokens', async () => {
    const token = await signJwt(
      { sub: '00000000-0000-4000-8000-000000000001', email: 'test@twiggy.local', role: 'user' },
      { secret: 'unit-test-secret' },
    );
    const verified = await verifyJwt(token, { secret: 'unit-test-secret' });
    expect(verified.email).toBe('test@twiggy.local');
    expect(verified.role).toBe('user');
  });

  it('formats AppError with canonical HTTP status', () => {
    const err = new AppError(ERROR_CODES.HIGH_VALUE_RECONFIRM_REQUIRED, 'Reconfirm', {
      threshold: HIGH_VALUE_THRESHOLD_INR,
    });
    expect(err.status).toBe(428);
    expect(err.toJSON()).toEqual({
      error: {
        code: 'HIGH_VALUE_RECONFIRM_REQUIRED',
        message: 'Reconfirm',
        details: { threshold: 2000 },
      },
    });
    expect(new AppError(ERROR_CODES.OUT_OF_DELIVERY_AREA, 'Other city').status).toBe(409);
  });
});

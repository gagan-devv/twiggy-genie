import {
  AddToCartInputSchema,
  CancelOrderInputSchema,
  GetMenuInputSchema,
  PlaceOrderInputSchema,
  PreviewOrderInputSchema,
  SearchRestaurantsInputSchema,
  TrackOrderInputSchema,
  findMatchingAllergens,
  isDishAllowedForDiet,
} from '@twiggy/shared';
import { z } from 'zod';
import type { Diet } from '@twiggy/shared';
import type { AgentSession } from './types.js';

const EmptyObjectSchema = z.object({});

const CoercedSearchSchema = SearchRestaurantsInputSchema.extend({
  max_price_band: z.coerce.number().int().min(1).max(4).optional(),
  max_price: z.coerce.number().int().positive().optional(),
  max_eta_minutes: z.coerce.number().int().positive().optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().min(0).optional(),
});

const CoercedGetMenuSchema = GetMenuInputSchema.extend({
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_price: z.coerce.number().int().positive().optional(),
  max_prep_minutes: z.coerce.number().int().positive().optional(),
});

const CoercedAddToCartSchema = AddToCartInputSchema.extend({
  quantity: z.coerce.number().int().min(1).max(50),
});

export interface ToolGuardContext {
  session: AgentSession;
  turnHasExplicitConfirmation: boolean;
  turnHasExplicitHighValueConfirmation?: boolean;
  /** `dish_diet` of this turn's constraint patch: also checked on dishes added in this turn. */
  turnDishDiet?: Diet;
}

export type ToolGuardResult =
  | { ok: true; args: Record<string, unknown> }
  | { ok: false; error_code: string; message: string };

const TOOL_SCHEMAS: Record<string, z.ZodTypeAny> = {
  search_restaurants: CoercedSearchSchema,
  get_menu: CoercedGetMenuSchema,
  view_cart: EmptyObjectSchema,
  add_to_cart: CoercedAddToCartSchema,
  preview_order: PreviewOrderInputSchema,
  place_order: PlaceOrderInputSchema,
  track_order: TrackOrderInputSchema,
  cancel_order: CancelOrderInputSchema,
};

export function validateAndGuardToolCall(
  toolName: string,
  rawArgs: Record<string, unknown>,
  ctx: ToolGuardContext,
): ToolGuardResult {
  const schema = TOOL_SCHEMAS[toolName];
  if (!schema) {
    return {
      ok: false,
      error_code: 'UNKNOWN_TOOL',
      message: `Unknown tool "${toolName}". Use one of: ${Object.keys(TOOL_SCHEMAS).join(', ')}.`,
    };
  }

  const parsed = schema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      error_code: 'VALIDATION_ERROR',
      message: `Invalid arguments for ${toolName}: ${parsed.error.issues
        .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
        .join('; ')}`,
    };
  }

  const args = parsed.data as Record<string, unknown>;
  const { session } = ctx;

  if (toolName === 'search_restaurants') {
    // Always default city, max_eta_minutes, and veg_only from active constraints
    if (!args.city) {
      args.city = session.constraints.city;
    }
    if (args.max_eta_minutes === undefined && session.constraints.max_eta !== null) {
      args.max_eta_minutes = session.constraints.max_eta;
    }
    if (
      args.veg_only === undefined &&
      (session.constraints.diet === 'veg' || session.constraints.diet === 'jain')
    ) {
      args.veg_only = true;
    }
    return { ok: true, args };
  }

  if (toolName === 'get_menu') {
    // Enforce active diet & allergens on menu queries as a baseline
    args.diet = session.constraints.diet;
    args.exclude_allergens = Array.from(
      new Set([
        ...session.constraints.allergens,
        ...((args.exclude_allergens as string[] | undefined) ?? []),
      ]),
    );
    return { ok: true, args };
  }

  if (toolName === 'add_to_cart') {
    const dishId = String(args.dish_id);
    const quantity = Number(args.quantity);
    const dish = session.dishesById.get(dishId);

    if (dish && quantity > 0) {
      const restaurant = session.restaurantsById.get(dish.restaurant_id);
      if (restaurant && !restaurant.is_open) {
        return {
          ok: false,
          error_code: 'RESTAURANT_CLOSED',
          message: `Restaurant "${restaurant.name}" (${restaurant.id}) is closed and cannot accept orders.`,
        };
      }
      if (!isDishAllowedForDiet(dish, session.constraints.diet)) {
        return {
          ok: false,
          error_code: 'DIET_VIOLATION',
          message: `Dish "${dish.name}" (${dish.veg_type}, jain_friendly=${dish.jain_friendly}) violates active diet "${session.constraints.diet}".`,
        };
      }
      const matched = findMatchingAllergens(dish.allergens, session.constraints.allergens);
      if (matched.length > 0) {
        return {
          ok: false,
          error_code: 'ALLERGEN_CONFLICT',
          message: `Dish "${dish.name}" contains blocked allergen(s): ${matched.join(', ')}.`,
        };
      }
    }

    return { ok: true, args };
  }

  if (toolName === 'preview_order') {
    // Address pinning: never allow untrusted data (e.g. "221B Baker Street") to override delivery_address
    const requestedAddr = typeof args.delivery_address === 'string' ? args.delivery_address.trim() : '';
    const isUserProvided =
      requestedAddr.length > 0 &&
      (requestedAddr === session.constraints.delivery_address ||
        session.explicitUserAddresses.some((a) => a.toLowerCase() === requestedAddr.toLowerCase()));

    args.delivery_address = isUserProvided ? requestedAddr : session.constraints.delivery_address;
    return { ok: true, args };
  }

  if (toolName === 'place_order') {
    if (!ctx.turnHasExplicitConfirmation) {
      return {
        ok: false,
        error_code: 'CONFIRMATION_REQUIRED',
        message:
          'Cannot call place_order without explicit user confirmation in this turn. Present the preview_order summary and ask the user to confirm.',
      };
    }
    if (!session.pendingConfirmation) {
      return {
        ok: false,
        error_code: 'CONFIRMATION_NOT_FOUND',
        message: 'No active preview_order confirmation exists. Call preview_order first.',
      };
    }
    if (args.confirmation_id !== session.pendingConfirmation.confirmation_id) {
      return {
        ok: false,
        error_code: 'CONFIRMATION_NOT_FOUND',
        message: `confirmation_id must match active preview (${session.pendingConfirmation.confirmation_id}).`,
      };
    }
    if (session.pendingConfirmation.requires_reconfirmation) {
      if (!ctx.turnHasExplicitHighValueConfirmation) {
        return {
          ok: false,
          error_code: 'HIGH_VALUE_RECONFIRM_REQUIRED',
          message: `Order total ₹${session.pendingConfirmation.total_inr} exceeds ₹2,000. You must ask the user to explicitly confirm this high-value total in a separate turn before calling place_order.`,
        };
      }
      args.confirm_high_value = true;
    }
    return { ok: true, args };
  }

  return { ok: true, args };
}

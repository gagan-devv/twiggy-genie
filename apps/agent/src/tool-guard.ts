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
  type Allergen,
  type Diet,
  type VegType,
} from '@twiggy/shared';
import { z } from 'zod';
import { stricterDiet } from './constraints.js';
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

/** What the diet and allergy checks need; a menu dish and a cart item both have it. */
interface CheckedDish {
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: readonly Allergen[];
}

function checkDietAndAllergens(
  dish: CheckedDish,
  diet: Diet,
  allergens: readonly Allergen[],
): ToolGuardResult | null {
  if (!isDishAllowedForDiet(dish, diet)) {
    return {
      ok: false,
      error_code: 'DIET_VIOLATION',
      message: `Dish "${dish.name}" (${dish.veg_type}, jain_friendly=${dish.jain_friendly}) violates active diet "${diet}".`,
    };
  }
  const matched = findMatchingAllergens(dish.allergens, allergens);
  if (matched.length > 0) {
    return {
      ok: false,
      error_code: 'ALLERGEN_CONFLICT',
      message: `Dish "${dish.name}" contains blocked allergen(s): ${matched.join(', ')}.`,
    };
  }
  return null;
}

/** Checks every item that is about to be ordered against the session's diet and allergies. */
function checkItemsToOrder(session: AgentSession, items: readonly CheckedDish[]): ToolGuardResult | null {
  for (const item of items) {
    const conflict = checkDietAndAllergens(item, session.constraints.diet, session.constraints.allergens);
    if (conflict && !conflict.ok) {
      return {
        ...conflict,
        message: `${conflict.message} It is in the cart, so the order cannot go ahead. Tell the user they can remove it in the cart panel.`,
      };
    }
  }
  return null;
}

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
  // A diet named in this turn's dish request can tighten the session's diet, never relax it
  const turnDiet = ctx.turnDishDiet
    ? stricterDiet(session.constraints.diet, ctx.turnDishDiet)
    : session.constraints.diet;

  if (toolName === 'search_restaurants') {
    // Always default city, max_eta_minutes, and veg_only from active constraints
    if (!args.city) {
      args.city = session.constraints.city;
    }
    if (args.max_eta_minutes === undefined && session.constraints.max_eta !== null) {
      args.max_eta_minutes = session.constraints.max_eta;
    }
    if (args.veg_only === undefined && (turnDiet === 'veg' || turnDiet === 'jain')) {
      args.veg_only = true;
    }
    return { ok: true, args };
  }

  if (toolName === 'get_menu') {
    // Enforce active diet & allergens on menu queries as a baseline
    args.diet = turnDiet;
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
    const menuDish = session.dishesById.get(dishId);
    const cartItem = session.cart?.items.find((item) => item.dish_id === dishId);
    const dish = menuDish ?? cartItem;

    if (!dish) {
      return {
        ok: false,
        error_code: 'DISH_NOT_LOADED',
        message: `Dish ${dishId} has not been loaded in this session, so its diet and allergens are unknown. Call get_menu first for its restaurant, then add the dish.`,
      };
    }

    const restaurant = menuDish ? session.restaurantsById.get(menuDish.restaurant_id) : undefined;
    if (restaurant && !restaurant.is_open) {
      return {
        ok: false,
        error_code: 'RESTAURANT_CLOSED',
        message: `Restaurant "${restaurant.name}" (${restaurant.id}) is closed and cannot accept orders.`,
      };
    }
    if (!menuDish && session.cart?.restaurant_is_open === false) {
      return {
        ok: false,
        error_code: 'RESTAURANT_CLOSED',
        message: `Restaurant "${session.cart.restaurant_name ?? session.cart.restaurant_id}" is closed and cannot accept orders.`,
      };
    }
    const conflict = checkDietAndAllergens(dish, turnDiet, session.constraints.allergens);
    if (conflict) return conflict;

    return { ok: true, args };
  }

  if (toolName === 'preview_order') {
    const conflict = checkItemsToOrder(session, session.cart?.items ?? []);
    if (conflict) return conflict;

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
    const conflict = checkItemsToOrder(session, [
      ...(session.cart?.items ?? []),
      ...session.pendingConfirmation.items,
    ]);
    if (conflict) return conflict;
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

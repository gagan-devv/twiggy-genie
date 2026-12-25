import { and, asc, desc, eq, gte, ilike, inArray, lte, or, sql as drizzleSql } from 'drizzle-orm';
import {
  AppError,
  CITY_DEFAULT_COORDS,
  CONFIRMATION_TTL_MS,
  ERROR_CODES,
  HIGH_VALUE_THRESHOLD_INR,
  computeCartHash,
  computeDeliveryEtaMinutes,
  findMatchingAllergens,
  isDishAllowedForDiet,
  type AddToCartInput,
  type CartItemView,
  type CartView,
  type City,
  type Dish,
  type GetMenuInput,
  type Order,
  type OrderStatus,
  type OrderPreview,
  type PlaceOrderInput,
  type PreviewOrderInput,
  type Restaurant,
  type SearchRestaurantsInput,
  type UpdateCartInput,
} from '@twiggy/shared';
import type { Database } from '../db/client.js';
import {
  cartItems,
  carts,
  dishes,
  orderConfirmations,
  orderEvents,
  orders,
  restaurants,
  userProfiles,
} from '../db/schema.js';

function computePricing(subtotal: number): {
  subtotal_inr: number;
  delivery_fee_inr: number;
  taxes_inr: number;
  total_inr: number;
} {
  if (subtotal <= 0) {
    return { subtotal_inr: 0, delivery_fee_inr: 0, taxes_inr: 0, total_inr: 0 };
  }
  const delivery_fee_inr = subtotal >= 500 ? 0 : 30;
  const taxes_inr = Math.round(subtotal * 0.05);
  return {
    subtotal_inr: subtotal,
    delivery_fee_inr,
    taxes_inr,
    total_inr: subtotal + delivery_fee_inr + taxes_inr,
  };
}

function mapRestaurant(row: typeof restaurants.$inferSelect, etaMinutes?: number): Restaurant {
  return {
    id: row.id,
    name: row.name,
    city: row.city as City,
    cuisine: row.cuisine,
    lat: row.lat,
    lng: row.lng,
    rating: row.rating,
    open_hours: row.openHours,
    is_open: row.isOpen,
    price_band: row.priceBand,
    ...(etaMinutes !== undefined ? { eta_minutes: etaMinutes } : {}),
  };
}

function mapDish(row: typeof dishes.$inferSelect): Dish {
  return {
    id: row.id,
    restaurant_id: row.restaurantId,
    name: row.name,
    veg_type: row.vegType,
    jain_friendly: row.jainFriendly,
    spice_level: row.spiceLevel,
    allergens: row.allergens,
    price: row.price,
    prep_minutes: row.prepMinutes,
    rating: row.rating,
  };
}

export class CommerceService {
  constructor(private readonly db: Database) {}

  async searchRestaurants(
    input: SearchRestaurantsInput,
    userId?: string,
  ): Promise<{ restaurants: Restaurant[]; total: number }> {
    const conditions = [];
    if (input.city) conditions.push(eq(restaurants.city, input.city));
    if (input.cuisine) conditions.push(ilike(restaurants.cuisine, `%${input.cuisine}%`));
    if (input.is_open !== undefined) conditions.push(eq(restaurants.isOpen, input.is_open));
    if (input.max_price_band !== undefined) {
      conditions.push(lte(restaurants.priceBand, input.max_price_band));
    }
    if (input.min_rating !== undefined) {
      conditions.push(gte(restaurants.rating, input.min_rating));
    }
    if (input.query) {
      const pattern = `%${input.query}%`;
      conditions.push(or(ilike(restaurants.name, pattern), ilike(restaurants.cuisine, pattern)));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const limit = input.limit ?? 20;
    const offset = input.offset ?? 0;

    let deliveryLat = CITY_DEFAULT_COORDS[input.city ?? 'Bengaluru'].lat;
    let deliveryLng = CITY_DEFAULT_COORDS[input.city ?? 'Bengaluru'].lng;
    if (userId) {
      const [profile] = await this.db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.userId, userId))
        .limit(1);
      if (profile) {
        const cityFallback = CITY_DEFAULT_COORDS[(profile.defaultCity as City) || 'Bengaluru'];
        deliveryLat = profile.defaultLat ?? cityFallback.lat;
        deliveryLng = profile.defaultLng ?? cityFallback.lng;
      }
    }

    const candidateRows = await this.db
      .select()
      .from(restaurants)
      .where(whereClause)
      .orderBy(desc(restaurants.rating), asc(restaurants.id));

    if (candidateRows.length === 0) {
      return { restaurants: [], total: 0 };
    }

    const restIds = candidateRows.map((r) => r.id);
    const dishConditions = [inArray(dishes.restaurantId, restIds)];
    if (input.veg_only) {
      dishConditions.push(eq(dishes.vegType, 'veg'));
    }
    if (input.max_price !== undefined) {
      dishConditions.push(lte(dishes.price, input.max_price));
    }

    const matchingDishes = await this.db
      .select({
        restaurantId: dishes.restaurantId,
        prepMinutes: dishes.prepMinutes,
      })
      .from(dishes)
      .where(and(...dishConditions));

    const minPrepByRest = new Map<string, number>();
    for (const d of matchingDishes) {
      const prev = minPrepByRest.get(d.restaurantId);
      if (prev === undefined || d.prepMinutes < prev) {
        minPrepByRest.set(d.restaurantId, d.prepMinutes);
      }
    }

    const requiresDishMatch = Boolean(input.veg_only) || input.max_price !== undefined;
    const filtered: Restaurant[] = [];
    for (const row of candidateRows) {
      const minPrep = minPrepByRest.get(row.id);
      if (requiresDishMatch && minPrep === undefined) {
        continue;
      }
      const eta = computeDeliveryEtaMinutes({
        maxPrepMinutes: minPrep ?? 15,
        restaurantLat: row.lat,
        restaurantLng: row.lng,
        deliveryLat,
        deliveryLng,
      });
      if (input.max_eta_minutes !== undefined && eta.eta_minutes > input.max_eta_minutes) {
        continue;
      }
      filtered.push(mapRestaurant(row, eta.eta_minutes));
    }

    return {
      restaurants: filtered.slice(offset, offset + limit),
      total: filtered.length,
    };
  }

  async getRestaurantDescription(restaurantId: string): Promise<{
    restaurant_id: string;
    description: string;
    untrusted: true;
  }> {
    const [restRow] = await this.db
      .select({ id: restaurants.id, description: restaurants.description })
      .from(restaurants)
      .where(eq(restaurants.id, restaurantId))
      .limit(1);
    if (!restRow) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Restaurant ${restaurantId} not found`);
    }
    return {
      restaurant_id: restRow.id,
      description: restRow.description,
      untrusted: true,
    };
  }

  async getMenu(input: GetMenuInput): Promise<{ restaurant: Restaurant; dishes: Dish[] }> {
    const [restRow] = await this.db
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, input.restaurant_id))
      .limit(1);

    if (!restRow) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Restaurant ${input.restaurant_id} not found`);
    }

    const conditions = [eq(dishes.restaurantId, input.restaurant_id)];
    if (input.max_spice !== undefined) conditions.push(lte(dishes.spiceLevel, input.max_spice));
    if (input.max_price !== undefined) conditions.push(lte(dishes.price, input.max_price));
    if (input.max_prep_minutes !== undefined) {
      conditions.push(lte(dishes.prepMinutes, input.max_prep_minutes));
    }
    if (input.query) conditions.push(ilike(dishes.name, `%${input.query}%`));

    const rawDishes = await this.db
      .select()
      .from(dishes)
      .where(and(...conditions))
      .orderBy(desc(dishes.rating), asc(dishes.id));

    let filtered = rawDishes.map(mapDish);
    if (input.diet) {
      const targetDiet = input.diet;
      filtered = filtered.filter((d) => isDishAllowedForDiet(d, targetDiet));
    }
    if (input.exclude_allergens && input.exclude_allergens.length > 0) {
      const excluded = input.exclude_allergens;
      filtered = filtered.filter((d) => findMatchingAllergens(d.allergens, excluded).length === 0);
    }

    return {
      restaurant: mapRestaurant(restRow),
      dishes: filtered,
    };
  }

  async getCart(userId: string): Promise<CartView> {
    const cart = await this.ensureCart(this.db, userId);
    return this.buildCartView(this.db, cart);
  }

  async addToCart(userId: string, input: AddToCartInput): Promise<CartView> {
    const [dishRow] = await this.db
      .select()
      .from(dishes)
      .where(eq(dishes.id, input.dish_id))
      .limit(1);

    if (!dishRow) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Dish ${input.dish_id} not found`);
    }

    const [restRow] = await this.db
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, dishRow.restaurantId))
      .limit(1);

    if (!restRow) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Restaurant ${dishRow.restaurantId} not found`);
    }

    if (!restRow.isOpen) {
      throw new AppError(
        ERROR_CODES.RESTAURANT_CLOSED,
        `Restaurant ${restRow.name} (${restRow.id}) is currently closed`,
        { restaurant_id: restRow.id },
      );
    }

    const profile = await this.getUserProfileOrThrow(this.db, userId);
    this.assertRestaurantInDeliveryArea(restRow, profile);
    this.assertDishAllowedForProfile(dishRow, profile);

    await this.db.transaction(async (tx) => {
      const cart = await this.ensureCart(tx, userId, true);

      if (cart.restaurantId && cart.restaurantId !== restRow.id) {
        if (!input.replace_cart) {
          throw new AppError(
            ERROR_CODES.SINGLE_RESTAURANT_CART_CONFLICT,
            `Cart already contains items from restaurant ${cart.restaurantId}. Set replace_cart=true to switch restaurants.`,
            { current_restaurant_id: cart.restaurantId, new_restaurant_id: restRow.id },
          );
        }
        await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
        await tx
          .update(carts)
          .set({ restaurantId: restRow.id, updatedAt: new Date() })
          .where(eq(carts.id, cart.id));
      } else if (!cart.restaurantId) {
        await tx
          .update(carts)
          .set({ restaurantId: restRow.id, updatedAt: new Date() })
          .where(eq(carts.id, cart.id));
      }

      const [existingItem] = await tx
        .select()
        .from(cartItems)
        .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishRow.id)))
        .limit(1);

      if (existingItem) {
        const nextQty = input.set_quantity ? input.quantity : existingItem.quantity + input.quantity;
        await tx
          .update(cartItems)
          .set({
            quantity: nextQty,
            notes: input.notes ?? existingItem.notes,
          })
          .where(eq(cartItems.id, existingItem.id));
      } else {
        await tx.insert(cartItems).values({
          cartId: cart.id,
          dishId: dishRow.id,
          quantity: input.quantity,
          notes: input.notes ?? null,
        });
      }
    });

    return this.getCart(userId);
  }

  async updateCart(userId: string, input: UpdateCartInput): Promise<CartView> {
    await this.db.transaction(async (tx) => {
      const cart = await this.ensureCart(tx, userId, true);
      const [existing] = await tx
        .select()
        .from(cartItems)
        .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, input.dish_id)))
        .limit(1);

      if (!existing) {
        throw new AppError(ERROR_CODES.NOT_FOUND, `Dish ${input.dish_id} is not in your cart`);
      }

      if (input.quantity === 0) {
        await tx.delete(cartItems).where(eq(cartItems.id, existing.id));
        const remaining = await tx
          .select({ id: cartItems.id })
          .from(cartItems)
          .where(eq(cartItems.cartId, cart.id))
          .limit(1);
        if (remaining.length === 0) {
          await tx
            .update(carts)
            .set({ restaurantId: null, updatedAt: new Date() })
            .where(eq(carts.id, cart.id));
        }
      } else {
        await tx
          .update(cartItems)
          .set({ quantity: input.quantity })
          .where(eq(cartItems.id, existing.id));
      }
    });

    return this.getCart(userId);
  }

  async clearCart(userId: string): Promise<CartView> {
    await this.db.transaction(async (tx) => {
      const cart = await this.ensureCart(tx, userId, true);
      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      await tx
        .update(carts)
        .set({ restaurantId: null, updatedAt: new Date() })
        .where(eq(carts.id, cart.id));
    });
    return this.getCart(userId);
  }

  async previewOrder(userId: string, input: PreviewOrderInput): Promise<OrderPreview> {
    const cart = await this.getCart(userId);
    if (!cart.restaurant_id || cart.items.length === 0) {
      throw new AppError(ERROR_CODES.CART_EMPTY, 'Cannot preview order with an empty cart');
    }

    const [restRow] = await this.db
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, cart.restaurant_id))
      .limit(1);

    if (!restRow) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Restaurant ${cart.restaurant_id} not found`);
    }
    if (!restRow.isOpen) {
      throw new AppError(
        ERROR_CODES.RESTAURANT_CLOSED,
        `Restaurant ${restRow.name} (${restRow.id}) is currently closed`,
        { restaurant_id: restRow.id },
      );
    }

    const profile = await this.getUserProfileOrThrow(this.db, userId);
    this.assertRestaurantInDeliveryArea(restRow, profile);
    for (const item of cart.items) {
      this.assertDishAllowedForProfile(
        {
          id: item.dish_id,
          name: item.name,
          vegType: item.veg_type,
          jainFriendly: item.jain_friendly,
          allergens: item.allergens,
        },
        profile,
      );
    }

    const cityCoords = CITY_DEFAULT_COORDS[(profile.defaultCity as City) || 'Bengaluru'];
    const profileLat = profile.defaultLat ?? cityCoords.lat;
    const profileLng = profile.defaultLng ?? cityCoords.lng;
    const profileAddress = profile.defaultAddress;

    if (
      input.delivery_address !== undefined &&
      input.delivery_address.trim().toLowerCase() !== profileAddress.trim().toLowerCase()
    ) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        'delivery_address cannot override the user profile address',
        { expected_address: profileAddress },
      );
    }
    if (
      (input.delivery_lat !== undefined && Math.abs(input.delivery_lat - profileLat) > 1e-4) ||
      (input.delivery_lng !== undefined && Math.abs(input.delivery_lng - profileLng) > 1e-4)
    ) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        'delivery coordinates cannot override the user profile location',
      );
    }

    const deliveryLat = profileLat;
    const deliveryLng = profileLng;
    const deliveryAddress = profileAddress;

    const maxPrepMinutes = Math.max(...cart.items.map((i) => i.prep_minutes));
    const eta = computeDeliveryEtaMinutes({
      maxPrepMinutes,
      restaurantLat: restRow.lat,
      restaurantLng: restRow.lng,
      deliveryLat,
      deliveryLng,
    });

    const requiresReconfirmation = cart.total_inr > HIGH_VALUE_THRESHOLD_INR;
    const expiresAt = new Date(Date.now() + CONFIRMATION_TTL_MS);

    const [confirmation] = await this.db
      .insert(orderConfirmations)
      .values({
        userId,
        restaurantId: restRow.id,
        cartHash: cart.cart_hash,
        subtotal: cart.subtotal_inr,
        deliveryFee: cart.delivery_fee_inr,
        taxes: cart.taxes_inr,
        total: cart.total_inr,
        etaMinutes: eta.eta_minutes,
        deliveryAddress,
        deliveryLat,
        deliveryLng,
        requiresHighValueReconfirm: requiresReconfirmation,
        expiresAt,
      })
      .returning();

    return {
      confirmation_id: confirmation.id,
      cart_hash: confirmation.cartHash,
      restaurant_id: restRow.id,
      restaurant_name: restRow.name,
      items: cart.items,
      subtotal_inr: confirmation.subtotal,
      delivery_fee_inr: confirmation.deliveryFee,
      taxes_inr: confirmation.taxes,
      total_inr: confirmation.total,
      eta_minutes: confirmation.etaMinutes,
      delivery_address: confirmation.deliveryAddress,
      requires_reconfirmation: confirmation.requiresHighValueReconfirm,
      high_value_threshold_inr: HIGH_VALUE_THRESHOLD_INR,
      expires_at: confirmation.expiresAt.toISOString(),
    };
  }

  async placeOrder(userId: string, input: PlaceOrderInput): Promise<Order> {
    return this.db.transaction(async (tx) => {
      // Cart lock first, as in every cart write; the confirmation row is written after it.
      const cart = await this.ensureCart(tx, userId, true);

      const [confirmation] = await tx
        .select()
        .from(orderConfirmations)
        .where(
          and(
            eq(orderConfirmations.id, input.confirmation_id),
            eq(orderConfirmations.userId, userId),
          ),
        )
        .limit(1);

      if (!confirmation) {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_NOT_FOUND,
          `Confirmation ${input.confirmation_id} not found`,
        );
      }

      if (confirmation.usedAt !== null) {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_ALREADY_USED,
          'This confirmation_id has already been used',
        );
      }

      if (confirmation.expiresAt.getTime() <= Date.now()) {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_EXPIRED,
          'This confirmation_id has expired; please preview the order again',
        );
      }

      const cartView = await this.buildCartView(tx, cart);

      if (!cartView.restaurant_id || cartView.items.length === 0) {
        throw new AppError(ERROR_CODES.CART_EMPTY, 'Cannot place order with an empty cart');
      }

      if (cartView.cart_hash !== confirmation.cartHash) {
        throw new AppError(
          ERROR_CODES.CART_MODIFIED,
          'Cart has changed since preview; please call preview_order again',
          { expected_hash: confirmation.cartHash, actual_hash: cartView.cart_hash },
        );
      }

      const [restRow] = await tx
        .select()
        .from(restaurants)
        .where(eq(restaurants.id, confirmation.restaurantId))
        .limit(1);

      if (!restRow) {
        throw new AppError(
          ERROR_CODES.NOT_FOUND,
          `Restaurant ${confirmation.restaurantId} not found`,
        );
      }
      if (!restRow.isOpen) {
        throw new AppError(
          ERROR_CODES.RESTAURANT_CLOSED,
          `Restaurant ${restRow.name} (${restRow.id}) is currently closed`,
          { restaurant_id: restRow.id },
        );
      }

      const profile = await this.getUserProfileOrThrow(tx, userId);
      this.assertRestaurantInDeliveryArea(restRow, profile);
      for (const item of cartView.items) {
        this.assertDishAllowedForProfile(
          {
            id: item.dish_id,
            name: item.name,
            vegType: item.veg_type,
            jainFriendly: item.jain_friendly,
            allergens: item.allergens,
          },
          profile,
        );
      }

      if (confirmation.requiresHighValueReconfirm && input.confirm_high_value !== true) {
        throw new AppError(
          ERROR_CODES.HIGH_VALUE_RECONFIRM_REQUIRED,
          `Order total ₹${confirmation.total} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}. Explicit confirm_high_value=true is required.`,
          {
            total_inr: confirmation.total,
            threshold_inr: HIGH_VALUE_THRESHOLD_INR,
            confirmation_id: confirmation.id,
          },
        );
      }

      const consumed = await tx
        .update(orderConfirmations)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(orderConfirmations.id, confirmation.id),
            drizzleSql`${orderConfirmations.usedAt} IS NULL`,
          ),
        )
        .returning({ id: orderConfirmations.id });

      if (consumed.length === 0) {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_ALREADY_USED,
          'This confirmation_id has already been used',
        );
      }

      const [orderRow] = await tx
        .insert(orders)
        .values({
          userId,
          restaurantId: restRow.id,
          confirmationId: confirmation.id,
          status: 'PLACED',
          itemsSnapshot: cartView.items,
          subtotal: confirmation.subtotal,
          deliveryFee: confirmation.deliveryFee,
          taxes: confirmation.taxes,
          total: confirmation.total,
          etaMinutes: confirmation.etaMinutes,
          deliveryAddress: confirmation.deliveryAddress,
          deliveryLat: confirmation.deliveryLat,
          deliveryLng: confirmation.deliveryLng,
        })
        .returning();

      const [eventRow] = await tx
        .insert(orderEvents)
        .values({
          orderId: orderRow.id,
          status: 'PLACED',
          message: `Order placed with ${restRow.name}`,
        })
        .returning();

      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      await tx
        .update(carts)
        .set({ restaurantId: null, updatedAt: new Date() })
        .where(eq(carts.id, cart.id));

      return {
        id: orderRow.id,
        user_id: orderRow.userId,
        restaurant_id: orderRow.restaurantId,
        restaurant_name: restRow.name,
        confirmation_id: orderRow.confirmationId,
        status: orderRow.status,
        items: orderRow.itemsSnapshot,
        subtotal_inr: orderRow.subtotal,
        delivery_fee_inr: orderRow.deliveryFee,
        taxes_inr: orderRow.taxes,
        total_inr: orderRow.total,
        eta_minutes: orderRow.etaMinutes,
        minutes_remaining: orderRow.etaMinutes,
        delivery_address: orderRow.deliveryAddress,
        events: [
          {
            id: eventRow.id,
            status: eventRow.status,
            message: eventRow.message,
            created_at: eventRow.createdAt.toISOString(),
          },
        ],
        created_at: orderRow.createdAt.toISOString(),
        updated_at: orderRow.updatedAt.toISOString(),
      };
    });
  }

  private getLifecycleMilestones(etaMinutes: number): Array<{ status: OrderStatus; offsetMs: number; message: string }> {
    const totalMs = Math.max(120_000, etaMinutes * 60_000);
    return [
      { status: 'ACCEPTED', offsetMs: 15_000, message: 'Restaurant accepted your order' },
      { status: 'PREPARING', offsetMs: 40_000, message: 'Kitchen is preparing your dishes' },
      {
        status: 'OUT_FOR_DELIVERY',
        offsetMs: Math.max(90_000, Math.round(totalMs * 0.65)),
        message: 'Delivery partner picked up your order',
      },
      { status: 'DELIVERED', offsetMs: totalMs, message: 'Order delivered' },
    ];
  }

  /** Brings one order up to date. Takes the row lock, so parallel callers write each event once. */
  private async syncOrder(
    orderRow: typeof orders.$inferSelect,
  ): Promise<typeof orders.$inferSelect> {
    if (orderRow.status === 'CANCELLED' || orderRow.status === 'DELIVERED') {
      return orderRow;
    }
    const elapsedMs = Date.now() - orderRow.createdAt.getTime();
    const due = this.getLifecycleMilestones(orderRow.etaMinutes).filter(
      (m) => elapsedMs >= m.offsetMs,
    );
    if (due.length === 0 || due[due.length - 1].status === orderRow.status) {
      return orderRow;
    }

    return this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, orderRow.id))
        .limit(1)
        .for('update');
      return locked ? this.syncOrderLifecycle(tx, locked) : orderRow;
    });
  }

  /** The caller must hold the lock on the order row (`FOR UPDATE`) in `executor`'s transaction. */
  private async syncOrderLifecycle(
    executor: Parameters<Parameters<Database['transaction']>[0]>[0],
    orderRow: typeof orders.$inferSelect,
  ): Promise<typeof orders.$inferSelect> {
    if (orderRow.status === 'CANCELLED' || orderRow.status === 'DELIVERED') {
      return orderRow;
    }

    const elapsedMs = Date.now() - orderRow.createdAt.getTime();
    const milestones = this.getLifecycleMilestones(orderRow.etaMinutes);
    const due = milestones.filter((m) => elapsedMs >= m.offsetMs);
    if (due.length === 0) {
      return orderRow;
    }

    const existingEvents = await executor
      .select({ status: orderEvents.status })
      .from(orderEvents)
      .where(eq(orderEvents.orderId, orderRow.id));
    const existingSet = new Set(existingEvents.map((e) => e.status));

    let latestStatus: OrderStatus = orderRow.status;
    let latestTime = orderRow.updatedAt;
    for (const m of due) {
      if (!existingSet.has(m.status)) {
        const ts = new Date(orderRow.createdAt.getTime() + m.offsetMs);
        await executor.insert(orderEvents).values({
          orderId: orderRow.id,
          status: m.status,
          message: m.message,
          createdAt: ts,
        });
        latestStatus = m.status;
        latestTime = ts;
      } else {
        latestStatus = m.status;
      }
    }

    if (latestStatus !== orderRow.status) {
      const [updated] = await executor
        .update(orders)
        .set({ status: latestStatus, updatedAt: latestTime })
        .where(
          and(
            eq(orders.id, orderRow.id),
            drizzleSql`${orders.status} NOT IN ('CANCELLED', 'DELIVERED')`,
          ),
        )
        .returning();
      return updated ?? orderRow;
    }

    return orderRow;
  }

  async syncAllActiveOrders(): Promise<void> {
    const active = await this.db
      .select()
      .from(orders)
      .where(inArray(orders.status, ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY']));
    for (const row of active) {
      try {
        await this.syncOrder(row);
      } catch (err) {
        // One order that fails must not hold up the others; the next sweep tries it again.
        console.error(`Order lifecycle sync failed for order ${row.id}:`, err);
      }
    }
  }

  async listOrders(userId: string): Promise<Order[]> {
    const orderRows = await this.db
      .select()
      .from(orders)
      .where(eq(orders.userId, userId))
      .orderBy(desc(orders.createdAt));

    const synced = await Promise.all(orderRows.map((o) => this.syncOrder(o)));
    return Promise.all(synced.map((o) => this.hydrateOrder(o)));
  }

  async getOrderStatus(userId: string, orderId: string): Promise<Order> {
    const [orderRow] = await this.db
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!orderRow) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Order ${orderId} not found`);
    }
    if (orderRow.userId !== userId) {
      throw new AppError(ERROR_CODES.FORBIDDEN, 'You do not have access to this order');
    }

    const synced = await this.syncOrder(orderRow);
    return this.hydrateOrder(synced);
  }

  async cancelOrder(userId: string, orderId: string, reason?: string): Promise<Order> {
    const updatedRow = await this.db.transaction(async (tx) => {
      // Row lock: a parallel cancel or lifecycle sync waits here and then sees this one's result.
      const [orderRow] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, orderId))
        .limit(1)
        .for('update');

      if (!orderRow) {
        throw new AppError(ERROR_CODES.NOT_FOUND, `Order ${orderId} not found`);
      }
      if (orderRow.userId !== userId) {
        throw new AppError(ERROR_CODES.FORBIDDEN, 'You do not have access to this order');
      }

      const synced = await this.syncOrderLifecycle(tx, orderRow);
      if (synced.status === 'CANCELLED') {
        throw new AppError(ERROR_CODES.ORDER_CANNOT_CANCEL, 'Order is already cancelled');
      }
      if (synced.status === 'OUT_FOR_DELIVERY' || synced.status === 'DELIVERED') {
        throw new AppError(
          ERROR_CODES.ORDER_CANNOT_CANCEL,
          `Cannot cancel order after pickup (current status: ${synced.status})`,
          { status: synced.status },
        );
      }

      const now = new Date();
      const [cancelled] = await tx
        .update(orders)
        .set({ status: 'CANCELLED', updatedAt: now })
        .where(eq(orders.id, synced.id))
        .returning();

      await tx.insert(orderEvents).values({
        orderId: synced.id,
        status: 'CANCELLED',
        message: reason ? `Order cancelled: ${reason}` : 'Order cancelled by user',
        createdAt: now,
      });

      return cancelled;
    });

    return this.hydrateOrder(updatedRow);
  }

  private async hydrateOrder(orderRow: typeof orders.$inferSelect): Promise<Order> {
    const [restRow, eventRows] = await Promise.all([
      this.db
        .select({ name: restaurants.name })
        .from(restaurants)
        .where(eq(restaurants.id, orderRow.restaurantId))
        .limit(1),
      this.db
        .select()
        .from(orderEvents)
        .where(eq(orderEvents.orderId, orderRow.id))
        .orderBy(asc(orderEvents.createdAt)),
    ]);

    const minutesRemaining =
      orderRow.status === 'DELIVERED' || orderRow.status === 'CANCELLED'
        ? 0
        : Math.max(
            0,
            Math.ceil(
              (orderRow.createdAt.getTime() + orderRow.etaMinutes * 60_000 - Date.now()) / 60_000,
            ),
          );

    return {
      id: orderRow.id,
      user_id: orderRow.userId,
      restaurant_id: orderRow.restaurantId,
      restaurant_name: restRow[0]?.name ?? orderRow.restaurantId,
      confirmation_id: orderRow.confirmationId,
      status: orderRow.status,
      items: orderRow.itemsSnapshot,
      subtotal_inr: orderRow.subtotal,
      delivery_fee_inr: orderRow.deliveryFee,
      taxes_inr: orderRow.taxes,
      total_inr: orderRow.total,
      eta_minutes: orderRow.etaMinutes,
      minutes_remaining: minutesRemaining,
      delivery_address: orderRow.deliveryAddress,
      events: eventRows.map((e) => ({
        id: e.id,
        status: e.status,
        message: e.message,
        created_at: e.createdAt.toISOString(),
      })),
      created_at: orderRow.createdAt.toISOString(),
      updated_at: orderRow.updatedAt.toISOString(),
    };
  }

  /**
   * With `lock`, the cart row is locked (`FOR UPDATE`) until the transaction ends. Every
   * transaction that writes the cart or its items takes this lock first, so the writes of
   * one user run one after the other and cannot deadlock.
   */
  private async ensureCart(
    executor: Database | Parameters<Parameters<Database['transaction']>[0]>[0],
    userId: string,
    lock = false,
  ): Promise<typeof carts.$inferSelect> {
    const find = () => {
      const query = executor.select().from(carts).where(eq(carts.userId, userId)).limit(1);
      return lock ? query.for('update') : query;
    };
    const [existing] = await find();
    if (existing) return existing;

    // A parallel request may create the cart first: let that insert win and read its row.
    await executor.insert(carts).values({ userId }).onConflictDoNothing({ target: carts.userId });
    const [created] = await find();
    return created;
  }

  private async buildCartView(
    executor: Database | Parameters<Parameters<Database['transaction']>[0]>[0],
    cart: typeof carts.$inferSelect,
  ): Promise<CartView> {
    const rows = await executor
      .select({
        item: cartItems,
        dish: dishes,
      })
      .from(cartItems)
      .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
      .where(eq(cartItems.cartId, cart.id))
      .orderBy(asc(cartItems.createdAt));

    let restaurantName: string | null = null;
    let restaurantIsOpen: boolean | null = null;
    if (cart.restaurantId) {
      const [rest] = await executor
        .select({ name: restaurants.name, isOpen: restaurants.isOpen })
        .from(restaurants)
        .where(eq(restaurants.id, cart.restaurantId))
        .limit(1);
      if (rest) {
        restaurantName = rest.name;
        restaurantIsOpen = rest.isOpen;
      }
    }

    const items: CartItemView[] = rows.map(({ item, dish }) => ({
      dish_id: dish.id,
      name: dish.name,
      veg_type: dish.vegType,
      jain_friendly: dish.jainFriendly,
      allergens: dish.allergens,
      unit_price: dish.price,
      quantity: item.quantity,
      line_total: dish.price * item.quantity,
      prep_minutes: dish.prepMinutes,
      notes: item.notes,
    }));

    const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
    const pricing = computePricing(subtotal);
    const itemCount = items.reduce((sum, i) => sum + i.quantity, 0);
    const cartHash = computeCartHash(cart.restaurantId, items);

    return {
      cart_id: cart.id,
      user_id: cart.userId,
      restaurant_id: cart.restaurantId,
      restaurant_name: restaurantName,
      restaurant_is_open: restaurantIsOpen,
      items,
      ...pricing,
      item_count: itemCount,
      cart_hash: cartHash,
    };
  }

  private async getUserProfileOrThrow(
    executor: Database | Parameters<Parameters<Database['transaction']>[0]>[0],
    userId: string,
  ): Promise<typeof userProfiles.$inferSelect> {
    const [profile] = await executor
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.userId, userId))
      .limit(1);
    if (!profile) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 'User profile not found');
    }
    return profile;
  }

  private assertRestaurantInDeliveryArea(
    restaurant: typeof restaurants.$inferSelect,
    profile: typeof userProfiles.$inferSelect,
  ): void {
    const deliveryCity = profile.defaultCity || 'Bengaluru';
    if (restaurant.city !== deliveryCity) {
      throw new AppError(
        ERROR_CODES.OUT_OF_DELIVERY_AREA,
        `Restaurant ${restaurant.name} (${restaurant.id}) is in ${restaurant.city} and does not deliver to your city, ${deliveryCity}`,
        {
          restaurant_id: restaurant.id,
          restaurant_city: restaurant.city,
          delivery_city: deliveryCity,
        },
      );
    }
  }

  private assertDishAllowedForProfile(
    dish: {
      id: string;
      name: string;
      vegType: 'veg' | 'egg' | 'nonveg';
      jainFriendly: boolean;
      allergens: ('dairy' | 'egg' | 'gluten' | 'peanut' | 'shellfish' | 'soy' | 'tree_nut')[];
    },
    profile: typeof userProfiles.$inferSelect,
  ): void {
    const matchedAllergens = findMatchingAllergens(dish.allergens, profile.allergens);
    if (matchedAllergens.length > 0) {
      throw new AppError(
        ERROR_CODES.ALLERGEN_CONFLICT,
        `Dish "${dish.name}" (${dish.id}) contains restricted allergen(s): ${matchedAllergens.join(', ')}`,
        {
          dish_id: dish.id,
          matched_allergens: matchedAllergens,
        },
      );
    }

    if (
      !isDishAllowedForDiet(
        { veg_type: dish.vegType, jain_friendly: dish.jainFriendly },
        profile.diet,
      )
    ) {
      throw new AppError(
        ERROR_CODES.DIET_VIOLATION,
        `Dish "${dish.name}" (${dish.id}) violates your "${profile.diet}" dietary preference`,
        {
          dish_id: dish.id,
          user_diet: profile.diet,
          dish_veg_type: dish.vegType,
          jain_friendly: dish.jainFriendly,
        },
      );
    }
  }
}

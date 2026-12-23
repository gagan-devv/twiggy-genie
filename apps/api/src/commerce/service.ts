import { and, asc, desc, eq, gte, ilike, lte, or, sql as drizzleSql } from 'drizzle-orm';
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

function mapRestaurant(row: typeof restaurants.$inferSelect): Restaurant {
  return {
    id: row.id,
    name: row.name,
    city: row.city as City,
    cuisine: row.cuisine,
    description: row.description,
    lat: row.lat,
    lng: row.lng,
    rating: row.rating,
    open_hours: row.openHours,
    is_open: row.isOpen,
    price_band: row.priceBand,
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

    const [rows, countRows] = await Promise.all([
      this.db
        .select()
        .from(restaurants)
        .where(whereClause)
        .orderBy(desc(restaurants.rating), asc(restaurants.id))
        .limit(limit)
        .offset(offset),
      this.db
        .select({ count: drizzleSql<number>`count(*)::int` })
        .from(restaurants)
        .where(whereClause),
    ]);

    return {
      restaurants: rows.map(mapRestaurant),
      total: countRows[0]?.count ?? 0,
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
    this.assertDishAllowedForProfile(dishRow, profile);

    await this.db.transaction(async (tx) => {
      const cart = await this.ensureCart(tx, userId);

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
        await tx
          .update(cartItems)
          .set({
            quantity: existingItem.quantity + input.quantity,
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
      const cart = await this.ensureCart(tx, userId);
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
      const cart = await this.ensureCart(tx, userId);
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
    const deliveryLat = input.delivery_lat ?? profile.defaultLat ?? cityCoords.lat;
    const deliveryLng = input.delivery_lng ?? profile.defaultLng ?? cityCoords.lng;
    const deliveryAddress = input.delivery_address ?? profile.defaultAddress;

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

      const cart = await this.ensureCart(tx, userId);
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
          status: 'confirmed',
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
          status: 'confirmed',
          message: `Order confirmed with ${restRow.name}`,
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

  async listOrders(userId: string): Promise<Order[]> {
    const orderRows = await this.db
      .select()
      .from(orders)
      .where(eq(orders.userId, userId))
      .orderBy(desc(orders.createdAt));

    return Promise.all(orderRows.map((o) => this.hydrateOrder(o)));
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

    return this.hydrateOrder(orderRow);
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

  private async ensureCart(
    executor: Database | Parameters<Parameters<Database['transaction']>[0]>[0],
    userId: string,
  ): Promise<typeof carts.$inferSelect> {
    const [existing] = await executor
      .select()
      .from(carts)
      .where(eq(carts.userId, userId))
      .limit(1);
    if (existing) return existing;

    const [created] = await executor.insert(carts).values({ userId }).returning();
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

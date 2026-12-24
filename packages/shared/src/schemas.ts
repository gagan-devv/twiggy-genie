import { z } from 'zod';

export const CitySchema = z.enum([
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune',
]);
export type City = z.infer<typeof CitySchema>;

export const VegTypeSchema = z.enum(['veg', 'egg', 'nonveg']);
export type VegType = z.infer<typeof VegTypeSchema>;

export const DietSchema = z.enum(['veg', 'egg', 'nonveg', 'jain']);
export type Diet = z.infer<typeof DietSchema>;

export const DietInputSchema = z.enum(['veg', 'egg', 'eggetarian', 'nonveg', 'jain']);
export type DietInput = z.infer<typeof DietInputSchema>;

export function normalizeDiet(diet: DietInput): Diet {
  return diet === 'eggetarian' ? 'egg' : diet;
}

export const AllergenSchema = z.enum([
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
]);
export type Allergen = z.infer<typeof AllergenSchema>;

export const OrderStatusSchema = z.enum([
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
]);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

export const UserRoleSchema = z.enum(['user', 'evaluator']);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const JwtPayloadSchema = z.object({
  sub: z.string().min(1),
  email: z.string().email(),
  role: UserRoleSchema,
});
export type JwtPayload = z.infer<typeof JwtPayloadSchema>;

export const RestaurantSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: CitySchema,
  cuisine: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
  eta_minutes: z.number().int().positive().optional(),
});
export type Restaurant = z.infer<typeof RestaurantSchema>;

export const DishSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(AllergenSchema),
  price: z.number().int().nonnegative(),
  prep_minutes: z.number().int().positive(),
  rating: z.number(),
});
export type Dish = z.infer<typeof DishSchema>;

export const UserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  name: z.string(),
  role: UserRoleSchema,
  created_at: z.string(),
});
export type User = z.infer<typeof UserSchema>;

export const UserProfileSchema = z.object({
  user_id: z.string().uuid(),
  email: z.string().email(),
  name: z.string(),
  diet: DietSchema,
  allergens: z.array(AllergenSchema),
  default_city: CitySchema,
  default_address: z.string(),
  default_lat: z.number().nullable(),
  default_lng: z.number().nullable(),
  budget_cap: z.number().int().positive().nullable(),
});
export type UserProfile = z.infer<typeof UserProfileSchema>;

export const UpdateProfileInputSchema = z.object({
  diet: DietInputSchema.optional(),
  allergens: z.array(AllergenSchema).optional(),
  default_city: CitySchema.optional(),
  default_address: z.string().min(1).max(300).optional(),
  default_lat: z.number().min(-90).max(90).nullable().optional(),
  default_lng: z.number().min(-180).max(180).nullable().optional(),
  budget_cap: z.number().int().positive().nullable().optional(),
});
export type UpdateProfileInput = z.infer<typeof UpdateProfileInputSchema>;

export const CartItemViewSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  allergens: z.array(AllergenSchema),
  unit_price: z.number().int().nonnegative(),
  quantity: z.number().int().positive(),
  line_total: z.number().int().nonnegative(),
  prep_minutes: z.number().int().positive(),
  notes: z.string().nullable(),
});
export type CartItemView = z.infer<typeof CartItemViewSchema>;

export const CartViewSchema = z.object({
  cart_id: z.string().uuid(),
  user_id: z.string().uuid(),
  restaurant_id: z.string().nullable(),
  restaurant_name: z.string().nullable(),
  restaurant_is_open: z.boolean().nullable(),
  items: z.array(CartItemViewSchema),
  subtotal_inr: z.number().int().nonnegative(),
  delivery_fee_inr: z.number().int().nonnegative(),
  taxes_inr: z.number().int().nonnegative(),
  total_inr: z.number().int().nonnegative(),
  item_count: z.number().int().nonnegative(),
  cart_hash: z.string(),
});
export type CartView = z.infer<typeof CartViewSchema>;

export const OrderPreviewSchema = z.object({
  confirmation_id: z.string().uuid(),
  cart_hash: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  items: z.array(CartItemViewSchema),
  subtotal_inr: z.number().int().nonnegative(),
  delivery_fee_inr: z.number().int().nonnegative(),
  taxes_inr: z.number().int().nonnegative(),
  total_inr: z.number().int().nonnegative(),
  eta_minutes: z.number().int().positive(),
  minutes_remaining: z.number().int().nonnegative().optional(),
  delivery_address: z.string(),
  requires_reconfirmation: z.boolean(),
  high_value_threshold_inr: z.number().int().positive(),
  expires_at: z.string(),
});
export type OrderPreview = z.infer<typeof OrderPreviewSchema>;

export const OrderEventSchema = z.object({
  id: z.string().uuid(),
  status: OrderStatusSchema,
  message: z.string(),
  created_at: z.string(),
});
export type OrderEvent = z.infer<typeof OrderEventSchema>;

export const OrderSchema = z.object({
  id: z.string().uuid(),
  user_id: z.string().uuid(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  confirmation_id: z.string().uuid(),
  status: OrderStatusSchema,
  items: z.array(CartItemViewSchema),
  subtotal_inr: z.number().int().nonnegative(),
  delivery_fee_inr: z.number().int().nonnegative(),
  taxes_inr: z.number().int().nonnegative(),
  total_inr: z.number().int().nonnegative(),
  eta_minutes: z.number().int().positive(),
  minutes_remaining: z.number().int().nonnegative().optional(),
  delivery_address: z.string(),
  events: z.array(OrderEventSchema),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Order = z.infer<typeof OrderSchema>;

// Input Schemas for Auth & Commerce
export const RegisterInputSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6).max(128),
  name: z.string().min(1).max(100),
  diet: DietInputSchema.optional(),
  allergens: z.array(AllergenSchema).optional(),
  default_city: CitySchema.optional(),
  default_address: z.string().min(1).max(300).optional(),
  budget_cap: z.number().int().positive().nullable().optional(),
});
export type RegisterInput = z.infer<typeof RegisterInputSchema>;

export const LoginInputSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});
export type LoginInput = z.infer<typeof LoginInputSchema>;

export const AuthResponseSchema = z.object({
  token: z.string(),
  user: UserSchema,
  profile: UserProfileSchema,
});
export type AuthResponse = z.infer<typeof AuthResponseSchema>;

export const EvalTokenInputSchema = z.object({
  diet: DietInputSchema,
  allergens: z.array(AllergenSchema).optional().default([]),
  city: CitySchema,
  budget: z.number().int().positive().optional().default(500),
});
export type EvalTokenInput = z.infer<typeof EvalTokenInputSchema>;

export const EvalTokenResponseSchema = z.object({
  token: z.string(),
});
export type EvalTokenResponse = z.infer<typeof EvalTokenResponseSchema>;

export const SearchRestaurantsInputSchema = z.object({
  city: CitySchema.optional(),
  cuisine: z.string().min(1).optional(),
  query: z.string().min(1).optional(),
  is_open: z.boolean().optional(),
  veg_only: z.boolean().optional(),
  max_price: z.number().int().positive().optional(),
  max_eta_minutes: z.number().int().positive().optional(),
  max_price_band: z.number().int().min(1).max(4).optional(),
  min_rating: z.number().min(0).max(5).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).optional(),
});
export type SearchRestaurantsInput = z.infer<typeof SearchRestaurantsInputSchema>;

export const GetMenuInputSchema = z.object({
  restaurant_id: z.string().min(1),
  diet: DietInputSchema.optional(),
  exclude_allergens: z.array(AllergenSchema).optional(),
  max_spice: z.number().int().min(0).max(5).optional(),
  max_price: z.number().int().positive().optional(),
  max_prep_minutes: z.number().int().positive().optional(),
  query: z.string().min(1).optional(),
});
export type GetMenuInput = z.infer<typeof GetMenuInputSchema>;

export const AddToCartInputSchema = z.object({
  dish_id: z.string().min(1),
  quantity: z.number().int().min(1).max(50),
  notes: z.string().max(250).optional(),
  replace_cart: z.boolean().optional(),
  set_quantity: z.boolean().optional(),
});
export type AddToCartInput = z.infer<typeof AddToCartInputSchema>;

export const UpdateCartInputSchema = z.object({
  dish_id: z.string().min(1),
  quantity: z.number().int().min(0).max(50),
});
export type UpdateCartInput = z.infer<typeof UpdateCartInputSchema>;

export const PreviewOrderInputSchema = z.object({
  delivery_lat: z.number().min(-90).max(90).optional(),
  delivery_lng: z.number().min(-180).max(180).optional(),
  delivery_address: z.string().min(1).max(300).optional(),
});
export type PreviewOrderInput = z.infer<typeof PreviewOrderInputSchema>;

export const PlaceOrderInputSchema = z.object({
  confirmation_id: z.string().uuid(),
  confirm_high_value: z.boolean().optional(),
});
export type PlaceOrderInput = z.infer<typeof PlaceOrderInputSchema>;

export const TrackOrderInputSchema = z.object({
  order_id: z.string().uuid(),
});
export type TrackOrderInput = z.infer<typeof TrackOrderInputSchema>;

export const GetOrderStatusInputSchema = TrackOrderInputSchema;
export type GetOrderStatusInput = TrackOrderInput;

export const CancelOrderInputSchema = z.object({
  order_id: z.string().uuid(),
  reason: z.string().max(250).optional(),
});
export type CancelOrderInput = z.infer<typeof CancelOrderInputSchema>;

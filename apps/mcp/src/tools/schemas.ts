import { z } from 'zod';
import {
  AddToCartInputSchema,
  CartViewSchema,
  DishSchema,
  GetMenuInputSchema,
  GetOrderStatusInputSchema,
  OrderPreviewSchema,
  OrderSchema,
  PlaceOrderInputSchema,
  PreviewOrderInputSchema,
  RestaurantSchema,
  SearchRestaurantsInputSchema,
  UpdateCartInputSchema,
} from '@twiggy/shared';

export const SearchRestaurantsOutputSchema = z.object({
  restaurants: z.array(RestaurantSchema),
  total: z.number().int().nonnegative(),
});

export const GetMenuOutputSchema = z.object({
  restaurant: RestaurantSchema,
  dishes: z.array(DishSchema),
});

export const GetCartInputSchema = z.object({});

export {
  SearchRestaurantsInputSchema,
  GetMenuInputSchema,
  CartViewSchema,
  AddToCartInputSchema,
  UpdateCartInputSchema,
  PreviewOrderInputSchema,
  OrderPreviewSchema,
  PlaceOrderInputSchema,
  OrderSchema,
  GetOrderStatusInputSchema,
};

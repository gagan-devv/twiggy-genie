import { z } from 'zod';
import {
  AddToCartInputSchema,
  CancelOrderInputSchema,
  CartViewSchema,
  DishSchema,
  GetMenuInputSchema,
  OrderPreviewSchema,
  OrderSchema,
  PlaceOrderInputSchema,
  PreviewOrderInputSchema,
  RestaurantSchema,
  SearchRestaurantsInputSchema,
  TrackOrderInputSchema,
} from '@twiggy/shared';

export const SearchRestaurantsOutputSchema = z.object({
  restaurants: z.array(RestaurantSchema),
  total: z.number().int().nonnegative(),
});

export const GetMenuOutputSchema = z.object({
  restaurant: RestaurantSchema,
  dishes: z.array(DishSchema),
});

export const ViewCartInputSchema = z.object({});

export {
  SearchRestaurantsInputSchema,
  GetMenuInputSchema,
  CartViewSchema,
  AddToCartInputSchema,
  PreviewOrderInputSchema,
  OrderPreviewSchema,
  PlaceOrderInputSchema,
  OrderSchema,
  TrackOrderInputSchema,
  CancelOrderInputSchema,
};

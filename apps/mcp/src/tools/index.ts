import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CommerceClient } from '../client/commerceClient.js';
import { toMcpToolError, toMcpToolSuccess } from '../errors.js';
import {
  AddToCartInputSchema,
  CancelOrderInputSchema,
  CartViewSchema,
  GetMenuInputSchema,
  GetMenuOutputSchema,
  OrderPreviewSchema,
  OrderSchema,
  PlaceOrderInputSchema,
  PreviewOrderInputSchema,
  SearchRestaurantsInputSchema,
  SearchRestaurantsOutputSchema,
  TrackOrderInputSchema,
  ViewCartInputSchema,
} from './schemas.js';

export function registerTwiggyTools(
  server: McpServer,
  commerce: CommerceClient,
  getToken: () => string,
): void {
  server.registerTool(
    'search_restaurants',
    {
      title: 'Search Restaurants',
      description:
        'Search Twiggy restaurants by city, cuisine, query, open status, veg_only, max_price, max_eta_minutes, price band, or minimum rating.',
      inputSchema: SearchRestaurantsInputSchema,
      outputSchema: SearchRestaurantsOutputSchema,
    },
    async (args) => {
      try {
        const res = await commerce.searchRestaurants(getToken(), args);
        return toMcpToolSuccess(res);
      } catch (err) {
        return toMcpToolError(err);
      }
    },
  );

  server.registerTool(
    'get_menu',
    {
      title: 'Get Restaurant Menu',
      description:
        'Get a restaurant and its dishes, optionally filtered by diet, excluded allergens, spice level, price, prep time, or search query.',
      inputSchema: GetMenuInputSchema,
      outputSchema: GetMenuOutputSchema,
    },
    async (args) => {
      try {
        const res = await commerce.getMenu(getToken(), args);
        return toMcpToolSuccess(res);
      } catch (err) {
        return toMcpToolError(err);
      }
    },
  );

  server.registerTool(
    'view_cart',
    {
      title: 'View Cart',
      description: 'View the authenticated user current cart, totals, and cart_hash.',
      inputSchema: ViewCartInputSchema,
      outputSchema: CartViewSchema,
    },
    async () => {
      try {
        const res = await commerce.getCart(getToken());
        return toMcpToolSuccess(res);
      } catch (err) {
        return toMcpToolError(err);
      }
    },
  );

  server.registerTool(
    'add_to_cart',
    {
      title: 'Add Dish to Cart',
      description:
        'Add a dish to the authenticated user cart (set set_quantity=true to set exact quantity). Enforces open restaurant, user diet, allergen guardrails, and single-restaurant cart rules.',
      inputSchema: AddToCartInputSchema,
      outputSchema: CartViewSchema,
    },
    async (args) => {
      try {
        const res = await commerce.addToCart(getToken(), args);
        return toMcpToolSuccess(res);
      } catch (err) {
        return toMcpToolError(err);
      }
    },
  );

  server.registerTool(
    'preview_order',
    {
      title: 'Preview Order',
      description:
        'Validate cart and guardrails, compute delivery ETA, and issue a single-use cart-hash-bound confirmation_id. Check requires_reconfirmation when total_inr > 2000.',
      inputSchema: PreviewOrderInputSchema,
      outputSchema: OrderPreviewSchema,
    },
    async (args) => {
      try {
        const res = await commerce.previewOrder(getToken(), args);
        return toMcpToolSuccess(res);
      } catch (err) {
        return toMcpToolError(err);
      }
    },
  );

  server.registerTool(
    'place_order',
    {
      title: 'Place Order',
      description:
        'Place an order using a valid single-use confirmation_id from preview_order. Requires confirm_high_value: true when total_inr > 2000.',
      inputSchema: PlaceOrderInputSchema,
      outputSchema: OrderSchema,
    },
    async (args) => {
      try {
        const res = await commerce.placeOrder(getToken(), args);
        return toMcpToolSuccess(res);
      } catch (err) {
        return toMcpToolError(err);
      }
    },
  );

  server.registerTool(
    'track_order',
    {
      title: 'Track Order',
      description:
        'Track the live status, timeline events, and minutes remaining of an order belonging to the authenticated user.',
      inputSchema: TrackOrderInputSchema,
      outputSchema: OrderSchema,
    },
    async (args) => {
      try {
        const res = await commerce.getOrderStatus(getToken(), args);
        return toMcpToolSuccess(res);
      } catch (err) {
        return toMcpToolError(err);
      }
    },
  );

  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel Order',
      description:
        'Cancel an order before it is out for delivery (OUT_FOR_DELIVERY or DELIVERED cannot be cancelled).',
      inputSchema: CancelOrderInputSchema,
      outputSchema: OrderSchema,
    },
    async (args) => {
      try {
        const res = await commerce.cancelOrder(getToken(), args);
        return toMcpToolSuccess(res);
      } catch (err) {
        return toMcpToolError(err);
      }
    },
  );
}

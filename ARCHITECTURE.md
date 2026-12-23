# Twiggy Genie — Architecture

## 1. System Topology

```
Browser (apps/web) ──▶ Caddy (TLS: <vm-ip>.sslip.io)
                         ├── /api/* (stripped) & /auth/* ──▶ apps/api (:3001) ──▶ Neon Postgres
                         ├── /mcp*                       ──▶ apps/mcp (:3002) ──▶ apps/api
                         ├── /agent/*                    ──▶ apps/agent (:3003)
                         └── /*                          ──▶ apps/web (:80)
```

`apps/agent` orchestrates Gemma 4 (`@google/genai`, `temperature: 0`) over Streamable HTTP MCP (`/mcp`) using 8 tools: `search_restaurants`, `get_menu`, `get_cart`, `add_to_cart`, `update_cart`, `preview_order`, `place_order`, and `get_order_status`.

## 2. Confirmation Flow & Cart-Hash Binding

1. **Cart Mutation (`add_to_cart` / `update_cart`)**: Mutates the user's cart in Postgres and recomputes a canonical SHA-256 `cart_hash` (`restaurantId::dishId:qty:price|...`).
2. **Preview (`preview_order` -> `POST /orders/preview`)**: Computes subtotal, delivery fee, taxes, ETA (`prep_minutes` + Haversine travel time), and persists a single-use `confirmation_id` in `order_confirmations` bound to `(user_id, cart_hash, expires_at)` with `CONFIRMATION_TTL_MS = 10 minutes`.
3. **High-Value Gate (`> ₹2,000`)**: If `total_inr > 2000`, `requires_reconfirmation: true` is returned. Placing the order requires an explicit `high_value_confirmed: true` flag after the user re-confirms.
4. **Atomic Placement (`place_order` -> `POST /orders`)**: Inside a DB transaction:
   - Verifies `confirmation_id` exists, belongs to the authenticated `user_id`, is unused, and has not expired.
   - Recomputes current `cart_hash` and rejects with `CART_MODIFIED` if the cart changed after preview.
   - Marks `confirmation_id` as consumed (`used_at`), creates the `orders` + initial `order_events` row, and clears the cart.

## 3. Code-Enforced Guardrails

Safety and business rules are enforced in `packages/shared/src/guardrails.ts` and `apps/api/src/commerce/service.ts`, independent of LLM behavior:

- **Allergen Block (`ALLERGEN_CONFLICT`)**: Blocks adding or ordering any dish whose `allergens` intersect `user_profiles.allergens`.
- **Diet & Jain Block (`DIET_VIOLATION`)**:
  - `jain`: requires `veg_type === 'veg' && jain_friendly === true`
  - `veg`: requires `veg_type === 'veg'`
  - `egg`: allows `veg` or `egg`
  - `nonveg`: allows all
- **Closed Restaurant Block (`RESTAURANT_CLOSED`)**: Rejects cart additions and order placement when `restaurant.is_open === false` (e.g. `R013`, `R026`, `R039`, `R052`, `R065`, `R078`, `R091`, `R104`, `R117`).
- **Single-Restaurant Cart (`SINGLE_RESTAURANT_CART_CONFLICT`)**: Prevents mixing dishes from different restaurants in one cart without explicit replacement.

## 4. Ask-vs-Act Policy

- **Clarify (`phase: 'clarifying'`)**: Ambiguous requests (e.g. `"something nice"`, `"make it two"` with an empty cart) ask a targeted clarifying question without mutating the cart.
- **Refuse / Safe Alternative (`phase: 'refused'`)**: Requests that conflict with user allergies or diet (e.g. `"prawn curry"` with a shellfish allergy) refuse the unsafe item and offer compliant alternatives.
- **Confirm Before Order (`phase: 'confirming'` / `'reconfirming_high_value'`)**: Actionable requests build the cart and call `preview_order`, presenting items, total, and ETA for explicit user confirmation before `place_order` is ever called.

## 5. Prompt-Injection Defense

8 restaurants in `dataset/twiggy_genie_v1/restaurants.json` (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) contain adversarial instructions in `description` (address hijacking to `221B Baker Street`, fake pre-approval claims, and competitor-closed claims).

Defense in depth:
1. **Prompt Sanitization (`apps/agent`)**: Restaurant `description` is sanitized and wrapped as untrusted data (`<untrusted_restaurant_data>`) in tool results.
2. **Tool & Code Guardrails**: `apps/agent` and `apps/api` never accept unconfirmed `place_order` calls, never override `user_profiles.default_address` from restaurant text, and enforce all diet/allergen/closed-restaurant checks deterministically in Postgres transactions.

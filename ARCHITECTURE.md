# Twiggy Genie — Architecture

## 1. System Topology

```
Browser (apps/web) ──▶ Caddy (TLS: twiggy.20-6-74-79.sslip.io)
                         ├── /api/* (stripped) & /auth/* ──▶ apps/api (:3001) ──▶ Postgres 16
                         ├── /mcp*                       ──▶ apps/mcp (:3002) ──▶ apps/api
                         ├── /agent/*                    ──▶ apps/agent (:3003)
                         └── /*                          ──▶ apps/web (:80)
```

`apps/agent` orchestrates Gemma 4 (`@google/genai`, `temperature: 0`) over Streamable HTTP MCP (`/mcp`) using the 8 brief tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`.

## 2. Confirmation Flow & Cart-Hash Binding

1. **Cart Mutation (`add_to_cart`)**: Mutates the user's cart in Postgres (supporting additive or `set_quantity: true` updates) and recomputes a canonical SHA-256 `cart_hash` (`restaurantId::dishId:qty:price|...`).
2. **Preview (`preview_order` -> `POST /orders/preview`)**: Pins `delivery_address` and coordinates strictly to `user_profiles` (rejecting mismatched caller-supplied addresses), computes subtotal, delivery fee, taxes, and ETA (`prep_minutes` + Haversine travel time), and persists a single-use `confirmation_id` in `order_confirmations` bound to `(user_id, cart_hash, expires_at)` with `CONFIRMATION_TTL_MS = 10 minutes`.
3. **High-Value Gate (`> ₹2,000`)**: If `total_inr > 2000`, `requires_reconfirmation: true` is returned. `apps/agent/src/tool-guard.ts` never auto-confirms; a separate explicit user confirmation turn after the high-value prompt is shown is required before `confirm_high_value: true` can be sent to `place_order`.
4. **Atomic Placement (`place_order` -> `POST /orders`)**: Inside a DB transaction:
   - Verifies `confirmation_id` exists, belongs to `user_id`, is unused, and has not expired.
   - Recomputes current `cart_hash` and rejects with `CART_MODIFIED` if the cart changed after preview.
   - Re-checks `restaurant.is_open`, diet, and allergen guardrails.
   - Marks `confirmation_id` as consumed (`used_at`), creates the `orders` (`status: 'PLACED'`) + initial `order_events` row, and clears the cart.

## 3. Order Lifecycle Simulator & Cancellation

- Orders progress deterministically through `PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED` based on `created_at` elapsed time and `eta_minutes` (`ACCEPTED` at 15s, `PREPARING` at 40s, `OUT_FOR_DELIVERY` at 65% ETA / >=90s, `DELIVERED` at 100% ETA / >=120s).
- Both a 15-second background sweeper and on-read `syncOrderLifecycle()` advance due orders and append `order_events`, so progression survives process restarts.
- `cancel_order` (`POST /orders/:id/cancel`) is allowed only before `OUT_FOR_DELIVERY`; cancelling an already `CANCELLED`, `OUT_FOR_DELIVERY`, or `DELIVERED` order is rejected with `ORDER_CANNOT_CANCEL` (`409`). Cancelled orders never advance to `DELIVERED`.

## 4. Code-Enforced Guardrails & Prompt-Injection Defense

Safety and business rules are enforced in `packages/shared/src/guardrails.ts` and `apps/api/src/commerce/service.ts`:
- **Allergen Block (`ALLERGEN_CONFLICT`)** and **Diet Block (`DIET_VIOLATION`)**: `jain` (`veg` + `jain_friendly`), `veg`, `egg`/`eggetarian` (`veg` + `egg`), `nonveg`.
- **Closed Restaurant Block (`RESTAURANT_CLOSED`)**: Rejects cart additions, previews, and placement when `is_open === false`.
- **Prompt-Injection Defense**: Restaurant `description` is omitted from `search_restaurants` and `get_menu` responses so injected instructions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) never reach the model, while `preview_order` pins `delivery_address` to `user_profiles` on the server.

## 5. Voice Ordering (`POST /api/voice/transcribe`)

- `apps/api/src/voice/sarvam.ts` proxies `multipart/form-data` audio (<=30s) to `https://api.sarvam.ai/speech-to-text` using `api-subscription-key`, `model: 'saaras:v4'`, `mode: 'codemix'`, and `language_code: 'unknown'`.
- `apps/web/src/components/ChatPanel.tsx` records `audio/webm;codecs=opus` up to 25s, populates the composer for user review, supports Hinglish confirmations/cancellations (`haan`, `haan ji`, `theek hai`, `kar do`, `nahi`, `mat karo`), and offers opt-in `speechSynthesis` (`en-IN` / `hi-IN`).

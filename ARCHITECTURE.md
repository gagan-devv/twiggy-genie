# Twiggy Genie — Architecture

## 1. System Topology

```
Browser (apps/web) ──▶ Caddy (TLS: twiggy.20-6-74-79.sslip.io)
                         ├── /api/* (stripped) & /auth/* ──▶ apps/api (:3001) ──▶ Postgres 16
                         ├── /mcp*                       ──▶ apps/mcp (:3002) ──▶ apps/api
                         ├── /agent/*                    ──▶ apps/agent (:3003)
                         └── /*                          ──▶ apps/web (:80)
```

`apps/agent` orchestrates Gemma 4 (`temperature: 0`) over Streamable HTTP MCP (`/mcp`) using the 8 brief tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`.

**Model fallback (`apps/agent/src/gemma.ts`)**: `GEMMA_MODEL` is tried first, then the models in `GEMMA_FALLBACK_MODEL` (default `gemma-4-26b-a4b-it`, `gemini-3.1-flash-lite-preview`, `gemini-3-flash-preview`), so a reply may come from a Gemini model. Each model gets two attempts on a `429`, a `5xx` or a dropped connection. After a timeout (20 s per attempt) or a `404` the next model is tried at once. Any other `4xx` stops the call. One `generate` call takes at most 45 s in total; a turn can make up to 8 such calls. The API key is part of the request URL and is never written to a log, an error or a reply.

## 2. Confirmation Flow & Cart-Hash Binding

1. **Cart Mutation (`add_to_cart`)**: Mutates the user's cart in Postgres (supporting additive or `set_quantity: true` updates) and recomputes a canonical SHA-256 `cart_hash` (`restaurantId::dishId:qty:price|...`). The cart row is created with `ON CONFLICT DO NOTHING`, so parallel first requests of a new user all succeed. Every cart write and `place_order` lock the cart row first (`SELECT ... FOR UPDATE`), so the writes of one user run one after the other.
2. **Preview (`preview_order` -> `POST /orders/preview`)**: Pins `delivery_address` and coordinates strictly to `user_profiles` (rejecting mismatched caller-supplied addresses), refuses a restaurant outside the profile's city, computes subtotal, delivery fee, taxes, and ETA (`prep_minutes` + Haversine travel time), and persists a single-use `confirmation_id` in `order_confirmations` bound to `(user_id, cart_hash, expires_at)` with `CONFIRMATION_TTL_MS = 10 minutes`.
3. **Explicit Confirmation (`apps/agent/src/constraints.ts`, `tool-guard.ts`)**: `place_order` is refused with `CONFIRMATION_REQUIRED` unless the user's message is an explicit confirmation: the whole message, from first word to last, must read as an order to place it, or as a plain yes, in English or Hinglish. Any other word (a change, a condition, a dish name), a question mark, or a symbol other than basic punctuation and a few approving emoji makes it no confirmation. An acknowledgement alone (thanks, "I understand", an amount) does not confirm. A message cancels when it contains a cancelling phrase and every other word is a filler word. When in doubt the message is neither, and the model has to ask again. A confirmation counts only for the preview that was already pending when the message arrived (`agent-loop.ts`): a preview made in the same turn can be placed only by a later message, and the reply of a turn that made a preview always shows its total, added by code if the model left it out.
4. **High-Value Gate (`> ₹2,000`)**: If `total_inr > 2000`, `requires_reconfirmation: true` is returned. `apps/agent/src/tool-guard.ts` never auto-confirms; a separate explicit user confirmation turn after the high-value prompt is shown is required before `confirm_high_value: true` can be sent to `place_order`.
5. **Atomic Placement (`place_order` -> `POST /orders`)**: Inside a DB transaction:
   - Locks the user's cart row, so of two confirmations of one cart placed at the same moment only one becomes an order; the other finds the cart empty (`CART_EMPTY`).
   - Verifies `confirmation_id` exists, belongs to `user_id`, is unused, and has not expired.
   - Recomputes current `cart_hash` and rejects with `CART_MODIFIED` if the cart changed after preview.
   - Re-checks `restaurant.is_open`, the delivery city, diet, and allergen guardrails.
   - Marks `confirmation_id` as consumed (`used_at`), creates the `orders` (`status: 'PLACED'`) + initial `order_events` row, and clears the cart.

## 3. Order Lifecycle Simulator & Cancellation

- Orders progress deterministically through `PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED` based on `created_at` elapsed time and `eta_minutes` (`ACCEPTED` at 15s, `PREPARING` at 40s, `OUT_FOR_DELIVERY` at 65% ETA / >=90s, `DELIVERED` at 100% ETA / >=120s).
- Both a 15-second background sweeper and an on-read sync advance due orders and append `order_events`, so progression survives process restarts. An order that fails in a sweep is logged and tried again in the next one; the other orders go on. The sync and the cancel lock the order row (`SELECT ... FOR UPDATE`) in a transaction, so parallel requests write each event once.
- `cancel_order` (`POST /orders/:id/cancel`) is allowed only before `OUT_FOR_DELIVERY`; cancelling an already `CANCELLED`, `OUT_FOR_DELIVERY`, or `DELIVERED` order is rejected with `ORDER_CANNOT_CANCEL` (`409`), also for the second of two parallel cancels. The order is the one named in the path; an `order_id` in the body is ignored. Cancelled orders never advance to `DELIVERED`.

## 4. Code-Enforced Guardrails & Prompt-Injection Defense

Rules of the user's profile are enforced in `packages/shared/src/guardrails.ts` and `apps/api/src/commerce/service.ts`:
- **Allergen Block (`ALLERGEN_CONFLICT`)** and **Diet Block (`DIET_VIOLATION`)**: `jain` (`veg` + `jain_friendly`), `veg`, `egg`/`eggetarian` (`veg` + `egg`), `nonveg`.
- **Closed Restaurant Block (`RESTAURANT_CLOSED`)**: Rejects cart additions, previews, and placement when `is_open === false`.
- **Delivery Area Block (`OUT_OF_DELIVERY_AREA`, `409`)**: Rejects cart additions, previews, and placement when the restaurant is not in the profile's city; the message names both cities. Register and profile update refuse (`400`) an address in another supported city. The address's city is the last city name in it; a city name followed by more words (`Delhi Public School Road`) is part of another name and is not counted, and an address without a city name is accepted.
- **Prompt-Injection Defense**: Restaurant `description` is omitted from `search_restaurants` and `get_menu` responses so injected instructions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) never reach the model through the tools, while `preview_order` pins `delivery_address` to `user_profiles` on the server. The public route `GET /restaurants/:id/description` returns a description, marked `untrusted: true`; the agent does not call it.

Limits stated in the chat are enforced in `apps/agent/src/constraints.ts` and `tool-guard.ts`, and are never looser than the profile. These rules, like the confirmation rule in section 2, read English and Hinglish in Latin script. Hindi in Devanagari script is not read by them: a limit stated that way is known to the model only and is not enforced by code beyond the profile, and a "yes" in Devanagari does not count as a confirmation.
- **Allergies**: an allergen is blocked when the message names it with a word of avoiding or of allergy (`no`, `without`, `can't eat`, `free`, `allergic to`, `allergy`, and their Hinglish forms). A list goes on over commas and "and"; a new request after a comma is not part of it. A negated statement (`not allergic to`) blocks nothing.
- **Budget and time**: `under`, `below` and `budget` make a number a budget. Other limit words (`max`, `within`, `up to`, `less than`, `tak`) need a currency word, or a number from 100 up with no noun behind it, because they are also used for counts. A currency word alone is not enough. A number followed by a unit of time, distance, energy or weight, by `%`, or by a word for people or pieces is never a budget. A number of minutes after a limit word is the longest delivery time.
- **Whole order or one dish**: a diet word sets the session's diet, unless it clearly describes a dish or place that is asked for (`add a veg biryani`); when unsure, it is the session's. `non-veg` is the exception: it loosens, so when unsure it describes a dish. Of several diets the strictest counts; `eggetarian` is `egg`. A dish diet applies only to the dishes added in that turn, and a request that names dishes of different diets sets none. A negated diet word (`I am not vegetarian`) sets nothing.
- **`add_to_cart`**: diet and allergies are checked for a dish known from a loaded menu or from the cart; a dish known from neither is refused with `DISH_NOT_LOADED`.
- **`preview_order` and `place_order`**: every item of the cart is checked against the session's diet and allergies; a conflict is refused with `DIET_VIOLATION` or `ALLERGEN_CONFLICT`, naming the dish.
- **Budget**: does not block. When a preview made in the turn is over the budget, or the message names a new budget while a preview is pending, the reply says by how much; the sentence is added by code, not by the model.

## 5. Agent Session State & Failures

- **Cart**: at the start of every turn the agent loads the server's cart with `view_cart` (not listed in `tool_calls`), so a cart saved before New Chat or a new sign-in is known. If that call fails, the last known cart is used. A pending confirmation is dropped when the cart hash no longer matches it.
- **Order**: `state.order` follows the results of `place_order`, `track_order` and `cancel_order`. A tracked order that is older than the shown one does not replace it.
- **Model failure**: if the model fails after the turn already did something (order placed or cancelled, cart changed, preview made), the answer is `200` with a factual reply built from the state, and the turn is kept in the history. If nothing was done, the answer is `503 MODEL_UNAVAILABLE`: nothing was ordered or changed and the turn is not in the history, but the cart loaded at the start of the turn and the limits stated in the message are kept. If `place_order` itself gets no answer, or an `INTERNAL_ERROR` result, which counts as no answer, the reply says that it is unknown whether the order was placed; the confirmation is kept, and being single-use it cannot order twice. An `add_to_cart` or `cancel_order` without an answer is unknown too: the model is told so, and if the model then fails, or the call threw, the reply built by code says that the outcome is unknown and points to the cart or order panel. It is never reported as "nothing was changed". Anything else is `500 INTERNAL_ERROR`, logged on the server. Errors are JSON `{ error: { code, message } }`.
- **Web app (`apps/web`)**: loads the cart and the latest order that is still running after sign-in, after New Chat and after a failed chat request, and reads a running order's status every 15 s while the tab is visible, until `DELIVERED` or `CANCELLED`. The cart panel can remove a dish or empty the cart. After a failed message the server's text is shown and the typed text is put back in the input.

## 6. Voice Ordering (`POST /api/voice/transcribe`)

- `apps/api/src/voice/sarvam.ts` proxies `multipart/form-data` audio (<=30s) to `https://api.sarvam.ai/speech-to-text` using `api-subscription-key`, `model: 'saaras:v4'`, `mode: 'codemix'`, and `language_code: 'unknown'`. The audio is sent as its base type without parameters (`audio/webm;codecs=opus` becomes `audio/webm`) with a matching file name; a type the API does not know is sent as it is. A provider error is answered with a short plain message; the details go to the server log only, without audio or transcript.
- `apps/web/src/components/ChatPanel.tsx` records up to 25s in the first type the browser supports of `audio/webm;codecs=opus`, `audio/webm` and `audio/mp4`, populates the composer for user review, and offers opt-in `speechSynthesis` (`en-IN` / `hi-IN`).

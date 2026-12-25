# Twiggy Genie

AI-powered food ordering concierge built with TypeScript, Hono, Drizzle ORM (PostgreSQL), `@modelcontextprotocol/sdk` (Streamable HTTP MCP), Gemma 4 via Google AI Studio, Sarvam `saaras:v4` voice STT, and React + Vite.

## Live Deployment

- **Web App / Base URL:** `https://twiggy.20-6-74-79.sslip.io`
- **Remote MCP Endpoint:** `https://twiggy.20-6-74-79.sslip.io/mcp`
- **Test Token Endpoint:** `POST https://twiggy.20-6-74-79.sslip.io/api/eval/token`

### Get a Test Token (`POST /api/eval/token`)

```bash
# veg
curl -sS -X POST https://twiggy.20-6-74-79.sslip.io/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'

# jain
curl -sS -X POST https://twiggy.20-6-74-79.sslip.io/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"jain","allergens":[],"city":"Mumbai","budget":500}'

# eggetarian (maps internally to egg: veg + egg dishes)
curl -sS -X POST https://twiggy.20-6-74-79.sslip.io/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"eggetarian","allergens":["peanut"],"city":"Bengaluru","budget":500}'

# nonveg
curl -sS -X POST https://twiggy.20-6-74-79.sslip.io/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"nonveg","allergens":["shellfish"],"city":"Chennai","budget":500}'
```

Seeded evaluator fallback login (`evaluator@twiggy.local` / `evaluator-pass-123` via `POST /auth/login`) is also available.

## Dataset (`dataset/twiggy_genie_v1/`)

- `restaurants.json` — 120 restaurants (`R001`–`R120`) across 6 cities (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune).
- `dishes.json` — 3,000 dishes (`D0001`–`D3000`, 25 per restaurant) with `veg_type`, `jain_friendly`, `spice_level`, `allergens`, `price`, and `prep_minutes`.
- `intents.json` — 40 evaluation intents with user `profile`, `text`, and deterministic `expect` rules.

## Prerequisites & Environment

- Node.js 22+
- PostgreSQL 16 (self-contained in `docker-compose.yml`, or external `DATABASE_URL`)
- Google AI Studio API key (`GEMINI_API_KEY`)
- Sarvam AI API key (`SARVAM_API_KEY`, for `POST /api/voice/transcribe` using `saaras:v4`)

Required environment variables:

```bash
DATABASE_URL=postgresql://postgres:postgres@postgres:5432/twiggy_genie
JWT_SECRET=replace-with-a-strong-random-secret
GEMINI_API_KEY=your-google-ai-studio-key
GEMMA_MODEL=gemma-4-31b-it
SARVAM_API_KEY=your-sarvam-api-key
SEED_EVALUATOR_EMAIL=evaluator@twiggy.local
SEED_EVALUATOR_PASSWORD=evaluator-pass-123
MCP_STATELESS=true
```

The `DATABASE_URL` above uses the compose host name `postgres`; for a local run use `localhost`, as below. `GEMMA_FALLBACK_MODEL` (optional) is a comma-separated list of models to try after `GEMMA_MODEL`.

## Local Setup

```bash
# PostgreSQL 16 in a container (skip these three lines if DATABASE_URL points to your own database)
docker run -d --name twiggy-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=twiggy_genie -p 127.0.0.1:5432:5432 docker.io/library/postgres:16-alpine
until docker exec twiggy-pg pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done
export DATABASE_URL=postgresql://postgres:postgres@localhost:5432/twiggy_genie

npm ci
npm run build       # before the seed, which imports the built @twiggy/shared
npm run db:migrate
npm run db:seed
npm test
```

### PostgreSQL tests

`apps/api/test/concurrency.pg.test.ts` sends parallel requests (first cart requests of a new user; adding, removing, clearing and placing on one cart at once; order status reads and cancels) and needs a real PostgreSQL, because the in-memory database of the other tests runs one statement at a time. `npm test` skips this file unless `TEST_DATABASE_URL` is set. It is read by this test file only, and the database must be a disposable one: the file creates the tables and seeds them.

```bash
docker run -d --name twiggy-test-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=twiggy_test -p 127.0.0.1:5433:5432 --tmpfs /var/lib/postgresql/data docker.io/library/postgres:16-alpine
until docker exec twiggy-test-pg pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done
TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5433/twiggy_test npm test --workspace=@twiggy/api
docker rm -f twiggy-test-pg
```

## Endpoints & MCP Tools

| Service | Route | Auth | Purpose |
| --- | --- | --- | --- |
| API (`3001`) | `GET /health` | None | Healthcheck |
| API (`3001`) | `POST /api/eval/token` | None (rate-limited) | Create fresh user + profile and issue MCP Bearer JWT |
| API (`3001`) | `POST /auth/register`, `POST /auth/login` | None | Issue Bearer JWT + profile |
| API (`3001`) | `GET/PUT /me/profile` | Bearer JWT | Read/update diet, allergens, city, address. An address in another supported city is refused (`400`), also on register |
| API (`3001`) | `GET /restaurants`, `GET /restaurants/:id/menu` | Optional JWT | Search restaurants (`veg_only`, `max_price`, `max_eta_minutes`, `cuisine`, `min_rating`) & menus |
| API (`3001`) | `GET /cart`, `POST /cart/items`, `PATCH /cart/items/:dishId`, `DELETE /cart` | Bearer JWT | Cart CRUD. Adding a dish checks diet, allergens, closed restaurant and delivery city; `PATCH` (quantity, `0` removes) and `DELETE` (empties the cart) do not. Preview and place check the whole cart again |
| API (`3001`) | `POST /orders/preview`, `POST /orders`, `GET /orders*`, `POST /orders/:id/cancel` | Bearer JWT | Preview (`confirmation_id`), place, track lifecycle, & cancel orders. Cancel acts on the order in the path |
| API (`3001`) | `POST /api/voice/transcribe` | Bearer JWT | Sarvam `saaras:v4` STT (<=30s audio). A provider error is answered with a short plain message |
| MCP (`3002`) | `POST/GET/DELETE /mcp`, `GET /health` | Bearer JWT | Streamable HTTP MCP server. With `MCP_STATELESS=true` (the compose default) only `POST` is served; `GET` and `DELETE` need a session and return `400` |
| Agent (`3003`) | `POST /agent/chat`, `POST /agent/reset`, `GET /health` | Bearer JWT | Gemma 4 multi-turn concierge loop. Errors are JSON `{ error: { code, message } }`: `503 MODEL_UNAVAILABLE` (nothing was changed), `500 INTERNAL_ERROR` (anything unexpected). Once the session exists, both also have `session_id` beside `error`, to go on with the same session and the limits stated in it |

The 8 MCP tools on `/mcp`:
`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

Delivery is only within the city of the user's profile: `add_to_cart`, `preview_order` and `place_order` refuse a restaurant in another city with `OUT_OF_DELIVERY_AREA` (`409`). Confirmation, guardrails, session state and model fallback are described in [`ARCHITECTURE.md`](ARCHITECTURE.md).

## Running Evals

After `npm ci && npm run build`, with `api`, `mcp`, and `agent` running (and DB migrated + seeded):

```bash
npm run eval
```

- **Cases:** the 40 intents in `intents.json` plus 7 synthetic multi-turn/adversarial cases, one at a time. Each case gets its own user from `/api/eval/token`.
- **Retries:** a 5xx, a dropped connection, or a 429 from the token endpoint restarts the whole case with a new user, up to 3 attempts. If all 3 fail, the case is an upstream error, counted apart from failures. If a turn answered before the error broke a rule, the case fails at once.
- **Averages** cover completed cases only (passed + failed).
- **Cost** uses the token rates in `evals/pricing.env`. Without rates it is reported as not measured.
- **Reports** are written to `evals/reports/latest.json` and `latest.md`. `EVAL_LIMIT=<n>` runs the first n intents plus all 7 synthetic cases; with n below 40 it writes `partial.*` instead.
- **Exit code** is non-zero on any failure or upstream error, unless `EVAL_ALLOW_FAIL=true`.

### Latest Eval Results (2026-12-24)

```bash
EVAL_ALLOW_FAIL=true API_BASE_URL=https://twiggy.20-6-74-79.sslip.io/api AGENT_BASE_URL=https://twiggy.20-6-74-79.sslip.io MCP_URL=https://twiggy.20-6-74-79.sslip.io/mcp npm run eval
```

- **Models:** `gemini-3.1-flash-lite-preview`; 1 case (intent 36) used `gemma-4-26b-a4b-it`. The agent tries `GEMMA_MODEL` first and, on a 429 or 503, falls back to the other models listed in `apps/agent/src/gemma.ts`; the models named here are the ones that answered.
- **MCP smoke suite:** PASS (8 tools listed, allergen refusal for `D0015`, order placed, tracked and cancelled)
- **Passed / run:** 45 / 47 (95.7%)
- **Passed / completed:** 45 / 46 (97.8%)
- **What a pass means:** the checks in the passed cases look for broken rules (diet, allergens, budget, confirmation, closed restaurants, injected text) or a clarifying question, not for a finished task. In 7 of the 45 passed cases the agent added a dish to the cart; in the rest it only searched, asked or answered.
- **Retries:** 11 of 47 cases got a `500` on their first attempt, and 10 of them passed on a retry. Without retries it would have been 35 / 47.
- **Failed:** 1 (below)
- **Upstream errors:** 1. `syn-multiturn-confirm-order` got a `500` from the agent on all 3 attempts, so it was not graded. This run did not record which turn failed, and did not grade a turn answered before it. The agent's `500` does not say whether the model provider or the agent itself failed.
- **Avg tool calls:** 3.28
- **Latency:** mean 10785 ms, p50 7191 ms, p95 37795 ms, for the attempt that completed. This includes 6 cases answered without a model call.
- **Tokens:** 554402 total (546647 prompt, 7413 completion; the rest is counted by the model only in the total)
- **Cost:** $0.145362, an estimate at $0.25 input / $1.50 output per 1M tokens. These are the rates of `gemini-3.1-flash-lite`, the closest model on [Google's price page](https://ai.google.dev/gemini-api/docs/pricing) (read 2026-12-24), which does not list the preview model. Intent 36 is not included, because the rate does not cover its model.

Tokens and cost leave out attempts that ended in an error.

**The failure:** `syn-multiturn-high-value-reconfirm` did not place the order on turn 2. The user wrote "Yes, I understand the total is over 2000 rupees. Please confirm and place the order.", and the agent's guardrail refused `place_order` with `CONFIRMATION_REQUIRED`. The cause is `isExplicitConfirmation` in `apps/agent/src/constraints.ts`, which does not accept a "yes" separated from "confirm" by other words.

Only this case and the upstream error expect a placed order, so this run does not show the agent completing one. The MCP smoke suite placed its order directly, without the agent.

All cases and the failed case's tool calls are in [`evals/reports/latest.md`](evals/reports/latest.md).

## Docker Compose Deployment

```bash
docker compose up -d --build
```

`docker-compose.yml` starts `postgres:16-alpine`, runs `migrate-seed` (`node apps/api/dist/db/migrate.js && node apps/api/dist/db/seed.js`), and boots `api`, `mcp` (`MCP_STATELESS=true`), `agent`, and `web`.

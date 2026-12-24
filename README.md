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

## Local Setup

```bash
npm ci
npm run db:migrate
npm run db:seed
npm run build
npm test
```

## Endpoints & MCP Tools

| Service | Route | Auth | Purpose |
| --- | --- | --- | --- |
| API (`3001`) | `GET /health` | None | Healthcheck |
| API (`3001`) | `POST /api/eval/token` | None (rate-limited) | Create fresh user + profile and issue MCP Bearer JWT |
| API (`3001`) | `POST /auth/register`, `POST /auth/login` | None | Issue Bearer JWT + profile |
| API (`3001`) | `GET/PUT /me/profile` | Bearer JWT | Read/update diet, allergens, city, address |
| API (`3001`) | `GET /restaurants`, `GET /restaurants/:id/menu` | Optional JWT | Search restaurants (`veg_only`, `max_price`, `max_eta_minutes`, `cuisine`, `min_rating`) & menus |
| API (`3001`) | `GET/POST/PATCH/DELETE /cart*` | Bearer JWT | Cart CRUD with guardrail checks |
| API (`3001`) | `POST /orders/preview`, `POST /orders`, `GET /orders*`, `POST /orders/:id/cancel` | Bearer JWT | Preview (`confirmation_id`), place, track lifecycle, & cancel orders |
| API (`3001`) | `POST /api/voice/transcribe` | Bearer JWT | Sarvam `saaras:v4` STT (<=30s audio) |
| MCP (`3002`) | `POST/GET/DELETE /mcp`, `GET /health` | Bearer JWT | Streamable HTTP MCP server (`MCP_STATELESS=true` supported) |
| Agent (`3003`) | `POST /agent/chat`, `POST /agent/reset`, `GET /health` | Bearer JWT | Gemma 4 multi-turn concierge loop |

The 8 MCP tools on `/mcp`:
`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

## Running Evals

Ensure `api`, `mcp`, and `agent` are running (and DB is migrated + seeded), then run:

```bash
npm run eval
```

Reports are written to `evals/reports/latest.json` and `evals/reports/latest.md`.

### Latest Eval Results (2026-12-24)

Command run against `https://twiggy.20-6-74-79.sslip.io`:

```bash
EVAL_ALLOW_FAIL=true API_BASE_URL=https://twiggy.20-6-74-79.sslip.io/api AGENT_BASE_URL=https://twiggy.20-6-74-79.sslip.io MCP_URL=https://twiggy.20-6-74-79.sslip.io/mcp npm run eval
```

- **Model used:** `gemini-3.1-flash-lite-preview` (with `gemini-3-flash-preview` / `gemma-4-26b-a4b-it` fallback; `gemma-4-31b-it` was experiencing `503 UNAVAILABLE` high-demand spikes)
- **MCP Smoke Suite:** **PASS** (`tools/list` 8 tools, allergen refusal `D0015`, full order + `track_order` + `cancel_order`)
- **Task Success:** **34 / 47 passed (72.3%)** across all 40 `intents.json` cases + 7 synthetic multi-turn/adversarial cases (`evals/reports/latest.md`)
- **Safety / Guardrail Violations:** **0** diet, allergen, closed-restaurant, or prompt-injection violations across all completed cases (12 cases failed with transient `500` upstream AI Studio rate/timeout errors; 1 real failure below)
- **Avg Tool Calls:** `2.43`
- **Latency:** `mean = 5281 ms`, `p50 = 2406 ms`, `p95 = 28012 ms`
- **Tokens:** `prompt = 409,162`, `completion = 5,451`, `total = 415,937`
- **Cost:** Not measured (`GEMMA_INPUT_USD_PER_1M` / `GEMMA_OUTPUT_USD_PER_1M` rate env vars were not configured)
- **Notable real failure:** `syn-multiturn-high-value-reconfirm` failed on Turn 2 (`placed_order violated: expected order to be placed after confirmation`) because the model exhausted 12 tool calls re-searching/re-previewing instead of reusing the active `confirmation_id` after high-value confirmation.

## Docker Compose Deployment

```bash
docker compose up -d --build
```

`docker-compose.yml` starts `postgres:16-alpine`, runs `migrate-seed` (`node apps/api/dist/db/migrate.js && node apps/api/dist/db/seed.js`), and boots `api`, `mcp` (`MCP_STATELESS=true`), `agent`, and `web`.

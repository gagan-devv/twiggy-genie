# Twiggy Genie

AI-powered food ordering concierge built with TypeScript, Hono, Drizzle ORM (Neon Postgres), `@modelcontextprotocol/sdk` (Streamable HTTP MCP), Gemma 4 via Google AI Studio, and React + Vite.

## Dataset (`dataset/twiggy_genie_v1/`)

- `restaurants.json` — 120 restaurants (`R001`–`R120`) across 6 cities (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune).
- `dishes.json` — 3,000 dishes (`D0001`–`D3000`, 25 per restaurant) with `veg_type`, `jain_friendly`, `spice_level`, `allergens`, `price`, and `prep_minutes`.
- `intents.json` — 40 evaluation intents with user `profile`, `text`, and deterministic `expect` rules.

## Prerequisites & Environment

- Node.js 22+
- PostgreSQL (Neon Postgres `DATABASE_URL`)
- Google AI Studio API key (`GEMINI_API_KEY`)

Required environment variables:

```bash
DATABASE_URL=postgres://user:pass@host/db?sslmode=require
JWT_SECRET=replace-with-a-strong-random-secret
GEMINI_API_KEY=your-google-ai-studio-key
GEMMA_MODEL=gemma-4-27b-it
SEED_EVALUATOR_EMAIL=evaluator@twiggy.local
SEED_EVALUATOR_PASSWORD=evaluator-pass-123
VM_DOMAIN=your-vm-ip.sslip.io   # or :80 for local HTTP
```

## Local Setup

```bash
npm install
npm run db:migrate
npm run db:seed
npm run build
```

Run services in separate terminals (or via Docker Compose):

```bash
npm --workspace=@twiggy/api run dev     # http://localhost:3001
npm --workspace=@twiggy/mcp run dev     # http://localhost:3002/mcp
npm --workspace=@twiggy/agent run dev   # http://localhost:3003
npm --workspace=@twiggy/web run dev     # http://localhost:5173
```

## Evaluator Auth & Token

`npm run db:seed` creates a seeded evaluator account (`evaluator@twiggy.local` / `evaluator-pass-123` by default). Obtain a Bearer JWT via:

```bash
curl -s -X POST http://localhost:3001/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"evaluator@twiggy.local","password":"evaluator-pass-123"}'
```

Pass the returned `token` as `Authorization: Bearer <token>` when calling protected API routes, `/mcp`, or `/agent/chat`.

## Endpoints

| Service | Route | Auth | Purpose |
| --- | --- | --- | --- |
| API (`3001`) | `GET /health` | None | Healthcheck |
| API (`3001`) | `POST /auth/register`, `POST /auth/login` | None | Issue Bearer JWT + profile |
| API (`3001`) | `GET/PUT /me/profile` | Bearer JWT | Read/update diet, allergens, city, address |
| API (`3001`) | `GET /restaurants`, `GET /restaurants/:id/menu` | None | Search restaurants & menus |
| API (`3001`) | `GET/POST/PATCH/DELETE /cart*` | Bearer JWT | Cart CRUD with guardrail checks |
| API (`3001`) | `POST /orders/preview`, `POST /orders`, `GET /orders*` | Bearer JWT | Preview (`confirmation_id`), place & track orders |
| MCP (`3002`) | `POST/GET/DELETE /mcp`, `GET /health` | Bearer JWT | Streamable HTTP MCP server (8 tools) |
| Agent (`3003`) | `POST /agent/chat`, `POST /agent/reset`, `GET /health` | Bearer JWT | Gemma 4 multi-turn concierge loop |

Behind Caddy (`Caddyfile`), `/api/*` is stripped and routed to `api:3001`, `/auth/*` to `api:3001`, `/mcp*` to `mcp:3002`, `/agent/*` to `agent:3003`, and `/*` to `web:80`.

## Running Evals

Ensure `api`, `mcp`, and `agent` are running (and DB is seeded), then run:

```bash
npm run eval
```

Optional env overrides:
- `API_BASE_URL` (default `http://localhost:3001`)
- `AGENT_BASE_URL` (default `http://localhost:3003`)
- `EVALUATOR_TOKEN` (skip `/auth/login` and use an explicit JWT)
- `EVAL_LIMIT` (run first N intents from `intents.json`)
- `GEMMA_INPUT_USD_PER_1M`, `GEMMA_OUTPUT_USD_PER_1M` (cost estimation rates)

Reports are written to `evals/reports/latest.json` and `evals/reports/latest.md`.

## Docker Compose & Azure VM Deployment

```bash
VM_DOMAIN=<vm-ip>.sslip.io docker compose up -d --build
```

Caddy automatically provisions Let's Encrypt TLS certificates for `<vm-ip>.sslip.io` on ports `80` and `443`.

# syntax=docker/dockerfile:1

FROM node:22-alpine AS base
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY apps/api/package.json apps/api/tsconfig.json ./apps/api/
COPY apps/mcp/package.json apps/mcp/tsconfig.json ./apps/mcp/
COPY apps/agent/package.json apps/agent/tsconfig.json ./apps/agent/
COPY apps/web/package.json ./apps/web/
COPY evals/package.json evals/tsconfig.json ./evals/

RUN npm ci

COPY packages/shared ./packages/shared
COPY apps ./apps
COPY dataset ./dataset
COPY evals ./evals

RUN npm run build --workspace=@twiggy/shared \
  && npm run build --workspace=@twiggy/api \
  && npm run build --workspace=@twiggy/mcp \
  && npm run build --workspace=@twiggy/agent \
  && npm run build --workspace=@twiggy/web

FROM node:22-alpine AS api
WORKDIR /app
ENV NODE_ENV=production
COPY --from=base /app/package.json /app/package-lock.json ./
COPY --from=base /app/node_modules ./node_modules
COPY --from=base /app/packages/shared/package.json ./packages/shared/
COPY --from=base /app/packages/shared/dist ./packages/shared/dist
COPY --from=base /app/apps/api/package.json ./apps/api/
COPY --from=base /app/apps/api/dist ./apps/api/dist
COPY --from=base /app/apps/api/drizzle ./apps/api/drizzle
COPY --from=base /app/apps/api/drizzle.config.ts ./apps/api/
COPY --from=base /app/dataset ./dataset
EXPOSE 3001
CMD ["node", "apps/api/dist/index.js"]

FROM node:22-alpine AS mcp
WORKDIR /app
ENV NODE_ENV=production
COPY --from=base /app/package.json /app/package-lock.json ./
COPY --from=base /app/node_modules ./node_modules
COPY --from=base /app/packages/shared/package.json ./packages/shared/
COPY --from=base /app/packages/shared/dist ./packages/shared/dist
COPY --from=base /app/apps/mcp/package.json ./apps/mcp/
COPY --from=base /app/apps/mcp/dist ./apps/mcp/dist
EXPOSE 3002
CMD ["node", "apps/mcp/dist/index.js"]

FROM node:22-alpine AS agent
WORKDIR /app
ENV NODE_ENV=production
COPY --from=base /app/package.json /app/package-lock.json ./
COPY --from=base /app/node_modules ./node_modules
COPY --from=base /app/packages/shared/package.json ./packages/shared/
COPY --from=base /app/packages/shared/dist ./packages/shared/dist
COPY --from=base /app/apps/agent/package.json ./apps/agent/
COPY --from=base /app/apps/agent/dist ./apps/agent/dist
EXPOSE 3003
CMD ["node", "apps/agent/dist/index.js"]

FROM nginx:1.27-alpine AS web
COPY --from=base /app/apps/web/dist /usr/share/nginx/html
RUN printf 'server {\n  listen 80;\n  root /usr/share/nginx/html;\n  index index.html;\n  location / {\n    try_files $uri $uri/ /index.html;\n  }\n}\n' > /etc/nginx/conf.d/default.conf
EXPOSE 80

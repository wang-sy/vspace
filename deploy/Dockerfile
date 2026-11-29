FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.26.2 --activate
COPY . .
RUN DB_PROVIDER=postgresql pnpm install --frozen-lockfile && pnpm build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production DB_PROVIDER=postgresql PORT=8787
RUN corepack enable && corepack prepare pnpm@10.26.2 --activate
COPY --from=build /app /app
EXPOSE 8787
CMD ["sh", "-c", "pnpm db:migrate && exec node --import tsx apps/server/dist/apps/server/src/index.js"]

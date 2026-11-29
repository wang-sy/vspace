# 生产镜像：PostgreSQL。构建网页，服务端用 tsx 直接运行 TypeScript 源码。
FROM node:22-bookworm-slim
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.26.2 --activate
ENV DB_PROVIDER=postgresql
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter @vspace/web build
ENV NODE_ENV=production PORT=8787
EXPOSE 8787
CMD ["pnpm", "start"]

FROM node:24-alpine

RUN apk add --no-cache libc6-compat python3 make g++ \
  && corepack enable \
  && corepack prepare pnpm@10.26.2 --activate

WORKDIR /app

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages
COPY docker/entrypoint-web.sh /app/docker/entrypoint-web.sh

RUN pnpm install --frozen-lockfile \
  && pnpm --filter @turnoflow/config build \
  && pnpm --filter @turnoflow/domain build \
  && pnpm --filter @turnoflow/db build \
  && pnpm --filter @turnoflow/worker build \
  && pnpm --filter @turnoflow/web build \
  && sed -i 's/\r$//' /app/docker/entrypoint-web.sh \
  && chmod +x /app/docker/entrypoint-web.sh \
  && chown -R node:node /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
USER node
EXPOSE 3000

ENTRYPOINT ["/app/docker/entrypoint-web.sh"]

FROM node:24-bookworm-slim AS build

RUN corepack enable

WORKDIR /repo

COPY . .

# Keep pnpm's symlink targets inside the app when copying it to the runtime.
# A second deploy --legacy re-resolves unrelated workspace dependencies.
# Include dev dependencies because the gateway starts with tsx.
RUN pnpm install --frozen-lockfile --ignore-scripts \
    --virtual-store-dir=apps/discord-gateway/node_modules/.pnpm \
    --filter @vrdex/discord-gateway...

FROM node:24-bookworm-slim AS runtime

WORKDIR /app

COPY --from=build /repo/apps/discord-gateway .

ENV NODE_ENV=production

USER node

RUN --network=none node --import tsx --test src/*.test.ts

CMD ["node", "--import", "tsx", "src/index.ts"]

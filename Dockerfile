FROM node:22-alpine AS build

ENV DATABASE_URL=/tmp/build.db \
    BETTER_AUTH_SECRET=build-only-placeholder-secret-do-not-use-in-production \
    ORIGIN=http://localhost:3000

RUN apk add --no-cache python3 make g++ git
RUN corepack enable
RUN corepack prepare pnpm@11.9.0 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
# Use the base image's Node headers when compiling native dependencies.
RUN npm_config_nodedir=/usr/local pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

FROM node:22-alpine AS runtime

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    BODY_SIZE_LIMIT=20M \
    DATABASE_URL=/app/data/local.db

WORKDIR /app
RUN apk add --no-cache su-exec \
    && mkdir -p /app/data \
    && chown -R node:node /app

COPY --from=build --chown=node:node /app/build ./build
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/drizzle ./drizzle
COPY --from=build --chown=node:node /app/src/lib/server/db ./src/lib/server/db
COPY --from=build --chown=node:node /app/src/lib/schema.ts ./src/lib/schema.ts
COPY --from=build --chown=node:node /app/src/lib/email.ts ./src/lib/email.ts
COPY --from=build --chown=node:node /app/src/lib/Roles.ts ./src/lib/Roles.ts
COPY --from=build --chown=node:node /app/src/lib/auth-permissions.ts ./src/lib/auth-permissions.ts
COPY --from=build --chown=node:node /app/src/lib/server/auth-names.ts ./src/lib/server/auth-names.ts
COPY --from=build --chown=node:node /app/src/lib/server/secrets.ts ./src/lib/server/secrets.ts
COPY --from=build --chown=node:node /app/src/lib/person-name.ts ./src/lib/person-name.ts
COPY --chown=root:root docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
COPY --chown=node:node scripts/migrate.mjs ./scripts/migrate.mjs
COPY --chown=node:node scripts/settings-secrets.ts ./scripts/settings-secrets.ts
COPY --chown=node:node scripts/defense-database.mjs ./scripts/defense-database.mjs

RUN chmod +x /usr/local/bin/docker-entrypoint.sh

EXPOSE 3000

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]

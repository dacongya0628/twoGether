FROM node:22-bookworm-slim AS base
WORKDIR /app
# Use Aliyun Debian mirror (official deb.debian.org is often slow on CN servers).
RUN set -eu; \
  for source in /etc/apt/sources.list.d/debian.sources /etc/apt/sources.list; do \
    if [ -f "$source" ]; then \
      sed -i 's/deb.debian.org/mirrors.aliyun.com/g' "$source"; \
    fi; \
  done; \
  if ! apt-get -o Acquire::Retries=3 -o Acquire::http::No-Cache=true -o APT::Update::Error-Mode=any update; then \
    echo 'Aliyun APT update failed; retrying official Debian sources with signature verification enabled.' >&2; \
    for source in /etc/apt/sources.list.d/debian.sources /etc/apt/sources.list; do \
      if [ -f "$source" ]; then \
        sed -i 's/mirrors.aliyun.com/deb.debian.org/g' "$source"; \
      fi; \
    done; \
    rm -rf /var/lib/apt/lists/*; \
    apt-get -o Acquire::Retries=3 -o Acquire::http::No-Cache=true -o APT::Update::Error-Mode=any update; \
  fi; \
  apt-get -o Acquire::Retries=3 -o Acquire::http::No-Cache=true install -y --no-install-recommends openssl ca-certificates; \
  rm -rf /var/lib/apt/lists/*; \
  npm config set registry https://registry.npmmirror.com; \
  npm install -g pnpm@9.15.0; \
  pnpm config set registry https://registry.npmmirror.com

FROM base AS deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
RUN pnpm install --frozen-lockfile --filter @twogether/server... --ignore-scripts

FROM deps AS build
COPY packages/shared packages/shared
COPY apps/server apps/server
RUN pnpm --filter @twogether/shared build \
  && pnpm --filter @twogether/server prisma:generate \
  && pnpm --filter @twogether/server build

FROM base AS runner
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json /app/pnpm-workspace.yaml /app/pnpm-lock.yaml ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared ./packages/shared
COPY --from=build /app/apps/server ./apps/server
COPY docker/server/docker-entrypoint.js /docker-entrypoint.js
COPY deploy/content-seed /app/content-seed
EXPOSE 9424
WORKDIR /app/apps/server
ENTRYPOINT ["node", "/docker-entrypoint.js"]
CMD ["node", "dist/main.js"]

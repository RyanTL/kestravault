# KestraVault web — one container: API + real-time collaboration + the built
# client + SQLite. Build from the repo root:
#
#   docker build -f apps/web/Dockerfile -t kestravault-web .
#
FROM node:24-slim AS build
WORKDIR /repo
RUN npm install -g pnpm@11.9.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json ./
# Fixes to dependencies (pnpm patch), applied by the install below.
COPY patches patches
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @kestravault/web
COPY apps/web apps/web
RUN pnpm --filter @kestravault/web build
# The runtime tree in /app: the locked production dependencies (with
# inject-workspace-packages, `pnpm deploy` uses the shared lockfile instead of
# re-resolving; hoisted gives a plain node_modules), trimmed to what Node
# loads. Only what the server needs at runtime: no client source or tests.
RUN pnpm --filter @kestravault/web deploy --prod \
      --config.inject-workspace-packages=true --config.node-linker=hoisted /deploy \
 && mkdir /app \
 && cp -r apps/web/package.json apps/web/server apps/web/shared apps/web/dist /deploy/node_modules /app/ \
 && find /app/server /app/shared -name '*.test.ts' -delete \
 && node apps/web/scripts/slim-runtime.ts /app

FROM node:24-slim
# The git commit this image was built from; shown by /api/health.
ARG KV_VERSION=dev
ENV KV_VERSION=$KV_VERSION \
    NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DATA_DIR=/data
WORKDIR /repo/apps/web
# The same path as before: deploy/kv imports server/ from the working directory.
COPY --from=build /app /repo/apps/web
RUN mkdir -p /data && chown -R node:node /data
# Claude Code (used by the AI) refuses to run as root, and so should we.
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.ts"]

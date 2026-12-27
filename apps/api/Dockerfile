# syntax=docker/dockerfile:1.7
# Build context: repository root (the API depends on packages/shared).
FROM node:22-slim AS manifests
WORKDIR /repo
COPY package.json package-lock.json .npmrc tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

# Production dependencies only, for the runtime image.
FROM manifests AS deps
RUN npm ci --omit=dev --workspace @fieldwatch/shared --workspace @fieldwatch/api

# Everything needed to compile.
FROM manifests AS build
RUN npm ci --workspace @fieldwatch/shared --workspace @fieldwatch/api --include-workspace-root
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN npm run build -w @fieldwatch/shared && npm run build -w @fieldwatch/api

FROM node:22-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /repo/node_modules ./node_modules
# Workspace packages are symlinks in node_modules; replace them with real files.
RUN rm -rf node_modules/@fieldwatch && mkdir -p node_modules/@fieldwatch/shared
COPY --from=build /repo/packages/shared/package.json ./node_modules/@fieldwatch/shared/
COPY --from=build /repo/packages/shared/dist ./node_modules/@fieldwatch/shared/dist
COPY --from=build /repo/apps/api/dist ./dist
COPY --from=build /repo/apps/api/migrations ./migrations
COPY --from=build /repo/apps/api/package.json ./package.json
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD node -e "fetch('http://127.0.0.1:3000/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]

# syntax=docker/dockerfile:1
# Build context: repository root (needed for the workspace lockfile and shared packages).

FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/seatmap/package.json packages/seatmap/
COPY apps/api/package.json apps/api/
RUN npm ci -w @gatepass/api -w @gatepass/seatmap --include-workspace-root=false --ignore-scripts

FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/seatmap packages/seatmap
COPY apps/api apps/api
RUN npm run build -w @gatepass/seatmap && npm run build -w @gatepass/api

FROM node:20-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/seatmap/package.json packages/seatmap/
COPY apps/api/package.json apps/api/
RUN npm ci -w @gatepass/api -w @gatepass/seatmap --include-workspace-root=false --omit=dev --ignore-scripts \
  && npm cache clean --force
COPY --from=build /app/packages/seatmap/dist packages/seatmap/dist
COPY --from=build /app/apps/api/dist apps/api/dist
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4000/health/live || exit 1
CMD ["node", "apps/api/dist/server.js"]

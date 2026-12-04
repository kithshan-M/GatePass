# syntax=docker/dockerfile:1
# Build context: repository root.

FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/seatmap/package.json packages/seatmap/
COPY apps/web/package.json apps/web/
RUN npm ci -w @gatepass/web -w @gatepass/seatmap --include-workspace-root=false --ignore-scripts
COPY tsconfig.base.json ./
COPY packages/seatmap packages/seatmap
COPY apps/web apps/web
RUN npm run build -w @gatepass/seatmap && npm run build -w @gatepass/web

FROM nginx:1.27-alpine AS runtime
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY apps/web/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80

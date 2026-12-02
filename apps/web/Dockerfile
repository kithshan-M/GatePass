# syntax=docker/dockerfile:1
# Build context: repository root.

FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
RUN npm ci -w @gatepass/web --include-workspace-root=false
COPY tsconfig.base.json ./
COPY apps/web apps/web
RUN npm run build -w @gatepass/web

FROM nginx:1.27-alpine AS runtime
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80

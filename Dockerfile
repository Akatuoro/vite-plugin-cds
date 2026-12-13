FROM node:24-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY test/node/package.json test/node/
RUN npm ci --no-audit --no-fund

COPY node/ node/
COPY test/node/ test/node/
RUN npm exec --workspace=node-playground -- vite build

FROM nginx:alpine
ENV PORT=3001
EXPOSE 3001
COPY test/node/default.conf.template /etc/nginx/templates/
COPY --from=build /app/test/node/dist/ /srv/

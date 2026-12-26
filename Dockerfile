# Builder includes the compiler needed when a native SQLite prebuild is unavailable.
FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/rns-lord/vendor/lord-ts
COPY vendor/lord-ts/ ./
RUN npm ci --omit=dev --no-audit --no-fund
# LORD.ts declares Handlebars but the game does not import it. Exclude this
# unused dependency from the runtime image while upstream's lock is vulnerable.
RUN rm -rf node_modules/handlebars

FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
WORKDIR /opt/rns-lord
COPY --from=build /opt/rns-lord/vendor/lord-ts ./vendor/lord-ts
COPY igm ./vendor/lord-ts/igm
COPY src ./src
COPY pages ./pages
ENV LORD_RUNTIME_DIR=/data/state \
    RNS_LORD_SOCKET=/data/bridge.sock \
    NODE_ENV=production
CMD ["/opt/rns-lord/vendor/lord-ts/node_modules/.bin/tsx", "/opt/rns-lord/src/bridge.ts"]

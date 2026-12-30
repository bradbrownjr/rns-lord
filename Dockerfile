# Builder includes the compiler needed when a native SQLite prebuild is unavailable.
FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/rns-lord/vendor/lord-ts
COPY vendor/lord-ts/ ./
RUN npm ci --omit=dev --no-audit --no-fund
# LORD.ts declares Handlebars but the game does not import it. Exclude this
# unused dependency from the runtime image while upstream's lock is vulnerable.
RUN rm -rf node_modules/handlebars

FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /opt/rns-lord
COPY --from=build /opt/rns-lord/vendor/lord-ts ./vendor/lord-ts
COPY src ./src
COPY pages ./pages
ENV LORD_RUNTIME_DIR=/data/state \
    RNS_LORD_SOCKET=/data/bridge.sock \
    NODE_ENV=production
# Run as nobody (65534), the owner deploy.sh gives the /data volume.
USER 65534:65534
CMD ["/opt/rns-lord/vendor/lord-ts/node_modules/.bin/tsx", "/opt/rns-lord/src/bridge.ts"]

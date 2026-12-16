# fairyground with its server and a native Fairy-Stockfish, in hosted mode:
# the server only runs the bundled engine (see FAIRYGROUND_HOSTED in
# src/js/server.js). Serves on port 7860, e.g. for a Docker host.
#   docker build -t fairyground . && docker run -p 7860:7860 fairyground

FROM debian:bookworm-slim AS engine
ARG FAIRY_STOCKFISH_COMMIT=4779441312a5ddfbee5e340ce46a6b95d23cd421
RUN apt-get update \
  && apt-get install -y --no-install-recommends g++ make git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN git clone https://github.com/fairy-stockfish/Fairy-Stockfish.git /fs \
  && git -C /fs checkout "$FAIRY_STOCKFISH_COMMIT"
RUN case "$(uname -m)" in aarch64|arm64) ARCH=armv8 ;; *) ARCH=x86-64-modern ;; esac \
  && make -C /fs/src -j"$(nproc)" build ARCH="$ARCH" largeboards=yes all=yes \
  && strip /fs/src/stockfish

FROM node:22-bookworm-slim AS site
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
  PORT=7860 \
  FAIRYGROUND_HOSTED=1 \
  FAIRYGROUND_ENGINE=/app/engine/fairy-stockfish \
  FAIRYGROUND_VARIANTS=/app/public/builtin-variants.ini
WORKDIR /app
COPY --from=engine /fs/src/stockfish /app/engine/fairy-stockfish
COPY --from=site /src/node_modules /app/node_modules
COPY --from=site /src/public /app/public
COPY --from=site /src/server.js /app/server.js
USER node
EXPOSE 7860
CMD ["node", "server.js"]

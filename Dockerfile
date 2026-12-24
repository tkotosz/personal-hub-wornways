# wornways: the Wornways CLI (from its public repository, at a pinned release) and this service,
# in one image: the same image serves GraphQL, runs the migrations and the worker that renders.

# --- The Wornways CLI, built from the release tag (engine and CLI only, not the web app) ---
ARG WORNWAYS_TAG=v0.15.0
FROM node:26.15.0-alpine AS wornways
ARG WORNWAYS_TAG
RUN apk add --no-cache git
WORKDIR /opt/wornways
RUN git clone --depth 1 --branch "$WORNWAYS_TAG" https://github.com/tkotosz/wornways.git . \
 && rm -rf .git apps/web
# The root workspace list names apps/web, which is removed: only the engine and the CLI are kept.
RUN node -e "const f='package.json',p=JSON.parse(require('fs').readFileSync(f));p.workspaces=['packages/engine','apps/cli'];require('fs').writeFileSync(f,JSON.stringify(p,null,2))" \
 && npm install --no-audit --no-fund --ignore-scripts=false \
 && npx tsc -b \
 && npm prune --omit=dev --no-audit --no-fund \
 && node apps/cli/dist/main.js --help > /dev/null

# --- What every stage runs on: Node, ffmpeg (the CLI encodes with it), `script` (a terminal for
# the CLI, so it prints its progress), the CLI ---
FROM node:26.15.0-alpine AS base
RUN apk add --no-cache ffmpeg util-linux-misc
COPY --from=wornways /opt/wornways /opt/wornways
RUN ln -s /opt/wornways/apps/cli/dist/main.js /usr/local/bin/wornways && chmod +x /opt/wornways/apps/cli/dist/main.js
ARG WORNWAYS_TAG
ENV WORNWAYS_DIR=/opt/wornways WORNWAYS_TAG=$WORNWAYS_TAG NODE_ENV=production
WORKDIR /app

# Tests and type checks: the source is mounted, dependencies include the dev tools.
FROM base AS dev
ENV NODE_ENV=development

FROM base AS prod
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY schema ./schema
COPY mcp-tools ./mcp-tools
COPY migrations ./migrations
RUN mkdir -p /cache /tmp && chown node:node /cache
USER node
EXPOSE 8080
HEALTHCHECK --interval=5s --retries=20 CMD wget -q -O /dev/null http://127.0.0.1:8080/health || exit 1
CMD ["node", "src/server.ts"]

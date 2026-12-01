# ArcRail kit-app for an always-on host. One public port: the key gate. Testnet only.
# Build context: the repo root, or kit-server/ on branch mvp/kit-app (same layout). See kit-app/scripts/publish-render.mjs.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm --prefix kit-app run build

FROM node:24-slim
WORKDIR /app/kit-app
ENV NODE_ENV=production ARC_DATA_DIR=/data ARC_BEHIND_GATE=1
COPY --from=build /app/node_modules /app/node_modules
COPY --from=build /app/kit-app/.output ./.output
COPY --from=build /app/kit-app/src/contracts/built.json ./src/contracts/built.json
COPY --from=build /app/kit-app/scripts/cloud-start.mjs ./scripts/cloud-start.mjs
COPY --from=build /app/scripts/test-link.ts /app/scripts/test-link.ts
COPY --from=build /app/src/lib/arcrail/tunnelgate.ts /app/src/lib/arcrail/tunnelgate.ts
RUN mkdir -p /data && chown -R node:node /data /app
USER node
EXPOSE 8080
CMD ["node", "scripts/cloud-start.mjs"]

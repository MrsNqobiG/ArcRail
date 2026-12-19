# ArcRail desk + merchant app for an always-on host. One public port: the key gate. Testnet only.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production ARC_DATA_DIR=/data ARC_INSTANCE=cloud ARC_SIGNER_HOME=1
COPY --from=build /app/.output ./.output
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/migrations ./migrations
COPY --from=build /app/scripts/cloud-start.mjs /app/scripts/test-link.ts ./scripts/
COPY --from=build /app/src/lib/arcrail/tunnelgate.ts ./src/lib/arcrail/tunnelgate.ts
RUN mkdir -p /data && chown -R node:node /data /app
USER node
EXPOSE 8080
CMD ["node", "scripts/cloud-start.mjs"]

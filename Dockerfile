FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/cli/package.json packages/cli/
RUN npm ci
# Owned by node, so files only their owner may read (cloned with umask 077) don't stop the server from starting.
COPY --chown=node:node . .
RUN npm run build && npm prune --omit=dev && mkdir -p data && chown node data
USER node
ENV RELAY_HOST=0.0.0.0 PORT=7788 NODE_ENV=production
EXPOSE 7788
CMD ["node", "apps/server/src/index.ts"]

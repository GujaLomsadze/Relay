FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/cli/package.json packages/cli/
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev && mkdir -p data && chown node data
USER node
ENV RELAY_HOST=0.0.0.0 PORT=7777 NODE_ENV=production
EXPOSE 7777
CMD ["node", "apps/server/src/index.ts"]

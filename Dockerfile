FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# The server has no runtime dependencies: Node runs the TypeScript directly.
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data PORT=8080
COPY package.json ./
COPY --from=build /app/dist ./dist
COPY src/server ./src/server
COPY src/shared ./src/shared
RUN mkdir /data && chown node:node /data
USER node
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD ["node", "src/server/health.ts"]
CMD ["node", "src/server/main.ts"]

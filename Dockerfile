FROM oven/bun:1.1-alpine AS deps
WORKDIR /app
COPY package.json ./
FROM oven/bun:1.1-alpine
WORKDIR /app
ENV NODE_ENV=production HARNESS_DATA_DIR=/data
COPY --from=deps /app ./
COPY app ./app
COPY packages/harness-core ./packages/harness-core
RUN mkdir -p /data
EXPOSE 3000
CMD ["bun", "app/server.ts"]

FROM node:24-bookworm-slim AS web
WORKDIR /src
COPY package*.json tsconfig.json ./
RUN npm ci
COPY web ./web
COPY deploy ./deploy
RUN npm run build
FROM node:24-bookworm-slim
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY --from=web /src/web/dist ./web/dist
COPY server ./server
COPY LICENSE README.md ./
USER node
ENV NODE_ENV=production PORT=8096 ROOMS_DB=/data/rooms.sqlite NODE_OPTIONS=--max-old-space-size=96
EXPOSE 8096
HEALTHCHECK --interval=30s --timeout=5s CMD ["node","server/main.mjs","--healthcheck"]
CMD ["node","server/main.mjs"]

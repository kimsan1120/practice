FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
# The app starts a separate, locked-down container for each compile.
COPY --from=docker:29-cli /usr/local/bin/docker /usr/local/bin/docker
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared
ENV NODE_ENV=production HOST=0.0.0.0 PORT=47318 DATA_DIR=/data
EXPOSE 47318
CMD ["node", "--import", "tsx", "server/index.ts"]

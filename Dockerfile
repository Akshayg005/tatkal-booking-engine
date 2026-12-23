FROM node:24.24.0-trixie-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev
COPY src ./src
USER node
CMD ["node", "src/server.ts"]

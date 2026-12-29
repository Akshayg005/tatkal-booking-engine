# The digest makes sure we always build on exactly the image we tested.
FROM node:24.24.0-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev
COPY migrations ./migrations
COPY demo ./demo
COPY src ./src
COPY simulated ./simulated
USER node
CMD ["node", "src/server.ts"]

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && apt-get clean
WORKDIR /app
COPY package*.json ./
# TypeScript checks tests during the build, so Vitest must be installed here.
RUN npm ci --include=dev
COPY . .
RUN npm run build && npm prune --omit=dev --ignore-scripts
USER node
EXPOSE 10000
CMD ["sh","-c","./node_modules/.bin/prisma migrate deploy && exec node dist/src/server.js"]

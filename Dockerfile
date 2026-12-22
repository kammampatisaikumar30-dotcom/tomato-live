FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && apt-get clean
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
USER node
EXPOSE 10000
CMD ["sh","-c","./node_modules/.bin/prisma migrate deploy && exec node dist/src/server.js"]

import { build } from "./app.js";
import { env } from "./shared/env.js";
import { db } from "./shared/db.js";
import { redis } from "./shared/redis.js";

const app = await build();

await app.listen({
  port: env.PORT,
  host: "0.0.0.0",
});

console.log(`Tomato Live listening on port ${env.PORT}`);

async function shutdown() {
  // Stop accepting HTTP requests before closing shared connections.
  await app.close();
  await db.$disconnect();
  redis.disconnect();
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

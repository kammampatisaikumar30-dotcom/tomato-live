import { startTracking } from "./tracking/routes.js";
import { startDispatch } from "./dispatch/queue.js";
import { sweep } from "./riders/routes.js";
import { build } from "./app.js";
import { env } from "./shared/env.js";
import { db } from "./shared/db.js";
import { redis } from "./shared/redis.js";

const app = await build();
app.addHook("onClose", await startTracking());
app.addHook("onClose", startDispatch());
const cleaner = setInterval(
  () => sweep().catch(() => console.error("Location sweep failed")),
  10000,
);
app.addHook("onClose", async () => {
  clearInterval(cleaner);
});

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

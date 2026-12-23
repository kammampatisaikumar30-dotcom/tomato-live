import { createHash } from "node:crypto";
import { redis } from "./redis.js";
// Keep email addresses out of Redis keys. One Lua operation attaches the expiry
// before another instance can increment the same counter or a process can exit.
export async function limit(route: "login" | "support", identity: string) {
  const key =
    "limit:" +
    route +
    ":" +
    createHash("sha256").update(identity).digest("hex");
  const count = Number(
    await redis.eval(
      `local n=redis.call('INCR',KEYS[1])
 if n==1 then redis.call('EXPIRE',KEYS[1],60) end
 return n`,
      1,
      key,
    ),
  );
  if (count > (route === "login" ? 10 : 20))
    throw Object.assign(new Error("Rate limit exceeded"), {
      statusCode: 429,
      code: "RATE_LIMITED",
    });
}

import assert from "node:assert/strict";
import { nearby, ping, sweep, position } from "../src/riders/routes.js";
import { redis } from "../src/shared/redis.js";
import { randomUUID } from "node:crypto";
const a = randomUUID(),
  b = randomUUID(),
  p = { lat: 15, lng: 78 };
try {
  await ping(b, { ...p, lat: 15.01 });
  await ping(a, p);
  assert.deepEqual(
    (await nearby(p)).filter((x) => x === a || x === b),
    [a, b],
  );
  await redis.zadd("seen", Date.now() - 60001, a);
  assert.ok(!(await nearby(p)).includes(a));
  assert.equal(await position(a), null);
  await sweep();
  assert.equal((await redis.geopos("geo", a))[0], null);
  assert.ok(await position(b));
  console.log("PASS GEO distance order, silence filter and atomic sweep");
} finally {
  await redis.zrem("seen", a, b);
  await redis.zrem("geo", a, b);
  redis.disconnect();
}

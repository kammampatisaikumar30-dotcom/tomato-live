import type { App } from "../app.js";
import { auth, fail } from "../auth/routes.js";
import { secured } from "../orders/routes.js";
import { redis } from "../shared/redis.js";
import { idParamsSchema, locationSchema } from "../shared/schemas.js";
import { env } from "../shared/env.js";
export type Point = { lat: number; lng: number };
export const cutoff = () => Date.now() - 60000;
export async function ping(id: string, p: Point) {
  // Publish only after both indexes have been updated as a single Redis transaction.
  const result = await redis
    .multi()
    .geoadd("geo", p.lng, p.lat, id)
    .zadd("seen", Date.now(), id)
    .publish("locations", JSON.stringify({ id, ...p }))
    .exec();
  if (!result || result.some(([err]) => err)) fail(503, "LOCATION_UNAVAILABLE");
}
export async function position(id: string) {
  const [coords, seen] = await Promise.all([
    redis.geopos("geo", id),
    redis.zscore("seen", id),
  ]);
  const pos = coords[0];
  return pos && Number(seen) > cutoff()
    ? { lng: Number(pos[0]), lat: Number(pos[1]) }
    : null;
}
export async function nearby(p: Point) {
  const ids = (await redis.geosearch(
    "geo",
    "FROMLONLAT",
    p.lng,
    p.lat,
    "BYRADIUS",
    env.RADIUS_KM,
    "km",
    "ASC",
  )) as string[];
  if (!ids.length) return [];
  // A delayed sweeper must never extend a rider's availability.
  const times = await redis.zmscore("seen", ...ids);
  return ids.filter((_, i) => Number(times[i]) > cutoff());
}
export function sweep() {
  // Lua prevents a fresh ping from being deleted between detection and removal.
  return redis.eval(
    `local ids=redis.call('ZRANGEBYSCORE',KEYS[1],'-inf',ARGV[1],'LIMIT',0,500)
 if #ids>0 then
 redis.call('ZREM',KEYS[1],unpack(ids))
 redis.call('ZREM',KEYS[2],unpack(ids))
 end
 return #ids`,
    2,
    "seen",
    "geo",
    cutoff(),
  );
}
export function riders(app: App) {
  app.post(
    "/api/riders/:id/location",
    { schema: { ...secured, params: idParamsSchema, body: locationSchema } },
    async (req) => {
      const user = await auth(req, "rider");
      if (user.sub !== req.params.id) fail(403, "FORBIDDEN");
      await ping(user.sub, req.body);
      return { ok: true };
    },
  );
}

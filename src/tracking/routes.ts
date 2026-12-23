import type { App } from "../app.js";
import { db } from "../shared/db.js";
import { redis } from "../shared/redis.js";
import { auth, fail } from "../auth/routes.js";
import { idParamsSchema } from "../shared/schemas.js";
import { position, type Point } from "../riders/routes.js";
import { secured, view } from "../orders/routes.js";

type Listener = (p?: Point) => void;
// Share one Redis subscription across clients and route pings only to interested streams.
const channels = new Map<string, Set<Listener>>();
function listen(key: string, fn: Listener) {
  const set = channels.get(key) ?? new Set();
  channels.set(key, set);
  set.add(fn);
  return () => {
    set.delete(fn);
    if (!set.size) channels.delete(key);
  };
}
export async function startTracking() {
  const sub = redis.duplicate();
  sub.on("message", (channel, data) => {
    if (channel === "status") {
      channels.get(data)?.forEach((fn) => fn());
      return;
    }
    const p = JSON.parse(data);
    channels
      .get("rider:" + p.id)
      ?.forEach((fn) => fn({ lat: p.lat, lng: p.lng }));
  });
  await sub.subscribe("status", "locations");
  return async () => {
    sub.disconnect();
  };
}
export async function changed(id: string) {
  // Publish only committed state. Never roll back a successful request on a notification failure.
  if (redis.status !== "wait")
    await redis
      .publish("status", id)
      .catch(() => console.error("Tracking update missed"));
}
export function km(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) *
      Math.cos(b.lat * rad) *
      Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
}
async function find(id: string, customerId: string) {
  return (
    (await db.order.findFirst({
      where: { id, customerId },
      include: { restaurant: { select: { lat: true, lng: true } } },
    })) ?? fail(404, "NOT_FOUND")
  );
}
export function eta(o: Awaited<ReturnType<typeof find>>, rider: Point | null) {
  if (["CANCELLED", "DELIVERED"].includes(o.status)) return 0;
  const pickup = { lat: o.restaurant.lat!, lng: o.restaurant.lng! },
    drop = { lat: o.deliveryLat, lng: o.deliveryLng };
  const prep = ["PLACED", "ACCEPTED"].includes(o.status)
    ? Math.max(0, 900 - (Date.now() - o.createdAt.getTime()) / 1000)
    : 0;
  const distance =
    o.status === "PICKED_UP"
      ? km(rider ?? pickup, drop)
      : km(pickup, drop) + (rider ? km(rider, pickup) : 0);
  // Approximate road detours by 1.3 and assume an urban speed of 24 km/h.
  return Math.ceil(prep + (distance * 1.3 * 3600) / 24);
}
export function tracking(app: App) {
  app.get(
    "/api/orders/:id/track",
    {
      schema: {
        ...secured,
        params: idParamsSchema,
        produces: ["text/event-stream"],
      },
    },
    async (req, reply) => {
      const { sub } = await auth(req, "customer");
      const { id } = req.params;
      let order = await find(id, sub);
      reply.hijack();
      const out = reply.raw;
      out.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      });
      let unbind: () => void = () => {};
      const write = (s: string) => {
        // Disconnect a stalled client rather than buffer unbounded pings.
        if (!out.destroyed && !out.writableEnded && !out.write(s)) out.end();
      };
      function send(event: string, p: Point | null) {
        const data = {
          ...view(order),
          rider_location: p,
          eta_seconds: eta(order, p),
        };
        write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n");
      }
      let chain = Promise.resolve();
      function refresh(event: string) {
        // Serialize snapshot and updates so a slow lookup cannot overwrite newer status.
        chain = chain
          .then(async () => {
            unbind();
            order = await find(id, sub);
            const done = ["CANCELLED", "DELIVERED"].includes(order.status);
            const p =
              order.riderId && !done ? await position(order.riderId) : null;
            if (out.destroyed || out.writableEnded) return;
            send(event, p);
            if (done) {
              out.end();
              return;
            }
            if (order.riderId)
              unbind = listen("rider:" + order.riderId, (point) =>
                send("location", point ?? null),
              );
          })
          .catch(() => out.end())
          .then(() => {});
      }
      const off = listen(id, () => refresh("status"));
      const timer = setInterval(() => write(": heartbeat\n\n"), 15000);
      out.once("close", () => {
        clearInterval(timer);
        off();
        unbind();
      });
      refresh("snapshot");
    },
  );
}

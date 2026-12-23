import { it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "../src/shared/db.js";
import { redis } from "../src/shared/redis.js";
import { dispatch, accept } from "../src/dispatch/service.js";
import { enqueue, startDispatch } from "../src/dispatch/queue.js";
import { ping } from "../src/riders/routes.js";
import { setTimeout as wait } from "node:timers/promises";
// Require a dedicated local DB and queue. Never change evaluation data during fixture cleanup.
it.runIf(process.env.RUN_RACES === "1")(
  "serializes duplicate dispatch, last-slot contention, replay and timeout",
  async () => {
    for (const url of [process.env.DATABASE_URL!, process.env.REDIS_URL!])
      expect(["localhost", "127.0.0.1"]).toContain(new URL(url).hostname);
    const [r, s, c, a] = Array.from({ length: 4 }, () => randomUUID());
    const p = { lat: -24, lng: 134 };
    await db.actor.createMany({
      data: [
        { id: r, role: "rider" },
        { id: s, role: "rider" },
        { id: c, role: "customer" },
        { id: a, role: "restaurant", ...p },
      ],
    });
    const ids = Array.from({ length: 4 }, () => randomUUID());
    const [x, y, z, w] = ids;
    const where = { orderId: { in: ids } };
    let stop: (() => Promise<void>) | undefined;
    try {
      await db.order.createMany({
        data: ids.map((id) => ({
          id,
          restaurantId: a,
          customerId: c,
          deliveryLat: 1,
          deliveryLng: 1,
          items: [],
          total: 10,
          idempotencyKey: id,
          requestHash: id,
          paid: true,
          status: "READY" as const,
        })),
      });
      await ping(r, p);
      await Promise.all([dispatch(x), dispatch(x), dispatch(x)]);
      expect(await db.offer.count({ where: { orderId: x } })).toBe(1);
      const offer = await db.offer.findFirstOrThrow({ where: { orderId: x } });
      await Promise.all([accept(r, offer.id), accept(r, offer.id)]);
      expect(await db.orderEvent.count({ where: { orderId: x } })).toBe(1);
      expect(await dispatch(y)).toBe("retry");
      await db.order.update({
        where: { id: x },
        data: { status: "DELIVERED" },
      });
      await Promise.all([dispatch(y), dispatch(z)]);
      const pending = await db.offer.findMany({
        where: { ...where, status: "PENDING" },
      });
      expect(pending).toHaveLength(1);
      const old = pending[0];
      await db.offer.update({
        where: { id: old.id },
        data: { expiresAt: new Date(0) },
      });
      await expect(accept(r, old.id)).rejects.toMatchObject({
        code: "OFFER_EXPIRED",
      });
      await ping(s, { ...p, lat: -24.001 });
      await dispatch(old.orderId);
      expect(
        await db.offer.count({
          where: { orderId: old.orderId, riderId: s, status: "PENDING" },
        }),
      ).toBe(1);
      await db.order.updateMany({
        where: { id: { in: [y, z] } },
        data: { status: "CANCELLED" },
      });
      await db.offer.updateMany({
        where: { ...where, status: "PENDING" },
        data: { status: "CANCELLED" },
      });
      stop = startDispatch();
      await enqueue(w);
      await wait(2000);
      expect(
        await db.offer.count({
          where: { orderId: w, riderId: r, status: "PENDING" },
        }),
      ).toBe(1);
      await wait(31000);
      expect(
        await db.offer.count({
          where: { orderId: w, riderId: s, status: "PENDING" },
        }),
      ).toBe(1);
      // Race a stale offer against its successor. Only the second rider may win.
      const history = await db.offer.findMany({
        where: { orderId: w },
        orderBy: { createdAt: "asc" },
      });
      expect(history).toHaveLength(2);
      const outcomes = await Promise.allSettled([
        accept(r, history[0].id),
        accept(s, history[1].id),
      ]);
      expect(outcomes[0]).toMatchObject({
        status: "rejected",
        reason: { code: "OFFER_EXPIRED" },
      });
      expect(outcomes[1]).toMatchObject({
        status: "fulfilled",
        value: { riderId: s },
      });
      expect(
        await db.orderEvent.count({
          where: { orderId: w, eventType: "RIDER_ASSIGNED" },
        }),
      ).toBe(1);
    } finally {
      await stop?.();
      await db.offer.deleteMany({ where });
      await db.orderEvent.deleteMany({ where });
      await db.order.deleteMany({ where: { id: { in: ids } } });
      await db.actor.deleteMany({ where: { id: { in: [r, s, c, a] } } });
      await redis.zrem("geo", r, s);
      await redis.zrem("seen", r, s);
      redis.disconnect();
      await db.$disconnect();
    }
  },
  50000,
);

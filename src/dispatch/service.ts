import { randomUUID } from "node:crypto";
import { db } from "../shared/db.js";
import { redis } from "../shared/redis.js";
import { nearby, cutoff } from "../riders/routes.js";
import { fail } from "../auth/routes.js";

export async function dispatch(id: string) {
  const source = await db.order.findFirst({
    where: { id, status: "READY", riderId: null },
    select: { restaurant: { select: { lat: true, lng: true } } },
  });
  if (!source) return;
  const { lat, lng } = source.restaurant;
  if (lat === null || lng === null) return "retry";
  const ids = await nearby({ lat, lng });
  if (!ids.length) return "retry";
  return db.$transaction(
    async (tx) => {
      // Every writer takes the order lock first. Duplicate jobs must recheck READY after waiting.
      const [order] = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM orders WHERE id=${id}::uuid AND status='READY' AND rider_id IS NULL FOR UPDATE`;
      if (!order) return;
      await tx.$executeRaw`UPDATE offers SET status='EXPIRED',updated_at=now() WHERE order_id=${id}::uuid AND status='PENDING' AND expires_at<=clock_timestamp()`;
      if (await tx.offer.count({ where: { orderId: id, status: "PENDING" } }))
        return;
      // Rank fresh candidates by distance. After a timeout, try unoffered riders first,
      // then the least recently tried. Skip full riders before taking any locks.
      const candidates = await tx.$queryRaw<{ id: string }[]>`
 SELECT a.id FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) WITH ORDINALITY AS g(rid,rank)
 JOIN actors a ON a.id=g.rid::uuid
 WHERE a.role='rider' AND a.capacity >
 (SELECT count(*) FROM orders WHERE rider_id=a.id AND status IN ('READY','PICKED_UP'))+
 (SELECT count(*) FROM offers WHERE rider_id=a.id AND status='PENDING')
 ORDER BY (SELECT max(created_at) FROM offers WHERE order_id=${id}::uuid AND rider_id=a.id) ASC NULLS FIRST,g.rank`;
      for (const rider of candidates) {
        // Serialize reservations for different orders on the same rider. Only lock one rider per transaction.
        const [actor] = await tx.$queryRaw<
          { capacity: number }[]
        >`SELECT capacity FROM actors WHERE id=${rider.id}::uuid FOR UPDATE`;
        // A fresh statement after acquiring the lock sees the previous worker's committed reservation.
        // Count both categories in one snapshot so an acceptance cannot fall between two counts.
        const [row] = await tx.$queryRaw<{ used: number }[]>`SELECT
 ((SELECT count(*) FROM orders WHERE rider_id=${rider.id}::uuid AND status IN ('READY','PICKED_UP'))+
 (SELECT count(*) FROM offers WHERE rider_id=${rider.id}::uuid AND status='PENDING'))::int AS used`;
        if (
          row.used >= actor.capacity ||
          Number(await redis.zscore("seen", rider.id)) <= cutoff()
        )
          return "retry";
        const offerId = randomUUID();
        await tx.$executeRaw`INSERT INTO offers(id,order_id,rider_id,status,expires_at,updated_at)
 VALUES(${offerId}::uuid,${id}::uuid,${rider.id}::uuid,'PENDING',clock_timestamp()+interval '30 seconds',clock_timestamp())`;
        return offerId;
      }
      return "retry";
    },
    { maxWait: 10000, timeout: 10000 },
  );
}
export async function accept(riderId: string, offerId: string) {
  const offer =
    (await db.offer.findFirst({ where: { id: offerId, riderId } })) ??
    fail(404, "OFFER_NOT_FOUND");
  const id = offer.orderId;
  return db.$transaction(
    async (tx) => {
      // The shared order lock makes timeout, cancellation and acceptance mutually exclusive.
      await tx.$queryRaw`SELECT id FROM orders WHERE id=${id}::uuid FOR UPDATE`;
      // clock_timestamp checks actual time even if we waited on a lock.
      const won =
        await tx.$executeRaw`UPDATE offers SET status='ACCEPTED',updated_at=clock_timestamp()
 WHERE id=${offerId}::uuid AND rider_id=${riderId}::uuid AND status='PENDING' AND expires_at>clock_timestamp()`;
      if (!won) {
        const prior = await tx.offer.findUnique({ where: { id: offerId } });
        if (prior?.status === "ACCEPTED")
          return tx.order.findUniqueOrThrow({ where: { id } });
        fail(409, "OFFER_EXPIRED");
      }
      // The reserved slot becomes one active order in the same commit.
      const [order] = await tx.order.updateManyAndReturn({
        where: { id, status: "READY", riderId: null },
        data: { riderId },
      });
      if (!order) fail(409, "ALREADY_ASSIGNED");
      await tx.orderEvent.create({
        data: {
          orderId: id,
          eventType: "RIDER_ASSIGNED",
          metadata: { riderId },
        },
      });
      return order;
    },
    { maxWait: 10000, timeout: 10000 },
  );
}

import { changed } from "../tracking/routes.js";
import { enqueue } from "../dispatch/queue.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { App } from "../app.js";
import type { Order, OrderStatus, Role } from "../generated/prisma/client.js";
import { auth, fail } from "../auth/routes.js";
import { db } from "../shared/db.js";
import { locationSchema, idParamsSchema } from "../shared/schemas.js";

export const secured = { security: [{ bearer: [] }] };
const item = z.strictObject({
  name: z.string().trim().min(1).max(120),
  quantity: z.int().positive().max(100),
  price: z.int().positive().max(10000000),
});
const body = z.strictObject({
  restaurant_id: z.uuid(),
  delivery_location: locationSchema,
  items: z.array(item).min(1).max(100),
});
export function view(o: Order) {
  return {
    id: o.id,
    status: o.status,
    total: o.total,
    paid: o.paid,
    restaurant_id: o.restaurantId,
    rider_id: o.riderId,
    items: o.items,
    delivery_location: { lat: o.deliveryLat, lng: o.deliveryLng },
  };
}
function authorize(o: Order, u: { role: Role; sub: string }) {
  // Only parties to this order can read it or attempt a transition.
  if (
    u.role !== "admin" &&
    { customer: o.customerId, rider: o.riderId, restaurant: o.restaurantId }[
      u.role
    ] !== u.sub
  )
    fail(403, "FORBIDDEN");
}
export function transition(
  o: Pick<Order, "paid" | "status">,
  role: Role,
  next: OrderStatus,
) {
  if (next === "CANCELLED") {
    if (role === "rider") fail(403, "FORBIDDEN");
    if (
      !["PLACED", "ACCEPTED", "READY"].includes(o.status) ||
      (role === "customer" && o.status === "READY")
    )
      fail(409, "CANNOT_CANCEL");
    return;
  }
  if (next === "PLACED") fail(409, "INVALID_TRANSITION");
  const expected = {
    ACCEPTED: "PLACED",
    READY: "ACCEPTED",
    PICKED_UP: "READY",
    DELIVERED: "PICKED_UP",
  }[next];
  if (role !== (["ACCEPTED", "READY"].includes(next) ? "restaurant" : "rider"))
    fail(403, "FORBIDDEN");
  if (o.status !== expected) fail(409, "INVALID_TRANSITION");
  if (next === "ACCEPTED" && !o.paid) fail(409, "PAYMENT_REQUIRED");
}
export function orders(app: App) {
  app.post(
    "/api/orders",
    {
      schema: {
        ...secured,
        headers: z.object({
          "idempotency-key": z.string().trim().min(1).max(128),
        }),
        body,
      },
    },
    async (req) => {
      const { sub: customerId } = await auth(req, "customer");
      const idempotencyKey = req.headers["idempotency-key"];
      const {
        restaurant_id: restaurantId,
        items,
        delivery_location: p,
      } = req.body;
      const total = items.reduce((sum, i) => sum + i.price * i.quantity, 0);
      if (total > 2147483647) fail(400, "TOTAL_TOO_LARGE");
      // Zod reconstructs fields in schema order, so JSON key ordering is immaterial.
      const requestHash = createHash("sha256")
        .update(JSON.stringify(req.body))
        .digest("hex");
      if (
        !(await db.actor.count({
          where: { id: restaurantId, role: "restaurant" },
        }))
      )
        fail(404, "RESTAURANT_NOT_FOUND");
      try {
        // The unique key arbitrates parallel creates. The initial event commits with the winner.
        return view(
          await db.order.create({
            data: {
              customerId,
              restaurantId,
              items,
              total,
              deliveryLat: p.lat,
              deliveryLng: p.lng,
              idempotencyKey,
              requestHash,
              events: { create: { eventType: "PLACED" } },
            },
          }),
        );
      } catch (e) {
        if (!(e instanceof Error && "code" in e && e.code === "P2002")) throw e;
        const prior = await db.order.findUniqueOrThrow({
          where: { customerId_idempotencyKey: { customerId, idempotencyKey } },
        });
        if (prior.requestHash !== requestHash)
          fail(409, "IDEMPOTENCY_CONFLICT");
        return view(prior);
      }
    },
  );
  app.get(
    "/api/orders/:id",
    { schema: { ...secured, params: idParamsSchema } },
    async (req) => {
      const user = await auth(req);
      const o =
        (await db.order.findUnique({ where: req.params })) ??
        fail(404, "NOT_FOUND");
      authorize(o, user);
      return view(o);
    },
  );
  app.post(
    "/api/orders/:id/status",
    {
      schema: {
        ...secured,
        params: idParamsSchema,
        body: z.strictObject({
          status: z.enum([
            "PLACED",
            "ACCEPTED",
            "READY",
            "PICKED_UP",
            "DELIVERED",
            "CANCELLED",
          ]),
        }),
      },
    },
    async (req) => {
      const user = await auth(req);
      const { id } = req.params,
        status = req.body.status;
      const result = await db.$transaction(async (tx) => {
        // Lock the order first, like dispatch and acceptance, so cancellation closes all reservations.
        await tx.$queryRaw`SELECT id FROM orders WHERE id=${id}::uuid FOR UPDATE`;
        const o =
          (await tx.order.findUnique({ where: { id } })) ??
          fail(404, "NOT_FOUND");
        authorize(o, user);
        transition(o, user.role, status);
        const cancelled = status === "CANCELLED";
        const [updated] = await tx.order.updateManyAndReturn({
          where: { id, status: o.status },
          data: { status, ...(cancelled ? { riderId: null } : {}) },
        });
        if (!updated) fail(409, "INVALID_TRANSITION");
        if (cancelled)
          await tx.offer.updateMany({
            where: { orderId: id, status: { in: ["PENDING", "ACCEPTED"] } },
            data: { status: "CANCELLED" },
          });
        await tx.orderEvent.create({
          data: { orderId: id, eventType: status },
        });
        return updated;
      });
      if (result.status === "READY") await enqueue(result.id);
      await changed(result.id);
      return view(result);
    },
  );
}

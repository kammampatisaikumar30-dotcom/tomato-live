import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { App } from "../app.js";
import { db } from "../shared/db.js";
import { env } from "../shared/env.js";
import { fail } from "../auth/routes.js";
const event = z.strictObject({
  id: z.string().min(1).max(160),
  type: z.literal("payment.succeeded"),
  data: z.strictObject({
    order_id: z.uuid(),
    amount: z.int().positive().max(2147483647),
  }),
});
export function verify(raw: Buffer, signature: string, secret: string) {
  const match = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/i.exec(signature);
  if (!match) fail(401, "INVALID_SIGNATURE");
  // Compare equal-length bytes in constant time. Re-serializing JSON would change the signature.
  const digest = createHmac("sha256", secret)
    .update(match[1] + ".")
    .update(raw)
    .digest();
  if (!timingSafeEqual(digest, Buffer.from(match[2], "hex")))
    fail(401, "INVALID_SIGNATURE");
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(match[1])) > 300)
    fail(400, "STALE_SIGNATURE");
}
export function payments(app: App) {
  // Scope raw body parsing to the webhook, keeping Fastify's normal parser everywhere else.
  app.register(async (scope) => {
    scope.addContentTypeParser(
      "application/json",
      { parseAs: "buffer" },
      (req, raw, done) => {
        try {
          verify(
            Buffer.from(raw),
            String(req.headers["x-signature"] ?? ""),
            env.PAYMENT_WEBHOOK_SECRET,
          );
          done(null, JSON.parse(raw.toString("utf8")));
        } catch (e) {
          done(
            e instanceof SyntaxError
              ? Object.assign(e, { statusCode: 400 })
              : (e as Error),
          );
        }
      },
    );
    scope
      .withTypeProvider<import("fastify-type-provider-zod").ZodTypeProvider>()
      .post(
        "/api/payments/webhook",
        {
          schema: {
            body: event,
            headers: z.object({ "x-signature": z.string() }),
          },
        },
        async (req) => {
          const {
            id,
            type,
            data: { order_id: orderId, amount },
          } = req.body;
          return db.$transaction(async (tx) => {
            // Lock first so a competing cancellation or payment sees a single committed outcome.
            await tx.$queryRaw`SELECT id FROM orders WHERE id=${orderId}::uuid FOR UPDATE`;
            const o =
              (await tx.order.findUnique({ where: { id: orderId } })) ??
              fail(404, "NOT_FOUND");
            if (o.total !== amount) fail(400, "AMOUNT_MISMATCH");
            // The event key and payment change commit together. A replay cannot credit twice.
            const inserted = await tx.paymentEvent.createMany({
              data: [{ id, orderId, amount, eventType: type }],
              skipDuplicates: true,
            });
            if (!inserted.count) return { duplicate: true };
            if (o.status === "CANCELLED") fail(409, "CANCELLED");
            if (!o.paid)
              await tx.order.update({
                where: { id: orderId },
                data: {
                  paid: true,
                  events: { create: { eventType: "PAYMENT_SUCCEEDED" } },
                },
              });
            return { duplicate: false };
          });
        },
      );
  });
}

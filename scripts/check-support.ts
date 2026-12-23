import { api, actors } from "./api.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const near = { lat: 12, lng: 74 };
const {
  customers: [c, x],
  restaurants: [r],
} = await actors(0, near);
const o = await api(
  "/api/orders",
  c,
  {
    restaurant_id: r.id,
    delivery_location: near,
    items: [{ name: "Rice", quantity: 1, price: 100 }],
  },
  { "idempotency-key": randomUUID() },
);
for (const question of ["Where is my order?", "Why is it late?"]) {
  const body = { order_id: o.id, question };
  await api("/api/support/ask", x, body, {}, 404);
  const result = await api("/api/support/ask", c, body);
  assert.ok(
    result.answer.includes(o.status) &&
      result.delay_reason === "PAYMENT_PENDING",
  );
  console.log("PASS support ownership and status", result.source, result.tools);
}
await api("/api/orders/" + o.id + "/status", c, { status: "CANCELLED" });

import { it, expect } from "vitest";
import { createHmac } from "node:crypto";
import { verify } from "../src/payments/routes.js";
import { transition } from "../src/orders/routes.js";
import { build } from "../src/app.js";
it("requires the original bytes and a recent authentic signature", () => {
  const raw = Buffer.from('{ "x": 1 }'),
    now = Math.floor(Date.now() / 1000);
  const sign = (t: number) =>
    "t=" +
    t +
    ",v1=" +
    createHmac("sha256", "test")
      .update(t + ".")
      .update(raw)
      .digest("hex");
  verify(raw, sign(now), "test");
  expect(() => verify(Buffer.from('{"x":1}'), sign(now), "test")).toThrow(
    "INVALID_SIGNATURE",
  );
  expect(() => verify(raw, sign(now - 301), "test")).toThrow("STALE_SIGNATURE");
});
it("blocks forged requests before attempting to credit a payment", async () => {
  const app = await build();
  try {
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/payments/webhook",
          payload: {},
        })
      ).statusCode,
    ).toBe(401);
  } finally {
    await app.close();
  }
});
it("guards payment, roles, cancellation and terminal states", () => {
  const placed = { status: "PLACED", paid: false } as const;
  expect(() => transition(placed, "restaurant", "ACCEPTED")).toThrow(
    "PAYMENT_REQUIRED",
  );
  expect(() => transition(placed, "customer", "ACCEPTED")).toThrow("FORBIDDEN");
  expect(() => transition(placed, "restaurant", "READY")).toThrow(
    "INVALID_TRANSITION",
  );
  for (const role of ["restaurant", "admin"] as const)
    transition({ status: "READY", paid: true }, role, "CANCELLED");
  expect(() =>
    transition({ status: "READY", paid: true }, "customer", "CANCELLED"),
  ).toThrow();
  expect(() =>
    transition({ status: "PICKED_UP", paid: true }, "admin", "CANCELLED"),
  ).toThrow();
  transition({ status: "READY", paid: true }, "rider", "PICKED_UP");
  transition({ status: "PICKED_UP", paid: true }, "rider", "DELIVERED");
});

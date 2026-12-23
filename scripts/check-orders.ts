import assert from "node:assert/strict";
import { randomUUID, createHmac } from "node:crypto";
import "dotenv/config";
const base = process.env.BASE_URL;
const app = base ? null : await (await import("../src/app.js")).build(true);
const db = base ? null : (await import("../src/shared/db.js")).db;
async function api(
  path: string,
  body?: unknown,
  token?: string,
  extra: Record<string, string> = {},
  expected = 200,
) {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  const headers = {
    ...(token ? { authorization: "Bearer " + token } : {}),
    ...(payload ? { "content-type": "application/json" } : {}),
    ...extra,
  };
  const method = payload ? "POST" : "GET";
  const res = app
    ? await app.inject({ url: path, method, headers, payload })
    : await fetch(base + path, {
        method,
        headers,
        body: payload,
        signal: AbortSignal.timeout(90000),
      });
  const status = "statusCode" in res ? res.statusCode : res.status;
  const data = await res.json();
  assert.equal(status, expected, path + " " + status + " " + data?.error?.code);
  return data;
}
try {
  const near = { lat: 17.38, lng: 78.49 };
  const {
    customers: [c, other],
    restaurants: [r],
  } = await api("/api/eval/actors", {
    near,
    riders: 0,
    customers: 2,
    restaurants: 1,
    rider_capacity: 2,
  });
  const key = { "idempotency-key": randomUUID() };
  const body = {
    restaurant_id: r.id,
    delivery_location: near,
    items: [{ name: "Rice", price: 150, quantity: 2 }],
  };
  const orders = await Promise.all(
    Array.from({ length: 6 }, () => api("/api/orders", body, c.token, key)),
  );
  const o = orders[0],
    path = "/api/orders/" + o.id;
  assert.ok(o.id && o.total === 300 && orders.every((x) => x.id === o.id));
  await api(
    "/api/orders",
    { ...body, delivery_location: { ...near, lat: 18 } },
    c.token,
    key,
    409,
  );
  console.log("PASS parallel creation and conflicting key");
  const change = (status: string, expected = 200, token = r.token) =>
    api(path + "/status", { status }, token, {}, expected);
  await api(path, undefined, other.token, {}, 403);
  await change("ACCEPTED", 403, c.token);
  await change("READY", 409);
  await change("ACCEPTED", 409);
  console.log("PASS ownership, role, unpaid and illegal transition");
  const id = randomUUID();
  function pay(
    expected = 200,
    age = 0,
    secret = process.env.PAYMENT_WEBHOOK_SECRET!,
    amount = 300,
  ) {
    const raw = JSON.stringify(
      { id, type: "payment.succeeded", data: { order_id: o.id, amount } },
      null,
      2,
    );
    const t = Math.floor(Date.now() / 1000) - age;
    const sig = createHmac("sha256", secret)
      .update(t + "." + raw)
      .digest("hex");
    return api(
      "/api/payments/webhook",
      raw,
      undefined,
      { "x-signature": "t=" + t + ",v1=" + sig },
      expected,
    );
  }
  await pay(401, 0, "forged");
  await pay(400, 400);
  await pay(400, 0, undefined, 299);
  assert.equal((await api(path, undefined, c.token)).paid, false);
  const results = await Promise.all([pay(), pay()]);
  assert.deepEqual(results.map((x) => x.duplicate).sort(), [false, true]);
  assert.equal((await pay()).duplicate, true);
  console.log("PASS forged, stale, amount mismatch and parallel replay");
  await change("ACCEPTED");
  await change("READY");
  await change("CANCELLED", 409, c.token);
  await change("CANCELLED");
  await change("READY", 409);
  assert.equal((await api(path, undefined, c.token)).status, "CANCELLED");
  if (db)
    assert.deepEqual(
      (
        await db.orderEvent.findMany({
          where: { orderId: o.id },
          orderBy: { id: "asc" },
        })
      ).map((e) => e.eventType),
      ["PLACED", "PAYMENT_SUCCEEDED", "ACCEPTED", "READY", "CANCELLED"],
    );
  console.log("PASS paid transitions and cancellation");
} finally {
  await app?.close();
  await db?.$disconnect();
}

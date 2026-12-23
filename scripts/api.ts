import { createHmac, randomUUID } from "node:crypto";
import "dotenv/config";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
export const base = process.env.BASE_URL?.replace(/\/$/, "");
export type Actor = { id: string; token: string; capacity: number };
export type Point = { lat: number; lng: number };
export async function api(
  path: string,
  a?: Actor,
  body?: unknown,
  headers: Record<string, string> = {},
  expected = 200,
) {
  if (!base) throw Error("Set BASE_URL");
  const res = await fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(a ? { authorization: "Bearer " + a.token } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  });
  const json = await res.json();
  assert.equal(
    res.status,
    expected,
    path + " " + res.status + " " + json.error?.code,
  );
  return json;
}
export async function actors(
  n: number,
  near: Point,
  capacity = 2,
  restaurants = 1,
): Promise<{ riders: Actor[]; customers: Actor[]; restaurants: Actor[] }> {
  return api("/api/eval/actors", undefined, {
    riders: n,
    restaurants,
    customers: 2,
    near,
    rider_capacity: capacity,
  });
}
export const ping = (a: Actor, p: Point) =>
  api("/api/riders/" + a.id + "/location", a, p);
export const status = (id: string, a: Actor, status: string) =>
  api("/api/orders/" + id + "/status", a, { status });
export const offers = async (
  a: Actor,
): Promise<{ offer_id: string; order_id: string }[]> =>
  (await api("/api/riders/" + a.id + "/offers", a)).offers;
export const accept = (a: Actor, id: string, expected = 200) =>
  api("/api/riders/" + a.id + "/offers/" + id + "/accept", a, {}, {}, expected);
export async function place(c: Actor, r: Actor, p: Point) {
  const o = await api(
    "/api/orders",
    c,
    {
      restaurant_id: r.id,
      delivery_location: p,
      items: [{ name: "Rice", quantity: 1, price: 150 }],
    },
    { "idempotency-key": randomUUID() },
  );
  const raw = JSON.stringify({
    id: randomUUID(),
    type: "payment.succeeded",
    data: { order_id: o.id, amount: o.total },
  });
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", process.env.PAYMENT_WEBHOOK_SECRET!)
    .update(t + "." + raw)
    .digest("hex");
  await api("/api/payments/webhook", undefined, raw, {
    "x-signature": "t=" + t + ",v1=" + sig,
  });
  await status(o.id, r, "ACCEPTED");
  return o.id as string;
}
export async function pending(a: Actor, id: string) {
  for (let i = 0; i < 30; i++) {
    const offer = (await offers(a)).find((o) => o.order_id === id);
    if (offer) return offer.offer_id;
    await wait(350);
  }
  throw Error("offer missing");
}

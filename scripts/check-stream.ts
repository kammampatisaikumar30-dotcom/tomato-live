import {
  base,
  actors,
  api,
  place,
  ping,
  pending,
  accept,
  status,
} from "./api.js";
import assert from "node:assert/strict";
const near = { lat: 20 + Math.random() * 10, lng: 70 + Math.random() * 10 };
const {
  riders: [a, b],
  customers: [c, other],
  restaurants: [r],
} = await actors(2, near);
await ping(a, near);
await ping(b, { ...near, lat: near.lat + 0.01 });
const id = await place(c, r, { ...near, lat: near.lat + 0.03 });
const path = "/api/orders/" + id + "/track";
await api(path, other, undefined, {}, 404);
const res = await fetch(base + path, {
  headers: { authorization: "Bearer " + c.token },
  signal: AbortSignal.timeout(45000),
});
assert.equal(res.status, 200);
const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
let buffer = "";
async function event(name: string) {
  for (;;) {
    while (!buffer.includes("\n\n")) {
      const chunk = await reader.read();
      assert.ok(!chunk.done);
      buffer += chunk.value;
    }
    const end = buffer.indexOf("\n\n"),
      msg = buffer.slice(0, end);
    buffer = buffer.slice(end + 2);
    if (msg.startsWith("event: " + name + "\n"))
      return JSON.parse(msg.split("data: ")[1]);
  }
}
try {
  assert.equal((await event("snapshot")).status, "ACCEPTED");
  await status(id, r, "READY");
  assert.equal((await event("status")).status, "READY");
  const oid = await pending(a, id);
  await accept(a, oid);
  assert.equal((await event("status")).rider_id, a.id);
  await status(id, a, "PICKED_UP");
  const first = await event("status");
  await ping(a, { ...near, lat: near.lat + 0.02 });
  const next = await event("location");
  assert.ok(
    next.rider_location &&
      next.eta_seconds > 0 &&
      next.eta_seconds < first.eta_seconds,
  );
  await status(id, a, "DELIVERED");
  assert.equal((await event("status")).eta_seconds, 0);
  console.log(
    "PASS nearest offer, customer isolation, SSE snapshot, status, location, decreasing ETA and delivery",
  );
} finally {
  await reader.cancel();
}

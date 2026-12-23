import { actors, api, ping, place, status, offers, accept } from "./api.js";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
async function pool<T>(
  items: T[],
  parallel: number,
  fn: (item: T, i: number) => Promise<void>,
) {
  let next = 0;
  await Promise.all(
    Array.from({ length: parallel }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i], i);
      }
    }),
  );
}
const count = Number(process.env.ORDERS ?? 200);
assert.ok(Number.isInteger(count) && count > 0 && count <= 300);
const near = { lat: 25 + Math.random() * 5, lng: 72 + Math.random() * 5 };
const {
  riders,
  restaurants,
  customers: [c],
} = await actors(100, near, 2, 10);
const orderIds = new Set<string>(),
  assigned = new Map<string, string>();
let doubles = 0,
  over = 0,
  ready = 0,
  delivered = 0,
  round = 0,
  finished = false;
async function move() {
  const angle = round++ * 0.05;
  await pool(riders, 20, async (a, i) => {
    const radius = 0.001 + i * 0.00008;
    await ping(a, {
      lat: near.lat + Math.sin(angle + i) * radius,
      lng: near.lng + Math.cos(angle + i) * radius,
    });
  });
}
await move();
const start = Date.now();
let readyMs = 0;
async function create() {
  await pool(
    Array.from({ length: count }, (_, i) => i),
    12,
    async (i) => {
      const r = restaurants[i % restaurants.length];
      const id = await place(c, r, near);
      orderIds.add(id);
      await status(id, r, "READY");
      ready++;
    },
  );
  readyMs = Date.now() - start;
  console.log("READY", ready, "in", readyMs / 1000, "s");
}
async function ride() {
  // One loop per rider per round. Keep accepted orders active through the next poll
  // to check capacity across pending and accepted work before freeing slots.
  const active = new Map<string, string[]>();
  while (delivered < count && Date.now() - start < 210000) {
    await pool(riders, 12, async (a) => {
      const list = await offers(a);
      const held = active.get(a.id) ?? [];
      if (held.length + list.length > a.capacity) over++;
      const fresh: string[] = [];
      for (const offer of list) {
        const id = offer.order_id;
        if (!orderIds.has(id)) continue;
        const o = await accept(a, offer.offer_id);
        assert.equal(o.id, id);
        assert.equal(o.rider_id, a.id);
        if (assigned.has(id)) {
          doubles++;
          continue;
        }
        assigned.set(id, a.id);
        fresh.push(id);
      }
      for (const id of held) {
        await status(id, a, "PICKED_UP");
        const result = await status(id, a, "DELIVERED");
        assert.equal(result.rider_id, assigned.get(id));
        assert.equal(result.status, "DELIVERED");
        delivered++;
      }
      active.set(a.id, fresh);
    });
    console.log({ ready, assigned: assigned.size, delivered, doubles, over });
    await wait(1200);
  }
  finished = true;
}
async function movement() {
  while (!finished) {
    // Target five seconds between round starts, including request latency.
    await wait(Math.max(0, start + round * 5000 - Date.now()));
    if (!finished) await move();
  }
}
try {
  await Promise.all([create(), ride(), movement()]);
  assert.equal(orderIds.size, count);
  assert.equal(delivered, count);
  await pool([...orderIds], 10, async (id) => {
    const o = await api("/api/orders/" + id, c);
    if (o.rider_id !== assigned.get(id)) doubles++;
    assert.equal(o.status, "DELIVERED");
  });
  console.log({
    count,
    riders: riders.length,
    readyMs,
    delivered,
    doubles,
    over,
    round,
  });
  assert.ok(readyMs <= 120000 && doubles === 0 && over === 0);
  console.log("PASS simulator");
} finally {
  finished = true;
}

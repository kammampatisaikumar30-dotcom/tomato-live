import { actors, accept, offers, place, ping, pending, status } from "./api.js";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
const near = { lat: 10 + Math.random() * 3, lng: 75 + Math.random() * 3 };
const {
  riders: [a, b],
  restaurants: [r],
  customers: [c],
} = await actors(2, near);
const far = { ...near, lat: near.lat + 0.01 };
await ping(b, far);
await ping(a, near);
const start = Date.now();
const id = await place(c, r, near);
await status(id, r, "READY");
const oid = await pending(a, id);
console.log("PASS nearest rider");
await wait(31000);
const late = await accept(a, oid, 409);
assert.equal(late.error.code, "OFFER_EXPIRED");
await pending(b, id);
console.log("PASS late accept 409 and reassignment");
await status(id, r, "CANCELLED");
assert.equal((await offers(b)).length, 0);
await wait(Math.max(0, start + 62000 - Date.now()));
await ping(b, far);
const second = await place(c, r, near);
await status(second, r, "READY");
await pending(b, second);
assert.equal((await offers(a)).length, 0);
await status(second, r, "CANCELLED");
console.log(
  "PASS silent rider skipped after 60s and cancellation closes offers",
);

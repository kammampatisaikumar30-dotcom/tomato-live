import { api, actors } from "./api.js";
import { randomUUID } from "node:crypto";
const {
  customers: [c],
} = await actors(0, { lat: 12, lng: 73 });
const email = randomUUID() + "@example.com",
  password = randomUUID();
await api("/api/auth/register", undefined, {
  email,
  password,
  role: "customer",
  location: { lat: 12, lng: 73 },
});
for (let i = 1; i <= 11; i++)
  await api(
    "/api/auth/login",
    undefined,
    { email, password },
    {},
    i <= 10 ? 200 : 429,
  );
console.log("PASS login rate limit");
for (let i = 1; i <= 21; i++)
  await api(
    "/api/support/ask",
    c,
    { order_id: randomUUID(), question: "Where is my order?" },
    {},
    i <= 20 ? 404 : 429,
  );
console.log("PASS support rate limit");

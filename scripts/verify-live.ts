import { spawnSync } from "node:child_process";
import { api, actors, base } from "./api.js";
import assert from "node:assert/strict";
if (
  !base ||
  !base.startsWith("https://") ||
  !process.env.PAYMENT_WEBHOOK_SECRET
)
  throw Error("Set HTTPS BASE_URL and PAYMENT_WEBHOOK_SECRET");
async function check(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log("PASS", name);
  } catch (e) {
    console.error(
      "FAIL",
      name,
      e instanceof Error ? e.message : "unexpected error",
    );
    process.exitCode = 1;
  }
}
await check("health", async () =>
  assert.equal((await api("/health")).ok, true),
);
await check("Swagger", async () => {
  const r = await fetch(base + "/docs");
  assert.ok(r.ok && /swagger/i.test(await r.text()));
});
await check("eval actor contract", async () => {
  const a = await actors(1, { lat: 18, lng: 73 });
  assert.equal(Object.keys(a).sort().join(), "customers,restaurants,riders");
  for (const [name, list] of Object.entries(a)) {
    assert.equal(list.length, name === "customers" ? 2 : 1);
    for (const x of list) {
      assert.equal(
        Object.keys(x).sort().join(),
        name === "riders" ? "capacity,id,token" : "id,token",
      );
      assert.ok(x.id && x.token.split(".").length === 3);
    }
  }
  assert.equal(a.riders[0].capacity, 2);
});
for (const file of [
  "check-orders",
  "check-timeouts",
  "check-stream",
  "check-support",
  "check-limits",
  "simulate",
]) {
  await check(file, async () => {
    const run = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/" + file + ".ts"],
      { stdio: "inherit", env: { ...process.env, ORDERS: "300" } },
    );
    assert.equal(run.status, 0);
  });
}

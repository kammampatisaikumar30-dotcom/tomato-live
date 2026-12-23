import { it, expect } from "vitest";
import { km } from "../src/tracking/routes.js";
it("computes distance in kilometres and handles identical points", () => {
  const a = { lat: 0, lng: 0 };
  expect(km(a, a)).toBe(0);
  expect(km(a, { lat: 1, lng: 0 })).toBeCloseTo(111.195, 2);
});

import { it, expect } from "vitest";
import { classify } from "../src/support/routes.js";
it("classifies delay using timestamps, assignment and payment only", () => {
  const o = {
    createdAt: new Date(0),
    updatedAt: new Date(0),
    paid: true,
    riderId: null,
    status: "ACCEPTED" as const,
  };
  expect(classify({ ...o, paid: false })).toBe("PAYMENT_PENDING");
  expect(classify(o)).toBe("PREP_DELAY");
  expect(classify({ ...o, status: "READY" })).toBe("NO_RIDER");
  expect(classify({ ...o, status: "PICKED_UP", riderId: "test" })).toBe(
    "RIDER_DELAY",
  );
  expect(classify({ ...o, status: "DELIVERED" })).toBe("NOT_LATE");
});

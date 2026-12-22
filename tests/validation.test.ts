import { describe, expect, it } from "vitest";
import {
  locationSchema,
  actorRequestSchema,
} from "../src/shared/schemas.js";

describe("Rider location validation", () => {
  it("accepts valid coordinates", () => {
    expect(
      locationSchema.safeParse({
        lat: 17.385,
        lng: 78.4867,
      }).success
    ).toBe(true);
  });

  it("rejects unsupported latitude", () => {
    expect(
      locationSchema.safeParse({
        lat: 95,
        lng: 78,
      }).success
    ).toBe(false);
  });

  it("rejects unsupported longitude", () => {
    expect(
      locationSchema.safeParse({
        lat: 17,
        lng: 181,
      }).success
    ).toBe(false);
  });

  it("rejects missing coordinates", () => {
    expect(
      locationSchema.safeParse({ lat: 17 }).success
    ).toBe(false);
  });
});

describe("Evaluation actor contract", () => {
  const request = {
    riders: 100,
    restaurants: 10,
    customers: 300,
    near: {
      lat: 17.385,
      lng: 78.4867,
    },
    rider_capacity: 2,
  };

  it("accepts the assessment simulator workload", () => {
    expect(actorRequestSchema.safeParse(request).success)
      .toBe(true);
  });

  it("rejects negative rider counts", () => {
    expect(
      actorRequestSchema.safeParse({
        ...request,
        riders: -1,
      }).success
    ).toBe(false);
  });

  it("rejects zero capacity", () => {
    expect(
      actorRequestSchema.safeParse({
        ...request,
        rider_capacity: 0,
      }).success
    ).toBe(false);
  });

  it("rejects attempts to create admin actors", () => {
    expect(
      actorRequestSchema.safeParse({
        ...request,
        admins: 1,
      }).success
    ).toBe(false);
  });
});

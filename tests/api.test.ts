import { describe, expect, it } from "vitest";
import { build } from "../src/app.js";

describe("Tomato Live API", () => {
  it("serves Swagger UI", async () => {
    const app = await build(false);

    try {
      const response = await app.inject("/docs/");
      expect(response.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("documents the health endpoint", async () => {
    const app = await build(false);

    try {
      const response = await app.inject("/docs/json");
      expect(response.statusCode).toBe(200);
      expect(response.json().paths["/health"]).toBeDefined();
    } finally {
      await app.close();
    }
  });

  it("disables evaluation actors when hooks are off", async () => {
    const app = await build(false);

    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/eval/actors",
      });

      expect(response.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it("prevents public administrator registration", async () => {
    const app = await build(false);

    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: {
          email: "test@example.com",
          password: "example-only",
          role: "admin",
          location: { lat: 17, lng: 78 },
        },
      });

      expect(response.statusCode).toBe(400);
      expect(Object.keys(response.json().error).sort()).toEqual([
        "code",
        "details",
        "message",
      ]);
    } finally {
      await app.close();
    }
  });

  it("rejects invalid evaluation requests", async () => {
    const app = await build(true);

    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/eval/actors",
        payload: {
          riders: -1,
          restaurants: 1,
          customers: 1,
          rider_capacity: 2,
          near: { lat: 17, lng: 78 },
        },
      });

      expect(response.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it("returns consistent errors for unknown routes", async () => {
    const app = await build(false);

    try {
      const response = await app.inject("/unknown");

      expect(response.statusCode).toBe(404);
      expect(response.json().error.code).toBe("NOT_FOUND");
    } finally {
      await app.close();
    }
  });
});

it("opens API documentation from the submitted base URL", async () => {
  const app = await build(false);
  try {
    const response = await app.inject("/");
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("/docs/");
  } finally {
    await app.close();
  }
});

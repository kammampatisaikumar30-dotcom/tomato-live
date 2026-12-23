import { limit } from "../shared/limit.js";
import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import type { FastifyRequest } from "fastify";
import type { App } from "../app.js";
import type { Role } from "../generated/prisma/client.js";
import { db } from "../shared/db.js";
import { locationSchema, actorRequestSchema } from "../shared/schemas.js";

const derive = promisify(scrypt);

const credentials = z.strictObject({
  email: z.email().max(254).toLowerCase(),
  password: z.string().min(10).max(128),
});

export function fail(statusCode: number, code: string): never {
  throw Object.assign(new Error(code), { statusCode, code });
}

export async function auth(request: FastifyRequest, ...roles: Role[]) {
  // Identity must come from a verified token.
  // Request bodies and path parameters cannot establish identity.
  const user = await request
    .jwtVerify<{ sub: string; role: Role }>()
    .catch(() => fail(401, "UNAUTHORIZED"));

  if (roles.length && !roles.includes(user.role)) {
    fail(403, "FORBIDDEN");
  }

  return user;
}

export function accounts(app: App, hooks: boolean) {
  function token(actor: { id: string; role: Role }) {
    return {
      id: actor.id,
      token: app.jwt.sign(
        { sub: actor.id, role: actor.role },
        { expiresIn: "24h" },
      ),
    };
  }

  // Public registration must never grant administrator privileges.
  app.post(
    "/api/auth/register",
    {
      schema: {
        tags: ["Authentication"],
        body: credentials.extend({
          role: z.enum(["customer", "restaurant", "rider"]),
          location: locationSchema,
        }),
      },
    },
    async (request) => {
      const { email, password, role, location } = request.body;

      // Unique salts prevent identical passwords sharing stored hashes.
      const salt = randomBytes(16).toString("hex");
      const hash = (await derive(password, salt, 64)) as Buffer;

      const actor = await db.actor.create({
        data: {
          email,
          role,
          ...location,
          passwordHash: salt + "." + hash.toString("hex"),
        },
      });

      return token(actor);
    },
  );

  app.post(
    "/api/auth/login",
    {
      schema: {
        tags: ["Authentication"],
        body: credentials,
      },
    },
    async (request) => {
      await limit("login", request.body.email);
      const actor = await db.actor.findUnique({
        where: { email: request.body.email },
      });

      // Perform password derivation even for unknown accounts
      // to reduce account enumeration through response timing.
      const [salt, hash] = actor?.passwordHash?.split(".") ?? ["missing", ""];

      const candidate = (await derive(
        request.body.password,
        salt,
        64,
      )) as Buffer;

      if (
        !actor?.passwordHash ||
        !timingSafeEqual(candidate, Buffer.from(hash, "hex"))
      ) {
        fail(401, "INVALID_CREDENTIALS");
      }

      return token(actor);
    },
  );

  // Evaluation identities can only be created when explicitly enabled.
  if (!hooks) return;

  app.post(
    "/api/eval/actors",
    {
      schema: {
        tags: ["Evaluation"],
        body: actorRequestSchema,
      },
    },
    async (request) => {
      const body = request.body;

      function makeActors(count: number, role: Role) {
        return Array.from({ length: count }, () => ({
          id: randomUUID(),
          role,
          ...body.near,
          capacity: role === "rider" ? body.rider_capacity : 1,
        }));
      }

      const riders = makeActors(body.riders, "rider");
      const restaurants = makeActors(body.restaurants, "restaurant");
      const customers = makeActors(body.customers, "customer");

      // A bulk insert avoids hundreds of database round trips.
      await db.actor.createMany({
        data: [...riders, ...restaurants, ...customers],
      });

      return {
        riders: riders.map((rider) => ({
          ...token(rider),
          capacity: rider.capacity,
        })),
        restaurants: restaurants.map(token),
        customers: customers.map(token),
      };
    },
  );
}

import { support } from "./support/routes.js";
import { tracking } from "./tracking/routes.js";
import { offers } from "./dispatch/routes.js";
import { riders } from "./riders/routes.js";
import { orders } from "./orders/routes.js";
import { payments } from "./payments/routes.js";
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import swagger from "@fastify/swagger";
import swaggerUI from "@fastify/swagger-ui";
import {
  validatorCompiler,
  serializerCompiler,
  jsonSchemaTransform,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";

import { env } from "./shared/env.js";
import { db } from "./shared/db.js";
import { redis } from "./shared/redis.js";
import { accounts } from "./auth/routes.js";

export async function build(hooks = env.ENABLE_EVAL_HOOKS) {
  const app = Fastify({
    // Bound incoming payload sizes to limit memory consumption.
    bodyLimit: 65536,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(jwt, {
    secret: env.JWT_SECRET,
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: "Tomato Live API",
        description: "Order dispatch and live tracking backend",
        version: "1.1.1",
      },
      components: {
        securitySchemes: {
          bearer: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "JWT",
          },
        },
      },
    },
    transform: jsonSchemaTransform,
  });

  await app.register(swaggerUI, {
    routePrefix: "/docs",
  });

  app.setNotFoundHandler((_request, reply) => {
    return reply.code(404).send({
      error: {
        code: "NOT_FOUND",
        message: "Unknown route",
        details: null,
      },
    });
  });

  app.setErrorHandler((error, _request, reply) => {
    const err = error as Error & {
      statusCode?: number;
      code?: string;
    };

    const status = err.code === "P2002" ? 409 : (err.statusCode ?? 500);

    // Database errors and stack traces may expose internal information.
    const code =
      status >= 500
        ? "INTERNAL_ERROR"
        : err.code === "P2002"
          ? "CONFLICT"
          : (err.code ?? "INVALID_REQUEST");

    return reply.code(status).send({
      error: {
        code,
        message: status === 400 ? "Invalid request" : code,
        details: null,
      },
    });
  });

  app.get(
    "/health",
    {
      schema: {
        tags: ["System"],
        summary: "Check PostgreSQL and Redis connectivity",
      },
    },
    async (_request, reply) => {
      try {
        await Promise.all([db.$queryRaw`SELECT 1`, redis.ping()]);

        return { ok: true };
      } catch {
        return reply.code(503).send({
          error: {
            code: "SERVICE_UNAVAILABLE",
            message: "A required service is unavailable",
            details: null,
          },
        });
      }
    },
  );

  app.get("/", { schema: { hide: true } }, async (_, reply) =>
    reply.redirect("/docs/"),
  );
  accounts(app, hooks);
  orders(app);
  support(app);
  tracking(app);
  offers(app);
  riders(app);
  payments(app);

  return app;
}

export type App = Awaited<ReturnType<typeof build>>;

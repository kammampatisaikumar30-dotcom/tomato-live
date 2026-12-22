import "dotenv/config";
import { z } from "zod";

const environmentSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"])
    .default("development"),

  PORT: z.coerce.number().int().min(1).max(65535).default(3000),

  DATABASE_URL: z.url(),

  REDIS_URL: z.url(),

  // Reject weak JWT signing secrets during startup.
  JWT_SECRET: z.string().min(32),

  PAYMENT_WEBHOOK_SECRET: z.string().min(1),

  // Explicit opt-in prevents accidental exposure of evaluation actors.
  ENABLE_EVAL_HOOKS: z.enum(["true", "false"])
    .default("false")
    .transform(value => value === "true"),

  RADIUS_KM: z.coerce.number().positive().default(5),

  GROQ_API_KEY: z.string().optional(),
});

const result = environmentSchema.safeParse(process.env);

if (!result.success) {
  // Report invalid variable names without exposing their values.
  const invalidFields = result.error.issues.map(
    issue => issue.path.join(".")
  );

  throw new Error(
    `Invalid environment configuration: ${invalidFields.join(", ")}`
  );
}

export const env = result.data;

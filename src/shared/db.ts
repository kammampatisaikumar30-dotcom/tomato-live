import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";
import { env } from "./env.js";

// A shared pool avoids creating a new database connection per request.
// Keep the pool bounded because hosted databases limit connections.
const adapter = new PrismaPg({
  connectionString: env.DATABASE_URL,
  max: 10,
  connectionTimeoutMillis: 10000,
});

export const db = new PrismaClient({ adapter });

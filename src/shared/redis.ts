import { Redis } from "ioredis";
import { env } from "./env.js";

// HTTP requests should fail promptly when Redis becomes unavailable.
export const redis = new Redis(env.REDIS_URL, {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
});

// BullMQ workers require a persistent connection for blocking operations.
export function createWorkerConnection() {
  return new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
  });
}

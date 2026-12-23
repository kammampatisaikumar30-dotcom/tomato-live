import { Queue, Worker } from "bullmq";
import { db } from "../shared/db.js";
import { createWorkerConnection, redis } from "../shared/redis.js";
import { dispatch } from "./service.js";
let queue: Queue | undefined;
export async function enqueue(id: string) {
  // READY is durable. The sweeper recovers if a process dies between commit and enqueue.
  await queue
    ?.add("offer", { id }, { jobId: "offer-" + id })
    .catch(() => console.error("Dispatch enqueue failed"));
}
export function startDispatch() {
  const connection = createWorkerConnection();
  const jobs = new Queue("dispatch", {
    connection: redis,
    defaultJobOptions: {
      removeOnComplete: true,
      removeOnFail: true,
      attempts: 6,
      backoff: { type: "exponential", delay: 500 },
    },
  });
  queue = jobs;
  jobs.on("error", () => console.error("Dispatch queue unavailable"));
  const worker = new Worker(
    "dispatch",
    async (job) => {
      const id: string = job.data.id;
      const result = await dispatch(id);
      if (result === "retry") throw new Error("Awaiting capacity");
      if (result)
        await jobs.add(
          "timeout",
          { id },
          { delay: 30000, jobId: "expire-" + result },
        );
    },
    { connection, concurrency: 6 },
  );
  worker.on("error", () => console.error("Dispatch worker unavailable"));
  // Recover orphaned READY orders, expired reservations and exhausted retry jobs.
  // Expire even when all riders have gone offline. No slot is created by this update.
  async function recover() {
    await db.$executeRaw`UPDATE offers SET status='EXPIRED',updated_at=now() WHERE status='PENDING' AND expires_at<=clock_timestamp()`;
    const rows = await db.order.findMany({
      where: {
        status: "READY",
        riderId: null,
        offers: { none: { status: "PENDING" } },
      },
      select: { id: true },
    });
    if (rows.length)
      await jobs.addBulk(
        rows.map(({ id }) => ({
          name: "offer",
          data: { id },
          opts: { jobId: "offer-" + id },
        })),
      );
  }
  const timer = setInterval(
    () => recover().catch(() => console.error("Dispatch recovery failed")),
    5000,
  );
  return async () => {
    clearInterval(timer);
    await worker.close();
    await jobs.close();
    connection.disconnect();
  };
}

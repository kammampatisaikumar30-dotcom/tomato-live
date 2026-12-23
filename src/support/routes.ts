import { limit } from "../shared/limit.js";
import { z } from "zod";
import type { App } from "../app.js";
import type { Order } from "../generated/prisma/client.js";
import { auth, fail } from "../auth/routes.js";
import { db } from "../shared/db.js";
import { env } from "../shared/env.js";
import { secured } from "../orders/routes.js";
import { position } from "../riders/routes.js";
import { eta } from "../tracking/routes.js";

export function classify(
  o: Pick<Order, "status" | "paid" | "riderId" | "createdAt" | "updatedAt">,
  now = Date.now(),
) {
  if (["DELIVERED", "CANCELLED"].includes(o.status)) return "NOT_LATE";
  if (!o.paid) return "PAYMENT_PENDING";
  if (
    ["PLACED", "ACCEPTED"].includes(o.status) &&
    now - o.createdAt.getTime() > 900000
  )
    return "PREP_DELAY";
  if (o.status === "READY" && !o.riderId) return "NO_RIDER";
  if (
    o.riderId &&
    now - o.updatedAt.getTime() > (o.status === "READY" ? 600000 : 1800000)
  )
    return "RIDER_DELAY";
  return "NOT_LATE";
}
const explanations = {
  PAYMENT_PENDING:
    "Payment is still pending. The restaurant can accept once payment clears.",
  PREP_DELAY: "The order has passed its 15-minute preparation estimate.",
  NO_RIDER: "The food is ready and a rider has not yet accepted.",
  RIDER_DELAY:
    "The assigned rider has exceeded the expected time for this leg.",
  NOT_LATE: "No current delay is flagged.",
};
const tools = [
  "get_order",
  "get_order_timeline",
  "get_rider_location",
] as const;
type Tool = (typeof tools)[number];
async function choose(delay: boolean): Promise<Tool[]> {
  if (!env.GROQ_API_KEY) throw Error("No model configured");
  // Send only one of two generic prompts. User text, identities and all tool results stay local.
  const messages = [
    {
      role: "system",
      content:
        "Select tools to answer a delivery question. For delay use get_order_timeline. For location use get_rider_location. You may also request get_order.",
    },
    {
      role: "user",
      content: delay ? "Why is my order late?" : "Where is my order?",
    },
  ];
  const response = await fetch(
    "https://api.groq.com/openai/v1/chat/completions",
    {
      signal: AbortSignal.timeout(7000),
      method: "POST",
      headers: {
        Authorization: "Bearer " + env.GROQ_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "openai/gpt-oss-20b",
        temperature: 0,
        messages,
        reasoning_effort: "low",
        tool_choice: "required",
        tools: tools.map((name) => ({
          type: "function",
          function: {
            name,
            description: name.replaceAll("_", " "),
            parameters: {
              type: "object",
              properties: {},
              additionalProperties: false,
            },
          },
        })),
      }),
    },
  );
  if (!response.ok) throw Error("Provider unavailable");
  const calls = (await response.json()).choices[0].message.tool_calls;
  const names = z
    .array(z.enum(tools))
    .min(1)
    .max(6)
    .parse(calls.map((c: { function: { name: string } }) => c.function.name));
  return names;
}
export function support(app: App) {
  app.post(
    "/api/support/ask",
    {
      schema: {
        ...secured,
        body: z.strictObject({
          order_id: z.uuid(),
          question: z.string().trim().min(1).max(500),
        }),
      },
    },
    async (req) => {
      const { sub } = await auth(req, "customer");
      await limit("support", sub);
      const { order_id: id, question } = req.body;
      const where = { id, customerId: sub };
      if (!(await db.order.count({ where }))) fail(404, "NOT_FOUND");
      const delay = /late|delay|taking|why/i.test(question);
      const plan = await choose(delay).catch(() => null);
      // Tool arguments never come from the model. Check ownership before a provider call and again on read.
      const get_order = async () =>
        (await db.order.findFirst({
          where,
          include: { restaurant: { select: { lat: true, lng: true } } },
        })) ?? fail(404, "NOT_FOUND");
      const o = await get_order();
      const terminal = ["DELIVERED", "CANCELLED"].includes(o.status);
      const delay_reason = classify(o);
      const executed = new Set<Tool>(["get_order"]);
      const lines = ["Your order is " + o.status + "."];
      let eta_seconds = eta(o, null);
      const handlers = {
        get_order: async () => {},
        get_order_timeline: async () => {
          const events = await db.orderEvent.findMany({
            where: { orderId: id, order: where },
            orderBy: { id: "desc" },
            take: 1,
          });
          lines.push(explanations[delay_reason]);
          if (events.length)
            lines.push(
              "Last update: " + events[0].createdAt.toISOString() + ".",
            );
        },
        get_rider_location: async () => {
          if (terminal) return;
          const loc = o.riderId
            ? await position(o.riderId).catch(() => null)
            : null;
          eta_seconds = eta(o, loc);
          if (loc)
            lines.push(
              "Rider near " +
                loc.lat.toFixed(3) +
                ", " +
                loc.lng.toFixed(3) +
                ".",
            );
          else if (o.riderId) lines.push("Rider location unavailable.");
          else lines.push("No rider assigned yet.");
          lines.push(
            "Estimated arrival in " + Math.ceil(eta_seconds / 60) + " min.",
          );
        },
      };
      // Enforce the requested minimum even if the provider times out or omits a tool.
      const required: Tool = delay
        ? "get_order_timeline"
        : "get_rider_location";
      for (const name of [...(plan ?? []), required]) {
        if (executed.has(name)) continue;
        await handlers[name]();
        executed.add(name);
      }
      return {
        answer: lines.join(" "),
        status: o.status,
        delay_reason,
        eta_seconds,
        source: plan ? "groq" : "template",
        tools: [...executed],
      };
    },
  );
}

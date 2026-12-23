import { changed } from "../tracking/routes.js";
import type { App } from "../app.js";
import { z } from "zod";
import { auth, fail } from "../auth/routes.js";
import { secured, view } from "../orders/routes.js";
import { db } from "../shared/db.js";
import { idParamsSchema } from "../shared/schemas.js";
import { accept } from "./service.js";
export function offers(app: App) {
  app.get(
    "/api/riders/:id/offers",
    { schema: { ...secured, params: idParamsSchema } },
    async (req) => {
      const { sub } = await auth(req, "rider");
      if (sub !== req.params.id) fail(403, "FORBIDDEN");
      const offers =
        await db.$queryRaw`SELECT id AS offer_id,order_id FROM offers WHERE rider_id=${sub}::uuid AND status='PENDING' AND expires_at>clock_timestamp()`;
      return { offers };
    },
  );
  app.post(
    "/api/riders/:id/offers/:offerId/accept",
    {
      schema: {
        ...secured,
        params: idParamsSchema.extend({ offerId: z.uuid() }),
      },
    },
    async (req) => {
      const { sub } = await auth(req, "rider");
      if (sub !== req.params.id) fail(403, "FORBIDDEN");
      const order = await accept(sub, req.params.offerId);
      await changed(order.id);
      return view(order);
    },
  );
}

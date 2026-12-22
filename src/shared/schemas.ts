import { z } from "zod";

// Redis GEO supports latitudes approximately between -85 and 85.
export const locationSchema = z.strictObject({
  lat: z.number().min(-85).max(85),
  lng: z.number().min(-180).max(180),
});

export const idParamsSchema = z.strictObject({
  id: z.uuid(),
});

export const actorRequestSchema = z.strictObject({
  riders: z.int().min(0).max(500),
  restaurants: z.int().min(0).max(500),
  customers: z.int().min(0).max(500),
  near: locationSchema,
  rider_capacity: z.int().min(1).max(10),
});

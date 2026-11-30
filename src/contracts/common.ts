import { z } from "zod";

export const RunModeSchema = z.enum(["mock", "live"]);
export type RunMode = z.infer<typeof RunModeSchema>;

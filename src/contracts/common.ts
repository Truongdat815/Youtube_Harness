import { z } from "zod";

export const RunModeSchema = z.enum(["mock", "live"]);
export type RunMode = z.infer<typeof RunModeSchema>;

export const ModelRoleSchema = z.enum([
  "ask_brief",
  "outline",
  "writer",
  "verifier",
  "chat_brief",
]);
export type ModelRole = z.infer<typeof ModelRoleSchema>;

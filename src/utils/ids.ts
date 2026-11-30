import crypto from "node:crypto";

export function generateRunId(now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  const rand = crypto.randomBytes(3).toString("hex");
  return `run-${stamp}-${rand}`;
}

import crypto from "node:crypto";

export function generateRunId(now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  const rand = crypto.randomBytes(3).toString("hex");
  return `run-${stamp}-${rand}`;
}

export function formatSceneId(indexOneBased: number): string {
  return `S${String(indexOneBased).padStart(2, "0")}`;
}

export function formatSourceId(indexOneBased: number, prefix = "SRC"): string {
  return `${prefix}${String(indexOneBased).padStart(2, "0")}`;
}

export function formatPassageId(indexOneBased: number, prefix = "P"): string {
  return `${prefix}${String(indexOneBased).padStart(2, "0")}`;
}

export function formatClaimId(indexOneBased: number): string {
  return `C${String(indexOneBased).padStart(2, "0")}`;
}

export function makeWarningId(category: string, key: string): string {
  const cleanKey = key.replace(/[^a-zA-Z0-9._:-]+/g, "_");
  return `W:${category}:${cleanKey}`;
}

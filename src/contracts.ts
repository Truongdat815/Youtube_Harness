export * from "./contracts/common.ts";
export * from "./contracts/brief.ts";
export * from "./contracts/source.ts";
export * from "./contracts/outline.ts";
export * from "./contracts/draft.ts";
export * from "./contracts/evidence.ts";
export * from "./contracts/review.ts";
export * from "./contracts/run.ts";

import { ALLOWED_TRANSITIONS, type RunStatus } from "./contracts/common.ts";

export function isValidTransition(from: RunStatus, to: RunStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertValidTransition(from: RunStatus, to: RunStatus): void {
  if (!isValidTransition(from, to)) {
    throw new Error(`Chuyển trạng thái không hợp lệ: ${from} -> ${to}`);
  }
}

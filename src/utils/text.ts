import crypto from "node:crypto";

export function normalizeUnicodeNfc(input: string): string {
  return input.normalize("NFC");
}

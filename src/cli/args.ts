export interface ParsedCliArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

const KNOWN_BOOLEAN_FLAGS = new Set(["json", "with-images", "auto-start", "help", "disabled"]);

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  const [command = "help", ...rest] = argv;
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  let afterDoubleDash = false;

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (afterDoubleDash) {
      positionals.push(token);
      continue;
    }
    if (token === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx > 2) {
        const key = token.slice(2, eqIdx);
        const value = token.slice(eqIdx + 1);
        flags[key] = value;
      } else {
        const key = token.slice(2);
        if (!key) continue;
        if (KNOWN_BOOLEAN_FLAGS.has(key)) {
          flags[key] = true;
          continue;
        }
        const next = rest[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }

  return { command, positionals, flags };
}

export function getStringFlag(flags: Record<string, string | boolean>, name: string): string | undefined {
  const val = flags[name];
  return typeof val === "string" ? val : undefined;
}

export function getNumberFlag(flags: Record<string, string | boolean>, name: string): number | undefined {
  const raw = getStringFlag(flags, name);
  if (raw === undefined || raw.trim() === "") return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function getPositiveIntFlag(
  flags: Record<string, string | boolean>,
  name: string,
): number | undefined {
  const n = getNumberFlag(flags, name);
  if (n === undefined || !Number.isInteger(n) || n <= 0) return undefined;
  return n;
}

export function getBooleanFlag(flags: Record<string, string | boolean>, name: string): boolean {
  const val = flags[name];
  if (val === true) return true;
  if (typeof val === "string") return val.toLowerCase() === "true" || val === "1";
  return false;
}

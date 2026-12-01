import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export function ensureDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function writeFileAtomic(filePath: string, content: string | Buffer): void {
  const dir = path.dirname(filePath);
  ensureDir(dir);
  const unique = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const tempPath = path.join(dir, `.${path.basename(filePath)}.${unique}.tmp`);
  try {
    fs.writeFileSync(tempPath, content);
    fs.renameSync(tempPath, filePath);
  } catch (err) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function writeJsonAtomic(filePath: string, data: unknown): void {
  const serialized = JSON.stringify(data, null, 2) + "\n";
  writeFileAtomic(filePath, serialized);
}

export function readJsonFile<T = unknown>(filePath: string): T {
  const raw = fs.readFileSync(filePath, "utf8");
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`File JSON không hợp lệ (${filePath}): ${reason}`);
  }
}

function isOutsideRelative(rel: string): boolean {
  return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

export function assertPathWithinBaseDir(rawPath: string, baseDir = process.cwd()): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.isAbsolute(rawPath)
    ? path.resolve(rawPath)
    : path.resolve(resolvedBase, rawPath);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (isOutsideRelative(rel)) {
    throw new Error(
      `Đường dẫn không hợp lệ (nằm ngoài thư mục dự án): ${rawPath}`,
    );
  }
  if (fs.existsSync(resolvedBase) && fs.existsSync(resolvedTarget)) {
    const realBase = fs.realpathSync(resolvedBase);
    const realTarget = fs.realpathSync(resolvedTarget);
    const realRel = path.relative(realBase, realTarget);
    if (isOutsideRelative(realRel)) {
      throw new Error(
        `Đường dẫn không hợp lệ (symlink trỏ ra ngoài thư mục dự án): ${rawPath}`,
      );
    }
  }
  return resolvedTarget;
}

export function readTextFile(filePath: string): string {
  return fs.readFileSync(filePath, "utf8");
}

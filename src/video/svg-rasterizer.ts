import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { extractAndSanitizeSvg } from "../adapters/gemini-image.ts";
import { detectRasterImageType } from "../adapters/nine-router-image.ts";
import { writeFileAtomic } from "../utils/fs.ts";

const execFileAsync = promisify(execFile);

export type SvgRasterizerFn = (svgPath: string, pngPath: string) => Promise<void>;

function getCandidateBrowserPaths(explicitBin?: string): string[] {
  const candidates: string[] = [];
  if (explicitBin && explicitBin.trim()) {
    candidates.push(explicitBin.trim());
  }
  if (process.platform === "win32") {
    const pf86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    const pf = process.env.ProgramFiles ?? "C:\\Program Files";
    const localAppData = process.env.LOCALAPPDATA ?? "";
    candidates.push(
      path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
    );
    if (localAppData) {
      candidates.push(path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"));
    }
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    );
  } else {
    candidates.push(
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/google-chrome",
      "/usr/bin/microsoft-edge",
    );
  }
  return candidates;
}

export function findHeadlessBrowserBin(explicitBin?: string): string | null {
  for (const candidate of getCandidateBrowserPaths(explicitBin)) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore inaccessible candidate
    }
  }
  return null;
}

/**
 * Rasterizes a sanitized SVG storyboard into a crisp 1920x1080 PNG using a local headless Chromium/Edge binary.
 * Applies SVG sanitization + strict CSP (`default-src 'none'`) so no scripts or network fetches can occur.
 */
export async function rasterizeSvgFileToPng(
  svgPath: string,
  pngPath: string,
  options: {
    width?: number;
    height?: number;
    browserBin?: string;
    timeoutMs?: number;
  } = {},
): Promise<void> {
  const width = options.width ?? 1920;
  const height = options.height ?? 1080;
  const timeoutMs = options.timeoutMs ?? 25_000;

  const browserBin = findHeadlessBrowserBin(options.browserBin);
  if (!browserBin) {
    throw new Error(
      "Không tìm thấy trình duyệt Chromium/Edge/Chrome cục bộ để chuyển ảnh SVG sang PNG 1920x1080.",
    );
  }

  const rawSvg = fs.readFileSync(svgPath, "utf8");
  const safeSvg = extractAndSanitizeSvg(rawSvg);
  if (!safeSvg) {
    throw new Error(`File SVG không hợp lệ hoặc bị chặn khi làm sạch: ${svgPath}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ysh-svg-png-"));
  const htmlPath = path.join(tmpDir, "frame.html");
  const outTmpPng = path.join(tmpDir, "frame.png");
  const userDataDir = path.join(tmpDir, "profile");

  try {
    const html = [
      "<!doctype html>",
      "<html><head>",
      "<meta charset=\"utf-8\">",
      "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:;\">",
      `<style>html,body{margin:0;padding:0;width:${width}px;height:${height}px;overflow:hidden;background:#0B1020;display:flex;align-items:center;justify-content:center}svg{width:${width}px;height:${height}px;max-width:100%;max-height:100%;display:block}</style>`,
      "</head><body>",
      safeSvg,
      "</body></html>",
    ].join("");
    fs.writeFileSync(htmlPath, html, "utf8");

    const fileUrl = pathToFileURL(htmlPath).href;
    await execFileAsync(
      browserBin,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-networking",
        "--hide-scrollbars",
        `--window-size=${width},${height}`,
        "--force-device-scale-factor=1",
        `--user-data-dir=${userDataDir}`,
        `--screenshot=${outTmpPng}`,
        fileUrl,
      ],
      {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      },
    );

    if (!fs.existsSync(outTmpPng)) {
      throw new Error("Trình duyệt headless không tạo được file PNG từ SVG.");
    }
    const pngBytes = fs.readFileSync(outTmpPng);
    const detected = detectRasterImageType(pngBytes);
    if (!detected || detected.ext !== ".png") {
      throw new Error("Dữ liệu PNG sau khi rasterize SVG không hợp lệ.");
    }
    writeFileAtomic(pngPath, pngBytes);
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors on Windows file locks
    }
  }
}

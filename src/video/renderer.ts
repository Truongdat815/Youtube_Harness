import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { ensureDir, writeFileAtomic } from "../utils/fs.ts";
import type { VideoProbeResult } from "./contracts.ts";

const execFileAsync = promisify(execFile);

export interface ExecRunnerResult {
  stdout: string;
  stderr: string;
}

export type ProcessExecRunner = (
  command: string,
  args: string[],
  options?: { cwd?: string; timeoutMs?: number },
) => Promise<ExecRunnerResult>;

export const defaultExecRunner: ProcessExecRunner = async (command, args, options = {}) => {
  try {
    const res = await execFileAsync(command, args, {
      cwd: options.cwd,
      timeout: options.timeoutMs ?? 120_000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      encoding: "utf8",
    });
    return {
      stdout: res.stdout ?? "",
      stderr: res.stderr ?? "",
    };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string; stdout?: string };
    if (e.code === "ENOENT") {
      throw new Error(
        `Không tìm thấy binary "${command}" trên PATH (cài đặt FFmpeg/FFprobe hoặc cấu hình biến FFMPEG_BIN/FFPROBE_BIN).`,
      );
    }
    const rawDetail = (e.stderr || e.stdout || e.message || String(err)).trim();
    // FFmpeg puts version/build banner at the start of stderr and the real error at the tail
    const detail = rawDetail.length > 600 ? rawDetail.slice(-600) : rawDetail;
    throw new Error(`Lệnh "${command}" thất bại: ${detail}`);
  }
};

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * Generates a valid distinct solid/striped raster PNG (16:9) purely in Node for offline mock renders.
 */
export function createSimpleStoryboardPng(
  sceneIndex: number,
  width = 640,
  height = 360,
): Buffer {
  const palette: Array<[number, number, number]> = [
    [29, 78, 216], // blue
    [16, 185, 129], // emerald
    [217, 119, 6], // amber
    [124, 58, 237], // violet
    [225, 29, 72], // rose
  ];
  const [r, g, b] = palette[sceneIndex % palette.length];
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter none
    const band = Math.floor(y / 60) % 2 === 0;
    const rr = band ? r : Math.max(0, r - 24);
    const gg = band ? g : Math.max(0, g - 24);
    const bb = band ? b : Math.max(0, b - 24);
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 3;
      raw[px] = rr;
      raw[px + 1] = gg;
      raw[px + 2] = bb;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw);
  const signature = Buffer.from("89504e470d0a1a0a", "hex");
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

interface FfprobeJson {
  streams?: Array<{
    codec_type?: string;
    codec_name?: string;
    width?: number;
    height?: number;
    duration?: string;
  }>;
  format?: {
    duration?: string;
  };
}

export async function probeMedia(
  filePath: string,
  options: { ffprobeBin?: string; execRunner?: ProcessExecRunner } = {},
): Promise<VideoProbeResult> {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Không tìm thấy file media để kiểm tra FFprobe: ${filePath}`);
  }
  const ffprobeBin = options.ffprobeBin?.trim() || "ffprobe";
  const execRunner = options.execRunner ?? defaultExecRunner;

  const { stdout } = await execRunner(ffprobeBin, [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    filePath,
  ]);

  let parsed: FfprobeJson;
  try {
    parsed = JSON.parse(stdout) as FfprobeJson;
  } catch (err) {
    throw new Error(
      `FFprobe trả về JSON không hợp lệ cho ${path.basename(filePath)}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s.codec_type === "video");
  const audioStream = streams.find((s) => s.codec_type === "audio");

  const durationCandidates = [
    parsed.format?.duration,
    audioStream?.duration,
    videoStream?.duration,
  ]
    .map((v) => (v !== undefined ? Number.parseFloat(v) : Number.NaN))
    .filter((v) => Number.isFinite(v) && v >= 0);

  const durationSec = durationCandidates.length > 0 ? durationCandidates[0] : 0;

  return {
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    durationSec,
    width: typeof videoStream?.width === "number" && videoStream.width > 0 ? videoStream.width : undefined,
    height:
      typeof videoStream?.height === "number" && videoStream.height > 0 ? videoStream.height : undefined,
    videoCodec: videoStream?.codec_name,
    audioCodec: audioStream?.codec_name,
  };
}

export interface RenderSceneInput {
  sceneId: string;
  imagePath: string;
  clipPath?: string;
  audioPath: string;
  durationSec: number;
}

const SAFE_SCENE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

function formatFfmpegConcatLine(filePath: string): string {
  if (/[\r\n]/.test(filePath)) {
    throw new Error(`Đường dẫn clip không được chứa ký tự xuống dòng: ${filePath}`);
  }
  const normalized = path.resolve(filePath).replace(/\\/g, "/").replace(/'/g, "'\\''");
  return `file '${normalized}'`;
}

export async function renderScenesWithFfmpeg(input: {
  scenes: RenderSceneInput[];
  tempDir: string;
  outVideoPath: string;
  ffmpegBin?: string;
  ffprobeBin?: string;
  execRunner?: ProcessExecRunner;
  onSceneProgress?: (sceneId: string, index: number, total: number) => void;
}): Promise<VideoProbeResult> {
  if (!Array.isArray(input.scenes) || input.scenes.length === 0) {
    throw new Error("Cần ít nhất 1 cảnh để dựng video bằng FFmpeg.");
  }
  const ffmpegBin = input.ffmpegBin?.trim() || "ffmpeg";
  const ffprobeBin = input.ffprobeBin?.trim() || "ffprobe";
  const execRunner = input.execRunner ?? defaultExecRunner;

  const clipsDir = path.join(input.tempDir, "clips");
  ensureDir(clipsDir);
  ensureDir(path.dirname(input.outVideoPath));

  const clipPaths: string[] = [];
  for (let i = 0; i < input.scenes.length; i += 1) {
    const scene = input.scenes[i];
    if (!SAFE_SCENE_ID_RE.test(scene.sceneId)) {
      throw new Error(`sceneId không hợp lệ cho clip FFmpeg: ${scene.sceneId}`);
    }
    input.onSceneProgress?.(scene.sceneId, i + 1, input.scenes.length);
    const clipPath = path.join(clipsDir, `${String(i + 1).padStart(3, "0")}-${scene.sceneId}.mp4`);
    const dur = Math.max(0.25, scene.durationSec);
    const totalFrames = Math.max(30, Math.round(dur * 30));
    const filter = scene.clipPath ? [
      "[0:v]scale=1920:1080:force_original_aspect_ratio=increase",
      "crop=1920:1080",
      "fps=30",
      "setsar=1",
      "format=yuv420p[v]",
    ].join(",") : [
      `[0:v]scale=2112:1188:force_original_aspect_ratio=increase`,
      `crop=2112:1188`,
      `zoompan=z='min(1.0+0.08*on/${totalFrames},1.08)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1920x1080:fps=30`,
      `format=yuv420p[v]`,
    ].join(",");

    await execRunner(ffmpegBin, [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      ...(scene.clipPath
        ? ["-stream_loop", "-1", "-i", scene.clipPath]
        : ["-framerate", "30", "-loop", "1", "-t", dur.toFixed(3), "-i", scene.imagePath]),
      "-i",
      scene.audioPath,
      "-filter_complex",
      filter,
      "-map",
      "[v]",
      "-map",
      "1:a:0",
      "-af",
      "apad",
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-pix_fmt",
      "yuv420p",
      "-r",
      "30",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-b:a",
      "192k",
      "-t",
      dur.toFixed(3),
      "-movflags",
      "+faststart",
      clipPath,
    ]);
    clipPaths.push(clipPath);
  }

  const concatListPath = path.join(input.tempDir, "concat.txt");
  writeFileAtomic(concatListPath, clipPaths.map(formatFfmpegConcatLine).join("\n") + "\n");

  await execRunner(ffmpegBin, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    concatListPath,
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    input.outVideoPath,
  ]);

  const probe = await probeMedia(input.outVideoPath, { ffprobeBin, execRunner });
  if (!probe.hasVideo || !probe.hasAudio || probe.durationSec <= 0) {
    throw new Error(
      `Video đầu ra chưa đạt yêu cầu (hasVideo=${probe.hasVideo}, hasAudio=${probe.hasAudio}, duration=${probe.durationSec}s).`,
    );
  }
  return probe;
}

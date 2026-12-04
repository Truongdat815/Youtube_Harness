import path from "node:path";
import type { HarnessConfig } from "../config.ts";
import type { DraftScene } from "../contracts.ts";
import { assertPathWithinBaseDir, ensureDir, writeFileAtomic } from "../utils/fs.ts";
import { redactSecret, sha256Short } from "../utils/text.ts";
import { resolveNineRouterEndpoint } from "./nine-router-image.ts";
import { WindowsSpeechAdapter } from "./windows-speech.ts";

const SAFE_SCENE_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const MIN_AUDIO_BYTES = 64;

export interface SceneSpeechRequest {
  scene: DraftScene;
  outputDir: string;
}

export interface GeneratedAudio {
  sceneId: string;
  provider: "9router" | "windows" | "mock";
  model: string;
  voice: string;
  filePath: string;
  mimeType: string;
  narrationHash: string;
  createdAt: string;
}

export interface SpeechAdapter {
  readonly providerName: "9router" | "windows" | "mock";
  readonly modelName: string;
  readonly voiceName: string;
  synthesizeSceneSpeech(request: SceneSpeechRequest): Promise<GeneratedAudio>;
}

export function parseNineRouterTtsModel(rawModel: string): { model: string; voice: string } {
  const trimmed = rawModel.trim();
  const slashIdx = trimmed.indexOf("/");
  if (slashIdx > 0 && slashIdx < trimmed.length - 1) {
    return {
      model: trimmed,
      voice: trimmed.slice(slashIdx + 1).trim(),
    };
  }
  return {
    model: trimmed,
    voice: trimmed,
  };
}

export function resolveSafeSceneAudioPath(outputDir: string, sceneId: string, ext: string): string {
  if (!SAFE_SCENE_ID_REGEX.test(sceneId)) {
    throw new Error(`sceneId không hợp lệ cho tên file audio: ${sceneId}`);
  }
  const audioDir = path.resolve(outputDir, "audio");
  ensureDir(audioDir);
  return assertPathWithinBaseDir(`${sceneId}${ext}`, audioDir);
}

function extensionAndMimeFromAudioContentType(
  rawContentType: string | null,
): { mimeType: string; ext: string } {
  const ct = (rawContentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (ct.includes("wav")) return { mimeType: "audio/wav", ext: ".wav" };
  if (ct.includes("ogg") || ct.includes("opus")) return { mimeType: "audio/ogg", ext: ".ogg" };
  if (ct.includes("flac")) return { mimeType: "audio/flac", ext: ".flac" };
  if (ct.includes("aac") || ct.includes("mp4") || ct.includes("m4a")) {
    return { mimeType: "audio/mp4", ext: ".m4a" };
  }
  return { mimeType: ct || "audio/mpeg", ext: ".mp3" };
}

/**
 * Generates a valid 16-bit mono PCM RIFF/WAVE silent buffer for offline mock renders and tests.
 */
export function createSilentWavBuffer(durationSec: number, sampleRate = 16000): Buffer {
  const clampedDuration = Math.max(0.25, durationSec);
  const numSamples = Math.max(1, Math.round(clampedDuration * sampleRate));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize, 0);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // Byte rate
  buf.writeUInt16LE(2, 32); // Block align
  buf.writeUInt16LE(16, 34); // Bits per sample
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

export class MockSpeechAdapter implements SpeechAdapter {
  readonly providerName = "mock" as const;
  readonly modelName = "mock-tts-vi";
  readonly voiceName = "mock-vi-VN";
  private readonly durationResolver?: (scene: DraftScene) => number;

  constructor(durationResolver?: (scene: DraftScene) => number) {
    this.durationResolver = durationResolver;
  }

  async synthesizeSceneSpeech(request: SceneSpeechRequest): Promise<GeneratedAudio> {
    const durationSec = this.durationResolver
      ? this.durationResolver(request.scene)
      : Math.max(1, Math.min(request.scene.seconds, 15));
    const wav = createSilentWavBuffer(durationSec, 16000);
    const filePath = resolveSafeSceneAudioPath(request.outputDir, request.scene.sceneId, ".wav");
    writeFileAtomic(filePath, wav);
    return {
      sceneId: request.scene.sceneId,
      provider: "mock",
      model: this.modelName,
      voice: this.voiceName,
      filePath,
      mimeType: "audio/wav",
      narrationHash: sha256Short(request.scene.narration, 12),
      createdAt: new Date().toISOString(),
    };
  }
}

/**
 * Generates Vietnamese voiceover audio per scene via 9Router `POST /v1/audio/speech`.
 */
export class NineRouterSpeechAdapter implements SpeechAdapter {
  readonly providerName = "9router" as const;
  readonly modelName: string;
  readonly voiceName: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(
    config: Pick<
      HarnessConfig,
      "nineRouterApiKey" | "nineRouterUrl" | "nineRouterTtsModel" | "nineRouterTimeoutMs"
    >,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.apiKey = config.nineRouterApiKey.trim();
    this.baseUrl = config.nineRouterUrl.trim().replace(/\/+$/, "");
    const parsed = parseNineRouterTtsModel(config.nineRouterTtsModel);
    this.modelName = parsed.model;
    this.voiceName = parsed.voice;
    this.timeoutMs =
      Number.isFinite(config.nineRouterTimeoutMs) && config.nineRouterTimeoutMs > 0
        ? config.nineRouterTimeoutMs
        : 60_000;
    this.fetchImpl = fetchImpl;
  }

  async synthesizeSceneSpeech(request: SceneSpeechRequest): Promise<GeneratedAudio> {
    const endpoint = resolveNineRouterEndpoint(this.baseUrl, "audio/speech");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchImpl(endpoint, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.modelName,
          input: request.scene.narration,
          voice: this.voiceName,
          response_format: "mp3",
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = redactSecret(await response.text().catch(() => ""), this.apiKey);
        throw new Error(
          `9Router TTS API lỗi HTTP ${response.status} tại cảnh ${request.scene.sceneId}: ${text.slice(0, 240)}`,
        );
      }

      const contentType = response.headers.get("content-type");
      const lowerCt = (contentType ?? "").toLowerCase();
      if (
        lowerCt.includes("json") ||
        lowerCt.includes("xml") ||
        lowerCt.includes("html") ||
        lowerCt.startsWith("text/")
      ) {
        const bodyText = redactSecret(await response.text().catch(() => ""), this.apiKey);
        throw new Error(
          `9Router TTS API trả về nội dung ${lowerCt} thay vì audio tại cảnh ${request.scene.sceneId}: ${bodyText.slice(0, 200)}`,
        );
      }

      const arrBuf = await response.arrayBuffer();
      const buffer = Buffer.from(arrBuf);
      if (buffer.length < MIN_AUDIO_BYTES) {
        throw new Error(
          `9Router TTS API trả về file audio rỗng/quá nhỏ (${buffer.length} bytes) tại cảnh ${request.scene.sceneId}.`,
        );
      }

      const { mimeType, ext } = extensionAndMimeFromAudioContentType(contentType);
      const filePath = resolveSafeSceneAudioPath(request.outputDir, request.scene.sceneId, ext);
      writeFileAtomic(filePath, buffer);

      return {
        sceneId: request.scene.sceneId,
        provider: "9router",
        model: this.modelName,
        voice: this.voiceName,
        filePath,
        mimeType,
        narrationHash: sha256Short(request.scene.narration, 12),
        createdAt: new Date().toISOString(),
      };
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw new Error(
          `9Router TTS API vượt quá thời gian chờ (${this.timeoutMs}ms) tại cảnh ${request.scene.sceneId}.`,
        );
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

export function createSpeechAdapter(config: HarnessConfig): SpeechAdapter {
  if (config.mode === "live") {
    if (config.ttsProvider === "windows") return new WindowsSpeechAdapter(config);
    return new NineRouterSpeechAdapter(config);
  }
  return new MockSpeechAdapter();
}

import { execFile } from "node:child_process";
import type { HarnessConfig } from "../config.ts";
import { writeFileAtomic } from "../utils/fs.ts";
import { sha256Short } from "../utils/text.ts";
import { resolveSafeSceneAudioPath, type GeneratedAudio, type SceneSpeechRequest, type SpeechAdapter } from "./nine-router-speech.ts";

type WindowsSpeechConfig = Pick<HarnessConfig, "windowsTtsVoice" | "windowsTtsTimeoutMs">;
type WindowsSpeechSynthesizer = (narration: string, voice: string, timeoutMs: number) => Promise<Buffer>;

const SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime] | Out-Null
[Windows.Media.SpeechSynthesis.SpeechSynthesisStream,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime] | Out-Null
$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json
$voices = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices
$voice = $voices | Where-Object { $_.DisplayName -eq $request.voice -or $_.Id -eq $request.voice } | Select-Object -First 1
if (-not $voice) { $voice = $voices | Where-Object { $_.Language -eq $request.voice } | Select-Object -First 1 }
if (-not $voice) { throw "Windows speech voice unavailable: $($request.voice)" }
$method = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1'
} | Select-Object -First 1
$synth = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::new()
try {
  $synth.Voice = $voice
  $operation = $synth.SynthesizeTextToStreamAsync([string]$request.narration)
  $task = $method.MakeGenericMethod([Windows.Media.SpeechSynthesis.SpeechSynthesisStream]).Invoke($null, @($operation))
  $stream = $task.GetAwaiter().GetResult()
  $read = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
  $memory = [System.IO.MemoryStream]::new()
  try {
    $read.CopyTo($memory)
    [Console]::Write([Convert]::ToBase64String($memory.ToArray()))
  } finally {
    $read.Dispose()
    $memory.Dispose()
  }
} finally {
  $synth.Dispose()
}
`;
const ENCODED_SCRIPT = Buffer.from(SCRIPT, "utf16le").toString("base64");

function synthesizeOnWindows(narration: string, voice: string, timeoutMs: number): Promise<Buffer> {
  if (process.platform !== "win32") {
    return Promise.reject(new Error("Windows TTS cần chạy trên Windows."));
  }

  return new Promise((resolve, reject) => {
    const child = execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", ENCODED_SCRIPT],
      { timeout: timeoutMs, maxBuffer: 24 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          const detail = error.killed ? `quá thời gian chờ (${timeoutMs}ms)` :
            stderr.replace(/<[^>]*>/g, " ").replace(/_x000D__x000A_/g, " ").trim().slice(0, 500) ||
            error.code || "PowerShell gặp lỗi";
          reject(new Error(`Windows TTS (${voice}): ${detail}`));
          return;
        }
        resolve(Buffer.from(stdout.trim(), "base64"));
      },
    );
    child.stdin?.on("error", reject);
    child.stdin?.end(Buffer.from(JSON.stringify({ narration, voice }), "utf8").toString("base64"));
  });
}

function hasWavAudio(wav: Buffer): boolean {
  if (wav.length < 64 || wav.toString("ascii", 0, 4) !== "RIFF" ||
      wav.toString("ascii", 8, 12) !== "WAVE" || wav.readUInt32LE(4) + 8 !== wav.length) return false;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const length = wav.readUInt32LE(offset + 4);
    const end = offset + 8 + length;
    if (end > wav.length) return false;
    if (wav.toString("ascii", offset, offset + 4) === "data") return length > 0;
    offset = end + (length % 2);
  }
  return false;
}

export class WindowsSpeechAdapter implements SpeechAdapter {
  readonly providerName = "windows" as const;
  readonly modelName = "windows-onecore";
  readonly voiceName: string;
  private readonly timeoutMs: number;
  private readonly synthesize: WindowsSpeechSynthesizer;

  constructor(config: WindowsSpeechConfig, synthesize = synthesizeOnWindows) {
    this.voiceName = config.windowsTtsVoice;
    this.timeoutMs = config.windowsTtsTimeoutMs;
    this.synthesize = synthesize;
  }

  async synthesizeSceneSpeech({ scene, outputDir }: SceneSpeechRequest): Promise<GeneratedAudio> {
    const filePath = resolveSafeSceneAudioPath(outputDir, scene.sceneId, ".wav");
    const wav = await this.synthesize(scene.narration, this.voiceName, this.timeoutMs);
    if (!hasWavAudio(wav)) throw new Error(`Windows TTS trả về WAV không hợp lệ cho cảnh ${scene.sceneId}.`);
    writeFileAtomic(filePath, wav);
    return {
      sceneId: scene.sceneId,
      provider: this.providerName,
      model: this.modelName,
      voice: this.voiceName,
      filePath,
      mimeType: "audio/wav",
      narrationHash: sha256Short(scene.narration, 12),
      createdAt: new Date().toISOString(),
    };
  }
}

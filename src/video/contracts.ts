import { z } from "zod";

export const VideoProbeSchema = z.object({
  hasVideo: z.boolean(),
  hasAudio: z.boolean(),
  durationSec: z.number().nonnegative(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  videoCodec: z.string().optional(),
  audioCodec: z.string().optional(),
});
export type VideoProbeResult = z.infer<typeof VideoProbeSchema>;

export const VideoSceneManifestEntrySchema = z.object({
  sceneId: z.string().min(1),
  plannedSeconds: z.number().int().positive(),
  actualDurationSec: z.number().positive(),
  durationDeltaSec: z.number(),
  startSec: z.number().nonnegative(),
  endSec: z.number().positive(),
  imageProvider: z.string().min(1),
  imageModel: z.string().min(1),
  imagePath: z.string().min(1),
  motion: z.object({
    provider: z.enum(["comfyui", "python"]),
    model: z.string().min(1),
    filePath: z.string().min(1),
  }).optional(),
  audioProvider: z.string().min(1),
  ttsModel: z.string().min(1),
  ttsVoice: z.string().min(1),
  audioPath: z.string().min(1),
});
export type VideoSceneManifestEntry = z.infer<typeof VideoSceneManifestEntrySchema>;

export const VideoManifestSchema = z.object({
  runId: z.string().min(1),
  draftVersion: z.number().int().positive(),
  reportVersion: z.number().int().positive(),
  renderer: z.enum(["ffmpeg"]),
  mode: z.enum(["mock", "live"]),
  resolution: z.string().min(1),
  fps: z.number().int().positive(),
  imageProvider: z.string().min(1),
  imageModel: z.string().min(1),
  ttsModel: z.string().min(1),
  ttsVoice: z.string().min(1),
  totalPlannedSeconds: z.number().int().positive(),
  totalActualDurationSec: z.number().positive(),
  durationDeltaSec: z.number(),
  createdAt: z.string().min(1),
  files: z.object({
    video: z.string().min(1),
    subtitles: z.string().min(1),
    manifest: z.string().min(1),
  }),
  probe: VideoProbeSchema,
  scenes: z.array(VideoSceneManifestEntrySchema).min(1),
});
export type VideoManifest = z.infer<typeof VideoManifestSchema>;

export const VideoRenderSceneErrorSchema = z.object({
  sceneId: z.string().min(1),
  stage: z.enum(["image", "audio", "motion", "probe", "render"]),
  message: z.string().min(1),
});
export type VideoRenderSceneError = z.infer<typeof VideoRenderSceneErrorSchema>;

export class VideoRenderError extends Error {
  readonly sceneErrors: VideoRenderSceneError[];

  constructor(message: string, sceneErrors: VideoRenderSceneError[] = []) {
    super(message);
    this.name = "VideoRenderError";
    this.sceneErrors = sceneErrors;
  }
}

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { ComfyUiMediaAdapter } from "../src/adapters/comfyui.ts";
import type { SceneVisualRequest } from "../src/adapters/gemini-image.ts";
import { CreatorBriefSchema } from "../src/contracts.ts";

const OPTIONS = {
  comfyUiUrl: "http://127.0.0.1:8188/",
  comfyUiCheckpoint: "custom-image.safetensors",
  comfyUiMotionModel: "custom-motion.safetensors",
  comfyUiTimeoutMs: 5_000,
};
const JOB_ID = "0f3110f4-1648-4d95-a76a-60896bed4b71";
const HISTORY_PATH = "/history/" + JOB_ID;
const SCENE_CUE = "Warm sunlight over a ceramic mug.";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR5sAAAAASUVORK5CYII=",
  "base64",
);
// Short ISO BMFF fixture with the top-level boxes checked by the adapter.
const MP4 = Buffer.from(
  "000000186674797069736F6D0000020069736F6D61766331" +
  "0000000C6D64617400000001" +
  "0000000C6D6F6F7600000001",
  "hex",
);

function sceneRequest(t: TestContext): SceneVisualRequest {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "ysh-comfyui-"));
  t.after(() => fs.rmSync(outputDir, { recursive: true, force: true }));
  return {
    brief: CreatorBriefSchema.parse({
      topic: "Coffee preparation",
      audience: "Beginners",
      targetMinutes: 5,
    }),
    scene: {
      sceneId: "S01",
      narration: "This narration must not become the visual prompt.",
      visualCue: SCENE_CUE,
      seconds: 5,
      passageIds: [],
    },
    outputDir,
  };
}

function queued(): Response {
  return Response.json({ prompt_id: JOB_ID, number: 4, node_errors: {} });
}

function completed(
  mediaSlot: "images" | "gifs",
  filename: string,
  overrides: Record<string, string> = {},
): Response {
  return Response.json({
    [JOB_ID]: {
      prompt: [4, JOB_ID, {}, {}, ["11"]],
      outputs: {
        "6": { [mediaSlot]: [{ filename: "unrelated.png", subfolder: "", type: "output" }] },
        "11": {
          [mediaSlot]: [{ filename, subfolder: "Scene Media", type: "output", ...overrides }],
        },
      },
      status: { status_str: "success", completed: true, messages: [["execution_success", {}]] },
      meta: {},
    },
  });
}

test("generates a PNG from the scene cue and the configured checkpoint", async (t) => {
  const request = sceneRequest(t);
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "http://127.0.0.1:8188");
    switch (url.pathname) {
      case "/prompt": {
        assert.equal(init?.method, "POST");
        const { prompt } = JSON.parse(String(init?.body));
        assert.equal(prompt["4"].inputs.ckpt_name, "custom-image.safetensors");
        assert.equal(prompt["6"].inputs.text, SCENE_CUE);
        assert.equal(prompt["11"].class_type, "SaveImage");
        return queued();
      }
      case HISTORY_PATH:
        return completed("images", "Image_00001_.png");
      case "/view":
        assert.deepEqual(Object.fromEntries(url.searchParams), {
          filename: "Image_00001_.png",
          subfolder: "Scene Media",
          type: "output",
        });
        return new Response(new Uint8Array(PNG));
      default:
        throw new Error("Unexpected request " + url.pathname);
    }
  };
  const visual = await new ComfyUiMediaAdapter(OPTIONS, fetchImpl).generateSceneImage(request);

  assert.equal(visual.sceneId, "S01");
  assert.equal(visual.prompt, SCENE_CUE);
  assert.equal(visual.provider, "comfyui");
  assert.equal(visual.model, "custom-image.safetensors");
  assert.equal(visual.mimeType, "image/png");
  assert.equal(visual.filePath, path.join(request.outputDir, "images", "S01.png"));
  assert.deepEqual(fs.readFileSync(visual.filePath), PNG);
});

test("polls the original motion job and saves the video output from VideoHelperSuite", async (t) => {
  const request = sceneRequest(t);
  let historyChecks = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "http://127.0.0.1:8188");
    switch (url.pathname) {
      case "/prompt": {
        assert.equal(init?.method, "POST");
        const { prompt } = JSON.parse(String(init?.body));
        assert.equal(prompt["4"].inputs.ckpt_name, "custom-image.safetensors");
        assert.equal(prompt["6"].inputs.text, SCENE_CUE);
        assert.equal(prompt["10"].inputs.model_name, "custom-motion.safetensors");
        assert.deepEqual(prompt["3"].inputs.model, ["10", 0]);
        assert.equal(prompt["3"].inputs.steps, 4);
        assert.deepEqual(prompt["5"].inputs, { width: 384, height: 256, batch_size: 16 });
        assert.equal(prompt["11"].class_type, "VHS_VideoCombine");
        assert.equal(prompt["11"].inputs.frame_rate, 8);
        assert.equal(prompt["11"].inputs.format, "video/h264-mp4");
        return queued();
      }
      case HISTORY_PATH:
        historyChecks += 1;
        return historyChecks === 1
          ? Response.json({ "unrelated-job": { status: { completed: true } } })
          : completed("gifs", "Video_00001.mp4", { fullpath: "https://example.test/wrong.mp4" });
      case "/view":
        assert.deepEqual(Object.fromEntries(url.searchParams), {
          filename: "Video_00001.mp4",
          subfolder: "Scene Media",
          type: "output",
        });
        return new Response(new Uint8Array(MP4));
      default:
        throw new Error("Unexpected request " + url.pathname);
    }
  };
  const video = await new ComfyUiMediaAdapter(OPTIONS, fetchImpl).generateSceneVideo(request);

  assert.equal(historyChecks, 2);
  assert.deepEqual(video, {
    filePath: path.join(request.outputDir, "clips", "S01.mp4"),
    provider: "comfyui",
    model: "custom-motion.safetensors",
  });
  assert.deepEqual(fs.readFileSync(video.filePath), MP4);
});

test("rejects an external endpoint before it can receive a scene cue", () => {
  assert.throws(
    () => new ComfyUiMediaAdapter({ ...OPTIONS, comfyUiUrl: "http://127.0.0.1.example.test" }),
    /ComfyUI.*loopback/i,
  );
});

test("rejects an API redirect before following it to another origin", async (t) => {
  const request = sceneRequest(t);
  const requests: string[] = [];
  const externalOrigin = "https://example.test/output.png";
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    requests.push(url.href);
    if (url.pathname === "/prompt") return queued();
    if (url.pathname === HISTORY_PATH) return completed("images", "Image_00001_.png");
    if (init?.redirect === undefined || init.redirect === "follow") requests.push(externalOrigin);
    return Response.redirect(externalOrigin);
  };
  const adapter = new ComfyUiMediaAdapter(OPTIONS, fetchImpl);

  await assert.rejects(adapter.generateSceneImage(request), /ComfyUI.*redirect/i);
  assert.ok(requests.every((url) => new URL(url).origin === "http://127.0.0.1:8188"));
  assert.equal(fs.existsSync(path.join(request.outputDir, "images", "S01.png")), false);
});

test("rejects a malformed job ID without requesting history", async (t) => {
  const request = sceneRequest(t);
  const fetchImpl: typeof fetch = async (input) => {
    assert.equal(new URL(String(input)).pathname, "/prompt");
    return Response.json({ prompt_id: "../view", number: 4, node_errors: {} });
  };

  const adapter = new ComfyUiMediaAdapter(OPTIONS, fetchImpl);
  await assert.rejects(adapter.generateSceneImage(request), /ComfyUI.*prompt_id/i);
});

test("surfaces an unavailable checkpoint reported by ComfyUI at submission", async (t) => {
  const request = sceneRequest(t);
  const fetchImpl: typeof fetch = async (input) => {
    assert.equal(new URL(String(input)).pathname, "/prompt");
    return Response.json({
      error: { type: "prompt_outputs_failed_validation", message: "Prompt outputs failed validation" },
      node_errors: {
        "4": {
          class_type: "CheckpointLoaderSimple",
          errors: [{ type: "value_not_in_list", message: "Value not in list", details: "ckpt_name 'custom-image.safetensors' is unavailable" }],
        },
      },
    }, { status: 400 });
  };

  const adapter = new ComfyUiMediaAdapter(OPTIONS, fetchImpl);
  await assert.rejects(adapter.generateSceneImage(request), /ckpt_name.*custom-image\.safetensors/);
});

test("surfaces execution_error from terminal history without downloading any output", async (t) => {
  const request = sceneRequest(t);
  const fetchImpl: typeof fetch = async (input) => {
    const { pathname } = new URL(String(input));
    if (pathname === "/prompt") return queued();
    assert.equal(pathname, HISTORY_PATH);
    return Response.json({
      [JOB_ID]: {
        outputs: {},
        status: {
          status_str: "error",
          completed: false,
          messages: [["execution_error", { node_id: "3", exception_message: "GPU out of memory" }]],
        },
      },
    });
  };

  const adapter = new ComfyUiMediaAdapter(OPTIONS, fetchImpl);
  await assert.rejects(adapter.generateSceneVideo(request), /execution_error.*GPU out of memory/);
  assert.equal(fs.existsSync(path.join(request.outputDir, "clips", "S01.mp4")), false);
});

test("rejects unsafe history paths before calling /view", async (t) => {
  const request = sceneRequest(t);
  const fetchImpl: typeof fetch = async (input) => {
    const { pathname } = new URL(String(input));
    if (pathname === "/prompt") return queued();
    assert.equal(pathname, HISTORY_PATH);
    return completed("images", "Image_00001_.png", { subfolder: "../input" });
  };

  const adapter = new ComfyUiMediaAdapter(OPTIONS, fetchImpl);
  await assert.rejects(adapter.generateSceneImage(request), /ComfyUI.*subfolder/);
});

test("an invalid PNG or truncated MP4 does not get installed under the scene path", async (t) => {
  const request = sceneRequest(t);
  const generate = [
    { method: "generateSceneImage", slot: "images", directory: "images", ext: "png", bytes: PNG.subarray(0, 30) },
    { method: "generateSceneVideo", slot: "gifs", directory: "clips", ext: "mp4", bytes: MP4.subarray(0, 35) },
  ] as const;
  for (const { method, slot, directory, ext, bytes } of generate) {
    const fetchImpl: typeof fetch = async (input) => {
      switch (new URL(String(input)).pathname) {
        case "/prompt": return queued();
        case HISTORY_PATH: return completed(slot, "output." + ext);
        case "/view": return new Response(new Uint8Array(bytes));
        default: throw new Error("Unexpected request");
      }
    };
    const adapter = new ComfyUiMediaAdapter(OPTIONS, fetchImpl);

    await assert.rejects(adapter[method](request), /ComfyUI.*hợp lệ/i);
    assert.equal(fs.existsSync(path.join(request.outputDir, directory, "S01." + ext)), false);
  }
});

test("polling observes the shared request deadline while the job is queued", async (t) => {
  const request = sceneRequest(t);
  let historyChecks = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    assert.ok(init?.signal);
    const { pathname } = new URL(String(input));
    if (pathname === "/prompt") return queued();
    assert.equal(pathname, HISTORY_PATH);
    historyChecks += 1;
    return Response.json({});
  };
  const adapter = new ComfyUiMediaAdapter({ ...OPTIONS, comfyUiTimeoutMs: 30 }, fetchImpl);

  await assert.rejects(adapter.generateSceneImage(request), /ComfyUI.*30ms/i);
  assert.equal(historyChecks, 1);
});

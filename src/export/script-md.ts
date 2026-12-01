import path from "node:path";
import type { RunSnapshot } from "../contracts.ts";

export function renderScriptMarkdown(snapshot: RunSnapshot, outDir: string): string {
  const draft = snapshot.draft!;
  const visualByScene = new Map(snapshot.generatedVisuals.map((v) => [v.sceneId, v]));

  const lines: string[] = [
    `# ${draft.title}`,
    "",
    `- **Run ID:** \`${snapshot.runId}\``,
    `- **Phiên bản kịch bản:** draft v${draft.version} (từ outline v${draft.outlineVersion})`,
    `- **Phiên bản báo cáo kiểm chứng:** report v${snapshot.report!.reportVersion}`,
    `- **Khán giả mục tiêu:** ${snapshot.brief.audience}`,
    `- **Thời lượng dự kiến:** ${snapshot.brief.targetMinutes} phút`,
    `- **Góc nhìn creator:** ${snapshot.brief.creatorAngle}`,
    "",
    "---",
    "",
  ];

  let elapsedSeconds = 0;
  for (const scene of draft.scenes) {
    const startMin = Math.floor(elapsedSeconds / 60);
    const startSec = elapsedSeconds % 60;
    const timestamp = `${String(startMin).padStart(2, "0")}:${String(startSec).padStart(2, "0")}`;
    elapsedSeconds += scene.seconds;

    lines.push(`## Cảnh ${scene.sceneId} (${timestamp} · ${scene.seconds}s)`);
    lines.push("");
    lines.push("### Lời thoại");
    lines.push(scene.narration);
    lines.push("");
    lines.push("### Gợi ý hình ảnh (Visual Cue)");
    for (const cueLine of scene.visualCue.split(/\r?\n/)) {
      lines.push(`> ${cueLine}`);
    }
    lines.push("");

    const visual = visualByScene.get(scene.sceneId);
    if (visual && visual.filePath && !visual.error) {
      const rel = path.relative(outDir, visual.filePath).replace(/\\/g, "/");
      const safeRel = /[\s()]/.test(rel) ? `<${rel}>` : rel;
      lines.push(`![Hình minh họa cảnh ${scene.sceneId}](${safeRel})`);
      lines.push("");
    }

    if (scene.passageIds.length > 0) {
      lines.push(`_Đoạn nguồn gợi ý: ${scene.passageIds.join(", ")}_`);
      lines.push("");
    }
  }

  return lines.join("\n") + "\n";
}

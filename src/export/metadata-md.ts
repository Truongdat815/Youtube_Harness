import type { RunSnapshot, Source } from "../contracts.ts";

export function renderYoutubeMetadataMarkdown(snapshot: RunSnapshot): string {
  const draft = snapshot.draft!;
  const report = snapshot.report!;

  // Strictly export ONLY public sources actually supporting claims; never expose visibility='internal'
  // and never dump unrelated/conflicting public sources when claims are internal-only or unverified.
  const sourceMap = new Map(snapshot.sources.map((s) => [s.sourceId, s]));
  const usedPublicSourceIds = new Set<string>();
  for (const a of report.assessments) {
    for (const sid of a.supportingSourceIds) {
      if (sourceMap.get(sid)?.visibility === "public") {
        usedPublicSourceIds.add(sid);
      }
    }
  }

  const publicSources: Source[] = [];
  const seenOriginOrId = new Set<string>();
  for (const src of snapshot.sources) {
    if (src.visibility !== "public") continue;
    if (!usedPublicSourceIds.has(src.sourceId)) continue;
    const key = src.originId ?? src.sourceId;
    if (seenOriginOrId.has(key)) continue;
    seenOriginOrId.add(key);
    publicSources.push(src);
  }

  // Fallback to deduplicated public sources ONLY when every single claim is creator_view
  const allCreatorView =
    report.assessments.length > 0 &&
    report.assessments.every((a) => a.kind === "creator_view");
  if (publicSources.length === 0 && allCreatorView) {
    for (const src of snapshot.sources) {
      if (src.visibility !== "public") continue;
      const key = src.originId ?? src.sourceId;
      if (seenOriginOrId.has(key)) continue;
      seenOriginOrId.add(key);
      publicSources.push(src);
    }
  }

  const chapters: string[] = [];
  let elapsed = 0;
  for (const sc of draft.scenes) {
    const mm = String(Math.floor(elapsed / 60)).padStart(2, "0");
    const ss = String(elapsed % 60).padStart(2, "0");
    chapters.push(`${mm}:${ss} Cảnh ${sc.sceneId}`);
    elapsed += sc.seconds;
  }

  const lines: string[] = [
    `# Metadata YouTube (draft v${draft.version} / report v${report.reportVersion})`,
    "",
    "## Tiêu đề (Title)",
    draft.title,
    "",
    "## Mô tả (Description)",
    draft.description,
    "",
    "## Mốc thời gian (Chapters)",
    ...chapters.map((c) => `- ${c}`),
    "",
    "## Nguồn tham khảo công khai (Public Sources)",
  ];

  if (publicSources.length === 0) {
    lines.push("- Không có nguồn công khai nào được đính kèm.");
  } else {
    for (const src of publicSources) {
      const org =
        src.authorOrOrg &&
        !src.title.toLowerCase().startsWith(src.authorOrOrg.toLowerCase())
          ? `${src.authorOrOrg} — `
          : "";
      const urlPart = src.url ? ` (${src.url})` : "";
      lines.push(`- ${org}${src.title}${urlPart}`);
    }
  }

  return lines.join("\n") + "\n";
}

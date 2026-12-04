import type { HarnessConfig } from "../config.ts";
import {
  DraftSceneSchema,
  type BriefCheckResult,
  type CreatorBrief,
  type DraftBundle,
  type DraftScene,
  type ModelRole,
  type Outline,
  type Passage,
  type Source,
  type TechnicalError,
  type VerifierModelOutput,
} from "../contracts.ts";
import { BRIEF_ANGLE_QUESTIONS } from "../constants.ts";
import { buildBriefQuestionPrompt } from "../prompts/brief.ts";
import { buildChatBriefPrompt, type ChatTurnMessage } from "../prompts/chat.ts";
import { extractJsonFromModelText } from "../prompts/guard.ts";
import { redactSecret, sha256Short } from "../utils/text.ts";
import { buildOutlinePrompt } from "../prompts/outline.ts";
import { buildSingleScopeVerifierPrompt, buildVerifierPrompt } from "../prompts/verifier.ts";
import {
  buildDraftMetaWriterPrompt,
  buildSingleSceneWriterPrompt,
  buildWriterPrompt,
} from "../prompts/writer.ts";
import type { TaskCheckpointStore } from "./task-checkpoint.ts";

export interface TaskItemProgress {
  id: string;
  label: string;
  status: "pending" | "running" | "retrying" | "done" | "failed";
  attempt?: number;
  maxAttempts?: number;
  skippedCached?: boolean;
}

export interface ModelProgressEvent {
  role: ModelRole;
  stepIndex: number;
  totalSteps: number;
  stage: string;
  tasks?: TaskItemProgress[];
  completedScene?: DraftScene;
  partialTitle?: string;
  partialDescription?: string;
  completedScope?: string;
  partialClaimsCount?: number;
}

export type ModelProgressListener = (event: ModelProgressEvent) => void;

export interface ModelAdapter {
  readonly providerName: string;
  readonly modelName: string;
  generate(role: ModelRole, input: Record<string, unknown>): Promise<unknown>;
  setProgressListener?(listener?: ModelProgressListener): void;
  setCheckpointContext?(store?: TaskCheckpointStore, runId?: string): void;
}

export interface MockModelOptions {
  /** Inject broken passageId on first N writer calls to test technical auto-repair */
  badWriterCalls?: number;
  /** Inject schema-invalid JSON on every writer call to test NEEDS_REPAIR */
  alwaysInvalidWriterSchema?: boolean;
  /** Inject unverified stat in title on first draft for 3-5 min demo */
  includeUnsupportedTitleStat?: boolean;
  /** Include overlapping paragraph matching old-light-scattering.md for similarity test */
  includeDuplicateParagraph?: boolean;
  /** Custom override handler per role */
  customHandler?: (role: ModelRole, input: Record<string, unknown>, callIndex: number) => unknown;
}

const DEMO_DUPLICATE_PARAGRAPH =
  "Khi ánh sáng mặt trời đi vào bầu khí quyển Trái Đất, nó chạm vào hàng tỷ phân tử khí nitơ và oxy siêu nhỏ khiến ánh sáng xanh bị tán xạ mạnh ra khắp mọi hướng xung quanh chúng ta.";

export class MockModelAdapter implements ModelAdapter {
  readonly providerName = "mock-deepseek";
  readonly modelName = "mock-deepseek-chat";
  private readonly options: MockModelOptions;
  private readonly roleCallCounts = new Map<ModelRole, number>();

  constructor(options: MockModelOptions = {}) {
    this.options = options;
  }

  getCallCount(role?: ModelRole): number {
    if (role) return this.roleCallCounts.get(role) ?? 0;
    let total = 0;
    for (const c of this.roleCallCounts.values()) total += c;
    return total;
  }

  async generate(role: ModelRole, input: Record<string, unknown>): Promise<unknown> {
    const nextCount = (this.roleCallCounts.get(role) ?? 0) + 1;
    this.roleCallCounts.set(role, nextCount);

    if (this.options.customHandler) {
      const overridden = this.options.customHandler(role, input, nextCount);
      if (overridden !== undefined) return overridden;
    }

    switch (role) {
      case "ask_brief":
        return this.mockAskBrief(input.brief as CreatorBrief);
      case "outline":
        return this.mockOutline(input);
      case "writer":
        return this.mockWriter(input, nextCount);
      case "verifier":
        return this.mockVerifier(input);
      case "chat_brief":
        return this.mockChatBrief(input);
      default:
        throw new Error(`Vai trò model chưa hỗ trợ: ${String(role)}`);
    }
  }

  private mockAskBrief(brief: CreatorBrief): BriefCheckResult {
    const missing: string[] = [];
    if (!brief.creatorAngle || brief.creatorAngle.trim().length < 5) {
      missing.push("creatorAngle");
    }
    if (missing.length === 0) {
      return { ready: true, missingFields: [], questions: [] };
    }
    return {
      ready: false,
      missingFields: missing,
      questions: [
        {
          id: "Q1",
          question: BRIEF_ANGLE_QUESTIONS[0],
          rationale: "Xác định thông điệp chính giúp kịch bản có trọng tâm riêng.",
        },
        {
          id: "Q2",
          question: BRIEF_ANGLE_QUESTIONS[1],
          rationale: "Gắn trải nghiệm thật của creator để phân biệt với kiến thức bách khoa chung.",
        },
      ],
    };
  }

  private mockOutline(input: Record<string, unknown>): Outline {
    const brief = input.brief as CreatorBrief;
    const sources = (input.sources as Source[]) ?? [];
    const passages = (input.passages as Passage[]) ?? [];
    const nextVersion = Number(input.nextVersion ?? 1);
    const revisionNote = input.revisionNote as string | undefined;

    if (passages.some((p) => p.sourceId.startsWith("CLUB"))) {
      return this.mockClubNewsOutline(brief, sources, passages, nextVersion, revisionNote);
    }

    const p1 = passages[0]?.passageId ? [passages[0].passageId] : [];
    const p12 = passages.slice(0, 2).map((p) => p.passageId);
    const p4 = passages[3]?.passageId ? [passages[3].passageId] : p1;
    const p5 = passages[4]?.passageId ? [passages[4].passageId] : p1;

    return {
      version: nextVersion,
      estimatedMinutes: brief.targetMinutes,
      revisionNote,
      scenes: [
        {
          sceneId: "S01",
          purpose: "Mở đầu bằng câu hỏi gần gũi và góc nhìn của creator",
          keyPoints: [
            `Đặt câu hỏi mở đầu cho chủ đề: ${brief.topic}`,
            `Giới thiệu góc nhìn creator: ${brief.creatorAngle || "Giải thích trực quan không công thức rối"}`,
          ],
          seconds: 40,
          passageIds: p1,
        },
        {
          sceneId: "S02",
          purpose: "Giải thích cơ chế tán xạ Rayleigh bằng ánh sáng và khí quyển",
          keyPoints: [
            "Ánh sáng mặt trời gồm nhiều bước sóng màu khác nhau",
            "Phân tử không khí tán xạ ánh sáng xanh bước sóng ngắn hiệu quả hơn ánh sáng đỏ",
          ],
          seconds: 90,
          passageIds: p12,
        },
        {
          sceneId: "S03",
          purpose: "Giải đáp vì sao bầu trời không có màu tím và đổi màu lúc hoàng hôn",
          keyPoints: [
            "Mắt người nhạy với xanh lam hơn ánh sáng tím",
            "Hoàng hôn có đường đi khí quyển dài hơn nên còn lại màu đỏ cam",
          ],
          seconds: 85,
          passageIds: [...new Set([...p4, ...p5])],
        },
        {
          sceneId: "S04",
          purpose: "Tổng kết và liên hệ thực tế theo trải nghiệm của creator",
          keyPoints: [
            "Tóm tắt 30 giây dễ nhớ cho khán giả",
            "Kêu gọi khán giả quan sát bầu trời lúc trưa và chiều tối",
          ],
          seconds: 45,
          passageIds: p1,
        },
      ],
    };
  }

  private mockWriter(input: Record<string, unknown>, callIndex: number): unknown {
    if (this.options.alwaysInvalidWriterSchema) {
      return { brokenSchema: true, version: "invalid-not-number" };
    }

    const brief = input.brief as CreatorBrief;
    const outline = input.outline as Outline;
    const sources = (input.sources as Source[]) ?? [];
    const passages = (input.passages as Passage[]) ?? [];
    const nextVersion = Number(input.nextVersion ?? 1);
    const revisionNote = (input.revisionNote as string | undefined) ?? "";

    if (passages.some((p) => p.sourceId.startsWith("CLUB"))) {
      return this.mockClubNewsWriter(brief, outline, sources, passages, nextVersion, revisionNote);
    }

    const validP1 = passages[0]?.passageId;
    const validP2 = passages[1]?.passageId;
    const validP4 = passages[3]?.passageId;
    const validP5 = passages[4]?.passageId;

    const shouldInjectBadPassage =
      this.options.badWriterCalls !== undefined && callIndex <= this.options.badWriterCalls;

    const dropTitleStat =
      revisionNote.toLowerCase().includes("bỏ số liệu") ||
      revisionNote.toLowerCase().includes("tiêu đề");
    const includeStat =
      (this.options.includeUnsupportedTitleStat ?? true) && !dropTitleStat && nextVersion === 1;

    const dropDuplicate =
      revisionNote.toLowerCase().includes("trùng") ||
      revisionNote.toLowerCase().includes("lặp") ||
      revisionNote.toLowerCase().includes("viết lại");
    const includeDup =
      (this.options.includeDuplicateParagraph ?? true) && !dropDuplicate && nextVersion === 1;

    const title = includeStat
      ? `Vì sao bầu trời có màu xanh? 92% người xem hiểu sai về ánh sáng mặt trời!`
      : `Vì sao bầu trời có màu xanh? Giải thích trực quan cơ chế tán xạ Rayleigh`;

    const s02Narration = includeDup
      ? `${DEMO_DUPLICATE_PARAGRAPH}\n\nCác phân tử không khí tán xạ ánh sáng bước sóng ngắn hiệu quả hơn nhiều so với ánh sáng đỏ bước sóng dài.`
      : `Ánh sáng mặt trời là hỗn hợp nhiều màu sắc với độ dài bước sóng khác nhau. Các phân tử không khí tán xạ ánh sáng bước sóng ngắn hiệu quả hơn nhiều so với ánh sáng đỏ bước sóng dài.`;

    const s02Passages = shouldInjectBadPassage
      ? ["E99_NON_EXISTENT"]
      : [validP1, validP2].filter((x): x is string => Boolean(x));

    const scenes = outline.scenes.map((sc) => {
      if (sc.sceneId === "S01") {
        return {
          sceneId: "S01",
          narration: `Chào bạn, mỗi lần ngước nhìn bầu trời trưa nắng, tôi luôn nhớ cảm giác tò mò hồi nhỏ khi nhìn bầu trời trong vắt sau cơn mưa. ${brief.creatorAngle || "Hôm nay chúng ta sẽ hiểu bản chất hiện tượng này bằng hình ảnh trực quan."} `,
          visualCue:
            "Wide bright daytime Vietnamese countryside sky transitioning into a sunlit atmospheric prism diagram",
          seconds: sc.seconds,
          passageIds: validP1 ? [validP1] : [],
        };
      }
      if (sc.sceneId === "S02") {
        return {
          sceneId: "S02",
          narration: s02Narration,
          visualCue:
            "Animated cross-section of nitrogen and oxygen air molecules scattering short blue light waves in all directions while red waves pass straight through",
          seconds: sc.seconds,
          passageIds: s02Passages,
        };
      }
      if (sc.sceneId === "S03") {
        return {
          sceneId: "S03",
          narration:
            "Mắt người nhạy hơn với ánh sáng xanh lam so với ánh sáng tím nên ta thấy trời màu xanh lam. Vào lúc hoàng hôn, ánh sáng đi qua lớp khí quyển dày hơn khiến ánh sáng xanh bị tán xạ gần hết và để lại sắc đỏ cam.",
          visualCue:
            "Split-screen educational graphic comparing human eye cone sensitivity and a glowing orange-red sunset light path through thick atmosphere",
          seconds: sc.seconds,
          passageIds: [validP4, validP5].filter((x): x is string => Boolean(x)),
        };
      }
      return {
        sceneId: sc.sceneId,
        narration:
          "Tóm lại, màu xanh của bầu trời không phải phản chiếu từ đại dương mà là kết quả của tán xạ Rayleigh trong khí quyển. Lần tới khi ngắm hoàng hôn, bạn hãy thử quan sát sự chuyển màu từ xanh sang cam nhé!",
        visualCue:
          "Warm minimalist recap card showing daytime blue sky fading into golden sunset with clean directional light arrows",
        seconds: sc.seconds,
        passageIds: validP1 ? [validP1] : [],
      };
    });

    return {
      version: nextVersion,
      outlineVersion: outline.version,
      title,
      description:
        "Video giải thích cơ chế vật lý giúp bầu trời ban ngày có màu xanh lam và chuyển sang đỏ cam lúc hoàng hôn, trình bày trực quan dễ hiểu cho người mới.",
      scenes,
      revisionNote: revisionNote || undefined,
    } satisfies DraftBundle;
  }

  private mockVerifier(input: Record<string, unknown>): VerifierModelOutput {
    const brief = input.brief as CreatorBrief | undefined;
    const draft = input.draft as DraftBundle;
    const sources = (input.sources as Source[]) ?? [];
    const passages = (input.passages as Passage[]) ?? [];

    if (passages.some((p) => p.sourceId.startsWith("CLUB"))) {
      return this.mockClubNewsVerifier(brief, draft, sources, passages);
    }

    const claims: VerifierModelOutput["claims"] = [];
    const evidenceLinks: VerifierModelOutput["evidenceLinks"] = [];

    const findPassagesContaining = (keywords: string[]): Passage[] =>
      passages.filter((p) => {
        const lower = p.text.toLowerCase();
        return keywords.some((kw) => lower.includes(kw.toLowerCase()));
      });

    // 1. Check title for numeric / factual claims
    if (/\d+%/.test(draft.title)) {
      const statMatch = draft.title.match(/[^.!?]*\d+%[^.!?]*/);
      claims.push({
        claimId: "C01",
        location: "title",
        text: (statMatch ? statMatch[0] : draft.title).trim(),
        kind: "fact",
      });
    }

    // 2. Check scenes
    let claimIdx = claims.length + 1;
    for (const scene of draft.scenes) {
      if (scene.sceneId === "S01") {
        const angle = brief?.creatorAngle?.trim();
        if (angle && scene.narration.includes(angle)) {
          claims.push({
            claimId: `C${String(claimIdx++).padStart(2, "0")}`,
            location: `scenes.${scene.sceneId}.narration`,
            text: angle,
            kind: "creator_view",
            briefAttribution: "CreatorBrief.creatorAngle",
          });
        } else if (scene.narration.includes("tôi luôn nhớ")) {
          claims.push({
            claimId: `C${String(claimIdx++).padStart(2, "0")}`,
            location: `scenes.${scene.sceneId}.narration`,
            text: "tôi luôn nhớ cảm giác tò mò hồi nhỏ khi nhìn bầu trời trong vắt sau cơn mưa",
            kind: "creator_view",
            briefAttribution: "CreatorBrief.creatorAngle / trải nghiệm cá nhân",
          });
        }
      }

      if (scene.narration.includes("tán xạ ánh sáng bước sóng ngắn hiệu quả hơn")) {
        const cid = `C${String(claimIdx++).padStart(2, "0")}`;
        claims.push({
          claimId: cid,
          location: `scenes.${scene.sceneId}.narration`,
          text: "Các phân tử không khí tán xạ ánh sáng bước sóng ngắn hiệu quả hơn nhiều so với ánh sáng đỏ bước sóng dài.",
          kind: "fact",
        });

        for (const p of passages) {
          const lower = p.text.toLowerCase();
          if (
            lower.includes("phản bác") ||
            lower.includes("không phải do tán xạ") ||
            lower.includes("mâu thuẫn") ||
            lower.includes("chỉ phản chiếu đại dương")
          ) {
            evidenceLinks.push({
              claimId: cid,
              passageId: p.passageId,
              verdict: "conflicts",
              rationale: "Nguồn mới đưa ra luận điểm trái ngược với cơ chế tán xạ.",
            });
          } else if (
            (lower.includes("tán xạ") && lower.includes("bước sóng ngắn")) ||
            (lower.includes("rayleigh") && lower.includes("xanh"))
          ) {
            evidenceLinks.push({
              claimId: cid,
              passageId: p.passageId,
              verdict: "supports",
              rationale: "Đoạn nguồn trực tiếp xác nhận phân tử khí tán xạ bước sóng ngắn mạnh hơn.",
            });
          } else if (lower.includes("chụp ảnh bầu trời")) {
            evidenceLinks.push({
              claimId: cid,
              passageId: p.passageId,
              verdict: "unrelated",
              rationale: "Chỉ cùng chủ đề bầu trời nhưng nói về chụp ảnh, không chứng minh cơ chế tán xạ.",
            });
          }
        }
      }

      if (scene.narration.includes("Mắt người nhạy hơn với ánh sáng xanh lam")) {
        const cid = `C${String(claimIdx++).padStart(2, "0")}`;
        claims.push({
          claimId: cid,
          location: `scenes.${scene.sceneId}.narration`,
          text: "Mắt người nhạy hơn với ánh sáng xanh lam so với ánh sáng tím nên ta thấy trời màu xanh lam.",
          kind: "fact",
        });
        for (const p of findPassagesContaining(["mắt người nhạy hơn"])) {
          evidenceLinks.push({
            claimId: cid,
            passageId: p.passageId,
            verdict: "supports",
            rationale: "Xác nhận độ nhạy tế bào nón của mắt người với ánh sáng xanh lam.",
          });
        }
      }

      if (scene.narration.includes("hoàng hôn")) {
        const cid = `C${String(claimIdx++).padStart(2, "0")}`;
        const snippet =
          scene.narration.includes("để lại sắc đỏ cam")
            ? "Vào lúc hoàng hôn, ánh sáng đi qua lớp khí quyển dày hơn khiến ánh sáng xanh bị tán xạ gần hết và để lại sắc đỏ cam."
            : "";
        if (snippet) {
          claims.push({
            claimId: cid,
            location: `scenes.${scene.sceneId}.narration`,
            text: snippet,
            kind: "fact",
          });
          for (const p of findPassagesContaining(["hoàng hôn", "đỏ và cam"])) {
            evidenceLinks.push({
              claimId: cid,
              passageId: p.passageId,
              verdict: "supports",
              rationale: "Đoạn nguồn xác nhận đường đi khí quyển dày hơn lúc hoàng hôn.",
            });
          }
        }
      }
    }

    return { claims, evidenceLinks };
  }

  private mockClubNewsOutline(
    brief: CreatorBrief,
    sources: Source[],
    passages: Passage[],
    nextVersion: number,
    revisionNote?: string,
  ): Outline {
    const clubSources = sources.filter((s) => s.sourceId.startsWith("CLUB"));
    const passagesBySource = new Map<string, Passage[]>();
    for (const p of passages) {
      const arr = passagesBySource.get(p.sourceId) ?? [];
      arr.push(p);
      passagesBySource.set(p.sourceId, arr);
    }

    const bodyGroups = clubSources.slice(0, 3);
    const scenes: Outline["scenes"] = [
      {
        sceneId: "S01",
        purpose: "Mở đầu bản tin tuần CLB và góc nhìn của người dẫn",
        keyPoints: [
          `Giới thiệu bản tin: ${brief.topic}`,
          `Góc nhìn creator: ${brief.creatorAngle || "Tổng hợp nhanh, chính xác kèm link gốc"}`,
        ],
        seconds: 30,
        passageIds: passages[0] ? [passages[0].passageId] : [],
      },
    ];

    const bodySeconds = bodyGroups.length > 0 ? Math.round(120 / bodyGroups.length) : 120;
    bodyGroups.forEach((src, idx) => {
      const sPassages = passagesBySource.get(src.sourceId) ?? [];
      scenes.push({
        sceneId: `S0${idx + 2}`,
        purpose: `Điểm tin: ${src.title} (${src.authorOrOrg ?? src.sourceId})`,
        keyPoints: [
          `Đơn vị tổ chức: ${src.authorOrOrg ?? src.title}`,
          "Thời gian, hạn đăng ký và thông tin chính từ nguồn gốc",
        ],
        seconds: bodySeconds,
        passageIds: sPassages.map((p) => p.passageId),
      });
    });

    scenes.push({
      sceneId: `S0${scenes.length + 1}`,
      purpose: "Tổng kết tuần và nhắc khán giả xem link gốc ở phần mô tả",
      keyPoints: [
        "Nhắc kiểm tra hạn đăng ký trên kênh chính thức của CLB",
        "Hẹn gặp lại trong bản tin tuần sau",
      ],
      seconds: 30,
      passageIds: passages[0] ? [passages[0].passageId] : [],
    });

    return {
      version: nextVersion,
      estimatedMinutes: brief.targetMinutes || 3,
      revisionNote,
      scenes,
    };
  }

  private mockClubNewsWriter(
    brief: CreatorBrief,
    outline: Outline,
    sources: Source[],
    passages: Passage[],
    nextVersion: number,
    revisionNote: string,
  ): DraftBundle {
    const sourceMap = new Map(sources.map((s) => [s.sourceId, s]));
    const passageMap = new Map(passages.map((p) => [p.passageId, p]));

    const scenes: DraftScene[] = outline.scenes.map((sc, idx) => {
      if (idx === 0) {
        return {
          sceneId: sc.sceneId,
          narration: `Chào các bạn, chào mừng đến với ${brief.topic}. ${brief.creatorAngle || "Hôm nay chúng ta cùng điểm qua các hoạt động nổi bật tuần này của CLB."} Tất cả thông tin đều có link gốc để các bạn tự đối chiếu.`,
          visualCue: "Host campus desk intro with weekly club bulletin board overlay",
          seconds: sc.seconds,
          passageIds: sc.passageIds.slice(0, 1),
        };
      }
      if (idx === outline.scenes.length - 1) {
        return {
          sceneId: sc.sceneId,
          narration: "Đó là những tin tức đáng chú ý tuần này. Các bạn nhớ xem link bài viết gốc ở phần mô tả để không lỡ hạn đăng ký nhé!",
          visualCue: "End-screen summary card pointing to description links",
          seconds: sc.seconds,
          passageIds: sc.passageIds.slice(0, 1),
        };
      }
      const refPassages = sc.passageIds
        .map((pid) => passageMap.get(pid))
        .filter((p): p is Passage => Boolean(p));
      const primary = refPassages[0] ?? passages[0];
      const src = primary ? sourceMap.get(primary.sourceId) : undefined;
      const org = src?.authorOrOrg ?? src?.title ?? "CLB";
      const snippet = primary ? primary.text.slice(0, 220).trim() : sc.purpose;
      return {
        sceneId: sc.sceneId,
        narration: `Tiếp theo là thông tin từ ${org} về ${src?.title ?? "hoạt động mới"}. Theo thông báo gốc: "${snippet}".`,
        visualCue: `Clean campus news card highlighting ${src?.title ?? sc.sceneId} by ${org}`,
        seconds: sc.seconds,
        passageIds: refPassages.map((p) => p.passageId),
      };
    });

    return {
      version: nextVersion,
      outlineVersion: outline.version,
      title: `${brief.topic} | Điểm tin hoạt động CLB`,
      description: `Tổng hợp hoạt động nổi bật tuần này từ ${sources
        .filter((s) => s.visibility === "public")
        .map((s) => s.authorOrOrg ?? s.title)
        .slice(0, 3)
        .join(", ")}.`,
      scenes,
      revisionNote: revisionNote || undefined,
    };
  }

  private mockClubNewsVerifier(
    brief: CreatorBrief | undefined,
    draft: DraftBundle,
    _sources: Source[],
    passages: Passage[],
  ): VerifierModelOutput {
    const claims: VerifierModelOutput["claims"] = [];
    const evidenceLinks: VerifierModelOutput["evidenceLinks"] = [];
    const passageMap = new Map(passages.map((p) => [p.passageId, p]));
    let claimIdx = 1;

    for (const scene of draft.scenes) {
      if (scene.sceneId === "S01" && brief?.creatorAngle?.trim() && scene.narration.includes(brief.creatorAngle.trim())) {
        claims.push({
          claimId: `C${String(claimIdx++).padStart(2, "0")}`,
          location: `scenes.${scene.sceneId}.narration`,
          text: brief.creatorAngle.trim(),
          kind: "creator_view",
          briefAttribution: "CreatorBrief.creatorAngle",
        });
        continue;
      }

      const quotedMatch = scene.narration.match(/Theo thông báo gốc:\s*"([\s\S]+)"\./);
      if (quotedMatch && quotedMatch[1]) {
        const quoted = quotedMatch[1];
        const cid = `C${String(claimIdx++).padStart(2, "0")}`;
        claims.push({
          claimId: cid,
          location: `scenes.${scene.sceneId}.narration`,
          text: quoted,
          kind: "fact",
        });
        for (const pid of scene.passageIds) {
          const p = passageMap.get(pid);
          if (p && p.text.includes(quoted)) {
            evidenceLinks.push({
              claimId: cid,
              passageId: p.passageId,
              verdict: "supports",
              rationale: "Trích nguyên văn từ thông báo gốc của CLB.",
            });
          }
        }
      }
    }

    return { claims, evidenceLinks };
  }

  private mockChatBrief(input: Record<string, unknown>): {
    reply: string;
    ready: boolean;
    brief: Partial<CreatorBrief>;
  } {
    const history = (input.history as ChatTurnMessage[]) ?? [];
    const current = (input.currentDraftBrief as Partial<CreatorBrief>) ?? {};
    const lastUser = [...history].reverse().find((m) => m.role === "user")?.content ?? "";

    const updated: Partial<CreatorBrief> = { ...current };
    if (!updated.topic && lastUser) {
      updated.topic = lastUser.trim();
    } else if (!updated.audience && lastUser) {
      updated.audience = lastUser.trim();
    } else if ((!updated.targetMinutes || updated.targetMinutes <= 0) && lastUser) {
      const m = lastUser.match(/\d+(\.\d+)?/);
      const parsedMin = m ? Number(m[0]) : 5;
      updated.targetMinutes = parsedMin > 0 ? parsedMin : 5;
    } else if ((!updated.creatorAngle || updated.creatorAngle.trim().length < 5) && lastUser) {
      updated.creatorAngle = lastUser.trim();
    }

    if (!updated.topic) {
      return {
        reply: "Chào bạn! Bạn muốn làm video YouTube giáo dục về chủ đề gì?",
        ready: false,
        brief: updated,
      };
    }
    if (!updated.audience) {
      return {
        reply: `Chủ đề "${updated.topic}" rất hay! Khán giả mục tiêu của bạn là ai?`,
        ready: false,
        brief: updated,
      };
    }
    if (!updated.targetMinutes || updated.targetMinutes <= 0) {
      return {
        reply: "Video này dự kiến dài khoảng bao nhiêu phút?",
        ready: false,
        brief: updated,
      };
    }
    if (!updated.creatorAngle || updated.creatorAngle.trim().length < 5) {
      return {
        reply:
          "Góc nhìn riêng hoặc trải nghiệm cá nhân nào bạn muốn khán giả nhớ nhất sau video này? (Hãy mô tả ít nhất 5 ký tự)",
        ready: false,
        brief: updated,
      };
    }
    return {
      reply:
        "Tuyệt vời! Tôi đã tổng hợp đủ brief cho video. Bạn có thể xác nhận để chạy harness ngay bây giờ.",
      ready: true,
      brief: {
        ...updated,
        creatorExperiences: updated.creatorExperiences ?? [],
        referenceFiles: updated.referenceFiles ?? [],
        previousScripts: updated.previousScripts ?? [],
        constraints: updated.constraints ?? [],
        researchQuestions: updated.researchQuestions ?? [],
        keywords: updated.keywords ?? [],
      },
    };
  }
}

export interface ChatJsonCompletionResult {
  content: string;
  finishReason?: string | null;
}

export interface ChatJsonTransportRequest {
  role: ModelRole;
  system: string;
  user: string;
  temperature: number;
  maxTokens: number;
  disableThinking?: boolean;
  signal?: AbortSignal;
}

export interface ChatJsonTransport {
  readonly providerName: string;
  readonly modelName: string;
  completeChatJson(req: ChatJsonTransportRequest): Promise<ChatJsonCompletionResult>;
}

interface OpenAIChatCompletionResponse {
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      content?: string | null;
    };
  }>;
  error?: {
    message?: string;
  };
}

const ROLE_MAX_TOKENS: Record<ModelRole, number> = {
  ask_brief: 2048,
  chat_brief: 3072,
  outline: 8192,
  writer: 8192,
  verifier: 8192,
};

const MAX_TOKENS_CEILING = 16384;
const STANDARD_MAX_TOKENS_CAP = 8192;

function computeInitialMaxTokens(modelName: string, role: ModelRole): number {
  const base = ROLE_MAX_TOKENS[role];
  const isReasoningModel = /reasoner|r1\b|thinking|v4/i.test(modelName);
  if (!isReasoningModel) {
    return base;
  }
  if (role === "outline" || role === "writer" || role === "verifier") {
    return MAX_TOKENS_CEILING;
  }
  return Math.max(base, 4096);
}

const MAX_MICROTASK_ATTEMPTS = 4;

class OpenAIChatJsonTransport implements ChatJsonTransport {
  readonly providerName = "deepseek";
  readonly modelName: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(
    config: Pick<HarnessConfig, "modelApiKey" | "modelName" | "modelBaseUrl" | "modelTimeoutMs">,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.apiKey = config.modelApiKey;
    this.modelName = config.modelName;
    this.baseUrl = config.modelBaseUrl
      .trim()
      .replace(/\/+$/, "")
      .replace(/\/chat\/completions$/i, "");
    this.timeoutMs =
      Number.isFinite(config.modelTimeoutMs) && config.modelTimeoutMs > 0
        ? config.modelTimeoutMs
        : 180_000;
    this.fetchImpl = fetchImpl;
  }

  async completeChatJson(req: ChatJsonTransportRequest): Promise<ChatJsonCompletionResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onExternalAbort = () => controller.abort();
    if (req.signal) {
      if (req.signal.aborted) {
        controller.abort();
      } else {
        req.signal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    try {
      const bodyPayload: Record<string, unknown> = {
        model: this.modelName,
        temperature: req.temperature,
        max_tokens: req.maxTokens,
        stream: false,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
      };
      if (req.disableThinking) {
        bodyPayload.thinking = { type: "disabled" };
      }

      const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(bodyPayload),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errText = redactSecret(await response.text().catch(() => ""), this.apiKey);
        const err = new Error(`DeepSeek API lỗi HTTP ${response.status}: ${errText.slice(0, 240)}`) as Error & {
          httpStatus?: number;
        };
        err.httpStatus = response.status;
        throw err;
      }

      let payload: OpenAIChatCompletionResponse;
      try {
        payload = (await response.json()) as OpenAIChatCompletionResponse;
      } catch (parseErr) {
        throw new Error(
          `DeepSeek API trả về dữ liệu không phải JSON hợp lệ cho vai trò ${req.role}: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
        );
      }

      const choice = payload.choices?.[0];
      if (choice?.finish_reason === "content_filter") {
        throw new Error(
          `Phản hồi DeepSeek API bị chặn bởi bộ lọc nội dung (finish_reason=content_filter) cho vai trò ${req.role}.`,
        );
      }

      const content = choice?.message?.content;
      if (!content || !content.trim()) {
        if (choice?.finish_reason === "length") {
          return { content: "", finishReason: "length" };
        }
        const reason =
          payload.error?.message ??
          (payload.choices && payload.choices.length > 0 ? "empty message content" : "empty choices");
        throw new Error(
          `DeepSeek API không trả nội dung cho vai trò ${req.role}: ${redactSecret(reason, this.apiKey)}`,
        );
      }

      return {
        content,
        finishReason: choice?.finish_reason ?? "stop",
      };
    } catch (error) {
      if (req.signal?.aborted) {
        const abortErr = new Error(`Yêu cầu gọi model bị hủy cho vai trò ${req.role}.`) as Error & {
          code?: string;
        };
        abortErr.name = "AbortError";
        abortErr.code = "ABORTED";
        throw abortErr;
      }
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw new Error(`DeepSeek API vượt quá thời gian chờ (${this.timeoutMs}ms) cho vai trò ${req.role}`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
      if (req.signal) {
        req.signal.removeEventListener("abort", onExternalAbort);
      }
    }
  }
}

export class TransportBackedModelAdapter implements ModelAdapter {
  readonly providerName: string;
  readonly modelName: string;
  private readonly transport: ChatJsonTransport;
  private readonly retryBaseDelayMs: number;
  private readonly signal?: AbortSignal;
  private progressListener?: ModelProgressListener;
  private checkpointStore?: TaskCheckpointStore;
  private checkpointRunId?: string;

  constructor(
    transport: ChatJsonTransport,
    options: {
      progressListener?: ModelProgressListener;
      retryBaseDelayMs?: number;
      signal?: AbortSignal;
    } = {},
  ) {
    this.transport = transport;
    this.providerName = transport.providerName;
    this.modelName = transport.modelName;
    this.progressListener = options.progressListener;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 1500;
    this.signal = options.signal;
  }

  setProgressListener(listener?: ModelProgressListener): void {
    this.progressListener = listener;
  }

  setCheckpointContext(store?: TaskCheckpointStore, runId?: string): void {
    this.checkpointStore = store;
    this.checkpointRunId = runId;
  }

  private assertNotAborted(role: ModelRole): void {
    if (this.signal?.aborted) {
      const abortErr = new Error(`Yêu cầu gọi model bị hủy cho vai trò ${role}.`) as Error & {
        code?: string;
      };
      abortErr.name = "AbortError";
      abortErr.code = "ABORTED";
      throw abortErr;
    }
  }

  private async sleepBackoff(attempt: number): Promise<void> {
    if (this.retryBaseDelayMs <= 0 || this.signal?.aborted) return;
    const delay = Math.min(this.retryBaseDelayMs * Math.pow(2, attempt - 1), 8000);
    await new Promise((resolve) => setTimeout(resolve, delay));
  }

  private isNonRetryableError(err: unknown): boolean {
    if (this.signal?.aborted) return true;
    const typed = err as { httpStatus?: number; code?: string; name?: string } | undefined;
    if (!typed) return false;
    if (typed.httpStatus === 401 || typed.httpStatus === 403) return true;
    if (typed.name === "AbortError") return true;
    if (
      typed.code === "AUTH" ||
      typed.code === "ABORTED" ||
      typed.code === "NO_MODEL" ||
      typed.code === "NO_ADAPTER"
    ) {
      return true;
    }
    return false;
  }

  private emitProgress(event: ModelProgressEvent): void {
    try {
      this.progressListener?.(event);
    } catch {
      // Progress listener failures must never break model execution
    }
  }

  private buildRolePrompt(role: ModelRole, input: Record<string, unknown>): {
    system: string;
    user: string;
    temperature: number;
  } {
    switch (role) {
      case "ask_brief": {
        const p = buildBriefQuestionPrompt(input.brief as CreatorBrief);
        return { system: p.system, user: p.user, temperature: 0.2 };
      }
      case "outline": {
        const p = buildOutlinePrompt({
          brief: input.brief as CreatorBrief,
          sources: (input.sources as Source[]) ?? [],
          passages: (input.passages as Passage[]) ?? [],
          nextVersion: Number(input.nextVersion ?? 1),
          revisionNote: input.revisionNote as string | undefined,
          previousErrors: input.previousErrors as string[] | undefined,
        });
        return { system: p.system, user: p.user, temperature: 0.3 };
      }
      case "writer": {
        const p = buildWriterPrompt({
          brief: input.brief as CreatorBrief,
          outline: input.outline as Outline,
          sources: (input.sources as Source[]) ?? [],
          passages: (input.passages as Passage[]) ?? [],
          nextVersion: Number(input.nextVersion ?? 1),
          revisionNote: input.revisionNote as string | undefined,
          previousDraft: input.previousDraft as DraftBundle | undefined,
          technicalErrors: input.technicalErrors as TechnicalError[] | undefined,
        });
        return { system: p.system, user: p.user, temperature: 0.45 };
      }
      case "verifier": {
        const p = buildVerifierPrompt({
          brief: input.brief as CreatorBrief,
          draft: input.draft as DraftBundle,
          sources: (input.sources as Source[]) ?? [],
          passages: (input.passages as Passage[]) ?? [],
          previousErrors: input.previousErrors as TechnicalError[] | undefined,
        });
        return { system: p.system, user: p.user, temperature: 0.0 };
      }
      case "chat_brief": {
        const p = buildChatBriefPrompt({
          history: (input.history as ChatTurnMessage[]) ?? [],
          currentDraftBrief: (input.currentDraftBrief as Partial<CreatorBrief>) ?? {},
        });
        return { system: p.system, user: p.user, temperature: 0.4 };
      }
      default: {
        const exhaustive: never = role;
        throw new Error(`Vai trò model không được hỗ trợ: ${String(exhaustive)}`);
      }
    }
  }

  private async requestChatJson(
    role: ModelRole,
    system: string,
    user: string,
    temperature: number,
    initialMaxTokens: number,
  ): Promise<unknown> {
    this.assertNotAborted(role);
    const prefersDisabledThinking = /deepseek.*v4|v4.*flash/i.test(this.modelName);

    const callOnce = (maxTokens: number, disableThinking: boolean) =>
      this.transport.completeChatJson({
        role,
        system,
        user,
        temperature,
        maxTokens,
        disableThinking,
        signal: this.signal,
      });

    let usedMaxTokens = initialMaxTokens;
    let disableThinking = prefersDisabledThinking;
    let completion: ChatJsonCompletionResult;
    try {
      completion = await callOnce(usedMaxTokens, disableThinking);
    } catch (err) {
      const httpStatus = (err as { httpStatus?: number })?.httpStatus;
      const msg = err instanceof Error ? err.message : "";
      if (httpStatus === 400 && disableThinking && /thinking/i.test(msg)) {
        disableThinking = false;
        completion = await callOnce(usedMaxTokens, false);
      } else if (httpStatus === 400 && usedMaxTokens > STANDARD_MAX_TOKENS_CAP && /max_tokens/i.test(msg)) {
        usedMaxTokens = STANDARD_MAX_TOKENS_CAP;
        completion = await callOnce(usedMaxTokens, disableThinking);
      } else {
        throw err;
      }
    }

    // If output hit length limit below ceiling (e.g. reasoning model emitting reasoning_content), retry once with ceiling
    if (completion.finishReason === "length" && usedMaxTokens < MAX_TOKENS_CEILING) {
      usedMaxTokens = MAX_TOKENS_CEILING;
      completion = await callOnce(usedMaxTokens, disableThinking);
    }

    if (completion.finishReason === "length") {
      throw new Error(
        `Phản hồi model bị cắt cụt (finish_reason=length) cho vai trò ${role}.`,
      );
    }
    if (!completion.content || !completion.content.trim()) {
      throw new Error(`Model không trả nội dung cho vai trò ${role}.`);
    }

    return extractJsonFromModelText(completion.content);
  }

  private async generateWriterSequential(input: Record<string, unknown>): Promise<DraftBundle> {
    const brief = input.brief as CreatorBrief;
    const outline = input.outline as Outline;
    const sources = (input.sources as Source[]) ?? [];
    const passages = (input.passages as Passage[]) ?? [];
    const nextVersion = Number(input.nextVersion ?? 1);
    const revisionNote = input.revisionNote as string | undefined;
    const previousDraft = input.previousDraft as DraftBundle | undefined;
    const technicalErrors = (input.technicalErrors as TechnicalError[] | undefined) ?? [];

    const validPassageIds = new Set(passages.map((p) => p.passageId));
    const prevSceneMap = new Map((previousDraft?.scenes ?? []).map((s) => [s.sceneId, s]));
    const totalSteps = outline.scenes.length + 1;
    const writerSig = sha256Short(
      `${outline.version}|${nextVersion}|${revisionNote ?? ""}|${outline.scenes.map((s) => s.sceneId).join(",")}`,
      12,
    );

    const savedCkpt =
      this.checkpointStore && this.checkpointRunId
        ? this.checkpointStore.load(this.checkpointRunId).writer
        : undefined;
    const cachedScenes: Record<string, DraftScene> =
      savedCkpt && savedCkpt.signature === writerSig ? { ...savedCkpt.scenes } : {};
    let cachedMeta = savedCkpt && savedCkpt.signature === writerSig ? savedCkpt.meta : undefined;

    // If technical repair loop flagged specific scenes, invalidate ONLY those broken scenes
    if (technicalErrors.length > 0) {
      for (const sc of outline.scenes) {
        if (technicalErrors.some((e) => !e.location || e.location.includes(sc.sceneId))) {
          delete cachedScenes[sc.sceneId];
        }
      }
    }

    const tasks: TaskItemProgress[] = [
      ...outline.scenes.map((sc) => ({
        id: `scene:${sc.sceneId}`,
        label: `Viết Cảnh ${sc.sceneId}`,
        status: (cachedScenes[sc.sceneId] ? "done" : "pending") as TaskItemProgress["status"],
        skippedCached: Boolean(cachedScenes[sc.sceneId]),
      })),
      {
        id: "meta",
        label: "Chốt tiêu đề & mô tả",
        status: (cachedMeta ? "done" : "pending") as TaskItemProgress["status"],
        skippedCached: Boolean(cachedMeta),
      },
    ];

    const completedScenes: DraftScene[] = [];
    const prefersDisabledThinking = /deepseek.*v4|v4.*flash/i.test(this.modelName);
    const sceneMaxTokens = prefersDisabledThinking ? 1024 : computeInitialMaxTokens(this.modelName, "ask_brief");
    const metaMaxTokens = prefersDisabledThinking ? 512 : computeInitialMaxTokens(this.modelName, "ask_brief");

    const doneCount = () => tasks.filter((t) => t.status === "done").length;

    // Emit any previously saved scenes immediately so UI displays them right away
    for (const sc of outline.scenes) {
      if (cachedScenes[sc.sceneId]) {
        this.emitProgress({
          role: "writer",
          stepIndex: doneCount(),
          totalSteps,
          stage: `Giữ lại Cảnh ${sc.sceneId} đã xong trước đó`,
          tasks: tasks.map((t) => ({ ...t })),
          completedScene: cachedScenes[sc.sceneId],
        });
      }
    }

    for (let i = 0; i < outline.scenes.length; i += 1) {
      const scOutline = outline.scenes[i];
      const taskItem = tasks[i];

      if (cachedScenes[scOutline.sceneId]) {
        completedScenes.push(cachedScenes[scOutline.sceneId]);
        continue;
      }

      const sceneErrors = technicalErrors.filter(
        (e) => !e.location || e.location.includes(scOutline.sceneId),
      );
      const p = buildSingleSceneWriterPrompt({
        brief,
        outlineVersion: outline.version,
        sceneOutline: scOutline,
        sceneIndex: i,
        totalScenes: outline.scenes.length,
        sources,
        passages,
        completedScenes,
        revisionNote,
        previousScene: prevSceneMap.get(scOutline.sceneId),
        technicalErrors: sceneErrors.length > 0 ? sceneErrors : undefined,
      });

      let parsedScene: DraftScene | null = null;
      let lastErr: unknown;
      for (let attempt = 1; attempt <= MAX_MICROTASK_ATTEMPTS; attempt += 1) {
        taskItem.status = attempt === 1 ? "running" : "retrying";
        taskItem.attempt = attempt;
        taskItem.maxAttempts = MAX_MICROTASK_ATTEMPTS;
        this.emitProgress({
          role: "writer",
          stepIndex: Math.min(totalSteps, doneCount() + 1),
          totalSteps,
          stage:
            attempt === 1
              ? `Đang viết Cảnh ${scOutline.sceneId} (${doneCount() + 1}/${totalSteps})...`
              : `Tự động thử lại Cảnh ${scOutline.sceneId} (lần ${attempt}/${MAX_MICROTASK_ATTEMPTS})...`,
          tasks: tasks.map((t) => ({ ...t })),
        });

        try {
          const raw = (await this.requestChatJson(
            "writer",
            p.system,
            p.user,
            0.45,
            sceneMaxTokens,
          )) as Record<string, unknown>;
          const rawPids = Array.isArray(raw.passageIds)
            ? raw.passageIds.filter((x): x is string => typeof x === "string" && validPassageIds.has(x.trim()))
            : [];
          const normalized = DraftSceneSchema.parse({
            sceneId: scOutline.sceneId,
            narration: typeof raw.narration === "string" ? raw.narration : "",
            visualCue: typeof raw.visualCue === "string" ? raw.visualCue : scOutline.purpose,
            seconds:
              typeof raw.seconds === "number" && Number.isFinite(raw.seconds) && raw.seconds > 0
                ? Math.round(raw.seconds)
                : scOutline.seconds,
            passageIds: [...new Set(rawPids)],
          });
          parsedScene = normalized;
          break;
        } catch (err) {
          lastErr = err;
          if (this.isNonRetryableError(err) || attempt >= MAX_MICROTASK_ATTEMPTS) {
            break;
          }
          await this.sleepBackoff(attempt);
        }
      }

      if (!parsedScene) {
        taskItem.status = "failed";
        this.emitProgress({
          role: "writer",
          stepIndex: doneCount(),
          totalSteps,
          stage: `Cảnh ${scOutline.sceneId} chưa hoàn tất sau ${MAX_MICROTASK_ATTEMPTS} lần thử (các cảnh trước đã lưu an toàn)`,
          tasks: tasks.map((t) => ({ ...t })),
        });
        throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
      }

      completedScenes.push(parsedScene);
      taskItem.status = "done";
      if (this.checkpointStore && this.checkpointRunId) {
        this.checkpointStore.saveWriterScene(this.checkpointRunId, writerSig, parsedScene);
      }
      this.emitProgress({
        role: "writer",
        stepIndex: doneCount(),
        totalSteps,
        stage: `Đã xong Cảnh ${scOutline.sceneId} (${doneCount()}/${totalSteps})`,
        tasks: tasks.map((t) => ({ ...t })),
        completedScene: parsedScene,
      });
    }

    const metaTask = tasks[tasks.length - 1];
    if (!cachedMeta) {
      const metaPrompt = buildDraftMetaWriterPrompt({
        brief,
        scenes: completedScenes,
        revisionNote,
        previousTitle: previousDraft?.title,
        previousDescription: previousDraft?.description,
      });
      let lastMetaErr: unknown;
      for (let attempt = 1; attempt <= MAX_MICROTASK_ATTEMPTS; attempt += 1) {
        metaTask.status = attempt === 1 ? "running" : "retrying";
        metaTask.attempt = attempt;
        metaTask.maxAttempts = MAX_MICROTASK_ATTEMPTS;
        this.emitProgress({
          role: "writer",
          stepIndex: totalSteps,
          totalSteps,
          stage:
            attempt === 1
              ? `Đang chốt tiêu đề & mô tả video (${totalSteps}/${totalSteps})...`
              : `Tự động thử lại chốt tiêu đề & mô tả (lần ${attempt}/${MAX_MICROTASK_ATTEMPTS})...`,
          tasks: tasks.map((t) => ({ ...t })),
        });
        try {
          const rawMeta = (await this.requestChatJson(
            "writer",
            metaPrompt.system,
            metaPrompt.user,
            0.35,
            metaMaxTokens,
          )) as Record<string, unknown>;
          const title =
            typeof rawMeta.title === "string" && rawMeta.title.trim().length > 0
              ? rawMeta.title.trim()
              : brief.topic;
          const description =
            typeof rawMeta.description === "string" && rawMeta.description.trim().length > 0
              ? rawMeta.description.trim()
              : `Video giáo dục về chủ đề ${brief.topic}.`;
          cachedMeta = { title, description };
          break;
        } catch (err) {
          lastMetaErr = err;
          if (this.isNonRetryableError(err) || attempt >= MAX_MICROTASK_ATTEMPTS) {
            break;
          }
          await this.sleepBackoff(attempt);
        }
      }
      if (!cachedMeta) {
        metaTask.status = "failed";
        throw lastMetaErr instanceof Error ? lastMetaErr : new Error(String(lastMetaErr));
      }
      if (this.checkpointStore && this.checkpointRunId) {
        this.checkpointStore.saveWriterMeta(this.checkpointRunId, writerSig, cachedMeta);
      }
    }

    metaTask.status = "done";
    if (this.checkpointStore && this.checkpointRunId) {
      this.checkpointStore.clearWriter(this.checkpointRunId);
    }

    this.emitProgress({
      role: "writer",
      stepIndex: totalSteps,
      totalSteps,
      stage: `Đã viết xong toàn bộ ${completedScenes.length} cảnh!`,
      tasks: tasks.map((t) => ({ ...t })),
      partialTitle: cachedMeta.title,
      partialDescription: cachedMeta.description,
    });

    return {
      version: nextVersion,
      outlineVersion: outline.version,
      title: cachedMeta.title,
      description: cachedMeta.description,
      scenes: completedScenes,
      revisionNote: revisionNote || undefined,
    };
  }

  private async generateVerifierSequential(input: Record<string, unknown>): Promise<VerifierModelOutput> {
    const brief = input.brief as CreatorBrief;
    const draft = input.draft as DraftBundle;
    const sources = (input.sources as Source[]) ?? [];
    const passages = (input.passages as Passage[]) ?? [];
    const previousErrors = (input.previousErrors as TechnicalError[] | undefined) ?? [];

    const totalSteps = draft.scenes.length + 1;
    const verifierSig = sha256Short(
      `${draft.version}|${passages.map((p) => p.passageId).join(",")}`,
      12,
    );
    const savedCkpt =
      this.checkpointStore && this.checkpointRunId
        ? this.checkpointStore.load(this.checkpointRunId).verifier
        : undefined;
    const cachedScopes: Record<string, VerifierModelOutput> =
      savedCkpt && savedCkpt.signature === verifierSig ? { ...savedCkpt.scopes } : {};

    // If technical repair loop flagged specific scopes, re-verify ONLY those scopes
    if (previousErrors.length > 0) {
      if (previousErrors.some((e) => !e.location || e.location === "title" || e.location === "description")) {
        delete cachedScopes["meta"];
      }
      for (const sc of draft.scenes) {
        if (previousErrors.some((e) => !e.location || e.location.includes(sc.sceneId))) {
          delete cachedScopes[sc.sceneId];
        }
      }
    }

    const tasks: TaskItemProgress[] = [
      {
        id: "verify:meta",
        label: "Kiểm chứng tiêu đề & mô tả",
        status: (cachedScopes["meta"] ? "done" : "pending") as TaskItemProgress["status"],
        skippedCached: Boolean(cachedScopes["meta"]),
      },
      ...draft.scenes.map((sc) => ({
        id: `verify:${sc.sceneId}`,
        label: `Kiểm chứng Cảnh ${sc.sceneId}`,
        status: (cachedScopes[sc.sceneId] ? "done" : "pending") as TaskItemProgress["status"],
        skippedCached: Boolean(cachedScopes[sc.sceneId]),
      })),
    ];

    const doneCount = () => tasks.filter((t) => t.status === "done").length;
    const prefersDisabledThinking = /deepseek.*v4|v4.*flash/i.test(this.modelName);
    const scopeMaxTokens = prefersDisabledThinking ? 1200 : computeInitialMaxTokens(this.modelName, "chat_brief");

    const mergedClaims: VerifierModelOutput["claims"] = [];
    const mergedLinks: VerifierModelOutput["evidenceLinks"] = [];
    const seenLinkKeys = new Set<string>();
    let claimCounter = 0;

    const normalizeChunk = (chunkRaw: unknown): VerifierModelOutput => {
      const obj = (chunkRaw && typeof chunkRaw === "object" ? chunkRaw : {}) as {
        claims?: VerifierModelOutput["claims"];
        evidenceLinks?: VerifierModelOutput["evidenceLinks"];
      };
      return {
        claims: Array.isArray(obj.claims) ? obj.claims : [],
        evidenceLinks: Array.isArray(obj.evidenceLinks) ? obj.evidenceLinks : [],
      };
    };

    const appendChunk = (chunk: VerifierModelOutput) => {
      const localIdMap = new Map<string, string>();
      for (const rawClaim of chunk.claims) {
        if (!rawClaim || typeof rawClaim !== "object") continue;
        const oldId = typeof rawClaim.claimId === "string" ? rawClaim.claimId : "";
        claimCounter += 1;
        const newId = `C${String(claimCounter).padStart(2, "0")}`;
        if (oldId) localIdMap.set(oldId, newId);
        mergedClaims.push({
          ...rawClaim,
          claimId: newId,
        });
      }
      for (const rawLink of chunk.evidenceLinks) {
        if (!rawLink || typeof rawLink !== "object") continue;
        const oldClaimId = typeof rawLink.claimId === "string" ? rawLink.claimId : "";
        const mappedClaimId = localIdMap.get(oldClaimId);
        const passageId = typeof rawLink.passageId === "string" ? rawLink.passageId : "";
        if (!mappedClaimId || !passageId) continue;
        const pairKey = `${mappedClaimId}::${passageId}`;
        if (seenLinkKeys.has(pairKey)) continue;
        seenLinkKeys.add(pairKey);
        mergedLinks.push({
          ...rawLink,
          claimId: mappedClaimId,
        });
      }
    };

    const runScopeWithAutoRetry = async (
      scopeKey: string,
      taskItem: TaskItemProgress,
      system: string,
      user: string,
    ): Promise<VerifierModelOutput> => {
      if (cachedScopes[scopeKey]) {
        return cachedScopes[scopeKey];
      }
      let lastErr: unknown;
      for (let attempt = 1; attempt <= MAX_MICROTASK_ATTEMPTS; attempt += 1) {
        taskItem.status = attempt === 1 ? "running" : "retrying";
        taskItem.attempt = attempt;
        taskItem.maxAttempts = MAX_MICROTASK_ATTEMPTS;
        this.emitProgress({
          role: "verifier",
          stepIndex: Math.min(totalSteps, doneCount() + 1),
          totalSteps,
          stage:
            attempt === 1
              ? `Đang ${taskItem.label.toLowerCase()} (${doneCount() + 1}/${totalSteps})...`
              : `Tự động thử lại ${taskItem.label.toLowerCase()} (lần ${attempt}/${MAX_MICROTASK_ATTEMPTS})...`,
          tasks: tasks.map((t) => ({ ...t })),
          partialClaimsCount: mergedClaims.length,
        });
        try {
          const raw = await this.requestChatJson("verifier", system, user, 0.0, scopeMaxTokens);
          const normalized = normalizeChunk(raw);
          taskItem.status = "done";
          if (this.checkpointStore && this.checkpointRunId) {
            this.checkpointStore.saveVerifierScope(this.checkpointRunId, verifierSig, scopeKey, normalized);
          }
          return normalized;
        } catch (err) {
          lastErr = err;
          if (this.isNonRetryableError(err) || attempt >= MAX_MICROTASK_ATTEMPTS) {
            break;
          }
          await this.sleepBackoff(attempt);
        }
      }
      taskItem.status = "failed";
      this.emitProgress({
        role: "verifier",
        stepIndex: doneCount(),
        totalSteps,
        stage: `${taskItem.label} chưa hoàn tất sau ${MAX_MICROTASK_ATTEMPTS} lần thử (các phần trước đã lưu an toàn)`,
        tasks: tasks.map((t) => ({ ...t })),
        partialClaimsCount: mergedClaims.length,
      });
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
    };

    // Step 1: verify title & description
    const metaErrors = previousErrors.filter(
      (e) => !e.location || e.location === "title" || e.location === "description",
    );
    const metaPrompt = buildSingleScopeVerifierPrompt({
      brief,
      scope: "meta",
      title: draft.title,
      description: draft.description,
      sources,
      passages,
      previousErrors: metaErrors.length > 0 ? metaErrors : undefined,
    });
    const metaChunk = await runScopeWithAutoRetry("meta", tasks[0], metaPrompt.system, metaPrompt.user);
    appendChunk(metaChunk);
    this.emitProgress({
      role: "verifier",
      stepIndex: doneCount(),
      totalSteps,
      stage: `Đã kiểm chứng tiêu đề & mô tả (${doneCount()}/${totalSteps})`,
      tasks: tasks.map((t) => ({ ...t })),
      completedScope: "meta",
      partialClaimsCount: mergedClaims.length,
    });

    // Steps 2..N+1: verify each scene sequentially
    for (let i = 0; i < draft.scenes.length; i += 1) {
      const sc = draft.scenes[i];
      const scErrors = previousErrors.filter(
        (e) => !e.location || e.location.includes(sc.sceneId),
      );
      const scPrompt = buildSingleScopeVerifierPrompt({
        brief,
        scope: "scene",
        scene: sc,
        sources,
        passages,
        previousErrors: scErrors.length > 0 ? scErrors : undefined,
      });
      const scChunk = await runScopeWithAutoRetry(sc.sceneId, tasks[i + 1], scPrompt.system, scPrompt.user);
      appendChunk(scChunk);
      this.emitProgress({
        role: "verifier",
        stepIndex: doneCount(),
        totalSteps,
        stage: `Đã kiểm chứng xong Cảnh ${sc.sceneId} (${doneCount()}/${totalSteps})`,
        tasks: tasks.map((t) => ({ ...t })),
        completedScope: sc.sceneId,
        partialClaimsCount: mergedClaims.length,
      });
    }

    if (this.checkpointStore && this.checkpointRunId) {
      this.checkpointStore.clearVerifier(this.checkpointRunId);
    }

    return {
      claims: mergedClaims,
      evidenceLinks: mergedLinks,
    };
  }

  async generate(role: ModelRole, input: Record<string, unknown>): Promise<unknown> {
    if (role === "writer") {
      const outline = input.outline as Outline | undefined;
      if (outline && Array.isArray(outline.scenes) && outline.scenes.length > 1) {
        return this.generateWriterSequential(input);
      }
    }
    if (role === "verifier") {
      const draft = input.draft as DraftBundle | undefined;
      if (draft && Array.isArray(draft.scenes) && draft.scenes.length > 1) {
        return this.generateVerifierSequential(input);
      }
    }
    const { system, user, temperature } = this.buildRolePrompt(role, input);
    const initialMaxTokens = computeInitialMaxTokens(this.modelName, role);
    return this.requestChatJson(role, system, user, temperature, initialMaxTokens);
  }
}

export class DeepSeekModelAdapter extends TransportBackedModelAdapter {
  constructor(
    config: Pick<HarnessConfig, "modelApiKey" | "modelName" | "modelBaseUrl" | "modelTimeoutMs">,
    fetchImpl: typeof fetch = fetch,
    progressListener?: ModelProgressListener,
    options: { retryBaseDelayMs?: number } = {},
  ) {
    super(new OpenAIChatJsonTransport(config, fetchImpl), {
      progressListener,
      retryBaseDelayMs: options.retryBaseDelayMs,
    });
  }
}

export function createTransportModelAdapter(
  transport: ChatJsonTransport,
  options: {
    progressListener?: ModelProgressListener;
    retryBaseDelayMs?: number;
    signal?: AbortSignal;
  } = {},
): ModelAdapter {
  return new TransportBackedModelAdapter(transport, options);
}

export function createModelAdapter(
  config: HarnessConfig,
  mockOptions?: MockModelOptions,
): ModelAdapter {
  if (config.mode === "live") {
    return new DeepSeekModelAdapter(config);
  }
  return new MockModelAdapter(mockOptions);
}

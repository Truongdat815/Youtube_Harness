/**
 * YouTube Script Harness — DSH-native Cordis Host Plugin (`@local/dsh-youtube-script-harness`).
 *
 * Exposes the full YouTube Script Harness workflow inside DeepSeek Harness Desktop (`dsh`):
 * - 16 native tools (`ysh_news_sources`, `ysh_scan_news`, `ysh_news` + legacy aliases
 *   `ysh_clubs`, `ysh_scan_clubs`, `ysh_club_news`, plus `ysh_start`, `ysh_answer`,
 *   `ysh_approve_outline`, `ysh_revise`, `ysh_recheck`, `ysh_approve_final`,
 *   `ysh_export`, `ysh_render_video`, `ysh_show`, `ysh_list`)
 * - Bundled `youtube-script-harness` skill registered on `ctx.skills`
 * - Per-agent prompt context on `agent/created` (survives `/compact`)
 * - Pre-execute guardrails on `tools/pre-execute` protecting `.env`, `runs/*.json`, and `runs/_club-news/**`
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { evaluateYshGuard } from './lib/guards.js'
import { resolveProjectRoot, runHarnessCli } from './lib/runner.js'
import {
  runDshAnswer,
  runDshApproveFinal,
  runDshApproveOutline,
  runDshExport,
  runDshNewsList,
  runDshNewsSources,
  runDshRecheck,
  runDshRenderVideo,
  runDshRevise,
  runDshScanNews,
  runDshStart,
} from './lib/workflow-bridge.js'

export const name = 'youtube-script-harness'
export const inject = ['skills', 'tools', 'systemPrompt', 'workingDirectory', 'llm']

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))
const SKILL_FILE = path.join(PLUGIN_DIR, 'skills', 'youtube-script-harness', 'SKILL.md')
const CONTEXT_ORDER = 1010

function warn(ctx, message) {
  if (typeof ctx.logger?.warn === 'function') {
    ctx.logger.warn(`youtube-script-harness: ${message}`)
  }
}

function getSessionCwd(ctx, agent) {
  try {
    return agent === undefined ? undefined : ctx.workingDirectory.get(agent.session)
  } catch {
    return undefined
  }
}

function renderResult(value) {
  if (!value || typeof value !== 'object') {
    return [{ type: 'text', text: 'Không có dữ liệu trả về từ YouTube Script Harness.' }]
  }
  if (!value.ok) {
    return [{ type: 'text', text: `LỖI (${value.exitCode ?? 1}): ${value.error ?? 'Unknown error'}` }]
  }
  return [{ type: 'text', text: JSON.stringify(value.data ?? {}, null, 2) }]
}

const STANDARD_OUTPUT = {
  schema: {
    type: 'object',
    properties: {
      ok: { type: 'boolean' },
      exitCode: { type: 'integer' },
      data: {},
      error: { type: 'string' },
    },
    required: ['ok', 'exitCode'],
  },
  render: (_args, value) => renderResult(value),
}

function pushOpt(args, flag, value) {
  if (typeof value === 'string' && value.trim().length > 0) {
    args.push(flag, value.trim())
  }
}

function createTools(ctx, pluginConfig) {
  const defaultMode = pluginConfig?.defaultMode === 'mock' ? 'mock' : 'live'
  const rootFor = (exec) => resolveProjectRoot(pluginConfig?.projectDir, getSessionCwd(ctx, exec?.agent))

  const newsSourcesParams = {
    type: 'object',
    additionalProperties: false,
    properties: {
      action: {
        type: 'string',
        enum: ['list', 'upsert', 'toggle', 'remove'],
        description: 'Hành động: list (xem danh sách), upsert (thêm/sửa), toggle (bật/tắt), remove (xóa).',
      },
      id: { type: 'string', description: 'Mã slug nguồn tin (ví dụ: deepseek-harness-releases, aws-devops-blog).' },
      name: { type: 'string', description: 'Tên hiển thị của nguồn tin (bắt buộc khi tạo mới).' },
      provider: {
        type: 'string',
        enum: ['tavily', 'github_releases', 'github_trending'],
        description: 'Loại nguồn: tavily (Search+Extract website), github_releases (release repo), github_trending (repo nổi bật).',
      },
      repository: { type: 'string', description: 'Repo dạng owner/repo (dùng cho provider="github_releases").' },
      queries: {
        type: 'array',
        items: { type: 'string' },
        description: 'Danh sách 1–5 từ khóa tìm kiếm (dùng cho provider="tavily").',
      },
      includeDomains: {
        type: 'array',
        items: { type: 'string' },
        description: 'Giới hạn domain tìm kiếm (ví dụ ["aws.amazon.com", "dev.to"]).',
      },
      excludeDomains: {
        type: 'array',
        items: { type: 'string' },
        description: 'Danh sách domain loại trừ.',
      },
      includePathPrefixes: {
        type: 'array',
        items: { type: 'string' },
        description: 'Giới hạn phạm vi đường dẫn URL (ví dụ ["/blogs/devops"]).',
      },
      trendingPeriod: {
        type: 'string',
        enum: ['daily', 'weekly', 'monthly'],
        description: 'Kỳ Trending GitHub (bản đầu dùng weekly).',
      },
      trendingLanguage: { type: 'string', description: 'Ngôn ngữ lập trình lọc trên GitHub Trending (tùy chọn).' },
      homepageUrl: { type: 'string', description: 'Link trang chủ nguồn tin (tùy chọn).' },
      enabled: { type: 'boolean', description: 'Bật/tắt khi tạo, cập nhật hoặc toggle.' },
      maxResults: {
        type: 'integer',
        minimum: 1,
        maximum: 10,
        description: 'Số mục tối đa lấy cho mỗi nguồn khi quét (1–10).',
      },
      notes: { type: 'string', description: 'Ghi chú tùy chọn.' },
      sourcesFile: { type: 'string', description: 'Đường dẫn file cấu hình JSON tùy chỉnh.' },
      clubId: { type: 'string', description: 'Bí danh cũ của id.' },
      clubName: { type: 'string', description: 'Bí danh cũ của name.' },
      clubsFile: { type: 'string', description: 'Bí danh cũ của sourcesFile.' },
    },
  }

  const scanNewsParams = {
    type: 'object',
    additionalProperties: false,
    properties: {
      latest: {
        type: 'integer',
        minimum: 1,
        maximum: 20,
        description: 'Chỉ dùng khi người dùng muốn xem các mục mới nhất bất kể tuần; không tự ý gọi thay cho yêu cầu theo tuần.',
      },
      sourceIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Chỉ quét các mã nguồn cụ thể trong news-sources.json (bỏ trống để quét tất cả nguồn đang bật).',
      },
      week: {
        type: 'string',
        enum: ['current', 'previous'],
        description: 'Quét theo tuần hiện tại hoặc tuần trước (Asia/Ho_Chi_Minh).',
      },
      from: { type: 'string', description: 'Ngày bắt đầu YYYY-MM-DD (dùng cùng to).' },
      to: { type: 'string', description: 'Ngày kết thúc YYYY-MM-DD (dùng cùng from).' },
      sourcesFile: { type: 'string' },
      clubIds: { type: 'array', items: { type: 'string' }, description: 'Bí danh cũ của sourceIds.' },
      clubsFile: { type: 'string', description: 'Bí danh cũ của sourcesFile.' },
      runsDir: { type: 'string' },
    },
  }

  const newsListParams = {
    type: 'object',
    additionalProperties: false,
    properties: {
      week: {
        type: 'string',
        enum: ['current', 'previous'],
        description: 'Chọn tuần hiện tại (current) hoặc tuần trước (previous).',
      },
      from: { type: 'string', description: 'Ngày bắt đầu YYYY-MM-DD (dùng cùng to).' },
      to: { type: 'string', description: 'Ngày kết thúc YYYY-MM-DD (dùng cùng from).' },
      refresh: {
        type: 'boolean',
        description: 'Đặt true để quét trực tiếp các nguồn trước khi liệt kê.',
      },
      latest: {
        type: 'integer',
        minimum: 1,
        maximum: 20,
        description: 'Khi quét trực tiếp, lấy N mục mới nhất cho mỗi nguồn.',
      },
      sourceIds: { type: 'array', items: { type: 'string' } },
      sourcesFile: { type: 'string' },
      clubIds: { type: 'array', items: { type: 'string' }, description: 'Bí danh cũ của sourceIds.' },
      clubsFile: { type: 'string', description: 'Bí danh cũ của sourcesFile.' },
      runsDir: { type: 'string' },
    },
  }

  const selectionObjectSchema = {
    type: 'object',
    description: 'Chọn 1–5 mã bài/mục đủ điều kiện (contentStatus !== snippet_only/unavailable): { window: { from, to, timezone? }, postIds: ["CN-..."] }.',
    properties: {
      window: {
        type: 'object',
        properties: {
          from: { type: 'string' },
          to: { type: 'string' },
          timezone: { type: 'string' },
        },
        required: ['from', 'to'],
      },
      postIds: {
        type: 'array',
        items: { type: 'string' },
      },
    },
    required: ['window', 'postIds'],
  }

  return [
    {
      name: 'ysh_news_sources',
      description:
        'Quản lý danh sách Nguồn tin trong news-sources.json (xem, thêm, sửa, bật/tắt hoặc xóa nguồn tavily, github_releases, github_trending) trực tiếp từ chat.',
      parameters: newsSourcesParams,
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        return runDshNewsSources({ projectRoot: rootFor(exec), args })
      },
    },
    {
      name: 'ysh_scan_news',
      description:
        'Quét trực tiếp Bản tin công nghệ từ các nguồn đã bật (GitHub Releases, GitHub Trending + README, và website qua Tavily Search + Extract), lưu vào kho tuần và trả về danh sách ứng viên kèm loại tin, mốc thời gian, link gốc và trạng thái nội dung.',
      parameters: scanNewsParams,
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        return runDshScanNews({ projectRoot: rootFor(exec), args, pluginConfig })
      },
    },
    {
      name: 'ysh_news',
      description:
        'Đọc kho Bản tin công nghệ theo tuần (Asia/Ho_Chi_Minh) để người dùng xem mã bài (postId), loại tin (release/repository/article), mốc thời gian, trạng thái chọn (selectable) và link gốc trước khi chọn cho ysh_start.',
      parameters: newsListParams,
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        return runDshNewsList({ projectRoot: rootFor(exec), args, pluginConfig })
      },
    },
    {
      name: 'ysh_clubs',
      description: 'Bí danh tương thích ngược của ysh_news_sources.',
      parameters: newsSourcesParams,
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        return runDshNewsSources({ projectRoot: rootFor(exec), args })
      },
    },
    {
      name: 'ysh_scan_clubs',
      description: 'Bí danh tương thích ngược của ysh_scan_news.',
      parameters: scanNewsParams,
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        return runDshScanNews({ projectRoot: rootFor(exec), args, pluginConfig })
      },
    },
    {
      name: 'ysh_club_news',
      description: 'Bí danh tương thích ngược của ysh_news.',
      parameters: newsListParams,
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        return runDshNewsList({ projectRoot: rootFor(exec), args, pluginConfig })
      },
    },
    {
      name: 'ysh_start',
      description:
        'Khởi tạo phiên YouTube Script Harness mới từ CreatorBrief (hoặc briefFile), hỗ trợ luồng Bản tin công nghệ qua newsSelection (chọn theo postId đủ nội dung), newsItems (dán thủ công), hoặc newsFile (cùng các bí danh clubNewsSelection/clubPosts/clubNewsFile). Trong DSH mặc định chạy Live bằng model của phiên hiện tại.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          brief: {
            type: 'object',
            description: 'Đối tượng CreatorBrief ({ topic, audience, targetMinutes, creatorAngle, creatorExperiences?, referenceFiles?, previousScripts?, keywords?, researchQuestions? }).',
          },
          briefFile: {
            type: 'string',
            description: 'Đường dẫn file brief JSON có sẵn (ví dụ fixtures/brief.json). Dùng thay cho tham số brief.',
          },
          newsSelection: selectionObjectSchema,
          newsItems: {
            type: 'array',
            description: 'Danh sách 1–5 mục tin nhập trực tiếp kèm link + nội dung gốc đầy đủ.',
            items: { type: 'object' },
          },
          newsFile: {
            type: 'string',
            description: 'Đường dẫn file JSON chứa danh sách mục tin đã chọn.',
          },
          clubNewsSelection: selectionObjectSchema,
          clubPosts: {
            type: 'array',
            description: 'Bí danh cũ của newsItems.',
            items: { type: 'object' },
          },
          clubNewsFile: {
            type: 'string',
            description: 'Bí danh cũ của newsFile.',
          },
          mode: { type: 'string', enum: ['mock', 'live'] },
          runsDir: { type: 'string' },
        },
      },
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        return runDshStart({
          projectRoot: rootFor(exec),
          ctx,
          agent: exec?.agent,
          signal: exec?.signal,
          args,
          defaultMode,
          pluginConfig,
        })
      },
    },
    {
      name: 'ysh_answer',
      description: 'Bổ sung góc nhìn riêng của creator (creatorAngle) cho phiên đang dừng ở AWAITING_BRIEF_ANGLE để tiếp tục thu thập nguồn và lập dàn ý.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string' },
          angle: { type: 'string', description: 'Góc nhìn riêng của creator (tối thiểu 5 ký tự).' },
          runsDir: { type: 'string' },
        },
        required: ['runId', 'angle'],
      },
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        return runDshAnswer({
          projectRoot: rootFor(exec),
          ctx,
          agent: exec?.agent,
          signal: exec?.signal,
          args,
          pluginConfig,
        })
      },
    },
    {
      name: 'ysh_approve_outline',
      description: 'Cổng duyệt 1: Duyệt đúng phiên bản dàn ý (outlineVersion) sau khi creator đồng ý. Kích hoạt Writer viết kịch bản và Verifier kiểm chứng bằng chứng.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string' },
          version: { type: 'integer', minimum: 1 },
          approvedBy: { type: 'string' },
          runsDir: { type: 'string' },
        },
        required: ['runId', 'version'],
      },
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        return runDshApproveOutline({
          projectRoot: rootFor(exec),
          ctx,
          agent: exec?.agent,
          signal: exec?.signal,
          args,
          pluginConfig,
        })
      },
    },
    {
      name: 'ysh_revise',
      description: 'Sửa dàn ý (target="outline") hoặc sửa kịch bản (target="draft") theo ghi chú phản hồi của creator. Tự động hủy duyệt cũ và kiểm chứng lại.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string' },
          target: { type: 'string', enum: ['outline', 'draft'] },
          note: { type: 'string' },
          runsDir: { type: 'string' },
        },
        required: ['runId', 'target', 'note'],
      },
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        return runDshRevise({
          projectRoot: rootFor(exec),
          ctx,
          agent: exec?.agent,
          signal: exec?.signal,
          args,
          pluginConfig,
        })
      },
    },
    {
      name: 'ysh_recheck',
      description: 'Kiểm chứng lại bản nháp hiện tại với tập nguồn mới (sourcesFile) mà không gọi lại Writer. Hủy hiệu lực duyệt cuối cũ nếu có.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string' },
          sourcesFile: { type: 'string' },
          runsDir: { type: 'string' },
        },
        required: ['runId', 'sourcesFile'],
      },
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        return runDshRecheck({
          projectRoot: rootFor(exec),
          ctx,
          agent: exec?.agent,
          signal: exec?.signal,
          args,
          pluginConfig,
        })
      },
    },
    {
      name: 'ysh_approve_final',
      description: 'Cổng duyệt 2: Duyệt cuối đúng cặp phiên bản (draftVersion, reportVersion) kèm quyết định có lý do của creator cho từng cảnh báo mở.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string' },
          draftVersion: { type: 'integer', minimum: 1 },
          reportVersion: { type: 'integer', minimum: 1 },
          decisions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                warningId: { type: 'string' },
                action: { type: 'string', enum: ['keep', 'acknowledge'] },
                reason: { type: 'string' },
              },
              required: ['warningId', 'action', 'reason'],
            },
          },
          approvedBy: { type: 'string' },
          runsDir: { type: 'string' },
        },
        required: ['runId', 'draftVersion', 'reportVersion'],
      },
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        return runDshApproveFinal({ projectRoot: rootFor(exec), args })
      },
    },
    {
      name: 'ysh_export',
      description: 'Xuất đủ 4 tài liệu bàn giao (script.md, evidence.md, youtube-metadata.md chỉ chứa nguồn công khai, run-report.json) sau khi phiên đã FINAL_APPROVED.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string' },
          outDir: { type: 'string' },
          withImages: { type: 'boolean' },
          mode: { type: 'string', enum: ['mock', 'live'] },
          runsDir: { type: 'string' },
        },
        required: ['runId'],
      },
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        return runDshExport({ projectRoot: rootFor(exec), args })
      },
    },
    {
      name: 'ysh_render_video',
      description:
        'Dựng video MP4 1920x1080 30fps kèm giọng đọc tiếng Việt và subtitles.srt cho phiên đã FINAL_APPROVED hoặc EXPORTED. Lưu tại output/<runId>/video/draft-<d>-report-<r>/.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string', description: 'Mã phiên runId đã duyệt cuối.' },
          outDir: { type: 'string', description: 'Thư mục gốc đầu ra (mặc định: output).' },
          mode: { type: 'string', enum: ['mock', 'live'] },
          forceRegenerate: {
            type: 'boolean',
            description: 'Bỏ qua cache ảnh/audio để tạo lại toàn bộ media.',
          },
          runsDir: { type: 'string' },
        },
        required: ['runId'],
      },
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        return runDshRenderVideo({ projectRoot: rootFor(exec), args, pluginConfig })
      },
    },
    {
      name: 'ysh_show',
      description: 'Xem toàn bộ trạng thái, dàn ý, bản nháp, bảng bằng chứng và cảnh báo mở của một phiên runId (chỉ đọc).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string' },
          runsDir: { type: 'string' },
        },
        required: ['runId'],
      },
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const cliArgs = ['show', args.runId]
        pushOpt(cliArgs, '--runs-dir', args?.runsDir)
        return runHarnessCli({ projectRoot: rootFor(exec), args: cliArgs, signal: exec?.signal })
      },
    },
    {
      name: 'ysh_list',
      description: 'Liệt kê toàn bộ các phiên làm việc YouTube Script Harness hiện có trong runsDir (chỉ đọc).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runsDir: { type: 'string' },
        },
      },
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const cliArgs = ['list']
        pushOpt(cliArgs, '--runs-dir', args?.runsDir)
        return runHarnessCli({ projectRoot: rootFor(exec), args: cliArgs, signal: exec?.signal })
      },
    },
  ]
}

function loadBundledSkill() {
  if (!fs.existsSync(SKILL_FILE)) return null
  const raw = fs.readFileSync(SKILL_FILE, 'utf8')
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?/.exec(raw)
  const body = match ? raw.slice(match[0].length).trim() : raw.trim()
  return {
    name: 'youtube-script-harness',
    description:
      'Quy trình sản xuất kịch bản YouTube giáo dục tiếng Việt có kiểm chứng bằng chứng với 2 cổng duyệt bắt buộc (Outline Gate & Final Gate) qua các tool ysh_*.',
    whenToUse:
      'Dùng khi người dùng muốn lên dàn ý, viết, kiểm chứng nguồn, sửa hoặc xuất kịch bản YouTube tiếng Việt bằng YouTube Script Harness.',
    content: body,
    path: SKILL_FILE,
    source: 'runtime',
    provider: 'youtube-script-harness',
    resourceBase: { kind: 'directory', path: path.dirname(SKILL_FILE) },
  }
}

export function apply(ctx, config = {}) {
  const pluginConfig = config ?? {}
  const approvalService = typeof ctx.get === 'function' ? ctx.get('approval') : undefined

  // 1. Register skill
  const skill = loadBundledSkill()
  if (skill) {
    try {
      ctx.skills.register(skill)
    } catch (error) {
      warn(ctx, `cannot register skill "${skill.name}": ${error.message}`)
    }
  }

  // 2. Register all 15 YouTube Script Harness tools
  for (const tool of createTools(ctx, pluginConfig)) {
    try {
      ctx.tools.register({
        ...tool,
        async execute(args, exec) {
          // DSH requires lossless JSON. Omit optional object fields set to undefined.
          const result = await tool.execute(args, exec)
          return JSON.parse(JSON.stringify(result))
        },
      })
    } catch (error) {
      warn(ctx, `cannot register tool "${tool.name}": ${error.message}`)
    }
  }

  // 3. Register per-agent orientation context (survives /compact)
  const agentDisposers = new Map()
  const forget = (agentId) => {
    const dispose = agentDisposers.get(agentId)
    if (dispose === undefined) return
    agentDisposers.delete(agentId)
    try {
      dispose()
    } catch {
      // ignore disposed scope
    }
  }

  ctx.effect(() => () => {
    for (const dispose of agentDisposers.values()) {
      try {
        dispose()
      } catch {
        // ignore teardown races
      }
    }
    agentDisposers.clear()
  }, 'youtube-script-harness agent contexts')

  ctx.on('agent/created', ({ agent }) => {
    const cwd = getSessionCwd(ctx, agent)
    const projectRoot = resolveProjectRoot(pluginConfig?.projectDir, cwd)
    const text = [
      'YouTube Script Harness (DSH Bundle active):',
      `- Project root: ${projectRoot}`,
      '- Available tools: ysh_news_sources, ysh_scan_news, ysh_news (legacy aliases: ysh_clubs, ysh_scan_clubs, ysh_club_news), ysh_start, ysh_answer, ysh_approve_outline, ysh_revise, ysh_recheck, ysh_approve_final, ysh_export, ysh_render_video, ysh_show, ysh_list.',
      '- Multi-source Tech News: manage sources in news-sources.json (or legacy clubs.json) via ysh_news_sources; scan GitHub Releases, GitHub Trending + README, and Tavily Search+Extract websites via ysh_scan_news.',
      '- Weekly scanning keeps exact date window bounds (Asia/Ho_Chi_Minh); only pass latest when the user confirms switching away from a weekly view. Only selectable items (contentStatus="article_text") may be passed to ysh_start.',
      '- Live mode in DSH uses the active session model via ctx.llm (MODEL_API_KEY in .env is not required inside DSH).',
      '- Mandatory gates: always pause for creator approval at AWAITING_OUTLINE_APPROVAL and AWAITING_FINAL_APPROVAL; never forge decisions or edit runs/*.json or runs/_club-news/** directly.',
    ].join('\n')
    try {
      const dispose = agent.ctx.systemPrompt.context({
        name: 'youtube-script-harness',
        order: CONTEXT_ORDER,
        text,
        interpolate: false,
      })
      forget(agent.id)
      agentDisposers.set(agent.id, dispose)
    } catch (error) {
      warn(ctx, `cannot register guidance for agent ${agent.id}: ${error.message}`)
    }
  })

  ctx.on('agent/disposed', ({ agent }) => forget(agent.id))

  // 4. Register pre-execute guardrails protecting .env & runs/*.json
  ctx.on('tools/pre-execute', async (exec, next) => {
    let approvalPolicy
    try {
      approvalPolicy =
        exec.agent === undefined ? undefined : approvalService?.overrideOf(exec.agent.session)
    } catch {
      approvalPolicy = undefined
    }
    const decision = evaluateYshGuard({
      toolName: exec.name,
      toolInput: exec.arguments,
      config: pluginConfig,
      approvalPolicy,
    })
    return decision ?? next()
  })
}

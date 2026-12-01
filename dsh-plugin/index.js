/**
 * YouTube Script Harness — DSH-native Cordis Host Plugin (`@local/dsh-youtube-script-harness`).
 *
 * Exposes the full YouTube Script Harness workflow inside DeepSeek Harness Desktop (`dsh`):
 * - 9 native tools (`ysh_start`, `ysh_answer`, `ysh_approve_outline`, `ysh_revise`,
 *   `ysh_recheck`, `ysh_approve_final`, `ysh_export`, `ysh_show`, `ysh_list`)
 * - Bundled `youtube-script-harness` skill registered on `ctx.skills`
 * - Per-agent prompt context on `agent/created` (survives `/compact`)
 * - Pre-execute guardrails on `tools/pre-execute` protecting `.env` and `runs/*.json`
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { evaluateYshGuard } from './lib/guards.js'
import { resolveProjectRoot, runHarnessCli, withTempJsonFile } from './lib/runner.js'

export const name = 'youtube-script-harness'
export const inject = ['skills', 'tools', 'systemPrompt', 'workingDirectory']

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
  const defaultMode = pluginConfig?.defaultMode === 'live' ? 'live' : 'mock'
  const rootFor = (exec) => resolveProjectRoot(pluginConfig?.projectDir, getSessionCwd(ctx, exec?.agent))

  return [
    {
      name: 'ysh_start',
      description:
        'Khởi tạo phiên YouTube Script Harness mới từ CreatorBrief (chủ đề, khán giả, thời lượng, góc nhìn creator) hoặc từ đường dẫn briefFile. Tự động dừng ở Cổng 0 nếu thiếu creatorAngle hoặc Cổng 1 (AWAITING_OUTLINE_APPROVAL) để creator duyệt dàn ý.',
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
          mode: { type: 'string', enum: ['mock', 'live'] },
          runsDir: { type: 'string' },
        },
      },
      output: STANDARD_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const projectRoot = rootFor(exec)
        const mode = args?.mode === 'live' ? 'live' : (args?.mode === 'mock' ? 'mock' : defaultMode)
        if (typeof args?.briefFile === 'string' && args.briefFile.trim()) {
          const cliArgs = ['start', '--brief', args.briefFile.trim(), '--mode', mode]
          pushOpt(cliArgs, '--runs-dir', args?.runsDir)
          return runHarnessCli({ projectRoot, args: cliArgs, signal: exec?.signal })
        }
        if (!args?.brief || typeof args.brief !== 'object') {
          return { ok: false, exitCode: 1, error: 'Cần truyền tham số brief hoặc briefFile cho ysh_start.' }
        }
        return withTempJsonFile('ysh-brief', args.brief, (tmpPath) => {
          const cliArgs = ['start', '--brief', tmpPath, '--mode', mode]
          pushOpt(cliArgs, '--runs-dir', args?.runsDir)
          return runHarnessCli({ projectRoot, args: cliArgs, signal: exec?.signal })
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
        const cliArgs = ['answer', args.runId, '--angle', args.angle]
        pushOpt(cliArgs, '--runs-dir', args?.runsDir)
        return runHarnessCli({ projectRoot: rootFor(exec), args: cliArgs, signal: exec?.signal })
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
        const cliArgs = ['approve', args.runId, 'outline', '--version', String(args.version)]
        pushOpt(cliArgs, '--by', args?.approvedBy)
        pushOpt(cliArgs, '--runs-dir', args?.runsDir)
        return runHarnessCli({ projectRoot: rootFor(exec), args: cliArgs, signal: exec?.signal })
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
        const cliArgs = ['revise', args.runId, args.target, '--note', args.note]
        pushOpt(cliArgs, '--runs-dir', args?.runsDir)
        return runHarnessCli({ projectRoot: rootFor(exec), args: cliArgs, signal: exec?.signal })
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
        const cliArgs = ['recheck', args.runId, '--sources', args.sourcesFile]
        pushOpt(cliArgs, '--runs-dir', args?.runsDir)
        return runHarnessCli({ projectRoot: rootFor(exec), args: cliArgs, signal: exec?.signal })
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
                action: { type: 'string', enum: ['keep', 'acknowledge', 'defer'] },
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
        const projectRoot = rootFor(exec)
        const decisions = Array.isArray(args?.decisions) ? args.decisions : []
        return withTempJsonFile('ysh-decisions', { decisions }, (tmpPath) => {
          const cliArgs = [
            'approve',
            args.runId,
            'final',
            '--draft-version',
            String(args.draftVersion),
            '--report-version',
            String(args.reportVersion),
            '--decisions',
            tmpPath,
          ]
          pushOpt(cliArgs, '--by', args?.approvedBy)
          pushOpt(cliArgs, '--runs-dir', args?.runsDir)
          return runHarnessCli({ projectRoot, args: cliArgs, signal: exec?.signal })
        })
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
        const cliArgs = ['export', args.runId, '--out', args?.outDir || `output/${args.runId}`]
        if (args?.withImages) cliArgs.push('--with-images')
        pushOpt(cliArgs, '--mode', args?.mode)
        pushOpt(cliArgs, '--runs-dir', args?.runsDir)
        return runHarnessCli({ projectRoot: rootFor(exec), args: cliArgs, signal: exec?.signal })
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

  // 2. Register all 9 YouTube Script Harness tools
  for (const tool of createTools(ctx, pluginConfig)) {
    try {
      ctx.tools.register(tool)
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
      '- Available tools: ysh_start, ysh_answer, ysh_approve_outline, ysh_revise, ysh_recheck, ysh_approve_final, ysh_export, ysh_show, ysh_list.',
      '- Mandatory gates: always pause for creator approval at AWAITING_OUTLINE_APPROVAL and AWAITING_FINAL_APPROVAL; never forge decisions or edit runs/*.json directly.',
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

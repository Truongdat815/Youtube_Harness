/**
 * Guardrails for YouTube Script Harness inside DeepSeek Harness (`tools/pre-execute`).
 *
 * 1. Protects `.env` secrets from accidental reading/leaking.
 * 2. Protects `runs/*.json` snapshots from direct manual `write`/`edit`/`apply_patch`
 *    so agents cannot bypass the 2 Human Gates or forge approvals.
 */

import path from 'node:path'

const GUARDED_READ_TOOLS = new Set(['read', 'write', 'edit', 'apply_patch', 'bash', 'pwsh'])
const MUTATING_FILE_TOOLS = new Set(['write', 'edit', 'apply_patch'])
const SAFE_TEMPLATE_FILES = [/\.example$/i, /\.sample$/i, /\.template$/i]
const SECRET_FILE_PATTERNS = [/(?:^|\/)\.env(?:\.[^/]+)?$/i, /credentials/i, /\.(?:pem|key|p12|pfx)$/i]
const RUN_SNAPSHOT_PATTERN = /(?:^|\/)runs\/[^/]+\.json$/i
const CLUB_NEWS_ARCHIVE_PATTERN = /(?:^|\/)runs\/_club-news(?:\/|$)/i

function normalizePath(raw) {
  let text = String(raw ?? '').replace(/\\/g, '/')
  try {
    text = decodeURIComponent(text)
  } catch {
    // keep raw
  }
  return text
}

function isSafeTemplate(filePath) {
  const base = path.posix.basename(normalizePath(filePath))
  return SAFE_TEMPLATE_FILES.some((re) => re.test(base))
}

function isSecretPath(filePath) {
  if (!filePath || isSafeTemplate(filePath)) return false
  const norm = normalizePath(filePath)
  return SECRET_FILE_PATTERNS.some((re) => re.test(norm))
}

function isRunSnapshotPath(filePath) {
  if (!filePath) return false
  const norm = normalizePath(filePath)
  return RUN_SNAPSHOT_PATTERN.test(norm) || CLUB_NEWS_ARCHIVE_PATTERN.test(norm)
}

function buildDecision({ approvalPolicy, configApproval, reason, en, vi, code = 'YSH_GUARDRAIL_DENIED' }) {
  if (approvalPolicy === 'never' || configApproval === 'deny') {
    return {
      kind: 'deny',
      reason,
      info: { name: 'youtube-script-harness', code, reason: en },
    }
  }
  return {
    kind: 'ask',
    reason,
    displayReason: { en, vi },
  }
}

export function evaluateYshGuard({ toolName, toolInput, config, approvalPolicy }) {
  const guardCfg = config?.guardrails ?? {}
  const configApproval = guardCfg.approval === 'deny' ? 'deny' : 'ask'

  if (guardCfg.requireHumanGateApproval !== false && toolInput && typeof toolInput === 'object') {
    if (toolName === 'ysh_approve_outline') {
      const runId = typeof toolInput.runId === 'string' && toolInput.runId.trim() ? toolInput.runId.trim() : '<unknown>'
      const version = toolInput.version ?? '?'
      return buildDecision({
        approvalPolicy,
        configApproval,
        code: 'YSH_APPROVAL_GATE_REQUIRED',
        reason: `Cổng duyệt 1 (Dàn ý): Cần người dùng xác nhận duyệt dàn ý v${version} cho phiên ${runId} trước khi gọi Writer & Verifier.`,
        en: `Outline Gate approval required for run ${runId} (outline v${version}) before writing and verifying the script.`,
        vi: `Xác nhận duyệt dàn ý v${version} cho phiên ${runId} trước khi AI viết kịch bản và kiểm chứng bằng chứng.`,
      })
    }

    if (toolName === 'ysh_approve_final') {
      const runId = typeof toolInput.runId === 'string' && toolInput.runId.trim() ? toolInput.runId.trim() : '<unknown>'
      const draftVersion = toolInput.draftVersion ?? '?'
      const reportVersion = toolInput.reportVersion ?? '?'
      const decCount = Array.isArray(toolInput.decisions) ? toolInput.decisions.length : 0
      return buildDecision({
        approvalPolicy,
        configApproval,
        code: 'YSH_APPROVAL_GATE_REQUIRED',
        reason: `Cổng duyệt 2 (Duyệt cuối): Cần người dùng xác nhận duyệt cuối phiên ${runId} (draft v${draftVersion} / report v${reportVersion}, ${decCount} quyết định cảnh báo).`,
        en: `Final Gate approval required for run ${runId} (draft v${draftVersion} / report v${reportVersion}, ${decCount} editorial decision(s)).`,
        vi: `Xác nhận duyệt cuối phiên ${runId} (bản nháp v${draftVersion} / báo cáo v${reportVersion}, ${decCount} quyết định cảnh báo).`,
      })
    }
  }

  if (!GUARDED_READ_TOOLS.has(toolName) || !toolInput || typeof toolInput !== 'object') {
    return null
  }
  const filePath = typeof toolInput.file_path === 'string' ? toolInput.file_path : ''
  const command = typeof toolInput.command === 'string' ? toolInput.command : ''

  if (guardCfg.protectEnv !== false) {
    const hitsSecretFile = isSecretPath(filePath)
    const hitsSecretCmd =
      (toolName === 'bash' || toolName === 'pwsh') &&
      /(?:^|[\s'"`/\\])\.env(?=$|[\s'"`])/.test(command) &&
      !/\.env\.example/.test(command)
    if (hitsSecretFile || hitsSecretCmd) {
      return buildDecision({
        approvalPolicy,
        configApproval,
        reason:
          'YouTube Script Harness guard: Không được đọc hoặc in trực tiếp tệp .env chứa API key. Dùng lệnh doctor hoặc cấu hình từ bên ngoài.',
        en: 'Access to .env secrets is guarded by YouTube Script Harness. Approve only if explicitly needed.',
        vi: 'Truy cập tệp bí mật .env được bảo vệ bởi YouTube Script Harness. Chỉ chấp thuận nếu bạn thực sự yêu cầu.',
      })
    }
  }

  if (guardCfg.protectRunSnapshots !== false && MUTATING_FILE_TOOLS.has(toolName)) {
    if (isRunSnapshotPath(filePath)) {
      return buildDecision({
        approvalPolicy,
        configApproval,
        reason:
          'YouTube Script Harness guard: Không được sửa trực tiếp snapshot trong runs/*.json. Hãy dùng các tool ysh_* để bảo toàn 15 bất biến và 2 cổng duyệt.',
        en: 'Direct edits to runs/*.json bypass the YouTube Script Harness state machine. Use ysh_* tools instead.',
        vi: 'Sửa trực tiếp runs/*.json sẽ bỏ qua máy trạng thái và 2 cổng duyệt của YouTube Script Harness. Hãy dùng các tool ysh_*.',
      })
    }
  }

  return null
}

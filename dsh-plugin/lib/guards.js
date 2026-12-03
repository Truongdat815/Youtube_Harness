/**
 * Guardrails for YouTube Script Harness inside DeepSeek Harness (`tools/pre-execute`).
 *
 * 1. Protects `.env` secrets from accidental reading/leaking.
 * 2. Protects `runs/*.json` snapshots from direct manual `write`/`edit`/`apply_patch`
 *    so agents cannot bypass the 2 Human Gates or forge approvals.
 */

import path from 'node:path'

const GUARDED_READ_TOOLS = new Set([
  'read',
  'read_file',
  'write',
  'write_file',
  'edit',
  'edit_file',
  'apply_patch',
  'bash',
  'pwsh',
  'grep',
  'glob',
  'search',
  'find',
  'ls',
])
const MUTATING_FILE_TOOLS = new Set(['write', 'write_file', 'edit', 'edit_file', 'apply_patch'])
const SHELL_TOOLS = new Set(['bash', 'pwsh'])
const SAFE_TEMPLATE_FILES = [/\.example$/i, /\.sample$/i, /\.template$/i]
const SECRET_FILE_PATTERNS = [/(?:^|\/)\.env(?:\.[^/]+)?$/i, /credentials/i, /\.(?:pem|key|p12|pfx)$/i]
const RUN_SNAPSHOT_PATTERN = /(?:^|\/)runs\/[^/]+\.json$/i
const CLUB_NEWS_ARCHIVE_PATTERN = /(?:^|\/)runs\/_club-news(?:\/|$)/i
const SHELL_RUN_MUTATION_PATTERN = /(?:^|[\s'"`/\\;|(&<>])runs[\\/](?:_club-news(?:[\\/]|$)|[^/\s'"`|;&<>]+\.json)/i
const SHELL_APPROVE_CLI_PATTERN = /\bapprove(?:\s+\S+)?\s+(?:outline|final)\b|\bapprove-(?:outline|final)\b/i

function normalizePath(raw) {
  let text = String(raw ?? '').replace(/\\/g, '/').trim()
  try {
    text = decodeURIComponent(text)
  } catch {
    // keep raw
  }
  if (!text) return ''
  // Normalize `.` and `..` segments while keeping Windows drive prefixes intact
  const driveMatch = text.match(/^([a-zA-Z]:)(\/.*)?$/)
  if (driveMatch) {
    return `${driveMatch[1]}${path.posix.normalize(driveMatch[2] || '/')}`
  }
  return path.posix.normalize(text)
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

function extractPatchPaths(patchText) {
  if (typeof patchText !== 'string' || !patchText) return []
  const found = []
  const headerRe = /^\*{3}\s+(?:Add|Update|Delete)\s+File:\s*(.+)$|^\*{3}\s+Move\s+to:\s*(.+)$/gim
  let match
  while ((match = headerRe.exec(patchText)) !== null) {
    const raw = (match[1] ?? match[2] ?? '').trim()
    if (raw) found.push(raw)
  }
  return found
}

function extractToolPaths(toolName, toolInput) {
  const paths = []
  for (const key of ['file_path', 'path', 'filePath', 'target_path', 'directory', 'dir', 'glob', 'pattern']) {
    if (typeof toolInput[key] === 'string' && toolInput[key].trim()) {
      paths.push(toolInput[key].trim())
    }
  }
  if (toolName === 'apply_patch') {
    for (const key of ['patch', 'input', 'diff', 'content']) {
      if (typeof toolInput[key] === 'string') {
        paths.push(...extractPatchPaths(toolInput[key]))
      }
    }
  }
  return paths
}

function commandTouchesSecret(command) {
  if (typeof command !== 'string' || !command.trim()) return false
  // Inspect each token individually so mentioning `.env.example` never disables guarding `.env`
  const tokens = command.split(/[\s'"`|;&()<>]+/).filter(Boolean)
  for (const tok of tokens) {
    const cleaned = tok.replace(/^[^a-zA-Z0-9._/\\:-]+|[^a-zA-Z0-9._/\\:-]+$/g, '')
    if (!cleaned) continue
    if (isSecretPath(cleaned)) return true
  }
  return false
}

function commandTouchesRunSnapshotsOrGates(command) {
  if (typeof command !== 'string' || !command.trim()) return false
  const normCmd = command.replace(/\\/g, '/')
  if (SHELL_APPROVE_CLI_PATTERN.test(normCmd)) return true
  if (SHELL_RUN_MUTATION_PATTERN.test(normCmd)) return true
  const tokens = command.split(/[\s'"`|;&()<>]+/).filter(Boolean)
  for (const tok of tokens) {
    if (isRunSnapshotPath(tok)) return true
  }
  return false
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
  const candidatePaths = extractToolPaths(toolName, toolInput)
  const command = typeof toolInput.command === 'string' ? toolInput.command : ''

  if (guardCfg.protectEnv !== false) {
    const hitsSecretFile = candidatePaths.some((p) => isSecretPath(p))
    const hitsSecretCmd = SHELL_TOOLS.has(toolName) && commandTouchesSecret(command)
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

  if (guardCfg.protectRunSnapshots !== false) {
    const hitsMutatingSnapshot =
      MUTATING_FILE_TOOLS.has(toolName) && candidatePaths.some((p) => isRunSnapshotPath(p))
    const hitsShellSnapshot = SHELL_TOOLS.has(toolName) && commandTouchesRunSnapshotsOrGates(command)
    if (hitsMutatingSnapshot || hitsShellSnapshot) {
      return buildDecision({
        approvalPolicy,
        configApproval,
        reason:
          'YouTube Script Harness guard: Không được sửa trực tiếp snapshot trong runs/*.json hoặc bỏ qua cổng duyệt qua shell. Hãy dùng các tool ysh_* để bảo toàn 15 bất biến và 2 cổng duyệt.',
        en: 'Direct edits to runs/*.json or shell approval commands bypass the YouTube Script Harness state machine. Use ysh_* tools instead.',
        vi: 'Sửa trực tiếp runs/*.json hoặc gọi duyệt qua shell sẽ bỏ qua máy trạng thái và 2 cổng duyệt của YouTube Script Harness. Hãy dùng các tool ysh_*.',
      })
    }
  }

  return null
}

/**
 * CLI runner bridging DSH tool calls directly into YouTube Script Harness (`src/cli.ts`).
 *
 * Uses `execFile('node', [cliPath, ...args, '--json'])` with zero shell interpolation
 * so all 15 Hard Invariants, Zod schemas, atomic snapshots, and human gates are enforced
 * identically across CLI, Local Web Studio, and DeepSeek Harness Desktop.
 */

import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN_LIB_DIR = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT_DIR = path.resolve(PLUGIN_LIB_DIR, '..')
const BUNDLED_PROJECT_ROOT = fs.existsSync(path.join(PLUGIN_ROOT_DIR, 'src', 'cli.ts'))
  ? PLUGIN_ROOT_DIR
  : path.resolve(PLUGIN_ROOT_DIR, '..')

export function resolveProjectRoot(configProjectDir, sessionCwd) {
  const candidates = [
    typeof configProjectDir === 'string' && configProjectDir.trim() ? path.resolve(configProjectDir.trim()) : null,
    typeof sessionCwd === 'string' && sessionCwd.trim() ? path.resolve(sessionCwd.trim()) : null,
    BUNDLED_PROJECT_ROOT,
  ].filter(Boolean)

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'src', 'cli.ts'))) {
      return dir
    }
  }
  return BUNDLED_PROJECT_ROOT
}

export function withTempJsonFile(prefix, payload, fn) {
  const tmpPath = path.join(
    os.tmpdir(),
    `${prefix}-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.json`,
  )
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8')
  const cleanup = () => {
    try {
      fs.rmSync(tmpPath, { force: true })
    } catch {
      // ignore temp cleanup failure
    }
  }
  return Promise.resolve()
    .then(() => fn(tmpPath))
    .finally(cleanup)
}

export function runHarnessCli({ projectRoot, args, signal, timeoutMs = 240_000 }) {
  const cliEntry = path.join(projectRoot, 'src', 'cli.ts')
  if (!fs.existsSync(cliEntry)) {
    return Promise.resolve({
      ok: false,
      exitCode: 1,
      error: `Không tìm thấy src/cli.ts tại thư mục dự án: ${projectRoot}`,
    })
  }

  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [cliEntry, ...args, '--json'],
      {
        cwd: projectRoot,
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
        signal,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const rawOut = String(stdout ?? '').trim()
        const rawErr = String(stderr ?? '').trim()
        if (error) {
          const code = typeof error.code === 'number' ? error.code : 1
          resolve({
            ok: false,
            exitCode: code,
            error: rawErr || error.message || 'Lỗi khi chạy YouTube Script Harness CLI.',
            rawOutput: rawOut || undefined,
          })
          return
        }
        try {
          const data = rawOut ? JSON.parse(rawOut) : {}
          resolve({ ok: true, exitCode: 0, data })
        } catch {
          resolve({ ok: true, exitCode: 0, data: { text: rawOut } })
        }
      },
    )
    void child
  })
}

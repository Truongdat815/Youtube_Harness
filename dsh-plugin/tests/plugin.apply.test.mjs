/**
 * Apply-time & E2E smoke test for `@local/dsh-youtube-script-harness`.
 * Verifies Cordis registration, per-agent context, guardrails, and live execution
 * of ysh_start -> ysh_approve_outline -> ysh_show -> ysh_list in mock mode.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as plugin from '../index.js'

test('DSH plugin registers skill, 9 ysh_* tools, agent context, and enforces guardrails', async () => {
  const skills = []
  const tools = []
  const contexts = []
  const handlers = new Map()
  const effects = []

  const ctx = {
    logger: { warn: (msg) => { throw new Error(`Unexpected warning: ${msg}`) } },
    skills: { register: (skill) => { skills.push(skill); return () => {} } },
    tools: { register: (tool) => { tools.push(tool); return () => {} } },
    systemPrompt: { context: (c) => { contexts.push(c); return () => {} } },
    workingDirectory: { get: () => path.resolve(import.meta.dirname, '..', '..') },
    get: (svc) => (svc === 'approval' ? { overrideOf: () => 'never' } : undefined),
    on: (ev, fn) => { handlers.set(ev, [...(handlers.get(ev) ?? []), fn]); return () => {} },
    effect: (cb, label) => { effects.push({ cleanup: cb(), label }); return () => {} },
  }

  assert.equal(plugin.name, 'youtube-script-harness')
  assert.deepEqual(plugin.inject, ['skills', 'tools', 'systemPrompt', 'workingDirectory'])

  plugin.apply(ctx, { defaultMode: 'mock' })

  assert.equal(skills.length, 1)
  assert.equal(skills[0].name, 'youtube-script-harness')
  assert.equal(tools.length, 9)
  assert.deepEqual(
    tools.map((t) => t.name),
    [
      'ysh_start',
      'ysh_answer',
      'ysh_approve_outline',
      'ysh_revise',
      'ysh_recheck',
      'ysh_approve_final',
      'ysh_export',
      'ysh_show',
      'ysh_list',
    ],
  )

  // Per-agent context injection
  const agent = {
    id: 'a1',
    session: { id: 's1' },
    ctx: { systemPrompt: { context: (c) => { contexts.push(c); return () => {} } } },
  }
  for (const h of handlers.get('agent/created')) h({ agent })
  assert.equal(contexts.length, 1)
  assert.match(contexts[0].text, /ysh_start/)

  // Guardrails: .env & runs/*.json blocked under never-ask policy
  const preExec = handlers.get('tools/pre-execute')[0]
  let nextCalls = 0
  const next = async () => { nextCalls += 1; return { kind: 'allow' } }

  const envBlock = await preExec({ name: 'read', arguments: { file_path: '/repo/.env' }, agent }, next)
  assert.equal(envBlock.kind, 'deny')
  assert.equal(envBlock.info.code, 'YSH_GUARDRAIL_DENIED')

  const snapBlock = await preExec({ name: 'write', arguments: { file_path: '/repo/runs/run-1.json' }, agent }, next)
  assert.equal(snapBlock.kind, 'deny')
  assert.match(snapBlock.reason, /runs\/\*\.json/)
  assert.equal(nextCalls, 0)

  const normalAllow = await preExec({ name: 'read', arguments: { file_path: '/repo/src/cli.ts' }, agent }, next)
  assert.equal(normalAllow.kind, 'allow')
  assert.equal(nextCalls, 1)

  // E2E tool execution through ysh_start -> ysh_approve_outline -> ysh_show -> ysh_list
  const tmpRuns = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ysh-test-'))
  const toolByName = new Map(tools.map((t) => [t.name, t]))
  const execCtx = { agent, signal: new AbortController().signal }

  const started = await toolByName.get('ysh_start').execute(
    {
      brief: {
        topic: 'Vì sao bầu trời có màu xanh?',
        audience: 'Học sinh phổ thông',
        targetMinutes: 5,
        creatorAngle: 'Giải thích trực quan từ trải nghiệm ngắm bầu trời sau mưa',
      },
      mode: 'mock',
      runsDir: tmpRuns,
    },
    execCtx,
  )
  assert.equal(started.ok, true, started.error)
  assert.equal(started.data.status, 'AWAITING_OUTLINE_APPROVAL')
  const runId = started.data.runId

  const approved = await toolByName.get('ysh_approve_outline').execute(
    { runId, version: 1, runsDir: tmpRuns },
    execCtx,
  )
  assert.equal(approved.ok, true, approved.error)
  assert.equal(approved.data.status, 'AWAITING_FINAL_APPROVAL')

  const shown = await toolByName.get('ysh_show').execute({ runId, runsDir: tmpRuns }, execCtx)
  assert.equal(shown.ok, true, shown.error)
  assert.equal(shown.data.runId, runId)

  const listed = await toolByName.get('ysh_list').execute({ runsDir: tmpRuns }, execCtx)
  assert.equal(listed.ok, true, listed.error)
  assert.equal(listed.data.length, 1)
  assert.equal(listed.data[0].runId, runId)

  // Clean teardown
  effects[0].cleanup()
})

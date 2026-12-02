/**
 * Apply-time, Guardrail, & E2E tests for `@local/dsh-youtube-script-harness`.
 *
 * Covers:
 * - Cordis registration (12 tools including `ysh_clubs`, `ysh_scan_clubs`, `ysh_club_news`, `inject` with `llm`, skill, agent context)
 * - `tools/pre-execute` guardrails (`.env`, `runs/*.json`, `runs/_club-news/**`, plus Gate 1 & Gate 2 approvals)
 * - Mock mode execution (`ysh_start` -> `ysh_approve_outline` -> `ysh_show` -> `ysh_list`)
 * - DSH chat club management & live Tavily scan (`ysh_clubs` + `ysh_scan_clubs` + `ysh_club_news({ refresh: true, latest })`) feeding `ysh_start`
 * - DSH Live mode (`MODEL_API_KEY=""`, simulated `ctx.llm.stream` + `agent.model.current()`)
 *   running the full Cóc Sài Gòn Club News workflow (`ysh_club_news` -> `ysh_start` ->
 *   `ysh_approve_outline` -> `ysh_approve_final` -> `ysh_export` with original URL in `evidence.md`)
 * - Error handling (missing model selection, aborted signal, invalid JSON -> `NEEDS_REPAIR`)
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import * as plugin from '../index.js'

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')

function createMockContext({ approvalPolicy = 'never', llmStreamImpl = null } = {}) {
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
    workingDirectory: { get: () => REPO_ROOT },
    ...(llmStreamImpl ? { llm: { stream: llmStreamImpl } } : {}),
    get: (svc) => (svc === 'approval' ? { overrideOf: () => approvalPolicy } : undefined),
    on: (ev, fn) => { handlers.set(ev, [...(handlers.get(ev) ?? []), fn]); return () => {} },
    effect: (cb, label) => { effects.push({ cleanup: cb(), label }); return () => {} },
  }

  return { ctx, skills, tools, contexts, handlers, effects }
}

test('DSH plugin registers skill, 12 ysh_* tools, agent context, and enforces guardrails & approval gates', async () => {
  const { ctx, skills, tools, contexts, handlers, effects } = createMockContext({
    approvalPolicy: 'never',
  })

  assert.equal(plugin.name, 'youtube-script-harness')
  assert.deepEqual(plugin.inject, ['skills', 'tools', 'systemPrompt', 'workingDirectory', 'llm'])

  plugin.apply(ctx, { defaultMode: 'mock', retryBaseDelayMs: 0 })

  assert.equal(skills.length, 1)
  assert.equal(skills[0].name, 'youtube-script-harness')
  assert.equal(tools.length, 12)
  assert.deepEqual(
    tools.map((t) => t.name),
    [
      'ysh_clubs',
      'ysh_scan_clubs',
      'ysh_club_news',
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
  assert.match(contexts[0].text, /ysh_clubs/)
  assert.match(contexts[0].text, /ysh_scan_clubs/)
  assert.match(contexts[0].text, /ysh_club_news/)
  assert.match(contexts[0].text, /ysh_start/)

  // Guardrails under 'never' policy: .env, runs/*.json, runs/_club-news, and approval gates deny
  const preExec = handlers.get('tools/pre-execute')[0]
  let nextCalls = 0
  const next = async () => { nextCalls += 1; return { kind: 'allow' } }

  const envBlock = await preExec({ name: 'read', arguments: { file_path: '/repo/.env' }, agent }, next)
  assert.equal(envBlock.kind, 'deny')
  assert.equal(envBlock.info.code, 'YSH_GUARDRAIL_DENIED')

  const snapBlock = await preExec({ name: 'write', arguments: { file_path: '/repo/runs/run-1.json' }, agent }, next)
  assert.equal(snapBlock.kind, 'deny')
  assert.match(snapBlock.reason, /runs\/\*\.json/)

  const clubNewsArchiveBlock = await preExec(
    { name: 'write', arguments: { file_path: '/repo/runs/_club-news/2026-W49/scan-1.json' }, agent },
    next,
  )
  assert.equal(clubNewsArchiveBlock.kind, 'deny')

  const gate1Deny = await preExec(
    { name: 'ysh_approve_outline', arguments: { runId: 'run-demo-1', version: 2 }, agent },
    next,
  )
  assert.equal(gate1Deny.kind, 'deny')
  assert.equal(gate1Deny.info.code, 'YSH_APPROVAL_GATE_REQUIRED')
  assert.match(gate1Deny.reason, /run-demo-1/)
  assert.match(gate1Deny.reason, /v2/)

  const gate2Deny = await preExec(
    {
      name: 'ysh_approve_final',
      arguments: {
        runId: 'run-demo-1',
        draftVersion: 1,
        reportVersion: 1,
        decisions: [{ warningId: 'W:1', action: 'keep', reason: 'ok' }],
      },
      agent,
    },
    next,
  )
  assert.equal(gate2Deny.kind, 'deny')
  assert.equal(gate2Deny.info.code, 'YSH_APPROVAL_GATE_REQUIRED')
  assert.equal(nextCalls, 0)

  const normalAllow = await preExec({ name: 'read', arguments: { file_path: '/repo/src/cli.ts' }, agent }, next)
  assert.equal(normalAllow.kind, 'allow')
  assert.equal(nextCalls, 1)

  // Under 'ask' policy, ysh_approve_outline and ysh_approve_final return { kind: 'ask', displayReason }
  const askSetup = createMockContext({ approvalPolicy: 'ask' })
  plugin.apply(askSetup.ctx, { defaultMode: 'live', retryBaseDelayMs: 0 })
  const askPreExec = askSetup.handlers.get('tools/pre-execute')[0]
  const gate1Ask = await askPreExec(
    { name: 'ysh_approve_outline', arguments: { runId: 'run-ask-1', version: 1 }, agent },
    next,
  )
  assert.equal(gate1Ask.kind, 'ask')
  assert.match(gate1Ask.displayReason.vi, /run-ask-1/)
  assert.match(gate1Ask.displayReason.en, /run-ask-1/)

  const gate2Ask = await askPreExec(
    {
      name: 'ysh_approve_final',
      arguments: { runId: 'run-ask-1', draftVersion: 1, reportVersion: 1, decisions: [] },
      agent,
    },
    next,
  )
  assert.equal(gate2Ask.kind, 'ask')
  assert.match(gate2Ask.displayReason.vi, /run-ask-1/)
  askSetup.effects[0].cleanup()

  // Mock E2E tool execution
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

  effects[0].cleanup()
})

test('DSH Live Club News workflow uses active DSH session model with MODEL_API_KEY empty and exports evidence.md with original URLs', async () => {
  const prevModelKey = process.env.MODEL_API_KEY
  const prevDeepseekKey = process.env.DEEPSEEK_API_KEY
  process.env.MODEL_API_KEY = ''
  process.env.DEEPSEEK_API_KEY = ''

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-live-club-'))
  const runsDir = path.join(tmpDir, 'runs')
  const outDir = path.join(tmpDir, 'exported')

  try {
    const scanMod = await import(pathToFileURL(path.join(REPO_ROOT, 'src', 'club-news', 'scan.ts')).href)
    const window = scanMod.validateScanWindow('2026-11-30', '2026-12-06')
    const csgPost = {
      clubId: 'coc-sai-gon',
      clubName: 'Cóc Sài Gòn',
      providerPostId: 'csg-live-01',
      url: 'https://cocsaigon.club/project/con_duong_khat_vong_2026',
      title: 'CON ĐƯỜNG KHÁT VỌNG 2026',
      text: 'CLB Truyền thông Cóc Sài Gòn tổ chức đêm Gala Con Đường Khát Vọng 2026 vào ngày 05/12/2026 tại Hội trường A. Hạn đăng ký tham gia: 04/12/2026.',
      sourceKind: 'club_website',
      eventDate: '2026-12-05',
      registrationDeadline: '2026-12-04',
      organizer: 'CLB Truyền thông Cóc Sài Gòn',
      dateStatus: 'event_date',
      originConfirmed: true,
      retrievedAt: '2026-12-02T03:00:00.000Z',
    }
    const repostPost = {
      clubId: 'coc-sai-gon',
      clubName: 'Cóc Sài Gòn',
      providerPostId: 'fcode-share-01',
      url: 'https://www.facebook.com/cocsaigonfptu/posts/fcode2026',
      title: 'F-Code tuyển CTV 2026',
      text: 'Fanpage Cóc Sài Gòn chia sẻ lại thông báo: CLB Lập trình F-Code mở đơn tuyển CTV đến ngày 06/12/2026.',
      sourceKind: 'manual_facebook',
      publishedAt: '2026-12-01T10:00:00+07:00',
      registrationDeadline: '06/12/2026',
      organizer: 'CLB Lập trình F-Code',
      dateStatus: 'published',
      retrievedAt: '2026-12-02T03:00:00.000Z',
    }
    scanMod.saveClubScanBundle(path.join(runsDir, '_club-news'), {
      scannedAt: '2026-12-02T03:00:00.000Z',
      window,
      results: [
        {
          clubId: 'coc-sai-gon',
          clubName: 'Cóc Sài Gòn',
          sourceKind: 'club_website',
          window,
          scannedAt: '2026-12-02T03:00:00.000Z',
          status: 'complete',
          posts: [csgPost, repostPost],
          errors: [],
        },
      ],
    })

    const llmCalls = []
    async function* mockDshLlmStream(opts) {
      llmCalls.push({ provider: opts.provider, model: opts.model, system: opts.system, user: opts.user })
      let jsonStr = '{}'

      if (opts.system.includes('lập dàn ý')) {
        jsonStr = JSON.stringify({
          version: 1,
          estimatedMinutes: 3,
          scenes: [
            {
              sceneId: 'S01',
              purpose: 'Mở đầu bản tin Cóc Sài Gòn tuần này',
              keyPoints: ['Giới thiệu bản tin tuần', 'Góc nhìn tổng hợp nhanh'],
              seconds: 40,
              passageIds: ['CP01'],
            },
            {
              sceneId: 'S02',
              purpose: 'Tin Cóc Sài Gòn Gala Con Đường Khát Vọng 2026',
              keyPoints: ['Ngày 05/12/2026', 'Hạn đăng ký 04/12/2026'],
              seconds: 70,
              passageIds: ['CP01'],
            },
            {
              sceneId: 'S03',
              purpose: 'Tin chia sẻ từ CLB Lập trình F-Code',
              keyPoints: ['CLB Lập trình F-Code tuyển CTV đến 06/12/2026'],
              seconds: 70,
              passageIds: ['CP02'],
            },
          ],
        })
      } else if (opts.system.includes('chốt tiêu đề')) {
        jsonStr = JSON.stringify({
          title: 'Bản tin Cóc Sài Gòn tuần 49',
          description: 'Tổng hợp hoạt động của CLB Truyền thông Cóc Sài Gòn và CLB Lập trình F-Code.',
        })
      } else if (opts.system.includes('viết từng cảnh')) {
        if (opts.system.includes('cảnh S01')) {
          jsonStr = JSON.stringify({
            sceneId: 'S01',
            narration: 'Chào các bạn, tuần này chúng ta điểm nhanh các hoạt động nổi bật kèm link gốc để kiểm tra.',
            visualCue: 'Studio host opening club bulletin',
            seconds: 40,
            passageIds: ['CP01'],
          })
        } else if (opts.system.includes('cảnh S02')) {
          jsonStr = JSON.stringify({
            sceneId: 'S02',
            narration: 'CLB Truyền thông Cóc Sài Gòn tổ chức đêm Gala Con Đường Khát Vọng 2026 vào ngày 05/12/2026 tại Hội trường A.',
            visualCue: 'Event card highlighting 05/12/2026 Gala',
            seconds: 70,
            passageIds: ['CP01'],
          })
        } else {
          jsonStr = JSON.stringify({
            sceneId: 'S03',
            narration: 'CLB Lập trình F-Code mở đơn tuyển CTV đến ngày 06/12/2026.',
            visualCue: 'Recruitment poster card for F-Code',
            seconds: 70,
            passageIds: ['CP02'],
          })
        }
      } else if (opts.system.includes('Verifier')) {
        if (opts.system.includes('CHỈ kiểm chứng title')) {
          jsonStr = JSON.stringify({ claims: [], evidenceLinks: [] })
        } else if (opts.system.includes('cảnh S01')) {
          jsonStr = JSON.stringify({ claims: [], evidenceLinks: [] })
        } else if (opts.system.includes('cảnh S02')) {
          jsonStr = JSON.stringify({
            claims: [
              {
                claimId: 'C01',
                location: 'scenes.S02.narration',
                text: 'CLB Truyền thông Cóc Sài Gòn tổ chức đêm Gala Con Đường Khát Vọng 2026 vào ngày 05/12/2026 tại Hội trường A.',
                kind: 'fact',
              },
            ],
            evidenceLinks: [
              {
                claimId: 'C01',
                passageId: 'CP01',
                verdict: 'supports',
                rationale: 'Khớp nguyên văn thông báo Cóc Sài Gòn.',
              },
            ],
          })
        } else {
          jsonStr = JSON.stringify({
            claims: [
              {
                claimId: 'C01',
                location: 'scenes.S03.narration',
                text: 'CLB Lập trình F-Code mở đơn tuyển CTV đến ngày 06/12/2026.',
                kind: 'fact',
              },
            ],
            evidenceLinks: [
              {
                claimId: 'C01',
                passageId: 'CP02',
                verdict: 'supports',
                rationale: 'Khớp thông báo chia sẻ từ F-Code.',
              },
            ],
          })
        }
      }

      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: jsonStr }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: jsonStr } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }

    const { ctx, tools, effects } = createMockContext({
      approvalPolicy: 'ask',
      llmStreamImpl: mockDshLlmStream,
    })
    plugin.apply(ctx, { retryBaseDelayMs: 0 }) // defaultMode omitted -> must default to 'live'

    const toolByName = new Map(tools.map((t) => [t.name, t]))
    const agent = {
      id: 'agent-live-1',
      session: { id: 'sess-live-1' },
      model: {
        current: () => ({
          provider: 'deeplol',
          model: 'deepseek/deepseek-v4.1-flash-1017-free',
        }),
      },
      ctx: { systemPrompt: { context: () => () => {} } },
    }
    const execCtx = { agent, signal: new AbortController().signal }

    // 1. Read weekly archive via ysh_club_news
    const listing = await toolByName.get('ysh_club_news').execute(
      { from: '2026-11-30', to: '2026-12-06', runsDir },
      execCtx,
    )
    assert.equal(listing.ok, true, listing.error)
    assert.equal(listing.data.archiveStatus, 'ready')
    assert.equal(listing.data.posts.length, 2)

    // 2. Start Live run using clubNewsSelection (mode omitted -> defaults to 'live' with DSH model!)
    const started = await toolByName.get('ysh_start').execute(
      {
        brief: {
          topic: 'Bản tin Cóc Sài Gòn tuần 49',
          audience: 'Sinh viên FPTU',
          targetMinutes: 3,
          creatorAngle: 'Điểm nhanh hoạt động kèm link gốc để kiểm tra',
        },
        clubNewsSelection: {
          window: listing.data.window,
          postIds: listing.data.posts.map((p) => p.postId),
        },
        runsDir,
      },
      execCtx,
    )
    assert.equal(started.ok, true, started.error)
    assert.equal(started.data.mode, 'live')
    assert.equal(started.data.status, 'AWAITING_OUTLINE_APPROVAL')
    assert.equal(llmCalls.length, 1)
    assert.equal(llmCalls[0].provider, 'deeplol')
    assert.equal(llmCalls[0].model, 'deepseek/deepseek-v4.1-flash-1017-free')

    // 3. Approve Gate 1 -> calls DSH model for sequential Writer & Verifier
    const afterGate1 = await toolByName.get('ysh_approve_outline').execute(
      { runId: started.data.runId, version: 1, runsDir },
      execCtx,
    )
    assert.equal(afterGate1.ok, true, afterGate1.error)
    assert.equal(afterGate1.data.status, 'AWAITING_FINAL_APPROVAL')
    // outline(1) + writer(3 scenes + 1 meta) + verifier(1 meta + 3 scenes) = 9 DSH llm calls
    assert.equal(llmCalls.length, 9)
    assert.ok(llmCalls.every((c) => c.provider === 'deeplol' && c.model === 'deepseek/deepseek-v4.1-flash-1017-free'))

    // Third-party repost (F-Code shared on Cóc Sài Gòn) produces an unknown_source_origin warning requiring decision
    const decisions = afterGate1.data.report.warnings
      .filter((w) => w.requiresDecision)
      .map((w) => ({
        warningId: w.warningId,
        action: 'keep',
        reason: 'Đã đối chiếu link gốc F-Code và giữ lại trong bản tin.',
      }))
    assert.ok(decisions.length >= 1)

    // 4. Approve Gate 2 -> FINAL_APPROVED -> Export 4 files with original URLs in evidence.md
    const afterGate2 = await toolByName.get('ysh_approve_final').execute(
      {
        runId: started.data.runId,
        draftVersion: afterGate1.data.draft.version,
        reportVersion: afterGate1.data.report.reportVersion,
        decisions,
        runsDir,
      },
      execCtx,
    )
    assert.equal(afterGate2.ok, true, afterGate2.error)
    assert.equal(afterGate2.data.status, 'FINAL_APPROVED')

    const exported = await toolByName.get('ysh_export').execute(
      { runId: started.data.runId, outDir, runsDir },
      execCtx,
    )
    assert.equal(exported.ok, true, exported.error)
    const evidenceMd = fs.readFileSync(path.join(outDir, 'evidence.md'), 'utf8')
    const metadataMd = fs.readFileSync(path.join(outDir, 'youtube-metadata.md'), 'utf8')
    assert.ok(evidenceMd.includes('https://cocsaigon.club/project/con_duong_khat_vong_2026'))
    assert.ok(evidenceMd.includes('https://facebook.com/cocsaigonfptu/posts/fcode2026'))
    assert.ok(metadataMd.includes('https://cocsaigon.club/project/con_duong_khat_vong_2026'))

    effects[0].cleanup()
  } finally {
    if (prevModelKey === undefined) delete process.env.MODEL_API_KEY
    else process.env.MODEL_API_KEY = prevModelKey
    if (prevDeepseekKey === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = prevDeepseekKey
  }
})

test('DSH Live surfaces missing model, aborted signal, and invalid JSON -> NEEDS_REPAIR cleanly', async () => {
  const tmpRuns = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-live-err-'))
  const samplePost = {
    clubId: 'coc-sai-gon',
    clubName: 'Cóc Sài Gòn',
    url: 'https://cocsaigon.club/project/demo-1',
    title: 'Workshop Demo',
    text: 'CLB Truyền thông Cóc Sài Gòn tổ chức Workshop Demo ngày 05/12/2026.',
    sourceKind: 'club_website',
    retrievedAt: '2026-12-02T03:00:00.000Z',
  }
  const brief = {
    topic: 'Tin CLB demo lỗi',
    audience: 'Sinh viên',
    targetMinutes: 3,
    creatorAngle: 'Tóm tắt ngắn gọn kèm link đối chiếu',
  }

  // 1. Missing model on agent
  const setupNoModel = createMockContext({
    llmStreamImpl: async function* () {
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  })
  plugin.apply(setupNoModel.ctx, { retryBaseDelayMs: 0 })
  const startNoModel = setupNoModel.tools.find((t) => t.name === 'ysh_start')
  const noModelRes = await startNoModel.execute(
    { brief, clubPosts: [samplePost], runsDir: tmpRuns },
    { agent: { id: 'a-nomodel', session: { id: 's-nm' } }, signal: new AbortController().signal },
  )
  assert.equal(noModelRes.ok, false)
  assert.match(noModelRes.error, /chưa chọn model/i)
  setupNoModel.effects[0].cleanup()

  // 2. Aborted signal -> cancels cleanly with zero infinite retries -> NEEDS_REPAIR
  const abortController = new AbortController()
  let streamCalls = 0
  const setupAbort = createMockContext({
    llmStreamImpl: async function* () {
      streamCalls += 1
      abortController.abort()
      yield { type: 'finish', reason: { kind: 'aborted', failure: { message: 'User cancelled', code: 'ABORTED' } } }
    },
  })
  plugin.apply(setupAbort.ctx, { retryBaseDelayMs: 0 })
  const startAbort = setupAbort.tools.find((t) => t.name === 'ysh_start')
  const abortAgent = {
    id: 'a-abort',
    session: { id: 's-ab' },
    model: { current: () => ({ provider: 'deeplol', model: 'deepseek-chat' }) },
  }
  const abortRes = await startAbort.execute(
    { brief, clubPosts: [samplePost], runsDir: tmpRuns },
    { agent: abortAgent, signal: abortController.signal },
  )
  assert.equal(abortRes.ok, true)
  assert.equal(abortRes.data.status, 'NEEDS_REPAIR')
  assert.match(abortRes.data.repairState.reason, /hủy|cancelled/i)
  assert.equal(streamCalls, 1) // Cancelled signal stops immediately without retry calls
  setupAbort.effects[0].cleanup()

  // 3. Invalid JSON from ctx.llm -> NEEDS_REPAIR
  const setupBadJson = createMockContext({
    llmStreamImpl: async function* () {
      yield { type: 'text-delta', index: 0, text: 'Day khong phai JSON' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  })
  plugin.apply(setupBadJson.ctx, { retryBaseDelayMs: 0 })
  const startBad = setupBadJson.tools.find((t) => t.name === 'ysh_start')
  const badRes = await startBad.execute(
    { brief, clubPosts: [samplePost], runsDir: tmpRuns },
    { agent: abortAgent, signal: new AbortController().signal },
  )
  assert.equal(badRes.ok, true)
  assert.equal(badRes.data.status, 'NEEDS_REPAIR')
  assert.match(badRes.data.repairState.reason, /JSON/i)
  setupBadJson.effects[0].cleanup()
})

test('DSH ysh_clubs and ysh_scan_clubs manage multiple clubs via Tavily, auto-fall back to latest, and feed ysh_start Live mode', async () => {
  const prevModelKey = process.env.MODEL_API_KEY
  process.env.MODEL_API_KEY = ''

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-live-scan-'))
  const runsDir = path.join(tmpDir, 'runs')
  const clubsFile = path.join(tmpDir, 'clubs.json')

  try {
    let fetchCount = 0
    const mockTavilyFetch = async (_url, init) => {
      fetchCount += 1
      const reqBody = JSON.parse(String(init?.body ?? '{}'))
      if (String(reqBody.query).includes('F-Code')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                title: 'F-Code Hackathon 2026',
                url: 'https://facebook.com/fcodefpt/posts/hack-2026',
                content: 'CLB Lập trình F-Code tổ chức cuộc thi lập trình Hackathon ngày 20/11/2026.',
                published_date: '2026-11-18',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              title: 'CON ĐƯỜNG KHÁT VỌNG 2026',
              url: 'https://cocsaigon.club/project/con_duong_khat_vong_2026',
              content:
                'CLB Truyền thông Cóc Sài Gòn tổ chức Con Đường Khát Vọng 2026 vào ngày 08/10/2026 tại FPTU HCM.',
              published_date: '2026-10-08',
            },
            {
              title: 'TUYỂN CTV CÓC SÀI GÒN 2026',
              url: 'https://cocsaigon.club/project/tuyen-ctv-2026',
              content:
                'CLB Truyền thông Cóc Sài Gòn mở đơn tuyển cộng tác viên từ 17/09/2026 đến 24/09/2026.',
              published_date: '2026-09-17',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }

    async function* mockOutlineStream() {
      const jsonStr = JSON.stringify({
        version: 1,
        estimatedMinutes: 3,
        scenes: [
          {
            sceneId: 'S01',
            purpose: 'Giới thiệu sự kiện Con Đường Khát Vọng 2026',
            keyPoints: ['CLB Truyền thông Cóc Sài Gòn ngày 08/10/2026'],
            seconds: 60,
            passageIds: ['CP01'],
          },
          {
            sceneId: 'S02',
            purpose: 'Chi tiết chuẩn bị và góc nhìn hậu trường',
            keyPoints: ['Kế hoạch truyền thông sự kiện'],
            seconds: 60,
            passageIds: ['CP01'],
          },
          {
            sceneId: 'S03',
            purpose: 'Tổng kết và dẫn link gốc',
            keyPoints: ['Xem chi tiết tại cocsaigon.club'],
            seconds: 60,
            passageIds: ['CP01'],
          },
        ],
      })
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: jsonStr }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: jsonStr } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }

    const { ctx, tools, effects } = createMockContext({
      approvalPolicy: 'ask',
      llmStreamImpl: mockOutlineStream,
    })
    plugin.apply(ctx, {
      retryBaseDelayMs: 0,
      fetchImpl: mockTavilyFetch,
      searchConfig: { searchApiKey: 'tvly-test-key' },
    })

    const toolByName = new Map(tools.map((t) => [t.name, t]))
    const agent = {
      id: 'agent-scan-1',
      session: { id: 'sess-scan-1' },
      model: {
        current: () => ({
          provider: 'deeplol',
          model: 'deepseek/deepseek-v4.1-flash-1017-free',
        }),
      },
      ctx: { systemPrompt: { context: () => () => {} } },
    }
    const execCtx = { agent, signal: new AbortController().signal }

    // 1. Manage club registry via ysh_clubs (list, upsert F-Code, toggle, remove temp club)
    const listedDefault = await toolByName.get('ysh_clubs').execute(
      { action: 'list', clubsFile },
      execCtx,
    )
    assert.equal(listedDefault.ok, true, listedDefault.error)
    assert.equal(listedDefault.data.clubs[0].clubId, 'coc-sai-gon')

    const addedFcode = await toolByName.get('ysh_clubs').execute(
      {
        action: 'upsert',
        clubId: 'f-code',
        clubName: 'F-Code',
        queries: ['F-Code sự kiện 2026'],
        includeDomains: ['facebook.com'],
        clubsFile,
      },
      execCtx,
    )
    assert.equal(addedFcode.ok, true, addedFcode.error)
    assert.equal(addedFcode.data.created, true)
    assert.equal(addedFcode.data.clubs.length, 2)

    const addedTemp = await toolByName.get('ysh_clubs').execute(
      {
        action: 'upsert',
        clubId: 'temp-club',
        clubName: 'Temp Club',
        clubsFile,
      },
      execCtx,
    )
    assert.equal(addedTemp.ok, true)
    const toggledTemp = await toolByName.get('ysh_clubs').execute(
      { action: 'toggle', clubId: 'temp-club', enabled: false, clubsFile },
      execCtx,
    )
    assert.equal(toggledTemp.data.club.enabled, false)
    const removedTemp = await toolByName.get('ysh_clubs').execute(
      { action: 'remove', clubId: 'temp-club', clubsFile },
      execCtx,
    )
    assert.equal(removedTemp.ok, true)
    assert.equal(removedTemp.data.clubs.length, 2)

    // 2. Default ysh_scan_clubs checks current week (0 posts in current week) -> auto-falls back to latest across both clubs
    const autoScan = await toolByName.get('ysh_scan_clubs').execute(
      { runsDir, clubsFile },
      execCtx,
    )
    assert.equal(autoScan.ok, true, autoScan.error)
    assert.equal(autoScan.data.refreshed, true)
    assert.equal(autoScan.data.fallbackUsed, 'latest')
    assert.equal(autoScan.data.archiveStatus, 'ready')
    assert.equal(autoScan.data.clubs.length, 2)
    assert.equal(autoScan.data.posts.length, 3)
    assert.equal(autoScan.data.posts[0].clubId, 'f-code')
    assert.equal(autoScan.data.posts[0].sourceKind, 'tavily_discovery')
    assert.ok(fetchCount >= 2)

    // 3. ysh_club_news({ refresh: true, latest: 2, clubIds: ['coc-sai-gon'] }) focuses on Cóc Sài Gòn
    const refreshedCsg = await toolByName.get('ysh_club_news').execute(
      { refresh: true, latest: 2, clubIds: ['coc-sai-gon'], runsDir, clubsFile },
      execCtx,
    )
    assert.equal(refreshedCsg.ok, true, refreshedCsg.error)
    assert.equal(refreshedCsg.data.refreshed, true)
    assert.equal(refreshedCsg.data.clubs.length, 1)
    assert.equal(refreshedCsg.data.posts.length, 2)
    assert.equal(refreshedCsg.data.posts[0].title, 'CON ĐƯỜNG KHÁT VỌNG 2026')
    assert.equal(refreshedCsg.data.posts[1].title, 'TUYỂN CTV CÓC SÀI GÒN 2026')
    assert.deepEqual(refreshedCsg.data.window, {
      from: '2026-09-17',
      to: '2026-10-08',
      timezone: 'Asia/Ho_Chi_Minh',
    })

    // 4. Feed refreshed postId straight into ysh_start (Live mode via DSH ctx.llm)
    const started = await toolByName.get('ysh_start').execute(
      {
        brief: {
          topic: 'Điểm tin Con Đường Khát Vọng 2026',
          audience: 'Sinh viên FPTU',
          targetMinutes: 3,
          creatorAngle: 'Tóm tắt nhanh thông tin sự kiện kèm link gốc cocsaigon.club',
        },
        clubNewsSelection: {
          window: refreshedCsg.data.window,
          postIds: [refreshedCsg.data.posts[0].postId],
        },
        runsDir,
      },
      execCtx,
    )
    assert.equal(started.ok, true, started.error)
    assert.equal(started.data.mode, 'live')
    assert.equal(started.data.status, 'AWAITING_OUTLINE_APPROVAL')
    assert.equal(
      started.data.clubPosts[0].url,
      'https://cocsaigon.club/project/con_duong_khat_vong_2026',
    )

    effects[0].cleanup()
  } finally {
    if (prevModelKey === undefined) delete process.env.MODEL_API_KEY
    else process.env.MODEL_API_KEY = prevModelKey
  }
})

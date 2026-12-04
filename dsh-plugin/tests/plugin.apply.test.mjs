/**
 * Apply-time, Guardrail, & E2E tests for `@local/dsh-youtube-script-harness`.
 *
 * Covers:
 * - Cordis registration (15 tools: `ysh_news_sources`, `ysh_scan_news`, `ysh_news`, legacy aliases `ysh_clubs`/`ysh_scan_clubs`/`ysh_club_news`, `inject` with `llm`, skill, agent context)
 * - `tools/pre-execute` guardrails (`.env`, `runs/*.json`, `runs/_club-news/**`, plus Gate 1 & Gate 2 approvals)
 * - Mock mode execution (`ysh_start` -> `ysh_approve_outline` -> `ysh_show` -> `ysh_list`)
 * - DSH chat multi-source registry & scan (`ysh_news_sources`/`ysh_clubs`, GitHub Releases + Trending + Tavily Search/Extract, strict weekly vs latest, `snippet_only` rejection) feeding `ysh_start`
 * - DSH Live mode (`MODEL_API_KEY=""`, simulated `ctx.llm.stream` + `agent.model.current()`)
 *   running the full Club/Tech News workflow (`ysh_news` -> `ysh_start` ->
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

test('DSH plugin registers skill, 16 ysh_* tools, agent context, and enforces guardrails & approval gates', async () => {
  const { ctx, skills, tools, contexts, handlers, effects } = createMockContext({
    approvalPolicy: 'never',
  })

  assert.equal(plugin.name, 'youtube-script-harness')
  assert.deepEqual(plugin.inject, ['skills', 'tools', 'systemPrompt', 'workingDirectory', 'llm'])

  plugin.apply(ctx, { defaultMode: 'mock', retryBaseDelayMs: 0 })

  assert.equal(skills.length, 1)
  assert.equal(skills[0].name, 'youtube-script-harness')
  assert.equal(tools.length, 16)
  assert.deepEqual(
    tools.map((t) => t.name),
    [
      'ysh_news_sources',
      'ysh_scan_news',
      'ysh_news',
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
      'ysh_render_video',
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
  assert.match(contexts[0].text, /ysh_news_sources/)
  assert.match(contexts[0].text, /ysh_scan_news/)
  assert.match(contexts[0].text, /ysh_news/)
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

test('DSH ysh_news_sources / ysh_scan_news / ysh_news share handlers with aliases, respect weekly window, reject snippet_only, and feed ysh_start Live mode', async () => {
  const prevModelKey = process.env.MODEL_API_KEY
  process.env.MODEL_API_KEY = ''

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-live-scan-'))
  const runsDir = path.join(tmpDir, 'runs')
  const sourcesFile = path.join(tmpDir, 'news-sources.json')

  try {
    const mockFetch = async (url, init) => {
      const target = String(url)
      if (target.includes('/releases')) {
        return new Response(
          JSON.stringify([
            {
              id: 201,
              tag_name: 'v0.2.2',
              name: 'DSH v0.2.2',
              html_url: 'https://github.com/deepseek-ai/deepseek-harness/releases/tag/v0.2.2',
              body: 'Thay đổi đáng chú ý: bổ sung agent sandbox và hỗ trợ plugin bản tin công nghệ.',
              draft: false,
              prerelease: false,
              published_at: '2026-10-08T10:00:00Z',
              author: { login: 'dsh-team' },
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (target.endsWith('/extract')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                url: 'https://aws.amazon.com/blogs/devops/aws-cdk-guide',
                raw_content:
                  'Hướng dẫn đầy đủ giúp người xem tự dựng pipeline CI/CD bằng AWS CDK và CodePipeline với bước kiểm chứng tự động.',
              },
            ],
            failed_results: [
              {
                url: 'https://aws.amazon.com/blogs/devops/unavailable-post',
                error: 'HTTP 403 blocked',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      const reqBody = JSON.parse(String(init?.body ?? '{}'))
      return new Response(
        JSON.stringify({
          results: [
            {
              title: 'Dựng CI/CD bằng AWS CDK',
              url: 'https://aws.amazon.com/blogs/devops/aws-cdk-guide',
              content: `Snippet cho ${reqBody.query}`,
              author: 'AWS DevOps Team',
              published_date: '2026-10-08',
            },
            {
              title: 'Bài lỗi trích xuất',
              url: 'https://aws.amazon.com/blogs/devops/unavailable-post',
              content: 'Snippet nhưng extract bị lỗi.',
              published_date: '2026-10-07',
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
            purpose: 'Giới thiệu điểm tin AWS DevOps & DSH',
            keyPoints: ['Tóm tắt điểm nổi bật'],
            seconds: 60,
            passageIds: ['CP01'],
          },
          {
            sceneId: 'S02',
            purpose: 'Chi tiết hướng dẫn dựng CI/CD bằng AWS CDK',
            keyPoints: ['Dựng được pipeline CodePipeline'],
            seconds: 60,
            passageIds: ['CP01'],
          },
          {
            sceneId: 'S03',
            purpose: 'Tổng kết và link tài liệu gốc',
            keyPoints: ['Xem AWS DevOps Blog'],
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
      fetchImpl: mockFetch,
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

    // 1. Canonical ysh_news_sources & alias ysh_clubs share same config
    const upsertGh = await toolByName.get('ysh_news_sources').execute(
      {
        action: 'upsert',
        id: 'deepseek-harness-releases',
        name: 'DeepSeek Harness Releases',
        provider: 'github_releases',
        repository: 'deepseek-ai/deepseek-harness',
        sourcesFile: sourcesFile,
      },
      execCtx,
    )
    assert.equal(upsertGh.ok, true, upsertGh.error)
    const upsertAws = await toolByName.get('ysh_clubs').execute(
      {
        action: 'upsert',
        clubId: 'aws-devops-blog',
        clubName: 'AWS DevOps Blog',
        provider: 'tavily',
        queries: ['AWS CDK tutorial'],
        includeDomains: ['aws.amazon.com'],
        includePathPrefixes: ['/blogs/devops'],
        clubsFile: sourcesFile,
      },
      execCtx,
    )
    assert.equal(upsertAws.ok, true, upsertAws.error)

    const listViaNew = await toolByName.get('ysh_news_sources').execute(
      { action: 'list', sourcesFile },
      execCtx,
    )
    const listViaAlias = await toolByName.get('ysh_clubs').execute(
      { action: 'list', clubsFile: sourcesFile },
      execCtx,
    )
    assert.equal(listViaNew.data.sources.length, listViaAlias.data.clubs.length)
    assert.deepEqual(listViaNew, JSON.parse(JSON.stringify(listViaNew)))
    assert.deepEqual(listViaAlias, JSON.parse(JSON.stringify(listViaAlias)))

    // 2. Strict weekly scan keeps exact date window without falling back to latest
    const strictEmptyWeek = await toolByName.get('ysh_scan_news').execute(
      { from: '2026-11-30', to: '2026-12-06', sourceIds: ['deepseek-harness-releases'], runsDir, sourcesFile },
      execCtx,
    )
    assert.equal(strictEmptyWeek.ok, true, strictEmptyWeek.error)
    assert.equal(strictEmptyWeek.data.archiveStatus, 'empty')
    assert.equal(strictEmptyWeek.data.fallbackUsed, undefined)
    assert.equal(strictEmptyWeek.data.posts.length, 0)

    // DSH may send an incidental latest default together with an explicit window.
    // The explicit window must win so weekly scans are not blocked by a schema default.
    const incidentalLatest = await toolByName.get('ysh_scan_news').execute(
      {
        latest: 10,
        week: 'current',
        from: '2026-11-30',
        to: '2026-12-06',
        sourceIds: ['deepseek-harness-releases'],
        runsDir,
        sourcesFile,
      },
      execCtx,
    )
    assert.equal(incidentalLatest.ok, true, incidentalLatest.error)
    assert.equal(incidentalLatest.data.archiveStatus, 'empty')
    assert.equal(incidentalLatest.data.fallbackUsed, undefined)

    // 3. Explicit latest scan via ysh_scan_news + alias ysh_scan_clubs yield same selectable postIds
    const latestScan = await toolByName.get('ysh_scan_news').execute(
      { latest: 3, runsDir, sourcesFile },
      execCtx,
    )
    assert.equal(latestScan.ok, true, latestScan.error)
    assert.deepEqual(latestScan, JSON.parse(JSON.stringify(latestScan)))
    assert.equal(latestScan.data.archiveStatus, 'partial_or_failed') // unavailable post kept!
    const selectablePost = latestScan.data.posts.find((p) => p.selectable)
    const unavailablePost = latestScan.data.posts.find((p) => !p.selectable)
    assert.ok(selectablePost)
    assert.ok(unavailablePost)
    assert.equal(unavailablePost.contentStatus, 'unavailable')

    const readAlias = await toolByName.get('ysh_club_news').execute(
      { from: latestScan.data.window.from, to: latestScan.data.window.to, runsDir },
      execCtx,
    )
    const readNew = await toolByName.get('ysh_news').execute(
      { from: latestScan.data.window.from, to: latestScan.data.window.to, runsDir },
      execCtx,
    )
    assert.deepEqual(
      readAlias.data.posts.map((p) => p.postId),
      readNew.data.posts.map((p) => p.postId),
    )

    // 4. Reject snippet_only both via newsSelection AND direct newsItems
    const badStartSelection = await toolByName.get('ysh_start').execute(
      {
        brief: {
          topic: 'Test snippet blocked',
          audience: 'Devs',
          targetMinutes: 3,
          creatorAngle: 'Góc nhìn kỹ thuật rõ ràng',
        },
        newsSelection: {
          window: latestScan.data.window,
          postIds: [unavailablePost.postId],
        },
        runsDir,
      },
      execCtx,
    )
    assert.equal(badStartSelection.ok, false)
    assert.match(badStartSelection.error, /chưa đủ điều kiện|Chờ bổ sung nội dung/)

    const badDirect = await toolByName.get('ysh_start').execute(
      {
        brief: {
          topic: 'Test direct snippet blocked',
          audience: 'Devs',
          targetMinutes: 3,
          creatorAngle: 'Góc nhìn kỹ thuật rõ ràng',
        },
        newsItems: [
          {
            clubId: 'aws-devops-blog',
            url: 'https://aws.amazon.com/blogs/devops/snip',
            title: 'Only Snippet',
            text: 'Snippet dài hơn 10 ký tự nhưng vẫn phải bị từ chối.',
            sourceKind: 'tavily_discovery',
            contentStatus: 'snippet_only',
            retrievedAt: '2026-12-02T03:00:00Z',
          },
        ],
        runsDir,
      },
      execCtx,
    )
    assert.equal(badDirect.ok, false)
    assert.match(badDirect.error, /snippet_only/)

    // 5. article_text item opens Live run via ysh_start({ newsSelection })
    const started = await toolByName.get('ysh_start').execute(
      {
        brief: {
          topic: 'Dựng CI/CD với AWS CDK',
          audience: 'Lập trình viên DevOps',
          targetMinutes: 3,
          creatorAngle: 'Tập trung những gì dựng được từ bài tutorial AWS CDK',
        },
        newsSelection: {
          window: latestScan.data.window,
          postIds: [selectablePost.postId],
        },
        runsDir,
      },
      execCtx,
    )
    assert.equal(started.ok, true, started.error)
    assert.equal(started.data.mode, 'live')
    assert.equal(started.data.status, 'AWAITING_OUTLINE_APPROVAL')

    effects[0].cleanup()
  } finally {
    if (prevModelKey === undefined) delete process.env.MODEL_API_KEY
    else process.env.MODEL_API_KEY = prevModelKey
  }
})

test('DSH ysh_export checks active IMAGE_PROVIDER and ysh_render_video renders approved run with guard check', async () => {
  const prevImageProvider = process.env.IMAGE_PROVIDER
  const prevNrKey = process.env.NINEROUTER_API_KEY
  const prevNrUrl = process.env.NINEROUTER_URL
  const prevNrImg = process.env.NINEROUTER_IMAGE_MODEL
  try {
    process.env.IMAGE_PROVIDER = '9router'
    process.env.NINEROUTER_URL = 'http://127.0.0.1:20128'
    process.env.NINEROUTER_IMAGE_MODEL = 'gemini-3.1-flash-image'
    process.env.NINEROUTER_API_KEY = 'your_9router_api_key_here'

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-video-proj-'))
    const runsDir = path.join(tmpDir, 'runs')
    const outDir = path.join(tmpDir, 'output')
    fs.mkdirSync(runsDir, { recursive: true })

    const fakeExecRunner = async (command, args) => {
      const bin = path.basename(command).toLowerCase()
      if (bin.includes('ffprobe')) {
        const target = args[args.length - 1]
        if (target.endsWith('.mp4')) {
          return {
            stdout: JSON.stringify({
              streams: [
                { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080 },
                { codec_type: 'audio', codec_name: 'aac' },
              ],
              format: { duration: '24.000' },
            }),
            stderr: '',
          }
        }
        return {
          stdout: JSON.stringify({
            streams: [{ codec_type: 'audio', codec_name: 'pcm_s16le' }],
            format: { duration: '6.000' },
          }),
          stderr: '',
        }
      }
      const outPath = args[args.length - 1]
      fs.mkdirSync(path.dirname(outPath), { recursive: true })
      fs.writeFileSync(outPath, 'FAKE_MEDIA')
      return { stdout: '', stderr: '' }
    }

    const { ctx, tools, effects } = createMockContext({ approvalPolicy: 'always' })
    plugin.apply(ctx, {
      defaultMode: 'mock',
      retryBaseDelayMs: 0,
      videoRenderOverrides: { execRunner: fakeExecRunner },
    })
    const toolByName = new Map(tools.map((t) => [t.name, t]))
    const execCtx = { agent: { id: 'a-vid', session: { id: 's-vid' } } }

    const brief = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'fixtures/brief-no-history.json'), 'utf8'))
    const s1 = await toolByName.get('ysh_start').execute({ brief, mode: 'mock', runsDir }, execCtx)
    assert.equal(s1.ok, true, s1.error)
    const runId = s1.data.runId

    const s2 = await toolByName.get('ysh_approve_outline').execute({ runId, version: 1, runsDir }, execCtx)
    assert.equal(s2.ok, true, s2.error)

    // Unapproved run is blocked by ysh_render_video
    const blocked = await toolByName.get('ysh_render_video').execute({ runId, outDir, runsDir }, execCtx)
    assert.equal(blocked.ok, false)
    assert.match(blocked.error, /chưa có lần duyệt cuối/)

    const decisions = (s2.data.report?.warnings ?? [])
      .filter((w) => w.requiresDecision)
      .map((w) => ({
        warningId: w.warningId,
        action: 'acknowledge',
        reason: 'Xác nhận cho kiểm thử DSH render video',
      }))
    const s3 = await toolByName.get('ysh_approve_final').execute(
      { runId, draftVersion: 1, reportVersion: 1, decisions, runsDir },
      execCtx,
    )
    assert.equal(s3.ok, true, s3.error)

    // ysh_export in live mode with withImages=true checks NINEROUTER_API_KEY (not GEMINI_API_KEY)
    const liveExportMissing = await toolByName.get('ysh_export').execute(
      { runId, outDir: path.join(outDir, runId), withImages: true, mode: 'live', runsDir },
      execCtx,
    )
    assert.equal(liveExportMissing.ok, false)
    assert.match(liveExportMissing.error, /NINEROUTER_API_KEY/)
    assert.equal(liveExportMissing.error.includes('GEMINI_API_KEY'), false)

    // ysh_render_video renders MP4 + SRT + manifest via shared orchestrator
    const rendered = await toolByName.get('ysh_render_video').execute(
      { runId, outDir, mode: 'mock', runsDir },
      execCtx,
    )
    assert.equal(rendered.ok, true, rendered.error)
    assert.equal(rendered.data.runId, runId)
    assert.ok(fs.existsSync(rendered.data.files.video))
    assert.ok(fs.existsSync(rendered.data.files.subtitles))
    assert.ok(fs.existsSync(rendered.data.files.manifest))

    effects[0].cleanup()
  } finally {
    if (prevImageProvider === undefined) delete process.env.IMAGE_PROVIDER
    else process.env.IMAGE_PROVIDER = prevImageProvider
    if (prevNrKey === undefined) delete process.env.NINEROUTER_API_KEY
    else process.env.NINEROUTER_API_KEY = prevNrKey
    if (prevNrUrl === undefined) delete process.env.NINEROUTER_URL
    else process.env.NINEROUTER_URL = prevNrUrl
    if (prevNrImg === undefined) delete process.env.NINEROUTER_IMAGE_MODEL
    else process.env.NINEROUTER_IMAGE_MODEL = prevNrImg
  }
})

test('DSH plugin audit regressions: guards cover apply_patch, grep, dot-segments, bash secret/gate bypass, protected sourcesFile, and repo root', async () => {
  const { evaluateYshGuard } = await import('../lib/guards.js')
  const { resolveProjectRoot } = await import('../lib/runner.js')
  const guard = (toolName, toolInput) =>
    evaluateYshGuard({ toolName, toolInput, config: {}, approvalPolicy: 'always' })

  // 1. resolveProjectRoot falls back to repo root containing src/cli.ts even when sessionCwd is outside repo
  const resolvedRoot = resolveProjectRoot(undefined, os.tmpdir())
  assert.equal(fs.existsSync(path.join(resolvedRoot, 'src', 'cli.ts')), true)

  // 2. Normalized path catches runs/./run-1.json
  assert.ok(guard('write_file', { file_path: 'runs/./run-1.json' }))

  // 3. apply_patch targeting .env or runs/*.json is blocked
  assert.ok(
    guard('apply_patch', { patch: '*** Begin Patch\n*** Update File: .env\n@@\n-A=1\n+A=2\n*** End Patch' }),
  )
  assert.ok(
    guard('apply_patch', { patch: '*** Begin Patch\n*** Update File: runs/run-1.json\n@@\n*** End Patch' }),
  )

  // 4. grep/glob targeting .env is blocked
  assert.ok(guard('grep', { path: '.env', pattern: 'KEY' }))

  // 5. bash token-level secret check blocks `.env.example .env` bypass and blocks snapshot/gate shell commands
  assert.ok(guard('bash', { command: 'cat .env.example .env' }))
  assert.equal(guard('bash', { command: 'cat .env.example' }), null)
  assert.ok(guard('bash', { command: 'node -e "fs.writeFileSync(\'runs/r1.json\', \'{}\')"' }))
  assert.ok(guard('bash', { command: 'node src/cli.ts approve final run-1' }))

  // 6. ysh_news_sources rejects protected target paths like runs/hack.json or .env
  const { ctx, tools, effects } = createMockContext({ approvalPolicy: 'always' })
  plugin.apply(ctx, { defaultMode: 'mock', retryBaseDelayMs: 0 })
  const toolByName = new Map(tools.map((t) => [t.name, t]))
  const execCtx = { agent: { id: 'a-sec', session: { id: 's-sec' } } }

  const badSrc = await toolByName.get('ysh_news_sources').execute({ action: 'list', sourcesFile: 'runs/hack.json' }, execCtx)
  assert.equal(badSrc.ok, false)
  assert.match(badSrc.error, /bảo vệ/)

  const badEnv = await toolByName.get('ysh_news_sources').execute({ action: 'list', sourcesFile: '.env' }, execCtx)
  assert.equal(badEnv.ok, false)
  assert.match(badEnv.error, /bảo vệ/)

  effects[0].cleanup()
})

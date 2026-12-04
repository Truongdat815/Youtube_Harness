/**
 * In-process workflow bridge for DeepSeek Harness Desktop (`dsh`).
 *
 * Loads the repo's Node 24 TypeScript modules directly so `ysh_*` tools can inject
 * a DSH-backed ModelAdapter (`ctx.llm` + `agent.model.current()`) while sharing the exact
 * same RunStore, Zod contracts, prompts, state machine, and 15 Hard Invariants as CLI & Web Studio.
 */

import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createDshModelAdapter } from './dsh-model-adapter.js'

const moduleCache = new Map()
const PROTECTED_REGISTRY_PATH_PATTERNS = [
  /(?:^|\/)\.env(?:\.[^/]+)?$/i,
  /(?:^|\/)runs\/[^/]+\.json$/i,
  /(?:^|\/)runs\/_club-news(?:\/|$)/i,
]

async function loadHarnessModules(projectRoot) {
  const cacheKey = path.resolve(projectRoot)
  const cached = moduleCache.get(cacheKey)
  if (cached) return cached

  const load = async (relPath) => {
    try {
      return await import(pathToFileURL(path.join(cacheKey, relPath)).href)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new Error(
        `Không thể nạp module TypeScript "${relPath}" trong ${cacheKey} (yêu cầu Node.js >= 24): ${msg}`,
      )
    }
  }

  const promise = Promise.all([
    load('src/config.ts'),
    load('src/contracts.ts'),
    load('src/run-store.ts'),
    load('src/workflow.ts'),
    load('src/adapters/model.ts'),
    load('src/adapters/search.ts'),
    load('src/adapters/gemini-image.ts'),
    load('src/club-news/contracts.ts'),
    load('src/club-news/registry.ts'),
    load('src/club-news/scan.ts'),
    load('src/utils/fs.ts'),
    load('src/history.ts'),
    load('src/video/render-video.ts'),
  ])
    .then(
      ([
        configMod,
        contractsMod,
        runStoreMod,
        workflowMod,
        modelMod,
        searchMod,
        imageMod,
        clubContractsMod,
        clubRegistryMod,
        clubScanMod,
        fsMod,
        historyMod,
        videoRenderMod,
      ]) => ({
        configMod,
        contractsMod,
        runStoreMod,
        workflowMod,
        modelMod,
        searchMod,
        imageMod,
        clubContractsMod,
        clubRegistryMod,
        clubScanMod,
        fsMod,
        historyMod,
        videoRenderMod,
      }),
    )
    .catch((err) => {
      moduleCache.delete(cacheKey)
      throw err
    })

  moduleCache.set(cacheKey, promise)
  return promise
}

function isWithinDir(targetPath, baseDir) {
  const resolvedBase = path.resolve(baseDir)
  const resolvedTarget = path.resolve(targetPath)
  const rel = path.relative(resolvedBase, resolvedTarget)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function resolveFromProject(projectRoot, rawPath, options = {}) {
  const { allowTmpDir = true, forbidProtectedTargets = false } = options
  const resolved = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(projectRoot, rawPath)
  const inProject = isWithinDir(resolved, projectRoot)
  const inTmp = allowTmpDir && isWithinDir(resolved, os.tmpdir())
  if (!inProject && !inTmp) {
    throw new Error(`Đường dẫn vượt ra ngoài thư mục dự án cho phép: ${rawPath}`)
  }
  if (forbidProtectedTargets) {
    const norm = resolved.replace(/\\/g, '/')
    if (PROTECTED_REGISTRY_PATH_PATTERNS.some((re) => re.test(norm))) {
      throw new Error(
        `Không được ghi/đọc cấu hình nguồn tin tại đường dẫn được bảo vệ (${rawPath}).`,
      )
    }
  }
  return resolved
}

function resolveRunsDir(projectRoot, mods, runsDirArg) {
  if (typeof runsDirArg === 'string' && runsDirArg.trim()) {
    return resolveFromProject(projectRoot, runsDirArg.trim(), { allowTmpDir: true })
  }
  const cfg = mods.configMod.loadConfig({
    mode: 'mock',
    envFilePath: path.join(projectRoot, '.env'),
  })
  return resolveFromProject(projectRoot, cfg.runsDir, { allowTmpDir: true })
}

function formatErrorResponse(err) {
  if (err && typeof err === 'object' && Array.isArray(err.issues)) {
    const details = err.issues
      .map((issue) => `${issue.path?.join('.') || 'input'}: ${issue.message}`)
      .join('; ')
    return { ok: false, exitCode: 1, error: `LỖI DỮ LIỆU: ${details}` }
  }
  const message = err instanceof Error ? err.message : String(err)
  return { ok: false, exitCode: 1, error: message }
}

async function createInProcessWorkflow({
  projectRoot,
  mods,
  mode,
  runsDirArg,
  requireModel,
  requireSearch,
  requireGemini,
  requireImage,
  ctx,
  agent,
  signal,
  pluginConfig,
}) {
  const runsDir = resolveRunsDir(projectRoot, mods, runsDirArg)
  const cfg = mods.configMod.loadConfig({
    mode,
    runsDir,
    envFilePath: path.join(projectRoot, '.env'),
  })

  // DSH owns model configuration and credentials for Live mode (`MODEL_API_KEY` may be empty!).
  // Only check SEARCH_API_KEY or selected image provider key when the step actually calls them.
  if (mode === 'live') {
    mods.configMod.assertLiveEnvReady(cfg, {
      requireModel: false,
      requireSearch: Boolean(requireSearch),
      requireImage: Boolean(requireImage || requireGemini),
    })
  }

  const store = new mods.runStoreMod.RunStore(runsDir)
  let model
  if (!requireModel || mode === 'mock') {
    model = new mods.modelMod.MockModelAdapter()
  } else {
    model = await createDshModelAdapter({
      projectRoot,
      ctx,
      agent,
      signal,
      retryBaseDelayMs: pluginConfig?.retryBaseDelayMs,
    })
  }

  const search =
    mode === 'live' && requireSearch
      ? mods.searchMod.createSearchAdapter(cfg)
      : new mods.searchMod.MockSearchAdapter()
  const imageAdapter = mods.imageMod.createImageAdapter(cfg)

  const workflow = new mods.workflowMod.ScriptHarnessWorkflow({
    store,
    model,
    search,
    imageAdapter,
    baseDir: projectRoot,
  })

  return { cfg, store, runsDir, workflow }
}

export async function runDshNewsSources({ projectRoot, args }) {
  try {
    const mods = await loadHarnessModules(projectRoot)
    const rawCustomPath =
      typeof args?.sourcesFile === 'string' && args.sourcesFile.trim()
        ? args.sourcesFile.trim()
        : typeof args?.clubsFile === 'string' && args.clubsFile.trim()
          ? args.clubsFile.trim()
          : undefined
    const customPath = rawCustomPath
      ? resolveFromProject(projectRoot, rawCustomPath, {
          allowTmpDir: true,
          forbidProtectedTargets: true,
        })
      : undefined
    const action = typeof args?.action === 'string' ? args.action.trim().toLowerCase() : 'list'
    const toClubViews = (sources) => sources.map(mods.clubRegistryMod.newsSourceToClubConfig)

    if (!action || action === 'list') {
      const { registry, paths } = mods.clubRegistryMod.loadNewsSourcesRegistry(projectRoot, {
        customPath,
      })
      return {
        ok: true,
        exitCode: 0,
        data: {
          sourcesFile: paths.readPath,
          clubsFile: paths.readPath,
          version: registry.version,
          sources: registry.sources,
          clubs: toClubViews(registry.sources),
        },
      }
    }

    if (action === 'upsert') {
      const result = mods.clubRegistryMod.upsertNewsSource(
        projectRoot,
        {
          id: typeof args?.id === 'string' ? args.id : typeof args?.clubId === 'string' ? args.clubId : undefined,
          name:
            typeof args?.name === 'string'
              ? args.name
              : typeof args?.clubName === 'string'
                ? args.clubName
                : undefined,
          provider: typeof args?.provider === 'string' ? args.provider : undefined,
          queries: Array.isArray(args?.queries) ? args.queries.map(String) : undefined,
          includeDomains: Array.isArray(args?.includeDomains)
            ? args.includeDomains.map(String)
            : undefined,
          excludeDomains: Array.isArray(args?.excludeDomains)
            ? args.excludeDomains.map(String)
            : undefined,
          includePathPrefixes: Array.isArray(args?.includePathPrefixes)
            ? args.includePathPrefixes.map(String)
            : undefined,
          repository: typeof args?.repository === 'string' ? args.repository : undefined,
          trendingPeriod: typeof args?.trendingPeriod === 'string' ? args.trendingPeriod : undefined,
          trendingLanguage:
            typeof args?.trendingLanguage === 'string' ? args.trendingLanguage : undefined,
          homepageUrl: typeof args?.homepageUrl === 'string' ? args.homepageUrl : undefined,
          enabled: typeof args?.enabled === 'boolean' ? args.enabled : undefined,
          maxResults: args?.maxResults !== undefined ? Number(args.maxResults) : undefined,
          notes: typeof args?.notes === 'string' ? args.notes : undefined,
        },
        { customPath },
      )
      return {
        ok: true,
        exitCode: 0,
        data: {
          sourcesFile: result.writtenPath,
          clubsFile: result.writtenPath,
          created: result.created,
          source: result.source,
          club: mods.clubRegistryMod.newsSourceToClubConfig(result.source),
          sources: result.registry.sources,
          clubs: toClubViews(result.registry.sources),
        },
      }
    }

    if (action === 'remove') {
      const targetId =
        typeof args?.id === 'string' && args.id.trim()
          ? args.id
          : typeof args?.clubId === 'string' && args.clubId.trim()
            ? args.clubId
            : ''
      if (!targetId) {
        throw new Error('Cần truyền id (hoặc clubId) để xóa nguồn tin.')
      }
      const result = mods.clubRegistryMod.removeNewsSource(projectRoot, targetId, { customPath })
      return {
        ok: true,
        exitCode: 0,
        data: {
          sourcesFile: result.writtenPath,
          clubsFile: result.writtenPath,
          removed: result.removed,
          sources: result.registry.sources,
          clubs: toClubViews(result.registry.sources),
        },
      }
    }

    if (action === 'toggle') {
      const targetId =
        typeof args?.id === 'string' && args.id.trim()
          ? args.id
          : typeof args?.clubId === 'string' && args.clubId.trim()
            ? args.clubId
            : ''
      if (!targetId) {
        throw new Error('Cần truyền id (hoặc clubId) để bật/tắt nguồn tin.')
      }
      const result = mods.clubRegistryMod.toggleNewsSource(
        projectRoot,
        targetId,
        typeof args?.enabled === 'boolean' ? args.enabled : undefined,
        { customPath },
      )
      return {
        ok: true,
        exitCode: 0,
        data: {
          sourcesFile: result.writtenPath,
          clubsFile: result.writtenPath,
          source: result.source,
          club: mods.clubRegistryMod.newsSourceToClubConfig(result.source),
          sources: result.registry.sources,
          clubs: toClubViews(result.registry.sources),
        },
      }
    }

    throw new Error(
      `Hành động action không hợp lệ: "${action}". Chỉ hỗ trợ "list", "upsert", "toggle", hoặc "remove".`,
    )
  } catch (err) {
    return formatErrorResponse(err)
  }
}

export const runDshClubs = runDshNewsSources

export async function runDshScanNews({ projectRoot, args, pluginConfig }) {
  try {
    const mods = await loadHarnessModules(projectRoot)
    const runsDir = resolveRunsDir(projectRoot, mods, args?.runsDir)
    const clubNewsDir = path.join(runsDir, '_club-news')
    const rawCustomPath =
      typeof args?.sourcesFile === 'string' && args.sourcesFile.trim()
        ? args.sourcesFile.trim()
        : typeof args?.clubsFile === 'string' && args.clubsFile.trim()
          ? args.clubsFile.trim()
          : undefined
    const customPath = rawCustomPath
      ? resolveFromProject(projectRoot, rawCustomPath, {
          allowTmpDir: true,
          forbidProtectedTargets: true,
        })
      : undefined
    const rawIds = Array.isArray(args?.sourceIds)
      ? args.sourceIds
      : Array.isArray(args?.clubIds)
        ? args.clubIds
        : undefined
    const clubIds = rawIds ? rawIds.map((x) => String(x).trim()).filter(Boolean) : undefined

    const fromFlag = typeof args?.from === 'string' && args.from.trim() ? args.from.trim() : undefined
    const toFlag = typeof args?.to === 'string' && args.to.trim() ? args.to.trim() : undefined
    const weekFlag = typeof args?.week === 'string' && args.week.trim() ? args.week.trim() : undefined
    // DSH may populate optional tool fields with defaults. An explicit time
    // window is authoritative, so ignore an incidental `latest` value instead
    // of rejecting an otherwise valid weekly/date-bounded scan.
    const hasLatest = args?.latest !== undefined && !fromFlag && !toFlag && !weekFlag

    const cfg = mods.configMod.loadConfig({
      mode: 'live',
      runsDir,
      envFilePath: path.join(projectRoot, '.env'),
      preferFileEnv: true,
    })
    const searchConfig = pluginConfig?.searchConfig ?? {
      searchApiKey: cfg.searchApiKey,
      searchBaseUrl: cfg.searchBaseUrl,
      searchTimeoutMs: cfg.searchTimeoutMs,
    }
    const commonOpts = {
      clubsFilePath: customPath,
      clubIds: clubIds && clubIds.length > 0 ? clubIds : undefined,
      projectRoot,
      searchConfig,
      githubApiBaseUrl: pluginConfig?.githubApiBaseUrl,
      githubTrendingBaseUrl: pluginConfig?.githubTrendingBaseUrl,
      githubToken: pluginConfig?.githubToken,
      fetchImpl: pluginConfig?.fetchImpl,
    }

    let refreshOptions
    if (hasLatest) {
      const latestNum = Number(args.latest)
      if (!Number.isInteger(latestNum) || latestNum < 1 || latestNum > 20) {
        throw new Error('Tham số latest phải là số nguyên từ 1 đến 20.')
      }
      refreshOptions = { ...commonOpts, latest: latestNum }
    } else if (fromFlag || toFlag) {
      if (!fromFlag || !toFlag) {
        throw new Error('Cần truyền đủ cả from và to (YYYY-MM-DD).')
      }
      refreshOptions = {
        ...commonOpts,
        window: mods.clubScanMod.validateScanWindow(fromFlag, toFlag),
      }
    } else if (!weekFlag || weekFlag === 'current') {
      refreshOptions = { ...commonOpts, window: mods.clubScanMod.getVietnamWeekWindow() }
    } else if (weekFlag === 'previous') {
      refreshOptions = {
        ...commonOpts,
        window: mods.clubScanMod.getPreviousWeekWindow(mods.clubScanMod.getVietnamWeekWindow()),
      }
    } else {
      throw new Error(`Giá trị week không hợp lệ: "${weekFlag}". Chỉ hỗ trợ "current" hoặc "previous".`)
    }

    const listing = await mods.clubScanMod.refreshAndListClubNews(clubNewsDir, refreshOptions)
    return { ok: true, exitCode: 0, data: listing }
  } catch (err) {
    return formatErrorResponse(err)
  }
}

export const runDshScanClubs = runDshScanNews

export async function runDshNewsList({ projectRoot, args, pluginConfig }) {
  if (args?.refresh === true || args?.latest !== undefined) {
    return runDshScanNews({ projectRoot, args, pluginConfig })
  }
  try {
    const mods = await loadHarnessModules(projectRoot)
    const runsDir = resolveRunsDir(projectRoot, mods, args?.runsDir)
    const clubNewsDir = path.join(runsDir, '_club-news')

    const fromFlag = typeof args?.from === 'string' && args.from.trim() ? args.from.trim() : undefined
    const toFlag = typeof args?.to === 'string' && args.to.trim() ? args.to.trim() : undefined
    const weekFlag = typeof args?.week === 'string' && args.week.trim() ? args.week.trim() : undefined

    let window
    if (fromFlag || toFlag) {
      if (!fromFlag || !toFlag) {
        throw new Error('Cần truyền đủ cả from và to (YYYY-MM-DD).')
      }
      window = mods.clubScanMod.validateScanWindow(fromFlag, toFlag)
    } else if (!weekFlag || weekFlag === 'current') {
      window = mods.clubScanMod.getVietnamWeekWindow()
    } else if (weekFlag === 'previous') {
      window = mods.clubScanMod.getPreviousWeekWindow(mods.clubScanMod.getVietnamWeekWindow())
    } else {
      throw new Error(`Giá trị week không hợp lệ: "${weekFlag}". Chỉ hỗ trợ "current" hoặc "previous".`)
    }

    const listing = mods.clubScanMod.listClubNewsForSelection(clubNewsDir, window)
    const rawFilterIds = Array.isArray(args?.sourceIds)
      ? args.sourceIds
      : Array.isArray(args?.clubIds)
        ? args.clubIds
        : undefined
    const filterIds = rawFilterIds
      ? new Set(rawFilterIds.map((x) => String(x).trim().toLowerCase()).filter(Boolean))
      : null
    if (filterIds && filterIds.size > 0) {
      const filteredClubs = (listing.clubs ?? []).filter((c) =>
        filterIds.has(String(c.clubId ?? '').toLowerCase()),
      )
      const filteredPosts = (listing.posts ?? []).filter((p) =>
        filterIds.has(String(p.clubId ?? '').toLowerCase()),
      )
      return {
        ok: true,
        exitCode: 0,
        data: {
          ...listing,
          clubs: filteredClubs,
          posts: filteredPosts,
        },
      }
    }
    return { ok: true, exitCode: 0, data: listing }
  } catch (err) {
    return formatErrorResponse(err)
  }
}

export const runDshClubNews = runDshNewsList

export async function runDshStart({
  projectRoot,
  ctx,
  agent,
  signal,
  args,
  defaultMode,
  pluginConfig,
}) {
  try {
    const mods = await loadHarnessModules(projectRoot)
    const mode = args?.mode === 'mock' ? 'mock' : args?.mode === 'live' ? 'live' : defaultMode
    const runsDir = resolveRunsDir(projectRoot, mods, args?.runsDir)
    const clubNewsDir = path.join(runsDir, '_club-news')

    let rawBrief
    if (typeof args?.briefFile === 'string' && args.briefFile.trim()) {
      rawBrief = mods.fsMod.readJsonFile(resolveFromProject(projectRoot, args.briefFile.trim()))
    } else if (args?.brief && typeof args.brief === 'object') {
      rawBrief = args.brief
    } else {
      throw new Error('Cần truyền tham số brief hoặc briefFile cho ysh_start.')
    }
    const brief = mods.contractsMod.CreatorBriefSchema.parse(rawBrief)

    const rawSelection = args?.newsSelection ?? args?.clubNewsSelection
    const rawDirectItems = args?.newsItems ?? args?.clubPosts
    const rawNewsFile =
      typeof args?.newsFile === 'string' && args.newsFile.trim()
        ? args.newsFile.trim()
        : typeof args?.clubNewsFile === 'string' && args.clubNewsFile.trim()
          ? args.clubNewsFile.trim()
          : undefined

    const clubInputCount =
      Number(Boolean(args?.newsSelection || args?.clubNewsSelection)) +
      Number(args?.newsItems !== undefined || args?.clubPosts !== undefined) +
      Number(Boolean(rawNewsFile))
    if (clubInputCount > 1) {
      throw new Error(
        'Chỉ được truyền một nguồn tin: newsSelection/clubNewsSelection, newsItems/clubPosts hoặc newsFile/clubNewsFile.',
      )
    }

    let clubPosts
    if (rawSelection) {
      const selection = mods.clubContractsMod.ClubNewsSelectionInputSchema.parse(rawSelection)
      clubPosts = mods.clubScanMod.resolveClubNewsSelection(clubNewsDir, selection)
    } else if (rawDirectItems !== undefined) {
      clubPosts = mods.clubContractsMod.ClubPostsSelectionArraySchema.parse(rawDirectItems)
    } else if (rawNewsFile) {
      const rawClub = mods.fsMod.readJsonFile(resolveFromProject(projectRoot, rawNewsFile))
      const items =
        rawClub && typeof rawClub === 'object' && !Array.isArray(rawClub) && 'posts' in rawClub
          ? rawClub.posts
          : rawClub
      clubPosts = mods.clubContractsMod.ClubPostsSelectionArraySchema.parse(items)
    }

    const { workflow } = await createInProcessWorkflow({
      projectRoot,
      mods,
      mode,
      runsDirArg: args?.runsDir,
      requireModel: true,
      requireSearch: !clubPosts,
      ctx,
      agent,
      signal,
      pluginConfig,
    })

    const snapshot = await workflow.start({ brief, mode, clubPosts })
    return { ok: true, exitCode: 0, data: snapshot }
  } catch (err) {
    return formatErrorResponse(err)
  }
}

export async function runDshAnswer({ projectRoot, ctx, agent, signal, args, pluginConfig }) {
  try {
    const mods = await loadHarnessModules(projectRoot)
    const runsDir = resolveRunsDir(projectRoot, mods, args?.runsDir)
    const store = new mods.runStoreMod.RunStore(runsDir)
    const existing = store.load(args.runId)
    const hasClubPosts = Boolean(existing.clubPosts && existing.clubPosts.length > 0)

    const { workflow } = await createInProcessWorkflow({
      projectRoot,
      mods,
      mode: existing.mode,
      runsDirArg: args?.runsDir,
      requireModel: true,
      requireSearch: !hasClubPosts,
      ctx,
      agent,
      signal,
      pluginConfig,
    })

    const snapshot = await workflow.answer(args.runId, args.angle)
    return { ok: true, exitCode: 0, data: snapshot }
  } catch (err) {
    return formatErrorResponse(err)
  }
}

export async function runDshApproveOutline({ projectRoot, ctx, agent, signal, args, pluginConfig }) {
  try {
    const mods = await loadHarnessModules(projectRoot)
    const runsDir = resolveRunsDir(projectRoot, mods, args?.runsDir)
    const store = new mods.runStoreMod.RunStore(runsDir)
    const existing = store.load(args.runId)

    const { workflow } = await createInProcessWorkflow({
      projectRoot,
      mods,
      mode: existing.mode,
      runsDirArg: args?.runsDir,
      requireModel: true,
      requireSearch: false,
      ctx,
      agent,
      signal,
      pluginConfig,
    })

    const snapshot = await workflow.approveOutline(
      args.runId,
      Number(args.version),
      args?.approvedBy || 'creator',
    )
    return { ok: true, exitCode: 0, data: snapshot }
  } catch (err) {
    return formatErrorResponse(err)
  }
}

export async function runDshRevise({ projectRoot, ctx, agent, signal, args, pluginConfig }) {
  try {
    const mods = await loadHarnessModules(projectRoot)
    const runsDir = resolveRunsDir(projectRoot, mods, args?.runsDir)
    const store = new mods.runStoreMod.RunStore(runsDir)
    const existing = store.load(args.runId)

    const { workflow } = await createInProcessWorkflow({
      projectRoot,
      mods,
      mode: existing.mode,
      runsDirArg: args?.runsDir,
      requireModel: true,
      requireSearch: false,
      ctx,
      agent,
      signal,
      pluginConfig,
    })

    const snapshot =
      args.target === 'outline'
        ? await workflow.reviseOutline(args.runId, args.note)
        : args.target === 'draft'
          ? await workflow.reviseDraft(args.runId, args.note)
          : (() => {
              throw new Error(`Mục tiêu revise không hợp lệ: "${args.target}".`)
            })()
    return { ok: true, exitCode: 0, data: snapshot }
  } catch (err) {
    return formatErrorResponse(err)
  }
}

export async function runDshRecheck({ projectRoot, ctx, agent, signal, args, pluginConfig }) {
  try {
    const mods = await loadHarnessModules(projectRoot)
    const runsDir = resolveRunsDir(projectRoot, mods, args?.runsDir)
    const store = new mods.runStoreMod.RunStore(runsDir)
    const existing = store.load(args.runId)
    const ingestionMod = await import(pathToFileURL(path.join(projectRoot, 'src', 'ingestion.ts')).href)
    const updatedSources = ingestionMod.loadSourcesInputFile(args.sourcesFile, projectRoot)

    const { workflow } = await createInProcessWorkflow({
      projectRoot,
      mods,
      mode: existing.mode,
      runsDirArg: args?.runsDir,
      requireModel: true,
      requireSearch: false,
      ctx,
      agent,
      signal,
      pluginConfig,
    })

    const snapshot = await workflow.recheck(args.runId, updatedSources)
    return { ok: true, exitCode: 0, data: snapshot }
  } catch (err) {
    return formatErrorResponse(err)
  }
}

export async function runDshApproveFinal({ projectRoot, args }) {
  try {
    const mods = await loadHarnessModules(projectRoot)
    const { workflow } = await createInProcessWorkflow({
      projectRoot,
      mods,
      mode: 'mock',
      runsDirArg: args?.runsDir,
      requireModel: false,
      requireSearch: false,
    })

    const decisions = mods.contractsMod.DecisionsFileSchema.parse({
      decisions: Array.isArray(args?.decisions) ? args.decisions : [],
    }).decisions

    const snapshot = workflow.approveFinal({
      runId: args.runId,
      draftVersion: Number(args.draftVersion),
      reportVersion: Number(args.reportVersion),
      decisions,
      approvedBy: args?.approvedBy || 'creator',
    })
    return { ok: true, exitCode: 0, data: snapshot }
  } catch (err) {
    return formatErrorResponse(err)
  }
}

export async function runDshExport({ projectRoot, args }) {
  try {
    const mods = await loadHarnessModules(projectRoot)
    const runsDir = resolveRunsDir(projectRoot, mods, args?.runsDir)
    const store = new mods.runStoreMod.RunStore(runsDir)
    const existing = store.load(args.runId)
    const imgMode = args?.mode === 'live' ? 'live' : args?.mode === 'mock' ? 'mock' : existing.mode
    const withImages = Boolean(args?.withImages)

    const { workflow } = await createInProcessWorkflow({
      projectRoot,
      mods,
      mode: imgMode,
      runsDirArg: args?.runsDir,
      requireModel: false,
      requireSearch: false,
      requireImage: withImages && imgMode === 'live',
    })

    const outDir = resolveFromProject(projectRoot, args?.outDir || `output/${args.runId}`)
    const { snapshot, result } = await workflow.export(args.runId, outDir, { withImages })
    return { ok: true, exitCode: 0, data: { snapshot, exported: result } }
  } catch (err) {
    return formatErrorResponse(err)
  }
}

export async function runDshRenderVideo({ projectRoot, args, pluginConfig }) {
  try {
    const mods = await loadHarnessModules(projectRoot)
    const runsDir = resolveRunsDir(projectRoot, mods, args?.runsDir)
    const outBaseDir = resolveFromProject(projectRoot, args?.outDir || 'output')
    const mode = args?.mode === 'live' ? 'live' : args?.mode === 'mock' ? 'mock' : undefined
    const manifest = await mods.videoRenderMod.renderApprovedVideo(args.runId, {
      runsDir,
      outputBaseDir: outBaseDir,
      mode,
      envFilePath: path.join(projectRoot, '.env'),
      forceRegenerateMedia: Boolean(args?.forceRegenerate),
      imageAdapter: pluginConfig?.videoRenderOverrides?.imageAdapter,
      speechAdapter: pluginConfig?.videoRenderOverrides?.speechAdapter,
      execRunner: pluginConfig?.videoRenderOverrides?.execRunner,
      ffmpegBin: pluginConfig?.videoRenderOverrides?.ffmpegBin,
      ffprobeBin: pluginConfig?.videoRenderOverrides?.ffprobeBin,
    })
    return { ok: true, exitCode: 0, data: manifest }
  } catch (err) {
    const formatted = formatErrorResponse(err)
    if (err && typeof err === 'object' && Array.isArray(err.sceneErrors) && err.sceneErrors.length > 0) {
      return { ...formatted, sceneErrors: err.sceneErrors }
    }
    return formatted
  }
}

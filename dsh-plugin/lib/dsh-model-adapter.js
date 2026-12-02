/**
 * DSH-native ModelAdapter bridge.
 *
 * Reads the active session model via `agent.model.current()` (fallback `agent.options`)
 * and dispatches JSON completion requests through `ctx.llm.stream(...)` so DeepSeek Harness
 * owns credentials and provider routing while YouTube Script Harness preserves all prompts,
 * sequential micro-tasks, checkpointing, and state machine invariants.
 */

import path from 'node:path'
import { pathToFileURL } from 'node:url'

function makeCodedError(message, code, extra = {}) {
  const err = new Error(message)
  err.code = code
  for (const [k, v] of Object.entries(extra)) {
    err[k] = v
  }
  return err
}

export function makeAbortError(message = 'Yêu cầu gọi model DSH đã bị hủy.') {
  const err = makeCodedError(message, 'ABORTED')
  err.name = 'AbortError'
  return err
}

export function resolveAgentModelSelection(agent) {
  let current = null
  try {
    current = typeof agent?.model?.current === 'function' ? agent.model.current() : null
  } catch {
    current = null
  }
  if (current && typeof current.provider === 'string' && current.provider.trim() && typeof current.model === 'string' && current.model.trim()) {
    return {
      provider: current.provider.trim(),
      model: current.model.trim(),
      ...(current.reasoningEffort !== undefined ? { reasoningEffort: current.reasoningEffort } : {}),
    }
  }

  const opt = agent?.options
  if (opt && typeof opt.provider === 'string' && opt.provider.trim() && typeof opt.model === 'string' && opt.model.trim()) {
    return {
      provider: opt.provider.trim(),
      model: opt.model.trim(),
      ...(opt.reasoningEffort !== undefined ? { reasoningEffort: opt.reasoningEffort } : {}),
    }
  }

  return null
}

export function createDshChatJsonTransport({ ctx, agent, signal }) {
  const llm = ctx?.llm ?? (typeof ctx?.get === 'function' ? ctx.get('llm') : undefined)
  if (!llm || typeof llm.stream !== 'function') {
    throw makeCodedError(
      'Dịch vụ gọi model của DSH (ctx.llm) chưa sẵn sàng trong phiên hiện tại.',
      'NO_ADAPTER',
    )
  }

  const selection = resolveAgentModelSelection(agent)
  if (!selection) {
    throw makeCodedError(
      'Phiên DSH hiện tại chưa chọn model (provider/model). Hãy chọn một model hoạt động trong chat DSH rồi thử lại.',
      'NO_MODEL',
    )
  }

  return {
    providerName: `dsh:${selection.provider}`,
    modelName: selection.model,
    async completeChatJson(req) {
      const activeSignal = req.signal ?? signal
      if (activeSignal?.aborted) {
        throw makeAbortError(`Yêu cầu gọi model DSH đã bị hủy cho vai trò ${req.role}.`)
      }

      const streamOpts = {
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort !== undefined ? { reasoningEffort: selection.reasoningEffort } : {}),
        system: req.system,
        messages: [{ role: 'user', content: [{ type: 'text', text: req.user }] }],
        temperature: req.temperature,
        maxTokens: req.maxTokens,
        ...(activeSignal ? { signal: activeSignal } : {}),
      }

      const textDeltas = []
      const blockTexts = []
      let finishReason = 'stop'
      let terminalError = null

      try {
        for await (const chunk of llm.stream(streamOpts)) {
          if (!chunk || typeof chunk !== 'object') continue
          if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
            textDeltas.push(chunk.text)
          } else if (
            chunk.type === 'block-end' &&
            chunk.block?.type === 'text' &&
            typeof chunk.block.text === 'string'
          ) {
            blockTexts.push(chunk.block.text)
          } else if (chunk.type === 'finish') {
            const reason = chunk.reason
            const kind = typeof reason === 'string' ? reason : reason?.kind
            if (kind === 'aborted') {
              terminalError = makeAbortError(
                reason?.failure?.message || `Yêu cầu gọi model DSH đã bị hủy cho vai trò ${req.role}.`,
              )
              break
            }
            if (kind === 'error') {
              const failure = reason?.failure ?? {}
              const code = typeof failure.code === 'string' ? failure.code : 'LLM_ERROR'
              const status =
                typeof failure.status === 'number'
                  ? failure.status
                  : code === 'AUTH'
                    ? 401
                    : undefined
              terminalError = makeCodedError(
                `Model DSH (${selection.provider}/${selection.model}) lỗi cho vai trò ${req.role}: ${failure.message || code}`,
                code,
                status !== undefined ? { httpStatus: status } : {},
              )
              break
            }
            if (kind === 'max-tokens') {
              finishReason = 'length'
            } else {
              finishReason = 'stop'
            }
          }
        }
      } catch (err) {
        if (activeSignal?.aborted || err?.name === 'AbortError') {
          throw makeAbortError(`Yêu cầu gọi model DSH đã bị hủy cho vai trò ${req.role}.`)
        }
        throw err
      }

      if (terminalError) {
        throw terminalError
      }
      if (activeSignal?.aborted) {
        throw makeAbortError(`Yêu cầu gọi model DSH đã bị hủy cho vai trò ${req.role}.`)
      }

      const content = textDeltas.length > 0 ? textDeltas.join('') : blockTexts.join('')
      return { content, finishReason }
    },
  }
}

export async function createDshModelAdapter({
  projectRoot,
  ctx,
  agent,
  signal,
  retryBaseDelayMs,
}) {
  const modelModule = await import(
    pathToFileURL(path.join(projectRoot, 'src', 'adapters', 'model.ts')).href
  )
  const transport = createDshChatJsonTransport({ ctx, agent, signal })
  return modelModule.createTransportModelAdapter(transport, {
    signal,
    retryBaseDelayMs,
  })
}

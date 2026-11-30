# GitHub Copilot Instructions — YouTube Script Harness

Read `AGENTS.md` and `docs/ai-context/02-CODING-CONVENTIONS-AND-INVARIANTS.md` before suggesting or modifying code.

Key repository rules:
- Node.js 24 native TypeScript (`"type": "module"`, `erasableSyntaxOnly: true`). Never generate TS `enum`, `namespace`, or constructor parameter properties. Always include `.ts` extensions on relative imports.
- Schema validation uses **Zod v4** (`zod` ^4.x); always pass both key and value schemas to `z.record(z.string(), z.unknown())`.
- Tests use built-in `node:test` and `node:assert/strict` and must stay deterministic in `--mode mock` without network calls.
- Live adapters:
  - Text harness + interactive brief chat: `DeepSeekModelAdapter` (`src/adapters/model.ts`)
  - Public web search: `TavilySearchAdapter` (`src/adapters/search.ts`)
  - Scene storyboard images: `GeminiImageAdapter` (`src/adapters/gemini-image.ts`)
- Never leak `visibility: "internal"` sources into search queries or `youtube-metadata.md`.
- Always verify changes with `npm run typecheck` and `npm test`.

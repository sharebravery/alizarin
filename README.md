# Alizarin

Alizarin is a local-first, Markdown-first desktop editor focused on a quiet, polished writing experience.

## Implementation source of truth

Before coding, read in this order:

1. [`docs/PRD.md`](docs/PRD.md)
2. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
3. [`docs/DESIGN_HANDOFF.md`](docs/DESIGN_HANDOFF.md)
4. [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md)
5. [`designs/alizarin/README.md`](designs/alizarin/README.md)
6. Open [`designs/alizarin/Alizarin Prototype v5.html`](designs/alizarin/Alizarin%20Prototype%20v5.html)

The approved design status is recorded in `designs/alizarin/_d_meta.json`.

## Executor rule

Coding agents should execute one phase from `docs/IMPLEMENTATION_PLAN.md` at a time and must not independently change frozen product, architecture, or design decisions.

## Getting started

Built on the [`electron-vite/electron-vite-react`](https://github.com/electron-vite/electron-vite-react) template. Package manager: **pnpm**.

```bash
pnpm install      # install dependencies
pnpm dev          # launch the dev app
pnpm build        # production build (vite build + electron-builder)
pnpm test         # unit tests (vitest)
pnpm test:e2e     # build + Playwright e2e tests
pnpm typecheck    # type-check the project
```

## Current status

Phase 0 (Repository foundation) is complete: the cleaned Electron + Vite + React + Tailwind shell boots, the production build pipeline compiles, and the retained template tests pass. Product implementation begins with Phase 1 (Electron security baseline and typed bridge).

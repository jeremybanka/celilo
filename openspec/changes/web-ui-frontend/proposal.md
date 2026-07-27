## Why

celilo has no web frontend today — the only UI is the Ink terminal TUI. This change
introduces the web UI: a React + tRPC single-page app served by the Bun backend, with a
mechanism for modules to ship their own UI, and real-time state/log updates. This is a
large planned design; this change commits the **core architectural contracts** (tech
stack, module-UI integration, real-time updates, serving model) rather than every
component detail, so later changes can build features against a stable frontend contract.

## What Changes

- New `frontend/` SPA: React + TypeScript (strict), tRPC client with WebSocket
  subscriptions, TanStack Query for server state, Jotai for shared client state, React
  Router, Tailwind + Shadcn UI, built with Vite.
- Serving model: the Bun backend serves the built SPA and is the single origin — it hosts
  the core tRPC API, proxies module APIs under `/api/functions/<capability>/*` to their
  local ports (injecting auth), and SPA-falls-back to `index.html`. Caddy is not required
  in front for API routing.
- Module UI integration via Module Federation: a module ships a separately built UI that
  the core app loads at runtime and renders (error-bounded, same browser context — trust
  the vetted module, no sandbox). Per the design's resolved review comments, a module's
  contribution is split into a `ui/` directory (frontend React components only) and a
  `trpc/` directory (the module's tRPC backend, which also serves capability-driven
  configuration requests from other modules). Module UI entry points SHALL conform to a
  shared interface via the TypeScript `satisfies` operator.
- Real-time updates via tRPC subscriptions: module state changes and streamed
  terraform/ansible logs push to the UI over WebSockets.

## Capabilities

### New Capabilities

- `web-ui`: the web frontend architecture — SPA stack + Bun serving/proxy model, module
  UI federation contract, and real-time subscription contract.

### Modified Capabilities

<!-- none -->

## Impact

- New `frontend/` project (Vite/React/tRPC/Tailwind/Shadcn) and backend serving/proxy
  routes in `apps/celilo/src` (SPA fallback, `/api/functions/*` module proxy).
- New tRPC subscription procedures for module state and log streaming.
- Module authoring surface: a `ui/` + `trpc/` layout and a manifest `ui.module_path`
  pointer; MODULE_DEVELOPMENT_GUIDE update.
- Out of scope (design defers): offline/PWA, mobile optimization, i18n, formal
  accessibility/WCAG, module-UI sandboxing, module-UI API versioning.

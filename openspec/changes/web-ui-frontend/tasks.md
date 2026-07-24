## Status

**0% done (0/9 implementation tasks).** Archive candidate: **NO** (nothing implemented).
Evidence:
- No web frontend exists — no `frontend/` directory, no `vite.config.*` anywhere in the repo. The only `react` dependency (`apps/celilo/package.json`) is the Ink terminal TUI (`ink`, `ink-text-input`), not a web SPA.
- No tRPC server or client — no `@trpc/server`/`@trpc/client`/`initTRPC` in `apps/celilo/src`; no `jotai`, `@tanstack/react-query`, `tailwindcss`, or `react-router` deps.
- No Bun SPA-serving / `/api/functions/*` proxy route and no Module Federation config found.

**Capabilities touched:** `web-ui`

## 1. Frontend project + core stack

- [ ] 1.1 Scaffold `frontend/` with Vite + React (strict TS), Tailwind, Shadcn UI — not found; no `frontend/` dir, no vite config
- [ ] 1.2 tRPC client (`lib/trpc.ts`) with WebSocket link; TanStack Query provider; Jotai; React Router — not found; none of these deps present
- [ ] 1.3 Core layout (TopNav + Sidebar + main), dark mode via Tailwind — not found

## 2. Bun serving + module API proxy

- [ ] 2.1 Serve the built SPA from the Bun backend with SPA fallback to `index.html` — not found
- [ ] 2.2 Proxy `/api/functions/<capability>/*` to the module's local API port, injecting the auth header; route core tRPC under `/api/trpc` — not found (no such route in `apps/celilo/src`)

## 3. Core views

- [ ] 3.1 Dashboard, module list/detail, configure, logs, system settings routes — not found (no web UI)
- [ ] 3.2 Reusable components: ModuleCard, ModuleStateIndicator, LogViewer, schema-driven ConfigForm (React Hook Form + zod) — not found

## 4. Real-time updates

- [ ] 4.1 tRPC subscription: watch module state; `useModuleState` hook + indicator — not found (no tRPC server)
- [ ] 4.2 tRPC subscription: stream terraform/ansible logs; LogViewer live tail — not found

## 5. Module UI federation

- [ ] 5.1 Define the module UI entry-point interface; module authors conform via `satisfies` — not found
- [ ] 5.2 Establish the module `ui/` (frontend) + `trpc/` (module backend) layout and `ui.module_path` manifest key — not found (no `ui.module_path` in any manifest; no `ui/`+`trpc/` module layout)
- [ ] 5.3 Core app loads a module's federated UI at runtime and renders it error-bounded — not found

## 6. Verify

- [ ] 6.1 `bun run build` produces a served SPA; module API proxy reaches a module port — (manual/runtime — not verified; blocked, no SPA to build)
- [ ] 6.2 Module state change and log stream appear live in the UI — (manual/runtime — not verified; no UI)
- [ ] 6.3 A proof-of-concept module UI loads and renders in the core app — (manual/runtime — not verified; not implemented)

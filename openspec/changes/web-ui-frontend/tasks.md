## 1. Frontend project + core stack

- [ ] 1.1 Scaffold `frontend/` with Vite + React (strict TS), Tailwind, Shadcn UI
- [ ] 1.2 tRPC client (`lib/trpc.ts`) with WebSocket link; TanStack Query provider; Jotai; React Router
- [ ] 1.3 Core layout (TopNav + Sidebar + main), dark mode via Tailwind

## 2. Bun serving + module API proxy

- [ ] 2.1 Serve the built SPA from the Bun backend with SPA fallback to `index.html`
- [ ] 2.2 Proxy `/api/functions/<capability>/*` to the module's local API port, injecting the auth header; route core tRPC under `/api/trpc`

## 3. Core views

- [ ] 3.1 Dashboard, module list/detail, configure, logs, system settings routes
- [ ] 3.2 Reusable components: ModuleCard, ModuleStateIndicator, LogViewer, schema-driven ConfigForm (React Hook Form + zod)

## 4. Real-time updates

- [ ] 4.1 tRPC subscription: watch module state; `useModuleState` hook + indicator
- [ ] 4.2 tRPC subscription: stream terraform/ansible logs; LogViewer live tail

## 5. Module UI federation

- [ ] 5.1 Define the module UI entry-point interface; module authors conform via `satisfies`
- [ ] 5.2 Establish the module `ui/` (frontend) + `trpc/` (module backend, incl. capability-driven config requests) layout and `ui.module_path` manifest key
- [ ] 5.3 Core app loads a module's federated UI at runtime and renders it error-bounded

## 6. Verify

- [ ] 6.1 `bun run build` produces a served SPA; module API proxy reaches a module port
- [ ] 6.2 Module state change and log stream appear live in the UI
- [ ] 6.3 A proof-of-concept module UI loads and renders in the core app

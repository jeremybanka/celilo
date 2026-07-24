## ADDED Requirements

### Requirement: Web frontend stack and single-origin serving

celilo SHALL provide a web frontend as a React + TypeScript SPA built with Vite, using
tRPC (type-safe API), TanStack Query (server state), Jotai (shared client state), and
React Router. The Bun backend SHALL be the single origin: serving the built SPA (falling
back to `index.html` for client routes), hosting the core tRPC API, and proxying module
APIs — no separate reverse proxy needed for API routing.

#### Scenario: SPA served with client-route fallback

- **WHEN** a browser requests a client-side route path that is not an API or asset path
- **THEN** the backend SHALL return the SPA `index.html` so client routing can render the view

#### Scenario: Module API proxied under one origin

- **WHEN** the frontend calls `/api/functions/<capability>/...`
- **THEN** the backend SHALL proxy the request to that module's local API port and inject the auth header, keeping everything same-origin

### Requirement: Module-provided UI via federation

A module MAY ship a UI the core app loads at runtime via Module Federation, rendered in an
error boundary in the shared browser context (vetted module, no sandbox this iteration). A
module's UI SHALL be a `ui/` directory (React components) plus a `trpc/` directory (its
tRPC backend, which also serves capability-driven config requests). The UI entry point
SHALL conform to a shared interface (TypeScript `satisfies`); the manifest SHALL point to
the built UI via `ui.module_path`.

#### Scenario: Core app renders a module UI

- **WHEN** a module declares a `ui.module_path` and the operator opens that module's UI
- **THEN** the core app SHALL dynamically load the module's federated UI bundle and render its component within an error boundary

#### Scenario: Module without a UI

- **WHEN** a module declares no UI
- **THEN** the core app SHALL indicate the module provides no custom UI rather than erroring

### Requirement: Real-time updates via tRPC subscriptions

The frontend SHALL receive real-time updates over tRPC WebSocket subscriptions. Module
state changes SHALL push to subscribed views, and terraform/ansible deploy logs SHALL be
streamable to a live log view.

#### Scenario: Module state pushed live

- **WHEN** a module's state changes while a view is subscribed to it
- **THEN** the UI SHALL update its state indicator without a manual refresh

#### Scenario: Deploy logs streamed

- **WHEN** a deploy phase (terraform or ansible) writes log output while the log view is subscribed
- **THEN** new lines SHALL appear in the live log view as they are produced

## ADDED Requirements

### Requirement: Web frontend stack and single-origin serving

celilo SHALL provide a web frontend as a React + TypeScript single-page app built with
Vite, using tRPC for the type-safe API, TanStack Query for server state, Jotai for shared
client state, and React Router for routing. The Bun backend SHALL be the single origin: it
SHALL serve the built SPA (falling back to `index.html` for client routes), host the core
tRPC API, and proxy module APIs — so no separate reverse proxy is required for API routing.

#### Scenario: SPA served with client-route fallback

- **WHEN** a browser requests a client-side route path that is not an API or asset path
- **THEN** the backend SHALL return the SPA `index.html` so client routing can render the view

#### Scenario: Module API proxied under one origin

- **WHEN** the frontend calls `/api/functions/<capability>/...`
- **THEN** the backend SHALL proxy the request to that module's local API port and inject the auth header, keeping everything same-origin

### Requirement: Module-provided UI via federation

A module MAY ship its own UI that the core app loads at runtime via Module Federation and
renders inside an error boundary in the shared browser context (trusting the vetted
module; no sandbox in this iteration). A module's UI contribution SHALL be organized as a
`ui/` directory (frontend React components) and a `trpc/` directory (the module's tRPC
backend, which also handles capability-driven configuration requests from other modules).
The module UI entry point SHALL conform to a shared interface enforced via the TypeScript
`satisfies` operator, and the manifest SHALL point to the built UI via a `ui.module_path`.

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

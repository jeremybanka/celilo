# Technical Design: UI/Frontend Architecture

## Status
🚧 **DRAFT** - Not yet reviewed

## Document Purpose

This document defines Conductor's frontend architecture, covering:
1. **Technology Stack**: React, tRPC, state management
2. **Plugin UI Integration**: How plugins provide their own UI components
3. **Real-Time Updates**: WebSocket/subscriptions for live state updates
4. **Component Architecture**: Reusable components, layout, theming
5. **Build & Deployment**: How frontend is built and served

## Related Documents
- [Plugin Lifecycle](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md) - Plugin system that UI manages
- [Plugin Development Guide](./PLUGIN_DEVELOPMENT_GUIDE.md) - How plugins create UI components

## Frontend Philosophy

1. **Progressive Enhancement**: Core functionality works without JavaScript
2. **Real-Time Feedback**: Users see changes immediately (via WebSockets)
3. **Plugin Flexibility**: Plugins can provide custom UIs without breaking core
4. **Type Safety**: End-to-end type safety from DB → API → UI
5. **Performance**: Fast initial load, code splitting, lazy loading

## 1. Technology Stack

### Core Stack

**Framework**: React 18
- Hooks-based architecture
- Concurrent rendering for better UX
- Suspense for async data loading

**Type Safety**: TypeScript
- Strict mode enabled
- End-to-end type safety with tRPC

**API Layer**: tRPC
- Type-safe RPC between backend and frontend
- WebSocket subscriptions for real-time updates
- Automatic type inference

**State Management**: TanStack Query (React Query)
- Server state management
- Automatic caching and invalidation
- Optimistic updates

**Routing**: React Router v6
- Client-side routing
- Nested routes for plugin UIs

**Client State**: Jotai
- Atomic state management library
- Fine-grained reactivity
- Simple API for shared UI state
- https://jotai.org/

**Styling**: Tailwind CSS
- Utility-first CSS
- Consistent design system
- Easy theming

**UI Components**: Shadcn UI
- Headless UI components
- Built on Radix UI primitives
- Customizable, accessible

### Build Tools

**Bundler**: Vite
- Fast dev server with HMR
- Optimized production builds
- Code splitting and lazy loading

**Package Manager**: Bun
- Fast installs
- Compatible with npm packages

## 2. Application Structure

```
frontend/
├── src/
│   ├── main.tsx                 # App entry point
│   ├── App.tsx                  # Root component
│   ├── routes/                  # Route definitions
│   │   ├── index.tsx            # Dashboard
│   │   ├── plugins/
│   │   │   ├── index.tsx        # Plugin list
│   │   │   ├── import.tsx       # Import plugin
│   │   │   └── [id]/
│   │   │       ├── index.tsx    # Plugin overview
│   │   │       ├── configure.tsx # Configure plugin
│   │   │       ├── logs.tsx     # Plugin logs
│   │   │       └── ui.tsx       # Plugin custom UI
│   │   ├── system/
│   │   │   ├── settings.tsx     # System settings
│   │   │   └── logs.tsx         # System logs
│   │   └── auth/
│   │       ├── login.tsx        # Login page
│   │       └── logout.tsx       # Logout
│   ├── components/              # Reusable components
│   │   ├── ui/                  # Shadcn UI components
│   │   ├── layouts/             # Page layouts
│   │   ├── PluginCard.tsx
│   │   ├── PluginStateIndicator.tsx
│   │   ├── LogViewer.tsx
│   │   └── ...
│   ├── lib/
│   │   ├── trpc.ts              # tRPC client setup
│   │   ├── auth.ts              # Auth utilities
│   │   └── utils.ts             # Utility functions
│   ├── hooks/
│   │   ├── usePlugins.ts        # Plugin data hooks
│   │   ├── usePluginState.ts    # Subscribe to plugin state
│   │   └── useRealtime.ts       # WebSocket subscriptions
│   ├── types/
│   │   └── index.ts             # Shared types
│   └── styles/
│       └── globals.css          # Global styles
├── public/                      # Static assets
├── index.html                   # HTML template
├── vite.config.ts               # Vite configuration
├── tailwind.config.js           # Tailwind configuration
├── tsconfig.json                # TypeScript configuration
└── package.json
```

<!-- COMMENT
great.
-->

## 3. Plugin UI Integration

### Problem Statement

Plugins need to provide custom UI for:
- Configuration forms (user interview)
- Status dashboards
- Management interfaces
- Custom visualizations

**Challenge**: How do we load plugin UI code dynamically without:
- Rebuilding the core UI for every plugin
- Creating security vulnerabilities
- Breaking type safety

### Approach: Module Federation (Webpack/Vite)

**Module Federation** allows loading JavaScript modules at runtime from different builds.

**How it Works**:
1. Plugin provides a UI module as a separate build
2. Core UI loads plugin module dynamically
3. Plugin module exports React components
4. Core UI renders plugin components in isolation

**Plugin UI Structure**:
```
plugins/grafana/
├── ui/
│   ├── src/
│   │   ├── ConfigForm.tsx       # Configuration UI
│   │   ├── Dashboard.tsx        # Plugin dashboard
│   │   └── index.ts             # Exports
│   ├── package.json
│   ├── vite.config.ts           # Module Federation config
│   └── tsconfig.json
└── manifest.yaml
```
 
 <!-- COMMENT
 Where are the tRPC implementations for this? Assuming this plugin needs to configure itself, there needs to be a tRPC backend to receive that configuration. Similarly for the dashboard. We need to bundle those trpc endpoints in with this package. therefore we should have a structure of `ui/frontend/src` `ui/backend/src` the plugin-maintainer can have whatever other directories they need (e.g. `ui/frontend/shared`). Everything you have currently in `ui/` should be moved to `ui/frontend`.
 -->
 
 <!-- COMMENT
 Actually, we want `ui` to be devoted to the frontend only, as you have it. we want a `trpc/` directory as well where the trpc backend will live. This backend will be able to take configuration requests from the UI and will also be able, if it provides a *capability*, to take configuration requests from other plugins. Configuration requests will need to go through a state machine defined later.
 -->

 Use-case: stoat is being installed, it depends on dns-external. The UI made an API call to, let's say, `/plugins/install`
 
 <!-- COMMENT
 This should satisfy an interface for default using the typescript directive `satisfies`
 -->

**Plugin UI Entry Point**:
```typescript
// plugins/grafana/ui/src/index.ts

import ConfigForm from './ConfigForm';
import Dashboard from './Dashboard';

export default {
  configForm: ConfigForm,
  dashboard: Dashboard,
};
```

**Vite Config for Plugin UI**:
```typescript
// plugins/grafana/ui/vite.config.ts

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import federation from '@originjs/vite-plugin-federation';

export default defineConfig({
  plugins: [
    react(),
    federation({
      name: 'grafana_ui',
      filename: 'remoteEntry.js',
      exposes: {
        './ui': './src/index.ts',
      },
      shared: ['react', 'react-dom'], // Share dependencies with host
    }),
  ],
  build: {
    target: 'esnext',
    minify: false, // For debugging
    cssCodeSplit: false,
  },
});
```

**Core UI Loading Plugin UI**:
```typescript
// frontend/src/routes/plugins/[id]/ui.tsx

import React, { Suspense, lazy } from 'react';
import { useParams } from 'react-router-dom';
import { trpc } from '@/lib/trpc';

const PluginUIContainer: React.FC = () => {
  const { id } = useParams();
  const { data: plugin } = trpc.plugin.get.useQuery({ id });

  if (!plugin?.ui_module_url) {
    return <div>This plugin does not provide a custom UI</div>;
  }

  // Dynamically import plugin UI module
  const PluginUI = lazy(() => {
    return import(/* @vite-ignore */ plugin.ui_module_url).then(module => ({
      default: module.default.dashboard,
    }));
  });

  return (
    <div className="plugin-ui-container">
      <Suspense fallback={<div>Loading plugin UI...</div>}>
        <ErrorBoundary>
          <PluginUI pluginId={id} />
        </ErrorBoundary>
      </Suspense>
    </div>
  );
};
```

**Plugin UI Props**:
```typescript
// Plugins receive these props
interface PluginUIProps {
  pluginId: string;
  // Plugin can use tRPC client to call Conductor API
  api: typeof trpc;
}

// Plugin dashboard component
const GrafanaDashboard: React.FC<PluginUIProps> = ({ pluginId, api }) => {
  const { data: config } = api.plugin.getConfig.useQuery({ id: pluginId });

  return (
    <div>
      <h2>Grafana Dashboard</h2>
      <p>Domain: {config?.domain}</p>
      {/* ... */}
    </div>
  );
};
```

### Security Considerations

**Plugin UI Isolation**:
- Plugin UI runs in the same browser context (no iframe)
- Plugin can access Conductor API (via tRPC)
- Plugin code is not sandboxed (trust required)

**Code Review**:
- Plugin UIs should be reviewed before importing
- Conductor could show warning: "This plugin UI is not verified"

**CSP (Content Security Policy)**:
- Strict CSP to prevent XSS
- Only load scripts from trusted domains

## 4. Real-Time Updates

### WebSocket Subscriptions

**tRPC Subscriptions** for real-time updates:

**Backend**:
```typescript
// backend/src/trpc/routers/plugin.ts

export const pluginRouter = router({
  // Query: Get plugin
  get: publicProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input }) => {
      return await db.query.plugins.findFirst({
        where: eq(plugins.id, input.id),
      });
    }),

  // Subscription: Watch plugin state changes
  watchState: publicProcedure
    .input(z.object({ id: z.string() }))
    .subscription(async function* ({ input }) {
      // Use EventEmitter to push updates
      const emitter = pluginStateEmitter;

      // Send initial state
      const plugin = await db.query.plugins.findFirst({
        where: eq(plugins.id, input.id),
      });
      yield { state: plugin.state, updatedAt: new Date() };

      // Listen for state changes
      const listener = (data: { pluginId: string; state: string }) => {
        if (data.pluginId === input.id) {
          return { state: data.state, updatedAt: new Date() };
        }
      };

      emitter.on('state-change', listener);

      // Cleanup
      try {
        while (true) {
          yield await new Promise(() => {});
        }
      } finally {
        emitter.off('state-change', listener);
      }
    }),
});
```

**Frontend**:
```typescript
// frontend/src/hooks/usePluginState.ts

export function usePluginState(pluginId: string) {
  const [state, setState] = useState<PluginState | null>(null);

  trpc.plugin.watchState.useSubscription(
    { id: pluginId },
    {
      onData: (data) => {
        setState(data.state);
      },
      onError: (error) => {
        console.error('State subscription error:', error);
      },
    }
  );

  return state;
}

// Usage in component
const PluginCard: React.FC<{ pluginId: string }> = ({ pluginId }) => {
  const state = usePluginState(pluginId);

  return (
    <div>
      <PluginStateIndicator state={state} />
      {state === 'DEPLOYING' && <ProgressBar />}
    </div>
  );
};
```

### Real-Time Log Streaming

```typescript
// Backend
export const logRouter = router({
  streamLogs: publicProcedure
    .input(z.object({ pluginId: z.string(), phase: z.enum(['terraform', 'ansible']) }))
    .subscription(async function* ({ input }) {
      const logFile = `/data/logs/${input.pluginId}/${input.phase}.log`;
      const tail = spawn('tail', ['-f', logFile]);

      for await (const chunk of tail.stdout) {
        yield { line: chunk.toString() };
      }
    }),
});

// Frontend
const LogViewer: React.FC<{ pluginId: string; phase: string }> = ({ pluginId, phase }) => {
  const [logs, setLogs] = useState<string[]>([]);

  trpc.log.streamLogs.useSubscription(
    { pluginId, phase },
    {
      onData: (data) => {
        setLogs(prev => [...prev, data.line]);
      },
    }
  );

  return (
    <pre className="log-viewer">
      {logs.join('\n')}
    </pre>
  );
};
```

## 5. State Management

Conductor uses a three-layer state management approach:
1. **TanStack Query** - Server state (plugins, resources, system data)
2. **Jotai** - Shared client state (sidebar state, theme, UI preferences)
3. **React `useState`** - Component-local state (form inputs, modal visibility)

### Server State (TanStack Query)

**All server data** is managed by TanStack Query:
- Plugins list
- Plugin details
- System settings
- Logs

**Automatic Features**:
- Caching (don't refetch unnecessarily)
- Background refetching (keep data fresh)
- Optimistic updates (instant UI feedback)
- Request deduplication

**Example**:
```typescript
// Query: Get all plugins
const { data: plugins, isLoading, error } = trpc.plugin.list.useQuery();

// Mutation: Import plugin
const importPlugin = trpc.plugin.import.useMutation({
  onSuccess: () => {
    // Invalidate plugins list to refetch
    queryClient.invalidateQueries(['plugin', 'list']);
  },
});
```

### Local State (React State & Jotai)

**UI-only state** (doesn't need to persist):
- Modal open/closed
- Form validation errors
- Sidebar collapsed
- Selected tab

**Simple Component State (React)**:
```typescript
const [isModalOpen, setIsModalOpen] = useState(false);
const [selectedTab, setSelectedTab] = useState('overview');
```

**Shared UI State (Jotai)**:
```typescript
import { atom, useAtom } from 'jotai';

// Define atoms
const sidebarCollapsedAtom = atom(false);
const activePluginIdAtom = atom<string | null>(null);

// Use in components
const Sidebar = () => {
  const [collapsed, setCollapsed] = useAtom(sidebarCollapsedAtom);
  return <aside className={collapsed ? 'collapsed' : ''}>...</aside>;
};

const Header = () => {
  const [collapsed, setCollapsed] = useAtom(sidebarCollapsedAtom);
  return <button onClick={() => setCollapsed(!collapsed)}>Toggle</button>;
};
```

**When to use what**:
- React `useState`: Component-local state that doesn't need sharing
- Jotai atoms: State shared between multiple components (sidebar, theme, filters)

### Form State (React Hook Form)

**Complex forms** use React Hook Form:
- Plugin configuration form
- System settings form

**Example**:
```typescript
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';

const ConfigForm: React.FC = () => {
  const form = useForm({
    resolver: zodResolver(pluginConfigSchema),
    defaultValues: {
      domain: '',
      admin_email: '',
    },
  });

  const saveConfig = trpc.plugin.configure.useMutation();

  const onSubmit = (data: any) => {
    saveConfig.mutate({ pluginId, config: data });
  };

  return (
    <form onSubmit={form.handleSubmit(onSubmit)}>
      <input {...form.register('domain')} />
      {form.formState.errors.domain && <span>Required</span>}
      <button type="submit">Save</button>
    </form>
  );
};
```

## 6. Component Architecture

### Layout System

```
┌─────────────────────────────────────────┐
│ TopNav (Logo, User Menu)               │
├─────────┬───────────────────────────────┤
│         │                               │
│ Sidebar │ Main Content                  │
│         │                               │
│ - Home  │ ┌───────────────────────────┐ │
│ - Plugins  │ Page Header               │ │
│ - System│ ├───────────────────────────┤ │
│         │ │ Page Content              │ │
│         │ │                           │ │
│         │ │                           │ │
│         │ └───────────────────────────┘ │
└─────────┴───────────────────────────────┘
```

### Reusable Components

**PluginCard**:
- Shows plugin name, state, actions
- Click to navigate to plugin details

**PluginStateIndicator**:
- Visual indicator of plugin state
- Color-coded badges (green = installed, yellow = deploying, red = error)

**LogViewer**:
- Monospace text area with log content
- Auto-scroll to bottom
- Search/filter logs

**ConfigForm**:
- Dynamic form based on plugin's user_config.json schema
- Renders appropriate input types (text, select, checkbox, etc.)

### Design System

**Colors**:
- Primary: Blue (#3B82F6)
- Success: Green (#10B981)
- Warning: Yellow (#F59E0B)
- Error: Red (#EF4444)
- Neutral: Gray scale

**Typography**:
- Headings: Inter
- Body: Inter
- Monospace: Fira Code (for logs, code)

**Spacing**: Tailwind spacing scale (4px base unit)

## 7. Build & Deployment

### Development

```bash
# Install dependencies
bun install

# Start dev server
bun run dev

# Vite dev server runs on http://localhost:5173
# Auto-reloads on file changes
```

### Production Build

```bash
# Build frontend
bun run build

# Output: dist/
# - index.html
# - assets/
#   - main-[hash].js
#   - main-[hash].css
#   - ...

# Preview production build locally
bun run preview
```

### Serving Frontend

**Conductor's Approach**: Backend (Bun) serves frontend and proxies plugin APIs

**Why this design**:
- Single service handles everything (frontend + API + plugin API proxying)
- Easier to develop and test (no need to run Caddy locally)
- Simpler deployment (one port, one process)
- Bun can inject authentication headers when proxying to plugins
- No CORS issues (everything under same origin)

```typescript
// backend/src/server.ts

import { readFileSync } from 'fs';
import { serve } from 'bun';

serve({
  port: 3000,
  fetch(req) {
    const url = new URL(req.url);

    // Core Conductor API (tRPC, plugin management)
    if (url.pathname.startsWith('/api/trpc') || url.pathname.startsWith('/api/plugin')) {
      return handleConductorAPI(req);
    }

    // Plugin API proxying
    if (url.pathname.startsWith('/api/functions/')) {
      return proxyToPluginAPI(req);
    }

    // Serve static frontend assets
    if (url.pathname.startsWith('/assets')) {
      return serveStatic(req);
    }

    // SPA fallback - serve index.html
    return new Response(readFileSync('./frontend/dist/index.html'), {
      headers: { 'Content-Type': 'text/html' },
    });
  },
});

// Proxy to plugin API services
async function proxyToPluginAPI(req: Request): Promise<Response> {
  const url = new URL(req.url);
  // Extract capability from path: /api/functions/idp/* -> "idp"
  const capability = url.pathname.split('/')[3];

  // Look up which port this capability is served on
  const pluginAPI = await getPluginAPIForCapability(capability);

  // Proxy to localhost:port
  const targetURL = `http://localhost:${pluginAPI.port}${url.pathname.replace(/^\/api\/functions\/[^/]+/, '')}`;

  // Forward request with auth header
  return fetch(targetURL, {
    method: req.method,
    headers: req.headers,
    body: req.body,
  });
}
```

**Caddy's Role**:
- Caddy is still used by web applications (Grafana, etc.) for reverse proxying
- Caddy can optionally sit in front of Conductor for TLS termination in production
- But Conductor itself handles all API routing internally

## 8. Plugin UI Development Workflow

### For Plugin Authors

**1. Create Plugin UI Directory**:
```bash
mkdir -p plugins/myplugin/ui/src
cd plugins/myplugin/ui
```

**2. Initialize Package**:
```bash
bun init
bun add react react-dom
bun add -d vite @vitejs/plugin-react @originjs/vite-plugin-federation
```

**3. Create Components**:
```typescript
// src/Dashboard.tsx
const MyPluginDashboard = ({ pluginId, api }) => {
  return <div>My Plugin Dashboard</div>;
};

export default MyPluginDashboard;

// src/index.ts
export { default as dashboard } from './Dashboard';
export { default as configForm } from './ConfigForm';
```

**4. Configure Vite**:
```typescript
// vite.config.ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import federation from '@originjs/vite-plugin-federation';

export default defineConfig({
  plugins: [
    react(),
    federation({
      name: 'myplugin_ui',
      filename: 'remoteEntry.js',
      exposes: { './ui': './src/index.ts' },
      shared: ['react', 'react-dom'],
    }),
  ],
});
```

**5. Build**:
```bash
bun run build
# Output: dist/remoteEntry.js
```

**6. Reference in Manifest**:
```yaml
# plugins/myplugin/manifest.yaml
metadata:
  name: myplugin
  # ...

ui:
  module_path: ui/dist/remoteEntry.js
```

**7. Test in Conductor**:
- Import plugin
- Navigate to plugin UI
- See your components rendered

## Design Decisions

### Approved Features
- **Dark Mode**: Yes, will be implemented with Tailwind CSS dark mode
- **API Proxying**: Bun handles all API proxying (not Caddy)
- **State Management**: TanStack Query (server) + Jotai (client) + React state (local)

### Features Not Needed
- **Offline Support**: No PWA, not needed for home lab management UI
- **Mobile Support**: Desktop-first, not optimized for mobile
- **Internationalization**: English only, not needed for home lab

### Deferred Topics
- **Plugin UI Security**: How to prevent malicious plugin UIs (rely on plugin vetting for now)
- **Plugin UI Versioning**: Breaking changes in plugin UI API (handle when needed)
- **Accessibility**: WCAG compliance level (basic accessibility but not formally tested)

## Next Steps

1. Set up Vite + React project
2. Implement core layout and routing
3. Build basic plugin list and detail views
4. Implement tRPC client with WebSocket subscriptions
5. Create Module Federation proof-of-concept for plugin UIs
6. Design and implement component library
7. Write plugin UI development guide

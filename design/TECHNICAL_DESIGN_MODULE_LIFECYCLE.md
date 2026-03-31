# Technical Design: Module Lifecycle and Variable Resolution

State questions:  

## QUESTIONS FOR REVIEW
- [Technical Design: Module Lifecycle and Variable Resolution](#technical-design-module-lifecycle-and-variable-resolution)
  - [QUESTIONS FOR REVIEW](#questions-for-review)
  - [Document Purpose](#document-purpose)
  - [1. Module File Structure](#1-module-file-structure)
    - [Module Categories](#module-categories)
    - [Representative File Structures](#representative-file-structures)
    - [Key Files Explained](#key-files-explained)
    - [Capability Schema Design](#capability-schema-design)
      - [The Problem](#the-problem)
      - [The Solution: Standard Capability Schemas](#the-solution-standard-capability-schemas)
      - [Example: DNS External Capability Schema (v1.0.0)](#example-dns-external-capability-schema-v100)
      - [Module Manifest Declaration](#module-manifest-declaration)
      - [Validation Process](#validation-process)
      - [Custom Capabilities](#custom-capabilities)
  - [2. System Architecture Overview](#2-system-architecture-overview)
    - [Management Server Components](#management-server-components)
    - [Database Schema (Drizzle ORM)](#database-schema-drizzle-orm)
  - [3. Module Installation State Machine](#3-module-installation-state-machine)
  - [4. The dns-external Module Installation Story](#4-the-dns-external-module-installation-story)
    - [Step 1: Importing the Module](#step-1-importing-the-module)
    - [Step 2: Validating the Module](#step-2-validating-the-module)
    - [Step 3: User Initiates Installation](#step-3-user-initiates-installation)
    - [Step 3a: Checking Prerequisites](#step-3a-checking-prerequisites)
    - [Step 4: User Interview](#step-4-user-interview)
    - [Step 5: Additional Information (Variables and Secrets)](#step-5-additional-information-variables-and-secrets)
    - [Step 6: Secret vs Non-Secret Data](#step-6-secret-vs-non-secret-data)
    - [Step 7: Generate Terraform and Ansible Configs](#step-7-generate-terraform-and-ansible-configs)
    - [Step 8: Build Steps](#step-8-build-steps)
    - [Step 9: Pre-Deployment Verification](#step-9-pre-deployment-verification)
    - [Step 10: Execute Terraform and Ansible](#step-10-execute-terraform-and-ansible)
    - [Step 11: Health Checks](#step-11-health-checks)
    - [Step 12: Lifecycle Hooks](#step-12-lifecycle-hooks)
    - [Step 13: Event Subscriptions](#step-13-event-subscriptions)
    - [Step 14: Cascading Module Execution](#step-14-cascading-module-execution)
    - [Summary of dns-external Installation](#summary-of-dns-external-installation)
  - [5. Variable Resolution Framework (Deep Dive)](#5-variable-resolution-framework-deep-dive)
    - [Variable Types and Syntax](#variable-types-and-syntax)
    - [Variable Declaration in Manifest](#variable-declaration-in-manifest)
    - [Variable Resolution Lifecycle](#variable-resolution-lifecycle)
    - [VariableResolver Implementation](#variableresolver-implementation)
    - [Variable Usage in Templates](#variable-usage-in-templates)
  - [6. Cross-Module Function Calls (Deep Dive)](#6-cross-module-function-calls-deep-dive)
    - [The Problem](#the-problem-1)
      - [Conductor's Authentication Architecture](#conductors-authentication-architecture)
      - [OIDC Flow with Grafana Example](#oidc-flow-with-grafana-example)
    - [Solution: Function Call Requests in Manifest](#solution-function-call-requests-in-manifest)
    - [Cross-Module Function Call Workflow](#cross-module-function-call-workflow)
    - [Authentik Module Capability Declaration](#authentik-module-capability-declaration)
    - [Capability Functions API Architecture](#capability-functions-api-architecture)
    - [CrossModuleDataManager - Orchestrating Function Calls](#crossmoduledatamanager---orchestrating-function-calls)
    - [Module Lifecycle Management - Cleanup on Uninstall](#module-lifecycle-management---cleanup-on-uninstall)
  - [7. Installing grafana Module (Complete Walkthrough)](#7-installing-grafana-module-complete-walkthrough)
    - [Step 1-3: Import, Validate, Install](#step-1-3-import-validate-install)
    - [Step 2a: Prerequisites Check](#step-2a-prerequisites-check)
    - [Step 4-6: User Interview and Configuration](#step-4-6-user-interview-and-configuration)
    - [Step 7-10: Terraform, Ansible, Deployment](#step-7-10-terraform-ansible-deployment)
    - [Step 11-13: Health Checks, Hooks, Events](#step-11-13-health-checks-hooks-events)
  - [8. Installing authentik Module (Brief Overview)](#8-installing-authentik-module-brief-overview)
    - [Prerequisites](#prerequisites)
    - [Capability Registration](#capability-registration)
    - [Module API Service Deployment](#module-api-service-deployment)
  - [9. Data Storage Locations](#9-data-storage-locations)
  - [10. State Machine Details](#10-state-machine-details)
  - [11. Validating Modules with E2E Tests](#11-validating-modules-with-e2e-tests)
  - [Summary](#summary)

These are open design questions that need clarification before implementation:

1. **UI Technical Design**: The module UI structure (React micro-frontends with Module Federation) needs a separate technical design document. Should this be added to the list of technical design documents?

## Document Purpose

This document provides a comprehensive technical design for the Conductor module system, focusing on the complete lifecycle of a module from import to post-installation. We use the `dns-external` module as our primary example, with references to how `web` and `idp` modules will interact in a multi-module system.

This design addresses two critical technical challenges:
1. **Variable Resolution Framework**: How variables like `$capability:dns_external.server.ip.primary` are declared, resolved, and injected
2. **Cross-Module Function Calls**: How modules call functions on other modules to get configuration data (OIDC credentials, email accounts, etc.)

## 1. Module File Structure

A Conductor module is a directory containing all files needed to deploy and manage a service. Modules fall into three categories, each with a different file structure:

### Module Categories

| Category | Description | `resources` section | Terraform | Ansible | Examples |
|---|---|---|---|---|---|
| **Full Infrastructure** | Deploys a new LXC container via a container service | `machine` + `terraform` + `ansible` | Yes | Yes | caddy, homebridge |
| **Earmarked Machine** | Configures a pre-existing machine from the machine pool | None; uses `$machine:` derivation | No | No (hooks only) | iptables |
| **External Service** | Configures external APIs/devices | None | No | No (hooks only) | greenwave, namecheap |

### Representative File Structures

**Full Infrastructure module** (e.g., caddy):
```
caddy/
├── manifest.yml                   # Module manifest
├── terraform/
│   ├── main.tf.tpl               # Terraform templates (.tpl = Conductor resolves variables)
│   ├── variables.tf.tpl
│   └── outputs.tf.tpl
├── ansible/
│   └── roles/
│       └── caddy/
│           ├── tasks/
│           │   └── main.yml
│           ├── templates/
│           │   └── Caddyfile.j2
│           └── handlers/
│               └── main.yml
├── scripts/
│   ├── setup-network.ts          # on_install hook
│   ├── health-check.ts           # health_check hook
│   └── public-web-functions.ts   # Capability function implementations
└── README.md
```

**Earmarked Machine module** (e.g., iptables):
```
iptables/
├── manifest.yml
├── schema/
│   └── user_config.json          # JSON Schema for UI form generation
└── scripts/
    ├── validate-config.ts        # validate_config hook
    ├── health-check.ts           # health_check hook
    └── firewall-functions.ts     # Capability function implementations
```

**External Service module** (e.g., namecheap):
```
namecheap/
├── manifest.yml
├── schema/
│   ├── user_config.json
│   └── secrets.json
└── scripts/
    ├── health-check.ts           # health_check hook (also used for validate_config)
    └── register-host.ts          # Capability function hook
```

### Key Files Explained

**manifest.yml** - The module manifest that declares everything about the module:
- Metadata (name, version, description)
- Capability requirements (what it needs from other modules)
- Capability provisions (what it provides to other modules)
- User configuration schema reference
- Resource requirements (VMs, networks, storage)
- Variable declarations
- Health checks
- Hooks
- Event subscriptions

**schema/user_config.json** - JSON Schema defining the questions to ask the user during installation. The filename `user_config.json` is a Conductor naming convention - all modules use this name.

**schema/capability_dns.json** - This file is NO LONGER USED. See "Capability Schema Design" section below for the new approach.

**schema/secrets.json** - JSON Schema defining what secrets this module needs from user input (database passwords, API keys, etc.)

### Capability Schema Design

**Design Decision**: Conductor defines standard schemas for all common capabilities. Modules must conform to these schemas to ensure interoperability.

#### The Problem
If modules define their own capability schemas, we lose interoperability. When the `web` module declares it needs `$capability:dns_external.server.ip.primary`, it makes an assumption about the structure. If two DNS modules define their capability differently, they cannot be swapped - defeating the purpose of a capability-based system.

#### The Solution: Standard Capability Schemas

Conductor maintains a **registry of standard capability schemas** in the core repository:

```
conductor/
└── schemas/
    └── capabilities/
        ├── dns_external-v1.0.0.json
        ├── dns_internal-v1.0.0.json
        ├── dns_resolver-v1.0.0.json
        ├── idp-v1.0.0.json
        └── capability_functions-v1.0.0.json
```

**DNS Capability Types:**
- `dns_external`: Public-facing DNS (e.g., CloudFlare API, external nameservers)
- `dns_internal`: Internal/private DNS for homelab services
- `dns_resolver`: DNS resolution services (e.g., Technitium can provide both `dns_internal` and `dns_resolver`)

(Additional capability schemas like firewall, web, email, etc. would be added as needed when those modules are developed)

Each schema defines:
1. **Required fields** - Must be provided by any module offering this capability
2. **Optional fields** - May be provided but not required
3. **Data types and formats** - Ensures consistency across implementations
4. **Semantic versioning** - Breaking changes increment major version

#### Example: DNS External Capability Schema (v1.0.0)

This is the minimal schema based on what's actually used in the system (YAGNI principle). Similar schemas exist for `dns_internal` and `dns_resolver`:

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "$id": "https://conductor.dev/schemas/capabilities/dns_external-v1.0.0.json",
  "type": "object",
  "required": ["name", "version", "server"],
  "properties": {
    "name": {
      "type": "string",
      "const": "dns_external"
    },
    "version": {
      "type": "string",
      "pattern": "^1\\.0\\.\\d+$"
    },
    "server": {
      "type": "object",
      "required": ["ip"],
      "properties": {
        "ip": {
          "type": "object",
          "required": ["primary"],
          "properties": {
            "primary": {
              "type": "string",
              "format": "ipv4",
              "description": "Primary DNS server IP - used by other services as their DNS resolver"
            }
          }
        }
      }
    }
  }
}
```

**Note**: This schema only includes what's actually used in the examples (`$capability:dns_external.server.ip.primary`). Additional fields can be added when needed, but we follow YAGNI (You Aren't Gonna Need It).

#### Module Manifest Declaration

Modules declare conformance to a standard schema in their manifest:

```yaml
# dns-external/manifest.yaml
capabilities:
  provides:
    - name: dns
      version: 1.0.0          # References conductor/schemas/capabilities/dns-v1.0.0.json
```

**NOT** this (modules don't define their own schemas):
```yaml
capabilities:
  provides:
    - name: dns
      schema: schema/capability_dns.json  # ❌ Wrong
```

#### Validation Process

During module validation, Conductor:

1. Reads the module's capability declaration (`dns v1.0.0`)
2. Loads the standard schema from `conductor/schemas/capabilities/dns-v1.0.0.json`
3. After module deployment, validates the capability data against the standard schema
4. Rejects modules that don't conform

```typescript
// During capability registration
async registerCapability(moduleId: string, capabilityName: string, data: any): Promise<void> {
  // Load standard schema
  const schemaPath = `schemas/capabilities/${capabilityName}-v${data.version}.json`;
  const standardSchema = await fs.readJson(schemaPath);

  // Validate module's capability data against standard schema
  const ajv = new Ajv();
  const validate = ajv.compile(standardSchema);

  if (!validate(data)) {
    throw new Error(
      `Module ${moduleId} capability ${capabilityName} does not conform to standard schema: ${JSON.stringify(validate.errors)}`
    );
  }

  // Store capability
  await db.insert(capabilities).values({
    module_id: moduleId,
    capability_name: capabilityName,
    capability_data: data,
    registered_at: new Date()
  });
}
```

#### Custom Capabilities

Modules can provide **custom capabilities** for unique functionality not covered by standard schemas:

```yaml
capabilities:
  provides:
    - name: dns              # Standard capability
      version: 1.0.0

    - name: authentik_admin  # Custom capability
      custom: true
      schema: schema/capability_authentik_admin.json  # Module-defined schema
```

Custom capabilities:
- Are not interchangeable with other modules
- Can define their own schemas
- Are useful for module-specific integrations
- Should be avoided when a standard capability exists

### Configuration Validation

Conductor uses two validation libraries for different purposes:

**Ajv (JSON Schema)** - Module Configuration
- **Location**: `schema/user_config.json` and `schema/secrets.json` in module directories
- **Purpose**: Validates user input against module schemas during configuration
- **Why**: Module authors write JSON, not TypeScript. JSON Schema is portable, tool-friendly, and industry standard
- **Usage**: Automatic validation when setting module configuration values

**Zod (TypeScript)** - Application Code
- **Location**: TypeScript source files (`src/config/env.ts`, tRPC endpoints, internal services)
- **Purpose**: Type-safe environment variables, internal API validation, and runtime type checking
- **Why**: Compile-time + runtime type safety, automatic TypeScript type inference, single source of truth for types and validation
- **Usage**: Environment variable validation, tRPC request/response validation, internal data validation

**Example - Ajv for Module Configuration:**
```json
// conductor/modules/dns-external/schema/user_config.json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "properties": {
    "zone_records": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["name", "type", "value"],
        "properties": {
          "name": {"type": "string"},
          "type": {"enum": ["A", "AAAA", "CNAME", "MX", "TXT", "NS", "SRV", "CAA"]},
          "value": {"type": "string"},
          "ttl": {"type": "integer", "default": 300},
          "priority": {"type": "integer"}
        }
      }
    }
  }
}
```

**Example - Zod for Application Code:**
```typescript
// src/config/env.ts
import { z } from 'zod';

const envSchema = z.object({
  CONDUCTOR_DB_PATH: z.string().default('./conductor.db'),
  CONDUCTOR_MASTER_KEY_PATH: z.string().default('./master.key'),
  CONDUCTOR_DATA_DIR: z.string().default('./data'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.string().regex(/^\d+$/).transform(Number).default('3000'),
});

export const env = envSchema.parse(process.env);
export type Env = z.infer<typeof envSchema>;
```

**Benefits of Dual Strategy:**
- Module authors don't need TypeScript knowledge
- Application code has compile-time type safety
- JSON Schema serves as documentation for module configuration
- Zod provides type inference for internal APIs
- Clear separation: external validation (Ajv) vs internal validation (Zod)

### Manifest Schema References

For complex variable types (arrays, objects), the manifest uses schema references to avoid duplication:

**Example - dns-external Module:**
```yaml
# manifest.yml
variables:
  declares:
    - name: vps_ip
      type: string
      required: true
      description: VPS IP address
      schema: vps_ip  # References schema/user_config.json properties.vps_ip

    - name: zone_records
      type: array
      required: true
      description: DNS zone records for primary domain
      schema: zone_records  # References schema/user_config.json properties.zone_records

    - name: primary_domain
      type: string
      required: true
      description: Primary domain name
      schema: primary_domain  # References schema/user_config.json properties.primary_domain
```

**Corresponding JSON Schema:**
```json
// schema/user_config.json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "required": ["vps_ip", "zone_records", "primary_domain"],
  "properties": {
    "vps_ip": {
      "type": "string",
      "format": "ipv4"
    },
    "zone_records": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["name", "type", "value"],
        "properties": {
          "name": {"type": "string"},
          "type": {"enum": ["A", "AAAA", "CNAME", "MX", "TXT", "NS", "SRV", "CAA"]},
          "value": {"type": "string"},
          "ttl": {"type": "integer", "minimum": 60, "default": 300},
          "priority": {"type": "integer"}
        }
      }
    },
    "primary_domain": {
      "type": "string",
      "format": "hostname"
    }
  }
}
```

**Benefits:**
- **Single source of truth**: JSON Schema defines structure, manifest declares what variables exist
- **No duplication**: Manifest doesn't repeat type definitions from schema
- **Clear separation**: Manifest handles metadata (name, description, source), schema handles structure and validation
- **Enables tooling**: Can auto-generate documentation, validate manifest references, provide IDE hints
- **Backwards compatible**: `schema:` key is optional, simple primitives don't need complex schemas

**Validation:**
Future enhancement - lint command to verify manifest `schema:` references point to existing properties:
```bash
conductor module lint conductor/modules/dns-external
✓ manifest.yml valid
✓ All schema references exist
⚠ Warning: zone_records has schema reference but no description
```

## 2. System Architecture Overview

### Management Server Components

The Conductor management server is infrastructure-agnostic and can orchestrate deployments across multiple container services (Proxmox, Digital Ocean, etc.) and bare-metal machines. It consists of:

```
conductor-server/
├── backend/                      # Bun + tRPC backend
│   ├── src/
│   │   ├── server.ts            # tRPC server setup
│   │   ├── db/
│   │   │   ├── schema.ts        # Drizzle ORM schema
│   │   │   └── migrations/
│   │   ├── routes/
│   │   │   ├── module.ts        # Module management endpoints
│   │   │   ├── deployment.ts    # Deployment orchestration
│   │   │   └── capability.ts    # Capability resolution
│   │   ├── services/
│   │   │   ├── ModuleManager.ts
│   │   │   ├── VariableResolver.ts
│   │   │   ├── CrossModuleDataManager.ts
│   │   │   ├── InfrastructureSelector.ts  # NEW: Selects container service vs machine pool
│   │   │   ├── TerraformExecutor.ts
│   │   │   ├── AnsibleExecutor.ts
│   │   │   └── HealthChecker.ts
│   │   └── state/
│   │       └── StateMachine.ts
├── schemas/                      # Standard capability schemas
│   └── capabilities/
│       ├── dns_external-v1.0.0.json
│       ├── dns_internal-v1.0.0.json
│       ├── dns_resolver-v1.0.0.json
│       ├── idp-v1.0.0.json
│       └── capability_functions-v1.0.0.json
├── frontend/                     # React frontend
│   └── src/
│       ├── App.tsx
│       ├── pages/
│       └── components/
└── data/
    ├── conductor.db             # SQLite database
    ├── modules/                 # Imported module files
    │   ├── dns-external/
    │   ├── web/
    │   └── idp/
    ├── generated/               # Generated Terraform/Ansible
    │   ├── terraform/
    │   │   └── dns-external/
    │   └── ansible/
    │       └── dns-external/
    └── secrets/
        └── vault.yaml           # Ansible vault for secrets
```

### Database Schema (Drizzle ORM)

<!-- COMMENT
This has not been reviewed yet.
-->

```typescript
// backend/src/db/schema.ts

import { sqliteTable, text, integer, blob } from 'drizzle-orm/sqlite-core';

// Modules table - one row per imported module
export const modules = sqliteTable('modules', {
  id: text('id').primaryKey(), // e.g., "dns-external"
  name: text('name').notNull(),
  version: text('version').notNull(),
  api_version: text('api_version').notNull(),
  manifest: text('manifest', { mode: 'json' }).notNull(), // Full manifest.yaml
  imported_at: integer('imported_at', { mode: 'timestamp' }).notNull(),
  state: text('state').notNull(), // 'imported', 'validated', 'install_requested', 'configured', 'generating', 'deploying', 'installed'
});

// Module installations - tracks the deployment lifecycle
export const module_installations = sqliteTable('module_installations', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  module_id: text('module_id').notNull().references(() => modules.id),
  instance_name: text('instance_name'), // For multi-instance modules (future)
  state: text('state').notNull(), // Detailed state machine state
  user_config: text('user_config', { mode: 'json' }), // Answers from user interview
  resolved_variables: text('resolved_variables', { mode: 'json' }), // All resolved vars
  created_at: integer('created_at', { mode: 'timestamp' }).notNull(),
  updated_at: integer('updated_at', { mode: 'timestamp' }).notNull(),
});

// Capability registrations - what each module provides
export const capabilities = sqliteTable('capabilities', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  module_id: text('module_id').notNull().references(() => modules.id),
  capability_name: text('capability_name').notNull(), // e.g., "dns"
  capability_data: text('capability_data', { mode: 'json' }).notNull(), // The actual capability data
  registered_at: integer('registered_at', { mode: 'timestamp' }).notNull(),
});

// Secrets - encrypted storage for sensitive data
export const secrets = sqliteTable('secrets', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  module_id: text('module_id').notNull().references(() => modules.id),
  key: text('key').notNull(), // e.g., "db_password", "oidc_client_secret"
  value: blob('value').notNull(), // Encrypted value
  created_at: integer('created_at', { mode: 'timestamp' }).notNull(),
  updated_at: integer('updated_at', { mode: 'timestamp' }).notNull(),
});

// Module configuration data - non-sensitive data from function calls
export const module_config_data = sqliteTable('module_config_data', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  module_id: text('module_id').notNull().references(() => modules.id),
  key: text('key').notNull(), // e.g., "oidc_client_id", "application_id"
  value: text('value').notNull(), // Plaintext value
  created_at: integer('created_at', { mode: 'timestamp' }).notNull(),
  updated_at: integer('updated_at', { mode: 'timestamp' }).notNull(),
});

// Module function calls - track cross-module function calls for cleanup
export const module_function_calls = sqliteTable('module_function_calls', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  source_module_id: text('source_module_id').notNull().references(() => modules.id),
  target_module_id: text('target_module_id').notNull().references(() => modules.id),
  function_name: text('function_name').notNull(), // e.g., "create_oidc_client"
  parameters: text('parameters', { mode: 'json' }).notNull(), // Input parameters
  result: text('result', { mode: 'json' }), // Returned data
  created_at: integer('created_at', { mode: 'timestamp' }).notNull(),
});

// Deployment history - audit trail of all deployments
export const deployments = sqliteTable('deployments', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  installation_id: integer('installation_id').notNull().references(() => module_installations.id),
  phase: text('phase').notNull(), // 'terraform', 'ansible', 'health_check', 'post_install'
  status: text('status').notNull(), // 'pending', 'running', 'success', 'failed'
  log_output: text('log_output'), // Terraform/Ansible output
  started_at: integer('started_at', { mode: 'timestamp' }),
  completed_at: integer('completed_at', { mode: 'timestamp' }),
});

// Health checks - current status of all module health checks
export const health_checks = sqliteTable('health_checks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  module_id: text('module_id').notNull().references(() => modules.id),
  check_name: text('check_name').notNull(),
  check_type: text('check_type').notNull(), // 'tcp', 'command', 'log'
  status: text('status').notNull(), // 'passing', 'failing', 'unknown'
  last_check: integer('last_check', { mode: 'timestamp' }),
  last_message: text('last_message'),
});

// Event subscriptions - which modules listen to which events
export const event_subscriptions = sqliteTable('event_subscriptions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  subscriber_module_id: text('subscriber_module_id').notNull().references(() => modules.id),
  event_name: text('event_name').notNull(), // e.g., "module.installed"
  filter: text('filter', { mode: 'json' }), // Optional filter criteria
});

// Variables - resolved variable values for each module
export const variables = sqliteTable('variables', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  module_id: text('module_id').notNull().references(() => modules.id),
  variable_name: text('variable_name').notNull(), // Full var: "$capability:dns_external.server.ip.primary"
  resolved_value: text('resolved_value').notNull(),
  resolution_time: integer('resolution_time', { mode: 'timestamp' }).notNull(),
});

// Container services - infrastructure providers (Proxmox, Digital Ocean, etc.)
export const container_services = sqliteTable('container_services', {
  id: text('id').primaryKey(), // UUID
  name: text('name').notNull(), // Human-readable name (e.g., "Proxmox Home Lab")
  provider_name: text('provider_name').notNull(), // 'proxmox', 'digitalocean', 'aws', 'gcp', 'azure'
  zones: text('zones', { mode: 'json' }).notNull(), // NetworkZone[] - which zones this service can provision to
  api_credentials_encrypted: text('api_credentials_encrypted').notNull(), // Encrypted JSON blob
  provider_config: text('provider_config', { mode: 'json' }).notNull(), // Provider-specific settings
  created_at: integer('created_at', { mode: 'timestamp' }).notNull(),
  updated_at: integer('updated_at', { mode: 'timestamp' }).notNull(),
});

// Machines - pre-existing hardware added to the pool
export const machines = sqliteTable('machines', {
  id: text('id').primaryKey(), // UUID
  hostname: text('hostname').notNull(), // Machine hostname
  zone: text('zone').notNull(), // NetworkZone
  ip_address: text('ip_address').notNull(), // Static IP
  ssh_user: text('ssh_user').notNull(), // SSH username (default: 'root')
  ssh_key_encrypted: text('ssh_key_encrypted').notNull(), // Encrypted SSH private key
  hardware: text('hardware', { mode: 'json' }).notNull(), // { cpu_cores, memory_mb, disk_gb }
  assigned_module_ids: text('assigned_module_ids', { mode: 'json' }).notNull(), // Array of module IDs
  created_at: integer('created_at', { mode: 'timestamp' }).notNull(),
  updated_at: integer('updated_at', { mode: 'timestamp' }).notNull(),
});

// Module infrastructure - tracks which infrastructure is used for each module
export const module_infrastructure = sqliteTable('module_infrastructure', {
  id: text('id').primaryKey(), // UUID
  module_id: text('module_id').notNull().references(() => modules.id),
  infrastructure_type: text('infrastructure_type').notNull(), // 'machine' | 'container_service'
  machine_id: text('machine_id').references(() => machines.id), // Foreign key (nullable)
  service_id: text('service_id').references(() => container_services.id), // Foreign key (nullable)
  container_metadata: text('container_metadata', { mode: 'json' }), // VMID, droplet ID, etc.
  created_at: integer('created_at', { mode: 'timestamp' }).notNull(),
});
```

## 2.5. Module Packaging and Distribution

Conductor supports two methods for importing modules:

1. **Directory Import**: Import directly from a local directory (development/testing)
2. **Package Import**: Import from a signed `.netapp` package (distribution/production)

### 2.5.1. Package Format: `.netapp`

The `.netapp` (Network Application Package) format is a gzipped tarball containing:

```
dns-external.netapp (tarball)
├── manifest.yml            # Module metadata
├── checksums.json          # xxHash64 checksums for all files
├── signature.sig           # HMAC-SHA256 signature of checksums.json
├── terraform/              # All module source files
│   ├── main.tf
│   ├── variables.tf
│   └── outputs.tf
├── ansible/
│   ├── playbook.yml
│   └── roles/
└── schema/
    ├── user_config.json
    └── secrets.json
```

**checksums.json format:**

```json
{
  "version": "1.0",
  "generated": "2026-03-06T10:30:00Z",
  "files": {
    "manifest.yml": "a1b2c3d4e5f6...",
    "terraform/main.tf": "1234567890ab...",
    "ansible/playbook.yml": "9876543210fe...",
    ...
  }
}
```

**signature.sig format:**

```
HMAC-SHA256(checksums.json, master_key)
```

The signature is computed over the entire `checksums.json` file using the Conductor master key. This provides both authenticity (only someone with the master key can create valid signatures) and integrity (any tampering with checksums.json will be detected).

### 2.5.2. Building Packages

**Command:**

```bash
conductor module build <source-directory> [--output <path>]
```

**Algorithm:**

1. Validate module directory structure (must contain `manifest.yml`)
2. Read manifest to extract module ID
3. Scan directory recursively, excluding:
   - `.git/`
   - `node_modules/`
   - `.DS_Store`
   - Existing `*.netapp`, `checksums.json`, `signature.sig`
4. Compute xxHash64 for each file (fast, collision-resistant)
5. Generate `checksums.json` with all file hashes
6. Sign `checksums.json` with HMAC-SHA256 using master key
7. Create gzipped tarball containing:
   - All module files
   - `checksums.json`
   - `signature.sig`
8. Clean up temporary `checksums.json` and `signature.sig` from source directory

**Output:** `<module-id>.netapp` (e.g., `dns-external.netapp`)

### 2.5.3. Importing Packages

**Command:**

```bash
# Import from directory (no integrity tracking)
conductor module import ./modules/dns-external

# Import from package (with integrity tracking)
conductor module import dns-external.netapp
```

**Package Import Algorithm:**

1. Extract `.netapp` tarball to temporary directory
2. Read `signature.sig` and `checksums.json`
3. **Fail-fast signature verification:**
   - Recompute HMAC-SHA256 of `checksums.json` using master key
   - Compare with signature in `signature.sig`
   - **If mismatch: reject immediately** (tampered package)
4. Parse `checksums.json` (only after signature verified)
5. Validate all expected files exist and have correct checksums
6. Check for extra files not listed in `checksums.json`
7. Validate `manifest.yml` structure
8. Check if module already exists (reject duplicates)
9. Copy files to module storage (excluding `checksums.json` and `signature.sig`)
10. Insert module record into database (`modules` table)
11. Insert integrity record into database (`module_integrity` table)
12. Clean up temporary extraction directory

**Security properties:**
- Signature verification happens before any trust decisions
- Checksums are only trusted after signature is verified
- Any tampering (modified files, missing files, extra files) is detected
- Original package metadata is preserved for runtime auditing

### 2.5.4. Runtime Integrity Auditing

**Command:**

```bash
conductor module audit <module-id>
```

**Algorithm:**

1. Retrieve module record from `modules` table
2. Retrieve integrity record from `module_integrity` table
   - **If no integrity record:** Module was directory-imported (no verification possible)
   - **If integrity record exists:** Proceed with audit
3. Scan module directory for all files
4. For each expected file (from stored checksums):
   - Verify file exists (flag as **MISSING** if not)
   - Recompute xxHash64 checksum
   - Compare with stored checksum (flag as **MODIFIED** if mismatch)
5. For each actual file in directory:
   - Check if file is in expected checksums (flag as **EXTRA** if not)
6. Report violations with clear categorization:
   - `⚠ [MISSING]` - File expected but not found
   - `✗ [MODIFIED]` - File checksum mismatch
   - `! [EXTRA]` - File not in original package

**Use cases:**
- **Pre-deployment verification**: Audit before running Terraform/Ansible
- **Post-update verification**: Audit after system updates
- **Security incident response**: Detect unauthorized modifications
- **Debugging**: Identify unexpected file changes

**Example output:**

```
✓ Module 'dns-external' passed integrity check
  No violations found.
```

```
✗ Module 'dns-external' failed integrity check
  Found 3 violation(s):

  ✗ [MODIFIED] Checksum mismatch: terraform/main.tf
  ⚠ [MISSING] Missing file: ansible/playbook.yml
  ! [EXTRA] Unexpected file: backdoor.sh
```

### 2.5.5. Database Schema Extensions

The packaging system adds a new table:

```typescript
export const moduleIntegrity = sqliteTable('module_integrity', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  moduleId: text('module_id').notNull().unique()
    .references(() => modules.id, { onDelete: 'cascade' }),
  checksums: text('checksums', { mode: 'json' })
    .$type<Record<string, string>>().notNull(),
  signature: text('signature').notNull(),
  importedAt: integer('imported_at', { mode: 'timestamp' })
    .notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull().default(sql`(unixepoch())`),
});
```

**Relationship:** One-to-one with `modules` table. Only populated for package-imported modules.

### 2.5.6. Design Decisions

**Why xxHash64 instead of SHA256?**
- ~10x faster than MD5/SHA256
- Collision-resistant for file integrity (not cryptographic use)
- Checksums are protected by HMAC signature anyway

**Why HMAC-SHA256 instead of GPG?**
- Simpler: No key distribution, no expiration, no web-of-trust
- Adequate for Phase 0: Single-user system, no external distribution
- Future: Can add GPG signatures later for public module registry

**Why fail-fast signature verification?**
- Security: Don't parse untrusted data before verifying authenticity
- Performance: Avoid wasted checksum computation on tampered packages
- UX: Immediate clear error message on signature failure

**Why exclude checksums.json and signature.sig from module storage?**
- They're metadata about the package, not part of the module itself
- Stored in database (`module_integrity` table) instead
- Prevents confusion and ensures database is source of truth

**Why allow directory imports?**
- Development workflow: Faster iteration without building packages
- Testing: Easier to test local changes
- Trade-off: No integrity tracking for directory-imported modules

## 2.6. Infrastructure Selection

Conductor is infrastructure-agnostic and supports deploying modules across multiple types of infrastructure:
1. **Container services** (Proxmox, Digital Ocean, AWS, GCP, Azure) - provision new containers/VMs on demand
2. **Machine pool** - pre-existing hardware (Raspberry Pi, VPS, bare metal) added by users

When a module is generated, Conductor automatically selects the appropriate infrastructure based on availability and zone requirements.

### 2.6.1. Infrastructure Types

**Container Service**
- Definition: A system that provisions new containers/VMs on demand via API
- Examples: Proxmox (LXC), Digital Ocean (Droplets), AWS (EC2)
- Characteristics:
  - Requires API credentials
  - Creates infrastructure via Terraform
  - Configures via Ansible after provisioning
  - Multiple modules can be deployed (no capacity limits)

**Machine Pool**
- Definition: Pre-existing machines (physical or virtual) added to Conductor
- Examples: Raspberry Pi, manually-created VPS, bare metal servers
- Characteristics:
  - Requires SSH credentials
  - No Terraform step (machine already exists)
  - Configures via Ansible only
  - Capacity-limited (CPU, memory, disk)

### 2.6.2. Selection Algorithm

When `conductor module generate <module-id>` executes, the **InfrastructureSelector** service chooses infrastructure using this algorithm:

```typescript
function selectInfrastructure(module: Module): Infrastructure {
  const zone = module.manifest.resources.machine.zone;
  const requirements = module.manifest.resources.machine;

  // Priority 1: Container services (preferred - easier to provision and maintain)
  const availableServices = getContainerServices({ zones: [zone] });

  if (availableServices.length > 0) {
    return {
      type: 'container_service',
      service_id: availableServices[0].id,
    };
  }

  // Priority 2: Machine pool (fallback)
  const availableMachines = getMachines({
    zone,
    withCapacity: requirements
  });

  if (availableMachines.length > 0) {
    return {
      type: 'machine',
      machine_id: availableMachines[0].id,
    };
  }

  // Priority 3: No infrastructure available
  throw new InfrastructureError(
    `No infrastructure available for zone '${zone}'. ` +
    `Configure a container service with 'conductor service add' or ` +
    `add a machine with 'conductor machine add'.`
  );
}
```

**Selection priority:**
1. **Container services** - Always preferred (easier provisioning, no capacity limits, typically more cost-effective)
2. **Machine pool** - Fallback when no container service available
3. **Fail explicitly** - Clear error with guidance if no infrastructure exists

**Future enhancements:**
- Load balancing across multiple services
- Cost optimization (prefer cheaper infrastructure)
- User preferences per zone or module
- Advanced network policies

### 2.6.3. Zone-Based Matching

Infrastructure must match the module's required zone:

**Zone enforcement:**
- Module manifest declares: `resources.machine.zone: dmz`
- Infrastructure selector filters: `zones: ['dmz']` for container services
- Machine pool filters: `zone: 'dmz'` for machines

**Well-known capability enforcement:**
- Modules providing `dns_external` capability → MUST use `external` zone
- Modules providing `public_web` capability → MUST use `dmz` zone
- Modules without capabilities → Can use any zone (no enforcement)

### 2.6.4. Capacity Tracking (Machine Pool Only)

For machine pool, the selector checks available capacity:

```typescript
function hasCapacity(machine: Machine, requirements: ResourceRequirements): boolean {
  // Calculate already-allocated resources
  const allocated = getModuleResourcesOnMachine(machine.id);

  const remaining = {
    cpu: machine.hardware.cpu_cores - allocated.cpu,
    memory: machine.hardware.memory_mb - allocated.memory,
    disk: machine.hardware.disk_gb - allocated.disk,
  };

  return (
    remaining.cpu >= requirements.cpu &&
    remaining.memory >= requirements.memory &&
    remaining.disk >= requirements.disk
  );
}
```

**Note:** Container services have no capacity limits (they provision new containers on demand).

### 2.6.5. Infrastructure Management Commands

Users manage infrastructure via CLI:

**Container services:**
```bash
conductor service add proxmox          # Add Proxmox container service
conductor service add digital-ocean    # Add Digital Ocean service
conductor service list                 # List all services
conductor service remove <service-id>  # Remove service (with safety checks)
```

**Machine pool:**
```bash
conductor machine add                  # Add machine (interactive SSH detection)
conductor machine list                 # List all machines
conductor machine status <hostname>    # Check machine health
conductor machine remove <hostname>    # Remove machine (with safety checks)
```

### 2.6.6. Infrastructure Assignment Tracking

When a module is generated, Conductor records the infrastructure assignment in the `module_infrastructure` table:

```typescript
// For container service
{
  module_id: 'dns-external',
  infrastructure_type: 'container_service',
  service_id: '550e8400-e29b-41d4-a716-446655440000',
  container_metadata: { vmid: 100, ip: '10.0.10.100' }
}

// For machine pool
{
  module_id: 'homebridge',
  infrastructure_type: 'machine',
  machine_id: '770e8400-e29b-41d4-a716-446655440002',
  container_metadata: null
}
```

This tracking enables:
- Preventing deletion of in-use infrastructure
- Showing which modules use which infrastructure
- Supporting multi-module per machine scenarios
- Enabling module migration between infrastructure

## 3. Module Installation State Machine

Each module installation goes through a well-defined state machine:

```
IMPORTED → VALIDATED → INSTALL_REQUESTED → CONFIGURED → GENERATING → DEPLOYING → INSTALLED
```

States:
- **IMPORTED**: Module files copied to conductor, basic file structure verified
- **VALIDATED**: Manifest parsed, schemas validated, no syntax errors
- **INSTALL_REQUESTED**: User has requested installation, system verifies all prerequisites/dependencies are met
- **CONFIGURED**: User interview complete, all required data collected
- **GENERATING**: Terraform/Ansible configs generated with resolved variables
- **DEPLOYING**: Terraform and Ansible running
- **INSTALLED**: Services running, all health checks passing (green)

Error handling: Any state can transition to an error condition (not shown in diagram). Error handling and recovery will be covered in a separate design document.

## 4. The dns-external Module Installation Story

Now let's walk through the complete lifecycle of installing the `dns-external` module. This narrative follows the actual code paths through the Conductor system.

### Step 1: Importing the Module

**User Action**: User navigates to the Conductor web UI and clicks "Import Module". They either:
- Upload a `.tar.gz` file containing the module
- Provide a Git repository URL
- Select from a curated module catalog (future)

For this example, the user uploads `dns-external.tar.gz`.

**System Actions**:

> **Note**: TypeScript code examples in this document are illustrative and have not been reviewed for production use. They demonstrate the architecture and flow.

> **Progress Updates**: The system uses WebSockets (via tRPC subscriptions) to push real-time progress updates to the frontend as the module moves through states. The frontend subscribes to module state changes and displays progress accordingly.

1. **Frontend** (`frontend/src/pages/ModuleImport.tsx`): Upload form submits file via tRPC
   ```typescript
   const importMutation = trpc.module.import.useMutation();

   // Subscribe to progress updates
   trpc.module.watchProgress.useSubscription(
     { module_id: moduleId },
     { onData: (progress) => setProgressState(progress) }
   );

   await importMutation.mutateAsync({ file: uploadedFile });
   ```

2. **Backend** (`backend/src/routes/module.ts`): `module.import` tRPC endpoint receives request
   ```typescript
   import: protectedProcedure
     .input(z.object({ file: z.instanceof(Buffer) }))
     .mutation(async ({ input }) => {
       const result = await moduleManager.importModule(input.file);

       // Automatically trigger validation in background
       // (validation runs asynchronously and updates state via WebSocket)
       this.triggerValidation(result.module_id);

       return result;
     })
   ```

3. **ModuleManager** (`backend/src/services/ModuleManager.ts`): `importModule()` method
   ```typescript
   async importModule(tarball: Buffer): Promise<ModuleImportResult> {
     // Extract tarball to temp directory
     const tempDir = await this.extractTarball(tarball);

     // Verify basic structure (manifest.yaml exists)
     const manifestPath = path.join(tempDir, 'manifest.yaml');
     if (!fs.existsSync(manifestPath)) {
       throw new Error('Invalid module: manifest.yaml not found');
     }

     // Read and parse manifest
     const manifestYaml = await fs.readFile(manifestPath, 'utf-8');
     const manifest = yaml.parse(manifestYaml);

     // SECURITY: Validate module ID to prevent path traversal attacks
     // Module ID must be alphanumeric with hyphens/underscores only
     const moduleId = manifest.metadata.name;

     if (!/^[a-z0-9][a-z0-9_-]*$/.test(moduleId)) {
       throw new Error(
         `Invalid module ID: ${moduleId}. Must contain only lowercase letters, numbers, hyphens, and underscores.`
       );
     }

     if (moduleId.includes('..') || moduleId.startsWith('/') || moduleId.startsWith('.')) {
       throw new Error(`Invalid module ID: ${moduleId}. Path traversal attempt detected.`);
     }

     // Copy module to permanent location (safe now after validation)
     const moduleDir = path.join(DATA_DIR, 'modules', moduleId);
     await fs.copy(tempDir, moduleDir);

     // Insert into database
     await db.insert(modules).values({
       id: moduleId,
       name: manifest.metadata.name,
       version: manifest.metadata.version,
       api_version: manifest.api_version,
       manifest: manifest,
       imported_at: new Date(),
       state: 'imported',
     });

     // Create initial installation record
     await db.insert(module_installations).values({
       module_id: moduleId,
       state: 'imported',
       created_at: new Date(),
       updated_at: new Date(),
     });

     // Emit progress event
     this.emitProgress(moduleId, 'imported', 'Module files imported successfully');

     return { success: true, module_id: moduleId };
   }
   ```

**Files Created**:
- `/data/modules/dns-external/` - Complete module directory
- Database: Row in `modules` table
- Database: Row in `module_installations` table

**State**: Module is now in `IMPORTED` state

### Step 2: Validating the Module

**User Action**: After import, the system automatically begins validation. User sees "Validating..." in the UI with real-time updates via WebSocket.

**System Actions**:

1. **ModuleManager** is triggered to validate (called by background job after import):
   ```typescript
   async validateModule(moduleId: string): Promise<ValidationResult> {
     const module = await db.query.modules.findFirst({
       where: eq(modules.id, moduleId)
     });

     const manifest = module.manifest;
     const moduleDir = path.join(DATA_DIR, 'modules', moduleId);

     // Step 1: Validate manifest against Conductor API version
     if (!this.isCompatibleApiVersion(manifest.api_version)) {
       return { valid: false, error: 'Incompatible API version' };
     }

     // Step 2: Validate module's own JSON schemas (if present)
     // Note: user_config and secrets are optional - only validated if the schemas exist
     // If manifest declares that it needs user config or secrets but schema is missing,
     // that will be caught during the configuration phase
     const optionalSchemas = ['user_config', 'secrets'];

     for (const schemaName of optionalSchemas) {
       const schemaPath = path.join(moduleDir, 'schema', `${schemaName}.json`);

       // Schema is optional - only validate if it exists
       if (fs.existsSync(schemaPath)) {
         const schema = await fs.readJson(schemaPath);
         const ajv = new Ajv();
         try {
           ajv.compile(schema);
         } catch (err) {
           return { valid: false, error: `Invalid JSON Schema in ${schemaName}.json: ${err.message}` };
         }
       }
     }

     // Step 2a: Validate capability declarations reference standard schemas
     if (manifest.capabilities?.provides) {
       for (const cap of manifest.capabilities.provides) {
         // Custom capabilities can define their own schemas
         if (cap.custom) {
           const customSchemaPath = path.join(moduleDir, cap.schema);
           if (!fs.existsSync(customSchemaPath)) {
             return { valid: false, error: `Missing custom capability schema: ${cap.schema}` };
           }
           continue;
         }

         // Standard capabilities must reference valid Conductor schemas
         const standardSchemaPath = path.join(
           CONDUCTOR_ROOT,
           'schemas',
           'capabilities',
           `${cap.name}-v${cap.version}.json`
         );

         if (!fs.existsSync(standardSchemaPath)) {
           return {
             valid: false,
             error: `Capability ${cap.name} v${cap.version} is not a valid Conductor standard capability. Available: dns_external, dns_internal, dns_resolver, idp, capability_functions`
           };
         }
       }
     }

     // Step 3: Validate Terraform files
     const tfDir = path.join(moduleDir, 'terraform');
     if (!fs.existsSync(path.join(tfDir, 'main.tf'))) {
       return { valid: false, error: 'Missing terraform/main.tf' };
     }

     // Run terraform validate
     const tfValidate = await this.terraformExecutor.validate(tfDir);
     if (!tfValidate.success) {
       return { valid: false, error: `Terraform validation failed: ${tfValidate.error}` };
     }

     // Step 4: Validate Ansible playbook
     const ansiblePlaybook = path.join(moduleDir, 'ansible', 'playbook.yaml');
     if (!fs.existsSync(ansiblePlaybook)) {
       return { valid: false, error: 'Missing ansible/playbook.yaml' };
     }

     // Run ansible-playbook --syntax-check
     const ansibleValidate = await this.ansibleExecutor.syntaxCheck(ansiblePlaybook);
     if (!ansibleValidate.success) {
       return { valid: false, error: `Ansible validation failed: ${ansibleValidate.error}` };
     }

     // Step 5: Validate build script if present
     if (manifest.build) {
       const buildScript = path.join(moduleDir, 'build', manifest.build.script);
       if (!fs.existsSync(buildScript)) {
         return { valid: false, error: `Missing build script: ${manifest.build.script}` };
       }
     }

     // Step 6: Validate UI if present (optional - UI is not required for module functionality)
     // UI validation is lenient - modules can work without a UI
     if (manifest.ui) {
       const uiPackageJson = path.join(moduleDir, 'ui', 'package.json');
       if (!fs.existsSync(uiPackageJson)) {
         // Just log a warning - UI is optional, module can still function
         console.warn(`Module ${moduleId} declares UI but missing ui/package.json - UI will not be available`);
       }
     }

     // All validation passed
     await db.update(module_installations)
       .set({ state: 'validated', updated_at: new Date() })
       .where(eq(module_installations.module_id, moduleId));

     return { valid: true };
   }
   ```

**State**: Module is now in `VALIDATED` state

The UI displays the validated module with an "Install" button. At this point, the module is imported and validated but not yet installed.

### Step 3: User Initiates Installation

**User Action**: User sees the validated module in the UI and clicks the "Install" button.

**System Actions**:

1. **Frontend** (`frontend/src/pages/ModuleList.tsx`) calls the installation endpoint:
   ```typescript
   const installMutation = trpc.module.install.useMutation();

   // User clicks Install button
   await installMutation.mutateAsync({ module_id: 'dns-external' });
   ```

2. **Backend** (`backend/src/routes/module.ts`) receives the install request:
   ```typescript
   install: protectedProcedure
     .input(z.object({ module_id: z.string() }))
     .mutation(async ({ input }) => {
       // Update state to install_requested
       await db.update(module_installations)
         .set({ state: 'install_requested', updated_at: new Date() })
         .where(eq(module_installations.module_id, input.module_id));

       // Step 3a: Check prerequisites FIRST
       const prereqCheck = await moduleManager.checkPrerequisites(input.module_id);

       if (!prereqCheck.ready) {
         // Prerequisites not met - update state and return error
         await db.update(module_installations)
           .set({ state: 'waiting_for_prerequisites', updated_at: new Date() })
           .where(eq(module_installations.module_id, input.module_id));

         throw new TRPCError({
           code: 'PRECONDITION_FAILED',
           message: 'Prerequisites not met',
           cause: prereqCheck.missing
         });
       }

       // Prerequisites met - proceed to configuration
       return await moduleManager.beginConfiguration(input.module_id);
     })
   ```

**State**: Module transitions to `INSTALL_REQUESTED` state

### Step 3a: Checking Prerequisites

Before proceeding with installation, the system verifies all prerequisites are met. This happens automatically as part of the install mutation (see Step 3 above).

**System Actions**:

**ModuleManager.checkPrerequisites()** is called by the install mutation:

```typescript
async checkPrerequisites(moduleId: string): Promise<PrerequisiteCheck> {
  const module = await db.query.modules.findFirst({
    where: eq(modules.id, moduleId)
  });

  const manifest = module.manifest;
  const missingCapabilities = [];

  // Check required capabilities
  if (manifest.capabilities?.requires) {
    for (const requiredCap of manifest.capabilities.requires) {
      const capName = requiredCap.name;

      // Query capabilities table for this capability
      const existingCap = await db.query.capabilities.findFirst({
        where: eq(capabilities.capability_name, capName)
      });

      if (!existingCap) {
        missingCapabilities.push({
          capability: capName,
          reason: 'No module provides this capability',
          suggestedModules: this.findModulesByCapability(capName)
        });
      } else {
        // Check version compatibility
        if (requiredCap.version) {
          const providedVersion = existingCap.capability_data.version;
          if (!this.isVersionCompatible(providedVersion, requiredCap.version)) {
            missingCapabilities.push({
              capability: capName,
              reason: `Version mismatch: requires ${requiredCap.version}, have ${providedVersion}`
            });
          }
        }
      }
    }
  }

  if (missingCapabilities.length > 0) {
    return {
      ready: false,
      missing: missingCapabilities
    };
  }

  return { ready: true };
}
```

**Result for dns-external**: This check passes immediately because `dns-external` has no capability requirements (it's a foundational module - it provides the `dns_external` capability but doesn't require any).

**Note**: Later, when we install the `web` module, it will require the `dns_external` capability, and this check will verify that `dns-external` is already installed and providing it. If not, the installation will fail with state `WAITING_FOR_PREREQUISITES`.

**State**: If prerequisites are met, remains in `INSTALL_REQUESTED` and proceeds to Step 4. If not met, transitions to `WAITING_FOR_PREREQUISITES` and installation halts.

### Step 4: User Interview

This is where the system collects all required information from the user.

**System Actions**:

1. **ModuleManager** reads `schema/user_config.json` to build the interview:
   ```typescript
   async getConfigurationQuestions(moduleId: string): Promise<FormSchema> {
     const moduleDir = path.join(DATA_DIR, 'modules', moduleId);
     const schemaPath = path.join(moduleDir, 'schema', 'user_config.json');
     const schema = await fs.readJson(schemaPath);

     return schema;
   }
   ```

2. **Frontend** (`frontend/src/pages/ModuleConfiguration.tsx`) renders a dynamic form based on the JSON Schema:

For `dns-external`, the `schema/user_config.json` looks like:
```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "required": ["primary_domain", "vps_endpoint", "tunnel_type"],
  "properties": {
    "primary_domain": {
      "type": "string",
      "title": "Primary Domain",
      "description": "Your primary domain name (e.g., example.com)",
      "pattern": "^[a-z0-9]+([-\\.][a-z0-9]+)*\\.[a-z]{2,}$"
    },
    "vps_endpoint": {
      "type": "object",
      "title": "VPS Endpoint Configuration",
      "required": ["hostname", "port"],
      "properties": {
        "hostname": {
          "type": "string",
          "title": "VPS Hostname",
          "description": "Hostname or IP of your VPS server"
        },
        "port": {
          "type": "integer",
          "title": "SSH Port",
          "default": 22,
          "minimum": 1,
          "maximum": 65535
        },
        "tunnel_port": {
          "type": "integer",
          "title": "Tunnel Port",
          "description": "Port for DNS tunnel (default 53)",
          "default": 53
        }
      }
    },
    "tunnel_type": {
      "type": "string",
      "title": "Tunnel Type",
      "enum": ["wireguard", "ssh"],
      "default": "wireguard"
    },
    "secondary_dns": {
      "type": "boolean",
      "title": "Enable Secondary DNS Server",
      "description": "Deploy a second DNS server for redundancy",
      "default": false
    }
  }
}
```

The frontend renders this as a multi-step form. User fills it out:
- Primary Domain: `example.net`
- VPS Hostname: `vps.example.com`
- VPS Port: `22`
- Tunnel Port: `53`
- Tunnel Type: `wireguard`
- Secondary DNS: `false`

3. **User clicks "Submit"**, frontend validates against schema and sends to backend:
   ```typescript
   const configureMutation = trpc.module.configure.useMutation();
   await configureMutation.mutateAsync({
     module_id: 'dns-external',
     config: userAnswers
   });
   ```

4. **Backend** stores the configuration:
   ```typescript
   configure: protectedProcedure
     .input(z.object({
       module_id: z.string(),
       config: z.record(z.any())
     }))
     .mutation(async ({ input }) => {
       // Validate config against schema
       const schema = await moduleManager.getConfigurationSchema(input.module_id);
       const ajv = new Ajv();
       const validate = ajv.compile(schema);

       if (!validate(input.config)) {
         throw new TRPCError({
           code: 'BAD_REQUEST',
           message: 'Invalid configuration',
           cause: validate.errors
         });
       }

       // Store in database
       await db.update(module_installations)
         .set({
           user_config: input.config,
           state: 'configured',
           updated_at: new Date()
         })
         .where(eq(module_installations.module_id, input.module_id));

       return { success: true };
     })
   ```

**Data Storage**: User configuration is stored in `module_installations.user_config` as JSON

**State**: Module is now in `CONFIGURED` state

### Step 5: Additional Information (Variables and Secrets)

Now that we have user configuration, we need to gather additional information that the module needs but didn't ask the user for directly.

**System Actions**:

1. **VariableResolver** (`backend/src/services/VariableResolver.ts`) analyzes what variables the module declares and needs:

Looking at the `dns-external` manifest:
```yaml
variables:
  declares:
    - name: dns_server_ip
      source: terraform_output
      output_name: dns_server_ip
      description: "IP address of primary DNS server"

    - name: dns_tunnel_endpoint
      source: user_config
      path: vps_endpoint.hostname
      description: "VPS endpoint for tunnel"

  requires:
    # dns-external has no requirements - it's foundational
```

**Complete list of variable sources:**
- `terraform_output` - Value comes from Terraform output after infrastructure is created
- `user_config` - Value comes from user configuration interview
- `computed` - Value is computed from other variables (e.g., `"https://$self:web_server_ip/admin"`)
- `capability` - Value comes from another module's capability data
- `system` - Value comes from Conductor system configuration (not declared by modules, always available)

The VariableResolver identifies:
- `dns_server_ip`: Will be populated by Terraform output (not available yet)
- `dns_tunnel_endpoint`: Can be resolved immediately from user_config

2. **System-provided variables**: Some variables are provided by Conductor itself:
   ```typescript
   async resolveSystemVariables(moduleId: string): Promise<Record<string, any>> {
     return {
       '$system.management_server.ip': '192.168.0.10',
       '$system.networks.home.subnet': '192.168.0.0/24',
       '$system.networks.dmz.subnet': '10.0.10.0/24',
       '$system.networks.app.subnet': '10.0.20.0/24',
       '$system.networks.secure.subnet': '10.0.30.0/24',
       '$system.proxmox.api_endpoint': 'https://proxmox.home.lab:8006',
     };
   }
   ```

3. **Self-reference variables**: Modules can reference their own resources:
   ```typescript
   // Self-reference variables (populated after Terraform runs)
   '$self:server.ip.primary': undefined, // From terraform output: dns_server_ip
   '$self:server.hostname': 'dns-external', // Static value
   '$self:config.primary_domain': 'example.net', // From user interview
   ```

### Step 6: Secret vs Non-Secret Data

The module's `schema/secrets.json` declares what secrets it needs:

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "properties": {
    "vps_ssh_key": {
      "type": "string",
      "format": "ssh-private-key",
      "description": "SSH private key for VPS access",
      "source": "user_provided"
    },
    "wireguard_private_key": {
      "type": "string",
      "format": "wireguard-key",
      "description": "WireGuard private key for tunnel",
      "source": "generated"
    },
    "dns_tsig_key": {
      "type": "string",
      "format": "base64",
      "description": "TSIG key for DNS updates",
      "source": "generated"
    }
  },
  "required": ["vps_ssh_key", "wireguard_private_key", "dns_tsig_key"]
}
```

**System Actions**:

1. **CrossModuleDataManager** (`backend/src/services/CrossModuleDataManager.ts`) processes function call requirements:
   ```typescript
   async processSecrets(moduleId: string): Promise<SecretStatus> {
     const module = await db.query.modules.findFirst({
       where: eq(modules.id, moduleId)
     });

     const moduleDir = path.join(DATA_DIR, 'modules', moduleId);
     const secretSchema = await fs.readJson(path.join(moduleDir, 'schema', 'secrets.json'));

     const secretsNeeded = [];
     const secretsGenerated = [];

     for (const [key, spec] of Object.entries(secretSchema.properties)) {
       if (spec.source === 'user_provided') {
         // Need to prompt user
         secretsNeeded.push({
           key,
           description: spec.description,
           format: spec.format
         });
       } else if (spec.source === 'generated') {
         // Generate the secret
         const secret = await this.generateSecret(spec.format);

         // Encrypt and store
         await this.storeSecret(moduleId, key, secret);

         secretsGenerated.push(key);
       }
     }

     if (secretsNeeded.length > 0) {
       // Return to frontend for secret collection
       return {
         status: 'needs_input',
         required: secretsNeeded
       };
     }

     return { status: 'ready' };
   }

   private async generateSecret(format: string): Promise<string> {
     switch (format) {
       case 'wireguard-key':
         return await this.exec('wg genkey');
       case 'base64':
         return crypto.randomBytes(32).toString('base64');
       case 'hex':
         return crypto.randomBytes(32).toString('hex');
       default:
         return crypto.randomBytes(32).toString('hex');
     }
   }

   private async validateUserProvidedSecret(value: string, format: string): Promise<boolean> {
     // Validate user-provided secrets against expected format
     switch (format) {
       case 'ssh-private-key':
         // Check for valid SSH private key format
         return value.includes('BEGIN') && value.includes('PRIVATE KEY');

       case 'wireguard-key':
         // WireGuard keys are base64, 44 characters
         return /^[A-Za-z0-9+/]{43}=$/.test(value);

       case 'base64':
         // Valid base64
         return /^[A-Za-z0-9+/]+=*$/.test(value) && value.length % 4 === 0;

       case 'password':
         // Minimum complexity requirements
         return value.length >= 12;

       default:
         // Unknown format - accept but warn
         console.warn(`Unknown secret format: ${format}, skipping validation`);
         return true;
     }
   }

   private async storeSecret(moduleId: string, key: string, value: string): Promise<void> {
     // Encrypt using system key
     const encrypted = await this.encrypt(value);

     await db.insert(secrets).values({
       module_id: moduleId,
       key,
       value: encrypted,
       created_at: new Date(),
       updated_at: new Date()
     });
   }
   ```

2. **Frontend shows secret input form** for `vps_ssh_key`:
   - User pastes their existing SSH private key
   - Frontend validates format before sending to backend
   - Validation uses the `validateUserProvidedSecret()` method shown above

3. **Secrets are stored encrypted**:
   - Non-secret config: `module_installations.user_config` (JSON, plaintext in DB)
   - Secret config: `secrets` table (blob, encrypted with system key)
   - Very sensitive secrets: Can optionally be stored in external vault (future)

**Storage Summary**:
```
Non-Secret User Config → module_installations.user_config (JSON)
Generated Secrets → secrets table (encrypted blob)
User-Provided Secrets → secrets table (encrypted blob)
```

### Step 7: Generate Terraform and Ansible Configs

Now we have all the information needed. Time to generate the actual infrastructure and configuration code.

**System Actions**:

1. **InfrastructureSelector** (`backend/src/services/InfrastructureSelector.ts`) chooses infrastructure FIRST:
   ```typescript
   async selectInfrastructure(moduleId: string): Promise<InfrastructureSelection> {
     const module = await db.query.modules.findFirst({
       where: eq(modules.id, moduleId)
     });

     const zone = module.manifest.resources.machine.zone;
     const requirements = module.manifest.resources.machine;

     console.log(`Selecting infrastructure for ${moduleId} (zone: ${zone})`);

     // Priority 1: Container services
     const services = await db.query.container_services.findMany({
       where: sql`json_array_length(zones) > 0 AND zones LIKE '%${zone}%'`
     });

     if (services.length > 0) {
       const service = services[0];
       console.log(`✓ Using container service: ${service.name} (${service.provider_name})`);

       // Record infrastructure assignment
       await db.insert(module_infrastructure).values({
         id: crypto.randomUUID(),
         module_id: moduleId,
         infrastructure_type: 'container_service',
         service_id: service.id,
         created_at: new Date(),
       });

       return {
         type: 'container_service',
         service_id: service.id,
         service,
       };
     }

     // Priority 2: Machine pool
     const machines = await db.query.machines.findMany({
       where: eq(machines.zone, zone)
     });

     const machinesWithCapacity = machines.filter(m =>
       this.hasCapacity(m, requirements)
     );

     if (machinesWithCapacity.length > 0) {
       const machine = machinesWithCapacity[0];
       console.log(`✓ Using machine from pool: ${machine.hostname} (${machine.ip_address})`);

       // Record infrastructure assignment
       await db.insert(module_infrastructure).values({
         id: crypto.randomUUID(),
         module_id: moduleId,
         infrastructure_type: 'machine',
         machine_id: machine.id,
         created_at: new Date(),
       });

       // Update machine assignment
       const existingModules = machine.assigned_module_ids;
       await db.update(machines)
         .set({
           assigned_module_ids: [...existingModules, moduleId],
           updated_at: new Date(),
         })
         .where(eq(machines.id, machine.id));

       return {
         type: 'machine',
         machine_id: machine.id,
         machine,
       };
     }

     // Priority 3: No infrastructure available
     throw new InfrastructureError(
       `No infrastructure available for zone '${zone}'.\n\n` +
       `Required:\n` +
       `  Zone: ${zone}\n` +
       `  CPU: ≥${requirements.cpu} cores\n` +
       `  Memory: ≥${requirements.memory} MB\n` +
       `  Disk: ≥${requirements.disk} GB\n\n` +
       `Options:\n` +
       `  1. Configure a container service: conductor service add ${zone === 'external' ? 'digital-ocean' : 'proxmox'}\n` +
       `  2. Add a pre-existing machine: conductor machine add\n\n` +
       `Then retry: conductor module generate ${moduleId}`
     );
   }

   private hasCapacity(machine: Machine, requirements: ResourceRequirements): boolean {
     // Calculate already-allocated resources
     const allocatedModules = machine.assigned_module_ids;
     let allocated = { cpu: 0, memory: 0, disk: 0 };

     for (const moduleId of allocatedModules) {
       const module = await db.query.modules.findFirst({
         where: eq(modules.id, moduleId)
       });
       const res = module.manifest.resources.machine;
       allocated.cpu += res.cpu;
       allocated.memory += res.memory;
       allocated.disk += res.disk;
     }

     const remaining = {
       cpu: machine.hardware.cpu_cores - allocated.cpu,
       memory: machine.hardware.memory_mb - allocated.memory,
       disk: machine.hardware.disk_gb - allocated.disk,
     };

     return (
       remaining.cpu >= requirements.cpu &&
       remaining.memory >= requirements.memory &&
       remaining.disk >= requirements.disk
     );
   }
   ```

**Infrastructure selection output:**
```
Selecting infrastructure for dns-external (zone: external)
✗ No container services configured for zone 'external'
✓ Using machine from pool: dns-ext (167.99.123.45)
Infrastructure: Existing machine dns-ext
```

OR if container service available:
```
Selecting infrastructure for homebridge (zone: internal)
✓ Using container service: Proxmox Home Lab (proxmox)
Infrastructure: Proxmox container (new)
```

2. **VariableResolver** resolves all variables that can be resolved now:
   ```typescript
   async resolveAllVariables(moduleId: string): Promise<ResolvedVariables> {
     const installation = await db.query.module_installations.findFirst({
       where: eq(module_installations.module_id, moduleId)
     });

     const userConfig = installation.user_config;
     const systemVars = await this.resolveSystemVariables(moduleId);
     const secrets = await this.secretManager.getSecrets(moduleId);

     const resolved: Record<string, any> = {
       ...systemVars,
     };

     // Resolve user_config references
     // Example: dns_tunnel_endpoint -> user_config.vps_endpoint.hostname
     for (const varDecl of module.manifest.variables.declares) {
       if (varDecl.source === 'user_config') {
         const value = this.getNestedValue(userConfig, varDecl.path);
         resolved[`$self.${varDecl.name}`] = value;
       }
     }

     // Note: terraform_output variables cannot be resolved yet
     // They will be resolved after terraform apply

     return resolved;
   }
   ```

3. **TerraformGenerator** creates Terraform code (ONLY for container services):
   ```typescript
   async generateTerraform(moduleId: string, infrastructure: InfrastructureSelection): Promise<string | null> {
     // Check infrastructure type
     if (infrastructure.type === 'machine') {
       console.log('✓ Terraform skipped (machine already provisioned)');
       return null; // No Terraform needed for machine pool
     }

     // Container service - generate Terraform
     const module = await db.query.modules.findFirst({
       where: eq(modules.id, moduleId)
     });

     const moduleDir = path.join(DATA_DIR, 'modules', moduleId);
     const outputDir = path.join(DATA_DIR, 'generated', 'terraform', moduleId);

     // Copy module's terraform files
     await fs.copy(
       path.join(moduleDir, 'terraform'),
       outputDir
     );

     // Generate tfvars file with resolved variables
     const resolved = await this.variableResolver.resolveAllVariables(moduleId);

     // Add infrastructure-specific variables
     const service = infrastructure.service;
     const serviceVars = this.getServiceVariables(service);

     // Note: We fetch secrets here but don't write them to tfvars file
     // Secrets will be injected as TF_VAR_* environment variables when
     // Terraform is executed (see TerraformExecutor.executeTerraform below)

     const tfvars = {
       module_id: moduleId,
       ...resolved,
       ...serviceVars, // Provider-specific variables (API endpoints, regions, etc.)
       // Secrets are NOT written to tfvars file for security
       // They are passed as environment variables during terraform execution
     };

     await fs.writeJson(
       path.join(outputDir, 'terraform.tfvars.json'),
       tfvars,
       { spaces: 2 }
     );

     // Generate backend config
     await fs.writeFile(
       path.join(outputDir, 'backend.tf'),
       `
       terraform {
         backend "local" {
           path = "${DATA_DIR}/terraform.tfstate"
         }
       }
       `
     );

     return outputDir;
   }
   ```

The generated Terraform directory now looks like:
```
/data/generated/terraform/dns-external/
├── main.tf                    # From module - defines resources (LXC container, networking)
├── variables.tf               # From module - declares input variables
├── outputs.tf                 # From module - defines outputs (server IP, etc)
├── backend.tf                 # Generated by Conductor - configures state storage
└── terraform.tfvars.json      # Generated from resolved variables - provides variable values
```

**File purposes:**
- **main.tf**: The core Terraform configuration from the module. Defines the LXC container, network configuration, storage, and any other infrastructure resources.
- **variables.tf**: Declares all input variables that main.tf expects (module provides this to document what inputs it needs).
- **outputs.tf**: Declares what values Terraform should export after creation (e.g., `dns_server_ip`). These outputs become `$self:*` variables.
- **backend.tf**: Generated by Conductor to configure where Terraform stores its state file (local file in this case).
- **terraform.tfvars.json**: Generated by Conductor with actual values for all variables (resolved from user config, system vars, etc).

4. **AnsibleGenerator** creates the Ansible inventory and variable files (handles both infrastructure types):
   ```typescript
   async generateAnsible(moduleId: string, infrastructure: InfrastructureSelection): Promise<string> {
     const module = await db.query.modules.findFirst({
       where: eq(modules.id, moduleId)
     });

     const moduleDir = path.join(DATA_DIR, 'modules', moduleId);
     const outputDir = path.join(DATA_DIR, 'generated', 'ansible', moduleId);

     // Copy module's ansible files
     await fs.copy(
       path.join(moduleDir, 'ansible'),
       outputDir
     );

     // Generate inventory based on infrastructure type
     let inventory;

     if (infrastructure.type === 'container_service') {
       // Container service - IP not known yet (will be created by Terraform)
       inventory = {
         all: {
           hosts: {
             [moduleId]: {
               ansible_host: '$self:server.ip.primary', // Will be resolved after Terraform
               ansible_user: 'root',
               ansible_ssh_private_key_file: '/tmp/conductor_ssh_key',
             }
           },
           vars: await this.variableResolver.resolveAllVariables(moduleId)
         }
       };
     } else {
       // Machine pool - we know the IP and SSH details now
       const machine = infrastructure.machine;
       const sshKeyPath = await this.prepareSSHKey(machine);

       inventory = {
         all: {
           hosts: {
             [machine.hostname]: {
               ansible_host: machine.ip_address,
               ansible_user: machine.ssh_user,
               ansible_ssh_private_key_file: sshKeyPath,
             }
           },
           vars: await this.variableResolver.resolveAllVariables(moduleId)
         }
       };

       console.log(`✓ Ansible inventory ready for machine ${machine.hostname} (${machine.ip_address})`);
     }

     await fs.writeJson(
       path.join(outputDir, 'inventory.json'),
       inventory,
       { spaces: 2 }
     );

     // Generate ansible.cfg
     await fs.writeFile(
       path.join(outputDir, 'ansible.cfg'),
       `
       [defaults]
       inventory = inventory.json
       host_key_checking = False
       retry_files_enabled = False
       `
     );

     return outputDir;
   }

   private async prepareSSHKey(machine: Machine): Promise<string> {
     // Decrypt SSH key from database and write to temporary file
     const decrypted = await this.decrypt(machine.ssh_key_encrypted);
     const keyPath = path.join(DATA_DIR, 'tmp', 'ansible-keys', `machine-${machine.id}.key`);

     await fs.ensureDir(path.dirname(keyPath));
     await fs.writeFile(keyPath, decrypted, { mode: 0o600 });

     return keyPath;
   }
   ```

**Branching logic:**
- **Container service**: Ansible inventory uses placeholder `$self:server.ip.primary` (resolved after Terraform)
- **Machine pool**: Ansible inventory uses known machine IP and SSH credentials immediately

**State**: Module transitions to `GENERATING` state

### Step 8: Build Steps

Some modules require a build step (e.g., compiling custom binaries with modules).

For `dns-external`, no build is required - it uses standard Knot packages.

**Example: Caddy Web Server Module** (uses custom build with modules):
```yaml
build:
  required: true
  script: build/build_caddy.sh
  outputs:
    - build/dist/caddy
```

The `build_caddy.sh` script might:
```bash
#!/bin/bash
# Build Caddy with required modules
xcaddy build \
  --with github.com/caddy-dns/cloudflare \
  --output build/dist/caddy
```

Build scripts run on the management server during the "generating" phase. The compiled binary is then copied to the target container during Ansible deployment. This approach catches build failures early (during validation, not deployment) and is faster since the binary is built once and can be reused.

**System Actions** (when build is required):

1. **BuildExecutor** (`backend/src/services/BuildExecutor.ts`):
   ```typescript
   async executeBuild(moduleId: string): Promise<BuildResult> {
     const module = await db.query.modules.findFirst({
       where: eq(modules.id, moduleId)
     });

     if (!module.manifest.build?.required) {
       return { required: false, success: true };
     }

     const moduleDir = path.join(DATA_DIR, 'modules', moduleId);
     const buildScript = path.join(moduleDir, 'build', module.manifest.build.script);

     // Execute build script in isolated environment
     const result = await this.executeInSandbox(buildScript, {
       cwd: moduleDir,
       env: {
         MODULE_ID: moduleId,
         BUILD_DIR: path.join(moduleDir, 'build'),
       }
     });

     // Verify outputs exist
     for (const output of module.manifest.build.outputs) {
       const outputPath = path.join(moduleDir, output);
       if (!fs.existsSync(outputPath)) {
         return {
           required: true,
           success: false,
           error: `Build output missing: ${output}`
         };
       }
     }

     return { required: true, success: true };
   }
   ```

For `dns-external`, this step is skipped.

### Step 9: Pre-Deployment Verification

Before we kick off Terraform, let's verify everything is ready.

**System Actions**:

1. **DeploymentVerifier** performs final checks:
   ```typescript
   async verifyReadyForDeployment(moduleId: string): Promise<VerificationResult> {
     const checks = [];

     // Check 1: All secrets available
     const secretCheck = await this.secretManager.verifySecrets(moduleId);
     checks.push(secretCheck);

     // Check 2: All required capabilities available
     const capabilityCheck = await this.moduleManager.checkPrerequisites(moduleId);
     checks.push(capabilityCheck);

     // Check 3: Generated configs exist
     const ansibleDir = path.join(DATA_DIR, 'generated', 'ansible', moduleId);
     const infrastructure = await this.getModuleInfrastructure(moduleId);

     if (infrastructure.type === 'container_service') {
       const tfDir = path.join(DATA_DIR, 'generated', 'terraform', moduleId);
       checks.push({
         name: 'Generated configs',
         passed: fs.existsSync(tfDir) && fs.existsSync(ansibleDir)
       });
     } else {
       checks.push({
         name: 'Generated configs',
         passed: fs.existsSync(ansibleDir) // Machine pool doesn't need Terraform
       });
     }

     // Check 4: Infrastructure connectivity
     const infraCheck = await this.checkInfrastructureConnectivity(moduleId, infrastructure);
     checks.push(infraCheck);

     const allPassed = checks.every(c => c.passed);

     return {
       ready: allPassed,
       checks
     };
   }

   private async checkInfrastructureConnectivity(
     moduleId: string,
     infrastructure: InfrastructureSelection
   ): Promise<Check> {
     if (infrastructure.type === 'container_service') {
       const service = infrastructure.service;

       // Check container service API connectivity
       if (service.provider_name === 'proxmox') {
         const credentials = await this.decrypt(service.api_credentials_encrypted);
         const response = await fetch(`${credentials.api_url}/access/ticket`, {
           method: 'POST',
           headers: { 'Content-Type': 'application/json' },
           body: JSON.stringify({
             username: credentials.username,
             password: credentials.password,
           }),
         });

         return {
           name: `Container service: ${service.name}`,
           passed: response.ok,
           message: response.ok
             ? `✓ Proxmox API reachable (${credentials.api_url})`
             : `✗ Proxmox API unreachable (${credentials.api_url})`
         };
       } else if (service.provider_name === 'digitalocean') {
         const credentials = await this.decrypt(service.api_credentials_encrypted);
         const response = await fetch('https://api.digitalocean.com/v2/account', {
           headers: { 'Authorization': `Bearer ${credentials.api_token}` },
         });

         return {
           name: `Container service: ${service.name}`,
           passed: response.ok,
           message: response.ok
             ? `✓ Digital Ocean API reachable`
             : `✗ Digital Ocean API unreachable`
         };
       }

       return {
         name: `Container service: ${service.name}`,
         passed: false,
         message: `Unknown provider: ${service.provider_name}`
       };
     } else {
       // Machine pool - check SSH connectivity
       const machine = infrastructure.machine;
       const sshCheck = await this.checkSSH(machine.ip_address, machine.ssh_user);

       return {
         name: `Machine: ${machine.hostname}`,
         passed: sshCheck.success,
         message: sshCheck.success
           ? `✓ SSH connection to ${machine.hostname} (${machine.ip_address})`
           : `✗ SSH connection failed to ${machine.hostname} (${machine.ip_address}): ${sshCheck.error}`
       };
     }
   }
   ```

All checks pass for `dns-external`.

### Step 10: Execute Terraform and Ansible

Now the exciting part - actually deploying the infrastructure!

**System Actions**:

> **Progress Updates**: Throughout the deployment process, the system emits WebSocket events with real-time status updates. The frontend displays these to the user: "Creating infrastructure...", "Configuring services...", "Running health checks...". Each phase update includes timestamps and detailed logs.

1. **DeploymentOrchestrator** (`backend/src/services/DeploymentOrchestrator.ts`) begins:
   ```typescript
   async deploy(moduleId: string): Promise<DeploymentResult> {
     // Update state
     await db.update(module_installations)
       .set({ state: 'deploying', updated_at: new Date() })
       .where(eq(module_installations.module_id, moduleId));

     // Get infrastructure type
     const infrastructure = await this.getModuleInfrastructure(moduleId);

     // Branching logic based on infrastructure type
     if (infrastructure.type === 'container_service') {
       // CONTAINER SERVICE PATH: Terraform → Resolve Outputs → Ansible
       console.log('Deploying via container service (Terraform + Ansible)');

       // Create deployment record
       const deployment = await db.insert(deployments).values({
         installation_id: (await this.getInstallationId(moduleId)),
         phase: 'terraform',
         status: 'pending',
       }).returning();

       // Phase 1: Terraform (provision container)
       const tfResult = await this.executeTerraform(moduleId, deployment.id);
       if (!tfResult.success) {
         return { success: false, phase: 'terraform', error: tfResult.error };
       }

       // Phase 2: Resolve terraform outputs (get container IP)
       await this.resolveTerraformOutputs(moduleId);

       // Update container metadata in module_infrastructure table
       const outputs = await this.getTerraformOutputs(moduleId);
       await db.update(module_infrastructure)
         .set({
           container_metadata: {
             vmid: outputs.vmid?.value,
             ip: outputs.ip_address?.value,
           }
         })
         .where(eq(module_infrastructure.module_id, moduleId));

       // Phase 3: Ansible (configure container)
       const ansibleResult = await this.executeAnsible(moduleId, deployment.id);
       if (!ansibleResult.success) {
         return { success: false, phase: 'ansible', error: ansibleResult.error };
       }

     } else {
       // MACHINE POOL PATH: Ansible only (machine already exists)
       console.log('Deploying via machine pool (Ansible only)');

       // Create deployment record (no Terraform phase)
       const deployment = await db.insert(deployments).values({
         installation_id: (await this.getInstallationId(moduleId)),
         phase: 'ansible',
         status: 'pending',
       }).returning();

       // Phase 1: Ansible (configure existing machine)
       const ansibleResult = await this.executeAnsible(moduleId, deployment.id);
       if (!ansibleResult.success) {
         return { success: false, phase: 'ansible', error: ansibleResult.error };
       }
     }

     // Success!
     await db.update(module_installations)
       .set({ state: 'installed', updated_at: new Date() })
       .where(eq(module_installations.module_id, moduleId));

     return { success: true };
   }
   ```

**Key difference:**
- **Container service**: Terraform → Resolve outputs → Ansible (3 phases)
- **Machine pool**: Ansible only (1 phase, no Terraform needed)

2. **TerraformExecutor** runs Terraform (container service only):
   ```typescript
   async executeTerraform(moduleId: string, deploymentId: number): Promise<ExecResult> {
     const tfDir = path.join(DATA_DIR, 'generated', 'terraform', moduleId);
     const secrets = await this.secretManager.getSecrets(moduleId);

     // Build environment with secrets
     const env = { ...process.env };
     for (const [key, value] of Object.entries(secrets)) {
       env[`TF_VAR_${key}`] = value;
     }

     // Update deployment status
     await db.update(deployments)
       .set({ status: 'running', started_at: new Date() })
       .where(eq(deployments.id, deploymentId));

     try {
       // Terraform init
       await this.exec('terraform init', { cwd: tfDir, env });

       // Terraform plan
       const planOutput = await this.exec('terraform plan -out=tfplan', {
         cwd: tfDir,
         env
       });

       // Store plan for user review (future feature)

       // Terraform apply
       const applyOutput = await this.exec('terraform apply tfplan', {
         cwd: tfDir,
         env
       });

       // Update deployment
       await db.update(deployments)
         .set({
           status: 'success',
           log_output: applyOutput.stdout,
           completed_at: new Date()
         })
         .where(eq(deployments.id, deploymentId));

       return { success: true, output: applyOutput.stdout };

     } catch (error) {
       await db.update(deployments)
         .set({
           status: 'failed',
           log_output: error.message,
           completed_at: new Date()
         })
         .where(eq(deployments.id, deploymentId));

       throw error;
     }
   }
   ```

**For container service (e.g., Proxmox)**, Terraform runs and creates:
- LXC container on Proxmox (in DMZ VLAN: 10.0.10.0/24)
- Assigns IP: `10.0.10.10`
- Configures networking and storage

**For machine pool**, this step is skipped entirely (machine already exists).

**IP Address Management (IPAM)**:
The IP address `10.0.10.10` comes from the module's Terraform configuration. The module's `main.tf` specifies:
```hcl
resource "proxmox_lxc" "dns_external" {
  network {
    name   = "eth0"
    bridge = "vmbr0"
    tag    = 10  # DMZ VLAN
    ip     = "10.0.10.10/24"
    gw     = "10.0.10.1"
  }
}
```

For MVP, modules specify their own IP addresses. This works because:
1. Each module type typically gets one fixed IP (dns-external always at .10, firewall at .1, etc.)
2. Network segmentation (separate VLANs) prevents conflicts
3. Modules can reference `$system:networks.dmz.subnet` to know what range to use

Future enhancement: Conductor could provide an IPAM service that modules query for available IPs, but YAGNI for MVP.

3. **Resolve Terraform Outputs** (container service only) - Now we can resolve variables that depend on Terraform:
   ```typescript
   async resolveTerraformOutputs(moduleId: string): Promise<void> {
     const tfDir = path.join(DATA_DIR, 'generated', 'terraform', moduleId);

     // Get Terraform outputs
     const outputJson = await this.exec('terraform output -json', {
       cwd: tfDir
     });
     const outputs = JSON.parse(outputJson.stdout);

     // Update resolved variables
     const resolved = await this.variableResolver.getResolvedVariables(moduleId);

     for (const [key, value] of Object.entries(outputs)) {
       resolved[`$self.${key}`] = value.value;

       // Store in database
       await db.insert(variables).values({
         module_id: moduleId,
         variable_name: `$self.${key}`,
         resolved_value: JSON.stringify(value.value),
         resolution_time: new Date()
       });
     }

     // Now we have $self:server.ip.primary = "10.0.10.10"

     // Update installation with all resolved variables
     await db.update(module_installations)
       .set({ resolved_variables: resolved })
       .where(eq(module_installations.module_id, moduleId));
   }
   ```

4. **AnsibleExecutor** runs configuration:
   ```typescript
   async executeAnsible(moduleId: string, deploymentId: number): Promise<ExecResult> {
     const ansibleDir = path.join(DATA_DIR, 'generated', 'ansible', moduleId);
     const secrets = await this.secretManager.getSecrets(moduleId);
     const resolved = await this.variableResolver.getResolvedVariables(moduleId);

     // Create deployment record
     const ansibleDeployment = await db.insert(deployments).values({
       installation_id: (await this.getInstallationId(moduleId)),
       phase: 'ansible',
       status: 'running',
       started_at: new Date()
     }).returning();

     // Write SSH key to temp file
     const sshKeyPath = `/tmp/conductor_ssh_${moduleId}`;
     await fs.writeFile(sshKeyPath, secrets.vps_ssh_key, { mode: 0o600 });

     // Update inventory with resolved IP
     const inventory = await fs.readJson(path.join(ansibleDir, 'inventory.json'));
     inventory.all.hosts[moduleId].ansible_host = resolved['$self:server.ip.primary'];
     await fs.writeJson(path.join(ansibleDir, 'inventory.json'), inventory);

     // Build extra vars (non-secret resolved variables)
     const extraVars = {};
     for (const [key, value] of Object.entries(resolved)) {
       if (!key.startsWith('$secret')) {
         extraVars[key.replace('$self.', '')] = value;
       }
     }

     // Build vault file for secrets
     const vaultData = {};
     for (const [key, value] of Object.entries(secrets)) {
       vaultData[key] = value;
     }
     const vaultPath = path.join(ansibleDir, 'vault.yaml');
     await this.writeAnsibleVault(vaultPath, vaultData);

     try {
       // Run ansible-playbook
       const output = await this.exec(
         `ansible-playbook playbook.yaml -e @vault.yaml --vault-password-file ${VAULT_PASSWORD_FILE}`,
         {
           cwd: ansibleDir,
           env: {
             ...process.env,
             ANSIBLE_HOST_KEY_CHECKING: 'False'
           }
         }
       );

       await db.update(deployments)
         .set({
           status: 'success',
           log_output: output.stdout,
           completed_at: new Date()
         })
         .where(eq(deployments.id, ansibleDeployment.id));

       return { success: true, output: output.stdout };

     } catch (error) {
       await db.update(deployments)
         .set({
           status: 'failed',
           log_output: error.message,
           completed_at: new Date()
         })
         .where(eq(deployments.id, ansibleDeployment.id));

       throw error;
     } finally {
       // Clean up SSH key
       await fs.unlink(sshKeyPath);
     }
   }
   ```

Ansible connects to the target (new container or existing machine) and:
- Installs Knot and Unbound packages
- Generates config files from templates (using resolved variables)
- Sets up WireGuard tunnel to VPS
- Configures systemd services
- Starts all services

**Note**: The Ansible workflow is identical for both container services and machine pool. The only difference is the target:
- **Container service**: Ansible connects to newly-created container (IP from Terraform output)
- **Machine pool**: Ansible connects to pre-existing machine (IP from machine record)

**Frontend**: During deployment, the UI shows real-time logs streaming from Terraform and Ansible using WebSocket/SSE.

### Step 11: Health Checks

After deployment, we need to verify everything is actually working. Health checks are implemented as hook scripts that have full control over verification logic.

**Manifest declaration** (from caddy module):
```yaml
hooks:
  health_check:
    script: ./scripts/health-check.ts
    timeout: 30000
```

**System Actions**:

1. **HealthRunner** (`backend/src/services/health-runner.ts`) invokes the `health_check` hook via the hook executor:

   ```typescript
   // The health check hook receives HookContext with config, secrets, logger, capabilities
   // and returns structured results with pass/warn/fail checks
   const result = await hookExecutor.execute('health_check', moduleId, {
     config: moduleConfig,
     secrets: decryptedSecrets,
     logger: hookLogger,
     capabilities: capabilityInterfaces,
   });
   ```

2. The hook script performs whatever checks are appropriate for the module. For example, caddy's health check verifies:
   - Caddy service is running (SSH check)
   - HTTP responds on port 80/443
   - DNS resolves for the configured hostname

3. Results are structured as an array of checks, each with `name`, `status` (pass/warn/fail), and `message`.

**Active implementations**:
- **caddy** - Checks service status, HTTP response, DNS resolution
- **greenwave** - Checks router access, public IP reachability, port forward status
- **iptables** - Checks SSH access, iptables loaded, NAT rules active
- **namecheap** - Validates DDNS credentials against Namecheap API

**Health Check Philosophy**:
Conductor performs health checks ONCE after deployment to verify the module is working, and on-demand via the CLI (`conductor hook run <module> health_check`). Ongoing monitoring is delegated to Prometheus/Grafana:
- Conductor's role: Verify successful initial deployment
- Prometheus's role: Continuous monitoring, alerting, metrics
- Clear separation of concerns: deployment vs monitoring

All health checks pass. The module is now fully deployed!

### Step 12: Lifecycle Hooks

Conductor defines five lifecycle hook types (see `backend/src/hooks/types.ts`). Each hook is a TypeScript script that receives a `HookContext` with access to module config, secrets, a logger, and capability function interfaces from provider modules.

#### Hook Types

| Hook | When it fires | Active implementations |
|---|---|---|
| `validate_config` | Before deployment, after user configuration | greenwave, iptables, namecheap |
| `container_created` | After infrastructure provisioning, before Ansible | (none yet; intended for provider API initialization) |
| `on_install` | After successful Ansible deployment | caddy, lunacycle |
| `on_uninstall` | During module removal | lunacycle |
| `health_check` | Status verification (covered in Step 11) | greenwave, caddy, iptables, namecheap |

#### Manifest declaration

```yaml
hooks:
  validate_config:
    script: ./scripts/validate-config.ts
    timeout: 15000
  on_install:
    script: ./scripts/setup-network.ts
    timeout: 30000
    outputs:
      - public_ip                 # Hook outputs are stored as module secrets
  on_uninstall:
    script: ./scripts/teardown-web.ts
    timeout: 30000
  health_check:
    script: ./scripts/health-check.ts
    timeout: 30000
```

#### Hook Execution Flow During Deployment

The deployment orchestrator (`backend/src/services/module-deploy.ts`) invokes hooks at specific phases:

1. **`validate_config`** - Runs after user completes configuration interview. Tests external connectivity (e.g., greenwave tests router API login, iptables tests SSH access). Hook outputs can be stored as secrets (e.g., OAuth refresh tokens).

2. **`container_created`** - Runs after Terraform creates infrastructure but before Ansible configures it. Intended for provider modules that need to prepare for a new consumer (e.g., whitelisting a new IP).

3. *Ansible deployment runs here*

4. **`on_install`** - Runs after Ansible completes successfully. Used for cross-module coordination:
   - caddy's `on_install` calls the firewall capability to expose ports 80/443, then calls the dns_registrar capability to register a DNS A record
   - lunacycle's `on_install` registers static asset and API routes with caddy's public_web capability

5. **`health_check`** - Runs to verify the module is operational (see Step 11).

6. **`on_uninstall`** - Runs during module removal to clean up cross-module state. lunacycle's `on_uninstall` unregisters routes from caddy.

#### Capability Function Hooks

In addition to lifecycle hooks, modules can expose **capability function hooks** that are invoked by other modules via cross-module function calls. These appear in the `hooks:` section alongside lifecycle hooks but are keyed by function name:

```yaml
# From namecheap/manifest.yml
hooks:
  register_host:                  # Called by caddy's on_install via dns_registrar capability
    script: ./scripts/register-host.ts
    timeout: 30000
    inputs:
      - host
      - ip
    outputs:
      - registered_ip
```

These hooks have `inputs` (parameters passed by the calling module) and `outputs` (values returned to the caller).

#### HookContext Interface

All hooks receive:
- `config` - Module configuration values (`Record<string, unknown>`)
- `secrets` - Decrypted module secrets (`Record<string, string>`)
- `logger` - Logger interface (info, warn, error, success)
- `capabilities` - Capability function interfaces from provider modules
- `debug` - Debug mode flag (extends timeouts to 10 minutes)
- `screenshotDir` - Directory for saving failure screenshots (used by Playwright-based validation)

#### Timeout Behavior

- Default total timeout: 60 seconds (configurable per-hook in manifest)
- Idle timeout: 30 seconds without log output (prevents hung scripts)
- Debug mode: 10-minute timeout for interactive debugging
- Hooks can be tested in isolation via `conductor hook run <module> <hook-name>`

### Step 13: Event Subscriptions

Now that `dns-external` is installed, we need to notify any modules that are subscribed to installation events.

**System Actions**:

1. **EventDispatcher** (`backend/src/services/EventDispatcher.ts`):
   ```typescript
   async dispatchEvent(eventName: string, data: any): Promise<void> {
     // Find all subscribers
     const subscribers = await db.query.event_subscriptions.findMany({
       where: eq(event_subscriptions.event_name, eventName)
     });

     for (const sub of subscribers) {
       // Check filter
       if (sub.filter) {
         if (!this.matchesFilter(data, sub.filter)) {
           continue;
         }
       }

       // Queue event for module
       await this.queueModuleEvent(sub.subscriber_module_id, eventName, data);
     }
   }

   private async queueModuleEvent(
     moduleId: string,
     eventName: string,
     data: any
   ): Promise<void> {
     // Store in event queue
     await db.insert(module_events).values({
       module_id: moduleId,
       event_name: eventName,
       event_data: data,
       status: 'pending',
       created_at: new Date()
     });

     // Trigger event processor
     await this.processModuleEvents(moduleId);
   }
   ```

2. **After `dns-external` is deployed**, dispatch event:
   ```typescript
   await eventDispatcher.dispatchEvent('module.installed', {
     module_id: 'dns-external',
     capabilities: ['dns_external'],
     timestamp: new Date()
   });
   ```

For our scenario, no other modules are installed yet, so no subscribers exist.

But later, when we install a monitoring module like `wazuh`, it might subscribe to `module.installed` events so it can automatically deploy agents to new systems.

### Step 14: Cascading Module Execution

If there were pending module installations waiting for `dns-external`, they would be triggered now.

**System Actions**:

1. **ModuleManager** checks for blocked installations:
   ```typescript
   async checkBlockedInstallations(): Promise<void> {
     // Find installations in 'waiting_for_prerequisites' state
     const blocked = await db.query.module_installations.findMany({
       where: eq(module_installations.state, 'waiting_for_prerequisites')
     });

     for (const installation of blocked) {
       // Re-check prerequisites
       const prereqCheck = await this.checkPrerequisites(installation.module_id);

       if (prereqCheck.ready) {
         // Prerequisites now met! Continue installation
         await this.beginConfiguration(installation.module_id);
       }
     }
   }
   ```

2. **Called after any capability registration**:
   ```typescript
   async registerCapability(moduleId: string, capabilityName: string, data: any): Promise<void> {
     await db.insert(capabilities).values({
       module_id: moduleId,
       capability_name: capabilityName,
       capability_data: data,
       registered_at: new Date()
     });

     // Check if any modules were waiting for this
     await this.checkBlockedInstallations();
   }
   ```

### Summary of dns-external Installation

The `dns-external` module is now:
- ✅ Imported and validated
- ✅ User configured
- ✅ Secrets generated/collected
- ✅ Terraform executed (LXC created at 10.0.10.10)
- ✅ Ansible executed (Knot/Unbound installed and configured)
- ✅ Health checks passing
- ✅ Post-install hooks completed
- ✅ Capability registered: `dns_external` capability with data (validated against `schemas/capabilities/dns_external-v1.0.0.json`):
  ```json
  {
    "name": "dns_external",
    "version": "1.0.0",
    "server": {
      "ip": {
        "primary": "10.0.10.10"
      }
    }
  }
  ```

**Note**: The `dns-external` module only installs Knot (authoritative DNS server), not Unbound. Unbound (recursive resolver) would be part of a separate `dns-internal` module that handles internal network DNS resolution.

## 5. Variable Resolution Framework (Deep Dive)

Now let's examine exactly how variables work throughout the system.

### Variable Types and Syntax

Conductor supports two syntaxes for variable references:

**Simple Syntax**: `$type:path` - Used for standalone variables
```hcl
vmid = $self:vmid                    # Stops at whitespace/punctuation
hostname = "$self:hostname"          # Stops at closing quote
```

**Braced Syntax**: `${type:path}` - Used for concatenation and explicit delimiting
```hcl
size = "${self:disk}G"               # Concatenation with suffix
url = "${system:base_url}/api"       # URL construction
```

**Colon Differentiation from Terraform**: The colon (`:`) after the type is critical:
- **Conductor variables**: `${self:disk}` (has colon) → Conductor processes
- **Terraform variables**: `${var.hostname}` (uses dot) → Terraform processes
- **Terraform locals**: `${local.ip}` (uses dot) → Terraform processes

This allows both syntaxes to coexist safely in `.tf.tpl` files without conflicts.

---

#### Variable Types

1. **Capability variables**: `$capability:<capability_name>.<path>`
   - Example: `$capability:dns_external.server.ip.primary`
   - Braced example: `${capability:dns_external.server.ip.primary}:53` (with port suffix)
   - Resolved by looking up the capability in the `capabilities` table
   - **Important**: Capabilities and their structure are canonical and defined by Conductor in `schemas/capabilities/`. The paths (like `server.ip.primary`) are standardized so any module needing DNS can reference these exact same paths regardless of which DNS implementation is installed.
   - **DNS Capability Types**: There are multiple DNS-related capabilities:
     - `dns_external`: Public-facing DNS (e.g., CloudFlare API)
     - `dns_internal`: Internal/private DNS for homelab services
     - `dns_resolver`: DNS resolution services (e.g., Technitium can provide both `dns_internal` and `dns_resolver`)

2. **Secret variables**: `$secret:<secret_name>`
   - Example: `$secret:db_password`
   - Braced example: `${secret:api_key}` (when part of URL or complex string)
   - Resolved by decrypting from `secrets` table
   - **Namespacing**: Secrets are automatically namespaced by module. When `caddy` module references `$secret:db_password`, it gets `caddy`'s db_password. When `authentik` references `$secret:db_password`, it gets `authentik`'s db_password. Secrets are always scoped to the module that owns them - no cross-module secret access except through explicit function calls (like requesting OIDC credentials from `authentik`).

3. **Self variables**: `$self:<resource>.<attribute>`
   - Example: `$self:server.ip.primary`
   - Braced example: `${self:resources.vm.disk}G` (disk size with unit suffix)
   - Resolved from module's own Terraform outputs or user configuration
   - **Source determination**: The `variables.declares` section in the module manifest specifies the source:
     - `source: terraform_output` → comes from Terraform (e.g., `$self:server.ip.primary`)
     - `source: user_config` → comes from user interview (e.g., `$self:domain`)
     - `source: computed` → calculated from other variables

4. **System variables**: `$system:<category>.<attribute>`
   - Example: `$system:networks.dmz.subnet`
   - Braced example: `${system:protocol}://${system:host}:${system:port}/api` (URL construction)
   - Resolved from Conductor's system configuration
   - **Complete list of system variables** (defined by Conductor, always available):
     ```
     $system:management_server.ip             # 192.168.0.10
     $system:networks.home.subnet             # 192.168.0.0/24
     $system:networks.home.gateway            # 192.168.0.1
     $system:networks.dmz.subnet              # 10.0.10.0/24
     $system:networks.dmz.gateway             # 10.0.10.1
     $system:networks.app.subnet              # 10.0.20.0/24
     $system:networks.app.gateway             # 10.0.20.1
     $system:networks.secure.subnet           # 10.0.30.0/24
     $system:networks.secure.gateway          # 10.0.30.1
     $system:proxmox.api_endpoint             # https://proxmox.home.lab:8006
     $system:proxmox.storage.default          # local-lvm
     $system:proxmox.node.default             # pve
     $system:domain.internal                  # home.lab
     ```

5. **User config variables**: `$self:config.<path>`
   - Example: `$self:config.primary_domain`
   - Braced example: `${self:config.app_name}-${self:config.version}` (name construction)
   - Resolved from module's user_config (data collected during installation interview)
   - **Note**: Using `$self:config` makes it clear this is module-specific configuration, not system-wide

#### When to Use Each Syntax

**Use Simple Syntax** (`$type:path`) when:
- Variable stands alone
- Variable is in quotes and not concatenated
- Clarity is prioritized

**Use Braced Syntax** (`${type:path}`) when:
- Concatenating with suffixes: `${self:disk}G`
- Building URLs: `${system:protocol}://${system:host}/api`
- Constructing paths: `${system:base_path}/${self:app_name}/data`
- Mixing multiple variables in one string
- Avoiding ambiguity in complex expressions

**Reference**: See [design/archive/phase0_part4/TEMPLATE_SYNTAX_ENHANCEMENT.md](../archive/phase0_part4/TEMPLATE_SYNTAX_ENHANCEMENT.md) for implementation details and safety analysis.

### Variable Declaration in Manifest

Modules declare variables they provide and require:

```yaml
# From web module manifest
variables:
  declares:
    - name: web_server_ip
      source: terraform_output
      output_name: web_server_ip
      description: "Primary web server IP"
      # Referenced as: $self:web_server_ip (only within this module)

    - name: admin_url
      source: computed
      value: "https://$self:web_server_ip/admin"
      description: "Admin URL"
      # Referenced as: $self:admin_url (only within this module)

  requires:
    - name: dns_server
      source: capability
      capability: dns_external
      path: server.ip.primary
      description: "DNS server IP for registration"
      # Referenced as: $capability:dns_external.server.ip.primary
```

**Important**: Variables declared in `variables.declares` are for the module's own use (referenced as `$self:*`). They are NOT exposed to other modules.

**Capabilities are how modules expose data to other modules**. When `web` module wants to expose its IP to other modules, it doesn't use `variables.declares` - it registers a capability.

**Step 1: Module declares it provides a capability** (in manifest):
```yaml
# web module manifest
capabilities:
  provides:
    - name: web
      version: 1.0.0
```

This declaration is validated during module import against Conductor's capability schema at `schemas/capabilities/web-v1.0.0.json`. The validation checks:
- Does this capability exist in Conductor's schema registry?
- Is the version valid?
- Does the manifest reference a supported capability?

**Step 2: After deployment, module registers capability data**:
```typescript
await moduleManager.registerCapability('web', 'web', {
  name: 'web',
  version: '1.0.0',
  server: {
    ip: { primary: '10.0.20.20' }  // From $self:web_server_ip
  }
});
```

This registration data is validated against `schemas/capabilities/web-v1.0.0.json`. The schema defines ALL required fields. If the module doesn't provide them, registration fails.

**For capabilities that provide functions (like IDP):**

The capability schema includes required functions. For example, `schemas/capabilities/idp-v1.0.0.json`:
```json
{
  "type": "object",
  "required": ["name", "version", "oidc", "functions"],
  "properties": {
    "name": { "const": "idp" },
    "version": { "pattern": "^1\\.0\\.\\d+$" },
    "oidc": {
      "type": "object",
      "required": ["issuer_url"],
      "properties": {
        "issuer_url": { "type": "string", "format": "uri" }
      }
    },
    "functions": {
      "type": "object",
      "required": ["api_endpoint", "available_functions"],
      "properties": {
        "api_endpoint": { "type": "string" },
        "available_functions": {
          "type": "array",
          "items": { "type": "string" },
          "contains": {
            "enum": ["create_oidc_client", "revoke_oidc_client", "create_email_account", "delete_email_account"]
          },
          "minContains": 4
        }
      }
    }
  }
}
```

When a module registers the IDP capability, it must include the functions it provides. If required functions are missing, registration fails.

**Key Point**: Modules don't define what data a capability requires - Conductor does via canonical schemas. Modules simply:
1. Declare "I provide capability X" (validated during import)
2. Supply the required data (validated during registration)

If a module claims to provide `web` capability but doesn't provide `server.ip.primary`, the validation fails and the module cannot complete installation.

Now other modules can reference `$capability:web.server.ip.primary`.

**Summary**:
- `variables.declares` → internal to module → `$self:*` → not validated against any schema
- `capabilities.provides` → exposed to other modules → `$capability:*` → MUST conform to Conductor's canonical schema


### Variable Resolution Lifecycle

```
1. Module Import
   ↓
2. Parse variable declarations from manifest
   ↓
3. User Configuration → Store in module_installations.user_config
   ↓
4. Resolve immediate variables:
   - System variables (always available)
   - User config variables (from step 3)
   - Capability variables (from capabilities table)
   ↓
5. Generate Terraform with resolved variables
   ↓
6. Execute Terraform
   ↓
7. Resolve Terraform output variables → Store in variables table
   ↓
8. Resolve computed variables (that depend on terraform outputs)
   ↓
9. Generate Ansible with fully resolved variables
   ↓
10. Execute Ansible
    ↓
11. Register capabilities with resolved data
```

### VariableResolver Implementation

**Variable Syntax**: All variables use `:` as the primary delimiter after the type prefix for consistency:
- `$capability:dns_external.server.ip.primary` (`:` after type, `.` for path)
- `$secret:db_password` (`:` after type)
- `$self:server.ip.primary` (`:` after type, `.` for path)
- `$system:networks.dmz.subnet` (`:` after type, `.` for path)

```typescript
// backend/src/services/VariableResolver.ts

export class VariableResolver {
  constructor(
    private db: Database,
    private crossModuleDataManager: CrossModuleDataManager
  ) {}

  async resolveVariable(
    moduleId: string,
    variableExpression: string
  ): Promise<any> {

    // Parse variable syntax
    const parsed = this.parseVariable(variableExpression);

    switch (parsed.type) {
      case 'capability':
        return await this.resolveCapabilityVariable(
          parsed.capability,
          parsed.path
        );

      case 'secret':
        return await this.resolveSecretVariable(
          moduleId,
          parsed.secretName
        );

      case 'self':
        return await this.resolveSelfVariable(
          moduleId,
          parsed.path
        );

      case 'system':
        return await this.resolveSystemVariable(
          parsed.path
        );

      default:
        throw new Error(`Unknown variable type: ${parsed.type}`);
    }
  }

  private parseVariable(expr: string): ParsedVariable {
    if (expr.startsWith('$capability:')) {
      const rest = expr.slice('$capability:'.length);
      const [capability, ...pathParts] = rest.split('.');
      return {
        type: 'capability',
        capability,
        path: pathParts.join('.')
      };
    }

    if (expr.startsWith('$secret:')) {
      return {
        type: 'secret',
        secretName: expr.slice('$secret:'.length)
      };
    }

    if (expr.startsWith('$self:')) {
      return {
        type: 'self',
        path: expr.slice('$self:'.length)
      };
    }

    if (expr.startsWith('$system:')) {
      return {
        type: 'system',
        path: expr.slice('$system:'.length)
      };
    }

    throw new Error(`Invalid variable syntax: ${expr}`);
  }

  private async resolveCapabilityVariable(
    capabilityName: string,
    path: string
  ): Promise<any> {
    // Look up capability
    const capability = await this.db.query.capabilities.findFirst({
      where: eq(capabilities.capability_name, capabilityName)
    });

    if (!capability) {
      throw new Error(`Capability not found: ${capabilityName}`);
    }

    // Navigate JSON path
    return this.getNestedValue(capability.capability_data, path);
  }

  private async resolveSecretVariable(
    moduleId: string,
    secretName: string
  ): Promise<string> {
    // CrossModuleDataManager.getSecrets() handles decryption internally
    // Secrets are encrypted at rest in the database using a system key
    // The system key is loaded from environment variable CONDUCTOR_SECRET_KEY
    // which is set during Conductor installation (stored in systemd unit file)
    const secrets = await this.secretManager.getSecrets(moduleId);

    if (!(secretName in secrets)) {
      throw new Error(`Secret not found: ${secretName}`);
    }

    return secrets[secretName]; // Already decrypted
  }

  private async resolveSelfVariable(
    moduleId: string,
    path: string
  ): Promise<any> {
    // Check if variable is in resolved_variables
    const installation = await this.db.query.module_installations.findFirst({
      where: eq(module_installations.module_id, moduleId)
    });

    if (!installation.resolved_variables) {
      throw new Error(`Module ${moduleId} has no resolved variables yet`);
    }

    const varName = `$self:${path}`;

    if (!(varName in installation.resolved_variables)) {
      throw new Error(`Variable not resolved: ${varName}`);
    }

    return installation.resolved_variables[varName];
  }

  private async resolveSystemVariable(path: string): Promise<any> {
    const systemVars = {
      'management_server.ip': '192.168.0.10',
      'networks.home.subnet': '192.168.0.0/24',
      'networks.dmz.subnet': '10.0.10.0/24',
      'networks.app.subnet': '10.0.20.0/24',
      'networks.secure.subnet': '10.0.30.0/24',
      'proxmox.api_endpoint': 'https://proxmox.home.lab:8006',
      'proxmox.storage.default': 'local-lvm',
    };

    if (!(path in systemVars)) {
      throw new Error(`System variable not found: ${path}`);
    }

    return systemVars[path];
  }

  private getNestedValue(obj: any, path: string): any {
    return path.split('.').reduce((current, key) => {
      if (current === undefined || current === null) {
        throw new Error(`Cannot access property ${key} of ${current}`);
      }
      return current[key];
    }, obj);
  }

  /**
   * Resolve all variables for a module
   * Returns resolved values for generating inventory files (host_vars, group_vars, secrets)
   */
  async getAllResolvedVariables(moduleId: string): Promise<Record<string, any>> {
    const installation = await this.db.query.module_installations.findFirst({
      where: eq(module_installations.module_id, moduleId)
    });

    // Return all resolved variables in a flat structure for Jinja2
    // Jinja2 will handle the $capability:dns_external.server.ip.primary syntax
    return {
      ...installation.resolved_variables,
      // Also include capability data directly
      capability: await this.getAllCapabilityData(),
      secret: await this.secretManager.getSecrets(moduleId),
      system: await this.getSystemVariables(),
    };
  }

  /**
   * Resolve all variables in an object (recursive)
   */
  async resolveObject(moduleId: string, obj: any): Promise<any> {
    if (typeof obj === 'string') {
      return await this.resolveTemplate(moduleId, obj);
    }

    if (Array.isArray(obj)) {
      return Promise.all(obj.map(item => this.resolveObject(moduleId, item)));
    }

    if (typeof obj === 'object' && obj !== null) {
      const resolved: any = {};
      for (const [key, value] of Object.entries(obj)) {
        resolved[key] = await this.resolveObject(moduleId, value);
      }
      return resolved;
    }

    return obj;
  }
}
```

### Variable Usage in Templates

**Ansible Strategy: Inventory-Based Variable Resolution**

Conductor generates Ansible inventory files (hosts.ini, host_vars/, group_vars/) with all configuration values. Ansible templates use standard Jinja2 syntax (`{{ variable }}`) and Ansible resolves these variables at runtime.

**Why This Approach?**
1. **Supports all data types** - Arrays, objects, nested structures (Conductor's variable resolver only supports primitives)
2. **Matches Ansible best practices** - Uses Ansible's native inventory and vault systems
3. **Preserves Ansible capabilities** - Module authors can use Ansible facts, conditionals, loops
4. **Easier debugging** - Standard Ansible variable resolution, users can inspect inventory files

**Example Ansible Template**:
```jinja2
{# ansible/roles/web_server/templates/nginx.conf.j2 #}

upstream backend {
    server {{ backend_server_ip }}:8080;
}

server {
    listen 443 ssl;
    server_name {{ domain }};

    # DNS resolver
    resolver {{ dns_resolver_ip }};

    # OIDC configuration (from secrets.yml via Ansible Vault)
    set $oidc_issuer "{{ oidc_issuer_url }}";
    set $oidc_client_id "{{ oidc_client_id }}";
    set $oidc_client_secret "{{ oidc_client_secret }}";

    location / {
        proxy_pass http://backend;
    }
}
```

**Where Variables Come From**:

```yaml
# inventory/group_vars/all.yml (system config)
dns_resolver_ip: 10.0.10.10

# inventory/host_vars/web-01.yml (module config)
backend_server_ip: 10.0.20.15
domain: example.net
oidc_issuer_url: https://idp.example.net

# inventory/secrets.yml (Ansible Vault encrypted)
oidc_client_id: web_client_abc123
oidc_client_secret: secret_xyz789
```

**Conductor's Role**:
1. Resolve cross-module references (e.g., get DNS server IP from dns-external module)
2. Generate inventory files with resolved values
3. Encrypt secrets in secrets.yml with Ansible Vault
4. Let Ansible handle template rendering at runtime

**Key Benefits**:
1. **Clear separation**: Conductor orchestrates, Ansible executes
2. **Full YAML support**: Arrays, objects, nested structures work naturally
3. **Tool mastery**: Each tool does what it's best at
4. **Standard patterns**: Matches reference implementations and Ansible documentation

## 6. Cross-Module Function Calls (Deep Dive)

This is critical for modules to request configuration data from other modules - OIDC credentials, email accounts, DNS records, etc.

### The Problem

When we install an application module like `grafana` that has native OIDC support, it needs configuration data from other modules:
- OIDC credentials from the `authentik` module (IDP)
- Email account from the `authentik` module (for admin notifications)
- DNS record from the `knot-external` module (for domain resolution)
- Reverse proxy configuration from the `caddy` module (web server)

This is a general pattern: **modules need to call functions on other modules to get configuration data**. Some of that data is sensitive (passwords, client secrets) and needs encryption at rest.

#### Conductor's Authentication Architecture

**Two Types of Applications:**

1. **Apps with Native OIDC Support** (e.g., Grafana, Home Assistant, etc.):
   - App implements its own OIDC client
   - Conductor generates OIDC credentials via `idp` module
   - Credentials passed to app via environment variables
   - App handles authentication, sessions, token refresh
   - Caddy just reverse proxies (no authentication middleware)

2. **Apps without OIDC Support** (e.g., simple web UIs):
   - App handles its own authentication (username/password, API keys, etc.)
   - Conductor doesn't provide authentication
   - Caddy just reverse proxies (no authentication middleware)
   - Can be placed behind VPN for access control

**Conductor's Role:** Infrastructure provisioning, credential generation, and configuration management. **Not** an authentication middleware layer.

#### OIDC Flow with Grafana Example

When Grafana has OIDC configured via environment variables:

**Initial Authentication:**
1. User accesses `https://grafana.example.net`
2. Caddy reverse proxies to Grafana (no authentication at proxy layer)
3. Grafana has no valid session → redirects to Authentik's authorization endpoint
4. User logs in at Authentik (username/password, 2FA, LDAP-backed email auth, etc.)
5. Authentik redirects back to Grafana's callback URL with authorization code
6. Grafana (acting as OIDC Relying Party) exchanges authorization code for tokens:
   - **Access Token** (JWT) - short-lived, proves user identity
   - **Refresh Token** - long-lived, used to get new access tokens
   - **ID Token** (JWT) - contains user claims (email, name, groups)
7. Grafana validates the tokens:
   - Verifies JWT signature against Authentik's public keys (JWKS endpoint)
   - Validates `aud` (audience) claim matches the client_id
   - Validates `iss` (issuer) claim matches Authentik's issuer URL
   - Checks token hasn't expired (`exp` claim)
8. Grafana creates encrypted session cookie for the browser
9. Grafana uses refresh token to maintain long-lived sessions

**Subsequent Requests:**
1. User makes another request to grafana.example.net
2. Browser sends Grafana's session cookie
3. Grafana validates session cookie (no call to Authentik needed)
4. If access token expired but session valid: Grafana uses refresh token to get new access token from Authentik
5. If refresh token expired: redirect to Authentik for re-authentication

**Key Points:**
- **Grafana implements full OIDC client** - not Caddy
- **Grafana manages sessions and token lifecycle** - refresh tokens, validation, etc.
- **Caddy is just a reverse proxy** - TLS termination and routing only
- **Conductor orchestrates OIDC credential generation** - calls `authentik` module's create_oidc_client function

For this to work, Grafana needs OIDC credentials and configuration:
- `GF_AUTH_GENERIC_OAUTH_ENABLED=true`
- `GF_AUTH_GENERIC_OAUTH_NAME=Authentik`
- `GF_AUTH_GENERIC_OAUTH_CLIENT_ID=grafana_abc123`
- `GF_AUTH_GENERIC_OAUTH_CLIENT_SECRET=secret_xyz789`
- `GF_AUTH_GENERIC_OAUTH_AUTH_URL=https://auth.example.net/application/o/authorize/`
- `GF_AUTH_GENERIC_OAUTH_TOKEN_URL=https://auth.example.net/application/o/token/`
- `GF_AUTH_GENERIC_OAUTH_API_URL=https://auth.example.net/application/o/userinfo/`

These credentials must be generated by the `authentik` module and securely delivered to the `grafana` module via environment variables.

### Solution: Function Call Requests in Manifest

Modules declare what functions they need to call on other modules during installation:

```yaml
# From grafana module manifest
requires_function_calls:
  # Create OIDC client for Grafana authentication
  - capability: idp
    function: create_oidc_client
    phase: configuration  # Call during configuration phase, before deployment
    parameters:
      client_name: "$self:module_id"  # "grafana"
      redirect_uris:
        - "https://$self:config.domain/login/generic_oauth"
      grant_types:
        - authorization_code
        - refresh_token
    returns:
      oidc_client_id:
        store_as: oidc_client_id
        type: string
      oidc_client_secret:
        store_as: oidc_client_secret
        type: secret  # Marks this for encryption at rest

  # Create email account for admin notifications
  - capability: idp
    function: create_email_account
    phase: configuration
    parameters:
      email: "$self:config.admin_email"
      username: "$self:config.admin_email"
      display_name: "Grafana Admin"
    returns:
      email_password:
        store_as: admin_email_password
        type: secret

lifecycle:
  on_uninstall:
    # Cleanup: revoke OIDC client
    - capability: idp
      function: revoke_oidc_client
      parameters:
        client_id: "$self:oidc_client_id"

    # Cleanup: delete email account
    - capability: idp
      function: delete_email_account
      parameters:
        email: "$self:config.admin_email"

    # Cleanup: remove DNS record
    - capability: dns_external
      function: delete_dns_record
      parameters:
        domain: "$self:config.domain"

    # Cleanup: remove reverse proxy
    - capability: web
      function: remove_site
      parameters:
        domain: "$self:config.domain"
```

**Key Points:**
- Function calls are first-class citizens (not hidden in "secrets")
- `type: secret` is metadata on returned fields that triggers encryption
- `on_uninstall` lifecycle hook ensures proper cleanup when module is removed
- Phase controls when the call happens (configuration, pre_deploy, post_deploy)

### Cross-Module Function Call Workflow

```
1. grafana module installation begins
   ↓
2. CrossModuleDataManager analyzes requires_function_calls
   ↓
3. For each function call with phase: configuration
   ↓
4. Looks up which module provides the requested capability (e.g., idp)
   - Queries capabilities table for capability_name = 'idp'
   - Finds module_id = 'authentik' (or whatever module is providing it)
   ↓
5. Extracts the functions.api_endpoint from capability data
   (e.g., http://localhost:8080 on management server)
   ↓
6. Resolves parameters (may contain $self: variables)
   ↓
7. Calls target module's API with resolved parameters
   POST http://localhost:8080/functions/create_oidc_client
   ↓
8. Module API service executes function (e.g., creates OIDC client in Authentik)
   (The API service runs on the management server and has DB access)
   ↓
9. Module API service returns data (e.g., client_id, client_secret)
   (Single call returns multiple fields)
   ↓
10. CrossModuleDataManager stores returned data
   - Fields marked type: secret are encrypted at rest
   - Fields marked type: string are stored as plaintext
   ↓
11. grafana module deployment continues with all configuration data available
12. Grafana's Ansible deploys Grafana with environment variables
    (OIDC credentials, email password, etc.)
   ↓
13. Grafana uses these credentials to authenticate users via Authentik
   ↓
14. When grafana is uninstalled, lifecycle.on_uninstall functions are called
    to clean up OIDC client, email account, DNS record, reverse proxy config
```

### Authentik Module Capability Declaration

```yaml
# From authentik module manifest
capabilities:
  provides:
    - name: idp
      version: 1.0.0

    - name: capability_functions
      version: 1.0.0
      functions:
        - name: create_oidc_client
          description: "Create OIDC client and return credentials"
          input_schema:
            type: object
            properties:
              client_name:
                type: string
              redirect_uris:
                type: array
                items:
                  type: string
              grant_types:
                type: array
          output_schema:
            type: object
            properties:
              client_id:
                type: string
              client_secret:
                type: secret  # Indicates encryption at rest required

        - name: revoke_oidc_client
          description: "Revoke OIDC client (cleanup)"
          input_schema:
            type: object
            properties:
              client_id:
                type: string
          output_schema:
            type: object
            properties:
              success:
                type: boolean

        - name: create_email_account
          description: "Create email account in Authentik"
          input_schema:
            type: object
            properties:
              email:
                type: string
              username:
                type: string
              display_name:
                type: string
          output_schema:
            type: object
            properties:
              email_password:
                type: secret

        - name: delete_email_account
          description: "Delete email account (cleanup)"
          input_schema:
            type: object
            properties:
              email:
                type: string
          output_schema:
            type: object
            properties:
              success:
                type: boolean

        - name: create_application
          description: "Create application in Authentik"
          input_schema:
            type: object
            properties:
              name:
                type: string
              slug:
                type: string
          output_schema:
            type: object
            properties:
              application_id:
                type: string

        - name: create_group
          description: "Create group in Authentik"
          input_schema:
            type: object
            properties:
              name:
                type: string
          output_schema:
            type: object
            properties:
              group_id:
                type: string
```

### Capability Functions API Architecture

The `authentik` module exposes tRPC endpoints for various functions (OIDC client creation, email account management, application management, group management, etc.).

**Module API Service Deployment:**

When a module that provides functions is installed, Conductor deploys a module API service **on the management server**:

```
┌──────────────────────────────────────────────────────────────────┐
│ Management Server (192.168.0.10)                                 │
│                                                                   │
│  ┌─────────────────────────────────────────────────────────┐    │
│  │ Conductor (Bun) (port 3000) - Unified API               │    │
│  │  /api/module/*              → Core routes               │    │
│  │  /api/trpc/*                → tRPC endpoints            │    │
│  │  /api/functions/idp/*       → Proxy to Authentik (8080)│    │
│  │  /api/functions/dns_external/* → Proxy to DNS (8081)   │    │
│  │  /api/functions/web/*       → Proxy to Web (8082)      │    │
│  │  /                          → Serve frontend (SPA)      │    │
│  └─────────────────────────────────────────────────────────┘    │
│           ↓                    ↓                    ↓            │
│  ┌──────────────────┐  ┌──────────────────┐  ┌──────────────────┐
│  │ Authentik Module │  │ DNS Module       │  │ Web Module       │
│  │ API Service      │  │ API Service      │  │ API Service      │
│  │ (port 8080)      │  │ (port 8081)      │  │ (port 8082)      │
│  │ - tRPC router    │  │ - tRPC router    │  │ - tRPC router    │
│  │ - DB access ✓    │  │ - DB access ✓    │  │ - DB access ✓    │
│  └──────────────────┘  └──────────────────┘  └──────────────────┘
│           ↓                        ↓                    ↓         │
│  Calls Authentik API     Calls DNS API        Updates Caddy      │
└───────────────────────────────────────────────────────────────────┘
                 ↓                        ↓                ↓
   ┌──────────────────────┐  ┌──────────────────────┐  ┌──────────┐
   │ Authentik Container  │  │ DNS Container        │  │ Caddy    │
   │ (10.0.30.10)         │  │ (10.0.10.10)         │  │ (mgmt)   │
   │ - Authentik app      │  │ - Knot/Unbound       │  │ - Serves │
   │ - REST API           │  │ - Management API     │  │   apps   │
   └──────────────────────┘  └──────────────────────┘  └──────────┘
```

**Key Points:**
- Module API services run **on the management server**, not in target containers
- They have direct access to Conductor's database
- Conductor assigns ports automatically (8080, 8081, 8082, etc.)
- **Conductor (Bun) proxies all module APIs** under `/api/functions/<capability>/*`
- Conductor also serves the frontend (SPA) from `/`
- No CORS issues - unified API surface at `http://mgmt-server:3000/api/*`
- Caddy still used for serving deployed web applications (e.g., Grafana), not for Conductor's API

**Module API Service Code:**

```typescript
// modules/authentik/api/functions.ts

import { z } from 'zod';
import { router, publicProcedure } from './trpc';
import { AuthentikAPI } from './authentik_api';

export const functionsRouter = router({
  create_oidc_client: publicProcedure
    .input(z.object({
      client_name: z.string(),
      redirect_uris: z.array(z.string()),
      grant_types: z.array(z.string()),
    }))
    .mutation(async ({ input }) => {
      // IDEMPOTENCY: Check if client already exists in our database
      const existing = await db.query.oidc_clients.findFirst({
        where: eq(oidc_clients.client_name, input.client_name)
      });

      if (existing) {
        // Return existing credentials
        return {
          client_id: existing.client_id,
          client_secret: existing.client_secret,
        };
      }

      // Create new client in Authentik
      const authentik = new AuthentikAPI();
      const client = await authentik.createOAuthProvider({
        name: input.client_name,
        redirect_uris: input.redirect_uris,
        authorization_flow: 'default-provider-authorization-implicit-consent',
      });

      // Store in database for idempotency
      await db.insert(oidc_clients).values({
        client_name: input.client_name,
        client_id: client.client_id,
        client_secret: client.client_secret,
        redirect_uris: JSON.stringify(input.redirect_uris),
        authentik_provider_id: client.provider_id,
        created_at: new Date(),
      });

      return {
        client_id: client.client_id,
        client_secret: client.client_secret,
      };
    }),
});
```

### CrossModuleDataManager - Orchestrating Function Calls

The `CrossModuleDataManager` service orchestrates function calls between modules and manages the returned data (encrypting sensitive fields, storing configuration):

```typescript
// backend/src/services/CrossModuleDataManager.ts

async processFunctionCalls(moduleId: string, phase: 'configuration' | 'pre_deploy' | 'post_deploy'): Promise<void> {
  const module = await this.db.query.modules.findFirst({
    where: eq(modules.id, moduleId)
  });

  const manifest = module.manifest;
  const functionCalls = manifest.requires_function_calls?.filter(fc => fc.phase === phase) || [];

  for (const call of functionCalls) {
    await this.executeFunctionCall(moduleId, call);
  }
}

private async executeFunctionCall(
  sourceModuleId: string,
  call: FunctionCallSpec
): Promise<void> {
  const capabilityName = call.capability;  // e.g., 'idp'
  const functionName = call.function;

  // Look up which module provides this capability
  const capability = await this.db.query.capabilities.findFirst({
    where: eq(capabilities.capability_name, capabilityName)
  });

  if (!capability) {
    throw new Error(
      `No module provides capability: ${capabilityName}`
    );
  }

  const targetModuleId = capability.module_id;

  // Check if target module is installed and deployed
  const targetInstall = await this.db.query.module_installations.findFirst({
    where: eq(module_installations.module_id, targetModuleId)
  });

  if (!targetInstall || targetInstall.state !== 'installed') {
    throw new Error(
      `Module ${targetModuleId} providing ${capabilityName} is not available`
    );
  }

  // Extract functions.api_endpoint from capability data
  const capabilityData = capability.capability_data;
  if (!capabilityData.functions || !capabilityData.functions.api_endpoint) {
    throw new Error(
      `Capability ${capabilityName} does not provide functions API`
    );
  }

  const apiEndpoint = capabilityData.functions.api_endpoint;

  // Resolve parameters (may contain variables like $self:config.domain)
  const resolvedParams = await this.variableResolver.resolveObject(
    sourceModuleId,
    call.parameters
  );

  // Call target module's function API
  const apiEndpoint = capability.capability_data.api_endpoint;

  const response = await fetch(`${apiEndpoint}/functions/${functionName}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Conductor-Auth': await this.getInternalAuthToken(),
    },
    body: JSON.stringify(resolvedParams),
  });

  if (!response.ok) {
    throw new Error(`Function call failed: ${functionName} on ${targetModuleId}: ${response.statusText}`);
  }

  const result = await response.json();

  // Store returned data based on type annotations
  for (const [fieldName, fieldSpec] of Object.entries(call.returns)) {
    const value = result[fieldName];

    if (fieldSpec.type === 'secret') {
      // Encrypt and store as secret
      await this.storeSecret(sourceModuleId, fieldSpec.store_as, value);
    } else {
      // Store as regular configuration data
      await this.storeConfigData(sourceModuleId, fieldSpec.store_as, value);
    }
  }

  // Track the function call for cleanup during uninstall
  await this.db.insert(module_function_calls).values({
    source_module_id: sourceModuleId,
    target_module_id: targetModuleId,
    function_name: functionName,
    parameters: JSON.stringify(resolvedParams),
    result: JSON.stringify(result),
    created_at: new Date(),
  });
}
```

### Module Lifecycle Management - Cleanup on Uninstall

When modules are uninstalled, the `lifecycle.on_uninstall` functions must be called to clean up cross-module state:

```typescript
async uninstallModule(moduleId: string): Promise<void> {
  const module = await this.db.query.modules.findFirst({
    where: eq(modules.id, moduleId)
  });

  const manifest = module.manifest;
  const cleanupFunctions = manifest.lifecycle?.on_uninstall || [];

  // Execute cleanup functions in order
  for (const cleanup of cleanupFunctions) {
    await this.executeCleanupFunction(moduleId, cleanup);
  }

  // Delete module's own data
  await this.db.delete(secrets).where(eq(secrets.module_id, moduleId));
  await this.db.delete(module_config_data).where(eq(module_config_data.module_id, moduleId));
  await this.db.delete(module_function_calls).where(eq(module_function_calls.source_module_id, moduleId));

  // Delete module installation record
  await this.db.delete(module_installations).where(eq(module_installations.module_id, moduleId));
}

private async executeCleanupFunction(
  sourceModuleId: string,
  cleanup: CleanupFunctionSpec
): Promise<void> {
  const targetModuleId = cleanup.module;
  const functionName = cleanup.function;

  // Check if target module still exists
  const targetInstall = await this.db.query.module_installations.findFirst({
    where: eq(module_installations.module_id, targetModuleId)
  });

  if (!targetInstall || targetInstall.state !== 'installed') {
    // Target module already gone, skip cleanup
    console.warn(`Cleanup target ${targetModuleId} not available, skipping ${functionName}`);
    return;
  }

  // Get target module's API endpoint
  const capability = await this.db.query.capabilities.findFirst({
    where: and(
      eq(capabilities.module_id, targetModuleId),
      eq(capabilities.capability_name, 'capability_functions')
    )
  });

  if (!capability) {
    console.warn(`Module ${targetModuleId} does not provide capability_functions, skipping cleanup`);
    return;
  }

  // Resolve parameters (may reference $self: variables from module being uninstalled)
  const resolvedParams = await this.variableResolver.resolveObject(
    sourceModuleId,
    cleanup.parameters
  );

  // Call cleanup function
  const apiEndpoint = capability.capability_data.api_endpoint;

  const response = await fetch(`${apiEndpoint}/functions/${functionName}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Conductor-Auth': await this.getInternalAuthToken(),
    },
    body: JSON.stringify(resolvedParams),
  });

  if (!response.ok) {
    console.error(`Cleanup function failed: ${functionName} on ${targetModuleId}: ${response.statusText}`);
    // Continue with other cleanup operations even if one fails
  }
}
```


## 7. Installing grafana Module (Complete Walkthrough)

Now that `knot-external`, `caddy`, and `authentik` are deployed, let's walk through how an application module with native OIDC support (`grafana`) installation works. This demonstrates the complete cross-module function call pattern and configuration data propagation.

### Step 1-3: Import, Validate, Install

Same process as `dns-external`.

### Step 2a: Prerequisites Check

```typescript
const prereqCheck = await moduleManager.checkPrerequisites('grafana');

// Returns:
{
  ready: true,
  satisfied: [
    {
      capability: 'dns_external',
      provided_by: 'knot-external',
      version: '1.0.0'
    },
    {
      capability: 'web',
      provided_by: 'caddy',
      version: '1.0.0'
    },
    {
      capability: 'idp',
      provided_by: 'authentik',
      version: '1.0.0'
    }
  ]
}
```

The `grafana` module requires `dns`, `web`, and `idp` capabilities. ✅

### Step 4-6: User Interview and Configuration

User provides:
- Domain name: `grafana.example.net`
- Admin email: `admin@example.net`

**Cross-module function calls happen during configuration phase:**

```typescript
// grafana module needs configuration data from other modules
await crossModuleDataManager.processFunctionCalls('grafana', 'configuration');

// This executes the requires_function_calls from grafana manifest:

// 1. Create OIDC client
// POST https://10.0.30.10:8080/functions/create_oidc_client
// Body: {
//   client_name: "grafana",
//   redirect_uris: ["https://grafana.example.net/login/generic_oauth"],
//   grant_types: ["authorization_code", "refresh_token"]
// }
// Returns: {
//   client_id: "grafana_abc123",
//   client_secret: "secret_xyz789"  // type: secret → encrypted at rest
// }

// 2. Create email account
// POST https://10.0.30.10:8080/functions/create_email_account
// Body: {
//   email: "admin@example.net",
//   username: "admin@example.net",
//   display_name: "Grafana Admin"
// }
// Returns: {
//   email_password: "generated_secure_password"  // type: secret → encrypted at rest
// }

// All returned data stored in database:
// - oidc_client_id: "grafana_abc123" (plaintext)
// - oidc_client_secret: "secret_xyz789" (encrypted)
// - admin_email_password: "generated_secure_password" (encrypted)
```

**Key Points:**
- Multiple function calls can happen in sequence
- Some returned fields are marked `type: secret` and get encrypted
- Other fields are stored as plaintext
- Function calls are tracked for cleanup during uninstall

### Step 7-10: Terraform, Ansible, Deployment

Terraform creates LXC container in App VLAN (10.0.20.0/24).

Ansible performs two configurations:

**1. Grafana application with OIDC:**

The Ansible playbook deploys Grafana with environment variables configured for OIDC authentication. Variables come from Ansible inventory (host_vars, group_vars, secrets.yml).

**Note:** `docker_container` is an Ansible module that manages Docker containers. Ansible executes this playbook on the target host (the LXC container), which must have Docker installed. The module handles pulling the image, creating the container, and managing its lifecycle.

```yaml
# From grafana module's ansible/roles/grafana/tasks/main.yml
- name: Deploy Grafana with OIDC configuration
  docker_container:
    name: grafana
    image: grafana/grafana:latest
    ports:
      - "3000:3000"
    env:
      # Basic Grafana config (from host_vars)
      GF_SERVER_ROOT_URL: "https://{{ domain }}"
      GF_SERVER_DOMAIN: "{{ domain }}"

      # OIDC Authentication - credentials from inventory
      GF_AUTH_GENERIC_OAUTH_ENABLED: "true"
      GF_AUTH_GENERIC_OAUTH_NAME: "Authentik"
      GF_AUTH_GENERIC_OAUTH_CLIENT_ID: "{{ oidc_client_id }}"          # From secrets.yml
      GF_AUTH_GENERIC_OAUTH_CLIENT_SECRET: "{{ oidc_client_secret }}"  # From secrets.yml
      GF_AUTH_GENERIC_OAUTH_SCOPES: "openid email profile groups"
      GF_AUTH_GENERIC_OAUTH_AUTH_URL: "{{ oidc_issuer_url }}/application/o/authorize/"      # From host_vars
      GF_AUTH_GENERIC_OAUTH_TOKEN_URL: "{{ oidc_issuer_url }}/application/o/token/"        # From host_vars
      GF_AUTH_GENERIC_OAUTH_API_URL: "{{ oidc_issuer_url }}/application/o/userinfo/"       # From host_vars
      GF_AUTH_GENERIC_OAUTH_ALLOW_SIGN_UP: "true"
      GF_AUTH_GENERIC_OAUTH_AUTO_LOGIN: "false"

      # Role mapping from OIDC groups
      GF_AUTH_GENERIC_OAUTH_ROLE_ATTRIBUTE_PATH: "contains(groups[*], 'grafana-admins') && 'Admin' || 'Viewer'"
```

**Conductor generates inventory files** with resolved cross-module values:
```yaml
# inventory/host_vars/grafana-01.yml
domain: grafana.example.net
oidc_issuer_url: https://auth.example.net  # Resolved from idp module capability

# inventory/secrets.yml (Ansible Vault encrypted)
oidc_client_id: grafana_abc123               # Obtained from idp module function call
oidc_client_secret: secret_xyz789            # Obtained from idp module function call
```

**At runtime**, Ansible resolves all `{{ variable }}` references from inventory:
```bash
GF_SERVER_ROOT_URL=https://grafana.example.net
GF_AUTH_GENERIC_OAUTH_CLIENT_ID=grafana_abc123
GF_AUTH_GENERIC_OAUTH_CLIENT_SECRET=secret_xyz789
GF_AUTH_GENERIC_OAUTH_AUTH_URL=https://auth.example.net/application/o/authorize/
GF_AUTH_GENERIC_OAUTH_TOKEN_URL=https://auth.example.net/application/o/token/
GF_AUTH_GENERIC_OAUTH_API_URL=https://auth.example.net/application/o/userinfo/
```

**2. Caddy reverse proxy (via web capability):**

Grafana's Ansible calls the `web` module's API to register a simple reverse proxy:
```typescript
// Grafana's Ansible calls web module API
POST $capability:web.api.endpoint/sites
{
  domain: "grafana.example.net",
  backend: "http://10.0.20.25:3000"  // Grafana container IP
}
```

Caddy (web module) generates this simple Caddyfile configuration:
```caddyfile
grafana.example.net {
  reverse_proxy 10.0.20.25:3000
}
```

**Key Points:**
- **Grafana implements OIDC client** - handles full authentication flow
- **Grafana manages sessions** - uses refresh tokens for long-lived sessions
- **Caddy is just a reverse proxy** - TLS termination and routing only
- **All credentials passed via environment variables** - secure, templated by Conductor

All variables resolved before Ansible runs.

### Step 11-13: Health Checks, Hooks, Events

Grafana starts, health checks pass, post-install hooks:
- Register DNS records via `dns-external` API (grafana.example.net → Caddy IP)
- Verify Grafana UI is accessible
- Verify OIDC flow works (test authentication against Authentik)
- Register with monitoring system

Event dispatched: `module.installed` with data about `grafana` module.

## 8. Installing authentik Module (Brief Overview)

### Prerequisites

`authentik` module requires:
- `dns_external` capability (provided by `knot-external`) ✅
- `web` capability (provided by `caddy`) ✅ (for reverse proxy)

### Capability Registration

After deployment, `authentik` registers the IDP capability, which includes both OIDC data and the functions it provides:

```typescript
// IDP capability - includes both data and functions
await moduleManager.registerCapability('authentik', 'idp', {
  name: 'idp',
  version: '1.0.0',
  oidc: {
    issuer_url: 'https://auth.example.net'
    // Other OIDC endpoints can be discovered via /.well-known/openid-configuration
  },
  functions: {
    api_endpoint: 'http://localhost:8080',  // Module API service on management server
    available_functions: [
      'create_oidc_client',
      'revoke_oidc_client',
      'create_email_account',
      'delete_email_account',
      'rotate_client_secret',
      'create_application',
      'create_group',
      'create_outpost'
    ]
  }
});
```

This registration data is validated against `schemas/capabilities/idp-v1.0.0.json`, which requires the `functions` object with `api_endpoint` and `available_functions` array containing the required function names.

### Module API Service Deployment

When the `authentik` module is installed, Conductor also deploys its API service on the management server:

**Step 1: Extract API Service Files**

The module directory contains:
```
modules/authentik/
├── api/
│   ├── functions.ts      # tRPC router with function implementations
│   ├── server.ts          # HTTP server entry point
│   └── package.json       # Dependencies
```

**Step 2: Conductor Assigns Port**

Conductor maintains a registry of ports assigned to module API services:
- First module with functions: 8080
- Second module with functions: 8081
- etc.

**Step 3: Start API Service**

Conductor starts the API service as a systemd service:
```bash
# /etc/systemd/system/conductor-module-authentik-api.service
[Unit]
Description=Conductor Module API: authentik
After=network.target

[Service]
Type=simple
User=conductor
WorkingDirectory=/data/modules/authentik/api
ExecStart=/usr/bin/bun run server.ts
Environment="PORT=8080"
Environment="DATABASE_URL=/data/conductor.db"
Restart=always

[Install]
WantedBy=multi-user.target
```

**Step 4: Register Module API Route**

Conductor registers the module API's internal route in its routing table:
```typescript
// Conductor internally registers the route
conductor.registerModuleAPI({
  capability: 'idp',
  moduleId: 'authentik',
  port: 8080,
  basePath: '/api/functions/idp'
});
```

When a request comes to `/api/functions/idp/*`, Conductor proxies it to `localhost:8080`.

**When Module is Uninstalled:**
1. Stop the API service systemd unit
2. Remove the systemd service file
3. Unregister the route from Conductor's routing table
4. Delete module files from `/data/modules/<module_id>/`

## 9. Data Storage Locations

**Persistent Storage (Database)**:
- Module metadata: `modules` table
- Installation state: `module_installations` table
- User configuration: `module_installations.user_config` (JSON)
- Resolved variables: `module_installations.resolved_variables` (JSON)
- Secrets (encrypted): `secrets` table
- Capabilities: `capabilities` table
- Health check status: `health_checks` table
- Deployment history: `deployments` table

**Filesystem Storage (Platform-Specific)**:

Conductor uses platform-specific defaults for data storage, supporting the "ejector button" scenario where users can manage generated configs directly.

| Platform | Module Files | Master Key | Rationale |
|----------|-------------|------------|-----------|
| **Linux** | `/var/lib/conductor/modules/<module_id>/` | `/var/lib/conductor/master.key` | Standard FHS location for application state. Survives reboots. |
| **macOS** | `~/Library/Application Support/conductor/modules/<module_id>/` | `~/Library/Application Support/conductor/master.key` | Standard macOS application data location. User-owned (no sudo). |
| **Development** | `./conductor-data/modules/<module_id>/` | `./conductor-data/master.key` | Relative to current directory when `ENVIRONMENT=dev`. |

**Environment Variable Overrides**:
- `CONDUCTOR_DATA_DIR` - Override base data directory (explicit override)
- `CONDUCTOR_MASTER_KEY_PATH` - Override master key file location
- `ENVIRONMENT=dev` - Enable development mode (uses `./conductor-data/`)

**Generated Files** (within module directory):
- Generated Terraform: `<module_dir>/generated/terraform/`
- Generated Ansible: `<module_dir>/generated/ansible/`
  - Playbook: `playbook.yml`
  - Inventory: `inventory.yml` (with host variables)
  - Encrypted secrets: `secrets.yml` (Ansible Vault encrypted)
- Terraform state: `<module_dir>/generated/terraform/terraform.tfstate`
- Build artifacts: `<module_dir>/build/`

**Target Systems (LXC Containers)**:
- Application configs: `/etc/conductor/<module_id>/`
- Service files: `/etc/systemd/system/conductor-<module_id>.service`
- Application data: `/var/lib/<service_name>/`
- Logs: `/var/log/<service_name>/`

**Why Platform-Specific Paths?**
- **Persistent**: Survives reboots and /tmp cleanup
- **Standard**: Follows platform conventions (FHS on Linux, Apple guidelines on macOS)
- **Ejector Button**: Users can manage files directly after Conductor setup
- **Development-Friendly**: Local `./conductor-data/` requires no special permissions
- **Transparent**: Admin can inspect configs at well-known locations

### 9.1 Terraform Secrets Management

Terraform configurations use **environment variables** for secrets instead of plaintext values in generated files.

**Pattern: TF_VAR_* Environment Variables**

Generated `variables.tf`:
```hcl
variable "proxmox_api_token" {
  type      = string
  sensitive = true
  description = "Proxmox API token for authentication"
}

variable "db_password" {
  type      = string
  sensitive = true
  description = "Database password"
}
```

Generated `main.tf`:
```hcl
provider "proxmox" {
  pm_api_url   = "https://proxmox.example.com:8006/api2/json"
  pm_api_token = var.proxmox_api_token  # No plaintext secret
}

resource "lxc_container" "app" {
  # ...
  environment = {
    DB_PASSWORD = var.db_password  # No plaintext secret
  }
}
```

**Conductor Execution**:
```typescript
// When running terraform apply, Conductor injects secrets as env vars
const secrets = await getModuleSecrets(moduleId);
const env = {
  ...process.env,
  TF_VAR_proxmox_api_token: secrets.proxmox_api_token,
  TF_VAR_db_password: secrets.db_password,
};

await exec('terraform apply', { env, cwd: terraformDir });
```

**Benefits**:
- **No Plaintext**: Generated `.tf` files contain no secrets
- **Ejector Button**: Users can manage secrets externally after Conductor setup
- **Standard Pattern**: Uses Terraform's built-in variable system
- **Clean Separation**: Configuration vs secrets clearly separated

**Security Note**: After ejector button, users manage secrets via:
- Terraform Cloud workspace variables
- Environment variable files (`.env` with proper permissions)
- External secret stores (HashiCorp Vault, AWS Secrets Manager)

### 9.2 Ansible Inventory Generation

Conductor generates a complete Ansible inventory structure matching reference implementation patterns. All variables are resolved at Ansible runtime from inventory files.

**Generated Inventory Structure**:
```
ansible/
├── inventory/
│   ├── hosts.ini                 # Host definitions and groups
│   ├── group_vars/
│   │   └── all.yml              # System-wide variables
│   ├── host_vars/
│   │   └── <hostname>.yml       # Host-specific variables
│   └── secrets.yml              # Ansible Vault encrypted secrets
├── playbook.yml                  # Main playbook
└── roles/                        # Module-specific roles
```

**Example: hosts.ini**
```ini
[homebridge]
iot ansible_host=192.168.0.110 ansible_user=root

[dns_servers]
dns-ext ansible_host=192.0.2.20 ansible_user=root

[all:vars]
ansible_python_interpreter=/usr/bin/python3
```

**Example: group_vars/all.yml** (System Configuration)
```yaml
---
# System-wide variables available to all hosts
dns_primary: 192.168.0.1
dns_fallback: "8.8.8.8 1.1.1.1"
routing_internal_gateway: 192.168.0.254
```

**Example: host_vars/dns-ext.yml** (Module Configuration)
```yaml
---
# Host-specific variables for dns-ext
primary_domain: example.net
vps_ip: 192.0.2.20
tunnel_type: wireguard

# Arrays supported!
zone_records:
  - name: "ns1"
    type: "A"
    value: "192.0.2.20"
  - name: "www"
    type: "CNAME"
    value: "example.net"

# Nested objects supported!
wireguard_config:
  listen_port: 51821
  tunnel_ip: 10.255.254.2/30
  allowed_ips:
    - 10.255.254.1/32
    - 10.0.10.0/24
```

**Example: secrets.yml** (Ansible Vault Encrypted)
```yaml
$ANSIBLE_VAULT;1.1;AES256
66386439653966636433623238613161613833373836303039613366663934646561356564633037
[... encrypted content contains secrets like wireguard_private_key, api_keys, etc ...]
```

**Ansible Template Usage**:
```yaml
# roles/dns_server/tasks/main.yml
- name: Configure systemd-resolved
  ansible.builtin.copy:
    content: |
      [Resolve]
      DNS={{ dns_primary }}
      FallbackDNS={{ dns_fallback }}
      Gateway={{ routing_internal_gateway }}
    dest: /etc/systemd/resolved.conf

- name: Generate zone file
  ansible.builtin.template:
    src: zonefile.j2
    dest: "/etc/knot/zones/{{ primary_domain }}.zone"

# templates/zonefile.j2
$ORIGIN {{ primary_domain }}.
$TTL 300

{% for record in zone_records %}
{{ record.name }}  IN {{ record.type }}  {{ record.value }}
{% endfor %}

# wireguard configuration using nested object
[Interface]
ListenPort = {{ wireguard_config.listen_port }}
Address = {{ wireguard_config.tunnel_ip }}
PrivateKey = {{ wireguard_private_key }}  # From secrets.yml
```

**Conductor's Generation Process**:
1. Query module configuration and system configuration from database
2. Resolve cross-module references (e.g., query dns-external module for IP)
3. Generate `inventory/hosts.ini` with host definitions
4. Generate `inventory/group_vars/all.yml` with system configuration
5. Generate `inventory/host_vars/<hostname>.yml` with module configuration
6. Generate `inventory/secrets.yml` encrypted with Ansible Vault
7. Copy module templates as-is (no variable resolution by Conductor)

**Benefits**:
- **Full YAML support**: Arrays, objects, nested structures work naturally
- **Ansible facts**: `{{ ansible_default_ipv4.address }}`, `{{ ansible_facts }}`
- **Conditionals**: `when: ssl_enabled == true`
- **Loops**: `{% for item in zone_records %}`
- **Cross-host references**: `{{ hostvars['dns-primary'].ip_address }}`
- **Standard debugging**: Users can inspect inventory files directly
- **Ejector button ready**: Users can edit inventory and encrypted secrets manually

### 9.3 Template Resolution Strategies

Conductor uses different strategies for Ansible vs Terraform to respect each tool's capabilities.

**Ansible: Inventory-Based Runtime Resolution**

Ansible has native Jinja2 support, inventory variables, and Vault encryption. Conductor generates inventory files; Ansible resolves variables at runtime.

**Conductor's Generation Process**:
```typescript
// Conductor resolves cross-module references
const dnsServerIp = await queryCapability('dns_external', 'server.ip.primary');
const systemDns = await getSystemConfig('dns.primary');

// Generate inventory files with resolved values
await generateHostVars('web-01', {
  backend_server_ip: dnsServerIp,      // Cross-module reference resolved
  domain: moduleConfig.domain,          // Module config
  ssl_enabled: moduleConfig.ssl_enabled
});

await generateGroupVars({
  dns_primary: systemDns,               // System config
  dns_fallback: '8.8.8.8 1.1.1.1'
});

await generateSecrets({
  oidc_client_secret: encryptedSecret   // Encrypted with Ansible Vault
});
```

**Generated Ansible Files** (no Conductor variables, pure Ansible):
```yaml
# inventory/host_vars/web-01.yml
backend_server_ip: 10.0.20.15
domain: example.net
ssl_enabled: true

# inventory/group_vars/all.yml
dns_primary: 192.168.0.1
dns_fallback: "8.8.8.8 1.1.1.1"

# roles/web_server/templates/nginx.conf.j2
server {
  server_name {{ domain }};           # Ansible resolves from host_vars
  resolver {{ dns_primary }};         # Ansible resolves from group_vars

  location / {
    proxy_pass http://{{ backend_server_ip }}:8080;
  }
}
```

**Ansible Runtime Resolution**:
- Ansible loads inventory (hosts.ini, host_vars/, group_vars/)
- Ansible decrypts secrets.yml with vault password
- Ansible renders templates using Jinja2 with all variables available
- Result: Configuration files deployed to target hosts

**Terraform: Generation-Time Resolution**

Terraform has no native secret management or inventory system. Conductor resolves all variables at generation time and uses environment variables for secrets.

**Conductor's Generation Process**:
```typescript
// Resolve all variables (same as Ansible)
const dnsServerIp = await queryCapability('dns_external', 'server.ip.primary');
const hostname = moduleConfig.hostname;

// Generate Terraform with resolved values directly in HCL
await generateTerraform(`
resource "lxc_container" "dns" {
  hostname = "${hostname}"              # Directly injected
  ip_address = "${dnsServerIp}"         # Directly injected

  environment = {
    API_KEY = var.api_key               # Secret via TF_VAR_api_key env var
  }
}
`);
```

**Generated Terraform**:
```hcl
# main.tf (fully resolved, no Conductor variables)
resource "lxc_container" "dns" {
  hostname = "myhost"
  ip_address = "192.168.1.10"

  environment = {
    API_KEY = var.api_key  # Variable, value from TF_VAR_api_key env var
  }
}
```

**Why Different Strategies?**

| Aspect | Ansible | Terraform |
|--------|---------|-----------|
| **Variable Storage** | Inventory files (host_vars, group_vars) | Generated directly in HCL |
| **Secret Management** | Ansible Vault (built-in) | Environment variables (TF_VAR_*) |
| **Variable Resolution** | Runtime (Ansible Jinja2 + inventory) | Generation time (Conductor) |
| **Complex Data Types** | Arrays, objects, nested structures | Primitives only |
| **Why This Approach** | Leverage Ansible's powerful variable system | No native secret/inventory management |

**Security Implications**:
- **Ansible**: Secrets encrypted in `secrets.yml` (Ansible Vault), decrypted at runtime
- **Terraform**: Secrets never in files, passed via environment variables (TF_VAR_*) at runtime

**Ejector Button Support**:
- **Ansible**: Users can edit inventory and encrypted secrets directly with standard Ansible tools
- **Terraform**: Users can manage secrets via external systems (Terraform Cloud, env files, Vault)

## 10. State Machine Details

Each installation tracks detailed state:

```typescript
type InstallationState =
  | 'imported'
  | 'validated'
  | 'install_requested'
  | 'waiting_for_prerequisites'
  | 'configured'
  | 'generating'
  | 'building'
  | 'deploying_terraform'
  | 'deploying_ansible'
  | 'health_checking'
  | 'post_install_hooks'
  | 'installed'
  | 'uninstalling'
  | 'uninstalled';
```

State transitions are tracked with timestamps for audit trail:

```typescript
interface StateTransition {
  from_state: InstallationState;
  to_state: InstallationState;
  timestamp: Date;
  reason?: string;
  triggered_by: 'user' | 'system' | 'module_event';
}
```

## 11. Validating Modules with E2E Tests

The E2E test environment simulates a complete network topology -- ISP router, DNS hierarchy, ACME certificate authority, firewalls, and internal VLANs -- so modules can be tested through their full deployment lifecycle, not just unit-tested in isolation.

### What E2E Tests Validate

E2E tests exercise the complete module lifecycle in a realistic network:

1. **Import** - Module manifest parsing and validation
2. **Configure** - Variable resolution, IPAM allocation, infrastructure selection
3. **Deploy** - Terraform provisioning + Ansible configuration (for infrastructure modules)
4. **Hooks** - validate_config, on_install, health_check execution
5. **Cross-module coordination** - Capability function calls between modules (e.g., caddy calling namecheap's register_host)

### Testing by Module Category

| Category | What E2E validates | Example |
|---|---|---|
| **Full Infrastructure** | Terraform + Ansible + hooks + health checks | caddy: container created, Caddy running, DNS registered |
| **Earmarked Machine** | Hook execution against real machine | iptables: SSH access, NAT rules applied |
| **External Service** | API validation + capability functions | namecheap: DDNS credential validation, host registration |

### E2E Environment Architecture

The test environment runs entirely in Docker, simulating:
- **ISP router** with NAT and port forwarding
- **Recursive DNS** hierarchy (root, TLD, authoritative)
- **ACME server** (Pebble) for certificate issuance
- **Internal network** with VLAN segmentation
- **Conductor management server** running the full CLI

Tests use the `NetworkHandle` API to interact with containers and verify network-level behavior (DNS resolution, HTTP connectivity, certificate validity).

**For environment setup, test APIs, and network architecture, see [`conductor/e2e/README.md`](../conductor/e2e/README.md).**

## Summary

This document has walked through the complete lifecycle of module installation using `dns-external` as a detailed example. We covered:

1. **File Structure**: Module layout across three categories (full infrastructure, earmarked machine, external service)
2. **System Architecture**: Management server components and database schema (including infrastructure tables)
3. **Infrastructure Selection**: How Conductor chooses between container services and machine pool
4. **State Machine**: Detailed states and transitions during installation
5. **Installation Lifecycle**: 14 steps from import to post-install hooks
6. **Variable Resolution**: Complete framework for resolving `$capability:`, `$secret:`, `$self:`, `$system:` variables
7. **Cross-Module Function Calls**: How modules call functions on other modules to get configuration data
8. **Lifecycle Hooks**: Five hook types (validate_config, container_created, on_install, on_uninstall, health_check) plus capability function hooks
9. **Multi-Module Scenarios**: How `grafana` gets OIDC credentials and email accounts from `authentik`
10. **E2E Validation**: How modules are tested end-to-end in a simulated network environment

The key innovations in this design:

- **Infrastructure agnostic**: Supports multiple container services (Proxmox, Digital Ocean, AWS) and machine pool
- **Three module categories**: Full infrastructure, earmarked machine, and external service modules
- **Automatic infrastructure selection**: Prefers container services, falls back to machine pool, fails explicitly
- **Branching deployment paths**: Container services use Terraform + Ansible; machine pool uses Ansible only
- **Framework resolves ALL variables**: Modules never handle variable resolution themselves
- **Security-first**: Modules cannot execute arbitrary code on management server
- **Transparent configs**: Everything lives in standard filesystem locations
- **Capability-based dependencies**: Modules depend on capabilities, not specific implementations
- **Cross-module function calls**: Modules can call functions on other modules to request configuration data
- **Type-based encryption**: Fields marked `type: secret` are automatically encrypted at rest
- **Complete hook system**: Five lifecycle hooks plus capability function hooks for cross-module coordination
- **E2E test validation**: Full network simulation for testing complete module deployment lifecycle
- **Complete audit trail**: Every state transition and deployment logged

Next steps: Apply this same detailed treatment to the other top 5 technical design areas (bootstrap sequencing, security model, health monitoring).

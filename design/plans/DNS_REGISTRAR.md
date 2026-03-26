 DNS Registrar Plugin Design

## Context

Currently, DNS configuration requires manual intervention at the domain registrar level. When deploying the `dns-external` plugin (Knot DNS server), ACME DNS-01 challenges fail because:

1. ✅ Caddy successfully adds TXT records to Knot DNS (via RFC2136 TSIG)
2. ✅ Knot DNS accepts updates and stores records
3. ❌ Let's Encrypt queries the **registrar's nameservers** (not our Knot DNS)
4. ❌ Challenge fails: "timed out waiting for record to fully propagate"

**Root Cause:** Domain nameserver (NS) records at the registrar still point to:
```
dns1.registrar-servers.com
dns2.registrar-servers.com
```

**Required Fix:** Update registrar NS records to point to our Knot DNS:
```
ns1.iamtheinternet.org → 192.0.2.30
```

**Current Workaround:** Manual registrar configuration (breaks automation goals)

## User's Vision

Fully automated DNS infrastructure deployment:
1. Deploy `namecheap` plugin (configures registrar API credentials)
2. Deploy `dns-external` plugin (Knot DNS server)
3. `dns-external` automatically updates registrar NS records via `dns-registrar` capability
4. ACME DNS-01 challenges work immediately after DNS propagation
5. No manual registrar configuration required

## Design Decisions

### 1. Plugin Lifecycle Hooks

**Problem:** Namecheap API requires API keys that can only be created through web UI, and requires IP whitelisting that we don't know until VPS is created.

**Solution:** Plugin lifecycle hooks allow plugins to execute custom logic at deployment milestones.

**Hook Definition:**
```yaml
# manifest.yml
hooks:
  container_created:
    script: ./scripts/setup_api_access.js
    timeout: 120000  # 2 minutes
    inputs:
      - vps_ip
    outputs:
      - api_key
```

**Hook Execution:**
- Runs in standardized Node.js environment
- Has access to Playwright for web automation
- Can log progress back to user
- Returns structured data (outputs)
- Conductor enforces timeouts

**Example Hook:**
```javascript
// namecheap/scripts/setup_api_access.js
import { chromium } from 'playwright';

export default async function setupApiAccess({
  vps_ip,
  config,    // Plugin config (username, etc.)
  secrets,   // Plugin secrets (password)
  logger     // Log back to Conductor
}) {
  logger.info('Logging into Namecheap...');

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  // Login
  await page.goto('https://ap.www.namecheap.com/');
  await page.fill('#username', config.username);
  await page.fill('#password', secrets.password);
  await page.click('#signin');

  logger.info('Creating API key...');

  // Navigate to API settings
  await page.goto('https://ap.www.namecheap.com/settings/tools/apiaccess/');

  // Check if key already exists
  const existingKey = await page.$(`[data-key-name="conductor-dns-external"]`);
  if (existingKey) {
    logger.info('API key already exists, reusing');
    const apiKey = await page.$eval('#api-key-value', el => el.value);
    await browser.close();
    return { api_key: apiKey };
  }

  // Create new API key
  await page.click('#create-api-key');
  await page.fill('#api-key-name', 'conductor-dns-external');
  const apiKey = await page.$eval('#api-key-value', el => el.value);

  logger.info('Whitelisting VPS IP...');

  // Whitelist IP
  await page.goto('https://ap.www.namecheap.com/settings/tools/apiaccess/whitelisted-ips');
  await page.click('#add-ip');
  await page.fill('#ip-address', vps_ip);
  await page.click('#save');

  await browser.close();

  logger.success(`API configured: key created, IP ${vps_ip} whitelisted`);

  return { api_key: apiKey };
}
```

**Deployment Flow with Hooks:**
```
1. Import/Configure namecheap (username, password, domains)
2. Deploy dns-external:
   a. Generate Terraform
   b. Execute Terraform → VPS created
   c. [HOOK] container_created → namecheap
      - Login to Namecheap
      - Create/reuse API key
      - Whitelist VPS IP
      - Return API key
   d. Store API key in secrets
   e. Regenerate Ansible with API key
   f. Execute Ansible → Configure Knot + NS records
```

### 2. Two-Stage Deployment

**Deployment Stages:**
```
1. import     - Load plugin into Conductor
2. configure  - Collect user input, validate, store config
3. build      - Prepare dependencies (optional)
4. generate-terraform - Create .tf files from templates
5. deploy-terraform   - Execute terraform apply
6. [HOOKS]    - Execute lifecycle hooks (e.g., container_created)
7. generate-ansible   - Create Ansible files (may use hook outputs)
8. deploy-ansible     - Execute ansible-playbook
```

**Key Insight: Ansible Generation Happens After Terraform**

Templates can reference runtime values from Terraform outputs or hook results:
```yaml
# dns-external/ansible/playbook.yml.tpl
vars:
  registrar_api_key: "$secret:registrar_api_key"  # Created by hook
  vps_ip: "$infrastructure:public_ip"             # From Terraform output
```

**Why Two Stages:**
- Terraform creates infrastructure (VPS, networks)
- Hooks use infrastructure info (VPS IP) to configure external systems
- Ansible configures the deployed infrastructure with runtime values

### 3. Capability-Based Architecture

**Capability Definition:**
```yaml
# namecheap plugin provides:
provides:
  capabilities:
    - name: dns_registrar
      version: 1.0.0
      data:
        provider: namecheap
        primary_domain: $self:primary_domain
        domains: $self:domains
      hooks:
        - name: container_created
          description: Configure API access and whitelist VPS IP
      secrets:
        - name: api_key
          type: string
          description: Namecheap API key (created by hook)
          readable_by: ["dns_authoritative"]
```

**Why capability-based?**
- Decouples dns-external from specific registrar implementation
- Future support for other registrars (Cloudflare, Google Domains, Route53) without changing dns-external
- Clear contract between provider and consumer plugins
- Hooks are part of capability interface

### 4. Authentication: Username/Password (Not API Key)

**Decision: Collect username/password during namecheap configuration**

**Why:**
- **API keys cannot be created via API** - Namecheap requires web UI for key creation
- **IP whitelist unknown at config time** - VPS doesn't exist until dns-external deploys
- **Solution:** Hook uses username/password to login via web automation, create API key, whitelist IP

**Configuration Storage:**
```yaml
# namecheap collects during deployment:
config:
  username: "your-namecheap-username"
  primary_domain: "iamtheinternet.org"
  domains: ["iamtheinternet.org", "example.net"]

secrets:
  password: "your-namecheap-password"  # For web login
  api_key: null  # Created later by hook
```

**Security Considerations:**
- Password stored encrypted in secrets table
- Password only used during hook execution (web login)
- API key created by hook, also stored encrypted
- dns-external uses API key (not password) for NS configuration

**Validation During Deployment:**
```typescript
// src/services/plugin-deploy.ts (namecheap deployment)
async function validateNamecheapCredentials(username: string, password: string) {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  await page.goto('https://ap.www.namecheap.com/');
  await page.fill('#username', username);
  await page.fill('#password', password);
  await page.click('#signin');

  // Check if login succeeded
  const loginFailed = await page.$('.error-message');
  if (loginFailed) {
    throw new Error('Invalid Namecheap credentials');
  }

  await browser.close();
}
```

### 5. Dependency Management

**CLI-Level Capability Enforcement:**

Conductor CLI enforces capability dependencies at deployment time, not via variables:

```typescript
// src/services/plugin-deploy.ts
export async function validateCapabilityDependencies(pluginId: string, db: DbClient): Promise<void> {
  const manifest = await getPluginManifest(pluginId, db);

  for (const requiredCapability of manifest.requires?.capabilities || []) {
    const provider = await getCapabilityProvider(requiredCapability, db);

    if (!provider) {
      throw new Error(
        `Plugin '${pluginId}' requires capability '${requiredCapability}' but no provider found.\n` +
        `Deploy a plugin that provides this capability first.`
      );
    }

    if (provider.state !== 'CONFIGURED' && provider.state !== 'INSTALLED') {
      throw new Error(
        `Plugin '${pluginId}' requires capability '${requiredCapability}' from '${provider.id}'.\n` +
        `Provider plugin state: ${provider.state}. Run: conductor plugin deploy ${provider.id}`
      );
    }
  }
}
```

**dns-external manifest:**

```yaml
# dns-external manifest.yml
requires:
  capabilities:
    - dns_registrar  # Enforced by CLI, not variables

variables:
  uses:
    - name: registrar_username
      from: dns_registrar.api.username
    - name: registrar_api_key
      from: dns_registrar.api_key  # Secret reference
    - name: registrar_domains
      from: dns_registrar.domains  # Array of domains managed by registrar
```

**Domain Name Management:**

**Decision: Domains configured with namecheap plugin**

- `system init` still collects primary_domain (stored in system_configs)
- namecheap plugin stores array of domains it manages
- dns-external uses system:primary_domain (which must be in namecheap's domain list)
- Supports multiple domains from the start:

```yaml
# namecheap configuration
domains:
  - iamtheinternet.org
  - example.net

# CLI validation ensures primary_domain is in the list
```

**Deployment Order:**
1. User deploys `namecheap` plugin first (stores credentials and domain list)
2. CLI validates namecheap is in CONFIGURED state
3. User deploys `dns-external` plugin
4. dns-external Ansible playbook configures registrar NS records:
   ```yaml
   # dns-external/ansible/roles/dns_authoritative/tasks/configure_registrar.yml
   - name: Configure nameservers for all domains
     include_tasks: set_nameservers.yml
     loop: "{{ registrar_domains }}"
     loop_control:
       loop_var: domain

   # set_nameservers.yml
   - name: Set nameservers for {{ domain }}
     uri:
       url: "https://api.namecheap.com/xml.response"
       method: POST
       body:
         Command: "namecheap.domains.dns.setCustom"
         DomainName: "{{ domain }}"
         Nameservers: "{{ hostname }}.{{ primary_domain }}"
   ```

### 6. Nameserver Registration Flow

**Initial Setup (dns-external deployment):**

1. **Glue Record Registration**
   - Problem: `ns1.iamtheinternet.org` is a hostname within `iamtheinternet.org` domain
   - Circular dependency: Can't resolve NS hostname without working NS records
   - Solution: Registrar "glue record" associates hostname with IP directly

2. **Ansible Configuration:**
   ```yaml
   # dns-external configures registrar via Namecheap API
   - name: Set custom nameservers with glue record
     uri:
       url: "{{ registrar_api_endpoint }}"
       method: POST
       body_format: form-urlencoded
       body:
         ApiUser: "{{ registrar_username }}"
         ApiKey: "{{ registrar_api_key }}"
         UserName: "{{ registrar_username }}"
         ClientIp: "{{ ansible_default_ipv4.address }}"
         Command: "namecheap.domains.dns.setCustom"
         DomainName: "{{ primary_domain }}"
         Nameservers: "{{ hostname }}.{{ primary_domain }}"
       status_code: [200]
     register: registrar_result

   # Glue record is automatically created by Namecheap when setting custom nameserver
   # within the same domain (ns1.iamtheinternet.org for iamtheinternet.org)
   ```

3. **DNS Propagation:**
   - Nameserver changes can take 24-48 hours to propagate globally
   - Caddy will retry ACME challenges automatically
   - Initial deployment may require waiting period

### 7. Plugin Design: namecheap

**Configuration + Hook Plugin:**
- No infrastructure deployment (no VMs/containers)
- No Terraform resources
- Hook executes web automation to create API key and whitelist IP
- Provides capability data that dns-external consumes
- Stores credentials and domain list securely

**Key Point:** namecheap plugin stores username/password. The `container_created` hook uses these to login via web automation, create API key, and whitelist dns-external VPS IP.

**Manifest Structure:**
```yaml
id: namecheap
name: Namecheap Domain Registrar
version: 1.0.0
description: Manages domain registrar configuration via Namecheap web automation

provides:
  capabilities:
    - name: dns_registrar
      version: 1.0.0
      data:
        provider: namecheap
        username: $self:username
        primary_domain: $self:primary_domain
        domains: $self:domains
        api_endpoint: https://api.namecheap.com/xml.response
      secrets:
        - name: api_key
          type: string
          description: Namecheap API key (created by hook)
          readable_by: ["dns_authoritative"]
      hooks:
        - name: container_created
          description: Login to Namecheap, create API key, whitelist VPS IP

variables:
  declares:
    - name: username
      type: string
      required: true
      description: Namecheap account username
      source: user

    - name: primary_domain
      type: string
      required: true
      description: Primary domain name
      source: user
      schema: domain

    - name: additional_domains
      type: array
      required: false
      description: Additional domains (optional)
      source: user
      default: []

    - name: domains
      type: array
      required: false
      description: All domains (derived from primary + additional)
      source: derived
      derive_from: "concat($self:primary_domain, $self:additional_domains)"

secrets:
  declares:
    - name: password
      type: string
      required: true
      description: Namecheap account password (for web login)
      sensitive: true

    - name: api_key
      type: string
      required: false  # Created by hook
      description: Namecheap API key (auto-generated)
      sensitive: true

hooks:
  container_created:
    script: ./scripts/setup_api_access.js
    timeout: 120000  # 2 minutes
    inputs:
      - vps_ip
    outputs:
      - api_key

resources:
  # No infrastructure - configuration only
  machine: null
  terraform: []
  ansible: []
```

**No Infrastructure:**
- Plugin only stores configuration and secrets
- Other plugins reference it via capability system
- Uses `plugin deploy` to validate configuration and transition to CONFIGURED state

### 8. Hook Infrastructure

**Hook Execution Environment:**

Conductor provides a standardized Node.js runtime for hooks with:
- **Playwright**: Pre-installed for web automation
- **Timeouts**: Both total time and time-since-last-log
- **Logging**: Hooks can send progress updates to user
- **Context**: Access to plugin config and secrets

**Hook Script API:**
```typescript
// Hook scripts export default async function
export default async function hookName({
  // Inputs specified in manifest
  vps_ip,

  // Plugin context
  config,    // { username, primary_domain, domains }
  secrets,   // { password }

  // Conductor utilities
  logger     // { info, warn, error, success }
}: HookContext): Promise<HookOutputs> {
  // Hook implementation
  return { api_key: "..." };
}
```

**Logger API:**
```typescript
interface Logger {
  info(message: string): void;    // Blue info message
  warn(message: string): void;    // Yellow warning
  error(message: string): void;   // Red error
  success(message: string): void; // Green success
}
```

**Timeout Behavior:**
- **Total timeout**: 120 seconds (configurable in manifest)
- **Idle timeout**: 30 seconds since last log message
- **On timeout**: Hook terminates, deployment fails with clear error

**Hook Invocation:**
```typescript
// src/services/plugin-hooks.ts

export interface HookContext {
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  logger: Logger;
  [key: string]: unknown;  // Dynamic inputs
}

export async function invokeHook(
  pluginId: string,
  hookName: string,
  inputs: Record<string, unknown>,
  db: DbClient
): Promise<Record<string, unknown>> {
  const manifest = await getPluginManifest(pluginId, db);
  const hookDef = manifest.hooks?.[hookName];

  if (!hookDef) {
    throw new Error(`Hook '${hookName}' not defined in plugin '${pluginId}'`);
  }

  // Build context
  const config = await getPluginConfigs(pluginId, db);
  const secrets = await getPluginSecrets(pluginId, db);

  const context: HookContext = {
    ...inputs,
    config,
    secrets,
    logger: createHookLogger(pluginId, hookName),
  };

  // Execute in sandboxed environment
  const scriptPath = join(getPluginPath(pluginId), hookDef.script);
  const result = await executeHookInSandbox(
    scriptPath,
    context,
    hookDef.timeout || 60000
  );

  // Validate outputs
  for (const outputKey of hookDef.outputs) {
    if (!(outputKey in result)) {
      throw new Error(`Hook did not return required output: ${outputKey}`);
    }
  }

  return result;
}
```

**Hook Execution in Deployment:**
```typescript
// src/services/plugin-deploy.ts

export async function deployPlugin(pluginId: string, db: DbClient) {
  // ... validate, generate terraform ...

  // Execute Terraform
  const terraformOutputs = await executeTerraform(terraformDir);

  // Invoke hooks (e.g., container_created)
  if (terraformOutputs && hasRequiredCapability(pluginId, db)) {
    const vpsIp = terraformOutputs.droplet_ip || terraformOutputs.container_ip;

    const hookResult = await invokeCapabilityHook(
      pluginId,
      'container_created',
      { vps_ip: vpsIp },
      db
    );

    // Store hook outputs (e.g., API key) as secrets
    for (const [key, value] of Object.entries(hookResult)) {
      await storeSecret(pluginId, key, String(value), db);
    }
  }

  // Regenerate Ansible with hook outputs available
  await generateAnsibleTemplates(pluginId, db);

  // Execute Ansible
  await executeAnsible(generatedPath);
}
```

## Implementation Plan

### Phase 0: CLI Commands

**New Commands to Add:**

1. **capability list** - List all registered capabilities
   ```bash
   conductor capability list
   # Output:
   # dns_registrar (provided by: namecheap, state: CONFIGURED)
   # dns_authoritative (provided by: dns-external, state: INSTALLED)
   ```

2. **capability info <name>** - Show capability details
   ```bash
   conductor capability info dns_registrar
   # Output:
   # Capability: dns_registrar
   # Provider: namecheap (v1.0.0)
   # State: CONFIGURED
   # Data:
   #   provider: namecheap
   #   domains: [iamtheinternet.org, example.net]
   #   api.username: your-username
   # Secrets:
   #   api_key: [encrypted]
   ```

### Phase 1: Hook Infrastructure

**Files to Create:**
```
conductor/backend/src/hooks/
├── executor.ts           # Hook execution engine
├── logger.ts            # Hook logging utilities
├── sandbox.ts           # Sandboxed script execution
└── types.ts             # Hook type definitions
```

**Core Functionality:**
- Execute Node.js scripts in isolated environment
- Provide Playwright for web automation
- Timeout management (total + idle)
- Real-time logging to user
- Validate inputs/outputs

### Phase 2: namecheap Plugin

**Files to Create:**
```
conductor/plugins/namecheap/
├── manifest.yml                    # Capability + hook definition
├── README.md                      # Setup instructions
├── scripts/
│   └── setup_api_access.js       # Hook implementation
└── schema/
    ├── user_config.json          # Validation for username, domains
    └── secrets.json              # Validation for password
```

**Hook Implementation (scripts/setup_api_access.js):**
```javascript
import { chromium } from 'playwright';

export default async function setupApiAccess({
  vps_ip,
  config,   // { username, primary_domain, domains }
  secrets,  // { password }
  logger
}) {
  logger.info('Logging into Namecheap...');

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    // Login
    await page.goto('https://ap.www.namecheap.com/');
    await page.fill('#username', config.username);
    await page.fill('#password', secrets.password);
    await page.click('#signin');

    // Wait for dashboard
    await page.waitForSelector('.dashboard', { timeout: 10000 });

    logger.info('Checking for existing API key...');

    // Navigate to API settings
    await page.goto('https://ap.www.namecheap.com/settings/tools/apiaccess/');

    // Check if key exists
    const keyName = 'conductor-dns-external';
    const existingKey = await page.$(`[data-key-name="${keyName}"]`);

    let apiKey;
    if (existingKey) {
      logger.info('Reusing existing API key');
      apiKey = await page.$eval(`[data-key-name="${keyName}"] .api-key`, el => el.textContent);
    } else {
      logger.info('Creating new API key...');
      await page.click('#create-api-key');
      await page.fill('#api-key-name', keyName);
      await page.click('#submit');
      apiKey = await page.$eval('#new-api-key-value', el => el.value);
      logger.success(`API key created: ${apiKey.substring(0, 8)}...`);
    }

    logger.info(`Whitelisting VPS IP: ${vps_ip}...`);

    // Navigate to whitelist
    await page.goto('https://ap.www.namecheap.com/settings/tools/apiaccess/whitelisted-ips');

    // Check if IP already whitelisted
    const existingIp = await page.$(`[data-ip="${vps_ip}"]`);
    if (!existingIp) {
      await page.click('#add-ip');
      await page.fill('#ip-address', vps_ip);
      await page.click('#save');
      logger.success(`VPS IP ${vps_ip} whitelisted`);
    } else {
      logger.info(`VPS IP ${vps_ip} already whitelisted`);
    }

    await browser.close();

    return { api_key: apiKey };

  } catch (error) {
    await browser.close();
    throw new Error(`Failed to configure Namecheap: ${error.message}`);
  }
}
```

**Configuration Flow:**
```bash
conductor plugin import conductor/plugins/namecheap
conductor plugin deploy namecheap

# Interactive prompts:
# - Username: your-namecheap-username
# - Primary domain: iamtheinternet.org
# - Additional domains (optional): example.net
# - Password: [secret]

# Validates credentials by attempting login
# If successful: State = CONFIGURED
# If failed: Clear error, ask to retry
```

**State Transition:**
- After `plugin deploy`: State = CONFIGURED
- Capability `dns_registrar` registered and available
- dns-external can now be deployed (dependency satisfied)

**Test Verification:**
```bash
# Check capability is registered
conductor capability list
# Output should include:
# dns_registrar (provided by: namecheap, state: CONFIGURED)
```

### Phase 3: dns-external Integration

**Files to Modify:**
```
conductor/plugins/dns-external/manifest.yml
conductor/plugins/dns-external/ansible/roles/dns_authoritative/tasks/configure_registrar.yml (NEW)
conductor/plugins/dns-external/ansible/roles/dns_authoritative/tasks/main.yml
```

**Manifest Changes:**
```yaml
# Add capability requirement
requires:
  capabilities:
    - dns_registrar

# Add capability-derived variables
variables:
  uses:
    - name: registrar_username
      from: dns_registrar.api.username

    - name: registrar_api_key
      from: dns_registrar.api_key  # Secret

    - name: registrar_api_endpoint
      from: dns_registrar.api.endpoint

    - name: registrar_domains
      from: dns_registrar.domains  # Array
```

**New Ansible Tasks:**
```yaml
# ansible/roles/dns_authoritative/tasks/configure_registrar.yml
---
- name: Configure nameservers for all registrar domains
  uri:
    url: "{{ registrar_api_endpoint }}"
    method: POST
    body_format: form-urlencoded
    body:
      ApiUser: "{{ registrar_username }}"
      ApiKey: "{{ registrar_api_key }}"
      UserName: "{{ registrar_username }}"
      ClientIp: "{{ ansible_default_ipv4.address }}"  # VPS public IP
      Command: "namecheap.domains.dns.setCustom"
      DomainName: "{{ item }}"
      Nameservers: "{{ hostname }}.{{ primary_domain }}"
    status_code: [200]
    return_content: yes
  register: registrar_result
  loop: "{{ registrar_domains }}"
  failed_when: "'<ErrCount>0</ErrCount>' not in registrar_result.content"

- name: Verify nameserver configuration
  command: dig {{ item }} NS +short @8.8.8.8
  register: ns_check
  loop: "{{ registrar_domains }}"
  retries: 10
  delay: 30
  until: "'{{ hostname }}.{{ primary_domain }}' in ns_check.stdout"
  changed_when: false

- name: Display nameserver verification results
  debug:
    msg: "Domain {{ item.item }} delegated to {{ hostname }}.{{ primary_domain }}"
  loop: "{{ ns_check.results }}"
```

**Integration into main.yml:**
```yaml
# ansible/roles/dns_authoritative/tasks/main.yml
# ... existing Knot DNS setup tasks ...

- name: Configure domain registrar
  include_tasks: configure_registrar.yml
  when: registrar_username is defined
```

**Deployment Flow:**
```bash
# 1. Deploy namecheap first
conductor plugin import conductor/plugins/namecheap
conductor plugin deploy namecheap
# Stores: username, password, domains
# Validates: password by testing login
# State: CONFIGURED

# 2. Deploy dns-external (automatic hook execution)
conductor plugin deploy dns-external

# Deployment stages:
# a. Generate Terraform
# b. Execute Terraform → VPS created at 192.0.2.30
# c. [HOOK] container_created → namecheap plugin
#    - Login to Namecheap with username/password
#    - Create/reuse API key
#    - Whitelist VPS IP (192.0.2.30)
#    - Return API key
# d. Store API key in secrets (dns-external.registrar_api_key)
# e. Regenerate Ansible templates (now have API key available)
# f. Execute Ansible:
#    - Install/configure Knot DNS
#    - Configure Namecheap NS records via API
#    - Verify NS records propagated
```

### Phase 4: Testing and Validation

**Test Scenarios:**

1. **Happy Path:**
   - Deploy namecheap plugin (validates password)
   - Deploy dns-external plugin (hook creates API key, whitelists IP)
   - Verify NS records updated at registrar
   - Wait for DNS propagation
   - Verify ACME challenges succeed

2. **Missing Capability:**
   - Deploy dns-external WITHOUT namecheap
   - Should fail with clear error message
   - Error should guide user to deploy namecheap first

3. **Invalid Credentials:**
   - Deploy namecheap with wrong password
   - Should fail during validation with clear error
   - User corrects password and re-deploys

4. **Hook Timeout:**
   - Simulate slow network during hook execution
   - Hook should timeout gracefully
   - Clear error message with recovery instructions

5. **API Key Reuse:**
   - Deploy dns-external (hook creates API key)
   - Deploy second dns-external instance
   - Hook should reuse existing API key (not create duplicate)

**Validation Commands:**
```bash
# Check NS records at registrar
dig iamtheinternet.org NS +short
# Expected: ns1.iamtheinternet.org

# Check glue record resolution
dig ns1.iamtheinternet.org A +short
# Expected: 192.0.2.30

# Check ACME challenge resolution (after propagation)
dig @8.8.8.8 _acme-challenge.www.iamtheinternet.org TXT +short
# Expected: [challenge token]
```

### Phase 5: Documentation and Error Handling

**User-Facing Documentation:**

1. **Setup Guide (namecheap/README.md):**
   - How to request Namecheap API access
   - Where to find API key
   - How to whitelist IP addresses
   - Sandbox vs production configuration

2. **Troubleshooting:**
   - "API authentication failed" → Check IP whitelist
   - "Permission denied" → Verify API access approved
   - "NS records not updating" → Check domain ownership

3. **Migration Guide:**
   - For existing users with manual registrar config
   - How to transition to automated management
   - DNS propagation expectations

**Error Messages:**

```typescript
// In capability resolution
if (!capabilityAvailable('dns_registrar')) {
  throw new Error(
    'dns-external requires dns-registrar capability.\n' +
    'Deploy namecheap plugin first:\n' +
    '  conductor plugin import conductor/plugins/namecheap\n' +
    '  conductor plugin config namecheap'
  );
}

// In Terraform execution
if (terraformError.includes('403')) {
  throw new Error(
    'Namecheap API authentication failed.\n' +
    'Possible causes:\n' +
    '  1. IP address not whitelisted (add at: https://ap.www.namecheap.com/settings/tools/apiaccess/whitelisted-ips)\n' +
    '  2. API key invalid or expired\n' +
    '  3. API access not approved (apply at: https://ap.www.namecheap.com/settings/tools/apiaccess/)'
  );
}
```

## Critical Files

### New Files:
```
conductor/plugins/namecheap/
├── manifest.yml
├── README.md
└── schema/
    ├── user_config.json
    └── secrets.json
```

### Modified Files:
```
conductor/plugins/dns-external/
├── manifest.yml (add capability requirement)
└── terraform/
    └── registrar.tf.tpl (NEW - nameserver registration)
```

### Reference Files:
```
conductor/backend/src/capabilities/
├── resolver.ts (capability variable resolution)
├── secrets.ts (capability secret access)
└── validation.ts (capability availability checks)
```

## Risks and Mitigations

**Risk 1: IP Whitelisting Complexity**
- **Issue:** Namecheap requires pre-whitelisted IPs
- **Mitigation:** Clear documentation, helpful error messages
- **Alternative:** Some registrars (Cloudflare) don't require IP whitelisting

**Risk 2: DNS Propagation Delays**
- **Issue:** NS record changes take 24-48 hours to propagate
- **Mitigation:**
  - Document expected timeline
  - Caddy retries automatically
  - Initial deployment is one-time cost

**Risk 3: Circular Dependency**
- **Issue:** NS hostname requires working NS to resolve
- **Mitigation:** Glue records solve this (registrar stores IP directly)

**Risk 4: API Rate Limits**
- **Issue:** Frequent Terraform applies could hit rate limits
- **Mitigation:**
  - Use Terraform state to avoid unnecessary updates
  - Namecheap API limits are generous for normal usage
  - Only update NS records when actually changed

**Risk 5: Multiple Domains**
- **Issue:** What if user has multiple domains?
- **Mitigation:**
  - Phase 1: Single domain support (primary_domain)
  - Phase 2: Array of domains in namecheap config
  - Each domain gets NS records pointing to same Knot DNS

## Future Enhancements

### Multi-Registrar Support

Add capability versioning for multiple registrar providers:

```yaml
# cloudflare plugin
provides:
  capabilities:
    - name: dns_registrar
      version: 1.0.0
      data:
        provider: cloudflare
        api:
          endpoint: https://api.cloudflare.com/client/v4/
```

dns-external would work with any provider that implements `dns_registrar` capability.

### Secondary Nameservers

Support multiple NS records for redundancy:

```yaml
# dns-external could deploy multiple Knot instances
nameservers:
  - ns1.iamtheinternet.org (primary VPS)
  - ns2.iamtheinternet.org (backup VPS)
```

### Health Checks

Before updating registrar, verify Knot DNS is healthy:

```typescript
// Pre-deployment validation
const dnsHealthy = await checkDnsHealth(knotServerIp);
if (!dnsHealthy) {
  throw new Error('Knot DNS health check failed. Fix before updating registrar NS records.');
}
```

### Rollback Support

If NS update fails or causes issues:

```bash
conductor plugin rollback dns-external
# Reverts registrar NS records to previous state
```

## Success Criteria

**Phase 1 Complete When:**
- [x] namecheap plugin imports successfully
- [x] Interactive config collects username and password (API key auto-generated by hook)
- [x] Capability `dns_registrar` registered in database
- [x] Secrets stored encrypted

**Phase 2 Complete When:**
- [x] dns-external imports with updated manifest (requires dns_registrar capability)
- [x] `plugin deploy dns-external` runs namecheap container_created hook (API access + IP whitelist)
- [x] Nameserver records update at Namecheap (via Ansible tasks from VPS)
- [x] Glue records created (ns1/ns2.iamtheinternet.org → 192.0.2.31)

**Phase 3 Complete When:**
- [x] DNS propagation verified: health check confirms NS records visible from Google DNS
- [ ] ACME DNS-01 challenges succeed automatically (requires Caddy plugin)
- [ ] Caddy obtains valid Let's Encrypt certificate (requires Caddy plugin)
- [ ] HTTPS works: `curl https://www.iamtheinternet.org` (requires Caddy plugin)

**Documentation Complete When:**
- [x] namecheap/README.md explains setup process
- [x] gmail/README.md explains OAuth setup and capability usage
- [x] Troubleshooting guide covers common API errors
- [ ] Integration test covers full namecheap → dns-external flow (manual testing done, automated test TBD)

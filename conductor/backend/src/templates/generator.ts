import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { chmod, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { generateInventory } from '../ansible/inventory';
import { generateAnsibleSecrets } from '../ansible/secrets';
import { log } from '../cli/prompts';
import { type DbClient, getDb } from '../db/client';
import {
  capabilities,
  containerServices,
  machines,
  pluginConfigs,
  pluginInfrastructure,
  plugins,
} from '../db/schema';
import type { AnsibleCollection, PluginManifest } from '../manifest/schema';
import { validateZoneRequirements } from '../manifest/validate';
import { selectInfrastructure } from '../services/infrastructure-selector';
import type { InfrastructureSelection } from '../types/infrastructure';
import { convertSecretsToJinja } from '../variables/ansible-resolver';
import { buildResolutionContext } from '../variables/context';
import { resolveTemplate } from '../variables/resolver';
import type { GenerateOptions, GenerateResult, GeneratedFile, TemplateFile } from './types';

/**
 * Template file extensions (require Conductor variable resolution)
 */
const TEMPLATE_EXTENSIONS = ['.tpl', '.j2'];

/**
 * Extensions to strip after processing
 * .tpl - Stripped (temporary extension for Conductor processing)
 * .j2 - Kept (Ansible Jinja2 templates need this extension)
 */
const STRIP_EXTENSIONS = ['.tpl'];

/**
 * File extensions to copy as-is (no Conductor variable resolution)
 * - Ansible files (.yml, .yaml)
 * - Terraform files (.tf) - regular Terraform syntax, no Conductor variables
 */
const COPY_AS_IS_EXTENSIONS = ['.yml', '.yaml', '.tf'];

/**
 * Template directories to process
 */
const TEMPLATE_DIRS = ['terraform', 'ansible'];

/**
 * Check if file is a template that needs variable resolution
 *
 * Policy function (Rule 10.1) - validation only
 *
 * @param filename - File name to check
 * @returns True if file is a template requiring resolution
 */
export function isTemplateFile(filename: string): boolean {
  return TEMPLATE_EXTENSIONS.some((ext) => filename.endsWith(ext));
}

/**
 * Check if file should be copied as-is without Conductor variable resolution
 * Includes Ansible files (.yml, .yaml) and Terraform files (.tf)
 *
 * Policy function - validation only
 *
 * @param filename - File name to check
 * @returns True if file should be copied without Conductor resolution
 */
export function isCopyAsIsFile(filename: string): boolean {
  return COPY_AS_IS_EXTENSIONS.some((ext) => filename.endsWith(ext));
}

/**
 * Check if file should be processed (either template or Ansible file)
 *
 * Policy function - validation only
 *
 * @param filename - File name to check
 * @returns True if file should be included in processing
 */
export function isProcessableFile(filename: string): boolean {
  return isTemplateFile(filename) || isCopyAsIsFile(filename);
}

/**
 * Get output filename by removing template extension
 *
 * Policy function - pure transformation
 *
 * Strips .tpl extension (temporary processing extension)
 * Keeps .j2 extension (Ansible Jinja2 templates need this)
 *
 * @param templateFilename - Template file name
 * @returns Output file name with appropriate extension
 */
export function getOutputFilename(templateFilename: string): string {
  for (const ext of STRIP_EXTENSIONS) {
    if (templateFilename.endsWith(ext)) {
      return templateFilename.slice(0, -ext.length);
    }
  }
  return templateFilename;
}

/**
 * Discover template files in directory recursively
 *
 * Execution function (Rule 10.1) - performs file I/O
 *
 * Note: Despite the name, this discovers both template files (.tpl, .j2)
 * and Ansible files (.yml, .yaml) that should be processed
 *
 * @param baseDir - Base directory to search
 * @param currentDir - Current directory (for recursion)
 * @returns Array of relative paths to processable files
 */
export async function discoverTemplateFiles(
  baseDir: string,
  currentDir: string = baseDir,
): Promise<string[]> {
  const templates: string[] = [];

  if (!existsSync(currentDir)) {
    return templates;
  }

  const entries = await readdir(currentDir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = join(currentDir, entry.name);

    if (entry.isDirectory()) {
      // Skip inventory directory - it's generated programmatically
      if (entry.name === 'inventory') {
        continue;
      }

      // Recurse into subdirectories
      const subTemplates = await discoverTemplateFiles(baseDir, fullPath);
      templates.push(...subTemplates);
    } else if (entry.isFile() && isProcessableFile(entry.name)) {
      // Get relative path from base directory
      const relativePath = relative(baseDir, fullPath);
      templates.push(relativePath);
    }
  }

  return templates;
}

/**
 * Read template files
 *
 * Execution function - performs file I/O
 *
 * @param pluginPath - Plugin base path
 * @param templatePaths - Relative paths to template files
 * @returns Template files with content
 */
export async function readTemplateFiles(
  pluginPath: string,
  templatePaths: string[],
): Promise<TemplateFile[]> {
  const templates: TemplateFile[] = [];

  for (const templatePath of templatePaths) {
    const sourcePath = join(pluginPath, templatePath);
    const content = await readFile(sourcePath, 'utf-8');
    const outputFilename = getOutputFilename(templatePath);

    templates.push({
      sourcePath,
      targetPath: outputFilename,
      content,
    });
  }

  return templates;
}

/**
 * Write generated files to output directory
 *
 * Execution function - performs file I/O
 *
 * @param outputPath - Base output path
 * @param files - Generated files to write
 */
export async function writeGeneratedFiles(
  outputPath: string,
  files: GeneratedFile[],
): Promise<void> {
  for (const file of files) {
    const fullPath = join(outputPath, file.path);
    const dir = dirname(fullPath);

    // Ensure directory exists
    await mkdir(dir, { recursive: true });

    // Write file
    await writeFile(fullPath, file.content, 'utf-8');

    // Set restrictive permissions on sensitive files (owner read/write only)
    if (file.path.includes('terraform.tfvars') || file.path.includes('secrets.yml')) {
      await chmod(fullPath, 0o600);
    }
  }
}

/**
 * Generate Ansible dependency documentation
 *
 * Creates requirements.yml and README.md files for Ansible collections
 *
 * @param pluginId - Plugin ID
 * @param outputPath - Output directory path
 * @param db - Database client
 * @returns Array of generated documentation files
 */
async function generateAnsibleDocs(
  pluginId: string,
  _outputPath: string,
  db: DbClient,
): Promise<GeneratedFile[]> {
  const generatedDocs: GeneratedFile[] = [];

  // Get plugin manifest
  const plugin = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();
  if (!plugin) {
    return generatedDocs;
  }

  const manifest = plugin.manifestData as { ansible?: { collections?: AnsibleCollection[] } };
  const collections = manifest.ansible?.collections || [];

  if (collections.length === 0) {
    return generatedDocs;
  }

  // Generate requirements.yml
  const requirementsYml = `---
# Ansible collection dependencies for ${pluginId}
# Generated by Conductor
#
# NOTE: These collections are automatically installed by Conductor
# during plugin import. This file is provided for reference and
# for manual installation if needed.
#
# Manual install command:
#   ansible-galaxy collection install -r requirements.yml

collections:
${collections.map((col) => `  - name: ${col.name}\n    version: "${col.version}"`).join('\n\n')}
`;

  generatedDocs.push({
    path: 'ansible/requirements.yml',
    content: requirementsYml,
  });

  // Generate README.md
  const pluginName = plugin.name;
  const readmeMd = `# ${pluginName} - Ansible Configuration

## Prerequisites

This playbook requires Ansible collections that were automatically installed by Conductor:

${collections.map((col) => `- \`${col.name}\` (${col.version})${col.reason ? ` - ${col.reason}` : ''}`).join('\n')}

### Manual Installation (if needed)

If running this playbook outside of Conductor, install dependencies manually:

\`\`\`bash
ansible-galaxy collection install -r requirements.yml
\`\`\`

### Verify Installation

\`\`\`bash
ansible-galaxy collection list
\`\`\`

You should see:
${collections.map((col) => `- ${col.name} (version ${col.version.replace(/^>=/, '')} or compatible)`).join('\n')}

## Running the Playbook

\`\`\`bash
# Check syntax
ansible-playbook --syntax-check -i inventory playbook.yml

# Run playbook
ansible-playbook -i inventory playbook.yml
\`\`\`

## Troubleshooting

**Error: "couldn't resolve module/action"**

This means required collections are missing. Reinstall with:

\`\`\`bash
ansible-galaxy collection install -r requirements.yml
\`\`\`

**Checksum verification failed**

Collections may be corrupted. Remove and reinstall:

\`\`\`bash
# Remove corrupted collections
${collections.map((col) => `ansible-galaxy collection remove ${col.name}`).join('\n')}

# Reimport plugin (will reinstall collections)
conductor plugin remove ${pluginId}
conductor plugin import plugins/${pluginId}
\`\`\`
`;

  generatedDocs.push({
    path: 'ansible/README.md',
    content: readmeMd,
  });

  return generatedDocs;
}

/**
 * Generate templates for a plugin
 *
 * Orchestration function (Rule 10.1) - coordinates policy, planning, and execution
 *
 * @param options - Generation options
 * @returns Generation result
 */
export async function generateTemplates(options: GenerateOptions): Promise<GenerateResult> {
  const { pluginId, pluginPath, outputPath, db = getDb() } = options;

  // Validate plugin path exists
  if (!existsSync(pluginPath)) {
    return {
      success: false,
      error: `Plugin path does not exist: ${pluginPath}`,
    };
  }

  // Get plugin manifest for validation
  const plugin = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();
  if (!plugin) {
    return {
      success: false,
      error: `Plugin not found: ${pluginId}`,
    };
  }

  // Validate required configuration fields
  const manifest = plugin.manifestData as PluginManifest;
  const requiredVars = manifest.variables?.declares?.filter((v) => v.required) || [];

  if (!options.skipVariableValidation && requiredVars.length > 0) {
    // Get current plugin configuration
    const configs = db
      .select()
      .from(pluginConfigs)
      .where(eq(pluginConfigs.pluginId, pluginId))
      .all();

    const configMap = new Map(configs.map((c) => [c.key, c.value || c.valueJson]));

    // Check for missing required variables
    // Skip infrastructure and terraform variables - they're auto-populated during/after generation
    const missingVars = requiredVars.filter(
      (v) => v.source !== 'infrastructure' && v.source !== 'terraform' && !configMap.has(v.name),
    );

    if (missingVars.length > 0) {
      const varList = missingVars.map((v) => `  • ${v.name}: ${v.description}`).join('\n');
      return {
        success: false,
        error:
          `Missing required configuration for plugin ${pluginId}:\n\n${varList}\n\n` +
          `Set missing values with: conductor plugin config set ${pluginId} <key> <value>`,
      };
    }
  }

  const zoneValidation = validateZoneRequirements(manifest);
  if (zoneValidation) {
    const errorMessages = zoneValidation.errors.map((e) => `${e.path}: ${e.message}`).join('\n');
    return {
      success: false,
      error: `Zone validation failed:\n${errorMessages}`,
    };
  }

  // Infrastructure Selection
  // Select infrastructure for this plugin and store in database
  // Only required for plugins that specify resources.machine (container-based or machine-poolbased)
  let infrastructureSelection: InfrastructureSelection | undefined;
  const hasResourcesSpec = manifest.resources?.machine;

  if (hasResourcesSpec) {
    // Check if infrastructure already selected (from previous generation)
    const existing = db
      .select()
      .from(pluginInfrastructure)
      .where(eq(pluginInfrastructure.pluginId, pluginId))
      .get();

    if (existing) {
      // Reuse existing infrastructure assignment
      infrastructureSelection = {
        type: existing.infrastructureType as 'machine' | 'container_service',
        machineId: existing.machineId || undefined,
        serviceId: existing.serviceId || undefined,
      };
      log.success(`Infrastructure selected: ${infrastructureSelection.type} (existing)`);
    } else {
      // First-time generation: select new infrastructure
      try {
        infrastructureSelection = await selectInfrastructure(plugin);
        log.success(`Infrastructure selected: ${infrastructureSelection.type}`);

        // Store infrastructure selection in database
        db.insert(pluginInfrastructure)
          .values({
            id: randomUUID(),
            pluginId,
            infrastructureType: infrastructureSelection.type,
            machineId: infrastructureSelection.machineId || null,
            serviceId: infrastructureSelection.serviceId || null,
            containerMetadata: null, // Will be populated after Terraform apply
            createdAt: new Date(),
          })
          .run();
      } catch (error) {
        return {
          success: false,
          error: `Infrastructure selection failed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
  } else {
    // Plugin doesn't require infrastructure provisioning (e.g., VPS-based plugins)
    // Skip infrastructure selection
    log.info('Skipping infrastructure selection (no resources.machine specified)');
    infrastructureSelection = undefined;
  }

  // IPAM Auto-Allocation
  // Only allocate for Proxmox container services (not Digital Ocean or machines)
  // Digital Ocean gets IPs from Terraform outputs; Proxmox needs local IPAM
  const zone = manifest.resources?.machine?.zone;
  const hasManualVmid = manifest.variables?.declares?.some((v) => v.name === 'vmid');
  const isContainerService = infrastructureSelection?.type === 'container_service';

  // Check if this is a Proxmox service (only Proxmox needs IPAM)
  let isProxmoxService = false;
  if (isContainerService && infrastructureSelection?.serviceId) {
    const service = await db
      .select()
      .from(containerServices)
      .where(eq(containerServices.id, infrastructureSelection.serviceId))
      .get();
    isProxmoxService = service?.providerName === 'proxmox';
  }

  if (zone && !hasManualVmid && isProxmoxService) {
    // Plugin uses IPAM auto-allocation (Proxmox only)
    const { allocateForPlugin, getAllocation } = await import('../ipam/auto-allocator');

    try {
      let allocation = getAllocation(pluginId, db);

      if (!allocation) {
        // First generation - allocate VMID and IP
        allocation = await allocateForPlugin(pluginId, zone, db, db.$client);
        log.info(
          `Allocated VMID ${allocation.vmid} and IP ${allocation.containerIp} for ${pluginId}`,
        );
      } else {
        // Reuse existing allocation
        log.info(
          `Using existing allocation: VMID ${allocation.vmid}, IP ${allocation.containerIp}`,
        );
      }

      // Store allocation in config temporarily (will be available in context)
      // These are "virtual" config values - not stored in plugin_configs table
      // Insert VMID
      db.insert(pluginConfigs)
        .values({
          pluginId,
          key: '__ipam_vmid',
          value: String(allocation.vmid),
          valueJson: null,
        })
        .onConflictDoUpdate({
          target: [pluginConfigs.pluginId, pluginConfigs.key],
          set: {
            value: String(allocation.vmid),
          },
        })
        .run();

      // Insert container IP
      db.insert(pluginConfigs)
        .values({
          pluginId,
          key: '__ipam_container_ip',
          value: allocation.containerIp,
          valueJson: null,
        })
        .onConflictDoUpdate({
          target: [pluginConfigs.pluginId, pluginConfigs.key],
          set: {
            value: allocation.containerIp,
          },
        })
        .run();
    } catch (error) {
      return {
        success: false,
        error: `IPAM allocation failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  // Infrastructure Properties Resolution (Proxmox provider config)
  // For Proxmox services, extract provider config and store as temporary values
  // This happens during generation so templates can access target_node, lxc_template, etc.
  if (isContainerService && isProxmoxService && infrastructureSelection?.serviceId) {
    const service = await db
      .select()
      .from(containerServices)
      .where(eq(containerServices.id, infrastructureSelection.serviceId))
      .get();

    if (service) {
      const providerConfig = service.providerConfig as {
        default_target_node: string;
        lxc_template: string;
        storage: string;
      };

      // Store provider config values as temporary config (similar to IPAM allocation)
      const infraProperties = [
        { key: 'target_node', value: providerConfig.default_target_node },
        { key: 'lxc_template', value: providerConfig.lxc_template },
        { key: 'storage', value: providerConfig.storage },
      ];

      for (const prop of infraProperties) {
        db.insert(pluginConfigs)
          .values({
            pluginId,
            key: `__infra_${prop.key}`,
            value: prop.value,
            valueJson: null,
          })
          .onConflictDoUpdate({
            target: [pluginConfigs.pluginId, pluginConfigs.key],
            set: { value: prop.value, updatedAt: new Date() },
          })
          .run();
      }

      log.info(
        `Infrastructure properties resolved from service: target_node=${providerConfig.default_target_node}`,
      );
    }
  }

  // Policy: Build resolution context
  let context: Awaited<ReturnType<typeof buildResolutionContext>>;
  try {
    context = await buildResolutionContext(pluginId, db);

    // Add IPAM-allocated values to context (if present)
    const vmidConfig = db
      .select()
      .from(pluginConfigs)
      .where(and(eq(pluginConfigs.pluginId, pluginId), eq(pluginConfigs.key, '__ipam_vmid')))
      .get();

    const ipConfig = db
      .select()
      .from(pluginConfigs)
      .where(
        and(eq(pluginConfigs.pluginId, pluginId), eq(pluginConfigs.key, '__ipam_container_ip')),
      )
      .get();

    if (vmidConfig && ipConfig) {
      // Add to context as if they were regular config values
      // biome-ignore lint/style/noNonNullAssertion: value is NOT NULL in schema, guaranteed to exist
      context.selfConfig.vmid = String(vmidConfig.value!);
      // biome-ignore lint/style/noNonNullAssertion: value is NOT NULL in schema, guaranteed to exist
      context.selfConfig.container_ip = ipConfig.value!;
    }

    // Add infrastructure properties to context (target_node, lxc_template, storage)
    const infraKeys = ['target_node', 'lxc_template', 'storage'];
    for (const key of infraKeys) {
      const infraConfig = db
        .select()
        .from(pluginConfigs)
        .where(and(eq(pluginConfigs.pluginId, pluginId), eq(pluginConfigs.key, `__infra_${key}`)))
        .get();

      if (infraConfig?.value) {
        context.selfConfig[key] = infraConfig.value;
      }
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return {
      success: false,
      error: `Failed to build resolution context: ${errorMessage}`,
      details: error,
    };
  }

  // Execution: Store derived variables in plugin_configs
  // Variables with derive_from are resolved in the context but not stored in plugin_configs.
  // Store them so hooks and host_vars can access them.
  if (manifest.variables?.declares) {
    for (const variable of manifest.variables.declares) {
      if (!variable.derive_from) continue;
      const derivedValue = context.selfConfig[variable.name];
      if (derivedValue === undefined) continue;

      const stringValue =
        typeof derivedValue === 'string' ? derivedValue : JSON.stringify(derivedValue);
      const existing = db
        .select()
        .from(pluginConfigs)
        .where(and(eq(pluginConfigs.pluginId, pluginId), eq(pluginConfigs.key, variable.name)))
        .get();

      if (!existing) {
        db.insert(pluginConfigs)
          .values({
            pluginId,
            key: variable.name,
            value: typeof derivedValue === 'string' ? stringValue : '',
            valueJson: typeof derivedValue !== 'string' ? stringValue : null,
          })
          .run();
      }
    }
  }

  // Execution: Resolve capability 'uses' variables into plugin_configs
  // This makes capability-derived values available in host_vars for Ansible
  if (manifest.variables?.uses && manifest.variables.uses.length > 0) {
    const { getOrCreateMasterKey } = await import('../secrets/master-key');
    const { decryptSecret } = await import('../secrets/encryption');
    const { secrets: secretsTable } = await import('../db/schema');

    for (const use of manifest.variables.uses) {
      if (use.source !== 'capability') continue;

      // Parse "capability_name.path.to.value" from the 'from' field
      const dotIndex = use.from.indexOf('.');
      if (dotIndex === -1) continue;
      const capName = use.from.substring(0, dotIndex);
      const dataPath = use.from.substring(dotIndex + 1);

      // Look up capability data
      const capData = context.capabilities[capName] as Record<string, unknown> | undefined;
      if (!capData) continue;

      // Find the provider plugin ID for resolving $self: references
      const capRecord = db
        .select()
        .from(capabilities)
        .where(eq(capabilities.capabilityName, capName))
        .get();

      // Resolve the value from capability data (supports nested paths)
      let value: unknown = capData;
      for (const key of dataPath.split('.')) {
        if (value && typeof value === 'object' && key in (value as Record<string, unknown>)) {
          value = (value as Record<string, unknown>)[key];
        } else {
          value = undefined;
          break;
        }
      }

      // Resolve $self: references against the provider plugin's configs
      if (typeof value === 'string' && value.startsWith('$self:') && capRecord) {
        const selfKey = value.substring(6); // Strip "$self:"
        // First try plugin_configs (directly configured values)
        const providerConfig = db
          .select()
          .from(pluginConfigs)
          .where(
            and(eq(pluginConfigs.pluginId, capRecord.pluginId), eq(pluginConfigs.key, selfKey)),
          )
          .get();
        value = providerConfig?.valueJson
          ? JSON.parse(providerConfig.valueJson)
          : providerConfig?.value;

        // If not found in configs, try the provider's resolution context
        // (handles derive_from like "$system:primary_domain")
        if (value === undefined || value === null) {
          try {
            const providerContext = await buildResolutionContext(capRecord.pluginId, db);
            value = providerContext.selfConfig[selfKey];
          } catch {
            // Resolution context may fail for various reasons — skip
          }
        }
      }

      // If not found in capability data, check capability secrets
      if (value === undefined && capRecord) {
        const providerSecrets = db
          .select()
          .from(secretsTable)
          .where(eq(secretsTable.pluginId, capRecord.pluginId))
          .all();

        if (providerSecrets.length > 0) {
          const masterKey = await getOrCreateMasterKey();
          for (const s of providerSecrets) {
            if (s.name === dataPath) {
              value = decryptSecret(
                { encryptedValue: s.encryptedValue, iv: s.iv, authTag: s.authTag },
                masterKey,
              );
              break;
            }
          }
        }
      }

      if (value !== undefined) {
        // Store in plugin_configs so it appears in host_vars
        const stringValue = typeof value === 'string' ? value : JSON.stringify(value);
        const existing = db
          .select()
          .from(pluginConfigs)
          .where(and(eq(pluginConfigs.pluginId, pluginId), eq(pluginConfigs.key, use.name)))
          .get();

        const isString = typeof value === 'string';
        if (existing) {
          db.update(pluginConfigs)
            .set({
              value: isString ? stringValue : '',
              valueJson: isString ? null : stringValue,
              updatedAt: new Date(),
            })
            .where(eq(pluginConfigs.id, existing.id))
            .run();
        } else {
          db.insert(pluginConfigs)
            .values({
              pluginId,
              key: use.name,
              value: isString ? stringValue : '',
              valueJson: isString ? null : stringValue,
            })
            .run();
        }

        // Redact sensitive values in logs
        const isSensitive =
          use.name.includes('password') ||
          use.name.includes('secret') ||
          use.name.includes('key') ||
          use.name.includes('token');
        const display = isSensitive
          ? '[redacted]'
          : typeof value === 'string'
            ? value.length > 40
              ? `${value.substring(0, 40)}...`
              : value
            : JSON.stringify(value).substring(0, 40);
        log.info(`Resolved capability variable: ${use.name} = ${display}`);
      }
    }
  }

  // Execution: Discover template files
  const allTemplates: string[] = [];
  for (const dir of TEMPLATE_DIRS) {
    if (dir === 'terraform' && infrastructureSelection?.type === 'machine') {
      log.success('Terraform skipped (using existing machine)');
      continue;
    }

    const dirPath = join(pluginPath, dir);
    if (existsSync(dirPath) && statSync(dirPath).isDirectory()) {
      const templates = await discoverTemplateFiles(dirPath, dirPath);
      // Prepend directory name to paths
      allTemplates.push(...templates.map((t) => join(dir, t)));
    }
  }

  if (allTemplates.length === 0) {
    // Config-only plugins (e.g., namecheap registrar) have no templates — that's valid.
    // They provide capabilities and store configuration but don't generate infrastructure files.
    await mkdir(outputPath, { recursive: true });
    return {
      success: true,
      files: [],
      outputPath,
    };
  }

  // Execution: Read template files
  let templateFiles: TemplateFile[];
  try {
    templateFiles = await readTemplateFiles(pluginPath, allTemplates);
  } catch (error) {
    return {
      success: false,
      error: 'Failed to read template files',
      details: error,
    };
  }

  // Policy: Resolve variables in templates or copy Ansible files as-is
  const generatedFiles: GeneratedFile[] = [];
  const resolutionErrors: Array<{
    file: string;
    errors: Array<{ variable: string; error: string }>;
  }> = [];

  for (const template of templateFiles) {
    // Check if this is a pure Ansible file (should be copied as-is)
    const isPureAnsibleFile = isCopyAsIsFile(template.sourcePath);

    if (isPureAnsibleFile) {
      // Ansible files (playbook.yml, tasks/main.yml, etc.) - copy without resolution
      generatedFiles.push({
        path: template.targetPath,
        content: template.content,
      });
    } else {
      // Template files (.tpl, .j2) - apply variable resolution
      const isAnsibleTemplate = template.targetPath.includes('ansible/');
      const result = isAnsibleTemplate
        ? await convertSecretsToJinja(template.content, context, db)
        : await resolveTemplate(template.content, context, db);

      if (!result.success) {
        resolutionErrors.push({
          file: template.targetPath,
          errors: result.errors,
        });
      } else {
        generatedFiles.push({
          path: template.targetPath,
          content: result.content,
        });
      }
    }
  }

  if (resolutionErrors.length > 0) {
    const errorMessages = resolutionErrors
      .map((e) => {
        const varErrors = e.errors.map((ve) => `  ${ve.variable}: ${ve.error}`).join('\n');
        return `${e.file}:\n${varErrors}`;
      })
      .join('\n\n');

    return {
      success: false,
      error: `Failed to resolve variables in templates:\n${errorMessages}`,
    };
  }

  // Execution: Write generated files (templates only, secrets and inventory handled separately)
  try {
    await writeGeneratedFiles(outputPath, generatedFiles);
  } catch (error) {
    return {
      success: false,
      error: 'Failed to write generated files',
      details: error,
    };
  }

  // Execution: Copy capability-provided Ansible tasks into generated output
  // When a plugin requires capabilities that provide Ansible tasks (e.g., dns_registrar),
  // copy those tasks so the consumer's playbook can include them.
  if (manifest.requires?.capabilities) {
    for (const req of manifest.requires.capabilities) {
      const capRecord = db
        .select()
        .from(capabilities)
        .where(eq(capabilities.capabilityName, req.name))
        .get();

      if (!capRecord) continue;

      const providerPlugin = db
        .select()
        .from(plugins)
        .where(eq(plugins.id, capRecord.pluginId))
        .get();

      if (!providerPlugin) continue;

      const providerManifest = providerPlugin.manifestData as PluginManifest;
      const capDef = providerManifest.provides?.capabilities?.find((c) => c.name === req.name);
      const ansibleTasksPath = capDef?.data?.ansible_tasks as string | undefined;

      if (ansibleTasksPath) {
        // Copy the task file from the provider plugin to the consumer's generated output
        const srcFile = join(providerPlugin.sourcePath, ansibleTasksPath);
        const destDir = join(outputPath, 'ansible', 'registrar');
        const destFile = join(destDir, 'set-nameservers.yml');

        if (existsSync(srcFile)) {
          await mkdir(destDir, { recursive: true });
          const taskContent = await readFile(srcFile, 'utf-8');
          await writeFile(destFile, taskContent, 'utf-8');
          log.info(`Copied registrar tasks from ${capRecord.pluginId} plugin`);

          // Store registrar_tasks_path in plugin_configs so it appears in host_vars
          const tasksPathValue = '{{ playbook_dir }}/registrar';
          const existingTasksPath = db
            .select()
            .from(pluginConfigs)
            .where(
              and(
                eq(pluginConfigs.pluginId, pluginId),
                eq(pluginConfigs.key, 'registrar_tasks_path'),
              ),
            )
            .get();
          if (existingTasksPath) {
            db.update(pluginConfigs)
              .set({ value: tasksPathValue, updatedAt: new Date() })
              .where(eq(pluginConfigs.id, existingTasksPath.id))
              .run();
          } else {
            db.insert(pluginConfigs)
              .values({
                pluginId,
                key: 'registrar_tasks_path',
                value: tasksPathValue,
                valueJson: null,
              })
              .run();
          }
        }
      }
    }
  }

  // Execution: Generate Ansible inventory structure
  const inventoryResult = await generateInventory(
    pluginId,
    outputPath,
    db,
    infrastructureSelection || undefined,
  );

  if (!inventoryResult.success) {
    return {
      success: false,
      error: 'Failed to generate Ansible inventory',
      details: inventoryResult.error,
    };
  }

  // Execution: Generate encrypted Ansible secrets file (after inventory)
  const ansiblePath = join(outputPath, 'ansible');
  const secretsYamlPath = join(ansiblePath, 'secrets.yml');

  const secretsResult = await generateAnsibleSecrets(pluginId, secretsYamlPath, db);

  if (!secretsResult.success) {
    return {
      success: false,
      error: 'Failed to generate Ansible secrets',
      details: secretsResult.error,
    };
  }

  // Combine all generated files for reporting
  const allFiles = [...generatedFiles];

  // Add inventory files
  if (inventoryResult.files) {
    for (const filePath of inventoryResult.files) {
      allFiles.push({
        path: filePath,
        content: '(inventory file)',
      });
    }
  }

  // Add secrets.yml
  if (secretsResult.encryptedPath) {
    allFiles.push({
      path: 'ansible/secrets.yml',
      content: '(encrypted with ansible-vault)',
    });
  }

  // Execution: Generate Ansible dependency documentation
  try {
    const ansibleDocs = await generateAnsibleDocs(pluginId, outputPath, db);
    for (const doc of ansibleDocs) {
      const docPath = join(outputPath, doc.path);
      const docDir = dirname(docPath);
      await mkdir(docDir, { recursive: true });
      await writeFile(docPath, doc.content, 'utf-8');
      allFiles.push(doc);
    }
  } catch (error) {
    // Non-fatal - documentation is optional
    console.warn('Warning: Failed to generate Ansible documentation', error);
  }

  // Build infrastructure info for CLI output
  let infrastructureInfo: import('./types').InfrastructureInfo | undefined;
  if (infrastructureSelection) {
    const zone = manifest.resources?.machine?.zone || 'unknown';

    if (infrastructureSelection.type === 'machine' && infrastructureSelection.machineId) {
      const machine = await db
        .select()
        .from(machines)
        .where(eq(machines.id, infrastructureSelection.machineId))
        .get();

      infrastructureInfo = {
        type: 'machine',
        machineId: infrastructureSelection.machineId,
        machineName: machine?.hostname,
        zone,
      };
    } else if (
      infrastructureSelection.type === 'container_service' &&
      infrastructureSelection.serviceId
    ) {
      const service = await db
        .select()
        .from(containerServices)
        .where(eq(containerServices.id, infrastructureSelection.serviceId))
        .get();

      infrastructureInfo = {
        type: 'container_service',
        serviceId: infrastructureSelection.serviceId,
        serviceName: service?.name,
        zone,
      };
    }
  }

  return {
    success: true,
    files: allFiles,
    outputPath,
    infrastructure: infrastructureInfo,
  };
}

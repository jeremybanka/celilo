import { existsSync, statSync } from 'node:fs';
import { chmod, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { generateAnsibleSecrets } from '../ansible/secrets';
import { generateInventory } from '../ansible/inventory';
import { getDb } from '../db/client';
import { plugins, pluginConfigs } from '../db/schema';
import { eq } from 'drizzle-orm';
import { buildResolutionContext } from '../variables/context';
import { resolveTemplate } from '../variables/resolver';
import { convertSecretsToJinja } from '../variables/ansible-resolver';
import type { GenerateOptions, GenerateResult, GeneratedFile, TemplateFile } from './types';
import type { AnsibleCollection, PluginManifest } from '../manifest/schema';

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
 * Ansible file extensions (copy as-is, no Conductor resolution)
 */
const ANSIBLE_EXTENSIONS = ['.yml', '.yaml'];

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
 * Check if file is an Ansible file that should be copied as-is
 *
 * Policy function - validation only
 *
 * @param filename - File name to check
 * @returns True if file is an Ansible file to copy without resolution
 */
export function isAnsibleFile(filename: string): boolean {
  return ANSIBLE_EXTENSIONS.some((ext) => filename.endsWith(ext));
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
  return isTemplateFile(filename) || isAnsibleFile(filename);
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
  outputPath: string,
  db: ReturnType<typeof getDb>,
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

  if (requiredVars.length > 0) {
    // Get current plugin configuration
    const configs = db
      .select()
      .from(pluginConfigs)
      .where(eq(pluginConfigs.pluginId, pluginId))
      .all();

    const configMap = new Map(
      configs.map((c) => [c.key, c.value || c.valueJson]),
    );

    // Check for missing required variables
    const missingVars = requiredVars.filter((v) => !configMap.has(v.name));

    if (missingVars.length > 0) {
      const varList = missingVars
        .map((v) => `  • ${v.name}: ${v.description}`)
        .join('\n');
      return {
        success: false,
        error:
          `Missing required configuration for plugin ${pluginId}:\n\n${varList}\n\n` +
          `Set missing values with: conductor plugin config set ${pluginId} <key> <value>`,
      };
    }
  }

  // IPAM Auto-Allocation (Phase 0 Part 4)
  // Check if plugin uses auto-allocation (has zone but no manual vmid variable)
  const zone = manifest.resources?.vm?.zone;
  const hasManualVmid = manifest.variables?.declares?.some((v) => v.name === 'vmid');

  if (zone && !hasManualVmid) {
    // Plugin uses IPAM auto-allocation
    const { allocateForPlugin, getAllocation } = await import('../ipam/auto-allocator');

    try {
      let allocation = getAllocation(pluginId, db);

      if (!allocation) {
        // First generation - allocate VMID and IP
        allocation = await allocateForPlugin(pluginId, zone, db, db.$client);
        console.log(`Allocated VMID ${allocation.vmid} and IP ${allocation.containerIp} for ${pluginId}`);
      } else {
        // Reuse existing allocation
        console.log(`Using existing allocation: VMID ${allocation.vmid}, IP ${allocation.containerIp}`);
      }

      // Store allocation in config temporarily (will be available in context)
      // These are "virtual" config values - not stored in plugin_configs table
      // Insert VMID
      db.insert(pluginConfigs).values({
        pluginId,
        key: '__ipam_vmid',
        value: String(allocation.vmid),
        valueJson: null,
      }).onConflictDoUpdate({
        target: [pluginConfigs.pluginId, pluginConfigs.key],
        set: {
          value: String(allocation.vmid),
        },
      }).run();

      // Insert container IP
      db.insert(pluginConfigs).values({
        pluginId,
        key: '__ipam_container_ip',
        value: allocation.containerIp,
        valueJson: null,
      }).onConflictDoUpdate({
        target: [pluginConfigs.pluginId, pluginConfigs.key],
        set: {
          value: allocation.containerIp,
        },
      }).run();
    } catch (error) {
      return {
        success: false,
        error: `IPAM allocation failed: ${error instanceof Error ? error.message : String(error)}`,
      };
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
      .where(eq(pluginConfigs.pluginId, pluginId))
      .where(eq(pluginConfigs.key, '__ipam_vmid'))
      .get();

    const ipConfig = db
      .select()
      .from(pluginConfigs)
      .where(eq(pluginConfigs.pluginId, pluginId))
      .where(eq(pluginConfigs.key, '__ipam_container_ip'))
      .get();

    if (vmidConfig && ipConfig) {
      // Add to context as if they were regular config values
      context.selfConfig.vmid = String(vmidConfig.value!);
      context.selfConfig.container_ip = ipConfig.value!;
    }
  } catch (error) {
    return {
      success: false,
      error: 'Failed to build resolution context',
      details: error,
    };
  }

  // Execution: Discover template files
  const allTemplates: string[] = [];
  for (const dir of TEMPLATE_DIRS) {
    const dirPath = join(pluginPath, dir);
    if (existsSync(dirPath) && statSync(dirPath).isDirectory()) {
      const templates = await discoverTemplateFiles(dirPath, dirPath);
      // Prepend directory name to paths
      allTemplates.push(...templates.map((t) => join(dir, t)));
    }
  }

  if (allTemplates.length === 0) {
    return {
      success: false,
      error: 'No processable files found in plugin (templates or Ansible files)',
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
    const isPureAnsibleFile = isAnsibleFile(template.sourcePath);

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

  // Execution: Generate Ansible inventory structure
  const inventoryResult = await generateInventory(pluginId, outputPath, db.$client);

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

  return {
    success: true,
    files: allFiles,
    outputPath,
  };
}

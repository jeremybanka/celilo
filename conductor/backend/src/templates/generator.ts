import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { generateAnsibleSecrets } from '../ansible/secrets';
import { generateInventory } from '../ansible/inventory';
import { getDb } from '../db/client';
import { buildResolutionContext } from '../variables/context';
import { resolveTemplate } from '../variables/resolver';
import { convertSecretsToJinja } from '../variables/ansible-resolver';
import type { GenerateOptions, GenerateResult, GeneratedFile, TemplateFile } from './types';

/**
 * Template file extensions
 */
const TEMPLATE_EXTENSIONS = ['.tpl', '.j2'];

/**
 * Template directories to process
 */
const TEMPLATE_DIRS = ['terraform', 'ansible'];

/**
 * Check if file is a template
 *
 * Policy function (Rule 10.1) - validation only
 *
 * @param filename - File name to check
 * @returns True if file is a template
 */
export function isTemplateFile(filename: string): boolean {
  return TEMPLATE_EXTENSIONS.some((ext) => filename.endsWith(ext));
}

/**
 * Get output filename by removing template extension
 *
 * Policy function - pure transformation
 *
 * @param templateFilename - Template file name
 * @returns Output file name without template extension
 */
export function getOutputFilename(templateFilename: string): string {
  for (const ext of TEMPLATE_EXTENSIONS) {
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
 * @param baseDir - Base directory to search
 * @param currentDir - Current directory (for recursion)
 * @returns Array of relative paths to template files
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
      // Recurse into subdirectories
      const subTemplates = await discoverTemplateFiles(baseDir, fullPath);
      templates.push(...subTemplates);
    } else if (entry.isFile() && isTemplateFile(entry.name)) {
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
    const dir = join(fullPath, '..');

    // Ensure directory exists
    await mkdir(dir, { recursive: true });

    // Write file
    await writeFile(fullPath, file.content, 'utf-8');
  }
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

  // Policy: Build resolution context
  let context: Awaited<ReturnType<typeof buildResolutionContext>>;
  try {
    context = await buildResolutionContext(pluginId, db);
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
      error: 'No template files found in plugin',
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

  // Policy: Resolve variables in templates
  const generatedFiles: GeneratedFile[] = [];
  const resolutionErrors: Array<{
    file: string;
    errors: Array<{ variable: string; error: string }>;
  }> = [];

  for (const template of templateFiles) {
    // Use different resolution strategy for Ansible templates
    const isAnsible = template.targetPath.includes('ansible/');
    const result = isAnsible
      ? convertSecretsToJinja(template.content, context)
      : resolveTemplate(template.content, context);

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
  const ansibleInventoryPath = join(outputPath, 'ansible/inventory');
  const secretsYamlPath = join(ansibleInventoryPath, 'secrets.yml');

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
      path: 'ansible/inventory/secrets.yml',
      content: '(encrypted with ansible-vault)',
    });
  }

  return {
    success: true,
    files: allFiles,
    outputPath,
  };
}

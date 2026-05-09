/**
 * Service Reconfigure Command
 * Re-run the interactive interview for an existing service's provider configuration
 */

import * as p from '@clack/prompts';
import {
  type ProxmoxCredentials,
  buildTemplatePath,
  extractTemplateFilename,
  listAvailableTemplates,
  listNodeStorage,
} from '../../api-clients/proxmox';
import {
  getContainerServiceByServiceId,
  getServiceCredentials,
  updateServiceProviderConfig,
} from '../../services/container-service';
import { celiloIntro, celiloOutro, promptText } from '../prompts';
import type { CommandResult } from '../types';
import { validateRequired } from '../validators';
import {
  runApplianceDownload,
  selectUbuntuApplianceFromCatalog,
} from './proxmox-template-selection';

interface ProxmoxProviderConfig {
  default_target_node: string;
  lxc_template: string;
  storage: string;
}

export async function handleServiceReconfigure(
  args: string[],
  _flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  const serviceId = args[0];
  if (!serviceId) {
    return {
      success: false,
      error: 'Usage: celilo service reconfigure <service-id>',
    };
  }

  try {
    const service = await getContainerServiceByServiceId(serviceId);
    if (!service) {
      return { success: false, error: `Service '${serviceId}' not found` };
    }

    if (service.providerName !== 'proxmox') {
      return {
        success: false,
        error: `Service reconfigure is currently only supported for Proxmox services (got: ${service.providerName})`,
      };
    }

    celiloIntro(`Reconfigure Service: ${service.name}`);

    const credentials = (await getServiceCredentials(service.id)) as ProxmoxCredentials;
    const currentConfig = service.providerConfig as unknown as ProxmoxProviderConfig;

    // Show current configuration
    console.log('Current configuration:');
    console.log(`  Target node: ${currentConfig.default_target_node}`);
    console.log(`  Storage: ${currentConfig.storage}`);
    console.log(`  Template: ${currentConfig.lxc_template}`);
    console.log('');

    // Re-prompt for configurable fields with current values as defaults
    const targetNode = await promptText({
      message: 'Default target node:',
      defaultValue: currentConfig.default_target_node,
      placeholder: currentConfig.default_target_node,
      validate: validateRequired('Target node'),
    });

    const storage = await promptText({
      message: 'Default storage:',
      defaultValue: currentConfig.storage,
      placeholder: currentConfig.storage,
      validate: validateRequired('Storage'),
    });

    // Find template storage. Done before catalog selection so the user only
    // ever sees the chosen storage in subsequent messages.
    console.log('\nFinding storage for templates...');
    const storageListResult = await listNodeStorage(credentials, targetNode);

    let templateStorage = 'local';
    if (storageListResult.success) {
      const vztmplStorage = storageListResult.data.find(
        (s) => s.active && s.enabled && s.content.includes('vztmpl'),
      );
      if (vztmplStorage) {
        templateStorage = vztmplStorage.storage;
        console.log(`✓ Using storage '${templateStorage}' for templates`);
      }
    }

    // Pick a template from Proxmox's live catalog. Pre-selects the family
    // matching the existing volid (e.g. user has 24.04 -1 cached, mirror has -2).
    const selectionResult = await selectUbuntuApplianceFromCatalog(credentials, targetNode, {
      currentTemplate: extractTemplateFilename(currentConfig.lxc_template),
    });
    if (selectionResult.kind === 'cancelled') {
      p.cancel('Operation cancelled');
      return { success: false, error: 'Cancelled by user' };
    }
    if (selectionResult.kind === 'error') {
      return { success: false, error: selectionResult.message };
    }
    const templateFilename = selectionResult.choice.template;
    const lxcTemplate = buildTemplatePath(templateStorage, templateFilename);

    // Check if new template exists in storage.
    console.log(`\nChecking if template '${templateFilename}' exists...`);
    const templatesResult = await listAvailableTemplates(credentials, targetNode, templateStorage);

    let templateExists = false;
    if (templatesResult.success) {
      templateExists = templatesResult.data.some((t) => t.volid.includes(templateFilename));
    }

    if (!templateExists) {
      console.log(`✗ Template '${templateFilename}' not found`);

      const shouldDownload = await p.confirm({
        message: 'Download template now?',
        initialValue: true,
      });

      if (p.isCancel(shouldDownload) || !shouldDownload) {
        console.log(
          '\nTemplate not downloaded. Service will be updated but may fail verification.',
        );
      } else {
        const outcome = await runApplianceDownload({
          credentials,
          targetNode,
          templateStorage,
          templateFilename,
        });

        if (!outcome.ready) {
          const detail =
            outcome.reason === 'task-failed'
              ? `pveam download exited with status: ${outcome.exitStatus ?? 'unknown'}`
              : outcome.reason === 'started-failed'
                ? `Proxmox rejected the download request: ${outcome.startError ?? 'unknown error'}`
                : 'Template download did not complete in time';
          return {
            success: false,
            error: `${detail}\n\nTroubleshooting:\n  1. SSH into your Proxmox host and run: pveam update && pveam download ${templateStorage} ${templateFilename}\n  2. Re-try: celilo service reconfigure ${serviceId}\n  3. Check DNS and firewall settings on the Proxmox host`,
          };
        }
      }
    } else {
      console.log(`✓ Template '${templateFilename}' found`);
    }

    // Update service configuration
    await updateServiceProviderConfig(service.id, {
      default_target_node: targetNode,
      lxc_template: lxcTemplate,
      storage,
    });

    celiloOutro(
      `Service '${serviceId}' reconfigured successfully!\n\n` +
        `  Target node: ${targetNode}\n` +
        `  Storage: ${storage}\n` +
        `  Template: ${lxcTemplate}\n\n` +
        `Next steps:\n  - Verify: celilo service verify ${serviceId}\n  - Deploy: celilo module deploy <module-id>`,
    );

    return {
      success: true,
      message: `Reconfigured service: ${serviceId}`,
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to reconfigure service: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

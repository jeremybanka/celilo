/**
 * Service Reconfigure Command
 * Re-run the interactive interview for an existing service's provider configuration
 */

import * as p from '@clack/prompts';
import {
  buildTemplatePath,
  buildTemplateUrl,
  checkTaskStatus,
  downloadTemplate,
  extractTemplateFilename,
  listAvailableTemplates,
  listNodeStorage,
} from '../../api-clients/proxmox';
import {
  getContainerServiceByName,
  getServiceCredentials,
  updateServiceProviderConfig,
} from '../../services/container-service';
import { FuelGauge } from '../fuel-gauge';
import { conductorIntro, conductorOutro, promptText } from '../prompts';
import type { CommandResult } from '../types';
import { validateRequired } from '../validators';

interface ProxmoxCredentials {
  api_url: string;
  api_token_id: string;
  api_token_secret: string;
}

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
      error: 'Usage: conductor service reconfigure <service-id>',
    };
  }

  try {
    const service = await getContainerServiceByName(serviceId);
    if (!service) {
      return { success: false, error: `Service '${serviceId}' not found` };
    }

    if (service.providerName !== 'proxmox') {
      return {
        success: false,
        error: `Service reconfigure is currently only supported for Proxmox services (got: ${service.providerName})`,
      };
    }

    conductorIntro(`Reconfigure Service: ${service.name}`);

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

    // Detect current Ubuntu version from template filename
    const currentTemplateFile = extractTemplateFilename(currentConfig.lxc_template);
    const versionMatch = currentTemplateFile.match(/ubuntu-(\d+\.\d+)-/);
    const currentVersion = versionMatch?.[1] || '22.04';

    const ubuntuVersion = await p.select({
      message: 'Ubuntu LTS version for default template:',
      options: [
        { value: '24.04', label: 'Ubuntu 24.04 LTS (Noble Numbat)' },
        { value: '22.04', label: 'Ubuntu 22.04 LTS (Jammy Jellyfish)' },
        { value: '20.04', label: 'Ubuntu 20.04 LTS (Focal Fossa)' },
      ],
      initialValue: currentVersion,
    });

    if (p.isCancel(ubuntuVersion)) {
      p.cancel('Operation cancelled');
      return { success: false, error: 'Cancelled by user' };
    }

    // Find template storage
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

    const lxcTemplate = buildTemplatePath(templateStorage, ubuntuVersion as string);
    const templateFilename = extractTemplateFilename(lxcTemplate);

    // Check if new template exists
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
        const templateUrl = buildTemplateUrl(ubuntuVersion as string);
        const downloadResult = await downloadTemplate(
          credentials,
          targetNode,
          templateStorage,
          templateUrl,
        );

        if (!downloadResult.success) {
          return {
            success: false,
            error: `Failed to download template: ${downloadResult.message}\n\nTroubleshooting:\n  1. SSH into your Proxmox host and test: curl -I https://download.proxmox.com\n  2. Try downloading manually: pveam download ${templateStorage} ${templateFilename}\n  3. Check DNS and firewall settings on the Proxmox host`,
          };
        }

        const upid = downloadResult.data;
        const gauge = new FuelGauge(`Downloading ${templateFilename}`);
        gauge.start();

        let downloadComplete = false;
        let attempts = 0;

        while (!downloadComplete && attempts < 60) {
          await new Promise((resolve) => setTimeout(resolve, 5000));
          const statusResult = await checkTaskStatus(credentials, targetNode, upid);

          if (statusResult.success && statusResult.data.status === 'stopped') {
            if (statusResult.data.exitstatus === 'OK') {
              downloadComplete = true;
              gauge.stop(true);
            } else {
              gauge.stop(false);
              return {
                success: false,
                error: `Template download failed: ${statusResult.data.exitstatus}\n\nThis usually means the Proxmox host cannot reach download.proxmox.com.\n\nTroubleshooting:\n  1. Try a different Ubuntu version: conductor service reconfigure ${serviceId}\n  2. Download manually: pveam download ${templateStorage} ${templateFilename}\n  3. Check DNS and firewall settings on the Proxmox host`,
              };
            }
          } else {
            gauge.addOutput(`Status: downloading... (${attempts * 5}s elapsed)`);
          }
          attempts++;
        }

        if (!downloadComplete) {
          gauge.stop(false);
          return {
            success: false,
            error: 'Template download timed out after 5 minutes.',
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

    conductorOutro(
      `Service '${serviceId}' reconfigured successfully!\n\n` +
        `  Target node: ${targetNode}\n` +
        `  Storage: ${storage}\n` +
        `  Template: ${lxcTemplate}\n\n` +
        `Next steps:\n  - Verify: conductor service verify ${serviceId}\n  - Deploy: conductor module deploy <module-id>`,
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

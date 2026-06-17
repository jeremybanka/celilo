/**
 * Service Add Proxmox Command
 * Configure a Proxmox container service
 */

import * as p from '@clack/prompts';
import {
  buildProxmoxApiUrl,
  buildTemplatePath,
  listAvailableTemplates,
  listNodeStorage,
} from '../../api-clients/proxmox';
import type { NetworkZone } from '../../db/schema';
import {
  addContainerService,
  testConnection as testServiceConnection,
  updateVerificationStatus,
} from '../../services/container-service';
import { celiloIntro, celiloOutro, promptPassword, promptText } from '../prompts';
import type { CommandResult } from '../types';
import { validateRequired } from '../validators';
import {
  runApplianceDownload,
  selectUbuntuApplianceFromCatalog,
} from './proxmox-template-selection';
import { buildCloudInitTemplate, detectExistingVmTemplates } from './proxmox-vm-template-build';

/**
 * Handle service add proxmox command
 *
 * @param args - Command arguments (unused for interactive mode)
 * @param flags - Command flags
 */
export async function handleServiceAddProxmox(
  _args: string[],
  _flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    celiloIntro('Add Proxmox Container Service');

    // Prompt for service configuration
    const name = await promptText({
      message: 'Human-readable name:',
      defaultValue: 'Proxmox Home Lab',
      placeholder: 'Proxmox Home Lab',
      validate: validateRequired('Service name'),
    });

    // Prompt for zones (multi-select)
    const zones = await p.multiselect<NetworkZone>({
      message: 'Zones this service can provision to:',
      options: [
        { value: 'internal' as NetworkZone, label: 'internal' },
        { value: 'dmz' as NetworkZone, label: 'dmz' },
        { value: 'app' as NetworkZone, label: 'app' },
        { value: 'secure' as NetworkZone, label: 'secure' },
        { value: 'external' as NetworkZone, label: 'external' },
      ],
      required: true,
      initialValues: ['internal', 'dmz', 'app', 'secure'] as NetworkZone[], // Common defaults
    });

    if (p.isCancel(zones)) {
      p.cancel('Operation cancelled');
      return { success: false, error: 'Cancelled by user' };
    }

    console.log('\nProxmox Configuration');
    console.log('─────────────────────');

    const ipAddress = await promptText({
      message: 'Proxmox IP address:',
      placeholder: 'e.g., 192.168.1.100 or proxmox.local',
      validate: validateRequired('IP address'),
    });

    const port = await promptText({
      message: 'Proxmox API port:',
      defaultValue: '8006',
      placeholder: '8006',
      validate: (value): string | Error | undefined => {
        // validateRequired returns undefined for valid inputs (including undefined with defaults)
        const requiredError = validateRequired('Port')(value);
        if (requiredError !== undefined) return requiredError;

        // If value is undefined, default will be used - that's valid
        if (value === undefined) return undefined;

        const portNum = Number(value);
        if (Number.isNaN(portNum) || portNum < 1 || portNum > 65535) {
          return 'Port must be a number between 1 and 65535';
        }
        return undefined;
      },
    });

    // Build the full API URL
    const apiUrl = buildProxmoxApiUrl(ipAddress, Number(port));

    const apiTokenId = await promptText({
      message: 'API Token ID:',
      defaultValue: 'root@pam!celilo',
      placeholder: 'root@pam!celilo',
      validate: validateRequired('API token ID'),
    });

    const apiTokenSecret = await promptPassword({
      message: 'API Token Secret:',
      validate: validateRequired('API token secret'),
    });

    const targetNode = await promptText({
      message: 'Default target node:',
      defaultValue: 'pve',
      placeholder: 'pve',
      validate: validateRequired('Target node'),
    });

    const storage = await promptText({
      message: 'Default storage:',
      defaultValue: 'local-lvm',
      placeholder: 'local-lvm',
      validate: validateRequired('Storage'),
    });

    // Build credentials here — needed for VM template detection below and
    // for LXC template catalog lookup further down.
    const credentials = {
      api_url: apiUrl,
      api_token_id: apiTokenId,
      api_token_secret: apiTokenSecret,
    };

    // VM template for `requires.system.type: vm` modules.
    // Auto-detect existing templates on the node; offer to build if none found.
    // See v2/PROXMOX_VM_TEMPLATE.md.
    let vmTemplate: string | undefined;
    const existingTemplates = await detectExistingVmTemplates(credentials, targetNode);
    if (existingTemplates.length > 0) {
      const templateChoice = await p.select({
        message: 'VM template for VM-type modules:',
        options: [
          ...existingTemplates.map((t) => ({
            value: t.name,
            label: `${t.name} (VMID ${t.vmid})`,
          })),
          { value: '__build__', label: 'Build a new Ubuntu 24.04 cloud-init template now' },
          { value: '__skip__', label: 'Skip — I only need LXC modules' },
        ],
      });
      if (p.isCancel(templateChoice)) {
        p.cancel('Operation cancelled');
        return { success: false, error: 'Cancelled by user' };
      }
      if (templateChoice === '__build__') {
        vmTemplate = await buildCloudInitTemplate({
          credentials,
          nodeName: targetNode,
          diskStorage: storage,
        });
      } else if (templateChoice !== '__skip__') {
        vmTemplate = templateChoice;
      }
    } else {
      const shouldBuild = await p.confirm({
        message: 'No VM templates found. Build a Ubuntu 24.04 cloud-init template now? (~2–10 min)',
        initialValue: false,
      });
      if (p.isCancel(shouldBuild)) {
        p.cancel('Operation cancelled');
        return { success: false, error: 'Cancelled by user' };
      }
      if (shouldBuild) {
        vmTemplate = await buildCloudInitTemplate({
          credentials,
          nodeName: targetNode,
          diskStorage: storage,
        });
      } else {
        const manualEntry = await promptText({
          message: 'VM template name (optional — leave blank to skip):',
          placeholder: 'e.g., ubuntu-2404-cloudinit',
        });
        vmTemplate = manualEntry?.trim() || undefined;
      }
    }

    // Find storage that supports vztmpl content. We do this BEFORE prompting
    // for a template so the user only ever sees one storage in subsequent
    // messages, and so the saved volid uses the right storage.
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
      } else {
        console.log(`⚠ No storage found with 'vztmpl' support, using '${templateStorage}'`);
      }
    }

    // Pick a template from Proxmox's live catalog (replaces the old hardcoded
    // version select that built `-1`-revision URLs by hand).
    const selectionResult = await selectUbuntuApplianceFromCatalog(credentials, targetNode);
    if (selectionResult.kind === 'cancelled') {
      p.cancel('Operation cancelled');
      return { success: false, error: 'Cancelled by user' };
    }
    if (selectionResult.kind === 'error') {
      return { success: false, error: selectionResult.message };
    }
    const templateFilename = selectionResult.choice.template;
    const lxcTemplate = buildTemplatePath(templateStorage, templateFilename);

    // Check if the template is already cached in the chosen storage.
    console.log(`\nChecking if template '${templateFilename}' exists...`);
    const templatesResult = await listAvailableTemplates(credentials, targetNode, templateStorage);

    let templateExists = false;
    if (templatesResult.success) {
      templateExists = templatesResult.data.some((t) => t.volid.includes(templateFilename));
    }

    // Save the service FIRST so credentials aren't lost if the download fails.
    const service = await addContainerService({
      name,
      providerName: 'proxmox',
      zones: zones as unknown as NetworkZone[],
      apiCredentials: credentials,
      providerConfig: {
        default_target_node: targetNode,
        lxc_template: lxcTemplate,
        storage,
        ...(vmTemplate ? { vm_template: vmTemplate } : {}),
      },
    });

    console.log(`✓ Service '${service.serviceId}' saved\n`);

    let templateReady = templateExists;

    if (!templateExists) {
      console.log(`✗ Template '${templateFilename}' not found in storage '${templateStorage}'`);

      const shouldDownload = await p.confirm({
        message: 'Download template now?',
        initialValue: true,
      });

      if (p.isCancel(shouldDownload)) {
        p.cancel('Operation cancelled');
        return { success: false, error: 'Cancelled by user' };
      }

      if (shouldDownload) {
        const downloadOutcome = await runApplianceDownload({
          credentials,
          targetNode,
          templateStorage,
          templateFilename,
        });
        templateReady = downloadOutcome.ready;
      } else {
        console.log(
          '\nTemplate not downloaded. Service saved but will need a template before deployment.',
        );
      }

      if (!templateReady) {
        console.log(
          '\nTemplate is not available. The service has been saved but needs a template.\n',
        );
        console.log('Next steps:');
        console.log(
          `  1. Try a different version: celilo service reconfigure ${service.serviceId}`,
        );
        console.log(
          `  2. Download manually: ssh root@${ipAddress} pveam download ${templateStorage} ${templateFilename}`,
        );
        console.log(`  3. Then verify: celilo service verify ${service.serviceId}`);
      }
    } else {
      console.log(`✓ Template '${templateFilename}' found`);
    }

    // Test connection
    console.log('\nTesting connection...');
    const testResult = await testServiceConnection(service);
    await updateVerificationStatus(service.id, testResult);

    if (!testResult.success) {
      console.log(`✗ Connection test failed: ${testResult.message}`);
      console.log(
        '\nService saved but not verified. The service will not be used until verification succeeds.',
      );

      celiloOutro(
        `Service '${service.serviceId}' (${name}) added but not verified.\n\nNext steps:\n  - Fix the connection issue\n  - Re-verify: celilo service verify ${service.serviceId}\n  - Check status: celilo service list`,
      );
    } else {
      console.log(`✓ ${testResult.message}`);

      celiloOutro(
        `Service '${service.serviceId}' (${name}) added and verified successfully!\n\nService ID: ${service.serviceId}\n\nNext steps:\n  - Generate module: celilo module generate <module-id>\n  - List services: celilo service list`,
      );
    }

    return {
      success: true,
      message: `Added Proxmox service: ${service.id}`,
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to add Proxmox service: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

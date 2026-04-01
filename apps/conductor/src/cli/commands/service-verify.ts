/**
 * Service Verify Command
 * Re-verify a container service connection
 */

import * as p from '@clack/prompts';
import {
  buildTemplateUrl,
  checkTaskStatus,
  downloadTemplate,
  extractTemplateFilename,
} from '../../api-clients/proxmox';
import {
  type ProxmoxCredentials,
  getContainerServiceByServiceId,
  getServiceCredentials,
  verifyContainerService,
} from '../../services/container-service';
import { FuelGauge } from '../fuel-gauge';
import { conductorIntro, conductorOutro } from '../prompts';
import type { CommandResult } from '../types';

/**
 * Handle service verify command
 *
 * @param args - Command arguments: [serviceId]
 * @param flags - Command flags
 */
export async function handleServiceVerify(
  args: string[],
  _flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    conductorIntro('Verify Container Service');

    const serviceId = args[0];
    if (!serviceId) {
      return {
        success: false,
        error: 'Service ID is required\n\nUsage: conductor service verify <service-id>',
      };
    }

    // Look up service by ID
    const service = await getContainerServiceByServiceId(serviceId);
    if (!service) {
      return {
        success: false,
        error: `Service not found: ${serviceId}\n\nRun 'conductor service list' to see available services.`,
      };
    }

    console.log(`\nVerifying service: ${service.name} (${service.providerName})`);
    console.log('Testing connection...\n');

    // Verify the service
    const { service: updatedService, testResult } = await verifyContainerService(service.id);

    if (testResult.success) {
      console.log(`✓ ${testResult.message}`);
      console.log(`\nService verified at: ${updatedService.verifiedAt?.toISOString()}`);

      conductorOutro(
        `Service '${service.serviceId}' (${service.name}) verified successfully!\n\nThe service is now ready to use.`,
      );

      return {
        success: true,
        message: `Verified service: ${service.serviceId}`,
      };
    }

    console.log('✗ Connection test failed\n');
    console.log(testResult.message);

    // Check if error is about missing permissions (Proxmox)
    if (
      service.providerName === 'proxmox' &&
      testResult.message &&
      testResult.message.includes('missing required permissions')
    ) {
      conductorOutro(
        `Service '${service.serviceId}' verification failed due to insufficient API token permissions.\n\nSee instructions above to fix permissions, then try again:\n  conductor service verify ${service.serviceId}`,
      );

      return {
        success: false,
        error: 'API token has insufficient permissions (see details above)',
      };
    }

    // Check if error is about missing template
    if (
      service.providerName === 'proxmox' &&
      testResult.message &&
      testResult.message.includes('Template') &&
      testResult.message.includes('not found')
    ) {
      const shouldDownload = await p.confirm({
        message: 'Download missing template now?',
        initialValue: true,
      });

      if (p.isCancel(shouldDownload)) {
        conductorOutro('Verification cancelled');
        return { success: false, error: 'Cancelled by user' };
      }

      if (shouldDownload) {
        try {
          // Get credentials and config
          const credentials = (await getServiceCredentials(service.id)) as ProxmoxCredentials;
          const providerConfig = service.providerConfig as {
            default_target_node: string;
            lxc_template: string;
            storage: string;
          };

          // Extract template info
          const templateFilename = extractTemplateFilename(providerConfig.lxc_template);
          const templateParts = providerConfig.lxc_template.split(':');
          const templateStorage = templateParts[0] || 'local';

          // Detect Ubuntu version from template filename
          const versionMatch = templateFilename.match(/ubuntu-(\d+\.\d+)-/);
          if (!versionMatch) {
            return {
              success: false,
              error: 'Cannot auto-download: unrecognized template format',
            };
          }
          const ubuntuVersion = versionMatch[1];

          const templateUrl = buildTemplateUrl(ubuntuVersion);

          const downloadResult = await downloadTemplate(
            credentials,
            providerConfig.default_target_node,
            templateStorage,
            templateUrl,
          );

          if (!downloadResult.success) {
            return {
              success: false,
              error: `Failed to download template: ${downloadResult.message}`,
            };
          }

          // Wait for download to complete with fuel-gauge progress
          const upid = downloadResult.data;
          const gauge = new FuelGauge(`Downloading ${templateFilename}`);
          gauge.start();

          let downloadComplete = false;
          let attempts = 0;
          const maxAttempts = 60; // 5 minutes

          while (!downloadComplete && attempts < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, 5000));

            const statusResult = await checkTaskStatus(
              credentials,
              providerConfig.default_target_node,
              upid,
            );

            if (statusResult.success) {
              if (statusResult.data.status === 'stopped') {
                if (statusResult.data.exitstatus === 'OK') {
                  downloadComplete = true;
                  gauge.stop(true);
                } else {
                  gauge.stop(false);
                  return {
                    success: false,
                    error: `Template download failed: ${statusResult.data.exitstatus}\n\nThis usually means the Proxmox host cannot reach download.proxmox.com.\n\nTroubleshooting:\n  1. SSH into your Proxmox host and test: curl -I https://download.proxmox.com\n  2. Try downloading manually: pveam download ${templateStorage} ${templateFilename}\n  3. Choose a different Ubuntu version: conductor service reconfigure ${service.serviceId}\n  4. Check DNS and firewall settings on the Proxmox host`,
                  };
                }
              } else {
                gauge.addOutput(`Status: ${statusResult.data.status} (${attempts * 5}s elapsed)`);
              }
            } else {
              gauge.addOutput(`Waiting for status... (${attempts * 5}s elapsed)`);
            }

            attempts++;
          }

          if (!downloadComplete) {
            gauge.stop(false);
            return {
              success: false,
              error: `Template download timed out after 5 minutes.\n\nThe Proxmox host may have slow internet or connectivity issues.\nTry downloading manually: ssh root@<proxmox-host> pveam download ${templateStorage} ${templateFilename}`,
            };
          }

          // Retry verification
          console.log('\nRetrying verification...');
          const retryResult = await verifyContainerService(service.id);

          if (retryResult.testResult.success) {
            console.log(`✓ ${retryResult.testResult.message}`);
            conductorOutro(
              `Service '${service.serviceId}' (${service.name}) verified successfully!\n\nThe service is now ready to use.`,
            );
            return {
              success: true,
              message: `Verified service: ${service.serviceId}`,
            };
          }

          return {
            success: false,
            error: `Verification still failed: ${retryResult.testResult.message}`,
          };
        } catch (error) {
          return {
            success: false,
            error: `Template download failed: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
      }
    }

    conductorOutro(
      `Service '${service.serviceId}' verification failed.\n\nPlease check:\n  - Network connectivity\n  - API credentials\n  - Service configuration\n\nThen try again: conductor service verify ${service.serviceId}`,
    );

    return {
      success: false,
      error: 'Service verification failed (see details above)',
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to verify service: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

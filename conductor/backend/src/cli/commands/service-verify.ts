/**
 * Service Verify Command
 * Re-verify a container service connection
 */

import {
  getContainerServiceByServiceId,
  verifyContainerService,
} from '../../services/container-service';
import { conductorIntro, conductorOutro } from '../prompts';
import type { CommandResult} from '../types';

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

    console.log(`✗ Connection test failed: ${testResult.message}`);
    console.log(`\nError stored: ${updatedService.verificationError}`);

    conductorOutro(
      `Service '${service.serviceId}' verification failed.\n\nPlease check:\n  - Network connectivity\n  - API credentials\n  - Service configuration\n\nThen try again: conductor service verify ${service.serviceId}`,
    );

    return {
      success: false,
      error: `Verification failed: ${testResult.message}`,
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to verify service: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

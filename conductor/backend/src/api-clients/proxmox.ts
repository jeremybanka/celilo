/**
 * Proxmox API Client
 * Validates connection to Proxmox Virtual Environment
 */

import https from 'node:https';
import type { TestResult } from '../types/infrastructure';

export interface ProxmoxCredentials {
  api_url: string;
  api_token_id: string;
  api_token_secret: string;
}

/**
 * Test connection to Proxmox API
 * Makes a simple API call to verify credentials and connectivity
 */
export async function testProxmoxConnection(credentials: ProxmoxCredentials): Promise<TestResult> {
  try {
    const { api_url, api_token_id, api_token_secret } = credentials;

    // Build authorization header (Proxmox uses PVEAPIToken format)
    const authHeader = `PVEAPIToken=${api_token_id}=${api_token_secret}`;

    // Create HTTPS agent that accepts self-signed certificates
    // Proxmox typically uses self-signed certs in home lab environments
    const agent = new https.Agent({
      rejectUnauthorized: false,
    });

    // Call /api2/json/version endpoint (lightweight, doesn't require special permissions)
    const response = await fetch(`${api_url}/version`, {
      method: 'GET',
      headers: {
        Authorization: authHeader,
      },
      // @ts-expect-error - Bun's fetch supports agent but types don't reflect it
      agent,
    });

    if (!response.ok) {
      if (response.status === 401) {
        return {
          success: false,
          message: 'Authentication failed - check API token credentials',
          details: { status: response.status },
        };
      }

      return {
        success: false,
        message: `API request failed with status ${response.status}`,
        details: { status: response.status },
      };
    }

    const data = (await response.json()) as unknown;

    // Validate response structure
    if (
      typeof data !== 'object' ||
      data === null ||
      !('data' in data) ||
      typeof data.data !== 'object' ||
      data.data === null ||
      !('version' in data.data)
    ) {
      return {
        success: false,
        message: 'Unexpected API response format',
        details: { response: data },
      };
    }

    const responseData = data.data as { version: string; release?: string };

    return {
      success: true,
      message: `Connected to Proxmox VE ${responseData.version}`,
      details: {
        version: responseData.version,
        release: responseData.release,
      },
    };
  } catch (error) {
    if (error instanceof TypeError && error.message.includes('fetch')) {
      return {
        success: false,
        message: 'Network error - check URL and network connectivity',
        details: { error: error.message },
      };
    }

    return {
      success: false,
      message: `Connection test failed: ${error instanceof Error ? error.message : String(error)}`,
      details: { error: String(error) },
    };
  }
}

/**
 * Build Proxmox API URL from IP address and port
 * Automatically adds https:// and /api2/json
 */
export function buildProxmoxApiUrl(ipAddress: string, port = 8006): string {
  return `https://${ipAddress}:${port}/api2/json`;
}

/**
 * Test fixture: successful hook script
 */
export default async function successHook(context: {
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  logger: { info: (m: string) => void; success: (m: string) => void };
  vps_ip?: string;
}) {
  context.logger.info('Starting test hook');
  context.logger.success('Test hook completed');
  return { api_key: `test-key-for-${context.vps_ip ?? 'unknown'}` };
}

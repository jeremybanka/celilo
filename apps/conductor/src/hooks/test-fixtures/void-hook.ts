/**
 * Test fixture: hook script that returns nothing
 */
export default async function voidHook(context: {
  logger: { info: (m: string) => void };
}) {
  context.logger.info('Void hook ran');
}

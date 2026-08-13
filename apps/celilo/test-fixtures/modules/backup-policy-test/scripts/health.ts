/** Fixture hook — never invoked; the tests only read the manifest's policy. */
export default async function healthCheck(): Promise<{ status: string }> {
  return { status: 'healthy' };
}

export { RegistryStorage } from './storage';
export type { IndexEntry, ModuleVersion } from './storage';
export { TokenAuth } from './auth';
export { startServer, startFromEnv } from './server';
export {
  scanBootstrapDir,
  bootstrapIndexEntry,
  packageBootstrapModule,
} from './bootstrap';
export type { BootstrapEntry } from './bootstrap';

import { startFromEnv } from './server';

if (import.meta.main) {
  startFromEnv();
}

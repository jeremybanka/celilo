/**
 * Command registry — single source of truth for cele2e's command structure.
 * Used by completion, help, and coverage tests.
 */

export interface CommandDef {
  name: string;
  description: string;
  subcommands?: SubcommandDef[];
  flags?: FlagDef[];
}

export interface SubcommandDef {
  name: string;
  description: string;
}

export interface FlagDef {
  name: string;
  description: string;
}

export const COMMANDS: CommandDef[] = [
  {
    name: 'run',
    description: 'Run e2e tests — pass a module path or pattern, or --all-modules',
    flags: [
      { name: '--keep', description: 'Keep network running after tests' },
      { name: '--reuse', description: 'Reuse existing network if running' },
      { name: '--live', description: 'Use live (non-simulated) internet' },
      { name: '--published', description: 'Use published .netapp packages' },
      { name: '--all-modules', description: 'Run e2e tests for all modules with e2e/ directories' },
    ],
  },
  {
    name: 'up',
    description: 'Start interactive test network',
    subcommands: [
      { name: '--caddy', description: 'Start with caddy machine in DMZ' },
      { name: '--full-stack', description: 'Start with caddy, IDP, and DB machines' },
      { name: '--infrastructure', description: 'Start infrastructure only (default)' },
    ],
  },
  {
    name: 'down',
    description: 'Tear down running network',
    flags: [
      { name: '--keep', description: 'Stop containers but preserve volumes' },
      { name: '--all', description: 'Also stop competing module containers' },
    ],
  },
  {
    name: 'build-infra',
    description: 'Rebuild Docker images and package all modules as .netapps',
    flags: [
      { name: '--save', description: 'Save Docker images to tarball after build' },
      { name: '--skip-modules', description: 'Skip .netapp packaging (only rebuild Docker images)' },
    ],
  },
  {
    name: 'clear-timing',
    description: 'Clear saved timing history for test ETAs',
  },
  {
    name: 'shell',
    description: 'Shell into a running container (default: management)',
  },
  {
    name: 'status',
    description: 'Show network status and DNS health',
  },
  {
    name: 'load',
    description: 'Load cached Docker images from tarball',
  },
  {
    name: 'scaffold',
    description: 'Generate a new test file from template',
  },
  {
    name: 'version',
    description: 'Show cele2e version',
  },
  {
    name: 'completion',
    description: 'Generate shell completion script',
    subcommands: [
      { name: 'zsh', description: 'Generate zsh completion script' },
      { name: 'bash', description: 'Generate bash completion script' },
    ],
  },
];

export const UP_PRESETS = ['--caddy', '--full-stack', '--infrastructure'];

export const RUN_FLAGS = ['--keep', '--reuse', '--live', '--published', '--all-modules'];

export const DOWN_FLAGS = ['--keep', '--all'];

export const BUILD_INFRA_FLAGS = ['--save'];

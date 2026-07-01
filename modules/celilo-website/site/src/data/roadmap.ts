// Roadmap cards — built from GAS_TOWN_MAYOR.md + v2/V2_ROADMAP.md
// Groups: COMPLETED (v2 completion), NOW (active fronts), UPCOMING (what's next)

export interface RoadmapCard {
  title: string;
  description: string;
  status: 'shipped' | 'in-progress' | 'upcoming';
  icon: string;
  doc?: string; // v2/*.md filename
  label?: string; // Forgejo label filter
}

export interface RoadmapGroup {
  title: string;
  description: string;
  cards: RoadmapCard[];
}

export const roadmapGroups: RoadmapGroup[] = [
  {
    title: 'COMPLETED',
    description: 'v2 completion — the spine is built',
    cards: [
      {
        title: 'The Publish Pipeline',
        description: '`bun run publish` grew into a real plan/execute CLI with changesets, dry-run, and stale-detection.',
        status: 'shipped',
        icon: '📦',
        doc: 'PUBLILO_CLI.md',
      },
      {
        title: 'Management as a Module',
        description: 'celilo now manages itself; the control plane is just another celilo module.',
        status: 'shipped',
        icon: '🎛️',
        doc: 'MANAGEMENT_AS_NETAPP.md',
      },
      {
        title: 'Backup & Restore',
        description: 'A self-describing, encrypted backup envelope and a one-command `celilo restore`.',
        status: 'shipped',
        icon: '💾',
        doc: 'SYSTEM_BACKUP_TERRAFORM_STATE.md',
      },
      {
        title: 'The Great Migration',
        description: 'The fleet moved off a dev laptop onto a real management server (celilo-mgr), live, 7/7.',
        status: 'shipped',
        icon: '🚚',
        doc: 'CELILO_MGMT_MIGRATION.md',
      },
      {
        title: '`apt install celilo`',
        description: 'A signed Debian package and apt repo; the canonical production install path.',
        status: 'shipped',
        icon: '📦',
        doc: 'CELILO_APT_PACKAGE.md',
      },
      {
        title: 'One-Command Bootstrap',
        description: '`apt install celilo-bootstrap` self-deploys a working management box, zero prompts.',
        status: 'shipped',
        icon: '🚀',
        doc: 'CELILO_BOOTSTRAP_VIRTUAL_PACKAGE.md',
      },
      {
        title: 'Progressive Zone Disclosure',
        description: 'celilo stopped guessing your network; it discovers zones as a firewall reveals them.',
        status: 'shipped',
        icon: '🔍',
        doc: 'NETWORK_CONFIG_TO_FIREWALL.md',
      },
      {
        title: 'Event-Driven Hooks',
        description: 'Modules react to fleet events by running their own hooks, fault-isolated.',
        status: 'shipped',
        icon: '⚡',
        doc: 'EVENT_DRIVEN_HOOK_SUBSCRIPTIONS.md',
      },
      {
        title: 'Base-Module Aspects',
        description: 'Per-zone fleet configuration by module composition (e.g. every box in a zone gets the internal resolver).',
        status: 'shipped',
        icon: '🧩',
        doc: 'CELILO_BASE.md',
      },
      {
        title: 'Self-Hosted Forge',
        description: "celilo's source code now lives on celilo's own Forgejo. We host our own code.",
        status: 'shipped',
        icon: '🏛️',
        doc: 'CI_PIPELINE.md',
      },
      {
        title: 'Self-Hosted CI',
        description: 'A celilo-deployed runner + builder VM; every PR tests itself.',
        status: 'shipped',
        icon: '🔧',
        doc: 'FORGEJO_RUNNER.md',
      },
      {
        title: 'The Build Bus',
        description: 'Merge to the forge, and the fleet upgrades itself via a registry poll.',
        status: 'shipped',
        icon: '🚌',
        doc: 'BUILD_BUS.md',
      },
      {
        title: 'Systems, Not Machines',
        description: 'A module relates to any number of deployed systems; the old `target_ip` is gone.',
        status: 'shipped',
        icon: '🖥️',
        doc: 'MODULE_SYSTEMS_ADDRESSING.md',
      },
      {
        title: 'The npm Cache',
        description: 'A self-hosted read-through npm proxy.',
        status: 'shipped',
        icon: '📚',
        doc: 'NPM_CACHE_NODE.md',
      },
    ],
  },
  {
    title: 'NOW',
    description: "What we're doing — the five active fronts",
    cards: [
      {
        title: 'It Was DNS',
        description: 'Untangling split-horizon and the firewall `natIp` so LAN devices reach celilo sites without a VPN.',
        status: 'in-progress',
        icon: '🔧',
        label: 'dns',
      },
      {
        title: 'Honest Tests',
        description: 'The e2e-confidence push; a suite that can\'t lie.',
        status: 'in-progress',
        icon: '✅',
        label: 'e2e-confidence',
      },
      {
        title: 'Builder Hardening',
        description: 'Making self-hosted CI reliable on real hardware.',
        status: 'in-progress',
        icon: '🔨',
      },
      {
        title: 'Finishing the Migration',
        description: 'Closing the reactive/derived-state gaps the cutover exposed.',
        status: 'in-progress',
        icon: '🚚',
      },
      {
        title: 'Unified Management',
        description: 'Modules stop hand-writing SSH; remote work goes through typed primitives.',
        status: 'in-progress',
        icon: '🎯',
      },
      {
        title: 'Celilo as a Server',
        description: 'A typed API the CLI, MCP, and e2e all speak.',
        status: 'in-progress',
        icon: '🌐',
      },
      {
        title: 'The Ponytail Pass',
        description: 'Deleting what we don\'t need.',
        status: 'in-progress',
        icon: '✂️',
      },
    ],
  },
  {
    title: 'UPCOMING',
    description: "What's next",
    cards: [
      {
        title: 'CI Publish Workflow',
        description: 'Automated CI workflow to publish packages on merge.',
        status: 'upcoming',
        icon: '🔄',
        doc: 'CI_PIPELINE.md',
      },
      {
        title: 'Automated `.deb` Publishing',
        description: 'CI automatically builds and publishes Debian packages.',
        status: 'upcoming',
        icon: '📦',
        doc: 'CELILO_APT_PACKAGE.md',
      },
      {
        title: 'The Reference App',
        description: 'lunacycle CD demo showing the full build-bus in action.',
        status: 'upcoming',
        icon: '🎯',
      },
      {
        title: 'npm: Write-Through Publish',
        description: 'The npm cache becomes a publishing endpoint.',
        status: 'upcoming',
        icon: '📝',
        doc: 'NPM_CACHE_NODE.md',
      },
      {
        title: 'npm: Security Scanner',
        description: 'Automated vulnerability scanning for cached packages.',
        status: 'upcoming',
        icon: '🔒',
        doc: 'NPM_CACHE_NODE.md',
      },
      {
        title: '`npm_registry` Capability',
        description: 'Modules can declare npm registry dependencies.',
        status: 'upcoming',
        icon: '🔗',
        doc: 'NPM_CACHE_NODE.md',
      },
      {
        title: 'Proxmox Capacity & Lifecycle',
        description: 'Safe resize, node cordon, LXC migration.',
        status: 'upcoming',
        icon: '⚙️',
        doc: 'PROXMOX_CAPACITY_AND_LIFECYCLE.md',
      },
      {
        title: 'Module Versioning',
        description: 'Make `manifest.yml#version` the sourced payload version.',
        status: 'upcoming',
        icon: '📋',
      },
      {
        title: 'Modules Ship Their e2e Fixtures',
        description: 'Modules own their e2e variants; cele2e fetches from celilo.computer.',
        status: 'upcoming',
        icon: '🧪',
        doc: 'MODULES_SHIP_E2E_FIXTURES.md',
      },
      {
        title: 'e2e Static Check',
        description: 'Catch ordering/config mistakes before Docker boots.',
        status: 'upcoming',
        icon: '🔍',
        doc: 'E2E_STATIC_CHECK.md',
      },
      {
        title: 'Scheduled Backups',
        description: 'Automated backup scheduling via event system.',
        status: 'upcoming',
        icon: '⏰',
      },
      {
        title: 'celilo-bot Service Account',
        description: 'Automated service account for CI/CD operations.',
        status: 'upcoming',
        icon: '🤖',
      },
      {
        title: 'Vantage-Point Network Assertions',
        description: 'Test assertions from multiple network perspectives.',
        status: 'upcoming',
        icon: '👁️',
      },
      {
        title: 'Fleet Drift Detection',
        description: 'Detect when deployed state drifts from desired state.',
        status: 'upcoming',
        icon: '📊',
      },
    ],
  },
];

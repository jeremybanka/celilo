// Roadmap cards — built from openspec/changes/
// Groups: COMPLETED (v2 completion), NOW (active fronts), UPCOMING (what's next)

export interface RoadmapCard {
  title: string;
  description: string;
  status: 'shipped' | 'in-progress' | 'upcoming';
  icon: string;
  date: string; // YYYY-MM format for ordering and month markers
  doc?: string; // v2/*.md filename
  label?: string; // Forgejo label filter
}

export interface RoadmapGroup {
  title: string;
  description: string;
  cards: RoadmapCard[];
}

// ponytail: sort by date string (YYYY-MM naturally sorts chronologically)
function sortByDate(cards: RoadmapCard[]): RoadmapCard[] {
  return [...cards].sort((a, b) => a.date.localeCompare(b.date));
}

const roadmapGroupsRaw: RoadmapGroup[] = [
  {
    title: 'COMPLETED',
    description: 'v2 completion — the spine is built',
    cards: [
      {
        title: 'Management as a Module',
        description: 'celilo now manages itself; the control plane is just another celilo module.',
        status: 'shipped',
        icon: '🎛️',
        date: '2025-03',
        doc: 'MANAGEMENT_AS_NETAPP.md',
      },
      {
        title: 'Backup & Restore',
        description:
          'A self-describing, encrypted backup envelope and a one-command `celilo restore`.',
        status: 'shipped',
        icon: '💾',
        date: '2025-03',
        doc: 'SYSTEM_BACKUP_TERRAFORM_STATE.md',
      },
      {
        title: '`apt install celilo`',
        description: 'A signed Debian package and apt repo; the canonical production install path.',
        status: 'shipped',
        icon: '📦',
        date: '2025-04',
        doc: 'CELILO_APT_PACKAGE.md',
      },
      {
        title: 'Progressive Zone Disclosure',
        description:
          'celilo stopped guessing your network; it discovers zones as a firewall reveals them.',
        status: 'shipped',
        icon: '🔍',
        date: '2025-04',
        doc: 'NETWORK_CONFIG_TO_FIREWALL.md',
      },
      {
        title: 'Event-Driven Hooks',
        description: 'Modules react to fleet events by running their own hooks, fault-isolated.',
        status: 'shipped',
        icon: '⚡',
        date: '2025-04',
        doc: 'EVENT_DRIVEN_HOOK_SUBSCRIPTIONS.md',
      },
      {
        title: 'Base-Module Aspects',
        description:
          'Per-zone fleet configuration by module composition (e.g. every box in a zone gets the internal resolver).',
        status: 'shipped',
        icon: '🧩',
        date: '2025-04',
        doc: 'CELILO_BASE.md',
      },
      {
        title: 'Self-Hosted Forge',
        description:
          "celilo's source code now lives on celilo's own Forgejo. We host our own code.",
        status: 'shipped',
        icon: '🏛️',
        date: '2025-05',
        doc: 'CI_PIPELINE.md',
      },
      {
        title: 'Self-Hosted CI',
        description: 'A celilo-deployed runner + builder VM; every PR tests itself.',
        status: 'shipped',
        icon: '🔧',
        date: '2025-05',
        doc: 'FORGEJO_RUNNER.md',
      },
      {
        title: 'It Was DNS',
        description:
          'Untangled split-horizon and the firewall `natIp` so LAN devices reach celilo sites without a VPN.',
        status: 'shipped',
        icon: '🔧',
        date: '2025-05',
        label: 'dns',
      },
      {
        title: 'Vantage-Point Network Assertions',
        description: 'Test assertions from multiple network perspectives; shipped in cele2e suite.',
        status: 'shipped',
        icon: '👁️',
        date: '2025-06',
      },
    ],
  },
  {
    title: 'NOW',
    description: "What we're doing — the five active fronts",
    cards: [
      {
        title: 'Honest Tests',
        description: "The e2e-confidence push; a suite that can't lie.",
        status: 'in-progress',
        icon: '✅',
        date: '2025-06',
        label: 'e2e-confidence',
      },
      {
        title: 'Builder Hardening',
        description: 'Making self-hosted CI reliable on real hardware.',
        status: 'in-progress',
        icon: '🔨',
        date: '2025-06',
      },
      {
        title: 'Unified Management',
        description: 'Modules stop hand-writing SSH; remote work goes through typed primitives.',
        status: 'in-progress',
        icon: '🎯',
        date: '2025-06',
      },
      {
        title: 'Celilo as a Server',
        description: 'A typed API the CLI, MCP, and e2e all speak.',
        status: 'in-progress',
        icon: '🌐',
        date: '2025-06',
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
        date: '2025-07',
        doc: 'CI_PIPELINE.md',
      },
      {
        title: 'Automated `.deb` Publishing',
        description: 'CI automatically builds and publishes Debian packages.',
        status: 'upcoming',
        icon: '📦',
        date: '2025-07',
        doc: 'CELILO_APT_PACKAGE.md',
      },
      {
        title: 'The Reference App',
        description: 'lunacycle CD demo showing the full build-bus in action.',
        status: 'upcoming',
        icon: '🎯',
        date: '2025-08',
      },
      {
        title: 'npm: Write-Through Publish',
        description: 'The npm cache becomes a publishing endpoint.',
        status: 'upcoming',
        icon: '📝',
        date: '2025-08',
        doc: 'NPM_CACHE_NODE.md',
      },
      {
        title: 'npm: Security Scanner',
        description: 'Automated vulnerability scanning for cached packages.',
        status: 'upcoming',
        icon: '🔒',
        date: '2025-08',
        doc: 'NPM_CACHE_NODE.md',
      },
      {
        title: '`npm_registry` Capability',
        description: 'Modules can declare npm registry dependencies.',
        status: 'upcoming',
        icon: '🔗',
        date: '2025-08',
        doc: 'NPM_CACHE_NODE.md',
      },
      {
        title: 'Proxmox Capacity & Lifecycle',
        description: 'Safe resize, node cordon, LXC migration.',
        status: 'upcoming',
        icon: '⚙️',
        date: '2025-09',
        doc: 'PROXMOX_CAPACITY_AND_LIFECYCLE.md',
      },
      {
        title: 'Module Versioning',
        description: 'Make `manifest.yml#version` the sourced payload version.',
        status: 'upcoming',
        icon: '📋',
        date: '2025-09',
      },
      {
        title: 'Modules Ship Their e2e Fixtures',
        description: 'Modules own their e2e variants; cele2e fetches from celilo.computer.',
        status: 'upcoming',
        icon: '🧪',
        date: '2025-09',
        doc: 'MODULES_SHIP_E2E_FIXTURES.md',
      },
      {
        title: 'e2e Static Check',
        description: 'Catch ordering/config mistakes before Docker boots.',
        status: 'upcoming',
        icon: '🔍',
        date: '2025-10',
        doc: 'E2E_STATIC_CHECK.md',
      },
      {
        title: 'Scheduled Backups',
        description: 'Automated backup scheduling via event system.',
        status: 'upcoming',
        icon: '⏰',
        date: '2025-10',
      },
      {
        title: 'celilo-bot Service Account',
        description: 'Automated service account for CI/CD operations.',
        status: 'upcoming',
        icon: '🤖',
        date: '2025-10',
      },
      {
        title: 'Fleet Drift Detection',
        description: 'Detect when deployed state drifts from desired state.',
        status: 'upcoming',
        icon: '📊',
        date: '2025-11',
      },
    ],
  },
];

// Export with cards sorted chronologically by date
export const roadmapGroups = roadmapGroupsRaw.map((group) => ({
  ...group,
  cards: sortByDate(group.cards),
}));

// Flat list for the detail route's getStaticPaths / slug lookups.
export const allRoadmapCards: RoadmapCard[] = roadmapGroups.flatMap((g) => g.cards);

// ponytail: slug derived from title; renaming a card's title orphans its
// detail md (filename won't match). Add an explicit `slug` field if titles churn.
export function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

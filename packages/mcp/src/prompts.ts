/**
 * Guided prompts — the multi-step workflows from D5 (Slice 3). Each frames a
 * common operator task and points the model at the right resources (grounding
 * docs + live gather) and tools, so composition stays in a prompt rather than a
 * single mega-tool (open question 3 → "use a prompt for composition").
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

/** One user message from a list of lines (bodies contain backticks, so no template literal). */
function userText(lines: string[]): GetPromptResult {
  return { messages: [{ role: 'user', content: { type: 'text', text: lines.join('\n') } }] };
}

const moduleArg = { module: z.string().optional().describe('Target module id (e.g. caddy)') };

/** Register the guided prompts on `server` (D5, plus alerting setup). */
export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    'deploy-a-module',
    {
      title: 'Deploy a module',
      description: 'Guided module deployment on the live celilo fleet.',
      argsSchema: moduleArg,
    },
    ({ module }): GetPromptResult =>
      userText([
        `Deploy ${module ? `the ${module} module` : 'a module'} on the celilo fleet.`,
        '',
        'Ground yourself first, then act:',
        "1. Read `celilo://docs/core-modules` for the module's provides/requires and role, and `celilo://docs/subsystems` for how deploys work (placement, IPAM, DNS, capabilities).",
        '2. Read `celilo://live/modules` and `celilo://live/capabilities` to see what is already deployed and which required capabilities are satisfied.',
        '3. If a required capability is missing, deploy its provider module first (dependency order matters).',
        '4. Run the deploy via the module deploy tool, then confirm with `celilo://live/status`.',
      ]),
  );

  server.registerPrompt(
    'set-up-alerting',
    {
      title: 'Set up alerting',
      description: 'Walk an operator through alerting: who gets told, how, and in what order.',
    },
    (): GetPromptResult =>
      userText([
        'Help me set up celilo alerting so I find out when something breaks.',
        '',
        'Ground yourself first, then act:',
        '1. Read `celilo://docs/alerting` — it covers people, routes, escalation policies, monitors, and what ack / silence / resolve each mean. Do not guess at the CLI shape; the guide has it.',
        '2. Check what exists already: list people, routes, escalation policies and monitors before creating anything.',
        '3. A transport module must be deployed before a route can use it — read `celilo://docs/core-modules` for what each provides. Signal needs a one-time manual device link (a QR scan) that CANNOT be automated; tell the operator when they have reached that step rather than trying to do it.',
        '4. Create in dependency order: person → route → escalation policy → steps → assign to monitors.',
        '5. Verify by running a monitor and reading the alert list. An unlinked transport reports DEGRADED, which is expected before the QR scan — not a failure to debug.',
        '',
        'Two things to tell the operator rather than decide for them: quiet hours (they defer the message, never the escalation clock) and which routes may page for warnings vs criticals only.',
      ]),
  );

  server.registerPrompt(
    'troubleshoot-failed-deploy',
    {
      title: 'Troubleshoot a failed deploy',
      description: 'Quick assessment of why a module deploy failed.',
      argsSchema: moduleArg,
    },
    ({ module }): GetPromptResult =>
      userText([
        `A ${module ? `${module} ` : ''}module deploy failed. Assess the likely cause.`,
        '',
        "1. Read `celilo://live/status` for the module's current state and `celilo://live/events` for the recent deploy/error events.",
        '2. Read `celilo://live/capabilities` — is a required capability unresolved? Cross-check requires in `celilo://docs/core-modules`.',
        '3. Consult `celilo://docs/subsystems` for the subsystem involved (DNS, firewall, IPAM, secrets) and its common failure modes.',
        '4. Report the most likely root cause and the concrete next command to fix it — do not just restate the error.',
      ]),
  );

  server.registerPrompt(
    'upgrade-npm-modules',
    {
      title: 'Upgrade npm modules',
      description: 'Sweep the registry and redeploy modules in dependency order.',
    },
    (): GetPromptResult =>
      userText([
        'Upgrade the npm-published celilo modules on the server.',
        '',
        '1. Read `celilo://live/modules` and `celilo://live/capabilities` to establish the current fleet and dependency order.',
        '2. Run the registry sweep (`module update`) to pull the latest published module versions.',
        '3. Redeploy affected modules with the module deploy tool, providers before consumers.',
        '4. Verify with `celilo://live/status`. These are write operations — they route through the read-write principal.',
      ]),
  );

  server.registerPrompt(
    'upgrade-apt-packages',
    {
      title: 'Upgrade apt packages',
      description: 'Upgrade the celilo apt packages and apply pending migrations.',
    },
    (): GetPromptResult =>
      userText([
        'Upgrade the celilo apt packages (`celilo`, `celilo-bootstrap`) on the server.',
        '',
        '1. Run the `celilo_apt_upgrade` tool. It runs the apt chain (`apt-get update`, then `--only-upgrade install celilo celilo-bootstrap`) plus a migration-apply step, since the postinst does not auto-apply migrations.',
        '2. It is a write operation — it routes through the read-write principal, backed by a scoped sudo grant the management server ships.',
        '3. After the upgrade, confirm the server is healthy via `celilo://live/status` and check `celilo://live/events` for migration output.',
      ]),
  );

  server.registerPrompt(
    'assess-fleet-health',
    {
      title: 'Assess fleet health',
      description: 'Read-only health assessment across the whole celilo fleet.',
    },
    (): GetPromptResult =>
      userText([
        'Give a read-only health assessment of the celilo fleet.',
        '',
        '1. Read `celilo://live/status` (system + module states), `celilo://live/modules`, `celilo://live/capabilities` (unresolved wiring), and `celilo://live/events` (recent activity/errors).',
        "2. Use `celilo://docs/core-modules` to judge whether each deployed module's requires are satisfied.",
        '3. Summarize: what is healthy, what is degraded or has unresolved capabilities, and the highest-priority follow-up. No changes — this is assessment only.',
      ]),
  );

  server.registerPrompt(
    'swap-a-capability-provider',
    {
      title: 'Swap a capability provider',
      description:
        'Replace the module providing a capability (e.g. a new edge router) without uninstalling its consumers.',
      argsSchema: {
        old: z
          .string()
          .optional()
          .describe('Module id of the provider being replaced (e.g. greenwave)'),
        new: z.string().optional().describe('Module id of the replacement provider (e.g. axon)'),
      },
    },
    ({ old, new: replacement }): GetPromptResult =>
      userText([
        `Replace the capability provider ${old ?? '<old>'} with ${replacement ?? '<new>'} on the celilo fleet.`,
        '',
        'This is the deliberate substitute for a `module replace` command, which celilo does NOT have. Follow the steps in order — the ordering is the whole point, and skipping a step leaves consumers bound to a provider that is gone.',
        '',
        'Why the obvious approaches do not work, so you do not try them:',
        '- `module remove <old>` on its own is REFUSED while any unpaused module depends on its capabilities, and `--force` does not reach that guard.',
        '- Installing the replacement alongside does NOT take over. Provider selection is by row order, so the old provider keeps the role and the new one sits inert.',
        '',
        'Ground yourself first:',
        '1. Read `celilo://live/capabilities` and `celilo://docs/core-modules` to see exactly which modules consume what the old provider offers. Consumers that declare it under `optional:` count too.',
        '',
        'Then, in this order:',
        '2. `celilo_module_pause` on the old provider with `cascade: true` and a `reason`. Run it with `dry_run: true` FIRST and read the ordered plan back to the operator — it names every module that will be affected, consumers before providers. Pausing quiesces the control plane only; the containers keep running and keep serving, so this is not an outage.',
        '3. `celilo_module_remove` the old provider. It now succeeds, because a paused module does not count as a dependent.',
        '   If the removal REFUSES because the old provider\'s `on_uninstall` hook failed, do NOT immediately retry with `--force`. The hook is what withdraws that module\'s cross-module state (port forwards, DNS records, web routes), and a failure means some of it may still be out there with no record of how much. The module is left marked ERROR and is NOT removed. Report the failure to the operator, help them inspect and clean up what the hook left behind, and only then re-run with `--force` — which means "this has been remediated by hand; drop the record anyway", not "try again".',
        '   A hardware swap is the one case where `--force` is expected up front: if the old device is physically gone, its driver cannot authenticate to withdraw anything, and there is nothing left on it to orphan. Say that explicitly when you use it, rather than passing it as a convenience flag.',
        '4. `celilo_module_import`, then configure, then `celilo_module_deploy` the replacement. Give it the config the old provider had (credentials, addresses) — that does NOT travel automatically.',
        '5. `celilo_module_unpause` with `cascade: true` on the replacement. This REDEPLOYS each consumer, which is what rebinds it to the new provider and recreates provider-local state (port forwards, DHCP-handed-out DNS) from the consumers that own it. Providers come back before consumers.',
        '',
        'Verify by the real signal, never by a zero exit:',
        '6. Confirm the state off the DEVICE or the endpoint — list the port forwards on the new router, dig the record, curl the service. A successful command is not evidence the forward exists.',
        '7. Run `celilo_system_doctor`. It reports a FAILURE for any module still paused, so a clean doctor is how you know the cascade finished. If an unpause failed, that module stayed paused rather than going live mis-bound — fix the cause and re-run the same cascade, which completes only the outstanding work.',
      ]),
  );
}

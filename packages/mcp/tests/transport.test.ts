import { describe, expect, test } from 'bun:test';
import { answersRenderer, sshArgs } from '../src/transport';

describe('sshArgs', () => {
  test('disables ssh connection multiplexing so ro/rw principals never share a master (ce-h86)', () => {
    const args = sshArgs('/keys/celilo-mcp-rw', 'celilo-api@celilo-mgr');
    // The load-bearing pair: without these an operator "Host * ControlMaster
    // auto" collapses both principals onto the first (RO) master -> writes
    // silently execute as RO and get denied (126).
    expect(args).toContain('ControlMaster=no');
    expect(args).toContain('ControlPath=none');
    // Still forces the right key and dest.
    expect(args).toContain('IdentitiesOnly=yes');
    expect(args.slice(-2)).toEqual(['/keys/celilo-mcp-rw', 'celilo-api@celilo-mgr']);
    expect(args).toContain('-i');
  });
});

describe('answersRenderer — the MCP driver answers its own interviews', () => {
  const question = {
    type: 'interview' as const,
    id: 'q1',
    scope: 'module-upgrade:iptables',
    key: 'apply_breaking',
    kind: 'confirm' as const,
    message: 'Apply breaking update for iptables (1.0.2+9 → 2.0.0+1)?',
    defaultValue: 'false',
  };

  test('answers from the pre-staged map, so no human is needed', async () => {
    const answer = await answersRenderer({
      'module-upgrade:iptables.apply_breaking': true,
    })(question);
    expect(answer).toBe(true);
  });

  // An agent driving a rollout has no side channel mid-tool-call. Rather than
  // inventing an answer (which produced a fabricated "operator declined"), the
  // renderer aborts and names the key to supply on the next call.
  test('an unstaged question aborts and names the key to supply', async () => {
    const render = answersRenderer({ 'some-other:key': true });
    expect(render(question)).rejects.toThrow('module-upgrade:iptables.apply_breaking');
    expect(render(question)).rejects.toThrow(/Re-run this tool with answers/);
  });
});

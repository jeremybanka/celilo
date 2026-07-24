import { describe, expect, test } from 'bun:test';
import { sshArgs } from '../src/transport';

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

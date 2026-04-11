import { describe, expect, test } from 'bun:test';
import {
  needsEscaping,
  safeShellEscape,
  shellEscape,
  shellEscapeArray,
  validatePath,
} from './shell';

describe('shellEscape', () => {
  describe('simple paths', () => {
    test('escapes path without special characters', () => {
      expect(shellEscape('/tmp/test')).toBe("'/tmp/test'");
    });

    test('escapes absolute path', () => {
      expect(shellEscape('/usr/local/bin/conductor')).toBe("'/usr/local/bin/conductor'");
    });

    test('escapes relative path', () => {
      expect(shellEscape('./modules/homebridge')).toBe("'./modules/homebridge'");
    });

    test('escapes path with numbers', () => {
      expect(shellEscape('/tmp/test123')).toBe("'/tmp/test123'");
    });
  });

  describe('paths with spaces', () => {
    test('escapes path with single space', () => {
      expect(shellEscape('/tmp/test module')).toBe("'/tmp/test module'");
    });

    test('escapes path with multiple spaces', () => {
      expect(shellEscape('/tmp/test  module  build')).toBe("'/tmp/test  module  build'");
    });

    test('escapes macOS Application Support path', () => {
      expect(shellEscape('/Users/user/Library/Application Support/conductor')).toBe(
        "'/Users/user/Library/Application Support/conductor'",
      );
    });

    test('escapes path with leading space', () => {
      expect(shellEscape(' /tmp/test')).toBe("' /tmp/test'");
    });

    test('escapes path with trailing space', () => {
      expect(shellEscape('/tmp/test ')).toBe("'/tmp/test '");
    });
  });

  describe('paths with quotes', () => {
    test('escapes path with single quote', () => {
      expect(shellEscape("/tmp/Bob's Files")).toBe("'/tmp/Bob'\\''s Files'");
    });

    test('escapes path with double quote', () => {
      expect(shellEscape('/tmp/"quoted"')).toBe('\'/tmp/"quoted"\'');
    });

    test('escapes path with multiple single quotes', () => {
      expect(shellEscape("/tmp/Bob's Alice's Files")).toBe("'/tmp/Bob'\\''s Alice'\\''s Files'");
    });

    test('escapes path with mixed quotes', () => {
      expect(shellEscape('/tmp/Bob\'s "Files"')).toBe("'/tmp/Bob'\\''s \"Files\"'");
    });
  });

  describe('paths with special characters', () => {
    test('escapes path with dollar sign', () => {
      expect(shellEscape('/tmp/$VAR')).toBe("'/tmp/$VAR'");
    });

    test('escapes path with backtick', () => {
      expect(shellEscape('/tmp/`cmd`')).toBe("'/tmp/`cmd`'");
    });

    test('escapes path with exclamation mark', () => {
      expect(shellEscape('/tmp/test!')).toBe("'/tmp/test!'");
    });

    test('escapes path with ampersand', () => {
      expect(shellEscape('/tmp/test&bg')).toBe("'/tmp/test&bg'");
    });

    test('escapes path with pipe', () => {
      expect(shellEscape('/tmp/test|pipe')).toBe("'/tmp/test|pipe'");
    });

    test('escapes path with semicolon', () => {
      expect(shellEscape('/tmp/test;cmd')).toBe("'/tmp/test;cmd'");
    });

    test('escapes path with angle brackets', () => {
      expect(shellEscape('/tmp/<file>')).toBe("'/tmp/<file>'");
    });

    test('escapes path with parentheses', () => {
      expect(shellEscape('/tmp/(group)')).toBe("'/tmp/(group)'");
    });

    test('escapes path with brackets', () => {
      expect(shellEscape('/tmp/[test]')).toBe("'/tmp/[test]'");
    });

    test('escapes path with braces', () => {
      expect(shellEscape('/tmp/{a,b}')).toBe("'/tmp/{a,b}'");
    });

    test('escapes path with asterisk', () => {
      expect(shellEscape('/tmp/*')).toBe("'/tmp/*'");
    });

    test('escapes path with question mark', () => {
      expect(shellEscape('/tmp/test?')).toBe("'/tmp/test?'");
    });

    test('escapes path with tilde', () => {
      expect(shellEscape('~/Documents')).toBe("'~/Documents'");
    });

    test('escapes path with hash', () => {
      expect(shellEscape('/tmp/#comment')).toBe("'/tmp/#comment'");
    });

    test('escapes path with backslash', () => {
      expect(shellEscape('/tmp\\test')).toBe("'/tmp\\test'");
    });
  });

  describe('edge cases', () => {
    test('throws on empty string', () => {
      expect(() => shellEscape('')).toThrow('Cannot escape empty or null path');
    });

    test('escapes path with only spaces', () => {
      expect(shellEscape('   ')).toBe("'   '");
    });

    test('escapes path with newline', () => {
      expect(shellEscape('/tmp/test\nline')).toBe("'/tmp/test\nline'");
    });

    test('escapes path with tab', () => {
      expect(shellEscape('/tmp/test\tfile')).toBe("'/tmp/test\tfile'");
    });

    test('escapes unicode characters', () => {
      expect(shellEscape('/tmp/test™')).toBe("'/tmp/test™'");
    });

    test('escapes emoji in path', () => {
      expect(shellEscape('/tmp/test-😀-file')).toBe("'/tmp/test-😀-file'");
    });
  });

  describe('real-world examples', () => {
    test('escapes typical module path with spaces', () => {
      const path = '/Users/user/Library/Application Support/conductor/modules/test module';
      expect(shellEscape(path)).toBe(
        "'/Users/user/Library/Application Support/conductor/modules/test module'",
      );
    });

    test('escapes build directory with spaces', () => {
      const path = '/tmp/conductor modules/caddy/build';
      expect(shellEscape(path)).toBe("'/tmp/conductor modules/caddy/build'");
    });

    test('escapes Windows-style path (if encountered)', () => {
      const path = 'C:\\Program Files\\Conductor';
      expect(shellEscape(path)).toBe("'C:\\Program Files\\Conductor'");
    });
  });
});

describe('shellEscapeArray', () => {
  test('escapes array of simple paths', () => {
    const paths = ['/tmp/test1', '/tmp/test2', '/tmp/test3'];
    expect(shellEscapeArray(paths)).toEqual(["'/tmp/test1'", "'/tmp/test2'", "'/tmp/test3'"]);
  });

  test('escapes array of paths with spaces', () => {
    const paths = ['/tmp/test one', '/tmp/test two'];
    expect(shellEscapeArray(paths)).toEqual(["'/tmp/test one'", "'/tmp/test two'"]);
  });

  test('escapes empty array', () => {
    expect(shellEscapeArray([])).toEqual([]);
  });

  test('escapes array with mixed path types', () => {
    const paths = ['/tmp/simple', '/tmp/with spaces', "/tmp/with'quote", '/tmp/$special'];
    expect(shellEscapeArray(paths)).toEqual([
      "'/tmp/simple'",
      "'/tmp/with spaces'",
      "'/tmp/with'\\''quote'",
      "'/tmp/$special'",
    ]);
  });
});

describe('needsEscaping', () => {
  test('returns false for simple path', () => {
    expect(needsEscaping('/tmp/test')).toBe(false);
  });

  test('returns false for path with only alphanumeric and slashes', () => {
    expect(needsEscaping('/usr/local/bin/test123')).toBe(false);
  });

  test('returns false for path with hyphens and underscores', () => {
    expect(needsEscaping('/tmp/test-module_v1')).toBe(false);
  });

  test('returns false for path with dots', () => {
    expect(needsEscaping('./relative/path.txt')).toBe(false);
  });

  test('returns true for path with space', () => {
    expect(needsEscaping('/tmp/test module')).toBe(true);
  });

  test('returns true for path with single quote', () => {
    expect(needsEscaping("/tmp/Bob's Files")).toBe(true);
  });

  test('returns true for path with double quote', () => {
    expect(needsEscaping('/tmp/"test"')).toBe(true);
  });

  test('returns true for path with dollar sign', () => {
    expect(needsEscaping('/tmp/$VAR')).toBe(true);
  });

  test('returns true for path with backtick', () => {
    expect(needsEscaping('/tmp/`cmd`')).toBe(true);
  });

  test('returns true for path with special shell characters', () => {
    const specialChars = [
      '!',
      '&',
      '|',
      ';',
      '<',
      '>',
      '(',
      ')',
      '[',
      ']',
      '{',
      '}',
      '*',
      '?',
      '~',
      '#',
      '\\',
    ];
    for (const char of specialChars) {
      expect(needsEscaping(`/tmp/test${char}`)).toBe(true);
    }
  });
});

describe('validatePath', () => {
  test('accepts valid simple path', () => {
    expect(() => validatePath('/tmp/test')).not.toThrow();
  });

  test('accepts path with spaces', () => {
    expect(() => validatePath('/tmp/test module')).not.toThrow();
  });

  test('accepts path with special characters', () => {
    expect(() => validatePath('/tmp/$VAR/test')).not.toThrow();
  });

  test('accepts relative path', () => {
    expect(() => validatePath('./modules/homebridge')).not.toThrow();
  });

  test('accepts path traversal (..)', () => {
    expect(() => validatePath('../../etc/passwd')).not.toThrow();
  });

  test('throws on empty string', () => {
    expect(() => validatePath('')).toThrow('Path cannot be empty');
  });

  test('throws on whitespace-only string', () => {
    expect(() => validatePath('   ')).toThrow('Path cannot be empty');
  });

  test('throws on null byte', () => {
    expect(() => validatePath('/tmp/test\0file')).toThrow('Path cannot contain null bytes');
  });

  test('throws on extremely long path', () => {
    const longPath = `/tmp/${'a'.repeat(5000)}`;
    expect(() => validatePath(longPath)).toThrow('Path exceeds maximum length');
  });

  test('accepts path at maximum length', () => {
    const maxPath = `/tmp/${'a'.repeat(4090)}`; // Total ~4096
    expect(() => validatePath(maxPath)).not.toThrow();
  });
});

describe('safeShellEscape', () => {
  test('validates and escapes valid path', () => {
    expect(safeShellEscape('/tmp/test')).toBe("'/tmp/test'");
  });

  test('validates and escapes path with spaces', () => {
    expect(safeShellEscape('/tmp/test module')).toBe("'/tmp/test module'");
  });

  test('throws on empty path', () => {
    expect(() => safeShellEscape('')).toThrow('Path cannot be empty');
  });

  test('throws on null byte', () => {
    expect(() => safeShellEscape('/tmp/test\0')).toThrow('Path cannot contain null bytes');
  });

  test('throws on extremely long path', () => {
    const longPath = `/tmp/${'a'.repeat(5000)}`;
    expect(() => safeShellEscape(longPath)).toThrow('Path exceeds maximum length');
  });
});

describe('usage examples', () => {
  test('example: cd command with spaces', () => {
    const modulePath = '/Users/user/Library/Application Support/conductor';
    const command = `cd ${shellEscape(modulePath)} && ls`;

    expect(command).toBe("cd '/Users/user/Library/Application Support/conductor' && ls");
  });

  test('example: cp command with multiple paths', () => {
    const source = '/tmp/test module';
    const dest = '/dest/final location';
    const command = `cp ${shellEscape(source)} ${shellEscape(dest)}`;

    expect(command).toBe("cp '/tmp/test module' '/dest/final location'");
  });

  test('example: tar command with quoted filename', () => {
    const filename = 'backup-2024.tar.gz';
    const directory = '/Users/user/My Documents';
    const command = `tar -czf ${shellEscape(filename)} -C ${shellEscape(directory)} .`;

    expect(command).toBe("tar -czf 'backup-2024.tar.gz' -C '/Users/user/My Documents' .");
  });

  test('example: handling path with single quote', () => {
    const path = "/Users/Bob's MacBook/Documents";
    const command = `ls ${shellEscape(path)}`;

    expect(command).toBe("ls '/Users/Bob'\\''s MacBook/Documents'");
  });
});

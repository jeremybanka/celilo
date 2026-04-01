# Git Hooks

This directory contains git hooks for the Conductor project.

## Installation

From the `conductor/backend` directory, run:

```bash
./scripts/install-hooks.sh
```

This will install the hooks into `.git/hooks/` (not tracked by git).

## Hooks

### pre-commit

Runs before each commit to check code quality.

**Checks performed:**
- ✅ Drizzle ORM query patterns (no JavaScript operators in where clauses)

**Example output (passing):**
```
Running pre-commit checks...
  → Checking Drizzle ORM query patterns...
✅ All pre-commit checks passed
```

**Example output (failing):**
```
Running pre-commit checks...
  → Checking Drizzle ORM query patterns...
src/example.ts:10:.where(users.id === 123)

❌ ERROR: Found .where() with === operator
```

## Bypassing Hooks

**Not recommended**, but you can bypass hooks with:

```bash
git commit --no-verify
```

## Uninstalling Hooks

```bash
rm /path/to/repo/.git/hooks/pre-commit
```

Or just delete the files from `.git/hooks/`.

## Adding New Checks

To add new checks to the pre-commit hook:

1. Create a check script in `scripts/` (like `check-drizzle-queries.sh`)
2. Update `scripts/hooks/pre-commit` to call your new check
3. Run `./scripts/install-hooks.sh` to reinstall

## Why Not Use Husky?

We use simple bash scripts instead of Husky because:
- ✅ Zero dependencies
- ✅ Simple and transparent
- ✅ Easy to customize
- ✅ Works in all environments
- ✅ No package.json bloat

## Troubleshooting

### Hook not running

Check if it's installed:
```bash
ls -la .git/hooks/pre-commit
```

If not, run:
```bash
./scripts/install-hooks.sh
```

### Hook failing unexpectedly

Run the hook manually to see output:
```bash
bash .git/hooks/pre-commit
```

### Different git root

The hook automatically finds the git root using:
```bash
git rev-parse --show-toplevel
```

This should work regardless of where you run git commands from.

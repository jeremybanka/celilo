# Git Hooks Setup Complete ✅

## Installation Summary

**What:** Pre-commit hook that checks for Drizzle ORM query bugs  
**Where:** `.git/hooks/pre-commit` (installed at repository root)  
**How:** Runs `scripts/check-drizzle-queries.sh` before every commit  

## Quick Start

### For New Team Members
```bash
cd conductor/backend
./scripts/install-hooks.sh
```

### Test It Works
```bash
bash /path/to/repo/.git/hooks/pre-commit
# Should output: ✅ All pre-commit checks passed
```

## What It Does

Blocks commits containing incorrect Drizzle where() patterns:

```typescript
// ❌ BLOCKED - Returns all rows
.where(users.id === 123)

// ✅ ALLOWED - Returns filtered rows  
.where(eq(users.id, 123))
```

## Files Created

```
conductor/backend/scripts/
├── check-drizzle-queries.sh    # Pattern checker (✅ already existed)
├── install-hooks.sh            # Hook installer (✅ NEW)
└── hooks/
    ├── README.md              # Documentation (✅ NEW)
    └── pre-commit             # Hook source (✅ NEW)
```

## Verification Tests

### ✅ Test 1: Hook Installed
```bash
$ ls -la .git/hooks/pre-commit
-rwxr-xr-x  1 pbanka  staff  847 Mar  8 18:55 .git/hooks/pre-commit
```

### ✅ Test 2: Passes on Clean Code
```bash
$ bash .git/hooks/pre-commit
✅ All pre-commit checks passed
```

### ✅ Test 3: Catches Bad Patterns
```bash
# Created test file with: .where(users.id === 123)
$ bash .git/hooks/pre-commit
❌ ERROR: Found .where() with === operator
(exit code 1 - blocks commit)
```

## How It Works

```
Developer runs: git commit -m "message"
         ↓
    .git/hooks/pre-commit (auto-triggered)
         ↓
    scripts/check-drizzle-queries.sh
         ↓
    grep for .where(.*===.*)
         ↓
    ✅ Pass → Commit proceeds
    ❌ Fail → Commit blocked
```

## Usage Examples

### Normal Commit (Passing)
```bash
$ git commit -m "Add feature"
Running pre-commit checks...
  → Checking Drizzle ORM query patterns...
✅ All pre-commit checks passed
[main abc1234] Add feature
```

### Commit Blocked (Failing)
```bash
$ git commit -m "Add feature"
Running pre-commit checks...
  → Checking Drizzle ORM query patterns...
src/example.ts:10:.where(users.id === 123)

❌ ERROR: Found .where() with === operator

Fix: Use eq() from drizzle-orm
❌ Pre-commit check failed
```

### Emergency Bypass
```bash
git commit --no-verify -m "Emergency fix"
# ⚠️ Use sparingly - skips all checks
```

## Maintenance

### Update Hooks
If you modify `scripts/hooks/pre-commit`, reinstall:
```bash
./scripts/install-hooks.sh
```

### Add New Checks
1. Create script: `scripts/check-something.sh`
2. Edit `scripts/hooks/pre-commit` to call it
3. Run `./scripts/install-hooks.sh`

### Uninstall
```bash
rm .git/hooks/pre-commit
```

## Why This Approach?

**Simple bash scripts instead of Husky/Lefthook because:**
- ✅ Zero dependencies (no npm packages)
- ✅ Fast (<100ms overhead)
- ✅ Transparent (easy to read/modify)
- ✅ Works everywhere (bash is universal)
- ✅ No package.json bloat

## Troubleshooting

**Hook not running:**
```bash
./scripts/install-hooks.sh  # Reinstall
```

**Hook failing unexpectedly:**
```bash
bash .git/hooks/pre-commit  # Run manually to debug
./scripts/check-drizzle-queries.sh  # Test underlying script
```

## Related Documentation

- `DRIZZLE_WHERE_CLAUSE_FIX.md` - Complete bug writeup
- `CLAUDE.md` - Drizzle query conventions
- `scripts/hooks/README.md` - Detailed hooks documentation

## Summary

🎉 **Git hooks are now installed and protecting your commits!**

- ✅ Installed pre-commit hook
- ✅ Tested on clean code (passes)
- ✅ Tested on bad code (blocks)
- ✅ Documentation complete
- ✅ Team setup instructions ready

**Next commit will automatically check for Drizzle query bugs.**

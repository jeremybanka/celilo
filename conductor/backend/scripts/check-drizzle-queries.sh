#!/bin/bash
# Check for incorrect Drizzle ORM where clause patterns
# Usage: ./scripts/check-drizzle-queries.sh

set -e

echo "Checking for incorrect Drizzle where() patterns..."

# Check for .where with === operator (excluding comments and test expectations)
FOUND_ISSUES=0

# Pattern 1: .where(table.col === value)
if grep -rn "\.where([^)]*===" src/ --include="*.ts" --exclude-dir=node_modules | grep -v "// " | grep -v "expect("; then
  echo ""
  echo "❌ ERROR: Found .where() with === operator"
  echo ""
  echo "This pattern silently returns ALL rows instead of filtering."
  echo ""
  echo "Fix: Use eq() from drizzle-orm:"
  echo "  import { eq } from 'drizzle-orm';"
  echo "  .where(eq(table.col, value))"
  echo ""
  FOUND_ISSUES=1
fi

# Pattern 2: .where((callback) => ...) - harder to detect automatically, manual review needed
# This requires AST analysis, so we just warn about it
echo ""
echo "⚠️  Manual check: Review any .where((callback) => ...) patterns"
echo "   These may also silently return all rows if using JavaScript operators"
echo ""

if [ $FOUND_ISSUES -eq 1 ]; then
  echo "❌ Found Drizzle query issues. Please fix before committing."
  exit 1
else
  echo "✅ No incorrect Drizzle where() patterns found"
  exit 0
fi

---
name: roadmap
description: Regenerate roadmap page cards from issues or manual entries. Edits modules/celilo-website/site/src/pages/roadmap.astro to sync card content with active work. Trigger phrases: "update roadmap", "sync roadmap", "regenerate roadmap cards", "/roadmap".
user-invocable: true
allowed-tools:
  - Bash
  - Read
  - Edit
---

# /roadmap — regenerate roadmap.astro cards

Updates the roadmap page (`modules/celilo-website/site/src/pages/roadmap.astro`) with current feature cards. Cards represent upcoming work grouped by theme.

## When to use

- Operator wants to sync roadmap with active issues
- New features planned and need roadmap visibility
- Roadmap page shows placeholder content that needs updating
- Major milestones completed and roadmap needs refresh

## Structure

The roadmap page uses:
- **CardGrid** component: responsive grid (18rem min, auto-fit columns, 1.5rem gap)
- **Card** component: individual feature cards with icon, title, description
- Cards are defined inline in the page's `<CardGrid>` section

## Files edited

**Primary file:**
- `modules/celilo-website/site/src/pages/roadmap.astro`

## How to regenerate

### 1. Review current content

Read the current roadmap page:
```bash
cat modules/celilo-website/site/src/pages/roadmap.astro
```

Look for the `<CardGrid>` section containing `<Card>` components.

### 2. Check exclusion list FIRST

**CRITICAL: Before adding ANY card, check the denylist:**
```bash
cat modules/celilo-website/site/src/data/roadmap-exclude.ts
```

This file lists titles removed per operator review. NEVER re-add an excluded card during regeneration. The exclusion list exists to prevent cut items from resurfacing.

### 3. Gather card data

**Option A: From beads issues**
```bash
# List open high-priority features/epics
bd list --status=open --type=feature --priority=1,2
```

Group related issues by theme (e.g., "Security", "Deployment", "Monitoring").

**Option B: Manual entry**
Operator provides card content directly:
- Icon (emoji)
- Title (feature/theme name)
- Description (1-2 sentence summary)

### 4. Update the page

Edit `roadmap.astro` and replace the `<CardGrid>` contents:

```astro
<CardGrid>
  <Card
    icon="🔐"
    title="Security enhancements"
    description="OIDC authentication, vault integration, and secrets management improvements."
  />
  <Card
    icon="🚀"
    title="Deploy automation"
    description="One-command deployments with pre-verification and fast-path merge queue."
  />
  <Card
    icon="📊"
    title="Observability"
    description="Metrics, logging, and health monitoring for the entire fleet."
  />
</CardGrid>
```

### 5. Card guidelines

- **Icon**: Use a single emoji that represents the theme
- **Title**: Short, clear theme/feature name (3-5 words)
- **Description**: 1-2 sentences explaining what's being built
- **Grouping**: Related features go in one card (don't create 10 cards for 10 related issues)
- **Order**: Most important/imminent features first

### 6. Verify syntax

```bash
# Check Astro file parses
cd modules/celilo-website/site
bun astro check --minimumSeverity warning
```

## Inputs

**From operator:**
- Card content (icon, title, description) OR
- Pointer to issues/epics to convert to cards

**From issues (if syncing):**
- Type: feature, epic
- Status: open, in_progress
- Priority: 1, 2 (high priority only)

## Common patterns

**After major release:**
Remove completed feature cards, add next-phase cards.

**Pre-announcement:**
Add placeholder cards for upcoming features to set expectations.

**Quarterly planning:**
Regenerate all cards from roadmap planning session notes.

## Example workflow

Operator says: "Update the roadmap with our Q3 plans"

1. Read current `roadmap.astro`
2. Ask operator for Q3 themes or point to issues
3. Draft cards (3-5 themed cards, not individual issues)
4. Present draft for approval
5. Edit `roadmap.astro` with approved cards
6. Verify syntax with `bun astro check`
7. Commit: `git add modules/celilo-website/site/src/pages/roadmap.astro && git commit -m "docs: update roadmap with Q3 plans (ce-xxx)"`

## Notes

- Roadmap is **forward-looking** — completed work goes to blog posts, not roadmap
- Cards are **high-level themes**, not granular tasks
- Keep 3-7 cards total — too many dilutes focus
- Update roadmap **before** major releases or announcements
- Changes require website rebuild to be visible

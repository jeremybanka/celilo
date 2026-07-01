---
name: blog
description: Add new blog posts to the blog index page. Edits modules/celilo-website/site/src/pages/blog/index.astro to add post cards with title, summary, date, and link. Trigger phrases: "add blog post", "update blog", "new blog post", "/blog".
user-invocable: true
allowed-tools:
  - Bash
  - Read
  - Edit
---

# /blog — add blog post cards

Updates the blog index page (`modules/celilo-website/site/src/pages/blog/index.astro`) with new post cards. Each card links to a post (when full posts are added) or shows a summary.

## When to use

- New blog post written and needs to appear on the index
- Major milestone/release announcement ready
- Tutorial or how-to guide published
- Placeholder "coming soon" needs replacement with real posts

## Structure

The blog index uses:
- **CardGrid** component: responsive grid (18rem min, auto-fit columns, 1.5rem gap)
- **Card** component: individual post cards with icon, title (post title), description (summary)
- Cards are defined inline in the page's `<CardGrid>` section

## Files edited

**Primary file:**
- `modules/celilo-website/site/src/pages/blog/index.astro`

**Future files (when full posts added):**
- `modules/celilo-website/site/src/pages/blog/[slug].astro` (post template)
- `modules/celilo-website/site/src/content/blog/*.md` (post content)

## How to add a post

### 1. Review current content

Read the current blog index:
```bash
cat modules/celilo-website/site/src/pages/blog/index.astro
```

Look for the `<CardGrid>` section containing `<Card>` components.

### 2. Gather post data

**Required fields:**
- **Title**: Post title (clear, descriptive)
- **Summary**: 1-2 sentence summary (appears in card description)
- **Date**: Publication date (YYYY-MM-DD)
- **Icon**: Emoji representing post topic

**Optional (when full posts exist):**
- **Slug**: URL-friendly post identifier (e.g., "celilo-v1-release")
- **Link**: Path to full post (e.g., `/blog/celilo-v1-release`)

### 3. Update the blog index

Edit `blog/index.astro` and add a new `<Card>` at the **top** of the `<CardGrid>` (most recent first):

```astro
<CardGrid>
  <Card
    icon="🚀"
    title="Celilo v1.0 Released"
    description="Our first production-ready release brings automated deployments, IPAM, and a complete module system. Posted 2026-07-01."
  />
  <Card
    icon="📖"
    title="Getting Started with Modules"
    description="Learn how to create and deploy your first Celilo module in under 10 minutes. Posted 2026-06-15."
  />
  <!-- Older posts below -->
</CardGrid>
```

### 4. Post card guidelines

- **Icon**: Use emoji that represents the post topic
  - 🚀 Releases/announcements
  - 📖 Tutorials/guides
  - 🔧 How-tos
  - 💡 Concepts/architecture
  - 🐛 Debugging/troubleshooting
- **Title**: Actual post title (what the post is about)
- **Description**: Include summary + "Posted YYYY-MM-DD" at the end
- **Order**: Most recent posts first (prepend new cards)

### 5. When full post content exists

Once individual post pages exist (`.astro` or `.md` files), convert the card to link to the full post:

```astro
<Card
  icon="🚀"
  title="Celilo v1.0 Released"
  description="Read about new features and breaking changes."
  link="/blog/celilo-v1-release"
/>
```

This requires updating the `Card.astro` component to support an optional `link` prop.

### 6. Verify syntax

```bash
# Check Astro file parses
cd modules/celilo-website/site
bun astro check --minimumSeverity warning
```

## Inputs

**From operator:**
- Post title
- Post summary (1-2 sentences)
- Publication date
- Topic (determines icon)

**Optional:**
- Full post content (Markdown file)
- Slug for URL

## Common patterns

**After major release:**
Add release announcement post card.

**New tutorial written:**
Add tutorial post card with 📖 icon.

**Debugging guide published:**
Add guide post card with 🐛 icon.

## Example workflow

Operator says: "Add a blog post about the v1.0 release"

1. Read current `blog/index.astro`
2. Ask operator for post details (title, summary, date)
3. Draft card with appropriate icon
4. Present draft for approval
5. Edit `blog/index.astro` — prepend new card to `<CardGrid>`
6. Verify syntax with `bun astro check`
7. Commit: `git add modules/celilo-website/site/src/pages/blog/index.astro && git commit -m "docs: add v1.0 release blog post (ce-xxx)"`

## Migration path: from cards to full posts

**Phase 1 (current):** Cards with summaries on index page
**Phase 2 (future):** Individual post pages + updated Card component with links

When ready for Phase 2:
1. Create post template: `blog/[slug].astro`
2. Create content directory: `src/content/blog/`
3. Write posts as Markdown in `src/content/blog/`
4. Update `Card.astro` to accept optional `link` prop
5. Update blog index cards to include `link="/blog/{slug}"`

## Notes

- Blog index is **reverse chronological** — newest posts first
- Cards are **summaries** until full posts exist
- Keep 5-10 posts visible on main index — archive older posts when pagination added
- Include publication date in card description until card component has a date field
- Changes require website rebuild to be visible
- Blog posts are **backward-looking** — completed work, not plans (plans go to roadmap)

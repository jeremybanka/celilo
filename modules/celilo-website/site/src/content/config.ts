import { defineCollection, z } from 'astro:content';

const blog = defineCollection({
  type: 'content',
  schema: z.object({
    title: z.string(),
    date: z.coerce.date(),
    author: z.string(),
    summary: z.string(),
  }),
});

// Per-card roadmap detail pages. Metadata (icon/title/status/date) stays in
// src/data/roadmap.ts (owned by the /roadmap regen skill); these files hold ONLY
// the long-form body and are joined to a card by filename slug. Regen never
// touches them. A card links to /roadmap/<slug> iff a file here matches its slug.
const roadmap = defineCollection({
  type: 'content',
  schema: z.object({
    title: z.string().optional(),
  }),
});

export const collections = { blog, roadmap };

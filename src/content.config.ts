import { glob } from "astro/loaders";
import { defineCollection } from "astro:content";
import { z } from "astro/zod";
import { TAG_SLUGS } from "./tags";

const blog = defineCollection({
	// Load Markdown and MDX files in the `src/content/blog/` directory.
	loader: glob({ base: "./src/content/blog", pattern: "**/*.{md,mdx}" }),
	// Type-check frontmatter using a schema
	schema: z.object({
		title: z.string(),
		description: z.string(),
		// Short plain-language summary for search results and link previews.
		// Required: at most 155 characters in English, 90 in Japanese (checked in scripts/check-home.mjs).
		searchDescription: z.string().max(155),
		// Transform string to Date object
		pubDate: z.coerce.date(),
		updatedDate: z.coerce.date().optional(),
		heroImage: z.string().optional(),
		heroImageAlt: z.string().optional(),
		// Photo shown on blog cards; the animated heroImage stays on the post page.
		thumbnail: z.string().optional(),
		// Topics from src/tags.ts; shown on cards and used by the blog index filter.
		tags: z.array(z.enum(TAG_SLUGS)).max(4).default([]),
	}),
});

export const collections = { blog };

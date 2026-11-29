// @ts-check
import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";
import sitemap from "@astrojs/sitemap";

import cloudflare from "@astrojs/cloudflare";
import { readdirSync, readFileSync } from "node:fs";

// Last-modified dates for the sitemap: each post's updatedDate, else its pubDate.
// Other pages get no date, since none is recorded for them.
const BLOG = "./src/content/blog";
const postDates = new Map();
for (const [dir, prefix] of [[BLOG, "/blog/"], [`${BLOG}/ja`, "/ja/blog/"]]) {
	for (const f of readdirSync(dir)) {
		if (!/\.mdx?$/.test(f)) continue;
		const fm = readFileSync(`${dir}/${f}`, "utf8").split("\n---")[0];
		const date = (fm.match(/^updatedDate:\s*"?([^"\n]+)/m) ?? fm.match(/^pubDate:\s*"?([^"\n]+)/m))?.[1];
		if (date) postDates.set(`${prefix}${f.replace(/\.mdx?$/, "")}/`, new Date(date).toISOString());
	}
}

// https://astro.build/config
export default defineConfig({
	site: "https://tagy.sd",
	integrations: [
		mdx(),
		sitemap({
			serialize(item) {
				const lastmod = postDates.get(new URL(item.url).pathname);
				return lastmod ? { ...item, lastmod } : item;
			},
		}),
	],
	adapter: cloudflare({
		platformProxy: {
			enabled: true,
		},
	}),
});

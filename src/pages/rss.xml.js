import rss from "@astrojs/rss";
import { getCollection } from "astro:content";
import { postLang } from "../i18n";
import { tagLabel } from "../tags";
import { SITE_TITLE, SITE_DESCRIPTION } from "../consts";

export async function GET(context) {
	const posts = (await getCollection("blog"))
	.filter((p) => postLang(p.id) === "en")
	.sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf());
	return rss({
		title: SITE_TITLE,
		description: SITE_DESCRIPTION,
		site: context.site,
		items: posts.map((post) => ({
			...post.data,
			categories: post.data.tags.map((t) => tagLabel(t, "en")),
			link: `/blog/${post.id}/`,
		})),
	});
}

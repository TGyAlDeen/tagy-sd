// Blog topics. A post's `tags` frontmatter may only use these slugs, so the
// filter on the blog index stays a short, curated list.
export const TAGS = {
	architecture: { en: 'Architecture', ja: 'アーキテクチャ' },
	go: { en: 'Go', ja: 'Go' },
	aws: { en: 'AWS', ja: 'AWS' },
	gcp: { en: 'GCP', ja: 'GCP' },
	serverless: { en: 'Serverless', ja: 'サーバーレス' },
	security: { en: 'Security', ja: 'セキュリティ' },
	'api-design': { en: 'API design', ja: 'API設計' },
	operations: { en: 'Operations', ja: '運用' },
	identity: { en: 'Identity', ja: '本人確認' },
	messaging: { en: 'Messaging', ja: 'メッセージング' },
	database: { en: 'Database', ja: 'データベース' },
	concurrency: { en: 'Concurrency', ja: '並行処理' },
	batch: { en: 'Batch jobs', ja: 'バッチ処理' },
	line: { en: 'LINE', ja: 'LINE' },
	ml: { en: 'Machine learning', ja: '機械学習' },
} as const;

export type Tag = keyof typeof TAGS;

export const TAG_SLUGS = Object.keys(TAGS) as [Tag, ...Tag[]];

export function tagLabel(tag: Tag, lang: string): string {
	return TAGS[tag][lang === 'ja' ? 'ja' : 'en'];
}

// Portfolio on the homepage: industries served, then the projects, each named
// for what it is, with the engineering underneath. Every claim traces to the resumes; clients stay anonymous.
import type { Lang } from '../i18n';

export const SECTORS: Record<Lang, string>[] = [
	{ en: 'FinTech', ja: 'FinTech', ar: 'FinTech' },
	{ en: 'GovTech', ja: 'GovTech', ar: 'GovTech' },
	{ en: 'Logistics', ja: '物流', ar: 'اللوجستيات' },
	{ en: 'Public sector', ja: '公共', ar: 'القطاع العام' },
	{ en: 'Real estate', ja: '不動産', ar: 'العقارات' },
	{ en: 'Insurance', ja: '保険', ar: 'التأمين' },
	{ en: 'IoT', ja: 'IoT', ar: 'IoT' },
	{ en: 'E-commerce', ja: 'EC', ar: 'التجارة الإلكترونية' },
	{ en: 'Entertainment', ja: 'エンタメ', ar: 'الترفيه' },
	{ en: 'Payments', ja: '決済', ar: 'المدفوعات' },
	{ en: 'Enterprise integration', ja: '業務システム連携', ar: 'تكامل الأنظمة المؤسسية' },
	{ en: 'HR tech', ja: 'HRテック', ar: 'تقنيات الموارد البشرية' },
	{ en: 'Security', ja: 'セキュリティ', ar: 'الأمن السيبراني' },
	{ en: 'AI', ja: 'AI', ar: 'الذكاء الاصطناعي' },
	{ en: 'Agentic AI', ja: 'エージェントAI', ar: 'الذكاء الاصطناعي الوكيلي' },
];

export interface Project {
	sector: Record<Lang, string>;
	title: Record<Lang, string>;
	body: Record<Lang, string>;
	tech: string;
}

export const PROJECTS: Project[] = [
	{
		sector: { en: 'GovTech · KYC', ja: 'GovTech · KYC', ar: 'GovTech · KYC' },
		title: {
			en: 'Identity verification with a government ID card',
			ja: '公的身分証による本人確認',
			ar: 'التحقق من الهوية ببطاقة الهوية الحكومية',
		},
		body: {
			en: 'Businesses request a one-time identity check; people verify by tapping their government ID card (My Number Card) on their phone — no account to create, and every check is verified against the government\'s public-key infrastructure.',
			ja: '事業者がワンタイムの本人確認を依頼し、利用者はスマホに公的身分証(マイナンバーカード)をかざすだけ。アカウント登録は不要で、すべての確認は政府の公開鍵基盤に対して検証されます。',
			ar: 'تطلب الشركات تحققًا لمرة واحدة من الهوية، ويُثبت الناس هويتهم بتمرير بطاقة الهوية الحكومية (بطاقة My Number) على هواتفهم — دون إنشاء حساب، مع التحقق من كل عملية عبر البنية التحتية الحكومية للمفاتيح العامة.',
		},
		tech: 'Go · NFC · gRPC + REST · ECS Fargate · DynamoDB',
	},
	{
		sector: { en: 'FinTech', ja: 'FinTech', ar: 'FinTech' },
		title: {
			en: 'FinTech platform: Kotlin migration and sending money in chat',
			ja: 'FinTechプラットフォーム:Kotlin移行とチャット内送金',
			ar: 'منصة FinTech: الترحيل إلى Kotlin وإرسال الأموال داخل المحادثة',
		},
		body: {
			en: 'Tens of millions of people manage their money on a platform I helped deliver. The work covered a full Java-to-Kotlin rewrite, which stayed fast throughout, and a new chat feature for sending money to friends inside the conversation.',
			ja: '数千万人が日々お金を管理するプラットフォームの開発に携わりました。JavaからKotlinへの全面移行のあいだも速さを保ち、あわせてチャットの中で友だちに送金できる新機能を届けました。',
			ar: 'يدير عشرات الملايين من الناس أموالهم عبر منصة شاركتُ في تسليمها. شمل العمل إعادة كتابتها بالكامل من Java إلى Kotlin مع بقائها سريعة، وميزة محادثة جديدة لإرسال الأموال إلى الأصدقاء داخل المحادثة نفسها.',
		},
		tech: 'Kotlin · chat payments · p95 ≈ 160 ms',
	},
	{
		sector: { en: 'Logistics', ja: '物流', ar: 'اللوجستيات' },
		title: { en: 'Shipping label service for business shippers', ja: '法人向け送り状発行サービス', ar: 'خدمة ملصقات الشحن للشركات' },
		body: {
			en: 'Business shippers prepare and print their labels on one shared platform, built to keep running even if a whole AWS region goes down.',
			ja: '法人の荷主が送り状の作成から印刷までを行う共通プラットフォーム。AWSのリージョンがまるごと落ちても動き続けるよう設計しました。',
			ar: 'يُعدّ الشاحنون من الشركات ملصقات شحناتهم ويطبعونها على منصة مشتركة واحدة، صُمّمت لتواصل العمل حتى لو تعطّلت منطقة AWS بأكملها.',
		},
		tech: 'Multi-tenant · Aurora Global DR · SQS FIFO',
	},
	{
		sector: { en: 'Public sector', ja: '公共', ar: 'القطاع العام' },
		title: { en: 'Donation marketplace for local municipalities', ja: '自治体への寄付マーケットプレイス', ar: 'سوق تبرعات للبلديات المحلية' },
		body: {
			en: 'Donors support local municipalities through a marketplace serving millions — and a retry can never charge anyone twice.',
			ja: '数百万人が使うマーケットプレイスを通じて、寄付者が地方自治体を応援できます。リトライで二重に課金されることはありません。',
			ar: 'يدعم المتبرعون البلديات المحلية عبر سوق يخدم الملايين — ولا يمكن لإعادة المحاولة أن تخصم من أحد مرتين.',
		},
		tech: 'Go · Cloud Spanner · outbox + idempotency',
	},
	{
		sector: { en: 'Real estate', ja: '不動産', ar: 'العقارات' },
		title: { en: 'Home search and tour booking inside LINE', ja: 'LINEで完結する住まい探しと内見予約', ar: 'البحث عن منزل وحجز المعاينة داخل LINE' },
		body: {
			en: 'Buyers discover, compare and book tours of new-build homes without leaving LINE, guided by ML recommendations.',
			ja: '購入検討者が、LINEから離れずに新築物件を探し、比べ、内見を予約できます。機械学習のレコメンド付きで。',
			ar: 'يكتشف المشترون المنازل الجديدة ويقارنونها ويحجزون جولات لمعاينتها دون مغادرة LINE، بمساعدة توصيات تعلم الآلة.',
		},
		tech: 'Go · ML recommendations · LINE',
	},
	{
		sector: { en: 'Insurance', ja: '保険', ar: 'التأمين' },
		title: {
			en: 'Insurance platform: on-premises to cloud migration',
			ja: '保険プラットフォームのオンプレミスからクラウドへの移行',
			ar: 'ترحيل منصة تأمين من الخوادم المحلية إلى السحابة',
		},
		body: {
			en: 'The Spring Boot platform behind an insurer\'s customer web, native mobile and internal admin apps, moved from on-premises servers to AWS. The applications were containerized and run on ECS, the infrastructure was defined as code, and the platform got its first CI/CD pipeline and monitoring.',
			ja: '保険会社の顧客向けWeb・ネイティブアプリ・社内管理画面を支えるSpring Bootプラットフォームを、オンプレミスからAWSへ移行しました。アプリケーションをコンテナ化してECSで動かし、インフラをコードで定義し、初のCI/CDパイプラインと監視を導入しました。',
			ar: 'منصة Spring Boot التي تقف خلف تطبيقات الويب والجوّال لعملاء شركة تأمين ولوحة إدارتها الداخلية، نُقلت من الخوادم المحلية إلى AWS. حُوّلت التطبيقات إلى حاويات تعمل على ECS، وعُرّفت البنية التحتية كرمز، وحصلت المنصة على أول خط CI/CD ومراقبة لها.',
		},
		tech: 'Java · Spring Boot · ECS · IaC · CI/CD · Datadog',
	},
	{
		sector: { en: 'AI', ja: 'AI', ar: 'الذكاء الاصطناعي' },
		title: { en: 'RAG knowledge search and candidate matching', ja: 'RAGによるナレッジ検索と候補者マッチング', ar: 'بحث معرفي بتقنية RAG ومطابقة المرشحين' },
		body: {
			en: 'Support teams find answers in their own documents — including scanned Japanese ones — and hiring teams see relevant past candidates for each open role.',
			ja: 'サポートチームはスキャンされた日本語資料も含めて自社ドキュメントから答えを見つけ、採用チームは募集ごとに合う過去の応募者を見つけられます。',
			ar: 'تجد فرق الدعم الإجابات في مستنداتها الخاصة — بما فيها الوثائق اليابانية الممسوحة ضوئيًا — وترى فرق التوظيف المرشحين السابقين المناسبين لكل وظيفة شاغرة.',
		},
		tech: 'RAG · Bedrock + OpenSearch · OCR · ML matching',
	},
	{
		sector: { en: 'Agentic AI', ja: 'エージェントAI', ar: 'الذكاء الاصطناعي الوكيلي' },
		title: { en: 'Multi-agent sales automation', ja: 'マルチエージェントによる営業自動化', ar: 'أتمتة المبيعات بنظام متعدد الوكلاء' },
		body: {
			en: 'A multi-agent system automates business sales workflows, and tool-calling agents work directly against enterprise systems through MCP.',
			ja: '営業ワークフローをマルチエージェントシステムが自動化し、ツール呼び出しエージェントがMCP経由で業務システムを直接操作します。',
			ar: 'يُؤتمت نظام متعدد الوكلاء مسارات المبيعات، ويعمل وكلاء يستدعون الأدوات مباشرةً على الأنظمة المؤسسية عبر MCP.',
		},
		tech: 'Multi-agent · tool-calling · MCP · Azure',
	},
	{
		sector: { en: 'Internal tooling', ja: '社内ツール', ar: 'أدوات داخلية' },
		title: { en: 'Go project template for engineering teams', ja: 'エンジニアリングチーム向けGoプロジェクトテンプレート', ar: 'قالب مشاريع Go للفرق الهندسية' },
		body: {
			en: 'A Go server template with LINE integration that engineering teams have used to start four projects and counting.',
			ja: 'LINE連携を備えたGoサーバーのテンプレート。エンジニアリングチームが4件以上のプロジェクトの立ち上げに使っています。',
			ar: 'قالب خادم Go مع تكامل LINE، استخدمته الفرق الهندسية لبدء أكثر من أربعة مشاريع حتى الآن.',
		},
		tech: 'Go · Echo · LINE',
	},
];

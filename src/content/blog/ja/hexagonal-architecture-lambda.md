---
title: "Lambdaの中のヘキサゴナルアーキテクチャ(コード付き)"
description: "50個超のTypeScript Lambda関数がテスト可能で一貫性を保てた理由:10行のハンドラー、ポートとアダプター、そしてAPI・キュー・バッチの3つの入口に仕える1つのユースケース。"
searchDescription: "50以上のTypeScript製Lambda関数をテストしやすく保った方法です。短いハンドラ、ポートとアダプタ、API・キュー・バッチで共有するユースケースを説明します。"
pubDate: "2026-08-05"
heroImage: "/blog/hero-hexagonal.svg"
thumbnail: "/blog/thumb/hexagonal.jpg"
tags: [architecture, aws, serverless]
---

50個超のTypeScript Lambda関数、ひとつのプラットフォーム、そしてコードベースを出入りしながら回っていくチーム。この記事は、その50個すべてをテスト可能で一貫性のあるものに保った内部構造についてです。50通りの微妙に違うやり方で同じ問題を解決するのではなく。

実際にその構造がどう働いたか、普通のやり方の話をしましょう。バリデーションルールが1つ変わりました。誰かがユースケースを1つ編集しました。すると3つの実行経路、同期のAPIチェック、SQSによるバルク処理、そして登録前の再バリデーションが、追加の作業なしにその変更を拾いました。これこそがこのレイアウトの狙いです。50個の関数がある以上、変更されるコードは1か所に住んでいなければならず、入口は何も隠せないほど薄くなければなりません。

## レイアウト

このコードベースのどの関数を開いても、同じディレクトリが見つかります:

```
src/
  core/domains/<domain>/
    domain/       # entities, value objects, domain errors
    application/  # use cases, one class per operation
    ports/        # interfaces the domain defines
  adapters/
    primary/      # entrypoints: http handlers, schemas, presenters
    secondary/    # implementations: persistence (Prisma), storage, queues
  containers/     # use-case factories: wiring, one place
```

すべてをひとつにまとめているのはハンドラーに関するルールで、かなり厳格です。ハンドラーは10行。イベントをパースし、ユースケースを呼び出し、結果をトランスポートに写像する。ハンドラーに `if` が生えた瞬間、ビジネスロジックがトランスポート層に漏れ出しているとわかります。

```ts
// adapters/primary/http/handlers/validate-record.ts
export const handler = async (event: APIGatewayProxyEvent) => {
  const input = parseValidateRequest(event);        // throws typed 400s
  const result = await getValidateRecordUsecase().run(input); // from containers/
  return toApiResponse(result);                     // status + body mapping
};
```

## ポート

上のユースケースが何を知らないか、注目してください。Lambdaのことも、Prismaのことも、SQSのことも知りません。代わりに依存しているのはポート、つまりドメイン自身が定義するインターフェースです:

```ts
// core/domains/records/application/validate-record.usecase.ts
export class ValidateRecordUseCase {
  constructor(
    private readonly masters: MasterDataPort,   // existence checks
    private readonly records: RecordRepository, // persistence
  ) {}

  async run(input: ValidateInput): Promise<ValidationResult> {
    const branch = await this.masters.findBranch(input.branchCode);
    if (!branch) return ValidationResult.reject("UNKNOWN_BRANCH");
    // ... the actual rules, in one place
  }
}
```

セカンダリアダプターがそれらのポートを実装します。本番ではPrismaベースのリポジトリ、テストではインメモリのフェイクです。プライマリアダプター、つまりハンドラーやスキーマ、プレゼンターは、トランスポートの縁を受け持ちます。これが2つの点で効いてきました。

テストはミリ秒単位で走ります。ユニットテストはフェイクに対してユースケースを動かすだけで、Lambdaエミュレーターもなく、Dockerのデータベースもなく、AWSも一切関わりません。プラットフォームが育っても、スイートは数百ミリ秒に収まり続けました。これは、コミットのたびにテストを走らせる人と、リリース前にしか走らせない人を分ける違いです。

入口を追加するコストも低く済みます。同じ `ValidateRecordUseCase` が、API Gatewayハンドラー(単票・同期)の裏にも、SQSハンドラー(バルク・非同期)の裏にも、登録ステップ(最終送信前の再バリデーション)の裏にも立っています。実装は1つ、トランスポートは3つ。だからこそ、この記事の冒頭で述べたルール変更は、編集1回で済んだのです。

## 50個の関数は、この一貫性から何を得たのか

このような構造は、最初の関数では少しコストがかかります。そのあとは、関数が増えるたびに利益が膨らんでいきます。

ナビゲーションはどこでも同じです。どのエンジニアも、どの関数を開いても、ロジックがどこにあり、I/Oがどこで起きていて、何をモックすべきかがわかります。このコードベースはメンバーが入れ替わっていたので、これは思っている以上に大きな意味を持ちました。

レビューも鋭くなります。「なぜハンドラーにPrismaのimportがあるの?」は1行のコメントで済み、その1行が劣化のカテゴリーを丸ごと捕まえます。

そしてドメインは汚れずに済みます。ユースケースはフレームワークに手を伸ばせないので、生のイベントから何かを直接読むといった近道には、行き場がないからです。

## コストと限界

ここまで無料だったわけではありません。どこでコストを払ったのか、率直に話しておく価値があります。

ボイラープレートは本物のコストです。すべての操作の裏には、ハンドラー、ユースケース、ポート、アダプターが控えています。2行で済むようなルックアップには、これは大げさな儀式に感じられるかもしれません。それでも私たちはそのコストを払いました。単純なケースを免除することこそが、規約が死んでいく経路だからです。

コールドスタートが気にするのはレイヤーではなくimportです。レイヤリング自体には実行時のコストはありませんでしたが、重いクライアントを熱心に構築するアダプターにはコストがかかりました。だからクライアントはハンドラーの外で一度だけ生成し、importのグラフは軽く保ってください。

そしてローカルのエンドツーエンドテストには、依然として本物の環境が必要です。ヘキサゴナルな構造はユニットテストを救ってくれましたが、IAMやSQSのリドライブ、API Gatewayの癖までシミュレートはしてくれません。だからこそ、Terraformで管理する環境を10個保っていました。統合テストには本物の置き場所が必要だったからです。

十数個を超えて育つと見込まれるサーバーレスのコードベースを始めるなら、内部構造は5個目の関数より前に決めてください。そして「ハンドラーは10行」というルールは、交渉の余地なしにしてください。

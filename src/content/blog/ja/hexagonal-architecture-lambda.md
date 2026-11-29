---
title: "Lambdaの中のヘキサゴナルアーキテクチャ(コード付き)"
description: "50個超のTypeScript Lambda関数がテスト可能で一貫性を保てた理由:10行のハンドラー、ポートとアダプター、そしてAPI・キュー・バッチの3つの入口に仕える1つのユースケース。"
pubDate: "2026-08-05"
heroImage: "/blog/hero-hexagonal.svg"
thumbnail: "/blog/thumb/hexagonal.jpg"
---

この記事では、ひとつのプラットフォーム上で50個以上のTypeScript Lambda関数に使っていた内部構造を紹介します。ディレクトリのレイアウト、ハンドラーを小さく保つルール、ポートによって1つのユースケースが複数の入口に仕える仕組み、一貫性が何をもたらしたか、そしてそれにどんなコストがかかったかを順に説明します。

この構造が価値を示したのは、ごく地味な出来事でした。バリデーションルールが1つ変わり、ユースケースを1か所編集しただけで、3つの実行経路がそれを追加作業なしで拾いました。同期のAPIチェック、SQSによるバルク処理、そして登録前の再バリデーションです。50個の関数がある以上、変更されるコードは1か所に住んでいなければならず、入口は何も隠せないほど薄くなければなりません。

## レイアウト

コードベースのすべての関数が、同じディレクトリ構造に従います。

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

これを支えるルールはハンドラーに関するものです。ハンドラーは10行。イベントをパースし、ユースケースを呼び出し、結果をトランスポートに写像します。ハンドラーに `if` が生えたら、ビジネスロジックがトランスポート層に漏れているということです。

```ts
// adapters/primary/http/handlers/validate-record.ts
export const handler = async (event: APIGatewayProxyEvent) => {
  const input = parseValidateRequest(event);        // throws typed 400s
  const result = await getValidateRecordUsecase().run(input); // from containers/
  return toApiResponse(result);                     // status + body mapping
};
```

## ポート

ユースケースはLambdaもPrismaもSQSも知りません。依存するのはポート、つまりドメインが定義するインターフェースだけです。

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

セカンダリアダプターがポートを実装します。本番ではPrismaベースのリポジトリ、テストではインメモリのフェイクです。プライマリアダプター、つまりハンドラーやスキーマ、プレゼンターはトランスポートの縁を所有します。この配置は2つの点で役に立ちました。

テストはミリ秒単位で走ります。ユニットテストはフェイクに対してユースケースを動かすだけで、Lambdaエミュレーターもなく、Dockerのデータベースもなく、AWSも関わりません。プラットフォームが育っても、スイートは数百ミリ秒に収まり続けました。これは、コミットのたびにテストを走らせるか、リリース前にしか走らせないかを分ける違いです。

入口を追加するコストは低く済みます。同じ `ValidateRecordUseCase` が、API Gatewayハンドラー(単票・同期)、SQSハンドラー(バルク・非同期)、登録ステップ(最終送信前の再バリデーション)の背後に立っています。ルールの実装は1つで、トランスポートは3つ。だからこそ、冒頭で述べたルール変更は編集1回で済んだのです。

## 50個の関数にわたる一貫性がもたらしたもの

このような構造は、最初の関数では少しのコストがかかりますが、その後の関数が増えるごとに利益が膨らんでいきます。

ナビゲーションがどこでも同じになります。どのエンジニアも、どの関数を開いても、ロジックがどこにあり、I/Oがどこにあり、何をモックすべきかがわかります。メンバーがこのコードベースを渡り歩くチームだったので、これは大きな意味を持ちました。

レビューが鋭くなります。「なぜハンドラーにPrismaのimportがあるの?」は1行のコメントで済み、それだけで劣化のカテゴリーを丸ごと捕まえられます。

ドメインが汚れずに済みます。ユースケースはフレームワークに手を伸ばせないので、生のイベントから何かを直接読むといった近道には、行き場がありません。

## コストと限界

ボイラープレートは本物のコストです。すべての操作が、ハンドラー、ユースケース、ポート、アダプターを引き連れます。2行で済むようなルックアップには、これは大げさな儀式に感じられます。それでも私たちはそのコストを払いました。単純なケースを免除することこそが、規約が死んでいく経路だからです。

コールドスタートが気にするのはレイヤーではなくimportです。レイヤリング自体には実行時のコストはありませんでしたが、重いクライアントを熱心に構築するアダプターにはコストがかかりました。クライアントはハンドラーの外で一度だけ生成し、importのグラフは軽く保ってください。

ローカルのエンドツーエンドテストには、依然として本物の環境が必要です。ヘキサゴナルな構造はユニットテストを救ってくれましたが、IAMやSQSのリドライブ、API Gatewayの癖までシミュレートはしてくれません。統合テストに本物の置き場所を与えるため、Terraformで管理する環境を10個保っていました。

十数個を超えて育つと見込まれるサーバーレスのコードベースを始めるなら、内部構造は5個目の関数より前に決めてください。そして「ハンドラーは10行」というルールは交渉の余地なしにしてください。

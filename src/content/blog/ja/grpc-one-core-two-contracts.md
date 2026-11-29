---
title: "アプリにはgRPC、パートナーにはREST、その後ろに1つのコア"
description: "モバイルアプリはバックエンドとgRPCで話し、事業者クライアントはRESTで話し、どちらも1つのgRPCコアに行き着きます。gRPCがREST APIと比べて何を変えるのか、何がコストになるのか、頼る前に確かめておきたい設定と抜け穴をまとめました。"
searchDescription: "モバイルアプリはgRPC、事業者はRESTで接続し、どちらも同じコアに届きます。RESTと比べてgRPCで何が変わり、何がコストになるかを説明します。"
pubDate: "2026-11-28"
heroImage: "/blog/hero-grpc.svg"
thumbnail: "/blog/thumb/grpc.jpg"
heroImageAlt: "図：モバイルアプリと事業者のAPIクライアントが、1つのタスク内にあるgRPCエッジとRESTエッジという2つのエッジを通って、1つのgRPCコアに到達する。"
tags: [api-design, go, architecture]
---

3か月前、[gRPCがどこにもない](/ja/blog/two-outboxes-one-pattern/)プラットフォームについて書き、すべてをHTTP/JSONという1つのトランスポートに揃えるのは強みだと主張しました。あのプラットフォームにとっては、いまでもそう思っています。

その次に携わったシステムは、逆を行くものでした。モバイルアプリはバックエンドとgRPCで話し、バックエンドは自分自身ともgRPCで話します。それでいて、そのすぐ隣にREST APIも持っています。いま私がgRPCについて知っていることの大半は、その2つの境目から来ています。

このシステムは本人確認(KYC)を行います。事業者が1回限りの確認を依頼し、利用者が公的な身分証のICカードをスマートフォンにかざし、プラットフォームがICチップのデータを外部のプロバイダーで検証して結果を返します。バックエンドはECS Fargate上のGo、アプリはFlutterです。コード例では名前を変えていますが、形は実物のままです。

## gRPCもHTTPである

**gRPC**はリモートプロシージャコールのフレームワークです。サービスとメッセージを `.proto` ファイルに書き、そこから両端のコードを生成すると、ネットワーク越しの呼び出しが型付きの関数呼び出しのように見えてきます。

ただ、その下にあるのはやはりHTTPです。[ワイヤープロトコルはHTTP/2の上に定義されています](https://github.com/grpc/grpc/blob/master/doc/PROTOCOL-HTTP2.md)。それぞれの呼び出しは `/package.Service/Method` へのリクエストで、`content-type: application/grpc` を持ち、結果はHTTPトレーラーの `grpc-status` として返ってきます。

アクセスログを読むときは、これを覚えておいてください。gRPCのエラーで失敗した呼び出しも、HTTPのレベルではリクエストそのものはうまくいっているので、ログ上はHTTPの `200` として現れます。失敗はトレーラーの中にあります。

つまりRESTとgRPCは同じトランスポートを共有していて、違うのは、どれだけの判断をこちらに委ねるかです。

| | REST + JSON | gRPC |
|---|---|---|
| 契約 | 任意(OpenAPI) | 必須。`.proto` ファイルがあり、両端のコードを生成する |
| ペイロード | JSONテキスト。毎回フィールド名を含む | Protocol Buffersのバイナリ。フィールドは番号で識別 |
| HTTPバージョン | 問わない | HTTP/2 |
| 呼び出しの形 | リクエスト/レスポンス | Unaryに加え、サーバー・クライアント・双方向のストリーミング |
| 失敗の表現 | HTTPステータスと、自分で設計するボディ | 17個のステータスコードと、型付きのエラー詳細 |
| 時間制限 | クライアントごとの流儀 | デッドラインがプロトコルの一部 |
| ブラウザ | そのまま使える | gRPC-Webと、間に立つプロキシが必要 |
| 手で叩く | `curl` | 専用のツールが必要 |

RESTの列をちょっと見てください。契約は任意で、エラーの形式は自分で設計し、タイムアウトは各クライアントがたまたまやっていること次第です。公開APIなら、私はその自由が好きです。ただ1つのシステムの内側では、それがコストになります。2つのチームがあれば、その選択も2通りになるからです。gRPCはそれを一度だけ決め、両端をその決定に従わせるコードを生成します。

## 速さについて

gRPCは速い、という話はおそらく聞いたことがあるでしょう。速いのは確かですが、限界もあります。

JSONがフィールド名をまるごと書くところで、Protocol Buffersは[フィールド番号をワイヤーに書き](https://protobuf.dev/programming-guides/encoding/)、値をバイナリで符号化します。なのでメッセージは小さくなり、生成されたコードはテキストから構造を見つけ出すのではなく、既知のレイアウトをパースします。さらに[HTTP/2は多重化によって](https://www.rfc-editor.org/rfc/rfc9113)1本のコネクションで多数の呼び出しを運び、ヘッダーを圧縮するので、呼び出しの多いクライアントがリクエストごとに新しいコネクションの代償を払わずに済みます。

このシステムのベンチマークは手元にないので、数字は挙げません。ここでの1回の確認はモバイルアプリからのUnary呼び出しが3〜4回で、その規模なら私は契約のためにgRPCを選び、レイテンシの改善はおまけと考えます。REST APIもHTTP/2で提供できるので、コネクションの利点はHTTP/2のものであり、gRPCはそれを受け継いでいるだけです。

## 1つのコア、2つのエッジ

それぞれの検証サービスは、1つのタスクに3つのコンテナという構成です。

1つ目はモバイルアプリ向けのgRPCサーバー。2つ目は事業者クライアント向けのRESTサーバーで、OpenAPIで記述され、OAuth2で保護されています。そしてその両方の後ろにコアがあり、状態、[暗号処理](/ja/blog/sealed-after-verification/)、外部プロバイダーへの呼び出しを受け持ちます。

2つのエッジはどちらもそのコアのgRPCクライアントです。RESTエッジはJSONを受け取り、コアにgRPCで呼び出し、JSONを返します。エッジからコアへのホップはタスクの外に出ないので、TLSなしで動いています。

この分け方は、相手側に誰がいるかと一致しています。アプリとバックエンドは同じ組織が出荷するので、アプリを生成された契約に従わせることができます。事業者クライアントは他社のエンジニアで、それぞれ自分のスタックを持っているので、彼らにはOpenAPIドキュメントと `curl` の例を渡します。

## あえて2つの契約を持つ

コアとアプリは `.proto` ファイルを共有していません。

例として呼び出しを1つ取り上げます。これから何に同意するのかを利用者に表示するために、アプリが行う呼び出しです。コア側では、リクエストはこうなっています。

```proto
// core contract: nine RPCs, used only by the two edges
message GetCheckDetailsRequest {
  string request_id = 1 [(buf.validate.field).string.min_len = 1];
}
```

そしてアプリ側のサービスは、これが全体です。

```proto
// app contract: four RPCs, three of them take no input
service VerificationService {
  rpc GetCheckDetails(google.protobuf.Empty) returns (GetCheckDetailsResponse);
  rpc SubmitDocument(SubmitDocumentRequest)  returns (google.protobuf.Empty);
  rpc CancelCheck(google.protobuf.Empty)     returns (google.protobuf.Empty);
  rpc GetReturnURL(google.protobuf.Empty)    returns (GetReturnURLResponse);
}
```

コアには `request_id` が必要です。アプリは `Empty` を送り、その契約には、どのリクエストのことかを書けるフィールドがそもそもありません。

アプリは確認の開始時にトークンを受け取っていて、リクエストを指し示す手段はそのトークンだけです。IDを書き換えて他人の確認について尋ねることはできません。メッセージにIDを書く場所がないからです。

これはどこでも通用するルールだと思います。呼び出し側が何を言ってよいかから書き始め、コアが必要とする残りはエッジに補わせる。

## IDはメタデータに乗る

トークンは[gRPCのメタデータ](https://grpc.io/docs/guides/metadata/)で運ばれます。メッセージの隣でHTTP/2ヘッダーとして送られる、キーと値の組です。

アプリはトークンをそこに1つのキーで入れます。サーバー側ではUnaryインターセプターがそれを検証してリクエストIDを呼び出しのコンテキストに入れ、ハンドラーはそこからIDを読みます。トークンは[PASETOの `v4.local`](https://github.com/paseto-standard/paseto-spec/blob/master/docs/01-Protocol-Versions/Version4.md)なので、暗号化と認証が施されていて、アプリは中のIDを読むことも変えることもできません。

インターセプターはgRPC版のミドルウェアで、このチェーンは上から下へ読める短さです。

```go
grpc.ChainUnaryInterceptor(
    middleware.Trace(),              // every later failure has a trace id
    middleware.AccessLog(logger),    // wraps the rest, so rejections are logged
    middleware.Maintenance(on),      // one switch closes the edge
    middleware.CallerToken(tokens),  // metadata -> request id in context
    protovalidatemw.UnaryServerInterceptor(validator), // contract rules
)
```

トークンの検査はバリデーションより前に走るので、有効なトークンを持たない呼び出し元は、ボディに何を入れても `Unauthenticated` を受け取ります。そしてトークンの検査を通らないメソッドが1つだけあります。標準のヘルスチェックです。これを呼ぶのはロードバランサーで、ロードバランサーはトークンを持っていないからです。

## エラーも契約の一部

gRPCの呼び出しは、[17個のステータスコード](https://grpc.io/docs/guides/status-codes/)のいずれかで終わります。コードが伝えるのは失敗の種類だけです。もっと伝えたいときは、ステータスに型付きの詳細を付けます。gRPCはこれを[より豊かなエラーモデル](https://grpc.io/docs/guides/error/)と呼んでいます。

このシステムでは、コアが機械の読める `reason` と小さなメタデータのマップを持つ `google.rpc.ErrorInfo` を付けます。アプリはそれを読んで利用者に何を表示するかを決めるので、メッセージの文面と照合する必要はありません。これに頼る前に1つ確認してください。すべてのgRPCライブラリがエラー詳細に対応しているわけではありません。ここで使っているGoとDartのライブラリは対応しています。

そのうえで、何を通してよいかはエッジごとに決めます。

gRPCエッジは削ぎ落とします。内部のエラーメッセージは、エンジニアが他のエンジニアとログのために書くもので、スマートフォンの画面のためのものではありません。なのでエッジはステータスコードを残し、コアから来たすべてのエラーのメッセージと詳細を落とします。例外は、利用者に次の行動を伝えるためにアプリが必要とする理由の、短い許可リストだけです。

```go
// simplified
if st.Code() == codes.Unauthenticated && allowedReason(st) {
    return err // details pass through for the app's UX
}
return status.Error(st.Code(), "") // code survives, message does not
```

RESTエッジのほうは翻訳をします。コアのgRPCコードを同じ意味のHTTPステータスに変え、ほとんどの行は[grpc-gatewayが使う表](https://github.com/grpc-ecosystem/grpc-gateway/blob/main/runtime/errors.go)と一致します。その中で、私なら真似する判断が2つあります。`FailedPrecondition` は `400` になります。名前の似た `412 Precondition Failed` は条件付きリクエストヘッダーのためのものだからです。そして、5xxに対応するコアの失敗はクライアントに5xxとして届き、4xxに付け替えられることはありません。500未満のものはハンドラー自身のドメインエラーになります。こうしておけば、エラー率のアラームもクライアントのリトライも、実際に起きたことに反応します。

同じルールは1つ下の層、コアとプロバイダーの間でも成り立ちます。プロバイダーがコアの知らない結果コードを返した場合、コアはそれをプロバイダー側の障害として扱い、書類を拒否しません。「確認できなかった」と「あなたの書類は無効です」は、人に伝える内容として別のものであり、コードと理由の組み合わせがこの2つを分けておきます。

## ロードバランサーを越えてモバイルアプリへ

コンテナはプライベートサブネットで動いているので、アプリがコンテナに直接接続することはありません。アプリの接続は、公開されたAWSのApplication Load Balancerで終端します。ロードバランサーはHTTPSリスナーでTLSを終端し、リクエストパスからターゲットグループを選び、タスクのIPのgRPCポートへ2本目の接続を張ります。

gRPCが壊れやすいのは、この2本目の接続です。プロトコルはHTTP/2の上に定義されていて、呼び出しのステータスをトレーラーで返しますが、Application Load Balancerは指定しない限りターゲットとHTTP/1.1で話します。それを指定するのが次の設定です。

```yaml
target_group:
  protocol_version: GRPC          # default is HTTP1
  health_check:
    path: /grpc.health.v1.Health/Check
    matcher: "0"                  # gRPC status OK
listener_rule:
  path_patterns: ["/verification.*"]
```

ターゲットグループの[プロトコルバージョン](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-target-groups.html)を `GRPC` にし、HTTPSリスナーを使います。ヘルスチェックは[標準のgRPCヘルスサービス](https://github.com/grpc/grpc/blob/master/doc/health-checking.md)に向け、ステータス `0` を成功とします。[デフォルトのまま](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/target-group-health-checks.html)にすると、ロードバランサーはサーバーが実装していないパスを呼び、ステータス `12`(`UNIMPLEMENTED`)を正常と数えます。それで分かるのは、何かが応答したということだけです。

ルーティングはリクエストパスで行われ、gRPCのパスはprotoのパッケージ名で始まるので、パッケージ名はルーティングキーを兼ねます。私はこのシステムでprotoのパッケージ名を変更したことがありますが、新しい名前に対応するロードバランサーのルールは、インフラのリポジトリでの別の変更でした。コードの差分には、それが必要だというヒントが何もありません。

## gRPCが任せてくる2つのこと

1つ目はバリデーションです。`.proto` ファイルの `min_len = 1` のような制約はアノテーションで、何かがそれを評価しなければなりません。Goの標準ジェネレーターは `Validate()` メソッドを生成しません。go-grpc-middlewareの古い [`validator` インターセプター](https://github.com/grpc-ecosystem/go-grpc-middleware/blob/main/interceptors/validator/validator.go)は各メッセージにそのメソッドを探し、見つからなければエラーを出さずにメッセージを通します。結果として、契約にはルールがあり、チェーンには何も検査しないインターセプターがある、という状態になります。対策は、アノテーションを実行時に評価する[protovalidate](https://github.com/bufbuild/protovalidate)を使ったインターセプターに差し替え、バリデーターに空のメッセージを渡して違反を期待するテストを1本足すことです。

ついでに、各層が何を検査するかも決めておきましょう。このシステムでは、エッジはフィールドが存在するかを検査します。サイズとエンコーディングは、書類のフォーマットを知っているモジュールが、そのバイト列を使うコードのすぐ隣で検査します。

2つ目はデッドラインです。[デフォルトでは](https://grpc.io/docs/guides/deadlines/)、gRPCクライアントはサーバーがかかるだけ待ちます。デッドラインは呼び出し側が、呼び出しごとに設定します。Goでは、ハンドラーが自分のコンテキストを次の呼び出しに渡すとデッドラインとキャンセルが引き継がれ、ここの2つのエッジはコアを呼ぶときにそうしています。ただしそれはすべて、最初の呼び出し元であるクライアントがそもそもデッドラインを設定していることが前提です。

## FinTechやGovTechのチームが選ぶ理由

[gRPCの公式サイト](https://grpc.io/about/)は、採用企業としてSquare、Netflix、Cockroach Labs、Cisco、Juniper Networksの名前を挙げていて、gRPC自体はGoogleの社内RPC基盤から生まれました。これらのチームがなぜ選んだのかは、私には分かりません。私が見てきたのは、誤った答えが高くつくシステムでgRPCが働いているところです。

アプリが送ってよいものの変更は、1つのファイルの差分です。レビュアーはそれを読めますし、bufのようなツールは、変更が互換性を壊すならビルドを失敗させられます。失敗は列挙されたコードと理由として届くので、「リトライする」「利用者に伝える」「誰かを呼び出す」を特定の値に結びつけられます。認証情報はペイロードとは別に運ばれ、どのハンドラーが走るよりも前に1つのインターセプターが検査します。そしてモバイル側でパーサーを手書きする人はいないので、片側だけでフィールド名が間違っている、ということも起こりません。

## それでもRESTを選ぶ場面

まずパートナー向けのAPIで、このシステムがRESTエッジを持ち続けているのもその理由からです。次にブラウザです。[ブラウザはgRPCのHTTP/2プロトコルを直接話せない](https://grpc.io/blog/state-of-grpc-web/)ので、gRPC-Webには手前にプロキシが必要です。

そして、人が手で叩く必要のあるものです。チームのテストツールはJSONを話し、アプリ向けAPIを呼べなかったので、チームはテスト用に小さなHTTP-to-gRPCプロキシを保守しています。私自身もそこにサービスを2つ追加しました。REST APIであれば、その役目は `curl` で済んでいたはずです。

契約を2つ持つことには、継続的なコストもあります。エッジは一方のメッセージからもう一方へフィールドを手作業で写していて、ここにはそれが32個あるリクエストがあり、両側の足並みはレビューとテストで保っています。

## 両端を出荷するならgRPC、そうでなければREST

このようなシステムをゼロから作るとしたら、私はこの分け方を残します。1つの組織が両端を出荷するところはgRPC、クライアントを他の誰かが書くところはRESTです。

エッジにはそれぞれ専用の契約を持たせ、IDはメタデータに置いてバリデーションより前に検査します。ステータスコードと理由はAPIの一部として扱い、内部のメッセージはエッジで止めます。そしてテストかgrepが違うと示すまでは、何もバリデーションされておらず、何にもデッドラインがないと考えておきます。

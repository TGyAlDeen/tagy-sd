---
title: "実践gRPC：1つのコア、2つの契約"
description: "gRPCはREST APIと比べて何を変えるのか、どこで採用する価値があるのか。モバイルアプリ、ロードバランサー、2つのエッジ、1つのgRPCコアで構成された本人確認システムを例に、端から端まで見ていきます。"
pubDate: "2026-11-28"
heroImage: "/blog/hero-grpc.svg"
heroImageAlt: "図：モバイルアプリと事業者のAPIクライアントが、1つのタスク内にあるgRPCエッジとRESTエッジという2つのエッジを通って、1つのgRPCコアに到達する。"
---

いま携わっているシステムの中で、私がいちばん学びが多いと感じているメッセージには、フィールドが1つもありません。モバイルアプリが「これから何に同意するのか」を利用者に表示するとき、アプリは `GetRequestData` を呼び、`google.protobuf.Empty` を送ります。どのリクエストのことなのか。それをアプリが指定することは許されていません。この空のメッセージが、このシステムがgRPCを使う理由の大部分を説明してくれます。そこで本記事ではこれを題材に、もう少し広い問いを考えます。**gRPCはREST APIと比べて実際に何を変えるのか、そしてその変化はいつコストに見合うのか。**

対象は本人確認(KYC)のプラットフォームです。事業者が1回限りの確認を依頼し、利用者が公的な身分証のICカードをスマートフォンにかざし、プラットフォームがICチップのデータを外部の検証プロバイダーで検証して結果を返します。構成はECS Fargate上のGoサービスと、その手前のFlutterアプリです。以下のコード例では名前を変えていますが、形は実物のままです。

## 同じHTTP、違う約束

**gRPC**はリモートプロシージャコールのフレームワークです。サービスとメッセージを `.proto` ファイルに記述すると、両端で生成されたコードが、ネットワーク越しの呼び出しを型付きの関数呼び出しに変えてくれます。HTTPの代替ではありません。[gRPCのワイヤープロトコルはHTTP/2の上に定義されています](https://github.com/grpc/grpc/blob/master/doc/PROTOCOL-HTTP2.md)。すべての呼び出しは `/package.Service/Method` へのリクエストで、`content-type: application/grpc` を持ち、呼び出しの結果は `grpc-status` としてHTTPトレーラーで運ばれます。アクセスログを読む前に知っておきたい帰結が1つあります。gRPCステータスで失敗したRPCも、HTTPとしては `200` です。

つまりRESTとの比較は、トランスポートの話ではありません。その上でそれぞれのスタイルが何を約束するか、の話です。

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

RESTの列をもう一度読むと、「自分で決める」がいかに多いかに気づきます。公開APIにとってはそれがRESTの強みで、システムの内側ではコストになります。チームごとに少しずつ違う決め方をするからです。gRPCは代わりに決めてくれて、さらに両側をその決定に従わせるコードまで生成します。

## 速さはどこから来るのか

gRPCが速いと言われる根拠は3つの仕組みにあります。それぞれに限界があるので、中身を知っておく価値があります。

- **メッセージが小さい。** Protocol Buffersがワイヤーに載せるのはフィールド*名*ではなく[フィールド*番号*](https://protobuf.dev/programming-guides/encoding/)で、値はバイナリで符号化されます。メッセージのたびに `"expiration_date":` が繰り返されることはありません。
- **パースが安い。** 生成されたコードは既知のレイアウトを読みます。JSONパーサーはテキストから構造を見つけ出さなければなりません。
- **コネクションが1本。** [HTTP/2](https://www.rfc-editor.org/rfc/rfc9113)は1本のコネクション上で多数の呼び出しをストリームとして多重化し、ヘッダーを圧縮します。呼び出しの多いクライアントが、リクエストごとにコネクションの代償を払わずに済みます。

限界もあります。REST APIもHTTP/2で提供できるので、3点目はgRPCだけのものではありません。また、このシステムのベンチマークは手元にないので、数字は挙げません。ここでの1回の確認は、スマートフォンからのUnary呼び出しが3〜4回です。gRPCがこのシステムにもたらしているのは、私の見るところレイテンシではありません。契約です。

## 形：1つのコア、2つのエッジ

このシステムの検証サービスはすべて同じテンプレートに従っています。1つのタスクに3つのコンテナです。

- モバイルアプリ向けの **gRPCエッジ**。
- 事業者クライアント向けの **RESTエッジ**。OpenAPIで記述され、OAuth2で保護されています。
- 状態、暗号処理、外部プロバイダーへの呼び出しを受け持つ **コア**。

2つのエッジはどちらもコアのgRPCクライアントです。RESTエッジはビジネスロジックの2つ目の実装ではなく、翻訳者です。JSONを受け取り、コアにgRPCで呼び出し、JSONを返します。エッジからコアへのホップはタスクの中に留まるため、TLSを使っていません。

この分け方は、相手が誰かに従っています。アプリとバックエンドは同じ組織が出荷するので、アプリは生成された契約に従わせることができます。事業者クライアントは他社のエンジニアで、それぞれのスタックを持っています。彼らにとって正しいインターフェースは、OpenAPIドキュメントと `curl` の例です。

## 契約をあえて2つ持つ

コアが話す `.proto` と、アプリが話す `.proto` は別物です。冒頭の呼び出しを、コア側から見るとこうなります。

```proto
// core contract: nine RPCs, used only by the two edges
message GetRequestDataRequest {
  string request_id = 1 [(buf.validate.field).string.min_len = 1];
}
```

そして、アプリ向けサービスの全体がこちらです。

```proto
// app contract: four RPCs, three of them take no input
service VerificationService {
  rpc GetRequestData(google.protobuf.Empty) returns (GetRequestDataResponse);
  rpc CheckSignature(CheckSignatureRequest)  returns (google.protobuf.Empty);
  rpc Cancel(google.protobuf.Empty)          returns (google.protobuf.Empty);
  rpc GetRedirectURL(google.protobuf.Empty)  returns (GetRedirectURLResponse);
}
```

コアには `request_id` が必要です。アプリの契約には、それを入れるフィールドがありません。アプリは確認の開始時に受け取ったトークンを持っていて、リクエストを指し示す手段はそのトークンだけです。IDを書き換えて他人の確認について尋ねることはできません。メッセージにIDを書く場所がないからです。

どのシステムにも持っていきたい考え方がこれです。**エッジの契約は、コアが何を聞く必要があるかではなく、呼び出し側が何を言ってよいかから書く。** その2つの差を埋めるのがエッジの仕事です。

## IDはメタデータに住む

[gRPCのメタデータ](https://grpc.io/docs/guides/metadata/)は、メッセージと一緒にHTTP/2ヘッダーとして送られるキーと値の組です。アプリはトークンをそこに、1つのメタデータキーで送ります。サーバー側ではUnaryインターセプターがトークンを検証し、リクエストIDを呼び出しのコンテキストに入れ、ハンドラーはコンテキストからそれを読みます。トークンは[PASETOの `v4.local`](https://github.com/paseto-standard/paseto-spec/blob/master/docs/01-Protocol-Versions/Version4.md)で、暗号化と認証が施されているため、アプリは中のIDを読むことも書き換えることもできません。

インターセプターはgRPCにおけるミドルウェアです。チェーンは短く、そのままポリシーとして読めます。

```go
grpc.ChainUnaryInterceptor(
    interceptor.TraceHeader(),         // every later failure has a trace id
    interceptor.Logger(logger),        // wraps the rest, so rejections are logged
    interceptor.MaintenanceMode(on),   // one switch closes the edge
    interceptor.RequestToken(tokens),  // metadata -> request id in context
    protovalidatemw.UnaryServerInterceptor(validator), // contract rules
)
```

順序には意味があります。トークンの検査はバリデーションより前にあるので、有効なトークンを持たない呼び出し元は、ボディに何を入れていても `Unauthenticated` を受け取ります。また、トークンのインターセプターは1つのメソッドだけを素通しします。標準のヘルスチェックです。ロードバランサーはトークンなしでこれを呼びます。

## エラーも契約の一部

gRPCの呼び出しは、[17個のステータスコード](https://grpc.io/docs/guides/status-codes/)のいずれかで終わります。失敗の*種類*を伝えるには十分ですが、どの失敗かを伝えるには足りません。よく使われる答えが、[より豊かなエラーモデル](https://grpc.io/docs/guides/error/)です。ステータスに型付きの詳細を付けます。コアは、機械が読める `reason` と小さなメタデータのマップを持つ `google.rpc.ErrorInfo` を付け、アプリはメッセージの文面ではなくそれらを読んで、何を表示するかを決めます。エラー詳細はすべてのgRPCライブラリが対応しているわけではないので、依存する前に確認してください。ここで使っているGoとDartのライブラリは対応しています。

そのうえで、何を通してよいかはエッジごとに決めます。

**gRPCエッジは削ぎ落とす。** 内部のメッセージはエンジニアとログのために書かれたものです。そこでエッジは、コアから来たすべてのエラーについてステータスコードだけを残し、メッセージと詳細を落とします。例外は1つで、利用者に次の行動を伝えるためにアプリが必要とする理由の許可リストです。

```go
// simplified
if st.Code() == codes.Unauthenticated && allowedReason(st) {
    return err // details pass through for the app's UX
}
return status.Error(st.Code(), "") // code survives, message does not
```

**RESTエッジは翻訳する。** コアのgRPCコードを同じ意味のHTTPステータスに対応づけます。ほとんどの行は[grpc-gatewayが使う表](https://github.com/grpc-ecosystem/grpc-gateway/blob/main/runtime/errors.go)と同じです。その中で、真似する価値のある判断が2つあります。

- `FailedPrecondition` は `400` にします。名前の似た `412 Precondition Failed` にはしません。412はHTTPでは条件付きリクエストヘッダーのためのものです。
- コアの失敗が5xxに対応するなら、クライアントには5xxを返します。500未満に対応するなら、ハンドラー自身のドメインエラーを使います。結果として、「コアが落ちている」が「あなたのリクエストが間違っている」と報告されることはなくなり、エラー率のアラームもクライアントのリトライも真実を見ることになります。

同じ注意は1つ下の層にも当てはまります。外部プロバイダーがコアの知らない結果コードを返したとき、コアはそれをプロバイダー側の障害として分類し、書類の拒否としては扱いません。本人確認では、「確認できなかった」と「あなたの書類は無効です」を決して混同してはならず、ステータスコードと理由の組み合わせが、この2つの答えに別々の形を与えます。

## ロードバランサーを越えてスマートフォンへ

スマートフォンはコンテナに直接届きません。そして、ターゲットに対してHTTP/1.1しか話さないロードバランサーはgRPCを壊します。AWSのApplication Load Balancerでは、3つの設定がそれを支えています。

```yaml
target_group:
  protocol_version: GRPC          # default is HTTP1
  health_check:
    path: /grpc.health.v1.Health/Check
    matcher: "0"                  # gRPC status OK
listener_rule:
  path_patterns: ["/verification.*"]
```

- ターゲットグループの[プロトコルバージョン](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-target-groups.html)は `GRPC` でなければならず、リスナーはHTTPSでなければなりません。
- ヘルスチェックは[標準のgRPCヘルスサービス](https://github.com/grpc/grpc/blob/master/doc/health-checking.md)を呼び、成功はgRPCステータス `0` です。[デフォルトのまま](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/target-group-health-checks.html)だと、ロードバランサーはサーバーが実装していないパスを呼び、ステータス `12`(`UNIMPLEMENTED`)を正常とみなします。それが証明するのは、何かが応答したということだけです。
- ルーティングにはリクエストパスを使い、gRPCのパスはprotoのパッケージ名で始まります。つまりパッケージ名がルーティングキーになります。パッケージ名の変更は、コードの変更であると同時にインフラの変更でもあります。

## gRPCがやってくれない2つのこと

**バリデーションルールは実行してくれません。** `.proto` ファイルの `min_len = 1` のような制約はアノテーションです。誰かがそれを評価しなければなりません。Goでは、標準のジェネレーターは `Validate()` メソッドを生成しません。go-grpc-middlewareの古い [`validator` インターセプター](https://github.com/grpc-ecosystem/go-grpc-middleware/blob/main/interceptors/validator/validator.go)は各メッセージにそのメソッドを探し、メソッドがなければエラーを出さずにメッセージを通します。ルールは契約にあり、インターセプターはチェーンにあり、それでいて何も検査されていない、という状態になります。修正は1行です。アノテーションを実行時に評価する[protovalidate](https://github.com/bufbuild/protovalidate)を使ったインターセプターに替えます。ガードはテスト1本です。空のメッセージをバリデーターに渡し、違反が返ることを要求します。

各層に何を任せるかを決めておくことも役に立ちます。ここではエッジが検査するのは存在だけです。サイズとエンコーディングは、書類のフォーマットを知っているモジュールが、そのバイト列を使うコードのすぐ隣で検査します。

**デッドラインは設定してくれません。** [デフォルトでは](https://grpc.io/docs/guides/deadlines/)、gRPCクライアントはサーバーがかかるだけ待ち続けます。デッドラインを設定するのは呼び出し側で、呼び出しのたびに行います。Goでは、ハンドラーが自分のコンテキストを次の呼び出しに渡せば、デッドラインとキャンセルがそのまま伝播します。ここでは2つのエッジがどちらも、コアを呼ぶときにそうしています。ただしこの伝播が役に立つのは、最初の呼び出し元がデッドラインを設定している場合だけです。まずクライアントでそれを探してください。

## 規制の厳しい領域で選ばれる理由

[gRPCの公式サイト](https://grpc.io/about/)は、採用企業としてSquare、Netflix、Cockroach Labs、Cisco、Juniper Networksを挙げています。gRPC自体はGoogleの社内RPC基盤から生まれました。これらのチームの事情を私が語ることはできません。語れるのは、誤った答えが高くつくシステムで、どの性質が実際に働いているのを見ているかです。

- **契約がレビューできる成果物である。** アプリが送ってよいものの変更は、1つのファイルの差分です。bufのようなツールは、互換性を壊す変更でビルドを失敗させられます。
- **失敗に語彙がある。** コードと理由が列挙されているので、「リトライする」「利用者に伝える」「誰かを呼び出す」を、それぞれ特定の値に結びつけられます。
- **IDがペイロードから分離されている。** 認証情報はメタデータで運ばれ、どのハンドラーが走るよりも前に、1か所で検査されます。
- **クライアントがパーサーを手書きしない。** モバイルアプリは生成されたスタブを使います。片側だけでフィールド名を書き間違えることは起こりません。

## それでもRESTを選ぶ場面

- **パートナー向けのAPI。** このシステムがRESTエッジを持ち続けているのは、まさにこの理由です。
- **ブラウザ。** [ブラウザはgRPCのHTTP/2プロトコルを直接話せません](https://grpc.io/blog/state-of-grpc-web/)。gRPC-Webにはプロキシが必要です。
- **人が手で叩く必要のあるもの。** JSONを話すテストツールではアプリ向けAPIを呼べなかったので、チームはテスト用に小さなHTTP-to-gRPCプロキシを保守しています。`curl` で済んでいれば不要だった、れっきとした作業です。

サービス間の呼び出しがすべてHTTP/JSONというプラットフォームにも携わったことがあり、[そこではトランスポートが1つであることが強みでした](/ja/blog/two-outboxes-one-pattern/)。gRPCは選択肢であって、デフォルトではありません。

契約を2つ持つことには、継続的なコストもあります。エッジは、一方のメッセージからもう一方へフィールドを手作業で写します。ここにはフィールドが32個あるリクエストがあり、両側の足並みを揃えるのはレビューとテストに委ねられています。

## 持ち帰りたいこと

- gRPCとRESTは同じHTTPの上にあります。違うのは、どれだけのことが最初から決まっているかです。システムの内側では、多く決まっているほうがたいてい良い結果になります。
- エッジごとに専用の契約を持たせ、その呼び出し元が何を言ってよいかから書く。
- IDはメタデータに置き、バリデーションより前にインターセプターで検査する。
- ステータスコードとエラー理由はAPIとして扱う。メッセージはエッジで落とす。
- テストかgrepが証明してくれるまで、何もバリデーションされておらず、何にもデッドラインがないと仮定する。

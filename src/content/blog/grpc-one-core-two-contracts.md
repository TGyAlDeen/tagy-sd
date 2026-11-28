---
title: "gRPC in practice: one core, two contracts"
description: "What gRPC changes compared with a REST API, where it earns its place, and how one identity-verification system uses it end to end: a mobile app, a load balancer, two edges and a single gRPC core."
pubDate: "2026-11-28"
heroImage: "/blog/hero-grpc.svg"
heroImageAlt: "Diagram: a mobile app and a business API client reach one gRPC core through two edges, a gRPC edge and a REST edge, inside one task."
---

The message I find most instructive in the system I work on has no fields. When the mobile app needs to show a person what they are about to consent to, it calls `GetRequestData` and sends `google.protobuf.Empty`. Which request does it mean? The app is never allowed to say. That empty message explains most of why this system speaks gRPC, so I'll use it as the worked example for a broader question: **what does gRPC actually change compared with a REST API, and when is that change worth paying for?**

The system is an identity-verification (KYC) platform. A business asks for a one-time check, a person taps their government ID card on their phone, and the platform verifies the chip data with an external provider and reports the result. It is Go services on ECS Fargate with a Flutter app in front. Names in the snippets below are changed; the shapes are real.

## Same HTTP, different promises

**gRPC** is a remote procedure call framework: you describe services and messages in a `.proto` file, and generated code on both ends turns a network call into a typed function call. It is not an alternative to HTTP. [Its wire protocol is defined on top of HTTP/2](https://github.com/grpc/grpc/blob/master/doc/PROTOCOL-HTTP2.md): every call is a request to `/package.Service/Method` with `content-type: application/grpc`, and the outcome of the call travels in HTTP trailers as `grpc-status`. One consequence is worth knowing before you read an access log: an RPC that fails with a gRPC status is still an HTTP `200`.

So the comparison with REST is not about the transport. It is about what each style promises you on top of it.

| | REST + JSON | gRPC |
|---|---|---|
| Contract | optional (OpenAPI) | required: the `.proto` file, with code generated for both ends |
| Payload | JSON text, field names in every message | Protocol Buffers binary, fields identified by number |
| HTTP version | any | HTTP/2 |
| Call styles | request/response | unary, plus server, client and bidirectional streaming |
| Failure | an HTTP status and a body you design | 17 status codes, plus typed error details |
| Time limits | whatever each client does | a deadline is part of the protocol |
| Browser | native | needs gRPC-Web and a proxy in between |
| Poking at it | `curl` | needs tooling |

Read the REST column again and notice how much of it is "you decide". That is REST's strength for a public API and its cost inside a system: every team decides slightly differently. gRPC decides for you, and generates the code that holds both sides to the decision.

## Where the speed comes from

The speed claims made for gRPC rest on three mechanisms, and it helps to know them, because each has a limit.

- **Smaller messages.** Protocol Buffers puts a [field *number* on the wire](https://protobuf.dev/programming-guides/encoding/), not a field name, and encodes values in binary. There is no `"expiration_date":` repeated in every message.
- **Cheaper parsing.** The generated code reads a known layout. A JSON parser has to discover the structure from text.
- **One connection.** [HTTP/2 multiplexes](https://www.rfc-editor.org/rfc/rfc9113) many calls as streams on a single connection and compresses headers. A chatty client stops paying for a connection per request.

The limits: a REST API can be served over HTTP/2 as well, so the third point is not exclusive to gRPC. And I have no benchmark from this system to offer, so I won't quote a number. A verification here is three or four unary calls from a phone. What I see gRPC buying this system is not latency. It is the contract.

## The shape: one core, two edges

Every verification service in the system follows the same template: three containers in one task.

- A **gRPC edge** for the mobile app.
- A **REST edge** for business clients, described with OpenAPI and protected with OAuth2.
- A **core** that owns the state, the cryptography and the call to the external provider.

Both edges are gRPC clients of the core. The REST edge is not a second implementation of the business logic. It is a translator: JSON in, a gRPC call to the core, JSON out. The edge-to-core hop uses no TLS because it stays inside the task.

The split follows who is on the other end. The same organisation ships the app and the backend, so the app can be held to a generated contract. Business clients are other companies' engineers with their own stacks, and for them an OpenAPI document and a `curl` example are the right interface.

## Two contracts, on purpose

The core speaks one `.proto`. The app speaks a different one. Here is the core's side of the call from the opening paragraph:

```proto
// core contract: nine RPCs, used only by the two edges
message GetRequestDataRequest {
  string request_id = 1 [(buf.validate.field).string.min_len = 1];
}
```

And here is the whole app-facing service:

```proto
// app contract: four RPCs, three of them take no input
service VerificationService {
  rpc GetRequestData(google.protobuf.Empty) returns (GetRequestDataResponse);
  rpc CheckSignature(CheckSignatureRequest)  returns (google.protobuf.Empty);
  rpc Cancel(google.protobuf.Empty)          returns (google.protobuf.Empty);
  rpc GetRedirectURL(google.protobuf.Empty)  returns (GetRedirectURLResponse);
}
```

The core needs a `request_id`. The app contract has no field for one. The app holds a token it received when the verification started, and that token is the only way to name a request. A caller cannot ask about somebody else's verification by editing an id, because the message gives it nowhere to put an id.

This is the idea I'd take to any system: **write the edge contract from what the caller is allowed to say, not from what the core needs to hear.** The difference between the two is the edge's job.

## Metadata is where identity lives

[gRPC metadata](https://grpc.io/docs/guides/metadata/) is a set of key-value pairs sent as HTTP/2 headers alongside the message. The app sends its token there, under a single metadata key. On the server, a unary interceptor validates the token and puts the request id into the call's context, and the handler reads it from the context. The token is [PASETO `v4.local`](https://github.com/paseto-standard/paseto-spec/blob/master/docs/01-Protocol-Versions/Version4.md), which is encrypted and authenticated, so the app cannot read or alter the id it carries.

Interceptors are gRPC's middleware, and the chain is short enough to read as a policy:

```go
grpc.ChainUnaryInterceptor(
    interceptor.TraceHeader(),         // every later failure has a trace id
    interceptor.Logger(logger),        // wraps the rest, so rejections are logged
    interceptor.MaintenanceMode(on),   // one switch closes the edge
    interceptor.RequestToken(tokens),  // metadata -> request id in context
    protovalidatemw.UnaryServerInterceptor(validator), // contract rules
)
```

The order does work. The token check sits before validation, so a caller without a valid token gets `Unauthenticated` whatever it put in the body. The token interceptor also lets one method through untouched: the standard health check, which the load balancer calls without a token.

## Errors are part of the contract

A gRPC call ends with one of [17 status codes](https://grpc.io/docs/guides/status-codes/). That is enough to say what *class* of failure happened, and not enough to say which one. The usual answer is [the richer error model](https://grpc.io/docs/guides/error/): attach typed details to the status. The core attaches a `google.rpc.ErrorInfo` carrying a machine-readable `reason` and a small metadata map, and the app reads those, not the text of a message, to decide what to show. Not every gRPC library supports error details, so check yours before you depend on them; the Go and Dart libraries used here do.

Then each edge decides what may cross it.

**The gRPC edge strips.** Internal messages are written for engineers and logs. So the edge keeps the status code and drops the message and details of every error from the core, with one exception: an allowlist of reasons the app needs in order to tell the person what to do next.

```go
// simplified
if st.Code() == codes.Unauthenticated && allowedReason(st) {
    return err // details pass through for the app's UX
}
return status.Error(st.Code(), "") // code survives, message does not
```

**The REST edge translates.** It maps the core's gRPC code to the HTTP status with the same meaning, using [the same table grpc-gateway uses](https://github.com/grpc-ecosystem/grpc-gateway/blob/main/runtime/errors.go) for most rows. Two decisions in it are worth copying:

- `FailedPrecondition` becomes `400`, not the similar-sounding `412 Precondition Failed`, which HTTP reserves for conditional request headers.
- If the core's failure maps to a 5xx, the client gets a 5xx. If it maps below 500, the handler's own domain error is used. The effect is that "the core is down" can never be reported as "your request was wrong", so error-rate alarms and client retries see the truth.

The same care applies one level down. When the external provider returns a result code the core does not recognise, the core classifies it as a provider failure, never as a rejected document. In identity verification, "we could not check" and "your document is invalid" must never be confused, and a status code plus a reason gives the two answers different shapes.

## Through the load balancer to a phone

A phone cannot reach a container directly, and a load balancer that speaks only HTTP/1.1 to its targets will break gRPC. On an AWS Application Load Balancer, three settings carry it:

```yaml
target_group:
  protocol_version: GRPC          # default is HTTP1
  health_check:
    path: /grpc.health.v1.Health/Check
    matcher: "0"                  # gRPC status OK
listener_rule:
  path_patterns: ["/verification.*"]
```

- The target group's [protocol version](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-target-groups.html) must be `GRPC`, and the listener must be HTTPS.
- The health check calls [the standard gRPC health service](https://github.com/grpc/grpc/blob/master/doc/health-checking.md), and success is gRPC status `0`. [Left at its defaults](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/target-group-health-checks.html), the load balancer calls a path your server does not implement and treats status `12` (`UNIMPLEMENTED`) as healthy, which proves only that something answered.
- Routing uses the request path, and a gRPC path starts with the proto package. That makes the package name a routing key: renaming a package is an infrastructure change as well as a code change.

## Two things gRPC will not do for you

**It will not run your validation rules.** Constraints such as `min_len = 1` in a `.proto` file are annotations. Something has to evaluate them. In Go, the standard generator does not produce a `Validate()` method. The older [`validator` interceptor](https://github.com/grpc-ecosystem/go-grpc-middleware/blob/main/interceptors/validator/validator.go) in go-grpc-middleware looks for that method on each message, and if the method is absent it lets the message through without an error. The rules are in the contract, the interceptor is in the chain, and nothing is checked. The fix is one line: use an interceptor backed by [protovalidate](https://github.com/bufbuild/protovalidate), which evaluates the annotations at runtime. The guard is one test: pass an empty message to the validator and require a violation.

It also helps to decide what belongs at each layer. Here the edge checks presence only. Size and encoding are checked by the module that knows the document format, next to the code that uses the bytes.

**It will not set a deadline.** [By default](https://grpc.io/docs/guides/deadlines/) a gRPC client waits for as long as the server takes. The deadline is the caller's to set, on every call. In Go the deadline and cancellation then propagate when a handler passes its own context to the next call, which is what both edges here do when they call the core. That propagation is only useful if the first caller set a deadline at all, so look for it in the client first.

## Why regulated domains reach for it

[gRPC's own site](https://grpc.io/about/) lists Square, Netflix, Cockroach Labs, Cisco and Juniper Networks among its adopters, and it grew out of Google's internal RPC system. I can't speak for those teams. I can say which properties I see doing real work in a system where a wrong answer is expensive:

- **The contract is a reviewable artifact.** A change to what the app may send is a diff to one file, and tools such as buf can fail a build on a breaking change.
- **Failure has a vocabulary.** Codes and reasons are enumerated, so "retry", "tell the user" and "page someone" can each be tied to specific values.
- **Identity is separate from payload.** Credentials travel in metadata and are checked in one place, before any handler runs.
- **Clients don't hand-write parsers.** The mobile app uses a generated stub. A field cannot be misspelled on one side only.

## Where I'd still choose REST

- **Partner-facing APIs.** This system keeps a REST edge for exactly this reason.
- **Browsers.** [A browser cannot speak gRPC's HTTP/2 protocol directly](https://grpc.io/blog/state-of-grpc-web/); gRPC-Web needs a proxy.
- **Anything people must poke by hand.** Test tools that speak JSON could not call the app-facing API, so the team maintains a small HTTP-to-gRPC proxy for testing. That is real work that `curl` would have made unnecessary.

I have also worked on a platform where every service-to-service call was HTTP/JSON, and [one transport for everything was a strength there](/blog/two-outboxes-one-pattern/). gRPC is a choice, not a default.

Two contracts also have a running cost: the edge copies fields from one message to the other by hand. One request here has 32 of them, and keeping the two sides in step is left to review and tests.

## What I'd carry forward

- gRPC and REST share HTTP. What differs is how much is decided for you, and inside a system more decided is usually better.
- Give each edge its own contract, written from what that caller may say.
- Put identity in metadata and check it in an interceptor, before validation.
- Treat status codes and error reasons as API. Strip messages at the edge.
- Assume nothing is validated and nothing has a deadline until a test or a grep shows you otherwise.

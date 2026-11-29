---
title: "gRPC for the app, REST for partners, one core behind both"
description: "A mobile app speaks gRPC to the backend, business clients speak REST, and both land on one gRPC core. What gRPC changes compared with a REST API, what it costs, and the settings and gaps to check before you rely on it."
pubDate: "2026-11-28"
heroImage: "/blog/hero-grpc.svg"
thumbnail: "/blog/thumb/grpc.jpg"
heroImageAlt: "Diagram: a mobile app and a business API client reach one gRPC core through two edges, a gRPC edge and a REST edge, inside one task."
---

Three months ago I wrote about a platform with [no gRPC anywhere](/blog/two-outboxes-one-pattern/), and I argued that using one HTTP/JSON transport for everything was a strength. I still think it was, for that platform.

The system I worked on next went the other way. The mobile app speaks gRPC to the backend, and the backend speaks gRPC to itself. And yet it still keeps a REST API next to all that. Most of what I know about gRPC now comes from the line between those two.

This post walks through that system. It covers what gRPC is next to a REST API, how one core serves both kinds of client, how errors and identity are handled at each edge, and two things gRPC left for us to do ourselves.

The system verifies identity (KYC). A business asks for a one-time check, a person taps their government ID card on their phone, and the platform verifies the chip data with an external provider and reports the result back. The backend is Go on ECS Fargate, and the app is Flutter. I've changed the names in the code snippets, but the shapes are real.

## gRPC is HTTP too

**gRPC** is a remote procedure call framework. You describe your services and messages in a `.proto` file, you generate code for both ends from it, and a network call starts to look like a typed function call.

Underneath, though, it's still HTTP. [The wire protocol is defined on top of HTTP/2](https://github.com/grpc/grpc/blob/master/doc/PROTOCOL-HTTP2.md). Each call is a request to `/package.Service/Method` with `content-type: application/grpc`, and the result comes back in the HTTP trailers as `grpc-status`.

This matters when you read an access log. A call that failed with a gRPC error still shows up there as an HTTP `200`, because at the HTTP level the request went fine and the failure is in the trailer.

REST and gRPC share the same transport, then, and differ in how much they leave you to decide:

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

In the REST column, a contract is optional, the error format is yours to design, and timeouts are whatever each client happens to do. For a public API I like that freedom. Inside one system, though, it costs you, because two teams will make those choices two different ways. gRPC makes them once, and then generates the code that holds both ends to them.

## About the speed

You've probably heard that gRPC is fast, and it is, with limits.

Protocol Buffers writes a [field number on the wire](https://protobuf.dev/programming-guides/encoding/) where JSON writes the full field name, and it encodes values in binary. So the messages come out smaller, and the generated code parses a layout it already knows instead of discovering it from text. On top of that, [HTTP/2 multiplexes](https://www.rfc-editor.org/rfc/rfc9113) many calls over one connection and compresses the headers, so a chatty client stops paying for a fresh connection per request.

I don't have a benchmark from this system, so I won't give you a number. One verification here is three or four unary calls from the mobile app, and at that volume I'd choose gRPC for its contract and treat any latency gain as a bonus. You can serve a REST API over HTTP/2 as well, so the connection benefit belongs to HTTP/2, and gRPC only inherits it.

## One core, two edges

Each verification service is three containers in one task.

The first is a gRPC server for the mobile app. The second is a REST server for business clients, described with OpenAPI and protected with OAuth2. And behind both of them sits the core, which owns the state, [the cryptography](/blog/sealed-after-verification/) and the call to the external provider.

Both edges are gRPC clients of that core. The REST edge takes JSON in, makes a gRPC call to the core, and sends JSON back. The hop from edge to core never leaves the task, so it runs without TLS.

The split lines up with who sits on the other end. The same organisation ships the app and the backend, so it can hold the app to a generated contract. Business clients are engineers at other companies, each with their own stack, so they get an OpenAPI document and a `curl` example.

## Two contracts, on purpose

The core and the app don't share a `.proto` file.

Take one call as an example, the one the app makes to show a person what they're about to consent to. On the core's side, the request looks like this:

```proto
// core contract: nine RPCs, used only by the two edges
message GetCheckDetailsRequest {
  string request_id = 1 [(buf.validate.field).string.min_len = 1];
}
```

And here's the whole service on the app's side:

```proto
// app contract: four RPCs, three of them take no input
service VerificationService {
  rpc GetCheckDetails(google.protobuf.Empty) returns (GetCheckDetailsResponse);
  rpc SubmitDocument(SubmitDocumentRequest)  returns (google.protobuf.Empty);
  rpc CancelCheck(google.protobuf.Empty)     returns (google.protobuf.Empty);
  rpc GetReturnURL(google.protobuf.Empty)    returns (GetReturnURLResponse);
}
```

The core needs a `request_id`. The app sends `Empty`, and its contract has no field at all where it could say which request it means.

The app received a token when the verification started, and that token is the only way to point at a request. You can't ask about somebody else's verification by editing an id, because the message has no place to put one.

I'd write any edge contract this way: start from what the caller is allowed to say, and let the edge fill in the rest of what the core needs.

## Identity rides in metadata

The token travels in [gRPC metadata](https://grpc.io/docs/guides/metadata/), which is key-value pairs sent as HTTP/2 headers next to the message.

The app puts its token there under one key. On the server, a unary interceptor validates it and puts the request id into the call's context, and the handler reads it from there. The token is [PASETO `v4.local`](https://github.com/paseto-standard/paseto-spec/blob/master/docs/01-Protocol-Versions/Version4.md), so it's encrypted and authenticated, and the app can neither read nor change the id inside it.

Interceptors are gRPC's version of middleware, and this chain is short enough to read top to bottom:

```go
grpc.ChainUnaryInterceptor(
    middleware.Trace(),              // every later failure has a trace id
    middleware.AccessLog(logger),    // wraps the rest, so rejections are logged
    middleware.Maintenance(on),      // one switch closes the edge
    middleware.CallerToken(tokens),  // metadata -> request id in context
    protovalidatemw.UnaryServerInterceptor(validator), // contract rules
)
```

The token check runs before validation, so a caller without a valid token gets `Unauthenticated` no matter what it puts in the body. And there's one method that skips the token check: the standard health check, because the load balancer is the one calling it, and the load balancer has no token.

## Errors are part of the contract

A gRPC call ends with one of [17 status codes](https://grpc.io/docs/guides/status-codes/). A code tells you only the class of failure. If you want to say more, you attach typed details to the status, which gRPC calls [the richer error model](https://grpc.io/docs/guides/error/).

In this system, the core attaches a `google.rpc.ErrorInfo` with a machine-readable `reason` and a small metadata map. The app reads those to decide what to show the person, so it never has to match on the text of a message. Check your client library before you rely on this, because not every gRPC library supports error details. The Go and Dart ones used here do.

Then each edge decides what's allowed to cross it.

The gRPC edge strips errors down. Engineers write internal error messages for other engineers and for logs, not for a phone screen, which is why the edge keeps the status code and drops the message and details of every error that comes from the core. The only exception is a short allowlist of reasons the app needs, so it can tell the person what to do next:

```go
// simplified
if st.Code() == codes.Unauthenticated && allowedReason(st) {
    return err // details pass through for the app's UX
}
return status.Error(st.Code(), "") // code survives, message does not
```

The REST edge translates instead. It turns the core's gRPC code into the HTTP status with the same meaning, and most rows match [the table grpc-gateway uses](https://github.com/grpc-ecosystem/grpc-gateway/blob/main/runtime/errors.go). I'd copy two of its decisions. `FailedPrecondition` becomes `400`, because the similar-sounding `412 Precondition Failed` belongs to conditional request headers. And a core failure that maps to a 5xx reaches the client as a 5xx, never relabelled as a 4xx, while anything below 500 becomes the handler's own domain error. That way your error-rate alarms and your clients' retries react to what happened.

The same rule holds one level down, between the core and the provider. If the provider returns a result code the core doesn't recognise, the core treats it as a provider failure and doesn't reject the document. "We couldn't check" and "your document is invalid" are different things to tell a person, and a code plus a reason keeps them apart.

## Through the load balancer to the mobile app

The containers run in private subnets, so the app never connects to one directly. Its connection ends at a public AWS Application Load Balancer. The load balancer terminates TLS on an HTTPS listener, picks a target group from the request path, and opens a second connection to the task's IP on the gRPC port.

That second connection is where gRPC tends to break. The protocol is defined over HTTP/2 and returns the call's status in trailers, but an Application Load Balancer speaks HTTP/1.1 to its targets unless you tell it otherwise. These are the settings that tell it:

```yaml
target_group:
  protocol_version: GRPC          # default is HTTP1
  health_check:
    path: /grpc.health.v1.Health/Check
    matcher: "0"                  # gRPC status OK
listener_rule:
  path_patterns: ["/verification.*"]
```

You set the target group's [protocol version](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-target-groups.html) to `GRPC` and use an HTTPS listener. You point the health check at [the standard gRPC health service](https://github.com/grpc/grpc/blob/master/doc/health-checking.md) and accept status `0`. If you [leave the defaults](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/target-group-health-checks.html), the load balancer calls a path your server doesn't implement and counts status `12` (`UNIMPLEMENTED`) as healthy, which only tells you that something answered.

Routing goes by request path, and a gRPC path begins with the proto package name, so the package name doubles as a routing key. I renamed a proto package on this system, and the load balancer rule for the new name was a separate change in the infrastructure repository. Nothing in the code diff gives you a hint that it's needed.

## Two things gRPC leaves to you

The first is validation. A constraint such as `min_len = 1` in a `.proto` file is an annotation, and something has to evaluate it. Go's standard generator doesn't produce a `Validate()` method. The older [`validator` interceptor](https://github.com/grpc-ecosystem/go-grpc-middleware/blob/main/interceptors/validator/validator.go) in go-grpc-middleware looks for that method on each message, and when it doesn't find one, it lets the message through without an error. You end up with rules in the contract and an interceptor in the chain that checks nothing. The fix is to swap in an interceptor backed by [protovalidate](https://github.com/bufbuild/protovalidate), which evaluates the annotations at runtime, and to add one test that hands the validator an empty message and expects a violation.

While you're there, decide what each layer checks. On this system, the edge checks that fields are present. The module that knows the document format checks size and encoding, right next to the code that uses the bytes.

The second is deadlines. [By default](https://grpc.io/docs/guides/deadlines/), a gRPC client waits as long as the server takes. The caller sets the deadline, on each call. In Go, the deadline and cancellation carry over when a handler passes its context to the next call, and both edges here do that when they call the core. But all of that depends on the first caller, the client, setting a deadline to begin with.

## Why FinTech and GovTech teams pick it

[gRPC's own site](https://grpc.io/about/) names Square, Netflix, Cockroach Labs, Cisco and Juniper Networks as adopters, and gRPC grew out of Google's internal RPC system. I don't know why those teams chose it. I watched it work in a system where a wrong answer is expensive.

A change to what the app may send is a diff to one file. A reviewer can read it, and a tool such as buf can fail the build if the change breaks compatibility. Failures arrive as enumerated codes and reasons, so you can tie "retry", "tell the user" and "page someone" to specific values. Credentials travel apart from the payload, and one interceptor checks them before any handler runs. And nobody on the mobile side hand-writes a parser, so you won't find a field name misspelled on one side only.

## Where I'd still pick REST

Partner-facing APIs are the first case, and this system keeps its REST edge for that reason. Browsers are another: [a browser can't speak gRPC's HTTP/2 protocol directly](https://grpc.io/blog/state-of-grpc-web/), so gRPC-Web needs a proxy in front.

And then there's anything a person has to poke at by hand. The team's test tools speak JSON and couldn't call the app-facing API, so the team keeps a small HTTP-to-gRPC proxy for testing. I added two services to it myself, and with a REST API, `curl` would have done that job.

Two contracts also have a running cost. The edge copies fields from one message to the other by hand, 32 of them in one request here, with review and tests keeping the two sides in step.

## gRPC where you ship both ends, REST where you don't

If I were building a system like this from scratch, I'd keep the split: gRPC where one organisation ships both ends, REST where someone else writes the client.

I'd give each edge its own contract, with identity in metadata and checked before validation. I'd treat status codes and reasons as part of the API, and let internal messages stop at the edge. And until a test or a grep proves otherwise, I'd assume nothing is validated and nothing has a deadline.

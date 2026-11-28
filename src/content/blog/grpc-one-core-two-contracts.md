---
title: "One gRPC core, two edges, two contracts"
description: "A mobile app speaks gRPC to the backend, business clients speak REST, and both land on one gRPC core. What gRPC changes compared with a REST API, what it costs, and the settings and gaps to check before you rely on it."
pubDate: "2026-11-28"
heroImage: "/blog/hero-grpc.svg"
heroImageAlt: "Diagram: a mobile app and a business API client reach one gRPC core through two edges, a gRPC edge and a REST edge, inside one task."
---

Three months ago I wrote about a platform with [no gRPC anywhere](/blog/two-outboxes-one-pattern/), and I argued that one HTTP/JSON transport for everything was a strength. I still think it was. The system I work on now goes the other way: the mobile app speaks gRPC to the backend, and the backend speaks gRPC to itself. It also keeps a REST API, and most of what I know about gRPC now comes from the line between the two.

The system verifies identity (KYC). A business asks for a one-time check, a person taps their government ID card on their phone, and the platform verifies the chip data with an external provider and reports the result. The backend is Go on ECS Fargate and the app is Flutter. I have changed the names in the snippets and kept the shapes.

## gRPC is HTTP too

**gRPC** is a remote procedure call framework. You describe services and messages in a `.proto` file, generate code for both ends, and a network call starts to look like a typed function call. Underneath, it is HTTP. [The wire protocol is defined on top of HTTP/2](https://github.com/grpc/grpc/blob/master/doc/PROTOCOL-HTTP2.md): each call is a request to `/package.Service/Method` with `content-type: application/grpc`, and the result comes back in HTTP trailers as `grpc-status`. Keep that in mind when you read an access log, because an RPC that failed with a gRPC status still shows up there as an HTTP `200`.

REST and gRPC share the transport and differ in how much they leave you to decide.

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

Look down the REST column and count the cells that amount to "you decide". For a public API I like that freedom. Inside one system it costs you, because two teams will decide two ways. gRPC makes those decisions once and generates the code that holds both ends to them.

## About the speed

You have probably heard that gRPC is fast. It is, with limits. Protocol Buffers writes a [field number on the wire](https://protobuf.dev/programming-guides/encoding/) where JSON writes the field name, and it encodes values in binary, so messages come out smaller and the generated code parses a layout it already knows. [HTTP/2 multiplexes](https://www.rfc-editor.org/rfc/rfc9113) many calls over one connection and compresses the headers, so a chatty client stops paying for a connection per request.

I have no benchmark from this system, so I won't give you a number. A verification here is three or four unary calls from the mobile app, and at that volume I'd choose gRPC for its contract and count any latency gain as a bonus. You can serve a REST API over HTTP/2 as well, so the connection benefit belongs to HTTP/2 and gRPC only inherits it.

## One core, two edges

Each verification service here is three containers in one task. One container is a gRPC server for the mobile app. Another is a REST server for business clients, described with OpenAPI and protected with OAuth2. Behind both sits the core, which owns the state, the cryptography and the call to the external provider.

Both edges are gRPC clients of the core. The REST edge takes JSON in, makes a gRPC call to the core and sends JSON back. The hop from edge to core stays inside the task, so it runs without TLS.

The split lines up with who sits on the other end. The same organisation ships the app and the backend, so it can hold the app to a generated contract. Business clients are engineers at other companies with their own stacks, so they get an OpenAPI document and a `curl` example.

## Two contracts

The core and the app do not share a `.proto`. Take one call, the one the app makes to show a person what they are about to consent to. On the core's side the request looks like this:

```proto
// core contract: nine RPCs, used only by the two edges
message GetCheckDetailsRequest {
  string request_id = 1 [(buf.validate.field).string.min_len = 1];
}
```

Here is the whole service on the app's side:

```proto
// app contract: four RPCs, three of them take no input
service VerificationService {
  rpc GetCheckDetails(google.protobuf.Empty) returns (GetCheckDetailsResponse);
  rpc SubmitDocument(SubmitDocumentRequest)  returns (google.protobuf.Empty);
  rpc CancelCheck(google.protobuf.Empty)     returns (google.protobuf.Empty);
  rpc GetReturnURL(google.protobuf.Empty)    returns (GetReturnURLResponse);
}
```

I would build an edge this way again: start from what the caller is allowed to say, and let the edge supply the rest of what the core needs. Here the app sends `Empty`, and its contract has no field in which to say which request it means. The app received a token when the verification started, and that token is the only way to point at a request, so you can't ask about somebody else's verification by editing an id when the message has no place to put one.

## Identity rides in metadata

[gRPC metadata](https://grpc.io/docs/guides/metadata/) is key-value pairs sent as HTTP/2 headers next to the message. The app puts its token there under one key. On the server a unary interceptor validates the token and puts the request id into the call's context, and the handler reads it from there. The token is [PASETO `v4.local`](https://github.com/paseto-standard/paseto-spec/blob/master/docs/01-Protocol-Versions/Version4.md), encrypted and authenticated, so the app can neither read nor change the id inside it.

Interceptors are gRPC's middleware. This chain is short enough to read top to bottom:

```go
grpc.ChainUnaryInterceptor(
    middleware.Trace(),              // every later failure has a trace id
    middleware.AccessLog(logger),    // wraps the rest, so rejections are logged
    middleware.Maintenance(on),      // one switch closes the edge
    middleware.CallerToken(tokens),  // metadata -> request id in context
    protovalidatemw.UnaryServerInterceptor(validator), // contract rules
)
```

The token check runs before validation, so a caller without a valid token gets `Unauthenticated` no matter what the body holds. One method skips the token check: the standard health check, because the load balancer calls it and has no token.

## Errors are part of the contract

A gRPC call ends with one of [17 status codes](https://grpc.io/docs/guides/status-codes/). A code identifies the class of failure and carries no more detail. To say more you attach typed details to the status, which gRPC calls [the richer error model](https://grpc.io/docs/guides/error/). The core attaches a `google.rpc.ErrorInfo` with a machine-readable `reason` and a small metadata map, and the app reads those to decide what to show, so the app does not have to match on message text. Check that your client library supports error details before you depend on them; the Go and Dart libraries here do.

Each edge then decides what crosses it. The gRPC edge strips: engineers write internal messages for other engineers and for logs, so the edge keeps the status code and drops the message and details of every error from the core. The exception is a short allowlist of reasons the app needs so it can tell the person what to do next.

```go
// simplified
if st.Code() == codes.Unauthenticated && allowedReason(st) {
    return err // details pass through for the app's UX
}
return status.Error(st.Code(), "") // code survives, message does not
```

The REST edge translates the core's gRPC code into the HTTP status with the same meaning. Most rows match [the table grpc-gateway uses](https://github.com/grpc-ecosystem/grpc-gateway/blob/main/runtime/errors.go). I would copy two of its decisions. `FailedPrecondition` becomes `400`, because the similar-sounding `412 Precondition Failed` belongs to conditional request headers. And a core failure that maps to a 5xx reaches the client as a 5xx, never relabelled as a 4xx, while anything that maps below 500 becomes the handler's own domain error. Your error-rate alarms and your clients' retries then react to what happened.

The same rule holds one level down, between the core and the provider. If the provider returns a result code the core doesn't recognise, the core treats it as a provider failure and does not reject the document. "We could not check" and "your document is invalid" are different answers to give a person, and a code plus a reason keeps them apart.

## Through the load balancer to the mobile app

The containers run in private subnets, so the mobile app never connects to one. Its connection ends at a public AWS Application Load Balancer, which terminates TLS on an HTTPS listener, picks a target group from the request path, and opens a second connection to the task's IP on the gRPC port. That second connection is where gRPC tends to fail. The protocol is defined over HTTP/2 and returns the call's status in trailers, and an Application Load Balancer speaks HTTP/1.1 to its targets unless you tell it otherwise. These are the settings that tell it:

```yaml
target_group:
  protocol_version: GRPC          # default is HTTP1
  health_check:
    path: /grpc.health.v1.Health/Check
    matcher: "0"                  # gRPC status OK
listener_rule:
  path_patterns: ["/verification.*"]
```

Set the target group's [protocol version](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-target-groups.html) to `GRPC` and use an HTTPS listener. Point the health check at [the standard gRPC health service](https://github.com/grpc/grpc/blob/master/doc/health-checking.md) and accept status `0`. If you [leave the defaults](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/target-group-health-checks.html), the load balancer calls a path your server doesn't implement and counts status `12` (`UNIMPLEMENTED`) as healthy, which tells you only that something answered.

Routing goes by request path, and a gRPC path begins with the proto package name, so the package name doubles as a routing key. I have renamed a proto package on this system, and the load balancer rule for the new name was a separate change in the infrastructure repository that the code diff gives no hint of.

## Two things gRPC leaves to you

Validation comes first. A constraint such as `min_len = 1` in a `.proto` file is an annotation, and something has to evaluate it. Go's standard generator doesn't produce a `Validate()` method. The older [`validator` interceptor](https://github.com/grpc-ecosystem/go-grpc-middleware/blob/main/interceptors/validator/validator.go) in go-grpc-middleware looks for that method on each message and, finding none, passes the message through without an error. You end up with rules in the contract and an interceptor in the chain that checks nothing. Swap in an interceptor backed by [protovalidate](https://github.com/bufbuild/protovalidate), which evaluates the annotations at runtime, and add one test that hands the validator an empty message and expects a violation.

Decide what each layer checks while you are there. On this system the edge checks presence. The module that knows the document format checks size and encoding, next to the code that uses the bytes.

Deadlines are the other one. [By default](https://grpc.io/docs/guides/deadlines/) a gRPC client waits as long as the server takes. The caller sets the deadline, per call. In Go, the deadline and cancellation carry over when a handler passes its context to the next call, and both edges here do that when they call the core. All of that depends on the first caller, the client, setting a deadline to begin with.

## Why FinTech and GovTech teams pick it

[gRPC's own site](https://grpc.io/about/) names Square, Netflix, Cockroach Labs, Cisco and Juniper Networks as adopters, and gRPC grew out of Google's internal RPC system. I don't know why those teams chose it. I have watched it work in a system where a wrong answer is expensive.

A change to what the app may send is a diff to one file. A reviewer can read it, and a tool such as buf can fail the build if the change breaks compatibility. Failures arrive as enumerated codes and reasons, which lets you tie "retry", "tell the user" and "page someone" to specific values. Credentials travel apart from the payload and get checked by one interceptor before any handler runs. Nobody on the mobile side hand-writes a parser, so you won't find a field name misspelled on one side only.

## Where I'd still pick REST

Partner-facing APIs are one case, and this system keeps its REST edge for them. Browsers are another: [a browser can't speak gRPC's HTTP/2 protocol directly](https://grpc.io/blog/state-of-grpc-web/), and gRPC-Web needs a proxy in front.

Then there is anything a person has to poke by hand. Our test tools speak JSON and couldn't call the app-facing API, so the team keeps a small HTTP-to-gRPC proxy for testing. I have added two services to it myself, and with a REST API `curl` would have done that job.

Two contracts cost something as well. The edge copies fields from one message to the other by hand, 32 of them in one request here, with review and tests to keep the two sides in step.

## What I'd keep

If I were building a system like this from scratch, I would keep the split: gRPC where one organisation ships both ends, REST where someone else writes the client. Each edge gets its own contract, with identity in metadata, checked before validation. I treat status codes and reasons as part of the API, and internal messages stop at the edge. Until a test or a grep shows otherwise, I assume nothing is validated and nothing has a deadline.

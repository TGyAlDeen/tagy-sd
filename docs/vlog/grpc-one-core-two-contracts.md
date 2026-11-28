# Vlog script: One gRPC core, two edges, two contracts

Spoken version of the blog post at `src/content/blog/grpc-one-core-two-contracts.md`. Same facts, same anonymization rules: no client, product, provider or service names on screen or in speech. About six minutes at a normal pace.

`[SCREEN]` lines say what is on screen. Everything else is spoken.

---

## 0:00 Cold open

`[SCREEN] Camera. Then the earlier post's title, "Two outboxes, one pattern".`

Three months ago I wrote about a platform that had no gRPC in it at all. Everything was HTTP and JSON, and I said that was a strength. I still think so.

The system I work on now goes the other way. The phone talks gRPC to the backend. The backend talks gRPC to itself. And it still keeps a REST API. Most of what I know about gRPC now comes from the line between those two.

## 0:30 What the system does

`[SCREEN] Hero diagram, static.`

It verifies identity. A business asks for a one-time check. A person taps their government ID card on their phone. We verify the chip data with an external provider and report the result. Go on the backend, Flutter in the app.

## 0:50 gRPC is HTTP too

`[SCREEN] One line: POST /package.Service/Method, content-type: application/grpc. Then: grpc-status in trailers.`

First thing to get straight. gRPC runs on HTTP/2. Each call is a request to a path made of the package, the service and the method. The result comes back in the trailers, as grpc-status.

So when you read an access log, a call that failed with a gRPC status still shows up as HTTP 200.

`[SCREEN] The REST versus gRPC table from the post.`

Here is how I compare the two. Look down the REST column and count how many cells say "you decide". For a public API I like that freedom. Inside one system it costs you, because two teams will decide two ways. gRPC decides once and generates the code for both ends.

## 1:50 Is it faster

`[SCREEN] Camera.`

You have heard gRPC is fast. It is, with limits. The messages are binary and carry field numbers where JSON carries names. HTTP/2 puts many calls on one connection.

I have no benchmark from this system, so I won't give you a number. One verification is three or four calls from a phone. At that volume I'd choose gRPC for the contract.

## 2:20 One core, two edges

`[SCREEN] Hero diagram, animated. Highlight the three containers in turn.`

Each service is three containers in one task. A gRPC server for the app. A REST server for business clients. Behind both, the core, which owns the state and the call to the provider.

Both edges are gRPC clients of the core. The REST edge takes JSON, calls the core over gRPC, and sends JSON back.

## 2:50 Two contracts

`[SCREEN] The core message with request_id. Then the app-facing service with Empty.`

This is the part I'd copy. The core and the app do not share a proto file.

On the core's side, the request carries a request id. On the app's side, the same call sends an empty message. The app has no field to say which request it means. It holds a token from the start of the verification, and the token is the only way to point at a request.

So you can't ask about somebody else's verification by editing an id. The message has no place to put one.

`[SCREEN] The interceptor chain. Highlight the token line, then the validation line.`

The token travels in metadata. An interceptor checks it and puts the request id into the context. That check runs before validation, so a caller with no valid token gets Unauthenticated whatever is in the body.

## 3:50 Errors

`[SCREEN] The stripError snippet.`

A gRPC call ends with one of seventeen status codes. To say more, the core attaches an ErrorInfo with a reason, and the app reads that reason.

The gRPC edge keeps the code and drops the message and details of every error from the core. A short allowlist of reasons gets through, the ones the app needs to tell the person what to do next.

The REST edge maps the code to an HTTP status. A core failure that maps to a 5xx reaches the client as a 5xx. It is never relabelled as a 4xx.

## 4:30 The load balancer

`[SCREEN] The YAML snippet. Highlight protocol_version, then the health check lines.`

Three settings on an AWS Application Load Balancer. Protocol version GRPC on the target group, with an HTTPS listener. Health check pointed at the standard gRPC health service, accepting status zero.

Leave the defaults and the load balancer calls a path your server doesn't implement, and counts "unimplemented" as healthy. That tells you only that something answered.

## 5:00 Two things gRPC leaves to you

`[SCREEN] Camera. Then two words on screen: Validation. Deadlines.`

Validation. A rule like min length one in a proto file is an annotation. Go's standard generator doesn't produce a Validate method. The older validator interceptor looks for that method, finds none, and passes the message through with no error. Use an interceptor backed by protovalidate, and add one test that sends an empty message and expects a violation.

Deadlines. By default a gRPC client waits as long as the server takes. The caller sets the deadline, on each call. Check your client first.

## 5:40 Where I'd still pick REST

`[SCREEN] Camera.`

Partner APIs. Browsers, which can't speak gRPC directly. And anything a person has to poke by hand. Our test tools speak JSON, so the team keeps a small HTTP-to-gRPC proxy for testing. I have added two services to it myself.

## 6:00 Close

`[SCREEN] Hero diagram, static. Post title and URL.`

If I built this again I'd keep the split. gRPC where one organisation ships both ends. REST where someone else writes the client. And until a test or a grep shows otherwise, I assume nothing is validated and nothing has a deadline.

The full write-up, with the code and the sources, is on the blog.

---
title: "Two outboxes, one pattern"
description: "Cloud Tasks for commands, Pub/Sub for events: the same transactional outbox, the same relay shape, the same HTTP delivery. The only real fork is the middle layer, and who owns the routing."
searchDescription: "One outbox pattern, used twice: Cloud Tasks delivers commands and Pub/Sub delivers events. Here is what stays the same and the one part that differs."
pubDate: "2026-09-01"
heroImage: "/blog/hero-two-outboxes.svg"
thumbnail: "/blog/thumb/two-outboxes.jpg"
tags: [messaging, gcp, architecture]
---

One platform, two message systems: Cloud Tasks for one kind of async work, Pub/Sub for another, both built behind the same transactional outbox.

The platform was a dozen Go microservices on Cloud Run with Cloud Spanner underneath. Every async hop in it works the same way: write the message into Spanner inside the business transaction, let a relay push it onto a managed GCP service, and get it back as an authenticated HTTP POST. [The transactional outbox post](/blog/transactional-outbox-event-driven-microservices/) covers why that first step matters. This one is about the fork in the middle, where Cloud Tasks carries point-to-point commands and Pub/Sub carries fan-out events. The useful way to tell them apart: ask whose Terraform changes when a new service needs to react to something.

## The shared pattern

A service never publishes directly. Instead it inserts a row into one of two outbox tables, `tasksMessages` or `pubsubMessages`, in the same Spanner transaction as its business data. That's what guarantees a message can't exist without its data, and the data can't exist without its message. Each table has a dedicated single-instance Cloud Run relay that polls for unpublished rows and hands them to the managed service. On the receiving end, consumers never run queue-client code at all: delivery is always an OIDC-signed HTTP POST to a normal route behind the load balancer.

Notice what that buys you. Because both paths deliver over plain HTTP, a message handler is an ordinary endpoint. It gets the same middleware, the same propagation of auth context, the same logging and the same local testing as any synchronous route would. The business logic never sees the messaging infrastructure at all.

## The fork: who owns the routing

In Spanner the two kinds of message row look almost the same. They differ in one field, and in where the Terraform lives:

| | Cloud Tasks (command) | Pub/Sub (event) |
|---|---|---|
| Routing field | `queueId` → one pre-bound endpoint | `topicId` → broadcast channel |
| Destination lives in | the **producer's** Terraform, with queue and target path defined together | each **consumer's** Terraform, with its own subscription and its own path |
| Producer knows receivers? | Yes, it even builds the HTTP headers | No, it has zero knowledge of subscribers |
| Copies delivered | exactly one handler | one per subscription |
| Flow control | per-queue dispatch rate + concurrency caps | none per consumer; push scales up |
| Dedup | task ID = message ID; duplicate enqueue returns `AlreadyExists` | none; consumers must be idempotent |
| Adding a receiver | change the producer's infra | consumer adds a subscription; producer untouched |
| Semantics | "call this endpoint later, with retries" | "this happened; react if you care" |

Look at the row about whether the producer knows its receivers. That's where the real distinction sits. A command is the producer's business: it knows who has to act, so the destination belongs in the producer's own config. An event is the consumers' business. The producer just names a fact, something like `user-account-created`, and every interested service attaches itself through its own infrastructure.

The platform's tech policy made Cloud Tasks the default for all async work, and kept Pub/Sub for the handful of real domain events where several services actually have to react. That way, "should this be an event?" stayed a deliberate design conversation instead of a reflex.

## A command: a service queuing work for itself

Here's the cleanest command example, where the same service plays producer and consumer. An external partner posts an order-completion notification. The commerce service inserts the business rows and a task row in one transaction, and returns 200 immediately. The relay picks up that row, buffers a task, and Cloud Tasks POSTs it back to a different endpoint on the same service. That's where the heavy work actually happens: a confirmation email through the mail gateway, and payment capture through billing.

Notice where the partner's request ends: at the database commit, nowhere else. Everything expensive rides on the task instead, with retries on non-2xx responses and per-queue rate limiting. Work like that has no business running inside someone else's HTTP request.

## The dedup rule and the relay crash window

Setting the Cloud Tasks task ID to the outbox `messageId` closes one specific gap:

1. The relay reads the row and creates the task in Cloud Tasks.
2. The relay crashes before it writes `publishedAt` back to Spanner.
3. On the next tick the row still looks unpublished, so the relay creates the task again.
4. Cloud Tasks sees the same task ID and rejects it with `AlreadyExists`.
5. The relay treats that as success and marks the row published.

All of that rests on one line: the relay explicitly ignores `AlreadyExists`. Take that line away, and any relay crash could send an order email twice, or capture a payment twice. Pub/Sub has no equivalent mechanism, and that's exactly why the other half of the policy exists: Pub/Sub consumers have to be idempotent themselves.

## An event: signup fan-out

Watch what happens when a user signs up. The identity service inserts the user rows and the event row in one transaction, naming only a topic. The relay publishes it, and each push subscription delivers its own copy. The points service initializes an account. The notification service creates default settings. The identity service subscribes too, and assigns a referral code in a handler of its own.

That last subscription is the one that shows the decoupling is real. Even the producer's own follow-up work rides on the event and stays out of the signup transaction. Signup stays a minimal atomic write, and everything after it is just a reaction, including the work that happens inside the same service. When a new service later needed to react to signups, the change was one subscription in that service's Terraform. The identity service never knew about it.

## One transport

There is no gRPC anywhere in this system. Sync APIs, Cloud Tasks dispatch and Pub/Sub push are all HTTP/JSON, with OIDC tokens and an authentication-context header riding along on every call. gRPC shows up only inside the cloud SDKs and the local emulators. One transport buys you one middleware stack, one way to read a trace, one way to `curl` a handler when something breaks. It's also what makes "consumers are ordinary endpoints" true for the async paths too.

The rule I'd carry into another system: route commands through infrastructure the producer owns, and events through infrastructure the consumers own. If you can't tell which column of that table a message belongs in, you haven't actually decided whether the producer is allowed to know who's listening. That decision is the real architectural choice here, more than the queue technology ever is.

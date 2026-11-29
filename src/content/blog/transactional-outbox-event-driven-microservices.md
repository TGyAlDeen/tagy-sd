---
title: "Event-driven microservices without losing events: the transactional outbox in practice"
description: "How we kept orders, payments, and downstream services consistent on Cloud Run and Spanner using the transactional outbox pattern and task-queue relay workers, and what we'd do differently."
pubDate: "2026-06-14"
heroImage: "/blog/hero-outbox.svg"
thumbnail: "/blog/thumb/outbox.jpg"
---

This post is about the transactional outbox pattern as we used it on a consumer e-commerce platform I worked on. I'll explain the bug it prevents, how the outbox and its relay work, why consumers have to be idempotent, how we chained multi-step purchase flows on top of it, and what running it taught us.

The platform was Go microservices on Cloud Run with Cloud Spanner as the primary database. Roughly a dozen services orchestrated multi-step purchase flows against several downstream systems, including a payment gateway.

The bug in question doesn't crash anything. A payment gets captured, an order stays frozen, and no alarm fires. The system disagrees with itself. It comes from two ordinary lines of code: commit the row, then publish the event. If the process dies between them, downstream services never hear about the order. Swap the two lines, and a rollback means they hear about an order that doesn't exist.

That dual write was the one failure the money path couldn't afford. It would mean a payment captured with no matching order transition, or an order stuck waiting for an event that was never published, and you'd find the drift in a reconciliation query, because no alert would catch it. The transactional outbox fixes it, and it's a well-documented pattern.

## The core idea

You stop publishing to a message bus as a side effect. You write the event into the same database transaction as the state change:

```sql
-- One Spanner read-write transaction
INSERT INTO Orders (OrderId, Status, ...) VALUES (@id, 'CONFIRMED', ...);
INSERT INTO OutboxEvents (EventId, Topic, Payload, CreatedAt, PublishedAt)
VALUES (@eventId, 'order.confirmed', @payload, PENDING_COMMIT_TIMESTAMP(), NULL);
```

Either both rows exist or neither does. The database's atomicity, which you were already paying for, now covers your messaging as well.

A separate relay worker then reads the unpublished rows and pushes them out. We used Cloud Tasks for delivery. The relay enqueues one task per event, aimed at the consumer's endpoint, marks the row as published, and leaves retries with exponential backoff to the task queue.

```go
func (r *Relay) Tick(ctx context.Context) error {
    events, err := r.repo.FetchUnpublished(ctx, batchSize)
    if err != nil {
        return err
    }
    for _, ev := range events {
        if err := r.tasks.Enqueue(ctx, ev); err != nil {
            return err // leave the row; next tick retries
        }
        if err := r.repo.MarkPublished(ctx, ev.ID); err != nil {
            return err // task may fire twice, so consumers must dedupe
        }
    }
    return nil
}
```

The comment on the last error path states the contract. The outbox gives you at-least-once delivery and never exactly-once. If the relay crashes between enqueueing and marking the row published, the event goes out twice. You won't get exactly-once out of the transport layer, so the consumers have to deal with duplicates.

## Idempotent consumers

At-least-once delivery only works if a redelivery does no harm. Each domain made sure of that in its own way. The relay checks a published flag before it enqueues and swallows the task queue's duplicate error. The payment path dedupes on an idempotency key per request. The form that generalizes, and the one I'd copy, is a dedupe record committed together with the state change:

```go
// Inside the consumer's own transaction
applied, err := s.repo.TryRecordEvent(ctx, ev.ID) // INSERT OR IGNORE semantics
if err != nil || !applied {
    return err // duplicate: ack and move on
}
// ... apply the state change in the same transaction
```

The dedupe record and the state change commit atomically, so the consumer has a small outbox of its own, running in the opposite direction. Wherever a consumer did this, a duplicate delivery changed nothing.

![Animated diagram: a task queue redelivers event e-42 to a consumer; the first delivery commits the dedupe row and the state change in one transaction, the redelivery is recognized and ignored](/blog/inline-idempotent.svg)

## Multi-step flows

A purchase flow crossed several services: reserve inventory, authorize the payment, confirm the order, trigger fulfillment, send notifications. We chose not to use a saga framework. Each step was an event, an idempotent handler and then the next event, and the outbox made sure no link in that chain was dropped silently.

Two design rules kept this manageable.

Events carry facts and never commands. An event is `order.confirmed`, and it is never `send_email_please`. Each consumer decides what a fact means for it. The producer doesn't need to know who is listening, and you can add a consumer without touching the producer.

Every flow has one owner service. One service owns the order state machine and is the only writer of order-lifecycle events, and the others react. When something goes wrong at 2 a.m., there is exactly one place to look to find out what state an order is in.

For payments, we put all the card, wallet and convenience-store methods behind a dedicated gateway service. External payment providers have their own retry behavior, callbacks and failure vocabulary. If that had leaked into the order service, our core state machine would have been tied to a third party's quirks. The gateway translated provider callbacks into the same internal events everything else consumed.

## Running it

Some things mattered more in production than they had in the design document.

The outbox table grows. A scheduled job deleted published rows after a retention window. Spanner copes with large tables, but an outbox that grows without bound slows the relay's `FetchUnpublished` scan. Index on `(PublishedAt, CreatedAt)` and keep the working set small.

Order isn't guaranteed. Task queues don't promise it. Where sequence mattered, in state machine transitions, consumers validated the transition and didn't trust arrival order. An `order.shipped` that turns up before `order.confirmed` is parked and retried, and isn't applied.

For observability, the relay exports `oldest_unpublished_age` as a metric. That one gauge catches almost every failure: a stuck relay, a backed-up task queue, a consumer that keeps erroring. Alert on the age and leave queue depth alone.

Context cancellation caught us once. A cache write fired in a goroutine inherited the request's context and was cancelled partway through, the moment the handler returned. We fixed it by running the work synchronously on the request path, and [the full postmortem](/blog/context-cancellation-postmortem/) has the details.

## Generate the plumbing, and start early

If I were starting again, I'd generate the outbox plumbing. Early on we hand-wrote the relay and repository code in each service, and the drift between those implementations caused most of the friction. We later consolidated on a shared internal library and a DAO code generator, and after that adopting the pattern cost almost nothing.

I'd also introduce the pattern before the first consistency incident. The outbox costs one extra table and one small worker. Without it, the cost is reconciling order and payment records by hand with a SQL script, and your users' trust in checkout.

This post is the first in a short series about the same platform. The others are [One interface, four ways to pay](/blog/payment-gateway-abstraction/), [Service-to-service auth without a service mesh](/blog/cloud-run-sidecar-auth/), and [When a goroutine is the wrong tool](/blog/context-cancellation-postmortem/).

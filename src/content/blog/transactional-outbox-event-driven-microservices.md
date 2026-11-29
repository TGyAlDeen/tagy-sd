---
title: "Event-driven microservices without losing events: the transactional outbox in practice"
description: "How we kept orders, payments, and downstream services consistent on Cloud Run and Spanner using the transactional outbox pattern and task-queue relay workers, and what we'd do differently."
searchDescription: "How we kept orders, payments and other services consistent on Cloud Run and Spanner with the transactional outbox, and what we would do differently."
pubDate: "2026-06-14"
heroImage: "/blog/hero-outbox.svg"
thumbnail: "/blog/thumb/outbox.jpg"
tags: [messaging, gcp, database]
---

A payment gets captured. The order it belongs to stays frozen, nothing crashes, no alarm fires, and the system has just quietly started disagreeing with itself. The only way you'd find out is a reconciliation query.

That's the failure the transactional outbox pattern exists to rule out, and it's the one we built around on a consumer e-commerce platform I worked on: Go microservices running on Cloud Run, Cloud Spanner as the primary database, and roughly a dozen services orchestrating multi-step purchase flows against several downstream systems, including a payment gateway.

Trace the bug back and you land on two ordinary lines of code: commit the row, then publish the event. If the process dies between them, downstream services never hear about the order, so it sits there waiting for an event that's never coming. Swap the two lines instead, and a rollback means they hear about an order that doesn't exist.

That dual write was the one failure the money path couldn't afford: a payment captured with no matching order transition, or an order stuck on an event that was never published, and no alert would ever catch the drift, only a reconciliation query would. The transactional outbox fixes it, and it's a well-documented pattern. Here's how we used it.

## The core idea

You stop publishing to a message bus as a side effect. Instead you write the event into the same database transaction as the state change:

```sql
-- One Spanner read-write transaction
INSERT INTO Orders (OrderId, Status, ...) VALUES (@id, 'CONFIRMED', ...);
INSERT INTO OutboxEvents (EventId, Topic, Payload, CreatedAt, PublishedAt)
VALUES (@eventId, 'order.confirmed', @payload, PENDING_COMMIT_TIMESTAMP(), NULL);
```

Either both rows exist or neither does. The database's atomicity, which you were already paying for, now covers your messaging too.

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

Notice what that comment on the last error path is actually saying. The outbox gives you at-least-once delivery and never exactly-once. If the relay crashes between enqueueing and marking the row published, the event goes out twice. You won't get exactly-once out of the transport layer, so the consumers have to deal with duplicates.

## Idempotent consumers

At-least-once delivery only works if a redelivery does no harm, and each domain made sure of that in its own way. The relay checks a published flag before it enqueues and swallows the task queue's duplicate error. The payment path dedupes on an idempotency key per request. The form that generalizes, and the one I'd reach for again, is a dedupe record committed together with the state change:

```go
// Inside the consumer's own transaction
applied, err := s.repo.TryRecordEvent(ctx, ev.ID) // INSERT OR IGNORE semantics
if err != nil || !applied {
    return err // duplicate: ack and move on
}
// ... apply the state change in the same transaction
```

The dedupe record and the state change commit atomically, so the consumer ends up with a small outbox of its own, running in the opposite direction. Wherever a consumer did this, a duplicate delivery changed nothing.

![Animated diagram: a task queue redelivers event e-42 to a consumer; the first delivery commits the dedupe row and the state change in one transaction, the redelivery is recognized and ignored](/blog/inline-idempotent.svg)

## Multi-step flows

A purchase flow crossed several services: reserve inventory, authorize the payment, confirm the order, trigger fulfillment, send notifications. We chose not to use a saga framework. Each step was an event, an idempotent handler, and then the next event, and the outbox made sure no link in that chain dropped silently.

Two design rules kept this manageable.

Events carry facts and never commands. An event is `order.confirmed`, and it is never `send_email_please`. Each consumer decides what a fact means for it. The producer doesn't need to know who is listening, and you can add a consumer without touching the producer.

Every flow has one owner service, too. One service owns the order state machine and is the only writer of order-lifecycle events; the others just react. So when something goes wrong at 2 a.m., there's exactly one place to look to find out what state an order is in.

For payments, we put all the card, wallet and convenience-store methods behind a dedicated gateway service. External payment providers have their own retry behavior, callbacks and failure vocabulary, and if that had leaked into the order service, our core state machine would have ended up tied to a third party's quirks instead. The gateway translated provider callbacks into the same internal events everything else consumed.

## Running it

Some things mattered more in production than they ever had in the design document.

The outbox table grows, for one. A scheduled job deleted published rows after a retention window. Spanner copes with large tables, but an outbox that grows without bound slows the relay's `FetchUnpublished` scan. Index on `(PublishedAt, CreatedAt)` and keep the working set small.

Order isn't guaranteed, either. Task queues don't promise it. Where sequence mattered, in state machine transitions, consumers validated the transition and didn't trust arrival order. An `order.shipped` that turns up before `order.confirmed` just gets parked and retried, not applied.

For observability, the relay exports `oldest_unpublished_age` as a metric, and that one gauge catches almost every failure: a stuck relay, a backed-up task queue, a consumer that keeps erroring. Alert on the age and leave queue depth alone.

Context cancellation caught us once, too. A cache write fired in a goroutine inherited the request's context and was cancelled partway through, the moment the handler returned. We fixed it by running the work synchronously on the request path instead, and [the full postmortem](/blog/context-cancellation-postmortem/) has the details.

## Generate the plumbing, and start early

If I were starting again, I'd generate the outbox plumbing from day one. Early on we hand-wrote the relay and repository code in each service, and the drift between those implementations caused most of the friction. We later consolidated on a shared internal library and a DAO code generator, and after that, adopting the pattern cost almost nothing.

I'd also bring the pattern in before the first consistency incident, not after. The outbox costs one extra table and one small worker. Without it, the cost is reconciling order and payment records by hand with a SQL script, and your users' trust in checkout.

This post is the first in a short series about the same platform. The others are [One interface, four ways to pay](/blog/payment-gateway-abstraction/), [Service-to-service auth without a service mesh](/blog/cloud-run-sidecar-auth/), and [When a goroutine is the wrong tool](/blog/context-cancellation-postmortem/).

---
title: "One interface, four ways to pay"
description: "Card with 3DS, wallet, convenience store and direct debit behind a single internal service. How a payment gateway abstraction keeps a provider's quirks out of your order flow."
pubDate: "2026-06-28"
heroImage: "/blog/hero-payments.svg"
thumbnail: "/blog/thumb/payments.jpg"
---

This post is about how an e-commerce platform I worked on took payments four different ways while only one service knew anything about the payment provider. I'll go through the boundary we drew, why the four methods are different from each other, how we handled the provider's callbacks, and what I'd do the same way again.

The platform was Go microservices on Cloud Run, with purchases orchestrated across several downstream services. It supported credit card with 3DS, a wallet, convenience-store payment and direct debit.

Integrating the first payment method is easy. The trouble starts around the third. By then the provider's callback vocabulary, its retry timing and its error taxonomy have spread into your order service, and each new method adds to the mess. We avoided that with one decision made early: the provider's vocabulary stops at the payment domain. A dedicated gateway service did the translating, and the commerce services (orders, identity, community) never saw a provider payload.

## The boundary

The gateway service translates in two directions.

Going out, it takes the platform's own payment intents, such as `authorize`, `capture` and `refund` with their method-specific parameters, and turns them into calls to the provider's API.

Coming in, it takes the provider's callbacks (success, failure, pending, and all the provider-specific states in between) and turns them into the same internal events every other service already consumes.

Everything outside the payment domain speaks one language. The order service knows that a payment was authorized. It doesn't know what a 3DS challenge redirect is, what a convenience-store slip number looks like, or that direct debit settles on a different calendar than cards.

```go
// What the rest of the platform sees: one vocabulary, four methods.
type PaymentEvent struct {
    PaymentID string
    OrderID   string
    Method    Method // CARD | WALLET | CVS | DEBIT
    Status    Status // AUTHORIZED | CAPTURED | FAILED | EXPIRED | REFUNDED
    OccurredAt time.Time
}
```

## Four methods, four state machines

Four methods need this much separation because they behave differently in ways that matter to an order.

A card payment with 3DS is nearly synchronous, but there's a browser redirect in the middle of it. The user can walk away from the challenge, and then the payment is neither a success nor a failure until a timeout decides.

A wallet payment hands control to another app and comes back through a callback. That usually takes seconds, but the callback can arrive after the user has already left the page.

Convenience-store payment is the extreme case, because at first the "payment" is only a promise. The user gets a slip number and pays at a register hours or days later, or never. The order has to wait in a pending state that expires.

Direct debit settles on the bank's timeline and can fail after everything else has succeeded.

If we had modeled all of that inside the order service, the order state machine would have had to import four others. The gateway reduces each one to the shared vocabulary instead. Every payment eventually becomes `CAPTURED`, `FAILED` or `EXPIRED`, and the gateway is the only service that knows how long "eventually" is for each method.

## Callbacks

Callbacks arrive on the provider's terms: sometimes twice, occasionally out of order, and on the provider's schedule. That made them the hard part, and we followed three rules for them.

First, a callback is untrusted input. The gateway verifies it, parses it and maps it to an internal event straight away. The raw payload goes no further than the gateway, where it's stored for audit.

Second, every callback handler is idempotent, keyed on the provider's transaction ID. Duplicate notifications are routine, and a handler that can't take the same one twice will hurt you.

Third, internal events leave through the transactional outbox, like every other service on the platform. The change to the payment's state and the event that announces it commit together, using the [same pattern that protects the order flow](/blog/transactional-outbox-event-driven-microservices/). If the handler published the event directly, we'd have the dual-write bug again, this time in payment records, where silent drift is the last thing you want.

## Put the boundary in before you need it

Put the boundary in with the first method, even when it feels like ceremony. Our gateway was small when it only wrapped cards, and it stayed small as an idea when three more methods arrived, because each of them only touched the payment domain.

Expect people to argue with the boundary. Under delivery pressure, a second service will eventually want its own provider client, and every credential it copies is a place the abstraction no longer protects. The boundary only holds while code review enforces it, so write it down.

Design the internal vocabulary around your order flow and leave the provider's API out of it. If a provider field doesn't change what your platform does, it doesn't belong in the internal event.

Give pending a deadline. Convenience-store payments taught us that any state a human has to act on needs an expiry and a scheduled sweep.

Keep the raw payloads too. When a settlement question comes in weeks later, the stored provider payload is what answers it. The normalized event was never meant to.

You'll live with a payment provider integration for years. The gateway doesn't make the provider any simpler. It means only one service has to know how complicated the provider is.

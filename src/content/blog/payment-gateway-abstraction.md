---
title: "One interface, four ways to pay"
description: "Card with 3DS, wallet, convenience store and direct debit behind a single internal service. How a payment gateway abstraction keeps a provider's quirks out of your order flow."
searchDescription: "Cards with 3DS, wallets, convenience-store payments and direct debit sit behind one internal service, so a provider's quirks stay out of the order flow."
pubDate: "2026-06-28"
heroImage: "/blog/hero-payments.svg"
thumbnail: "/blog/thumb/payments.jpg"
tags: [api-design, architecture]
---

This is about an e-commerce platform I worked on that took payments four different ways, while only one service knew anything about the payment provider.

Integrating the first payment method is easy. The trouble starts around the third. By then the provider's callback vocabulary, its retry timing, its error taxonomy, all of it has spread into your order service. Each new method just adds to the mess. We avoided that with one decision made early: the provider's vocabulary stops at the payment domain. A dedicated gateway service did the translating. The commerce services, orders, identity, community, never saw a provider payload.

The platform was Go microservices on Cloud Run, with purchases orchestrated across several downstream services. Four payment methods, all behind that one gateway: credit card with 3DS, a wallet, convenience-store payment and direct debit.

## The boundary

Here's how the split works. The gateway translates in two directions.

Going out, it takes the platform's own payment intents, things like `authorize`, `capture` and `refund` with their method-specific parameters, and turns them into calls to the provider's API.

Coming in, it takes the provider's callbacks, success, failure, pending, and all the provider-specific states in between, and turns them into the same internal events every other service already consumes.

Now notice: everything outside the payment domain speaks one language. So what does the order service actually know? Just this: a payment was authorized. What it doesn't know is what a 3DS challenge redirect is, what a convenience-store slip number looks like, or that direct debit settles on a different calendar than cards.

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

Why do four methods need this much separation? Because they behave differently in ways that matter to an order.

Watch what happens with a card payment under 3DS. It's nearly synchronous, but there's a browser redirect in the middle of it. The user can walk away from the challenge, and now you're holding a payment that's neither a success nor a failure until a timeout decides.

A wallet payment is different again. It hands control to another app and comes back through a callback. That usually takes seconds, but you can just as easily get the callback after the user has already left the page.

Convenience-store payment is the extreme case. At first the "payment" is only a promise. The user gets a slip number and pays at a register hours or days later, or never. So the order sits in a pending state, one that has to expire on its own.

Direct debit is its own kind of late. It settles on the bank's timeline, and it can fail after everything else has already succeeded.

Try to model all of that inside the order service, and its state machine ends up importing four others. The gateway reduces each one to the shared vocabulary instead. Every payment eventually becomes `CAPTURED`, `FAILED` or `EXPIRED`. The gateway is the only service that knows how long "eventually" is for each method.

## What do you do about callbacks?

Now for the hard part. Callbacks arrive on the provider's terms, not yours: sometimes twice, occasionally out of order, on the provider's own schedule. We held to three rules for them.

First, treat a callback as untrusted input. The gateway verifies it, parses it and maps it to an internal event straight away. The raw payload goes no further than the gateway, where it's stored for audit.

Second, make every callback handler idempotent, keyed on the provider's transaction ID. Duplicate notifications are routine. A handler that can't take the same one twice will hurt you.

Third, let internal events leave through the transactional outbox, like every other service on the platform. The change to the payment's state and the event that announces it commit together, using the [same pattern that protects the order flow](/blog/transactional-outbox-event-driven-microservices/). Publish the event directly instead, and you get the dual-write bug again, this time in payment records, where silent drift is the last thing you want.

## Put the boundary in before you need it

Put the boundary in with the first method, even when it feels like ceremony. Our gateway was small when it only wrapped cards. It stayed small as an idea once three more methods arrived too, because each of them only touched the payment domain.

Expect people to argue with the boundary. Under delivery pressure, a second service will eventually want its own provider client, and every credential it copies is a place the abstraction no longer protects. So who keeps the boundary standing once that pressure shows up? Code review does. It only holds while review enforces it, so write the rule down.

Design the internal vocabulary around your order flow and leave the provider's API out of it. If a provider field doesn't change what your platform does, it doesn't belong in the internal event.

Give pending a deadline. Convenience-store payments taught us that: any state a human has to act on needs an expiry and a scheduled sweep.

Keep the raw payloads too. When a settlement question comes in weeks later, the stored provider payload is what answers it, not the normalized event.

You'll live with a payment provider integration for years. The gateway doesn't make the provider any simpler. It just means only one service has to know how complicated the provider is.

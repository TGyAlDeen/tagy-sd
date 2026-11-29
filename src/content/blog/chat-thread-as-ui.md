---
title: "Building a product where the UI is a chat thread"
description: "LIFF token verification, Flex Message carousels, rich menus, and chatbot flows as routing. Chat-platform engineering as a backend discipline."
pubDate: "2026-08-24"
heroImage: "/blog/hero-chat.svg"
thumbnail: "/blog/thumb/chat.jpg"
---

This post is about building the backend of a product whose whole user interface was a chat thread. I'll go through the three building blocks the chat platform gives you, how identity works across them, how message cards are composed on the server, and why most of the product logic ended up in the backend.

The product was a property search that lived entirely inside LINE. Users discovered listings, saved favorites and booked viewing tours without installing an app or opening a browser tab in the usual sense. The "UI" was a rich menu, a set of message templates, and mini-app panels that opened inside the conversation. I built its backend, and the work turned out to be backend engineering nearly all the way through, including the parts that look like frontend.

## Three building blocks

The product surface came down to three things the platform provides, and each one had consequences for the backend.

The rich menu is the persistent grid of tap targets pinned under the conversation, and it served as the navigation bar. Every entry deep-links into a chatbot flow or a mini-app view. Designing the navigation is configuration work, but the backend defines every destination.

Chatbot flows handled the quick interactions, with keyword-routed messages coming in and template responses going out. You can think of each flow as a route with a small state machine behind it.

LIFF mini-apps, the platform's embedded web views, carried anything shaped like a form: search filters, comparisons, booking calendars. To the backend these are ordinary web clients. Our service exposed close to sixty REST endpoints, and the mini-apps consumed them the way any single-page app would.

All three share one identity model on the backend, and that's where the real work starts.

## Identity

A mini-app arrives holding an ID token issued by the platform. It's tempting to read the user ID out of it and move on. We followed three rules instead.

Verify the token on the server, every time. We passed the client's token to the platform's verification endpoint and resolved the user from the verified profile. Validating the signature locally against the platform's published keys is the other legitimate way. In both cases the claims that come from the client-side SDK are a convenience, and the server doesn't treat them as authoritative.

Map the platform identity to your own user record, created on first contact. Our internal ID was the one that flowed through the rest of the system. That later let us reconcile users across the chatbot, the mini-apps and an external property-management system without the platform ID ending up in every table.

Treat webhook events with the same suspicion. We verified the signature on every inbound event and wrote the handlers to be safely re-runnable, because the platform can redeliver.

None of this is unusual OAuth. The difficulty is that a chat platform gives you three entry points (the webhook, the mini-app and the bot API), and you have to make all three arrive at the same identity path.

## Flex Messages

Recommendations and search results went out as Flex Message carousels, which are swipeable stacks of cards rendered natively in the thread. Building them felt a lot like server-side rendering.

The backend composes the view. A card is a JSON document with an image, a title, a price band and action buttons, assembled for each user. There is no client code to patch afterwards. Whatever you send stays in that thread as you sent it.

Every button is a deep link that carries intent. Card buttons opened a LIFF view at a specific listing, while bot-side navigation went through keyword-matched messages, so the backend always knew which card had produced a tap. Analytics has to be designed into the message. If it isn't there when the message is sent, you don't have it.

Templates need version discipline. Old messages don't re-render when your format changes, so a thread is a permanent history of every template version you have shipped. We kept template composition in one module and treated it like a public contract.

That permanence changes how you release. In a web app you fix the UI and everyone gets the fix. In a chat thread you can only change what you send from now on, so we rolled out message formats with the caution people usually keep for database migrations.

## The logic lived in the backend

The mini-apps stayed thin because the interesting questions were all server-side ones: who this user is, what a card should contain, what happens on a tap. In practice the backend team owned the user experience on this platform. Users experienced response latency as the app being slow, message composition as the visual design, and a webhook outage as an empty storefront.

If you're weighing a chat-first build, plan for the platform's constraints early: template size limits, messaging quotas and webhook delivery semantics. Centralize identity verification from the first day, and treat every message template as a versioned API response. The UI work doesn't go away when there's no traditional frontend. It moves into your service layer, where you can at least test it.

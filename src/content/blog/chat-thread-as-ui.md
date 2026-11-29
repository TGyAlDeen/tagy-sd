---
title: "Building a product where the UI is a chat thread"
description: "LIFF token verification, Flex Message carousels, rich menus, and chatbot flows as routing. Chat-platform engineering as a backend discipline."
searchDescription: "What the backend has to do when a product's whole interface is a LINE chat: verify LIFF tokens, build carousels and rich menus, and route each message."
pubDate: "2026-08-24"
heroImage: "/blog/hero-chat.svg"
thumbnail: "/blog/thumb/chat.jpg"
tags: [line, architecture]
---

Picture a product with no app to install and no browser tab to open, not in the usual sense anyway. Everything happens inside a chat thread.

That's exactly what this one was: a property search that lived entirely inside LINE. People discovered listings, saved favorites and booked viewing tours without ever leaving the conversation to do it. The "UI" was a rich menu, a set of message templates, and mini-app panels that opened inside the thread itself. I built the backend for it, and the work turned out to be backend engineering nearly all the way through, including the parts that look like frontend.

## Three building blocks

The product surface came down to three things the platform hands you, and each one had its own consequences for the backend.

Start with the rich menu: the persistent grid of tap targets pinned under the conversation. It served as the navigation bar. Every entry deep-links into a chatbot flow or a mini-app view, and designing that navigation is configuration work. But the backend is what defines every destination.

Then there are chatbot flows, which handled the quick interactions: keyword-routed messages coming in, template responses going out. Think of each flow as a route with a small state machine sitting behind it.

And then LIFF mini-apps, the platform's embedded web views. These carried anything shaped like a form: search filters, comparisons, booking calendars. To the backend they're ordinary web clients, nothing more. Our service exposed close to sixty REST endpoints, and the mini-apps consumed them the way any single-page app would.

All three share one identity model on the backend. That's where the real work starts.

## Identity

A mini-app arrives holding an ID token the platform issued. It's tempting to just read the user ID out of it and move on. We didn't. Three rules instead.

Verify the token on the server, every time. We passed the client's token to the platform's verification endpoint and resolved the user from the verified profile that came back. Validating the signature locally against the platform's published keys works too, that's the other legitimate way. Either way, the claims coming off the client-side SDK are a convenience, nothing more. The server never treats them as authoritative.

Map the platform identity to your own user record, created the first time you see someone. Our internal ID is what flowed through the rest of the system from there. That's what let us reconcile users across the chatbot, the mini-apps and an external property-management system later, without the platform ID ending up smeared across every table.

And treat webhook events with the same suspicion as everything else. We verified the signature on every inbound event and wrote the handlers so they could safely run again, because the platform can redeliver.

None of this is unusual OAuth. What makes it hard is that a chat platform hands you three entry points, the webhook, the mini-app and the bot API, and you have to make all three land on the same identity path.

## Flex Messages

Recommendations and search results went out as Flex Message carousels: swipeable stacks of cards, rendered natively right in the thread. Building them felt a lot like server-side rendering, and once you notice that, a lot of the rest follows.

The backend composes the view. A card is a JSON document, an image, a title, a price band, action buttons, assembled fresh for each user. There's no client code to patch afterwards. Whatever you send stays in that thread exactly as you sent it.

Every button is a deep link carrying intent. Card buttons opened a LIFF view at a specific listing; bot-side navigation went through keyword-matched messages. So the backend always knew which card had produced a tap. But only if you planned for it: analytics has to be designed into the message itself. If it isn't there at send time, you don't get a second chance to add it.

Templates need version discipline too. Old messages don't re-render when you change your format, so the thread becomes a permanent history of every template version you've ever shipped. We kept template composition in one module and treated it like a public contract.

That permanence changes how you release. Fix a web app's UI and everyone gets the fix at once. In a chat thread, you can only change what you send from now on. So we rolled out message formats with the caution people usually reserve for database migrations.

## The logic lived in the backend

Why did the mini-apps stay so thin? Because the interesting questions were all server-side ones: who this user is, what a card should contain, what happens next after a tap. In practice, the backend team owned the user experience on this platform. Users felt response latency as the app being slow. They felt message composition as the visual design. And they felt a webhook outage as an empty storefront.

So if you're weighing a chat-first build, plan for the platform's constraints early: template size limits, messaging quotas and webhook delivery semantics. Centralize identity verification from day one, and treat every message template as a versioned API response. The UI work doesn't vanish just because there's no traditional frontend. It moves into your service layer, where at least you can test it.

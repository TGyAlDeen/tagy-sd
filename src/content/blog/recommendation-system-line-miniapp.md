---
title: "Serving ML recommendations inside a LINE mini-app"
description: "The architecture behind a property-search platform delivered entirely through LINE: a Go backend, LIFF mini-apps, an XGBoost inference service, and the batch pipelines that keep recommendations fresh."
searchDescription: "How a property-search service runs entirely inside LINE: a Go backend, LIFF mini-apps, a machine-learning service, and the batch jobs that feed it."
pubDate: "2026-08-22"
heroImage: "/blog/hero-reco.svg"
thumbnail: "/blog/thumb/reco.jpg"
tags: [ml, line, batch]
---

I built and ran the backend for a property-search platform that served personalized recommendations entirely inside LINE.

Open the chat and a recommendation doesn't look like an API response: it's a card you can swipe through, sitting in the same thread you'd use to message a friend.

The platform was a real-estate discovery product delivered entirely through LINE, with no native app and no standalone website for end users. Search, favorites, tour booking and recommendations all lived in chat and in LIFF mini-apps.

Most of the engineering here went into the path from a score to a message, and much less into the model. A score was computed long before anyone asked for it, and it had to turn up dependably as a card in someone's chat thread, cheaply and within the chat platform's limits.

## The services

How many services did this take? Four, each with one job:

| Component | Stack | Role |
|---|---|---|
| Main backend | Go / Echo | ~60 REST endpoints for the LIFF apps; owns users, listings, reservations |
| Inference service | Python / FastAPI / XGBoost | Scores a user's attributes into a stored preference profile |
| Admin panel | PHP / Laravel | Internal ops: listings, reservations, staff |
| Batch jobs | Go on ECS (scheduled tasks) | Recommendation precompute, notification campaigns, master-data import |

The data lived in Aurora MySQL. Infrastructure-wise, that was ECS Fargate behind an ALB, with WAF and CloudFront in front, all of it managed with Terraform. An external property-management system fed in the listing data and kept reservations in sync, over authenticated REST.

Splitting Go and Python wasn't an accident. The data-science side needed the Python ecosystem: the model was XGBoost, trained on user demographics, geography and interaction history. The product side wanted Go's concurrency and a simple deployment story for the API tier. So we drew the line there: the inference service scores, the backend decides. Both teams could move fast on their own side of it.

## Why gradient boosting instead of embeddings?

Here's why gradient boosting won. The catalog was new-build properties: a few thousand active listings, each carrying plenty of structured attributes, location, price band, layout, developer, completion date. Users came with structured attributes of their own too: family composition, workplace area, budget signals. Put those two sides together and what you get is a tabular matching problem. On data shaped like that, gradient-boosted trees over engineered features beat fancier approaches, and they stay explainable and cheap to retrain while doing it.

The feature vector for a user-property pair combined four kinds of input. The user's attributes: demographics, declared preferences, home-area geography. The property's: price, size, distance to the station, completion timing. Interaction features, which carried most of the signal: budget fit, how well the commute geography matched, layout against household size. And behavioral signals: favorites, viewed listings, tour history.

Most users were cold-start users, since people don't shop for homes every week. For them, the model fell back to attribute matching alone, which a tree model handles without trouble.

## Why compute ahead of the request?

Because of one decision that shaped everything else here: recommendations get computed before the request arrives, never during it.

Here's the pipeline. The model ran once per user, at profile registration, scoring their attributes into a preference profile stored right there with them. Scheduled ECS jobs did the rest. They walked the users, built a candidate set for each one (geography and budget filters cut thousands of listings down), matched those candidates against the stored profile, and wrote the ranked results to a recommendation log in MySQL. From there, the API tier and the chat bot just read that log, indexed, and only fell back to recomputing from the stored profile on a miss. The inference service never touched the read path at all.

![Animated diagram: two decoupled lanes: a slow 3 a.m. batch lane scoring candidates and writing ranked results to cache, and a fast lunchtime request lane reading the cache and rendering a card carousel](/blog/inline-precompute.svg)

Scoring in real time sounds like the fancier design. Precompute won instead, for three reasons.

Freshness didn't need more than that. Property inventory changes daily. Recommendation passes ran weekly and twice weekly, on top of a nightly master-data and scoring refresh, and that was fresh enough.

Failures stayed contained. If the inference service went down, you'd see profile updates degrade, but recommendations kept serving from stored results, and users never saw an error. Put scoring on the request path instead, and an ML outage becomes a product outage.

Push notifications needed a batch anyway. The campaign pipeline ("new properties match your profile") walks users, checks scores and sends messages. That's a batch job by nature. Share the serving path's output with it, and you get one source of recommendations instead of two that could drift apart.

## Delivering inside LINE

A chat platform is not a browser. Treat it like one and the product comes out clumsy. So what actually mattered here? Four pieces.

LIFF mini-apps handled anything shaped like a form or a list: search, filters, favorites and booking. To the backend, they're just web clients calling REST endpoints with a platform ID token. You verify the token, map the platform user to your own user, and carry on as normal.

Flex Message carousels delivered the recommendations in chat. A recommendation push arrives as a swipeable card carousel, rendered right there in the conversation, and each card deep-links into the LIFF detail view. How well those cards render decides your click-through rate.

A rich menu and chatbot flows handled navigation, so users could reach every feature without typing anything.

Push campaigns were rate-limited, and for good reason. Messaging APIs meter you, and users leave fast when they're spammed. So campaign batches were throttled, deduplicated against recent sends, and capped per user per period. On a chat platform, sending too much is the fastest way to lose the channel for good: the user blocks you, and every future recommendation goes with it.

One operational lesson came out of the API tier. Go's concurrency makes it tempting to fan out: a score check in one goroutine, a favorite lookup in another. Most of our production issues in that layer turned out to be nil-safety and lock-contention bugs, born from parallelism we didn't actually need. Plain sequential handlers with Redis in front turned out faster and easier to debug, both at once.

## Three boundaries

The quality of this system came down to three boundaries, not any single clever piece.

Inference was a service with its own API contract. That meant the model could be retrained, swapped or A/B tested without the product tier ever knowing.

Serving was decoupled from scoring, too. Because of the batch precompute, user-facing latency and ML availability were two separate problems, not one.

And the channel was treated as a constraint from the start. Recommendations were designed for how people actually received them, a card carousel in a chat thread, not added onto a generic API afterward.

This post is the first in a short series about the same platform. The others are [Building a product where the UI is a chat thread](/blog/chat-thread-as-ui/), [The push pipeline that didn't get blocked](/blog/push-notification-pipeline/), and [The lock contention that wasn't in the query plan](/blog/innodb-lock-contention/).

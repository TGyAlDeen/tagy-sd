---
title: "Serving ML recommendations inside a LINE mini-app"
description: "The architecture behind a property-search platform delivered entirely through LINE: a Go backend, LIFF mini-apps, an XGBoost inference service, and the batch pipelines that keep recommendations fresh."
pubDate: "2026-08-22"
heroImage: "/blog/hero-reco.svg"
thumbnail: "/blog/thumb/reco.jpg"
---

This post describes how a property-search platform served personalized recommendations inside LINE. I built and ran its backend. I'll cover the services involved, why the model was gradient-boosted trees, why recommendations were computed ahead of time, and how they reached people inside a chat thread.

The platform was a real-estate discovery product delivered entirely through LINE, with no native app and no standalone website for end users. Search, favorites, tour booking and recommendations all lived in chat and in LIFF mini-apps.

Most of the engineering here went into the path from a score to a message, and much less into the model. A score was computed long before anyone asked for it, and it had to turn up dependably as a card in someone's chat thread, cheaply and within the chat platform's limits.

## The services

There were four, each with one job:

| Component | Stack | Role |
|---|---|---|
| Main backend | Go / Echo | ~60 REST endpoints for the LIFF apps; owns users, listings, reservations |
| Inference service | Python / FastAPI / XGBoost | Scores a user's attributes into a stored preference profile |
| Admin panel | PHP / Laravel | Internal ops: listings, reservations, staff |
| Batch jobs | Go on ECS (scheduled tasks) | Recommendation precompute, notification campaigns, master-data import |

The data lived in Aurora MySQL. The infrastructure was ECS Fargate behind an ALB, with WAF and CloudFront, all managed with Terraform. An external property-management system supplied listing data and reservation sync over authenticated REST.

We split Go and Python on purpose. The data-science side needed the Python ecosystem, since the model was XGBoost trained on user demographics, geography and interaction history. The product side wanted Go's concurrency and simple deployment for the API tier. We drew the line at "the inference service scores, the backend decides", and both teams could move quickly on their own side of it.

## Why gradient boosting, not embeddings

The catalog was new-build properties: a few thousand active listings, each with plenty of structured attributes such as location, price band, layout, developer and completion date. Users came with structured attributes of their own, like family composition, workplace area and budget signals. That makes it a tabular matching problem, and on data like this gradient-boosted trees over engineered features do better than fancier approaches, while staying explainable and cheap to retrain.

The feature vector for a user and a property combined four kinds of input: the user's attributes (demographics, declared preferences, home-area geography), the property's (price, size, distance to the station, completion timing), interaction features that carried most of the signal (budget fit, how well the commute geography matched, layout against household size), and behavioral signals such as favorites, viewed listings and tour history.

Most users were cold-start users, because people don't shop for homes every week. For them the model fell back to attribute matching alone, which a tree model handles comfortably.

## Computing ahead of the request

The decision that shaped everything else was to compute recommendations before the request and never during it.

The model ran once per user, at profile registration. It scored the user's attributes into a preference profile that was stored with the user. Scheduled ECS jobs then did the assembly. They walked the users, built a candidate set for each (geography and budget filters cut thousands of listings down), matched the candidates against the stored profile, and wrote the ranked results to a recommendation log in MySQL. The API tier and the chat bot served recommendations as an indexed read over that log, and recomputed from the stored profile only on a miss. The inference service was never on the read path.

![Animated diagram: two decoupled lanes: a slow 3 a.m. batch lane scoring candidates and writing ranked results to cache, and a fast lunchtime request lane reading the cache and rendering a card carousel](/blog/inline-precompute.svg)

Scoring in real time sounds like the more sophisticated design. Precompute was the better fit here, for three reasons.

Freshness didn't need more. Property inventory changes daily, and weekly and twice-weekly recommendation passes over a nightly master-data and scoring refresh were fresh enough.

Failures stayed contained. If the inference service went down, profile updates degraded, but recommendations kept being served from stored results and users never saw an error. With scoring on the request path, an ML outage would have been a product outage.

Push notifications needed a batch anyway. The campaign pipeline ("new properties match your profile") walks users, checks scores and sends messages, which is a batch job by nature. Having the serving path share its output gave us one source of recommendations where there could have been two that drifted apart.

## Delivering inside LINE

A chat platform is not a browser, and products that treat it like one come out clumsy. Four pieces mattered.

LIFF mini-apps handled anything shaped like a form or a list: search, filters, favorites and booking. To the backend they're web clients calling REST endpoints with a platform ID token. You verify the token, map the platform user to your own user, and carry on as normal.

Flex Message carousels delivered the recommendations in chat. A recommendation push arrives as a swipeable card carousel rendered natively in the conversation, and each card deep-links into the LIFF detail view. Click-through depends heavily on how those cards render.

A rich menu and chatbot flows provided the navigation, so users could reach every feature without typing.

Push campaigns were rate-limited. Messaging APIs meter you, and users leave quickly when they're spammed. Campaign batches were throttled, deduplicated against recent sends and capped per user per period. On a chat platform, sending too much is the fastest way to lose the channel altogether, because the user blocks you and every future recommendation goes with that.

One operational lesson came from the API tier. Go's concurrency makes it tempting to fan out, with a score check in one goroutine and a favorite lookup in another. Most of our production issues in that layer were nil-safety and lock-contention bugs that came from parallelism we didn't need. Plain sequential handlers with Redis in front turned out both faster and easier to debug.

## Three boundaries

The quality of this system came from three boundaries.

Inference was a service with an API contract, so the model could be retrained, swapped or A/B tested without the product tier knowing.

Serving was decoupled from scoring. Because of the batch precompute, user-facing latency and ML availability were separate problems.

The channel was treated as a constraint from the start. Recommendations were designed for the way people received them, as a card carousel in a chat thread, and not added onto a generic API afterwards.

This post is the first in a short series about the same platform. The others are [Building a product where the UI is a chat thread](/blog/chat-thread-as-ui/), [The push pipeline that didn't get blocked](/blog/push-notification-pipeline/), and [The lock contention that wasn't in the query plan](/blog/innodb-lock-contention/).

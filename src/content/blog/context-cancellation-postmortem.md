---
title: "When a goroutine is the wrong tool"
description: "A production postmortem on Go context cancellation: a fire-and-forget cache write inherited the request's context and died with it. The diagnosis, the reverted first fix, and the boring final one."
pubDate: "2026-07-19"
heroImage: "/blog/hero-context.svg"
thumbnail: "/blog/thumb/context.jpg"
---

This post is a postmortem of a Go bug in which a cache never seemed to warm up. I'll go through the symptom, the mechanism behind it, the two wrong ways to detach work from a request, the fix (including a first attempt that we reverted), and the review rules we took from it.

The bug was in a gateway service that fronted an outbound API with a caching layer. It was Go on Cloud Run, part of a larger microservices platform. The read path fetched a list from the upstream API and then saved it to the cache. Someone had an idea that sounded reasonable: the caller shouldn't have to wait for the cache write, so start it in a goroutine and return straight away.

## The symptom

What we saw was intermittent and low-grade. Cache hit rates were far lower than the traffic pattern justified, and entries that should have been written weren't there on the next request. The logs showed context-cancellation errors with timestamps after their requests had already completed successfully. Callers saw no failures at all. Every response was correct, and the system kept doing extra upstream work.

## The mechanism

Here is the bug, reduced:

```go
func (o *Operation) GetListWithCache(ctx context.Context, key string) (*List, error) {
    list, err := o.upstream.GetList(ctx, key)
    if err != nil {
        return nil, err
    }
    go func() {
        // BUG: ctx belongs to the request and dies when the handler returns
        _ = o.cache.Set(ctx, key, list)
    }()
    return list, nil // handler returns → ctx cancelled → the write above is racing a deadline it usually loses
}
```

In Go's HTTP stack, the request context is cancelled as soon as the handler returns. The goroutine had inherited that context. So the moment the response went out, which was the whole reason for not waiting, the cache write was cancelled underneath it. Whether the write survived depended on a race between a network round trip and the function's return statement, and the return statement usually won.

The code was hard to suspect because it looks disciplined about context. It passes `ctx` along the way all the surrounding code does. The convention that is right on the request path, propagating the caller's context, is wrong for work that is meant to detach from the request.

## Two wrong ways to detach

This bug has a twin, and fixing one tends to create the other.

If the goroutine inherits the request context, as ours did, the detached work dies with the request.

If you swap in `context.Background()`, the work outlives the request. Nothing bounds it and nothing owns it, and it carries on performing side effects for callers that have long since timed out, retried or given up.

The underlying problem is the same in both: nobody can say what owns the work or when it ends.

## The fix, after a false start

The first attempt kept the asynchronous design. It wrapped the cache write in a managed async-handler group, still started from the request path. It was reverted almost immediately, because it was the same kind of bug with more machinery around it.

The commit log for the final fix says that the context gets cancelled once the API call is finished, and that a goroutine isn't suitable for a case like this. So the goroutine went:

```go
func (o *Operation) GetListWithCache(ctx context.Context, key string) (*List, error) {
    list, err := o.upstream.GetList(ctx, key)
    if err != nil {
        return nil, err
    }
    _ = o.cache.Set(ctx, key, list) // synchronous; a cache-write's worth of latency
    return list, nil
}
```

The latency the goroutine had "saved" was one cache write. That's milliseconds, on an endpoint that had just paid for a full upstream round trip. The asynchronous version saved almost nothing and cost us the whole cache.

## The review rules

We turned the postmortem into lines on the review checklist.

1. A goroutine needs a stated owner and a stated end. If you can't say what stops it and who waits for it, it's a leak.
2. Detaching work from a request is a decision about context, and it should be made explicitly. Inherit `ctx` and the work dies with the request. Use `context.Background()` and it outlives its owner. If neither is right, the work doesn't belong in a goroutine. It belongs on the request path, or in a real queue with its own lifecycle and timeout.
3. Concurrency has to earn its place. The question to ask in review is what the concurrency buys. Here it bought milliseconds, and the sequential version was correct by construction.
4. Test cancellation as well as results. A test that completes a request and then asserts that the side effect happened, or one that cancels mid-call and asserts that it didn't, would have caught this. Tests that only check return values never will.

This bug wasn't a subtle race deep inside clever machinery. It was ordinary code that had been made concurrent without a reason and was holding a context nobody had thought about. The context package already encodes the discipline, and the mistake was opting out of it casually.

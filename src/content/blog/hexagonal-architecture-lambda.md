---
title: "Hexagonal architecture inside Lambda, with code"
description: "How fifty-plus TypeScript Lambda functions stayed testable and consistent: ten-line handlers, ports and adapters, and one use case serving API, queue, and batch entrypoints."
searchDescription: "How more than fifty TypeScript Lambda functions stayed easy to test: short handlers, ports and adapters, and one use case shared by API, queue and batch."
pubDate: "2026-08-05"
heroImage: "/blog/hero-hexagonal.svg"
thumbnail: "/blog/thumb/hexagonal.jpg"
tags: [architecture, aws, serverless]
---

Fifty-plus TypeScript Lambda functions, one platform, and a team that rotated in and out of the codebase. This post is about the internal structure that kept all fifty of them testable and consistent, instead of fifty slightly different ways of solving the same problem.

Here's what that structure looked like in practice, in an ordinary way. A validation rule changed. Someone edited one use case. Three execution paths, the synchronous API check, the bulk SQS pass, and the re-validation before registration, picked up the change with no further work. That's the whole point of the layout: with fifty functions, the code that changes has to live in one place, and the entrypoints have to be too thin to hide anything.

## The layout

Open any function in this codebase and you'll find the same directories:

```
src/
  core/domains/<domain>/
    domain/       # entities, value objects, domain errors
    application/  # use cases, one class per operation
    ports/        # interfaces the domain defines
  adapters/
    primary/      # entrypoints: http handlers, schemas, presenters
    secondary/    # implementations: persistence (Prisma), storage, queues
  containers/     # use-case factories: wiring, one place
```

The rule that holds all of it together is about handlers, and it's a strict one: a handler is ten lines. It parses the event, invokes the use case, and maps the result to the transport. The moment a handler grows an `if`, you know business logic is leaking into the transport layer.

```ts
// adapters/primary/http/handlers/validate-record.ts
export const handler = async (event: APIGatewayProxyEvent) => {
  const input = parseValidateRequest(event);        // throws typed 400s
  const result = await getValidateRecordUsecase().run(input); // from containers/
  return toApiResponse(result);                     // status + body mapping
};
```

## Ports

Notice what the use case above doesn't know. Nothing about Lambda, nothing about Prisma, nothing about SQS. It depends on ports instead, interfaces that the domain itself defines:

```ts
// core/domains/records/application/validate-record.usecase.ts
export class ValidateRecordUseCase {
  constructor(
    private readonly masters: MasterDataPort,   // existence checks
    private readonly records: RecordRepository, // persistence
  ) {}

  async run(input: ValidateInput): Promise<ValidationResult> {
    const branch = await this.masters.findBranch(input.branchCode);
    if (!branch) return ValidationResult.reject("UNKNOWN_BRANCH");
    // ... the actual rules, in one place
  }
}
```

Secondary adapters implement those ports: a Prisma-backed repository in production, an in-memory fake in tests. Primary adapters, the handlers, schemas and presenters, own the transport edge instead. Here's what that bought us, in two ways.

Tests run in milliseconds. A unit test exercises a use case against a fake, with no Lambda emulator, no Docker database, and no AWS in the loop at all. The suite stayed in the hundreds of milliseconds as the platform grew, and that's the difference between people running tests before every commit and people running them only before a release.

Entrypoints are also cheap to add. That same `ValidateRecordUseCase` sits behind an API Gateway handler for a single record, synchronous, an SQS handler for bulk work, asynchronous, and the registration step, which re-validates before final submission. One implementation, three transports. Which is exactly why the rule change at the start of this post took one edit.

## What did fifty functions get out of all that consistency?

A structure like this costs you a little on the first function. Then the benefit grows with every function that comes after it.

Navigation is the same everywhere you look. Any engineer can open any function and know where the logic sits, where the I/O happens, and what to mock. People rotated on and off this codebase, so that mattered more than it might sound like it should.

Review gets sharper too. "Why is there a Prisma import in a handler?" is a one-line comment, and that one line catches a whole category of erosion.

And the domain stays clean, because use cases can't reach for the framework. A shortcut like reading one field straight off the raw event simply has nowhere to go.

## Costs and limits

None of this was free, and it's worth being plain about where it cost us.

The boilerplate is real. Every operation carries a handler, a use case, ports and adapters behind it. For a two-line lookup, that can feel like a lot of ceremony. We paid it anyway: exempting the simple cases is exactly how a convention dies.

Cold starts care about imports, not about layers. The layering itself cost nothing at runtime, but adapters that eagerly constructed heavy clients did. So instantiate clients once, outside the handler, and keep the import graph lean.

And local end-to-end testing still needs a real environment. Hexagonal structure rescued unit testing, but it won't simulate IAM, SQS redrive, or API Gateway's quirks for you. That's why we kept ten Terraform-managed environments around: integration testing needed somewhere real to run.

If you're starting a serverless codebase you expect to grow past a dozen functions, decide the internal structure before the fifth function. And make the ten-line handler rule non-negotiable.

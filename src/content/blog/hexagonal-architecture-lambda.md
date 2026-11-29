---
title: "Hexagonal architecture inside Lambda, with code"
description: "How fifty-plus TypeScript Lambda functions stayed testable and consistent: ten-line handlers, ports and adapters, and one use case serving API, queue, and batch entrypoints."
pubDate: "2026-08-05"
heroImage: "/blog/hero-hexagonal.svg"
thumbnail: "/blog/thumb/hexagonal.jpg"
---

This post shows the internal structure we used for more than fifty TypeScript Lambda functions on one platform. I'll go through the directory layout, the rule that keeps handlers small, how ports let one use case serve several entrypoints, what the consistency gave us, and what it cost.

The structure showed its value in an ordinary way. A validation rule changed, one use case was edited, and three execution paths picked up the change with no further work: the synchronous API check, the bulk SQS pass and the re-validation before registration. With fifty functions, the code that changes has to live in one place, and the entrypoints have to be too thin to hide anything.

## The layout

Every function in the codebase uses the same directories:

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

The rule that holds it together is about handlers: a handler is ten lines. It parses the event, invokes the use case and maps the result to the transport. If a handler grows an `if`, business logic is leaking into the transport layer.

```ts
// adapters/primary/http/handlers/validate-record.ts
export const handler = async (event: APIGatewayProxyEvent) => {
  const input = parseValidateRequest(event);        // throws typed 400s
  const result = await getValidateRecordUsecase().run(input); // from containers/
  return toApiResponse(result);                     // status + body mapping
};
```

## Ports

The use case knows nothing about Lambda, Prisma or SQS. It depends on ports, which are interfaces that the domain defines:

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

Secondary adapters implement the ports, with a Prisma-backed repository in production and an in-memory fake in tests. Primary adapters, meaning handlers, schemas and presenters, own the transport edge. This arrangement helped in two ways.

Tests run in milliseconds. Unit tests exercise use cases against fakes, with no Lambda emulator, no Docker database and no AWS involved. The suite stayed in the hundreds of milliseconds as the platform grew, which decides whether people run the tests before every commit or only before a release.

Entrypoints are cheap to add. The same `ValidateRecordUseCase` sits behind an API Gateway handler (single record, synchronous), an SQS handler (bulk, asynchronous) and the registration step (re-validation before final submission). The rules have one implementation behind three transports, which is why the rule change I described at the start took one edit.

## What consistency across fifty functions gave us

A structure like this costs a little on the first function, and the benefit grows with every function after it.

Navigation is the same everywhere. Any engineer can open any function and know where the logic is, where the I/O is and what to mock. Team members rotated on this codebase, so that mattered a great deal.

Review gets sharper. "Why is there a Prisma import in a handler?" is a one-line comment, and it catches a whole category of erosion.

The domain stays clean. Use cases can't reach for the framework, so a shortcut such as reading one thing straight from the raw event has nowhere to go.

## Costs and limits

The boilerplate is real. Every operation carries a handler, a use case, ports and adapters. For a two-line lookup that feels like too much ceremony. We paid it anyway, because exempting the simple cases is how a convention dies.

Cold starts depend on imports and not on layers. The layering cost nothing at runtime, but adapters that eagerly constructed heavy clients did. Instantiate clients once, outside the handler, and keep the import graph lean.

Local end-to-end testing still needs a real environment. Hexagonal structure rescued unit testing, but it doesn't simulate IAM, SQS redrive or API Gateway's quirks. We kept ten Terraform-managed environments so that integration testing had somewhere real to run.

If you're starting a serverless codebase that you expect to grow past a dozen functions, decide the internal structure before the fifth function, and make the ten-line handler rule non-negotiable.

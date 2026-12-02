# Litly System Architecture & Distributed Design

## 1. System Vision & Domain Capabilities
**Litly** is a high-throughput, low-latency, cloud-native URL shortening and telemetry analytics platform built on AWS Serverless primitives. It is architected around Domain-Driven Design (DDD) bounded contexts, event-driven choreography, and single-table DynamoDB persistence.

```
                         ┌─────────────────────────────────────────┐
                         │           Client Applications           │
                         │          Web / Mobile / CLI / API       │
                         └────────────────────┬────────────────────┘
                                              │
                                              ▼
                         ┌─────────────────────────────────────────┐
                         │         Amazon CloudFront (CDN)         │
                         │        Edge Caching & Shield DDoS       │
                         └────────────────────┬────────────────────┘
                                              │
                                              ▼
                         ┌─────────────────────────────────────────┐
                         │        Amazon API Gateway (REST)        │
                         │    Cognito Authorizer & Request Routing │
                         └────────────────────┬────────────────────┘
                                              │
             ┌────────────────────────────────┼────────────────────────────────┐
             │                                │                                │
             ▼                                ▼                                ▼
  ┌──────────────────────┐        ┌──────────────────────┐        ┌──────────────────────┐
  │     User Service     │        │     URL Service      │        │  Analytics Service   │
  │                      │        │                      │        │                      │
  │ • Cognito Sync       │        │ • Create Short URL   │        │ • Aggregated Metrics │
  │ • Get/Update Profile │        │ • Resolve & Redirect │        │ • Device / Geo Stats │
  │ • Tier Quotas        │        │ • List & Delete URLs │        │                      │
  └──────────┬───────────┘        └──────────┬───────────┘        └──────────┬───────────┘
             │                               │                               │
             │                               │                               │
             ▼                               ▼                               ▼
       User Events                      URL Events                     Telemetry Read
             │                               │                               │
             └───────────────────────┬───────┴───────────────────────────────┘
                                     │
                                     ▼
                      ┌──────────────────────────────┐
                      │    Amazon SNS Fan-Out Topic  │
                      │     (`LitlyEventsTopic`)     │
                      └──────────────┬───────────────┘
                                     │
                 ┌───────────────────┴───────────────────┐
                 │ Filter: [URL_CLICKED]                 │ Filter: [USER_REGISTERED,
                 ▼                                       ▼          URL_CREATED, URL_DELETED]
     ┌────────────────────────┐              ┌────────────────────────┐
     │    Analytics Queue     │              │   Notification Queue   │
     │    (Amazon SQS)        │              │   (Amazon SQS)         │
     └───────────┬────────────┘              └───────────┬────────────┘
                 │                                       │
                 ▼                                       ▼
     ┌────────────────────────┐              ┌────────────────────────┐
     │ Click Consumer Worker  │              │  Notification Worker   │
     │   Atomic ADD updates   │              │  Idempotent Dispatch   │
     └───────────┬────────────┘              └───────────┬────────────┘
                 │                                       │
                 │                                       ▼
                 │                            Email / Webhooks (SES/Mock)
                 │                                       │
                 └───────────────────┬───────────────────┘
                                     │
                                     ▼
                      ┌──────────────────────────────┐
                      │    Amazon DynamoDB Table     │
                      │     (`litly-stack-urls`)     │
                      │   Single-Table Consolidation │
                      └──────────────────────────────┘
```

---

## 2. Microservice Boundaries (Bounded Contexts)

In adherence to microservices theory, a service is bounded by its **business capability**, not the number of Lambda functions:

| Service | Bounded Context | Compute Functions | Primary Data Entity |
| :--- | :--- | :--- | :--- |
| **URL Service** | Short URL lifecycle, Base62 tokenization, fast HTTP redirects, ownership verification | `CreateUrlFunction`<br>`GetUrlFunction`<br>`DeleteUrlFunction`<br>`ListUrlsFunction`<br>`ListUserUrlsFunction` | URLs (`PK = shortCode`) |
| **Analytics Service** | High-throughput click telemetry aggregation, counter incrementation, breakdown reads | `ClickConsumerFunction`<br>`GetAnalyticsFunction` | Atomic counters on URL entity (`totalClicks`, `dev_*`, `geo_*`) |
| **User & Identity Service** | Authentication propagation, account synchronization, preference management, tier quotas | `SyncUserFunction`<br>`GetProfileFunction`<br>`UpdateProfileFunction` | Profiles (`PK = USER#<userId>`) |
| **Notification Service** | Customer communication, transactional notifications, third-party provider dispatch, idempotency | `NotificationConsumerFunction` | Idempotency markers (`PK = IDEMP#<eventId>`) |

---

## 3. Key Architectural Decision Records (ADRs)

1. [ADR-001: Bounded Contexts & Service Boundaries](file:///home/hp/Documents/project/litly/litly/docs/decisions/ADR-001-microservice-boundaries.md)
   - Evaluates monolithic Lambdas vs fine-grained functions; selects domain-grouped handlers sharing package boundaries.
2. [ADR-002: Asynchronous Fan-Out via SNS and SQS](file:///home/hp/Documents/project/litly/litly/docs/decisions/ADR-002-sns-sqs-fanout.md)
   - Evaluates synchronous HTTP, EventBridge, and Kinesis. Selects SNS topic with SQS subscription filter policies for sub-30ms publication and isolated shock absorbers.
3. [ADR-003: Single-Table DynamoDB Schema & GSI](file:///home/hp/Documents/project/litly/litly/docs/decisions/ADR-003-dynamodb-gsi-user-ownership.md)
   - Analyzes multi-table vs single-table tradeoffs; chooses consolidated table using top-level and prefixed keys with `UserUrlsIndex` GSI to minimize AWS minimum billing while maintaining logical partition isolation.
4. [ADR-004: Idempotent Notification Worker & Provider Decoupling](file:///home/hp/Documents/project/litly/litly/docs/decisions/ADR-004-notification-idempotency-and-providers.md)
   - Resolves at-least-once SQS duplicate delivery via atomic DynamoDB conditional markers (`IDEMP#<id>`) with 24-hour TTL and provider abstraction layer.

---

## 4. Resilience & Failure Modes

### 4.1 Telemetry Decoupling During Redirects
- Redirect latency is critical ($<15$ ms SLA).
- When a user requests `GET /{shortCode}`, `GetUrlFunction` asynchronously publishes `URL_CLICKED` to SNS.
- If the SNS topic fails or throttles, the redirect **does not fail**. The error is caught, logged with warning telemetry, and HTTP `302 Found` is returned immediately.

### 4.2 Poison Pill Quarantining
- SQS queues (`AnalyticsQueue`, `NotificationQueue`) are configured with redrive policies:
  - `maxReceiveCount: 3`
  - Dead Letter Queues (`AnalyticsDeadLetterQueue`, `NotificationDeadLetterQueue`) with 14-day message retention.
- If unparseable or poisoned messages enter the pipeline, they are quarantined after 3 attempts, allowing the worker batch to make continuous progress.

### 4.3 Batch Partial Failures (`ReportBatchItemFailures`)
- SQS event source mappings configure `FunctionResponseTypes: [ReportBatchItemFailures]`.
- If 1 out of 10 messages fails (e.g. downstream provider timeout), only that specific `messageId` is returned in `batchItemFailures`. SQS re-queues only that item, preventing duplicate executions for the 9 successful items.

### 4.4 Distributed Idempotency
- Notifications use atomic `PutCommand` with `attribute_not_exists(shortCode)` on `IDEMP#<eventId>`.
- Duplicate SQS deliveries fail the condition and are safely acknowledged without spamming customer mailboxes.
- Items expire automatically via native DynamoDB TTL (`ttl` timestamp).


# ADR-002: Asynchronous Event Fan-Out via Amazon SNS and SQS

## Status
Accepted

## Context
High-frequency URL resolution (`GET /{shortCode}`) must emit telemetry events (`URL_CLICKED`) without slowing down client redirects ($<15$ ms SLA).
Furthermore, multiple downstream microservices (Analytics, Notifications, future Audit Loggers) require access to domain events without coupling the publisher to multiple consumer endpoints.

## Decision
We adopt the **Amazon SNS $\to$ Amazon SQS Fan-Out Pattern**:
1. Publishers (e.g., URL Service) publish domain events to a single centralized SNS Topic (`LitlyEventsTopic`).
2. Downstream services subscribe dedicated SQS Queues to this SNS Topic.
   - `AnalyticsQueue` receives click events to aggregate metrics.
   - `NotificationQueue` receives lifecycle events to trigger emails/webhooks.
3. Message filtering is handled via **SNS Subscription Filter Policies** on message attributes (`eventType`), eliminating queue processing costs for irrelevant events.
4. Each SQS queue is configured with a dedicated **Dead Letter Queue (DLQ)** and max receive count of 3 to quarantine poison pill messages.

## Alternatives Considered
- **Direct Synchronous HTTP Call**: Rejected. Introduces cascading latency and failure coupling to redirects.
- **Amazon EventBridge**: Evaluated. EventBridge offers rich content filtering, but incurs $2\times$ higher cost (\$1.00/M vs \$0.50/M) and higher latency (100–300 ms vs $<30$ ms for SNS).
- **Amazon Kinesis Data Streams**: Rejected for initial phases due to fixed shard pricing and operational complexity.

## Consequences
- **Positive**: Low latency ($<30$ ms); half the cost of EventBridge; independent buffer isolation for each consumer; zero publisher code changes when adding new subscribers.
- **Negative**: Events are delivered at-least-once, requiring consumers to be idempotent.


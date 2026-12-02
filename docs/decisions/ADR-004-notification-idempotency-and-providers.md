# ADR-004: Idempotent Asynchronous Notification Worker & Provider Abstraction

## Status
Accepted

## Context
When domain events occur (`USER_REGISTERED`, `URL_CREATED`, `URL_DELETED`), users expect notifications (e.g., welcome emails, security alerts on URL deletion).
However, real-world distributed notification systems face three critical failure modes:
1. **At-Least-Once Delivery & Duplicate Delivery**: SQS guarantees *at-least-once* delivery. If a worker times out or network blips occur, SQS retries the message. Without deduplication, users receive duplicate welcome emails or duplicate alerts.
2. **External Rate Limits & I/O Latency**: Email providers (AWS SES, SendGrid) have strict sending limits (e.g., SES default 14–50 emails/sec). Direct Lambda invocations during sudden traffic bursts will crush provider limits and fail.
3. **Third-Party Provider Coupling**: Hardcoding SES or third-party email SDKs directly into handlers prevents local testing, hampers multi-channel routing (email vs webhook), and creates vendor lock-in.

## Decision
We implement **Service 4 — Notification Service** with the following architectural components:
1. **Buffer & Backpressure via Dedicated SQS Queue**:
   - `NotificationQueue` + `NotificationDLQ` subscribed to `LitlyEventsTopic`.
   - SNS Subscription Filter Policy restricts incoming messages strictly to `['USER_REGISTERED', 'URL_CREATED', 'URL_DELETED']`.
   - SQS controls throughput and provides retry backoff without burdening upstream publishers.
2. **Idempotency Gatekeeper via DynamoDB Conditional Put**:
   - Each event carries a unique `eventId` or `messageId`.
   - Before dispatching a notification, the worker writes an idempotency marker item into `UrlsTable`:
     - `PK: IDEMP#<eventId>`
     - `status: PROCESSING`
     - `ttl: <currentTime + 24 hours>`
     - Condition: `attribute_not_exists(PK)`
   - If `ConditionalCheckFailedException` is raised, the event is recognized as a duplicate and immediately skipped (acknowledged without re-sending).
3. **Provider Strategy Pattern**:
   - Handler depends on an abstracted notification provider (`NotificationProvider`).
   - Standard mock/console provider for offline/local development, with seamless pluggability for AWS SES or HTTP webhooks in production.
4. **Partial Batch Failure Reporting**:
   - The Lambda event source mapping enables `ReportBatchItemFailures`.
   - If an external provider throws a transient 5xx or network timeout on message 3 in a 10-message batch, only message 3 is returned in `batchItemFailures`, leaving the other 9 safely committed.

## Alternatives Considered
- **In-Memory Cache (e.g. Node Map/Set)**: Rejected. Lambda containers are ephemeral and run across hundreds of concurrent execution environments; in-memory deduplication fails across concurrent containers.
- **SQS FIFO Queue**: Evaluated. SQS FIFO provides automatic 5-minute deduplication, but introduces lower throughput limits (3,000 msgs/sec with batching) and cannot easily subscribe directly to standard SNS topics without FIFO-to-FIFO constraints across the entire pipeline.
- **EventBridge Deduplication Rules**: Rejected. Requires additional infrastructure complexity and does not protect against re-drives from DLQs.

## Consequences
- **Positive**: Complete protection against duplicate customer emails; graceful handling of provider rate limits; zero third-party lock-in; reliable retry with DLQ quarantine.
- **Negative**: Adds 1 DynamoDB write per unique notification for the idempotency marker. Under single-table design with TTL, storage costs expire automatically.


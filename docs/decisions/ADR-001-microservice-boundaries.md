# ADR-001: Microservice Bounded Contexts and Domain Boundaries

## Status
Accepted

## Context
Litly is evolving from a single URL Shortener into a multi-capability platform supporting user link management, click stream analytics, and automated notifications.
We needed to determine the service boundaries to ensure independent scalability, blast-radius containment, and domain autonomy without creating an unmaintainable distributed monolith.

## Decision
We define four autonomous bounded contexts, each operating as a distinct microservice with its own data store:
1. **User Service**: Owns user accounts, identities, subscription limits, and preferences (`UsersTable`).
2. **URL Service (Core Domain)**: Owns URL mappings, short-code generation, 302 redirects, and link lifecycle (`UrlsTable`).
3. **Analytics Service**: Owns asynchronous click stream ingestion, metrics calculation, and reporting (`AnalyticsTable`).
4. **Notification Service**: Owns message dispatch (email, webhook, push) with retry policies and Dead Letter Queues (`NotificationQueue`).

## Rules of Engagement
1. **Database-Per-Service**: No service may directly read or write to another service's database.
2. **Zero Synchronous Inter-Service Calls**: Services communicate synchronously only with clients via API Gateway. All inter-service communication is asynchronous via domain events.
3. **One Microservice $\neq$ One Lambda**: A microservice is a bounded business context. A service may contain multiple Lambda functions for compute optimization, but they share the same domain models and database.

## Consequences
- **Positive**: Complete fault isolation; independent scaling; schema changes in one service never break another.
- **Negative**: Eventual consistency between services; requires asynchronous event infrastructure for data synchronization.

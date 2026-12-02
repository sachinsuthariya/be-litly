# Litly Event Choreography & Messaging Contracts

## 1. Event Fan-Out Architecture

Litly uses an asynchronous **Event-Driven Choreography** pattern. Services emit events upon state transitions without knowing downstream consumers.

```
       [URL Service]            [User Service]
             │                         │
             │ (URL_CREATED,           │ (USER_REGISTERED)
             │  URL_CLICKED,           │
             │  URL_DELETED)           │
             ▼                         ▼
        ┌──────────────────────────────────────┐
        │  Amazon SNS: `LitlyEventsTopic`      │
        └──────────────────┬───────────────────┘
                           │
             ┌─────────────┴─────────────┐
             │                           │
  [Filter: URL_CLICKED]       [Filter: USER_REGISTERED,
             │                         URL_CREATED, URL_DELETED]
             ▼                           ▼
  ┌──────────────────────┐    ┌──────────────────────┐
  │   `AnalyticsQueue`   │    │ `NotificationQueue`  │
  │     (Amazon SQS)     │    │     (Amazon SQS)     │
  └──────────┬───────────┘    └──────────┬───────────┘
             │                           │
             ▼                           ▼
    [ClickConsumerWorker]       [NotificationWorker]
```

---

## 2. Event Schemas & Contracts

All domain events emitted to `LitlyEventsTopic` contain:
1. Standard SNS `MessageAttributes`:
   - `eventType`: String (e.g. `'URL_CLICKED'`)
2. JSON payload in `Message`.

### 2.1 `URL_CREATED`
Emitted by `CreateUrlFunction` when a short link is generated.

```json
{
  "eventType": "URL_CREATED",
  "shortCode": "k8P9x2A",
  "longUrl": "https://aws.amazon.com/dynamodb/",
  "userId": "user-456",
  "createdAt": "2026-10-07T12:00:00.000Z"
}
```

---

### 2.2 `URL_CLICKED`
Emitted asynchronously by `GetUrlFunction` upon successful redirect.

```json
{
  "eventType": "URL_CLICKED",
  "shortCode": "k8P9x2A",
  "timestamp": "2026-10-07T14:30:00.000Z",
  "device": "mobile",
  "country": "US",
  "referer": "https://twitter.com",
  "userAgent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)..."
}
```

---

### 2.3 `URL_DELETED`
Emitted by `DeleteUrlFunction` when a link is permanently deleted.

```json
{
  "eventType": "URL_DELETED",
  "shortCode": "k8P9x2A",
  "userId": "user-456",
  "email": "alice@example.com",
  "longUrl": "https://aws.amazon.com/dynamodb/",
  "deletedAt": "2026-10-07T15:00:00.000Z"
}
```

---

### 2.4 `USER_REGISTERED`
Emitted by `SyncUserFunction` when a new Cognito user profile initializes.

```json
{
  "eventType": "USER_REGISTERED",
  "userId": "user-456",
  "email": "alice@example.com",
  "name": "Alice Smith",
  "timestamp": "2026-10-07T12:00:00.000Z"
}
```

---

## 3. Subscription Filter Policies

To protect worker queues from processing irrelevant noise and paying unnecessary SQS processing charges, SNS Filter Policies filter at the subscription level:

### Analytics Subscription Policy
```yaml
FilterPolicy:
  eventType:
    - URL_CLICKED
```

### Notification Subscription Policy
```yaml
FilterPolicy:
  eventType:
    - USER_REGISTERED
    - URL_CREATED
    - URL_DELETED
```

---

## 4. Poison Pill Isolation & Redrive Policies

| Queue | Redrive DLQ | Max Receive Count | Retention | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `AnalyticsQueue` | `AnalyticsDeadLetterQueue` | 3 | 14 days | Quarantines unparseable click metrics without blocking queue. |
| `NotificationQueue` | `NotificationDeadLetterQueue` | 3 | 14 days | Captures repeated provider timeouts or invalid email addresses. |

---

## 5. Consumer Idempotency Mechanics

Because SQS enforces *at-least-once* message delivery:
1. `ClickConsumerFunction` performs atomic additive updates (`ADD totalClicks :one`).
2. `NotificationConsumerFunction` writes an atomic idempotency gatekeeper marker:
   - Key: `shortCode = IDEMP#<eventId>`
   - Condition: `attribute_not_exists(shortCode)`
   - On duplicate: Acknowledges message and skips email dispatch.


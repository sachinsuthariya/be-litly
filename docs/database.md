# Litly DynamoDB Database Design & Access Patterns

## 1. Single-Table Philosophy & Trade-Offs

Rather than provisioning separate tables for URLs, Users, Analytics, and Notifications, Litly utilizes a **Single-Table Design** on Amazon DynamoDB (`litly-stack-urls`).

### Architectural Benefits:
1. **Zero Cold-Provisioning Overhead**: A single on-demand table minimizes AWS account table limits and removes multiple baseline minimum charges.
2. **Atomic In-Place Aggregation**: Click counters are incremented directly on the URL record via atomic `UpdateCommand (ADD totalClicks :one)`. Fetching URL details and lifetime click count requires a single $O(1)$ point lookup (`GetItem`), eliminating multi-table joins.
3. **Partition Isolation**: Prefixes (`USER#<id>`, `IDEMP#<id>`) logically partition domain spaces within the same physical hash ring.

---

## 2. Access Pattern Matrix

| ID | Business Access Pattern | Service | Operation | DynamoDB Index | Target Key Condition | Projected Attributes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **AP-1** | Create new short URL | URL Service | `PutItem` | Base Table | `attribute_not_exists(shortCode)` | All attributes |
| **AP-2** | Resolve short code to destination | URL Service | `GetItem` | Base Table | `PK = shortCode` (eventual consistency) | `longUrl`, `totalClicks` |
| **AP-3** | List user's URLs ordered newest first | URL Service | `Query` | `UserUrlsIndex` (GSI) | `userId = :uid`, `ScanIndexForward = false` | `shortCode`, `createdAt`, `longUrl` |
| **AP-4** | Delete short URL | URL Service | `DeleteItem` | Base Table | `PK = shortCode`, condition `attribute_exists` | - |
| **AP-5** | List public URLs paginated | URL Service | `Scan` | Base Table | Limit 1–50, opaque `ExclusiveStartKey` | All attributes |
| **AP-6** | Increment click count & device/geo metrics | Analytics | `UpdateItem` | Base Table | `PK = shortCode`, atomic `ADD` | Counters |
| **AP-7** | Get URL analytics breakdown | Analytics | `GetItem` | Base Table | `PK = shortCode` | Counters, `dev_*`, `geo_*` |
| **AP-8** | Sync / Get user profile | User Service | `GetItem` / `PutItem` | Base Table | `PK = USER#<userId>` | Profile, tier, quotas |
| **AP-9** | Update user preferences | User Service | `UpdateItem` | Base Table | `PK = USER#<userId>` | Preferences |
| **AP-10**| Deduplicate notification events | Notifications | `PutItem` | Base Table | `PK = IDEMP#<eventId>`, `attribute_not_exists` | Marker + TTL |

---

## 3. Entity Data Models

### 3.1 URL Entity
- **Partition Key (`shortCode`)**: `k8P9x2A`
- **Attributes**:
```json
{
  "shortCode": "k8P9x2A",
  "longUrl": "https://aws.amazon.com/dynamodb/",
  "userId": "user-456",
  "createdAt": "2026-10-07T12:00:00.000Z",
  "totalClicks": 142,
  "lastClickedAt": "2026-10-07T14:30:00.000Z",
  "dev_desktop": 100,
  "dev_mobile": 40,
  "dev_tablet": 2,
  "geo_US": 80,
  "geo_IN": 45,
  "geo_GB": 17
}
```

### 3.2 User Profile Entity
- **Partition Key (`shortCode`)**: `USER#user-456`
- **Attributes**:
```json
{
  "shortCode": "USER#user-456",
  "userId": "user-456",
  "email": "alice@example.com",
  "name": "Alice Smith",
  "tier": "FREE",
  "status": "ACTIVE",
  "preferences": {
    "notificationsEnabled": true
  },
  "quota": {
    "maxUrls": 500,
    "customAliasAllowed": false
  },
  "createdAt": "2026-10-07T12:00:00.000Z",
  "updatedAt": "2026-10-07T12:00:00.000Z"
}
```

### 3.3 Idempotency Marker Entity
- **Partition Key (`shortCode`)**: `IDEMP#notif-msg-001`
- **Attributes**:
```json
{
  "shortCode": "IDEMP#notif-msg-001",
  "type": "IDEMPOTENCY_MARKER",
  "eventType": "USER_REGISTERED",
  "processedAt": "2026-10-07T14:00:00.000Z",
  "ttl": 1728398400
}
```

---

## 4. Secondary Indexes (GSI)

### `UserUrlsIndex`
- **Partition Key**: `userId` (String)
- **Sort Key**: `createdAt` (String, ISO 8601 timestamp)
- **Projection**: `INCLUDE` with `longUrl`
- **Rationale**:
  - Filtering by user without a GSI would necessitate a full table scan.
  - Sorting on `createdAt` allows $O(1)$ chronological ordering (`ScanIndexForward: false` fetches newest first).
  - Sparse index behavior: Only items containing `userId` and `createdAt` appear in the index (User profiles and idempotency markers are automatically omitted, saving storage).

---

## 5. High-Throughput Atomic Counters
DynamoDB supports atomic addition via `ADD`:
```text
ADD totalClicks :one, dev_mobile :one, geo_US :one
```
### Why Top-Level Flat Keys?
In DynamoDB, attempting `ADD devices.mobile :one` on a nested map will throw an error if the parent `devices` map does not already exist. Using flat attributes (`dev_mobile`, `geo_US`) guarantees atomic upsert behavior where missing counters initialize to `:one` in a single write operation.

---

## 6. Time-To-Live (TTL) Automatic Purging
- **Attribute**: `ttl` (Unix timestamp in seconds)
- DynamoDB inspects items and deletes expired items in the background across 48 hours without consuming read or write capacity units.
- Used for:
  - Idempotency markers (24 hours).
  - Transient test fixtures.


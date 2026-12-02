# ADR-003: User-Owned URLs and DynamoDB Global Secondary Index (GSI)

## Status
Accepted

## Context
Originally, `UrlsTable` supported only point lookups by `shortCode` and a full-table paginated `Scan`.
As Litly introduces user accounts, users need to manage and list their own URLs (`GET /users/{userId}/urls`).
In DynamoDB, performing a table scan filtered by `userId` is an anti-pattern: it reads every physical partition, consumes massive Read Capacity Units (RCUs), scales with total table size, and causes latency spikes under load.

## Decision
We introduce a Global Secondary Index (GSI) named `UserUrlsIndex` on `UrlsTable`:
- **GSI Partition Key (`GSI_PK`)**: `userId` (String)
- **GSI Sort Key (`GSI_SK`)**: `createdAt` (String, ISO-8601 timestamp)
- **Projection Type**: `INCLUDE`
- **Projected Attributes**: `shortCode`, `longUrl`, `createdAt`

### Query Strategy
When listing a user's URLs, the service executes a targeted `QueryCommand`:
```javascript
new QueryCommand({
  TableName: tableName,
  IndexName: 'UserUrlsIndex',
  KeyConditionExpression: 'userId = :uid',
  ExpressionAttributeValues: { ':uid': userId },
  ScanIndexForward: false, // Descending order: newest links first
  Limit: 20,
})
```

## Alternatives Considered
- **Composite Primary Key (PK: userId, SK: shortCode)**: Rejected. If `userId` were the primary partition key, the public redirect path `GET /{shortCode}` would have no `userId` and would be forced to perform a global GSI query, adding latency and RCU cost to the most critical, high-frequency path. The primary table key MUST remain `shortCode`.
- **Filtered Table Scan**: Rejected. Incurred $O(N)$ database cost scaling with global URL count.

## Consequences
- **Positive**: $O(1)$ query time per user; automatic chronologically sorted results; zero impact on the `GET /{shortCode}` primary key lookup performance.
- **Negative**: Additional write cost per URL creation to update the index (1 WCU on base table + 1 WCU on GSI).


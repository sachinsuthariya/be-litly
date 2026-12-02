# Litly REST API Specification

## 1. Overview & Authentication

Litly exposes a RESTful API deployed via AWS API Gateway.

### Base URL
```text
https://{apiId}.execute-api.{region}.amazonaws.com/Prod
```

### Identity & Access Control
- **Public Endpoints**: Open to all internet consumers (e.g. `GET /{shortCode}`, `GET /urls`).
- **Authenticated Endpoints**: Require an `Authorization: Bearer <JWT>` header from Amazon Cognito User Pool.
  - In unit tests / local simulation, identity can be supplied via the `x-user-id` header.
  - In production, API Gateway verifies the JWT and injects `claims.sub` and `claims.email` into `event.requestContext.authorizer.claims`.

---

## 2. URL Shortener Service APIs

### 2.1 Create Short URL
Generates a collision-resistant 7-character Base62 short URL.

- **Method**: `POST`
- **Path**: `/urls`
- **Auth**: Optional (Associates URL with user if authenticated)
- **Request Headers**:
  - `Content-Type: application/json`
  - `Authorization: Bearer <token>` *(optional)*
- **Request Body**:
```json
{
  "longUrl": "https://aws.amazon.com/dynamodb/"
}
```
- **Responses**:
  - `201 Created`:
```json
{
  "shortCode": "k8P9x2A",
  "shortUrl": "https://litly.io/k8P9x2A",
  "longUrl": "https://aws.amazon.com/dynamodb/",
  "userId": "user-456",
  "createdAt": "2026-10-07T12:00:00.000Z"
}
```
  - `400 Bad Request`: Invalid or malformed URL (e.g. missing protocol).

---

### 2.2 Resolve Short URL (Redirect)
Resolves short code to destination with client cache headers and asynchronous telemetry.

- **Method**: `GET`
- **Path**: `/{shortCode}`
- **Auth**: Public
- **Response**:
  - `302 Found`:
    - `Location: https://aws.amazon.com/dynamodb/`
    - `Cache-Control: private, max-age=90`
  - `404 Not Found`:
```json
{
  "error": "Short URL not found",
  "shortCode": "invalidCode"
}
```

---

### 2.3 Delete Short URL
Permanently removes a short URL and publishes a `URL_DELETED` domain event.

- **Method**: `DELETE`
- **Path**: `/urls/{shortCode}`
- **Auth**: Optional / Ownership-verified
- **Response**:
  - `200 OK`:
```json
{
  "message": "URL deleted successfully",
  "shortCode": "k8P9x2A"
}
```
  - `404 Not Found`: Short URL does not exist.

---

### 2.4 List Public URLs (Global Paginated)
Retrieves paginated directory of URLs using DynamoDB Scan with opaque cursor.

- **Method**: `GET`
- **Path**: `/urls`
- **Query Parameters**:
  - `limit` (number, default: `20`, max: `50`)
  - `nextToken` (string, base64-encoded LastEvaluatedKey cursor)
- **Response**:
  - `200 OK`:
```json
{
  "items": [
    {
      "shortCode": "k8P9x2A",
      "longUrl": "https://example.com",
      "createdAt": "2026-10-07T12:00:00.000Z",
      "totalClicks": 42
    }
  ],
  "count": 1,
  "nextToken": "ZXlKMWN..."
}
```

---

### 2.5 List Authenticated User URLs
Retrieves user-owned URLs ordered newest first via DynamoDB GSI Query.

- **Method**: `GET`
- **Path**: `/users/me/urls`
- **Auth**: Required (`Authorization: Bearer <token>`)
- **Query Parameters**:
  - `limit` (number, default: `20`, max: `50`)
  - `nextToken` (string, base64-encoded cursor)
- **Response**:
  - `200 OK`:
```json
{
  "items": [
    {
      "shortCode": "k8P9x2A",
      "longUrl": "https://example.com",
      "createdAt": "2026-10-07T12:00:00.000Z",
      "userId": "user-456"
    }
  ],
  "count": 1,
  "nextToken": null
}
```
  - `401 Unauthorized`: Missing or unauthenticated user context.

---

## 3. Analytics Service APIs

### 3.1 Get URL Analytics
Returns real-time click metrics and device/country breakdowns.

- **Method**: `GET`
- **Path**: `/urls/{shortCode}/analytics`
- **Auth**: Public / Protected
- **Response**:
  - `200 OK`:
```json
{
  "shortCode": "k8P9x2A",
  "longUrl": "https://example.com",
  "totalClicks": 128,
  "devices": {
    "desktop": 90,
    "mobile": 35,
    "tablet": 3
  },
  "countries": {
    "US": 75,
    "IN": 40,
    "GB": 13
  },
  "lastClickedAt": "2026-10-07T14:30:00.000Z"
}
```
  - `404 Not Found`: Short URL does not exist.

---

## 4. User & Identity Service APIs

### 4.1 Synchronize User Profile
Syncs Cognito authentication claim with Litly user profile and triggers welcome notification.

- **Method**: `POST`
- **Path**: `/users/sync`
- **Auth**: Required (`Authorization: Bearer <token>`)
- **Request Body**:
```json
{
  "name": "Alice Smith"
}
```
- **Response**:
  - `200 OK` (Existing profile returned)
  - `201 Created` (New profile initialized)
```json
{
  "userId": "user-456",
  "email": "alice@example.com",
  "name": "Alice Smith",
  "tier": "FREE",
  "status": "ACTIVE",
  "quota": {
    "maxUrls": 500,
    "customAliasAllowed": false
  },
  "preferences": {
    "notificationsEnabled": true
  },
  "createdAt": "2026-10-07T12:00:00.000Z"
}
```

---

### 4.2 Get Current User Profile
Retrieves authenticated profile, tier limits, and preferences.

- **Method**: `GET`
- **Path**: `/users/me`
- **Auth**: Required (`Authorization: Bearer <token>`)
- **Response**:
  - `200 OK`: (Same profile schema as sync)
  - `404 Not Found`: Profile not yet synchronized.

---

### 4.3 Update Current User Profile
Updates user preferences (e.g. notifications opt-in, display name).

- **Method**: `PATCH`
- **Path**: `/users/me`
- **Auth**: Required (`Authorization: Bearer <token>`)
- **Request Body**:
```json
{
  "name": "Alice Cooper",
  "notificationsEnabled": false
}
```
- **Response**:
  - `200 OK`:
```json
{
  "message": "Profile updated successfully",
  "updatedAttributes": {
    "name": "Alice Cooper",
    "preferences": {
      "notificationsEnabled": false
    },
    "updatedAt": "2026-10-07T13:00:00.000Z"
  }
}
```


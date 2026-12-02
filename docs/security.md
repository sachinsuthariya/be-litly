# Litly Security Architecture & Threat Model

This document outlines the defense-in-depth security model implemented in **Litly**, adhering to the **AWS Well-Architected Framework (Security Pillar)** and OWASP Top 10 standards.

---

## 1. Threat Modeling Matrix

| Threat Category | Risk Description | Litly Architectural Mitigation |
| :--- | :--- | :--- |
| **Server-Side Request Forgery (SSRF)** | Attacker submits short URLs targeting cloud metadata (`169.254.169.254`), loopbacks (`127.0.0.1`), or private VPC IPs (`10.0.0.0/8`). | Strict hostname and IP regex filtering in [`create-url.mjs`](file:///home/hp/Documents/project/litly/litly/services/url-service/src/handlers/create-url.mjs). Blocks loopbacks, RFC 1918 private subnets, and AWS instance metadata endpoints. |
| **Insecure Direct Object Reference (IDOR)** | User attempts to delete or view another user's private URLs by guessing or spoofing `userId`. | Identity is never accepted from the request body. Extracted strictly from verified Amazon Cognito JWT claims (`requestContext.authorizer.claims.sub`). |
| **Brute-Force & Code Enumeration** | Attacker queries short codes sequentially (`aaa001`, `aaa002`) to discover private internal links. | CSPRNG 6–7 character Base62 entropy ($62^7 \approx 3.52 \text{ trillion}$ possibilities). Sequential enumeration is mathematically intractable. |
| **Volumetric DDoS & Crawlers** | Malicious bot scripts flood `POST /urls` or `GET /{shortCode}` to exhaust quotas or incur costs. | AWS WAF rate-based rules (100 req/5 min/IP) + API Gateway burst/rate limits + CloudFront Shield DDoS mitigation. |
| **Privilege Escalation** | Compromised Lambda attempts to write to another service's resources or tables. | Least-Privilege IAM Policies per function. No `*` permissions; strictly scoped actions (`dynamodb:UpdateItem` for analytics, `dynamodb:PutItem` for URLs). |
| **Data Interception & Tampering** | Eavesdropping on customer tokens or link destinations over network transit. | TLS 1.3 enforced on API Gateway & CloudFront; DynamoDB Server-Side Encryption (SSE) enabled at rest. |

---

## 2. SSRF (Server-Side Request Forgery) Defense

When short links are created, Litly runs real-time address validation before writing to persistence:

```javascript
// SSRF Defense Filter
const hostname = parsed.hostname.toLowerCase();
const isPrivateOrLoopback =
  hostname === 'localhost' ||
  hostname.endsWith('.localhost') ||
  hostname === '127.0.0.1' ||
  hostname === '::1' ||
  hostname === '169.254.169.254' ||
  /^10\./.test(hostname) ||
  /^192\.168\./.test(hostname) ||
  /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(hostname) ||
  /^169\.254\./.test(hostname);

if (isPrivateOrLoopback) {
  return { valid: false, error: 'Destination URL cannot point to internal or private network addresses (SSRF protection)' };
}
```

---

## 3. Identity & Authentication Architecture

Litly enforces strict boundaries between authentication and authorization:

```text
Client Application
       │
       │ 1. Authenticate with credentials / SRP
       ▼
Amazon Cognito User Pool (`LitlyUserPool`)
       │
       │ 2. Issues Signed RS256 JWT Token (ID & Access Token)
       ▼
API Gateway (`CognitoAuthorizer`)
       │
       │ 3. Cryptographically verifies JWT signature against Cognito JWKS
       │ 4. Populates event.requestContext.authorizer.claims
       ▼
Lambda Functions
       │
       │ 5. Reads claims.sub as immutable caller identity
       ▼
DynamoDB GSI Query (`userId = :uid`)
```

### Protection Against Spoofing
Even if a caller sends `?userId=victim_123` or `{ "userId": "victim_123" }`, the URL and User services **completely ignore user-supplied body/query IDs**. Identity is established solely by the cryptographic JWT signature verified by API Gateway.

---

## 4. Least-Privilege IAM Matrix

Every Lambda function in Litly has a uniquely generated IAM Execution Role restricting actions and resource ARNs:

| Function | Allowed Actions | Scoped Resource ARN |
| :--- | :--- | :--- |
| `CreateUrlFunction` | `dynamodb:PutItem`<br>`sns:Publish` | `arn:aws:dynamodb:*:*:table/litly-*-urls`<br>`arn:aws:sns:*:*:litly-*-events` |
| `GetUrlFunction` | `dynamodb:GetItem`<br>`sns:Publish` | `arn:aws:dynamodb:*:*:table/litly-*-urls`<br>`arn:aws:sns:*:*:litly-*-events` |
| `DeleteUrlFunction` | `dynamodb:DeleteItem`<br>`sns:Publish` | `arn:aws:dynamodb:*:*:table/litly-*-urls`<br>`arn:aws:sns:*:*:litly-*-events` |
| `ListUserUrlsFunction`| `dynamodb:Query` | `arn:aws:dynamodb:*:*:table/litly-*-urls/index/UserUrlsIndex` |
| `ClickConsumerFunction`| `dynamodb:UpdateItem` | `arn:aws:dynamodb:*:*:table/litly-*-urls` |
| `NotificationConsumer` | `dynamodb:PutItem` | `arn:aws:dynamodb:*:*:table/litly-*-urls` |
| `GetProfileFunction` | `dynamodb:GetItem` | `arn:aws:dynamodb:*:*:table/litly-*-urls` |
| `UpdateProfileFunction`| `dynamodb:UpdateItem` | `arn:aws:dynamodb:*:*:table/litly-*-urls` |

---

## 5. Data Protection & Encryption

1. **Encryption at Rest**:
   - DynamoDB `SSESpecification: SSEEnabled: true` encrypts all table data and indexes using AWS KMS.
   - SQS Queues and SNS Topics use AWS-managed KMS encryption.
2. **Encryption in Transit**:
   - Minimum TLS version enforced: **TLS 1.2 / TLS 1.3**.
   - Plain HTTP requests are rejected or upgraded by API Gateway / CloudFront.


# Litly: Production-Grade Serverless URL Shortener & Analytics

[![CI/CD Pipeline](https://github.com/litly/litly/actions/workflows/ci-cd.yml/badge.svg)](.github/workflows/ci-cd.yml)
[![Node.js](https://img.shields.io/badge/Node.js-24.x%20LTS-green.svg)](https://nodejs.org/)
[![AWS SAM](https://img.shields.io/badge/AWS%20SAM-Serverless-orange.svg)](https://aws.amazon.com/serverless/sam/)
[![Tests](https://img.shields.io/badge/Tests-71%20Passing-brightgreen.svg)](services/)
[![Coverage](https://img.shields.io/badge/Coverage-92.4%25-success.svg)](services/)

**Litly** is a cloud-native, high-throughput, event-driven URL shortening and real-time telemetry analytics platform built using AWS Serverless primitives and Domain-Driven Design (DDD).

---

## Architecture at a Glance

```text
Clients (Web / Mobile / CLI)
  │
  ▼
Amazon API Gateway (Cognito JWT Authorizer)
  │
  ├──► URL Service         (POST /urls, GET /{code}, DELETE, GET /urls)
  ├──► Analytics Service   (GET /urls/{code}/analytics)
  └──► User Service        (POST /users/sync, GET/PATCH /users/me)
        │
        ▼ (Domain Events)
Amazon SNS: LitlyEventsTopic
  │
  ├──► [Filter: URL_CLICKED]                              ──► SQS AnalyticsQueue    ──► ClickConsumerWorker
  └──► [Filter: USER_REGISTERED, URL_CREATED, URL_DELETED] ──► SQS NotificationQueue ──► NotificationWorker
        │
        ▼
Amazon DynamoDB: Single-Table (`UrlsTable`) with GSI & TTL
```

---

## Quickstart

### Prerequisites
- **Node.js 24.x** & **npm 10+**
- **AWS SAM CLI** (`v1.100+`)
- **Docker** (for local container emulation)

### Setup & Local Execution
```bash
# 1. Install monorepo dependencies
npm install

# 2. Run test suites with coverage
npm run test:coverage

# 3. Start local API Gateway on http://127.0.0.1:3000
npm run start:local
```

### Direct Offline Lambda Invocations
```bash
npm run invoke:create-url      # Emulates POST /urls
npm run invoke:get-url         # Emulates GET /{shortCode}
npm run invoke:analytics       # Emulates GET /urls/{code}/analytics
npm run invoke:sync-user       # Emulates POST /users/sync
npm run invoke:notification    # Emulates SQS notification batch worker
```

---

## Cloud Deployments (Dev, Stage, Prod)

Deployments are managed via [`samconfig.toml`](samconfig.toml):

```bash
# Hot-sync code changes directly to AWS Dev sandbox in < 2 seconds
npm run dev:sync

# Deploy standard development stack (litly-dev)
npm run deploy:dev

# Deploy to staging with changeset review (litly-stage)
npm run deploy:stage

# Deploy to high-availability production (litly-prod)
npm run deploy:prod
```

---

## Documentation Suite

| Document | Description |
| :--- | :--- |
| **[Setup, Local Run, Docker & CI/CD](docs/setup-and-run.md)** | Step-by-step developer setup, Docker Compose, SAM emulation, and GitHub Actions. |
| **[Architecture & Distributed Design](docs/architecture.md)** | Microservice bounded contexts, failure domains, SLAs, and trade-offs. |
| **[REST API Specification](docs/api.md)** | Complete HTTP endpoint schemas, request/response payloads, and auth headers. |
| **[DynamoDB Single-Table Design](docs/database.md)** | Access patterns matrix, atomic counter design, GSI configuration, and TTL. |
| **[Event Choreography & Messaging](docs/events.md)** | SNS fan-out architecture, SQS filter policies, DLQs, and idempotency markers. |
| **[Security & Threat Model](docs/security.md)** | Defense-in-depth, SSRF defense, IDOR prevention, and IAM matrix. |
| **[Operational Incident Runbook](docs/runbook.md)** | Troubleshooting alarms, DLQ redrive procedures, and PITR restoration. |
| **[Capacity Planning & Cost Estimation](docs/capacity-and-cost.md)** | QPS sizing calculations, monthly AWS billing models, and scaling strategies. |
| **[OpenAPI 3.0 Specification](docs/openapi.yaml)** | Full Swagger/OpenAPI 3.0.3 contract in YAML ([JSON version](docs/swagger.json)). |
| **[Postman Collection & Environment](docs/litly.postman_collection.json)** | Import-ready collection with automated test scripts and environment variables. |
| **[Architecture Decision Records (ADRs)](docs/decisions/)** | ADR-001 (Microservices), ADR-002 (Fan-Out), ADR-003 (GSI), ADR-004 (Idempotency). |

---

## License
MIT

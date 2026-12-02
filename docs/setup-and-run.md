# Litly: Setup, Local Run, Docker & CI/CD Guide

This document is the complete operational guide for setting up, developing, testing, containerizing, and deploying the **Litly Serverless Platform**.

---

## 1. Prerequisites & System Requirements

Before running the project, verify that the following tools are installed on your workstation:

| Tool | Minimum Version | Installation & Verification |
| :--- | :--- | :--- |
| **Node.js** | `v24.x` (LTS) | `node -v`<br>[Download Node.js](https://nodejs.org/) |
| **npm** | `v10.x+` | `npm -v` |
| **AWS CLI** | `v2.x` | `aws --version`<br>[AWS CLI Install Guide](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html) |
| **AWS SAM CLI** | `v1.100.x+` | `sam --version`<br>[AWS SAM Install Guide](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html) |
| **Docker Engine** | `v24.x+` | `docker --version`<br>[Docker Desktop / Engine](https://docs.docker.com/get-docker/) |

### AWS Authentication Configuration
Configure your local AWS CLI profile with developer credentials:
```bash
aws configure
# AWS Access Key ID [None]: <YOUR_ACCESS_KEY>
# AWS Secret Access Key [None]: <YOUR_SECRET_KEY>
# Default region name [None]: us-east-1
# Default output format [None]: json
```

Verify authentication:
```bash
aws sts get-caller-identity
```

---

## 2. Installation & Workspace Setup

Clone the repository and install all monorepo workspace dependencies:

```bash
# 1. Clone repository
git clone <repository-url> litly
cd litly

# 2. Install dependencies across root and all services
npm install

# 3. Validate SAM template configuration
npm run validate
```

### Local Environment Variables (`env.json`)
Local SAM invocations read mock configuration parameters from [`env.json`](file:///home/hp/Documents/project/litly/litly/env.json). This file maps environment variables to each Lambda function:
```json
{
  "CreateUrlFunction": {
    "URLS_TABLE": "litly-urls-local",
    "EVENT_TOPIC_ARN": "arn:aws:sns:us-east-1:123456789012:litly-events-local"
  },
  "GetUrlFunction": {
    "URLS_TABLE": "litly-urls-local",
    "EVENT_TOPIC_ARN": "arn:aws:sns:us-east-1:123456789012:litly-events-local"
  },
  "ClickConsumerFunction": {
    "URLS_TABLE": "litly-urls-local"
  },
  "NotificationConsumerFunction": {
    "URLS_TABLE": "litly-urls-local"
  }
}
```

---

## 3. Local Development & Testing Workflow

### 3.1 Run Unit & Integration Tests
The project includes 71 unit tests with full AWS SDK v3 mocks:

```bash
# Run all tests across the monorepo
npm test

# Run tests with code coverage analysis (>90% threshold)
npm run test:coverage

# Run tests in watch mode (re-runs upon saving files)
npm run test:watch
```

### 3.2 Run Local API Gateway (HTTP Simulation)
Launch an emulated API Gateway server powered by Docker:
```bash
npm run start:local
```
- API will start on: **`http://127.0.0.1:3000`**
- Any code changes inside `services/*/src/handlers` will be automatically served by hot containers.

### 3.3 Offline Lambda Invocations (No HTTP Server Needed)
You can directly trigger individual Lambdas with pre-configured event payloads from [`events/`](file:///home/hp/Documents/project/litly/litly/events/):

```bash
# --- URL Service ---
npm run invoke:create-url       # Test POST /urls
npm run invoke:get-url          # Test GET /{shortCode} (302 redirect)
npm run invoke:list-urls        # Test GET /urls (Paginated scan)
npm run invoke:list-user-urls   # Test GET /users/me/urls (GSI query)
npm run invoke:delete-url       # Test DELETE /urls/{shortCode}

# --- Analytics Service ---
npm run invoke:click-worker     # Test SQS click batch consumer
npm run invoke:analytics        # Test GET /urls/{shortCode}/analytics

# --- User Service ---
npm run invoke:sync-user        # Test POST /users/sync
npm run invoke:get-profile      # Test GET /users/me
npm run invoke:update-profile   # Test PATCH /users/me

# --- Notification Service ---
npm run invoke:notification     # Test SQS notification worker
```

### 3.4 Testing with Postman & Swagger UI
- **Postman**: Import [`docs/litly.postman_collection.json`](file:///home/hp/Documents/project/litly/litly/docs/litly.postman_collection.json) and [`docs/litly.postman_environment.json`](file:///home/hp/Documents/project/litly/litly/docs/litly.postman_environment.json).
- **Swagger / OpenAPI**: View [`docs/openapi.yaml`](file:///home/hp/Documents/project/litly/litly/docs/openapi.yaml) or [`docs/swagger.json`](file:///home/hp/Documents/project/litly/litly/docs/swagger.json) in [editor.swagger.io](https://editor.swagger.io/).

---

## 4. Docker Local Stack Emulation (Docker Compose)

For running local persistent dependencies (DynamoDB Local, mock SNS, and mock SQS) without calling AWS, a [`docker-compose.yml`](file:///home/hp/Documents/project/litly/litly/docker-compose.yml) is provided.

### 4.1 Starting the Docker Containers
```bash
# Start DynamoDB Local and LocalStack in background
docker compose up -d

# Verify running containers
docker compose ps
```

Services exposed:
- **DynamoDB Local**: `http://localhost:8000`
- **DynamoDB Admin UI**: `http://localhost:8001` (Inspect table records in your web browser)
- **LocalStack (SNS & SQS)**: `http://localhost:4566`

### 4.2 Initialize Local DynamoDB Tables
Run this AWS CLI command targeting the local endpoint to create `UrlsTable`:
```bash
aws dynamodb create-table \
  --endpoint-url http://localhost:8000 \
  --table-name litly-urls-local \
  --attribute-definitions \
      AttributeName=shortCode,AttributeType=S \
      AttributeName=userId,AttributeType=S \
      AttributeName=createdAt,AttributeType=S \
  --key-schema AttributeName=shortCode,KeyType=HASH \
  --global-secondary-indexes '[{
      "IndexName": "UserUrlsIndex",
      "KeySchema": [
        {"AttributeName": "userId", "KeyType": "HASH"},
        {"AttributeName": "createdAt", "KeyType": "RANGE"}
      ],
      "Projection": {
        "ProjectionType": "INCLUDE",
        "NonKeyAttributes": ["longUrl"]
      }
  }]' \
  --billing-mode PAY_PER_REQUEST
```

### 4.3 Stopping Docker
```bash
docker compose down
```

---

## 5. Multi-Environment Deployments (AWS Cloud)

Deployments are managed via [`samconfig.toml`](file:///home/hp/Documents/project/litly/litly/samconfig.toml) with isolated profiles for each stage:

```text
               ┌────────────────────────────────────────────────────────┐
               │                Developer Local Machine                 │
               └────────────┬─────────────────────────────┬─────────────┘
                            │                             │
                     npm run dev:sync              npm run deploy:dev
                            │                             │
                            ▼                             ▼
                 ┌────────────────────┐        ┌────────────────────┐
                 │  AWS Dev Sandbox   │        │     Dev Stack      │
                 │  (`litly-dev`)     │        │   (`litly-dev`)    │
                 │  Hot Sync Updates  │        │ CloudFormation Set │
                 └────────────────────┘        └──────────┬─────────┘
                                                          │
                                                Pull Request to main
                                                          │
                                                          ▼
                                               ┌────────────────────┐
                                               │   Staging Stack    │
                                               │  (`litly-stage`)   │
                                               │ Integration Checks │
                                               └──────────┬─────────┘
                                                          │
                                                   Manual Approval
                                                          │
                                                          ▼
                                               ┌────────────────────┐
                                               │  Production Stack  │
                                               │   (`litly-prod`)   │
                                               │ Global Live Traffic│
                                               └────────────────────┘
```

### 5.1 Development Environment (`dev`)
For rapid day-to-day development in your personal AWS sandbox:
```bash
# Option A: Hot Sync (Syncs code changes to AWS Lambda in < 2 seconds without full CloudFormation deploys)
npm run dev:sync

# Option B: Standard CloudFormation Deploy
npm run deploy:dev
```

### 5.2 Staging Environment (`stage`)
Pre-production environment for integration testing and QA verification:
```bash
npm run deploy:stage
```
*Note: Prompts for changeset confirmation before executing.*

### 5.3 Production Environment (`prod`)
High-availability production stack:
```bash
npm run deploy:prod
```
*Note: Prompts for explicit changeset confirmation and applies tags `Environment="prod"`.*

---

## 6. CI/CD Pipeline Blueprint (GitHub Actions)

The production delivery pipeline is automated via GitHub Actions in [`.github/workflows/ci-cd.yml`](file:///home/hp/Documents/project/litly/litly/.github/workflows/ci-cd.yml).

### Pipeline Stages & Quality Gates

```
  Push / PR
      │
      ▼
┌──────────────┐      ┌──────────────┐      ┌──────────────┐
│  Stage 1:    │ ───► │  Stage 2:    │ ───► │  Stage 3:    │
│  Lint & Test │      │  SAM Lint &  │      │  SAM Build   │
│  (Coverage)  │      │  Validate    │      │  Artifacts   │
└──────────────┘      └──────────────┘      └──────┬───────┘
                                                   │
                ┌──────────────────────────────────┴──────────────────────────────────┐
                │                                                                     │
                ▼ (Branch: develop / feature)                                         ▼ (Branch: main)
     ┌──────────────────────┐                                              ┌──────────────────────┐
     │      Stage 4:        │                                              │      Stage 5:        │
     │ Deploy Dev (Sandbox) │                                              │ Deploy Stage (Pre-Prod)
     └──────────────────────┘                                              └──────────┬───────────┘
                                                                                      │
                                                                               Manual Approval Gate
                                                                                      │
                                                                                      ▼
                                                                           ┌──────────────────────┐
                                                                           │      Stage 6:        │
                                                                           │  Deploy Production   │
                                                                           └──────────────────────┘
```

### Key Security & Best Practices in CI/CD:
1. **AWS OIDC (OpenID Connect) Authentication**:
   - Instead of storing long-lived, high-risk `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` in GitHub Secrets, the pipeline uses short-lived tokens via AWS STS `AssumeRoleWithWebIdentity`.
2. **Deterministic Builds**:
   - Uses `npm ci` rather than `npm install` to enforce strict lockfile integrity.
3. **Coverage Enforcement**:
   - Automated test suite must pass with $\ge 80\%$ coverage before build artifacts are created.
4. **Environment Protection Rules**:
   - Production deployment requires an explicit manual review/approval gate from repository maintainers in GitHub Environments.

---

## 7. Troubleshooting & Common Pitfalls

### Issue 1: Docker daemon not running during `npm run start:local`
**Error**: `Error: Running AWS SAM projects locally requires Docker. Have you got it installed and running?`
**Fix**: Ensure Docker Desktop or Docker Engine is started:
```bash
docker info
```

### Issue 2: Offline npm timeout in SAM builds
**Symptom**: `sam build` hangs attempting to connect to `registry.npmjs.org`.
**Fix**: SAM CLI runs offline when `.npmrc` is present. Ensure each service has `offline=true` in its `.npmrc` (already configured in this repository).

### Issue 3: Port 3000 or 8000 already in use
**Error**: `listen EADDRINUSE: address already in use :::3000`
**Fix**: Find and terminate the conflicting process:
```bash
lsof -i :3000
kill -9 <PID>
```
Or start SAM on an alternative port:
```bash
sam local start-api --port 3001 --env-vars env.json
```

### Issue 4: Insufficient IAM permissions during `sam deploy`
**Error**: `User is not authorized to perform: cloudformation:CreateChangeSet`
**Fix**: Verify your AWS IAM user or CI/CD role has permissions for CloudFormation, Lambda, API Gateway, DynamoDB, SNS, SQS, and IAM role creation (`CAPABILITY_IAM`).


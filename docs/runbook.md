# Litly Production Incident Response & Operational Runbook

This operational runbook provides on-call engineers with step-by-step procedures for diagnosing, containing, and remediating production incidents across the Litly platform.

---

## 1. Alert: Dead-Letter Queue (DLQ) Poison Messages

### Severity: Medium to High
**Alarms**: `AnalyticsDLQAlarm`, `NotificationDLQAlarm`  
**Metric**: `ApproximateNumberOfMessagesVisible >= 1`

### Root Causes
- Poison pill message (e.g., malformed JSON payload in SNS envelope).
- Third-party provider outage (e.g., external email service or SES connection timeout).
- DynamoDB throttling or IAM permission failure on worker execution.

### Triage & Remediation Steps

#### Step 1: Inspect Quarantined Messages
Fetch and examine the poisoned message payload from the DLQ without deleting it:
```bash
# Get DLQ URL
DLQ_URL=$(aws sqs get-queue-url --queue-name litly-prod-notification-dlq --query 'QueueUrl' --output text)

# Receive up to 10 messages from DLQ for inspection
aws sqs receive-message \
  --queue-url "$DLQ_URL" \
  --max-number-of-messages 10 \
  --attribute-names All \
  --message-attribute-names All \
  --visibility-timeout 60
```

#### Step 2: Query CloudWatch Logs for Correlation
Search for the corresponding Lambda error using the `messageId` extracted from the message:
```sql
fields @timestamp, @message
| filter @message like /notif-msg-001/ or @message like /Failed to process/
| sort @timestamp desc
| limit 20
```

#### Step 3: Redrive Messages after Bug Fix
Once the bug or provider issue is resolved, redrive the quarantined messages back to the primary processing queue using AWS SQS Message Redrive:
```bash
# Start automated SQS redrive task from DLQ back to source queue
aws sqs start-message-move-task \
  --source-arn arn:aws:sqs:us-east-1:123456789012:litly-prod-notification-dlq \
  --destination-arn arn:aws:sqs:us-east-1:123456789012:litly-prod-notification-queue
```

---

## 2. Alert: DynamoDB Throttling & Hot Partitions

### Severity: High
**Metric**: `UserErrors`, `ThrottledRequests`, `WriteThrottleEvents`

### Root Causes
- A specific viral short URL received > 1,000 clicks/second, exceeding the physical 1,000 WCU limit of a single DynamoDB partition key (`PK = shortCode`).

### Triage & Remediation Steps

#### Step 1: Identify the Hot Key
Run a CloudWatch Contributor Insights query or inspect SQS click payloads to determine which `shortCode` is driving traffic:
```sql
fields @timestamp, @message
| filter @message like /ADD totalClicks/
| stats count() by shortCode
| sort count() desc
```

#### Step 2: Implement Counter Sharding
When a single URL exceeds 1,000 clicks/sec:
1. In `click-consumer.mjs`, append a pseudo-random shard key:
   ```javascript
   const shard = Math.floor(Math.random() * 10);
   const shardedKey = `${shortCode}#shard_${shard}`;
   ```
2. In `get-analytics.mjs`, query all 10 shards and sum the totals in memory.
   This raises write capacity from **1,000 WCU to 10,000 WCU**.

#### Step 3: Temporary SQS Backpressure Absorption
Because `AnalyticsQueue` buffers incoming clicks, the user redirect SLA ($<15$ ms) is **unaffected**. SQS will safely hold click messages for up to 14 days while capacity scales.

---

## 3. Alert: Lambda 5xx Server Errors or Timeouts

### Severity: Critical
**Metric**: `Errors`, `Duration`, `Throttles`

### Triage & Remediation Steps

#### Step 1: Run CloudWatch Insights Query for Errors
Execute this query in the AWS CloudWatch console across all Lambda log groups:
```sql
fields @timestamp, @logStream, @message
| filter @message like /(?i)(error|exception|timeout|fail)/
| sort @timestamp desc
| limit 50
```

#### Step 2: Check for Lambda Cold Starts & Memory Exhaustion
Check memory usage against allocated limit:
```sql
fields @timestamp, @billedDuration, @memorySize / 1000000 as allocatedMB, @maxMemoryUsed / 1000000 as usedMB
| filter @type = "REPORT"
| sort @billedDuration desc
| limit 25
```
If `usedMB` is within 10% of `allocatedMB`, update `template.yaml` to increase `MemorySize` from `256` to `512` or `1024`.

---

## 4. Disaster Recovery: DynamoDB Point-In-Time-Recovery (PITR)

Litly has `PointInTimeRecoveryEnabled: true` configured on `UrlsTable`.

### Restoring to a Previous Point in Time
If accidental data corruption or catastrophic deletion occurs:
```bash
# Restore table to an exact timestamp (e.g., 10 minutes ago)
aws dynamodb restore-table-to-point-in-time \
  --source-table-name litly-prod-urls \
  --target-table-name litly-prod-urls-restored \
  --restore-date-time 2026-10-07T22:00:00Z

# Wait for table status to become ACTIVE
aws dynamodb describe-table \
  --table-name litly-prod-urls-restored \
  --query 'Table.TableStatus'
```
Update the `URLS_TABLE` environment variable in SAM to point to the restored table or swap aliases.


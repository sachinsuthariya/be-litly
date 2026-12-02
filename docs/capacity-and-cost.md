# Litly Capacity Planning, Scale Sizing & AWS Cost Modeling

This document provides system design sizing calculations, throughput metrics, and cloud cost projections for **Litly** across multiple growth tiers.

---

## 1. Traffic Assumptions & Workload Characteristics

URL shortening systems are characterized by a heavily asymmetric **read-to-write ratio**:
- **Read-to-Write Ratio**: **$100:1$** (For every URL generated, it is resolved 100 times).
- **Average Record Size**: $\sim 500 \text{ bytes}$ (Short code, long destination URL, user ID, timestamps, counters).
- **Target SLA**:
  - `GET /{shortCode}` (Resolution): **$< 15 \text{ ms origin}$** ($< 5 \text{ ms at CloudFront edge}$).
  - `POST /urls` (Creation): **$< 50 \text{ ms}$**.

---

## 2. Capacity Sizing by Scale Tier

| Metric | Tier 1: Startup Scale | Tier 2: Growth Scale | Tier 3: Hyper-Scale |
| :--- | :--- | :--- | :--- |
| **New URLs / Month** | 1 Million | 10 Million | 100 Million |
| **Resolutions (Clicks) / Month** | 100 Million | 1 Billion | 10 Billion |
| **Average Write QPS** | $\sim 0.4 \text{ writes/sec}$ | $\sim 4 \text{ writes/sec}$ | $\sim 40 \text{ writes/sec}$ |
| **Peak Write QPS ($3\times$ surge)**| $\sim 1.2 \text{ writes/sec}$ | $\sim 12 \text{ writes/sec}$ | $\sim 120 \text{ writes/sec}$ |
| **Average Read QPS** | $\sim 38.5 \text{ reads/sec}$ | $\sim 385 \text{ reads/sec}$ | $\sim 3,850 \text{ reads/sec}$ |
| **Peak Read QPS ($3\times$ surge)** | $\sim 115 \text{ reads/sec}$ | $\sim 1,150 \text{ reads/sec}$ | $\sim 11,550 \text{ reads/sec}$ |
| **Monthly Storage Ingestion** | $0.5 \text{ GB / mo}$ | $5 \text{ GB / mo}$ | $50 \text{ GB / mo}$ |
| **5-Year Accumulated Storage** | $30 \text{ GB}$ | $300 \text{ GB}$ | $3 \text{ TB}$ |

---

## 3. Detailed Monthly AWS Cost Projections (us-east-1)

### Tier 1: Startup Scale (1M Creates + 100M Clicks / Month)

| AWS Component | Volume / Usage | Rate | Monthly Cost |
| :--- | :--- | :--- | :--- |
| **Amazon API Gateway** | 101 Million requests | \$3.50 per 1M | \$353.50 |
| **AWS Lambda** (ARM64 Graviton2) | 101M invocations @ 15ms avg (256MB) | \$0.20/1M + \$0.0000133/GB-s | \$18.40 |
| **Amazon DynamoDB** (On-Demand) | 1M Writes + 100M Writes (Clicks) + 100M Reads | \$1.25/M WCU + \$0.25/M RCU | \$151.25 |
| **Amazon SNS** | 101 Million published events | \$0.50 per 1M | \$50.50 |
| **Amazon SQS** | 101M deliveries to queues | \$0.40 per 1M | \$40.40 |
| **DynamoDB Storage** | 30 GB accumulated | \$0.25 per GB | \$7.50 |
| **Total Estimated Monthly Cost** | | | **\$621.55** |

---

### Tier 2: Growth Scale (10M Creates + 1 Billion Clicks / Month)

At 1 Billion clicks per month, On-Demand API Gateway and DynamoDB costs can be optimized significantly using edge caching and batch windowing:

| AWS Component | Optimized Architecture Strategy | Monthly Cost |
| :--- | :--- | :--- |
| **CloudFront (Edge Caching)** | Offloads 80% of reads at edge (\$0.0075/10k reqs) | \$600.00 |
| **API Gateway** | Handles 20% origin misses (200M requests) | \$700.00 |
| **AWS Lambda** | 200M origin invocations | \$36.80 |
| **Amazon DynamoDB** | Switched from On-Demand to Provisioned Capacity + Auto-Scaling | \$320.00 |
| **SQS Batch Windowing** | Lambda processes in 10-message batches, pre-aggregating counters | \$120.00 |
| **Total Estimated Monthly Cost** | | **~\$1,776.80** |

---

## 4. Key Architectural Cost Optimizations

### 1. CloudFront Edge Offloading (Cuts Origin Cost by up to 80%)
Currently, `GetUrlFunction` sets `Cache-Control: private, max-age=90`. For high-traffic public links:
- Changing to `Cache-Control: public, s-maxage=60, max-age=60` allows CloudFront edge servers to absorb repeated viral requests without hitting API Gateway or Lambda origins.
- Telemetry for cached clicks can be captured at zero origin cost via **CloudFront Standard Access Logs** or lightweight **CloudFront Functions** streaming to Kinesis.

### 2. SQS Batch Pre-Aggregation (Cuts DynamoDB Writes by 90%)
- When `AnalyticsQueue` receives click messages, `ClickConsumerFunction` uses a 10-message batch window (`BatchSize: 10, MaximumBatchingWindowInSeconds: 5`).
- Instead of performing 10 separate DynamoDB `UpdateItem` calls for the same `shortCode`, the worker aggregates click totals in memory (`clicksCount = 10`) and executes a single `ADD totalClicks :10`.
- **Result**: Reduces DynamoDB write consumption by up to **90%**.


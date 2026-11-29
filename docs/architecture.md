# Architecture — LaunchQA (Phase 1 MVP)

**Status:** Draft — awaiting review before implementation begins  
**Updated:** 2026-11-29

---

## Table of Contents

1. [Component Overview](#1-component-overview)
2. [Request Flows](#2-request-flows)
3. [DynamoDB Design](#3-dynamodb-design)
4. [Monthly AWS Cost Estimate](#4-monthly-aws-cost-estimate)
5. [Upgrade Path Triggers (ADR-001)](#5-upgrade-path-triggers-adr-001)

---

## 1. Component Overview

```mermaid
flowchart LR
    subgraph Browsers["Browsers"]
        SFB["Storefront Browser\nTester / Developer"]
        ADB["Shopify Admin\nEmbedded App"]
    end

    subgraph Edge["AWS Edge / CDN"]
        CF["CloudFront\nDistribution"]
        S3W["S3\nWidget CDN"]
    end

    subgraph Auth["Amazon Cognito"]
        UP["User Pool\n(Essentials Tier)"]
        ML["Managed Login\n(Hosted UI)"]
        PTL["Pre-Token\nGeneration λ"]
    end

    subgraph Compute["AWS Compute"]
        AppL["App Lambda\nNode 20 arm64\nShopify app + admin\nLambda Web Adapter"]
        APIGW["API Gateway\nHTTP API\nJWT Authorizer"]
        APIL["API Lambda\nNode 20 arm64\nReport ingestion +\ninvites + presign"]
        WL["Worker Lambda\nSQS consumer\nJira / Linear / Trello"]
    end

    subgraph Storage["Storage"]
        DDB["DynamoDB\nOn-Demand\nSingle Table"]
        S3R["S3\nScreenshots +\nAttachments"]
    end

    subgraph Support["Supporting Services"]
        SQS["SQS + DLQ"]
        SES["SES\nTransactional Email"]
        SSM["SSM\nParameter Store"]
        CW["CloudWatch\nLogs + Alarms"]
        Budget["AWS Budget\n$10 / $25 Alerts"]
    end

    subgraph External["External"]
        Shopify["Shopify Platform\nAPI + Webhooks"]
        Integrations["Jira\nLinear\nTrello"]
    end

    SFB <-->|"HTTPS (widget loads)"| CF
    ADB <-->|"HTTPS (admin UI)"| CF
    CF --> S3W
    CF -->|"Lambda Function URL"| AppL
    SFB <-->|"PKCE popup (OTP login)"| ML
    ML <--> UP
    UP -->|"hook"| PTL
    PTL -->|"read org + role"| DDB
    SFB -->|"JWT-protected calls"| APIGW
    SFB -->|"presigned PUT"| S3R
    APIGW -->|"JWT verify → invoke"| APIL
    APIL --> DDB
    APIL --> SQS
    APIL --> SES
    APIL -->|"read secrets"| SSM
    SQS -->|"trigger"| WL
    WL --> Integrations
    WL --> DDB
    AppL --> DDB
    AppL -->|"create/manage users"| UP
    AppL --> SES
    AppL -->|"read secrets"| SSM
    Shopify <-->|"OAuth + webhooks"| AppL
    AppL --> CW
    APIL --> CW
    WL --> CW
```

### Component responsibilities

| Component | Responsibility |
|---|---|
| **CloudFront** | Single CDN distribution. Serves the widget bundle from S3 and proxies all app traffic to the App Lambda Function URL. Versioned widget paths enable long cache TTLs. |
| **App Lambda** | Runs the full Shopify app (embedded admin + OAuth + webhooks) through the Lambda Web Adapter. arm64, 512 MB, 30 s timeout. Shopify sessions stored in DynamoDB via `@shopify/shopify-app-session-storage-dynamodb`. |
| **API Lambda** | Lightweight ingestion and data API: create report, get presigned upload URL, list/get/update reports, invite tester, manage projects. arm64, 128 MB, 10 s timeout. All routes except public health check and HMAC-verified webhooks require a valid Cognito JWT. |
| **Worker Lambda** | Triggered by SQS. Pushes reports to Jira / Linear / Trello, sends new-report email alerts, handles post-uninstall cleanup. arm64, 128 MB, 60 s timeout. |
| **Pre-Token Generation Lambda** | Runs in Cognito before every token is issued. Reads the user's membership record from DynamoDB and injects custom claims: `custom:orgId`, `custom:role`, `custom:storeIds`. |
| **DynamoDB** | Single on-demand table. Stores all application data and Shopify sessions. 3 GSIs (see §3). TTL enabled on sessions and expired invites. |
| **S3 (screenshots)** | Private bucket. Widget uploads screenshots directly with presigned PUT URLs (5 min expiry). Dashboard reads through short-lived signed GET URLs. Lifecycle: standard → Infrequent Access at 30 days → delete at 180 days (configurable). |
| **S3 (widget CDN)** | Versioned widget bundle files. CloudFront serves them with `Cache-Control: public, max-age=31536000, immutable`. |
| **Cognito Essentials** | All user credentials. Passwordless email OTP + passkeys + email/password. No SMS. SES-backed email sender. `tester`, `developer`, `owner` groups. Two app clients: `agency-dashboard` (Authorization Code + PKCE) and `storefront-widget` (public, short-lived tokens). |
| **SQS + DLQ** | Decouples integration pushes and notifications from API responses. DLQ retains failed messages for 14 days. Consumer Lambda: max 3 retries, 5 min visibility timeout. |
| **SES** | Tester invite emails, Cognito OTP delivery, new-report alerts. Sending domain verified via DNS. Rate limit: dev 200/day, prod scales with sending reputation. |
| **SSM Parameter Store** | Standard tier (free). Stores Shopify API secret, Jira/Linear tokens (SecureString with AWS-managed KMS), Cognito client secret. Never in environment variables at deploy time. |
| **CloudWatch** | Log groups per Lambda, 7-day retention in dev / 30-day in prod. Alarms: API p99 latency > 5 s, error rate > 1%, SQS DLQ depth > 0. |

---

## 2. Request Flows

### 2.1 Shopify App Install

```mermaid
sequenceDiagram
    actor Dev as Developer
    participant Shopify as Shopify
    participant CF as CloudFront
    participant AppL as App Lambda
    participant DDB as DynamoDB
    participant Cognito as Cognito

    Dev->>Shopify: Clicks Install in App Store
    Shopify->>CF: GET /auth/begin?shop=example.myshopify.com
    CF->>AppL: Forward request
    AppL->>AppL: Generate state + nonce, store in session
    AppL->>Shopify: 302 → OAuth consent page
    Dev->>Shopify: Reviews permissions, clicks Install
    Shopify->>CF: GET /auth/callback?code=...&hmac=...&shop=...
    CF->>AppL: Forward request
    AppL->>AppL: Verify HMAC
    AppL->>Shopify: POST /admin/oauth/access_token
    Shopify-->>AppL: { access_token, scope, shop }
    AppL->>DDB: PutItem Store { pk: STORE#{id}, domain, accessTokenRef }
    AppL->>DDB: PutItem DomainLookup { pk: DOMAIN#{domain} → storeId }
    AppL->>DDB: PutItem ShopifySession
    AppL->>Shopify: Register mandatory webhooks (customers/data_request, customers/redact, shop/redact, app/uninstalled)
    AppL->>Cognito: Update storefront-widget client callback URLs (add store domain)
    AppL->>CF: 302 → Shopify embedded admin URL
    CF-->>Dev: Embedded admin loads in Shopify
```

### 2.2 Tester Invite → Cognito Login → Report Submission

```mermaid
sequenceDiagram
    actor Dev as Developer
    actor Tester as Tester
    participant AppL as App Lambda
    participant Cognito as Cognito
    participant DDB as DynamoDB
    participant SES as SES
    participant CF as CloudFront
    participant Widget as Widget (Shadow DOM)
    participant APIGW as API Gateway
    participant APIL as API Lambda
    participant S3 as S3

    Note over Dev,SES: Part A — Invite
    Dev->>AppL: POST /api/invites { email, projectId, storeId }
    AppL->>AppL: Verify Shopify session token (JWT)
    AppL->>Cognito: AdminGetUser or AdminCreateUser (email)
    AppL->>Cognito: AdminAddUserToGroup(tester)
    AppL->>DDB: PutItem TesterInvite { token, email, projectId, storeId, ttl }
    AppL->>SES: Send invite email → https://store.myshopify.com/?lqa=1&token={invite_token}
    SES-->>Tester: Invite email

    Note over Tester,Widget: Part B — Storefront Login
    Tester->>CF: GET /? lqa=1&token={invite_token}
    CF-->>Tester: Shopify storefront HTML (theme embed block injected loader snippet)
    Tester->>CF: GET /cdn/widget.js (versioned, cached)
    CF-->>Tester: widget bundle (~30 KB gzip)
    Widget->>Widget: Check sessionStorage for existing Cognito tokens
    Widget->>Cognito: Open Managed Login popup (PKCE: code_challenge, state)
    Cognito-->>Tester: Email OTP form
    Tester->>Cognito: Enter one-time code
    Cognito->>Cognito: Pre-Token Generation Lambda adds orgId, role, storeIds claims
    Cognito-->>Widget: auth code (popup postMessage)
    Widget->>Cognito: POST /oauth2/token (code + code_verifier, PKCE exchange)
    Cognito-->>Widget: { access_token, id_token, refresh_token }
    Widget->>Widget: Store tokens in memory + sessionStorage

    Note over Tester,S3: Part C — Report Submission
    Tester->>Widget: Clicks bug bubble, writes message
    Widget->>Widget: Capture screenshot (modern-screenshot / html2canvas)\nMask passwords + sensitive inputs
    Widget->>Widget: Collect context (URL, template, theme ID, cart, customer,\nbrowser/viewport, console errors, failed requests)
    Widget->>APIGW: POST /reports { message, contextJson } + Bearer token
    APIGW->>Cognito: Verify JWT (JWT Authorizer)
    APIGW->>APIL: Invoke Lambda
    APIL->>APIL: Authorize: verify storeId in token claims
    APIL->>DDB: PutItem Report { pk: REPORT#{id}, storeId, projectId, message, context, status: open }
    APIL->>S3: GeneratePresignedUrl (PUT, 5 min TTL)
    APIL-->>Widget: { reportId, uploadUrl }
    Widget->>S3: PUT screenshot directly (presigned URL)
    Widget->>APIGW: PATCH /reports/{reportId}/screenshot { screenshotKey }
    APIGW->>APIL: Invoke Lambda
    APIL->>DDB: UpdateItem Report { screenshotKey }
    Widget-->>Tester: "Report submitted ✓"
```

### 2.3 Push Report to Jira / Linear

```mermaid
sequenceDiagram
    actor Dev as Developer
    participant AppL as App Lambda
    participant SQS as SQS
    participant WL as Worker Lambda
    participant DDB as DynamoDB
    participant SSM as SSM
    participant Ext as Jira / Linear

    Dev->>AppL: POST /api/reports/{reportId}/push { integration: "jira" }
    AppL->>AppL: Verify Shopify session, check plan feature gate
    AppL->>DDB: GetItem Report (verify ownership)
    AppL->>SQS: SendMessage { reportId, integration, storeId }
    AppL-->>Dev: 202 Accepted

    SQS->>WL: Trigger (batch size 1)
    WL->>DDB: GetItem Report (full context)
    WL->>DDB: GetItem Integration { pk: STORE#{storeId}, sk: INTEGRATION#jira }
    WL->>SSM: GetParameter /launchqa/{env}/integrations/jira/{storeId}/token
    SSM-->>WL: Jira API token (SecureString decrypted)
    WL->>Ext: POST /rest/api/3/issue (title, description, context, screenshot URL)
    Ext-->>WL: { issueKey: "PROJ-42", issueUrl: "..." }
    WL->>DDB: UpdateItem Report { externalIssueKey, externalIssueUrl, status: in_progress }
    Note over WL: On failure: SQS visibility timeout expires → retry (max 3×) → DLQ
```

### 2.4 Agency Account Linking

```mermaid
sequenceDiagram
    actor Dev as Developer
    participant AppL as App Lambda
    participant Cognito as Cognito
    participant DDB as DynamoDB

    Dev->>AppL: Click "Connect Agency Account" in embedded admin
    AppL-->>Dev: Open Cognito Managed Login popup\n(agency-dashboard client, PKCE)
    Dev->>Cognito: Sign in (email/password, passkey, or OTP)
    Cognito->>Cognito: Pre-Token Lambda adds orgId, role claims
    Cognito-->>Dev: auth code (popup postMessage)
    Dev->>AppL: POST /api/link-agency { code, codeVerifier, shopDomain }
    AppL->>Cognito: POST /oauth2/token (PKCE exchange, agency-dashboard client)
    Cognito-->>AppL: { access_token, id_token }
    AppL->>AppL: Verify token; extract sub, orgId
    AppL->>DDB: PutItem StoreLink { pk: SHOPLINK#{shopDomain}, sk: ORG#{orgId}, cognitoSub }
    AppL->>DDB: UpdateItem Store { orgId } (associate store with org)
    AppL-->>Dev: { success: true, orgName }
    Note over Dev,DDB: Agency dashboard can now list this store under the org
```

---

## 3. DynamoDB Design

### 3.1 Access Patterns

| # | Pattern | Operation | Key / Index |
|---|---|---|---|
| 1 | Get store by Shopify domain (OAuth install, webhooks, loader) | GetItem | `pk=DOMAIN#{shopDomain}` |
| 2 | Get Shopify session by session ID | GetItem | `pk=SESSION#{sessionId}` |
| 3 | Get org metadata | GetItem | `pk=ORG#{orgId}, sk=#META` |
| 4 | List members of an org | Query | `pk=ORG#{orgId}, sk begins_with MEMBER#` |
| 5 | Get specific member (authorization check) | GetItem | `pk=ORG#{orgId}, sk=MEMBER#{cognitoSub}` |
| 6 | List stores belonging to an org | Query GSI1 | `gsi1pk=ORG#{orgId}, gsi1sk begins_with STORE#` |
| 7 | Get store metadata | GetItem | `pk=STORE#{storeId}, sk=#META` |
| 8 | List projects for a store | Query GSI1 | `gsi1pk=STORE#{storeId}, gsi1sk begins_with PROJECT#` |
| 9 | Get project metadata | GetItem | `pk=PROJECT#{projectId}, sk=#META` |
| 10 | List reports for a store, sorted newest-first | Query GSI1 | `gsi1pk=STORE#{storeId}`, range on `gsi1sk` (descending) |
| 11 | List reports for a store filtered by status | Query GSI1 | `gsi1pk=STORE#{storeId}, gsi1sk begins_with {STATUS}#` |
| 12 | List reports for a project, sorted newest-first | Query GSI2 | `gsi2pk=PROJECT#{projectId}`, range on `gsi2sk` (descending) |
| 13 | Get report detail | GetItem | `pk=REPORT#{reportId}, sk=#META` |
| 14 | List comments on a report | Query | `pk=REPORT#{reportId}, sk begins_with COMMENT#` |
| 15 | Get tester invite by token (tester opens link) | GetItem | `pk=INVITE#{token}, sk=#META` |
| 16 | List pending invites for a store | Query GSI1 | `gsi1pk=STORE#{storeId}, gsi1sk begins_with INVITE#` |
| 17 | Look up invites by tester email (avoid duplicate users) | Query GSI3 | `gsi3pk=EMAIL#{email}` |
| 18 | Get store link (shopDomain → orgId) | Query | `pk=SHOPLINK#{shopDomain}` |
| 19 | Get integration connection (Jira/Linear config) | GetItem | `pk=STORE#{storeId}, sk=INTEGRATION#{type}` |
| 20 | Pre-Token Lambda: get user membership for custom claims | GetItem | Cognito sub used to look up Member item via transact (see §3.3) |

### 3.2 Key Schema

**Table name:** `launchqa-{env}`  
**Billing mode:** PAY_PER_REQUEST  
**TTL attribute:** `ttl` (epoch seconds, used on sessions and invites)

| Entity | `pk` | `sk` | `gsi1pk` | `gsi1sk` | `gsi2pk` | `gsi2sk` | `gsi3pk` | `gsi3sk` |
|---|---|---|---|---|---|---|---|---|
| **Org** | `ORG#{orgId}` | `#META` | — | — | — | — | — | — |
| **Member** | `ORG#{orgId}` | `MEMBER#{cognitoSub}` | — | — | — | — | — | — |
| **Store** | `STORE#{storeId}` | `#META` | `ORG#{orgId}` | `STORE#{storeId}` | — | — | — | — |
| **DomainLookup** | `DOMAIN#{shopDomain}` | `#META` | — | — | — | — | — | — |
| **ShopifySession** | `SESSION#{sessionId}` | `#META` | — | — | — | — | — | — |
| **Project** | `PROJECT#{projectId}` | `#META` | `STORE#{storeId}` | `PROJECT#{projectId}` | — | — | — | — |
| **Report** | `REPORT#{reportId}` | `#META` | `STORE#{storeId}` | `{STATUS}#{createdAt}` | `PROJECT#{projectId}` | `{createdAt}` | — | — |
| **Comment** | `REPORT#{reportId}` | `COMMENT#{createdAt}#{commentId}` | — | — | — | — | — | — |
| **TesterInvite** | `INVITE#{token}` | `#META` | `STORE#{storeId}` | `INVITE#{token}` | — | — | `EMAIL#{email}` | `INVITE#{token}` |
| **StoreLink** | `SHOPLINK#{shopDomain}` | `ORG#{orgId}` | — | — | — | — | — | — |
| **Integration** | `STORE#{storeId}` | `INTEGRATION#{type}` | — | — | — | — | — | — |

**`gsi1sk` values by entity type (all sortable):**

- Store → `STORE#{storeId}` — prefix filters stores from other entity types in GSI1
- Project → `PROJECT#{projectId}`
- Report → `{STATUS}#{ISO-8601 createdAt}` e.g. `OPEN#2026-11-29T14:00:00Z` — prefix on status filters by status; ISO timestamp enables range scans newest-first (lexicographic)
- TesterInvite → `INVITE#{token}`

This means a single GSI1 query on `gsi1pk=STORE#{storeId}` can return all entity types for a store; the `begins_with` condition on `gsi1sk` narrows to just reports of a given status, just projects, or just invites.

### 3.3 GSI Summary

| GSI | Partition Key | Sort Key | Projection | Queries |
|---|---|---|---|---|
| **GSI1** | `gsi1pk` | `gsi1sk` | ALL | Stores-by-org; projects-by-store; reports-by-store+status+date; invites-by-store |
| **GSI2** | `gsi2pk` | `gsi2sk` | ALL | Reports-by-project+date |
| **GSI3** | `gsi3pk` | `gsi3sk` | KEYS_ONLY | Invites-by-email (existence check only; full item fetched separately) |

> **Note on GSI3:** KEYS_ONLY is sufficient — the Pre-Token Lambda only needs the `pk` of the invite to do a follow-up GetItem for the full record. This saves read costs on what will be an infrequent access pattern.

### 3.4 Notable Design Choices

**Pre-Token Lambda lookup:** The Lambda receives the user's Cognito `sub`. We store a reverse-index item `pk=COGNITO_USER#{sub}` → orgId + role so the Lambda can do a single GetItem without scanning. This item is written when a user is created or added to an org.

**Shopify session storage:** `@shopify/shopify-app-session-storage-dynamodb` creates its own items in the same table using its own key schema. We prefix our entities to avoid collisions. Sessions get a `ttl` set to `accessToken.expiresAt`.

**Composite sort key for reports:** `{STATUS}#{ISO-8601}` enables both equality prefix (`begins_with(gsi1sk, "OPEN#")`) and time-range scans. Status values are uppercase to sort predictably. When a report's status changes, the item is re-written with the new `gsi1sk` value (DynamoDB UpdateItem).

**TTL:** Set on ShopifySession (accessToken expiry), TesterInvite (7-day expiry), and optionally on Report items in a future cleanup policy.

---

## 4. Monthly AWS Cost Estimate

> All prices are US East (us-east-1) as of late 2025. Verify current pricing at console.aws.amazon.com/cost-management before deploying. Free-tier amounts shown are the always-free tier unless noted.

### Level 1 — Idle dev (no real users, occasional deploys)

| Service | Usage | Free Tier | Cost |
|---|---|---|---|
| Cognito Essentials | 0 MAU | 10,000 MAU/mo free | $0.00 |
| Lambda | ~1,000 invocations/mo (CI/test traffic) | 1M req + 400K GB-sec/mo | $0.00 |
| API Gateway HTTP API | ~1,000 requests/mo | — | $0.00 |
| DynamoDB on-demand | ~5K WRU + 25K RRU | 25 GB storage free | $0.01 |
| S3 (widget + screenshots) | ~100 MB | 5 GB free (12 mo) | $0.00 |
| CloudFront | ~1 GB transfer | 1 TB transfer/mo free | $0.00 |
| SES | ~20 emails (test invites) | 62K emails/mo (from Lambda) | $0.00 |
| SQS | ~100 messages | 1M req/mo free | $0.00 |
| CloudWatch Logs | ~0.1 GB ingested | — | $0.05 |
| SSM Parameter Store | Standard params | Standard tier free | $0.00 |
| AWS Budget (2 budgets) | 2 budgets | First 2 free | $0.00 |
| **Total** | | | **~$0.05–$0.10/mo** |

### Level 2 — 10 stores (~50 testers, light UAT activity)

Assumptions: 50 Cognito MAU; 2,000 reports/month; 10,000 API calls; 2 GB screenshots; 500 emails; 20 GB CloudFront transfer.

| Service | Usage | Free Tier Applied | Cost |
|---|---|---|---|
| Cognito Essentials | 50 MAU | 10,000 free | $0.00 |
| Lambda | ~15K invocations, ~500 GB-sec | 1M req + 400K GB-sec | $0.00 |
| API Gateway HTTP API | 10,000 requests | — | $0.01 |
| DynamoDB on-demand | ~15K WRU + 60K RRU | 25 GB storage free | $0.03 |
| S3 storage | 2 GB screenshots | — | $0.05 |
| S3 operations | 2K PUT + 15K GET | — | $0.02 |
| CloudFront | 20 GB transfer, 500K requests | 1 TB + 10M req free | $0.00 |
| SES | 500 emails | 62K free (from Lambda) | $0.00 |
| SQS | ~2K messages (integrations) | 1M free | $0.00 |
| CloudWatch Logs | ~0.5 GB ingested, ~0.5 GB stored | — | $0.27 |
| SSM | Standard params | Free | $0.00 |
| **Total** | | | **~$0.40–$0.60/mo** |

### Level 3 — 100 stores (~500 testers, moderate usage)

Assumptions: 500 Cognito MAU; 20,000 reports/month; 150,000 API calls; 15 GB screenshots accumulated (steady-state with 180-day lifecycle); 2,000 emails; 150 GB CloudFront transfer.

| Service | Usage | Free Tier Applied | Cost |
|---|---|---|---|
| Cognito Essentials | 500 MAU | 10,000 free | $0.00 |
| Lambda | ~170K invocations, ~8K GB-sec | 1M req + 400K GB-sec | $0.00 |
| API Gateway HTTP API | 150K requests | — | $0.15 |
| DynamoDB on-demand | ~100K WRU + 500K RRU | 25 GB storage free | $0.25 |
| S3 storage | 5 GB standard + 10 GB IA | — | $0.24 |
| S3 operations | 20K PUT + 150K GET | — | $0.16 |
| CloudFront | 150 GB transfer, 5M requests | 1 TB + 10M req free | $0.00 |
| SES | 2,000 emails | 62K free (from Lambda) | $0.00 |
| SQS | ~20K messages | 1M free | $0.00 |
| CloudWatch Logs | ~3 GB ingested, ~3 GB stored (30-day prod) | — | $1.59 |
| SSM | Standard params | Free | $0.00 |
| **Total** | | | **~$2.40–$3.00/mo** |

### Cost growth notes

- **Primary scaling lever:** CloudWatch log ingestion ($0.50/GB) and S3 storage. At 1,000 stores the logs will likely hit $5–10/mo before anything else. Use structured logging and filter noisy Lambda output early.
- **Cognito free tier (Essentials):** The 10,000 MAU/month free tier covers Phase 1 completely. The first paid tier kicks in around 10K+ MAU at ~$0.015/MAU — roughly $0 until the product has meaningful traction. ⚠️ **Verify current Cognito Essentials pricing** at the AWS pricing page; AWS revised Cognito tiers in late 2024 and prices may have changed.
- **DynamoDB:** On-demand is favorable at low but spiky traffic. Watch for hot partitions on `STORE#{high-traffic-storeId}`. If a single store generates > ~1,000 writes/second, consider per-store rate limiting in the API layer rather than switching to provisioned.
- **Lambda stays free well past 100 stores** at typical UAT usage patterns. It won't appear on the bill until invocations exceed 1M/month or compute exceeds 400K GB-sec.
- **Never scan DynamoDB.** Every access pattern uses a targeted Query or GetItem. A full-table scan on even a moderate table will spike costs and latency instantly.
- **Budget alerts** at $10 and $25/month catch runaway costs early. At the usage levels above, hitting $10 would require roughly 300–400 active stores.

---

## 5. Upgrade Path Triggers (ADR-001)

These are architectural decisions to make **in the future** when specific thresholds are crossed. Do not build any of these in Phase 1.

| Trigger | Upgrade | Signal |
|---|---|---|
| Complex reporting queries (full-text search, multi-field filters, aggregations, cross-store analytics) | **DynamoDB → Aurora Serverless v2 (Postgres)** via event-sourced projection | DynamoDB query patterns become too convoluted, or business requires SQL-style reporting |
| Cold start latency > 2–3 s consistently, or jobs running > 5 min (screenshot processing at scale, large data exports) | **Lambda → Fargate** (task-based, scale-to-zero via ECS capacity providers) | p95 cold start > 2s in prod metrics, or timeout errors on worker Lambda |
| Public launch / high-value attack surface / compliance requirements | **WAF** in front of CloudFront | First enterprise customer contract, PCI scope, or first significant abuse incident |
| Threat protection: compromised credential detection, adaptive authentication, bot-based sign-up | **Cognito Essentials → Plus tier** | Owner-tier users only (~$0.015/MAU extra); defer until a credential stuffing incident occurs |
| Shopify review performance requirement fails or multiple stores report storefront slowdowns | **Widget bundle > 30 KB gzip or LCP regression** | Add Partytown or native lazy-loading boundary around widget initialization |

---

*Next step: review this document, then proceed to Step 2a — monorepo scaffolding.*

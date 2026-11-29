# LaunchQA

A developer toolkit for Shopify agencies and freelancers. Testers report bugs directly from the storefront; developers get a debug overlay. Everything runs serverless on AWS.

## Quick start

### Prerequisites

- Node ≥ 20
- pnpm ≥ 10 (`npm i -g pnpm`)
- AWS CLI configured for the dev account
- Shopify CLI (`npm i -g @shopify/cli`)
- CDK bootstrapped in your dev account: `npx cdk bootstrap aws://ACCOUNT/us-east-1`

### Local setup

```bash
cp .env.example .env        # fill in Shopify API key/secret + AWS details
pnpm install
pnpm typecheck              # verify TypeScript across all packages
pnpm test                   # run Vitest unit tests
```

### Shopify app dev (tunnel)

```bash
cd apps/shopify-app
pnpm dev                    # starts ngrok/Cloudflare tunnel via Shopify CLI
```

### CDK (infra)

```bash
# Preview changes against the dev account
pnpm --filter @launchqa/infra diff:dev

# Deploy to dev (requires AWS credentials with CDK deploy permissions)
pnpm --filter @launchqa/infra deploy:dev
```

### Cognito (local testing)

The dev Cognito user pool is a real AWS resource (no local emulator). Testers and developers authenticate against `COGNITO_USER_POOL_ID` from `.env`. To create a test tester user:

```bash
aws cognito-idp admin-create-user \
  --user-pool-id $COGNITO_USER_POOL_ID \
  --username tester@example.com \
  --desired-delivery-mediums EMAIL
```

### DynamoDB (local)

Point `DYNAMODB_ENDPOINT=http://localhost:4566` in `.env` and run LocalStack:

```bash
docker run --rm -p 4566:4566 localstack/localstack
```

Or leave the endpoint unset to use the real dev DynamoDB table.

## Repo structure

```
apps/
  shopify-app/          Shopify embedded app + server (Lambda, Remix)
  agency-dashboard/     Standalone agency dashboard (Phase 1 scaffold)
extensions/
  theme-embed/          Shopify theme app extension (Shopify CLI)
packages/
  core/                 Shared types, zod schemas, brand config, auth helpers
  api/                  Lambda handlers (ingestion, reports, invites, workers)
  db/                   DynamoDB table definition + access-pattern helpers
  platform/             ShopifyAdapter + BigCommerceAdapter stub
  widget/               Storefront bug bubble + debug overlay (~30 KB gzip)
infra/                  AWS CDK v2 stacks (dev + prod)
docs/                   Architecture, auth, scopes, ADRs, runbooks
```

## CI / CD

GitHub Actions (`.github/workflows/ci.yml`):

- **On pull request:** lint → typecheck → test → CDK diff (dev, informational)
- **On push to main:** same checks → deploy to dev (auto) → deploy to prod (manual approval)

Requires GitHub secrets:
- `AWS_DEPLOY_ROLE_ARN_DEV` — IAM role ARN for OIDC-based dev deploys
- `AWS_DEPLOY_ROLE_ARN_PROD` — IAM role ARN for OIDC-based prod deploys

Configure the `prod` environment in **GitHub → Settings → Environments** with required reviewers to gate prod deploys.

## Never commit

Secrets, `.env`, or any AWS credentials. All production config lives in SSM Parameter Store.

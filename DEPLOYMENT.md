# Cloudflare Workers Deployment & Rollback Guide

This guide covers automated CI/CD deployment, least-privilege Cloudflare setup, custom domain routing, live smoke verification, and production rollback for the hosted `german-open-data-mcp` Cloudflare Worker (`src/worker.ts`, configured in `wrangler.jsonc`).

## CI/CD Architecture Overview

Two GitHub Actions workflows work together with least-privilege permissions (`permissions: { contents: read }`):

1. **PR & Branch Quality Gate (`.github/workflows/ci.yml`)**
   - **Triggers:** `pull_request` targeting `main`, `push` to `main`, and reusable `workflow_call`.
   - **Concurrency:** Cancels superseded in-progress runs on non-`main` pull requests, and never cancels runs on `main`.
   - **Credentials:** Requires **zero** GitHub secrets, so fork pull requests and reusable `workflow_call` callers execute safely.
   - **Checks (Node.js 20 & 22 matrix on `ubuntu-latest` with npm cache):**
     1. `npm ci`
     2. `npm run format:check`
     3. `npm run lint` (includes ESLint Web-Standard runtime boundary rules)
     4. `npm run typecheck` (both `tsconfig.worker.json` and `tsconfig.node.json`)
     5. `npm run test:coverage` (enforces `>= 85%` line coverage across `src/core/**` and `src/packs/**`)
     6. `npm run build` followed by verifying `dist/cli.js` starts with `#!/usr/bin/env node`
     7. `npx wrangler deploy --dry-run` (runs on the Node.js 22 leg, as required by Wrangler v4; verifies the Worker bundle builds with zero Node-polyfill issues)
   - Standalone pull requests also run an advisory `pr-hygiene` job checking diff size and PR/commit descriptions.

2. **Automated Cloudflare Workers CD (`.github/workflows/deploy-cloudflare.yml`)**
   - **Triggers:** `push` to `main` and manual `workflow_dispatch` (with an optional `worker_url` input override).
   - **Concurrency:** Serialized under `group: deploy-cloudflare-production` with `cancel-in-progress: false` so overlapping merges queue cleanly and never race or leave an older build live.
   - **Pipeline order:**
     1. Calls `./.github/workflows/ci.yml` via `workflow_call` (no secrets forwarded) as a mandatory `quality` gate before any deploy.
     2. Fails fast if `CLOUDFLARE_API_TOKEN` or `CLOUDFLARE_ACCOUNT_ID` is missing or blank.
     3. Sets up Node.js 22, installs dependencies (`npm ci`), and validates any explicit `worker_url` / `WORKER_URL` override before deploying (`npx --no-install tsx scripts/resolve-worker-url.ts --validate-overrides`).
     4. Deploys the Worker via `cloudflare/wrangler-action@v3` using only `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
     5. Resolves the live `https://` Worker base URL (`scripts/resolve-worker-url.ts`) and runs post-deploy live smoke verification (`npm run smoke:worker -- --url "$SMOKE_TARGET_URL"`).

---

## One-Time Cloudflare & GitHub Actions Setup

### 1. Locate Your Cloudflare Account ID

1. Sign in to the [Cloudflare Dashboard](https://dash.cloudflare.com/).
2. Open **Workers & Pages -> Overview** and copy the 32-character **Account ID** from the right sidebar (or run `npx wrangler whoami` locally after `npx wrangler login`).
3. If this is a new Cloudflare account and you plan to use the default `workers.dev` URL, register your subdomain under **Workers & Pages -> Overview -> Your subdomain**.

### 2. Create a Least-Privilege Scoped Cloudflare API Token

> **Never use your Cloudflare Global API Key.** Global API Keys grant unrestricted access across your entire Cloudflare account and cannot be scoped or rotated per workflow. Always create a dedicated, scoped API token.

1. In the Cloudflare Dashboard, go to **My Profile -> API Tokens -> Create Token**.
2. Start from the **Edit Cloudflare Workers** template (or choose **Create Custom Token**) and grant only the minimum permissions needed:
   - `Account` -> `Workers Scripts` -> `Edit`
   - `Account` -> `Account Settings` -> `Read`
   - _(Optional, only if managing custom routes via Wrangler instead of the dashboard)_ `Zone` -> `Workers Routes` -> `Edit`
3. Under **Account Resources**, restrict the token to your single target Cloudflare account (and restrict **Zone Resources** to your specific domain if you added zone permissions).
4. Create the token and copy it once—you will store it in GitHub Actions secrets next.

### 3. Configure GitHub Actions Secrets and Variables

In your GitHub repository, open **Settings -> Secrets and variables -> Actions**:

1. Under the **Secrets** tab, add two repository secrets:
   - `CLOUDFLARE_API_TOKEN` _(required)_: the scoped Cloudflare API token created above.
   - `CLOUDFLARE_ACCOUNT_ID` _(required)_: your 32-character Cloudflare Account ID.
2. Under the **Variables** tab, optionally add one repository variable:
   - `WORKER_URL` _(optional)_: your custom `https://` Worker base URL (for example, `https://mcp.example.com`). Omit this variable to use the default `workers.dev` URL automatically.

| Setting Name            | Location  | Required | Purpose                                                        |
| ----------------------- | --------- | -------- | -------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | Secrets   | Yes      | Scoped Cloudflare Workers edit token for `wrangler-action@v3`  |
| `CLOUDFLARE_ACCOUNT_ID` | Secrets   | Yes      | Target Cloudflare account ID for `wrangler-action@v3`          |
| `WORKER_URL`            | Variables | No       | Custom `https://` Worker base URL for post-deploy smoke checks |

---

## Zero-Server-Key Security Policy

**Never configure `TANKERKOENIG_API_KEY`, `BUNDESTAG_DIP_API_KEY`, or `LOBBYREGISTER_API_KEY` as Cloudflare Worker secrets/variables or GitHub Actions deployment secrets.**

- The hosted Cloudflare Worker exposes strictly the **16 zero-key tools** by default.
- Remote callers who want any of the 3 optional keyed tools (`de_fuel_prices`, `de_bundestag_bills`, `de_lobbyregister`) supply their own personal keys per request via HTTP headers:
  - `X-Tankerkoenig-Api-Key` -> `de_fuel_prices`
  - `X-Bundestag-Dip-Api-Key` -> `de_bundestag_bills`
  - `X-Lobbyregister-Api-Key` -> `de_lobbyregister`
- Defense in depth: `src/worker.ts` ignores Worker `env` bindings for MCP tool registration, `.github/workflows/deploy-cloudflare.yml` passes zero `secrets` to `cloudflare/wrangler-action@v3`, and the post-deploy smoke verifier fails the deployment if any keyed tool appears in unauthenticated `tools/list`.

---

## `workers.dev` Default & Custom Domain Setup

### Target URL Precedence

`.github/workflows/deploy-cloudflare.yml` resolves the post-deploy smoke verification target URL via `scripts/resolve-worker-url.ts` in strict order:

1. Manual `workflow_dispatch` input `worker_url` (highest precedence)
2. GitHub Actions repository variable `WORKER_URL`
3. `cloudflare/wrangler-action@v3` `deployment-url` output (default `workers.dev` URL)

The resolved value must be a valid `https://` base URL without query parameters, hash fragments, or embedded credentials (trailing slashes are trimmed automatically). If no valid URL can be resolved, the workflow fails rather than skipping smoke verification.

### Default `workers.dev` Setup

Leave `WORKER_URL` unset. On deployment, Wrangler publishes to `https://german-open-data-mcp.<your-subdomain>.workers.dev`, emits it as `deployment-url`, and the workflow runs live smoke verification against that URL automatically.

### Attaching a Custom Domain

1. In the Cloudflare Dashboard, open **Workers & Pages -> `german-open-data-mcp` -> Settings -> Domains & Routes -> Add -> Custom Domain**.
2. Enter your hostname (for example, `mcp.example.com`) on a DNS zone managed by the same Cloudflare account. Cloudflare automatically creates the DNS record and provisions TLS.
3. In GitHub (**Settings -> Secrets and variables -> Actions -> Variables**), set `WORKER_URL` to the base URL only:
   ```text
   https://mcp.example.com
   ```
   Do **not** append `/mcp` or `/healthz` to `WORKER_URL`.
4. Point MCP clients at `https://mcp.example.com/mcp`. Subsequent deployments validate `WORKER_URL` before deploying and run post-deploy smoke checks against `https://mcp.example.com/healthz` and `https://mcp.example.com/mcp`.

---

## Manual Dispatch, Local Smoke Testing & Protocol Verification

### Trigger a Manual Deployment (`workflow_dispatch`)

Use manual dispatch to re-deploy or re-verify production without pushing a commit:

- **GitHub UI:** Open **Actions -> Deploy Cloudflare Worker -> Run workflow**, choose `main`, and optionally provide a `worker_url` override (`https://...`).
- **GitHub CLI (`gh`):**
  ```bash
  # Deploy main using WORKER_URL (or Wrangler's workers.dev fallback)
  gh workflow run deploy-cloudflare.yml --ref main

  # Deploy main and override the post-deploy smoke check target URL
  gh workflow run deploy-cloudflare.yml --ref main -f worker_url=https://mcp.example.com
  ```

### Run the Smoke Verifier CLI Locally

The same verifier executed by CD (`npm run smoke:worker`, backed by `scripts/smoke-worker.ts`) can run locally against either `wrangler dev` or a live production Worker:

```bash
# Against local wrangler dev (start in another terminal with: npm run dev:worker)
npm run smoke:worker -- --url http://127.0.0.1:8787

# Against a live production Worker URL
npm run smoke:worker -- --url https://german-open-data-mcp.<your-subdomain>.workers.dev

# Or using the WORKER_URL environment variable
WORKER_URL=https://mcp.example.com npm run smoke:worker
```

Supported CLI options: `--url <url>`, `--max-attempts <n>` (default `4`), `--retry-delay-ms <ms>` (default `2000`), `--timeout-ms <ms>` (default `10000`), and `-h` / `--help`.

The verifier intentionally makes **zero** calls to upstream German/EU APIs so third-party outages do not break deployments. It checks:

1. `GET /healthz` returns HTTP `200`, JSON, `status: "ok"`, `runtime: "cloudflare-workers"`, and `defaultTools: 16`.
2. Unauthenticated `POST /mcp` (`initialize`) succeeds with `result.serverInfo.name === "german-open-data-mcp"` and `result.capabilities.tools` defined.
3. Unauthenticated `POST /mcp` (`tools/list`) returns strictly `16` unique tools and zero keyed tools (`de_fuel_prices`, `de_bundestag_bills`, `de_lobbyregister`).

### Manual `curl` Verification

Replace `https://german-open-data-mcp.<your-subdomain>.workers.dev` with your Worker base URL (or custom domain):

**1. Check liveness (`GET /healthz`):**

```bash
curl -fsS \
  -H "Accept: application/json" \
  https://german-open-data-mcp.<your-subdomain>.workers.dev/healthz
```

Expected response (`200 OK`):

```json
{
  "status": "ok",
  "runtime": "cloudflare-workers",
  "version": "0.1.0",
  "defaultTools": 16
}
```

**2. Verify stateless MCP handshake (`POST /mcp` `initialize`):**

```bash
curl -fsS -X POST \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl-check","version":"1.0.0"}}}' \
  https://german-open-data-mcp.<your-subdomain>.workers.dev/mcp
```

**3. Verify unauthenticated zero-key tool list (`POST /mcp` `tools/list`):**

```bash
curl -fsS -X POST \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' \
  https://german-open-data-mcp.<your-subdomain>.workers.dev/mcp
```

> **Why `Accept: application/json, text/event-stream` is mandatory:** The Worker's stateless `WebStandardStreamableHTTPServerTransport` implements the MCP Streamable HTTP specification, which requires clients to advertise both `application/json` and `text/event-stream`. Sending only `Accept: application/json` (or omitting `text/event-stream`) causes `POST /mcp` to return HTTP `406 Not Acceptable`.

---

## Production Rollback Runbook

If a deployment causes live errors or fails post-deploy smoke verification, restore the previous working version immediately:

1. **Authenticate Wrangler** (if not already logged in locally):

   ```bash
   npx wrangler login
   ```

   _(Alternatively, export `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in your shell.)_

2. **List recent deployments and locate the last known-good Version ID:**

   ```bash
   npx wrangler deployments list
   ```

3. **Roll back production immediately:**

   ```bash
   # Roll back to the immediately preceding deployment (interactive prompt; add -y to skip prompt)
   npx wrangler rollback -m "Revert faulty production release"

   # Or roll back to a specific Version ID from `wrangler deployments list`
   npx wrangler rollback <version-id> -m "Rollback to known-good version"
   ```

4. **Confirm recovery against production using the live smoke verifier:**

   ```bash
   npm run smoke:worker -- --url https://german-open-data-mcp.<your-subdomain>.workers.dev
   ```

   _(Use your custom `WORKER_URL` if configured.)_

5. **Revert the offending commit on `main`** so future pushes do not re-introduce the broken release:
   ```bash
   git checkout main && git pull origin main
   git revert <bad-commit-sha>
   git push origin main
   ```
   If branch protection on `main` requires pull requests, commit the `git revert` on a branch and merge a revert PR—merging to `main` automatically runs CI, deploys the reverted build, and verifies it live.

---

## Troubleshooting

| Symptom / Error                                                          | Likely Cause                                                                                                                                                                                                 | Fix                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Missing required GitHub Actions secret(s): CLOUDFLARE_...`              | `CLOUDFLARE_API_TOKEN` or `CLOUDFLARE_ACCOUNT_ID` is unset or blank in repository secrets.                                                                                                                   | Add both secrets under **Settings -> Secrets and variables -> Actions -> Secrets** and re-run the workflow.                                                                                                                                                                     |
| Wrangler deploy fails with HTTP `403` / `Authentication error`           | Scoped token lacks `Workers Scripts: Edit`, is scoped to the wrong account, or `ACCOUNT_ID` mismatches.                                                                                                      | Verify `CLOUDFLARE_ACCOUNT_ID` matches the target account and recreate the scoped token with `Account: Workers Scripts: Edit` and `Account: Account Settings: Read` (never a Global API Key).                                                                                   |
| Deploy fails or emits no `deployment-url` on first deploy                | The Cloudflare account does not have a `workers.dev` subdomain registered yet.                                                                                                                               | Register a subdomain under **Workers & Pages -> Overview -> Your subdomain**, or bind a custom domain and set the `WORKER_URL` repository variable.                                                                                                                             |
| `Validate explicit Worker URL overrides` fails before deploy             | `worker_url` input or `WORKER_URL` variable is not a valid `https://` base URL (wrong scheme, missing host, query string, `#fragment`, whitespace, backslashes/control characters, or embedded credentials). | Use a plain `https://` URL without query strings, `#fragments`, whitespace, backslashes/control characters, or credentials (for example, `https://mcp.example.com`).                                                                                                            |
| Manual `curl` to `POST /mcp` returns HTTP `406 Not Acceptable`           | Request is missing `text/event-stream` in the `Accept` header.                                                                                                                                               | Send both `-H "Content-Type: application/json"` and `-H "Accept: application/json, text/event-stream"`.                                                                                                                                                                         |
| Post-deploy `smoke:worker` fails (`healthz`, `initialize`, `tools/list`) | Accidental `/mcp` suffix on `WORKER_URL` or `worker_url` (causes `HTTP 404` on `.../mcp/healthz`), Worker runtime error, route regression, edge propagation delay, or unexpected tool count/keyed leak.      | Read the structured `check`, `url`, `httpStatus`, `attempts`, and `reason` lines in the workflow log; if `url` ends in `/mcp/healthz` (`HTTP 404`), remove `/mcp` from `WORKER_URL`/`worker_url`, otherwise inspect live logs with `npx wrangler tail` and roll back if needed. |

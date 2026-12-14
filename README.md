# pc-bridge

Minimal shell, async job, and media bridge to your local PC, exposed to cloud AI clients (Gemini, Claude, etc.) through [Executor](https://executor.sh), protected by **Cloudflare Tunnel + Cloudflare Access Managed OAuth + Effect `jose` JWT verification + Executor approval gates**.

## Architecture

- **`packages/daemon`** — Local Effect v4 HTTP API server (`127.0.0.1:4891`) built with `effect/http-api`, `effect/jose` (`Jwks.layerRemote` + `Jwt.verifyWithKeySet`), `effect/process/ChildProcess`, `effect/FileSystem`, `effect/http/Mime`, `effect/encoding/Base64`, and `@effect/platform-bun`.
- **`apps/executor`** — Executor app using `oauth2({ discover: "https://pc.ericc.ch" })`, exposing `shell.exec`, `shell.job`, `shell.jobs`, `shell.readMedia`, `shell.health`, a risky-command approval policy, and a FreeHand-inspired `skills/pc/SKILL.md`.
- **`alchemy.run.ts`** — Alchemy IaC provisioning the Cloudflare Tunnel, DNS CNAME (`pc.ericc.ch`), Access Policy (owner email), and Access Application with Managed OAuth + Dynamic Client Registration locked to Executor's callback URI.

## Quickstart

### 1. Provision Cloudflare Tunnel & Access OAuth with Alchemy

```bash
bun install
bun run infra:deploy
```

### 2. Configure and start the local daemon & tunnel

Create `~/.config/pc-bridge/daemon.env`:

```bash
PC_BRIDGE_HOST="127.0.0.1"
PC_BRIDGE_PORT="4891"
CF_ACCESS_ISSUER="https://<your-team>.cloudflareaccess.com"
CF_ACCESS_AUD="<accessAud from alchemy deploy>"
CF_ACCESS_EMAIL="<your email>"
```

Create `~/.config/pc-bridge/tunnel.env`:

```bash
CLOUDFLARE_TUNNEL_TOKEN="<tunnelToken from alchemy state read --reveal pc-bridge/prod/output>"
```

Install and enable the user systemd units from `systemd/`.

### 3. Deploy the Executor app & sign in with OAuth

```bash
executor apps create --name "PC Bridge" --files apps/executor
executor apps deploy --app <app-id> --files apps/executor
```

Then connect the **PC Bridge** account in Executor via the one-click **Sign in with Cloudflare Access** OAuth flow.

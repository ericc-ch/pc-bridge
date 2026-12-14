# pc-bridge

Minimal shell, async job, and media bridge to your local PC, exposed to cloud AI clients (Gemini, Claude, etc.) through [Executor](https://executor.sh), protected by **Cloudflare Tunnel + Cloudflare Access Service Token + Bearer auth + Executor approval gates**.

## Architecture

- **`packages/daemon`** — Local Effect v4 HTTP API server (`127.0.0.1:4891`) built with `effect/http-api`, `effect/process/ChildProcess`, `effect/FileSystem`, `effect/http/Mime`, `effect/encoding/Base64`, and `@effect/platform-bun`.
- **`apps/executor`** — Executor app exposing `shell.exec`, `shell.job`, `shell.jobs`, `shell.readMedia`, `shell.health`, a risky-command approval policy, and a FreeHand-inspired `skills/pc/SKILL.md`.
- **`alchemy.run.ts`** — Alchemy IaC provisioning the Cloudflare Tunnel, DNS CNAME (`pc.ericc.ch`), Access Service Token, Access Policy, and Access Application.

## Quickstart

### 1. Provision Cloudflare Tunnel & Access with Alchemy

```bash
bun install
bun run infra:plan
bun run infra:deploy
```

Record the outputs (`url`, `tunnelToken`, `cfAccessClientId`, `cfAccessClientSecret`).

### 2. Start the local daemon & tunnel

Create `~/.config/pc-bridge/daemon.env`:

```bash
PC_BRIDGE_TOKEN="$(openssl rand -hex 32)"
PC_BRIDGE_HOST="127.0.0.1"
PC_BRIDGE_PORT="4891"
```

Create `~/.config/pc-bridge/tunnel.env`:

```bash
CLOUDFLARE_TUNNEL_TOKEN="<tunnelToken from alchemy deploy>"
```

Run locally to test:

```bash
set -a && source ~/.config/pc-bridge/daemon.env && set +a
bun run dev:daemon
```

And in another shell:

```bash
set -a && source ~/.config/pc-bridge/tunnel.env && set +a
cloudflared tunnel run --token "$CLOUDFLARE_TUNNEL_TOKEN"
```

Or install the user systemd units from `systemd/`.

### 3. Deploy the Executor app

```bash
cd apps/executor
executor apps create --name "PC Bridge" --slug pc-bridge
executor apps deploy --app pc-bridge
```

Then connect the **PC Bridge** account in Executor with:
- `baseUrl`: `https://pc.ericc.ch`
- `daemonToken`: your `PC_BRIDGE_TOKEN`
- `cfAccessClientId` / `cfAccessClientSecret`: from `alchemy deploy`

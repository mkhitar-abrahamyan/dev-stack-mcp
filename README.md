# dev-stack-mcp

Local Docker Compose & dev stack orchestrator MCP server designed to keep multi-service workflows fast, safe, and token-budgeted.

## Tools

- `stack_status` — Compact JSON overview of Docker Compose services (running, restarting/crash-looping, unhealthy, stopped, published ports).
- `stack_compose_services` — Parse `docker-compose.yml` offline (no Docker daemon required) to inspect defined services, ports, `depends_on`, `env_file` refs, and healthcheck presence.
- `stack_logs` — Fetch container logs with ANSI stripped, secrets redacted, multiline stack traces grouped, level/grep filtering, and consecutive duplicate collapse.
- `stack_restart` — Restart named compose services with optional readiness polling (`waitHealthy`).
- `stack_env_diff` — Diff `.env` / `.env.local` vs `.env.example` / `example.env.local` (auto-detected, single or paired `api` + `web` dirs) returning **keys only — never secret values**.
- `stack_ports` — Probe localhost TCP ports (`127.0.0.1` / `localhost` / `::1` only) to check listening vs free.
- `stack_health_probe` — Probe localhost HTTP/HTTPS health endpoints (strictly localhost to prevent SSRF) with status code, latency, and redacted response snippet.

## Quick Start (MCP Config)

```json
{
  "mcpServers": {
    "dev-stack": {
      "command": "npx",
      "args": ["-y", "dev-stack-mcp"],
      "env": {
        "DEV_STACK_ROOT": "/path/to/workspace"
      }
    }
  }
}
```

## Diagnostics

```bash
npm run build
node dist/index.js --doctor
```

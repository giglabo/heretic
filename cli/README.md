# heretic-cli

VibeCoder Heretic CLI — manages AI agent profiles, Docker containers, project initialization, and self-updates. Built with [Bun](https://bun.sh/) and TypeScript, compiles to a native executable.

## Requirements

- [Bun](https://bun.sh/) >= 1.2.0
- [Docker](https://www.docker.com/) (for running agents)

## Installation

```bash
cd cli
bun install
```

## CLI Commands

| Command | Description |
|---------|-------------|
| `heretic-cli init` | Interactive setup: GitHub tokens + agent profiles |
| `heretic-cli run <profile>` | Run an agent by profile name |
| `heretic-cli ps` | List running agent containers |
| `heretic-cli stop [name]` | Stop agent container(s) |
| `heretic-cli attach <name>` | Attach to a running agent container |
| `heretic-cli agents list` | List configured agent profiles |
| `heretic-cli agents show <name>` | Show agent profile details |
| `heretic-cli agents edit <name>` | Edit an agent profile |
| `heretic-cli agents validate` | Validate all profiles |
| `heretic-cli agents delete <name>` | Delete agent and associated files |
| `heretic-cli local-init [profile]` | Initialize per-profile local override |
| `heretic-cli local-validate [profile]` | Validate local config(s) |
| `heretic-cli doctor` | Run environment health checks |
| `heretic-cli update` | Check for and install updates |
| `heretic-cli image <subcommand>` | Build/generate agent Docker images (`build`, `generate`, `customize`, `apply`) |
| `heretic-cli mnemoria <subcommand>` | Mnemoria memory server client (alias: `mn`) |

Unknown commands are treated as agent profile names, so `heretic-cli claude` is equivalent to `heretic-cli run claude`.

## Building Agent Images

`heretic-cli image build` generates a Dockerfile and builds an agent image. Use `--combined` to install several agent CLIs in one image (pick one at runtime with `-e AGENT_TYPE=<agent>`), and `--with-*` flags to add language toolchains.

**All agents in one image, with Rust + Python:**

```bash
heretic-cli image build \
  --agent all \
  --combined \
  --with-rust \
  --with-python \
  --name heretic-fat
```

- `--agent all` — all agent CLIs (claude, copilot, opencode, gemini, kilocode)
- `--combined` — single image; select the agent at runtime via `AGENT_TYPE`
- `--with-rust` / `--with-python` — add Rust (`stable`) and Python (`3.13`) toolchains; pin with `--rust-version` / `--python-version`. `--with-rust` auto-enables the C/C++ toolchain (`--with-cpp`: `build-essential` + `pkg-config`) so `rustc` can link its build-scripts

Add `--dry-run` to print the generated Dockerfile without building. Run a specific agent from the combined image:

```bash
docker run -it --rm -e AGENT_TYPE=claude heretic-fat:latest
```

To layer your own customizations (e.g. a C++ toolchain) on a base image, use `heretic-cli image customize` then `heretic-cli image apply`.

## Mnemoria Client (`mnemoria` / `mn`)

`heretic-cli mnemoria` is a thin HTTP client for a running Mnemoria memory server. It handles OIDC authentication (PKCE, device flow, token script, or static token), three output formats (table / JSON / plain), cursor pagination, and 42 subcommands across 13 groups.

```bash
# One-time setup on the host
heretic-cli mnemoria config set server.url https://mnemoria.example
heretic-cli mnemoria config set auth.issuer https://auth.example/realms/mnemoria
heretic-cli mnemoria config login                # PKCE in browser (or device flow on headless)
heretic-cli mnemoria config use-palace acme      # Set default palace

# Quick store / search
heretic-cli mn store "We switched from SQLite to Postgres for the KG"
heretic-cli mn search "why did we change the database"
heretic-cli mn search "auth flow" --content-only | pbcopy

# Structured retrieval
heretic-cli mn get 019524a3
heretic-cli mn list --wing code --all --json | jq '.[] | .id'

# Knowledge graph
heretic-cli mn entity add "Postgres" --type Technology
heretic-cli mn triple add "Mnemoria" "depends_on" "Postgres" --confidence 0.98
heretic-cli mn graph path "Postgres" "Mnemoria"
heretic-cli mn graph neighborhood "Postgres" --depth 2

# Keywords
heretic-cli mn keyword assign deploy-checklist "1. migrate 2. restart 3. verify"
heretic-cli mn keyword get deploy-checklist

# Files + ingest
heretic-cli mn file upload ./diagram.png --keyword architecture
heretic-cli mn ingest ./src --wing code --room backend --extract-entities

# Status + config
heretic-cli mn status
heretic-cli mn config show
heretic-cli mn config profiles
```

**Command groups**: `status`, `config`, `palace`, `wing`, `room`, `store`/`get`/`list`/`delete`, `search`, `entity`, `triple`, `graph`, `keyword`, `file`, `ingest`. See `heretic-cli mn <group> --help` for options.

**Global flags** (work on every command): `-s/--server`, `-p/--profile`, `-P/--palace`, `-j/--json`, `--plain`, `--no-color`, `--ids <short|full>`.

**Configuration lives in** `~/.heretic/mnemoria/`:
- `config.yaml` — server URL, defaults, output preferences
- `auth.yaml` — OAuth tokens (chmod 600)
- `profiles/<name>.yaml` — named connection profiles

**Priority**: CLI flag > `MN_*` env var > `--profile` > `config.yaml` > defaults.

**Environment variables**: `MN_SERVER_URL`, `MN_SERVER_TIMEOUT`, `MN_ACCESS_TOKEN`, `MN_AUTH_MODE`, `MN_DEFAULT_PALACE`, `MN_DEFAULT_LANGUAGE`, `MN_DEFAULT_WING`, `MN_DEFAULT_ROOM`, `MN_OUTPUT`, `MN_CONTAINER`, `MN_AUTH_CALLBACK_PORT`.

**Exit codes**: 0 success, 1 general error, 2 auth failure, 3 connection failure, 130 user cancelled.

### Running inside heretic agent containers

When you `heretic-cli run <agent>`, the runner auto-mounts `~/.heretic/mnemoria/auth.yaml` and `config.yaml` read-only into the container so the in-container CLI inherits your host login without a second auth round-trip. Opt out per profile with:

```yaml
# ~/.heretic/agents/claude.yaml
mnemoria:
  forward_auth: true      # default true — mount host auth.yaml
  forward_config: true    # default true — mount host config.yaml
  auth_port: 19876        # optional — expose port for in-container PKCE callback
```

Inside the container, the auth flow auto-detects its environment (via `MN_CONTAINER=1` and `MN_AUTH_CALLBACK_PORT`) and picks one of three tiers: mounted tokens → forwarded PKCE → device flow.

For full usage details, options, and examples see [Heretic Docs](https://heretic.giglabo.com/docs).

## Development

```bash
bun run dev              # Run CLI in dev mode
bun run dev -- init      # Run with arguments
bun test                 # Run all tests
bun run lint             # ESLint check
bun run format           # Prettier format
```

## Building

```bash
bun run build            # Build for current platform → dist/heretic-cli
bun run build:all        # Cross-platform builds (linux/macos/windows)
```

Platform-specific: `bun run build:linux-x64`, `build:linux-arm64`, `build:macos-x64`, `build:macos-arm64`, `build:windows`.

## Project Structure

```
cli/
├── src/
│   ├── index.ts              # Entry point (pending update check)
│   ├── cli.ts                # Commander.js routing
│   ├── logger.ts             # Pino logger
│   ├── commands/             # CLI commands
│   │   ├── init.ts           # Interactive setup
│   │   ├── run-agent.ts      # Run agent container
│   │   ├── agents.ts         # Agent CRUD subcommands
│   │   ├── ps.ts             # List containers
│   │   ├── stop.ts           # Stop containers
│   │   ├── attach.ts         # Attach to container
│   │   ├── localInit.ts      # Local override scaffolding
│   │   ├── local-validate.ts # Local config validation
│   │   ├── doctor.ts         # Environment health checks
│   │   ├── update.ts         # Self-update
│   │   └── mnemoria/         # Mnemoria memory server client (42 commands)
│   │       ├── index.ts      # createMnemoniaCommand (wires subcommands + global flags)
│   │       ├── client.ts     # MnemoniaClient HTTP layer
│   │       ├── auth.ts       # Token provider, PKCE, device flow, refresh
│   │       ├── config-loader.ts  # ~/.heretic/mnemoria/ YAML I/O
│   │       ├── output.ts     # table/json/plain formatter
│   │       ├── pagination.ts # Cursor pagination + --all
│   │       ├── palace-resolver.ts # Name → UUID with disambiguation
│   │       ├── context.ts    # Shared per-command setup
│   │       ├── errors.ts     # MnemoniaError hierarchy with exit codes
│   │       ├── types.ts      # Request/response interfaces
│   │       └── <command>.ts  # One per subcommand group
│   ├── runners/              # Container execution backends
│   │   ├── docker-runner.ts  # Single-container (dockerode)
│   │   ├── compose-runner.ts # Multi-service (docker compose)
│   │   ├── custom-runner.ts  # Custom command runner
│   │   └── mcp-helper.ts     # MCP server config injection
│   ├── types/                # TypeScript types
│   │   ├── agent-profile.ts  # Agent/profile schemas
│   │   └── settings.ts       # Global settings schema
│   └── utils/                # Shared utilities
│       ├── config-resolver.ts # Three-layer config merge
│       ├── profile-loader.ts  # YAML profile I/O
│       ├── interpolation.ts   # Secret/env var resolution
│       ├── docker.ts          # Docker client wrapper
│       ├── settings.ts        # Settings I/O
│       └── session.ts         # Session management
├── tests/                     # bun:test test suite
├── examples/                  # Usage examples
└── dist/                      # Build output (gitignored)
```

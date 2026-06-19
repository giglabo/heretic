# AGENTS.md - AI Agent Instructions for heretic-cli

This document provides context and guidelines for AI agents working on this codebase.

## Project Overview

**heretic-cli** is a command-line tool built with Bun that compiles to a native executable. The project uses TypeScript with strict type checking and Pino for structured logging.

## Tech Stack

- **Runtime**: Bun (https://bun.sh/)
- **Language**: TypeScript (ESNext, strict mode)
- **Logger**: Pino with pino-pretty for console output
- **Testing**: Bun's built-in test runner (`bun:test`)
- **Linting**: ESLint 9 with flat config + typescript-eslint
- **Formatting**: Prettier
- **Build**: Bun's native `--compile` flag for standalone executables

## Key Commands

```bash
bun install          # Install dependencies
bun run dev          # Run CLI in dev mode
bun run build        # Build native executable
bun test             # Run tests
bun run lint         # Run linter
bun run lint:fix     # Fix lint issues
bun run format       # Format code
```

## Architecture

### Entry Point

`src/index.ts` checks for pending updates, then delegates to `src/cli.ts` (Commander.js routing).

### Logger

`src/logger.ts` - Pino logger configuration with support for:
- Verbose mode (`--verbose` flag) - enables debug level logging
- File output (`--log-file <path>` flag) - writes logs to a file
- Pretty console output with colors
- Structured JSON logs in file

**IMPORTANT**: Always use the logger from `src/logger.ts`, never `console.log`/`console.error`:

```typescript
import { getLogger, logRaw } from "../logger";

const logger = getLogger();

logger.info("User-facing information");
logger.warn("Warning about something");
logger.error("Error occurred");
logger.debug("Debug details (only with --verbose)");

// Use logRaw for unformatted CLI output (help text, etc.)
logRaw("Help text without formatting");
```

### Log Levels

| Level | Usage |
|-------|-------|
| `logger.info()` | User-facing messages, progress updates |
| `logger.warn()` | Warnings, non-critical issues |
| `logger.error()` | Errors, failures |
| `logger.debug()` | Debug information (only shown with `--verbose`) |

### Verbose Mode

Users can enable verbose logging with `--verbose` or `-V`:

```bash
heretic-cli --verbose init
heretic-cli -V run <name>
```

### File Logging

Users can write logs to a file with `--log-file <path>`. File logs are always in JSON format and include all log levels.

### Image Templates

`src/templates/` — pure-function generators for Docker image build assets:

| File | Purpose |
|------|---------|
| `types.ts` | `ImageAgentType`, `ImageBuildConfig`, `VALID_IMAGE_AGENTS`, `DEFAULT_BASE_IMAGE` |
| `dockerfile.ts` | `generateDockerfile()`, `generateCustomDockerfile()` — compile Handlebars templates |
| `entrypoint.ts` | `generateEntrypoint()` — returns embedded entrypoint.sh |
| `resources.ts` | `SIDECAR_EXEC_STUB`, `SSH_EXEC_SCRIPT` — embedded resource scripts |
| `index.ts` | Barrel export |

Static assets live in `src/templates/assets/`:

| File | Purpose |
|------|---------|
| `Dockerfile.hbs` | Handlebars template for base Dockerfile generation |
| `Dockerfile.custom.hbs` | Handlebars template for custom extension Dockerfile |
| `entrypoint.sh` | Universal container entrypoint script (root preamble for Linux UID remapping + agent-level logic) |
| `sidecar-exec-stub` | Placeholder sidecar-exec script |
| `ssh-exec` | SSH backend for tool command routing |

Assets are embedded via Bun's `import ... with { type: "text" }` so `bun build --compile` includes them in the binary. The Dockerfile uses Handlebars (`{{variable}}`, `{{#if}}`) which avoids conflicts with Docker's `${VAR}` syntax. Type declarations for `.hbs` and `.sh` imports are in `src/types/text-imports.d.ts`.

### Commands

All commands are in `src/commands/`. Each command is a separate file exporting an async function, registered in `cli.ts`.

### Adding a New Command

1. Create `src/commands/newCommand.ts`:
   ```typescript
   import { getLogger } from "../logger";

   export async function runNewCommand(args: string[]): Promise<void> {
     const logger = getLogger();
     logger.info("Running new command...");
     logger.debug("Detailed debug information");
     // Implementation
   }
   ```

2. Export from `src/commands/index.ts`

3. Register in `src/cli.ts`

4. Add tests in `tests/`

5. **Update `cli/docs/USER_GUIDE.md`** and `cli/docs/AGENTS.md`

## Agent Configuration

### CLI-First Principle

**All agent configuration MUST be done through CLI commands.** Never manually create or edit configuration files.

The CLI automatically manages (cross-platform):
- `~/.heretic/agents/<name>.yaml` - Agent profiles (always include `provider` field)
- `~/.heretic/get-<name>-key.sh` (Unix) / `.cmd` (Windows) - Secret scripts (API tokens)
- `~/.heretic/<name>-settings.json` - Claude Code settings (default includes `"model": "opus"`)
- `.heretic/temp/` - Runtime temporary files (session dirs, onboarding seeds)

### Agent Commands

```bash
heretic-cli init                    # Interactive setup wizard
heretic-cli agents list             # List all configured agents
heretic-cli agents show <name>      # Show profile details
heretic-cli agents validate         # Validate all profiles
heretic-cli agents delete <name>           # Delete agent, containers, and files
heretic-cli agents delete <name> -f        # Delete without confirmation
heretic-cli agents mcp <name>              # Paste MCP JSON into global profile
heretic-cli agents mcp <name> --file f.json  # Read MCP JSON from file
heretic-cli agents mcp <name> --local      # Apply to local override
heretic-cli run <name>              # Run in interactive mode
heretic-cli run <name> -d           # Run in detached mode
heretic-cli run <name> -s feat-x   # Run in a named session
heretic-cli <name>                  # Shorthand for run
heretic-cli stop <name>             # Stop specific agent (with confirmation)
heretic-cli stop <name> --force     # Stop without confirmation
heretic-cli stop --all              # Stop all heretic containers
heretic-cli stop -s feat-x         # Stop containers in a specific session
heretic-cli image build --agent claude           # Build a Claude agent image
heretic-cli image build --agent all --with-all   # Build all agents with all tools
heretic-cli image build --agent claude --dry-run # Preview Dockerfile without building
heretic-cli image generate --format dockerfile   # Output Dockerfile to stdout
heretic-cli image generate --format entrypoint   # Output entrypoint.sh to stdout
heretic-cli image customize                      # Generate .heretic/Dockerfile.custom
heretic-cli image customize --global             # Generate ~/.heretic/Dockerfile.custom
heretic-cli image apply                          # Build from auto-detected Dockerfile.custom
heretic-cli image apply --dry-run                # Print resolved Dockerfile path
heretic-cli image apply --file ./my.Dockerfile   # Build from explicit path
```

### Profile Structure

Agent profiles (`~/.heretic/agents/*.yaml`) contain:

```yaml
image: docker-image-name
runner: docker                  # docker | compose | custom
agent_type: claude              # claude | copilot-cli | kilocode-cli | generic
provider: anthropic             # anthropic | thirdparty | copilot | kilocode
interactive: true
tty: true

volumes:
  - source: ${CWD}
    target: /workspace

workdir: /workspace

secrets:
  API_KEY_VAR: ~/.heretic/get-key.sh

env:
  ANTHROPIC_BASE_URL: https://api.example.com
  ANTHROPIC_API_KEY: ${API_KEY_VAR}

claude_settings: ~/.heretic/agent-settings.json
opencode_settings: ~/.heretic/agent-opencode.json   # Kilocode agents only
kilocode_mcp_settings: ~/.heretic/agent-kilocode-mcp.json  # Kilocode global MCP

mcp_file: ~/shared/mcp-servers.json  # Optional: load MCP servers from JSON file
```

### Provider Types

| Provider | Env Vars Set | Description |
|----------|-------------|-------------|
| `anthropic` (default) | Depends on token type (see below) | Direct Anthropic API |
| `thirdparty` | `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL` | Proxy API (ZAI, Kimi, custom) |
| `copilot` | `<NAME>_TOKEN`, `GH_COPILOT_TOKEN`, `GITHUB_COPILOT_TOKEN` | Custom API, no Anthropic env vars |
| `kilocode` | `KILOCODE_API_KEY` + `auth.json` mount | Kilocode agent with API key auth file |

#### Anthropic Token Types

When configuring an Anthropic agent with a token, the type determines which env vars are set:

| Token Type | Profile env | Container env (after runner transform) |
|------------|------------|----------------------------------------|
| **API Key** | `ANTHROPIC_API_KEY: ${SECRET}` | `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_AUTH_KEY` |
| **OAuth/Subscription** | `CLAUDE_CODE_OAUTH_TOKEN: ${SECRET}`, `ANTHROPIC_AUTH_TOKEN: ""`, `ANTHROPIC_BASE_URL: ""` | Same (empty strings preserved to prevent API fallback) |

#### Kilocode Auth

When `provider: kilocode` and `KILOCODE_API_KEY` is set, the docker-runner creates `kilo-auth.json` in the session directory (if it doesn't already exist) and mounts it to `/home/agent/.local/share/kilo/auth.json`. No Claude settings file is created for kilocode agents.

#### Kilocode OpenCode Settings

Kilocode agents use OpenCode's config format. The `opencode_settings` profile field points to a global `~/.heretic/<agent>-opencode.json` (created by `heretic-cli init`). The docker-runner merges global + local override (`.heretic/cli/opencode-settings.json`) using the same merge strategy as Claude settings, and mounts the result to `~/.config/kilo/opencode.json` in the container. Default settings enable yolo/auto-approve mode (`"permission": "allow"`).

#### Kilocode MCP Settings (Global + Local)

Kilo Code supports two MCP configuration tiers that map directly to Kilo Code's own global/local split:

| Tier | Source | Container path |
|------|--------|----------------|
| **Global** | `kilocode_mcp_settings` profile field → `~/.heretic/<agent>-kilocode-mcp.json` | `~/.config/kilo/mcp_settings.json` |
| **Local** | `mcp` / `mcp_file` in profile → `.heretic/temp/<session>/kilocode-mcp.json` | `/workspace/.kilocode/mcp.json` |

Both files use the `{ "mcpServers": { ... } }` format. The global file is created automatically by `heretic-cli init` with an empty `mcpServers: {}` and populated via `heretic-cli agents mcp <name>`. The local override is auto-detected at `.heretic/cli/kilocode-mcp.json` and merged with the global at runtime.

Kilo Code's precedence rule (project-level overrides global) applies within the container. Heretic's `mcp_override: true` profile flag controls whether to overwrite an existing `.kilocode/mcp.json` already present in the workspace.

**Note**: Kilocode agents do not mount `~/.claude` or seed `.claude.json`. All Kilo Code config is in `~/.config/kilo/` (dir-mounted) and `~/.local/share/kilo/` (auth).

#### Provider Inference

If a profile is missing the `provider` or `agent_type` field, the config resolver infers them from each other:
- `provider: copilot` → `agent_type: copilot-cli`
- `provider: kilocode` → `agent_type: kilocode-cli`
- `agent_type: copilot-cli` → `provider: copilot`
- all others → `anthropic` / `claude`

This is critical because **copilot tokens** (`GH_COPILOT_TOKEN`, `GITHUB_COPILOT_TOKEN`) are **only injected into containers with `provider: copilot`**. All other containers receive only `GH_TOKEN` and `GITHUB_TOKEN`.

#### Empty Env Var Handling

The runners filter out env vars with empty string values to avoid overriding container defaults. **Intentionally empty values** set in `config.env` (e.g., `ANTHROPIC_AUTH_TOKEN: ""` for OAuth mode) are preserved. Only accidentally empty values (e.g., failed interpolation) are removed.

### MCP Configuration

MCP servers are stored in agent profiles (`mcp:` array) and written to temp files at runtime, then bind-mounted into the container.

#### Adding MCP servers

```bash
heretic-cli agents mcp <name>               # Paste JSON via stdin (Ctrl+D to finish)
heretic-cli agents mcp <name> --file f.json # Read from file
heretic-cli agents mcp <name> --local       # Apply to local project override only
```

Accepted JSON formats (auto-detected):
- `{ "mcpServers": { ... } }` — Claude Code / Copilot CLI format
- `{ "servers": { ... } }` — VS Code format
- `{ "name": { "command": ... } }` — bare server map

Servers are merged by name into the profile (existing entries are replaced, new ones appended).

#### File paths per agent type

| Agent type | Workspace file checked | Container mount path |
|---|---|---|
| `claude` / `generic` | `.mcp.json` | `/workspace/.mcp.json` |
| `copilot-cli` | `.copilot/mcp-config.json` | `/root/.copilot/mcp-config.json`, `/home/agent/.copilot/mcp-config.json` |
| `kilocode-cli` | `.kilocode/mcp.json` | `/workspace/.kilocode/mcp.json` |

If the workspace file already exists the runner skips writing (preserving the user's local config), unless `mcp_override: true` is set in the profile.

#### Format adaptation (`writeMcpFile`)

`src/runners/mcp-helper.ts` adapts the JSON to match each agent's expected format:

| Target agent | Fields written | Rule |
|---|---|---|
| `claude` / `generic` | `command`, `args`, `env` | Clean format — no extra fields |
| `copilot-cli` | + `type: "stdio"`, `tools: ["*"]` | Always injected |
| `kilocode-cli` | + `alwaysAllow`, `disabled` (if set) | Preserve `alwaysAllow` if present (kilocode-origin JSON); inject `["*"]` if absent (adapted from another format) |

`convertServersMap` preserves only `alwaysAllow` and `disabled` at parse time; all other agent-specific fields are stripped.

#### Kilocode two-tier MCP

Kilo Code uses two separate MCP config files that map to its own global/local split:

| Tier | Heretic source | Container path |
|---|---|---|
| **Global** | `kilocode_mcp_settings` → `~/.heretic/<agent>-kilocode-mcp.json` | `~/.config/kilo/mcp_settings.json` |
| **Local** | profile `mcp:` / `mcp_file:` → session temp | `/workspace/.kilocode/mcp.json` |

`heretic-cli agents mcp <name>` populates the **local** tier (stored in the profile's `mcp:` array, mounted as `.kilocode/mcp.json`). The global tier is managed via `heretic-cli init`. Project-level overrides global within the container (Kilo Code's own precedence rule).

### Claude Settings Merge

Claude Code settings use a two-layer system:

1. **Global** (`~/.heretic/<agent>-settings.json`) - Created by `heretic-cli init`
2. **Local** (`.heretic/cli/claude-settings.json`) - Created by `heretic-cli local-init`

At runtime, local settings are **auto-detected and merged** with global:

| Field Type | Merge Strategy |
|------------|----------------|
| Arrays (`permissions.allow/deny`) | Union (combined, deduplicated) |
| Objects (`env`) | Shallow merge (local wins) |
| Primitives | Local replaces global |

### Provider-Aware Templates

`heretic-cli local-init` generates provider-aware templates:

**ZAI** - Includes model override examples:
```json
{
  "env": {
    "ANTHROPIC_DEFAULT_SONNET_MODEL": "custom-model"
  }
}
```

**Anthropic / Copilot** - Permissions only:
```json
{
  "permissions": {
    "allow": ["mcp__custom"]
  }
}
```

### GitHub Token Injection

All agent containers receive GitHub tokens from `~/.heretic/settings.yaml`. **Copilot tokens are only injected for `provider: copilot` agents.**

| Container Env Var | Settings Source | Fallback | Provider |
|-------------------|----------------|----------|----------|
| `GH_TOKEN` | `github.token` | — | All |
| `GITHUB_TOKEN` | `github.token` | — | All |
| `GH_COPILOT_TOKEN` | `github.copilot_token` | `github.token` | `copilot` only |
| `GITHUB_COPILOT_TOKEN` | `github.copilot_token` | `github.token` | `copilot` only |

Per-agent `git.token` in profiles overrides `GH_TOKEN` and `GITHUB_TOKEN` for that agent.

This applies to all runner types: `docker`, `compose`, and `custom`.

### Onboarding Seeding

For non-copilot agents (claude, generic), the docker-runner automatically creates `.claude.json` with `{ "hasCompletedOnboarding": true }` in the session directory. This file is bind-mounted to `/home/agent/.claude.json` and `/root/.claude.json` to skip Claude Code's interactive login/onboarding screen.

### Linux Permission Handling

On Linux, Docker runs natively (no VM), so bind-mounted files retain their host UID/GID. The entrypoint handles this automatically:

1. **UID/GID remapping**: On Linux, the runners inject `HERETIC_HOST_UID` and `HERETIC_HOST_GID` env vars. The entrypoint (running as root) uses `usermod`/`groupmod` to remap the container's agent user to match the host UID/GID, then drops privileges via `gosu`.
2. **Docker socket access**: If `/var/run/docker.sock` is mounted (DinD), the entrypoint detects the socket's GID, creates/finds a matching group, and adds the agent user to it.
3. **macOS/Windows**: No UID/GID vars are injected. Docker Desktop's VM layer handles file ownership transparently. The entrypoint detects it's not running as root (or target UID is 0) and skips remapping.
4. **Backward compatibility**: Old images without `gosu` still work — the entrypoint detects it's not root and skips the preamble entirely.

### Running as Root

Set `extra.run_as_root: true` in a profile — or pass `--root` to `heretic-cli run <agent>` (also works on the `heretic-cli <agent>` shortcut) — to keep the container running as **root** instead of dropping to the agent user. The `--root` flag is a CLI override that sets `extra.run_as_root` for that run only; it is only applied when explicitly passed, so it never clobbers a profile's value when absent. The runners (`docker-runner.ts`, `compose-runner.ts`) force `User: root` and inject `HERETIC_RUN_AS_ROOT=1`. The entrypoint still runs its root preamble (UID/GID remap on Linux + Docker socket fix), then — instead of `exec gosu "$AGENT_USER"` — exports `HOME=/home/agent` and falls through, continuing as root. Keeping `HOME=/home/agent` means all bind-mounted config (claude settings, `.claude.json`, auth, ssh keys, kilo config) still resolves under `$HOME`.

**No image rebuild required.** The root branch lives in `entrypoint.sh`, which is baked into the image — but when `run_as_root` is set, the runners write the current binary-embedded entrypoint to the session dir and bind-mount it over `/opt/heretic/entrypoint.sh` (read-only), so the flag works on images built before the feature existed. The `--root` flag is parsed regardless of position on the command line (`run cs --root` and `run --root cs` both work); `src/index.ts` `hoistRootFlag()` moves a bare `--root` ahead of the agent name so `passThroughOptions()` doesn't swallow it, while leaving anything after a `--` separator (the custom command) untouched.

Note: `docker exec` into a root container reports `HOME=/root` because it's a fresh login shell that doesn't inherit the entrypoint's exported env. The real session process (PID 1) has `HOME=/home/agent` — verify with `tr '\0' '\n' < /proc/1/environ | grep HOME`.

### Container Labels

Every heretic-managed container gets these labels:

| Label | Value | Description |
|-------|-------|-------------|
| `heretic.managed` | `"true"` | Identifies heretic containers |
| `heretic.agent` | Profile name | Agent profile used to create the container |
| `heretic.project` | Absolute path | Project directory the container was started from |
| `heretic.session` | Session name | Session name (default: `"default"`) |

### File Locations

| File | Purpose |
|------|---------|
| `~/.heretic/settings.yaml` | Global settings (GitHub tokens) |
| `~/.heretic/agents/*.yaml` | Agent profiles (must include `provider` field) |
| `~/.heretic/get-*-key.sh` | Secret scripts (Unix) |
| `~/.heretic/get-*-key.cmd` | Secret scripts (Windows) |
| `~/.heretic/*-settings.json` | Global Claude Code settings (default includes `"model": "opus"`) |
| `~/.heretic/*-opencode.json` | Global OpenCode settings (kilocode agents) |
| `~/.heretic/*-kilocode-mcp.json` | Global Kilocode MCP settings (`kilocode_mcp_settings`) |
| `.heretic/Dockerfile.custom` | Project-level custom extension Dockerfile |
| `~/.heretic/Dockerfile.custom` | Global custom extension Dockerfile (fallback) |
| `.heretic/cli/<profile>.yaml` | Per-profile local overrides |
| `.heretic/cli/claude-settings.json` | Local Claude settings (auto-merged) |
| `.heretic/cli/opencode-settings.json` | Local OpenCode settings (auto-merged, kilocode) |
| `.heretic/cli/kilocode-mcp.json` | Local Kilocode MCP settings (auto-merged with global) |
| `.heretic/temp/<session>/` | Session-scoped runtime temp files |
| `.heretic/temp/<session>/.mcp.json` | Generated MCP config (claude/generic agents) |
| `.heretic/temp/<session>/kilocode-local-mcp.json` | Generated local MCP config (kilocode, `/workspace/.kilocode/mcp.json`) |
| `.heretic/temp/<session>/kilocode-mcp.json` | Generated global MCP temp (merged, written to kilo-config/) |
| `.heretic/temp/<session>/kilo-config/` | Dir-mounted to `~/.config/kilo/` in container |
| `.heretic/temp/<session>/.claude.json` | Onboarding seed (`hasCompletedOnboarding: true`) |
| `.heretic/temp/<session>/settings.json` | Merged Claude settings |
| `.heretic/temp/<session>/compose.yaml` | Generated compose file (compose runner) |

### Secrets Resolution

The `resolveSecrets()` function in `src/utils/interpolation.ts` supports three value modes:

| Mode | Example | Behavior |
|------|---------|----------|
| **Script path** | `~/.heretic/get-key.sh` | Executes the script, uses stdout |
| **Env var reference** | `$MY_TOKEN` or `${MY_TOKEN}` | Resolves from `process.env` |
| **Plain value** | `sk-ant-api03-abc123` | Used as-is |

Detection order: env var ref (`$VAR`/`${VAR}` whole string) → script path (by extension) → plain value.

Secrets are resolved **before** `${VAR}` interpolation in the config resolver (step 5), so resolved secrets become available for `${VAR}` references in `env:` and other profile fields.

#### Cross-Platform Script Execution

| Extension | Unix Shell | Windows Shell |
|-----------|-----------|---------------|
| `.sh` | Default shell (sh/bash) | `bash` (Git Bash / WSL) |
| `.cmd` / `.bat` | N/A | `cmd.exe` (default) |
| `.ps1` | N/A | `powershell -ExecutionPolicy Bypass -File` |

`heretic-cli init` creates `.sh` on Unix and `.cmd` on Windows. Users can replace these with `.ps1` scripts or secret manager integrations (1Password, Keychain, pass).

## Testing Guidelines

- Tests use Bun's native test runner (`bun:test`)
- Use `spyOn` for mocking console output and process.exit
- Use `mock` for mocking fetch calls
- Test files go in `tests/` with `.test.ts` suffix
- Run `bun test` before committing

### Test Patterns

```typescript
import { describe, it, expect, spyOn, mock } from "bun:test";

// Mock fetch
globalThis.fetch = mock(() => Promise.resolve({ ok: true, json: () => ({}) }));

// Mock process.exit
const exitSpy = spyOn(process, "exit").mockImplementation(() => {
  throw new Error("process.exit called");
});
```

## Code Style

- Use ESM imports (`import`/`export`)
- Prefer `async/await` over promises
- Use explicit return types on functions (enforced by ESLint)
- Prefix unused parameters with `_` (e.g., `_args`)
- Prettier: 2-space indent, double quotes, semicolons, trailing commas

## Lint and Format Must Pass

**IMPORTANT:** Every time you modify CLI source or test files, run both from `cli/`:

```bash
bun run format           # Auto-fix formatting (Prettier)
bun run lint             # Check for lint errors (ESLint)
```

Fix **all errors** before committing. CI runs `bun run format:check` and `bun run lint` — both must pass.

Common lint errors to avoid:

| Rule | Fix |
|------|-----|
| `no-unused-vars` | Remove unused imports/variables. Use bare `catch {` instead of `catch (error) {` when the error variable is not used. |
| `no-require-imports` | Use `import { foo } from "module"` instead of `require("module")`. |
| `no-useless-catch` | Remove `try/catch` blocks that only re-throw: `catch (e) { throw e }`. |

Warnings (`no-explicit-any`, `explicit-function-return-type`) do not block CI but should be minimized in new code.

## Build Notes

**IMPORTANT:** After modifying any CLI source code, always rebuild the native binary:

```bash
bun run build
```

The user runs the compiled `heretic-cli` binary, not the dev source. Source changes have no effect until the binary is rebuilt.

- Native builds include Bun runtime (~55MB baseline)
- Cross-compilation targets: `bun-linux-x64`, `bun-linux-arm64`, `bun-darwin-x64`, `bun-darwin-arm64`, `bun-windows-x64`
- Output goes to `dist/` (gitignored)

## Mnemoria command group

`heretic-cli mnemoria` (alias: `mn`) is the in-tree client for a running Mnemoria memory server. It lives in `src/commands/mnemoria/` and is structured as a thin HTTP client plus Commander-based subcommands.

### Module layout

| File | Purpose |
|------|---------|
| `index.ts` | `createMnemoniaCommand()` — wires global options (`--server`, `--profile`, `--palace`, `--json`, `--plain`, `--no-color`, `--ids`) and registers every subcommand |
| `client.ts` | `MnemoniaClient` — typed wrapper over `fetch()` with retry, timeout, error mapping, token injection |
| `auth.ts` | Token provider (env → script → stored), refresh flow, PKCE callback server, Device Authorization Grant (RFC 8628), env detection (`selectAuthMethod`) |
| `config-loader.ts` | Load/save `~/.heretic/mnemoria/config.yaml`, `auth.yaml`, `profiles/<name>.yaml` with env var overrides |
| `output.ts` | `resolveOutput()`, `renderTable()`, `emit()`, `formatId()`, `formatTimestamp()` — table/json/plain modes |
| `pagination.ts` | `collectAllPages()`, `pageEnvelope()`, `buildPageRequest()` |
| `palace-resolver.ts` | Name → UUID resolution with disambiguation via `MnemoniaAmbiguousError` |
| `context.ts` | `buildContext()`, `runCommand()` — shared setup/cleanup used by every subcommand |
| `errors.ts` | `MnemoniaError` hierarchy with `exitCode` for CLI exit convention (0/1/2/3/130) |
| `types.ts` | Every request/response interface |
| `status.ts`, `config-cmd.ts`, `palace.ts`, `wing.ts`, `room.ts`, `drawer.ts`, `search.ts`, `entity.ts`, `triple.ts`, `graph.ts`, `keyword.ts`, `file.ts`, `ingest.ts` | One file per command or command group |

### Configuration layout

```
~/.heretic/mnemoria/
├── config.yaml          # Server URL, defaults, output preferences
├── auth.yaml            # OAuth tokens (chmod 600, gitignored)
├── auth-local.yaml      # Container-side writable overlay (when host auth is mounted ro)
└── profiles/
    ├── production.yaml
    ├── staging.yaml
    └── local.yaml
```

Config priority (highest wins): CLI flag > env var (`MN_*`) > named profile (`--profile`) > `config.yaml` > built-in defaults.

### Authentication modes

| Mode | When | How |
|------|------|-----|
| `oidc` + PKCE | Host dev workstation | Opens browser → 127.0.0.1 callback server → token exchange → `auth.yaml` |
| `oidc` + PKCE forwarded | Inside container with `MN_AUTH_CALLBACK_PORT` | Binds `0.0.0.0:<port>`; host `docker run -p` forwards |
| `oidc` + device flow | SSH / headless / any container | RFC 8628 — prints URL + user code, polls token endpoint |
| `token_script` | Service accounts, CI | `auth.token_script` is executed per-request; stdout is the bearer token |
| `disabled` | Local noop auth | `auth.mode: disabled` — client sends no `Authorization` header |
| env var | CI/CD | `MN_ACCESS_TOKEN` takes priority over everything |

The runner **auto-mounts** `~/.heretic/mnemoria/auth.yaml` and `config.yaml` read-only into containers when `mnemoria.forward_auth` / `forward_config` is not disabled in the agent profile. It also sets `MN_CONTAINER=1` so the in-container CLI picks the right auth tier. Add an `auth_port` to the profile's `mnemoria` block to expose a PKCE callback port.

```yaml
# ~/.heretic/agents/claude.yaml
mnemoria:
  forward_auth: true      # mount host ~/.heretic/mnemoria/auth.yaml (default: true)
  forward_config: true    # mount host ~/.heretic/mnemoria/config.yaml (default: true)
  auth_port: 19876        # optional: expose port for in-container PKCE callback
```

### Adding a new mnemoria subcommand

1. Add typed request/response interfaces to `types.ts`.
2. Add the corresponding method to `MnemoniaClient` in `client.ts`.
3. Create a new file in `src/commands/mnemoria/` (or extend an existing command group) that exports `create<Name>Command()` — a Commander `Command` whose `.action()` is wrapped with `runCommand(() => extractGlobalFlags(cmd.optsWithGlobals()), async (ctx) => { ... })`.
4. Register it in `index.ts` via `mn.addCommand(create<Name>Command())`.
5. Write unit tests in `tests/mnemoria/` — mock `globalThis.fetch` with `spyOn(globalThis, "fetch")` and restore in `afterEach`.
6. For E2E command tests, use the `TestProfilePathProvider` pattern from `tests/mnemoria/commands.test.ts` — write a config.yaml with low retry settings so network errors don't blow the test timeout, and always restore `globalThis.fetch` in `afterEach`.

### Exit codes

| Code | Meaning |
|------|---------|
| 0 | Success |
| 1 | General error (validation, 4xx, server 5xx) |
| 2 | Authentication failure (401, expired token, no credentials) |
| 3 | Connection failure (timeout, network error) |
| 130 | User cancelled (Ctrl+C or `--force` not passed and confirmation declined) |

The exit code is carried on `MnemoniaError.exitCode`; `runCommand()` reads it and calls `process.exit()` accordingly.

## Development Guidelines

When modifying agent-related code:

1. **Update `cli/AGENTS.md`** - Keep agent configuration examples current
2. **Test with `heretic-cli init`** - Ensure the wizard creates valid configurations
3. **Validate profiles** - Run `heretic-cli agents validate` after changes

## Important Files

| File | Purpose |
|------|---------|
| `package.json` | Scripts, dependencies, version |
| `tsconfig.json` | TypeScript compiler options |
| `eslint.config.js` | Linting rules (flat config) |
| `.prettierrc` | Code formatting rules |
| `src/commands/update.ts` | Contains `GITHUB_REPO` constant to configure |

## Common Issues

### "Cannot find module 'bun:test'"
Install Bun types: `bun add -d @types/bun`

### ESLint not recognizing TypeScript
Ensure `typescript-eslint` is installed and `eslint.config.js` uses flat config format.

### Build fails on import
Ensure all imports use `.ts` extension or configure `moduleResolution: "bundler"` in tsconfig.

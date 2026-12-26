# @njust-ai/cli

Command Line Interface for NJUST_AI - Run the NJUST_AI agent from the terminal without VSCode.

## Overview

This CLI uses the `@njust-ai/vscode-shim` package to provide a VSCode API compatibility layer, allowing the main NJUST_AI extension to run in a Node.js environment.

## Installation

### Quick Install (Recommended)

Install the NJUST_AI CLI with a single command:

```bash
curl -fsSL https://raw.githubusercontent.com/JunjieChen0/NJUST/main/apps/cli/install.sh | sh
```

**Requirements:**

- Node.js 20 or higher
- macOS Apple Silicon, Linux x64/ARM64 or Windows x64/ARM64 (Windows needs the manual steps below)

**Windows:**

The install script does not support Windows. Download `njust-ai-cli-win32-x64.tar.gz` (or `win32-arm64`) from the [releases page](https://github.com/JunjieChen0/NJUST/releases), then run in PowerShell from the download folder:

```powershell
$dir = "$HOME\.njust-ai\cli"
New-Item -ItemType Directory -Force $dir
& "$env:SystemRoot\System32\tar.exe" -xzf njust-ai-cli-win32-x64.tar.gz -C $dir --strip-components=1
Push-Location $dir; npm install --omit=dev --ignore-scripts; Pop-Location
[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path", "User") + ";$dir\bin", "User")
```

Open a new terminal and run `njust-ai --version`. Later updates only need `njust-ai upgrade`.

**Custom installation directory:**

```bash
curl -fsSL ... | NJUST_AI_INSTALL_DIR=/opt/Njust-AI NJUST_AI_BIN_DIR=/usr/local/bin sh
```

**Install a specific version:**

```bash
curl -fsSL https://raw.githubusercontent.com/JunjieChen0/NJUST/main/apps/cli/install.sh | NJUST_AI_VERSION=0.1.0 sh
```

### Updating

Re-run the install script to update to the latest version:

```bash
curl -fsSL https://raw.githubusercontent.com/JunjieChen0/NJUST/main/apps/cli/install.sh | sh
```

Or run:

```bash
njust-ai upgrade
```

`njust-ai upgrade` uses the proxy set in `HTTPS_PROXY` / `HTTP_PROXY` and honours `NO_PROXY`.

### Uninstalling

```bash
rm -rf ~/.njust-ai/cli ~/.local/bin/njust-ai
```

These are the installer's default locations; adjust them if you set `NJUST_AI_INSTALL_DIR` or `NJUST_AI_BIN_DIR`. Settings and credentials live separately in `~/.njust_ai/` and are not removed.

### Development Installation

For contributing or development:

```bash
# From the monorepo root.
pnpm install

# Build the main extension first.
pnpm --filter njust-ai bundle

# Build the CLI.
pnpm --filter @njust-ai/cli build
```

## Usage

### Interactive Mode (Default)

By default, the CLI auto-approves actions and runs in interactive TUI mode:

```bash
export OPENROUTER_API_KEY=sk-or-v1-...

njust-ai "What is this project?" -w ~/Documents/my-project
```

You can also run without a prompt and enter it interactively in TUI mode:

```bash
njust-ai -w ~/Documents/my-project
```

In interactive mode:

- Tool executions are auto-approved
- Commands are auto-approved
- Followup questions show suggestions with a 60-second timeout, then auto-select the first suggestion
- MCP actions are auto-approved

### Approval-Required Mode (`--require-approval`)

If you want manual approval prompts, enable approval-required mode:

```bash
njust-ai "Refactor the utils.ts file" --require-approval -w ~/Documents/my-project
```

In approval-required mode:

- Tool, command, and MCP actions prompt for yes/no approval
- Followup questions wait for manual input (no auto-timeout)

### Print Mode (`--print`)

Use `--print` for non-interactive execution and machine-readable output:

```bash
# Prompt is required
njust-ai --print "Summarize this repository"

# Create a new task with a specific session ID (UUID)
njust-ai --print --create-with-session-id 018f7fc8-7c96-7f7c-98aa-2ec4ff7f6d87 "Summarize this repository"
```

To resume an earlier task, use `--continue` for the most recent one in the workspace or `--session-id <session-id>` for a specific one. `njust-ai list sessions` shows the available IDs.

In non-interactive runs (print/stream modes), writes to protected configuration files
(`.rooignore`, `.njust_ai/*`, and other sensitive config files) are **denied by default**.
The run continues; only that tool call is rejected. To allow such writes, pass
`--allow-protected-write` explicitly:

```bash
njust-ai --print --allow-protected-write "Update the ignore rules"
```

### Stdin Stream Mode (`--stdin-prompt-stream`)

For programmatic control (one process, multiple prompts), use `--stdin-prompt-stream` with `--print` and `--output-format stream-json`.
Send NDJSON commands via stdin:

```bash
printf '{"command":"start","requestId":"1","prompt":"1+1=?"}\n' | njust-ai --print --stdin-prompt-stream --output-format stream-json

# Optional: provide taskId per start command
printf '{"command":"start","requestId":"1","taskId":"018f7fc8-7c96-7f7c-98aa-2ec4ff7f6d87","prompt":"1+1=?"}\n' | njust-ai --print --stdin-prompt-stream --output-format stream-json
```

### NJUST_AI Cloud Authentication

To use NJUST_AI Cloud features (like the provider proxy), you need to authenticate:

```bash
# Log in to NJUST_AI Cloud (opens browser)
njust-ai auth login

# Check authentication status
njust-ai auth status

# Log out
njust-ai auth logout
```

The `auth login` command:

1. Opens your browser to authenticate with NJUST_AI Cloud
2. Receives a secure token via localhost callback
3. Stores the token encrypted in `~/.njust_ai/cli-credentials.enc`

The token's own expiry time decides how long it stays valid; `njust-ai auth status` reports it. Log in again after it expires.

The authentication service address has no built-in default. Set `NJUST_AI_AUTH_BASE_URL` before running `auth login` (see [Environment Variables](#environment-variables)).

**Authentication Flow:**

```
┌──────┐         ┌─────────┐         ┌───────────────┐
│  CLI │         │ Browser │         │ NJUST_AI Cloud│
└──┬───┘         └────┬────┘         └───────┬───────┘
   │                  │                      │
   │ Open auth URL    │                      │
   │─────────────────>│                      │
   │                  │                      │
   │                  │ Authenticate         │
   │                  │─────────────────────>│
   │                  │                      │
   │                  │<─────────────────────│
   │                  │ Token via callback   │
   │<─────────────────│                      │
   │                  │                      │
   │ Store token      │                      │
   │                  │                      │
```

## Options

| Option                                  | Description                                                                             | Default                                       |
| --------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------- |
| `[prompt]`                              | Your prompt (positional argument, optional)                                             | None                                          |
| `--prompt-file <path>`                  | Read prompt from a file instead of command line argument                                | None                                          |
| `--create-with-session-id <session-id>` | Create a new task using the provided session ID (UUID)                                  | None                                          |
| `--session-id <session-id>`             | Resume a specific task by session ID                                                    | None                                          |
| `-c, --continue`                        | Resume the most recent task in the current workspace                                    | `false`                                       |
| `-w, --workspace <path>`                | Workspace path to operate in                                                            | Current directory                             |
| `-p, --print`                           | Print response and exit (non-interactive mode)                                          | `false`                                       |
| `--stdin-prompt-stream`                 | Read NDJSON commands from stdin (needs `--print` and `--output-format stream-json`)     | `false`                                       |
| `--signal-only-exit`                    | Only terminate on SIGINT/SIGTERM (intended for stdin stream harnesses)                  | `false`                                       |
| `-e, --extension <path>`                | Path to the extension bundle directory                                                  | Auto-detected                                 |
| `-d, --debug`                           | Enable debug output (includes detailed debug information, prompts, paths, etc)          | `false`                                       |
| `-a, --require-approval`                | Require manual approval before actions execute                                          | `false`                                       |
| `--no-require-approval`                 | Do not ask for approval, even if the settings file requires it                          | None                                          |
| `--allow-protected-write`               | Allow non-interactive runs to modify protected config files                             | `false`                                       |
| `-k, --api-key <key>`                   | API key for the LLM provider                                                            | From env var                                  |
| `--provider <provider>`                 | API provider (njust-ai, anthropic, openai, openrouter, etc.)                            | `openrouter` (or `njust-ai` if authenticated) |
| `-m, --model <model>`                   | Model to use                                                                            | `anthropic/claude-opus-4.6`                   |
| `--mode <mode>`                         | Mode to start in (code, architect, ask, debug, etc.)                                    | `code`                                        |
| `--terminal-shell <path>`               | Absolute shell path for inline terminal command execution                               | Auto-detected shell                           |
| `-r, --reasoning-effort <effort>`       | Reasoning effort level (unspecified, disabled, none, minimal, low, medium, high, xhigh) | `medium`                                      |
| `--consecutive-mistake-limit <n>`       | Consecutive error/repetition limit before guidance prompt (`0` disables the limit)      | `10`                                          |
| `--exit-on-error`                       | Exit on API request errors instead of retrying                                          | `false`                                       |
| `--ephemeral`                           | Run without persisting state (uses temporary storage)                                   | `false`                                       |
| `--oneshot`                             | Exit upon task completion                                                               | `false`                                       |
| `--output-format <format>`              | Output format with `--print`: `text`, `json`, or `stream-json`                          | `text`                                        |

## List and Upgrade Commands

| Command                  | Description                           |
| ------------------------ | ------------------------------------- |
| `njust-ai list commands` | List available slash commands         |
| `njust-ai list modes`    | List available modes                  |
| `njust-ai list models`   | List available Njust-AI models        |
| `njust-ai list sessions` | List task sessions                    |
| `njust-ai upgrade`       | Upgrade the CLI to the latest version |

The `list` commands print JSON by default; add `--format text` for plain text.

## Auth Commands

| Command                | Description                        |
| ---------------------- | ---------------------------------- |
| `njust-ai auth login`  | Authenticate with NJUST_AI Cloud   |
| `njust-ai auth logout` | Clear stored authentication token  |
| `njust-ai auth status` | Show current authentication status |

## Environment Variables

The CLI will look for API keys in environment variables if not provided via `--api-key`:

| Provider          | Environment Variable        |
| ----------------- | --------------------------- |
| njust-ai          | `NJUST_AI_API_KEY`          |
| anthropic         | `ANTHROPIC_API_KEY`         |
| openai-native     | `OPENAI_API_KEY`            |
| openrouter        | `OPENROUTER_API_KEY`        |
| gemini            | `GOOGLE_API_KEY`            |
| vercel-ai-gateway | `VERCEL_AI_GATEWAY_API_KEY` |

**Service Environment Variables:**

| Variable                 | Description                                    |
| ------------------------ | ---------------------------------------------- |
| `NJUST_AI_AUTH_BASE_URL` | Authentication service address (no default)    |
| `NJUST_AI_SDK_BASE_URL`  | NJUST_AI Cloud API address (no default)        |
| `NJUST_AI_PROVIDER_URL`  | `njust-ai` provider proxy address (no default) |

## Architecture

```
┌─────────────────┐
│   CLI Entry     │
│   (index.ts)    │
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│  ExtensionHost  │
│  (extension-    │
│   host.ts)      │
└────────┬────────┘
         │
    ┌────┴────┐
    │         │
    ▼         ▼
┌───────┐  ┌──────────┐
│vscode │  │Extension │
│-shim  │  │ Bundle   │
└───────┘  └──────────┘
```

## How It Works

1. **CLI Entry Point** (`index.ts`): Parses command line arguments and initializes the ExtensionHost

2. **ExtensionHost** (`extension-host.ts`):

    - Creates a VSCode API mock using `@njust-ai/vscode-shim`
    - Intercepts `require('vscode')` to return the mock
    - Loads and activates the extension bundle
    - Manages bidirectional message flow

3. **Message Flow**:
    - CLI → Extension: `emit("webviewMessage", {...})`
    - Extension → CLI: `emit("extensionWebviewMessage", {...})`

## Development

Run these from `apps/cli`:

```bash
# Run directly from source (no CLI build required; the extension bundle must exist)
pnpm dev --provider njust-ai --api-key $NJUST_AI_API_KEY --print "Hello"

# Run tests
pnpm test

# Type checking
pnpm check-types

# Linting
pnpm lint
```

`pnpm dev` uses the service addresses from your environment. `pnpm dev:local` presets them to local services (`localhost:3000`, `localhost:3001` and `http://localhost:8080/proxy`); it uses POSIX environment syntax, so run it from a POSIX shell.

## Releasing

Official releases are created via the GitHub Actions workflow at `.github/workflows/cli-release.yml`.

To trigger a release:

1. Go to **Actions** → **CLI Release**
2. Click **Run workflow**
3. Optionally specify a version (defaults to `package.json` version)
4. Click **Run workflow**

The workflow will:

1. Build the CLI on all platforms (macOS Apple Silicon, Linux x64/ARM64, Windows x64/ARM64)
2. Create platform-specific tarballs with bundled ripgrep
3. Verify each tarball
4. Create a GitHub release with all tarballs attached

### Local Builds

For local development and testing, use the build script:

```bash
# Build tarball for your current platform
./apps/cli/scripts/build.sh

# Build and install locally
./apps/cli/scripts/build.sh --install

# Fast build (skip verification)
./apps/cli/scripts/build.sh --skip-verify
```

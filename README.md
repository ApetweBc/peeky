# Peeky

Peeky is a local Telegram bridge for running OpenCode coding jobs on macOS.
It receives messages from one authorized Telegram chat, routes natural-language
requests, starts OpenCode locally, and sends the result back to Telegram.

## How It Works

Peeky uses two separate model integrations:

1. The **intent router** classifies natural-language messages as `build`,
   `continue`, `list`, or `clarify`. It uses the OpenAI-compatible settings in
   `.env`.
2. The **coding agent** is the local `opencode` CLI. OpenCode selects the model
   and provider using its own authentication and configuration.

The router does not write code. The OpenCode coding agent does not require an
OpenCode subscription specifically; it can use OpenCode's hosted service or a
separately configured provider such as OpenAI or Anthropic.

## Requirements

- macOS
- Node.js 24 or newer
- An OpenCode CLI installation available as `opencode`
- A configured OpenCode model provider
- A Telegram bot and its token
- VS Code CLI (`code`) is optional, but Peeky attempts to open the project in
  VS Code when a job starts

Install dependencies from the repository root:

```bash
npm install
```

## Configuration

Copy the sanitized template and set real values locally. Do not commit `.env`.

```bash
cp .env.example .env
chmod 600 .env
```

See `.env.example` for the full list. Minimum setup:

```env
BRIDGE_TOKEN=replace-with-a-local-bridge-token
TELEGRAM_BOT_TOKEN=replace-with-your-bot-token
TELEGRAM_CHAT_ID=replace-with-your-authorized-chat-id
# Optional but recommended:
TELEGRAM_ALLOWED_USER_ID=replace-with-your-user-id
```

`TELEGRAM_CHAT_ID` restricts the bot to one chat. `TELEGRAM_ALLOWED_USER_ID`
adds a second check for the specific Telegram user. The HTTP bridge binds to
`127.0.0.1` by default and requires `Authorization: Bearer $BRIDGE_TOKEN`.

The intent router is optional. Without `LLM_ROUTER_API_KEY`, use the explicit
slash commands described below. A ChatGPT Plus subscription does not normally
include OpenAI API credits; OpenAI API access and billing are separate.

After changing `.env`, restart Peeky so the running process loads the new
values.

## Model Selection

### Intent Router

The router only performs simple request classification. `gpt-4.1-mini` is a
good balance of accuracy, latency, and cost:

```env
LLM_ROUTER_MODEL=gpt-4.1-mini
```

`gpt-4o-mini` is a lower-cost option. A larger model such as `gpt-4.1` may be
useful if requests are unusually ambiguous. The selected model must be
available through `LLM_ROUTER_BASE_URL`.

Any OpenAI-compatible provider can be used by changing both the base URL and
model name:

```env
LLM_ROUTER_BASE_URL=https://provider.example/v1
LLM_ROUTER_MODEL=provider-model-name
LLM_ROUTER_API_KEY=provider-api-key
```

### OpenCode Coding Agent

Configure the coding model through OpenCode. Peeky copies the repository's
`opencode.json` into each generated project before starting a job. If supported
by the OpenCode version and provider, add a model setting to that file:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "model": "provider/model-name"
}
```

Configure OpenCode authentication separately using the OpenCode-supported
provider login or API-key setup. The exact model identifier is provider
specific. Changing `opencode.json` applies to the next job and does not require
a Peeky rebuild; changing environment variables requires a Peeky restart.

## Extensibility

- Set `PEEKY_EVENT_WEBHOOK_URL` to receive JSON job lifecycle events (`job.started`, `job.completed`, `job.failed`, `job.error`). Optional: `PEEKY_EVENT_WEBHOOK_SECRET` (HMAC SHA-256 via `X-Peeky-Timestamp`/`X-Peeky-Signature`), `PEEKY_EVENT_WEBHOOK_TIMEOUT_MS` (default 5000), `PEEKY_EVENT_WEBHOOK_RETRIES` (default 2).
- Set `PEEKY_CUSTOM_COMMANDS_PATH` (default `data/custom-commands.json`) to define custom Telegram commands. Example:

```json
[
  {
    "name": "review",
    "prompt": "Review this project for bugs, missing tests, and security issues.",
    "projectName": "optional-project"
  }
]
```

Use `/commands` to list them. Running `/review focus on auth` executes the configured prompt and appends extra context. Custom commands never override built-in commands.

## Telegram Commands

Use these commands in the authorized chat:

```text
/help [command]
/start
/build project-name | Build a new feature...
/build task description
/continue project-name
/continue task description
/continue project-name | Continue implementing...
/reply session-id | Send a follow-up to an OpenCode session
/projects
/status [project-name]
/health [project-name]
/logs [project-name]
/history [project-name]
/commands
/template [project-name] | <template-id|git-url|clear>
/model [project-name] | <provider/model>
/model [project-name] | clear
/diff [project-name]
/commit [project-name] | message
/rollback [project-name]
/pr [project-name] | [title]
/delete project-name
/delete project-name confirm
/cancel [project-name]
/retry
```

`/build <task>` without `|` treats the entire text as the task. Peeky asks once
for a project name, then your next message starts the job. Names are normalized
to lowercase kebab-case (`Clocktick` becomes `clocktick`, `clock tickt` becomes
`clock-tickt`). Use `|` when you want to supply both name and task at once.

`/continue clocktick` selects the existing project and then asks what to change.
`/continue add a timer` treats the text as the task and asks which project to
continue. `/continue clocktick | add a timer` supplies both at once. `/health`
is an alias for `/status`. `/delete <project-name>` asks for confirmation;
`/delete <project-name> confirm` moves the workspace to `PEEKY_DATA_DIR/trash`
(or `PEEKY_TRASH_DIR`), then deletes the saved session, job history, and
conversation history for that project. Deletion is refused while the project has
an active or queued job. Without a project name, `/delete` uses the active
project for the confirmation prompt. All workspace operations are restricted to
`PEEKY_PROJECTS_DIR` (default `~/projects`). Unknown or malformed slash commands
return usage help instead of being routed as natural language.
`/model` sets a per-project OpenCode model override (for example
`/model clocktick | opencode/big-pickle` or `/model clocktick | openai/gpt-4o`).
Use `/model [project] | clear` to fall back to `PEEKY_OPENCODE_MODEL` or the
OpenCode default. `/status [project]` shows the current default/active model, or
per-project session, model, template, workspace, and latest job details. `/logs
[project]` shows the latest job status and log tail. `/cancel [project]` cancels a
running or queued job for the named project, defaulting to the active project.

### Project templates and third-party scaffolds

Set a template before the initial `/build`:

```text
/template web-app | nextjs
/build web-app | Add a dashboard with authentication
```

The original `react`, `node`, `python`, `rust`, and `go` templates prepend short
instructions to the OpenCode prompt. Curated scaffolds generate project files
before OpenCode starts:

| Template | Generator and prerequisites |
| --- | --- |
| `nextjs` | `create-next-app`; Node.js and `npx` |
| `vite:<variant>` | `create-vite`; Node.js and npm. Variants include `react-ts`, `vue-ts`, `svelte-ts`, `vanilla-ts`, and the other presets listed by `/template` |
| `expo` | `create-expo-app`; Node.js and `npx` |
| `django` | `django-admin startproject`; Django installed on PATH |
| `rails` | `rails new`; Ruby and Rails installed on PATH |
| `laravel` | `laravel new --php`; PHP, Composer, and Laravel CLI installed on PATH |
| `fastapi` | Official `fastapi/full-stack-fastapi-template` Git repository, including React, PostgreSQL, Docker Compose, and authentication |

Curated CLI scaffolds use reviewed executable/argument definitions, never
arbitrary user-provided shell commands. Their normal generators may download
packages and run setup steps. Peeky checks that the required executable exists
and applies a five-minute timeout by default; set `PEEKY_SCAFFOLD_TIMEOUT_MS` to
override it. Missing runtimes are reported rather than installed automatically.

To use a public Git repository as the scaffold instead:

```text
/template custom-app | https://github.com/example/react-starter
/build custom-app | Add routing and a dashboard page
```

GitHub, GitLab, and Bitbucket HTTPS repository URLs are supported. Peeky clones
the default branch shallowly, copies the files without `.git` metadata, and does
not run repository setup scripts. Embedded credentials, SSH/local URLs,
subdirectory links, and symbolic links are rejected. CLI and Git scaffolds only
run during `/build`, never during `/continue`, and refuse to overwrite a
non-empty workspace. Use a new project name if the initial scaffold fails after
creating files.

`/diff`, `/commit`, `/rollback`, and `/pr` operate on the active project when no
project name is supplied. Peeky creates a git branch per job in the project
workspace, shows branch names in completion notifications, and uses the local
`git` and `gh` CLIs for commit/PR operations. `/cancel` also clears any pending
clarification.

Natural-language messages can be used when the intent-router API key is
configured. Peeky keeps the last few turns of each chat so follow-up answers are
resolved against the question it just asked; it will not repeat questions you
already answered. If a message is ambiguous, Peeky asks one focused question and
keeps the pending request for the next message.

While Peeky is routing or running a job, Telegram shows its native animated
`typing...` indicator. The indicator is refreshed periodically and stops when
the request completes or fails. It is visual feedback only; final responses
are sent when OpenCode finishes.

## Self-hosting

### Docker

```bash
cp .env.example .env  # or create .env
docker compose up --build
```

Mount your projects directory and `data/` for persistence. Configure OpenCode/LLM credentials in `.env`.

### CI

GitHub Actions workflow at `.github/workflows/ci.yml` runs build, typecheck, and unit tests on push/PR.

## Development

Run the bridge in the foreground:

```bash
npx tsx src/server.ts
```

Run the type check:

```bash
npm test
```

Create the production JavaScript build:

```bash
npm run build
```

Building does not restart an already running server. Restart the service after
building if it is managed by launchd.

## Install As A macOS Service

From the repository root:

```bash
./scripts/install-launchd.sh
```

The installer builds `dist/server.js`, creates:

```text
~/Library/LaunchAgents/com.peeky.bridge.plist
```

and starts the per-user launch agent. The service starts after login and is
restarted by launchd if the process exits. It does not watch source files or
automatically restart after `npm run build`.

To rebuild and restart after code or environment changes, run:

```bash
./scripts/install-launchd.sh
```

To restart an already-built service without rebuilding:

```bash
launchctl kickstart -k "gui/$(id -u)/com.peeky.bridge"
```

Check service state:

```bash
launchctl print "gui/$(id -u)/com.peeky.bridge"
```

View logs:

```bash
tail -f logs/bridge.out.log logs/bridge.err.log
```

Uninstall the service without deleting application data:

```bash
./scripts/install-launchd.sh uninstall
```

## Security Notes

Peeky is intended for trusted local use on projects you control.

- OpenCode can execute code in the target project. There is no OS sandbox; run Peeky as a normal unprivileged user and do not point it at untrusted repositories.
- The bridge secrets and Telegram/router webhook secrets are not passed to OpenCode or scaffold commands. Provider credentials needed by OpenCode are passed to OpenCode only; treat prompts as code-execution-capable.
- Keep `.env`, `data/`, `sessions.json`, and job logs private. They may contain local paths or sensitive context. If a secret was ever committed or shared, rotate it.
- Use the official `opencode` binary from a trusted source. Peeky refuses unsafe project paths/symlinks and canonicalizes project names/workspaces.
- Remote router/webhook URLs must use HTTPS outside localhost. The HTTP bridge has a 64 KB JSON body limit and enforces queue/concurrency limits.

## Runtime Data

Persistent SQLite data is stored in:

```text
data/peeky.sqlite
```

Existing project sessions in `sessions.json` are migrated to SQLite on the
first startup. Queued jobs survive restarts. Jobs interrupted while running
are marked failed rather than automatically replayed.

During active jobs, Peeky prevents macOS sleep with `caffeinate`. Pending
Telegram updates are discarded when the service starts so old messages are not
executed after a restart.

Each project is created under:

```text
~/projects/<project-name>
```

OpenCode logs are written to `opencode-run.jsonl` inside the project directory.

## Troubleshooting

### No Telegram response

- Confirm `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are correct.
- Confirm the launch agent is running with `launchctl print`.
- Check `logs/bridge.err.log`.
- Restart after changing `.env`.

### Natural-language requests ask for slash commands

Set `LLM_ROUTER_API_KEY`, `LLM_ROUTER_BASE_URL`, and `LLM_ROUTER_MODEL`, then
restart Peeky. `LLM_ROUTER_FALLBACK_MODEL` is optional and is tried when the
primary model request fails. Slash commands work without the router.

### OpenCode model or authentication errors

Run `opencode` directly and configure its provider credentials and model. Peeky
only launches the CLI; it does not supply the coding model credentials.

### New code is not running

Run `npm run build`, then restart the launch agent with:

```bash
launchctl kickstart -k "gui/$(id -u)/com.peeky.bridge"
```

### Security

Never commit `.env`, Telegram bot tokens, provider API keys, webhook tokens, or
bridge tokens. If a credential is exposed, revoke or rotate it immediately.

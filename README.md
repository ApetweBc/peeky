# Peeky

Peeky is a local Telegram bridge for running OpenCode jobs on a Mac.

## Requirements

- macOS
- Node.js 24 or newer
- OpenCode available as `opencode`
- VS Code CLI available as `code` (optional)
- Telegram and bridge settings configured in `.env`

## Development

Run the bridge in the foreground:

```bash
npx tsx src/server.ts
```

Run checks and create the production build:

```bash
npm test
npm run build
```

## Install As A macOS Service

The installer builds Peeky and registers a per-user `launchd` agent. It starts
Peeky after login and restarts it if the process exits.

From the repository root:

```bash
./scripts/install-launchd.sh
```

The installer creates:

```text
~/Library/LaunchAgents/com.peeky.bridge.plist
```

View service logs:

```bash
tail -f logs/bridge.out.log logs/bridge.err.log
```

Remove the service without deleting project data:

```bash
./scripts/install-launchd.sh uninstall
```

The service runs after the user logs in because Peeky opens VS Code and runs
OpenCode in the user's home directory.

## Runtime Data

Persistent SQLite data is stored in:

```text
data/peeky.sqlite
```

Existing project sessions in `sessions.json` are migrated to SQLite on the
first startup. Queued jobs survive restarts; interrupted running jobs are
marked failed rather than automatically replayed.

During active OpenCode jobs, macOS sleep is prevented with `caffeinate`.
Pending Telegram updates are discarded when the service starts, preventing
old messages from being executed after a restart.

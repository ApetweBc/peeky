# Peeky Launch Agent

Install the per-user macOS service from the repository root:

```bash
./scripts/install-launchd.sh
```

The installer builds `dist/server.js`, writes the user-specific plist to
`~/Library/LaunchAgents/com.peeky.bridge.plist`, and starts it with `launchd`.

View service logs with:

```bash
tail -f logs/bridge.out.log logs/bridge.err.log
```

Remove the service without deleting application data:

```bash
./scripts/install-launchd.sh uninstall
```

The agent starts after the user logs in. This is intentional because Peeky
opens VS Code and runs jobs in the user's home directory.

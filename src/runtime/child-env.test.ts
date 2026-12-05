import test from "node:test";
import assert from "node:assert/strict";
import { createGitEnv, createOpenCodeEnv } from "./child-env.js";

test("child environments allow coding credentials but block Peeky secrets", () => {
  const keys = [
    "BRIDGE_TOKEN",
    "TELEGRAM_BOT_TOKEN",
    "LLM_ROUTER_API_KEY",
    "NOTIFY_WEBHOOK_TOKEN",
    "PEEKY_EVENT_WEBHOOK_SECRET",
    "OPENAI_API_KEY",
    "GITHUB_TOKEN",
    "CUSTOM_PROVIDER_KEY",
    "PEEKY_OPENCODE_ENV_ALLOWLIST",
  ];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  process.env.BRIDGE_TOKEN = "bridge-secret";
  process.env.TELEGRAM_BOT_TOKEN = "telegram-secret";
  process.env.LLM_ROUTER_API_KEY = "router-secret";
  process.env.NOTIFY_WEBHOOK_TOKEN = "notify-secret";
  process.env.PEEKY_EVENT_WEBHOOK_SECRET = "event-secret";
  process.env.OPENAI_API_KEY = "coding-secret";
  process.env.GITHUB_TOKEN = "github-secret";
  process.env.CUSTOM_PROVIDER_KEY = "custom-secret";
  process.env.PEEKY_OPENCODE_ENV_ALLOWLIST = "CUSTOM_PROVIDER_KEY,BRIDGE_TOKEN";
  try {
    const openCode = createOpenCodeEnv();
    assert.equal(openCode.OPENAI_API_KEY, "coding-secret");
    assert.equal(openCode.CUSTOM_PROVIDER_KEY, "custom-secret");
    assert.equal(openCode.BRIDGE_TOKEN, undefined);
    assert.equal(openCode.TELEGRAM_BOT_TOKEN, undefined);
    assert.equal(openCode.LLM_ROUTER_API_KEY, undefined);
    assert.equal(openCode.NOTIFY_WEBHOOK_TOKEN, undefined);
    assert.equal(openCode.PEEKY_EVENT_WEBHOOK_SECRET, undefined);
    assert.equal(openCode.GITHUB_TOKEN, undefined);

    const github = createGitEnv(true);
    assert.equal(github.GITHUB_TOKEN, "github-secret");
    assert.equal(github.BRIDGE_TOKEN, undefined);
    assert.equal(github.TELEGRAM_BOT_TOKEN, undefined);
  } finally {
    for (const key of keys) {
      const value = previous[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

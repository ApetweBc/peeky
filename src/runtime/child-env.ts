const BASE_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "PYENV_ROOT",
  "RBENV_ROOT",
  "ASDF_DATA_DIR",
  "MISE_DATA_DIR",
  "VOLTA_HOME",
  "NVM_DIR",
  "COMPOSER_HOME",
  "SSH_AUTH_SOCK",
  "SSL_CERT_FILE",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
];

const OPENCODE_KEYS = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "OPENROUTER_API_KEY",
  "TOGETHER_API_KEY",
  "COHERE_API_KEY",
  "DEEPSEEK_API_KEY",
  "XAI_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_ENDPOINT",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_REGION",
  "AWS_DEFAULT_REGION",
  "AWS_PROFILE",
  "GIT_SSH_COMMAND",
  "GIT_SSL_CAINFO",
];

const BLOCKED_KEYS = new Set([
  "BRIDGE_TOKEN",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
  "LLM_ROUTER_API_KEY",
  "NOTIFY_WEBHOOK_URL",
  "NOTIFY_WEBHOOK_TOKEN",
  "PEEKY_EVENT_WEBHOOK_URL",
  "PEEKY_EVENT_WEBHOOK_SECRET",
]);

function copyKeys(target: NodeJS.ProcessEnv, keys: string[]): void {
  for (const key of keys) {
    if (BLOCKED_KEYS.has(key)) continue;
    const value = process.env[key];
    if (value !== undefined) target[key] = value;
  }
}

export function createChildEnv(additionalKeys: string[] = []): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  copyKeys(env, BASE_KEYS);
  copyKeys(env, additionalKeys);
  return env;
}

export function createOpenCodeEnv(): NodeJS.ProcessEnv {
  const env = createChildEnv(OPENCODE_KEYS);
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("OPENCODE_") && !BLOCKED_KEYS.has(key)) {
      env[key] = process.env[key];
    }
  }
  const additional = process.env.PEEKY_OPENCODE_ENV_ALLOWLIST ?? "";
  copyKeys(
    env,
    additional
      .split(",")
      .map((key) => key.trim())
      .filter((key) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
  );
  return env;
}

export function createGitEnv(includeGitHubCredentials = false): NodeJS.ProcessEnv {
  return createChildEnv([
    "GIT_SSH_COMMAND",
    "GIT_SSL_CAINFO",
    ...(includeGitHubCredentials
      ? ["GH_TOKEN", "GITHUB_TOKEN", "GH_CONFIG_DIR", "GH_HOST"]
      : []),
  ]);
}

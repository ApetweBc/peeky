const SECRET_KEYS = [
  "BRIDGE_TOKEN",
  "TELEGRAM_BOT_TOKEN",
  "LLM_ROUTER_API_KEY",
  "NOTIFY_WEBHOOK_TOKEN",
  "PEEKY_EVENT_WEBHOOK_SECRET",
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
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "GITHUB_TOKEN",
  "GH_TOKEN",
];

export function redactSecrets(text: string): string {
  let redacted = text;
  for (const key of SECRET_KEYS) {
    const value = process.env[key];
    if (value && value.length >= 4) redacted = redacted.split(value).join("[redacted]");
  }
  return redacted;
}

import { fetchTextWithLimit } from "../runtime/fetch.js";
import { redactSecrets } from "../runtime/redact.js";
import { requireSecureRemoteUrl } from "../runtime/url.js";

export type JobStatus = "completed" | "failed";

export interface JobNotificationPayload {
  status: JobStatus;
  projectName: string;
  workspaceDir?: string;
  gitBranch?: string | null;
  exitCode?: number | null;
  errors?: string[];
  toolsUsed?: string[];
  finalText?: string;
  sessionId?: string | null;
}

function truncate(text: string, maxLength: number): string {
  const cleaned = text.trim();
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, maxLength - 3)}...`;
}

export function formatJobNotification(payload: JobNotificationPayload): string {
  const icon = payload.status === "completed" ? "✅" : "❌";
  const toolsLine =
    payload.toolsUsed && payload.toolsUsed.length > 0
      ? payload.toolsUsed.join(", ")
      : "none";
  const sessionLine = payload.sessionId ?? "none";

  const lines: string[] = [
    `${icon} OpenCode ${payload.status.toUpperCase()}: ${payload.projectName}`,
    `Session: ${sessionLine}`,
    `Branch: ${payload.gitBranch ?? "none"}`,
    `Tools: ${toolsLine}`,
  ];

  if (payload.finalText) {
    lines.push("", "Summary:", truncate(redactSecrets(payload.finalText), 700));
  }

  if ((payload.errors?.length ?? 0) > 0) {
    lines.push("", "Errors:", truncate(redactSecrets(payload.errors?.join("\n") ?? ""), 500));
  }

  return lines.join("\n");
}


export async function sendJobNotification(
  payload: JobNotificationPayload
): Promise<void> {
  const message = formatJobNotification(payload);
  const webhookUrl = process.env.NOTIFY_WEBHOOK_URL;
  const notifyToken = process.env.NOTIFY_WEBHOOK_TOKEN;
  const telegramToken = process.env.TELEGRAM_BOT_TOKEN;
  const telegramChatId = process.env.TELEGRAM_CHAT_ID;

  if (telegramToken && telegramChatId) {
    const tgUrl = `https://api.telegram.org/bot${telegramToken}/sendMessage`;
    const tgResponse = await fetchTextWithLimit(
      tgUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: telegramChatId,
          text: message,
        }),
      },
      10_000,
      64 * 1024
    );

    if (!tgResponse.ok) {
      throw new Error(`Telegram sendMessage failed (${tgResponse.status}): ${tgResponse.text.slice(0, 500)}`);
    }
  }

  if (!webhookUrl) {
    return;
  }

  const url = requireSecureRemoteUrl(webhookUrl, "NOTIFY_WEBHOOK_URL").toString();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (notifyToken) {
    headers["Authorization"] = `Bearer ${notifyToken}`;
  }

  const response = await fetchTextWithLimit(
    url,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        text: message,
        projectName: payload.projectName,
        sessionId: payload.sessionId,
        status: payload.status,
      }),
    },
    10_000,
    64 * 1024
  );

  if (!response.ok) {
    throw new Error(`Notification webhook failed (${response.status}): ${response.text.slice(0, 500)}`);
  }
}

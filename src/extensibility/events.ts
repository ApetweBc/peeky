import { createHmac } from "node:crypto";
import { requireSecureRemoteUrl } from "../runtime/url.js";

export type PeekyEvent = {
  type: string;
  timestamp: string;
  [key: string]: unknown;
};

function signPayload(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

function isRetryable(status: number): boolean {
  return status === 429 || status >= 500;
}

export async function emitPeekyEvent(
  event: Omit<PeekyEvent, "timestamp"> & { type: string }
): Promise<void> {
  const webhookUrl = process.env.PEEKY_EVENT_WEBHOOK_URL;
  if (!webhookUrl) return;
  let url: URL;
  try {
    url = requireSecureRemoteUrl(webhookUrl, "PEEKY_EVENT_WEBHOOK_URL");
  } catch (err) {
    console.warn("Peeky event webhook invalid URL:", err instanceof Error ? err.message : String(err));
    return;
  }

  const payload: PeekyEvent = { ...event, timestamp: new Date().toISOString() };
  const body = JSON.stringify(payload);
  const secret = process.env.PEEKY_EVENT_WEBHOOK_SECRET;
  const timeoutMs = Math.max(1000, Number(process.env.PEEKY_EVENT_WEBHOOK_TIMEOUT_MS ?? 5000));
  const retries = Math.max(0, Number(process.env.PEEKY_EVENT_WEBHOOK_RETRIES ?? 2));

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (secret) {
        headers["X-Peeky-Timestamp"] = payload.timestamp;
        headers["X-Peeky-Signature"] = `sha256=${signPayload(secret, payload.timestamp, body)}`;
      }
      const res = await fetch(url, {
        method: "POST",
        headers,
        body,
        signal: controller.signal,
      });
      if (res.ok) return;
      if (!isRetryable(res.status) || attempt === retries) {
        console.warn(`Peeky event webhook failed (${res.status})`);
        return;
      }
    } catch (err) {
      if (attempt === retries) {
        console.warn("Peeky event webhook failed:", err);
        return;
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

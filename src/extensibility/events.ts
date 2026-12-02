export type PeekyEvent = {
  type: string;
  timestamp: string;
  [key: string]: unknown;
};

export async function emitPeekyEvent(
  event: Omit<PeekyEvent, "timestamp"> & { type: string }
): Promise<void> {
  const payload: PeekyEvent = { ...event, timestamp: new Date().toISOString() };
  const webhookUrl = process.env.PEEKY_EVENT_WEBHOOK_URL;
  if (!webhookUrl) return;
  try {
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    console.warn("Peeky event webhook failed:", err);
  }
}

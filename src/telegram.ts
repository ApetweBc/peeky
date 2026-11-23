import { parseChatCommand } from "./command-parser.js";
import { runOpenCodeJob } from "./runner.js";
import { sendJobNotification } from "./notify.js";

interface TelegramUpdate {
  update_id: number;
  message?: {
    text?: string;
    chat: { id: number };
    from?: { id: number };
  };
}

export function startTelegramPoller(): void {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const allowedChatId = process.env.TELEGRAM_CHAT_ID;

  if (!token || !allowedChatId) {
    console.log("Telegram poller skipped (TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not set)");
    return;
  }

  let offset = 0;

  const sendReply = async (chatId: number, text: string) => {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
  };

  const poll = async () => {
    try {
      const url = `https://api.telegram.org/bot${token}/getUpdates?timeout=25&offset=${offset}`;
      const res = await fetch(url);
      if (res.ok) {
        const data = (await res.json()) as { result?: TelegramUpdate[] };
        for (const update of data.result ?? []) {
          offset = update.update_id + 1;
          const msg = update.message;
          if (!msg?.text) continue;

          const senderChatId = String(msg.chat.id);
          if (senderChatId !== allowedChatId) {
            console.warn(`Ignored message from unauthorized chat ID: ${senderChatId}`);
            continue;
          }

          const parsed = parseChatCommand(msg.text);
          if (!parsed) {
            await sendReply(
              msg.chat.id,
              "Use:\n/build <project-name> | <prompt>\nor\n/reply <session-id> | <prompt>"
            );
            continue;
          }

          await sendReply(
            msg.chat.id,
            `🚀 Started ${parsed.projectName} on your Mac...`
          );

          runOpenCodeJob(parsed)
            .then(async (result) => {
              const status =
                result.exitCode === 0 && result.summary.errors.length === 0
                  ? "completed"
                  : "failed";
              await sendJobNotification({
                projectName: parsed.projectName,
                workspaceDir: result.workspaceDir,
                status,
                exitCode: result.exitCode,
                sessionId: result.summary.sessionId,
                toolsUsed: result.summary.toolsUsed,
                finalText: result.summary.finalText,
                errors: result.summary.errors,
              });
            })
            .catch(async (err) => {
              await sendReply(
                msg.chat.id,
                `❌ Runner error: ${err instanceof Error ? err.message : String(err)}`
              );
            });
        }
      }
    } catch (err) {
      console.error("Telegram poll error:", err);
    } finally {
      setTimeout(poll, 500);
    }
  };

  console.log("Telegram poller started");
  void poll();
}
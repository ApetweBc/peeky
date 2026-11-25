import {
  getProjectSession,
  listProjectSessions,
  saveProjectSession,
} from "./session-store.js";

import { enqueueOpenCodeJob } from "./job-queue.js";
import { parseChatCommand } from "./command-parser.js";
import { routeNaturalLanguageMessage } from "./intent-router.js";
import { runOpenCodeJob } from "./runner.js";
import { sendJobNotification } from "./notify.js";

interface TelegramUpdate {
  update_id: number;
  message?: {
    date?: number;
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
          // Telegram `msg.date` is Unix time in seconds; ignore messages older than 120s
          const maxAgeSeconds = Number(process.env.TELEGRAM_MAX_MESSAGE_AGE_SEC ?? 120);
          if (msg.date && Math.floor(Date.now() / 1000) - msg.date > maxAgeSeconds) {
            console.log(`Skipped stale Telegram message (${msg.text.slice(0, 40)}...)`);
            continue;
          }

          const senderChatId = String(msg.chat.id);
          if (senderChatId !== allowedChatId) {
            console.warn(`Ignored message from unauthorized chat ID: ${senderChatId}`);
            continue;
          }

          // --- REPLACE OLD `const parsed = ...` & `if (!parsed)` WITH THIS ---
          let resolvedCommand = parseChatCommand(msg.text);

          if (!resolvedCommand) {
            const routed = await routeNaturalLanguageMessage(msg.text);

            if (routed.type === "list") {
              resolvedCommand = { type: "list" };
            } else if (routed.type === "clarify") {
              await sendReply(msg.chat.id, routed.message);
              continue;
            } else {
              resolvedCommand = {
                type: "run",
                mode: routed.mode,
                projectName: routed.projectName,
                prompt: routed.prompt,
              };
            }
          }
          // -------------------------------------------------------------------

          if (resolvedCommand.type === "list") {
            const sessions = await listProjectSessions();
            if (sessions.length === 0) {
              await sendReply(msg.chat.id, "No saved project sessions yet.");
            } else {
              const listText = sessions
                .map((s) => `• ${s.projectName} (${s.sessionId})`)
                .join("\n");
              await sendReply(msg.chat.id, `Saved projects:\n${listText}`);
            }
            continue;
          }

          let sessionId = resolvedCommand.sessionId;
          if (resolvedCommand.mode === "continue") {
            const existing = await getProjectSession(resolvedCommand.projectName);
            if (!existing) {
              await sendReply(
                msg.chat.id,
                `No saved session found for "${resolvedCommand.projectName}". Use /build first or check /projects.`
              );
              continue;
            }
            sessionId = existing.sessionId;
          }

          const { position, promise } = enqueueOpenCodeJob({
            projectName: resolvedCommand.projectName,
            prompt: resolvedCommand.prompt,
            ...(sessionId !== undefined ? { sessionId } : {}),
          });

          const statusPrefix =
            position > 0
              ? `⏳ Queued ${resolvedCommand.projectName} (waiting for active run to finish)...`
              : `🚀 ${resolvedCommand.mode === "continue" ? "Continuing" : "Starting"} ${resolvedCommand.projectName} on your Mac...`;

          await sendReply(msg.chat.id, statusPrefix);

          promise
            .then(async (result) => {
              if (result.summary.sessionId && resolvedCommand.mode !== "reply") {
                await saveProjectSession({
                  projectName: resolvedCommand.projectName,
                  sessionId: result.summary.sessionId,
                  workspaceDir: result.workspaceDir,
                });
              }

              const status =
                result.exitCode === 0 && result.summary.errors.length === 0
                  ? "completed"
                  : "failed";
              await sendJobNotification({
                projectName: resolvedCommand.projectName,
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
      console.error("Telegram poller error:", err);
    }
  };

  console.log("Telegram poller started");
  void poll();
}

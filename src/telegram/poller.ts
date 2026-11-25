import {
  getProjectSession,
  listProjectSessions,
  saveProjectSession,
} from "../persistence/session-store.js";

import { enqueueOpenCodeJob, getQueuedJobStatus } from "../jobs/queue.js";
import { stopProjectJob } from "../jobs/runner.js";
import { parseChatCommand } from "./command-parser.js";
import {
  getConversation,
  updateConversation,
} from "../persistence/conversation-store.js";
import { routeNaturalLanguageMessage } from "./intent-router.js";
import { sendJobNotification } from "../notifications/notify.js";

interface TelegramUpdate {
  update_id: number;
  message?: {
    date?: number;
    text?: string;
    chat: { id: number };
    from?: { id: number };
  };
  callback_query?: {
    id: string;
    data?: string;
    message?: { chat: { id: number }; text?: string };
  };
}

export function startTelegramPoller(signal: AbortSignal): void {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const allowedChatId = process.env.TELEGRAM_CHAT_ID;

  if (!token || !allowedChatId) {
    console.log("Telegram poller skipped (TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not set)");
    return;
  }

  let offset = 0;
  const lastJobs = new Map<string, { projectName: string; prompt: string; sessionId?: string }>();
  const lastMessageAt = new Map<string, number>();
  const maxMessageLength = Number(process.env.TELEGRAM_MAX_MESSAGE_LENGTH ?? 12_000);
  const minMessageIntervalMs = Number(process.env.TELEGRAM_MIN_MESSAGE_INTERVAL_MS ?? 750);

  const sendReply = async (
    chatId: number,
    text: string,
    replyMarkup?: object
  ): Promise<number | undefined> => {
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }),
    });
    if (!response.ok) return undefined;
    const data = (await response.json()) as { result?: { message_id?: number } };
    return data.result?.message_id;
  };

  const editReply = async (chatId: number, messageId: number, text: string) => {
    await fetch(`https://api.telegram.org/bot${token}/editMessageText`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, message_id: messageId, text }),
    }).catch(() => undefined);
  };

  const startTypingIndicator = (chatId: number): (() => void) => {
    const sendTypingAction = async () => {
      try {
        const response = await fetch(`https://api.telegram.org/bot${token}/sendChatAction`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, action: "typing" }),
        });

        if (!response.ok) {
          console.warn(`Telegram typing action failed (${response.status})`);
        }
      } catch (err) {
        console.warn("Telegram typing action error:", err);
      }
    };

    // Telegram expires chat actions after a few seconds, so refresh while work runs.
    void sendTypingAction();
    const timer = setInterval(() => void sendTypingAction(), 4_000);
    return () => clearInterval(timer);
  };

  const normalizeText = (text: string): string =>
    text.trim().toLowerCase().replace(/^['"]|['"]$/g, "");

  const isConfirmation = (text: string): boolean =>
    /^(yes|y|continue|go ahead|proceed|do it|sure|okay|ok)[.!]?$/i.test(text.trim());

  const findProject = async (text: string) => {
    const normalized = normalizeText(text);
    const projects = await listProjectSessions();
    return projects.find((project) => project.projectName.toLowerCase() === normalized);
  };

  const dropPendingUpdates = async (): Promise<void> => {
    let drainOffset = 0;
    let discarded = 0;

    while (!signal.aborted) {
      const url =
        `https://api.telegram.org/bot${token}/getUpdates` +
        `?timeout=0&limit=100&offset=${drainOffset}`;
      const res = await fetch(url, { signal });
      if (!res.ok) {
        throw new Error(`Telegram startup drain failed (${res.status})`);
      }

      const data = (await res.json()) as { result?: TelegramUpdate[] };
      const updates = data.result ?? [];
      if (updates.length === 0) break;

      discarded += updates.length;
      drainOffset = (updates.at(-1)?.update_id ?? drainOffset - 1) + 1;
    }

    offset = drainOffset;
    if (discarded > 0) {
      console.log(`Discarded ${discarded} pending Telegram update(s) on startup`);
    }
  };

  const poll = async () => {
    while (!signal.aborted) {
      try {
        await dropPendingUpdates();
        break;
      } catch (err) {
        if (!signal.aborted) {
          console.error("Telegram startup drain error:", err);
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
    }

    while (!signal.aborted) {
      try {
        const url = `https://api.telegram.org/bot${token}/getUpdates?timeout=25&offset=${offset}`;
        const res = await fetch(url, { signal });
        if (res.ok) {
          const data = (await res.json()) as { result?: TelegramUpdate[] };
          for (const update of data.result ?? []) {
            if (signal.aborted) break;
          offset = update.update_id + 1;
          const callback = update.callback_query;
          if (callback) {
            await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ callback_query_id: callback.id }),
            });
          }
          const msg = update.message ?? callback?.message;
          const messageText = update.message?.text ??
            (callback?.data === "cancel" ? "/cancel" : callback?.data === "retry" ? "/retry" : undefined);
          if (!msg || !messageText) continue;
          // Telegram `msg.date` is Unix time in seconds; ignore messages older than 120s
          const maxAgeSeconds = Number(process.env.TELEGRAM_MAX_MESSAGE_AGE_SEC ?? 120);
          const messageDate = update.message?.date;
          if (messageDate && Math.floor(Date.now() / 1000) - messageDate > maxAgeSeconds) {
            console.log(`Skipped stale Telegram message (${messageText.slice(0, 40)}...)`);
            continue;
          }

           const senderChatId = String(msg.chat.id);
          if (senderChatId !== allowedChatId) {
            console.warn(`Ignored message from unauthorized chat ID: ${senderChatId}`);
             continue;
           }

          if (messageText.length > maxMessageLength) {
            await sendReply(msg.chat.id, `Message is too long. Maximum length is ${maxMessageLength} characters.`);
            continue;
          }

          const now = Date.now();
          const previousMessageAt = lastMessageAt.get(senderChatId) ?? 0;
          if (now - previousMessageAt < minMessageIntervalMs) {
            await sendReply(msg.chat.id, "Please wait a moment before sending another request.");
            continue;
          }
          lastMessageAt.set(senderChatId, now);

          const stopTypingIndicator = startTypingIndicator(msg.chat.id);

          try {
           const conversation = getConversation(senderChatId);
          let resolvedCommand = parseChatCommand(messageText);

          if (resolvedCommand?.type === "status") {
            const jobs = getQueuedJobStatus();
            await sendReply(
              msg.chat.id,
              jobs.length === 0
                ? "No active or queued jobs."
                : jobs
                    .map((job) => `${job.running ? "🚀 Running" : "⏳ Queued"}: ${job.projectName}`)
                    .join("\n")
            );
            stopTypingIndicator();
            continue;
          }

          if (resolvedCommand?.type === "cancel") {
            const projectName = conversation.activeProject;
            const cancelled = projectName ? stopProjectJob(projectName) : false;
            await sendReply(
              msg.chat.id,
              cancelled ? `🛑 Cancelling ${projectName}...` : "No active job to cancel."
            );
            stopTypingIndicator();
            continue;
          }

          if (resolvedCommand?.type === "retry") {
            const previous = lastJobs.get(senderChatId);
            if (!previous) {
              await sendReply(msg.chat.id, "No previous job available to retry.");
              stopTypingIndicator();
              continue;
            }
            resolvedCommand = {
              type: "run",
              mode: "continue",
              projectName: previous.projectName,
              prompt: previous.prompt,
              ...(previous.sessionId ? { sessionId: previous.sessionId } : {}),
            };
          }

          if (!resolvedCommand) {
            const pendingProject = conversation.pendingPrompt
              ? await findProject(messageText)
              : undefined;

            if (conversation.pendingPrompt && pendingProject) {
              resolvedCommand = {
                type: "run",
                mode: "continue",
                projectName: pendingProject.projectName,
                prompt: conversation.pendingPrompt,
                sessionId: pendingProject.sessionId,
              };
            } else if (
              conversation.pendingPrompt &&
              conversation.activeProject &&
              isConfirmation(messageText)
            ) {
              resolvedCommand = {
                type: "run",
                mode: "continue",
                projectName: conversation.activeProject,
                prompt: conversation.pendingPrompt,
              };
            }

            if (!resolvedCommand) {
              const routed = await routeNaturalLanguageMessage(messageText, {
                activeProject: conversation.activeProject,
                pendingPrompt: conversation.pendingPrompt,
              });

              if (routed.type === "list") {
                resolvedCommand = { type: "list" };
              } else if (routed.type === "clarify") {
                updateConversation(senderChatId, {
                  pendingPrompt: routed.pendingPrompt,
                });
                await sendReply(msg.chat.id, routed.message);
                stopTypingIndicator();
                continue;
              } else {
                resolvedCommand = {
                  type: "run",
                  mode: routed.mode,
                  projectName: routed.projectName,
                  prompt: routed.prompt,
                  ...(routed.sessionId !== undefined
                    ? { sessionId: routed.sessionId }
                    : {}),
                };
              }
            }
          }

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
            stopTypingIndicator();
            continue;
          }

          if (resolvedCommand.type !== "run") {
            stopTypingIndicator();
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
              stopTypingIndicator();
              continue;
            }
            sessionId = existing.sessionId;
          }

          updateConversation(senderChatId, {
            activeProject: resolvedCommand.projectName,
            activeSessionId: sessionId ?? null,
            pendingPrompt: null,
          });

          let progressMessageId: number | undefined;
          let lastProgress = "";
          let progressTimer: ReturnType<typeof setTimeout> | undefined;
          const updateProgress = (message: string) => {
            lastProgress = message;
            if (!progressMessageId || progressTimer) return;
            progressTimer = setTimeout(() => {
              progressTimer = undefined;
              if (progressMessageId && lastProgress) {
                void editReply(msg.chat.id, progressMessageId, `🚀 ${lastProgress}`);
              }
            }, 300);
          };

          const { position, promise } = enqueueOpenCodeJob({
            projectName: resolvedCommand.projectName,
            prompt: resolvedCommand.prompt,
            onProgress: updateProgress,
            ...(sessionId !== undefined ? { sessionId } : {}),
          });
          lastJobs.set(senderChatId, {
            projectName: resolvedCommand.projectName,
            prompt: resolvedCommand.prompt,
            ...(sessionId !== undefined ? { sessionId } : {}),
          });

          const statusPrefix =
            position > 0
              ? `⏳ Queued ${resolvedCommand.projectName} (waiting for active run to finish)...`
              : `🚀 ${resolvedCommand.mode === "continue" ? "Continuing" : "Starting"} ${resolvedCommand.projectName} on your Mac...`;

          progressMessageId = await sendReply(msg.chat.id, statusPrefix, {
            inline_keyboard: [[{ text: "Cancel", callback_data: "cancel" }]],
          });

          promise
            .then(async (result) => {
              if (result.summary.sessionId && resolvedCommand.mode !== "reply") {
                  await saveProjectSession({
                    projectName: resolvedCommand.projectName,
                    sessionId: result.summary.sessionId,
                    workspaceDir: result.workspaceDir,
                  });
                  updateConversation(senderChatId, {
                    activeProject: resolvedCommand.projectName,
                    activeSessionId: result.summary.sessionId,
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
             }).catch(async (err) => {
               console.error("Job notification failed:", err);
               await sendReply(msg.chat.id, "⚠️ The job finished, but its final notification could not be delivered.");
             })
            .catch(async (err) => {
              await sendReply(
                msg.chat.id,
                `❌ Job failed: ${err instanceof Error ? err.message : String(err)}`,
                { inline_keyboard: [[{ text: "Retry", callback_data: "retry" }]] }
              );
            })
            .finally(() => {
              if (progressTimer) clearTimeout(progressTimer);
              stopTypingIndicator();
            });
          } catch (err) {
            stopTypingIndicator();
            throw err;
          }
        }
      }
      } catch (err) {
        if (!signal.aborted) {
          console.error("Telegram poller error:", err);
        }
      }

      // Avoid a tight retry loop if Telegram is unavailable.
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  };

  console.log("Telegram poller started");
  void poll();
}

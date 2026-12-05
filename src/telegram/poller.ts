import fs from "node:fs/promises";
import path from "node:path";

import {
  deleteProjectSession,
  deleteProjectWorkspace,
  getProjectModel,
  getProjectSession,
  getProjectTemplate,
  getProjectWorkspacePath,
  listProjectSessions,
  saveProjectSession,
  setProjectModel,
  setProjectTemplate,
} from "../persistence/session-store.js";
import { applyTemplate, listTemplateIds } from "../templates/project-templates.js";
import { listScaffoldIds, resolveProjectTemplate } from "../templates/scaffolds.js";
import { loadCustomCommands } from "../extensibility/custom-commands.js";
import {
  deleteJobsForProject,
  getJobById,
  getLatestJobForProject,
  listJobsForProject,
  markQueuedJobCancelled,
} from "../persistence/job-store.js";
import {
  deleteProjectConversationData,
  appendConversationMessage,
  getConversation,
  getConversationHistory,
  updateConversation,
} from "../persistence/conversation-store.js";

import {
  beginProjectDeletion,
  cancelQueuedJob,
  endProjectDeletion,
  enqueueOpenCodeJob,
  getQueuedJobStatus,
} from "../jobs/queue.js";
import { stopProjectJob } from "../jobs/runner.js";
import { readLogTail } from "../jobs/log-tail.js";
import { redactSecrets } from "../runtime/redact.js";
import { fetchTextWithLimit } from "../runtime/fetch.js";
import { envText } from "../runtime/env.js";
import {
  commitAllChanges,
  createPullRequest,
  getGitDiffSummary,
  rollbackChanges,
} from "../git/workflow.js";
import { parseChatCommand, type ParsedChatCommand } from "./command-parser.js";
import {
  clarificationForSlot,
  normalizeProjectName,
  resolveFollowUp,
  type KnownProject,
} from "./conversation-flow.js";
import { routeNaturalLanguageMessage } from "./intent-router.js";
import {
  formatJobNotification,
  sendJobNotification,
  type JobNotificationPayload,
} from "../notifications/notify.js";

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
    from?: { id: number };
    message?: { chat: { id: number }; text?: string };
  };
}

type CommandIntent =
  | { type: "list" | "retry" | "commands" }
  | { type: "cancel"; projectName: string | null }
  | { type: "status"; projectName: string | null }
  | {
      type: "run";
      mode: "build" | "continue" | "reply";
      projectName: string;
      prompt: string;
      sessionId?: string;
    };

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
  const retriedJobs = new Set<string>();
const maxMessageLength = Number(process.env.TELEGRAM_MAX_MESSAGE_LENGTH || 3_500);
const minMessageIntervalMs = Number(process.env.TELEGRAM_MIN_MESSAGE_INTERVAL_MS || 800);

  const sendReply = async (
    chatId: number,
    text: string,
    replyMarkup?: object
  ): Promise<number | undefined> => {
    const response = await fetchTextWithLimit(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        }),
      },
      10_000,
      64 * 1024
    );
    if (!response.ok) return undefined;
    const data = JSON.parse(response.text) as { result?: { message_id?: number } };
    return data.result?.message_id;
  };

  const reply = async (
    chatId: number,
    text: string,
    replyMarkup?: object
  ): Promise<number | undefined> => {
    const messageId = await sendReply(chatId, text, replyMarkup);
    if (messageId !== undefined) {
      appendConversationMessage(String(chatId), "assistant", text);
    }
    return messageId;
  };

  const resetPending = (chatId: string): void => {
    updateConversation(chatId, {
      pendingAction: null,
      pendingProject: null,
      pendingPrompt: null,
      pendingQuestion: null,
      pendingSlot: null,
    });
  };

  const safeProjectKey = (projectName: string): string => normalizeProjectName(projectName);

  const handleJobCallback = async (chatId: number, data: string): Promise<void> => {
    const [action, jobId] = data.split(":", 2);
    const job = jobId ? getJobById(jobId) : null;
    if (!job || (action !== "cancel" && action !== "retry")) {
      await reply(chatId, "This job button is no longer valid.");
      return;
    }

    if (action === "cancel") {
      if (job.status === "running" && stopProjectJob(job.projectName)) {
        await reply(chatId, `🛑 Cancelling ${job.projectName}...`);
      } else if (job.status === "queued") {
        cancelQueuedJob(job.jobId);
        markQueuedJobCancelled(job.jobId);
        await reply(chatId, `🛑 Cancelled queued job for ${job.projectName}.`);
      } else {
        await reply(chatId, `Job ${job.jobId} is no longer active.`);
      }
      return;
    }

    if (job.status !== "failed") {
      await reply(chatId, "Only a failed job can be retried.");
      return;
    }
    if (Date.now() - Date.parse(job.updatedAt) > 30 * 60 * 1000) {
      await reply(chatId, "This retry button has expired.");
      return;
    }
    if (retriedJobs.has(job.jobId)) {
      await reply(chatId, "This job has already been retried.");
      return;
    }

    retriedJobs.add(job.jobId);
    if (retriedJobs.size > 1000) retriedJobs.clear();
    try {
      const model = await getProjectModel(job.projectName);
      const { jobId: retryJobId, promise } = enqueueOpenCodeJob({
        projectName: job.projectName,
        prompt: job.prompt,
        mode: job.mode,
        ...(job.sessionId ? { sessionId: job.sessionId } : {}),
        ...(job.template ? { template: job.template } : {}),
        ...(model ? { model } : {}),
      });
      await reply(chatId, `Retrying ${job.projectName}...`, {
        inline_keyboard: [[{ text: "Cancel", callback_data: `cancel:${retryJobId}` }]],
      });
      void promise
        .then(async (result) => {
          if (result.summary.sessionId && job.mode !== "reply") {
            await saveProjectSession({
              projectName: job.projectName,
              sessionId: result.summary.sessionId,
              workspaceDir: result.workspaceDir,
              model,
              template: job.template,
            });
          }
          await sendJobNotification({
            projectName: job.projectName,
            workspaceDir: result.workspaceDir,
            gitBranch: result.gitBranch,
            status: result.exitCode === 0 && result.summary.errors.length === 0 ? "completed" : "failed",
            exitCode: result.exitCode,
            sessionId: result.summary.sessionId,
            toolsUsed: result.summary.toolsUsed,
            finalText: result.summary.finalText,
            errors: result.summary.errors,
          });
        })
        .catch(async (err) => {
          await reply(chatId, `❌ Retry failed: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
        });
    } catch (err) {
      retriedJobs.delete(job.jobId);
      await reply(chatId, `Unable to retry: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const editReply = async (chatId: number, messageId: number, text: string) => {
    await fetch(`https://api.telegram.org/bot${token}/editMessageText`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, message_id: messageId, text }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
  };

  const startTypingIndicator = (chatId: number): (() => void) => {
    const sendTypingAction = async () => {
      try {
        const response = await fetch(`https://api.telegram.org/bot${token}/sendChatAction`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, action: "typing" }),
          signal: AbortSignal.timeout(10_000),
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

  const dropPendingUpdates = async (): Promise<void> => {
    let drainOffset = 0;
    let discarded = 0;
    let batches = 0;

    while (!signal.aborted && batches < 100) {
      batches++;
      const url =
        `https://api.telegram.org/bot${token}/getUpdates` +
        `?timeout=0&limit=100&offset=${drainOffset}`;
      const res = await fetchTextWithLimit(url, { method: "GET", signal }, 10_000, 2 * 1024 * 1024);
      if (!res.ok) {
        throw new Error(`Telegram startup drain failed (${res.status})`);
      }

      const data = JSON.parse(res.text) as { result?: TelegramUpdate[] };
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
        const res = await fetchTextWithLimit(url, { method: "GET", signal }, 35_000, 2 * 1024 * 1024);
        if (res.ok) {
          const data = JSON.parse(res.text) as { result?: TelegramUpdate[] };
          for (const update of data.result ?? []) {
            if (signal.aborted) break;
            offset = update.update_id + 1;
            const callback = update.callback_query;
            if (callback) {
              await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ callback_query_id: callback.id }),
                signal: AbortSignal.timeout(10_000),
              });
            }
            const msg = update.message ?? callback?.message;
            const messageText = update.message?.text;
            if (!msg || (!messageText && !callback?.data)) continue;
            const maxAgeSeconds = Number(process.env.TELEGRAM_MAX_MESSAGE_AGE_SEC || 300);
            const messageDate = update.message?.date;
            if (messageDate && Math.floor(Date.now() / 1000) - messageDate > maxAgeSeconds) {
              console.log(`Skipped stale Telegram message (${(messageText ?? "callback").slice(0, 40)}...)`);
              continue;
            }

            const senderChatId = String(msg.chat.id);
            if (senderChatId !== allowedChatId) {
              console.warn(`Ignored message from unauthorized chat ID: ${senderChatId}`);
              continue;
            }
            const allowedUserId = process.env.TELEGRAM_ALLOWED_USER_ID;
            const senderUserId = update.message?.from?.id ?? callback?.from?.id;
            if (allowedUserId && String(senderUserId ?? "") !== allowedUserId) {
              console.warn("Ignored callback or message from unauthorized Telegram user");
              continue;
            }
            if (callback?.data) {
              await handleJobCallback(msg.chat.id, callback.data);
              continue;
            }
            if (!messageText) continue;

            if (messageText.length > maxMessageLength) {
              await reply(msg.chat.id, `Message is too long. Maximum length is ${maxMessageLength} characters.`);
              continue;
            }

            const now = Date.now();
            const previousMessageAt = lastMessageAt.get(senderChatId) ?? 0;
            if (now - previousMessageAt < minMessageIntervalMs) {
              await reply(msg.chat.id, "Please wait a moment before sending another request.");
              continue;
            }
            lastMessageAt.set(senderChatId, now);

            const conversation = getConversation(senderChatId);
            const history = getConversationHistory(senderChatId, 12);
            appendConversationMessage(senderChatId, "user", messageText);

            const stopTypingIndicator = startTypingIndicator(msg.chat.id);

            try {
              const parsed = parseChatCommand(messageText);
              const customCommands = await loadCustomCommands();
              const knownProjects: KnownProject[] = (await listProjectSessions()).map(
                (project) => ({
                  projectName: project.projectName,
                  sessionId: project.sessionId,
                })
              );

              let resolvedCommand: CommandIntent | null = null;

              if (parsed) resetPending(senderChatId);

              if (parsed?.type === "commands") {
                await reply(
                  msg.chat.id,
                  customCommands.length === 0
                    ? "No custom commands configured. Set PEEKY_CUSTOM_COMMANDS_PATH or create data/custom-commands.json."
                    : `Custom commands:\n${customCommands.map((c) => `/${c.name}${c.projectName ? ` (${c.projectName})` : ""}`).join("\n")}`
                );
                stopTypingIndicator();
                continue;
              }

              if (parsed?.type === "help") {
                const command = messageText.trim().split(/\s+/)[0]?.toLowerCase().replace(/^\//, "") ?? "";
                const custom = customCommands.find((c) => c.name === command);
                if (custom) {
                  const extra = messageText.trim().slice(command.length + 1).trim();
                  const projectName = custom.projectName ?? conversation.activeProject;
                  if (!projectName) {
                    await reply(msg.chat.id, `Which project should I run /${custom.name} for? Set an active project or add projectName in custom commands config.`);
                    stopTypingIndicator();
                    continue;
                  }
                  const prompt = extra ? `${custom.prompt}\n\nAdditional context:\n${extra}` : custom.prompt;
                  resolvedCommand = { type: "run", mode: "continue", projectName, prompt };
                } else {
                  await reply(msg.chat.id, parsed.message);
                  stopTypingIndicator();
                  continue;
                }
              }

              if (parsed?.type === "logs") {
                const projectName = parsed.projectName ?? conversation.activeProject;
                if (!projectName) {
                  await reply(msg.chat.id, "Which project should I show logs for? Use /logs <project>.");
                  stopTypingIndicator();
                  continue;
                }
                const job = getLatestJobForProject(projectName);
                if (!job) {
                  await reply(msg.chat.id, `No job history found for ${projectName}.`);
                  stopTypingIndicator();
                  continue;
                }
                const logPath = job.workspaceDir ? `${job.workspaceDir}/opencode-run.jsonl` : null;
                let logTail = "No log file.";
                if (logPath) {
                  try {
                    logTail = redactSecrets((await readLogTail(logPath)) || "(empty log)");
                  } catch {
                    logTail = "Log file not found.";
                  }
                }
                await reply(
                  msg.chat.id,
                  `Latest job for ${projectName}: ${job.status}\n${job.error ? `Error: ${job.error}\n` : ""}\n${logTail}`
                );
                stopTypingIndicator();
                continue;
              }

              if (parsed?.type === "history") {
                const projectName = parsed.projectName ?? conversation.activeProject;
                if (!projectName) {
                  await reply(msg.chat.id, "Which project should I show history for? Use /history <project>.");
                  stopTypingIndicator();
                  continue;
                }
                const jobs = listJobsForProject(projectName, 10);
                if (jobs.length === 0) {
                  await reply(msg.chat.id, `No job history found for ${projectName}.`);
                  stopTypingIndicator();
                  continue;
                }
                const lines = jobs.map((j, i) => {
                  const when = j.createdAt.slice(0, 16).replace("T", " ");
                  const err = j.error ? ` - ${j.error.slice(0, 60)}` : "";
                  return `${i + 1}. ${j.status} ${when}${err}`;
                });
                await reply(msg.chat.id, `Job history for ${projectName}:\n${lines.join("\n")}`);
                stopTypingIndicator();
                continue;
              }

              if (parsed?.type === "template") {
                const projectName = parsed.projectName ?? conversation.activeProject;
                const availableTemplates = [...listTemplateIds(), ...listScaffoldIds()].join(", ");
                if (parsed.template === null) {
                  const template = projectName ? await getProjectTemplate(projectName) : null;
                  await reply(
                    msg.chat.id,
                    projectName
                      ? `Template for ${projectName}: ${template ?? "none"}\nAvailable: ${availableTemplates}`
                      : `Use /template [project-name] | <template-id|git-url|clear>.\nAvailable: ${availableTemplates}`
                  );
                  stopTypingIndicator();
                  continue;
                }
                if (!projectName) {
                  await reply(msg.chat.id, "Which project should I set the template for? Use /template <project> | <template>.");
                  stopTypingIndicator();
                  continue;
                }
                const template = parsed.template || null;
                const resolvedTemplate = template ? resolveProjectTemplate(template) : null;
                if (template && !resolvedTemplate) {
                  await reply(msg.chat.id, `Unknown or unsupported template "${template}". Use /help template.`);
                  stopTypingIndicator();
                  continue;
                }
                await setProjectTemplate(projectName, resolvedTemplate?.id ?? null);
                await reply(
                  msg.chat.id,
                  resolvedTemplate
                    ? `Set template for ${projectName} to ${resolvedTemplate.id}. It will be applied on the next /build.`
                    : `Cleared template for ${projectName}.`
                );
                stopTypingIndicator();
                continue;
              }

              if (parsed?.type === "model") {
                const projectName = parsed.projectName ?? conversation.activeProject;
                if (parsed.model === null) {
                  const model = projectName ? await getProjectModel(projectName) : null;
                  await reply(
                    msg.chat.id,
                    projectName
                      ? `Model for ${projectName}: ${model ?? envText("PEEKY_OPENCODE_MODEL") ?? "OpenCode default"}`
                      : "Use /model [project-name] | <provider/model> or /model [project-name] | clear."
                  );
                  stopTypingIndicator();
                  continue;
                }
                if (!projectName) {
                  await reply(msg.chat.id, "Which project should I set the model for? Use /model <project> | <provider/model>.");
                  stopTypingIndicator();
                  continue;
                }
                const model = parsed.model || null;
                await setProjectModel(projectName, model);
                await reply(
                  msg.chat.id,
                  model
                    ? `Set model for ${projectName} to ${model}.`
                    : `Cleared model override for ${projectName}. Using default.`
                );
                stopTypingIndicator();
                continue;
              }

              if (
                parsed?.type === "diff" ||
                parsed?.type === "commit" ||
                parsed?.type === "rollback" ||
                parsed?.type === "pr"
              ) {
                const projectName = parsed.projectName ?? conversation.activeProject;
                if (!projectName) {
                  await reply(msg.chat.id, `Which project should I ${parsed.type}? Use /${parsed.type} <project>.`);
                  stopTypingIndicator();
                  continue;
                }
                const session = await getProjectSession(projectName);
                const workspaceDir = getProjectWorkspacePath(projectName);
                if (session && path.resolve(session.workspaceDir) !== path.resolve(workspaceDir)) {
                  await reply(msg.chat.id, `Saved workspace for "${projectName}" is invalid. Git operations were blocked.`);
                  stopTypingIndicator();
                  continue;
                }
                if (parsed.type === "rollback" && !session) {
                  await reply(msg.chat.id, `No saved Peeky session found for "${projectName}". Rollback was blocked.`);
                  stopTypingIndicator();
                  continue;
                }
                try {
                  await fs.access(workspaceDir);
                } catch {
                  await reply(msg.chat.id, `No workspace found for "${projectName}".`);
                  stopTypingIndicator();
                  continue;
                }

                if (parsed.type === "diff") {
                  const diff = await getGitDiffSummary(workspaceDir);
                  await reply(msg.chat.id, diff);
                } else if (parsed.type === "commit") {
                  const message = parsed.message ?? `chore: update ${projectName}`;
                  const result = await commitAllChanges(workspaceDir, message);
                  await reply(
                    msg.chat.id,
                    result.ok
                      ? result.committed
                        ? `Committed ${projectName}:\n${result.stdout || message}`
                        : `No changes to commit in ${projectName}.`
                      : `Commit failed for ${projectName}:\n${result.stderr || result.stdout}`
                  );
                } else if (parsed.type === "rollback") {
                  if (!parsed.confirm) {
                    await reply(
                      msg.chat.id,
                      `Rollback discards uncommitted/stashed working tree changes for "${projectName}". Confirm with: /rollback ${projectName} confirm`
                    );
                  } else {
                    const result = await rollbackChanges(workspaceDir);
                    await reply(
                      msg.chat.id,
                      result.ok
                        ? `Rolled back ${projectName}:\n${result.stdout}`
                        : `Rollback failed for ${projectName}:\n${result.stderr || result.stdout}`
                    );
                  }
                } else if (parsed.type === "pr") {
                  const result = await createPullRequest(workspaceDir, parsed.title ?? undefined);
                  await reply(
                    msg.chat.id,
                    result.ok
                      ? `Pull request for ${projectName}:\n${result.stdout}`
                      : `PR failed for ${projectName}:\n${result.stderr || result.stdout}`
                  );
                }
                stopTypingIndicator();
                continue;
              }

              if (parsed?.type === "delete") {
                const projectName = parsed.projectName ?? conversation.activeProject;
                await reply(
                  msg.chat.id,
                  projectName
                    ? `Delete "${projectName}" and all saved data?\nConfirm with: /delete ${projectName} confirm`
                    : "Use /delete <project-name>. Add `confirm` to delete now: /delete <project-name> confirm."
                );
                stopTypingIndicator();
                continue;
              }

              if (parsed?.type === "delete-confirm") {
                const session = await getProjectSession(parsed.projectName);
                const projectName = session?.projectName ?? normalizeProjectName(parsed.projectName);
                if (!beginProjectDeletion(projectName)) {
                  await reply(
                    msg.chat.id,
                    `Cannot delete "${projectName}" while it has an active, queued, or deleting job.`
                  );
                  stopTypingIndicator();
                  continue;
                }
                try {
                  const workspaceDir = getProjectWorkspacePath(projectName);
                  let workspaceExists = false;
                  try {
                    await fs.lstat(workspaceDir);
                    workspaceExists = true;
                  } catch {
                    workspaceExists = false;
                  }
                  if (!session && !workspaceExists) {
                    await reply(msg.chat.id, `No project named "${projectName}" was found.`);
                    stopTypingIndicator();
                    continue;
                  }

                  const deletedWorkspace = await deleteProjectWorkspace(projectName, session?.workspaceDir);
                  const deletedSession = await deleteProjectSession(projectName);
                  const deletedJobs = deleteJobsForProject(projectName);
                  const deletedConversations = deleteProjectConversationData(projectName);
                  const projectKey = safeProjectKey(projectName);
                  for (const [chatId, job] of lastJobs) {
                    if (safeProjectKey(job.projectName) === projectKey) {
                      lastJobs.delete(chatId);
                    }
                  }
                  await reply(
                    msg.chat.id,
                    `Deleted "${projectName}" and moved data to trash:\n` +
                      `- Workspace: ${deletedWorkspace.removed ? `moved to ${deletedWorkspace.trashedTo}` : "not present"}\n` +
                      `- Session: ${deletedSession ? "removed" : "not present"}\n` +
                      `- Job history: ${deletedJobs} record(s)\n` +
                      `- Conversation history: ${deletedConversations} chat(s)`
                  );
                } finally {
                  endProjectDeletion(projectName);
                }
                stopTypingIndicator();
                continue;
              }

              if (
                parsed?.type === "list" ||
                parsed?.type === "status" ||
                parsed?.type === "cancel" ||
                parsed?.type === "retry" ||
                parsed?.type === "run"
              ) {
                resolvedCommand = parsed;
              }

              if (parsed?.type === "collect") {
                let mode = parsed.mode;
                let projectName = parsed.projectName;
                let prompt = parsed.prompt;
                let slot = parsed.slot;

                if (
                  mode === "continue" &&
                  !projectName &&
                  prompt !== null &&
                  conversation.activeProject
                ) {
                  resolvedCommand = {
                    type: "run",
                    mode: "continue",
                    projectName: conversation.activeProject,
                    prompt,
                  };
                } else if (mode === "continue" && !projectName && conversation.activeProject) {
                  projectName = conversation.activeProject;
                  slot = "prompt";
                } else if (
                  mode === "continue" &&
                  projectName &&
                  prompt === null &&
                  conversation.activeProject &&
                  projectName.trim().toLowerCase() === conversation.activeProject.toLowerCase()
                ) {
                  projectName = conversation.activeProject;
                  slot = "prompt";
                } else if (
                  mode === "continue" &&
                  projectName &&
                  prompt === null &&
                  conversation.activeProject &&
                  !knownProjects.some(
                    (project) =>
                      project.projectName.toLowerCase() === projectName?.trim().toLowerCase()
                  )
                ) {
                  prompt = messageText.trim();
                  projectName = conversation.activeProject;
                  slot = "project";
                }

                if (resolvedCommand?.type !== "run") {
                  const clarification = clarificationForSlot(mode, projectName, prompt, slot);
                  updateConversation(senderChatId, {
                    pendingAction: mode,
                    pendingProject: projectName,
                    pendingPrompt: prompt,
                    pendingQuestion: clarification,
                    pendingSlot: slot,
                  });
                  await reply(msg.chat.id, clarification);
                  stopTypingIndicator();
                  continue;
                }
              }

              if (resolvedCommand?.type === "status") {
                if (resolvedCommand.projectName) {
                  const projectName = resolvedCommand.projectName;
                  const session = await getProjectSession(projectName);
                  if (!session) {
                    await reply(msg.chat.id, `No saved project named "${projectName}". Check /projects.`);
                    stopTypingIndicator();
                    continue;
                  }
                  const model = await getProjectModel(projectName);
                  const template = await getProjectTemplate(projectName);
                  const latest = getLatestJobForProject(projectName);
                  let workspace = "missing";
                  try {
                    await fs.access(session.workspaceDir);
                    workspace = session.workspaceDir;
                  } catch {
                    workspace = `${session.workspaceDir} (missing)`;
                  }
                  const jobLine = latest
                    ? `${latest.status} at ${latest.updatedAt.slice(0, 16).replace("T", " ")}${latest.error ? ` - ${latest.error}` : ""}`
                    : "none";
                  await reply(
                    msg.chat.id,
                    [
                      `Project: ${projectName}`,
                      `Session: ${session.sessionId}`,
                      `Model: ${model ?? envText("PEEKY_OPENCODE_MODEL") ?? "OpenCode default"}`,
                      `Template: ${template ?? "none"}`,
                      `Workspace: ${workspace}`,
                      `Latest job: ${jobLine}`,
                    ].join("\n")
                  );
                  stopTypingIndicator();
                  continue;
                }
                const jobs = getQueuedJobStatus();
                const activeModel = conversation.activeProject
                  ? await getProjectModel(conversation.activeProject)
                  : null;
                const modelLine = `Model: ${activeModel ?? process.env.PEEKY_OPENCODE_MODEL ?? "OpenCode default"}`;
                await reply(
                  msg.chat.id,
                  jobs.length === 0
                    ? `No active or queued jobs.\n${modelLine}`
                    : `${jobs
                        .map((job) => `${job.running ? "🚀 Running" : "⏳ Queued"}: ${job.projectName}`)
                        .join("\n")}\n${modelLine}`
                );
                stopTypingIndicator();
                continue;
              }

              if (resolvedCommand?.type === "cancel") {
                const projectName = resolvedCommand.projectName ?? conversation.activeProject;
                if (!projectName) {
                  await reply(msg.chat.id, "No active project to cancel. Use /cancel <project>.");
                  stopTypingIndicator();
                  continue;
                }
                const cancelledRunning = stopProjectJob(projectName);
                if (cancelledRunning) {
                  await reply(msg.chat.id, `🛑 Cancelling ${projectName}...`);
                  stopTypingIndicator();
                  continue;
                }
                const latest = getLatestJobForProject(projectName);
                if (latest?.status === "queued") {
                  cancelQueuedJob(latest.jobId);
                  markQueuedJobCancelled(latest.jobId);
                  await reply(msg.chat.id, `🛑 Cancelled queued job for ${projectName}.`);
                  stopTypingIndicator();
                  continue;
                }
                await reply(msg.chat.id, "No active or queued job to cancel.");
                stopTypingIndicator();
                continue;
              }

              if (resolvedCommand?.type === "retry") {
                const previous = lastJobs.get(senderChatId);
                if (!previous) {
                  await reply(msg.chat.id, "No previous job available to retry.");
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
                const followUp = resolveFollowUp(messageText, conversation, knownProjects);
                if (followUp?.type === "run") {
                  resolvedCommand = followUp;
                } else if (followUp?.type === "clarify") {
                  updateConversation(senderChatId, {
                    pendingAction: followUp.action,
                    pendingProject: followUp.projectName,
                    pendingPrompt: followUp.prompt,
                    pendingQuestion: followUp.message,
                    pendingSlot: followUp.slot,
                  });
                  await reply(msg.chat.id, followUp.message);
                  stopTypingIndicator();
                  continue;
                }
              }

              if (!resolvedCommand) {
                const routed = await routeNaturalLanguageMessage(messageText, {
                  activeProject: conversation.activeProject,
                  pendingPrompt: conversation.pendingPrompt,
                  pendingAction: conversation.pendingAction,
                  pendingProject: conversation.pendingProject,
                  pendingSlot: conversation.pendingSlot,
                  history,
                });

                if (routed.type === "list") {
                  resolvedCommand = { type: "list" };
                } else if (routed.type === "clarify") {
                  updateConversation(senderChatId, {
                    pendingAction: routed.pendingAction,
                    pendingProject: routed.pendingProject,
                    pendingPrompt: routed.pendingPrompt,
                    pendingQuestion: routed.message,
                    pendingSlot: routed.pendingSlot,
                  });
                  await reply(msg.chat.id, routed.message);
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

              if (resolvedCommand.type === "list") {
                const sessions = await listProjectSessions();
                if (sessions.length === 0) {
                  await reply(msg.chat.id, "No saved project sessions yet.");
                } else {
                  const listText = sessions
                    .map((s) => `• ${s.projectName} (${s.sessionId})`)
                    .join("\n");
                  await reply(msg.chat.id, `Saved projects:\n${listText}`);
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
                  await reply(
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
                pendingAction: null,
                pendingProject: null,
                pendingPrompt: null,
                pendingQuestion: null,
                pendingSlot: null,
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

               const model = await getProjectModel(resolvedCommand.projectName);
               const template = await getProjectTemplate(resolvedCommand.projectName);
               const prompt = applyTemplate(template, resolvedCommand.prompt);
               const { jobId, position, promise } = enqueueOpenCodeJob({
                 projectName: resolvedCommand.projectName,
                 prompt,
                 mode: resolvedCommand.mode,
                 onProgress: updateProgress,
                  ...(sessionId !== undefined ? { sessionId } : {}),
                  ...(model ? { model } : {}),
                  ...(template ? { template } : {}),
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

              progressMessageId = await reply(msg.chat.id, statusPrefix, {
                inline_keyboard: [[{ text: "Cancel", callback_data: `cancel:${jobId}` }]],
              });

              promise
                .then(async (result) => {
                   if (result.summary.sessionId && resolvedCommand.mode !== "reply") {
                     const model = await getProjectModel(resolvedCommand.projectName);
                     const template = await getProjectTemplate(resolvedCommand.projectName);
                     await saveProjectSession({
                       projectName: resolvedCommand.projectName,
                       sessionId: result.summary.sessionId,
                       workspaceDir: result.workspaceDir,
                       model,
                       template,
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
                   const payload: JobNotificationPayload = {
                     projectName: resolvedCommand.projectName,
                     workspaceDir: result.workspaceDir,
                     gitBranch: result.gitBranch,
                     status,
                     exitCode: result.exitCode,
                     errors: result.summary.errors,
                     toolsUsed: result.summary.toolsUsed,
                     finalText: result.summary.finalText,
                     sessionId: result.summary.sessionId,
                   };


                  try {
                    await sendJobNotification(payload);
                    appendConversationMessage(
                      senderChatId,
                      "assistant",
                      formatJobNotification(payload)
                    );
                  } catch (notifyErr) {
                    console.error("Job notification failed:", notifyErr);
                    await reply(
                      msg.chat.id,
                      "⚠️ The job finished, but its final notification could not be delivered."
                    );
                  }
                })
                .catch(async (err) => {
                  console.error(`Job failed for ${resolvedCommand.projectName}`);
                  await reply(
                    msg.chat.id,
                    `❌ Job failed: ${redactSecrets(err instanceof Error ? err.message : String(err))}`,
                    { inline_keyboard: [[{ text: "Retry", callback_data: `retry:${jobId}` }]] }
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

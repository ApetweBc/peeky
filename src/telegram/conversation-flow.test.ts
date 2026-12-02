import assert from "node:assert/strict";
import test from "node:test";

import type { ConversationState } from "../persistence/conversation-store.js";
import { normalizeProjectName, resolveFollowUp } from "./conversation-flow.js";

function conversation(overrides: Partial<ConversationState> = {}): ConversationState {
  return {
    chatId: "chat-1",
    activeProject: null,
    activeSessionId: null,
    pendingAction: null,
    pendingProject: null,
    pendingPrompt: null,
    pendingQuestion: null,
    pendingSlot: null,
    updatedAt: "2026-11-26T00:00:00.000Z",
    ...overrides,
  };
}

test("normalizes follow-up project names", () => {
  assert.equal(normalizeProjectName("Clocktick"), "clocktick");
  assert.equal(normalizeProjectName("clock tickt"), "clock-tickt");
  assert.equal(normalizeProjectName('  "My_App!" '), "my-app");
});

test("a project name completes the pending build", () => {
  const state = conversation({
    pendingAction: "build",
    pendingPrompt: "clock app using rust programming language.",
  });

  assert.deepEqual(resolveFollowUp("Clocktick", state), {
    type: "run",
    mode: "build",
    projectName: "clocktick",
    prompt: "clock app using rust programming language.",
  });
});

test("new project keeps the original task and asks only for the name", () => {
  const state = conversation({
    pendingAction: "build",
    pendingPrompt: "clock app using rust programming language.",
  });

  const result = resolveFollowUp("new project", state);
  assert.equal(result?.type, "clarify");
  if (result?.type === "clarify") {
    assert.equal(result.action, "build");
    assert.equal(result.prompt, "clock app using rust programming language.");
    assert.equal(result.slot, "project");
    assert.match(result.message, /project name/i);
  }
});

test("a corrected name still starts immediately", () => {
  const state = conversation({
    pendingAction: "build",
    pendingPrompt: "clock app using rust programming language.",
  });

  assert.deepEqual(resolveFollowUp("clock tickt", state), {
    type: "run",
    mode: "build",
    projectName: "clock-tickt",
    prompt: "clock app using rust programming language.",
  });
});

test("a restated task updates the prompt instead of becoming a project name", () => {
  const state = conversation({
    pendingAction: "build",
    pendingPrompt: "old task",
  });

  const result = resolveFollowUp("create a clock app in rust", state);
  assert.equal(result?.type, "clarify");
  if (result?.type === "clarify") {
    assert.equal(result.prompt, "create a clock app in rust");
    assert.equal(result.slot, "project");
    assert.match(result.message, /project name/i);
  }
});

test("a generic clarification does not consume the next task as a project name", () => {
  const state = conversation({ pendingPrompt: "hello" });
  assert.equal(resolveFollowUp("build a clock in rust", state), null);
});

test("yes without a project re-asks instead of becoming a project", () => {
  const state = conversation({
    pendingAction: "build",
    pendingPrompt: "clock app using rust programming language.",
  });

  assert.equal(resolveFollowUp("yes", state)?.type, "clarify");
});

test("a stuck project-name prompt asks for the task instead of repeating itself", () => {
  const state = conversation({
    activeProject: "clocktick",
    pendingAction: "continue",
    pendingPrompt: "clocktick",
    pendingQuestion: 'What project name should I use for: "clocktick"?',
  });

  const result = resolveFollowUp("clocktick", state, [
    { projectName: "clocktick" },
  ]);
  assert.equal(result?.type, "clarify");
  if (result?.type === "clarify") {
    assert.equal(result.projectName, "clocktick");
    assert.equal(result.prompt, null);
    assert.equal(result.slot, "prompt");
    assert.match(result.message, /change in "clocktick"/i);
  }
});

test("repeating the selected project while waiting for a task re-asks for the task", () => {
  const state = conversation({
    activeProject: "clocktick",
    pendingAction: "continue",
    pendingProject: "clocktick",
    pendingQuestion: 'What should I change in "clocktick"?',
    pendingSlot: "prompt",
  });

  const result = resolveFollowUp("clocktick", state);
  assert.equal(result?.type, "clarify");
  if (result?.type === "clarify") {
    assert.equal(result.projectName, "clocktick");
    assert.equal(result.slot, "prompt");
    assert.match(result.message, /change in "clocktick"/i);
  }
});

test("a known project continues with its saved session", () => {
  const state = conversation({
    pendingAction: "build",
    pendingPrompt: "add tests",
  });

  assert.deepEqual(
    resolveFollowUp("greeting-cli", state, [
      { projectName: "greeting-cli", sessionId: "ses_1" },
    ]),
    {
      type: "run",
      mode: "continue",
      projectName: "greeting-cli",
      prompt: "add tests",
      sessionId: "ses_1",
    }
  );
});

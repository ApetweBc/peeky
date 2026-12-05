import assert from "node:assert/strict";
import test from "node:test";

import { parseChatCommand } from "./command-parser.js";

test("/build without a pipe treats all text as the task", () => {
  assert.deepEqual(
    parseChatCommand("/build clock app using rust programming language."),
    {
      type: "collect",
      mode: "build",
      projectName: null,
      prompt: "clock app using rust programming language.",
      slot: "project",
    }
  );
});

test("/build with a pipe still sets name and task explicitly", () => {
  assert.deepEqual(parseChatCommand("/build clocktick | build a clock in rust"), {
    type: "run",
    mode: "build",
    projectName: "clocktick",
    prompt: "build a clock in rust",
  });
});

test("bare /build asks for the task", () => {
  assert.deepEqual(parseChatCommand("/build"), {
    type: "collect",
    mode: "build",
    projectName: null,
    prompt: null,
    slot: "prompt",
  });
});

test("/continue with multiple words treats the text as the task", () => {
  assert.deepEqual(parseChatCommand("/continue add a timer"), {
    type: "collect",
    mode: "continue",
    projectName: null,
    prompt: "add a timer",
    slot: "project",
  });
});

test("/continue with one word selects that project", () => {
  assert.deepEqual(parseChatCommand("/continue clocktick"), {
    type: "collect",
    mode: "continue",
    projectName: "clocktick",
    prompt: null,
    slot: "prompt",
  });
});

test("bare /continue asks which project", () => {
  assert.deepEqual(parseChatCommand("/continue"), {
    type: "collect",
    mode: "continue",
    projectName: null,
    prompt: null,
    slot: "project",
  });
});

test("/continue accepts an explicit project and task", () => {
  assert.deepEqual(parseChatCommand("/continue clocktick | add a timer"), {
    type: "run",
    mode: "continue",
    projectName: "clocktick",
    prompt: "add a timer",
  });
});

test("malformed slash commands return help instead of hitting the router", () => {
  for (const command of ["/continue | clocktick", "/build clocktick |", "/build | task"]) {
    const result = parseChatCommand(command);
    assert.equal(result?.type, "help", command);
  }
});

test("/health aliases /status", () => {
  assert.deepEqual(parseChatCommand("/health"), { type: "status", projectName: null });
  assert.deepEqual(parseChatCommand("/status"), { type: "status", projectName: null });
});

test("/status accepts a project name", () => {
  assert.deepEqual(parseChatCommand("/status clocktick"), { type: "status", projectName: "clocktick" });
  assert.deepEqual(parseChatCommand("/health my app"), { type: "status", projectName: "my app" });
});

test("/cancel accepts an optional project name", () => {
  assert.deepEqual(parseChatCommand("/cancel"), { type: "cancel", projectName: null });
  assert.deepEqual(parseChatCommand("/cancel clocktick"), { type: "cancel", projectName: "clocktick" });
});

test("unknown slash commands return help", () => {
  const result = parseChatCommand("/check now");
  assert.equal(result?.type, "help");
  if (result?.type === "help") {
    assert.match(result.message, /Unknown command/);
  }
});

test("/delete asks for confirmation with the project name", () => {
  assert.deepEqual(parseChatCommand("/delete clocktick"), {
    type: "delete",
    projectName: "clocktick",
  });
});

test("/delete confirm deletes the project", () => {
  assert.deepEqual(parseChatCommand("/delete clocktick confirm"), {
    type: "delete-confirm",
    projectName: "clocktick",
  });
});

test("bare /delete uses the active project and malformed forms return help", () => {
  assert.deepEqual(parseChatCommand("/delete"), {
    type: "delete",
    projectName: null,
  });
  for (const command of ["/delete clocktick now", "/delete confirm clocktick"]) {
    const result = parseChatCommand(command);
    assert.equal(result?.type, "help", command);
  }
});

test("/logs parses project or active project", () => {
  assert.deepEqual(parseChatCommand("/logs clocktick"), {
    type: "logs",
    projectName: "clocktick",
  });
  assert.deepEqual(parseChatCommand("/logs"), { type: "logs", projectName: null });
});

test("/history parses project or active project", () => {
  assert.deepEqual(parseChatCommand("/history clocktick"), {
    type: "history",
    projectName: "clocktick",
  });
  assert.deepEqual(parseChatCommand("/history"), { type: "history", projectName: null });
});

test("/template parses set, clear, and query", () => {
  assert.deepEqual(parseChatCommand("/template clocktick | rust"), {
    type: "template",
    projectName: "clocktick",
    template: "rust",
  });
  assert.deepEqual(parseChatCommand("/template clocktick | clear"), {
    type: "template",
    projectName: "clocktick",
    template: "",
  });
  assert.deepEqual(parseChatCommand("/template"), {
    type: "template",
    projectName: null,
    template: null,
  });
  assert.deepEqual(parseChatCommand("/template mobile | expo"), {
    type: "template",
    projectName: "mobile",
    template: "expo",
  });
  assert.deepEqual(parseChatCommand("/template custom | https://github.com/ExampleOrg/MyStarter"), {
    type: "template",
    projectName: "custom",
    template: "https://github.com/ExampleOrg/MyStarter",
  });
});

test("/commands parses", () => {
  assert.deepEqual(parseChatCommand("/commands"), { type: "commands" });
});

test("/help and /start show command list", () => {
  const help = parseChatCommand("/help");
  assert.equal(help?.type, "help");
  assert.match((help as { message: string }).message, /Available commands:/);
  assert.match((help as { message: string }).message, /\/build/);
  assert.deepEqual(parseChatCommand("/start"), parseChatCommand("/help"));
});

test("/help <command> shows command details", () => {
  const help = parseChatCommand("/help rollback");
  assert.equal(help?.type, "help");
  assert.match((help as { message: string }).message, /\/rollback <project> confirm/);
});

test("/model parses set, clear, and query", () => {
  assert.deepEqual(parseChatCommand("/model clocktick | opencode/big-pickle"), {
    type: "model",
    projectName: "clocktick",
    model: "opencode/big-pickle",
  });
  assert.deepEqual(parseChatCommand("/model clocktick | clear"), {
    type: "model",
    projectName: "clocktick",
    model: "",
  });
  assert.deepEqual(parseChatCommand("/model opencode/big-pickle"), {
    type: "model",
    projectName: null,
    model: "opencode/big-pickle",
  });
  assert.deepEqual(parseChatCommand("/model"), {
    type: "model",
    projectName: null,
    model: null,
  });
});

test("/diff, /rollback, /commit, /pr parse project and args", () => {
  assert.deepEqual(parseChatCommand("/diff clocktick"), { type: "diff", projectName: "clocktick" });
  assert.deepEqual(parseChatCommand("/rollback clocktick"), { type: "rollback", projectName: "clocktick", confirm: false });
  assert.deepEqual(parseChatCommand("/rollback clocktick confirm"), { type: "rollback", projectName: "clocktick", confirm: true });
  assert.deepEqual(parseChatCommand("/commit clocktick | feat: add timer"), {
    type: "commit",
    projectName: "clocktick",
    message: "feat: add timer",
  });
  assert.deepEqual(parseChatCommand("/commit feat: add timer"), {
    type: "commit",
    projectName: null,
    message: "feat: add timer",
  });
  assert.deepEqual(parseChatCommand("/pr clocktick | Add timer"), {
    type: "pr",
    projectName: "clocktick",
    title: "Add timer",
  });
  assert.deepEqual(parseChatCommand("/pr clocktick"), {
    type: "pr",
    projectName: "clocktick",
    title: null,
  });
});

test("/reply accepts both pipe and space forms", () => {
  assert.deepEqual(parseChatCommand("/reply ses_1 | fix the bug"), {
    type: "run",
    mode: "reply",
    projectName: "continued-session",
    sessionId: "ses_1",
    prompt: "fix the bug",
  });
  assert.deepEqual(parseChatCommand("/reply ses_1 fix the bug"), {
    type: "run",
    mode: "reply",
    projectName: "continued-session",
    sessionId: "ses_1",
    prompt: "fix the bug",
  });
  assert.equal(parseChatCommand("/reply")?.type, "help");
});

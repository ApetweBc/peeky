import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import http from "node:http";
import { emitPeekyEvent } from "./events.js";

function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>) {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) { prev[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  return fn().finally(() => { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
}

test("emitPeekyEvent signs payload", async () => {
  let body = ""; let sig = ""; let ts = "";
  const server = http.createServer((req, res) => { let b=""; req.on("data",c=>b+=c); req.on("end",()=>{ body=b; sig=String(req.headers["x-peeky-signature"]||""); ts=String(req.headers["x-peeky-timestamp"]||""); res.statusCode=200; res.end("ok"); }); });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as any).port;
  await withEnv({ PEEKY_EVENT_WEBHOOK_URL: `http://127.0.0.1:${port}/`, PEEKY_EVENT_WEBHOOK_SECRET: "secret", PEEKY_EVENT_WEBHOOK_RETRIES: "0" }, async () => {
    await emitPeekyEvent({ type: "job.started", jobId: "1" });
  });
  server.close();
  const expected = "sha256=" + createHmac("sha256", "secret").update(`${ts}.${body}`).digest("hex");
  assert.equal(sig, expected);
  assert.equal(JSON.parse(body).type, "job.started");
});

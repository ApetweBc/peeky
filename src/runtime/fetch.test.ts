import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fetchTextWithLimit } from "./fetch.js";

test("bounded fetch rejects oversized and stalled responses", async () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/large") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("x".repeat(100_000));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.write("pending");
    setTimeout(() => res.end("done"), 500);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    await assert.rejects(
      fetchTextWithLimit(`${base}/large`, { method: "GET" }, 1000, 1024),
      /exceeded/
    );
    await assert.rejects(
      fetchTextWithLimit(`${base}/slow`, { method: "GET" }, 50, 1024),
      /abort|Timeout|timed out/i
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { mock } from "node:test";
import { acquireLock } from "../src/lock.ts";

const order = [];
let lease = "";
const probe = {
  unref() {},
  once() {},
  off() {},
  listen(_port, _host, ready) { ready(); },
  address() { return { port: 12345 }; },
  close() { order.push("close"); },
  closeAllConnections() {},
};
try {
  mock.method(http, "createServer", () => probe);
  mock.method(fs, "openSync", () => 1);
  mock.method(fs, "writeFileSync", (_fd, contents) => { lease = contents; });
  mock.method(fs, "fsyncSync", () => {});
  mock.method(fs, "closeSync", () => {});
  mock.method(fs, "readFileSync", () => lease);
  mock.method(fs, "unlinkSync", () => { order.push("unlink"); });
  const release = await acquireLock("synthetic-home");
  release();
  assert.equal(order.join(",") === "unlink,close", true, "Keep the lease responsive until its file is removed");
} finally { mock.restoreAll(); }

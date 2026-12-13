"use strict";

const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { createApp } = require("../server");

const { app } = createApp({
  password: "test-password-that-is-long-enough",
  dataDir: "/tmp/windowemulator-test",
  hostDataDir: "/tmp/windowemulator-test",
});
let server;
let origin;

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test("serves the browser app and a minimal health endpoint", async () => {
  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /WindowEmulator/);

  const health = await fetch(`${origin}/api/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });
});

test("requires the access password for session APIs", async () => {
  const response = await fetch(`${origin}/api/session`);
  assert.equal(response.status, 401);

  const authorized = await fetch(`${origin}/api/session`, {
    headers: { Authorization: `Basic ${Buffer.from("operator:test-password-that-is-long-enough").toString("base64")}` },
  });
  assert.equal(authorized.status, 200);
  assert.deepEqual(await authorized.json(), { session: null });
});

test("rejects uploads that are not Windows executables", async () => {
  const data = new FormData();
  data.append("executable", new Blob(["not an executable"]), "notes.txt");
  const response = await fetch(`${origin}/api/sessions`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from("operator:test-password-that-is-long-enough").toString("base64")}` },
    body: data,
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Only .exe files are accepted." });
});

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-bark-read-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const originalFetch = globalThis.fetch;
process.env.PI_CODING_AGENT_DIR = agentDir;

const { getBarkDevices, markSessionViewed } = await import("./bark-read.ts");

after(() => {
  globalThis.fetch = originalFetch;
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  fs.rmSync(agentDir, { recursive: true, force: true });
});

function writeJson(relativePath, value) {
  const filePath = path.join(agentDir, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

function okResponse() {
  return new Response(JSON.stringify({ code: 200 }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

test("normalizes multi-device config while retaining legacy single-device support", () => {
  assert.deepEqual(getBarkDevices({
    devices: [
      { server: "https://api.day.app/", deviceKey: " first " },
      { server: "https://api.day.app", deviceKey: "first" },
      { server: "https://second.example", deviceKey: "second", enabled: false },
      { server: "file:///tmp/bark", deviceKey: "invalid" },
      { server: "https://second.example", deviceKey: "second" },
    ],
    server: "https://legacy.example",
    deviceKey: "legacy-is-ignored-when-devices-exists",
  }), [
    { server: "https://api.day.app", deviceKey: "first" },
    { server: "https://second.example", deviceKey: "second" },
  ]);

  assert.deepEqual(getBarkDevices({
    server: "https://legacy.example/",
    deviceKey: "legacy",
  }), [
    { server: "https://legacy.example", deviceKey: "legacy" },
  ]);
});

test("withdraws a session notification from every Bark device and retries partial failures", async () => {
  const notifiedAt = "2026-08-10T02:00:00.000Z";
  writeJson("secrets/bark.json", {
    devices: [
      { server: "https://first.example", deviceKey: "key-one" },
      { server: "https://second.example/", deviceKey: "key-two" },
    ],
    enabled: true,
  });
  writeJson("state/bark-notify.json", {
    version: 1,
    sessions: {
      "session-one": { iconId: "icon-one", lastNotifiedAt: notifiedAt },
      "session-two": { iconId: "icon-two", lastNotifiedAt: notifiedAt },
    },
  });

  const calls = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), body: JSON.parse(init.body) });
    return okResponse();
  };

  assert.deepEqual(await markSessionViewed("session-one"), {
    notificationDeleted: true,
    notificationsDeleted: 2,
  });
  assert.deepEqual(calls, [
    { url: "https://first.example/key-one", body: { id: "pi-icon-one", delete: "1" } },
    { url: "https://second.example/key-two", body: { id: "pi-icon-one", delete: "1" } },
  ]);

  assert.deepEqual(await markSessionViewed("session-one"), {
    notificationDeleted: false,
    notificationsDeleted: 0,
  });
  assert.equal(calls.length, 2, "an already-cleared notification must not be deleted again");

  const failedCalls = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    failedCalls.push({ url, body: JSON.parse(init.body) });
    if (url.includes("second.example")) {
      return new Response(JSON.stringify({ code: 500, message: "temporary failure" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    return okResponse();
  };

  await assert.rejects(markSessionViewed("session-two"), /Bark delete failed on 1\/2 device/);
  assert.equal(failedCalls.length, 2, "one failed device must not prevent attempts to the others");
  const failedState = JSON.parse(fs.readFileSync(path.join(agentDir, "state/pi-web-view-state.json"), "utf8"));
  assert.equal(failedState.sessions["session-two"].lastClearedNotificationAt, undefined);

  const retryCalls = [];
  globalThis.fetch = async (input, init) => {
    retryCalls.push({ url: String(input), body: JSON.parse(init.body) });
    return okResponse();
  };
  assert.deepEqual(await markSessionViewed("session-two"), {
    notificationDeleted: true,
    notificationsDeleted: 2,
  });
  assert.equal(retryCalls.length, 2, "partial failures must be retried for every device");
});

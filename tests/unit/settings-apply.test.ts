import assert from "node:assert/strict";
import test from "node:test";

import { configFrom } from "../../apps/agent-windows/src/config-store.ts";
import { SettingsApplier, SettingTimers } from "../../apps/agent-windows/src/settings-apply.ts";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function agent(env: NodeJS.ProcessEnv = {}) {
  const state = { busy: false, dropped: false, applied: 0, restarts: 0 };
  const applier = new SettingsApplier({
    busy: () => state.busy,
    scanDropped: () => state.dropped,
    applied: () => { state.applied += 1; },
    restart: () => { state.restarts += 1; }
  }, env, 10);
  return { state, env, applier };
}

test("most settings are in use at once, without a restart", () => {
  const { state, env, applier } = agent();
  state.busy = true;
  assert.equal(applier.apply(configFrom({ COMPANION_STAGING_DIR: "D:\\T", COMPANION_AUTO_DELETE_MARKED: "false" }), ["COMPANION_STAGING_DIR", "COMPANION_AUTO_DELETE_MARKED"]), "now");
  assert.deepEqual([env.COMPANION_STAGING_DIR, env.COMPANION_AUTO_DELETE_MARKED], ["D:\\T", "false"]);
  assert.deepEqual([state.applied, applier.pending], [1, false]);
});

test("the language follows the one chosen, or the one of Windows", () => {
  const { env, applier } = agent({ VIDEOCAT_LANGUAGE: "es", VIDEOCAT_SYSTEM_LANGUAGE: "es" });
  applier.apply(configFrom({ COMPANION_LANGUAGE: "en" }), ["COMPANION_LANGUAGE"]);
  assert.equal(env.VIDEOCAT_LANGUAGE, "en");
  applier.apply(configFrom({ COMPANION_LANGUAGE: "auto" }), ["COMPANION_LANGUAGE"]);
  assert.equal(env.VIDEOCAT_LANGUAGE, "es");
});

test("what is only read at start restarts a free agent, and waits for a busy one", async () => {
  const { state, env, applier } = agent({ COMPANION_PORT: "29429" });
  const config = configFrom({ COMPANION_PORT: "29500" });
  assert.equal(applier.apply(config, ["COMPANION_PORT"]), "restart");
  assert.equal(env.COMPANION_PORT, "29429", "the running agent keeps the port it has");
  state.busy = true;
  assert.equal(applier.apply(config, ["COMPANION_PORT"]), "later");
  await wait(50);
  assert.deepEqual([state.restarts, applier.pending], [0, true], "not in the middle of something");
  state.busy = false;
  await wait(50);
  assert.deepEqual([state.restarts, applier.pending], [1, false], "once, when free");
});

test("the user can skip the wait", () => {
  const { state, applier } = agent();
  state.busy = true;
  applier.apply(configFrom({}), ["FFMPEG_PATH"]);
  applier.restartNow();
  assert.deepEqual([state.restarts, applier.pending], [1, false]);
});

test("pausing the drive being scanned stops the scan at once", () => {
  const { state, applier } = agent();
  state.busy = true;
  state.dropped = true;
  assert.equal(applier.apply(configFrom({}), ["COMPANION_DISABLED_DISK_IDS"]), "restart");
});

test("a review takes its new period without starting again", async () => {
  const timers = new SettingTimers();
  let period = 60_000;
  let fast = 0;
  let steady = 0;
  timers.every(() => period, () => { fast += 1; });
  timers.every(() => 200, () => { steady += 1; });
  await wait(110);
  period = 10;
  timers.reschedule();
  await wait(130);
  timers.stop();
  assert.ok(fast >= 3, `ran ${fast} times`);
  assert.equal(steady, 1, "one whose period did not change keeps its rhythm");
  const stopped = fast;
  await wait(40);
  assert.equal(fast, stopped);
});

import test from "node:test";
import assert from "node:assert/strict";
import { isSchedulerHeartbeatFresh } from "../.test-build/scheduler-health.js";

const NOW = Date.parse("2026-12-11T12:00:00.000Z");

test("accepts a recently completed scheduler run", () => {
  assert.equal(isSchedulerHeartbeatFresh("2026-12-11T11:58:00.000Z", NOW), true);
});

test("rejects a scheduler heartbeat older than five minutes", () => {
  assert.equal(isSchedulerHeartbeatFresh("2026-12-11T11:54:59.000Z", NOW), false);
});

test("rejects missing and malformed heartbeat values", () => {
  assert.equal(isSchedulerHeartbeatFresh(null, NOW), false);
  assert.equal(isSchedulerHeartbeatFresh(undefined, NOW), false);
  assert.equal(isSchedulerHeartbeatFresh("not-a-date", NOW), false);
});

test("allows small clock skew but rejects implausibly future timestamps", () => {
  assert.equal(isSchedulerHeartbeatFresh("2026-12-11T12:00:30.000Z", NOW), true);
  assert.equal(isSchedulerHeartbeatFresh("2026-12-11T12:02:00.000Z", NOW), false);
});

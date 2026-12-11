import test from "node:test";
import assert from "node:assert/strict";
import { isPrivateTelegramChatId, normalizeLegacyTehranTimestamp } from "../.test-build/legacy.js";

test("accepts positive private Telegram user chat IDs", () => {
  assert.equal(isPrivateTelegramChatId("123456789"), true);
  assert.equal(isPrivateTelegramChatId("9876543210123"), true);
});

test("rejects group, channel, malformed and zero chat IDs", () => {
  for (const id of ["-1001234567890", "0", "0123", "+123", "abc", "", null, 123]) {
    assert.equal(isPrivateTelegramChatId(id), false, String(id));
  }
});

test("normalizes timestamp values with an explicit Tehran offset", () => {
  assert.equal(normalizeLegacyTehranTimestamp("2026-12-10T12:00:00+03:30"), "2026-12-10T08:30:00.000Z");
});

test("interprets legacy naive timestamps as Tehran local time", () => {
  assert.equal(normalizeLegacyTehranTimestamp("2026-12-10T12:00:00"), "2026-12-10T08:30:00.000Z");
});

test("interprets date-only legacy values as midnight in Tehran", () => {
  assert.equal(normalizeLegacyTehranTimestamp("2026-12-10"), "2026-12-09T20:30:00.000Z");
});

test("rejects invalid calendar dates and timestamps", () => {
  assert.equal(normalizeLegacyTehranTimestamp("2026-02-31"), null);
  assert.equal(normalizeLegacyTehranTimestamp("not-a-date"), null);
  assert.equal(normalizeLegacyTehranTimestamp(null), null);
});

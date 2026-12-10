import test from "node:test";
import assert from "node:assert/strict";
import { isValidTelegramWebhookSecret } from "../.test-build/security.js";

test("accepts Telegram webhook secrets with allowed characters and safe length", () => {
  assert.equal(isValidTelegramWebhookSecret("aB3_-0123456789XYZ"), true);
  assert.equal(isValidTelegramWebhookSecret("Z".repeat(256)), true);
});

test("rejects weak, oversized, or Telegram-invalid webhook secrets", () => {
  assert.equal(isValidTelegramWebhookSecret("short"), false);
  assert.equal(isValidTelegramWebhookSecret("A".repeat(257)), false);
  assert.equal(isValidTelegramWebhookSecret("A".repeat(15)), false);
  assert.equal(isValidTelegramWebhookSecret("A".repeat(16) + "+"), false);
  assert.equal(isValidTelegramWebhookSecret("A".repeat(16) + "/"), false);
  assert.equal(isValidTelegramWebhookSecret("A".repeat(16) + "="), false);
  assert.equal(isValidTelegramWebhookSecret("A".repeat(16) + " "), false);
});

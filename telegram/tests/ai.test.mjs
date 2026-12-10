import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBusinessMetrics } from '../.test-build/ai.js';

test('parses business metrics with Persian digits', () => {
  const metrics = parseBusinessMetrics('📊 شاخص‌ها: رشد بازار: ۸/۱۰ | شدت رقابت: ۶/۱۰ | فرصت شروع رایگان: ۹/۱۰');
  assert.deepEqual(metrics, { growth: 8, competition: 6, freeOpportunity: 9 });
});

test('parses business metrics with ASCII digits and rejects out-of-range values', () => {
  assert.deepEqual(
    parseBusinessMetrics('رشد بازار: 7/10 | شدت رقابت: 5/10 | فرصت شروع رایگان: 10/10'),
    { growth: 7, competition: 5, freeOpportunity: 10 },
  );
  assert.equal(parseBusinessMetrics('رشد بازار: 11/10 | شدت رقابت: 5/10 | فرصت شروع رایگان: 9/10'), null);
  assert.equal(parseBusinessMetrics('بدون شاخص قابل پارس'), null);
});

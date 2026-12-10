import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePlan, jalaliToGregorian, buildLegacyPlanRow, formatPlan } from '../.test-build/plans.js';

test('parses daily reminders with Persian digits', () => {
  const plan = parsePlan('روزانه ۰۹:۰۵ بررسی سفارش‌ها');
  assert.equal(plan.kind, 'daily');
  assert.equal(plan.time, '09:05');
  assert.equal(plan.body, 'بررسی سفارش‌ها');
});

test('parses monthly reminders and validates time', () => {
  const plan = parsePlan('ماهانه ۱۵ 18:30 پرداخت قبض');
  assert.equal(plan.kind, 'monthly');
  assert.equal(plan.day_of_month, 15);
  assert.equal(parsePlan('روزانه 28:90 زمان نامعتبر'), null);
});

test('parses yearly reminders', () => {
  const plan = parsePlan('سالانه 01-01 12:00 مرور اهداف');
  assert.equal(plan.kind, 'yearly');
  assert.equal(plan.month_day, '01-01');
  assert.equal(parsePlan('سالانه 02-29 12:00 یادآوری کبیسه').kind, 'yearly');
  assert.equal(parsePlan('سالانه 02-31 12:00 تاریخ نامعتبر'), null);
});

test('parses one-time Jalali reminder using Persian ordinal and year', () => {
  const plan = parsePlan('تاریخ سوم شهریور ۱۴۰۵ 09:00 قرار');
  assert.equal(plan.kind, 'date');
  assert.equal(plan.body, 'قرار');
  assert.equal(plan.run_date, '2026-08-25');
  assert.equal(plan.display_date, 'سوم شهریور ۱۴۰۵');
  assert.match(formatPlan({ ...plan, id: 1, chat_id: '123', last_sent_key: null }, 0), /سوم شهریور ۱۴۰۵/);
  assert.equal(parsePlan('تاریخ ٣ شهریور ١٤٠٥ 09:00 قرار').display_date, '۳ شهریور ۱۴۰۵');
  assert.equal(parsePlan('تاریخ ۳۱ مهر ۱۴۰۵ 09:00 تاریخ نامعتبر'), null);
});

test('converts a Jalali date to Gregorian date', () => {
  const converted = jalaliToGregorian(1405, 6, 3);
  assert.equal(converted.year, 2026);
  assert.equal(converted.month, 8);
});


test('rejects invalid Jalali month lengths and malformed dates', () => {
  assert.equal(parsePlan('تاریخ ۳۱ مهر ۱۴۰۵ 09:00 نامعتبر'), null);
  assert.equal(parsePlan('تاریخ ۳۱ اسفند ۱۴۰۴ 09:00 نامعتبر'), null);
  assert.equal(parsePlan('تاریخ ۳۰ اسفند ۱۴۰۵ 09:00 نامعتبر'), null);
  assert.equal(parsePlan('تاریخ ۳۱ فروردین ۱۴۰۵ 09:00 معتبر').kind, 'date');
});

test('accepts leap-day Gregorian conversion when the Jalali date maps to it', () => {
  const converted = jalaliToGregorian(1399, 12, 30);
  assert.deepEqual(converted, { year: 2021, month: 3, day: 20 });
});

test('validates legacy reminder rows before importing them', () => {
  assert.equal(buildLegacyPlanRow({ type: 'monthly', day: 32, time: '09:00', text: 'bad' }, '123'), null);
  assert.equal(buildLegacyPlanRow({ type: 'daily', time: '99:00', text: 'bad' }, '123'), null);
  assert.equal(buildLegacyPlanRow({ type: 'yearly', month_day: '02-30', time: '09:00', text: 'bad' }, '123'), null);
  assert.equal(buildLegacyPlanRow({ type: 'date', date: '2026-02-29', time: '09:00', text: 'bad' }, '123'), null);
  const valid = buildLegacyPlanRow({ type: 'yearly', month_day: '02-29', time: '9:05', text: 'leap day' }, '123');
  assert.equal(valid.month_day, '02-29');
  assert.equal(valid.time, '09:05');
  const legacyDate = buildLegacyPlanRow({ type: 'date', date: '2026-08-25', jalali_display: '3 شهریور 1405', time: '09:00', text: 'قرار' }, '123');
  assert.equal(legacyDate.display_date, '3 شهریور 1405');
});

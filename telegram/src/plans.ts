import type { PlanRow } from "./types";

const MONTHS = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];
const PERSIAN_DIGITS: Record<string, string> = { "۰":"0", "۱":"1", "۲":"2", "۳":"3", "۴":"4", "۵":"5", "۶":"6", "۷":"7", "۸":"8", "۹":"9", "٠":"0", "١":"1", "٢":"2", "٣":"3", "٤":"4", "٥":"5", "٦":"6", "٧":"7", "٨":"8", "٩":"9" };
const UNITS: Record<string, number> = { صفر:0, یک:1, دو:2, سه:3, چهار:4, پنج:5, شش:6, هفت:7, هشت:8, نه:9 };
const TEENS: Record<string, number> = { ده:10, یازده:11, دوازده:12, سیزده:13, چهارده:14, پانزده:15, پونزده:15, شانزده:16, هفده:17, هجده:18, نوزده:19 };
const TENS: Record<string, number> = { بیست:20, سی:30, چهل:40, پنجاه:50, شصت:60, هفتاد:70, هشتاد:80, نود:90 };
const HUNDREDS: Record<string, number> = { صد:100, دویست:200, سیصد:300, چهارصد:400, پانصد:500, ششصد:600, هفتصد:700, هشتصد:800, نهصد:900 };
const ORDINALS: Record<string, number> = {
  اول:1, یکم:1, دوم:2, سوم:3, چهارم:4, پنجم:5, ششم:6, هفتم:7, هشتم:8, نهم:9, دهم:10,
  یازدهم:11, دوازدهم:12, سیزدهم:13, چهاردهم:14, پانزدهم:15, شانزدهم:16, هفدهم:17,
  هجدهم:18, نوزدهم:19, بیستم:20, "بیست و یکم":21, "بیست و دوم":22, "بیست و سوم":23,
  "بیست و چهارم":24, "بیست و پنجم":25, "بیست و ششم":26, "بیست و هفتم":27,
  "بیست و هشتم":28, "بیست و نهم":29, "سی ام":30, "سی‌ام":30, "سی و یکم":31,
};

function asciiDigits(value: string): string {
  return value.replace(/[۰-۹٠-٩]/g, (digit) => PERSIAN_DIGITS[digit] ?? digit);
}

function persianDigits(value: string): string {
  return value.replace(/[0-9]/g, (digit) => "۰۱۲۳۴۵۶۷۸۹"[Number(digit)]);
}

function wordsToNumber(value: string): number | null {
  let total = 0;
  let current = 0;
  let matched = false;
  for (const word of value.trim().split(/\s+/).filter((part) => part && part !== "و")) {
    if (word in UNITS) { current += UNITS[word]; matched = true; }
    else if (word in TEENS) { current += TEENS[word]; matched = true; }
    else if (word in TENS) { current += TENS[word]; matched = true; }
    else if (word in HUNDREDS) { current += HUNDREDS[word]; matched = true; }
    else if (word === "هزار") { total += (current || 1) * 1000; current = 0; matched = true; }
  }
  return matched ? total + current : null;
}

function parseYear(value: string): number | null {
  const normalized = asciiDigits(value).replace(/\s+/g, "").trim();
  if (/^\d{3,4}$/.test(normalized)) return Number(normalized);
  return wordsToNumber(value);
}

function parseDay(value: string): number | null {
  const normalized = asciiDigits(value).replace(/\s+/g, " ").replace(/‌/g, " ").trim();
  if (/^\d{1,2}$/.test(normalized)) return Number(normalized);
  return ORDINALS[normalized] ?? null;
}

export function jalaliToGregorian(jy: number, jm: number, jd: number): { year: number; month: number; day: number } {
  const y = jy + 1595;
  let days = -355668 + (365 * y) + Math.floor(y / 33) * 8 + Math.floor(((y % 33) + 3) / 4) + jd;
  days += jm < 7 ? (jm - 1) * 31 : (jm - 7) * 30 + 186;
  let gy = 400 * Math.floor(days / 146097);
  days %= 146097;
  if (days > 36524) {
    days -= 1;
    gy += 100 * Math.floor(days / 36524);
    days %= 36524;
    if (days >= 365) days += 1;
  }
  gy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    gy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  let gd = days + 1;
  const leap = (gy % 4 === 0 && gy % 100 !== 0) || gy % 400 === 0;
  const monthDays = [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let gm = 1;
  for (; gm <= 12; gm += 1) {
    if (gd <= monthDays[gm]) break;
    gd -= monthDays[gm];
  }
  return { year: gy, month: gm, day: gd };
}

function isMatchingJalaliDate(gy: number, gm: number, gd: number, jy: number, jm: number, jd: number): boolean {
  try {
    const formatter = new Intl.DateTimeFormat("en-u-ca-persian-nu-latn", {
      timeZone: "UTC", year: "numeric", month: "numeric", day: "numeric",
    });
    const parts = formatter.formatToParts(new Date(Date.UTC(gy, gm - 1, gd, 12)));
    const get = (kind: string) => Number(parts.find((part) => part.type === kind)?.value);
    return get("year") === jy && get("month") === jm && get("day") === jd;
  } catch {
    return false;
  }
}

function validTime(hour: string, minute: string): string | null {
  const h = Number(asciiDigits(hour));
  const m = Number(asciiDigits(minute));
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export type ParsedPlan = Omit<PlanRow, "id" | "chat_id" | "last_sent_key">;

export function parsePlan(input: string): ParsedPlan | null {
  const text = asciiDigits(input.trim());
  let match = text.match(/^روزانه\s+(\d{1,2}):(\d{2})\s+(.+)$/);
  if (match) {
    const time = validTime(match[1], match[2]);
    return time ? { kind: "daily", run_date: null, display_date: null, day_of_month: null, month_day: null, time, body: match[3].trim() } : null;
  }
  match = text.match(/^ماهانه\s+(\d{1,2})\s+(\d{1,2}):(\d{2})\s+(.+)$/);
  if (match) {
    const day = Number(match[1]);
    const time = validTime(match[2], match[3]);
    return time && day >= 1 && day <= 31 ? { kind: "monthly", run_date: null, display_date: null, day_of_month: day, month_day: null, time, body: match[4].trim() } : null;
  }
  match = text.match(/^سالانه\s+(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})\s+(.+)$/);
  if (match) {
    const month = Number(match[1]);
    const day = Number(match[2]);
    const time = validTime(match[3], match[4]);
    const daysInMonth = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (!time || month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]) return null;
    return { kind: "yearly", run_date: null, display_date: null, day_of_month: null, month_day: `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, time, body: match[5].trim() };
  }
  match = text.match(/^تاریخ\s+(.+?)\s+(.+?)\s+(.+?)\s+(\d{1,2}):(\d{2})\s+(.+)$/);
  if (match) {
    const day = parseDay(match[1]);
    const monthName = match[2].trim();
    const year = parseYear(match[3]);
    const time = validTime(match[4], match[5]);
    const month = MONTHS.indexOf(monthName) + 1;
    if (!day || !year || !time || month < 1 || day < 1 || day > 31) return null;
    try {
      const date = jalaliToGregorian(year, month, day);
      const dateString = `${date.year}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`;
      const check = new Date(`${dateString}T00:00:00Z`);
      if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== dateString) return null;
      if (!isMatchingJalaliDate(date.year, date.month, date.day, year, month, day)) return null;
      return { kind: "date", run_date: dateString, display_date: persianDigits(`${match[1].trim()} ${monthName} ${match[3].trim()}`), day_of_month: null, month_day: null, time, body: match[6].trim() };
    } catch { return null; }
  }
  return null;
}

export function formatPlan(plan: PlanRow, index: number): string {
  let when = "";
  if (plan.kind === "daily") when = `هر روز ساعت ${plan.time}`;
  else if (plan.kind === "monthly") when = `هر ماه روز ${plan.day_of_month} ساعت ${plan.time}`;
  else if (plan.kind === "yearly") when = `هر سال ${plan.month_day} ساعت ${plan.time}`;
  else when = `فقط یک‌بار در ${plan.display_date || plan.run_date} ساعت ${plan.time}`;
  return `${index + 1}. [${when}]\n${plan.body}`;
}


export function buildLegacyPlanRow(plan: Record<string, unknown>, chatId: string): Omit<PlanRow, "id"> | null {
  const kind = String(plan.type ?? "");
  const rawTime = String(plan.time ?? "");
  const body = String(plan.text ?? "").trim();
  const timeMatch = rawTime.match(/^(\d{1,2}):(\d{2})$/);
  if (!timeMatch || !body) return null;
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  const lastSent = typeof plan.last_sent === "string" && plan.last_sent.length <= 20 ? plan.last_sent : null;
  if (kind === "daily") return { chat_id: chatId, kind, run_date: null, display_date: null, day_of_month: null, month_day: null, time, body, last_sent_key: lastSent };
  if (kind === "monthly") {
    const day = Number(plan.day);
    if (!Number.isInteger(day) || day < 1 || day > 31) return null;
    return { chat_id: chatId, kind, run_date: null, display_date: null, day_of_month: day, month_day: null, time, body, last_sent_key: lastSent };
  }
  if (kind === "yearly") {
    const match = String(plan.month_day ?? "").match(/^(\d{1,2})-(\d{1,2})$/);
    if (!match) return null;
    const month = Number(match[1]);
    const day = Number(match[2]);
    const daysInMonth = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]) return null;
    return { chat_id: chatId, kind, run_date: null, display_date: null, day_of_month: null, month_day: `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, time, body, last_sent_key: lastSent };
  }
  if (kind === "date") {
    const date = String(plan.date ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const parsed = new Date(`${date}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
    return { chat_id: chatId, kind, run_date: date, display_date: typeof plan.jalali_display === "string" && plan.jalali_display.trim() ? persianDigits(asciiDigits(plan.jalali_display.trim()).slice(0, 100)) : date, day_of_month: null, month_day: null, time, body, last_sent_key: lastSent };
  }
  return null;
}

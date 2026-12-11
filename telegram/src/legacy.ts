/** Shared validation and normalization for the one-time Python memory migration. */

export function isPrivateTelegramChatId(value: unknown): value is string {
  // Telegram private user chat IDs are positive integers. Negative IDs belong
  // to groups/channels and must not enter HORUS's private per-user profile.
  return typeof value === "string" && /^[1-9]\\d{0,19}$/.test(value);
}

export function normalizeLegacyTehranTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const raw = value.trim();

  // A date-only legacy value represents midnight in Tehran, not an invalid
  // ISO string with an offset appended directly to the date.
  if (/^\\d{4}-\\d{2}-\\d{2}$/.test(raw)) {
    const calendarDate = new Date(`${raw}T00:00:00.000Z`);
    if (Number.isNaN(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== raw) return null;
    return new Date(`${raw}T00:00:00+03:30`).toISOString();
  }

  const hasZone = /(?:Z|[+-]\\d{2}:?\\d{2})$/i.test(raw);
  const parsed = new Date(hasZone ? raw : `${raw}+03:30`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

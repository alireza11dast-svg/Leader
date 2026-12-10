import { createBot, processQueuedTasks } from "./bot";
import { writeAudit } from "./db";
import type { Env, PlanRow, UserRow } from "./types";

function tehranParts(date = new Date()): { date: string; time: string; monthDay: string; day: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  const year = get("year"); const month = get("month"); const day = get("day");
  return { date: `${year}-${month}-${day}`, time: `${get("hour")}:${get("minute")}`, monthDay: `${month}-${day}`, day: Number(day) };
}

export async function runScheduled(env: Env): Promise<void> {
  const bot = createBot(env);
  await env.DB.prepare(
    "INSERT INTO system_settings (key, value) VALUES ('last_cron_started', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP",
  ).bind(new Date().toISOString()).run();
  const now = tehranParts();
  await runDuePlans(env, bot.api, now);
  await runFlowRefills(env, bot.api);
  await enqueueDailyProjectReviews(env, now);
  await enqueueDailyBusinessReviews(env, now);
  await processQueuedTasks(env, 2);
  await cleanupOldOperations(env);
  // Mark success only after every scheduled maintenance step completes.
  await env.DB.prepare(
    "INSERT INTO system_settings (key, value) VALUES ('last_cron_heartbeat', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP",
  ).bind(new Date().toISOString()).run();
}

async function cleanupOldOperations(env: Env): Promise<void> {
  // Keep the operational tables bounded without touching user data or active tasks.
  await env.DB.batch([
    env.DB.prepare("DELETE FROM bot_tasks WHERE status IN ('completed','failed') AND updated_at < datetime('now', '-30 days')"),
    env.DB.prepare("DELETE FROM audit_events WHERE created_at < datetime('now', '-90 days')"),
    env.DB.prepare("DELETE FROM admin_auth_attempts WHERE created_at < datetime('now', '-30 days')"),
    env.DB.prepare("DELETE FROM processed_updates WHERE updated_at < datetime('now', '-30 days')"),
  ]);
}

async function runDuePlans(env: Env, api: ReturnType<typeof createBot>["api"], now: ReturnType<typeof tehranParts>): Promise<void> {
  const result = await env.DB.prepare(
    `SELECT p.* FROM plans p WHERE p.time <= ? AND (
       (p.kind = 'daily' AND (p.last_sent_key IS NULL OR p.last_sent_key != ?)) OR
       (p.kind = 'monthly' AND p.day_of_month = ? AND (p.last_sent_key IS NULL OR p.last_sent_key != ?)) OR
       (p.kind = 'yearly' AND p.month_day = ? AND (p.last_sent_key IS NULL OR p.last_sent_key != ?)) OR
       (p.kind = 'date' AND p.run_date = ? AND p.last_sent_key IS NULL)
     ) ORDER BY p.time ASC, p.id ASC LIMIT 5`,
  ).bind(now.time, now.date, now.day, now.date.slice(0, 7), now.monthDay, now.date.slice(0, 4), now.date).all<PlanRow>();
  for (const plan of result.results ?? []) {
    let period = now.date;
    if (plan.kind === "monthly") period = now.date.slice(0, 7);
    if (plan.kind === "yearly") period = now.date.slice(0, 4);
    const claimed = await env.DB.prepare(
      "UPDATE plans SET last_sent_key = ? WHERE id = ? AND (last_sent_key IS NULL OR last_sent_key != ?)",
    ).bind(period, plan.id, period).run();
    if ((claimed.meta?.changes ?? 0) < 1) continue;
    try {
      await api.sendMessage(plan.chat_id, `⏰ یادآوری HORUS\n${plan.body}`);
    } catch (error) {
      await env.DB.prepare("UPDATE plans SET last_sent_key = NULL WHERE id = ? AND last_sent_key = ?").bind(plan.id, period).run();
      await writeAudit(env.DB, "error", "reminder_delivery_failed", error instanceof Error ? error.message : String(error));
      continue;
    }
    if (plan.kind === "date") {
      // A cleanup failure must not make an already-delivered one-time reminder send twice.
      await env.DB.prepare("DELETE FROM plans WHERE id = ? AND last_sent_key = ?").bind(plan.id, period).run()
        .catch((error) => writeAudit(env.DB, "warning", "one_time_reminder_cleanup_failed", error instanceof Error ? error.message : String(error)));
    }
  }
}

async function runFlowRefills(env: Env, api: ReturnType<typeof createBot>["api"]): Promise<void> {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const rows = await env.DB.prepare(
    "SELECT id, chat_id, email, exhausted_at FROM flow_accounts WHERE exhausted_at IS NOT NULL AND notified = 0 AND exhausted_at <= ? ORDER BY exhausted_at ASC, id ASC LIMIT 5",
  ).bind(cutoff).all<{ id: number; chat_id: string; email: string; exhausted_at: string }>();
  for (const row of rows.results ?? []) {
    const claim = await env.DB.prepare("UPDATE flow_accounts SET notified = 1, exhausted_at = NULL WHERE id = ? AND notified = 0 AND exhausted_at IS NOT NULL AND exhausted_at <= ?")
      .bind(row.id, cutoff).run();
    if ((claim.meta?.changes ?? 0) < 1) continue;
    try {
      await api.sendMessage(row.chat_id, `🔋 حدود ۲۴ ساعت از ثبت اتمام اعتبار ${row.email} گذشته است. زمان بررسی شارژ مجدد رسیده؛ وضعیت را در حساب خودت چک کن.`);
    } catch (error) {
      // Restore only the claim we made; do not overwrite a newer /flowout update.
      await env.DB.prepare("UPDATE flow_accounts SET notified = 0, exhausted_at = ? WHERE id = ? AND notified = 1 AND exhausted_at IS NULL")
        .bind(row.exhausted_at, row.id).run();
      await writeAudit(env.DB, "warning", "flow_refill_notification_failed", error instanceof Error ? error.message : String(error));
    }
  }
}

async function enqueueDailyProjectReviews(env: Env, now: ReturnType<typeof tehranParts>): Promise<void> {
  if (!env.OPENROUTER_API_KEY) return;
  const users = await env.DB.prepare(
    `SELECT u.chat_id FROM users u WHERE u.daily_analysis_time <= ?
     AND (u.daily_analysis_last_sent IS NULL OR u.daily_analysis_last_sent != ?)
     AND EXISTS (SELECT 1 FROM projects p WHERE p.chat_id = u.chat_id)
     AND NOT EXISTS (
       SELECT 1 FROM bot_tasks t WHERE t.chat_id = u.chat_id AND t.kind = 'project_analysis'
       AND json_extract(t.payload_json, '$.scheduledDate') = ?
     ) ORDER BY u.daily_analysis_time ASC LIMIT 20`,
  ).bind(now.time, now.date, now.date).all<{ chat_id: string }>();
  const statements = (users.results ?? []).map((user) =>
    env.DB.prepare(
      `INSERT INTO bot_tasks (chat_id, kind, payload_json)
       SELECT ?, 'project_analysis', ? WHERE NOT EXISTS (
         SELECT 1 FROM bot_tasks WHERE chat_id = ? AND kind = 'project_analysis'
         AND json_extract(payload_json, '$.scheduledDate') = ?
       )`,
    ).bind(user.chat_id, JSON.stringify({ scheduledDate: now.date }), user.chat_id, now.date),
  );
  if (statements.length) await env.DB.batch(statements);
}

async function enqueueDailyBusinessReviews(env: Env, now: ReturnType<typeof tehranParts>): Promise<void> {
  if (!env.OPENROUTER_API_KEY) return;
  const users = await env.DB.prepare(
    `SELECT u.chat_id FROM users u WHERE u.business_daily_time <= ?
     AND (u.business_daily_last_sent IS NULL OR u.business_daily_last_sent != ?)
     AND NOT EXISTS (
       SELECT 1 FROM bot_tasks t WHERE t.chat_id = u.chat_id AND t.kind = 'business_analysis'
       AND json_extract(t.payload_json, '$.scheduledDate') = ?
     ) ORDER BY u.business_daily_time ASC LIMIT 20`,
  ).bind(now.time, now.date, now.date).all<Pick<UserRow, "chat_id">>();
  const statements = (users.results ?? []).map((user) =>
    env.DB.prepare(
      `INSERT INTO bot_tasks (chat_id, kind, payload_json)
       SELECT ?, 'business_analysis', ? WHERE NOT EXISTS (
         SELECT 1 FROM bot_tasks WHERE chat_id = ? AND kind = 'business_analysis'
         AND json_extract(payload_json, '$.scheduledDate') = ?
       )`,
    ).bind(user.chat_id, JSON.stringify({ scheduledDate: now.date }), user.chat_id, now.date),
  );
  if (statements.length) await env.DB.batch(statements);
}

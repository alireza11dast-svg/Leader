import type { D1Database, FlowAccountRow, PlanRow, ProjectRow, UserRow } from "./types";

export async function ensureUser(
  db: D1Database,
  chatId: string,
  username?: string,
  firstName?: string,
  defaultCity = "کاشان",
): Promise<UserRow> {
  await db.prepare(
    `INSERT OR IGNORE INTO users (chat_id, username, first_name, city)
     VALUES (?, ?, ?, ?)`,
  ).bind(chatId, username ?? null, firstName ?? null, defaultCity).run();
  await db.prepare(
    `UPDATE users SET username = COALESCE(?, username),
     first_name = COALESCE(?, first_name), updated_at = CURRENT_TIMESTAMP
     WHERE chat_id = ?`,
  ).bind(username ?? null, firstName ?? null, chatId).run();
  const user = await db.prepare("SELECT * FROM users WHERE chat_id = ?")
    .bind(chatId).first<UserRow>();
  if (!user) throw new Error("Could not load or create user record");
  return user;
}

export async function getUser(db: D1Database, chatId: string): Promise<UserRow> {
  const user = await db.prepare("SELECT * FROM users WHERE chat_id = ?")
    .bind(chatId).first<UserRow>();
  if (!user) return ensureUser(db, chatId);
  return user;
}

export async function setUserField(
  db: D1Database,
  chatId: string,
  field: "mode" | "city" | "live_link" | "daily_analysis_time" | "business_daily_time" | "daily_analysis_last_sent" | "business_daily_last_sent" | "pending_json",
  value: string | null,
): Promise<void> {
  const allowed: Record<string, string> = {
    mode: "mode",
    city: "city",
    live_link: "live_link",
    daily_analysis_time: "daily_analysis_time",
    business_daily_time: "business_daily_time",
    daily_analysis_last_sent: "daily_analysis_last_sent",
    business_daily_last_sent: "business_daily_last_sent",
    pending_json: "pending_json",
  };
  const column = allowed[field];
  if (!column) throw new Error("Unsupported user field");
  await db.prepare(`UPDATE users SET ${column} = ?, updated_at = CURRENT_TIMESTAMP WHERE chat_id = ?`)
    .bind(value, chatId).run();
}

export async function addProject(db: D1Database, chatId: string, text: string): Promise<void> {
  await db.prepare("INSERT INTO projects (chat_id, text) VALUES (?, ?)").bind(chatId, text).run();
}

export async function listProjects(db: D1Database, chatId: string): Promise<ProjectRow[]> {
  const result = await db.prepare("SELECT * FROM projects WHERE chat_id = ? ORDER BY id ASC")
    .bind(chatId).all<ProjectRow>();
  return result.results ?? [];
}

export async function deleteProject(db: D1Database, chatId: string, index: number): Promise<ProjectRow | null> {
  const project = await db.prepare(
    "SELECT * FROM projects WHERE chat_id = ? ORDER BY id ASC LIMIT 1 OFFSET ?",
  ).bind(chatId, index).first<ProjectRow>();
  if (!project) return null;
  await db.prepare("DELETE FROM projects WHERE id = ? AND chat_id = ?").bind(project.id, chatId).run();
  return project;
}

export async function addPlan(
  db: D1Database,
  chatId: string,
  plan: Omit<PlanRow, "id" | "chat_id" | "last_sent_key">,
): Promise<void> {
  await db.prepare(
    `INSERT INTO plans (chat_id, kind, run_date, display_date, day_of_month, month_day, time, body)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(chatId, plan.kind, plan.run_date, plan.display_date, plan.day_of_month, plan.month_day, plan.time, plan.body).run();
}

export async function listPlans(db: D1Database, chatId: string): Promise<PlanRow[]> {
  const result = await db.prepare("SELECT * FROM plans WHERE chat_id = ? ORDER BY id ASC")
    .bind(chatId).all<PlanRow>();
  return result.results ?? [];
}

export async function deletePlan(db: D1Database, chatId: string, index: number): Promise<PlanRow | null> {
  const plan = await db.prepare(
    "SELECT * FROM plans WHERE chat_id = ? ORDER BY id ASC LIMIT 1 OFFSET ?",
  ).bind(chatId, index).first<PlanRow>();
  if (!plan) return null;
  await db.prepare("DELETE FROM plans WHERE id = ? AND chat_id = ?").bind(plan.id, chatId).run();
  return plan;
}

export async function addFlowAccount(db: D1Database, chatId: string, email: string): Promise<void> {
  await db.prepare("INSERT OR IGNORE INTO flow_accounts (chat_id, email) VALUES (?, ?)")
    .bind(chatId, email.toLowerCase()).run();
}

export async function listFlowAccounts(db: D1Database, chatId: string): Promise<FlowAccountRow[]> {
  const result = await db.prepare("SELECT * FROM flow_accounts WHERE chat_id = ? ORDER BY id ASC")
    .bind(chatId).all<FlowAccountRow>();
  return result.results ?? [];
}

export async function deleteFlowAccount(db: D1Database, chatId: string, email: string): Promise<boolean> {
  const result = await db.prepare("DELETE FROM flow_accounts WHERE chat_id = ? AND email = ?")
    .bind(chatId, email.toLowerCase()).run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function setFlowExhausted(db: D1Database, chatId: string, email: string): Promise<boolean> {
  const result = await db.prepare(
    `UPDATE flow_accounts SET exhausted_at = ?, notified = 0
     WHERE chat_id = ? AND email = ?`,
  ).bind(new Date().toISOString(), chatId, email.toLowerCase()).run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function getHistory(
  db: D1Database,
  chatId: string,
  mode: string,
): Promise<Array<{ role: "user" | "assistant"; content: string }>> {
  const result = await db.prepare(
    `SELECT role, content FROM conversation_history
     WHERE chat_id = ? AND mode = ? ORDER BY id DESC LIMIT 10`,
  ).bind(chatId, mode).all<{ role: "user" | "assistant"; content: string }>();
  return (result.results ?? []).reverse();
}

export async function appendHistory(
  db: D1Database,
  chatId: string,
  mode: string,
  userText: string,
  assistantText: string,
): Promise<void> {
  await db.batch([
    db.prepare("INSERT INTO conversation_history (chat_id, mode, role, content) VALUES (?, ?, 'user', ?)")
      .bind(chatId, mode, userText),
    db.prepare("INSERT INTO conversation_history (chat_id, mode, role, content) VALUES (?, ?, 'assistant', ?)")
      .bind(chatId, mode, assistantText),
  ]);
  await db.prepare(
    `DELETE FROM conversation_history WHERE chat_id = ? AND mode = ?
     AND id NOT IN (SELECT id FROM conversation_history WHERE chat_id = ? AND mode = ? ORDER BY id DESC LIMIT 20)`,
  ).bind(chatId, mode, chatId, mode).run();
}

export async function writeAudit(
  db: D1Database,
  level: "info" | "warning" | "error",
  event: string,
  detail?: string,
): Promise<void> {
  try {
    await db.prepare("INSERT INTO audit_events (level, event, detail) VALUES (?, ?, ?)")
      .bind(level, event.slice(0, 100), detail?.slice(0, 3000) ?? null).run();
  } catch {
    // Logging must never bring down webhook processing.
  }
}

export async function saveBusinessHistory(
  db: D1Database,
  chatId: string,
  city: string,
  response: string,
  metrics: { growth: number; competition: number; freeOpportunity: number } | null,
): Promise<void> {
  await db.prepare(
    `INSERT INTO business_history (chat_id, city, summary, growth, competition, free_opportunity)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(
    chatId,
    city,
    response.replace(/\s+/g, " ").slice(0, 220),
    metrics?.growth ?? null,
    metrics?.competition ?? null,
    metrics?.freeOpportunity ?? null,
  ).run();
  await db.prepare(
    `DELETE FROM business_history WHERE chat_id = ? AND id NOT IN
     (SELECT id FROM business_history WHERE chat_id = ? ORDER BY id DESC LIMIT 30)`,
  ).bind(chatId, chatId).run();
}

import { getFreeModelCount, getOpenRouterCredits } from "./ai";
import { ensureUser, writeAudit } from "./db";
import { mapLegacyMode, registerBotCommands } from "./bot";
import { buildLegacyPlanRow } from "./plans";
import { isValidTelegramWebhookSecret } from "./security";
import { isSchedulerHeartbeatFresh } from "./scheduler-health";
import type { Env } from "./types";

const COOKIE_NAME = "horus_admin";
const SESSION_SECONDS = 8 * 60 * 60;
const encoder = new TextEncoder();

function normalizeLegacyTehranTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const raw = value.trim();
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const parsed = new Date(hasZone ? raw : `${raw}+03:30`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  if (secret.length < 32) throw new Error("ADMIN_SESSION_SECRET must be at least 32 characters");
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function signSession(secret: string, expires: number): Promise<string> {
  const key = await hmacKey(secret);
  const message = String(expires);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
  return `${message}.${base64Url(signature)}`;
}

async function validSession(request: Request, env: Env): Promise<boolean> {
  const cookie = request.headers.get("Cookie") || "";
  const token = cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1);
  if (!token) return false;
  const [expiresText, signatureText] = token.split(".");
  const expires = Number(expiresText);
  if (!Number.isSafeInteger(expires) || expires <= Math.floor(Date.now() / 1000) || !signatureText) return false;
  try {
    const key = await hmacKey(env.ADMIN_SESSION_SECRET);
    return await crypto.subtle.verify("HMAC", key, fromBase64Url(signatureText), encoder.encode(expiresText));
  } catch { return false; }
}

function json(data: unknown, status = 200, headers?: HeadersInit): Response {
  const result = new Headers(headers);
  result.set("Content-Type", "application/json; charset=utf-8");
  result.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(data), { status, headers: result });
}

async function passwordMatches(expected: string, provided: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
  ]);
  const left = new Uint8Array(a); const right = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
}

async function importLegacyMemory(env: Env, memory: Record<string, unknown>): Promise<{ imported: number; skipped: number; projects: number; plans: number; messages: number; accounts: number }> {
  let imported = 0; let skipped = 0; let projectCount = 0; let planCount = 0; let messageCount = 0; let accountCount = 0;
  const entries = Object.entries(memory).slice(0, 8);
  for (const [chatId, raw] of entries) {
    if (!/^-?\d{1,20}$/.test(chatId) || !raw || typeof raw !== "object" || Array.isArray(raw)) { skipped += 1; continue; }
    const user = raw as Record<string, unknown>;
    const marker = `legacy_import:${chatId}`;
    const done = await env.DB.prepare("SELECT value FROM system_settings WHERE key = ?").bind(marker).first<{ value: string }>();
    if (done) { skipped += 1; continue; }
    await ensureUser(env.DB, chatId, typeof user.username === "string" ? user.username : undefined, typeof user.first_name === "string" ? user.first_name : undefined, env.DEFAULT_CITY || "کاشان");
    const daily = user.daily_analysis && typeof user.daily_analysis === "object" ? user.daily_analysis as Record<string, unknown> : {};
    const business = user.business_daily && typeof user.business_daily === "object" ? user.business_daily as Record<string, unknown> : {};
    const statements = [env.DB.prepare(
      `UPDATE users SET mode = ?, city = ?, live_link = ?, daily_analysis_time = ?, daily_analysis_last_sent = ?,
       business_daily_time = ?, business_daily_last_sent = ?, pending_json = ?, updated_at = CURRENT_TIMESTAMP WHERE chat_id = ?`,
    ).bind(
      mapLegacyMode(String(user.mode ?? "video_creation")),
      typeof business.city === "string" ? business.city : env.DEFAULT_CITY || "کاشان",
      typeof user.live_link === "string" ? user.live_link : null,
      typeof daily.time === "string" && /^\d{2}:\d{2}$/.test(daily.time) ? daily.time : "09:00",
      typeof daily.last_sent === "string" ? daily.last_sent : null,
      typeof business.time === "string" && /^\d{2}:\d{2}$/.test(business.time) ? business.time : "10:00",
      typeof business.last_sent === "string" ? business.last_sent : null,
      user.pending && typeof user.pending === "object" ? (() => {
        const old = user.pending as Record<string, unknown>;
        const mode = mapLegacyMode(String(old.mode ?? "video_creation"));
        const userText = typeof old.userText === "string" ? old.userText : typeof old.user_text === "string" ? old.user_text : "";
        if (!userText || typeof old.final !== "string" || !old.final) return null;
        return JSON.stringify({ mode, userText: userText.slice(0, 8000), final: old.final.slice(0, 12000), attempts: Math.min(6, Math.max(1, Number(old.attempts) || 1)) });
      })() : null,
      chatId,
    )];

    const projects = Array.isArray(user.projects) ? user.projects : [];
    for (const item of projects.slice(0, 100)) {
      const body = typeof item === "string" ? item : item && typeof item === "object" ? String((item as Record<string, unknown>).text ?? "") : "";
      if (!body.trim()) continue;
      statements.push(env.DB.prepare("INSERT INTO projects (chat_id, text) VALUES (?, ?)").bind(chatId, body.slice(0, 4000)));
      projectCount += 1;
    }

    const plans = Array.isArray(user.plans) ? user.plans : [];
    for (const plan of plans.slice(0, 100)) {
      if (!plan || typeof plan !== "object") continue;
      const mapped = buildLegacyPlanRow(plan as Record<string, unknown>, chatId);
      if (!mapped) continue;
      statements.push(env.DB.prepare(
        `INSERT INTO plans (chat_id, kind, run_date, display_date, day_of_month, month_day, time, body, last_sent_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(mapped.chat_id, mapped.kind, mapped.run_date, mapped.display_date, mapped.day_of_month, mapped.month_day, mapped.time, mapped.body.slice(0, 2000), mapped.last_sent_key));
      planCount += 1;
    }

    const accounts = user.flow_accounts && typeof user.flow_accounts === "object" ? user.flow_accounts as Record<string, unknown> : {};
    for (const [email, rawAccount] of Object.entries(accounts).slice(0, 50)) {
      const info = rawAccount && typeof rawAccount === "object" ? rawAccount as Record<string, unknown> : {};
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;
      statements.push(env.DB.prepare(
        "INSERT OR IGNORE INTO flow_accounts (chat_id, email, exhausted_at, notified) VALUES (?, ?, ?, ?)",
      ).bind(chatId, email.toLowerCase(), normalizeLegacyTehranTimestamp(info.exhausted_at), info.notified ? 1 : 0));
      accountCount += 1;
    }

    const histories = user.history && typeof user.history === "object" ? user.history as Record<string, unknown> : {};
    for (const mode of ["video_creation", "business_growth", "live_inflation", "plan_reminder"]) {
      const rawMessages = histories[mode];
      if (!Array.isArray(rawMessages)) continue;
      for (const msg of rawMessages.slice(-20)) {
        if (!msg || typeof msg !== "object") continue;
        const item = msg as Record<string, unknown>;
        if ((item.role !== "user" && item.role !== "assistant") || typeof item.content !== "string") continue;
        statements.push(env.DB.prepare("INSERT INTO conversation_history (chat_id, mode, role, content) VALUES (?, ?, ?, ?)")
          .bind(chatId, mapLegacyMode(mode), item.role, item.content.slice(0, 12000)));
        messageCount += 1;
      }
    }

    const bizHistory = Array.isArray(business.history) ? business.history : [];
    for (const row of bizHistory.slice(-30)) {
      if (!row || typeof row !== "object") continue;
      const item = row as Record<string, unknown>;
      const metrics = item.metrics && typeof item.metrics === "object" ? item.metrics as Record<string, unknown> : {};
      statements.push(env.DB.prepare(
        `INSERT INTO business_history (chat_id, city, summary, growth, competition, free_opportunity, created_at)
         VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`,
      ).bind(chatId, typeof item.city === "string" ? item.city : String(business.city ?? "کاشان"), String(item.summary ?? "").slice(0, 250),
        typeof metrics.growth === "number" ? metrics.growth : null,
        typeof metrics.competition === "number" ? metrics.competition : null,
        typeof metrics.free_opportunity === "number" ? metrics.free_opportunity : null,
        typeof item.date === "string" ? `${item.date} 00:00:00` : null));
    }
    statements.push(env.DB.prepare("INSERT INTO system_settings (key, value) VALUES (?, ?)").bind(marker, new Date().toISOString()));
    // One user per transactional batch keeps the bound-parameter count below
    // Cloudflare's per-invocation script budget even when one user has large history.
    // The marker is part of the same transaction, so retrying the import is idempotent.
    await env.DB.batch(statements);
    imported += 1;
  }
  return { imported, skipped, projects: projectCount, plans: planCount, messages: messageCount, accounts: accountCount };
}

export async function handleAdminRequest(request: Request, env: Env, path: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (path === "/admin/api/login" && method === "POST") {
    if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 16 || !env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 32) {
      return json({ error: "Secrets پنل به‌درستی تنظیم نشده‌اند. ADMIN_PASSWORD باید حداقل ۱۶ و ADMIN_SESSION_SECRET حداقل ۳۲ نویسه باشد." }, 503);
    }
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const attempts = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM admin_auth_attempts WHERE ip = ? AND created_at >= datetime('now', '-15 minutes') AND success = 0",
    ).bind(ip).first<{ count: number }>();
    if ((attempts?.count ?? 0) >= 10) return json({ error: "تعداد تلاش ناموفق زیاد است. ۱۵ دقیقه بعد تلاش کن." }, 429);
    let body: { password?: string };
    try { body = await request.json() as { password?: string }; } catch { return json({ error: "درخواست نامعتبر است." }, 400); }
    const valid = typeof body.password === "string" && body.password.length > 0 && body.password.length <= 256 && await passwordMatches(env.ADMIN_PASSWORD, body.password);
    await env.DB.prepare("INSERT INTO admin_auth_attempts (ip, success) VALUES (?, ?)").bind(ip, valid ? 1 : 0).run();
    if (!valid) return json({ error: "رمز عبور نادرست است." }, 401);
    const expires = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
    const token = await signSession(env.ADMIN_SESSION_SECRET, expires);
    await writeAudit(env.DB, "info", "admin_login", `ip:${ip}`);
    return json({ ok: true }, 200, { "Set-Cookie": `${COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/admin; Max-Age=${SESSION_SECONDS}` });
  }
  if (path === "/admin/api/logout" && method === "POST") {
    return json({ ok: true }, 200, { "Set-Cookie": `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Strict; Path=/admin; Max-Age=0` });
  }
  if (!await validSession(request, env)) return json({ error: "ابتدا وارد پنل شو." }, 401);

  if (path === "/admin/api/overview" && method === "GET") {
    const telegramPromise: Promise<{ ok: boolean; result?: { username?: string } }> = fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getMe`, { signal: AbortSignal.timeout(10_000) })
      .then(async (r) => r.ok ? await r.json() as { ok: boolean; result?: { username?: string } } : { ok: false })
      .catch(() => ({ ok: false }));
    const creditsPromise = env.OPENROUTER_API_KEY ? getOpenRouterCredits(env.OPENROUTER_API_KEY).catch(() => null) : Promise.resolve(null);
    const webhookPromise: Promise<{ ok: boolean; result?: { url?: string; pending_update_count?: number; last_error_message?: string } }> = fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getWebhookInfo`, { signal: AbortSignal.timeout(10_000) })
      .then(async (r) => r.ok ? await r.json() as { ok: boolean; result?: { url?: string; pending_update_count?: number; last_error_message?: string } } : { ok: false })
      .catch(() => ({ ok: false }));
    const [users, projects, plans, errors, pendingTasks, failedTasks, flowAccounts, audit, modelCount, telegram, webhookInfo, credits, heartbeat] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS count FROM users").first<{ count: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM projects").first<{ count: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM plans").first<{ count: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE level = 'error' AND created_at >= datetime('now', '-24 hours')").first<{ count: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM bot_tasks WHERE status IN ('pending','processing')").first<{ count: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM bot_tasks WHERE status = 'failed'").first<{ count: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM flow_accounts").first<{ count: number }>(),
      env.DB.prepare("SELECT id, level, event, detail, created_at FROM audit_events ORDER BY id DESC LIMIT 25").all<Record<string, unknown>>(),
      getFreeModelCount(env.OPENROUTER_API_KEY),
      telegramPromise,
      webhookPromise,
      creditsPromise,
      env.DB.prepare("SELECT value FROM system_settings WHERE key = 'last_cron_heartbeat'").first<{ value: string }>(),
    ]);
    const dbOk = Boolean(await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>().catch(() => null));
    return json({
      stats: { users: users?.count ?? 0, projects: projects?.count ?? 0, plans: plans?.count ?? 0, errors24h: errors?.count ?? 0, pendingTasks: pendingTasks?.count ?? 0, failedTasks: failedTasks?.count ?? 0, flowAccounts: flowAccounts?.count ?? 0 },
      services: {
        database: dbOk,
        telegram: Boolean(telegram.ok),
        telegramUsername: telegram.result?.username ?? null,
        telegramWebhookUrl: webhookInfo.result?.url ?? null,
        telegramPendingUpdates: webhookInfo.result?.pending_update_count ?? 0,
        telegramWebhookLastError: webhookInfo.result?.last_error_message ?? null,
        openrouterKeyConfigured: Boolean(env.OPENROUTER_API_KEY),
        openrouterKeyValid: Boolean(credits),
        openrouterRemainingCredits: credits?.remaining ?? null,
        verifiedFreeModels: modelCount,
        schedulerLastRun: heartbeat?.value ?? null,
        schedulerHealthy: isSchedulerHeartbeatFresh(heartbeat?.value ?? null),
      },
      audit: audit.results ?? [],
    });
  }

  if (path === "/admin/api/register-webhook" && method === "POST") {
    if (!env.BOT_TOKEN || !isValidTelegramWebhookSecret(env.TELEGRAM_WEBHOOK_SECRET)) {
      return json({ error: "BOT_TOKEN یا TELEGRAM_WEBHOOK_SECRET تنظیم نشده یا ضعیف است." }, 503);
    }
    const origin = new URL(request.url).origin;
    try { await registerBotCommands(env); }
    catch (error) { return json({ error: `به‌روزرسانی فرمان‌های تلگرام ناموفق بود: ${error instanceof Error ? error.message : String(error)}` }, 502); }
    const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/setWebhook`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: `${origin}/telegram/webhook`, secret_token: env.TELEGRAM_WEBHOOK_SECRET, drop_pending_updates: false, allowed_updates: ["message", "callback_query"] }),
      signal: AbortSignal.timeout(15_000),
    });
    const result = await response.json() as { ok?: boolean; description?: string };
    if (!response.ok || !result.ok) return json({ error: result.description || "ثبت webhook ناموفق بود." }, 502);
    await writeAudit(env.DB, "info", "webhook_registered", `${origin}/telegram/webhook`);
    return json({ ok: true, webhook: `${origin}/telegram/webhook` });
  }

  if (path === "/admin/api/import-legacy" && method === "POST") {
    const declared = Number(request.headers.get("Content-Length") || 0);
    if (declared > 3_000_000) return json({ error: "حداکثر اندازه فایل ۳ مگابایت است." }, 413);
    let content: string;
    try { content = await request.text(); } catch { return json({ error: "خواندن فایل ناموفق بود." }, 400); }
    if (content.length > 3_000_000) return json({ error: "حداکثر اندازه فایل ۳ مگابایت است." }, 413);
    let legacy: unknown;
    try { legacy = JSON.parse(content); } catch { return json({ error: "فایل باید JSON معتبر memory.json باشد." }, 400); }
    if (!legacy || typeof legacy !== "object" || Array.isArray(legacy)) return json({ error: "ساختار فایل memory.json معتبر نیست." }, 400);
    if (Object.keys(legacy).length > 8) return json({ error: "هر درخواست انتقال حداکثر ۸ کاربر می‌پذیرد؛ پنل باید فایل را خودکار به بسته‌های کوچک تقسیم کند." }, 413);
    const stats = await importLegacyMemory(env, legacy as Record<string, unknown>);
    await writeAudit(env.DB, "info", "legacy_memory_import", JSON.stringify(stats));
    return json({ ok: true, stats });
  }

  if (path === "/admin/api/users" && method === "GET") {
    const result = await env.DB.prepare(
      "SELECT chat_id, username, first_name, mode, city, created_at, updated_at FROM users ORDER BY updated_at DESC LIMIT 100",
    ).all<Record<string, unknown>>();
    return json({ users: result.results ?? [] });
  }

  if (path === "/admin/api/tasks" && method === "GET") {
    const result = await env.DB.prepare("SELECT id, chat_id, kind, status, attempts, error, created_at, updated_at FROM bot_tasks ORDER BY id DESC LIMIT 50").all();
    return json({ tasks: result.results ?? [] });
  }

  if (path === "/admin/api/retry-failed" && method === "POST") {
    const result = await env.DB.prepare(
      "UPDATE bot_tasks SET status = 'pending', attempts = 0, available_at = CURRENT_TIMESTAMP, error = NULL, updated_at = CURRENT_TIMESTAMP WHERE status = 'failed'",
    ).run();
    await writeAudit(env.DB, "warning", "admin_retried_failed_tasks", `count:${result.meta?.changes ?? 0}`);
    return json({ ok: true, retried: result.meta?.changes ?? 0 });
  }

  if (path === "/admin/api/health-check" && method === "POST") {
    const origin = new URL(request.url).origin;
    const [db, telegramResponse, openrouter, gdelt, wiki, webhookResponse, heartbeat] = await Promise.all([
      env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>().then(() => true).catch(() => false),
      fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getMe`, { signal: AbortSignal.timeout(8000) }).then((r) => r.ok).catch(() => false),
      env.OPENROUTER_API_KEY ? getOpenRouterCredits(env.OPENROUTER_API_KEY).then(() => true).catch(() => false) : Promise.resolve(false),
      fetch("https://api.gdeltproject.org/api/v2/doc/doc?query=technology&mode=ArtList&format=json&maxrecords=1", { signal: AbortSignal.timeout(8000) }).then((r) => r.ok).catch(() => false),
      fetch("https://fa.wikipedia.org/w/api.php?action=query&list=search&srsearch=هوروس&format=json&origin=*&srlimit=1", { signal: AbortSignal.timeout(8000) }).then((r) => r.ok).catch(() => false),
      fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getWebhookInfo`, { signal: AbortSignal.timeout(8000) }).then(async (r) => r.ok ? await r.json() as { ok: boolean; result?: { url?: string; pending_update_count?: number; last_error_message?: string } } : { ok: false, result: undefined }).catch(() => ({ ok: false, result: undefined })),
      env.DB.prepare("SELECT value FROM system_settings WHERE key = 'last_cron_heartbeat'").first<{ value: string }>(),
    ]);
    const activeWebhook = webhookResponse.result?.url ?? "";
    const checks = {
      database: db,
      telegram: telegramResponse,
      telegramWebhook: Boolean(webhookResponse.ok && activeWebhook === `${origin}/telegram/webhook`),
      openrouter,
      gdelt,
      wikipedia: wiki,
      scheduler: isSchedulerHeartbeatFresh(heartbeat?.value ?? null),
    };
    const details = {
      telegramWebhookUrl: activeWebhook || null,
      telegramPendingUpdates: webhookResponse.result?.pending_update_count ?? 0,
      telegramWebhookLastError: webhookResponse.result?.last_error_message ?? null,
      schedulerLastSuccessfulRun: heartbeat?.value ?? null,
    };
    await writeAudit(env.DB, Object.values(checks).every(Boolean) ? "info" : "warning", "system_health_check", JSON.stringify({ ...checks, ...details }));
    return json({ checks, details, checkedAt: new Date().toISOString() });
  }

  if (path === "/admin/api/logs" && method === "GET") {
    const result = await env.DB.prepare("SELECT id, level, event, detail, created_at FROM audit_events ORDER BY id DESC LIMIT 100").all();
    return json({ logs: result.results ?? [] });
  }
  return json({ error: "مسیر پیدا نشد." }, 404);
}

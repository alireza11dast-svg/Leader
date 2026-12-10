import { Bot, Context, InlineKeyboard } from "grammy";
import type { BotFullInfo } from "grammy/types";
import type { Env, UserRow } from "./types";
import {
  addFlowAccount, addPlan, addProject, appendHistory, deleteFlowAccount, deletePlan,
  deleteProject, ensureUser, getHistory, getUser, listFlowAccounts, listPlans,
  listProjects, saveBusinessHistory, setFlowExhausted, setUserField, writeAudit,
} from "./db";
import { askAI, getOpenRouterCredits, parseBusinessMetrics, searchWeb, sourcesAsPrompt, type AIMessage } from "./ai";
import { formatPlan, parsePlan } from "./plans";

export const MODE_DEFINITIONS = {
  video_creation: {
    title: "🎬 ساخت ویدیو",
    help: "ایده یا سناریوی کوتاه بفرست تا سناریوی منسجم، سکانس‌بندی و پرامپت سینمایی آماده تولید دریافت کنی.",
    prompt: "تو کارگردان، فیلم‌بردار و تدوین‌گر حرفه‌ای هستی. از ایده کوتاه کاربر سناریوی کامل و قابل اجرا بساز. برای هر سکانس، قاب‌بندی، حرکت دوربین، نور، لوکیشن، پالت رنگ، صدا و پرامپت مستقل بده. اگر چند سکانس است، پیوستگی محیط و ظاهر شخصیت‌ها را دقیق حفظ کن. خروجی فارسی، کاربردی و قابل کپی باشد. اگر دیالوگ فارسی دارد، تلفظ و مکث‌ها را هم مشخص کن.",
  },
  business_growth: {
    title: "🎯 جذب کسب‌وکارهای بزرگ",
    help: "نام صنعت یا کسب‌وکار را بفرست تا فرصت‌های همکاری مداوم، ایده‌های دیجیتال و پیام پیشنهادی بررسی شود.",
    prompt: "تو مشاور اجرایی توسعه کسب‌وکار دیجیتال برای یک استودیوی تک‌نفره هستی. برای کسب‌وکار هدف، مشکل واقعی جذب و تبدیل مشتری را تشخیص بده، ۲ تا ۴ راهکار خلاقانه و قابل ساخت توسط یک نفر پیشنهاد بده، مدل درآمدی تکرارشونده و هزینه/ریسک/زمان اجرا را روشن کن، یک پیام معرفی کوتاه و غیراغراق‌آمیز بنویس و دقیقاً یک قدم عملی برای شروع امروز تعیین کن. اگر نتایج جست‌وجو ضمیمه شده، فقط ادعاهای سازگار با منبع را بیان کن؛ اگر مدرک کافی نیست صریح بگو.",
  },
  live_inflation: {
    title: "📊 تورم و جوان ایرانی",
    help: "این حالت لینک صفحه لایو ثبت‌شده را برایت می‌فرستد. لینک را با /setlivelink ثبت کن.",
    prompt: "",
  },
  plan_reminder: {
    title: "🗓 پلن‌ها و یادآوری",
    help: "یادآوری روزانه، ماهانه، سالانه و یک‌باره با تاریخ شمسی ثبت کن. نمونه‌ها: روزانه 09:00 متن، ماهانه 01 10:00 متن، سالانه 01-01 12:00 متن، تاریخ سوم شهریور 1405 09:00 متن.",
    prompt: "",
  },
} as const;

export type ModeKey = keyof typeof MODE_DEFINITIONS;
const MAX_IMPROVE_ATTEMPTS = 6;
const TELEGRAM_CHUNK = 3900;

interface PendingAnswer {
  mode: ModeKey;
  userText: string;
  final: string;
  attempts: number;
}

function isMode(value: string): value is ModeKey {
  return value in MODE_DEFINITIONS;
}

function modeKeyboard(): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  for (const [key, mode] of Object.entries(MODE_DEFINITIONS)) keyboard.text(mode.title, `mode:${key}`).row();
  return keyboard;
}

function feedbackKeyboard(): InlineKeyboard {
  return new InlineKeyboard().text("✅ تأیید و ذخیره", "fb:approve").text("🔁 بهترش کن", "fb:improve");
}

function splitText(input: string): string[] {
  const remaining = input.trim();
  if (remaining.length <= TELEGRAM_CHUNK) return [remaining];
  const parts: string[] = [];
  let rest = remaining;
  while (rest.length > TELEGRAM_CHUNK) {
    const window = rest.slice(0, TELEGRAM_CHUNK);
    let at = window.lastIndexOf("\n\n");
    if (at < TELEGRAM_CHUNK * 0.4) at = window.lastIndexOf("\n");
    if (at < TELEGRAM_CHUNK * 0.4) at = window.lastIndexOf(" ");
    if (at < TELEGRAM_CHUNK * 0.4) at = TELEGRAM_CHUNK;
    parts.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

async function sendLong(ctx: Context, text: string, keyboard?: InlineKeyboard): Promise<void> {
  const chunks = splitText(text);
  for (let i = 0; i < chunks.length; i += 1) {
    if (keyboard && i === chunks.length - 1) await ctx.reply(chunks[i], { reply_markup: keyboard });
    else await ctx.reply(chunks[i]);
  }
}

function welcomeText(): string {
  const lines = ["سلام. من دستیار HORUS هستم. از منوی زیر یک حالت انتخاب کن یا دستور موردنظرت را اجرا کن.\n"];
  for (const mode of Object.values(MODE_DEFINITIONS)) lines.push(`${mode.title}\n${mode.help}\n`);
  lines.push("📁 پروژه‌ها: /addproject، /projects، /analyze\n📈 تحلیل کسب‌وکار: /setcity، /analyzebiz، /bizhistory\n⏰ یادآوری‌ها: /plans، /delplan\nبرای راهنما /help را بفرست.");
  return lines.join("\n");
}

function helpText(): string {
  return [
    "راهنمای ربات HORUS",
    "/start - شروع و نمایش منو",
    "/mode - انتخاب حالت فعال",
    "/status - وضعیت حالت و تنظیمات",
    "/credits - اعتبار OpenRouter (در صورت اتصال کلید)",
    "/addaccount ایمیل - افزودن اکانت Google Flow",
    "/accounts - فهرست اکانت‌ها",
    "/flowout ایمیل - ثبت اتمام اعتبار اکانت",
    "/delaccount ایمیل - حذف اکانت",
    "/plans - فهرست یادآوری‌ها",
    "/delplan شماره - حذف یادآوری",
    "/addproject توضیح - ثبت پروژه",
    "/projects - فهرست پروژه‌ها",
    "/delproject شماره - حذف پروژه",
    "/analyze - تحلیل پروژه‌ها و پنج اقدام بعدی",
    "/setcity نام شهر - شهر پیش‌فرض تحلیل کسب‌وکار",
    "/setdailytime HH:MM - زمان گزارش پروژه روزانه به وقت تهران",
    "/setbiztime HH:MM - زمان گزارش بازار روزانه به وقت تهران",
    "/analyzebiz - تحلیل فوری فرصت‌های کسب‌وکار",
    "/bizhistory - روند شاخص‌های تحلیل کسب‌وکار",
    "/setlivelink https://... - ثبت لینک صفحه لایو",
    "یادآوری‌ها: روزانه HH:MM متن | ماهانه DD HH:MM متن | سالانه MM-DD HH:MM متن | تاریخ سوم شهریور 1405 09:00 متن",
    "پاسخ‌های هوش مصنوعی تا زمان تأیید شما وارد حافظه گفتگو نمی‌شوند.",
  ].join("\n");
}

function getChatId(ctx: Context): string | null {
  return ctx.chat?.id != null ? String(ctx.chat.id) : null;
}

async function getCurrentUser(ctx: Context, env: Env): Promise<UserRow | null> {
  const chatId = getChatId(ctx);
  if (!chatId) return null;
  return ensureUser(env.DB, chatId, ctx.from?.username, ctx.from?.first_name, env.DEFAULT_CITY || "کاشان");
}

async function aiReply(env: Env, chatId: string, mode: ModeKey, userText: string, improveText?: string): Promise<string> {
  const history = await getHistory(env.DB, chatId, mode);
  let sources: Awaited<ReturnType<typeof searchWeb>> = [];
  const messages: AIMessage[] = [
    { role: "system", content: MODE_DEFINITIONS[mode].prompt },
    ...history,
    { role: "user", content: userText },
  ];
  if (mode === "business_growth") {
    const user = await getUser(env.DB, chatId);
    sources = await searchWeb(`${user.city} ${userText}`, 5);
    messages.push({ role: "system", content: sourcesAsPrompt(sources) });
  }
  if (improveText) messages.push({ role: "system", content: `پاسخ قبلی که تأیید نشده است:\n${improveText}\n\nنسخه بعدی را دقیق‌تر، کامل‌تر و اجرایی‌تر کن. چیزی را بدون پشتوانه قطعی جلوه نده.` });
  const result = await askAI(env, messages);
  if (!sources.length) return result.text;
  return `${result.text}\n\nمنابع بررسی‌شده (تاریخ نمایه با تاریخ انتشار یکسان نیست):\n${sources.map((source, i) => `${i + 1}. ${source.title}\n${source.url}`).join("\n")}`;
}


async function enqueueTask(env: Env, chatId: string, kind: string, payload: Record<string, unknown>): Promise<void> {
  const result = await env.DB.prepare(
    `INSERT INTO bot_tasks (chat_id, kind, payload_json)
     SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM bot_tasks WHERE chat_id = ? AND status IN ('pending','processing')) < 3`,
  ).bind(chatId, kind, JSON.stringify(payload), chatId).run();
  if ((result.meta?.changes ?? 0) < 1) throw new Error("USER_TASK_QUEUE_FULL");
}

async function enqueueAITask(env: Env, chatId: string, kind: "ai_chat" | "ai_improve", payload: Record<string, unknown>): Promise<void> {
  const result = await env.DB.prepare(
    `INSERT INTO bot_tasks (chat_id, kind, payload_json)
     SELECT ?, ?, ?
     WHERE NOT EXISTS (
       SELECT 1 FROM bot_tasks WHERE chat_id = ? AND kind IN ('ai_chat','ai_improve')
       AND status IN ('pending','processing')
     )
     AND (SELECT COUNT(*) FROM bot_tasks WHERE chat_id = ? AND status IN ('pending','processing')) < 3
     AND (? = 'ai_improve' OR EXISTS (
       SELECT 1 FROM users WHERE chat_id = ? AND pending_json IS NULL
     ))`,
  ).bind(chatId, kind, JSON.stringify(payload), chatId, chatId, kind, chatId).run();
  if ((result.meta?.changes ?? 0) < 1) throw new Error("AI_RESPONSE_PENDING");
}

async function runProjectAnalysis(ctx: Context, env: Env): Promise<void> {
  const chatId = getChatId(ctx);
  if (!chatId) return;
  const projects = await listProjects(env.DB, chatId);
  if (!projects.length) { await ctx.reply("هنوز پروژه‌ای ثبت نکرده‌ای. با /addproject توضیح پروژه را اضافه کن."); return; }
  await enqueueTask(env, chatId, "project_analysis", {});
  await ctx.reply("درخواست تحلیل پروژه ثبت شد. نتیجه پس از پردازش برایت ارسال می‌شود.");
}

const BACKUP_IDEAS = [
  "ربات پاسخ‌گویی و سفارش‌گیری ۲۴ساعته برای پیام‌رسان‌ها",
  "کاتالوگ دیجیتال محصولات با جست‌وجو و فرم درخواست قیمت",
  "سیستم پیگیری مشتریان و یادآوری خرید مجدد",
  "بسته تولید ویدئوی تبلیغاتی ماهانه",
  "داشبورد ساده مدیریت سفارش و سرنخ فروش",
];

async function runBusinessAnalysis(ctx: Context, env: Env): Promise<void> {
  const chatId = getChatId(ctx);
  if (!chatId) return;
  await enqueueTask(env, chatId, "business_analysis", {});
  await ctx.reply("درخواست تحلیل بازار ثبت شد. جست‌وجوی آنلاین و گزارش در صف پردازش قرار گرفت.");
}

export function createBot(env: Env, botInfo?: BotFullInfo): Bot<Context> {
  const bot = new Bot(env.BOT_TOKEN, botInfo ? { botInfo } : undefined);

  // Telegram may retry a webhook when the response is delayed or fails. Claim each
  // update before side effects; a stale claim can be recovered after a crashed isolate.
  bot.use(async (ctx, next) => {
    const updateId = ctx.update.update_id;
    const inserted = await env.DB.prepare(
      "INSERT OR IGNORE INTO processed_updates (update_id, status) VALUES (?, 'processing')",
    ).bind(updateId).run();
    if ((inserted.meta?.changes ?? 0) < 1) {
      const reclaimed = await env.DB.prepare(
        `UPDATE processed_updates SET status = 'processing', updated_at = CURRENT_TIMESTAMP
         WHERE update_id = ? AND status != 'completed' AND updated_at < datetime('now', '-2 minutes')`,
      ).bind(updateId).run();
      if ((reclaimed.meta?.changes ?? 0) < 1) return;
    }
    try {
      await next();
      await env.DB.prepare(
        "UPDATE processed_updates SET status = 'completed', updated_at = CURRENT_TIMESTAMP WHERE update_id = ?",
      ).bind(updateId).run();
    } catch (error) {
      await env.DB.prepare(
        "UPDATE processed_updates SET status = 'failed', updated_at = CURRENT_TIMESTAMP WHERE update_id = ?",
      ).bind(updateId).run().catch(() => undefined);
      throw error;
    }
  });

  // The bot stores private projects, account emails and chat history. Do not let
  // multiple group members share one chat_id-backed personal profile.
  bot.use(async (ctx, next) => {
    if (ctx.chat && ctx.chat.type !== "private") {
      if (ctx.callbackQuery) {
        await ctx.answerCallbackQuery({ text: "برای حفظ حریم خصوصی، ربات فقط در گفتگوی خصوصی فعال است." }).catch(() => undefined);
      } else if (ctx.message && (ctx.chat.type === "group" || ctx.chat.type === "supergroup")) {
        await ctx.reply("برای حفظ حریم خصوصی، لطفاً ربات HORUS را در گفتگوی خصوصی باز کن.").catch(() => undefined);
      }
      return;
    }
    await next();
  });

  // Error boundaries work with webhooks and long polling. bot.catch alone is
  // only used by the long-polling runner.
  const safe = bot.errorBoundary(async (error) => {
    console.error("grammY webhook update error:", error.error);
    const message = error.error instanceof Error ? error.error.message : String(error.error);
    if (error.ctx.chat) {
      if (message.includes("USER_TASK_QUEUE_FULL")) await error.ctx.reply("صف پردازش شما پر است. پس از پایان یکی از درخواست‌ها دوباره تلاش کن.").catch(() => undefined);
      else if (message.includes("AI_RESPONSE_PENDING")) await error.ctx.reply("یک درخواست هوش مصنوعی در حال پردازش است یا پاسخ قبلی هنوز تأیید نشده.").catch(() => undefined);
      else await error.ctx.reply("در اجرای این دستور خطایی رخ داد. جزئیات فنی ثبت شد؛ دوباره تلاش کن یا /help را ببین.").catch(() => undefined);
    }
    await writeAudit(env.DB, "error", "telegram_update_error", message).catch((auditError) => {
      console.error("Could not write Telegram update error to audit log:", auditError);
    });
  });

  safe.command("start", async (ctx) => {
    const user = await getCurrentUser(ctx, env);
    if (user) await writeAudit(env.DB, "info", "telegram_start", `chat:${user.chat_id}`);
    await ctx.reply(welcomeText(), { reply_markup: modeKeyboard() });
  });
  safe.command("help", (ctx) => ctx.reply(helpText()));
  safe.command("mode", (ctx) => ctx.reply("حالت موردنظر را انتخاب کن:", { reply_markup: modeKeyboard() }));
  safe.command("status", async (ctx) => {
    const user = await getCurrentUser(ctx, env);
    if (user) await ctx.reply(`حالت فعلی: ${MODE_DEFINITIONS[isMode(user.mode) ? user.mode : "video_creation"].title}\nشهر تحلیل: ${user.city}\nشناسه کاربر: ${user.chat_id}`);
  });
  safe.command("credits", async (ctx) => {
    try {
      const credits = await getOpenRouterCredits(env.OPENROUTER_API_KEY);
      await ctx.reply(`اعتبار OpenRouter (دلار)\nکل: ${credits.total}\nمصرف‌شده: ${credits.used}\nباقی‌مانده: ${credits.remaining}`);
    } catch (error) { await ctx.reply(error instanceof Error && error.message.includes("NOT_CONFIGURED") ? "کلید OpenRouter تنظیم نشده است." : "دریافت اعتبار ناموفق بود."); }
  });
  safe.command("addaccount", async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) return;
    const email = ctx.match.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { await ctx.reply("فرمت: /addaccount email@example.com"); return; }
    await addFlowAccount(env.DB, chatId, email);
    await ctx.reply(`اکانت ${email} ثبت شد.`);
  });
  safe.command("delaccount", async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) return;
    const email = ctx.match.trim().toLowerCase();
    if (!email) { await ctx.reply("فرمت: /delaccount email@example.com"); return; }
    await ctx.reply(await deleteFlowAccount(env.DB, chatId, email) ? "اکانت حذف شد." : "این ایمیل در فهرست نیست.");
  });
  safe.command("accounts", async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) return;
    const accounts = await listFlowAccounts(env.DB, chatId);
    await ctx.reply(accounts.length ? accounts.map((a, i) => `${i + 1}. ${a.email} | ${a.exhausted_at ? (a.notified ? "شارژ یادآوری شده" : "در انتظار شارژ") : "فعال"}`).join("\n") : "اکانتی ثبت نشده است.");
  });
  safe.command("flowout", async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) return;
    const accounts = await listFlowAccounts(env.DB, chatId);
    const email = ctx.match.trim().toLowerCase() || (accounts.length === 1 ? accounts[0].email : "");
    if (!email) { await ctx.reply("فرمت: /flowout email@example.com"); return; }
    if (!await setFlowExhausted(env.DB, chatId, email)) { await ctx.reply("این ایمیل ثبت نشده است. ابتدا /addaccount را اجرا کن."); return; }
    await ctx.reply(`اتمام اعتبار ${email} ثبت شد. حدود ۲۴ ساعت دیگر یادآوری می‌کنم که دوباره بررسی‌اش کنی.`);
  });
  safe.command("plans", async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) return;
    const plans = await listPlans(env.DB, chatId);
    await ctx.reply(plans.length ? plans.map((p, i) => formatPlan(p, i)).join("\n\n") : "یادآوری‌ای ثبت نشده است.");
  });
  safe.command("delplan", async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) return;
    const index = Number(ctx.match.trim());
    if (!Number.isInteger(index) || index < 1) { await ctx.reply("فرمت: /delplan شماره"); return; }
    const removed = await deletePlan(env.DB, chatId, index - 1);
    await ctx.reply(removed ? `یادآوری حذف شد: ${removed.body}` : "شماره یادآوری پیدا نشد.");
  });
  safe.command("cancelpending", async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) return;
    const user = await getUser(env.DB, chatId);
    if (!user.pending_json) { await ctx.reply("پاسخی برای لغو وجود ندارد."); return; }
    const results = await env.DB.batch([
      env.DB.prepare(
        `UPDATE bot_tasks SET status = 'completed', error = 'Cancelled by user', updated_at = CURRENT_TIMESTAMP
         WHERE chat_id = ? AND kind IN ('ai_chat','ai_improve') AND status IN ('pending','failed')`,
      ).bind(chatId),
      env.DB.prepare(
        `UPDATE users SET pending_json = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE chat_id = ? AND pending_json IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM bot_tasks WHERE chat_id = ? AND kind IN ('ai_chat','ai_improve') AND status = 'processing')`,
      ).bind(chatId, chatId),
    ]);
    if ((results[1]?.meta?.changes ?? 0) < 1) {
      await ctx.reply("یک پردازش هنوز در حال اجراست؛ پس از پایان آن دوباره /cancelpending را بفرست.");
      return;
    }
    await ctx.reply("پاسخ تأییدنشده لغو شد. اکنون می‌توانی درخواست تازه‌ای بفرستی.");
  });
  safe.command("addproject", async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) return;
    const body = ctx.match.trim();
    if (!body) { await ctx.reply("فرمت: /addproject توضیح پروژه"); return; }
    await addProject(env.DB, chatId, body);
    await ctx.reply("پروژه ثبت شد.");
  });
  safe.command("projects", async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) return;
    const projects = await listProjects(env.DB, chatId);
    await ctx.reply(projects.length ? projects.map((p, i) => `${i + 1}. ${p.text}`).join("\n") : "پروژه‌ای ثبت نشده است.");
  });
  safe.command("delproject", async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) return;
    const index = Number(ctx.match.trim());
    if (!Number.isInteger(index) || index < 1) { await ctx.reply("فرمت: /delproject شماره"); return; }
    const removed = await deleteProject(env.DB, chatId, index - 1);
    await ctx.reply(removed ? `پروژه حذف شد: ${removed.text}` : "شماره پروژه پیدا نشد.");
  });
  safe.command("analyze", (ctx) => runProjectAnalysis(ctx, env));
  safe.command("setcity", async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) return;
    const city = ctx.match.trim();
    if (!city || city.length > 80) { await ctx.reply("فرمت: /setcity نام شهر"); return; }
    await setUserField(env.DB, chatId, "city", city);
    await ctx.reply(`شهر تحلیل روی «${city}» تنظیم شد.`);
  });
  safe.command("setdailytime", async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) return;
    const time = ctx.match.trim().replace(/[۰-۹]/g, (digit) => "۰۱۲۳۴۵۶۷۸۹".indexOf(digit).toString());
    const match = time.match(/^(\d{1,2}):(\d{2})$/);
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) { await ctx.reply("فرمت: /setdailytime 09:00 (به وقت تهران)"); return; }
    const normalized = `${String(Number(match[1])).padStart(2, "0")}:${match[2]}`;
    await setUserField(env.DB, chatId, "daily_analysis_time", normalized);
    await ctx.reply(`زمان تحلیل روزانه پروژه‌ها روی ${normalized} به وقت تهران تنظیم شد.`);
  });
  safe.command("setbiztime", async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) return;
    const time = ctx.match.trim().replace(/[۰-۹]/g, (digit) => "۰۱۲۳۴۵۶۷۸۹".indexOf(digit).toString());
    const match = time.match(/^(\d{1,2}):(\d{2})$/);
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) { await ctx.reply("فرمت: /setbiztime 10:00 (به وقت تهران)"); return; }
    const normalized = `${String(Number(match[1])).padStart(2, "0")}:${match[2]}`;
    await setUserField(env.DB, chatId, "business_daily_time", normalized);
    await ctx.reply(`زمان تحلیل روزانه کسب‌وکار روی ${normalized} به وقت تهران تنظیم شد.`);
  });
  safe.command("analyzebiz", (ctx) => runBusinessAnalysis(ctx, env));
  safe.command("bizhistory", async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) return;
    const history = await env.DB.prepare("SELECT created_at, city, summary, growth, competition, free_opportunity FROM business_history WHERE chat_id = ? ORDER BY id DESC LIMIT 14")
      .bind(chatId).all<{ created_at: string; city: string; summary: string; growth: number | null; competition: number | null; free_opportunity: number | null }>();
    const entries = history.results ?? [];
    await ctx.reply(entries.length ? entries.reverse().map((e) => `${e.created_at.slice(0, 10)} | ${e.city}\nرشد: ${e.growth ?? "نامشخص"}/10، رقابت: ${e.competition ?? "نامشخص"}/10، فرصت رایگان: ${e.free_opportunity ?? "نامشخص"}/10\n${e.summary}`).join("\n\n") : "هنوز تحلیلی ثبت نشده است. /analyzebiz را اجرا کن.");
  });
  safe.command("setlivelink", async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) return;
    const link = ctx.match.trim();
    try {
      const url = new URL(link);
      if (!/^https?:$/.test(url.protocol)) throw new Error("scheme");
      await setUserField(env.DB, chatId, "live_link", url.toString());
      await ctx.reply("لینک صفحه لایو ذخیره شد.");
    } catch { await ctx.reply("فرمت: /setlivelink https://example.com"); }
  });

  safe.callbackQuery(/^mode:/, async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) { await ctx.answerCallbackQuery(); return; }
    const key = ctx.callbackQuery.data.slice(5);
    if (!isMode(key)) { await ctx.answerCallbackQuery({ text: "حالت ناشناخته است." }); return; }
    await ensureUser(env.DB, chatId, ctx.from.username, ctx.from.first_name, env.DEFAULT_CITY || "کاشان");
    await setUserField(env.DB, chatId, "mode", key);
    await ctx.answerCallbackQuery({ text: "حالت فعال شد." });
    await ctx.reply(`${MODE_DEFINITIONS[key].title}\n\n${MODE_DEFINITIONS[key].help}`);
  });
  safe.callbackQuery(/^fb:(approve|improve)$/, async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) { await ctx.answerCallbackQuery(); return; }
    const user = await getUser(env.DB, chatId);
    let pending: PendingAnswer | null = null;
    try { pending = user.pending_json ? JSON.parse(user.pending_json) as PendingAnswer : null; } catch { pending = null; }
    if (!pending || !isMode(pending.mode)) { await ctx.answerCallbackQuery({ text: "پاسخ در انتظار پیدا نشد." }); return; }
    if (ctx.callbackQuery.data === "fb:approve") {
      await appendHistory(env.DB, chatId, pending.mode, pending.userText, pending.final);
      await setUserField(env.DB, chatId, "pending_json", null);
      await ctx.answerCallbackQuery({ text: "پاسخ در حافظه گفتگو ذخیره شد." });
      await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }).catch(() => undefined);
      return;
    }
    if ((pending.attempts ?? 1) >= MAX_IMPROVE_ATTEMPTS) {
      await ctx.answerCallbackQuery({ text: "سقف تلاش برای بهبود پر شده است." });
      return;
    }
    await ctx.answerCallbackQuery({ text: "نسخه بهتر در حال آماده‌سازی است…" });
    await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }).catch(() => undefined);
    await enqueueAITask(env, chatId, "ai_improve", { pending });
    await ctx.reply("درخواست بهبود ثبت شد؛ نسخه جدید پس از پردازش ارسال می‌شود.");
  });

  safe.on("message:text", async (ctx) => {
    const chatId = getChatId(ctx); if (!chatId) return;
    const text = ctx.message.text.trim();
    if (text.startsWith("/")) return;
    const user = await getCurrentUser(ctx, env);
    if (!user) return;
    if (/^(سلام|درود|وقت بخیر|صبح بخیر|عصر بخیر|شب بخیر|hello|hi)(\s|[!.؟?]|$)/i.test(text) && text.length < 30) {
      await ctx.reply("سلام. از منو یک حالت انتخاب کن یا درخواستت را بنویس.", { reply_markup: modeKeyboard() });
      return;
    }
    const mode: ModeKey = isMode(user.mode) ? user.mode : "video_creation";
    if (mode === "plan_reminder") {
      const plan = parsePlan(text);
      if (!plan) { await ctx.reply("فرمت را بررسی کن. نمونه:\nروزانه 09:00 بررسی سفارش‌ها\nماهانه 01 10:00 پرداخت قبض\nسالانه 01-01 12:00 مرور هدف‌ها\nتاریخ سوم شهریور 1405 09:00 قرار"); return; }
      await addPlan(env.DB, chatId, plan);
      await ctx.reply("یادآوری ثبت شد. برای دیدن فهرست /plans را بفرست.");
      return;
    }
    if (mode === "live_inflation") {
      await ctx.reply(user.live_link || "هنوز لینکی ثبت نشده است. با /setlivelink آدرس را ثبت کن.");
      return;
    }
    if (user.pending_json) {
      await ctx.reply("یک پاسخ هنوز در انتظار تأیید یا بهبود است. ابتدا دکمه زیر همان پاسخ را انتخاب کن؛ بعد درخواست جدید ثبت کن.");
      return;
    }
    try {
      await enqueueAITask(env, chatId, "ai_chat", { mode, text });
    } catch (error) {
      if (error instanceof Error && error.message === "AI_RESPONSE_PENDING") {
        await ctx.reply("یک درخواست هوش مصنوعی دیگر در صف است یا پاسخ قبلی هنوز تعیین تکلیف نشده. پس از دریافت و تأیید آن، درخواست بعدی را بفرست.");
        return;
      }
      throw error;
    }
    await ctx.reply(mode === "business_growth" ? "درخواست ثبت شد. ابتدا منابع آنلاین بررسی می‌شوند و سپس پاسخ می‌رسد." : "درخواست ثبت شد و در صف پردازش قرار گرفت.");
  });



  return bot;
}

export async function registerBotCommands(env: Env): Promise<void> {
  const bot = createBot(env);
  await bot.api.setMyCommands([
    { command: "start", description: "شروع ربات و نمایش منو" },
    { command: "help", description: "راهنمای کامل" },
    { command: "mode", description: "انتخاب حالت فعال" },
    { command: "status", description: "وضعیت حساب و تنظیمات" },
    { command: "credits", description: "اعتبار OpenRouter" },
    { command: "addaccount", description: "افزودن اکانت Flow" },
    { command: "accounts", description: "فهرست اکانت‌های Flow" },
    { command: "flowout", description: "ثبت اتمام اعتبار Flow" },
    { command: "delaccount", description: "حذف اکانت Flow" },
    { command: "addproject", description: "ثبت پروژه جدید" },
    { command: "projects", description: "فهرست پروژه‌ها" },
    { command: "delproject", description: "حذف پروژه" },
    { command: "analyze", description: "تحلیل پروژه‌ها و اقدام‌های بعدی" },
    { command: "setcity", description: "تنظیم شهر تحلیل بازار" },
    { command: "setdailytime", description: "تنظیم ساعت گزارش روزانه پروژه" },
    { command: "setbiztime", description: "تنظیم ساعت تحلیل روزانه بازار" },
    { command: "analyzebiz", description: "تحلیل فرصت کسب‌وکار" },
    { command: "bizhistory", description: "روند تحلیل بازار" },
    { command: "plans", description: "یادآوری‌های ثبت‌شده" },
    { command: "delplan", description: "حذف یادآوری" },
    { command: "cancelpending", description: "لغو پاسخ تأییدنشده" },
    { command: "setlivelink", description: "ثبت لینک صفحه لایو" },
  ]);
}

interface BotTaskRow {
  id: number;
  chat_id: string;
  kind: string;
  payload_json: string;
  attempts: number;
}

async function sendApiLong(api: ReturnType<typeof createBot>["api"], chatId: string, text: string, keyboard?: InlineKeyboard): Promise<void> {
  const chunks = splitText(text);
  for (let i = 0; i < chunks.length; i += 1) {
    await api.sendMessage(chatId, chunks[i], i === chunks.length - 1 && keyboard ? { reply_markup: keyboard } : {});
  }
}

export async function processQueuedTasks(env: Env, limit = 2): Promise<void> {
  const bot = createBot(env);
  const rows = await env.DB.prepare(
    `SELECT id, chat_id, kind, payload_json, attempts FROM bot_tasks
     WHERE (status = 'pending' AND available_at <= CURRENT_TIMESTAMP)
        OR (status = 'processing' AND updated_at < datetime('now', '-10 minutes'))
     ORDER BY id ASC LIMIT ?`,
  ).bind(Math.min(Math.max(limit, 1), 5)).all<BotTaskRow>();
  for (const task of rows.results ?? []) {
    const claim = await env.DB.prepare(
      `UPDATE bot_tasks SET status = 'processing', attempts = attempts + 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND (status = 'pending' OR (status = 'processing' AND updated_at < datetime('now', '-10 minutes')))` ,
    ).bind(task.id).run();
    if ((claim.meta?.changes ?? 0) < 1) continue;
    try {
      let payload = JSON.parse(task.payload_json) as Record<string, unknown>;
      if (task.kind === "ai_chat") {
        const modeValue = String(payload.mode ?? "video_creation");
        if (!isMode(modeValue)) throw new Error("Unsupported AI chat mode");
        const userText = String(payload.text ?? "").slice(0, 8000);
        const generated = payload.generated && typeof payload.generated === "object"
          ? payload.generated as { answer?: string; pending?: PendingAnswer } : null;
        let answer = generated?.answer;
        let pending = generated?.pending;
        if (!answer || !pending) {
          const current = await getUser(env.DB, task.chat_id);
          let existing: PendingAnswer | null = null;
          try { existing = current.pending_json ? JSON.parse(current.pending_json) as PendingAnswer : null; } catch { existing = null; }
          if (existing?.mode === modeValue && existing.userText === userText) {
            answer = existing.final;
            pending = existing;
          } else {
            answer = await aiReply(env, task.chat_id, modeValue, userText);
            pending = { mode: modeValue, userText, final: answer, attempts: 1 };
          }
          const nextPayload = { ...payload, generated: { answer, pending } };
          await env.DB.batch([
            env.DB.prepare("UPDATE users SET pending_json = ?, updated_at = CURRENT_TIMESTAMP WHERE chat_id = ?")
              .bind(JSON.stringify(pending), task.chat_id),
            env.DB.prepare("UPDATE bot_tasks SET payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
              .bind(JSON.stringify(nextPayload), task.id),
          ]);
        }
        await sendApiLong(bot.api, task.chat_id, answer, feedbackKeyboard());
      } else if (task.kind === "ai_improve") {
        const original = payload.pending as PendingAnswer | undefined;
        if (!original || !isMode(original.mode)) throw new Error("Pending answer no longer available");
        const current = await getUser(env.DB, task.chat_id);
        const stored = current.pending_json ? JSON.parse(current.pending_json) as PendingAnswer : null;
        const generated = payload.generatedPending as PendingAnswer | undefined;
        let next = generated;
        if (next) {
          if (!stored || stored.userText !== next.userText || stored.final !== next.final) throw new Error("Generated improved answer is no longer pending");
        } else {
          if (!stored || stored.userText !== original.userText || stored.final !== original.final) throw new Error("A newer response replaced this pending answer");
          const improved = await aiReply(env, task.chat_id, original.mode, original.userText, original.final);
          next = { ...original, final: improved, attempts: (original.attempts ?? 1) + 1 };
          const nextPayload = { ...payload, generatedPending: next };
          await env.DB.batch([
            env.DB.prepare("UPDATE users SET pending_json = ?, updated_at = CURRENT_TIMESTAMP WHERE chat_id = ?")
              .bind(JSON.stringify(next), task.chat_id),
            env.DB.prepare("UPDATE bot_tasks SET payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
              .bind(JSON.stringify(nextPayload), task.id),
          ]);
        }
        await sendApiLong(bot.api, task.chat_id, next.final, feedbackKeyboard());
      } else if (task.kind === "project_analysis") {
        const projects = await listProjects(env.DB, task.chat_id);
        let generatedText = typeof payload.generatedText === "string" ? payload.generatedText : null;
        if (projects.length && !generatedText) {
          const answer = await askAI(env, [
            { role: "system", content: "تو مدیر پروژه اجرایی هستی. فقط بر اساس اطلاعات داده‌شده تحلیل کن، ابهام‌ها را مشخص کن و دقیقاً پنج اقدام عملی و اولویت‌بندی‌شده برای امروز بنویس." },
            { role: "user", content: "پروژه‌های فعال:\n" + projects.map((p, i) => `${i + 1}. ${p.text}`).join("\n") },
          ]);
          generatedText = answer.text;
          payload = { ...payload, generatedText };
          await env.DB.prepare("UPDATE bot_tasks SET payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
            .bind(JSON.stringify(payload), task.id).run();
        }
        if (projects.length && generatedText) await sendApiLong(bot.api, task.chat_id, `📊 تحلیل پروژه‌ها\n\n${generatedText}`);
        else if (!projects.length) await bot.api.sendMessage(task.chat_id, "پروژه فعالی برای تحلیل ثبت نشده است.");
        const scheduledDate = typeof payload.scheduledDate === "string" ? payload.scheduledDate : null;
        if (scheduledDate) await env.DB.prepare("UPDATE users SET daily_analysis_last_sent = ?, updated_at = CURRENT_TIMESTAMP WHERE chat_id = ?").bind(scheduledDate, task.chat_id).run();
      } else if (task.kind === "business_analysis") {
        const user = await getUser(env.DB, task.chat_id);
        let generated = payload.generatedResult && typeof payload.generatedResult === "object"
          ? payload.generatedResult as { text?: string; sources?: Awaited<ReturnType<typeof searchWeb>> } : null;
        if (!generated?.text) {
          const sources = await searchWeb(`${user.city} فرصت کسب‌وکار بازار صنعت فروش دیجیتال`, 6);
          const recent = await env.DB.prepare("SELECT date(created_at) AS date, city, summary FROM business_history WHERE chat_id = ? ORDER BY id DESC LIMIT 5")
            .bind(task.chat_id).all<{ date: string; city: string; summary: string }>();
          const trend = (recent.results ?? []).reverse().map((r) => `${r.date} ${r.city}: ${r.summary}`).join("\n") || "سابقه‌ای ثبت نشده است.";
          const result = await askAI(env, [
            { role: "system", content: "تو مشاور توسعه کسب‌وکار برای استودیوی دیجیتال کوچک هستی. فقط ادعاهای مستند را قطعی بنویس و برآوردها را با برچسب تخمینی مشخص کن. خط اول پاسخ باید دقیقاً با این قالب باشد: 📊 شاخص‌های امروز: رشد بازار: X/10 | شدت رقابت: Y/10 | فرصت شروع رایگان: Z/10 . هر سه مقدار عددی بین ۰ تا ۱۰ باشند. سپس فرصت منتخب، مشکل مشتری، راهکار قابل ساخت، درآمد تکرارشونده، دموی رایگان، متن معرفی و اولین قدم امروز را بنویس. تاریخ نمایه جست‌وجو را با تاریخ انتشار محتوا اشتباه نگیر." },
            { role: "user", content: `شهر: ${user.city}\nنتایج جست‌وجو:\n${sourcesAsPrompt(sources)}\nروند قبلی:\n${trend}\nصنعت تکراری پیشنهاد نده؛ یک فرصت مشخص و جدید انتخاب کن.` },
          ]);
          generated = { text: result.text, sources };
          payload = { ...payload, generatedResult: generated };
          await env.DB.batch([
            env.DB.prepare(
              `INSERT INTO business_history (chat_id, city, summary, growth, competition, free_opportunity)
               VALUES (?, ?, ?, ?, ?, ?)`,
            ).bind(task.chat_id, user.city, result.text.replace(/\s+/g, " ").slice(0, 220),
              parseBusinessMetrics(result.text)?.growth ?? null,
              parseBusinessMetrics(result.text)?.competition ?? null,
              parseBusinessMetrics(result.text)?.freeOpportunity ?? null),
            env.DB.prepare("UPDATE bot_tasks SET payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
              .bind(JSON.stringify(payload), task.id),
          ]);
          await env.DB.prepare(
            `DELETE FROM business_history WHERE chat_id = ? AND id NOT IN
             (SELECT id FROM business_history WHERE chat_id = ? ORDER BY id DESC LIMIT 30)`,
          ).bind(task.chat_id, task.chat_id).run();
        }
        const sources = generated.sources ?? [];
        const sourceList = sources.length ? `\n\nمنابع بررسی‌شده:\n${sources.map((source, i) => `${i + 1}. ${source.title}\n${source.url}`).join("\n")}` : "\n\nمنبع وب قابل استفاده در این نوبت پیدا نشد؛ این تحلیل را اطلاعات لحظه‌ای تأییدشده تلقی نکن.";
        await sendApiLong(bot.api, task.chat_id, `📈 تحلیل فرصت‌های کسب‌وکار ${user.city}\n\n${generated.text}\n\nایده‌های پشتیبان:\n${BACKUP_IDEAS.map((idea, i) => `${i + 1}. ${idea}`).join("\n")}${sourceList}`);
        const scheduledDate = typeof payload.scheduledDate === "string" ? payload.scheduledDate : null;
        if (scheduledDate) await env.DB.prepare("UPDATE users SET business_daily_last_sent = ?, updated_at = CURRENT_TIMESTAMP WHERE chat_id = ?").bind(scheduledDate, task.chat_id).run();
      } else {
        throw new Error(`Unknown task kind: ${task.kind}`);
      }
      await env.DB.prepare("UPDATE bot_tasks SET status = 'completed', updated_at = CURRENT_TIMESTAMP, error = NULL WHERE id = ?").bind(task.id).run();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const attempts = task.attempts + 1;
      const nextStatus = attempts >= 3 ? "failed" : "pending";
      await env.DB.prepare(
        `UPDATE bot_tasks SET status = ?, error = ?, available_at = datetime('now', ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      ).bind(nextStatus, message.slice(0, 1000), `+${Math.min(attempts * 2, 30)} minutes`, task.id).run();
      await writeAudit(env.DB, attempts >= 3 ? "error" : "warning", "queued_task_failed", `task:${task.id} ${task.kind}: ${message}`);
      if (attempts >= 3) {
        if (task.kind === "ai_improve") {
          const user = await getUser(env.DB, task.chat_id).catch(() => null);
          let pending: PendingAnswer | null = null;
          try { pending = user?.pending_json ? JSON.parse(user.pending_json) as PendingAnswer : null; } catch { pending = null; }
          if (pending && isMode(pending.mode)) {
            await sendApiLong(bot.api, task.chat_id, `بهبود پاسخ ناموفق بود. پاسخ قبلی همچنان قابل استفاده است:

${pending.final}`, feedbackKeyboard()).catch(() => undefined);
          } else {
            await bot.api.sendMessage(task.chat_id, "بهبود پاسخ پس از چند تلاش ناموفق متوقف شد. مدیر می‌تواند جزئیات را در پنل بررسی کند.").catch(() => undefined);
          }
        } else {
          await bot.api.sendMessage(task.chat_id, "یک پردازش پس از چند تلاش ناموفق متوقف شد. مدیر می‌تواند جزئیات را در پنل بررسی کند.").catch(() => undefined);
        }
      }
    }
  }
}


export function mapLegacyMode(value: string): ModeKey {
  return isMode(value) ? value : "video_creation";
}

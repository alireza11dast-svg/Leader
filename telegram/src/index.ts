import { webhookCallback } from "grammy";
import type { BotFullInfo } from "grammy/types";
import { handleAdminRequest } from "./admin";
import { createBot } from "./bot";
import { runScheduled } from "./scheduled";
import type { Env, ExecutionContextLike, ScheduledControllerLike } from "./types";

let cachedBotToken = "";
let cachedBotInfo: BotFullInfo | undefined;

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContextLike): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      try {
        await env.DB.prepare("SELECT 1").first();
        return json({ ok: true, service: "horus-telegram", runtime: "cloudflare-workers", time: new Date().toISOString() });
      } catch {
        return json({ ok: false, service: "horus-telegram", dependency: "database_unavailable" }, 503);
      }
    }

    if (url.pathname === "/telegram/webhook" && request.method === "POST") {
      const token = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
      if (!env.TELEGRAM_WEBHOOK_SECRET || !constantTimeEqual(token, env.TELEGRAM_WEBHOOK_SECRET)) return new Response("Unauthorized", { status: 401 });
      if (cachedBotToken !== env.BOT_TOKEN) {
        cachedBotToken = env.BOT_TOKEN;
        cachedBotInfo = undefined;
      }
      const bot = createBot(env, cachedBotInfo);
      try {
        if (!cachedBotInfo) {
          await bot.init();
          cachedBotInfo = bot.botInfo;
        }
        const handler = webhookCallback(bot, "cloudflare-mod");
        return await handler(request);
      } catch (error) {
        console.error("Telegram webhook initialization/handling failed:", error);
        const { writeAudit } = await import("./db");
        await writeAudit(env.DB, "error", "telegram_webhook_failed", error instanceof Error ? error.message : String(error));
        return new Response("Webhook processing failed", { status: 500 });
      }
    }

    if (url.pathname.startsWith("/admin/api/")) return handleAdminRequest(request, env, url.pathname);

    if ((url.pathname === "/admin" || url.pathname === "/admin/") && env.ASSETS) {
      const assetUrl = new URL("/admin.html", request.url);
      return env.ASSETS.fetch(new Request(assetUrl, request));
    }

    if (url.pathname === "/" && request.method === "GET") {
      return new Response("HORUS Telegram Worker is running. Open /admin for the management console.", {
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    return json({ error: "Not found" }, 404);
  },

  async scheduled(_controller: ScheduledControllerLike, env: Env, ctx: ExecutionContextLike): Promise<void> {
    ctx.waitUntil(runScheduled(env).catch(async (error) => {
      console.error("HORUS scheduled task failed:", error);
      const { writeAudit } = await import("./db");
      await writeAudit(env.DB, "error", "scheduled_handler_failed", error instanceof Error ? error.message : String(error));
    }));
  },
};

export default worker;

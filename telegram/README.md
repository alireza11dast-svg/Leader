# HORUS Telegram Bot | grammY Migration

این مسیر، نسخه مهاجرت ربات HORUS از Python/Flask به **grammY + TypeScript + Cloudflare Workers + D1** است. نسخه قدیمی `main-9.py` عمداً دست‌نخورده باقی مانده و تا پایان آزمون پذیرش باید نسخه فعال بماند.

## امکانات منتقل‌شده

- چهار حالت اصلی ربات: ساخت ویدیو، جذب کسب‌وکار، لینک لایو و یادآوری.
- پاسخ هوش مصنوعی با مدل‌های OpenRouter که قیمت ورودی و خروجی هر دو صفر گزارش شده باشد؛ هیچ fallback پولی وجود ندارد.
- جست‌وجوی آنلاین از GDELT و ویکی‌پدیای فارسی برای تحلیل‌ها.
- تأیید پاسخ، درخواست بهبود تا شش مرتبه و نگهداری پاسخ در انتظار تأیید.
- پروژه‌ها، تحلیل روزانه، تحلیل کسب‌وکار شهری و روند شاخص‌ها.
- فهرست اکانت‌های Flow و یادآوری بررسی شارژ پس از ۲۴ ساعت.
- یادآوری روزانه، ماهانه، سالانه و یک‌باره با ورودی تاریخ شمسی.
- پنل مدیریت، پایش سرویس‌ها، کاربران، صف پردازش، رخدادها و انتقال `memory.json`.
- صف پایدار D1، کنترل تکرار Updateهای تلگرام و تلاش مجدد پردازش‌های ناموفق.

## پیش‌نیازها

Node.js 20 یا بالاتر، حساب Cloudflare با Workers و D1، توکن BotFather و (اختیاری) کلید OpenRouter.

## راه‌اندازی

از پوشه `telegram/`:

```bash
npm install
npx wrangler d1 create horus-telegram
```

شناسه واقعی D1 را جایگزین مقدار نمونه `database_id` در `wrangler.toml` کن. سپس:

```bash
npm run db:migrate:remote
npx wrangler secret put BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put ADMIN_SESSION_SECRET
# اختیاری:
npx wrangler secret put OPENROUTER_API_KEY
npm run check
npm test
npm run dry-run
npm run deploy
```

قواعد Secretها: رمز مدیر حداقل ۱۶ نویسه، `ADMIN_SESSION_SECRET` حداقل ۳۲ نویسه، و `TELEGRAM_WEBHOOK_SECRET` یک رشته تصادفی قوی با طول حداقل ۱۶ نویسه باشد. هیچ‌کدام را داخل Git commit نکن.

## مسیرها

- `/health`: بررسی Worker و D1
- `/admin`: پنل مدیریت
- `/telegram/webhook`: ورودی تلگرام

## مهاجرت داده و جابه‌جایی

۱. از هاست Python نسخه پشتیبان `memory.json` بگیر.  
۲. Worker و D1 را راه‌اندازی و Secrets را تنظیم کن.  
۳. وارد `/admin` شو و فایل حافظه قدیمی را از بخش انتقال داده وارد کن.  
۴. تعداد کاربران، پروژه‌ها، یادآوری‌ها و تاریخچه را بررسی کن.  
۵. فرمان‌ها و پردازش‌ها را در ربات آزمایش کن.  
۶. فقط بعد از موفقیت تست‌ها، از پنل «ثبت / به‌روزرسانی Webhook» را اجرا کن. این عمل webhook قبلی تلگرام را با آدرس Worker جایگزین می‌کند.  
۷. پس از تأیید سلامت نسخه جدید، نسخه Python را خاموش کن.

**Webhook را قبل از انتقال حافظه و آزمون پذیرش ثبت نکن.** تلگرام برای هر ربات یک webhook فعال دارد.

## آزمون‌های CI

Workflow مستقل `.github/workflows/horus-telegram-ci.yml` با npm وابستگی‌های واقعی را نصب می‌کند و کنترل نوع، Build، Wrangler dry-run و تست‌ها را اجرا می‌کند. تا وقتی GitHub Actions سبز نشده، انتشار Production تأییدشده محسوب نمی‌شود.

## وضعیت مهاجرت

این کد در شاخه مستقل `horus-grammy-migration` قرار می‌گیرد. فایل `main-9.py` و Workflow فعلی مخزن حفظ می‌شوند. شناسه D1 واقعی و Secrets باید در حساب Cloudflare صاحب پروژه تنظیم شوند. بسته آماده کدنویسی به معنی انتشار یا اتصال واقعی به تلگرام نیست.

## منابع رسمی

- [grammY](https://grammy.dev/)
- [Cloudflare Workers](https://developers.cloudflare.com/workers/)
- [Cloudflare D1](https://developers.cloudflare.com/d1/)
- [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- [OpenRouter API](https://openrouter.ai/docs/api-reference/overview)

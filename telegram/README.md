# HORUS Telegram Bot | grammY Migration

این مسیر، نسخه مهاجرت ربات HORUS از Python/Flask به **grammY + TypeScript + Cloudflare Workers + D1** است. نسخه قدیمی `main-9.py` عمداً دست‌نخورده باقی مانده و تا پایان آزمون پذیرش باید نسخه فعال بماند.

## امکانات منتقل‌شده

- چهار حالت اصلی ربات: ساخت ویدیو، جذب کسب‌وکار، لینک لایو و یادآوری.
- پاسخ هوش مصنوعی با مدل‌های OpenRouter که قیمت ورودی و خروجی هر دو صفر گزارش شده باشد؛ هیچ fallback پولی وجود ندارد.
- جست‌وجوی آنلاین از GDELT و ویکی‌پدیای فارسی برای تحلیل‌ها.
- تأیید پاسخ، درخواست بهبود تا شش مرتبه و نگهداری پاسخ در انتظار تأیید.
- پروژه‌ها، تحلیل روزانه، تحلیل کسب‌وکار شهری و روند شاخص‌ها.
- فهرست اکانت‌های Flow و یادآوری بررسی شارژ پس از ۲۴ ساعت.
- یادآوری روزانه، ماهانه، سالانه و یک‌باره با ورودی تاریخ شمسی؛ نمایش تاریخ یک‌باره نیز شمسی باقی می‌ماند.
- حفاظت از داده‌های شخصی با محدودکردن فرمان‌ها و پردازش‌ها به گفتگوی خصوصی، نه گروه‌های مشترک؛ انتقال حافظه نیز شناسه‌های گروه/کانال را رد می‌کند.
- پنل مدیریت، پایش سرویس‌ها، کاربران، صف پردازش، رخدادها و انتقال `memory.json`.
- صف پایدار D1، کنترل تکرار Updateهای تلگرام و تلاش مجدد پردازش‌های ناموفق.
- پایش زمان‌بند بر پایه آخرین اجرای موفق، نه صرفاً شروع اجرای Cron؛ وضعیت پس از ۵ دقیقه بدون موفقیت هشدار می‌دهد.

## پیش‌نیازها

Node.js 20 یا بالاتر، حساب Cloudflare با Workers و D1، توکن BotFather و کلید OpenRouter (برای قابلیت‌های هوش مصنوعی).

## راه‌اندازی محلی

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
npx wrangler secret put OPENROUTER_API_KEY
npm run check
npm test
npm run dry-run
npm run deploy
```

قواعد Secretها: رمز مدیر حداقل ۱۶ نویسه، `ADMIN_SESSION_SECRET` حداقل ۳۲ نویسه، و `TELEGRAM_WEBHOOK_SECRET` یک رشته تصادفی ۱۶ تا ۲۵۶ نویسه‌ای فقط با حروف لاتین، عدد، `_` و `-` باشد؛ Telegram سایر نویسه‌ها (از جمله `+`، `/` و `=`) را نمی‌پذیرد. هیچ‌کدام را داخل Git commit نکن.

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

## انتشار دستی در Cloudflare از طریق GitHub Actions

برای نگهداری کلیدها خارج از سورس کد، انتشار از مسیر دستی GitHub Actions انجام می‌شود:

۱. در Cloudflare از بخش **D1** یک دیتابیس با نام `horus-telegram` بساز و شناسه UUID آن را بردار.  
۲. در **Workers & Pages** یک Worker خالی با نام دقیق `horus-telegram-worker` بساز. این کار اجازه می‌دهد بعداً API Token فقط به همان Worker محدود شود.  
۳. یک Cloudflare API Token با دسترسی **Workers Editor** برای همان Worker و **D1 Edit** برای دیتابیس/حساب بساز. از دسترسی گسترده‌تر از نیاز استفاده نکن.  
۴. در مخزن GitHub `Leader` به **Settings → Environments** برو و محیطی با نام دقیق `production` بساز یا باز کن. Workflow انتشار به همین Environment متصل است.  
۵. در بخش **Environment variables** مقدار `HORUS_D1_DATABASE_ID` را برابر UUID واقعی دیتابیس بگذار.  
۶. در بخش **Environment secrets** این هفت مقدار را ثبت کن: `CLOUDFLARE_API_TOKEN`، `CLOUDFLARE_ACCOUNT_ID`، `HORUS_BOT_TOKEN`، `HORUS_TELEGRAM_WEBHOOK_SECRET`، `HORUS_ADMIN_PASSWORD`، `HORUS_ADMIN_SESSION_SECRET` و `OPENROUTER_API_KEY`. (ثبت در سطح Repository نیز پشتیبانی می‌شود، اما Environment محدودتر و مناسب‌تر برای Production است.)  
۷. رمز مدیر دست‌کم ۱۶ نویسه، Secret نشست دست‌کم ۳۲ نویسه و Secret وبهوک ۱۶ تا ۲۵۶ نویسه با کاراکترهای مجاز `A-Z a-z 0-9 _ -` باشد. توکن بات و کلیدها را در چت یا Git قرار نده.  
۸. از تب **Actions**، Workflow با نام **HORUS Cloudflare Deploy** را باز و **Run workflow** را اجرا کن. این Workflow آزمون‌ها را اجرا می‌کند، Migration دیتابیس را اعمال و Worker را با Secretها منتشر می‌کند.

این Workflow فقط با اجرای دستی شروع می‌شود و Webhook تلگرام را تغییر نمی‌دهد. پس از انتشار، ابتدا وارد `/admin` شو، فایل `memory.json` را منتقل و صحت داده‌ها و فرمان‌ها را آزمایش کن؛ فقط بعد از پذیرش نسخه جدید، دکمه ثبت Webhook را در پنل بزن.

Cloudflare برای Wrangler در محیط CI به `CLOUDFLARE_API_TOKEN` و `CLOUDFLARE_ACCOUNT_ID` نیاز دارد؛ دسترسی Worker و D1 باید جداگانه در Token مجاز شده باشد. [راهنمای رسمی GitHub Actions](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) و [راهنمای Migration در D1](https://developers.cloudflare.com/d1/reference/migrations/).

## وضعیت مهاجرت

کد اصلی اکنون در شاخه اصلی مخزن قرار گرفته است. فایل `main-9.py` و Workflow فعلی مخزن حفظ شده‌اند. تا قبل از ایجاد دیتابیس واقعی، تنظیم Secrets، انتقال داده و تست پذیرش، نسخه grammY را جایگزین ربات فعال Python نکن.

## منابع رسمی

- [grammY](https://grammy.dev/)
- [Cloudflare Workers](https://developers.cloudflare.com/workers/)
- [Cloudflare D1](https://developers.cloudflare.com/d1/)
- [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- [OpenRouter API](https://openrouter.ai/docs/api-reference/overview)

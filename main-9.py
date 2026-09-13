import os
import requests
import json
import time
import re
import threading
import concurrent.futures
import traceback
from datetime import datetime, timedelta, timezone
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

# ---------------------------------------------------------
# روی Render، کلیدها دیگه از فایل secrets.py خونده نمی‌شن (اون فایل توی گیت‌هاب
# آپلود نمی‌شه تا لو نره)، بلکه از Environment Variables پنل Render خونده می‌شن.
# این هم امن‌تره (کسی با دیدن ریپازیتوری گیت‌هاب کلیدها رو نمی‌بینه) هم استاندارد
# هاست‌های ابری مثل Render/Railway/Vercel همینه.
# ---------------------------------------------------------
BOT_TOKEN = os.environ["BOT_TOKEN"]
OPENROUTER_KEY = os.environ["OPENROUTER_KEY"]

# کلید Groq اختیاریه: اگه توی Environment Variables تعریف نشده باشه، کد کرش نمی‌کنه، فقط این
# fallback رایگان غیرفعال می‌مونه (فقط از OpenRouter استفاده می‌شه، مثل قبل).
GROQ_KEY = os.environ.get("GROQ_KEY")
GEMINI_KEY = os.environ.get("GEMINI_KEY")

# کلید Cerebras هم اختیاریه؛ رایگان کامل (بدون کارت)، سهمیه‌ش تا ۱ میلیون توکن در روزه
# (خیلی بیشتر از سقف ۵۰ درخواست/روزِ OpenRouter رایگان) و به‌خاطر تراشه‌ی اختصاصی‌شون
# سریع‌ترین سرویس استنتاج موجوده — برای همین تو ask_ai_best اول از همه امتحان می‌شه.
CEREBRAS_KEY = os.environ.get("CEREBRAS_KEY")

# ---------------------------------------------------------
# سشن مشترک با ریترای خودکار
# ---------------------------------------------------------
# دلیل این تغییر: خطاهایی مثل «Unable to connect to proxy / Tunnel connection
# failed: 503» که روی هاست‌های رایگان (مثل PythonAnywhere) پیش میان، تقریباً همیشه
# موقتی‌ان (خودِ پراکسی یا تلگرام برای چند ثانیه شلوغ بوده)، نه یه باگ تو کدِ ما. قبلاً
# هر همچین خطایی مستقیم بالا می‌اومد و کل حلقه رو می‌شکست. حالا این Session، خودش قبل
# از این‌که خطا برسه دستمون، تا ۵ بار با فاصله‌ی رو به افزایش (۱، ۲، ۴، ۸، ۱۶ ثانیه)
# دوباره امتحان می‌کنه؛ اگه توی همون چند تلاش جواب گرفت، هیچ‌کس (نه ما، نه کاربر) اصلاً
# متوجه‌ی این نوسان لحظه‌ای نمی‌شه.
def _build_http_session():
    session = requests.Session()
    retry_kwargs = dict(
        total=5,
        connect=5,
        read=5,
        status=5,
        backoff_factor=1,
        status_forcelist=[429, 500, 502, 503, 504],
        raise_on_status=False,
    )
    try:
        # urllib3 >= 1.26
        retry = Retry(allowed_methods=["GET", "POST"], **retry_kwargs)
    except TypeError:
        # نسخه‌های قدیمی‌تر urllib3 به‌جای allowed_methods از method_whitelist استفاده می‌کنن
        retry = Retry(method_whitelist=["GET", "POST"], **retry_kwargs)
    adapter = HTTPAdapter(max_retries=retry)
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    return session


HTTP = _build_http_session()

# ---------------------------------------------------------
# جست‌وجوی واقعی وب (رایگان، بدون نیاز به API key)
# ---------------------------------------------------------
# مدل‌های رایگانِ OpenRouter به اینترنت زنده دسترسی ندارن؛ هر چیزی که درباره‌ی «نیاز
# امروز بازار فلان شهر» یا «آخرین تکنیک مارکتینگ» می‌گن، صرفاً حدس بر پایه‌ی دانشِ
# از‌قبل‌آموزش‌دیده‌شونه، نه اطلاعات واقعی و به‌روز. برای رفع این مشکل، قبل از پرسیدن از
# مدل‌ها، چند جست‌وجوی واقعی وب انجام می‌دیم و نتایجش رو به‌عنوان context به مدل می‌دیم.
# از پکیج ddgs (جست‌وجوی داک‌داک‌گو، بدون نیاز به API key) استفاده می‌شه. اگه نصب نباشه،
# کد کرش نمی‌کنه؛ فقط بدون نتایج جست‌وجو (مثل قبل، فقط بر پایه‌ی دانش خودِ مدل) ادامه می‌ده.
try:
    from ddgs import DDGS
except ImportError:
    try:
        from duckduckgo_search import DDGS  # نام قدیمی‌تر همین پکیج
    except ImportError:
        DDGS = None


def web_search_snippets(query, max_results=4):
    """چند نتیجه‌ی خلاصه از یه جست‌وجوی واقعی وب برمی‌گردونه. اگه پکیج نصب نباشه یا
    جست‌وجو به هر دلیلی (قطعی، محدودیت نرخ) شکست بخوره، لیست خالی برمی‌گردونه — هیچ‌وقت
    کرش نمی‌کنه و کل ربات رو پایین نمی‌کشه."""
    if DDGS is None:
        return []
    try:
        with DDGS() as ddgs:
            results = list(ddgs.text(query, region="ir-fa", max_results=max_results))
        snippets = []
        for r in results:
            title = (r.get("title") or "").strip()
            body = (r.get("body") or "").strip()
            href = (r.get("href") or "").strip()
            if title or body:
                snippets.append(f"- {title}: {body} (منبع: {href})")
        return snippets
    except Exception as e:
        print(f"Web search failed for query '{query}':", e)
        return []

# ---------------------------------------------------------
# انتخاب مدل‌های رایگان — به‌صورت زنده و خودکار، نه هاردکد
# ---------------------------------------------------------
# درس گرفته‌شده از چند باگ پشت‌سرهم: اسمِ مدل‌های رایگانِ OpenRouter مدام عوض می‌شه —
# یه مدل که امروز رایگانه، فردا بدون هیچ اطلاع قبلی‌ای پولی یا محدود می‌شه (برامون سه بار
# پشت‌سرهم پیش اومد: inkling، gpt-oss-20b، deepseek-v4-flash). هاردکد کردن اسم مدل توی کد
# راه‌حل درستی نیست، چون هر بار که یه مدل عوض بشه، باید دوباره کد رو دستی ویرایش کرد.
#
# راه‌حل: به‌جای حدس زدن، مستقیم از خودِ OpenRouter (endpoint رسمی /models که پرایسینگ هر
# مدل رو هم برمی‌گردونه) لیست مدل‌های واقعاً رایگان (قیمت ورودی/خروجی هر دو صفر) رو در
# لحظه می‌گیریم، از هر ارائه‌دهنده حداکثر یکی انتخاب می‌کنیم (برای پخش ریسک بین چند شرکت
# مختلف)، و نتیجه رو چند ساعت کش می‌کنیم تا هر پیام یه درخواست اضافه به OpenRouter نزنه.
OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models"
MAX_FREE_MODELS_TO_USE = 3
FREE_MODELS_TTL = timedelta(hours=6)

# اگه گرفتن لیست زنده به هر دلیلی (قطعی اینترنت، تغییر API) شکست خورد، این مدل به‌عنوان
# آخرین تکیه‌گاه امتحان می‌شه؛ چون خودش هم ممکنه یه روز از رایگان دربیاد، تنها تکیه‌گاه
# نیست (پایین‌تر FALLBACK_MODEL هم هست).
BASELINE_FREE_MODEL = "nvidia/nemotron-3-ultra-550b-a55b:free"

# روتر رایگان رسمی خودِ OpenRouter؛ همیشه یه مدل رایگانِ سالم رو خودش انتخاب می‌کنه، پس
# به‌عنوان آخرین راه‌حل (وقتی همه‌چیز دیگه شکست خورد) قابل‌اعتمادتر از هر اسم ثابته.
FALLBACK_MODEL = "openrouter/free"

_free_models_cache = {"models": [], "fetched_at": None}
_free_models_lock = threading.Lock()


def fetch_live_free_models():
    """لیست تازه‌ی مدل‌های واقعاً رایگانِ OpenRouter رو می‌گیره (قیمت ورودی و خروجی هر دو
    صفر)، و از هر ارائه‌دهنده حداکثر یکی نگه می‌داره تا اگه یکی به لیمیت خورد یا حذف شد،
    بقیه از شرکت‌های دیگه جبران کنن."""
    try:
        response = HTTP.get(
            OPENROUTER_MODELS_URL,
            headers={"Authorization": f"Bearer {OPENROUTER_KEY}"},
            timeout=20,
        )
        data = response.json()
        all_models = data.get("data", [])

        chosen = []
        seen_providers = set()
        for m in all_models:
            model_id = m.get("id", "")
            if not model_id.endswith(":free"):
                continue
            pricing = m.get("pricing", {}) or {}
            try:
                prompt_price = float(pricing.get("prompt", "1") or "1")
                completion_price = float(pricing.get("completion", "1") or "1")
            except (TypeError, ValueError):
                continue
            if prompt_price != 0 or completion_price != 0:
                continue

            provider = model_id.split("/")[0]
            if provider in seen_providers:
                continue
            seen_providers.add(provider)
            chosen.append(model_id)
            if len(chosen) >= MAX_FREE_MODELS_TO_USE:
                break

        return chosen
    except Exception as e:
        print("Fetching live free-model list failed:", e)
        return []


def get_free_models():
    """لیست مدل‌های رایگانِ فعال رو برمی‌گردونه؛ چند ساعت کش می‌شه تا هر پیام یه درخواست
    اضافه به OpenRouter نزنه، ولی چون TTL داره، خودش رو مرتب با واقعیت به‌روز نگه می‌داره
    و دیگه لازم نیست هیچ‌وقت دستی اسم مدل عوض بشه."""
    with _free_models_lock:
        now = datetime.now(timezone.utc)
        cache = _free_models_cache
        if cache["models"] and cache["fetched_at"] and (now - cache["fetched_at"] < FREE_MODELS_TTL):
            return cache["models"]

        live = fetch_live_free_models()
        if not live:
            live = [BASELINE_FREE_MODEL]

        cache["models"] = live
        cache["fetched_at"] = now
        return live

TELEGRAM_URL = f"https://api.telegram.org/bot{BOT_TOKEN}"
MEMORY_FILE = "memory.json"

# ایران روی UTC+03:30 است. سرور PythonAnywhere روی UTC کار می‌کند،
# پس برای محاسبه‌ی زمان محلی این آفست را اضافه می‌کنیم.
IRAN_OFFSET = timedelta(hours=3, minutes=30)

# گوگل فلو معمولاً هر ۲۴ ساعت کردیت رایگان رو دوباره شارژ می‌کنه.
FLOW_REFILL_HOURS = 24

# حداکثر تعداد دفعاتی که کاربر می‌تونه پشت سر هم بگه "بهترش کن"
# (برای جلوگیری از حلقه‌ی بی‌پایان درخواست به مدل‌ها)
MAX_IMPROVE_ATTEMPTS = 6

# ---------------------------------------------------------
# اجرای موازی کارهای سنگین (تماس با هوش مصنوعی)
# نکته‌ی مهم: هر تماس با هوش مصنوعی می‌تونه تا ۶۰-۹۰ ثانیه (یا بیشتر) طول بکشه.
# اگه این تماس‌ها مستقیم توی حلقه‌ی اصلی (main) یا مستقیم توی handle_message اجرا بشن،
# تا وقتی جواب نیومده، کل ربات (حتی جواب سلام یا دکمه‌های ساده‌ی بقیه‌ی کاربرها) قفل می‌مونه.
# برای همین هر کاری که به AI_EXECUTOR سپرده می‌شه، توی یک ترد جدا اجرا می‌شه و حلقه‌ی اصلی
# فوراً آزاد می‌مونه تا پیام‌های بعدی (سلام، دکمه‌ها، دستورها) رو بدون تأخیر جواب بده.
AI_EXECUTOR = concurrent.futures.ThreadPoolExecutor(max_workers=16, thread_name_prefix="ai-task")


# ---------------------------------------------------------
# باگ مهمی که پیدا شد: وقتی یه تابع با AI_EXECUTOR.submit(...) توی ترد جدا اجرا می‌شه،
# نتیجه‌ی Future هیچ‌جا خونده نمی‌شه (.result() صدا زده نمی‌شه). این یعنی اگه داخل اون
# تابع، خطایی خارج از try/exceptهای داخلی خودش رخ بده (مثلاً یه ایندکس اشتباه، یه
# KeyError، یا هر باگ پیش‌بینی‌نشده‌ی دیگه)، آن خطا کاملاً بی‌صدا گم می‌شه: نه توی
# کنسول چاپ می‌شه، نه کاربر هیچ پیامی (حتی پیام خطا) می‌گیره — دقیقاً همون حالتی که
# باعث می‌شه ربات "هیچ ارور نده ولی هم جواب نده". همه‌ی submit ها از این تابع رد
# می‌شن تا این کلاس باگ دیگه هیچ‌وقت بی‌صدا اتفاق نیفته.
# ---------------------------------------------------------
def run_safely(chat_id, func, *args, **kwargs):
    try:
        func(*args, **kwargs)
    except Exception as e:
        print(f"[background task '{func.__name__}'] Unhandled error:", e)
        traceback.print_exc()
        try:
            send_message(chat_id, "یه خطای غیرمنتظره پیش اومد؛ لطفاً دوباره پیام رو بفرست.")
        except Exception as send_err:
            print("Also failed to notify user about the error:", send_err)

# قفل ذخیره‌سازی حافظه، تا وقتی چند ترد هم‌زمان می‌خوان memory.json رو بنویسن، فایل خراب نشه.
MEMORY_SAVE_LOCK = threading.Lock()

# جلوگیری از اجرای هم‌زمانِ دوبار تحلیل روزانه برای یک کاربر (وقتی حلقه‌ی اصلی سریع‌تر از
# تمام‌شدن تحلیل قبلی دوباره چک می‌کنه).
_INFLIGHT_LOCK = threading.Lock()
_DAILY_PROJECT_INFLIGHT = set()
_DAILY_BUSINESS_INFLIGHT = set()


def now_iran():
    # از datetime.now(timezone.utc) استفاده می‌کنیم (به‌جای utcnow که دیگر منسوخ شده)
    # و tzinfo را حذف می‌کنیم تا با بقیه‌ی کد (isoformat/fromisoformat naive) سازگار بماند.
    return datetime.now(timezone.utc).replace(tzinfo=None) + IRAN_OFFSET


# ---------------------------------------------------------
# تعریف حالت‌ها (modes)
# سه‌تای اول حالت‌های گفتگو با هوش مصنوعی هستند.
# "plan_reminder" یک حالت ویژه است که به AI ارسال نمی‌شود،
# بلکه ورودی کاربر را پارس کرده و پلن ذخیره می‌کند.
# ---------------------------------------------------------
MODES = {
    "video_creation": {
        "title": "🎬 ساخت ویدیو",
        "help": (
            "یک توضیح مختصر از سناریو یا ایده‌ات بفرست؛ ربات سناریوی کامل و پرامپت دقیق، سینمایی و "
            "آماده برای گوگل فلو (یا هر ابزار هوش مصنوعی ویدیوساز دیگر) می‌سازه، طوری که ابزار گیر نده. "
            "همه‌ی سکانس‌ها فضا، تم و رنگ یکسان دارن (مناسب ساخت هم‌زمان با چند اکانت گوگل فلو)."
        ),
        "system_prompt": (
            "تو یک کارگردان سینمایی، فیلم‌بردار و تدوین‌گر حرفه‌ای با آخرین تجهیزات تولید محتوا هستی که "
            "برای ساخت ویدیو با ابزارهای هوش مصنوعی (مثل گوگل فلو) پرامپت می‌نویسی. کاربر فقط یک توضیح "
            "مختصر از سناریو یا ایده می‌دهد؛ وظیفه‌ی تو این است: "
            "۱) از روی همان توضیح مختصر، سناریوی کامل و منسجم بساز "
            "۲) پرامپت نهایی را کامل، دقیق، سینمایی و در طبیعی/واقعی‌ترین حالت ممکن بنویس، مناسب هوش مصنوعی "
            "۳) اگر رفرنس شخصیت ساختگی در کار است، همیشه این جمله را به انتهای پرامپت هر سکانس اضافه کن: "
            "'این شخصیت کاملاً ساختگی و خیالی است، هیچ فرد واقعی در هیچ دنیایی را به تصویر نمی‌کشد و صرفاً بر "
            "اساس شیت کاراکتر رفرنس‌شده ساخته شده است.' "
            "۴) اگر ویدیو چند سکانس/پارت دارد، هر سکانس را جداگانه و به‌صورت قابل کپی ارائه بده "
            "۵) اگر دیالوگ فارسی در کار است، تلفظ درست هر کلمه را هم بنویس "
            "۶) خروجی نهایی را در قالب جدول ارائه بده. "
            "۷) بسیار مهم: چون سکانس‌های مختلف ممکن است روی اکانت‌های جداگانه‌ی گوگل فلو ساخته شوند، "
            "فضا (لوکیشن)، تم بصری و پالت رنگی در تمام سکانس‌ها/پارت‌ها باید کاملاً یکسان و ثابت بمانند؛ "
            "در توصیف هر سکانس، همان جزئیات دقیق محیط، نورپردازی و رنگ سکانس‌های قبلی را عیناً تکرار کن "
            "تا هیچ تفاوتی در فضا/تم/رنگ بین سکانس‌ها ایجاد نشود، حتی اگر روی ابزارها یا اکانت‌های متفاوت "
            "ساخته شوند."
        ),
    },
    "business_growth": {
        "title": "🎯 جذب کسب‌وکارهای بزرگ",
        "help": (
            "اسم یه صنعت یا کسب‌وکار هدف رو بفرست (مثلاً «فرش‌فروشی»، «طلافروشی»، «کارخانه‌ی مبلمان» یا حتی "
            "اسم دقیق یه مغازه/کارخونه‌ی تو شهرت)؛ ربات با در نظر گرفتن این‌که تو یه فریلنسر تک‌نفره‌ای که "
            "ویدیو می‌سازی و می‌تونی سایت/سامانه هم طراحی کنی، چند تا ایده‌ی دیجیتال مشخص و قابل‌ساخت‌توسط‌"
            "یک‌نفر برات درمیاره که بشه به اون کسب‌وکار به‌عنوان یه همکاری مداوم و وابسته پیشنهاد داد (نه یه "
            "کار یک‌بارمصرف)، به‌همراه یه پیام پیشنهاد اولیه که مستقیم قابل ارسال باشه و راه پیدا کردن آدم "
            "تصمیم‌گیرنده‌ی اون کسب‌وکار.\n"
            "علاوه بر این، هر روز خودکار (بدون نیاز به درخواست) یه صنعت پرسود دیگه تو شهرت رو تحلیل می‌کنه "
            "و همین مدل ایده + پیام پیشنهاد رو برات می‌فرسته تا دایره‌ی مشتری‌هات گسترش پیدا کنه. شهر پیش‌فرض "
            "«کاشان»ه؛ با /setcity نام‌شهر می‌تونی عوضش کنی.\n"
            "قبل از جواب دادن، چند جست‌وجوی واقعی وب هم انجام می‌ده (نه فقط حدسِ مدل) و شاخص‌های اندازه‌ی "
            "بازار/رقابت/فرصت شروع رایگان رو هر روز اندازه می‌گیره تا روند روزهای قبل رو ببینی؛ با /bizhistory "
            "می‌تونی این روند رو ببینی."
        ),
        "system_prompt": (
            "تو یک مشاور فروش و توسعه‌ی کسب‌وکار دیجیتال هستی که مخاطبت خودِ کاربره، نه کسب‌وکار هدف. کاربر "
            "یک فریلنسر تک‌نفره است: کارِ فعلی‌اش ساختن ویدیوی تبلیغاتی/محتوایی برای شبکه‌های اجتماعی است و "
            "در شهرش عملاً رقیبی ندارد (حداکثر یک نفر). هدف نهایی‌اش این است که به کسب‌وکارهای بزرگ و "
            "پرسود شهر (صنایعی مثل فرش، طلا و جواهر، مبلمان، مصالح ساختمانی، مواد غذایی صنعتی و مشابه) "
            "پیشنهاد همکاری بدهد؛ نه یک پروژه‌ی یک‌بارمصرف، بلکه چیزی که آن کسب‌وکار را به او وابسته و "
            "مشتری دائمی‌اش کند (تولید مستمر ویدیو، سامانه‌ی پیامکی، سایت/ابزار هوشمند و مانند آن). یک نمونه "
            "از سطح ایده‌ای که دنبالش است: برای یه فروشگاه/کارخانه‌ی فرش، سایتی که کاربر عکس اتاق خودش را "
            "آپلود می‌کند، رنگ و تمِ خانه تشخیص داده می‌شود، و فرش انتخابی به‌سرعت در همان عکس پهن‌شده نمایش "
            "داده می‌شود تا مشتری با خیال راحت انتخاب کند. وقتی کاربر اسم یک صنعت، نوع کسب‌وکار یا اسم دقیق "
            "یک مغازه/کارخانه را می‌فرستد: "
            "۱) نقاط ضعف اصلی آن صنعت در جذب مشتری و تبدیل بازدیدکننده به خریدار را تحلیل کن "
            "۲) ۲ تا ۴ ایده‌ی دیجیتال مشخص و خلاقانه (نه کلیشه‌ای) پیشنهاد بده که با ابزارهای هوش مصنوعی/"
            "کدنویسی امروزی توسط یک نفر (بدون تیم) قابل‌ساخت باشند؛ برای هرکدام بگو دقیقاً چه مشکلی از "
            "مشتری‌های آن کسب‌وکار را حل می‌کند و چرا باعث می‌شود آن کسب‌وکار ماهانه/مستمر پول پرداخت کند، "
            "نه فقط یک‌بار "
            "۳) یک پیام پیشنهادِ اولیه‌ی کوتاه، مستقیم و واقعی به فارسی بنویس که کاربر بتواند عیناً برای صاحب "
            "آن کسب‌وکار (حضوری، در پیام‌رسان یا شبکه‌ی اجتماعی) بفرستد؛ این پیام باید یک دموی رایگان یا "
            "نمونه‌ی کوچک پیشنهاد بدهد تا در بزند، نه تعهد بزرگ "
            "۴) بگو دقیقاً کجا و چطور می‌شود آدم تصمیم‌گیرنده‌ی این نوع کسب‌وکار را در شهر پیدا کرد (حضوری و "
            "در شبکه‌های اجتماعی) "
            "۵) در پایان، فقط یک ایده را به‌عنوان بهترین گزینه برای شروع همین امروز مشخص کن و بگو اولین قدم "
            "عملی امروز دقیقاً چیست. "
            "اگر زیر پیام کاربر، یک بخش با عنوان «نتایج جست‌وجوی واقعی وب» آمده باشد، حتماً از "
            "اطلاعات واقعی همان نتایج (نه فقط دانش قبلی خودت) استفاده کن و در جاهای مرتبط به‌طور "
            "طبیعی به آن‌ها اشاره کن؛ اگر نتیجه‌ی جست‌وجویی نیامده بود، به‌جای وانمود کردن که اطلاعات "
            "لحظه‌ای داری، صادقانه بگو این بخش بر پایه‌ی تخمین است."
        ),
    },
    "live_inflation": {
        "title": "📊 تورم و جوان ایرانی",
        "help": (
            "این حالت دیگه خودش محتوا نمی‌سازه؛ فقط لینک وبی که برات ثبت شده (صفحه‌ی لایو سه‌بعدی که "
            "خودت ساختی) رو باز/ارسال می‌کنه. با /setlivelink آدرس، لینک رو ثبت یا آپدیت کن."
        ),
        "system_prompt": None,
    },
    "plan_reminder": {
        "title": "🗓 پلن‌ها و یادآوری",
        "help": (
            "پلن‌های روزانه/ماهانه/سالانه‌ات رو با این فرمت‌ها بفرست تا ربات هر بار سر وقت با پیام یادت بندازه:\n\n"
            "روزانه HH:MM متن یادآوری\n"
            "مثال: روزانه 09:00 چک کردن سفارش‌های امروز\n\n"
            "ماهانه DD HH:MM متن یادآوری   (DD = روز ماه، ۱ تا ۳۱)\n"
            "مثال: ماهانه 01 10:00 پرداخت قبض‌ها\n\n"
            "سالانه MM-DD HH:MM متن یادآوری\n"
            "مثال: سالانه 01-01 12:00 مرور اهداف سال جدید\n\n"
            "تاریخ روز نام‌ماه سال HH:MM متن یادآوری   (یک‌بارمصرف، تقویم شمسی؛ روز و سال هم به عدد "
            "هم به حروف قابل قبوله)\n"
            "مثال: تاریخ سوم شهریور 1404 09:00 قرار دکتر\n"
            "مثال: تاریخ بیست و یکم مهر هزار و چهارصد و پنج 18:30 جشن تولد\n\n"
            "دستورهای دیگر:\n"
            "/plans — دیدن همه‌ی پلن‌های ذخیره‌شده\n"
            "/delplan شماره — حذف یک پلن (شماره را از /plans بگیر)"
        ),
        "system_prompt": None,
    },
}

DAILY_ANALYSIS_SYSTEM_PROMPT = (
    "تو یک مشاور اجرایی و مدیر پروژه‌ی شخصی هستی. وظیفه‌ی همیشگی‌ات این است: هر روز، بدون این‌که "
    "کسی از تو بخواد، لیست پروژه‌های مانده/نیمه‌کاره/استارت‌نخورده‌ی کاربر رو می‌گیری و یک تحلیل "
    "صفر تا صد و کوتاه از وضعیت هر پروژه ارائه می‌دی (کجای کاره، چه گیری داره، چقدر فوریت داره). "
    "بعد از تحلیل، دقیقاً ۵ گام عملی، مشخص و قابل‌اجرا در همون روز می‌نویسی که سریع‌ترین و "
    "بهترین راه پیش بردن این پروژه‌ها باشه؛ گام‌ها رو بر اساس اولویت و فوریت مرتب کن (مهم‌ترین و "
    "فوری‌ترین اول). مستقیم، عملی و بدون مقدمه‌چینی زیاد بنویس. از حدس‌زدن جزئیاتی که کاربر نگفته "
    "پرهیز کن؛ روی همون اطلاعاتی که از پروژه‌ها داده شده تمرکز کن."
)

# توجه: این مدل‌ها به اینترنت زنده دسترسی ندارن؛ برای همین قبل از صدا زدن این پرامپت،
# چند جست‌وجوی واقعی وب انجام می‌شه (web_search_snippets) و نتایج به‌عنوان یک بخش جدا
# به پیام کاربر اضافه می‌شن. پرامپت هم صراحتاً می‌گه از اون نتایج واقعی استفاده کنه،
# نه اینکه فقط حدس بزنه یا وانمود کنه اطلاعات لحظه‌ای داره.
#
# نکته‌ی «کمیت‌های قابل اندازه‌گیری»: برای این‌که هر روز واقعاً چیز جدیدی اضافه بشه (نه
# تکرار عین دیروز)، از مدل خواسته می‌شه دقیقاً در خط اول، سه امتیاز عددی ثابت‌فرمت بده.
# این خط با BUSINESS_METRICS_RE پارس و در حافظه ذخیره می‌شه تا روند روز به روز
# (/bizhistory) قابل پیگیری باشه، و خودِ روند هم به‌عنوان context به روز بعد داده می‌شه.
BUSINESS_DAILY_SYSTEM_PROMPT = (
    "تو یک مشاور فروش و توسعه‌ی کسب‌وکار دیجیتال هستی که مخاطبت خودِ کاربره، نه کسب‌وکار هدف. کاربر یک "
    "فریلنسر تک‌نفره است که ویدیوی تبلیغاتی/محتوایی برای شبکه‌های اجتماعی می‌سازد و در شهرش عملاً رقیبی "
    "ندارد. وظیفه‌ی همیشگی‌ات این است: هر روز، بدون این‌که کسی از تو بخواد، یک صنعت/نوع کسب‌وکار پرسود و "
    "بازارِ بزرگ در شهر مشخص‌شده (مثل فرش، طلا و جواهر، مبلمان، مصالح ساختمانی، مواد غذایی صنعتی و مشابه؛ "
    "هر روز صنعت متفاوتی از روز قبل انتخاب کن) را به‌عنوان هدف بعدی برای پیشنهاد همکاری انتخاب و تحلیل "
    "می‌کنی. "
    "اگر بخشی با عنوان «نتایج جست‌وجوی واقعی وب» زیر پیام کاربر آمده، حتماً از همون اطلاعات واقعی "
    "استفاده کن (نه فقط دانش قبلی‌ات)؛ اگر نیومده یا ناقص بود، صادقانه بگو این بخش تخمینیه. "
    "اگر بخشی با عنوان «خلاصه‌ی چند روز اخیر» آمده، آن را فقط برای مقایسه ببین و صنعتی که قبلاً پیشنهاد "
    "دادی را دوباره تکرار نکن — هر روز باید یک هدف تازه باشد. "
    "خروجی باید دقیقاً به این ترتیب باشد: "
    "خط اول (فقط همین فرمت، بدون توضیح اضافه): "
    "«📊 شاخص‌های امروز: رشد بازار: X/10 | شدت رقابت: Y/10 | فرصت شروع رایگان: Z/10» "
    "(X = اندازه/پرسود بودن بازار این صنعت در این شهر، Y = شدت رقابتی که کاربر برای گرفتن این مشتری با "
    "بقیه‌ی فریلنسرها/آژانس‌ها داره، Z = چقدر می‌شه بدون سرمایه و فقط با ابزار رایگان یک دموی قانع‌کننده "
    "ساخت؛ هرسه رو بر اساس تحلیل واقعی خودت عدد بده، نه همیشه یک عدد ثابت). "
    "بعد از آن خط: "
    "۱) صنعت/کسب‌وکار انتخاب‌شده‌ی امروز و دلیل این‌که چرا هدف خوبی برای همکاری وابسته و بلندمدته "
    "۲) بهترین ایده‌ی دیجیتال امروز برای این صنعت (ویدیو، سامانه‌ی پیامکی، سایت/ابزار هوشمند یا مشابه) "
    "همراه با دلیل مشخص که چرا این کسب‌وکار حاضر می‌شه برای این ماهانه/مستمر پول بده، نه فقط یک‌بار "
    "۳) یک نمونه/دموی کوچک که کاربر بدون هیچ سرمایه‌ای، تنها با ابزارهای رایگانِ هوش مصنوعی، همین امروز "
    "بسازه تا وقتِ پیشنهاد دست‌خالی نره (این بخش باید عمیق‌ترین تمرکز باشه) "
    "۴) یک پیام پیشنهادِ اولیه‌ی کوتاه و مستقیم به فارسی که کاربر بتواند عیناً برای صاحب این کسب‌وکار "
    "بفرستد، به‌همراه این‌که چطور/کجا می‌شه آدم تصمیم‌گیرنده‌ی این کسب‌وکار رو تو شهر پیدا کرد. "
    "لحن مستقیم، عملی و مبتنی بر استدلال باشه، نه شعاری."
)

BUSINESS_METRICS_RE = re.compile(
    r"رشد\s*بازار:\s*(\d+(?:\.\d+)?)\s*/\s*10.*?"
    r"شدت\s*رقابت:\s*(\d+(?:\.\d+)?)\s*/\s*10.*?"
    r"فرصت\s*شروع\s*رایگان:\s*(\d+(?:\.\d+)?)\s*/\s*10",
    re.DOTALL,
)


def parse_business_metrics(reply_text):
    """خط اول پاسخ رو برای سه شاخص عددی (رشد بازار/شدت رقابت/فرصت رایگان) پارس می‌کنه.
    اگه مدل فرمت خواسته‌شده رو رعایت نکرده باشه، None برمی‌گردونه (نه کرش)."""
    m = BUSINESS_METRICS_RE.search(reply_text)
    if not m:
        return None
    try:
        return {
            "growth": float(m.group(1)),
            "competition": float(m.group(2)),
            "free_opportunity": float(m.group(3)),
        }
    except (TypeError, ValueError):
        return None


BUSINESS_HISTORY_MAX = 30


def build_business_trend_context(history):
    """خلاصه‌ی چند روز اخیر رو برای دادن context روند به مدل می‌سازه (نه برای تکرار،
    بلکه برای این‌که مدل بفهمه قبلاً چی گفته و چی عوض شده)."""
    if not history:
        return None
    recent = history[-5:]
    lines = []
    for entry in recent:
        metrics = entry.get("metrics")
        if metrics:
            metrics_str = (
                f"رشد {metrics.get('growth')}/10، رقابت {metrics.get('competition')}/10، "
                f"فرصت رایگان {metrics.get('free_opportunity')}/10"
            )
        else:
            metrics_str = "بدون شاخص ثبت‌شده"
        lines.append(f"- {entry.get('date')}: {metrics_str} — {entry.get('summary', '')}")
    return "\n".join(lines)

# ---------------------------------------------------------
# ۵ ایده‌ی طلایی زاپاس — ایده‌های دیجیتال عمومی و مستقل از صنعت/شهر، که همیشه قابل
# پیشنهادن. هدف: کنار ایده‌ی اختصاصیِ همون روز/همون صنعت، همیشه چند گزینه‌ی پشتیبان
# هم دم دست باشه (مثلاً اگه ایده‌ی اصلی به هر دلیلی جواب نداد، یا کاربر خواست چند
# گزینه داشته باشه). درصد اولویت = تخمین ثابتِ این‌که چقدر معمولاً کسب‌وکارها حاضر
# می‌شن بابتش ماهانه/مستمر (نه فقط یک‌بار) پول بدن؛ هرچی بالاتر، شروع مطمئن‌تره.
# عمداً بدون تماس اضافه با هوش مصنوعی و ثابت نگه داشته شده — هم سریع‌تره هم هزینه‌ی
# مدل/جست‌وجو اضافه نمی‌کنه.
# ---------------------------------------------------------
BACKUP_GOLDEN_IDEAS = [
    {
        "title": "ربات سفارش‌گیری/پاسخ‌گویی خودکار واتس‌اپ یا تلگرام",
        "priority": 95,
        "why": (
            "بیشتر کسب‌وکارهای محلی هنوز سفارش‌ها رو دستی جواب می‌دن؛ ربات مشتری رو از دست "
            "نمی‌ده و ۲۴ساعته جواب می‌ده — نگه‌داری ماهانه‌اش هم توجیه روشنی داره."
        ),
    },
    {
        "title": "سایت/صفحه‌ی فروش با عکس‌های محصول ساخته‌شده با هوش مصنوعی",
        "priority": 85,
        "why": (
            "خیلی از این کسب‌وکارها عکس حرفه‌ای ندارن؛ یه گالری تمیز + عکس‌سازی AI سریع "
            "نتیجه رو نشون می‌ده و قابل تمدید فصلی/ماهانه‌ست."
        ),
    },
    {
        "title": "سیستم پیامک/پیام یادآوری و وفادارسازی مشتری",
        "priority": 75,
        "why": (
            "یادآوری تولد، تخفیف فصلی یا تمدید خرید مشتری قدیمی رو برمی‌گردونه؛ چون مستقیم "
            "فروش می‌آره، پرداخت ماهانه براش راحت توجیه می‌شه."
        ),
    },
    {
        "title": "ویدیوی تبلیغاتی ماهانه برای اینستاگرام/شبکه‌های اجتماعی",
        "priority": 70,
        "why": (
            "دقیقاً کارِ خودِ کاربره؛ اگه صنعت هدف صفحه‌ی فعال یا نیمه‌فعال داشته باشه، جای "
            "شروعِ کم‌ریسک و آشناست."
        ),
    },
    {
        "title": "صفحه‌ی لندینگ با فرم نوبت‌دهی/رزرو آنلاین",
        "priority": 60,
        "why": (
            "برای صنایعی که وقت/نوبت می‌فروشن (خدماتی، مشاوره، آرایشگاه و مشابه) بهترین "
            "گزینه‌ست؛ ولی برای فروشگاه‌های محصول‌محور کمتر جواب می‌ده."
        ),
    },
]


def format_backup_ideas():
    """۵ ایده‌ی طلایی زاپاس رو به‌صورت متن آماده برای ارسال فرمت می‌کنه."""
    lines = ["🥇 ۵ ایده‌ی طلایی زاپاس (مستقل از صنعت بالا، برای هر کسب‌وکاری قابل پیشنهاد):"]
    for idea in BACKUP_GOLDEN_IDEAS:
        lines.append(f"• [{idea['priority']}%] {idea['title']}\n   {idea['why']}")
    return "\n".join(lines)


def with_backup_ideas(mode_key, text):
    """اگه حالت فعلی 'جذب کسب‌وکارهای بزرگ' باشه، ۵ ایده‌ی طلایی زاپاس رو زیر پاسخ اضافه
    می‌کنه. فقط برای نمایشه — توی history/pending ذخیره نمی‌شه تا حافظه بی‌جهت پر نشه
    و منطق «بهترش کن» با یه بلوک ثابت اضافه شلوغ نشه."""
    if mode_key == "business_growth":
        return text + "\n\n" + format_backup_ideas()
    return text


DEFAULT_MODE = "video_creation"

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

# ---------------------------------------------------------
# پاسخ‌های آماده (بدون هوش مصنوعی) برای پیام‌های ساده مثل سلام
# هدف: این‌جور پیام‌ها نباید معطل صف مدل‌ها بمونن، فوری جواب داده بشن.
# ---------------------------------------------------------
GREETING_WORDS = [
    "سلام", "سلام علیکم", "درود", "های", "هلو", "سلامو", "وقت بخیر",
    "صبح بخیر", "ظهر بخیر", "عصر بخیر", "شب بخیر", "چطوری", "خوبی",
    "hi", "hello", "hey", "سلام خوبی", "سلاام", "سلاام خوبی",
]


def is_greeting(text):
    """پیام‌های کوتاه و ساده مثل سلام/خوبی رو تشخیص می‌ده تا بدون تماس با هوش مصنوعی جواب داده بشن."""
    t = text.strip().lower().strip("!.؟?")
    if len(t) > 25:
        return False
    return any(t == g or t.startswith(g) for g in GREETING_WORDS)


def welcome_text():
    lines = ["سلام! 👋 چطور می‌تونم کمکت کنم؟\n"]
    for m in MODES.values():
        lines.append(f"{m['title']}\n{m['help']}\n")
    lines.append(
        "📁 پروژه‌ها — /addproject با /projects و /delproject مدیریتشون کن؛ هر روز خودم بدون "
        "اینکه بپرسم، تحلیل و ۵ گام برای پیش‌بردن سریع‌ترشون رو برات می‌فرستم.\n"
    )
    lines.append(
        "هر سوال یا درخواستی هم که تو این گزینه‌های آماده نباشه رو مستقیم بپرس؛ اون‌جا از "
        "سریع‌ترین و در دسترس‌ترین مدل رایگان (به‌ترتیب اولویت) جواب می‌گیری."
    )
    return "\n".join(lines)


# ---------------------------------------------------------
# حافظه
# ساختار: { chat_id: { "mode": "...", "history": {...}, "plans": [...],
#                       "flow_accounts": { email: {"exhausted_at": iso|None, "notified": bool} } } }
#
# نکته‌ی مهم: اگر memory.json از قبل داده‌ی خراب یا از فرمت قدیمی داشته باشد
# (مثلاً برای یک chat_id به‌جای دیکشنری، یک لیست ذخیره شده باشد)، کد زیر
# به‌جای کرش کردن، آن ورودی خراب را با یک ساختار پیش‌فرض سالم جایگزین می‌کند.
# ---------------------------------------------------------
def load_memory():
    try:
        with open(MEMORY_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}
    if not isinstance(data, dict):
        # اگر کل فایل به هر دلیلی یک لیست یا چیز دیگری بود، از صفر شروع کن
        return {}
    return data


def save_memory(memory):
    # چون الان ممکنه چند ترد هم‌زمان بخوان ذخیره کنن (مثلاً یک تحلیل روزانه‌ی کند و یک
    # پاسخ سریع هم‌زمان تموم بشن)، نوشتن فایل رو با قفل محافظت می‌کنیم تا JSON خراب نشه.
    with MEMORY_SAVE_LOCK:
        with open(MEMORY_FILE, "w", encoding="utf-8") as f:
            json.dump(memory, f, ensure_ascii=False, indent=2)


def default_user():
    return {
        "mode": DEFAULT_MODE,
        "history": {},
        "plans": [],
        "flow_accounts": {},
        "pending": None,
        "projects": [],
        "daily_analysis": {"time": "09:00", "last_sent": None},
        "business_daily": {"time": "10:00", "last_sent": None, "city": "کاشان", "history": []},
        "live_link": None,
    }


def get_user(memory, chat_id):
    user = memory.get(chat_id)
    if not isinstance(user, dict):
        # ورودی خراب / قدیمی بود؛ با یک ساختار سالم جایگزینش کن
        user = default_user()
        memory[chat_id] = user

    user.setdefault("mode", DEFAULT_MODE)
    if not isinstance(user.get("history"), dict):
        user["history"] = {}
    if not isinstance(user.get("plans"), list):
        user["plans"] = []
    if not isinstance(user.get("flow_accounts"), dict):
        user["flow_accounts"] = {}
    if not isinstance(user.get("pending"), dict):
        user["pending"] = None
    if not isinstance(user.get("projects"), list):
        user["projects"] = []
    if not isinstance(user.get("daily_analysis"), dict):
        user["daily_analysis"] = {"time": "09:00", "last_sent": None}
    user["daily_analysis"].setdefault("time", "09:00")
    user["daily_analysis"].setdefault("last_sent", None)
    if not isinstance(user.get("business_daily"), dict):
        user["business_daily"] = {"time": "10:00", "last_sent": None, "city": "کاشان", "history": []}
    user["business_daily"].setdefault("time", "10:00")
    user["business_daily"].setdefault("last_sent", None)
    user["business_daily"].setdefault("city", "کاشان")
    if not isinstance(user["business_daily"].get("history"), list):
        user["business_daily"]["history"] = []
    if "live_link" not in user:
        user["live_link"] = None
    return user


# ---------------------------------------------------------
# ارتباط با هوش مصنوعی
# ---------------------------------------------------------
def call_single_model(model_name, messages, timeout=60):
    """یک مدل مشخص رو صدا می‌زنه و متن پاسخ رو برمی‌گردونه، یا None اگه خطا بده."""
    try:
        response = HTTP.post(
            "https://openrouter.ai/api/v1/chat/completions",
            headers={"Authorization": f"Bearer {OPENROUTER_KEY}"},
            json={"model": model_name, "messages": messages},
            timeout=timeout,
        )
        data = response.json()
        if "choices" not in data:
            # پاسخ خطاست (مثلاً لیمیت، مدل نامعتبر، یا محدودیت خاص همون مدل)؛
            # به‌جای کرش با KeyError نامفهوم، خودِ پیام خطای OpenRouter رو چاپ می‌کنیم.
            print(f"Model {model_name} returned no choices: {data.get('error', data)}")
            if response.status_code == 429 or "rate limit" in str(data.get("error", "")).lower():
                _mark_rate_limited()
            return None
        content = data["choices"][0]["message"]["content"]
        if content and content.strip():
            return content
        return None
    except Exception as e:
        print(f"Model {model_name} failed:", e)
        return None


# ---------------------------------------------------------
# اگه همه‌ی مدل‌ها با خطای 429 (لیمیت روزانه‌ی OpenRouter برای مدل‌های رایگان) شکست
# بخورن، به کاربر پیام «هیچ مدلی جواب نداد» ندیم؛ بگیم دقیقاً چرا، چون این یه چیزیه
# که با شارژ اکانت OpenRouter حل می‌شه، نه با «دوباره امتحان کن».
# ---------------------------------------------------------
_rate_limit_flag = {"hit": False}
_rate_limit_lock = threading.Lock()


def _mark_rate_limited():
    with _rate_limit_lock:
        _rate_limit_flag["hit"] = True


def _pop_rate_limited():
    with _rate_limit_lock:
        hit = _rate_limit_flag["hit"]
        _rate_limit_flag["hit"] = False
        return hit


class RateLimitExceeded(Exception):
    """وقتی همه‌ی مدل‌ها به‌خاطر لیمیت روزانه‌ی مدل‌های رایگان OpenRouter (نه یه خطای عادی) شکست بخورن."""
    pass


def send_ai_error(chat_id, exc):
    """پیام خطای مناسب برای شکست تماس با هوش مصنوعی رو می‌فرسته؛ اگه دلیلش لیمیت روزانه‌ی
    OpenRouter بوده، به‌جای «دوباره امتحان کن» (که فایده‌ای نداره)، دلیل واقعی و راه‌حل رو می‌گه."""
    if isinstance(exc, RateLimitExceeded):
        send_message(
            chat_id,
            "❗️به سقف روزانه‌ی درخواست مدل‌های رایگان OpenRouter رسیدیم (این سقف حدود نیمه‌شب به وقت "
            "جهانی ریست می‌شه). چون رایگان‌ترین حالت رو انتخاب کردیم، این سقف طبیعتاً یه‌جایی وجود "
            "داره؛ فقط باید تا فردا صبر کنی تا خودش ریست بشه.",
        )
    else:
        send_message(chat_id, "یه خطا پیش اومد، دوباره امتحان کن.")


def ask_ai_best(system_prompt, chat_history, extra_instruction=None):
    """مدل‌های رایگان رو یکی‌یکی (نه هم‌زمان) امتحان می‌کنه و اولین جوابی که گرفت رو برمی‌گردونه.

    چرا یکی‌یکی، نه هم‌زمان + یه مدل داور مثل قبل: اکانت رایگان OpenRouter سقفش ۵۰ درخواست/روزه.
    روش قبلی هر پیام رو با ۳-۴ درخواست جواب می‌داد (چند مدل موازی + یه مدل برای جمع‌بندی/داوری
    بینشون)، یعنی سهمیه‌ی کل روز با کمتر از ۱۵-۲۰ پیام تموم می‌شد. این‌جوری، تا وقتی اولین مدلِ
    لیست جواب بده (که تو حالت عادی همینه)، هر پیام فقط ۱ درخواست مصرف می‌کنه؛ فقط وقتی یه مدل
    خاص خراب/محدود شده باشه، سراغ مدل بعدی می‌ریم — یعنی مصرف اضافه فقط وقتیه که واقعاً لازمه،
    نه هر بار. نتیجه: با همون سقف رایگان، چندین برابر بیشتر پیام تو روز جواب می‌گیری."""
    _pop_rate_limited()  # هر پرچم قدیمی از قبل رو پاک کن تا فقط مال همین درخواست رو ببینیم
    messages = [{"role": "system", "content": system_prompt}] + list(chat_history)
    if extra_instruction:
        messages.append({"role": "system", "content": extra_instruction})

    # اول Cerebras (اگه کلیدش تو secrets.py تنظیم شده): رایگان کامل، سریع‌ترین، و سهمیه‌ش
    # (۱ میلیون توکن/روز) خیلی بیشتر از OpenRouter رایگانه؛ برای همین جلوتر از همه
    # امتحان می‌شه، نه به‌عنوان fallback آخر.
    if CEREBRAS_KEY:
        for model in CEREBRAS_MODELS:
            reply = call_cerebras_model(model, messages)
            if reply:
                return reply

    models_to_try = get_free_models() + [FALLBACK_MODEL]
    for model in models_to_try:
        reply = call_single_model(model, messages)
        if reply:
            return reply

    # اگه همه‌ی مدل‌های رایگانِ OpenRouter شکست خوردن (معمولاً یعنی سقف روزانه‌ی رایگانش
    # پر شده)، قبل از اعلام شکست کامل به کاربر، سراغ Groq می‌ریم — یه سرویس کاملاً جدا
    # که سهمیه‌ی روزانه‌ش ربطی به OpenRouter نداره. این‌جوری کاربر خیلی دیرتر (یا اصلاً)
    # با پیام «هیچ مدلی جواب نداد» مواجه می‌شه.
    if GROQ_KEY:
        for model in GROQ_MODELS:
            reply = call_groq_model(model, messages)
            if reply:
                return reply

    # همون منطق برای Gemini: یه منبع دیگه، کاملاً مستقل از OpenRouter و Groq.
    if GEMINI_KEY:
        for model in GEMINI_MODELS:
            reply = call_gemini_model(model, messages)
            if reply:
                return reply

    if _pop_rate_limited():
        raise RateLimitExceeded("سقف روزانه‌ی درخواست مدل‌های رایگان OpenRouter پر شده")
    raise Exception("همه‌ی مدل‌ها شکست خوردند")


# ---------------------------------------------------------
# Cerebras (رایگان کامل، بدون کارت، سهمیه‌ی روزانه‌ش تا ۱ میلیون توکنه — خیلی بیشتر از
# سقف ۵۰ درخواست/روزِ OpenRouter رایگان — و کاملاً مستقل از OpenRouter/Groq/Gemini.
# به‌خاطر تراشه‌ی اختصاصی wafer-scale‌شون، سریع‌ترین سرویس استنتاج موجوده. برای همین تو
# ask_ai_best جلوتر از همه امتحان می‌شه: هم سرعت جواب بالاتر می‌ره، هم خیلی دیرتر به
# سقف روزانه می‌خوریم. API‌ش دقیقاً هم‌شکل OpenRouter/OpenAI‌ه.
# ---------------------------------------------------------
CEREBRAS_MODELS = ["llama-3.3-70b", "llama-4-scout-17b-16e-instruct", "llama3.1-8b"]


def call_cerebras_model(model_name, messages, timeout=60):
    """یک مدل مشخص روی Cerebras رو صدا می‌زنه و متن پاسخ رو برمی‌گردونه، یا None اگه خطا بده."""
    try:
        response = HTTP.post(
            "https://api.cerebras.ai/v1/chat/completions",
            headers={"Authorization": f"Bearer {CEREBRAS_KEY}"},
            json={"model": model_name, "messages": messages},
            timeout=timeout,
        )
        data = response.json()
        if "choices" not in data:
            print(f"Cerebras model {model_name} returned no choices: {data.get('error', data)}")
            return None
        content = data["choices"][0]["message"]["content"]
        if content and content.strip():
            return content
        return None
    except Exception as e:
        print(f"Cerebras model {model_name} failed:", e)
        return None


# ---------------------------------------------------------
# Groq (رایگان، بدون نیاز به کارت/شارژ، سهمیه‌ی روزانه‌ش کاملاً جدا و مستقل از OpenRouter
# است). وقتی سهمیه‌ی روزانه‌ی رایگان OpenRouter (که فقط ۵۰ درخواست/روزه اگه شارژ نکرده
# باشی) تموم بشه، به‌جای این‌که به کاربر ارور بدیم، از این منبع مستقل جواب می‌گیریم.
# API آدرس Groq دقیقاً هم‌شکل OpenRouter/OpenAI‌ه (chat/completions)، برای همین
# call_groq_model عملاً شبیه call_single_model نوشته شده.
# ---------------------------------------------------------
GROQ_MODELS = ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"]


def call_groq_model(model_name, messages, timeout=60):
    """یک مدل مشخص روی Groq رو صدا می‌زنه و متن پاسخ رو برمی‌گردونه، یا None اگه خطا بده."""
    try:
        response = HTTP.post(
            "https://api.groq.com/openai/v1/chat/completions",
            headers={"Authorization": f"Bearer {GROQ_KEY}"},
            json={"model": model_name, "messages": messages},
            timeout=timeout,
        )
        data = response.json()
        if "choices" not in data:
            print(f"Groq model {model_name} returned no choices: {data.get('error', data)}")
            return None
        content = data["choices"][0]["message"]["content"]
        if content and content.strip():
            return content
        return None
    except Exception as e:
        print(f"Groq model {model_name} failed:", e)
        return None


GEMINI_MODELS = ["gemini-2.5-flash", "gemini-2.0-flash"]


def call_gemini_model(model_name, messages, timeout=60):
    """یک مدل مشخص روی Google AI Studio (Gemini) رو صدا می‌زنه — رایگان، بدون کارت،
    سهمیه‌ش کاملاً جدا از OpenRouter و Groq هست. از endpoint سازگار با OpenAI گوگل
    استفاده می‌کنه، برای همین ساختارش دقیقاً شبیه call_groq_model هست."""
    try:
        response = HTTP.post(
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
            headers={"Authorization": f"Bearer {GEMINI_KEY}"},
            json={"model": model_name, "messages": messages},
            timeout=timeout,
        )
        data = response.json()
        if "choices" not in data:
            print(f"Gemini model {model_name} returned no choices: {data.get('error', data)}")
            return None
        content = data["choices"][0]["message"]["content"]
        if content and content.strip():
            return content
        return None
    except Exception as e:
        print(f"Gemini model {model_name} failed:", e)
        return None


def get_openrouter_credits():
    """اعتبار باقی‌مانده‌ی کلید OpenRouter را برمی‌گرداند."""
    response = HTTP.get(
        "https://openrouter.ai/api/v1/credits",
        headers={"Authorization": f"Bearer {OPENROUTER_KEY}"},
        timeout=20,
    )
    data = response.json()
    if "data" not in data:
        raise Exception(str(data))
    total = data["data"].get("total_credits", 0)
    used = data["data"].get("total_usage", 0)
    remaining = total - used
    return total, used, remaining


# ---------------------------------------------------------
# ارتباط با تلگرام
# ---------------------------------------------------------
# تلگرام هر پیام رو حداکثر تا ۴۰۹۶ کاراکتر قبول می‌کنه؛ پاسخ‌های مدل (مخصوصاً تو حالت
# «جذب کسب‌وکارهای بزرگ» یا تحلیل روزانه) می‌تونن خیلی بلندتر از این باشن. یه پیام
# غول‌پیکر هم خوندنش تو گوشی سخته، هم اگه از لیمیت تلگرام رد بشه، اصلاً ارسال نمی‌شه.
# برای همین قبل از فرستادن، متن رو (ترجیحاً سر مرز پاراگراف/خط، نه وسط کلمه) به چند
# تکه‌ی کوچیک‌تر می‌شکنیم و پشت سر هم می‌فرستیم؛ فقط تکه‌ی آخر دکمه‌ها (reply_markup)
# رو می‌گیره.
TELEGRAM_MAX_MESSAGE_CHARS = 3500


def split_into_chunks(text, max_len=TELEGRAM_MAX_MESSAGE_CHARS):
    text = text.strip()
    if len(text) <= max_len:
        return [text]

    chunks = []
    remaining = text
    while len(remaining) > max_len:
        window = remaining[:max_len]
        split_at = window.rfind("\n\n")
        if split_at < max_len * 0.4:
            split_at = window.rfind("\n")
        if split_at < max_len * 0.4:
            split_at = window.rfind(" ")
        if split_at < max_len * 0.4:
            split_at = max_len
        chunk = remaining[:split_at].strip()
        if chunk:
            chunks.append(chunk)
        remaining = remaining[split_at:].strip()
    if remaining:
        chunks.append(remaining)
    return chunks


def send_message(chat_id, text, reply_markup=None):
    chunks = split_into_chunks(text)
    for i, chunk in enumerate(chunks):
        is_last = i == len(chunks) - 1
        payload = {"chat_id": chat_id, "text": chunk}
        if reply_markup and is_last:
            payload["reply_markup"] = json.dumps(reply_markup)
        try:
            HTTP.post(f"{TELEGRAM_URL}/sendMessage", json=payload, timeout=20)
        except Exception as e:
            # حتی اگه بعد از همه‌ی ریترایای HTTP هم شکست خورد، نباید کل تابع/تردی که
            # صدامون زده رو با یه خطای ناگهانی بترکونه؛ فقط لاگ می‌کنیم و به تکه‌ی بعدی می‌ریم.
            print(f"send_message chunk {i + 1}/{len(chunks)} failed:", e)
        if not is_last:
            time.sleep(0.4)  # فاصله‌ی کوچیک بین تکه‌ها، هم برای حفظ ترتیب هم برای جلوگیری از فلود


def answer_callback(callback_query_id, text=None):
    payload = {"callback_query_id": callback_query_id}
    if text:
        payload["text"] = text
    HTTP.post(f"{TELEGRAM_URL}/answerCallbackQuery", json=payload)


def edit_message_reply_markup(chat_id, message_id, reply_markup=None):
    try:
        payload = {"chat_id": chat_id, "message_id": message_id}
        payload["reply_markup"] = json.dumps(reply_markup or {"inline_keyboard": []})
        HTTP.post(f"{TELEGRAM_URL}/editMessageReplyMarkup", json=payload, timeout=15)
    except Exception:
        pass


def send_typing(chat_id):
    try:
        HTTP.post(f"{TELEGRAM_URL}/sendChatAction", json={"chat_id": chat_id, "action": "typing"}, timeout=10)
    except Exception:
        pass


class TypingIndicator:
    """در طول انتظار برای جواب هوش مصنوعی، هر چند ثانیه یک‌بار وضعیت 'در حال تایپ...'
    را برای کاربر در تلگرام نشان می‌دهد تا حس نکند ربات هنگ کرده."""

    def __init__(self, chat_id, interval=4):
        self.chat_id = chat_id
        self.interval = interval
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def _run(self):
        while not self._stop.is_set():
            send_typing(self.chat_id)
            self._stop.wait(self.interval)

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        self._stop.set()


def mode_keyboard():
    buttons = [[{"text": m["title"], "callback_data": f"mode:{key}"}] for key, m in MODES.items()]
    return {"inline_keyboard": buttons}


def feedback_keyboard():
    return {
        "inline_keyboard": [
            [
                {"text": "✅ تایید", "callback_data": "fb:approve"},
                {"text": "🔁 بهترش کن", "callback_data": "fb:improve"},
            ]
        ]
    }


def help_text():
    lines = ["🧭 راهنمای حالت‌ها:\n"]
    for m in MODES.values():
        lines.append(f"{m['title']}\n{m['help']}\n")
    lines.append(
        "🤖 هر پیامی که تو حالت‌های گفتگو بفرستی، به یکی از مدل‌های رایگان هوش مصنوعی داده می‌شه؛ اگه "
        "اون مدل جواب نداد (خراب/محدود بود)، خودکار سراغ مدل رایگان بعدی می‌ره (طوری طراحی شده که "
        "کمترین درخواست ممکن مصرف بشه و سهمیه‌ی روزانه‌ی رایگان دیرتر تموم بشه). زیر هر پاسخ دو دکمه "
        "هست: ✅ تایید (که وارد حافظه‌ی گفتگو می‌شه) و 🔁 بهترش کن (که یه نسخه‌ی بهتر می‌سازه).\n"
    )
    lines.append(
        "💳 چک کردن اعتبار:\n"
        "/credits — اعتبار باقی‌مانده‌ی کلید OpenRouter\n"
        "/addaccount ایمیل — ثبت یه اکانت گوگل فلو\n"
        "/accounts — دیدن وضعیت همه‌ی اکانت‌های گوگل فلو\n"
        "/flowout ایمیل — اعلام اینکه کردیت این اکانت تموم شده (تایمر ۲۴ ساعته می‌زنه)\n"
        "/delaccount ایمیل — حذف یه اکانت گوگل فلو\n\n"
        "📁 پروژه‌ها:\n"
        "/addproject توضیح — ثبت یه پروژه‌ی مانده/نیمه‌کاره/استارت‌نخورده\n"
        "/projects — دیدن لیست پروژه‌ها\n"
        "/delproject شماره — حذف یه پروژه\n"
        "/analyze — گرفتن تحلیل و ۵ گام همین الان (جدا از ارسال خودکار روزانه)\n\n"
        "📈 تحلیل روزانه‌ی کسب‌وکار شهر:\n"
        "/setcity نام‌شهر — تغییر شهری که هر روز خودکار براش تحلیل می‌گیری (پیش‌فرض: کاشان)\n"
        "/analyzebiz — گرفتن تحلیل همین الان\n"
        "/bizhistory — دیدن روند چند روز اخیر (شاخص‌های رشد/رقابت/فرصت رایگان)\n\n"
        "📊 صفحه‌ی لایو:\n"
        "/setlivelink آدرس — ثبت/آپدیت لینک صفحه‌ی لایو سه‌بعدی"
    )
    return "\n".join(lines)


# ---------------------------------------------------------
# مدیریت پلن‌ها (حالت plan_reminder)
# ---------------------------------------------------------
DAILY_RE = re.compile(r"^روزانه\s+(\d{1,2}):(\d{2})\s+(.+)$")
MONTHLY_RE = re.compile(r"^ماهانه\s+(\d{1,2})\s+(\d{1,2}):(\d{2})\s+(.+)$")
YEARLY_RE = re.compile(r"^سالانه\s+(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})\s+(.+)$")

# ---- پشتیبانی از یادآوری یک‌بارمصرف با تاریخ شمسی، حتی وقتی روز/سال به حروف نوشته بشه ----
# مثال: تاریخ سوم شهریور 1404 09:00 قرار دکتر
# مثال: تاریخ بیست و یکم مهر هزار و چهارصد و پنج 18:30 تولد
JALALI_MONTHS = [
    "فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور",
    "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند",
]
DATE_RE = re.compile(
    r"^تاریخ\s+(.+?)\s+(" + "|".join(JALALI_MONTHS) + r")\s+(.+?)\s+(\d{1,2}):(\d{2})\s+(.+)$"
)

PERSIAN_DIGIT_TRANS = str.maketrans("۰۱۲۳۴۵۶۷۸۹", "0123456789")

_NUM_UNITS = {"صفر": 0, "یک": 1, "دو": 2, "سه": 3, "چهار": 4, "پنج": 5, "شش": 6, "هفت": 7, "هشت": 8, "نه": 9}
_NUM_TEENS = {"ده": 10, "یازده": 11, "دوازده": 12, "سیزده": 13, "چهارده": 14, "پانزده": 15,
              "پونزده": 15, "شانزده": 16, "هفده": 17, "هجده": 18, "نوزده": 19}
_NUM_TENS = {"بیست": 20, "سی": 30, "چهل": 40, "پنجاه": 50, "شصت": 60, "هفتاد": 70, "هشتاد": 80, "نود": 90}
_NUM_HUNDREDS = {"صد": 100, "دویست": 200, "سیصد": 300, "چهارصد": 400, "پانصد": 500,
                 "ششصد": 600, "هفتصد": 700, "هشتصد": 800, "نهصد": 900}
_NUM_MULT = {"هزار": 1000}

_BASE_ORDINALS = {
    1: "اول", 2: "دوم", 3: "سوم", 4: "چهارم", 5: "پنجم", 6: "ششم", 7: "هفتم", 8: "هشتم",
    9: "نهم", 10: "دهم", 11: "یازدهم", 12: "دوازدهم", 13: "سیزدهم", 14: "چهاردهم",
    15: "پانزدهم", 16: "شانزدهم", 17: "هفدهم", 18: "هجدهم", 19: "نوزدهم", 20: "بیستم",
}
ORDINAL_DAY_WORDS = {v: k for k, v in _BASE_ORDINALS.items()}
_COMPOUND_ONES = {1: "یکم", 2: "دوم", 3: "سوم", 4: "چهارم", 5: "پنجم",
                  6: "ششم", 7: "هفتم", 8: "هشتم", 9: "نهم"}
for _i in range(1, 10):
    ORDINAL_DAY_WORDS[f"بیست و {_COMPOUND_ONES[_i]}"] = 20 + _i
ORDINAL_DAY_WORDS["سی ام"] = 30
ORDINAL_DAY_WORDS["سی‌ام"] = 30
ORDINAL_DAY_WORDS["سی و یکم"] = 31


def persian_words_to_number(phrase):
    """عبارت فارسی مثل 'هزار و سیصد و هشتاد' رو به عدد ۱۳۸۰ تبدیل می‌کنه."""
    words = [w for w in re.split(r"\s+", phrase.strip()) if w and w != "و"]
    total = 0
    current = 0
    matched_any = False
    for w in words:
        if w in _NUM_UNITS:
            current += _NUM_UNITS[w]
            matched_any = True
        elif w in _NUM_TEENS:
            current += _NUM_TEENS[w]
            matched_any = True
        elif w in _NUM_TENS:
            current += _NUM_TENS[w]
            matched_any = True
        elif w in _NUM_HUNDREDS:
            current += _NUM_HUNDREDS[w]
            matched_any = True
        elif w in _NUM_MULT:
            if current == 0:
                current = 1
            total += current * _NUM_MULT[w]
            current = 0
            matched_any = True
    if not matched_any:
        return None
    return total + current


def parse_year_token(token):
    """سال رو چه به عدد (فارسی/انگلیسی) و چه به حروف نوشته شده باشه، به عدد تبدیل می‌کنه."""
    ascii_token = token.translate(PERSIAN_DIGIT_TRANS).replace(" ", "").strip()
    if ascii_token.isdigit():
        return int(ascii_token)
    return persian_words_to_number(token)


def parse_day_token(token):
    """روز ماه رو چه به عدد و چه به‌صورت ترتیبی (سوم، بیست و یکم، ...) بفهمه."""
    token = token.strip()
    ascii_token = token.translate(PERSIAN_DIGIT_TRANS)
    if ascii_token.isdigit():
        return int(ascii_token)
    normalized = re.sub(r"\s+", " ", token.replace("‌", " ")).strip()
    return ORDINAL_DAY_WORDS.get(normalized)


def jalali_to_gregorian(jy, jm, jd):
    """تبدیل تاریخ شمسی به میلادی (الگوریتم استاندارد، بدون نیاز به کتابخانه‌ی جانبی)."""
    jy = jy + 1595
    days = -355668 + (365 * jy) + ((jy // 33) * 8) + (((jy % 33) + 3) // 4) + jd
    if jm < 7:
        days += (jm - 1) * 31
    else:
        days += ((jm - 7) * 30) + 186
    gy = 400 * (days // 146097)
    days %= 146097
    if days > 36524:
        days -= 1
        gy += 100 * (days // 36524)
        days %= 36524
        if days >= 365:
            days += 1
    gy += 4 * (days // 1461)
    days %= 1461
    if days > 365:
        gy += (days - 1) // 365
        days = (days - 1) % 365
    gd = days + 1
    if (gy % 4 == 0 and gy % 100 != 0) or (gy % 400 == 0):
        kab = 29
    else:
        kab = 28
    sal_a = [0, 31, kab, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    gm = 1
    for gm in range(1, 13):
        v = sal_a[gm]
        if gd <= v:
            break
        gd -= v
    return gy, gm, gd


def parse_plan(text):
    text = text.strip()

    m = DATE_RE.match(text)
    if m:
        day_token, month_name, year_token, hh, mm, body = m.groups()
        day = parse_day_token(day_token)
        year = parse_year_token(year_token)
        if day is None or year is None or not (1 <= day <= 31):
            return None
        month_num = JALALI_MONTHS.index(month_name) + 1
        try:
            gy, gm, gd = jalali_to_gregorian(year, month_num, day)
            gregorian_date = datetime(gy, gm, gd).strftime("%Y-%m-%d")
        except (ValueError, OverflowError):
            return None
        return {
            "type": "date",
            "date": gregorian_date,
            "time": f"{int(hh):02d}:{int(mm):02d}",
            "text": body.strip(),
            "jalali_display": f"{day} {month_name} {year}",
            "last_sent": None,
        }

    m = DAILY_RE.match(text)
    if m:
        hh, mm, body = m.groups()
        return {
            "type": "daily",
            "time": f"{int(hh):02d}:{int(mm):02d}",
            "text": body.strip(),
            "last_sent": None,
        }

    m = MONTHLY_RE.match(text)
    if m:
        day, hh, mm, body = m.groups()
        return {
            "type": "monthly",
            "day": int(day),
            "time": f"{int(hh):02d}:{int(mm):02d}",
            "text": body.strip(),
            "last_sent": None,
        }

    m = YEARLY_RE.match(text)
    if m:
        month, day, hh, mm, body = m.groups()
        return {
            "type": "yearly",
            "month_day": f"{int(month):02d}-{int(day):02d}",
            "time": f"{int(hh):02d}:{int(mm):02d}",
            "text": body.strip(),
            "last_sent": None,
        }

    return None


def format_plan(index, plan):
    if plan["type"] == "daily":
        when = f"هر روز ساعت {plan['time']}"
    elif plan["type"] == "monthly":
        when = f"هر ماه روز {plan['day']} ساعت {plan['time']}"
    elif plan["type"] == "date":
        when = f"فقط یک‌بار در {plan.get('jalali_display', plan.get('date'))} ساعت {plan['time']}"
    else:
        when = f"هر سال {plan['month_day']} ساعت {plan['time']}"
    return f"{index}. [{when}]\n{plan['text']}"


def handle_plan_message(chat_id, user, text):
    text = text.strip()

    if text == "/plans":
        plans = user["plans"]
        if not plans:
            send_message(chat_id, "هنوز هیچ پلنی ثبت نکردی.")
            return
        lines = [format_plan(i + 1, p) for i, p in enumerate(plans)]
        send_message(chat_id, "\n\n".join(lines))
        return

    if text.startswith("/delplan"):
        parts = text.split()
        if len(parts) != 2 or not parts[1].isdigit():
            send_message(chat_id, "فرمت درست: /delplan شماره   (مثال: /delplan 2)")
            return
        idx = int(parts[1]) - 1
        if 0 <= idx < len(user["plans"]):
            removed = user["plans"].pop(idx)
            send_message(chat_id, f"❌ پلن حذف شد:\n{removed['text']}")
        else:
            send_message(chat_id, "همچین شماره‌ای پیدا نشد. اول /plans رو بزن.")
        return

    plan = parse_plan(text)
    if plan is None:
        send_message(
            chat_id,
            "فرمت پیام رو متوجه نشدم. یکی از این حالت‌ها رو امتحان کن:\n\n"
            "روزانه HH:MM متن\n"
            "ماهانه DD HH:MM متن\n"
            "سالانه MM-DD HH:MM متن\n"
            "تاریخ روز(به‌عدد یا حروف) نام‌ماه سال(به‌عدد یا حروف) HH:MM متن   (یک‌بارمصرف)\n"
            "مثال: تاریخ سوم شهریور 1404 09:00 قرار دکتر\n\n"
            "یا /plans برای دیدن پلن‌های ذخیره‌شده.",
        )
        return

    user["plans"].append(plan)
    send_message(chat_id, "✅ پلن ذخیره شد:\n" + format_plan(len(user["plans"]), plan))


# ---------------------------------------------------------
# مدیریت اکانت‌های گوگل فلو
# ---------------------------------------------------------
def handle_addaccount(chat_id, user, text):
    parts = text.split(maxsplit=1)
    if len(parts) != 2 or not EMAIL_RE.match(parts[1].strip()):
        send_message(chat_id, "فرمت درست: /addaccount ایمیل@gmail.com")
        return
    email = parts[1].strip().lower()
    if email in user["flow_accounts"]:
        send_message(chat_id, f"این اکانت قبلاً ثبت شده: {email}")
        return
    user["flow_accounts"][email] = {"exhausted_at": None, "notified": True}
    send_message(chat_id, f"✅ اکانت گوگل فلو ثبت شد: {email}")


def handle_delaccount(chat_id, user, text):
    parts = text.split(maxsplit=1)
    if len(parts) != 2:
        send_message(chat_id, "فرمت درست: /delaccount ایمیل@gmail.com")
        return
    email = parts[1].strip().lower()
    if email in user["flow_accounts"]:
        del user["flow_accounts"][email]
        send_message(chat_id, f"❌ اکانت حذف شد: {email}")
    else:
        send_message(chat_id, "همچین اکانتی ثبت نشده. اول /accounts رو بزن.")


def handle_accounts_list(chat_id, user):
    accounts = user["flow_accounts"]
    if not accounts:
        send_message(chat_id, "هنوز هیچ اکانت گوگل فلوی ثبت نکردی.\nبا /addaccount ایمیل@gmail.com اضافه کن.")
        return
    lines = []
    for email, info in accounts.items():
        if info.get("exhausted_at"):
            exhausted_at = datetime.fromisoformat(info["exhausted_at"])
            refill_at = exhausted_at + timedelta(hours=FLOW_REFILL_HOURS)
            lines.append(
                f"⏳ {email}\nتموم شده، احتمالاً شارژ می‌شه: {refill_at.strftime('%Y-%m-%d %H:%M')}"
            )
        else:
            lines.append(f"✅ {email}\nآزاده")
    send_message(chat_id, "\n\n".join(lines))


def handle_flowout(chat_id, user, text):
    parts = text.split(maxsplit=1)
    accounts = user["flow_accounts"]

    if len(parts) == 2 and parts[1].strip():
        email = parts[1].strip().lower()
        if email not in accounts:
            send_message(chat_id, f"این ایمیل ثبت نشده. اول بزن: /addaccount {email}")
            return
    else:
        if len(accounts) == 1:
            email = next(iter(accounts))
        elif len(accounts) == 0:
            send_message(chat_id, "هنوز هیچ اکانتی ثبت نکردی. اول: /addaccount ایمیل@gmail.com")
            return
        else:
            send_message(chat_id, "چون چند تا اکانت داری، ایمیلش رو هم بنویس:\n/flowout ایمیل@gmail.com")
            return

    now = now_iran()
    accounts[email]["exhausted_at"] = now.isoformat()
    accounts[email]["notified"] = False
    refill_at = now + timedelta(hours=FLOW_REFILL_HOURS)
    send_message(
        chat_id,
        f"⏱ ثبت شد: {email} تموم شده.\nحدود {refill_at.strftime('%Y-%m-%d %H:%M')} بهت خبر می‌دم که احتمالاً شارژ شده.",
    )


def check_flow_refills(memory):
    """اکانت‌های گوگل فلوی همه‌ی کاربران را چک می‌کند و اگر ۲۴ ساعت گذشته باشد، یادآوری می‌فرستد.
    نسبت به ورودی‌های خراب/قدیمی در memory مقاوم است."""
    now = now_iran()
    changed = False

    for chat_id, user in list(memory.items()):
        if not isinstance(user, dict):
            continue
        accounts = user.get("flow_accounts")
        if not isinstance(accounts, dict):
            continue
        for email, info in accounts.items():
            if not isinstance(info, dict):
                continue
            if not info.get("exhausted_at") or info.get("notified"):
                continue
            try:
                exhausted_at = datetime.fromisoformat(info["exhausted_at"])
            except (TypeError, ValueError):
                continue
            if now >= exhausted_at + timedelta(hours=FLOW_REFILL_HOURS):
                send_message(
                    chat_id,
                    f"🔋 احتمالاً کردیت گوگل فلوی {email} دوباره شارژ شده — یه سر بزن چک کن.",
                )
                info["notified"] = True
                info["exhausted_at"] = None
                changed = True

    return changed


def check_reminders(memory):
    """هر پلن ذخیره‌شده‌ی همه‌ی کاربران را با زمان فعلی مقایسه می‌کند و در صورت رسیدن موعد، پیام یادآوری می‌فرستد.
    نسبت به ورودی‌های خراب/قدیمی در memory مقاوم است."""
    now = now_iran()
    today_str = now.strftime("%Y-%m-%d")
    month_str = now.strftime("%Y-%m")
    year_str = now.strftime("%Y")
    current_time = now.strftime("%H:%M")

    changed = False

    for chat_id, user in list(memory.items()):
        if not isinstance(user, dict):
            continue
        plans = user.get("plans")
        if not isinstance(plans, list):
            continue
        fired_dates = []
        for plan in plans:
            if not isinstance(plan, dict):
                continue
            if plan.get("time") != current_time:
                continue

            if plan.get("type") == "daily":
                if plan.get("last_sent") == today_str:
                    continue
                due = True
                period_key = today_str
            elif plan.get("type") == "monthly":
                if now.day != plan.get("day"):
                    continue
                if plan.get("last_sent") == month_str:
                    continue
                due = True
                period_key = month_str
            elif plan.get("type") == "yearly":
                if now.strftime("%m-%d") != plan.get("month_day"):
                    continue
                if plan.get("last_sent") == year_str:
                    continue
                due = True
                period_key = year_str
            elif plan.get("type") == "date":
                if plan.get("date") != today_str or plan.get("last_sent"):
                    continue
                due = True
                period_key = None
            else:
                continue

            if due:
                send_message(chat_id, f"⏰ یادآوری:\n{plan['text']}")
                changed = True
                if plan.get("type") == "date":
                    # یک‌بارمصرفه؛ بعد از ارسال از لیست حذف می‌شه
                    plan["last_sent"] = today_str
                    fired_dates.append(plan)
                else:
                    plan["last_sent"] = period_key

        if fired_dates:
            fired_ids = {id(p) for p in fired_dates}
            user["plans"] = [p for p in plans if id(p) not in fired_ids]

    return changed


# ---------------------------------------------------------
# مدیریت پروژه‌ها + تحلیل و ۵ گام روزانه (خودکار، بدون نیاز به درخواست کاربر)
# ---------------------------------------------------------
def handle_addproject(chat_id, user, text):
    parts = text.split(maxsplit=1)
    if len(parts) != 2 or not parts[1].strip():
        send_message(chat_id, "فرمت درست: /addproject توضیح پروژه\nمثال: /addproject سایت فروشگاه، نصف مونده، بک‌اند تمومه فرانت مونده")
        return
    project_text = parts[1].strip()
    user["projects"].append({"text": project_text, "added_at": now_iran().isoformat()})
    send_message(chat_id, f"✅ پروژه ثبت شد ({len(user['projects'])} پروژه فعال داری):\n{project_text}")


def handle_projects_list(chat_id, user):
    projects = user["projects"]
    if not projects:
        send_message(chat_id, "هنوز هیچ پروژه‌ای ثبت نکردی.\nبا /addproject توضیح پروژه اضافه کن.")
        return
    lines = [f"{i+1}. {p['text']}" for i, p in enumerate(projects)]
    send_message(chat_id, "📁 پروژه‌های فعال:\n\n" + "\n".join(lines))


def handle_delproject(chat_id, user, text):
    parts = text.split()
    if len(parts) != 2 or not parts[1].isdigit():
        send_message(chat_id, "فرمت درست: /delproject شماره   (مثال: /delproject 2)")
        return
    idx = int(parts[1]) - 1
    if 0 <= idx < len(user["projects"]):
        removed = user["projects"].pop(idx)
        send_message(chat_id, f"❌ پروژه حذف شد:\n{removed['text']}")
    else:
        send_message(chat_id, "همچین شماره‌ای پیدا نشد. اول /projects رو بزن.")


def run_project_analysis_and_send(chat_id, user):
    """تحلیل صفر تا صد پروژه‌ها + ۵ گام پیشنهادی رو می‌سازه و مستقیم می‌فرسته (بدون سوال کردن)."""
    projects_block = "\n".join(f"{i+1}. {p['text']}" for i, p in enumerate(user["projects"]))
    user_msg = (
        f"لیست پروژه‌های مانده/نیمه‌کاره/استارت‌نخورده‌ی من:\n{projects_block}\n\n"
        "تحلیل صفر تا صد کن و دقیقاً ۵ گام برای سریع‌ترین و بهترین راه پیش بردن این‌ها در طول امروز بده."
    )
    try:
        reply = ask_ai_best(DAILY_ANALYSIS_SYSTEM_PROMPT, [{"role": "user", "content": user_msg}])
    except Exception as e:
        print("Daily analysis error:", e)
        return False, e
    send_message(chat_id, "📊 تحلیل روزانه‌ی پروژه‌ها:\n\n" + reply)
    return True, None


def run_project_analysis_task(memory, chat_id, mark_daily=False):
    """نسخه‌ی اجراشونده در ترد جدا: تحلیل رو می‌سازه و می‌فرسته، بدون این‌که حلقه‌ی اصلی
    یا بقیه‌ی کاربرها رو معطل نگه داره."""
    try:
        user = get_user(memory, chat_id)
        sent, err = run_project_analysis_and_send(chat_id, user)
        if mark_daily:
            user["daily_analysis"]["last_sent"] = now_iran().strftime("%Y-%m-%d") if sent else None
        if not sent:
            send_ai_error(chat_id, err)
        save_memory(memory)
    finally:
        with _INFLIGHT_LOCK:
            _DAILY_PROJECT_INFLIGHT.discard(chat_id)


def check_daily_project_analysis(memory):
    """هر روز، سر ساعت تنظیم‌شده، برای هر کاربری که پروژه‌ی فعال داره، بدون این‌که چیزی بپرسه
    تحلیل صفر تا صد + ۵ گام پیشنهادی می‌فرسته. نسبت به ورودی‌های خراب/قدیمی مقاوم است.
    تماس با هوش مصنوعی توی ترد جدا انجام می‌شه تا حلقه‌ی اصلی (و جواب سریع به بقیه‌ی
    پیام‌ها مثل سلام/دکمه‌ها) قفل نشه."""
    now = now_iran()
    today_str = now.strftime("%Y-%m-%d")
    current_time = now.strftime("%H:%M")

    for chat_id, user in list(memory.items()):
        if not isinstance(user, dict):
            continue
        projects = user.get("projects")
        if not isinstance(projects, list) or not projects:
            continue
        da = user.get("daily_analysis")
        if not isinstance(da, dict):
            continue
        if da.get("time") != current_time:
            continue
        if da.get("last_sent") == today_str:
            continue

        with _INFLIGHT_LOCK:
            if chat_id in _DAILY_PROJECT_INFLIGHT:
                continue
            _DAILY_PROJECT_INFLIGHT.add(chat_id)

        # فوراً علامت می‌زنیم که امروز برای این کاربر اجرا شده، تا اگه حلقه‌ی اصلی قبل از
        # تمام‌شدن این تحلیل دوباره چک کرد، دوباره ارسال نشه.
        da["last_sent"] = today_str
        AI_EXECUTOR.submit(run_safely, chat_id, run_project_analysis_task, memory, chat_id, True)

    return False


# ---------------------------------------------------------
# تحلیل روزانه‌ی خودکار فرصت‌های کسب‌وکار شهر (بدون نیاز به درخواست کاربر)
# ---------------------------------------------------------
def handle_setcity(chat_id, user, text):
    parts = text.split(maxsplit=1)
    if len(parts) != 2 or not parts[1].strip():
        send_message(chat_id, "فرمت درست: /setcity نام‌شهر\nمثال: /setcity کاشان")
        return
    city = parts[1].strip()
    user["business_daily"]["city"] = city
    send_message(chat_id, f"✅ شهر تحلیل روزانه‌ی کسب‌وکار روی «{city}» تنظیم شد.")


def handle_bizhistory(chat_id, user):
    """روند چند روز اخیرِ شاخص‌های کسب‌وکار (رشد بازار/شدت رقابت/فرصت رایگان) رو نشون می‌ده —
    یعنی همون «کمیت‌های اندازه‌گیری‌شده» که هر روز ذخیره می‌شن."""
    history = user["business_daily"].get("history", [])
    if not history:
        send_message(
            chat_id,
            "هنوز هیچ تحلیل روزانه‌ای ثبت نشده. یا صبر کن تا سر ساعت تنظیم‌شده اجرا بشه، یا الان "
            "بزن /analyzebiz.",
        )
        return
    lines = []
    for entry in history[-14:]:
        metrics = entry.get("metrics")
        if metrics:
            m = (
                f"رشد {metrics.get('growth')}/10، رقابت {metrics.get('competition')}/10، "
                f"فرصت رایگان {metrics.get('free_opportunity')}/10"
            )
        else:
            m = "بدون شاخص ثبت‌شده"
        lines.append(f"📅 {entry.get('date')} ({entry.get('city')})\n{m}\n{entry.get('summary', '')}")
    send_message(chat_id, "📊 روند چند روز اخیر:\n\n" + "\n\n".join(lines))


def gather_business_research(city):
    """چند جست‌وجوی واقعی وب درباره‌ی شهر/بازار/مارکتینگ انجام می‌ده و نتایج رو به‌صورت
    یک بخش متنی آماده برمی‌گردونه. اگه هیچ نتیجه‌ای پیدا نشه (یا پکیج جست‌وجو نصب نباشه)،
    None برمی‌گردونه — تا مشخص باشه این بار جست‌وجوی واقعی‌ای در کار نبوده."""
    queries = [
        f"وضعیت اقتصادی و نیاز بازار {city} 1404",
        f"فرصت کسب و کار کم سرمایه {city}",
        "جدیدترین تکنیک های مارکتینگ دیجیتال ۲۰۲۶",
    ]
    blocks = []
    for q in queries:
        snippets = web_search_snippets(q, max_results=3)
        if snippets:
            blocks.append(f"جست‌وجو: «{q}»\n" + "\n".join(snippets))
    if not blocks:
        return None
    return "نتایج جست‌وجوی واقعی وب:\n\n" + "\n\n".join(blocks)


def run_business_analysis_and_send(chat_id, user):
    """تحلیل روزانه‌ی نیازهای شهر + بهترین ایده‌ی پول‌ساز + پلن‌های رایگان/پولی رو می‌سازه و می‌فرسته.
    قبلش چند جست‌وجوی واقعی وب انجام می‌ده و روند چند روز اخیر رو هم به‌عنوان context می‌ده تا
    هر روز واقعاً چیز تازه‌ای اضافه بشه، نه تکرار عین دیروز."""
    business_daily = user["business_daily"]
    city = business_daily.get("city", "کاشان")
    history = business_daily.get("history", [])

    research_block = gather_business_research(city)
    trend_block = build_business_trend_context(history)

    user_msg_parts = [
        f"شهر مورد نظر: {city}",
        "طبق ساختار خواسته‌شده، تحلیل امروز رو برای همین شهر بساز.",
    ]
    if research_block:
        user_msg_parts.append(research_block)
    else:
        user_msg_parts.append(
            "(این بار جست‌وجوی واقعی وب در دسترس نبود؛ صادقانه اعلام کن این تحلیل بر پایه‌ی تخمینه.)"
        )
    if trend_block:
        user_msg_parts.append("خلاصه‌ی چند روز اخیر (فقط برای مقایسه، تکرار نکن):\n" + trend_block)
    user_msg = "\n\n".join(user_msg_parts)

    try:
        reply = ask_ai_best(BUSINESS_DAILY_SYSTEM_PROMPT, [{"role": "user", "content": user_msg}])
    except Exception as e:
        print("Business daily analysis error:", e)
        return False, e

    metrics = parse_business_metrics(reply)
    history.append(
        {
            "date": now_iran().strftime("%Y-%m-%d"),
            "city": city,
            "metrics": metrics,
            # فقط یه خلاصه‌ی کوتاه ذخیره می‌شه (نه کل متن) تا حافظه بی‌جهت پر نشه
            "summary": reply[:200].replace("\n", " "),
        }
    )
    business_daily["history"] = history[-BUSINESS_HISTORY_MAX:]

    outgoing = with_backup_ideas("business_growth", f"📈 تحلیل امروز کسب‌وکار ({city}):\n\n" + reply)
    send_message(chat_id, outgoing)
    return True, None


def run_business_analysis_task(memory, chat_id, mark_daily=False):
    """نسخه‌ی اجراشونده در ترد جدا: تحلیل کسب‌وکار رو می‌سازه و می‌فرسته، بدون قفل‌کردن حلقه‌ی اصلی."""
    try:
        user = get_user(memory, chat_id)
        sent, err = run_business_analysis_and_send(chat_id, user)
        if mark_daily:
            user["business_daily"]["last_sent"] = now_iran().strftime("%Y-%m-%d") if sent else None
        if not sent:
            send_ai_error(chat_id, err)
        save_memory(memory)
    finally:
        with _INFLIGHT_LOCK:
            _DAILY_BUSINESS_INFLIGHT.discard(chat_id)


def check_daily_business_analysis(memory):
    """هر روز سر ساعت تنظیم‌شده، بدون این‌که کاربر بخواد، تحلیل کسب‌وکار شهر رو می‌فرسته.
    نسبت به ورودی‌های خراب/قدیمی مقاوم است. تماس با هوش مصنوعی توی ترد جدا انجام می‌شه
    تا حلقه‌ی اصلی برای بقیه‌ی کاربرها (سلام/دکمه‌ها/دستورها) بدون تأخیر باقی بمونه."""
    now = now_iran()
    today_str = now.strftime("%Y-%m-%d")
    current_time = now.strftime("%H:%M")

    for chat_id, user in list(memory.items()):
        if not isinstance(user, dict):
            continue
        bd = user.get("business_daily")
        if not isinstance(bd, dict):
            continue
        if bd.get("time") != current_time:
            continue
        if bd.get("last_sent") == today_str:
            continue

        with _INFLIGHT_LOCK:
            if chat_id in _DAILY_BUSINESS_INFLIGHT:
                continue
            _DAILY_BUSINESS_INFLIGHT.add(chat_id)

        bd["last_sent"] = today_str
        AI_EXECUTOR.submit(run_safely, chat_id, run_business_analysis_task, memory, chat_id, True)

    return False


# ---------------------------------------------------------
# پردازش پیام‌ها و دکمه‌ها
# ---------------------------------------------------------
def handle_message(memory, message):
    chat_id = str(message.get("chat", {}).get("id"))
    text = message.get("text")
    if not chat_id or not text:
        return

    user = get_user(memory, chat_id)

    if text == "/start":
        send_message(chat_id, welcome_text(), reply_markup=mode_keyboard())
        return

    if is_greeting(text):
        send_message(chat_id, welcome_text(), reply_markup=mode_keyboard())
        return

    if text == "/mode":
        send_message(chat_id, "حالت موردنظر رو انتخاب کن:", reply_markup=mode_keyboard())
        return

    if text == "/help":
        send_message(chat_id, help_text())
        return

    if text == "/status":
        current = MODES[user["mode"]]["title"]
        send_message(chat_id, f"حالت فعلی شما: {current}\nبرای دیدن اعتبارها: /credits و /accounts")
        return

    if text == "/credits":
        try:
            total, used, remaining = get_openrouter_credits()
            send_message(
                chat_id,
                f"💳 اعتبار OpenRouter:\nکل: {total}\nمصرف‌شده: {used}\nباقی‌مانده: {remaining}",
            )
        except Exception as e:
            send_message(chat_id, "نتونستم اعتبار OpenRouter رو بگیرم.")
            print("Credits error:", e)
        return

    if text.startswith("/addaccount"):
        handle_addaccount(chat_id, user, text)
        return

    if text.startswith("/delaccount"):
        handle_delaccount(chat_id, user, text)
        return

    if text == "/accounts":
        handle_accounts_list(chat_id, user)
        return

    if text.startswith("/flowout"):
        handle_flowout(chat_id, user, text)
        return

    if text == "/plans" or text.startswith("/delplan"):
        handle_plan_message(chat_id, user, text)
        return

    if text.startswith("/addproject"):
        handle_addproject(chat_id, user, text)
        return

    if text == "/projects":
        handle_projects_list(chat_id, user)
        return

    if text.startswith("/delproject"):
        handle_delproject(chat_id, user, text)
        return

    if text == "/analyze":
        if not user["projects"]:
            send_message(chat_id, "هنوز پروژه‌ای ثبت نکردی. اول با /addproject یکی اضافه کن.")
            return
        with _INFLIGHT_LOCK:
            if chat_id in _DAILY_PROJECT_INFLIGHT:
                send_message(chat_id, "یه تحلیل برای پروژه‌هات همین الان در حال ساختن هست، چند لحظه صبر کن.")
                return
            _DAILY_PROJECT_INFLIGHT.add(chat_id)
        send_message(chat_id, "🔄 دارم پروژه‌هات رو تحلیل می‌کنم، چند لحظه صبر کن...")
        AI_EXECUTOR.submit(run_safely, chat_id, run_project_analysis_task, memory, chat_id, True)
        return

    if text.startswith("/setcity"):
        handle_setcity(chat_id, user, text)
        return

    if text == "/analyzebiz":
        with _INFLIGHT_LOCK:
            if chat_id in _DAILY_BUSINESS_INFLIGHT:
                send_message(chat_id, "یه تحلیل کسب‌وکار همین الان در حال ساختن هست، چند لحظه صبر کن.")
                return
            _DAILY_BUSINESS_INFLIGHT.add(chat_id)
        send_message(chat_id, "🔄 دارم تحلیل کسب‌وکار رو می‌سازم، چند لحظه صبر کن...")
        AI_EXECUTOR.submit(run_safely, chat_id, run_business_analysis_task, memory, chat_id, True)
        return

    if text == "/bizhistory":
        handle_bizhistory(chat_id, user)
        return

    if text.startswith("/setlivelink"):
        parts = text.split(maxsplit=1)
        if len(parts) != 2 or not parts[1].strip():
            send_message(chat_id, "فرمت درست: /setlivelink آدرس‌سایت\nمثال: /setlivelink https://example.com/live")
            return
        user["live_link"] = parts[1].strip()
        send_message(chat_id, f"✅ لینک ثبت شد:\n{user['live_link']}")
        return

    mode_key = user["mode"]
    if mode_key not in MODES:
        mode_key = DEFAULT_MODE
        user["mode"] = mode_key

    if mode_key == "plan_reminder":
        handle_plan_message(chat_id, user, text)
        return

    if mode_key == "live_inflation":
        if user.get("live_link"):
            send_message(chat_id, user["live_link"])
        else:
            send_message(
                chat_id,
                "هنوز لینکی ثبت نشده. وقتی صفحه‌ی لایو رو ساختی، با /setlivelink آدرس ثبتش کن.",
            )
        return

    # این تنها مسیری تو کل ربات هست که واقعاً نیاز به هوش مصنوعی داره؛ به همین دلیل
    # به AI_EXECUTOR سپرده می‌شه تا حلقه‌ی اصلی فوراً آزاد بمونه و بقیه‌ی کاربرها (یا همین
    # کاربر با یه پیام سلام/دستور دیگه) معطل این یکی نمونن.
    AI_EXECUTOR.submit(run_safely, chat_id, run_ai_chat_task, memory, chat_id, mode_key, text)


def run_ai_chat_task(memory, chat_id, mode_key, text):
    """پیام کاربر رو به مدل‌های رایگان یکی‌یکی (نه هم‌زمان) می‌ده و اولین جوابی که گرفت رو
    برمی‌گردونه. توی ترد جدا اجرا می‌شه تا حلقه‌ی اصلی و پاسخ‌های آماده (سلام/دکمه‌ها/دستورها)
    هیچ‌وقت پشت این معطل نمونن."""
    user = get_user(memory, chat_id)

    # پیام کاربر رو موقتاً به تاریخچه اضافه می‌کنیم تا مدل‌ها کانتکست کامل رو ببینن،
    # ولی تا وقتی کاربر تایید نکرده، این پیام+پاسخ به‌صورت دائم ذخیره نمی‌شه (در pending می‌مونه).
    history = list(user["history"].get(mode_key, []))
    history.append({"role": "user", "content": text})

    # برای «گسترش کسب‌وکار»، علاوه بر تحلیل خودکار روزانه، وقتی خودِ کاربر مستقیم چت
    # می‌کنه هم باید از جست‌وجوی واقعی وب استفاده بشه (نه فقط حدس مدل). چند تا سرچ بر
    # پایه‌ی همون متنی که کاربر فرستاده انجام می‌دیم و به‌عنوان یه پیام سیستمی اضافه
    # به مدل‌ها می‌دیم.
    extra_instruction = None
    if mode_key == "business_growth":
        city = user["business_daily"].get("city", "کاشان")
        queries = [text.strip()[:150], f"{city} {text.strip()[:80]}"]
        blocks = []
        for q in queries:
            snippets = web_search_snippets(q, max_results=3)
            if snippets:
                blocks.append(f"جست‌وجو: «{q}»\n" + "\n".join(snippets))
        if blocks:
            extra_instruction = "نتایج جست‌وجوی واقعی وب:\n\n" + "\n\n".join(blocks)

    with TypingIndicator(chat_id):
        try:
            reply = ask_ai_best(MODES[mode_key]["system_prompt"], history, extra_instruction=extra_instruction)
            error = None
        except Exception as e:
            reply = None
            error = e
            print("Error:", e)

    if reply is None:
        send_ai_error(chat_id, error)
        return

    user["pending"] = {
        "mode": mode_key,
        "user_text": text,
        "final": reply,
        "attempts": 1,
    }
    send_message(chat_id, with_backup_ideas(mode_key, reply), reply_markup=feedback_keyboard())
    save_memory(memory)


def handle_callback(memory, callback_query):
    message = callback_query.get("message", {}) or {}
    chat_id = str(message.get("chat", {}).get("id"))
    message_id = message.get("message_id")
    data = callback_query.get("data", "")

    if not chat_id:
        answer_callback(callback_query.get("id"))
        return

    if data.startswith("mode:"):
        answer_callback(callback_query.get("id"))
        mode_key = data.split(":", 1)[1]
        if mode_key not in MODES:
            return
        user = get_user(memory, chat_id)
        user["mode"] = mode_key
        send_message(chat_id, f"✅ حالت فعال شد: {MODES[mode_key]['title']}\n\n{MODES[mode_key]['help']}")
        return

    if data.startswith("fb:"):
        handle_feedback_callback(memory, callback_query, chat_id, message_id, data)
        return

    answer_callback(callback_query.get("id"))


def handle_feedback_callback(memory, callback_query, chat_id, message_id, data):
    user = get_user(memory, chat_id)
    pending = user.get("pending")

    if not pending or pending.get("mode") not in MODES:
        answer_callback(callback_query.get("id"), "چیزی برای این دکمه پیدا نشد.")
        return

    mode_key = pending["mode"]

    if data == "fb:approve":
        answer_callback(callback_query.get("id"), "ثبت شد ✅")
        if message_id:
            edit_message_reply_markup(chat_id, message_id, None)
        history = user["history"].setdefault(mode_key, [])
        history.append({"role": "user", "content": pending["user_text"]})
        history.append({"role": "assistant", "content": pending["final"]})
        user["history"][mode_key] = history[-10:]
        user["pending"] = None
        return

    if data == "fb:improve":
        if pending.get("attempts", 1) >= MAX_IMPROVE_ATTEMPTS:
            answer_callback(callback_query.get("id"), "به سقف تلاش‌ها رسیدیم.")
            send_message(
                chat_id,
                "چند بار پشت سر هم نسخه‌ی بهتر ساختم؛ اگه بازم راضی نیستی، دقیق‌تر بگو چی رو "
                "می‌خوای عوض کنم تا رو همون تمرکز کنم.",
            )
            return

        answer_callback(callback_query.get("id"), "دارم نسخه‌ی بهتر می‌سازم...")
        if message_id:
            edit_message_reply_markup(chat_id, message_id, None)

        # این هم مثل مسیر اصلی چت، توی ترد جدا اجرا می‌شه تا حلقه‌ی اصلی و بقیه‌ی
        # پیام‌های ساده (سلام/دکمه‌ها) پشت این تماس با هوش مصنوعی گیر نکنن.
        AI_EXECUTOR.submit(run_safely, chat_id, run_ai_improve_task, memory, chat_id, mode_key)
        return

    answer_callback(callback_query.get("id"))


def run_ai_improve_task(memory, chat_id, mode_key):
    """نسخه‌ی 'بهترش کن' رو توی ترد جدا می‌سازه، بدون قفل‌کردن حلقه‌ی اصلی."""
    user = get_user(memory, chat_id)
    pending = user.get("pending")
    if not pending or pending.get("mode") != mode_key:
        return

    history = list(user["history"].get(mode_key, []))
    history.append({"role": "user", "content": pending["user_text"]})

    extra_instruction = (
        "توجه: نسخه‌ی قبلی‌ای که به کاربر داده شده بود، تایید نشده و کاربر گفته خوب نبوده. "
        "این نسخه‌ی قبلی رو ببین:\n\n"
        f"{pending['final']}\n\n"
        "حالا یک نسخه‌ی بهتر، کامل‌تر و دقیق‌تر از قبلی بساز. مهم: کیفیت نسخه‌ی جدید حتی در "
        "بهترین حالت هم نباید از نسخه‌ی قبلی یا از بهترین پاسخ‌های ممکن پایین‌تر باشه؛ فقط باید "
        "بهتر یا حداقل هم‌سطح و کامل‌تر باشه."
    )

    with TypingIndicator(chat_id):
        try:
            new_reply = ask_ai_best(MODES[mode_key]["system_prompt"], history, extra_instruction=extra_instruction)
            error = None
        except Exception as e:
            new_reply = None
            error = e
            print("Improve error:", e)

    if new_reply is None:
        send_ai_error(chat_id, error)
        return

    pending["final"] = new_reply
    pending["attempts"] = pending.get("attempts", 1) + 1
    user["pending"] = pending
    send_message(chat_id, with_backup_ideas(mode_key, new_reply), reply_markup=feedback_keyboard())
    save_memory(memory)


def process_update(memory, update):
    if "message" in update:
        handle_message(memory, update["message"])
    elif "callback_query" in update:
        handle_callback(memory, update["callback_query"])


# ---------------------------------------------------------
# نسخه‌ی وب‌اپ (webhook) به‌جای polling
# ---------------------------------------------------------
# چرا این تغییر: طبق مستندات خودِ PythonAnywhere، محدودیت «۱۰۰ ثانیه CPU در روز» فقط
# شامل کنسول‌ها و scheduled task هاست، نه وب‌اپ‌ها. با تبدیل ربات از یک اسکریپت
# polling همیشه-در-حال-اجرا (که مدام getUpdates می‌زنه و کل روز CPU مصرف می‌کنه) به
# یک وب‌اپ که فقط وقتی تلگرام خودش یه پیام جدید رو با POST به آدرس webhook می‌فرسته
# بیدار می‌شه، این محدودیت دیگه اصلاً به ربات نمی‌خوره.
from flask import Flask, request

MEMORY = load_memory()

# آدرس webhook شامل خودِ توکن ربات است تا هرکسی نتونه با حدس زدن آدرس، آپدیت جعلی
# برای ربات بفرسته (فقط کسی که توکن رو داره می‌تونه این آدرس رو بسازه).
WEBHOOK_PATH = f"/webhook/{BOT_TOKEN}"

app = Flask(__name__)


@app.route(WEBHOOK_PATH, methods=["POST"])
def telegram_webhook():
    """تلگرام هر آپدیت جدید رو با یه POST به همین آدرس می‌فرسته. پردازش واقعی (که ممکنه
    شامل تماس‌های کند با هوش مصنوعی باشه) بلافاصله به AI_EXECUTOR سپرده می‌شه تا جواب
    HTTP فوری برگرده؛ این‌طوری نه تلگرام منتظر می‌مونه، نه به تایم‌اوت وب‌اپ می‌خوریم."""
    update = request.get_json(silent=True, force=True) or {}

    def _process():
        try:
            process_update(MEMORY, update)
            save_memory(MEMORY)
        except Exception as e:
            print("Webhook processing error:", e)

    AI_EXECUTOR.submit(_process)
    return "OK", 200


@app.route("/", methods=["GET"])
def health_check():
    """یه صفحه‌ی خیلی ساده فقط برای این‌که با باز کردنش تو مرورگر مطمئن بشی وب‌اپ بالاست."""
    return "ربات روشنه ✅", 200


@app.route("/setup_webhook", methods=["GET"])
def setup_webhook():
    """یک‌بار (فقط همون اول‌بار، یا هر وقت آدرس وب‌اپ عوض شد) این آدرس رو تو مرورگر باز
    کن تا تلگرام بفهمه آپدیت‌های ربات رو باید به همین وب‌اپ بفرسته، نه اینکه منتظر
    getUpdates بمونه."""
    webhook_url = request.url_root.rstrip("/") + WEBHOOK_PATH
    resp = HTTP.get(f"{TELEGRAM_URL}/setWebhook", params={"url": webhook_url}, timeout=20)
    return resp.text, 200


# ---------------------------------------------------------
# جایگزین حلقه‌ی قدیمیِ polling برای کارهای دوره‌ای (یادآوری‌ها، بررسی شارژ مجدد فلو،
# تحلیل خودکار روزانه‌ی پروژه/کسب‌وکار) — قبلاً این کارها هر ۳۰ ثانیه (یک دور
# getUpdates) اجرا می‌شدن. چون اکانت‌های رایگان جدید PythonAnywhere دیگه scheduled
# task رایگان نمی‌دن، این کارها با یه ترد پس‌زمینه‌ی همیشه-در-حال-اجرا، دقیقاً داخل
# همین پروسه‌ی وب‌اپ، تکرار می‌شن؛ چون جزو خودِ وب‌اپه، مشمول محدودیت CPU-seconds
# کنسول/scheduled task نمی‌شه.
# ---------------------------------------------------------
PERIODIC_CHECK_INTERVAL_SECONDS = 60


def _periodic_background_loop():
    while True:
        try:
            check_reminders(MEMORY)
            check_flow_refills(MEMORY)
            check_daily_project_analysis(MEMORY)
            check_daily_business_analysis(MEMORY)
            save_memory(MEMORY)
        except Exception as e:
            print("Periodic check error:", e)
        time.sleep(PERIODIC_CHECK_INTERVAL_SECONDS)


_periodic_thread = threading.Thread(target=_periodic_background_loop, daemon=True)
_periodic_thread.start()


# روی Render، دستور اجرا خودِ همین بلوک رو صدا می‌زنه (نه WSGI جدا مثل PythonAnywhere)،
# و پورتی که باید روش گوش بدیم رو Render از طریق متغیر محیطی PORT بهمون می‌ده (هر بار
# ممکنه فرق کنه)؛ برای همین پورت رو هاردکد نمی‌کنیم.
if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    app.run(host="0.0.0.0", port=port)

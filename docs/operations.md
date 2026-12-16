# التشغيل والنشر — SAAS BY OCTORIN

## ما جُرِّب فعلياً وما لم يُجرَّب
| البند | الحالة |
|-------|--------|
| PostgreSQL 16 + الهجرات + الاختبارات | ✅ مُشغَّل |
| `ops/backup.sh` و `ops/restore-verify.sh` | ✅ مُشغَّلان (تشفير، sha256، فشل مع عبارة خاطئة أو ملف معبوث به، تنظيف قاعدة المسح) |
| `backend/Dockerfile` و `ops/docker-compose.yml` و `ops/Caddyfile` | ❌ مكتوبة فقط — لا Docker في بيئة التطوير |
| TLS/نطاق/مراقبة/تنبيه في الإنتاج | ❌ غير مُعدَّة |

## البيئات
Dev / Staging / Prod منفصلة: قاعدة بيانات وأسرار ونطاق لكلٍ منها. لا تشارك أي سرّ بين بيئتين. ملء `ops/.env.example` بقيم من `openssl rand -base64 48`.

## الهجرات والمسؤول الأول
```
cd backend && npm ci && npm run migrate
PLATFORM_ADMIN_EMAIL=... PLATFORM_ADMIN_PASSWORD=... npm run create-platform-admin
npm start
```
(كلمة المرور لا تحتوي اسم المستخدم؛ تُدخل عبر البيئة ولا تُحفظ في الشيفرة.) تسجيل أول دخول يفرض تسجيل MFA.

## الـ PDF
يتطلب Chromium: `CHROMIUM_PATH=/path/to/chromium`. الخط Noto Naskh مضمَّن.

## النسخ الاحتياطي والاستعادة
```
BACKUP_PASSPHRASE=... OWNER_DATABASE_URL=postgres://... ops/backup.sh
BACKUP_PASSPHRASE=... OWNER_DATABASE_URL=... SOURCE_DATABASE_URL=... ops/restore-verify.sh <ملف .dump.enc>
```
احفظ العبارة خارج مكان النسخ. نفّذ `restore-verify.sh` دورياً — النسخة غير المُختبَرة ليست نسخة. تسجيل النتيجة في `POST /platform/ops/backups` يدوي حالياً (السكربت يطبع JSON جاهزاً).

## نهاية العلاقة مع العميل
`GET /v1/export` (صلاحية `export.data`) يصدّر بيانات المصنع JSON؛ ثم تعطيل الترخيص من البوابة. الحجم الكبير يحتاج تصديراً مجزَّأً (غير منفّذ).

## الاستضافة
المقارنة في `docs/adr/ADR-0004-hosting.md` نظرية وغير مقيسة؛ يُقرَّر المزوّد بعد قياس زمن الاستجابة من العراق.

## نسخة المتصفح من تطبيق المعمل (Web / PWA)

نفس تطبيق Flutter يُبنى للويب ويُقدَّم من الخادم نفسه تحت المسار `/app/` (نفس الأصل، فلا حاجة لإعداد CORS).

```bash
cd mobile
flutter build web --release --no-web-resources-cdn --base-href /app/
# ثم شغّل الخادم ومرّر مجلد الناتج:
WEB_APP_DIR=/path/to/mobile/build/web node dist/server.js
```

- عنوان الـ API في المتصفح يؤخذ تلقائياً من `Uri.base.origin` ما لم يُحدَّد `API_BASE_URL`.
- الخطوط العربية (Noto Naskh) مضمّنة في الحزمة ولا تُحمَّل من شبكة خارجية.
- الغرض من `--no-web-resources-cdn` ألا يعتمد التطبيق على CDN خارجي.

### الحدود الصادقة لنسخة المتصفح
- لا توجد قراءة OCR لشاشة الميزان من الكاميرا في المتصفح: يُدخَل الوزن يدوياً مع تسجيل السبب.
- الكاميرا عبر منتقي الملفات/الكاميرا في المتصفح، والنطق الصوتي حسب دعم المتصفح.
- التخزين دون اتصال في المتصفح (`localStorage` مشفّر AES-256-GCM) أضعف من تخزين الجوال لأن المفتاح يعيش في المتصفح نفسه؛ استخدم أجهزة مُدارة للأعمال الحساسة.
- اختُبر في Chromium دون واجهة (تسجيل دخول + رمز ثنائي + مزامنة). لم يُختبر في Safari/Firefox.

# تشغيل النظام على خادم (نسخة الويب + الخادم)

> ملاحظة صريحة: ملفات Docker/Caddy مكتوبة لكنها **لم تُشغَّل في بيئة التطوير** (لا يوجد Docker هناك). جرّبوها أولاً على خادم تجريبي.

**المتطلبات:** خادم Linux عليه Docker + Docker Compose، ونطاق (دومين) يشير إلى الخادم، والمنفذان 80 و443 مفتوحان.

1. انسخ المجلد كاملاً إلى الخادم.
2. `cp ops/.env.example ops/.env` ثم املأ **كل** القيم بأسرار قوية (لا تضع كلمات سر في أي مكان آخر).
3. ضع في `ops/.env` قيمة `API_HOST` = النطاق، مثل `app.example.com`.
4. نسخة الويب جاهزة مسبقاً داخل `mobile/build/web` في هذه الحزمة (أو أعد بناءها بـ `ops/build-web.sh`).
5. `docker compose -f ops/docker-compose.yml --env-file ops/.env up -d --build`
6. افتح: `https://<النطاق>/app/` (تطبيق المعمل في المتصفح، ويُثبَّت كتطبيق PWA).
7. إنشاء المعمل ومالكه يتم من بوابة المطوّر (`/platform/...`) بحساب مدير المنصة (`backend/src/scripts/create-platform-admin.ts`).
8. تهيئة «معمل الأمير للتدوير» بعد إنشائه:
   `cd backend && API_BASE=https://<النطاق> TENANT=<رمز المعمل> OWNER_USER=<المالك> OWNER_PASSWORD=<..> OWNER_TOTP=<رمز> npx tsx src/scripts/setup-ameer.ts`
   (يضبط الشعار والأدوار والمواد والمخزن والصندوق وخصم 5% ورقم واتساب المالك).

تطبيق الأندرويد: يُبنى بعنوان الخادم `--dart-define=API_BASE_URL=https://<النطاق>`.

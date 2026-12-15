# دليل المطوّر — SAAS BY OCTORIN

## التشغيل المحلي
```
service postgresql start        # PG 16
cd backend && npm ci && npm run migrate && npm test   # 163 اختباراً
npm run typecheck
cd ../web && npm ci && npm run dev    # index.html (المالك) و portal.html (المطوّر)
cd ../mobile && flutter pub get && flutter analyze && flutter test   # 35 اختباراً (+1 حيّ يُتخطّى بدون LIVE_FILE)
flutter build apk --debug --dart-define=API_BASE_URL=http://10.0.2.2:8080
```
e2e للويب: `web/e2e/smoke.mjs` (يتطلب API حياً + Vite + `CHROMIUM_PATH`).

## البنية
- `backend/src/core`: `http.ts` (`tenantRoute`، تدقيق الدعم)، `platform.ts` (`platformRoute`، مصفوفة الصلاحيات).
- `backend/src/domain`: منطق نقي (أرقام عربية، تفسير الصوت).
- `backend/src/routes`: مسار لكل مجال. `backend/migrations`: 001–010، متسلسلة.
- ملفات الاختبار تعمل بالتوازي على قاعدة واحدة → احصر العدّادات بـ `tenant_id`.

## قواعد لا تُكسر
1. لا قيد محاسبي إلا عبر `postEntry`.
2. المستأجر من الرمز فقط. جدول جديد: `tenant_id` + RLS + FORCE + سياسة.
3. المزامنة: كل عملية بـ `opId` فريد؛ إعادة المعرّف بحمولة مختلفة ← 422.
4. أسعار الاشتراك بيانات قابلة للتعديل، لا ثوابت.
5. لا تضف مفاتيح/أسرار للمستودع.

## واجهات رئيسية
`/v1/*` تطبيق المصنع والمالك · `/v1/sync/push|pull` · `/v1/voice/*` · `/platform/*` بوابة المطوّر · `/v1/support/grants/:id/approve`.

## اختبار التطبيق ضد الخادم الحقيقي
```
cd backend && NODE_ENV=test DB_NAME=octorin_test OWNER_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/octorin_test \
  CHROMIUM_PATH=/path/chromium npx tsx test/live-server.ts 18080 /tmp/live.json &
cd ../mobile && LIVE_FILE=/tmp/live.json flutter test test/live_test.dart
```
يشغّل `HttpApiClient` الحقيقي + محرك المزامنة: تفعيل MFA، مزامنة، مشتريات، وزن، استلام، بيع، إنتاج، PDF، كشف حساب. (يعيد إنشاء قاعدة `octorin_test`.)

## هيكل التطبيق (`mobile/lib`)
`core/` عميل HTTP وحالة التطبيق · `sync/` قاعدة محلية مشفّرة ومحرك المزامنة · `platform/` واجهات الكاميرا/OCR/الكلام/الشبكة (تنفيذ حقيقي في `real_services.dart` ومحاكيات في الاختبارات) · `ui/` الشاشات. قاعدة: أي شاشة تحتاج الخادم تمرّ عبر `guarded()` (رسالة صريحة عند انقطاع الشبكة، لا حفظ صامت).
بناء: `flutter build apk --release --dart-define=API_BASE_URL=https://...` (قواعد R8 في `android/app/proguard-rules.pro`؛ وقّع بمفتاحك قبل النشر).

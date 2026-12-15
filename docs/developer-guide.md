# دليل المطوّر — SAAS BY OCTORIN

## التشغيل المحلي
```
service postgresql start        # PG 16
cd backend && npm ci && npm run migrate && npm test   # 163 اختباراً
npm run typecheck
cd ../web && npm ci && npm run dev    # index.html (المالك) و portal.html (المطوّر)
cd ../mobile && flutter pub get && flutter analyze && flutter test   # 20 اختباراً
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

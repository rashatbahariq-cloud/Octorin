# النسخ الاحتياطي والاستعادة — Backup & Restore

## ما الذي يُنسخ
قاعدة بيانات PostgreSQL كاملة (القيود، سجل التدقيق، المحافظ، المستخدمون…). مفتاح تشفير المرفقات `ATTACHMENT_KEY` **يُحفظ بشكل منفصل** (بدونه لا تُقرأ صور العدادات المخزنة).

## النسخ (`scripts/backup.sh`)
```bash
DATABASE_URL=postgres://fuel_app@db:5432/fuel \
BACKUP_DIR=/var/backups/fuel BACKUP_RETENTION_DAYS=35 \
BACKUP_PASSPHRASE='…'   `# اختياري: تشفير AES-256` \
scripts/backup.sh
```
- نسخة منطقية متسقة (`pg_dump` بصيغة custom داخل معاملة واحدة)، اسم الملف فريد لكل تشغيل، ملف `.sha256` بجانبه.
- الاحتفاظ: تُحذف فقط ملفات `fuel-*.dump*` الأقدم من المدة داخل مجلد النسخ.
- الجدولة (cron): `15 2 * * * /opt/fuel/scripts/backup.sh >> /var/log/fuel-backup.log 2>&1`
- **انسخ المجلد خارج الخادم** (موقع ثانٍ / تخزين سحابي مشفّر). نسخة على نفس الجهاز ليست نسخة احتياطية.

## الاستعادة (`scripts/restore.sh`)
```bash
createdb fuel_restore
TARGET_DATABASE_URL=postgres://fuel_app@db:5432/fuel_restore \
BACKUP_PASSPHRASE='…' scripts/restore.sh /var/backups/fuel/fuel-20261205T205449Z-5625.dump.enc
```
السكربت: (1) يتحقق من البصمة `sha256`، (2) يرفض الاستعادة إلى قاعدة غير فارغة، (3) يفك التشفير، (4) يستعيد، (5) **يتحقق من سلسلة سجل التدقيق** ويطبع `{ ok: true, checked: N }`.
لا تستعد فوق قاعدة الإنتاج الحية: استعد إلى قاعدة جديدة ثم بدّل `DATABASE_URL`.

## تمرين الاستعادة (نُفِّذ فعلاً على PostgreSQL 16)
| الحالة | النتيجة |
|---|---|
| نسخة عادية → استعادة | ✔ بصمة سليمة، 47 جدولاً، سلسلة التدقيق سليمة (78 سجلاً) |
| نسخة مشفّرة + كلمة المرور الصحيحة | ✔ استعادة وتحقق |
| كلمة مرور خاطئة | ✔ رُفضت (`bad decrypt`) |
| ملف معدَّل (بايت واحد) | ✔ كُشف قبل الاستعادة: `CHECKSUM MISMATCH` |
| استعادة إلى قاعدة غير فارغة | ✔ رُفضت |
| تشغيلان في الثانية نفسها | ✔ أُصلح خلل (تصادم الأسماء) وأصبح الاسم يتضمن رقم العملية |

**يُنصح بتمرين استعادة شهري** وتسجيل نتيجته. أهداف مقترحة (تحتاج قراراً): RPO ≤ 24 ساعة بالنسخ اليومي — يمكن خفضه بأرشفة WAL (غير مُفعَّلة هنا).

## English summary
`scripts/backup.sh` makes a consistent, optionally encrypted `pg_dump` with a checksum; `scripts/restore.sh` verifies the checksum, refuses non-empty targets, restores, then verifies the audit hash chain. Restore into a new database, never over production. Keep `ATTACHMENT_KEY` backed up separately. Point-in-time recovery (WAL archiving) is not configured.

import type { Db } from '../db.ts';
import { audit, type Ctx } from '../audit.ts';
import { E } from '../errors.ts';
import type { AuthUser } from './auth.ts';
import { CONTRACT_DEFAULTS } from '../contract-defaults.ts';
import { logoDataUri } from '../branding.ts';

const ctxOf = (u: AuthUser): Ctx => ({ userId: u.id, roles: u.roles, deviceUid: u.deviceUid ?? undefined });
const MAX_BODY = 200_000;

/** Insert the default drafts on first start (idempotent; never overwrites an edited contract). */
export async function ensureContractDefaults(db: Db) {
  await db.tx(async (t) => { for (const r of (await t.query<any>('SELECT code FROM roles ORDER BY code')).rows) await ensureRoleContract(t, r.code); });
  for (const [code, d] of Object.entries(CONTRACT_DEFAULTS)) {
    await db.tx(async (t) => {
      const r = await t.query(`INSERT INTO contract_templates (code,title_ar,title_en,body,version) VALUES ($1,$2,$3,$4,1) ON CONFLICT (code) DO NOTHING`, [code, d.titleAr, d.titleEn, d.body]);
      if (r.rowCount) await t.query(`INSERT INTO contract_template_versions (code,version,title_ar,title_en,body,note) VALUES ($1,1,$2,$3,$4,'default draft')`, [code, d.titleAr, d.titleEn, d.body]);
    });
  }
}

type Q = { query: Db['query'] };
/** Role agreement drafted from the role's current name, duties and permissions. Admins then edit the text freely. */
export async function buildRoleContract(q: Q, roleCode: string) {
  const r = (await q.query<any>('SELECT id, code, name_ar, name_en, app, duties_ar, duties_en FROM roles WHERE code=$1', [roleCode])).rows[0];
  if (!r) throw E(404, 'ROLE_NOT_FOUND');
  const perms = (await q.query<any>('SELECT p.code, p.description FROM role_permissions rp JOIN permissions p ON p.code=rp.permission WHERE rp.role_id=$1 ORDER BY p.code', [r.id])).rows;
  const permLines = perms.length ? perms.map((p: any) => `- \`${p.code}\` — ${p.description}`).join('\n') : '- `[●]`';
  const driver = r.app === 'driver';
  const titleAr = `تعهد ومسؤوليات وظيفية — ${r.name_ar}`, titleEn = `Role Undertaking & Responsibilities — ${r.name_en}`;
  const body = `# ${titleAr}
## ${titleEn}

> **تنبيه مهم:** هذه **مسودة قالب** وليست مشورة قانونية. كل ما بين \`[●]\` لم يُعتمد بعد وتملؤه الإدارة. تُراجَع قانونياً قبل التوقيع. اسم الشركة يبقى: **المرساة الذهبية للتجارة العامة – UN**.

**رقم الوثيقة:** \`[●]\` **التاريخ:** \`[●]\` **المكان:** \`[●]\`

## 1. الأطراف
1. **الشركة:** المرساة الذهبية للتجارة العامة – UN — الممثل: \`[●]\` (الصفة: \`[●]\`).
2. **${driver ? 'السائق' : 'الموظف'}:** \`[الاسم الكامل]\` — الرقم الوظيفي/الهوية: \`[●]\` — الهاتف: \`[●]\` — الدور في النظام: **${r.name_ar}** (\`${r.code}\`)${driver ? '' : ' — الموقع/المحطة/المحافظة: \`[●]\`'}.

## 2. المسؤوليات المناطة بالدور
${r.duties_ar?.trim() ? r.duties_ar.trim() : driver
  ? '- قيادة المركبة المخوَّلة له فقط والتعبئة بالنوع والكمية المفوَّضة.\n- تأكيد عملية التعبئة بعد التحقق من المركبة والكمية فقط، وعدم تأكيد عملية لم تتم.\n- الاعتراض على أي عملية غير صحيحة عبر التطبيق.'
  : '- `[تُكتب مسؤوليات الدور هنا، أو تُملأ من شاشة الصلاحيات ← الدور ← المسؤوليات]`'}

## 3. الصلاحيات الممنوحة في النظام
تُمنح هذه الصلاحيات على قدر الحاجة الوظيفية، وتُعدَّل بقرار الإدارة، ويُسجَّل كل تعديل في سجل التدقيق:
${permLines}

## 4. التعهدات
4.1 استخدام الحساب **شخصياً** وعدم مشاركة اسم المستخدم أو كلمة المرور أو رمز التحقق (OTP) مع أي شخص، وتغيير كلمة المرور المؤقتة فوراً.
4.2 الالتزام بـ**فصل المهام**: لا يعتمد الشخص عملية أنشأها بنفسه، ولا يحاول تجاوز الضوابط.
4.3 إبلاغ الإدارة فوراً عند فقد الهاتف/الجهاز أو الاشتباه باختراق الحساب ليُلغى الجهاز.
4.4 إدخال البيانات بدقة وبالقراءات الفعلية، وعدم تعديل أو إخفاء أي سجل. يُصحَّح الخطأ بقيد عكسي موثّق لا بالتعديل.
4.5 في حال انقطاع الإنترنت: العمل بالتصاريح دون اتصال الصادرة رسمياً وضمن حدودها فقط.
4.6 سرّية بيانات الشركة والسائقين والمركبات والأسعار، واستعمالها للتشغيل فقط.

## 5. الرقابة
يعمل النظام بقواعد تنبيه ومراجعة. **التنبيه إشارة للمراجعة وليس اتهاماً**. يتعاون ${driver ? 'السائق' : 'الموظف'} في المراجعة ويقدّم ما يلزم خلال \`[●]\` أيام.

## 6. الإخلال والجزاءات
أمثلة الإخلال الجسيم: مشاركة الحساب، التلاعب بالقراءات أو الصور، تأكيد عملية لم تتم، تجاوز الصلاحيات. الجزاءات: \`[تنبيه / إيقاف مؤقت / فسخ / إجراء قانوني]\` وفق \`[●]\`.

## 7. الإنهاء
عند انتهاء العمل أو الإيقاف يُعطَّل الحساب والأجهزة فوراً، وتُسلَّم أي عهد/بيانات، وتبقى التزامات السرّية سارية \`[●]\`.

## 8. القانون وحل النزاعات
القانون: \`[●]\`. التسوية الودية أولاً ثم \`[الجهة المختصة]\`. تُعتمد النسخة العربية عند الاختلاف.

## 9. التوقيع
| الشركة | ${driver ? 'السائق' : 'الموظف'} |
|---|---|
| الاسم: \`[●]\` | الاسم: \`[●]\` |
| الصفة: \`[●]\` | الدور: ${r.name_ar} |
| التوقيع والختم: | التوقيع: |
| التاريخ: | التاريخ: |
`;
  return { titleAr, titleEn, body };
}

async function ensureRoleContract(q: Q, code: string) {
  if ((await q.query('SELECT 1 FROM contract_templates WHERE code=$1', ['role_' + code])).rowCount) return;
  const c = await buildRoleContract(q, code);
  await q.query(`INSERT INTO contract_templates (code,title_ar,title_en,body,version) VALUES ($1,$2,$3,$4,1)`, ['role_' + code, c.titleAr, c.titleEn, c.body]);
  await q.query(`INSERT INTO contract_template_versions (code,version,title_ar,title_en,body,note) VALUES ($1,1,$2,$3,$4,'default draft')`, ['role_' + code, c.titleAr, c.titleEn, c.body]);
}
export const ensureRoleContractFor = ensureRoleContract;

export async function listContracts(db: Db) {
  return (await db.query<any>(`SELECT c.code, c.title_ar, c.title_en, c.version, c.updated_at, u.full_name updated_by, length(c.body) size,
    (length(c.body) - length(replace(c.body,'[●]',''))) / 3 AS placeholders FROM contract_templates c LEFT JOIN users u ON u.id=c.updated_by ORDER BY c.code`)).rows;
}

export async function getContract(db: Db, code: string) {
  const c = (await db.query<any>(`SELECT code,title_ar,title_en,body,version,updated_at FROM contract_templates WHERE code=$1`, [code])).rows[0];
  if (!c) throw E(404, 'CONTRACT_NOT_FOUND');
  const versions = (await db.query<any>(`SELECT v.version, v.title_ar, v.title_en, v.body, v.note, v.edited_at, u.full_name edited_by FROM contract_template_versions v LEFT JOIN users u ON u.id=v.edited_by WHERE v.code=$1 ORDER BY v.version DESC LIMIT 30`, [code])).rows;
  return { ...c, versions };
}

export async function saveContract(db: Db, u: AuthUser, code: string, i: { titleAr: string; titleEn: string; body: string; note?: string; baseVersion?: number }) {
  if (!i.body.trim()) throw E(400, 'VALIDATION', 'body is empty');
  if (i.body.length > MAX_BODY) throw E(400, 'VALIDATION', 'body too large');
  return db.tx(async (t) => {
    const cur = (await t.query<any>(`SELECT version, body FROM contract_templates WHERE code=$1 FOR UPDATE`, [code])).rows[0];
    if (!cur) throw E(404, 'CONTRACT_NOT_FOUND');
    if (i.baseVersion != null && i.baseVersion !== cur.version) throw E(409, 'CONTRACT_CHANGED', 'The contract was changed by someone else. Reload before saving.');
    const v = cur.version + 1;
    await t.query(`UPDATE contract_templates SET title_ar=$2,title_en=$3,body=$4,version=$5,updated_by=$6,updated_at=now() WHERE code=$1`, [code, i.titleAr, i.titleEn, i.body, v, u.id]);
    await t.query(`INSERT INTO contract_template_versions (code,version,title_ar,title_en,body,note,edited_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [code, v, i.titleAr, i.titleEn, i.body, i.note ?? null, u.id]);
    await audit(t, ctxOf(u), 'contract.update', 'contract', code, { version: v, chars: i.body.length, note: i.note ?? null });
    return { ok: true, version: v };
  });
}

export async function resetContract(db: Db, u: AuthUser, code: string) {
  const d = code.startsWith('role_') ? await buildRoleContract(db, code.slice(5)).then((c) => ({ titleAr: c.titleAr, titleEn: c.titleEn, body: c.body })).catch(() => undefined) : CONTRACT_DEFAULTS[code];
  if (!d) throw E(404, 'CONTRACT_NOT_FOUND');
  return saveContract(db, u, code, { titleAr: d.titleAr, titleEn: d.titleEn, body: d.body, note: 'reset to default draft' });
}

// ───────────── printable HTML (self-contained: logo embedded as data URI) ─────────────
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const inline = (s: string) => esc(s)
  .replace(/`([^`]+)`/g, (_m, x) => (x.includes('●') ? `<span class="ph">${x}</span>` : `<code>${x}</code>`))
  .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');

/** Small, safe Markdown subset used by the contract drafts: headings, quotes, lists, tables, bold, code. */
export function renderMd(md: string): string {
  const lines = md.replace(/\r/g, '').split('\n'); const out: string[] = []; let i = 0;
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    const h = /^(#{1,3})\s+(.*)$/.exec(l);
    if (h) { out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); i++; continue; }
    if (l.startsWith('>')) { const q: string[] = []; while (i < lines.length && lines[i].startsWith('>')) q.push(lines[i++].replace(/^>\s?/, '')); out.push(`<blockquote>${inline(q.join(' '))}</blockquote>`); continue; }
    if (l.trim().startsWith('|')) {
      const rows: string[][] = []; while (i < lines.length && lines[i].trim().startsWith('|')) { const c = cells(lines[i++]); if (!c.every((x) => /^:?-{2,}:?$/.test(x))) rows.push(c); }
      const [head, ...body] = rows;
      out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`); continue;
    }
    if (/^\s*[-*]\s+/.test(l)) { const it: string[] = []; while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) it.push(lines[i++].replace(/^\s*[-*]\s+/, '')); out.push(`<ul>${it.map((x) => `<li>${inline(x)}</li>`).join('')}</ul>`); continue; }
    if (/^\s*\d+\.\s+/.test(l)) { const it: string[] = []; while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) it.push(lines[i++].replace(/^\s*\d+\.\s+/, '')); out.push(`<ol>${it.map((x) => `<li>${inline(x)}</li>`).join('')}</ol>`); continue; }
    const p: string[] = []; while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s|>|\||\s*[-*]\s|\s*\d+\.\s)/.test(lines[i])) p.push(lines[i++]);
    out.push(`<p>${p.map(inline).join('<br>')}</p>`);
  }
  return out.join('\n');
}

export function contractToHtml(c: { title_ar: string; title_en: string; body: string; version?: number }, lang: 'ar' | 'en', opts: { draft?: boolean } = {}): string {
  const rtl = lang === 'ar'; const title = rtl ? c.title_ar : c.title_en;
  const logo = logoDataUri();
  return `<!doctype html><html lang="${lang}" dir="${rtl ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>
@page{size:A4;margin:16mm 14mm}*{box-sizing:border-box}
body{font-family:"Segoe UI",Tahoma,Arial,sans-serif;color:#0b1b3a;margin:0;padding:18px;font-size:13px;line-height:1.75;background:#fff}
.page{max-width:820px;margin:0 auto}
.hd{display:flex;align-items:center;gap:16px;border-bottom:3px solid #b8964a;padding-bottom:12px;margin-bottom:18px}
.hd img{width:70px;height:auto;flex:none}.hd .n1{font-weight:800;font-size:17px;color:#0b2a5b}.hd .n2{color:#555;font-size:11px;direction:ltr}
.hd .meta{margin-inline-start:auto;font-size:10px;color:#666;text-align:end}
h1{font-size:19px;color:#0b2a5b;margin:.6em 0 .2em}h2{font-size:15px;color:#0b2a5b;border-bottom:1px solid #d9dde6;padding-bottom:3px;margin:1.3em 0 .4em}h3{font-size:13px;color:#0b2a5b}
blockquote{margin:.8em 0;padding:8px 12px;background:#fbf6e9;border-inline-start:4px solid #b8964a;color:#4a3b10;font-size:12px}
table{border-collapse:collapse;width:100%;margin:.6em 0}th{background:#0b2a5b;color:#fff;padding:6px 8px;text-align:start}td{padding:6px 8px;border:1px solid #cfd5e2;vertical-align:top}
ul,ol{margin:.4em 0;padding-inline-start:1.3em}code{background:#eef1f7;padding:0 4px;border-radius:3px}
.ph{background:#fff1b8;border:1px dashed #b8964a;border-radius:3px;padding:0 4px;font-weight:600}
.draft{color:#a33;font-weight:700}.bar{position:sticky;top:0;background:#0b2a5b;color:#fff;padding:8px 12px;margin:-18px -18px 14px;display:flex;gap:10px;align-items:center}
.bar button{background:#b8964a;border:0;color:#0b1b3a;font-weight:700;padding:6px 14px;border-radius:6px;cursor:pointer}
@media print{.bar{display:none}body{padding:0}}
</style></head><body><div class="bar"><button onclick="window.print()">${rtl ? 'طباعة / حفظ PDF' : 'Print / Save as PDF'}</button><span>${rtl ? 'الحقول الصفراء [●] غير مكتملة بعد' : 'Yellow [●] fields are still to be completed'}</span></div>
<div class="page"><div class="hd">${logo ? `<img src="${logo}" alt="">` : ''}<div><div class="n1" dir="rtl">المرساة الذهبية للتجارة العامة – UN</div><div class="n2">Al Marsaa Al Thahabia General Trading – UN</div></div>
<div class="meta">${opts.draft ? `<span class="draft">${rtl ? 'معاينة غير محفوظة' : 'UNSAVED PREVIEW'}</span>` : `${rtl ? 'الإصدار' : 'Version'} ${esc(c.version ?? '')}`}</div></div>
${renderMd(c.body)}</div></body></html>`;
}

// مولّد النسخة التجريبية لوكالة EEN — ينتج موقعاً ثابتاً ثنائي اللغة في demo/dist
// كل المحتوى تجريبي وموسوم؛ لا أخبار حقيقية.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADMIN_HTML } from './admin.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(ROOT, 'dist');
fs.rmSync(OUT, { recursive: true, force: true });
const write = (f, s) => { const p = path.join(OUT, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
const esc = (s) => String(s).replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));

/* ---------- البيانات التجريبية ---------- */
const NOW = new Date('2026-12-07T10:00:00+03:00');
const SECTIONS = [
  { id: 'iraq', ar: 'العراق', en: 'Iraq', h: 215 },
  { id: 'world', ar: 'عربي ودولي', en: 'Arab & World', h: 200 },
  { id: 'politics', ar: 'السياسة', en: 'Politics', h: 225 },
  { id: 'economy', ar: 'الاقتصاد', en: 'Economy', h: 160 },
  { id: 'sports', ar: 'الرياضة', en: 'Sports', h: 140 },
  { id: 'culture', ar: 'ثقافة ومجتمع', en: 'Culture & Society', h: 275 },
  { id: 'investigations', ar: 'تحقيقات', en: 'Investigations', h: 245 },
  { id: 'opinion', ar: 'مقالات ورأي', en: 'Opinion', h: 35 },
  { id: 'interviews', ar: 'مقابلات', en: 'Interviews', h: 190 },
];
const AUTHORS = [
  { id: 'a1', ar: 'كاتب تجريبي (أ)', en: 'Demo Author A', roleAr: 'مراسل', roleEn: 'Reporter' },
  { id: 'a2', ar: 'كاتب تجريبي (ب)', en: 'Demo Author B', roleAr: 'محرر', roleEn: 'Editor' },
  { id: 'a3', ar: 'كاتب تجريبي (ج)', en: 'Demo Author C', roleAr: 'كاتب رأي', roleEn: 'Columnist' },
];
const PARA = {
  ar: [
    'هذه فقرة تجريبية لعرض تنسيق النص داخل صفحة الخبر: حجم الخط، المسافات بين الأسطر، وعرض العمود المريح للقراءة على الهاتف والحاسوب.',
    'فقرة تجريبية ثانية. في النسخة الفعلية يُدخل المحرر النص من لوحة التحكم، ويُحفظ تلقائياً مع سجل بالإصدارات السابقة.',
    'فقرة تجريبية ثالثة تتبع العنوان الفرعي، وتُظهر كيف يتدفق النص الطويل دون ازدحام بصري.',
    'فقرة تجريبية رابعة. كل ما في هذه الصفحة محتوى للعرض فقط ولا يمثل خبراً أو تصريحاً حقيقياً.',
  ],
  en: [
    'This is a demo paragraph showing article typography: font size, line spacing and a comfortable reading column on mobile and desktop.',
    'A second demo paragraph. In the live product, editors enter text in the CMS, which autosaves and keeps a version history.',
    'A third demo paragraph following the subheading, showing how long copy flows without visual clutter.',
    'A fourth demo paragraph. Everything on this page is display-only content and is not a real report or statement.',
  ],
};
const ARTICLES = [];
SECTIONS.forEach((s, si) => {
  const count = s.id === 'opinion' ? 3 : 2;
  for (let n = 1; n <= count; n++) {
    ARTICLES.push({
      id: `${s.id}-${n}`, sec: s.id, n,
      author: s.id === 'opinion' ? 'a3' : AUTHORS[(si + n) % 2].id,
      date: new Date(NOW.getTime() - (si * 2.5 + n * 1.7 + 0.4) * 3600e3),
      breaking: ['iraq-2', 'economy-1'].includes(`${s.id}-${n}`),
      correction: `${s.id}-${n}` === 'iraq-2',
    });
  }
});
ARTICLES.sort((a, b) => b.date - a.date);
const HERO = ARTICLES.find((a) => a.id === 'iraq-1');
const byId = (id) => ARTICLES.find((a) => a.id === id);
const secOf = (id) => SECTIONS.find((s) => s.id === id);
const authorOf = (id) => AUTHORS.find((a) => a.id === id);
const VIDEOS = [
  { id: 'v1', cat: 'report', len: '03:12' }, { id: 'v2', cat: 'interview', len: '14:40' },
  { id: 'v3', cat: 'field', len: '05:27' }, { id: 'v4', cat: 'bulletin', len: '08:05' },
  { id: 'v5', cat: 'short', len: '00:48' }, { id: 'v6', cat: 'report', len: '04:36' },
];
const VCAT = { report: ['تقارير مصوّرة', 'Video reports'], interview: ['مقابلات', 'Interviews'], field: ['تغطيات ميدانية', 'Field coverage'], bulletin: ['نشرات', 'Bulletins'], short: ['مقاطع قصيرة', 'Shorts'] };

/* ---------- أدوات ---------- */
const rel = (from, to) => path.posix.relative(path.posix.dirname(from), to) || path.posix.basename(to);
const fmt = (lang, d, o) => new Intl.DateTimeFormat(lang === 'ar' ? 'ar-IQ-u-nu-latn' : 'en-GB', { timeZone: 'Asia/Baghdad', ...o }).format(d);
const dt = (lang, d) => `${fmt(lang, d, { dateStyle: 'long' })} · ${fmt(lang, d, { hour: '2-digit', minute: '2-digit', hour12: false })}`;
const hm = (lang, d) => fmt(lang, d, { hour: '2-digit', minute: '2-digit', hour12: false });

function ctx(lang, file) {
  const x = (ar, en) => (lang === 'ar' ? ar : en);
  return {
    lang, file, x,
    dir: lang === 'ar' ? 'rtl' : 'ltr',
    h: (to) => rel(`${lang}/${file}`, `${lang}/${to}`),
    asset: (n) => rel(`${lang}/${file}`, `assets/${n}`),
    root: (to) => rel(`${lang}/${file}`, to),
    sec: (id) => x(secOf(id).ar, secOf(id).en),
    title: (a) => x(`عنوان تجريبي — ${secOf(a.sec).ar} (${a.n})`, `Demo headline — ${secOf(a.sec).en} (${a.n})`),
    sum: () => x('ملخص تحريري تجريبي يوضح كيف يظهر الملخص تحت العنوان.', 'A demo editorial summary showing how the standfirst appears under the headline.'),
    author: (id) => x(authorOf(id).ar, authorOf(id).en),
  };
}
const img = (c, sec, ratio = '4x3', label) =>
  `<div class="ph ph--${ratio}" style="--h:${secOf(sec).h}" role="img" aria-label="${esc(label || c.x('صورة تجريبية', 'Demo image'))}" data-label="${esc(c.x('صورة تجريبية', 'Demo image'))}"></div>`;
const aUrl = (c, a) => c.h(`article/${a.id}.html`);
const sUrl = (c, id) => c.h(`section/${id}.html`);
const timeTag = (c, a, short) => `<time datetime="${a.date.toISOString()}">${short ? hm(c.lang, a.date) : dt(c.lang, a.date)}</time>`;

function card(c, a, o = {}) {
  const { ratio = '4x3', size = 'md', sum = false, kicker = true } = o;
  return `<article class="card">${ratio ? `<a class="media" tabindex="-1" aria-hidden="true" href="${aUrl(c, a)}">${img(c, a.sec, ratio)}</a>` : ''}
${kicker ? `<span class="kicker"><a href="${sUrl(c, a.sec)}">${c.sec(a.sec)}</a></span>` : ''}
<h3 class="h-${size}"><a href="${aUrl(c, a)}">${esc(c.title(a))}</a></h3>${sum ? `<p class="standfirst sm">${esc(c.sum())}</p>` : ''}
<div class="meta">${timeTag(c, a)}</div></article>`;
}
const rowCard = (c, a) => `<article class="card card--row"><div><span class="kicker"><a href="${sUrl(c, a.sec)}">${c.sec(a.sec)}</a></span>
<h3 class="h-sm"><a href="${aUrl(c, a)}">${esc(c.title(a))}</a></h3><div class="meta">${timeTag(c, a)}</div></div>
<a class="media" tabindex="-1" aria-hidden="true" href="${aUrl(c, a)}">${img(c, a.sec, '1x1')}</a></article>`;
const head = (c, title, more) => `<div class="section-head"><h2>${title}</h2>${more ? `<a href="${more}">${c.x('المزيد ›', 'More ›')}</a>` : ''}</div>`;
const inSec = (id) => ARTICLES.filter((a) => a.sec === id);

/* ---------- إطار الصفحة ---------- */
function page(lang, file, o) {
  const c = ctx(lang, file);
  const other = lang === 'ar' ? 'en' : 'ar';
  const otherHref = rel(`${lang}/${file}`, `${other}/${file}`);
  const brk = byId('iraq-2');
  const nav = [
    ['index.html', c.x('الرئيسية', 'Home'), 'home'],
    ...SECTIONS.map((s) => [`section/${s.id}.html`, c.x(s.ar, s.en), s.id]),
    ['tv.html', 'EEN TV', 'tv'],
  ].map(([to, label, key]) => `<a href="${c.h(to)}"${o.nav === key ? ' aria-current="page"' : ''}>${esc(label)}</a>`).join('');
  const body = o.body(c);
  const html = `<!DOCTYPE html>
<html lang="${lang}" dir="${c.dir}" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)} | ${c.x('وكالة EEN', 'EEN Agency')}</title>
<meta name="description" content="${esc(o.desc || c.x('نسخة تجريبية من منصة وكالة EEN الإخبارية.', 'Demo of the EEN Agency news platform.'))}">
<meta name="robots" content="noindex,nofollow">
<link rel="alternate" hreflang="${lang}" href="${path.posix.basename(file)}">
<link rel="alternate" hreflang="${other}" href="${otherHref}">
<meta property="og:title" content="${esc(o.title)}"><meta property="og:type" content="${o.og || 'website'}"><meta property="og:site_name" content="EEN">
<link rel="stylesheet" href="${c.asset('een.css')}">
<link rel="stylesheet" href="${c.asset('site.css')}">
${o.jsonld ? `<script type="application/ld+json">${JSON.stringify(o.jsonld).replace(/</g, '\\u003c')}</script>` : ''}
<script src="${c.asset('site.js')}" defer></script>
${o.head ? o.head(c) : ''}
</head>
<body>
<a class="skip" href="#main">${c.x('تخطَّ إلى المحتوى', 'Skip to content')}</a>
<div class="mock-note">${c.x('نسخة تجريبية — كل الأخبار والصور والأسماء محتوى تجريبي للعرض ولا تمثل وقائع حقيقية.', 'Demo version — all stories, images and names are placeholder content, not real reporting.')}</div>
<div class="topbar"><div class="container"><span>${fmt(lang, NOW, { dateStyle: 'full' })}</span><span>${c.x('نسخة تجريبية', 'Demo')}</span></div></div>
<header class="site-header"><div class="container">
<a class="logo" href="${c.h('index.html')}" aria-label="${c.x('وكالة EEN — الرئيسية', 'EEN Agency — Home')}"><small>${c.x('وكالة', 'Agency')}</small><b>EEN</b></a>
<nav class="nav" aria-label="${c.x('الأقسام', 'Sections')}">${nav}</nav>
<div class="tools">
<a class="btn-icon" href="${c.h('search.html')}" aria-label="${c.x('بحث', 'Search')}">⌕</a>
<a class="btn-icon" href="${otherHref}" hreflang="${other}" lang="${other}" aria-label="${c.x('English version', 'النسخة العربية')}">${c.x('EN', 'عربي')}</a>
<button class="btn-icon" type="button" data-action="theme" aria-label="${c.x('الوضع الليلي', 'Dark mode')}">◐</button>
</div></div></header>
${o.noBreaking ? '' : `<div class="breaking" role="region" aria-label="${c.x('الأخبار العاجلة', 'Breaking news')}"><div class="container"><span class="tag">${c.x('عاجل', 'Breaking')}</span><p><a href="${aUrl(c, brk)}">${esc(c.title(brk))}</a></p></div></div>`}
<main id="main" class="container">${body}</main>
<footer class="footer"><div class="container"><div class="cols">
<div><h3>${c.x('وكالة EEN', 'EEN Agency')}</h3><p>${c.x('نص التعريف الرسمي بالوكالة تعتمده الإدارة.', 'The official agency description is to be approved by management.')}</p></div>
<div><h3>${c.x('الأقسام', 'Sections')}</h3><ul>${SECTIONS.slice(0, 5).map((s) => `<li><a href="${c.h(`section/${s.id}.html`)}">${c.x(s.ar, s.en)}</a></li>`).join('')}</ul></div>
<div><h3>${c.x('المؤسسة', 'Organisation')}</h3><ul><li><a href="${c.h('about.html')}">${c.x('من نحن', 'About')}</a></li><li><a href="${c.h('board.html')}">${c.x('هيئة التحرير', 'Editorial board')}</a></li><li><a href="${c.h('authors.html')}">${c.x('الكتّاب والمراسلون', 'Authors & reporters')}</a></li><li><a href="${c.h('contact.html')}">${c.x('اتصل بنا', 'Contact')}</a></li></ul></div>
<div><h3>${c.x('السياسات', 'Policies')}</h3><ul><li><a href="${c.h('corrections.html')}">${c.x('سياسة النشر والتصحيح', 'Editorial & corrections policy')}</a></li><li><a href="${c.h('privacy.html')}">${c.x('الخصوصية', 'Privacy')}</a></li><li><a href="${c.h('terms.html')}">${c.x('شروط الاستخدام', 'Terms of use')}</a></li><li><a href="${c.h('archive.html')}">${c.x('الأرشيف', 'Archive')}</a></li><li><a href="${c.h('saved.html')}">${c.x('أخباري المحفوظة', 'Saved stories')}</a></li></ul></div>
</div><div class="legal">© ${c.x('وكالة EEN — نسخة تجريبية', 'EEN Agency — demo')}</div></div></footer>
</body></html>`;
  write(`${lang}/${file}`, html);
}

/* ---------- الصفحات ---------- */
function home(lang) {
  page(lang, 'index.html', {
    title: lang === 'ar' ? 'الرئيسية' : 'Home', nav: 'home',
    body: (c) => {
      const side = ARTICLES.filter((a) => a.id !== HERO.id && ['politics-1', 'economy-1', 'world-1'].includes(a.id));
      const most = ['iraq-1', 'economy-1', 'sports-1', 'politics-2', 'world-2'].map(byId);
      return `<section class="hero-grid" aria-label="${c.x('أبرز الأخبار', 'Top stories')}">
<article class="card hero-main"><a class="media" tabindex="-1" aria-hidden="true" href="${aUrl(c, HERO)}">${img(c, HERO.sec, 'hero')}</a>
<span class="kicker"><a href="${sUrl(c, HERO.sec)}">${c.sec(HERO.sec)}</a></span>
<h1 class="h-hero"><a href="${aUrl(c, HERO)}">${esc(c.title(HERO))}</a></h1><p class="standfirst">${esc(c.sum())}</p>
<div class="meta"><a href="${c.h('author/' + HERO.author + '.html')}">${esc(c.author(HERO.author))}</a>${timeTag(c, HERO)}</div></article>
<div class="hero-side">${side.map((a) => card(c, a, { ratio: null, size: 'md' })).join('')}</div></section>
<div class="split section"><section aria-labelledby="l-h">${head(c, `<span id="l-h">${c.x('آخر الأخبار', 'Latest')}</span>`, c.h('latest.html'))}
<ul class="latest">${ARTICLES.slice(0, 7).map((a) => `<li>${timeTag(c, a, true)}<div><h3 class="h-sm"><a href="${aUrl(c, a)}">${esc(c.title(a))}</a></h3><div class="meta"><span>${c.sec(a.sec)}</span></div></div></li>`).join('')}</ul></section>
<aside aria-labelledby="mr-h">${head(c, `<span id="mr-h">${c.x('الأكثر قراءة', 'Most read')}</span>`, c.h('most-read.html'))}
<ol class="most-read">${most.map((a) => `<li><a href="${aUrl(c, a)}">${esc(c.title(a))}</a></li>`).join('')}</ol>
<p class="meta">${c.x('ترتيب تجريبي: يُحتسب من القراءات الفعلية في النسخة النهائية.', 'Demo ordering — computed from real reads in the live product.')}</p></aside></div>
<section class="section">${head(c, c.sec('iraq'), sUrl(c, 'iraq'))}<div class="grid-3">${inSec('iraq').concat(inSec('world').slice(0, 1)).map((a) => card(c, a)).join('')}</div></section>
<section class="section">${head(c, c.sec('world'), sUrl(c, 'world'))}<div class="split"><div>${card(c, inSec('world')[0], { ratio: '16x9', size: 'lg', sum: true })}</div><div class="stack">${inSec('world').slice(1).concat(inSec('interviews').slice(0, 1)).map((a) => rowCard(c, a)).join('')}</div></div></section>
<section class="section"><div class="cols-2"><div>${head(c, c.sec('politics'), sUrl(c, 'politics'))}<div class="stack">${inSec('politics').map((a) => card(c, a, { ratio: '16x9' })).join('')}</div></div>
<div>${head(c, c.sec('economy'), sUrl(c, 'economy'))}<div class="stack">${inSec('economy').map((a) => card(c, a, { ratio: '16x9' })).join('')}</div></div></div></section>
<section class="section">${head(c, c.sec('sports'), sUrl(c, 'sports'))}<div class="grid-3">${inSec('sports').concat(inSec('culture').slice(0, 1)).map((a) => card(c, a)).join('')}</div></section>
<section class="band full"><div class="container">${head(c, c.sec('investigations'), sUrl(c, 'investigations'))}<div class="split">${card(c, inSec('investigations')[0], { ratio: '16x9', size: 'lg', sum: true })}${card(c, inSec('investigations')[1], { ratio: '16x9' })}</div></div></section>
<section class="section">${head(c, c.x('مقالات ورأي', 'Opinion'), sUrl(c, 'opinion'))}<div class="grid-3">${inSec('opinion').map((a) => `<article class="opinion"><div class="avatar" aria-hidden="true"></div><span class="kicker"><a href="${c.h('author/' + a.author + '.html')}">${esc(c.author(a.author))}</a></span><h3 class="h-md"><a href="${aUrl(c, a)}">${esc(c.title(a))}</a></h3></article>`).join('')}</div></section>
<section class="band full tv"><div class="container">${head(c, 'EEN TV', c.h('tv.html'))}<div class="grid-3">${VIDEOS.slice(0, 3).map((v) => vcard(c, v)).join('')}</div></div></section>
<section class="section"><div class="newsletter"><h2 class="h-lg">${c.x('النشرة البريدية', 'Newsletter')}</h2><p class="muted">${c.x('اشتراك اختياري. لا نرسل إلا بموافقتك. تُفعَّل الخدمة عند ربط مزوّد البريد في النسخة النهائية.', 'Optional. We only send with your consent. Enabled once an email provider is connected in the live product.')}</p>
<form class="nl" aria-disabled="true"><label class="sr-only" for="em">${c.x('البريد الإلكتروني', 'Email')}</label><input id="em" type="email" disabled placeholder="${c.x('بريدك الإلكتروني', 'Your email')}"><button class="btn btn--primary" type="button" disabled>${c.x('اشترك', 'Subscribe')}</button></form></div></section>`;
    },
  });
}
function vcard(c, v) {
  const n = VIDEOS.indexOf(v) + 1;
  return `<article class="card"><a class="media" href="${c.h('video/' + v.id + '.html')}"><div class="ph ph--16x9 play" style="--h:${190 + n * 12}" role="img" aria-label="${c.x('مصغّرة فيديو تجريبية', 'Demo video thumbnail')}" data-label="▶ ${v.len}"></div></a>
<span class="kicker">${c.x(VCAT[v.cat][0], VCAT[v.cat][1])}</span><h3 class="h-md"><a href="${c.h('video/' + v.id + '.html')}">${c.x(`فيديو تجريبي (${n})`, `Demo video (${n})`)}</a></h3><div class="meta"><span>${v.len}</span></div></article>`;
}
function listPage(lang, file, title, nav, items, intro) {
  page(lang, file, {
    title, nav, body: (c) => `<header class="page-head"><h1 class="h-hero">${title}</h1>${intro ? `<p class="standfirst">${intro(c)}</p>` : ''}</header><ul class="latest wide">${items.map((a) => `<li>${timeTag(c, a, true)}<div><span class="kicker">${c.sec(a.sec)}</span><h3 class="h-md"><a href="${aUrl(c, a)}">${esc(c.title(a))}</a></h3><p class="muted">${esc(c.sum())}</p></div></li>`).join('')}</ul>`,
  });
}
function sectionPage(lang, s) {
  const items = inSec(s.id);
  page(lang, `section/${s.id}.html`, {
    title: lang === 'ar' ? s.ar : s.en, nav: s.id,
    body: (c) => `<header class="page-head"><span class="kicker">${c.x('قسم', 'Section')}</span><h1 class="h-hero">${c.sec(s.id)}</h1><p class="standfirst">${c.x('صفحة القسم: خبر رئيسي ثم أخبار القسم، وتُدار كلها من لوحة التحكم.', 'Section page: a lead story followed by section stories, all managed from the CMS.')}</p></header>
<div class="split section"><div>${card(c, items[0], { ratio: 'hero', size: 'lg', sum: true })}</div><aside>${head(c, c.x('المزيد في القسم', 'More in section'))}<div class="stack">${items.slice(1).map((a) => rowCard(c, a)).join('') || `<p class="muted">${c.x('لا توجد مواد أخرى.', 'No more items.')}</p>`}</div></aside></div>`,
  });
}
function articlePage(lang, a) {
  const s = secOf(a.sec);
  page(lang, `article/${a.id}.html`, {
    title: ctxTitle(lang, a), nav: a.sec, og: 'article',
    jsonld: { '@context': 'https://schema.org', '@type': 'NewsArticle', headline: ctxTitle(lang, a), datePublished: a.date.toISOString(), dateModified: a.date.toISOString(), inLanguage: lang, articleSection: lang === 'ar' ? s.ar : s.en, author: [{ '@type': 'Person', name: lang === 'ar' ? authorOf(a.author).ar : authorOf(a.author).en }], publisher: { '@type': 'Organization', name: 'EEN' }, isAccessibleForFree: true },
    body: (c) => {
      const au = authorOf(a.author);
      const related = inSec(a.sec).filter((r) => r.id !== a.id).concat(ARTICLES.filter((r) => r.sec !== a.sec)).slice(0, 3);
      const P = PARA[lang];
      return `<nav aria-label="${c.x('مسار التنقل', 'Breadcrumb')}" class="meta crumbs"><a href="${c.h('index.html')}">${c.x('الرئيسية', 'Home')}</a><span>›</span><a href="${sUrl(c, a.sec)}">${c.sec(a.sec)}</a></nav>
<article class="article"><header class="article-head"><span class="kicker"><a href="${sUrl(c, a.sec)}">${c.sec(a.sec)}</a></span>
<h1 class="h-hero">${esc(c.title(a))}</h1><p class="standfirst">${esc(c.sum())}</p>
<div class="byline"><div class="avatar" aria-hidden="true"></div><div><a href="${c.h('author/' + au.id + '.html')}"><strong>${esc(c.author(au.id))}</strong></a>
<div class="meta"><span>${c.x('نُشر', 'Published')}: ${dt(lang, a.date)}</span><span>${c.x('حُدّث', 'Updated')}: ${dt(lang, a.date)}</span></div></div>
<div class="share"><button class="btn" type="button" data-save="${a.id}" aria-pressed="false" data-on="${c.x('محفوظ ✓', 'Saved ✓')}" data-off="${c.x('حفظ الخبر', 'Save')}">${c.x('حفظ الخبر', 'Save')}</button>
<button class="btn" type="button" data-copy data-done="${c.x('تم نسخ الرابط', 'Link copied')}">${c.x('نسخ الرابط', 'Copy link')}</button></div></div></header>
<figure class="figure">${img(c, a.sec, 'hero')}<figcaption>${c.x('وصف الصورة التجريبية — المصدر: لا ينطبق', 'Demo image caption — credit: n/a')}</figcaption></figure>
<div class="prose"><p>${P[0]}</p><p>${P[1]}</p><h2>${c.x('عنوان فرعي تجريبي', 'Demo subheading')}</h2><blockquote>${c.x('اقتباس تجريبي يُنسب دائماً لقائله ومصدره في المواد الحقيقية.', 'A demo pull-quote; in real stories it is always attributed to a named source.')}</blockquote><p>${P[2]}</p><p>${P[3]}</p></div>
<div class="ad-slot" data-label="${c.x('إعلان', 'Advertisement')}">${c.x('مساحة إعلانية معنونة بوضوح — تُدار من لوحة الإعلانات', 'Clearly labelled ad slot — managed from the ads console')}</div>
${a.correction ? `<div class="correction" role="note"><strong>${c.x('تصحيح (تجريبي):', 'Correction (demo):')}</strong> ${c.x('هكذا يظهر التصحيح الموثّق مع تاريخه وسبب التعديل.', 'This is how a documented correction appears, with its date and reason.')} <a href="${c.h('corrections.html')}">${c.x('سياسة التصحيح', 'Corrections policy')}</a></div>` : ''}
<section class="sources" aria-labelledby="src"><h2 id="src" class="h-sm">${c.x('المصادر', 'Sources')}</h2><p class="muted">${c.x('تُعرض هنا مصادر الخبر وروابطها عند توفرها. لا مصادر في المحتوى التجريبي.', 'Sources and links appear here when available. The demo content has none.')}</p></section>
<aside class="byline author-box"><div class="avatar" aria-hidden="true"></div><div><strong>${esc(c.author(au.id))}</strong> — ${c.x(au.roleAr, au.roleEn)}<div class="meta"><a href="${c.h('author/' + au.id + '.html')}">${c.x('كل أعمال الكاتب ›', 'More by this author ›')}</a></div></div></aside></article>
<section class="section">${head(c, c.x('أخبار ذات صلة', 'Related stories'))}<div class="grid-3">${related.map((r) => card(c, r)).join('')}</div></section>`;
    },
  });
}
const ctxTitle = (lang, a) => ctx(lang, 'x').title(a);
function videoPage(lang, v) {
  page(lang, `video/${v.id}.html`, {
    title: `${lang === 'ar' ? 'فيديو تجريبي' : 'Demo video'} (${VIDEOS.indexOf(v) + 1})`, nav: 'tv',
    body: (c) => `<nav class="meta crumbs"><a href="${c.h('tv.html')}">EEN TV</a><span>›</span><span>${c.x(VCAT[v.cat][0], VCAT[v.cat][1])}</span></nav><div class="article wide">
<div class="player ph ph--16x9" style="--h:200" role="img" aria-label="${c.x('مشغّل فيديو تجريبي', 'Demo video player')}" data-label="${c.x('مشغّل الفيديو — يُربط بخدمة بث خارجية', 'Video player — connects to an external streaming service')}"></div>
<h1 class="h-lg" style="margin-block:1rem">${c.x('فيديو تجريبي', 'Demo video')} (${VIDEOS.indexOf(v) + 1})</h1><div class="meta"><span>${v.len}</span><span>${c.x(VCAT[v.cat][0], VCAT[v.cat][1])}</span></div>
<p class="muted">${c.x('وصف الفيديو التجريبي. لا يوجد ملف فيديو فعلي في هذه النسخة.', 'Demo video description. No actual video file in this version.')}</p></div>
<section class="section">${head(c, c.x('المزيد من الفيديو', 'More videos'))}<div class="grid-3">${VIDEOS.filter((x) => x.id !== v.id).slice(0, 3).map((x) => vcard(c, x)).join('')}</div></section>`,
  });
}
function tvPage(lang) {
  page(lang, 'tv.html', {
    title: 'EEN TV', nav: 'tv', body: (c) => `<header class="page-head"><h1 class="h-hero">EEN TV</h1><p class="standfirst">${c.x('تقارير، مقابلات، نشرات، تغطيات ميدانية ومقاطع قصيرة. البنية جاهزة لربط خدمة بث خارجية.', 'Reports, interviews, bulletins, field coverage and shorts. Ready to connect an external streaming service.')}</p></header>
<div class="chips">${Object.values(VCAT).map((v) => `<span class="chip">${c.x(v[0], v[1])}</span>`).join('')}</div>
<section class="section"><div class="grid-3">${VIDEOS.map((v) => vcard(c, v)).join('')}</div></section>
<section class="section">${head(c, c.x('البث المباشر', 'Live'))}<p><a class="btn btn--primary" href="${c.h('live.html')}">${c.x('صفحة البث والتغطية المباشرة', 'Live coverage page')}</a></p></section>`,
  });
}
function livePage(lang) {
  page(lang, 'live.html', {
    title: lang === 'ar' ? 'التغطية المباشرة' : 'Live coverage', nav: 'tv',
    body: (c) => `<header class="page-head"><span class="tag live">${c.x('مباشر — تجريبي', 'LIVE — demo')}</span><h1 class="h-hero">${c.x('التغطية المباشرة', 'Live coverage')}</h1></header>
<div class="article wide"><div class="player ph ph--16x9" style="--h:215" role="img" data-label="${c.x('البث المباشر يُفعَّل عند توفر الخدمة', 'Live stream is enabled when the service is available')}" aria-label="${c.x('مشغل البث', 'Live player')}"></div>
<ol class="timeline">${[0, 1, 2, 3].map((i) => `<li><time>${hm(lang, new Date(NOW.getTime() - i * 18 * 60e3))}</time><p>${c.x(`تحديث تجريبي رقم ${4 - i} في التغطية المباشرة.`, `Demo live update #${4 - i}.`)}</p></li>`).join('')}</ol></div>`,
  });
}
function searchPage(lang) {
  page(lang, 'search.html', {
    title: lang === 'ar' ? 'البحث' : 'Search', head: (c) => `<script src="${c.asset('index-' + lang + '.js')}"></script>`,
    body: (c) => `<header class="page-head"><h1 class="h-hero">${c.x('البحث', 'Search')}</h1></header>
<form role="search" class="searchbar" onsubmit="return false"><label class="sr-only" for="q">${c.x('ابحث في الأخبار', 'Search stories')}</label><input id="q" type="search" placeholder="${c.x('اكتب كلمة للبحث (يتجاهل التشكيل والهمزات)', 'Type to search')}" autofocus></form>
<p id="count" class="muted" aria-live="polite"></p><ul id="results" class="latest wide"></ul>`,
  });
}
function archivePage(lang) {
  page(lang, 'archive.html', {
    title: lang === 'ar' ? 'الأرشيف' : 'Archive', head: (c) => `<script src="${c.asset('index-' + lang + '.js')}"></script>`,
    body: (c) => `<header class="page-head"><h1 class="h-hero">${c.x('الأرشيف', 'Archive')}</h1><p class="standfirst">${c.x('تصفية بالقسم والشهر. في النسخة النهائية يحتوي الأرشيف كل المواد المنقولة من الموقع القديم.', 'Filter by section and month. In the live product it holds all content migrated from the old site.')}</p></header>
<div class="filters"><label>${c.x('القسم', 'Section')} <select id="f-sec"><option value="">${c.x('الكل', 'All')}</option>${SECTIONS.map((s) => `<option value="${s.id}">${c.x(s.ar, s.en)}</option>`).join('')}</select></label>
<label>${c.x('الشهر', 'Month')} <select id="f-mon"><option value="">${c.x('الكل', 'All')}</option><option value="2026-12">2026-12</option></select></label></div>
<p id="count" class="muted" aria-live="polite"></p><ul id="results" class="latest wide"></ul>`,
  });
}
function savedPage(lang) {
  page(lang, 'saved.html', {
    title: lang === 'ar' ? 'أخباري المحفوظة' : 'Saved stories', head: (c) => `<script src="${c.asset('index-' + lang + '.js')}"></script>`,
    body: (c) => `<header class="page-head"><h1 class="h-hero">${c.x('أخباري المحفوظة', 'Saved stories')}</h1><p class="standfirst">${c.x('تُحفظ في متصفحك فقط.', 'Stored in your browser only.')}</p></header><p id="count" class="muted" aria-live="polite"></p><ul id="results" class="latest wide"></ul>`,
  });
}
function authorsPage(lang) {
  page(lang, 'authors.html', {
    title: lang === 'ar' ? 'الكتّاب والمراسلون' : 'Authors & reporters',
    body: (c) => `<header class="page-head"><h1 class="h-hero">${c.x('الكتّاب والمراسلون', 'Authors & reporters')}</h1></header><div class="grid-3">${AUTHORS.map((a) => `<article class="card"><div class="avatar big" aria-hidden="true"></div><h2 class="h-md"><a href="${c.h('author/' + a.id + '.html')}">${esc(c.author(a.id))}</a></h2><p class="muted">${c.x(a.roleAr, a.roleEn)}</p></article>`).join('')}</div>`,
  });
  AUTHORS.forEach((au) => {
    const items = ARTICLES.filter((a) => a.author === au.id);
    page(lang, `author/${au.id}.html`, {
      title: lang === 'ar' ? au.ar : au.en,
      body: (c) => `<header class="page-head byline"><div class="avatar big" aria-hidden="true"></div><div><h1 class="h-hero">${esc(c.author(au.id))}</h1><p class="muted">${c.x(au.roleAr, au.roleEn)} — ${c.x('نبذة تجريبية.', 'Demo bio.')}</p></div></header>
<ul class="latest wide">${items.map((a) => `<li>${timeTag(c, a, true)}<div><span class="kicker">${c.sec(a.sec)}</span><h3 class="h-md"><a href="${aUrl(c, a)}">${esc(c.title(a))}</a></h3></div></li>`).join('')}</ul>`,
    });
  });
}
function staticPage(lang, file, ar, en, bodyAr, bodyEn, extra) {
  page(lang, file, { title: lang === 'ar' ? ar : en, body: (c) => `<header class="page-head"><h1 class="h-hero">${c.x(ar, en)}</h1></header><div class="article wide prose"><p class="correction">${c.x('نص مؤقت — يعتمده الفريق التحريري والقانوني قبل الإطلاق.', 'Placeholder text — to be approved by the editorial and legal teams before launch.')}</p>${c.x(bodyAr, bodyEn)}${extra ? extra(c) : ''}</div>` });
}

/* ---------- التوليد ---------- */
fs.mkdirSync(path.join(OUT, 'assets'), { recursive: true });
fs.copyFileSync(path.join(ROOT, '../design/css/marsad.css'), path.join(OUT, 'assets/een.css'));
write('assets/site.css', fs.readFileSync(path.join(ROOT, 'site.css'), 'utf8'));
write('assets/site.js', fs.readFileSync(path.join(ROOT, 'site.js'), 'utf8'));

for (const lang of ['ar', 'en']) {
  const c0 = ctx(lang, 'x');
  write(`assets/index-${lang}.js`, 'window.EEN_INDEX=' + JSON.stringify(ARTICLES.map((a) => ({
    id: a.id, sec: c0.sec(a.sec), title: c0.title(a), sum: c0.sum(), month: a.date.toISOString().slice(0, 7), secId: a.sec,
    date: dt(lang, a.date), url: `article/${a.id}.html`,
  }))).replace(/</g, '\\u003c') + ';');
  home(lang);
  listPage(lang, 'latest.html', lang === 'ar' ? 'آخر الأخبار' : 'Latest news', 'home', ARTICLES);
  listPage(lang, 'breaking.html', lang === 'ar' ? 'الأخبار العاجلة' : 'Breaking news', 'home', ARTICLES.filter((a) => a.breaking), (c) => c.x('تُدار الأخبار العاجلة من لوحة التحكم وتظهر هنا وفي الشريط الأحمر فقط.', 'Breaking items are managed from the CMS and appear here and in the red bar only.'));
  listPage(lang, 'most-read.html', lang === 'ar' ? 'الأكثر قراءة' : 'Most read', 'home', ['iraq-1', 'economy-1', 'sports-1', 'politics-2', 'world-2'].map(byId), (c) => c.x('ترتيب تجريبي.', 'Demo ordering.'));
  SECTIONS.forEach((s) => sectionPage(lang, s));
  ARTICLES.forEach((a) => articlePage(lang, a));
  VIDEOS.forEach((v) => videoPage(lang, v));
  tvPage(lang); livePage(lang); searchPage(lang); archivePage(lang); savedPage(lang); authorsPage(lang);
  staticPage(lang, 'about.html', 'من نحن', 'About', '<p>نبذة عن الوكالة ورسالتها وقيمها التحريرية.</p>', '<p>About the agency, its mission and editorial values.</p>');
  staticPage(lang, 'board.html', 'هيئة التحرير', 'Editorial board', '<p>أسماء هيئة التحرير ومناصبها تُضاف بعد اعتمادها.</p>', '<p>Editorial board names and roles are added once approved.</p>');
  staticPage(lang, 'contact.html', 'اتصل بنا', 'Contact', '<p>بيانات الاتصال الرسمية تُضاف بعد اعتمادها. نموذج المراسلة يُفعَّل عند ربط البريد.</p>', '<p>Official contact details are added once approved. The contact form is enabled when email is connected.</p>', (c) => `<form class="nl" aria-disabled="true"><input disabled placeholder="${c.x('الاسم', 'Name')}"><input disabled placeholder="${c.x('البريد', 'Email')}"><textarea disabled rows="4" placeholder="${c.x('رسالتك', 'Message')}"></textarea><button class="btn" type="button" disabled>${c.x('إرسال', 'Send')}</button></form>`);
  staticPage(lang, 'corrections.html', 'سياسة النشر والتصحيح', 'Editorial & corrections policy', '<p>مبادئ النشر، التحقق من المصادر، وآلية التصحيح والتحديث وإعلانه للقارئ.</p>', '<p>Publishing principles, source verification, and how corrections and updates are made public.</p>');
  staticPage(lang, 'privacy.html', 'سياسة الخصوصية', 'Privacy policy', '<p>كيف تُجمع بيانات الزائر وتُستخدم وتُحمى.</p>', '<p>How visitor data is collected, used and protected.</p>');
  staticPage(lang, 'terms.html', 'شروط الاستخدام', 'Terms of use', '<p>شروط استخدام الموقع وحقوق المحتوى.</p>', '<p>Terms for using the site and content rights.</p>');
}

// جذر الموقع: اختيار اللغة + لوحة الإدارة
write('index.html', `<!DOCTYPE html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>وكالة EEN — نسخة تجريبية</title>
<meta name="claude:search" content="نسخة تجريبية كاملة من موقع وكالة إخبارية ثنائية اللغة (عربي وإنجليزي): صفحة رئيسية وأقسام وأخبار وفيديو وبحث وأرشيف، مع لوحة تحرير تعرض دورة النشر والصلاحيات. تشبه مواقع المؤسسات الإخبارية بتصميم كحلي وأبيض وذهبي هادئ. كل المحتوى تجريبي.">
<meta name="robots" content="noindex,nofollow"><link rel="stylesheet" href="assets/een.css"><link rel="stylesheet" href="assets/site.css"></head>
<body><div class="mock-note">نسخة تجريبية — محتوى للعرض فقط / Demo — placeholder content only</div>
<main class="container landing"><div class="logo big"><small>وكالة</small><b>EEN</b></div>
<p class="standfirst">نسخة تجريبية متكاملة من منصة الوكالة. اختر ما تريد استعراضه:</p>
<div class="landing-grid"><a class="btn btn--primary" href="ar/index.html">الموقع — العربية</a><a class="btn btn--primary" href="en/index.html" lang="en" dir="ltr">Website — English</a><a class="btn" href="admin/index.html">لوحة التحرير (CMS)</a></div></main></body></html>`);
write('admin/index.html', ADMIN_HTML(ARTICLES.map((a) => {
  const ar = ctx('ar', 'x'); const en = ctx('en', 'x');
  const st = { 'iraq-2': 'InReview', 'economy-2': 'Draft', 'sports-1': 'Approved', 'politics-2': 'Scheduled', 'culture-1': 'NeedsRevision', 'world-2': 'Submitted' }[a.id] || 'Published';
  return { id: a.id, sec: a.sec, status: st, breaking: a.breaking, author: a.author, updated: a.date.toISOString(), title_ar: ar.title(a), title_en: en.title(a), sum_ar: ar.sum(), sum_en: en.sum(), body_ar: PARA.ar.join('\n\n'), body_en: PARA.en.join('\n\n'), note: '' };
}), SECTIONS, AUTHORS));
write('robots.txt', 'User-agent: *\nDisallow: /\n');
console.log('built', fs.readdirSync(OUT));

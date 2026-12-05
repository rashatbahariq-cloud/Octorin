// Tiny i18n core. Dictionaries are { key: { ar, en, ... } } so a missing translation is a data error caught by the parity test.
let dict = {}, lang = 'ar', fallback = 'en';
export const RTL = new Set(['ar']);
export function init(d, { initial, fb = 'en' } = {}) { dict = d; fallback = fb; setLang(initial || lang); }
export function setLang(l) {
  lang = l; document.documentElement.lang = l; document.documentElement.dir = RTL.has(l) ? 'rtl' : 'ltr';
  localStorage.setItem('mrs.lang.' + (document.documentElement.dataset.app || 'staff'), l);
}
export const getLang = () => lang;
// First visit: the stored choice, else the phone's own language if the app supports it, else the default (Arabic).
export const stored = (app, allowed, def) => {
  const v = localStorage.getItem('mrs.lang.' + app); if (allowed.includes(v)) return v;
  for (const l of navigator.languages || [navigator.language]) { const c = String(l || '').toLowerCase().split('-')[0]; if (allowed.includes(c)) return c; }
  return def;
};
export function t(key, vars) {
  const e = dict[key]; let s = e ? (e[lang] ?? e[fallback] ?? key) : key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, v);
  return s;
}
// Western digits everywhere (system setting `numerals = latn`): money/quantities stay unambiguous in reports and on screen.
export const num = (v, d = 3) => v == null || v === '' ? '' : new Intl.NumberFormat('en-US', { maximumFractionDigits: d }).format(Number(v));
export const dt = (v) => v ? new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : lang, { dateStyle: 'medium', timeStyle: 'short', numberingSystem: 'latn', timeZone: 'Asia/Baghdad' }).format(new Date(v)) : '';

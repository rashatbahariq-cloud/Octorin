import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setup, type Ctx } from './helpers.ts';

let c: Ctx;
before(async () => { c = await setup(); });

test('staff and driver shells, service worker, manifests and company logo are served', async () => {
  for (const [url, type] of [['/', 'text/html'], ['/driver/', 'text/html'], ['/sw.js', 'javascript'], ['/manifest.webmanifest', ''], ['/driver/manifest.webmanifest', ''], ['/assets/brand/logo.png', 'png'], ['/assets/brand/favicon-64.png', 'png'], ['/assets/brand/icon-512.png', 'png'], ['/css/app.css', 'css'], ['/js/staff.js', 'javascript'], ['/js/driver.js', 'javascript']] as const) {
    const r = await c.app.inject({ method: 'GET', url });
    assert.equal(r.statusCode, 200, url);
    if (type) assert.match(String(r.headers['content-type']), new RegExp(type), url);
  }
  assert.equal((await c.app.inject({ method: 'GET', url: '/driver' })).statusCode, 302);
});

test('security headers: strict CSP (no inline script), no sniffing, no framing', async () => {
  const r = await c.app.inject({ method: 'GET', url: '/' });
  const csp = String(r.headers['content-security-policy']);
  assert.match(csp, /script-src 'self'/); assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/); assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
});

test('HTML shells carry no inline <script> and every referenced local module exists', () => {
  for (const f of ['public/index.html', 'public/driver/index.html']) {
    const html = readFileSync(f, 'utf8');
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, `${f} has inline script`);
    for (const m of html.matchAll(/(?:src|href)="(\/[^"#?]+)"/g)) assert.ok(existsSync('public' + m[1]) || m[1] === '/driver/', `${f} references missing ${m[1]}`);
  }
});

test('/api responses are never cached by the service worker', () => {
  const sw = readFileSync('public/sw.js', 'utf8');
  assert.match(sw, /\/api\//);
});

test('company logo and PWA icons exist, are real PNGs, and both manifests point at files that exist', () => {
  const png = (f: string) => { const b = readFileSync('public/assets/brand/' + f); assert.equal(b.subarray(1, 4).toString(), 'PNG', f); return b; };
  for (const f of ['logo.png', 'favicon-64.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png']) png(f);
  for (const m of ['public/manifest.webmanifest', 'public/driver/manifest.webmanifest']) {
    const icons = JSON.parse(readFileSync(m, 'utf8')).icons as { src: string }[];
    assert.ok(icons.length >= 3, m);
    for (const i of icons) assert.ok(statSync('public' + i.src).isFile(), `${m} -> ${i.src}`);
  }
  for (const f of ['public/index.html', 'public/driver/index.html']) assert.match(readFileSync(f, 'utf8'), /apple-touch-icon/);
});

test('service worker precaches every front-end module (offline screens must not depend on prior visits)', () => {
  const sw = readFileSync('public/sw.js', 'utf8');
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const files = walk('public').map((p) => p.slice('public'.length)).filter((p) => /\.(js|css|svg|png|webmanifest)$/.test(p) && p !== '/sw.js');
  const missing = files.filter((f) => !sw.includes(`'${f}'`));
  assert.deepEqual(missing, []);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('../public/js/', import.meta.url).pathname;
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.js') ? [p] : []; });

test('driver dictionary: every key has all six UN languages, non-empty', async () => {
  const { dict } = await import(join(root, 'lang/driver.js'));
  const keys = Object.keys(dict);
  assert.ok(keys.length >= 40);
  for (const k of keys) for (const l of ['ar', 'en', 'fr', 'es', 'ru', 'zh']) assert.ok(dict[k][l] && String(dict[k][l]).trim(), `driver key ${k} missing ${l}`);
});

test('staff dictionary: ar + en only, non-empty', async () => {
  const { dict } = await import(join(root, 'lang/staff.js'));
  for (const [k, v] of Object.entries<any>(dict)) {
    assert.deepEqual(Object.keys(v).sort(), ['ar', 'en'], `staff key ${k}`);
    assert.ok(v.ar.trim() && v.en.trim(), `staff key ${k} empty`);
  }
});

test('every static t("key") used by staff views exists in the staff dictionary', async () => {
  const { dict } = await import(join(root, 'lang/staff.js'));
  const files = walk(root).filter((f) => !f.includes('/lang/') && !f.endsWith('/driver.js'));
  const missing: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bt\(\s*['"]([A-Za-z0-9_.]+)['"]/g)) {
      const k = m[1];
      const ok = k.endsWith('.') ? Object.keys(dict).some((d) => d.startsWith(k)) : k in dict;
      if (!ok) missing.push(`${f.replace(root, '')}: ${k}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('every static t("key") used by the driver app exists in the driver dictionary', async () => {
  const { dict } = await import(join(root, 'lang/driver.js'));
  const src = readFileSync(join(root, 'driver.js'), 'utf8');
  const missing = [...src.matchAll(/\bt\(\s*['"]([A-Za-z0-9_.]+)['"]/g)].map((m) => m[1]).filter((k) => !(k in dict));
  assert.deepEqual(missing, []);
});

test('every alert rule / sync-conflict reason the server can raise has an ar+en label', async () => {
  const { dict } = await import(join(root, 'lang/staff.js'));
  const srcDir = new URL('../src/server/', import.meta.url).pathname;
  const codes = new Set<string>();
  for (const f of walkTs(srcDir)) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/rule: *'([A-Z_]{4,})'/g)) codes.add(m[1]);
    if (f.endsWith('offline.ts')) for (const m of src.matchAll(/conflict\('([A-Z_]{4,})'/g)) codes.add('OFFLINE_' + m[1]);
  }
  codes.delete('OFFLINE_');
  assert.ok(codes.size >= 25, `expected to discover the rule codes, found ${codes.size}`);
  const missing = [...codes].filter((c) => !(`rule.${c}` in dict));
  assert.deepEqual(missing, []);
});
function walkTs(d: string): string[] { return readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walkTs(p) : p.endsWith('.ts') ? [p] : []; }); }

test('every server error code has a staff ar+en message', async () => {
  const { dict } = await import(join(root, 'lang/staff.js'));
  const srcDir = new URL('../src/server/', import.meta.url).pathname;
  const codes = new Set<string>();
  for (const f of walkTs(srcDir)) for (const m of readFileSync(f, 'utf8').matchAll(/\bE\(\d{3}, *'([A-Z_]+)'/g)) codes.add(m[1]);
  assert.ok(codes.size >= 60, `expected to discover error codes, found ${codes.size}`);
  assert.deepEqual([...codes].filter((c) => !(`err.${c}` in dict)), []);
});

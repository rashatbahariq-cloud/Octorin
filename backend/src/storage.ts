import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { config } from './config.js';
import { badRequest, notFound } from './errors.js';

/** Secure upload: content is validated by magic bytes (never by the client-declared type), size-capped, hashed, and stored under a server-generated key. */
const SIGS: { mime: string; ext: string; test: (b: Buffer) => boolean }[] = [
  { mime: 'image/jpeg', ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', ext: 'png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/webp', ext: 'webp', test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
];
export const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

export function sniffImage(buf: Buffer) {
  if (buf.length < 12) throw badRequest('invalid_image', 'ملف الصورة غير صالح');
  if (buf.length > MAX_IMAGE_BYTES) throw badRequest('image_too_large', 'حجم الصورة أكبر من الحد المسموح (6MB)');
  const s = SIGS.find((x) => x.test(buf));
  if (!s) throw badRequest('unsupported_image', 'صيغة الصورة غير مدعومة (JPEG/PNG/WebP فقط)');
  return s;
}

export async function storeDocument(c: PoolClient, tenantId: string, userId: string, kind: 'logo' | 'attachment' | 'receipt_photo' | 'invoice_pdf' | 'export' | 'other',
  buf: Buffer, originalName: string | null, mime: string, ext: string) {
  const sha = createHash('sha256').update(buf).digest('hex');
  const key = path.posix.join(tenantId, new Date().toISOString().slice(0, 7), `${randomUUID()}.${ext}`);
  const full = path.resolve(config.uploadDir, key);
  if (!full.startsWith(path.resolve(config.uploadDir) + path.sep)) throw badRequest('bad_path', 'مسار غير صالح');
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, buf, { flag: 'wx' });
  const r = await c.query(
    `INSERT INTO documents (kind, storage_key, original_name, mime_type, size_bytes, sha256, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, sha256`,
    [kind, key, originalName ? originalName.slice(0, 200) : null, mime, buf.length, sha, userId]);
  return { id: r.rows[0].id as string, sha256: sha, key };
}

/** Reads a stored document and verifies it against the recorded hash (tamper evidence). */
export async function loadDocument(c: PoolClient, documentId: string) {
  const d = (await c.query('SELECT * FROM documents WHERE id=$1', [documentId])).rows[0];
  if (!d) throw notFound('الملف');
  const buf = await readFile(path.resolve(config.uploadDir, d.storage_key));
  if (createHash('sha256').update(buf).digest('hex') !== d.sha256) throw badRequest('integrity_failure', 'فشل التحقق من سلامة الملف');
  return { buf, mime: d.mime_type as string, name: d.original_name as string | null };
}

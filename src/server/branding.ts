import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

let cached: string | null = null;
/** The company logo as a data: URI so printed pages (opened from blob: URLs) are fully self-contained. */
export function logoDataUri(): string {
  if (cached === null) {
    try { cached = 'data:image/png;base64,' + readFileSync(fileURLToPath(new URL('../../public/assets/brand/logo.png', import.meta.url))).toString('base64'); }
    catch { cached = ''; }
  }
  return cached;
}

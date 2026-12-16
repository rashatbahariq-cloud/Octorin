import { route } from '@/server/http';
import { createProduct, listProducts, updatePrice } from '@/server/services/catalog';
import { q } from '@/server/db';
export const GET = route('catalog.view', async ({ tx, url }) => ({
  products: await listProducts(tx, { search: url.searchParams.get('q') ?? undefined, divisionId: url.searchParams.get('division') ? Number(url.searchParams.get('division')) : undefined, limit: 100 }),
  divisions: await q(tx, 'SELECT id, code, name_ar, name_en FROM divisions ORDER BY id'),
}));
export const POST = route('catalog.manage', ({ tx, actor, body }) => createProduct(tx, actor, body));
export const PATCH = route('catalog.manage', ({ tx, actor, body }) => updatePrice(tx, actor, Number(body.variantId), Number(body.price)));

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute, dbAudit } from '../core/http.js';
import { uuid } from '../domain/docs.js';
import { renderWeightTicketPdf } from '../pdf/ticket.js';
import { renderSalesInvoicePdf } from '../pdf/invoice.js';
import { sniffImage, storeDocument } from '../storage.js';
import { closeBrowser } from '../pdf/render.js';
import { notFound } from '../errors.js';

export function documentRoutes(app: FastifyInstance) {
  app.addHook('onClose', async () => { await closeBrowser(); });

  // The client's logo appears ONLY on that client's own documents (never in app chrome, which is Octorin-branded).
  tenantRoute(app, 'POST', '/v1/settings/logo', { perm: 'settings.manage', bodyLimit: 8 * 1024 * 1024 }, async (ctx, req) => {
    const b = z.object({ imageBase64: z.string().min(20) }).parse(req.body);
    const buf = Buffer.from(b.imageBase64, 'base64');
    const sig = sniffImage(buf);
    const doc = await storeDocument(ctx.c, ctx.tenantId, ctx.userId, 'logo', buf, 'logo', sig.mime, sig.ext);
    await ctx.c.query('UPDATE tenant_settings SET logo_document_id=$1, updated_at=now()', [doc.id]);
    await ctx.audit('settings.logo', 'document', doc.id, null, { sha256: doc.sha256 });
    return { documentId: doc.id };
  });

  tenantRoute(app, 'GET', '/v1/weights/:id/ticket', { perm: 'weights.view' }, async (ctx, req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { pdf, number } = await renderWeightTicketPdf(ctx.c, id);
    await dbAudit(ctx.tenantId, { type: ctx.mode === 'support' ? 'support' : 'user', id: ctx.userId }, 'weight.ticket', { weightId: id }, req.ip);
    reply.header('content-type', 'application/pdf').header('content-disposition', `inline; filename="${number}.pdf"`).header('cache-control', 'private, no-store');
    return reply.send(pdf) as any;
  });

  tenantRoute(app, 'GET', '/v1/sales/:id/pdf', { perm: 'sales.view' }, async (ctx, req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    if (!(await ctx.c.query('SELECT 1 FROM sales_invoices WHERE id=$1', [id])).rowCount) throw notFound('الفاتورة');
    const { pdf, number } = await renderSalesInvoicePdf(ctx.c, id);
    await dbAudit(ctx.tenantId, { type: ctx.mode === 'support' ? 'support' : 'user', id: ctx.userId }, 'sales.pdf', { invoiceId: id }, req.ip);   // GET runs read-only; audit goes through its own transaction
    reply.header('content-type', 'application/pdf').header('content-disposition', `inline; filename="${number}.pdf"`).header('cache-control', 'private, no-store');
    return reply.send(pdf) as any;
  });
}

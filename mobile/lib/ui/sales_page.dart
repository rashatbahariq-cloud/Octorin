import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:printing/printing.dart';
import 'common.dart';
import 'online.dart';
import 'invoice_view.dart';

/// Shares / prints an Arabic PDF the SERVER rendered (the phone never re-renders an invoice).
typedef PdfSharer = Future<void> Function(Uint8List bytes, String filename);
Future<void> defaultPdfSharer(Uint8List bytes, String filename) => Printing.sharePdf(bytes: bytes, filename: filename);

class SalesPage extends StatelessWidget {
  const SalesPage({super.key, this.sharer = defaultPdfSharer});
  final PdfSharer sharer;
  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('فواتير البيع')),
      body: RemoteList(
        load: () => app.api.getList('/v1/sales'),
        empty: 'لا توجد فواتير',
        itemBuilder: (c, s, _) => ListTile(
          leading: const Icon(Icons.receipt_long),
          title: Text('${s['number']} — ${s['customer_name_ar'] ?? 'نقدي'}'),
          subtitle: Text('${st(s['status'])} • ${fmt(double.parse('${s['total']}'))} ${s['currency']}'),
          onTap: () async {
            final d = await guarded(c, () => app.api.get('/v1/sales/${s['id']}'));
            if (d == null || !c.mounted) return;
            final cust = d['customer_id'] == null ? null : app.db.list('customers').cast<Map<String, dynamic>?>().firstWhere((r) => r!['id'] == d['customer_id'], orElse: () => null);
            double n(Object? x) => double.tryParse('$x') ?? 0;
            final data = InvoiceData(
              business: app.tenantName ?? '',
              number: '${d['number']}',
              date: '${d['doc_date']}'.substring(0, 10),
              customer: d['customer_name_ar'] as String?,
              customerPhone: cust?['phone'] as String?,
              paid: n(d['paid']),
              serverTotal: n(d['total']),
              lines: [for (final i in (d['items'] as List).cast<Map>()) InvoiceLine('${i['item_name']}', n(i['qty']), n(i['unit_price']), unit: '${i['unit_code'] ?? ''}')],
            );
            await Navigator.of(c).push(MaterialPageRoute(builder: (_) => InvoicePage(data: data)));
          },
          trailing: IconButton(
            tooltip: 'PDF',
            icon: const Icon(Icons.picture_as_pdf),
            onPressed: () async {
              final bytes = await guarded(c, () => app.api.getBytes('/v1/sales/${s['id']}/pdf'));
              if (bytes != null) await sharer(Uint8List.fromList(bytes), '${s['number']}.pdf');
            },
          ),
        ),
      ),
    );
  }
}

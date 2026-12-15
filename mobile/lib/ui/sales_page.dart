import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:printing/printing.dart';
import 'common.dart';
import 'online.dart';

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

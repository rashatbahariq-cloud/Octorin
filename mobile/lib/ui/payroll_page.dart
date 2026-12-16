import 'dart:typed_data';
import 'package:flutter/material.dart';
import '../core/api_client.dart';
import 'common.dart';
import 'online.dart';
import 'sales_page.dart' show defaultPdfSharer, PdfSharer;

/// Monthly payroll sheet (كشف الرواتب). Every figure is computed by the server from the worker ledger; this screen only shows it
/// and shares the printable PDF (with a signature column).
class PayrollPage extends StatefulWidget {
  const PayrollPage({super.key, this.sharer = defaultPdfSharer, this.initialMonth});
  final PdfSharer sharer;
  final String? initialMonth; // YYYY-MM (tests)
  @override
  State<PayrollPage> createState() => _PayrollPageState();
}

class _PayrollPageState extends State<PayrollPage> {
  late String _month = widget.initialMonth ?? DateTime.now().toIso8601String().substring(0, 7);
  int _rev = 0;

  void _shift(int d) {
    final p = _month.split('-').map(int.parse).toList();
    final t = DateTime(p[0], p[1] + d, 1);
    setState(() {
      _month = '${t.year}-${t.month.toString().padLeft(2, '0')}';
      _rev++;
    });
  }

  Future<Map<String, dynamic>> _load() => Scope.of(context).api.get('/v1/payroll?month=$_month');

  Future<void> _pdf() async {
    final b = await guarded(context, () => Scope.of(context).api.getBytes('/v1/payroll/pdf?month=$_month'));
    if (b != null) await widget.sharer(Uint8List.fromList(b), 'payroll-$_month.pdf');
  }

  Widget _kv(String k, Object? v) => Padding(padding: const EdgeInsets.symmetric(vertical: 1), child: Row(children: [Expanded(child: Text(k)), Text(fmt(double.parse('$v')))]));

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('كشف الرواتب'), actions: [IconButton(tooltip: 'طباعة / مشاركة PDF', icon: const Icon(Icons.picture_as_pdf), onPressed: _pdf)]),
      body: Column(children: [
        Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          IconButton(icon: const Icon(Icons.chevron_right), tooltip: 'الشهر السابق', onPressed: () => _shift(-1)),
          Text(_month, style: Theme.of(context).textTheme.titleMedium, textDirection: TextDirection.ltr),
          IconButton(icon: const Icon(Icons.chevron_left), tooltip: 'الشهر التالي', onPressed: () => _shift(1)),
        ]),
        Expanded(
          child: FutureBuilder<Map<String, dynamic>>(
            key: ValueKey('$_month-$_rev'),
            future: _load(),
            builder: (c, s) {
              if (s.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
              if (s.hasError) {
                final e = s.error;
                return Center(child: Text(e is NetworkException ? 'لا يوجد اتصال بالخادم' : e is ApiException ? e.message : 'تعذر التحميل'));
              }
              final rows = (s.data!['rows'] as List).cast<Map>();
              final t = Map<String, dynamic>.from(s.data!['totals'] as Map);
              if (rows.isEmpty) return const Center(child: Text('لا توجد حركات أجور في هذا الشهر'));
              return ListView(padding: const EdgeInsets.all(12), children: [
                for (final r in rows)
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text('${r['name']}', style: Theme.of(context).textTheme.titleSmall),
                        _kv('الأيام', r['days']),
                        _kv('الأجر المستحق', r['gross']),
                        _kv('سلف مستردّة', r['recovered']),
                        _kv('سلف مصروفة', r['advancesGiven']),
                        _kv('المدفوع نقداً', r['paid']),
                        const Divider(),
                        _kv('المتبقي له (تراكمي)', r['netDue']),
                        _kv('سلف قائمة عليه (تراكمي)', r['advancesOutstanding']),
                      ]),
                    ),
                  ),
                Card(
                  color: Theme.of(context).colorScheme.secondaryContainer,
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Column(children: [
                      _kv('مجموع الأجور المستحقة', t['gross']),
                      _kv('مجموع المدفوع نقداً', t['paid']),
                      _kv('مجموع المتبقي للعمال', t['netDue']),
                      _kv('مجموع السلف القائمة', t['advancesOutstanding']),
                    ]),
                  ),
                ),
                const Padding(padding: EdgeInsets.all(8), child: Text('لا يشمل الكشف ضماناً اجتماعياً أو ضرائب أو إجازات.', style: TextStyle(fontSize: 12))),
              ]);
            },
          ),
        ),
      ]),
    );
  }
}

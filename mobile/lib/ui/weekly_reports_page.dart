import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import '../core/api_client.dart';
import 'common.dart';
import 'online.dart';
import 'sales_page.dart' show defaultPdfSharer, PdfSharer;

String _n(Object? v) => v == null ? '—' : fmt(double.parse('$v'));
String _chg(Object? v) => v == null ? '' : '  (${double.parse('$v') > 0 ? '+' : ''}$v%)';

/// Weekly owner reports. The server generates one every Monday (and on demand); this screen only displays the stored snapshot.
class WeeklyReportsPage extends StatefulWidget {
  const WeeklyReportsPage({super.key, this.sharer = defaultPdfSharer, this.opener = defaultUrlOpener});
  final PdfSharer sharer;
  final UrlOpener opener;
  @override
  State<WeeklyReportsPage> createState() => _WeeklyReportsPageState();
}

class _WeeklyReportsPageState extends State<WeeklyReportsPage> {
  int _rev = 0;
  Future<void> _generate() async {
    final r = await guarded(context, () => Scope.of(context).api.post('/v1/weekly-reports', {}), ok: 'جاهز');
    if (r != null && mounted) setState(() => _rev++);
  }

  @override
  Widget build(BuildContext context) {
    final api = Scope.of(context).api;
    return Scaffold(
      appBar: AppBar(title: const Text('التقارير الأسبوعية')),
      floatingActionButton: FloatingActionButton.extended(onPressed: _generate, icon: const Icon(Icons.refresh), label: const Text('إنشاء تقرير الأسبوع الماضي')),
      body: RemoteList(
        key: ValueKey(_rev),
        load: () => api.getList('/v1/weekly-reports'),
        empty: 'لا توجد تقارير بعد — يُنشأ تقرير تلقائياً صباح كل اثنين',
        itemBuilder: (c, r, reload) {
          final net = double.tryParse('${r['net']}');
          return Card(
            margin: const EdgeInsets.fromLTRB(12, 6, 12, 6),
            child: ListTile(
              contentPadding: const EdgeInsets.all(14),
              leading: const Icon(Icons.summarize, size: 34),
              title: Text('من ${r['week_start']} إلى ${r['week_end']}', style: const TextStyle(fontSize: 17, fontWeight: FontWeight.bold)),
              subtitle: Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text('المبيعات ${_n(r['sales_total'])}\nالنتيجة ${_n(r['net'])}${r['generated_by'] == 'system' ? '\nتلقائي' : ''}', style: TextStyle(fontSize: 15, color: net != null && net < 0 ? Colors.red : null)),
              ),
              trailing: const Icon(Icons.chevron_left),
              onTap: () => Navigator.of(c).push(MaterialPageRoute(builder: (_) => WeeklyReportDetailPage(id: r['id'] as String, sharer: widget.sharer, opener: widget.opener))),
            ),
          );
        },
      ),
    );
  }
}

typedef UrlOpener = Future<bool> Function(Uri url);
Future<bool> defaultUrlOpener(Uri url) => launchUrl(url, mode: LaunchMode.externalApplication);

/// Short Arabic summary of the stored report (what the owner gets in the WhatsApp message; the full PDF is shared separately).
String weeklySummaryText(Map d) {
  final sales = d['sales'] as Map, pur = d['purchases'] as Map, exp = d['expenses'] as Map, res = d['result'] as Map;
  final ar = d['receivables'] as Map, ap = d['payables'] as Map;
  final cash = [for (final b in (d['cashboxes'] as List).cast<Map>()) '${b['name']}: ${_n(b['balance'])}'].join('، ');
  return 'التقرير الأسبوعي ${d['weekStart']} → ${d['weekEnd']} (${d['baseCurrency']})\n'
      'المبيعات: ${_n(sales['total'])}${_chg(sales['changePct'])}\n'
      'المشتريات: ${_n(pur['total'])}${_chg(pur['changePct'])}\n'
      'المصروفات: ${_n(exp['total'])}${_chg(exp['changePct'])}\n'
      'نتيجة الأسبوع: ${_n(res['net'])} (تقديرية)\n'
      'الصناديق: ${cash.isEmpty ? '—' : cash}\n'
      'ديون الزبائن: ${_n(ar['total'])} (متأخر ${_n(ar['overdue'])})\n'
      'ديون الموردين: ${_n(ap['total'])} (متأخر ${_n(ap['overdue'])})\n'
      'بانتظار الاعتماد: ${d['pendingApprovals']}';
}

class WeeklyReportDetailPage extends StatelessWidget {
  const WeeklyReportDetailPage({super.key, required this.id, this.sharer = defaultPdfSharer, this.opener = defaultUrlOpener});
  final String id;
  final PdfSharer sharer;
  final UrlOpener opener;

  /// Opens WhatsApp on the owner's number with the summary typed in; the person presses send (nothing is sent automatically).
  Future<void> _whatsapp(BuildContext context, Map d) async {
    final api = Scope.of(context).api;
    final st = await guarded(context, () => api.get('/v1/settings'));
    if (st == null || !context.mounted) return;
    final n = ((st['settings'] as Map)['extra'] as Map?)?['owner_whatsapp'];
    if (n == null) return snack(context, 'لم يُحدَّد رقم واتساب المالك في الإعدادات');
    final ok = await opener(Uri.parse('https://wa.me/$n?text=${Uri.encodeComponent(weeklySummaryText(d))}'));
    if (!ok && context.mounted) snack(context, 'تعذر فتح واتساب على هذا الجهاز');
  }

  Widget _sec(BuildContext c, String title, List<Widget> kids) => Card(
        child: Padding(padding: const EdgeInsets.all(12), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(title, style: const TextStyle(fontSize: 17, fontWeight: FontWeight.bold)), const Divider(), ...kids])),
      );
  Widget _kv(String k, String v) => Padding(padding: const EdgeInsets.symmetric(vertical: 3), child: Row(children: [Expanded(child: Text(k, style: const TextStyle(fontSize: 15))), Text(v, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.bold))]));
  Widget _big(String label, String value, Color? color) => Expanded(child: Card(color: color, child: Padding(padding: const EdgeInsets.all(14), child: Column(children: [Text(label, style: const TextStyle(fontSize: 14)), const SizedBox(height: 4), FittedBox(child: Text(value, style: const TextStyle(fontSize: 24, fontWeight: FontWeight.bold)))]))));

  @override
  Widget build(BuildContext context) {
    final api = Scope.of(context).api;
    return Scaffold(
      appBar: AppBar(title: const Text('التقرير الأسبوعي'), actions: [
        IconButton(
          tooltip: 'إرسال الملخص عبر واتساب',
          icon: const Icon(Icons.send),
          onPressed: () async {
            final r = await guarded(context, () => api.get('/v1/weekly-reports/$id'));
            if (r != null && context.mounted) await _whatsapp(context, r['data'] as Map);
          },
        ),
        IconButton(
          tooltip: 'طباعة / مشاركة PDF',
          icon: const Icon(Icons.picture_as_pdf),
          onPressed: () async {
            final b = await guarded(context, () => api.getBytes('/v1/weekly-reports/$id/pdf'));
            if (b != null) await sharer(Uint8List.fromList(b), 'weekly-report.pdf');
          },
        ),
      ]),
      body: FutureBuilder<Map<String, dynamic>>(
        future: api.get('/v1/weekly-reports/$id'),
        builder: (c, s) {
          if (s.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
          if (s.hasError) {
            final e = s.error;
            return Center(child: Text(e is NetworkException ? 'لا يوجد اتصال بالخادم' : e is ApiException ? e.message : 'تعذر التحميل'));
          }
          final d = Map<String, dynamic>.from(s.data!['data'] as Map);
          final sales = d['sales'] as Map, pur = d['purchases'] as Map, exp = d['expenses'] as Map, res = d['result'] as Map;
          final ar = d['receivables'] as Map, ap = d['payables'] as Map, pay = d['payroll'] as Map;
          return ListView(padding: const EdgeInsets.all(12), children: [
            Text('من ${d['weekStart']} إلى ${d['weekEnd']}  •  ${d['baseCurrency']}', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
            Row(children: [
              _big('المبيعات', _n(sales['total']), Theme.of(context).colorScheme.primaryContainer),
              _big('نتيجة الأسبوع', _n(res['net']), (double.tryParse('${res['net']}') ?? 0) < 0 ? Colors.red.shade100 : Colors.green.shade100),
            ]),
            Row(children: [
              FilledButton.icon(onPressed: () async {
                final r = await guarded(context, () => api.get('/v1/weekly-reports/$id'));
                if (r != null && context.mounted) await _whatsapp(context, r['data'] as Map);
              }, icon: const Icon(Icons.send), label: const Text('إرسال بالواتساب')),
              const SizedBox(width: 8),
              FilledButton.tonalIcon(onPressed: () async {
                final b = await guarded(context, () => api.getBytes('/v1/weekly-reports/$id/pdf'));
                if (b != null) await sharer(Uint8List.fromList(b), 'weekly-report.pdf');
              }, icon: const Icon(Icons.picture_as_pdf), label: const Text('PDF')),
            ]),
            _sec(context, 'الأداء', [
              _kv('المبيعات (${sales['count']} فاتورة)', '${_n(sales['total'])}${_chg(sales['changePct'])}'),
              _kv('المشتريات (${pur['count']} فاتورة)', '${_n(pur['total'])}${_chg(pur['changePct'])}'),
              _kv('المصروفات (${exp['count']})', '${_n(exp['total'])}${_chg(exp['changePct'])}'),
              const Divider(),
              _kv('نتيجة الأسبوع المحاسبية', _n(res['net'])),
              Text('${res['note']}', style: const TextStyle(fontSize: 12)),
            ]),
            _sec(context, 'الأوزان المعتمدة', [
              if ((d['weights'] as List).isEmpty) const Text('لا توجد'),
              for (final w in (d['weights'] as List).cast<Map>()) _kv('${w['operation']} (${w['tickets']} تذكرة)', '${_n(w['netKg'])} كغم'),
            ]),
            _sec(context, 'الصناديق', [for (final b in (d['cashboxes'] as List).cast<Map>()) _kv('${b['name']}', _n(b['balance']))]),
            _sec(context, 'ديون الزبائن', [
              _kv('الإجمالي', _n(ar['total'])), _kv('المتأخر', _n(ar['overdue'])),
              for (final x in (ar['top'] as List).cast<Map>()) _kv('• ${x['name']}', _n(x['total'])),
            ]),
            _sec(context, 'ديون الموردين', [
              _kv('الإجمالي', _n(ap['total'])), _kv('المتأخر', _n(ap['overdue'])),
              for (final x in (ap['top'] as List).cast<Map>()) _kv('• ${x['name']}', _n(x['total'])),
            ]),
            _sec(context, 'الشيكات (خلال 7 أيام أو متأخرة)', [
              _kv('مستلمة (${(d['chequesIn'] as Map)['count']})', _n((d['chequesIn'] as Map)['total'])),
              _kv('صادرة (${(d['chequesOut'] as Map)['count']})', _n((d['chequesOut'] as Map)['total'])),
            ]),
            _sec(context, 'تنبيهات المخزون', [
              if ((d['lowStock'] as List).isEmpty && (d['negativeStock'] as List).isEmpty) const Text('لا توجد تنبيهات'),
              for (final x in (d['lowStock'] as List).cast<Map>()) _kv('${x['item']}', '${_n(x['qty'])} < ${_n(x['minStock'])}'),
              for (final x in (d['negativeStock'] as List).cast<Map>()) _kv('${x['item']} (سالب)', _n(x['qty'])),
            ]),
            _sec(context, 'الأجور والموافقات', [
              _kv('أجور مستحقة للعمال', _n(pay['wagesDue'])), _kv('سلف قائمة على العمال', _n(pay['advancesOutstanding'])), _kv('بانتظار الاعتماد', '${d['pendingApprovals']}'),
            ]),
          ]);
        },
      ),
    );
  }
}

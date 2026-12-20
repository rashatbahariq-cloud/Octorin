// ignore_for_file: curly_braces_in_flow_control_structures
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'payroll_page.dart';
import 'package:uuid/uuid.dart';
import 'common.dart';
import 'online.dart';

/// A small form dialog: returns the entered values, or null when cancelled. Required fields must be filled.
class FieldSpec {
  const FieldSpec(
    this.key,
    this.label, {
    this.number = false,
    this.required = true,
    this.initial,
    this.date = false,
  });
  final String key, label;
  final bool number, required, date;
  /// pre-filled value (e.g. a due date 30 days ahead) so the user only changes it when it is different
  final String? initial;
}

Future<Map<String, String>?> askFields(
  BuildContext context,
  String title,
  List<FieldSpec> fields,
) {
  final ctl = {for (final f in fields) f.key: TextEditingController(text: f.initial ?? '')};
  return showDialog<Map<String, String>>(
    context: context,
    builder: (c) => AlertDialog(
      title: Text(title),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (var i = 0; i < fields.length; i++)
              Padding(
                padding: const EdgeInsets.only(top: 12),
                child: TextField(
                  controller: ctl[fields[i].key],
                  autofocus: i == 0,
                  style: TextStyle(fontSize: fields[i].number ? 24 : 18, fontWeight: fields[i].number ? FontWeight.bold : FontWeight.normal),
                  keyboardType: fields[i].number ? const TextInputType.numberWithOptions(decimal: true) : TextInputType.text,
                  decoration: InputDecoration(
                    labelText: fields[i].label + (fields[i].required ? '' : ' (اختياري)'),
                    suffixIcon: fields[i].date
                        ? IconButton(
                            tooltip: 'اختيار من التقويم',
                            icon: const Icon(Icons.calendar_month),
                            onPressed: () async {
                              final cur = DateTime.tryParse(ctl[fields[i].key]!.text) ?? DateTime.now();
                              final d = await showDatePicker(context: c, initialDate: cur, firstDate: DateTime(2020), lastDate: DateTime(2100));
                              if (d != null) ctl[fields[i].key]!.text = d.toIso8601String().substring(0, 10);
                            },
                          )
                        : null,
                  ),
                ),
              ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(c),
          child: const Text('إلغاء'),
        ),
        FilledButton(
          onPressed: () {
            final v = {for (final f in fields) f.key: ctl[f.key]!.text.trim()};
            if (fields.any((f) => f.required && v[f.key]!.isEmpty)) return;
            Navigator.pop(c, v);
          },
          child: const Text('حفظ'),
        ),
      ],
    ),
  );
}

Future<String?> pickMaster(
  BuildContext context,
  String title,
  List<Map<String, dynamic>> rows, {
  bool autoSingle = false,
}) async {
  // a cashbox is not a person: with only one, nobody needs to be asked
  if (autoSingle && rows.length == 1) return rows.first['id'] as String;
  return _pickMasterDialog(context, title, rows);
}

Future<String?> _pickMasterDialog(
  BuildContext context,
  String title,
  List<Map<String, dynamic>> rows,
) => showDialog<String>(
  context: context,
  builder: (c) => SimpleDialog(
    title: Text(title),
    children: [
      if (rows.isEmpty)
        const Padding(
          padding: EdgeInsets.all(16),
          child: Text('لا توجد بيانات محفوظة — اتصل بالإنترنت للمزامنة'),
        ),
      for (final r in rows)
        SimpleDialogOption(
          onPressed: () => Navigator.pop(c, r['id'] as String),
          child: Text('${r['name_ar']}'),
        ),
    ],
  ),
);

// ───────────── cheques ─────────────
String _in30() => DateTime.now().add(const Duration(days: 30)).toIso8601String().substring(0, 10);

class ChequesPage extends StatefulWidget {
  const ChequesPage({super.key});
  @override
  State<ChequesPage> createState() => _ChequesPageState();
}

class _ChequesPageState extends State<ChequesPage> {
  int _rev = 0;
  static const _status = {
    'pending': 'معلّق',
    'cleared': 'مصروف',
    'bounced': 'مرتجع',
  };

  Future<void> _add(String direction) async {
    final app = Scope.of(context);
    final party = await pickMaster(
      context,
      direction == 'in' ? 'الزبون' : 'المورد',
      app.db.list(direction == 'in' ? 'customers' : 'suppliers'),
    );
    if (party == null || !mounted) return;
    final v = await askFields(
      context,
      direction == 'in' ? 'شيك مستلم' : 'شيك صادر',
      [
        const FieldSpec('chequeNo', 'رقم الشيك'),
        const FieldSpec('bankName', 'المصرف', required: false),
        const FieldSpec('amount', 'المبلغ', number: true),
        FieldSpec('dueDate', 'تاريخ الاستحقاق', date: true, initial: _in30()),
      ],
    );
    if (v == null || !mounted) return;
    final r = await guarded(
      context,
      () => app.api.post('/v1/cheques', {
        'direction': direction,
        'partyId': party,
        'chequeNo': v['chequeNo'],
        if (v['bankName']!.isNotEmpty) 'bankName': v['bankName'],
        'amount': v['amount'],
        'dueDate': v['dueDate'],
        'clientUuid': const Uuid().v4(),
      }),
      ok: 'سُجّل الشيك',
    );
    if (r != null) setState(() => _rev++);
  }

  Future<void> _clear(Map<String, dynamic> ch) async {
    final app = Scope.of(context);
    final box = await pickMaster(
      context,
      'الصندوق / المصرف',
      app.db.list('cashboxes'),
      autoSingle: true,
    );
    if (box == null || !mounted) return;
    final r = await guarded(
      context,
      () => app.api.post('/v1/cheques/${ch['id']}/clear', {'cashboxId': box}),
      ok: 'تم صرف الشيك',
    );
    if (r != null) setState(() => _rev++);
  }

  Future<void> _bounce(Map<String, dynamic> ch) async {
    final v = await askFields(context, 'ارتجاع الشيك', const [
      FieldSpec('reason', 'سبب الارتجاع'),
    ]);
    if (v == null || !mounted) return;
    final r = await guarded(
      context,
      () => Scope.of(
        context,
      ).api.post('/v1/cheques/${ch['id']}/bounce', {'reason': v['reason']}),
      ok: 'سُجّل الارتجاع وأُعيد الرصيد للطرف',
    );
    if (r != null) setState(() => _rev++);
  }

  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('الشيكات المؤجلة')),
      floatingActionButton: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          FloatingActionButton.extended(
            heroTag: 'in',
            icon: const Icon(Icons.call_received),
            label: const Text('شيك مستلم'),
            onPressed: () => _add('in'),
          ),
          const SizedBox(height: 8),
          FloatingActionButton.extended(
            heroTag: 'out',
            icon: const Icon(Icons.call_made),
            label: const Text('شيك صادر'),
            onPressed: () => _add('out'),
          ),
        ],
      ),
      body: KeyedSubtree(
        key: ValueKey(_rev),
        child: RemoteList(
          load: () => app.api.getList('/v1/cheques'),
          empty: 'لا توجد شيكات',
          itemBuilder: (c, ch, _) {
            final incoming = ch['direction'] == 'in';
            final pending = ch['status'] == 'pending';
            return Card(
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Row(children: [
                    Icon(incoming ? Icons.call_received : Icons.call_made, size: 30, color: incoming ? Colors.green.shade700 : Colors.orange.shade800),
                    const SizedBox(width: 10),
                    Expanded(child: Text('${ch['party_name'] ?? ''}', style: const TextStyle(fontSize: 19, fontWeight: FontWeight.bold))),
                    Chip(label: Text('${_status[ch['status']]}', style: const TextStyle(fontSize: 14))),
                  ]),
                  Text(fmt(double.parse('${ch['amount']}')), style: const TextStyle(fontSize: 26, fontWeight: FontWeight.bold)),
                  Text('شيك ${ch['cheque_no']} • استحقاق ${'${ch['due_date']}'.substring(0, 10)} • ${incoming ? 'مستلم' : 'صادر'}', style: const TextStyle(fontSize: 15)),
                  if (pending) ...[
                    const SizedBox(height: 10),
                    Row(children: [
                      Expanded(child: FilledButton(onPressed: () => _clear(ch), child: const Text('صرف'))),
                      const SizedBox(width: 10),
                      Expanded(child: OutlinedButton(style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(60), textStyle: const TextStyle(fontSize: 20, fontFamily: 'NotoNaskh')), onPressed: () => _bounce(ch), child: const Text('ارتجاع'))),
                    ]),
                  ],
                ]),
              ),
            );
          },
        ),
      ),
    );
  }
}

// ───────────── workers (payroll-lite) ─────────────
class WorkersPage extends StatefulWidget {
  const WorkersPage({super.key});
  @override
  State<WorkersPage> createState() => _WorkersPageState();
}

class _WorkersPageState extends State<WorkersPage> {
  int _rev = 0;

  Future<void> _new() async {
    final v = await askFields(context, 'عامل جديد', const [
      FieldSpec('code', 'الرمز'),
      FieldSpec('nameAr', 'الاسم'),
      FieldSpec('dailyWage', 'الأجر اليومي', number: true),
    ]);
    if (v == null || !mounted) return;
    final r = await guarded(
      context,
      () => Scope.of(context).api.post('/v1/workers', {
        'code': v['code'],
        'nameAr': v['nameAr'],
        'dailyWage': v['dailyWage'],
      }),
      ok: 'أُضيف العامل',
    );
    if (r != null) setState(() => _rev++);
  }

  Future<void> _entry(Map<String, dynamic> w, String kind) async {
    final app = Scope.of(context);
    Map<String, String>? v;
    String? box;
    if (kind == 'attendance') {
      v = await askFields(context, 'تسجيل حضور — ${w['name_ar']}', const [
        FieldSpec('days', 'عدد الأيام', number: true),
      ]);
    } else {
      box = await pickMaster(context, 'الصندوق', app.db.list('cashboxes'), autoSingle: true);
      if (box == null || !mounted) return;
      v = kind == 'advance'
          ? await askFields(context, 'سلفة — ${w['name_ar']}', const [
              FieldSpec('amount', 'المبلغ', number: true),
            ])
          : await askFields(context, 'صرف أجور — ${w['name_ar']}', const [
              FieldSpec('amount', 'المبلغ النقدي', number: true),
              FieldSpec(
                'recoverAdvance',
                'استرداد من السلف',
                number: true,
                required: false,
              ),
            ]);
    }
    if (v == null || !mounted) return;
    final body = <String, dynamic>{
      'kind': kind,
      'clientUuid': const Uuid().v4(),
    };
    if (kind == 'attendance') body['days'] = double.parse(v['days']!);
    if (v['amount'] != null) body['amount'] = v['amount'];
    if ((v['recoverAdvance'] ?? '').isNotEmpty)
      body['recoverAdvance'] = v['recoverAdvance'];
    if (box != null) body['cashboxId'] = box;
    final r = await guarded(
      context,
      () => app.api.post('/v1/workers/${w['id']}/entries', body),
      ok: 'سُجّل',
    );
    if (r != null) setState(() => _rev++);
  }

  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    return Scaffold(
      appBar: AppBar(
        title: const Text('العمال والأجور'),
        actions: [
          IconButton(
            tooltip: 'كشف الرواتب',
            icon: const Icon(Icons.receipt_long),
            onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const PayrollPage())),
          ),
        ],
      ),
      floatingActionButton: FloatingActionButton.extended(
        icon: const Icon(Icons.person_add),
        label: const Text('عامل جديد'),
        onPressed: _new,
      ),
      body: KeyedSubtree(
        key: ValueKey(_rev),
        child: RemoteList(
          load: () => app.api.getList('/v1/workers'),
          empty: 'لا يوجد عمال',
          itemBuilder: (c, w, _) => Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Text('${w['name_ar']}', style: const TextStyle(fontSize: 21, fontWeight: FontWeight.bold)),
                const SizedBox(height: 6),
                Text('مستحق له: ${fmt(double.parse('${w['wagesDue']}'))}', style: const TextStyle(fontSize: 18)),
                Text('سلف عليه: ${fmt(double.parse('${w['advancesOutstanding']}'))}', style: TextStyle(fontSize: 16, color: Colors.orange.shade900)),
                const SizedBox(height: 10),
                Row(children: [
                  Expanded(child: FilledButton.tonal(style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(54)), onPressed: () => _entry(w, 'attendance'), child: const Text('حضور'))),
                  const SizedBox(width: 8),
                  Expanded(child: FilledButton.tonal(style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(54)), onPressed: () => _entry(w, 'advance'), child: const Text('سلفة'))),
                  const SizedBox(width: 8),
                  Expanded(child: FilledButton(style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(54)), onPressed: () => _entry(w, 'payment'), child: const Text('صرف أجور'))),
                ]),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}

// ───────────── equipment ─────────────
class EquipmentPage extends StatefulWidget {
  const EquipmentPage({super.key});
  @override
  State<EquipmentPage> createState() => _EquipmentPageState();
}

class _EquipmentPageState extends State<EquipmentPage> {
  int _rev = 0;
  Future<void> _new() async {
    final v = await askFields(context, 'معدة جديدة', const [FieldSpec('nameAr', 'اسم المعدة (مثل: مكبس ١)')]);
    if (v == null || !mounted) return;
    final api = Scope.of(context).api;
    final r = await guarded(context, () async {
      var max = 0;
      for (final e in await api.getList('/v1/equipment')) {
        final m = RegExp(r'^EQ-(\d+)$').firstMatch('${(e as Map)['code']}');
        if (m != null && int.parse(m.group(1)!) > max) max = int.parse(m.group(1)!);
      }
      return api.post('/v1/equipment', {'code': 'EQ-${(max + 1).toString().padLeft(3, '0')}', 'nameAr': v['nameAr']});
    }, ok: 'أُضيفت المعدة');
    if (r != null) setState(() => _rev++);
  }

  Future<void> _log(Map<String, dynamic> e, String kind) async {
    final app = Scope.of(context);
    final v = await askFields(
      context,
      kind == 'breakdown'
          ? 'عطل — ${e['name_ar']}'
          : 'صيانة وقائية — ${e['name_ar']}',
      const [
        FieldSpec('hours', 'مدة التوقف بالساعات', number: true),
        FieldSpec('cost', 'التكلفة', number: true, required: false),
        FieldSpec('notes', 'ملاحظات', required: false),
      ],
    );
    if (v == null || !mounted) return;
    String? box;
    final cost = double.tryParse(v['cost'] ?? '') ?? 0;
    if (cost > 0) {
      box = await pickMaster(
        context,
        'الصندوق الذي دُفعت منه',
        app.db.list('cashboxes'),
      );
      if (box == null || !mounted) return;
    }
    final end = DateTime.now().toUtc();
    final start = end.subtract(
      Duration(minutes: (double.parse(v['hours']!) * 60).round()),
    );
    final r = await guarded(
      context,
      () => app.api.post('/v1/equipment/${e['id']}/maintenance', {
        'kind': kind,
        'startedAt': start.toIso8601String(),
        'endedAt': end.toIso8601String(),
        if (cost > 0) 'cost': v['cost'],
        if (box != null) 'cashboxId': box,
        if ((v['notes'] ?? '').isNotEmpty) 'notes': v['notes'],
        'clientUuid': const Uuid().v4(),
      }),
      ok: 'سُجّل',
    );
    if (r != null) setState(() => _rev++);
  }

  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('المعدات والصيانة')),
      floatingActionButton: FloatingActionButton.extended(
        icon: const Icon(Icons.add),
        label: const Text('معدة جديدة'),
        onPressed: _new,
      ),
      body: KeyedSubtree(
        key: ValueKey(_rev),
        child: RemoteList(
          load: () => app.api.getList('/v1/equipment'),
          empty: 'لا توجد معدات',
          itemBuilder: (c, e, _) {
            final hours = double.tryParse('${e['downtime_hours']}') ?? 0;
            final cost = double.tryParse('${e['maintenance_cost']}') ?? 0;
            return Card(
              margin: const EdgeInsets.fromLTRB(12, 6, 12, 6),
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Row(children: [
                    const Icon(Icons.precision_manufacturing, size: 30),
                    const SizedBox(width: 10),
                    Expanded(child: Text('${e['name_ar']}', style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold))),
                  ]),
                  const SizedBox(height: 8),
                  Text(
                    e['events'].toString() == '0' ? 'لا أعطال ولا صيانة مسجلة' : 'توقف ${fmt(hours)} ساعة • تكلفة الصيانة ${fmt(cost)} • ${e['events']} حدث',
                    style: const TextStyle(fontSize: 15),
                  ),
                  const SizedBox(height: 10),
                  Row(children: [
                    Expanded(child: FilledButton.icon(style: FilledButton.styleFrom(backgroundColor: Colors.red.shade700), onPressed: () => _log(e, 'breakdown'), icon: const Icon(Icons.warning_amber), label: const Text('تسجيل عطل'))),
                    const SizedBox(width: 8),
                    Expanded(child: FilledButton.tonalIcon(onPressed: () => _log(e, 'preventive'), icon: const Icon(Icons.build_circle), label: const Text('صيانة وقائية'))),
                  ]),
                ]),
              ),
            );
          },
        ),
      ),
    );
  }
}

// ───────────── reports ─────────────
/// Three plain questions: who owes us, whom do we owe, what do we earn per item. All numbers come from the server.
class ReportsPage extends StatelessWidget {
  const ReportsPage({super.key});
  @override
  Widget build(BuildContext context) => DefaultTabController(
    length: 3,
    child: Scaffold(
      appBar: AppBar(
        title: const Text('التقارير'),
        bottom: const TabBar(
          labelStyle: TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
          tabs: [Tab(text: 'ديون الزبائن'), Tab(text: 'ديون الموردين'), Tab(text: 'أرباح الأصناف')],
        ),
      ),
      body: const TabBarView(
        children: [
          _AgingTab(path: '/v1/reports/ar-aging', title: 'إجمالي ما لنا عند الزبائن', empty: 'لا توجد ديون على الزبائن'),
          _AgingTab(path: '/v1/reports/ap-aging', title: 'إجمالي ما علينا للموردين', empty: 'لا توجد ديون للموردين'),
          _ProfitTab(),
        ],
      ),
    ),
  );
}

class _AgingTab extends StatelessWidget {
  const _AgingTab({required this.path, required this.title, required this.empty});
  final String path, title, empty;
  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    final cs = Theme.of(context).colorScheme;
    return FutureBuilder<Map<String, dynamic>>(
      future: app.api.get(path),
      builder: (c, s) {
        if (s.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
        if (s.hasError) return const Center(child: Text('تعذر تحميل التقرير — يلزم اتصال بالخادم'));
        final d = s.data!;
        final rows = (d['rows'] as List).cast<Map>();
        double n(Object? v) => double.parse('$v');
        return ListView(
          padding: const EdgeInsets.all(12),
          children: [
            Card(
              color: cs.primaryContainer,
              child: Padding(
                padding: const EdgeInsets.all(18),
                child: Column(children: [
                  Text(title, style: const TextStyle(fontSize: 16)),
                  const SizedBox(height: 4),
                  Text(fmt(n(d['grandTotal'])), style: const TextStyle(fontSize: 32, fontWeight: FontWeight.bold)),
                ]),
              ),
            ),
            for (final r in rows)
              Card(
                child: ExpansionTile(
                  title: Text('${r['partyName']}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                  subtitle: n(r['d90_plus']) > 0 ? Text('منه متأخر أكثر من 90 يوماً: ${fmt(n(r['d90_plus']))}', style: TextStyle(color: cs.error)) : null,
                  trailing: Text(fmt(n(r['total'])), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                  childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
                  children: [
                    for (final e in [('غير مستحق بعد', 'current'), ('متأخر 1–30 يوماً', 'd1_30'), ('متأخر 31–60 يوماً', 'd31_60'), ('متأخر 61–90 يوماً', 'd61_90'), ('متأخر أكثر من 90 يوماً', 'd90_plus')])
                      if (n(r[e.$2]) != 0)
                        Padding(padding: const EdgeInsets.symmetric(vertical: 3), child: Row(children: [Expanded(child: Text(e.$1)), Text(fmt(n(r[e.$2])), style: const TextStyle(fontWeight: FontWeight.bold))])),
                  ],
                ),
              ),
            if (rows.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Center(child: Text(empty, style: const TextStyle(fontSize: 16)))),
          ],
        );
      },
    );
  }
}

class _ProfitTab extends StatelessWidget {
  const _ProfitTab();
  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    double n(Object? v) => double.parse('$v');
    return RemoteList(
      load: () => app.api.getList('/v1/reports/item-profit'),
      empty: 'لا توجد مبيعات',
      itemBuilder: (c, r, _) {
        final profit = n(r['grossProfit']);
        return Card(
          margin: const EdgeInsets.fromLTRB(12, 6, 12, 6),
          child: Padding(
            padding: const EdgeInsets.all(14),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Expanded(child: Text('${r['name']}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold))),
                Text(fmt(profit), style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold, color: profit < 0 ? Colors.red : Colors.green.shade700)),
              ]),
              const SizedBox(height: 6),
              Text('الربح${r['marginPct'] != null ? ' (${r['marginPct']}٪)' : ''}', style: const TextStyle(fontSize: 13)),
              const Divider(),
              Text('الكمية ${fmt(n(r['qty']))}   •   المبيعات ${fmt(n(r['revenue']))}   •   التكلفة ${fmt(n(r['cogs']))}'),
            ]),
          ),
        );
      },
    );
  }
}

// ───────────── money tools: currency exchange + customer refund ─────────────
class MoneyToolsPage extends StatelessWidget {
  const MoneyToolsPage({super.key});

  Future<void> _exchange(BuildContext context) async {
    final app = Scope.of(context);
    final boxes = app.db.list('cashboxes');
    final from = await pickMaster(context, 'من صندوق (يُنقص)', boxes);
    if (from == null || !context.mounted) return;
    final to = await pickMaster(
      context,
      'إلى صندوق (يزيد)',
      boxes.where((b) => b['id'] != from).toList(),
    );
    if (to == null || !context.mounted) return;
    final v = await askFields(context, 'مصارفة عملة', const [
      FieldSpec('fromAmount', 'المبلغ الخارج', number: true),
      FieldSpec('toAmount', 'المبلغ الداخل', number: true),
      FieldSpec(
        'fromRate',
        'سعر الصرف للعملة الخارجة (إن لم يكن مسجلاً)',
        number: true,
        required: false,
      ),
    ]);
    if (v == null || !context.mounted) return;
    final r = await guarded(
      context,
      () => app.api.post('/v1/cash/exchange', {
        'fromCashboxId': from,
        'toCashboxId': to,
        'fromAmount': v['fromAmount'],
        'toAmount': v['toAmount'],
        if ((v['fromRate'] ?? '').isNotEmpty) 'fromRate': v['fromRate'],
        'clientUuid': const Uuid().v4(),
      }),
    );
    if (r != null && context.mounted)
      snack(
        context,
        'تمت المصارفة — فرق الصرف المسجّل: ${fmt(double.parse('${r['fx_difference']}'))}',
      );
  }

  Future<void> _refund(BuildContext context) async {
    final app = Scope.of(context);
    final cust = await pickMaster(context, 'الزبون', app.db.list('customers'));
    if (cust == null || !context.mounted) return;
    final box = await pickMaster(context, 'الصندوق', app.db.list('cashboxes'));
    if (box == null || !context.mounted) return;
    final v = await askFields(context, 'استرداد نقدي لزبون', const [
      FieldSpec('amount', 'المبلغ', number: true),
      FieldSpec('reason', 'السبب'),
    ]);
    if (v == null || !context.mounted) return;
    await guarded(
      context,
      () => app.api.post('/v1/refunds', {
        'customerId': cust,
        'cashboxId': box,
        'amount': v['amount'],
        'reason': v['reason'],
        'clientUuid': const Uuid().v4(),
      }),
      ok: 'تم الاسترداد',
    );
  }

  Future<void> _applyAdvance(BuildContext context) async {
    final app = Scope.of(context);
    final v = await askFields(context, 'تطبيق عربون على مستند', const [
      FieldSpec('docId', 'معرّف المستند (من تفاصيل الفاتورة/الشراء)'),
      FieldSpec('amount', 'المبلغ', number: true),
    ]);
    if (v == null || !context.mounted) return;
    final sale = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('نوع المستند'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(c, false),
            child: const Text('أمر شراء'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(c, true),
            child: const Text('فاتورة بيع'),
          ),
        ],
      ),
    );
    if (sale == null || !context.mounted) return;
    await guarded(
      context,
      () => app.api.post('/v1/advances/apply', {
        'docType': sale ? 'sales_invoice' : 'purchase',
        'docId': v['docId'],
        'amount': v['amount'],
      }),
      ok: 'طُبّق العربون',
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('أدوات مالية')),
    body: ListView(
      padding: const EdgeInsets.all(12),
      children: [
        Card(
          child: ListTile(
            leading: const Icon(Icons.currency_exchange),
            title: const Text('مصارفة بين صندوقين بعملتين'),
            subtitle: const Text('يسجّل ربح/خسارة فرق الصرف تلقائياً'),
            onTap: () => _exchange(context),
          ),
        ),
        Card(
          child: ListTile(
            leading: const Icon(Icons.undo),
            title: const Text('استرداد نقدي لزبون'),
            subtitle: const Text('فقط من رصيده الدائن (مرتجع أو عربون)'),
            onTap: () => _refund(context),
          ),
        ),
        Card(
          child: ListTile(
            leading: const Icon(Icons.savings),
            title: const Text('تطبيق عربون على فاتورة/شراء'),
            onTap: () => _applyAdvance(context),
          ),
        ),
      ],
    ),
  );
}

// ───────────── weighing helpers ─────────────
/// Asks for an optional quality deduction (moisture / impurities) just before a weight ticket is approved.
Future<Map<String, String>?> askDeduction(BuildContext context, {String? suggestedPct}) async {
  final pct = TextEditingController(text: suggestedPct ?? ''), reason = TextEditingController(text: suggestedPct == null ? '' : 'استقطاع حسب سياسة المعمل');
  return showDialog<Map<String, String>>(
    context: context,
    builder: (c) => AlertDialog(
      title: const Text('اعتماد التذكرة'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Text(
            'خصم الجودة (رطوبة/شوائب) يُنقص الوزن المحاسب عليه دون تغيير الصافي المقاس.',
          ),
          TextField(
            controller: pct,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            decoration: const InputDecoration(
              labelText: 'نسبة الخصم ٪ (اتركه فارغاً لعدم الخصم)',
            ),
          ),
          TextField(
            controller: reason,
            decoration: const InputDecoration(labelText: 'سبب الخصم'),
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(c),
          child: const Text('إلغاء'),
        ),
        FilledButton(
          onPressed: () {
            final p = double.tryParse(pct.text.trim());
            if (pct.text.trim().isNotEmpty && (p == null || p < 0 || p >= 100))
              return;
            if ((p ?? 0) > 0 && reason.text.trim().length < 3) return;
            Navigator.pop(c, {
              if ((p ?? 0) > 0) 'deductionPct': pct.text.trim(),
              if ((p ?? 0) > 0) 'deductionReason': reason.text.trim(),
            });
          },
          child: const Text('اعتماد'),
        ),
      ],
    ),
  );
}

typedef BytesSharer = Future<void> Function(Uint8List bytes, String filename);

import 'package:flutter/material.dart';
import 'package:uuid/uuid.dart';
import 'common.dart';
import 'online.dart';

class ProductionPage extends StatelessWidget {
  const ProductionPage({super.key});
  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('الإنتاج')),
      floatingActionButton: FloatingActionButton.extended(icon: const Icon(Icons.add), label: const Text('أمر إنتاج'), onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const NewProductionPage()))),
      body: RemoteList(
        load: () => app.api.getList('/v1/production/orders'),
        empty: 'لا توجد أوامر إنتاج',
        itemBuilder: (c, o, reload) => ListTile(
          leading: const Icon(Icons.precision_manufacturing),
          title: Text('${o['number']}'),
          subtitle: Text('${st(o['status'])} • ${o['production_date'].toString().substring(0, 10)}'),
          onTap: () async {
            await Navigator.of(c).push(MaterialPageRoute(builder: (_) => ProductionDetailPage(id: o['id'] as String)));
            reload();
          },
        ),
      ),
    );
  }
}

class NewProductionPage extends StatefulWidget {
  const NewProductionPage({super.key});
  @override
  State<NewProductionPage> createState() => _NewProductionPageState();
}

class _NewProductionPageState extends State<NewProductionPage> {
  final _form = GlobalKey<FormState>();
  String? _in, _out;
  final _id = const Uuid().v4();
  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('أمر إنتاج جديد')),
      body: Form(
        key: _form,
        child: ListView(padding: const EdgeInsets.all(16), children: [
          const Text('من أين تُسحب المواد الخام، وأين يُحفظ المنتج الجاهز؟', style: TextStyle(fontSize: 18)),
          const SizedBox(height: 16),
          MasterDropdown(label: 'مخزن المواد الخام', rows: app.db.list('warehouses'), value: _in, onChanged: (v) => _in = v),
          const SizedBox(height: 14),
          MasterDropdown(label: 'مخزن المنتج التام', rows: app.db.list('warehouses'), value: _out, onChanged: (v) => _out = v),
          const SizedBox(height: 16),
          FilledButton(
            onPressed: () async {
              if (!_form.currentState!.validate()) return;
              final o = await guarded(context, () => app.api.post('/v1/production/orders', {'inputWarehouseId': _in, 'outputWarehouseId': _out, 'clientUuid': _id}));
              if (o != null && context.mounted) Navigator.of(context).pushReplacement(MaterialPageRoute(builder: (_) => ProductionDetailPage(id: o['id'] as String)));
            },
            child: const Text('إنشاء'),
          ),
        ]),
      ),
    );
  }
}

class _Row {
  String kind = 'good';
  String? item;
  final qty = TextEditingController();
}

class _CostRow {
  String type = 'labor_fixed';
  final amount = TextEditingController();
}

/// Completing an order posts stock and accounting atomically ON THE SERVER; the phone only sends what was consumed and produced.
class ProductionDetailPage extends StatefulWidget {
  const ProductionDetailPage({super.key, required this.id});
  final String id;
  @override
  State<ProductionDetailPage> createState() => _ProductionDetailPageState();
}

class _ProductionDetailPageState extends State<ProductionDetailPage> {
  Map<String, dynamic>? _o;
  final _inputs = <_Row>[_Row()..kind = 'input'];
  final _outputs = <_Row>[_Row()];
  final _costs = <_CostRow>[];
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  Future<void> _load() async {
    final app = Scope.of(context);
    final o = await guarded(context, () => app.api.get('/v1/production/orders/${widget.id}'));
    if (o != null && mounted) setState(() => _o = o);
  }

  Future<void> _complete() async {
    final inputs = <Map<String, dynamic>>[];
    for (final r in _inputs) {
      final q = parseAmount(r.qty.text);
      if (r.item == null || q == null) return snack(context, 'أكمل صنف وكمية كل مادة خام');
      inputs.add({'itemId': r.item, 'qty': q});
    }
    final outputs = <Map<String, dynamic>>[];
    for (final r in _outputs) {
      final q = parseAmount(r.qty.text);
      final needsItem = r.kind == 'good' || r.kind == 'scrap';
      if (q == null || (needsItem && r.item == null)) return snack(context, 'أكمل بيانات كل ناتج');
      outputs.add({'kind': r.kind, if (needsItem) 'itemId': r.item, 'qty': q});
    }
    final costs = <Map<String, dynamic>>[];
    for (final c in _costs) {
      final a = parseAmount(c.amount.text);
      if (a == null) return snack(context, 'أدخل مبلغ كل تكلفة');
      costs.add({'costType': c.type, 'amount': a});
    }
    final app = Scope.of(context);
    setState(() => _busy = true);
    final r = await guarded(context, () => app.api.post('/v1/production/orders/${widget.id}/complete', {'inputs': inputs, 'outputs': outputs, 'costs': costs}), ok: 'اكتمل الإنتاج وتم ترحيل المخزون والقيود');
    if (!mounted) return;
    setState(() => _busy = false);
    if (r != null) await _load();
  }

  static const _big = TextStyle(fontSize: 22, fontWeight: FontWeight.bold);
  static const _kinds = {'good': 'منتج تام', 'scrap': 'خردة مستردة', 'waste': 'هدر', 'reject': 'مرفوض'};

  double _sum(List<_Row> rows) => rows.fold(0.0, (a, r) => a + (double.tryParse(parseAmount(r.qty.text) ?? '') ?? 0));

  Widget _step(BuildContext context, String n, String title) => Padding(
        padding: const EdgeInsets.fromLTRB(0, 18, 0, 8),
        child: Row(children: [
          CircleAvatar(radius: 15, child: Text(n, style: const TextStyle(fontWeight: FontWeight.bold))),
          const SizedBox(width: 10),
          Text(title, style: const TextStyle(fontSize: 19, fontWeight: FontWeight.bold)),
        ]),
      );

  @override
  Widget build(BuildContext context) {
    final o = _o;
    final app = Scope.of(context);
    final items = app.db.list('items');
    final names = {for (final i in items) i['id'] as String: '${i['name_ar']}'};
    final raw = items.where((i) => i['kind'] == 'raw_material' || i['kind'] == 'scrap' || i['kind'] == 'consumable').toList();
    final outItems = items.where((i) => i['kind'] == 'finished_product' || i['kind'] == 'scrap').toList();
    final inSum = _sum(_inputs), outSum = _sum(_outputs), diff = inSum - outSum;
    final balanced = inSum > 0 && diff.abs() < 0.0001;
    return Scaffold(
      appBar: AppBar(title: Text(o == null ? 'أمر إنتاج' : '${o['number']}')),
      body: o == null
          ? const Center(child: CircularProgressIndicator())
          : ListView(padding: const EdgeInsets.all(16), children: [
              Card(color: Theme.of(context).colorScheme.secondaryContainer, child: ListTile(leading: const Icon(Icons.precision_manufacturing, size: 32), title: Text('الحالة: ${st(o['status'])}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold)))),
              if (o['status'] != 'draft') ...[
                for (final i in (o['inputs'] as List).cast<Map>()) ListTile(leading: const Icon(Icons.arrow_downward), title: Text('دخل: ${names[i['item_id']] ?? i['item_id']}'), trailing: Text('${i['qty']}', style: _big)),
                for (final i in (o['outputs'] as List).cast<Map>()) ListTile(leading: const Icon(Icons.arrow_upward), title: Text('خرج (${_kinds[i['kind']] ?? i['kind']})${i['item_id'] == null ? '' : ': ${names[i['item_id']] ?? i['item_id']}'}'), trailing: Text('${i['qty']}', style: _big)),
              ],
              if (o['status'] == 'draft') ...[
                _step(context, '١', 'ماذا دخل المكبس؟ (المواد الخام)'),
                for (final r in _inputs) _row(r, raw, showKind: false),
                TextButton.icon(onPressed: () => setState(() => _inputs.add(_Row()..kind = 'input')), icon: const Icon(Icons.add), label: const Text('مادة أخرى')),
                _step(context, '٢', 'ماذا خرج؟ (النواتج)'),
                for (final r in _outputs) _row(r, outItems, showKind: true),
                TextButton.icon(onPressed: () => setState(() => _outputs.add(_Row())), icon: const Icon(Icons.add), label: const Text('ناتج آخر')),
                Card(
                  color: balanced ? Colors.green.shade50 : Colors.amber.shade50,
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text('دخل ${fmt(inSum)}  •  خرج ${fmt(outSum)}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                      Text(inSum == 0 ? 'أدخل الكميات ليظهر التوازن' : balanced ? 'متوازن ✓' : 'الفرق ${fmt(diff.abs())} ${diff > 0 ? 'لم يُسجَّل له ناتج — سجّله هدرًا أو خردة' : 'الناتج أكبر من المدخل!'}', style: const TextStyle(fontSize: 16)),
                      const Text('(معاينة فقط — الخادم يتحقق من التوازن ويحسب التكلفة)', style: TextStyle(fontSize: 13)),
                    ]),
                  ),
                ),
                const SizedBox(height: 8),
                ExpansionTile(
                  title: const Text('تكاليف إضافية (اختياري)', style: TextStyle(fontSize: 17)),
                  maintainState: true,
                  childrenPadding: const EdgeInsets.only(bottom: 8),
                  children: [
                    for (final c in _costs)
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 6),
                        child: Row(children: [
                          Expanded(
                            child: DropdownButtonFormField<String>(
                              initialValue: c.type,
                              items: const [
                                DropdownMenuItem(value: 'labor_fixed', child: Text('أجور ثابتة')), DropdownMenuItem(value: 'labor_variable', child: Text('أجور متغيرة')),
                                DropdownMenuItem(value: 'energy', child: Text('طاقة')), DropdownMenuItem(value: 'overhead', child: Text('مصاريف عامة')), DropdownMenuItem(value: 'other', child: Text('أخرى')),
                              ],
                              onChanged: (v) => c.type = v!,
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(child: TextField(controller: c.amount, style: _big, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'المبلغ'))),
                        ]),
                      ),
                    TextButton.icon(onPressed: () => setState(() => _costs.add(_CostRow())), icon: const Icon(Icons.add), label: const Text('تكلفة')),
                  ],
                ),
                const SizedBox(height: 12),
                FilledButton.icon(icon: const Icon(Icons.check), onPressed: _busy ? null : _complete, label: Text(_busy ? '...' : 'إكمال الإنتاج')),
              ],
            ]),
    );
  }

  Widget _row(_Row r, List<Map<String, dynamic>> items, {required bool showKind}) => Card(
        margin: const EdgeInsets.symmetric(vertical: 6),
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (showKind) ...[
              Wrap(spacing: 8, children: [
                for (final e in _kinds.entries) ChoiceChip(label: Text(e.value, style: const TextStyle(fontSize: 16)), selected: r.kind == e.key, onSelected: (_) => setState(() => r.kind = e.key)),
              ]),
              const SizedBox(height: 10),
            ],
            if (!showKind || r.kind == 'good' || r.kind == 'scrap') ...[MasterDropdown(label: 'الصنف', rows: items, value: r.item, onChanged: (v) => r.item = v), const SizedBox(height: 12)],
            TextField(controller: r.qty, style: _big, keyboardType: TextInputType.number, onChanged: (_) => setState(() {}), decoration: const InputDecoration(labelText: 'الكمية')),
          ]),
        ),
      );
}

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
          MasterDropdown(label: 'مخزن المواد الخام', rows: app.db.list('warehouses'), value: _in, onChanged: (v) => _in = v),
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

  @override
  Widget build(BuildContext context) {
    final o = _o;
    final app = Scope.of(context);
    final items = app.db.list('items');
    final raw = items.where((i) => i['kind'] == 'raw_material' || i['kind'] == 'scrap' || i['kind'] == 'consumable').toList();
    final outItems = items.where((i) => i['kind'] == 'finished_product' || i['kind'] == 'scrap').toList();
    return Scaffold(
      appBar: AppBar(title: Text(o == null ? 'أمر إنتاج' : '${o['number']}')),
      body: o == null
          ? const Center(child: CircularProgressIndicator())
          : ListView(padding: const EdgeInsets.all(16), children: [
              Text('الحالة: ${st(o['status'])}', style: Theme.of(context).textTheme.titleMedium),
              if (o['status'] != 'draft') ...[
                for (final i in (o['inputs'] as List).cast<Map>()) Text('مُدخل: ${i['qty']} — ${i['item_id']}'),
                for (final i in (o['outputs'] as List).cast<Map>()) Text('ناتج (${i['kind']}): ${i['qty']}'),
              ],
              if (o['status'] == 'draft') ...[
                const SizedBox(height: 8),
                Text('المواد الخام المستهلكة', style: Theme.of(context).textTheme.titleSmall),
                for (final r in _inputs) _row(r, raw, showKind: false),
                TextButton.icon(onPressed: () => setState(() => _inputs.add(_Row()..kind = 'input')), icon: const Icon(Icons.add), label: const Text('مادة أخرى')),
                Text('النواتج', style: Theme.of(context).textTheme.titleSmall),
                for (final r in _outputs) _row(r, outItems, showKind: true),
                TextButton.icon(onPressed: () => setState(() => _outputs.add(_Row())), icon: const Icon(Icons.add), label: const Text('ناتج آخر')),
                Text('تكاليف التحويل (اختياري)', style: Theme.of(context).textTheme.titleSmall),
                for (final c in _costs)
                  Row(children: [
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
                    Expanded(child: TextField(controller: c.amount, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'المبلغ'))),
                  ]),
                TextButton.icon(onPressed: () => setState(() => _costs.add(_CostRow())), icon: const Icon(Icons.add), label: const Text('تكلفة')),
                const Text('الخادم يتحقق من توازن الكتل (المدخل = التام + الخردة + الهدر + المرفوض) ويحسب التكلفة.'),
                const SizedBox(height: 8),
                FilledButton(onPressed: _busy ? null : _complete, child: Text(_busy ? '...' : 'إكمال الإنتاج')),
              ],
            ]),
    );
  }

  Widget _row(_Row r, List<Map<String, dynamic>> items, {required bool showKind}) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Column(children: [
          if (showKind)
            DropdownButtonFormField<String>(
              initialValue: r.kind,
              decoration: const InputDecoration(labelText: 'النوع'),
              items: const [DropdownMenuItem(value: 'good', child: Text('منتج تام')), DropdownMenuItem(value: 'scrap', child: Text('خردة مستردة')), DropdownMenuItem(value: 'waste', child: Text('هدر')), DropdownMenuItem(value: 'reject', child: Text('مرفوض'))],
              onChanged: (v) => setState(() => r.kind = v!),
            ),
          if (!showKind || r.kind == 'good' || r.kind == 'scrap') MasterDropdown(label: 'الصنف', rows: items, value: r.item, onChanged: (v) => r.item = v),
          TextField(controller: r.qty, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'الكمية')),
        ]),
      );
}

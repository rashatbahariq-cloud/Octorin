import 'package:flutter/material.dart';
import 'common.dart';

/// Every form saves to the local queue FIRST (works offline) and then triggers a sync attempt. The server stays the authority:
/// totals shown here are only a convenience; the posted figures come from the server.
mixin SaveToQueue<T extends StatefulWidget> on State<T> {
  Future<void> saveOp(String type, Map<String, dynamic> payload) async {
    final app = Scope.of(context);
    await app.engine.enqueue(type, payload);
    app.sync();
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('حُفظت على الجهاز وستُرسل عند توفر الاتصال')));
    Navigator.of(context).pop();
  }
}

class ExpensePage extends StatefulWidget {
  const ExpensePage({super.key});
  @override
  State<ExpensePage> createState() => _ExpensePageState();
}

class _ExpensePageState extends State<ExpensePage> with SaveToQueue {
  final _form = GlobalKey<FormState>();
  final _amount = TextEditingController(), _desc = TextEditingController();
  String? _cat, _box;
  @override
  Widget build(BuildContext context) {
    final db = Scope.of(context).db;
    return Scaffold(
      appBar: AppBar(title: const Text('مصروف جديد')),
      body: Form(
        key: _form,
        child: ListView(padding: const EdgeInsets.all(16), children: [
          MasterDropdown(label: 'التصنيف', rows: db.list('expenseCategories'), value: _cat, onChanged: (v) => _cat = v),
          MasterDropdown(label: 'الصندوق', rows: db.list('cashboxes'), value: _box, onChanged: (v) => _box = v),
          TextFormField(controller: _amount, decoration: const InputDecoration(labelText: 'المبلغ'), keyboardType: TextInputType.number, validator: (v) => parseAmount(v ?? '') == null ? 'أدخل مبلغاً صحيحاً' : null),
          TextFormField(controller: _desc, decoration: const InputDecoration(labelText: 'البيان'), validator: (v) => (v ?? '').trim().length < 2 ? 'مطلوب' : null),
          const SizedBox(height: 16),
          FilledButton(
            onPressed: () {
              if (!_form.currentState!.validate()) return;
              final cat = db.list('expenseCategories').firstWhere((r) => r['id'] == _cat);
              saveOp('expense.create', {'categoryCode': cat['code'], 'cashboxId': _box, 'amount': parseAmount(_amount.text), 'description': _desc.text.trim()});
            },
            child: const Text('حفظ'),
          ),
        ]),
      ),
    );
  }
}

class SalePage extends StatefulWidget {
  const SalePage({super.key});
  @override
  State<SalePage> createState() => _SalePageState();
}

class _SalePageState extends State<SalePage> with SaveToQueue {
  final _form = GlobalKey<FormState>();
  final _qty = TextEditingController(), _price = TextEditingController(), _paid = TextEditingController(text: '0');
  String? _cust, _wh, _item, _box, _weight;
  List<Map<String, dynamic>> _weights = [];
  @override
  void initState() {
    super.initState();
    // approved, unlinked sale weight tickets (needs the network; a sale can always be saved without one)
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      try {
        final ws = await Scope.of(context).api.getList('/v1/weights?status=approved');
        if (mounted) setState(() => _weights = [for (final w in ws) Map<String, dynamic>.from(w as Map)].where((w) => w['operation_type'] == 'sale' && w['linked_doc_id'] == null).toList());
      } catch (_) {}
    });
  }

  double get _total => (double.tryParse(parseAmount(_qty.text) ?? '') ?? 0) * (double.tryParse(parseAmount(_price.text) ?? '') ?? 0);
  double get _paidV => double.tryParse(parseAmount(_paid.text) ?? '') ?? 0;
  @override
  Widget build(BuildContext context) {
    final db = Scope.of(context).db;
    return Scaffold(
      appBar: AppBar(title: const Text('فاتورة بيع')),
      body: Form(
        key: _form,
        autovalidateMode: AutovalidateMode.onUserInteraction,
        child: ListView(padding: const EdgeInsets.all(16), children: [
          MasterDropdown(label: 'الزبون (اختياري للبيع النقدي)', rows: db.list('customers'), value: _cust, optional: true, onChanged: (v) => setState(() => _cust = v)),
          MasterDropdown(label: 'المخزن', rows: db.list('warehouses'), value: _wh, onChanged: (v) => _wh = v),
          MasterDropdown(label: 'الصنف', rows: db.list('items'), value: _item, onChanged: (v) => _item = v),
          if (_weights.isNotEmpty)
            DropdownButtonFormField<String>(
              initialValue: _weight,
              decoration: const InputDecoration(labelText: 'ربط تذكرة وزن (الكمية من الصافي على الخادم)'),
              items: [const DropdownMenuItem(value: null, child: Text('بدون')), for (final w in _weights) DropdownMenuItem(value: w['id'] as String, child: Text('${w['number']} — ${w['vehicle_plate']} — ${fmt(double.parse('${w['net_kg']}'))} كغم'))],
              onChanged: (v) => setState(() => _weight = v),
            ),
          TextFormField(controller: _qty, decoration: const InputDecoration(labelText: 'الكمية'), keyboardType: TextInputType.number, onChanged: (_) => setState(() {}), validator: (v) => parseAmount(v ?? '') == null ? 'أدخل كمية صحيحة' : null),
          TextFormField(controller: _price, decoration: const InputDecoration(labelText: 'سعر الوحدة'), keyboardType: TextInputType.number, onChanged: (_) => setState(() {}), validator: (v) => parseAmount(v ?? '') == null ? 'أدخل سعراً صحيحاً' : null),
          TextFormField(controller: _paid, decoration: const InputDecoration(labelText: 'المدفوع الآن'), keyboardType: TextInputType.number, onChanged: (_) => setState(() {}), validator: (v) => (v ?? '0').trim() == '0' || parseAmount(v ?? '') != null ? null : 'مبلغ غير صحيح'),
          if (_paidV > 0) MasterDropdown(label: 'الصندوق المستلم', rows: db.list('cashboxes'), value: _box, onChanged: (v) => _box = v),
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: Text('الإجمالي (للمعاينة فقط): ${fmt(_total)} — المتبقي: ${fmt(_total - _paidV)}'
                '${_paidV > _total ? '\nالمدفوع أكبر من الإجمالي!' : ''}${_total - _paidV > 0 && _cust == null ? '\nالبيع الآجل يحتاج تحديد زبون.' : ''}'),
          ),
          FilledButton(
            onPressed: () {
              if (!_form.currentState!.validate()) return;
              if (_paidV > _total || (_total - _paidV > 0 && _cust == null)) return;
              saveOp('sale.create', {
                if (_cust != null) 'customerId': _cust,
                'warehouseId': _wh,
                if (_weight != null) 'weightId': _weight,
                'items': [{'itemId': _item, 'qty': parseAmount(_qty.text), 'unitPrice': parseAmount(_price.text)}],
                if (_paidV > 0) 'payment': {'cashboxId': _box, 'amount': parseAmount(_paid.text)},
              });
            },
            child: const Text('حفظ'),
          ),
        ]),
      ),
    );
  }
}

class ReceiptPage extends StatefulWidget {
  const ReceiptPage({super.key});
  @override
  State<ReceiptPage> createState() => _ReceiptPageState();
}

class _ReceiptPageState extends State<ReceiptPage> with SaveToQueue {
  final _form = GlobalKey<FormState>();
  final _amount = TextEditingController();
  String? _cust, _box;
  @override
  Widget build(BuildContext context) {
    final db = Scope.of(context).db;
    return Scaffold(
      appBar: AppBar(title: const Text('سند قبض من زبون')),
      body: Form(
        key: _form,
        child: ListView(padding: const EdgeInsets.all(16), children: [
          MasterDropdown(label: 'الزبون', rows: db.list('customers'), value: _cust, onChanged: (v) => _cust = v),
          MasterDropdown(label: 'الصندوق', rows: db.list('cashboxes'), value: _box, onChanged: (v) => _box = v),
          TextFormField(controller: _amount, decoration: const InputDecoration(labelText: 'المبلغ'), keyboardType: TextInputType.number, validator: (v) => parseAmount(v ?? '') == null ? 'أدخل مبلغاً صحيحاً' : null),
          const SizedBox(height: 16),
          FilledButton(
            onPressed: () {
              if (!_form.currentState!.validate()) return;
              saveOp('receipt.create', {'customerId': _cust, 'cashboxId': _box, 'amount': parseAmount(_amount.text)});
            },
            child: const Text('حفظ'),
          ),
        ]),
      ),
    );
  }
}

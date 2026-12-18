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
  final _qty = TextEditingController(), _price = TextEditingController(), _paid = TextEditingController();
  String? _cust, _wh, _item, _box, _weight;
  /// cash = paid in full, credit = nothing paid now, part = the user types what was paid
  String _mode = 'cash';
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
  double get _paidV => _mode == 'cash' ? _total : _mode == 'credit' ? 0 : (double.tryParse(parseAmount(_paid.text) ?? '') ?? 0);
  String get _paidText => _mode == 'cash' ? _total.toStringAsFixed(2) : parseAmount(_paid.text) ?? '0';
  static const _big = TextStyle(fontSize: 22, fontWeight: FontWeight.bold);
  @override
  Widget build(BuildContext context) {
    final db = Scope.of(context).db;
    final remaining = _total - _paidV;
    final needCustomer = remaining > 0;
    return Scaffold(
      appBar: AppBar(title: const Text('فاتورة بيع')),
      body: Form(
        key: _form,
        autovalidateMode: AutovalidateMode.onUserInteraction,
        child: ListView(padding: const EdgeInsets.all(16), children: [
          SegmentedButton<String>(
            segments: const [ButtonSegment(value: 'cash', label: Text('نقدي'), icon: Icon(Icons.payments)), ButtonSegment(value: 'credit', label: Text('آجل'), icon: Icon(Icons.schedule)), ButtonSegment(value: 'part', label: Text('جزئي'), icon: Icon(Icons.timelapse))],
            selected: {_mode},
            showSelectedIcon: false,
            style: const ButtonStyle(minimumSize: WidgetStatePropertyAll(Size.fromHeight(52))),
            onSelectionChanged: (v) => setState(() => _mode = v.first),
          ),
          const SizedBox(height: 16),
          MasterDropdown(label: needCustomer ? 'الزبون' : 'الزبون (اختياري للبيع النقدي)', rows: db.list('customers'), value: _cust, optional: !needCustomer, autoSelect: false, onChanged: (v) => setState(() => _cust = v)),
          const SizedBox(height: 14),
          MasterDropdown(label: 'المخزن', rows: db.list('warehouses'), value: _wh, onChanged: (v) => _wh = v),
          const SizedBox(height: 14),
          MasterDropdown(label: 'الصنف', rows: db.list('items'), value: _item, onChanged: (v) => _item = v),
          if (_weights.isNotEmpty) ...[
            const SizedBox(height: 14),
            DropdownButtonFormField<String>(
              initialValue: _weight,
              decoration: const InputDecoration(labelText: 'ربط تذكرة وزن (الكمية من الصافي على الخادم)'),
              items: [const DropdownMenuItem(value: null, child: Text('بدون')), for (final w in _weights) DropdownMenuItem(value: w['id'] as String, child: Text('${w['number']} — ${w['vehicle_plate']} — ${fmt(double.parse('${w['net_kg']}'))} كغم'))],
              onChanged: (v) => setState(() => _weight = v),
            ),
          ],
          const SizedBox(height: 14),
          TextFormField(controller: _qty, style: _big, decoration: const InputDecoration(labelText: 'الكمية'), keyboardType: TextInputType.number, onChanged: (_) => setState(() {}), validator: (v) => parseAmount(v ?? '') == null ? 'أدخل كمية صحيحة' : null),
          const SizedBox(height: 14),
          TextFormField(controller: _price, style: _big, decoration: const InputDecoration(labelText: 'سعر الوحدة'), keyboardType: TextInputType.number, onChanged: (_) => setState(() {}), validator: (v) => parseAmount(v ?? '') == null ? 'أدخل سعراً صحيحاً' : null),
          if (_mode == 'part') ...[
            const SizedBox(height: 14),
            TextFormField(controller: _paid, style: _big, decoration: const InputDecoration(labelText: 'المدفوع الآن'), keyboardType: TextInputType.number, onChanged: (_) => setState(() {}), validator: (v) => parseAmount(v ?? '') == null ? 'أدخل المبلغ المدفوع' : null),
          ],
          if (_paidV > 0) ...[const SizedBox(height: 14), MasterDropdown(label: 'الصندوق المستلم', rows: db.list('cashboxes'), value: _box, onChanged: (v) => _box = v)],
          Card(
            margin: const EdgeInsets.symmetric(vertical: 16),
            color: Theme.of(context).colorScheme.secondaryContainer,
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('الإجمالي: ${fmt(_total)}', style: const TextStyle(fontSize: 26, fontWeight: FontWeight.bold)),
                Text(_mode == 'cash' ? 'يُدفع كاملًا الآن' : 'المتبقي على الزبون: ${fmt(remaining < 0 ? 0 : remaining)}', style: const TextStyle(fontSize: 18)),
                if (_paidV > _total) const Text('المدفوع أكبر من الإجمالي!', style: TextStyle(color: Colors.red, fontSize: 18)),
                if (needCustomer && _cust == null) const Text('البيع الآجل يحتاج تحديد زبون.', style: TextStyle(color: Colors.red, fontSize: 18)),
                const Text('(للمعاينة فقط — الخادم يحسب الأرقام النهائية)', style: TextStyle(fontSize: 13)),
              ]),
            ),
          ),
          FilledButton.icon(
            icon: const Icon(Icons.check),
            onPressed: () {
              if (!_form.currentState!.validate()) return;
              if (_paidV > _total || (needCustomer && _cust == null)) return;
              saveOp('sale.create', {
                if (_cust != null) 'customerId': _cust,
                'warehouseId': _wh,
                if (_weight != null) 'weightId': _weight,
                'items': [{'itemId': _item, 'qty': parseAmount(_qty.text), 'unitPrice': parseAmount(_price.text)}],
                if (_paidV > 0) 'payment': {'cashboxId': _box, 'amount': _paidText},
              });
            },
            label: const Text('حفظ'),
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
          MasterDropdown(label: 'الزبون', rows: db.list('customers'), value: _cust, autoSelect: false, onChanged: (v) => _cust = v),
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

import 'package:flutter/material.dart';
import 'common.dart';
import 'invoice_view.dart';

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
  String? _catErr;
  static const _big = TextStyle(fontSize: 22, fontWeight: FontWeight.bold);
  @override
  Widget build(BuildContext context) {
    final db = Scope.of(context).db;
    final cats = db.list('expenseCategories');
    return Scaffold(
      appBar: AppBar(title: const Text('مصروف جديد')),
      body: Form(
        key: _form,
        child: ListView(padding: const EdgeInsets.all(16), children: [
          const Text('على ماذا صُرف؟', style: TextStyle(fontSize: 19, fontWeight: FontWeight.bold)),
          const SizedBox(height: 10),
          if (cats.isEmpty) const Text('لا توجد تصنيفات محفوظة — اتصل بالإنترنت للمزامنة'),
          Wrap(spacing: 10, runSpacing: 10, children: [
            for (final c in cats)
              ChoiceChip(
                label: Padding(padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 8), child: Text('${c['name_ar']}', style: const TextStyle(fontSize: 18))),
                selected: _cat == c['id'],
                onSelected: (_) => setState(() {
                  _cat = c['id'] as String;
                  _catErr = null;
                }),
              ),
          ]),
          // always present (empty when fine) so the widgets below keep their state when the message appears
          Padding(padding: const EdgeInsets.only(top: 6), child: Text(_catErr ?? '', style: const TextStyle(color: Colors.red, fontSize: 16))),
          const SizedBox(height: 18),
          TextFormField(controller: _amount, style: _big, decoration: const InputDecoration(labelText: 'المبلغ'), keyboardType: TextInputType.number, validator: (v) => parseAmount(v ?? '') == null ? 'أدخل مبلغاً صحيحاً' : null),
          const SizedBox(height: 14),
          MasterDropdown(label: 'الصندوق', rows: db.list('cashboxes'), value: _box, onChanged: (v) => _box = v),
          const SizedBox(height: 14),
          TextFormField(controller: _desc, decoration: const InputDecoration(labelText: 'البيان (اختياري)', helperText: 'إن تُرك فارغًا يُكتب اسم التصنيف')),
          const SizedBox(height: 20),
          FilledButton.icon(
            icon: const Icon(Icons.check),
            onPressed: () {
              if (_cat == null) setState(() => _catErr = 'اختر التصنيف');
              final ok = _form.currentState!.validate();
              if (!ok || _cat == null) return;
              final cat = cats.firstWhere((r) => r['id'] == _cat);
              final text = _desc.text.trim();
              saveOp('expense.create', {'categoryCode': cat['code'], 'cashboxId': _box, 'amount': parseAmount(_amount.text), 'description': text.length >= 2 ? text : '${cat['name_ar']}'});
            },
            label: const Text('حفظ'),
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

class _SaleLine {
  String? item;
  final qty = TextEditingController(), price = TextEditingController();
  double get qtyV => double.tryParse(parseAmount(qty.text) ?? '') ?? 0;
  double get priceV => double.tryParse(parseAmount(price.text) ?? '') ?? 0;
  double get total => qtyV * priceV;
}

class _SalePageState extends State<SalePage> with SaveToQueue {
  final _form = GlobalKey<FormState>();
  final _paid = TextEditingController();
  final _lines = <_SaleLine>[_SaleLine()];
  String? _cust, _wh, _box, _weight;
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

  double get _total => _lines.fold(0.0, (a, l) => a + l.total);
  double get _paidV => _mode == 'cash' ? _total : _mode == 'credit' ? 0 : (double.tryParse(parseAmount(_paid.text) ?? '') ?? 0);
  String get _paidText => _mode == 'cash' ? _total.toStringAsFixed(2) : parseAmount(_paid.text) ?? '0';
  static const _big = TextStyle(fontSize: 22, fontWeight: FontWeight.bold);

  /// Choosing an item fills in the price used last time for it (or the item's listed sale price), so the worker only types the quantity.
  void _pickItem(_SaleLine l, String? id) {
    setState(() {
      l.item = id;
      final master = id == null ? null : Scope.of(context).db.list('items').cast<Map<String, dynamic>?>().firstWhere((r) => r!['id'] == id, orElse: () => null);
      final listed = parseAmount('${master?['default_sale_price'] ?? ''}');
      final last = id == null ? null : Scope.of(context).recall('price:$id') ?? listed;
      if (last != null && l.price.text.isEmpty) l.price.text = last;
    });
  }

  Future<void> _save() async {
    if (!_form.currentState!.validate()) return;
    final remaining = _total - _paidV;
    if (_paidV > _total || (remaining > 0 && _cust == null)) return;
    final app = Scope.of(context);
    final db = app.db;
    for (final l in _lines) {
      app.remember('price:${l.item}', parseAmount(l.price.text));
    }
    await app.engine.enqueue('sale.create', {
      if (_cust != null) 'customerId': _cust,
      'warehouseId': _wh,
      if (_weight != null) 'weightId': _weight,
      'items': [for (final l in _lines) {'itemId': l.item, 'qty': parseAmount(l.qty.text), 'unitPrice': parseAmount(l.price.text)}],
      if (_paidV > 0) 'payment': {'cashboxId': _box, 'amount': _paidText},
    });
    app.sync();
    if (!mounted) return;
    Map<String, dynamic>? row(String table, String? id) => id == null ? null : db.list(table).cast<Map<String, dynamic>?>().firstWhere((r) => r!['id'] == id, orElse: () => null);
    final cust = row('customers', _cust);
    final data = InvoiceData(
      business: app.tenantName ?? '',
      date: DateTime.now().toIso8601String().substring(0, 10),
      customer: cust?['name_ar'] as String?,
      customerPhone: cust?['phone'] as String?,
      paid: _paidV,
      onDeviceOnly: true,
      lines: [for (final l in _lines) InvoiceLine('${row('items', l.item)?['name_ar'] ?? ''}', l.qtyV, l.priceV, unit: '${row('items', l.item)?['unit_code'] ?? ''}')],
    );
    ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('حُفظت الفاتورة على الجهاز وستُرسل عند توفر الاتصال')));
    Navigator.of(context).pushReplacement(MaterialPageRoute(builder: (_) => InvoicePage(data: data)));
  }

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
          if (_weights.isNotEmpty) ...[
            const SizedBox(height: 14),
            DropdownButtonFormField<String>(
              initialValue: _weight,
              decoration: const InputDecoration(labelText: 'ربط تذكرة وزن (الكمية من الصافي على الخادم)'),
              items: [const DropdownMenuItem(value: null, child: Text('بدون')), for (final w in _weights) DropdownMenuItem(value: w['id'] as String, child: Text('${w['number']} — ${w['vehicle_plate']} — ${fmt(double.parse('${w['net_kg']}'))} كغم'))],
              onChanged: (v) => setState(() => _weight = v),
            ),
          ],
          for (var i = 0; i < _lines.length; i++)
            Card(
              margin: const EdgeInsets.only(top: 14),
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  if (_lines.length > 1) Row(children: [Text('بند ${i + 1}', style: const TextStyle(fontSize: 17, fontWeight: FontWeight.bold)), const Spacer(), IconButton(tooltip: 'حذف البند', icon: const Icon(Icons.delete_outline), onPressed: () => setState(() => _lines.removeAt(i)))]),
                  MasterDropdown(label: 'الصنف', rows: db.list('items'), value: _lines[i].item, onChanged: (v) => _pickItem(_lines[i], v)),
                  const SizedBox(height: 12),
                  TextFormField(controller: _lines[i].qty, style: _big, decoration: const InputDecoration(labelText: 'الكمية'), keyboardType: TextInputType.number, onChanged: (_) => setState(() {}), validator: (v) => parseAmount(v ?? '') == null ? 'أدخل كمية صحيحة' : null),
                  const SizedBox(height: 12),
                  TextFormField(controller: _lines[i].price, style: _big, decoration: const InputDecoration(labelText: 'سعر الوحدة'), keyboardType: TextInputType.number, onChanged: (_) => setState(() {}), validator: (v) => parseAmount(v ?? '') == null ? 'أدخل سعراً صحيحاً' : null),
                  if (_lines[i].total > 0) Padding(padding: const EdgeInsets.only(top: 10), child: Text('مبلغ البند: ${fmt(_lines[i].total)}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold))),
                ]),
              ),
            ),
          TextButton.icon(onPressed: () => setState(() => _lines.add(_SaleLine())), icon: const Icon(Icons.add), label: const Text('إضافة صنف آخر', style: TextStyle(fontSize: 17))),
          if (_mode == 'part') ...[
            const SizedBox(height: 8),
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
          FilledButton.icon(icon: const Icon(Icons.check), onPressed: _save, label: const Text('حفظ وإصدار الفاتورة')),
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

import 'package:flutter/material.dart';
import 'common.dart';
import 'forms.dart';
import 'online.dart';

/// Purchase request: written on the device (works offline) and sent through the sync queue like sales and expenses.
class PurchasePage extends StatefulWidget {
  const PurchasePage({super.key});
  @override
  State<PurchasePage> createState() => _PurchasePageState();
}

class _PurchasePageState extends State<PurchasePage> with SaveToQueue {
  final _form = GlobalKey<FormState>();
  final _qty = TextEditingController(), _price = TextEditingController();
  String? _sup, _wh, _item;
  static const _big = TextStyle(fontSize: 22, fontWeight: FontWeight.bold);
  double get _total => (double.tryParse(parseAmount(_qty.text) ?? '') ?? 0) * (double.tryParse(parseAmount(_price.text) ?? '') ?? 0);
  @override
  Widget build(BuildContext context) {
    final db = Scope.of(context).db;
    return Scaffold(
      appBar: AppBar(title: const Text('طلب شراء')),
      body: Form(
        key: _form,
        child: ListView(padding: const EdgeInsets.all(16), children: [
          MasterDropdown(label: 'المورد', rows: db.list('suppliers'), value: _sup, autoSelect: false, onChanged: (v) => _sup = v),
          const SizedBox(height: 14),
          MasterDropdown(label: 'المخزن', rows: db.list('warehouses'), value: _wh, onChanged: (v) => _wh = v),
          const SizedBox(height: 14),
          MasterDropdown(label: 'الصنف', rows: db.list('items'), value: _item, onChanged: (v) => _item = v),
          const SizedBox(height: 14),
          TextFormField(controller: _qty, style: _big, decoration: const InputDecoration(labelText: 'الكمية'), keyboardType: TextInputType.number, onChanged: (_) => setState(() {}), validator: (v) => parseAmount(v ?? '') == null ? 'أدخل كمية صحيحة' : null),
          const SizedBox(height: 14),
          TextFormField(controller: _price, style: _big, decoration: const InputDecoration(labelText: 'سعر الوحدة'), keyboardType: TextInputType.number, onChanged: (_) => setState(() {}), validator: (v) => parseAmount(v ?? '') == null ? 'أدخل سعراً صحيحاً' : null),
          Card(
            margin: const EdgeInsets.symmetric(vertical: 16),
            color: Theme.of(context).colorScheme.secondaryContainer,
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('الإجمالي: ${fmt(_total)}', style: const TextStyle(fontSize: 26, fontWeight: FontWeight.bold)),
                const Text('يُحفظ كمسودة، ثم يُرسَل للموافقة والاستلام من «أوامر الشراء».', style: TextStyle(fontSize: 15)),
              ]),
            ),
          ),
          FilledButton.icon(
            icon: const Icon(Icons.check),
            onPressed: () {
              if (!_form.currentState!.validate()) return;
              saveOp('purchase.create', {'supplierId': _sup, 'warehouseId': _wh, 'items': [{'itemId': _item, 'qty': parseAmount(_qty.text), 'unitPrice': parseAmount(_price.text)}]});
            },
            label: const Text('حفظ'),
          ),
        ]),
      ),
    );
  }
}

/// Payment voucher to a supplier (offline-capable).
class VoucherPage extends StatefulWidget {
  const VoucherPage({super.key});
  @override
  State<VoucherPage> createState() => _VoucherPageState();
}

class _VoucherPageState extends State<VoucherPage> with SaveToQueue {
  final _form = GlobalKey<FormState>();
  final _amount = TextEditingController();
  String? _sup, _box;
  @override
  Widget build(BuildContext context) {
    final db = Scope.of(context).db;
    return Scaffold(
      appBar: AppBar(title: const Text('سند صرف لمورد')),
      body: Form(
        key: _form,
        child: ListView(padding: const EdgeInsets.all(16), children: [
          MasterDropdown(label: 'المورد', rows: db.list('suppliers'), value: _sup, autoSelect: false, onChanged: (v) => _sup = v),
          const SizedBox(height: 14),
          MasterDropdown(label: 'الصندوق', rows: db.list('cashboxes'), value: _box, onChanged: (v) => _box = v),
          const SizedBox(height: 14),
          TextFormField(controller: _amount, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.bold), decoration: const InputDecoration(labelText: 'المبلغ'), keyboardType: TextInputType.number, validator: (v) => parseAmount(v ?? '') == null ? 'أدخل مبلغاً صحيحاً' : null),
          const SizedBox(height: 16),
          FilledButton(
            onPressed: () {
              if (!_form.currentState!.validate()) return;
              saveOp('payment.create', {'supplierId': _sup, 'cashboxId': _box, 'amount': parseAmount(_amount.text)});
            },
            child: const Text('حفظ'),
          ),
        ]),
      ),
    );
  }
}

class PurchasesPage extends StatelessWidget {
  const PurchasesPage({super.key});
  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('أوامر الشراء')),
      body: RemoteList(
        load: () => app.api.getList('/v1/purchases'),
        empty: 'لا توجد أوامر شراء',
        itemBuilder: (c, p, reload) => ListTile(
          leading: const Icon(Icons.shopping_cart),
          title: Text('${p['number']} — ${p['supplier_name']}'),
          subtitle: Text('${st(p['status'])} • ${fmt(double.parse('${p['total']}'))} ${p['currency']}'),
          onTap: () async {
            await Navigator.of(c).push(MaterialPageRoute(builder: (_) => PurchaseDetailPage(id: p['id'] as String)));
            reload();
          },
        ),
      ),
    );
  }
}

class PurchaseDetailPage extends StatefulWidget {
  const PurchaseDetailPage({super.key, required this.id});
  final String id;
  @override
  State<PurchaseDetailPage> createState() => _PurchaseDetailPageState();
}

class _PurchaseDetailPageState extends State<PurchaseDetailPage> {
  Map<String, dynamic>? _p;
  final _recv = <int, TextEditingController>{};
  final _invNo = TextEditingController(), _pay = TextEditingController();
  String? _weight, _box;
  List<Map<String, dynamic>> _weights = [];

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  Future<void> _load() async {
    final app = Scope.of(context);
    final p = await guarded(context, () => app.api.get('/v1/purchases/${widget.id}'));
    if (p == null || !mounted) return;
    for (final i in (p['items'] as List).cast<Map>()) {
      _recv.putIfAbsent(i['line_no'] as int, () => TextEditingController(text: '${double.parse('${i['qty_ordered']}')}'));
    }
    var ws = <Map<String, dynamic>>[];
    if (p['status'] == 'approved') {
      try {
        ws = [for (final w in await app.api.getList('/v1/weights?status=approved')) Map<String, dynamic>.from(w as Map)].where((w) => w['operation_type'] == 'purchase' && w['linked_doc_id'] == null).toList();
      } catch (_) {/* weights are optional */}
    }
    setState(() {
      _p = p;
      _weights = ws;
    });
  }

  Future<void> _act(String action, [Map<String, dynamic>? body, String? ok]) async {
    final app = Scope.of(context);
    final r = await guarded(context, () => app.api.post('/v1/purchases/${widget.id}/$action', body ?? {}), ok: ok);
    if (r != null) await _load();
  }

  @override
  Widget build(BuildContext context) {
    final p = _p;
    return Scaffold(
      appBar: AppBar(title: Text(p == null ? 'أمر شراء' : '${p['number']}')),
      body: p == null
          ? const Center(child: CircularProgressIndicator())
          : ListView(padding: const EdgeInsets.all(16), children: [
              Text('الحالة: ${st(p['status'])}', style: Theme.of(context).textTheme.titleMedium),
              Text('الإجمالي: ${fmt(double.parse('${p['total']}'))} ${p['currency']}'),
              const Divider(),
              for (final i in (p['items'] as List).cast<Map>())
                ListTile(dense: true, title: Text('${i['item_name']}'), subtitle: Text('مطلوب ${double.parse('${i['qty_ordered']}')} ${i['unit_code']} × ${fmt(double.parse('${i['unit_price']}'))}  •  مستلم ${double.parse('${i['qty_received'] ?? 0}')}')),
              if (p['status'] == 'draft') FilledButton(onPressed: () => _act('submit', null, 'أُرسل للموافقة'), child: const Text('إرسال للموافقة')),
              if (p['status'] == 'requested') FilledButton(onPressed: () => _act('approve', null, 'تمت الموافقة'), child: const Text('موافقة')),
              if (p['status'] == 'approved') ..._receiveForm(p),
            ]),
    );
  }

  List<Widget> _receiveForm(Map<String, dynamic> p) {
    final app = Scope.of(context);
    final boxes = app.db.list('cashboxes');
    return [
      const Divider(),
      Text('استلام البضاعة', style: Theme.of(context).textTheme.titleSmall),
      for (final i in (p['items'] as List).cast<Map>()) TextField(controller: _recv[i['line_no'] as int], keyboardType: TextInputType.number, decoration: InputDecoration(labelText: 'المستلم — ${i['item_name']}')),
      if (_weights.isNotEmpty)
        DropdownButtonFormField<String>(
          initialValue: _weight,
          decoration: const InputDecoration(labelText: 'ربط تذكرة وزن (الكمية تُحسب من الصافي على الخادم)'),
          items: [const DropdownMenuItem(value: null, child: Text('بدون')), for (final w in _weights) DropdownMenuItem(value: w['id'] as String, child: Text('${w['number']} — ${w['vehicle_plate']} — ${fmt(double.parse('${w['net_kg']}'))} كغم'))],
          onChanged: (v) => setState(() => _weight = v),
        ),
      TextField(controller: _invNo, decoration: const InputDecoration(labelText: 'رقم فاتورة المورد (اختياري)')),
      TextField(controller: _pay, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'دفعة فورية (اختياري)')),
      if ((_pay.text).isNotEmpty) MasterDropdown(label: 'الصندوق', rows: boxes, value: _box, onChanged: (v) => _box = v),
      const SizedBox(height: 8),
      FilledButton(
        onPressed: () {
          final lines = <Map<String, dynamic>>[];
          for (final e in _recv.entries) {
            final q = parseAmount(e.value.text) ?? '0';
            lines.add({'lineNo': e.key, 'qtyReceived': q});
          }
          final pay = parseAmount(_pay.text);
          if (_pay.text.trim().isNotEmpty && (pay == null || _box == null)) return snack(context, 'أدخل مبلغ الدفعة واختر الصندوق');
          _act('receive', {
            'lines': lines,
            if (_invNo.text.trim().isNotEmpty) 'supplierInvoiceNo': _invNo.text.trim(),
            if (_weight != null) 'weightId': _weight,
            if (pay != null) 'payment': {'cashboxId': _box, 'amount': pay},
          }, 'تم الاستلام وتحديث المخزون');
        },
        child: const Text('تأكيد الاستلام'),
      ),
    ];
  }
}

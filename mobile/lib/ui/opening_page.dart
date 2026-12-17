import 'package:flutter/material.dart';
import '../core/api_client.dart';
import 'common.dart';
import 'more_pages.dart' show NewPartyPage;
import 'online.dart';

/// الأرصدة الافتتاحية: the factory's paper records (stock on hand, what customers owe, what the factory owes suppliers, cash in the box)
/// typed in by hand as a DRAFT batch, reviewed against the totals, then posted once. Posting is final: the server freezes the batch.
/// Every figure and total comes from the server; this screen only collects what is written in the notebooks.
class OpeningPage extends StatefulWidget {
  const OpeningPage({super.key});
  @override
  State<OpeningPage> createState() => _OpeningPageState();
}

class _OpeningPageState extends State<OpeningPage> {
  int _rev = 0;

  Future<void> _new() async {
    final now = DateTime.now();
    var date = DateTime(now.year, now.month, now.day);
    final note = TextEditingController();
    final go = await showDialog<bool>(
      context: context,
      builder: (c) => StatefulBuilder(
        builder: (c, set) => AlertDialog(
          title: const Text('دفعة أرصدة افتتاحية جديدة'),
          content: Column(mainAxisSize: MainAxisSize.min, children: [
            const Text('الأرصدة كما هي مكتوبة في الدفاتر في التاريخ التالي:'),
            const SizedBox(height: 8),
            OutlinedButton.icon(
              icon: const Icon(Icons.calendar_today),
              label: Text(_d(date), textDirection: TextDirection.ltr),
              onPressed: () async {
                final p = await showDatePicker(context: c, initialDate: date, firstDate: DateTime(2000), lastDate: now);
                if (p != null) set(() => date = p);
              },
            ),
            TextField(controller: note, decoration: const InputDecoration(labelText: 'ملاحظة (اختياري) — مثال: من الدفتر الأحمر')),
          ]),
          actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('إلغاء')), FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('إنشاء'))],
        ),
      ),
    );
    if (go != true || !mounted) return;
    final nav = Navigator.of(context);
    final r = await guarded(context, () => Scope.of(context).api.post('/v1/opening/batches', {'asOf': _d(date), if (note.text.trim().isNotEmpty) 'note': note.text.trim()}));
    if (r == null) return;
    await nav.push(MaterialPageRoute(builder: (_) => OpeningBatchPage(id: r['id'] as String)));
    if (mounted) setState(() => _rev++);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('الأرصدة الافتتاحية')),
      floatingActionButton: FloatingActionButton.extended(icon: const Icon(Icons.add), label: const Text('دفعة جديدة'), onPressed: _new),
      body: RemoteList(
        key: ValueKey(_rev),
        empty: 'لم تُدخل أرصدة افتتاحية بعد.\nاضغط «دفعة جديدة» وانقل أرقام الدفاتر الورقية.',
        load: () => Scope.of(context).api.getList('/v1/opening/batches'),
        itemBuilder: (c, b, reload) => Card(
          child: ListTile(
            leading: Icon(b['status'] == 'posted' ? Icons.lock : b['status'] == 'cancelled' ? Icons.cancel_outlined : Icons.edit_note),
            title: Text('${b['number']} — ${_status(b['status'])}'),
            subtitle: Text('بتاريخ ${'${b['as_of']}'.substring(0, 10)}  •  ${b['lines']} سطر${(b['note'] ?? '') == '' ? '' : '\n${b['note']}'}'),
            isThreeLine: (b['note'] ?? '') != '',
            trailing: const Icon(Icons.chevron_left),
            onTap: () async {
              await Navigator.of(context).push(MaterialPageRoute(builder: (_) => OpeningBatchPage(id: b['id'] as String)));
              reload();
            },
          ),
        ),
      ),
    );
  }
}

String _d(DateTime d) => '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
String _status(Object? s) => s == 'posted' ? 'مرحّلة (نهائية)' : s == 'cancelled' ? 'ملغاة' : 'مسودة';

class OpeningBatchPage extends StatefulWidget {
  const OpeningBatchPage({super.key, required this.id});
  final String id;
  @override
  State<OpeningBatchPage> createState() => _OpeningBatchPageState();
}

class _OpeningBatchPageState extends State<OpeningBatchPage> {
  int _rev = 0;
  void _reload() => setState(() => _rev++);

  Future<Map<String, dynamic>> _load() => Scope.of(context).api.get('/v1/opening/batches/${widget.id}');

  Future<void> _addLine(String kind) async {
    final body = await showDialog<Map<String, dynamic>>(context: context, builder: (_) => _LineDialog(kind: kind));
    if (body == null || !mounted) return;
    final r = await guarded(context, () => Scope.of(context).api.post('/v1/opening/batches/${widget.id}/lines', body), ok: 'أُضيف السطر');
    if (r != null) _reload();
  }

  Future<void> _remove(Map l) async {
    final r = await guarded(context, () => Scope.of(context).api.delete('/v1/opening/batches/${widget.id}/lines/${l['id']}'), ok: 'حُذف السطر من المسودة');
    if (r != null) _reload();
  }

  Future<void> _post(Map<String, dynamic> d) async {
    final t = d['totals'] as Map;
    final yes = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('اعتماد وترحيل الأرصدة؟'),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('قيمة المخزون: ${_m(t['stock'])}\nلنا عند الزبائن: ${_m(t['receivables'])}\nعلينا للموردين: ${_m(t['payables'])}\nنقد في الصندوق: ${_m(t['cash'])}\nالصافي: ${_m(t['net'])}'),
          const SizedBox(height: 12),
          const Text('بعد الترحيل لا يمكن تعديل هذه الأرصدة أو حذفها. تصحيح أي خطأ لاحقاً يتم بمستندات تسوية موثّقة.', style: TextStyle(fontWeight: FontWeight.bold)),
        ]),
        actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('رجوع للمراجعة')), FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('اعتماد وترحيل'))],
      ),
    );
    if (yes != true || !mounted) return;
    final r = await guarded(context, () => Scope.of(context).api.post('/v1/opening/batches/${widget.id}/post', {}), ok: 'رُحّلت الأرصدة الافتتاحية');
    if (r != null) _reload();
  }

  Future<void> _cancel() async {
    final yes = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('إلغاء المسودة؟'),
        content: const Text('تُلغى هذه المسودة ولا يُسجَّل منها شيء.'),
        actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('رجوع')), FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('إلغاء المسودة'))],
      ),
    );
    if (yes != true || !mounted) return;
    final nav = Navigator.of(context);
    final r = await guarded(context, () => Scope.of(context).api.post('/v1/opening/batches/${widget.id}/cancel', {}), ok: 'أُلغيت المسودة');
    if (r != null) nav.pop();
  }

  static String _m(Object? v) => fmt(double.parse('$v'));

  String _lineTitle(Map l) {
    switch (l['kind']) {
      case 'stock':
        return '${l['item_name']} — ${l['warehouse_name']}';
      case 'customer':
        return 'زبون: ${l['customer_name']}';
      case 'supplier':
        return 'مورد: ${l['supplier_name']}';
      default:
        return 'صندوق: ${l['cashbox_name']}';
    }
  }

  String _lineSub(Map l) {
    switch (l['kind']) {
      case 'stock':
        final q = double.parse('${l['qty']}'), c = double.parse('${l['unit_cost']}');
        return '${fmt(q)} × ${fmt(c)} = ${fmt(q * c)}';
      case 'customer':
        return 'مدين لنا بمبلغ ${_m(l['amount'])}';
      case 'supplier':
        return 'علينا له مبلغ ${_m(l['amount'])}';
      default:
        return 'رصيد نقدي ${_m(l['amount'])}';
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('أرصدة افتتاحية')),
      body: FutureBuilder<Map<String, dynamic>>(
        key: ValueKey(_rev),
        future: _load(),
        builder: (c, s) {
          if (s.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
          if (s.hasError) {
            final e = s.error;
            return Center(child: Text(e is NetworkException ? 'لا يوجد اتصال بالخادم' : e is ApiException ? e.message : 'تعذر التحميل'));
          }
          final d = s.data!;
          final b = d['batch'] as Map;
          final lines = (d['lines'] as List).cast<Map>();
          final t = d['totals'] as Map;
          final draft = b['status'] == 'draft';
          Widget section(String title, String kind, IconData icon) {
            final ls = lines.where((l) => l['kind'] == kind).toList();
            return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(4, 16, 4, 4),
                child: Row(children: [
                  Icon(icon, size: 20),
                  const SizedBox(width: 6),
                  Expanded(child: Text(title, style: const TextStyle(fontWeight: FontWeight.bold))),
                  if (draft) TextButton.icon(icon: const Icon(Icons.add), label: const Text('إضافة'), onPressed: () => _addLine(kind)),
                ]),
              ),
              if (ls.isEmpty) const Padding(padding: EdgeInsets.symmetric(horizontal: 8), child: Text('— لا شيء —', style: TextStyle(color: Colors.grey))),
              for (final l in ls)
                Card(
                  child: ListTile(
                    title: Text(_lineTitle(l)),
                    subtitle: Text(_lineSub(l)),
                    trailing: draft ? IconButton(tooltip: 'حذف من المسودة', icon: const Icon(Icons.delete_outline), onPressed: () => _remove(l)) : null,
                  ),
                ),
            ]);
          }

          return ListView(padding: const EdgeInsets.all(12), children: [
            Card(
              color: draft ? null : Colors.green.shade50,
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('${b['number']} — ${_status(b['status'])}', style: Theme.of(context).textTheme.titleMedium),
                  Text('الأرصدة كما في ${'${b['as_of']}'.substring(0, 10)}'),
                  if ((b['note'] ?? '') != '') Text('${b['note']}'),
                  const Divider(),
                  _kv('قيمة المخزون', t['stock']),
                  _kv('لنا عند الزبائن', t['receivables']),
                  _kv('علينا للموردين', t['payables']),
                  _kv('نقد في الصندوق', t['cash']),
                  const Divider(),
                  _kv('الصافي (ما نملك − ما علينا)', t['net'], bold: true),
                ]),
              ),
            ),
            section('المخزون (كميات وتكلفة الوحدة)', 'stock', Icons.inventory_2),
            section('ديون الزبائن لنا', 'customer', Icons.person),
            section('ديون علينا للموردين', 'supplier', Icons.local_shipping),
            section('النقد في الصندوق', 'cash', Icons.account_balance_wallet),
            const SizedBox(height: 16),
            if (draft) ...[
              FilledButton.icon(icon: const Icon(Icons.verified), label: const Text('مراجعة واعتماد وترحيل'), onPressed: lines.isEmpty ? null : () => _post(d)),
              TextButton(onPressed: _cancel, child: const Text('إلغاء المسودة')),
            ] else if (b['status'] == 'posted')
              const Text('هذه الدفعة مرحّلة ونهائية. لتصحيح أي رقم استخدم مستندات التسوية الموثّقة.', style: TextStyle(color: Colors.grey)),
          ]);
        },
      ),
    );
  }

  Widget _kv(String k, Object? v, {bool bold = false}) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 1),
        child: Row(children: [Expanded(child: Text(k, style: TextStyle(fontWeight: bold ? FontWeight.bold : null))), Text(_m(v), style: TextStyle(fontWeight: bold ? FontWeight.bold : null))]),
      );
}

/// One paper-record line. Reference lists (items, warehouses, customers, suppliers, cashboxes) are read from the server.
class _LineDialog extends StatefulWidget {
  const _LineDialog({required this.kind});
  final String kind;
  @override
  State<_LineDialog> createState() => _LineDialogState();
}

class _LineDialogState extends State<_LineDialog> {
  final _form = GlobalKey<FormState>();
  final _qty = TextEditingController(), _cost = TextEditingController(), _amount = TextEditingController();
  List<Map<String, dynamic>>? _a, _b;   // stock: warehouses/items; others: the single list
  String? _error, _wh, _item, _party;

  String get _path => widget.kind == 'customer' ? '/v1/customers?limit=200' : widget.kind == 'supplier' ? '/v1/suppliers?limit=200' : '/v1/cashboxes';

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_a == null && _error == null) _loadLists();
  }

  Future<void> _loadLists() async {
    final api = Scope.of(context).api;
    try {
      if (widget.kind == 'stock') {
        final w = await api.getList('/v1/warehouses');
        final i = await api.getList('/v1/items?limit=200');
        if (!mounted) return;
        final items = i.cast<Map<String, dynamic>>().where((x) => x['is_stockable'] == true).toList();
        setState(() {
          _a = w.cast<Map<String, dynamic>>();
          _b = items;
          if (_a!.length == 1) _wh = _a!.first['id'] as String;
        });
      } else {
        final r = await api.getList(_path);
        if (!mounted) return;
        setState(() => _a = r.cast<Map<String, dynamic>>());
      }
    } on NetworkException {
      if (mounted) setState(() => _error = 'لا يوجد اتصال بالخادم');
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  Future<void> _newParty() async {
    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => NewPartyPage(path: widget.kind == 'customer' ? 'customers' : 'suppliers')));
    if (mounted) {
      setState(() => _a = null);
      _loadLists();
    }
  }

  String get _title => switch (widget.kind) { 'stock' => 'رصيد مخزون', 'customer' => 'دين زبون لنا', 'supplier' => 'دين علينا لمورد', _ => 'نقد في الصندوق' };

  void _save() {
    if (!_form.currentState!.validate()) return;
    final amount = parseAmount(_amount.text);
    final body = switch (widget.kind) {
      'stock' => {'kind': 'stock', 'warehouseId': _wh, 'itemId': _item, 'qty': parseAmount(_qty.text), 'unitCost': parseAmount(_cost.text) ?? '0'},
      'customer' => {'kind': 'customer', 'customerId': _party, 'amount': amount},
      'supplier' => {'kind': 'supplier', 'supplierId': _party, 'amount': amount},
      _ => {'kind': 'cash', 'cashboxId': _party, 'amount': amount},
    };
    Navigator.pop(context, body);
  }

  String? _pos(String? v) => parseAmount(v ?? '') == null ? 'أدخل رقماً أكبر من صفر' : null;

  @override
  Widget build(BuildContext context) {
    Widget content;
    if (_error != null) {
      content = Text(_error!);
    } else if (_a == null) {
      content = const SizedBox(height: 80, child: Center(child: CircularProgressIndicator()));
    } else {
      content = Form(
        key: _form,
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            if (widget.kind == 'stock') ...[
              MasterDropdown(label: 'المخزن', rows: _a!, value: _wh, onChanged: (v) => setState(() => _wh = v)),
              MasterDropdown(label: 'المادة', rows: _b!, value: _item, onChanged: (v) => setState(() => _item = v)),
              TextFormField(controller: _qty, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'الكمية الموجودة (كغم)'), validator: _pos),
              TextFormField(controller: _cost, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'تكلفة الكغم الواحد (دينار)', helperText: 'تقدير سعر الشراء المعتاد للكغم'), validator: (v) => (v ?? '').trim().isEmpty || parseAmount(v!) != null || v.trim() == '0' ? null : 'رقم غير صالح'),
            ] else ...[
              MasterDropdown(
                label: widget.kind == 'customer' ? 'الزبون' : widget.kind == 'supplier' ? 'المورد' : 'الصندوق',
                rows: _a!,
                value: _party,
                onChanged: (v) => setState(() => _party = v),
              ),
              if (widget.kind != 'cash') Align(alignment: AlignmentDirectional.centerStart, child: TextButton.icon(icon: const Icon(Icons.person_add), label: Text(widget.kind == 'customer' ? 'زبون غير موجود؟ أضفه' : 'مورد غير موجود؟ أضفه'), onPressed: _newParty)),
              TextFormField(controller: _amount, keyboardType: TextInputType.number, decoration: InputDecoration(labelText: widget.kind == 'cash' ? 'المبلغ الموجود (دينار)' : 'المبلغ (دينار)'), validator: _pos),
            ],
          ]),
        ),
      );
    }
    return AlertDialog(
      title: Text(_title),
      content: content,
      actions: [TextButton(onPressed: () => Navigator.pop(context), child: const Text('إلغاء')), FilledButton(onPressed: _a == null ? null : _save, child: const Text('إضافة'))],
    );
  }
}

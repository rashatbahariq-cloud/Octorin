import 'package:flutter/material.dart';
import 'package:uuid/uuid.dart';
import 'common.dart';
import 'online.dart';

/// Customers / suppliers with their LEDGER balance (computed by the server from journal lines) and statement.
class PartiesPage extends StatelessWidget {
  const PartiesPage({super.key, required this.customers});
  final bool customers;
  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    final path = customers ? 'customers' : 'suppliers';
    return Scaffold(
      appBar: AppBar(title: Text(customers ? 'الزبائن' : 'الموردون')),
      floatingActionButton: FloatingActionButton.extended(
        icon: const Icon(Icons.person_add),
        label: Text(customers ? 'زبون جديد' : 'مورد جديد'),
        onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => NewPartyPage(path: path))),
      ),
      body: RemoteList(
        load: () => app.api.getList('/v1/$path'),
        itemBuilder: (c, p, _) => ListTile(
          leading: Icon(customers ? Icons.person : Icons.local_shipping),
          title: Text('${p['name_ar']}'),
          subtitle: Text('${p['phone'] ?? ''}'),
          trailing: p['balance'] == null ? null : Text(fmt(double.parse('${p['balance']}')), style: const TextStyle(fontWeight: FontWeight.bold)),
          onTap: () => Navigator.of(c).push(MaterialPageRoute(builder: (_) => StatementPage(path: path, id: p['id'] as String, name: '${p['name_ar']}'))),
        ),
      ),
    );
  }
}

class StatementPage extends StatefulWidget {
  const StatementPage({super.key, required this.path, required this.id, required this.name});
  final String path, id, name;
  @override
  State<StatementPage> createState() => _StatementPageState();
}

class _StatementPageState extends State<StatementPage> {
  Map<String, dynamic>? _s;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      final s = await guarded(context, () => Scope.of(context).api.get('/v1/${widget.path}/${widget.id}/statement'));
      if (s != null && mounted) setState(() => _s = s);
    });
  }

  @override
  Widget build(BuildContext context) {
    final s = _s;
    return Scaffold(
      appBar: AppBar(title: Text('كشف حساب — ${widget.name}')),
      body: s == null
          ? const Center(child: CircularProgressIndicator())
          : ListView(children: [
              ListTile(title: const Text('الرصيد الافتتاحي'), trailing: Text(fmt((s['opening'] as num)))),
              for (final l in (s['lines'] as List).cast<Map>())
                ListTile(dense: true, title: Text('${l['memo'] ?? l['source_type']}'), subtitle: Text('${l['entry_date'].toString().substring(0, 10)} • ${l['number']}'), trailing: Text(fmt((l['running'] as num)))),
              ListTile(title: const Text('الرصيد الختامي'), trailing: Text(fmt((s['closing'] as num)), style: const TextStyle(fontWeight: FontWeight.bold))),
            ]),
    );
  }
}

class InventoryPage extends StatefulWidget {
  const InventoryPage({super.key});
  @override
  State<InventoryPage> createState() => _InventoryPageState();
}

class _InventoryPageState extends State<InventoryPage> {
  String _q = '';
  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('أرصدة المخزون')),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
          child: TextField(style: const TextStyle(fontSize: 20), decoration: const InputDecoration(prefixIcon: Icon(Icons.search), labelText: 'ابحث عن صنف'), onChanged: (v) => setState(() => _q = v.trim())),
        ),
        Expanded(
          child: RemoteList(
            load: () => app.api.getList('/v1/inventory/balances'),
            empty: 'لا توجد أرصدة',
            itemBuilder: (c, b, _) {
              if (_q.isNotEmpty && !'${b['item_name']}'.contains(_q)) return const SizedBox.shrink();
              final qty = double.parse('${b['qty']}');
              return Card(
                color: qty < 0 ? Colors.red.shade50 : null,
                child: ListTile(
                  contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
                  leading: Icon(qty < 0 ? Icons.warning_amber : Icons.inventory_2, size: 32, color: qty < 0 ? Colors.red : null),
                  title: Text('${b['item_name']}', style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold)),
                  subtitle: Text('${b['warehouse_name']}${qty < 0 ? '\nرصيد بالسالب — راجع الاستلام أو الإدخال' : ''}', style: const TextStyle(fontSize: 15)),
                  isThreeLine: qty < 0,
                  trailing: Text('${fmt(qty)}\n${b['unit_code']}', textAlign: TextAlign.center, style: TextStyle(fontSize: 22, fontWeight: FontWeight.bold, color: qty < 0 ? Colors.red : null)),
                ),
              );
            },
          ),
        ),
      ]),
    );
  }
}

/// Warehouse-to-warehouse transfer (online: the server checks stock and posts the movement).
class TransferPage extends StatefulWidget {
  const TransferPage({super.key});
  @override
  State<TransferPage> createState() => _TransferPageState();
}

class _TransferPageState extends State<TransferPage> {
  final _form = GlobalKey<FormState>();
  final _qty = TextEditingController();
  final _id = const Uuid().v4();
  String? _from, _to, _item;
  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('تحويل بين المخازن')),
      body: Form(
        key: _form,
        child: ListView(padding: const EdgeInsets.all(16), children: [
          const Text('انقل بضاعة من مخزن إلى آخر', style: TextStyle(fontSize: 19, fontWeight: FontWeight.bold)),
          const SizedBox(height: 14),
          MasterDropdown(label: 'من مخزن', rows: app.db.list('warehouses'), value: _from, onChanged: (v) => _from = v),
          const SizedBox(height: 14),
          MasterDropdown(label: 'إلى مخزن', rows: app.db.list('warehouses'), value: _to, onChanged: (v) => _to = v),
          const SizedBox(height: 14),
          MasterDropdown(label: 'الصنف', rows: app.db.list('items'), value: _item, onChanged: (v) => _item = v),
          const SizedBox(height: 14),
          TextFormField(controller: _qty, style: const TextStyle(fontSize: 24, fontWeight: FontWeight.bold), keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'الكمية'), validator: (v) => parseAmount(v ?? '') == null ? 'أدخل كمية صحيحة' : null),
          const SizedBox(height: 20),
          FilledButton.icon(
            icon: const Icon(Icons.swap_horiz),
            onPressed: () async {
              if (!_form.currentState!.validate()) return;
              if (_from != null && _from == _to) return snack(context, 'اختر مخزنين مختلفين');
              final r = await guarded(context, () => app.api.post('/v1/stock/transfers', {'fromWarehouseId': _from, 'toWarehouseId': _to, 'lines': [{'itemId': _item, 'qty': parseAmount(_qty.text)}], 'clientUuid': _id}), ok: 'سُجّل التحويل (قد يحتاج اعتماداً حسب الصلاحيات)');
              if (r != null && context.mounted) Navigator.pop(context);
            },
            label: const Text('تنفيذ التحويل'),
          ),
        ]),
      ),
    );
  }
}

/// Cashbox custody periods: open, close and hand over to the next person. The expected cash is computed by the server from the ledger.
class CashShiftsPage extends StatefulWidget {
  const CashShiftsPage({super.key});
  @override
  State<CashShiftsPage> createState() => _CashShiftsPageState();
}

class _CashShiftsPageState extends State<CashShiftsPage> {
  int _gen = 0;
  Future<void> _open() async {
    final app = Scope.of(context);
    final boxes = app.db.list('cashboxes');
    String? box;
    if (boxes.length == 1) {
      final okay = await showDialog<bool>(
        context: context,
        builder: (c) => AlertDialog(title: const Text('فتح فترة جديدة'), content: Text('تُفتح فترة على «${boxes.first['name_ar']}»؟', style: const TextStyle(fontSize: 18)), actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('إلغاء')), FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('فتح'))]),
      );
      if (okay == true) box = boxes.first['id'] as String;
    } else {
      box = await showDialog<String>(context: context, builder: (_) => _PickBox(rows: boxes));
    }
    if (box == null || !mounted) return;
    final r = await guarded(context, () => app.api.post('/v1/cash/shifts/open', {'cashboxId': box}), ok: 'فُتحت الفترة');
    if (r != null && mounted) setState(() => _gen++);
  }

  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('الصندوق')),
      floatingActionButton: FloatingActionButton.extended(icon: const Icon(Icons.lock_open), label: const Text('فتح فترة', style: TextStyle(fontSize: 17)), onPressed: _open),
      body: RemoteList(
        key: ValueKey(_gen),
        load: () => app.api.getList('/v1/cash/shifts'),
        empty: 'لا توجد فترات',
        itemBuilder: (c, s, reload) {
          final open = s['status'] == 'open';
          return Card(
            color: open ? Colors.green.shade50 : null,
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Row(children: [
                  Icon(open ? Icons.lock_open : Icons.lock, size: 30),
                  const SizedBox(width: 10),
                  Expanded(child: Text('${s['number']}', style: const TextStyle(fontSize: 19, fontWeight: FontWeight.bold))),
                  Chip(label: Text(st(s['status']), style: const TextStyle(fontSize: 15))),
                ]),
                const SizedBox(height: 6),
                Text('الرصيد الافتتاحي: ${fmt(double.parse('${s['opening_balance']}'))}', style: const TextStyle(fontSize: 17)),
                if (open) ...[
                  const SizedBox(height: 10),
                  FilledButton.icon(
                    icon: const Icon(Icons.handshake),
                    onPressed: () async {
                      await Navigator.of(c).push(MaterialPageRoute(builder: (_) => CloseShiftPage(id: s['id'] as String)));
                      reload();
                    },
                    label: const Text('إغلاق وتسليم'),
                  ),
                ],
              ]),
            ),
          );
        },
      ),
    );
  }
}

class _PickBox extends StatefulWidget {
  const _PickBox({required this.rows});
  final List<Map<String, dynamic>> rows;
  @override
  State<_PickBox> createState() => _PickBoxState();
}

class _PickBoxState extends State<_PickBox> {
  String? _v;
  @override
  Widget build(BuildContext context) => AlertDialog(
        title: const Text('اختر الصندوق'),
        content: MasterDropdown(label: 'الصندوق', rows: widget.rows, value: _v, onChanged: (v) => _v = v),
        actions: [TextButton(onPressed: () => Navigator.pop(context), child: const Text('إلغاء')), FilledButton(onPressed: () => Navigator.pop(context, _v), child: const Text('فتح'))],
      );
}

class CloseShiftPage extends StatefulWidget {
  const CloseShiftPage({super.key, required this.id});
  final String id;
  @override
  State<CloseShiftPage> createState() => _CloseShiftPageState();
}

class _CloseShiftPageState extends State<CloseShiftPage> {
  final _actual = TextEditingController(), _reason = TextEditingController();
  List<Map<String, dynamic>> _users = [];
  String? _to;
  String? _note;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      try {
        final u = await Scope.of(context).api.getList('/v1/users');
        if (mounted) setState(() => _users = [for (final x in u) {'id': (x as Map)['id'], 'name_ar': x['full_name'] ?? x['username']}]);
      } catch (_) {
        if (mounted) setState(() => _note = 'تعذر تحميل قائمة المستلمين (قد لا تملك صلاحية عرض المستخدمين)');
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('إغلاق الفترة والتسليم')),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        const Text('١ — عُدّ النقد الذي في الصندوق الآن واكتبه', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
        const SizedBox(height: 10),
        TextField(controller: _actual, style: const TextStyle(fontSize: 26, fontWeight: FontWeight.bold), keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'النقد الفعلي في الصندوق')),
        const SizedBox(height: 20),
        const Text('٢ — لمن تُسلّم الصندوق؟', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
        const SizedBox(height: 10),
        MasterDropdown(label: 'يُسلَّم إلى', rows: _users, value: _to, autoSelect: false, onChanged: (v) => _to = v),
        if (_note != null) Text(_note!),
        const SizedBox(height: 14),
        TextField(controller: _reason, decoration: const InputDecoration(labelText: 'سبب الفرق (اكتبه فقط إن اختلف العدّ عن المتوقع)')),
        const Padding(padding: EdgeInsets.only(top: 8), child: Text('الخادم يحسب النقد المتوقع. إن اختلف عن عدّك تُرفع الفترة لاعتماد الفرق من مسؤول آخر.', style: TextStyle(fontSize: 14))),
        const SizedBox(height: 16),
        FilledButton(
          onPressed: () async {
            final a = parseAmount(_actual.text) ?? (_actual.text.trim() == '0' ? '0' : null);
            if (a == null || _to == null) return snack(context, 'أدخل النقد الفعلي واختر المستلم');
            final r = await guarded(context, () => app.api.post('/v1/cash/shifts/${widget.id}/close', {'actualCash': a, 'handedToUserId': _to, if (_reason.text.trim().length >= 3) 'reason': _reason.text.trim()}), ok: 'أُغلقت الفترة');
            if (r != null && context.mounted) Navigator.pop(context);
          },
          child: const Text('إغلاق وتسليم'),
        ),
      ]),
    );
  }
}

/// Creating a customer/supplier needs the server (it assigns the party in the ledger); it then reaches every device through the sync pull.
class NewPartyPage extends StatefulWidget {
  const NewPartyPage({super.key, required this.path});
  final String path;
  @override
  State<NewPartyPage> createState() => _NewPartyPageState();
}

class _NewPartyPageState extends State<NewPartyPage> {
  final _form = GlobalKey<FormState>();
  final _code = TextEditingController(), _name = TextEditingController(), _phone = TextEditingController(), _limit = TextEditingController();
  @override
  Widget build(BuildContext context) {
    final cust = widget.path == 'customers';
    return Scaffold(
      appBar: AppBar(title: Text(cust ? 'زبون جديد' : 'مورد جديد')),
      body: Form(
        key: _form,
        child: ListView(padding: const EdgeInsets.all(16), children: [
          TextFormField(controller: _code, decoration: const InputDecoration(labelText: 'الرمز'), validator: (v) => (v ?? '').trim().isEmpty ? 'مطلوب' : null),
          TextFormField(controller: _name, decoration: const InputDecoration(labelText: 'الاسم'), validator: (v) => (v ?? '').trim().isEmpty ? 'مطلوب' : null),
          TextFormField(controller: _phone, keyboardType: TextInputType.phone, decoration: const InputDecoration(labelText: 'الهاتف (اختياري)')),
          if (cust) TextFormField(controller: _limit, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'سقف الائتمان (اختياري)')),
          const SizedBox(height: 16),
          FilledButton(
            onPressed: () async {
              if (!_form.currentState!.validate()) return;
              final limit = parseAmount(_limit.text);
              final nav = Navigator.of(context);
              final r = await guarded(context, () => Scope.of(context).api.post('/v1/${widget.path}', {'code': _code.text.trim(), 'nameAr': _name.text.trim(), if (_phone.text.trim().isNotEmpty) 'phone': _phone.text.trim(), if (cust && limit != null) 'creditLimit': limit}), ok: 'تمت الإضافة');
              if (r != null) nav.pop();
            },
            child: const Text('حفظ'),
          ),
        ]),
      ),
    );
  }
}

/// Expenses waiting for approval (maker/checker is enforced by the server).
class ExpenseApprovalsPage extends StatelessWidget {
  const ExpenseApprovalsPage({super.key});
  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('اعتماد المصروفات')),
      body: RemoteList(
        load: () => app.api.getList('/v1/expenses?status=pending'),
        empty: 'لا توجد مصروفات بانتظار الاعتماد',
        itemBuilder: (c, e, reload) => Card(
          child: ListTile(
            title: Text('${e['category_name']} — ${fmt(double.parse('${e['amount']}'))}'),
            subtitle: Text('${e['description']}'),
            trailing: Row(mainAxisSize: MainAxisSize.min, children: [
              IconButton(icon: const Icon(Icons.close, color: Colors.red), tooltip: 'رفض', onPressed: () async {
                if (await guarded(c, () => app.api.post('/v1/expenses/${e['id']}/reject', {'note': 'مرفوض من التطبيق'}), ok: 'رُفض') != null) reload();
              }),
              IconButton(icon: const Icon(Icons.check, color: Colors.green), tooltip: 'اعتماد', onPressed: () async {
                if (await guarded(c, () => app.api.post('/v1/expenses/${e['id']}/approve', {}), ok: 'اعتُمد') != null) reload();
              }),
            ]),
          ),
        ),
      ),
    );
  }
}

import 'package:flutter/material.dart';
import 'common.dart';
import 'online.dart';
import 'opening_page.dart';

/// الإعداد الأولي: what a brand-new factory needs before its first invoice — a warehouse, a cashbox and its items.
/// Everything is created on the server (it also opens the ledger account of a cashbox); `app.sync()` then pushes it to the dropdowns of every screen.
/// Codes are generated here (the owner only types names); a clash is reported by the server and shown as is.
class SetupPage extends StatefulWidget {
  const SetupPage({super.key});
  @override
  State<SetupPage> createState() => _SetupPageState();
}

const _itemKinds = {
  'raw_material': 'مادة خام (تُشترى)',
  'finished_product': 'منتج جاهز (يُباع)',
  'scrap': 'سكراب / خردة',
  'consumable': 'مستهلكات',
  'service': 'خدمة',
};
const _units = {'kg': 'كيلوغرام', 'ton': 'طن', 'piece': 'قطعة', 'bundle': 'حزمة', 'liter': 'لتر'};

class _SetupPageState extends State<SetupPage> {
  int _rev = 0;

  /// PREFIX-001 style code: one more than the biggest number already used with this prefix.
  String _nextCode(String prefix, List<dynamic> rows) {
    var max = 0;
    for (final r in rows) {
      final m = RegExp('^${RegExp.escape(prefix)}-(\\d+)\$').firstMatch('${r['code']}');
      if (m != null) {
        final n = int.parse(m.group(1)!);
        if (n > max) max = n;
      }
    }
    return '$prefix-${(max + 1).toString().padLeft(3, '0')}';
  }

  Future<void> _add({
    required String title,
    required Future<Object?> Function(Map<String, dynamic> v) send,
    required List<Widget> Function(StateSetter set, Map<String, dynamic> v, TextEditingController name, TextEditingController price) extra,
  }) async {
    final name = TextEditingController(), pr = TextEditingController();
    final v = <String, dynamic>{};
    final key = GlobalKey<FormState>();
    final go = await showDialog<bool>(
      context: context,
      builder: (c) => StatefulBuilder(
        builder: (c, set) => AlertDialog(
          title: Text(title),
          content: SingleChildScrollView(
            child: Form(
              key: key,
              child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                TextFormField(controller: name, autofocus: true, style: const TextStyle(fontSize: 20), decoration: const InputDecoration(labelText: 'الاسم'), validator: (t) => (t ?? '').trim().isEmpty ? 'اكتب الاسم' : null),
                const SizedBox(height: 12),
                ...extra(set, v, name, pr),
              ]),
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('إلغاء')),
            FilledButton(onPressed: () { if (key.currentState!.validate()) Navigator.pop(c, true); }, child: const Text('حفظ')),
          ],
        ),
      ),
    );
    if (go != true || !mounted) return;
    v['name'] = name.text.trim();
    v['price'] = parseAmount(pr.text);
    final app = Scope.of(context);
    final r = await guarded(context, () => send(v), ok: 'تمت الإضافة');
    if (r != null) {
      await app.sync();
      if (mounted) setState(() => _rev++);
    }
  }

  Widget _section({required IconData icon, required String title, required String hint, required String path, required String perm, required String addLabel, required Widget Function(Map<String, dynamic>) row, required VoidCallback onAdd}) {
    final app = Scope.of(context);
    return Card(
      margin: const EdgeInsets.only(bottom: 14),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [Icon(icon, size: 28), const SizedBox(width: 10), Expanded(child: Text(title, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold)))]),
          const SizedBox(height: 4),
          Text(hint, style: Theme.of(context).textTheme.bodyMedium),
          const SizedBox(height: 8),
          FutureBuilder<List<dynamic>>(
            key: ValueKey('$path$_rev'),
            future: app.api.getList('/v1/$path'),
            builder: (c, s) {
              if (s.connectionState != ConnectionState.done) return const Padding(padding: EdgeInsets.all(8), child: LinearProgressIndicator());
              if (s.hasError) return Text('تعذّر التحميل: ${s.error}', style: TextStyle(color: Theme.of(c).colorScheme.error));
              final rows = s.data!.cast<Map<String, dynamic>>();
              _cache[path] = rows;
              return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                if (rows.isEmpty) const Padding(padding: EdgeInsets.symmetric(vertical: 6), child: Text('لم يُضف شيء بعد', style: TextStyle(color: Colors.orange, fontWeight: FontWeight.bold))),
                for (final r in rows) row(r),
              ]);
            },
          ),
          const SizedBox(height: 8),
          if (app.can(perm)) FilledButton.icon(onPressed: onAdd, icon: const Icon(Icons.add), label: Text(addLabel)) else const Text('ليست لديك صلاحية الإضافة هنا'),
        ]),
      ),
    );
  }

  final Map<String, List<dynamic>> _cache = {};

  @override
  Widget build(BuildContext context) {
    final api = Scope.of(context).api;
    return Scaffold(
      appBar: AppBar(title: const Text('الإعداد الأولي')),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        const Text('قبل أول فاتورة: أضف مخزناً وصندوقاً وأصنافك. بعدها أدخل الأرصدة الافتتاحية.', style: TextStyle(fontSize: 16)),
        const SizedBox(height: 14),
        _section(
          icon: Icons.warehouse, title: '١) المخازن', hint: 'أين تُخزَّن المواد (مثل: المخزن الرئيسي).', path: 'warehouses', perm: 'warehouses.manage', addLabel: 'إضافة مخزن',
          row: (r) => ListTile(dense: true, leading: const Icon(Icons.check_circle, color: Colors.green), title: Text('${r['name_ar']}'), subtitle: Text('${r['code']}')),
          onAdd: () => _add(
            title: 'مخزن جديد',
            extra: (set, v, n, p) => const [],
            send: (v) => api.post('/v1/warehouses', {'code': _nextCode('WH', _cache['warehouses'] ?? const []), 'nameAr': v['name'], 'kind': 'general'}),
          ),
        ),
        _section(
          icon: Icons.account_balance_wallet, title: '٢) الصناديق', hint: 'الصندوق النقدي أو الحساب البنكي الذي تدخل إليه وتخرج منه الأموال.', path: 'cashboxes', perm: 'settings.manage', addLabel: 'إضافة صندوق',
          row: (r) => ListTile(dense: true, leading: const Icon(Icons.check_circle, color: Colors.green), title: Text('${r['name_ar']}'), subtitle: Text('${r['kind'] == 'bank' ? 'بنك' : 'نقدي'} — ${r['currency'] ?? ''}')),
          onAdd: () => _add(
            title: 'صندوق جديد',
            extra: (set, v, n, p) {
              v['kind'] ??= 'cash';
              return [
                SegmentedButton<String>(
                  segments: const [ButtonSegment(value: 'cash', label: Text('نقدي'), icon: Icon(Icons.payments)), ButtonSegment(value: 'bank', label: Text('بنك'), icon: Icon(Icons.account_balance))],
                  selected: {v['kind'] as String},
                  onSelectionChanged: (s) => set(() => v['kind'] = s.first),
                ),
              ];
            },
            send: (v) => api.post('/v1/cashboxes', {'code': _nextCode('BOX', _cache['cashboxes'] ?? const []), 'nameAr': v['name'], 'kind': v['kind'] ?? 'cash'}),
          ),
        ),
        _section(
          icon: Icons.category, title: '٣) الأصناف', hint: 'المواد التي تشتريها وتبيعها، مع سعر البيع المقترح لكل منها.', path: 'items', perm: 'items.manage', addLabel: 'إضافة صنف',
          row: (r) => ListTile(
            dense: true,
            leading: const Icon(Icons.check_circle, color: Colors.green),
            title: Text('${r['name_ar']}'),
            subtitle: Text('${_itemKinds[r['kind']] ?? r['kind']} — ${_units[r['unit_code']] ?? r['unit_code']}${r['default_sale_price'] != null ? ' — سعر البيع ${r['default_sale_price']}' : ''}'),
          ),
          onAdd: () => _add(
            title: 'صنف جديد',
            extra: (set, v, n, p) {
              v['kind'] ??= 'raw_material';
              v['unit'] ??= 'kg';
              return [
                DropdownButtonFormField<String>(
                  initialValue: v['kind'] as String,
                  decoration: const InputDecoration(labelText: 'النوع'),
                  items: [for (final e in _itemKinds.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
                  onChanged: (x) => set(() => v['kind'] = x),
                ),
                const SizedBox(height: 12),
                DropdownButtonFormField<String>(
                  initialValue: v['unit'] as String,
                  decoration: const InputDecoration(labelText: 'وحدة القياس'),
                  items: [for (final e in _units.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
                  onChanged: (x) => set(() => v['unit'] = x),
                ),
                const SizedBox(height: 12),
                TextFormField(controller: p, keyboardType: TextInputType.number, style: const TextStyle(fontSize: 20), decoration: const InputDecoration(labelText: 'سعر البيع للوحدة (اختياري)')),
              ];
            },
            send: (v) => api.post('/v1/items', {
              'code': _nextCode('ITM', _cache['items'] ?? const []),
              'nameAr': v['name'],
              'kind': v['kind'],
              'unitCode': v['unit'],
              if (v['price'] != null) 'defaultSalePrice': v['price'],
            }),
          ),
        ),
        if (Scope.of(context).can('accounting.post_manual'))
          FilledButton.tonalIcon(
            onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const OpeningPage())),
            icon: const Icon(Icons.menu_book),
            label: const Text('٤) الأرصدة الافتتاحية'),
          ),
      ]),
    );
  }
}

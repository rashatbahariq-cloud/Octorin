import 'dart:math';
import 'package:flutter/material.dart';
import 'common.dart';
import 'online.dart';

/// Staff accounts of the factory (owner only: the server enforces `users.manage`; this screen shows the server's answer).
/// Roles are chosen from the factory's own role list; an account is created with a temporary password the person must change at first login.
class UsersPage extends StatefulWidget {
  const UsersPage({super.key});
  @override
  State<UsersPage> createState() => _UsersPageState();
}

class _UsersPageState extends State<UsersPage> {
  int _rev = 0;

  Future<List<Map<String, dynamic>>> _roles() async => [for (final r in await Scope.of(context).api.getList('/v1/roles')) Map<String, dynamic>.from(r as Map)];

  Future<String?> _pickRole(String title) async {
    final roles = await guarded(context, _roles);
    if (roles == null || !mounted) return null;
    return showDialog<String>(
      context: context,
      builder: (c) => SimpleDialog(title: Text(title), children: [for (final r in roles) SimpleDialogOption(onPressed: () => Navigator.pop(c, r['id'] as String), child: Text('${r['name_ar']}'))]),
    );
  }

  static String _tempPassword() {
    const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    final r = Random.secure();
    return List.generate(14, (_) => chars[r.nextInt(chars.length)]).join();
  }

  /// One form for everything: name, login name, role as big buttons, temporary password (with a button that makes a strong one).
  Future<void> _new() async {
    final roles = await guarded(context, _roles);
    if (roles == null || !mounted) return;
    final user = TextEditingController(), name = TextEditingController(), phone = TextEditingController(), pw = TextEditingController();
    final key = GlobalKey<FormState>();
    String? role;
    var roleErr = false, show = false;
    final go = await showDialog<bool>(
      context: context,
      builder: (c) => StatefulBuilder(
        builder: (c, set) => AlertDialog(
          title: const Text('مستخدم جديد'),
          content: SingleChildScrollView(
            child: Form(
              key: key,
              child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                TextFormField(controller: name, autofocus: true, style: const TextStyle(fontSize: 18), decoration: const InputDecoration(labelText: 'الاسم الكامل'), validator: (v) => (v ?? '').trim().isEmpty ? 'مطلوب' : null),
                const SizedBox(height: 10),
                TextFormField(controller: user, style: const TextStyle(fontSize: 18), decoration: const InputDecoration(labelText: 'اسم المستخدم (حروف إنجليزية/أرقام)'), validator: (v) => (v ?? '').trim().isEmpty ? 'مطلوب' : null),
                const SizedBox(height: 10),
                TextFormField(controller: phone, keyboardType: TextInputType.phone, style: const TextStyle(fontSize: 18), decoration: const InputDecoration(labelText: 'الهاتف (اختياري)')),
                const SizedBox(height: 14),
                const Text('ماذا سيعمل؟', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
                const SizedBox(height: 6),
                Wrap(spacing: 8, runSpacing: 8, children: [
                  for (final r in roles)
                    ChoiceChip(
                      label: Text('${r['name_ar']}', style: const TextStyle(fontSize: 16)),
                      selected: role == r['id'],
                      onSelected: (_) => set(() { role = r['id'] as String; roleErr = false; }),
                    ),
                ]),
                if (roleErr) Padding(padding: const EdgeInsets.only(top: 4), child: Text('اختر الدور', style: TextStyle(color: Theme.of(c).colorScheme.error))),
                const SizedBox(height: 14),
                TextFormField(
                  controller: pw,
                  obscureText: !show,
                  style: const TextStyle(fontSize: 18),
                  decoration: InputDecoration(
                    labelText: 'كلمة مرور مؤقتة (12 حرفاً فأكثر)',
                    suffixIcon: IconButton(tooltip: 'إظهار', icon: Icon(show ? Icons.visibility_off : Icons.visibility), onPressed: () => set(() => show = !show)),
                  ),
                  validator: (v) => (v ?? '').trim().length < 12 ? '12 حرفاً على الأقل' : null,
                ),
                TextButton.icon(onPressed: () => set(() { pw.text = _tempPassword(); show = true; }), icon: const Icon(Icons.auto_fix_high), label: const Text('توليد كلمة مرور قوية')),
                const Text('اكتبها له أو أرسلها؛ سيُطلب منه تغييرها عند أول دخول.', style: TextStyle(fontSize: 13)),
              ]),
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('إلغاء')),
            FilledButton(
              onPressed: () {
                final ok = key.currentState!.validate();
                if (role == null) set(() => roleErr = true);
                if (ok && role != null) Navigator.pop(c, true);
              },
              child: const Text('حفظ'),
            ),
          ],
        ),
      ),
    );
    if (go != true || !mounted) return;
    final r = await guarded(
      context,
      () => Scope.of(context).api.post('/v1/users', {
        'username': user.text.trim(), 'fullName': name.text.trim(), if (phone.text.trim().isNotEmpty) 'phone': phone.text.trim(), 'password': pw.text.trim(), 'roleIds': [role],
      }),
      ok: 'أُنشئ الحساب — سيُطلب من الشخص تغيير كلمة المرور عند أول دخول',
    );
    if (r != null && mounted) setState(() => _rev++);
  }

  Future<Map<String, String>?> _ask(String title, List<(String, String, bool)> fields) {
    final ctl = {for (final f in fields) f.$1: TextEditingController()};
    return showDialog<Map<String, String>>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text(title),
        content: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, children: [for (final f in fields) TextField(controller: ctl[f.$1], obscureText: f.$3, decoration: InputDecoration(labelText: f.$2))])),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c), child: const Text('إلغاء')),
          FilledButton(
            onPressed: () {
              final v = {for (final f in fields) f.$1: ctl[f.$1]!.text.trim()};
              if (fields.any((f) => !f.$2.contains('اختياري') && v[f.$1]!.isEmpty)) return;
              Navigator.pop(c, v);
            },
            child: const Text('حفظ'),
          ),
        ],
      ),
    );
  }

  Future<void> _manage(Map<String, dynamic> u) async {
    final active = u['status'] == 'active';
    final act = await showModalBottomSheet<String>(
      context: context,
      builder: (c) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Padding(padding: const EdgeInsets.all(16), child: Text('${u['full_name']} (${u['username']})', style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold))),
          ListTile(leading: const Icon(Icons.badge), title: const Text('تغيير الدور', style: TextStyle(fontSize: 18)), onTap: () => Navigator.pop(c, 'role')),
          ListTile(leading: const Icon(Icons.key), title: const Text('إعادة تعيين كلمة المرور', style: TextStyle(fontSize: 18)), onTap: () => Navigator.pop(c, 'pw')),
          ListTile(leading: Icon(active ? Icons.block : Icons.check_circle), title: Text(active ? 'إيقاف الحساب' : 'إعادة تفعيل الحساب', style: const TextStyle(fontSize: 18)), onTap: () => Navigator.pop(c, 'status')),
        ]),
      ),
    );
    if (act == null || !mounted) return;
    final api = Scope.of(context).api;
    Object? r;
    if (act == 'role') {
      final role = await _pickRole('الدور الجديد');
      if (role == null || !mounted) return;
      r = await guarded(context, () => api.patch('/v1/users/${u['id']}', {'roleIds': [role]}), ok: 'غُيّر الدور وأُنهيت جلسات المستخدم');
    } else if (act == 'pw') {
      final v = await _ask('كلمة مرور مؤقتة جديدة', [('password', 'كلمة المرور (12 حرفاً فأكثر)', true)]);
      if (v == null || !mounted) return;
      r = await guarded(context, () => api.post('/v1/users/${u['id']}/reset-password', {'password': v['password']}), ok: 'أُعيد تعيين كلمة المرور — سيغيّرها عند الدخول');
    } else {
      r = await guarded(context, () => api.patch('/v1/users/${u['id']}', {'status': active ? 'suspended' : 'active'}), ok: active ? 'أُوقف الحساب' : 'فُعّل الحساب');
    }
    if (r != null && mounted) setState(() => _rev++);
  }

  @override
  Widget build(BuildContext context) {
    final api = Scope.of(context).api;
    return Scaffold(
      appBar: AppBar(title: const Text('المستخدمون')),
      floatingActionButton: FloatingActionButton.extended(onPressed: _new, icon: const Icon(Icons.person_add), label: const Text('مستخدم جديد')),
      body: RemoteList(
        key: ValueKey(_rev),
        load: () => api.getList('/v1/users'),
        empty: 'لا يوجد مستخدمون',
        itemBuilder: (c, u, reload) {
          final active = u['status'] == 'active';
          final roles = [for (final r in (u['roles'] as List? ?? [])) '${(r as Map)['name']}'].join('، ');
          return Card(
            margin: const EdgeInsets.fromLTRB(12, 6, 12, 6),
            child: ListTile(
              contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              leading: CircleAvatar(radius: 26, backgroundColor: active ? Colors.green.shade100 : Colors.grey.shade300, child: Icon(active ? Icons.person : Icons.person_off, color: active ? Colors.green.shade800 : Colors.grey.shade700)),
              title: Text('${u['full_name']}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
              subtitle: Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Wrap(spacing: 6, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                  Text('${u['username']} •'),
                  if (roles.isNotEmpty) Chip(label: Text(roles), visualDensity: VisualDensity.compact),
                  if (!active) Chip(label: const Text('موقوف'), backgroundColor: Colors.red.shade100, visualDensity: VisualDensity.compact),
                  if (u['mfa_enabled'] == true) const Chip(label: Text('دخول بخطوتين'), visualDensity: VisualDensity.compact),
                ]),
              ),
              trailing: const Icon(Icons.more_vert),
              onTap: () => _manage(u),
            ),
          );
        },
      ),
    );
  }
}

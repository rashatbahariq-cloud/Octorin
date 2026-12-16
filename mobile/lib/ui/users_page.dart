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

  Future<void> _new() async {
    final v = await _ask('مستخدم جديد', [
      ('username', 'اسم المستخدم (حروف إنجليزية/أرقام)', false),
      ('fullName', 'الاسم الكامل', false),
      ('phone', 'الهاتف (اختياري)', false),
      ('password', 'كلمة مرور مؤقتة (12 حرفاً فأكثر)', true),
    ]);
    if (v == null || !mounted) return;
    final role = await _pickRole('الدور');
    if (role == null || !mounted) return;
    final r = await guarded(
      context,
      () => Scope.of(context).api.post('/v1/users', {
        'username': v['username'], 'fullName': v['fullName'], if (v['phone']!.isNotEmpty) 'phone': v['phone'], 'password': v['password'], 'roleIds': [role],
      }),
      ok: 'أُنشئ الحساب — سيُطلب من الشخص تغيير كلمة المرور عند أول دخول',
    );
    if (r != null) setState(() => _rev++);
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
          ListTile(title: Text('${u['full_name']} (${u['username']})')),
          ListTile(leading: const Icon(Icons.badge), title: const Text('تغيير الدور'), onTap: () => Navigator.pop(c, 'role')),
          ListTile(leading: const Icon(Icons.key), title: const Text('إعادة تعيين كلمة المرور'), onTap: () => Navigator.pop(c, 'pw')),
          ListTile(leading: Icon(active ? Icons.block : Icons.check_circle), title: Text(active ? 'إيقاف الحساب' : 'إعادة تفعيل الحساب'), onTap: () => Navigator.pop(c, 'status')),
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
        itemBuilder: (c, u, reload) => ListTile(
          leading: Icon(u['status'] == 'active' ? Icons.person : Icons.person_off),
          title: Text('${u['full_name']}'),
          subtitle: Text('${u['username']} • ${[for (final r in (u['roles'] as List? ?? [])) (r as Map)['name']].join('، ')}${u['status'] == 'active' ? '' : ' • موقوف'}${u['mfa_enabled'] == true ? ' • دخول بخطوتين' : ''}'),
          onTap: () => _manage(u),
        ),
      ),
    );
  }
}

import 'package:flutter/material.dart';
import 'common.dart';
import 'online.dart';

/// Things waiting for THIS user's decision. The server enforces maker/checker and approval limits; refusals are shown as returned.
class ApprovalsPage extends StatelessWidget {
  const ApprovalsPage({super.key});
  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('الموافقات المعلّقة')),
      body: RemoteList(
        load: () => app.api.getList('/v1/approvals'),
        empty: 'لا توجد موافقات معلّقة',
        itemBuilder: (c, a, reload) => Card(
          child: ListTile(
            title: Text('${a['entity_type']}${a['amount'] != null ? ' — ${fmt(double.parse('${a['amount']}'))}' : ''}'),
            subtitle: Text('${a['requested_at'] ?? ''}'.split('T').first),
            trailing: Row(mainAxisSize: MainAxisSize.min, children: [
              IconButton(
                tooltip: 'رفض',
                icon: const Icon(Icons.close, color: Colors.red),
                onPressed: () async {
                  if (await guarded(c, () => app.api.post('/v1/approvals/${a['id']}/decide', {'approve': false}), ok: 'رُفض الطلب') != null) reload();
                },
              ),
              IconButton(
                tooltip: 'موافقة',
                icon: const Icon(Icons.check, color: Colors.green),
                onPressed: () async {
                  if (await guarded(c, () => app.api.post('/v1/approvals/${a['id']}/decide', {'approve': true}), ok: 'تمت الموافقة') != null) reload();
                },
              ),
            ]),
          ),
        ),
      ),
    );
  }
}

/// In-app notification centre built from live state: operations the server rejected, queue length, pending approvals.
/// NOTE: there is no push notification service connected (that needs FCM/APNs credentials); this is what the user sees when opening the app.
class NotificationsPage extends StatefulWidget {
  const NotificationsPage({super.key});
  @override
  State<NotificationsPage> createState() => _NotificationsPageState();
}

class _NotificationsPageState extends State<NotificationsPage> {
  int? _approvals;
  int? _expenses;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      final api = Scope.of(context).api;
      try {
        final a = await api.getList('/v1/approvals');
        if (mounted) setState(() => _approvals = a.length);
      } catch (_) {}
      try {
        final e = await api.getList('/v1/expenses?status=pending');
        if (mounted) setState(() => _expenses = e.length);
      } catch (_) {}
    });
  }

  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    final items = <Widget>[
      if (app.db.rejected.isNotEmpty) ListTile(leading: const Icon(Icons.error, color: Colors.red), title: Text('${app.db.rejected.length} عملية رفضها الخادم وتحتاج تصحيحاً')),
      if (app.db.pending.isNotEmpty) ListTile(leading: const Icon(Icons.schedule, color: Colors.orange), title: Text('${app.db.pending.length} عملية بانتظار الإرسال')),
      if ((_approvals ?? 0) > 0) ListTile(leading: const Icon(Icons.approval), title: Text('$_approvals طلب بانتظار موافقتك')),
      if ((_expenses ?? 0) > 0) ListTile(leading: const Icon(Icons.payments), title: Text('$_expenses مصروف بانتظار الاعتماد')),
    ];
    return Scaffold(appBar: AppBar(title: const Text('الإشعارات')), body: items.isEmpty ? const Center(child: Text('لا توجد إشعارات')) : ListView(children: items));
  }
}

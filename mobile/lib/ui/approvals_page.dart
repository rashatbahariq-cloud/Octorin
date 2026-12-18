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
          child: Padding(
            padding: const EdgeInsets.all(14),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text(_kind('${a['entity_type']}'), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold)),
              if (a['amount'] != null) Text(fmt(double.parse('${a['amount']}')), style: const TextStyle(fontSize: 28, fontWeight: FontWeight.bold)),
              Text('طُلب في ${'${a['requested_at'] ?? ''}'.split('T').first}', style: const TextStyle(fontSize: 15)),
              const SizedBox(height: 10),
              Row(children: [
                Expanded(
                  child: FilledButton.icon(
                    icon: const Icon(Icons.check),
                    style: FilledButton.styleFrom(backgroundColor: Colors.green.shade700),
                    onPressed: () async {
                      if (await guarded(c, () => app.api.post('/v1/approvals/${a['id']}/decide', {'approve': true}), ok: 'تمت الموافقة') != null) reload();
                    },
                    label: const Text('موافقة'),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: FilledButton.icon(
                    icon: const Icon(Icons.close),
                    style: FilledButton.styleFrom(backgroundColor: Colors.red.shade700),
                    onPressed: () async {
                      if (await guarded(c, () => app.api.post('/v1/approvals/${a['id']}/decide', {'approve': false}), ok: 'رُفض الطلب') != null) reload();
                    },
                    label: const Text('رفض'),
                  ),
                ),
              ]),
            ]),
          ),
        ),
      ),
    );
  }
}

const _kinds = {
  'expense': 'مصروف', 'purchase': 'طلب شراء', 'sales_invoice': 'فاتورة بيع', 'manual_journal': 'قيد محاسبي يدوي', 'weight': 'تذكرة وزن', 'payment': 'سند صرف',
  'weekly_report': 'تقرير أسبوعي', 'cash_shift': 'فرق صندوق', 'production': 'أمر إنتاج', 'cheque': 'شيك', 'refund': 'استرداد',
};
String _kind(String t) => _kinds[t] ?? t;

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

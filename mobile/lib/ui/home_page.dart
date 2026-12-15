import 'package:flutter/material.dart';
import '../sync/sync_engine.dart';
import 'common.dart';
import 'forms.dart';
import 'sync_page.dart';
import 'voice_page.dart';

class HomePage extends StatelessWidget {
  const HomePage({super.key});
  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    final r = app.lastReport;
    final offline = r?.outcome == SyncOutcome.offline;
    return Scaffold(
      appBar: AppBar(title: Text(app.tenantName ?? 'SAAS BY OCTORIN'), actions: [IconButton(tooltip: 'تسجيل الخروج', icon: const Icon(Icons.logout), onPressed: app.logout)]),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        Card(
          color: offline ? Colors.amber.shade100 : Colors.green.shade50,
          child: ListTile(
            leading: Icon(offline ? Icons.cloud_off : Icons.cloud_done),
            title: Text(offline ? 'غير متصل — العمل مستمر على الجهاز' : app.syncing ? 'جارٍ المزامنة…' : 'متصل'),
            subtitle: Text('بانتظار الإرسال: ${app.db.pending.length}  •  بحاجة لمراجعة: ${app.db.rejected.length}'
                '${app.db.lastSyncAt == null ? '' : '\nآخر مزامنة: ${app.db.lastSyncAt!.toLocal().toString().substring(0, 16)}'}'),
            trailing: TextButton(onPressed: app.syncing ? null : app.sync, child: const Text('مزامنة الآن')),
          ),
        ),
        if (app.db.rejected.isNotEmpty)
          Card(
            color: Theme.of(context).colorScheme.errorContainer,
            child: ListTile(leading: const Icon(Icons.error_outline), title: Text('${app.db.rejected.length} عملية رفضها الخادم وتحتاج تصحيحاً'), onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const SyncPage()))),
          ),
        const SizedBox(height: 8),
        _tile(context, Icons.point_of_sale, 'فاتورة بيع', const SalePage()),
        _tile(context, Icons.payments, 'مصروف', const ExpensePage()),
        _tile(context, Icons.request_quote, 'سند قبض من زبون', const ReceiptPage()),
        _tile(context, Icons.mic, 'إدخال صوتي/نصي (يتطلب اتصالاً)', const VoicePage()),
        _tile(context, Icons.sync, 'مركز المزامنة', const SyncPage()),
      ]),
    );
  }

  Widget _tile(BuildContext c, IconData i, String t, Widget page) => Card(child: ListTile(leading: Icon(i), title: Text(t), trailing: const Icon(Icons.chevron_left), onTap: () => Navigator.of(c).push(MaterialPageRoute(builder: (_) => page))));
}

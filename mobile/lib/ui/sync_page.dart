import 'package:flutter/material.dart';
import '../sync/local_db.dart';
import 'common.dart';

class SyncPage extends StatelessWidget {
  const SyncPage({super.key});
  String _label(QueuedOp o) => switch (o.type) { 'expense.create' => 'مصروف', 'sale.create' => 'فاتورة بيع', 'receipt.create' => 'سند قبض', _ => o.type };
  String _summary(QueuedOp o) => [if (o.payload['amount'] != null) 'المبلغ ${o.payload['amount']}', if ((o.payload['items'] as List?)?.isNotEmpty ?? false) 'الكمية ${(o.payload['items'] as List).first['qty']}'].join(' • ');

  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('مركز المزامنة')),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        Text('رُفضت من الخادم (${app.db.rejected.length})', style: Theme.of(context).textTheme.titleMedium),
        const Text('لا تُحذف هذه العمليات تلقائياً. صحّح السبب ثم أعد الإدخال، أو احذفها بعد المراجعة.'),
        for (final r in app.db.rejected)
          Card(
            child: ListTile(
              title: Text('${_label(r.op)} — ${r.message}'),
              subtitle: Text('${_summary(r.op)}\n${r.code}'),
              isThreeLine: true,
              trailing: TextButton(onPressed: () => app.engine.discard(r), child: const Text('حذف')),
            ),
          ),
        const Divider(height: 32),
        Text('بانتظار الإرسال (${app.db.pending.length})', style: Theme.of(context).textTheme.titleMedium),
        for (final o in app.db.pending)
          ListTile(
            leading: const Icon(Icons.schedule),
            title: Text(_label(o)),
            subtitle: Text('${_summary(o)}${o.attempts > 0 ? '\nمحاولات: ${o.attempts}${o.lastError != null ? ' (${o.lastError})' : ''}' : ''}'),
          ),
        if (app.db.pending.isEmpty) const Padding(padding: EdgeInsets.all(8), child: Text('لا توجد عمليات معلقة')),
      ]),
    );
  }
}

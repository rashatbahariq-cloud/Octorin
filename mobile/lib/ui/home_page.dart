import 'package:flutter/material.dart';
import '../sync/sync_engine.dart';
import 'common.dart';
import 'approvals_page.dart';
import 'forms.dart';
import 'offline_weight_page.dart';
import 'sales_page.dart';
import 'more_pages.dart';
import 'production_page.dart';
import 'purchases_page.dart';
import 'payroll_page.dart';
import 'opening_page.dart';
import 'users_page.dart';
import 'weekly_reports_page.dart';
import 'weights_page.dart';
import 'sync_page.dart';
import 'ops_pages.dart';
import 'voice_page.dart';

class HomePage extends StatelessWidget {
  const HomePage({super.key});
  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    final r = app.lastReport;
    final offline = r?.outcome == SyncOutcome.offline;
    return Scaffold(
      appBar: AppBar(title: Text(app.tenantName ?? 'SAAS BY OCTORIN'), actions: [IconButton(tooltip: 'الإشعارات', icon: Badge(isLabelVisible: app.db.rejected.isNotEmpty, label: Text('${app.db.rejected.length}'), child: const Icon(Icons.notifications)), onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const NotificationsPage()))), IconButton(tooltip: 'تسجيل الخروج', icon: const Icon(Icons.logout), onPressed: app.logout)]),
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
        _section('تعمل دون اتصال (تُحفظ على الجهاز ثم تُزامَن)'),
        _tile(context, Icons.point_of_sale, 'فاتورة بيع', const SalePage()),
        _tile(context, Icons.add_shopping_cart, 'طلب شراء', const PurchasePage()),
        _tile(context, Icons.payments, 'مصروف', const ExpensePage()),
        _tile(context, Icons.request_quote, 'سند قبض من زبون', const ReceiptPage()),
        _tile(context, Icons.outbox, 'سند صرف لمورد', const VoucherPage()),
        _tile(context, Icons.scale, 'وزنة دون اتصال (تصوير الميزان)', const OfflineWeightPage()),
        _section('تحتاج اتصالاً بالخادم'),
        _tile(context, Icons.scale, 'تذاكر الوزن واعتمادها', const WeightsPage()),
        _tile(context, Icons.receipt_long, 'فواتير البيع وملف PDF', const SalesPage()),
        _tile(context, Icons.approval, 'الموافقات المعلّقة', const ApprovalsPage()),
        _tile(context, Icons.fact_check, 'اعتماد المصروفات', const ExpenseApprovalsPage()),
        _tile(context, Icons.shopping_cart, 'أوامر الشراء (موافقة/استلام)', const PurchasesPage()),
        _tile(context, Icons.precision_manufacturing, 'الإنتاج', const ProductionPage()),
        _tile(context, Icons.inventory_2, 'أرصدة المخزون', const InventoryPage()),
        _tile(context, Icons.swap_horiz, 'تحويل بين المخازن', const TransferPage()),
        _tile(context, Icons.account_balance_wallet, 'الصندوق وتسليم الوردية', const CashShiftsPage()),
        _tile(context, Icons.person, 'الزبائن وكشف الحساب', const PartiesPage(customers: true)),
        _tile(context, Icons.local_shipping, 'الموردون وكشف الحساب', const PartiesPage(customers: false)),
        _tile(context, Icons.event_note, 'الشيكات المؤجلة', const ChequesPage()),
        _tile(context, Icons.payments_outlined, 'كشف الرواتب الشهري', const PayrollPage()),
        _tile(context, Icons.summarize, 'التقارير الأسبوعية (للمالك)', const WeeklyReportsPage()),
        _tile(context, Icons.manage_accounts, 'المستخدمون (للمالك)', const UsersPage()),
        _tile(context, Icons.menu_book, 'الأرصدة الافتتاحية — نقل الدفاتر الورقية (للمالك)', const OpeningPage()),
        _tile(context, Icons.currency_exchange, 'مصارفة / استرداد / عربون', const MoneyToolsPage()),
        _tile(context, Icons.groups, 'العمال والأجور', const WorkersPage()),
        _tile(context, Icons.build, 'المعدات والصيانة', const EquipmentPage()),
        _tile(context, Icons.bar_chart, 'التقارير (أعمار الذمم / الربحية)', const ReportsPage()),
        _tile(context, Icons.mic, 'إدخال صوتي/نصي', const VoicePage()),
        _tile(context, Icons.sync, 'مركز المزامنة', const SyncPage()),
      ]),
    );
  }

  Widget _section(String t) => Padding(padding: const EdgeInsets.fromLTRB(4, 16, 4, 4), child: Text(t, style: const TextStyle(fontWeight: FontWeight.bold)));

  Widget _tile(BuildContext c, IconData i, String t, Widget page) => Card(child: ListTile(leading: Icon(i), title: Text(t), trailing: const Icon(Icons.chevron_left), onTap: () => Navigator.of(c).push(MaterialPageRoute(builder: (_) => page))));
}

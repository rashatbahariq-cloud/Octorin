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
        ..._sectionOf(app, 'تعمل دون اتصال (تُحفظ على الجهاز ثم تُزامَن)', [
        _tile(context, Icons.point_of_sale, 'فاتورة بيع', const SalePage(), 'sales.create'),
        _tile(context, Icons.add_shopping_cart, 'طلب شراء', const PurchasePage(), 'purchases.create'),
        _tile(context, Icons.payments, 'مصروف', const ExpensePage(), 'expenses.create'),
        _tile(context, Icons.request_quote, 'سند قبض من زبون', const ReceiptPage(), 'cash.receive'),
        _tile(context, Icons.outbox, 'سند صرف لمورد', const VoucherPage(), 'cash.pay'),
        _tile(context, Icons.scale, 'وزنة دون اتصال (تصوير الميزان)', const OfflineWeightPage(), 'weights.capture'),
        ]),
        ..._sectionOf(app, 'تحتاج اتصالاً بالخادم', [
        _tile(context, Icons.scale, 'تذاكر الوزن واعتمادها', const WeightsPage(), 'weights.view'),
        _tile(context, Icons.receipt_long, 'فواتير البيع وملف PDF', const SalesPage(), 'sales.view'),
        _tile(context, Icons.approval, 'الموافقات المعلّقة', const ApprovalsPage(), 'approvals.decide'),
        _tile(context, Icons.fact_check, 'اعتماد المصروفات', const ExpenseApprovalsPage(), 'expenses.approve'),
        _tile(context, Icons.shopping_cart, 'أوامر الشراء (موافقة/استلام)', const PurchasesPage(), 'purchases.view'),
        _tile(context, Icons.precision_manufacturing, 'الإنتاج', const ProductionPage(), 'production.view'),
        _tile(context, Icons.inventory_2, 'أرصدة المخزون', const InventoryPage(), 'inventory.view'),
        _tile(context, Icons.swap_horiz, 'تحويل بين المخازن', const TransferPage(), 'inventory.transfer'),
        _tile(context, Icons.account_balance_wallet, 'الصندوق وتسليم الوردية', const CashShiftsPage(), 'cash.view'),
        _tile(context, Icons.person, 'الزبائن وكشف الحساب', const PartiesPage(customers: true), 'customers.view'),
        _tile(context, Icons.local_shipping, 'الموردون وكشف الحساب', const PartiesPage(customers: false), 'suppliers.view'),
        _tile(context, Icons.event_note, 'الشيكات المؤجلة', const ChequesPage(), 'cash.view'),
        _tile(context, Icons.payments_outlined, 'كشف الرواتب الشهري', const PayrollPage(), 'cash.view'),
        _tile(context, Icons.summarize, 'التقارير الأسبوعية (للمالك)', const WeeklyReportsPage(), 'accounting.close_period'),
        _tile(context, Icons.manage_accounts, 'المستخدمون (للمالك)', const UsersPage(), 'users.view'),
        _tile(context, Icons.menu_book, 'الأرصدة الافتتاحية — نقل الدفاتر الورقية (للمالك)', const OpeningPage(), 'accounting.post_manual'),
        _tile(context, Icons.currency_exchange, 'مصارفة / استرداد / عربون', const MoneyToolsPage(), 'cash.pay'),
        _tile(context, Icons.groups, 'العمال والأجور', const WorkersPage(), 'cash.view'),
        _tile(context, Icons.build, 'المعدات والصيانة', const EquipmentPage(), 'production.view'),
        _tile(context, Icons.bar_chart, 'التقارير (أعمار الذمم / الربحية)', const ReportsPage(), 'reports.view'),
        _tile(context, Icons.mic, 'إدخال صوتي/نصي', const VoicePage(), 'voice.use'),
        ]),
        _tile(context, Icons.sync, 'مركز المزامنة', const SyncPage(), null),
      ]),
    );
  }

  /// A section title with its tiles; both disappear when this user may use none of them.
  List<Widget> _sectionOf(dynamic app, String title, List<Widget> tiles) {
    if (!tiles.any((w) => w is! SizedBox)) return const [];
    return [_section(title), ...tiles];
  }

  Widget _section(String t) => Padding(padding: const EdgeInsets.fromLTRB(4, 16, 4, 4), child: Text(t, style: const TextStyle(fontWeight: FontWeight.bold)));

  /// A screen is shown only to users who hold its permission (the server checks it again on every request). `perm == null` = everyone.
  Widget _tile(BuildContext c, IconData i, String t, Widget page, String? perm) {
    if (perm != null && !Scope.of(c).can(perm)) return const SizedBox.shrink();
    return Card(child: ListTile(leading: Icon(i), title: Text(t), trailing: const Icon(Icons.chevron_left), onTap: () => Navigator.of(c).push(MaterialPageRoute(builder: (_) => page))));
  }
}

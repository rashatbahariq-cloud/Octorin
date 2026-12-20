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
import 'setup_page.dart';
import 'users_page.dart';
import 'weekly_reports_page.dart';
import 'weights_page.dart';
import 'sync_page.dart';
import 'ops_pages.dart';
import 'voice_page.dart';
import 'backup_page.dart';
import 'finance_page.dart';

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
            leading: Icon(offline ? Icons.cloud_off : Icons.cloud_done, size: 32),
            title: Text(offline ? 'بدون إنترنت — اشتغل عادي${app.db.pending.isEmpty ? '' : ' • بانتظار الإرسال: ${app.db.pending.length}'}' : app.syncing ? 'جارٍ الإرسال…' : app.db.pending.isEmpty ? 'كل شيء مُرسل ✓' : 'بانتظار الإرسال: ${app.db.pending.length}', style: const TextStyle(fontWeight: FontWeight.bold)),
            trailing: TextButton(onPressed: app.syncing ? null : app.sync, child: const Text('إرسال الآن')),
          ),
        ),
        if (app.db.rejected.isNotEmpty)
          Card(
            color: Theme.of(context).colorScheme.errorContainer,
            child: ListTile(leading: const Icon(Icons.error_outline), title: Text('${app.db.rejected.length} عملية رفضها الخادم وتحتاج تصحيحاً'), onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const SyncPage()))),
          ),
        const SizedBox(height: 8),
        ..._sectionOf(app, 'العمل اليومي — يعمل دون إنترنت', [
        _tile(context, Icons.point_of_sale, 'فاتورة بيع', const SalePage(), 'sales.create'),
        _tile(context, Icons.add_shopping_cart, 'طلب شراء', const PurchasePage(), 'purchases.create'),
        _tile(context, Icons.payments, 'مصروف', const ExpensePage(), 'expenses.create'),
        _tile(context, Icons.request_quote, 'سند قبض من زبون', const ReceiptPage(), 'cash.receive'),
        _tile(context, Icons.outbox, 'سند صرف لمورد', const VoucherPage(), 'cash.pay'),
        _tile(context, Icons.scale, 'وزنة (تصوير الميزان)', const OfflineWeightPage(), 'weights.capture'),
        ]),
        ..._sectionOf(app, 'المتابعة والإدارة — تحتاج إنترنت', [
        _tile(context, Icons.scale, 'تذاكر الوزن', const WeightsPage(), 'weights.view'),
        _tile(context, Icons.receipt_long, 'فواتير البيع', const SalesPage(), 'sales.view'),
        _tile(context, Icons.approval, 'الموافقات المعلّقة', const ApprovalsPage(), 'approvals.decide'),
        _tile(context, Icons.fact_check, 'اعتماد المصروفات', const ExpenseApprovalsPage(), 'expenses.approve'),
        _tile(context, Icons.shopping_cart, 'أوامر الشراء', const PurchasesPage(), 'purchases.view'),
        _tile(context, Icons.precision_manufacturing, 'الإنتاج', const ProductionPage(), 'production.view'),
        _tile(context, Icons.inventory_2, 'أرصدة المخزون', const InventoryPage(), 'inventory.view'),
        _tile(context, Icons.swap_horiz, 'تحويل بين المخازن', const TransferPage(), 'inventory.transfer'),
        _tile(context, Icons.account_balance_wallet, 'الصندوق', const CashShiftsPage(), 'cash.view'),
        _tile(context, Icons.person, 'الزبائن', const PartiesPage(customers: true), 'customers.view'),
        _tile(context, Icons.local_shipping, 'الموردون', const PartiesPage(customers: false), 'suppliers.view'),
        _tile(context, Icons.event_note, 'الشيكات المؤجلة', const ChequesPage(), 'cash.view'),
        _tile(context, Icons.payments_outlined, 'الرواتب', const PayrollPage(), 'cash.view'),
        _tile(context, Icons.summarize, 'التقارير الأسبوعية', const WeeklyReportsPage(), 'accounting.close_period'),
        _tile(context, Icons.manage_accounts, 'المستخدمون', const UsersPage(), 'users.view'),
        _tile(context, Icons.rocket_launch, 'الإعداد الأولي', const SetupPage(), 'settings.manage'),
        _tile(context, Icons.menu_book, 'الأرصدة الافتتاحية', const OpeningPage(), 'accounting.post_manual'),
        _tile(context, Icons.currency_exchange, 'مصارفة واسترداد', const MoneyToolsPage(), 'cash.pay'),
        _tile(context, Icons.trending_up, 'الحسابات والأرباح', const FinancePage(), 'accounting.close_period'),
        _tile(context, Icons.backup, 'النسخ الاحتياطي', const BackupPage(), 'export.data'),
        _tile(context, Icons.groups, 'العمال والأجور', const WorkersPage(), 'cash.view'),
        _tile(context, Icons.build, 'المعدات والصيانة', const EquipmentPage(), 'production.view'),
        _tile(context, Icons.bar_chart, 'التقارير', const ReportsPage(), 'reports.view'),
        _tile(context, Icons.mic, 'إدخال صوتي', const VoicePage(), 'voice.use'),
        ]),
        _tile(context, Icons.sync, 'مركز المزامنة', const SyncPage(), null),
      ]),
    );
  }

  static const _hidden = SizedBox.shrink();

  /// A section title with its big buttons in a two-column grid; both disappear when this user may use none of them.
  List<Widget> _sectionOf(dynamic app, String title, List<Widget> tiles) {
    final shown = tiles.where((w) => !identical(w, _hidden)).toList();
    if (shown.isEmpty) return const [];
    return [
      _section(title),
      Wrap(spacing: 10, runSpacing: 10, children: [for (final w in shown) w]),
    ];
  }

  Widget _section(String t) => Padding(padding: const EdgeInsets.fromLTRB(4, 18, 4, 8), child: Text(t, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 18)));

  /// A screen is shown only to users who hold its permission (the server checks it again on every request). `perm == null` = everyone.
  /// Big square button: one icon, one short word. Half the screen width each, so two fit on every phone.
  Widget _tile(BuildContext c, IconData i, String t, Widget page, String? perm) {
    if (perm != null && !Scope.of(c).can(perm)) return _hidden;
    final w = (MediaQuery.of(c).size.width - 16 * 2 - 10) / 2;
    final cs = Theme.of(c).colorScheme;
    return SizedBox(
      width: w,
      height: 118,
      child: Material(
        color: cs.primaryContainer,
        borderRadius: BorderRadius.circular(20),
        child: InkWell(
          borderRadius: BorderRadius.circular(20),
          onTap: () => Navigator.of(c).push(MaterialPageRoute(builder: (_) => page)),
          child: Padding(
            padding: const EdgeInsets.all(10),
            child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
              Icon(i, size: 40, color: cs.onPrimaryContainer),
              const SizedBox(height: 8),
              Text(t, textAlign: TextAlign.center, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: cs.onPrimaryContainer)),
            ]),
          ),
        ),
      ),
    );
  }
}

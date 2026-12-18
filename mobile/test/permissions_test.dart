import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octorin_factory/core/api_client.dart';
import 'package:octorin_factory/storage/encrypted_store.dart';
import 'package:octorin_factory/sync/local_db.dart';
import 'package:octorin_factory/sync/sync_engine.dart';
import 'package:octorin_factory/core/app_state.dart';
import 'package:octorin_factory/ui/common.dart';
import 'package:octorin_factory/ui/home_page.dart';
import 'support.dart';

Future<AppState> user(Set<String>? perms) async {
  final db = await LocalDb.open(MemoryJsonStore());
  final api = FakeServer();
  final s = AppState(db: db, api: api, engine: SyncEngine(db, api, deviceId: 'd'), tokens: MemoryTokenStore(), tenantName: 'معمل');
  s.loggedIn = true;
  s.permissions = perms;
  return s;
}

Future<void> open(WidgetTester t, AppState s) async {
  t.view.physicalSize = const Size(900, 6000);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
  await t.pumpWidget(Scope(state: s, child: const MaterialApp(locale: Locale('ar'), home: Directionality(textDirection: TextDirection.rtl, child: HomePage()))));
  await t.pumpAndSettle();
}

void main() {
  testWidgets('a sales rep sees only the sales screens — no owner, accounting, users or payroll screens', (t) async {
    await open(t, await user({'sales.create', 'sales.view', 'customers.view', 'inventory.view', 'sync.use'}));
    expect(find.text('فاتورة بيع'), findsOneWidget);
    expect(find.text('فواتير البيع وملف PDF'), findsOneWidget);
    expect(find.text('الزبائن وكشف الحساب'), findsOneWidget);
    expect(find.text('أرصدة المخزون'), findsOneWidget);
    for (final hidden in ['المستخدمون (للمالك)', 'التقارير الأسبوعية (للمالك)', 'كشف الرواتب الشهري', 'الأرصدة الافتتاحية — نقل الدفاتر الورقية (للمالك)', 'الصندوق وتسليم الوردية', 'سند صرف لمورد', 'الموافقات المعلّقة', 'الموردون وكشف الحساب', 'طلب شراء']) {
      expect(find.text(hidden), findsNothing, reason: hidden);
    }
  });

  testWidgets('the owner (all permissions) sees the owner screens', (t) async {
    await open(t, await user({'users.view', 'accounting.close_period', 'accounting.post_manual', 'cash.view', 'cash.pay'}));
    expect(find.text('المستخدمون (للمالك)'), findsOneWidget);
    expect(find.text('التقارير الأسبوعية (للمالك)'), findsOneWidget);
    expect(find.text('الأرصدة الافتتاحية — نقل الدفاتر الورقية (للمالك)'), findsOneWidget);
  });

  testWidgets('permissions not known yet: nothing is shown except sync (fail closed)', (t) async {
    await open(t, await user(null));
    expect(find.text('فاتورة بيع'), findsNothing);
    expect(find.text('المستخدمون (للمالك)'), findsNothing);
    expect(find.text('مركز المزامنة'), findsOneWidget);
  });

  test('a resumed session loads the saved permissions offline and refreshes them from the server', () async {
    final db = await LocalDb.open(MemoryJsonStore());
    final api = _MeApi(['sales.view']);
    final kv = MemoryKeyValueStore();
    await kv.write('octorin.perms', 'sales.create');
    final tokens = MemoryTokenStore();
    await tokens.save(Tokens('a', 'r'));
    final s = AppState(db: db, api: api, engine: SyncEngine(db, api, deviceId: 'd'), tokens: tokens, kv: kv);
    await s.init();
    await Future<void>.delayed(const Duration(milliseconds: 50));
    expect(s.can('sales.view'), true);
    expect(s.can('sales.create'), false); // the server's answer replaced the saved list
    expect(await kv.read('octorin.perms'), 'sales.view');
    await s.logout();
    expect(s.permissions, isNull);
    expect(await kv.read('octorin.perms'), isNull);
    s.dispose();
  });
}

class _MeApi extends FakeServer {
  _MeApi(this.perms);
  final List<String> perms;
  @override
  Future<Map<String, dynamic>> get(String path) async => path == '/v1/auth/me' ? {'permissions': perms} : {'items': <dynamic>[]};
}

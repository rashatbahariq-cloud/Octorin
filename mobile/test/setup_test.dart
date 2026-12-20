import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octorin_factory/core/api_client.dart';
import 'package:octorin_factory/core/app_state.dart';
import 'package:octorin_factory/storage/encrypted_store.dart';
import 'package:octorin_factory/sync/local_db.dart';
import 'package:octorin_factory/sync/sync_engine.dart';
import 'package:octorin_factory/ui/common.dart';
import 'package:octorin_factory/ui/setup_page.dart';
import 'fakes.dart';
import 'support.dart';

Future<AppState> owner(ScriptedApi api) async {
  final db = await LocalDb.open(MemoryJsonStore());
  final tokens = MemoryTokenStore()..save(Tokens('a', 'r'));
  final s = AppState(db: db, api: api, engine: SyncEngine(db, api, deviceId: 'd'), tokens: tokens);
  s.loggedIn = true;
  s.permissions = {'warehouses.manage', 'settings.manage', 'items.manage', 'accounting.post_manual'};
  return s;
}

void main() {
  tallScreen();

  testWidgets('empty factory: each section says nothing was added; adding a warehouse sends a generated code and refreshes the list', (t) async {
    final api = ScriptedApi();
    final whs = <Map<String, dynamic>>[];
    api.routes['GET /v1/warehouses'] = (_) => List<Map<String, dynamic>>.from(whs);
    api.routes['GET /v1/cashboxes'] = (_) => [];
    api.routes['GET /v1/items'] = (_) => [];
    api.routes['GET /v1/sync/pull'] = (_) => {'cursor': 'c1'};
    api.routes['POST /v1/warehouses'] = (b) {
      final r = {'id': 'w1', 'code': b['code'], 'name_ar': b['nameAr']};
      whs.add(r);
      return r;
    };
    final s = await owner(api);
    await t.pumpWidget(Scope(state: s, child: const MaterialApp(locale: Locale('ar'), home: Directionality(textDirection: TextDirection.rtl, child: SetupPage()))));
    await t.pumpAndSettle();
    expect(find.text('لم يُضف شيء بعد'), findsNWidgets(3));

    await t.tap(find.text('إضافة مخزن'));
    await t.pumpAndSettle();
    await t.enterText(find.widgetWithText(TextFormField, 'الاسم'), 'المخزن الرئيسي');
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();

    expect(api.bodies['POST /v1/warehouses']!.single, {'code': 'WH-001', 'nameAr': 'المخزن الرئيسي', 'kind': 'general'});
    expect(find.text('المخزن الرئيسي'), findsOneWidget);
    expect(find.text('لم يُضف شيء بعد'), findsNWidgets(2));
    expect(api.calls, contains('GET /v1/sync/pull'));
  });

  testWidgets('item: kind, unit and price are sent as chosen; a blank name is refused', (t) async {
    final api = ScriptedApi();
    api.routes['GET /v1/warehouses'] = (_) => [];
    api.routes['GET /v1/cashboxes'] = (_) => [];
    api.routes['GET /v1/items'] = (_) => [{'id': 'i1', 'code': 'ITM-004', 'name_ar': 'بلاستيك', 'kind': 'raw_material', 'unit_code': 'kg'}];
    api.routes['GET /v1/sync/pull'] = (_) => {'cursor': 'c1'};
    api.routes['POST /v1/items'] = (b) => {'id': 'i2', ...b};
    final s = await owner(api);
    await t.pumpWidget(Scope(state: s, child: const MaterialApp(locale: Locale('ar'), home: Directionality(textDirection: TextDirection.rtl, child: SetupPage()))));
    await t.pumpAndSettle();

    await t.tap(find.text('إضافة صنف'));
    await t.pumpAndSettle();
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();
    expect(find.text('اكتب الاسم'), findsOneWidget);
    expect(api.bodies['POST /v1/items'], isNull);

    await t.enterText(find.widgetWithText(TextFormField, 'الاسم'), 'كارتون مكبوس');
    await t.tap(find.text('مادة خام (تُشترى)'));
    await t.pumpAndSettle();
    await t.tap(find.text('منتج جاهز (يُباع)').last);
    await t.pumpAndSettle();
    await t.enterText(find.widgetWithText(TextFormField, 'سعر البيع للوحدة (اختياري)'), '450');
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();

    expect(api.bodies['POST /v1/items']!.single, {'code': 'ITM-005', 'nameAr': 'كارتون مكبوس', 'kind': 'finished_product', 'unitCode': 'kg', 'defaultSalePrice': '450'});
  });

  testWidgets('without the permission the add button is replaced by a notice', (t) async {
    final api = ScriptedApi();
    for (final p in ['warehouses', 'cashboxes', 'items']) {
      api.routes['GET /v1/$p'] = (_) => [];
    }
    final s = await owner(api);
    s.permissions = {};
    await t.pumpWidget(Scope(state: s, child: const MaterialApp(locale: Locale('ar'), home: Directionality(textDirection: TextDirection.rtl, child: SetupPage()))));
    await t.pumpAndSettle();
    expect(find.text('إضافة مخزن'), findsNothing);
    expect(find.text('ليست لديك صلاحية الإضافة هنا'), findsNWidgets(3));
  });
}

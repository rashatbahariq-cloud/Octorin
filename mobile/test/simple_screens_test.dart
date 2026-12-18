import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octorin_factory/core/api_client.dart';
import 'package:octorin_factory/storage/encrypted_store.dart';
import 'package:octorin_factory/sync/local_db.dart';
import 'package:octorin_factory/sync/sync_engine.dart';
import 'package:octorin_factory/core/app_state.dart';
import 'package:octorin_factory/ui/common.dart';
import 'package:octorin_factory/ui/forms.dart';
import 'package:octorin_factory/ui/more_pages.dart';
import 'package:octorin_factory/ui/weights_page.dart';
import 'fakes.dart';
import 'support.dart';

Future<AppState> app(ScriptedApi api) async {
  final db = await LocalDb.open(MemoryJsonStore());
  db.upsertMaster('cashboxes', {'id': 'cb1', 'code': 'CB1', 'name_ar': 'الصندوق الرئيسي', 'currency': 'IQD'});
  db.upsertMaster('expenseCategories', {'id': 'cat1', 'code': 'fuel', 'name_ar': 'وقود وطاقة'});
  db.upsertMaster('expenseCategories', {'id': 'cat2', 'code': 'food', 'name_ar': 'ضيافة'});
  db.upsertMaster('suppliers', {'id': 's1', 'code': 'S1', 'name_ar': 'مورد'});
  final tokens = MemoryTokenStore()..save(Tokens('a', 'r'));
  final s = AppState(db: db, api: api, engine: SyncEngine(db, api, deviceId: 'd'), tokens: tokens);
  s.loggedIn = true;
  return s;
}

Future<void> show(WidgetTester t, AppState s, Widget page) async {
  await t.pumpWidget(Scope(state: s, child: MaterialApp(locale: const Locale('ar'), home: Directionality(textDirection: TextDirection.rtl, child: page))));
  await t.pumpAndSettle();
}

void main() {
  tallScreen();

  testWidgets('expense: pick the category with one tap; an empty description is filled with the category name; no category = no save', (t) async {
    final s = await app(ScriptedApi()..offline = true);
    await show(t, s, const ExpensePage());
    await t.enterText(find.widgetWithText(TextFormField, 'المبلغ'), '25000');
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();
    expect(find.text('اختر التصنيف'), findsOneWidget);
    expect(s.db.pending, isEmpty);
    await t.tap(find.text('ضيافة'));
    await t.pumpAndSettle();
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();
    expect(s.db.pending.single.payload, {'categoryCode': 'food', 'cashboxId': 'cb1', 'amount': '25000', 'description': 'ضيافة'});
  });

  testWidgets('new weighing: operation and first reading are big buttons and are sent as chosen', (t) async {
    final api = ScriptedApi();
    api.routes['POST /v1/weights'] = (_) => {'id': 'w9'};
    api.routes['GET /v1/weights/w9'] = (_) => {'id': 'w9', 'number': 'WT-9', 'vehicle_plate': '12345', 'operation_type': 'sale', 'first_kind': 'tare', 'status': 'capturing', 'readings': []};
    final s = await app(api);
    await show(t, s, const NewWeightPage());
    await t.tap(find.text('بيع'));
    await t.pumpAndSettle();
    await t.enterText(find.widgetWithText(TextFormField, 'رقم السيارة'), '12345');
    await t.tap(find.text('فارغة'));
    await t.pumpAndSettle();
    await t.tap(find.text('بدء الوزنة'));
    await t.pumpAndSettle();
    final b = api.bodies['POST /v1/weights']!.single;
    expect(b['operationType'], 'sale');
    expect(b['firstKind'], 'tare');
    expect(b['vehiclePlate'], '12345');
    expect(find.text('12345'), findsOneWidget); // the plate is the big title of the ticket
    expect(find.textContaining('صوّر شاشة الميزان'), findsOneWidget);
  });

  testWidgets('cash box: with one cashbox "open a period" asks one question and opens it; an open period shows a big close-and-hand-over button', (t) async {
    final api = ScriptedApi();
    var opened = false;
    api.routes['GET /v1/cash/shifts'] = (_) => opened ? [{'id': 'sh1', 'number': 'SH-1', 'status': 'open', 'opening_balance': '100000'}] : [];
    api.routes['POST /v1/cash/shifts/open'] = (_) {
      opened = true;
      return {'id': 'sh1'};
    };
    final s = await app(api);
    await show(t, s, const CashShiftsPage());
    await t.tap(find.text('فتح فترة'));
    await t.pumpAndSettle();
    expect(find.textContaining('الصندوق الرئيسي'), findsOneWidget);
    await t.tap(find.text('فتح'));
    await t.pumpAndSettle();
    expect(api.bodies['POST /v1/cash/shifts/open']!.single, {'cashboxId': 'cb1'});
    expect(find.text('SH-1'), findsOneWidget);
    expect(find.text('إغلاق وتسليم'), findsOneWidget);
  });
}

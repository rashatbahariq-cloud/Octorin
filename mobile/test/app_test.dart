import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octorin_factory/app.dart';
import 'package:octorin_factory/core/api_client.dart';
import 'package:octorin_factory/core/app_state.dart';
import 'package:octorin_factory/storage/encrypted_store.dart';
import 'package:octorin_factory/sync/local_db.dart';
import 'package:octorin_factory/sync/sync_engine.dart';
import 'package:octorin_factory/ui/common.dart';
import 'support.dart';

Future<(AppState, FakeServer)> boot({bool loggedIn = true, Future<Map<String, dynamic>> Function(String, String, String, String?)? login}) async {
  final server = FakeServer()..offline = true; // the phone starts without network
  final db = await LocalDb.open(MemoryJsonStore());
  db.upsertMaster('expenseCategories', {'id': 'cat1', 'code': 'fuel', 'name_ar': 'وقود وطاقة'});
  db.upsertMaster('cashboxes', {'id': 'cb1', 'code': 'CB1', 'name_ar': 'الصندوق الرئيسي', 'currency': 'IQD'});
  db.upsertMaster('warehouses', {'id': 'w1', 'code': 'RAW', 'name_ar': 'مخزن المواد'});
  db.upsertMaster('items', {'id': 'i1', 'code': 'RUB', 'name_ar': 'مطاط', 'unit_code': 'kg'});
  db.upsertMaster('customers', {'id': 'c1', 'code': 'C1', 'name_ar': 'شركة الفرات'});
  final tokens = MemoryTokenStore();
  if (loggedIn) await tokens.save(Tokens('a', 'r'));
  final state = AppState(db: db, api: server, engine: SyncEngine(db, server, deviceId: 'd1'), tokens: tokens, loginFn: login);
  state.loggedIn = loggedIn;
  if (loggedIn) state.permissions = {'accounting.close_period','accounting.post_manual','accounting.view','approvals.decide','cash.pay','cash.receive','cash.view','customers.view','expenses.approve','expenses.create','inventory.transfer','inventory.view','production.view','purchases.create','purchases.view','reports.view','sales.create','sales.view','suppliers.view','sync.use','users.view','voice.use','weights.capture','weights.view'};
  return (state, server);
}

Future<void> pick(WidgetTester t, String label, String item) async {
  await t.tap(find.widgetWithText(DropdownButtonFormField<String>, label));
  await t.pumpAndSettle();
  await t.tap(find.text(item).last);
  await t.pumpAndSettle();
}

void main() {
  tallScreen();
  testWidgets('the app is right-to-left Arabic', (t) async {
    final (state, _) = await boot(loggedIn: false);
    await t.pumpWidget(FactoryApp(state: state));
    await t.pumpAndSettle();
    expect(Directionality.of(t.element(find.text('دخول'))), TextDirection.rtl);
    expect(find.text('رمز المعمل'), findsOneWidget);
  });

  testWidgets('login asks for the MFA code when the server requires it, and shows server errors', (t) async {
    var calls = 0;
    final (state, _) = await boot(loggedIn: false, login: (tn, u, p, totp) async {
      calls++;
      if (totp == null || totp.isEmpty) throw ApiException(401, 'mfa_required', 'أدخل رمز المصادقة الثنائية');
      if (totp != '123456') throw ApiException(401, 'mfa_invalid', 'رمز المصادقة غير صحيح');
      return {'tenant': {'nameAr': 'معمل'}, 'user': {'fullName': 'مالك'}};
    });
    await t.pumpWidget(FactoryApp(state: state));
    await t.enterText(find.widgetWithText(TextField, 'رمز المعمل'), 'plant');
    await t.enterText(find.widgetWithText(TextField, 'اسم المستخدم'), 'owner1');
    await t.enterText(find.widgetWithText(TextField, 'كلمة المرور'), 'x');
    await t.tap(find.text('دخول'));
    await t.pumpAndSettle();
    expect(find.text('رمز المصادقة الثنائية'), findsOneWidget);
    await t.enterText(find.widgetWithText(TextField, 'رمز المصادقة الثنائية'), '000000');
    await t.tap(find.text('دخول'));
    await t.pumpAndSettle();
    expect(find.text('رمز المصادقة غير صحيح'), findsOneWidget);
    expect(state.loggedIn, isFalse);
    expect(calls, 2);
  });

  testWidgets('an expense entered with NO network is saved locally, stays queued, and is visible as pending', (t) async {
    final (state, server) = await boot();
    await t.pumpWidget(FactoryApp(state: state));
    await t.pumpAndSettle();
    expect(find.textContaining('كل شيء مُرسل'), findsOneWidget);
    await t.tap(find.text('مصروف'));
    await t.pumpAndSettle();
    await t.tap(find.text('وقود وطاقة'));
    await t.pumpAndSettle();
    await pick(t, 'الصندوق', 'الصندوق الرئيسي');
    await t.enterText(find.widgetWithText(TextFormField, 'المبلغ'), '٧٥٠٠٠'); // Arabic-Indic digits typed on an Arabic keyboard
    await t.enterText(find.widgetWithText(TextFormField, 'البيان (اختياري)'), 'وقود للمولدة');
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();
    expect(state.db.pending.length, 1);
    final op = state.db.pending.single;
    expect(op.type, 'expense.create');
    expect(op.payload, {'categoryCode': 'fuel', 'cashboxId': 'cb1', 'amount': '75000', 'description': 'وقود للمولدة'});
    expect(server.applied, isEmpty); // nothing reached the server (offline)
    expect(find.textContaining('بانتظار الإرسال: 1'), findsOneWidget);
  });

  testWidgets('form validation blocks bad input: no amount, no queued operation', (t) async {
    final (state, _) = await boot();
    await t.pumpWidget(FactoryApp(state: state));
    await t.pumpAndSettle();
    await t.tap(find.text('مصروف'));
    await t.pumpAndSettle();
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();
    expect(find.text('أدخل مبلغاً صحيحاً'), findsOneWidget);
    expect(state.db.pending, isEmpty);
  });

  testWidgets('a credit sale without a customer is blocked on the device', (t) async {
    final (state, _) = await boot();
    await t.pumpWidget(FactoryApp(state: state));
    await t.pumpAndSettle();
    await t.tap(find.text('فاتورة بيع'));
    await t.pumpAndSettle();
    await pick(t, 'المخزن', 'مخزن المواد');
    await pick(t, 'الصنف', 'مطاط');
    await t.enterText(find.widgetWithText(TextFormField, 'الكمية'), '2000');
    await t.enterText(find.widgetWithText(TextFormField, 'سعر الوحدة'), '850');
    await t.tap(find.text('آجل'));
    await t.pumpAndSettle();
    expect(find.textContaining('البيع الآجل يحتاج تحديد زبون'), findsOneWidget);
    await t.tap(find.text('حفظ وإصدار الفاتورة'));
    await t.pumpAndSettle();
    expect(state.db.pending, isEmpty);
    await pick(t, 'الزبون', 'شركة الفرات');
    await t.tap(find.text('حفظ وإصدار الفاتورة'));
    await t.pumpAndSettle();
    expect(state.db.pending.single.payload['items'], [{'itemId': 'i1', 'qty': '2000', 'unitPrice': '850'}]);
    expect(state.db.pending.single.payload.containsKey('payment'), false);
  });

  testWidgets('a cash sale needs no customer: the paid amount and the only cashbox are filled in automatically', (t) async {
    final (state, _) = await boot();
    await t.pumpWidget(FactoryApp(state: state));
    await t.pumpAndSettle();
    await t.tap(find.text('فاتورة بيع'));
    await t.pumpAndSettle();
    // one warehouse, one item, one cashbox in the test data: nothing to pick
    await t.enterText(find.widgetWithText(TextFormField, 'الكمية'), '2');
    await t.enterText(find.widgetWithText(TextFormField, 'سعر الوحدة'), '850');
    await t.pumpAndSettle();
    expect(find.textContaining('يُدفع كاملًا الآن'), findsOneWidget);
    await t.tap(find.text('حفظ وإصدار الفاتورة'));
    await t.pumpAndSettle();
    final p = state.db.pending.single.payload;
    expect(p['warehouseId'], 'w1');
    expect((p['items'] as List).single['itemId'], 'i1');
    expect(p['payment'], {'cashboxId': 'cb1', 'amount': '1700.00'});
    expect(p.containsKey('customerId'), false);
  });

  testWidgets('rejected operations are shown to the user, not hidden', (t) async {
    final (state, _) = await boot();
    state.db.rejected.add(RejectedOp(op: QueuedOp(opId: 'x', type: 'sale.create', payload: {'items': [{'qty': '999999'}]}, createdAt: DateTime.now()), code: 'insufficient_stock', message: 'الكمية غير كافية', at: DateTime.now()));
    await t.pumpWidget(FactoryApp(state: state));
    await t.pumpAndSettle();
    expect(find.textContaining('رفضها الخادم'), findsOneWidget);
    await t.tap(find.textContaining('رفضها الخادم'));
    await t.pumpAndSettle();
    expect(find.textContaining('الكمية غير كافية'), findsOneWidget);
  });

  test('amount parsing accepts Arabic digits and rejects junk', () {
    expect(parseAmount('٧٥٠٠٠'), '75000');
    expect(parseAmount('1,500.5'), '1500.5');
    expect(parseAmount('0'), isNull);
    expect(parseAmount('12abc'), isNull);
    expect(parseAmount('-5'), isNull);
    expect(parseAmount(''), isNull);
  });
}

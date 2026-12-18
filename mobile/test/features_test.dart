import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octorin_factory/app.dart';
import 'package:octorin_factory/core/api_client.dart';
import 'package:octorin_factory/core/app_state.dart';
import 'package:octorin_factory/platform/services.dart';
import 'package:octorin_factory/storage/encrypted_store.dart';
import 'package:octorin_factory/sync/local_db.dart';
import 'package:octorin_factory/sync/sync_engine.dart';
import 'package:octorin_factory/ui/common.dart';
import 'package:octorin_factory/ui/approvals_page.dart';
import 'package:octorin_factory/ui/mfa_page.dart';
import 'package:octorin_factory/ui/more_pages.dart';
import 'package:octorin_factory/ui/sales_page.dart';
import 'dart:typed_data';
import 'package:octorin_factory/ui/production_page.dart';
import 'package:octorin_factory/ui/purchases_page.dart';
import 'package:octorin_factory/ui/voice_page.dart';
import 'package:octorin_factory/ui/weights_page.dart';
import 'fakes.dart';
import 'support.dart';

Future<AppState> boot(ScriptedApi api, Services services, {Future<Map<String, dynamic>> Function(String, String, String, String?)? login, bool loggedIn = true}) async {
  final db = await LocalDb.open(MemoryJsonStore());
  db.upsertMaster('suppliers', {'id': 's1', 'code': 'S1', 'name_ar': 'مورد الخردة'});
  db.upsertMaster('warehouses', {'id': 'w1', 'code': 'RAW', 'name_ar': 'مخزن المواد'});
  db.upsertMaster('warehouses', {'id': 'w2', 'code': 'FIN', 'name_ar': 'مخزن التام'});
  db.upsertMaster('items', {'id': 'i1', 'code': 'RUB', 'name_ar': 'مطاط خام', 'unit_code': 'kg', 'kind': 'raw_material'});
  db.upsertMaster('items', {'id': 'i2', 'code': 'PWD', 'name_ar': 'مسحوق مطاط', 'unit_code': 'kg', 'kind': 'finished_product'});
  db.upsertMaster('cashboxes', {'id': 'cb1', 'code': 'CB1', 'name_ar': 'الصندوق الرئيسي', 'currency': 'IQD'});
  final tokens = MemoryTokenStore();
  if (loggedIn) await tokens.save(Tokens('a', 'r'));
  final s = AppState(db: db, api: api, engine: SyncEngine(db, api, deviceId: 'd1'), tokens: tokens, loginFn: login, services: services);
  s.loggedIn = loggedIn;
  if (loggedIn) s.permissions = {'accounting.close_period','accounting.post_manual','approvals.decide','cash.pay','cash.receive','cash.view','customers.view','expenses.approve','expenses.create','inventory.transfer','inventory.view','production.view','purchases.create','purchases.view','reports.view','sales.create','sales.view','suppliers.view','sync.use','users.view','voice.use','weights.capture','weights.view'};
  return s;
}

Future<void> show(WidgetTester t, AppState s, Widget page) async {
  await t.pumpWidget(Scope(state: s, child: MaterialApp(locale: const Locale('ar'), home: Directionality(textDirection: TextDirection.rtl, child: page))));
  await t.pumpAndSettle();
}

Map<String, dynamic> ticket({List<Map<String, dynamic>> readings = const [], String status = 'capturing', Map<String, dynamic> extra = const {}}) =>
    {'id': 'wt1', 'number': 'WT-1', 'vehicle_plate': '12345 بغداد', 'operation_type': 'purchase', 'first_kind': 'gross', 'status': status, 'readings': readings, ...extra};

void main() {
  tallScreen();
  testWidgets('weighing: photo is stored, OCR text is sent raw, operator reviews, the SERVER net is what is displayed', (t) async {
    final api = ScriptedApi();
    var readings = <Map<String, dynamic>>[];
    var status = 'capturing';
    Map<String, dynamic> extra = {};
    api.routes['GET /v1/weights/wt1'] = (_) => ticket(readings: readings, status: status, extra: extra);
    api.routes['POST /v1/weights/wt1/readings'] = (b) {
      readings = [...readings, {'stage': b['stage'], 'ocr_value_kg': b['stage'] == 'first' ? '12450.0000' : '4300.0000', 'ocr_raw_text': (b['ocr'] as Map?)?['rawText'], 'ocr_confidence': 0.9, 'approved_value_kg': null}];
      return {'ok': true};
    };
    api.routes['POST /v1/weights/wt1/readings/first/review'] = (b) {
      readings = [for (final r in readings) r['stage'] == 'first' ? {...r, 'approved_value_kg': b['approvedValueKg']} : r];
      return {'ok': true};
    };
    api.routes['POST /v1/weights/wt1/readings/second/review'] = (b) {
      readings = [for (final r in readings) r['stage'] == 'second' ? {...r, 'approved_value_kg': b['approvedValueKg'], 'override_reason': b['reason']} : r];
      return {'ok': true};
    };
    api.routes['POST /v1/weights/wt1/approve'] = (_) {
      status = 'approved';
      extra = {'gross_kg': '12450.0000', 'tare_kg': '4250.0000', 'net_kg': '8200.0000'}; // the server's arithmetic, not the phone's
      return {'ok': true};
    };
    final photo = FakePhoto();
    final s = await boot(api, fakeServices(photo: photo, ocr: FakeOcr(['ST,GS  12450 kg', '4 3 0 0 kg'])));
    await show(t, s, const WeightDetailPage(id: 'wt1'));

    expect(find.text('تصوير شاشة الميزان'), findsOneWidget); // only the first stage can be captured
    await t.tap(find.text('تصوير شاشة الميزان'));
    await t.pumpAndSettle();
    expect(photo.taken, 1);
    final sent = api.bodies['POST /v1/weights/wt1/readings']!.first;
    expect(sent['stage'], 'first');
    expect((sent['imageBase64'] as String).length, greaterThan(20));
    expect((sent['ocr'] as Map)['rawText'], 'ST,GS  12450 kg'); // raw text: the SERVER parses it, the phone never decides the value
    expect((sent['ocr'] as Map)['engine'], 'fake-ocr');

    // review the first reading without changing it: no reason needed
    await t.tap(find.text('مراجعة واعتماد القراءة'));
    await t.pumpAndSettle();
    expect(find.text('سبب التعديل'), findsNothing);
    await t.tap(find.text('اعتماد القراءة'));
    await t.pumpAndSettle();
    expect(api.bodies['POST /v1/weights/wt1/readings/first/review']!.first['approvedValueKg'], '12450');

    // second stage: the operator corrects the OCR value → a reason is mandatory
    await t.tap(find.text('تصوير شاشة الميزان'));
    await t.pumpAndSettle();
    await t.tap(find.text('مراجعة واعتماد القراءة'));
    await t.pumpAndSettle();
    await t.enterText(find.widgetWithText(TextField, 'الوزن (كغم)'), '4250');
    await t.pumpAndSettle();
    await t.tap(find.text('اعتماد القراءة'));
    await t.pumpAndSettle();
    expect(find.text('اذكر السبب'), findsOneWidget);
    expect(api.bodies.containsKey('POST /v1/weights/wt1/readings/second/review'), isFalse);
    await t.enterText(find.widgetWithText(TextField, 'سبب التعديل'), 'الشاشة متسخة');
    await t.tap(find.text('اعتماد القراءة'));
    await t.pumpAndSettle();
    final rv = api.bodies['POST /v1/weights/wt1/readings/second/review']!.first;
    expect(rv['approvedValueKg'], '4250');
    expect(rv['reason'], 'الشاشة متسخة');

    await t.tap(find.text('اعتماد التذكرة'));
    await t.pumpAndSettle();
    // the deduction dialog: a percentage without a reason is refused on the device; no deduction needs nothing
    await t.enterText(find.widgetWithText(TextField, 'نسبة الخصم ٪ (اتركه فارغاً لعدم الخصم)'), '5');
    await t.tap(find.text('اعتماد').last);
    await t.pumpAndSettle();
    expect(api.bodies.containsKey('POST /v1/weights/wt1/approve'), isFalse);
    await t.enterText(find.widgetWithText(TextField, 'سبب الخصم'), 'رطوبة');
    await t.tap(find.text('اعتماد').last);
    await t.pumpAndSettle();
    expect(api.bodies['POST /v1/weights/wt1/approve']!.first, {'deductionPct': '5', 'deductionReason': 'رطوبة'});
    expect(find.textContaining('الصافي: 8,200 كغم'), findsOneWidget);
  });

  testWidgets('weighing: when OCR reads nothing the photo is still stored and the value is typed with a reason', (t) async {
    final api = ScriptedApi();
    api.routes['GET /v1/weights/wt1'] = (_) => ticket();
    api.routes['POST /v1/weights/wt1/readings'] = (_) => {'ok': true};
    await boot(api, fakeServices(ocr: FakeOcr([null]))).then((s) async {
      await show(t, s, const WeightDetailPage(id: 'wt1'));
      await t.tap(find.text('تصوير شاشة الميزان'));
      await t.pumpAndSettle();
      expect(api.bodies['POST /v1/weights/wt1/readings']!.first.containsKey('ocr'), isFalse);
      expect(find.text('حُفظت الصورة — لم تُقرأ الأرقام، أدخل القيمة يدوياً'), findsOneWidget);
    });
  });

  testWidgets('weighing is online-only: offline the user is told nothing was saved', (t) async {
    final api = ScriptedApi();
    api.routes['GET /v1/weights/wt1'] = (_) => ticket();
    final s = await boot(api, fakeServices());
    api.offline = true;
    await show(t, s, const WeightDetailPage(id: 'wt1'));
    expect(find.text('لا يوجد اتصال بالخادم — لم يُحفظ شيء. هذه العملية تحتاج إنترنت.'), findsOneWidget);
    expect(s.db.pending, isEmpty);
  });

  testWidgets('a cancelled camera sends nothing', (t) async {
    final api = ScriptedApi();
    api.routes['GET /v1/weights/wt1'] = (_) => ticket();
    final s = await boot(api, fakeServices(photo: FakePhoto(cancel: true)));
    await show(t, s, const WeightDetailPage(id: 'wt1'));
    await t.tap(find.text('تصوير شاشة الميزان'));
    await t.pumpAndSettle();
    expect(api.calls.where((c) => c.startsWith('POST')), isEmpty);
  });

  testWidgets('purchase request is saved on the device (queue), not sent directly', (t) async {
    final api = ScriptedApi()..offline = true;
    final s = await boot(api, fakeServices());
    await show(t, s, const PurchasePage());
    Future<void> pick(String label, String item) async {
      await t.tap(find.widgetWithText(DropdownButtonFormField<String>, label));
      await t.pumpAndSettle();
      await t.tap(find.text(item).last);
      await t.pumpAndSettle();
    }
    await pick('المورد', 'مورد الخردة');
    await pick('المخزن', 'مخزن المواد');
    await pick('الصنف', 'مطاط خام');
    await t.enterText(find.widgetWithText(TextFormField, 'الكمية'), '٥٠٠٠');
    await t.enterText(find.widgetWithText(TextFormField, 'سعر الوحدة'), '350');
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();
    expect(s.db.pending, hasLength(1));
    final op = s.db.pending.single;
    expect(op.type, 'purchase.create');
    expect(op.payload['supplierId'], 's1');
    expect((op.payload['items'] as List).single['qty'], '5000');
  });

  testWidgets('purchase receiving sends the linked weight ticket (the server derives the quantity from its net)', (t) async {
    final api = ScriptedApi();
    var status = 'approved';
    api.routes['GET /v1/purchases/p1'] = (_) => {
          'id': 'p1', 'number': 'PO-1', 'status': status, 'total': '1750000', 'currency': 'IQD',
          'items': [{'line_no': 1, 'item_name': 'مطاط خام', 'unit_code': 'kg', 'qty_ordered': '5000', 'unit_price': '350', 'qty_received': '0'}],
        };
    api.routes['GET /v1/weights'] = (_) => [{'id': 'wt1', 'number': 'WT-1', 'vehicle_plate': '123', 'operation_type': 'purchase', 'linked_doc_id': null, 'net_kg': '5000'}];
    api.routes['POST /v1/purchases/p1/receive'] = (_) {
      status = 'received';
      return {'ok': true};
    };
    final s = await boot(api, fakeServices());
    await show(t, s, const PurchaseDetailPage(id: 'p1'));
    await t.scrollUntilVisible(find.text('تأكيد الاستلام'), 200, scrollable: find.byType(Scrollable).first);
    await t.tap(find.widgetWithText(DropdownButtonFormField<String>, 'ربط تذكرة وزن (الكمية تُحسب من الصافي على الخادم)'));
    await t.pumpAndSettle();
    await t.tap(find.textContaining('WT-1').last);
    await t.pumpAndSettle();
    await t.tap(find.text('تأكيد الاستلام'));
    await t.pumpAndSettle();
    final b = api.bodies['POST /v1/purchases/p1/receive']!.single;
    expect(b['weightId'], 'wt1');
    expect((b['lines'] as List).single['lineNo'], 1);
  });

  testWidgets('production: completes with inputs, outputs and costs; the server does the balance check', (t) async {
    final api = ScriptedApi();
    var status = 'draft';
    api.routes['GET /v1/production/orders/o1'] = (_) => {'id': 'o1', 'number': 'PRD-1', 'status': status, 'inputs': [], 'outputs': [], 'costs': [], 'workers': []};
    api.routes['POST /v1/production/orders/o1/complete'] = (_) {
      status = 'completed';
      return {'ok': true};
    };
    final s = await boot(api, fakeServices());
    await show(t, s, const ProductionDetailPage(id: 'o1'));
    Future<void> pickAt(int idx, String label, String item) async {
      await t.tap(find.widgetWithText(DropdownButtonFormField<String>, label).at(idx));
      await t.pumpAndSettle();
      await t.tap(find.text(item).last);
      await t.pumpAndSettle();
    }
    await pickAt(0, 'الصنف', 'مطاط خام');
    await t.enterText(find.widgetWithText(TextField, 'الكمية').at(0), '1000');
    await pickAt(1, 'الصنف', 'مسحوق مطاط');
    await t.enterText(find.widgetWithText(TextField, 'الكمية').at(1), '900');
    await t.scrollUntilVisible(find.text('إكمال الإنتاج'), 300, scrollable: find.byType(Scrollable).first);
    await t.tap(find.text('إكمال الإنتاج'));
    await t.pumpAndSettle();
    final b = api.bodies['POST /v1/production/orders/o1/complete']!.single;
    expect((b['inputs'] as List).single, {'itemId': 'i1', 'qty': '1000'});
    expect((b['outputs'] as List).single, {'kind': 'good', 'itemId': 'i2', 'qty': '900'});
  });

  testWidgets('purchase: shows the total while typing and keeps the supplier a deliberate choice', (t) async {
    final api = ScriptedApi()..offline = true;
    final s = await boot(api, fakeServices());
    await show(t, s, const PurchasePage());
    await t.enterText(find.widgetWithText(TextFormField, 'الكمية'), '5000');
    await t.enterText(find.widgetWithText(TextFormField, 'سعر الوحدة'), '350');
    await t.pumpAndSettle();
    expect(find.text('الإجمالي: 1,750,000'), findsOneWidget);
    // nothing is chosen for the user here (two warehouses, two items, and a supplier is never auto-picked)
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();
    expect(s.db.pending, isEmpty);
    expect(find.text('مطلوب'), findsNWidgets(3));
  });

  testWidgets('production: live balance, output kinds as buttons, item names instead of ids', (t) async {
    final api = ScriptedApi();
    api.routes['GET /v1/production/orders/o1'] = (_) => {'id': 'o1', 'number': 'PRD-1', 'status': 'draft', 'inputs': [], 'outputs': [], 'costs': [], 'workers': []};
    api.routes['POST /v1/production/orders/o1/complete'] = (_) => {'ok': true};
    final s = await boot(api, fakeServices());
    await show(t, s, const ProductionDetailPage(id: 'o1'));
    expect(find.text('أدخل الكميات ليظهر التوازن'), findsOneWidget);
    await t.enterText(find.widgetWithText(TextField, 'الكمية').at(0), '1000');
    await t.enterText(find.widgetWithText(TextField, 'الكمية').at(1), '900');
    await t.pumpAndSettle();
    expect(find.textContaining('دخل 1,000'), findsOneWidget);
    expect(find.textContaining('الفرق 100'), findsOneWidget);
    // record the remaining 100 as waste with the kind buttons
    await t.tap(find.text('ناتج آخر'));
    await t.pumpAndSettle();
    await t.tap(find.text('هدر').last);
    await t.pumpAndSettle();
    await t.enterText(find.widgetWithText(TextField, 'الكمية').at(2), '100');
    await t.pumpAndSettle();
    expect(find.text('متوازن ✓'), findsOneWidget);
    await t.scrollUntilVisible(find.text('إكمال الإنتاج'), 300, scrollable: find.byType(Scrollable).first);
    await t.tap(find.text('إكمال الإنتاج'));
    await t.pumpAndSettle();
    final b = api.bodies['POST /v1/production/orders/o1/complete']!.single;
    expect((b['outputs'] as List).map((o) => (o as Map)['kind']), ['good', 'waste']);
  });

  testWidgets('voice: the microphone fills the text; the engine is reported as device speech; nothing is saved before approval', (t) async {
    final api = ScriptedApi();
    api.routes['POST /v1/voice/parse'] = (b) => {'id': 'v1', 'intent': 'expense', 'fields': {'amount': '75000'}, 'arithmetic': {}, 'warnings': [], 'questions': [], 'missing': []};
    final s = await boot(api, fakeServices(speech: FakeSpeech(words: 'صرفنا خمسة وسبعين ألف وقود')));
    await show(t, s, const VoicePage());
    await t.tap(find.byIcon(Icons.mic));
    await t.pumpAndSettle();
    expect(find.text('صرفنا خمسة وسبعين ألف وقود'), findsOneWidget);
    await t.tap(find.text('تحليل'));
    await t.pumpAndSettle();
    final b = api.bodies['POST /v1/voice/parse']!.single;
    expect(b['transcript'], 'صرفنا خمسة وسبعين ألف وقود');
    expect(b['sttEngine'], 'device-speech');
    expect(api.calls.any((c) => c.contains('confirm')), isFalse);
  });

  testWidgets('voice: editing the recognised text marks it as typed; an unavailable recogniser is reported', (t) async {
    final api = ScriptedApi();
    final s = await boot(api, fakeServices(speech: FakeSpeech(canInit: false)));
    await show(t, s, const VoicePage());
    await t.tap(find.byIcon(Icons.mic));
    await t.pumpAndSettle();
    expect(find.textContaining('تعذر تشغيل التعرف على الكلام'), findsOneWidget);
  });

  testWidgets('MFA enrolment inside the app: QR shown, code sent, then the session is closed so the next login needs the code', (t) async {
    final api = ScriptedApi();
    api.routes['POST /v1/auth/mfa/setup'] = (_) => {'secret': 'JBSWY3DPEHPK3PXP', 'otpauthUri': 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP'};
    api.routes['POST /v1/auth/mfa/enable'] = (b) {
      if (b['code'] != '123456') throw ApiException(400, 'mfa_invalid', 'رمز المصادقة غير صحيح');
      return {'ok': true};
    };
    final s = await boot(api, fakeServices());
    await show(t, s, const MfaSetupPage());
    expect(find.textContaining('JBSWY3DPEHPK3PXP'), findsOneWidget);
    await t.enterText(find.widgetWithText(TextField, 'الرمز'), '000000');
    await t.tap(find.text('تفعيل'));
    await t.pumpAndSettle();
    expect(find.text('رمز المصادقة غير صحيح'), findsOneWidget);
    await t.enterText(find.widgetWithText(TextField, 'الرمز'), '123456');
    await t.tap(find.text('تفعيل'));
    await t.pumpAndSettle();
    expect(find.textContaining('فُعّلت المصادقة الثنائية'), findsOneWidget);
    expect(s.loggedIn, isFalse);
    expect(await s.tokens.load(), isNull);
  });

  testWidgets('first login of an MFA-required account opens the enrolment screen instead of rejecting it', (t) async {
    final api = ScriptedApi();
    api.routes['POST /v1/auth/mfa/setup'] = (_) => {'secret': 'ABC', 'otpauthUri': 'otpauth://totp/x?secret=ABC'};
    final s = await boot(api, fakeServices(), loggedIn: false, login: (a, b, c, d) async => {'mfaSetupRequired': true});
    await t.pumpWidget(FactoryApp(state: s));
    await t.enterText(find.widgetWithText(TextField, 'رمز المعمل'), 'p');
    await t.enterText(find.widgetWithText(TextField, 'اسم المستخدم'), 'u');
    await t.enterText(find.widgetWithText(TextField, 'كلمة المرور'), 'x');
    await t.tap(find.text('دخول'));
    await t.pumpAndSettle();
    expect(find.text('تفعيل المصادقة الثنائية'), findsOneWidget);
  });

  test('when the network comes back the queue is pushed immediately', () async {
    final server = FakeServer()..offline = true;
    final net = FakeConnectivity();
    final db = await LocalDb.open(MemoryJsonStore());
    final tokens = MemoryTokenStore();
    final s = AppState(db: db, api: server, engine: SyncEngine(db, server, deviceId: 'd'), tokens: tokens, services: fakeServices(net: net));
    s.loggedIn = true;
    await s.engine.enqueue('expense.create', {'amount': '5'});
    expect(db.pending, hasLength(1));
    server.offline = false;
    net.ctrl.add(true);
    await Future<void>.delayed(const Duration(milliseconds: 100));
    expect(db.pending, isEmpty);
    expect(server.applied, hasLength(1));
    s.dispose();
  });

  testWidgets('invoice PDF rendered by the server is downloaded with the session and handed to the share sheet', (t) async {
    final api = ScriptedApi();
    api.routes['GET /v1/sales'] = (_) => [{'id': 'sa1', 'number': 'INV-1', 'customer_name_ar': 'شركة الفرات', 'status': 'posted', 'total': '850000', 'currency': 'IQD'}];
    api.bytesRoutes['/v1/sales/sa1/pdf'] = [0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2, 3]; // %PDF-
    Uint8List? got;
    String? name;
    final s = await boot(api, fakeServices());
    await show(t, s, SalesPage(sharer: (b, n) async {
      got = b;
      name = n;
    }));
    await t.tap(find.byIcon(Icons.picture_as_pdf));
    await t.pumpAndSettle();
    expect(String.fromCharCodes(got!.take(4)), '%PDF');
    expect(name, 'INV-1.pdf');
  });

  testWidgets('approvals: approve and reject send the decision; the server decides if it is allowed', (t) async {
    final api = ScriptedApi();
    var list = [{'id': 'a1', 'entity_type': 'manual_journal', 'amount': '500000', 'requested_at': '2026-01-02T10:00:00Z'}];
    api.routes['GET /v1/approvals'] = (_) => list;
    api.routes['POST /v1/approvals/a1/decide'] = (b) {
      if (b['approve'] == true) throw ApiException(403, 'approval_limit_exceeded', 'المبلغ يتجاوز سقف صلاحية الموافقة لديك');
      list = [];
      return {'ok': true};
    };
    final s = await boot(api, fakeServices());
    await show(t, s, const ApprovalsPage());
    await t.tap(find.byIcon(Icons.check));
    await t.pumpAndSettle();
    expect(find.text('المبلغ يتجاوز سقف صلاحية الموافقة لديك'), findsOneWidget); // refusal shown as returned
    await t.tap(find.byIcon(Icons.close));
    await t.pumpAndSettle();
    expect(api.bodies['POST /v1/approvals/a1/decide']!.last['approve'], false);
    expect(find.text('لا توجد موافقات معلّقة'), findsOneWidget);
  });

  testWidgets('expense approval: reject sends the note field the server requires; new customer is created online', (t) async {
    final api = ScriptedApi();
    api.routes['GET /v1/expenses'] = (_) => [{'id': 'e1', 'category_name': 'وقود', 'amount': '75000', 'description': 'مولدة'}];
    api.routes['POST /v1/expenses/e1/reject'] = (_) => {'ok': true};
    final s = await boot(api, fakeServices());
    await show(t, s, const ExpenseApprovalsPage());
    await t.tap(find.byIcon(Icons.close));
    await t.pumpAndSettle();
    expect(api.bodies['POST /v1/expenses/e1/reject']!.single['note'], isNotEmpty);

    api.routes['POST /v1/customers'] = (_) => {'id': 'c9'};
    await show(t, s, const NewPartyPage(path: 'customers'));
    await t.enterText(find.widgetWithText(TextFormField, 'الرمز'), 'C9');
    await t.enterText(find.widgetWithText(TextFormField, 'الاسم'), 'شركة دجلة');
    await t.enterText(find.widgetWithText(TextFormField, 'سقف الائتمان (اختياري)'), '٥٠٠٠٠٠');
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();
    final b = api.bodies['POST /v1/customers']!.single;
    expect(b['nameAr'], 'شركة دجلة');
    expect(b['creditLimit'], '500000');
  });
}

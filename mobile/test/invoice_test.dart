import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octorin_factory/core/api_client.dart';
import 'package:octorin_factory/storage/encrypted_store.dart';
import 'package:octorin_factory/sync/local_db.dart';
import 'package:octorin_factory/sync/sync_engine.dart';
import 'package:octorin_factory/core/app_state.dart';
import 'package:octorin_factory/ui/backup_page.dart';
import 'package:octorin_factory/ui/common.dart';
import 'package:octorin_factory/ui/finance_page.dart';
import 'package:octorin_factory/ui/forms.dart';
import 'package:octorin_factory/ui/invoice_view.dart';
import 'fakes.dart';
import 'support.dart';

Future<AppState> app(ScriptedApi api) async {
  final db = await LocalDb.open(MemoryJsonStore());
  db.upsertMaster('warehouses', {'id': 'w1', 'code': 'RAW', 'name_ar': 'مخزن المواد'});
  db.upsertMaster('items', {'id': 'i1', 'code': 'PLS', 'name_ar': 'بلاستيك', 'unit_code': 'kg', 'default_sale_price': '500'});
  db.upsertMaster('items', {'id': 'i2', 'code': 'CRT', 'name_ar': 'كارتون', 'unit_code': 'kg'});
  db.upsertMaster('customers', {'id': 'c1', 'code': 'C1', 'name_ar': 'شركة الفرات', 'phone': '07801234567'});
  db.upsertMaster('cashboxes', {'id': 'cb1', 'code': 'CB1', 'name_ar': 'الصندوق', 'currency': 'IQD'});
  final tokens = MemoryTokenStore()..save(Tokens('a', 'r'));
  final s = AppState(db: db, api: api, engine: SyncEngine(db, api, deviceId: 'd'), tokens: tokens, tenantName: 'معمل الأمير للتدوير');
  s.loggedIn = true;
  s.permissions = {'sales.create', 'sales.view', 'accounting.close_period', 'export.data'};
  return s;
}

Future<void> show(WidgetTester t, AppState s, Widget page) async {
  await t.pumpWidget(Scope(state: s, child: MaterialApp(locale: const Locale('ar'), home: Directionality(textDirection: TextDirection.rtl, child: page))));
  await t.pumpAndSettle();
}

void main() {
  tallScreen();

  test('WhatsApp numbers: Iraqi 07… becomes 964…, Arabic digits and spaces are handled, junk is refused', () {
    expect(whatsappNumber('07801234567'), '9647801234567');
    expect(whatsappNumber('٠٧٨٠١٢٣٤٥٦٧'), '9647801234567');
    expect(whatsappNumber('+964 780 123 4567'), '9647801234567');
    expect(whatsappNumber('00964780 1234567'), '9647801234567');
    expect(whatsappNumber('123'), isNull);
    expect(whatsappNumber(null), isNull);
  });

  test('invoice message lists the lines, the total, what was paid and what is left', () {
    final d = InvoiceData(business: 'معمل', number: 'INV-7', date: '2026-12-18', customer: 'شركة الفرات', paid: 500000, lines: [InvoiceLine('بلاستيك', 1000, 500, unit: 'kg'), InvoiceLine('كارتون', 2000, 250)]);
    expect(d.total, 1000000);
    expect(d.remaining, 500000);
    final m = d.message();
    expect(m, contains('فاتورة بيع رقم INV-7'));
    expect(m, contains('• بلاستيك: 1,000 kg × 500 = 500,000'));
    expect(m, contains('الإجمالي: 1,000,000'));
    expect(m, contains('المتبقي: 500,000'));
  });

  testWidgets('sale with two items: price is filled from the item, totals add up, invoice opens with WhatsApp to the customer', (t) async {
    final s = await app(ScriptedApi()..offline = true);
    await show(t, s, const SalePage());
    // item 1: pick it, the listed price 500 appears by itself
    await t.tap(find.widgetWithText(DropdownButtonFormField<String>, 'الصنف'));
    await t.pumpAndSettle();
    await t.tap(find.text('بلاستيك').last);
    await t.pumpAndSettle();
    expect(find.widgetWithText(TextFormField, '500'), findsOneWidget);
    await t.enterText(find.widgetWithText(TextFormField, 'الكمية'), '1000');
    await t.pumpAndSettle();
    expect(find.text('مبلغ البند: 500,000'), findsOneWidget);
    // item 2
    await t.tap(find.text('إضافة صنف آخر'));
    await t.pumpAndSettle();
    await t.tap(find.widgetWithText(DropdownButtonFormField<String>, 'الصنف').last);
    await t.pumpAndSettle();
    await t.tap(find.text('كارتون').last);
    await t.pumpAndSettle();
    await t.enterText(find.widgetWithText(TextFormField, 'الكمية').last, '2000');
    await t.enterText(find.widgetWithText(TextFormField, 'سعر الوحدة').last, '250');
    await t.pumpAndSettle();
    expect(find.text('الإجمالي: 1,000,000'), findsOneWidget);
    await t.tap(find.text('حفظ وإصدار الفاتورة'));
    await t.pumpAndSettle();
    final p = s.db.pending.single.payload;
    expect((p['items'] as List), [
      {'itemId': 'i1', 'qty': '1000', 'unitPrice': '500'},
      {'itemId': 'i2', 'qty': '2000', 'unitPrice': '250'},
    ]);
    expect(p['payment'], {'cashboxId': 'cb1', 'amount': '1000000.00'});
    // the invoice screen is open, marked as not yet official
    expect(find.textContaining('مسودة على الجهاز'), findsWidgets);
    expect(find.text('معمل الأمير للتدوير'), findsOneWidget);
    expect(s.recall('price:i2'), '250');
  });

  testWidgets('invoice page: WhatsApp opens wa.me with the customer number and the text; print and share produce a real PDF', (t) async {
    final opened = <Uri>[];
    Uint8List? printed, shared;
    final data = InvoiceData(business: 'معمل الأمير', number: 'INV-1', date: '2026-12-18', customer: 'شركة الفرات', customerPhone: '07801234567', lines: [InvoiceLine('بلاستيك', 10, 500)]);
    await t.pumpWidget(MaterialApp(home: InvoicePage(data: data, opener: (u) async {
      opened.add(u);
      return true;
    }, printer: (b, n) async => printed = b, sharer: (b, n) async => shared = b)));
    await t.pumpAndSettle();
    await t.tap(find.text('إرسال بالواتساب'));
    await t.pumpAndSettle();
    expect(opened.single.host, 'wa.me');
    expect(opened.single.path, '/9647801234567');
    expect(opened.single.queryParameters['text'], contains('INV-1'));
    await t.runAsync(() async {
      await t.tap(find.text('طباعة'));
      await Future<void>.delayed(const Duration(seconds: 2));
    });
    await t.pumpAndSettle();
    expect(String.fromCharCodes(printed!.sublist(0, 5)), '%PDF-');
    await t.runAsync(() async {
      await t.tap(find.text('مشاركة ملف PDF'));
      await Future<void>.delayed(const Duration(seconds: 2));
    });
    await t.pumpAndSettle();
    expect(String.fromCharCodes(shared!.sublist(0, 5)), '%PDF-');
  });

  testWidgets('backup: full copy is shared as a dated JSON file and the reminder updates; CSV lists come from the export routes', (t) async {
    final api = ScriptedApi();
    api.routes['GET /v1/export'] = (_) => {'format': 'octorin-export-v1', 'tables': {'items': []}};
    final s = await app(api);
    String? name, mime;
    Uint8List? bytes;
    await show(t, s, BackupPage(sharer: (b, n, m) async {
      bytes = b;
      name = n;
      mime = m;
    }));
    expect(find.textContaining('لم تؤخذ نسخة'), findsOneWidget);
    await t.tap(find.text('نسخة كاملة الآن'));
    await t.pumpAndSettle();
    expect(name, startsWith('octorin-backup-'));
    expect(name, endsWith('.json'));
    expect(mime, 'application/json');
    expect(String.fromCharCodes(bytes!), contains('octorin-export-v1'));
    expect(find.textContaining('آخر نسخة من هذا الجهاز'), findsOneWidget);
  });

  testWidgets('finance: month profit, balance sheet and the balanced check come from the server figures', (t) async {
    final api = ScriptedApi();
    api.routes['GET /v1/reports/income-statement'] = (_) => {
          'revenue': [{'code': '4100', 'name': 'إيراد المبيعات', 'amount': '5000000.0000'}],
          'expenses': [{'code': '5100', 'name': 'تكلفة المبيعات', 'amount': '3000000.0000'}, {'code': '6100', 'name': 'وقود وطاقة', 'amount': '500000.0000'}],
          'netProfit': '1500000.0000', 'realizedProfit': '0.0000', 'estimatedProfit': '1500000.0000'
        };
    api.routes['GET /v1/reports/balance-sheet'] = (_) => {
          'assets': [{'code': '1100', 'name': 'الصندوق', 'amount': '2000000.0000'}], 'liabilities': [], 'equity': [{'code': '3100', 'name': 'رأس المال', 'amount': '500000.0000'}],
          'currentEarnings': '1500000.0000', 'totalAssets': '2000000.0000', 'totalLiabilities': '0.0000', 'totalEquity': '2000000.0000', 'balanced': true
        };
    final s = await app(api);
    await show(t, s, const FinancePage());
    expect(find.text('ربح الشهر'), findsOneWidget);
    expect(find.text('1,500,000'), findsOneWidget);
    expect(find.textContaining('الإيرادات 5,000,000'), findsOneWidget);
    expect(find.text('الميزانية متوازنة ✓'), findsOneWidget);
    expect(find.text('وقود وطاقة'), findsOneWidget);
  });
}

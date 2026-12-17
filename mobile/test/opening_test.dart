import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octorin_factory/ui/opening_page.dart';
import 'fakes.dart';
import 'features_test.dart' show boot, show;

Map<String, dynamic> batch(String status, List<Map<String, dynamic>> lines) => {
      'batch': {'id': 'b1', 'number': 'OPN-000001', 'as_of': '2026-01-01', 'status': status, 'note': 'من الدفتر الأحمر'},
      'lines': lines,
      'totals': {'stock': '3000000', 'receivables': '2500000', 'payables': '0', 'cash': '0', 'net': '5500000'},
    };

void main() {
  testWidgets('opening balances: list, new draft, add a stock line, review totals, post with a final warning', (t) async {
    t.view.physicalSize = const Size(900, 2800);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    final api = ScriptedApi();
    var posted = false;
    final lines = <Map<String, dynamic>>[
      {'id': 'l1', 'kind': 'customer', 'customer_name': 'زبون الكرتون', 'amount': '2500000'},
    ];
    api.routes['GET /v1/opening/batches'] = (_) => [];
    api.routes['POST /v1/opening/batches'] = (_) => {'id': 'b1', 'status': 'draft'};
    api.routes['GET /v1/opening/batches/b1'] = (_) => batch(posted ? 'posted' : 'draft', lines);
    api.routes['GET /v1/warehouses'] = (_) => [{'id': 'w1', 'name_ar': 'المخزن الرئيسي'}];
    api.routes['GET /v1/items'] = (_) => [{'id': 'i1', 'name_ar': 'كرتون', 'is_stockable': true}, {'id': 'i2', 'name_ar': 'خدمة نقل', 'is_stockable': false}];
    api.routes['POST /v1/opening/batches/b1/lines'] = (b) {
      lines.add({'id': 'l2', 'kind': 'stock', 'item_name': 'كرتون', 'warehouse_name': 'المخزن الرئيسي', 'qty': b['qty'], 'unit_cost': b['unitCost']});
      return {'id': 'l2'};
    };
    api.routes['DELETE /v1/opening/batches/b1/lines/l1'] = (_) {
      lines.removeWhere((l) => l['id'] == 'l1');
      return {'deleted': true};
    };
    api.routes['POST /v1/opening/batches/b1/post'] = (_) {
      posted = true;
      return batch('posted', lines);
    };
    final s = await boot(api, fakeServices());
    await show(t, s, const OpeningPage());
    expect(find.textContaining('لم تُدخل أرصدة افتتاحية بعد'), findsOneWidget);

    await t.tap(find.text('دفعة جديدة'));
    await t.pumpAndSettle();
    await t.tap(find.text('إنشاء'));
    await t.pumpAndSettle();
    expect(api.calls, contains('POST /v1/opening/batches'));
    expect(api.bodies['POST /v1/opening/batches']!.first['asOf'], matches(RegExp(r'^\d{4}-\d{2}-\d{2}$')));
    expect(find.textContaining('OPN-000001'), findsOneWidget);
    expect(find.text('زبون: زبون الكرتون'), findsOneWidget);
    expect(find.text('5,500,000'), findsWidgets);               // net comes from the server totals

    // add a stock line (only stockable items are offered; Arabic digits are accepted)
    await t.tap(find.text('إضافة').first);
    await t.pumpAndSettle();
    await t.tap(find.byType(DropdownButtonFormField<String>).at(1));
    await t.pumpAndSettle();
    expect(find.text('خدمة نقل'), findsNothing);
    await t.tap(find.text('كرتون').last);
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextFormField).at(0), '١٠٠٠٠');
    await t.enterText(find.byType(TextFormField).at(1), '300');
    await t.tap(find.text('إضافة').last);
    await t.pumpAndSettle();
    final body = api.bodies['POST /v1/opening/batches/b1/lines']!.single;
    expect(body, {'kind': 'stock', 'warehouseId': 'w1', 'itemId': 'i1', 'qty': '10000', 'unitCost': '300'});
    expect(find.textContaining('10,000 × 300 = 3,000,000'), findsOneWidget);

    // remove a draft line
    await t.tap(find.byTooltip('حذف من المسودة').last);
    await t.pumpAndSettle();
    expect(find.text('زبون: زبون الكرتون'), findsNothing);

    // posting needs an explicit confirmation that spells out that it is final
    await t.tap(find.text('مراجعة واعتماد وترحيل'));
    await t.pumpAndSettle();
    expect(find.textContaining('لا يمكن تعديل هذه الأرصدة أو حذفها'), findsOneWidget);
    await t.tap(find.text('رجوع للمراجعة'));
    await t.pumpAndSettle();
    expect(posted, isFalse);
    await t.tap(find.text('مراجعة واعتماد وترحيل'));
    await t.pumpAndSettle();
    await t.tap(find.text('اعتماد وترحيل'));
    await t.pumpAndSettle();
    expect(posted, isTrue);
    expect(find.textContaining('مرحّلة'), findsWidgets);
    expect(find.text('مراجعة واعتماد وترحيل'), findsNothing);       // no editing controls after posting
    expect(find.byTooltip('حذف من المسودة'), findsNothing);
  });
}

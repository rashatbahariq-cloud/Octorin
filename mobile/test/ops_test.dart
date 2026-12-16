import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octorin_factory/ui/ops_pages.dart';
import 'fakes.dart';
import 'features_test.dart' show boot, show;

void main() {
  testWidgets('cheques: a received cheque is sent with its party, due date and a client id; clearing asks for the cashbox', (t) async {
    final api = ScriptedApi();
    var list = <Map<String, dynamic>>[];
    api.routes['GET /v1/cheques'] = (_) => list;
    api.routes['POST /v1/cheques'] = (b) {
      list = [{'id': 'ch1', 'direction': 'in', 'party_name': 'زبون', 'amount': b['amount'], 'cheque_no': b['chequeNo'], 'due_date': b['dueDate'], 'status': 'pending'}];
      return {'id': 'ch1'};
    };
    api.routes['POST /v1/cheques/ch1/clear'] = (_) => {'status': 'cleared'};
    final s = await boot(api, fakeServices());
    s.db.upsertMaster('customers', {'id': 'c1', 'code': 'C1', 'name_ar': 'زبون'});
    await show(t, s, const ChequesPage());
    expect(find.text('لا توجد شيكات'), findsOneWidget);
    await t.tap(find.text('شيك مستلم'));
    await t.pumpAndSettle();
    await t.tap(find.text('زبون').last);
    await t.pumpAndSettle();
    await t.enterText(find.widgetWithText(TextField, 'رقم الشيك'), '778');
    await t.enterText(find.widgetWithText(TextField, 'المبلغ'), '300000');
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();
    expect(api.calls.contains('POST /v1/cheques'), isFalse);       // due date still missing: nothing sent
    await t.enterText(find.widgetWithText(TextField, 'تاريخ الاستحقاق (YYYY-MM-DD)'), '2027-01-10');
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();
    final b = api.bodies['POST /v1/cheques']!.single;
    expect(b['direction'], 'in'); expect(b['partyId'], 'c1'); expect(b['amount'], '300000'); expect(b['dueDate'], '2027-01-10'); expect((b['clientUuid'] as String).length, 36);
    expect(find.textContaining('شيك 778'), findsOneWidget);
    await t.tap(find.byType(PopupMenuButton<String>));
    await t.pumpAndSettle();
    await t.tap(find.text('صرف'));
    await t.pumpAndSettle();
    await t.tap(find.text('الصندوق الرئيسي'));
    await t.pumpAndSettle();
    expect(api.bodies['POST /v1/cheques/ch1/clear']!.single, {'cashboxId': 'cb1'});
  });

  testWidgets('workers: balances come from the server; a payment with advance recovery sends both amounts', (t) async {
    final api = ScriptedApi();
    api.routes['GET /v1/workers'] = (_) => [{'id': 'w9', 'name_ar': 'علي', 'wagesDue': '250000', 'advancesOutstanding': '50000'}];
    api.routes['POST /v1/workers/w9/entries'] = (_) => {'id': 'e1'};
    final s = await boot(api, fakeServices());
    await show(t, s, const WorkersPage());
    expect(find.textContaining('250,000'), findsOneWidget);
    await t.tap(find.text('علي'));
    await t.pumpAndSettle();
    await t.tap(find.text('صرف أجور'));
    await t.pumpAndSettle();
    await t.tap(find.text('الصندوق الرئيسي'));
    await t.pumpAndSettle();
    await t.enterText(find.widgetWithText(TextField, 'المبلغ النقدي'), '150000');
    await t.enterText(find.widgetWithText(TextField, 'استرداد من السلف (اختياري)'), '50000');
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();
    final b = api.bodies['POST /v1/workers/w9/entries']!.single;
    expect(b['kind'], 'payment'); expect(b['amount'], '150000'); expect(b['recoverAdvance'], '50000'); expect(b['cashboxId'], 'cb1');
  });

  testWidgets('reports: aging buckets are displayed from the server numbers', (t) async {
    final api = ScriptedApi();
    api.routes['GET /v1/reports/ar-aging'] = (_) => {'grandTotal': '120000', 'rows': [{'partyName': 'شركة النور', 'total': '120000', 'current': '0', 'd1_30': '20000', 'd31_60': '0', 'd61_90': '0', 'd90_plus': '100000'}]};
    api.routes['GET /v1/reports/ap-aging'] = (_) => {'grandTotal': '0', 'rows': []};
    api.routes['GET /v1/reports/item-profit'] = (_) => [{'name': 'مطاط', 'qty': '100', 'revenue': '150000', 'cogs': '100000', 'grossProfit': '50000', 'marginPct': '33.33'}];
    final s = await boot(api, fakeServices());
    await show(t, s, const ReportsPage());
    expect(find.text('شركة النور'), findsOneWidget);
    expect(find.text('120,000'), findsWidgets);
    await t.tap(find.text('ربحية الأصناف'));
    await t.pumpAndSettle();
    expect(find.textContaining('33.33'), findsOneWidget);
  });

  testWidgets('currency exchange: both cashboxes and amounts are sent; the FX difference booked by the server is shown', (t) async {
    final api = ScriptedApi();
    api.routes['POST /v1/cash/exchange'] = (_) => {'fx_difference': '18000'};
    final s = await boot(api, fakeServices());
    s.db.upsertMaster('cashboxes', {'id': 'cb2', 'code': 'USD', 'name_ar': 'صندوق دولار', 'currency': 'USD'});
    await show(t, s, const MoneyToolsPage());
    await t.tap(find.text('مصارفة بين صندوقين بعملتين'));
    await t.pumpAndSettle();
    await t.tap(find.text('صندوق دولار'));
    await t.pumpAndSettle();
    await t.tap(find.text('الصندوق الرئيسي'));
    await t.pumpAndSettle();
    await t.enterText(find.widgetWithText(TextField, 'المبلغ الخارج'), '100');
    await t.enterText(find.widgetWithText(TextField, 'المبلغ الداخل'), '148000');
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();
    final b = api.bodies['POST /v1/cash/exchange']!.single;
    expect(b['fromCashboxId'], 'cb2'); expect(b['toCashboxId'], 'cb1'); expect(b['fromAmount'], '100'); expect(b['toAmount'], '148000');
    expect(find.textContaining('18,000'), findsOneWidget);
  });
}

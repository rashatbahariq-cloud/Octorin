import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octorin_factory/ui/weekly_reports_page.dart';
import 'fakes.dart';
import 'features_test.dart' show boot, show;

void main() {
  testWidgets('weekly reports: list, open the stored snapshot, share the PDF; on-demand generation calls the server', (t) async {
    t.view.physicalSize = const Size(800, 4000);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    final api = ScriptedApi();
    api.routes['GET /v1/weekly-reports'] = (_) => [{'id': 'r1', 'week_start': '2026-12-14', 'week_end': '2026-12-20', 'generated_by': 'system', 'sales_total': '1500000', 'net': '200000'}];
    api.routes['POST /v1/weekly-reports'] = (_) => {'id': 'r1', 'duplicate': true};
    api.routes['GET /v1/weekly-reports/r1'] = (_) => {
          'id': 'r1',
          'data': {
            'weekStart': '2026-12-14', 'weekEnd': '2026-12-20', 'baseCurrency': 'IQD',
            'sales': {'count': 3, 'total': '1500000', 'changePct': '12.5'}, 'purchases': {'count': 2, 'total': '900000', 'changePct': null}, 'expenses': {'count': 1, 'total': '50000', 'changePct': '-3.0'},
            'result': {'net': '200000', 'note': 'تقديرية'}, 'weights': [{'operation': 'purchase', 'tickets': 4, 'netKg': '20000'}],
            'cashboxes': [{'name': 'الصندوق', 'balance': '5000000'}],
            'receivables': {'total': '700000', 'overdue': '100000', 'top': [{'name': 'زبون آجل', 'total': '700000'}]}, 'payables': {'total': '0', 'overdue': '0', 'top': []},
            'chequesIn': {'count': 1, 'total': '300000'}, 'chequesOut': {'count': 0, 'total': '0'},
            'lowStock': [{'item': 'ورقيات', 'qty': '500', 'minStock': '1000'}], 'negativeStock': [],
            'payroll': {'wagesDue': '50000', 'advancesOutstanding': '0'}, 'pendingApprovals': 2,
          },
        };
    api.bytesRoutes['/v1/weekly-reports/r1/pdf'] = [37, 80, 68, 70];
    api.routes['GET /v1/settings'] = (_) => {'settings': {'extra': {'owner_whatsapp': '9647800441677'}}};
    Uri? opened;
    String? shared;
    final s = await boot(api, fakeServices());
    await show(t, s, WeeklyReportsPage(sharer: (Uint8List b, String n) async => shared = n, opener: (u) async { opened = u; return true; }));
    expect(find.textContaining('تلقائي'), findsOneWidget);
    await t.tap(find.text('إنشاء تقرير الأسبوع الماضي'));
    await t.pumpAndSettle();
    expect(api.calls, contains('POST /v1/weekly-reports'));
    await t.tap(find.textContaining('2026-12-14'));
    await t.pumpAndSettle();
    expect(find.textContaining('+12.5%'), findsOneWidget);
    expect(find.text('زبون آجل', skipOffstage: false), findsNothing);   // shown as "• زبون آجل"
    expect(find.text('• زبون آجل'), findsOneWidget);
    expect(find.textContaining('ورقيات'), findsOneWidget);
    await t.tap(find.byTooltip('إرسال الملخص عبر واتساب'));
    await t.pumpAndSettle();
    expect(opened!.host, 'wa.me');
    expect(opened!.path, '/9647800441677');
    expect(opened!.queryParameters['text'], contains('المبيعات: 1,500,000'));
    await t.tap(find.byTooltip('طباعة / مشاركة PDF'));
    await t.pumpAndSettle();
    expect(shared, 'weekly-report.pdf');
  });
}

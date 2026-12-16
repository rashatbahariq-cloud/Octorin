import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octorin_factory/ui/payroll_page.dart';
import 'fakes.dart';
import 'features_test.dart' show boot, show;

void main() {
  testWidgets('payroll: shows the server sheet per month, moves between months, shares the PDF', (t) async {
    t.view.physicalSize = const Size(800, 2400);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    final api = ScriptedApi();
    api.routes['GET /v1/payroll'] = (_) => {
          'month': '2026-12',
          'rows': [
            {'workerId': 'w1', 'name': 'عامل 1', 'days': '10', 'gross': '250000', 'recovered': '50000', 'advancesGiven': '50000', 'paid': '150000', 'netDue': '50000', 'advancesOutstanding': '0'},
          ],
          'totals': {'gross': '250000', 'paid': '150000', 'netDue': '50000', 'advancesOutstanding': '0'},
        };
    api.bytesRoutes['/v1/payroll/pdf?month=2026-12'] = [37, 80, 68, 70];
    api.bytesRoutes['/v1/payroll/pdf?month=2026-11'] = [37, 80, 68, 70];
    String? shared;
    final s = await boot(api, fakeServices());
    await show(t, s, PayrollPage(initialMonth: '2026-12', sharer: (Uint8List b, String n) async => shared = n));
    expect(find.text('عامل 1'), findsOneWidget);
    expect(find.text('250,000'), findsWidgets);
    await t.tap(find.byTooltip('الشهر السابق'));
    await t.pumpAndSettle();
    expect(find.text('2026-11'), findsOneWidget);
    expect(api.calls.where((c) => c == 'GET /v1/payroll').length, 2);
    await t.tap(find.byTooltip('طباعة / مشاركة PDF'));
    await t.pumpAndSettle();
    expect(shared, 'payroll-2026-11.pdf');
  });
}

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octorin_factory/ui/ops_pages.dart';
import 'fakes.dart';
import 'features_test.dart' show boot, show;
import 'support.dart';

void main() {
  tallScreen();

  testWidgets('equipment: add by name only (code generated); breakdown button is visible without opening the card', (t) async {
    final api = ScriptedApi();
    var list = [<String, dynamic>{'id': 'e1', 'code': 'EQ-004', 'name_ar': 'مكبس ١', 'downtime_hours': '0', 'maintenance_cost': '0', 'events': 0}];
    api.routes['GET /v1/equipment'] = (_) => list;
    api.routes['POST /v1/equipment'] = (b) {
      list = [...list, {'id': 'e2', 'code': b['code'], 'name_ar': b['nameAr'], 'downtime_hours': '0', 'maintenance_cost': '0', 'events': 0}];
      return {'id': 'e2'};
    };
    api.routes['POST /v1/equipment/e1/maintenance'] = (_) => {'id': 'm1'};
    final s = await boot(api, fakeServices());
    await show(t, s, const EquipmentPage());
    expect(find.text('لا أعطال ولا صيانة مسجلة'), findsOneWidget);

    await t.tap(find.text('معدة جديدة'));
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextField).last, 'قصاصة');
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();
    expect(api.bodies['POST /v1/equipment']!.single, {'code': 'EQ-005', 'nameAr': 'قصاصة'});
    expect(find.text('قصاصة'), findsOneWidget);

    await t.tap(find.text('تسجيل عطل').first);
    await t.pumpAndSettle();
    await t.enterText(find.widgetWithText(TextField, 'مدة التوقف بالساعات'), '3');
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();
    final b = api.bodies['POST /v1/equipment/e1/maintenance']!.single;
    expect(b['kind'], 'breakdown');
    expect(b.containsKey('cost'), isFalse);
  });
}

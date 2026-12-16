import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octorin_factory/ui/users_page.dart';
import 'fakes.dart';
import 'features_test.dart' show boot, show;

void main() {
  testWidgets('users: create sends role + temp password; suspend / reset use the server routes', (t) async {
    t.view.physicalSize = const Size(800, 2000);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    final api = ScriptedApi();
    var users = <Map<String, dynamic>>[
      {'id': 'u1', 'username': 'owner', 'full_name': 'المالك', 'status': 'active', 'mfa_enabled': true, 'roles': [{'id': 'r0', 'name': 'المالك'}]},
    ];
    api.routes['GET /v1/users'] = (_) => users;
    api.routes['GET /v1/roles'] = (_) => [{'id': 'r1', 'name_ar': 'المحاسب'}, {'id': 'r2', 'name_ar': 'معاون'}];
    api.routes['POST /v1/users'] = (b) {
      users = [...users, {'id': 'u2', 'username': b['username'], 'full_name': b['fullName'], 'status': 'active', 'mfa_enabled': false, 'roles': [{'id': 'r1', 'name': 'المحاسب'}]}];
      return {'id': 'u2'};
    };
    api.routes['PATCH /v1/users/u2'] = (b) {
      users = [for (final u in users) u['id'] == 'u2' ? {...u, 'status': b['status'] ?? u['status']} : u];
      return {'ok': true};
    };
    api.routes['POST /v1/users/u2/reset-password'] = (_) => {'ok': true};
    final s = await boot(api, fakeServices());
    await show(t, s, const UsersPage());
    expect(find.text('المالك'), findsOneWidget);

    await t.tap(find.text('مستخدم جديد'));
    await t.pumpAndSettle();
    await t.enterText(find.widgetWithText(TextField, 'اسم المستخدم (حروف إنجليزية/أرقام)'), 'ali');
    await t.enterText(find.widgetWithText(TextField, 'الاسم الكامل'), 'علي أحمد');
    await t.enterText(find.widgetWithText(TextField, 'كلمة مرور مؤقتة (12 حرفاً فأكثر)'), 'Temp-Pass-12345!');
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();
    await t.tap(find.text('المحاسب'));
    await t.pumpAndSettle();
    final b = api.bodies['POST /v1/users']!.single;
    expect(b['username'], 'ali'); expect(b['roleIds'], ['r1']); expect(b.containsKey('phone'), isFalse);
    expect(find.textContaining('ali •'), findsOneWidget);

    await t.tap(find.text('علي أحمد'));
    await t.pumpAndSettle();
    await t.tap(find.text('إيقاف الحساب'));
    await t.pumpAndSettle();
    expect(api.bodies['PATCH /v1/users/u2']!.single['status'], 'suspended');
    expect(find.textContaining('موقوف'), findsOneWidget);

    await t.tap(find.text('علي أحمد'));
    await t.pumpAndSettle();
    await t.tap(find.text('إعادة تعيين كلمة المرور'));
    await t.pumpAndSettle();
    await t.enterText(find.widgetWithText(TextField, 'كلمة المرور (12 حرفاً فأكثر)'), 'New-Temp-Pass-9876!');
    await t.tap(find.text('حفظ'));
    await t.pumpAndSettle();
    expect(api.bodies['POST /v1/users/u2/reset-password']!.single['password'], 'New-Temp-Pass-9876!');
  });
}

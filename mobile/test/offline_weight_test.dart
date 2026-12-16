import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octorin_factory/ui/offline_weight_page.dart';
import 'fakes.dart';
import 'features_test.dart' show boot, show;

void main() {
  test('scale text parsing mirrors the server (largest number, tonnes, Arabic digits)', () {
    expect(parseScaleText('ST,GS  12450 kg'), 12450);
    expect(parseScaleText('4 3 0 0 kg'), 4300);
    expect(parseScaleText('١٢٫٥ طن'), 12500);
    expect(parseScaleText('no digits'), isNull);
  });

  testWidgets('offline weighing: both photos + reviewed values are queued as ONE weight.record, nothing is sent directly', (t) async {
    t.view.physicalSize = const Size(800, 4000);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    final api = ScriptedApi()..offline = true;
    final photo = FakePhoto();
    final s = await boot(api, fakeServices(photo: photo, ocr: FakeOcr(['ST,GS  12450 kg', null])));
    await show(t, s, const OfflineWeightPage());

    await t.enterText(find.widgetWithText(TextFormField, 'رقم السيارة'), 'بغداد 123');
    await t.tap(find.text('تصوير شاشة الميزان').first);
    await t.pumpAndSettle();
    await t.tap(find.text('تصوير شاشة الميزان'));   // second stage: OCR reads nothing -> value typed manually
    await t.pumpAndSettle();
    expect(photo.taken, 2);

    // saving without the manual-entry reason is refused locally
    final second = find.widgetWithText(TextField, 'الوزن (كغم)').last;
    await t.enterText(second, '4300');
    await t.tap(find.text('حفظ على الجهاز'));
    await t.pumpAndSettle();
    expect(s.db.pending, isEmpty);

    await t.enterText(find.widgetWithText(TextField, 'سبب الإدخال اليدوي'), 'الشاشة متسخة');
    await t.tap(find.text('حفظ على الجهاز'));
    await t.pumpAndSettle();

    expect(api.calls.where((c) => c.startsWith('POST /v1/weights')), isEmpty);
    final op = s.db.pending.single;
    expect(op.type, 'weight.record');
    final p = op.payload;
    expect(p['vehiclePlate'], 'بغداد 123');
    expect(p['firstKind'], 'gross');
    final rs = p['readings'] as List;
    expect(rs.length, 2);
    expect(rs[0]['approvedValueKg'], '12450');
    expect((rs[0]['ocr'] as Map)['rawText'], 'ST,GS  12450 kg');
    expect(rs[0].containsKey('reason'), isFalse);               // OCR value accepted unchanged: no reason
    expect(rs[1]['approvedValueKg'], '4300');
    expect(rs[1]['reason'], 'الشاشة متسخة');
    expect(rs[1].containsKey('ocr'), isFalse);
    expect((rs[0]['imageBase64'] as String).length, greaterThan(20));
    expect(p.containsKey('approve'), isFalse);
  });
}

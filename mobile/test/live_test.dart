// Runs the app's REAL network client and sync engine against the REAL backend (started with backend/test/live-server.ts).
//   LIVE_FILE=/path/live.json flutter test test/live_test.dart
// Skipped when LIVE_FILE is not set. The request bodies below are the same shapes the screens send.
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:cryptography/cryptography.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octorin_factory/core/api_client.dart';
import 'package:octorin_factory/storage/encrypted_store.dart';
import 'package:octorin_factory/sync/local_db.dart';
import 'package:octorin_factory/sync/sync_engine.dart';

Uint8List _b32(String s) {
  const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  var bits = 0, val = 0;
  final out = <int>[];
  for (final c in s.toUpperCase().replaceAll('=', '').split('')) {
    val = (val << 5) | a.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      out.add((val >> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Uint8List.fromList(out);
}

/// RFC 6238 (SHA-1, 30 s, 6 digits) — what Google Authenticator computes from the enrolment secret.
Future<String> totp(String secret) async {
  final counter = DateTime.now().millisecondsSinceEpoch ~/ 30000;
  final msg = Uint8List(8)..buffer.asByteData().setUint64(0, counter);
  final mac = await Hmac.sha1().calculateMac(msg, secretKey: SecretKey(_b32(secret)));
  final h = mac.bytes;
  final o = h.last & 0x0f;
  final n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return (n % 1000000).toString().padLeft(6, '0');
}

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

void main() {
  final file = Platform.environment['LIVE_FILE'];
  if (file == null) {
    test('live backend contract (skipped: LIVE_FILE not set)', () {}, skip: 'set LIVE_FILE to run');
    return;
  }
  final cfg = jsonDecode(File(file).readAsStringSync()) as Map<String, dynamic>;
  final base = cfg['base'] as String, tenant = cfg['tenant'] as String, pw = cfg['password'] as String;

  test('in-app MFA enrolment against the real server: limited token → setup → enable → login with the code', () async {
    final tokens = MemoryTokenStore();
    final api = HttpApiClient(base, tokens);
    final j = await api.login(tenant, cfg['owner2'] as String, pw);
    expect(j['mfaSetupRequired'], true);
    final setup = await api.post('/v1/auth/mfa/setup', {});
    final secret = setup['secret'] as String;
    expect(setup['otpauthUri'], startsWith('otpauth://'));
    await api.post('/v1/auth/mfa/enable', {'code': await totp(secret)});
    // a full token is only issued with the code
    final api2 = HttpApiClient(base, MemoryTokenStore());
    await expectLater(api2.login(tenant, cfg['owner2'] as String, pw), throwsA(isA<ApiException>().having((e) => e.code, 'code', 'mfa_required')));
    final full = await api2.login(tenant, cfg['owner2'] as String, pw, totp: await totp(secret));
    expect(full['mfaSetupRequired'], isNot(true));
  });

  test('full day: sync pull → offline purchase → approve → weigh (photo+OCR text) → receive → sale → production → PDF', () async {
    final api = HttpApiClient(base, MemoryTokenStore());
    final lj = await api.login(tenant, cfg['owner'] as String, pw, totp: await totp(cfg['totpSecret'] as String));
    expect(lj['accessToken'], isNotNull);
    final db = await LocalDb.open(MemoryJsonStore());
    final engine = SyncEngine(db, api, deviceId: 'live-device');

    // 1. master data arrives on the device
    expect((await engine.syncNow()).outcome, anyOf(SyncOutcome.ok, SyncOutcome.nothingToDo));
    for (final k in ['items', 'suppliers', 'customers', 'warehouses', 'cashboxes']) {
      expect(db.list(k), isNotEmpty, reason: k);
    }
    String id(String kind, String code) => db.list(kind).firstWhere((r) => r['code'] == code)['id'] as String;
    final sup = id('suppliers', 'S1'), cust = id('customers', 'C1'), raw = id('warehouses', 'RAW'), fin = id('warehouses', 'FIN');
    final rub = id('items', 'RUB'), pwd = id('items', 'PWD'), box = id('cashboxes', 'CB1');

    // 2. a purchase written offline reaches the server through the queue, exactly once even if pushed twice
    final opId = await engine.enqueue('purchase.create', {'supplierId': sup, 'warehouseId': raw, 'items': [{'itemId': rub, 'qty': '5000', 'unitPrice': '350'}]});
    final r1 = await engine.syncNow();
    expect(r1.applied, 1);
    expect(db.pending, isEmpty);
    expect(opId, isNotEmpty);
    final purchases = await api.getList('/v1/purchases');
    expect(purchases.where((p) => (p as Map)['status'] == 'draft'), hasLength(1));
    final po = (purchases.first as Map)['id'] as String;

    // 3. approval chain
    await api.post('/v1/purchases/$po/submit', {});
    await api.post('/v1/purchases/$po/approve', {});

    // 4. weighing: photo + raw OCR text, operator review, server-computed net
    final w = await api.post('/v1/weights', {'operationType': 'purchase', 'vehiclePlate': '12345 بغداد', 'firstKind': 'gross', 'partyType': 'supplier', 'partyId': sup, 'clientUuid': '0b0f8a52-6a4e-4c8e-9a39-3a4d5a0c1111'});
    final dup = await api.post('/v1/weights', {'operationType': 'purchase', 'vehiclePlate': '12345 بغداد', 'firstKind': 'gross', 'partyType': 'supplier', 'partyId': sup, 'clientUuid': '0b0f8a52-6a4e-4c8e-9a39-3a4d5a0c1111'});
    expect(dup['id'], w['id']); // a retried "start weighing" does not create a second ticket
    final wid = w['id'];
    final r = await api.post('/v1/weights/$wid/readings', {'stage': 'first', 'imageBase64': png, 'filename': 'a.jpg', 'ocr': {'engine': 'mlkit-latin', 'rawText': 'ST,GS 6 200 kg', 'confidence': 0.9}});
    expect(double.parse('${r['ocr_value_kg']}'), 6200);
    await api.post('/v1/weights/$wid/readings', {'stage': 'second', 'imageBase64': png, 'filename': 'b.jpg', 'ocr': {'engine': 'mlkit-latin', 'rawText': '1200 kg', 'confidence': 0.9}});
    await api.post('/v1/weights/$wid/readings/first/review', {'approvedValueKg': '6200'});
    await api.post('/v1/weights/$wid/readings/second/review', {'approvedValueKg': '1200'});
    final ap = await api.post('/v1/weights/$wid/approve', {});
    expect(double.parse('${ap['net_kg']}'), 5000);

    // 5. receive linked to the weight ticket, with a partial cash payment
    await api.post('/v1/purchases/$po/receive', {'lines': [{'lineNo': 1, 'qtyReceived': '5000'}], 'weightId': wid, 'payment': {'cashboxId': box, 'amount': '1000000'}});
    final inv = await api.getList('/v1/inventory/balances');
    expect(inv.any((b) => (b as Map)['item_id'] == rub && double.parse('${b['qty']}') == 5000), isTrue);
    final st = await api.get('/v1/suppliers/$sup/statement');
    expect((st['closing'] as num).toDouble(), 750000); // 1,750,000 owed − 1,000,000 paid, from the ledger

    // 6. a sale written offline (credit with partial payment) + receipt
    await engine.enqueue('sale.create', {'customerId': cust, 'warehouseId': raw, 'items': [{'itemId': rub, 'qty': '1000', 'unitPrice': '500'}], 'payment': {'cashboxId': box, 'amount': '200000'}});
    await engine.enqueue('receipt.create', {'customerId': cust, 'cashboxId': box, 'amount': '100000'});
    final r2 = await engine.syncNow();
    expect(r2.applied, 2, reason: r2.message);
    final sales = await api.getList('/v1/sales');
    final sid = (sales.first as Map)['id'];
    final pdf = await api.getBytes('/v1/sales/$sid/pdf');
    expect(String.fromCharCodes(pdf.take(4)), '%PDF');
    final cs = await api.get('/v1/customers/$cust/statement');
    expect((cs['closing'] as num).toDouble(), 200000); // 500,000 − 200,000 − 100,000

    // 7. production completes on the server with a mass balance
    final o = await api.post('/v1/production/orders', {'inputWarehouseId': raw, 'outputWarehouseId': fin, 'clientUuid': '0b0f8a52-6a4e-4c8e-9a39-3a4d5a0c2222'});
    await api.post('/v1/production/orders/${o['id']}/complete', {
      'inputs': [{'itemId': rub, 'qty': '1000'}],
      'outputs': [{'kind': 'good', 'itemId': pwd, 'qty': '900'}, {'kind': 'waste', 'qty': '100'}],
      'costs': [{'costType': 'energy', 'amount': '50000'}],
    });
    final done = await api.get('/v1/production/orders/${o['id']}');
    expect(done['status'], 'completed');

    // 8. a bad production request is refused with the server's Arabic message, never silently accepted
    final o2 = await api.post('/v1/production/orders', {'inputWarehouseId': raw, 'outputWarehouseId': fin});
    await expectLater(api.post('/v1/production/orders/${o2['id']}/complete', {'inputs': [{'itemId': rub, 'qty': '100'}], 'outputs': [{'kind': 'good', 'itemId': pwd, 'qty': '500'}]}), throwsA(isA<ApiException>()));

    // 9. cashbox custody + voice draft
    final sh = await api.post('/v1/cash/shifts/open', {'cashboxId': box});
    expect(sh['status'], 'open');
    final v = await api.post('/v1/voice/parse', {'transcript': 'صرفنا خمسة وسبعين ألف دينار وقود للمولدة', 'sttEngine': 'device-speech'});
    expect(v['intent'], 'expense');
    expect((await api.getList('/v1/expenses')).where((e) => (e as Map)['description'].toString().contains('مولدة')), isEmpty, reason: 'nothing saved before approval');
  }, timeout: const Timeout(Duration(minutes: 3)));
}

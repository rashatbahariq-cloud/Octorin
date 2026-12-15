import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:octorin_factory/storage/encrypted_store.dart';
import 'package:octorin_factory/sync/sync_engine.dart';
import 'support.dart';

void main() {
  late Directory dir;
  late FakeServer server;
  setUp(() {
    dir = Directory.systemTemp.createTempSync('octorin_test_');
    server = FakeServer();
  });
  tearDown(() => dir.deleteSync(recursive: true));

  Map<String, dynamic> expense([String amount = '20000']) => {'categoryCode': 'fuel', 'cashboxId': 'cb1', 'amount': amount, 'description': 'وقود'};

  test('operations recorded offline are sent in order once the network is back', () async {
    final db = await openDb(dir);
    final eng = SyncEngine(db, server, deviceId: 'dev-1');
    server.offline = true;
    final a = await eng.enqueue('expense.create', expense('1'));
    final b = await eng.enqueue('expense.create', expense('2'));
    final r1 = await eng.syncNow();
    expect(r1.outcome, SyncOutcome.offline);
    expect(db.pending.length, 2); // nothing lost
    expect(db.pending.every((o) => o.attempts == 1), isTrue);
    server.offline = false;
    final r2 = await eng.syncNow();
    expect(r2.outcome, SyncOutcome.ok);
    expect(r2.applied, 2);
    expect(db.pending, isEmpty);
    expect(server.applied.keys.toList(), [a, b]); // order preserved
  });

  test('a lost response (server applied, device never heard back) does NOT create a duplicate on retry', () async {
    final db = await openDb(dir);
    final eng = SyncEngine(db, server, deviceId: 'dev-1');
    await eng.enqueue('expense.create', expense());
    server.loseNextResponse = true;
    expect((await eng.syncNow()).outcome, SyncOutcome.offline);
    expect(server.applied.length, 1); // server DID apply it
    expect(db.pending.length, 1); // device does not know
    final r = await eng.syncNow();
    expect(r.duplicates, 1);
    expect(r.applied, 0);
    expect(server.applied.length, 1); // still exactly one
    expect(db.pending, isEmpty);
  });

  test('re-running sync any number of times is harmless', () async {
    final db = await openDb(dir);
    final eng = SyncEngine(db, server, deviceId: 'dev-1');
    await eng.enqueue('expense.create', expense());
    for (var i = 0; i < 4; i++) {
      await eng.syncNow();
    }
    expect(server.applied.length, 1);
    expect(server.pushCalls, 1); // empty queue => no push at all
  });

  test('a server rejection is kept visible, never dropped, and does not block the other operations', () async {
    final db = await openDb(dir);
    final eng = SyncEngine(db, server, deviceId: 'dev-1');
    await eng.enqueue('expense.create', expense('1'));
    await eng.enqueue('sale.create', {'qty': '999999'});
    await eng.enqueue('expense.create', expense('3'));
    final r = await eng.syncNow();
    expect((r.applied, r.rejected), (2, 1));
    expect(db.pending, isEmpty);
    expect(db.rejected.single.code, 'insufficient_stock');
    expect(db.rejected.single.message, 'الكمية غير كافية');
  });

  test('a corrected rejected operation is resubmitted as a NEW operation id', () async {
    final db = await openDb(dir);
    final eng = SyncEngine(db, server, deviceId: 'dev-1');
    final oldId = await eng.enqueue('sale.create', {'qty': '999999'});
    await eng.syncNow();
    final rej = db.rejected.single;
    final newId = await eng.resubmit(rej, {'qty': '10'});
    expect(newId, isNot(oldId));
    expect(db.rejected, isEmpty);
    await eng.syncNow();
    expect(server.applied.keys, [newId]);
  });

  test('batches are split by batchSize and all are delivered', () async {
    final db = await openDb(dir);
    final eng = SyncEngine(db, server, deviceId: 'dev-1', batchSize: 2);
    for (var i = 0; i < 5; i++) {
      await eng.enqueue('expense.create', expense('$i'));
    }
    final r = await eng.syncNow();
    expect(r.applied, 5);
    expect(server.pushCalls, 3);
  });

  test('an expired session stops the sync without losing or rejecting anything', () async {
    final db = await openDb(dir);
    final eng = SyncEngine(db, server, deviceId: 'dev-1');
    await eng.enqueue('expense.create', expense());
    server.failWith = 'auth';
    expect((await eng.syncNow()).outcome, SyncOutcome.authRequired);
    expect(db.pending.length, 1);
    expect(db.rejected, isEmpty);
  });

  test('a queue survives an app restart (reloaded from the encrypted file)', () async {
    final keys = MemoryKeyValueStore();
    var db = await openDb(dir, keys: keys);
    var eng = SyncEngine(db, server, deviceId: 'dev-1');
    final id = await eng.enqueue('expense.create', expense());
    db = await openDb(dir, keys: keys); // "restart"
    expect(db.pending.single.opId, id);
    eng = SyncEngine(db, server, deviceId: 'dev-1');
    await eng.syncNow();
    expect(server.applied.keys, [id]);
  });

  test('master data is pulled as a delta and merged; the cursor is remembered', () async {
    final db = await openDb(dir);
    final eng = SyncEngine(db, server, deviceId: 'dev-1');
    server.masters['items'] = [{'id': 'i1', 'code': 'RUB', 'name_ar': 'مطاط', 'unit_code': 'kg'}];
    await eng.syncNow();
    expect(db.list('items').single['name_ar'], 'مطاط');
    expect(db.cursor, server.cursor);
    server.masters['items'] = [{'id': 'i1', 'code': 'RUB', 'name_ar': 'مطاط معدّل', 'unit_code': 'kg'}];
    await eng.syncNow();
    expect(db.list('items').length, 1); // upsert, not duplicate
    expect(db.list('items').single['name_ar'], 'مطاط معدّل');
    expect(server.pullSince, ['', server.cursor]);
  });

  test('overlapping sync calls do not run concurrently', () async {
    final db = await openDb(dir);
    final eng = SyncEngine(db, server, deviceId: 'dev-1');
    await eng.enqueue('expense.create', expense());
    final results = await Future.wait([eng.syncNow(), eng.syncNow()]);
    expect(results.map((r) => r.outcome), contains(SyncOutcome.busy));
    expect(server.applied.length, 1);
  });
}

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'dart:io';
import 'package:octorin_factory/storage/file_byte_storage.dart';
import 'package:octorin_factory/core/api_client.dart';
import 'package:octorin_factory/storage/encrypted_store.dart';
import 'package:octorin_factory/sync/local_db.dart';

/// Behaves like the real server's /v1/sync/push: idempotent on opId, can reject by rule, can lose responses or go offline.
class FakeServer implements ApiClient {
  final applied = <String, Map<String, dynamic>>{}; // opId -> stored op (the "database")
  final rejectedIds = <String, Map<String, String>>{};
  bool offline = false;
  bool loseNextResponse = false; // server applies the batch but the device never hears back
  int pushCalls = 0;
  String? failWith; // 'auth' => 401
  final masters = <String, List<Map<String, dynamic>>>{};
  String cursor = '2026-01-01T00:00:00.000Z';
  final List<String> pullSince = [];

  @override
  Future<Map<String, dynamic>> patch(String path, Map<String, dynamic> body) async => throw StateError('unexpected PATCH $path');
  @override
  Future<Map<String, dynamic>> delete(String path) async => throw StateError('unexpected DELETE $path');
  @override
  Future<Map<String, dynamic>> post(String path, Map<String, dynamic> body) async {
    if (offline) throw NetworkException('offline');
    if (failWith == 'auth') throw ApiException(401, 'unauthorized', 'انتهت الجلسة');
    if (path != '/v1/sync/push') throw StateError('unexpected $path');
    pushCalls++;
    final results = <Map<String, dynamic>>[];
    for (final op in (body['operations'] as List).cast<Map>()) {
      final id = op['opId'] as String;
      if (applied.containsKey(id)) {
        results.add({'opId': id, 'status': 'duplicate'});
      } else if (rejectedIds.containsKey(id)) {
        results.add({'opId': id, 'status': 'rejected', 'error': rejectedIds[id]});
      } else if ((op['payload'] as Map)['qty'] == '999999') {
        rejectedIds[id] = {'code': 'insufficient_stock', 'message': 'الكمية غير كافية'};
        results.add({'opId': id, 'status': 'rejected', 'error': rejectedIds[id]});
      } else {
        applied[id] = Map<String, dynamic>.from(op);
        results.add({'opId': id, 'status': 'applied'});
      }
    }
    if (loseNextResponse) {
      loseNextResponse = false;
      throw NetworkException('connection reset');
    }
    return {'results': results};
  }

  @override
  Future<List<int>> getBytes(String path) async => throw StateError('unexpected getBytes $path');

  @override
  Future<List<dynamic>> getList(String path) async => throw StateError('unexpected getList $path');

  @override
  Future<Map<String, dynamic>> get(String path) async {
    if (offline) throw NetworkException('offline');
    final q = Uri.parse(path).queryParameters['since'];
    pullSince.add(q ?? '');
    return {...masters, 'cursor': cursor};
  }
}

Future<LocalDb> openDb(Directory dir, {KeyValueStore? keys}) async {
  final k = keys ?? MemoryKeyValueStore();
  final key = await EncryptedJsonStore.loadOrCreateKey(k);
  return LocalDb.open(EncryptedJsonStore(FileByteStorage(File('${dir.path}/octorin.db')), key));
}

/// The home screen is now a grid of big buttons, taller than the default 800x600 test screen; give widget tests a tall one.
void tallScreen() {
  final b = TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() {
    final v = b.platformDispatcher.views.first;
    v.physicalSize = const Size(900, 7000);
    v.devicePixelRatio = 1;
  });
  tearDown(() => b.platformDispatcher.views.first.resetPhysicalSize());
}

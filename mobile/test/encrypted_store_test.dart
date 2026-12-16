import 'dart:convert';
import 'dart:io';
import 'package:octorin_factory/storage/file_byte_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octorin_factory/storage/encrypted_store.dart';

void main() {
  late Directory dir;
  setUp(() => dir = Directory.systemTemp.createTempSync('octorin_store_'));
  tearDown(() => dir.deleteSync(recursive: true));

  test('data is encrypted at rest (no plaintext on disk) and round-trips', () async {
    final key = await EncryptedJsonStore.loadOrCreateKey(MemoryKeyValueStore());
    final s = EncryptedJsonStore(FileByteStorage(File('${dir.path}/db')), key);
    await s.write({'customer': 'شركة الفرات', 'amount': '850000'});
    final raw = await File('${dir.path}/db').readAsBytes();
    expect(utf8.decode(raw, allowMalformed: true), isNot(contains('850000')));
    expect(utf8.decode(raw, allowMalformed: true), isNot(contains('الفرات')));
    expect(await s.read(), {'customer': 'شركة الفرات', 'amount': '850000'});
  });

  test('a wrong key or tampered file is detected, never silently treated as empty', () async {
    final keys = MemoryKeyValueStore();
    final key = await EncryptedJsonStore.loadOrCreateKey(keys);
    final f = File('${dir.path}/db');
    await EncryptedJsonStore(FileByteStorage(f), key).write({'a': 1});
    final other = await EncryptedJsonStore.loadOrCreateKey(MemoryKeyValueStore());
    await expectLater(EncryptedJsonStore(FileByteStorage(f), other).read(), throwsA(isA<StoreCorruptedException>()));
    final bytes = await f.readAsBytes();
    bytes[20] ^= 0xff;
    await f.writeAsBytes(bytes);
    await expectLater(EncryptedJsonStore(FileByteStorage(f), key).read(), throwsA(isA<StoreCorruptedException>()));
  });

  test('the same device key is reused across launches', () async {
    final keys = MemoryKeyValueStore();
    final k1 = await (await EncryptedJsonStore.loadOrCreateKey(keys)).extractBytes();
    final k2 = await (await EncryptedJsonStore.loadOrCreateKey(keys)).extractBytes();
    expect(k1, k2);
  });
}

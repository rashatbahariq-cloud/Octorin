import 'dart:convert';
import 'dart:typed_data';
import 'package:web/web.dart' as web;
import 'encrypted_store.dart';

/// Browser: the (already AES-GCM encrypted) database is kept in localStorage as base64. The key lives in the browser's secure storage.
class WebByteStorage implements ByteStorage {
  static const _k = 'octorin.db';
  @override
  Future<Uint8List?> read() async {
    final v = web.window.localStorage.getItem(_k);
    return v == null ? null : base64Decode(v);
  }

  @override
  Future<void> write(Uint8List bytes) async => web.window.localStorage.setItem(_k, base64Encode(bytes));
}

Future<ByteStorage> openByteStorage() async => WebByteStorage();

import 'dart:convert';
import 'dart:typed_data';
import 'package:cryptography/cryptography.dart';

/// Where the data-encryption key lives (the OS keystore/keychain in production; in memory in tests).
abstract class KeyValueStore {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
  Future<void> delete(String key);
}

class MemoryKeyValueStore implements KeyValueStore {
  final _m = <String, String>{};
  @override
  Future<String?> read(String key) async => _m[key];
  @override
  Future<void> write(String key, String value) async => _m[key] = value;
  @override
  Future<void> delete(String key) async => _m.remove(key);
}

/// What [LocalDb] persists through (the encrypted file in production, memory in widget tests).
abstract class JsonStore {
  Future<Map<String, dynamic>> read();
  Future<void> write(Map<String, dynamic> data);
}

/// Raw bytes persisted somewhere (a file on phones/desktop, the browser's localStorage on the web).
abstract class ByteStorage {
  Future<Uint8List?> read();
  Future<void> write(Uint8List bytes);
}

class MemoryJsonStore implements JsonStore {
  Map<String, dynamic> _d = {};
  @override
  Future<Map<String, dynamic>> read() async => _d;
  @override
  Future<void> write(Map<String, dynamic> data) async => _d = Map<String, dynamic>.from(data);
}

class StoreCorruptedException implements Exception {
  final String message;
  StoreCorruptedException(this.message);
  @override
  String toString() => 'StoreCorruptedException: $message';
}

/// The offline database: one JSON document, encrypted at rest with AES-256-GCM (authenticated: tampering or a wrong key is detected,
/// never silently read as empty). Writes are atomic in the file implementation (temp file + rename) so a crash cannot leave a half-written queue.
class EncryptedJsonStore implements JsonStore {
  EncryptedJsonStore(this.storage, this._key);
  final ByteStorage storage;
  final SecretKey _key;
  static final _aes = AesGcm.with256bits();
  static const _magic = [0x4f, 0x43, 0x54, 0x31]; // "OCT1"

  /// Loads the device key from [keys], creating a random one on first use.
  static Future<SecretKey> loadOrCreateKey(KeyValueStore keys, {String name = 'octorin.db.key'}) async {
    final existing = await keys.read(name);
    if (existing != null) return SecretKey(base64Decode(existing));
    final k = await _aes.newSecretKey();
    await keys.write(name, base64Encode(await k.extractBytes()));
    return k;
  }

  @override
  Future<Map<String, dynamic>> read() async {
    final bytes = await storage.read();
    if (bytes == null) return {};
    if (bytes.length < _magic.length + 12 + 16 || !_startsWithMagic(bytes)) throw StoreCorruptedException('unrecognised file');
    final nonce = bytes.sublist(4, 16);
    final mac = Mac(bytes.sublist(bytes.length - 16));
    final cipher = bytes.sublist(16, bytes.length - 16);
    try {
      final clear = await _aes.decrypt(SecretBox(cipher, nonce: nonce, mac: mac), secretKey: _key);
      return jsonDecode(utf8.decode(clear)) as Map<String, dynamic>;
    } on SecretBoxAuthenticationError {
      throw StoreCorruptedException('wrong key or tampered data');
    }
  }

  @override
  Future<void> write(Map<String, dynamic> data) async {
    final box = await _aes.encrypt(utf8.encode(jsonEncode(data)), secretKey: _key);
    final out = BytesBuilder()
      ..add(_magic)
      ..add(box.nonce)
      ..add(box.cipherText)
      ..add(box.mac.bytes);
    await storage.write(out.toBytes());
  }

  bool _startsWithMagic(Uint8List b) {
    for (var i = 0; i < _magic.length; i++) {
      if (b[i] != _magic[i]) return false;
    }
    return true;
  }
}

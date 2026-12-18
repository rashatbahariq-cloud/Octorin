import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:uuid/uuid.dart';
import 'app.dart';
import 'core/api_client.dart';
import 'core/app_state.dart';
import 'platform/real_services.dart';
import 'storage/encrypted_store.dart';
import 'storage/platform_storage.dart';
import 'package:flutter/foundation.dart' show kIsWeb;
import 'sync/local_db.dart';
import 'sync/sync_engine.dart';

/// Production server address; override at build time: --dart-define=API_BASE_URL=https://api.example.com
const _apiBaseUrlDefine = String.fromEnvironment('API_BASE_URL', defaultValue: '');
/// Web build served by the API itself: same origin. Phones: the build-time address (emulator default for development).
String get apiBaseUrl => _apiBaseUrlDefine.isNotEmpty ? _apiBaseUrlDefine : (kIsWeb ? Uri.base.origin : 'http://10.0.2.2:8080');

class _SecureKv implements KeyValueStore, TokenStore {
  final _s = const FlutterSecureStorage();
  @override
  Future<String?> read(String key) => _s.read(key: key);
  @override
  Future<void> write(String key, String value) => _s.write(key: key, value: value);
  @override
  Future<void> delete(String key) => _s.delete(key: key);
  @override
  Future<Tokens?> load() async {
    final a = await _s.read(key: 'octorin.access'), r = await _s.read(key: 'octorin.refresh');
    return a == null || r == null ? null : Tokens(a, r);
  }

  @override
  Future<void> save(Tokens? t) async {
    if (t == null) {
      await _s.delete(key: 'octorin.access');
      await _s.delete(key: 'octorin.refresh');
    } else {
      await _s.write(key: 'octorin.access', value: t.access);
      await _s.write(key: 'octorin.refresh', value: t.refresh);
    }
  }
}

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final kv = _SecureKv();
  final key = await EncryptedJsonStore.loadOrCreateKey(kv);
  final db = await LocalDb.open(EncryptedJsonStore(await openByteStorage(), key));
  var deviceId = await kv.read('octorin.device');
  if (deviceId == null) {
    deviceId = const Uuid().v4();
    await kv.write('octorin.device', deviceId);
  }
  final api = HttpApiClient(apiBaseUrl, kv);
  final state = AppState(db: db, api: api, engine: SyncEngine(db, api, deviceId: deviceId), tokens: kv, loginFn: (t, u, p, totp) => api.login(t, u, p, totp: totp), services: realServices(), kv: kv);
  await state.init();
  runApp(FactoryApp(state: state));
}

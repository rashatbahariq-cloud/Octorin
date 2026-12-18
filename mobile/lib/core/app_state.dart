import 'dart:async';
import 'package:flutter/foundation.dart';
import 'api_client.dart';
import '../storage/encrypted_store.dart';
import '../platform/services.dart';
import '../sync/local_db.dart';
import '../sync/sync_engine.dart';

/// Session + sync status for the UI. The app works from the local database; the network is only used to sync.
class AppState extends ChangeNotifier {
  AppState({required this.db, required this.api, required this.engine, required this.tokens, this.loginFn, this.tenantName, this.userName, this.services, this.kv}) {
    _sub = db.changes.listen((_) => notifyListeners());
    // when the network comes back, push what was written offline without waiting for the 45s timer
    _net = services?.connectivity.online.listen((on) {
      networkUp = on;
      if (on) unawaited(sync());
      notifyListeners();
    });
  }
  final LocalDb db;
  final ApiClient api;
  final SyncEngine engine;
  final TokenStore tokens;
  final Future<Map<String, dynamic>> Function(String tenant, String user, String pass, String? totp)? loginFn;
  String? tenantName, userName;
  bool loggedIn = false;
  SyncReport? lastReport;
  bool syncing = false;
  Timer? _timer;
  StreamSubscription<void>? _sub;
  StreamSubscription<bool>? _net;
  final Services? services;
  final KeyValueStore? kv;

  /// What this user may do, as the server decided (roles → permissions). Null = not known yet: the UI then shows nothing but sync/logout.
  /// The server enforces the same permissions on every call; this only keeps people from seeing screens that are not theirs.
  Set<String>? permissions;
  bool can(String perm) => permissions?.contains(perm) ?? false;

  /// Last choice made in a dropdown (warehouse, cashbox, customer…): the next form starts with it already selected, so workers tap less.
  final _last = <String, String>{};
  String? recall(String key) => _last[key];
  void remember(String key, String? id) {
    if (id == null || _last[key] == id) return;
    _last[key] = id;
    final k = kv;
    if (k != null) unawaited(k.write('octorin.last', _last.entries.map((e) => '${Uri.encodeComponent(e.key)}=${e.value}').join('&')));
  }

  void _loadLast(String? raw) {
    if (raw == null || raw.isEmpty) return;
    for (final part in raw.split('&')) {
      final i = part.indexOf('=');
      if (i > 0) _last[Uri.decodeComponent(part.substring(0, i))] = part.substring(i + 1);
    }
  }

  void _setPerms(Iterable<dynamic> p) {
    permissions = p.map((e) => '$e').toSet();
    final k = kv;
    if (k != null) unawaited(k.write('octorin.perms', permissions!.join(',')));
  }

  /// After a restart: take the saved list at once (works offline), then refresh it from the server.
  Future<void> _loadPermissions() async {
    _loadLast(await kv?.read('octorin.last'));
    final saved = await kv?.read('octorin.perms');
    if (saved != null && saved.isNotEmpty) permissions = saved.split(',').toSet();
    notifyListeners();
    try {
      final me = await api.get('/v1/auth/me');
      if (me['permissions'] is List) {
        _setPerms(me['permissions'] as List);
        notifyListeners();
      }
    } on ApiException catch (_) {
      // 401 is handled by the sync engine; a failed refresh keeps the saved list
    } on NetworkException catch (_) {}
  }
  bool networkUp = true;

  Future<void> init() async {
    loggedIn = (await tokens.load()) != null;
    notifyListeners();
    if (loggedIn) {
      startAutoSync();
      unawaited(_loadPermissions());
    }
  }

  Future<String?> login(String tenant, String user, String pass, String? totp) async {
    try {
      final j = await loginFn!(tenant, user, pass, totp);
      if (j['mfaSetupRequired'] == true) {
        // the LIMITED token stays: it can only be used to enrol the second factor (MfaSetupPage), nothing else
        return 'MFA_SETUP';
      }
      tenantName = (j['tenant'] as Map?)?['nameAr'] as String?;
      userName = (j['user'] as Map?)?['fullName'] as String?;
      final perms = (j['user'] as Map?)?['permissions'];
      if (perms is List) _setPerms(perms);
      loggedIn = true;
      notifyListeners();
      startAutoSync();
      return null;
    } on ApiException catch (e) {
      return e.code == 'mfa_required' ? 'MFA' : e.message;
    } on NetworkException {
      return 'لا يوجد اتصال بالخادم. تسجيل الدخول الأول يحتاج إنترنت.';
    }
  }

  void startAutoSync() {
    _timer?.cancel();
    _timer = Timer.periodic(const Duration(seconds: 45), (_) => sync());
    unawaited(sync());
  }

  Future<void> sync() async {
    if (!loggedIn || syncing) return;
    syncing = true;
    notifyListeners();
    try {
      lastReport = await engine.syncNow();
      if (lastReport!.outcome == SyncOutcome.authRequired) {
        loggedIn = false;
        await tokens.save(null);
      }
    } finally {
      syncing = false;
      notifyListeners();
    }
  }

  Future<void> logout() async {
    _timer?.cancel();
    await tokens.save(null);
    permissions = null;
    _last.clear();
    await kv?.delete('octorin.perms');
    await kv?.delete('octorin.last');
    loggedIn = false;
    notifyListeners();
  }

  @override
  void dispose() {
    _timer?.cancel();
    _sub?.cancel();
    _net?.cancel();
    super.dispose();
  }
}

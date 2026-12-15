import 'dart:async';
import 'package:flutter/foundation.dart';
import 'api_client.dart';
import '../platform/services.dart';
import '../sync/local_db.dart';
import '../sync/sync_engine.dart';

/// Session + sync status for the UI. The app works from the local database; the network is only used to sync.
class AppState extends ChangeNotifier {
  AppState({required this.db, required this.api, required this.engine, required this.tokens, this.loginFn, this.tenantName, this.userName, this.services}) {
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
  bool networkUp = true;

  Future<void> init() async {
    loggedIn = (await tokens.load()) != null;
    notifyListeners();
    if (loggedIn) startAutoSync();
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

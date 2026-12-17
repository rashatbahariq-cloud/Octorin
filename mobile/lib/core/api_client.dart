import 'dart:async';
import 'dart:convert';
import 'package:http/http.dart' as http;

/// No connectivity / timeout: the operation must stay queued and be retried.
class NetworkException implements Exception {
  final String message;
  NetworkException(this.message);
  @override
  String toString() => 'NetworkException: $message';
}

/// The server answered with an error. [message] is the server's Arabic message, safe to show to the user.
class ApiException implements Exception {
  final int status;
  final String code;
  final String message;
  final Object? details;
  ApiException(this.status, this.code, this.message, [this.details]);
  bool get isAuth => status == 401 || code == 'license_expired' || code == 'tenant_inactive' || code == 'mfa_enrollment_required';
  @override
  String toString() => 'ApiException($status, $code): $message';
}

class Tokens {
  Tokens(this.access, this.refresh);
  String access;
  String refresh;
}

abstract class TokenStore {
  Future<Tokens?> load();
  Future<void> save(Tokens? t);
}

class MemoryTokenStore implements TokenStore {
  Tokens? _t;
  @override
  Future<Tokens?> load() async => _t;
  @override
  Future<void> save(Tokens? t) async => _t = t;
}

/// What the rest of the app depends on; faked in tests.
abstract class ApiClient {
  Future<Map<String, dynamic>> get(String path);
  Future<Map<String, dynamic>> post(String path, Map<String, dynamic> body);
  Future<Map<String, dynamic>> patch(String path, Map<String, dynamic> body);
  Future<Map<String, dynamic>> delete(String path);
  /// GET endpoints that answer with a JSON array.
  Future<List<dynamic>> getList(String path);
  /// Binary download (invoice PDF, scale photo).
  Future<List<int>> getBytes(String path);
}

class HttpApiClient implements ApiClient {
  HttpApiClient(this.baseUrl, this.tokens, {http.Client? client, this.timeout = const Duration(seconds: 20)}) : _http = client ?? http.Client();
  final String baseUrl;
  final TokenStore tokens;
  final http.Client _http;
  final Duration timeout;

  @override
  Future<Map<String, dynamic>> get(String path) => _call('GET', path, null);
  @override
  Future<Map<String, dynamic>> post(String path, Map<String, dynamic> body) => _call('POST', path, body);
  @override
  Future<Map<String, dynamic>> patch(String path, Map<String, dynamic> body) => _call('PATCH', path, body);
  @override
  Future<Map<String, dynamic>> delete(String path) => _call('DELETE', path, null);
  @override
  Future<List<int>> getBytes(String path) async {
    var t = await tokens.load();
    var r = await _send('GET', path, null, t?.access);
    if (r.statusCode == 401 && t != null && await _refresh(t)) {
      t = await tokens.load();
      r = await _send('GET', path, null, t?.access);
    }
    if (r.statusCode >= 200 && r.statusCode < 300) return r.bodyBytes;
    _decode(r); // throws the typed error
    throw NetworkException('unexpected');
  }

  @override
  Future<List<dynamic>> getList(String path) async {
    final j = await _call('GET', path, null);
    return (j['_list'] as List?) ?? const [];
  }

  Future<Map<String, dynamic>> login(String tenant, String username, String password, {String? totp}) async {
    final r = await _send('POST', '/v1/auth/login', {'tenant': tenant, 'username': username, 'password': password, if (totp != null && totp.isNotEmpty) 'totp': totp}, null);
    final j = _decode(r);
    await tokens.save(Tokens(j['accessToken'] as String, j['refreshToken'] as String));
    return j;
  }

  Future<Map<String, dynamic>> _call(String method, String path, Map<String, dynamic>? body) async {
    var t = await tokens.load();
    var r = await _send(method, path, body, t?.access);
    if (r.statusCode == 401 && t != null) {
      if (await _refresh(t)) {
        t = await tokens.load();
        r = await _send(method, path, body, t?.access);
      }
    }
    return _decode(r);
  }

  Future<bool> _refresh(Tokens t) async {
    final r = await _send('POST', '/v1/auth/refresh', {'refreshToken': t.refresh}, null);
    if (r.statusCode != 200) {
      await tokens.save(null);
      return false;
    }
    final j = jsonDecode(utf8.decode(r.bodyBytes)) as Map<String, dynamic>;
    await tokens.save(Tokens(j['accessToken'] as String, j['refreshToken'] as String));
    return true;
  }

  Future<http.Response> _send(String method, String path, Map<String, dynamic>? body, String? access) async {
    final uri = Uri.parse('$baseUrl$path');
    final headers = {'content-type': 'application/json', if (access != null) 'authorization': 'Bearer $access'};
    try {
      final f = method == 'GET'
          ? _http.get(uri, headers: headers)
          : method == 'PATCH'
              ? _http.patch(uri, headers: headers, body: jsonEncode(body ?? {}))
              : method == 'DELETE'
                  ? _http.delete(uri, headers: headers, body: '{}')
                  : _http.post(uri, headers: headers, body: jsonEncode(body ?? {}));
      return await f.timeout(timeout);
    } on TimeoutException {
      throw NetworkException('timeout');
    } on http.ClientException catch (e) {
      throw NetworkException(e.message);
    } catch (e) {
      // dart:io is not available in the browser: recognise a dropped connection by its type name instead of importing SocketException
      if ('${e.runtimeType}' == 'SocketException' || '${e.runtimeType}' == 'HandshakeException') throw NetworkException('$e');
      rethrow;
    }
  }

  Map<String, dynamic> _decode(http.Response r) {
    Map<String, dynamic> j = {};
    try {
      final d = jsonDecode(utf8.decode(r.bodyBytes));
      if (d is Map<String, dynamic>) j = d;
      if (d is List) j = {'_list': d};
    } catch (_) {/* non-JSON body */}
    if (r.statusCode >= 200 && r.statusCode < 300) return j;
    final e = (j['error'] as Map<String, dynamic>?) ?? {};
    // 5xx / gateway errors are transient: keep the work queued instead of treating them as a business rejection
    if (r.statusCode >= 500) throw NetworkException('server ${r.statusCode}');
    throw ApiException(r.statusCode, (e['code'] as String?) ?? 'error', (e['message'] as String?) ?? 'خطأ ${r.statusCode}', e['details']);
  }
}

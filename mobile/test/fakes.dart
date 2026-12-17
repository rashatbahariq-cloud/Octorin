import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';
import 'package:octorin_factory/core/api_client.dart';
import 'package:octorin_factory/platform/services.dart';

// a valid 1x1 PNG so Image.memory can decode it in widget tests
final png1x1 = base64Decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');

typedef Handler = FutureOr<dynamic> Function(Map<String, dynamic> body);

/// A scripted server: routes are "METHOD /path"; every request is recorded so tests can assert what the phone actually sent.
class ScriptedApi implements ApiClient {
  final routes = <String, Handler>{};
  final calls = <String>[];
  final bodies = <String, List<Map<String, dynamic>>>{};
  bool offline = false;

  Future<dynamic> _run(String method, String path, Map<String, dynamic> body) async {
    if (offline) throw NetworkException('offline');
    final key = '$method ${path.split('?').first}';
    calls.add(key);
    (bodies[key] ??= []).add(body);
    final h = routes[key];
    if (h == null) throw StateError('no route for $key');
    return await h(body);
  }

  @override
  Future<Map<String, dynamic>> get(String path) async => Map<String, dynamic>.from(await _run('GET', path, {}) as Map);
  @override
  Future<Map<String, dynamic>> post(String path, Map<String, dynamic> body) async => Map<String, dynamic>.from(await _run('POST', path, body) as Map);
  @override
  Future<Map<String, dynamic>> patch(String path, Map<String, dynamic> body) async => Map<String, dynamic>.from(await _run('PATCH', path, body) as Map);
  @override
  Future<Map<String, dynamic>> delete(String path) async => Map<String, dynamic>.from(await _run('DELETE', path, {}) as Map);
  final bytesRoutes = <String, List<int>>{};
  @override
  Future<List<int>> getBytes(String path) async {
    if (offline) throw NetworkException('offline');
    calls.add('GET ${path.split('?').first}');
    return bytesRoutes[path] ?? (throw StateError('no bytes route $path'));
  }

  @override
  Future<List<dynamic>> getList(String path) async => List<dynamic>.from(await _run('GET', path, {}) as List);
}

class FakePhoto implements PhotoCapture {
  FakePhoto({this.cancel = false});
  final bool cancel;
  int taken = 0;
  @override
  Future<CapturedPhoto?> take() async {
    if (cancel) return null;
    taken++;
    return CapturedPhoto('scale$taken.jpg', Uint8List.fromList(png1x1));
  }
}

class FakeOcr implements ScaleOcr {
  FakeOcr(this.texts);
  final List<String?> texts; // one answer per call, null = nothing recognised
  int i = 0;
  @override
  Future<OcrReading?> read(CapturedPhoto p) async {
    final t = i < texts.length ? texts[i] : null;
    i++;
    return t == null ? null : OcrReading(rawText: t, engine: 'fake-ocr', confidence: 0.9);
  }
}

class FakeSpeech implements SpeechService {
  FakeSpeech({this.canInit = true, this.words = ''});
  final bool canInit;
  final String words;
  bool _on = false;
  @override
  Future<bool> initialize({void Function(String error)? onError}) async => canInit;
  @override
  Future<void> start({required void Function(String text, bool isFinal) onResult, String locale = 'ar_IQ'}) async {
    _on = true;
    onResult(words, true);
    _on = false;
  }

  @override
  Future<void> stop() async => _on = false;
  @override
  bool get isListening => _on;
}

class FakeConnectivity implements ConnectivityWatcher {
  final ctrl = StreamController<bool>.broadcast();
  @override
  Stream<bool> get online => ctrl.stream;
}

Services fakeServices({PhotoCapture? photo, ScaleOcr? ocr, SpeechService? speech, FakeConnectivity? net}) =>
    Services(photo: photo ?? FakePhoto(), ocr: ocr ?? FakeOcr([]), speech: speech ?? FakeSpeech(), connectivity: net ?? FakeConnectivity());

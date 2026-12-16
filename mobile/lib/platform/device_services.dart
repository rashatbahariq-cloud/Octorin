import 'dart:async';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:image_picker/image_picker.dart';
import 'package:speech_to_text/speech_to_text.dart';
import 'services.dart';

class CameraPhotoCapture implements PhotoCapture {
  final _picker = ImagePicker();
  @override
  Future<CapturedPhoto?> take() async {
    // the picture is downscaled: scale displays are large and the server keeps the original bytes immutably, so keep the upload small
    final f = await _picker.pickImage(source: ImageSource.camera, maxWidth: 1920, maxHeight: 1920, imageQuality: 85);
    if (f == null) return null;
    return CapturedPhoto(f.path, await f.readAsBytes());
  }
}

class DeviceSpeech implements SpeechService {
  final _stt = SpeechToText();
  @override
  Future<bool> initialize({void Function(String error)? onError}) => _stt.initialize(onError: (e) => onError?.call(e.errorMsg));
  @override
  Future<void> start({required void Function(String text, bool isFinal) onResult, String locale = 'ar_IQ'}) async {
    var id = locale;
    final locales = await _stt.locales();
    // prefer Iraqi Arabic, then any Arabic recogniser the device offers
    if (!locales.any((l) => l.localeId.replaceAll('-', '_') == locale)) {
      final ar = locales.where((l) => l.localeId.startsWith('ar'));
      if (ar.isNotEmpty) id = ar.first.localeId;
    }
    await _stt.listen(
      onResult: (r) => onResult(r.recognizedWords, r.finalResult),
      listenOptions: SpeechListenOptions(localeId: id, partialResults: true, listenMode: ListenMode.dictation, cancelOnError: true),
    );
  }

  @override
  Future<void> stop() => _stt.stop();
  @override
  bool get isListening => _stt.isListening;
}

class PlatformConnectivity implements ConnectivityWatcher {
  @override
  Stream<bool> get online => Connectivity().onConnectivityChanged.map((r) => r.any((x) => x != ConnectivityResult.none));
}

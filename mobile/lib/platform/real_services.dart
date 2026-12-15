import 'dart:async';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:google_mlkit_text_recognition/google_mlkit_text_recognition.dart';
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

/// On-device ML Kit (Latin model). It reads the DIGITS of a scale display; Arabic words are not needed for a weight.
class MlKitScaleOcr implements ScaleOcr {
  @override
  Future<OcrReading?> read(CapturedPhoto photo) async {
    final rec = TextRecognizer(script: TextRecognitionScript.latin);
    try {
      final r = await rec.processImage(InputImage.fromFilePath(photo.path));
      if (r.text.trim().isEmpty) return null;
      final confs = [for (final b in r.blocks) for (final l in b.lines) if (l.confidence != null) l.confidence!];
      final conf = confs.isEmpty ? null : confs.reduce((a, b) => a < b ? a : b); // weakest line: be conservative
      return OcrReading(rawText: r.text, engine: 'mlkit-latin', confidence: conf);
    } finally {
      await rec.close();
    }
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

Services realServices() => Services(photo: CameraPhotoCapture(), ocr: MlKitScaleOcr(), speech: DeviceSpeech(), connectivity: PlatformConnectivity());

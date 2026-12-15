import 'dart:typed_data';

/// Device capabilities behind small interfaces: the real implementations use the phone's camera, ML Kit, the OS speech
/// recogniser and the network state; tests inject fakes. Nothing here decides money or weight — it only produces raw input
/// that the user reviews and the server validates.
class CapturedPhoto {
  CapturedPhoto(this.path, this.bytes);
  final String path;
  final Uint8List bytes;
}

abstract class PhotoCapture {
  /// Opens the camera; null if the user cancelled.
  Future<CapturedPhoto?> take();
}

class OcrReading {
  OcrReading({required this.rawText, required this.engine, this.confidence});
  final String rawText;
  final String engine;
  final double? confidence;
}

abstract class ScaleOcr {
  /// Text read from the scale display; null when nothing was recognised.
  Future<OcrReading?> read(CapturedPhoto photo);
}

abstract class SpeechService {
  /// False when the device has no speech recogniser or the user denied the microphone.
  Future<bool> initialize({void Function(String error)? onError});
  Future<void> start({required void Function(String text, bool isFinal) onResult, String locale = 'ar_IQ'});
  Future<void> stop();
  bool get isListening;
}

abstract class ConnectivityWatcher {
  /// Emits true when at least one network interface is up. (Reachability of OUR server is still proven only by a successful call.)
  Stream<bool> get online;
}

class Services {
  Services({required this.photo, required this.ocr, required this.speech, required this.connectivity});
  final PhotoCapture photo;
  final ScaleOcr ocr;
  final SpeechService speech;
  final ConnectivityWatcher connectivity;
}

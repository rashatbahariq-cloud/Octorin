import 'package:google_mlkit_text_recognition/google_mlkit_text_recognition.dart';
import 'device_services.dart';
import 'services.dart';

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

Services realServices() => Services(photo: CameraPhotoCapture(), ocr: MlKitScaleOcr(), speech: DeviceSpeech(), connectivity: PlatformConnectivity());

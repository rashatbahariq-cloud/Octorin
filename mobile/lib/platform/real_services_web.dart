import 'device_services.dart';
import 'services.dart';

/// The browser has no on-device scale-display reader: the photo is still taken and stored as evidence, and the value is typed
/// by the operator with a reason (the same review rules apply as when OCR finds nothing).
class NoScaleOcr implements ScaleOcr {
  @override
  Future<OcrReading?> read(CapturedPhoto photo) async => null;
}

Services realServices() => Services(photo: CameraPhotoCapture(), ocr: NoScaleOcr(), speech: DeviceSpeech(), connectivity: PlatformConnectivity());

import 'dart:io';
import 'dart:typed_data';
import 'encrypted_store.dart';

/// Phones/desktop: one file, written atomically (temp file + rename) so a crash cannot leave a half-written queue.
class FileByteStorage implements ByteStorage {
  FileByteStorage(this.file);
  final File file;
  @override
  Future<Uint8List?> read() async => await file.exists() ? await file.readAsBytes() : null;
  @override
  Future<void> write(Uint8List bytes) async {
    final tmp = File('${file.path}.tmp');
    await tmp.parent.create(recursive: true);
    await tmp.writeAsBytes(bytes, flush: true);
    await tmp.rename(file.path);
  }
}

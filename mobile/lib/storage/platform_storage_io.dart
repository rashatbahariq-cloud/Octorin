import 'package:path_provider/path_provider.dart';
import 'encrypted_store.dart';
import 'file_byte_storage.dart';
import 'dart:io';

Future<ByteStorage> openByteStorage() async {
  final dir = await getApplicationSupportDirectory();
  return FileByteStorage(File('${dir.path}/octorin.db'));
}

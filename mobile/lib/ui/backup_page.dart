import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:share_plus/share_plus.dart';
import 'common.dart';
import 'online.dart';

typedef FileSharer = Future<void> Function(Uint8List bytes, String filename, String mime);
Future<void> defaultFileSharer(Uint8List bytes, String filename, String mime) async {
  await SharePlus.instance.share(ShareParams(files: [XFile.fromData(bytes, mimeType: mime, name: filename)], fileNameOverrides: [filename], text: filename));
}

/// Owner screen: a full copy of the plant's data to keep outside the system, plus spreadsheet-readable lists.
class BackupPage extends StatefulWidget {
  const BackupPage({super.key, this.sharer = defaultFileSharer});
  final FileSharer sharer;
  @override
  State<BackupPage> createState() => _BackupPageState();
}

class _BackupPageState extends State<BackupPage> {
  bool _busy = false;
  static const _lists = {'sales': 'المبيعات', 'purchases': 'المشتريات', 'customers': 'الزبائن', 'suppliers': 'الموردون', 'items': 'الأصناف', 'journal': 'القيود المحاسبية'};

  String _today() => DateTime.now().toIso8601String().substring(0, 10);

  Future<void> _full() async {
    final app = Scope.of(context);
    setState(() => _busy = true);
    final j = await guarded(context, () => app.api.get('/v1/export'));
    if (!mounted) return;
    setState(() => _busy = false);
    if (j == null) return;
    final bytes = Uint8List.fromList(utf8.encode(const JsonEncoder.withIndent(' ').convert(j)));
    await widget.sharer(bytes, 'octorin-backup-${_today()}.json', 'application/json');
    app.remember('lastBackup', _today());
    if (mounted) setState(() {});
  }

  Future<void> _csv(String entity, String label) async {
    final app = Scope.of(context);
    setState(() => _busy = true);
    final b = await guarded(context, () => app.api.getBytes('/v1/export/$entity'));
    if (!mounted) return;
    setState(() => _busy = false);
    if (b != null) await widget.sharer(Uint8List.fromList(b), '$entity-${_today()}.csv', 'text/csv');
  }

  @override
  Widget build(BuildContext context) {
    final last = Scope.of(context).recall('lastBackup');
    final days = last == null ? null : DateTime.now().difference(DateTime.parse(last)).inDays;
    final stale = days == null || days > 7;
    return Scaffold(
      appBar: AppBar(title: const Text('النسخ الاحتياطي')),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        Card(
          color: stale ? Colors.amber.shade100 : Colors.green.shade50,
          child: ListTile(
            leading: Icon(stale ? Icons.warning_amber : Icons.verified, size: 32),
            title: Text(last == null ? 'لم تؤخذ نسخة من هذا الجهاز بعد' : 'آخر نسخة من هذا الجهاز: $last', style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 17)),
            subtitle: Text(stale ? 'يُنصح بنسخة أسبوعيًا على الأقل، وتُحفظ خارج الهاتف (واتساب لنفسك أو البريد أو Drive).' : 'جيد.'),
          ),
        ),
        const SizedBox(height: 14),
        FilledButton.icon(icon: const Icon(Icons.backup), onPressed: _busy ? null : _full, label: Text(_busy ? '...' : 'نسخة كاملة الآن')),
        const Padding(padding: EdgeInsets.fromLTRB(4, 8, 4, 0), child: Text('ملف واحد فيه كل البيانات (فواتير، مخزون، قيود، زبائن…). يُحفظ بعد الضغط من قائمة المشاركة.', style: TextStyle(fontSize: 15))),
        const Padding(padding: EdgeInsets.fromLTRB(4, 22, 4, 8), child: Text('قوائم تُفتح في Excel', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold))),
        Wrap(spacing: 10, runSpacing: 10, children: [
          for (final e in _lists.entries) OutlinedButton(onPressed: _busy ? null : () => _csv(e.key, e.value), child: Text(e.value, style: const TextStyle(fontSize: 16))),
        ]),
        const Padding(
          padding: EdgeInsets.only(top: 24),
          child: Text('ملاحظة صادقة: النسخة التجريبية المجانية لا تحتفظ بنسخ تلقائية. على الخادم الدائم يُجدوَل نسخ مشفّر ليلي (جُرِّب سكربته محليًا، أما جدولته على الخادم نفسه فلم تُجرَّب بعد). لذلك خذ نسخة بنفسك من هنا بانتظام، ولا تُدخل بيانات المعمل الحقيقية في النسخة التجريبية.', style: TextStyle(fontSize: 14)),
        ),
      ]),
    );
  }
}

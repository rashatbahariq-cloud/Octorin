import 'package:flutter/material.dart';
import '../core/api_client.dart';
import 'common.dart';

/// Review-before-save voice/text entry. Parsing happens on the server (deterministic rules, no AI arithmetic); nothing is booked until
/// the user approves. Speech-to-text on the device is NOT wired in this build: the transcript is typed or pasted.
class VoicePage extends StatefulWidget {
  const VoicePage({super.key});
  @override
  State<VoicePage> createState() => _VoicePageState();
}

class _VoicePageState extends State<VoicePage> {
  final _text = TextEditingController();
  Map<String, dynamic>? _draft;
  final _ov = <String, String>{};
  String? _msg;
  bool _busy = false, _error = false;

  Future<void> _run(Future<void> Function() f) async {
    setState(() {
      _busy = true;
      _msg = null;
    });
    try {
      await f();
    } on NetworkException {
      _msg = 'لا يوجد اتصال. الإدخال الصوتي يحتاج الخادم؛ استخدم النماذج العادية دون اتصال.';
      _error = true;
    } on ApiException catch (e) {
      _msg = e.message;
      _error = true;
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    final missing = [for (final m in (_draft?['missing'] as List? ?? [])) '$m'].where((m) => (_ov[m] ?? '').isEmpty).toList();
    List<Map<String, dynamic>> rowsFor(String f) => switch (f) { 'customerId' => app.db.list('customers'), 'supplierId' => app.db.list('suppliers'), 'cashboxId' => app.db.list('cashboxes'), 'warehouseId' => app.db.list('warehouses'), _ => [] };
    const labels = {'customerId': 'الزبون', 'supplierId': 'المورد', 'cashboxId': 'الصندوق', 'warehouseId': 'المخزن'};
    return Scaffold(
      appBar: AppBar(title: const Text('إدخال صوتي/نصي')),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        const Text('اكتب أو الصق ما قيل، مثال: «صرفنا اليوم خمسة وسبعين ألف دينار وقود للمولدة». لا يُحفظ شيء قبل اعتمادك.'),
        TextField(controller: _text, maxLines: 3, decoration: const InputDecoration(labelText: 'النص')),
        const SizedBox(height: 8),
        FilledButton(
          onPressed: _busy || _text.text.trim().length < 3 ? null : () => _run(() async {
                _ov.clear();
                _draft = await app.api.post('/v1/voice/parse', {'transcript': _text.text.trim(), 'sttEngine': 'typed'});
                _error = false;
              }),
          child: const Text('تحليل'),
        ),
        if (_msg != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_msg!, style: TextStyle(color: _error ? Theme.of(context).colorScheme.error : Colors.green.shade800))),
        if (_draft != null) ...[
          const Divider(height: 32),
          Text('المسودة: ${_draft!['intent']}', style: Theme.of(context).textTheme.titleMedium),
          for (final e in (_draft!['fields'] as Map).entries.where((e) => !'${e.key}'.endsWith('Id') && e.key != 'qtyKg')) Text('${e.key}: ${e.value}'),
          if ((_draft!['arithmetic'] as Map).isNotEmpty) Text('الحساب: ${(_draft!['arithmetic'] as Map).entries.map((e) => '${e.key}=${e.value}').join(' • ')}'),
          for (final w in (_draft!['warnings'] as List)) Text('⚠ $w', style: TextStyle(color: Theme.of(context).colorScheme.error)),
          for (final q in (_draft!['questions'] as List)) Text('❓ $q'),
          for (final f in [for (final m in (_draft!['missing'] as List)) '$m'].where(labels.containsKey))
            MasterDropdown(label: labels[f]!, rows: rowsFor(f), value: _ov[f], onChanged: (v) => setState(() => _ov[f] = v ?? '')),
          const SizedBox(height: 8),
          Row(children: [
            FilledButton(
              onPressed: _busy || _draft!['intent'] == 'unknown' || missing.isNotEmpty ? null : () => _run(() async {
                    await app.api.post('/v1/voice/${_draft!['id']}/confirm', {'approved': true, 'overrides': _ov});
                    _draft = null;
                    _text.clear();
                    _msg = 'تم الحفظ بعد اعتمادك';
                    _error = false;
                  }),
              child: const Text('اعتماد وحفظ'),
            ),
            const SizedBox(width: 8),
            OutlinedButton(
              onPressed: _busy ? null : () => _run(() async {
                    await app.api.post('/v1/voice/${_draft!['id']}/discard', {});
                    _draft = null;
                  }),
              child: const Text('إلغاء المسودة'),
            ),
          ]),
          if (missing.isNotEmpty) Text('أكمل الحقول الناقصة: ${missing.join('، ')}'),
        ],
      ]),
    );
  }
}

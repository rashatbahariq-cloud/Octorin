import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'common.dart';
import 'forms.dart';
import 'online.dart' show snack;

/// Mirrors the server's reading of a scale display text (largest number on screen; "طن"/"t" means tonnes).
/// Used ONLY to decide locally whether the operator changed the OCR value (which then needs a reason).
/// The server re-parses the raw text itself and stays the authority.
double? parseScaleText(String raw) {
  const ar = '٠١٢٣٤٥٦٧٨٩', fa = '۰۱۲۳۴۵۶۷۸۹';
  var t = raw.split('').map((c) {
    final i = ar.contains(c) ? ar.indexOf(c) : fa.indexOf(c);
    return i >= 0 ? '$i' : c;
  }).join();
  t = t.replaceAll('٫', '.').replaceAll(RegExp('[٬،]'), ',');
  t = t.replaceAllMapped(RegExp(r'[Oo](?=\d)|(?<=\d)[Oo]'), (_) => '0');
  final ton = RegExp(r'\b(t|ton|tons|tonne)\b|طن', caseSensitive: false).hasMatch(t);
  t = t.replaceAllMapped(RegExp(r'(?<=\d) (?=\d)'), (_) => '').replaceAllMapped(RegExp(r'(?<=\d) ?\. ?(?=\d)'), (_) => '.');
  final nums = RegExp(r'\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?').allMatches(t).map((m) => double.parse(m.group(0)!.replaceAll(',', ''))).toList();
  if (nums.isEmpty) return null;
  final v = nums.reduce((a, b) => b > a ? b : a);
  return ton ? v * 1000 : v;
}

class _Reading {
  Uint8List? bytes;
  String? rawText, engine;
  double? confidence;
  final value = TextEditingController();
  final reason = TextEditingController();
  double? get ocrValue => rawText == null ? null : parseScaleText(rawText!);
  double? get typed => double.tryParse(parseAmount(value.text) ?? '');
  bool get needsReason => typed == null || ocrValue == null || typed != ocrValue;
}

/// A whole weighing recorded WITHOUT a connection: both scale photos, the operator-reviewed values and (optionally) the approval request
/// are saved on the device and sent as ONE operation when the network returns. The server recomputes gross/tare/net and applies the same
/// rules as an online weighing; if the user may not approve, the ticket waits for a supervisor.
class OfflineWeightPage extends StatefulWidget {
  const OfflineWeightPage({super.key});
  @override
  State<OfflineWeightPage> createState() => _OfflineWeightPageState();
}

class _OfflineWeightPageState extends State<OfflineWeightPage> with SaveToQueue {
  final _form = GlobalKey<FormState>();
  final _plate = TextEditingController(), _driver = TextEditingController(), _dedPct = TextEditingController(), _dedReason = TextEditingController();
  String _op = 'purchase', _first = 'gross';
  String? _party;
  bool _approve = false, _busy = false;
  final _r = {'first': _Reading(), 'second': _Reading()};
  static const _opAr = {'purchase': 'شراء', 'sale': 'بيع', 'transfer': 'تحويل', 'production': 'إنتاج', 'other': 'أخرى'};

  Future<void> _capture(String stage) async {
    final svc = Scope.of(context).services;
    if (svc == null) return snack(context, 'الكاميرا غير متاحة على هذا الجهاز');
    setState(() => _busy = true);
    try {
      final photo = await svc.photo.take();
      if (photo == null) return;
      final r = _r[stage]!;
      r.bytes = photo.bytes;
      r.rawText = null;
      r.engine = null;
      r.confidence = null;
      try {
        final o = await svc.ocr.read(photo);
        if (o != null) {
          r.rawText = o.rawText.length > 500 ? o.rawText.substring(0, 500) : o.rawText;
          r.engine = o.engine;
          r.confidence = o.confidence;
          final v = parseScaleText(o.rawText);
          if (v != null) r.value.text = v == v.roundToDouble() ? v.toStringAsFixed(0) : '$v';
        }
      } catch (_) {/* OCR is only a convenience; the value can be typed with a reason */}
      if (mounted) setState(() {});
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  String? _problem() {
    for (final e in _r.entries) {
      final r = _r[e.key]!;
      final name = e.key == 'first' ? 'الأولى' : 'الثانية';
      if (r.bytes == null) return 'صوّر شاشة الميزان للقراءة $name';
      final v = r.typed;
      if (v == null || v <= 0) return 'أدخل وزناً صحيحاً للقراءة $name';
      if (r.needsReason && r.reason.text.trim().length < 3) return r.ocrValue == null ? 'اذكر سبب الإدخال اليدوي للقراءة $name' : 'اذكر سبب تعديل القراءة $name';
    }
    final d = double.tryParse(parseAmount(_dedPct.text) ?? '');
    if (_approve && _dedPct.text.trim().isNotEmpty && (d == null || d < 0 || d >= 100)) return 'نسبة الخصم بين 0 و 100';
    if (_approve && (d ?? 0) > 0 && _dedReason.text.trim().length < 3) return 'اذكر سبب الخصم';
    return null;
  }

  Future<void> _save() async {
    if (!_form.currentState!.validate()) return;
    final p = _problem();
    if (p != null) return snack(context, p);
    final partyKind = _op == 'purchase' ? 'supplier' : _op == 'sale' ? 'customer' : null;
    final d = double.tryParse(parseAmount(_dedPct.text) ?? '') ?? 0;
    await saveOp('weight.record', {
      'operationType': _op, 'vehiclePlate': _plate.text.trim(), if (_driver.text.trim().isNotEmpty) 'driverName': _driver.text.trim(), 'firstKind': _first,
      if (partyKind != null && _party != null) ...{'partyType': partyKind, 'partyId': _party},
      'readings': [
        for (final s in ['first', 'second'])
          {
            'stage': s, 'imageBase64': base64Encode(_r[s]!.bytes!), 'filename': 'scale-$s.jpg',
            if (_r[s]!.rawText != null) 'ocr': {'engine': _r[s]!.engine ?? 'device-ocr', 'rawText': _r[s]!.rawText, if (_r[s]!.confidence != null) 'confidence': _r[s]!.confidence},
            'approvedValueKg': parseAmount(_r[s]!.value.text),
            if (_r[s]!.needsReason) 'reason': _r[s]!.reason.text.trim(),
          },
      ],
      if (_approve) 'approve': true,
      if (_approve && d > 0) ...{'deductionPct': parseAmount(_dedPct.text), 'deductionReason': _dedReason.text.trim()},
    });
  }

  Widget _reading(String stage, String title) {
    final r = _r[stage]!;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(title, style: Theme.of(context).textTheme.titleSmall),
          if (r.bytes != null) Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: ClipRRect(borderRadius: BorderRadius.circular(8), child: Image.memory(r.bytes!, height: 120, fit: BoxFit.cover))),
          if (r.rawText != null) Text('النص المقروء: ${r.rawText}', textDirection: TextDirection.ltr),
          OutlinedButton.icon(onPressed: _busy ? null : () => _capture(stage), icon: const Icon(Icons.camera_alt), label: Text(r.bytes == null ? 'تصوير شاشة الميزان' : 'إعادة التصوير')),
          TextField(controller: r.value, keyboardType: const TextInputType.numberWithOptions(decimal: true), decoration: const InputDecoration(labelText: 'الوزن (كغم)'), onChanged: (_) => setState(() {})),
          if (r.bytes != null && r.needsReason) TextField(controller: r.reason, decoration: InputDecoration(labelText: r.ocrValue == null ? 'سبب الإدخال اليدوي' : 'سبب التعديل')),
        ]),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    final partyKind = _op == 'purchase' ? 'suppliers' : _op == 'sale' ? 'customers' : null;
    final first = _first == 'gross' ? 'القراءة الأولى — قائم (محمّلة)' : 'القراءة الأولى — فارغ';
    final second = _first == 'gross' ? 'القراءة الثانية — فارغ' : 'القراءة الثانية — قائم (محمّلة)';
    return Scaffold(
      appBar: AppBar(title: const Text('وزنة دون اتصال')),
      body: Form(
        key: _form,
        child: ListView(padding: const EdgeInsets.all(16), children: [
          const Card(child: Padding(padding: EdgeInsets.all(12), child: Text('تُحفظ الصور والقراءات على الجهاز وتُرسل تلقائياً عند توفر الاتصال. الخادم هو من يحسب الصافي ويعتمد التذكرة.'))),
          DropdownButtonFormField<String>(
            initialValue: _op,
            decoration: const InputDecoration(labelText: 'نوع العملية'),
            items: [for (final e in _opAr.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
            onChanged: (v) => setState(() {
              _op = v!;
              _party = null;
            }),
          ),
          TextFormField(controller: _plate, decoration: const InputDecoration(labelText: 'رقم السيارة'), validator: (v) => (v ?? '').trim().isEmpty ? 'مطلوب' : null),
          TextFormField(controller: _driver, decoration: const InputDecoration(labelText: 'اسم السائق (اختياري)')),
          if (partyKind != null) MasterDropdown(label: partyKind == 'suppliers' ? 'المورد' : 'الزبون', rows: app.db.list(partyKind), value: _party, optional: true, autoSelect: false, onChanged: (v) => _party = v),
          DropdownButtonFormField<String>(
            initialValue: _first,
            decoration: const InputDecoration(labelText: 'ما القراءة الأولى؟'),
            items: const [DropdownMenuItem(value: 'gross', child: Text('قائم (محمّلة)')), DropdownMenuItem(value: 'tare', child: Text('فارغ'))],
            onChanged: (v) => setState(() => _first = v!),
          ),
          _reading('first', first),
          _reading('second', second),
          SwitchListTile(title: const Text('طلب اعتماد التذكرة عند الإرسال'), subtitle: const Text('إن لم تكن لديك صلاحية الاعتماد تبقى بانتظار المشرف'), value: _approve, onChanged: (v) => setState(() => _approve = v)),
          if (_approve) ...[
            TextField(controller: _dedPct, keyboardType: const TextInputType.numberWithOptions(decimal: true), decoration: const InputDecoration(labelText: 'نسبة الخصم ٪ (اختياري — مثلاً 5 للبيع)')),
            TextField(controller: _dedReason, decoration: const InputDecoration(labelText: 'سبب الخصم')),
          ],
          const SizedBox(height: 16),
          FilledButton(onPressed: _busy ? null : _save, child: const Text('حفظ على الجهاز')),
        ]),
      ),
    );
  }
}

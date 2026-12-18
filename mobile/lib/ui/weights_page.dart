import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:uuid/uuid.dart';
import 'common.dart';
import 'online.dart';
import 'ops_pages.dart';
import 'sales_page.dart' show defaultPdfSharer, PdfSharer;

const _opAr = {'purchase': 'شراء', 'sale': 'بيع', 'transfer': 'تحويل', 'production': 'إنتاج', 'other': 'أخرى'};

String _kg(Object? v) => v == null ? '—' : fmt(double.parse('$v'));

class WeightsPage extends StatelessWidget {
  const WeightsPage({super.key});
  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('تذاكر الوزن')),
      floatingActionButton: FloatingActionButton.extended(
        icon: const Icon(Icons.add),
        label: const Text('وزنة جديدة'),
        onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const NewWeightPage())),
      ),
      body: RemoteList(
        load: () => app.api.getList('/v1/weights'),
        empty: 'لا توجد تذاكر وزن',
        itemBuilder: (c, w, reload) => ListTile(
          leading: const Icon(Icons.scale),
          title: Text('${w['number']} — ${w['vehicle_plate']}'),
          subtitle: Text('${_opAr[w['operation_type']] ?? w['operation_type']} • ${st(w['status'])}${w['net_kg'] != null ? ' • الصافي ${_kg(w['net_kg'])} كغم' : ''}'),
          onTap: () async {
            await Navigator.of(c).push(MaterialPageRoute(builder: (_) => WeightDetailPage(id: w['id'] as String)));
            reload();
          },
        ),
      ),
    );
  }
}

class NewWeightPage extends StatefulWidget {
  const NewWeightPage({super.key});
  @override
  State<NewWeightPage> createState() => _NewWeightPageState();
}

class _NewWeightPageState extends State<NewWeightPage> {
  final _form = GlobalKey<FormState>();
  final _plate = TextEditingController(), _driver = TextEditingController();
  String _op = 'purchase', _first = 'gross';
  String? _party;
  final _clientUuid = const Uuid().v4(); // a retry after a lost response returns the same ticket
  bool _busy = false;

  @override
  Widget build(BuildContext context) {
    final app = Scope.of(context);
    final partyKind = _op == 'purchase' ? 'suppliers' : _op == 'sale' ? 'customers' : null;
    return Scaffold(
      appBar: AppBar(title: const Text('وزنة جديدة')),
      body: Form(
        key: _form,
        child: ListView(padding: const EdgeInsets.all(16), children: [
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
          DropdownButtonFormField<String>(
            initialValue: _first,
            decoration: const InputDecoration(labelText: 'القراءة الأولى'),
            items: const [DropdownMenuItem(value: 'gross', child: Text('قائم (محمّلة)')), DropdownMenuItem(value: 'tare', child: Text('فارغ'))],
            onChanged: (v) => _first = v!,
          ),
          if (partyKind != null)
            MasterDropdown(label: partyKind == 'suppliers' ? 'المورد' : 'الزبون', rows: app.db.list(partyKind), value: _party, optional: true, autoSelect: false, onChanged: (v) => _party = v),
          const SizedBox(height: 16),
          FilledButton(
            onPressed: _busy
                ? null
                : () async {
                    if (!_form.currentState!.validate()) return;
                    setState(() => _busy = true);
                    final nav = Navigator.of(context);
                    final w = await guarded(context, () => app.api.post('/v1/weights', {
                          'operationType': _op, 'vehiclePlate': _plate.text.trim(), if (_driver.text.trim().isNotEmpty) 'driverName': _driver.text.trim(),
                          'firstKind': _first, if (partyKind != null && _party != null) ...{'partyType': partyKind == 'suppliers' ? 'supplier' : 'customer', 'partyId': _party},
                          'clientUuid': _clientUuid,
                        }));
                    if (!mounted) return;
                    setState(() => _busy = false);
                    if (w != null) {
                      await nav.pushReplacement(MaterialPageRoute(builder: (_) => WeightDetailPage(id: w['id'] as String)));
                    }
                  },
            child: Text(_busy ? '...' : 'بدء الوزنة'),
          ),
        ]),
      ),
    );
  }
}

/// One weighing ticket: photograph the scale display (stage by stage), the phone reads the digits (ML Kit), the OPERATOR reviews
/// every reading, and only then can the ticket be approved. Gross/tare/net are computed by the SERVER.
class WeightDetailPage extends StatefulWidget {
  const WeightDetailPage({super.key, required this.id, this.sharer = defaultPdfSharer});
  final String id;
  final PdfSharer sharer;
  @override
  State<WeightDetailPage> createState() => _WeightDetailPageState();
}

class _WeightDetailPageState extends State<WeightDetailPage> {
  Map<String, dynamic>? _w;
  String? _err;
  bool _busy = false;
  final _photos = <String, Uint8List>{}; // stage -> the picture taken in this session (shown beside the review form)

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  Future<void> _load() async {
    final app = Scope.of(context);
    final w = await guarded(context, () => app.api.get('/v1/weights/${widget.id}'));
    if (!mounted) return;
    setState(() {
      _w = w ?? _w;
      _err = w == null && _w == null ? 'تعذر تحميل التذكرة' : null;
    });
  }

  List<Map<String, dynamic>> get _readings => [for (final r in (_w?['readings'] as List? ?? [])) Map<String, dynamic>.from(r as Map)];
  Map<String, dynamic>? _reading(String stage) => _readings.cast<Map<String, dynamic>?>().firstWhere((r) => r!['stage'] == stage, orElse: () => null);

  Future<void> _capture(String stage) async {
    final app = Scope.of(context);
    final svc = app.services;
    if (svc == null) return snack(context, 'الكاميرا غير متاحة على هذا الجهاز');
    setState(() => _busy = true);
    try {
      final photo = await svc.photo.take();
      if (photo == null) return;
      _photos[stage] = photo.bytes;
      if (!mounted) return;
      OcrReadingResult? ocr;
      try {
        final r = await svc.ocr.read(photo);
        if (r != null) ocr = OcrReadingResult(r.engine, r.rawText, r.confidence);
      } catch (_) {/* OCR is a convenience; the operator can still type the value after the photo is stored */}
      if (!mounted) return;
      final sent = await guarded(context, () => app.api.post('/v1/weights/${widget.id}/readings', {
            'stage': stage, 'imageBase64': base64Encode(photo.bytes), 'filename': 'scale-$stage.jpg',
            if (ocr != null) 'ocr': {'engine': ocr.engine, 'rawText': ocr.rawText.length > 500 ? ocr.rawText.substring(0, 500) : ocr.rawText, if (ocr.confidence != null) 'confidence': ocr.confidence},
          }), ok: ocr == null ? 'حُفظت الصورة — لم تُقرأ الأرقام، أدخل القيمة يدوياً' : 'حُفظت الصورة وقُرئت الأرقام — راجعها');
      if (sent != null) await _load();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _review(String stage) async {
    final r = _reading(stage)!;
    final res = await showDialog<Map<String, String>>(context: context, builder: (_) => _ReviewDialog(stage: stage, reading: r, photo: _photos[stage]));
    if (res == null || !mounted) return;
    final app = Scope.of(context);
    final ok = await guarded(context, () => app.api.post('/v1/weights/${widget.id}/readings/$stage/review', {'approvedValueKg': res['value'], if ((res['reason'] ?? '').isNotEmpty) 'reason': res['reason']}), ok: 'اعتُمدت القراءة');
    if (ok != null) await _load();
  }

  Future<void> _approve() async {
    final app = Scope.of(context);
    final sp = _w?['suggested_deduction_pct']?.toString();
    final q = await askDeduction(context, suggestedPct: (sp == null || double.tryParse(sp) == 0) ? null : sp);
    if (q == null || !mounted) return;
    final ok = await guarded(context, () => app.api.post('/v1/weights/${widget.id}/approve', q), ok: 'اعتُمدت التذكرة — الصافي محسوب من الخادم');
    if (ok != null) await _load();
  }

  @override
  Widget build(BuildContext context) {
    final w = _w;
    return Scaffold(
      appBar: AppBar(title: Text(w == null ? 'تذكرة وزن' : '${w['number']}')),
      body: w == null
          ? Center(child: _err == null ? const CircularProgressIndicator() : Column(mainAxisSize: MainAxisSize.min, children: [Text(_err!), TextButton(onPressed: _load, child: const Text('إعادة المحاولة'))]))
          : ListView(padding: const EdgeInsets.all(16), children: [
              Text('${w['vehicle_plate']} — ${_opAr[w['operation_type']] ?? ''}', style: Theme.of(context).textTheme.titleMedium),
              Text('الحالة: ${st(w['status'])}'),
              const SizedBox(height: 8),
              if (w['status'] == 'approved')
                Card(
                  color: Colors.green.shade50,
                  child: Padding(padding: const EdgeInsets.all(12), child: Text('قائم: ${_kg(w['gross_kg'])} كغم\nفارغ: ${_kg(w['tare_kg'])} كغم\nالصافي: ${_kg(w['net_kg'])} كغم${double.parse('${w['deduction_pct'] ?? 0}') > 0 ? '\nخصم جودة ${w['deduction_pct']}٪ (${w['deduction_reason']})\nالمحاسب عليه: ${_kg(w['payable_kg'])} كغم' : ''}')),
                ),
              if (w['status'] == 'approved')
                OutlinedButton.icon(
                  icon: const Icon(Icons.print),
                  label: const Text('طباعة / مشاركة التذكرة (80 ملم)'),
                  onPressed: () async {
                    final app = Scope.of(context);
                    final b = await guarded(context, () => app.api.getBytes('/v1/weights/${widget.id}/ticket'));
                    if (b != null) await widget.sharer(Uint8List.fromList(b), '${w['number']}.pdf');
                  },
                ),
              for (final stage in ['first', 'second']) _stageCard(w, stage),
              if (_readings.length == 2 && _readings.every((r) => r['approved_value_kg'] != null) && !['approved', 'voided'].contains(w['status']))
                FilledButton(onPressed: _busy ? null : _approve, child: const Text('اعتماد التذكرة')),
            ]),
    );
  }

  Widget _stageCard(Map<String, dynamic> w, String stage) {
    final r = _reading(stage);
    final kind = stage == 'first' ? w['first_kind'] : (w['first_kind'] == 'gross' ? 'tare' : 'gross');
    final title = '${stage == 'first' ? 'القراءة الأولى' : 'القراءة الثانية'} (${kind == 'gross' ? 'قائم' : 'فارغ'})';
    final locked = ['approved', 'voided'].contains(w['status']);
    final canCapture = r == null && !locked && (stage == 'first' || _reading('first') != null);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(title, style: Theme.of(context).textTheme.titleSmall),
          if (r == null) Text(canCapture ? 'لم تُصوَّر بعد' : 'بانتظار القراءة الأولى'),
          if (r != null) ...[
            Text('قراءة OCR: ${_kg(r['ocr_value_kg'])}${r['ocr_confidence'] != null ? ' (ثقة ${(double.parse('${r['ocr_confidence']}') * 100).round()}٪)' : ''}'),
            if (r['approved_value_kg'] != null) Text('المعتمد: ${_kg(r['approved_value_kg'])} كغم${r['override_reason'] != null ? ' — تعديل: ${r['override_reason']}' : ''}', style: const TextStyle(fontWeight: FontWeight.bold)),
            if (r['approved_value_kg'] == null && !locked) FilledButton.tonal(onPressed: () => _review(stage), child: const Text('مراجعة واعتماد القراءة')),
          ],
          if (canCapture) FilledButton.icon(icon: const Icon(Icons.photo_camera), onPressed: _busy ? null : () => _capture(stage), label: Text(_busy ? '...' : 'تصوير شاشة الميزان')),
        ]),
      ),
    );
  }
}

class OcrReadingResult {
  OcrReadingResult(this.engine, this.rawText, this.confidence);
  final String engine, rawText;
  final double? confidence;
}

String _plain(double v) => v % 1 == 0 ? v.toInt().toString() : v.toString();

class _ReviewDialog extends StatefulWidget {
  const _ReviewDialog({required this.stage, required this.reading, this.photo});
  final String stage;
  final Map<String, dynamic> reading;
  final Uint8List? photo;
  @override
  State<_ReviewDialog> createState() => _ReviewDialogState();
}

class _ReviewDialogState extends State<_ReviewDialog> {
  late final _value = TextEditingController(text: widget.reading['ocr_value_kg'] == null ? '' : _plain(double.parse('${widget.reading['ocr_value_kg']}')));
  final _reason = TextEditingController();
  String? _err;

  @override
  Widget build(BuildContext context) {
    final ocr = widget.reading['ocr_value_kg'] == null ? null : double.parse('${widget.reading['ocr_value_kg']}');
    final typed = double.tryParse(parseAmount(_value.text) ?? '');
    final differs = ocr == null || typed != ocr;
    return AlertDialog(
      title: const Text('مراجعة القراءة'),
      content: SingleChildScrollView(
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (widget.photo != null) ClipRRect(borderRadius: BorderRadius.circular(8), child: Image.memory(widget.photo!, height: 160, fit: BoxFit.cover)),
          if (widget.reading['ocr_raw_text'] != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text('النص المقروء: ${widget.reading['ocr_raw_text']}', textDirection: TextDirection.ltr)),
          TextField(controller: _value, keyboardType: const TextInputType.numberWithOptions(decimal: true), decoration: const InputDecoration(labelText: 'الوزن (كغم)'), onChanged: (_) => setState(() => _err = null)),
          if (differs) TextField(controller: _reason, decoration: InputDecoration(labelText: ocr == null ? 'سبب الإدخال اليدوي' : 'سبب التعديل')),
          if (_err != null) Text(_err!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
        ]),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('إلغاء')),
        FilledButton(
          onPressed: () {
            final v = parseAmount(_value.text);
            if (v == null) return setState(() => _err = 'أدخل وزناً صحيحاً');
            if (differs && _reason.text.trim().length < 3) return setState(() => _err = 'اذكر السبب');
            Navigator.pop(context, {'value': v, 'reason': differs ? _reason.text.trim() : ''});
          },
          child: const Text('اعتماد القراءة'),
        ),
      ],
    );
  }
}

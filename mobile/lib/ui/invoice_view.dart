import 'dart:typed_data';
import 'dart:ui' as ui;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';
import 'common.dart';

class InvoiceLine {
  InvoiceLine(this.name, this.qty, this.price, {this.unit = ''});
  final String name;
  final double qty, price;
  final String unit;
  double get total => qty * price;
}

/// Everything printed on an invoice. The totals are computed from the lines here only as a preview of what the server will post;
/// an invoice that came from the server shows the server's figures (`serverTotal`).
class InvoiceData {
  InvoiceData({required this.business, required this.lines, this.number, this.date, this.customer, this.customerPhone, this.paid = 0, this.serverTotal, this.currency = 'د.ع', this.onDeviceOnly = false});
  final String business;
  final String? number, date, customer, customerPhone;
  final List<InvoiceLine> lines;
  final double paid;
  final double? serverTotal;
  final String currency;
  /// Saved on the phone and not yet sent: it has no official number until it reaches the server.
  final bool onDeviceOnly;
  double get total => serverTotal ?? lines.fold(0.0, (a, l) => a + l.total);
  double get remaining => (total - paid) < 0 ? 0 : total - paid;

  /// Short text for WhatsApp / SMS.
  String message() {
    final b = StringBuffer()
      ..writeln('*$business*')
      ..writeln(number == null ? 'فاتورة بيع' : 'فاتورة بيع رقم $number')
      ..writeln(date == null ? '' : 'التاريخ: $date');
    if (customer != null) b.writeln('الزبون: $customer');
    b.writeln('');
    for (final l in lines) {
      b.writeln('• ${l.name}: ${fmt(l.qty)}${l.unit.isEmpty ? '' : ' ${l.unit}'} × ${fmt(l.price)} = ${fmt(l.total)}');
    }
    b
      ..writeln('')
      ..writeln('الإجمالي: ${fmt(total)} $currency');
    if (paid > 0) b.writeln('المدفوع: ${fmt(paid)} $currency');
    if (remaining > 0) b.writeln('المتبقي: ${fmt(remaining)} $currency');
    b.write('شكرًا لتعاملكم معنا');
    return b.toString();
  }
}

/// Iraqi numbers are typed as 07xx…; WhatsApp links need the country code and digits only.
String? whatsappNumber(String? raw) {
  if (raw == null) return null;
  const ar = '٠١٢٣٤٥٦٧٨٩';
  var s = raw;
  for (var i = 0; i < 10; i++) {
    s = s.replaceAll(ar[i], '$i');
  }
  s = s.replaceAll(RegExp(r'[^0-9]'), '');
  if (s.startsWith('00')) s = s.substring(2);
  if (s.startsWith('0')) s = '964${s.substring(1)}';
  return s.length < 10 ? null : s;
}

Uri whatsappUri(String? phone, String text) => Uri.parse('https://wa.me/${whatsappNumber(phone) ?? ''}?text=${Uri.encodeComponent(text)}');

typedef UrlOpener = Future<bool> Function(Uri uri);
Future<bool> defaultUrlOpener(Uri uri) => launchUrl(uri, mode: LaunchMode.externalApplication);
typedef PdfAction = Future<void> Function(Uint8List bytes, String filename);
Future<void> defaultPdfPrinter(Uint8List bytes, String filename) async => Printing.layoutPdf(name: filename, onLayout: (_) async => bytes);
Future<void> defaultPdfShare(Uint8List bytes, String filename) async {
  await SharePlus.instance.share(ShareParams(files: [XFile.fromData(bytes, mimeType: 'application/pdf', name: filename)], fileNameOverrides: [filename], text: filename));
}

/// The invoice as the customer sees it. Drawn with Flutter widgets so Arabic letters join correctly everywhere; the PDF is a picture of this sheet.
class InvoiceSheet extends StatelessWidget {
  const InvoiceSheet({super.key, required this.data});
  final InvoiceData data;
  @override
  Widget build(BuildContext context) {
    const ink = Color(0xFF1B1B1B);
    TextStyle t(double s, {bool b = false}) => TextStyle(fontSize: s, color: ink, fontWeight: b ? FontWeight.bold : FontWeight.normal);
    Widget cell(String x, {int flex = 1, bool b = false, TextAlign a = TextAlign.center}) => Expanded(flex: flex, child: Padding(padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 4), child: Text(x, textAlign: a, style: t(15, b: b))));
    return Directionality(
      textDirection: TextDirection.rtl,
      child: Container(
        color: Colors.white,
        padding: const EdgeInsets.all(24),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
          Text(data.business, textAlign: TextAlign.center, style: t(26, b: true)),
          const SizedBox(height: 4),
          Text(data.onDeviceOnly ? 'فاتورة بيع (مسودة على الجهاز — بلا رقم رسمي بعد)' : 'فاتورة بيع', textAlign: TextAlign.center, style: t(18)),
          const Divider(thickness: 2, height: 24, color: ink),
          Row(children: [
            Expanded(child: Text('رقم الفاتورة: ${data.number ?? '—'}', style: t(15))),
            Text('التاريخ: ${data.date ?? ''}', style: t(15)),
          ]),
          if (data.customer != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text('الزبون: ${data.customer}', style: t(16, b: true))),
          const SizedBox(height: 12),
          Container(color: const Color(0xFFE8EEF1), child: Row(children: [cell('الصنف', flex: 4, b: true, a: TextAlign.start), cell('الكمية', flex: 2, b: true), cell('السعر', flex: 2, b: true), cell('المبلغ', flex: 3, b: true)])),
          for (final l in data.lines)
            Container(
              decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: Color(0xFFCCCCCC)))),
              child: Row(children: [cell(l.name, flex: 4, a: TextAlign.start), cell('${fmt(l.qty)}${l.unit.isEmpty ? '' : ' ${l.unit}'}', flex: 2), cell(fmt(l.price), flex: 2), cell(fmt(l.total), flex: 3)]),
            ),
          const SizedBox(height: 14),
          Row(children: [Expanded(child: Text('الإجمالي', style: t(20, b: true))), Text('${fmt(data.total)} ${data.currency}', style: t(22, b: true))]),
          if (data.paid > 0) Row(children: [Expanded(child: Text('المدفوع', style: t(16))), Text('${fmt(data.paid)} ${data.currency}', style: t(16))]),
          if (data.remaining > 0) Row(children: [Expanded(child: Text('المتبقي', style: t(16, b: true))), Text('${fmt(data.remaining)} ${data.currency}', style: t(16, b: true))]),
          const SizedBox(height: 18),
          Text('شكرًا لتعاملكم معنا', textAlign: TextAlign.center, style: t(14)),
        ]),
      ),
    );
  }
}

/// A4 PDF whose page is a picture of the sheet (so the Arabic text is exactly what is on the screen).
Future<Uint8List> renderInvoicePdf(GlobalKey boundaryKey) async {
  final boundary = boundaryKey.currentContext!.findRenderObject() as RenderRepaintBoundary;
  final image = await boundary.toImage(pixelRatio: 3);
  final png = (await image.toByteData(format: ui.ImageByteFormat.png))!.buffer.asUint8List();
  final doc = pw.Document();
  final img = pw.MemoryImage(png);
  doc.addPage(pw.Page(pageFormat: PdfPageFormat.a4, margin: const pw.EdgeInsets.all(24), build: (_) => pw.Align(alignment: pw.Alignment.topCenter, child: pw.Image(img, fit: pw.BoxFit.fitWidth))));
  return doc.save();
}

class InvoicePage extends StatefulWidget {
  const InvoicePage({super.key, required this.data, this.printer = defaultPdfPrinter, this.sharer = defaultPdfShare, this.opener = defaultUrlOpener});
  final InvoiceData data;
  final PdfAction printer, sharer;
  final UrlOpener opener;
  @override
  State<InvoicePage> createState() => _InvoicePageState();
}

class _InvoicePageState extends State<InvoicePage> {
  final _key = GlobalKey();
  late final _phone = TextEditingController(text: widget.data.customerPhone ?? '');
  bool _busy = false;

  String get _file => '${widget.data.number ?? 'فاتورة'}.pdf';

  Future<void> _pdf(PdfAction action) async {
    setState(() => _busy = true);
    try {
      await action(await renderInvoicePdf(_key), _file);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('تعذّر تجهيز الملف: $e')));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _whatsapp() async {
    final uri = whatsappUri(_phone.text, widget.data.message());
    final ok = await widget.opener(uri);
    if (!ok && mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('تعذّر فتح واتساب على هذا الجهاز')));
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('الفاتورة')),
        body: ListView(padding: const EdgeInsets.all(12), children: [
          if (widget.data.onDeviceOnly) Card(color: Colors.amber.shade100, child: const Padding(padding: EdgeInsets.all(12), child: Text('الفاتورة محفوظة على الجهاز وستُرسل للخادم عند توفر الإنترنت، وعندها تأخذ رقمها الرسمي.', style: TextStyle(fontSize: 15)))),
          RepaintBoundary(key: _key, child: InvoiceSheet(data: widget.data)),
          const SizedBox(height: 16),
          TextField(controller: _phone, keyboardType: TextInputType.phone, textDirection: TextDirection.ltr, style: const TextStyle(fontSize: 20), decoration: const InputDecoration(labelText: 'رقم واتساب الزبون (07xxxxxxxxx)', prefixIcon: Icon(Icons.phone))),
          const SizedBox(height: 14),
          FilledButton.icon(icon: const Icon(Icons.chat), style: FilledButton.styleFrom(backgroundColor: const Color(0xFF1F8F4E)), onPressed: _busy ? null : _whatsapp, label: const Text('إرسال بالواتساب')),
          const SizedBox(height: 10),
          FilledButton.icon(icon: const Icon(Icons.print), onPressed: _busy ? null : () => _pdf(widget.printer), label: const Text('طباعة')),
          const SizedBox(height: 10),
          OutlinedButton.icon(
            style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(56), textStyle: const TextStyle(fontSize: 18, fontFamily: 'NotoNaskh')),
            icon: const Icon(Icons.picture_as_pdf),
            onPressed: _busy ? null : () => _pdf(widget.sharer),
            label: const Text('مشاركة ملف PDF'),
          ),
        ]),
      );
}

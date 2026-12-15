import 'package:flutter/material.dart';
import 'package:qr_flutter/qr_flutter.dart';
import '../core/api_client.dart';
import 'common.dart';

/// Enrolment of the second factor inside the app. The first login of an account that must use MFA gives a LIMITED token that can
/// only do this; after enabling, the user signs in again with the 6-digit code (a full token is never issued without it).
class MfaSetupPage extends StatefulWidget {
  const MfaSetupPage({super.key});
  @override
  State<MfaSetupPage> createState() => _MfaSetupPageState();
}

class _MfaSetupPageState extends State<MfaSetupPage> {
  String? _uri, _secret, _err;
  final _code = TextEditingController();
  bool _busy = false, _done = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _start());
  }

  Future<void> _start() async {
    try {
      final r = await Scope.of(context).api.post('/v1/auth/mfa/setup', {});
      if (mounted) {
        setState(() {
          _uri = r['otpauthUri'] as String?;
          _secret = r['secret'] as String?;
        });
      }
    } on ApiException catch (e) {
      if (mounted) setState(() => _err = e.message);
    } on NetworkException {
      if (mounted) setState(() => _err = 'لا يوجد اتصال بالخادم');
    }
  }

  Future<void> _enable() async {
    final app = Scope.of(context);
    setState(() {
      _busy = true;
      _err = null;
    });
    try {
      await app.api.post('/v1/auth/mfa/enable', {'code': _code.text.trim()});
      await app.logout();
      if (mounted) setState(() => _done = true);
    } on ApiException catch (e) {
      if (mounted) setState(() => _err = e.message);
    } on NetworkException {
      if (mounted) setState(() => _err = 'لا يوجد اتصال بالخادم');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('تفعيل المصادقة الثنائية')),
        body: ListView(padding: const EdgeInsets.all(24), children: [
          if (_done) ...[
            const Text('فُعّلت المصادقة الثنائية. سجّل الدخول الآن مع رمز التطبيق.'),
            FilledButton(onPressed: () => Navigator.of(context).popUntil((r) => r.isFirst), child: const Text('تسجيل الدخول')),
          ] else ...[
            const Text('امسح الرمز بتطبيق مصادقة (Google Authenticator أو Microsoft Authenticator) ثم أدخل الرمز المكوّن من 6 أرقام.'),
            const SizedBox(height: 12),
            if (_uri != null) Center(child: QrImageView(data: _uri!, size: 200, backgroundColor: Colors.white)),
            if (_secret != null) SelectableText('المفتاح اليدوي: $_secret', textDirection: TextDirection.ltr),
            TextField(controller: _code, keyboardType: TextInputType.number, textDirection: TextDirection.ltr, decoration: const InputDecoration(labelText: 'الرمز')),
            if (_err != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_err!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
            const SizedBox(height: 12),
            FilledButton(onPressed: _busy || _uri == null ? null : _enable, child: Text(_busy ? '...' : 'تفعيل')),
          ],
        ]),
      );
}

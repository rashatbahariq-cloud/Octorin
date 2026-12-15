import 'package:flutter/material.dart';
import 'common.dart';
import 'mfa_page.dart';

class LoginPage extends StatefulWidget {
  const LoginPage({super.key});
  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> {
  final _tenant = TextEditingController(), _user = TextEditingController(), _pass = TextEditingController(), _totp = TextEditingController();
  bool _needTotp = false, _busy = false;
  String? _error;

  Future<void> _go() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    final err = await Scope.of(context).login(_tenant.text.trim(), _user.text.trim(), _pass.text, _totp.text.trim());
    if (!mounted) return;
    setState(() {
      _busy = false;
      if (err == 'MFA_SETUP') {
        _error = null;
        Navigator.of(context).push(MaterialPageRoute(builder: (_) => const MfaSetupPage()));
      } else if (err == 'MFA') {
        _needTotp = true;
        _error = 'أدخل رمز المصادقة الثنائية';
      } else {
        _error = err;
      }
    });
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        body: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(24),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 420),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Text('SAAS BY OCTORIN', textAlign: TextAlign.center, style: Theme.of(context).textTheme.headlineSmall),
                  const SizedBox(height: 4),
                  const Text('تطبيق المعمل', textAlign: TextAlign.center),
                  const SizedBox(height: 24),
                  TextField(controller: _tenant, decoration: const InputDecoration(labelText: 'رمز المعمل'), textDirection: TextDirection.ltr),
                  TextField(controller: _user, decoration: const InputDecoration(labelText: 'اسم المستخدم'), textDirection: TextDirection.ltr),
                  TextField(controller: _pass, decoration: const InputDecoration(labelText: 'كلمة المرور'), obscureText: true),
                  if (_needTotp) TextField(controller: _totp, decoration: const InputDecoration(labelText: 'رمز المصادقة الثنائية'), keyboardType: TextInputType.number, textDirection: TextDirection.ltr),
                  if (_error != null) Padding(padding: const EdgeInsets.only(top: 12), child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
                  const SizedBox(height: 16),
                  FilledButton(onPressed: _busy ? null : _go, child: Text(_busy ? '...' : 'دخول')),
                ]),
              ),
            ),
          ),
        ),
      );
}

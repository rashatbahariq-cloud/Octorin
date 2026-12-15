import 'package:flutter/material.dart';
import '../core/app_state.dart';

class Scope extends InheritedNotifier<AppState> {
  const Scope({super.key, required AppState state, required super.child}) : super(notifier: state);
  static AppState of(BuildContext c) => c.dependOnInheritedWidgetOfExactType<Scope>()!.notifier!;
}

String fmt(num n) => n.toStringAsFixed(n % 1 == 0 ? 0 : 2).replaceAllMapped(RegExp(r'\B(?=(\d{3})+(?!\d))'), (m) => ',');

/// Accepts Arabic-Indic digits typed on an Arabic keyboard and returns a plain decimal string, or null if invalid / not positive.
String? parseAmount(String raw) {
  const ar = '٠١٢٣٤٥٦٧٨٩';
  var s = raw.trim().replaceAll('٫', '.').replaceAll(',', '').replaceAll('،', '');
  for (var i = 0; i < 10; i++) {
    s = s.replaceAll(ar[i], '$i');
  }
  if (!RegExp(r'^\d+(\.\d{1,4})?$').hasMatch(s)) return null;
  return double.parse(s) > 0 ? s : null;
}

class MasterDropdown extends StatelessWidget {
  const MasterDropdown({super.key, required this.label, required this.rows, required this.value, required this.onChanged, this.optional = false});
  final String label;
  final List<Map<String, dynamic>> rows;
  final String? value;
  final ValueChanged<String?> onChanged;
  final bool optional;
  @override
  Widget build(BuildContext context) => DropdownButtonFormField<String>(
        key: ValueKey('dd-$label-${rows.length}'),
        initialValue: rows.any((r) => r['id'] == value) ? value : null,
        decoration: InputDecoration(labelText: label, helperText: rows.isEmpty ? 'لا توجد بيانات محفوظة — اتصل بالإنترنت للمزامنة' : null),
        items: [for (final r in rows) DropdownMenuItem(value: r['id'] as String, child: Text('${r['name_ar']}'))],
        onChanged: onChanged,
        validator: (v) => optional || v != null ? null : 'مطلوب',
      );
}

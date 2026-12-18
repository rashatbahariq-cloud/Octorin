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

/// A pick-list that fills itself when it can: the only option is chosen automatically, otherwise the one used last time.
class MasterDropdown extends StatefulWidget {
  const MasterDropdown({super.key, required this.label, required this.rows, required this.value, required this.onChanged, this.optional = false, this.autoSelect = true});
  final String label;
  final List<Map<String, dynamic>> rows;
  final String? value;
  final ValueChanged<String?> onChanged;
  final bool optional;
  /// false for who-gets-the-money fields (customer, supplier, worker): picking the wrong person silently is worse than one extra tap
  final bool autoSelect;
  @override
  State<MasterDropdown> createState() => _MasterDropdownState();
}

class _MasterDropdownState extends State<MasterDropdown> {
  String? _auto;
  bool _decided = false;

  String? _pick(BuildContext context) {
    final rows = widget.rows;
    if (widget.value != null && rows.any((r) => r['id'] == widget.value)) return widget.value;
    if (widget.optional || !widget.autoSelect) return null; // an optional field (e.g. customer of a cash sale) stays empty unless the user fills it
    if (rows.length == 1) return rows.first['id'] as String;
    final last = Scope.of(context).recall(widget.label);
    return rows.any((r) => r['id'] == last) ? last : null;
  }

  @override
  Widget build(BuildContext context) {
    final rows = widget.rows;
    final chosen = _pick(context);
    if (!_decided && widget.value == null && chosen != null) {
      _decided = true;
      _auto = chosen;
      WidgetsBinding.instance.addPostFrameCallback((_) => widget.onChanged(chosen));
    }
    return DropdownButtonFormField<String>(
      key: ValueKey('dd-${widget.label}-${rows.length}-${_auto ?? ''}'),
      initialValue: chosen,
      style: Theme.of(context).textTheme.titleMedium?.copyWith(color: Colors.black87),
      decoration: InputDecoration(labelText: widget.label, helperText: rows.isEmpty ? 'لا توجد بيانات محفوظة — اتصل بالإنترنت للمزامنة' : null),
      items: [for (final r in rows) DropdownMenuItem(value: r['id'] as String, child: Text('${r['name_ar']}'))],
      onChanged: (v) {
        Scope.of(context).remember(widget.label, v);
        widget.onChanged(v);
      },
      validator: (v) => widget.optional || v != null ? null : 'مطلوب',
    );
  }
}

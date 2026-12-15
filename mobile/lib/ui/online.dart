import 'package:flutter/material.dart';
import '../core/api_client.dart';

void snack(BuildContext c, String m) {
  if (c.mounted) ScaffoldMessenger.of(c).showSnackBar(SnackBar(content: Text(m)));
}

/// Runs a server call that REQUIRES the network (weighing, approvals, receiving, production...). These are never queued silently:
/// either the server answers or the user is told plainly that nothing was saved.
Future<T?> guarded<T>(BuildContext c, Future<T> Function() f, {String? ok}) async {
  final messenger = ScaffoldMessenger.maybeOf(c);
  void say(String m) => messenger?.showSnackBar(SnackBar(content: Text(m)));
  try {
    final r = await f();
    if (ok != null) say(ok);
    return r;
  } on NetworkException {
    say('لا يوجد اتصال بالخادم — لم يُحفظ شيء. هذه العملية تحتاج إنترنت.');
  } on ApiException catch (e) {
    say(e.message);
  }
  return null;
}

/// A list loaded from the server with pull-to-refresh and an honest error/empty state.
class RemoteList extends StatefulWidget {
  const RemoteList({super.key, required this.load, required this.itemBuilder, this.empty = 'لا توجد بيانات'});
  final Future<List<dynamic>> Function() load;
  final Widget Function(BuildContext, Map<String, dynamic>, VoidCallback reload) itemBuilder;
  final String empty;
  @override
  State<RemoteList> createState() => _RemoteListState();
}

class _RemoteListState extends State<RemoteList> {
  late Future<List<dynamic>> _f = widget.load();
  void _reload() => setState(() {
        _f = widget.load();
      });
  @override
  Widget build(BuildContext context) => FutureBuilder<List<dynamic>>(
        future: _f,
        builder: (c, s) {
          if (s.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
          if (s.hasError) {
            final e = s.error;
            final msg = e is NetworkException ? 'لا يوجد اتصال بالخادم' : e is ApiException ? e.message : 'تعذر التحميل';
            return Center(child: Column(mainAxisSize: MainAxisSize.min, children: [Text(msg), TextButton(onPressed: _reload, child: const Text('إعادة المحاولة'))]));
          }
          final rows = s.data!;
          if (rows.isEmpty) return Center(child: Text(widget.empty));
          return RefreshIndicator(
            onRefresh: () async {
              _reload();
              await _f;
            },
            child: ListView(children: [for (final r in rows) widget.itemBuilder(c, Map<String, dynamic>.from(r as Map), _reload)]),
          );
        },
      );
}

const statusAr = {
  'draft': 'مسودة', 'requested': 'بانتظار الموافقة', 'approved': 'معتمد', 'received': 'مستلم', 'voided': 'ملغى', 'capturing': 'قيد التصوير',
  'pending_review': 'بانتظار المراجعة', 'completed': 'مكتمل', 'cancelled': 'ملغى', 'open': 'مفتوحة', 'closed': 'مغلقة', 'pending_variance': 'فرق بانتظار الاعتماد', 'posted': 'مرحّل',
};
String st(Object? s) => statusAr['$s'] ?? '$s';

import 'package:flutter/material.dart';
import 'common.dart';
import 'online.dart';

double _n(Object? x) => double.tryParse('$x') ?? 0;

/// Owner screen: profit and loss for a month and the balance sheet at its end. Every figure comes from the server's ledger.
class FinancePage extends StatefulWidget {
  const FinancePage({super.key});
  @override
  State<FinancePage> createState() => _FinancePageState();
}

class _FinancePageState extends State<FinancePage> {
  late DateTime _month = DateTime(DateTime.now().year, DateTime.now().month);
  Map<String, dynamic>? _pl, _bs;
  bool _loading = true;

  String _d(DateTime d) => d.toIso8601String().substring(0, 10);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  Future<void> _load() async {
    final app = Scope.of(context);
    setState(() => _loading = true);
    final to = DateTime(_month.year, _month.month + 1, 0);
    final pl = await guarded(context, () => app.api.get('/v1/reports/income-statement?from=${_d(_month)}&to=${_d(to)}'));
    if (!mounted) return;
    final bs = await guarded(context, () => app.api.get('/v1/reports/balance-sheet?asOf=${_d(to)}'));
    if (!mounted) return;
    setState(() {
      _pl = pl;
      _bs = bs;
      _loading = false;
    });
  }

  void _move(int by) {
    _month = DateTime(_month.year, _month.month + by);
    _load();
  }

  Widget _group(String title, List<dynamic> rows) => rows.isEmpty
      ? const SizedBox.shrink()
      : Card(
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text(title, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
              const Divider(),
              for (final r in rows.cast<Map>()) Padding(padding: const EdgeInsets.symmetric(vertical: 3), child: Row(children: [Expanded(child: Text('${r['name']}', style: const TextStyle(fontSize: 16))), Text(fmt(_n(r['amount'])), style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold))])),
            ]),
          ),
        );

  @override
  Widget build(BuildContext context) {
    final pl = _pl, bs = _bs;
    final rev = pl == null ? 0.0 : (pl['revenue'] as List).fold(0.0, (a, r) => a + _n((r as Map)['amount']));
    final exp = pl == null ? 0.0 : (pl['expenses'] as List).fold(0.0, (a, r) => a + _n((r as Map)['amount']));
    final net = pl == null ? 0.0 : _n(pl['netProfit']);
    return Scaffold(
      appBar: AppBar(title: const Text('الحسابات والأرباح')),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          IconButton(iconSize: 32, tooltip: 'الشهر السابق', icon: const Icon(Icons.chevron_right), onPressed: () => _move(-1)),
          Text('${_month.year} / ${_month.month.toString().padLeft(2, '0')}', style: const TextStyle(fontSize: 22, fontWeight: FontWeight.bold)),
          IconButton(iconSize: 32, tooltip: 'الشهر التالي', icon: const Icon(Icons.chevron_left), onPressed: () => _move(1)),
        ]),
        if (_loading) const Padding(padding: EdgeInsets.all(40), child: Center(child: CircularProgressIndicator())),
        if (!_loading && pl == null) const Padding(padding: EdgeInsets.all(24), child: Text('تعذّر تحميل الأرقام. تحقق من الاتصال.', style: TextStyle(fontSize: 17))),
        if (!_loading && pl != null) ...[
          Card(
            color: net >= 0 ? Colors.green.shade50 : Colors.red.shade50,
            child: Padding(
              padding: const EdgeInsets.all(18),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(net >= 0 ? 'ربح الشهر' : 'خسارة الشهر', style: const TextStyle(fontSize: 17)),
                Text(fmt(net.abs()), style: const TextStyle(fontSize: 34, fontWeight: FontWeight.bold)),
                const SizedBox(height: 6),
                Text('الإيرادات ${fmt(rev)}  •  المصروفات والتكاليف ${fmt(exp)}', style: const TextStyle(fontSize: 15)),
                Text('محقَّق (فترة مغلقة): ${fmt(_n(pl['realizedProfit']))}  •  تقديري (فترة مفتوحة): ${fmt(_n(pl['estimatedProfit']))}', style: const TextStyle(fontSize: 13)),
              ]),
            ),
          ),
          _group('الإيرادات', pl['revenue'] as List),
          _group('المصروفات والتكاليف', pl['expenses'] as List),
        ],
        if (!_loading && bs != null) ...[
          const Padding(padding: EdgeInsets.fromLTRB(4, 16, 4, 6), child: Text('الميزانية في نهاية الشهر', style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold))),
          Card(
            color: Theme.of(context).colorScheme.secondaryContainer,
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('الأصول: ${fmt(_n(bs['totalAssets']))}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                Text('الالتزامات: ${fmt(_n(bs['totalLiabilities']))}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                Text('حقوق الملكية: ${fmt(_n(bs['totalEquity']))}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                Text(bs['balanced'] == true ? 'الميزانية متوازنة ✓' : 'تنبيه: الميزانية غير متوازنة — راجع القيود', style: TextStyle(fontSize: 16, color: bs['balanced'] == true ? Colors.green.shade800 : Colors.red)),
              ]),
            ),
          ),
          _group('الأصول (صندوق، ذمم، مخزون…)', bs['assets'] as List),
          _group('الالتزامات', bs['liabilities'] as List),
          _group('حقوق الملكية', bs['equity'] as List),
        ],
      ]),
    );
  }
}

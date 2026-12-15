import 'dart:async';
import '../storage/encrypted_store.dart';

/// A business operation recorded on the device while (possibly) offline. [opId] is generated ONCE, on the device, and never changes:
/// it is the idempotency key that makes re-sending safe.
class QueuedOp {
  QueuedOp({required this.opId, required this.type, required this.payload, required this.createdAt, this.attempts = 0, this.lastError});
  final String opId;
  final String type; // expense.create | sale.create | receipt.create
  final Map<String, dynamic> payload;
  final DateTime createdAt;
  int attempts;
  String? lastError;

  Map<String, dynamic> toJson() => {'opId': opId, 'type': type, 'payload': payload, 'createdAt': createdAt.toUtc().toIso8601String(), 'attempts': attempts, 'lastError': lastError};
  factory QueuedOp.fromJson(Map<String, dynamic> j) => QueuedOp(
      opId: j['opId'] as String,
      type: j['type'] as String,
      payload: Map<String, dynamic>.from(j['payload'] as Map),
      createdAt: DateTime.parse(j['createdAt'] as String),
      attempts: (j['attempts'] as int?) ?? 0,
      lastError: j['lastError'] as String?);
}

/// An operation the SERVER refused (insufficient stock, limit exceeded, closed period...). It is never dropped silently:
/// the user sees it, corrects it and resubmits it as a NEW operation, or discards it.
class RejectedOp {
  RejectedOp({required this.op, required this.code, required this.message, required this.at});
  final QueuedOp op;
  final String code;
  final String message;
  final DateTime at;
  Map<String, dynamic> toJson() => {'op': op.toJson(), 'code': code, 'message': message, 'at': at.toUtc().toIso8601String()};
  factory RejectedOp.fromJson(Map<String, dynamic> j) => RejectedOp(op: QueuedOp.fromJson(Map<String, dynamic>.from(j['op'] as Map)), code: j['code'] as String, message: j['message'] as String, at: DateTime.parse(j['at'] as String));
}

const masterKinds = ['items', 'customers', 'suppliers', 'warehouses', 'cashboxes', 'expenseCategories'];

/// Everything the app needs offline: the outbox, the rejected list, the sync cursor and the master-data cache.
/// All reads are served from memory; every change is persisted (encrypted) before the call returns.
class LocalDb {
  LocalDb._(this._store, this.pending, this.rejected, this.masters, this.cursor, this.lastSyncAt);
  final JsonStore _store;
  final List<QueuedOp> pending;
  final List<RejectedOp> rejected;
  final Map<String, Map<String, Map<String, dynamic>>> masters; // kind -> id -> row
  String? cursor;
  DateTime? lastSyncAt;
  final _changes = StreamController<void>.broadcast();
  Future<void> _writeChain = Future.value();

  Stream<void> get changes => _changes.stream;

  static Future<LocalDb> open(JsonStore store) async {
    final j = await store.read();
    final masters = <String, Map<String, Map<String, dynamic>>>{for (final k in masterKinds) k: {}};
    ((j['masters'] as Map?) ?? {}).forEach((k, v) => masters[k as String] = {for (final e in (v as Map).entries) e.key as String: Map<String, dynamic>.from(e.value as Map)});
    return LocalDb._(
      store,
      [for (final o in (j['pending'] as List? ?? [])) QueuedOp.fromJson(Map<String, dynamic>.from(o as Map))],
      [for (final o in (j['rejected'] as List? ?? [])) RejectedOp.fromJson(Map<String, dynamic>.from(o as Map))],
      masters,
      j['cursor'] as String?,
      j['lastSyncAt'] == null ? null : DateTime.parse(j['lastSyncAt'] as String),
    );
  }

  Future<void> save() {
    final snapshot = {
      'pending': pending.map((e) => e.toJson()).toList(),
      'rejected': rejected.map((e) => e.toJson()).toList(),
      'masters': masters,
      'cursor': cursor,
      'lastSyncAt': lastSyncAt?.toUtc().toIso8601String(),
    };
    // serialise writes: the last snapshot always wins and writes never interleave
    _writeChain = _writeChain.then((_) => _store.write(snapshot));
    return _writeChain.whenComplete(() => _changes.add(null));
  }

  Future<void> enqueue(QueuedOp op) async {
    pending.add(op);
    await save();
  }

  List<Map<String, dynamic>> list(String kind) => (masters[kind]?.values.toList() ?? [])..sort((a, b) => '${a['name_ar']}'.compareTo('${b['name_ar']}'));
  void upsertMaster(String kind, Map<String, dynamic> row) => (masters[kind] ??= {})[row['id'] as String] = row;
}

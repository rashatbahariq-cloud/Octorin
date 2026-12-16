import 'dart:async';
import 'dart:convert';
import 'package:uuid/uuid.dart';
import '../core/api_client.dart';
import 'local_db.dart';

enum SyncOutcome { ok, offline, authRequired, nothingToDo, busy, failed }

class SyncReport {
  SyncReport(this.outcome, {this.applied = 0, this.duplicates = 0, this.rejected = 0, this.remaining = 0, this.message});
  final SyncOutcome outcome;
  final int applied, duplicates, rejected, remaining;
  final String? message;
}

/// Pushes queued operations in order, in batches, and pulls master-data deltas.
///  - Safe to run any number of times: the server deduplicates on the operation UUID.
///  - An operation leaves the queue ONLY after the server's answer for it has been persisted locally.
///  - Business rejections move to [LocalDb.rejected] (visible to the user); network problems keep everything queued.
class SyncEngine {
  SyncEngine(this.db, this.api, {required this.deviceId, this.batchSize = 50, Uuid? uuid}) : _uuid = uuid ?? const Uuid();
  final LocalDb db;
  final ApiClient api;
  final String deviceId;
  final int batchSize;
  final Uuid _uuid;
  bool _running = false;

  /// Records an operation locally (offline-safe) and returns its id.
  Future<String> enqueue(String type, Map<String, dynamic> payload) async {
    final op = QueuedOp(opId: _uuid.v4(), type: type, payload: payload, createdAt: DateTime.now());
    await db.enqueue(op);
    return op.opId;
  }

  Future<SyncReport> syncNow() async {
    if (_running) return SyncReport(SyncOutcome.busy);
    _running = true;
    try {
      var applied = 0, dup = 0, rej = 0;
      while (db.pending.isNotEmpty) {
        // a weighing carries two photos: cap the request size (server limit 12 MB) but always send at least one operation
        final batch = <QueuedOp>[];
        var bytes = 0;
        for (final o in db.pending.take(batchSize)) {
          final n = jsonEncode(o.payload).length;
          if (batch.isNotEmpty && bytes + n > 8 * 1024 * 1024) break;
          batch.add(o);
          bytes += n;
        }
        Map<String, dynamic> res;
        try {
          res = await api.post('/v1/sync/push', {
            'deviceId': deviceId,
            'operations': [for (final o in batch) {'opId': o.opId, 'type': o.type, 'payload': o.payload, 'clientCreatedAt': o.createdAt.toUtc().toIso8601String()}],
          });
        } on NetworkException catch (e) {
          for (final o in batch) {
            o.attempts++;
            o.lastError = e.message;
          }
          await db.save();
          return SyncReport(SyncOutcome.offline, applied: applied, duplicates: dup, rejected: rej, remaining: db.pending.length, message: e.message);
        } on ApiException catch (e) {
          if (e.isAuth) return SyncReport(SyncOutcome.authRequired, applied: applied, duplicates: dup, rejected: rej, remaining: db.pending.length, message: e.message);
          // e.g. op_id_reuse (a bug) or validation of the whole batch: keep the data, surface the error, never loop
          return SyncReport(SyncOutcome.failed, applied: applied, duplicates: dup, rejected: rej, remaining: db.pending.length, message: e.message);
        }
        final results = {for (final r in (res['results'] as List)) (r as Map)['opId'] as String: Map<String, dynamic>.from(r)};
        for (final o in batch) {
          final r = results[o.opId];
          if (r == null) continue; // no answer for this op: it stays queued and is retried
          switch (r['status']) {
            case 'applied':
              applied++;
              db.pending.remove(o);
            case 'duplicate':
              dup++;
              db.pending.remove(o);
            case 'rejected':
              rej++;
              final err = Map<String, dynamic>.from((r['error'] as Map?) ?? {});
              db.pending.remove(o);
              db.rejected.add(RejectedOp(op: o, code: '${err['code'] ?? 'rejected'}', message: '${err['message'] ?? 'رُفضت العملية'}', at: DateTime.now()));
            default:
              continue;
          }
        }
        await db.save(); // answers persisted BEFORE the next batch / before returning
        if (results.isEmpty) break; // defensive: never spin on an empty answer
      }
      try {
        await _pullMasters();
      } on NetworkException {
        return SyncReport(SyncOutcome.offline, applied: applied, duplicates: dup, rejected: rej, remaining: db.pending.length);
      } on ApiException catch (e) {
        if (e.isAuth) return SyncReport(SyncOutcome.authRequired, applied: applied, duplicates: dup, rejected: rej, remaining: db.pending.length, message: e.message);
        return SyncReport(SyncOutcome.failed, applied: applied, duplicates: dup, rejected: rej, remaining: db.pending.length, message: e.message);
      }
      db.lastSyncAt = DateTime.now();
      await db.save();
      return SyncReport(applied + dup + rej == 0 ? SyncOutcome.nothingToDo : SyncOutcome.ok, applied: applied, duplicates: dup, rejected: rej, remaining: db.pending.length);
    } finally {
      _running = false;
    }
  }

  Future<void> _pullMasters() async {
    final since = db.cursor;
    final res = await api.get('/v1/sync/pull${since == null ? '' : '?since=${Uri.encodeQueryComponent(since)}'}');
    for (final k in masterKinds) {
      for (final row in (res[k] as List? ?? [])) {
        db.upsertMaster(k, Map<String, dynamic>.from(row as Map)); // server wins; the cursor is inclusive so upserts must be idempotent
      }
    }
    db.cursor = res['cursor'] as String? ?? db.cursor;
  }

  /// The user corrected a rejected operation: it becomes a NEW operation (new UUID); the old rejection is removed.
  Future<String> resubmit(RejectedOp r, Map<String, dynamic> correctedPayload) async {
    db.rejected.remove(r);
    return enqueue(r.op.type, correctedPayload);
  }

  Future<void> discard(RejectedOp r) async {
    db.rejected.remove(r);
    await db.save();
  }
}

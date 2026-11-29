'use strict';

const activeReadWrites = new Map();

function appError(code, message, status = 400) { return Object.assign(new Error(message), { code, status }); }
function isConflict(error) { return Number(error?.code) === 409 || error?.type === 'row_already_exists' || error?.type === 'document_already_exists'; }

function createStudentNotificationService({ findByIdempotencyKey, createOutboxRow, listForRecipient, listReadsForUser, findRead, createRead, clock = () => new Date() }) {
  const dependencies = [findByIdempotencyKey, createOutboxRow, listForRecipient, listReadsForUser, findRead, createRead];
  if (dependencies.some((item) => typeof item !== 'function')) throw new TypeError('Notification service dependencies must be functions.');

  async function queueInApp({ studentId, type, eventKey, relatedEntityType, relatedEntityId, title, message, details = {} }) {
    if (!studentId || !type || !eventKey || !title || !message) throw appError('VALIDATION_ERROR', 'A recipient and complete notification event are required.');
    const idempotencyKey = `IN_APP:${type}:${eventKey}:${studentId}`;
    const prior = await findByIdempotencyKey(idempotencyKey);
    if (prior) return { created: false, notificationId: prior.$id };
    const timestamp = clock().toISOString();
    const data = {
      recipient_type: 'STUDENT', recipient_id: studentId, notification_type: type,
      related_entity_type: relatedEntityType || '', related_entity_id: relatedEntityId || '',
      channel: 'IN_APP', delivery_status: 'SENT', attempt_count: 0,
      idempotency_key: idempotencyKey,
      payload_json: JSON.stringify({ title, message, details }).slice(0, 10000),
      available_at: timestamp, last_attempt_at: timestamp, delivered_at: timestamp,
      provider_message_id: '', last_error: '', created_at: timestamp, updated_at: timestamp,
    };
    try {
      const saved = await createOutboxRow(data);
      return { created: true, notificationId: saved.$id };
    } catch (error) {
      if (!isConflict(error)) throw error;
      const raced = await findByIdempotencyKey(idempotencyKey);
      if (raced) return { created: false, notificationId: raced.$id };
      throw error;
    }
  }

  async function list(student, user) {
    const rows = await listForRecipient(student.$id);
    const reads = await listReadsForUser(user.$id);
    const readIds = new Set(reads.map((row) => row.notification_id));
    return rows.filter((row) => row.channel === 'IN_APP' && row.recipient_type === 'STUDENT').map((row) => {
      let payload = {};
      try { payload = JSON.parse(row.payload_json || '{}'); } catch { payload = {}; }
      return {
        id: row.$id, notification_type: row.notification_type,
        related_entity_type: row.related_entity_type || '', related_entity_id: row.related_entity_id || '',
        title: typeof payload.title === 'string' ? payload.title : 'Placement update',
        message: typeof payload.message === 'string' ? payload.message : '',
        details: payload.details && typeof payload.details === 'object' && !Array.isArray(payload.details) ? payload.details : {},
        created_at: row.created_at, is_read: readIds.has(row.$id),
      };
    });
  }

  async function markRead(student, user, notificationId) {
    if (!notificationId || typeof notificationId !== 'string') throw appError('VALIDATION_ERROR', 'A notification ID is required.');
    const rows = await listForRecipient(student.$id);
    const target = rows.find((row) => row.$id === notificationId && row.channel === 'IN_APP' && row.recipient_type === 'STUDENT');
    if (!target) throw appError('NOT_FOUND', 'Notification not found.', 404);
    const key = `${user.$id}:${notificationId}`;
    const pending = activeReadWrites.get(key);
    if (pending) return pending;
    const write = (async () => {
      const prior = await findRead(user.$id, notificationId);
      if (prior) return { notification_id: notificationId, is_read: true, read_at: prior.read_at };
      const timestamp = clock().toISOString();
      try { await createRead({ user_id: user.$id, notification_id: notificationId, read_at: timestamp, created_at: timestamp }); }
      catch (error) { if (!isConflict(error)) throw error; }
      const saved = await findRead(user.$id, notificationId);
      return { notification_id: notificationId, is_read: true, read_at: saved?.read_at || timestamp };
    })().finally(() => { if (activeReadWrites.get(key) === write) activeReadWrites.delete(key); });
    activeReadWrites.set(key, write);
    return write;
  }

  async function markAllRead(student, user) {
    const rows = (await listForRecipient(student.$id)).filter((row) => row.channel === 'IN_APP' && row.recipient_type === 'STUDENT');
    const results = await Promise.all(rows.map((row) => markRead(student, user, row.$id)));
    return { updated_count: results.length };
  }

  return { queueInApp, list, markRead, markAllRead };
}

module.exports = { createStudentNotificationService };

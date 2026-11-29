'use strict';

const STUDENT_PORTAL_TABLES = Object.freeze({
  student_accounts: {
    columns: [
      ['user_id', 'string', { size: 36, required: true }],
      ['student_id', 'string', { size: 36, required: true }],
      ['is_active', 'boolean', { required: true }],
      ['created_at', 'datetime', { required: true }],
      ['created_by', 'string', { size: 36, required: true }],
      ['updated_at', 'datetime', { required: true }],
      ['updated_by', 'string', { size: 36, required: true }],
    ],
    indexes: [
      { key: 'uniq_student_account_user', type: 'unique', columns: ['user_id'] },
      { key: 'uniq_student_account_student', type: 'unique', columns: ['student_id'] },
      { key: 'idx_student_account_active', type: 'key', columns: ['student_id', 'is_active'] },
    ],
  },
  student_opportunity_responses: {
    columns: [
      ['student_id', 'string', { size: 36, required: true }],
      ['opportunity_id', 'string', { size: 36, required: true }],
      ['response_status', 'enum', { elements: ['INTERESTED', 'NOT_INTERESTED'], required: true }],
      ['responded_at', 'datetime', { required: true }],
      ['created_at', 'datetime', { required: true }],
      ['updated_at', 'datetime', { required: true }],
    ],
    indexes: [
      { key: 'uniq_student_opportunity_response', type: 'unique', columns: ['student_id', 'opportunity_id'] },
      { key: 'idx_responses_opportunity_status', type: 'key', columns: ['opportunity_id', 'response_status'] },
      { key: 'idx_responses_student_time', type: 'key', columns: ['student_id', 'responded_at'] },
    ],
  },
  opportunity_publications: {
    columns: [
      ['opportunity_id', 'string', { size: 36, required: true }],
      ['publication_status', 'enum', { elements: ['DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED'], required: true }],
      ['published_at', 'datetime'],
      ['published_by', 'string', { size: 36 }],
      ['visibility_starts_at', 'datetime'],
      ['visibility_ends_at', 'datetime'],
      ['eligibility_json', 'string', { size: 10000 }],
      ['created_at', 'datetime', { required: true }],
      ['created_by', 'string', { size: 36, required: true }],
      ['updated_at', 'datetime', { required: true }],
      ['updated_by', 'string', { size: 36, required: true }],
    ],
    indexes: [
      { key: 'uniq_opportunity_publication', type: 'unique', columns: ['opportunity_id'] },
      { key: 'idx_publication_status_start', type: 'key', columns: ['publication_status', 'visibility_starts_at'] },
      { key: 'idx_publication_end', type: 'key', columns: ['visibility_ends_at'] },
    ],
  },
  notification_outbox: {
    columns: [
      ['recipient_type', 'enum', { elements: ['STUDENT', 'MEMBER'], required: true }],
      ['recipient_id', 'string', { size: 36, required: true }],
      ['notification_type', 'string', { size: 64, required: true }],
      ['related_entity_type', 'string', { size: 64 }],
      ['related_entity_id', 'string', { size: 36 }],
      ['channel', 'enum', { elements: ['IN_APP', 'EMAIL', 'WHATSAPP'], required: true }],
      ['delivery_status', 'enum', { elements: ['QUEUED', 'PROCESSING', 'SENT', 'RETRY', 'FAILED', 'CANCELLED'], required: true }],
      ['attempt_count', 'integer', { required: true, min: 0 }],
      ['idempotency_key', 'string', { size: 160, required: true }],
      ['payload_json', 'string', { size: 10000, required: true }],
      ['available_at', 'datetime', { required: true }],
      ['last_attempt_at', 'datetime'],
      ['delivered_at', 'datetime'],
      ['provider_message_id', 'string', { size: 255 }],
      ['last_error', 'string', { size: 1000 }],
      ['created_at', 'datetime', { required: true }],
      ['updated_at', 'datetime', { required: true }],
    ],
    indexes: [
      { key: 'uniq_outbox_idempotency', type: 'unique', columns: ['idempotency_key'] },
      { key: 'idx_outbox_due', type: 'key', columns: ['delivery_status', 'available_at'] },
      { key: 'idx_outbox_recipient', type: 'key', columns: ['recipient_id', 'created_at'] },
      { key: 'idx_outbox_entity', type: 'key', columns: ['related_entity_type', 'related_entity_id'] },
    ],
  },
});

const EXISTING_TABLES_REQUIRED = Object.freeze(['students', 'opportunities', 'applications', 'notification_reads', 'activity_logs']);
const EXISTING_TABLE_INDEXES = Object.freeze([
  { tableId: 'students', key: 'idx_student_roll_lookup', type: 'key', columns: ['university_roll_number'] },
  { tableId: 'applications', key: 'uniq_application_student_opportunity', type: 'unique', columns: ['opportunity_id', 'student_id'] },
]);
const PHASE_5_ADDITIVE_INDEXES = Object.freeze([
  { tableId: 'applications', key: 'idx_applications_student_created', type: 'key', columns: ['student_id', 'created_at'] },
  { tableId: 'activity_logs', key: 'idx_activity_entity_time', type: 'key', columns: ['entity_type', 'entity_id', 'occurred_at'] },
  { tableId: 'notification_reads', key: 'uniq_notification_read_user_item', type: 'unique', columns: ['user_id', 'notification_id'] },
]);

function indexDefinitionMatches(existing, expected) {
  const columns = existing.columns || existing.attributes || [];
  return existing.type === expected.type && JSON.stringify(columns) === JSON.stringify(expected.columns);
}

module.exports = { EXISTING_TABLE_INDEXES, EXISTING_TABLES_REQUIRED, PHASE_5_ADDITIVE_INDEXES, STUDENT_PORTAL_TABLES, indexDefinitionMatches };

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createStudentApplicationService } = require('../student-application-service');
const { createStudentNotificationService } = require('../student-notification-service');
const { applicationManagementErrorHandler, createApplicationManagementRouter } = require('../application-management-routes');

const fixedTime = () => new Date('2026-11-27T12:00:00.000Z');
const student = { $id: 'student-a', full_name: 'Synthetic Student' };
const user = { $id: 'auth-a' };
const opportunity = { $id: 'opportunity-a', company_id: 'company-a', owner_member_id: 'member-a', title: 'Synthetic Role', role_title: 'Test Role', application_deadline: '2026-12-27T12:00:00.000Z', opportunity_status: 'CONFIRMED' };
const publication = { $id: 'publication-a', opportunity_id: opportunity.$id, publication_status: 'PUBLISHED', published_by: 'member-a' };

function applicationContext(overrides = {}) {
  const applications = new Map(); const histories = []; const notifications = [];
  const service = createStudentApplicationService({
    getEligibleOpportunity: async (_student, id) => { if (id !== opportunity.$id) throw Object.assign(new Error('not eligible'), { status: 404, code: 'NOT_FOUND' }); return { id, title: opportunity.title, role_title: opportunity.role_title }; },
    getOpportunity: async () => opportunity,
    getPublication: async () => publication,
    getCompany: async () => ({ $id: 'company-a', company_name: 'Synthetic Company' }),
    findApplication: async (studentId, opportunityId) => [...applications.values()].find((row) => row.student_id === studentId && row.opportunity_id === opportunityId) || null,
    listApplications: async (studentId) => [...applications.values()].filter((row) => row.student_id === studentId),
    createApplication: async (data) => { const row = { ...data, $id: `application-${applications.size + 1}` }; applications.set(row.$id, row); return row; },
    updateApplication: async (id, data) => { const row = { ...data, $id: id }; applications.set(id, row); return row; },
    listApplicationHistory: async (id) => histories.filter((item) => item.applicationId === id).map(({ applicationId, ...item }) => item),
    recordApplicationHistory: async (event) => { histories.push({ applicationId: event.application.$id, status: event.nextStatus, occurred_at: event.occurredAt, action: event.action }); },
    queueNotification: async (event) => { notifications.push(event); },
    clock: fixedTime,
    ...overrides,
  });
  return { service, applications, histories, notifications };
}

test('student application derives identity, records APPLIED and does not accept notes or client IDs', async () => {
  const context = applicationContext();
  const result = await context.service.submit(student, user, opportunity.$id);
  const row = [...context.applications.values()][0];
  assert.equal(row.student_id, student.$id);
  assert.equal(row.created_by, user.$id);
  assert.equal(row.application_status, 'APPLIED');
  assert.equal(row.application_source, 'FORM');
  assert.equal(row.notes, '');
  assert.equal(result.opportunity.company_name, 'Synthetic Company');
  assert.equal(context.notifications[0].type, 'APPLICATION_SUBMITTED');
  await assert.rejects(context.service.submit(student, user, opportunity.$id), (error) => error.code === 'DUPLICATE_APPLICATION' && error.status === 409);
  assert.equal(context.applications.size, 1);
});

test('unpublished, ineligible and expired applications are rejected before persistence', async () => {
  const ineligible = applicationContext({ getEligibleOpportunity: async () => { throw Object.assign(new Error('not eligible'), { status: 403, code: 'STUDENT_NOT_ELIGIBLE' }); } });
  await assert.rejects(ineligible.service.submit(student, user, opportunity.$id), (error) => error.code === 'STUDENT_NOT_ELIGIBLE');
  assert.equal(ineligible.applications.size, 0);

  const unpublished = applicationContext({ getPublication: async () => ({ ...publication, publication_status: 'DRAFT' }) });
  await assert.rejects(unpublished.service.submit(student, user, opportunity.$id), (error) => error.code === 'OPPORTUNITY_UNAVAILABLE');
  assert.equal(unpublished.applications.size, 0);

  const expired = applicationContext({ getOpportunity: async () => ({ ...opportunity, application_deadline: '2026-11-27T11:59:59.000Z' }) });
  await assert.rejects(expired.service.submit(student, user, opportunity.$id), (error) => error.code === 'APPLICATION_DEADLINE_PASSED');
  assert.equal(expired.applications.size, 0);
});

test('concurrent duplicate application submission resolves through the database unique pair', async () => {
  const rows = new Map(); let creates = 0;
  const context = applicationContext({
    findApplication: async (studentId, opportunityId) => [...rows.values()].find((row) => row.student_id === studentId && row.opportunity_id === opportunityId) || null,
    createApplication: async (data) => {
      creates += 1;
      if (rows.size) throw Object.assign(new Error('unique pair'), { code: 409 });
      await new Promise((resolve) => setTimeout(resolve, 2));
      if (rows.size) throw Object.assign(new Error('unique pair'), { code: 409 });
      const row = { ...data, $id: 'application-race' }; rows.set(row.$id, row); return row;
    },
  });
  const outcomes = await Promise.allSettled([context.service.submit(student, user, opportunity.$id), context.service.submit(student, user, opportunity.$id)]);
  assert.equal(outcomes.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter((item) => item.status === 'rejected' && item.reason.code === 'DUPLICATE_APPLICATION').length, 1);
  assert.equal(rows.size, 1);
  assert.equal(creates, 2);
});

test('student application projection excludes staff notes and enforces own-record access', async () => {
  const context = applicationContext();
  const row = await context.service.submit(student, user, opportunity.$id);
  context.applications.set(row.id, { ...context.applications.get(row.id), notes: 'private staff-only note' });
  const list = await context.service.list(student);
  assert.equal(list.length, 1);
  assert.equal('notes' in list[0], false);
  await assert.rejects(context.service.get({ $id: 'student-b' }, row.id), (error) => error.code === 'NOT_FOUND' && error.status === 404);
});

test('withdrawal is limited to active APPLIED applications before deadline', async () => {
  const context = applicationContext();
  const created = await context.service.submit(student, user, opportunity.$id);
  const withdrawn = await context.service.withdraw(student, user, created.id);
  assert.equal(withdrawn.application_status, 'WITHDRAWN');
  assert.equal(withdrawn.can_withdraw, false);
  await assert.rejects(context.service.withdraw(student, user, created.id), (error) => error.code === 'APPLICATION_WITHDRAWAL_NOT_ALLOWED');
});

test('TPO status updates record history and queue a recipient-only notification', async () => {
  const context = applicationContext();
  await context.service.submit(student, user, opportunity.$id);
  const row = [...context.applications.values()][0];
  const updated = await context.service.updateStatus(row, { user_id: 'member-a', role: 'SUPER_ADMIN' }, 'SHORTLISTED');
  assert.equal(updated.application_status, 'SHORTLISTED');
  assert.equal(context.histories.at(-1).status, 'SHORTLISTED');
  assert.equal(context.notifications.at(-1).type, 'APPLICATION_STATUS_CHANGED');
  assert.equal(context.notifications.at(-1).studentId, student.$id);
});

test('current TPO transition rules permit reclassifying a withdrawn application; unsupported statuses are rejected', async () => {
  const context = applicationContext();
  const submitted = await context.service.submit(student, user, opportunity.$id);
  await context.service.withdraw(student, user, submitted.id);
  const withdrawn = context.applications.get(submitted.id);
  assert.equal(withdrawn.application_status, 'WITHDRAWN');

  const historyBeforeInvalid = context.histories.length;
  const notificationsBeforeInvalid = context.notifications.length;
  await assert.rejects(
    context.service.updateStatus(withdrawn, { user_id: 'member-a', role: 'SUPER_ADMIN' }, 'ARCHIVED'),
    (error) => error.code === 'VALIDATION_ERROR' && error.status === 400,
  );
  assert.equal(context.applications.get(submitted.id).application_status, 'WITHDRAWN');
  assert.equal(context.histories.length, historyBeforeInvalid);
  assert.equal(context.notifications.length, notificationsBeforeInvalid);

  // There is no terminal WITHDRAWN rule in the current TPO status policy.
  // Reclassification is an authorized TPO correction; student self-withdrawal
  // remains restricted to APPLIED in the separate withdraw() operation.
  const reclassified = await context.service.updateStatus(withdrawn, { user_id: 'member-a', role: 'SUPER_ADMIN' }, 'SHORTLISTED');
  assert.equal(reclassified.application_status, 'SHORTLISTED');
  assert.equal(context.histories.at(-1).status, 'SHORTLISTED');
  assert.equal(context.notifications.at(-1).type, 'APPLICATION_STATUS_CHANGED');
});

function notificationContext() {
  const rows = new Map(); const reads = new Map();
  return {
    rows, reads,
    service: createStudentNotificationService({
      findByIdempotencyKey: async (key) => [...rows.values()].find((row) => row.idempotency_key === key) || null,
      createOutboxRow: async (data) => { const row = { ...data, $id: `notification-${rows.size + 1}` }; rows.set(row.$id, row); return row; },
      listForRecipient: async (id) => [...rows.values()].filter((row) => row.recipient_id === id),
      listReadsForUser: async (id) => [...reads.values()].filter((row) => row.user_id === id),
      findRead: async (userId, notificationId) => [...reads.values()].find((row) => row.user_id === userId && row.notification_id === notificationId) || null,
      createRead: async (data) => { const row = { ...data, $id: `read-${reads.size + 1}` }; reads.set(row.$id, row); return row; },
      clock: fixedTime,
    }),
  };
}

test('in-app notification queue is idempotent and recipient-isolated', async () => {
  const context = notificationContext();
  const event = { studentId: 'student-a', type: 'APPLICATION_SUBMITTED', eventKey: 'application-a', relatedEntityType: 'APPLICATION', relatedEntityId: 'application-a', title: 'Application submitted', message: 'Your application is recorded.' };
  const first = await context.service.queueInApp(event);
  const duplicate = await context.service.queueInApp(event);
  assert.equal(first.created, true);
  assert.equal(duplicate.created, false);
  assert.equal(context.rows.size, 1);
  const mine = await context.service.list({ $id: 'student-a' }, { $id: 'auth-a' });
  const other = await context.service.list({ $id: 'student-b' }, { $id: 'auth-b' });
  assert.equal(mine.length, 1);
  assert.equal(other.length, 0);
  assert.equal('private_notes' in mine[0].details, false);
});

test('notification mark-read is recipient-only and repeatable', async () => {
  const context = notificationContext();
  const event = await context.service.queueInApp({ studentId: 'student-a', type: 'OPPORTUNITY_PUBLISHED', eventKey: 'publication-a', relatedEntityType: 'OPPORTUNITY', relatedEntityId: 'opportunity-a', title: 'New opportunity', message: 'A matching role is open.' });
  const first = await context.service.markRead({ $id: 'student-a' }, { $id: 'auth-a' }, event.notificationId);
  const repeated = await context.service.markRead({ $id: 'student-a' }, { $id: 'auth-a' }, event.notificationId);
  assert.equal(first.is_read, true);
  assert.equal(repeated.is_read, true);
  assert.equal(context.reads.size, 1);
  await assert.rejects(context.service.markRead({ $id: 'student-b' }, { $id: 'auth-b' }, event.notificationId), (error) => error.code === 'NOT_FOUND');
});

test('only active TPO can update application status; client cannot submit unsupported status fields', async (t) => {
  let updates = 0;
  const application = { $id: 'application-a', student_id: 'student-a', opportunity_id: 'opportunity-a', application_status: 'APPLIED' };
  const router = createApplicationManagementRouter({
    authenticateRequest: async (request) => ({ user: { $id: 'user' }, member: { role: request.get('authorization') === 'Bearer tpo' ? 'SUPER_ADMIN' : 'COMMITTEE_MEMBER', is_active: true, must_change_credentials: false, user_id: 'user' } }),
    listApplications: async () => [application], getApplication: async () => application,
    listStudents: async () => [student], getStudent: async () => student, getOpportunity: async () => opportunity,
    updateApplicationStatus: async (_row, _actor, status) => { updates += 1; return { ...application, application_status: status }; },
    listHistory: async () => [],
  });
  const app = express(); app.use(express.json()); app.use('/api/application-management', router); app.use(applicationManagementErrorHandler);
  const server = app.listen(0); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/application-management/applications/application-a/status`;
  const denied = await fetch(base, { method: 'PATCH', headers: { Authorization: 'Bearer committee', 'Content-Type': 'application/json' }, body: JSON.stringify({ application_status: 'SHORTLISTED' }) });
  assert.equal(denied.status, 403);
  const valid = await fetch(base, { method: 'PATCH', headers: { Authorization: 'Bearer tpo', 'Content-Type': 'application/json' }, body: JSON.stringify({ application_status: 'SHORTLISTED', student_id: 'student-b' }) });
  assert.equal(valid.status, 400);
  assert.equal(updates, 0);
  const unsupportedStatus = await fetch(base, { method: 'PATCH', headers: { Authorization: 'Bearer tpo', 'Content-Type': 'application/json' }, body: JSON.stringify({ application_status: 'ARCHIVED' }) });
  assert.equal(unsupportedStatus.status, 400);
  assert.equal(updates, 0);
  const tpoValid = await fetch(base, { method: 'PATCH', headers: { Authorization: 'Bearer tpo', 'Content-Type': 'application/json' }, body: JSON.stringify({ application_status: 'SHORTLISTED' }) });
  assert.equal(tpoValid.status, 200);
  assert.equal(updates, 1);
});

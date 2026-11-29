'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createStudentEmailNotificationService } = require('../student-email-notification');

const sdk = { ID: { unique: () => 'email-message-1' } };

test('opportunity email delivery remains disabled until explicitly enabled', async () => {
  let providerLookupCount = 0;
  let sendCount = 0;
  const service = createStudentEmailNotificationService({
    messaging: { listProviders: async () => { providerLookupCount += 1; return { providers: [{ type: 'email', enabled: true }] }; }, createEmail: async () => { sendCount += 1; } },
    sdk,
    enabled: false,
  });
  const result = await service.sendOpportunityPublished({ opportunity: { $id: 'opp-1', title: 'Analyst' }, publication: { $id: 'pub-1' }, recipients: [{ university_email: 'student@example.edu' }] });
  assert.deepEqual(result, { status: 'NOT_CONFIGURED', queued: 0 });
  assert.equal(providerLookupCount, 0);
  assert.equal(sendCount, 0);
});

test('opportunity emails use Appwrite Messaging only when an enabled email provider exists', async () => {
  const sent = [];
  const service = createStudentEmailNotificationService({
    messaging: {
      listProviders: async () => ({ providers: [{ type: 'email', enabled: true, options: { fromEmail: 'no-reply@example.edu' } }] }),
      createEmail: async (message) => { sent.push(message); return { $id: 'msg-1', status: 'processing' }; },
    },
    sdk,
    enabled: true,
    frontendOrigin: 'http://localhost:5173',
  });
  const result = await service.sendOpportunityPublished({
    opportunity: { $id: 'opp-1', title: 'Analyst', role_title: 'Business Analyst', company_name: 'Synthetic Co', application_deadline: '2027-01-01T00:00:00.000Z' },
    publication: { $id: 'pub-1' },
    recipients: [{ university_email: 'student@example.edu' }, { university_email: 'student@example.edu' }, { university_email: 'not-an-email' }],
  });
  assert.equal(result.status, 'QUEUED');
  assert.equal(result.queued, 1);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].emails, ['student@example.edu']);
  assert.equal(sent[0].draft, false);
  assert.equal(sent[0].html, false);
  assert.match(sent[0].content, /http:\/\/localhost:5173\/student\/opportunities\/opp-1/);
});

test('opportunity email delivery reports missing Appwrite Email providers without sending', async () => {
  let sendCount = 0;
  const service = createStudentEmailNotificationService({
    messaging: { listProviders: async () => ({ providers: [] }), createEmail: async () => { sendCount += 1; } },
    sdk,
    enabled: true,
  });
  const result = await service.sendOpportunityPublished({ opportunity: { $id: 'opp-1', title: 'Analyst' }, publication: { $id: 'pub-1' }, recipients: [{ university_email: 'student@example.edu' }] });
  assert.deepEqual(result, { status: 'NOT_CONFIGURED', queued: 0 });
  assert.equal(sendCount, 0);
});

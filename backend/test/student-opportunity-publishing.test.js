'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { checkStudentEligibility, validateEligibilityCriteria } = require('../opportunity-eligibility');
const { createStudentPlacementService } = require('../student-placement-service');
const { createStudentRouter, studentRouteErrorHandler } = require('../student-routes');
const { createOpportunityPublicationRouter, opportunityPublicationErrorHandler } = require('../opportunity-publication-routes');

function student(overrides = {}) {
  return { $id: 'student-1', full_name: 'Test Student', college_name: 'Main Campus', campus_type: 'Main', branch: 'CSE', program: 'B.Tech', graduation_batch: '2027', cgpa_or_percentage: '8.4', backlog_count: 0, is_archived: false, ...overrides };
}
function activePublication(overrides = {}) {
  return { $id: 'publication-1', opportunity_id: 'opportunity-1', publication_status: 'PUBLISHED', visibility_starts_at: '2026-01-01T00:00:00.000Z', visibility_ends_at: '2027-01-01T00:00:00.000Z', eligibility_json: '{}', ...overrides };
}
function opportunity(overrides = {}) {
  return { $id: 'opportunity-1', company_id: 'company-1', title: 'Engineer', role_title: 'Software Engineer', job_description_text: 'Build software', opportunity_type: 'FULL_TIME', location: 'Dehradun', work_mode: 'HYBRID', openings_count: 3, stipend_amount: null, salary_min: 500000, salary_max: 800000, currency: 'INR', compensation_notes: '', duration: '', start_date: '', application_deadline: '2026-12-15T12:00:00.000Z', opportunity_status: 'CONFIRMED', is_archived: false, ...overrides };
}

test('eligibility criteria validate supported fields and compare normalized student fields', () => {
  const criteria = validateEligibilityCriteria({ college_names: [' Main Campus '], branches: ['cse'], programs: ['B.Tech'], graduation_batches: ['2027'], minimum_academic_score: 7.5, minimum_score_type: 'CGPA', maximum_backlogs: 0 });
  assert.deepEqual(checkStudentEligibility(student(), criteria), { eligible: true, reasons: [] });
  assert.equal(checkStudentEligibility(student({ branch: 'ECE' }), criteria).eligible, false);
  assert.match(checkStudentEligibility(student({ cgpa_or_percentage: '' }), criteria).reasons.join(' '), /academic score is not available/i);
  assert.throws(() => validateEligibilityCriteria({ university_email: ['example.edu'] }), /Unsupported eligibility criteria/);
  assert.throws(() => validateEligibilityCriteria({ minimum_academic_score: 9 }), /CGPA or percentage/);
});

function placementService(overrides = {}) {
  const currentOpportunity = opportunity();
  let currentPublication = activePublication({ eligibility_json: JSON.stringify({ branches: ['CSE'], maximum_backlogs: 0 }) });
  const responses = new Map();
  const audits = [];
  let responseId = 0;
  const service = createStudentPlacementService({
    listPublishedRecords: async () => currentPublication ? [{ publication: currentPublication, opportunity: currentOpportunity }] : [],
    getOpportunity: async (id) => id === currentOpportunity.$id ? currentOpportunity : null,
    getCompany: async () => ({ company_name: 'Test Company' }),
    listStudentResponses: async (studentId) => [...responses.values()].filter((item) => item.student_id === studentId),
    getStudentResponse: async (studentId, opportunityId) => responses.get(`${studentId}:${opportunityId}`) || null,
    createStudentResponse: async (data) => {
      const key = `${data.student_id}:${data.opportunity_id}`;
      if (responses.has(key)) throw Object.assign(new Error('duplicate'), { code: 409 });
      const row = { $id: `response-${++responseId}`, ...data }; responses.set(key, row); return row;
    },
    updateStudentResponse: async (rowId, data) => {
      const entry = [...responses.entries()].find(([, row]) => row.$id === rowId);
      const row = { ...entry[1], ...data }; responses.set(entry[0], row); return row;
    },
    auditResponse: async (event) => audits.push(event),
    clock: () => new Date('2026-11-27T12:00:00.000Z'),
  });
  return { service, responses, audits, setPublication: (publication) => { currentPublication = publication; }, ...overrides };
}

test('student opportunity list omits unpublished, expired and ineligible records', async () => {
  const context = placementService();
  const listed = await context.service.listOpportunities(student());
  assert.equal(listed.length, 1);
  assert.equal(listed[0].company_name, 'Test Company');
  assert.equal(listed[0].response_status, null);
  assert.equal((await context.service.listOpportunities(student({ branch: 'ECE' }))).length, 0);
  context.setPublication(activePublication({ publication_status: 'DRAFT' }));
  assert.equal((await context.service.listOpportunities(student())).length, 0);
  context.setPublication(activePublication({ visibility_ends_at: '2026-11-27T11:59:00.000Z' }));
  assert.equal((await context.service.listOpportunities(student())).length, 0);
});

test('student detail returns a clear eligibility denial and hides unpublished opportunities', async () => {
  const context = placementService();
  await assert.rejects(context.service.getOpportunity(student({ branch: 'ECE' }), 'opportunity-1'), (error) => error.status === 403 && error.code === 'STUDENT_NOT_ELIGIBLE' && error.details.reasons.length > 0);
  context.setPublication(activePublication({ publication_status: 'DRAFT' }));
  await assert.rejects(context.service.getOpportunity(student(), 'opportunity-1'), (error) => error.status === 404 && error.code === 'NOT_FOUND');
});

test('student responses create once, change the existing row, and never call an application writer', async () => {
  const context = placementService();
  const first = await context.service.saveResponse(student(), 'opportunity-1', 'INTERESTED', 'auth-student-1');
  const id = context.responses.values().next().value.$id;
  const repeated = await context.service.saveResponse(student(), 'opportunity-1', 'INTERESTED', 'auth-student-1');
  const changed = await context.service.saveResponse(student(), 'opportunity-1', 'NOT_INTERESTED', 'auth-student-1');
  assert.equal(first.changed, true);
  assert.equal(repeated.changed, false);
  assert.equal(changed.response_status, 'NOT_INTERESTED');
  assert.equal(context.responses.size, 1);
  assert.equal(context.responses.values().next().value.$id, id);
  assert.equal(context.audits.length, 2);
  assert.equal(context.audits[0].userId, 'auth-student-1');
});

test('simultaneous response submissions preserve the unique student/opportunity row', async () => {
  const context = placementService();
  const results = await Promise.all([
    context.service.saveResponse(student(), 'opportunity-1', 'INTERESTED', 'auth-student-1'),
    context.service.saveResponse(student(), 'opportunity-1', 'INTERESTED', 'auth-student-1'),
  ]);
  assert.equal(context.responses.size, 1);
  assert.equal(results.filter((item) => item.changed).length, 1);
  assert.equal([...context.responses.values()][0].response_status, 'INTERESTED');
});

test('student response values and publication visibility are enforced on writes', async () => {
  const context = placementService();
  await assert.rejects(context.service.saveResponse(student(), 'opportunity-1', 'APPLIED', 'auth-student-1'), (error) => error.status === 400);
  context.setPublication(activePublication({ publication_status: 'DRAFT' }));
  await assert.rejects(context.service.saveResponse(student(), 'opportunity-1', 'INTERESTED', 'auth-student-1'), (error) => error.status === 404);
  assert.equal(context.responses.size, 0);
});

async function withPublicationServer(member, run) {
  let publication = { $id: 'pub-row-1', opportunity_id: 'opportunity-1', publication_status: 'DRAFT', visibility_starts_at: '2026-11-27T12:00:00.000Z', visibility_ends_at: '2026-12-15T12:00:00.000Z', eligibility_json: '{}', created_at: '2026-11-27T12:00:00.000Z', created_by: 'tpo-1' };
  const audits = [];
  const opp = opportunity();
  const router = createOpportunityPublicationRouter({
    authenticateRequest: async () => ({ user: { $id: 'tpo-1' }, member }),
    getOpportunity: async () => opp,
    listOpportunities: async () => [opp],
    getCompany: async () => ({ company_name: 'Test Company' }),
    listPublications: async () => publication ? [publication] : [],
    getPublication: async () => publication,
    createPublication: async (data) => (publication = { $id: 'pub-row-1', ...data }),
    updatePublication: async (_id, data) => (publication = { ...publication, ...data }),
    previewRecipients: async () => ({ recipients: [{ student_id: 'student-1', full_name: 'Synthetic Student', university_roll_number: 'SYNTH-1', university_email: 'student@example.invalid' }] }),
    auditPublication: async (event) => audits.push(event),
    clock: () => new Date('2026-11-27T12:00:00.000Z'),
  });
  const app = express(); app.use(express.json()); app.use('/api/opportunity-publications', router); app.use(opportunityPublicationErrorHandler);
  const server = app.listen(0);
  try { await run(`http://127.0.0.1:${server.address().port}`, () => ({ publication, audits })); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}

test('only active Super Admin may publish; notification action records no delivery', async () => {
  await withPublicationServer({ role: 'COMMITTEE_MEMBER', is_active: true }, async (url, state) => {
    const response = await fetch(`${url}/api/opportunity-publications/opportunity-1/publish`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }) });
    assert.equal(response.status, 403);
    assert.equal(state().publication.publication_status, 'DRAFT');
  });
  await withPublicationServer({ role: 'SUPER_ADMIN', is_active: true, must_change_credentials: false }, async (url, state) => {
    const response = await fetch(`${url}/api/opportunity-publications/opportunity-1/publish`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }) });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.data.publication_status, 'PUBLISHED');
    assert.equal(body.data.notification_delivery, 'NOT_CONFIGURED');
    assert.equal(state().audits.length, 1);
  });
});

test('TPO can save an eligibility draft, preview verified recipients, and publish it', async () => {
  await withPublicationServer({ role: 'SUPER_ADMIN', is_active: true, must_change_credentials: false }, async (url, state) => {
    const base = `${url}/api/opportunity-publications/opportunity-1`;
    const preview = await fetch(`${base}/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ eligibility: { branches: ['CSE'], maximum_backlogs: 0 } }) });
    const previewBody = await preview.json();
    assert.equal(preview.status, 200);
    assert.equal(previewBody.data.eligible_count, 1);
    assert.equal(previewBody.data.recipients[0].university_roll_number, 'SYNTH-1');
    const draft = await fetch(`${base}/draft`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ eligibility: { branches: ['CSE'], maximum_backlogs: 0 } }) });
    assert.equal(draft.status, 200);
    assert.deepEqual(JSON.parse(state().publication.eligibility_json), { college_names: [], campus_types: [], branches: ['CSE'], programs: [], graduation_batches: [], maximum_backlogs: 0 });
    const published = await fetch(`${base}/publish`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }) });
    assert.equal(published.status, 200);
    assert.equal(state().publication.publication_status, 'PUBLISHED');
    assert.equal(state().audits.length, 2);
  });
});

test('publishing refuses when final confirmation or a valid draft is missing', async () => {
  await withPublicationServer({ role: 'SUPER_ADMIN', is_active: true }, async (url, state) => {
    const response = await fetch(`${url}/api/opportunity-publications/opportunity-1/publish`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: false }) });
    assert.equal(response.status, 400);
    assert.equal(state().publication.publication_status, 'DRAFT');
  });
});

test('student endpoints bind responses to the authenticated profile and reject client student IDs', async () => {
  const context = { user: { $id: 'auth-student-1' }, student: student(), role: 'STUDENT' };
  const calls = [];
  const app = express(); app.use(express.json());
  const router = createStudentRouter({
    resolveStudentIdentity: async () => context,
    updateProfile: async () => context.student,
    recordProfileAudit: async () => undefined,
    placementService: {
      listOpportunities: async (record) => { calls.push(['list', record.$id]); return []; },
      getOpportunity: async (_record, id) => ({ id }),
      listResponses: async (record) => { calls.push(['responses', record.$id]); return []; },
      saveResponse: async (record, id, status, userId) => { calls.push(['save', record.$id, id, status, userId]); return { response_status: status }; },
    },
  });
  app.use('/api/student', router); app.use('/api/student', studentRouteErrorHandler);
  const server = app.listen(0);
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}/api/student`;
    const list = await fetch(`${baseUrl}/opportunities`, { headers: { Authorization: 'Bearer test-jwt' } });
    assert.equal(list.status, 200);
    const attempted = await fetch(`${baseUrl}/opportunities/opportunity-1/response`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-jwt' }, body: JSON.stringify({ response_status: 'INTERESTED', student_id: 'student-2' }) });
    assert.equal(attempted.status, 400);
    const valid = await fetch(`${baseUrl}/opportunities/opportunity-1/response`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-jwt' }, body: JSON.stringify({ response_status: 'INTERESTED' }) });
    assert.equal(valid.status, 200);
    assert.deepEqual(calls.at(-1), ['save', 'student-1', 'opportunity-1', 'INTERESTED', 'auth-student-1']);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

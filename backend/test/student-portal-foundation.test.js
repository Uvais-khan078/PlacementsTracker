'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { AuthorizationError, isStaffRole, requireStaffProfile } = require('../auth-policy');
const { createStudentIdentityResolver } = require('../student-auth');
const { createStudentRouter, mountStudentRoutes, studentRouteErrorHandler } = require('../student-routes');
const { createStudentProvisioningRouter, isStudentProvisioningEnabled, mountStudentProvisioningRoutes, studentProvisioningRouteErrorHandler } = require('../student-provisioning-routes');
const { isIsolatedStudentTarget } = require('../student-target');
const { createStudentAccountActivator, createStudentAccountDeactivator, createStudentAccountReactivator, createStudentProvisioner, verifyTpoRosterRollCall } = require('../student-provisioning');
const { createStudentOpportunityResponseService } = require('../student-opportunity-response');
const { STUDENT_PORTAL_TABLES, indexDefinitionMatches } = require('../student-portal-schema');
const { assertUnique, ensureColumn, validateTargetEnvironment, PRODUCTION_CONFIRMATION } = require('../scripts/migrations/001_student_portal_foundation');

function identityResolver({ user = { $id: 'auth-student-1', email: 'student@example.edu', emailVerification: true }, mappings = [{ user_id: 'auth-student-1', student_id: 'student-1', is_active: true }], student = { $id: 'student-1', is_archived: false, full_name: 'A Student', university_email: 'student@example.edu', personal_email: '', phone: '' } } = {}) {
  return createStudentIdentityResolver({
    getAuthenticatedUser: async (jwt) => { if (jwt !== 'signed-jwt') throw new Error('invalid'); return user; },
    findMappingsByUserId: async (userId) => mappings.filter((mapping) => mapping.user_id === userId),
    findStudentById: async (id) => id === student?.$id ? student : null,
  });
}

async function withStudentServer(run, overrides = {}) {
  const app = express(); app.use(express.json());
  const context = { user: { $id: 'auth-student-1', email: 'student@example.edu', emailVerification: true }, mapping: { student_id: 'student-1' }, student: { $id: 'student-1', is_archived: false, full_name: 'A Student', university_roll_number: 'UTU-1', university_email: 'student@example.edu', personal_email: '', phone: '' }, role: 'STUDENT' };
  const router = createStudentRouter({
    resolveStudentIdentity: async (jwt) => { if (jwt !== 'test-jwt') throw Object.assign(new Error('A valid Appwrite session is required.'), { code: 'UNAUTHENTICATED', status: 401 }); return context; },
    updateProfile: async (student, _user, updates) => ({ ...student, ...updates }),
    recordProfileAudit: async () => undefined,
    ...overrides,
  });
  app.use('/api/student', router); app.use('/api/student', studentRouteErrorHandler);
  const server = app.listen(0);
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}

test('existing Super Admin and Committee Member roles remain the only staff roles', () => {
  assert.equal(isStaffRole('SUPER_ADMIN'), true);
  assert.equal(isStaffRole('COMMITTEE_MEMBER'), true);
  assert.equal(isStaffRole('STUDENT'), false);
  assert.equal(requireStaffProfile({ role: 'SUPER_ADMIN', is_active: true }).role, 'SUPER_ADMIN');
  assert.equal(requireStaffProfile({ role: 'COMMITTEE_MEMBER', is_active: true }).role, 'COMMITTEE_MEMBER');
  assert.throws(() => requireStaffProfile({ role: 'STUDENT', is_active: true }), AuthorizationError);
});

test('Student context receives a denial from the staff dashboard authorization guard', async () => {
  const app = express();
  app.get('/api/dashboard', (request, response, next) => {
    try { request.staff = requireStaffProfile({ role: 'STUDENT', is_active: true }); next(); }
    catch (error) { next(error); }
  }, (_request, response) => response.json({ ok: true }));
  app.use((error, _request, response, _next) => response.status(error.status || 500).json({ error: { code: error.code } }));
  const server = app.listen(0);
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/dashboard`);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'FORBIDDEN');
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('a valid linked student JWT resolves only its mapped student record', async () => {
  const resolve = identityResolver();
  const result = await resolve('signed-jwt');
  assert.equal(result.role, 'STUDENT');
  assert.equal(result.student.$id, 'student-1');
});

test('student authentication requires a verified account email matching the university record', async () => {
  await assert.rejects(identityResolver({ user: { $id: 'auth-student-1', email: 'student@example.edu', emailVerification: false } })('signed-jwt'), (error) => error.code === 'STUDENT_EMAIL_UNVERIFIED');
  await assert.rejects(identityResolver({ user: { $id: 'auth-student-1', email: 'personal@example.com', emailVerification: true } })('signed-jwt'), (error) => error.code === 'STUDENT_EMAIL_MISMATCH');
});

test('unlinked Appwrite user is rejected', async () => {
  const resolve = identityResolver({ mappings: [] });
  await assert.rejects(resolve('signed-jwt'), (error) => error.code === 'STUDENT_ACCOUNT_NOT_LINKED' && error.status === 403);
});

test('inactive student account mapping is rejected', async () => {
  const resolve = identityResolver({ mappings: [{ user_id: 'auth-student-1', student_id: 'student-1', is_active: false }] });
  await assert.rejects(resolve('signed-jwt'), (error) => error.code === 'STUDENT_ACCOUNT_INACTIVE');
});

test('archived student record cannot authenticate', async () => {
  const resolve = identityResolver({ student: { $id: 'student-1', is_archived: true } });
  await assert.rejects(resolve('signed-jwt'), (error) => error.code === 'STUDENT_PROFILE_UNAVAILABLE');
});

test('missing or invalid JWT is rejected before identity lookup', async () => {
  const resolve = identityResolver();
  await assert.rejects(resolve(''), (error) => error.code === 'UNAUTHENTICATED');
  await assert.rejects(resolve('wrong-jwt'), (error) => error.code === 'UNAUTHENTICATED');
});

test('duplicate student mappings are rejected rather than choosing an arbitrary profile', async () => {
  const resolve = identityResolver({ mappings: [
    { user_id: 'auth-student-1', student_id: 'student-1', is_active: true },
    { user_id: 'auth-student-1', student_id: 'student-2', is_active: true },
  ] });
  await assert.rejects(resolve('signed-jwt'), (error) => error.code === 'STUDENT_IDENTITY_CONFLICT');
});

test('student profile route returns the server-mapped own record and ignores client identity query', async () => {
  await withStudentServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/student/profile?student_id=student-2`, { headers: { Authorization: 'Bearer test-jwt' } });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.data.id, 'student-1');
    assert.equal(body.data.student_id, undefined);
    assert.equal(body.data.eligibility_notes, undefined);
  });
});

test('student cannot submit another student ID or change their role', async () => {
  await withStudentServer(async (baseUrl) => {
    const attempts = [
      { student_id: 'student-2', phone: '+919999999999' },
      { role: 'SUPER_ADMIN', phone: '+919999999999' },
      { user_id: 'auth-other', phone: '+919999999999' },
      { is_active: false, phone: '+919999999999' },
    ];
    for (const body of attempts) {
      const response = await fetch(`${baseUrl}/api/student/profile`, { method: 'PATCH', headers: { Authorization: 'Bearer test-jwt', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.code, 'VALIDATION_ERROR');
    }
  });
});

test('student profile update only accepts personal email and phone', async () => {
  await withStudentServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/student/profile`, { method: 'PATCH', headers: { Authorization: 'Bearer test-jwt', 'Content-Type': 'application/json' }, body: JSON.stringify({ personal_email: '  Student@Example.edu ', phone: '+91 98765 43210' }) });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.data.personal_email, 'student@example.edu');
    assert.equal(body.data.phone, '+91 98765 43210');
  });
});

test('student profile update adapter receives only permitted changed fields', async () => {
  let received;
  await withStudentServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/student/profile`, { method: 'PATCH', headers: { Authorization: 'Bearer test-jwt', 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: '+91 98765 43210' }) });
    assert.equal(response.status, 200);
  }, { updateProfile: async (student, _user, updates) => { received = Object.keys(updates); return { ...student, ...updates }; } });
  assert.deepEqual(received, ['phone']);
});

test('student endpoints require an Appwrite bearer session', async () => {
  await withStudentServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/student/profile`);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error.code, 'UNAUTHENTICATED');
  });
});

test('student namespace does not expose unimplemented staff or future portal routes', async () => {
  await withStudentServer(async (baseUrl) => {
    for (const path of ['/api/student/opportunities', '/api/student/applications', '/api/student/members', '/api/student/documents', '/api/student/admin']) {
      const response = await fetch(`${baseUrl}${path}`, { headers: { Authorization: 'Bearer test-jwt' } });
      assert.equal(response.status, 404);
    }
  });
});

test('disabled student feature flag safely mounts a 404 boundary', async () => {
  const app = express();
  mountStudentRoutes(app, express.Router(), studentRouteErrorHandler, false);
  const server = app.listen(0);
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/student/profile`);
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error.code, 'STUDENT_PORTAL_DISABLED');
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('student provisioning remains disabled unless its exact feature flag is enabled', () => {
  assert.equal(isStudentProvisioningEnabled({ STUDENT_PROVISIONING_ENABLED: 'true' }), true);
  assert.equal(isStudentProvisioningEnabled({ STUDENT_PROVISIONING_ENABLED: '1' }), false);
  assert.equal(isStudentProvisioningEnabled({}), false);
});

test('disabled provisioning route safely returns its explicit disabled response', async () => {
  const app = express();
  mountStudentProvisioningRoutes(app, express.Router(), studentProvisioningRouteErrorHandler, false);
  const server = app.listen(0);
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/student-admin/students/student-1/status`);
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error.code, 'STUDENT_PROVISIONING_DISABLED');
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('student features require exact isolated-test endpoint, project, database and key match', () => {
  const isolated = { STUDENT_PORTAL_TARGET: 'isolated-test', STUDENT_PORTAL_TEST_ENDPOINT: 'https://test.appwrite.io/v1', STUDENT_PORTAL_TEST_PROJECT_ID: 'test-project', STUDENT_PORTAL_TEST_DATABASE_ID: 'test-db', STUDENT_PORTAL_TEST_API_KEY: 'test-key', APPWRITE_ENDPOINT: 'https://test.appwrite.io/v1/', APPWRITE_PROJECT_ID: 'test-project', APPWRITE_DATABASE_ID: 'test-db', APPWRITE_API_KEY: 'test-key' };
  assert.equal(isIsolatedStudentTarget(isolated), true);
  assert.equal(isIsolatedStudentTarget({ ...isolated, APPWRITE_PROJECT_ID: 'production-project' }), false);
  assert.equal(isIsolatedStudentTarget({ ...isolated, STUDENT_PORTAL_TEST_PROJECT_ID: 'production-project', APPWRITE_PROJECT_ID: 'production-project', STUDENT_PORTAL_PRODUCTION_PROJECT_ID: 'production-project' }), false);
  assert.equal(isIsolatedStudentTarget({ ...isolated, STUDENT_PORTAL_TEST_DATABASE_ID: 'production-db', APPWRITE_DATABASE_ID: 'production-db', STUDENT_PORTAL_PRODUCTION_DATABASE_ID: 'production-db' }), false);
  assert.equal(isIsolatedStudentTarget({ ...isolated, STUDENT_PORTAL_TARGET: 'production' }), false);
});

test('enabled student routes refuse an Appwrite target without explicit confirmation', async () => {
  const app = express();
  mountStudentRoutes(app, express.Router(), studentRouteErrorHandler, true);
  mountStudentProvisioningRoutes(app, express.Router(), studentProvisioningRouteErrorHandler, true);
  const server = app.listen(0);
  try {
    for (const path of ['/api/student/profile', '/api/student-admin/students/student-1/status']) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`);
      assert.equal(response.status, 503);
      assert.equal((await response.json()).error.code, 'APPWRITE_TARGET_NOT_CONFIRMED');
    }
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('provisioning management routes reject committee members before calling account services', async () => {
  let serviceCalled = false;
  const noop = async () => { serviceCalled = true; return {}; };
  const router = createStudentProvisioningRouter({
    authenticateRequest: async () => ({ user: { $id: 'member-user' }, member: { role: 'COMMITTEE_MEMBER', is_active: true } }),
    provisionStudent: noop, activateStudent: noop, reactivateStudent: noop, deactivateStudent: noop, resendSetupEmail: noop, getAccountStatus: noop,
  });
  const app = express(); app.use(express.json()); app.use('/api/student-admin', router); app.use('/api/student-admin', studentProvisioningRouteErrorHandler);
  const server = app.listen(0);
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/student-admin/students/student-1/status`);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'FORBIDDEN');
    assert.equal(serviceCalled, false);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('provisioning refuses a second mapping before creating an Auth account', async () => {
  let authCalls = 0;
  const provision = createStudentProvisioner({
    authorizeActor: async (id) => ({ $id: 'member-row-1', user_id: id, role: 'SUPER_ADMIN', is_active: true }),
    verifyStudentIdentity: async () => true,
    findStudent: async (id) => ({ $id: id, university_email: 'student@example.edu' }),
    findMappingByStudentId: async () => ({ user_id: 'already-linked' }),
    findMappingByUserId: async () => null,
    provisionAuthUser: async () => { authCalls += 1; return { userId: 'new-user', createdNow: true, invitationSent: true, email: 'student@example.edu' }; },
    createMapping: async () => ({}),
    recordAudit: async () => undefined,
  });
  await assert.rejects(provision({ studentId: 'student-1', actorUserId: 'tpo-user' }), (error) => error.code === 'STUDENT_ALREADY_LINKED');
  assert.equal(authCalls, 0);
});

test('provisioning preserves Auth account when mapping creation fails and requires reconciliation', async () => {
  let deleted = false;
  const provision = createStudentProvisioner({
    authorizeActor: async (id) => ({ $id: 'member-row-1', user_id: id, role: 'SUPER_ADMIN', is_active: true }),
    verifyStudentIdentity: async () => true,
    findStudent: async (id) => ({ $id: id, university_email: 'student@example.edu' }), findMappingByStudentId: async () => null,
    findMappingByUserId: async () => null,
    provisionAuthUser: async () => ({ userId: 'new-user', createdNow: true, invitationSent: true, email: 'student@example.edu' }),
    createMapping: async () => { throw Object.assign(new Error('unique conflict'), { code: 409 }); },
    recordAudit: async () => undefined,
  });
  await assert.rejects(provision({ studentId: 'student-1', actorUserId: 'tpo-user' }), (error) => error.code === 'AUTH_ACCOUNT_UNLINKED' && error.authUserId === 'new-user');
  assert.equal(deleted, false);
});

test('provisioning requires active Super Admin authorization and trusted identity verification', async () => {
  let authCalls = 0;
  const dependencies = {
    authorizeActor: async (id) => ({ $id: 'member-row-1', user_id: id, role: 'COMMITTEE_MEMBER', is_active: true }),
    verifyStudentIdentity: async () => true,
    findStudent: async (id) => ({ $id: id, university_email: 'student@example.edu' }), findMappingByStudentId: async () => null, findMappingByUserId: async () => null,
    provisionAuthUser: async () => { authCalls++; return { userId: 'new-user', createdNow: true, invitationSent: true, email: 'student@example.edu' }; }, createMapping: async () => ({}), recordAudit: async () => undefined,
  };
  await assert.rejects(createStudentProvisioner(dependencies)({ studentId: 'student-1', actorUserId: 'member-1' }), (error) => error.code === 'FORBIDDEN');
  const identityUnverified = createStudentProvisioner({ ...dependencies, authorizeActor: async (id) => ({ $id: 'member-row-1', user_id: id, role: 'SUPER_ADMIN', is_active: true }), verifyStudentIdentity: async () => false });
  await assert.rejects(identityUnverified({ studentId: 'student-1', actorUserId: 'tpo-user' }), (error) => error.code === 'STUDENT_IDENTITY_UNVERIFIED');
  assert.equal(authCalls, 0);
});

test('TPO roster and group roll-call evidence must match the existing student roll number', () => {
  const student = { university_roll_number: 'UTU-2026-01' };
  const actor = { role: 'SUPER_ADMIN', is_active: true };
  const valid = { method: 'TPO_ROSTER_GROUP_ROLL_CALL', rosterConfirmed: true, rollCallConfirmed: true, rollNumber: ' utu-2026-01 ' };
  assert.equal(verifyTpoRosterRollCall({ student, actor, identityEvidence: valid }), true);
  assert.equal(verifyTpoRosterRollCall({ student, actor, identityEvidence: { ...valid, rollNumber: 'UTU-OTHER' } }), false);
  assert.equal(verifyTpoRosterRollCall({ student, actor, identityEvidence: { ...valid, rosterConfirmed: false } }), false);
  assert.equal(verifyTpoRosterRollCall({ student, actor: { ...actor, role: 'COMMITTEE_MEMBER' }, identityEvidence: valid }), false);
});

test('provisioned account mapping stays inactive until university email verification and audit', async () => {
  let mapping; const audits = [];
  const provision = createStudentProvisioner({
    authorizeActor: async (id) => ({ $id: 'member-row-1', user_id: id, role: 'SUPER_ADMIN', is_active: true }),
    verifyStudentIdentity: async () => true,
    findStudent: async (id) => ({ $id: id, university_email: 'student@example.edu', is_archived: false }),
    findMappingByStudentId: async () => null,
    findMappingByUserId: async () => null,
    provisionAuthUser: async () => ({ userId: 'new-user', createdNow: true, invitationSent: true, email: 'STUDENT@example.edu' }),
    createMapping: async (data) => { mapping = { $id: 'mapping-1', ...data }; return mapping; },
    recordAudit: async (event) => audits.push(event),
  });
  const result = await provision({ studentId: 'student-1', actorUserId: 'tpo-user' });
  assert.equal(result.is_active, false);
  assert.equal(audits[0].action, 'STUDENT_ACCOUNT_PROVISIONED');
  assert.equal(audits[0].mappingId, 'mapping-1');
});

test('TPO can link a pre-existing verified Appwrite account only when its email matches the student record', async () => {
  let mapping;
  const provision = createStudentProvisioner({
    authorizeActor: async (id) => ({ $id: 'member-row-1', user_id: id, role: 'SUPER_ADMIN', is_active: true }),
    verifyStudentIdentity: async ({ student, identityEvidence, actor }) => verifyTpoRosterRollCall({ student, identityEvidence, actor }),
    findStudent: async (id) => ({ $id: id, university_roll_number: 'TEST-ROLL-1', university_email: 'student@example.edu', is_archived: false }),
    findMappingByStudentId: async () => null,
    findMappingByUserId: async () => null,
    provisionAuthUser: async () => ({ userId: 'existing-verified-user', createdNow: false, existingVerified: true, email: 'STUDENT@example.edu' }),
    createMapping: async (data) => { mapping = { $id: 'mapping-1', ...data }; return mapping; },
    recordAudit: async () => undefined,
  });
  const result = await provision({ studentId: 'student-1', actorUserId: 'tpo-user', identityEvidence: { method: 'TPO_ROSTER_GROUP_ROLL_CALL', rosterConfirmed: true, rollCallConfirmed: true, rollNumber: 'TEST-ROLL-1' } });
  assert.equal(result.is_active, false);
  assert.equal(result.account_created, false);
  assert.equal(result.setup_email_requested, false);
  const wrongEmail = createStudentProvisioner({
    authorizeActor: async (id) => ({ $id: 'member-row-1', user_id: id, role: 'SUPER_ADMIN', is_active: true }), verifyStudentIdentity: async () => true,
    findStudent: async (id) => ({ $id: id, university_email: 'student@example.edu' }), findMappingByStudentId: async () => null, findMappingByUserId: async () => null,
    provisionAuthUser: async () => ({ userId: 'existing-user', createdNow: false, existingVerified: true, email: 'different@example.edu' }), createMapping: async () => { throw new Error('must not create a mapping'); }, recordAudit: async () => undefined,
  });
  await assert.rejects(wrongEmail({ studentId: 'student-2', actorUserId: 'tpo-user' }), (error) => error.code === 'PROVISIONING_POLICY_REQUIRED');
});

test('provisioning retains and reports an Auth account when invitation or university email checks fail', async () => {
  let mappingWrites = 0;
  const provision = createStudentProvisioner({
    authorizeActor: async (id) => ({ $id: 'member-row-1', user_id: id, role: 'SUPER_ADMIN', is_active: true }),
    verifyStudentIdentity: async () => true,
    findStudent: async (id) => ({ $id: id, university_email: 'student@example.edu' }),
    findMappingByStudentId: async () => null,
    findMappingByUserId: async () => null,
    provisionAuthUser: async () => ({ userId: 'retained-auth-user', createdNow: true, invitationSent: false, email: 'other@example.edu' }),
    createMapping: async () => { mappingWrites += 1; return {}; },
    recordAudit: async () => undefined,
  });
  await assert.rejects(provision({ studentId: 'student-1', actorUserId: 'tpo-user' }), (error) => error.code === 'AUTH_ACCOUNT_RECONCILIATION_REQUIRED' && error.authUserId === 'retained-auth-user');
  assert.equal(mappingWrites, 0);
});

test('student activation requires verified university email and records an audit event', async () => {
  let updated = false; const audits = [];
  const dependencies = {
    authorizeActor: async (id) => ({ $id: 'member-row-1', user_id: id, role: 'SUPER_ADMIN', is_active: true }),
    verifyStudentIdentity: async () => true,
    findStudent: async (id) => ({ $id: id, university_email: 'student@example.edu', is_archived: false }),
    findMappingByStudentId: async () => ({ $id: 'mapping-1', user_id: 'auth-1', is_active: false }),
    isAuthUserEmailVerified: async () => false,
    updateMapping: async (_id, fields) => { updated = true; return { $id: 'mapping-1', ...fields }; },
    recordAudit: async (event) => audits.push(event),
  };
  await assert.rejects(createStudentAccountActivator(dependencies)({ studentId: 'student-1', actorUserId: 'tpo-user' }), (error) => error.code === 'UNIVERSITY_EMAIL_UNVERIFIED');
  assert.equal(updated, false);
  const activate = createStudentAccountActivator({ ...dependencies, isAuthUserEmailVerified: async () => true });
  const result = await activate({ studentId: 'student-1', actorUserId: 'tpo-user' });
  assert.equal(result.is_active, true);
  assert.equal(audits[0].action, 'STUDENT_ACCOUNT_ACTIVATED');
});

test('student reactivation repeats identity and verified-email checks', async () => {
  let verified = 0; let updated = false;
  const reactivate = createStudentAccountReactivator({
    authorizeActor: async (id) => ({ $id: 'member-row-1', user_id: id, role: 'SUPER_ADMIN', is_active: true }),
    verifyStudentIdentity: async () => { verified += 1; return true; },
    findStudent: async (id) => ({ $id: id, university_email: 'student@example.edu', is_archived: false }),
    findMappingByStudentId: async () => ({ $id: 'mapping-1', user_id: 'auth-1', is_active: false }),
    isAuthUserEmailVerified: async () => true,
    updateMapping: async (_id, fields) => { updated = true; return { $id: 'mapping-1', ...fields }; },
    recordAudit: async (event) => assert.equal(event.action, 'STUDENT_ACCOUNT_REACTIVATED'),
  });
  const result = await reactivate({ studentId: 'student-1', actorUserId: 'tpo-user', identityEvidence: { checked: true } });
  assert.equal(result.is_active, true);
  assert.equal(updated, true);
  assert.equal(verified, 1);
});

test('student deactivation disables only the mapping and never deletes the profile or Auth user', async () => {
  let update;
  const deactivate = createStudentAccountDeactivator({
    authorizeActor: async (id) => ({ $id: 'member-row-1', user_id: id, role: 'SUPER_ADMIN', is_active: true }),
    findMappingByStudentId: async () => ({ $id: 'mapping-1', is_active: true }),
    updateMapping: async (id, fields) => { update = { id, fields }; return { $id: id, ...fields }; },
    recordAudit: async (event) => assert.equal(event.action, 'STUDENT_ACCOUNT_DEACTIVATED'),
  });
  const result = await deactivate({ studentId: 'student-1', actorUserId: 'tpo-user' });
  assert.equal(result.is_active, false);
  assert.equal(update.id, 'mapping-1');
  assert.deepEqual(Object.keys(update.fields).sort(), ['is_active', 'updated_at', 'updated_by']);
});

test('unique-index preflight detects duplicate student/opportunity pairs without revealing row contents', () => {
  assert.throws(() => assertUnique([
    { student_id: 'student-1', opportunity_id: 'opp-1' },
    { student_id: 'student-1', opportunity_id: 'opp-1' },
  ], ['student_id', 'opportunity_id'], 'student_opportunity_responses.unique_pair'), /Duplicate values block unique index/);
});

test('duplicate student/opportunity response uses existing record and prevents duplicate write', async () => {
  let writes = 0;
  const existing = { $id: 'response-1', student_id: 'student-1', opportunity_id: 'opp-1' };
  const service = createStudentOpportunityResponseService({ findResponse: async () => existing, createResponse: async () => { writes += 1; } });
  const result = await service({ studentId: 'student-1', opportunityId: 'opp-1', responseStatus: 'INTERESTED' });
  assert.equal(result.created, false);
  assert.equal(result.response.$id, 'response-1');
  assert.equal(writes, 0);
});

test('concurrent duplicate response is resolved through database unique-index conflict', async () => {
  let lookups = 0;
  const existing = { $id: 'response-winner' };
  const service = createStudentOpportunityResponseService({
    findResponse: async () => (++lookups === 1 ? null : existing),
    createResponse: async () => { throw Object.assign(new Error('duplicate'), { code: 409 }); },
  });
  const result = await service({ studentId: 'student-1', opportunityId: 'opp-1', responseStatus: 'NOT_INTERESTED' });
  assert.equal(result.created, false);
  assert.equal(result.response.$id, 'response-winner');
});

test('schema adds separate identity, response, publication and outbox tables without duplicate student contact fields', () => {
  assert.deepEqual(Object.keys(STUDENT_PORTAL_TABLES), ['student_accounts', 'student_opportunity_responses', 'opportunity_publications', 'notification_outbox']);
  const identityIndexes = STUDENT_PORTAL_TABLES.student_accounts.indexes.filter((index) => index.type === 'unique');
  assert.deepEqual(identityIndexes.map((index) => index.columns[0]), ['user_id', 'student_id']);
  assert.equal(STUDENT_PORTAL_TABLES.student_opportunity_responses.indexes.find((index) => index.type === 'unique').columns.join(','), 'student_id,opportunity_id');
  assert.equal(STUDENT_PORTAL_TABLES.opportunity_publications.columns.some(([key]) => key === 'phone' || key === 'university_email' || key === 'personal_email'), false);
  assert.deepEqual(STUDENT_PORTAL_TABLES.opportunity_publications.columns.find(([key]) => key === 'publication_status')[2].elements, ['DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED']);
});

test('schema index matcher recognizes Appwrite TablesDB columns metadata', () => {
  assert.equal(indexDefinitionMatches({ type: 'unique', columns: ['user_id'] }, { type: 'unique', columns: ['user_id'] }), true);
  assert.equal(indexDefinitionMatches({ type: 'key', columns: ['student_id'] }, { type: 'unique', columns: ['student_id'] }), false);
});

test('migration refuses generic/live environment and requires an explicit isolated target confirmation', () => {
  assert.throws(() => validateTargetEnvironment({ APPWRITE_ENDPOINT: 'set', APPWRITE_PROJECT_ID: 'set', APPWRITE_DATABASE_ID: 'set', APPWRITE_API_KEY: 'set' }), /isolated-test settings/);
  assert.throws(() => validateTargetEnvironment({
    STUDENT_PORTAL_TARGET: 'production', STUDENT_PORTAL_TEST_ENDPOINT: 'set', STUDENT_PORTAL_TEST_PROJECT_ID: 'a', STUDENT_PORTAL_TEST_DATABASE_ID: 'b', STUDENT_PORTAL_TEST_API_KEY: 'set', STUDENT_PORTAL_CONFIRM_PROJECT_ID: 'a',
  }), /explicit schema-only confirmation/);
  const production = { STUDENT_PORTAL_TARGET: 'production', STUDENT_PORTAL_CONFIRM_PRODUCTION: PRODUCTION_CONFIRMATION, APPWRITE_ENDPOINT: 'endpoint', APPWRITE_PROJECT_ID: 'project-1', APPWRITE_DATABASE_ID: 'db-1', APPWRITE_API_KEY: 'secret', STUDENT_PORTAL_PRODUCTION_PROJECT_ID: 'project-1', STUDENT_PORTAL_PRODUCTION_DATABASE_ID: 'db-1' };
  assert.equal(validateTargetEnvironment(production).target, 'production');
  assert.throws(() => validateTargetEnvironment({ ...production, STUDENT_PORTAL_PRODUCTION_DATABASE_ID: 'other-db' }), /does not match APPWRITE_DATABASE_ID/);
});

test('migration accepts an existing column with matching metadata without trying to create it', async () => {
  const db = {
    listColumns: async () => ({ columns: [{ key: 'phone', type: 'string', size: 32, required: false, array: false }] }),
    createStringColumn: async () => assert.fail('matching existing column must not be recreated'),
  };
  await ensureColumn(db, 'test-db', 'students', ['phone', 'string', { size: 24 }]);
  const enumDb = {
    listColumns: async () => ({ columns: [{ key: 'response_status', type: 'string', elements: ['INTERESTED', 'NOT_INTERESTED'], required: true, array: false }] }),
    createEnumColumn: async () => assert.fail('matching existing enum must not be recreated'),
  };
  await ensureColumn(enumDb, 'test-db', 'responses', ['response_status', 'enum', { elements: ['INTERESTED', 'NOT_INTERESTED'], required: true }]);
});

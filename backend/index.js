'use strict';

require('dotenv').config({ path: process.env.DOTENV_CONFIG_PATH || '.env' });

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const { router: apiRouter, errorHandler, setOpportunityUpdateNotifier, setApplicationStatusChangeNotifier } = require('./routes');
const { adminTables, adminUsers, adminStorage, adminMessaging, authenticateRequest, databaseId, getAuthenticatedUser, missingConfiguration, recruitmentBucketId, sdk } = require('./appwrite');
const { STUDENT_FIRST_LOGIN_LABEL, createStudentIdentityResolver } = require('./student-auth');
const { createStudentRouter, isStudentPortalEnabled, mountStudentRoutes, studentRouteErrorHandler } = require('./student-routes');
const { buildStudentRecoveryRedirectUrl, createStudentAccountActivator, createStudentAccountDeactivator, createStudentAccountReactivator, createStudentProvisioner, createStudentSetupEmailResender, verifyTpoRosterRollCall } = require('./student-provisioning');
const { createStudentProvisioningRouter, isStudentProvisioningEnabled, mountStudentProvisioningRoutes, studentProvisioningRouteErrorHandler } = require('./student-provisioning-routes');
const { checkStudentEligibility, validateEligibilityCriteria } = require('./opportunity-eligibility');
const { createStudentPlacementService } = require('./student-placement-service');
const { createOpportunityPublicationRouter, isOpportunityPublishingEnabled, mountOpportunityPublicationRoutes, opportunityPublicationErrorHandler } = require('./opportunity-publication-routes');
const { createStudentApplicationService } = require('./student-application-service');
const { createStudentNotificationService } = require('./student-notification-service');
const { createStudentResumeService } = require('./student-resume-service');
const { createResumeQuotaFromEnvironment } = require('./student-resume-quota');
const { createStudentEmailNotificationService } = require('./student-email-notification');
const { applicationManagementErrorHandler, createApplicationManagementRouter } = require('./application-management-routes');
const { isStudentPortalTargetConfigured } = require('./student-target');
const { createStudentPasswordSetupRouter, mountStudentPasswordSetupRoutes, studentPasswordSetupErrorHandler } = require('./student-password-setup');

const app = express();
const port = Number(process.env.PORT || 5000);
const requireStudentEmailVerification = process.env.STUDENT_REQUIRE_EMAIL_VERIFICATION !== 'false';
const allowedOrigins = (process.env.FRONTEND_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim().replace(/\/$/, '').toLowerCase())
  .filter(Boolean);

const trustedProxyHops = process.env.TRUST_PROXY === '1' ? 1 : false;
app.set('trust proxy', trustedProxyHops);
app.use(helmet());
// Reflect the requesting origin when it is on the allow-list. Returning false
// from the CORS origin callback suppresses Access-Control-Allow-Origin, which
// browsers surface as an opaque network failure in the frontend.
app.use(cors({ origin: (origin, callback) => {
  if (!origin || allowedOrigins.includes(origin.replace(/\/$/, '').toLowerCase())) return callback(null, origin || false);
  return callback(null, false);
} }));
app.use('/api/auth/login-target', rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false, message: { ok: false, error: { code: 'RATE_LIMITED', message: 'Too many login attempts. Try again in 15 minutes.' } } }));
app.use(express.json({ limit: '1mb' }));
app.use('/api', (_request, response, next) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Pragma', 'no-cache');
  next();
});

app.get('/', (_request, response) => {
  response.json({ name: 'UKTech T&P API', status: 'running' });
});

app.get('/api/status', (_request, response) => {
  const configured = missingConfiguration.length === 0;
  response.status(configured ? 200 : 503).json({
    ok: configured,
    service: 'uktech-tp-backend',
    status: configured ? 'running' : 'configuration_required',
    ...(configured ? {} : { missingConfiguration }),
  });
});

app.get('/api/health', async (_request, response) => {
  if (missingConfiguration.length) {
    return response.status(503).json({ status: 'degraded', service: 'uktech-tp-backend', appwrite: { configured: false, missingConfiguration } });
  }
  let databaseReachable = false; let storageReady = false;
  const diagnostics = {};
  try { await adminTables.listRows({ databaseId, tableId: 'members', queries: [sdk.Query.limit(1)] }); databaseReachable = true; }
  catch (error) {
    const code = Number(error.code) || 0;
    diagnostics.database = { code: code || 'unknown', reason: code === 401 || code === 403 ? 'api_key_scope_or_project_access' : code === 404 ? 'database_or_members_table_not_found' : 'request_failed' };
    console.error(`Appwrite database health probe failed: ${code || 'unknown'}`);
  }
  try {
    const bucket = await adminStorage.getBucket({ bucketId: recruitmentBucketId });
    const permissions = bucket.$permissions || bucket.permissions || [];
    storageReady = Boolean(bucket.enabled && bucket.encryption && bucket.fileSecurity && permissions.length === 0);
  } catch (error) {
    const code = Number(error.code) || 0;
    diagnostics.storage = { code: code || 'unknown', reason: code === 401 || code === 403 ? 'api_key_scope_or_project_access' : code === 404 ? 'bucket_not_found' : 'request_failed' };
    console.error(`Appwrite Storage health probe failed: ${code || 'unknown'}`);
  }
  const ready = databaseReachable && storageReady;
  const studentTargetConfigured = isStudentPortalTargetConfigured();
  response.status(ready ? 200 : 503).json({ status: ready ? 'ok' : 'degraded', service: 'uktech-tp-backend', appwrite: { configured: true, databaseReachable, storageReady, ...(ready ? {} : { diagnostics }) }, studentPortal: { enabled: isStudentPortalEnabled() && studentTargetConfigured, provisioningEnabled: isStudentProvisioningEnabled() && studentTargetConfigured, targetConfigured: studentTargetConfigured, emailVerificationRequired: requireStudentEmailVerification, resumeUploadQuotaConfigured: Boolean(studentResumeQuota) }, timestamp: new Date().toISOString() });
});

const resolveStudentIdentity = createStudentIdentityResolver({
  getAuthenticatedUser,
  requireEmailVerification: requireStudentEmailVerification,
  findMappingsByUserId: async (userId) => {
    const result = await adminTables.listRows({ databaseId, tableId: 'student_accounts', queries: [sdk.Query.equal('user_id', [userId]), sdk.Query.limit(2)] });
    return result.rows;
  },
  findStudentById: async (studentId) => {
    try { return await adminTables.getRow(databaseId, 'students', studentId); }
    catch (error) { if (error.code === 404) return null; throw error; }
  },
});
let studentPlacementService;
let studentApplicationService;
const studentNotificationService = createStudentNotificationService({
  findByIdempotencyKey: async (key) => {
    const result = await adminTables.listRows({ databaseId, tableId: 'notification_outbox', queries: [sdk.Query.equal('idempotency_key', [key]), sdk.Query.limit(2)] });
    if (result.rows.length > 1) throw Object.assign(new Error('Duplicate notification idempotency rows need reconciliation.'), { code: 'NOTIFICATION_CONFLICT', status: 409 });
    return result.rows[0] || null;
  },
  createOutboxRow: async (data) => adminTables.createRow({ databaseId, tableId: 'notification_outbox', rowId: sdk.ID.unique(), data }),
  listForRecipient: async (studentId) => listTableRows('notification_outbox', [sdk.Query.equal('recipient_id', [studentId]), sdk.Query.orderDesc('created_at')], 500),
  listReadsForUser: async (userId) => listTableRows('notification_reads', [sdk.Query.equal('user_id', [userId])], 500),
  findRead: async (userId, notificationId) => {
    const result = await adminTables.listRows({ databaseId, tableId: 'notification_reads', queries: [sdk.Query.equal('user_id', [userId]), sdk.Query.equal('notification_id', [notificationId]), sdk.Query.limit(2)] });
    return result.rows[0] || null;
  },
  createRead: async (data) => adminTables.createRow({ databaseId, tableId: 'notification_reads', rowId: sdk.ID.unique(), data }),
});
const studentEmailNotificationService = createStudentEmailNotificationService({
  messaging: adminMessaging || { listProviders: async () => ({ providers: [] }), createEmail: async () => { throw new Error('Appwrite Messaging is not configured.'); } },
  sdk,
  enabled: process.env.STUDENT_EMAIL_NOTIFICATIONS_ENABLED === 'true',
  frontendOrigin: process.env.FRONTEND_ORIGIN || '',
});
const studentPlacementProxy = Object.fromEntries(['listOpportunities', 'getOpportunity', 'listResponses', 'saveResponse'].map((method) => [method, (...args) => studentPlacementService[method](...args)]));
const studentApplicationProxy = Object.fromEntries(['submit', 'list', 'get', 'withdraw'].map((method) => [method, (...args) => studentApplicationService[method](...args)]));
const studentNotificationProxy = Object.fromEntries(['list', 'markRead', 'markAllRead'].map((method) => [method, (...args) => studentNotificationService[method](...args)]));
const studentResumeQuota = createResumeQuotaFromEnvironment();
const studentResumeService = createStudentResumeService({ storage: adminStorage, bucketId: recruitmentBucketId, sdk, quota: studentResumeQuota });
const studentRouter = createStudentRouter({
  resolveStudentIdentity,
  updateProfile: async (student, user, updates) => adminTables.updateRow(databaseId, 'students', student.$id, {
    ...updates,
    updated_at: new Date().toISOString(),
    updated_by: user.$id,
  }),
  recordProfileAudit: async ({ user, studentId, changedFields }) => adminTables.createRow(databaseId, 'activity_logs', sdk.ID.unique(), {
    actor_user_id: user.$id, actor_role: 'STUDENT', action_type: 'UPDATE', entity_type: 'students', entity_id: studentId,
    old_values: JSON.stringify({ changed_fields: changedFields }), new_values: JSON.stringify({ changed_fields: changedFields }),
    changed_fields: changedFields, occurred_at: new Date().toISOString(), request_id: '', source: 'STUDENT_PORTAL', import_batch_id: '',
  }),
  placementService: studentPlacementProxy,
  applicationService: studentApplicationProxy,
  notificationService: studentNotificationProxy,
  resumeService: studentResumeService,
});

const appwriteAccountClient = new sdk.Account(new sdk.Client().setEndpoint(process.env.APPWRITE_ENDPOINT || '').setProject(process.env.APPWRITE_PROJECT_ID || ''));
async function listTableRows(tableId, queries = [], maxRows = 10000) {
  const rows = [];
  for (let offset = 0; offset < maxRows; offset += 500) {
    const result = await adminTables.listRows({ databaseId, tableId, queries: [...queries, sdk.Query.limit(Math.min(500, maxRows - offset)), sdk.Query.offset(offset)] });
    rows.push(...result.rows);
    if (result.rows.length < 500) break;
  }
  return rows;
}
async function readOpportunity(opportunityId) {
  try { return await adminTables.getRow({ databaseId, tableId: 'opportunities', rowId: opportunityId }); }
  catch (error) { if (Number(error.code) === 404) return null; throw error; }
}
async function findPublication(opportunityId) {
  const result = await adminTables.listRows({ databaseId, tableId: 'opportunity_publications', queries: [sdk.Query.equal('opportunity_id', [opportunityId]), sdk.Query.limit(2)] });
  if (result.rows.length > 1) throw Object.assign(new Error('Multiple publication rows exist for this opportunity; TPO reconciliation is required.'), { status: 409, code: 'PUBLICATION_CONFLICT' });
  return result.rows[0] || null;
}
async function previewEligibleRecipients(criteria) {
  const mappings = await listTableRows('student_accounts', [sdk.Query.equal('is_active', [true])]);
  const recipients = [];
  for (const mapping of mappings) {
    const student = await findStudentById(mapping.student_id);
    if (!student || student.is_archived === true || !checkStudentEligibility(student, criteria).eligible) continue;
    let authUser;
    try { authUser = await adminUsers.get({ userId: mapping.user_id }); } catch { continue; }
    if (authUser.emailVerification !== true || !student.university_email || authUser.email.trim().toLowerCase() !== student.university_email.trim().toLowerCase()) continue;
    recipients.push({ student_id: student.$id, full_name: student.full_name || '', university_roll_number: student.university_roll_number || '', university_email: student.university_email });
  }
  return { recipients };
}
studentPlacementService = createStudentPlacementService({
  listPublishedRecords: async () => {
    const publications = await listTableRows('opportunity_publications');
    const records = [];
    for (const publication of publications) {
      const opportunity = await readOpportunity(publication.opportunity_id);
      if (opportunity) records.push({ publication, opportunity });
    }
    return records;
  },
  getOpportunity: async (opportunityId) => readOpportunity(opportunityId),
  getCompany: async (companyId) => {
    try { return await adminTables.getRow({ databaseId, tableId: 'companies', rowId: companyId }); }
    catch (error) { if (Number(error.code) === 404) return null; throw error; }
  },
  listStudentResponses: async (studentId) => listTableRows('student_opportunity_responses', [sdk.Query.equal('student_id', [studentId])]),
  getStudentResponse: async (studentId, opportunityId) => {
    const result = await adminTables.listRows({ databaseId, tableId: 'student_opportunity_responses', queries: [sdk.Query.equal('student_id', [studentId]), sdk.Query.equal('opportunity_id', [opportunityId]), sdk.Query.limit(2)] });
    if (result.rows.length > 1) throw Object.assign(new Error('Duplicate student response rows require administrator reconciliation.'), { status: 409, code: 'RESPONSE_CONFLICT' });
    return result.rows[0] || null;
  },
  createStudentResponse: async (data) => adminTables.createRow({ databaseId, tableId: 'student_opportunity_responses', rowId: sdk.ID.unique(), data }),
  updateStudentResponse: async (rowId, data) => adminTables.updateRow({ databaseId, tableId: 'student_opportunity_responses', rowId, data }),
  auditResponse: async ({ userId, opportunityId, responseRecordId, previousStatus, responseStatus, occurredAt }) => adminTables.createRow({ databaseId, tableId: 'activity_logs', rowId: sdk.ID.unique(), data: {
    actor_user_id: userId, actor_role: 'STUDENT', action_type: previousStatus ? 'UPDATE' : 'CREATE', entity_type: 'student_opportunity_responses', entity_id: responseRecordId || opportunityId,
    old_values: JSON.stringify(previousStatus ? { response_status: previousStatus, opportunity_id: opportunityId } : null), new_values: JSON.stringify({ response_status: responseStatus, opportunity_id: opportunityId }),
    changed_fields: ['response_status'], occurred_at: occurredAt, request_id: '', source: 'STUDENT_PORTAL', import_batch_id: '',
  } }),
});
const recordApplicationHistory = async ({ application, actorUserId, actorRole, action, previousStatus, nextStatus, occurredAt }) => adminTables.createRow({ databaseId, tableId: 'activity_logs', rowId: sdk.ID.unique(), data: {
  actor_user_id: actorUserId, actor_role: actorRole, action_type: action, entity_type: 'applications', entity_id: application.$id,
  old_values: JSON.stringify(previousStatus ? { application_status: previousStatus } : null),
  new_values: JSON.stringify({ application_status: nextStatus }), changed_fields: ['application_status'],
  occurred_at: occurredAt, request_id: '', source: actorRole === 'STUDENT' ? 'STUDENT_PORTAL' : 'UI', import_batch_id: '',
} });
studentApplicationService = createStudentApplicationService({
  getEligibleOpportunity: (student, opportunityId) => studentPlacementService.getOpportunity(student, opportunityId),
  getOpportunity: async (opportunityId) => readOpportunity(opportunityId),
  getPublication: findPublication,
  getCompany: async (companyId) => {
    try { return await adminTables.getRow({ databaseId, tableId: 'companies', rowId: companyId }); }
    catch (error) { if (Number(error.code) === 404) return null; throw error; }
  },
  findApplication: async (studentId, opportunityId) => {
    const result = await adminTables.listRows({ databaseId, tableId: 'applications', queries: [sdk.Query.equal('student_id', [studentId]), sdk.Query.equal('opportunity_id', [opportunityId]), sdk.Query.limit(2)] });
    if (result.rows.length > 1) throw Object.assign(new Error('Duplicate student applications need administrator reconciliation.'), { code: 'APPLICATION_CONFLICT', status: 409 });
    return result.rows[0] || null;
  },
  listApplications: async (studentId) => listTableRows('applications', [sdk.Query.equal('student_id', [studentId]), sdk.Query.orderDesc('created_at')], 500),
  createApplication: async (data) => adminTables.createRow({ databaseId, tableId: 'applications', rowId: sdk.ID.unique(), data }),
  updateApplication: async (rowId, data) => adminTables.updateRow({ databaseId, tableId: 'applications', rowId, data: Object.fromEntries(Object.entries(data).filter(([key]) => !key.startsWith('$') && key !== 'id')) }),
  listApplicationHistory: async (applicationId) => {
    const rows = await listTableRows('activity_logs', [sdk.Query.equal('entity_type', ['applications']), sdk.Query.equal('entity_id', [applicationId]), sdk.Query.orderAsc('occurred_at')], 500);
    return rows.map((entry) => {
      let oldValues = {}; let newValues = {};
      try { oldValues = JSON.parse(entry.old_values || '{}') || {}; } catch { oldValues = {}; }
      try { newValues = JSON.parse(entry.new_values || '{}') || {}; } catch { newValues = {}; }
      const status = newValues.application_status || oldValues.application_status;
      return status ? { status, occurred_at: entry.occurred_at, action: entry.action_type } : null;
    }).filter(Boolean);
  },
  recordApplicationHistory,
  queueNotification: (event) => studentNotificationService.queueInApp(event),
});
setApplicationStatusChangeNotifier(({ application, previousStatus, nextStatus, actor }) => studentApplicationService.notifyStatusChange(application, actor, previousStatus, nextStatus));
setOpportunityUpdateNotifier(async ({ opportunity, changedFields, recipients }) => {
  if (!opportunity || !changedFields?.length) return;
  const publication = await findPublication(opportunity.$id);
  if (!publication || publication.publication_status !== 'PUBLISHED') return;
  const criteria = validateEligibilityCriteria(JSON.parse(publication.eligibility_json || '{}'));
  const eligible = recipients || (await previewEligibleRecipients(criteria)).recipients;
  const materialFields = new Set(['title', 'role_title', 'job_description_text', 'location', 'work_mode', 'openings_count', 'stipend_amount', 'salary_min', 'salary_max', 'compensation_notes', 'duration', 'start_date', 'application_deadline', 'eligible_branches', 'eligible_years', 'qualification', 'required_skills', 'selection_process']);
  if (!changedFields.some((field) => materialFields.has(field))) return;
  const timestampKey = opportunity.updated_at || new Date().toISOString();
  await Promise.all(eligible.map((recipient) => studentNotificationService.queueInApp({
    studentId: recipient.student_id, type: 'OPPORTUNITY_UPDATED', eventKey: `${opportunity.$id}:${timestampKey}`,
    relatedEntityType: 'OPPORTUNITY', relatedEntityId: opportunity.$id, title: 'Opportunity updated',
    message: `Important details changed for ${opportunity.role_title || opportunity.title}.`, details: { opportunity_id: opportunity.$id },
  })));
});
const findMemberByUserId = async (userId) => {
  const result = await adminTables.listRows({ databaseId, tableId: 'members', queries: [sdk.Query.equal('user_id', [userId]), sdk.Query.limit(2)] });
  return result.rows.length === 1 ? result.rows[0] : null;
};
const findStudentById = async (studentId) => {
  try { return await adminTables.getRow({ databaseId, tableId: 'students', rowId: studentId }); }
  catch (error) { if (error.code === 404) return null; throw error; }
};
const findMappingByStudentId = async (studentId) => {
  const result = await adminTables.listRows({ databaseId, tableId: 'student_accounts', queries: [sdk.Query.equal('student_id', [studentId]), sdk.Query.limit(2)] });
  return result.rows.length === 1 ? result.rows[0] : result.rows.length ? { conflict: true } : null;
};
const findMappingByUserId = async (userId) => {
  const result = await adminTables.listRows({ databaseId, tableId: 'student_accounts', queries: [sdk.Query.equal('user_id', [userId]), sdk.Query.limit(2)] });
  return result.rows.length === 1 ? result.rows[0] : result.rows.length ? { conflict: true } : null;
};
const recordStudentProvisioningAudit = async ({ action, actorUserId, studentId, mappingId, verificationMethod }) => {
  const occurredAt = new Date().toISOString();
  await adminTables.createRow({ databaseId, tableId: 'activity_logs', rowId: sdk.ID.unique(), data: {
    actor_user_id: actorUserId,
    actor_role: 'SUPER_ADMIN',
    action_type: action,
    entity_type: 'student_accounts',
    entity_id: mappingId || studentId,
    old_values: JSON.stringify({ student_id: studentId }),
    new_values: JSON.stringify({ student_id: studentId, mapping_id: mappingId, verification_method: verificationMethod || '', outcome: 'SUCCESS' }),
    changed_fields: ['is_active'],
    occurred_at: occurredAt,
    request_id: '',
    source: 'STUDENT_PROVISION',
    import_batch_id: '',
  } });
};
const studentProvisioningDependencies = {
  authorizeActor: findMemberByUserId,
  verifyStudentIdentity: verifyTpoRosterRollCall,
  findStudent: findStudentById,
  findMappingByStudentId,
  findMappingByUserId,
  provisionAuthUser: async ({ student }) => {
    const email = student.university_email.trim().toLowerCase();
    const matches = await adminUsers.list({ queries: [sdk.Query.equal('email', [email]), sdk.Query.limit(2)] });
    if (matches.users.length > 1) throw Object.assign(new Error('Multiple Appwrite users match the student university email.'), { code: 'AUTH_EMAIL_CONFLICT', status: 409 });
    if (matches.users.length === 1) {
      const existingUser = matches.users[0];
      if (existingUser.email.trim().toLowerCase() !== email || existingUser.emailVerification !== true) {
        throw Object.assign(new Error('An existing account must have a verified email matching the student university email before it can be linked.'), { code: 'AUTH_USER_EMAIL_UNVERIFIED', status: 409 });
      }
      return { userId: existingUser.$id, createdNow: false, existingVerified: true, email: existingUser.email };
    }
    const initialPassword = process.env.STUDENT_INITIAL_PASSWORD || '';
    if (initialPassword.length < 8) throw Object.assign(new Error('Student initial password is not configured.'), { code: 'STUDENT_INITIAL_PASSWORD_NOT_CONFIGURED', status: 503 });
    const user = await adminUsers.create({ userId: sdk.ID.unique(), email, password: initialPassword, name: student.full_name });
    try {
      await adminUsers.updateLabels({ userId: user.$id, labels: [...new Set([...(user.labels || []), STUDENT_FIRST_LOGIN_LABEL])] });
      return { userId: user.$id, createdNow: true, temporaryPasswordAssigned: true, passwordChangeRequired: true, initialPassword, activateImmediately: !requireStudentEmailVerification, email: user.email };
    } catch (error) {
      throw Object.assign(new Error('The Auth account was created but first-login security could not be set. Admin reconciliation is required.'), { code: 'AUTH_ACCOUNT_RECONCILIATION_REQUIRED', status: 500, authUserId: user.$id, cause: error });
    }
  },
  createMapping: async (data) => adminTables.createRow({ databaseId, tableId: 'student_accounts', rowId: sdk.ID.unique(), data }),
  recordAudit: recordStudentProvisioningAudit,
  isAuthUserEmailVerified: async (userId, student) => {
    try {
      const user = await adminUsers.get({ userId });
      return user.emailVerification === true && user.email.trim().toLowerCase() === String(student.university_email || '').trim().toLowerCase();
    } catch { return false; }
  },
  updateMapping: async (mappingId, data) => {
    const current = await adminTables.getRow({ databaseId, tableId: 'student_accounts', rowId: mappingId });
    return adminTables.updateRow({ databaseId, tableId: 'student_accounts', rowId: mappingId, data: {
      user_id: current.user_id,
      student_id: current.student_id,
      is_active: data.is_active,
      created_at: current.created_at,
      created_by: current.created_by,
      updated_at: data.updated_at,
      updated_by: data.updated_by,
    } });
  },
};
const provisionStudentAccount = createStudentProvisioner(studentProvisioningDependencies);
const resendStudentSetupEmail = createStudentSetupEmailResender({
  authorizeActor: studentProvisioningDependencies.authorizeActor,
  findStudent: studentProvisioningDependencies.findStudent,
  findMappingByStudentId: studentProvisioningDependencies.findMappingByStudentId,
  isAuthUserEmailVerified: studentProvisioningDependencies.isAuthUserEmailVerified,
  sendSetupEmail: async ({ email }) => {
    const recoveryUrl = buildStudentRecoveryRedirectUrl({ configuredUrl: process.env.STUDENT_RECOVERY_REDIRECT_URL, frontendOrigin: process.env.FRONTEND_ORIGIN || 'http://localhost:5173' });
    await appwriteAccountClient.createRecovery(email, recoveryUrl);
  },
});
const activateStudentAccount = createStudentAccountActivator({ ...studentProvisioningDependencies, requireEmailVerification: requireStudentEmailVerification });
const reactivateStudentAccount = createStudentAccountReactivator({ ...studentProvisioningDependencies, requireEmailVerification: requireStudentEmailVerification });
const deactivateStudentAccount = createStudentAccountDeactivator(studentProvisioningDependencies);
const studentProvisioningRouter = createStudentProvisioningRouter({
  authenticateRequest,
  provisionStudent: provisionStudentAccount,
  activateStudent: activateStudentAccount,
  reactivateStudent: reactivateStudentAccount,
  deactivateStudent: deactivateStudentAccount,
  resendSetupEmail: resendStudentSetupEmail,
  getAccountStatus: async (studentId) => {
    const mapping = await findMappingByStudentId(studentId);
    if (!mapping) return { linked: false, isActive: false, emailVerified: false, mustChangePassword: false, emailVerificationRequired: requireStudentEmailVerification };
    if (mapping.conflict) throw Object.assign(new Error('Conflicting student account mappings require administrator reconciliation.'), { code: 'STUDENT_IDENTITY_CONFLICT', status: 409 });
    const authUser = await adminUsers.get({ userId: mapping.user_id });
    return { linked: true, isActive: mapping.is_active === true, emailVerified: authUser.emailVerification === true, mustChangePassword: Array.isArray(authUser.labels) && authUser.labels.includes(STUDENT_FIRST_LOGIN_LABEL), emailVerificationRequired: requireStudentEmailVerification };
  },
});
const studentPasswordSetupRouter = createStudentPasswordSetupRouter({
  getAuthenticatedUser,
  getAuthUser: (userId) => adminUsers.get({ userId }),
  findMappingsByUserId: async (userId) => {
    const result = await adminTables.listRows({ databaseId, tableId: 'student_accounts', queries: [sdk.Query.equal('user_id', [userId]), sdk.Query.limit(2)] });
    return result.rows;
  },
  findStudentById,
  updateAuthPassword: (userId, password) => adminUsers.updatePassword({ userId, password }),
  updateAuthLabels: (userId, labels) => adminUsers.updateLabels({ userId, labels }),
  initialPassword: process.env.STUDENT_INITIAL_PASSWORD || '',
});
const opportunityPublicationRouter = createOpportunityPublicationRouter({
  authenticateRequest,
  getOpportunity: async (opportunityId) => {
    const opportunity = await readOpportunity(opportunityId);
    if (!opportunity) throw Object.assign(new Error('Opportunity record was not found.'), { status: 404, code: 'NOT_FOUND' });
    return opportunity;
  },
  listOpportunities: async () => listTableRows('opportunities'),
  getCompany: async (companyId) => {
    try { return await adminTables.getRow({ databaseId, tableId: 'companies', rowId: companyId }); }
    catch (error) { if (Number(error.code) === 404) return null; throw error; }
  },
  listPublications: async () => listTableRows('opportunity_publications'),
  getPublication: findPublication,
  getEmailReadiness: studentEmailNotificationService.getReadiness,
  createPublication: async (data) => adminTables.createRow({ databaseId, tableId: 'opportunity_publications', rowId: sdk.ID.unique(), data }),
  updatePublication: async (rowId, data) => adminTables.updateRow({ databaseId, tableId: 'opportunity_publications', rowId, data: Object.fromEntries(Object.entries(data).filter(([key]) => !key.startsWith('$') && key !== 'id')) }),
  previewRecipients: previewEligibleRecipients,
  notifyPublished: async ({ opportunity, publication, recipients }) => {
    const [inApp, email] = await Promise.allSettled([
      Promise.all(recipients.map((recipient) => studentNotificationService.queueInApp({
        studentId: recipient.student_id, type: 'OPPORTUNITY_PUBLISHED', eventKey: publication.$id,
        relatedEntityType: 'OPPORTUNITY', relatedEntityId: opportunity.$id,
        title: 'New placement opportunity', message: `${opportunity.role_title || opportunity.title} is open for eligible students.`,
        details: { opportunity_id: opportunity.$id, publication_id: publication.$id },
      }))),
      studentEmailNotificationService.sendOpportunityPublished({ opportunity, publication, recipients }),
    ]);
    return {
      in_app_notification_status: inApp.status === 'fulfilled' ? 'QUEUED' : 'QUEUE_FAILED',
      email_notification_status: email.status === 'fulfilled' ? email.value.status : 'FAILED',
      email_queued_count: email.status === 'fulfilled' ? email.value.queued : 0,
    };
  },
  auditPublication: async ({ actorUserId, opportunityId, publicationId, action, previousStatus, nextStatus, changedFields, occurredAt }) => adminTables.createRow({ databaseId, tableId: 'activity_logs', rowId: sdk.ID.unique(), data: {
    actor_user_id: actorUserId, actor_role: 'SUPER_ADMIN', action_type: action, entity_type: 'opportunity_publications', entity_id: publicationId || opportunityId,
    old_values: JSON.stringify(previousStatus ? { publication_status: previousStatus, opportunity_id: opportunityId } : null), new_values: JSON.stringify({ publication_status: nextStatus, opportunity_id: opportunityId }),
    changed_fields: changedFields, occurred_at: occurredAt, request_id: '', source: 'STUDENT_PORTAL', import_batch_id: '',
  } }),
});
const applicationManagementRouter = createApplicationManagementRouter({
  authenticateRequest,
  listApplications: async (filters) => {
    const queries = [];
    for (const field of ['opportunity_id', 'student_id']) if (filters[field]) queries.push(sdk.Query.equal(field, [filters[field]]));
    return listTableRows('applications', queries, 10000);
  },
  getApplication: async (applicationId) => {
    try { return await adminTables.getRow({ databaseId, tableId: 'applications', rowId: applicationId }); }
    catch (error) { if (Number(error.code) === 404) return null; throw error; }
  },
  listStudents: async () => listTableRows('students', [], 10000),
  getStudent: findStudentById,
  getOpportunity: async (opportunityId) => readOpportunity(opportunityId),
  updateApplicationStatus: (application, actor, status) => studentApplicationService.updateStatus(application, actor, status),
  listHistory: async (applicationId) => {
    const rows = await listTableRows('activity_logs', [sdk.Query.equal('entity_type', ['applications']), sdk.Query.equal('entity_id', [applicationId]), sdk.Query.orderAsc('occurred_at')], 500);
    return rows.map((entry) => {
      let oldValues = {}; let newValues = {};
      try { oldValues = JSON.parse(entry.old_values || '{}') || {}; } catch { oldValues = {}; }
      try { newValues = JSON.parse(entry.new_values || '{}') || {}; } catch { newValues = {}; }
      const status = newValues.application_status || oldValues.application_status;
      return status ? { status, occurred_at: entry.occurred_at, action: entry.action_type, actor_role: entry.actor_role } : null;
    }).filter(Boolean);
  },
});

// Student routes remain disabled unless explicitly enabled in this runtime.
mountStudentPasswordSetupRoutes(app, studentPasswordSetupRouter, studentPasswordSetupErrorHandler, isStudentPortalEnabled());
mountStudentRoutes(app, studentRouter, studentRouteErrorHandler, isStudentPortalEnabled());
mountStudentProvisioningRoutes(app, studentProvisioningRouter, studentProvisioningRouteErrorHandler, isStudentProvisioningEnabled());
mountOpportunityPublicationRoutes(app, opportunityPublicationRouter, opportunityPublicationErrorHandler, isOpportunityPublishingEnabled());
if (isStudentPortalEnabled() && isStudentPortalTargetConfigured()) {
  app.use('/api/application-management', applicationManagementRouter);
  app.use('/api/application-management', applicationManagementErrorHandler);
} else {
  app.use('/api/application-management', (_request, response) => response.status(isStudentPortalEnabled() ? 503 : 404).json({ ok: false, error: { code: isStudentPortalEnabled() ? 'APPWRITE_TARGET_NOT_CONFIRMED' : 'STUDENT_PORTAL_DISABLED', message: 'Student application management is unavailable in this runtime.' } }));
}
app.use('/api', apiRouter);
app.use(errorHandler);

if (require.main === module) {
  app.listen(port, () => {
    console.log(`UKTech T&P API listening on http://localhost:${port}`);
  });
}

module.exports = app;

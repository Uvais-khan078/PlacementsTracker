'use strict';

const express = require('express');
const { isIsolatedStudentTarget } = require('./student-target');

function createStudentProvisioningRouter({ authenticateRequest, provisionStudent, activateStudent, reactivateStudent, deactivateStudent, resendSetupEmail, getAccountStatus }) {
  const dependencies = [authenticateRequest, provisionStudent, activateStudent, reactivateStudent, deactivateStudent, resendSetupEmail, getAccountStatus];
  if (dependencies.some((dependency) => typeof dependency !== 'function')) throw new TypeError('Student provisioning route dependencies must be functions.');
  const router = express.Router();
  router.use(async (request, _response, next) => {
    try {
      request.auth = await authenticateRequest(request);
      if (request.auth.member?.role !== 'SUPER_ADMIN' || request.auth.member?.is_active !== true) {
        const error = new Error('Only an active TPO/Super Admin can manage student accounts.'); error.status = 403; error.code = 'FORBIDDEN'; throw error;
      }
      next();
    } catch (error) { next(error); }
  });

  router.get('/students/:studentId/status', async (request, response, next) => {
    try { response.json({ ok: true, data: await getAccountStatus(request.params.studentId), meta: {} }); }
    catch (error) { next(error); }
  });
  router.post('/students/:studentId/provision', async (request, response, next) => {
    try {
      const mapping = await provisionStudent({ studentId: request.params.studentId, actorUserId: request.auth.user.$id, identityEvidence: request.body?.identityEvidence });
      response.status(201).json({ ok: true, data: { studentId: mapping.student_id, isActive: mapping.is_active, accountCreated: mapping.account_created === true, setupEmailRequested: mapping.setup_email_requested === true, mustChangePassword: mapping.must_change_password === true, temporaryPasswordAssigned: mapping.temporary_password_assigned === true, temporaryPassword: mapping.temporary_password || undefined }, meta: {} });
    } catch (error) { next(error); }
  });
  router.post('/students/:studentId/resend-setup-email', async (request, response, next) => {
    try {
      await resendSetupEmail({ studentId: request.params.studentId, actorUserId: request.auth.user.$id });
      response.json({ ok: true, data: { sent: true }, meta: {} });
    } catch (error) { next(error); }
  });
  router.post('/students/:studentId/activate', async (request, response, next) => {
    try {
      const mapping = await activateStudent({ studentId: request.params.studentId, actorUserId: request.auth.user.$id, identityEvidence: request.body?.identityEvidence });
      response.json({ ok: true, data: { studentId: mapping.student_id, isActive: mapping.is_active }, meta: {} });
    } catch (error) { next(error); }
  });
  router.post('/students/:studentId/reactivate', async (request, response, next) => {
    try {
      const mapping = await reactivateStudent({ studentId: request.params.studentId, actorUserId: request.auth.user.$id, identityEvidence: request.body?.identityEvidence });
      response.json({ ok: true, data: { studentId: mapping.student_id, isActive: mapping.is_active }, meta: {} });
    } catch (error) { next(error); }
  });
  router.post('/students/:studentId/deactivate', async (request, response, next) => {
    try {
      const mapping = await deactivateStudent({ studentId: request.params.studentId, actorUserId: request.auth.user.$id });
      response.json({ ok: true, data: { studentId: mapping.student_id, isActive: mapping.is_active }, meta: {} });
    } catch (error) { next(error); }
  });
  return router;
}

function isStudentProvisioningEnabled(env = process.env) { return env.STUDENT_PROVISIONING_ENABLED === 'true'; }

function mountStudentProvisioningRoutes(app, router, errorHandler, enabled = isStudentProvisioningEnabled()) {
  if (enabled) {
    if (isIsolatedStudentTarget()) {
      app.use('/api/student-admin', router);
      app.use('/api/student-admin', errorHandler);
    } else {
      app.use('/api/student-admin', (_request, response) => response.status(503).json({ ok: false, error: { code: 'ISOLATED_TEST_TARGET_REQUIRED', message: 'Student account management can only be enabled against the configured isolated test project and database.' } }));
    }
  } else {
    app.use('/api/student-admin', (_request, response) => response.status(404).json({ ok: false, error: { code: 'STUDENT_PROVISIONING_DISABLED', message: 'Student account provisioning is disabled.' } }));
  }
}

function studentProvisioningRouteErrorHandler(error, _request, response, _next) {
  const status = error.status || 500;
  response.status(status).json({ ok: false, error: { code: error.code || 'INTERNAL_ERROR', message: status >= 500 ? 'An unexpected server error occurred.' : error.message } });
}

module.exports = { createStudentProvisioningRouter, isStudentProvisioningEnabled, mountStudentProvisioningRoutes, studentProvisioningRouteErrorHandler };

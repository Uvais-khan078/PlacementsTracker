'use strict';

const express = require('express');
const { isIsolatedStudentTarget } = require('./student-target');

const PROFILE_FIELDS = Object.freeze([
  'full_name', 'university_roll_number', 'university_email', 'personal_email', 'phone',
  'college_name', 'campus_type', 'branch', 'program', 'semester', 'graduation_batch',
  'cgpa_or_percentage', 'backlog_count',
]);
const EDITABLE_PROFILE_FIELDS = Object.freeze(['personal_email', 'phone']);

function safeStudentProfile(student) {
  const result = { id: student.$id };
  for (const field of PROFILE_FIELDS) result[field] = student[field] ?? null;
  return result;
}

function validationError(message, status = 400, code = 'VALIDATION_ERROR') {
  const error = new Error(message); error.status = status; error.code = code; return error;
}

function isStudentPortalEnabled(env = process.env) { return env.STUDENT_PORTAL_ENABLED === 'true'; }

function mountStudentRoutes(app, router, errorHandler, enabled = isStudentPortalEnabled()) {
  if (enabled) {
    if (isIsolatedStudentTarget()) {
      app.use('/api/student', router);
      app.use('/api/student', errorHandler);
    } else {
      app.use('/api/student', (_request, response) => response.status(503).json({ ok: false, error: { code: 'ISOLATED_TEST_TARGET_REQUIRED', message: 'Student APIs can only be enabled against the configured isolated test project and database.' } }));
    }
  } else {
    app.use('/api/student', (_request, response) => response.status(404).json({ ok: false, error: { code: 'STUDENT_PORTAL_DISABLED', message: 'Student portal APIs are disabled.' } }));
  }
}

function createStudentRouter({ resolveStudentIdentity, updateProfile, recordProfileAudit, placementService = null, applicationService = null, notificationService = null, resumeService = null }) {
  if (![resolveStudentIdentity, updateProfile, recordProfileAudit].every((dependency) => typeof dependency === 'function')) {
    throw new TypeError('Student router dependencies must be functions.');
  }
  const router = express.Router();

  router.use(async (request, response, next) => {
    const header = request.get('authorization') || '';
    const jwt = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    try { request.studentAuth = await resolveStudentIdentity(jwt); next(); }
    catch (error) { next(error); }
  });

  router.get('/profile', (request, response) => {
    response.json({ ok: true, data: safeStudentProfile(request.studentAuth.student), meta: {} });
  });

  if (resumeService) {
    router.get('/resume', async (request, response, next) => {
      try { response.json({ ok: true, data: await resumeService.list(request.studentAuth.student), meta: {} }); }
      catch (error) { next(error); }
    });
    router.post('/resume', express.raw({ type: 'application/pdf', limit: '10mb' }), async (request, response, next) => {
      try { response.status(201).json({ ok: true, data: await resumeService.upload(request.studentAuth.student, request.studentAuth.user, request.body), meta: {} }); }
      catch (error) { next(error); }
    });
    router.get('/resume/:fileId', async (request, response, next) => {
      try {
        const file = await resumeService.download(request.studentAuth.student, request.params.fileId);
        response.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${file.name}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
        response.send(Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content));
      } catch (error) { next(error); }
    });
  }

  router.patch('/profile', async (request, response, next) => {
    try {
      const body = request.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw validationError('Provide profile fields to update.');
      const unknown = Object.keys(body).filter((field) => !EDITABLE_PROFILE_FIELDS.includes(field));
      if (unknown.length) throw validationError(`Unsupported student profile fields: ${unknown.join(', ')}.`);
      if (!Object.keys(body).length) throw validationError('Provide profile fields to update.');
      const updates = {};
      if (body.personal_email !== undefined) {
        if (typeof body.personal_email !== 'string') throw validationError('personal_email must be a string.');
        const value = body.personal_email.trim().toLowerCase();
        if (value && !/^\S+@\S+\.\S+$/.test(value)) throw validationError('Enter a valid personal email address.');
        updates.personal_email = value;
      }
      if (body.phone !== undefined) {
        if (typeof body.phone !== 'string' || body.phone.trim().length > 40 || (body.phone.trim() && !/^\+?[0-9() .-]{7,40}$/.test(body.phone.trim()))) {
          throw validationError('Enter a valid phone number of 7 to 40 characters.');
        }
        updates.phone = body.phone.trim();
      }
      const { user, student } = request.studentAuth;
      const changedFields = Object.keys(updates).filter((field) => updates[field] !== (student[field] ?? ''));
      if (!changedFields.length) return response.json({ ok: true, data: safeStudentProfile(student), meta: {} });
      const updated = await updateProfile(student, user, updates);
      await recordProfileAudit({ user, studentId: student.$id, changedFields });
      response.json({ ok: true, data: safeStudentProfile(updated), meta: {} });
    } catch (error) { next(error); }
  });

  if (placementService) {
    router.get('/opportunities', async (request, response, next) => {
      try { response.json({ ok: true, data: await placementService.listOpportunities(request.studentAuth.student), meta: {} }); }
      catch (error) { next(error); }
    });
    router.get('/opportunities/:opportunityId', async (request, response, next) => {
      try { response.json({ ok: true, data: await placementService.getOpportunity(request.studentAuth.student, request.params.opportunityId), meta: {} }); }
      catch (error) { next(error); }
    });
    router.get('/responses', async (request, response, next) => {
      try { response.json({ ok: true, data: await placementService.listResponses(request.studentAuth.student), meta: {} }); }
      catch (error) { next(error); }
    });
    router.put('/opportunities/:opportunityId/response', async (request, response, next) => {
      try {
        const body = request.body;
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => key !== 'response_status')) throw validationError('Only response_status can be submitted.');
        const result = await placementService.saveResponse(request.studentAuth.student, request.params.opportunityId, body.response_status, request.studentAuth.user.$id);
        response.json({ ok: true, data: result, meta: {} });
      } catch (error) { next(error); }
    });
  }

  if (applicationService) {
    router.get('/applications', async (request, response, next) => {
      try { response.json({ ok: true, data: await applicationService.list(request.studentAuth.student), meta: {} }); }
      catch (error) { next(error); }
    });
    router.get('/applications/:applicationId', async (request, response, next) => {
      try { response.json({ ok: true, data: await applicationService.get(request.studentAuth.student, request.params.applicationId), meta: {} }); }
      catch (error) { next(error); }
    });
    router.post('/opportunities/:opportunityId/apply', async (request, response, next) => {
      try {
        if (Object.keys(request.body || {}).length) throw validationError('Application submission does not accept client-supplied identity or staff fields.');
        const result = await applicationService.submit(request.studentAuth.student, request.studentAuth.user, request.params.opportunityId);
        response.status(201).json({ ok: true, data: result, meta: {} });
      } catch (error) { next(error); }
    });
    router.post('/applications/:applicationId/withdraw', async (request, response, next) => {
      try {
        if (Object.keys(request.body || {}).length) throw validationError('Withdrawal does not accept additional fields.');
        response.json({ ok: true, data: await applicationService.withdraw(request.studentAuth.student, request.studentAuth.user, request.params.applicationId), meta: {} });
      } catch (error) { next(error); }
    });
  }

  if (notificationService) {
    router.get('/notifications', async (request, response, next) => {
      try { response.json({ ok: true, data: await notificationService.list(request.studentAuth.student, request.studentAuth.user), meta: {} }); }
      catch (error) { next(error); }
    });
    router.post('/notifications/:notificationId/read', async (request, response, next) => {
      try {
        if (Object.keys(request.body || {}).length) throw validationError('Mark-read does not accept additional fields.');
        response.json({ ok: true, data: await notificationService.markRead(request.studentAuth.student, request.studentAuth.user, request.params.notificationId), meta: {} });
      } catch (error) { next(error); }
    });
    router.post('/notifications/read-all', async (request, response, next) => {
      try {
        if (Object.keys(request.body || {}).length) throw validationError('Mark-read does not accept additional fields.');
        response.json({ ok: true, data: await notificationService.markAllRead(request.studentAuth.student, request.studentAuth.user), meta: {} });
      } catch (error) { next(error); }
    });
  }

  router.use((_request, response) => response.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'Student endpoint is not available in this phase.' } }));
  return router;
}

function studentRouteErrorHandler(error, _request, response, _next) {
  const status = error.status || 500;
  response.status(status).json({ ok: false, error: { code: error.code || 'INTERNAL_ERROR', message: status >= 500 ? 'An unexpected server error occurred.' : error.message } });
}

module.exports = { EDITABLE_PROFILE_FIELDS, PROFILE_FIELDS, createStudentRouter, isStudentPortalEnabled, mountStudentRoutes, safeStudentProfile, studentRouteErrorHandler };

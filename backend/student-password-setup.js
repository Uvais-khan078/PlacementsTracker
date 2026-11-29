'use strict';

const express = require('express');
const { isStudentPortalTargetConfigured } = require('./student-target');
const { STUDENT_FIRST_LOGIN_LABEL } = require('./student-auth');

function createStudentPasswordSetupRouter({ getAuthenticatedUser, getAuthUser, findMappingsByUserId, findStudentById, updateAuthPassword, updateAuthLabels, initialPassword }) {
  const dependencies = [getAuthenticatedUser, getAuthUser, findMappingsByUserId, findStudentById, updateAuthPassword, updateAuthLabels];
  if (dependencies.some((dependency) => typeof dependency !== 'function')) throw new TypeError('Student password setup dependencies must be functions.');
  const router = express.Router();

  router.post('/complete', async (request, response, next) => {
    try {
      const header = request.get('authorization') || '';
      const jwt = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      if (!jwt) throw Object.assign(new Error('A valid student session is required.'), { status: 401, code: 'UNAUTHENTICATED' });
      const sessionUser = await getAuthenticatedUser(jwt);
      const user = await getAuthUser(sessionUser.$id);
      if (!Array.isArray(user.labels) || !user.labels.includes(STUDENT_FIRST_LOGIN_LABEL)) {
        throw Object.assign(new Error('First-login password setup is not required for this account.'), { status: 409, code: 'PASSWORD_SETUP_NOT_REQUIRED' });
      }
      const mappings = await findMappingsByUserId(user.$id);
      if (!Array.isArray(mappings) || mappings.length !== 1 || mappings[0].user_id !== user.$id) {
        throw Object.assign(new Error('This account is not linked to one student profile.'), { status: 403, code: 'STUDENT_ACCOUNT_NOT_LINKED' });
      }
      const mapping = mappings[0];
      const student = await findStudentById(mapping.student_id);
      if (!student || student.is_archived === true || !student.university_email || String(user.email || '').trim().toLowerCase() !== student.university_email.trim().toLowerCase()) {
        throw Object.assign(new Error('The university email on this account does not match its linked student record.'), { status: 403, code: 'STUDENT_EMAIL_MISMATCH' });
      }
      const body = request.body;
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => key !== 'new_password')) {
        throw Object.assign(new Error('Provide only a new_password value.'), { status: 400, code: 'VALIDATION_ERROR' });
      }
      const password = body.new_password;
      if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
        throw Object.assign(new Error('Choose a new password with at least 12 characters.'), { status: 400, code: 'PASSWORD_POLICY' });
      }
      if (initialPassword && password === initialPassword) {
        throw Object.assign(new Error('Choose a password different from the temporary password.'), { status: 400, code: 'PASSWORD_POLICY' });
      }

      await updateAuthPassword(user.$id, password);
      await updateAuthLabels(user.$id, user.labels.filter((label) => label !== STUDENT_FIRST_LOGIN_LABEL));
      response.json({ ok: true, data: { passwordChanged: true, mustChangePassword: false }, meta: {} });
    } catch (error) { next(error); }
  });

  return router;
}

function mountStudentPasswordSetupRoutes(app, router, errorHandler, enabled = process.env.STUDENT_PORTAL_ENABLED === 'true') {
  if (!enabled) {
    app.use('/api/student-password-setup', (_request, response) => response.status(404).json({ ok: false, error: { code: 'STUDENT_PORTAL_DISABLED', message: 'Student password setup is unavailable.' } }));
  } else if (isStudentPortalTargetConfigured()) {
    app.use('/api/student-password-setup', router);
    app.use('/api/student-password-setup', errorHandler);
  } else {
    app.use('/api/student-password-setup', (_request, response) => response.status(503).json({ ok: false, error: { code: 'APPWRITE_TARGET_NOT_CONFIRMED', message: 'Student password setup requires an explicitly confirmed Appwrite target.' } }));
  }
}

function studentPasswordSetupErrorHandler(error, _request, response, _next) {
  const status = error.status || 500;
  response.status(status).json({ ok: false, error: { code: error.code || 'INTERNAL_ERROR', message: status >= 500 ? 'Student password setup could not be completed.' : error.message } });
}

module.exports = { createStudentPasswordSetupRouter, mountStudentPasswordSetupRoutes, studentPasswordSetupErrorHandler };

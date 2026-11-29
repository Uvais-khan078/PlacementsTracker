'use strict';

const express = require('express');
const { APPLICATION_STATUSES } = require('./student-application-service');

function httpError(code, message, status = 400) { return Object.assign(new Error(message), { code, status }); }

function createApplicationManagementRouter({ authenticateRequest, listApplications, getApplication, listStudents, getStudent, getOpportunity, updateApplicationStatus, listHistory }) {
  const deps = [authenticateRequest, listApplications, getApplication, listStudents, getStudent, getOpportunity, updateApplicationStatus, listHistory];
  if (deps.some((item) => typeof item !== 'function')) throw new TypeError('Application management route dependencies must be functions.');
  const router = express.Router();
  router.use(async (request, _response, next) => {
    try {
      request.auth = await authenticateRequest(request);
      if (request.auth.member?.role !== 'SUPER_ADMIN' || request.auth.member?.is_active !== true || request.auth.member?.must_change_credentials === true) throw httpError('FORBIDDEN', 'Only an active TPO/Super Admin can manage student applications.', 403);
      next();
    } catch (error) { next(error); }
  });

  router.get('/applications', async (request, response, next) => {
    try {
      const filters = {};
      for (const key of Object.keys(request.query)) if (!['opportunity_id', 'student_id', 'branch', 'graduation_batch', 'status'].includes(key)) throw httpError('VALIDATION_ERROR', `Unsupported filter: ${key}.`);
      if (request.query.status) {
        if (!APPLICATION_STATUSES.includes(request.query.status)) throw httpError('VALIDATION_ERROR', 'Unsupported application status.');
        filters.application_status = request.query.status;
      }
      if (request.query.opportunity_id) filters.opportunity_id = String(request.query.opportunity_id).slice(0, 36);
      if (request.query.student_id) filters.student_id = String(request.query.student_id).slice(0, 36);
      let rows = await listApplications(filters);
      if (filters.application_status) rows = rows.filter((row) => row.application_status === filters.application_status);
      if (request.query.branch || request.query.graduation_batch) {
        const students = await listStudents();
        const ids = new Set(students.filter((student) => (!request.query.branch || student.branch === request.query.branch) && (!request.query.graduation_batch || student.graduation_batch === request.query.graduation_batch)).map((student) => student.$id));
        rows = rows.filter((row) => ids.has(row.student_id));
      }
      const data = await Promise.all(rows.map(async (row) => {
        const [student, opportunity] = await Promise.all([getStudent(row.student_id), getOpportunity(row.opportunity_id)]);
        return { id: row.$id, opportunity_id: row.opportunity_id, student_id: row.student_id, application_status: row.application_status, application_source: row.application_source, applied_at: row.applied_at || '', form_reference: row.form_reference || '', notes: row.notes || '', owner_member_id: row.owner_member_id, created_at: row.created_at, updated_at: row.updated_at, student: student ? { id: student.$id, full_name: student.full_name || '', university_roll_number: student.university_roll_number || '', university_email: student.university_email || '', branch: student.branch || '', graduation_batch: student.graduation_batch || '' } : null, opportunity: opportunity ? { id: opportunity.$id, title: opportunity.title || '', role_title: opportunity.role_title || '', company_id: opportunity.company_id } : null };
      }));
      response.json({ ok: true, data, meta: { total: data.length } });
    } catch (error) { next(error); }
  });

  router.get('/applications/:applicationId/history', async (request, response, next) => {
    try {
      const application = await getApplication(request.params.applicationId);
      if (!application) throw httpError('NOT_FOUND', 'Application not found.', 404);
      response.json({ ok: true, data: await listHistory(application.$id), meta: {} });
    } catch (error) { next(error); }
  });

  router.patch('/applications/:applicationId/status', async (request, response, next) => {
    try {
      const body = request.body;
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => key !== 'application_status')) throw httpError('VALIDATION_ERROR', 'Only application_status can be changed here.');
      if (!APPLICATION_STATUSES.includes(body.application_status)) throw httpError('VALIDATION_ERROR', 'Choose a supported application status.');
      const current = await getApplication(request.params.applicationId);
      if (!current) throw httpError('NOT_FOUND', 'Application not found.', 404);
      const updated = await updateApplicationStatus(current, request.auth.member, body.application_status);
      response.json({ ok: true, data: { id: updated.$id, application_status: updated.application_status, updated_at: updated.updated_at }, meta: {} });
    } catch (error) { next(error); }
  });

  return router;
}

function applicationManagementErrorHandler(error, _request, response, _next) {
  const status = error.status || 500;
  response.status(status).json({ ok: false, error: { code: error.code || 'INTERNAL_ERROR', message: status >= 500 ? 'An unexpected server error occurred.' : error.message } });
}

module.exports = { applicationManagementErrorHandler, createApplicationManagementRouter };

'use strict';

const express = require('express');
const { isIsolatedStudentTarget } = require('./student-target');
const { validateEligibilityCriteria } = require('./opportunity-eligibility');

const MAX_ROWS = 10000;
function fail(code, message, status = 400) { return Object.assign(new Error(message), { code, status }); }
function requestBody(request, allowedFields) {
  const body = request.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail('VALIDATION_ERROR', 'A JSON object is required.');
  const unknown = Object.keys(body).filter((key) => !allowedFields.includes(key));
  if (unknown.length) throw fail('VALIDATION_ERROR', `Unsupported fields: ${unknown.join(', ')}.`);
  return body;
}
function parseStoredCriteria(publication) {
  try { return publication?.eligibility_json ? validateEligibilityCriteria(JSON.parse(publication.eligibility_json)) : validateEligibilityCriteria({}); }
  catch { throw fail('PUBLICATION_CRITERIA_INVALID', 'Saved eligibility criteria require TPO review before this record can be changed.', 409); }
}
function simpleOpportunity(row, company) {
  return {
    id: row.$id, company_id: row.company_id, company_name: company?.company_name || '', title: row.title || '', role_title: row.role_title || '',
    opportunity_type: row.opportunity_type || '', job_description_text: row.job_description_text || '', location: row.location || '', work_mode: row.work_mode || '',
    openings_count: row.openings_count ?? null, stipend_amount: row.stipend_amount ?? null, salary_min: row.salary_min ?? null, salary_max: row.salary_max ?? null,
    currency: row.currency || 'INR', compensation_notes: row.compensation_notes || '', application_deadline: row.application_deadline || '',
    opportunity_status: row.opportunity_status || '', is_archived: row.is_archived === true,
  };
}

function createOpportunityPublicationRouter({ authenticateRequest, getOpportunity, listOpportunities, getCompany, listPublications, getPublication, createPublication, updatePublication, previewRecipients, auditPublication, notifyPublished = async () => undefined, getEmailReadiness = async () => ({ status: 'UNAVAILABLE' }), clock = () => new Date() }) {
  const deps = [authenticateRequest, getOpportunity, listOpportunities, getCompany, listPublications, getPublication, createPublication, updatePublication, previewRecipients, auditPublication, notifyPublished, getEmailReadiness];
  if (deps.some((dependency) => typeof dependency !== 'function')) throw new TypeError('Publication route dependencies must be functions.');
  const router = express.Router();
  router.use(async (request, _response, next) => {
    try {
      request.auth = await authenticateRequest(request);
      const member = request.auth.member;
      if (member?.role !== 'SUPER_ADMIN' || member?.is_active !== true || member?.must_change_credentials === true) {
        throw fail('FORBIDDEN', 'Only an active TPO/Super Admin with completed account setup can manage student opportunity publishing.', 403);
      }
      next();
    } catch (error) { next(error); }
  });

  router.get('/opportunities', async (_request, response, next) => {
    try {
      const [opportunities, publications] = await Promise.all([listOpportunities(), listPublications()]);
      const byOpportunity = new Map(publications.map((row) => [row.opportunity_id, row]));
      const data = await Promise.all(opportunities.filter((row) => row.is_archived !== true).map(async (row) => {
        const publication = byOpportunity.get(row.$id) || null;
        const company = await getCompany(row.company_id).catch(() => null);
        return { opportunity: simpleOpportunity(row, company), publication_status: publication?.publication_status || 'NOT_PUBLISHED', published_at: publication?.published_at || null };
      }));
      response.json({ ok: true, data, meta: {} });
    } catch (error) { next(error); }
  });

  router.get('/email-readiness', async (_request, response, next) => {
    try { response.json({ ok: true, data: await getEmailReadiness(), meta: {} }); }
    catch (error) { next(error); }
  });

  router.get('/:opportunityId', async (request, response, next) => {
    try {
      const opportunity = await getOpportunity(request.params.opportunityId);
      const company = await getCompany(opportunity.company_id);
      const publication = await getPublication(opportunity.$id);
      const criteria = parseStoredCriteria(publication);
      const preview = await previewRecipients(criteria);
      response.json({ ok: true, data: { opportunity: simpleOpportunity(opportunity, company), publication: publication ? { publication_status: publication.publication_status, published_at: publication.published_at || null, visibility_starts_at: publication.visibility_starts_at || null, visibility_ends_at: publication.visibility_ends_at || null, eligibility: criteria } : null, eligible_count: preview.recipients.length, recipients: preview.recipients }, meta: {} });
    } catch (error) { next(error); }
  });

  router.post('/:opportunityId/preview', async (request, response, next) => {
    try {
      const body = requestBody(request, ['eligibility']);
      const criteria = validateEligibilityCriteria(body.eligibility || {});
      const opportunity = await getOpportunity(request.params.opportunityId);
      const preview = await previewRecipients(criteria);
      response.json({ ok: true, data: { opportunity: simpleOpportunity(opportunity, await getCompany(opportunity.company_id)), eligibility: criteria, eligible_count: preview.recipients.length, recipients: preview.recipients }, meta: {} });
    } catch (error) { next(error); }
  });

  router.put('/:opportunityId/draft', async (request, response, next) => {
    try {
      const opportunity = await getOpportunity(request.params.opportunityId);
      if (opportunity.is_archived === true) throw fail('OPPORTUNITY_UNAVAILABLE', 'Archived opportunities cannot be published.', 409);
      const body = requestBody(request, ['eligibility', 'visibility_starts_at']);
      const criteria = validateEligibilityCriteria(body.eligibility || {});
      if (body.visibility_starts_at !== undefined && typeof body.visibility_starts_at !== 'string') throw fail('VALIDATION_ERROR', 'visibility_starts_at must be a date string.');
      const start = body.visibility_starts_at ? new Date(body.visibility_starts_at) : clock();
      if (Number.isNaN(start.getTime())) throw fail('VALIDATION_ERROR', 'visibility_starts_at must be a valid date and time.');
      if (!opportunity.application_deadline) throw fail('PUBLISH_FIELDS_REQUIRED', 'Set an application deadline before saving a student publication draft.', 400);
      const deadline = new Date(opportunity.application_deadline);
      if (Number.isNaN(deadline.getTime()) || start.getTime() >= deadline.getTime()) throw fail('VALIDATION_ERROR', 'The publication start must be before the application deadline.');
      if (JSON.stringify(criteria).length > 9000) throw fail('VALIDATION_ERROR', 'Eligibility criteria are too large.');
      const existing = await getPublication(opportunity.$id);
      if (existing && existing.publication_status !== 'DRAFT') throw fail('PUBLICATION_LOCKED', 'Only draft publications can be edited. Close or archive the publication before replacing it.', 409);
      const timestamp = clock().toISOString();
      const values = { opportunity_id: opportunity.$id, publication_status: 'DRAFT', published_at: null, published_by: null, visibility_starts_at: start.toISOString(), visibility_ends_at: deadline.toISOString(), eligibility_json: JSON.stringify(criteria), created_at: existing?.created_at || timestamp, created_by: existing?.created_by || request.auth.user.$id, updated_at: timestamp, updated_by: request.auth.user.$id };
      const saved = existing ? await updatePublication(existing.$id, values) : await createPublication(values);
      await auditPublication({ actorUserId: request.auth.user.$id, opportunityId: opportunity.$id, publicationId: saved.$id, action: existing ? 'UPDATE_DRAFT' : 'CREATE_DRAFT', previousStatus: existing?.publication_status || null, nextStatus: saved.publication_status, changedFields: ['eligibility_json', 'visibility_starts_at', 'visibility_ends_at'], occurredAt: timestamp });
      response.json({ ok: true, data: { publication_status: saved.publication_status, eligibility: criteria, visibility_starts_at: saved.visibility_starts_at, visibility_ends_at: saved.visibility_ends_at }, meta: {} });
    } catch (error) { next(error); }
  });

  router.post('/:opportunityId/publish', async (request, response, next) => {
    try {
      const body = requestBody(request, ['confirm']);
      if (body.confirm !== true) throw fail('PUBLISH_CONFIRMATION_REQUIRED', 'Confirm the recipient preview before publishing.', 400);
      const opportunity = await getOpportunity(request.params.opportunityId);
      const company = await getCompany(opportunity.company_id);
      if (!company || company.company_status === 'ARCHIVED') throw fail('COMPANY_UNAVAILABLE', 'The linked company is unavailable or archived.', 409);
      const publication = await getPublication(opportunity.$id);
      if (!publication || publication.publication_status !== 'DRAFT') throw fail('PUBLICATION_DRAFT_REQUIRED', 'Save a publication draft before publishing.', 409);
      if (opportunity.is_archived === true || ['CANCELLED', 'COMPLETED', 'APPLICATIONS_CLOSED'].includes(opportunity.opportunity_status)) throw fail('OPPORTUNITY_UNAVAILABLE', 'This opportunity is closed or archived and cannot be published.', 409);
      if (!opportunity.title || !opportunity.role_title || !String(opportunity.job_description_text || '').trim() || !String(opportunity.location || '').trim() || !opportunity.work_mode || opportunity.work_mode === 'NOT_SPECIFIED' || !Number.isInteger(Number(opportunity.openings_count)) || Number(opportunity.openings_count) < 1 || !opportunity.application_deadline) {
        throw fail('PUBLISH_FIELDS_REQUIRED', 'Complete the role title, job description, location, work mode, openings and application deadline before publishing.', 400);
      }
      if (opportunity.stipend_amount === null && opportunity.salary_min === null && opportunity.salary_max === null && !String(opportunity.compensation_notes || '').trim()) {
        throw fail('PUBLISH_COMPENSATION_REQUIRED', 'Set a stipend, salary range, or compensation note before publishing.', 400);
      }
      const deadline = new Date(opportunity.application_deadline);
      const starts = new Date(publication.visibility_starts_at || clock());
      if (Number.isNaN(deadline.getTime()) || deadline.getTime() <= clock().getTime()) throw fail('APPLICATION_DEADLINE_PASSED', 'The application deadline must be in the future.', 400);
      if (Number.isNaN(starts.getTime()) || starts.getTime() >= deadline.getTime()) throw fail('VALIDATION_ERROR', 'The publication start must be before the application deadline.');
      const criteria = parseStoredCriteria(publication);
      const preview = await previewRecipients(criteria);
      if (!preview.recipients.length) throw fail('NO_ELIGIBLE_ACTIVE_STUDENTS', 'No active, verified student accounts match these criteria. Review the eligibility rules before publishing.', 409);
      const timestamp = clock().toISOString();
      const saved = await updatePublication(publication.$id, { ...publication, publication_status: 'PUBLISHED', published_at: timestamp, published_by: request.auth.user.$id, visibility_starts_at: starts.toISOString(), visibility_ends_at: deadline.toISOString(), updated_at: timestamp, updated_by: request.auth.user.$id });
      await auditPublication({ actorUserId: request.auth.user.$id, opportunityId: opportunity.$id, publicationId: saved.$id, action: 'PUBLISH', previousStatus: publication.publication_status, nextStatus: saved.publication_status, changedFields: ['publication_status', 'published_at', 'published_by', 'visibility_starts_at', 'visibility_ends_at'], occurredAt: timestamp });
      let delivery = { in_app_notification_status: 'QUEUED', email_notification_status: 'NOT_CONFIGURED', email_queued_count: 0 };
      try { delivery = { ...delivery, ...(await notifyPublished({ opportunity, publication: saved, recipients: preview.recipients, occurredAt: timestamp }) || {}) }; }
      catch { delivery.in_app_notification_status = 'QUEUE_FAILED'; delivery.email_notification_status = 'FAILED'; }
      response.json({ ok: true, data: { opportunity_id: opportunity.$id, publication_status: saved.publication_status, published_at: saved.published_at, eligible_count: preview.recipients.length, notification_delivery: delivery.email_notification_status, email_queued_count: delivery.email_queued_count, in_app_notification_status: delivery.in_app_notification_status }, meta: {} });
    } catch (error) { next(error); }
  });

  router.post('/:opportunityId/close', async (request, response, next) => {
    try {
      const publication = await getPublication(request.params.opportunityId);
      if (!publication) throw fail('NOT_FOUND', 'Publication record not found.', 404);
      if (!['PUBLISHED', 'DRAFT'].includes(publication.publication_status)) throw fail('PUBLICATION_CLOSED', 'This publication is already closed or archived.', 409);
      const timestamp = clock().toISOString();
      const saved = await updatePublication(publication.$id, { ...publication, publication_status: 'CLOSED', updated_at: timestamp, updated_by: request.auth.user.$id });
      await auditPublication({ actorUserId: request.auth.user.$id, opportunityId: request.params.opportunityId, publicationId: saved.$id, action: 'CLOSE_PUBLICATION', previousStatus: publication.publication_status, nextStatus: saved.publication_status, changedFields: ['publication_status'], occurredAt: timestamp });
      response.json({ ok: true, data: { publication_status: saved.publication_status, closed_at: timestamp }, meta: {} });
    } catch (error) { next(error); }
  });
  return router;
}

function isOpportunityPublishingEnabled(env = process.env) { return env.STUDENT_PORTAL_ENABLED === 'true'; }
function mountOpportunityPublicationRoutes(app, router, errorHandler, enabled = isOpportunityPublishingEnabled()) {
  if (!enabled) return app.use('/api/opportunity-publications', (_request, response) => response.status(404).json({ ok: false, error: { code: 'STUDENT_PORTAL_DISABLED', message: 'Student opportunity publishing is disabled.' } }));
  if (!isIsolatedStudentTarget()) return app.use('/api/opportunity-publications', (_request, response) => response.status(503).json({ ok: false, error: { code: 'ISOLATED_TEST_TARGET_REQUIRED', message: 'Student opportunity publishing can only be enabled against the designated development/test project and database.' } }));
  app.use('/api/opportunity-publications', router);
  app.use('/api/opportunity-publications', errorHandler);
}
function opportunityPublicationErrorHandler(error, _request, response, _next) {
  const status = error.status || 500;
  response.status(status).json({ ok: false, error: { code: error.code || 'INTERNAL_ERROR', message: status >= 500 ? 'An unexpected server error occurred.' : error.message, ...(error.details ? { details: error.details } : {}) } });
}

module.exports = { createOpportunityPublicationRouter, isOpportunityPublishingEnabled, mountOpportunityPublicationRoutes, opportunityPublicationErrorHandler, simpleOpportunity };

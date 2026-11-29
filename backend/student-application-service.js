'use strict';

const APPLICATION_STATUSES = Object.freeze(['APPLIED', 'SHORTLISTED', 'NOT_ELIGIBLE', 'WITHDRAWN', 'REJECTED', 'SELECTED', 'WAITLISTED']);

function appError(code, message, status = 400) { return Object.assign(new Error(message), { code, status }); }
function duplicateError(error) { return Number(error?.code) === 409 || error?.type === 'row_already_exists' || error?.type === 'document_already_exists'; }

function createStudentApplicationService({ getEligibleOpportunity, getOpportunity, getPublication, getCompany, findApplication, listApplications, createApplication, updateApplication, listApplicationHistory, recordApplicationHistory, queueNotification, clock = () => new Date() }) {
  const dependencies = [getEligibleOpportunity, getOpportunity, getPublication, getCompany, findApplication, listApplications, createApplication, updateApplication, listApplicationHistory, recordApplicationHistory, queueNotification];
  if (dependencies.some((item) => typeof item !== 'function')) throw new TypeError('Application service dependencies must be functions.');

  function safeApplication(row, opportunity, company, history = []) {
    return {
      id: row.$id, application_status: row.application_status, applied_at: row.applied_at || '',
      created_at: row.created_at, updated_at: row.updated_at,
      opportunity: {
        id: opportunity.$id, title: opportunity.title || '', role_title: opportunity.role_title || '',
        company_name: company?.company_name || 'Organization', location: opportunity.location || '',
        application_deadline: opportunity.application_deadline || '',
      },
      status_history: history.map((entry) => ({ status: entry.status, occurred_at: entry.occurred_at })),
      can_withdraw: row.application_status === 'APPLIED' && !deadlinePassed(opportunity.application_deadline, clock()),
    };
  }
  function deadlinePassed(value, now) { if (!value) return false; const deadline = new Date(value).getTime(); return !Number.isFinite(deadline) || deadline <= now.getTime(); }
  async function hydrate(row) {
    const opportunity = await getOpportunity(row.opportunity_id);
    if (!opportunity) return null;
    const company = await getCompany(opportunity.company_id);
    const history = await listApplicationHistory(row.$id);
    return safeApplication(row, opportunity, company, history);
  }

  async function notifyStatusChange(application, actor, previousStatus, nextStatus, occurredAt = clock().toISOString()) {
    await queueNotification({ studentId: application.student_id, type: 'APPLICATION_STATUS_CHANGED', eventKey: `${application.$id}:${occurredAt}`, relatedEntityType: 'APPLICATION', relatedEntityId: application.$id, title: 'Application status updated', message: `Your application status changed to ${nextStatus.replaceAll('_', ' ').toLowerCase()}.`, details: { application_status: nextStatus, opportunity_id: application.opportunity_id } });
  }

  return {
    async submit(student, user, opportunityId) {
      if (!opportunityId || typeof opportunityId !== 'string') throw appError('VALIDATION_ERROR', 'An opportunity ID is required.');
      const publishedView = await getEligibleOpportunity(student, opportunityId);
      const opportunity = await getOpportunity(opportunityId);
      const publication = await getPublication(opportunityId);
      const now = clock();
      if (!publication || publication.publication_status !== 'PUBLISHED') throw appError('OPPORTUNITY_UNAVAILABLE', 'This opportunity is not open for applications.', 404);
      if (deadlinePassed(opportunity.application_deadline, now)) throw appError('APPLICATION_DEADLINE_PASSED', 'The application deadline has passed.', 409);
      if (opportunity.is_archived === true || ['APPLICATIONS_CLOSED', 'COMPLETED', 'CANCELLED'].includes(opportunity.opportunity_status)) throw appError('OPPORTUNITY_UNAVAILABLE', 'This opportunity is not accepting applications.', 409);
      const existing = await findApplication(student.$id, opportunityId);
      if (existing) throw appError('DUPLICATE_APPLICATION', 'You have already applied to this opportunity.', 409);
      const timestamp = now.toISOString();
      const owner = opportunity.owner_member_id || publication.published_by;
      if (!owner) throw appError('APPLICATION_OWNER_UNAVAILABLE', 'The TPO owner for this opportunity could not be resolved.', 409);
      const data = {
        opportunity_id: opportunityId, student_id: student.$id, applied_at: timestamp,
        application_source: 'FORM', form_reference: '', application_status: 'APPLIED', notes: '',
        owner_member_id: owner, created_at: timestamp, created_by: user.$id,
        updated_at: timestamp, updated_by: user.$id,
      };
      let row;
      try { row = await createApplication(data); }
      catch (error) {
        if (!duplicateError(error)) throw error;
        const raced = await findApplication(student.$id, opportunityId);
        if (raced) throw appError('DUPLICATE_APPLICATION', 'You have already applied to this opportunity.', 409);
        throw error;
      }
      await recordApplicationHistory({ application: row, actorUserId: user.$id, actorRole: 'STUDENT', action: 'APPLICATION_SUBMITTED', previousStatus: null, nextStatus: 'APPLIED', occurredAt: timestamp });
      let notificationStatus = 'QUEUED';
      try { await queueNotification({ studentId: student.$id, type: 'APPLICATION_SUBMITTED', eventKey: row.$id, relatedEntityType: 'APPLICATION', relatedEntityId: row.$id, title: 'Application submitted', message: `Your application for ${publishedView.role_title || publishedView.title} was submitted.`, details: { application_status: 'APPLIED', opportunity_id: opportunityId } }); }
      catch { notificationStatus = 'QUEUE_FAILED'; }
      const company = await getCompany(opportunity.company_id);
      const history = await listApplicationHistory(row.$id);
      return { ...safeApplication(row, opportunity, company, history), notification_status: notificationStatus };
    },
    async list(student) {
      const rows = await listApplications(student.$id);
      const values = await Promise.all(rows.map((row) => hydrate(row)));
      return values.filter(Boolean);
    },
    async get(student, applicationId) {
      const rows = await listApplications(student.$id);
      const row = rows.find((entry) => entry.$id === applicationId);
      if (!row) throw appError('NOT_FOUND', 'Application not found.', 404);
      return hydrate(row);
    },
    async withdraw(student, user, applicationId) {
      const rows = await listApplications(student.$id);
      const current = rows.find((entry) => entry.$id === applicationId);
      if (!current) throw appError('NOT_FOUND', 'Application not found.', 404);
      if (current.application_status !== 'APPLIED') throw appError('APPLICATION_WITHDRAWAL_NOT_ALLOWED', 'Only an application still in APPLIED status can be withdrawn.', 409);
      const opportunity = await getOpportunity(current.opportunity_id);
      if (!opportunity || deadlinePassed(opportunity.application_deadline, clock())) throw appError('APPLICATION_WITHDRAWAL_NOT_ALLOWED', 'Applications cannot be withdrawn after the deadline.', 409);
      const timestamp = clock().toISOString();
      const updated = await updateApplication(current.$id, { ...current, application_status: 'WITHDRAWN', updated_at: timestamp, updated_by: user.$id });
      await recordApplicationHistory({ application: updated, actorUserId: user.$id, actorRole: 'STUDENT', action: 'APPLICATION_WITHDRAWN', previousStatus: current.application_status, nextStatus: 'WITHDRAWN', occurredAt: timestamp });
      const company = await getCompany(opportunity.company_id);
      const history = await listApplicationHistory(updated.$id);
      return safeApplication(updated, opportunity, company, history);
    },
    async updateStatus(application, actor, status) {
      if (!APPLICATION_STATUSES.includes(status)) throw appError('VALIDATION_ERROR', 'Choose a supported application status.');
      if (application.application_status === status) return application;
      const timestamp = clock().toISOString();
      const updated = await updateApplication(application.$id, { ...application, application_status: status, updated_at: timestamp, updated_by: actor.user_id });
      await recordApplicationHistory({ application: updated, actorUserId: actor.user_id, actorRole: actor.role, action: 'APPLICATION_STATUS_CHANGED', previousStatus: application.application_status, nextStatus: status, occurredAt: timestamp });
      await notifyStatusChange(updated, actor, application.application_status, status, timestamp);
      return updated;
    },
    notifyStatusChange,
  };
}

module.exports = { APPLICATION_STATUSES, createStudentApplicationService };

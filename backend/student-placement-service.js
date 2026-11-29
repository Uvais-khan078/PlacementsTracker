'use strict';

const { checkStudentEligibility, validateEligibilityCriteria } = require('./opportunity-eligibility');
const { createStudentOpportunityResponseService } = require('./student-opportunity-response');

function notFound() { return Object.assign(new Error('This opportunity is not available.'), { code: 'NOT_FOUND', status: 404 }); }
function unavailable(publication, opportunity, now) {
  if (!publication || publication.publication_status !== 'PUBLISHED' || !opportunity || opportunity.is_archived === true) return true;
  if (['CANCELLED', 'COMPLETED', 'APPLICATIONS_CLOSED'].includes(opportunity.opportunity_status)) return true;
  const current = now.getTime();
  if (publication.visibility_starts_at) { const start = new Date(publication.visibility_starts_at).getTime(); if (!Number.isFinite(start) || start > current) return true; }
  if (publication.visibility_ends_at) { const end = new Date(publication.visibility_ends_at).getTime(); if (!Number.isFinite(end) || end <= current) return true; }
  if (opportunity.application_deadline) { const deadline = new Date(opportunity.application_deadline).getTime(); if (!Number.isFinite(deadline) || deadline <= current) return true; }
  return false;
}
function readCriteria(publication) {
  try { return validateEligibilityCriteria(publication.eligibility_json ? JSON.parse(publication.eligibility_json) : {}); }
  catch { return null; }
}
function publicOpportunity(opportunity, company, responseStatus = null) {
  let details = {};
  try { details = opportunity.details_json ? JSON.parse(opportunity.details_json) : {}; } catch { details = {}; }
  return {
    id: opportunity.$id,
    company_name: company?.company_name || 'Organization',
    title: opportunity.title || '',
    role_title: opportunity.role_title || '',
    opportunity_type: opportunity.opportunity_type || '',
    job_description_text: opportunity.job_description_text || '',
    location: opportunity.location || '',
    work_mode: opportunity.work_mode || '',
    openings_count: opportunity.openings_count ?? null,
    stipend_amount: opportunity.stipend_amount ?? null,
    salary_min: opportunity.salary_min ?? null,
    salary_max: opportunity.salary_max ?? null,
    currency: opportunity.currency || 'INR',
    compensation_notes: opportunity.compensation_notes || '',
    duration: opportunity.duration || '',
    start_date: opportunity.start_date || '',
    application_deadline: opportunity.application_deadline || '',
    qualification: typeof details.qualification === 'string' ? details.qualification : '',
    required_skills: Array.isArray(details.required_skills) ? details.required_skills.filter((item) => typeof item === 'string') : [],
    selection_process: typeof details.selection_process === 'string' ? details.selection_process : '',
    response_status: responseStatus,
    eligibility_status: 'ELIGIBLE',
  };
}

function createStudentPlacementService({ listPublishedRecords, getOpportunity, getCompany, listStudentResponses, getStudentResponse, createStudentResponse, updateStudentResponse, auditResponse, clock = () => new Date() }) {
  const deps = [listPublishedRecords, getOpportunity, getCompany, listStudentResponses, getStudentResponse, createStudentResponse, updateStudentResponse, auditResponse];
  if (deps.some((dependency) => typeof dependency !== 'function')) throw new TypeError('Student placement dependencies must be functions.');
  const persistResponse = createStudentOpportunityResponseService({ findResponse: getStudentResponse, createResponse: createStudentResponse, updateResponse: updateStudentResponse });

  async function responseMap(studentId) {
    const rows = await listStudentResponses(studentId);
    return new Map(rows.map((row) => [row.opportunity_id, row]));
  }
  async function collectAvailable(student) {
    const records = await listPublishedRecords();
    const now = clock();
    const eligible = [];
    for (const { publication, opportunity } of records) {
      if (unavailable(publication, opportunity, now)) continue;
      const criteria = readCriteria(publication);
      if (!criteria || !checkStudentEligibility(student, criteria).eligible) continue;
      const company = await getCompany(opportunity.company_id);
      eligible.push({ publication, opportunity, company });
    }
    return eligible;
  }
  return {
    async listOpportunities(student) {
      const [records, responses] = await Promise.all([collectAvailable(student), responseMap(student.$id)]);
      return records.map(({ opportunity, company }) => publicOpportunity(opportunity, company, responses.get(opportunity.$id)?.response_status || null));
    },
    async getOpportunity(student, opportunityId) {
      const available = await collectAvailable(student);
      const record = available.find((item) => item.opportunity.$id === opportunityId);
      if (!record) {
        const opportunity = await getOpportunity(opportunityId).catch(() => null);
        if (!opportunity) throw notFound();
        const records = await listPublishedRecords();
        const publication = records.find((item) => item.opportunity.$id === opportunityId)?.publication;
        if (unavailable(publication, opportunity, clock())) throw notFound();
        const criteria = publication && readCriteria(publication);
        const reasons = criteria ? checkStudentEligibility(student, criteria).reasons : [];
        throw Object.assign(new Error(reasons[0] || 'You do not meet this opportunity’s eligibility criteria.'), { code: 'STUDENT_NOT_ELIGIBLE', status: 403, details: { reasons } });
      }
      const current = await getStudentResponse(student.$id, opportunityId);
      return publicOpportunity(record.opportunity, record.company, current?.response_status || null);
    },
    async listResponses(student) {
      const [rows, available] = await Promise.all([listStudentResponses(student.$id), collectAvailable(student)]);
      const byId = new Map(available.map((item) => [item.opportunity.$id, item]));
      return rows.filter((row) => byId.has(row.opportunity_id)).map((row) => {
        const item = byId.get(row.opportunity_id);
        return { opportunity: publicOpportunity(item.opportunity, item.company, row.response_status), response_status: row.response_status, responded_at: row.responded_at };
      });
    },
    async saveResponse(student, opportunityId, responseStatus, userId) {
      if (!['INTERESTED', 'NOT_INTERESTED'].includes(responseStatus)) throw Object.assign(new Error('response_status must be INTERESTED or NOT_INTERESTED.'), { code: 'VALIDATION_ERROR', status: 400 });
      const opportunity = await this.getOpportunity(student, opportunityId);
      const timestamp = clock().toISOString();
      const result = await persistResponse({ studentId: student.$id, opportunityId, responseStatus, respondedAt: timestamp });
      if (!result.changed) return { response_status: result.response.response_status, responded_at: result.response.responded_at, changed: false };
      await auditResponse({ student, userId, opportunityId, responseRecordId: result.response.$id, title: opportunity.title, previousStatus: result.previousStatus, responseStatus, occurredAt: timestamp });
      return { response_status: result.response.response_status, responded_at: result.response.responded_at, changed: true };
    },
  };
}

module.exports = { createStudentPlacementService, notFound, publicOpportunity, unavailable };

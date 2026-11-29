'use strict';

const ALLOWED_RESPONSES = Object.freeze(['INTERESTED', 'NOT_INTERESTED']);

function isDuplicateError(error) {
  return error?.code === 409 || error?.code === '409' || error?.type === 'document_already_exists' || error?.type === 'row_already_exists';
}

function createStudentOpportunityResponseService({ findResponse, createResponse, updateResponse = null }) {
  if (typeof findResponse !== 'function' || typeof createResponse !== 'function' || (updateResponse !== null && typeof updateResponse !== 'function')) throw new TypeError('Response service dependencies must be functions.');
  return async function saveResponse({ studentId, opportunityId, responseStatus, respondedAt }) {
    if (!studentId || !opportunityId || !ALLOWED_RESPONSES.includes(responseStatus)) {
      const error = new Error('A student, opportunity and supported response are required.');
      error.code = 'VALIDATION_ERROR'; error.status = 400; throw error;
    }
    const current = await findResponse(studentId, opportunityId);
    const timestamp = respondedAt || new Date().toISOString();
    if (current) {
      if (current.response_status === responseStatus || !updateResponse) return { created: false, changed: false, previousStatus: current.response_status, response: current };
      const updated = await updateResponse(current.$id, { response_status: responseStatus, responded_at: timestamp, updated_at: timestamp });
      return { created: false, changed: true, previousStatus: current.response_status, response: updated };
    }
    const row = { student_id: studentId, opportunity_id: opportunityId, response_status: responseStatus, responded_at: timestamp, created_at: timestamp, updated_at: timestamp };
    try { return { created: true, changed: true, previousStatus: null, response: await createResponse(row) }; }
    catch (error) {
      if (!isDuplicateError(error)) throw error;
      const concurrent = await findResponse(studentId, opportunityId);
      if (!concurrent) throw error;
      if (concurrent.response_status === responseStatus || !updateResponse) return { created: false, changed: false, previousStatus: concurrent.response_status, response: concurrent };
      const updated = await updateResponse(concurrent.$id, { response_status: responseStatus, responded_at: timestamp, updated_at: timestamp });
      return { created: false, changed: true, previousStatus: concurrent.response_status, response: updated };
    }
  };
}

module.exports = { ALLOWED_RESPONSES, createStudentOpportunityResponseService };

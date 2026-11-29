'use strict';

function isIsolatedStudentTarget(env = process.env) {
  const normalizeEndpoint = (value) => String(value || '').replace(/\/$/, '');
  return env.STUDENT_PORTAL_TARGET === 'isolated-test'
    && Boolean(env.STUDENT_PORTAL_TEST_ENDPOINT && env.STUDENT_PORTAL_TEST_PROJECT_ID && env.STUDENT_PORTAL_TEST_DATABASE_ID && env.STUDENT_PORTAL_TEST_API_KEY)
    && (!env.STUDENT_PORTAL_PRODUCTION_PROJECT_ID || env.STUDENT_PORTAL_TEST_PROJECT_ID !== env.STUDENT_PORTAL_PRODUCTION_PROJECT_ID)
    && (!env.STUDENT_PORTAL_PRODUCTION_DATABASE_ID || env.STUDENT_PORTAL_TEST_DATABASE_ID !== env.STUDENT_PORTAL_PRODUCTION_DATABASE_ID)
    && normalizeEndpoint(env.APPWRITE_ENDPOINT) === normalizeEndpoint(env.STUDENT_PORTAL_TEST_ENDPOINT)
    && env.APPWRITE_PROJECT_ID === env.STUDENT_PORTAL_TEST_PROJECT_ID
    && env.APPWRITE_DATABASE_ID === env.STUDENT_PORTAL_TEST_DATABASE_ID
    && env.APPWRITE_API_KEY === env.STUDENT_PORTAL_TEST_API_KEY;
}

module.exports = { isIsolatedStudentTarget };

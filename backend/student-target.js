'use strict';

const PRODUCTION_RUNTIME_CONFIRMATION = 'I_CONFIRM_STUDENT_PORTAL_ON_THIS_APPWRITE_DATABASE';

function normalizeEndpoint(value) {
  return String(value || '').replace(/\/$/, '');
}

function isIsolatedStudentTarget(env = process.env) {
  return env.STUDENT_PORTAL_TARGET === 'isolated-test'
    && Boolean(env.STUDENT_PORTAL_TEST_ENDPOINT && env.STUDENT_PORTAL_TEST_PROJECT_ID && env.STUDENT_PORTAL_TEST_DATABASE_ID && env.STUDENT_PORTAL_TEST_API_KEY)
    && (!env.STUDENT_PORTAL_PRODUCTION_PROJECT_ID || env.STUDENT_PORTAL_TEST_PROJECT_ID !== env.STUDENT_PORTAL_PRODUCTION_PROJECT_ID)
    && (!env.STUDENT_PORTAL_PRODUCTION_DATABASE_ID || env.STUDENT_PORTAL_TEST_DATABASE_ID !== env.STUDENT_PORTAL_PRODUCTION_DATABASE_ID)
    && normalizeEndpoint(env.APPWRITE_ENDPOINT) === normalizeEndpoint(env.STUDENT_PORTAL_TEST_ENDPOINT)
    && env.APPWRITE_PROJECT_ID === env.STUDENT_PORTAL_TEST_PROJECT_ID
    && env.APPWRITE_DATABASE_ID === env.STUDENT_PORTAL_TEST_DATABASE_ID
    && env.APPWRITE_API_KEY === env.STUDENT_PORTAL_TEST_API_KEY;
}

function isConfirmedProductionStudentTarget(env = process.env) {
  return env.STUDENT_PORTAL_TARGET === 'production'
    && env.STUDENT_PORTAL_RUNTIME_CONFIRMATION === PRODUCTION_RUNTIME_CONFIRMATION
    && Boolean(env.APPWRITE_ENDPOINT && env.APPWRITE_PROJECT_ID && env.APPWRITE_DATABASE_ID && env.APPWRITE_API_KEY)
    && normalizeEndpoint(env.APPWRITE_ENDPOINT) === normalizeEndpoint(env.STUDENT_PORTAL_PRODUCTION_ENDPOINT)
    && env.APPWRITE_PROJECT_ID === env.STUDENT_PORTAL_PRODUCTION_PROJECT_ID
    && env.APPWRITE_DATABASE_ID === env.STUDENT_PORTAL_PRODUCTION_DATABASE_ID;
}

function isStudentPortalTargetConfigured(env = process.env) {
  return isIsolatedStudentTarget(env) || isConfirmedProductionStudentTarget(env);
}

module.exports = {
  PRODUCTION_RUNTIME_CONFIRMATION,
  isConfirmedProductionStudentTarget,
  isIsolatedStudentTarget,
  isStudentPortalTargetConfigured,
};

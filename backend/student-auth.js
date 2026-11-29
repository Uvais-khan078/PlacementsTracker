'use strict';

const { AuthorizationError } = require('./auth-policy');

const STUDENT_FIRST_LOGIN_LABEL = 'STUDENTFIRSTLOGIN';

function createStudentIdentityResolver({ getAuthenticatedUser, findMappingsByUserId, findStudentById, requireEmailVerification = true }) {
  if (![getAuthenticatedUser, findMappingsByUserId, findStudentById].every((value) => typeof value === 'function')) {
    throw new TypeError('Student identity resolver dependencies must be functions.');
  }

  return async function resolveStudentIdentity(jwt) {
    if (!jwt) throw new AuthorizationError('UNAUTHENTICATED', 'A valid Appwrite session is required.', 401);
    let user;
    try { user = await getAuthenticatedUser(jwt); }
    catch { throw new AuthorizationError('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401); }
    if (!user || typeof user.$id !== 'string' || !user.$id) throw new AuthorizationError('UNAUTHENTICATED', 'A valid Appwrite user identity is required.', 401);
    if (Array.isArray(user.labels) && user.labels.includes(STUDENT_FIRST_LOGIN_LABEL)) {
      throw new AuthorizationError('STUDENT_PASSWORD_CHANGE_REQUIRED', 'Change your temporary password before opening the student portal.', 403);
    }
    if (requireEmailVerification && user.emailVerification !== true) {
      throw new AuthorizationError('STUDENT_EMAIL_UNVERIFIED', 'Verify your university email before using the student portal.');
    }

    const mappings = await findMappingsByUserId(user.$id);
    if (!Array.isArray(mappings) || mappings.length !== 1) {
      throw new AuthorizationError(mappings?.length > 1 ? 'STUDENT_IDENTITY_CONFLICT' : 'STUDENT_ACCOUNT_NOT_LINKED', 'This account is not linked to an active student profile. Contact the T&P cell.');
    }
    const mapping = mappings[0];
    if (mapping.user_id !== user.$id || mapping.is_active !== true || !mapping.student_id) {
      throw new AuthorizationError('STUDENT_ACCOUNT_INACTIVE', 'This student account is inactive. Contact the T&P cell.');
    }
    const student = await findStudentById(mapping.student_id);
    if (!student || student.$id !== mapping.student_id || student.is_archived === true) {
      throw new AuthorizationError('STUDENT_PROFILE_UNAVAILABLE', 'The linked student profile is unavailable. Contact the T&P cell.');
    }
    if (!student.university_email || typeof user.email !== 'string' || user.email.trim().toLowerCase() !== student.university_email.trim().toLowerCase()) {
      throw new AuthorizationError('STUDENT_EMAIL_MISMATCH', 'Your verified account email does not match the university email on your student record. Contact the T&P cell.');
    }
    return { user, mapping, student, role: 'STUDENT' };
  };
}

module.exports = { STUDENT_FIRST_LOGIN_LABEL, createStudentIdentityResolver };

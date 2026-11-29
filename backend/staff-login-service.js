'use strict';

const GENERIC_LOGIN_ERROR = 'Invalid Login ID or password.';
const DUMMY_AUTH_EMAIL = 'login-target-probe@invalid.invalid';

function createStaffLoginService({ findMember, verifyPassword, revokeSession, AppError }) {
  if (![findMember, verifyPassword, revokeSession, AppError].every((dependency) => typeof dependency === 'function')) {
    throw new TypeError('Staff login service dependencies are required.');
  }

  return async function resolveLoginTarget(loginId, password) {
    if (typeof loginId !== 'string' || !loginId.trim() || loginId.trim().length > 40
      || typeof password !== 'string' || !password || password.length > 256) {
      throw new AppError('UNAUTHENTICATED', GENERIC_LOGIN_ERROR, 401);
    }

    const member = await findMember(loginId.trim().toLowerCase());
    if (!member || !member.is_active || !member.email || !member.user_id) {
      // Keep unknown/inactive IDs on the Appwrite password-verification path
      // too, reducing response-time differences that could reveal valid IDs.
      try { await verifyPassword(DUMMY_AUTH_EMAIL, password); } catch { /* Deliberately return the generic denial below. */ }
      throw new AppError('UNAUTHENTICATED', GENERIC_LOGIN_ERROR, 401);
    }

    let session;
    try {
      session = await verifyPassword(member.email, password);
    } catch {
      throw new AppError('UNAUTHENTICATED', GENERIC_LOGIN_ERROR, 401);
    }

    if (!session?.$id || session.userId !== member.user_id) {
      if (session?.$id && session.userId) {
        await revokeSession(session.userId, session.$id).catch(() => undefined);
      }
      throw new AppError('UNAUTHENTICATED', GENERIC_LOGIN_ERROR, 401);
    }

    try {
      await revokeSession(session.userId, session.$id);
    } catch {
      throw new AppError('AUTHENTICATION_UNAVAILABLE', 'Sign-in could not be completed. Please retry.', 503);
    }

    return { email: member.email };
  };
}

module.exports = { createStaffLoginService };

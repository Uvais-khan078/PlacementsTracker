'use strict';

const STAFF_ROLES = Object.freeze(['SUPER_ADMIN', 'COMMITTEE_MEMBER']);

class AuthorizationError extends Error {
  constructor(code, message, status = 403) {
    super(message);
    this.name = 'AuthorizationError';
    this.code = code;
    this.status = status;
  }
}

function isStaffRole(role) { return STAFF_ROLES.includes(role); }

function requireStaffProfile(profile) {
  if (!profile) throw new AuthorizationError('MEMBER_PROFILE_NOT_FOUND', 'Your account is not provisioned for UKTech T&P.');
  if (!profile.is_active) throw new AuthorizationError('ACCOUNT_INACTIVE', 'This account has been deactivated.');
  if (!isStaffRole(profile.role)) throw new AuthorizationError('FORBIDDEN', 'This account has an unsupported staff role.');
  return profile;
}

module.exports = { AuthorizationError, STAFF_ROLES, isStaffRole, requireStaffProfile };

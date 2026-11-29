'use strict';

class ProvisioningError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.name = 'ProvisioningError';
    this.code = code;
    this.status = status;
  }
}

async function requireTpo(authorizeActor, actorUserId) {
  if (!actorUserId) throw new ProvisioningError('VALIDATION_ERROR', 'A provisioning actor is required.', 400);
  const actor = await authorizeActor(actorUserId);
  // authorizeActor returns a member table row. Its $id is the row ID, so
  // compare the authenticated Appwrite user against the row's user_id.
  if (!actor || actor.user_id !== actorUserId || actor.is_active !== true || actor.role !== 'SUPER_ADMIN') {
    throw new ProvisioningError('FORBIDDEN', 'Only an active TPO/Super Admin can manage student accounts.', 403);
  }
  return actor;
}

function validEmail(value) { return typeof value === 'string' && /^\S+@\S+\.\S+$/.test(value.trim()); }

function buildStudentRecoveryRedirectUrl({ configuredUrl, frontendOrigin = 'http://localhost:5173' } = {}) {
  const fallbackOrigin = String(frontendOrigin).split(',')[0].trim();
  const redirectUrl = new URL(configuredUrl || fallbackOrigin);
  // Student setup links must land in the student portal, never the staff reset page.
  redirectUrl.pathname = '/student/login';
  redirectUrl.search = '?password_recovery=1';
  redirectUrl.hash = '';
  return redirectUrl.toString();
}

function verifyTpoRosterRollCall({ student, identityEvidence, actor }) {
  if (!student || !actor || actor.role !== 'SUPER_ADMIN' || actor.is_active !== true) return false;
  if (identityEvidence?.method !== 'TPO_ROSTER_GROUP_ROLL_CALL') return false;
  if (identityEvidence.rosterConfirmed !== true || identityEvidence.rollCallConfirmed !== true) return false;
  const submittedRoll = typeof identityEvidence.rollNumber === 'string' ? identityEvidence.rollNumber.trim().toLowerCase() : '';
  const recordedRoll = typeof student.university_roll_number === 'string' ? student.university_roll_number.trim().toLowerCase() : '';
  return Boolean(submittedRoll && recordedRoll && submittedRoll === recordedRoll);
}

async function recordLifecycleAudit(recordAudit, { action, actorUserId, studentId, mappingId, verificationMethod }) {
  try {
    await recordAudit({
      action,
      actorUserId,
      studentId,
      mappingId,
      ...(verificationMethod ? { verificationMethod } : {}),
      outcome: 'SUCCESS',
      occurredAt: new Date().toISOString(),
    });
  } catch (error) {
    const auditError = new ProvisioningError('AUDIT_RECONCILIATION_REQUIRED', 'The account state changed, but its audit event could not be recorded. Reconcile the audit history before continuing.', 500);
    auditError.cause = error;
    throw auditError;
  }
}

// Student identity is confirmed by active TPO roster and group roll call.
function createStudentProvisioner({ authorizeActor, verifyStudentIdentity, findStudent, findMappingByStudentId, findMappingByUserId, provisionAuthUser, createMapping, recordAudit }) {
  const dependencies = [authorizeActor, verifyStudentIdentity, findStudent, findMappingByStudentId, findMappingByUserId, provisionAuthUser, createMapping, recordAudit];
  if (dependencies.some((dependency) => typeof dependency !== 'function')) throw new TypeError('Student provisioner dependencies must be functions.');

  return async function provisionStudent({ studentId, actorUserId, identityEvidence }) {
    if (!studentId || !actorUserId) throw new ProvisioningError('VALIDATION_ERROR', 'A student record and provisioning actor are required.', 400);
    const actor = await requireTpo(authorizeActor, actorUserId);
    const student = await findStudent(studentId);
    if (!student || student.$id !== studentId || student.is_archived === true) throw new ProvisioningError('STUDENT_NOT_AVAILABLE', 'The selected active student record was not found.');
    if (!validEmail(student.university_email)) throw new ProvisioningError('UNIVERSITY_EMAIL_REQUIRED', 'A valid university email is required before student account provisioning.', 400);
    if (await verifyStudentIdentity({ student, identityEvidence, actor, operation: 'PROVISION' }) !== true) {
      throw new ProvisioningError('STUDENT_IDENTITY_UNVERIFIED', 'The student identity could not be verified by the approved university verification policy.', 403);
    }
    if (await findMappingByStudentId(studentId)) throw new ProvisioningError('STUDENT_ALREADY_LINKED', 'This student already has an account mapping.');

    const provisioned = await provisionAuthUser({ student, actorUserId });
    const sameUniversityEmail = typeof provisioned?.email === 'string'
      && provisioned.email.trim().toLowerCase() === student.university_email.trim().toLowerCase();
    const newlyProvisioned = provisioned?.createdNow === true && (provisioned.temporaryPasswordAssigned === true || provisioned.invitationSent === true);
    const existingVerifiedAccount = provisioned?.existingVerified === true && provisioned.createdNow === false;
    if (!provisioned || !provisioned.userId || (!newlyProvisioned && !existingVerifiedAccount) || !sameUniversityEmail) {
      if (provisioned?.userId && provisioned.createdNow === true) {
        const reconciliation = new ProvisioningError('AUTH_ACCOUNT_RECONCILIATION_REQUIRED', 'The Auth account was created, but its email/invitation checks did not pass. The account was retained and must be reconciled before retrying.', 500);
        reconciliation.authUserId = provisioned.userId;
        throw reconciliation;
      }
      throw new ProvisioningError('PROVISIONING_POLICY_REQUIRED', 'The provider must create a new Auth account at the student university email and configure its first-login password setup.', 500);
    }
    if (await findMappingByUserId(provisioned.userId)) {
      throw new ProvisioningError('AUTH_USER_ALREADY_LINKED', 'The Appwrite account is already linked to a student profile. No account or record was deleted.');
    }
    try {
      const timestamp = new Date().toISOString();
      const mapping = await createMapping({
        user_id: provisioned.userId,
        student_id: student.$id,
        is_active: provisioned.activateImmediately === true,
        created_at: timestamp,
        created_by: actorUserId,
        updated_at: timestamp,
        updated_by: actorUserId,
      });
      await recordLifecycleAudit(recordAudit, { action: 'STUDENT_ACCOUNT_PROVISIONED', actorUserId, studentId: student.$id, mappingId: mapping.$id, verificationMethod: identityEvidence?.method });
      return { ...mapping, account_created: newlyProvisioned, setup_email_requested: provisioned.invitationSent === true, must_change_password: provisioned.passwordChangeRequired === true, temporary_password_assigned: provisioned.temporaryPasswordAssigned === true, temporary_password: provisioned.temporaryPasswordAssigned === true ? provisioned.initialPassword : undefined };
    } catch (error) {
      if (error instanceof ProvisioningError && error.code === 'AUDIT_RECONCILIATION_REQUIRED') throw error;
      const reconciliation = new ProvisioningError('AUTH_ACCOUNT_UNLINKED', 'The Auth account remains intact, but its inactive student mapping was not fully recorded. An administrator must reconcile this account.', 500);
      reconciliation.authUserId = provisioned.userId;
      reconciliation.cause = error;
      throw reconciliation;
    }
  };
}

function createStudentAccountActivator({ authorizeActor, verifyStudentIdentity, findStudent, findMappingByStudentId, isAuthUserEmailVerified, requireEmailVerification = true, updateMapping, recordAudit, action = 'STUDENT_ACCOUNT_ACTIVATED' }) {
  const dependencies = [authorizeActor, verifyStudentIdentity, findStudent, findMappingByStudentId, isAuthUserEmailVerified, updateMapping, recordAudit];
  if (dependencies.some((dependency) => typeof dependency !== 'function')) throw new TypeError('Student account activator dependencies must be functions.');
  if (!['STUDENT_ACCOUNT_ACTIVATED', 'STUDENT_ACCOUNT_REACTIVATED'].includes(action)) throw new TypeError('Invalid student activation audit action.');

  return async function activateStudentAccount({ studentId, actorUserId, identityEvidence }) {
    if (!studentId || !actorUserId) throw new ProvisioningError('VALIDATION_ERROR', 'A student record and actor are required.', 400);
    const actor = await requireTpo(authorizeActor, actorUserId);
    const student = await findStudent(studentId);
    if (!student || student.$id !== studentId || student.is_archived === true) throw new ProvisioningError('STUDENT_NOT_AVAILABLE', 'The selected active student record was not found.');
    const mapping = await findMappingByStudentId(studentId);
    if (!mapping || !mapping.user_id) throw new ProvisioningError('STUDENT_ACCOUNT_NOT_LINKED', 'This student has no account mapping.', 404);
    if (mapping.is_active === true) return mapping;
    if (await verifyStudentIdentity({ student, identityEvidence, actor, operation: action }) !== true) {
      throw new ProvisioningError('STUDENT_IDENTITY_UNVERIFIED', 'The student identity could not be verified by the approved university verification policy.', 403);
    }
    if (requireEmailVerification && await isAuthUserEmailVerified(mapping.user_id, student) !== true) {
      throw new ProvisioningError('UNIVERSITY_EMAIL_UNVERIFIED', 'The student must verify their university email before the account can be activated.', 403);
    }
    const timestamp = new Date().toISOString();
    const updated = await updateMapping(mapping.$id, { is_active: true, updated_at: timestamp, updated_by: actorUserId });
    await recordLifecycleAudit(recordAudit, { action, actorUserId, studentId, mappingId: mapping.$id, verificationMethod: identityEvidence?.method });
    return updated;
  };
}

function createStudentAccountDeactivator({ authorizeActor, findMappingByStudentId, updateMapping, recordAudit }) {
  if ([authorizeActor, findMappingByStudentId, updateMapping, recordAudit].some((dependency) => typeof dependency !== 'function')) throw new TypeError('Student deactivator dependencies must be functions.');
  return async function deactivateStudentAccount({ studentId, actorUserId }) {
    if (!studentId || !actorUserId) throw new ProvisioningError('VALIDATION_ERROR', 'A student record and actor are required.', 400);
    await requireTpo(authorizeActor, actorUserId);
    const mapping = await findMappingByStudentId(studentId);
    if (!mapping) throw new ProvisioningError('STUDENT_ACCOUNT_NOT_LINKED', 'This student has no account mapping.', 404);
    if (mapping.is_active !== true) return mapping;
    const timestamp = new Date().toISOString();
    const updated = await updateMapping(mapping.$id, { is_active: false, updated_at: timestamp, updated_by: actorUserId });
    await recordLifecycleAudit(recordAudit, { action: 'STUDENT_ACCOUNT_DEACTIVATED', actorUserId, studentId, mappingId: mapping.$id });
    return updated;
  };
}

function createStudentAccountReactivator(dependencies) {
  return createStudentAccountActivator({ ...dependencies, action: 'STUDENT_ACCOUNT_REACTIVATED' });
}

function createStudentSetupEmailResender({ authorizeActor, findStudent, findMappingByStudentId, isAuthUserEmailVerified, sendSetupEmail }) {
  const dependencies = [authorizeActor, findStudent, findMappingByStudentId, isAuthUserEmailVerified, sendSetupEmail];
  if (dependencies.some((dependency) => typeof dependency !== 'function')) throw new TypeError('Student setup email dependencies must be functions.');
  return async function resendStudentSetupEmail({ studentId, actorUserId }) {
    await requireTpo(authorizeActor, actorUserId);
    const student = await findStudent(studentId);
    const mapping = await findMappingByStudentId(studentId);
    if (!student || student.$id !== studentId || student.is_archived === true || !mapping?.user_id) throw new ProvisioningError('STUDENT_ACCOUNT_NOT_LINKED', 'This student has no linked account.', 404);
    if (mapping.is_active === true) throw new ProvisioningError('STUDENT_ACCOUNT_ALREADY_ACTIVE', 'This student account is already active.', 409);
    if (await isAuthUserEmailVerified(mapping.user_id, student)) throw new ProvisioningError('UNIVERSITY_EMAIL_ALREADY_VERIFIED', 'The university email is already verified. Refresh the account status before continuing.', 409);
    const email = String(student.university_email || '').trim().toLowerCase();
    if (!validEmail(email)) throw new ProvisioningError('UNIVERSITY_EMAIL_REQUIRED', 'A valid university email is required.', 400);
    await sendSetupEmail({ email });
    return { sent: true };
  };
}

module.exports = { ProvisioningError, buildStudentRecoveryRedirectUrl, createStudentAccountActivator, createStudentAccountDeactivator, createStudentAccountReactivator, createStudentProvisioner, createStudentSetupEmailResender, verifyTpoRosterRollCall };

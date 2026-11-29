'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createStaffLoginService } = require('../staff-login-service');

class TestError extends Error {
  constructor(code, message, status) { super(message); this.code = code; this.status = status; }
}

const member = { login_id: 'tpo_utu', email: 'tpo@example.test', user_id: 'auth-user-1', is_active: true };
const loginError = { code: 'UNAUTHENTICATED', message: 'Invalid Login ID or password.', status: 401 };

function createHarness(overrides = {}) {
  const calls = { find: [], verify: [], revoke: [] };
  const service = createStaffLoginService({
    findMember: async (id) => { calls.find.push(id); return member; },
    verifyPassword: async (email, password) => { calls.verify.push([email, password]); return { $id: 'session-1', userId: member.user_id }; },
    revokeSession: async (userId, sessionId) => { calls.revoke.push([userId, sessionId]); },
    AppError: TestError,
    ...overrides,
  });
  return { calls, service };
}

test('login target requires both Login ID and password and returns generic denial', async () => {
  const { calls, service } = createHarness();
  await assert.rejects(service('TPO_UTU', ''), (error) => error.status === 401 && error.message === loginError.message);
  assert.equal(calls.find.length, 0);
});

test('unknown and inactive Login IDs use a dummy Appwrite check and do not disclose an email', async () => {
  for (const record of [null, { ...member, is_active: false }]) {
    const calls = { verify: [] };
    const service = createStaffLoginService({
      findMember: async () => record,
      verifyPassword: async (email, password) => { calls.verify.push([email, password]); throw new Error('Invalid credentials'); },
      revokeSession: async () => undefined,
      AppError: TestError,
    });
    await assert.rejects(service('TPO_UTU', 'candidate-password'), (error) => error.status === 401 && error.message === loginError.message);
    assert.deepEqual(calls.verify, [['login-target-probe@invalid.invalid', 'candidate-password']]);
  }
});

test('wrong password returns the same generic denial and never returns the member email', async () => {
  const { calls, service } = createHarness({ verifyPassword: async () => { throw new Error('Appwrite credential details'); } });
  await assert.rejects(service('TPO_UTU', 'wrong-password'), (error) => error.status === 401 && error.message === loginError.message);
  assert.equal(calls.revoke.length, 0);
});

test('verified mapped login revokes its temporary Appwrite session before returning email', async () => {
  const { calls, service } = createHarness();
  const result = await service(' TPO_UTU ', 'valid-password');
  assert.deepEqual(result, { email: member.email });
  assert.deepEqual(calls.find, ['tpo_utu']);
  assert.deepEqual(calls.verify, [[member.email, 'valid-password']]);
  assert.deepEqual(calls.revoke, [[member.user_id, 'session-1']]);
});

test('a valid password for an unrelated Auth account is denied and the temporary session is revoked', async () => {
  const calls = { revoke: [] };
  const service = createStaffLoginService({
    findMember: async () => member,
    verifyPassword: async () => ({ $id: 'session-other', userId: 'auth-user-other' }),
    revokeSession: async (userId, sessionId) => { calls.revoke.push([userId, sessionId]); },
    AppError: TestError,
  });
  await assert.rejects(service('TPO_UTU', 'valid-password'), (error) => error.status === 401 && error.message === loginError.message);
  assert.deepEqual(calls.revoke, [['auth-user-other', 'session-other']]);
});

test('email is not returned if the temporary verification session cannot be revoked', async () => {
  const { service } = createHarness({ revokeSession: async () => { throw new Error('revoke failed'); } });
  await assert.rejects(service('TPO_UTU', 'valid-password'), (error) => error.status === 503 && !error.message.includes(member.email));
});

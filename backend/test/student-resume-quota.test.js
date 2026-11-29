'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createResumeQuotaFromEnvironment, createUpstashResumeQuota, RESUME_UPLOAD_INCREMENT_SCRIPT } = require('../student-resume-quota');

const config = { url: 'https://quota.example.test', token: 'synthetic-test-token', uploadLimit: 3, windowSeconds: 3600 };

test('shared resume quota is unavailable until HTTPS store, token and an explicit positive limit exist', () => {
  assert.equal(createResumeQuotaFromEnvironment({}), null);
  assert.equal(createUpstashResumeQuota({ ...config, url: 'http://quota.example.test' }), null);
  assert.equal(createUpstashResumeQuota({ ...config, uploadLimit: 0 }), null);
});

test('quota environment config builds an adapter without disclosing or copying credentials', () => {
  const quota = createResumeQuotaFromEnvironment({ UPSTASH_REDIS_REST_URL: config.url, UPSTASH_REDIS_REST_TOKEN: config.token, STUDENT_RESUME_UPLOADS_PER_WINDOW: '4', STUDENT_RESUME_QUOTA_WINDOW_SECONDS: '7200' }, async () => ({ ok: true, json: async () => ({ result: 1 }) }));
  assert.equal(quota.uploadLimit, 4);
  assert.equal(quota.windowSeconds, 7200);
});

test('quota uses one atomic Lua request keyed by opaque student record ID', async () => {
  let captured;
  const quota = createUpstashResumeQuota({ ...config, fetchImpl: async (url, options) => {
    captured = { url, options, command: JSON.parse(options.body) };
    return { ok: true, json: async () => ({ result: 2 }) };
  } });
  assert.deepEqual(await quota.consume('student-record-1'), { count: 2, limit: 3, windowSeconds: 3600 });
  assert.equal(captured.url, config.url);
  assert.equal(captured.options.method, 'POST');
  assert.equal(captured.options.headers.Authorization, `Bearer ${config.token}`);
  assert.equal(captured.command[0], 'EVAL');
  assert.equal(captured.command[1], RESUME_UPLOAD_INCREMENT_SCRIPT);
  assert.equal(captured.command[2], '1');
  assert.equal(captured.command[3], 'uktech:student-resume-upload:student-record-1');
  assert.equal(captured.command[4], String(config.windowSeconds));
  assert.match(captured.command[1], /INCR/);
  assert.match(captured.command[1], /EXPIRE/);
});

test('quota denies uploads past the configured per-student limit', async () => {
  const quota = createUpstashResumeQuota({ ...config, fetchImpl: async () => ({ ok: true, json: async () => ({ result: 4 }) }) });
  await assert.rejects(quota.consume('student-record-1'), { code: 'RESUME_UPLOAD_RATE_LIMITED', status: 429 });
});

test('quota provider errors fail closed without returning upstream error details', async () => {
  const quota = createUpstashResumeQuota({ ...config, fetchImpl: async () => ({ ok: false, json: async () => ({ error: 'private upstream detail' }) }) });
  await assert.rejects(quota.consume('student-record-1'), (error) => error.status === 503 && error.code === 'RESUME_UPLOAD_QUOTA_UNAVAILABLE' && !error.message.includes('private upstream detail'));
});

test('quota network failures fail closed', async () => {
  const quota = createUpstashResumeQuota({ ...config, fetchImpl: async () => { throw new Error('secret token leaked'); } });
  await assert.rejects(quota.consume('student-record-1'), (error) => error.status === 503 && !error.message.includes('secret'));
});

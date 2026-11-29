'use strict';

const RESUME_UPLOAD_INCREMENT_SCRIPT = [
  "local count = redis.call('INCR', KEYS[1])",
  "if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end",
  'return count',
].join('\n');

function quotaError(code, message, status = 503) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

function createUpstashResumeQuota({ url, token, uploadLimit, windowSeconds, fetchImpl = globalThis.fetch }) {
  if (!url || !token || !Number.isSafeInteger(uploadLimit) || uploadLimit < 1
    || !Number.isSafeInteger(windowSeconds) || windowSeconds < 60 || typeof fetchImpl !== 'function') return null;
  let endpoint;
  try { endpoint = new URL(url); } catch { return null; }
  if (endpoint.protocol !== 'https:') return null;

  const baseUrl = endpoint.toString().replace(/\/$/, '');
  return {
    uploadLimit,
    windowSeconds,
    consume: async (studentId) => {
      const key = `uktech:student-resume-upload:${encodeURIComponent(String(studentId))}`;
      let response;
      let result;
      try {
        response = await fetchImpl(baseUrl, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(['EVAL', RESUME_UPLOAD_INCREMENT_SCRIPT, '1', key, String(windowSeconds)]),
          signal: AbortSignal.timeout(5000),
        });
        result = await response.json();
      } catch {
        throw quotaError('RESUME_UPLOAD_QUOTA_UNAVAILABLE', 'Resume uploads are temporarily unavailable. Please retry later.');
      }

      const count = Number(result?.result);
      if (!response.ok || result?.error || !Number.isSafeInteger(count) || count < 1) {
        throw quotaError('RESUME_UPLOAD_QUOTA_UNAVAILABLE', 'Resume uploads are temporarily unavailable. Please retry later.');
      }
      if (count > uploadLimit) {
        throw quotaError('RESUME_UPLOAD_RATE_LIMITED', 'You have reached the resume upload limit. Please try again later.', 429);
      }
      return { count, limit: uploadLimit, windowSeconds };
    },
  };
}

function createResumeQuotaFromEnvironment(env = process.env, fetchImpl = globalThis.fetch) {
  const limitValue = Number(env.STUDENT_RESUME_UPLOADS_PER_WINDOW);
  const windowValue = Number(env.STUDENT_RESUME_QUOTA_WINDOW_SECONDS || 86400);
  return createUpstashResumeQuota({
    url: env.UPSTASH_REDIS_REST_URL,
    token: env.UPSTASH_REDIS_REST_TOKEN,
    uploadLimit: Number.isSafeInteger(limitValue) ? limitValue : 0,
    windowSeconds: Number.isSafeInteger(windowValue) ? windowValue : 0,
    fetchImpl,
  });
}

module.exports = { RESUME_UPLOAD_INCREMENT_SCRIPT, createResumeQuotaFromEnvironment, createUpstashResumeQuota };

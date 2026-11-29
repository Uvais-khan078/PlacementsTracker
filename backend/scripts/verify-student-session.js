'use strict';

require('dotenv').config({ path: process.env.DOTENV_CONFIG_PATH || '.env.student-test' });

const readline = require('node:readline/promises');
const { isIsolatedStudentTarget } = require('../student-target');

function extractSessionSecret(response, sessionBody, projectId) {
  if (sessionBody?.secret) return sessionBody.secret;
  const cookieName = `a_session_${projectId}`;
  const fallback = response.headers.get('x-fallback-cookies');
  if (fallback) {
    try {
      const cookies = JSON.parse(fallback);
      if (cookies[cookieName]) return cookies[cookieName];
    } catch { /* Try the standard Set-Cookie header below. */ }
  }
  const setCookies = response.headers.getSetCookie?.() || [];
  for (const setCookie of setCookies) {
    const match = setCookie.match(new RegExp(`(?:^|;\\s*)${cookieName}=([^;]*)`));
    if (match) return decodeURIComponent(match[1]);
  }
  return '';
}

async function requestJson(url, options) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  return { response, body };
}

function promptHidden(label) {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') throw new Error('Run this verifier directly in a local interactive terminal; password input must not be piped or logged.');
  process.stdout.write(label);
  return new Promise((resolve, reject) => {
    let value = '';
    const onData = (chunk) => {
      for (const character of String(chunk)) {
        if (character === '\u0003') { cleanup(); reject(new Error('Cancelled.')); return; }
        if (character === '\r' || character === '\n') { cleanup(); process.stdout.write('\n'); resolve(value); return; }
        if (character === '\u007f' || character === '\b') value = value.slice(0, -1);
        else if (character >= ' ') value += character;
      }
    };
    const cleanup = () => { process.stdin.off('data', onData); process.stdin.setRawMode(false); process.stdin.pause(); };
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', onData);
  });
}

async function main() {
  if (!isIsolatedStudentTarget()) throw new Error('Refusing live student verification: configure backend/.env.student-test so APPWRITE_* exactly matches the explicit isolated test target.');
  const backendUrl = process.env.STUDENT_TEST_BACKEND_URL || 'http://localhost:5000';
  const parsedBackendUrl = new URL(backendUrl);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(parsedBackendUrl.hostname)) throw new Error('The verifier only calls a local backend URL.');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const email = (await rl.question('Synthetic student university email: ')).trim().toLowerCase();
  rl.close();
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('Enter a valid synthetic student email.');
  const password = await promptHidden('Password (input hidden): ');
  const appwriteEndpoint = process.env.APPWRITE_ENDPOINT.replace(/\/$/, '');
  const projectId = process.env.APPWRITE_PROJECT_ID;
  let sessionSecret = '';
  let stage = 'Appwrite email/password sign-in';
  let sessionCreated = false;
  try {
    const login = await requestJson(`${appwriteEndpoint}/account/sessions/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Appwrite-Project': projectId, Origin: 'http://localhost:5173' },
      body: JSON.stringify({ email, password }),
    });
    if (!login.response.ok) throw new Error(login.body.message || 'Appwrite sign-in failed.');
    sessionCreated = true;
    sessionSecret = extractSessionSecret(login.response, login.body, projectId);
    if (!sessionSecret) throw new Error('Appwrite accepted sign-in but returned no readable session cookie.');
    console.log('emailPasswordSignIn: PASS');
    stage = 'Appwrite session account lookup';
    const sessionHeaders = { 'X-Appwrite-Project': projectId, 'X-Appwrite-Session': sessionSecret };
    const accountResult = await requestJson(`${appwriteEndpoint}/account`, { headers: sessionHeaders });
    if (!accountResult.response.ok) throw new Error(accountResult.body.message || 'Appwrite session account lookup failed.');
    const user = accountResult.body;
    if (user.emailVerification !== true || user.email.trim().toLowerCase() !== email) throw new Error('The signed-in test account is not verified at the entered email.');
    console.log('sessionAccountLookup: PASS');
    stage = 'Appwrite JWT creation';
    const jwtResult = await requestJson(`${appwriteEndpoint}/account/jwts`, { method: 'POST', headers: { ...sessionHeaders, 'Content-Type': 'application/json' }, body: '{}' });
    if (!jwtResult.response.ok || !jwtResult.body.jwt) throw new Error(jwtResult.body.message || 'Appwrite did not issue a session JWT.');
    const { jwt } = jwtResult.body;
    console.log('sessionJwtCreation: PASS');
    stage = 'student profile endpoint';
    const profileResponse = await fetch(`${backendUrl}/api/student/profile`, { headers: { Authorization: `Bearer ${jwt}` } });
    const profileBody = await profileResponse.json().catch(() => ({}));
    if (!profileResponse.ok || !profileBody.data?.id) {
      console.log(`studentProfile: FAIL (${profileResponse.status}; ${profileBody.error?.code || 'UNKNOWN'})`);
      process.exitCode = 1;
      return;
    }
    stage = 'staff endpoint denial';
    const staffResponse = await fetch(`${backendUrl}/api/auth/profile`, { headers: { Authorization: `Bearer ${jwt}` } });
    console.log(`verifiedStudentSession: PASS`);
    console.log(`ownStudentProfile: PASS (HTTP ${profileResponse.status})`);
    console.log(`staffProfileDenied: ${staffResponse.status === 403 ? 'PASS' : `FAIL (HTTP ${staffResponse.status})`}`);
    if (staffResponse.status !== 403) process.exitCode = 1;
  } catch (error) {
    if (error && typeof error === 'object') error.verificationStage = stage;
    throw error;
  } finally {
    if (sessionCreated && sessionSecret) {
      try { await fetch(`${appwriteEndpoint}/account/sessions/current`, { method: 'DELETE', headers: { 'X-Appwrite-Project': projectId, 'X-Appwrite-Session': sessionSecret } }); } catch { /* The short-lived test session may already be gone. */ }
    }
  }
}

main().catch((error) => {
  console.error(`Student session verification stopped during ${error?.verificationStage || 'setup'}: ${error.message}`);
  process.exitCode = 1;
});

'use strict';

const sdk = require('node-appwrite');
const { requireStaffProfile } = require('./auth-policy');

const endpoint = (process.env.APPWRITE_ENDPOINT || '').replace(/\/$/, '');
const projectId = process.env.APPWRITE_PROJECT_ID;
const databaseId = process.env.APPWRITE_DATABASE_ID;
const apiKey = process.env.APPWRITE_API_KEY;
const recruitmentBucketId = process.env.APPWRITE_RECRUITMENT_BUCKET_ID || process.env.APPWRITE_STORAGE_BUCKET_ID || 'recruitment-documents';

const missingConfiguration = [
  !endpoint && 'APPWRITE_ENDPOINT',
  !projectId && 'APPWRITE_PROJECT_ID',
  !databaseId && 'APPWRITE_DATABASE_ID',
  !apiKey && 'APPWRITE_API_KEY',
].filter(Boolean);

// Let the HTTP app boot even if deployment variables were omitted. The health
// routes can then report a safe diagnostic instead of Vercel failing invocation.
const adminClient = missingConfiguration.length
  ? null
  : new sdk.Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey);
const adminTables = adminClient ? new sdk.TablesDB(adminClient) : null;
const adminUsers = adminClient ? new sdk.Users(adminClient) : null;
const adminStorage = adminClient ? new sdk.Storage(adminClient) : null;
const adminMessaging = adminClient ? new sdk.Messaging(adminClient) : null;
const authenticationInFlight = new Map();

function getJwtClient(jwt) {
  return new sdk.Client().setEndpoint(endpoint).setProject(projectId).setJWT(jwt);
}

async function getAuthenticatedUser(jwt) {
  if (!jwt) throw new AppError('UNAUTHENTICATED', 'A valid Appwrite session is required.', 401);
  try {
    return await new sdk.Account(getJwtClient(jwt)).get();
  } catch {
    throw new AppError('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  }
}

async function getMemberProfile(userId) {
  const result = await adminTables.listRows({
    databaseId,
    tableId: 'members',
    queries: [sdk.Query.equal('user_id', [userId]), sdk.Query.limit(1)],
  });
  try { return requireStaffProfile(result.rows[0]); }
  catch (error) { throw new AppError(error.code, error.message, error.status); }
}

async function authenticateRequest(request) {
  const header = request.get('authorization') || '';
  const jwt = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!jwt) throw new AppError('UNAUTHENTICATED', 'A valid Appwrite session is required.', 401);
  const existing = authenticationInFlight.get(jwt);
  if (existing) return existing;
  const pending = (async () => {
    const user = await getAuthenticatedUser(jwt);
    const member = await getMemberProfile(user.$id);
    return { user, member };
  })();
  authenticationInFlight.set(jwt, pending);
  try { return await pending; }
  finally { if (authenticationInFlight.get(jwt) === pending) authenticationInFlight.delete(jwt); }
}

class AppError extends Error {
  constructor(code, message, status = 400, fieldErrors = undefined) {
    super(message);
    this.code = code;
    this.status = status;
    this.fieldErrors = fieldErrors;
  }
}

module.exports = { AppError, adminTables, adminUsers, adminStorage, adminMessaging, authenticateRequest, databaseId, endpoint, getAuthenticatedUser, missingConfiguration, projectId, recruitmentBucketId, sdk };

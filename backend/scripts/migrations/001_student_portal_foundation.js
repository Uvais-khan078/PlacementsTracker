'use strict';

const sdk = require('node-appwrite');
const { EXISTING_TABLE_INDEXES, EXISTING_TABLES_REQUIRED, STUDENT_PORTAL_TABLES, indexDefinitionMatches } = require('../../student-portal-schema');

const REQUIRED_ENV = [
  'STUDENT_PORTAL_TARGET',
  'STUDENT_PORTAL_TEST_ENDPOINT',
  'STUDENT_PORTAL_TEST_PROJECT_ID',
  'STUDENT_PORTAL_TEST_DATABASE_ID',
  'STUDENT_PORTAL_TEST_API_KEY',
  'STUDENT_PORTAL_CONFIRM_PROJECT_ID',
];
const PRODUCTION_CONFIRMATION = 'I_CONFIRM_PRODUCTION_SCHEMA_ONLY';

function validateTargetEnvironment(env) {
  if (env.STUDENT_PORTAL_TARGET === 'production') {
    if (env.STUDENT_PORTAL_CONFIRM_PRODUCTION !== PRODUCTION_CONFIRMATION) throw new Error('Refusing production migration: explicit schema-only confirmation is required.');
    if (!env.APPWRITE_ENDPOINT || !env.APPWRITE_PROJECT_ID || !env.APPWRITE_DATABASE_ID || !env.APPWRITE_API_KEY) throw new Error('Refusing production migration: configured Appwrite server settings are incomplete.');
    if (env.STUDENT_PORTAL_PRODUCTION_PROJECT_ID !== env.APPWRITE_PROJECT_ID) throw new Error('Refusing production migration: confirmed project ID does not match APPWRITE_PROJECT_ID.');
    if (env.STUDENT_PORTAL_PRODUCTION_DATABASE_ID !== env.APPWRITE_DATABASE_ID) throw new Error('Refusing production migration: confirmed database ID does not match APPWRITE_DATABASE_ID.');
    return { endpoint: env.APPWRITE_ENDPOINT, projectId: env.APPWRITE_PROJECT_ID, databaseId: env.APPWRITE_DATABASE_ID, apiKey: env.APPWRITE_API_KEY, target: 'production' };
  }
  const missing = REQUIRED_ENV.filter((key) => !env[key]);
  if (missing.length) throw new Error(`Refusing migration: missing isolated-test settings (${missing.join(', ')}).`);
  if (env.STUDENT_PORTAL_TARGET !== 'isolated-test') throw new Error('Refusing migration: STUDENT_PORTAL_TARGET must be isolated-test.');
  if (env.STUDENT_PORTAL_TEST_PROJECT_ID !== env.STUDENT_PORTAL_CONFIRM_PROJECT_ID) throw new Error('Refusing migration: confirmation project ID does not match the isolated test project ID.');
  return {
    endpoint: env.STUDENT_PORTAL_TEST_ENDPOINT,
    projectId: env.STUDENT_PORTAL_TEST_PROJECT_ID,
    databaseId: env.STUDENT_PORTAL_TEST_DATABASE_ID,
    apiKey: env.STUDENT_PORTAL_TEST_API_KEY,
    target: 'isolated-test',
  };
}

function appwriteErrorCode(error) { return Number(error?.code) || 0; }

async function ensureTable(db, databaseId, tableId) {
  let table;
  try { table = await db.getTable({ databaseId, tableId }); }
  catch (error) {
    if (appwriteErrorCode(error) !== 404) throw error;
    try { table = await db.createTable({ databaseId, tableId, name: tableId, permissions: [], rowSecurity: true, enabled: true }); }
    catch (createError) {
      if (appwriteErrorCode(createError) !== 409) throw createError;
      table = await db.getTable({ databaseId, tableId });
    }
  }
  const permissions = table.$permissions || table.permissions || [];
  if (table.enabled !== true || table.rowSecurity !== true || permissions.length !== 0) {
    throw new Error(`Table ${tableId} is not enabled with row security and no table-level permissions; stopping.`);
  }
  return table;
}

async function listColumns(db, databaseId, tableId) {
  const result = await db.listColumns({ databaseId, tableId, queries: [sdk.Query.limit(100)] });
  return new Map(result.columns.map((column) => [column.key, column]));
}

async function ensureColumn(db, databaseId, tableId, [key, type, options = {}]) {
  const required = Boolean(options.required);
  const current = await listColumns(db, databaseId, tableId);
  const found = current.get(key);
  if (found) {
    const expectedApiType = type === 'enum' ? 'string' : type;
    if (found.type !== expectedApiType) throw new Error(`Column ${tableId}.${key} exists with unexpected type; stopping without modification.`);
    if (type === 'string' && options.size && found.size < options.size) throw new Error(`Column ${tableId}.${key} is smaller than the planned capacity; stopping without modification.`);
    if (Boolean(found.required) !== required) throw new Error(`Column ${tableId}.${key} has a different required setting; stopping without modification.`);
    if (Boolean(found.array) !== Boolean(options.array)) throw new Error(`Column ${tableId}.${key} has a different array setting; stopping without modification.`);
    if (type === 'enum' && JSON.stringify(found.elements || []) !== JSON.stringify(options.elements)) throw new Error(`Column ${tableId}.${key} has different enum values; stopping without modification.`);
    return;
  }
  try {
    if (type === 'string') await db.createStringColumn(databaseId, tableId, key, options.size, required, options.default ?? null, Boolean(options.array));
    else if (type === 'boolean') await db.createBooleanColumn(databaseId, tableId, key, required, options.default ?? null);
    else if (type === 'datetime') await db.createDatetimeColumn(databaseId, tableId, key, required, options.default ?? null);
    else if (type === 'integer') await db.createIntegerColumn(databaseId, tableId, key, required, options.min ?? null, options.max ?? null, options.default ?? null, Boolean(options.array));
    else if (type === 'enum') await db.createEnumColumn(databaseId, tableId, key, options.elements, required, options.default ?? null);
    else throw new Error(`Unsupported migration column type ${type} for ${tableId}.${key}.`);
  } catch (error) {
    error.message = `Failed preparing column ${tableId}.${key}: ${error.message}`;
    throw error;
  }
}

async function listAllRows(db, databaseId, tableId, cap = 10000) {
  const rows = [];
  const pageSize = 500;
  for (let offset = 0; offset < cap; offset += pageSize) {
    const result = await db.listRows({ databaseId, tableId, queries: [sdk.Query.limit(pageSize), sdk.Query.offset(offset)] });
    rows.push(...result.rows);
    if (result.rows.length < pageSize) return rows;
  }
  const probe = await db.listRows({ databaseId, tableId, queries: [sdk.Query.limit(1), sdk.Query.offset(cap)] });
  if (probe.rows.length) throw new Error(`Unique-index preflight for ${tableId} exceeds the ${cap}-row safety cap; increase/review the migration cap before continuing.`);
  return rows;
}

function assertUnique(rows, columns, label) {
  const seen = new Set();
  for (const row of rows) {
    const values = columns.map((column) => row[column]);
    if (values.some((value) => value === undefined || value === null || value === '')) continue;
    const key = JSON.stringify(values);
    if (seen.has(key)) throw new Error(`Duplicate values block unique index ${label}; no index was created.`);
    seen.add(key);
  }
}

async function ensureIndex(db, databaseId, tableId, expected) {
  const result = await db.listIndexes({ databaseId, tableId, queries: [sdk.Query.limit(100)] });
  const current = result.indexes.find((index) => index.key === expected.key);
  if (current) {
    if (!indexDefinitionMatches(current, expected)) throw new Error(`Index ${tableId}.${expected.key} exists with a different definition; stopping.`);
    await waitForIndexReady(db, databaseId, tableId, expected.key);
    return;
  }
  if (expected.type === 'unique') {
    const rows = await listAllRows(db, databaseId, tableId);
    assertUnique(rows, expected.columns, `${tableId}.${expected.key}`);
  }
  await db.createIndex({ databaseId, tableId, key: expected.key, type: expected.type, columns: expected.columns });
  await waitForIndexReady(db, databaseId, tableId, expected.key);
}

async function waitForIndexReady(db, databaseId, tableId, indexKey, { timeoutMs = 180000, intervalMs = 2000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const result = await db.listIndexes({ databaseId, tableId, queries: [sdk.Query.limit(100)] });
    const index = result.indexes.find((candidate) => candidate.key === indexKey);
    if (!index) throw new Error(`Index ${tableId}.${indexKey} disappeared while waiting for readiness.`);
    if (index.status === 'available') return index;
    if (['failed', 'stuck', 'deleting'].includes(index.status)) throw new Error(`Index ${tableId}.${indexKey} entered ${index.status} state.`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out waiting for index ${tableId}.${indexKey} to become available.`);
}

async function runMigration(env = process.env) {
  const target = validateTargetEnvironment(env);
  const client = new sdk.Client().setEndpoint(target.endpoint).setProject(target.projectId).setKey(target.apiKey);
  const db = new sdk.TablesDB(client);
  const existingTables = await db.listTables({ databaseId: target.databaseId, queries: [sdk.Query.limit(100)] });
  const ids = new Set(existingTables.tables.map((table) => table.$id));
  const missingBase = EXISTING_TABLES_REQUIRED.filter((tableId) => !ids.has(tableId));
  if (missingBase.length) throw new Error(`Refusing migration: expected existing tables are missing (${missingBase.join(', ')}).`);

  for (const [tableId, definition] of Object.entries(STUDENT_PORTAL_TABLES)) {
    await ensureTable(db, target.databaseId, tableId);
    for (const column of definition.columns) await ensureColumn(db, target.databaseId, tableId, column);
    for (const index of definition.indexes) await ensureIndex(db, target.databaseId, tableId, index);
    console.log(`Prepared ${tableId}: ${definition.columns.length} columns and ${definition.indexes.length} indexes.`);
  }

  for (const index of EXISTING_TABLE_INDEXES) {
    const columns = await listColumns(db, target.databaseId, index.tableId);
    for (const column of index.columns) if (!columns.has(column)) throw new Error(`Expected existing column ${index.tableId}.${column} is missing.`);
    await ensureIndex(db, target.databaseId, index.tableId, index);
    console.log(`Prepared index ${index.tableId}.${index.key}.`);
  }
  console.log(`Migration 001 completed against the explicitly confirmed ${target.target} project. No records were backfilled, updated or deleted.`);
}

if (require.main === module) {
  runMigration().catch((error) => {
    const code = appwriteErrorCode(error);
    console.error(`Migration 001 stopped: ${error.message}${code ? ` (Appwrite code ${code})` : ''}`);
    process.exitCode = 1;
  });
}

module.exports = { assertUnique, ensureColumn, ensureIndex, listAllRows, runMigration, validateTargetEnvironment, waitForIndexReady, PRODUCTION_CONFIRMATION };

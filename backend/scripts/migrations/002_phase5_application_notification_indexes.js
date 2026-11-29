'use strict';

require('dotenv').config({ path: process.env.DOTENV_CONFIG_PATH || '.env.student-test' });
const sdk = require('node-appwrite');
const { PHASE_5_ADDITIVE_INDEXES } = require('../../student-portal-schema');
const { ensureIndex, validateTargetEnvironment, waitForIndexReady } = require('./001_student_portal_foundation');

async function getColumns(db, databaseId, tableId) {
  const result = await db.listColumns({ databaseId, tableId, queries: [sdk.Query.limit(100)] });
  return new Map(result.columns.map((column) => [column.key, column]));
}

async function runPhase5IndexMigration(env = process.env) {
  const target = validateTargetEnvironment(env);
  if (target.target !== 'isolated-test') throw new Error('Phase 5 index migration is allowed only against the explicitly confirmed isolated test target.');
  const client = new sdk.Client().setEndpoint(target.endpoint).setProject(target.projectId).setKey(target.apiKey);
  const db = new sdk.TablesDB(client);
  const requiredColumns = {
    applications: ['student_id', 'created_at'],
    activity_logs: ['entity_type', 'entity_id', 'occurred_at'],
    notification_reads: ['user_id', 'notification_id'],
  };

  for (const [tableId, columns] of Object.entries(requiredColumns)) {
    const table = await db.getTable({ databaseId: target.databaseId, tableId });
    const permissions = table.$permissions || table.permissions || [];
    if (table.enabled !== true || table.rowSecurity !== true || permissions.length !== 0) throw new Error(`Table ${tableId} security settings are not in the expected safe state; stopping.`);
    const currentColumns = await getColumns(db, target.databaseId, tableId);
    for (const column of columns) if (!currentColumns.has(column)) throw new Error(`Expected column ${tableId}.${column} is missing; stopping.`);
  }

  for (const index of PHASE_5_ADDITIVE_INDEXES) {
    await ensureIndex(db, target.databaseId, index.tableId, index);
    await waitForIndexReady(db, target.databaseId, index.tableId, index.key);
    console.log(`Verified available index ${index.tableId}.${index.key}.`);
  }
  console.log('Phase 5 additive index migration complete. No rows, tables, columns, permissions or Auth accounts were changed.');
}

if (require.main === module) {
  runPhase5IndexMigration().catch((error) => {
    const code = Number(error?.code) || 0;
    console.error(`Phase 5 index migration stopped: ${error.message}${code ? ` (Appwrite code ${code})` : ''}`);
    process.exitCode = 1;
  });
}

module.exports = { runPhase5IndexMigration };

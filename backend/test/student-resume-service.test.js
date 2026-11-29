'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { MAX_RESUME_BYTES, createStudentResumeService, isStructurallyPlausiblePdf } = require('../student-resume-service');

function makePdf() {
  const body = '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n';
  const xrefOffset = Buffer.byteLength(body);
  return Buffer.from(`${body}xref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer\n<< /Size 2 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
}

function setup() {
  const files = [];
  const storage = {
    listFiles: async ({ search }) => ({ files: files.filter((file) => file.name.includes(search)) }),
    createFile: async ({ file, permissions }) => {
      const created = { $id: `file-${files.length + 1}`, name: file.filename, $createdAt: '2026-11-28T00:00:00.000Z', sizeOriginal: file.size, permissions };
      files.push(created);
      return created;
    },
    getFileDownload: async ({ fileId }) => Buffer.from(`download:${fileId}`),
  };
  const sdk = { Query: { limit: (limit) => ({ limit }) }, ID: { unique: () => 'file-new' }, Permission: { read: (role) => `read(${role})` }, Role: { user: (id) => `user:${id}` } };
  return { files, service: createStudentResumeService({ storage, bucketId: 'private-resumes', sdk, quota: { consume: async () => ({ count: 1 }) } }) };
}

test('resume validator accepts a structurally plausible synthetic PDF', () => {
  assert.equal(isStructurallyPlausiblePdf(makePdf()), true);
  assert.equal(isStructurallyPlausiblePdf(Buffer.from(makePdf().toString('latin1').replace('%PDF-1.4', '%PDF-2.0'))), true);
});

test('resume upload rejects empty, renamed non-PDF, header-only and truncated files before Storage write', async () => {
  const { files, service } = setup();
  const invalid = [Buffer.alloc(0), Buffer.from('<html>resume</html>'), Buffer.from('%PDF-1.4\nnot really a PDF'), Buffer.from('%PDF-1.4\n%%EOF\n')];
  for (const content of invalid) {
    await assert.rejects(service.upload({ $id: 'student-a' }, { $id: 'user-a' }, content), { code: 'RESUME_FILE_INVALID', status: 400 });
  }
  assert.equal(files.length, 0);
});

test('resume upload rejects oversized data and stores valid PDF under server-generated owner-scoped name', async () => {
  const { files, service } = setup();
  await assert.rejects(service.upload({ $id: 'student-a' }, { $id: 'user-a' }, Buffer.alloc(MAX_RESUME_BYTES + 1)), { code: 'RESUME_FILE_INVALID', status: 400 });
  const saved = await service.upload({ $id: 'student-a' }, { $id: 'user-a' }, makePdf());
  assert.equal(files.length, 1);
  assert.match(saved.name, /^\d+\.pdf$/);
  assert.match(files[0].name, /^student-resume-student-a-/);
  assert.deepEqual(files[0].permissions, ['read(user:user-a)']);
});

test('resume upload fails closed when the shared quota provider is not configured', async () => {
  let storageWrites = 0;
  const noQuotaService = createStudentResumeService({ storage: { createFile: async () => { storageWrites += 1; } }, bucketId: 'private-resumes', sdk: {} });
  await assert.rejects(noQuotaService.upload({ $id: 'student-a' }, { $id: 'user-a' }, makePdf()), { code: 'RESUME_UPLOAD_QUOTA_UNAVAILABLE', status: 503 });
  assert.equal(storageWrites, 0);
});

test('resume list and download are scoped to the mapped student and reject another student file ID', async () => {
  const { service } = setup();
  const studentA = { $id: 'student-a' };
  const studentB = { $id: 'student-b' };
  const saved = await service.upload(studentA, { $id: 'user-a' }, makePdf());
  assert.equal((await service.list(studentB)).length, 0);
  await assert.rejects(service.download(studentB, saved.fileId), { code: 'RESUME_NOT_FOUND', status: 404 });
  assert.deepEqual(await service.download(studentA, saved.fileId), { name: saved.name, content: Buffer.from(`download:${saved.fileId}`) });
});

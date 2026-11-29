'use strict';

const MAX_RESUME_BYTES = 10 * 1024 * 1024;
const { InputFile } = require('node-appwrite/file');

function isStructurallyPlausiblePdf(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 32) return false;
  if (!/^%PDF-(?:1\.[0-7]|2\.0)(?:\r?\n)/.test(buffer.subarray(0, 16).toString('ascii'))) return false;

  // Require a real cross-reference location and terminal marker. This rejects
  // renamed text/HTML, truncated PDFs, and files with only a forged PDF header.
  // It is deliberately not described as malware scanning or full PDF parsing.
  const tail = buffer.subarray(Math.max(0, buffer.length - 2048)).toString('latin1');
  const eof = tail.lastIndexOf('%%EOF');
  if (eof < 0 || tail.slice(eof + 5).trim().length > 0) return false;
  const beforeEof = tail.slice(0, eof);
  const xrefMatch = /startxref\s+(\d+)\s*$/.exec(beforeEof);
  if (!xrefMatch) return false;
  const xrefOffset = Number(xrefMatch[1]);
  if (!Number.isSafeInteger(xrefOffset) || xrefOffset < 0 || xrefOffset >= buffer.length) return false;
  const xrefTarget = buffer.subarray(xrefOffset, Math.min(buffer.length, xrefOffset + 256)).toString('latin1');
  return /^xref(?:\s|$)/.test(xrefTarget) || /^\d+\s+\d+\s+obj\b[\s\S]*?\/Type\s*\/XRef\b/.test(xrefTarget);
}

function createStudentResumeService({ storage, bucketId, sdk, quota = null }) {
  if (!bucketId || !sdk) throw new TypeError('Student resume storage dependencies are required.');
  const marker = (studentId) => `student-resume-${studentId}-`;
  const listOwned = async (student) => {
    if (!storage) throw new Error('Private resume storage is not configured.');
    const result = await storage.listFiles({ bucketId, search: marker(student.$id), queries: [sdk.Query.limit(100)] });
    return result.files.filter((file) => file.name.startsWith(marker(student.$id))).sort((a, b) => String(b.$createdAt).localeCompare(String(a.$createdAt)));
  };
  return {
    list: async (student) => (await listOwned(student)).map((file) => ({ fileId: file.$id, name: file.name.replace(marker(student.$id), ''), createdAt: file.$createdAt, size: file.sizeOriginal })),
    upload: async (student, user, buffer) => {
      if (!Buffer.isBuffer(buffer) || buffer.length > MAX_RESUME_BYTES) {
        const error = new Error('Choose a PDF resume smaller than 10 MB.'); error.status = 400; error.code = 'RESUME_FILE_INVALID'; throw error;
      }
      if (!isStructurallyPlausiblePdf(buffer)) {
        const error = new Error('Only valid PDF resumes are supported.'); error.status = 400; error.code = 'RESUME_FILE_INVALID'; throw error;
      }
      if (!quota || typeof quota.consume !== 'function') {
        const error = new Error('Resume uploads are temporarily unavailable. Please retry later.'); error.status = 503; error.code = 'RESUME_UPLOAD_QUOTA_UNAVAILABLE'; throw error;
      }
      await quota.consume(student.$id);
      const filename = `${marker(student.$id)}${Date.now()}.pdf`;
      const file = await storage.createFile({
        bucketId,
        fileId: sdk.ID.unique(),
        file: InputFile.fromBuffer(buffer, filename),
        permissions: [sdk.Permission.read(sdk.Role.user(user.$id))],
      });
      return { fileId: file.$id, name: filename.replace(marker(student.$id), ''), createdAt: file.$createdAt, size: file.sizeOriginal };
    },
    download: async (student, fileId) => {
      const file = (await listOwned(student)).find((candidate) => candidate.$id === fileId);
      if (!file) { const error = new Error('Resume file not found.'); error.status = 404; error.code = 'RESUME_NOT_FOUND'; throw error; }
      return { name: file.name.replace(marker(student.$id), ''), content: await storage.getFileDownload({ bucketId, fileId }) };
    },
  };
}

module.exports = { MAX_RESUME_BYTES, createStudentResumeService, isStructurallyPlausiblePdf };

'use strict';

const ELIGIBILITY_ARRAY_FIELDS = Object.freeze({
  college_names: 'college_name',
  campus_types: 'campus_type',
  branches: 'branch',
  programs: 'program',
  graduation_batches: 'graduation_batch',
});

function normalize(value) { return String(value ?? '').trim().toLocaleLowerCase(); }
function numeric(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const match = String(value ?? '').replaceAll(',', '').match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
}

function validateEligibilityCriteria(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Object.assign(new Error('Eligibility criteria must be an object.'), { status: 400, code: 'VALIDATION_ERROR' });
  const allowed = [...Object.keys(ELIGIBILITY_ARRAY_FIELDS), 'minimum_academic_score', 'minimum_score_type', 'maximum_backlogs'];
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length) throw Object.assign(new Error(`Unsupported eligibility criteria: ${unknown.join(', ')}.`), { status: 400, code: 'VALIDATION_ERROR' });
  const criteria = {};
  for (const key of Object.keys(ELIGIBILITY_ARRAY_FIELDS)) {
    const items = value[key] ?? [];
    if (!Array.isArray(items) || items.length > 100 || items.some((item) => typeof item !== 'string' || item.trim().length > 150)) {
      throw Object.assign(new Error(`${key} must be a list of up to 100 values, each 150 characters or fewer.`), { status: 400, code: 'VALIDATION_ERROR' });
    }
    criteria[key] = [...new Set(items.map((item) => item.trim()).filter(Boolean))];
  }
  if (value.minimum_academic_score !== undefined && value.minimum_academic_score !== null && value.minimum_academic_score !== '') {
    const score = Number(value.minimum_academic_score);
    if (!Number.isFinite(score) || score < 0 || score > 100) throw Object.assign(new Error('minimum_academic_score must be between 0 and 100.'), { status: 400, code: 'VALIDATION_ERROR' });
    const type = value.minimum_score_type;
    if (!['CGPA', 'PERCENTAGE'].includes(type)) throw Object.assign(new Error('Choose whether the minimum academic score is CGPA or percentage.'), { status: 400, code: 'VALIDATION_ERROR' });
    if (type === 'CGPA' && score > 10) throw Object.assign(new Error('CGPA must be 10 or less.'), { status: 400, code: 'VALIDATION_ERROR' });
    criteria.minimum_academic_score = score;
    criteria.minimum_score_type = type;
  } else if (value.minimum_score_type !== undefined && value.minimum_score_type !== '') {
    throw Object.assign(new Error('A minimum score is required when choosing a score type.'), { status: 400, code: 'VALIDATION_ERROR' });
  }
  if (value.maximum_backlogs !== undefined && value.maximum_backlogs !== null && value.maximum_backlogs !== '') {
    const count = Number(value.maximum_backlogs);
    if (!Number.isInteger(count) || count < 0 || count > 100) throw Object.assign(new Error('maximum_backlogs must be a whole number from 0 to 100.'), { status: 400, code: 'VALIDATION_ERROR' });
    criteria.maximum_backlogs = count;
  }
  return criteria;
}

function checkStudentEligibility(student, criteria) {
  const reasons = [];
  for (const [criteriaKey, studentField] of Object.entries(ELIGIBILITY_ARRAY_FIELDS)) {
    const allowed = criteria[criteriaKey] || [];
    if (allowed.length && !allowed.some((item) => normalize(item) === normalize(student[studentField]))) {
      const labels = { college_names: 'college', campus_types: 'campus', branches: 'branch', programs: 'program', graduation_batches: 'graduation batch' };
      reasons.push(`Your ${labels[criteriaKey]} is not included in this opportunity's eligibility criteria.`);
    }
  }
  if (criteria.minimum_academic_score !== undefined) {
    const score = numeric(student.cgpa_or_percentage);
    if (score === null) reasons.push('Your academic score is not available in your student record.');
    else if (score < criteria.minimum_academic_score) reasons.push(`The minimum ${criteria.minimum_score_type.toLowerCase()} is ${criteria.minimum_academic_score}; your recorded score does not meet it.`);
  }
  if (criteria.maximum_backlogs !== undefined) {
    const backlogs = numeric(student.backlog_count);
    if (backlogs === null) reasons.push('Your backlog count is not available in your student record.');
    else if (backlogs > criteria.maximum_backlogs) reasons.push(`This opportunity allows at most ${criteria.maximum_backlogs} backlog(s).`);
  }
  return { eligible: reasons.length === 0, reasons };
}

module.exports = { ELIGIBILITY_ARRAY_FIELDS, checkStudentEligibility, numeric, validateEligibilityCriteria };

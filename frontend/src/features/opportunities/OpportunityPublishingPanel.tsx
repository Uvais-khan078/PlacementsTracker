import { useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';
import './opportunity-publishing.css';

type OpportunityRef = { id: string; company_name: string; title: string; role_title: string; opportunity_type: string; job_description_text: string; location: string; work_mode: string; openings_count: number | null; stipend_amount: number | null; salary_min: number | null; salary_max: number | null; currency: string; compensation_notes: string; application_deadline: string; opportunity_status: string };
type PublicationRow = { opportunity: OpportunityRef; publication_status: string; published_at: string | null };
type Recipient = { student_id: string; full_name: string; university_roll_number: string; university_email: string };
type Eligibility = { college_names: string[]; campus_types: string[]; branches: string[]; programs: string[]; graduation_batches: string[]; minimum_academic_score?: number; minimum_score_type?: 'CGPA' | 'PERCENTAGE'; maximum_backlogs?: number };
type PublicationDetail = { opportunity: OpportunityRef; publication: { publication_status: string; published_at: string | null; visibility_starts_at: string | null; visibility_ends_at: string | null; eligibility: Eligibility } | null; eligible_count: number; recipients: Recipient[] };
type StudentFacet = Pick<Eligibility, 'college_names' | 'campus_types' | 'branches' | 'programs' | 'graduation_batches'>;
type StudentFacetRow = { college_name?: string; campus_type?: string; branch?: string; program?: string; graduation_batch?: string };
const emptyEligibility: Eligibility = { college_names: [], campus_types: [], branches: [], programs: [], graduation_batches: [] };
const currency = (value: number | null, code: string) => value === null ? '' : `${code || 'INR'} ${value.toLocaleString()}`;

export default function OpportunityPublishingPanel() {
  const [rows, setRows] = useState<PublicationRow[]>([]);
  const [facets, setFacets] = useState<StudentFacet>({ college_names: [], campus_types: [], branches: [], programs: [], graduation_batches: [] });
  const [emailReadiness, setEmailReadiness] = useState('CHECKING');
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<PublicationDetail | null>(null);
  const [criteria, setCriteria] = useState<Eligibility>(emptyEligibility);
  const [preview, setPreview] = useState<Recipient[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const loadList = async () => {
    setLoading(true); setError('');
    try {
      const result = await apiRequest<PublicationRow[]>('/opportunity-publications/opportunities');
      setRows(result);
      if (!selectedId && result[0]) setSelectedId(result[0].opportunity.id);
    } catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'Could not load opportunities for publishing.'); }
    finally { setLoading(false); }
  };
  const loadDetail = async (id: string) => {
    if (!id) { setDetail(null); return; }
    setError(''); setMessage(''); setPreview(null); setConfirmed(false);
    try {
      const result = await apiRequest<PublicationDetail>(`/opportunity-publications/${encodeURIComponent(id)}`);
      setDetail(result); setCriteria(result.publication?.eligibility || emptyEligibility);
    } catch (loadError) { setDetail(null); setError(loadError instanceof Error ? loadError.message : 'Could not load publication details.'); }
  };
  useEffect(() => { void loadList(); void apiRequest<StudentFacetRow[]>('/students?scope=all').then((students) => { const values = (key: keyof StudentFacetRow) => [...new Set(students.map((student) => String(student[key] || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)); setFacets({ college_names: values('college_name'), campus_types: values('campus_type'), branches: values('branch'), programs: values('program'), graduation_batches: values('graduation_batch') }); }).catch(() => undefined); void apiRequest<{ status: string }>('/opportunity-publications/email-readiness').then((result) => setEmailReadiness(result.status)).catch(() => setEmailReadiness('UNAVAILABLE')); }, []);
  useEffect(() => { if (selectedId) void loadDetail(selectedId); }, [selectedId]);

  const updateCriteria = (next: Eligibility) => { setCriteria(next); setPreview(null); setConfirmed(false); };
  const saveDraft = async () => {
    if (!selectedId) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const saved = await apiRequest<{ publication_status: string; eligibility: Eligibility; visibility_starts_at: string; visibility_ends_at: string }>(`/opportunity-publications/${encodeURIComponent(selectedId)}/draft`, { method: 'PUT', body: JSON.stringify({ eligibility: criteria }) });
      setDetail((current) => current ? { ...current, publication: { publication_status: saved.publication_status, published_at: current.publication?.published_at || null, visibility_starts_at: saved.visibility_starts_at, visibility_ends_at: saved.visibility_ends_at, eligibility: saved.eligibility } } : current);
      setMessage('Publication draft saved. No students have been notified.');
      await loadList();
    } catch (saveError) { setError(saveError instanceof Error ? saveError.message : 'Could not save publication draft.'); }
    finally { setBusy(false); }
  };
  const runPreview = async () => {
    if (!selectedId) return;
    setBusy(true); setError(''); setMessage(''); setPreview(null); setConfirmed(false);
    try {
      const result = await apiRequest<{ eligible_count: number; recipients: Recipient[] }>(`/opportunity-publications/${encodeURIComponent(selectedId)}/preview`, { method: 'POST', body: JSON.stringify({ eligibility: criteria }) });
      setPreview(result.recipients); setMessage(`Eligibility preview completed: ${result.eligible_count} active, verified students match.`);
    } catch (previewError) { setError(previewError instanceof Error ? previewError.message : 'Could not preview eligible students.'); }
    finally { setBusy(false); }
  };
  const publish = async () => {
    if (!selectedId || !confirmed || !preview?.length || !detail) return;
    setBusy(true); setError(''); setMessage('');
    try {
      if (detail.publication?.publication_status !== 'DRAFT') {
        const saved = await apiRequest<{ publication_status: string; eligibility: Eligibility; visibility_starts_at: string; visibility_ends_at: string }>(`/opportunity-publications/${encodeURIComponent(selectedId)}/draft`, { method: 'PUT', body: JSON.stringify({ eligibility: criteria }) });
        setDetail((current) => current ? { ...current, publication: { publication_status: saved.publication_status, published_at: null, visibility_starts_at: saved.visibility_starts_at, visibility_ends_at: saved.visibility_ends_at, eligibility: saved.eligibility } } : current);
      }
      const result = await apiRequest<{ eligible_count: number; notification_delivery: string; email_queued_count?: number; in_app_notification_status?: 'QUEUED' | 'QUEUE_FAILED' }>(`/opportunity-publications/${encodeURIComponent(selectedId)}/publish`, { method: 'POST', body: JSON.stringify({ confirm: true }) });
      const emailMessage = result.notification_delivery === 'QUEUED' ? `Appwrite queued email notifications for ${result.email_queued_count || 0} students; provider delivery is pending.` : result.notification_delivery === 'SENT' ? 'Appwrite reports the email notification message as sent.' : result.notification_delivery === 'CONFIGURATION_REQUIRED' ? 'Email was not queued because the enabled provider is missing a valid Sender email. Configure it under Appwrite Messaging → Providers.' : result.notification_delivery === 'NOT_CONFIGURED' ? 'Email was not sent because the Appwrite Email provider is not configured/enabled.' : 'Email notification delivery failed; check Appwrite Messaging logs.';
      setMessage(`Opportunity published for ${result.eligible_count} eligible students. ${result.in_app_notification_status === 'QUEUE_FAILED' ? 'In-app notices could not be queued. ' : 'In-app notices were queued. '}${emailMessage} WhatsApp is not configured.`);
      setPreview(null); setConfirmed(false);
      await Promise.all([loadList(), loadDetail(selectedId)]);
    } catch (publishError) { setError(publishError instanceof Error ? publishError.message : 'Could not publish opportunity.'); }
    finally { setBusy(false); }
  };
  const closePublication = async () => {
    if (!selectedId || !window.confirm('Close this student publication? Students will no longer be able to access it.')) return;
    setBusy(true); setError('');
    try { await apiRequest(`/opportunity-publications/${encodeURIComponent(selectedId)}/close`, { method: 'POST' }); setMessage('Student publication closed.'); await Promise.all([loadList(), loadDetail(selectedId)]); }
    catch (closeError) { setError(closeError instanceof Error ? closeError.message : 'Could not close the publication.'); }
    finally { setBusy(false); }
  };

  const opportunity = detail?.opportunity;
  const isDraft = detail?.publication?.publication_status === 'DRAFT' || detail?.publication === null;
  const missingPublishFields = !opportunity ? [] : [
    !opportunity.title && 'opportunity title', !opportunity.role_title && 'role title', !String(opportunity.job_description_text || '').trim() && 'job description',
    !String(opportunity.location || '').trim() && 'work location', !opportunity.work_mode || opportunity.work_mode === 'NOT_SPECIFIED' ? 'work mode' : '',
    !Number.isInteger(Number(opportunity.openings_count)) || Number(opportunity.openings_count) < 1 ? 'at least one opening' : '',
    !opportunity.application_deadline || new Date(opportunity.application_deadline).getTime() <= Date.now() ? 'a future application deadline' : '',
    opportunity.stipend_amount === null && opportunity.salary_min === null && opportunity.salary_max === null && !String(opportunity.compensation_notes || '').trim() ? 'compensation details' : '',
  ].filter(Boolean) as string[];
  const field = (label: string, value: string, onChange: (value: string) => void, type = 'text') => <label>{label}<input type={type} value={value} onChange={(event) => onChange(event.target.value)} /></label>;
  const facetField = (label: string, key: keyof StudentFacet) => <label>{label}<select value="" onChange={(event) => { const value = event.target.value; if (value && !criteria[key].includes(value)) updateCriteria({ ...criteria, [key]: [...criteria[key], value] }); }}><option value="">{criteria[key].length ? 'Add another…' : 'Any value'}</option>{facets[key].filter((value) => !criteria[key].includes(value)).map((value) => <option key={value} value={value}>{value}</option>)}</select>{criteria[key].length > 0 && <span className="publication-selected-values">{criteria[key].map((value) => <button key={value} type="button" onClick={() => updateCriteria({ ...criteria, [key]: criteria[key].filter((item) => item !== value) })}>{value} ×</button>)}</span>}</label>;

  return <section className="publication-workspace content-panel">
    <div className="panel-heading"><div><p className="eyebrow">Student opportunity publishing</p><h3>Prepare a student-facing opportunity</h3></div><button type="button" className="text-button" onClick={() => void loadList()} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button></div>
    <p className="muted">Select an existing opportunity. Update its job details through the Opportunities page, then preview the exact eligible student recipients here.</p>
    {error && <div className="inline-error" role="alert">{error}</div>}{message && <div className="inline-success" role="status">{message}</div>}
    <div className="publication-selector"><label>Existing opportunity<select value={selectedId} onChange={(event) => setSelectedId(event.target.value)} disabled={loading || rows.length === 0}><option value="">Select an opportunity</option>{rows.map(({ opportunity: item, publication_status }) => <option key={item.id} value={item.id}>{item.title || item.role_title || item.id} · {item.company_name} · {publication_status}</option>)}</select></label><span className={`publication-status-chip status-${(detail?.publication?.publication_status || 'NOT_PUBLISHED').toLowerCase()}`}>{detail?.publication?.publication_status || 'NOT PUBLISHED'}</span></div>
    {!loading && rows.length === 0 && <div className="empty-state"><strong>No opportunities to publish</strong><p>Create an organization and opportunity using the existing staff pages first.</p></div>}
    {opportunity && <>
      <div className="publication-opportunity-summary"><div><span className="eyebrow">{opportunity.company_name}</span><h4>{opportunity.title}</h4><p>{opportunity.role_title} · {opportunity.location || 'Location not set'} · {opportunity.work_mode || 'Work mode not set'}</p></div><div><strong>{currency(opportunity.stipend_amount, opportunity.currency) || [currency(opportunity.salary_min, opportunity.currency), currency(opportunity.salary_max, opportunity.currency)].filter(Boolean).join(' – ') || opportunity.compensation_notes || 'Compensation not set'}</strong><small>{opportunity.openings_count ?? '—'} opening(s) · Deadline {opportunity.application_deadline ? new Date(opportunity.application_deadline).toLocaleString() : 'not set'}</small></div></div>
      <div className="publication-job-description"><strong>Job description preview</strong><p>{opportunity.job_description_text || 'No job description is recorded. Add it in the opportunity details before publishing.'}</p></div>
      {isDraft ? <>
        <div className="publication-section-heading"><div><p className="eyebrow">Eligibility criteria</p><h4>Choose who can see this opportunity</h4></div><span className="muted">Blank criteria mean any value</span></div>
        <div className="publication-criteria-grid">
          {facetField('College name', 'college_names')}
          {facetField('Campus type', 'campus_types')}
          {facetField('Branch', 'branches')}
          {facetField('Program', 'programs')}
          {facetField('Graduation batch', 'graduation_batches')}
          {field(`Minimum ${criteria.minimum_score_type || 'academic'} score`, criteria.minimum_academic_score === undefined ? '' : String(criteria.minimum_academic_score), (value) => updateCriteria({ ...criteria, minimum_academic_score: value === '' ? undefined : Number(value), minimum_score_type: value === '' ? undefined : criteria.minimum_score_type }), 'number')}
          <label>Score type<select value={criteria.minimum_score_type || ''} onChange={(event) => updateCriteria({ ...criteria, minimum_score_type: event.target.value as Eligibility['minimum_score_type'] })}><option value="">Not set</option><option value="CGPA">CGPA</option><option value="PERCENTAGE">Percentage</option></select></label>
          {field('Maximum backlog count', criteria.maximum_backlogs === undefined ? '' : String(criteria.maximum_backlogs), (value) => updateCriteria({ ...criteria, maximum_backlogs: value === '' ? undefined : Number(value) }), 'number')}
        </div>
        <div className="publication-actions"><button type="button" className="secondary-button compact" onClick={() => void runPreview()} disabled={busy}>{busy ? 'Working…' : 'Preview eligible students'}</button><button type="button" className="secondary-button compact" onClick={() => void saveDraft()} disabled={busy}>{busy ? 'Saving…' : 'Save draft'}</button></div>
        {preview && <div className="publication-recipient-preview"><div className="panel-heading"><div><p className="eyebrow">Recipient preview</p><h4>{preview.length} eligible active students</h4></div><button type="button" className="text-button" onClick={() => setPreview(null)}>Clear</button></div>{preview.length ? <div className="publication-recipient-list">{preview.map((recipient) => <div key={recipient.student_id}><strong>{recipient.full_name || 'Student'}</strong><span>{recipient.university_roll_number || 'No roll number'} · {recipient.university_email}</span></div>)}</div> : <p className="muted">No active verified student accounts match these criteria. Publishing is blocked until there are eligible recipients.</p>}
          <div className="publication-notification-note"><strong>In-app notices are queued after publishing.</strong><span>{emailReadiness === 'PROVIDER_ENABLED' ? 'Appwrite Email provider is enabled. Its sender domain must also be verified; a queued message is not proof of delivery, so check Appwrite Messaging logs.' : emailReadiness === 'SENDER_NOT_CONFIGURED' ? 'The enabled Email provider has no valid Sender email. Set Sender email under Appwrite Console → Messaging → Providers before publishing.' : emailReadiness === 'PROVIDER_MISSING' ? 'Email is not set up in this Appwrite project. Add and enable an Email provider in Appwrite Console → Messaging → Providers. WhatsApp is not enabled.' : emailReadiness === 'FEATURE_DISABLED' ? 'Email notifications are disabled in backend configuration. WhatsApp is not enabled.' : emailReadiness === 'UNAVAILABLE' ? 'Email provider status could not be checked. Verify the backend API key has messages.read access. WhatsApp is not enabled.' : 'Checking this Appwrite project’s email setup…'}</span></div>
          <label className="publication-final-confirm"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} disabled={!preview.length} />I reviewed the opportunity, eligibility criteria, deadline and recipient list.</label>
          {missingPublishFields.length > 0 && <p className="inline-warning">Complete the opportunity details before publishing: {missingPublishFields.join(', ')}. Edit them on the Opportunities page, then refresh this panel and preview recipients again.</p>}
          <button type="button" className="primary-button compact" onClick={() => void publish()} disabled={busy || !confirmed || !preview.length || missingPublishFields.length > 0}>{busy ? 'Publishing…' : detail.publication?.publication_status === 'DRAFT' ? 'Publish & Notify Students' : 'Save & Publish for Students'}</button>
        </div>}
      </> : <div className="publication-published-state"><p>This opportunity is {detail.publication?.publication_status?.toLowerCase()}. Editing its eligibility is locked while published; close the student publication before making a new draft.</p>{detail.publication?.publication_status === 'PUBLISHED' && <button type="button" className="danger-button" onClick={() => void closePublication()} disabled={busy}>{busy ? 'Closing…' : 'Close student publication'}</button>}</div>}
    </>}
    <p className="publication-phase-note">Publishing updates the student publication and queues in-app notices. Email announcements are sent only when Appwrite Messaging email is enabled; WhatsApp is currently unavailable. Publishing does not create an application or change the opportunity pipeline status.</p>
  </section>;
}

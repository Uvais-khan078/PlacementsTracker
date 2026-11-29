import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import { apiRequest } from '../../lib/api';
import { createSessionJwt, getCurrentUser, signIn, signOut, verifyAccountEmail } from '../../lib/appwrite/auth';
import PasswordRecovery from '../auth/PasswordRecovery';
import StudentFirstLoginPasswordReset from './StudentFirstLoginPasswordReset';
import './student-portal.css';

const STUDENT_FIRST_LOGIN_LABEL = 'STUDENTFIRSTLOGIN';

type StudentProfile = {
  id: string;
  full_name: string | null;
  university_roll_number: string | null;
  university_email: string | null;
  personal_email: string | null;
  phone: string | null;
  college_name: string | null;
  campus_type: string | null;
  branch: string | null;
  program: string | null;
  semester: number | string | null;
  graduation_batch: string | null;
  cgpa_or_percentage: string | number | null;
  backlog_count: number | string | null;
};

type ResumeFile = { fileId: string; name: string; createdAt: string; size: number };
type Screen = 'dashboard' | 'opportunities' | 'responses' | 'applications' | 'notifications' | 'profile';
type StudentOpportunity = { id: string; company_name: string; title: string; role_title: string; opportunity_type: string; job_description_text: string; location: string; work_mode: string; openings_count: number | null; stipend_amount: number | null; salary_min: number | null; salary_max: number | null; currency: string; compensation_notes: string; duration: string; start_date: string; application_deadline: string; qualification: string; required_skills: string[]; selection_process: string; response_status: 'INTERESTED' | 'NOT_INTERESTED' | null };
type StudentResponse = { opportunity: StudentOpportunity; response_status: 'INTERESTED' | 'NOT_INTERESTED'; responded_at: string };
type StudentApplication = { id: string; application_status: string; applied_at: string; created_at: string; updated_at: string; can_withdraw: boolean; notification_status?: 'QUEUED' | 'QUEUE_FAILED'; opportunity: { id: string; title: string; role_title: string; company_name: string; location: string; application_deadline: string }; status_history: { status: string; occurred_at: string }[] };
type StudentNotification = { id: string; notification_type: string; related_entity_type: string; related_entity_id: string; title: string; message: string; created_at: string; is_read: boolean; details: Record<string, unknown> };
const screens: { id: Screen; label: string; icon: string }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
  { id: 'opportunities', label: 'Opportunities', icon: 'business_center' },
  { id: 'responses', label: 'My Responses', icon: 'rate_review' },
  { id: 'applications', label: 'My Applications', icon: 'assignment_turned_in' },
  { id: 'notifications', label: 'Notifications', icon: 'notifications' },
  { id: 'profile', label: 'My Profile', icon: 'person' },
];
const paths: Record<Screen, string> = { dashboard: '/student/dashboard', opportunities: '/student/opportunities', responses: '/student/responses', applications: '/student/applications', notifications: '/student/notifications', profile: '/student/profile' };

function routeFromPath(path: string): Screen {
  if (path.startsWith('/student/opportunities/')) return 'opportunities';
  const screen = Object.entries(paths).find(([, value]) => value === path)?.[0] as Screen | undefined;
  return screen || 'dashboard';
}
function navigate(path: string, replace = false) {
  window.history[replace ? 'replaceState' : 'pushState']({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}
function display(value: unknown, fallback = 'Not provided') { return value === null || value === undefined || value === '' ? fallback : String(value); }
function opportunityType(value: string) { return value.replaceAll('_', ' ').toLowerCase().replace(/\b\w/g, (character) => character.toUpperCase()); }
function compensation(opportunity: StudentOpportunity) {
  if (opportunity.stipend_amount !== null) return `${opportunity.currency || 'INR'} ${opportunity.stipend_amount.toLocaleString()} stipend`;
  if (opportunity.salary_min !== null || opportunity.salary_max !== null) return `${opportunity.currency || 'INR'} ${opportunity.salary_min?.toLocaleString() || '—'} – ${opportunity.salary_max?.toLocaleString() || '—'}`;
  return opportunity.compensation_notes || 'Compensation not specified';
}

export default function StudentPortal() {
  const [path, setPath] = useState(window.location.pathname);
  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loginEmail, setLoginEmail] = useState('');
  const [password, setPassword] = useState('');
  const [recovering, setRecovering] = useState(() => new URLSearchParams(window.location.search).get('password_recovery') === '1');
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [emailVerificationNotice, setEmailVerificationNotice] = useState('');
  const [editingProfile, setEditingProfile] = useState(false);
  const [personalEmail, setPersonalEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [savedMessage, setSavedMessage] = useState('');
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState('All opportunities');
  const [opportunities, setOpportunities] = useState<StudentOpportunity[]>([]);
  const [opportunityDetail, setOpportunityDetail] = useState<StudentOpportunity | null>(null);
  const [responses, setResponses] = useState<StudentResponse[]>([]);
  const [applications, setApplications] = useState<StudentApplication[]>([]);
  const [notifications, setNotifications] = useState<StudentNotification[]>([]);
  const [resumeFiles, setResumeFiles] = useState<ResumeFile[]>([]);
  const [placementLoading, setPlacementLoading] = useState(false);
  const [placementError, setPlacementError] = useState('');
  const [helpOpen, setHelpOpen] = useState(false);
  const [signedOut, setSignedOut] = useState(false);

  const screen = routeFromPath(path);
  const opportunityId = path.match(/^\/student\/opportunities\/([^/]+)/)?.[1];
  const currentOpportunity = opportunityDetail?.id === opportunityId ? opportunityDetail : opportunities.find((item) => item.id === opportunityId);
  const filteredOpportunities = useMemo(() => opportunities.filter((item) => {
    const matchesQuery = `${item.company_name} ${item.title} ${item.role_title} ${item.opportunity_type} ${item.location}`.toLowerCase().includes(query.toLowerCase());
    return matchesQuery && (kindFilter === 'All opportunities' || opportunityType(item.opportunity_type) === kindFilter);
  }), [opportunities, query, kindFilter]);

  const loadStudentProfile = async () => {
    const result = await apiRequest<StudentProfile>('/student/profile');
    setProfile(result);
    setPersonalEmail(result.personal_email || '');
    setPhone(result.phone || '');
    return result;
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('password_changed') === '1') {
      setEmailVerificationNotice('Password changed. Sign in with your new password to continue.');
      params.delete('password_changed');
      const query = params.toString(); window.history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
    }
    const userId = params.get('userId'); const secret = params.get('secret');
    if (params.get('email_verification') !== '1' || !userId || !secret) return;
    verifyAccountEmail(userId, secret).then(() => setEmailVerificationNotice('University email verified. Ask the TPO to refresh your account status and activate access.')).catch(() => setError('Email verification link is invalid or expired. Ask the TPO to resend the setup email.')).finally(() => {
      params.delete('userId'); params.delete('secret'); params.delete('email_verification');
      const query = params.toString(); window.history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
    });
  }, []);

  useEffect(() => {
    const syncPath = () => setPath(window.location.pathname);
    window.addEventListener('popstate', syncPath);
    let active = true;
    const initialize = async () => {
      if (!window.location.pathname.startsWith('/student')) { navigate('/student/login', true); }
      const onLogin = window.location.pathname === '/student/login';
      try {
        const user = await getCurrentUser();
        if (user) {
          if (user.labels?.includes(STUDENT_FIRST_LOGIN_LABEL)) { setMustChangePassword(true); return; }
          await loadStudentProfile();
          if (active) {
            setError(''); setSignedOut(false);
            if (onLogin) navigate('/student/dashboard', true);
          }
        } else if (!onLogin) {
          navigate('/student/login', true);
        }
      } catch (loadError) {
        if (active) {
          const message = loadError instanceof Error ? loadError.message : 'Student access could not be verified.';
          setError(message);
          if (!onLogin) navigate('/student/login', true);
        }
      } finally { if (active) setLoading(false); }
    };
    void initialize();
    return () => { active = false; window.removeEventListener('popstate', syncPath); };
  }, []);

  useEffect(() => {
    if (!profile) return;
    if (!['dashboard', 'opportunities', 'responses', 'applications', 'notifications'].includes(screen)) return;
    let active = true;
    const loadPlacementData = async () => {
      setPlacementLoading(true); setPlacementError('');
      try {
        const tasks: Promise<unknown>[] = [];
        if (screen === 'dashboard' || screen === 'opportunities') tasks.push(apiRequest<StudentOpportunity[]>('/student/opportunities').then((data) => { if (active) setOpportunities(data); }));
        if (screen === 'dashboard' || screen === 'responses') tasks.push(apiRequest<StudentResponse[]>('/student/responses').then((data) => { if (active) setResponses(data); }));
        if (screen === 'dashboard' || screen === 'applications' || (screen === 'opportunities' && Boolean(opportunityId))) tasks.push(apiRequest<StudentApplication[]>('/student/applications').then((data) => { if (active) setApplications(data); }));
        if (screen === 'dashboard' || screen === 'notifications') tasks.push(apiRequest<StudentNotification[]>('/student/notifications').then((data) => { if (active) setNotifications(data); }));
        if (screen === 'opportunities' && opportunityId) tasks.push(apiRequest<StudentOpportunity>(`/student/opportunities/${encodeURIComponent(opportunityId)}`).then((data) => { if (active) setOpportunityDetail(data); }));
        await Promise.all(tasks);
      } catch (loadError) { if (active) setPlacementError(loadError instanceof Error ? loadError.message : 'Placement data could not be loaded.'); }
      finally { if (active) setPlacementLoading(false); }
    };
    void loadPlacementData();
    return () => { active = false; };
  }, [profile, screen, opportunityId]);

  const handleLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setError('');
    let appwriteSignInSucceeded = false;
    try {
      const signedInUser = await signIn(loginEmail.trim().toLowerCase(), password);
      appwriteSignInSucceeded = true;
      if (signedInUser.labels?.includes(STUDENT_FIRST_LOGIN_LABEL)) { setMustChangePassword(true); setPassword(''); return; }
      await loadStudentProfile();
      setPassword(''); setSignedOut(false); navigate('/student/dashboard', true);
    } catch (loginError) {
      if (appwriteSignInSucceeded) await signOut().catch(() => undefined);
      setProfile(null);
      setError(loginError instanceof Error ? loginError.message : 'Student sign-in could not be completed.');
    } finally { setBusy(false); }
  };

  const handleLogout = async () => {
    setBusy(true);
    try { await signOut(); } catch { /* Local navigation still clears this portal view. */ }
    setProfile(null); setSignedOut(true); setLoginEmail(''); setPassword(''); setError(''); setBusy(false);
    navigate('/student/login');
  };

  useEffect(() => { if (profile && screen === 'profile') void apiRequest<ResumeFile[]>('/student/resume').then(setResumeFiles).catch((resumeError) => setError(resumeError instanceof Error ? resumeError.message : 'Resume list could not be loaded.')); }, [profile, screen]);

  const uploadResume = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]; event.target.value = ''; if (!file) return;
    if (file.type !== 'application/pdf' || file.size > 10 * 1024 * 1024) { setError('Choose a PDF resume smaller than 10 MB.'); return; }
    setBusy(true); setError(''); setSavedMessage('');
    try { const saved = await apiRequest<ResumeFile>('/student/resume', { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: await file.arrayBuffer() }); setResumeFiles((current) => [saved, ...current]); setSavedMessage('Your resume was uploaded to private student storage.'); }
    catch (uploadError) { setError(uploadError instanceof Error ? uploadError.message : 'Resume could not be uploaded.'); }
    finally { setBusy(false); }
  };

  const downloadResume = async (file: ResumeFile) => {
    try { const jwt = await createSessionJwt(); const backendUrl = import.meta.env.VITE_BACKEND_URL === undefined ? 'http://localhost:5000' : import.meta.env.VITE_BACKEND_URL; const response = await fetch(`${backendUrl}/api/student/resume/${encodeURIComponent(file.fileId)}`, { headers: { Authorization: `Bearer ${jwt}` } }); if (!response.ok) throw new Error('Resume download could not be completed.'); const url = URL.createObjectURL(await response.blob()); const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'resume.pdf'; anchor.click(); URL.revokeObjectURL(url); }
    catch (downloadError) { setError(downloadError instanceof Error ? downloadError.message : 'Resume download could not be completed.'); }
  };

  const handleProfileSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setError(''); setSavedMessage('');
    try {
      const updated = await apiRequest<StudentProfile>('/student/profile', { method: 'PATCH', body: JSON.stringify({ personal_email: personalEmail, phone }) });
      setProfile(updated); setEditingProfile(false); setSavedMessage('Your contact details were saved.');
    } catch (saveError) { setError(saveError instanceof Error ? saveError.message : 'Your profile could not be updated.'); }
    finally { setBusy(false); }
  };

  const submitResponse = async (responseStatus: 'INTERESTED' | 'NOT_INTERESTED') => {
    if (!currentOpportunity) return;
    setBusy(true); setPlacementError(''); setSavedMessage('');
    try {
      await apiRequest(`/student/opportunities/${encodeURIComponent(currentOpportunity.id)}/response`, { method: 'PUT', body: JSON.stringify({ response_status: responseStatus }) });
      setOpportunityDetail({ ...currentOpportunity, response_status: responseStatus });
      setOpportunities((current) => current.map((item) => item.id === currentOpportunity.id ? { ...item, response_status: responseStatus } : item));
      setSavedMessage(responseStatus === 'INTERESTED' ? 'Your interest response was recorded. This does not submit an application.' : 'Your response was updated. This does not submit an application.');
    } catch (responseError) { setPlacementError(responseError instanceof Error ? responseError.message : 'Your response could not be saved.'); }
    finally { setBusy(false); }
  };

  const submitApplication = async () => {
    if (!currentOpportunity || !window.confirm(`Submit your application for ${currentOpportunity.role_title || currentOpportunity.title}?`)) return;
    setBusy(true); setPlacementError(''); setSavedMessage('');
    try {
      const result = await apiRequest<StudentApplication>(`/student/opportunities/${encodeURIComponent(currentOpportunity.id)}/apply`, { method: 'POST', body: JSON.stringify({}) });
      setApplications((current) => [result, ...current.filter((item) => item.id !== result.id)]);
      setSavedMessage(result.notification_status === 'QUEUE_FAILED' ? 'Your application was submitted, but its in-app notification could not be queued. You can still track it in My Applications.' : 'Your application was submitted. You can track its status in My Applications.');
      void apiRequest<StudentNotification[]>('/student/notifications').then(setNotifications).catch(() => undefined);
    } catch (applicationError) { setPlacementError(applicationError instanceof Error ? applicationError.message : 'Your application could not be submitted.'); }
    finally { setBusy(false); }
  };

  const withdrawApplication = async (application: StudentApplication) => {
    if (!application.can_withdraw || !window.confirm('Withdraw this application?')) return;
    setBusy(true); setPlacementError(''); setSavedMessage('');
    try {
      const result = await apiRequest<StudentApplication>(`/student/applications/${encodeURIComponent(application.id)}/withdraw`, { method: 'POST', body: JSON.stringify({}) });
      setApplications((current) => current.map((item) => item.id === result.id ? result : item));
      setSavedMessage('Your application was withdrawn.');
      void apiRequest<StudentNotification[]>('/student/notifications').then(setNotifications).catch(() => undefined);
    } catch (withdrawError) { setPlacementError(withdrawError instanceof Error ? withdrawError.message : 'Your application could not be withdrawn.'); }
    finally { setBusy(false); }
  };

  const markNotificationRead = async (notification: StudentNotification) => {
    if (notification.is_read) return;
    try {
      await apiRequest(`/student/notifications/${encodeURIComponent(notification.id)}/read`, { method: 'POST', body: JSON.stringify({}) });
      setNotifications((current) => current.map((item) => item.id === notification.id ? { ...item, is_read: true } : item));
    } catch (readError) { setPlacementError(readError instanceof Error ? readError.message : 'Notification could not be marked as read.'); }
  };

  const markAllNotificationsRead = async () => {
    try {
      await apiRequest('/student/notifications/read-all', { method: 'POST', body: JSON.stringify({}) });
      setNotifications((current) => current.map((item) => ({ ...item, is_read: true })));
    } catch (readError) { setPlacementError(readError instanceof Error ? readError.message : 'Notifications could not be marked as read.'); }
  };

  if (recovering) return <PasswordRecovery onBack={() => { setRecovering(false); window.history.replaceState({}, '', '/student/login'); }} redirectUrl={`${window.location.origin}/student/login?password_recovery=1`} />;
  if (mustChangePassword) return <StudentFirstLoginPasswordReset onSignOut={() => void handleLogout()} />;
  if (loading) return <div className="student-portal student-auth-loading"><div className="student-spinner" /><p>Connecting to your student account…</p></div>;
  if (!profile) return <StudentLogin email={loginEmail} password={password} error={error} notice={emailVerificationNotice} busy={busy} signedOut={signedOut} onEmail={setLoginEmail} onPassword={setPassword} onSubmit={handleLogin} onRecover={() => setRecovering(true)} />;

  const displayName = profile.full_name || 'Student';
  const currentApplication = currentOpportunity ? applications.find((item) => item.opportunity.id === currentOpportunity.id) : undefined;
  const unreadNotificationCount = notifications.filter((item) => !item.is_read).length;
  const pageTitle = screen === 'dashboard' ? 'Your placement journey' : screen === 'opportunities' ? (opportunityId ? 'Opportunity details' : 'Placement opportunities') : screens.find((item) => item.id === screen)?.label || 'Student portal';
  const studentDataBanner = <div className="student-preview-banner"><span className="material-symbols-outlined">verified_user</span><div><strong>Verified student view</strong><span>Only published opportunities matching your linked student profile are shown. Interest responses are separate from applications.</span></div></div>;

  return <div className="student-portal">
    <aside className="student-sidebar">
      <StudentBrand />
      <nav aria-label="Student navigation" className="student-nav">
        <p className="student-nav-label">Student workspace</p>
        {screens.map((item) => <button key={item.id} type="button" className={screen === item.id ? 'student-nav-item active' : 'student-nav-item'} onClick={() => navigate(paths[item.id])}><span className="material-symbols-outlined">{item.icon}</span><span>{item.label}</span>{item.id === 'notifications' && <i className="student-nav-dot" />}</button>)}
      </nav>
      <div className="student-sidebar-bottom"><button type="button" className="student-nav-item" onClick={() => setHelpOpen((value) => !value)}><span className="material-symbols-outlined">help_outline</span><span>Help &amp; Support</span></button><button type="button" className="student-nav-item student-logout" onClick={() => void handleLogout()} disabled={busy}><span className="material-symbols-outlined">logout</span><span>Sign out</span></button><div className="student-security"><i /> Secure student access</div></div>
    </aside>

    <div className="student-main-wrap">
      <header className="student-topbar"><button type="button" className="student-mobile-brand" onClick={() => navigate(paths.dashboard)}><span className="student-brand-mark">UT</span><strong>UKTech T&amp;P</strong></button><div className="student-cycle"><span /> Student Placement Portal</div><div className="student-top-actions"><button type="button" aria-label="Notifications" className="student-icon-button" onClick={() => navigate(paths.notifications)}><span className="material-symbols-outlined">notifications</span></button><button type="button" className="student-user-pill" onClick={() => navigate(paths.profile)}><span className="student-avatar">{displayName.slice(0, 1).toUpperCase()}</span><span className="student-user-name"><strong>{displayName}</strong><small>{display(profile.university_roll_number, 'Student account')}</small></span><span className="material-symbols-outlined">expand_more</span></button><button type="button" className="student-signout-top" onClick={() => void handleLogout()}>Sign out</button></div></header>

      <main className="student-content">
        <div className="student-page-heading"><div><p className="student-eyebrow">VMSB Uttarakhand Technical University</p><h1>{pageTitle}</h1><p className="student-subtitle">A clear view of opportunities and your placement activity.</p></div>{screen === 'opportunities' && !opportunityId && <span className="student-cycle-chip"><span /> Current placement cycle</span>}</div>
        {error && <div className="student-alert" role="alert"><span className="material-symbols-outlined">error</span><span>{error}</span></div>}
        {placementError && <div className="student-alert" role="alert"><span className="material-symbols-outlined">error</span><span>{placementError}</span></div>}
        {savedMessage && <div className="student-success" role="status"><span className="material-symbols-outlined">check_circle</span>{savedMessage}</div>}

        {screen === 'dashboard' && <>
          {studentDataBanner}
          <section className="student-welcome-card"><div><p className="student-eyebrow student-eyebrow-light">Welcome back</p><h2>{displayName}</h2><p>Your student account is verified. Placement activity will appear here when the student portal APIs are connected.</p><button type="button" className="student-primary-button" onClick={() => navigate(paths.opportunities)}>Explore opportunities <span className="material-symbols-outlined">arrow_forward</span></button></div><div className="student-welcome-art"><span className="material-symbols-outlined">school</span><i className="student-orbit orbit-one"/><i className="student-orbit orbit-two"/></div></section>
          <div className="student-section-heading"><div><p className="student-eyebrow">Your activity</p><h2>Placement at a glance</h2></div><span className="student-preview-tag">Opportunities &amp; responses are live</span></div>
          <section className="student-stat-grid"><Stat icon="work_outline" label="Eligible opportunities" value={placementLoading ? '…' : String(opportunities.length)} caption="Published and eligible"/><Stat icon="rate_review" label="Your responses" value={placementLoading ? '…' : String(responses.length)} caption="Interested or not interested"/><Stat icon="assignment" label="Applications" value={placementLoading ? '…' : String(applications.length)} caption="Submitted applications"/><Stat icon="notifications_active" label="Unread updates" value={placementLoading ? '…' : String(unreadNotificationCount)} caption="In-app notifications"/></section>
          <section className="student-dashboard-grid"><article className="student-panel student-next-step"><div className="student-panel-title"><div><p className="student-eyebrow">Next step</p><h3>Keep your profile current</h3></div><span className="student-panel-icon"><span className="material-symbols-outlined">person_edit</span></span></div><p>Check your personal contact information so the T&amp;P cell can reach you about placement activity.</p><button type="button" className="student-text-link" onClick={() => navigate(paths.profile)}>Review my profile <span className="material-symbols-outlined">arrow_forward</span></button></article><article className="student-panel student-empty-activity"><div className="student-panel-title"><div><p className="student-eyebrow">Recent activity</p><h3>Placement updates</h3></div><span className="student-panel-icon"><span className="material-symbols-outlined">history</span></span></div><div className="student-empty-line"><span className="material-symbols-outlined">notifications</span><p>Application and placement updates appear in your in-app Notifications.</p></div></article></section>
        </>}

        {screen === 'opportunities' && !opportunityId && <>
          {studentDataBanner}
          <section className="student-opportunity-toolbar"><label className="student-search"><span className="material-symbols-outlined">search</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search roles or organizations" /></label><label className="student-filter"><span className="material-symbols-outlined">tune</span><select value={kindFilter} onChange={(event) => setKindFilter(event.target.value)}><option>All opportunities</option><option>Full Time</option><option>Internship</option><option>Placement</option><option>PPO</option><option>Training</option><option>Other</option></select></label></section>
          <div className="student-list-heading"><div><h2>Eligible openings</h2><p>Only currently published opportunities that match your student profile are listed.</p></div><span className="student-preview-tag">{opportunities.length} available</span></div>
          {placementLoading ? <div className="student-empty-panel">Loading eligible opportunities…</div> : <section className="student-opportunity-grid">{filteredOpportunities.map((item) => <OpportunityCard key={item.id} item={item} onOpen={() => navigate(`/student/opportunities/${item.id}`)} />)}{filteredOpportunities.length === 0 && <div className="student-empty-panel">{query ? 'No opportunities match that search.' : 'No published opportunities currently match your eligibility.'}</div>}</section>}
        </>}

        {screen === 'opportunities' && opportunityId && (currentOpportunity ? <>
          <button type="button" className="student-back-link" onClick={() => navigate(paths.opportunities)}><span className="material-symbols-outlined">arrow_back</span> All opportunities</button>{studentDataBanner}
          {placementLoading && !currentOpportunity ? <div className="student-empty-panel">Loading opportunity…</div> : currentOpportunity ? <article className="student-detail-card"><div className="student-company-mark"><span className="material-symbols-outlined">apartment</span></div><span className="student-preview-tag">Published opportunity</span><h2>{currentOpportunity.role_title || currentOpportunity.title}</h2><p className="student-company-name">{currentOpportunity.company_name}</p><div className="student-detail-tags"><span>{opportunityType(currentOpportunity.opportunity_type)}</span><span>{currentOpportunity.location}</span><span>{currentOpportunity.work_mode}</span><span>Deadline: {currentOpportunity.application_deadline ? new Date(currentOpportunity.application_deadline).toLocaleString() : 'Not specified'}</span></div><p className="student-detail-copy">{display(currentOpportunity.job_description_text, 'No job description provided.')}</p><div className="student-detail-facts"><div><span>Compensation</span><strong>{compensation(currentOpportunity)}</strong></div><div><span>Openings</span><strong>{display(currentOpportunity.openings_count)}</strong></div><div><span>Duration</span><strong>{display(currentOpportunity.duration)}</strong></div></div>{currentOpportunity.qualification && <div className="student-detail-section"><h3>Qualification</h3><p>{currentOpportunity.qualification}</p></div>}{currentOpportunity.required_skills.length > 0 && <div className="student-detail-section"><h3>Required skills</h3><div className="student-skill-list">{currentOpportunity.required_skills.map((skill) => <span key={skill}>{skill}</span>)}</div></div>}{currentOpportunity.selection_process && <div className="student-detail-section"><h3>Selection process</h3><p>{currentOpportunity.selection_process}</p></div>}<div className="student-detail-actions"><button type="button" className={currentOpportunity.response_status === 'INTERESTED' ? 'selected' : ''} onClick={() => void submitResponse('INTERESTED')} disabled={busy}>{currentOpportunity.response_status === 'INTERESTED' ? 'Interested ✓' : 'Interested'}</button><button type="button" className={currentOpportunity.response_status === 'NOT_INTERESTED' ? 'selected' : ''} onClick={() => void submitResponse('NOT_INTERESTED')} disabled={busy}>{currentOpportunity.response_status === 'NOT_INTERESTED' ? 'Not interested ✓' : 'Not interested'}</button><span>Your response does not submit an application.</span></div><div className="student-application-action">{currentApplication ? <><strong>Application submitted · {opportunityType(currentApplication.application_status)}</strong><button type="button" className="student-text-link" onClick={() => navigate(paths.applications)}>Track application</button></> : <button type="button" className="student-primary-button" onClick={() => void submitApplication()} disabled={busy}>{busy ? 'Submitting…' : 'Apply now'} <span className="material-symbols-outlined">arrow_forward</span></button>}</div></article> : <div className="student-empty-panel">This opportunity is unavailable or does not match your eligibility. <button type="button" className="student-text-link" onClick={() => navigate(paths.opportunities)}>Return to opportunities</button></div>}
        </> : <div className="student-empty-panel">This opportunity could not be found. <button type="button" className="student-text-link" onClick={() => navigate(paths.opportunities)}>Return to opportunities</button></div>)}

        {screen === 'responses' && <><div className="student-page-note"><span className="material-symbols-outlined">info</span><span>Interested / Not Interested responses are separate from applications. Updating a response never creates an application.</span></div>{placementLoading ? <div className="student-empty-panel">Loading your responses…</div> : responses.length ? <section className="student-response-list">{responses.map((item) => <article key={item.opportunity.id} className="student-panel student-response-card"><div className="student-company-mark"><span className="material-symbols-outlined">apartment</span></div><div className="student-response-main"><p className="student-company-name">{item.opportunity.company_name}</p><h3>{item.opportunity.role_title || item.opportunity.title}</h3><span>Responded {new Date(item.responded_at).toLocaleDateString()}</span></div><b className={item.response_status === 'INTERESTED' ? 'response-interested' : 'response-not-interested'}>{opportunityType(item.response_status)}</b><button type="button" className="student-text-link" onClick={() => navigate(`/student/opportunities/${item.opportunity.id}`)}>View opportunity</button></article>)}</section> : <EmptyFeature icon="rate_review" title="No responses yet" text="When you choose Interested or Not Interested on an eligible opportunity, your response will appear here." />}</>}
        {screen === 'applications' && <>
          <div className="student-page-note"><span className="material-symbols-outlined">info</span><span>Applications are separate from Interested responses. Only opportunities you applied to appear here.</span></div>
          {placementLoading ? <div className="student-empty-panel">Loading your applications…</div> : applications.length ? <section className="student-response-list">{applications.map((application) => <article key={application.id} className="student-panel student-response-card student-application-card"><div className="student-company-mark"><span className="material-symbols-outlined">assignment_turned_in</span></div><div className="student-response-main"><p className="student-company-name">{application.opportunity.company_name}</p><h3>{application.opportunity.role_title || application.opportunity.title}</h3><span>Submitted {application.applied_at ? new Date(application.applied_at).toLocaleDateString() : '—'}</span><span>Application ID: {application.id}</span></div><b className="student-application-status">{opportunityType(application.application_status)}</b><div className="student-application-history"><strong>Status history</strong>{application.status_history.map((entry, index) => <span key={`${entry.occurred_at}:${index}`}>{opportunityType(entry.status)} · {new Date(entry.occurred_at).toLocaleString()}</span>)}</div>{application.can_withdraw && <button type="button" className="student-cancel-button" onClick={() => void withdrawApplication(application)} disabled={busy}>Withdraw application</button>}</article>)}</section> : <EmptyFeature icon="assignment_turned_in" title="No applications yet" text="Apply to a published opportunity to follow its recruitment status here." />}
        </>}
        {screen === 'notifications' && <>
          <div className="student-page-note"><span className="material-symbols-outlined">info</span><span>These are private in-app placement updates for your account. Opportunity email announcements depend on the Appwrite email provider; WhatsApp is not enabled.</span></div>
          {unreadNotificationCount > 0 && <button type="button" className="student-text-link" onClick={() => void markAllNotificationsRead()}>Mark all as read ({unreadNotificationCount})</button>}
          {placementLoading ? <div className="student-empty-panel">Loading your notifications…</div> : notifications.length ? <section className="student-notification-list">{notifications.map((notification) => <article key={notification.id} className={`student-panel student-notification-card${notification.is_read ? ' is-read' : ' is-unread'}`}><span className="material-symbols-outlined">{notification.notification_type.startsWith('APPLICATION') ? 'assignment_turned_in' : 'campaign'}</span><div><strong>{notification.title}</strong><p>{notification.message}</p><small>{new Date(notification.created_at).toLocaleString()}</small></div>{!notification.is_read && <button type="button" className="student-text-link" onClick={() => void markNotificationRead(notification)}>Mark read</button>}</article>)}</section> : <EmptyFeature icon="notifications_none" title="You are all caught up" text="Published opportunities and application status changes will appear here." />}
        </>}
        {screen === 'profile' && <>
          <section className="student-profile-hero"><div className="student-profile-avatar">{displayName.slice(0, 1).toUpperCase()}</div><div><p className="student-eyebrow student-eyebrow-light">Student profile</p><h2>{displayName}</h2><p>{display(profile.university_roll_number, 'Roll number not provided')} <span>·</span> {display(profile.branch, 'Branch not provided')}</p></div><span className="student-verified-chip"><span className="material-symbols-outlined">verified_user</span> Verified student</span></section>
          <section className="student-profile-layout"><article className="student-panel student-profile-details"><div className="student-panel-title"><div><p className="student-eyebrow">Academic record</p><h3>Student information</h3></div><span className="student-readonly-tag">Institutional details · read only</span></div><div className="student-profile-grid"><ProfileField label="Full name" value={profile.full_name}/><ProfileField label="University roll number" value={profile.university_roll_number}/><ProfileField label="University email" value={profile.university_email}/><ProfileField label="College" value={profile.college_name}/><ProfileField label="Campus type" value={profile.campus_type}/><ProfileField label="Program" value={profile.program}/><ProfileField label="Branch" value={profile.branch}/><ProfileField label="Semester" value={profile.semester}/><ProfileField label="Graduation batch" value={profile.graduation_batch}/><ProfileField label="CGPA / percentage" value={profile.cgpa_or_percentage}/><ProfileField label="Backlogs" value={profile.backlog_count}/></div></article>
          <article className="student-panel student-contact-panel"><div className="student-panel-title"><div><p className="student-eyebrow">Contact details</p><h3>Your contact information</h3></div><span className="student-panel-icon"><span className="material-symbols-outlined">contact_mail</span></span></div><p className="student-contact-help">You can edit only your personal email and phone number. University-managed details are read-only.</p>{editingProfile ? <form className="student-contact-form" onSubmit={handleProfileSave}><label>Personal email<input type="email" autoComplete="email" value={personalEmail} onChange={(event) => setPersonalEmail(event.target.value)} /></label><label>Phone number<input type="tel" autoComplete="tel" value={phone} onChange={(event) => setPhone(event.target.value)} /></label><div className="student-form-actions"><button className="student-primary-button" disabled={busy}>{busy ? 'Saving…' : 'Save contact details'}</button><button type="button" className="student-cancel-button" onClick={() => { setEditingProfile(false); setPersonalEmail(profile.personal_email || ''); setPhone(profile.phone || ''); }}>Cancel</button></div></form> : <><ProfileField label="Personal email" value={profile.personal_email}/><ProfileField label="Phone number" value={profile.phone}/><button type="button" className="student-primary-button student-edit-profile" onClick={() => { setEditingProfile(true); setSavedMessage(''); }}>Edit contact details <span className="material-symbols-outlined">edit</span></button></>}<div className="student-resume-box"><div><strong>My resume</strong><small>PDF only · max 10 MB · private to your account</small></div><label className="student-resume-upload">{busy ? 'Uploading…' : 'Add resume'}<input type="file" accept="application/pdf,.pdf" onChange={(event) => void uploadResume(event)} disabled={busy}/></label>{resumeFiles.length ? resumeFiles.map((file) => <button key={file.fileId} type="button" className="student-resume-file" onClick={() => void downloadResume(file)}><span className="material-symbols-outlined">description</span><span>{file.name}<small>{new Date(file.createdAt).toLocaleDateString()} · {(file.size / 1024).toFixed(0)} KB</small></span><span className="material-symbols-outlined">download</span></button>) : <p className="student-contact-help">No resume uploaded yet.</p>}</div></article></section>
        </>}
      </main>
      {helpOpen && <div className="student-help-popover"><button type="button" aria-label="Close help" onClick={() => setHelpOpen(false)}>×</button><strong>Need help?</strong><p>Contact the Training &amp; Placement Cell through your university channels. Account or profile access issues should be reported to the T&amp;P team.</p></div>}
      <nav className="student-mobile-nav" aria-label="Student navigation">{screens.map((item) => <button key={item.id} type="button" className={screen === item.id ? 'active' : ''} onClick={() => navigate(paths[item.id])}><span className="material-symbols-outlined">{item.icon}</span><small>{item.id === 'dashboard' ? 'Home' : item.id === 'opportunities' ? 'Explore' : item.id === 'responses' ? 'Responses' : item.id === 'applications' ? 'Apps' : item.id === 'notifications' ? 'Updates' : 'Profile'}</small></button>)}</nav>
    </div>
  </div>;
}

function StudentBrand() { return <div className="student-brand"><img className="student-brand-logo" src="/utulogo.png" alt="Uttarakhand Technical University logo"/><div><strong>UKTech T&amp;P</strong><small>Placement Portal</small></div></div>; }

function StudentLogin({ email, password, error, notice, busy, signedOut, onEmail, onPassword, onSubmit, onRecover }: { email: string; password: string; error: string; notice: string; busy: boolean; signedOut: boolean; onEmail: (value: string) => void; onPassword: (value: string) => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void; onRecover: () => void }) {
  return <main className="student-login-screen"><section className="student-login-art"><StudentBrand/><div className="student-login-art-copy"><p className="student-eyebrow student-eyebrow-light">VMSB Uttarakhand Technical University</p><h1>Your next step<br/>starts here.</h1><p>A single place to follow placement opportunities, responses and your student profile.</p><div className="student-login-art-footer"><span className="material-symbols-outlined">verified_user</span><span>Secure access for verified students</span></div></div><div className="student-login-decoration"><i/><i/><i/></div></section><section className="student-login-side"><div className="student-login-card"><p className="student-eyebrow">Student portal</p><h2>Welcome back</h2><p className="student-login-description">Sign in using the verified university email linked to your student account.</p>{signedOut && <div className="student-alert student-alert-compact">You have signed out of the student portal.</div>}{error && <div className="student-alert student-alert-compact" role="alert">{error}</div>}{notice && <div className="student-success" role="status">{notice}</div>}<form onSubmit={onSubmit}><label>University email<input type="email" autoComplete="username" value={email} onChange={(event) => onEmail(event.target.value)} placeholder="name@university.edu" required/></label><label>Password<input type="password" autoComplete="current-password" value={password} onChange={(event) => onPassword(event.target.value)} placeholder="Enter your password" required/></label><button className="student-primary-button student-login-submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}<span className="material-symbols-outlined">arrow_forward</span></button></form><button type="button" className="student-recovery-link" onClick={onRecover}>Forgot password?</button><a href="/" className="student-recovery-link">TPO and committee staff sign in</a><p className="student-login-footnote">Access is limited to active student accounts created by the Training &amp; Placement Cell. Public registration is disabled.</p></div><div className="student-login-bottom">Need access? Contact the Training &amp; Placement Cell.</div></section></main>;
}

function Stat({ icon, label, value, caption }: { icon: string; label: string; value: string; caption: string }) { return <article className="student-stat-card"><span className="student-stat-icon"><span className="material-symbols-outlined">{icon}</span></span><span className="student-stat-label">{label}</span><strong>{value}</strong><small>{caption}</small></article>; }
function OpportunityCard({ item, onOpen }: { item: StudentOpportunity; onOpen: () => void }) { return <article className="student-opportunity-card"><div className="student-opportunity-card-top"><div className="student-company-mark"><span className="material-symbols-outlined">apartment</span></div><span className="student-preview-tag">Eligible</span></div><p className="student-company-name">{item.company_name}</p><h3>{item.role_title || item.title}</h3><div className="student-opportunity-meta"><span><span className="material-symbols-outlined">work</span>{opportunityType(item.opportunity_type)}</span><span><span className="material-symbols-outlined">location_on</span>{item.location || 'Location not specified'}</span><span><span className="material-symbols-outlined">payments</span>{compensation(item)}</span></div><div className="student-opportunity-card-bottom"><span>{item.application_deadline ? `Deadline ${new Date(item.application_deadline).toLocaleDateString()}` : 'No deadline set'}</span><button type="button" onClick={onOpen}>View details <span className="material-symbols-outlined">arrow_forward</span></button></div></article>; }
function EmptyFeature({ icon, title, text }: { icon: string; title: string; text: string }) { return <section className="student-empty-feature"><div className="student-empty-illustration"><span className="material-symbols-outlined">{icon}</span><i/><i/></div><h2>{title}</h2><p>{text}</p></section>; }
function ProfileField({ label, value }: { label: string; value: unknown }) { return <div className="student-profile-field"><span>{label}</span><strong>{display(value)}</strong></div>; }

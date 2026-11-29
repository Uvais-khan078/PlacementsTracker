import { useState, type FormEvent } from 'react';
import { apiRequest } from '../../lib/api';
import { signOut } from '../../lib/appwrite/auth';

export default function StudentFirstLoginPasswordReset({ onSignOut }: { onSignOut: () => void }) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    if (password.length < 12) { setError('Choose a new password with at least 12 characters.'); return; }
    if (password !== confirmPassword) { setError('The passwords do not match.'); return; }
    setBusy(true);
    try {
      await apiRequest('/student-password-setup/complete', { method: 'POST', body: JSON.stringify({ new_password: password }) });
      setPassword(''); setConfirmPassword('');
      await signOut().catch(() => undefined);
      window.location.replace('/student/login?password_changed=1');
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Password could not be changed. Try again.');
      setBusy(false);
    }
  }

  return <main className="student-login-screen student-first-password-screen">
    <section className="student-login-art"><div className="student-login-art-copy"><p className="student-eyebrow student-eyebrow-light">UKTech T&amp;P · Account security</p><h1>Secure your student account.</h1><p>Change the temporary password before opening your placement portal.</p><div className="student-login-art-footer"><span className="material-symbols-outlined">verified_user</span><span>One-time first-login step</span></div></div></section>
    <section className="student-login-side"><div className="student-login-card"><p className="student-eyebrow">Password change required</p><h2>Choose a new password</h2><p className="student-login-description">For security, your temporary password cannot be used to access placement records.</p><form onSubmit={(event) => void submit(event)}><label>New password<input type="password" autoComplete="new-password" minLength={12} value={password} onChange={(event) => setPassword(event.target.value)} required /></label><label>Confirm new password<input type="password" autoComplete="new-password" minLength={12} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} required /></label>{error && <div className="student-alert student-alert-compact" role="alert">{error}</div>}<button className="student-primary-button student-login-submit" disabled={busy}>{busy ? 'Updating password…' : 'Change password'}<span className="material-symbols-outlined">arrow_forward</span></button></form><button type="button" className="student-recovery-link" onClick={onSignOut}>Sign out</button><p className="student-login-footnote">Your password is stored securely by Appwrite Auth. It is not saved in the student profile or database.</p></div></section>
  </main>;
}

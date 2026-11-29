import { useEffect, useState, type FormEvent } from 'react';
import { completePasswordRecovery, sendPasswordRecovery } from '../../lib/appwrite/auth';

type RecoveryToken = { userId: string; secret: string };

function consumeRecoveryToken(): RecoveryToken | null {
  const params = new URLSearchParams(window.location.search);
  const isRecovery = params.get('password_recovery') === '1';
  const userId = params.get('userId') || '';
  const secret = params.get('secret') || '';
  if (!isRecovery || !userId || !secret) return null;
  return { userId, secret };
}

export default function PasswordRecovery({ onBack, redirectUrl }: { onBack: () => void; redirectUrl?: string }) {
  const [token] = useState(consumeRecoveryToken);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [completed, setCompleted] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('password_recovery') !== '1') return;
    params.delete('password_recovery');
    params.delete('userId');
    params.delete('secret');
    const query = params.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
  }, []);

  const requestRecovery = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setError(''); setNotice('');
    try {
      await sendPasswordRecovery(email, redirectUrl || `${window.location.origin}/?password_recovery=1`);
      setSent(true);
      setNotice('If this email belongs to an account, a recovery link has been sent. Check your inbox and spam folder.');
    } catch {
      setError('Password recovery could not be completed. Check the Appwrite email setup or contact the T&P administrator.');
    } finally { setBusy(false); }
  };

  const resetPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setError(''); setNotice('');
    if (!token) { setError('This recovery link is incomplete. Request a new one.'); return; }
    if (password.length < 8) { setError('Use at least 8 characters for the new password.'); return; }
    if (password !== confirmPassword) { setError('The passwords do not match.'); return; }
    setBusy(true);
    try { await completePasswordRecovery(token.userId, token.secret, password); setCompleted(true); setPassword(''); setConfirmPassword(''); }
    catch { setError('This recovery link is invalid or expired. Request a new recovery link.'); }
    finally { setBusy(false); }
  };

  return <main className="login-screen"><div className="login-art"><p className="eyebrow">Secure account access</p><h1>Recover your account.</h1><p>Use the email address registered to your account. Student accounts must use their verified university email.</p><div className="login-rule"><span />UKTech T&amp;P · Account security</div></div><section className="login-card"><div className="brand"><div className="brand-mark">UT</div><div><strong>UKTech T&amp;P</strong><span>VMSB Uttarakhand Technical University</span></div></div><div className="login-copy"><p className="eyebrow">Password recovery</p><h2>{completed ? 'Password updated' : token ? 'Choose a new password' : sent ? 'Check your email' : 'Reset your password'}</h2><p>{completed ? 'Your password has been changed. Sign in with your new password.' : 'Recovery links expire. If your link expired, request another one.'}</p></div>{error && <div className="inline-error" role="alert">{error}</div>}{notice && <div className="inline-warning" role="status">{notice}</div>}{completed ? <button className="primary-button" onClick={onBack}>Return to sign in</button> : token ? <form onSubmit={resetPassword}><label>New password<input type="password" minLength={8} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label><label>Confirm new password<input type="password" minLength={8} autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} required /></label><button className="primary-button" disabled={busy}>{busy ? 'Updating…' : 'Set new password'}</button></form> : sent ? <button className="primary-button" onClick={onBack}>Return to sign in</button> : <form onSubmit={requestRecovery}><label>Account email<input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required /></label><button className="primary-button" disabled={busy}>{busy ? 'Sending…' : 'Send recovery link'}</button></form>}<button type="button" className="text-button" onClick={onBack}>Back to sign in</button><small>For student accounts, recovery is sent to the Appwrite account email, which must match the verified university email.</small></section></main>;
}

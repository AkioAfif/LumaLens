import { useState, type FormEvent } from 'react';
import { createApi } from '../api';
import { ErrorBox, Field } from '../components';
import { configuredApiUrl } from '../config';
import { errorText } from '../hooks';
import { href } from '../lib/route';
import { normalizeApiUrl, type Session } from '../lib/session';
import { Lumi } from '../pixel';

interface Props {
  mode: 'login' | 'register';
  initialUrl: string;
  onSignedIn: (session: Session) => void;
}

/** Log in, or create an account with the team's invite code. */
export function Auth({ mode, initialUrl, onSignedIn }: Props) {
  const isRegister = mode === 'register';
  const [apiUrl, setApiUrl] = useState(configuredApiUrl ?? initialUrl);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const url = normalizeApiUrl(apiUrl);
    if (!url) return setError('Enter the server address (the Lambda Function URL), starting with https://');
    if (isRegister) {
      if (!name.trim()) return setError('Enter your name.');
      if (password.length < 8) return setError('Use a password of at least 8 characters.');
      if (password !== confirm) return setError('The two passwords are not the same.');
      if (!inviteCode.trim()) return setError('Enter the invite code from your team owner.');
    }
    setBusy(true);
    setError(undefined);
    try {
      const api = createApi({ apiUrl: url });
      const res = isRegister
        ? await api.register({ name: name.trim(), email: email.trim(), password, inviteCode: inviteCode.trim() })
        : await api.login({ email: email.trim(), password });
      onSignedIn({ apiUrl: url, token: res.token, user: res.user, expiresAt: res.expiresAt });
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <a className="brand auth-brand" href={href({ name: 'home' })}>
        <Lumi scale={2} className="brand-lumi" />
        LumaLens
      </a>
      <main className="auth">
        <div className="auth-art" aria-hidden="true">
          <Lumi scale={6} className="lumi-float" />
        </div>
        <h1>{isRegister ? 'Create your account' : 'Welcome back'}</h1>
        <p className="muted">
          {isRegister
            ? 'Join your team to see and fix the bugs from your games.'
            : 'Log in to see the bug reports from your games.'}
        </p>
        <form onSubmit={submit} className="card auth-card" noValidate>
          {!configuredApiUrl && (
            <Field label="Server address (Lambda Function URL)">
              <input
                value={apiUrl}
                onChange={(e) => setApiUrl(e.target.value)}
                placeholder="https://abc123.lambda-url.us-east-1.on.aws"
                autoComplete="url"
                spellCheck={false}
              />
            </Field>
          )}
          {isRegister && (
            <Field label="Your name">
              <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={60} />
            </Field>
          )}
          <Field label="Email">
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" spellCheck={false} />
          </Field>
          <Field label={isRegister ? 'Password (at least 8 characters)' : 'Password'}>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={isRegister ? 'new-password' : 'current-password'}
              maxLength={128}
            />
          </Field>
          {isRegister && (
            <>
              <Field label="Repeat the password">
                <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" maxLength={128} />
              </Field>
              <Field label="Invite code">
                <input value={inviteCode} onChange={(e) => setInviteCode(e.target.value)} autoComplete="off" spellCheck={false} />
              </Field>
            </>
          )}
          {error && <ErrorBox message={error} />}
          <button type="submit" className="primary big" disabled={busy}>
            {busy ? (isRegister ? 'Creating account…' : 'Logging in…') : (isRegister ? 'Create account' : 'Log in')}
          </button>
          <p className="muted small switch">
            {isRegister
              ? <>Already have an account? <a href={href({ name: 'login' })}>Log in</a></>
              : <>New here? <a href={href({ name: 'register' })}>Create an account</a></>}
          </p>
        </form>
        {isRegister && (
          <p className="muted small fineprint">
            The invite code keeps strangers out: only people your team owner gives it to can sign up.
            Your password is stored only as a scrypt hash, and you stay signed in for 12 hours in this tab.
          </p>
        )}
      </main>
    </div>
  );
}

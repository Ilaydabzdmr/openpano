import { useState } from 'react';
import type { Me } from '../auth';

type Props = {
  me: Me;
  onLogin: (u: string, p: string) => Promise<Me>;
  onRegister: (u: string, p: string) => Promise<Me>;
  onDone: (me: Me) => void;
};

/** Sign in or create an account. The very first account becomes the administrator. */
export const Login = ({ me, onLogin, onRegister, onDone }: Props) => {
  const canRegister = me.setup || me.openRegistration;
  const [mode, setMode] = useState<'login' | 'register'>(me.setup ? 'register' : 'login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      onDone(await (mode === 'login' ? onLogin : onRegister)(username.trim(), password));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="join" data-testid="login" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <h1>pano-playground</h1>
      <h2 className="sub">{mode === 'login' ? 'Sign in' : me.setup ? 'Create the first account (admin)' : 'Create an account'}</h2>
      <label>
        Username
        <input data-testid="login-user" value={username} onChange={(e) => setUsername(e.target.value)} minLength={2} maxLength={32} autoComplete="username" required />
      </label>
      <label>
        Password
        <input data-testid="login-pass" type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={mode === 'register' ? 8 : 1} maxLength={128} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required />
      </label>
      {error && <p className="upload-error" role="alert" data-testid="login-error">{error}</p>}
      <button type="submit" data-testid="login-submit" disabled={busy}>{mode === 'login' ? 'Sign in' : 'Create account'}</button>
      {canRegister && !me.setup && (
        <button type="button" className="link" onClick={() => { setError(''); setMode(mode === 'login' ? 'register' : 'login'); }}>
          {mode === 'login' ? 'Need an account? Register' : 'Have an account? Sign in'}
        </button>
      )}
      {!canRegister && <p className="hint">New accounts are made by the server's administrator.</p>}
    </form>
  );
};

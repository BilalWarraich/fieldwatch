import { ShieldCheck } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Button, ErrorNote, Field, Input, Spinner } from '../components/ui';
import { ApiError, authApi } from '../lib/api';
import { useAuth } from '../lib/auth';

function AuthShell({ title, subtitle, children, footer }: { title: string; subtitle?: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-50 to-indigo-50 px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <span className="mb-4 flex size-11 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-lg shadow-indigo-600/20">
            <ShieldCheck className="size-6" />
          </span>
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">{children}</div>
        {footer && <div className="mt-6 text-center text-sm text-slate-500">{footer}</div>}
      </div>
    </div>
  );
}

const DEMO = [
  ['sara@harborpoint.test', 'Owner, also admin at a second org'],
  ['omar@harborpoint.test', 'Admin'],
  ['lina@harborpoint.test', 'Inspector'],
  ['client@harborpoint.test', 'Viewer (read-only)'],
] as const;

export function LoginPage() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const passwordChanged = (useLocation().state as { passwordChanged?: boolean } | null)?.passwordChanged;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      signIn(await authApi.login(email, password));
      navigate('/');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell
      title="Sign in to Fieldwatch"
      subtitle="Safety observations and corrective actions"
      footer={
        <>
          New here? <Link to="/signup" className="font-medium text-indigo-600 hover:text-indigo-500">Create an organisation</Link>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4">
        <Field label="Email">
          <Input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Password">
          <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <div className="-mt-2 text-right">
          <Link to="/forgot-password" className="text-xs font-medium text-indigo-600 hover:text-indigo-500">
            Forgot password?
          </Link>
        </div>
        {passwordChanged && (
          <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            Your password was changed. Sign in with the new one.
          </p>
        )}
        <ErrorNote error={error} />
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>
      <div className="mt-6 border-t border-slate-100 pt-4">
        <p className="mb-2 text-xs font-medium tracking-wide text-slate-500 uppercase">Demo accounts · password fieldwatch-demo</p>
        <ul className="space-y-1">
          {DEMO.map(([demoEmail, role]) => (
            <li key={demoEmail}>
              <button
                type="button"
                className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs hover:bg-slate-50"
                onClick={() => {
                  setEmail(demoEmail);
                  setPassword('fieldwatch-demo');
                }}
              >
                <span className="font-medium text-slate-700">{demoEmail}</span>
                <span className="text-slate-400">{role}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </AuthShell>
  );
}

function fieldErrors(err: unknown): Record<string, string> {
  if (!(err instanceof ApiError) || !err.body?.issues) return {};
  return Object.fromEntries(err.body.issues.map((i) => [i.path, i.message]));
}

export function SignupPage() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: '', email: '', password: '', orgName: '' });
  const [error, setError] = useState<unknown>(null);
  const errors = fieldErrors(error);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      signIn(await authApi.signup(form));
      navigate('/sites?welcome=1');
    } catch (err) {
      setError(err);
    }
  };

  return (
    <AuthShell
      title="Create your organisation"
      subtitle="You'll be its owner. Invite your team next."
      footer={
        <>
          Already have an account? <Link to="/login" className="font-medium text-indigo-600">Sign in</Link>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4">
        <Field label="Organisation name" error={errors.orgName}>
          <Input required value={form.orgName} onChange={set('orgName')} placeholder="Harbor Point Construction" />
        </Field>
        <Field label="Your name" error={errors.name}>
          <Input required value={form.name} onChange={set('name')} autoComplete="name" />
        </Field>
        <Field label="Work email" error={errors.email}>
          <Input type="email" required value={form.email} onChange={set('email')} autoComplete="email" />
        </Field>
        <Field label="Password" error={errors.password} hint="At least 10 characters">
          <Input type="password" required value={form.password} onChange={set('password')} autoComplete="new-password" />
        </Field>
        {!Object.keys(errors).length && <ErrorNote error={error} />}
        <Button type="submit" variant="primary" className="w-full">
          Create organisation
        </Button>
      </form>
    </AuthShell>
  );
}

export function InvitePage() {
  const { token = '' } = useParams();
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof authApi.previewInvite>> | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    authApi.previewInvite(token).then(setPreview, setLoadError);
  }, [token]);

  if (loadError) {
    return (
      <AuthShell title="Invite unavailable">
        <ErrorNote error={loadError} />
        <Link to="/login" className="mt-4 block text-center text-sm font-medium text-indigo-600">
          Go to sign in
        </Link>
      </AuthShell>
    );
  }
  if (!preview) return <Spinner />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      signIn(await authApi.acceptInvite({ token, password, name: preview.existingUser ? undefined : name }));
      navigate('/');
    } catch (err) {
      setError(err);
    }
  };

  return (
    <AuthShell title={`Join ${preview.orgName}`} subtitle={`You've been invited as ${preview.role} (${preview.email})`}>
      <form onSubmit={submit} className="space-y-4">
        {preview.existingUser ? (
          <p className="text-sm text-slate-600">You already have a Fieldwatch account. Enter your password to join.</p>
        ) : (
          <Field label="Your name">
            <Input required value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </Field>
        )}
        <Field label={preview.existingUser ? 'Password' : 'Choose a password'} hint={preview.existingUser ? undefined : 'At least 10 characters'}>
          <Input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <ErrorNote error={error} />
        <Button type="submit" variant="primary" className="w-full">
          Join {preview.orgName}
        </Button>
      </form>
    </AuthShell>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      setSent((await authApi.forgotPassword(email)).message);
    } catch (err) {
      setError(err);
    }
  };

  return (
    <AuthShell
      title="Reset your password"
      subtitle="We'll email you a link to choose a new one."
      footer={
        <Link to="/login" className="font-medium text-indigo-600">
          Back to sign in
        </Link>
      }
    >
      {sent ? (
        <div className="space-y-3 text-sm text-slate-600" role="status">
          <p className="font-medium text-slate-900">Check your inbox.</p>
          <p>{sent} The link works once and expires in an hour.</p>
          <p className="text-xs text-slate-500">
            Running locally? Email isn't sent; run <code className="rounded bg-slate-100 px-1">npm run outbox -w @fieldwatch/api</code> to see it.
          </p>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <Field label="Email">
            <Input type="email" autoComplete="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <ErrorNote error={error} />
          <Button type="submit" variant="primary" className="w-full">
            Send reset link
          </Button>
        </form>
      )}
    </AuthShell>
  );
}

export function ResetPasswordPage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const mismatch = confirm.length > 0 && confirm !== password;
  const errors = fieldErrors(error);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) return;
    setBusy(true);
    setError(null);
    try {
      await authApi.resetPassword(token, password);
      navigate('/login', { replace: true, state: { passwordChanged: true } });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Choose a new password" subtitle="You'll be signed out on every device.">
      <form onSubmit={submit} className="space-y-4">
        <Field label="New password" hint="At least 10 characters" error={errors.password}>
          <Input type="password" autoComplete="new-password" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label="Repeat new password" error={mismatch ? "Passwords don't match" : undefined}>
          <Input type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        {!errors.password && <ErrorNote error={error} />}
        {error instanceof ApiError && error.status === 400 && !errors.password && (
          <Link to="/forgot-password" className="block text-sm font-medium text-indigo-600">
            Request a new link
          </Link>
        )}
        <Button type="submit" variant="primary" className="w-full" disabled={busy || mismatch}>
          {busy ? 'Saving…' : 'Set new password'}
        </Button>
      </form>
    </AuthShell>
  );
}

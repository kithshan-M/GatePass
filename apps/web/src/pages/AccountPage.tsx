import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, api } from '../api/client';
import type { CurrentUser, DeletionCheck, TwoFactorSetup, TwoFactorStatus } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { Field } from '../components/Field';
import { useFormError } from '../components/useFormError';
import { ResendVerification } from '../components/VerifyEmailBanner';
import { LanguagePicker, useT } from '../i18n';

export function AccountPage() {
  const { state } = useAuth();
  const { t } = useT();
  if (state.status !== 'authenticated') return null; // RequireAuth handles the rest
  const { user } = state;

  return (
    <>
      <h1>{t('account.title')}</h1>

      <section className="card" aria-labelledby="profile-heading">
        <h2 id="profile-heading">{t('account.profile')}</h2>
        <dl className="details">
          <dt>{t('common.name')}</dt>
          <dd>{user.name}</dd>
          <dt>{t('common.email')}</dt>
          <dd>
            {user.email}{' '}
            {user.emailVerified ? (
              <span className="badge badge--ok">{t('account.confirmed')}</span>
            ) : (
              <>
                <span className="badge badge--warn">{t('account.notConfirmed')}</span>{' '}
                <ResendVerification />
              </>
            )}
          </dd>
        </dl>
      </section>

      <ChangePassword />
      <ChangeEmail currentEmail={user.email} />
      <TwoFactorSection user={user} />
      <LanguageSection />
      <SignOutEverywhere />
      <YourData />
      <DeleteAccount user={user} />
    </>
  );
}

function ChangePassword() {
  const { t } = useT();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [saved, setSaved] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const formError = useFormError();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setSaved(false);
    formError.clear();
    try {
      await api('/auth/password/change', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      setCurrentPassword('');
      setNewPassword('');
      setSaved(true);
    } catch (err) {
      formError.setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card" aria-labelledby="password-heading">
      <h2 id="password-heading">{t('account.changePassword')}</h2>
      <form onSubmit={onSubmit} noValidate className="narrow-form">
        {formError.message && (
          <p className="alert" role="alert">
            {formError.message}
          </p>
        )}
        {saved && (
          <p className="success-panel" role="status">
            {t('account.passwordChanged')}
          </p>
        )}
        <Field
          label={t('account.currentPassword')}
          type="password"
          autoComplete="current-password"
          required
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          error={formError.field('currentPassword')}
        />
        <Field
          label={t('account.newPassword')}
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          error={formError.field('newPassword')}
        />
        <p className="hint">{t('common.passwordHint')}</p>
        <button type="submit" className="button" disabled={submitting}>
          {submitting ? t('common.saving') : t('account.changePassword')}
        </button>
      </form>
    </section>
  );
}

function ChangeEmail({ currentEmail }: { currentEmail: string }) {
  const { t, rich } = useT();
  const [newEmail, setNewEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const formError = useFormError();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setPending(null);
    formError.clear();
    try {
      const res = await api<{ pendingEmail: string }>('/auth/email/change', {
        method: 'POST',
        body: { newEmail, password },
      });
      setPending(res.pendingEmail);
      setNewEmail('');
      setPassword('');
    } catch (err) {
      formError.setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card" aria-labelledby="email-heading">
      <h2 id="email-heading">{t('account.changeEmail')}</h2>
      <p className="muted">{t('account.changeEmailLead', { email: currentEmail })}</p>
      <form onSubmit={onSubmit} noValidate className="narrow-form">
        {formError.message && (
          <p className="alert" role="alert">
            {formError.message}
          </p>
        )}
        {pending && (
          <p className="success-panel" role="status">
            {rich('account.emailPending', { email: <strong>{pending}</strong> })}
          </p>
        )}
        <Field
          label={t('account.newEmail')}
          type="email"
          autoComplete="email"
          required
          value={newEmail}
          onChange={(e) => setNewEmail(e.target.value)}
          error={formError.field('newEmail')}
        />
        <Field
          label={t('account.yourPassword')}
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={formError.field('password')}
        />
        <button type="submit" className="button" disabled={submitting}>
          {submitting ? t('common.sending') : t('account.sendLink')}
        </button>
      </form>
    </section>
  );
}

// --- Two-step sign-in -------------------------------------------------------------------

type Stage =
  | { step: 'idle' }
  | { step: 'password' }
  | { step: 'scan'; setup: TwoFactorSetup }
  | { step: 'codes'; codes: string[]; justEnabled: boolean }
  | { step: 'regenerate' }
  | { step: 'disable' };

function TwoFactorSection({ user }: { user: CurrentUser }) {
  const { t, tn, intlLocale } = useT();
  const { reload } = useAuth();
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [stage, setStage] = useState<Stage>({ step: 'idle' });
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setStatus(await api<TwoFactorStatus>('/auth/two-factor'));
  }, []);
  useEffect(() => {
    let cancelled = false;
    api<TwoFactorStatus>('/auth/two-factor').then(
      (s) => !cancelled && setStatus(s),
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const done = async (next: Stage, message: string | null = null) => {
    setStage(next);
    setNotice(message);
    await Promise.all([load(), reload()]).catch(() => undefined);
  };

  return (
    <section className="card" aria-labelledby="two-factor-heading">
      <h2 id="two-factor-heading">
        {t('tf.title')}{' '}
        {status && (
          <span className={`badge ${status.enabled ? 'badge--ok' : 'badge--warn'}`}>
            {status.enabled ? t('tf.on') : t('tf.off')}
          </span>
        )}
      </h2>
      {notice && (
        <p className="success-panel" role="status">
          {notice}
        </p>
      )}

      {stage.step === 'codes' ? (
        <RecoveryCodes
          codes={stage.codes}
          email={user.email}
          onDone={() => setStage({ step: 'idle' })}
        />
      ) : status?.enabled ? (
        <>
          <p className="muted">
            {status.enabledAt &&
              t('tf.onSince', {
                date: new Intl.DateTimeFormat(intlLocale, { dateStyle: 'medium' }).format(
                  new Date(status.enabledAt),
                ),
              })}{' '}
            {tn('tf.codesLeft', status.recoveryCodesLeft)}
          </p>
          {stage.step === 'regenerate' || stage.step === 'disable' ? (
            <PasswordAndCode
              action={stage.step}
              onCancel={() => setStage({ step: 'idle' })}
              onDone={(codes) =>
                codes
                  ? done({ step: 'codes', codes, justEnabled: false })
                  : done({ step: 'idle' }, t('tf.offDone'))
              }
            />
          ) : (
            <div className="button-row">
              <button
                type="button"
                className="button button--ghost"
                onClick={() => {
                  setNotice(null);
                  setStage({ step: 'regenerate' });
                }}
              >
                {t('tf.newCodes')}
              </button>
              <button
                type="button"
                className="button button--ghost danger"
                onClick={() => {
                  setNotice(null);
                  setStage({ step: 'disable' });
                }}
              >
                {t('tf.turnOff')}
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="muted">{t('tf.offLead')}</p>
          {stage.step === 'idle' && (
            <button
              type="button"
              className="button"
              onClick={() => {
                setNotice(null);
                setStage({ step: 'password' });
              }}
              disabled={!status}
            >
              {t('tf.turnOn')}
            </button>
          )}
          {stage.step === 'password' && (
            <StartSetup
              onCancel={() => setStage({ step: 'idle' })}
              onReady={(setup) => setStage({ step: 'scan', setup })}
            />
          )}
          {stage.step === 'scan' && (
            <ConfirmSetup
              setup={stage.setup}
              onCancel={() => setStage({ step: 'idle' })}
              onEnabled={(codes) =>
                done({ step: 'codes', codes, justEnabled: true }, t('tf.enabledNotice'))
              }
            />
          )}
        </>
      )}
    </section>
  );
}

function StartSetup({
  onCancel,
  onReady,
}: {
  onCancel: () => void;
  onReady: (setup: TwoFactorSetup) => void;
}) {
  const { t } = useT();
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const formError = useFormError();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    formError.clear();
    try {
      onReady(
        await api<TwoFactorSetup>('/auth/two-factor/setup', { method: 'POST', body: { password } }),
      );
    } catch (err) {
      formError.setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="narrow-form">
      <p>{t('tf.passwordToStart')}</p>
      {formError.message && (
        <p className="alert" role="alert">
          {formError.message}
        </p>
      )}
      <Field
        label={t('account.yourPassword')}
        type="password"
        autoComplete="current-password"
        required
        autoFocus
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        error={formError.field('password')}
      />
      <div className="button-row">
        <button type="submit" className="button" disabled={submitting || !password}>
          {t('common.continue')}
        </button>
        <button type="button" className="button button--ghost" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

function ConfirmSetup({
  setup,
  onCancel,
  onEnabled,
}: {
  setup: TwoFactorSetup;
  onCancel: () => void;
  onEnabled: (codes: string[]) => void;
}) {
  const { t } = useT();
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const formError = useFormError();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    formError.clear();
    try {
      const res = await api<{ user: CurrentUser; recoveryCodes: string[] }>(
        '/auth/two-factor/enable',
        { method: 'POST', body: { code: code.trim() } },
      );
      onEnabled(res.recoveryCodes);
    } catch (err) {
      formError.setError(err);
      setCode('');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="two-factor-setup">
      <p>{t('tf.scan')}</p>
      <img
        className="two-factor-qr"
        src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(setup.qrSvg)}`}
        alt={t('tf.qrAlt')}
        width={200}
        height={200}
      />
      <p className="muted small">
        {t('tf.cantScan')}{' '}
        <code className="secret-key">{setup.secret.match(/.{1,4}/g)?.join(' ')}</code>
      </p>
      <form onSubmit={onSubmit} noValidate className="narrow-form">
        {formError.message && (
          <p className="alert" role="alert">
            {formError.message}
          </p>
        )}
        <Field
          label={t('tf.codeLabel')}
          autoComplete="one-time-code"
          inputMode="numeric"
          maxLength={6}
          required
          value={code}
          onChange={(e) => setCode(e.target.value)}
          error={formError.field('code')}
        />
        <div className="button-row">
          <button type="submit" className="button" disabled={submitting || code.trim().length < 6}>
            {submitting ? t('tf.checking') : t('tf.confirm')}
          </button>
          <button type="button" className="button button--ghost" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        </div>
      </form>
    </div>
  );
}

/** Shown once: after turning it on, or after making new codes. */
function RecoveryCodes({
  codes,
  email,
  onDone,
}: {
  codes: string[];
  email: string;
  onDone: () => void;
}) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  const text = [t('tf.fileHeading', { email }), t('tf.fileNote'), '', ...codes, ''].join('\n');

  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'gatepass-recovery-codes.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="recovery-codes">
      <h3>{t('tf.saveCodesTitle')}</h3>
      <p>{t('tf.saveCodesLead')}</p>
      <ol className="code-list" aria-label={t('tf.saveCodesTitle')}>
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ol>
      <div className="button-row">
        <button type="button" className="button button--ghost" onClick={download}>
          {t('tf.download')}
        </button>
        <button
          type="button"
          className="button button--ghost"
          onClick={() =>
            void navigator.clipboard?.writeText(text).then(
              () => setCopied(true),
              () => undefined,
            )
          }
        >
          {copied ? t('tf.copied') : t('tf.copy')}
        </button>
        <button type="button" className="button" onClick={onDone}>
          {t('tf.saved')}
        </button>
      </div>
    </div>
  );
}

/** Making new recovery codes or turning it off: the password and a current code. */
function PasswordAndCode({
  action,
  onCancel,
  onDone,
}: {
  action: 'regenerate' | 'disable';
  onCancel: () => void;
  onDone: (codes: string[] | null) => void;
}) {
  const { t } = useT();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const formError = useFormError();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    formError.clear();
    try {
      if (action === 'regenerate') {
        const res = await api<{ recoveryCodes: string[] }>('/auth/two-factor/recovery-codes', {
          method: 'POST',
          body: { password, code: code.trim() },
        });
        onDone(res.recoveryCodes);
      } else {
        await api('/auth/two-factor/disable', {
          method: 'POST',
          body: { password, code: code.trim() },
        });
        onDone(null);
      }
    } catch (err) {
      formError.setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="narrow-form">
      <p>{action === 'regenerate' ? t('tf.newCodesLead') : t('tf.turnOffLead')}</p>
      {formError.message && (
        <p className="alert" role="alert">
          {formError.message}
        </p>
      )}
      <Field
        label={t('account.yourPassword')}
        type="password"
        autoComplete="current-password"
        required
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        error={formError.field('password')}
      />
      <Field
        label={t('tf.codeOrRecovery')}
        autoComplete="one-time-code"
        required
        value={code}
        onChange={(e) => setCode(e.target.value)}
        error={formError.field('code')}
      />
      <div className="button-row">
        <button
          type="submit"
          className={`button${action === 'disable' ? ' button--danger' : ''}`}
          disabled={submitting || !password || !code.trim()}
        >
          {action === 'regenerate' ? t('tf.newCodes') : t('tf.turnOff')}
        </button>
        <button type="button" className="button button--ghost" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

// --- Language, devices, data ------------------------------------------------------------

function LanguageSection() {
  const { t } = useT();
  return (
    <section className="card" aria-labelledby="language-heading">
      <h2 id="language-heading">{t('account.language')}</h2>
      <p className="muted">{t('account.languageLead')}</p>
      <LanguagePicker />
    </section>
  );
}

function SignOutEverywhere() {
  const { t } = useT();
  const { reload } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  async function signOutEverywhere() {
    if (!window.confirm(t('account.signOutConfirm'))) return;
    setBusy(true);
    try {
      await api('/auth/logout-everywhere', { method: 'POST' });
    } finally {
      await reload().catch(() => undefined);
      navigate('/login', { replace: true });
    }
  }

  return (
    <section className="card" aria-labelledby="sessions-heading">
      <h2 id="sessions-heading">{t('account.devices')}</h2>
      <p className="muted">{t('account.devicesLead')}</p>
      <button
        type="button"
        className="button button--danger"
        onClick={signOutEverywhere}
        disabled={busy}
      >
        {busy ? t('account.signingOut') : t('account.signOutEverywhere')}
      </button>
    </section>
  );
}

function YourData() {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      // Renews the session first if needed, so the download itself isn't refused.
      await api('/auth/two-factor');
      window.location.assign('/api/v1/auth/account/export');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" aria-labelledby="data-heading">
      <h2 id="data-heading">{t('data.title')}</h2>
      <p className="muted">{t('data.lead')}</p>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="button button--ghost" onClick={download} disabled={busy}>
        {busy ? t('data.preparing') : t('data.download')}
      </button>
    </section>
  );
}

function DeleteAccount({ user }: { user: CurrentUser }) {
  const { t, tn } = useT();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [check, setCheck] = useState<DeletionCheck | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const formError = useFormError();

  async function start() {
    formError.clear();
    try {
      setCheck(await api<DeletionCheck>('/auth/account/deletion'));
      setOpen(true);
    } catch (err) {
      formError.setError(err);
    }
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!window.confirm(t('delete.confirm'))) return;
    setSubmitting(true);
    formError.clear();
    try {
      await api('/auth/account/delete', {
        method: 'POST',
        body: { password, ...(user.twoFactorEnabled && { code: code.trim() }) },
      });
      // The home page signs this tab out. Doing it here would race the
      // navigation: this page needs a signed-in user and would send them to
      // the sign-in page instead.
      navigate('/', { replace: true, state: { accountDeleted: true } });
    } catch (err) {
      formError.setError(err);
      setSubmitting(false);
    }
  }

  return (
    <section className="card danger-zone" aria-labelledby="delete-heading">
      <h2 id="delete-heading">{t('delete.title')}</h2>
      <p className="muted">{t('delete.lead')}</p>
      {formError.message && (
        <p className="alert" role="alert">
          {formError.message}
        </p>
      )}
      {!open ? (
        <button type="button" className="button button--ghost danger" onClick={start}>
          {t('delete.title')}
        </button>
      ) : check && !check.canDelete ? (
        <p className="alert" role="alert">
          {t('delete.soleOwner', { orgs: check.soleOwnerOf.map((o) => o.name).join(', ') })}
        </p>
      ) : (
        <form onSubmit={onSubmit} noValidate className="narrow-form">
          <p>{t('delete.orders')}</p>
          {check && check.upcomingTickets > 0 && (
            <p className="notice">{tn('delete.upcoming', check.upcomingTickets)}</p>
          )}
          <Field
            label={t('account.yourPassword')}
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={formError.field('password')}
          />
          {user.twoFactorEnabled && (
            <Field
              label={t('delete.code')}
              autoComplete="one-time-code"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              error={formError.field('code')}
            />
          )}
          <label className="checkbox">
            <input
              type="checkbox"
              checked={understood}
              onChange={(e) => setUnderstood(e.target.checked)}
            />{' '}
            {t('delete.understand')}
          </label>
          <div className="button-row">
            <button
              type="submit"
              className="button button--danger"
              disabled={submitting || !understood || !password}
            >
              {submitting ? t('delete.deleting') : t('delete.submit')}
            </button>
            <button type="button" className="button button--ghost" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

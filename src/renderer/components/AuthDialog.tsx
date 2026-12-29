import React, { useId, useState } from 'react';
import { Lock, X } from 'lucide-react';
import type { AuthPromptRequest, BrowserState } from '../../shared/types';
import { useI18n } from '../i18n';
import { Dialog } from './Dialog';

interface AuthDialogProps {
  request: AuthPromptRequest;
  waiting: number;
  onResolve: (credentials: { username: string; password: string } | null) => void;
}

/** Prompts of the tabs on screen, oldest first; a background tab has to wait until it is shown. */
export function visibleAuthRequests(
  queue: AuthPromptRequest[],
  state: Pick<BrowserState, 'workspaces' | 'activeWorkspaceId'> | null
): AuthPromptRequest[] {
  const ws = state?.workspaces.find((w) => w.id === state.activeWorkspaceId);
  if (!ws?.activeTabId) return [];
  const visible = ws.splitTabIds?.includes(ws.activeTabId) ? ws.splitTabIds : [ws.activeTabId];
  return queue.filter((r) => visible.includes(r.tabId));
}

/** Render with `key={request.requestId}` so credentials never carry over to the next prompt. */
export const AuthDialog: React.FC<AuthDialogProps> = ({ request, waiting, onResolve }) => {
  const { t } = useI18n();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const id = useId();
  const title = request.isProxy ? t('auth.proxyTitle') : t('auth.loginTitle');
  const isUnencrypted = !request.isProxy && /^http:/i.test(request.url);

  return (
    <Dialog
      label={title}
      backdropClassName="modal-backdrop is-top"
      cardStyle={{ maxWidth: 420 }}
      onClose={() => onResolve(null)}
      onSubmit={(e) => {
        e.preventDefault();
        onResolve({ username, password });
      }}
    >
      <div className="modal-head">
        <h2>
          <Lock size={16} style={{ color: 'var(--accent)' }} />
          {title}
          {waiting > 0 && (
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--muted)', fontWeight: 400 }}>
              {' '}
              {t('auth.waiting', { count: waiting })}
            </span>
          )}
        </h2>
        <button type="button" className="micro-btn" aria-label={t('common.cancel')} onClick={() => onResolve(null)}>
          <X size={16} />
        </button>
      </div>
      {isUnencrypted && (
        <div className="modal-note" role="alert">
          {t('auth.unencryptedWarning')}
        </div>
      )}
      <div className="modal-body">
        <dl className="auth-source">
          <dt>{t('auth.openPage')}</dt>
          <dd>{request.pageHost || t('auth.unknown')}</dd>
          <dt>{request.isProxy ? t('auth.proxyAsking') : t('auth.serverAsking')}</dt>
          <dd>
            {request.host}
            {request.port ? `:${request.port}` : ''}
          </dd>
          {request.realm && (
            <>
              <dt>{t('auth.realmLabel')}</dt>
              <dd className="is-quote">“{request.realm}”</dd>
            </>
          )}
        </dl>
        <div className="field">
          <label className="field-label" htmlFor={`${id}-user`}>
            {t('auth.username')}
          </label>
          <input
            id={`${id}-user`}
            className="text-input"
            data-autofocus
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor={`${id}-password`}>
            {t('auth.password')}
          </label>
          <input
            id={`${id}-password`}
            className="text-input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
      </div>
      <div className="modal-foot">
        <span />
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn" onClick={() => onResolve(null)}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary">
            {t('auth.signIn')}
          </button>
        </div>
      </div>
    </Dialog>
  );
};

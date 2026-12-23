import React, { useId, useState } from 'react';
import { Lock, X } from 'lucide-react';
import type { AuthPromptRequest } from '../../shared/types';
import { Dialog } from './Dialog';

interface AuthDialogProps {
  request: AuthPromptRequest;
  waiting: number;
  onResolve: (credentials: { username: string; password: string } | null) => void;
}

/** Render with `key={request.requestId}` so credentials never carry over to the next prompt. */
export const AuthDialog: React.FC<AuthDialogProps> = ({ request, waiting, onResolve }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const id = useId();
  const title = request.isProxy ? 'Proxy Kimlik Doğrulaması' : 'Oturum Açma Gerekli';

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
              (+{waiting} bekleyen)
            </span>
          )}
        </h2>
        <button type="button" className="micro-btn" aria-label="İptal" onClick={() => onResolve(null)}>
          <X size={16} />
        </button>
      </div>
      <div className="modal-body">
        <div className="setting-desc">
          <strong>
            {request.host}
            {request.port ? `:${request.port}` : ''}
          </strong>{' '}
          sitesi kullanıcı adı ve parola istiyor
          {request.realm ? ` (${request.realm})` : ''}.
        </div>
        <div className="field">
          <label className="field-label" htmlFor={`${id}-user`}>
            Kullanıcı adı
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
            Parola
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
            İptal
          </button>
          <button type="submit" className="btn primary">
            Giriş Yap
          </button>
        </div>
      </div>
    </Dialog>
  );
};

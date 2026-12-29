import React from 'react';
import { AlertTriangle, RotateCw, X } from 'lucide-react';
import { useI18n } from '../i18n';

interface ErrorScreenProps {
  title: string;
  text: string;
  detail?: string;
  retryLabel: string;
  closeLabel?: string;
  onRetry: () => void;
}

/** Full-window replacement for the shell when it cannot be shown. The strip keeps the window movable. */
export const ErrorScreen: React.FC<ErrorScreenProps> = ({
  title,
  text,
  detail,
  retryLabel,
  closeLabel,
  onRetry,
}) => {
  const { t } = useI18n();
  return (
    <div className="app-shell">
      <div className="win-strip" />
      <div className="status-canvas" role="alert">
        <div className="status-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <AlertTriangle size={20} style={{ color: 'var(--danger-text)' }} />
            <h2>{title}</h2>
          </div>
          <p>{text}</p>
          {detail && <p style={{ fontSize: 'var(--fs-xs)' }}>{detail}</p>}
          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <button type="button" className="btn primary sm" onClick={onRetry}>
              <RotateCw size={13} /> {retryLabel}
            </button>
            <button type="button" className="btn sm" onClick={() => void window.orbit?.windowAction('close')}>
              <X size={13} /> {closeLabel ?? t('errorScreen.closeWindow')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

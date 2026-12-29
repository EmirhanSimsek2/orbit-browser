import React, { useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, Info, X } from 'lucide-react';
import type { PasswordOffer } from '../../shared/types';
import { useI18n } from '../i18n';
import { PasswordNotice } from './PasswordNotice';

const STRIP_HEIGHT = 32;

interface TopNoticesProps {
  saveError: string | null;
  startupNotice: string | null;
  passwordOffers: PasswordOffer[];
  onToast: (msg: string) => void;
}

/**
 * Persistent notices under the window strip. They take layout space, so the page moves down instead of being
 * covered, and they stay visible whatever the sidebar does. `--chrome-top` keeps overlays below them.
 */
export const TopNotices: React.FC<TopNoticesProps> = ({ saveError, startupNotice, passwordOffers, onToast }) => {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement | null>(null);
  const [retrying, setRetrying] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const apply = () => root.style.setProperty('--chrome-top', `${STRIP_HEIGHT + el.offsetHeight}px`);
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    apply();
    return () => {
      observer.disconnect();
      root.style.removeProperty('--chrome-top');
    };
  }, []);

  const retry = async () => {
    setRetrying(true);
    const saved = await window.orbit.retrySave().catch(() => false);
    setRetrying(false);
    onToast(t(saved ? 'notice.saved' : 'notice.stillCannotSave'));
  };

  return (
    <div className="top-notices" ref={ref}>
      {saveError && (
        <div className="top-notice is-danger" role="alert">
          <AlertTriangle size={15} />
          <span title={saveError}>{t('notice.saveFailed', { error: saveError })}</span>
          <button type="button" className="btn sm" disabled={retrying} onClick={() => void retry()}>
            {t('notice.retry')}
          </button>
        </div>
      )}
      {startupNotice && (
        <div className="top-notice" role="status">
          <Info size={15} />
          <span>{startupNotice}</span>
          <button
            type="button"
            className="micro-btn"
            aria-label={t('notice.dismissAria')}
            title={t('common.close')}
            onClick={() =>
              void window.orbit.dismissStartupNotice().catch(() => onToast(t('notice.dismissFailed')))
            }
          >
            <X size={14} />
          </button>
        </div>
      )}
      {passwordOffers.map((offer) => (
        <PasswordNotice key={offer.id} offer={offer} onToast={onToast} />
      ))}
    </div>
  );
};

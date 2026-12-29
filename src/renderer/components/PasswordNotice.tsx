import React from 'react';
import { KeyRound, X } from 'lucide-react';
import type { PasswordAnswer, PasswordOffer } from '../../shared/types';
import { useI18n } from '../i18n';

/** More accounts than this stay in the context menu of the page's fields. */
const MAX_ACCOUNT_BUTTONS = 3;

interface PasswordNoticeProps {
  offer: PasswordOffer;
  onToast: (msg: string) => void;
}

/** One question about a login of the page below: save it, or fill a saved one. */
export const PasswordNotice: React.FC<PasswordNoticeProps> = ({ offer, onToast }) => {
  const { lang, t } = useI18n();
  const answer = (value: PasswordAnswer) =>
    void window.orbit.answerPasswordOffer(offer.id, value).catch(() => onToast(t('ipc.failed')));

  const fill = (entryId: string) =>
    void window.orbit.fillPassword(offer.tabId, entryId).catch(() => onToast(t('notice.pwFillFailed')));

  const hidden = offer.accounts.length - MAX_ACCOUNT_BUTTONS;
  const username = offer.accounts[0]?.username;

  return (
    <div className="top-notice" role="status">
      <KeyRound size={15} />
      {offer.kind === 'fill' ? (
        <>
          <span>
            <strong>{offer.site}</strong> {t('notice.pwHasSaved')}
            {hidden > 0 && ` ${t('notice.pwMoreAccounts', { count: hidden })}`}
          </span>
          {offer.accounts.slice(0, MAX_ACCOUNT_BUTTONS).map((account) => {
            const subHost =
              account.isSubdomain && account.origin ? account.origin.replace(/^https:\/\//, '') : null;
            const title = subHost ? `${account.username || t('notice.pwLoginFallback')} · ${subHost}` : account.username;
            const labelText = `${account.username || t('notice.pwLoginFallback')}${subHost ? ` (${subHost})` : ''}`;
            return (
              <button
                key={account.id}
                type="button"
                className="btn sm account-btn"
                title={title}
                onClick={() => fill(account.id)}
              >
                <span>{t('notice.pwFillBtn', { label: labelText })}</span>
              </button>
            );
          })}
        </>
      ) : (
        <>
          <span>
            {lang === 'tr' ? (
              <>
                <strong>{offer.site}</strong> {t(offer.kind === 'save' ? 'notice.pwSavePrompt' : 'notice.pwUpdatePrompt')}
                {username && ` (${username})`}
              </>
            ) : (
              <>
                {t(offer.kind === 'save' ? 'notice.pwSavePrompt' : 'notice.pwUpdatePrompt')}{' '}
                <strong>{offer.site}</strong>?{username && ` (${username})`}
              </>
            )}
          </span>
          <button type="button" className="btn primary sm" onClick={() => answer('save')}>
            {t(offer.kind === 'save' ? 'common.save' : 'notice.pwUpdateBtn')}
          </button>
          {offer.kind === 'save' && (
            <button type="button" className="btn sm" onClick={() => answer('never')}>
              {t('notice.pwNeverSite')}
            </button>
          )}
        </>
      )}
      <button
        type="button"
        className="micro-btn"
        aria-label={t(offer.kind === 'fill' ? 'notice.pwDismissOffer' : 'notice.pwNotNow')}
        title={t(offer.kind === 'fill' ? 'common.close' : 'notice.pwNotNow')}
        onClick={() => answer('later')}
      >
        <X size={14} />
      </button>
    </div>
  );
};

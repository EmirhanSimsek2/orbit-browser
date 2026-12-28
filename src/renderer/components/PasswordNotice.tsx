import React from 'react';
import { KeyRound, X } from 'lucide-react';
import type { PasswordAnswer, PasswordOffer } from '../../shared/types';

/** More accounts than this stay in the context menu of the page's fields. */
const MAX_ACCOUNT_BUTTONS = 3;

interface PasswordNoticeProps {
  offer: PasswordOffer;
  onToast: (msg: string) => void;
}

/** One question about a login of the page below: save it, or fill a saved one. */
export const PasswordNotice: React.FC<PasswordNoticeProps> = ({ offer, onToast }) => {
  const answer = (value: PasswordAnswer) =>
    void window.orbit.answerPasswordOffer(offer.id, value).catch(() => onToast('İşlem tamamlanamadı.'));

  const fill = (entryId: string) =>
    void window.orbit.fillPassword(offer.tabId, entryId).catch(() => onToast('Şifre doldurulamadı.'));

  const hidden = offer.accounts.length - MAX_ACCOUNT_BUTTONS;
  const username = offer.accounts[0]?.username;

  return (
    <div className="top-notice" role="status">
      <KeyRound size={15} />
      {offer.kind === 'fill' ? (
        <>
          <span>
            <strong>{offer.site}</strong> için kayıtlı giriş var.
            {hidden > 0 && ` ${hidden} hesap daha: giriş alanına sağ tıklayın.`}
          </span>
          {offer.accounts.slice(0, MAX_ACCOUNT_BUTTONS).map((account) => {
            const subHost =
              account.isSubdomain && account.origin ? account.origin.replace(/^https:\/\//, '') : null;
            const title = subHost ? `${account.username || 'Giriş'} · ${subHost}` : account.username;
            return (
              <button
                key={account.id}
                type="button"
                className="btn sm account-btn"
                title={title}
                onClick={() => fill(account.id)}
              >
                <span>
                  {account.username || 'Giriş bilgisini'}
                  {subHost ? ` (${subHost})` : ''}
                </span>{' '}
                doldur
              </button>
            );
          })}
        </>
      ) : (
        <>
          <span>
            <strong>{offer.site}</strong>
            {offer.kind === 'save' ? ' şifresi kaydedilsin mi?' : ' için kayıtlı şifre güncellensin mi?'}
            {username && ` (${username})`}
          </span>
          <button type="button" className="btn primary sm" onClick={() => answer('save')}>
            {offer.kind === 'save' ? 'Kaydet' : 'Güncelle'}
          </button>
          {offer.kind === 'save' && (
            <button type="button" className="btn sm" onClick={() => answer('never')}>
              Bu sitede sorma
            </button>
          )}
        </>
      )}
      <button
        type="button"
        className="micro-btn"
        aria-label={offer.kind === 'fill' ? 'Öneriyi kapat' : 'Şimdi değil'}
        title={offer.kind === 'fill' ? 'Kapat' : 'Şimdi değil'}
        onClick={() => answer('later')}
      >
        <X size={14} />
      </button>
    </div>
  );
};

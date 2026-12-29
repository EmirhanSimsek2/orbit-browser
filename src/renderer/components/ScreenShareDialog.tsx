import React, { useState } from 'react';
import { MonitorUp, X } from 'lucide-react';
import type { ScreenShareAnswer, ScreenShareRequest } from '../../shared/types';
import { useI18n } from '../i18n';
import { Dialog } from './Dialog';

interface ScreenShareDialogProps {
  request: ScreenShareRequest;
  onResolve: (answer: ScreenShareAnswer | null) => void;
}

/** Render with `key={request.requestId}` so a choice never carries over to the next question. */
export const ScreenShareDialog: React.FC<ScreenShareDialogProps> = ({ request, onResolve }) => {
  const { t } = useI18n();
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [systemAudio, setSystemAudio] = useState(false);
  const groups = [
    { id: 'screen', title: t('share.screens'), items: request.sources.filter((s) => s.kind === 'screen') },
    { id: 'window', title: t('share.windows'), items: request.sources.filter((s) => s.kind === 'window') },
  ].filter((group) => group.items.length > 0);

  return (
    <Dialog
      label={t('share.title')}
      backdropClassName="modal-backdrop is-top"
      cardStyle={{ maxWidth: 720 }}
      onClose={() => onResolve(null)}
      onSubmit={(e) => {
        e.preventDefault();
        if (sourceId) onResolve({ sourceId, systemAudio });
      }}
    >
      <div className="modal-head">
        <h2>
          <MonitorUp size={16} style={{ color: 'var(--accent)' }} />
          {t('share.title')}
        </h2>
        <button type="button" className="micro-btn" aria-label={t('common.cancel')} onClick={() => onResolve(null)}>
          <X size={16} />
        </button>
      </div>
      <div className="modal-body">
        <p className="share-intro">
          <strong>{request.host}</strong>
          {request.embedderHost ? ` ${t('share.introEmbedded', { embedder: request.embedderHost })}` : ''}{' '}
          {t('share.intro')}
        </p>
        {groups.map((group) => (
          <fieldset key={group.id} className="share-group">
            <legend className="field-label">{group.title}</legend>
            <div className="share-grid">
              {group.items.map((source) => (
                <label key={source.id} className={`share-source ${sourceId === source.id ? 'selected' : ''}`}>
                  <input
                    type="radio"
                    name="share-source"
                    checked={sourceId === source.id}
                    onChange={() => setSourceId(source.id)}
                  />
                  {source.thumbnail ? <img src={source.thumbnail} alt="" /> : <span className="share-empty" />}
                  <span className="share-name" title={source.name}>
                    {source.name}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        ))}
        {request.wantsAudio && (
          <label className="share-audio">
            <input type="checkbox" checked={systemAudio} onChange={(e) => setSystemAudio(e.target.checked)} />
            {t('share.audio')}
          </label>
        )}
      </div>
      <div className="modal-foot">
        <span />
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn" data-autofocus onClick={() => onResolve(null)}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={!sourceId}>
            {t('share.shareButton')}
          </button>
        </div>
      </div>
    </Dialog>
  );
};

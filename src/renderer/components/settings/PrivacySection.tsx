import React, { useEffect, useState } from 'react';
import { Check, Cookie, History, Trash2, X } from 'lucide-react';
import type { SitePermission, Workspace } from '../../../shared/types';
import { useI18n } from '../../i18n';
import { hostLabel } from '../../labels';
import { Switch } from '../Switch';
import { RemovableChips, SettingGroup, SettingRow, useSettings } from './parts';

interface PrivacySectionProps {
  workspaces: Workspace[];
  activeWorkspaceId: string;
}

export const PrivacySection: React.FC<PrivacySectionProps> = ({ workspaces, activeWorkspaceId }) => {
  const { lang, t } = useI18n();
  const { settings, update, run, runExclusive, busy } = useSettings();
  const [selectedId, setSelectedId] = useState(activeWorkspaceId);
  const workspace = workspaces.find((w) => w.id === selectedId) ?? workspaces[0];
  const [permissions, setPermissions] = useState<SitePermission[]>([]);

  const refreshPermissions = async () => setPermissions(await window.orbit.getSitePermissions(workspace.id));

  useEffect(() => {
    let current = true;
    setPermissions([]);
    void run(t('settings.privacy.loadPermsErr'), async () => {
      const list = await window.orbit.getSitePermissions(workspace.id);
      if (current) setPermissions(list);
    });
    return () => {
      current = false;
    };
  }, [workspace.id, lang, run, t]);

  const shared = !workspace.ephemeral && !workspace.isolated;

  return (
    <>
      <SettingGroup title={t('settings.privacy.adblockGroup')}>
        <SettingRow
          title={t('settings.privacy.adblockTitle')}
          desc={t('settings.privacy.adblockDesc')}
          keywords={t('settings.privacy.adblockKw')}
        >
          <Switch
            checked={settings.adBlockerEnabled}
            label={t('settings.privacy.adblockTitle')}
            onChange={(adBlockerEnabled) => update({ adBlockerEnabled })}
          />
        </SettingRow>
        {settings.adBlockAllowlist.length > 0 && (
          <SettingRow
            title={t('settings.privacy.allowlistTitle')}
            keywords={t('settings.privacy.allowlistKw')}
            below={
              <RemovableChips
                items={settings.adBlockAllowlist.map((host) => ({ id: host, label: host }))}
                removeLabel={(label) => t('settings.privacy.reEnableAria', { label })}
                onRemove={(host) =>
                  void run(t('settings.privacy.removeExcErr'), () => window.orbit.toggleAdblockSite(host))
                }
              />
            }
          />
        )}
      </SettingGroup>

      <SettingGroup
        title={t('settings.privacy.dataGroup')}
        desc={t(shared ? 'settings.privacy.sharedDesc' : 'settings.privacy.isoDesc')}
        action={
          <select
            className="select-input"
            value={workspace.id}
            aria-label={t('settings.privacy.wsSelectAria')}
            onChange={(e) => setSelectedId(e.target.value)}
          >
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        }
      >
        {!workspace.ephemeral && (
          <SettingRow
            icon={<History size={16} />}
            title={t('settings.privacy.historyTitle')}
            desc={t('settings.privacy.historyDesc')}
            keywords={t('settings.privacy.historyKw')}
          >
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() =>
                void runExclusive(t('drawer.clearHistoryErr'), () => window.orbit.clearWorkspaceHistory(workspace.id))
              }
            >
              {t('settings.privacy.clearBtn')}
            </button>
          </SettingRow>
        )}
        <SettingRow
          icon={<Cookie size={16} />}
          title={t('settings.privacy.cookiesTitle')}
          desc={t('settings.privacy.cookiesDesc')}
          keywords={t('settings.privacy.cookiesKw')}
        >
          <button
            type="button"
            className="btn sm"
            disabled={busy}
            onClick={() =>
              void runExclusive(t('wsModal.clearSessionErr'), async () => {
                await window.orbit.clearWorkspaceSession(workspace.id);
                await refreshPermissions();
              })
            }
          >
            {t('settings.privacy.clearBtn')}
          </button>
        </SettingRow>
        <SettingRow
          title={t('settings.privacy.permsTitle')}
          desc={t(permissions.length > 0 ? 'settings.privacy.permsSomeDesc' : 'settings.privacy.permsNoneDesc')}
          keywords={t('settings.privacy.permsKw')}
          below={
            permissions.length > 0 && (
              <ul className="st-list">
                {permissions.map((p) => (
                  <li key={p.id}>
                    <span className={`st-verdict ${p.allowed ? '' : 'is-denied'}`}>
                      {p.allowed ? <Check size={13} /> : <X size={13} />}
                      {t(p.allowed ? 'settings.privacy.allowed' : 'settings.privacy.denied')}
                    </span>
                    <span className="st-list-text">
                      <bdi>{hostLabel(p.origin)}</bdi>
                      <span className="st-list-note">
                        {p.label}
                        {p.topOrigin && t('settings.privacy.insideHost', { host: hostLabel(p.topOrigin) })}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="micro-btn"
                      aria-label={t('settings.privacy.forgetPermAria', {
                        host: hostLabel(p.origin),
                        label: p.label,
                      })}
                      title={t('settings.privacy.forgetPermTitle')}
                      onClick={() =>
                        void run(t('settings.privacy.removePermErr'), async () => {
                          await window.orbit.removeSitePermission(workspace.id, p.id);
                          await refreshPermissions();
                        })
                      }
                    >
                      <Trash2 size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            )
          }
        >
          {permissions.length > 1 && (
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() =>
                void runExclusive(t('settings.privacy.resetAllErr'), async () => {
                  await window.orbit.clearWorkspacePermissions(workspace.id);
                  await refreshPermissions();
                })
              }
            >
              {t('settings.privacy.resetAllBtn')}
            </button>
          )}
        </SettingRow>
      </SettingGroup>
    </>
  );
};

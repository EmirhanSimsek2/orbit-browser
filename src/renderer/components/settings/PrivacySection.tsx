import React, { useEffect, useState } from 'react';
import { Check, Cookie, History, Trash2, X } from 'lucide-react';
import type { SitePermission, Workspace } from '../../../shared/types';
import { hostLabel } from '../../labels';
import { Switch } from '../Switch';
import { RemovableChips, SettingGroup, SettingRow, useSettings } from './parts';

interface PrivacySectionProps {
  workspaces: Workspace[];
  activeWorkspaceId: string;
}

export const PrivacySection: React.FC<PrivacySectionProps> = ({ workspaces, activeWorkspaceId }) => {
  const { settings, update, run, runExclusive, busy } = useSettings();
  const [selectedId, setSelectedId] = useState(activeWorkspaceId);
  const workspace = workspaces.find((w) => w.id === selectedId) ?? workspaces[0];
  const [permissions, setPermissions] = useState<SitePermission[]>([]);

  const refreshPermissions = async () => setPermissions(await window.orbit.getSitePermissions(workspace.id));

  useEffect(() => {
    let current = true;
    setPermissions([]);
    void run('Site izinleri okunamadı.', async () => {
      const list = await window.orbit.getSitePermissions(workspace.id);
      if (current) setPermissions(list);
    });
    return () => {
      current = false;
    };
  }, [workspace.id, run]);

  const shared = !workspace.ephemeral && !workspace.isolated;

  return (
    <>
      <SettingGroup title="Reklam ve izleyiciler">
        <SettingRow
          title="Reklam ve izleyicileri engelle"
          desc="Belirli bir sitede durdurmak için kenar çubuğunun altındaki kalkanı kullanın."
          keywords="adblock reklam engelleyici tracker takip"
        >
          <Switch
            checked={settings.adBlockerEnabled}
            label="Reklam ve izleyicileri engelle"
            onChange={(adBlockerEnabled) => update({ adBlockerEnabled })}
          />
        </SettingRow>
        {settings.adBlockAllowlist.length > 0 && (
          <SettingRow
            title="Engellemenin durdurulduğu siteler"
            keywords="istisna adblock izin"
            below={
              <RemovableChips
                items={settings.adBlockAllowlist.map((host) => ({ id: host, label: host }))}
                removeLabel={(label) => `${label} sitesinde yeniden engelle`}
                onRemove={(host) =>
                  void run('İstisna kaldırılamadı.', () => window.orbit.toggleAdblockSite(host))
                }
              />
            }
          />
        )}
      </SettingGroup>

      <SettingGroup
        title="Tarama verileri ve site izinleri"
        desc={
          shared
            ? 'Bu alan ortak oturum kullanıyor; burada yaptıklarınız ortak oturumdaki tüm alanları etkiler.'
            : 'Yalnızca seçtiğiniz alanı etkiler.'
        }
        action={
          <select
            className="select-input"
            value={workspace.id}
            aria-label="Verileri gösterilen alan"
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
            title="Geçmiş"
            desc="Ziyaret edilen sayfalar ve son kapatılan sekmeler."
            keywords="temizle sil tarama verileri history"
          >
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() =>
                void runExclusive('Geçmiş temizlenemedi.', () => window.orbit.clearWorkspaceHistory(workspace.id))
              }
            >
              Temizle…
            </button>
          </SettingRow>
        )}
        <SettingRow
          icon={<Cookie size={16} />}
          title="Çerezler, oturumlar ve önbellek"
          desc="Sitelerdeki hesaplarınızdan çıkış yapılır, site izinleri de silinir."
          keywords="temizle sil cookie cache giriş tarama verileri"
        >
          <button
            type="button"
            className="btn sm"
            disabled={busy}
            onClick={() =>
              void runExclusive('Oturum temizlenemedi.', async () => {
                await window.orbit.clearWorkspaceSession(workspace.id);
                await refreshPermissions();
              })
            }
          >
            Temizle…
          </button>
        </SettingRow>
        <SettingRow
          title="Site izinleri"
          desc={
            permissions.length > 0
              ? 'Verdiğiniz yanıtlar hatırlanır. Kaldırdığınız iznin sitesi yeniden sorar.'
              : 'Bu alanda hatırlanan izin yok. Siteler kamera, mikrofon, konum ve bildirim için her zaman sorar.'
          }
          keywords="kamera mikrofon konum bildirim pano izin permission"
          below={
            permissions.length > 0 && (
              <ul className="st-list">
                {permissions.map((p) => (
                  <li key={p.id}>
                    <span className={`st-verdict ${p.allowed ? '' : 'is-denied'}`}>
                      {p.allowed ? <Check size={13} /> : <X size={13} />}
                      {p.allowed ? 'İzinli' : 'Reddedildi'}
                    </span>
                    <span className="st-list-text">
                      <bdi>{hostLabel(p.origin)}</bdi>
                      <span className="st-list-note">
                        {p.label}
                        {p.topOrigin && `, ${hostLabel(p.topOrigin)} içinde`}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="micro-btn"
                      aria-label={`${hostLabel(p.origin)} için ${p.label} yanıtını unut`}
                      title="Yanıtı unut"
                      onClick={() =>
                        void run('İzin kaldırılamadı.', async () => {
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
                void runExclusive('Site izinleri sıfırlanamadı.', async () => {
                  await window.orbit.clearWorkspacePermissions(workspace.id);
                  await refreshPermissions();
                })
              }
            >
              Tümünü sıfırla
            </button>
          )}
        </SettingRow>
      </SettingGroup>
    </>
  );
};

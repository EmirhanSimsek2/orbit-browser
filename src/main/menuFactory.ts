import {
  clipboard,
  Menu,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron';
import type { PasswordAccountOption, Tab, TabFolder, Workspace } from '../shared/types';
import { isAllowedExternalScheme, sanitizePageUrl } from './urlUtils';

/** Windows reads `&` in a menu label as "underline the next letter". */
const menuText = (text: string): string => text.replace(/&/g, '&&');

export function showWebPageContextMenu(
  wc: WebContents,
  params: ContextMenuParams,
  openUrlInTab: (url: string, activate: boolean) => void,
  openExternalUrl: (url: string) => void,
  savedAccounts: PasswordAccountOption[] = [],
  fillAccount: (entryId: string) => void = () => undefined,
  generatePassword?: () => void,
  downloadImage: (url: string) => void = (url) => wc.downloadURL(url)
): void {
  const items: MenuItemConstructorOptions[] = [];

  // 1. Spellcheck suggestions
  if (params.misspelledWord && params.dictionarySuggestions.length > 0) {
    for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
      items.push({
        label: menuText(suggestion),
        click: () => wc.replaceMisspelling(suggestion),
      });
    }
    // The dictionary is a file on disk, so a private workspace must not write to it
    if (wc.session.isPersistent()) {
      items.push({
        label: menuText(`"${params.misspelledWord}" sözlüğe ekle`),
        click: () => wc.session.addWordToSpellCheckerDictionary(params.misspelledWord),
      });
    }
    items.push({ type: 'separator' });
  }

  // 2. Link actions (strictly sanitized — http/https only for tabs, mailto/tel for OS handoff)
  if (params.linkURL) {
    const safeHttp = sanitizePageUrl(params.linkURL);
    if (safeHttp) {
      items.push({
        label: 'Bağlantıyı Yeni Sekmede Aç',
        click: () => openUrlInTab(safeHttp, false),
      });
      items.push({
        label: 'Bağlantıyı Kopyala',
        click: () => clipboard.writeText(safeHttp),
      });
      items.push({ type: 'separator' });
    } else if (isAllowedExternalScheme(params.linkURL)) {
      items.push({
        label: 'Harici Uygulamada Aç',
        click: () => openExternalUrl(params.linkURL),
      });
      items.push({
        label: 'Adresi Kopyala',
        click: () => clipboard.writeText(params.linkURL),
      });
      items.push({ type: 'separator' });
    }
  }

  // 3. Image actions
  if (params.mediaType === 'image' && params.srcURL) {
    const safeImg = sanitizePageUrl(params.srcURL);
    if (safeImg) {
      items.push({
        label: 'Resmi Yeni Sekmede Aç',
        click: () => openUrlInTab(safeImg, true),
      });
      items.push({
        label: 'Resmi Kaydet...',
        click: () => downloadImage(safeImg),
      });
      items.push({
        label: 'Resim Adresini Kopyala',
        click: () => clipboard.writeText(safeImg),
      });
      items.push({ type: 'separator' });
    }
  }

  // 4. Saved logins & password generator (top-frame editable fields only)
  if (savedAccounts.length > 0 || generatePassword) {
    if (savedAccounts.length > 0) {
      items.push({
        label: 'Kayıtlı Şifreyi Doldur',
        submenu: savedAccounts.map(({ id, username, origin, isSubdomain }) => {
          const base = username || 'Kullanıcı adı yok';
          const label =
            isSubdomain && origin ? `${base} (${origin.replace(/^https:\/\//, '')})` : base;
          return {
            label: menuText(label),
            click: () => fillAccount(id),
          };
        }),
      });
    }
    if (generatePassword) {
      items.push({
        label: 'Güçlü Şifre Oluştur ve Doldur',
        click: () => generatePassword(),
      });
    }
    items.push({ type: 'separator' });
  }

  // 5. Editing actions (Cut / Copy / Paste / Select All)
  if (params.isEditable) {
    items.push(
      { label: 'Kes', enabled: params.editFlags.canCut, click: () => wc.cut() },
      { label: 'Kopyala', enabled: params.editFlags.canCopy, click: () => wc.copy() },
      { label: 'Yapıştır', enabled: params.editFlags.canPaste, click: () => wc.paste() },
      { label: 'Tümünü Seç', enabled: params.editFlags.canSelectAll, click: () => wc.selectAll() },
      { type: 'separator' }
    );
  } else if (params.selectionText) {
    items.push(
      { label: 'Kopyala', click: () => wc.copy() },
      { type: 'separator' }
    );
  }

  // 6. Navigation & DevTools
  items.push(
    {
      label: 'Geri',
      enabled: wc.navigationHistory.canGoBack(),
      click: () => wc.navigationHistory.goBack(),
    },
    {
      label: 'İleri',
      enabled: wc.navigationHistory.canGoForward(),
      click: () => wc.navigationHistory.goForward(),
    },
    { label: 'Yenile', click: () => wc.reload() },
    { label: 'Yazdır...', click: () => wc.print({ silent: false, printBackground: true }) },
    { type: 'separator' },
    { label: 'İncele (DevTools)', click: () => wc.inspectElement(params.x, params.y) }
  );

  Menu.buildFromTemplate(items).popup();
}

export function showTabContextMenuPopup(
  tab: Tab,
  otherWorkspaces: Workspace[],
  workspaceFolders: TabFolder[],
  isAwake: boolean,
  inSplitView: boolean,
  actions: {
    toggleSplit: () => void;
    toggleEssential: () => void;
    togglePin: () => void;
    duplicate: () => void;
    toggleMute: () => void;
    sleep: () => void;
    wake: () => void;
    setFolder: (folderId: string | null) => void;
    moveToWorkspace: (wsId: string) => void;
    close: () => void;
  }
): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: inSplitView ? 'Bölünmüş Ekranı Kapat' : 'Bölünmüş Ekranda Aç',
      click: actions.toggleSplit,
    },
    { type: 'separator' },
    {
      label: tab.essential ? 'Essentials\'tan Çıkar' : 'Essentials\'a Ekle (Tüm Alanlarda Sabit)',
      click: actions.toggleEssential,
    },
  ];

  if (!tab.essential) {
    template.push({
      label: tab.pinned ? 'Sabitlemeyi Kaldır' : 'Sekmeyi Sabitle',
      click: actions.togglePin,
    });
  }

  template.push(
    {
      label: 'Sekmeyi Çoğalt',
      click: actions.duplicate,
    },
    {
      label: tab.muted ? 'Sesi Aç' : 'Sekmeyi Sessize Al',
      click: actions.toggleMute,
    }
  );

  if (tab.url) {
    if (isAwake) {
      template.push({
        label: 'Sekmeyi Uyut (RAM Tasarrufu)',
        click: actions.sleep,
      });
    } else {
      template.push({
        label: 'Sekmeyi Uyandır',
        click: actions.wake,
      });
    }
  }

  if (!tab.essential && !tab.pinned && (workspaceFolders.length > 0 || tab.folderId)) {
    const folderItems: MenuItemConstructorOptions[] = workspaceFolders.map((f) => ({
      label: menuText(f.name),
      type: 'checkbox',
      checked: tab.folderId === f.id,
      click: () => actions.setFolder(tab.folderId === f.id ? null : f.id),
    }));
    if (tab.folderId) {
      folderItems.push(
        { type: 'separator' },
        { label: 'Klasörden Çıkar', click: () => actions.setFolder(null) }
      );
    }
    template.push({ type: 'separator' }, { label: 'Klasöre Taşı', submenu: folderItems });
  }

  if (!tab.essential && otherWorkspaces.length > 0) {
    template.push({ type: 'separator' });
    template.push({
      label: 'Başka Alana Taşı',
      submenu: otherWorkspaces.map((ws) => ({
        label: menuText(ws.iconType === 'emoji' ? `${ws.icon} ${ws.name}` : ws.name),
        click: () => actions.moveToWorkspace(ws.id),
      })),
    });
  }

  template.push(
    { type: 'separator' },
    {
      label: 'Sekmeyi Kapat',
      click: actions.close,
    }
  );

  Menu.buildFromTemplate(template).popup();
}

export function showWorkspaceContextMenuPopup(
  ws: Workspace,
  canDelete: boolean,
  actions: {
    edit: () => void;
    sleepWorkspaceTabs: () => void;
    clearPermissions: () => void;
    clearSession: () => void;
    deleteWorkspace: () => void;
  }
): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: menuText('Alan & Tema Stüdyosu'),
      click: actions.edit,
    },
    {
      label: 'Bu Alandaki Pasif Sekmeleri Uyut',
      click: actions.sleepWorkspaceTabs,
    },
    {
      label: 'Site İzinlerini Sıfırla',
      click: actions.clearPermissions,
    },
    {
      label: ws.isolated
        ? 'Bu Alanın Çerez ve Oturumunu Temizle...'
        : 'Ortak Oturum Çerezlerini Temizle...',
      click: actions.clearSession,
    },
  ];

  if (canDelete) {
    template.push(
      { type: 'separator' },
      {
        label: ws.ephemeral
          ? 'Gizli Alanı Kapat...'
          : 'Alanı Sil (Önce Otomatik Yedeklenir)...',
        click: actions.deleteWorkspace,
      }
    );
  }

  Menu.buildFromTemplate(template).popup();
}

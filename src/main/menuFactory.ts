import {
  clipboard,
  Menu,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron';
import { DEFAULT_UI_LANGUAGE, t } from '../shared/i18n';
import type { PasswordAccountOption, Tab, TabFolder, UiLanguage, Workspace } from '../shared/types';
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
  downloadImage: (url: string) => void = (url) => wc.downloadURL(url),
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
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
        label: menuText(t(lang, 'menu.page.addToDictionary', { word: params.misspelledWord })),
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
        label: t(lang, 'menu.page.openLinkNewTab'),
        click: () => openUrlInTab(safeHttp, false),
      });
      items.push({
        label: t(lang, 'menu.page.copyLink'),
        click: () => clipboard.writeText(safeHttp),
      });
      items.push({ type: 'separator' });
    } else if (isAllowedExternalScheme(params.linkURL)) {
      items.push({
        label: t(lang, 'menu.page.openExternal'),
        click: () => openExternalUrl(params.linkURL),
      });
      items.push({
        label: t(lang, 'menu.page.copyAddress'),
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
        label: t(lang, 'menu.page.openImageNewTab'),
        click: () => openUrlInTab(safeImg, true),
      });
      items.push({
        label: t(lang, 'menu.page.saveImage'),
        click: () => downloadImage(safeImg),
      });
      items.push({
        label: t(lang, 'menu.page.copyImageAddress'),
        click: () => clipboard.writeText(safeImg),
      });
      items.push({ type: 'separator' });
    }
  }

  // 4. Saved logins & password generator (top-frame editable fields only)
  if (savedAccounts.length > 0 || generatePassword) {
    if (savedAccounts.length > 0) {
      items.push({
        label: t(lang, 'menu.page.fillSavedPassword'),
        submenu: savedAccounts.map(({ id, username, origin, isSubdomain }) => {
          const base = username || t(lang, 'common.noUsername');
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
        label: menuText(t(lang, 'menu.page.generatePassword')),
        click: () => generatePassword(),
      });
    }
    items.push({ type: 'separator' });
  }

  // 5. Editing actions (Cut / Copy / Paste / Select All)
  if (params.isEditable) {
    items.push(
      { label: t(lang, 'menu.page.cut'), enabled: params.editFlags.canCut, click: () => wc.cut() },
      { label: t(lang, 'menu.page.copy'), enabled: params.editFlags.canCopy, click: () => wc.copy() },
      { label: t(lang, 'menu.page.paste'), enabled: params.editFlags.canPaste, click: () => wc.paste() },
      { label: t(lang, 'menu.page.selectAll'), enabled: params.editFlags.canSelectAll, click: () => wc.selectAll() },
      { type: 'separator' }
    );
  } else if (params.selectionText) {
    items.push(
      { label: t(lang, 'menu.page.copy'), click: () => wc.copy() },
      { type: 'separator' }
    );
  }

  // 6. Navigation & DevTools
  items.push(
    {
      label: t(lang, 'menu.page.back'),
      enabled: wc.navigationHistory.canGoBack(),
      click: () => wc.navigationHistory.goBack(),
    },
    {
      label: t(lang, 'menu.page.forward'),
      enabled: wc.navigationHistory.canGoForward(),
      click: () => wc.navigationHistory.goForward(),
    },
    { label: t(lang, 'menu.page.reload'), click: () => wc.reload() },
    { label: t(lang, 'menu.page.print'), click: () => wc.print({ silent: false, printBackground: true }) },
    { type: 'separator' },
    { label: t(lang, 'menu.page.inspect'), click: () => wc.inspectElement(params.x, params.y) }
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
  },
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: t(lang, inSplitView ? 'menu.tab.closeSplit' : 'menu.tab.openSplit'),
      click: actions.toggleSplit,
    },
    { type: 'separator' },
    {
      label: t(lang, tab.essential ? 'menu.tab.removeEssential' : 'menu.tab.addEssential'),
      click: actions.toggleEssential,
    },
  ];

  if (!tab.essential) {
    template.push({
      label: t(lang, tab.pinned ? 'menu.tab.unpin' : 'menu.tab.pin'),
      click: actions.togglePin,
    });
  }

  template.push(
    {
      label: t(lang, 'menu.tab.duplicate'),
      click: actions.duplicate,
    },
    {
      label: t(lang, tab.muted ? 'menu.tab.unmute' : 'menu.tab.mute'),
      click: actions.toggleMute,
    }
  );

  if (tab.url) {
    if (isAwake) {
      template.push({
        label: t(lang, 'menu.tab.sleep'),
        click: actions.sleep,
      });
    } else {
      template.push({
        label: t(lang, 'menu.tab.wake'),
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
        { label: t(lang, 'menu.tab.removeFromFolder'), click: () => actions.setFolder(null) }
      );
    }
    template.push({ type: 'separator' }, { label: t(lang, 'menu.tab.moveToFolder'), submenu: folderItems });
  }

  if (!tab.essential && otherWorkspaces.length > 0) {
    template.push({ type: 'separator' });
    template.push({
      label: t(lang, 'menu.tab.moveToWorkspace'),
      submenu: otherWorkspaces.map((ws) => ({
        label: menuText(ws.iconType === 'emoji' ? `${ws.icon} ${ws.name}` : ws.name),
        click: () => actions.moveToWorkspace(ws.id),
      })),
    });
  }

  template.push(
    { type: 'separator' },
    {
      label: t(lang, 'menu.tab.close'),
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
  },
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: menuText(t(lang, 'menu.ws.editStudio')),
      click: actions.edit,
    },
    {
      label: t(lang, 'menu.ws.sleepInactive'),
      click: actions.sleepWorkspaceTabs,
    },
    {
      label: t(lang, 'menu.ws.resetPermissions'),
      click: actions.clearPermissions,
    },
    {
      label: menuText(
        t(lang, ws.isolated ? 'menu.ws.clearIsolatedSession' : 'menu.ws.clearSharedSession')
      ),
      click: actions.clearSession,
    },
  ];

  if (canDelete) {
    template.push(
      { type: 'separator' },
      {
        label: t(lang, ws.ephemeral ? 'menu.ws.closePrivate' : 'menu.ws.delete'),
        click: actions.deleteWorkspace,
      }
    );
  }

  Menu.buildFromTemplate(template).popup();
}

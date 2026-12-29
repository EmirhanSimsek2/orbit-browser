import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Columns2,
  Copy,
  EyeOff,
  Globe,
  Lock,
  Minus,
  Moon,
  PanelLeft,
  RotateCw,
  Settings,
  Square,
  X,
} from 'lucide-react';
import { DEFAULT_UI_LANGUAGE, t as translate, type MessageKey } from '../shared/i18n';
import type {
  AuthPromptRequest,
  ScreenShareRequest,
  BookmarkItem,
  BrowserState,
  FindResultState,
  MemoryStats,
  Tab,
  Workspace,
  WorkspaceAppearance,
} from '../shared/types';
import { MAX_SPLIT_RATIO, MIN_SPLIT_RATIO, resolveActiveSplitPair } from '../shared/splitView';
import { useOptimisticNumber, useStableCallback } from './hooks';
import { I18nProvider } from './i18n';
import { ipcErrorText, unhandledIpcToastText, type IpcRejectionState } from './ipcError';
import { describeTabError } from './netErrors';
import { shareState } from './stateSharing';
import { applyWorkspaceAppearanceToRoot } from './themeDom';
import { ScreenShareDialog } from './components/ScreenShareDialog';
import { AuthDialog, visibleAuthRequests } from './components/AuthDialog';
import { ErrorScreen } from './components/ErrorScreen';
import { Sidebar, SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH } from './components/Sidebar';
import { DownloadStripPill, useDownloadIndicator } from './components/DownloadIndicator';
import { MediaAccessButton } from './components/TabRow';
import { TopNotices } from './components/TopNotices';
import { NewTabPage } from './components/NewTabPage';
import { WorkspaceModal } from './components/WorkspaceModal';
import { SettingsPage, type SettingsSectionId } from './components/settings/SettingsPage';
import { hostLabel, passwordImportText } from './labels';
import { CommandOmnibar, type PaletteCommand } from './components/CommandOmnibar';

export const App: React.FC = () => {
  const [state, setState] = useState<BrowserState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>([]);
  const [memory, setMemory] = useState<MemoryStats | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const sidebarWidth = useOptimisticNumber();
  const [autoHideRevealed, setAutoHideRevealed] = useState(false);
  const splitRatio = useOptimisticNumber();
  const [previewAppearance, setPreviewAppearance] = useState<WorkspaceAppearance | null>(null);
  const [wsModal, setWsModal] = useState<{ mode: 'create' | 'edit'; workspace?: Workspace } | null>(
    null
  );
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId | null>(null);
  const settingsOpen = settingsSection !== null;
  const [omnibar, setOmnibar] = useState<{
    open: boolean;
    mode: 'navigate' | 'new-tab';
    initial: string;
    seq: number; // remounts the omnibar when it is reopened with other content
  }>({
    open: false,
    mode: 'navigate',
    initial: '',
    seq: 0,
  });
  const [pageBackdrop, setPageBackdrop] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findFocusSeq, setFindFocusSeq] = useState(0);
  const [findQuery, setFindQuery] = useState('');
  const [findResult, setFindResult] = useState<FindResultState | null>(null);
  const [folderCreateTrigger, setFolderCreateTrigger] = useState(0);
  const [drawerCommand, setDrawerCommand] = useState<{
    target: 'history' | 'downloads' | 'bookmarks';
    mode?: 'toggle' | 'open';
    seq: number;
  } | null>(null);
  const [downloadsDrawerOpen, setDownloadsDrawerOpen] = useState(false);
  const downloadIndicator = useDownloadIndicator(state?.downloads, downloadsDrawerOpen);
  const [authQueue, setAuthQueue] = useState<AuthPromptRequest[]>([]);
  const visibleAuth = visibleAuthRequests(authQueue, state);
  // Typing in the omnibar must never leak into a sign-in form, so the prompt waits until it closes
  const authRequest = omnibar.open ? null : (visibleAuth[0] ?? null);

  const [shareRequest, setShareRequest] = useState<ScreenShareRequest | null>(null);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const sidebarHostRef = useRef<HTMLDivElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const autoHideTimerRef = useRef<number | null>(null);
  const boundsRafRef = useRef<number | null>(null);
  const stateRef = useRef<BrowserState | null>(null);
  stateRef.current = state;
  const anyOverlayOpenRef = useRef(false);
  /** Set by palette commands that open a sidebar field: closing the palette must not focus the page. */
  const keepShellFocusRef = useRef(false);
  const findOpenRef = useRef(false);
  findOpenRef.current = findOpen;

  const lang = state?.settings.language ?? DEFAULT_UI_LANGUAGE;
  const t = useCallback(
    (key: MessageKey, params?: Record<string, string | number>) => translate(lang, key, params),
    [lang]
  );

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // Surface unhandled Electron IPC failures as a toast without wrapping every fire-and-forget call
  useEffect(() => {
    let last: IpcRejectionState | null = null;
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      const currentLang = stateRef.current?.settings.language ?? DEFAULT_UI_LANGUAGE;
      const decision = unhandledIpcToastText(event.reason, last, Date.now(), currentLang);
      if (!decision) return;
      last = decision.next;
      event.preventDefault();
      showToast(decision.text);
    };
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    return () => window.removeEventListener('unhandledrejection', onUnhandledRejection);
  }, [showToast]);

  // P0: Prevent external drag-and-drop from navigating the privileged Orbit UI window
  useEffect(() => {
    const preventExternalDrop = (e: DragEvent) => {
      const types = Array.from(e.dataTransfer?.types ?? []);
      if (types.includes('text/x-orbit-tab') || types.includes('text/x-orbit-workspace')) return;
      e.preventDefault();
    };
    window.addEventListener('dragover', preventExternalDrop);
    window.addEventListener('drop', preventExternalDrop);
    return () => {
      window.removeEventListener('dragover', preventExternalDrop);
      window.removeEventListener('drop', preventExternalDrop);
    };
  }, []);

  // Overlays open at once so their field has focus before the next key arrives; the backdrop follows (see below)
  const openOmnibarWith = useStableCallback(
    (initial: string, mode: 'navigate' | 'new-tab' = 'navigate') => {
      if (wsModal || settingsOpen || authRequest || shareRequest) return;
      setOmnibar((prev) =>
        prev.open && prev.mode === mode && prev.initial === initial
          ? prev
          : { open: true, mode, initial, seq: prev.seq + 1 }
      );
    }
  );

  const closeOmnibar = useCallback(() => {
    setOmnibar((prev) => ({ ...prev, open: false }));
  }, []);

  const openWsModal = useCallback((mode: 'create' | 'edit', workspace?: Workspace) => {
    setWsModal({ mode, workspace });
  }, []);

  const openSettings = useCallback((section: SettingsSectionId) => setSettingsSection(section), []);
  const handleOpenSettings = useCallback(() => setSettingsSection('appearance'), []);

  const cancelAutoHideClose = useCallback(() => {
    if (autoHideTimerRef.current) window.clearTimeout(autoHideTimerRef.current);
    autoHideTimerRef.current = null;
  }, []);

  /** Makes the full sidebar visible, whether it is collapsed or auto-hidden. */
  const revealSidebar = useCallback(() => {
    const settings = stateRef.current?.settings;
    if (settings?.sidebarCollapsed) void window.orbit.updateSettings({ sidebarCollapsed: false });
    if (settings?.sidebarAutoHide) {
      cancelAutoHideClose();
      setAutoHideRevealed(true);
    }
  }, [cancelAutoHideClose]);

  const openFind = useCallback(() => {
    if (anyOverlayOpenRef.current) keepShellFocusRef.current = true;
    revealSidebar();
    setFindOpen(true);
    setFindFocusSeq((n) => n + 1);
  }, [revealSidebar]);

  const openDrawer = useCallback(
    (target: 'history' | 'downloads' | 'bookmarks', mode: 'toggle' | 'open' = 'toggle') => {
      revealSidebar();
      setDrawerCommand((prev) => ({ target, mode, seq: (prev?.seq ?? 0) + 1 }));
    },
    [revealSidebar]
  );

  const handleStripDownloadsClick = useCallback(() => {
    const settings = stateRef.current?.settings;
    const sidebarHidden = Boolean(
      settings?.sidebarCollapsed || (settings?.sidebarAutoHide && !autoHideRevealed)
    );
    openDrawer('downloads', sidebarHidden ? 'open' : 'toggle');
  }, [autoHideRevealed, openDrawer]);

  const handleShortcut = useStableCallback((action: string) => {
    const cur = stateRef.current;
    if (action === 'focus-address') {
      const ws = cur?.workspaces.find((w) => w.id === cur.activeWorkspaceId);
      const tab = cur?.tabs.find((t) => t.id === ws?.activeTabId);
      openOmnibarWith(tab?.url || '', 'navigate');
      return;
    }
    if (action === 'open-new-tab-omnibar') return openOmnibarWith('', 'new-tab');
    if (action === 'open-command-palette') return openOmnibarWith('> ', 'navigate');

    // The rest would work behind the open overlay, where the user cannot see it
    if (anyOverlayOpenRef.current) return;
    if (action === 'open-find') openFind();
    else if (action === 'open-history') openDrawer('history');
    else if (action === 'open-downloads') openDrawer('downloads');
    else if (action === 'open-bookmarks') openDrawer('bookmarks');
    else if (action.startsWith('edit-workspace:')) {
      const id = action.slice('edit-workspace:'.length);
      const target = cur?.workspaces.find((w) => w.id === id);
      if (target) openWsModal('edit', target);
    }
  });

  const loadState = useCallback(() => {
    setLoadError(null);
    window.orbit
      .getState()
      .then((s) => setState((prev) => prev ?? s)) // a broadcast may have arrived first
      .catch((err) => {
        const currentLang = stateRef.current?.settings.language ?? DEFAULT_UI_LANGUAGE;
        setLoadError(ipcErrorText(translate(currentLang, 'ipc.stateLoadFailed'), err));
      });
  }, []);

  // Subscribe to main process events ONCE
  useEffect(() => {
    loadState();
    void window.orbit
      .isWindowMaximized()
      .then((m) => setIsMaximized(m))
      .catch(() => undefined);

    let bookmarksPushed = false;
    const unsubBookmarks = window.orbit.onBookmarksChanged((list) => {
      bookmarksPushed = true;
      setBookmarks(list);
    });
    window.orbit
      .getBookmarks()
      .then((list) => {
        if (!bookmarksPushed) setBookmarks(list);
      })
      .catch(() => {
        const currentLang = stateRef.current?.settings.language ?? DEFAULT_UI_LANGUAGE;
        showToast(translate(currentLang, 'ipc.bookmarksLoadFailed'));
      });

    const unsubState = window.orbit.onStateChanged((next) => setState((prev) => shareState(prev, next)));
    const unsubMax = window.orbit.onWindowMaximizedChanged((m) => setIsMaximized(m));
    const unsubToast = window.orbit.onToast((msg) => showToast(msg));
    const unsubFind = window.orbit.onFindResult((res) => setFindResult(res));
    const unsubAuth = window.orbit.onAuthRequired((req) => setAuthQueue((prev) => [...prev, req]));
    const unsubShare = window.orbit.onScreenShareRequested(setShareRequest);
    const unsubShareCancelled = window.orbit.onScreenShareCancelled((requestId) => {
      setShareRequest((prev) => (prev?.requestId === requestId ? null : prev));
    });
    const unsubAuthCancelled = window.orbit.onAuthCancelled((requestId) => {
      setAuthQueue((prev) => prev.filter((r) => r.requestId !== requestId));
    });
    const unsubShortcut = window.orbit.onShortcutAction(handleShortcut);

    return () => {
      unsubState();
      unsubBookmarks();
      unsubMax();
      unsubToast();
      unsubFind();
      unsubShare();
      unsubShareCancelled();
      unsubAuth();
      unsubAuthCancelled();
      unsubShortcut();
    };
  }, [showToast, loadState, handleShortcut]);

  // Poll memory stats only while window is visible
  useEffect(() => {
    const fetchStats = () => {
      if (document.hidden) return;
      void window.orbit
        .getMemoryStats()
        .then((m) =>
          setMemory((prev) =>
            prev && prev.approxMemoryMB === m.approxMemoryMB && prev.awakeTabs === m.awakeTabs ? prev : m
          )
        )
        .catch(() => undefined);
    };
    fetchStats();
    const timer = window.setInterval(fetchStats, 5000);
    document.addEventListener('visibilitychange', fetchStats);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', fetchStats);
    };
  }, []);

  const showLoadError = Boolean(loadError && !state);
  const anyOverlayOpen = Boolean(
    wsModal || settingsOpen || omnibar.open || authRequest || shareRequest || showLoadError
  );
  anyOverlayOpenRef.current = anyOverlayOpen;
  // Before paint, so no shortcut or page can slip in between the overlay and main hearing of it
  useLayoutEffect(() => {
    if (!anyOverlayOpen) {
      void window.orbit.setOverlayOpen(false, keepShellFocusRef.current);
      keepShellFocusRef.current = false;
      setPageBackdrop(null);
      return;
    }
    // Capture first: main locks the keyboard at once but keeps the page attached until the screenshot is taken
    let closed = false;
    void window.orbit
      .captureActivePage()
      .catch(() => null)
      .then((snap) => {
        if (!closed) setPageBackdrop(snap);
      });
    void window.orbit.setOverlayOpen(true);
    return () => {
      closed = true;
    };
  }, [anyOverlayOpen]);

  const resolveAuth = useCallback(
    (requestId: string, credentials: { username: string; password: string } | null) => {
      setAuthQueue((prev) => prev.filter((r) => r.requestId !== requestId));
      void window.orbit.respondAuth(requestId, credentials);
    },
    []
  );

  const syncViewportBounds = useCallback(() => {
    if (boundsRafRef.current !== null) return;
    boundsRafRef.current = window.requestAnimationFrame(() => {
      boundsRafRef.current = null;
      const el = viewportRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      void window.orbit.setViewportBounds({
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
    });
  }, []);

  // Stable ResizeObserver — glides WebContentsView smoothly during Auto-Hide slide animation
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => syncViewportBounds());
    ro.observe(el);
    window.addEventListener('resize', syncViewportBounds);
    syncViewportBounds();
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', syncViewportBounds);
      if (boundsRafRef.current !== null) {
        window.cancelAnimationFrame(boundsRafRef.current);
        boundsRafRef.current = null;
      }
    };
  }, [syncViewportBounds, Boolean(state)]);

  const activeWorkspace = useMemo(() => {
    if (!state) return null;
    return (
      state.workspaces.find((w) => w.id === state.activeWorkspaceId) || state.workspaces[0] || null
    );
  }, [state]);

  const activeTab = useMemo(() => {
    if (!state || !activeWorkspace) return null;
    return state.tabs.find((t) => t.id === activeWorkspace.activeTabId) || null;
  }, [state, activeWorkspace]);

  const activeSplitPair = useMemo(() => {
    const pair = state && activeWorkspace && resolveActiveSplitPair(activeWorkspace, state.tabs);
    return pair && { ...pair, ratio: splitRatio.local ?? pair.ratio };
  }, [state, activeWorkspace, splitRatio.local]);

  const revealAutoHideSidebar = () => {
    cancelAutoHideClose();
    setAutoHideRevealed(true);
  };

  const scheduleAutoHideClose = () => {
    if (!state?.settings.sidebarAutoHide || findOpenRef.current) return; // the find bar lives in the sidebar
    cancelAutoHideClose();
    autoHideTimerRef.current = window.setTimeout(() => {
      if (!findOpenRef.current) setAutoHideRevealed(false);
    }, 220);
  };

  const closeFind = useStableCallback((tabId?: string) => {
    findOpenRef.current = false;
    setFindOpen(false);
    setFindQuery('');
    setFindResult(null);
    void window.orbit.stopFindInPage(tabId);
    if (!sidebarHostRef.current?.matches(':hover')) scheduleAutoHideClose();
  });

  // Close the find bar when switching tabs; the highlight to clear is in the tab that was left
  const findTabIdRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = findTabIdRef.current;
    findTabIdRef.current = activeTab?.id ?? null;
    if (previous && previous !== activeTab?.id && findOpenRef.current) closeFind(previous);
  }, [activeTab?.id, closeFind]);

  // Apply Ritim palette + mode + optional Theme Studio
  const effectiveAppearance = previewAppearance ?? activeWorkspace?.appearance ?? null;
  useEffect(() => {
    if (!effectiveAppearance) return;
    const apply = () => applyWorkspaceAppearanceToRoot(effectiveAppearance);
    apply();
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [effectiveAppearance]);

  const resizeSidebarTo = useStableCallback((width: number) => {
    const next = Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)));
    sidebarWidth.commit(next, window.orbit.updateSettings({ sidebarWidth: next }));
  });

  const handleStartResize = useStableCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidth.local ?? state?.settings.sidebarWidth ?? 248;
    let latestWidth = startWidth;

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', cleanup);
      window.removeEventListener('blur', cleanup);
      resizeSidebarTo(latestWidth);
    };

    const onMove = (ev: MouseEvent) => {
      latestWidth = Math.min(
        SIDEBAR_MAX_WIDTH,
        Math.max(SIDEBAR_MIN_WIDTH, startWidth + (ev.clientX - startX))
      );
      sidebarWidth.preview(latestWidth);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', cleanup);
    window.addEventListener('blur', cleanup);
  });

  const resizeSplitTo = (ratio: number) => {
    const next = Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio));
    splitRatio.commit(next, window.orbit.setSplitRatio(next));
  };

  const handleStartSplitResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const vp = viewportRef.current;
    if (!vp) return;
    const rect = vp.getBoundingClientRect();
    let latestRatio = activeSplitPair?.ratio ?? 0.5;
    let rafId: number | null = null;

    const cleanup = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', cleanup);
      window.removeEventListener('blur', cleanup);
      resizeSplitTo(latestRatio);
    };

    const onMove = (ev: MouseEvent) => {
      if (rect.width <= 0) return;
      latestRatio = Math.min(
        MAX_SPLIT_RATIO,
        Math.max(MIN_SPLIT_RATIO, (ev.clientX - rect.left) / rect.width)
      );
      splitRatio.preview(latestRatio);
      if (rafId === null) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          void window.orbit.setSplitRatio(latestRatio);
        });
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', cleanup);
    window.addEventListener('blur', cleanup);
  };

  const handleSleepInactive = useCallback(async () => {
    const count = await window.orbit.sleepInactiveTabs();
    const stats = await window.orbit.getMemoryStats();
    setMemory(stats);
    const currentLang = stateRef.current?.settings.language ?? DEFAULT_UI_LANGUAGE;
    showToast(
      count > 0
        ? translate(currentLang, 'app.tabsSleptToast', { count })
        : translate(currentLang, 'app.noTabsToSleepToast')
    );
  }, [showToast]);

  const handleToggleAdblockForCurrentSite = useStableCallback(async () => {
    if (!state) return;
    if (!state.settings.adBlockerEnabled) {
      await window.orbit.updateSettings({ adBlockerEnabled: true });
      showToast(t('app.adblockEnabledToast'));
      return;
    }
    if (activeTab?.url) {
      try {
        const host = new URL(activeTab.url).hostname.toLowerCase();
        const paused = await window.orbit.toggleAdblockSite(host);
        showToast(
          paused
            ? t('app.adblockPausedSiteToast', { host })
            : t('app.adblockResumedSiteToast', { host })
        );
        return;
      } catch {
        // fallback to global
      }
    }
    await window.orbit.updateSettings({ adBlockerEnabled: false });
    showToast(t('app.adblockDisabledToast'));
  });

  const handleToggleSplit = useCallback(() => {
    if (!activeTab) return;
    if (activeSplitPair) {
      void window.orbit.closeSplitView(activeTab.id);
    } else {
      void window.orbit.openSplitView(activeTab.id);
    }
  }, [activeTab, activeSplitPair]);

  // Dynamic Command Palette actions (`Ctrl+K` or `>` inside Omnibar)
  const paletteCommands: PaletteCommand[] = useMemo(() => {
    if (!omnibar.open || !state || !activeWorkspace) return [];
    const list: PaletteCommand[] = [
      {
        id: 'cmd-new-tab',
        label: t('cmd.newTab'),
        hint: 'Ctrl+T',
        keywords: t('cmd.newTabKw'),
        run: () => {
          if (activeTab?.url) {
            openOmnibarWith('', 'new-tab');
          } else {
            void window.orbit.createTab(activeWorkspace.id, '', true);
          }
        },
      },
      {
        id: 'cmd-split',
        label: t(activeSplitPair ? 'cmd.closeSplit' : 'cmd.openSplit'),
        keywords: t('cmd.splitKw'),
        run: handleToggleSplit,
      },
      ...(activeSplitPair
        ? [
            {
              id: 'cmd-swap-split',
              label: t('cmd.swapSplit'),
              keywords: t('cmd.swapSplitKw'),
              run: () => void window.orbit.swapSplitPanes(),
            },
          ]
        : []),
      {
        id: 'cmd-theme',
        label: t('cmd.theme'),
        keywords: t('cmd.themeKw'),
        run: () => openWsModal('edit', activeWorkspace),
      },
      {
        id: 'cmd-new-ws',
        label: t('cmd.newWs'),
        keywords: t('cmd.newWsKw'),
        run: () => openWsModal('create'),
      },
      {
        id: 'cmd-new-ephemeral-ws',
        label: t('cmd.newPrivateWs'),
        hint: 'Ctrl+Shift+N',
        keywords: t('cmd.newPrivateWsKw'),
        run: async () => {
          await window.orbit.createEphemeralWorkspace();
          showToast(t('app.privateWsToast'));
        },
      },
      ...(activeTab?.url
        ? [
            {
              id: 'cmd-bookmark',
              label: t('cmd.bookmark'),
              hint: 'Ctrl+D',
              keywords: t('cmd.bookmarkKw'),
              run: () => void window.orbit.toggleBookmark(),
            },
          ]
        : []),
      {
        id: 'cmd-open-bookmarks',
        label: t('cmd.openBookmarks'),
        hint: 'Ctrl+Shift+O',
        keywords: t('cmd.openBookmarksKw'),
        run: () => openDrawer('bookmarks'),
      },
      {
        id: 'cmd-new-folder',
        label: t('cmd.newFolder'),
        keywords: t('cmd.newFolderKw'),
        run: () => {
          keepShellFocusRef.current = true;
          revealSidebar();
          setFolderCreateTrigger((n) => n + 1);
        },
      },
      ...(activeTab
        ? [
            {
              id: 'cmd-essential',
              label: t(activeTab.essential ? 'cmd.removeEssential' : 'cmd.addEssential'),
              keywords: t('cmd.essentialKw'),
              run: () => void window.orbit.toggleEssentialTab(activeTab.id),
            },
          ]
        : []),
      {
        id: 'cmd-autohide',
        label: t(state.settings.sidebarAutoHide ? 'cmd.autohideOff' : 'cmd.autohideOn'),
        keywords: t('cmd.autohideKw'),
        run: () =>
          void window.orbit.updateSettings({
            sidebarAutoHide: !state.settings.sidebarAutoHide,
          }),
      },
      {
        id: 'cmd-collapse',
        label: t('cmd.collapse'),
        hint: 'Alt+S',
        keywords: t('cmd.collapseKw'),
        run: () =>
          void window.orbit.updateSettings({
            sidebarCollapsed: !state.settings.sidebarCollapsed,
          }),
      },
      {
        id: 'cmd-sleep',
        label: t('cmd.sleep'),
        keywords: t('cmd.sleepKw'),
        run: () => void handleSleepInactive(),
      },
      {
        id: 'cmd-snapshot',
        label: t('cmd.snapshot'),
        keywords: t('cmd.snapshotKw'),
        run: async () => {
          const snap = await window.orbit.createSnapshot('manual');
          showToast(t(snap ? 'app.snapshotCreatedToast' : 'app.snapshotFailedToast'));
        },
      },
      {
        id: 'cmd-settings',
        label: t('cmd.settings'),
        keywords: t('cmd.settingsKw'),
        run: () => openSettings('appearance'),
      },
      {
        id: 'cmd-backups',
        label: t('cmd.backups'),
        keywords: t('cmd.backupsKw'),
        run: () => openSettings('backup'),
      },
      {
        id: 'cmd-shortcuts',
        label: t('cmd.shortcuts'),
        keywords: t('cmd.shortcutsKw'),
        run: () => openSettings('shortcuts'),
      },
      {
        id: 'cmd-passwords',
        label: t('cmd.passwords'),
        keywords: t('cmd.passwordsKw'),
        run: () => openSettings('passwords'),
      },
      {
        id: 'cmd-passwords-import',
        label: t('cmd.passwordsImport'),
        keywords: t('cmd.passwordsImportKw'),
        run: async () => {
          const res = await window.orbit.importPasswords();
          if (res.ok) showToast(passwordImportText(res, lang));
          else if (res.error) showToast(res.error);
        },
      },
      {
        id: 'cmd-password-generate',
        label: t('cmd.passwordGenerate'),
        keywords: t('cmd.passwordGenerateKw'),
        run: async () => {
          if (await window.orbit.generateAndCopyPassword()) {
            showToast(t('app.pwGeneratedCopiedToast'));
          }
        },
      },
      ...(state.activeTabPasswordCount > 0
        ? [
            {
              id: 'cmd-password-fill-active',
              label: t('cmd.passwordFillActive', { count: state.activeTabPasswordCount }),
              keywords: t('cmd.passwordFillKw'),
              run: () => void window.orbit.showActiveTabPasswords(),
            },
          ]
        : []),
      {
        id: 'cmd-find',
        label: t('cmd.find'),
        hint: 'Ctrl+F',
        keywords: t('cmd.findKw'),
        run: openFind,
      },
      ...(activeTab?.url
        ? [
            {
              id: 'cmd-print',
              label: t('cmd.print'),
              hint: 'Ctrl+P',
              keywords: t('cmd.printKw'),
              run: () => void window.orbit.print(activeTab.id),
            },
          ]
        : []),
      ...state.workspaces
        .map((w, idx) => ({ w, idx }))
        .filter(({ w }) => w.id !== activeWorkspace.id)
        .map(({ w, idx }) => ({
          id: `cmd-ws-${w.id}`,
          label: t('cmd.switchWs', { name: w.name }),
          hint: `Alt+${idx + 1}`,
          keywords: t('cmd.switchWsKw', { name: w.name }),
          run: () => void window.orbit.switchWorkspace(w.id),
        })),
    ];
    return list;
  }, [
    omnibar.open,
    state,
    activeWorkspace,
    activeTab,
    activeSplitPair,
    handleToggleSplit,
    handleSleepInactive,
    openWsModal,
    openSettings,
    openOmnibarWith,
    openFind,
    openDrawer,
    revealSidebar,
    showToast,
    lang,
    t,
  ]);

  // Stable identities, so the memoised Sidebar only re-renders when its data changes
  const handleOpenAddress = useStableCallback(() => openOmnibarWith(activeTab?.url || '', 'navigate'));
  const handleRequestNewTab = useStableCallback(() => {
    if (activeTab?.url) openOmnibarWith('', 'new-tab');
    else void window.orbit.createTab(activeWorkspace?.id, '', true);
  });
  const handleFindQueryChange = useStableCallback((q: string) => {
    setFindQuery(q);
    if (!q) setFindResult(null);
    void window.orbit.findInPage(q, true, true);
  });
  const handleFindStep = useStableCallback((forward: boolean) => {
    if (findQuery) void window.orbit.findInPage(findQuery, forward, false);
  });
  const handleCloseFind = useStableCallback(() => closeFind());
  const handleSelectWorkspace = useStableCallback((id: string) => void window.orbit.switchWorkspace(id));
  const handleOpenNewWorkspace = useStableCallback(() => openWsModal('create'));
  const handleEditWorkspace = useStableCallback((ws: Workspace) => openWsModal('edit', ws));

  if (showLoadError) {
    return (
      <I18nProvider lang={lang}>
        <ErrorScreen
          title={t('errorScreen.loadTitle')}
          text={t('errorScreen.loadText')}
          detail={loadError ?? undefined}
          retryLabel={t('errorScreen.retry')}
          onRetry={loadState}
        />
      </I18nProvider>
    );
  }

  if (!state || !activeWorkspace) {
    return <div className="app-shell" />;
  }

  const renderNonWebTabSurface = (tab: Tab) => {
    if (!tab.url) {
      return (
        <NewTabPage
          key={tab.id}
          workspace={activeWorkspace}
          onNavigate={(input) => void window.orbit.navigate(input, tab.id)}
          onActivateTab={(tabId) => void window.orbit.activateTab(tabId)}
          onEditWorkspace={() => openWsModal('edit', activeWorkspace)}
          onUpdateShortcuts={async (shortcuts) => {
            await window.orbit.updateWorkspace({ id: activeWorkspace.id, shortcuts });
          }}
        />
      );
    }
    if (tab.error) {
      const { text, code } = describeTabError(tab.error, lang);
      return (
        <div className="status-canvas">
          <div className="status-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <AlertTriangle size={20} style={{ color: 'var(--danger-text)' }} />
              <h2>{t(tab.error.kind === 'crashed' ? 'errorScreen.tabCrashed' : 'errorScreen.pageUnreachable')}</h2>
            </div>
            <p>{text}</p>
            <p style={{ fontSize: 'var(--fs-xs)' }}>
              {tab.error.url}
              {code ? ` · ${t('errorScreen.errorCode', { code })}` : ''}
            </p>
            <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
              <button className="btn primary sm" onClick={() => void window.orbit.reload(tab.id)}>
                <RotateCw size={13} /> {t('errorScreen.retry')}
              </button>
              <button className="btn sm" onClick={() => void window.orbit.navigate('', tab.id)}>
                {t('errorScreen.backToNewTab')}
              </button>
            </div>
          </div>
        </div>
      );
    }
    if (tab.explicitlySlept) {
      return (
        <div className="status-canvas">
          <div className="status-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Moon size={20} style={{ color: 'var(--accent)' }} />
              <h2>{t('errorScreen.tabSleeping')}</h2>
            </div>
            <p>{tab.title}</p>
            <p style={{ fontSize: 'var(--fs-xs)' }}>{tab.url}</p>
            <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
              <button className="btn primary sm" onClick={() => void window.orbit.wakeTab(tab.id)}>
                {t('errorScreen.wakeTab')}
              </button>
            </div>
          </div>
        </div>
      );
    }
    return null;
  };

  const effectiveSidebarWidth = sidebarWidth.local ?? state.settings.sidebarWidth;
  const zoomPercent = Math.round((activeTab?.zoomFactor || 1.0) * 100);
  const homeZoomPercent = /^https?:/.test(activeTab?.url ?? '') ? Math.round(state.settings.defaultZoom * 100) : 100;
  const showChrome = !state.isHtmlFullscreen;
  const sidebarHiddenByAutoHide = state.settings.sidebarAutoHide && !autoHideRevealed;
  const showTopDomainPill = state.settings.sidebarCollapsed || sidebarHiddenByAutoHide;
  const activeHostLabel = hostLabel(activeTab?.url);
  // The sidebar toast is blurred behind an open overlay; the strip above it is not
  const toastInStrip = showTopDomainPill || anyOverlayOpen;
  const isHttps = (activeTab?.url || '').startsWith('https://');

  return (
    <I18nProvider lang={lang}>
      <div className={`app-shell ${settingsOpen ? 'is-settings-open' : ''}`}>
        {/* Main keeps the page below this line while it is shown */}
        {!showChrome && state.fullscreenHintHost && (
          <div className="fullscreen-hint" role="status">
            <span className="host">
              <bdi>{state.fullscreenHintHost}</bdi>
            </span>
            <span>{t('app.fullscreenHint')}</span>
          </div>
        )}
        {showChrome && (
          <div className="win-strip">
            <div className="win-strip-left no-drag">
              <button
                className="micro-btn"
                aria-label={t('app.toggleSidebarAria')}
                title={t('app.toggleSidebarTitle')}
                onClick={() => {
                  if (state.settings.sidebarAutoHide) {
                    void window.orbit.updateSettings({ sidebarAutoHide: false, sidebarCollapsed: false });
                  } else {
                    void window.orbit.updateSettings({
                      sidebarCollapsed: !state.settings.sidebarCollapsed,
                    });
                  }
                }}
              >
                <PanelLeft size={14} />
              </button>
              <button
                className={`micro-btn ${state.settings.sidebarAutoHide ? 'is-accent' : ''}`}
                aria-label={t('app.autohideAria')}
                aria-pressed={state.settings.sidebarAutoHide}
                title={t(state.settings.sidebarAutoHide ? 'app.autohideOnTitle' : 'app.autohideOffTitle')}
                onClick={() => {
                  const next = !state.settings.sidebarAutoHide;
                  setAutoHideRevealed(false);
                  void window.orbit.updateSettings({ sidebarAutoHide: next });
                }}
              >
                <EyeOff size={13.5} />
              </button>
              <button
                className="micro-btn"
                aria-label={t('menu.page.back')}
                title={t('app.backTitle')}
                disabled={!activeTab?.canGoBack}
                onClick={() => void window.orbit.goBack(activeTab?.id)}
              >
                <ArrowLeft size={14} />
              </button>
              <button
                className="micro-btn"
                aria-label={t('menu.page.forward')}
                title={t('app.forwardTitle')}
                disabled={!activeTab?.canGoForward}
                onClick={() => void window.orbit.goForward(activeTab?.id)}
              >
                <ArrowRight size={14} />
              </button>
              <button
                className="micro-btn"
                aria-label={t(activeTab?.loading ? 'app.stopAria' : 'app.reloadAria')}
                title={t(activeTab?.loading ? 'app.stopTitle' : 'app.reloadTitle')}
                disabled={!activeTab?.url}
                onClick={() => {
                  if (activeTab?.loading) void window.orbit.stop(activeTab.id);
                  else void window.orbit.reload(activeTab?.id);
                }}
              >
                {activeTab?.loading ? <X size={13.5} /> : <RotateCw size={13} />}
              </button>
              <button
                className={`micro-btn ${activeSplitPair ? 'is-accent' : ''}`}
                aria-label={t(activeSplitPair ? 'app.closeSplitAria' : 'app.openSplitAria')}
                aria-pressed={Boolean(activeSplitPair)}
                title={t(activeSplitPair ? 'app.closeSplitAria' : 'app.splitTitle')}
                onClick={handleToggleSplit}
              >
                <Columns2 size={13.5} />
              </button>
              {activeSplitPair && (
                <button
                  className="micro-btn"
                  aria-label={t('app.swapSplitTitle')}
                  title={t('app.swapSplitTitle')}
                  onClick={() => void window.orbit.swapSplitPanes()}
                >
                  <ArrowLeftRight size={13} />
                </button>
              )}
            </div>

            <div className="win-strip-mid">
              {settingsOpen && !toast && (
                <div className="strip-settings-pill" aria-hidden="true">
                  <Settings size={11.5} />
                  <span>{t('settings.title')}</span>
                </div>
              )}
              {!settingsOpen && showTopDomainPill && !toast && (
                <button
                  type="button"
                  className="strip-domain-pill no-drag"
                  title={t('app.domainPillTitle')}
                  onClick={() => openOmnibarWith(activeTab?.url || '')}
                >
                  {isHttps ? <Lock size={11} /> : <Globe size={11} />}
                  <span>{activeHostLabel || activeWorkspace.name}</span>
                </button>
              )}
              {!settingsOpen && showTopDomainPill && !toast && activeTab && (
                <MediaAccessButton tab={activeTab} className="micro-btn is-accent no-drag" />
              )}
              {toastInStrip && toast && (
                <div className="strip-toast no-drag" role="status" aria-live="polite" title={toast}>
                  {toast}
                </div>
              )}
            </div>

            <div className="win-strip-right no-drag">
              <DownloadStripPill indicator={downloadIndicator} onClick={handleStripDownloadsClick} />
              {activeTab?.url && zoomPercent !== homeZoomPercent && (
                <button
                  className="zoom-pill"
                  aria-label={t('app.zoomAria', { percent: zoomPercent })}
                  title={t('app.zoomTitle')}
                  onClick={() => void window.orbit.setZoom('reset', activeTab.id)}
                >
                  {lang === 'tr' ? `%${zoomPercent}` : `${zoomPercent}%`}
                </button>
              )}
              <button
                className="win-ctrl"
                aria-label={t('app.minAria')}
                title={t('app.minTitle')}
                onClick={() => void window.orbit.windowAction('minimize')}
              >
                <Minus size={14} />
              </button>
              <button
                className="win-ctrl"
                aria-label={t(isMaximized ? 'app.restoreAria' : 'app.maxAria')}
                title={t(isMaximized ? 'app.restoreTitle' : 'app.maxTitle')}
                onClick={() => void window.orbit.windowAction('maximize')}
              >
                {isMaximized ? <Copy size={11.5} /> : <Square size={11.5} />}
              </button>
              <button
                className="win-ctrl close"
                aria-label={t('app.closeAria')}
                title={t('common.close')}
                onClick={() => void window.orbit.windowAction('close')}
              >
                <X size={14} />
              </button>
            </div>
          </div>
        )}

        {showChrome && (state.lastSaveError || state.startupNotice || state.passwordOffers.length > 0) && (
          <TopNotices
            saveError={state.lastSaveError ?? null}
            startupNotice={state.startupNotice ?? null}
            passwordOffers={state.passwordOffers}
            onToast={showToast}
          />
        )}

        <div
          className={`shell-body ${sidebarHiddenByAutoHide ? 'autohide-closed' : ''}`}
          style={!showChrome ? { padding: 0 } : undefined}
        >
          {showChrome && sidebarHiddenByAutoHide && (
            <div
              className="autohide-edge"
              title={t('app.showSidebarTitle')}
              onMouseEnter={revealAutoHideSidebar}
            />
          )}

          {showChrome && (
            <div
              ref={sidebarHostRef}
              inert={sidebarHiddenByAutoHide}
              className={`sidebar-host ${state.settings.sidebarAutoHide ? 'is-autohide' : ''} ${sidebarHiddenByAutoHide ? 'is-hidden' : ''} ${sidebarWidth.local !== null ? 'is-resizing' : ''}`}
              style={{
                width: sidebarHiddenByAutoHide
                  ? 0
                  : state.settings.sidebarCollapsed && !state.settings.sidebarAutoHide
                    ? 58
                    : effectiveSidebarWidth + 8,
              }}
              onMouseEnter={state.settings.sidebarAutoHide ? revealAutoHideSidebar : undefined}
              onMouseLeave={state.settings.sidebarAutoHide ? scheduleAutoHideClose : undefined}
            >
              <Sidebar
                workspaces={state.workspaces}
                activeWorkspace={activeWorkspace}
                activeTab={activeTab}
                folders={state.folders}
                tabs={state.tabs}
                bookmarks={bookmarks}
                width={effectiveSidebarWidth}
                collapsed={state.settings.sidebarCollapsed && !state.settings.sidebarAutoHide}
                adBlockerEnabled={state.settings.adBlockerEnabled}
                adBlockAllowlist={state.settings.adBlockAllowlist}
                activeTabPasswordCount={state.activeTabPasswordCount}
                downloads={state.downloads}
                downloadIndicator={downloadIndicator}
                memory={memory}
                toast={toastInStrip ? null : toast}
                findOpen={findOpen}
                findFocusSeq={findFocusSeq}
                findQuery={findQuery}
                findResult={findResult}
                folderCreateTrigger={folderCreateTrigger}
                drawerCommand={drawerCommand}
                onDownloadsDrawerChange={setDownloadsDrawerOpen}
                onOpenOmnibar={handleOpenAddress}
                onRequestNewTab={handleRequestNewTab}
                onFindQueryChange={handleFindQueryChange}
                onFindStep={handleFindStep}
                onCloseFind={handleCloseFind}
                onSelectWorkspace={handleSelectWorkspace}
                onOpenNewWorkspace={handleOpenNewWorkspace}
                onEditWorkspace={handleEditWorkspace}
                onOpenSettings={handleOpenSettings}
                onSleepInactive={handleSleepInactive}
                onToggleAdblockForCurrentSite={handleToggleAdblockForCurrentSite}
                onStartResize={handleStartResize}
                onResizeTo={resizeSidebarTo}
                onToast={showToast}
              />
            </div>
          )}

          <main className="viewport-frame" ref={viewportRef}>
            {/* Live Webpage Backdrop when Omnibar, Theme Studio, or Settings overlay is open */}
            {anyOverlayOpen && pageBackdrop && (
              <img className="viewport-snapshot" src={pageBackdrop} alt="" />
            )}

            {activeSplitPair ? (
              <>
                <div
                  className="split-pane"
                  style={{ left: 0, width: `calc(${activeSplitPair.ratio * 100}% - 4px)` }}
                  onMouseDown={() => {
                    if (activeTab?.id !== activeSplitPair.left.id) {
                      void window.orbit.activateTab(activeSplitPair.left.id);
                    }
                  }}
                >
                  {renderNonWebTabSurface(activeSplitPair.left)}
                </div>

                <div
                  className="split-divider"
                  style={{ left: `calc(${activeSplitPair.ratio * 100}% - 4px)` }}
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={t('app.splitDividerAria')}
                  aria-valuemin={MIN_SPLIT_RATIO * 100}
                  aria-valuemax={MAX_SPLIT_RATIO * 100}
                  aria-valuenow={Math.round(activeSplitPair.ratio * 100)}
                  tabIndex={0}
                  title={t('app.splitDividerTitle')}
                  onMouseDown={handleStartSplitResize}
                  onKeyDown={(e) => {
                    if (e.altKey || e.ctrlKey) return;
                    if (e.key === 'ArrowLeft') resizeSplitTo(activeSplitPair.ratio - 0.02);
                    else if (e.key === 'ArrowRight') resizeSplitTo(activeSplitPair.ratio + 0.02);
                    else return;
                    e.preventDefault();
                  }}
                />

                <div
                  className="split-pane"
                  style={{
                    left: `calc(${activeSplitPair.ratio * 100}% + 4px)`,
                    width: `calc(${(1 - activeSplitPair.ratio) * 100}% - 4px)`,
                  }}
                  onMouseDown={() => {
                    if (activeTab?.id !== activeSplitPair.right.id) {
                      void window.orbit.activateTab(activeSplitPair.right.id);
                    }
                  }}
                >
                  {renderNonWebTabSurface(activeSplitPair.right)}
                </div>
              </>
            ) : (
              activeTab && renderNonWebTabSurface(activeTab)
            )}
          </main>
        </div>

        {wsModal && (
          <WorkspaceModal
            mode={wsModal.mode}
            workspace={wsModal.workspace}
            canDelete={
              Boolean(wsModal.workspace?.ephemeral) ||
              state.workspaces.filter((w) => !w.ephemeral).length > 1
            }
            themeTemplates={state.themeTemplates}
            onClose={() => setWsModal(null)}
            onPreviewAppearance={setPreviewAppearance}
            onSave={async (data) => {
              if (wsModal.mode === 'create') {
                await window.orbit.createWorkspace(data);
                showToast(t('app.wsCreatedToast', { name: data.name }));
              } else if (wsModal.workspace) {
                // null: the user declined main's warning about switching to the shared session
                const saved = await window.orbit.updateWorkspace({ id: wsModal.workspace.id, ...data });
                if (!saved) return false;
                showToast(t('app.wsSavedToast', { name: data.name }));
              }
              return true;
            }}
            onDelete={window.orbit.deleteWorkspace}
            onClearSession={window.orbit.clearWorkspaceSession}
            onClearPermissions={window.orbit.clearWorkspacePermissions}
            onSaveTemplate={window.orbit.saveThemeTemplate}
            onDeleteTemplate={async (templateId) => {
              await window.orbit.deleteThemeTemplate(templateId);
              showToast(t('app.tplDeletedToast'));
            }}
            onToast={showToast}
          />
        )}

        {settingsSection && (
          <SettingsPage
            settings={state.settings}
            workspaces={state.workspaces}
            activeWorkspace={activeWorkspace}
            memory={memory}
            initialSection={settingsSection}
            onOpenThemeStudio={() => {
              setSettingsSection(null);
              openWsModal('edit', activeWorkspace);
            }}
            onSleepInactive={handleSleepInactive}
            onClose={() => setSettingsSection(null)}
            onToast={showToast}
          />
        )}

        {omnibar.open && (
          <CommandOmnibar
            key={omnibar.seq}
            workspace={activeWorkspace}
            mode={omnibar.mode}
            searchEngine={state.settings.searchEngine}
            initialValue={omnibar.initial}
            commands={paletteCommands}
            onClose={closeOmnibar}
            onNavigate={(input) => void window.orbit.navigate(input, activeTab?.id)}
            onOpenInNewTab={(input) => void window.orbit.createTab(activeWorkspace.id, input, true)}
            onActivateTab={(tabId) => void window.orbit.activateTab(tabId)}
          />
        )}

        {authRequest && (
          <AuthDialog
            key={authRequest.requestId}
            request={authRequest}
            waiting={visibleAuth.length - 1}
            onResolve={(credentials) => resolveAuth(authRequest.requestId, credentials)}
          />
        )}

        {shareRequest && (
          <ScreenShareDialog
            key={shareRequest.requestId}
            request={shareRequest}
            onResolve={(answer) => {
              setShareRequest(null);
              void window.orbit.respondScreenShare(shareRequest.requestId, answer);
            }}
          />
        )}
      </div>
    </I18nProvider>
  );
};

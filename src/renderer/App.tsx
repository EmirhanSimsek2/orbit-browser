import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  Square,
  X,
} from 'lucide-react';
import type {
  AuthPromptRequest,
  BrowserState,
  FindResultState,
  MemoryStats,
  Tab,
  Workspace,
  WorkspaceAppearance,
} from '../shared/types';
import { applyWorkspaceAppearanceToRoot } from './themeDom';
import { Sidebar } from './components/Sidebar';
import { NewTabPage } from './components/NewTabPage';
import { WorkspaceModal } from './components/WorkspaceModal';
import { BackupSettingsModal } from './components/BackupSettingsModal';
import { CommandOmnibar, type PaletteCommand } from './components/CommandOmnibar';

function formatHostLabel(url?: string): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export const App: React.FC = () => {
  const [state, setState] = useState<BrowserState | null>(null);
  const [memory, setMemory] = useState<MemoryStats | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const [sidebarWidthLocal, setSidebarWidthLocal] = useState<number | null>(null);
  const [autoHideRevealed, setAutoHideRevealed] = useState(false);
  const [splitRatioLocal, setSplitRatioLocal] = useState<number | null>(null);
  const [previewAppearance, setPreviewAppearance] = useState<WorkspaceAppearance | null>(null);
  const [wsModal, setWsModal] = useState<{ mode: 'create' | 'edit'; workspace?: Workspace } | null>(
    null
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [omnibar, setOmnibar] = useState<{
    open: boolean;
    mode: 'navigate' | 'new-tab';
    initial: string;
  }>({
    open: false,
    mode: 'navigate',
    initial: '',
  });
  const [pageBackdrop, setPageBackdrop] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findResult, setFindResult] = useState<FindResultState | null>(null);
  const [folderCreateTrigger, setFolderCreateTrigger] = useState(0);
  const [drawerCommand, setDrawerCommand] = useState<{
    target: 'history' | 'downloads' | 'bookmarks';
    seq: number;
  } | null>(null);
  const [authQueue, setAuthQueue] = useState<AuthPromptRequest[]>([]);
  const authRequest = authQueue[0] ?? null;
  const [authUsername, setAuthUsername] = useState('');
  const [authPassword, setAuthPassword] = useState('');

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const autoHideTimerRef = useRef<number | null>(null);
  const boundsRafRef = useRef<number | null>(null);
  const stateRef = useRef<BrowserState | null>(null);
  stateRef.current = state;
  const anyOverlayOpenRef = useRef(false);
  const authQueueRef = useRef<AuthPromptRequest[]>([]);
  authQueueRef.current = authQueue;
  const cancelledAuthIdsRef = useRef<Set<string>>(new Set());

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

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

  const captureBackdrop = useCallback(async () => {
    const snap = await window.orbit.captureActivePage().catch(() => null);
    setPageBackdrop(snap);
  }, []);

  const openOmnibarWith = useCallback(
    async (initial: string, mode: 'navigate' | 'new-tab' = 'navigate') => {
      await captureBackdrop();
      setOmnibar({ open: true, mode, initial });
    },
    [captureBackdrop]
  );

  const closeOmnibar = useCallback(() => {
    setOmnibar({ open: false, mode: 'navigate', initial: '' });
  }, []);

  const openWsModal = useCallback(
    async (mode: 'create' | 'edit', workspace?: Workspace) => {
      await captureBackdrop();
      setWsModal({ mode, workspace });
    },
    [captureBackdrop]
  );

  const openSettingsModal = useCallback(async () => {
    await captureBackdrop();
    setSettingsOpen(true);
  }, [captureBackdrop]);

  // Subscribe to main process events ONCE
  useEffect(() => {
    void window.orbit.getState().then((s) => setState(s));
    void window.orbit.isWindowMaximized().then((m) => setIsMaximized(m));

    const unsubState = window.orbit.onStateChanged((next) => setState(next));
    const unsubMax = window.orbit.onWindowMaximizedChanged((m) => setIsMaximized(m));
    const unsubToast = window.orbit.onToast((msg) => showToast(msg));
    const unsubFind = window.orbit.onFindResult((res) => setFindResult(res));
    const unsubAuth = window.orbit.onAuthRequired((req) => {
      if (!anyOverlayOpenRef.current && authQueueRef.current.length === 0) {
        void captureBackdrop().finally(() => {
          if (cancelledAuthIdsRef.current.has(req.requestId)) {
            cancelledAuthIdsRef.current.delete(req.requestId);
            return;
          }
          setAuthQueue((prev) => [...prev, req]);
        });
      } else {
        setAuthQueue((prev) => [...prev, req]);
      }
    });
    const unsubAuthCancelled = window.orbit.onAuthCancelled((requestId) => {
      cancelledAuthIdsRef.current.add(requestId);
      setAuthQueue((prev) => prev.filter((r) => r.requestId !== requestId));
    });
    const unsubShortcut = window.orbit.onShortcutAction((action) => {
      const cur = stateRef.current;
      if (action === 'focus-address') {
        const ws = cur?.workspaces.find((w) => w.id === cur.activeWorkspaceId);
        const tab = cur?.tabs.find((t) => t.id === ws?.activeTabId);
        void openOmnibarWith(tab?.url || '', 'navigate');
      } else if (action === 'open-new-tab-omnibar') {
        void openOmnibarWith('', 'new-tab');
      } else if (action === 'open-command-palette') {
        void openOmnibarWith('> ', 'navigate');
      } else if (action === 'open-find') {
        if (cur?.settings.sidebarCollapsed) {
          void window.orbit.updateSettings({ sidebarCollapsed: false });
        }
        if (cur?.settings.sidebarAutoHide) {
          setAutoHideRevealed(true);
        }
        setFindOpen(true);
        window.setTimeout(() => {
          findInputRef.current?.focus();
          findInputRef.current?.select();
        }, 40);
      } else if (
        action === 'open-history' ||
        action === 'open-downloads' ||
        action === 'open-bookmarks'
      ) {
        if (cur?.settings.sidebarCollapsed) {
          void window.orbit.updateSettings({ sidebarCollapsed: false });
        }
        if (cur?.settings.sidebarAutoHide) {
          setAutoHideRevealed(true);
        }
        const target =
          action === 'open-history'
            ? 'history'
            : action === 'open-downloads'
              ? 'downloads'
              : 'bookmarks';
        setDrawerCommand((prev) => ({ target, seq: (prev?.seq ?? 0) + 1 }));
      } else if (action.startsWith('edit-workspace:') && cur) {
        const id = action.slice('edit-workspace:'.length);
        const target = cur.workspaces.find((w) => w.id === id);
        if (target) void openWsModal('edit', target);
      }
    });

    return () => {
      unsubState();
      unsubMax();
      unsubToast();
      unsubFind();
      unsubAuth();
      unsubAuthCancelled();
      unsubShortcut();
    };
  }, [showToast, openOmnibarWith, openWsModal, captureBackdrop]);

  // Poll memory stats only while window is visible
  useEffect(() => {
    const fetchStats = () => {
      if (document.hidden) return;
      void window.orbit.getMemoryStats().then((m) => setMemory(m));
    };
    fetchStats();
    const timer = window.setInterval(fetchStats, 5000);
    document.addEventListener('visibilitychange', fetchStats);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', fetchStats);
    };
  }, []);

  const anyOverlayOpen = Boolean(wsModal || settingsOpen || omnibar.open || authRequest);
  anyOverlayOpenRef.current = anyOverlayOpen;
  useEffect(() => {
    void window.orbit.setOverlayOpen(anyOverlayOpen);
    if (!anyOverlayOpen) {
      setPageBackdrop(null);
    }
  }, [anyOverlayOpen]);

  useEffect(() => {
    setAuthUsername('');
    setAuthPassword('');
  }, [authRequest?.requestId]);

  const resolveCurrentAuth = useCallback(
    (credentials: { username: string; password: string } | null) => {
      const current = authQueueRef.current[0];
      if (!current) return;
      setAuthQueue((prev) => prev.filter((r) => r.requestId !== current.requestId));
      setAuthUsername('');
      setAuthPassword('');
      void window.orbit.respondAuth(current.requestId, credentials);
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
    if (!state || !activeWorkspace?.splitTabIds || !activeWorkspace.activeTabId) return null;
    const [aId, bId] = activeWorkspace.splitTabIds;
    if (activeWorkspace.activeTabId !== aId && activeWorkspace.activeTabId !== bId) return null;
    const left = state.tabs.find((t) => t.id === aId);
    const right = state.tabs.find((t) => t.id === bId);
    if (!left || !right || left.id === right.id) return null;
    return {
      left,
      right,
      ratio: splitRatioLocal ?? activeWorkspace.splitRatio ?? 0.5,
    };
  }, [state, activeWorkspace, splitRatioLocal]);

  // Close Find bar when switching tabs
  useEffect(() => {
    if (findOpen) {
      setFindOpen(false);
      setFindQuery('');
      setFindResult(null);
      void window.orbit.stopFindInPage();
    }
  }, [activeTab?.id]);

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

  const handleStartResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidthLocal ?? state?.settings.sidebarWidth ?? 248;
    let latestWidth = startWidth;

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', cleanup);
      window.removeEventListener('blur', cleanup);
      setSidebarWidthLocal(null);
      void window.orbit.updateSettings({ sidebarWidth: latestWidth });
    };

    const onMove = (ev: MouseEvent) => {
      latestWidth = Math.min(360, Math.max(204, startWidth + (ev.clientX - startX)));
      setSidebarWidthLocal(latestWidth);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', cleanup);
    window.addEventListener('blur', cleanup);
  };

  const handleStartSplitResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const vp = viewportRef.current;
    if (!vp) return;
    const rect = vp.getBoundingClientRect();
    let latestRatio = activeSplitPair?.ratio ?? 0.5;

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', cleanup);
      window.removeEventListener('blur', cleanup);
      setSplitRatioLocal(null);
      void window.orbit.setSplitRatio(latestRatio);
    };

    const onMove = (ev: MouseEvent) => {
      if (rect.width <= 0) return;
      latestRatio = Math.min(0.75, Math.max(0.25, (ev.clientX - rect.left) / rect.width));
      setSplitRatioLocal(latestRatio);
      void window.orbit.setSplitRatio(latestRatio);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', cleanup);
    window.addEventListener('blur', cleanup);
  };

  const handleSleepInactive = useCallback(async () => {
    const count = await window.orbit.sleepInactiveTabs();
    const stats = await window.orbit.getMemoryStats();
    setMemory(stats);
    showToast(count > 0 ? `${count} pasif sekme uyutuldu.` : 'Uyutulacak pasif sekme yok.');
  }, [showToast]);

  const handleToggleAdblockForCurrentSite = async () => {
    if (!state) return;
    if (!state.settings.adBlockerEnabled) {
      await window.orbit.updateSettings({ adBlockerEnabled: true });
      showToast('Reklam engelleyici açıldı.');
      return;
    }
    if (activeTab?.url) {
      try {
        const host = new URL(activeTab.url).hostname.toLowerCase();
        const paused = await window.orbit.toggleAdblockSite(host);
        showToast(
          paused ? `${host} için engelleyici duraklatıldı.` : `${host} tekrar korunuyor.`
        );
        return;
      } catch {
        // fallback to global
      }
    }
    await window.orbit.updateSettings({ adBlockerEnabled: false });
    showToast('Reklam engelleyici kapatıldı.');
  };

  const handleToggleSplit = useCallback(() => {
    if (!activeTab) return;
    if (activeSplitPair) {
      void window.orbit.closeSplitView(activeTab.id);
    } else {
      void window.orbit.openSplitView(activeTab.id);
    }
  }, [activeTab, activeSplitPair]);

  const revealAutoHideSidebar = () => {
    if (autoHideTimerRef.current) {
      window.clearTimeout(autoHideTimerRef.current);
      autoHideTimerRef.current = null;
    }
    setAutoHideRevealed(true);
  };

  const scheduleAutoHideClose = () => {
    if (!state?.settings.sidebarAutoHide) return;
    if (autoHideTimerRef.current) window.clearTimeout(autoHideTimerRef.current);
    autoHideTimerRef.current = window.setTimeout(() => {
      setAutoHideRevealed(false);
    }, 220);
  };

  // Dynamic Command Palette actions (`Ctrl+K` or `>` inside Omnibar)
  const paletteCommands: PaletteCommand[] = useMemo(() => {
    if (!state || !activeWorkspace) return [];
    const list: PaletteCommand[] = [
      {
        id: 'cmd-new-tab',
        label: 'Yeni sekme aç',
        hint: 'Ctrl+T',
        keywords: 'new tab yeni sekme',
        run: () => {
          if (activeTab?.url) {
            void openOmnibarWith('', 'new-tab');
          } else {
            void window.orbit.createTab(activeWorkspace.id, '', true);
          }
        },
      },
      {
        id: 'cmd-split',
        label: activeSplitPair ? 'Bölünmüş ekranı kapat (Split View)' : 'Bölünmüş ekranı aç (Split View)',
        keywords: 'split view böl yan yana iki sekme',
        run: handleToggleSplit,
      },
      ...(activeSplitPair
        ? [
            {
              id: 'cmd-swap-split',
              label: 'Bölünmüş ekran panellerinin yerini değiştir',
              keywords: 'swap split değiştir',
              run: () => void window.orbit.swapSplitPanes(),
            },
          ]
        : []),
      {
        id: 'cmd-theme',
        label: 'Aktif workspace temasını düzenle (Tema Stüdyosu)',
        keywords: 'tema theme studio renk palet',
        run: () => void openWsModal('edit', activeWorkspace),
      },
      {
        id: 'cmd-new-ws',
        label: 'Yeni workspace oluştur',
        keywords: 'workspace yeni alan container',
        run: () => void openWsModal('create'),
      },
      {
        id: 'cmd-new-ephemeral-ws',
        label: 'Yeni gizli workspace aç (Incognito)',
        hint: 'Ctrl+Shift+N',
        keywords: 'gizli incognito geçici private ram',
        run: async () => {
          await window.orbit.createEphemeralWorkspace();
          showToast('Geçici gizli alan açıldı.');
        },
      },
      ...(activeTab?.url
        ? [
            {
              id: 'cmd-bookmark',
              label: 'Bu sayfayı yer imlerine ekle / kaldır',
              hint: 'Ctrl+D',
              keywords: 'yer imi bookmark kaydet yıldız',
              run: () => void window.orbit.toggleBookmark(),
            },
          ]
        : []),
      {
        id: 'cmd-open-bookmarks',
        label: 'Yer imlerini aç',
        hint: 'Ctrl+Shift+O',
        keywords: 'yer imleri bookmarks',
        run: () => {
          if (state.settings.sidebarCollapsed) {
            void window.orbit.updateSettings({ sidebarCollapsed: false });
          }
          if (state.settings.sidebarAutoHide) setAutoHideRevealed(true);
          setDrawerCommand((prev) => ({ target: 'bookmarks', seq: (prev?.seq ?? 0) + 1 }));
        },
      },
      {
        id: 'cmd-new-folder',
        label: 'Yeni sekme klasörü oluştur',
        keywords: 'klasör folder grup tab',
        run: () => {
          if (state.settings.sidebarCollapsed) {
            void window.orbit.updateSettings({ sidebarCollapsed: false });
          }
          if (state.settings.sidebarAutoHide) setAutoHideRevealed(true);
          setFolderCreateTrigger((n) => n + 1);
        },
      },
      ...(activeTab
        ? [
            {
              id: 'cmd-essential',
              label: activeTab.essential
                ? 'Aktif sekmeyi Essentials\'tan çıkar'
                : 'Aktif sekmeyi Essentials\'a ekle (tüm alanlarda sabit)',
              keywords: 'essential sabit üst ikon',
              run: () => void window.orbit.toggleEssentialTab(activeTab.id),
            },
          ]
        : []),
      {
        id: 'cmd-autohide',
        label: state.settings.sidebarAutoHide
          ? 'Otomatik gizlenen kenar çubuğunu kapat'
          : 'Otomatik gizlenen kenar çubuğunu aç (Odak Modu)',
        keywords: 'auto hide odak gizle kenar çubuğu',
        run: () =>
          void window.orbit.updateSettings({
            sidebarAutoHide: !state.settings.sidebarAutoHide,
          }),
      },
      {
        id: 'cmd-collapse',
        label: 'Kenar çubuğunu daralt / genişlet',
        hint: 'Alt+S',
        keywords: 'sidebar daralt genişlet',
        run: () =>
          void window.orbit.updateSettings({
            sidebarCollapsed: !state.settings.sidebarCollapsed,
          }),
      },
      {
        id: 'cmd-sleep',
        label: 'Pasif sekmeleri uyut (RAM boşalt)',
        keywords: 'ram uyut sleep bellek',
        run: () => void handleSleepInactive(),
      },
      {
        id: 'cmd-snapshot',
        label: 'Şimdi anlık yedek (Snapshot) al',
        keywords: 'yedek backup snapshot kaydet',
        run: async () => {
          const snap = await window.orbit.createSnapshot('manual');
          showToast(snap ? 'Anlık yedek oluşturuldu.' : 'Yedek alınamadı.');
        },
      },
      {
        id: 'cmd-settings',
        label: 'Yedekleme ve Ayarları aç',
        keywords: 'ayarlar settings yedek',
        run: () => void openSettingsModal(),
      },
      {
        id: 'cmd-find',
        label: 'Sayfada ara',
        hint: 'Ctrl+F',
        keywords: 'find ara bul',
        run: () => {
          setFindOpen(true);
          window.setTimeout(() => findInputRef.current?.focus(), 40);
        },
      },
      ...(activeTab?.url
        ? [
            {
              id: 'cmd-print',
              label: 'Sayfayı yazdır / PDF olarak kaydet',
              hint: 'Ctrl+P',
              keywords: 'yazdır print pdf kaydet',
              run: () => void window.orbit.print(activeTab.id),
            },
          ]
        : []),
      ...state.workspaces
        .map((w, idx) => ({ w, idx }))
        .filter(({ w }) => w.id !== activeWorkspace.id)
        .map(({ w, idx }) => ({
          id: `cmd-ws-${w.id}`,
          label: `Workspace'e geç: ${w.name}`,
          hint: `Alt+${idx + 1}`,
          keywords: `workspace geç ${w.name}`,
          run: () => void window.orbit.switchWorkspace(w.id),
        })),
    ];
    return list;
  }, [
    state,
    activeWorkspace,
    activeTab,
    activeSplitPair,
    handleToggleSplit,
    handleSleepInactive,
    openWsModal,
    openSettingsModal,
    showToast,
  ]);

  if (!state || !activeWorkspace) {
    return <div className="app-shell" />;
  }

  const renderNonWebTabSurface = (tab: Tab) => {
    if (!tab.url) {
      return (
        <NewTabPage
          workspace={activeWorkspace}
          onNavigate={(input) => void window.orbit.navigate(input, tab.id)}
          onActivateTab={(tabId) => void window.orbit.activateTab(tabId)}
          onEditWorkspace={() => void openWsModal('edit', activeWorkspace)}
          onUpdateShortcuts={async (shortcuts) => {
            await window.orbit.updateWorkspace({ id: activeWorkspace.id, shortcuts });
          }}
        />
      );
    }
    if (tab.error) {
      return (
        <div className="status-canvas">
          <div className="status-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <AlertTriangle size={20} style={{ color: 'var(--danger-text)' }} />
              <h2>
                {tab.error.kind === 'crashed'
                  ? 'Sekme beklenmedik şekilde kapandı'
                  : 'Sayfaya ulaşılamadı'}
              </h2>
            </div>
            <p>{tab.error.description}</p>
            <p style={{ fontSize: 'var(--fs-xs)' }}>
              {tab.error.url}
              {tab.error.code ? ` · Hata kodu: ${tab.error.code}` : ''}
            </p>
            <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
              <button className="btn primary sm" onClick={() => void window.orbit.reload(tab.id)}>
                <RotateCw size={13} /> Yeniden Dene
              </button>
              <button className="btn sm" onClick={() => void window.orbit.navigate('', tab.id)}>
                Yeni Sekmeye Dön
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
              <h2>Sekme uykuda (0 RAM)</h2>
            </div>
            <p>{tab.title}</p>
            <p style={{ fontSize: 'var(--fs-xs)' }}>{tab.url}</p>
            <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
              <button className="btn primary sm" onClick={() => void window.orbit.wakeTab(tab.id)}>
                Sekmeyi Uyandır
              </button>
            </div>
          </div>
        </div>
      );
    }
    return null;
  };

  const effectiveSidebarWidth = sidebarWidthLocal ?? state.settings.sidebarWidth;
  const zoomPercent = Math.round((activeTab?.zoomFactor || 1.0) * 100);
  const showChrome = !state.isHtmlFullscreen;
  const sidebarHiddenByAutoHide = state.settings.sidebarAutoHide && !autoHideRevealed;
  const showTopDomainPill = state.settings.sidebarCollapsed || sidebarHiddenByAutoHide;
  const activeHostLabel = formatHostLabel(activeTab?.url);
  const isHttps = (activeTab?.url || '').startsWith('https://');

  return (
    <div className="app-shell">
      {showChrome && (
        <div className="win-strip">
          <div className="win-strip-left no-drag">
            <button
              className="micro-btn"
              aria-label="Kenar çubuğunu daralt veya genişlet"
              title="Kenar Çubuğunu Daralt/Genişlet (Alt+S veya Ctrl+Shift+B)"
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
              aria-label="Otomatik gizlenen kenar çubuğu odak modu"
              aria-pressed={state.settings.sidebarAutoHide}
              title={
                state.settings.sidebarAutoHide
                  ? 'Otomatik gizlenen odak modu açık (kapatmak için tıkla)'
                  : 'Otomatik gizlenen kenar çubuğu (fareyi sol kenara yaklaştırınca açılır)'
              }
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
              aria-label="Geri"
              title="Geri (Alt+Sol)"
              disabled={!activeTab?.canGoBack}
              onClick={() => void window.orbit.goBack(activeTab?.id)}
            >
              <ArrowLeft size={14} />
            </button>
            <button
              className="micro-btn"
              aria-label="İleri"
              title="İleri (Alt+Sağ)"
              disabled={!activeTab?.canGoForward}
              onClick={() => void window.orbit.goForward(activeTab?.id)}
            >
              <ArrowRight size={14} />
            </button>
            <button
              className="micro-btn"
              aria-label={activeTab?.loading ? 'Yüklemeyi durdur' : 'Sayfayı yenile'}
              title={activeTab?.loading ? 'Durdur' : 'Yenile (Ctrl+R)'}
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
              aria-label={activeSplitPair ? 'Bölünmüş ekranı kapat' : 'Bölünmüş ekranı aç'}
              aria-pressed={Boolean(activeSplitPair)}
              title={activeSplitPair ? 'Bölünmüş ekranı kapat' : 'Bölünmüş ekran (Split View)'}
              onClick={handleToggleSplit}
            >
              <Columns2 size={13.5} />
            </button>
            {activeSplitPair && (
              <button
                className="micro-btn"
                aria-label="Bölünmüş panellerin yerini değiştir"
                title="Bölünmüş panellerin yerini değiştir"
                onClick={() => void window.orbit.swapSplitPanes()}
              >
                <ArrowLeftRight size={13} />
              </button>
            )}
          </div>

          <div className="win-strip-mid">
            {showTopDomainPill && !toast && (
              <button
                type="button"
                className="strip-domain-pill no-drag"
                title="Omnibar'ı aç (Ctrl+L) · Komut Paleti (Ctrl+K)"
                onClick={() => void openOmnibarWith(activeTab?.url || '')}
              >
                {isHttps ? <Lock size={11} /> : <Globe size={11} />}
                <span>{activeHostLabel || activeWorkspace.name}</span>
              </button>
            )}
            {showTopDomainPill && toast && (
              <div className="strip-toast no-drag" role="status" aria-live="polite">
                {toast}
              </div>
            )}
          </div>

          <div className="win-strip-right no-drag">
            {activeTab?.url && zoomPercent !== 100 && (
              <button
                className="zoom-pill"
                aria-label={`Yakınlaştırma yüzde ${zoomPercent}, sıfırla`}
                title="Yakınlaştırmayı sıfırla (Ctrl+0)"
                onClick={() => void window.orbit.setZoom('reset', activeTab.id)}
              >
                %{zoomPercent}
              </button>
            )}
            <button
              className="win-ctrl"
              aria-label="Pencereyi küçült"
              title="Küçült"
              onClick={() => void window.orbit.windowAction('minimize')}
            >
              <Minus size={14} />
            </button>
            <button
              className="win-ctrl"
              aria-label={isMaximized ? 'Pencereyi önceki boyutuna döndür' : 'Pencereyi ekranı kapla'}
              title={isMaximized ? 'Önceki Boyut' : 'Ekranı Kapla'}
              onClick={() => void window.orbit.windowAction('maximize')}
            >
              {isMaximized ? <Copy size={11.5} /> : <Square size={11.5} />}
            </button>
            <button
              className="win-ctrl close"
              aria-label="Pencereyi kapat"
              title="Kapat"
              onClick={() => void window.orbit.windowAction('close')}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      <div
        className={`shell-body ${sidebarHiddenByAutoHide ? 'autohide-closed' : ''}`}
        style={!showChrome ? { padding: 0 } : undefined}
      >
        {showChrome && sidebarHiddenByAutoHide && (
          <div
            className="autohide-edge"
            title="Kenar çubuğunu göster"
            onMouseEnter={revealAutoHideSidebar}
          />
        )}

        {showChrome && (
          <div
            className={`sidebar-host ${state.settings.sidebarAutoHide ? 'is-autohide' : ''} ${sidebarHiddenByAutoHide ? 'is-hidden' : ''} ${sidebarWidthLocal !== null ? 'is-resizing' : ''}`}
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
              bookmarks={state.bookmarks}
              width={effectiveSidebarWidth}
              collapsed={state.settings.sidebarCollapsed && !state.settings.sidebarAutoHide}
              adBlockerEnabled={state.settings.adBlockerEnabled}
              adBlockAllowlist={state.settings.adBlockAllowlist}
              downloads={state.downloads}
              memory={memory}
              toast={toast}
              findOpen={findOpen}
              findQuery={findQuery}
              findResult={findResult}
              folderCreateTrigger={folderCreateTrigger}
              drawerCommand={drawerCommand}
              urlInputRef={urlInputRef}
              findInputRef={findInputRef}
              onOpenOmnibar={() => void openOmnibarWith(activeTab?.url || '', 'navigate')}
              onRequestNewTab={() => {
                if (activeTab?.url) {
                  void openOmnibarWith('', 'new-tab');
                } else {
                  void window.orbit.createTab(activeWorkspace.id, '', true);
                }
              }}
              onNavigate={(input) => void window.orbit.navigate(input, activeTab?.id)}
              onFindQueryChange={(q) => {
                setFindQuery(q);
                void window.orbit.findInPage(q, true, false);
              }}
              onFindStep={(forward) => {
                if (findQuery) void window.orbit.findInPage(findQuery, forward, true);
              }}
              onCloseFind={() => {
                setFindOpen(false);
                setFindQuery('');
                setFindResult(null);
                void window.orbit.stopFindInPage();
              }}
              onSelectWorkspace={(id) => void window.orbit.switchWorkspace(id)}
              onOpenNewWorkspace={() => void openWsModal('create')}
              onEditWorkspace={(ws) => void openWsModal('edit', ws)}
              onOpenSettings={() => void openSettingsModal()}
              onSleepInactive={() => void handleSleepInactive()}
              onToggleAdblockForCurrentSite={() => void handleToggleAdblockForCurrentSite()}
              onStartResize={handleStartResize}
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
                title="Bölme oranını sürükleyerek değiştir"
                onMouseDown={handleStartSplitResize}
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
              showToast(`"${data.name}" workspace oluşturuldu.`);
            } else if (wsModal.workspace) {
              await window.orbit.updateWorkspace({ id: wsModal.workspace.id, ...data });
              showToast(`"${data.name}" kaydedildi.`);
            }
          }}
          onDelete={async (id) => {
            return await window.orbit.deleteWorkspace(id);
          }}
          onClearSession={async (id) => {
            await window.orbit.clearWorkspaceSession(id);
          }}
          onClearPermissions={async (id) => {
            await window.orbit.clearWorkspacePermissions(id);
          }}
          onSaveTemplate={async (name, appearance) => {
            await window.orbit.saveThemeTemplate(name, appearance);
          }}
          onDeleteTemplate={async (templateId) => {
            await window.orbit.deleteThemeTemplate(templateId);
            showToast('Tema şablonu silindi.');
          }}
          onToast={showToast}
        />
      )}

      {settingsOpen && (
        <BackupSettingsModal
          settings={state.settings}
          onClose={() => setSettingsOpen(false)}
          onToast={showToast}
        />
      )}

      {omnibar.open && (
        <CommandOmnibar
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
        <div
          className="modal-backdrop"
          onMouseDown={() => resolveCurrentAuth(null)}
        >
          <form
            className="modal-card"
            style={{ maxWidth: 420 }}
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                resolveCurrentAuth(null);
              }
            }}
            onSubmit={(e) => {
              e.preventDefault();
              resolveCurrentAuth({ username: authUsername, password: authPassword });
            }}
          >
            <div className="modal-head">
              <h2>
                <Lock size={16} style={{ color: 'var(--accent)' }} />
                {authRequest.isProxy ? 'Proxy Kimlik Doğrulaması' : 'Oturum Açma Gerekli'}
                {authQueue.length > 1 && (
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--muted)', fontWeight: 400 }}>
                    {' '}
                    (+{authQueue.length - 1} bekleyen)
                  </span>
                )}
              </h2>
              <button
                type="button"
                className="micro-btn"
                aria-label="İptal"
                onClick={() => resolveCurrentAuth(null)}
              >
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              <div className="setting-desc">
                <strong>
                  {authRequest.host}
                  {authRequest.port ? `:${authRequest.port}` : ''}
                </strong>{' '}
                sitesi kullanıcı adı ve parola istiyor
                {authRequest.realm ? ` (${authRequest.realm})` : ''}.
              </div>
              <div className="field">
                <label className="field-label">Kullanıcı adı</label>
                <input
                  className="text-input"
                  autoFocus
                  value={authUsername}
                  onChange={(e) => setAuthUsername(e.target.value)}
                />
              </div>
              <div className="field">
                <label className="field-label">Parola</label>
                <input
                  className="text-input"
                  type="password"
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                />
              </div>
            </div>
            <div className="modal-foot">
              <span />
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => resolveCurrentAuth(null)}
                >
                  İptal
                </button>
                <button type="submit" className="btn primary">
                  Giriş Yap
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

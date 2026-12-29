import React from 'react';
import { resolveUiLanguage, t } from '../../shared/i18n';
import { ErrorScreen } from './ErrorScreen';

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown): void {
    console.error('Renderer crashed:', error);
    // Native page views draw above HTML and would hide this screen
    void window.orbit?.setOverlayOpen(true).catch(() => undefined);
  }

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    const lang = resolveUiLanguage(typeof document !== 'undefined' ? document.documentElement.lang : undefined);
    return (
      <ErrorScreen
        title={t(lang, 'errorScreen.crashTitle')}
        text={t(lang, 'errorScreen.crashText')}
        detail={error.message}
        retryLabel={t(lang, 'errorScreen.reload')}
        closeLabel={t(lang, 'errorScreen.closeWindow')}
        onRetry={() => window.location.reload()}
      />
    );
  }
}

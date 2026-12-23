import React from 'react';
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
    return (
      <ErrorScreen
        title="Arayüzde beklenmedik bir hata oluştu"
        text="Sekmeleriniz ve çalışma alanlarınız ana işlemde güvende. Arayüzü yeniden yükleyerek devam edebilirsiniz."
        detail={error.message}
        retryLabel="Yeniden yükle"
        onRetry={() => window.location.reload()}
      />
    );
  }
}

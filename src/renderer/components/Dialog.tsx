import React, { useLayoutEffect, useRef } from 'react';
import { useStableCallback } from '../hooks';

const FOCUSABLE =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]';

/** Open dialogs, oldest first. Only the last one reacts to Escape and Tab. */
const openDialogs: symbol[] = [];

interface DialogProps {
  label: string;
  onClose: () => void;
  children: React.ReactNode;
  backdropClassName?: string;
  cardClassName?: string;
  cardStyle?: React.CSSProperties;
  onSubmit?: (e: React.FormEvent) => void;
}

/**
 * Modal shell shared by every overlay: role/label, focus trap, initial focus (`data-autofocus`, else the card),
 * focus restore, Escape and backdrop click.
 */
export const Dialog: React.FC<DialogProps> = ({
  label,
  onClose,
  children,
  backdropClassName = 'modal-backdrop',
  cardClassName = 'modal-card',
  cardStyle,
  onSubmit,
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);

  const handleKey = useStableCallback((e: KeyboardEvent) => {
    const card = cardRef.current;
    if (!card || e.defaultPrevented || e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'Tab') {
      const items = Array.from(card.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.tabIndex >= 0 && el.getClientRects().length > 0
      );
      if (items.length === 0) {
        e.preventDefault();
        card.focus();
        return;
      }
      const active = document.activeElement;
      const first = items[0];
      const last = items[items.length - 1];
      const inside = card.contains(active);
      if (!inside || (e.shiftKey ? active === first || active === card : active === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    }
  });

  useLayoutEffect(() => {
    const card = cardRef.current;
    const previous = document.activeElement as HTMLElement | null;
    const token = Symbol('dialog');
    openDialogs.push(token);
    (card?.querySelector<HTMLElement>('[data-autofocus]') ?? card)?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (openDialogs[openDialogs.length - 1] === token) handleKey(e);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      openDialogs.splice(openDialogs.indexOf(token), 1);
      // Leave focus alone when something outside this dialog already took it
      const active = document.activeElement;
      const focusIsOurs = !active || active === document.body || card?.contains(active);
      if (focusIsOurs && previous?.isConnected && previous !== document.body) previous.focus();
    };
  }, [handleKey]);

  return (
    <div
      className={backdropClassName}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={cardRef}
        className={cardClassName}
        style={cardStyle}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
      >
        {onSubmit ? (
          <form style={{ display: 'contents' }} onSubmit={onSubmit}>
            {children}
          </form>
        ) : (
          children
        )}
      </div>
    </div>
  );
};

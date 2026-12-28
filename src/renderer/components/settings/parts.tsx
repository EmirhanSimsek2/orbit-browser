import React, { createContext, useContext } from 'react';
import { X } from 'lucide-react';
import type { BrowserSettings } from '../../../shared/types';
import { matchesSetting } from '../../settingsSearch';

export interface SettingsActions {
  settings: BrowserSettings;
  update: (patch: Partial<BrowserSettings>) => void;
  /** Runs an action and shows its failure at the top of the page. */
  run: (failure: string, action: () => Promise<unknown>) => Promise<void>;
  /** run() for actions that must not be started twice (they write files or open a native dialog). */
  runExclusive: (failure: string, action: () => Promise<unknown>) => Promise<void>;
  busy: boolean;
  setError: (message: string) => void;
  onToast: (message: string) => void;
}

export const SettingsContext = createContext<SettingsActions | null>(null);

export function useSettings(): SettingsActions {
  const value = useContext(SettingsContext);
  if (!value) throw new Error('useSettings needs a SettingsContext');
  return value;
}

/** The search text; rows that do not match it render nothing. */
export const SettingsQuery = createContext('');

export const useIsSearching = (): boolean => useContext(SettingsQuery) !== '';

interface SettingGroupProps {
  title: string;
  desc?: React.ReactNode;
  /** Shown at the right end of the heading. */
  action?: React.ReactNode;
  children: React.ReactNode;
}

/** A heading with one card of rows. CSS hides it while the search leaves no row in it. */
export const SettingGroup: React.FC<SettingGroupProps> = ({ title, desc, action, children }) => {
  const query = useContext(SettingsQuery);
  return (
    <section className="st-group" aria-label={title}>
      <div className="st-group-head">
        <div>
          <h2>{title}</h2>
          {desc && <p>{desc}</p>}
        </div>
        {action}
      </div>
      {/* A match in the heading shows the whole group */}
      <SettingsQuery.Provider value={matchesSetting(query, [title]) ? '' : query}>
        <div className="st-card">{children}</div>
      </SettingsQuery.Provider>
    </section>
  );
};

interface SettingRowProps {
  title: string;
  desc?: string;
  /** More words that find this row. */
  keywords?: string;
  icon?: React.ReactNode;
  /** The control at the right end. */
  children?: React.ReactNode;
  /** Wide content under the text. */
  below?: React.ReactNode;
}

export const SettingRow: React.FC<SettingRowProps> = ({ title, desc, keywords, icon, children, below }) => {
  const query = useContext(SettingsQuery);
  if (!matchesSetting(query, [title, desc, keywords])) return null;
  return (
    <div className="st-row">
      <div className="st-row-main">
        {icon && <span className="st-row-icon">{icon}</span>}
        <div className="st-row-text">
          <div className="st-row-title">{title}</div>
          {desc && <div className="st-row-desc">{desc}</div>}
        </div>
        {children && <div className="st-row-control">{children}</div>}
      </div>
      {below && <div className="st-row-below">{below}</div>}
    </div>
  );
};

interface RemovableChipsProps {
  items: Array<{ id: string; label: string }>;
  removeLabel: (label: string) => string;
  onRemove: (id: string) => void;
}

export const RemovableChips: React.FC<RemovableChipsProps> = ({ items, removeLabel, onRemove }) => (
  <div className="st-chips">
    {items.map(({ id, label }) => (
      <span key={id} className="template-chip">
        <span>{label}</span>
        <button
          type="button"
          className="del"
          aria-label={removeLabel(label)}
          title={removeLabel(label)}
          onClick={() => onRemove(id)}
        >
          <X size={11} />
        </button>
      </span>
    ))}
  </div>
);

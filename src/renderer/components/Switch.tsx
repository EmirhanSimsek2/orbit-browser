import React from 'react';

interface SwitchProps {
  checked: boolean;
  label: string;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}

export const Switch: React.FC<SwitchProps> = ({ checked, label, disabled, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    className={`switch ${checked ? 'on' : ''}`}
    onClick={() => onChange(!checked)}
  />
);

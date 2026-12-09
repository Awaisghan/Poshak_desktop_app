import { useState } from 'react';
import {
  cleanPastedPkrInput,
  isAllowedIntermediatePkrInput,
  validatePkrInput,
} from '../../utils/currencyInput';

interface CurrencyInputProps {
  label: string;
  value: string;
  onChange: (nextValue: string) => void;
  required?: boolean;
  disabled?: boolean;
  placeholder?: string;
  error?: string | null;
}

export function CurrencyInput({
  label,
  value,
  onChange,
  required = true,
  disabled = false,
  placeholder = '0.00',
  error: externalError,
}: CurrencyInputProps) {
  const [touched, setTouched] = useState(false);

  const validation = validatePkrInput(value, { required });
  const displayError = externalError ?? (touched && !validation.valid ? validation.error : null);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = e.target.value;
    if (isAllowedIntermediatePkrInput(next)) {
      onChange(next);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const cleaned = cleanPastedPkrInput(e.clipboardData.getData('text'));
    onChange(cleaned);
    setTouched(true);
  };

  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
      <span style={{ fontWeight: 500 }}>{label}</span>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          borderRadius: 6,
          border: `1px solid ${displayError ? 'var(--danger)' : 'var(--border-strong)'}`,
          background: disabled ? 'var(--bg-subtle)' : 'var(--bg-surface)',
          overflow: 'hidden',
        }}
      >
        <span
          style={{
            padding: '7px 10px',
            background: 'var(--bg-subtle)',
            color: 'var(--text-secondary)',
            borderRight: '1px solid var(--border-color)',
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          PKR
        </span>
        <input
          type="text"
          inputMode="decimal"
          value={value}
          disabled={disabled}
          required={required}
          placeholder={placeholder}
          aria-invalid={Boolean(displayError)}
          onChange={handleChange}
          onPaste={handlePaste}
          onBlur={() => setTouched(true)}
          className="tabular-nums"
          style={{
            flex: 1,
            padding: '7px 10px',
            border: 'none',
            outline: 'none',
            background: 'transparent',
            fontFamily: 'inherit',
            fontSize: 14,
          }}
        />
      </div>
      {displayError && (
        <span role="alert" style={{ fontSize: 12, color: 'var(--danger)' }}>
          {displayError}
        </span>
      )}
    </label>
  );
}

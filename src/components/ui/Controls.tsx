import { useId } from 'react';
import type { ReactNode } from 'react';

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  id?: string;
  disabled?: boolean;
}

export function Switch({ checked, onChange, label, id, disabled = false }: SwitchProps) {
  const auto = useId();
  const switchId = id ?? auto;
  return (
    <button
      id={switchId}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="zw-switch"
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

interface SwitchRowProps {
  label: ReactNode;
  description?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  testId?: string;
}

export function SwitchRow({ label, description, checked, onChange, testId }: SwitchRowProps) {
  const id = useId();
  return (
    <div className="zw-switch-row" data-testid={testId}>
      <div className="zw-switch-row__text">
        <label className="zw-switch-row__label" htmlFor={id}>
          {label}
        </label>
        {description ? <div className="zw-switch-row__desc">{description}</div> : null}
      </div>
      <Switch id={id} checked={checked} onChange={onChange} label={typeof label === 'string' ? label : 'Toggle'} />
    </div>
  );
}

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  format?: (value: number) => string;
  hint?: ReactNode;
  testId?: string;
  disabled?: boolean;
}

export function Slider({ label, value, min, max, step, onChange, format, hint, testId, disabled = false }: SliderProps) {
  const id = useId();
  const fill = max > min ? ((value - min) / (max - min)) * 100 : 0;
  const display = format ? format(value) : String(value);
  return (
    <div className="zw-slider" data-testid={testId}>
      <div className="zw-slider__head">
        <label className="zw-slider__label" htmlFor={id}>
          {label}
        </label>
        <output className="zw-slider__value" htmlFor={id}>
          {display}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        style={{ ['--zw-fill' as string]: `${fill}%` }}
        aria-valuetext={display}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <div className="zw-slider__meta">
        <span>{format ? format(min) : min}</span>
        <span>{format ? format(max) : max}</span>
      </div>
      {hint ? <div className="zw-field__hint">{hint}</div> : null}
    </div>
  );
}

interface CheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  id?: string;
  disabled?: boolean;
}

export function Checkbox({ checked, onChange, label, id, disabled = false }: CheckboxProps) {
  const auto = useId();
  return (
    <label className="zw-check" htmlFor={id ?? auto}>
      <input
        id={id ?? auto}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

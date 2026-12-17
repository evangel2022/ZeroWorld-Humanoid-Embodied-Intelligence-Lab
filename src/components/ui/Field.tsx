import { useId } from 'react';
import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';

interface FieldProps {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  htmlFor?: string;
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Field({ label, hint, error, htmlFor, aside, className = '', children }: FieldProps) {
  return (
    <div className={`zw-field ${className}`}>
      {label ? (
        <label className="zw-field__label" htmlFor={htmlFor}>
          <span>{label}</span>
          {aside ? <span className="zw-field__aside">{aside}</span> : null}
        </label>
      ) : null}
      {children}
      {error ? <div className="zw-field__error">{error}</div> : null}
      {hint && !error ? <div className="zw-field__hint">{hint}</div> : null}
    </div>
  );
}

interface InputFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  numeric?: boolean;
  aside?: ReactNode;
}

export function InputField({ label, hint, error, numeric = false, aside, id, className = '', ...rest }: InputFieldProps) {
  const auto = useId();
  const inputId = id ?? auto;
  return (
    <Field label={label} hint={hint} error={error} htmlFor={inputId} aside={aside} className={className}>
      <input
        id={inputId}
        className={`zw-input${numeric ? ' zw-input--num' : ''}`}
        aria-invalid={error ? true : undefined}
        {...rest}
      />
    </Field>
  );
}

interface SelectFieldProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  aside?: ReactNode;
  options: { value: string; label: string }[];
}

export function SelectField({
  label,
  hint,
  error,
  aside,
  options,
  id,
  className = '',
  ...rest
}: SelectFieldProps) {
  const auto = useId();
  const selectId = id ?? auto;
  return (
    <Field label={label} hint={hint} error={error} htmlFor={selectId} aside={aside} className={className}>
      <select id={selectId} className="zw-select" aria-invalid={error ? true : undefined} {...rest}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

interface TextareaFieldProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: ReactNode;
  hint?: ReactNode;
}

export function TextareaField({ label, hint, id, className = '', ...rest }: TextareaFieldProps) {
  const auto = useId();
  const areaId = id ?? auto;
  return (
    <Field label={label} hint={hint} htmlFor={areaId} className={className}>
      <textarea id={areaId} className="zw-textarea" {...rest} />
    </Field>
  );
}

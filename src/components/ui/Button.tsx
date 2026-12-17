import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'default' | 'ghost' | 'outline' | 'danger' | 'danger-solid';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md' | 'lg';
  icon?: ReactNode;
  iconRight?: ReactNode;
  active?: boolean;
  block?: boolean;
  /** Square icon-only button. Provide `aria-label`. */
  iconOnly?: boolean;
}

export function Button({
  variant = 'default',
  size = 'md',
  icon,
  iconRight,
  active = false,
  block = false,
  iconOnly = false,
  className = '',
  type = 'button',
  children,
  ...rest
}: ButtonProps) {
  const classes = [
    'zw-btn',
    `zw-btn--${variant}`,
    size !== 'md' ? `zw-btn--${size}` : '',
    iconOnly ? 'zw-btn--icon' : '',
    block ? 'zw-btn--block' : '',
    active ? 'is-active' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <button type={type} className={classes} {...rest}>
      {icon}
      {children}
      {iconRight}
    </button>
  );
}

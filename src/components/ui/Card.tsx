import type { HTMLAttributes, ReactNode } from 'react';

interface CardProps extends HTMLAttributes<HTMLDivElement> {
  flat?: boolean;
  interactive?: boolean;
}

export function Card({ flat = false, interactive = false, className = '', ...rest }: CardProps) {
  const classes = ['zw-card', flat ? 'zw-card--flat' : '', interactive ? 'zw-card--interactive' : '', className]
    .filter(Boolean)
    .join(' ');
  return <div className={classes} {...rest} />;
}

interface CardHeadProps {
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  meta?: ReactNode;
  bordered?: boolean;
  as?: 'div' | 'header';
}

export function CardHead({ title, subtitle, icon, meta, bordered = false, as: Tag = 'div' }: CardHeadProps) {
  return (
    <Tag className={`zw-card__head${bordered ? ' zw-card__head--bordered' : ''}`}>
      {icon ? <span className="zw-card__head-icon">{icon}</span> : null}
      <div style={{ minWidth: 0 }}>
        <div className="zw-card__title">{title}</div>
        {subtitle ? <div className="zw-card__subtitle">{subtitle}</div> : null}
      </div>
      {meta ? <div className="zw-card__head-meta">{meta}</div> : null}
    </Tag>
  );
}

interface CardBodyProps {
  children: ReactNode;
  flush?: boolean;
  tight?: boolean;
  className?: string;
}

export function CardBody({ children, flush = false, tight = false, className = '' }: CardBodyProps) {
  return (
    <div
      className={[
        'zw-card__body',
        flush ? 'zw-card__body--flush' : '',
        tight ? 'zw-card__body--tight' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {children}
    </div>
  );
}

export function CardFoot({ children }: { children: ReactNode }) {
  return <div className="zw-card__foot">{children}</div>;
}

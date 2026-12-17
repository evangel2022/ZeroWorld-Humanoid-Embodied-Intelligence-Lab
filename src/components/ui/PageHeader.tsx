import type { ReactNode } from 'react';

interface PageHeaderProps {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** Right-side meta line rendered under the title. */
  meta?: ReactNode;
}

export function PageHeader({ eyebrow, title, description, actions, meta }: PageHeaderProps) {
  return (
    <header className="zw-page-head">
      <div className="zw-page-head__main">
        {eyebrow ? <div className="zw-page-head__eyebrow">{eyebrow}</div> : null}
        <h1>{title}</h1>
        {description ? <p className="zw-page-head__desc">{description}</p> : null}
        {meta ? <div className="zw-mt-2">{meta}</div> : null}
      </div>
      {actions ? <div className="zw-page-head__actions">{actions}</div> : null}
    </header>
  );
}

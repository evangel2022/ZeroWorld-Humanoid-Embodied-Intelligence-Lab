import { useEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button } from './Button';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  iconTone?: 'default' | 'danger' | 'accent';
  children?: ReactNode;
  footer?: ReactNode;
  width?: 'narrow' | 'md' | 'wide';
  testId?: string;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({
  open,
  onClose,
  title,
  description,
  icon,
  iconTone = 'default',
  children,
  footer,
  width = 'md',
  testId,
}: ModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<Element | null>(null);

  useEffect(() => {
    if (!open) return;
    restoreRef.current = document.activeElement;
    const dialog = dialogRef.current;
    // Respect an element that already claimed focus via autoFocus (e.g. the
    // first form field) and only fall back to the first focusable control.
    const active = document.activeElement as HTMLElement | null;
    const focusInside = active && dialog ? dialog.contains(active) : false;
    if (!focusInside) {
      const first = dialog?.querySelector<HTMLElement>(FOCUSABLE);
      (first ?? dialog)?.focus();
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialog) {
        const nodes = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
          (n) => n.offsetParent !== null || n === document.activeElement,
        );
        if (nodes.length === 0) return;
        const firstNode = nodes[0] as HTMLElement;
        const lastNode = nodes[nodes.length - 1] as HTMLElement;
        if (e.shiftKey && document.activeElement === firstNode) {
          e.preventDefault();
          lastNode.focus();
        } else if (!e.shiftKey && document.activeElement === lastNode) {
          e.preventDefault();
          firstNode.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const restore = restoreRef.current as HTMLElement | null;
      restore?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="zw-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className={`zw-modal${width === 'wide' ? ' zw-modal--wide' : width === 'narrow' ? ' zw-modal--narrow' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid={testId}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="zw-modal__head">
          {icon ? <div className={`zw-modal__icon${iconTone !== 'default' ? ` zw-modal__icon--${iconTone}` : ''}`}>{icon}</div> : null}
          <div style={{ minWidth: 0 }}>
            <div className="zw-modal__title" id={titleId}>
              {title}
            </div>
            {description ? <div className="zw-modal__desc">{description}</div> : null}
          </div>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            className="zw-modal__close"
            aria-label="Close dialog"
            onClick={onClose}
            icon={<X aria-hidden="true" />}
          />
        </div>
        {children ? <div className="zw-modal__body">{children}</div> : null}
        {footer ? <div className="zw-modal__foot">{footer}</div> : null}
      </div>
    </div>
  );
}

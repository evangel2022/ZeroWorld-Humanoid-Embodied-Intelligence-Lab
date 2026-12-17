import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useAppState } from '../../lib/store';
import type { Toast } from '../../lib/store';

const ICONS = {
  info: Info,
  success: CheckCircle2,
  warn: AlertTriangle,
  error: XCircle,
} as const;

function ToastItem({ toast, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  const Icon = ICONS[toast.tone];
  return (
    <div className={`zw-toast zw-toast--${toast.tone}`} role="status">
      <Icon className="zw-toast__icon" aria-hidden="true" />
      <div className="zw-toast__body">
        <div className="zw-toast__title">{toast.title}</div>
        {toast.description ? <div className="zw-toast__desc">{toast.description}</div> : null}
      </div>
      <button type="button" className="zw-toast__close" aria-label="Dismiss notification" onClick={() => onDismiss(toast.id)}>
        <X aria-hidden="true" />
      </button>
    </div>
  );
}

export function Toasts() {
  const { toasts, dismissToast } = useAppState();
  if (toasts.length === 0) return null;
  return (
    <div className="zw-toasts" aria-live="polite" data-testid="toasts">
      {toasts.map((t) => (
        <ToastItem key={t.id} toast={t} onDismiss={dismissToast} />
      ))}
    </div>
  );
}

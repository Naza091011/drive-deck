import { useStore } from '../lib/store';
import { hideToast, toast } from '../lib/toast';
import { CloseIcon } from './Icons';

export function ToastView() {
  const current = useStore(toast);
  if (!current) return null;
  const { message, action } = current;
  return (
    <div className="toast" role="status">
      <span>{message}</span>
      {action &&
        (action.href ? (
          <a className="toast-action" href={action.href} onClick={action.onClick}>
            {action.label}
          </a>
        ) : (
          <button type="button" className="toast-action" onClick={action.onClick}>
            {action.label}
          </button>
        ))}
      <button type="button" className="toast-close" onClick={hideToast} aria-label="閉じる">
        <CloseIcon />
      </button>
    </div>
  );
}

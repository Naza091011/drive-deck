import { createStore, storage } from './store';

export interface Toast {
  /** 改行は、そのまま改行として出る */
  message: string;
  action?: { label: string; href?: string; onClick?: () => void };
}

export const toast = createStore<Toast | null>(null);

let timer: ReturnType<typeof setTimeout> | undefined;

export function showToast(next: Toast, ms = 6_000): void {
  clearTimeout(timer);
  toast.set(next);
  timer = setTimeout(() => toast.set(null), ms);
}

export function hideToast(): void {
  clearTimeout(timer);
  toast.set(null);
}

/** この iPhone で、最初の1回だけ出す。`key` は、もう出したことを覚えておく名前。 */
export function noticeOnce(key: string, message: string): void {
  if (storage.read(key)) return;
  storage.write(key, true);
  showToast({ message }, 12_000);
}

/** 変えたことを知らせて、しばらくの間「元に戻す」を出す。 */
export const showUndo = (message: string, undo: () => void, ms = 8_000): void =>
  showToast({ message, action: { label: '元に戻す', onClick: () => (undo(), hideToast()) } }, ms);

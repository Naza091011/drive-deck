import { createStore } from './store';

export interface Toast {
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

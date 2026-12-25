import { createStore, storage, useStore } from './store';

export type NavMethod = 'link' | 'app';

export interface Settings {
  googleKey: string;
  spotifyClientId: string;
  anthropicKey: string;
  /** link = Google マップのリンク（開くとすぐ案内が始まる） / app = アプリを直接起動 */
  navMethod: NavMethod;
}

const KEY = 'drive-deck.settings';

const DEFAULTS: Settings = {
  googleKey: '',
  spotifyClientId: '',
  anthropicKey: '',
  navMethod: 'link',
};

/** コピペで紛れ込みやすい空白・改行・全角空白・引用符を落とす。 */
export function cleanKey(raw: string): string {
  return raw.replace(/[\s\u3000\u200b\ufeff"'“”‘’]/g, '');
}

const store = createStore<Settings>({ ...DEFAULTS, ...(storage.read<Partial<Settings>>(KEY) ?? {}) });

export const getSettings = store.get;
export const useSettings = () => useStore(store);

export function updateSettings(patch: Partial<Settings>): void {
  const next = { ...store.get(), ...patch };
  store.set(next);
  storage.write(KEY, next);
}

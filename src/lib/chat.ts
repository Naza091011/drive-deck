import type { AskHooks, Conversation, Source } from './claude';
import { createStore } from './store';
import { isSame, type Destination } from './trip';

export type Part =
  | { type: 'text'; text: string }
  | { type: 'places'; places: Destination[] }
  | { type: 'sources'; sources: Source[] };

export interface Entry {
  id: number;
  question: string;
  parts: Part[];
  status: string | null;
  error: string | null;
  /** エラーの原因がキーなので、設定を開くボタンを出す */
  needsSetup?: boolean;
}

interface Chat {
  entries: Entry[];
  busy: boolean;
}

export const chat = createStore<Chat>({ entries: [], busy: false });

/** Claude の部品は大きいので、使うときに初めて読み込む。 */
const loadClaude = () => import('./claude');
export const warmUpClaude = (): void => void loadClaude().catch(() => {});

let conversation: Conversation | null = null;
let abort: AbortController | null = null;
let nextId = 1;

const patch = (id: number, change: (entry: Entry) => Entry) =>
  chat.set((c) => ({ ...c, entries: c.entries.map((e) => (e.id === id ? change(e) : e)) }));

const samePlaces = (a: Destination[], b: Destination[]) =>
  a.length === b.length && a.every((place, i) => isSame(place, b[i]));

function hooksFor(id: number): AskHooks {
  let checkpoint: Part[] = [];
  const setParts = (change: (parts: Part[]) => Part[], extra: Partial<Entry> = {}) =>
    patch(id, (e) => ({ ...e, ...extra, parts: change(e.parts) }));

  return {
    onRoundStart() {
      checkpoint = chat.get().entries.find((e) => e.id === id)?.parts ?? [];
    },
    onRoundRetry() {
      setParts(() => checkpoint);
    },
    onTextStart() {
      setParts((parts) => [...parts, { type: 'text', text: '' }]);
    },
    onText(delta) {
      setParts(
        (parts) => {
          const last = parts.at(-1);
          return last?.type === 'text'
            ? [...parts.slice(0, -1), { type: 'text', text: last.text + delta }]
            : [...parts, { type: 'text', text: delta }];
        },
        { status: null },
      );
    },
    onStatus(status) {
      patch(id, (e) => ({ ...e, status }));
    },
    onPlaces(places) {
      setParts((parts) => {
        const index = parts.findLastIndex((p) => p.type === 'places' && samePlaces(p.places, places));
        const part: Part = { type: 'places', places };
        return index === -1 ? [...parts, part] : parts.with(index, part);
      });
    },
    onSources(sources) {
      if (sources.length > 0) setParts((parts) => [...parts, { type: 'sources', sources }]);
    },
  };
}

export async function ask(question: string): Promise<void> {
  const text = question.trim();
  if (!text || chat.get().busy) return;
  const id = nextId++;
  const controller = new AbortController();
  abort = controller;
  chat.set((c) => ({
    busy: true,
    entries: [...c.entries, { id, question: text, parts: [], status: '考えています', error: null }],
  }));

  try {
    const { Conversation, describeError, isKeyProblem, wasCancelled } = await loadClaude();
    try {
      conversation ??= new Conversation();
      await conversation.ask(text, hooksFor(id), controller.signal);
    } catch (error) {
      if (!wasCancelled(error)) {
        console.warn('Claude への質問に失敗', error);
        patch(id, (e) => ({ ...e, error: describeError(error), needsSetup: isKeyProblem(error) }));
      }
    }
  } catch {
    patch(id, (e) => ({ ...e, error: '通信できませんでした。電波の良い所でもう一度お試しください。' }));
  } finally {
    patch(id, (e) => ({ ...e, status: null }));
    if (abort === controller) {
      abort = null;
      chat.set((c) => ({ ...c, busy: false }));
    }
  }
}

export const stopAsking = (): void => abort?.abort();

export function resetChat(): void {
  abort?.abort();
  abort = null;
  conversation = null;
  chat.set({ entries: [], busy: false });
}

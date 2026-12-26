import Anthropic from '@anthropic-ai/sdk';
import { betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod';
import type {
  BetaMessage,
  BetaMessageParam,
  BetaToolUnion,
} from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { z } from 'zod';
import { formatClock, formatDistance, formatDuration } from './format';
import { distanceM, getGeo } from './geo';
import { placeKey, searchPlaces, type Place } from './places';
import { getSettings, type Engine } from './settings';
import { getTrip, showCandidates, type Destination } from './trip';

const MODEL = 'claude-opus-5-6';
/** 運転席で待たせないよう、考える量は控えめにする。じっくり考えさせたいときは medium 以上に。 */
const EFFORT = 'low';

/** 地図の種類で、探し方と、わかることが違う。 */
const MAP_NOTES: Record<Engine, { search: string; show: string; time: string; hours: string }> = {
  osm: {
    search:
      'OpenStreetMap で実在する場所を探す。画面に出す行き先は、必ずこの結果から選ぶ。検索語は、場所の正式な名前（例:「箱根神社」「海老名SA」「道の駅 富士吉田」）か、地名と種類の組み合わせ（例:「箱根 カフェ」「鎌倉 公園」）にする。「絶景」「おしゃれ」「人気」のような感想の言葉では見つからないので、勧めたい場所の名前を先に考えてから、その名前で探す。地名を省くと現在地の近くを優先する。distance_km は直線距離なので、実際の道のりはこれより長い。',
    show: '選んだ場所を運転者の画面に出す。1か所ごとにカード・地図のピン・「ナビ開始」ボタンが表示される。結果として、車での所要時間（渋滞は含まない）・道のり・到着予想が返る。',
    time: '渋滞を含まない所要時間は、このツールの結果でわかります。混みやすい曜日や時間帯なら、余裕を見るよう一言添えます。',
    hours: '営業時間は検索結果に出ません。着くころに閉まっていそうな場所は避け、心配なときだけ web_search で確かめます。',
  },
  google: {
    search:
      'Google マップで実在する場所を探す。画面に出す行き先は、必ずこの結果から選ぶ。検索語は地名と種類を組み合わせると当たりやすい（例:「箱根 絶景 カフェ」）。地名を省くと現在地の近くを優先する。distance_km は直線距離なので、実際の道のりはこれより長い。',
    show: '選んだ場所を運転者の画面に出す。1か所ごとにカード・地図のピン・「ナビ開始」ボタンが表示される。結果として、渋滞を考慮した車での所要時間・道のり・到着予想が返る。',
    time: '渋滞込みの所要時間は、このツールの結果でわかります。',
    hours: '営業時間がわかる場所は、着くころに開いているかを考えます。',
  },
};

const systemPrompt = (engine: Engine): string => `あなたは、車のホルダーに置いた iPhone で使うアプリ「Drive Deck」のアシスタントです。日本のドライバーの行き先の相談に乗り、決まったらすぐ出発できるようにするのが役目です。

行き先を出すときの流れ:
1. search_places で実在する場所を探します。方向性の違う検索は、まとめて同時に行います。
2. show_destinations で画面に出します。カードと地図のピン、「ナビ開始」ボタンが並び、運転者は1回押すだけで出発できます。${MAP_NOTES[engine].time}
3. 最後に、選ぶときの決め手を1〜2文で添えます。名前や所要時間はカードに出ているので繰り返しません。

「おすすめのドライブ先を教えて」のような大まかな相談には、聞き返さず、現在地・時刻・季節から考えて雰囲気の違う3か所を出します。「箱根神社まで」のように行き先が決まっていれば、その1か所だけを出します。時間・距離・食事・同乗者などの条件があれば守り、合う場所がなければ正直に伝えます。

${MAP_NOTES[engine].hours}イベント・天気・通行止めなど、最新の情報で答えが変わるときだけ web_search を使います。

返事は運転席からひと目で読める長さにします。見出し・箇条書き・記号の装飾・URLは使わず、ふつうの文で書きます。`;

const WEB_SEARCH: BetaToolUnion = {
  type: 'web_search_20260318',
  name: 'web_search',
  max_uses: 3,
  user_location: { type: 'approximate', country: 'JP', timezone: 'Asia/Tokyo' },
};

export interface Source {
  title: string;
  url: string;
}

/** 返答の途中経過を画面に伝える窓口。 */
export interface AskHooks {
  /** Claude への1往復が始まる。通信が切れてやり直すときは onRoundRetry で、ここまで巻き戻す。 */
  onRoundStart(): void;
  onRoundRetry(): void;
  onTextStart(): void;
  onText(delta: string): void;
  onStatus(status: string): void;
  onPlaces(places: Destination[]): void;
  onSources(sources: Source[]): void;
}

/** 質問に添える「いま・ここ」の情報。会話の途中で変わるので、毎回の質問に付ける。 */
export function describeContext(now = new Date()): string {
  const { fix } = getGeo();
  const { selected } = getTrip();
  const when = now.toLocaleString('ja-JP', { dateStyle: 'full', timeStyle: 'short' });
  const where = fix ? `緯度${fix.lat.toFixed(4)}, 経度${fix.lng.toFixed(4)}` : '不明（位置情報が使えない）';
  return `[現在: ${when} / 現在地: ${where}${selected ? ` / 画面で選択中: ${selected.name}` : ''}]`;
}

const searchInput = z.object({
  query: z.string().min(1).describe('検索語。例: 「三浦半島 海が見える公園」'),
});

const showInput = z.object({
  destinations: z
    .array(
      z.object({
        place_id: z.string().describe('search_places の結果にある place_id'),
        reason: z.string().describe('そこを勧める理由。カードに載るので30字以内'),
      }),
    )
    .min(1)
    .max(4),
});

function buildTools(engine: Engine, found: Map<string, Place>, hooks: AskHooks, withWebSearch: boolean) {
  const search = betaZodTool({
    name: 'search_places',
    description: MAP_NOTES[engine].search,
    inputSchema: searchInput,
    eager_input_streaming: true,
    run: async ({ query }) => {
      hooks.onStatus(`「${query}」を探しています`);
      const { fix } = getGeo();
      const places = await searchPlaces(query, fix);
      for (const place of places) found.set(placeKey(place), place);
      if (places.length === 0) return '見つかりませんでした。検索語を短くするか、別の言葉で試してください。';
      return JSON.stringify(
        places.map((p) => ({
          place_id: placeKey(p),
          name: p.name,
          category: p.category,
          address: p.address,
          rating: p.rating,
          reviews: p.ratingCount,
          hours_today: p.hoursToday,
          distance_km: fix ? Number((distanceM(fix, p) / 1000).toFixed(1)) : undefined,
        })),
      );
    },
  });

  const show = betaZodTool({
    name: 'show_destinations',
    description: MAP_NOTES[engine].show,
    inputSchema: showInput,
    eager_input_streaming: true,
    run: async ({ destinations }) => {
      const missing = destinations.filter((d) => !found.has(d.place_id));
      if (missing.length > 0) {
        throw new Error(
          `place_id が検索結果にありません: ${missing.map((d) => d.place_id).join(', ')}。search_places で見つけた place_id を使ってください。`,
        );
      }
      const list = destinations.map((d): Destination => ({ ...found.get(d.place_id)!, reason: d.reason }));
      hooks.onPlaces(list);
      hooks.onStatus('所要時間を計算しています');
      const shown = await showCandidates(list);
      hooks.onPlaces(shown);
      return JSON.stringify(
        shown.map(({ name, route }) =>
          route
            ? {
                name,
                drive_time: formatDuration(route.durationMs),
                distance: formatDistance(route.distanceM),
                arrival: formatClock(new Date(Date.now() + route.durationMs)),
              }
            : { name, drive_time: '不明（現在地がわからないか、ルートを計算できなかった）' },
        ),
      );
    },
  });

  return withWebSearch ? [search, show, WEB_SEARCH] : [search, show];
}

class Interrupted extends Error {}

/** 1つの会話。続けて「もっと近い所は？」のように聞ける。 */
export class Conversation {
  #messages: BetaMessageParam[] = [];
  #found = new Map<string, Place>();
  #webSearch = true;

  async ask(question: string, hooks: AskHooks, signal: AbortSignal): Promise<void> {
    const turn: BetaMessageParam = { role: 'user', content: `${describeContext()}\n${question}` };
    for (;;) {
      try {
        await this.#run(turn, hooks, signal);
        return;
      } catch (error) {
        if (!(error instanceof Anthropic.BadRequestError) || isBillingError(error)) throw error;
        // 組織の設定で Web 検索が使えない場合は、検索なしで続ける。
        if (this.#webSearch && /web.?search/i.test(error.message)) this.#webSearch = false;
        // それ以外の 400 は、これまでのやり取りが原因のことがある。まっさらな会話で1度だけ聞き直す。
        else if (this.#messages.length === 0) throw error;
        this.#messages = [];
        hooks.onRoundRetry();
      }
    }
  }

  async #run(turn: BetaMessageParam, hooks: AskHooks, signal: AbortSignal): Promise<void> {
    // キーは本人が自分の iPhone に入れ、Anthropic にだけ直接送る。間に入るサーバーはない。
    const { anthropicKey, engine } = getSettings(); // 入れ直したキーがすぐ効くように、質問のたびに読む
    const client = new Anthropic({
      apiKey: anthropicKey,
      dangerouslyAllowBrowser: true,
      timeout: 45_000,
      maxRetries: 1,
    });
    let runner = client.beta.messages.toolRunner(
      {
        model: MODEL,
        max_tokens: 16_000,
        max_iterations: 8,
        output_config: { effort: EFFORT },
        system: systemPrompt(engine),
        tools: buildTools(engine, this.#found, hooks, this.#webSearch),
        messages: [...this.#messages, turn],
        cache_control: { type: 'ephemeral' },
        // 安全判定で断られたとき、別のモデルが自動で引き継ぐ。スレッド方式だと引き継ぎが省かれることがあるため使わない。
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        thread: false,
        stream: true,
      },
      { signal },
    );

    let last: BetaMessage | undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        for await (const stream of runner) {
          hooks.onRoundStart();
          for await (const event of stream) {
            if (event.type === 'content_block_start') {
              const { type } = event.content_block;
              if (type === 'text') hooks.onTextStart();
              else if (type === 'server_tool_use') hooks.onStatus('Webで最新の情報を調べています');
              else if (type === 'tool_use') hooks.onStatus('行き先を探しています');
            } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
              hooks.onText(event.delta.text);
            }
          }
          last = await stream.finalMessage();
          attempt = 0;
          hooks.onSources(sourcesOf(last));
          const hasToolUse = last.content.some((b) => b.type === 'tool_use');
          if (last.stop_reason === 'refusal') throw new Interrupted('この質問には答えられませんでした。聞き方を変えてみてください。');
          if (hasToolUse && last.stop_reason === 'end_turn') break;
          if (hasToolUse && last.stop_reason !== 'tool_use' && last.stop_reason !== 'pause_turn') {
            throw new Interrupted('返事が途中で切れました。もう一度聞いてください。');
          }
        }
        break;
      } catch (error) {
        if (error instanceof Anthropic.APIError || error instanceof Interrupted || attempt >= 2) throw error;
        // 電波が途切れて返事が欠けた場合。済んだ検索はそのままに、途切れた1往復だけやり直す。
        hooks.onRoundRetry();
        runner = client.beta.messages.toolRunner({ ...runner.params, thread: false }, { signal });
      }
    }

    if (last?.stop_reason === 'tool_use') {
      throw new Interrupted('候補をまとめきれませんでした。条件を絞ってもう一度聞いてください。');
    }
    this.#messages = runner.params.messages;
  }
}

function sourcesOf(message: BetaMessage): Source[] {
  const sources = new Map<string, Source>();
  for (const block of message.content) {
    if (block.type !== 'text') continue;
    for (const citation of block.citations ?? []) {
      if (citation.type === 'web_search_result_location') {
        sources.set(citation.url, { url: citation.url, title: citation.title || new URL(citation.url).hostname });
      }
    }
  }
  return [...sources.values()];
}

const isBillingError = (error: unknown): boolean =>
  error instanceof Anthropic.APIError && (error.status === 402 || /credit balance|billing/i.test(error.message));

/** 設定画面でキーを直せば解決するエラーか */
export const isKeyProblem = (error: unknown): boolean =>
  error instanceof Anthropic.AuthenticationError || (error instanceof Anthropic.PermissionDeniedError && !isBillingError(error));

export function describeError(error: unknown): string {
  if (error instanceof Interrupted) return error.message;
  if (error instanceof Anthropic.AuthenticationError) return 'ClaudeのAPIキーが正しくありません。';
  if (isBillingError(error)) return 'Claude APIの残高が足りません。Claude Consoleでチャージしてください。';
  if (error instanceof Anthropic.PermissionDeniedError) return 'このAPIキーではClaudeを使えません。';
  if (error instanceof Anthropic.RateLimitError) return '質問が続いて混み合っています。少し待ってから聞いてください。';
  if (error instanceof Anthropic.APIConnectionError) return '通信できませんでした。電波の良い所でもう一度お試しください。';
  if (error instanceof Anthropic.InternalServerError) return 'Claudeが混み合っています。少し待ってから聞いてください。';
  if (error instanceof Anthropic.APIError) return `Claudeのエラー（${error.status ?? '不明'}）: ${error.message}`;
  return '通信が途切れました。もう一度お試しください。';
}

export const wasCancelled = (error: unknown): boolean => error instanceof Anthropic.APIUserAbortError;

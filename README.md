# Drive Deck

車のホルダーに置いた iPhone で使う、ドライブ用の1画面アプリです。

- **地図と案内** — 行き先を検索するか地図を押して「ナビ開始」。次に曲がる所を「**3つ目の信号を右**」「**左の入口から高速へ**」のように大きく出し、そこまでの信号には番号を付けて地図に並べます。道を外れると、新しい道を自動で探します。
- **Spotify** — 自分のプレイリストを開く、曲を検索する、止める・送る、がこの画面でできます。
- **Claude** — 「おすすめのドライブ先を教えて」と聞くと、候補が地図とカードに並びます。カードの「ナビ開始」を押せば出発です。

縦向きは上から案内・地図・音楽、横向きは左に大きな地図、右に案内と音楽が並びます。色は白と黒が基調で、進む道と現在地だけが赤です。昼は白い地図、日が沈むと黒い地図になります（設定で固定できます）。

Mac も App Store も使いません。Safari で開いてホーム画面に追加すると、全画面のアプリとして動きます。

## iPhone に入れる

1. Safari で <https://naza091011.github.io/drive-deck/> を開く
2. 共有ボタン（見当たらなければ右下の「…」→「共有」）→「ホーム画面に追加」（見当たらなければ「その他」の中）→「追加」
3. **できたアイコンから**開き、「現在地をオンにする」を押す（Safari とは設定が共有されません）

地図と案内はこれだけで使えます。Spotify と Claude は、設定で一度だけつなぎます。

| つなぐもの | 必要なもの | 費用 |
| --- | --- | --- |
| Spotify | [開発者ページ](https://developer.spotify.com/dashboard)で作る Client ID。Redirect URI には設定画面に出るアドレスを登録 | 追加料金なし（Spotify Premium に入っていることが条件） |
| Claude（任意） | [Claude Console](https://platform.claude.com/settings/keys) の API キー | 入れなければ無料。入れると、Claude の月額契約とは別に使った分だけ |

Claude のキーがなくても使えます。その場合は、質問と現在地を添えて Claude のアプリが開き、答えに付いたリンクから Google マップで案内を始めます。

## 2種類の地図

設定の「地図」で切り替えます。Google の規約で、曲がる所の案内を Google の地図の上に自分で作ることはできないため、2つに分けています。

| | 信号の案内つき（はじめの設定） | Google マップ |
| --- | --- | --- |
| 曲がる所・信号の数・車線 | この画面に出る | 出ない（「ナビ開始」で Google マップのアプリが開く） |
| 渋滞 | わからない | わかる |
| 場所の検索 | 名前・住所・種類で探せるが、店は少なめ | 多い |
| 用意するもの | なし | [Maps Demo Key](https://mapsplatform.google.com/maps-demo-key/)（個人の Google アカウントで作成。無料・カード登録なし） |
| 地図のもと | OpenStreetMap | Google |

信号の案内つきの地図でも、行き先を選んだ後の「Googleマップで案内する」から、いつでも Google マップの案内に替えられます。

## 知っておくこと

- **信号の数は目安です。** OpenStreetMap に載っていない信号は数えられないので、実際より少ないことがあります。距離・交差点の名前・標識も一緒に見て、いつも実際の信号と標識に従ってください。
- **所要時間に渋滞は入りません**（信号の案内つきの地図）。声の案内もありません。
- **送られるもの:** 道を計算するときは現在地と行き先が [FOSSGIS の Valhalla](https://valhalla1.openstreetmap.de/) に、検索するときは言葉と現在地が [Nominatim](https://nominatim.openstreetmap.org/) か[国土地理院](https://www.gsi.go.jp/)に送られます。地図の絵は [OpenFreeMap](https://openfreemap.org/) から届きます。
- **どれも寄付などで動く無料の公共サービスです。** 個人が使う範囲にとどめてください。検索には [Nominatim の利用の決まり](https://operations.osmfoundation.org/policies/nominatim/)があり、1秒に1回まで、打っている途中の自動検索は禁止、出典の表示が必要、まとまった量の検索も禁止です。アプリはこれを守るように作ってありますが、守らない使い方をすると止められます。大勢に配るなら、自分でサーバーを用意してください。
- **Google マップを無料のまま使うなら、Google Cloud で請求先（カード）を登録しないでください。** お試し用のキーは、地図・検索・ルート計算がそれぞれ1日100回まで。超えても翌日まで止まるだけで、請求はされません。
- **Spotify は半年ごとにつなぎ直しが必要です。** Spotify 側の決まりで、ログインの期限が6か月だからです。
- **Claude に送るもの:** 質問、現在地、日時、選択中の行き先。曲やプレイリストは送りません。Anthropic に最長30日保存されます。安全上の理由で答えられない質問は、別の Claude モデルが自動で引き継ぎます。Web 検索を使うと、1,000回あたり10ドルが加わります。
- **キーは iPhone の中にだけ保存され**、それぞれのサービスに直接送られます。このリポジトリには入りません。同じ `github.io` の下に、信用できないページは置かないでください。

## うまくいかないとき

| 症状 | 対処 |
| --- | --- |
| 「現在地が使えないとき」と出る | iPhone の設定 → プライバシーとセキュリティ → 位置情報サービス をオンにし、一覧の「Safari の Web サイト」（あれば「Drive Deck」も）で「使用中」と付くほうを選ぶ。それでもだめなら、同じ画面の下の「システムサービス」を開き、アプリの中で Web を見るときの項目があればオンにする。その後、アプリの「直したので、もう一度」→「現在地をオンにする」 |
| 「Spotifyをつなぎ直してください」 | プレイリストを開けるようにする前につないだため。「つなぎ直す」→「同意する」を一度だけ押す |
| Spotify のログイン後、Safari に戻ってしまう | 表示されたコードをコピーし、Drive Deck の設定で「コードを貼り付け」を押す |
| 曲を選んでも「Spotifyが起きていません」 | 「開く」で Spotify を開き、一度再生する |
| 店が見つからない | 地名を足す（「箱根 カフェ」）、住所で探す、または設定で Google マップに替える |
| 「電波が弱いため、地図を表示できません」 | 案内はそのまま続きます。電波が戻ると地図も出ます |
| 「ナビ開始」で Google マップが開かない | 少し待つと出る「アプリで開く」を押す。次からはその方法になります（設定の「Googleマップの開き方」でも変更可） |
| 「Googleのキーが使えません」 | キーを貼り直す。作った直後は、使えるまで数分かかることがあります |

## 開発

```bash
npm install
npm run dev     # 開発用サーバー
npm test        # 計算部分のテスト
npm run build   # 型の確認とビルド（dist/）
npm run e2e     # iPhone の大きさで画面を操作するテスト。先に build。Playwright が必要
```

画面テストは、本物の地図に、記録しておいた道のりと、模擬の GPS・検索・Spotify・Claude を組み合わせて動きます。キーは要りません。

| 場所 | 中身 |
| --- | --- |
| `src/components/` | 画面（地図、案内、音楽、Claude、検索、設定） |
| `src/lib/osm/` | 信号の案内つきの地図。ルート計算（`valhalla.ts`）、信号を数える（`lights.ts`）、案内の言葉（`guidance.ts`）、道の上の位置（`track.ts`）、検索（`search.ts`） |
| `src/lib/drive.ts` | 走行中の案内と、道を外れたときの引き直し |
| `src/lib/google.ts` / `nav.ts` | Google の地図・検索・ルート / Google マップを開くリンク |
| `src/lib/spotify*.ts` | 再生の連動、ログイン、プレイリストと検索 |
| `src/lib/claude.ts` | Claude への指示と、行き先を画面に出すツール |
| `src/sw.js` | 電波のない所でも起動して、案内を続けるための保存 |
| `scripts/lights.py` | 全国の信号と出入口のデータ（`public/lights/`）を作り直す。年に1度ほどで十分 |

## データと使用条件

- 地図・道・信号・場所: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)（ODbL 1.0）。地図の絵は [OpenFreeMap](https://openfreemap.org/) と © [OpenMapTiles](https://www.openmaptiles.org/)
- `public/lights/` は、[Overture Maps](https://overturemaps.org/) がまとめた OpenStreetMap のデータから作ったもので、[ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) で使えます
- 住所の検索: [国土地理院](https://www.gsi.go.jp/)
- 地図を描く部品: [MapLibre GL JS](https://maplibre.org/)（BSD 3-Clause）

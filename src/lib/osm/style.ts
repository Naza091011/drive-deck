import type {
  ExpressionSpecification as Expression,
  LayerSpecification as Layer,
  StyleSpecification,
} from 'maplibre-gl';
import type { Theme } from '../theme';

/**
 * 地図の見た目。タイルは OpenFreeMap（無料・キーなし）。
 * 白と黒が基調。大きな道ほど太く、昼は濃く、夜は明るくする。色を付けるのは、進む道と高速の標識だけ。
 */
export const TILES = 'https://tiles.openfreemap.org/planet';

export const CREDIT = [
  { label: '© OpenStreetMap contributors', href: 'https://www.openstreetmap.org/copyright' },
  { label: 'OpenFreeMap', href: 'https://openfreemap.org/' },
  { label: '© OpenMapTiles', href: 'https://www.openmaptiles.org/' },
];

/** 進む道の色。styles.css の --way と同じにする。 */
export const WAY = { day: '#e3121f', night: '#ff3b40' };

const DAY = {
  land: '#f1f1f1',
  built: '#ebebeb',
  wood: '#dedede',
  grass: '#e5e5e5',
  sand: '#eaeaea',
  water: '#c3c7ca',
  building: '#dddddd',
  minor: '#ffffff',
  minorEdge: '#c6c6c6',
  local: '#ffffff',
  localEdge: '#8c8c8c',
  national: '#c2c2c2',
  nationalEdge: '#6a6a6a',
  highway: '#7b7b7b',
  highwayEdge: '#303030',
  rail: '#8f8f8f',
  text: '#111111',
  dim: '#4a4a4a',
  halo: '#ffffff',
  waterText: '#4a4a4a',
};

/** 夜は、道がはっきり見えるように、地面を真っ黒にはしない。 */
const NIGHT: typeof DAY = {
  land: '#1c1c1c',
  built: '#212121',
  wood: '#2b2b2b',
  grass: '#272727',
  sand: '#2a2a2a',
  water: '#050505',
  building: '#2c2c2c',
  minor: '#666666',
  minorEdge: '#0f0f0f',
  local: '#868686',
  localEdge: '#0f0f0f',
  national: '#a3a3a3',
  nationalEdge: '#0f0f0f',
  highway: '#b4b4b4',
  highwayEdge: '#0f0f0f',
  rail: '#5e5e5e',
  text: '#ffffff',
  dim: '#d4d4d4',
  halo: '#0f0f0f',
  waterText: '#a8a8a8',
};

const kind: Expression = ['get', 'class'];
const isClass = (...names: string[]): Expression => ['match', kind, names, true, false];
const at = (brunnel: 'tunnel' | 'bridge' | 'ground'): Expression =>
  brunnel === 'ground' ? ['!', ['match', ['get', 'brunnel'], ['tunnel', 'bridge'], true, false]] : ['==', ['get', 'brunnel'], brunnel];

const ROADS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'track'];

/** 道の種類ごとの太さ（px）。ズームごとに、上の ROADS と同じ順で並べる。 */
const WIDTHS: [zoom: number, ...widths: number[]][] = [
  [6, 1, 0.7, 0.4, 0, 0, 0, 0, 0],
  [9, 2, 1.5, 1, 0.6, 0.4, 0, 0, 0],
  [12, 4.2, 3.6, 3.2, 2.4, 1.8, 0.6, 0, 0],
  [14, 7.5, 7, 6.5, 5.5, 4.6, 2.8, 1.2, 0.8],
  [16, 16, 15, 14, 12.5, 11, 7.5, 4, 2.5],
  [18, 40, 38, 36, 32, 28, 20, 10, 6],
];

/** 出入口などの坂は、本線の6割の太さにする。`edge` は縁取りの分。 */
function width(edge: number): Expression {
  const stops = WIDTHS.flatMap(([zoom, ...widths]) => {
    const pick = (share: number): Expression =>
      ['match', kind, ...ROADS.flatMap((name, i) => [name, widths[i]! > 0 ? widths[i]! * share + edge * Math.min(1, zoom / 13) : 0]), 0] as unknown as Expression;
    return [zoom, ['case', ['==', ['get', 'ramp'], 1], pick(0.6), pick(1)]];
  });
  return ['interpolate', ['exponential', 1.5], ['zoom'], ...stops] as unknown as Expression;
}

const NAME: Expression = ['coalesce', ['get', 'name:ja'], ['get', 'name:nonlatin'], ['get', 'name'], ''];

/** 目的地になる施設と、道の目印。値は [記号, 見えはじめるズーム]。 */
export const POI: Record<string, [mark: string, zoom: number]> = {
  convenience: ['コ', 15],
  fuel: ['油', 14.5],
  parking: ['P', 15.5],
  toilets: ['WC', 15.5],
  supermarket: ['ス', 15],
  restaurant: ['食', 16],
  fast_food: ['食', 16],
  cafe: ['茶', 16],
  lodging: ['宿', 15.5],
  hospital: ['病', 14.5],
  police: ['交', 15.5],
  post: ['〒', 16],
  school: ['文', 15.5],
  shrine: ['神', 15],
  temple: ['寺', 15],
  attraction: ['名', 14],
  museum: ['博', 14.5],
  castle: ['城', 13.5],
  park: ['園', 15],
  bath: ['湯', 14.5],
  viewpoint: ['展', 14],
  services: ['休', 12],
  station: ['駅', 13],
  harbor: ['港', 14],
};

/** タイルの分類を、上の種類にまとめる。 */
const poiKind: Expression = [
  'match',
  ['get', 'subclass'],
  ['convenience'], 'convenience',
  ['fuel', 'charging_station'], 'fuel',
  ['parking'], 'parking',
  ['toilets'], 'toilets',
  ['supermarket', 'mall', 'department_store'], 'supermarket',
  ['restaurant'], 'restaurant',
  ['fast_food', 'food_court'], 'fast_food',
  ['cafe'], 'cafe',
  ['hotel', 'motel', 'guest_house', 'hostel', 'ryokan'], 'lodging',
  ['hospital'], 'hospital',
  ['police'], 'police',
  ['post_office'], 'post',
  ['school', 'college', 'university'], 'school',
  ['attraction', 'theme_park', 'zoo', 'aquarium'], 'attraction',
  ['museum', 'gallery'], 'museum',
  ['castle'], 'castle',
  ['park', 'garden'], 'park',
  ['public_bath', 'spa'], 'bath',
  ['viewpoint'], 'viewpoint',
  ['services', 'rest_area'], 'services',
  ['ferry_terminal', 'marina'], 'harbor',
  ['shinto'], 'shrine',
  ['buddhist'], 'temple',
  ['station', 'halt'], 'station',
  '',
] as unknown as Expression;

/** 走っている間も出す、道の目印。ほかの施設は道を見えにくくするので隠す。 */
const LANDMARKS = ['convenience', 'fuel', 'fast_food', 'supermarket', 'station', 'services'];

export const poiFilter = (driving: boolean): Expression =>
  [
    'any',
    ...Object.entries(POI)
      .filter(([name]) => !driving || LANDMARKS.includes(name))
      .map(([name, [, zoom]]) => ['all', ['==', poiKind, name], ['>=', ['zoom'], zoom]]),
  ] as unknown as Expression;

export function mapStyle(theme: Theme): StyleSpecification {
  const c = theme === 'day' ? DAY : NIGHT;
  const roadColor: Expression = ['match', kind, 'motorway', c.highway, ['trunk', 'primary'], c.national, ['secondary', 'tertiary'], c.local, c.minor];
  const roadEdge: Expression = ['match', kind, 'motorway', c.highwayEdge, ['trunk', 'primary'], c.nationalEdge, ['secondary', 'tertiary'], c.localEdge, c.minorEdge];
  const rank: Expression = ['match', kind, ...ROADS.flatMap((name, i) => [name, ROADS.length - i]), 0] as unknown as Expression;

  const roads = (place: 'tunnel' | 'ground' | 'bridge'): Layer[] => {
    const filter: Expression = ['all', isClass(...ROADS), at(place)];
    const round = place === 'ground' ? 'round' : 'butt';
    const faded = place === 'tunnel' ? 0.45 : 1;
    return [
      {
        id: `${place}-edge`,
        type: 'line',
        source: 'tiles',
        'source-layer': 'transportation',
        filter,
        minzoom: 8,
        layout: { 'line-cap': 'butt', 'line-join': 'round', 'line-sort-key': rank },
        paint: {
          'line-color': roadEdge,
          'line-width': width(2.2),
          'line-opacity': faded,
          ...(place === 'tunnel' ? { 'line-dasharray': [0.4, 0.3] } : {}),
        },
      },
      {
        id: `${place}-road`,
        type: 'line',
        source: 'tiles',
        'source-layer': 'transportation',
        filter,
        minzoom: 5,
        layout: { 'line-cap': round, 'line-join': 'round', 'line-sort-key': rank },
        paint: { 'line-color': roadColor, 'line-width': width(0), 'line-opacity': faded },
      },
    ];
  };

  const area = (id: string, layer: string, filter: Expression, color: string, opacity = 1, minzoom = 0): Layer => ({
    id,
    type: 'fill',
    source: 'tiles',
    'source-layer': layer,
    filter,
    minzoom,
    paint: { 'fill-color': color, 'fill-opacity': opacity, 'fill-antialias': false },
  });
  const words = { 'text-color': c.text, 'text-halo-color': c.halo, 'text-halo-width': 1.8 };
  const bold = ['Noto Sans Bold'];
  const regular = ['Noto Sans Regular'];

  const ref: Expression = ['get', 'route_1_ref'];
  const shield = (id: 'kendo' | 'kokudo' | 'kosoku', networks: string[], minzoom: number): Layer => ({
    id,
    type: 'symbol',
    source: 'tiles',
    'source-layer': 'transportation_name',
    minzoom,
    filter: [
      'all',
      ['match', ['get', 'route_1_network'], networks, true, false],
      ['has', 'route_1_ref'],
      ['<=', ['length', ref], 4],
      // 国道に分類されていても、E16 のような番号は高速
      ...(id === 'kosoku' ? [] : [['>', ['to-number', ref, 0], 0] as Expression]),
    ] as unknown as Expression,
    layout: {
      'symbol-placement': 'line',
      'symbol-spacing': 260,
      'icon-image': ['concat', `${theme}-${id}-`, ref],
      'icon-rotation-alignment': 'viewport',
      'icon-pitch-alignment': 'viewport',
      'icon-padding': 12,
    },
  });
  const settlement = (id: string, classes: string[], size: Expression | number, minzoom: number, maxzoom: number, strong: boolean): Layer => ({
    id,
    type: 'symbol',
    source: 'tiles',
    'source-layer': 'place',
    minzoom,
    maxzoom,
    filter: isClass(...classes),
    layout: {
      'text-field': NAME,
      'text-font': strong ? bold : regular,
      'text-size': size,
      'text-max-width': 8,
      'symbol-sort-key': ['get', 'rank'],
      'text-padding': 6,
    },
    paint: strong ? words : { ...words, 'text-color': c.dim },
  });

  const empty = { type: 'geojson' as const, data: { type: 'FeatureCollection' as const, features: [] } };
  const routeWidth = (extra: number): Expression =>
    ['interpolate', ['exponential', 1.4], ['zoom'], 6, 4 + extra, 12, 6.5 + extra, 15, 10 + extra, 18, 19 + extra * 1.4] as unknown as Expression;

  return {
    version: 8,
    sources: {
      tiles: { type: 'vector', url: TILES },
      'route-far': empty,
      'route-near': empty,
      turn: empty,
      lights: empty,
      labels: empty,
    },
    layers: [
      { id: 'land', type: 'background', paint: { 'background-color': c.land } },
      area('built', 'landuse', isClass('residential', 'commercial', 'retail', 'industrial', 'suburb', 'quarter', 'neighbourhood'), c.built),
      area('wood', 'landcover', isClass('wood'), c.wood, 0.9),
      area('grass', 'landcover', isClass('grass', 'farmland', 'wetland'), c.grass, 0.7),
      area('sand', 'landcover', isClass('sand'), c.sand),
      area('water', 'water', ['!=', ['get', 'brunnel'], 'tunnel'], c.water),
      {
        id: 'river',
        type: 'line',
        source: 'tiles',
        'source-layer': 'waterway',
        minzoom: 10,
        filter: ['!=', ['get', 'brunnel'], 'tunnel'],
        paint: { 'line-color': c.water, 'line-width': ['interpolate', ['exponential', 1.4], ['zoom'], 10, 0.6, 14, 2, 18, 8] },
      },
      {
        id: 'runway',
        type: 'line',
        source: 'tiles',
        'source-layer': 'aeroway',
        minzoom: 11,
        filter: isClass('runway', 'taxiway'),
        paint: { 'line-color': c.building, 'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 11, 2, 16, 30] },
      },
      area('building', 'building', ['literal', true] as unknown as Expression, c.building, 0.8, 15),

      ...roads('tunnel'),
      {
        id: 'path',
        type: 'line',
        source: 'tiles',
        'source-layer': 'transportation',
        minzoom: 16,
        filter: isClass('path'),
        paint: { 'line-color': c.minorEdge, 'line-width': 1.4, 'line-dasharray': [2, 2] },
      },
      ...roads('ground'),
      {
        id: 'rail',
        type: 'line',
        source: 'tiles',
        'source-layer': 'transportation',
        minzoom: 11,
        filter: ['all', isClass('rail', 'transit'), ['!=', ['get', 'brunnel'], 'tunnel'], ['!', ['has', 'service']]],
        paint: { 'line-color': c.rail, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1, 16, 3.4] },
      },
      {
        id: 'rail-stripe',
        type: 'line',
        source: 'tiles',
        'source-layer': 'transportation',
        minzoom: 13,
        filter: ['all', isClass('rail', 'transit'), ['!=', ['get', 'brunnel'], 'tunnel'], ['!', ['has', 'service']]],
        paint: { 'line-color': c.halo, 'line-width': ['interpolate', ['linear'], ['zoom'], 13, 0.8, 16, 1.8], 'line-dasharray': [4, 4] },
      },
      ...roads('bridge'),

      /* 案内する道 */
      ...(['route-far', 'route-near'] as const).map(
        (source): Layer => ({
          id: `${source}-edge`,
          type: 'line',
          source,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#ffffff', 'line-width': routeWidth(5) },
        }),
      ),
      ...(['route-far', 'route-near'] as const).map(
        (source): Layer => ({
          id: source,
          type: 'line',
          source,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': WAY[theme], 'line-width': routeWidth(0) },
        }),
      ),
      {
        id: 'turn-line',
        type: 'line',
        source: 'turn',
        filter: ['==', ['geometry-type'], 'LineString'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['exponential', 1.4], ['zoom'], 13, 3, 18, 11] },
      },
      {
        id: 'turn-head',
        type: 'symbol',
        source: 'turn',
        filter: ['==', ['geometry-type'], 'Point'],
        layout: {
          'icon-image': `${theme}-arrowhead`,
          'icon-size': ['interpolate', ['exponential', 1.4], ['zoom'], 13, 0.45, 18, 1.4],
          'icon-rotate': ['get', 'bearing'],
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      },

      /* 名前 */
      {
        id: 'road-name',
        type: 'symbol',
        source: 'tiles',
        'source-layer': 'transportation_name',
        minzoom: 13.5,
        filter: ['all', isClass('trunk', 'primary', 'secondary', 'tertiary', 'minor'), ['!=', NAME, '']],
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 420,
          'text-field': NAME,
          'text-font': regular,
          'text-size': ['interpolate', ['linear'], ['zoom'], 13, 11, 17, 14],
          'text-padding': 8,
        },
        paint: { ...words, 'text-color': c.dim },
      },
      {
        id: 'river-name',
        type: 'symbol',
        source: 'tiles',
        'source-layer': 'waterway',
        minzoom: 13,
        filter: ['!=', NAME, ''],
        layout: { 'symbol-placement': 'line', 'symbol-spacing': 500, 'text-field': NAME, 'text-font': regular, 'text-size': 12 },
        paint: { ...words, 'text-color': c.waterText },
      },
      {
        id: 'water-name',
        type: 'symbol',
        source: 'tiles',
        'source-layer': 'water_name',
        minzoom: 7,
        layout: { 'text-field': NAME, 'text-font': regular, 'text-size': 13, 'text-max-width': 8 },
        paint: { ...words, 'text-color': c.waterText },
      },
      {
        id: 'poi',
        type: 'symbol',
        source: 'tiles',
        'source-layer': 'poi',
        minzoom: 12,
        filter: poiFilter(false),
        layout: {
          'icon-image': ['concat', `${theme}-poi-`, poiKind],
          'text-field': NAME,
          'text-font': regular,
          'text-size': 11.5,
          'text-anchor': 'top',
          'text-offset': [0, 0.95],
          'text-max-width': 8,
          'text-optional': true,
          'symbol-sort-key': ['get', 'rank'],
          'icon-padding': 4,
        },
        paint: { ...words, 'text-color': c.dim },
      },
      settlement('hamlet', ['quarter', 'neighbourhood', 'hamlet', 'isolated_dwelling', 'village'], 12, 13, 17, false),
      settlement('suburb', ['suburb', 'town_block'], 13.5, 11.5, 16, false),
      settlement('town', ['town', 'island'], 15, 8, 15, true),
      settlement('city', ['city'], ['interpolate', ['linear'], ['zoom'], 5, 12, 11, 19] as unknown as Expression, 4, 14, true),
      settlement('state', ['state', 'province'], 14, 4, 7, false),
      shield('kendo', ['JP:prefectural'], 12),
      shield('kokudo', ['JP:national', 'JP:NationalSpur'], 9.5),
      shield('kosoku', ['JP:national:expressway', '首都高速道路', '阪神高速道路', '名古屋高速道路', '福岡高速道路', '北九州高速道路', '広島高速道路'], 7),
      {
        id: 'junction',
        type: 'symbol',
        source: 'tiles',
        'source-layer': 'transportation_name',
        minzoom: 12,
        filter: ['all', isClass('motorway', 'trunk'), ['==', ['get', 'subclass'], 'junction'], ['!=', NAME, '']],
        layout: {
          'icon-image': `${theme}-plate`,
          'icon-text-fit': 'both',
          'icon-text-fit-padding': [2, 5, 2, 5],
          'text-field': NAME,
          'text-font': bold,
          'text-size': 12,
          'text-max-width': 12,
          'icon-padding': 6,
        },
        paint: { 'text-color': '#ffffff' },
      },
      /* 自分で付けたラベル。印は必ず出し、名前は場所が空いていれば出す。 */
      {
        id: 'label',
        type: 'symbol',
        source: 'labels',
        minzoom: 7,
        layout: {
          'icon-image': ['concat', `${theme}-label-`, ['get', 'kind']],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.6, 13, 1],
          'icon-allow-overlap': true,
          'text-field': ['step', ['zoom'], '', 9, ['get', 'name']],
          'text-font': bold,
          'text-size': 13.5,
          'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
          'text-radial-offset': 1.15,
          'text-justify': 'auto',
          'text-max-width': 9,
          'text-optional': true,
          'symbol-sort-key': ['get', 'order'],
        },
        paint: { ...words, 'text-halo-width': 2.2 },
      },
      {
        id: 'lights',
        type: 'symbol',
        source: 'lights',
        minzoom: 12.5,
        layout: {
          'icon-image': ['concat', `${theme}-`, ['case', ['get', 'turn'], 'turn-', 'light-'], ['to-string', ['get', 'n']]],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 13, 0.7, 16, 1],
          'icon-anchor': 'bottom',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'symbol-sort-key': ['-', 0, ['get', 'n']],
        },
      },
    ],
  };
}

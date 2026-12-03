'use strict';

// 女性トイレマップ（非公式）
// 喫煙所マップと同じ方式: 全国データ（OSM＋世田谷区オープンデータ）を JSON で同梱し、
// Service Worker で端末に保持、端末内で近い順に探して Leaflet に表示する。通信は地図タイルだけ。

const JAPAN_CENTER = [35.68, 139.69];
const JAPAN_ZOOM = 11;
const LOCATED_ZOOM = 16;
const LIST_MAX = 30; // 一覧に出す件数（喫煙所マップと同じ）
const LOCAL_SEARCH_DEG = 0.45; // 一覧・最寄りの探索範囲（約50km、喫煙所マップと同じ）
const PIN_MAX = 800; // 画面内に一度に置くピンの上限（喫煙所マップと同じ）
const FOLLOW_RESUME_MS = 10000; // 10秒ルール: 最後の操作から10秒で現在地への追従を再開する

// データの男女ビット・設備ビット・出典ビット（tools/build_data.py と同じ）
const F_FEMALE = 1, F_UNISEX = 2, F_UNKNOWN = 4;
const A_WHEEL = 1, A_CHANGE = 2, A_FEE = 4;
const S_OSM = 1, S_SETAGAYA = 2;

const el = {
  status: document.getElementById('status'),
  geoStatus: document.getElementById('geoStatus'),
  nearest: document.getElementById('nearest'),
  locate: document.getElementById('locate'),
  empty: document.getElementById('empty'),
  follow: document.getElementById('follow'),
  listTitle: document.getElementById('listTitle'),
  items: document.getElementById('items'),
  mapBox: document.getElementById('map'),
};

const state = { data: null, pos: null, selected: null };

const map = L.map('map', { zoomControl: true }).setView(JAPAN_CENTER, JAPAN_ZOOM);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
}).addTo(map);

const markers = new Map(); // 地点番号 -> marker
const pinIcons = {};
let userMarker = null;

// ---------- 記録（動作確認用） ----------
const log = [];
function logEvent(event, detail = {}) {
  const entry = { t: Date.now(), event, ...detail };
  log.push(entry);
  if (log.length > 500) log.shift();
  console.info('[女性トイレマップ]', event, detail);
}

// ---------- データ ----------
const dataReady = fetch('./data/toilets-jp.json', { signal: AbortSignal.timeout(15000) })
  .then((res) => (res.ok ? res.json() : null))
  .then((data) => {
    if (!data || !Array.isArray(data.points)) throw new Error('bad data');
    state.data = data;
    render();
    return data;
  })
  .catch(() => {
    setStatus('データを読み込めませんでした。通信できる場所で一度開き直してください。');
    return null;
  });

function pointAt(i) {
  const p = state.data.points[i];
  return {
    id: i,
    lat: p[0] / 1e5,
    lon: p[1] / 1e5,
    name: p[2] || '公衆トイレ',
    gender: p[3],
    attrs: p[4],
    hours: p[5] >= 0 ? state.data.hours[p[5]] : null,
    src: p[6],
    extra: p[7] >= 0 ? state.data.extras[p[7]] : null,
  };
}

// ---------- 描画 ----------
const SVG_PERSON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="4.5" r="2.6" fill="#fff"/>' +
  '<path d="M9.6 8h4.8l3 8h-3v6h-1.6v-6h-1.6v6H9.6v-6h-3z" fill="#fff"/></svg>';

function pinIcon(ok) {
  const key = ok ? 'ok' : 'unknown';
  if (!pinIcons[key]) {
    pinIcons[key] = L.divIcon({
      className: `wt-pin g-${key}`,
      html: SVG_PERSON,
      iconSize: [28, 28],
      popupAnchor: [0, -14],
    });
  }
  return pinIcons[key];
}

function genderText(item) {
  const parts = [];
  if (item.gender & F_FEMALE) parts.push('女性用あり');
  if (item.gender & F_UNISEX) parts.push('男女共用');
  return parts.length ? parts.join('・') : null;
}

function popupNode(item) {
  const wrap = document.createElement('div');
  wrap.className = 'popup';
  const line = (text, cls) => {
    const p = document.createElement('p');
    if (cls) p.className = cls;
    p.textContent = text;
    wrap.appendChild(p);
  };
  line(item.name, 'title');
  if (state.pos) line(`現在地から ${formatDistance(haversine(state.pos, item))}`);
  const g = genderText(item);
  if (g) {
    const viaWard = item.extra && !(item.src & S_OSM && item.gender & F_FEMALE);
    line(viaWard && item.gender === F_UNISEX ? '男女共用（車椅子対応トイレ）' : g);
  } else {
    line('男女の別は未確認（地図データに記載がありません）', 'warn');
  }
  if (item.attrs & A_WHEEL) line('車椅子対応');
  if (item.attrs & A_CHANGE) line('おむつ交換台あり');
  if (item.hours) line(`営業時間: ${item.hours}`);
  if (item.attrs & A_FEE) line('有料');
  if (item.extra) {
    const ex = item.extra;
    if (ex.k === 'facility') line(`${ex.c || '公共施設'}の中のトイレ（施設の開いている時間のみ）`);
    if (ex.w) line(`場所: ${ex.w}`);
    if (ex.n) line(`区の資料の備考: ${ex.n}`, 'warn');
  }
  const srcs = [];
  if (item.src & S_OSM) srcs.push('OpenStreetMap');
  if (item.src & S_SETAGAYA) srcs.push('世田谷区オープンデータ（CC BY 4.0）');
  line(`出典: ${srcs.join(' ＋ ')}`, 'src');
  const go = document.createElement('a');
  go.className = 'popup-go';
  go.href = mapsUrl(item);
  go.target = '_blank';
  go.rel = 'noopener';
  go.textContent = 'ここへ行く（Googleマップで経路案内）';
  wrap.appendChild(go);
  return wrap;
}

function mapsUrl(item) {
  return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(`${item.lat},${item.lon}`);
}

function isOk(p) {
  return (p[3] & (F_FEMALE | F_UNISEX)) !== 0;
}

function render() {
  if (!state.data) return;
  const pts = state.data.points;
  const b = map.getBounds().pad(0.1);
  const s = b.getSouth() * 1e5, n = b.getNorth() * 1e5, w = b.getWest() * 1e5, e = b.getEast() * 1e5;
  const c = map.getCenter();
  const inView = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p[0] < s || p[0] > n || p[1] < w || p[1] > e) continue;
    inView.push(i);
  }
  if (inView.length > PIN_MAX) {
    // 多すぎるときは、女性用・男女共用を優先し、次に画面中央に近い順
    const d = (i) => (pts[i][0] / 1e5 - c.lat) ** 2 + (pts[i][1] / 1e5 - c.lng) ** 2 + (isOk(pts[i]) ? 0 : 1);
    inView.sort((a, b2) => d(a) - d(b2));
    inView.length = PIN_MAX;
  }
  renderMarkers(inView);
  const strictInView = inView.some((i) => map.getBounds().contains([pts[i][0] / 1e5, pts[i][1] / 1e5]));
  el.empty.hidden = strictInView;
  renderList();
  setStatus(`表示中 ${inView.length}件／全国 ${pts.length}件を内蔵（データ作成 ${state.data.built}）${state.pos ? '' : '（現在地なし：地図を動かして探せます）'}`);
  updateNearestButton();
}

function renderMarkers(ids) {
  const want = new Set(ids);
  for (const [id, marker] of markers) {
    if (want.has(id)) continue;
    if (marker.isPopupOpen()) continue; // 開いているポップアップは消さない
    marker.remove();
    markers.delete(id);
  }
  for (const id of ids) {
    if (markers.has(id)) continue;
    const item = pointAt(id);
    const marker = L.marker([item.lat, item.lon], { icon: pinIcon(isOk(state.data.points[id])), keyboard: true, title: item.name });
    marker.bindPopup(() => popupNode(pointAt(id)), { maxWidth: 280, autoPan: true });
    marker.on('click', () => {
      state.selected = id;
    });
    marker.addTo(map);
    markers.set(id, marker);
  }
}

function haversine(a, b) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function formatDistance(m) {
  return m < 1000 ? `${Math.round(m)}m` : `${(m / 1000).toFixed(1)}km`;
}

// 喫煙所マップと同じ探し方: ±0.45度の矩形で絞り、近い順に30件
function nearest(pos) {
  const cosLat = Math.cos((pos.lat * Math.PI) / 180);
  const near = [];
  const pts = state.data.points;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const dLat = p[0] / 1e5 - pos.lat;
    if (dLat > LOCAL_SEARCH_DEG || dLat < -LOCAL_SEARCH_DEG) continue;
    const dLon = (p[1] / 1e5 - pos.lon) * cosLat;
    if (dLon > LOCAL_SEARCH_DEG || dLon < -LOCAL_SEARCH_DEG) continue;
    near.push({ score: dLat * dLat + dLon * dLon, i });
  }
  near.sort((a, b) => a.score - b.score);
  return near.slice(0, LIST_MAX).map(({ i }) => i);
}

function referencePoint() {
  if (state.pos) return state.pos;
  const c = map.getCenter();
  return { lat: c.lat, lon: c.lng };
}

function renderList() {
  const ref = referencePoint();
  el.listTitle.textContent = state.pos ? '現在地から近いトイレ' : '地図の中心から近いトイレ';
  const ids = nearest(ref);
  const rows = document.createDocumentFragment();
  if (!ids.length) {
    const li = document.createElement('li');
    li.className = 'none';
    li.textContent = 'この付近に登録されたトイレがありません（データが少ない地域です）';
    rows.appendChild(li);
  }
  for (const id of ids) {
    const item = pointAt(id);
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    const dot = document.createElement('span');
    dot.className = `dot ${isOk(state.data.points[id]) ? 'g-ok' : 'g-unknown'}`;
    const title = document.createElement('span');
    title.textContent = item.name;
    const dist = document.createElement('span');
    dist.className = 'dist';
    dist.textContent = formatDistance(haversine(ref, item));
    button.append(dot, title, dist);
    button.addEventListener('click', () => {
      userInteracted('list');
      openSpot(id);
    });
    li.appendChild(button);
    rows.appendChild(li);
  }
  el.items.replaceChildren(rows);
}

// 地点へ移動してポップアップを開く
function openSpot(id) {
  state.selected = id;
  const item = pointAt(id);
  map.setView([item.lat, item.lon], Math.max(map.getZoom(), 17), { animate: false });
  render();
  const marker = markers.get(id);
  if (marker) marker.openPopup();
}

function setStatus(text) {
  el.status.textContent = text;
}

map.on('moveend', render);

// ---------- 現在地の追従と「10秒ルール」 ----------
// 基本は追従 ON: 測位が届くたびに地図の中心を現在地に合わせる。
// 利用者が地図を操作したら（ドラッグ・ズーム・ピンやポップアップのタップ・一覧・「最寄り」など）その瞬間から一時停止し、
// 一時停止中は測位が届いても画面を戻さない。最後の操作から10秒たったら追従を再開して現在地へ戻る。操作のたびに10秒を数え直す。
const follow = { paused: false, timer: null, resumeAt: 0 };

function userInteracted(reason) {
  follow.paused = true;
  follow.resumeAt = Date.now() + FOLLOW_RESUME_MS;
  clearTimeout(follow.timer);
  follow.timer = setTimeout(resumeFollow, FOLLOW_RESUME_MS);
  logEvent('follow-pause', { reason, resumeAt: follow.resumeAt });
  updateFollowBadge();
}

function resumeFollow() {
  // 指（マウス）を地図に置いたまま止めている間は操作中とみなし、戻さない（離した瞬間から10秒を数え直す）
  if (pressing && Date.now() - pressStartedAt < 10 * 60 * 1000) {
    userInteracted('holding');
    return;
  }
  follow.paused = false;
  follow.timer = null;
  follow.resumeAt = 0;
  logEvent('follow-resume', { hasPos: !!state.pos });
  if (state.pos) {
    map.closePopup(); // 現在地へ戻ると開いていたポップアップは画面の外にずれるため閉じる
    centerOn(state.pos);
  }
  updateFollowBadge();
}

function updateFollowBadge() {
  if (!state.pos) {
    el.follow.hidden = true;
    return;
  }
  el.follow.hidden = false;
  el.follow.classList.toggle('paused', follow.paused);
  if (follow.paused) {
    const sec = Math.max(0, Math.ceil((follow.resumeAt - Date.now()) / 1000));
    el.follow.textContent = `追従を一時停止中（あと${sec}秒で現在地へ戻ります）`;
  } else {
    el.follow.textContent = '現在地に追従中';
  }
}
setInterval(updateFollowBadge, 500);

// 地図への操作（指・マウス・ホイール・キーボード）。追従のための自動移動では発生しない DOM イベントだけを見る。
// 画面に触れている指（マウスのボタン）の数。0本になったときだけ「押していない」とみなす
const activePointers = new Set();
let touchCount = 0;
let pressing = false;
let pressStartedAt = 0;
function updatePressing() {
  const now = activePointers.size > 0 || touchCount > 0;
  if (now && !pressing) pressStartedAt = Date.now();
  pressing = now;
}
el.mapBox.addEventListener('pointerdown', (e) => {
  activePointers.add(e.pointerId);
  updatePressing();
  userInteracted(e.type);
}, true);
el.mapBox.addEventListener('touchstart', (e) => {
  touchCount = e.touches.length;
  updatePressing();
  userInteracted(e.type);
}, { capture: true, passive: true });
el.mapBox.addEventListener('wheel', (e) => userInteracted(e.type), { capture: true, passive: true });
el.mapBox.addEventListener('keydown', (e) => userInteracted(e.type), true);
// 指を置いたまま動かし続けている間（長いドラッグ・ピンチ）も、操作中として数え直す
const onMoveWhilePressed = (e) => {
  if (pressing && Date.now() > follow.resumeAt - FOLLOW_RESUME_MS + 300) userInteracted(e.type);
};
el.mapBox.addEventListener('pointermove', onMoveWhilePressed, { capture: true, passive: true });
el.mapBox.addEventListener('touchmove', onMoveWhilePressed, { capture: true, passive: true });
// 指を離した瞬間も操作として数え、そこから10秒を数え直す（地図に触れていた場合だけ）
const onPointerRelease = (e) => {
  if (!activePointers.delete(e.pointerId)) return;
  updatePressing();
  userInteracted(e.type);
};
const onTouchRelease = (e) => {
  if (touchCount === 0) return;
  touchCount = e.touches.length;
  updatePressing();
  userInteracted(e.type);
};
window.addEventListener('pointerup', onPointerRelease, true);
window.addEventListener('pointercancel', onPointerRelease, true);
window.addEventListener('touchend', onTouchRelease, true);
window.addEventListener('touchcancel', onTouchRelease, true);
// アプリの切り替えなどで「離す」が届かなかった場合に備え、画面が隠れたら押している状態を解除する
const clearPressing = () => {
  activePointers.clear();
  touchCount = 0;
  updatePressing();
};
document.addEventListener('visibilitychange', () => { if (document.hidden) clearPressing(); });
window.addEventListener('blur', clearPressing);

let firstFix = true;
function centerOn(pos) {
  if (firstFix) {
    firstFix = false;
    map.setView([pos.lat, pos.lon], Math.max(map.getZoom(), LOCATED_ZOOM), { animate: false });
  } else {
    map.setView([pos.lat, pos.lon], map.getZoom(), { animate: false });
  }
  logEvent('center', { lat: pos.lat, lon: pos.lon });
}

function onPosition(position, source) {
  const pos = { lat: position.coords.latitude, lon: position.coords.longitude };
  const first = state.pos == null;
  state.pos = pos;
  logEvent('position', { source, lat: pos.lat, lon: pos.lon, paused: follow.paused });
  if (!userMarker) {
    userMarker = L.marker([pos.lat, pos.lon], {
      title: '現在地',
      icon: L.divIcon({ className: 'me', html: '<div class="me-dot"></div>', iconSize: [18, 18] }),
      interactive: false,
      zIndexOffset: 1000,
    }).addTo(map);
  } else userMarker.setLatLng([pos.lat, pos.lon]);
  if (!follow.paused) centerOn(pos); // 一時停止中は画面を戻さない
  if (first) setGeoStatus('');
  updateFollowBadge();
  render();
}

function setGeoStatus(text) {
  el.geoStatus.hidden = !text;
  el.geoStatus.textContent = text;
}

function geoFailureText(error) {
  if (!window.isSecureContext) return 'このアドレスでは、ブラウザの安全上の制限により位置情報が使えません。https のページで開いてください。地図を動かして探すことはできます。';
  if (error && error.code === 1) return '位置情報の利用が許可されていないため、現在地は表示していません。ブラウザや端末の設定で許可すると使えます。地図を動かして探すことはできます。';
  if (error && error.code === 3) return '現在地の測位に時間がかかっています。少し待ってから、もう一度「現在地」を押してください。';
  return '今は現在地を測位できませんでした。電波の届く場所で、もう一度「現在地」を押してください。';
}

let watching = false;
function startGeolocation() {
  if (!('geolocation' in navigator)) {
    setGeoStatus('この端末・ブラウザは位置情報に対応していないため、現在地は表示していません。地図を動かして探せます。');
    return;
  }
  if (watching) return;
  watching = true;
  // GPS の測位を待たず、まず端末が持っている概略位置で寄せる（喫煙所マップと同じ）
  navigator.geolocation.getCurrentPosition(
    (position) => {
      if (state.pos == null) onPosition(position, 'coarse');
    },
    () => {},
    { enableHighAccuracy: false, maximumAge: 600000, timeout: 5000 },
  );
  navigator.geolocation.watchPosition(
    (position) => onPosition(position, 'gps'),
    (error) => {
      watching = false;
      logEvent('geo-error', { code: error.code });
      if (!state.pos) setGeoStatus(geoFailureText(error));
    },
    { enableHighAccuracy: true, maximumAge: 10000 },
  );
}

// 「現在地」ボタン: 一時停止を解いて、すぐ現在地へ戻す（追従 ON に戻る）
el.locate.addEventListener('click', () => {
  clearTimeout(follow.timer);
  follow.paused = false;
  follow.resumeAt = 0;
  logEvent('follow-resume', { reason: 'locate-button' });
  if (state.pos) centerOn(state.pos);
  else setGeoStatus('現在地を取得しています…');
  updateFollowBadge();
  startGeolocation();
});

// ---------- 「最寄り」ボタン ----------
// 現在地から一番近いトイレへ地図を動かし、ポップアップを開く。10秒ルールに従う（押した瞬間から一時停止し、最後の操作から10秒で現在地へ戻る）。
function nearestSpot(pos) {
  if (!state.data || !pos) return null;
  const ids = nearest(pos);
  if (!ids.length) return null;
  const item = pointAt(ids[0]);
  return { item, distance: haversine(pos, item) };
}

function updateNearestButton() {
  const t = state.pos ? nearestSpot(state.pos) : null;
  el.nearest.textContent = t ? `最寄り（${formatDistance(t.distance)}）` : '最寄り';
}

el.nearest.addEventListener('click', () => {
  userInteracted('nearest');
  if (!state.pos) {
    setGeoStatus('現在地がまだ分からないため、最寄りを探せません。位置情報を許可して、少し待ってからもう一度押してください。');
    startGeolocation();
    return;
  }
  const t = nearestSpot(state.pos);
  if (!t) {
    setGeoStatus('現在地から約50km以内に、登録されたトイレがありません（データが少ない地域です）。');
    return;
  }
  setGeoStatus('');
  logEvent('nearest', { id: t.item.id, distance: Math.round(t.distance) });
  openSpot(t.item.id);
});

startGeolocation();
updateFollowBadge();

// ---------- オフライン用 ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

window.__wt = { dataReady, state, map, follow, log, markers, popupNode, pointAt }; // 動作確認用

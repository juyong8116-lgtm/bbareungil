/* 빠른길 — 시간 최우선, 요금 차선으로 경로를 고르는 대중교통·승용차·도보 길찾기 */
{
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem('bg.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('bg.' + k, JSON.stringify(v)); } catch {} }
};
const APP_VER = '2026.12.07f';
const DEF = { odsay: '', kakaojs: '', kakao: '', kmpl: 12, fuel: 1700, tol: 0, voice: true };
const S = Object.assign({}, DEF, store.get('settings', {}));
// 카카오 JavaScript 키: 설정에 넣은 키 → 없으면 앱 기본 키(js/config.js)
const kakaoKey = () => S.kakaojs || window.BG_CONFIG?.kakaoJsKey || '';
const odsayKey = () => S.odsay || window.BG_CONFIG?.odsayKey || '';
// 예전 버전(v1)에 넣어 둔 ODsay·카카오 JavaScript 키가 있으면 한 번 가져옴 (같은 주소에서만 보임)
{
  let v1 = null;
  try { v1 = JSON.parse(localStorage.getItem('bg-keys') || 'null'); } catch {}
  if (v1 && !store.get('v1imported', false)) {
    let n = 0;
    if (v1.od && !S.odsay) { S.odsay = v1.od; n++; }
    if (v1.ka && !S.kakaojs) { S.kakaojs = v1.ka; n++; }
    store.set('v1imported', true);
    if (n) { store.set('settings', S); setTimeout(() => toast('예전 버전에 넣어 둔 키를 가져왔습니다'), 800); }
  }
}
const st = { o: null,  // 출발지는 앱을 열 때마다 현재 위치로 시작
  destChips: [], d: store.get('d', null), mode: store.get('mode', 'transit'), routes: [], sel: null, view: 'list', busy: false, notes: [], pick: null };
const TD = window.TD;

/* ---------------- 거리·형식 도구 */
const rad = d => d * Math.PI / 180;
function dist(a, b) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}
const lerp = (a, b, t) => ({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t });
function bearing(a, b) {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}
const angDiff = (a, b) => ((b - a + 540) % 360) - 180;
const compassName = b => ['북', '북동', '동', '남동', '남', '남서', '서', '북서'][Math.round(b / 45) % 8] + '쪽';
const relName = r => { const a = Math.abs(r), sd = r > 0 ? '오른쪽' : '왼쪽'; return a < 25 ? '정면' : a < 65 ? sd + ' 앞' : a < 115 ? sd : a < 155 ? sd + ' 뒤' : '뒤쪽'; };
// 점 p에서 폴리라인까지 최단거리와 경로상 누적거리
function nearestOnLine(p, line) {
  const kx = Math.cos(rad(p.lat)) * 111320, ky = 110540;
  let best = { d: Infinity, i: 0, along: 0, pt: line[0] }, acc = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const ax = (line[i][1] - p.lng) * kx, ay = (line[i][0] - p.lat) * ky;
    const bx = (line[i + 1][1] - p.lng) * kx, by = (line[i + 1][0] - p.lat) * ky;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, seg = Math.sqrt(L2);
    let t = L2 ? -(ax * dx + ay * dy) / L2 : 0; t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best.d) best = { d, i, along: acc + t * seg, pt: [line[i][0] + t * (line[i + 1][0] - line[i][0]), line[i][1] + t * (line[i + 1][1] - line[i][1])] };
    acc += seg;
  }
  best.total = acc;
  return best;
}
const fmtMin = m => { m = Math.max(1, Math.round(m)); return m < 60 ? `${m}분` : `${Math.floor(m / 60)}시간${m % 60 ? ' ' + (m % 60) + '분' : ''}`; };
const fmtDist = m => m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)}m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)}km`;
const won = n => n == null ? '요금 정보 없음' : n === 0 ? '0원' : Math.round(n).toLocaleString('ko-KR') + '원';
const clock = min => { const t = new Date(Date.now() + min * 60000); return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; };
async function getJSON(url, opt = {}, ms = 12000) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, { ...opt, signal: c.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } catch (e) { throw new Error(e.name === 'AbortError' ? '응답 시간 초과' : e.message); }
  finally { clearTimeout(t); }
}
let toastT = 0;
function toast(msg, ms = 2800) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms); }

/* ---------------- 장소 검색 */
const localPlaces = q => TD.PLACES.filter(p => p[0].replace(/\s/g, '').includes(q.replace(/\s/g, ''))).map(p => ({ name: p[0], lat: p[1], lng: p[2], addr: p[3] }));
function mapCenter() { return M ? M.getCenter() : { lat: 37.5665, lng: 126.978 }; }
const catOf = x => { const c = (x.category_name || '').split(' > ').filter(Boolean); const last = c.at(-1); return last && x.place_name?.includes(last) ? c.at(-2) : last; };
// 카카오 장소 결과 → 앱 장소 (sub: 목록에만 보이는 업종·거리)
const kakaoDoc = x => ({ name: x.place_name, lat: +x.y, lng: +x.x, addr: x.road_address_name || x.address_name || '',
  sub: [x.road_address_name || x.address_name, catOf(x), x.distance ? fmtDist(+x.distance) : ''].filter(Boolean).join(' · ') });
// 카카오 주소 결과 → 앱 장소. exact: 건물번호(번지)까지 일치, 아니면 도로·지역 전체만 일치
function kakaoAddr(x, c, detail = '') {
  const ra = x.road_address, ja = x.address, exact = x.address_type === 'ROAD_ADDR' || x.address_type === 'REGION_ADDR';
  const main = ra?.address_name || ja?.address_name || x.address_name, bld = ra?.building_name, p = { lat: +x.y, lng: +x.x };
  return { name: (bld ? `${main} (${bld})` : main) + (detail && exact ? ' ' + detail : ''), ...p, addr: main, exact, d: c ? dist(c, p) : 0,
    sub: [exact ? (ra && ja ? '지번 ' + ja.address_name : '') : '건물번호까지 맞는 주소 없음 · 도로/지역 전체',
      c ? fmtDist(dist(c, p)) : ''].filter(Boolean).join(' · ') };
}
// 건물번호까지 맞는 주소 먼저, 그다음 가까운 순, 10개
const rankAddrs = L => L.sort((a, b) => (b.exact - a.exact) || (a.d - b.d)).slice(0, 10);
// "110번" → "110" ("110번길"은 그대로), 겹친 띄어쓰기 정리
const normAddr = q => q.replace(/(\d+)\s*번지?(?!길)/g, '$1').replace(/\s+/g, ' ').trim();
// "테헤란로 152 3층", "역삼동 737-1, OO빌딩 201호" → 주소(건물번호까지) + 상세(층·호·건물명). 상세가 붙으면 카카오 주소 검색이 실패하므로 떼고 찾음
function splitDetail(q) {
  q = normAddr(q);
  const m = q.match(/^(.*?(?:로|길)\s*\d+(?:-\d+)?)(?=[\s,]|$)[\s,]*(.*)$/) || q.match(/^(.*?(?:동|가|리)\s*(?:산\s*)?\d+(?:-\d+)?)(?=[\s,]|$)[\s,]*(.*)$/);
  return m ? { base: m[1].trim(), detail: m[2].trim() } : { base: q, detail: '' };
}
// 실패하면 1분 동안은 다시 기다리지 않고 바로 다른 검색으로 넘어감. kakaoWhy: 실패 이유(설정 → 점검에 표시)
let kakaoSDK = null, kakaoFailAt = 0, kakaoWhy = '';
function loadKakaoSDK() {
  if (!kakaoKey()) { kakaoWhy = '카카오 JavaScript 키 없음'; return Promise.resolve(false); }
  if (window.kakao?.maps?.services) return Promise.resolve(true);
  if (kakaoSDK) return kakaoSDK;
  if (Date.now() - kakaoFailAt < 60000) return Promise.resolve(false);
  kakaoSDK = new Promise(res => {
    const fail = why => { kakaoWhy = why; res(false); };
    const sc = document.createElement('script'), t = setTimeout(() => fail('응답 시간 초과(8초) · 인터넷 연결 확인'), 8000);
    sc.src = 'https://dapi.kakao.com/v2/maps/sdk.js?autoload=false&libraries=services&appkey=' + encodeURIComponent(kakaoKey());
    sc.onload = () => {
      try { kakao.maps.load(() => { clearTimeout(t); if (window.kakao?.maps?.services) res(true); else fail('검색 기능(services)을 불러오지 못함'); }); }
      catch { clearTimeout(t); fail('키가 올바르지 않거나 이 주소(' + location.origin + ')가 카카오에 등록되지 않음'); }
    };
    sc.onerror = () => { clearTimeout(t); fail('카카오 지도 SDK를 받지 못함 · 키 또는 네트워크 확인'); };
    document.head.appendChild(sc);
  });
  kakaoSDK.then(ok => { if (!ok) { kakaoSDK = null; kakaoFailAt = Date.now(); } });
  return kakaoSDK;
}
// 주소처럼 보이는 검색어(예: 세종대로 110, 봉래동2가 122-1)는 주소 결과를 위로
const looksAddr = q => /\d/.test(q) && /(로|길|동|가|리|읍|면)\s*\d|\d+\s*-\s*\d+|\d+\s*번지?/.test(q);
const addrFirst = (q, places, addrs) => looksAddr(q) ? [...addrs, ...places] : [...places, ...addrs];
// 카카오 JavaScript 키: 상호 검색(한 번에 15개, 최대 3쪽) + 첫 쪽에서 주소 검색을 함께
async function kakaoSdkSearch(q, page = 1, sort = 'acc') {
  if (!await loadKakaoSDK()) throw new Error('카카오 지도 SDK를 불러오지 못했습니다');
  const sv = kakao.maps.services, c = st.o || mapCenter();
  const kw = new Promise(res => new sv.Places().keywordSearch(q, (d, s, pg) => res([d, s, pg]),
    { location: new kakao.maps.LatLng(c.lat, c.lng), sort: sort === 'dist' ? sv.SortBy.DISTANCE : sv.SortBy.ACCURACY, size: 15, page }));
  // 주소: 정확히 일치(EXACT) 먼저, 없으면 비슷한 주소(SIMILAR). 전국에서 30개 받아 가까운 순으로
  const { base, detail } = splitDetail(q);
  const addrQ = (type) => new Promise(res => new sv.Geocoder().addressSearch(base, (a, s) => res(s === sv.Status.OK ? a : []), { size: 30, analyze_type: type }));
  const ad = page > 1 ? Promise.resolve([]) : (async () => {
    let a = await addrQ(sv.AnalyzeType?.EXACT || 'exact');
    if (!a.some(x => /ADDR$/.test(x.address_type))) a = [...a, ...await addrQ(sv.AnalyzeType?.SIMILAR || 'similar')];
    return rankAddrs(dedupePlaces(a.map(x => kakaoAddr(x, c, detail))));
  })();
  const [[d, s1, pg], addrs] = await Promise.all([kw, ad]);
  if (s1 === sv.Status.ERROR && !addrs.length) { kakaoWhy = '카카오 검색이 거부됨 · 사이트 도메인 등록 또는 카카오맵 사용 설정 확인'; throw new Error(kakaoWhy); }
  const places = s1 === sv.Status.OK ? d.map(kakaoDoc) : [];
  return { list: addrFirst(q, places, addrs), more: !!pg?.hasNextPage };
}
// 카카오 REST 키 (같은 방식)
async function kakaoSearch(q, page = 1, sort = 'acc') {
  const c = st.o || mapCenter(), h = { headers: { Authorization: 'KakaoAK ' + S.kakao } }, eq = encodeURIComponent(q);
  const [j, a] = await Promise.all([
    getJSON(`https://dapi.kakao.com/v2/local/search/keyword.json?size=15&page=${page}&sort=${sort === 'dist' ? 'distance' : 'accuracy'}&query=${eq}&x=${c.lng}&y=${c.lat}`, h, 8000),
    page > 1 ? Promise.resolve([]) : (async () => {
      const { base, detail } = splitDetail(q);
      const aq = t => getJSON(`https://dapi.kakao.com/v2/local/search/address.json?size=30&analyze_type=${t}&query=${encodeURIComponent(base)}`, h, 8000).then(r => r.documents || []).catch(() => []);
      let a = await aq('exact');
      if (!a.some(x => /ADDR$/.test(x.address_type))) a = [...a, ...await aq('similar')];
      return rankAddrs(dedupePlaces(a.map(x => kakaoAddr(x, c, detail))));
    })()]);
  return { list: addrFirst(q, (j.documents || []).map(kakaoDoc), a), more: j.meta ? !j.meta.is_end : false };
}
async function photonSearch(q) {
  const c = mapCenter();
  const j = await getJSON(`https://photon.komoot.io/api/?limit=10&q=${encodeURIComponent(q)}&lat=${c.lat}&lon=${c.lng}&bbox=124.5,33,131.9,38.7`, {}, 8000);
  return (j.features || []).map(f => {
    const p = f.properties || {};
    const addr = [p.state, p.city, p.district, p.street, p.housenumber].filter(Boolean).join(' ');
    return { name: p.name || addr || q, lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], addr };
  });
}
async function nominatimSearch(q) {
  const { base, detail } = splitDetail(q);
  const j = await getJSON(`https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=8&countrycodes=kr&accept-language=ko&q=${encodeURIComponent(base)}`, {}, 8000);
  return (j || []).map(r => {
    const a = r.address || {}, hn = a.house_number;
    const addr = [...new Set([a.province || a.state || a.city, a.city !== (a.province || a.state || a.city) ? a.city : '', a.borough || a.city_district || a.county || a.town, a.road, hn].filter(Boolean))].join(' ');
    return { name: hn && a.road ? `${a.road} ${hn}${detail ? ' ' + detail : ''}` : (r.name || addr), lat: +r.lat, lng: +r.lon, addr, exact: !!hn,
      sub: [addr, hn ? '' : '건물번호까지 맞는 주소 없음'].filter(Boolean).join(' · ') };
  }).sort((a, b) => b.exact - a.exact);
}
const photonPaged = async (q, page) => {
  if (page > 1) return { list: [], more: false };
  const [ph, nm] = await Promise.all([photonSearch(q).catch(() => []), looksAddr(q) ? nominatimSearch(q).catch(() => []) : []]);
  return { list: addrFirst(q, ph, nm), more: false };
};
const dedupePlaces = L => { const seen = new Set(); return L.filter(p => { const k = p.name + Math.round(p.lat * 2000) + Math.round(p.lng * 2000); return !seen.has(k) && seen.add(k); }); };
// 검색 순서: 카카오(JS 키) → 카카오(REST 키) → OpenStreetMap. src: 실제로 쓴 검색, kakaoErr: 카카오 키가 있는데 실패
async function searchPlaces(q, page = 1, sort = 'acc') {
  const tries = [];
  if (kakaoKey()) tries.push(['kakao', kakaoSdkSearch]);
  if (S.kakao) tries.push(['kakao', kakaoSearch]);
  tries.push(['osm', photonPaged]);
  let r = { list: [], more: false }, src = 'none', kakaoErr = false;
  for (const [name, fn] of tries) {
    try { r = await fn(q, page, sort); src = name; break; }
    catch { if (name === 'kakao') kakaoErr = true; }
  }
  return { list: page > 1 ? r.list : dedupePlaces([...localPlaces(q), ...r.list]), more: r.more, src, kakaoErr };
}
async function reverseName(lat, lng) {
  try {
    if (kakaoKey() && await loadKakaoSDK()) {
      const r = await new Promise(res => new kakao.maps.services.Geocoder().coord2Address(lng, lat, (d, s) => res(s === kakao.maps.services.Status.OK ? d[0] : null)));
      if (r) return r.road_address?.address_name || r.address?.address_name;
    }
    if (S.kakao) {
      const j = await getJSON(`https://dapi.kakao.com/v2/local/geo/coord2address.json?x=${lng}&y=${lat}`, { headers: { Authorization: 'KakaoAK ' + S.kakao } }, 6000);
      const a = j.documents?.[0]; if (a) return (a.road_address?.address_name || a.address?.address_name);
    }
    const j = await getJSON(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lng}`, {}, 6000);
    const p = j.features?.[0]?.properties;
    if (p) return p.name || [p.city, p.district, p.street, p.housenumber].filter(Boolean).join(' ');
  } catch {}
  return null;
}

/* ---------------- 대중교통: ODsay */
const subColor = c => TD.SUBWAY[c] || '#5a6b8c';
const busInfo = t => TD.BUS[t] || ['버스', '#3D5BAB'];
const clean = v => (v == null || v === 'null' || v === '' ? null : v);
const lineKey = n => String(n || '').replace(/수도권|\(.*?\)|\s/g, '').replace(/^서울(?=\d)/, '');
const stnKey = n => String(n || '').replace(/\(.*?\)|\s/g, '').replace(/역$/, '');
// ODsay wayCode: 1 상행(2호선 내선), 2 하행(2호선 외선)
const wayLabel = Lg => Lg.type !== 'subway' || !Lg.wayCode ? '' : /^2호선/.test(Lg.line) ? (+Lg.wayCode === 1 ? '내선순환' : '외선순환') : (+Lg.wayCode === 1 ? '상행' : '하행');
// 빠른 하차·환승 위치 "4-3" → 4번 칸 3번 문
function parseDoor(v) {
  v = clean(v); if (!v) return null;
  const m = String(v).match(/(\d+)\s*-\s*(\d+)/);
  return m ? { car: +m[1], door: +m[2], text: `${m[1]}번 칸 ${m[2]}번 문` } : { text: String(v) };
}
// 내리는 문 방향: js/doors.js 표(호선, 역, 방향, 왼쪽/오른쪽)에서 찾음. 확실하지 않으면 null
function doorSide(Lg) {
  const T = window.TD_DOORS;
  if (!Array.isArray(T) || !T.length || Lg.type !== 'subway') return null;
  const sk = stnKey(Lg.to.name), cand = T.filter(r => lineKey(r[0]) === Lg.line && stnKey(r[1]) === sk);
  if (!cand.length) return null;
  const sides = [...new Set(cand.map(r => r[3]))];
  if (sides.length === 1) return sides[0];
  const wl = wayLabel(Lg), way = stnKey(Lg.way);
  const hit = cand.find(r => r[2] && ((wl && /^(상|하|내|외)(행|선)?(순환)?$/.test(r[2].trim()) && r[2].trim()[0] === wl[0]) || (way && stnKey(r[2]) === way)));
  return hit ? hit[3] : null;
}

async function odsayFetch(o, d) {
  const url = `https://api.odsay.com/v1/api/searchPubTransPathT?lang=0&OPT=0&SX=${o.lng}&SY=${o.lat}&EX=${d.lng}&EY=${d.lat}&apiKey=${encodeURIComponent(odsayKey())}`;
  const j = await getJSON(url);
  if (j.error) {
    const e = Array.isArray(j.error) ? j.error[0] : j.error, code = String(e.code);
    const err = new Error(code === '-98' ? '출발지와 도착지가 가까워(약 700m 이내) 대중교통 경로가 없습니다. 도보 경로를 확인하세요.'
      : code === '500' || /apikey|ApiKey|auth/i.test(e.msg || e.message || '') ? `ODsay 키가 올바르지 않거나 ODsay LAB의 서비스 URI에 ${location.origin}이 등록되지 않았습니다.`
      : (e.msg || e.message || 'ODsay 오류 ' + code));
    err.known = code === '-98';
    err.none = code === '-99' || /결과가 없/.test(e.msg || e.message || '');
    throw err;
  }
  return (j.result?.path || []).map(slimPath);
}
// 저장 공간을 아끼려고 쓰는 값만 남김
const slimPath = p => ({ pathType: p.pathType, info: p.info, subPath: (p.subPath || []).map(s => s.passStopList?.stations
  ? { ...s, passStopList: { stations: s.passStopList.stations.map(x => ({ stationName: x.stationName, x: x.x, y: x.y })) } } : s) });
// ODsay 무료는 하루 30건: 같은 구간(약 100m 단위)은 3시간 동안 저장한 결과를 다시 씀(앱을 껐다 켜도 유지). 동시에 같은 요청은 한 번만
const OD_TTL = 3 * 3600e3, OD_MAX = 25, OD_FREE = 30;
const odKey = (o, d) => [o.lat, o.lng, d.lat, d.lng].map(x => (+x).toFixed(3)).join();
const todayStr = () => new Date().toLocaleDateString('sv');
const odUse = () => { const u = store.get('odUse', {}); return u.day === todayStr() ? u.n : 0; };
const odHit = (o, d) => { const h = store.get('odCache', {})[odKey(o, d)]; return h && Date.now() - h.t < OD_TTL ? h : null; };
const odMem = new Map();
function odSave(k, v) {
  const C = store.get('odCache', {}); C[k] = v;
  Object.keys(C).sort((a, b) => C[b].t - C[a].t).slice(OD_MAX).forEach(x => delete C[x]);
  try { localStorage.setItem('bg.odCache', JSON.stringify(C)); }
  catch { try { localStorage.setItem('bg.odCache', JSON.stringify({ [k]: v })); } catch {} }
}
async function odsayRaw(o, d) {
  const k = odKey(o, d), hit = odHit(o, d);
  if (hit) { if (hit.err) throw Object.assign(new Error(hit.err), { known: hit.known, none: !hit.known }); return hit.p; }
  if (odMem.has(k)) return odMem.get(k);
  const pr = (async () => {
    store.set('odUse', { day: todayStr(), n: odUse() + 1 });
    try { const p = await odsayFetch(o, d); odSave(k, { t: Date.now(), p }); return p; }
    catch (e) { if (e.known || e.none) odSave(k, { t: Date.now(), err: e.message, known: !!e.known }); throw e; }
  })().finally(() => odMem.delete(k));
  odMem.set(k, pr);
  return pr;
}
// 도시간(기차·고속·시외버스·항공) 경로: ODsay는 터미널↔터미널만 주므로 출발지→터미널, 터미널→도착지를 따로 찾아 붙임
const isInter = p => p.pathType >= 11 || (p.subPath || []).some(s => s.trafficType >= 4);
async function odsayRoutes(o, d) {
  const paths = await odsayRaw(o, d);
  const city = paths.filter(p => !isInter(p)).map(p => normOdsay(p, o, d));
  const inter = await Promise.all(paths.filter(isInter).slice(0, 2).map(p => connectInter(normOdsay(p, o, d), o, d).catch(() => null)));
  return [...city, ...inter.filter(Boolean)];
}
// 택시 요금(대략): 기본 4,800원(1.6km) + 131m당 100원
const taxiFare = m => Math.round((4800 + Math.max(0, m - 1600) / 131 * 100) / 100) * 100;
const cityCache = new Map();
function cityLeg(a, b) {
  const k = [a.lat, a.lng, b.lat, b.lng].map(x => (+x).toFixed(4)).join();
  if (!cityCache.has(k)) cityCache.set(k, cityLegRaw(a, b).catch(e => { cityCache.delete(k); throw e; }));
  return cityCache.get(k);
}
// 시내 구간: 가장 빠른 대중교통 → 없거나 걷는 게 나으면 도보(2km까지) → 그보다 멀면 택시
async function cityLegRaw(a, b) {
  const D = dist(a, b);
  if (D < 60) return { legs: [], time: 0, cost: 0 };
  let best = null;
  if (D > 1500) {  // 1.5km 이내는 ODsay를 부르지 않고 걷기
    try {
      best = (await odsayRaw(a, b)).filter(p => !isInter(p)).map(p => normOdsay(p, a, b)).sort((x, y) => x.time - y.time || (x.cost ?? 0) - (y.cost ?? 0))[0] || null;
    } catch {}
  }
  if (best && !(D <= 2000 && best.time >= D * 1.3 / 70)) return { legs: best.legs, time: best.time, cost: best.cost || 0 };
  if (D <= 2000) {
    const w = await walkRoute(a, b);
    return { legs: [{ type: 'walk', min: w.time, distM: w.distM, geom: w.geom, steps: w.steps.length ? w.steps : undefined }], time: w.time, cost: 0 };
  }
  let c;
  try { c = (await osrm('car', a, b, false))[0]; } catch { c = { distM: D * 1.35, sec: D * 1.35 / 1000 / 30 * 3600, geom: [[a.lat, a.lng], [b.lat, b.lng]] }; }
  const min = Math.round(c.sec / 60) + 3, from = { name: a.name, lat: a.lat, lng: a.lng }, to = { name: b.name, lat: b.lat, lng: b.lng };
  return { legs: [{ type: 'taxi', min, distM: c.distM, cost: taxiFare(c.distM), names: ['택시'], color: '#e0a100', count: 1, from, to, stops: [from, to], geom: c.geom }], time: min, cost: taxiFare(c.distM) };
}
async function connectInter(r, o, d) {
  const rides = r.legs.filter(l => l.type !== 'walk');
  if (!rides.length) return null;
  const ends = [o, ...rides.map(l => l.to)], starts = [...rides.map(l => l.from), d];
  const gaps = await Promise.all(starts.map((s, i) => cityLeg(ends[i], s)));
  const legs = [];
  gaps.forEach((g, i) => { legs.push(...g.legs.map(l => ({ ...l }))); if (rides[i]) legs.push(rides[i]); });
  fixTransfers(legs); linkWalks(legs, o, d);
  const ws = legs.filter(l => l.type === 'walk');
  return { ...r, legs, inter: true,
    time: gaps.reduce((a, g) => a + g.time, 0) + rides.reduce((a, l) => a + l.min, 0),
    cost: (r.cost ?? 0) + gaps.reduce((a, g) => a + g.cost, 0),
    walkM: ws.reduce((a, l) => a + l.distM, 0), walkMin: ws.reduce((a, l) => a + l.min, 0),
    transfers: legs.filter(l => l.type !== 'walk').length - 1 };
}
function normOdsay(p, o, d) {
  const legs = [];
  for (const s of p.subPath || []) {
    const tt = s.trafficType;
    if (tt === 3) { legs.push({ type: 'walk', min: s.sectionTime || 0, distM: s.distance || 0 }); continue; }
    const lane = s.lane || [];
    const sub = tt === 1, bus = tt === 2;
    const stops = (s.passStopList?.stations || []).map(x => ({ name: x.stationName, lat: +x.y, lng: +x.x }));
    const from = { name: s.startName, lat: +s.startY, lng: +s.startX, exit: clean(s.startExitNo), ars: clean(s.startArsID) };
    const to = { name: s.endName, lat: +s.endY, lng: +s.endX, exit: clean(s.endExitNo), ars: clean(s.endArsID) };
    if (clean(s.startExitX)) from.exitPt = { lat: +s.startExitY, lng: +s.startExitX };
    if (clean(s.endExitX)) to.exitPt = { lat: +s.endExitY, lng: +s.endExitX };
    let color, names, kind;
    if (sub) { kind = 'subway'; color = subColor(lane[0]?.subwayCode); names = lane.map(l => l.name.replace(/^수도권\s*/, '')); }
    else if (bus) { kind = 'bus'; color = busInfo(lane[0]?.type)[1]; names = lane.map(l => `${busInfo(l.type)[0]} ${l.busNo}`); }
    else { kind = 'rail'; color = '#4b5563'; names = lane.map(l => l.name || l.busNo).filter(Boolean); if (!names.length) names = [['', '', '', '', '기차', '고속버스', '시외버스', '항공'][tt] || '교통']; }
    legs.push({ type: kind, inter: tt >= 4, tt, min: s.sectionTime || 0, distM: s.distance || 0, count: s.stationCount || Math.max(1, stops.length - 1),
      names, color, way: clean(s.way), wayCode: clean(s.wayCode), line: sub ? lineKey(names[0]) : null, door: sub ? parseDoor(s.door) : null,
      from, to, stops: stops.length >= 2 ? stops : [from, to] });
  }
  fixTransfers(legs); linkWalks(legs, o, d);
  const rides = legs.filter(l => l.type !== 'walk');
  const info = p.info || {};
  const walkM = info.totalWalk ?? legs.filter(l => l.type === 'walk').reduce((a, l) => a + l.distM, 0);
  return { mode: 'transit', source: 'odsay', time: info.totalTime, cost: info.payment ?? info.totalPayment ?? null,
    walkM, walkMin: legs.filter(l => l.type === 'walk').reduce((a, l) => a + l.min, 0), transfers: Math.max(0, rides.length - 1),
    distM: info.totalDistance, legs };
}
// 탈것 사이에는 항상 환승 구간 하나(같은 역 환승은 0m), 처음·끝의 0m 도보는 뺌
function fixTransfers(legs) {
  for (let i = legs.length - 1; i >= 0; i--) {
    const L = legs[i], next = legs[i + 1];
    if (L.type === 'walk' && next?.type === 'walk') { Object.assign(L, { min: L.min + next.min, distM: L.distM + next.distM, steps: undefined }); legs.splice(i + 1, 1); }
    if (L.type === 'walk' && !(L.distM > 0 || L.min > 0) && (i === 0 || !legs[i + 1])) legs.splice(i, 1);
    else if (L.type !== 'walk' && next && next.type !== 'walk') legs.splice(i + 1, 0, { type: 'walk', min: 0, distM: 0 });
  }
  return legs;
}
// 도보 구간의 시작·끝을 앞뒤 승하차 지점(출구 포함)으로 채움
function linkWalks(legs, o, d) {
  legs.forEach((L, i) => {
    if (L.type !== 'walk') { if (L.type !== 'taxi') L.geom = L.stops.map(s => [s.lat, s.lng]); if (L.side === undefined) L.side = doorSide(L); return; }
    const prev = legs[i - 1], next = legs[i + 1];
    const a = prev ? (prev.to.exitPt || prev.to) : o, b = next ? (next.from.exitPt || next.from) : d;
    L.from = { name: prev ? prev.to.name : o.name, lat: a.lat, lng: a.lng };
    L.to = { name: next ? next.from.name : d.name, lat: b.lat, lng: b.lng };
    L.toLabel = !next ? d.name : next.type === 'subway' ? `${next.from.name}${next.from.exit ? ' ' + next.from.exit + '번 출구' : ''}`
      : next.type === 'bus' ? `${next.from.name} 정류장${next.from.ars ? ' (' + next.from.ars + ')' : ''}` : next.from.name;
    L.transfer = !!(prev && next);
    L.same = L.transfer && L.distM < 30 && dist(a, b) < 80;  // 같은 역·정류장에서 갈아타기
    if (!L.steps) L.geom = [[a.lat, a.lng], [b.lat, b.lng]];
  });
}

// 대중교통 경로의 걷는 구간(출발→역, 환승, 역→도착)을 실제 걷는 길과 회전 안내로 바꿈. 목록은 먼저 보여 주고 뒤에서 채움
const walkCache = new Map();
function walkPath(a, b) {
  const k = [a.lat, a.lng, b.lat, b.lng].map(x => (+x).toFixed(5)).join();
  if (!walkCache.has(k)) walkCache.set(k, osrm('foot', a, b, false).then(r => r[0]).catch(() => { walkCache.delete(k); return null; }));
  return walkCache.get(k);
}
async function enrichWalks(routes, seq) {
  const jobs = [];
  routes.filter(r => r.mode === 'transit').slice(0, 5).forEach(r => r.legs.forEach(L => {
    if (L.type !== 'walk' || L.steps || dist(L.from, L.to) < 40) return;
    jobs.push(walkPath(L.from, L.to).then(w => {
      if (!w) return;
      L.geom = w.geom; L.steps = w.steps; L.stepAlong = null;
      if (r.source === 'demo') {
        L.distM = w.distM; L.min = Math.max(1, Math.round(w.distM / 70));
        const ws = r.legs.filter(l => l.type === 'walk');
        Object.assign(r, { time: r.legs.reduce((a, l) => a + l.min, 0), walkM: ws.reduce((a, l) => a + l.distM, 0), walkMin: ws.reduce((a, l) => a + l.min, 0) });
      }
    }));
  }));
  if (!jobs.length) return;
  await Promise.all(jobs);
  if (seq !== searchSeq) return;
  if (G.on) { if (G.r.mode === 'transit') drawRoute(G.r, false); return; }
  const b = $('#sheetBody'), sc = b.scrollTop, open = [...b.querySelectorAll('details')].map(x => x.open);
  renderSheet(); b.scrollTop = sc; b.querySelectorAll('details').forEach((x, i) => { if (open[i]) x.open = true; });
  if (st.sel?.mode === 'transit') drawRoute(st.sel, false);
}

/* ---------------- 대중교통: 키가 없을 때 쓰는 데모 경로 (실제 노선 아님) */
function demoFare(km, subway) {
  let f = subway ? 1550 : 1500;
  if (km > 10) f += Math.ceil((Math.min(km, 50) - 10) / 5) * 100;
  if (km > 50) f += Math.ceil((km - 50) / 8) * 100;
  return f;
}
function demoRoutes(o, d) {
  const D = dist(o, d), out = [];
  if (D < 700) return out;
  const nm = (p, suf) => /역$/.test(p.name) ? p.name : `${p.name.slice(0, 8)} ${suf}`;
  const walkLeg = () => ({ type: 'walk' });
  const ride = (type, a, b, speed, wait, detour, gap, names, color, fromName, toName) => {
    const len = dist(a, b) * detour, n = Math.max(2, Math.round(len / gap));
    const stops = Array.from({ length: n + 1 }, (_, i) => ({ name: i === 0 ? fromName : i === n ? toName : `중간 ${type === 'bus' ? '정류장' : '역'} ${i}`, ...lerp(a, b, i / n) }));
    const sub = type === 'subway';
    return { type, min: Math.round(len / speed + wait), distM: len, count: n, names, color, way: toName.replace(/ .*/, ''),
      wayCode: sub ? 2 : null, line: sub ? lineKey(names[0]) : null, door: sub ? parseDoor('4-3') : null, side: sub ? '오른쪽' : null,
      from: { ...stops[0], name: fromName, exit: type === 'subway' ? '2' : null, ars: type === 'bus' ? '00-000' : null },
      to: { ...stops[n], name: toName, exit: type === 'subway' ? '5' : null, ars: null }, stops };
  };
  const build = (legs, fare) => {
    linkWalks(legs, o, d);
    legs.forEach(L => { if (L.type === 'walk') { L.distM = dist(L.from, L.to) * 1.25 + 40; L.min = Math.max(1, Math.round(L.distM / 70)); } });
    const rides = legs.filter(l => l.type !== 'walk');
    return { mode: 'transit', source: 'demo', legs, time: legs.reduce((a, l) => a + l.min, 0), cost: fare,
      walkM: legs.filter(l => l.type === 'walk').reduce((a, l) => a + l.distM, 0), walkMin: legs.filter(l => l.type === 'walk').reduce((a, l) => a + l.min, 0),
      transfers: rides.length - 1, distM: legs.reduce((a, l) => a + l.distM, 0) };
  };
  const t1 = Math.min(650, D * 0.1) / D, t2 = 1 - Math.min(550, D * 0.08) / D;
  const sA = lerp(o, d, t1), sB = lerp(o, d, t2), km = D * 1.2 / 1000;
  out.push(build([walkLeg(), ride('subway', sA, sB, 550, 4, 1.2, 1300, ['2호선(데모)'], subColor(2), nm(o, '인근역'), nm(d, '인근역')), walkLeg()], demoFare(km, true)));
  if (D < 25000) {
    const bA = lerp(o, d, Math.min(220, D * 0.05) / D), bB = lerp(o, d, 1 - Math.min(180, D * 0.05) / D);
    out.push(build([walkLeg(), ride('bus', bA, bB, 300, 6, 1.35, 450, ['간선 470(데모)'], busInfo(11)[1], nm(o, '정류장'), nm(d, '정류장')), walkLeg()], demoFare(D * 1.35 / 1000, false)));
  }
  if (D > 3000) {
    const bA = lerp(o, d, Math.min(200, D * 0.05) / D), mid = lerp(o, d, 0.32), mid2 = lerp(o, d, 0.335);
    out.push(build([walkLeg(), ride('bus', bA, mid, 300, 5, 1.3, 450, ['지선 7016(데모)'], busInfo(12)[1], nm(o, '정류장'), '환승역 정류장'),
      walkLeg(), ride('subway', mid2, sB, 550, 4, 1.2, 1300, ['5호선(데모)'], subColor(5), '환승역', nm(d, '인근역')), walkLeg()], demoFare(km, true)));
  }
  return out;
}

/* ---------------- 승용차·도보: OSRM */
const DIR = { left: '좌회전', right: '우회전', 'slight left': '왼쪽 방향', 'slight right': '오른쪽 방향', 'sharp left': '급좌회전', 'sharp right': '급우회전', straight: '직진', uturn: '유턴' };
const ROT = { left: -90, right: 90, 'slight left': -45, 'slight right': 45, 'sharp left': -135, 'sharp right': 135, straight: 0, uturn: 180 };
function krStep(s) {
  const m = s.maneuver, mod = m.modifier, road = s.name || s.ref || '', side = mod?.includes('left') ? '왼쪽' : mod?.includes('right') ? '오른쪽' : '가운데';
  let t;
  switch (m.type) {
    case 'depart': t = '출발'; break;
    case 'arrive': return '목적지 도착';
    case 'roundabout': case 'rotary': t = `회전교차로에서 ${m.exit ? m.exit + '번째 출구로' : '진출'}`; break;
    case 'exit roundabout': case 'exit rotary': t = '회전교차로 빠져나가기'; break;
    case 'merge': t = `${side}으로 합류`; break;
    case 'on ramp': t = `${side} 진입로로 진입`; break;
    case 'off ramp': t = `${side} 출구로 나가기`; break;
    case 'fork': t = `갈림길에서 ${side} 길`; break;
    case 'end of road': t = `길 끝에서 ${DIR[mod] || '진행'}`; break;
    case 'new name': case 'continue': t = !mod || mod === 'straight' ? '직진' : DIR[mod]; break;
    default: t = DIR[mod] || '진행';
  }
  return road ? `${t} · ${road}` : t;
}
// 통행료 구간: 유료도로(toll) 표시가 있거나, 고속도로(motorway) 중 이름이 '…고속도로'인 길(도시고속도로 제외)
const isToll = s => {
  const cl = new Set((s.intersections || []).flatMap(x => x.classes || [])), nm = `${s.name || ''} ${s.ref || ''}`;
  return cl.has('toll') || (cl.has('motorway') && /고속도로/.test(nm) && !/도시고속/.test(nm));
};
// 통행료 추정(1종 승용차, 한국도로공사 폐쇄식): 유료 구간마다 기본 900원 + km당 44.3원, 100원 단위
const tollFee = (m, seg) => seg ? Math.round((seg * 900 + m / 1000 * 44.3) / 100) * 100 : 0;
async function osrm(profile, o, d, alt, exclude) {
  const base = profile === 'car' ? 'https://router.project-osrm.org/route/v1/driving/' : 'https://routing.openstreetmap.de/routed-foot/route/v1/driving/';
  const j = await getJSON(`${base}${o.lng},${o.lat};${d.lng},${d.lat}?overview=full&geometries=geojson&steps=true${alt ? '&alternatives=3' : ''}${exclude ? '&exclude=' + exclude : ''}`);
  if (j.code !== 'Ok' || !j.routes?.length) throw new Error('경로 서버가 경로를 찾지 못했습니다');
  return j.routes.map(r => {
    const steps = r.legs[0].steps.map(s => ({ text: krStep(s), type: s.maneuver.type, mod: s.maneuver.modifier, distM: s.distance,
      lat: s.maneuver.location[1], lng: s.maneuver.location[0], road: s.name || s.ref || '' }));
    const roads = {};
    r.legs[0].steps.forEach(s => { const n = s.name || s.ref; if (n) roads[n] = (roads[n] || 0) + s.distance; });
    // 분기점 연결로처럼 2km 안쪽으로 끊긴 유료 구간은 한 번 이용으로 봄(기본요금 한 번)
    let tollM = 0, seg = 0, gap = Infinity;
    r.legs[0].steps.forEach(s => { if (isToll(s)) { tollM += s.distance; if (gap > 2000) seg++; gap = 0; } else gap += s.distance; });
    return { geom: r.geometry.coordinates.map(([x, y]) => [y, x]), distM: r.distance, sec: r.duration, steps, tollM, toll: tollFee(tollM, seg),
      roads: Object.entries(roads).sort((a, b) => b[1] - a[1]).slice(0, 2).map(e => e[0]) };
  });
}
const fuelCost = m => Math.round(m / 1000 / (+S.kmpl || 12) * (+S.fuel || 1700) / 10) * 10;
/* ---------------- 승용차: 카카오모빌리티 길찾기 (실시간 교통 반영 시간, 실제 통행료). REST 키는 이 휴대폰 설정에만 저장 */
const TCOL = { 1: '#e5312f', 2: '#f97316', 3: '#ffb300', 4: '#2fb84f' };  // 정체·지체·서행·원활
const naviMod = t => /유턴|U턴/i.test(t) ? 'uturn' : /좌회전/.test(t) ? 'left' : /우회전/.test(t) ? 'right' : /왼쪽/.test(t) ? 'slight left' : /오른쪽/.test(t) ? 'slight right' : 'straight';
const naviMemo = new Map();
let naviErr = '';
function naviErrText(m) {
  return /401/.test(m) ? 'REST API 키가 올바르지 않습니다' : /403/.test(m) ? '이 카카오 앱에 길찾기(카카오모빌리티) 권한이 없습니다'
    : /429/.test(m) ? '오늘 길찾기 무료 사용량을 넘었습니다' : /fetch|Load failed|NetworkError/i.test(m) ? '브라우저에서 카카오모빌리티에 접속하지 못했습니다' : m;
}
async function kakaoNavi(o, d, avoidToll) {
  const url = `https://apis-navi.kakaomobility.com/v1/directions?origin=${o.lng},${o.lat}&destination=${d.lng},${d.lat}&priority=RECOMMEND&alternatives=${avoidToll ? 'false' : 'true'}&summary=false&car_fuel=GASOLINE&car_type=1${avoidToll ? '&avoid=toll' : ''}`;
  const hit = naviMemo.get(url);
  if (hit && Date.now() - hit.t < 5 * 60e3) return hit.v;  // 5분 안의 같은 검색은 다시 부르지 않음(교통은 계속 바뀌므로 짧게)
  let j;
  try { j = await getJSON(url, { headers: { Authorization: 'KakaoAK ' + S.kakao } }, 10000); }
  catch (e) { throw new Error(naviErrText(e.message)); }
  const rs = (j.routes || []).filter(r => r.result_code === 0);
  if (!rs.length) throw new Error(j.routes?.[0]?.result_msg || '길찾기 결과가 없습니다');
  const v = rs.map(r => {
    const s = r.summary, geom = [], traffic = [], roads = {}, guides = [];
    for (const sec of r.sections || []) {
      for (const rd of sec.roads || []) {
        const pts = [];
        for (let i = 0; i + 1 < rd.vertexes.length; i += 2) pts.push([rd.vertexes[i + 1], rd.vertexes[i]]);
        geom.push(...(geom.length ? pts.slice(1) : pts));
        if (TCOL[rd.traffic_state] && pts.length > 1) traffic.push({ pts, s: rd.traffic_state });
        if (rd.name) roads[rd.name] = (roads[rd.name] || 0) + rd.distance;
      }
      guides.push(...(sec.guides || []));
    }
    // 카카오 안내 지점의 거리는 '이전 지점부터'이므로 '이후 거리'로 한 칸씩 당김
    const steps = guides.map((g, i) => {
      const type = g.type === 100 ? 'depart' : g.type === 101 ? 'arrive' : 'turn';
      const text = type === 'depart' ? '출발' : type === 'arrive' ? '목적지 도착' : `${g.guidance || '진행'}${g.name ? ' · ' + g.name : ''}`;
      return { text, type, mod: naviMod(g.guidance || ''), distM: guides[i + 1]?.distance || 0, lat: g.y, lng: g.x, road: g.name || '' };
    });
    const fuel = fuelCost(s.distance), toll = s.fare?.toll || 0;
    return { mode: 'car', source: 'kakao', time: Math.max(1, Math.round(s.duration / 60)), distM: s.distance, fuel, toll, cost: fuel + toll, taxi: s.fare?.taxi,
      free: !!avoidToll, walkM: 0, geom, traffic, steps, roads: Object.entries(roads).sort((a, b) => b[1] - a[1]).slice(0, 2).map(e => e[0]) };
  });
  naviMemo.set(url, { t: Date.now(), v });
  return v;
}
async function carRoutes(o, d) {
  naviErr = '';
  if (S.kakao) {
    try {
      const [main, free] = await Promise.all([kakaoNavi(o, d, false), kakaoNavi(o, d, true).catch(() => [])]);
      const out = main.map(r => ({ ...r, free: false })), f = free[0];
      if (f && f.toll === 0 && out.some(r => r.toll > 0) && !out.some(r => r.toll === 0 && Math.abs(r.distM - f.distM) < 300)) out.push({ ...f, free: true });
      return out;
    } catch (e) { naviErr = e.message; }
  }
  try {
    // 보통 경로(대안 포함) + 유료도로를 피하는 경로를 함께 찾아 시간·비용(유류비+통행료)으로 비교
    const [main, free] = await Promise.all([osrm('car', o, d, true), osrm('car', o, d, false, 'toll').catch(() => [])]);
    const mk = (r, nf) => { const fuel = fuelCost(r.distM); return { mode: 'car', source: 'osrm', time: Math.round(r.sec / 60), distM: r.distM, fuel, toll: r.toll, tollKm: r.tollM / 1000,
      cost: fuel + r.toll, free: nf, walkM: 0, geom: r.geom, steps: r.steps, roads: r.roads }; };
    const out = main.map(r => mk(r)), f = free[0];
    if (f && f.toll === 0 && out.some(r => r.toll > 0) && !out.some(r => r.toll === 0 && Math.abs(r.distM - f.distM) < 300)) out.push(mk(f, true));
    return out;
  } catch (e) {
    const D = dist(o, d) * 1.35;
    return [{ mode: 'car', source: 'estimate', time: Math.round(D / 1000 / 28 * 60) + 3, distM: D, cost: fuelCost(D), fuel: fuelCost(D), toll: null, walkM: 0,
      geom: [[o.lat, o.lng], [d.lat, d.lng]], steps: [], roads: [], err: e.message }];
  }
}
async function walkRoute(o, d) {
  try {
    const r = (await osrm('foot', o, d, false))[0];
    const min = Math.round(r.distM / 70);
    return { mode: 'walk', source: 'osrm', time: Math.max(1, min), distM: r.distM, cost: 0, walkM: r.distM, walkMin: min, geom: r.geom, steps: r.steps, roads: r.roads };
  } catch (e) {
    const D = dist(o, d) * 1.3, min = Math.round(D / 70);
    return { mode: 'walk', source: 'estimate', time: Math.max(1, min), distM: D, cost: 0, walkM: D, walkMin: min, geom: [[o.lat, o.lng], [d.lat, d.lng]], steps: [], roads: [], err: e.message };
  }
}

/* ---------------- 순위: 1) 시간 2) 요금 3) 도보 */
function rank(rs) {
  if (!rs.length) return rs;
  const tmin = Math.min(...rs.map(r => r.time)), T = Math.max(0, +S.tol || 0);
  const by = (...ks) => (a, b) => { for (const k of ks) { const v = k(a) - k(b); if (v) return v; } return 0; };
  const cost = r => r.cost ?? 1e9, walk = r => r.walkM ?? 1e9;
  const top = rs.filter(r => r.time <= tmin + T).sort(by(r => T ? 0 : r.time, cost, r => r.time, walk));
  const rest = rs.filter(r => r.time > tmin + T).sort(by(r => r.time, cost, walk));
  const out = [...top, ...rest];
  const minC = Math.min(...out.map(cost)), minW = Math.min(...out.filter(r => r.mode === 'transit').map(walk));
  out.forEach((r, i) => {
    r.badges = [];
    if (i === 0) r.badges.push(['추천', 1]);
    if (r.time === tmin) r.badges.push(['최단시간']);
    if (out.length > 1 && cost(r) === minC) r.badges.push([r.mode === 'car' ? '최저비용' : '최저요금']);
    if (r.free) r.badges.push(['무료도로']);
    if (out.length > 1 && r.mode === 'transit' && walk(r) === minW) r.badges.push(['최소도보']);
    if (r.mode === 'walk' && out.length > 1) r.badges.push(['걷기만']);
  });
  return out;
}

/* ---------------- 지도 */
let M = null, routeLayer = null, odLayer = null, liveLayer = null, meMarker = null, accCircle = null;
function initMap() {
  if (typeof L === 'undefined') { $('#map').innerHTML = '<p style="padding:20px;color:var(--sub)">지도를 불러오지 못했습니다. 경로 목록은 그대로 사용할 수 있습니다.</p>'; return; }
  const c = st.o || { lat: 37.5665, lng: 126.978 };
  M = L.map('map', { zoomControl: false, attributionControl: false }).setView([c.lat, c.lng], 12);
  L.control.attribution({ position: 'topright', prefix: false }).addTo(M);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(M);
  routeLayer = L.layerGroup().addTo(M); liveLayer = L.layerGroup().addTo(M); odLayer = L.layerGroup().addTo(M);
  M.on('click', e => { if (st.pick) finishPick(e.latlng.lat, e.latlng.lng); else if (!G.on && !KX.on && Date.now() - lastBlur > 500) mapExpand(true); });
  M.on('dragstart', () => { G.free = Date.now(); });
}
const pinIcon = (txt, color, big) => L.divIcon({ className: 'pin' + (big ? ' big' : ''), html: `<span style="--c:${color}">${esc(txt)}</span>`, iconSize: big ? [32, 32] : [26, 26], iconAnchor: big ? [16, 16] : [13, 13] });
function drawOD() {
  if (!M) return;
  odLayer.clearLayers();
  if (st.o) L.marker([st.o.lat, st.o.lng], { icon: pinIcon('출', '#14a05a', 1), zIndexOffset: 900 }).bindTooltip('출발 · ' + esc(st.o.name)).addTo(odLayer);
  if (st.d) L.marker([st.d.lat, st.d.lng], { icon: pinIcon('도', '#e5312f', 1), zIndexOffset: 900 }).bindTooltip('도착 · ' + esc(st.d.name)).addTo(odLayer);
}
function overlap() {
  if (innerWidth >= 820 || document.body.classList.contains('nav')) return document.body.classList.contains('nav') ? 0 : 0;
  const m = $('#main').getBoundingClientRect(), s = $('#sheet').getBoundingClientRect();
  return Math.max(0, m.bottom - s.top);
}
function fitTo(pts) {
  if (!M || !pts.length) return;
  M.invalidateSize();
  const top = document.body.classList.contains('nav') ? ($('#nav').offsetHeight + 20) : 30;
  M.fitBounds(L.latLngBounds(pts), { paddingTopLeft: [30, top], paddingBottomRight: [30, overlap() + 24], maxZoom: 17 });
}
function line(pts, color, weight, dash) {
  L.polyline(pts, { color: '#fff', weight: weight + 4, opacity: .9, lineCap: 'round', lineJoin: 'round' }).addTo(routeLayer);
  L.polyline(pts, { color, weight, opacity: .95, dashArray: dash, lineCap: 'round', lineJoin: 'round' }).addTo(routeLayer);
}
function drawRoute(r, fit) {
  KX.r = r; if (KX.on) kDraw();
  if (!M) return;
  routeLayer.clearLayers(); drawOD();
  const pts = [];
  if (st.o) pts.push([st.o.lat, st.o.lng]); if (st.d) pts.push([st.d.lat, st.d.lng]);
  if (r) {
    if (r.mode === 'transit') {
      r.legs.forEach(Lg => { if (Lg.type !== 'walk') line(Lg.geom, Lg.color, 7); });
      r.legs.forEach(Lg => { if (Lg.type === 'walk') line(Lg.geom, '#6b7280', 5, '1 10'); pts.push(...Lg.geom); });
      r.legs.forEach(Lg => {
        if (Lg.type === 'walk') return;
        L.marker([Lg.from.lat, Lg.from.lng], { icon: pinIcon('승', Lg.color) }).bindTooltip(`승차 · ${esc(Lg.from.name)}${Lg.from.exit ? ' ' + esc(Lg.from.exit) + '번 출구' : ''}`).addTo(routeLayer);
        L.marker([Lg.to.lat, Lg.to.lng], { icon: pinIcon('하', Lg.color) }).bindTooltip(`하차 · ${esc(Lg.to.name)}${Lg.to.exit ? ' ' + esc(Lg.to.exit) + '번 출구' : ''}`).addTo(routeLayer);
      });
    } else {
      line(r.geom, r.mode === 'car' ? '#1f6feb' : '#6b7280', r.mode === 'car' ? 7 : 5, r.mode === 'walk' ? '1 10' : null);
      // 카카오 길찾기 결과는 도로별 교통 상황(원활·서행·지체·정체)을 경로 위에 색으로
      (r.traffic || []).forEach(t => L.polyline(t.pts, { color: TCOL[t.s], weight: 4, opacity: .95, lineCap: 'round', interactive: false }).addTo(routeLayer));
      pts.push(...r.geom);
    }
  }
  if (fit) fitTo(pts);
}
// 내 위치: 파란 점 + 바라보는 방향 부채꼴 + GPS 정확도 원
function showMe(p) {
  KX.p = p; kMe();
  if (!M) return;
  if (!meMarker) meMarker = L.marker([p.lat, p.lng], { icon: L.divIcon({ className: 'me-wrap', html: '<div class="me"><i class="cone"></i><span></span></div>', iconSize: [64, 64], iconAnchor: [32, 32] }), zIndexOffset: 1000, interactive: false }).addTo(M);
  else meMarker.setLatLng([p.lat, p.lng]);
  if (p.acc) {
    if (!accCircle) accCircle = L.circle([p.lat, p.lng], { radius: p.acc, stroke: false, fillColor: '#1f6feb', fillOpacity: .12, interactive: false }).addTo(M);
    else accCircle.setLatLng([p.lat, p.lng]).setRadius(p.acc);
  }
  renderHeading();
}
// 남은 경로(파란 실선)와 목표 지점까지 점선을 실시간으로 다시 그림
function drawLive(p) {
  if (!M || !G.on) return;
  liveLayer.clearLayers();
  const r = G.r, me = [p.lat, p.lng];
  let rest = null, to = null;
  if (r.mode === 'walk' || r.mode === 'car') {
    const n = nearestOnLine(p, r.geom);
    rest = [n.pt, ...r.geom.slice(n.i + 1)];
    if (n.d > 15) to = n.pt;
  } else if (r.legs[G.i]?.type === 'walk') { const t = r.legs[G.i].to; to = [t.lat, t.lng]; }
  if (rest) {
    L.polyline(rest, { color: '#fff', weight: 10, opacity: .9, lineCap: 'round', interactive: false }).addTo(liveLayer);
    L.polyline(rest, { color: '#1f6feb', weight: 6, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(liveLayer);
  }
  if (to) L.polyline([me, to], { color: '#1f6feb', weight: 4, dashArray: '1 9', lineCap: 'round', interactive: false }).addTo(liveLayer);
}

/* ---------------- 방향(나침반·GPS 진행방향) */
const H = { compass: null, ct: 0, course: null, prev: null, on: false, raf: 0 };
function onOrient(e) {
  let h = null;
  if (typeof e.webkitCompassHeading === 'number') h = e.webkitCompassHeading;           // iPhone
  else if (e.absolute && typeof e.alpha === 'number') h = 360 - e.alpha;                 // Android
  if (h == null || isNaN(h)) return;
  h = (h + (screen.orientation?.angle || 0) + 360) % 360;
  H.compass = H.compass == null ? h : (H.compass + angDiff(H.compass, h) * .3 + 360) % 360;
  H.ct = Date.now();
  if (!H.raf) H.raf = requestAnimationFrame(() => { H.raf = 0; renderHeading(); });
}
function startCompass() {
  if (H.on) return;
  const D = window.DeviceOrientationEvent;
  const go = () => { H.on = true; addEventListener('deviceorientationabsolute', onOrient); addEventListener('deviceorientation', onOrient); };
  if (!D) return;
  go();  // 권한이 없으면 이벤트가 오지 않을 뿐이므로 먼저 등록
  if (typeof D.requestPermission === 'function') D.requestPermission().catch(() => {});  // iPhone: 탭할 때 나침반 권한 요청
}
function stopCompass() { removeEventListener('deviceorientationabsolute', onOrient); removeEventListener('deviceorientation', onOrient); H.on = false; }
const heading = () => Date.now() - H.ct < 3000 ? H.compass : H.course;
function updateCourse(c, p) {
  if (typeof c.heading === 'number' && !isNaN(c.heading) && (c.speed ?? 1) > .6) H.course = c.heading;
  else if (H.prev && dist(H.prev, p) > 8) H.course = bearing(H.prev, p);
  if (!H.prev || dist(H.prev, p) > 8) H.prev = p;
}
function renderHeading() {
  const h = heading(), cone = meMarker?.getElement()?.querySelector('.cone');
  if (cone) { cone.style.opacity = h == null ? 0 : 1; if (h != null) cone.style.transform = `rotate(${h}deg)`; }
  const box = $('#navCompass');
  if (!G.on || !G.target || !G.last) { box.hidden = true; return; }
  const b = bearing(G.last, G.target), d = dist(G.last, G.target);
  box.hidden = false;
  $('#navDir').style.transform = `rotate(${h == null ? b : angDiff(h, b)}deg)`;
  $('#navDirTxt').textContent = `${G.targetName}: ${h == null ? compassName(b) : relName(angDiff(h, b))} · 직선 ${fmtDist(d)}`;
}
/* ---------------- 큰 지도 + 실시간 교통 (지도를 누르면 화면 가득 펼치고 카카오 교통정보 표시) */
let lastBlur = 0;  // 검색창을 닫으려고 지도를 누른 경우에는 펼치지 않음
const KX = { on: false, traffic: store.get('traffic', true), map: null, objs: [], me: null, r: null, p: null, timer: 0 };
const kLL = p => new kakao.maps.LatLng(Array.isArray(p) ? p[0] : p.lat, Array.isArray(p) ? p[1] : p.lng);
const kShown = () => KX.map && !$('#kmap').hidden;
const kPin = (p, txt, color, big) => new kakao.maps.CustomOverlay({ position: kLL(p), xAnchor: .5, yAnchor: .5, zIndex: big ? 5 : 4,
  content: `<div class="pin${big ? ' big' : ''}"><span style="--c:${color}">${esc(txt)}</span></div>` });
function kDraw() {
  if (!KX.map) return;
  KX.objs.forEach(o => o.setMap(null)); KX.objs = [];
  const add = o => { o.setMap(KX.map); KX.objs.push(o); };
  // 경로는 옅은 넓은 띠로: 그 아래 도로의 교통 색(원활·서행·정체)이 그대로 보이게
  const band = (pts, color, walk) => pts?.length > 1 && add(new kakao.maps.Polyline({ path: pts.map(kLL), strokeWeight: walk ? 5 : 16, strokeColor: color, strokeOpacity: walk ? .8 : .28, strokeStyle: walk ? 'shortdot' : 'solid' }));
  const r = KX.r;
  if (r?.mode === 'transit') {
    r.legs.forEach(Lg => band(Lg.geom, Lg.type === 'walk' ? '#6b7280' : Lg.color, Lg.type === 'walk'));
    r.legs.forEach(Lg => { if (Lg.type !== 'walk') { add(kPin(Lg.from, '승', Lg.color)); add(kPin(Lg.to, '하', Lg.color)); } });
  } else if (r?.geom) band(r.geom, r.mode === 'car' ? '#1f6feb' : '#6b7280', r.mode === 'walk');
  if (st.o) add(kPin(st.o, '출', '#14a05a', 1));
  if (st.d) add(kPin(st.d, '도', '#e5312f', 1));
  kMe();
}
function kMe() {
  if (!KX.map || !KX.p) return;
  if (!KX.me) KX.me = new kakao.maps.CustomOverlay({ position: kLL(KX.p), content: '<div class="kme"></div>', xAnchor: .5, yAnchor: .5, zIndex: 6 });
  KX.me.setPosition(kLL(KX.p)); KX.me.setMap(KX.map);
}
function kStamp() { $('#tTime').textContent = clock(0) + ' 기준 · 새로 고침'; }
function kRefresh() {
  if (!kShown()) return;
  const T = kakao.maps.MapTypeId.TRAFFIC; KX.map.removeOverlayMapTypeId(T); KX.map.addOverlayMapTypeId(T); kStamp();
}
async function kTraffic(on) {
  KX.traffic = on; store.set('traffic', on);
  $('#btnTraffic').setAttribute('aria-pressed', on); $('#tLegend').hidden = !on;
  if (!on) { kHide(); return; }
  $('#tTime').textContent = '교통정보 불러오는 중…';
  const ok = await loadKakaoSDK();
  if (!KX.on || !KX.traffic) return;
  if (!ok) { $('#tTime').textContent = '교통정보 없음'; toast('실시간 교통정보를 불러오지 못했습니다. 설정 → 카카오·ODsay 점검으로 확인하세요', 5000); return; }
  const el = $('#kmap'), c = M ? M.getCenter() : mapCenter(), lv = Math.min(14, Math.max(1, 20 - Math.round(M ? M.getZoom() : 12)));
  el.hidden = false;
  if (!KX.map) {
    KX.map = new kakao.maps.Map(el, { center: kLL(c), level: lv });
    KX.map.addOverlayMapTypeId(kakao.maps.MapTypeId.TRAFFIC);
  } else { KX.map.relayout(); KX.map.setLevel(lv); KX.map.setCenter(kLL(c)); }
  kDraw(); kStamp();
  clearInterval(KX.timer); KX.timer = setInterval(kRefresh, 120000);  // 2분마다 새 교통정보
}
// 카카오 지도를 닫을 때 보던 위치·확대 수준을 기본 지도에 그대로 옮김
function kHide() {
  clearInterval(KX.timer);
  if (kShown() && M) { const c = KX.map.getCenter(); M.setView([c.getLat(), c.getLng()], 20 - KX.map.getLevel(), { animate: false }); }
  $('#kmap').hidden = true;
}
function mapExpand(on) {
  if (on === KX.on) return;
  KX.on = on;
  document.body.classList.toggle('mapx', on); $('#mapBar').hidden = !on;
  if (on) history.pushState({ mapx: 1 }, '');
  else if (history.state?.mapx) history.back();
  setTimeout(() => { if (M) M.invalidateSize(); syncFab(); if (kShown()) KX.map.relayout(); }, 30);
  if (on) kTraffic(KX.traffic); else kHide();
}
addEventListener('popstate', () => { if (KX.on && !history.state?.mapx) mapExpand(false); });
$('#mapClose').addEventListener('click', () => mapExpand(false));
$('#btnTraffic').addEventListener('click', () => kTraffic(!KX.traffic));
$('#tTime').addEventListener('click', kRefresh);
function syncFab() { document.documentElement.style.setProperty('--sheet-px', overlap() + 'px'); }

/* ---------------- 자주 가는 곳 (이 폰의 브라우저에 저장) */
const favs = () => store.get('favs', []);
const saveFavs = a => store.set('favs', a);
const findFav = p => p && favs().find(f => dist(f, p) < 60);
const PRESET = ['집', '회사', '학교'];
const ICO = {
  집: '<path d="M4 11.5 12 4l8 7.5V20h-5.5v-5.5h-5V20H4z"/>',
  회사: '<rect x="3.5" y="7.5" width="17" height="12" rx="2"/><path d="M9 7.5V5h6v2.5M3.5 12.5h17"/>',
  학교: '<path d="M2.5 9.5 12 5l9.5 4.5L12 14z"/><path d="M6.5 11.5v4.5c3 2.2 8 2.2 11 0v-4.5"/>',
  star: '<path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>'
};
const svgI = (k, fill) => `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="${fill ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">${ICO[k] || ICO.star}</svg>`;
const favIcon = label => `<span class="fi${PRESET.includes(label) ? ' k' : ''}">${svgI(PRESET.includes(label) ? label : 'star')}</span>`;
function favChips() {
  const L = favs();
  return `<div class="sech"><h3>자주 가는 곳</h3>${L.length ? '<button class="link" data-act="favList">편집</button>' : ''}</div>
  <div class="favs">${L.map(f => `<button class="fav" data-fav="${esc(f.id)}">${favIcon(f.label)}<span><b>${esc(f.label)}</b><small>${esc(f.name)}</small></span></button>`).join('')}
    <button class="fav add" data-act="favAdd"><span class="fi">${svgI('plus')}</span><span><b>추가</b><small>${L.length ? '장소 저장' : '집·회사 등록'}</small></span></button></div>`;
}
function favListHTML() {
  const L = favs();
  return `<div class="dh"><button class="back" data-act="favBack">← 돌아가기</button><h2 class="vt">자주 가는 곳</h2>
    <p class="foot">이 폰의 브라우저에 저장됩니다. 위·아래 순서대로 목록과 검색에 나옵니다.</p></div>
  ${L.length ? `<ul class="flist">${L.map((f, i) => `<li>${favIcon(f.label)}<div><b>${esc(f.label)}</b><small>${esc(f.name)}${f.addr ? ' · ' + esc(f.addr) : ''}</small></div>
    <button class="ghost" data-favup="${i}" ${i ? '' : 'disabled'} aria-label="${esc(f.label)} 위로">위로</button><button class="ghost" data-favedit="${esc(f.id)}">수정</button></li>`).join('')}</ul>`
    : '<div class="state">저장한 곳이 없습니다.</div>'}
  <div class="acts"><button class="primary" data-act="favAdd">장소 추가</button></div>`;
}
function openFav(p, fav) {
  const base = fav || p;
  st.favEdit = { base, id: fav?.id || null };
  const f = $('#favForm');
  $('#favTitle').textContent = fav ? '자주 가는 곳 수정' : '자주 가는 곳 저장';
  $('#favPlace').textContent = base.addr && base.addr !== 'GPS' ? `${base.name} · ${base.addr}` : base.name;
  f.elements.label.value = fav?.label || (PRESET.find(l => !favs().some(x => x.label === l)) || '');
  f.elements.pname.value = base.name === '현재 위치' ? '' : base.name;
  $('#favDel').hidden = !fav;
  syncPresets();
  $('#favModal').hidden = false;
  f.elements.label.focus();
}
function syncPresets() { const v = $('#favForm').elements.label.value.trim(); document.querySelectorAll('#favPresets button').forEach(b => b.setAttribute('aria-pressed', b.textContent === v)); }
function startFavPick() {
  st.favPick = true; st.view = 'list';
  const el = input('d'); el.placeholder = '저장할 장소 검색'; el.value = ''; el.focus();
  toast('저장할 장소를 검색하거나 지도에서 고르세요');
}
function endFavPick() { st.favPick = false; const el = input('d'); el.placeholder = '도착지 (역, 장소, 주소)'; el.value = st.d?.name || ''; syncClear(); }
async function favFromHere() {
  toast('현재 위치를 찾는 중…');
  const r = await getHere();
  if (r.err) { toast(r.err, 4500); return; }
  const name = (await reverseName(r.p.lat, r.p.lng)) || '저장한 위치';
  openFav({ name, lat: r.p.lat, lng: r.p.lng, addr: '' });
}

/* ---------------- 출발·도착 입력 */
const input = w => w === 'o' ? $('#inO') : $('#inD');
let suggItems = [], activeW = null, suggT = 0, suggSeq = 0;
function recents() { return store.get('recent', []); }
function addRecent(p) {
  if (p.name === '현재 위치') return;
  store.set('recent', [p, ...recents().filter(x => x.name !== p.name)].slice(0, 6));
}
const SG = { q: '', w: null, page: 1, sort: store.get('sort', 'acc'), list: [], fm: [], src: '', kakaoErr: false, more: false };
// 키보드가 올라와도 목록 끝까지 보이도록 보이는 화면 높이에 맞춤
function fitSugg() {
  const ul = $('#sugg'); if (ul.hidden) return;
  const vv = window.visualViewport, bottom = vv ? vv.height + vv.offsetTop : innerHeight;
  ul.style.maxHeight = Math.max(180, bottom - ul.getBoundingClientRect().top - 8) + 'px';
}
window.visualViewport?.addEventListener('resize', fitSugg);
window.visualViewport?.addEventListener('scroll', fitSugg);
function renderSugg(items) {
  suggItems = items;
  const ul = $('#sugg');
  ul.innerHTML = items.map((it, i) => it.kind === 'sort'
    ? `<li class="sortrow"><span>${SG.list.length}개${SG.more ? '+' : ''} 찾음</span>${[['acc', '정확도순'], ['dist', '가까운순']].map(([k, t]) => `<button type="button" data-sort="${k}" aria-pressed="${SG.sort === k}">${t}</button>`).join('')}</li>`
    : `<li><button type="button" data-i="${i}" class="${it.kind !== 'place' ? 'sys' : it.fav ? 'favi' : ''}" ${it.kind === 'info' ? 'disabled' : ''}><b>${esc(it.name)}</b>${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</button></li>`).join('');
  ul.hidden = !items.length;
  fitSugg();
}
function drawSugg(loadingMore) {
  const items = [];
  if (SG.kakaoErr) items.push({ kind: 'settings', name: '카카오 검색이 안 되어 OpenStreetMap으로 찾았습니다', sub: (kakaoWhy || '') + ' · 눌러서 점검하기' });
  else if (SG.src !== 'kakao' && looksAddr(SG.q)) items.push({ kind: 'settings', name: '건물번호까지 찾으려면 카카오 검색이 필요합니다', sub: '설정에서 카카오 키를 확인하세요' });
  if (SG.src === 'kakao' && SG.list.length) items.push({ kind: 'sort' });
  items.push(...SG.fm, ...SG.list.map(p => ({ kind: 'place', p, name: p.name, sub: p.sub || p.addr })));
  if (!SG.list.length && !SG.fm.length) items.push({ kind: 'info', name: '검색 결과가 없습니다', sub: '띄어쓰기를 바꾸거나 지점명을 빼고 검색해 보세요. 지도에서 직접 고를 수도 있어요' }, { kind: 'pick', name: '지도에서 선택' });
  if (SG.more) items.push(loadingMore ? { kind: 'info', name: '더 불러오는 중…' } : { kind: 'more', name: '결과 더 보기', sub: `지금 ${SG.list.length}개 표시 중` });
  if (!SG.kakaoErr && SG.src !== 'kakao' && !looksAddr(SG.q)) items.push({ kind: 'settings', name: '가게·회사 이름이 안 나오나요?', sub: '설정에 카카오 JavaScript 키를 넣으면 상호로 찾을 수 있어요' });
  const ul = $('#sugg'), keep = ul.scrollTop;
  renderSugg(items);
  if (loadingMore != null) ul.scrollTop = keep;
}
async function runPlaceSearch(append) {
  const seq = ++suggSeq, { q, w } = SG;
  if (append) drawSugg(true);
  const r = await searchPlaces(q, SG.page, SG.sort);
  if (seq !== suggSeq || activeW !== w || input(w).value.trim() !== q) return;
  SG.list = append ? dedupePlaces([...SG.list, ...r.list]) : r.list;
  Object.assign(SG, { src: r.src, kakaoErr: r.kakaoErr, more: r.more });
  drawSugg(append ? false : undefined);
}
const favItems = L => L.map(f => ({ kind: 'place', p: f, fav: 1, name: `${f.label} · ${f.name}`, sub: f.addr || '자주 가는 곳' }));
function baseItems() {
  return [{ kind: 'here', name: '현재 위치', sub: st.favPick ? '지금 있는 곳을 저장' : 'GPS로 내 위치 사용' }, { kind: 'pick', name: '지도에서 선택', sub: '지도를 눌러 위치 지정' },
    ...favItems(favs()), ...recents().filter(p => !findFav(p)).map(p => ({ kind: 'place', p, name: p.name, sub: p.addr || '최근 검색' }))];
}
function onType(w) {
  activeW = w;
  const q = input(w).value.trim();
  syncClear();
  clearTimeout(suggT);
  if (!q) { renderSugg(baseItems()); return; }
  const fq = q.replace(/\s/g, ''), fm = favItems(favs().filter(f => (f.label + f.name).replace(/\s/g, '').includes(fq)));
  const loc = [...fm, ...localPlaces(q).map(p => ({ kind: 'place', p, name: p.name, sub: p.addr }))];
  renderSugg([...loc, { kind: 'info', name: '검색 중…' }]);
  Object.assign(SG, { q, w, page: 1, list: [], fm, src: '', more: false, kakaoErr: false });
  ++suggSeq;
  suggT = setTimeout(() => runPlaceSearch(false), 300);
}
function choose(it) {
  if (it.kind === 'more') { SG.page++; runPlaceSearch(true); return; }
  const w = activeW || 'o', fp = st.favPick;
  $('#sugg').hidden = true;
  input(w).blur();
  if (fp) {
    endFavPick();
    if (it.kind === 'settings') openSettings();
    else if (it.kind === 'place') openFav(it.p, it.fav ? it.p : findFav(it.p));
    else if (it.kind === 'here') favFromHere();
    else if (it.kind === 'pick') startPick('fav');
    return;
  }
  if (it.kind === 'settings') openSettings();
  else if (it.kind === 'here') locate(w);
  else if (it.kind === 'pick') startPick(w);
  else if (it.kind === 'place') setPlace(w, it.p);
}
function setPlace(w, p) {
  st[w] = p; store.set(w, p); input(w).value = p ? p.name : ''; syncClear();
  if (p) addRecent(p);
  st.view = 'list';
  if (st.o && st.d) search(); else { drawOD(); renderSheet(); if (p && M) fitTo([[p.lat, p.lng]]); }
}
function syncClear() { document.querySelectorAll('[data-clear]').forEach(b => { b.hidden = !input(b.dataset.clear).value; }); }
function getHere(maxAge = 10000) {
  return new Promise(res => {
    if (!('geolocation' in navigator)) { res({ err: '이 기기에서는 위치를 사용할 수 없습니다. 출발지를 직접 선택하세요' }); return; }
    navigator.geolocation.getCurrentPosition(
      pos => res({ p: { name: '현재 위치', here: true, t: Date.now(), lat: pos.coords.latitude, lng: pos.coords.longitude, addr: 'GPS' } }),
      e => res({ err: e.code === 1 ? '위치 권한이 꺼져 있습니다. 권한을 허용하거나 출발지를 직접 선택하세요' : '현재 위치를 찾지 못했습니다. 출발지를 직접 선택하세요' }),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: maxAge });
  });
}
async function locate(w) {
  toast('현재 위치를 찾는 중…');
  const r = await getHere();
  if (r.err) { toast(r.err, 4500); return; }
  showMe(r.p);
  if (w) setPlace(w, r.p); else if (kShown()) { KX.map.setLevel(3); KX.map.panTo(kLL(r.p)); } else if (M) fitTo([[r.p.lat, r.p.lng]]);
}
// 앱 시작: 출발지를 현재 위치로 (그 사이 사용자가 출발지를 직접 고르거나 입력 중이면 건드리지 않음)
async function startHere() {
  const el = input('o');
  el.placeholder = '현재 위치 찾는 중…';
  const r = await getHere(60000);
  el.placeholder = '출발지 (역, 장소, 주소)';
  if (st.o || document.activeElement === el) return;
  if (r.err) { toast(r.err, 4500); renderSheet(); return; }
  showMe(r.p); setPlace('o', r.p);
}
function startPick(w) {
  if (!M) { toast('지도를 사용할 수 없습니다'); return; }
  st.pick = w; $('#pickWhat').textContent = w === 'o' ? '출발지' : w === 'd' ? '도착지' : '저장할 장소'; $('#pickBar').hidden = false;
  document.body.className = document.body.className.replace(/sheet-\w+/, 'sheet-low'); setTimeout(() => { M.invalidateSize(); syncFab(); }, 260);
}
async function finishPick(lat, lng) {
  const w = st.pick; st.pick = null; $('#pickBar').hidden = true;
  const name = (await reverseName(lat, lng)) || `선택한 위치 (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
  setSheet('mid');
  if (w === 'fav') { openFav({ name, lat, lng, addr: '' }); return; }
  setPlace(w, { name, lat, lng, addr: '지도에서 선택' });
}

/* ---------------- 검색 실행 */
let searchSeq = 0;
async function search() {
  if (!st.o || !st.d) return;
  if (st.o.here && Date.now() - st.o.t > 60000) {  // 오래된 현재 위치는 새로 잡기
    const r = await getHere(30000);
    if (r.p && st.o?.here) { st.o = r.p; showMe(r.p); }
  }
  if (dist(st.o, st.d) < 30) { toast('출발지와 도착지가 같습니다'); return; }
  const seq = ++searchSeq;
  Object.assign(st, { busy: true, view: 'list', routes: [], notes: [], sel: null });
  renderSheet(); drawRoute(null, true);
  const o = st.o, d = st.d, notes = [];
  let routes = [];
  if (st.mode === 'transit') {
    const [tr, wk] = await Promise.allSettled([transitRoutes(o, d, notes), walkRoute(o, d)]);
    if (tr.status === 'fulfilled') routes.push(...tr.value);
    if (wk.status === 'fulfilled' && (wk.value.time <= 60 || !routes.length)) routes.push(wk.value);
  } else if (st.mode === 'car') {
    routes = await carRoutes(o, d);
    if (naviErr) notes.push({ err: 1, text: `카카오 길찾기를 쓰지 못해 기본 경로 서버로 찾았습니다 (${naviErr}). 시간에 실시간 교통이 빠지고 통행료는 추정치입니다. 설정 → 점검으로 확인하세요.` });
    if (routes[0]?.source === 'estimate') notes.push({ err: 1, text: `경로 서버에 연결하지 못해 직선거리로 추정했습니다 (${routes[0].err}). 아래 내비 앱 버튼으로 안내를 받으세요.` });
  } else {
    routes = [await walkRoute(o, d)];
    if (routes[0].source === 'estimate') notes.push({ err: 1, text: `도보 경로 서버에 연결하지 못해 직선거리로 추정했습니다 (${routes[0].err}).` });
  }
  if (seq !== searchSeq) return;
  Object.assign(st, { busy: false, routes: rank(routes), notes });
  st.sel = st.routes[0] || null;
  renderSheet(); drawRoute(st.sel, true);
  if (st.mode === 'transit') enrichWalks(st.routes, seq);
}
async function transitRoutes(o, d, notes) {
  if (!odsayKey()) { notes.push({ demo: 1, text: '데모 경로입니다. 노선·요금은 실제와 다릅니다. 설정에 ODsay API 키를 넣으면 실제 버스·지하철 경로로 안내합니다.' }); return demoRoutes(o, d); }
  if (dist(o, d) < 700) { notes.push({ text: '출발지와 도착지가 가까워(약 700m 이내) 대중교통 경로가 없습니다. 도보 경로를 확인하세요.' }); return []; }
  try {
    const rs = await odsayRoutes(o, d);
    if (odUse() >= OD_FREE - 5) notes.push({ err: odUse() >= OD_FREE, text: `오늘 이 휴대폰에서 ODsay를 ${odUse()}건 썼습니다(무료 하루 ${OD_FREE}건). 넘으면 내일까지 데모 경로로 바뀝니다. 같은 구간 재검색은 저장된 결과를 써서 세지 않습니다.` });
    if (rs.some(r => r.inter)) notes.push({ text: '기차·고속·시외버스는 시간표대로 다녀서 기다리는 시간이 더해질 수 있습니다. 상세 화면에서 시간표를 확인하세요. 택시 구간 요금은 대략입니다.' });
    return rs;
  }
  catch (e) {
    if (e.known) { notes.push({ text: e.message }); return []; }
    notes.push({ err: 1, demo: 1, text: `실제 경로를 불러오지 못했습니다: ${e.message} 아래는 데모 경로입니다.` });
    return demoRoutes(o, d);
  }
}

/* ---------------- 바텀시트 렌더링 */
const legLabel = Lg => Lg.type === 'walk' ? '도보' : Lg.names[0];
function barHTML(r) {
  const legs = r.mode === 'transit' ? r.legs : [{ type: r.mode, min: r.time, names: [r.mode === 'car' ? '승용차' : '도보'], color: r.mode === 'car' ? '#1f6feb' : null }];
  const tot = legs.reduce((a, l) => a + l.min, 0) || 1;
  return `<div class="tb" aria-hidden="true">${legs.map(l => {
    const w = Math.max(4, l.min / tot * 100), isW = l.type === 'walk';
    return `<span class="${isW ? 'w' : ''}" style="flex:${w} 1 0;${isW ? '' : 'background:' + l.color}">${w > 14 ? (isW ? '도보 ' : esc(l.names[0].replace(/\(데모\)/, '')) + ' ') + Math.round(l.min) : ''}</span>`;
  }).join('')}</div>`;
}
function pathHTML(r) {
  if (r.mode !== 'transit') return r.roads?.length ? `<div class="path">${r.roads.map(esc).join(' <span class="ar">→</span> ')}</div>` : '';
  const out = []; let last = '';
  r.legs.forEach(l => {
    if (l.type === 'walk') { if (l.transfer) out.push(`<span class="xw">${l.same ? '같은 곳 환승' : '걸어서 ' + fmtMin(l.min)}</span>`); return; }
    out.push(`${l.from.name !== last ? `<span>${esc(l.from.name)}</span><span class="ar">→</span>` : ''}<span class="ln" style="--c:${l.color}">${esc(l.names[0])}</span><span class="ar">→</span><span>${esc(l.to.name)}</span>`);
    last = l.to.name;
  });
  return `<div class="path">${out.join('<span class="ar">→</span>')}</div>`;
}
function metaHTML(r) {
  if (r.mode === 'car') return `<div class="meta">${fmtDist(r.distM)} · 유류비 약 ${won(r.fuel ?? r.cost)}${r.toll ? ` + 통행료 ${r.source === 'kakao' ? '' : '약 '}${won(r.toll)}${r.tollKm ? ` <small>(유료도로 ${Math.round(r.tollKm)}km)</small>` : ''}` : r.toll === 0 ? ' · 통행료 없음' : ' · 통행료 미포함'}${r.free ? ' · 유료도로 피함' : ''}</div>`;
  if (r.mode === 'walk') return `<div class="meta">걷기만 · ${fmtDist(r.distM)} · 요금 없음</div>`;
  return `<div class="meta">도보 ${fmtMin(r.walkMin || r.walkM / 70)} · ${fmtDist(r.walkM)} · ${r.transfers ? '환승 ' + r.transfers + '회' : '환승 없음'}</div>`;
}
function cardHTML(r, i) {
  return `<button class="card${r === st.sel ? ' on' : ''}" data-i="${i}">
    <div class="c1"><span class="rk">${i + 1}</span><b class="t">${fmtMin(r.time)}</b><span class="arr">${clock(r.time)} 도착</span><span class="cost">${won(r.cost)}</span></div>
    <div class="badges">${r.badges.map(b => `<span class="bd${b[1] ? ' k' : ''}">${b[0]}</span>`).join('')}</div>
    ${barHTML(r)}${metaHTML(r)}${pathHTML(r)}
    ${r.source === 'demo' ? '<div class="demo">데모 경로 · 실제 노선 아님</div>' : ''}</button>`;
}
function emptyHTML() {
  const rules = '<ol class="rules"><li><i>1</i><span><b>시간이 가장 짧은 경로</b>를 먼저</span></li><li><i>2</i><span>시간이 같으면 <b>요금이 싼 경로</b></span></li><li><i>3</i><span>그다음 <b>덜 걷는 경로</b> · 걷는 구간도 시간에 포함</span></li></ol>';
  if (st.o && !st.d) {
    const seen = new Set(), list = [...recents(), ...TD.PLACES.map(p => ({ name: p[0], lat: p[1], lng: p[2], addr: p[3] }))]
      .filter(p => dist(p, st.o) > 500 && !seen.has(p.name) && seen.add(p.name)).slice(0, 6);
    st.destChips = list;
    return `<div class="empty"><h2>어디로 가세요?</h2><p><b>${esc(st.o.name)}</b>에서 출발합니다. 출발지는 위 칸을 눌러 바꿀 수 있어요.</p>${favChips()}
    <div class="sech"><h3>주요 장소</h3></div><div class="quick">${list.map((p, i) => `<button class="chip" data-dest="${i}">${esc(p.name)}</button>`).join('')}</div>${rules}</div>`;
  }
  const q = [['서울역', '강남역'], ['홍대입구역', '잠실역'], ['여의도역', '광화문역']];
  return `<div class="empty"><h2>어디로 가세요?</h2><p>출발지와 도착지를 넣으면 이 순서로 경로를 골라 드려요.</p>${favChips()}
  <ol class="rules"><li><i>1</i><span><b>시간이 가장 짧은 경로</b>를 먼저</span></li><li><i>2</i><span>시간이 같으면 <b>요금이 싼 경로</b></span></li><li><i>3</i><span>그다음 <b>덜 걷는 경로</b> · 걷는 구간도 시간에 포함</span></li></ol>
  <div class="quick">${q.map(([a, b]) => `<button class="chip" data-q="${esc(a)}|${esc(b)}">${esc(a)} → ${esc(b)}</button>`).join('')}</div></div>`;
}
function notesHTML() {
  return st.notes.map(n => `<div class="note${n.err ? ' err' : ''}">${esc(n.text)}${n.demo ? ' <button data-act="settings">설정 열기</button>' : ''}</div>`).join('');
}
function listHTML() {
  const rule = st.mode === 'car' ? '빠른 순 · 같으면 비용(유류비+통행료) 순' : st.mode === 'walk' ? '도보 경로' : (+S.tol ? `빠른 순 · ${+S.tol}분 이내 차이는 요금 순` : '빠른 순 · 같으면 요금 순');
  const body = st.routes.length ? st.routes.map(cardHTML).join('') : '<div class="state">경로가 없습니다. 출발지·도착지를 바꿔 보세요.</div>';
  const sv = findFav(st.d);
  return `<div class="lh"><h2>${esc(st.o.name)} → ${esc(st.d.name)}</h2>
    <button class="star${sv ? ' on' : ''}" data-act="favSave" aria-label="도착지를 자주 가는 곳에 ${sv ? '저장됨, 수정' : '저장'}">${svgI('star', !!sv)}<span>${sv ? esc(sv.label) : '저장'}</span></button><p>${rule}</p></div>${notesHTML()}${body}
    <p class="foot">${st.mode === 'transit' ? '도착 시각은 지금 출발 기준 예상입니다. 배차 간격과 실시간 도착 정보는 반영되지 않습니다.' : (st.routes[0]?.source === 'kakao' ? '승용차 시간은 카카오모빌리티의 실시간 교통을 반영한 예상치입니다. 경로 위 색: 초록 원활 · 노랑 서행 · 주황 지체 · 빨강 정체.' : '승용차 시간은 실시간 교통정보 없이 계산된 예상치입니다.')}</p>`;
}
const sideSVG = side => {
  const one = a => `<svg viewBox="0 0 24 24" width="18" height="18" style="transform:rotate(${a}deg)"><path d="M5 12h13m0 0-5-5m5 5-5 5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  return /양/.test(side) ? one(180) + one(0) : /왼/.test(side) ? one(180) : /오른/.test(side) ? one(0) : '';
};
// 열차 그림: 오른쪽이 진행 방향(앞쪽), 문 번호는 앞에서부터 1·2·3·4
function trainHTML(dr) {
  if (!dr?.car) return '';
  const doors = [4, 3, 2, 1].map(n => `<i class="${n === dr.door ? 'on' : ''}"></i>`).join('');
  return `<div class="train" role="img" aria-label="${dr.car}번째 칸 ${dr.door}번 문"><span class="cg">${dr.car + 1}</span><span class="cr">${doors}</span><span class="cg">${dr.car > 1 ? dr.car - 1 : ''}</span><span class="fw">진행 방향</span></div>
    <small>앞에서 ${dr.car}번째 칸, 그 칸의 앞에서 ${dr.door}번째 문 (노란 문)</small>`;
}
const INTER_LINK = { 4: ['https://www.letskorail.com', '코레일 시간표·예매'], 5: ['https://www.kobus.co.kr', '고속버스 시간표·예매'], 6: ['https://txbus.t-money.co.kr', '시외버스 시간표·예매'] };
function rideHTML(Lg) {
  const zoomB = p => `<button class="mini" data-zoom="${p.lat},${p.lng}">지도에서 보기</button>`;
  if (Lg.type === 'taxi') return `<li class="n" style="--c:${Lg.color}"><span class="tag">택시</span><b>${esc(Lg.from.name)}</b>
      <div class="where"><div class="kv"><span>이유</span><b>대중교통이 없거나 걷기엔 멀어요</b></div><div class="kv"><span>요금</span><b>약 ${won(Lg.cost)} <small>거리 ${fmtDist(Lg.distM)}</small></b></div></div></li>
    <li class="lg" style="--c:${Lg.color}">택시 약 ${fmtMin(Lg.min)}</li>
    <li class="n" style="--c:${Lg.color}"><span class="tag off">하차</span><b>${esc(Lg.to.name)}</b></li>`;
  if (Lg.inter) {
    const lk = INTER_LINK[Lg.tt];
    return `<li class="n" style="--c:${Lg.color}"><span class="tag">승차</span><b>${esc(Lg.from.name)}</b>
      <div class="where"><span class="ln" style="--c:${Lg.color}">${esc(Lg.names[0])}</span>
        <div class="kv"><span>출발</span><b>시간표대로 운행 · 출발 시각 확인</b></div>
        ${lk ? `<a class="ghost" href="${lk[0]}" target="_blank" rel="noopener">${lk[1]}</a>` : ''}</div>${zoomB(Lg.from)}</li>
    <li class="lg" style="--c:${Lg.color}">${esc(Lg.names[0])} · ${fmtMin(Lg.min)}${Lg.distM ? ' · ' + fmtDist(Lg.distM) : ''}</li>
    <li class="n" style="--c:${Lg.color}"><span class="tag off">하차</span><b>${esc(Lg.to.name)}</b>${zoomB(Lg.to)}</li>`;
  }
  const unit = Lg.type === 'bus' ? '정류장' : '역', sub = Lg.type === 'subway', wl = wayLabel(Lg), nx = Lg.stops[1]?.name;
  const many = Lg.names.length > 1 ? `<small>이 중 먼저 오는 것 타기: ${Lg.names.map(esc).join(', ')}</small>` : '';
  const zoom = p => `<button class="mini" data-zoom="${p.lat},${p.lng}">지도에서 보기</button>`;
  const board = sub
    ? `<div class="where"><span class="ln" style="--c:${Lg.color}">${esc(Lg.names[0])}</span> ${Lg.way ? `<em>${esc(Lg.way)} 방면</em>` : ''}${wl ? ` (${wl})` : ''}
        <div class="kv"><span>타는 곳</span><b>${nx ? `다음 역이 <em>${esc(nx)}</em>인 승강장` : '방면 표지 확인'}</b></div>
        ${Lg.from.exit ? `<div class="kv"><span>들어가는 곳</span><b>${esc(Lg.from.exit)}번 출구 쪽</b></div>` : ''}
        <div class="kv"><span>타는 문</span><b>${Lg.door ? esc(Lg.door.text) + ' <small>빠른 하차·환승</small>' : '정보 없음'}</b></div>${trainHTML(Lg.door)}</div>`
    : `<div class="where"><span class="ln" style="--c:${Lg.color}">${esc(Lg.names[0])}</span> ${Lg.way ? `<em>${esc(Lg.way)} 방면</em>` : ''}
        ${Lg.from.ars ? `<div class="kv"><span>정류장 번호</span><b>${esc(Lg.from.ars)}</b></div>` : ''}
        ${nx ? `<div class="kv"><span>타는 곳</span><b>다음 정류장이 <em>${esc(nx)}</em>인 쪽</b></div>` : ''}</div>`;
  const alight = sub
    ? `<div class="where"><div class="kv"><span>내리는 문</span><b class="side">${Lg.side ? `${sideSVG(Lg.side)} 진행 방향 <em>${esc(Lg.side)}</em>` : '정보 없음 <small>열차 안내방송 확인</small>'}</b></div>
        ${Lg.to.exit ? `<div class="kv"><span>나가는 곳</span><b><em>${esc(Lg.to.exit)}번 출구</em></b></div>` : ''}</div>`
    : '';
  return `<li class="n" style="--c:${Lg.color}"><span class="tag">승차</span><b>${esc(Lg.from.name)}</b>${board}${many}${zoom(Lg.from)}</li>
    <li class="lg" style="--c:${Lg.color}"><details><summary>${Lg.count}개 ${unit} 이동 · ${fmtMin(Lg.min)}</summary>
      <ol class="stops">${Lg.stops.map(s => `<li>${esc(s.name)}</li>`).join('')}</ol></details></li>
    <li class="n" style="--c:${Lg.color}"><span class="tag off">하차</span><b>${esc(Lg.to.name)}</b>${alight}${zoom(Lg.to.exitPt || Lg.to)}</li>`;
}
function extLinks(r) {
  const o = st.o, d = st.d, dn = encodeURIComponent(d.name), on = encodeURIComponent(o.name), app = encodeURIComponent(location.hostname || 'bareungil');
  const by = r.mode === 'car' ? 'CAR' : r.mode === 'walk' ? 'FOOT' : 'PUBLICTRANSIT';
  const nv = r.mode === 'car' ? 'car' : r.mode === 'walk' ? 'walk' : 'public';
  const links = [[`kakaomap://route?sp=${o.lat},${o.lng}&ep=${d.lat},${d.lng}&by=${by}`, '카카오맵 앱'],
    [`nmap://route/${nv}?slat=${o.lat}&slng=${o.lng}&sname=${on}&dlat=${d.lat}&dlng=${d.lng}&dname=${dn}&appname=${app}`, '네이버지도 앱']];
  if (r.mode === 'car') links.push([`tmap://route?goalname=${dn}&goalx=${d.lng}&goaly=${d.lat}&rGoName=${dn}&rGoX=${d.lng}&rGoY=${d.lat}`, '티맵 앱']);
  links.push([`https://map.kakao.com/link/to/${dn},${d.lat},${d.lng}`, '카카오맵 웹']);
  return `<div class="ext">${links.map(([h, t]) => `<a class="ghost" href="${esc(h)}" target="_blank" rel="noopener">${t}</a>`).join('')}</div>`;
}
const arrowSVG = (s, c = 'currentColor') => {
  if (s.type === 'arrive') return `<svg viewBox="0 0 24 24" width="24" height="24"><circle cx="12" cy="12" r="7" fill="none" stroke="${c}" stroke-width="3"/><circle cx="12" cy="12" r="2.5" fill="${c}"/></svg>`;
  const a = ROT[s.mod] ?? 0;
  return `<svg viewBox="0 0 24 24" width="26" height="26" style="transform:rotate(${a}deg)"><path d="M12 20V5m0 0-6 6m6-6 6 6" fill="none" stroke="${c}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
};
// 걷는 구간: 환승이면 어디서 내려 어디로 걸어가는지, 걷는 길 회전 안내, 지도 보기
function walkHTML(r, i) {
  const Lg = r.legs[i], prev = r.legs[i - 1], next = r.legs[i + 1];
  if (Lg.same) {
    const how = next.type === 'subway' ? `<b>${esc(next.names[0])}</b> 갈아타는 곳 표지를 따라 승강장으로 이동` : next.type === 'taxi' ? `<b>${esc(prev.to.name)}</b> 앞 택시 승강장에서 택시 타기` : `같은 정류장에서 <b>${esc(next.names[0])}</b> 기다리기`;
    return `<li class="lg walk xfer"><span class="xt">환승</span> ${esc(prev.to.name)}에서 갈아타기${Lg.min ? ' · 약 ' + fmtMin(Lg.min) : ''}
      <small>${esc(prev.names[0])} → ${esc(next.names[0])}</small><div class="xhow">${how}</div></li>`;
  }
  const steps = (Lg.steps || []).filter(s => s.type !== 'depart' || Lg.steps.length < 3);
  const where = Lg.transfer
    ? `<div class="xhow"><b>${esc(prev.to.name)}</b>${prev.to.exit ? ` ${esc(prev.to.exit)}번 출구로 나와` : '에서 내려'} → <b>${esc(Lg.toLabel)}</b>까지 걸어가기</div>`
    : `<small>${esc(Lg.toLabel)}까지</small>`;
  const list = steps.length ? `<details><summary>걷는 길 안내 ${steps.length}단계</summary><ol class="wsteps">${steps.map(s =>
    `<li>${s.type === 'arrive' ? `${esc(Lg.toLabel)} 도착` : `${esc(s.text)} <small>${fmtDist(s.distM)}</small>`}</li>`).join('')}</ol></details>` : '';
  return `<li class="lg walk${Lg.transfer ? ' xfer' : ''}">${Lg.transfer ? '<span class="xt">환승</span> ' : ''}도보 ${fmtMin(Lg.min)} · ${fmtDist(Lg.distM)}${where}${list}
    <button class="mini" data-fitleg="${i}">걷는 길 지도에서 보기</button></li>`;
}
function detailHTML(r) {
  const head = `<div class="dh"><button class="back" data-act="back">← 경로 목록</button>
    <div class="sum"><b class="t">${fmtMin(r.time)}</b><span class="arr">${clock(r.time)} 도착</span><span class="cost">${won(r.cost)}</span></div>
    ${metaHTML(r)}
    <div class="acts"><button class="primary" data-act="go">${r.mode === 'car' ? '주행 안내 시작' : r.mode === 'walk' ? '도보 안내 시작 (실시간 위치)' : '이동 안내 시작'}</button></div>${extLinks(r)}</div>`;
  if (r.mode !== 'transit') {
    const steps = r.steps.length ? `<ol class="steps">${r.steps.map(s => `<li><span class="ar">${arrowSVG(s)}</span><div><b>${esc(s.text)}</b>${s.type !== 'arrive' ? `<small>이후 ${fmtDist(s.distM)}</small>` : ''}</div></li>`).join('')}</ol>`
      : '<div class="note err">상세 회전 안내를 불러오지 못했습니다. 위의 내비 앱 버튼을 이용하세요.</div>';
    return head + steps + (r.mode === 'car' && r.source === 'kakao' ? `<p class="foot">경로·시간·통행료: 카카오모빌리티(실시간 교통 반영). 유류비는 설정의 연비·유가로 계산${r.taxi ? ` · 같은 길 택시비 약 ${won(r.taxi)}` : ''}. 주차비는 포함되지 않습니다.</p>` : '') + (r.mode === 'car' && r.source !== 'kakao' ? '<p class="foot">경로: OpenStreetMap · OSRM. 통행료는 유료도로 거리로 계산한 추정치(1종 승용차·한국도로공사 요금 기준)로, 민자고속도로·하이패스 할인·출퇴근 할인은 다를 수 있습니다. 주차비와 실시간 교통은 반영되지 않습니다.</p>' : '');
  }
  const items = [`<li class="n start"><b>${esc(st.o.name)}</b><small>출발</small></li>`];
  r.legs.forEach((Lg, i) => items.push(Lg.type === 'walk' ? walkHTML(r, i) : rideHTML(Lg)));
  items.push(`<li class="n end"><b>${esc(st.d.name)}</b><small>도착</small></li>`);
  return head + `<ol class="tl">${items.join('')}</ol>` + (r.source === 'demo' ? '<p class="foot">데모 경로입니다. 실제 노선·요금은 ODsay 키를 설정하세요.</p>' : '<p class="foot">경로·요금: ODsay</p>');
}
function renderSheet() {
  const b = $('#sheetBody');
  if (st.view === 'favs') b.innerHTML = favListHTML();
  else if (!st.o || !st.d) b.innerHTML = emptyHTML();
  else if (st.busy) b.innerHTML = '<div class="state"><span class="spin"></span>가장 빠른 경로를 찾는 중…</div>';
  else if (st.view === 'detail' && st.sel) b.innerHTML = detailHTML(st.sel);
  else b.innerHTML = listHTML();
}
function setSheet(s) {
  document.body.classList.remove('sheet-low', 'sheet-mid', 'sheet-high'); document.body.classList.add('sheet-' + s);
  document.body.style.removeProperty('--sh');
  setTimeout(() => { if (M) M.invalidateSize(); syncFab(); }, 270);
}

/* ---------------- 이동·주행 안내 */
const G = { on: false, r: null, i: 0, k: 0, watch: null, off: 0, said: new Set(), lock: null, busy: false, free: 0, last: null };
function speak(t) {
  if (!S.voice || !('speechSynthesis' in window)) return;
  try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(t); u.lang = 'ko-KR'; u.rate = 1.05; speechSynthesis.speak(u); } catch {}
}
const buzz = () => { try { navigator.vibrate?.([300, 150, 300]); } catch {} };
function prepTurns(r) {
  if (!r.steps.length) r.steps = [{ text: '목적지 방향으로 이동', type: 'depart', lat: st.o.lat, lng: st.o.lng, distM: r.distM }, { text: '목적지 도착', type: 'arrive', lat: st.d.lat, lng: st.d.lng, distM: 0 }];
  let prev = 0;
  r.total = nearestOnLine({ lat: r.geom.at(-1)[0], lng: r.geom.at(-1)[1] }, r.geom).total;
  r.steps.forEach(s => { s.along = Math.max(prev, nearestOnLine(s, r.geom).along); prev = s.along; });
}
function startGuide(r) {
  if (KX.on) mapExpand(false);
  Object.assign(H, { course: null, prev: null });
  if (r.mode !== 'car') startCompass();
  if (r.mode !== 'transit') prepTurns(r);
  Object.assign(G, { on: true, r, i: r.mode === 'transit' ? 0 : Math.min(1, r.steps.length - 1), k: 0, off: 0, last: null, free: 0 });
  G.said.clear();
  document.body.classList.add('nav'); $('#nav').hidden = false;
  $('#navPrev').hidden = $('#navNext').hidden = false;
  setTimeout(() => { if (M) M.invalidateSize(); drawRoute(r, true); }, 50);
  navigator.wakeLock?.request('screen').then(l => { G.lock = l; }).catch(() => {});
  if ('geolocation' in navigator) G.watch = navigator.geolocation.watchPosition(onPos, () => { if (!G.last) $('#navSub').textContent = 'GPS 신호를 찾는 중입니다. 지하에서는 [다음]으로 단계를 넘기세요.'; }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
  updateGuide(null, true);
}
function stopGuide(msg) {
  if (G.watch != null) navigator.geolocation.clearWatch(G.watch);
  G.watch = null; G.on = false;
  try { G.lock?.release(); } catch {} G.lock = null;
  document.body.classList.remove('nav'); $('#nav').hidden = true;
  stopCompass(); G.target = null; $('#navCompass').hidden = true;
  if (liveLayer) liveLayer.clearLayers();
  if (msg) toast(msg);
  setTimeout(() => { if (M) M.invalidateSize(); syncFab(); drawRoute(st.sel, true); }, 50);
}
function onPos(pos) {
  const c = pos.coords, p = { lat: c.latitude, lng: c.longitude, acc: c.accuracy };
  updateCourse(c, p);
  G.last = p;
  if (M && Date.now() - G.free > 12000) M.setView([p.lat, p.lng], Math.max(M.getZoom(), G.r.mode === 'car' ? 16 : 17), { animate: true });
  updateGuide(p);
  if (!G.on) return;
  showMe(p); drawLive(p);
}
function setNav(icon, d1, d2, sub, remain) {
  $('#navIcon').innerHTML = icon; $('#navDist').textContent = d1; $('#navText').textContent = d2; $('#navSub').textContent = sub || ''; $('#navRemain').textContent = remain || '';
}
function updateGuide(p, first) { G.target = null; (G.r.mode === 'transit' ? guideTransit : guideTurns)(p, first); renderHeading(); }
function guideTurns(p, first) {
  const r = G.r, car = r.mode === 'car';
  let along = null;
  if (p) {
    const n = nearestOnLine(p, r.geom); along = n.along;
    if (n.d > (car ? 70 : 45)) { if (++G.off >= 3) reroute(p); } else G.off = 0;
    while (G.i < r.steps.length - 1 && r.steps[G.i].along <= along + 10) G.i++;
  }
  const s = r.steps[G.i], next = r.steps[G.i + 1];
  if (!car) { G.target = s; G.targetName = s.type === 'arrive' ? '목적지' : '다음 지점'; }
  const dTo = along == null ? null : Math.max(0, s.along - along);
  const left = along == null ? r.distM : Math.max(0, r.total - along), leftMin = r.time * left / Math.max(1, r.distM);
  setNav(arrowSVG(s, '#111318'), dTo == null ? (s.type === 'arrive' ? '도착' : `${fmtDist(r.steps[G.i - 1]?.distM ?? 0)} 앞`) : fmtDist(dTo), s.text,
    next ? `그다음: ${next.text}` : '', `남은 ${fmtDist(left)} · ${fmtMin(leftMin)} · ${clock(leftMin)} 도착`);
  if (first) speak(`안내를 시작합니다. ${r.steps[G.i - 1]?.road ? r.steps[G.i - 1].road + ' 방면으로 ' : ''}출발하세요.`);
  if (dTo == null) return;
  const far = car ? 300 : 60, near = car ? 50 : 15;
  if (dTo <= far && dTo > near * 2 && !G.said.has(G.i + 'a')) { G.said.add(G.i + 'a'); speak(`${car ? '300미터' : Math.round(dTo / 10) * 10 + '미터'} 앞, ${s.text.replace(' · ', ', ')}`); }
  if (dTo <= near && !G.said.has(G.i + 'b')) { G.said.add(G.i + 'b'); speak(s.text.replace(' · ', ', ')); }
  if (s.type === 'arrive' && dTo < 25) { speak('목적지에 도착했습니다. 안내를 종료합니다.'); stopGuide('목적지에 도착했습니다'); }
}
async function reroute(p) {
  if (G.busy) return;
  G.busy = true; G.off = 0; toast('경로를 다시 찾는 중…');
  try {
    const here = { name: '현재 위치', ...p };
    const r = G.r.mode === 'car' ? (await carRoutes(here, st.d))[0] : await walkRoute(here, st.d);
    if (r.source !== 'estimate' && G.on) { prepTurns(r); G.r = r; G.i = 1; G.said.clear(); drawRoute(r, false); speak('경로를 다시 계산했습니다.'); }
  } catch {}
  G.busy = false;
}
function guideTransit(p, first) {
  const r = G.r, Lg = r.legs[G.i], step = `${G.i + 1}/${r.legs.length}단계`;
  const remainMin = r.legs.slice(G.i).reduce((a, l) => a + l.min, 0);
  const remain = `${step} · 남은 약 ${fmtMin(remainMin)} · ${clock(remainMin)} 도착`;
  if (!Lg) return;
  if (Lg.type === 'walk') {
    const dd = p ? dist(p, Lg.to) : null, next = r.legs[G.i + 1];
    G.target = Lg.to; G.targetName = G.i === r.legs.length - 1 ? '목적지' : Lg.to.name;
    if (Lg.same) {
      setNav('<span>환승</span>', `${next.names[0]}`, `${Lg.from.name}에서 갈아타세요`, next.type === 'subway' ? `${next.names[0]} 갈아타는 곳 표지를 따라가세요` : next.type === 'taxi' ? '택시 승강장에서 택시를 타세요' : '같은 정류장에서 기다리세요', remain);
      if (!G.said.has(G.i + 'w')) { G.said.add(G.i + 'w'); speak(`${Lg.from.name}에서 ${next.names[0].replace(/\(데모\)/, '')}으로 갈아타세요.`); }
      setTimeout(() => { if (G.on && G.r === r && r.legs[G.i] === Lg) advance(); }, 6000);
      return;
    }
    let turn = '';
    if (Lg.steps?.length && p) {
      Lg.stepAlong ||= Lg.steps.map(s => nearestOnLine(s, Lg.geom).along);
      const me = nearestOnLine(p, Lg.geom).along, j = Lg.stepAlong.findIndex((a, k) => k > 0 && a > me + 5);
      if (j > 0 && Lg.steps[j].type !== 'arrive') turn = `${fmtDist(Lg.stepAlong[j] - me)} 앞 ${Lg.steps[j].text}`;
    }
    setNav('<span>도보</span>', dd == null ? fmtDist(Lg.distM) : fmtDist(dd), `${Lg.transfer ? '환승: ' : ''}${Lg.toLabel}까지 걸어가세요`,
      [turn, G.i === r.legs.length - 1 ? '' : nextRideHint(G.i + 1)].filter(Boolean).join(' · '), remain);
    if (first || !G.said.has(G.i + 'w')) { G.said.add(G.i + 'w'); speak(`${Lg.toLabel}까지 ${fmtDist(dd ?? Lg.distM).replace('m', '미터').replace('km', '킬로미터')} 걸어가세요.`); }
    if (dd != null && dd < 35) advance();
    return;
  }
  const unit = Lg.type === 'bus' ? '정류장' : '역', stops = Lg.stops;
  if (p) {
    let k = 0, best = Infinity;
    stops.forEach((s, j) => { const d = dist(p, s); if (d < best) { best = d; k = j; } });
    if (best < 600) G.k = Math.max(G.k, k);
  }
  const left = stops.length - 1 - G.k, icon = `<span style="color:#fff;background:${Lg.color};width:100%;height:100%;display:grid;place-items:center;border-radius:14px">${{ bus: '버스', subway: '지하철', taxi: '택시' }[Lg.type] || '승차'}</span>`;
  if (G.k === 0) {
    const nx = stops[1]?.name, wl = wayLabel(Lg);
    setNav(icon, `${Lg.names[0]}`, `${Lg.from.name}에서 승차`,
      [Lg.way ? `${Lg.way} 방면${wl ? '(' + wl + ')' : ''}` : '', nx ? `다음 ${unit} ${nx} 쪽` : '', Lg.door ? `${Lg.door.text}에서 타기` : '', Lg.from.ars ? '정류장 ' + Lg.from.ars : '', `${Lg.to.name}까지 ${Lg.count}개 ${unit}`].filter(Boolean).join(' · '), remain);
    if (!G.said.has(G.i + 'b')) { G.said.add(G.i + 'b'); speak(`${Lg.from.name}에서 ${Lg.names[0].replace(/\(데모\)/, '')}${Lg.way ? ', ' + Lg.way + ' 방면' : ''}을 타세요.${nx ? ` 다음 ${unit}이 ${nx}인 쪽입니다.` : ''}${Lg.door ? ` ${Lg.door.text}에서 타면 빨리 내릴 수 있습니다.` : ''}`); }
  } else {
    setNav(icon, left > 0 ? `${left}개 ${unit} 남음` : '지금 하차', `${Lg.to.name}에서 하차`,
      [Lg.type === 'subway' ? `내리는 문 ${Lg.side || '정보 없음'}` : `현재: ${stops[G.k].name}`, Lg.to.exit ? `${Lg.to.exit}번 출구로 나가세요` : ''].filter(Boolean).join(' · '), remain);
  }
  if (left === 1 && !G.said.has(G.i + '1')) { G.said.add(G.i + '1'); buzz(); speak(`다음 ${unit}, ${Lg.to.name}에서 내리세요.${Lg.side ? ` 내리는 문은 ${Lg.side}입니다.` : ''}${Lg.to.exit ? ` ${Lg.to.exit}번 출구로 나가세요.` : ''}`); }
  if (left === 0 && p && dist(p, Lg.to) < 200 && !G.said.has(G.i + '0')) { G.said.add(G.i + '0'); buzz(); speak(`${Lg.to.name}입니다. 지금 내리세요.`); setTimeout(() => { if (G.on && G.r === r) advance(); }, 4000); }
}
function nextRideHint(j) { const n = G.r.legs[j]; return n && n.type !== 'walk' ? `그다음: ${n.from.name}에서 ${n.names[0]} 승차` : ''; }
function advance(back) {
  const r = G.r;
  if (r.mode !== 'transit') { G.i = Math.max(1, Math.min(r.steps.length - 1, G.i + (back ? -1 : 1))); guideTurns(G.last); return; }
  G.i += back ? -1 : 1; G.k = 0;
  if (G.i < 0) G.i = 0;
  if (G.i >= r.legs.length) { G.i = r.legs.length - 1; speak('목적지에 도착했습니다.'); stopGuide('목적지에 도착했습니다'); return; }
  const Lg = r.legs[G.i];
  if (M && !G.last) fitTo(Lg.geom);
  guideTransit(G.last, true);
}

/* ---------------- 자주 가는 곳 저장 창 */
{
  const f = $('#favForm'), close = () => { $('#favModal').hidden = true; };
  $('#favPresets').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { f.elements.label.value = b.textContent; syncPresets(); } });
  f.elements.label.addEventListener('input', syncPresets);
  f.addEventListener('submit', e => {
    e.preventDefault();
    const { base, id } = st.favEdit, label = f.elements.label.value.trim() || '즐겨찾기';
    const rec = { id: id || 'f' + Date.now().toString(36), label, name: f.elements.pname.value.trim() || base.name, lat: base.lat, lng: base.lng, addr: base.addr && base.addr !== 'GPS' ? base.addr : '' };
    let L = favs();
    if (id) L = L.map(x => x.id === id ? rec : x);
    else { L = L.filter(x => !(PRESET.includes(label) && x.label === label) && dist(x, rec) >= 60); L.push(rec); }
    saveFavs(L); close(); toast(`'${label}' 저장했습니다`); renderSheet();
  });
  $('#favDel').addEventListener('click', () => {
    const { id } = st.favEdit, gone = favs().find(x => x.id === id);
    saveFavs(favs().filter(x => x.id !== id)); close(); toast(`'${gone?.label || ''}' 삭제했습니다`); renderSheet();
  });
  $('#favClose').addEventListener('click', close);
  $('#favModal').addEventListener('click', e => { if (e.target.id === 'favModal') close(); });
}

/* ---------------- 설정 */
function openSettings() {
  const f = $('#setForm');
  for (const k of Object.keys(DEF)) { const el = f.elements[k]; if (el.type === 'checkbox') el.checked = !!S[k]; else el.value = S[k]; }
  $('#originTxt').textContent = location.origin; $('#appVer').textContent = APP_VER; $('#odUse').textContent = `${odUse()}/${OD_FREE}`;
  $('#settings').hidden = false; f.elements.odsay.focus();
}
$('#setForm').addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target, before = S.odsay + S.kakao + S.kmpl + S.fuel + S.tol, oldJs = S.kakaojs;
  for (const k of Object.keys(DEF)) { const el = f.elements[k]; S[k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? (+el.value || DEF[k]) : el.value.trim(); }
  S.tol = Math.max(0, +f.elements.tol.value || 0);
  store.set('settings', S); $('#settings').hidden = true; toast('설정을 저장했습니다');
  if (oldJs !== S.kakaojs && window.kakao?.maps) { location.reload(); return; }
  if (before !== S.odsay + S.kakao + S.kmpl + S.fuel + S.tol && st.o && st.d) search();
});
$('#setClose').addEventListener('click', () => { $('#settings').hidden = true; });
$('#settings').addEventListener('click', e => { if (e.target.id === 'settings') $('#settings').hidden = true; });
$('#btnSet').addEventListener('click', openSettings);
// 카카오 검색 점검: 키·도메인·주소 검색이 실제로 되는지 폰에서 바로 확인
async function kakaoDiag() {
  const out = $('#kakaoDiag'), lines = [], log = s => { lines.push(s); out.textContent = lines.join('\n'); };
  out.hidden = false; $('#kakaoTest').disabled = true;
  const f = $('#setForm'), typed = f.elements.kakaojs.value.trim(), k = kakaoKey();
  const mask = x => x ? x.slice(0, 4) + '…' + x.slice(-4) : '없음';
  log('앱 버전 ' + APP_VER + ' · 주소 ' + location.origin);
  log('사용 중인 JS 키 ' + mask(k) + (S.kakaojs ? ' (설정에 넣은 키)' : ' (앱 기본 키)'));
  if (typed !== S.kakaojs) log('※ 방금 입력한 키는 [저장] 후에 적용됩니다');
  kakaoFailAt = 0;
  if (!window.kakao?.maps?.services) kakaoSDK = null;
  const ok = await loadKakaoSDK();
  if (!ok) {
    log('✗ 카카오 SDK 실패: ' + kakaoWhy);
    setTimeout(() => odsayDiag(log), 0);
    log('→ developers.kakao.com → 상단 [앱] → 이 키의 앱에서\n  ① 앱 → 플랫폼 키 → JavaScript 키 → JavaScript SDK 도메인에 ' + location.origin + ' 등록 (제품 링크 관리 아님)\n  ② 카카오맵(지도/로컬) 사용 설정 ON' + (S.kakaojs ? '\n  ③ 설정의 JS 키 칸을 비우면 앱 기본 키를 씁니다' : ''));
    $('#kakaoTest').disabled = false; return;
  }
  log('✓ 카카오 SDK 불러옴');
  const sv = kakao.maps.services, wait = p => Promise.race([p, new Promise(r => setTimeout(() => r([[], 'TIMEOUT']), 8000))]);
  const [kd, ks] = await wait(new Promise(r => new sv.Places().keywordSearch('서울역', (d, s) => r([d, s]))));
  log((ks === sv.Status.OK ? '✓' : '✗') + ' 상호 검색(서울역): ' + ks + ' ' + kd.length + '개');
  const q = $('#diagQ').value.trim() || '세종대로 110', { base, detail } = splitDetail(q);
  for (const t of ['EXACT', 'SIMILAR']) {
    const [ad, as] = await wait(new Promise(r => new sv.Geocoder().addressSearch(base, (d, s) => r([d, s]), { size: 5, analyze_type: sv.AnalyzeType?.[t] || t.toLowerCase() })));
    log((as === sv.Status.OK ? '✓' : as === sv.Status.ZERO_RESULT ? '–' : '✗') + ` 주소 검색 ${t}(${base}${detail ? ' / 상세: ' + detail : ''}): ${as} ${ad.length}개`);
    ad.slice(0, 3).forEach(x => log('   · ' + (x.road_address?.address_name || x.address_name) + ' [' + x.address_type + ']' + (x.road_address?.building_name ? ' ' + x.road_address.building_name : '')));
  }
  if (ks === sv.Status.ERROR) log('→ 검색이 거부됨: 사이트 도메인 등록 또는 카카오맵 사용 설정을 확인하세요');
  await odsayDiag(log);
  await naviDiag(log);
  $('#kakaoTest').disabled = false;
}
async function naviDiag(log) {
  log('\n[카카오 길찾기 · 승용차] REST 키 ' + (S.kakao ? S.kakao.slice(0, 4) + '…' + S.kakao.slice(-4) : '없음 → 기본 경로 서버(OSRM) 사용'));
  if (!S.kakao) return;
  try {
    const r = await kakaoNavi({ lat: 37.5547, lng: 126.9707 }, { lat: 37.4979, lng: 127.0276 }, false);
    log(`✓ 서울역→강남역 ${fmtMin(r[0].time)} · ${fmtDist(r[0].distM)} · 통행료 ${won(r[0].toll)}`);
  } catch (e) { log('✗ ' + e.message + '\n→ REST 키 확인, 또는 카카오 데브톡(카카오내비)에서 길찾기 API 사용 권한을 신청해야 할 수 있습니다'); }
}
async function odsayDiag(log) {
  log('\n[ODsay 대중교통] 키 ' + (odsayKey() ? odsayKey().slice(0, 4) + '…' + odsayKey().slice(-4) + (S.odsay ? ' (설정)' : ' (앱 기본)') : '없음'));
  if (!odsayKey()) return;
  const t1 = { lat: 37.5547, lng: 126.9707 }, t2 = { lat: 37.4979, lng: 127.0276 };
  log(`오늘 이 휴대폰 사용 ${odUse()}/${OD_FREE}건` + (odHit(t1, t2) ? ' · 최근 시험 결과 재사용(사용량 안 씀)' : ''));
  try {
    const r = await odsayRoutes({ lat: 37.5547, lng: 126.9707, name: '서울역' }, { lat: 37.4979, lng: 127.0276, name: '강남역' });
    log((r.length ? '✓' : '–') + ` 서울역→강남역 경로 ${r.length}개` + (r[0] ? ` · 1번 ${fmtMin(r[0].time)} ${won(r[0].cost)}` : ''));
  } catch (e) { log('✗ ' + e.message + (e.none || e.known ? '' : '\n→ lab.odsay.com → 애플리케이션 → 서비스 URI에 ' + location.origin + ' 등록 확인 · 오늘 무료 30건을 다 썼을 수도 있습니다')); }
}
$('#kakaoTest').addEventListener('click', kakaoDiag);

/* ---------------- 이벤트 */
for (const w of ['o', 'd']) {
  const el = input(w);
  el.addEventListener('focus', () => { activeW = w; el.select(); ++suggSeq; renderSugg(baseItems()); });
  el.addEventListener('input', () => onType(w));
  el.addEventListener('blur', () => (lastBlur = Date.now(), setTimeout(() => { if (document.activeElement !== input('o') && document.activeElement !== input('d')) { $('#sugg').hidden = true; if (st.favPick) endFavPick(); if (st[w]) el.value = st[w].name; syncClear(); } }, 180)));
  el.addEventListener('keydown', e => {
    if (e.key === 'Enter') { const it = suggItems.find(x => x.kind === 'place'); if (it) choose(it); }
    if (e.key === 'Escape') el.blur();
  });
}
$('#sugg').addEventListener('pointerdown', e => e.preventDefault());
$('#sugg').addEventListener('click', e => {
  const so = e.target.closest('[data-sort]');
  if (so) { SG.sort = so.dataset.sort; store.set('sort', SG.sort); SG.page = 1; runPlaceSearch(false); return; }
  const b = e.target.closest('button[data-i]'); if (b) choose(suggItems[+b.dataset.i]); });
document.querySelectorAll('[data-clear]').forEach(b => b.addEventListener('click', e => {
  e.preventDefault(); const w = b.dataset.clear; st[w] = null; store.set(w, null); input(w).value = ''; syncClear();
  st.routes = []; st.sel = null; renderSheet(); drawRoute(null, false); input(w).focus();
}));
$('#btnSwap').addEventListener('click', () => {
  [st.o, st.d] = [st.d, st.o]; store.set('o', st.o); store.set('d', st.d);
  input('o').value = st.o?.name || ''; input('d').value = st.d?.name || ''; syncClear();
  if (st.o && st.d) search(); else { drawOD(); renderSheet(); }
});
document.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => {
  st.mode = b.dataset.mode; store.set('mode', st.mode);
  document.querySelectorAll('.seg button').forEach(x => x.setAttribute('aria-selected', x === b));
  if (st.o && st.d) search(); else renderSheet();
}));
$('#sheetBody').addEventListener('click', e => {
  const card = e.target.closest('.card');
  if (card) { st.sel = st.routes[+card.dataset.i]; st.view = 'detail'; renderSheet(); $('#sheetBody').scrollTop = 0; drawRoute(st.sel, true); return; }
  const fv = e.target.closest('[data-fav]');
  if (fv) { const f = favs().find(x => x.id === fv.dataset.fav); if (f) setPlace('d', f); return; }
  const fu = e.target.closest('[data-favup]');
  if (fu) { const L = favs(), i = +fu.dataset.favup; if (i > 0) { [L[i - 1], L[i]] = [L[i], L[i - 1]]; saveFavs(L); renderSheet(); } return; }
  const fe = e.target.closest('[data-favedit]');
  if (fe) { const f = favs().find(x => x.id === fe.dataset.favedit); if (f) openFav(f, f); return; }
  const dc = e.target.closest('[data-dest]');
  if (dc) { setPlace('d', st.destChips[+dc.dataset.dest]); return; }
  const q = e.target.closest('[data-q]');
  if (q) { const [a, b] = q.dataset.q.split('|').map(n => localPlaces(n)[0]); st.o = a; st.d = b; store.set('o', a); store.set('d', b); input('o').value = a.name; input('d').value = b.name; syncClear(); search(); return; }
  const fl = e.target.closest('[data-fitleg]');
  if (fl && M && st.sel) { const Lg = st.sel.legs[+fl.dataset.fitleg]; if (innerWidth < 820) setSheet('low'); setTimeout(() => fitTo(Lg.geom), 280); return; }
  const z = e.target.closest('[data-zoom]');
  if (z && M) { const [la, ln] = z.dataset.zoom.split(',').map(Number); if (innerWidth < 820) setSheet('low'); setTimeout(() => M.setView([la, ln], 18), 280); return; }
  const a = e.target.closest('[data-act]');
  if (!a) return;
  if (a.dataset.act === 'back') { st.view = 'list'; renderSheet(); drawRoute(st.sel, true); }
  if (a.dataset.act === 'go' && st.sel) startGuide(st.sel);
  if (a.dataset.act === 'settings') openSettings();
  if (a.dataset.act === 'favAdd') startFavPick();
  if (a.dataset.act === 'favList') { st.view = 'favs'; renderSheet(); $('#sheetBody').scrollTop = 0; }
  if (a.dataset.act === 'favBack') { st.view = 'list'; renderSheet(); }
  if (a.dataset.act === 'favSave' && st.d) { const f = findFav(st.d); openFav(st.d, f); }
});
$('#navEnd').addEventListener('click', () => { speechSynthesis?.cancel?.(); stopGuide(); });
$('#navNext').addEventListener('click', () => advance(false));
$('#navPrev').addEventListener('click', () => advance(true));
$('#btnMe').addEventListener('click', () => {
  G.free = 0;
  if (G.on && G.last && M) M.setView([G.last.lat, G.last.lng], 17);
  else if (kShown() && KX.p) { KX.map.setLevel(3); KX.map.panTo(kLL(KX.p)); }
  else locate(null);
});
$('#pickCancel').addEventListener('click', () => { st.pick = null; $('#pickBar').hidden = true; setSheet('mid'); });

// 바텀시트 끌어올리기·내리기
{
  const h = $('#handle'); let y0 = 0, h0 = 0, moved = false;
  h.addEventListener('pointerdown', e => { y0 = e.clientY; h0 = $('#sheet').offsetHeight; moved = false; h.setPointerCapture(e.pointerId); document.body.classList.add('dragging'); });
  h.addEventListener('pointermove', e => {
    if (!h.hasPointerCapture(e.pointerId)) return;
    const dy = y0 - e.clientY; if (Math.abs(dy) > 6) moved = true;
    if (moved) document.body.style.setProperty('--sh', Math.max(120, Math.min(innerHeight - $('#top').offsetHeight - 40, h0 + dy)) + 'px');
  });
  h.addEventListener('pointerup', e => {
    document.body.classList.remove('dragging');
    if (!moved) { const c = document.body.classList; setSheet(c.contains('sheet-low') ? 'mid' : c.contains('sheet-mid') ? 'high' : 'low'); return; }
    const hh = $('#sheet').offsetHeight, H = innerHeight;
    setSheet(hh < H * 0.3 ? 'low' : hh < H * 0.62 ? 'mid' : 'high');
  });
}
addEventListener('resize', () => { if (M) M.invalidateSize(); syncFab(); });
const topRO = new ResizeObserver(() => document.documentElement.style.setProperty('--toph', $('#top').offsetHeight + 'px'));
topRO.observe($('#top'));

/* ---------------- 시작 */
initMap();
input('o').value = st.o?.name || ''; input('d').value = st.d?.name || ''; syncClear();
document.querySelectorAll('.seg button').forEach(x => x.setAttribute('aria-selected', x.dataset.mode === st.mode));
renderSheet(); drawOD(); syncFab();
startHere();
window.__bg = { st, G, H, startGuide, onPos, search };
}

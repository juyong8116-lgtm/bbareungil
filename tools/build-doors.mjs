// 내리는 문 방향 CSV(공공데이터포털 등) → js/doors.js 변환
// 사용법: node tools/build-doors.mjs 내리는문방향.csv [다른파일.csv ...]
// 열 이름은 자동으로 찾습니다(호선/노선, 역명, 방향/방면/상하행, 내리는문). 찾은 열을 화면에 출력합니다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const files = process.argv.slice(2);
if (!files.length) { console.error('사용법: node tools/build-doors.mjs 파일.csv [파일2.csv ...]'); process.exit(1); }

const decode = buf => {
  const u = new TextDecoder('utf-8').decode(buf);
  return (u.includes('�') ? new TextDecoder('euc-kr').decode(buf) : u).replace(/^﻿/, '');
};
function parseCSV(t) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}
const pick = (h, re, used) => h.findIndex((x, i) => re.test(x) && !used.includes(i));
const normSide = v => /양/.test(v) ? '양쪽' : /왼|좌/.test(v) ? '왼쪽' : /오른|우/.test(v) ? '오른쪽' : v.trim();
const normLine = v => { v = v.trim(); return /^\d+$/.test(v) ? `${+v}호선` : v.replace(/^0(?=\d)/, ''); };

const out = [];
for (const file of files) {
  const rows = parseCSV(decode(fs.readFileSync(file)));
  const h = rows[0].map(x => x.trim());
  const side = pick(h, /내리는|하차\s*방향|문\s*방향|door/i, []);
  const line = pick(h, /호선|노선|line/i, [side]);
  const stn = pick(h, /역명|역\s*이름|역사명|station/i, [side, line]);
  const dir = pick(h, /방면|방향|상하|상\/하|내외|다음|진행/i, [side, line, stn]);
  if (side < 0 || line < 0 || stn < 0) { console.error(`${file}: 필요한 열을 찾지 못했습니다. 열 목록: ${h.join(', ')}`); process.exit(1); }
  console.error(`${file}: 호선=[${h[line]}] 역=[${h[stn]}] 방향=[${dir >= 0 ? h[dir] : '없음'}] 내리는문=[${h[side]}] · ${rows.length - 1}행`);
  for (const r of rows.slice(1)) {
    if (!r[stn] || !r[side]) continue;
    out.push([normLine(r[line] || ''), r[stn].trim(), dir >= 0 ? (r[dir] || '').trim() : '', normSide(r[side])]);
  }
}
const dest = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'js', 'doors.js');
fs.writeFileSync(dest, `/* 자동 생성: node tools/build-doors.mjs ${files.map(f => path.basename(f)).join(' ')} */\nwindow.TD_DOORS = ${JSON.stringify(out)};\n`);
console.error(`${out.length}개 항목 → ${dest}`);

/*
 * icons.js
 * 機器アイコンと画面のアイコン(すべてこのアプリ用に描いた SVG)
 * 機器は、ネットワーク図でよく使う形(ルーター = 矢印の付いた円筒、スイッチ = 矢印の付いた平たい箱)をもとにしている
 */

const DEVICE_COLORS = {
  pc: '#2563eb',
  server: '#7c3aed',
  phone: '#be185d',
  switch: '#059669',
  l3switch: '#0f766e',
  router: '#ea580c',
  ap: '#0369a1',
  wlc: '#7e22ce',
  ws3: '#0891b2',
  satellite: '#4f46e5',
  internet: '#0284c7',
};

// 機器アイコン(viewBox 0 0 48 48)。c = 機器の色
const DEVICE_ICON_BODY = {
  // パソコン: モニターとキーボード
  pc: (c) => `
    <rect x="7" y="7" width="34" height="23" rx="2.5" fill="${c}"/>
    <rect x="10" y="10" width="28" height="17" rx="1" fill="#dbeafe"/>
    <path d="M13 23 L19 17 L24 21 L29 15 L35 21" fill="none" stroke="${c}" stroke-width="1.6" stroke-linejoin="round" opacity=".55"/>
    <path d="M21 30 h6 l1.5 5 h-9 z" fill="${c}" opacity=".8"/>
    <rect x="9" y="36" width="30" height="5" rx="1.5" fill="${c}" opacity=".9"/>
    <path d="M12 38.5 h24" stroke="#fff" stroke-width="1" stroke-dasharray="2 1.5" opacity=".7"/>`,
  // サーバー: ラックの段とランプ
  server: (c) => `
    <rect x="11" y="5" width="26" height="38" rx="3" fill="${c}"/>
    ${[9, 19, 29].map((y) => `
      <rect x="14" y="${y}" width="20" height="8" rx="1.5" fill="#ede9fe"/>
      <circle cx="18" cy="${y + 4}" r="1.6" fill="#22c55e"/>
      <path d="M22 ${y + 4} h9" stroke="${c}" stroke-width="1.6" stroke-linecap="round" opacity=".6"/>`).join('')}
    <rect x="9" y="42" width="30" height="2" rx="1" fill="${c}" opacity=".6"/>`,
  // IP 電話: 受話器と、画面・ボタンの付いた本体
  phone: (c) => `
    <path d="M10 17 H38 L42 41 H6 Z" fill="${c}"/>
    <path d="M5 13 C5 6 43 6 43 13 V17 H33 V13 H15 V17 H5 Z" fill="${c}" opacity=".75"/>
    <rect x="15" y="20" width="18" height="7" rx="1" fill="#fce7f3"/>
    ${[30, 34, 38].map((y) => [17, 23, 29].map((x) => `<rect x="${x}" y="${y}" width="3" height="2.2" rx=".6" fill="#fce7f3"/>`).join('')).join('')}`,
  // スイッチ: 平たい箱。上の面に、左右に流れる矢印
  switch: (c) => `
    <path d="M4 18 L12 11 H44 L36 18 Z" fill="${c}" opacity=".7"/>
    <rect x="4" y="18" width="32" height="15" fill="${c}"/>
    <path d="M36 18 L44 11 V26 L36 33 Z" fill="${c}" opacity=".85"/>
    <path d="M10 15.5 H29 M26 13.2 L29.5 15.5 L26 17.8" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M37 13.5 H18 M21 11.4 L17.5 13.5 L21 15.6" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
    ${[8, 13, 18, 23, 28].map((x) => `<rect x="${x}" y="25" width="3.2" height="3" rx=".5" fill="#ecfdf5"/>`).join('')}`,
  // L3 スイッチ: スイッチの箱の前に、ルーターと同じ4方向の矢印の丸
  l3switch: (c) => `
    <path d="M4 15 L12 8 H44 L36 15 Z" fill="${c}" opacity=".7"/>
    <rect x="4" y="15" width="32" height="25" fill="${c}"/>
    <path d="M36 15 L44 8 V33 L36 40 Z" fill="${c}" opacity=".85"/>
    <circle cx="20" cy="26" r="9" fill="#f0fdfa"/>
    <g fill="none" stroke="${c}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      <path d="M13 26 H18 M16.2 24.2 L18 26 L16.2 27.8"/>
      <path d="M27 26 H22 M23.8 24.2 L22 26 L23.8 27.8"/>
      <path d="M20 24 V19.5 M18.2 21.2 L20 19.4 L21.8 21.2"/>
      <path d="M20 28 V32.5 M18.2 30.8 L20 32.6 L21.8 30.8"/>
    </g>
    ${[8, 13, 18, 23, 28].map((x) => `<rect x="${x}" y="36.3" width="3.2" height="2.2" rx=".5" fill="#ccfbf1"/>`).join('')}`,
  // ルーター: 円筒。上の面に4方向の矢印
  router: (c) => `
    <path d="M5 19 V30 A19 7.5 0 0 0 43 30 V19 Z" fill="${c}"/>
    <ellipse cx="24" cy="19" rx="19" ry="7.5" fill="${c}"/>
    <ellipse cx="24" cy="19" rx="19" ry="7.5" fill="#fff" opacity=".22"/>
    <g fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M8.5 19 H18 M14.8 16.8 L18 19 L14.8 21.2"/>
      <path d="M39.5 19 H30 M33.2 16.8 L30 19 L33.2 21.2"/>
      <path d="M24 13 V16.2 M22 14.4 L24 12.6 L26 14.4"/>
      <path d="M24 25 V21.8 M22 23.6 L24 25.4 L26 23.6"/>
    </g>
    <path d="M5 30 A19 7.5 0 0 0 43 30" fill="none" stroke="#fff" stroke-width="1" opacity=".35"/>`,
  // AP: 天井に付ける丸い箱と電波
  ap: (c) => `
    <rect x="7" y="26" width="34" height="14" rx="7" fill="${c}"/>
    <circle cx="24" cy="33" r="3" fill="#bae6fd"/>
    <path d="M13 33 h4 M31 33 h4" stroke="#bae6fd" stroke-width="1.6" stroke-linecap="round"/>
    <g fill="none" stroke="${c}" stroke-width="2.4" stroke-linecap="round">
      <path d="M18.5 21 A8 8 0 0 1 29.5 21"/>
      <path d="M14 16 A14 14 0 0 1 34 16" opacity=".75"/>
      <path d="M9.5 11 A20.5 20.5 0 0 1 38.5 11" opacity=".5"/>
    </g>`,
  // WLC: ラックに入る箱。電波の印と、AP を束ねる線
  wlc: (c) => `
    <rect x="4" y="22" width="40" height="19" rx="3" fill="${c}"/>
    <rect x="8" y="32" width="5" height="5" rx="1" fill="#f3e8ff"/>
    <rect x="15" y="32" width="5" height="5" rx="1" fill="#f3e8ff"/>
    <circle cx="38" cy="27" r="1.7" fill="#4ade80"/>
    <circle cx="38" cy="34" r="1.7" fill="#f3e8ff"/>
    <g fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round">
      <path d="M24.5 31 A7 7 0 0 1 33.5 31 M26.8 33.8 A3.6 3.6 0 0 1 31.2 33.8"/>
    </g>
    <circle cx="29" cy="36.6" r="1.1" fill="#fff"/>
    <path d="M24 22 V15 M24 15 L11 9 M24 15 V7 M24 15 L37 9" stroke="${c}" stroke-width="2" stroke-linecap="round"/>
    <circle cx="11" cy="8.5" r="3" fill="${c}"/><circle cx="24" cy="6" r="3" fill="${c}"/><circle cx="37" cy="8.5" r="3" fill="${c}"/>`,
  // WS3(衛星端末): 箱とアンテナ、電波
  ws3: (c) => `
    <rect x="8" y="22" width="32" height="20" rx="3" fill="${c}"/>
    <rect x="11" y="25" width="17" height="4" rx="1" fill="#cffafe"/>
    <circle cx="33" cy="27" r="1.8" fill="#4ade80"/>
    <circle cx="33" cy="35" r="1.8" fill="#fde047"/>
    <path d="M12 36 h12" stroke="#cffafe" stroke-width="1.6" stroke-linecap="round"/>
    <path d="M17 22 V12" stroke="${c}" stroke-width="2.4" stroke-linecap="round"/>
    <circle cx="17" cy="11" r="2.6" fill="${c}"/>
    <g fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round">
      <path d="M22.5 6.5 A8 8 0 0 1 22.5 15.5"/>
      <path d="M26.5 3.5 A12.5 12.5 0 0 1 26.5 18.5" opacity=".6"/>
    </g>`,
  // 衛星: 本体と太陽電池パネル
  satellite: (c) => `
    <g transform="rotate(-30 24 24)">
      <rect x="2" y="18" width="14" height="12" rx="1" fill="${c}"/>
      <rect x="32" y="18" width="14" height="12" rx="1" fill="${c}"/>
      <path d="M6.7 18 V30 M11.3 18 V30 M2 24 H16 M36.7 18 V30 M41.3 18 V30 M32 24 H46" stroke="#e0e7ff" stroke-width="1"/>
      <path d="M16 24 H32" stroke="${c}" stroke-width="2"/>
      <rect x="18.5" y="16" width="11" height="16" rx="2.5" fill="${c}"/>
      <rect x="21" y="19" width="6" height="4" rx="1" fill="#e0e7ff"/>
    </g>
    <path d="M30 34 L36 40" stroke="${c}" stroke-width="2" stroke-linecap="round"/>
    <path d="M33 43 A6 6 0 0 0 39 37" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round"/>`,
  // インターネット: 雲と地球
  internet: (c) => `
    <path d="M13 36 A8 8 0 0 1 12 20.1 A11 11 0 0 1 33 16.5 A9.5 9.5 0 1 1 36 36 Z" fill="${c}"/>
    <circle cx="24" cy="27" r="7.5" fill="none" stroke="#fff" stroke-width="1.6"/>
    <path d="M16.5 27 H31.5 M24 19.5 C20 23 20 31 24 34.5 M24 19.5 C28 23 28 31 24 34.5" fill="none" stroke="#fff" stroke-width="1.3"/>`,
};

function deviceIcon(type, size = 36) {
  const body = DEVICE_ICON_BODY[type];
  if (!body) return '';
  return `<svg class="dev-svg" width="${size}" height="${size}" viewBox="0 0 48 48" aria-hidden="true">${body(DEVICE_COLORS[type])}</svg>`;
}

// 画面のアイコン(線画。viewBox 0 0 24 24、色は文字色)
const UI_ICON_PATHS = {
  logo: '<circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="18" r="2.5"/><circle cx="19" cy="18" r="2.5"/><path d="M11 7.2 L6.2 15.8 M13 7.2 L17.8 15.8 M7.5 18 H16.5"/>',
  select: '<path d="M5 3 L5 18 L9 14 L12 21 L14.5 20 L11.5 13 L17 13 Z"/>',
  cable: '<path d="M4 20 C4 13 11 13 11 8 V5 M9 5 H13 M9.5 5 V2.5 M12.5 5 V2.5"/><path d="M20 4 C20 11 13 11 13 16 V19 M11 19 H15 M11.5 19 V21.5 M14.5 19 V21.5"/>',
  ping: '<circle cx="5" cy="12" r="2"/><circle cx="19" cy="12" r="2"/><path d="M7.5 12 H16.5 M13.5 9 L16.5 12 L13.5 15"/>',
  delete: '<path d="M4 7 H20 M9 7 V4 H15 V7 M6.5 7 L7.5 20 H16.5 L17.5 7 M10 11 V16 M14 11 V16"/>',
  save: '<path d="M5 3 H16 L20 7 V21 H4 V3 Z M8 3 V8 H15 V3 M7 21 V14 H17 V21"/>',
  export: '<path d="M12 3 V15 M7 10 L12 15 L17 10 M4 17 V21 H20 V17"/>',
  import: '<path d="M12 15 V3 M7 8 L12 3 L17 8 M4 17 V21 H20 V17"/>',
  new: '<path d="M6 3 H14 L19 8 V21 H6 Z M14 3 V8 H19 M12.5 11.5 V17.5 M9.5 14.5 H15.5"/>',
  sample: '<path d="M12 4 V10 M9 7 H15"/><circle cx="12" cy="14" r="2"/><path d="M8.5 17.5 A5 5 0 0 1 8.5 10.5 M15.5 10.5 A5 5 0 0 1 15.5 17.5 M6 20 A8.5 8.5 0 0 1 6 8 M18 8 A8.5 8.5 0 0 1 18 20"/>',
  exercise: '<path d="M6 3 H18 V21 H6 Z M9 8 L10.5 9.5 L13 7 M9 13 L10.5 14.5 L13 12 M15 8.5 H16 M15 13.5 H16 M9 18 H15"/>',
  subnet: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M12 5 V19 M12 12 H21 M16.5 12 V19"/>',
  ports: '<rect x="3" y="7" width="18" height="10" rx="1.5"/><path d="M6.5 14 V12 M10 14 V12 M14 14 V12 M17.5 14 V12"/>',
  wifi: '<path d="M3 9.5 A13 13 0 0 1 21 9.5 M6.2 13 A8.5 8.5 0 0 1 17.8 13 M9.3 16.3 A4 4 0 0 1 14.7 16.3"/><circle cx="12" cy="19.3" r="1" fill="currentColor"/>',
  satlink: '<path d="M4 20 L10 14 M7 20 A3 3 0 0 0 4 17"/><path d="M14 4 L20 10 L16 14 L10 8 Z M12 12 L9 15"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="1.5"/><path d="M8 11 V7.5 A4 4 0 0 1 16 7.5 V11 M12 15 V17.5"/>',
  unlock: '<rect x="5" y="11" width="14" height="10" rx="1.5"/><path d="M8 11 V7.5 A4 4 0 0 1 15.6 6 M12 15 V17.5"/>',
  envelope: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M3.5 6.5 L12 13 L20.5 6.5"/>',
  steps: '<rect x="2.5" y="8" width="11" height="8" rx="1"/><path d="M3 9 L8 12.5 L13 9 M16.5 8 L20.5 12 L16.5 16"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9 L10 12 L7 15 M12 15 H17"/>',
};

function uiIcon(name, size = 16) {
  const p = UI_ICON_PATHS[name];
  if (!p) return '';
  return `<svg class="ui-svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
}

// ボタンの絵文字をアイコンに置き換える(data-icon の名前を使う)
function applyUiIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    if (el.querySelector(':scope > .ui-svg')) return;
    el.insertAdjacentHTML('afterbegin', uiIcon(el.dataset.icon, Number(el.dataset.iconSize) || 16));
  });
  root.querySelectorAll('[data-device-icon]').forEach((el) => {
    if (el.querySelector('.dev-svg')) return;
    el.innerHTML = deviceIcon(el.dataset.deviceIcon, Number(el.dataset.iconSize) || 34);
  });
}

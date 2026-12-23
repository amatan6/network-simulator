/*
 * app.js
 * UI / 状態管理 / 描画 / イベント処理
 * ネットワークの到達性ロジックは network.js (window.NetLogic) に分離している
 */

const DEVICE_TYPES = {
  pc: {
    label: 'PC', icon: '💻', width: 72, height: 64,
    portNames: ['NIC'],
  },
  server: {
    label: 'サーバー', icon: '🗄️', width: 72, height: 64,
    portNames: ['NIC'],
  },
  switch: {
    label: 'スイッチ', icon: '🔀', width: 160, height: 64,
    portNames: ['Fa0/1', 'Fa0/2', 'Fa0/3', 'Fa0/4', 'Fa0/5', 'Fa0/6', 'Fa0/7', 'Fa0/8'],
  },
  // L3 スイッチ: 中身は switch に layer3 の印を付けたもの(device.type は 'switch')
  l3switch: {
    label: 'L3 スイッチ', namePrefix: 'L3スイッチ', base: 'switch', icon: '🔀', width: 160, height: 64,
    portNames: ['Fa0/1', 'Fa0/2', 'Fa0/3', 'Fa0/4', 'Fa0/5', 'Fa0/6', 'Fa0/7', 'Fa0/8'],
  },
  router: {
    label: 'ルーター', icon: '📡', width: 100, height: 80,
    portNames: ['Gi0/0', 'Gi0/1', 'Gi0/2', 'Gi0/3'],
  },
  // 無線LAN(js/wlan.js・js/wlan-ui.js)
  ap: {
    label: 'アクセスポイント(AP)', namePrefix: 'AP', icon: '📶', width: 80, height: 64,
    portNames: ['Gi0'],
  },
  wlc: {
    label: '無線LANコントローラー(WLC)', namePrefix: 'WLC', icon: '📶', width: 112, height: 64,
    portNames: ['Gi1'],
  },
  ws3: {
    label: 'WS3(衛星端末)', namePrefix: 'WS3-', icon: '📶', width: 104, height: 72,
    portNames: ['LAN', 'アンテナ'],
  },
  satellite: {
    label: '衛星', icon: '🛰️', width: 96, height: 64,
    portNames: ['端末側', '地上局側'],
  },
  internet: {
    label: 'インターネット', icon: '☁️', width: 120, height: 72,
    portNames: ['回線'],
  },
};

const SAMPLE_WS3_SSID = 'WS3-SAMPLE';
const SAMPLE_WS3_PASS = 'sample-pass1';
// コマンドプロンプトは js/console.js

let state = { devices: [], connections: [] };
let mode = 'select'; // select | connect | ping | delete
let pendingPort = null; // {deviceId, portId}
let pendingPingDevice = null; // deviceId
let selectedDeviceId = null;
let idCounter = 1;
let dragMoved = false;

const canvasEl = document.getElementById('canvas');
const svgEl = document.getElementById('cable-layer');
const configPanelEl = document.getElementById('config-panel');
const configContentEl = document.getElementById('config-content');
const logListEl = document.getElementById('log-list');

// ---- ユーティリティ ----

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function getDevice(id) {
  return state.devices.find((d) => d.id === id) || null;
}

function getPortOffset(type, index, def) {
  if (type === 'pc' || type === 'server' || type === 'wlc') {
    return { x: def.width / 2, y: def.height };
  }
  if (type === 'ap') return { x: def.width / 2, y: 0 };
  if (type === 'switch') {
    return { x: ((index + 1) * def.width) / (def.portNames.length + 1), y: def.height };
  }
  if (type === 'router') {
    const positions = [
      { x: def.width / 2, y: 0 },
      { x: def.width, y: def.height / 2 },
      { x: def.width / 2, y: def.height },
      { x: 0, y: def.height / 2 },
    ];
    return positions[index];
  }
  if (type === 'ws3') {
    return index === 0 ? { x: def.width / 2, y: def.height } : { x: def.width / 2, y: 0 };
  }
  if (type === 'satellite') {
    return index === 0 ? { x: def.width * 0.3, y: def.height } : { x: def.width, y: def.height / 2 };
  }
  if (type === 'internet') {
    return { x: 0, y: def.height / 2 };
  }
  return { x: 0, y: 0 };
}

function getPortAbsolutePos(device, portId) {
  const def = DEVICE_TYPES[device.type];
  const idx = device.ports.findIndex((p) => p.id === portId);
  const offset = getPortOffset(device.type, idx, def);
  return { x: device.x + offset.x, y: device.y + offset.y };
}

function centerOf(device) {
  const def = DEVICE_TYPES[device.type];
  return { x: device.x + def.width / 2, y: device.y + def.height / 2 };
}

function isPortConnected(deviceId, portId) {
  return state.connections.some(
    (c) => (c.fromDevice === deviceId && c.fromPort === portId)
        || (c.toDevice === deviceId && c.toPort === portId)
  );
}

function findConnectionByPort(deviceId, portId) {
  return state.connections.find(
    (c) => (c.fromDevice === deviceId && c.fromPort === portId)
        || (c.toDevice === deviceId && c.toPort === portId)
  ) || null;
}

// 画面内ダイアログ(埋め込み環境では confirm() やダウンロードが使えないため自前で出す)
// buttons: [{ label, value, kind: 'primary'|'danger', action }]。action が true を返すと閉じずに残る
function showModal({ message, text, buttons }) {
  const modalEl = document.getElementById('modal');
  const textEl = document.getElementById('modal-text');
  const actionsEl = document.getElementById('modal-actions');
  document.getElementById('modal-message').textContent = message;
  textEl.hidden = text == null;
  textEl.value = text == null ? '' : text;
  actionsEl.innerHTML = '';

  return new Promise((resolve) => {
    const close = (value) => {
      modalEl.classList.add('hidden');
      document.removeEventListener('keydown', onKey);
      resolve(value);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(false);
    };
    buttons.forEach((b) => {
      const btn = document.createElement('button');
      btn.textContent = b.label;
      if (b.kind) btn.className = b.kind;
      btn.addEventListener('click', async () => {
        if (b.action && (await b.action(btn))) return;
        close(b.value);
      });
      actionsEl.appendChild(btn);
    });
    document.addEventListener('keydown', onKey);
    modalEl.classList.remove('hidden');
    const focusBtn = actionsEl.querySelector('.primary, .danger') || actionsEl.lastChild;
    if (focusBtn) focusBtn.focus();
  });
}

function askConfirm(message, okLabel) {
  return showModal({
    message,
    buttons: [
      { label: 'キャンセル', value: false },
      { label: okLabel, value: true, kind: 'danger' },
    ],
  });
}

// 設定変更に対応するCisco IOSコマンドをログに出す(CCNAのコマンド学習用)
function iosLog(device, ...commands) {
  log(`⌨ [${device.name}] ${commands.join(' ; ')}`);
}

function vlanColor(vlan) {
  return `hsl(${(vlan * 67) % 360}, 70%, 42%)`;
}

let quietApply = false; // 設定ファイルを読み込んでいる間(js/backup-ui.js)。ログ・描画・保存をしない

function log(msg) {
  if (quietApply) return;
  const line = document.createElement('div');
  line.className = 'log-line';
  const t = new Date().toLocaleTimeString('ja-JP', { hour12: false });
  line.textContent = `[${t}] ${msg}`;
  logListEl.prepend(line);
  while (logListEl.children.length > 60) logListEl.removeChild(logListEl.lastChild);
}

// ---- 機器の作成/削除 ----

// 部品・アイコンの種類(L3 スイッチだけ device.type と違う)
function deviceKind(device) {
  return device.layer3 ? 'l3switch' : device.type;
}

function nextDeviceName(type) {
  const count = state.devices.filter((d) => deviceKind(d) === type).length + 1;
  const def = DEVICE_TYPES[type];
  return `${def.namePrefix || def.label}${count}`;
}

// 機器データを作って state に入れる(描画はしない)。x, y は機器の中心
function createDevice(type, x, y, name) {
  const def = DEVICE_TYPES[type];
  const id = `dev${idCounter++}`;
  const ports = def.portNames.map((pname, i) => ({ id: `p${i}`, name: pname, ip: '', mask: '' }));
  const device = {
    id,
    type: def.base || type,
    ...(type === 'l3switch' ? { layer3: true } : {}),
    name: name || nextDeviceName(type),
    x: Math.max(0, Math.round(x - def.width / 2)),
    y: Math.max(0, Math.round(y - def.height / 2)),
    ports,
    gateway: '',
  };
  window.NetLogic.normalizeDevice(device);
  state.devices.push(device);
  return device;
}

function addDevice(type, x, y) {
  if (!DEVICE_TYPES[type]) return;
  const device = createDevice(type, x, y);
  log(`${device.name} をキャンバスに配置しました`);
  if (type === 'l3switch') log(`${device.name}: VLAN どうしをつなぐには、ip routing を入れて、interface vlan にゲートウェイの IP を付けます`);
  if (type === 'wlc') log(`${device.name}: 管理用の IP を付けて、WLAN(SSID)を作ります。スイッチにつなぐポートは trunk にします`);
  if (type === 'ap') log(`${device.name}: スイッチにつなぐと、WLC を探して登録します。SSID は WLC で作ります`);
  if (type === 'ws3') log(`${device.name}: アンテナ(上の●)を衛星へ、LAN(下の●)をPC/スイッチへつなぎます。Wi-FiはPC側で接続先SSIDを選びます`);
  render();
  autoSave();
}

function connectPorts(a, aPort, b, bPort) {
  state.connections.push({ id: `c${idCounter++}`, fromDevice: a.id, fromPort: aPort, toDevice: b.id, toPort: bPort });
}

// WS3の練習用サンプル: PC(有線) と ノートPC(Wi-Fi) → WS3 → 衛星 → インターネット(8.8.8.8)
async function loadWs3Sample() {
  if (state.devices.length > 0
    && !(await askConfirm('今のトポロジーを破棄して、WS3(衛星)のサンプル構成を読み込みますか？', 'サンプルを読み込む'))) return;
  state = { devices: [], connections: [] };
  idCounter = 1;
  selectedDeviceId = null;
  pendingPort = null;
  pendingPingDevice = null;
  const inet = createDevice('internet', 720, 120, 'インターネット');
  const sat = createDevice('satellite', 420, 70, '衛星');
  const ws3 = createDevice('ws3', 360, 270, 'WS3-1');
  const pc = createDevice('pc', 240, 440, 'PC1');
  const note = createDevice('pc', 480, 440, 'ノートPC');
  pc.ipMode = 'dhcp';
  note.ipMode = 'dhcp';
  note.conn = 'wifi';
  note.wifi = { ssid: SAMPLE_WS3_SSID, password: SAMPLE_WS3_PASS };
  connectPorts(pc, 'p0', ws3, 'p0');
  connectPorts(ws3, 'p1', sat, 'p0');
  connectPorts(sat, 'p1', inet, 'p0');
  selectedDeviceId = pc.id;
  setMode('select');
  autoSave();
  log('WS3のサンプルを読み込みました。PC1 の設定パネル下の「コマンドプロンプト」で ping 8.8.8.8 や nslookup www.google.com を試してください');
}

async function deleteDevice(deviceId) {
  const device = getDevice(deviceId);
  if (!device) return;
  if (!(await askConfirm(`${device.name} を削除しますか？接続されているケーブルも削除されます。`, '削除する'))) return;
  state.connections = state.connections.filter(
    (c) => c.fromDevice !== deviceId && c.toDevice !== deviceId
  );
  state.devices = state.devices.filter((d) => d.id !== deviceId);
  if (selectedDeviceId === deviceId) selectedDeviceId = null;
  log(`${device.name} を削除しました`);
  render();
  autoSave();
}

function deleteConnection(connectionId) {
  const conn = state.connections.find((c) => c.id === connectionId);
  if (!conn) return;
  state.connections = state.connections.filter((c) => c.id !== connectionId);
  log('ケーブルを削除しました');
  render();
  autoSave();
}

// ---- モード管理 ----

function updateModeIndicator() {
  const el = document.getElementById('mode-indicator');
  const texts = {
    select: ['select', '選択/移動', '機器をドラッグで移動、クリックで設定を開きます'],
    connect: ['cable', 'ケーブル接続', '2つのポート(●)を順にクリックして接続します'],
    ping: ['ping', 'Ping', '送信元のPC/サーバーをクリック→宛先(PC・ルーター・AP・WLC・WS3・インターネット)をクリックすると疎通確認します'],
    delete: ['delete', '削除', '機器やケーブル、ポート(●)をクリックして削除します'],
  };
  const t = texts[mode];
  el.dataset.mode = mode;
  el.innerHTML = t ? `<b>${uiIcon(t[0], 14)} ${t[1]}モード</b><br>${t[2]}` : '';
}

// ---- クリック処理 ----

function onDeviceClick(deviceId) {
  if (dragMoved) { dragMoved = false; return; }
  if (mode === 'select') {
    selectDevice(deviceId);
  } else if (mode === 'delete') {
    deleteDevice(deviceId);
  } else if (mode === 'ping') {
    onDeviceClickForPing(deviceId);
  } else if (mode === 'connect') {
    log('ケーブル接続は機器上のポート(●)をクリックしてください');
  }
}

function onPortClick(deviceId, portId) {
  if (mode === 'connect') {
    if (isPortConnected(deviceId, portId)) {
      log('このポートには既にケーブルが接続されています');
      return;
    }
    if (!pendingPort) {
      pendingPort = { deviceId, portId };
      render();
      return;
    }
    if (pendingPort.deviceId === deviceId && pendingPort.portId === portId) {
      pendingPort = null;
      render();
      return;
    }
    if (pendingPort.deviceId === deviceId) {
      log('同じ機器のポート同士は接続できません');
      return;
    }
    const conn = {
      id: `c${idCounter++}`,
      fromDevice: pendingPort.deviceId,
      fromPort: pendingPort.portId,
      toDevice: deviceId,
      toPort: portId,
    };
    state.connections.push(conn);
    log(`ケーブルを接続しました: ${getDevice(pendingPort.deviceId).name} ↔ ${getDevice(deviceId).name}`);
    pendingPort = null;
    render();
    autoSave();
    return;
  }
  if (mode === 'delete') {
    const conn = findConnectionByPort(deviceId, portId);
    if (conn) {
      deleteConnection(conn.id);
    } else {
      log('このポートにはケーブルが接続されていません');
    }
    return;
  }
  if (mode === 'select') {
    selectDevice(deviceId);
    return;
  }
  if (mode === 'ping') {
    onDeviceClickForPing(deviceId);
  }
}

function selectDevice(deviceId) {
  selectedDeviceId = deviceId;
  render();
}

function isHostDevice(device) {
  return device.type === 'pc' || device.type === 'server';
}

// Pingモードで宛先に機器以外(インターネット/WS3/ルーター)を選んだときのIPアドレス
function pingTargetIp(src, dst) {
  if (dst.type === 'internet') {
    const h = dst.inet.hosts.find((x) => x.dns) || dst.inet.hosts[0];
    return h ? h.ip : '';
  }
  if (dst.type === 'ws3') return src.conn === 'wifi' ? dst.ws3.wlan.ip : dst.ws3.lan.ip;
  if (dst.type === 'router') {
    const p = dst.ports.find((x) => window.NetLogic.isValidIp(x.ip));
    return p ? p.ip : '';
  }
  if (dst.type === 'switch') {
    const v = window.NetLogic.l3Interfaces(dst)[0] || (dst.svis || []).find((x) => !x.shutdown && window.NetLogic.isValidIp(x.ip));
    return v ? v.ip : '';
  }
  if (window.NetLogic.isAirDevice(dst)) return dst.ports[0].ip;
  return '';
}

function onDeviceClickForPing(deviceId) {
  const device = getDevice(deviceId);
  if (!device) return;
  if (!pendingPingDevice && !isHostDevice(device)) {
    log(`${device.name}: Pingの送信元に選べるのはPCとサーバーです`);
    return;
  }
  if (pendingPingDevice && !isHostDevice(device)) {
    const src = getDevice(pendingPingDevice);
    const ip = pingTargetIp(src, device);
    const ip6 = v6PingTarget(src, device);
    if (ip6) {
      pendingPingDevice = null;
      render();
      runPing6(src.id, ip6);
      return;
    }
    if (!ip) {
      log(`${device.name}: 宛先に選べるのはPC・サーバー・ルーター・AP・WLC・WS3・インターネット・管理IPのあるスイッチです(IPアドレスが必要)`);
      return;
    }
    pendingPingDevice = null;
    render();
    runPingIp(src.id, ip);
    return;
  }
  if (!pendingPingDevice) {
    pendingPingDevice = deviceId;
    render();
    log(`送信元: ${device.name} を選択しました。次に宛先の機器をクリックしてください`);
    return;
  }
  if (pendingPingDevice === deviceId) {
    pendingPingDevice = null;
    render();
    return;
  }
  const srcId = pendingPingDevice;
  pendingPingDevice = null;
  render();
  runPing(srcId, deviceId);
}

// ---- Ping実行とアニメーション ----

function runPing(srcId, dstId) {
  refreshDhcp();
  const ip6 = v6PingTarget(getDevice(srcId), getDevice(dstId));
  if (ip6) {
    runPing6(srcId, ip6);
    return;
  }
  const result = window.NetLogic.pingCheck(state.devices, state.connections, srcId, dstId);
  // シミュレーションモードでは、最後まで見てから結果をログに出す
  if (simStart([{ type: 'icmp', srcId, dstId }], () => showPingResult(result))) return;
  showPingResult(result);
}

function runPingIp(srcId, ip, count) {
  refreshDhcp();
  const result = window.NetLogic.pingIp(state.devices, state.connections, srcId, ip, count || 4);
  log(`📡 ${getDevice(srcId).name} → ping ${ip}`);
  if (!simStart([{ type: 'icmp', srcId, dstIp: ip }], () => showPingResult(result))) showPingResult(result);
  return result;
}

function showPingResult(result) {
  log((result.success ? '✅ ' : '❌ ') + result.message);

  const seen = new Set();
  [result.portPath, result.replyPortPath].forEach((path) => {
    window.NetLogic.findMirrorCaptures(state.devices, state.connections, path).forEach((c) => {
      const msg = `🔍 ${c.switchName} のポートミラー(${c.viaPortNames.join('/')} → ${c.capturePortName})経由で ${c.captureDeviceName} からこの通信をキャプチャできます`;
      if (seen.has(msg)) return;
      seen.add(msg);
      log(msg);
    });
  });

  animatePing(result.devicePath, result.success);
}

function animatePing(devicePath, success, always) {
  if (sim.on && !always) return; // シミュレーションモードでは、1段ずつの表示にまかせる
  if (!devicePath || devicePath.length === 0) return;
  const points = devicePath.map((id) => centerOf(getDevice(id))).filter(Boolean);
  if (points.length === 0) return;

  const marker = document.createElement('div');
  marker.className = 'ping-marker';
  marker.style.left = `${points[0].x}px`;
  marker.style.top = `${points[0].y}px`;
  canvasEl.appendChild(marker);

  const types = devicePath.map((id) => (getDevice(id) || {}).type);
  let i = 0;
  function step() {
    if (i >= points.length - 1) {
      marker.classList.add(success ? 'ping-success' : 'ping-fail');
      setTimeout(() => marker.remove(), 900);
      return;
    }
    const to = points[i + 1];
    // 衛星区間は遅延が大きいので、ゆっくり動かす
    const slow = types[i] === 'satellite' || types[i + 1] === 'satellite';
    const sec = slow ? 1.3 : 0.45;
    marker.classList.toggle('ping-sat', slow);
    marker.style.transition = `left ${sec}s linear, top ${sec}s linear`;
    marker.style.left = `${to.x}px`;
    marker.style.top = `${to.y}px`;
    i++;
    setTimeout(step, sec * 1000 + 20);
  }
  setTimeout(step, 60);
}

// ---- ドラッグ移動 ----

function startDrag(e, deviceId) {
  e.preventDefault();
  const device = getDevice(deviceId);
  const startX = e.clientX;
  const startY = e.clientY;
  const origX = device.x;
  const origY = device.y;
  dragMoved = false;
  const places = airPlaces();

  function onMove(ev) {
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragMoved = true;
    device.x = Math.max(0, origX + dx);
    device.y = Math.max(0, origY + dy);
    const el = canvasEl.querySelector(`.device[data-id="${deviceId}"]`);
    if (el) {
      el.style.left = `${device.x}px`;
      el.style.top = `${device.y}px`;
    }
    renderCables();
  }
  function onUp() {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    if (!dragMoved) return;
    logRoaming(places);
    autoSave();
  }
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

// ---- 描画 ----

function render() {
  renderDevices();
  renderCables();
  renderConfigPanel();
  updateDock();
}

// DHCPの機器にWS3からアドレスを割り当て直す(構成が変わるたびに呼ぶ)
// err-disabled・ポートセキュリティ違反のときに IOS が出すメッセージ
function errDisableLines({ port, reason, action, mac }) {
  const full = fullIfName(port.name);
  const down = `%PM-4-ERR_DISABLE: ${reason} error detected on ${port.name}, putting ${port.name} in err-disable state`;
  if (reason === 'bpduguard') return [`%SPANTREE-2-BLOCK_BPDUGUARD: Received BPDU on port ${full} with BPDU Guard enabled. Disabling port.`, down];
  if (action === 'protect') return [];
  const viol = `%PORT_SECURITY-2-PSECURE_VIOLATION: Security violation occurred, caused by MAC address ${ciscoMac(mac)} on port ${full}.`;
  return action === 'shutdown' ? [down, viol] : [viol];
}

function errDisableLog({ device, port, reason, action, mac, from, elsewhere }) {
  const head = `⛔ ${device.name} ${port.name}: `;
  if (reason === 'bpduguard') {
    log(`${head}BPDU ガードが有効なポートにスイッチがつながったため err-disabled になりました(直すには原因を取り除いて shutdown → no shutdown)`);
    return;
  }
  const who = `${from}(${ciscoMac(mac)})は${elsewhere ? ` ${elsewhere} に登録済みの MAC な` : '許可していない MAC な'}ので、ポートセキュリティ違反。`;
  const what = {
    shutdown: 'ポートを止めました(err-disabled。直すには原因を取り除いて shutdown → no shutdown)',
    restrict: 'この機器のフレームだけ捨てます(restrict: ログと違反の数が残る)',
    protect: 'この機器のフレームだけ捨てます(protect: 実機ではログも違反の数も残らない)',
  }[action];
  log(head + who + what);
}

function notifyErrDisable(list) {
  list.forEach((t) => {
    iosMsg(t.device, ...errDisableLines(t)); // js/timelog-ui.js
    errDisableLog(t);
  });
}

// HSRP の役が変わったとき、IOS と同じメッセージをコンソールに出す
function notifyHsrp(list) {
  list.forEach(({ device, ifName, group, vip, from, to }) => {
    const line = (x, y) => `%HSRP-5-STATECHANGE: ${fullIfName(ifName)} Grp ${group} state ${x} -> ${y}`;
    const steps = { Active: from === 'Standby' ? [line('Standby', 'Active')] : [line('Speak', 'Standby'), line('Standby', 'Active')], Standby: from === 'Active' ? [line('Active', 'Speak'), line('Speak', 'Standby')] : [line('Speak', 'Standby')] }[to];
    iosMsg(device, ...(steps || [line(from, to)]));
    if (to === 'Active') log(`🔁 ${device.name} ${ifName} が HSRP グループ ${group} の Active になりました(仮想 IP ${vip} あての通信を受け持つ)`);
  });
}

function refreshDhcp() {
  // 止まったポート(BPDU ガード・ポートセキュリティ)を先に決めてから、DHCP でアドレスを配る
  notifyHsrp(window.NetLogic.updateHsrp(state.devices, state.connections));
  const tripped = window.NetLogic.updateErrDisable(state.devices, state.connections);
  notifyErrDisable(tripped);
  if (tripped.length) notifyHsrp(window.NetLogic.updateHsrp(state.devices, state.connections));
  window.NetLogic.applyDhcp(state.devices, state.connections);
  notifyDot1x(); // js/dot1x-ui.js
  notifyDhcp(); // js/snoop-ui.js
  notifyIpsg(); // js/ipsg-ui.js
  notifyArp(); // js/arp-ui.js
  notifyNtp(); // js/timelog-ui.js
  notifyQos(); // js/qos-ui.js
}

// 機器アイコンの下に出す1行
function deviceSubLabel(device) {
  if (device.type === 'ws3') return device.ws3.lan.ip;
  if (device.type === 'satellite') return `RTT 約${device.sat.rttMs}ms`;
  if (device.type === 'internet') {
    const h = device.inet.hosts[0];
    return h ? `${h.ip} ほか` : '';
  }
  if (device.type === 'switch') {
    const ips = window.NetLogic.l3Configs(device).filter(({ cfg }) => !cfg.shutdown && window.NetLogic.isValidIp(cfg.ip)).map(({ cfg }) => cfg.ip);
    return ips.length > 1 ? `${ips[0]} ほか` : ips[0] || '';
  }
  const ip = device.ports[0] ? device.ports[0].ip : '';
  return ip || window.NetLogic.v6Main(state.devices, state.connections, device.id); // IPv4 が無ければ IPv6
}

// アクセスポートの先の機器に付ける印。802.1X を使っているポートは、錠の絵も付ける
function accessBadge(port) {
  const st = window.NetLogic.dot1xState(port);
  if (st && st.blocked) return `<div class="vlan-badge dot1x-ng" title="${escapeHtml(st.text)}">${uiIcon('lock', 10)}未認証</div>`;
  const vlan = window.NetLogic.accessVlanOf(port);
  return `<div class="vlan-badge" style="background:${vlanColor(vlan)}"${st ? ` title="${escapeHtml(st.text)}"` : ''}>${st ? uiIcon('unlock', 10) : ''}VLAN ${vlan}</div>`;
}

function deviceBadge(device) {
  if (window.NetLogic.isAirDevice(device)) return airBadge(device);
  if (isHostDevice(device)) {
    if (device.conn === 'wifi') {
      const a = airNow.assoc.get(device.id);
      if (a && a.ok && a.vlan) return `<div class="vlan-badge" style="background:${vlanColor(a.vlan)}" title="${escapeHtml(a.ap.name)} につながって VLAN ${a.vlan} に入っている">${uiIcon('wifi', 10)}VLAN ${a.vlan}</div>`;
      return a && a.ok
        ? `<div class="vlan-badge wifi-badge">${uiIcon('wifi', 10)}Wi-Fi</div>`
        : `<div class="vlan-badge wifi-badge ng" title="Wi-Fi未接続">${uiIcon('wifi', 10)}未接続</div>`;
    }
    const att = window.NetLogic.attachedSwitchPort(state.devices, state.connections, device.id, device.ports[0].id);
    if (att && att.port.routed) return '<div class="vlan-badge routed-badge" title="no switchport(L3 のポート)">routed</div>';
    if (att) {
      return att.port.mode === 'trunk'
        ? '<div class="vlan-badge trunk-badge">trunk</div>'
        : accessBadge(att.port);
    }
  }
  if (device.type === 'router' || device.layer3) {
    const list = window.NetLogic.hsrpInfo(state.devices, state.connections, device.id).list;
    if (list.length) {
      const same = list.every((g) => g.state === list[0].state);
      const text = same ? list[0].state : list.map((g) => `${g.group}:${g.state}`).join(' ');
      const tip = list.map((g) => `${g.ifName} グループ ${g.group}: ${g.state}(仮想 IP ${g.vip || '未設定'}、優先度 ${g.prio})`).join('\n');
      return `<div class="vlan-badge hsrp-badge ${same ? list[0].state.toLowerCase() : 'mixed'}" title="${escapeHtml(tip)}">HSRP ${escapeHtml(text)}</div>`;
    }
  }
  if (device.type === 'ws3') {
    const st = window.NetLogic.ws3Status(state.devices, state.connections, device);
    return st.uplink.ok
      ? `<div class="vlan-badge ws3-badge ok" title="衛星回線 接続中">${uiIcon('satlink', 10)}接続中</div>`
      : `<div class="vlan-badge ws3-badge ng" title="${escapeHtml(st.uplink.message)}">${uiIcon('satlink', 10)}未接続</div>`;
  }
  return '';
}

function renderDevices() {
  refreshDhcp();
  refreshAir();
  const swViews = window.NetLogic.switchPortViews(state.devices, state.connections).views;
  canvasEl.querySelectorAll('.device').forEach((el) => el.remove());
  state.devices.forEach((device) => {
    const def = DEVICE_TYPES[device.type];
    const el = document.createElement('div');
    el.className = `device device-${device.type}${device.layer3 ? ' device-l3switch' : ''}`
      + (device.id === selectedDeviceId ? ' selected' : '')
      + (device.id === pendingPingDevice ? ' ping-pending' : '');
    el.dataset.id = device.id;
    el.style.left = `${device.x}px`;
    el.style.top = `${device.y}px`;
    el.style.width = `${def.width}px`;
    el.style.height = `${def.height}px`;

    const sub = deviceSubLabel(device);
    el.innerHTML = `
      <div class="device-icon">${deviceIcon(deviceKind(device), device.type === 'router' ? 36 : 30)}</div>
      <div class="device-label">${escapeHtml(device.name)}</div>
      ${sub ? `<div class="device-ip${sub.includes('::') ? ' v6" title="' + escapeHtml(sub) : ''}">${escapeHtml(sub)}</div>` : ''}
      ${deviceBadge(device)}
    `;

    device.ports.forEach((port, idx) => {
      const offset = getPortOffset(device.type, idx, def);
      const dot = document.createElement('div');
      const connected = isPortConnected(device.id, port.id);
      const pending = pendingPort && pendingPort.deviceId === device.id && pendingPort.portId === port.id;
      const link = window.NetLogic.portStatus(state.devices, state.connections, device.id, port.id);
      const sv = swViews.get(`${device.id}|${port.id}`);
      dot.className = 'port-dot' + (connected ? ' connected' : ' unconnected') + (pending ? ' pending' : '')
        + (port.shutdown ? ' shut' : '') + (connected && (link === 'down' || link === 'err') ? ' linkdown' : '')
        + (link === 'up' && sv && sv.blk.length ? ' stp-blk' : '');
      dot.dataset.name = port.name;
      dot.style.left = `${offset.x}px`;
      dot.style.top = `${offset.y}px`;
      let vlanInfo = '';
      if (device.type === 'switch') {
        if (port.routed) {
          dot.classList.add('routed-port');
          vlanInfo = port.channel ? ` [L3 の Port-channel${port.channel.group} のメンバー(no switchport)]` : ' [routed port(no switchport)]';
        } else if (port.mode === 'trunk') {
          dot.classList.add('trunk-port');
          vlanInfo = ` [trunk 許可:${port.allowedVlans} native:${port.nativeVlan}]`;
        } else {
          const vlan = window.NetLogic.accessVlanOf(port);
          if (vlan !== 1) dot.style.outline = `3px solid ${vlanColor(vlan)}`;
          vlanInfo = ` [access VLAN ${vlan}]`;
        }
      }
      if (device.type === 'router') {
        const subs = device.subinterfaces.filter((s) => s.parentPort === port.id);
        if (subs.length > 0) vlanInfo = ` [サブIF: ${subs.map((s) => `.${window.NetLogic.subifNum(s)} ${s.ip || ''}`).join(', ')}]`;
      }
      if (isHostDevice(device) && device.conn === 'wifi') dot.classList.add('wifi-off');
      const linkText = port.shutdown ? '(shutdown)' : link === 'err' ? `(err-disabled: ${window.NetLogic.errdisLabel(port.errdis)})` : !connected ? '(未接続)' : link === 'up' ? '(リンク up)' : '(リンク down)';
      let extra = '';
      if (sv && sv.ec) extra += ` [Port-channel${sv.group}: ${{ P: '束ねている', I: '束ねられていない', s: 'suspended', D: 'down' }[sv.ec]}]`;
      if (sv && sv.blk.length && link === 'up') extra += ` [STP: VLAN ${sv.blk.join(',')} でブロック中]`;
      if (port.psec && port.psec.enabled) {
        dot.classList.add('psec');
        if (port.psec.blocked.length) dot.classList.add('psec-viol');
        extra += ` [ポートセキュリティ: MAC ${port.psec.macs.length}/${port.psec.max}、違反時 ${port.psec.violation}${port.psec.blocked.length ? '、違反中' : ''}]`;
      }
      const dx = device.type === 'switch' && window.NetLogic.dot1xState(port);
      if (dx && dx.status !== 'down') {
        dot.classList.add(dx.blocked ? 'dot1x-closed' : 'dot1x-open');
        extra += ` [802.1X: ${dx.text}]`;
      }
      if (device.type === 'switch' && device.snoop.enabled && !port.routed && window.NetLogic.snoopVlans(device).length && window.NetLogic.snoopTrusted(device, port)) {
        dot.classList.add('snoop-trust');
        extra += ' [DHCP スヌーピング: 信頼ポート]';
      }
      if (device.type === 'switch' && device.dai.vlans && !port.routed && window.NetLogic.daiTrusted(device, port)) {
        dot.classList.add('snoop-trust');
        extra += ' [ARP の検査: 信頼ポート]';
      }
      if (port.ipsg) extra += ' [IP ソースガード]';
      dot.title = `${port.name}${port.ip ? ` : ${port.ip}` : ''}${vlanInfo} ${linkText}${extra}`;
      dot.addEventListener('click', (e) => {
        e.stopPropagation();
        onPortClick(device.id, port.id);
      });
      el.appendChild(dot);
    });

    el.addEventListener('mousedown', (e) => {
      if (e.target.classList.contains('port-dot')) return;
      if (mode === 'select') startDrag(e, device.id);
    });
    el.addEventListener('click', (e) => {
      if (e.target.classList.contains('port-dot')) return;
      onDeviceClick(device.id);
    });

    canvasEl.appendChild(el);
  });
}

function renderCables() {
  svgEl.innerHTML = '';
  const swState = window.NetLogic.switchPortViews(state.devices, state.connections);
  const inBundle = (dev, portId) => (swState.views.get(`${dev.id}|${portId}`) || {}).ec === 'P';
  state.connections.forEach((conn) => {
    const fromDevice = getDevice(conn.fromDevice);
    const toDevice = getDevice(conn.toDevice);
    if (!fromDevice || !toDevice) return;
    const p1 = getPortAbsolutePos(fromDevice, conn.fromPort);
    const p2 = getPortAbsolutePos(toDevice, conn.toPort);
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', p1.x);
    line.setAttribute('y1', p1.y);
    line.setAttribute('x2', p2.x);
    line.setAttribute('y2', p2.y);
    const isTrunkEnd = (dev, portId) => dev.type === 'switch'
      && dev.ports.some((p) => p.id === portId && p.mode === 'trunk' && !p.routed);
    const trunk = isTrunkEnd(fromDevice, conn.fromPort) || isTrunkEnd(toDevice, conn.toPort);
    const radio = fromDevice.type === 'satellite' || toDevice.type === 'satellite';
    const unused = (isHostDevice(fromDevice) && fromDevice.conn === 'wifi') || (isHostDevice(toDevice) && toDevice.conn === 'wifi');
    const portOf = (dev, id) => dev.ports.find((p) => p.id === id) || {};
    const shut = portOf(fromDevice, conn.fromPort).shutdown || portOf(toDevice, conn.toPort).shutdown;
    let cls = 'cable-line';
    let tip = '';
    if (radio) { cls += ' radio'; tip = '衛星回線(電波)'; }
    else if (trunk) { cls += ' trunk'; tip = 'トランクリンク(802.1Q)'; }
    if (unused) { cls += ' unused'; tip = 'Wi-Fi接続中のため、このケーブルは使われていません'; }
    if (shut) { cls += ' down'; tip = 'shutdown しているポートがあるため、このリンクはダウンしています'; }
    line.setAttribute('class', cls);
    if (tip) {
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      title.textContent = tip;
      line.appendChild(title);
    }
    line.style.pointerEvents = mode === 'delete' ? 'stroke' : 'none';
    line.addEventListener('click', (e) => {
      e.stopPropagation();
      if (mode === 'delete') deleteConnection(conn.id);
    });
    svgEl.appendChild(line);
    if (trunk && !unused && !inBundle(fromDevice, conn.fromPort)) {
      cableText((p1.x + p2.x) / 2, (p1.y + p2.y) / 2, 'trunk', 'cable-tag trunk-tag');
    }
    // STP でブロックしている側は、ケーブルの上にもオレンジの印(パケットトレーサーのリンクランプと同じ)
    [[fromDevice, conn.fromPort, p1, p2], [toDevice, conn.toPort, p2, p1]].forEach(([dev, portId, a, b]) => {
      const v = swState.views.get(`${dev.id}|${portId}`);
      if (!v || !v.blk.length || shut) return;
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const d = Math.min(boxExitT(dev, a, b) * len + 7, len * 0.4);
      const mark = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      mark.setAttribute('cx', a.x + ((b.x - a.x) / len) * d);
      mark.setAttribute('cy', a.y + ((b.y - a.y) / len) * d);
      mark.setAttribute('r', 5);
      mark.setAttribute('class', 'stp-blk-mark');
      const t = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      t.textContent = `${dev.name} ${portOf(dev, portId).name}: STP でブロック中(VLAN ${v.blk.join(',')})`;
      mark.appendChild(t);
      svgEl.appendChild(mark);
    });
    if (showPortLabels && !radio) {
      [[fromDevice, conn.fromPort, p1, p2], [toDevice, conn.toPort, p2, p1]].forEach(([dev, portId, a, b]) => {
        if (!PORT_LABEL_TYPES.has(dev.type)) return;
        const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        // ケーブルが機器の枠から出たところの少し先に置く(枠の下に隠れないように)
        const name = portOf(dev, portId).name || '';
        // 文字の大きさのぶん離す(横向きのケーブルは文字の幅、縦向きは高さ)
        const clear = Math.abs((b.x - a.x) / len) * (name.length * 3.2 + 3) + Math.abs((b.y - a.y) / len) * 7 + 4;
        const d = Math.min(boxExitT(dev, a, b) * len + clear, len * 0.5);
        cableText(a.x + ((b.x - a.x) / len) * d, a.y + ((b.y - a.y) / len) * d, name, 'port-label');
      });
    }
  });

  // EtherChannel で束ねたケーブルを楕円で囲む(パケットトレーサーと同じ見せ方)
  swState.bundles.forEach((b) => {
    if (b.swId > b.peerId) return;
    const sw = getDevice(b.swId);
    const mids = [];
    b.ports.forEach((pid) => {
      const conn = findConnectionByPort(b.swId, pid);
      if (!conn) return;
      const p1 = getPortAbsolutePos(getDevice(conn.fromDevice), conn.fromPort);
      const p2 = getPortAbsolutePos(getDevice(conn.toDevice), conn.toPort);
      mids.push({ x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 });
    });
    if (!mids.length || !sw) return;
    const cx = mids.reduce((a, m) => a + m.x, 0) / mids.length;
    const cy = mids.reduce((a, m) => a + m.y, 0) / mids.length;
    const r = Math.max(14, ...mids.map((m) => Math.hypot(m.x - cx, m.y - cy) + 10));
    const ring = document.createElementNS('http://www.w3.org/2000/svg', 'ellipse');
    ring.setAttribute('cx', cx);
    ring.setAttribute('cy', cy);
    ring.setAttribute('rx', r);
    ring.setAttribute('ry', r);
    ring.setAttribute('class', 'ec-ring');
    svgEl.appendChild(ring);
    const po = (sw.portChannels || []).find((x) => x.id === b.group);
    const label = (b.group === b.peerGroup ? `Po${b.group}` : `Po${b.group}/Po${b.peerGroup}`) + (po && po.routed ? ' L3' : po && po.mode === 'trunk' ? ' trunk' : '');
    cableText(cx, cy - r - 7, label, 'cable-tag ec-tag');
  });

  // 混んでいる線(js/qos-ui.js)
  qosCableTags((devId, portId, text, cls, tip) => {
    const conn = findConnectionByPort(devId, portId);
    if (!conn) return;
    const mine = conn.fromDevice === devId;
    const a = getPortAbsolutePos(getDevice(conn.fromDevice), conn.fromPort);
    const b = getPortAbsolutePos(getDevice(conn.toDevice), conn.toPort);
    const [p1, p2] = mine ? [a, b] : [b, a];
    cableText(p1.x + (p2.x - p1.x) * 0.45, p1.y + (p2.y - p1.y) * 0.45 - 12, text, cls, tip);
  });

  // Wi-Fiの接続(ケーブルではないので点線で表示)
  const wifi = state.devices.filter((d) => isHostDevice(d) && d.conn === 'wifi');
  const assoc = wifi.length ? refreshAir().assoc : null; // ドラッグ中も、いちばん近い AP に付け替える
  wifi.forEach((host) => {
    const a = assoc.get(host.id);
    if (!a || !a.ok) return;
    const ap = a.ap || a.ws3;
    const p1 = centerOf(host);
    const p2 = centerOf(ap);
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', p1.x);
    line.setAttribute('y1', p1.y);
    line.setAttribute('x2', p2.x);
    line.setAttribute('y2', p2.y);
    line.setAttribute('class', 'wifi-link');
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    title.textContent = `Wi-Fi: ${host.name} → ${ap.name} (SSID ${host.wifi.ssid})`;
    line.appendChild(title);
    svgEl.appendChild(line);
  });
  drawEcFlows();
  simSync();
}

// ケーブルの上に文字を出す(白いふちどり付き)
function cableText(x, y, text, cls, tip) {
  const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  t.setAttribute('x', x);
  t.setAttribute('y', y);
  t.setAttribute('class', cls);
  t.setAttribute('text-anchor', 'middle');
  t.setAttribute('dominant-baseline', 'central');
  t.textContent = text;
  if (tip) {
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    title.textContent = tip;
    t.appendChild(title);
  }
  svgEl.appendChild(t);
}

// 線分 a→b が機器の四角から出ていく位置(0〜1)
function boxExitT(dev, a, b) {
  const def = DEVICE_TYPES[dev.type];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t1 = 1;
  [[dx, dev.x - 1 - a.x, dev.x + def.width + 1 - a.x], [dy, dev.y - 1 - a.y, dev.y + def.height + 1 - a.y]].forEach(([dd, lo, hi]) => {
    if (dd === 0) return;
    t1 = Math.min(t1, Math.max(lo / dd, hi / dd));
  });
  return Math.max(0, t1);
}

// ポート名をケーブルの端に出す機器(CCNA で使うもの)
const PORT_LABEL_TYPES = new Set(['router', 'switch']);
let showPortLabels = localStorage.getItem('netsim-port-labels') !== 'off';

function setPortLabels(on) {
  showPortLabels = on;
  localStorage.setItem('netsim-port-labels', on ? 'on' : 'off');
  const btn = document.getElementById('btn-port-labels');
  if (btn) btn.setAttribute('aria-pressed', String(on));
  renderCables();
}

// ポートの状態ランプ(緑 = リンク up / 赤 = down・shutdown / 灰 = 未接続)
function portStateIcon(device, port) {
  if (port.shutdown) return '<span class="lamp down" title="shutdown 中"></span>';
  if (port.errdis) return `<span class="lamp down" title="err-disabled(${window.NetLogic.errdisLabel(port.errdis)})"></span>`;
  if (!isPortConnected(device.id, port.id)) return '<span class="lamp off" title="未接続"></span>';
  return window.NetLogic.portStatus(state.devices, state.connections, device.id, port.id) === 'up'
    ? '<span class="lamp up" title="リンク up"></span>'
    : '<span class="lamp down" title="リンク down(相手側が shutdown など)"></span>';
}

function fieldRow(id, label, value, placeholder) {
  return `<label>${label}
    <input id="${id}" value="${escapeHtml(value || '')}" placeholder="${placeholder}">
  </label>`;
}

// ---- EtherChannel の負荷分散の見える化 ----
// 「通信ごとの行き先を表示」を押したスイッチの、束から出る通信を線ごとに色分けする(パネルと図で同じ色)
const EC_COLORS = ['#2563eb', '#ea580c', '#16a34a', '#9333ea', '#db2777', '#0891b2', '#ca8a04', '#4b5563'];
const ecView = { id: null, flows: null };

function refreshEcView() {
  const N = window.NetLogic;
  const sw = ecView.id && ecView.id === selectedDeviceId ? getDevice(ecView.id) : null;
  if (!sw) ecView.id = null;
  ecView.flows = sw ? N.ecFlows(state.devices, state.connections, sw.id) : null;
  drawEcFlows();
}

function drawEcFlows() {
  svgEl.querySelectorAll('.ec-flow').forEach((e) => e.remove());
  const sw = ecView.flows && getDevice(ecView.id);
  if (!sw) return;
  const add = (p, cls, color, width) => {
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    Object.entries({ x1: p.a.x, y1: p.a.y, x2: p.b.x, y2: p.b.y, class: `ec-flow ${cls}` }).forEach(([k, v]) => line.setAttribute(k, v));
    line.style.stroke = color;
    line.style.strokeWidth = String(width);
    svgEl.appendChild(line);
  };
  sw.portChannels.forEach((po) => {
    const lanes = [];
    window.NetLogic.ecLoads(state.devices, state.connections, sw.id, po.id).forEach((m, i) => {
      const conn = findConnectionByPort(sw.id, m.id);
      if (!conn) return;
      const mine = conn.fromDevice === sw.id && conn.fromPort === m.id;
      const a = getPortAbsolutePos(sw, m.id);
      const b = getPortAbsolutePos(getDevice(mine ? conn.toDevice : conn.fromDevice), mine ? conn.toPort : conn.fromPort);
      lanes.push({ a, b, color: EC_COLORS[i], n: ecView.flows.list.filter((f) => f.portId === m.id).length });
    });
    const mid = (k) => lanes.reduce((t, p) => t + (p.a[k] + p.b[k]) / 2, 0) / lanes.length;
    lanes.forEach((p) => add(p, 'ec-flow-base', '#fff', 8)); // 元のケーブルの色や点線を隠す
    lanes.forEach((p) => add(p, `ec-flow-line${p.n ? '' : ' idle'}`, p.color, p.n ? 3 + Math.min(p.n, 6) * 0.6 : 3));
    // 件数の札は、束の外側(その線がある側)に出す。3本以上のときは線に沿ってずらす
    lanes.forEach((p, i) => {
      const len = Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y) || 1;
      const nx = -(p.b.y - p.a.y) / len;
      const ny = (p.b.x - p.a.x) / len;
      const off = ((p.a.x + p.b.x) / 2 - mid('x')) * nx + ((p.a.y + p.b.y) / 2 - mid('y')) * ny;
      const side = Math.abs(off) > 0.5 ? Math.sign(off) : i % 2 ? 1 : -1;
      const t = 0.5 + (i - (lanes.length - 1) / 2) * 0.14;
      cableText(p.a.x + (p.b.x - p.a.x) * t + nx * side * 30, p.a.y + (p.b.y - p.a.y) * t + ny * side * 30, `${p.n}件`, 'cable-tag ec-flow ec-flow-tag');
      svgEl.lastChild.style.fill = p.color;
    });
  });
}

function renderEcBalance(device) {
  const N = window.NetLogic;
  if (!device.portChannels.length) return '';
  const now = N.ecMethod(device);
  const names = { 'src-mac': '送信元 MAC(既定)', 'dst-mac': '宛先 MAC', 'src-dst-mac': '送信元と宛先の MAC', 'src-ip': '送信元 IP', 'dst-ip': '宛先 IP', 'src-dst-ip': '送信元と宛先の IP' };
  let html = '<h4>EtherChannel の負荷分散</h4><label>線の決め方(port-channel load-balance)<select id="ec-lb">';
  N.EC_METHODS.forEach((m) => { html += `<option value="${m}"${m === now ? ' selected' : ''}>${m}: ${names[m]}</option>`; });
  html += '</select></label>';
  const on = ecView.id === device.id && ecView.flows;
  device.portChannels.forEach((po) => {
    const loads = N.ecLoads(state.devices, state.connections, device.id, po.id);
    if (!loads.length) return;
    html += `<div class="ec-boxes"><span>Po${po.id}</span>`;
    for (let b = 0; b < 8; b++) {
      const i = b % loads.length;
      html += `<i style="background:${EC_COLORS[i]}" title="箱 ${b} → ${loads[i].name}">${b}</i>`;
    }
    html += '</div><ul class="ec-lanes">';
    loads.forEach((l, i) => {
      const list = on ? ecView.flows.list.filter((f) => f.portId === l.id) : [];
      html += `<li><b style="color:${EC_COLORS[i]}">${l.name}</b> 箱 ${l.buckets.join('・')}${on ? ` <b>${list.length}件</b>` : ''}`;
      list.slice(0, 12).forEach((f) => { html += `<div title="${escapeHtml(f.text)}">${escapeHtml(f.from)} → ${escapeHtml(f.to)}${f.bucket === null ? '' : `<small>箱 ${f.bucket}</small>`}</div>`; });
      if (list.length > 12) html += `<div class="muted">ほか ${list.length - 12}件</div>`;
      html += '</li>';
    });
    html += '</ul>';
    if (on && !ecView.flows.list.some((f) => f.group === po.id)) html += '<p class="cfg-note">この束から出る通信はありません(STP で止まっているか、別の道を通っています)</p>';
    if (on && loads.length > 1 && ecView.flows.list.filter((f) => f.group === po.id).length > 1 && loads.some((l) => !ecView.flows.list.some((f) => f.portId === l.id))) {
      html += `<p class="cfg-note warn">⚠ 使われていない線があります。${now} で見るアドレスが、どの通信でも同じか、同じ箱に入るためです</p>`;
    }
  });
  html += `<button type="button" id="ec-view" class="add-btn">${on ? '行き先の表示をやめる' : '通信ごとの行き先を表示'}</button>`;
  html += `<p class="cfg-note">アドレスの下3ビット(0〜7)が箱の番号。このスイッチから<b>出る</b>向きだけの設定です。${on ? `PC・サーバーどうしの ping で調べた結果です(行にマウスを乗せると計算が出ます)${ecView.flows.cut ? '。組み合わせが多いので途中までです' : ''}` : ''}</p>`;
  return html;
}

function bindEcBalance(device) {
  const sel = document.getElementById('ec-lb');
  if (!sel) return;
  sel.addEventListener('change', () => {
    if (sel.value === 'src-mac') delete device.ecLb;
    else device.ecLb = sel.value;
    iosLog(device, `port-channel load-balance ${sel.value}`);
    render();
    autoSave();
  });
  document.getElementById('ec-view').addEventListener('click', () => {
    ecView.id = ecView.id === device.id ? null : device.id;
    renderConfigPanel();
  });
}

function renderConfigPanel() {
  refreshEcView();
  if (!selectedDeviceId) {
    configPanelEl.classList.add('hidden');
    configContentEl.innerHTML = '';
    return;
  }
  const device = getDevice(selectedDeviceId);
  if (!device) {
    selectedDeviceId = null;
    configPanelEl.classList.add('hidden');
    configContentEl.innerHTML = '';
    return;
  }
  configPanelEl.classList.remove('hidden');
  const def = DEVICE_TYPES[deviceKind(device)];
  let html = `<h3>${deviceIcon(deviceKind(device), 28)}<input id="cfg-name" value="${escapeHtml(device.name)}"></h3>`;
  html += `<p class="device-type-label">種別: ${def.label}</p>`;
  if (device.type === 'router' || device.type === 'switch') {
    html += `<button class="cli-open add-btn" title="IOS 風のコマンドで設定・確認する">${uiIcon('terminal', 14)} CLI (IOS) を大きく開く</button>`;
  }

  if (device.type === 'pc' || device.type === 'server') {
    html += renderHostConfig(device);
  } else if (device.type === 'ap') {
    html += renderApConfig(device);
  } else if (device.type === 'wlc') {
    html += renderWlcConfig(device);
  } else if (device.type === 'ws3') {
    html += renderWs3Config(device);
  } else if (device.type === 'satellite') {
    html += '<h4>衛星回線</h4>';
    html += `<label>往復遅延(RTT, ミリ秒)${pathInput(device, 'sat.rttMs', '600', { num: true, check: 'rtt' })}</label>`;
    html += `<label>地上局ゲートウェイのIP(tracert の2ホップ目に出る)${pathInput(device, 'sat.groundIp', '100.64.0.1', { ip: true })}</label>`;
    html += '<p class="cfg-note">静止軌道の衛星は 地上→衛星→地上 で約36,000km×2を往復するため、ping の応答時間が数百ms〜1秒近くになります。'
      + '左下の●(端末側)をWS3のアンテナへ、右の●(地上局側)をインターネットへつなぎます。</p>';
  } else if (device.type === 'internet') {
    html += renderInternetConfig(device);
  } else if (device.type === 'router') {
    html += '<h4>インターフェース設定</h4>';
    device.ports.forEach((port) => {
      html += `<fieldset class="iface-fieldset" data-port="${port.id}">
        <legend>${port.name} ${portStateIcon(device, port)}</legend>
        ${fieldRow(`cfg-port-ip-${port.id}`, 'IPアドレス', port.ip, '192.168.1.1')}
        ${fieldRow(`cfg-port-mask-${port.id}`, 'サブネットマスク', port.mask, '255.255.255.0')}
        <label class="check-label"><input type="checkbox" class="cfg-port-shut" data-port="${port.id}"${port.shutdown ? ' checked' : ''}> shutdown (ポートを止める)</label>
        ${renderSubinterfaces(device, port)}
      </fieldset>`;
    });
    html += renderStaticRoutes(device);
    html += renderOspfSummary(device);
    html += renderAclNatSummary(device);
    html += renderHsrpSummary(device);
    html += renderV6Router(device);
    html += renderDhcpSummary(device);
    html += renderTimelog(device); // js/timelog-ui.js
    html += renderSnmp(device); // js/snmp-ui.js
    html += renderQos(device); // js/qos-ui.js
    html += renderDisc(device); // js/lldp-ui.js
    html += renderBackup(device); // js/backup-ui.js
    html += renderLogin(device); // js/login-ui.js
    html += renderConsole(device);
  } else if (device.type === 'switch') {
    ensureMirror(device);
    if (device.layer3) html += renderIpRouting(device);
    html += renderVlanDatabase(device);
    html += renderSwitchports(device);
    if (device.layer3) {
      html += renderSvis(device);
      html += renderStaticRoutes(device);
      html += renderOspfSummary(device);
      html += renderAclNatSummary(device);
      html += renderHsrpSummary(device);
      html += renderDhcpSummary(device);
      html += renderPortSecurity(device);
    } else {
      html += renderPortSecurity(device);
      html += renderSvis(device);
    }
    html += renderDot1xSwitch(device); // js/dot1x-ui.js
    html += renderSnoop(device); // js/snoop-ui.js
    html += renderIpsg(device); // js/ipsg-ui.js
    html += renderDai(device); // js/arp-ui.js
    html += renderTimelog(device); // js/timelog-ui.js
    html += renderSnmp(device); // js/snmp-ui.js
    html += renderQos(device); // js/qos-ui.js
    html += renderDisc(device); // js/lldp-ui.js
    html += renderBackup(device); // js/backup-ui.js
    html += renderLogin(device); // js/login-ui.js
    html += renderStpSummary(device);
    html += renderEcBalance(device);

    html += '<h4>ポートミラーリング(Wireshark等でのキャプチャ検証用)</h4>';
    html += '<label>ミラー先ポート(キャプチャ機器を接続するポート)'
      + '<select id="cfg-mirror-dest"><option value="">(無効)</option>';
    device.ports.forEach((port) => {
      const selected = device.mirror.destinationPort === port.id ? ' selected' : '';
      html += `<option value="${port.id}"${selected}>${port.name}</option>`;
    });
    html += '</select></label>';

    html += '<label>ミラー元ポート(監視したい通信が流れるポート)</label>';
    html += '<ul class="port-list">';
    device.ports.forEach((port) => {
      const checked = device.mirror.sourcePorts.includes(port.id) ? ' checked' : '';
      const disabled = device.mirror.destinationPort === port.id ? ' disabled' : '';
      html += `<li><label><input type="checkbox" class="mirror-source-cb" data-port="${port.id}"${checked}${disabled}> ${port.name}</label></li>`;
    });
    html += '</ul>';
    html += renderConsole(device);
  }

  html += '<button id="cfg-delete-device" class="danger-btn">この機器を削除</button>';
  configContentEl.innerHTML = html;
  bindConfigEvents(device);
}

// ---- 設定パネルの部品(data-path の入力欄は bindPathInputs でまとめて保存する) ----

function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function setPath(obj, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  const target = keys.reduce((o, k) => o[k], obj);
  target[last] = value;
}

function pathAttrs(opts) {
  return (opts.ip ? ' data-ip' : '')
    + (opts.num ? ' data-num' : '')
    + (opts.rerender ? ' data-rerender' : '')
    + (opts.check ? ` data-check="${opts.check}"` : '')
    + (opts.attrs ? ` ${opts.attrs}` : '');
}

function pathInput(device, path, placeholder, opts = {}) {
  let v = getPath(device, path);
  if (v == null || (opts.blankZero && v === 0)) v = '';
  return `<input data-path="${path}" value="${escapeHtml(v)}" placeholder="${escapeHtml(placeholder || '')}"${pathAttrs(opts)}>`;
}

function pathSelect(device, path, options, opts = {}) {
  const cur = String(getPath(device, path));
  const html = options.map(([v, label]) => `<option value="${escapeHtml(v)}"${String(v) === cur ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('');
  return `<select data-path="${path}"${pathAttrs(opts)}>${html}</select>`;
}

function pathCheck(device, path, label) {
  return `<label class="check-label"><input type="checkbox" data-path="${path}" data-rerender${getPath(device, path) ? ' checked' : ''}> ${label}</label>`;
}

const PATH_CHECKS = {
  ssid: (v) => (!v ? 'SSIDを入力してください' : v.length > 32 ? 'SSIDは32文字以内で入力してください' : ''),
  wpa2pass: (v) => (v.length < 8 || v.length > 63 ? 'WPA2のパスワードは8〜63文字で入力してください' : ''),
  rtt: (v) => (v < 1 || v > 5000 ? 'RTTは 1〜5000 ms で入力してください' : ''),
  v6: (v) => (v !== '' && !window.NetLogic.canon6(v) ? 'IPv6 アドレスの形式が正しくありません(例: 2001:db8:1::10。/64 は下の欄に書きます)' : ''),
  v6len: (v) => (v < 1 || v > 128 || !Number.isInteger(v) ? 'プレフィックス長は 1〜128 で入力してください(ふつうは 64)' : ''),
  vlanid: (v) => (v < 1 || v > 4094 || !Number.isInteger(v) ? 'VLAN 番号は 1〜4094 で入力してください' : ''),
  ifname: (v) => (!/^[\w-]{1,32}$/.test(v) || v.toLowerCase() === 'management' ? 'インターフェース名は、半角の英数字・_・- で入力してください(management は使えません)' : ''),
  radiusport: (v) => (v < 1 || v > 65535 || !Number.isInteger(v) ? 'ポート番号は 1〜65535 で入力してください(ふつうは 1812)' : ''),
  stratum: (v) => (v < 1 || v > 14 || !Number.isInteger(v) ? '階層は 1〜14 で入力してください' : ''),
  port: (v) => (v < 0 || v > 65535 || !Number.isInteger(v) ? 'ポート番号は 1〜65535 で入力してください' : ''),
};

function afterConfigChange(rerenderPanel) {
  renderDevices();
  renderCables();
  if (rerenderPanel) renderConfigPanel();
  autoSave();
}

function bindPathInputs(device) {
  configContentEl.querySelectorAll('[data-path]').forEach((el) => {
    if ('ip' in el.dataset) el.addEventListener('input', () => validateIpField(el));
    el.addEventListener('change', () => {
      let v = el.type === 'checkbox' ? el.checked : el.value.trim();
      if ('num' in el.dataset) {
        v = v === '' ? 0 : Number(v);
        if (!Number.isFinite(v)) {
          el.classList.add('invalid');
          log('⚠ 数字で入力してください');
          return;
        }
      }
      if ('ip' in el.dataset && v !== '' && !window.NetLogic.isValidIp(v)) {
        el.classList.add('invalid');
        log('⚠ IPアドレスの形式が正しくありません(例: 192.168.0.1)');
        return;
      }
      const check = el.dataset.check && PATH_CHECKS[el.dataset.check];
      const msg = check ? check(v, device) : '';
      if (msg) {
        el.classList.add('invalid');
        log(`⚠ ${msg}`);
        return;
      }
      el.classList.remove('invalid');
      setPath(device, el.dataset.path, v);
      afterConfigChange('rerender' in el.dataset);
    });
  });
}

// ---- PC/サーバーの設定 ----

function renderHostConfig(device) {
  const port = device.ports[0];
  let html = '<h4>ネットワーク接続</h4>';
  html += `<label>接続方法${pathSelect(device, 'conn', [['wired', '有線(LANケーブル)'], ['wifi', 'Wi-Fi']], { rerender: true })}</label>`;
  if (device.conn === 'wifi') {
    const nets = window.NetLogic.airNetworks(state.devices, state.connections);
    const ssids = [...new Set(nets.filter((x) => x.broadcast).map((x) => x.ssid))];
    html += `<label>接続先SSID${pathInput(device, 'wifi.ssid', '一覧から選ぶか入力', { rerender: true, attrs: 'list="ssid-list" autocomplete="off"' })}</label>`;
    html += `<datalist id="ssid-list">${ssids.map((s) => `<option value="${escapeHtml(s)}">`).join('')}</datalist>`;
    html += `<label>Wi-Fiパスワード${pathInput(device, 'wifi.password', 'WPA2 / WPA3 のパスワード', { rerender: true })}</label>`;
    const a = window.NetLogic.wifiAssociate(state.devices, state.connections, device);
    html += a.ok
      ? `<p class="port-status"><span class="lamp up"></span>${a.ap ? `${escapeHtml(a.ap.name)} に接続中(${escapeHtml(window.NetLogic.wlanVlanText(a.vlan))}${a.flex ? '、AP から直接' : `、${escapeHtml(a.wlc.name)} 経由`})` : `${escapeHtml(a.ws3.name)} のWi-Fiに接続中`}</p>`
      : `<p class="port-status warn">⚠ ${escapeHtml(a.message)}</p>`;
    if (ssids.length === 0) html += '<p class="cfg-note">見えるSSIDがありません(SSIDを通知しない設定のものは直接入力)</p>';
  } else {
    html += `<p class="port-status">ポート状態: ${portStateIcon(device, port)} ${isPortConnected(device.id, port.id) ? '接続済み' : '未接続'}</p>`;
  }

  html += '<h4>IPアドレス (IPv4)</h4>';
  html += `<label>取得方法${pathSelect(device, 'ipMode', [['static', '手動で設定(固定)'], ['dhcp', '自動で取得(DHCP)']], { rerender: true })}</label>`;
  if (device.ipMode === 'dhcp') {
    const info = device.dhcpInfo || {};
    html += info.ok
      ? `<p class="port-status"><span class="lamp up"></span>${escapeHtml(info.server)} からDHCPで取得${info.relay ? `(${escapeHtml(info.relay)} がリレー)` : ''}</p>${info.noGateway ? '<p class="port-status warn">⚠ DHCP サーバーがデフォルトゲートウェイを配っていません(プールに default-router が無い)。ほかのネットワークへは行けません</p>' : ''}${(info.others || []).length ? `<p class="port-status warn">⚠ ほかの DHCP サーバー(${escapeHtml(info.others.join(', '))})からも Offer が来ています。先に届いたほうを使っています</p>` : ''}`
      : `<p class="port-status warn">⚠ DHCPで取得できません: ${escapeHtml(info.message || '')}</p>`;
    html += `<table class="cfg-table kv-table">
      <tr><th>IPアドレス</th><td>${escapeHtml(port.ip)}</td></tr>
      <tr><th>サブネットマスク</th><td>${escapeHtml(port.mask)}</td></tr>
      <tr><th>デフォルトゲートウェイ</th><td>${escapeHtml(device.gateway || '-')}</td></tr>
      <tr><th>DNSサーバー</th><td>${escapeHtml(window.NetLogic.hostDnsServer(device) || '-')}</td></tr>
    </table>`;
  } else {
    html += `<label>IPアドレス${pathInput(device, 'ports.0.ip', '192.168.1.10', { ip: true })}</label>`;
    html += `<label>サブネットマスク${pathInput(device, 'ports.0.mask', '255.255.255.0', { ip: true })}</label>`;
    html += `<label>デフォルトゲートウェイ${pathInput(device, 'gateway', '192.168.1.1', { ip: true })}</label>`;
    html += `<label>DNSサーバー${pathInput(device, 'dns', '例: 192.168.0.1 (WS3) や 8.8.8.8', { ip: true })}</label>`;
  }
  html += renderV6Host(device);
  html += `<p class="cfg-note">MACアドレス: ${escapeHtml(device.mac)}</p>`;
  html += `<label>待ち受けポート(TCP)${pathInput(device, 'openPorts', '例: 80,443 (空欄=なし)')}</label>`;
  html += '<p class="cfg-note">他の機器から Test-NetConnection -Port で確かめるときの、開いているポートです。</p>';
  html += renderDot1xHost(device); // js/dot1x-ui.js
  html += renderTimelogServer(device); // js/timelog-ui.js
  html += renderSnmpServer(device); // js/snmp-ui.js
  html += renderFileServer(device); // js/backup-ui.js
  html += renderTraffic(device); // js/qos-ui.js
  html += renderHostDisc(device); // js/lldp-ui.js
  html += renderArpSpoof(device); // js/arp-ui.js
  html += renderConsole(device);
  return html;
}

// ---- WS3(衛星端末)の設定 (項目の並びはWS3の設定ツールを参考にしている) ----

function renderWs3Config(device) {
  const w = device.ws3;
  const st = window.NetLogic.ws3Status(state.devices, state.connections, device);
  let html = '<h4>状態</h4>';
  html += `<table class="cfg-table kv-table">
    <tr><th>SIM</th><td>${w.sim ? '<span class="lamp up"></span>正常' : '<span class="lamp down"></span>SIMカードが挿入されていないか、または無効です'}</td></tr>
    <tr><th>衛星</th><td>${w.satellite ? '<span class="lamp up"></span>捕捉中' : '<span class="lamp down"></span>圏外(捕捉できません)'}</td></tr>
    <tr><th>回線</th><td>${st.uplink.ok ? `<span class="lamp up"></span>${escapeHtml(w.apn)} 接続中` : `⚠ ${escapeHtml(st.uplink.message)}`}</td></tr>
    <tr><th>Wi-Fi接続端末</th><td>${escapeHtml(st.wifiClients.join(', ') || 'なし')}</td></tr>
  </table>`;
  html += pathCheck(device, 'ws3.sim', 'SIMカードを挿入');
  html += pathCheck(device, 'ws3.satellite', '衛星を捕捉(屋外・空が見える場所)');

  html += '<h4>APN設定</h4>';
  html += `<label>接続先APN${pathSelect(device, 'ws3.apn', [['moperaU', 'mopera U'], ['spmode', 'spモード'], ['', '(未設定)']], { rerender: true })}</label>`;
  html += pathCheck(device, 'ws3.autoConnect', '自動接続');
  if (!w.autoConnect) {
    html += `<button id="ws3-apn-toggle" class="add-btn">${w.apnConnected ? '⏹ 切断する' : '▶ 接続する'}</button>`;
  }

  html += '<h4>IPアドレス設定 (IPv4)</h4>';
  [['lan', 'LAN(有線)'], ['wlan', 'Wi-Fi']].forEach(([k, label]) => {
    html += `<fieldset class="iface-fieldset"><legend>${label}</legend>
      <label>IPアドレス${pathInput(device, `ws3.${k}.ip`, '', { ip: true, rerender: true })}</label>
      <label>サブネットマスク${pathInput(device, `ws3.${k}.mask`, '255.255.255.0', { ip: true, rerender: true })}</label>
      <label>DHCPで配るアドレス範囲</label>
      <div class="range-row">${pathInput(device, `ws3.${k}.dhcpStart`, '開始', { ip: true, rerender: true })}<span>〜</span>${pathInput(device, `ws3.${k}.dhcpEnd`, '終了', { ip: true, rerender: true })}</div>
    </fieldset>`;
  });

  html += '<h4>DNS設定</h4>';
  html += `<label>プライマリDNS${pathInput(device, 'ws3.dns.primary', '空欄 = APNから自動取得', { ip: true })}</label>`;
  html += `<label>セカンダリDNS${pathInput(device, 'ws3.dns.secondary', '空欄 = APNから自動取得', { ip: true })}</label>`;
  html += '<p class="cfg-note">DHCPのPCはDNSサーバーとしてWS3(LAN/Wi-FiのIPアドレス)を使い、WS3がここのDNSサーバーへ問い合わせを中継します。</p>';

  html += '<h4>Wi-Fi設定</h4>';
  html += pathCheck(device, 'ws3.wifi.enabled', 'Wi-Fiを使用する');
  html += '<label>規格<input value="IEEE 802.11n" disabled></label>';
  html += `<label>帯域幅${pathSelect(device, 'ws3.wifi.width', [['20', '20MHz'], ['40', '40MHz']])}</label>`;
  const channels = [['0', '自動']];
  for (let c = 100; c <= 140; c += 4) channels.push([String(c), `${c}ch`]);
  html += `<label>チャネル${pathSelect(device, 'ws3.wifi.channel', channels)}</label>`;
  html += `<label>SSID${pathInput(device, 'ws3.wifi.ssid', 'SSID', { check: 'ssid', rerender: true })}</label>`;
  html += `<label>セキュリティ${pathSelect(device, 'ws3.wifi.security', [['none', 'なし'], ['wpa2', 'WPA2-PSK(AES)']], { rerender: true })}</label>`;
  if (w.wifi.security === 'wpa2') {
    html += `<label>パスワード(8〜63文字)${pathInput(device, 'ws3.wifi.password', '', { check: 'wpa2pass', rerender: true })}</label>`;
  }
  html += pathCheck(device, 'ws3.wifi.broadcast', 'SSIDを通知する(ステルスにしない)');

  html += '<h4>ファイアウォール</h4>';
  html += pathCheck(device, 'ws3.firewall.enabled', 'ファイアウォールを有効にする');
  html += '<p class="cfg-note">LAN/Wi-Fi側の端末からインターネット側への通信を制限します。上のルールから順に照合し、最初に一致したルールを適用(どれにも一致しなければ許可)。対象はTCP/UDPだけなので、ping(ICMP)は止まりません。空欄の項目は「すべて」。</p>';
  w.firewall.rules.forEach((r, i) => {
    const base = `ws3.firewall.rules.${i}`;
    html += `<div class="fw-rule">
      <div class="fw-head"><b>ルール${i + 1}</b>
        ${pathSelect(device, `${base}.protocol`, [['TCP', 'TCP'], ['UDP', 'UDP']])}
        ${pathSelect(device, `${base}.action`, [['deny', '拒否'], ['allow', '許可']])}
        <button class="fw-delete row-delete" data-idx="${i}" title="ルールを削除">×</button>
      </div>
      <label>送信元IP</label><div class="range-row">${pathInput(device, `${base}.srcStart`, '開始', { ip: true })}<span>〜</span>${pathInput(device, `${base}.srcEnd`, '終了', { ip: true })}</div>
      <label>宛先IP</label><div class="range-row">${pathInput(device, `${base}.dstStart`, '開始', { ip: true })}<span>〜</span>${pathInput(device, `${base}.dstEnd`, '終了', { ip: true })}</div>
      <label>宛先ポート</label><div class="range-row">${pathInput(device, `${base}.portStart`, '例: 53', { num: true, blankZero: true, check: 'port' })}<span>〜</span>${pathInput(device, `${base}.portEnd`, '', { num: true, blankZero: true, check: 'port' })}</div>
    </div>`;
  });
  html += '<button id="ws3-fw-add" class="add-btn">+ ルールを追加</button>';

  html += '<h4>MACアドレスフィルタ (Wi-Fi)</h4>';
  html += `<label>動作${pathSelect(device, 'ws3.macFilter.mode', [['off', 'OFF'], ['allow', '登録した端末だけ許可'], ['deny', '登録した端末を拒否']], { rerender: true })}</label>`;
  html += `<label>MACアドレス(1行に1つ)<textarea id="ws3-mac-list" rows="3" placeholder="02:00:12:34:56:78">${escapeHtml(w.macFilter.list.join('\n'))}</textarea></label>`;
  html += '<p class="cfg-note">1件も登録しないとフィルタは働きません。</p>';
  const wifiHosts = state.devices.filter((d) => isHostDevice(d) && d.conn === 'wifi');
  if (wifiHosts.length > 0) {
    html += '<div class="mac-hints">';
    wifiHosts.forEach((h) => {
      html += `<button class="mac-add add-btn" data-mac="${escapeHtml(h.mac)}" title="${escapeHtml(h.mac)}">+ ${escapeHtml(h.name)}</button>`;
    });
    html += '</div>';
  }
  return html;
}

function bindWs3Events(device) {
  const w = device.ws3;
  const toggle = document.getElementById('ws3-apn-toggle');
  if (toggle) {
    toggle.addEventListener('click', () => {
      w.apnConnected = !w.apnConnected;
      log(`${device.name}: APN「${w.apn}」を${w.apnConnected ? '接続' : '切断'}しました`);
      afterConfigChange(true);
    });
  }
  document.getElementById('ws3-fw-add').addEventListener('click', () => {
    w.firewall.rules.push({ protocol: 'TCP', action: 'deny', srcStart: '', srcEnd: '', dstStart: '', dstEnd: '', portStart: 0, portEnd: 0 });
    afterConfigChange(true);
  });
  configContentEl.querySelectorAll('.fw-delete').forEach((btn) => {
    btn.addEventListener('click', () => {
      w.firewall.rules.splice(Number(btn.dataset.idx), 1);
      afterConfigChange(true);
    });
  });
  const macRe = /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i;
  document.getElementById('ws3-mac-list').addEventListener('change', (e) => {
    const lines = e.target.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const bad = lines.filter((s) => !macRe.test(s));
    if (bad.length) log(`⚠ MACアドレスの形式が正しくないため無視しました: ${bad.join(', ')}`);
    w.macFilter.list = [...new Set(lines.filter((s) => macRe.test(s)).map(window.NetLogic.normalizeMac))];
    afterConfigChange(true);
  });
  configContentEl.querySelectorAll('.mac-add').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mac = window.NetLogic.normalizeMac(btn.dataset.mac);
      if (!w.macFilter.list.includes(mac)) w.macFilter.list.push(mac);
      afterConfigChange(true);
    });
  });
}

// ---- インターネット(衛星の地上局の先)の設定 ----

function renderInternetConfig(device) {
  let html = '<h4>インターネット上のホスト(pingの応答先)</h4>';
  html += '<table class="cfg-table"><thead><tr><th>IPアドレス</th><th>名前</th><th>TCPポート</th><th>DNS</th><th></th></tr></thead><tbody>';
  device.inet.hosts.forEach((h, i) => {
    html += `<tr>
      <td>${pathInput(device, `inet.hosts.${i}.ip`, '8.8.8.8', { ip: true, rerender: true })}</td>
      <td>${pathInput(device, `inet.hosts.${i}.name`, 'dns.google')}</td>
      <td>${pathInput(device, `inet.hosts.${i}.ports`, '80,443')}</td>
      <td><input type="checkbox" data-path="inet.hosts.${i}.dns" title="DNSサーバーとして応答する"${h.dns ? ' checked' : ''}></td>
      <td><button class="inet-host-delete row-delete" data-idx="${i}">×</button></td>
    </tr>`;
  });
  html += '</tbody></table><button id="inet-host-add" class="add-btn">+ ホストを追加</button>';

  html += '<h4>DNSレコード(名前 → IPアドレス)</h4>';
  html += '<table class="cfg-table"><thead><tr><th>名前</th><th>IPアドレス</th><th></th></tr></thead><tbody>';
  device.inet.records.forEach((r, i) => {
    html += `<tr>
      <td>${pathInput(device, `inet.records.${i}.name`, 'www.example.com')}</td>
      <td>${pathInput(device, `inet.records.${i}.ip`, '93.184.216.34', { ip: true })}</td>
      <td><button class="inet-rec-delete row-delete" data-idx="${i}">×</button></td>
    </tr>`;
  });
  html += '</tbody></table><button id="inet-rec-add" class="add-btn">+ レコードを追加</button>';
  html += '<p class="cfg-note">ping は「ホスト」に登録したIPアドレスにだけ応答が返ります。nslookup は「DNS」にチェックしたホストが、DNSレコードを使って答えます。TCPポートは Test-NetConnection -Port でつながるポートです。左の●を衛星の地上局側につなぎます。</p>';
  return html;
}

function bindInternetEvents(device) {
  const inet = device.inet;
  document.getElementById('inet-host-add').addEventListener('click', () => {
    inet.hosts.push({ ip: '', name: '', dns: false, ports: '80,443' });
    afterConfigChange(true);
  });
  document.getElementById('inet-rec-add').addEventListener('click', () => {
    inet.records.push({ name: '', ip: '' });
    afterConfigChange(true);
  });
  configContentEl.querySelectorAll('.inet-host-delete').forEach((btn) => {
    btn.addEventListener('click', () => {
      inet.hosts.splice(Number(btn.dataset.idx), 1);
      afterConfigChange(true);
    });
  });
  configContentEl.querySelectorAll('.inet-rec-delete').forEach((btn) => {
    btn.addEventListener('click', () => {
      inet.records.splice(Number(btn.dataset.idx), 1);
      afterConfigChange(true);
    });
  });
}

function vlanOptions(device, current) {
  let html = '';
  const vlans = device.vlans.slice().sort((a, b) => a.id - b.id);
  vlans.forEach((v) => {
    html += `<option value="${v.id}"${v.id === current ? ' selected' : ''}>${v.id} ${escapeHtml(v.name)}</option>`;
  });
  if (!vlans.some((v) => v.id === current)) {
    html += `<option value="${current}" selected>${current} (未作成・inactive)</option>`;
  }
  return html;
}

function renderVlanDatabase(device) {
  let html = '<h4>VLANデータベース (show vlan brief)</h4>';
  html += '<table class="cfg-table"><thead><tr><th>VLAN</th><th>名前</th><th>所属ポート</th><th></th></tr></thead><tbody>';
  device.vlans.slice().sort((a, b) => a.id - b.id).forEach((v) => {
    const members = device.ports
      .filter((p) => p.mode === 'access' && !p.routed && p.accessVlan === v.id)
      .map((p) => p.name);
    html += `<tr>
      <td><span class="vlan-chip" style="background:${vlanColor(v.id)}">${v.id}</span></td>
      <td>${v.id === 1 ? 'default' : `<input class="vlan-name" data-vlan="${v.id}" value="${escapeHtml(v.name)}">`}</td>
      <td class="vlan-members">${members.length ? escapeHtml(members.join(', ')) : '-'}</td>
      <td>${v.id === 1 ? '' : `<button class="vlan-delete row-delete" data-vlan="${v.id}" title="no vlan ${v.id}">×</button>`}</td>
    </tr>`;
  });
  html += '</tbody></table>';
  html += `<div class="inline-add">
    <input id="cfg-new-vlan-id" type="number" min="2" max="4094" placeholder="番号 例:10">
    <input id="cfg-new-vlan-name" placeholder="名前 例:SALES">
    <button id="cfg-add-vlan" class="add-btn">+ VLAN</button>
  </div>`;
  return html;
}

function renderSwitchports(device) {
  let html = '<h4>ポート設定 (switchport)</h4>';
  html += '<table class="cfg-table switchport-table"><thead><tr><th>ポート</th><th>モード</th><th>VLAN</th></tr></thead><tbody>';
  device.ports.forEach((p) => {
    const conn = portStateIcon(device, p);
    html += `<tr data-port="${p.id}">
      <td class="sp-name">${conn} ${p.name}</td>
      <td><select class="sp-mode">
        <option value="access"${p.mode === 'access' && !p.routed ? ' selected' : ''}>access</option>
        <option value="trunk"${p.mode === 'trunk' && !p.routed ? ' selected' : ''}>trunk</option>
        ${device.layer3 ? `<option value="routed"${p.routed ? ' selected' : ''}>routed</option>` : ''}
      </select></td><td>`;
    if (p.routed && p.channel) {
      html += `<span class="muted">Po${p.channel.group} のメンバー</span>`;
    } else if (p.routed) {
      html += `<input class="rp-ip" value="${escapeHtml(p.ip || '')}" placeholder="IP 例:10.0.0.2" title="IPアドレス">
        <input class="rp-mask" value="${escapeHtml(p.mask || '')}" placeholder="マスク" title="サブネットマスク">`;
    } else if (p.mode === 'trunk') {
      html += `<input class="sp-allowed" value="${escapeHtml(p.allowedVlans)}" placeholder="all" title="許可VLAN (all / 10,20 / 10-30)">
        <select class="sp-native" title="ネイティブVLAN">${vlanOptions(device, p.nativeVlan)}</select>`;
    } else {
      html += `<select class="sp-access-vlan">${vlanOptions(device, p.accessVlan)}</select>`;
    }
    html += '</td></tr>';
  });
  if (device.layer3) {
    device.portChannels.forEach((po, i) => {
      const up = window.NetLogic.portStatus(state.devices, state.connections, device.id, `po${po.id}`) === 'up';
      html += `<tr data-po="${po.id}"><td class="sp-name"><span class="lamp ${up ? 'up' : 'down'}"></span> Po${po.id}</td>
        <td><select class="po-mode"><option value="l2"${po.routed ? '' : ' selected'}>L2</option><option value="routed"${po.routed ? ' selected' : ''}>routed</option></select></td>
        <td>${po.routed
    ? `${pathInput(device, `portChannels.${i}.ip`, 'IP 例:10.0.0.1', { ip: true })}${pathInput(device, `portChannels.${i}.mask`, 'マスク', { ip: true })}`
    : `<span class="muted">${po.mode === 'trunk' ? 'trunk' : `access VLAN ${po.accessVlan}`}</span>`}</td></tr>`;
    });
  }
  html += '</tbody></table>';
  html += `<p class="cfg-note">trunk欄: 上=許可VLAN(all / 10,20 / 10-30)、下=ネイティブVLAN${device.layer3 ? '。routed = no switchport(ルーターのポートと同じ。上=IPアドレス、下=マスク)。ポートを束ねるのは CLI の channel-group(できた Po を routed にすると L3 EtherChannel)' : ''}</p>`;
  return html;
}

function renderSubinterfaces(device, port) {
  let html = '';
  device.subinterfaces.filter((s) => s.parentPort === port.id).forEach((s) => {
    html += `<div class="subif" data-subif="${s.id}">
      <div class="subif-head">
        <span>${port.name}.${Number.isInteger(s.num) ? s.num : ''}</span>
        ${Number.isInteger(s.num) ? '<span class="subif-note">dot1Q</span>' : ''}
        <input class="subif-vlan" type="number" min="1" max="4094" value="${Number.isInteger(s.vlan) ? s.vlan : ''}" title="${Number.isInteger(s.num) ? 'dot1Q のVLAN番号' : 'サブインターフェース番号 = dot1Q VLAN'}">
        ${Number.isInteger(s.num) ? '' : '<span class="subif-note">dot1Q</span>'}
        <button class="subif-delete row-delete" title="サブインターフェースを削除">×</button>
      </div>
      <input class="subif-ip" value="${escapeHtml(s.ip || '')}" placeholder="IPアドレス 例:192.168.10.1">
      <input class="subif-mask" value="${escapeHtml(s.mask || '')}" placeholder="マスク 例:255.255.255.0">
    </div>`;
  });
  html += `<button class="subif-add add-btn" data-port="${port.id}">+ サブインターフェース (Router on a Stick)</button>`;
  return html;
}

// スイッチの管理IP(SVI = interface vlan)
function renderStaticRoutes(device) {
  let html = '';
  html += '<h4>静的ルート</h4>';
  html += '<table class="route-table"><thead><tr><th>宛先ネットワーク</th><th>マスク</th><th>ネクストホップ</th><th></th></tr></thead><tbody>';
  (device.staticRoutes || []).forEach((route, idx) => {
    html += `<tr data-idx="${idx}">
      <td><input class="route-network" value="${escapeHtml(route.network)}" placeholder="10.0.0.0"></td>
      <td><input class="route-mask" value="${escapeHtml(route.mask)}" placeholder="255.255.255.0"></td>
      <td><input class="route-nexthop" value="${escapeHtml(route.nextHop)}" placeholder="192.168.1.2"></td>
      <td><button class="route-delete" data-idx="${idx}">×</button></td>
    </tr>`;
  });
  html += '</tbody></table>';
  html += '<button id="cfg-add-route">+ ルートを追加</button>';
  return html;
}

// L3 スイッチだけの設定: ip routing のオン/オフ
function renderIpRouting(device) {
  return `<h4>ルーティング</h4>
    <label class="check-label"><input type="checkbox" id="cfg-ip-routing"${device.ipRouting ? ' checked' : ''}> ip routing (VLAN・ネットワークの間を転送する)</label>
    ${device.ipRouting ? '' : '<p class="cfg-note warn">⚠ 今は OFF。L2 スイッチと同じで、VLAN どうしは通信できません。</p>'}`;
}

function renderSvis(device) {
  let html = `<h4>${device.layer3 ? 'SVI = VLAN のゲートウェイ' : '管理IP'} (interface vlan)</h4>`;
  html += '<table class="cfg-table svi-table"><thead><tr><th>SVI</th><th>IPアドレス</th><th>マスク</th><th>停止</th><th></th></tr></thead><tbody>';
  device.svis.forEach((v) => {
    html += `<tr data-vlan="${v.vlan}">
      <td>Vlan${v.vlan}</td>
      <td><input class="svi-ip" value="${escapeHtml(v.ip || '')}" placeholder="192.168.1.2"></td>
      <td><input class="svi-mask" value="${escapeHtml(v.mask || '')}" placeholder="255.255.255.0"></td>
      <td><input type="checkbox" class="svi-shut" title="shutdown"${v.shutdown ? ' checked' : ''}></td>
      <td>${v.vlan === 1 ? '' : '<button class="svi-delete row-delete" title="no interface vlan">×</button>'}</td>
    </tr>`;
  });
  html += '</tbody></table>';
  html += `<div class="inline-add"><input id="cfg-new-svi" type="number" min="1" max="4094" placeholder="VLAN番号"><button id="cfg-add-svi" class="add-btn">+ SVI</button></div>`;
  if (device.layer3) {
    html += '<p class="cfg-note">PC のデフォルトゲートウェイにする IP を、VLAN ごとに付けます。VLAN を作ってあり、その VLAN のポートが1つ以上 up していないと、SVI は down のままです。</p>';
    return html;
  }
  html += `<label>デフォルトゲートウェイ (ip default-gateway)${pathInput(device, 'ios.defaultGateway', '例: 192.168.1.1', { ip: true })}</label>`;
  html += '<p class="cfg-note">スイッチ自身に ping・リモート管理するためのIP。Vlan1 は最初 shutdown なので、使うときは「停止」を外します(no shutdown)。'
    + 'そのVLANにつながったポートが無いと line protocol は down のままです。</p>';
  return html;
}

function bindSviEvents(device) {
  const N = window.NetLogic;
  configContentEl.querySelectorAll('.svi-table tr[data-vlan]').forEach((tr) => {
    const v = device.svis.find((x) => x.vlan === Number(tr.dataset.vlan));
    if (!v) return;
    const logIp = () => {
      if (N.isValidIp(v.ip) && N.isValidIp(v.mask)) iosLog(device, `interface vlan ${v.vlan}`, `ip address ${v.ip} ${v.mask}`);
    };
    ['svi-ip', 'svi-mask'].forEach((cls) => {
      const input = tr.querySelector(`.${cls}`);
      input.addEventListener('input', () => validateIpField(input));
      input.addEventListener('change', () => {
        const val = input.value.trim();
        if (val && !N.isValidIp(val)) return;
        if (cls === 'svi-ip') v.ip = val;
        else v.mask = val;
        afterConfigChange(false);
        logIp();
      });
    });
    tr.querySelector('.svi-shut').addEventListener('change', (e) => {
      v.shutdown = e.target.checked;
      iosLog(device, `interface vlan ${v.vlan}`, v.shutdown ? 'shutdown' : 'no shutdown');
      afterConfigChange(true);
    });
    const del = tr.querySelector('.svi-delete');
    if (del) {
      del.addEventListener('click', () => {
        device.svis = device.svis.filter((x) => x !== v);
        iosLog(device, `no interface vlan ${v.vlan}`);
        afterConfigChange(true);
      });
    }
  });
  document.getElementById('cfg-add-svi').addEventListener('click', () => {
    const input = document.getElementById('cfg-new-svi');
    const n = Number(input.value);
    if (!Number.isInteger(n) || n < 1 || n > 4094) {
      input.classList.add('invalid');
      log('⚠ VLAN番号は 1〜4094 で入力してください');
      return;
    }
    if (!device.svis.some((x) => x.vlan === n)) {
      device.svis.push({ vlan: n, ip: '', mask: '', shutdown: false });
      device.svis.sort((a, b) => a.vlan - b.vlan);
      iosLog(device, `interface vlan ${n}`);
    }
    afterConfigChange(true);
  });
}

// OSPF の状態(設定は CLI で行う)
// STP と EtherChannel の状態(見るだけ。設定は CLI で)
// MAC の持ち主の名前(構成の中にいなければ空)
function macOwnerName(mac) {
  const N = window.NetLogic;
  const d = state.devices.find((x) => x.mac === mac
    || N.l3Interfaces(x).some((i) => !isHostDevice(x) && N.ifaceMac(x.id, i.portId) === mac));
  return d ? d.name : '';
}

function renderPortSecurity(device) {
  let html = '<h4>ポートセキュリティ</h4>';
  html += '<p class="cfg-note">つないでよい機器を MAC アドレスで決める機能。チェックを入れたポートで有効になります。</p>';
  html += '<div class="psec-list">';
  device.ports.filter((p) => !p.routed).forEach((p) => {
    const s = Object.assign(window.NetLogic.newPsec(), p.psec);
    html += `<div class="psec-row${s.enabled ? ' on' : ''}" data-port="${p.id}">
      <label class="psec-name"><input type="checkbox" class="psec-on"${s.enabled ? ' checked' : ''}> ${p.name}</label>`;
    if (s.enabled) {
      html += `<div class="psec-body">
        <label>最大 <input type="number" class="psec-max" min="1" max="132" value="${s.max}"> 個</label>
        <label>違反時 <select class="psec-viol-mode">${['shutdown', 'restrict', 'protect'].map((v) => `<option${v === s.violation ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
        <label><input type="checkbox" class="psec-sticky"${s.sticky ? ' checked' : ''}> 覚えた MAC を設定に残す(sticky)</label>`;
      html += '<ul>';
      s.macs.forEach((m) => {
        html += `<li>${ciscoMac(m.mac)}(${escapeHtml(macOwnerName(m.mac) || '構成の中にいない機器')} / ${{ static: '手動', sticky: 'sticky', dynamic: '自動' }[m.type]})
          <button class="psec-del" data-mac="${m.mac}" title="この MAC を消す">×</button></li>`;
      });
      if (!s.macs.length) html += '<li class="muted">まだ MAC を覚えていません</li>';
      s.blocked.forEach((m) => { html += `<li class="warn">⛔ ${ciscoMac(m)}(${escapeHtml(macOwnerName(m) || '不明')})を止めています</li>`; });
      html += `</ul><p class="cfg-note">違反 ${s.count} 回</p>`;
      if (p.errdis) html += '<button class="psec-recover">err-disabled から戻す(shutdown → no shutdown)</button>';
      html += '</div>';
    }
    html += '</div>';
  });
  html += '</div>';
  return html;
}

function bindPortSecurity(device, refresh) {
  configContentEl.querySelectorAll('.psec-row').forEach((row) => {
    const port = device.ports.find((p) => p.id === row.dataset.port);
    const ifCmd = `interface ${port.name}`;
    const on = (cls, ev, fn) => row.querySelectorAll(cls).forEach((el) => el.addEventListener(ev, () => fn(el)));
    on('.psec-on', 'change', (el) => {
      if (el.checked && port.channel) {
        log('⚠ EtherChannel に入れたポートでは、ポートセキュリティは使えません');
        el.checked = false;
        return;
      }
      const s = psecObj(port);
      s.enabled = el.checked;
      if (el.checked) {
        const cmds = port.mode === 'access' ? ['switchport mode access'] : [];
        port.modeSet = true;
        iosLog(device, ifCmd, ...cmds, 'switchport port-security');
      } else {
        psecTurnOff(port);
        iosLog(device, ifCmd, 'no switchport port-security');
      }
      refresh();
    });
    on('.psec-max', 'change', (el) => {
      const v = Number(el.value);
      const s = psecObj(port);
      if (!Number.isInteger(v) || v < 1 || v > 132 || v < s.macs.length) {
        log(v < s.macs.length ? `⚠ もう ${s.macs.length} 個の MAC を覚えているので、それより少なくできません` : '⚠ 最大数は 1〜132 で入力してください');
        el.value = s.max;
        return;
      }
      s.max = v;
      iosLog(device, ifCmd, `switchport port-security maximum ${v}`);
      refresh();
    });
    on('.psec-viol-mode', 'change', (el) => {
      psecObj(port).violation = el.value;
      iosLog(device, ifCmd, `switchport port-security violation ${el.value}`);
      refresh();
    });
    on('.psec-sticky', 'change', (el) => {
      psecSetSticky(port, el.checked);
      iosLog(device, ifCmd, `${el.checked ? '' : 'no '}switchport port-security mac-address sticky`);
      refresh();
    });
    on('.psec-del', 'click', (el) => {
      const s = psecObj(port);
      const m = s.macs.find((e) => e.mac === el.dataset.mac);
      s.macs = s.macs.filter((e) => e !== m);
      if (m && m.type !== 'dynamic') iosLog(device, ifCmd, `no switchport port-security mac-address ${m.type === 'sticky' ? 'sticky ' : ''}${ciscoMac(m.mac)}`);
      refresh();
    });
    on('.psec-recover', 'click', () => {
      delete port.errdis;
      port.psec.count = 0;
      iosLog(device, ifCmd, 'shutdown', 'no shutdown');
      refresh();
    });
  });
}

function renderStpSummary(device) {
  const N = window.NetLogic;
  const { stp, ec } = N.stpSummary(state.devices, state.connections, device.id);
  let html = '<h4>STP / EtherChannel</h4>';
  const mode = device.stp.mode === 'rapid-pvst' ? 'Rapid PVST+' : 'PVST+';
  if (!stp.length) html += `<p class="cfg-note">${mode}。up しているポートがありません。</p>`;
  html += '<ul class="ospf-list">';
  stp.forEach((v) => {
    if (!v.enabled) {
      html += `<li class="muted">VLAN ${v.vlan}: STP 停止中(no spanning-tree vlan ${v.vlan})${v.storm ? ' ⚠ ループでストーム発生中' : ''}</li>`;
      return;
    }
    const blk = v.ports.filter((p) => p.state === 'BLK').map((p) => p.name);
    const who = v.isRoot ? '<b>このスイッチがルートブリッジ</b>' : `ルート ${escapeHtml(v.rootName)}(コスト ${v.cost}、ルートポート ${v.rootPort ? v.rootPort.name : '-'})`;
    html += `<li>VLAN ${v.vlan}: ${who} / priority ${v.priority}${blk.length ? ` / <span class="stp-blk-text">ブロック: ${blk.join(', ')}</span>` : ''}</li>`;
  });
  html += '</ul>';
  html += `<p class="cfg-note">${mode}。ルートブリッジは priority が小さい(同じなら MAC が小さい)スイッチ。CLI の <code>show spanning-tree</code> で詳しく見られます。</p>`;
  ec.forEach((g) => {
    const flags = g.members.map((m) => `${m.name}(${m.flag})`).join(' ');
    html += `<p class="cfg-note">Port-channel${g.group}${g.po && g.po.routed ? '(L3)' : ''}: ${g.up ? `<span class="lamp up"></span>${escapeHtml(g.protocol)}で ${escapeHtml(g.peer)} と束ねている` : '<span class="lamp down"></span>束ねられていない'} / ${flags || 'メンバーなし'}</p>`;
    g.members.filter((m) => m.why && m.flag !== 'P').forEach((m) => { html += `<p class="cfg-note warn">⚠ ${escapeHtml(m.name)}: ${escapeHtml(m.why)}</p>`; });
  });
  return html;
}

function renderOspfSummary(device) {
  let html = '<h4>OSPF</h4>';
  if (!device.ospf) {
    return `${html}<p class="cfg-note">未設定。CLI で <code>router ospf 1</code> → <code>network 192.168.1.0 0.0.0.255 area 0</code> のように設定します。</p>`;
  }
  const o = device.ospf;
  const info = window.NetLogic.ospfInfo(state.devices, state.connections, device.id);
  html += `<p class="cfg-note">router ospf ${o.pid} / ルーターID ${escapeHtml(info.routerId)}${o.routerId ? '' : '(自動)'}</p>`;
  html += '<ul class="ospf-list">';
  o.networks.forEach((n) => { html += `<li>network ${escapeHtml(n.network)} ${escapeHtml(n.wildcard)} area ${escapeHtml(n.area)}</li>`; });
  html += '</ul>';
  html += info.neighbors.length
    ? `<p class="cfg-note">ネイバー: ${info.neighbors.map((n) => `${escapeHtml(n.name)}(${n.rid}, ${n.ifName}, FULL/${n.role})`).join('、')}</p>`
    : '<p class="cfg-note">ネイバー: なし</p>';
  info.issues.forEach((t) => { html += `<p class="cfg-note warn">⚠ ${escapeHtml(t)}</p>`; });
  return html;
}

// ACL と NAT の状態(設定は CLI で行う)
function renderAclNatSummary(device) {
  const N = window.NetLogic;
  let html = `<h4>${device.layer3 ? 'ACL' : 'ACL / NAT'}</h4>`;
  const acls = N.aclSummary(device);
  const ifs = N.l3Configs(device).map((x) => [x.name, x.cfg]);
  const used = ifs.filter(([, x]) => x.aclIn || x.aclOut || x.nat);
  const nat = device.nat;
  const natUsed = nat.statics.length || nat.rules.length || nat.pools.length;
  if (!acls.length && !used.length && !natUsed) {
    if (device.layer3) return `${html}<p class="cfg-note">未設定。CLI で <code>access-list 1 deny 192.168.20.0 0.0.0.255</code> などを作り、<code>interface vlan 10</code> で <code>ip access-group 1 out</code> のように付けます。</p>`;
    return `${html}<p class="cfg-note">未設定。CLI で <code>access-list 1 permit 192.168.1.0 0.0.0.255</code> → インターフェースで <code>ip access-group 1 out</code>、NAT は <code>ip nat inside</code> / <code>ip nat outside</code> → <code>ip nat inside source list 1 interface g0/1 overload</code> のように設定します。</p>`;
  }
  acls.forEach((a) => {
    html += `<p class="cfg-note"><b>${a.type === 'standard' ? '標準' : '拡張'}ACL ${escapeHtml(a.name)}</b></p><ul class="ospf-list">`;
    a.lines.forEach((t) => { html += `<li>${escapeHtml(t)}</li>`; });
    html += '<li class="muted">(最後に 暗黙の deny any)</li></ul>';
  });
  if (used.length) {
    html += '<ul class="ospf-list">';
    used.forEach(([name, x]) => {
      const parts = [];
      if (x.aclIn) parts.push(`ACL ${escapeHtml(x.aclIn)} in`);
      if (x.aclOut) parts.push(`ACL ${escapeHtml(x.aclOut)} out`);
      if (x.nat) parts.push(`NAT ${x.nat}`);
      html += `<li>${escapeHtml(name)}: ${parts.join(' / ')}</li>`;
    });
    html += '</ul>';
  }
  if (natUsed) {
    html += '<ul class="ospf-list">';
    nat.statics.forEach((st) => { html += `<li>静的NAT ${escapeHtml(st.local)} ⇔ ${escapeHtml(st.global)}</li>`; });
    nat.rules.forEach((r) => { html += `<li>ACL ${escapeHtml(r.acl)} → ${r.iface ? escapeHtml(r.iface) : `プール ${escapeHtml(r.pool)}`}${r.overload ? ' overload(PAT)' : ''}</li>`; });
    nat.pools.forEach((pl) => { html += `<li>プール ${escapeHtml(pl.name)}: ${escapeHtml(pl.start)}〜${escapeHtml(pl.end)}</li>`; });
    html += '</ul>';
  }
  return html;
}

function renderHsrpSummary(device) {
  const { list, issues } = window.NetLogic.hsrpInfo(state.devices, state.connections, device.id);
  let html = '<h4>HSRP(ゲートウェイの二重化)</h4>';
  if (!list.length) {
    return `${html}<p class="cfg-note">未設定。PC 側のインターフェースで <code>standby 1 ip 192.168.1.254</code> → <code>standby 1 priority 110</code> → <code>standby 1 preempt</code> のように設定します。PC のデフォルトゲートウェイは、この仮想 IP にします。</p>`;
  }
  html += '<ul class="ospf-list">';
  list.forEach((g) => {
    html += `<li>${escapeHtml(g.ifName)} グループ ${g.group}: <b class="hsrp-${g.state.toLowerCase()}">${g.state}</b> / 仮想 IP ${escapeHtml(g.vip || '未設定')} / 優先度 ${g.prio}${g.prio !== g.configured ? `(設定は ${g.configured})` : ''}${g.preempt ? ' / preempt' : ''}`;
    if (g.why) html += `<br><span class="muted">${escapeHtml(g.why)}</span>`;
    g.tracks.forEach((t) => { html += `<br><span class="muted">${escapeHtml(t.ifName)} を監視: ${t.up ? 'up' : `down なので優先度を ${t.dec} 下げている`}</span>`; });
    html += '</li>';
  });
  html += '</ul>';
  issues.forEach((t) => { html += `<p class="cfg-note warn">⚠ ${escapeHtml(t)}</p>`; });
  return html;
}

function renderDhcpSummary(device) {
  const N = window.NetLogic;
  let html = '<h4>DHCP サーバー / リレー</h4>';
  const d = device.dhcp || { pools: [], excluded: [] };
  const helpers = [];
  N.l3Configs(device).filter((x) => x.cfg.helpers).forEach((x) => helpers.push([x.name, x.cfg.helpers]));
  if (!d.pools.length && !helpers.length) {
    return `${html}<p class="cfg-note">未設定。CLI で <code>ip dhcp excluded-address 192.168.10.1 192.168.10.10</code> → <code>ip dhcp pool LAN10</code> → <code>network 192.168.10.0 255.255.255.0</code> / <code>default-router 192.168.10.1</code> のように設定します。ほかのルーターの DHCP サーバーを使うときは、PC 側のインターフェースで <code>ip helper-address &lt;サーバーのIP&gt;</code>(リレー)。</p>`;
  }
  if (d.disabled) html += '<p class="port-status warn">⚠ no service dhcp で止めています</p>';
  if (d.relayTrustAll) html += '<p class="cfg-note">オプション82付きの Discover も受け取る(ip dhcp relay information trust-all)</p>';
  const binds = N.dhcpBindings(state.devices, device.id);
  if (d.pools.length) {
    html += '<ul class="ospf-list">';
    d.pools.forEach((p) => {
      const n = binds.filter((b) => b.pool === p.name).length;
      const parts = [p.network ? `${p.network}/${N.maskLength(p.mask)}` : 'network 未設定'];
      parts.push(p.defaultRouter ? `GW ${p.defaultRouter}` : 'GW なし');
      if (p.dns && p.dns.length) parts.push(`DNS ${p.dns.join(', ')}`);
      if (p.option43) parts.push(`オプション43(WLC) ${p.option43}`);
      html += `<li><b>${escapeHtml(p.name)}</b>: ${escapeHtml(parts.join(' / '))} — ${n}台に配布中</li>`;
    });
    if (d.excluded.length) html += `<li class="muted">配らない: ${escapeHtml(d.excluded.map((e) => (e.start === e.end ? e.start : `${e.start}〜${e.end}`)).join(', '))}</li>`;
    html += '</ul>';
  }
  if (helpers.length) {
    html += '<ul class="ospf-list">';
    helpers.forEach(([name, hs]) => { html += `<li>${escapeHtml(name)}: リレー先 ${escapeHtml(hs.join(', '))}</li>`; });
    html += '</ul>';
  }
  if (binds.length) {
    html += '<table class="cfg-table"><thead><tr><th>配ったIP</th><th>機器</th><th>経由</th></tr></thead><tbody>';
    binds.forEach((b) => { html += `<tr><td>${escapeHtml(b.ip)}</td><td>${escapeHtml(b.host)}</td><td>${escapeHtml(b.relay || '直接')}</td></tr>`; });
    html += '</tbody></table>';
  }
  return html;
}

function ensureMirror(device) {
  if (!device.mirror) device.mirror = { destinationPort: null, sourcePorts: [] };
  return device.mirror;
}

function validateIpField(inputEl) {
  const v = inputEl.value.trim();
  const ok = v === '' || window.NetLogic.isValidIp(v);
  inputEl.classList.toggle('invalid', !ok);
}

function bindVlanEvents(device) {
  // 先に renderDevices で学習・違反の判定をしてから、パネルに出す
  const redraw = () => {
    renderDevices();
    renderCables();
    renderConfigPanel();
    autoSave();
  };
  bindPortSecurity(device, redraw);
  bindDot1xSwitch(device, redraw);
  bindSnoop(device, redraw);
  bindIpsg(device, redraw);
  bindDai(device, redraw);
  bindTimelog(device, redraw); // js/timelog-ui.js
  bindSnmp(device, redraw); // js/snmp-ui.js
  bindQos(device, () => { redraw(); renderCables(); }); // js/qos-ui.js
  bindBackup(device, redraw); // js/backup-ui.js
  bindDisc(device, redraw); // js/lldp-ui.js
  bindLogin(device, redraw); // js/login-ui.js

  const refresh = () => {
    renderConfigPanel();
    renderDevices();
    renderCables();
    autoSave();
  };

  bindEcBalance(device);

  document.getElementById('cfg-add-vlan').addEventListener('click', () => {
    const idInput = document.getElementById('cfg-new-vlan-id');
    const nameInput = document.getElementById('cfg-new-vlan-name');
    const id = Number(idInput.value);
    if (!Number.isInteger(id) || id < 2 || id > 4094) {
      idInput.classList.add('invalid');
      log('⚠ VLAN番号は 2〜4094 で入力してください');
      return;
    }
    if (device.vlans.some((v) => v.id === id)) {
      log(`⚠ VLAN ${id} は既に存在します`);
      return;
    }
    const name = nameInput.value.trim() || `VLAN${String(id).padStart(4, '0')}`;
    device.vlans.push({ id, name });
    iosLog(device, `vlan ${id}`, `name ${name}`);
    refresh();
  });

  configContentEl.querySelectorAll('.vlan-name').forEach((input) => {
    input.addEventListener('change', (e) => {
      const v = device.vlans.find((x) => x.id === Number(e.target.dataset.vlan));
      if (!v) return;
      v.name = e.target.value.trim() || v.name;
      iosLog(device, `vlan ${v.id}`, `name ${v.name}`);
      autoSave();
    });
  });

  configContentEl.querySelectorAll('.vlan-delete').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.vlan);
      device.vlans = device.vlans.filter((v) => v.id !== id);
      iosLog(device, `no vlan ${id}`);
      const orphan = device.ports.filter((p) => p.mode === 'access' && !p.routed && p.accessVlan === id);
      if (orphan.length) {
        log(`⚠ ${orphan.map((p) => p.name).join(', ')} はVLAN ${id} が無くなったため通信できなくなります(inactive)`);
      }
      refresh();
    });
  });

  configContentEl.querySelectorAll('.switchport-table tr[data-po]').forEach((tr) => {
    const po = device.portChannels.find((p) => p.id === Number(tr.dataset.po));
    if (!po) return;
    tr.querySelector('.po-mode').addEventListener('change', (e) => {
      const on = e.target.value === 'routed';
      setPoRouted(device, po, on);
      iosLog(device, `interface port-channel ${po.id}`, on ? 'no switchport' : 'switchport');
      refresh();
    });
    tr.querySelectorAll('[data-path]').forEach((el) => el.addEventListener('change', () => {
      if (window.NetLogic.isValidIp(po.ip) && window.NetLogic.isValidIp(po.mask)) iosLog(device, `interface port-channel ${po.id}`, `ip address ${po.ip} ${po.mask}`);
    }));
  });

  configContentEl.querySelectorAll('.switchport-table tr[data-port]').forEach((tr) => {
    const port = device.ports.find((p) => p.id === tr.dataset.port);
    if (!port) return;
    const ifCmd = `interface ${port.name}`;

    tr.querySelector('.sp-mode').addEventListener('change', (e) => {
      const toL3 = e.target.value === 'routed';
      if (toL3 !== Boolean(port.routed) && poKindConflict(device, port, toL3)) {
        log(`⚠ ${port.name} は Port-channel${port.channel.group}(${toL3 ? 'L2' : 'L3'})のメンバーです。下の Po${port.channel.group} のモードで、束ごと切り替えます`);
        renderConfigPanel();
        return;
      }
      if (e.target.value === 'trunk' && dot1xInUse(port)) {
        log(`⚠ ${port.name} は 802.1X を使っているので、トランクにできません(先に 802.1X のチェックを外します)`);
        renderConfigPanel();
        return;
      }
      if (toL3) {
        setPortRouted(port, true);
        iosLog(device, ifCmd, 'no switchport');
        refresh();
        return;
      }
      if (port.routed) {
        setPortRouted(port, false);
        iosLog(device, ifCmd, 'switchport');
      }
      port.mode = e.target.value;
      port.modeSet = true;
      iosLog(device, ifCmd, `switchport mode ${port.mode}`);
      refresh();
    });

    ['ip', 'mask'].forEach((key) => {
      const input = tr.querySelector(`.rp-${key}`);
      if (!input) return;
      input.addEventListener('input', () => validateIpField(input));
      input.addEventListener('change', () => {
        const val = input.value.trim();
        if (val && !window.NetLogic.isValidIp(val)) return;
        port[key] = val;
        afterConfigChange(false);
        if (window.NetLogic.isValidIp(port.ip) && window.NetLogic.isValidIp(port.mask)) iosLog(device, ifCmd, `ip address ${port.ip} ${port.mask}`);
      });
    });

    const accessSel = tr.querySelector('.sp-access-vlan');
    if (accessSel) {
      accessSel.addEventListener('change', (e) => {
        port.accessVlan = Number(e.target.value);
        iosLog(device, ifCmd, 'switchport mode access', `switchport access vlan ${port.accessVlan}`);
        refresh();
      });
    }

    const allowedInput = tr.querySelector('.sp-allowed');
    if (allowedInput) {
      allowedInput.addEventListener('input', () => {
        allowedInput.classList.toggle('invalid', window.NetLogic.parseVlanList(allowedInput.value) === null);
      });
      allowedInput.addEventListener('change', (e) => {
        const text = e.target.value.trim() || 'all';
        if (window.NetLogic.parseVlanList(text) === null) {
          log('⚠ 許可VLANは all / 10,20 / 10-30 の形式で入力してください');
          return;
        }
        port.allowedVlans = text.replace(/\s+/g, '');
        iosLog(device, ifCmd, `switchport trunk allowed vlan ${port.allowedVlans}`);
        refresh();
      });
    }

    const nativeSel = tr.querySelector('.sp-native');
    if (nativeSel) {
      nativeSel.addEventListener('change', (e) => {
        port.nativeVlan = Number(e.target.value);
        iosLog(device, ifCmd, `switchport trunk native vlan ${port.nativeVlan}`);
        refresh();
      });
    }
  });
}

function bindStaticRoutes(device) {
  configContentEl.querySelectorAll('.route-network, .route-mask, .route-nexthop').forEach((el) => {
    el.addEventListener('input', () => validateIpField(el));
    el.addEventListener('change', (e) => {
      const tr = e.target.closest('tr');
      const idx = Number(tr.dataset.idx);
      const route = device.staticRoutes[idx];
      if (!route) return;
      if (e.target.classList.contains('route-network')) route.network = e.target.value.trim();
      if (e.target.classList.contains('route-mask')) route.mask = e.target.value.trim();
      if (e.target.classList.contains('route-nexthop')) route.nextHop = e.target.value.trim();
      autoSave();
      if ([route.network, route.mask, route.nextHop].every((v) => window.NetLogic.isValidIp(v))) {
        iosLog(device, `ip route ${route.network} ${route.mask} ${route.nextHop}`);
      }
    });
  });

  configContentEl.querySelectorAll('.route-delete').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const idx = Number(e.target.dataset.idx);
      device.staticRoutes.splice(idx, 1);
      renderConfigPanel();
      autoSave();
    });
  });

  const addRouteBtn = document.getElementById('cfg-add-route');
  if (addRouteBtn) {
    addRouteBtn.addEventListener('click', () => {
      device.staticRoutes.push({ network: '', mask: '', nextHop: '' });
      renderConfigPanel();
    });
  }
}

function bindConfigEvents(device) {
  const nameInput = document.getElementById('cfg-name');
  nameInput.addEventListener('change', (e) => {
    device.name = e.target.value.trim() || device.name;
    renderDevices();
    autoSave();
  });

  bindPathInputs(device);

  if (device.type === 'pc' || device.type === 'server') {
    bindDot1xHost(device);
    bindTimelogServer(device);
    bindSnmpServer(device); // js/snmp-ui.js
    bindTraffic(device); // js/qos-ui.js
    bindFileServer(device); // js/backup-ui.js
    bindDiscSend(device); // js/lldp-ui.js
    bindConsole(device);
  } else if (window.NetLogic.isAirDevice(device)) {
    bindAirEvents(device);
  } else if (device.type === 'ws3') {
    bindWs3Events(device);
  } else if (device.type === 'internet') {
    bindInternetEvents(device);
  } else if (device.type === 'router') {
    bindConsole(device);
    bindTimelog(device, () => afterConfigChange(true)); // js/timelog-ui.js
    bindSnmp(device, () => afterConfigChange(true)); // js/snmp-ui.js
    bindQos(device, () => afterConfigChange(true)); // js/qos-ui.js
    bindBackup(device, () => afterConfigChange(true)); // js/backup-ui.js
    bindDisc(device, () => afterConfigChange(true)); // js/lldp-ui.js
    bindLogin(device, () => afterConfigChange(true)); // js/login-ui.js
    configContentEl.querySelectorAll('.cfg-port-shut').forEach((cb) => {
      cb.addEventListener('change', () => {
        const port = device.ports.find((p) => p.id === cb.dataset.port);
        port.shutdown = cb.checked;
        iosLog(device, `interface ${port.name}`, cb.checked ? 'shutdown' : 'no shutdown');
        afterConfigChange(true);
      });
    });
    device.ports.forEach((port) => {
      const ipInput = document.getElementById(`cfg-port-ip-${port.id}`);
      const maskInput = document.getElementById(`cfg-port-mask-${port.id}`);
      [ipInput, maskInput].forEach((el) => el.addEventListener('input', () => validateIpField(el)));
      const logIp = () => {
        if (window.NetLogic.isValidIp(port.ip) && window.NetLogic.isValidIp(port.mask)) {
          iosLog(device, `interface ${port.name}`, `ip address ${port.ip} ${port.mask}`, 'no shutdown');
        }
      };
      ipInput.addEventListener('change', (e) => { port.ip = e.target.value.trim(); renderDevices(); autoSave(); logIp(); });
      maskInput.addEventListener('change', (e) => { port.mask = e.target.value.trim(); autoSave(); logIp(); });
    });

    configContentEl.querySelectorAll('.subif').forEach((row) => {
      const sub = device.subinterfaces.find((s) => s.id === row.dataset.subif);
      if (!sub) return;
      const parent = device.ports.find((p) => p.id === sub.parentPort);
      const logSub = () => {
        if (!Number.isInteger(sub.vlan)) return;
        const cmds = [`interface ${parent.name}.${window.NetLogic.subifNum(sub)}`, `encapsulation dot1Q ${sub.vlan}`];
        if (window.NetLogic.isValidIp(sub.ip) && window.NetLogic.isValidIp(sub.mask)) cmds.push(`ip address ${sub.ip} ${sub.mask}`);
        iosLog(device, ...cmds);
      };
      row.querySelector('.subif-vlan').addEventListener('change', (e) => {
        const v = Number(e.target.value);
        if (!Number.isInteger(v) || v < 1 || v > 4094) {
          e.target.classList.add('invalid');
          return;
        }
        if (device.subinterfaces.some((s) => s !== sub && s.parentPort === sub.parentPort && s.vlan === v)) {
          log(`⚠ ${parent.name}.${v} は既に存在します`);
          e.target.classList.add('invalid');
          return;
        }
        sub.vlan = v;
        renderConfigPanel();
        renderDevices();
        autoSave();
        logSub();
      });
      ['subif-ip', 'subif-mask'].forEach((cls) => {
        const input = row.querySelector(`.${cls}`);
        input.addEventListener('input', () => validateIpField(input));
        input.addEventListener('change', (e) => {
          if (cls === 'subif-ip') sub.ip = e.target.value.trim();
          else sub.mask = e.target.value.trim();
          renderDevices();
          autoSave();
          logSub();
        });
      });
      row.querySelector('.subif-delete').addEventListener('click', () => {
        device.subinterfaces = device.subinterfaces.filter((s) => s !== sub);
        if (Number.isInteger(window.NetLogic.subifNum(sub))) iosLog(device, `no interface ${parent.name}.${window.NetLogic.subifNum(sub)}`);
        renderConfigPanel();
        renderDevices();
        autoSave();
      });
    });

    configContentEl.querySelectorAll('.subif-add').forEach((btn) => {
      btn.addEventListener('click', () => {
        const portId = btn.dataset.port;
        const used = device.subinterfaces.filter((s) => s.parentPort === portId).map((s) => s.vlan);
        let v = 10;
        while (used.includes(v)) v += 10;
        device.subinterfaces.push({ id: `sub${idCounter++}`, parentPort: portId, vlan: v, ip: '', mask: '255.255.255.0' });
        renderConfigPanel();
        autoSave();
      });
    });

    bindStaticRoutes(device);
  } else if (device.type === 'switch') {
    bindConsole(device);
    bindVlanEvents(device);
    bindSviEvents(device);
    if (device.layer3) {
      bindStaticRoutes(device);
      document.getElementById('cfg-ip-routing').addEventListener('change', (e) => {
        device.ipRouting = e.target.checked;
        iosLog(device, device.ipRouting ? 'ip routing' : 'no ip routing');
        afterConfigChange(true);
      });
    }
    const mirror = ensureMirror(device);
    const destSelect = document.getElementById('cfg-mirror-dest');
    destSelect.addEventListener('change', (e) => {
      mirror.destinationPort = e.target.value || null;
      if (mirror.destinationPort) {
        mirror.sourcePorts = mirror.sourcePorts.filter((id) => id !== mirror.destinationPort);
      }
      renderConfigPanel();
      autoSave();
    });
    configContentEl.querySelectorAll('.mirror-source-cb').forEach((cb) => {
      cb.addEventListener('change', (e) => {
        const portId = e.target.dataset.port;
        if (e.target.checked) {
          if (!mirror.sourcePorts.includes(portId)) mirror.sourcePorts.push(portId);
        } else {
          mirror.sourcePorts = mirror.sourcePorts.filter((id) => id !== portId);
        }
        autoSave();
      });
    });
  }

  const cliOpen = configContentEl.querySelector('.cli-open');
  if (cliOpen) cliOpen.addEventListener('click', () => openDock(device));

  document.getElementById('cfg-delete-device').addEventListener('click', () => deleteDevice(device.id));
}

// ---- 保存/読み込み ----

const STORAGE_KEY = 'netsim-topology-v1';

function autoSave() {
  if (quietApply) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    // localStorageが使えない環境は無視
  }
}

function loadFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.devices) || !Array.isArray(parsed.connections)) return false;
    parsed.devices.forEach(window.NetLogic.normalizeDevice);
    state = parsed;
    recalcIdCounter();
    return true;
  } catch (e) {
    return false;
  }
}

function recalcIdCounter() {
  let max = 0;
  const scan = (id, prefix) => {
    if (typeof id === 'string' && id.startsWith(prefix)) {
      const n = Number(id.slice(prefix.length));
      if (!Number.isNaN(n)) max = Math.max(max, n);
    }
  };
  state.devices.forEach((d) => scan(d.id, 'dev'));
  state.connections.forEach((c) => scan(c.id, 'c'));
  state.devices.forEach((d) => (d.subinterfaces || []).forEach((s) => scan(s.id, 'sub')));
  idCounter = max + 1;
}

function downloadJson(json) {
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const now = new Date();
  const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  a.href = url;
  a.download = `network-topology-${ymd}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ダウンロードが禁止された埋め込み環境でも使えるよう、コピーとファイル保存の両方を出す
function exportJson() {
  const json = JSON.stringify(state, null, 2);
  showModal({
    message: 'トポロジーのJSONです。コピーしてテキストファイル(.json)に保存するか、ファイルに保存してください。「⬆ 読み込み」で復元できます。',
    text: json,
    buttons: [
      {
        label: 'コピー',
        kind: 'primary',
        action: async (btn) => {
          try {
            await navigator.clipboard.writeText(json);
            btn.textContent = 'コピーしました';
            log('トポロジーのJSONをクリップボードにコピーしました');
          } catch (e) {
            const textEl = document.getElementById('modal-text');
            textEl.focus();
            textEl.select();
            btn.textContent = '選択したので Ctrl+C でコピー';
          }
          return true;
        },
      },
      {
        label: 'ファイルに保存',
        action: () => {
          downloadJson(json);
          log('トポロジーをJSONファイルに書き出しました');
          return true;
        },
      },
      { label: '閉じる', value: false },
    ],
  });
}

function importJsonFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(reader.result);
      if (!parsed || !Array.isArray(parsed.devices) || !Array.isArray(parsed.connections)) {
        throw new Error('invalid format');
      }
      parsed.devices.forEach(window.NetLogic.normalizeDevice);
      state = parsed;
      selectedDeviceId = null;
      pendingPort = null;
      pendingPingDevice = null;
      recalcIdCounter();
      render();
      autoSave();
      log(`JSONファイルを読み込みました: ${file.name}`);
    } catch (e) {
      log('⚠ JSONファイルの読み込みに失敗しました(形式が不正です)');
    }
  };
  reader.readAsText(file);
}

// ---- 初期化 ----

function initPaletteDragDrop() {
  document.querySelectorAll('.palette-item').forEach((item) => {
    item.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', item.dataset.type);
      e.dataTransfer.effectAllowed = 'copy';
    });
  });

  const wrap = document.getElementById('canvas-wrap');
  wrap.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  wrap.addEventListener('drop', (e) => {
    e.preventDefault();
    const type = e.dataTransfer.getData('text/plain');
    if (!type || !DEVICE_TYPES[type]) return;
    const rect = canvasEl.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    addDevice(type, x, y);
  });
}

function initToolbar() {
  document.getElementById('btn-mode-select').addEventListener('click', () => setMode('select'));
  document.getElementById('btn-mode-connect').addEventListener('click', () => setMode('connect'));
  document.getElementById('btn-mode-ping').addEventListener('click', () => setMode('ping'));
  document.getElementById('btn-mode-delete').addEventListener('click', () => setMode('delete'));

  document.getElementById('btn-save').addEventListener('click', () => {
    autoSave();
    log('ブラウザに保存しました(localStorage)');
  });
  document.getElementById('btn-export').addEventListener('click', exportJson);
  document.getElementById('btn-sample-ws3').addEventListener('click', loadWs3Sample);
  document.getElementById('btn-import').addEventListener('click', () => {
    document.getElementById('file-import').click();
  });
  document.getElementById('file-import').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) importJsonFile(file);
    e.target.value = '';
  });
  document.getElementById('btn-clear').addEventListener('click', async () => {
    if (!(await askConfirm('現在のトポロジーを破棄して新規作成しますか？', '破棄して新規作成'))) return;
    state = { devices: [], connections: [] };
    selectedDeviceId = null;
    pendingPort = null;
    pendingPingDevice = null;
    idCounter = 1;
    render();
    autoSave();
    log('新規トポロジーを作成しました');
  });

  document.getElementById('btn-port-labels').addEventListener('click', () => setPortLabels(!showPortLabels));
  document.getElementById('btn-port-labels').setAttribute('aria-pressed', String(showPortLabels));

  document.getElementById('config-close').addEventListener('click', () => {
    selectedDeviceId = null;
    render();
  });
}

function setMode(newMode) {
  // ツールバーのボタンは常に「そのモードへ切り替える」動作にする(トグルではない)
  pendingPort = null;
  pendingPingDevice = null;
  mode = newMode;
  document.body.dataset.mode = mode;
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });
  updateModeIndicator();
  render();
}

function init() {
  applyUiIcons();
  initPaletteDragDrop();
  initToolbar();
  const loaded = loadFromStorage();
  if (loaded) {
    log('前回保存した内容を読み込みました');
  } else {
    log('ようこそ。左のパレットから機器をキャンバスへドラッグしてください');
  }
  updateModeIndicator();
  render();
}

document.addEventListener('DOMContentLoaded', init);

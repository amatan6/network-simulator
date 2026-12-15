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
    label: 'スイッチ', icon: '🔀', width: 160, height: 56,
    portNames: ['Fa0/1', 'Fa0/2', 'Fa0/3', 'Fa0/4', 'Fa0/5', 'Fa0/6', 'Fa0/7', 'Fa0/8'],
  },
  router: {
    label: 'ルーター', icon: '📡', width: 100, height: 80,
    portNames: ['Gi0/0', 'Gi0/1', 'Gi0/2', 'Gi0/3'],
  },
};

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
  if (type === 'pc' || type === 'server') {
    return { x: def.width / 2, y: def.height };
  }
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

function log(msg) {
  const line = document.createElement('div');
  line.className = 'log-line';
  const t = new Date().toLocaleTimeString('ja-JP', { hour12: false });
  line.textContent = `[${t}] ${msg}`;
  logListEl.prepend(line);
  while (logListEl.children.length > 60) logListEl.removeChild(logListEl.lastChild);
}

// ---- 機器の作成/削除 ----

function nextDeviceName(type) {
  const count = state.devices.filter((d) => d.type === type).length + 1;
  return `${DEVICE_TYPES[type].label}${count}`;
}

function addDevice(type, x, y) {
  const def = DEVICE_TYPES[type];
  if (!def) return;
  const id = `dev${idCounter++}`;
  const ports = def.portNames.map((name, i) => ({ id: `p${i}`, name, ip: '', mask: '' }));
  const device = {
    id,
    type,
    name: nextDeviceName(type),
    x: Math.max(0, Math.round(x - def.width / 2)),
    y: Math.max(0, Math.round(y - def.height / 2)),
    ports,
    gateway: '',
  };
  window.NetLogic.normalizeDevice(device);
  state.devices.push(device);
  log(`${device.name} をキャンバスに配置しました`);
  render();
  autoSave();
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
    select: '🖱 選択/移動モード：機器をドラッグで移動、クリックで設定を開きます',
    connect: '🔌 ケーブル接続モード：2つのポート(●)を順にクリックして接続します',
    ping: '📡 Pingモード：送信元のPC/サーバーをクリック→宛先をクリックすると疎通確認します',
    delete: '🗑 削除モード：機器やケーブル、ポート(●)をクリックして削除します',
  };
  el.textContent = texts[mode] || '';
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

function onDeviceClickForPing(deviceId) {
  const device = getDevice(deviceId);
  if (!device) return;
  if (device.type !== 'pc' && device.type !== 'server') {
    log(`${device.name}: Pingの送信元/宛先に選べるのはPCとサーバーのみです`);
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
  const result = window.NetLogic.pingCheck(state.devices, state.connections, srcId, dstId);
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

function animatePing(devicePath, success) {
  if (!devicePath || devicePath.length === 0) return;
  const points = devicePath.map((id) => centerOf(getDevice(id))).filter(Boolean);
  if (points.length === 0) return;

  const marker = document.createElement('div');
  marker.className = 'ping-marker';
  marker.style.left = `${points[0].x}px`;
  marker.style.top = `${points[0].y}px`;
  canvasEl.appendChild(marker);

  let i = 0;
  function step() {
    if (i >= points.length - 1) {
      marker.classList.add(success ? 'ping-success' : 'ping-fail');
      setTimeout(() => marker.remove(), 900);
      return;
    }
    const to = points[i + 1];
    marker.style.transition = 'left 0.45s linear, top 0.45s linear';
    marker.style.left = `${to.x}px`;
    marker.style.top = `${to.y}px`;
    i++;
    setTimeout(step, 470);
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
    if (dragMoved) autoSave();
  }
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

// ---- 描画 ----

function render() {
  renderDevices();
  renderCables();
  renderConfigPanel();
}

function renderDevices() {
  canvasEl.querySelectorAll('.device').forEach((el) => el.remove());
  state.devices.forEach((device) => {
    const def = DEVICE_TYPES[device.type];
    const el = document.createElement('div');
    el.className = `device device-${device.type}`
      + (device.id === selectedDeviceId ? ' selected' : '')
      + (device.id === pendingPingDevice ? ' ping-pending' : '');
    el.dataset.id = device.id;
    el.style.left = `${device.x}px`;
    el.style.top = `${device.y}px`;
    el.style.width = `${def.width}px`;
    el.style.height = `${def.height}px`;

    const showIp = device.type !== 'switch' && device.ports[0] && device.ports[0].ip;
    let vlanBadge = '';
    if (device.type === 'pc' || device.type === 'server') {
      const att = window.NetLogic.attachedSwitchPort(state.devices, state.connections, device.id, device.ports[0].id);
      if (att) {
        vlanBadge = att.port.mode === 'trunk'
          ? '<div class="vlan-badge trunk-badge">trunk</div>'
          : `<div class="vlan-badge" style="background:${vlanColor(att.port.accessVlan)}">VLAN ${att.port.accessVlan}</div>`;
      }
    }
    el.innerHTML = `
      <div class="device-icon">${def.icon}</div>
      <div class="device-label">${escapeHtml(device.name)}</div>
      ${showIp ? `<div class="device-ip">${escapeHtml(device.ports[0].ip)}</div>` : ''}
      ${vlanBadge}
    `;

    device.ports.forEach((port, idx) => {
      const offset = getPortOffset(device.type, idx, def);
      const dot = document.createElement('div');
      const connected = isPortConnected(device.id, port.id);
      const pending = pendingPort && pendingPort.deviceId === device.id && pendingPort.portId === port.id;
      dot.className = 'port-dot' + (connected ? ' connected' : ' unconnected') + (pending ? ' pending' : '');
      dot.style.left = `${offset.x}px`;
      dot.style.top = `${offset.y}px`;
      let vlanInfo = '';
      if (device.type === 'switch') {
        if (port.mode === 'trunk') {
          dot.classList.add('trunk-port');
          vlanInfo = ` [trunk 許可:${port.allowedVlans} native:${port.nativeVlan}]`;
        } else {
          if (port.accessVlan !== 1) dot.style.outline = `3px solid ${vlanColor(port.accessVlan)}`;
          vlanInfo = ` [access VLAN ${port.accessVlan}]`;
        }
      }
      if (device.type === 'router') {
        const subs = device.subinterfaces.filter((s) => s.parentPort === port.id);
        if (subs.length > 0) vlanInfo = ` [サブIF: ${subs.map((s) => `.${s.vlan} ${s.ip || ''}`).join(', ')}]`;
      }
      dot.title = `${port.name}${port.ip ? ` : ${port.ip}` : ''}${vlanInfo} ${connected ? '(接続済み)' : '(未接続)'}`;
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
      && (dev.ports.find((p) => p.id === portId) || {}).mode === 'trunk';
    const trunk = isTrunkEnd(fromDevice, conn.fromPort) || isTrunkEnd(toDevice, conn.toPort);
    line.setAttribute('class', trunk ? 'cable-line trunk' : 'cable-line');
    if (trunk) {
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      title.textContent = 'トランクリンク(802.1Q)';
      line.appendChild(title);
    }
    line.style.pointerEvents = mode === 'delete' ? 'stroke' : 'none';
    line.addEventListener('click', (e) => {
      e.stopPropagation();
      if (mode === 'delete') deleteConnection(conn.id);
    });
    svgEl.appendChild(line);
  });
}

function fieldRow(id, label, value, placeholder) {
  return `<label>${label}
    <input id="${id}" value="${escapeHtml(value || '')}" placeholder="${placeholder}">
  </label>`;
}

function renderConfigPanel() {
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
  const def = DEVICE_TYPES[device.type];
  let html = `<h3>${def.icon} <input id="cfg-name" value="${escapeHtml(device.name)}"></h3>`;
  html += `<p class="device-type-label">種別: ${def.label}</p>`;

  if (device.type === 'pc' || device.type === 'server') {
    const port = device.ports[0];
    html += fieldRow('cfg-ip', 'IPアドレス', port.ip, '192.168.1.10');
    html += fieldRow('cfg-mask', 'サブネットマスク', port.mask, '255.255.255.0');
    html += fieldRow('cfg-gw', 'デフォルトゲートウェイ', device.gateway, '192.168.1.1');
    html += `<p class="port-status">ポート状態: ${isPortConnected(device.id, port.id) ? '🟢 接続済み' : '⚪ 未接続'}</p>`;
  } else if (device.type === 'router') {
    html += '<h4>インターフェース設定</h4>';
    device.ports.forEach((port) => {
      html += `<fieldset class="iface-fieldset" data-port="${port.id}">
        <legend>${port.name} ${isPortConnected(device.id, port.id) ? '🟢' : '⚪'}</legend>
        ${fieldRow(`cfg-port-ip-${port.id}`, 'IPアドレス', port.ip, '192.168.1.1')}
        ${fieldRow(`cfg-port-mask-${port.id}`, 'サブネットマスク', port.mask, '255.255.255.0')}
        ${renderSubinterfaces(device, port)}
      </fieldset>`;
    });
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
  } else if (device.type === 'switch') {
    ensureMirror(device);
    html += renderVlanDatabase(device);
    html += renderSwitchports(device);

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
  }

  html += '<button id="cfg-delete-device" class="danger-btn">この機器を削除</button>';
  configContentEl.innerHTML = html;
  bindConfigEvents(device);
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
      .filter((p) => p.mode === 'access' && p.accessVlan === v.id)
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
    const conn = isPortConnected(device.id, p.id) ? '🟢' : '⚪';
    html += `<tr data-port="${p.id}">
      <td class="sp-name">${conn} ${p.name}</td>
      <td><select class="sp-mode">
        <option value="access"${p.mode === 'access' ? ' selected' : ''}>access</option>
        <option value="trunk"${p.mode === 'trunk' ? ' selected' : ''}>trunk</option>
      </select></td><td>`;
    if (p.mode === 'trunk') {
      html += `<input class="sp-allowed" value="${escapeHtml(p.allowedVlans)}" placeholder="all" title="許可VLAN (all / 10,20 / 10-30)">
        <select class="sp-native" title="ネイティブVLAN">${vlanOptions(device, p.nativeVlan)}</select>`;
    } else {
      html += `<select class="sp-access-vlan">${vlanOptions(device, p.accessVlan)}</select>`;
    }
    html += '</td></tr>';
  });
  html += '</tbody></table>';
  html += '<p class="cfg-note">trunk欄: 上=許可VLAN(all / 10,20 / 10-30)、下=ネイティブVLAN</p>';
  return html;
}

function renderSubinterfaces(device, port) {
  let html = '';
  device.subinterfaces.filter((s) => s.parentPort === port.id).forEach((s) => {
    html += `<div class="subif" data-subif="${s.id}">
      <div class="subif-head">
        <span>${port.name}.</span>
        <input class="subif-vlan" type="number" min="1" max="4094" value="${Number.isInteger(s.vlan) ? s.vlan : ''}" title="サブインターフェース番号 = dot1Q VLAN">
        <span class="subif-note">dot1Q</span>
        <button class="subif-delete row-delete" title="サブインターフェースを削除">×</button>
      </div>
      <input class="subif-ip" value="${escapeHtml(s.ip || '')}" placeholder="IPアドレス 例:192.168.10.1">
      <input class="subif-mask" value="${escapeHtml(s.mask || '')}" placeholder="マスク 例:255.255.255.0">
    </div>`;
  });
  html += `<button class="subif-add add-btn" data-port="${port.id}">+ サブインターフェース (Router on a Stick)</button>`;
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
  const refresh = () => {
    renderConfigPanel();
    renderDevices();
    renderCables();
    autoSave();
  };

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
      const orphan = device.ports.filter((p) => p.mode === 'access' && p.accessVlan === id);
      if (orphan.length) {
        log(`⚠ ${orphan.map((p) => p.name).join(', ')} はVLAN ${id} が無くなったため通信できなくなります(inactive)`);
      }
      refresh();
    });
  });

  configContentEl.querySelectorAll('.switchport-table tr[data-port]').forEach((tr) => {
    const port = device.ports.find((p) => p.id === tr.dataset.port);
    if (!port) return;
    const ifCmd = `interface ${port.name}`;

    tr.querySelector('.sp-mode').addEventListener('change', (e) => {
      port.mode = e.target.value;
      iosLog(device, ifCmd, `switchport mode ${port.mode}`);
      refresh();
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

function bindConfigEvents(device) {
  const nameInput = document.getElementById('cfg-name');
  nameInput.addEventListener('change', (e) => {
    device.name = e.target.value.trim() || device.name;
    renderDevices();
    autoSave();
  });

  if (device.type === 'pc' || device.type === 'server') {
    const port = device.ports[0];
    const ipInput = document.getElementById('cfg-ip');
    const maskInput = document.getElementById('cfg-mask');
    const gwInput = document.getElementById('cfg-gw');
    [ipInput, maskInput, gwInput].forEach((el) => el.addEventListener('input', () => validateIpField(el)));
    ipInput.addEventListener('change', (e) => { port.ip = e.target.value.trim(); renderDevices(); autoSave(); });
    maskInput.addEventListener('change', (e) => { port.mask = e.target.value.trim(); autoSave(); });
    gwInput.addEventListener('change', (e) => { device.gateway = e.target.value.trim(); autoSave(); });
  } else if (device.type === 'router') {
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
        const cmds = [`interface ${parent.name}.${sub.vlan}`, `encapsulation dot1Q ${sub.vlan}`];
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
        if (Number.isInteger(sub.vlan)) iosLog(device, `no interface ${parent.name}.${sub.vlan}`);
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
  } else if (device.type === 'switch') {
    bindVlanEvents(device);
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

  document.getElementById('cfg-delete-device').addEventListener('click', () => deleteDevice(device.id));
}

// ---- 保存/読み込み ----

const STORAGE_KEY = 'netsim-topology-v1';

function autoSave() {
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

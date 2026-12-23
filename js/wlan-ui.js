/*
 * wlan-ui.js
 * AP と WLC の設定パネルとコマンド(ロジックは js/wlan.js)
 * WLC のコマンドは AireOS 風、AP のコマンドは Lightweight AP 風
 */

const WLAN_SECURITY = [['wpa2', 'WPA2-PSK'], ['wpa3', 'WPA3(SAE)'], ['open', 'なし(オープン)']];

let airNow = null; // 今の構成での AP の登録状況と Wi-Fi の接続先(renderDevices のたびに計算し直す)

function refreshAir() {
  airNow = window.NetLogic.airInfo(state.devices, state.connections);
  return airNow;
}

function airJoin(ap) {
  return (airNow || refreshAir()).joins.get(ap.id) || { ok: false, ap, message: `${ap.name} は WLC を探しています` };
}

function airClientsOf(device) {
  return (airNow || refreshAir()).clients.filter((c) => c.ap === device || c.wlc === device);
}

// ---- 図 ----

function airBadge(device) {
  if (device.type === 'ap') {
    const j = airJoin(device);
    if (j.ok && !device.ap.radio) return `<div class="vlan-badge wifi-badge ng" title="電波を止めています">${uiIcon('wifi', 10)}電波 OFF</div>`;
    return j.ok
      ? `<div class="vlan-badge ws3-badge ok" title="${escapeHtml(j.message)}">${uiIcon('wifi', 10)}登録済み</div>`
      : `<div class="vlan-badge ws3-badge ng" title="${escapeHtml(j.message)}">${uiIcon('wifi', 10)}未登録</div>`;
  }
  const n = [...airNow.joins.values()].filter((j) => j.ok && j.wlc === device).length;
  return `<div class="vlan-badge wifi-badge${n ? '' : ' ng'}" title="登録している AP の数">AP ${n}台</div>`;
}

// 端末がどの AP につながっているか(ローミングの判定用)。{ 端末ID: AP の ID }
function airPlaces() {
  if (!state.devices.some((d) => d.type === 'wlc')) return {};
  return Object.fromEntries(refreshAir().clients.map((c) => [c.host.id, c.ap.id]));
}

// 機器を動かし終わったとき: つながる AP が変わった端末をログに出す
function logRoaming(before) {
  const after = airPlaces();
  const ids = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((id) => before[id] !== after[id] && getDevice(id));
  if (!ids.length) return;
  render();
  ids.filter((id) => before[id] && after[id]).forEach((id) => {
    const c = airNow.clients.find((x) => x.host.id === id);
    log(`📶 ${getDevice(id).name} がローミング: ${getDevice(before[id]).name} → ${c.ap.name}(同じ WLAN「${c.wlan.ssid}」なので IP アドレスは ${c.host.ports[0].ip || '未設定'} のまま)`);
  });
}

// ---- 設定パネル ----

function airIpTable(device) {
  const p = device.ports[0];
  return `<table class="cfg-table kv-table">
    <tr><th>IPアドレス</th><td>${escapeHtml(p.ip || '-')}</td></tr>
    <tr><th>サブネットマスク</th><td>${escapeHtml(p.mask || '-')}</td></tr>
    <tr><th>デフォルトゲートウェイ</th><td>${escapeHtml(device.gateway || '-')}</td></tr>
    <tr><th>オプション43(WLC の IP)</th><td>${escapeHtml((device.dhcpInfo && device.dhcpInfo.option43) || '-')}</td></tr>
  </table>`;
}

function airIpFields(device) {
  return `<label>IPアドレス${pathInput(device, 'ports.0.ip', '192.168.1.5', { ip: true, rerender: true })}</label>
    <label>サブネットマスク${pathInput(device, 'ports.0.mask', '255.255.255.0', { ip: true, rerender: true })}</label>
    <label>デフォルトゲートウェイ${pathInput(device, 'gateway', '192.168.1.1', { ip: true, rerender: true })}</label>`;
}

function airClientTable(list, forAp) {
  if (!list.length) return '<p class="cfg-note">つながっている端末はありません。</p>';
  return `<table class="cfg-table"><thead><tr><th>端末</th><th>${forAp ? 'SSID' : 'AP'}</th><th>VLAN</th><th>IP</th></tr></thead><tbody>${list.map((c) => `<tr>
    <td>${escapeHtml(c.host.name)}</td><td>${escapeHtml(forAp ? c.wlan.ssid : c.ap.name)}</td><td>${c.vlan || '-'}${c.flex ? '(AP から直接)' : ''}</td><td>${escapeHtml(c.host.ports[0].ip || '-')}</td></tr>`).join('')}</tbody></table>`;
}

function renderApConfig(device) {
  const j = airJoin(device);
  let html = '<h4>WLC への登録(CAPWAP)</h4>';
  html += j.ok
    ? `<p class="port-status"><span class="lamp up"></span>${escapeHtml(j.message)}</p>`
    : `<p class="port-status warn">⚠ ${escapeHtml(j.message)}</p>`;
  html += `<p class="port-status">ポート ${device.ports[0].name}: ${portStateIcon(device, device.ports[0])} ${isPortConnected(device.id, device.ports[0].id) ? '接続済み' : '未接続'}</p>`;
  html += `<label>WLC の IP(空欄 = 自動で探す)${pathInput(device, 'ap.wlcIp', '自動(オプション43 → 同じネットワーク)', { ip: true, rerender: true })}</label>`;
  html += '<p class="cfg-note">この AP は SSID も VLAN も自分では持ちません。WLC に登録すると、WLC の WLAN 設定どおりに電波を出します。</p>';

  html += '<h4>AP の IPアドレス(管理用)</h4>';
  html += `<label>取得方法${pathSelect(device, 'ipMode', [['dhcp', '自動で取得(DHCP)'], ['static', '手動で設定(固定)']], { rerender: true })}</label>`;
  if (device.ipMode === 'dhcp') {
    const info = device.dhcpInfo || {};
    html += info.ok ? `<p class="port-status"><span class="lamp up"></span>${escapeHtml(info.server)} から取得</p>` : `<p class="port-status warn">⚠ DHCPで取得できません: ${escapeHtml(info.message || '')}</p>`;
    html += airIpTable(device);
  } else html += airIpFields(device);

  html += '<h4>モードと電波</h4>';
  html += `<label>AP のモード${pathSelect(device, 'ap.mode', [['local', 'local(全部 WLC へ送る)'], ['flexconnect', 'FlexConnect(支店向け)']], { rerender: true })}</label>`;
  if (device.ap.mode === 'flexconnect') {
    html += `<label>ネイティブ VLAN(AP の管理用。タグなし)${pathInput(device, 'ap.nativeVlan', '1', { num: true, check: 'vlanid', rerender: true })}</label>`;
    html += '<p class="cfg-note">「AP から直接 VLAN に出す」にした WLAN の通信は、WLC を通らずにこの AP のポートから出ます。スイッチ側は trunk にします。</p>';
  }
  html += pathCheck(device, 'ap.radio', '電波を出す');
  html += `<label>チャネル(5GHz)${pathSelect(device, 'ap.channel', [['0', `自動(今は ${window.NetLogic.apAutoChannel(state.devices, device)}ch)`], ...[36, 40, 44, 48, 100, 104, 108, 112].map((c) => [String(c), `${c}ch`])], { rerender: true })}</label>`;
  html += '<h4>つながっている端末</h4>';
  html += airClientTable(airClientsOf(device), true);
  return html + renderConsole(device);
}

function renderWlcConfig(device) {
  const N = window.NetLogic;
  const w = device.wlc;
  if (!airNow) refreshAir();
  const joins = [...airNow.joins.values()];
  let html = '';
  if (airNow.issues.length) html += airNow.issues.map((t) => `<p class="port-status warn">⚠ ${escapeHtml(t)}</p>`).join('');
  html += '<h4>管理用インターフェース(management)</h4>';
  html += `<p class="port-status">ポート ${device.ports[0].name}: ${portStateIcon(device, device.ports[0])} ${isPortConnected(device.id, device.ports[0].id) ? '接続済み' : '未接続'}</p>`;
  html += airIpFields(device);
  html += '<p class="cfg-note">AP はこの IP に登録しに来ます。management はタグなしで出るので、スイッチの trunk の native VLAN に入ります。</p>';

  html += '<h4>ダイナミックインターフェース(WLAN をつなぐ VLAN)</h4>';
  if (w.interfaces.length) {
    html += `<table class="cfg-table"><thead><tr><th>名前</th><th>VLAN</th><th></th></tr></thead><tbody>${w.interfaces.map((x, i) => `<tr>
      <td>${pathInput(device, `wlc.interfaces.${i}.name`, 'staff', { check: 'ifname', rerender: true })}</td>
      <td>${pathInput(device, `wlc.interfaces.${i}.vlan`, '10', { num: true, check: 'vlanid', rerender: true })}</td>
      <td><button class="air-if-del row-delete" data-idx="${i}" title="削除">×</button></td></tr>`).join('')}</tbody></table>`;
  }
  html += `<div class="inline-add"><input id="air-if-vlan" type="number" min="1" max="4094" placeholder="VLAN 番号"><input id="air-if-name" placeholder="名前(例: staff)"><button id="air-if-add" class="add-btn">+ 追加</button></div>`;

  html += '<h4>WLAN(SSID)</h4>';
  const ifs = [['mgmt', 'management(タグなし)'], ...w.interfaces.map((x) => [String(x.id), `${x.name}(VLAN ${x.vlan})`])];
  w.wlans.forEach((x, i) => {
    const base = `wlc.wlans.${i}`;
    html += `<div class="fw-rule wlan-card${x.enabled ? '' : ' off'}">
      <div class="fw-head"><b>WLAN ${x.id}</b><span class="wlan-state">${x.enabled ? '有効' : '無効'}</span><button class="air-wlan-del row-delete" data-idx="${i}" title="WLAN を削除">×</button></div>
      ${pathCheck(device, `${base}.enabled`, '有効にする(電波を出す)')}
      <label>SSID${pathInput(device, `${base}.ssid`, '例: OFFICE', { check: 'ssid', rerender: true })}</label>
      <label>セキュリティ${pathSelect(device, `${base}.security`, WLAN_SECURITY, { rerender: true })}</label>
      ${x.security === 'open' ? '' : `<label>PSK(8〜63文字)${pathInput(device, `${base}.psk`, '', { check: 'wpa2pass', rerender: true })}</label>`}
      <label>つなぐインターフェース${pathSelect(device, `${base}.iface`, N.wlanVlan(device, x) === null ? [[x.iface, '(未設定)'], ...ifs] : ifs, { rerender: true })}</label>
      ${pathCheck(device, `${base}.broadcast`, 'SSID を通知する')}
      ${pathCheck(device, `${base}.flex`, 'AP から直接 VLAN に出す(FlexConnect の AP だけ)')}
    </div>`;
  });
  html += '<button id="air-wlan-add" class="add-btn">+ WLAN を追加</button>';

  html += '<h4>AP</h4>';
  html += joins.length
    ? `<table class="cfg-table"><thead><tr><th>AP</th><th>IP</th><th>状態</th></tr></thead><tbody>${joins.map((j) => `<tr>
      <td>${escapeHtml(j.ap.name)}</td><td>${escapeHtml(j.ap.ports[0].ip || '-')}</td><td>${j.ok ? (j.wlc === device ? `<span class="lamp up"></span>登録済み(${j.ap.ap.mode})` : `${escapeHtml(j.wlc.name)} に登録`) : `⚠ ${escapeHtml(j.message)}`}</td></tr>`).join('')}</tbody></table>`
    : '<p class="cfg-note">AP がありません。左のパレットから「AP」を置いて、スイッチにつなぎます。</p>';
  html += '<h4>つながっている端末</h4>';
  html += airClientTable(airClientsOf(device), false);
  return html + renderConsole(device);
}

function newAirInterface(device, name, vlan) {
  const x = { id: Math.max(0, ...device.wlc.interfaces.map((k) => k.id)) + 1, name, vlan };
  device.wlc.interfaces.push(x);
  return x;
}

function newAirWlan(device, id, ssid) {
  const x = Object.assign(window.NetLogic.newWlan(id), { profile: ssid, ssid });
  device.wlc.wlans.push(x);
  device.wlc.wlans.sort((a, b) => a.id - b.id);
  return x;
}

function removeAirInterface(device, idx) {
  const [x] = device.wlc.interfaces.splice(idx, 1);
  const used = device.wlc.wlans.filter((k) => String(k.iface) === String(x.id));
  used.forEach((k) => { k.iface = 'mgmt'; });
  return used;
}

function bindAirEvents(device) {
  bindConsole(device);
  if (device.type !== 'wlc') return;
  const w = device.wlc;
  document.getElementById('air-if-add').addEventListener('click', () => {
    const vlan = Number(document.getElementById('air-if-vlan').value);
    const name = document.getElementById('air-if-name').value.trim() || `vlan${vlan}`;
    const msg = PATH_CHECKS.vlanid(vlan) || PATH_CHECKS.ifname(name) || (w.interfaces.some((x) => x.name === name || x.vlan === vlan) ? 'その名前か VLAN のインターフェースは、もうあります' : '');
    if (msg) {
      log(`⚠ ${msg}`);
      return;
    }
    newAirInterface(device, name, vlan);
    afterConfigChange(true);
  });
  configContentEl.querySelectorAll('.air-if-del').forEach((b) => b.addEventListener('click', () => {
    const used = removeAirInterface(device, Number(b.dataset.idx));
    if (used.length) log(`${device.name}: WLAN「${used.map((x) => x.ssid).join('、')}」は management につなぎ直しました`);
    afterConfigChange(true);
  }));
  document.getElementById('air-wlan-add').addEventListener('click', () => {
    let id = 1;
    while (w.wlans.some((x) => x.id === id)) id += 1;
    newAirWlan(device, id, `WLAN${id}`);
    log(`${device.name}: WLAN ${id} を追加しました。SSID と PSK を決めて、つなぐインターフェース(VLAN)を選んでから「有効にする」に印を付けます`);
    afterConfigChange(true);
  });
  configContentEl.querySelectorAll('.air-wlan-del').forEach((b) => b.addEventListener('click', () => {
    w.wlans.splice(Number(b.dataset.idx), 1);
    afterConfigChange(true);
  }));
}

// ---- コマンド ----

const AIR_QUICK = {
  wlc: ['show ap summary', 'show ap join stats summary all', 'show wlan summary', 'show interface summary', 'show client summary', 'show run-config commands', 'help'],
  ap: ['show capwap client rcb', 'show ip interface brief', 'show dot11 wlan', 'show cdp neighbors', 'help'],
};

function airPrompt(device) {
  return device.type === 'wlc' ? '(Cisco Controller) >' : `${device.name}#`;
}

function airConsoleTitle(device) {
  return device.type === 'wlc' ? 'CLI (WLC)' : 'CLI (AP)';
}

function airApplied() {
  refreshDhcp();
  renderDevices();
  renderCables();
  renderConfigPanel();
  updateDock();
  autoSave();
}

const airYes = (b) => (b ? 'Enabled' : 'Disabled');

function airSecText(x) {
  return { open: 'None', wpa2: '[WPA2][Auth(PSK)]', wpa3: '[WPA3][SAE]' }[x.security];
}

function airCols(widths, ...rows) {
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? String(c) : padEndW(String(c), widths[i]))).join(''));
}

function airLine(label, value) {
  return `${label}${'.'.repeat(Math.max(3, 46 - textWidth(label)))} ${value}`;
}

function airFindWlan(c, text) {
  const x = c.device.wlc.wlans.find((k) => String(k.id) === String(text));
  if (!x) throw new Error(`WLAN Identifier is invalid.  (WLAN ${text} はありません。show wlan summary で番号を確認)`);
  return x;
}

function airFindAp(c, name) {
  const j = [...refreshAir().joins.values()].find((k) => k.ap.name.toLowerCase() === String(name).toLowerCase());
  if (!j || !j.ok || j.wlc !== c.device) throw new Error(`Cisco AP name is invalid.  (${name} はこの WLC に登録されていません)`);
  return j.ap;
}

function airFindIf(c, name) {
  if (String(name).toLowerCase() === 'management') return { id: 'mgmt', name: 'management', vlan: 0 };
  const x = c.device.wlc.interfaces.find((k) => k.name.toLowerCase() === String(name).toLowerCase());
  if (!x) throw new Error(`Interface name is invalid.  (${name} はありません。show interface summary で確認)`);
  return x;
}

function airIp(text) {
  if (!window.NetLogic.isValidIp(text)) throw new Error(`Invalid IP address: ${text}`);
  return text;
}

function airVlan(text) {
  const v = Number(text);
  if (PATH_CHECKS.vlanid(v)) throw new Error(`Invalid VLAN Identifier: ${text}  (1〜4094)`);
  return v;
}

async function airPing(c, ip) {
  const { device } = c;
  airIp(ip);
  refreshDhcp();
  const n = device.type === 'wlc' ? 3 : 5;
  const r = window.NetLogic.pingIp(state.devices, state.connections, device.id, ip, 1);
  log(`📡 ${device.name} → ping ${ip}`);
  if (!simStart([{ type: 'icmp', srcId: device.id, dstIp: ip }], () => showPingResult(r))) showPingResult(r);
  if (device.type === 'wlc') {
    await printLines(device, [{ text: `Send count=${n}, Receive count=${r.success ? n : 0} from ${ip}`, delay: r.success ? 500 : 1500 }]);
  } else {
    await printLines(device, [{ text: `Sending 5, 100-byte ICMP Echos to ${ip}, timeout is 2 seconds:` },
      { text: r.success ? '!!!!!' : '.....', delay: r.success ? 500 : 1500 }, { text: `Success rate is ${r.success ? 100 : 0} percent (${r.success ? 5 : 0}/5)` }]);
  }
  return r.success ? [] : [`(理由: ${r.message})`];
}

function airCdp(c) {
  const list = window.NetLogic.cdpNeighbors(state.devices, state.connections, c.device.id);
  return airCols([20, 16, 14], ['Device ID', 'Local Intrfce', 'Capability', 'Port ID'],
    ...list.map((n) => [n.name, cdpIfName(n.localPort), { router: 'R', l3switch: 'R S I', switch: 'S I', ap: 'T', wlc: 'H' }[n.type], cdpIfName(n.peerPort)]));
}

function wlcConfigLines(device) {
  const N = window.NetLogic;
  const p = device.ports[0];
  const L = [`config interface address management ${p.ip || '0.0.0.0'} ${p.mask || '0.0.0.0'} ${device.gateway || '0.0.0.0'}`];
  device.wlc.interfaces.forEach((x) => L.push(`config interface create ${x.name} ${x.vlan}`));
  device.wlc.wlans.forEach((x) => {
    L.push(`config wlan create ${x.id} ${x.profile || x.ssid} ${x.ssid}`);
    if (x.iface !== 'mgmt') L.push(`config wlan interface ${x.id} ${N.wlanIfaceName(device, x)}`);
    if (x.security === 'open') L.push(`config wlan security wpa disable ${x.id}`);
    else {
      if (x.security === 'wpa3') L.push(`config wlan security wpa wpa3 enable ${x.id}`);
      if (x.psk) L.push(`config wlan security wpa akm psk set-key ascii **** ${x.id}`);
    }
    if (!x.broadcast) L.push(`config wlan broadcast-ssid disable ${x.id}`);
    if (x.flex) L.push(`config wlan flexconnect local-switching ${x.id} enable`);
    L.push(`config wlan ${x.enabled ? 'enable' : 'disable'} ${x.id}`);
  });
  return L;
}

// [書き方, 説明, 動き]。<...> は値、[...] は省略できる値。動きは表示する行を返す(null = 設定を変えた)
const WLC_COMMANDS = [
  ['show sysinfo', 'WLC の概要', (c) => {
    const joined = [...refreshAir().joins.values()].filter((j) => j.ok && j.wlc === c.device).length;
    return [airLine('Product Name', 'NetSim WLC(AireOS 風のシミュレーション)'), airLine('System Name', c.device.name), airLine('IP Address', c.device.ports[0].ip || '0.0.0.0'), airLine('Number of WLANs', c.device.wlc.wlans.length), airLine('Number of Active APs', joined), airLine('Number of Active Clients', airNow.clients.filter((x) => x.wlc === c.device).length)];
  }],
  ['show interface summary', 'WLC のインターフェース(VLAN と IP)', (c) => ['', airLine('Number of Interfaces', c.device.wlc.interfaces.length + 1), '',
    ...airCols([26, 6, 10, 17], ['Interface Name', 'Port', 'Vlan Id', 'IP Address', 'Type'], ['management', '1', 'untagged', c.device.ports[0].ip || '0.0.0.0', 'Static'],
      ...c.device.wlc.interfaces.map((x) => [x.name, '1', x.vlan, '-', 'Dynamic']))]],
  ['show ap summary', '登録している AP の一覧', (c) => {
    const list = [...refreshAir().joins.values()].filter((j) => j.ok && j.wlc === c.device);
    const n = (ap) => airNow.clients.filter((x) => x.ap === ap).length;
    return ['', airLine('Number of APs', list.length), '', ...airCols([20, 20, 17, 14, 8], ['AP Name', 'Ethernet MAC', 'IP Address', 'Mode', 'Channel', 'Clients'],
      ...list.map((j) => [j.ap.name, j.ap.mac, j.ap.ports[0].ip, j.ap.ap.mode === 'local' ? 'Local' : 'FlexConnect', window.NetLogic.apChannel(state.devices, j.ap), n(j.ap)]))];
  }],
  ['show ap join stats summary all', 'AP が登録できたか・できない理由', () => {
    const list = [...refreshAir().joins.values()];
    return ['', airLine('Number of APs', list.length), '', ...airCols([20, 17, 13], ['AP Name', 'IP Address', 'Status', 'Detail'],
      ...list.map((j) => [j.ap.name, j.ap.ports[0].ip || '-', j.ok ? 'Joined' : 'Not Joined', j.message]))];
  }],
  ['show ap config general <AP名>', 'AP 1台の詳しい設定', (c, [name]) => {
    const ap = airFindAp(c, name);
    return [airLine('Cisco AP Name', ap.name), airLine('MAC Address', ap.mac), airLine('IP Address Configuration', ap.ipMode === 'dhcp' ? 'DHCP' : 'Static IP assigned'), airLine('IP Address', ap.ports[0].ip), airLine('Primary Cisco Switch IP Address', airJoin(ap).wlc.ports[0].ip), airLine('AP Mode', ap.ap.mode === 'local' ? 'Local' : 'FlexConnect'),
      ...(ap.ap.mode === 'local' ? [] : [airLine('Native ID', ap.ap.nativeVlan)]), airLine('Radio (802.11a)', ap.ap.radio ? 'UP' : 'DOWN')];
  }],
  ['show wlan summary', 'WLAN(SSID)の一覧', (c) => ['', airLine('Number of WLANs', c.device.wlc.wlans.length), '',
    ...airCols([9, 32, 10, 18], ['WLAN ID', 'WLAN Profile Name / SSID', 'Status', 'Interface Name', 'Security'],
      ...c.device.wlc.wlans.map((x) => [x.id, `${x.profile || x.ssid} / ${x.ssid}`, airYes(x.enabled), window.NetLogic.wlanIfaceName(c.device, x), airSecText(x)]))]],
  ['show wlan <番号>', 'WLAN 1つの詳しい設定', (c, [id]) => {
    const x = airFindWlan(c, id);
    const v = window.NetLogic.wlanVlan(c.device, x);
    return ['', airLine('WLAN Identifier', x.id), airLine('Profile Name', x.profile || x.ssid), airLine('Network Name (SSID)', x.ssid), airLine('Status', airYes(x.enabled)), airLine('Broadcast SSID', airYes(x.broadcast)), airLine('Interface', window.NetLogic.wlanIfaceName(c.device, x)), airLine('VLAN', v || 'untagged'), airLine('Security', airSecText(x)), airLine('PSK', x.security === 'open' ? '-' : x.psk ? '設定済み(****)' : '未設定'), airLine('FlexConnect Local Switching', airYes(x.flex))];
  }],
  ['show client summary', 'つながっている端末の一覧', (c) => {
    const list = refreshAir().clients.filter((x) => x.wlc === c.device);
    return ['', airLine('Number of Clients', list.length), '', ...airCols([20, 14, 12, 6, 17], ['MAC Address', 'AP Name', 'Status', 'WLAN', 'IP Address', '端末'],
      ...list.map((x) => [x.host.mac, x.ap.name, 'Associated', x.wlan.id, x.host.ports[0].ip || '-', x.host.name]))];
  }],
  ['show client detail <MAC>', '端末1台の詳しい状態', (c, [mac]) => {
    const x = refreshAir().clients.find((k) => k.wlc === c.device && k.host.mac === window.NetLogic.normalizeMac(mac));
    if (!x) throw new Error(`Client ${mac} not found.  (show client summary で MAC アドレスを確認)`);
    return [airLine('Client MAC Address', x.host.mac), airLine('AP Name', x.ap.name), airLine('Wireless LAN Id', x.wlan.id), airLine('Wireless LAN Network Name (SSID)', x.wlan.ssid), airLine('BSSID', window.NetLogic.apBssid(x.ap, x.wlan)), airLine('IP Address', x.host.ports[0].ip || '-'), airLine('Interface', window.NetLogic.wlanIfaceName(c.device, x.wlan)), airLine('VLAN', x.vlan || 'untagged'), airLine('Data Switching', x.flex ? 'Local(AP から直接)' : 'Central(WLC 経由)'), airLine('Client State', 'Associated'), airLine('Policy Manager State', x.host.ipMode === 'dhcp' && !(x.host.dhcpInfo && x.host.dhcpInfo.ok) ? 'DHCP_REQD' : 'RUN')];
  }],
  ['show cdp neighbors', '直接つながっている Cisco 機器', airCdp],
  ['show run-config commands', '今の設定をコマンドで表示', (c) => wlcConfigLines(c.device)],
  ['ping <IPアドレス>', 'management から疎通確認', (c, [ip]) => airPing(c, ip)],
  ['config interface address management <IP> <マスク> <GW>', '管理用 IP を設定', (c, [ip, mask, gw]) => {
    [ip, mask, gw].forEach(airIp);
    Object.assign(c.device.ports[0], { ip, mask });
    c.device.gateway = gw;
    return null;
  }],
  ['config interface create <名前> <VLAN>', 'WLAN をつなぐ VLAN を作る', (c, [name, vlan]) => {
    const v = airVlan(vlan);
    if (PATH_CHECKS.ifname(name)) throw new Error(PATH_CHECKS.ifname(name));
    if (c.device.wlc.interfaces.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw new Error(`Interface ${name} already exists.`);
    if (c.device.wlc.interfaces.some((x) => x.vlan === v)) throw new Error(`VLAN ${v} is already used by another interface.`);
    newAirInterface(c.device, name, v);
    return null;
  }],
  ['config interface vlan <名前> <VLAN>', 'インターフェースの VLAN を変える', (c, [name, vlan]) => {
    const x = airFindIf(c, name);
    if (x.id === 'mgmt') throw new Error('management は、このシミュレーターではタグなしのままです(スイッチの native VLAN で合わせます)');
    const v = airVlan(vlan);
    if (c.device.wlc.interfaces.some((k) => k !== x && k.vlan === v)) throw new Error(`VLAN ${v} is already used by another interface.`);
    x.vlan = v;
    return null;
  }],
  ['config interface delete <名前>', 'インターフェースを消す', (c, [name]) => {
    const x = airFindIf(c, name);
    if (x.id === 'mgmt') throw new Error('The management interface can not be deleted.');
    removeAirInterface(c.device, c.device.wlc.interfaces.indexOf(x));
    return null;
  }],
  ['config wlan create <番号> <プロファイル名> [SSID]', 'WLAN を作る(最初は無効)', (c, [id, profile, ssid]) => {
    const n = Number(id);
    if (!Number.isInteger(n) || n < 1 || n > 512) throw new Error(`WLAN Identifier is invalid: ${id}  (1〜512)`);
    if (c.device.wlc.wlans.some((x) => x.id === n)) throw new Error(`WLAN ${n} already exists.`);
    if (PATH_CHECKS.ssid(ssid || profile)) throw new Error(PATH_CHECKS.ssid(ssid || profile));
    newAirWlan(c.device, n, ssid || profile).profile = profile;
    return null;
  }],
  ['config wlan delete <番号>', 'WLAN を消す', (c, [id]) => {
    const x = airFindWlan(c, id);
    c.device.wlc.wlans = c.device.wlc.wlans.filter((k) => k !== x);
    return null;
  }],
  ...[['enable', true, '有効にする(電波を出す)'], ['disable', false, '無効にする']].map(([w, on, h]) => [`config wlan ${w} <番号|all>`, `WLAN を${h}`, (c, [id]) => {
    (id === 'all' ? c.device.wlc.wlans : [airFindWlan(c, id)]).forEach((x) => { x.enabled = on; });
    return null;
  }]),
  ['config wlan interface <番号> <名前>', 'WLAN をつなぐインターフェース(VLAN)を選ぶ', (c, [id, name]) => {
    airFindWlan(c, id).iface = String(airFindIf(c, name).id);
    return null;
  }],
  ['config wlan security wpa akm psk set-key ascii <PSK> <番号>', 'Wi-Fi のパスワード(PSK)を決める', (c, [psk, id]) => {
    if (PATH_CHECKS.wpa2pass(psk)) throw new Error('Invalid key length.  (8〜63文字で指定します)');
    airFindWlan(c, id).psk = psk;
    return null;
  }],
  ['config wlan security wpa wpa2 enable <番号>', 'WPA2 にする', (c, [id]) => { airFindWlan(c, id).security = 'wpa2'; return null; }],
  ['config wlan security wpa wpa3 enable <番号>', 'WPA3(SAE)にする', (c, [id]) => { airFindWlan(c, id).security = 'wpa3'; return null; }],
  ['config wlan security wpa disable <番号>', '暗号化なし(オープン)にする', (c, [id]) => { airFindWlan(c, id).security = 'open'; return null; }],
  ...[['enable', true], ['disable', false]].map(([w, on]) => [`config wlan broadcast-ssid ${w} <番号>`, `SSID を通知${on ? 'する' : 'しない'}`, (c, [id]) => { airFindWlan(c, id).broadcast = on; return null; }]),
  ...[['enable', true], ['disable', false]].map(([w, on]) => [`config wlan flexconnect local-switching <番号> ${w}`, on ? 'AP から直接 VLAN に出す' : '全部 WLC を通す', (c, [id]) => { airFindWlan(c, id).flex = on; return null; }]),
  ...['local', 'flexconnect'].map((m) => [`config ap mode ${m} <AP名>`, `AP を ${m} モードにする`, (c, [name]) => { airFindAp(c, name).ap.mode = m; return null; }]),
  ['config ap name <新しい名前> <AP名>', 'AP の名前を変える', (c, [name, old]) => { airFindAp(c, old).name = name; return null; }],
  ['config 802.11a channel ap <AP名> <チャネル>', 'AP のチャネルを決める(auto で自動)', (c, [name, ch]) => {
    const ap = airFindAp(c, name);
    if (ch !== 'auto' && ![36, 40, 44, 48, 100, 104, 108, 112].includes(Number(ch))) throw new Error(`Invalid channel: ${ch}  (36 40 44 48 100 104 108 112 か auto)`);
    ap.ap.channel = ch === 'auto' ? '0' : ch;
    return null;
  }],
  ['save config', '設定を保存', () => ['Configuration Saved!']],
];

const AP_COMMANDS = [
  ['show capwap client rcb', 'WLC への登録の状態', (c) => {
    const { device } = c;
    const j = (refreshAir(), airJoin(device));
    const L = [airLine('AdminState', 'ADMIN_ENABLED'), airLine('OperationState', j.ok ? 'UP' : 'DISCOVERY'), airLine('Name', device.name), airLine('SwVer', 'NetSim 1.0')];
    if (j.ok) L.push(airLine('MwarName', j.wlc.name), airLine('MwarHwIpAddr', j.wlc.ports[0].ip), airLine('Discovery', j.howText));
    else L.push(airLine('Reason', j.message));
    L.push(airLine('ApMode', device.ap.mode === 'local' ? 'Local' : 'FlexConnect'));
    return L;
  }],
  ['show ip interface brief', 'AP の IP アドレス', (c) => airCols([24, 17, 9, 24], ['Interface', 'IP-Address', 'Method', 'Status', 'Protocol'],
    ['GigabitEthernet0', c.device.ports[0].ip || 'unassigned', c.device.ipMode === 'dhcp' ? 'DHCP' : 'manual', ...(window.NetLogic.portStatus(state.devices, state.connections, c.device.id, c.device.ports[0].id) === 'up' ? ['up', 'up'] : ['down', 'down'])])],
  ['show dot11 wlan', '今出している SSID', (c) => {
    const nets = window.NetLogic.airNetworks(state.devices, state.connections).filter((n) => n.radios.some((r) => r.dev === c.device));
    return nets.length ? airCols([26, 22], ['SSID', 'BSSID', 'Channel'], ...nets.map((n) => { const r = n.radios.find((k) => k.dev === c.device); return [n.ssid, r.bssid, r.channel]; })) : ['(SSID を出していません。WLC に登録されていないか、有効な WLAN がありません)'];
  }],
  ['show cdp neighbors', '直接つながっている Cisco 機器', airCdp],
  ['ping <IPアドレス>', '疎通確認', (c, [ip]) => airPing(c, ip)],
  ['capwap ap ip address <IP> <マスク>', 'AP の IP を固定にする', (c, [ip, mask]) => {
    [ip, mask].forEach(airIp);
    if (c.device.ipMode === 'dhcp') c.device.gateway = '';
    c.device.ipMode = 'static';
    Object.assign(c.device.ports[0], { ip, mask });
    return null;
  }],
  ['capwap ap ip default-gateway <IP>', 'AP のデフォルトゲートウェイ', (c, [gw]) => {
    if (c.device.ipMode === 'dhcp') throw new Error('先に capwap ap ip address で固定 IP にします(DHCP のときは、DHCP サーバーが配ります)');
    c.device.gateway = airIp(gw);
    return null;
  }],
  ['capwap ap controller ip address <IP>', 'WLC の IP を直接教える', (c, [ip]) => { c.device.ap.wlcIp = airIp(ip); return null; }],
  ['clear capwap private-config', '固定の設定を消して、DHCP に戻す', (c) => { c.device.ap.wlcIp = ''; c.device.ipMode = 'dhcp'; return null; }],
];

/** 入力に合うコマンドを探す(IOS と同じく、途中まででもよい)。@returns { run, args } / { list: 候補 } */
function airMatch(commands, words, partial) {
  const found = [];
  commands.forEach((cmd) => {
    const parts = cmd[0].match(/<[^>]*>|\[[^\]]*\]|\S+/g);
    if (words.length > parts.length || (!partial && words.length < parts.filter((p) => p[0] !== '[').length)) return;
    const args = [];
    let exact = 0;
    const ok = words.every((w, i) => {
      if (parts[i][0] === '<' || parts[i][0] === '[') {
        args.push(w);
        return true;
      }
      const l = w.toLowerCase();
      if (parts[i] === l) exact += 1;
      return parts[i].startsWith(l);
    });
    if (ok) found.push({ cmd, args, exact });
  });
  if (partial) return found.map((f) => f.cmd);
  const best = Math.max(0, ...found.map((f) => f.exact));
  const top = found.filter((f) => f.exact === best);
  // 値の入る所に、ほかのコマンドの単語が来たとき(show wlan summary)は、単語のほうを優先する
  return top.length > 1 ? top.filter((f) => f.args.length === Math.min(...top.map((t) => t.args.length))) : top;
}

async function runAirCommand(device, raw) {
  const cs = getConsole(device);
  if (cs.busy) return;
  const line = raw.trim();
  cs.lines.push(`${airPrompt(device)}${line}`);
  if (!line) {
    paintConsole(device);
    return;
  }
  cs.history.push(line);
  cs.histIdx = cs.history.length;
  cs.busy = true;
  cs.stop = false;
  paintConsole(device);
  const commands = device.type === 'wlc' ? WLC_COMMANDS : AP_COMMANDS;
  try {
    const words = line.split(/\s+/);
    const help = words[0].toLowerCase() === 'help' || line.endsWith('?');
    if (help) {
      const typed = (words[0].toLowerCase() === 'help' ? words.slice(1) : line.slice(0, -1).split(/\s+/)).filter(Boolean);
      const list = airMatch(commands, typed, true);
      await say(device, ...(list.length ? ['使えるコマンド(単語は途中まででもOK。show ap sum など)', '', ...list.flatMap(([c, h]) => [`  ${c}`, `      ${h}`])] : ['(合うコマンドがありません)']));
    } else if (/^(cls|clear)$/i.test(line)) {
      cs.lines = [];
    } else if (/^(exit|logout|quit)$/i.test(line)) {
      if (dockDeviceId === device.id) closeDock();
    } else if (/^(en|enable)$/i.test(line) && device.type === 'ap') {
      // すでに特権モード
    } else {
      const m = airMatch(commands, words, false);
      if (m.length !== 1) {
        const near = airMatch(commands, words, true);
        await say(device, m.length > 1 ? '% コマンドを1つに決められません。もう少し長く入力します' : near.length ? 'HELP: 続きを入力します' : 'Incorrect usage.  Use the \'?\' or <TAB> key to list commands.',
          ...(m.length > 1 ? m.map((x) => x.cmd) : near).slice(0, 12).map(([c, h]) => `  ${c}  … ${h}`));
      } else {
        const out = await m[0].cmd[2]({ device }, m[0].args);
        if (out === null) {
          airApplied();
          log(`⌨ [${device.name}] ${line.replace(/(set-key ascii )\S+/i, '$1****')}`);
        } else await say(device, ...out);
      }
    }
  } catch (e) {
    await say(device, `% ${e.message}`);
  } finally {
    if (cs.lines.length) cs.lines.push('');
    cs.busy = false;
    cs.stop = false;
    paintConsole(device);
    focusConsole(device);
  }
}

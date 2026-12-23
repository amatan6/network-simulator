/*
 * console.js
 * PC/サーバーのコマンドプロンプト (Windows のコマンドを真似たシミュレーション)
 * ルーター/スイッチは同じ画面で IOS 風 CLI になる(コマンドの中身は js/ios.js)
 * 設定パネルの中と、画面下の大きいウィンドウ(ドック)のどちらにも出せる
 * app.js の state / log / animatePing / showPingResult / refreshDhcp などを使う
 */

const consoleState = {}; // 機器ID -> { lines, history, histIdx, busy, stop, seen } (保存はしない)
let dockDeviceId = null; // 大きいウィンドウで開いている機器

const QUICK_COMMANDS = [
  'ping 8.8.8.8',
  'tracert 8.8.8.8',
  'nslookup www.google.com',
  'ipconfig /all',
  'Test-NetConnection 8.8.8.8 -Port 443',
  'netsh wlan show interfaces',
  'arp -a',
  'ssh admin@192.168.1.1',
];

const HELP_LINES = [
  '使えるコマンド (大文字・小文字はどちらでもOK)',
  '',
  '  ping <IP|名前> [-n 回数] [-t]           疎通確認(IPv6 も可)。-t は止めるまで続ける(Ctrl+C か ■停止)',
  '  tracert <IP|名前>                       経由するルーターを順に表示',
  '  nslookup <名前> [DNSサーバー]           名前解決',
  '  ipconfig [/all | /release | /renew]     IPアドレスの確認・DHCPの解放/再取得',
  '  arp -a                                  IPアドレスとMACアドレスの対応表',
  '  ipconfig /renew6                        IPv6 アドレスの自動設定をやり直す(ルーターの RA をもらう)',
  '  netsh interface ipv6 show neighbors     IPv6 の近隣キャッシュ(ARP テーブルにあたる)',
  '  route print                             PCのルーティングテーブル',
  '  netsh wlan show interfaces              Wi-Fiの接続状態(SSID・チャネル・認証)',
  '  netsh wlan show networks [mode=bssid]   見えているWi-Fiの一覧',
  '  netsh lan show interfaces               有線の 802.1X 認証の結果(netsh lan reconnect で認証をやり直す)',
  '  Test-NetConnection <IP|名前> -Port <番号>   TCPのポートにつながるか(tnc でもOK)',
  '  ssh <ユーザー名>@<IP>                   ルーター/スイッチに SSH で入る(暗号化される。exit で戻る)',
  '  telnet <IP>                             ルーター/スイッチに telnet で入る(中身がそのまま流れる)',
  '  snmpwalk -v 2c -c <コミュニティ名> <IP> [項目]   機器の状態を SNMP で聞く(1つだけなら snmpget、書き換えは snmpset)',
  '  getmac / hostname / ver / cls / exit',
];

const COMMON_TCP_PORTS = { HTTP: 80, RDP: 3389, SMB: 445, WINRM: 5985 };

function hasConsole(device) {
  return Boolean(device) && (isHostDevice(device) || isIosDevice(device) || window.NetLogic.isAirDevice(device));
}

const vtyNow = new Map(); // 機器ID -> 今コマンドを実行しているリモートの画面(cs)。その間 getConsole はこれを返す

// 機器の画面(コンソール)。リモート(telnet / SSH)から実行中は、リモートの画面
function getConsole(device) {
  return vtyNow.get(device.id) || ownConsole(device);
}

// 窓に今出ている画面: リモートに入っていれば、その一番先 { dev, cs }
function consoleTop(device) {
  let top = { dev: device, cs: ownConsole(device) };
  while (top.cs.remote) top = { dev: top.cs.remote.target, cs: top.cs.remote.cs };
  return top;
}

// その画面が今の画面だということにして fn を実行する(入力欄の表示・補完など、すぐ終わるもの用)
function peekConsole(top, fn) {
  const prev = vtyNow.get(top.dev.id);
  if (top.cs.session) vtyNow.set(top.dev.id, top.cs);
  else vtyNow.delete(top.dev.id);
  try {
    return fn();
  } finally {
    if (prev) vtyNow.set(top.dev.id, prev);
    else vtyNow.delete(top.dev.id);
  }
}

// コマンドの実行用。同じ機器で別の画面のコマンドが動いていたら、終わるのを待つ
async function onConsole(top, fn) {
  const { id } = top.dev;
  while (vtyNow.has(id) || (top.cs.session && ownConsole(top.dev).busy)) await sleep(30);
  if (!top.cs.session) return fn();
  vtyNow.set(id, top.cs);
  try {
    return await fn();
  } finally {
    if (vtyNow.get(id) === top.cs) vtyNow.delete(id);
  }
}

// この機器の画面を出している窓の機器(リモートから実行中なら、つないだ側の PC など)
function consoleWindow(device) {
  const cs = vtyNow.get(device.id);
  return cs ? getDevice(cs.session.hostId) || device : device;
}

function consolePrompt(device) {
  if (window.NetLogic.isAirDevice(device)) return airPrompt(device);
  return isIosDevice(device) ? iosPrompt(device) : 'C:\\>';
}

function ownConsole(device) {
  if (!consoleState[device.id]) {
    consoleState[device.id] = {
      lines: isIosDevice(device)
        ? ['(IOS 風 CLI のシミュレーション)  ? でコマンド一覧 / Tab で補完 / enable → configure terminal で設定', '', 'Press RETURN to get started.', '']
        : window.NetLogic.isAirDevice(device)
          ? [`${device.type === 'wlc' ? 'WLC(AireOS 風)' : 'AP'} の CLI(シミュレーション)  help でコマンド一覧`, '']
          : ['コマンドプロンプト(シミュレーション)  help でコマンド一覧', ''],
      history: [],
      histIdx: 0,
      busy: false,
      stop: false,
      seen: new Set(),
    };
  }
  return consoleState[device.id];
}

// ---- 表示 ----

function consoleLineClass(t) {
  if (/^C:\\>|^\(Cisco Controller\) >/.test(t) || t === '^C') return 'c-prompt';
  if (/^[!.]+$/.test(t)) return t.includes('!') ? 'c-ok' : 'c-err';
  if (/^%[A-Z0-9]+-\d-/.test(t)) return 'c-sys';
  if (/^%|^ *\^$|Success rate is 0 percent|^Bad mask|^Translating "/.test(t)) return 'c-err';
  if (/Success rate is [1-9]|^\[OK\]$/.test(t)) return 'c-ok';
  if (/タイムアウト|失敗|エラー|見つかりません|見つけられません|認識されていません|解決できません|拒否|failed|: False|警告|切断されました|refused|timed out|denied|Host key verification|versions differ|接続されていません|Non-existent|使用していません|^Timeout: |^Error in packet|No Such /.test(t)) return 'c-err';
  if (/からの応答|: True|トレースを完了|権限のない回答|接続されました|^名前:|^Address:/.test(t)) return 'c-ok';
  return '';
}

function quickHtml(device) {
  const list = isIosDevice(device) ? IOS_QUICK[device.layer3 ? 'l3switch' : device.type] : AIR_QUICK[device.type] || QUICK_COMMANDS;
  const { snmpd } = device;
  const more = snmpd && snmpd.enabled && snmpd.targets.length ? [`snmpwalk -v 2c -c ${snmpd.community} ${snmpd.targets[0]} system`] : [];
  return [...more, ...list].map((c) => `<button class="cmd-quick-btn" data-cmd="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join('');
}

function consoleBodyHtml(device, docked) {
  const ios = isIosDevice(device);
  return `<div class="console${docked ? ' docked' : ''}" data-dev="${device.id}">
    <div class="cmd-bar">
      ${docked ? '' : '<button class="cmd-big" title="画面の下に大きく開く">⤢ 大きく開く</button>'}
      <button class="cmd-stop" title="実行中のコマンドを止める (Ctrl+C${ios ? ' / IOS は本来 Ctrl+Shift+6' : ''})">■ 停止</button>
      <button class="cmd-clear" title="画面をクリア (cls)">クリア</button>
    </div>
    <pre class="cmd-out"></pre>
    <div class="cmd-line"><span class="cmd-prompt">${escapeHtml(consolePrompt(device))}</span><input class="cmd-input" autocomplete="off" spellcheck="false" placeholder="${ios ? '? でコマンド一覧 / Tab で補完' : 'help でコマンド一覧'}"></div>
    <div class="cmd-quick" data-for="${device.id}">${quickHtml(device)}</div>
  </div>`;
}

// 設定パネルに出す部分 (大きいウィンドウで開いているときは案内だけ)
function renderConsole(device) {
  if (dockDeviceId === device.id) {
    return `<h4>コマンドプロンプト</h4>
      <p class="cfg-note">画面下の大きいウィンドウで開いています。</p>
      <button class="cmd-undock add-btn">⤡ パネルに戻す</button>`;
  }
  return `<h4>${consoleTitle(device)}</h4>${consoleBodyHtml(device, false)}`;
}

function paintConsole(device) {
  if (quietApply) return;
  paintWindow(consoleWindow(device));
}

function paintWindow(device) {
  const own = ownConsole(device);
  const top = consoleTop(device);
  const [prompt, ask] = peekConsole(top, () => [consolePrompt(top.dev), isIosDevice(top.dev) && iosState(top.dev).pending]);
  const secret = Boolean(ask) && (ask === 'enable' || Boolean(ask.secret));
  const html = own.lines.map((line) => {
    const t = typeof line === 'string' ? line : line.text;
    const c = typeof line === 'string' ? consoleLineClass(t) : line.cls;
    return c ? `<span class="${c}">${escapeHtml(t)}</span>` : escapeHtml(t);
  }).join('\n');
  document.querySelectorAll(`.console[data-dev="${device.id}"]`).forEach((el) => {
    const out = el.querySelector('.cmd-out');
    out.innerHTML = html;
    out.scrollTop = out.scrollHeight;
    el.querySelector('.cmd-prompt').textContent = prompt;
    el.querySelector('.cmd-input').type = secret ? 'password' : 'text';
    el.querySelector('.cmd-stop').disabled = !(own.busy || top.cs.busy);
    el.classList.toggle('busy', own.busy || top.cs.busy);
    const quick = el.querySelector('.cmd-quick');
    if (quick.dataset.for !== top.dev.id) { // リモートに入ったら、ボタンも相手の機器のものにする
      quick.dataset.for = top.dev.id;
      quick.innerHTML = quickHtml(top.dev);
    }
  });
}

function bindConsoleIn(root, device) {
  const el = root.querySelector(`.console[data-dev="${device.id}"]`);
  if (!el) return;
  const input = el.querySelector('.cmd-input');
  // 今出ている画面(リモートに入ると変わるので、そのつど調べる)
  const now = () => {
    const top = consoleTop(device);
    const ios = isIosDevice(top.dev);
    return { ...top, ios, top, ask: ios && peekConsole(top, () => iosState(top.dev).pending) };
  };
  // ? は打った瞬間にヘルプを出す(IOS と同じ。貼り付け・IME 入力でも効くよう input でも拾う)
  input.addEventListener('input', () => {
    const t = now();
    if (!t.ios || t.ask || !input.value.endsWith('?')) return;
    input.value = input.value.slice(0, -1);
    const text = input.value;
    onConsole(t.top, () => iosHelpKey(t.dev, text));
  });
  input.addEventListener('keydown', (e) => {
    const t = now();
    const { cs } = t;
    if (t.ios && e.key === 'Tab') {
      e.preventDefault();
      const v = t.ask ? null : peekConsole(t.top, () => iosComplete(t.dev, input.value));
      if (v) input.value = v;
      return;
    }
    if (t.ios && e.ctrlKey && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      input.value = '';
      peekConsole(t.top, () => iosCtrlZ(t.dev));
      return;
    }
    const ctrlC = (e.key === 'c' || e.key === 'C') && e.ctrlKey && input.selectionStart === input.selectionEnd;
    if (e.key === 'Enter') {
      if (cs.busy) return;
      const cmd = input.value;
      input.value = '';
      runCommand(device, cmd);
    } else if (ctrlC && cs.busy) {
      cs.stop = true;
      e.preventDefault();
    } else if (ctrlC && t.ask && cs.session) { // ログインの途中でやめる
      input.value = '';
      closeRemote(cs.session, 'exit');
      e.preventDefault();
    } else if (e.key === 'ArrowUp' && cs.history.length && !t.ask) {
      cs.histIdx = Math.max(0, cs.histIdx - 1);
      input.value = cs.history[cs.histIdx];
      e.preventDefault();
    } else if (e.key === 'ArrowDown' && cs.history.length && !t.ask) {
      cs.histIdx = Math.min(cs.history.length, cs.histIdx + 1);
      input.value = cs.history[cs.histIdx] || '';
      e.preventDefault();
    }
  });
  el.querySelector('.cmd-quick').addEventListener('click', (e) => {
    const btn = e.target.closest('.cmd-quick-btn');
    const t = now();
    if (!btn || t.cs.busy || t.ask) return;
    const { cmd } = btn.dataset;
    runCommand(device, t.ios ? peekConsole(t.top, () => iosQuickCommand(t.dev, cmd)) : cmd);
  });
  el.querySelector('.cmd-stop').addEventListener('click', () => { now().cs.stop = true; });
  el.querySelector('.cmd-clear').addEventListener('click', () => {
    ownConsole(device).lines.length = 0; // リモートの画面と同じ入れ物なので、入れ替えずに空にする
    paintWindow(device);
  });
  const big = el.querySelector('.cmd-big');
  if (big) big.addEventListener('click', () => openDock(device));
  paintWindow(device);
}

// app.js の bindConfigEvents から呼ばれる
function bindConsole(device) {
  bindConsoleIn(configContentEl, device);
  const undock = configContentEl.querySelector('.cmd-undock');
  if (undock) undock.addEventListener('click', closeDock);
}

function setConsoleInput(device, text) {
  document.querySelectorAll(`.console[data-dev="${consoleWindow(device).id}"] .cmd-input`).forEach((input) => {
    input.value = text;
  });
}

function focusConsole(target) {
  const device = consoleWindow(target);
  const dock = document.getElementById('console-dock');
  const scope = dockDeviceId === device.id ? dock : configContentEl;
  const input = scope && scope.querySelector(`.console[data-dev="${device.id}"] .cmd-input`);
  if (input) input.focus();
}

// ---- 大きいウィンドウ(ドック) ----

function consoleTitle(device) {
  if (window.NetLogic.isAirDevice(device)) return airConsoleTitle(device);
  return isIosDevice(device) ? 'CLI (IOS)' : 'コマンドプロンプト';
}

function dockTitle(device) {
  return `${device.name} - ${consoleTitle(device)}`;
}

function openDock(device) {
  dockDeviceId = device.id;
  const dock = document.getElementById('console-dock');
  document.getElementById('dock-body').innerHTML = consoleBodyHtml(device, true);
  document.getElementById('dock-title').textContent = dockTitle(device);
  dock.classList.remove('hidden');
  bindConsoleIn(dock, device);
  renderConfigPanel();
  focusConsole(device);
}

function closeDock() {
  dockDeviceId = null;
  document.getElementById('console-dock').classList.add('hidden');
  document.getElementById('dock-body').innerHTML = '';
  renderConfigPanel();
}

// app.js の render() から呼ばれる(機器の削除・名前変更に追従)
function updateDock() {
  if (!dockDeviceId) return;
  const device = getDevice(dockDeviceId);
  if (!hasConsole(device)) {
    closeDock();
    return;
  }
  document.getElementById('dock-title').textContent = dockTitle(device);
  paintWindow(device);
}

function initDock() {
  const dock = document.getElementById('console-dock');
  document.getElementById('dock-back').addEventListener('click', closeDock);
  document.getElementById('dock-close').addEventListener('click', closeDock);
  const handle = dock.querySelector('.dock-resize');
  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = dock.getBoundingClientRect().height;
    const onMove = (ev) => {
      const h = Math.min(window.innerHeight * 0.85, Math.max(140, startH + (startY - ev.clientY)));
      dock.style.height = `${h}px`;
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}

document.addEventListener('DOMContentLoaded', initDock);

// ---- 出力の補助 ----

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// 停止(Ctrl+C)されたら早めに抜ける sleep
async function waitOrStop(cs, ms) {
  if (quietApply) return false;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cs.stop) return true;
    await sleep(Math.min(100, end - Date.now()));
  }
  return cs.stop;
}

async function printLines(device, items) {
  const cs = getConsole(device);
  for (const it of items) {
    if (it.delay && (await waitOrStop(cs, it.delay))) return;
    cs.lines.push(it.text);
    if (cs.lines.length > 600) cs.lines.splice(0, cs.lines.length - 600);
    paintConsole(device);
  }
}

function say(device, ...texts) {
  return printLines(device, texts.map((text) => ({ text })));
}

function pingLineDelay(text) {
  const m = text.match(/時間 =(\d+)ms/);
  if (m) return Math.min(1500, Math.max(300, Number(m[1])));
  if (text.includes('時間 <1ms')) return 300;
  if (text.includes('タイムアウト') || text.includes('転送に失敗')) return 900;
  if (text.includes('到達できません')) return 700;
  return 0;
}

function pingStats(ip, sent, rtts) {
  const recv = rtts.length;
  const lost = sent - recv;
  const lines = [
    '',
    `${ip} の ping 統計:`,
    `    パケット数: 送信 = ${sent}、受信 = ${recv}、損失 = ${lost} (${sent ? Math.round((lost / sent) * 100) : 0}% の損失)、`,
  ];
  if (recv > 0) {
    const avg = Math.round(rtts.reduce((a, b) => a + b, 0) / recv);
    lines.push('ラウンド トリップの概算時間 (ミリ秒):', `    最小 = ${Math.min(...rtts)}ms、最大 = ${Math.max(...rtts)}ms、平均 = ${avg}ms`);
  }
  return lines;
}

// 全角文字を2文字分として数えて右寄せする(列をそろえるため)
function textWidth(s) {
  let w = 0;
  for (const ch of String(s)) w += /[\u0000-\u00ff\uff61-\uff9f]/.test(ch) ? 1 : 2;
  return w;
}

function padW(s, width) {
  return ' '.repeat(Math.max(1, width - textWidth(s))) + s;
}

function padEndW(s, width) {
  return s + ' '.repeat(Math.max(1, width - textWidth(s)));
}

function dashedMac(mac) {
  return String(mac).toLowerCase().replace(/:/g, '-');
}

function adapterName(device) {
  return device.conn === 'wifi' ? 'Wi-Fi' : 'イーサネット';
}

// 通信した相手を覚えておく(arp -a に出すため)
function markContact(device, ip) {
  if (isV6Text(ip)) {
    v6MarkContact(device, ip);
    return;
  }
  const cs = getConsole(device);
  const p = device.ports[0];
  if (window.NetLogic.sameSubnet(p.ip, p.mask, ip)) cs.seen.add(ip);
  else if (device.gateway) cs.seen.add(device.gateway);
}

// 名前ならDNSで引く。{ ok, ip, label, message }
function resolveTarget(device, target, allowV6) {
  if (isV6Text(target)) {
    const ip = window.NetLogic.canon6(target.split('%')[0]);
    if (allowV6) return { ok: true, ip, label: ip, byName: false, v6: true };
    log('💡 このコマンドの IPv6 は、このシミュレーターでは未対応です(ping と tracert は使えます)');
    return { ok: false, message: 'IPv6 は未対応です' };
  }
  if (window.NetLogic.isValidIp(target)) return { ok: true, ip: target, label: target, byName: false };
  const r = window.NetLogic.nslookup(state.devices, state.connections, device.id, target);
  if (!r.success) {
    log(`❌ ${device.name}: ${target} の名前解決に失敗 — ${r.message}`);
    simStart([{ type: 'dns', srcId: device.id, name: target }]);
    animatePing(r.devicePath, false);
    return { ok: false, message: r.message };
  }
  log(`🔎 名前解決: ${r.message}`);
  const dns = window.NetLogic.hostDnsServer(device);
  if (dns) markContact(device, dns);
  return { ok: true, ip: r.ip, label: `${target} [${r.ip}]`, byName: true };
}

// ---- 各コマンド ----

function ipconfigLines(device, all) {
  const p = device.ports[0];
  const wifi = device.conn === 'wifi';
  const lines = ['', 'Windows IP 構成', ''];
  if (all) {
    lines.push(`   ホスト名. . . . . . . . . . . . . . .: ${device.name}`, '');
  }
  lines.push(wifi ? 'Wireless LAN adapter Wi-Fi:' : 'イーサネット アダプター イーサネット:', '');
  const a = wifi ? window.NetLogic.wifiAssociate(state.devices, state.connections, device) : null;
  const linked = wifi ? a && a.ok : isPortConnected(device.id, p.id);
  if (!linked) {
    lines.push('   メディアの状態. . . . . . . . . . . .: メディアは接続されていません');
    return lines;
  }
  const dinfo = device.ipMode === 'dhcp' && device.dhcpInfo && device.dhcpInfo.ok ? device.dhcpInfo : null;
  lines.push(`   接続固有の DNS サフィックス . . . . .: ${(dinfo && dinfo.domain) || ''}`);
  if (all) {
    lines.push(`   説明. . . . . . . . . . . . . . . . .: ${wifi ? 'Wi-Fi アダプター' : 'イーサネット アダプター'}`);
    lines.push(`   物理アドレス. . . . . . . . . . . . .: ${dashedMac(device.mac).toUpperCase()}`);
    lines.push(`   DHCP 有効 . . . . . . . . . . . . . .: ${device.ipMode === 'dhcp' ? 'はい' : 'いいえ'}`);
  }
  const auto = device.ipMode === 'dhcp' && !(device.dhcpInfo && device.dhcpInfo.ok) && !device.dhcpReleased;
  const v6 = v6ConfigLines(device);
  lines.push(...v6.addr);
  lines.push(`   ${auto ? '自動構成 IPv4 アドレス. . . . . . . .' : 'IPv4 アドレス . . . . . . . . . . . .'}: ${p.ip || ''}`);
  lines.push(`   サブネット マスク . . . . . . . . . .: ${p.mask || ''}`);
  const gws = [...v6.gw, device.gateway].filter(Boolean);
  lines.push(`   デフォルト ゲートウェイ . . . . . . .: ${gws[0] || ''}`, ...gws.slice(1).map((g) => `${' '.repeat(42)}${g}`));
  if (all) {
    if (device.ipMode === 'dhcp' && device.dhcpInfo && device.dhcpInfo.ok) {
      lines.push(`   DHCP サーバー . . . . . . . . . . . .: ${device.dhcpInfo.serverIp || device.gateway}`);
    }
    lines.push(`   DNS サーバー. . . . . . . . . . . . .: ${window.NetLogic.hostDnsServer(device) || ''}`);
  }
  return lines;
}

function refreshAfterDhcpChange() {
  renderDevices();
  renderCables();
  renderConfigPanel();
  autoSave();
}

async function cmdIpconfig(device, args) {
  const opt = (args[0] || '').toLowerCase();
  refreshDhcp();
  if (opt === '/renew6') {
    await cmdRenew6(device);
    return;
  }
  if (opt === '/release' || opt === '/renew') {
    if (device.ipMode !== 'dhcp') {
      await say(device, '', `アダプター ${adapterName(device)} で操作を実行中にエラーが発生しました: このアダプターでは DHCP が有効になっていません。`);
      return;
    }
    if (opt === '/release') {
      device.dhcpReleased = true;
      refreshAfterDhcpChange();
      log(`${device.name}: ipconfig /release — DHCPで借りていたIPアドレスを返しました(DHCP Release)`);
      await printLines(device, ipconfigLines(device, false).map((text, i) => ({ text, delay: i === 0 ? 400 : 0 })));
      return;
    }
    device.dhcpReleased = false;
    refreshDhcp();
    const info = device.dhcpInfo || {};
    refreshAfterDhcpChange();
    simStart([{ type: 'dhcp', srcId: device.id }]);
    if (info.ok) {
      log(`${device.name}: ipconfig /renew — ${info.server} から Discover→Offer→Request→Ack で ${device.ports[0].ip} を取得${info.relay ? `(${info.relay} がリレー)` : ""}${(info.others || []).length ? `。${info.others.join('・')} からも Offer が来たが、先に届いたほうを使う` : ''}`);
      await printLines(device, ipconfigLines(device, false).map((text, i) => ({ text, delay: i === 0 ? 1200 : 0 })));
    } else {
      log(`❌ ${device.name}: ipconfig /renew 失敗 — ${info.message || ''}`);
      await printLines(device, [
        { text: '', delay: 2500 },
        { text: `アダプター ${adapterName(device)} の更新中にエラーが発生しました: DHCP サーバーに接続中にエラーが発生しました。要求がタイムアウトしました。` },
        ...ipconfigLines(device, false).map((text) => ({ text })),
      ]);
    }
    return;
  }
  await say(device, ...ipconfigLines(device, opt === '/all'));
}

async function cmdPing(device, args) {
  const cs = getConsole(device);
  let count = 4;
  let forever = false;
  let target = '';
  for (let i = 0; i < args.length; i++) {
    const a = args[i].toLowerCase();
    if (a === '-n' || a === '/n') count = Math.min(100, Math.max(1, Number(args[++i]) || 4));
    else if (a === '-t' || a === '/t') forever = true;
    else if (!a.startsWith('-') && !a.startsWith('/')) target = args[i];
  }
  if (!target) {
    await say(device, '使い方: ping <IPアドレス|ホスト名> [-n 回数] [-t]');
    return;
  }
  refreshDhcp();
  const t = resolveTarget(device, target, true);
  if (!t.ok) {
    await printLines(device, [{ text: `ping 要求ではホスト ${target} が見つかりませんでした。ホスト名を確認してもう一度実行してください。`, delay: 800 }]);
    return;
  }
  markContact(device, t.ip);
  await say(device, '', `${t.label} に ping を送信しています 32 バイトのデータ:`);
  log(`📡 ${device.name} → ping ${t.label}${forever ? ' -t (止めるまで続けます)' : ''}`);

  const rtts = [];
  let sent = 0;
  let prevOk = null;
  for (let i = 0; forever || i < count; i++) {
    if (cs.stop) break;
    refreshDhcp();
    const r = t.v6 ? window.NetLogic.ping6(state.devices, state.connections, device.id, t.ip) : window.NetLogic.pingIp(state.devices, state.connections, device.id, t.ip, 1);
    if (i === 0) simStart([...(t.byName ? [{ type: 'dns', srcId: device.id, name: target }] : []), { type: t.v6 ? 'icmp6' : 'icmp', srcId: device.id, dstIp: t.ip }]);
    if (prevOk !== r.success) showPingResult(r); // 結果が変わったときだけログに出す
    else animatePing(r.devicePath, r.success);
    prevOk = r.success;
    const line = r.lines[1];
    if (await waitOrStop(cs, pingLineDelay(line))) break;
    sent++;
    const m = line.match(/時間 [=<](\d+)ms/);
    if (r.success && m) rtts.push(Number(m[1]));
    cs.lines.push(line);
    paintConsole(device);
    if (forever && r.success && (await waitOrStop(cs, 700))) break;
  }
  const stats = pingStats(t.ip, sent, rtts);
  if (cs.stop) stats.push('Control-C', '^C');
  await say(device, ...stats);
}

function fmtHopTime(rtt) {
  if (rtt <= 1) return '<1 ms'.padStart(7);
  const v = Math.max(2, Math.round(rtt + Math.random() * 60 - 20));
  return `${v} ms`.padStart(7);
}

async function cmdTracert(device, args) {
  const cs = getConsole(device);
  const target = args.find((a) => !a.startsWith('-') && !a.startsWith('/'));
  if (!target) {
    await say(device, '使い方: tracert <IPアドレス|ホスト名>');
    return;
  }
  refreshDhcp();
  const t = resolveTarget(device, target, true);
  if (!t.ok) {
    await printLines(device, [{ text: `ターゲット システム名 ${target} を解決できません。`, delay: 800 }]);
    return;
  }
  markContact(device, t.ip);
  const tr = window.NetLogic[t.v6 ? 'traceRoute6' : 'traceRoute'](state.devices, state.connections, device.id, t.ip);
  await say(device, '', `${t.label} へのルートをトレースしています`, '経由するホップ数は最大 30 です:', '');
  if (tr.problem) {
    log(`❌ tracert: ${tr.message}`);
    await say(device, '転送に失敗しました。一般エラーです。');
    return;
  }
  log(`🧭 ${device.name} → tracert ${t.label}: ${tr.hops.map((h) => `${h.name}(${h.ip})`).join(' → ') || '(1ホップ目から応答なし)'}`);
  if (!tr.success) log(`❌ ${tr.message}`);
  animatePing(tr.devicePath, tr.success, true);

  let n = 0;
  for (const h of tr.hops) {
    n++;
    if (await waitOrStop(cs, Math.min(2000, Math.max(350, h.rtt * 3)))) break;
    const name = h.dst && t.byName ? t.label : h.ip;
    cs.lines.push(`  ${String(n).padStart(2)}  ${fmtHopTime(h.rtt)}  ${fmtHopTime(h.rtt)}  ${fmtHopTime(h.rtt)}  ${name}`);
    paintConsole(device);
  }
  if (!tr.success && !cs.stop) {
    for (let k = 0; k < 3; k++) {
      n++;
      if (await waitOrStop(cs, 1200)) break;
      cs.lines.push(`  ${String(n).padStart(2)}      *        *        *     要求がタイムアウトしました。`);
      paintConsole(device);
    }
    if (!cs.stop) cs.lines.push('  (この先も 30 ホップまでタイムアウトが続くため省略)');
  }
  await say(device, '', cs.stop ? '^C' : 'トレースを完了しました。');
}

async function cmdNslookup(device, args) {
  const name = args[0];
  if (!name) {
    await say(device, '使い方: nslookup <ホスト名> [DNSサーバー]');
    return;
  }
  refreshDhcp();
  const r = window.NetLogic.nslookup(state.devices, state.connections, device.id, name, args[1]);
  simStart([{ type: 'dns', srcId: device.id, name, server: args[1] }]);
  log(`${r.success ? '✅' : '❌'} nslookup ${name}: ${r.message}`);
  animatePing(r.devicePath, r.success);
  const dns = args[1] || window.NetLogic.hostDnsServer(device);
  if (window.NetLogic.isValidIp(dns)) markContact(device, dns);
  await printLines(device, r.lines.map((t, i) => ({ text: t, delay: i === 0 ? 700 : 0 })));
}

async function cmdArp(device, args) {
  if (!args.some((a) => /^[-/][ag]$/i.test(a))) {
    await say(device, '使い方: arp -a');
    return;
  }
  refreshDhcp();
  const p = device.ports[0];
  const N = window.NetLogic;
  if (!N.isValidIp(p.ip) || p.ip === '0.0.0.0' || !N.isValidIp(p.mask)) {
    await say(device, 'ARP エントリが見つかりませんでした。');
    return;
  }
  const cs = getConsole(device);
  const neighbors = N.arpNeighbors(state.devices, state.connections, device.id)
    .filter((x) => x.isGateway || cs.seen.has(x.ip));
  const bcast = N.intToIp((N.ipToInt(p.ip) & N.ipToInt(p.mask)) | (~N.ipToInt(p.mask) >>> 0));
  const row = (ip, mac, type) => `  ${padEndW(ip, 25)}${padEndW(mac, 22)}${type}`;
  const lines = ['', `インターフェイス: ${p.ip} --- 0x5`, row('インターネット アドレス', '物理アドレス', '種類')];
  neighbors.forEach((x) => lines.push(row(x.ip, dashedMac(x.mac), '動的')));
  lines.push(row(bcast, 'ff-ff-ff-ff-ff-ff', '静的'));
  lines.push(row('224.0.0.22', '01-00-5e-00-00-16', '静的'));
  lines.push(row('224.0.0.251', '01-00-5e-00-00-fb', '静的'));
  lines.push(row('255.255.255.255', 'ff-ff-ff-ff-ff-ff', '静的'));
  if (neighbors.length === 0) lines.push('', '  ※ まだ誰とも通信していないので「動的」のエントリがありません(ping 等をすると増えます)');
  const fakes = neighbors.filter((x) => x.fake);
  if (fakes.length) lines.push('', `  ※ ${fakes.map((x) => x.ip).join(', ')} の MAC は、${[...new Set(fakes.map((x) => x.fake))].join(', ')} のものです(なりすまし)。実機では何も出ないので、同じ MAC が2つの IP に付いていないかで見分けます`);
  await say(device, ...lines);
}

async function cmdRoute(device, args) {
  const sub = (args[0] || '').toLowerCase();
  if (sub !== 'print') {
    await say(device, '使い方: route print');
    return;
  }
  refreshDhcp();
  const N = window.NetLogic;
  const p = device.ports[0];
  const sep = '='.repeat(75);
  const col = (a, b, c, d, e) => `${padW(a, 17)}${padW(b, 17)}${padW(c, 17)}${padW(d, 16)}${padW(String(e), 11)}`;
  const lines = [
    sep,
    'インターフェイス一覧',
    `  5...${dashedMac(device.mac).replace(/-/g, ' ')} ......${device.conn === 'wifi' ? 'Wi-Fi アダプター' : 'イーサネット アダプター'}`,
    '  1...........................Software Loopback Interface 1',
    sep,
    '',
    'IPv4 ルート テーブル',
    sep,
    'アクティブ ルート:',
    col('ネットワーク宛先', 'ネットマスク', 'ゲートウェイ', 'インターフェイス', 'メトリック'),
  ];
  const valid = N.isValidIp(p.ip) && p.ip !== '0.0.0.0' && N.isValidIp(p.mask);
  if (valid && N.isValidIp(device.gateway)) lines.push(col('0.0.0.0', '0.0.0.0', device.gateway, p.ip, 25));
  lines.push(col('127.0.0.0', '255.0.0.0', 'リンク上', '127.0.0.1', 331));
  lines.push(col('127.0.0.1', '255.255.255.255', 'リンク上', '127.0.0.1', 331));
  if (valid) {
    const net = N.intToIp(N.ipToInt(p.ip) & N.ipToInt(p.mask));
    const bcast = N.intToIp((N.ipToInt(p.ip) & N.ipToInt(p.mask)) | (~N.ipToInt(p.mask) >>> 0));
    lines.push(col(net, p.mask, 'リンク上', p.ip, 281));
    lines.push(col(p.ip, '255.255.255.255', 'リンク上', p.ip, 281));
    lines.push(col(bcast, '255.255.255.255', 'リンク上', p.ip, 281));
  }
  lines.push(sep);
  if (!valid || !N.isValidIp(device.gateway)) {
    lines.push('', '※ IPv4 のデフォルトゲートウェイが無いので、別のセグメントへは送れません(0.0.0.0 のルートがありません)');
  }
  lines.push(...v6RouteLines(device));
  await say(device, ...lines);
}

function wifiAuthLabel(net) {
  return { wpa2: ['WPA2-パーソナル', 'CCMP'], wpa3: ['WPA3-パーソナル', 'CCMP'] }[net.security] || ['オープン', 'なし'];
}

async function cmdNetsh(device, args) {
  const a = args.map((x) => x.toLowerCase());
  if (['interface', 'int'].includes(a[0]) && a[1] === 'ipv6' && a[2] === 'show' && /^neighbo/.test(a[3] || '')) {
    await cmdV6Neighbors(device);
    return;
  }
  if (a[0] === 'lan') {
    await cmdNetshLan(device, a);
    return;
  }
  if (a[0] !== 'wlan' || a[1] !== 'show' || !['interfaces', 'interface', 'networks', 'network'].includes(a[2])) {
    await say(device, '使い方: netsh wlan show interfaces  /  netsh wlan show networks [mode=bssid]  /  netsh lan show interfaces  /  netsh lan reconnect  /  netsh interface ipv6 show neighbors');
    return;
  }
  const N = window.NetLogic;
  if (a[2].startsWith('network')) {
    const bssid = a.includes('mode=bssid');
    const nets = N.airNetworks(state.devices, state.connections);
    const lines = ['', 'インターフェイス名 : Wi-Fi', `現在 ${nets.length} 個のネットワークが見えています。`];
    nets.forEach((x, i) => {
      const [auth, enc] = wifiAuthLabel(x);
      lines.push('', `SSID ${i + 1} : ${x.broadcast ? x.ssid : ''}`);
      lines.push('    ネットワークの種類      : インフラストラクチャ', `    認証                    : ${auth}`, `    暗号化                  : ${enc}`);
      if (bssid) {
        x.radios.forEach((r, k) => {
          lines.push(`    BSSID ${k + 1}                 : ${r.bssid}`);
          lines.push(`         シグナル           : ${x.from === 'ap' ? N.airSignal(r.dev, device) : 88}%`, `         無線の種類         : ${x.from === 'ap' ? '802.11ac' : '802.11n'}`, '         バンド             : 5 GHz');
          lines.push(`         チャネル           : ${r.channel}`);
        });
      }
    });
    if (nets.some((x) => !x.broadcast)) lines.push('', '※ SSIDが空欄のものは「SSIDを通知しない(ステルス)」設定です。接続するにはSSIDを手入力します');
    if (bssid && nets.some((x) => x.radios.length > 1)) lines.push('', '※ 同じ SSID に BSSID が複数あるのは、AP が複数あるからです(図の上で近い AP につながります)');
    await say(device, ...lines);
    return;
  }
  if (device.conn !== 'wifi') {
    await say(device, '', '※ この機器はWi-Fiを使用していません(接続方法が「有線」)。設定パネルで Wi-Fi に切り替えられます');
    return;
  }
  const assoc = N.wifiAssociate(state.devices, state.connections, device);
  const lines = ['', 'システムに 1 インターフェイスがあります:', ''];
  lines.push('    名前                   : Wi-Fi', '    説明                   : Wi-Fi アダプター');
  lines.push(`    物理アドレス           : ${device.mac}`);
  if (!assoc || !assoc.ok) {
    lines.push('    状態                   : 切断されました');
    if (assoc) lines.push(`    (理由: ${assoc.message})`);
    await say(device, ...lines);
    return;
  }
  // つながっている電波(WS3 か AP)
  const air = N.airNetworks(state.devices, state.connections).find((x) => x.ssid === (assoc.ap ? assoc.wlan.ssid : assoc.ws3.ws3.wifi.ssid) && x.radios.some((r) => r.dev === (assoc.ap || assoc.ws3)));
  const radio = air.radios.find((r) => r.dev === (assoc.ap || assoc.ws3));
  const [auth, enc] = wifiAuthLabel(air);
  const signal = assoc.ap ? N.airSignal(assoc.ap, device) : 88;
  const speed = assoc.ap ? 867 : assoc.ws3.ws3.wifi.width === '40' ? 150 : 72;
  lines.push(
    '    状態                   : 接続されました',
    `    SSID                   : ${air.ssid}`,
    `    BSSID                  : ${radio.bssid}`,
    '    ネットワークの種類     : インフラストラクチャ',
    `    無線の種類             : ${assoc.ap ? '802.11ac' : '802.11n'}`,
    `    認証                   : ${auth}`,
    `    暗号                   : ${enc}`,
    '    接続モード             : プロファイル',
    '    バンド                 : 5 GHz',
    `    チャネル               : ${radio.channel}${assoc.ws3 && assoc.ws3.ws3.wifi.channel === '0' ? ' (WS3側は「自動」)' : ''}`,
    `    受信速度 (Mbps)        : ${speed}`,
    `    送信速度 (Mbps)        : ${speed}`,
    `    シグナル               : ${signal}%`,
    `    プロファイル           : ${air.ssid}`,
    ...(assoc.ap ? ['', `※ つながっている AP は ${assoc.ap.name}(${assoc.wlc.name} が管理)`] : []),
  );
  await say(device, ...lines);
}

async function cmdTestNetConnection(device, args) {
  let target = '';
  let port = 0;
  for (let i = 0; i < args.length; i++) {
    const a = args[i].toLowerCase();
    if (a === '-port' || a === '-p') port = Number(args[++i]) || 0;
    else if (a === '-commontcpport') port = COMMON_TCP_PORTS[(args[++i] || '').toUpperCase()] || 0;
    else if (a === '-computername') target = args[++i] || '';
    else if (a.startsWith('-')) { /* -InformationLevel など他のオプションは無視 */ }
    else if (!target) target = args[i];
  }
  if (!target) {
    await say(device, '使い方: Test-NetConnection <IPアドレス|ホスト名> -Port <番号>   (例: tnc 8.8.8.8 -Port 443)');
    return;
  }
  if (port && (port < 1 || port > 65535)) {
    await say(device, 'ポート番号は 1〜65535 で指定してください');
    return;
  }
  refreshDhcp();
  const t = resolveTarget(device, target);
  if (!t.ok) {
    await printLines(device, [{ text: `警告: Name resolution of ${target} failed`, delay: 800 }]);
    return;
  }
  markContact(device, t.ip);
  const head = [`ComputerName     : ${target}`, `RemoteAddress    : ${t.ip}`];
  const src = `SourceAddress    : ${device.ports[0].ip}`;
  const ifname = `InterfaceAlias   : ${adapterName(device)}`;

  if (!port) {
    const r = window.NetLogic.pingIp(state.devices, state.connections, device.id, t.ip, 1);
    simStart([{ type: 'icmp', srcId: device.id, dstIp: t.ip }]);
    showPingResult(r);
    const m = r.lines[1].match(/時間 [=<](\d+)ms/);
    const lines = [];
    if (!r.success) lines.push(`警告: Ping to ${t.ip} failed with status: TimedOut`, '');
    lines.push(...head, ifname, src, `PingSucceeded    : ${r.success ? 'True' : 'False'}`);
    if (r.success && m) lines.push(`PingReplyDetails (RTT) : ${m[1]} ms`);
    await printLines(device, lines.map((text, i) => ({ text, delay: i === 0 ? 900 : 0 })));
    return;
  }

  const r = window.NetLogic.tcpTest(state.devices, state.connections, device.id, t.ip, port);
  simStart([{ type: 'tcp', srcId: device.id, dstIp: t.ip, port }]);
  log(`${r.success ? '✅' : '❌'} TCP/${port} 接続確認 ${t.label}: ${r.message}`);
  animatePing(r.devicePath, r.success);
  const lines = [];
  if (!r.success) {
    lines.push(`警告: TCP connect to (${t.ip} : ${port}) failed`);
    if (!r.pingOk) lines.push(`警告: Ping to ${t.ip} failed with status: TimedOut`);
    lines.push('');
  }
  lines.push(...head, `RemotePort       : ${port}`, ifname, src);
  if (!r.success) lines.push(`PingSucceeded    : ${r.pingOk ? 'True' : 'False'}`);
  lines.push(`TcpTestSucceeded : ${r.success ? 'True' : 'False'}`);
  await printLines(device, lines.map((text, i) => ({ text, delay: i === 0 ? (r.success ? 900 : 2000) : 0 })));
}

async function cmdGetmac(device) {
  const linked = device.conn === 'wifi'
    ? (window.NetLogic.wifiAssociate(state.devices, state.connections, device) || {}).ok
    : isPortConnected(device.id, device.ports[0].id);
  await say(
    device,
    '',
    '物理アドレス        トランスポート名',
    '=================== ==========================================================',
    `${dashedMac(device.mac).toUpperCase().padEnd(20)}${linked ? `\\Device\\Tcpip_{${adapterName(device)}}` : 'メディアは接続されていません'}`,
  );
}

async function runCommand(device, raw) {
  if (ownConsole(device).remote) { // telnet / SSH で、ほかの機器に入っている
    await runRemote(device, raw); // js/login-ui.js
    return;
  }
  if (isIosDevice(device)) {
    await onConsole({ dev: device, cs: ownConsole(device) }, () => runIosCommand(device, raw));
    return;
  }
  if (window.NetLogic.isAirDevice(device)) {
    await runAirCommand(device, raw);
    return;
  }
  const cs = getConsole(device);
  if (cs.busy) return;
  const line = raw.trim();
  cs.lines.push(`C:\\>${line}`);
  if (!line) {
    paintConsole(device);
    return;
  }
  cs.history.push(line);
  cs.histIdx = cs.history.length;
  const [cmd, ...args] = line.split(/\s+/);
  cs.busy = true;
  cs.stop = false;
  paintConsole(device);
  try {
    switch (cmd.toLowerCase()) {
      case 'help':
      case '?':
        await say(device, ...HELP_LINES);
        break;
      case 'cls':
        cs.lines.length = 0;
        break;
      case 'ipconfig':
        await cmdIpconfig(device, args);
        break;
      case 'ping':
        await cmdPing(device, args);
        break;
      case 'tracert':
      case 'traceroute':
        await cmdTracert(device, args);
        break;
      case 'nslookup':
        await cmdNslookup(device, args);
        break;
      case 'arp':
        await cmdArp(device, args);
        break;
      case 'route':
        await cmdRoute(device, args);
        break;
      case 'netstat':
        if (args.some((a) => a.toLowerCase() === '-r')) await cmdRoute(device, ['print']);
        else await say(device, '使い方: netstat -r');
        break;
      case 'netsh':
        await cmdNetsh(device, args);
        break;
      case 'test-netconnection':
      case 'tnc':
        await cmdTestNetConnection(device, args);
        break;
      case 'ssh':
      case 'telnet':
        await cmdRemote(device, cmd.toLowerCase(), args); // js/login-ui.js
        break;
      case 'snmpget':
      case 'snmpwalk':
      case 'snmpset':
        await cmdSnmp(device, cmd.toLowerCase(), args); // js/snmp-ui.js
        break;
      case 'getmac':
        await cmdGetmac(device);
        break;
      case 'hostname':
        await say(device, device.name);
        break;
      case 'ver':
        await say(device, '', 'NetSim コマンドプロンプト [Version 1.2] (Windows のコマンドを真似たシミュレーション)');
        break;
      case 'exit':
        if (dockDeviceId === device.id) closeDock();
        break;
      default:
        await say(
          device,
          `'${cmd}' は、内部コマンドまたは外部コマンド、`,
          '操作可能なプログラムまたはバッチ ファイルとして認識されていません。(help でコマンド一覧)',
        );
    }
  } finally {
    if (cs.lines.length && !cs.remote) cs.lines.push('');
    cs.busy = false;
    cs.stop = false;
    paintConsole(device);
    focusConsole(device);
  }
}

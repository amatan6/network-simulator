/*
 * network.js
 * IPアドレス計算・VLANを考慮したL2到達性チェック・ping/nslookupの簡易ロジック
 * DOM操作には一切関与しない純粋ロジック層
 *
 * L2の考え方: フレームは「線上のタグ」(null=タグなし / 数値=802.1Qタグ)を持って流れる。
 * スイッチは受信ポートの設定で内部VLANを決め、同じVLANを送出できるポートへだけ転送する。
 *
 * WS3(衛星端末)の考え方: LAN/Wi-FiにDHCPでアドレスを配るルーター。
 * 宛先が手元のネットワークに無ければ NAT して アンテナ → 衛星 → インターネット へ出す。
 */

// ---- IPアドレスのユーティリティ ----

function isValidIp(ip) {
  if (typeof ip !== 'string') return false;
  const m = ip.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  return m.slice(1, 5).every((part) => {
    const n = Number(part);
    return n >= 0 && n <= 255;
  });
}

function ipToInt(ip) {
  const parts = ip.trim().split('.').map(Number);
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function intToIp(n) {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

function sameSubnet(ipA, mask, ipB) {
  if (!isValidIp(ipA) || !isValidIp(mask) || !isValidIp(ipB)) return false;
  const m = ipToInt(mask);
  return (ipToInt(ipA) & m) === (ipToInt(ipB) & m);
}

function ipInNetwork(ip, network, mask) {
  if (!isValidIp(ip) || !isValidIp(network) || !isValidIp(mask)) return false;
  const m = ipToInt(mask);
  return (ipToInt(ip) & m) === (ipToInt(network) & m);
}

function maskLength(mask) {
  let n = ipToInt(mask);
  let len = 0;
  while (n) {
    len += n & 1;
    n >>>= 1;
  }
  return len;
}

// ---- VLANのユーティリティ ----

// "all" / "10,20,30-40" を解釈する。不正なら null
function parseVlanList(text) {
  const s = String(text == null ? '' : text).trim().toLowerCase();
  if (s === '' || s === 'all') return 'all';
  const set = new Set();
  for (const part of s.split(',')) {
    const t = part.trim();
    if (!t) continue;
    const m = t.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b > 4094 || a > b) return null;
    for (let v = a; v <= b; v++) set.add(v);
  }
  return set;
}

// ---- 機器データの初期値 ----

// 機器IDから決まる、ローカル管理アドレスのMAC (02:00:xx:xx:xx:xx)
function macFromId(id) {
  let h = 2166136261;
  for (const c of String(id)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  const bytes = [2, 0, h >>> 24, (h >>> 16) & 255, (h >>> 8) & 255, h & 255];
  return bytes.map((b) => b.toString(16).padStart(2, '0')).join(':');
}

function normalizeMac(mac) {
  return String(mac || '').trim().toLowerCase().replace(/-/g, ':');
}

// WS3の初期値 (IPアドレス設定はWS3設定ツールの初期値に合わせている。SSID/パスワードはサンプル)
function defaultWs3() {
  return {
    sim: true,
    satellite: true,
    apn: 'moperaU',
    autoConnect: true,
    apnConnected: false,
    lan: { ip: '192.168.0.1', mask: '255.255.255.0', dhcpStart: '192.168.0.50', dhcpEnd: '192.168.0.60' },
    wlan: { ip: '192.168.2.1', mask: '255.255.255.0', dhcpStart: '192.168.2.50', dhcpEnd: '192.168.2.60' },
    dns: { primary: '', secondary: '' },
    wifi: { enabled: true, width: '20', channel: '0', ssid: 'WS3-SAMPLE', security: 'wpa2', password: 'sample-pass1', broadcast: true },
    firewall: { enabled: false, rules: [] },
    macFilter: { mode: 'off', list: [] },
  };
}

function defaultInternet() {
  return {
    // ports: TCPで待ち受けているポート(Test-NetConnection 用)
    hosts: [
      { ip: '8.8.8.8', name: 'dns.google', dns: true, ports: '53,443,853' },
      { ip: '8.8.4.4', name: 'dns.google', dns: true, ports: '53,443,853' },
      { ip: '1.1.1.1', name: 'one.one.one.one', dns: true, ports: '53,443,853' },
      { ip: '142.250.196.100', name: 'www.google.com', dns: false, ports: '80,443' },
      { ip: '203.138.75.4', name: 'www.docomo.ne.jp', dns: false, ports: '80,443' },
    ],
    records: [
      { name: 'dns.google', ip: '8.8.8.8' },
      { name: 'www.google.com', ip: '142.250.196.100' },
      { name: 'www.docomo.ne.jp', ip: '203.138.75.4' },
    ],
  };
}

// 保存データに足りない項目を補う(古いデータとの互換用)
function normalizeDevice(device) {
  if (device.type === 'switch') {
    if (!Array.isArray(device.vlans)) device.vlans = [];
    if (!device.vlans.some((v) => v.id === 1)) device.vlans.unshift({ id: 1, name: 'default' });
    device.ports.forEach((p) => {
      if (p.mode !== 'trunk') p.mode = 'access';
      if (!Number.isInteger(p.accessVlan)) p.accessVlan = 1;
      if (typeof p.allowedVlans !== 'string') p.allowedVlans = 'all';
      if (!Number.isInteger(p.nativeVlan)) p.nativeVlan = 1;
    });
    device.ports.forEach((p) => { if (p.psec) p.psec = psecOf(p); });
    if (!device.mirror) device.mirror = { destinationPort: null, sourcePorts: [] };
    // STP(PVST+): mode = pvst | rapid-pvst、priorities = { VLAN: 値 }、disabled = STP を止めた VLAN
    device.stp = Object.assign({ mode: 'pvst', priorities: {}, disabled: [] }, device.stp);
    // EtherChannel: ポートの channel = { group, mode }、Port-channel の設定は portChannels
    if (!Array.isArray(device.portChannels)) device.portChannels = [];
    if (ecMethod(device) !== device.ecLb || device.ecLb === 'src-mac') delete device.ecLb; // 既定(src-mac)のときは持たない
    device.ports.forEach((p) => {
      if (p.channel && !Number.isInteger(p.channel.group)) delete p.channel;
      if (p.channel && !device.portChannels.some((po) => po.id === p.channel.group)) device.portChannels.push(newPortChannel(p.channel.group, p));
    });
    // SVI(interface vlan = スイッチ管理用のIP)。Vlan1 は IOS と同じく最初は shutdown
    if (!Array.isArray(device.svis)) device.svis = [];
    if (!device.svis.some((v) => v.vlan === 1)) device.svis.unshift({ vlan: 1, ip: '', mask: '', shutdown: true });
    // L3 スイッチ: ipRouting = ip routing、ポートの routed = no switchport(ルーターのポートとして使う)
    // Port-channel も routed にできる(L3 EtherChannel)。IP・ACL などは Port-channel に入れ、メンバーには入れない
    if (device.layer3) device.ipRouting = Boolean(device.ipRouting);
    else device.ports.concat(device.portChannels).forEach((p) => { delete p.routed; });
  }
  if (device.type === 'router' || isL3Switch(device)) {
    if (!Array.isArray(device.subinterfaces)) device.subinterfaces = [];
    if (!Array.isArray(device.staticRoutes)) device.staticRoutes = [];
    // ACL: [{ name, type: standard|extended, named, entries: [{ seq, action, proto, src, dst, ... }] }]
    if (!Array.isArray(device.acls)) device.acls = [];
    // NAT: 静的(statics)・プール(pools)・動的のルール(rules)。inside/outside はインターフェースの nat に入る
    device.nat = Object.assign({ statics: [], pools: [], rules: [] }, device.nat);
    device.ports.concat(device.subinterfaces, device.svis || [], device.portChannels || []).forEach((x) => {
      if (x.hsrp) x.hsrp = { version: x.hsrp.version === 2 ? 2 : 1, groups: (x.hsrp.groups || []).map((g) => Object.assign(newHsrpGroup(g.group), g)) };
    });
    // DHCP サーバー: pools = [{ name, network, mask, defaultRouter, dns: [], domain, lease }]、excluded = [{ start, end }]
    device.dhcp = Object.assign({ pools: [], excluded: [], disabled: false }, device.dhcp);
  }
  if (device.type === 'router' || device.type === 'switch') {
    // IOS CLI の設定(enable secret・ip domain-lookup・保存したstartup-config)
    device.ios = Object.assign({ enableSecret: '', domainLookup: true, startup: null, defaultGateway: '' }, device.ios);
  }
  if (device.type === 'pc' || device.type === 'server') {
    if (device.conn !== 'wifi') device.conn = 'wired';
    if (!device.wifi) device.wifi = { ssid: '', password: '' };
    if (device.ipMode !== 'dhcp') device.ipMode = 'static';
    if (typeof device.dns !== 'string') device.dns = '';
    if (!device.mac) device.mac = macFromId(device.id);
    if (typeof device.openPorts !== 'string') device.openPorts = device.type === 'server' ? '80,443' : '';
    device.dhcpReleased = Boolean(device.dhcpReleased);
  }
  normalizeAir(device); // js/wlan.js(AP・WLC)
  normalizeDot1x(device); // js/dot1x.js
  normalizeSnoop(device); // js/snoop.js
  normalizeArp(device); // js/arp.js
  normalizeIpsg(device); // js/ipsg.js
  normalizeTimelog(device); // js/timelog.js
  normalizeLogin(device); // js/login.js
  normalizeSnmp(device); // js/snmp.js
  normalizeQos(device); // js/qos.js
  normalizeBackup(device); // js/backup.js
  normalizeV6(device); // js/ipv6.js
  if (device.type === 'ws3') {
    const d = defaultWs3();
    const w = device.ws3 || {};
    device.ws3 = Object.assign(d, w, {
      lan: Object.assign(d.lan, w.lan),
      wlan: Object.assign(d.wlan, w.wlan),
      dns: Object.assign(d.dns, w.dns),
      wifi: Object.assign(d.wifi, w.wifi),
      firewall: Object.assign(d.firewall, w.firewall),
      macFilter: Object.assign(d.macFilter, w.macFilter),
    });
  }
  if (device.type === 'satellite') {
    // groundIp: 地上局(キャリア側ゲートウェイ)のIP。tracert の2ホップ目に出る(共用アドレス 100.64.0.0/10 を例に使う)
    device.sat = Object.assign({ rttMs: 600, groundIp: '100.64.0.1' }, device.sat);
  }
  if (device.type === 'internet') {
    device.inet = Object.assign(defaultInternet(), device.inet);
    device.inet.hosts.forEach((h) => {
      if (typeof h.ports !== 'string') h.ports = h.dns ? '53,443,853' : '80,443';
    });
  }
  return device;
}

function switchHasVlan(sw, vlan) {
  return (sw.vlans || [{ id: 1 }]).some((v) => v.id === vlan);
}

function trunkAllows(port, vlan) {
  const set = parseVlanList(port.allowedVlans);
  if (set === null) return false;
  return set === 'all' || set.has(vlan);
}

// 受信: 線上のタグ -> スイッチ内部のVLAN番号。破棄なら undefined
function switchIngress(sw, port, tag) {
  if (port.routed) return undefined; // no switchport のポートは、どの VLAN にも入らない
  let vlan;
  if (port.mode === 'trunk') {
    vlan = tag == null ? (port.nativeVlan || 1) : tag;
    if (!trunkAllows(port, vlan)) return undefined;
  } else {
    if (tag != null) return undefined; // アクセスポートはタグ付きフレームを受け付けない
    vlan = accessVlanOf(port); // 802.1X の結果で変わることがある(js/dot1x.js)
  }
  return switchHasVlan(sw, vlan) ? vlan : undefined;
}

// 送信: 内部VLAN -> 線上のタグ(null=タグなし)。送出しないなら undefined
function switchEgress(port, vlan) {
  if (port.routed) return undefined;
  if (port.mode === 'trunk') {
    if (!trunkAllows(port, vlan)) return undefined;
    return vlan === (port.nativeVlan || 1) ? null : vlan;
  }
  return accessVlanOf(port) === vlan ? null : undefined;
}

// ---- 基本ヘルパー ----

function portKey(deviceId, portId) {
  return `${deviceId}::${portId}`;
}

function deviceIdFromPortKey(key) {
  return key.split('::')[0];
}

function portIdFromPortKey(key) {
  return key.split('::')[1];
}

function findDevice(devices, deviceId) {
  return devices.find((d) => d.id === deviceId) || null;
}

// 自分の IP を1つ持ち、ほかの機器あての通信を中継しない機器。AP・WLC の管理用 IP も同じ扱い
function isHost(device) {
  return device.type === 'pc' || device.type === 'server' || isAirDevice(device);
}

// ポートキーの配列を、連続重複を除いたデバイスID配列に変換(アニメーション用)
function pathToDeviceIds(pathKeys) {
  const ids = [];
  (expandTunnelPath(pathKeys) || []).forEach((k) => {
    const did = deviceIdFromPortKey(k);
    if (ids[ids.length - 1] !== did) ids.push(did);
  });
  return ids;
}

function joinPaths(a, b) {
  if (!a || a.length === 0) return b || [];
  if (!b || b.length === 0) return a;
  return b[0] === a[a.length - 1] ? a.concat(b.slice(1)) : a.concat(b);
}

function reversePath(path) {
  return (path || []).slice().reverse();
}

// ---- Wi-Fi ----

/**
 * PC/サーバーがWi-Fiに接続できるか
 * @returns null(有線) / { ok, ws3, message }(WS3) / { ok, ap, wlc, wlan, vlan, flex, message }(WLC の AP)
 */
function wifiAssociate(devices, connections, host) {
  return makeNet(devices, connections).assoc.get(host.id) || null;
}

// WS3 の Wi-Fi につながるか。unknown: その SSID の WS3 が無い
function ws3Associate(devices, host) {
  if (!isHost(host) || host.conn !== 'wifi') return null;
  const ssid = (host.wifi.ssid || '').trim();
  if (!ssid) return { ok: false, message: `${host.name} のWi-Fi接続先(SSID)が設定されていません` };

  const aps = devices.filter((d) => d.type === 'ws3' && d.ws3.wifi.ssid === ssid);
  if (aps.length === 0) return { ok: false, unknown: true, message: `SSID「${ssid}」のWi-Fi(WS3・AP)が見つかりません。SSIDのつづりを確認してください` };
  const on = aps.filter((d) => d.ws3.wifi.enabled);
  if (on.length === 0) return { ok: false, message: `${aps[0].name} のWi-FiがOFFになっています` };

  let last = null;
  for (const ap of on) {
    const w = ap.ws3.wifi;
    if (w.security === 'wpa2' && w.password !== host.wifi.password) {
      last = { ok: false, ws3: ap, message: `${ap.name}(SSID「${ssid}」)のWi-Fiパスワードが違います(WPA2の認証に失敗)` };
      continue;
    }
    const mf = ap.ws3.macFilter;
    const list = (mf.list || []).map(normalizeMac).filter(Boolean);
    const listed = list.includes(normalizeMac(host.mac));
    // MACアドレスが1件も登録されていなければフィルタは適用されない
    if (list.length > 0 && ((mf.mode === 'allow' && !listed) || (mf.mode === 'deny' && listed))) {
      last = { ok: false, ws3: ap, message: `${ap.name} のMACアドレスフィルタで ${host.name}(${host.mac}) の接続が拒否されています` };
      continue;
    }
    return { ok: true, ws3: ap };
  }
  return last;
}

// ---- ネットワーク(ケーブル+無線)のモデル ----

// 使えるケーブル。shutdown・err-disabled のポートと、Wi-Fi で使っている機器のケーブルは除く
function liveCables(deviceMap, connections) {
  // Wi-Fiで使っている機器のケーブルは使わない(NICが1つのため)
  const wirelessHost = (id) => {
    const d = deviceMap.get(id);
    return d && isHost(d) && d.conn === 'wifi';
  };
  // shutdown(管理上の停止)しているポートのケーブルは通さない
  const adminDown = (deviceId, portId) => {
    const d = deviceMap.get(deviceId);
    const p = d && d.ports.find((x) => x.id === portId);
    return Boolean(p && (p.shutdown || p.errdis));
  };
  return connections
    .filter((c) => !wirelessHost(c.fromDevice) && !wirelessHost(c.toDevice) && !adminDown(c.fromDevice, c.fromPort) && !adminDown(c.toDevice, c.toPort))
    .map((c) => [portKey(c.fromDevice, c.fromPort), portKey(c.toDevice, c.toPort)]);
}

function makeNet(devices, connections) {
  dot1xUpdate(devices, connections); // 802.1X で開いているポートを先に決める(js/dot1x.js)
  const deviceMap = new Map(devices.map((d) => [d.id, d]));
  const assoc = new Map();
  devices.forEach((d) => {
    const a = ws3Associate(devices, d);
    if (a) assoc.set(d.id, a);
  });

  const cables = new Map();
  const links = new Map();
  const addLink = (a, b) => {
    if (!links.has(a)) links.set(a, []);
    if (!links.has(b)) links.set(b, []);
    links.get(a).push(b);
    links.get(b).push(a);
  };

  liveCables(deviceMap, connections).forEach(([a, b]) => {
    cables.set(a, b);
    cables.set(b, a);
    addLink(a, b);
  });

  assoc.forEach((a, hostId) => {
    if (!a.ok) return;
    const host = deviceMap.get(hostId);
    addLink(portKey(host.id, host.ports[0].id), portKey(a.ws3.id, 'wlan'));
  });

  const net = { devices, connections, cables, links, deviceMap, assoc };
  // WLC の AP につながる端末(js/wlan.js)。同じ SSID の WS3 につながったものは、そのまま
  if (!airBusy && devices.some((d) => d.type === 'wlc')) {
    [...assoc].filter(([, a]) => !a.ok).forEach(([hostId]) => {
      const host = deviceMap.get(hostId);
      const a = airAssociate(net, host);
      if (!a) return;
      assoc.set(hostId, a);
      if (a.ok) addLink(portKey(host.id, host.ports[0].id), portKey(a.ap.id, 'wlan'));
    });
  }
  return net;
}

function getPort(net, key) {
  const dev = net.deviceMap.get(deviceIdFromPortKey(key));
  if (!dev) return { dev: null, port: null };
  const portId = portIdFromPortKey(key);
  if ((dev.type === 'ws3' || dev.type === 'ap') && portId === 'wlan') return { dev, port: { id: 'wlan', name: 'Wi-Fi' } };
  if (isAirDevice(dev) && portId === 'capwap') return { dev, port: { id: 'capwap', name: 'CAPWAP' } };
  return { dev, port: dev.ports.find((p) => p.id === portId) || null };
}

// ---- L2探索 ----

/**
 * VLANを考慮したL2経路探索
 * startKey のポートから startTag のフレームを送出し、isTarget(到着ポートキー, 線上タグ) を満たす所まで探す
 * @returns ポートキーの配列 / null
 */
// ---- L3 スイッチ ----

function isL3Switch(device) {
  return Boolean(device) && device.type === 'switch' && Boolean(device.layer3);
}

// IP パケットをほかのネットワークへ転送できる機器か(ルーター、または ip routing が有効な L3 スイッチ)
function canRoute(device) {
  return Boolean(device) && (device.type === 'router' || (isL3Switch(device) && device.ipRouting));
}

// IP の設定(ip address・ACL・HSRP・リレー)を入れられるインターフェースの一覧
// ルーター: ポートとサブインターフェース / L3 スイッチ: no switchport のポート・Port-channel と SVI
function l3Configs(device) {
  const list = [];
  const sw = device.type === 'switch';
  device.ports.forEach((p) => {
    if (sw && (!p.routed || p.channel)) return; // EtherChannel のメンバーは、Port-channel のほうに設定する
    list.push({ name: p.name, cfg: p, portId: p.id });
    (device.subinterfaces || []).filter((s) => s.parentPort === p.id).sort((a, b) => subifNum(a) - subifNum(b))
      .forEach((s) => list.push({ name: `${p.name}.${subifNum(s)}`, cfg: s, portId: p.id }));
  });
  if (sw) (device.portChannels || []).filter((po) => po.routed).forEach((po) => list.push({ name: `Po${po.id}`, cfg: po, portId: `po${po.id}` }));
  if (sw) (device.svis || []).forEach((v) => list.push({ name: `Vlan${v.vlan}`, cfg: v, portId: `vlan${v.vlan}` }));
  return list;
}

// スイッチの SVI(interface vlan)を表す仮想ポートキーか ("dev3::vlan10")
function isSviKey(net, key) {
  const dev = net.deviceMap.get(deviceIdFromPortKey(key));
  return Boolean(dev) && dev.type === 'switch' && /^vlan\d+$/.test(portIdFromPortKey(key));
}

// L3 スイッチの Port-channel(no switchport)を表す仮想ポートキーか ("dev3::po1")
function isPoKey(net, key) {
  const dev = net.deviceMap.get(deviceIdFromPortKey(key));
  return Boolean(dev) && dev.type === 'switch' && /^po\d+$/.test(portIdFromPortKey(key));
}

// L3 の Port-channel で、今束ねているポート(1本も無ければ down)
function poPorts(net, key) {
  const g = etherChannels(net).groups.get(deviceIdFromPortKey(key)).get(Number(portIdFromPortKey(key).slice(2)));
  return g && g.up && g.po && g.po.routed ? g.members.filter((m) => m.flag === 'P').map((m) => m.port) : [];
}

// L3 の Port-channel のメンバーに着いたフレームは、Port-channel が受け取る。それ以外のポートはそのまま返す
function receiverKey(net, key) {
  const { dev, port } = getPort(net, key);
  if (!dev || !port || dev.type !== 'switch' || !port.routed || !port.channel) return key;
  const poKey = portKey(dev.id, `po${port.channel.group}`);
  return poPorts(net, poKey).includes(port) ? poKey : key;
}

function poDownText(net, key, label) {
  const g = etherChannels(net).groups.get(deviceIdFromPortKey(key)).get(Number(portIdFromPortKey(key).slice(2)));
  const why = g && g.po && g.po.shutdown ? 'shutdown 中'
    : g && g.members.length ? g.members.map((m) => `${m.port.name}: ${m.why || 'down'}`).join('、') : 'channel-group に入っているポートがありません';
  return `${label} の Port-channel が down しています(${why})`;
}

function l2Search(net, startKey, startTag, isTarget) {
  const path = l2Find(net, startKey, startTag, isTarget);
  return path && ecRoute(net, path, net.pkt || net.flow, isTarget.mac);
}

function l2Find(net, startKey, startTag, isTarget) {
  const queue = [];
  const visited = new Set();
  // ポートセキュリティ用の送信元 MAC(スイッチのポートを起点に調べるとき(MAC テーブル作り)は null)
  const srcMac = keyMac(net, startKey);
  // 宛先の MAC が途中のスイッチで止められるなら、ARP の返事が届かないので通信できない
  const reached = (key, tag, path) => isTarget(key, tag, path) && !(srcMac && psecBlockOnPath(net, path, isTarget.mac || keyMac(net, key)));
  if (isSviKey(net, startKey)) {
    // SVI から送る: そのVLANを送出できるポートから出す
    const sw = net.deviceMap.get(deviceIdFromPortKey(startKey));
    const vlan = Number(portIdFromPortKey(startKey).slice(4));
    sw.ports.forEach((outPort) => {
      const outKey = portKey(sw.id, outPort.id);
      const peer = net.cables.get(outKey);
      if (!peer) return;
      const outTag = switchEgress(outPort, vlan);
      if (outTag === undefined) return;
      if (l2PortBlocked(net, sw, outPort.id, vlan)) return;
      const v = `${peer}|${outTag}`;
      if (visited.has(v)) return;
      visited.add(v);
      queue.push({ key: peer, tag: outTag, path: [startKey, outKey, peer] });
    });
  }
  // L3 の Port-channel から送る: 束ねているポートのどれか1本から出す
  if (isPoKey(net, startKey)) {
    poPorts(net, startKey).forEach((p) => {
      const outKey = portKey(deviceIdFromPortKey(startKey), p.id);
      const peer = net.cables.get(outKey);
      visited.add(`${peer}|${startTag}`);
      queue.push({ key: peer, tag: startTag, path: [startKey, outKey, peer] });
    });
  }
  (net.links.get(startKey) || []).forEach((first) => {
    const v = `${first}|${startTag}`;
    if (visited.has(v)) return;
    visited.add(v);
    queue.push({ key: first, tag: startTag, path: [startKey, first] });
  });
  // AP・WLC の中とトンネルを通って、次に着く所
  const passAir = (key, tag, path, fromId) => {
    for (const x of airForward(net, key, tag, fromId)) {
      const p = [...path, ...x.mid, x.to];
      if (x.self) {
        if (reached(x.to, x.tag, p)) return p;
        continue;
      }
      const v = `${x.to}|${x.tag}`;
      if (visited.has(v)) continue;
      visited.add(v);
      queue.push({ key: x.to, tag: x.tag, path: p });
    }
    return null;
  };
  if (isAirDevice(net.deviceMap.get(deviceIdFromPortKey(startKey)))) passAir(startKey, startTag, [startKey], null);

  while (queue.length > 0) {
    const { key, tag, path } = queue.shift();
    if (reached(key, tag, path)) return path;

    const { dev, port } = getPort(net, key);
    if (isAirDevice(dev)) {
      const p = passAir(key, tag, path, deviceIdFromPortKey(path[path.length - 2]));
      if (p) return p;
      continue;
    }
    if (!dev || !port || dev.type !== 'switch') continue; // スイッチ以外はフレームを中継しない
    if (port.routed) { // no switchport のポートも中継しない。束ねてあれば Port-channel が受け取る
      const poKey = receiverKey(net, key);
      if (poKey !== key && poKey !== startKey && reached(poKey, tag, [...path, poKey])) return [...path, poKey];
      continue;
    }

    const vlan = switchIngress(dev, port, tag);
    if (vlan === undefined) continue;
    // STP でブロック中・EtherChannel で suspended のポート、ストーム中の VLAN では止まる
    if (l2PortBlocked(net, dev, port.id, vlan)) continue;
    // ポートセキュリティで許可していない送信元 MAC は、入口で捨てる
    if (srcMac && psecBlocked(dev, port, srcMac)) continue;

    // このスイッチ自身の SVI 宛て
    const sviKey = portKey(dev.id, `vlan${vlan}`);
    if (sviKey !== startKey && reached(sviKey, null, [...path, sviKey])) return [...path, sviKey];

    const inGroup = ecGroupOf(net, key); // 束で受け取ったフレームは、同じ束の別の線にも返さない
    for (const outPort of dev.ports) {
      if (outPort.id === port.id) continue;
      const outKey = portKey(dev.id, outPort.id);
      if (inGroup !== null && ecGroupOf(net, outKey) === inGroup) continue;
      const peer = net.cables.get(outKey);
      if (!peer) continue;
      const outTag = switchEgress(outPort, vlan);
      if (outTag === undefined) continue;
      if (l2PortBlocked(net, dev, outPort.id, vlan)) continue;
      const v = `${peer}|${outTag}`;
      if (visited.has(v)) continue;
      visited.add(v);
      queue.push({ key: peer, tag: outTag, path: [...path, outKey, peer] });
    }
  }
  return null;
}

// ---- ポートセキュリティ ----
// port.psec = { enabled, max, violation: shutdown|restrict|protect, sticky, macs: [{ mac, vlan, type: static|sticky|dynamic }],
//               count(違反の数), last: { mac, vlan }(最後に見た送信元), blocked: [今止めている MAC] }

function newPsec() {
  return { enabled: false, max: 1, violation: 'shutdown', sticky: false, macs: [], count: 0, last: null, blocked: [] };
}

function psecOf(port) {
  return Object.assign(newPsec(), port.psec);
}

// ポートキーの持ち主が送信元に使う MAC(スイッチの物理ポートは中継するだけなので null)
function keyMac(net, key) {
  const dev = net.deviceMap.get(deviceIdFromPortKey(key));
  if (!dev || (dev.type === 'switch' && !isSviKey(net, key) && !isPoKey(net, key) && !(getPort(net, key).port || {}).routed)) return null;
  return isHost(dev) ? dev.mac : ifaceMac(dev.id, portIdFromPortKey(key));
}

// 同じスイッチの別のセキュアポートに登録済みの MAC か
function psecElsewhere(sw, port, mac) {
  return sw.ports.find((p) => p !== port && p.psec && p.psec.enabled && p.accessVlan === port.accessVlan && p.psec.macs.some((m) => m.mac === mac)) || null;
}

// その MAC のフレームを、このポートの入口で捨てるか
function psecBlocked(sw, port, mac) {
  const s = port.psec;
  if (!s || !s.enabled || s.macs.some((m) => m.mac === mac)) return false;
  return s.macs.length >= s.max || Boolean(psecElsewhere(sw, port, mac));
}

// path(送り側 → mac の持ち主)を逆向きに来る mac のフレームを、止めるスイッチのポート
function psecBlockOnPath(net, path, mac) {
  if (!mac) return null;
  for (let i = path.length - 2; i >= 0; i--) {
    if (deviceIdFromPortKey(path[i]) === deviceIdFromPortKey(path[i + 1])) continue;
    const { dev, port } = getPort(net, path[i]);
    if (dev && port && dev.type === 'switch' && (port.errdis || psecBlocked(dev, port, mac))) return { dev, port };
  }
  return null;
}

// スイッチのポートの先にいて、フレームを送ってくる機器の MAC
function macsBehind(net, sw, port) {
  const key = portKey(sw.id, port.id);
  if (!net.cables.get(key)) return [];
  const rows = [];
  const vlans = port.mode === 'trunk' ? sw.vlans.map((v) => v.id).filter((v) => trunkAllows(port, v)) : [accessVlanOf(port)];
  vlans.forEach((vlan) => {
    if (!switchHasVlan(sw, vlan)) return;
    const tag = switchEgress(port, vlan);
    if (tag === undefined || l2PortBlocked(net, sw, port.id, vlan)) return;
    l2Search(net, key, tag, (k, t, path) => {
      const { dev, port: p } = getPort(net, k);
      if (!dev || dev.id === sw.id) return false;
      let macs = [];
      if (isSviKey(net, k)) macs = endpointMacs(net, dev, portIdFromPortKey(k), null);
      else if (isPoKey(net, k)) macs = endpointMacs(net, dev, portIdFromPortKey(k), t);
      else if (p && (dev.type !== 'switch' || p.routed)) macs = endpointMacs(net, dev, p.id, t);
      macs.forEach((mac) => rows.push({ vlan, mac, dev, path }));
      return false;
    });
  });
  return rows;
}

function psecClearDynamic(port) {
  port.psec.macs = port.psec.macs.filter((m) => m.type !== 'dynamic');
  port.psec.blocked = [];
}

/**
 * ポートセキュリティの学習と違反の判定。つながっている機器はもうフレームを送ったものとして扱う
 * @returns [{ device, port, reason: 'psecure-violation', action, mac, from }] 新しく見つかった違反
 */
function updatePortSecurity(devices, connections) {
  const found = [];
  const secure = devices.filter((d) => d.type === 'switch')
    .flatMap((sw) => sw.ports.filter((p) => p.psec && p.psec.enabled).map((port) => ({ sw, port })));
  if (!secure.length) return found;
  for (let pass = 0; pass < 10; pass++) {
    const net = makeNet(devices, connections);
    const seen = [];
    let tripped = false;
    secure.forEach(({ sw, port }) => {
      // リンクが落ちると、動的に覚えたアドレスは消える
      if (portStatus(devices, connections, sw.id, port.id) !== 'up') {
        psecClearDynamic(port);
        return;
      }
      const macs = new Set();
      macsBehind(net, sw, port).forEach((r) => {
        if (macs.has(r.mac)) return;
        macs.add(r.mac);
        seen.push({ sw, port, ...r });
      });
    });
    // フレームは機器に近いスイッチから順に通る
    seen.sort((a, b) => a.path.length - b.path.length);
    const blocked = new Map();
    seen.forEach(({ sw, port, mac, vlan, dev, path }) => {
      if (port.errdis || psecBlockOnPath(net, path.slice(1), mac)) return;
      const s = port.psec;
      if (s.macs.some((m) => m.mac === mac)) {
        if (!s.last) s.last = { mac, vlan };
        return;
      }
      if (!psecBlocked(sw, port, mac)) {
        s.macs.push({ mac, vlan, type: s.sticky ? 'sticky' : 'dynamic' });
        s.last = { mac, vlan };
        return;
      }
      const isNew = !s.blocked.includes(mac);
      if (isNew) {
        const other = psecElsewhere(sw, port, mac);
        found.push({ device: sw, port, reason: 'psecure-violation', action: s.violation, mac, from: dev.name, elsewhere: other ? other.name : '' });
        s.last = { mac, vlan };
        if (s.violation !== 'protect') s.count += 1;
      }
      if (s.violation === 'shutdown') {
        port.errdis = 'psecure-violation';
        psecClearDynamic(port);
        tripped = true;
      } else {
        if (!blocked.has(port)) blocked.set(port, []);
        blocked.get(port).push(mac);
      }
    });
    secure.forEach(({ port }) => { port.psec.blocked = blocked.get(port) || []; });
    if (!tripped) break;
  }
  return found;
}

/** restrict のポートで、止めている機器が通信しようとした分を違反の数に足す。@returns 足したか */
function countPsecTraffic(devices, jobs) {
  let hit = false;
  const macs = new Set();
  jobs.forEach((j) => devices.filter(isHost).forEach((d) => {
    if (d.id === j.srcId || d.id === j.dstId || (j.dstIp && d.ports[0].ip === j.dstIp)) macs.add(d.mac);
    else if (d.v6 && j.type === 'icmp6' && has6(v6HostInfo(...j.net, d.id).iface, parse6(j.dstIp))) macs.add(d.mac);
  }));
  devices.filter((d) => d.type === 'switch').forEach((sw) => sw.ports.forEach((p) => {
    if (!p.psec || !p.psec.enabled || p.psec.violation !== 'restrict') return;
    p.psec.blocked.filter((m) => macs.has(m)).forEach((mac) => {
      p.psec.count += 1;
      p.psec.last = { mac, vlan: p.accessVlan };
      hit = true;
    });
  }));
  return hit;
}

function errdisLabel(reason) {
  return { bpduguard: 'BPDU ガード', 'psecure-violation': 'ポートセキュリティ違反' }[reason] || reason;
}

// VLANを無視して、ケーブル(と無線)とスイッチだけで物理的につながっているか
function physicallyConnected(net, startKey, targetKey) {
  const visited = new Set([startKey]);
  const queue = [startKey];
  while (queue.length > 0) {
    const key = queue.shift();
    const next = [...(net.links.get(key) || [])];
    const { dev, port } = getPort(net, key);
    if (isPoKey(net, key)) {
      const n = Number(portIdFromPortKey(key).slice(2));
      dev.ports.filter((p) => p.routed && p.channel && p.channel.group === n).forEach((p) => next.push(portKey(dev.id, p.id)));
    } else if (dev && dev.type === 'switch' && port && port.routed && port.channel) next.push(portKey(dev.id, `po${port.channel.group}`));
    else if (dev && dev.type === 'switch' && !(port && port.routed) && (key !== startKey || isSviKey(net, key))) {
      if (isSviKey(net, targetKey) && deviceIdFromPortKey(targetKey) === dev.id) return true;
      dev.ports.filter((p) => !p.routed).forEach((p) => next.push(portKey(dev.id, p.id)));
    }
    if (isAirDevice(dev)) ['wlan', 'capwap', dev.ports[0].id].forEach((p) => next.push(portKey(dev.id, p)));
    for (const n of next) {
      if (n === targetKey) return true;
      if (!visited.has(n)) {
        visited.add(n);
        queue.push(n);
      }
    }
  }
  return false;
}

// 機器のポートが直接つながっている相手の説明 (例: "スイッチ1 Fa0/1 [access VLAN 10]")
function describeAttachment(net, deviceId, portId) {
  const dev0 = net.deviceMap.get(deviceId);
  if (dev0 && isHost(dev0) && dev0.conn === 'wifi') {
    const a = net.assoc.get(deviceId);
    if (a && a.ok && a.ap) return `Wi-Fi(SSID「${dev0.wifi.ssid}」)→${a.ap.name}${a.flex ? '' : `→${a.wlc.name}`} [${wlanVlanText(a.vlan)}]`;
    return a && a.ok ? `Wi-Fi(SSID「${dev0.wifi.ssid}」)→${a.ws3.name}` : `Wi-Fi未接続(${a ? a.message : ''})`;
  }
  if (portId === 'wlan') return 'Wi-Fi';
  if (dev0 && dev0.type === 'switch' && /^vlan\d+$/.test(portId)) return `${dev0.name} の中の VLAN ${portId.slice(4)}`;
  if (dev0 && dev0.type === 'switch' && /^po\d+$/.test(portId)) {
    const ports = poPorts(net, portKey(deviceId, portId));
    return ports.length ? `${ports.map((p) => p.name).join('・')} を束ねて → ${describeAttachment(net, deviceId, ports[0].id)}` : '束ねられていない';
  }
  const peer = net.cables.get(portKey(deviceId, portId));
  if (!peer) return 'ケーブル未接続';
  const { dev, port } = getPort(net, peer);
  if (!dev || !port) return '不明';
  if (dev.type !== 'switch') return `${dev.name} ${port.name}`;
  if (port.routed) return `${dev.name} ${port.name} [${port.channel ? `L3 の Port-channel${port.channel.group}` : 'routed port'}(no switchport)]`;
  if (port.mode === 'trunk') {
    return `${dev.name} ${port.name} [trunk 許可:${port.allowedVlans} native:${port.nativeVlan}]`;
  }
  const vlan = accessVlanOf(port);
  const exists = switchHasVlan(dev, vlan);
  const note = dot1xVlanNote(port);
  return `${dev.name} ${port.name} [access VLAN ${vlan}${exists ? '' : ' ※VLAN未作成'}${note ? `(${note})` : ''}]`;
}

// 機器が接続しているスイッチポート(無ければ null)
function attachedSwitchPort(devices, connections, deviceId, portId) {
  const net = makeNet(devices, connections);
  const peer = net.cables.get(portKey(deviceId, portId));
  if (!peer) return null;
  const { dev, port } = getPort(net, peer);
  if (!dev || dev.type !== 'switch' || !port) return null;
  return { switchDevice: dev, port };
}

// スイッチ間リンクやルーター接続の設定の食い違いを列挙する(CDPの警告に相当)
function linkIssues(net) {
  const issues = dot1xIssues(net);
  etherChannels(net).groups.forEach((groups, swId) => groups.forEach((g) => g.members.forEach((m) => {
    if (m.flag === 'I' || m.flag === 's') issues.push(`EtherChannel: ${net.deviceMap.get(swId).name} ${m.port.name} は ${m.flag === 's' ? 'suspended' : '束ねられていない'}(${m.why})`);
  })));
  const vlans = new Set();
  net.devices.filter((d) => d.type === 'switch').forEach((d) => d.vlans.forEach((v) => vlans.add(v.id)));
  vlans.forEach((v) => {
    if (stpVlan(net, v).storm.size) issues.push(`VLAN ${v} にループがあり、STP が止まっているためブロードキャストストームが起きています(spanning-tree vlan ${v} で STP を動かす)`);
  });
  net.connections.forEach((c) => {
    const a = getPort(net, portKey(c.fromDevice, c.fromPort));
    const b = getPort(net, portKey(c.toDevice, c.toPort));
    if (!a.dev || !b.dev || !a.port || !b.port) return;
    const la = `${a.dev.name} ${a.port.name}`;
    const lb = `${b.dev.name} ${b.port.name}`;
    if (a.dev.type === 'switch' && b.dev.type === 'switch') {
      if (a.port.routed || b.port.routed) return;
      if (a.port.mode !== b.port.mode) {
        issues.push(`モード不一致: ${la}(${a.port.mode}) ↔ ${lb}(${b.port.mode})`);
      } else if (a.port.mode === 'trunk') {
        if (a.port.nativeVlan !== b.port.nativeVlan) {
          issues.push(`ネイティブVLAN不一致: ${la}(native ${a.port.nativeVlan}) ↔ ${lb}(native ${b.port.nativeVlan})`);
        }
        if (a.port.allowedVlans !== b.port.allowedVlans) {
          issues.push(`許可VLANが異なる: ${la}(${a.port.allowedVlans}) ↔ ${lb}(${b.port.allowedVlans})`);
        }
      } else if (a.port.accessVlan !== b.port.accessVlan) {
        issues.push(`アクセスVLAN不一致: ${la}(VLAN ${a.port.accessVlan}) ↔ ${lb}(VLAN ${b.port.accessVlan})`);
      }
      return;
    }
    [[a, b, la, lb], [b, a, lb, la]].forEach(([r, s, lr, ls]) => {
      if (r.dev.type !== 'router' || s.dev.type !== 'switch') return;
      const hasSub = (r.dev.subinterfaces || []).some((x) => x.parentPort === r.port.id);
      if (hasSub && (s.port.mode !== 'trunk' || s.port.routed)) {
        issues.push(`${lr} はサブインターフェース(dot1Q)を使っていますが、接続先 ${ls} が ${s.port.routed ? 'no switchport の' : 'access '}ポートです(trunk にする必要があります)`);
      }
    });
  });
  return issues.concat(airIssues(net));
}

// from / to のフレームを止めているポートセキュリティ(shutdown 以外は、ポートは up のまま)
function psecDiagnosis(net, ends) {
  for (const e of ends) {
    const macs = [e.mac, keyMac(net, portKey(e.deviceId, e.portId))].filter(Boolean);
    for (const sw of net.devices.filter((d) => d.type === 'switch')) {
      const port = sw.ports.find((p) => p.psec && p.psec.enabled && p.psec.blocked.some((m) => macs.includes(m)));
      if (port) {
        const mac = macs.find((m) => port.psec.blocked.includes(m));
        return `${e.label} のフレームを ${sw.name} ${port.name} のポートセキュリティが捨てています`
          + `(${e.label} の MAC ${mac} は許可していないアドレス。最大 ${port.psec.max} 個、違反時 ${port.psec.violation})`;
      }
    }
  }
  return '';
}

function diagnoseL2(net, from, to) {
  const fromKey = portKey(from.deviceId, from.portId);
  const toKey = portKey(to.deviceId, to.portId);
  const fromDev = net.deviceMap.get(from.deviceId);
  if (fromDev && isHost(fromDev) && fromDev.conn === 'wifi') {
    const a = net.assoc.get(fromDev.id);
    if (!a || !a.ok) return a ? a.message : `${from.label} がWi-Fiに接続されていません`;
  }
  for (const [k, e] of [[fromKey, from], [toKey, to]]) {
    if (isPoKey(net, k) && !poPorts(net, k).length) return poDownText(net, k, e.label);
  }
  if (!(net.links.get(fromKey) || []).length && !isSviKey(net, fromKey) && !isPoKey(net, fromKey)) {
    return `${from.label} のポートにケーブルが接続されていません`;
  }
  if (!physicallyConnected(net, fromKey, toKey)) {
    const errs = [];
    net.devices.forEach((d) => d.ports.forEach((p) => {
      if (p.errdis) errs.push(`${d.name} ${p.name}(${errdisLabel(p.errdis)})`);
    }));
    return `${from.label} から ${to.label} まで物理的な経路(ケーブル/Wi-Fi)がありません`
      + (errs.length ? `。err-disabled で止まっているポート: ${errs.join(', ')}` : '');
  }
  const guard = dot1xReason(net, fromKey) || dot1xReason(net, toKey) || psecDiagnosis(net, [from, to]);
  if (guard) return guard;
  const issues = linkIssues(net);
  return `物理的にはつながっていますが、L2(VLAN・STP・EtherChannel)の設定により通信できません`
    + ` (${from.label}: ${describeAttachment(net, from.deviceId, from.portId)}`
    + ` / ${to.label}: ${describeAttachment(net, to.deviceId, to.portId)})。`
    + (issues.length > 0
      ? `【設定の食い違い】${issues.join(' / ')}`
      : 'アクセスVLAN・トランクの許可VLAN・VLANデータベース・サブインターフェースのdot1Q番号を確認してください');
}

// ---- EtherChannel(ポートを束ねる)----

// モード → プロトコル。active/passive = LACP、desirable/auto = PAgP、on = ネゴシエーションなし
const EC_MODES = { active: 'lacp', passive: 'lacp', desirable: 'pagp', auto: 'pagp', on: 'on' };

// 2つのモードで束ねられるか(passive どうし・auto どうしは、どちらも自分から誘わないのでまとまらない)
function ecModesOk(a, b) {
  const pa = EC_MODES[a];
  const pb = EC_MODES[b];
  if (!pa || pa !== pb) return false;
  if (pa === 'on') return true;
  return !(a === b && (a === 'passive' || a === 'auto'));
}

function ecProtocol(mode) {
  return { lacp: 'LACP', pagp: 'PAgP', on: '-' }[EC_MODES[mode]] || '-';
}

function poConfig(sw, group) {
  return (sw.portChannels || []).find((p) => p.id === group) || null;
}

// Port-channel の設定。L2 なら access/trunk・VLAN がメンバーと同じ、L3(routed)ならメンバーも no switchport でないと束ねられない(suspended)
function newPortChannel(group, from) {
  return {
    id: group,
    name: `Port-channel${group}`,
    mode: from ? from.mode : 'access',
    accessVlan: from ? from.accessVlan : 1,
    allowedVlans: from ? from.allowedVlans : 'all',
    nativeVlan: from ? from.nativeVlan : 1,
    description: '',
    shutdown: false,
    stp: { portfast: false, bpduguard: false, cost: null, priority: 128 },
    ip: '',
    mask: '',
    ...(from && from.routed ? { routed: true } : {}),
  };
}

function l2Same(a, b) {
  if (a.routed || b.routed) return Boolean(a.routed) === Boolean(b.routed);
  if (a.mode !== b.mode) return false;
  if (a.mode === 'trunk') return a.allowedVlans === b.allowedVlans && a.nativeVlan === b.nativeVlan;
  return a.accessVlan === b.accessVlan;
}

function l2Text(p) {
  if (p.routed) return 'L3(no switchport)';
  return p.mode === 'trunk' ? `trunk(許可 ${p.allowedVlans}・native ${p.nativeVlan})` : `access VLAN ${p.accessVlan}`;
}

/**
 * 全スイッチの EtherChannel の状態(net ごとに1回だけ計算)
 * メンバーの印: P = 束ねている / I = 単独で動く(相手とまとまらない) / s = 止めている(suspended) / D = down
 */
function etherChannels(net) {
  if (net._ec) return net._ec;
  const groupsBySw = new Map();
  const flagOf = new Map();
  net.devices.filter((d) => d.type === 'switch').forEach((sw) => {
    const groups = new Map();
    (sw.portChannels || []).forEach((po) => groups.set(po.id, { group: po.id, po, members: [], up: false, peer: null, protocol: '-' }));
    sw.ports.forEach((p) => {
      if (!p.channel) return;
      if (!groups.has(p.channel.group)) groups.set(p.channel.group, { group: p.channel.group, po: null, members: [], up: false, peer: null, protocol: '-' });
      groups.get(p.channel.group).members.push({ port: p, flag: 'D', why: '' });
    });
    groupsBySw.set(sw.id, groups);
  });

  groupsBySw.forEach((groups, swId) => {
    const sw = net.deviceMap.get(swId);
    groups.forEach((g) => {
      const tally = new Map();
      g.members.forEach((m) => {
        g.protocol = ecProtocol(m.port.channel.mode);
        const peerKey = net.cables.get(portKey(sw.id, m.port.id));
        if (!peerKey) {
          m.why = m.port.shutdown ? 'shutdown 中' : m.port.errdis ? 'err-disabled' : 'ケーブルが無いか、相手が down';
          return;
        }
        if (g.po && !l2Same(m.port, g.po)) {
          m.flag = 's';
          m.why = `ポートの設定(${l2Text(m.port)})が Port-channel${g.group}(${l2Text(g.po)})と違う`;
          return;
        }
        const { dev, port } = getPort(net, peerKey);
        if (!dev || !port || dev.type !== 'switch') {
          m.flag = 'I';
          m.why = `相手(${dev ? dev.name : '?'})はスイッチではないので束ねられない`;
          return;
        }
        if (!port.channel) {
          m.flag = 'I';
          m.why = `相手の ${dev.name} ${port.name} が channel-group に入っていない`;
          return;
        }
        if (!ecModesOk(m.port.channel.mode, port.channel.mode)) {
          m.flag = 'I';
          m.why = `モードの組み合わせ(${m.port.channel.mode} と ${dev.name} 側の ${port.channel.mode})では束ねられない`;
          return;
        }
        const ppo = poConfig(dev, port.channel.group);
        if (ppo && !l2Same(port, ppo)) {
          m.flag = 'I';
          m.why = `相手の ${dev.name} ${port.name} が suspended(設定が Port-channel${port.channel.group} と違う)`;
          return;
        }
        m.partner = `${dev.id}|${port.channel.group}`;
        m.peerDev = dev;
        m.peerGroup = port.channel.group;
        tally.set(m.partner, (tally.get(m.partner) || 0) + 1);
      });
      // 束ねる相手は1つ(同じスイッチの同じグループ)。いちばん多くつながっている相手を選ぶ
      let best = null;
      tally.forEach((n, k) => {
        if (best === null || n > tally.get(best)) best = k;
      });
      g.members.forEach((m) => {
        if (!m.partner) return;
        if (m.partner === best) {
          m.flag = 'P';
          g.up = true;
          g.peer = m.peerDev;
          g.peerGroup = m.peerGroup;
        } else {
          m.flag = 's';
          m.why = '同じグループのほかのポートと、つながっている相手が違う';
        }
      });
      if (g.po && g.po.shutdown) g.up = false;
      g.members.forEach((m) => flagOf.set(`${swId}|${m.port.id}`, { group: g.group, flag: m.flag }));
    });
  });
  net._ec = { groups: groupsBySw, flagOf };
  return net._ec;
}

// ---- EtherChannel の負荷分散(port-channel load-balance)----
// 実機と同じ考え方: アドレスの下3ビットで 0〜7 の「箱」を決め、箱を束ねた線に順番に割り当てる。
// 決めるのは送り出す側のスイッチなので、行きと帰りで違う線になることもある

const EC_METHODS = ['src-mac', 'dst-mac', 'src-dst-mac', 'src-ip', 'dst-ip', 'src-dst-ip'];
let ecLog = null; // ecFlows が、選んだ理由を集めるときだけ使う

function ecMethod(sw) {
  return EC_METHODS.includes(sw.ecLb) ? sw.ecLb : 'src-mac';
}

// IPv4 / IPv6 / MAC アドレスの下3ビット
function low3(addr) {
  return (addr.includes(':') ? parseInt(addr.split(':').pop() || '0', 16) : Number(addr.split('.').pop())) & 7;
}

/** f: { srcMac, dstMac, srcIp, dstIp }。IP の無いフレーム(ARP など)は、IP の方式でも MAC で決める */
function ecHash(method, f) {
  const ip = method.endsWith('ip') && Boolean(f.srcIp && f.dstIp);
  const [s, d] = ip ? [f.srcIp, f.dstIp] : [f.srcMac, f.dstMac];
  const [a, b] = [low3(s), low3(d)];
  const unit = ip ? 'IP' : 'MAC';
  const tail = (x) => `…${x.includes(':') ? x.split(':').pop() || '0' : `.${x.split('.').pop()}`}`;
  if (method.startsWith('src-dst')) return { bucket: a ^ b, calc: `送信元 ${unit} ${tail(s)} と宛先 ${unit} ${tail(d)} の下3ビット ${a} XOR ${b} = ${a ^ b}` };
  return method.startsWith('src') ? { bucket: a, calc: `送信元 ${unit} ${tail(s)} の下3ビット = ${a}` } : { bucket: b, calc: `宛先 ${unit} ${tail(d)} の下3ビット = ${b}` };
}

function ecActive(net, swId, group) {
  const g = (etherChannels(net).groups.get(swId) || new Map()).get(group);
  return g ? g.members.filter((m) => m.flag === 'P').map((m) => m.port) : [];
}

// 束ねたポートなら、そのグループ番号
function ecGroupOf(net, key) {
  const f = etherChannels(net).flagOf.get(`${deviceIdFromPortKey(key)}|${portIdFromPortKey(key)}`);
  return f && f.flag === 'P' ? f.group : null;
}

/** そのフレームを、束のどの線に出すか。@returns { method, bucket, index, count, port, text } / null(束ねていない) */
function ecPick(net, swId, group, f) {
  const act = ecActive(net, swId, group);
  if (!act.length || !f.srcMac || !f.dstMac) return null;
  const method = ecMethod(net.deviceMap.get(swId));
  const h = ecHash(method, f);
  const index = h.bucket % act.length;
  return { method, bucket: h.bucket, index, count: act.length, port: act[index], text: `${method}: ${h.calc} → ${act.length} 本で割った余り ${index} → ${act[index].name}` };
}

// path の i 番目(束から出るところ)を含む L2 区間の両端。フレームの MAC アドレスはこの2つのもの
function segEnds(net, path, i) {
  const edge = (from, step) => {
    for (let j = from; j >= 0 && j < path.length; j += step) {
      const { dev, port } = getPort(net, path[j]);
      if (isSviKey(net, path[j]) || isPoKey(net, path[j])) return path[j];
      if (dev && !isAirDevice(dev)) {
        if (dev.type !== 'switch') return path[j];
        if (port && port.routed) return receiverKey(net, path[j]);
      }
    }
    return path[step > 0 ? path.length - 1 : 0];
  };
  return [edge(i - 1, -1), edge(i + 1, 1)];
}

/**
 * 経路が束を通るところを、負荷分散で選ばれる線に差し替える(届くかどうかは変わらない)
 * ips: { src, dst } パケットの IP。dstMac: HSRP の仮想 MAC のように、宛先がポートの MAC と違うとき
 */
function ecRoute(net, path, ips, dstMac) {
  let res = path;
  for (let i = 0; i + 1 < path.length; i++) {
    const swId = deviceIdFromPortKey(path[i]);
    if (swId === deviceIdFromPortKey(path[i + 1])) continue;
    const group = ecGroupOf(net, path[i]);
    if (group === null) continue;
    // メンバーにポートセキュリティがあると線ごとに通る・通らないが変わるので、見つけた線のままにする
    const secured = ecActive(net, swId, group).some((p) => [p, getPort(net, net.cables.get(portKey(swId, p.id))).port].some((x) => x && x.psec && x.psec.enabled));
    if (secured) continue;
    const [start, end] = segEnds(net, path, i);
    const pick = ecPick(net, swId, group, { srcMac: keyMac(net, start), dstMac: dstMac || keyMac(net, end), srcIp: ips && ips.src, dstIp: ips && ips.dst });
    if (!pick) continue;
    const from = portKey(swId, pick.port.id);
    if (from !== path[i]) {
      if (res === path) res = path.slice();
      res[i] = from;
      res[i + 1] = net.cables.get(from);
    }
    if (ecLog) ecLog.set(`${from}|${start}|${end}`, pick);
  }
  return res;
}

// 行きの逆をたどる返事(WS3 から戻るとき)。線は返す側のスイッチが選び直す
function ecReply(net, path, src, dst) {
  return ecRoute(net, reversePath(path), { src, dst });
}

// net.pkt を使わない判定(DNS・インターネット宛てなど)でも、線を選ぶための IP を渡す
function withFlow(net, src, dst, fn) {
  const prev = net.flow;
  net.flow = { src, dst };
  try {
    return fn();
  } finally {
    net.flow = prev;
  }
}

/** 画面・show 用: 束ねた線ごとの受け持ちの箱。load は show etherchannel port-channel の Load(16進) */
function ecLoads(devices, connections, swId, group) {
  const act = ecActive(makeNet(devices, connections), swId, group);
  return act.map((p, i) => {
    const buckets = [0, 1, 2, 3, 4, 5, 6, 7].filter((b) => b % act.length === i);
    return { id: p.id, name: p.name, buckets, load: buckets.reduce((n, b) => n + 2 ** b, 0).toString(16).toUpperCase().padStart(2, '0') };
  });
}

/** test etherchannel load-balance 用 */
function ecTest(devices, connections, swId, group, f) {
  return ecPick(makeNet(devices, connections), swId, group, { srcMac: '00:00:00:00:00:00', dstMac: '00:00:00:00:00:00', ...f });
}

/**
 * PC・サーバーどうしの通信が、このスイッチから束のどの線に出るか
 * @returns { list: [{ group, port, portId, from, to, bucket, text }], cut(多すぎて途中でやめた) }
 */
function ecFlows(devices, connections, swId) {
  const MAX_PAIRS = 150;
  const hosts = devices.filter((d) => ['pc', 'server'].includes(d.type) && isValidIp(d.ports[0].ip));
  const list = [];
  const prev = { quiet: quietProbe, log: ecLog };
  let pairs = 0;
  quietProbe = true;
  try {
    hosts.forEach((a, i) => hosts.slice(i + 1).forEach((b) => {
      pairs += 1;
      if (pairs > MAX_PAIRS) return;
      ecLog = new Map();
      const r = pingCheck(devices, connections, a.id, b.id);
      if (!r.success) return;
      const net = makeNet(devices, connections);
      [[r.portPath, a, b], [r.replyPortPath, b, a]].forEach(([path, s, d]) => (path || []).forEach((k, n) => {
        if (deviceIdFromPortKey(k) !== swId || !path[n + 1] || deviceIdFromPortKey(path[n + 1]) === swId) return;
        const group = ecGroupOf(net, k);
        if (group === null) return;
        const pick = ecLog.get(`${k}|${segEnds(net, path, n).join('|')}`);
        list.push({ group, port: getPort(net, k).port.name, portId: portIdFromPortKey(k), from: s.name, to: d.name, bucket: pick ? pick.bucket : null, text: pick ? pick.text : '' });
      }));
    }));
  } finally {
    quietProbe = prev.quiet;
    ecLog = prev.log;
  }
  return { list, cut: pairs > MAX_PAIRS };
}

// ---- STP(PVST+。VLAN ごとに計算する)----

const STP_DEFAULT_PRIORITY = 32768;

function bridgePriority(sw, vlan) {
  const p = sw.stp && sw.stp.priorities ? sw.stp.priorities[vlan] : undefined;
  return Number.isInteger(p) ? p : STP_DEFAULT_PRIORITY;
}

// ブリッジID = プライオリティ(+ VLAN 番号 = sys-id-ext)と MAC アドレス
function bridgeId(sw, vlan) {
  return { prio: bridgePriority(sw, vlan) + vlan, mac: macFromId(`${sw.id}/bridge`) };
}

function cmpBid(a, b) {
  if (a.prio !== b.prio) return a.prio - b.prio;
  return a.mac < b.mac ? -1 : a.mac > b.mac ? 1 : 0;
}

function cmpVec(a, b) {
  for (let i = 0; i < a.length; i++) {
    const d = typeof a[i] === 'object' ? cmpBid(a[i], b[i]) : a[i] - b[i];
    if (d !== 0) return d;
  }
  return 0;
}

function stpEnabled(sw, vlan) {
  return !(sw.stp && (sw.stp.disabled || []).includes(vlan));
}

// 既定のコスト(802.1D の short 方式): FastEthernet 19、GigabitEthernet 4。束ねると下がる
function stpDefaultCost(name, count = 1) {
  const gi = /^Gi/i.test(name);
  const table = gi ? [4, 3, 2, 2] : [19, 12, 9, 8];
  return table[Math.min(count, 4) - 1];
}

function stpPortCfg(p) {
  return Object.assign({ portfast: false, bpduguard: false, cost: null, priority: 128 }, p.stp);
}

// STP が見るポート(束ねたメンバーは Port-channel 1つにまとめる)
function stpLogicalPorts(net, sw, vlan) {
  const ec = etherChannels(net);
  const list = [];
  sw.ports.forEach((p, i) => {
    const f = ec.flagOf.get(`${sw.id}|${p.id}`);
    if (f && (f.flag === 'P' || f.flag === 's')) return;
    if (!net.cables.get(portKey(sw.id, p.id)) || dot1xBlocked(p)) return; // 認証前のポートは BPDU も通さない
    if (switchEgress(p, vlan) === undefined) return;
    const c = stpPortCfg(p);
    list.push({ id: p.id, name: p.name, cfg: p, sc: c, num: i + 1, members: [p], cost: c.cost || stpDefaultCost(p.name) });
  });
  const groups = ec.groups.get(sw.id);
  if (groups) {
    groups.forEach((g) => {
      const bundled = g.members.filter((m) => m.flag === 'P').map((m) => m.port);
      if (!bundled.length || !g.po || g.po.shutdown) return;
      if (switchEgress(g.po, vlan) === undefined) return;
      const c = stpPortCfg(g.po);
      list.push({ id: `po${g.group}`, name: `Po${g.group}`, cfg: g.po, sc: c, num: 64 + g.group, members: bundled, cost: c.cost || stpDefaultCost(bundled[0].name, bundled.length) });
    });
  }
  return list;
}

function stpPortId(lp) {
  return lp.sc.priority * 1000 + lp.num;
}

/**
 * VLAN 1つ分の STP を計算する(net ごと・VLAN ごとに1回)
 * 手順は実機と同じ: ルートブリッジ選出 → ルートポート → 指定ポート → 残りはブロック(Altn)
 * STP を止めた VLAN(no spanning-tree vlan)でループがあると、ブロードキャストストームになる
 */
function stpVlan(net, vlan) {
  if (!net._stp) net._stp = new Map();
  if (net._stp.has(vlan)) return net._stp.get(vlan);
  const nodes = [];
  net.devices.filter((d) => d.type === 'switch' && switchHasVlan(d, vlan)).forEach((sw) => {
    nodes.push({ sw, on: stpEnabled(sw, vlan), bid: bridgeId(sw, vlan), lps: stpLogicalPorts(net, sw, vlan), cost: Infinity, root: null, rootPort: null });
  });
  const lpOf = new Map();
  nodes.forEach((n) => n.lps.forEach((lp) => {
    lp.node = n;
    lp.members.forEach((m) => lpOf.set(`${n.sw.id}|${m.id}`, lp));
  }));
  // 相手のポート(同じ VLAN が線の上で通じる場合だけ BPDU が届く)
  nodes.forEach((n) => n.lps.forEach((lp) => {
    lp.peer = null;
    const { dev, port } = getPort(net, net.cables.get(portKey(n.sw.id, lp.members[0].id)));
    if (!dev || !port || dev.type !== 'switch') return;
    const plp = lpOf.get(`${dev.id}|${port.id}`);
    if (!plp) return;
    if (switchIngress(dev, plp.cfg, switchEgress(lp.cfg, vlan)) !== vlan) return;
    lp.peer = plp;
  }));

  // セグメント(BPDU が届く範囲): ふつうは1本のリンク。STP を止めたスイッチは BPDU をそのまま流すので、
  // その先にある STP のポートはまとめて1つのセグメント(ハブでつないだのと同じ)になる
  const offGroup = new Map();
  nodes.filter((n) => !n.on).forEach((n) => {
    if (offGroup.has(n)) return;
    const q = [n];
    offGroup.set(n, n);
    while (q.length) {
      const x = q.shift();
      x.lps.forEach((lp) => {
        const p = lp.peer;
        if (p && !p.node.on && !offGroup.has(p.node)) {
          offGroup.set(p.node, n);
          q.push(p.node);
        }
      });
    }
  });
  const segs = new Map();
  nodes.filter((n) => n.on).forEach((n) => n.lps.forEach((lp) => {
    const p = lp.peer;
    if (!p) return;
    const key = p.node.on
      ? [`${n.sw.id}|${lp.id}`, `${p.node.sw.id}|${p.id}`].sort().join('~')
      : `off:${offGroup.get(p.node).sw.id}`;
    if (!segs.has(key)) segs.set(key, []);
    segs.get(key).push(lp);
  }));
  segs.forEach((list) => {
    if (list.length < 2) return; // 相手に STP のスイッチがいない → エッジ扱い
    list.forEach((lp) => { lp.seg = list; });
  });

  // STP が動いているスイッチのかたまりごとに、ルートブリッジを選ぶ
  const seen = new Set();
  nodes.forEach((start) => {
    if (!start.on || seen.has(start)) return;
    const comp = [];
    const q = [start];
    seen.add(start);
    while (q.length) {
      const x = q.shift();
      comp.push(x);
      x.lps.forEach((lp) => (lp.seg || []).forEach((o) => {
        if (seen.has(o.node)) return;
        seen.add(o.node);
        q.push(o.node);
      }));
    }
    const root = comp.reduce((a, b) => (cmpBid(b.bid, a.bid) < 0 ? b : a));
    comp.forEach((n) => {
      n.root = root;
      n.cost = n === root ? 0 : Infinity;
    });
    // ルートまでのコスト(いちばん安い道)
    const done = new Set();
    for (;;) {
      let cur = null;
      comp.forEach((n) => {
        if (!done.has(n) && n.cost < Infinity && (!cur || n.cost < cur.cost)) cur = n;
      });
      if (!cur) break;
      done.add(cur);
      cur.lps.forEach((lp) => (lp.seg || []).forEach((o) => {
        if (o.node === cur) return;
        const c = cur.cost + o.cost;
        if (c < o.node.cost) o.node.cost = c;
      }));
    }
  });
  // セグメントごとの指定ポート: ルートまでのコスト → ブリッジID → ポートID が小さいもの
  segs.forEach((list) => {
    if (list.length < 2) return;
    let best = null;
    let bv = null;
    list.forEach((lp) => {
      const v = [lp.node.cost, lp.node.bid, stpPortId(lp)];
      if (!bv || cmpVec(v, bv) < 0) {
        bv = v;
        best = lp;
      }
    });
    list.forEach((lp) => { lp.desig = best; });
  });
  // ルートポート: (相手の指定ポートから見た)コスト → 相手のブリッジID → 相手のポートID → 自分のポートID
  nodes.forEach((n) => {
    if (!n.on || n.root === n) return;
    let bv = null;
    n.lps.forEach((lp) => {
      const d = lp.desig;
      if (!d || d.node === n) return;
      const v = [d.node.cost + lp.cost, d.node.bid, stpPortId(d), stpPortId(lp)];
      if (!bv || cmpVec(v, bv) < 0) {
        bv = v;
        n.rootPort = lp;
      }
    });
  });

  // ポートの役割
  nodes.forEach((n) => n.lps.forEach((lp) => {
    lp.edge = !lp.peer;
    if (!n.on || !lp.seg) {
      lp.role = 'Desg';
      lp.state = 'FWD';
    } else if (n.rootPort === lp) {
      lp.role = 'Root';
      lp.state = 'FWD';
    } else if (lp.desig === lp) {
      lp.role = 'Desg';
      lp.state = 'FWD';
    } else {
      lp.role = lp.desig.node === n ? 'Back' : 'Altn';
      lp.state = 'BLK';
    }
  }));

  // ループが残っていないか(転送しているリンクだけで輪ができたらストーム)
  const parent = new Map(nodes.map((n) => [n, n]));
  const find = (n) => {
    while (parent.get(n) !== n) n = parent.get(n);
    return n;
  };
  const loopRoots = new Set();
  nodes.forEach((n) => n.lps.forEach((lp) => {
    const p = lp.peer;
    if (!p || lp.state !== 'FWD' || p.state !== 'FWD') return;
    // 1本のリンクは両側から見えるので、片側だけ数える
    if (n.sw.id > p.node.sw.id || (n === p.node && lp.num > p.num)) return;
    const a = find(n);
    const b = find(p.node);
    if (a === b) loopRoots.add(a);
    else parent.set(a, b);
  }));
  const storm = new Set();
  if (loopRoots.size) {
    const roots = new Set([...loopRoots].map(find));
    nodes.forEach((n) => {
      if (roots.has(find(n))) storm.add(n.sw.id);
    });
  }

  const ports = new Map();
  nodes.forEach((n) => n.lps.forEach((lp) => lp.members.forEach((m) => ports.set(`${n.sw.id}|${m.id}`, lp))));
  const res = { vlan, nodes, ports, storm };
  net._stp.set(vlan, res);
  return res;
}

// このポートでフレームを止めるか(理由を返す。通すなら null)
function l2PortBlocked(net, sw, portId, vlan) {
  if (sw.dot1x && sw.dot1x.enabled && dot1xBlocked(sw.ports.find((p) => p.id === portId))) return 'dot1x';
  const f = etherChannels(net).flagOf.get(`${sw.id}|${portId}`);
  if (f && f.flag === 's') return 'suspended';
  const s = stpVlan(net, vlan);
  if (s.storm.has(sw.id)) {
    net.stormVlans = net.stormVlans || new Set();
    net.stormVlans.add(vlan);
    return 'storm';
  }
  const lp = s.ports.get(`${sw.id}|${portId}`);
  return lp && lp.state === 'BLK' ? 'blocked' : null;
}

// BPDU ガード: BPDU(スイッチ)を受けたポートを err-disabled にする。止まったら shutdown → no shutdown まで戻らない
function updateErrDisable(devices, connections) {
  const tripped = [];
  connections.forEach((c) => {
    [[c.fromDevice, c.fromPort, c.toDevice, c.toPort], [c.toDevice, c.toPort, c.fromDevice, c.fromPort]].forEach(([a, ap, b, bp]) => {
      const me = findDevice(devices, a);
      const peer = findDevice(devices, b);
      if (!me || !peer || me.type !== 'switch' || peer.type !== 'switch') return;
      const port = me.ports.find((p) => p.id === ap);
      const pp = peer.ports.find((p) => p.id === bp);
      if (!port || !pp || port.errdis || port.shutdown || pp.shutdown || pp.errdis) return;
      if (!(port.stp && port.stp.bpduguard) || port.routed || pp.routed) return; // routed port は BPDU を出さない
      port.errdis = 'bpduguard';
      tripped.push({ device: me, port, reason: 'bpduguard', action: 'shutdown' });
    });
  });
  tripped.push(...updatePortSecurity(devices, connections));
  return tripped;
}

// show spanning-tree 用
function stpInfo(devices, connections, swId) {
  const net = makeNet(devices, connections);
  const sw = net.deviceMap.get(swId);
  const list = [];
  sw.vlans.map((v) => v.id).sort((a, b) => a - b).forEach((vlan) => {
    const s = stpVlan(net, vlan);
    const n = s.nodes.find((x) => x.sw.id === swId);
    if (!n || !n.lps.length) return;
    list.push({
      vlan,
      enabled: n.on,
      isRoot: n.on && n.root === n,
      rootBid: n.on ? n.root.bid : n.bid,
      rootName: n.on ? n.root.sw.name : sw.name,
      cost: n.on ? n.cost : 0,
      rootPort: n.rootPort ? { name: n.rootPort.name, num: n.rootPort.num } : null,
      bid: n.bid,
      priority: bridgePriority(sw, vlan),
      storm: s.storm.has(swId),
      ports: n.lps.map((lp) => ({
        id: lp.id,
        name: lp.name,
        role: lp.role,
        state: lp.state,
        cost: lp.cost,
        prio: lp.sc.priority,
        num: lp.num,
        edge: lp.sc.portfast && lp.edge,
        peer: lp.peer ? `${lp.peer.node.sw.name} ${lp.peer.name}` : '',
      })).sort((a, b) => a.num - b.num),
    });
  });
  return list;
}

// show etherchannel summary 用
function etherChannelInfo(devices, connections, swId) {
  const net = makeNet(devices, connections);
  const groups = etherChannels(net).groups.get(swId);
  if (!groups) return [];
  return [...groups.values()].sort((a, b) => a.group - b.group).map((g) => ({
    group: g.group,
    up: g.up,
    protocol: g.protocol,
    peer: g.peer ? g.peer.name : '',
    peerGroup: g.peerGroup,
    po: g.po,
    members: g.members.map((m) => ({ id: m.port.id, name: m.port.name, mode: m.port.channel.mode, flag: m.flag, why: m.why })),
  }));
}

// 画面表示用: スイッチの各ポートの STP / EtherChannel の状態
function switchPortViews(devices, connections) {
  const net = makeNet(devices, connections);
  const ec = etherChannels(net);
  const views = new Map();
  net.devices.filter((d) => d.type === 'switch').forEach((sw) => {
    sw.ports.forEach((p) => {
      const blk = [];
      const vlans = p.mode === 'trunk' ? sw.vlans.map((v) => v.id).filter((v) => trunkAllows(p, v)) : [accessVlanOf(p)];
      vlans.forEach((vlan) => {
        if (!switchHasVlan(sw, vlan)) return;
        const lp = stpVlan(net, vlan).ports.get(`${sw.id}|${p.id}`);
        if (lp && lp.state === 'BLK') blk.push(vlan);
      });
      const f = ec.flagOf.get(`${sw.id}|${p.id}`);
      views.set(`${sw.id}|${p.id}`, { blk, ec: f ? f.flag : null, group: f ? f.group : null });
    });
  });
  const bundles = [];
  ec.groups.forEach((groups, swId) => groups.forEach((g) => {
    if (!g.up) return;
    bundles.push({ swId, group: g.group, peerId: g.peer.id, peerGroup: g.peerGroup, ports: g.members.filter((m) => m.flag === 'P').map((m) => m.port.id) });
  }));
  return { views, bundles };
}

// 機器の設定パネル用のまとめ
function stpSummary(devices, connections, swId) {
  return { stp: stpInfo(devices, connections, swId), ec: etherChannelInfo(devices, connections, swId) };
}

// ---- L3インターフェース ----

// サブインターフェースの番号(Gi0/0.10 の 10)。GUIで作ったものは dot1Q のVLAN番号と同じ
function subifNum(s) {
  return Number.isInteger(s.num) ? s.num : s.vlan;
}

// 物理ポート(タグなし)・サブインターフェース(dot1Qタグ付き)・WS3のLAN/Wi-Fiを「L3インターフェース」として列挙
function l3Interfaces(device) {
  const list = [];
  if (device.type === 'switch') {
    (device.svis || []).forEach((v) => {
      if (v.shutdown || !isValidIp(v.ip) || !switchHasVlan(device, v.vlan)) return;
      list.push({ deviceId: device.id, portId: `vlan${v.vlan}`, tag: null, ip: v.ip, mask: v.mask, label: `${device.name} Vlan${v.vlan}`, ifName: `Vlan${v.vlan}` });
    });
    (device.portChannels || []).filter((po) => po.routed && !po.shutdown && isValidIp(po.ip)).forEach((po) => {
      list.push({ deviceId: device.id, portId: `po${po.id}`, tag: null, ip: po.ip, mask: po.mask, label: `${device.name} Po${po.id}`, ifName: `Po${po.id}` });
    });
    device.ports.filter((p) => p.routed && !p.channel && !p.shutdown && isValidIp(p.ip)).forEach((p) => {
      list.push({ deviceId: device.id, portId: p.id, tag: null, ip: p.ip, mask: p.mask, label: `${device.name} ${p.name}`, ifName: p.name });
    });
    return list;
  }
  if (device.type === 'satellite' || device.type === 'internet') return list;
  if (device.type === 'ws3') {
    const w = device.ws3;
    if (isValidIp(w.lan.ip)) list.push({ deviceId: device.id, portId: 'p0', tag: null, ip: w.lan.ip, mask: w.lan.mask, label: `${device.name} LAN` });
    if (isValidIp(w.wlan.ip)) list.push({ deviceId: device.id, portId: 'wlan', tag: null, ip: w.wlan.ip, mask: w.wlan.mask, label: `${device.name} Wi-Fi` });
    return list;
  }
  device.ports.forEach((p) => {
    if (isValidIp(p.ip) && !p.shutdown) {
      list.push({ deviceId: device.id, portId: p.id, tag: null, ip: p.ip, mask: p.mask, label: `${device.name} ${p.name}`, ifName: p.name });
    }
  });
  if (device.type === 'router') {
    (device.subinterfaces || []).forEach((s) => {
      const parent = device.ports.find((p) => p.id === s.parentPort);
      if (parent && !parent.shutdown && isValidIp(s.ip) && Number.isInteger(s.vlan)) {
        const ifName = `${parent.name}.${subifNum(s)}`;
        list.push({ deviceId: device.id, portId: s.parentPort, tag: s.vlan, ip: s.ip, mask: s.mask, label: `${device.name} ${ifName}`, ifName });
      }
    });
  }
  return list;
}

function findInterfacesByIp(net, ip) {
  const result = [];
  net.devices.forEach((d) => {
    l3Interfaces(d).forEach((i) => {
      if (i.ip === ip) result.push(i);
    });
  });
  return result.concat(hsrpVips(net).filter((v) => v.ip === ip));
}

// ---- HSRP ----
// インターフェースの設定 cfg.hsrp = { version: 1|2, groups: [{ group, vip, priority, preempt, track: [{ ifName, dec }],
//                                    state(前に決まった役。preempt の判定に使う), changes(役が変わった回数) }] }

function newHsrpGroup(group) {
  return { group, vip: '', priority: 100, preempt: false, track: [], state: '', changes: 0 };
}

// グループ番号から決まる仮想 MAC(v1: 0000.0c07.acXX / v2: 0000.0c9f.fXXX)
function hsrpMac(version, group) {
  const hex = version === 2 ? `00000c9ff${group.toString(16).padStart(3, '0')}` : `00000c07ac${group.toString(16).padStart(2, '0')}`;
  return hex.match(/../g).join(':');
}

function hsrpAclBlock(to, from) {
  if (!to.cfg.aclIn) return null;
  const dst = from.version === 2 ? '224.0.0.102' : '224.0.0.2';
  const v = aclEvaluate(to.r, to.cfg.aclIn, { proto: 'udp', src: from.i.ip, dst, srcPort: 1985, dstPort: 1985 });
  return v.permit ? null : `${to.r.name} ${to.i.ifName} の ACL ${to.cfg.aclIn}(in)が HSRP の Hello(${from.i.ip} → ${dst} UDP/1985)を拒否しているため、相手が見えていません`;
}

// 監視しているインターフェースが up か(サブインターフェースは親のポートで見る)
function hsrpTracks(net, r, g) {
  return g.track.map((t) => {
    const x = l3Configs(r).find((y) => y.name === t.ifName) || r.ports.map((p) => ({ name: p.name, portId: p.id })).find((y) => y.name === t.ifName.split('.')[0]);
    return { ...t, up: Boolean(x) && portStatus(net.devices, net.connections, r.id, x.portId) === 'up' };
  });
}

/**
 * 今の構成での HSRP の役を決める(設定は書き換えない。前の役は g.state を見る)
 * @returns { rows: [{ r, i, cfg, g, version, prio, state, active, standby, tracks, up, why }], issues: [{ routers, text }] }
 */
function hsrpState(net) {
  if (net._hsrp) return net._hsrp;
  const rows = [];
  const issues = [];
  net.devices.filter(canRoute).forEach((r) => {
    const isUp = (portId) => portStatus(net.devices, net.connections, r.id, portId) === 'up';
    l3Interfaces(r).filter((i) => isValidIp(i.mask)).forEach((i) => {
      const cfg = ifConfigOf(r, i.portId, i.tag);
      ((cfg && cfg.hsrp && cfg.hsrp.groups) || []).forEach((g) => {
        const tracks = hsrpTracks(net, r, g);
        const prio = Math.max(0, g.priority - tracks.filter((t) => !t.up).reduce((s, t) => s + t.dec, 0));
        const row = { r, i, cfg, g, version: cfg.hsrp.version === 2 ? 2 : 1, prio, tracks, state: 'Init', active: null, standby: null, why: '' };
        row.up = isUp(i.portId);
        if (!row.up) row.why = 'インターフェースが down';
        else if (!isValidIp(g.vip)) row.why = '仮想 IP(standby ip)が未設定';
        else if (!sameSubnet(i.ip, i.mask, g.vip)) row.why = `仮想 IP ${g.vip} がこのインターフェースのネットワークの外`;
        rows.push(row);
      });
    });
  });

  // Hello が届く相手どうしでグループを作る
  const live = rows.filter((x) => !x.why);
  const heard = (a, b) => { // a の Hello が b に届くか(IP パケットなので、IP ソースガードも見る)
    const path = l2Search(net, portKey(a.r.id, a.i.portId), a.i.tag, ifaceTarget(b.i));
    return Boolean(path) && !ipsgHeld(net, path, portKey(a.r.id, a.i.portId), a.i.tag, a.i.ip);
  };
  const wired = (a, b) => heard(a, b) && heard(b, a);
  const done = new Set();
  live.forEach((first) => {
    if (done.has(first)) return;
    const members = [first];
    done.add(first);
    live.forEach((x) => {
      if (done.has(x) || x.r === first.r || x.g.group !== first.g.group || x.version !== first.version) return;
      if (!sameSubnet(first.i.ip, first.i.mask, x.i.ip) || !wired(first, x)) return;
      const blk = hsrpAclBlock(first, x) || hsrpAclBlock(x, first);
      if (blk) {
        issues.push({ routers: [first.r.id, x.r.id], text: blk });
        return;
      }
      members.push(x);
      done.add(x);
    });
    // 優先度が高い方。同じなら IP アドレスが大きい方
    const better = (a, b) => b.prio - a.prio || ipToInt(b.i.ip) - ipToInt(a.i.ip);
    const sorted = members.slice().sort(better);
    let active = sorted.find((m) => m.g.state === 'Active') || sorted[0];
    // 今の Active より優先度が高くても、preempt が無ければ交代しない
    const challenger = sorted.find((m) => m !== active && m.g.preempt && m.prio > active.prio);
    if (challenger) active = challenger;
    const standby = sorted.find((m) => m !== active) || null;
    members.forEach((m) => {
      m.state = m === active ? 'Active' : m === standby ? 'Standby' : 'Listen';
      m.active = active;
      m.standby = standby;
      if (m.prio > active.prio) issues.push({ routers: [m.r.id], text: `${m.r.name} ${m.i.ifName} グループ ${m.g.group}: 優先度 ${m.prio} は今の Active ${active.r.name}(${active.prio})より高いのに、preempt が無いので交代しません` });
      if (m.g.vip !== active.g.vip) issues.push({ routers: [m.r.id, active.r.id], text: `グループ ${m.g.group} の仮想 IP が違います(${active.r.name}: ${active.g.vip} / ${m.r.name}: ${m.g.vip})` });
    });
  });
  // 同じ仮想 IP なのに別のグループ・バージョンになっていて、両方 Active
  const act = live.filter((x) => x.state === 'Active');
  act.forEach((a, k) => act.slice(k + 1).forEach((b) => {
    if (a.g.vip !== b.g.vip || a.r === b.r || !wired(a, b)) return;
    const why = a.g.group !== b.g.group ? `グループ番号が違う(${a.g.group} / ${b.g.group})` : a.version !== b.version ? `バージョンが違う(v${a.version} / v${b.version})` : '';
    if (why) issues.push({ routers: [a.r.id, b.r.id], text: `${a.r.name} と ${b.r.name} が両方とも仮想 IP ${a.g.vip} の Active になっています。${why}ため、お互いを相手と見ていません` });
  }));
  net._hsrp = { rows, issues };
  return net._hsrp;
}

// 仮想 IP を、今 Active のルーターのインターフェースとして返す(返事に使う MAC は仮想 MAC)
function hsrpVips(net) {
  if (!net.devices.some((d) => canRoute(d) && (d.ports.some((p) => p.hsrp) || (d.subinterfaces || []).some((s) => s.hsrp) || (d.svis || []).concat(d.portChannels || []).some((v) => v.hsrp)))) return [];
  return hsrpState(net).rows.filter((x) => x.state === 'Active').map((x) => ({
    ...x.i,
    ip: x.g.vip,
    realIp: x.i.ip,
    mac: hsrpMac(x.version, x.g.group),
    hsrp: x.g.group,
    label: `${x.r.name} ${x.i.ifName}(HSRP の仮想 IP)`,
  }));
}

// 仮想 IP として設定されているのに Active がいないときの説明
function hsrpNoActive(net, ip) {
  const rows = hsrpState(net).rows.filter((x) => x.g.vip === ip);
  if (!rows.length) return '';
  return `${ip} は HSRP の仮想 IP ですが、Active のルーターがいません(${rows.map((x) => `${x.r.name} ${x.i.ifName}: ${x.why}`).join('、')})`;
}

/**
 * HSRP の役を決め直して、設定に覚えさせる
 * @returns [{ device, ifName, group, vip, from, to }] 変わった役
 */
function updateHsrp(devices, connections) {
  const changed = [];
  const rows = hsrpState(makeNet(devices, connections)).rows;
  const now = new Map(rows.map((x) => [x.g, x]));
  devices.filter((d) => d.type === 'router' || isL3Switch(d)).forEach((device) => {
    l3Configs(device).forEach(({ name, cfg }) => {
      ((cfg.hsrp && cfg.hsrp.groups) || []).forEach((g) => {
        const x = now.get(g);
        const to = x ? x.state : 'Init';
        const from = g.state || 'Init';
        g.state = to;
        if (from === to) return;
        g.changes = (g.changes || 0) + 1;
        changed.push({ device, ifName: name, group: g.group, vip: g.vip, from, to });
      });
    });
  });
  return changed;
}

// show standby・設定パネル用。設定した全部のグループを返す(shutdown 中なども Init として出す)
function hsrpInfo(devices, connections, routerId) {
  const device = findDevice(devices, routerId);
  const net = makeNet(devices, connections);
  const st = hsrpState(net);
  const list = [];
  const add = (cfg, ifName) => ((cfg.hsrp && cfg.hsrp.groups) || []).slice().sort((a, b) => a.group - b.group).forEach((g) => {
    const x = st.rows.find((y) => y.g === g);
    const version = cfg.hsrp.version === 2 ? 2 : 1;
    const peer = (m) => (m ? { ip: m.i.ip, prio: m.prio, name: m.r.name, local: m.r === device } : null);
    list.push({
      ifName, version, group: g.group, vip: g.vip, configured: g.priority, preempt: g.preempt, changes: g.changes || 0,
      mac: hsrpMac(version, g.group),
      prio: x ? x.prio : g.priority,
      tracks: x ? x.tracks : hsrpTracks(net, device, g),
      state: x ? x.state : 'Init',
      why: x ? x.why : !canRoute(device) ? 'ip routing が無効' : 'インターフェースが down か、IP アドレスが未設定',
      active: x ? peer(x.active) : null,
      standby: x ? peer(x.standby) : null,
    });
  });
  l3Configs(device).forEach((x) => add(x.cfg, x.name));
  return { list, issues: [...new Set(st.issues.filter((x) => x.routers.includes(routerId)).map((x) => x.text))] };
}

function ifaceTarget(iface) {
  const key = portKey(iface.deviceId, iface.portId);
  const hit = (k, tag) => k === key && tag === iface.tag;
  hit.mac = iface.mac || null; // HSRP の仮想 IP 宛てなら仮想 MAC
  return hit;
}

function hostIface(device) {
  const p = device.ports[0];
  return { deviceId: device.id, portId: p.id, tag: null, ip: p.ip, mask: p.mask, label: device.name };
}

function isGatewayDevice(device) {
  return Boolean(device) && (device.type === 'router' || device.type === 'ws3' || isL3Switch(device));
}

// ---- DHCP (WS3 の LAN/Wi-Fi、または DHCP プールを設定したルーターがアドレスを配る) ----

// ルーターのプールのうち、ip が入るネットワークのもの
function dhcpPoolFor(router, ip) {
  return ((router.dhcp && router.dhcp.pools) || []).find((p) => isValidIp(p.network) && isValidIp(p.mask) && isValidIp(ip) && ipInNetwork(ip, p.network, p.mask)) || null;
}

function dhcpExcluded(router, ip) {
  const n = ipToInt(ip);
  return ((router.dhcp && router.dhcp.excluded) || []).some((e) => n >= ipToInt(e.start) && n <= ipToInt(e.end || e.start));
}

/**
 * PC の Discover が届く DHCP サーバー(WS3 の LAN・ルーターのプール・リレーの先)を全部調べる
 * ルーターは、受けたインターフェースのネットワーク用のプールがあれば自分で配り、無ければ ip helper-address へ中継(リレー)する
 * リレーは「ルーター → サーバー」と「サーバー → giaddr(PC 側のインターフェースのIP)」の両方の経路が要る
 * 複数いるときは、近い(通る線が少ない)ほうの Offer が先に届いて、PC はそれを使う。同じ近さなら機器の並び順
 * @returns { ok, message, list: [候補], cands: [ok も ng も全部] }
 *   候補: { ok, why, key, ws3 | server/pool/relay, recvIf, serverIp, path, up(スヌーピングの結果), far }
 */
function dhcpFind(net, startKey) {
  const cands = [];
  const add = (c) => {
    cands.push({ ...c, ok: !c.why, key: `${c.recvIf.deviceId}|${c.recvIf.portId}|${c.recvIf.tag}|${c.serverIp || ''}`, far: simTxOf(net, c.path).length + (c.more || 0) });
  };
  net.devices.filter((d) => d.type === 'ws3').forEach((ws3) => {
    const path = l2Search(net, startKey, null, (k, t) => k === portKey(ws3.id, 'p0') && t === null);
    if (!path) return;
    const up = snoopUp(net, path, startKey);
    const recvIf = l3Interfaces(ws3).find((i) => i.portId === 'p0') || { deviceId: ws3.id, portId: 'p0', tag: null, ip: ws3.ws3.lan.ip, ifName: 'LAN' };
    add({ ws3, recvIf, serverIp: ws3.ws3.lan.ip, path, up, why: up.block, snoop: Boolean(up.block) });
  });
  for (const r of net.devices.filter((d) => d.type === 'router' || isL3Switch(d))) {
    for (const gi of l3Interfaces(r)) {
      const path = isValidIp(gi.mask) && l2Search(net, startKey, null, ifaceTarget(gi));
      if (!path) continue;
      const base = { recvIf: gi, path, up: { block: '', opt82: null, seen: [] } };
      if (r.dhcp.disabled) {
        add({ ...base, why: `${r.name} は no service dhcp で DHCP(サーバーもリレーも)を止めています` });
        continue;
      }
      const cfg = ifConfigOf(r, gi.portId, gi.tag);
      const helpers = (cfg && cfg.helpers) || [];
      const local = dhcpPoolFor(r, gi.ip);
      if (!local && helpers.length && !canRoute(r)) {
        add({ ...base, why: `${r.name} は ip routing が無効なので、ip helper-address があっても中継できません` });
        continue;
      }
      if (!local && !helpers.length) {
        add({ ...base, why: `${r.name} ${gi.ifName} で受けましたが、${gi.ip} のネットワーク用の DHCP プールも ip helper-address もありません` });
        continue;
      }
      // DHCP スヌーピングで届かないか、オプション82で捨てられるか(js/snoop.js)
      base.up = snoopUp(net, path, startKey);
      const stop = base.up.block || snoopOpt82Block(net, r, cfg, gi.ifName, base.up.opt82);
      if (stop) {
        add({ ...base, why: stop, snoop: true });
        continue;
      }
      if (local) {
        add({ ...base, server: r, pool: local, serverIp: gi.ip, relay: null });
        continue;
      }
      for (const h of helpers) {
        const ng = (why, snoop) => add({ ...base, serverIp: h, why, snoop });
        const owner = findInterfacesByIp(net, h)[0];
        const sdev = owner && net.deviceMap.get(owner.deviceId);
        if (!sdev) {
          ng(`${r.name} ${gi.ifName} の ip helper-address ${h} を持つ機器がありません`);
          continue;
        }
        if (!sdev.dhcp || !sdev.dhcp.pools || !sdev.dhcp.pools.length || sdev.dhcp.disabled) {
          ng(`ip helper-address ${h}(${sdev.name})は DHCP サーバーとして動いていません`);
          continue;
        }
        const { result: go, trace: goTrace } = dhcpTracePing(net, r.id, h);
        if (!go.success) {
          ng(`${r.name} から DHCP サーバー ${h} に中継できません: ${go.message}`);
          continue;
        }
        const pool = dhcpPoolFor(sdev, gi.ip);
        if (!pool) {
          ng(`DHCP サーバー ${sdev.name} に、giaddr ${gi.ip}(${r.name} ${gi.ifName})のネットワーク用のプールがありません`);
          continue;
        }
        const { result: back, trace: backTrace } = dhcpTracePing(net, sdev.id, gi.ip);
        if (!back.success) {
          ng(`DHCP サーバー ${sdev.name} から返事の宛先 ${gi.ip}(giaddr)に戻れません: ${back.message}`);
          continue;
        }
        const held = snoopRelayBlock(net, go.portPath, goTrace, 'リレーした Discover') || snoopRelayBlock(net, back.portPath, backTrace, 'DHCP サーバーの返事');
        if (held) {
          ng(held, true);
          continue;
        }
        add({ ...base, server: sdev, pool, serverIp: h, more: simTxOf(net, go.portPath || []).length, relay: { router: r, ifName: gi.ifName, giaddr: gi.ip } });
      }
    }
  }
  const list = cands.filter((c) => c.ok).sort((a, b) => a.far - b.far);
  const fails = cands.filter((c) => !c.ok);
  const held = fails.filter((c) => c.snoop);
  const message = held.length ? snoopFailText([...held, ...fails.filter((c) => !c.snoop)]) : (fails[0] || {}).why || null;
  return { ok: list.length > 0, message, list, cands };
}

// 統計を増やさず、記録も取りながら ping の計算をする。呼び出し元が記録を取っている途中でも壊さない
function dhcpTracePing(net, fromId, ip) {
  const keep = simTrace;
  try {
    return simRun(() => routerPing(net.devices, net.connections, fromId, ip));
  } finally {
    simTrace = keep;
  }
}

// 有線、または WLC の AP につながった機器が、実際にアドレスをもらった相手。もらえていなければ null
function dhcpChosen(net, host) {
  const info = host.dhcpInfo || {};
  if (!info.ok || !info.offer) return null;
  const a = host.conn === 'wifi' ? net.assoc.get(host.id) : null;
  if (host.conn === 'wifi' && !(a && a.ok && a.ap)) return null;
  return dhcpFind(net, portKey(host.id, host.ports[0].id)).list.find((c) => c.key === info.offer) || null;
}

/**
 * DHCP設定の PC/サーバー に、つながっている WS3 のアドレス範囲からIPを割り当てる(機器データを書き換える)
 * 割り当てられないときは Windows と同じく 169.254.x.x(自動構成アドレス)にする
 */
function applyDhcp(devices, connections) {
  let net = makeNet(devices, connections);
  const used = new Map(); // "ws3id|lan" -> 次に払い出すオフセット
  const leased = new Map(); // "ルーターid|プール名" -> 払い出したIPの Set
  // 固定で使われているアドレス(DHCP サーバーは配る前に ping で確かめるので、使用中のものは配らない)
  const inUse = new Set();
  devices.forEach((d) => {
    if (isHost(d)) {
      if (d.ipMode !== 'dhcp' && isValidIp(d.ports[0].ip)) inUse.add(d.ports[0].ip);
      return;
    }
    l3Interfaces(d).forEach((i) => inUse.add(i.ip));
  });
  hsrpVips(net).forEach((v) => inUse.add(v.ip));

  const assign = (host) => {
    const port = host.ports[0];
    let server = null;
    // ルーターのプールから1つ借りる。借りられたら true
    const fromPool = (c, others) => {
      const { pool } = c;
      const k = `${c.server.id}|${pool.name}`;
      if (!leased.has(k)) leased.set(k, new Set());
      const taken = leased.get(k);
      const first = (ipToInt(pool.network) & ipToInt(pool.mask)) >>> 0;
      const last = (first | (~ipToInt(pool.mask) >>> 0)) >>> 0;
      for (let n = first + 1; n < last && n - first < 65536; n++) {
        const ip = intToIp(n);
        if (taken.has(ip) || inUse.has(ip) || dhcpExcluded(c.server, ip)) continue;
        taken.add(ip);
        port.ip = ip;
        port.mask = pool.mask;
        host.gateway = isValidIp(pool.defaultRouter) ? pool.defaultRouter : '';
        host.dhcpInfo = {
          ok: true,
          server: `${c.server.name}(プール ${pool.name})`,
          serverIp: c.serverIp,
          serverDev: c.server.id,
          pool: pool.name,
          dns: (pool.dns || [])[0] || '',
          domain: pool.domain || '',
          relay: c.relay ? `${c.relay.router.name} ${c.relay.ifName}(giaddr ${c.relay.giaddr})` : '',
          noGateway: !isValidIp(pool.defaultRouter),
          option43: pool.option43 || '',
          offer: c.key,
          others,
          bind: snoopSeats(c.up),
        };
        return true;
      }
      host.dhcpInfo = { ok: false, message: `${c.server.name} のプール ${pool.name}(${pool.network}/${maskLength(pool.mask)})に配れるアドレスが残っていません(excluded-address と使用中のアドレスを除く)` };
      return false;
    };
    // WS3 の LAN / Wi-Fi のアドレス範囲から1つ借りる
    const fromWs3 = (sv, more) => {
      const cfg = sv.ws3.ws3[sv.scope];
      const k = `${sv.ws3.id}|${sv.scope}`;
      const offset = used.get(k) || 0;
      const ng = (message) => {
        host.dhcpInfo = { ok: false, message };
        return false;
      };
      if (!isValidIp(cfg.dhcpStart) || !isValidIp(cfg.dhcpEnd) || !isValidIp(cfg.mask) || !isValidIp(cfg.ip)) {
        return ng(`${sv.label} のIPアドレス/DHCPアドレス範囲が正しく設定されていません`);
      }
      if (ipToInt(cfg.dhcpStart) > ipToInt(cfg.dhcpEnd)
        || !sameSubnet(cfg.ip, cfg.mask, cfg.dhcpStart) || !sameSubnet(cfg.ip, cfg.mask, cfg.dhcpEnd)) {
        return ng(`${sv.label} のDHCPアドレス範囲(${cfg.dhcpStart}〜${cfg.dhcpEnd})が正しくありません(開始≦終了で、${cfg.ip}/${cfg.mask} と同じセグメントにする)`);
      }
      if (ipToInt(cfg.dhcpStart) + offset > ipToInt(cfg.dhcpEnd)) return ng(`${sv.label} のDHCPアドレス範囲(${cfg.dhcpStart}〜${cfg.dhcpEnd})を使い切っています`);
      used.set(k, offset + 1);
      port.ip = intToIp(ipToInt(cfg.dhcpStart) + offset);
      port.mask = cfg.mask;
      host.gateway = cfg.ip;
      host.dhcpInfo = { ok: true, server: sv.label, serverIp: cfg.ip, dns: cfg.ip, ...more };
      return true;
    };

    // ipconfig /release 済み(/renew するまでアドレスなし)
    if (host.dhcpReleased) {
      port.ip = '0.0.0.0';
      port.mask = '0.0.0.0';
      host.gateway = '';
      host.dhcpInfo = { ok: false, released: true, message: 'ipconfig /release でIPアドレスを解放しています(ipconfig /renew で取り直します)' };
      return;
    }

    const a = host.conn === 'wifi' ? net.assoc.get(host.id) : null;
    if (host.conn === 'wifi' && !(a && a.ok)) {
      host.dhcpInfo = { ok: false, message: a ? a.message : 'Wi-Fiに接続されていません' };
    } else if (a && a.ws3) {
      server = { ws3: a.ws3, scope: 'wlan', label: `${a.ws3.name} Wi-Fi` };
    } else {
      const startKey = portKey(host.id, port.id);
      const f = dhcpFind(net, startKey);
      if (!f.ok) {
        host.dhcpInfo = { ok: false, message: dot1xReason(net, startKey) || psecDiagnosis(net, [{ deviceId: host.id, portId: port.id, label: host.name }]) || f.message || (a
          ? `Wi-Fi は ${a.ap.name} につながりましたが、${wlanVlanText(a.vlan)} に DHCP サーバーが見つかりません${airIssues(net).map((x) => `。${x}`).join('')}`
          : 'DHCP サーバー(WS3 の LAN か、DHCP プールを設定したルーター)にケーブルでつながっていません') };
      }
      // 近いサーバーから順に見る。アドレスを使い切っているサーバーは Offer を出さないので、次のサーバーになる
      const names = [...new Set(f.list.map((c) => (c.ws3 || c.server).name))];
      for (const c of f.list) {
        const others = names.filter((n) => n !== (c.ws3 || c.server).name);
        if (c.ws3 ? fromWs3({ ws3: c.ws3, scope: 'lan', label: `${c.ws3.name} LAN` }, { offer: c.key, others, bind: snoopSeats(c.up) }) : fromPool(c, others)) return;
      }
    }

    if (server && fromWs3(server, {})) return;

    const h = parseInt(host.mac.replace(/:/g, '').slice(-4), 16) || 257;
    port.ip = `169.254.${(h >>> 8) || 1}.${(h & 255) || 1}`;
    port.mask = '255.255.0.0';
    host.gateway = '';
  };

  // AP の IP が決まらないと Wi-Fi の端末がつながらないので、AP から先に配る
  const list = devices.filter((d) => isHost(d) && d.ipMode === 'dhcp');
  const aps = list.filter(isAirDevice);
  aps.forEach(assign);
  if (aps.length) net = makeNet(devices, connections);
  list.filter((d) => !isAirDevice(d)).forEach(assign);
}

// ルーターが配っているアドレス(show ip dhcp binding 用)
function dhcpBindings(devices, routerId) {
  return devices.filter((d) => isHost(d) && d.ipMode === 'dhcp' && d.dhcpInfo && d.dhcpInfo.ok && d.dhcpInfo.serverDev === routerId)
    .map((d) => ({ ip: d.ports[0].ip, mac: d.mac, pool: d.dhcpInfo.pool, host: d.name, relay: d.dhcpInfo.relay }))
    .sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip));
}

// 機器が実際に使うDNSサーバー
function hostDnsServer(host) {
  if (host.ipMode === 'dhcp') return host.dhcpInfo && host.dhcpInfo.ok ? host.dhcpInfo.dns : '';
  return host.dns || '';
}

// ---- ルーティング ----

/**
 * ルーター(またはWS3)から宛先インターフェースまでの経路を探す(自分自身 → 直接接続 → 静的ルート(最長一致))
 * @returns { success, portPath, message }
 */
// ---- ACL(アクセスリスト)と NAT ----
// パケットの情報は net.pkt に入れて運ぶ: { proto: icmp|tcp|udp|ospf, src, dst, srcPort, dstPort, icmpType, reply }
// ルーターは「受け取るとき(in)」と「送り出すとき(out)」に ACL を見る。NAT は inside → outside へ出るときに送信元を変える

const ACL_PORT_NAMES = { www: 80, http: 80, domain: 53, telnet: 23, ftp: 21, 'ftp-data': 20, smtp: 25, pop3: 110, ssh: 22, https: 443, tftp: 69, snmp: 161, snmptrap: 162, ntp: 123, bootps: 67, bootpc: 68, syslog: 514 };
const ACL_PORT_LABELS = { 80: 'www', 53: 'domain', 23: 'telnet', 21: 'ftp', 20: 'ftp-data', 25: 'smtp', 110: 'pop3', 69: 'tftp', 161: 'snmp', 162: 'snmptrap', 123: 'ntp', 67: 'bootps', 68: 'bootpc', 514: 'syslog' };
const ACL_ICMP_TYPES = ['echo', 'echo-reply', 'unreachable', 'time-exceeded'];
const ACL_PROTOS = ['ip', 'icmp', 'tcp', 'udp', 'ospf'];
const ACL_ANY = { ip: '0.0.0.0', wc: '255.255.255.255' };

// 番号から ACL の種類(1-99/1300-1999 = standard、100-199/2000-2699 = extended)。番号でなければ null
function aclTypeOfNumber(name) {
  if (!/^\d+$/.test(String(name))) return null;
  const n = Number(name);
  if ((n >= 1 && n <= 99) || (n >= 1300 && n <= 1999)) return 'standard';
  if ((n >= 100 && n <= 199) || (n >= 2000 && n <= 2699)) return 'extended';
  return null;
}

function findAcl(device, name) {
  return (device.acls || []).find((a) => a.name === String(name));
}

function aclPortNumber(word) {
  const w = String(word || '').toLowerCase();
  if (/^\d+$/.test(w)) {
    const n = Number(w);
    return n >= 0 && n <= 65535 ? n : null;
  }
  return ACL_PORT_NAMES[w] != null ? ACL_PORT_NAMES[w] : null;
}

// words[i] からアドレス(any / host A / A W)を読む。standard はワイルドカード省略可(= host)
function aclParseAddr(words, i, standard) {
  const w = (words[i] || '').toLowerCase();
  if (w === 'any') return { addr: { ...ACL_ANY }, next: i + 1 };
  if (w === 'host') {
    if (!isValidIp(words[i + 1])) return { bad: i + 1 };
    return { addr: { ip: words[i + 1], wc: '0.0.0.0' }, next: i + 2 };
  }
  if (!isValidIp(words[i])) return { bad: i };
  if (isValidIp(words[i + 1])) {
    // IOS と同じく、ワイルドカードで「見ない」ビットは 0 にそろえる(192.168.1.5 0.0.0.255 → 192.168.1.0)
    const ip = intToIp((ipToInt(words[i]) & ~ipToInt(words[i + 1])) >>> 0);
    return { addr: { ip, wc: words[i + 1] }, next: i + 2 };
  }
  if (standard) return { addr: { ip: words[i], wc: '0.0.0.0' }, next: i + 1 };
  return { bad: i + 1 };
}

function aclParsePort(words, i) {
  const op = (words[i] || '').toLowerCase();
  if (!['eq', 'neq', 'gt', 'lt', 'range'].includes(op)) return { port: null, next: i };
  const a = aclPortNumber(words[i + 1]);
  if (a == null) return { bad: i + 1 };
  if (op !== 'range') return { port: { op, a }, next: i + 2 };
  const b = aclPortNumber(words[i + 2]);
  if (b == null || b < a) return { bad: i + 2 };
  return { port: { op, a, b }, next: i + 3 };
}

/**
 * ACL の1行(permit/deny の後ろ)を読む
 * @returns { entry } または { bad: おかしい単語の位置 } / { incomplete: true }
 */
function parseAclEntry(type, words) {
  if (!words.length) return { incomplete: true };
  const e = {};
  let i = 0;
  if (type === 'extended') {
    const p = words[0].toLowerCase();
    if (!ACL_PROTOS.includes(p)) return { bad: 0 };
    e.proto = p;
    i = 1;
  }
  if (i >= words.length) return { incomplete: true };
  const s = aclParseAddr(words, i, type === 'standard');
  if (s.bad != null) return words[s.bad] == null ? { incomplete: true } : { bad: s.bad };
  e.src = s.addr;
  i = s.next;
  if (type === 'extended') {
    if (e.proto === 'tcp' || e.proto === 'udp') {
      const sp = aclParsePort(words, i);
      if (sp.bad != null) return words[sp.bad] == null ? { incomplete: true } : { bad: sp.bad };
      e.srcPort = sp.port;
      i = sp.next;
    }
    if (i >= words.length) return { incomplete: true };
    const d = aclParseAddr(words, i, false);
    if (d.bad != null) return words[d.bad] == null ? { incomplete: true } : { bad: d.bad };
    e.dst = d.addr;
    i = d.next;
    if (e.proto === 'tcp' || e.proto === 'udp') {
      const dp = aclParsePort(words, i);
      if (dp.bad != null) return words[dp.bad] == null ? { incomplete: true } : { bad: dp.bad };
      e.dstPort = dp.port;
      i = dp.next;
    }
  }
  while (i < words.length) {
    const w = words[i].toLowerCase();
    if (w === 'log') e.log = true;
    else if (w === 'established' && e.proto === 'tcp') e.established = true;
    else if (e.proto === 'icmp' && !e.icmpType && ACL_ICMP_TYPES.includes(w)) e.icmpType = w;
    else return { bad: i };
    i++;
  }
  return { entry: e };
}

function aclAddrText(a, style) {
  if (a.wc === '255.255.255.255') return 'any';
  if (a.wc === '0.0.0.0') return style === 'show-std' ? a.ip : `host ${a.ip}`;
  return style === 'show-std' ? `${a.ip}, wildcard bits ${a.wc}` : `${a.ip} ${a.wc}`;
}

function aclPortText(p) {
  if (!p) return '';
  const n = (x) => (ACL_PORT_LABELS[x] || String(x));
  return p.op === 'range' ? ` range ${n(p.a)} ${n(p.b)}` : ` ${p.op} ${n(p.a)}`;
}

// 1行を IOS の書式に。style: cfg(running-config) / show(show access-lists)
function aclEntryText(acl, e, style) {
  if (e.action === 'remark') return `remark ${e.remark || ''}`;
  let t = `${e.action} `;
  if (acl.type === 'standard') {
    t += aclAddrText(e.src, style === 'show' ? 'show-std' : 'cfg');
  } else {
    t += `${e.proto} ${aclAddrText(e.src)}${aclPortText(e.srcPort)} ${aclAddrText(e.dst)}${aclPortText(e.dstPort)}`;
    if (e.icmpType) t += ` ${e.icmpType}`;
    if (e.established) t += ' established';
  }
  if (e.log) t += ' log';
  return t;
}

function aclPortMatch(p, n) {
  if (!p) return true;
  if (n == null) return false;
  if (p.op === 'eq') return n === p.a;
  if (p.op === 'neq') return n !== p.a;
  if (p.op === 'gt') return n > p.a;
  if (p.op === 'lt') return n < p.a;
  return n >= p.a && n <= p.b;
}

function aclEntryMatch(acl, e, pkt) {
  if (e.action === 'remark') return false;
  if (!wildcardMatch(pkt.src, e.src.ip, e.src.wc)) return false;
  if (acl.type === 'standard') return true;
  if (e.proto !== 'ip' && e.proto !== pkt.proto) return false;
  if (!wildcardMatch(pkt.dst, e.dst.ip, e.dst.wc)) return false;
  if (e.proto === 'tcp' || e.proto === 'udp') {
    if (!aclPortMatch(e.srcPort, pkt.srcPort) || !aclPortMatch(e.dstPort, pkt.dstPort)) return false;
    if (e.established && !pkt.reply) return false;
  }
  if (e.proto === 'icmp' && e.icmpType && e.icmpType !== pkt.icmpType) return false;
  return true;
}

/**
 * ACL でパケットを判定する(上から順に見て、最初に当たった行で決まる。どれにも当たらなければ暗黙の deny)
 * 無い ACL を指定しているときは、IOS と同じく全部許可
 * @returns { permit, entry, acl, implicit, missing }
 */
function aclEvaluate(device, name, pkt) {
  const acl = findAcl(device, name);
  if (!acl) return { permit: true, missing: true };
  for (const e of acl.entries) {
    if (aclEntryMatch(acl, e, pkt)) return { permit: e.action === 'permit', entry: e, acl };
  }
  return { permit: false, implicit: true, acl };
}

// ACL の行ごとの「matches」の数(show access-lists 用。画面を開いている間だけ覚える)
const aclHitCounts = new Map();
// DHCP リレーの経路確認など、裏で調べるだけのときは true(ACL の当たり数・NAT 表を増やさない)
let quietProbe = false;
// シミュレーションモード用の記録。配列を入れておくと、送信元のパケットとルーターの判断(どこから・どこへ・なぜ)を書き足す
let simTrace = null;

function simNote(entry, net) {
  if (simTrace) simTrace.push({ ...entry, pkt: net.pkt ? { ...net.pkt } : null });
}

function aclHitKey(deviceId, name, seq) {
  return `${deviceId}|${name}|${seq}`;
}

function aclMatches(deviceId, name) {
  const res = {};
  aclHitCounts.forEach((v, k) => {
    const [d, n, s] = k.split('|');
    if (d === deviceId && n === String(name)) res[s] = v;
  });
  return res;
}

function clearAclMatches(deviceId) {
  if (!deviceId) {
    aclHitCounts.clear();
    return;
  }
  [...aclHitCounts.keys()].filter((k) => k.startsWith(`${deviceId}|`)).forEach((k) => aclHitCounts.delete(k));
}

// インターフェース(ポート/サブインターフェース)の設定データ。ACL と NAT の設定はここに入る
function ifConfigOf(device, portId, tag) {
  if (isL3Switch(device)) return (l3Configs(device).find((x) => x.portId === portId) || {}).cfg || null;
  if (!device || device.type !== 'router') return null;
  if (tag == null) return device.ports.find((p) => p.id === portId) || null;
  return (device.subinterfaces || []).find((s) => s.parentPort === portId && s.vlan === tag) || null;
}

function pktText(pkt) {
  if (pkt.proto === 'icmp') return `ICMP ${pkt.icmpType || ''} ${pkt.src} → ${pkt.dst}`;
  if (pkt.proto === 'tcp' || pkt.proto === 'udp') return `${pkt.proto.toUpperCase()} ${pkt.src}:${pkt.srcPort} → ${pkt.dst}:${pkt.dstPort}`;
  return `${pkt.proto} ${pkt.src} → ${pkt.dst}`;
}

// インターフェースの ACL でパケットを判定。拒否なら失敗の結果を返す(許可なら null)
// replyIf: unreachable を返すインターフェース(送信元側。out で止めたときは受け取ったインターフェース)
function aclGate(net, router, iface, dir, replyIf) {
  const cfg = ifConfigOf(router, iface.portId, iface.tag);
  const name = cfg && (dir === 'in' ? cfg.aclIn : cfg.aclOut);
  if (!name || !net.pkt) return null;
  const v = aclEvaluate(router, name, net.pkt);
  if (v.missing) return null;
  const key = aclHitKey(router.id, name, v.entry ? v.entry.seq : 'implicit');
  if (!quietProbe) aclHitCounts.set(key, (aclHitCounts.get(key) || 0) + 1);
  if (v.permit) return null;
  const ifName = iface.ifName || iface.label;
  const why = v.entry
    ? `${v.entry.seq} ${aclEntryText(v.acl, v.entry, 'cfg')} に当たりました`
    : 'どの行にも当たらず、最後の「暗黙の deny any」で止まりました';
  return {
    success: false,
    aclDenied: true,
    unreachFrom: (replyIf || iface).realIp || (replyIf || iface).ip,
    portPath: [portKey(router.id, iface.portId)],
    message: `${router.name} ${ifName} の ACL ${name}(${dir === 'in' ? '入ってくる向き in' : '出ていく向き out'})で拒否されました(${pktText(net.pkt)})。${why}`,
  };
}

// ---- NAT ----

// 変換表(show ip nat translations 用。画面を開いている間だけ覚える)。ルーターID -> [エントリ]
const natTables = new Map();

function natTable(routerId) {
  if (!natTables.has(routerId)) natTables.set(routerId, []);
  return natTables.get(routerId);
}

function natPoolAddrs(pool) {
  if (!isValidIp(pool.start) || !isValidIp(pool.end)) return [];
  const a = ipToInt(pool.start);
  const b = ipToInt(pool.end);
  const list = [];
  for (let n = a; n <= b && list.length < 1024; n++) list.push(intToIp(n));
  return list;
}

function natIfRole(router, iface) {
  const cfg = ifConfigOf(router, iface.portId, iface.tag);
  return cfg ? cfg.nat || '' : '';
}

// 今の設定でまだ使える変換か(設定を変えた後の古いエントリを隠す)
function natEntryValid(router, e) {
  const nat = router.nat || {};
  if (e.type === 'static') return (nat.statics || []).some((s) => s.local === e.local && s.global === e.global);
  if ((nat.pools || []).some((p) => natPoolAddrs(p).includes(e.global))) return true;
  return l3Interfaces(router).some((i) => i.ip === e.global && (nat.rules || []).some((r) => r.iface === i.ifName));
}

function natTranslations(devices, routerId) {
  const r = findDevice(devices, routerId);
  if (!r || r.type !== 'router') return [];
  const list = natTable(r.id).filter((e) => natEntryValid(r, e));
  natTables.set(r.id, list);
  const statics = ((r.nat && r.nat.statics) || []).map((s) => ({ type: 'static', proto: null, local: s.local, global: s.global }));
  return [...list, ...statics];
}

function clearNatTranslations(routerId) {
  if (routerId) natTables.delete(routerId);
  else natTables.clear();
}

// inside → outside へ出るパケットの変換先(送信元アドレス)を決める
function natLookup(router, local, pkt) {
  const nat = router.nat || {};
  const st = (nat.statics || []).find((s) => s.local === local);
  if (st) return { global: st.global, type: 'static', how: '静的NAT' };
  for (const rule of nat.rules || []) {
    if (!findAcl(router, rule.acl)) continue;
    if (!aclEvaluate(router, rule.acl, { ...pkt, src: local }).permit) continue;
    if (rule.iface) {
      const ifx = l3Interfaces(router).find((i) => i.ifName === rule.iface);
      if (!ifx) return { error: `${router.name}: NAT の変換先 ${rule.iface} に IP アドレスが無い(または shutdown)ため変換できません` };
      return { global: ifx.ip, type: 'pat', how: `PAT(${rule.iface} のアドレスを共有)` };
    }
    const pool = (nat.pools || []).find((p) => p.name === rule.pool);
    if (!pool) return { error: `${router.name}: NAT プール ${rule.pool} がありません(ip nat pool で作ります)` };
    const addrs = natPoolAddrs(pool);
    if (!addrs.length) return { error: `${router.name}: NAT プール ${pool.name} のアドレス範囲が正しくありません` };
    if (rule.overload) return { global: addrs[0], type: 'pat', how: `PAT(プール ${pool.name} を共有)` };
    const table = natTable(router.id).filter((e) => natEntryValid(router, e));
    const mine = table.find((e) => e.type === 'dynamic' && e.local === local && addrs.includes(e.global));
    if (mine) return { global: mine.global, type: 'dynamic', how: `動的NAT(プール ${pool.name})` };
    const used = new Set([...table.filter((e) => e.type === 'dynamic').map((e) => e.global), ...(nat.statics || []).map((s) => s.global)]);
    const free = addrs.find((a) => !used.has(a));
    if (!free) {
      return { error: `${router.name}: NAT プール ${pool.name} のアドレス(${addrs.length}個)を使い切っているため変換できません。overload(PAT)にするか、clear ip nat translation * で空けます` };
    }
    return { global: free, type: 'dynamic', how: `動的NAT(プール ${pool.name})` };
  }
  return {};
}

function natRecord(router, m, local, pkt) {
  if (quietProbe) return;
  const table = natTable(router.id);
  if (m.type === 'dynamic' && !table.some((e) => e.type === 'dynamic' && !e.proto && e.local === local)) {
    table.push({ type: 'dynamic', proto: null, local, global: m.global });
  }
  const localPort = pkt.proto === 'icmp' ? 1 : pkt.srcPort;
  const same = (e) => e.proto === pkt.proto && e.local === local && e.localPort === localPort && e.outside === pkt.dst;
  const old = table.findIndex(same);
  if (old >= 0) table.splice(old, 1);
  let globalPort = localPort;
  while (m.type === 'pat' && table.some((e) => e.proto === pkt.proto && e.global === m.global && e.globalPort === globalPort && e.local !== local)) globalPort++;
  table.push({ type: m.type, proto: pkt.proto, local, localPort, global: m.global, globalPort, outside: pkt.dst, outsidePort: pkt.proto === 'icmp' ? 1 : pkt.dstPort });
  if (table.length > 300) table.splice(0, table.length - 300);
}

// inside のインターフェースから入って outside へ出るパケットの送信元を変える。失敗なら結果を返す
function natOutbound(net, router, inIf, outIf) {
  const pkt = net.pkt;
  if (!pkt || !router.nat) return null;
  if (natIfRole(router, inIf) !== 'inside' || natIfRole(router, outIf) !== 'outside') return null;
  const local = pkt.src;
  const m = natLookup(router, local, pkt);
  if (m.error) return { success: false, portPath: [portKey(router.id, outIf.portId)], message: m.error };
  if (!m.global) return null;
  natRecord(router, m, local, pkt);
  pkt.src = m.global;
  const prev = net.natReturn;
  let localIf = null;
  if (prev && prev.ip === local) localIf = prev;
  else if (net.srcIf && net.srcIf.ip === local) localIf = net.srcIf;
  else localIf = findInterfacesByIp(net, local)[0] || null;
  net.natReturn = {
    deviceId: router.id,
    portId: outIf.portId,
    tag: outIf.tag,
    ip: m.global,
    mask: outIf.mask,
    ifName: outIf.ifName,
    realIp: outIf.ip,
    label: `${router.name} NAT(${m.global})`,
    nat: { local, localIf },
  };
  if (net.natNotes) net.natNotes.push(`${router.name} で ${local} → ${m.global} に変換(${m.how})`);
  return null;
}

// 外から NAT の変換後アドレス(静的NAT・動的NATで割り当て中)宛てに来たときの宛先
function natDestination(net, ip) {
  for (const r of net.devices) {
    if (r.type !== 'router' || !r.nat) continue;
    let local = null;
    const st = (r.nat.statics || []).find((s) => s.global === ip);
    if (st) local = st.local;
    else {
      const e = natTable(r.id).find((x) => x.type === 'dynamic' && !x.proto && x.global === ip && natEntryValid(r, x));
      if (e) local = e.local;
    }
    if (!local) continue;
    const outIf = l3Interfaces(r).find((i) => isValidIp(i.mask) && natIfRole(r, i) === 'outside');
    if (!outIf) continue;
    const localIf = findInterfacesByIp(net, local)[0] || null;
    return {
      iface: { deviceId: r.id, portId: outIf.portId, tag: outIf.tag, ip, mask: outIf.mask, ifName: outIf.ifName, realIp: outIf.ip, label: `${r.name} NAT(${ip})`, nat: { local, localIf } },
      dev: localIf ? net.deviceMap.get(localIf.deviceId) : null,
      router: r,
      local,
    };
  }
  return null;
}

// 宛先IPのインターフェース(トポロジー内の機器 → NAT の変換後アドレス の順に探す)
function resolveDestination(net, ip) {
  const ifs = findInterfacesByIp(net, ip);
  if (ifs.length) return { iface: ifs[0], dev: net.deviceMap.get(ifs[0].deviceId) };
  const n = natDestination(net, ip);
  if (n) return { iface: n.iface, dev: n.dev, nat: n };
  return null;
}

// 転送するパケットが出ていくとき(NAT → 出口の ACL の順)。自分が出すパケットは対象外
function egressGate(net, router, inIf, outIf) {
  if (!net.pkt || !inIf) return null;
  return natOutbound(net, router, inIf, outIf) || aclGate(net, router, outIf, 'out', inIf);
}

// 宛先インターフェースに着いた。NAT の変換後アドレスなら、そのルーターで元に戻して先へ進む
function arriveAt(net, dstIf, path, visited, depth) {
  if (!dstIf.nat) return { success: true, portPath: path };
  const owner = net.deviceMap.get(dstIf.deviceId);
  const v = new Set(visited);
  v.add(owner.id);
  const r = routeFromRouter(net, owner, dstIf, v, depth + 1, dstIf);
  return { ...r, portPath: joinPaths(path, r.portPath), hops: [{ ip: dstIf.realIp || dstIf.ip, deviceId: owner.id }, ...(r.hops || [])] };
}

function makePkt(kind, src, dst, reply) {
  if (kind.proto === 'icmp') return { proto: 'icmp', icmpType: reply ? 'echo-reply' : 'echo', src, dst, reply };
  const from = kind.srcPort || 49152; // NTP は送信元も 123
  if (reply) return { proto: kind.proto, src, dst, srcPort: kind.port, dstPort: from, reply: true };
  return { proto: kind.proto, src, dst, srcPort: from, dstPort: kind.port, reply: false };
}

/**
 * 行き(srcIf → dIf)と帰り(dDev → 送信元。NAT していれば変換後のアドレス宛て)をまとめて判定
 * @returns { forward, reply, notes }
 */
function exchange(net, srcIf, dIf, dDev, kind, forwardFn) {
  net.natReturn = null;
  net.natNotes = [];
  net.srcIf = srcIf;
  net.pkt = makePkt(kind, srcIf.ip, dIf.ip, false);
  simNote({ start: 'forward' }, net);
  const forward = forwardFn();
  if (!forward.success) {
    net.pkt = null;
    return { forward, notes: net.natNotes };
  }
  const back = net.natReturn || srcIf;
  net.natReturn = null;
  net.srcIf = null;
  net.pkt = makePkt(kind, dIf.nat ? dIf.nat.local : dIf.ip, back.ip, true);
  simNote({ start: 'reply', dev: dDev.id }, net);
  const reply = l3Reply(net, dDev, back);
  net.pkt = null;
  return { forward, reply, notes: net.natNotes, seen: back.ip }; // seen: 相手から見た送信元
}

// ACL の行の一覧(設定パネル・解答確認用)
function aclSummary(device) {
  return (device.acls || []).map((a) => ({ name: a.name, type: a.type, lines: a.entries.map((e) => `${e.seq} ${aclEntryText(a, e, 'cfg')}`) }));
}

/**
 * ルーターから宛先インターフェースまでの片道
 * inIf: このルーターがパケットを受け取ったインターフェース(自分が出すパケットなら null)。ACL と NAT の判定に使う
 */
function routeFromRouter(net, router, dstIf, visitedRouterIds, depth, inIf) {
  const routerStart = [portKey(router.id, router.ports[0].id)];
  if (inIf && net.pkt && !inIf.aclDone) {
    const denied = aclGate(net, router, inIf, 'in');
    if (denied) return denied;
  }
  // NAT の変換後アドレス宛て(outside → inside): 元のアドレスに戻して内側へ
  if (dstIf.nat && dstIf.deviceId === router.id) {
    if (!dstIf.nat.localIf) {
      return { success: false, portPath: routerStart, message: `${router.name}: NAT の変換先 ${dstIf.nat.local} を持つ機器が見つかりません` };
    }
    if (net.pkt) net.pkt.dst = dstIf.nat.local;
    const via = { ...(inIf || { deviceId: router.id, portId: dstIf.portId, tag: dstIf.tag, ip: dstIf.realIp, ifName: dstIf.ifName }), aclDone: true };
    return routeFromRouter(net, router, dstIf.nat.localIf, visitedRouterIds, depth + 1, via);
  }
  if (dstIf.deviceId === router.id) {
    return { success: true, portPath: [portKey(router.id, dstIf.portId)] };
  }
  if (router.type === 'switch' && !canRoute(router)) {
    return { success: false, portPath: routerStart, message: `${router.name} は ip routing が無効なので、別のネットワーク(${dstIf.ip})へ転送しません(設定モードで ip routing を入れます)` };
  }
  if (depth > 8) {
    return { success: false, message: 'ルーティングのホップ数が多すぎます(ルーティングループの可能性)', portPath: routerStart };
  }
  const dstIp = dstIf.ip;
  const ifaces = l3Interfaces(router).filter((i) => isValidIp(i.mask));

  // 1. 直接接続されたネットワーク
  const connected = ifaces.find((i) => sameSubnet(i.ip, i.mask, dstIp));
  if (connected) {
    const startKey = portKey(router.id, connected.portId);
    const gate = egressGate(net, router, inIf, connected);
    if (gate) return gate;
    simNote({ dev: router.id, outIf: connected, nh: dstIp, how: '直接接続のネットワーク' }, net);
    const arp = arpSearch(net, connected, dstIf);
    if (arp.path) return arriveAt(net, dstIf, arp.path, visitedRouterIds, depth);
    return {
      success: false,
      portPath: arp.at || [startKey],
      message: `${connected.label} から ${dstIf.label}(${dstIp}) へ届きません: ${arp.why || diagnoseL2(net, connected, dstIf)}`,
    };
  }

  // 2. 静的ルート(プレフィックス長が長いものを優先。0.0.0.0/0 はデフォルトルート)
  const routes = routerRoutes(net, router)
    .filter((r) => ipInNetwork(dstIp, r.network, r.mask))
    .sort((a, b) => maskLength(b.mask) - maskLength(a.mask));

  if (routes.length === 0) {
    return {
      success: false,
      portPath: routerStart,
      message: `${router.name} のルーティングテーブルに ${dstIp} 宛てのルートがありません(直接接続でも静的ルートでもありません)`,
    };
  }

  let lastFailure = null;
  for (const route of routes) {
    const outIf = ifaces.find((i) => sameSubnet(i.ip, i.mask, route.nextHop));
    if (!outIf) {
      lastFailure = { success: false, portPath: routerStart, message: `${router.name} の${route.code && route.code.startsWith('O') ? 'OSPFの' : '静的'}ルートのネクストホップ(${route.nextHop})が、どのインターフェースとも同じセグメントにありません` };
      continue;
    }
    const nextHops = findInterfacesByIp(net, route.nextHop).filter((i) => isGatewayDevice(net.deviceMap.get(i.deviceId)));
    if (nextHops.length === 0) {
      lastFailure = { success: false, portPath: routerStart, message: hsrpNoActive(net, route.nextHop) || `${router.name} のネクストホップ(${route.nextHop})を持つルーターが見つかりません` };
      continue;
    }
    for (const nh of nextHops) {
      if (visitedRouterIds.has(nh.deviceId)) {
        lastFailure = { success: false, portPath: routerStart, message: `ルーティングループが発生しています(${router.name} → ${net.deviceMap.get(nh.deviceId).name})` };
        continue;
      }
      const startKey = portKey(router.id, outIf.portId);
      const gate = egressGate(net, router, inIf, outIf);
      if (gate) return gate;
      simNote({
        dev: router.id,
        outIf,
        nh: route.nextHop,
        how: `${route.code && route.code.startsWith('O') ? 'OSPF' : maskLength(route.mask) === 0 ? 'デフォルトルート' : '静的ルート'} ${route.network}/${maskLength(route.mask)} → ${route.nextHop}`,
      }, net);
      const { path: pathToNh, at, why } = arpSearch(net, outIf, nh);
      if (!pathToNh) {
        lastFailure = { success: false, portPath: at || [startKey], message: `${outIf.label} からネクストホップ(${route.nextHop})へ届きません: ${why || diagnoseL2(net, outIf, nh)}` };
        continue;
      }
      const nextRouter = net.deviceMap.get(nh.deviceId);
      const newVisited = new Set(visitedRouterIds);
      newVisited.add(nextRouter.id);
      const result = routeFromRouter(net, nextRouter, dstIf, newVisited, depth + 1, nh);
      // 経由したルーター(tracert用)
      const hops = [{ ip: nh.realIp || nh.ip, deviceId: nh.deviceId }, ...(result.hops || [])];
      if (result.success) {
        return { success: true, portPath: joinPaths(pathToNh, result.portPath), hops };
      }
      lastFailure = { ...result, success: false, portPath: joinPaths(pathToNh, result.portPath), message: result.message, hops };
    }
  }
  return lastFailure;
}

// 送信元ホスト自身の設定(Wi-Fi接続・DHCP・IP・マスク)の確認。問題なければ null
function hostSetupProblem(net, src) {
  const srcIf = hostIface(src);
  if (src.conn === 'wifi') {
    const a = net.assoc.get(src.id);
    if (!a || !a.ok) return a ? a.message : `${src.name} がWi-Fiに接続されていません`;
  }
  if (src.ipMode === 'dhcp' && (!src.dhcpInfo || !src.dhcpInfo.ok)) {
    if (src.dhcpInfo && src.dhcpInfo.released) return `${src.name}: ${src.dhcpInfo.message}`;
    return `${src.name} はDHCPでIPアドレスを取得できていません(${srcIf.ip} は自動構成アドレス): ${src.dhcpInfo ? src.dhcpInfo.message : ''}`;
  }
  if (!isValidIp(srcIf.ip)) return `${src.name} にIPアドレスが設定されていません`;
  if (!isValidIp(srcIf.mask)) return `${src.name} にサブネットマスクが設定されていません`;
  return null;
}

/**
 * 送信元ホストからデフォルトゲートウェイのインターフェースまで
 * @returns { success, gwIf, gwDevice, portPath, message }
 */
function hostToGateway(net, src) {
  const srcIf = hostIface(src);
  const startKey = portKey(src.id, srcIf.portId);
  if (!isValidIp(src.gateway)) {
    return { success: false, portPath: [startKey], message: `${src.name} にデフォルトゲートウェイが設定されていません` };
  }
  if (!sameSubnet(srcIf.ip, srcIf.mask, src.gateway)) {
    return { success: false, portPath: [startKey], message: `${src.name} のデフォルトゲートウェイ(${src.gateway})が自分(${srcIf.ip})と別のセグメントになっています` };
  }
  const gwIfs = findInterfacesByIp(net, src.gateway).filter((i) => isGatewayDevice(net.deviceMap.get(i.deviceId)));
  if (gwIfs.length === 0) {
    const l2 = findInterfacesByIp(net, src.gateway)[0];
    const l2Dev = l2 && net.deviceMap.get(l2.deviceId);
    if (l2Dev && l2Dev.type === 'switch') {
      return { success: false, portPath: l2Search(net, startKey, null, ifaceTarget(l2)) || [startKey], message: `デフォルトゲートウェイ(${src.gateway})は ${l2.label} の管理用 IP です。${l2Dev.name} は L2 スイッチなので、ほかのネットワークへ転送しません` };
    }
    return { success: false, portPath: [startKey], message: hsrpNoActive(net, src.gateway) || `デフォルトゲートウェイ(${src.gateway})を持つルーター/WS3が見つかりません` };
  }
  let held = {}; // L2 ではつながっているのに、ARP で止まったとき
  for (const g of gwIfs) {
    const arp = arpSearch(net, srcIf, g);
    if (arp.path) return { success: true, gwIf: g, gwDevice: net.deviceMap.get(g.deviceId), portPath: arp.path };
    if (arp.why && !held.why) held = arp;
  }
  return { success: false, portPath: held.at || [startKey], message: `デフォルトゲートウェイ(${src.gateway})へ届きません: ${held.why || diagnoseL2(net, srcIf, gwIfs[0])}` };
}

/**
 * 片道の到達判定 (src機器 → 宛先インターフェース)
 * @returns { success, message, portPath, via }
 */
function oneWay(net, src, dstIf) {
  return withFlow(net, hostIface(src).ip, dstIf.ip, () => oneWayRun(net, src, dstIf));
}

function oneWayRun(net, src, dstIf) {
  const srcIf = hostIface(src);
  const startKey = portKey(src.id, srcIf.portId);

  const problem = hostSetupProblem(net, src);
  if (problem) return { success: false, portPath: [startKey], message: problem };

  if (sameSubnet(srcIf.ip, srcIf.mask, dstIf.ip)) {
    const arp = arpSearch(net, srcIf, dstIf);
    if (arp.path) return { ...arriveAt(net, dstIf, arp.path, new Set(), 0), via: null };
    return { success: false, portPath: arp.at || [startKey], message: `同一セグメントですが届きません: ${arp.why || diagnoseL2(net, srcIf, dstIf)}` };
  }

  const gw = hostToGateway(net, src);
  if (!gw.success) return { success: false, portPath: gw.portPath, message: `${dstIf.ip} は別セグメントです。${gw.message}` };

  const result = routeFromRouter(net, gw.gwDevice, dstIf, new Set([gw.gwDevice.id]), 0, gw.gwIf);
  const hops = [{ ip: gw.gwIf.realIp || gw.gwIf.ip, deviceId: gw.gwDevice.id }, ...(result.hops || [])];
  if (result.success) {
    return { success: true, portPath: joinPaths(gw.portPath, result.portPath), via: gw.gwDevice.name, hops };
  }
  return { ...result, success: false, portPath: joinPaths(gw.portPath, result.portPath), message: result.message, hops };
}

/**
 * ping のメイン判定ロジック (Echo Request の往路と Echo Reply の復路の両方を判定する)
 * @returns {
 *   success, message,
 *   devicePath: string[]   // アニメーション用のデバイスID列(往路+復路。失敗時は届いた所まで)
 *   portPath, replyPortPath // ポートキー列(ミラーリング判定用)
 * }
 */
function pingCheck(devices, connections, srcDeviceId, dstDeviceId) {
  const src = findDevice(devices, srcDeviceId);
  const dst = findDevice(devices, dstDeviceId);
  if (!src || !dst) return { success: false, message: '機器が見つかりません', devicePath: [] };
  if (src.id === dst.id) return { success: false, message: '送信元と宛先が同じです', devicePath: [] };

  const srcIp = src.ports[0].ip;
  const dstIp = dst.ports[0].ip;
  if (!isValidIp(srcIp)) {
    return { success: false, message: `送信元(${src.name})にIPアドレスが設定されていません`, devicePath: [src.id] };
  }
  if (!isValidIp(dstIp)) {
    return { success: false, message: `宛先(${dst.name})にIPアドレスが設定されていません`, devicePath: [src.id] };
  }

  const net = makeNet(devices, connections);

  const dstIf = hostIface(dst);
  const ex = exchange(net, hostIface(src), dstIf, dst, { proto: 'icmp' }, () => oneWay(net, src, dstIf));
  const forward = ex.forward;
  if (!forward.success) {
    return {
      success: false,
      aclDenied: forward.aclDenied,
      message: `往路(Echo Request)失敗: ${forward.message}`,
      devicePath: pathToDeviceIds(forward.portPath),
      portPath: forward.portPath,
    };
  }

  const reply = ex.reply;
  if (!reply.success) {
    return {
      success: false,
      message: `${dst.name} までは届きましたが、応答(Echo Reply)が戻れません: ${reply.message}`,
      devicePath: pathToDeviceIds(joinPaths(forward.portPath, reply.portPath)),
      portPath: forward.portPath,
      replyPortPath: reply.portPath,
    };
  }

  const via = forward.via ? `${forward.via}経由で` : '同一セグメント内で';
  const natText = ex.notes.length ? `。NAT: ${ex.notes.join('、')}` : '';
  return {
    success: true,
    message: `${via}疎通成功 (${srcIp} → ${dstIp} → ${srcIp})${natText}`,
    devicePath: pathToDeviceIds(joinPaths(forward.portPath, reply.portPath)),
    portPath: forward.portPath,
    replyPortPath: reply.portPath,
  };
}

// ---- 衛星・インターネット ----

/**
 * WS3から衛星経由でインターネットへ出られるか
 * @returns { ok, message, sat, inet, path: ポートキー列(WS3アンテナ → インターネット) }
 */
function ws3Uplink(net, ws3) {
  const w = ws3.ws3;
  const antKey = portKey(ws3.id, 'p1');
  const fail = (message) => ({ ok: false, message, path: [antKey] });
  if (!w.sim) return fail(`${ws3.name}: SIMカードが挿入されていないか、または無効です`);
  if (!w.satellite) return fail(`${ws3.name}: 衛星を捕捉できていません(圏外。アンテナの向き・遮蔽物を確認)`);
  if (!w.apn) return fail(`${ws3.name}: APNが設定されていません(APN設定で接続先を選択)`);
  if (!w.autoConnect && !w.apnConnected) return fail(`${ws3.name}: APN「${w.apn}」が未接続です(自動接続がOFF。接続操作が必要)`);

  const satKey = net.cables.get(antKey);
  const s = satKey ? getPort(net, satKey) : { dev: null };
  if (!s.dev || s.dev.type !== 'satellite') return fail(`${ws3.name} のアンテナポートが衛星につながっていません`);
  const other = s.dev.ports.find((p) => portKey(s.dev.id, p.id) !== satKey);
  const otherKey = portKey(s.dev.id, other.id);
  const inetKey = net.cables.get(otherKey);
  const i = inetKey ? getPort(net, inetKey) : { dev: null };
  if (!i.dev || i.dev.type !== 'internet') {
    return { ok: false, message: `${s.dev.name} から地上側(インターネット)につながっていません`, path: [antKey, satKey] };
  }
  return { ok: true, sat: s.dev, inet: i.dev, path: [antKey, satKey, otherKey, inetKey] };
}

function ipInRange(ip, start, end) {
  const s = (start || '').trim();
  const e = (end || '').trim();
  if (!s && !e) return true;
  const a = s || e;
  const b = e || s;
  if (!isValidIp(a) || !isValidIp(b)) return false;
  const n = ipToInt(ip);
  return n >= ipToInt(a) && n <= ipToInt(b);
}

/**
 * WS3のファイアウォール判定(TCP/UDPのみが対象。上から順に最初に一致したルールを適用し、一致しなければ許可)
 * @returns { allowed, rule(1始まり), note }
 */
function firewallVerdict(ws3, srcIp, dstIp, protocol, port) {
  const fw = ws3.ws3.firewall;
  if (!fw.enabled) return { allowed: true };
  if (protocol === 'ICMP') {
    return { allowed: true, note: 'ファイアウォールはTCP/UDPが対象のため、ping(ICMP)は制限されません' };
  }
  for (let i = 0; i < fw.rules.length; i++) {
    const r = fw.rules[i];
    if (r.protocol !== protocol) continue;
    if (!ipInRange(srcIp, r.srcStart, r.srcEnd)) continue;
    if (!ipInRange(dstIp, r.dstStart, r.dstEnd)) continue;
    const ps = Number(r.portStart) || 0;
    const pe = Number(r.portEnd) || ps;
    if (ps && (port < ps || port > pe)) continue;
    return { allowed: r.action === 'allow', rule: i + 1 };
  }
  return { allowed: true };
}

function findInternetHost(inet, ip) {
  return inet.inet.hosts.find((h) => h.ip === ip) || null;
}

/**
 * ホスト → WS3 → 衛星 → インターネット の片道
 * @returns { success, message, portPath, ws3, sat, inet, natNote, fwNote }
 */
function hostToInternet(net, src, dstIp, protocol, port) {
  const srcIf = hostIface(src);
  const startKey = portKey(src.id, srcIf.portId);
  const problem = hostSetupProblem(net, src);
  if (problem) return { success: false, portPath: [startKey], message: problem };

  const gw = withFlow(net, srcIf.ip, dstIp, () => hostToGateway(net, src));
  if (!gw.success) return { success: false, portPath: gw.portPath, message: gw.message };
  if (gw.gwDevice.type !== 'ws3') {
    return {
      success: false,
      portPath: gw.portPath,
      message: `デフォルトゲートウェイが ${gw.gwDevice.name}(${gw.gwDevice.type === 'switch' ? 'L3 スイッチ' : 'ルーター'})です。インターネット(衛星)へ出る構成は、WS3をデフォルトゲートウェイにした場合に対応しています`,
    };
  }
  const ws3 = gw.gwDevice;
  // 帰りのパケットは、送信元がインターネットのアドレスのまま LAN に入ってくる
  const held = ipsgHeld(net, reversePath(gw.portPath), portKey(ws3.id, gw.gwIf.portId), null, dstIp);
  if (held) return { success: false, portPath: gw.portPath, message: `${dstIp} からの返事が戻れません: ${held.why}` };
  const up = ws3Uplink(net, ws3);
  if (!up.ok) return { success: false, portPath: joinPaths(gw.portPath, up.path), message: up.message };

  const fw = firewallVerdict(ws3, srcIf.ip, dstIp, protocol, port);
  if (!fw.allowed) {
    return {
      success: false,
      portPath: gw.portPath,
      message: `${ws3.name} のファイアウォール(ルール${fw.rule}: ${protocol}${port ? `/${port}` : ''} 拒否)で ${srcIf.ip} → ${dstIp} が遮断されました`,
    };
  }
  return {
    success: true,
    portPath: joinPaths(gw.portPath, up.path),
    ws3,
    sat: up.sat,
    inet: up.inet,
    fwNote: fw.note || '',
    natNote: `NAT: ${srcIf.ip} → ${ws3.name}のグローバルIP(APN「${ws3.ws3.apn}」で割当)`,
  };
}

function rttSamples(baseMs, count) {
  const list = [];
  for (let i = 0; i < count; i++) list.push(Math.round(baseMs + Math.random() * 80 - 20));
  return list;
}

function pingStatsLines(dstIp, sent, rtts) {
  const recv = rtts.length;
  const lost = sent - recv;
  const lines = [
    '',
    `${dstIp} の ping 統計:`,
    `    パケット数: 送信 = ${sent}、受信 = ${recv}、損失 = ${lost} (${Math.round((lost / sent) * 100)}% の損失)、`,
  ];
  if (recv > 0) {
    const min = Math.min(...rtts);
    const max = Math.max(...rtts);
    const avg = Math.round(rtts.reduce((a, b) => a + b, 0) / recv);
    lines.push('ラウンド トリップの概算時間 (ミリ秒):', `    最小 = ${min}ms、最大 = ${max}ms、平均 = ${avg}ms`);
  }
  return lines;
}

/**
 * IPアドレス宛ての ping (コマンドプロンプト用)。宛先はトポロジー内の機器でもインターネット側でもよい
 * @returns { success, message, lines, devicePath, portPath, replyPortPath }
 */
function pingIp(devices, connections, srcDeviceId, dstIp, count) {
  const n = count || 4;
  const src = findDevice(devices, srcDeviceId);
  const net = makeNet(devices, connections);
  const startPath = [portKey(src.id, src.ports[0].id)];
  const header = `${dstIp} に ping を送信しています 32 バイトのデータ:`;
  const timeoutResult = (message, portPath, replyPortPath) => ({
    success: false,
    message,
    lines: [header, ...Array(n).fill('要求がタイムアウトしました。'), ...pingStatsLines(dstIp, n, [])],
    devicePath: pathToDeviceIds(joinPaths(portPath, replyPortPath)),
    portPath,
    replyPortPath,
  });

  const problem = hostSetupProblem(net, src);
  if (problem) {
    return {
      success: false,
      message: problem,
      lines: [header, ...Array(n).fill('PING: 転送に失敗しました。一般エラーです。'), ...pingStatsLines(dstIp, n, [])],
      devicePath: [src.id],
      portPath: startPath,
    };
  }

  // トポロジー内の宛先(NAT の変換後アドレスも含む)
  const target = resolveDestination(net, dstIp);
  if (target) {
    const dIf = target.iface;
    const dDev = target.dev;
    if (!dDev) return timeoutResult(`${dstIp} は NAT で ${target.nat.local} に変換されますが、そのアドレスの機器が見つかりません`, startPath);
    if (dDev.id === src.id && !dIf.nat) {
      const zeros = Array(n).fill(0);
      return {
        success: true,
        message: `自分自身(${dstIp})への ping`,
        lines: [header, ...zeros.map(() => `${dstIp} からの応答: バイト数 =32 時間 <1ms TTL=128`), ...pingStatsLines(dstIp, n, zeros)],
        devicePath: [src.id],
      };
    }
    const ex = exchange(net, hostIface(src), dIf, dDev, { proto: 'icmp' }, () => oneWay(net, src, dIf));
    const forward = ex.forward;
    if (!forward.success) {
      if (forward.aclDenied) {
        // ACL で止めたルーターは「宛先に到達できません(ICMP unreachable)」を返す
        return {
          success: false,
          aclDenied: true,
          message: `往路(Echo Request)失敗: ${forward.message}`,
          lines: [header, ...Array(n).fill(`${forward.unreachFrom} からの応答: 宛先ホストに到達できません。`), ...pingStatsLines(dstIp, n, [])],
          devicePath: pathToDeviceIds(forward.portPath),
          portPath: forward.portPath,
        };
      }
      return timeoutResult(`往路(Echo Request)失敗: ${forward.message}`, forward.portPath);
    }
    const reply = ex.reply;
    if (!reply.success) {
      return timeoutResult(`${dDev.name} までは届きましたが、応答(Echo Reply)が戻れません: ${reply.message}`, forward.portPath, reply.portPath);
    }
    const forwardPath = forward.portPath;
    const replyPath = reply.portPath;
    const natText = ex.notes.length ? `。NAT: ${ex.notes.join('、')}` : '';
    const ttl = isGatewayDevice(dDev) || dDev.type === 'switch' ? 255 : 128;
    const rtts = Array(n).fill(0).map(() => 1 + Math.floor(Math.random() * 3));
    return {
      success: true,
      message: `${dstIp}(${dDev.name}) へ疎通成功${natText}`,
      lines: [header, ...rtts.map((t) => `${dstIp} からの応答: バイト数 =32 時間 =${t}ms TTL=${ttl}`), ...pingStatsLines(dstIp, n, rtts)],
      devicePath: pathToDeviceIds(joinPaths(forwardPath, replyPath)),
      portPath: forwardPath,
      replyPortPath: replyPath,
    };
  }

  // 同じネットワークのアドレスなのに持ち主がいない(ゲートウェイには渡さず、ARP で探して見つからない)
  const me = hostIface(src);
  if (sameSubnet(me.ip, me.mask, dstIp)) {
    return timeoutResult(`${dstIp} は ${src.name} と同じネットワークですが、そのアドレスの機器がありません(ARP に返事が来ない)`, startPath);
  }

  // インターネット側の宛先
  const out = hostToInternet(net, src, dstIp, 'ICMP', 0);
  if (!out.success) return timeoutResult(out.message, out.portPath);
  const host = findInternetHost(out.inet, dstIp);
  if (!host) {
    return timeoutResult(`${dstIp} はインターネット側に登録されていないため応答がありません(インターネットの設定でホストを追加できます)`, out.portPath);
  }
  const rtts = rttSamples((Number(out.sat.sat.rttMs) || 600) + 30, n);
  const avg = Math.round(rtts.reduce((a, b) => a + b, 0) / n);
  const notes = [out.natNote, out.fwNote].filter(Boolean).join(' / ');
  return {
    success: true,
    message: `${dstIp}(${host.name}) へ ${out.ws3.name} → ${out.sat.name} 経由で疎通成功(平均 ${avg}ms)。${notes}`,
    lines: [header, ...rtts.map((t) => `${dstIp} からの応答: バイト数 =32 時間 =${t}ms TTL=${host.ttl || 115}`), ...pingStatsLines(dstIp, n, rtts)],
    devicePath: pathToDeviceIds(joinPaths(out.portPath, reversePath(out.portPath))),
    portPath: out.portPath,
    replyPortPath: ecReply(net, out.portPath, dstIp, hostIface(src).ip),
  };
}

/**
 * nslookup (名前解決)。DNSサーバーはホストのDNS設定(DHCPならWS3)。WS3宛ての問い合わせはWS3が上位DNSへ中継する
 * @returns { success, ip, message, lines, devicePath, portPath }
 */
function nslookup(devices, connections, srcDeviceId, name, serverIp) {
  const src = findDevice(devices, srcDeviceId);
  const net = makeNet(devices, connections);
  const server = (serverIp || hostDnsServer(src) || '').trim();
  const startPath = [portKey(src.id, src.ports[0].id)];
  const fail = (message, lines, portPath) => ({
    success: false,
    message,
    lines,
    devicePath: pathToDeviceIds(portPath || startPath),
    portPath: portPath || startPath,
  });

  const problem = hostSetupProblem(net, src);
  if (problem) return fail(problem, ['*** 既定のサーバーを使用できません。']);
  if (!isValidIp(server)) return fail(`${src.name} にDNSサーバーが設定されていません`, ['*** 既定のサーバーを使用できません。']);

  const timeoutLines = ['DNS request timed out.', '    timeout was 2 seconds.', `*** 要求が ${server} にタイムアウトしました`];

  // 問い合わせ先がWS3(DNS中継)か、インターネット側のDNSか
  const proxy = findInterfacesByIp(net, server).find((i) => net.deviceMap.get(i.deviceId).type === 'ws3');
  let upstream = server;
  let path;
  let inet;
  let ws3Name = '';

  if (proxy) {
    const ws3 = net.deviceMap.get(proxy.deviceId);
    ws3Name = ws3.name;
    const toWs3 = oneWay(net, src, proxy);
    if (!toWs3.success) return fail(toWs3.message, timeoutLines, toWs3.portPath);
    const up = ws3Uplink(net, ws3);
    if (!up.ok) return fail(up.message, timeoutLines, joinPaths(toWs3.portPath, up.path));
    upstream = ws3.ws3.dns.primary || ws3.ws3.dns.secondary || '';
    if (!upstream) {
      const auto = up.inet.inet.hosts.find((h) => h.dns);
      if (!auto) return fail('APNから取得するDNSサーバーがインターネット側にありません', timeoutLines, joinPaths(toWs3.portPath, up.path));
      upstream = auto.ip;
    }
    const fw = firewallVerdict(ws3, hostIface(src).ip, upstream, 'UDP', 53);
    if (!fw.allowed) {
      return fail(`${ws3.name} のファイアウォール(ルール${fw.rule}: UDP/53 拒否)でDNSの問い合わせ(→${upstream})が遮断されました`, timeoutLines, toWs3.portPath);
    }
    inet = up.inet;
    path = joinPaths(toWs3.portPath, up.path);
  } else {
    const r = hostToInternet(net, src, server, 'UDP', 53);
    if (!r.success) return fail(r.message, timeoutLines, r.portPath);
    inet = r.inet;
    path = r.portPath;
  }

  const dnsHost = findInternetHost(inet, upstream);
  if (!dnsHost || !dnsHost.dns) {
    return fail(`DNSサーバー ${upstream} がインターネット側で応答しません(DNSサーバーとして登録されていません)`, timeoutLines, path);
  }

  const serverLabel = proxy ? 'UnKnown' : dnsHost.name;
  const devicePath = pathToDeviceIds(joinPaths(path, reversePath(path)));
  const head = [`サーバー:  ${serverLabel}`, `Address:  ${server}`, ''];
  const via = proxy ? `(${ws3Name} が ${upstream} へ中継)` : '';
  const q = String(name || '').trim().toLowerCase();
  const rec = inet.inet.records.find((r) => r.name.toLowerCase() === q);
  if (!rec) {
    return {
      success: false,
      message: `${upstream}(${dnsHost.name}) から応答あり: ${name} は存在しません${via}`,
      lines: [...head, `*** ${serverLabel} が ${name} を見つけられません: Non-existent domain`],
      devicePath,
      portPath: path,
      replyPortPath: ecReply(net, path, server, hostIface(src).ip),
      server,
      upstream,
    };
  }
  return {
    success: true,
    ip: rec.ip,
    message: `${upstream}(${dnsHost.name}) から応答あり: ${name} → ${rec.ip}${via}`,
    lines: [...head, '権限のない回答:', `名前:    ${rec.name}`, `Address:  ${rec.ip}`],
    devicePath,
    portPath: path,
    replyPortPath: ecReply(net, path, server, hostIface(src).ip),
    server,
    upstream,
  };
}

/**
 * ping の経路がスイッチのポートミラーリング設定によってキャプチャ可能かを判定する
 * @returns [{ switchName, capturePortName, captureDeviceName, viaPortNames: [in, out] }]
 */
function findMirrorCaptures(devices, connections, portPath) {
  if (!portPath || portPath.length < 2) return [];
  portPath = expandTunnelPath(portPath);
  const captures = [];
  // L3 スイッチの中の「SVI → SVI」や Port-channel は飛ばして、入ったポートと出たポートだけ見る
  const own = (k) => deviceIdFromPortKey(portPath[k] || '');
  portPath = portPath.filter((key, k) => !(/::(vlan|po)\d+$/.test(key) && own(k - 1) === own(k) && own(k + 1) === own(k)));

  for (let i = 0; i < portPath.length - 1; i++) {
    const deviceIdA = deviceIdFromPortKey(portPath[i]);
    const deviceIdB = deviceIdFromPortKey(portPath[i + 1]);
    if (deviceIdA !== deviceIdB) continue; // スイッチ内部の通過(入ポート→出ポート)だけを見る

    const sw = findDevice(devices, deviceIdA);
    if (!sw || sw.type !== 'switch' || !sw.mirror || !sw.mirror.destinationPort) continue;

    const inPortId = portIdFromPortKey(portPath[i]);
    const outPortId = portIdFromPortKey(portPath[i + 1]);
    const sourcePorts = sw.mirror.sourcePorts || [];
    if (!sourcePorts.includes(inPortId) && !sourcePorts.includes(outPortId)) continue;
    if (sw.mirror.destinationPort === inPortId || sw.mirror.destinationPort === outPortId) continue;

    const destConn = connections.find(
      (c) => (c.fromDevice === sw.id && c.fromPort === sw.mirror.destinationPort)
          || (c.toDevice === sw.id && c.toPort === sw.mirror.destinationPort)
    );
    if (!destConn) continue;
    const captureDeviceId = destConn.fromDevice === sw.id ? destConn.toDevice : destConn.fromDevice;
    const captureDevice = findDevice(devices, captureDeviceId);
    if (!captureDevice) continue;

    const inPortName = (sw.ports.find((p) => p.id === inPortId) || {}).name || inPortId;
    const outPortName = (sw.ports.find((p) => p.id === outPortId) || {}).name || outPortId;
    const destPortName = (sw.ports.find((p) => p.id === sw.mirror.destinationPort) || {}).name || sw.mirror.destinationPort;

    captures.push({
      switchName: sw.name,
      capturePortName: destPortName,
      captureDeviceName: captureDevice.name,
      viaPortNames: [inPortName, outPortName],
    });
  }

  return captures;
}

// WS3の状態表示用(衛星回線の状態と、Wi-Fiにつながっている機器)
function ws3Status(devices, connections, ws3) {
  const net = makeNet(devices, connections);
  const up = ws3Uplink(net, ws3);
  const clients = [];
  net.assoc.forEach((a, hostId) => {
    if (a.ok && a.ws3 && a.ws3.id === ws3.id) clients.push(net.deviceMap.get(hostId).name);
  });
  return { uplink: up, wifiClients: clients };
}

// ---- コマンドプロンプト用の追加ロジック ----

// ルーター/WS3のインターフェースのMAC(arp -a・netsh の BSSID 表示用)
function ifaceMac(deviceId, portId) {
  return macFromId(`${deviceId}/${portId}`);
}

// WS3のWi-Fiチャネル(「自動」のときは機器ごとに W56 の 100〜140ch から決まった値を使う)
function wifiChannel(ws3) {
  const ch = Number(ws3.ws3.wifi.channel);
  if (ch) return ch;
  const b = parseInt(macFromId(ws3.id).slice(-2), 16);
  return 100 + 4 * (b % 11);
}

// "53,443,8000-8010" -> Set
function parsePortList(text) {
  const set = new Set();
  String(text || '').split(',').forEach((part) => {
    const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) return;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (let p = a; p <= Math.min(b, 65535) && p - a < 2000; p++) set.add(p);
  });
  return set;
}

/**
 * tracert: 経由するルーター(ホップ)を順に返す
 * @returns { success, message, problem, hops: [{ ip, name, rtt, dst }], devicePath, portPath, replyPortPath }
 *   success=false のときは hops の後ろがタイムアウトになる
 */
function traceRoute(devices, connections, srcDeviceId, dstIp) {
  const src = findDevice(devices, srcDeviceId);
  const net = makeNet(devices, connections);
  const problem = hostSetupProblem(net, src);
  if (problem) {
    return { success: false, problem: true, message: problem, hops: [], devicePath: [src.id], portPath: [portKey(src.id, src.ports[0].id)] };
  }
  const ping = pingIp(devices, connections, srcDeviceId, dstIp, 1);
  const hops = [];
  const target = resolveDestination(net, dstIp);
  if (target) {
    const dIf = target.iface;
    const dDev = target.dev;
    if (dDev && dDev.id !== src.id) {
      net.pkt = makePkt({ proto: 'icmp' }, hostIface(src).ip, dstIp, false);
      net.srcIf = hostIface(src);
      const f = oneWay(net, src, dIf);
      net.pkt = null;
      (f.hops || []).filter((h) => h.deviceId !== dDev.id).forEach((h) => {
        hops.push({ ip: h.ip, name: net.deviceMap.get(h.deviceId).name, rtt: 1 });
      });
    }
    if (ping.success && dDev) hops.push({ ip: dstIp, name: dDev.name, rtt: 1, dst: true });
  } else {
    const gw = hostToGateway(net, src);
    if (gw.success) hops.push({ ip: gw.gwIf.ip, name: gw.gwDevice.name, rtt: 1 });
    const out = hostToInternet(net, src, dstIp, 'ICMP', 0);
    if (out.success) {
      const r = Number(out.sat.sat.rttMs) || 600;
      hops.push({ ip: out.sat.sat.groundIp || '100.64.0.1', name: `${out.sat.name}の地上局`, rtt: r, sat: true });
      const host = findInternetHost(out.inet, dstIp);
      if (ping.success && host) hops.push({ ip: dstIp, name: host.name, rtt: r + 30, sat: true, dst: true });
    }
  }
  return {
    success: ping.success,
    message: ping.message,
    hops,
    devicePath: ping.devicePath,
    portPath: ping.portPath,
    replyPortPath: ping.replyPortPath,
  };
}

/**
 * TCPのポートにつながるか (Test-NetConnection -Port)
 * WS3のファイアウォールはインターネット(APN)側への通信にだけ効く
 * @returns { success, pingOk, message, devicePath, portPath, replyPortPath, srcIp }
 */
function tcpTest(devices, connections, srcDeviceId, dstIp, port) {
  const src = findDevice(devices, srcDeviceId);
  const net = makeNet(devices, connections);
  const srcIp = src.ports[0].ip;
  const problem = hostSetupProblem(net, src);
  if (problem) return { success: false, pingOk: false, message: problem, devicePath: [src.id], srcIp };

  const ping = pingIp(devices, connections, srcDeviceId, dstIp, 1);
  const target = resolveDestination(net, dstIp);
  if (target) {
    const dDev = target.dev;
    if (!dDev) return { success: false, pingOk: false, message: `${dstIp} は NAT で ${target.nat.local} に変換されますが、そのアドレスの機器が見つかりません`, devicePath: [src.id], srcIp };
    const ex = exchange(net, hostIface(src), target.iface, dDev, { proto: 'tcp', port }, () => oneWay(net, src, target.iface));
    if (!ex.forward.success) {
      return { success: false, pingOk: ping.success, aclDenied: ex.forward.aclDenied, message: `${dstIp} の TCP/${port} へ届きません: ${ex.forward.message}`, devicePath: pathToDeviceIds(ex.forward.portPath), portPath: ex.forward.portPath, srcIp };
    }
    if (!ex.reply.success) {
      return {
        success: false,
        pingOk: ping.success,
        message: `${dDev.name} の TCP/${port} までは届きましたが、応答が戻れません: ${ex.reply.message}`,
        devicePath: pathToDeviceIds(joinPaths(ex.forward.portPath, ex.reply.portPath)),
        portPath: ex.forward.portPath,
        replyPortPath: ex.reply.portPath,
        srcIp,
      };
    }
    const { open: ok, what } = tcpListen(dDev, port, ex.seen); // js/login.js
    const natText = ex.notes.length ? `。NAT: ${ex.notes.join('、')}` : '';
    return {
      success: ok,
      pingOk: ping.success,
      message: ok
        ? `${dDev.name}(${dstIp}) の TCP/${port} に接続できました${what}${natText}`
        : `${dDev.name}(${dstIp}) は TCP/${port} で待ち受けていません(接続を拒否)${what}`,
      reach: true,
      dev: dDev,
      seen: ex.seen,
      devicePath: pathToDeviceIds(joinPaths(ex.forward.portPath, ex.reply.portPath)),
      portPath: ex.forward.portPath,
      replyPortPath: ex.reply.portPath,
      srcIp,
    };
  }

  const out = hostToInternet(net, src, dstIp, 'TCP', port);
  if (!out.success) {
    return { success: false, pingOk: ping.success, message: out.message, devicePath: pathToDeviceIds(out.portPath), portPath: out.portPath, srcIp };
  }
  const host = findInternetHost(out.inet, dstIp);
  if (!host) {
    return { success: false, pingOk: false, message: `${dstIp} はインターネット側に登録されていないため応答がありません`, devicePath: pathToDeviceIds(out.portPath), portPath: out.portPath, srcIp };
  }
  const ok = parsePortList(host.ports).has(port);
  return {
    success: ok,
    pingOk: ping.success,
    message: ok
      ? `${dstIp}(${host.name}) の TCP/${port} に ${out.ws3.name} → ${out.sat.name} 経由で接続できました`
      : `${dstIp}(${host.name}) は TCP/${port} で待ち受けていません(接続を拒否)`,
    devicePath: pathToDeviceIds(joinPaths(out.portPath, reversePath(out.portPath))),
    portPath: out.portPath,
    replyPortPath: ecReply(net, out.portPath, dstIp, hostIface(src).ip),
    srcIp,
  };
}

/**
 * 同じセグメントにいて、L2でつながっている相手(arp -a 用)
 * @returns [{ ip, mac, deviceId, isGateway, fake }]  fake: なりすましで MAC を書き換えた機器の名前
 */
function arpNeighbors(devices, connections, srcDeviceId) {
  const src = findDevice(devices, srcDeviceId);
  const net = makeNet(devices, connections);
  const srcIf = hostIface(src);
  if (!isValidIp(srcIf.ip) || !isValidIp(srcIf.mask) || srcIf.ip === '0.0.0.0') return [];
  const list = [];
  devices.forEach((d) => {
    if (d.id === src.id) return;
    const ifaces = isHost(d) ? (isValidIp(d.ports[0].ip) ? [hostIface(d)] : []) : l3Interfaces(d).concat(hsrpVips(net).filter((v) => v.deviceId === d.id));
    ifaces.forEach((i) => {
      if (!sameSubnet(srcIf.ip, srcIf.mask, i.ip)) return;
      const arp = arpSearchQuiet(net, srcIf, i);
      if (!arp.path && !arp.spoof) return;
      list.push({
        ip: i.ip,
        mac: arp.spoof ? arp.spoof.mac : isHost(d) ? d.mac : i.mac || ifaceMac(d.id, i.portId),
        fake: arp.spoof ? arp.spoof.name : '',
        deviceId: d.id,
        isGateway: i.ip === src.gateway,
      });
    });
  });
  return list;
}

// ---- ルーター/スイッチ(IOS CLI)用 ----

// Port-channel の状態: 束ねているポートが1本でもあれば up
function poStatus(devices, connections, sw, group) {
  const po = poConfig(sw, group);
  if (!po) return 'down';
  if (po.shutdown) return 'admin';
  // makeNet から呼ばれることもあるので、束ねる計算に要るものだけ作る
  const net = { devices, deviceMap: new Map(devices.map((d) => [d.id, d])), cables: new Map() };
  liveCables(net.deviceMap, connections).forEach(([a, b]) => net.cables.set(a, b).set(b, a));
  return etherChannels(net).groups.get(sw.id).get(group).up ? 'up' : 'down';
}

// ポートの状態: 'admin'(shutdown) / 'up' / 'down'(ケーブルなし・相手がshutdown)
function portStatus(devices, connections, deviceId, portId) {
  const dev = findDevice(devices, deviceId);
  const port = dev && dev.ports.find((p) => p.id === portId);
  if (!port && dev && dev.type === 'switch' && /^vlan\d+$/.test(portId)) {
    const v = (dev.svis || []).find((x) => `vlan${x.vlan}` === portId);
    const s = v ? sviStatus(devices, connections, dev, v) : 'down';
    return s === 'updown' ? 'down' : s;
  }
  if (!port && dev && dev.type === 'switch' && /^po\d+$/.test(portId)) return poStatus(devices, connections, dev, Number(portId.slice(2)));
  if (!port) return 'down';
  if (port.shutdown) return 'admin';
  if (port.errdis) return 'err';
  const c = connections.find((x) => (x.fromDevice === deviceId && x.fromPort === portId) || (x.toDevice === deviceId && x.toPort === portId));
  if (!c) return 'down';
  const mine = c.fromDevice === deviceId && c.fromPort === portId;
  const peer = findDevice(devices, mine ? c.toDevice : c.fromDevice);
  if (!peer) return 'down';
  if (isHost(peer) && peer.conn === 'wifi') return 'down';
  const pp = peer.ports.find((p) => p.id === (mine ? c.toPort : c.fromPort));
  return pp && (pp.shutdown || pp.errdis) ? 'down' : 'up';
}

// ---- 静的ルート + OSPF ----

function validStaticRoutes(router) {
  return (router.staticRoutes || [])
    .filter((r) => [r.network, r.mask, r.nextHop].every(isValidIp))
    .map((r) => ({ network: r.network, mask: r.mask, nextHop: r.nextHop, code: maskLength(r.mask) === 0 ? 'S*' : 'S', ad: 1, metric: 0 }));
}

// ルーターが使うルート(静的ルート + OSPFで覚えたルート。同じ宛先なら AD の小さい静的ルートを使う)
function routerRoutes(net, router) {
  const st = validStaticRoutes(router);
  if (!canRoute(router)) return router.type === 'switch' ? [] : st;
  const os = ospfRoutes(net, router).filter((o) => !st.some((x) => x.network === o.network && x.mask === o.mask));
  return st.concat(os);
}

// OSPF の network <アドレス> <ワイルドカード> area <番号>
function wildcardMatch(ip, network, wildcard) {
  if (![ip, network, wildcard].every(isValidIp)) return false;
  const care = ~ipToInt(wildcard) >>> 0;
  return ((ipToInt(ip) & care) >>> 0) === ((ipToInt(network) & care) >>> 0);
}

function normArea(a) {
  const t = String(a).trim();
  return isValidIp(t) ? String(ipToInt(t)) : String(Number(t));
}

// ルーターID: router-id の設定 → 無ければインターフェースの一番大きいIP
function ospfRouterId(device) {
  if (device.ospf && isValidIp(device.ospf.routerId)) return device.ospf.routerId;
  const ips = l3Interfaces(device).map((i) => i.ip).filter(isValidIp);
  if (!ips.length) return '0.0.0.0';
  return ips.reduce((x, y) => (ipToInt(y) > ipToInt(x) ? y : x));
}

/**
 * OSPF の状態(ネットワーク全体)。makeNet の結果ごとに1回だけ計算する
 * ifs: OSPF が動いているインターフェース / adj: ネイバー(FULL)の組 / issues: ネイバーになれない理由
 */
function ospfState(net) {
  if (net.ospfCache) return net.ospfCache;
  const ifs = [];
  net.devices.filter((d) => canRoute(d) && d.ospf).forEach((r) => {
    const rid = ospfRouterId(r);
    l3Interfaces(r).filter((i) => isValidIp(i.mask)).forEach((i) => {
      const nw = (r.ospf.networks || []).find((n) => wildcardMatch(i.ip, n.network, n.wildcard));
      if (!nw) return;
      ifs.push({
        r,
        i,
        rid,
        area: normArea(nw.area),
        areaText: String(nw.area),
        passive: (r.ospf.passive || []).includes(i.ifName),
        up: portStatus(net.devices, net.connections, r.id, i.portId) === 'up',
      });
    });
  });
  const adj = [];
  const issues = [];
  for (let x = 0; x < ifs.length; x++) {
    for (let y = x + 1; y < ifs.length; y++) {
      const a = ifs[x];
      const b = ifs[y];
      if (a.r === b.r || !a.up || !b.up || a.passive || b.passive) continue;
      if (!sameSubnet(a.i.ip, a.i.mask, b.i.ip) && !sameSubnet(b.i.ip, b.i.mask, a.i.ip)) continue;
      const link = l2Search(net, portKey(a.r.id, a.i.portId), a.i.tag, ifaceTarget(b.i));
      if (!link) continue;
      const where = `${a.r.name} ${a.i.ifName} ↔ ${b.r.name} ${b.i.ifName}`;
      const issue = (text) => issues.push({ routers: [a.r.id, b.r.id], text: `${where}: ${text}` });
      if (a.i.mask !== b.i.mask) { issue(`サブネットマスクが違う(${a.i.mask} / ${b.i.mask})ためネイバーになれません`); continue; }
      if (a.area !== b.area) { issue(`エリア番号が違う(area ${a.areaText} / area ${b.areaText})ためネイバーになれません`); continue; }
      if (a.rid === b.rid) { issue(`ルーターIDが同じ(${a.rid})ためネイバーになれません`); continue; }
      const blocked = ospfAclBlock(a, b) || ospfAclBlock(b, a);
      if (blocked) { issue(blocked); continue; }
      const held = ipsgHeld(net, link, portKey(a.r.id, a.i.portId), a.i.tag, a.i.ip) || ipsgHeld(net, reversePath(link), portKey(b.r.id, b.i.portId), b.i.tag, b.i.ip);
      if (held) { issue(held.why); continue; }
      adj.push([a, b]);
    }
  }
  // 片方だけ OSPF / 片方だけ passive も、つながっていれば理由として出す
  net.devices.filter((d) => canRoute(d) && d.ospf).forEach((r) => {
    ifs.filter((x) => x.r === r && x.passive && x.up).forEach((x) => {
      issues.push({ routers: [r.id], text: `${r.name} ${x.i.ifName} は passive-interface のため Hello を送りません(このインターフェースではネイバーを作りません)` });
    });
  });
  net.ospfCache = { ifs, adj, issues };
  return net.ospfCache;
}

// 受け取る側の ACL(in)が OSPF の Hello を止めていないか
function ospfAclBlock(x, from) {
  const cfg = ifConfigOf(x.r, x.i.portId, x.i.tag);
  if (!cfg || !cfg.aclIn) return null;
  const v = aclEvaluate(x.r, cfg.aclIn, { proto: 'ospf', src: from.i.ip, dst: '224.0.0.5' });
  if (v.permit) return null;
  return `${x.r.name} ${x.i.ifName} の ACL ${cfg.aclIn}(in)が OSPF の Hello(${from.i.ip} → 224.0.0.5)を拒否しているためネイバーになれません`;
}

// DR/BDR の役割(同じセグメントでルーターIDが一番大きいのが DR、次が BDR)
function ospfRole(s, ifx) {
  const peers = s.adj.filter((p) => p.includes(ifx)).map((p) => (p[0] === ifx ? p[1] : p[0]));
  const members = [ifx, ...peers].sort((a, b) => ipToInt(b.rid) - ipToInt(a.rid));
  const idx = members.indexOf(ifx);
  return idx === 0 ? 'DR' : idx === 1 ? 'BDR' : 'DROTHER';
}

// OSPF で覚えたルート(コストはギガビットのリンク1つ=1 として計算)
function ospfRoutes(net, router) {
  const s = ospfState(net);
  if (!s.ifs.some((x) => x.r.id === router.id)) return [];
  const dist = new Map([[router.id, 0]]);
  const first = new Map();
  const queue = [router.id];
  while (queue.length) {
    const u = queue.shift();
    s.adj.forEach((pair) => {
      [[pair[0], pair[1]], [pair[1], pair[0]]].forEach(([x, y]) => {
        if (x.r.id !== u || dist.has(y.r.id)) return;
        dist.set(y.r.id, dist.get(u) + 1);
        first.set(y.r.id, u === router.id ? { nextHop: y.i.ip, outIf: x.i.ifName, area: x.area } : first.get(u));
        queue.push(y.r.id);
      });
    });
  }
  const connected = l3Interfaces(router).filter((i) => isValidIp(i.mask))
    .map((i) => `${intToIp((ipToInt(i.ip) & ipToInt(i.mask)) >>> 0)}/${i.mask}`);
  const best = new Map();
  const offer = (route) => {
    const key = `${route.network}/${route.mask}`;
    const cur = best.get(key);
    if (!cur || route.metric < cur.metric) best.set(key, route);
  };
  s.ifs.forEach((x) => {
    if (x.r.id === router.id || !dist.has(x.r.id) || !x.up) return;
    const network = intToIp((ipToInt(x.i.ip) & ipToInt(x.i.mask)) >>> 0);
    if (connected.includes(`${network}/${x.i.mask}`)) return;
    const f = first.get(x.r.id);
    offer({ network, mask: x.i.mask, nextHop: f.nextHop, iface: f.outIf, metric: dist.get(x.r.id) + 1, code: f.area === x.area ? 'O' : 'O IA', ad: 110 });
  });
  // default-information originate: デフォルトルートを持つルーターが OSPF で配る
  net.devices.filter((d) => canRoute(d) && d.ospf && d.ospf.defaultOriginate && d.id !== router.id && dist.has(d.id)).forEach((d) => {
    if (!validStaticRoutes(d).some((r) => r.code === 'S*')) return;
    const f = first.get(d.id);
    offer({ network: '0.0.0.0', mask: '0.0.0.0', nextHop: f.nextHop, iface: f.outIf, metric: 1, code: 'O*E2', ad: 110 });
  });
  return [...best.values()];
}

/**
 * show ip ospf neighbor / interface 用
 * @returns { enabled, routerId, neighbors: [{ rid, ip, ifName, role, name }], interfaces: [...], issues: [文字列] }
 */
function ospfInfo(devices, connections, routerId) {
  const r = findDevice(devices, routerId);
  const net = makeNet(devices, connections);
  const s = ospfState(net);
  const neighbors = [];
  s.adj.forEach((pair) => {
    [[pair[0], pair[1]], [pair[1], pair[0]]].forEach(([me, nb]) => {
      if (me.r.id !== routerId) return;
      neighbors.push({ rid: nb.rid, ip: nb.i.ip, ifName: me.i.ifName, role: ospfRole(s, nb), name: nb.r.name });
    });
  });
  const interfaces = s.ifs.filter((x) => x.r.id === routerId).map((x) => ({
    ifName: x.i.ifName,
    ip: x.i.ip,
    mask: x.i.mask,
    area: x.areaText,
    passive: x.passive,
    up: x.up,
    role: x.passive || !x.up ? (x.up ? 'DR' : 'DOWN') : ospfRole(s, x),
    nbrs: s.adj.filter((p) => p.includes(x)).length,
  }));
  return {
    enabled: Boolean(r && r.ospf),
    routerId: r ? ospfRouterId(r) : '0.0.0.0',
    neighbors,
    interfaces,
    issues: s.issues.filter((x) => x.routers.includes(routerId)).map((x) => x.text),
  };
}

/**
 * ルーターのルーティングテーブル(show ip route 用)
 * C=直接接続 / L=自分のアドレス / S=静的ルート(ネクストホップが直接接続のセグメントに無いものは載らない) / O=OSPF
 */
function routingTable(devices, connections, routerId) {
  const r = findDevice(devices, routerId);
  const net = makeNet(devices, connections);
  const up = l3Interfaces(r).filter((i) => isValidIp(i.mask) && portStatus(devices, connections, r.id, i.portId) === 'up');
  const entries = [];
  up.forEach((i) => {
    const m = ipToInt(i.mask);
    entries.push({ code: 'C', network: intToIp((ipToInt(i.ip) & m) >>> 0), mask: i.mask, iface: i.ifName });
    entries.push({ code: 'L', network: i.ip, mask: '255.255.255.255', iface: i.ifName });
  });
  routerRoutes(net, r).forEach((rt) => {
    if (!up.some((i) => sameSubnet(i.ip, i.mask, rt.nextHop))) return;
    entries.push(rt);
  });
  return entries;
}

// ルーターが dstIp へ送るときに使う自分のインターフェース(送信元IPになる)
function routerEgress(net, router, dstIp) {
  const ifaces = l3Interfaces(router).filter((i) => isValidIp(i.mask));
  const c = ifaces.find((i) => sameSubnet(i.ip, i.mask, dstIp));
  if (c) return c;
  const routes = routerRoutes(net, router)
    .filter((r) => ipInNetwork(dstIp, r.network, r.mask))
    .sort((a, b) => maskLength(b.mask) - maskLength(a.mask));
  for (const rt of routes) {
    const o = ifaces.find((i) => sameSubnet(i.ip, i.mask, rt.nextHop));
    if (o) return o;
  }
  return null;
}

/**
 * スイッチ(SVI)から宛先インターフェースへの片道。別セグメントは ip default-gateway のルーターへ渡す
 * @returns { success, portPath, message, hops, srcIf }
 */
function switchOneWay(net, sw, dstIf) {
  const svis = l3Interfaces(sw).filter((i) => isValidIp(i.mask));
  const start = [portKey(sw.id, sw.ports[0].id)];
  if (!svis.length) {
    return { success: false, portPath: start, message: `${sw.name} に管理用IP(interface vlan)がありません(IP未設定・shutdown・VLAN未作成のどれか)` };
  }
  const local = svis.find((i) => sameSubnet(i.ip, i.mask, dstIf.ip));
  if (local) {
    const arp = arpSearch(net, local, dstIf);
    if (arp.path) return { ...arriveAt(net, dstIf, arp.path, new Set(), 0), srcIf: local, hops: [] };
    return { success: false, portPath: arp.at || start, srcIf: local, message: `${local.label} から ${dstIf.ip} へ届きません: ${arp.why || diagnoseL2(net, local, dstIf)}` };
  }
  const gwIp = sw.ios && sw.ios.defaultGateway;
  if (!isValidIp(gwIp)) {
    return { success: false, portPath: start, message: `${sw.name} に ip default-gateway が無いため、別セグメント(${dstIf.ip})へ送れません` };
  }
  const out = svis.find((i) => sameSubnet(i.ip, i.mask, gwIp));
  if (!out) return { success: false, portPath: start, message: `${sw.name} の ip default-gateway(${gwIp})が管理用IPと別のセグメントです` };
  const gwIfs = findInterfacesByIp(net, gwIp).filter((i) => isGatewayDevice(net.deviceMap.get(i.deviceId)));
  if (!gwIfs.length) return { success: false, portPath: start, srcIf: out, message: hsrpNoActive(net, gwIp) || `デフォルトゲートウェイ(${gwIp})を持つルーターが見つかりません` };
  let held = {};
  for (const g of gwIfs) {
    const arp = arpSearch(net, out, g);
    const p = arp.path;
    if (arp.why && !held.why) held = arp;
    if (!p) continue;
    const gwDev = net.deviceMap.get(g.deviceId);
    const r = routeFromRouter(net, gwDev, dstIf, new Set([gwDev.id]), 0, g);
    const hops = [{ ip: g.realIp || g.ip, deviceId: gwDev.id }, ...(r.hops || [])];
    return r.success
      ? { success: true, portPath: joinPaths(p, r.portPath), hops, srcIf: out }
      : { ...r, success: false, portPath: joinPaths(p, r.portPath), message: r.message, hops, srcIf: out };
  }
  return { success: false, portPath: held.at || start, srcIf: out, message: `デフォルトゲートウェイ(${gwIp})へ届きません: ${held.why || diagnoseL2(net, out, gwIfs[0])}` };
}

// 宛先機器から送信元インターフェースへの応答(復路)
function l3Reply(net, dDev, toIf) {
  if (isHost(dDev)) return oneWay(net, dDev, toIf);
  if (dDev.type === 'switch' && !canRoute(dDev)) return switchOneWay(net, dDev, toIf);
  return routeFromRouter(net, dDev, toIf, new Set([dDev.id]), 0);
}

// スイッチの SVI の状態: admin / up / updown(VLANに up のポートが無い) / down(VLAN が無い)
function sviStatus(devices, connections, sw, svi) {
  if (svi.shutdown) return 'admin';
  if (!switchHasVlan(sw, svi.vlan)) return 'down';
  const active = sw.ports.some((p) => !p.routed && !dot1xBlocked(p) && portStatus(devices, connections, sw.id, p.id) === 'up'
    && (p.mode === 'trunk' ? trunkAllows(p, svi.vlan) : accessVlanOf(p) === svi.vlan));
  return active ? 'up' : 'updown';
}

/**
 * ルーター/スイッチからの ping / traceroute
 * @returns { success, self, noRoute, message, srcIp, hops: [{ ip, name, dst }], devicePath, portPath, replyPortPath }
 */
function routerPing(devices, connections, routerId, dstIp, kind = { proto: 'icmp' }) {
  const router = findDevice(devices, routerId);
  const net = makeNet(devices, connections);
  const start = [portKey(router.id, router.ports[0].id)];
  const own = l3Interfaces(router).concat(hsrpVips(net).filter((v) => v.deviceId === router.id)).find((i) => i.ip === dstIp);
  if (own) return { success: true, self: true, message: `${router.name} 自身のアドレス(${own.ifName})`, srcIp: dstIp, hops: [], devicePath: [router.id] };
  const target = resolveDestination(net, dstIp);
  const sw = router.type === 'switch' && !canRoute(router); // 自分では転送しないスイッチ(管理用 IP から出す)
  let srcIf = null;
  if (!sw) {
    srcIf = routerEgress(net, router, dstIp);
    if (!srcIf) {
      return { success: false, noRoute: true, message: `${router.name} のルーティングテーブルに ${dstIp} 宛てのルートがありません(直接接続・静的ルート・OSPF のどれにもありません)`, hops: [], devicePath: [router.id], portPath: start };
    }
  }
  if (!target || !target.dev) {
    return { success: false, message: `${dstIp} を持つ機器がこのトポロジー内にありません(ルーター/スイッチからインターネット側への ping は未対応)`, srcIp: srcIf ? srcIf.ip : '', hops: [], devicePath: [router.id], portPath: start };
  }
  const dIf = target.iface;
  const dDev = target.dev;
  if (sw) srcIf = switchSrcIf(router, dstIp);
  const fromIf = srcIf || { deviceId: router.id, portId: router.ports[0].id, tag: null, ip: '0.0.0.0', mask: '0.0.0.0' };
  const ex = exchange(net, fromIf, dIf, dDev, kind, () => (sw ? switchOneWay(net, router, dIf) : routeFromRouter(net, router, dIf, new Set([router.id]), 0)));
  const forward = ex.forward;
  if (sw) srcIf = forward.srcIf || srcIf;
  const hops = (forward.hops || []).filter((h) => h.deviceId !== dDev.id)
    .map((h) => ({ ip: h.ip, name: net.deviceMap.get(h.deviceId).name }));
  if (!forward.success) {
    return { success: false, aclDenied: forward.aclDenied, message: `往路(Echo Request)失敗: ${forward.message}`, srcIp: srcIf ? srcIf.ip : '', hops, devicePath: pathToDeviceIds(forward.portPath), portPath: forward.portPath };
  }
  const reply = ex.reply;
  if (!reply.success) {
    return {
      success: false,
      message: `${dDev.name} までは届きましたが、応答(Echo Reply)が戻れません: ${reply.message}`,
      srcIp: srcIf.ip,
      hops,
      devicePath: pathToDeviceIds(joinPaths(forward.portPath, reply.portPath)),
      portPath: forward.portPath,
      replyPortPath: reply.portPath,
    };
  }
  hops.push({ ip: dstIp, name: dDev.name, dst: true });
  return {
    success: true,
    message: `${router.name}(${srcIf.ip}) → ${dDev.name}(${dstIp}) 疎通成功`,
    dstId: dDev.id,
    seen: ex.seen,
    srcIp: srcIf.ip,
    hops,
    devicePath: pathToDeviceIds(joinPaths(forward.portPath, reply.portPath)),
    portPath: forward.portPath,
    replyPortPath: reply.portPath,
  };
}

// スイッチが dstIp へ送るときに使う SVI(同じセグメント → ip default-gateway と同じセグメント)
function switchSrcIf(sw, dstIp) {
  const svis = l3Interfaces(sw).filter((i) => isValidIp(i.mask));
  const local = svis.find((i) => sameSubnet(i.ip, i.mask, dstIp));
  if (local) return local;
  const gw = sw.ios && sw.ios.defaultGateway;
  return isValidIp(gw) ? svis.find((i) => sameSubnet(i.ip, i.mask, gw)) || null : null;
}

// 機器のポートからタグ tag で出てくるフレームの送信元MAC(MACアドレステーブル用)
function endpointMacs(net, dev, portId, tag) {
  if (isHost(dev)) return tag == null && dev.ports[0].id === portId ? [dev.mac] : [];
  if (!l3Interfaces(dev).some((i) => i.portId === portId && i.tag === tag)) return [];
  // HSRP の Active は、自分の MAC のほかに仮想 MAC も使う
  const virtual = hsrpVips(net).filter((v) => v.deviceId === dev.id && v.portId === portId && v.tag === tag).map((v) => v.mac);
  return [ifaceMac(dev.id, portId), ...virtual];
}

/**
 * スイッチのMACアドレステーブル(show mac address-table 用)
 * シミュレーションなので、L2でつながっている機器はすべて学習済みとして返す
 * @returns [{ vlan, mac, portName }]
 */
function macTable(devices, connections, switchId) {
  const sw = findDevice(devices, switchId);
  const net = makeNet(devices, connections);
  const rows = [];
  const seen = new Set();
  sw.ports.forEach((port) => {
    const f = etherChannels(net).flagOf.get(`${sw.id}|${port.id}`);
    const portName = f && f.flag === 'P' ? `Po${f.group}` : port.name;
    const secure = Boolean(port.psec && port.psec.enabled);
    macsBehind(net, sw, port).forEach(({ vlan, mac, dev, path }) => {
      const id = `${vlan}|${mac}`;
      if (seen.has(id) || psecBlockOnPath(net, path, mac)) return;
      seen.add(id);
      rows.push({ vlan, mac, portName, deviceName: dev.name, secure });
    });
  });
  return rows.sort((a, b) => a.vlan - b.vlan || a.mac.localeCompare(b.mac));
}

/**
 * ルーターのARP(show arp 用): 自分のインターフェースと、同じセグメントでL2的に届く相手
 * @returns [{ ip, mac, ifName, own }]
 */
function routerArp(devices, connections, routerId) {
  const r = findDevice(devices, routerId);
  const net = makeNet(devices, connections);
  const list = [];
  const vips = hsrpVips(net);
  l3Interfaces(r).filter((i) => isValidIp(i.mask)).forEach((i) => {
    list.push({ ip: i.ip, mac: ifaceMac(r.id, i.portId), ifName: i.ifName, own: true });
    vips.filter((v) => v.deviceId === r.id && v.ifName === i.ifName).forEach((v) => list.push({ ip: v.ip, mac: v.mac, ifName: i.ifName, own: true }));
    devices.forEach((d) => {
      if (d.id === r.id) return;
      const ifaces = isHost(d) ? (isValidIp(d.ports[0].ip) ? [hostIface(d)] : []) : l3Interfaces(d).concat(vips.filter((v) => v.deviceId === d.id));
      ifaces.forEach((n) => {
        if (!sameSubnet(i.ip, i.mask, n.ip) || n.ip === i.ip) return;
        const arp = arpSearchQuiet(net, i, n);
        if (!arp.path && !arp.spoof) return;
        list.push({ ip: n.ip, mac: arp.spoof ? arp.spoof.mac : isHost(d) ? d.mac : n.mac || ifaceMac(d.id, n.portId), ifName: i.ifName, own: false });
      });
    });
  });
  return list;
}

/**
 * CDPの隣接機器(show cdp neighbors 用): ケーブルで直接つながっているルーター/スイッチ
 * @returns [{ name, type, localPort, peerPort }]
 */
function cdpNeighbors(devices, connections, deviceId) {
  const list = [];
  connections.forEach((c) => {
    [[c.fromDevice, c.fromPort, c.toDevice, c.toPort], [c.toDevice, c.toPort, c.fromDevice, c.fromPort]].forEach(([a, ap, b, bp]) => {
      if (a !== deviceId) return;
      const me = findDevice(devices, a);
      const peer = findDevice(devices, b);
      if (!me || !peer || !(peer.type === 'router' || peer.type === 'switch' || isAirDevice(peer))) return;
      const myPort = me.ports.find((p) => p.id === ap);
      const peerPort = peer.ports.find((p) => p.id === bp);
      if (!myPort || !peerPort || myPort.shutdown || peerPort.shutdown) return;
      list.push({ name: peer.name, type: isL3Switch(peer) ? 'l3switch' : peer.type, localPort: myPort.name, peerPort: peerPort.name });
    });
  });
  return list;
}

// グローバル公開 (type="module" を使わないため)
window.NetLogic = {
  aclTypeOfNumber,
  findAcl,
  parseAclEntry,
  aclEntryText,
  aclEvaluate,
  aclMatches,
  clearAclMatches,
  aclSummary,
  ifConfigOf,
  isL3Switch,
  EC_METHODS,
  ecMethod,
  ecLoads,
  ecTest,
  ecFlows,
  canRoute,
  l3Configs,
  natTranslations,
  clearNatTranslations,
  natPoolAddrs,
  resolveDestination,
  portStatus,
  dhcpBindings,
  dhcpPoolFor,
  stpInfo,
  etherChannelInfo,
  switchPortViews,
  stpSummary,
  updateErrDisable,
  newHsrpGroup,
  hsrpMac,
  updateHsrp,
  hsrpInfo,
  newPsec,
  psecElsewhere,
  countPsecTraffic,
  errdisLabel,
  newPortChannel,
  ecModesOk,
  stpDefaultCost,
  routingTable,
  ospfInfo,
  sviStatus,
  wildcardMatch,
  routerPing,
  macTable,
  routerArp,
  cdpNeighbors,
  l3Interfaces,
  subifNum,
  maskLength,
  ifaceMac,
  wifiChannel,
  traceRoute,
  tcpTest,
  arpNeighbors,
  intToIp,
  isValidIp,
  ipToInt,
  sameSubnet,
  ipInNetwork,
  parseVlanList,
  normalizeDevice,
  normalizeMac,
  attachedSwitchPort,
  wifiAssociate,
  applyDhcp,
  hostDnsServer,
  ws3Status,
  portKey,
  pingCheck,
  pingIp,
  nslookup,
  findMirrorCaptures,
};

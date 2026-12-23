/*
 * wlan.js
 * 無線LAN(Lightweight AP + WLC)のロジック。DOM は触らない
 *
 * 考え方:
 *  - AP(device.type 'ap')は、WLC(device.type 'wlc')を見つけて登録(Join)すると電波を出す。
 *    見つけ方は 固定の設定 → DHCP のオプション43 → 同じネットワークへのブロードキャスト。制御は UDP 5246
 *  - 端末のフレームは、AP が CAPWAP(UDP 5247)で包んで WLC へ送り、WLC が VLAN に出す(中央転送)。
 *    FlexConnect + ローカルスイッチングのときは、AP が自分で VLAN に出す
 *  - AP も WLC も、自分の IP を1つ持つ「ホスト」として扱う(isHost)。管理用の通信はタグなし
 *
 * 経路のポートキー: 端末::p0 → ap::wlan(電波) → ap::capwap → wlc::capwap(トンネル) → wlc::p0 → スイッチ
 */

function isAirDevice(device) {
  return Boolean(device) && (device.type === 'ap' || device.type === 'wlc');
}

// インターフェース 'mgmt' = management(タグなし)。それ以外は wlc.interfaces の id
function newWlan(id) {
  return { id, profile: '', ssid: '', enabled: false, security: 'wpa2', psk: '', iface: 'mgmt', broadcast: true, flex: false };
}

function normalizeAir(device) {
  if (!isAirDevice(device)) return;
  device.conn = 'wired';
  if (typeof device.gateway !== 'string') device.gateway = '';
  device.dns = '';
  device.openPorts = device.type === 'wlc' ? '22,443' : ''; // WLC は管理画面(HTTPS)と SSH
  if (!device.mac) device.mac = macFromId(device.id);
  if (device.type === 'ap') {
    if (device.ipMode !== 'static') device.ipMode = 'dhcp';
    // mode: local(中央転送)| flexconnect、nativeVlan: FlexConnect で AP の管理用に使うタグなしの VLAN
    device.ap = Object.assign({ wlcIp: '', mode: 'local', nativeVlan: 1, radio: true, channel: '0' }, device.ap);
  } else {
    device.ipMode = 'static';
    device.wlc = Object.assign({ interfaces: [], wlans: [] }, device.wlc);
    device.wlc.wlans = device.wlc.wlans.map((w) => Object.assign(newWlan(w.id), w));
  }
}

// WLAN をつなぐ VLAN。0 = management(タグなし)、null = 選んだインターフェースが無い
function wlanVlan(wlc, wlan) {
  if (wlan.iface === 'mgmt') return 0;
  const i = wlc.wlc.interfaces.find((x) => String(x.id) === String(wlan.iface));
  return i ? i.vlan : null;
}

function wlanIfaceName(wlc, wlan) {
  if (wlan.iface === 'mgmt') return 'management';
  const i = wlc.wlc.interfaces.find((x) => String(x.id) === String(wlan.iface));
  return i ? i.name : '(未設定)';
}

function wlanVlanText(vlan) {
  return vlan ? `VLAN ${vlan}` : 'タグなし(management)';
}

// ---- AP の登録(CAPWAP Join)----

let airBusy = false; // Join を調べている間の makeNet では、Join を調べない(無限ループの防止)
const airTunnels = new Map(); // AP の ID -> { up, down }(トンネルが通る機器のポートの列。図の動きとミラーリング判定に使う)

/** @returns Map(AP の ID -> { ok, ap, wlc, how, message, path, back, goTrace, backTrace }) */
function apJoins(net) {
  if (net._joins) return net._joins;
  const map = new Map();
  if (airBusy) return map;
  const aps = net.devices.filter((d) => d.type === 'ap');
  net._joins = map;
  airTunnels.clear();
  if (!aps.length) return map;
  const keep = { q: quietProbe, t: simTrace, pkt: net.pkt, srcIf: net.srcIf, ret: net.natReturn, notes: net.natNotes };
  airBusy = true;
  quietProbe = true;
  try {
    aps.forEach((ap) => {
      const j = joinOne(net, ap);
      map.set(ap.id, j);
      if (j.ok) airTunnels.set(ap.id, { up: j.path, down: j.back });
    });
  } finally {
    airBusy = false;
    quietProbe = keep.q;
    simTrace = keep.t;
    Object.assign(net, { pkt: keep.pkt, srcIf: keep.srcIf, natReturn: keep.ret, natNotes: keep.notes });
  }
  // トンネルのリンク(物理的につながっているかの判定に使う)
  map.forEach((j) => {
    if (!j.ok) return;
    const a = portKey(j.ap.id, 'capwap');
    const b = portKey(j.wlc.id, 'capwap');
    [[a, b], [b, a]].forEach(([x, y]) => {
      if (!net.links.has(x)) net.links.set(x, []);
      net.links.get(x).push(y);
    });
  });
  return map;
}

function joinOne(net, ap) {
  const fail = (message) => ({ ok: false, ap, message });
  const apKey = portKey(ap.id, ap.ports[0].id);
  if (!net.cables.get(apKey)) return fail(`${ap.name} のポートにケーブルがつながっていません`);
  const problem = hostSetupProblem(net, ap);
  if (problem) return fail(problem);

  const cands = [];
  const put = (ip, how) => { if (isValidIp(ip) && !cands.some((c) => c.ip === ip)) cands.push({ ip, how }); };
  put(ap.ap.wlcIp, 'static');
  if (ap.ipMode === 'dhcp' && ap.dhcpInfo && ap.dhcpInfo.ok) put(ap.dhcpInfo.option43, 'option43');
  const wlcs = net.devices.filter((d) => d.type === 'wlc' && isValidIp(d.ports[0].ip) && isValidIp(d.ports[0].mask));
  wlcs.forEach((w) => { if (l2Search(net, apKey, null, ifaceTarget(hostIface(w)))) put(w.ports[0].ip, 'broadcast'); });

  if (!cands.length) {
    return fail(`${ap.name} は WLC の場所が分かりません(同じネットワークに WLC がいません。DHCP のオプション43 か、AP の設定で WLC の IP を教えます)`);
  }
  let last = '';
  for (const c of cands) {
    const from = { static: 'AP の設定', option43: 'DHCP のオプション43', broadcast: 'ブロードキャスト' }[c.how];
    const wlc = wlcs.find((w) => w.ports[0].ip === c.ip);
    if (!wlc) {
      last = last || `${from}で教えられた ${c.ip} に WLC がいません`;
      continue;
    }
    simTrace = [];
    const wIf = hostIface(wlc);
    const ex = exchange(net, hostIface(ap), wIf, wlc, { proto: 'udp', port: 5246 }, () => oneWay(net, ap, wIf));
    const trace = simTrace;
    const cut = trace.findIndex((t) => t.start === 'reply');
    if (!ex.forward.success) last = last || `${wlc.name}(${c.ip})へ CAPWAP(UDP 5246)が届きません: ${ex.forward.message}`;
    else if (!ex.reply.success) last = last || `${wlc.name}(${c.ip})から AP へ返事が戻れません: ${ex.reply.message}`;
    else {
      return {
        ok: true, ap, wlc, how: c.how, howText: from, message: `${wlc.name}(${c.ip})に登録済み(${from}で発見)`,
        path: ex.forward.portPath, back: ex.reply.portPath, goTrace: trace.slice(0, cut), backTrace: trace.slice(cut),
      };
    }
  }
  return fail(last);
}

// ---- 端末の接続 ----

function airDistance(a, b) {
  return Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0));
}

/**
 * 端末が AP の SSID につながるか。同じ SSID の AP が複数あれば、図の上でいちばん近い AP を選ぶ
 * @returns null(その SSID の WLAN が無い) / { ok, ap, wlc, wlan, vlan, flex, message }
 */
function airAssociate(net, host) {
  const ssid = (host.wifi.ssid || '').trim();
  const list = net.devices.filter((d) => d.type === 'wlc').flatMap((wlc) => wlc.wlc.wlans.filter((w) => w.ssid === ssid).map((wlan) => ({ wlc, wlan })));
  if (!ssid || !list.length) return null;
  const on = list.filter((x) => x.wlan.enabled);
  const fail = (message, more) => ({ ok: false, message, ...more });
  if (!on.length) return fail(`SSID「${ssid}」の WLAN は ${list[0].wlc.name} で無効になっています(WLAN を有効にします)`);

  const joins = [...apJoins(net).values()];
  const found = on.flatMap((x) => joins.filter((j) => j.ok && j.wlc === x.wlc && j.ap.ap.radio).map((j) => ({ ...x, ap: j.ap })));
  if (!found.length) {
    const off = joins.find((j) => j.ok && on.some((x) => x.wlc === j.wlc));
    const ng = joins.find((j) => !j.ok);
    const why = off ? `${off.ap.name} の電波が OFF` : ng ? ng.message : 'AP がありません';
    return fail(`SSID「${ssid}」の電波を出している AP がありません: ${why}`);
  }
  found.sort((a, b) => airDistance(a.ap, host) - airDistance(b.ap, host));
  const { ap, wlc, wlan } = found[0];
  const at = { ap, wlc, wlan };
  if (wlan.security !== 'open') {
    if (wlan.psk.length < 8) return fail(`${wlc.name} の WLAN「${ssid}」に PSK(8〜63文字)が設定されていません`, at);
    if (wlan.psk !== host.wifi.password) return fail(`${ap.name}(SSID「${ssid}」)のWi-Fiパスワード(PSK)が違います(${wlan.security.toUpperCase()} の認証に失敗)`, at);
  }
  const vlan = wlanVlan(wlc, wlan);
  if (vlan === null) return fail(`${wlc.name} の WLAN「${ssid}」につなぐインターフェース(VLAN)が選ばれていません`, at);
  const flex = wlan.flex && ap.ap.mode === 'flexconnect';
  return { ok: true, ...at, vlan, flex, message: '' };
}

// Wi-Fi で AP につながっている端末: [{ host, ap, wlc, wlan, vlan, flex, tag }]。tag は有線側に出るときのタグ
function airClients(net) {
  if (airBusy) return [];
  if (net._air) return net._air;
  const list = [];
  net.assoc.forEach((a, hostId) => {
    if (!a.ok || !a.ap) return;
    const tag = a.vlan && !(a.flex && a.vlan === a.ap.ap.nativeVlan) ? a.vlan : null;
    list.push({ ...a, host: net.deviceMap.get(hostId), tag });
  });
  net._air = list;
  return list;
}

function airClientOf(net, id) {
  return airClients(net).find((c) => c.host.id === id) || null;
}

function airKey(dev, port) {
  return portKey(dev.id, port || dev.ports[0].id);
}

// ---- L2 の転送(l2Search から呼ばれる)----

/**
 * AP・WLC に着いたフレームの行き先。途中の AP・WLC の中とトンネルは mid にまとめる
 * fromId: 1つ前の機器(電波で着いたときの端末)
 * @returns [{ mid: [ポートキー], to, tag }]。self: true は WLC 自身が受け取る
 */
function airForward(net, key, tag, fromId) {
  const dev = net.deviceMap.get(deviceIdFromPortKey(key));
  const out = [];
  const clients = airClients(net);
  const wire = (d, mid, t) => {
    const k = airKey(d);
    const to = net.cables.get(k);
    if (to && k !== key) out.push({ mid: [...mid, k], to, tag: t });
  };
  const radio = (c, mid) => out.push({ mid: [...mid, airKey(c.ap, 'wlan')].filter((k) => k !== key || mid.length), to: airKey(c.host), tag: null });
  // WLC の中で、VLAN(0 = タグなし)に出す
  const fromWlc = (wlc, vlan, mid, exceptId) => {
    wire(wlc, mid, vlan || null);
    clients.filter((c) => !c.flex && c.wlc === wlc && c.vlan === vlan && c.host.id !== exceptId)
      .forEach((c) => radio(c, [...mid.length ? mid : [airKey(wlc, 'capwap')], airKey(c.ap, 'capwap')]));
  };

  if (dev.type === 'wlc') {
    fromWlc(dev, tag || 0, [], null);
    return out;
  }
  if (portIdFromPortKey(key) === 'wlan') {
    const me = clients.find((c) => c.host.id === fromId);
    if (!me) return out;
    if (me.flex) {
      wire(dev, [], me.tag);
      if (me.tag == null) out.push({ self: true, mid: [], to: airKey(dev), tag: null });
      clients.filter((c) => c.flex && c.ap === dev && c.tag === me.tag && c !== me).forEach((c) => radio(c, []));
      return out;
    }
    const mid = [airKey(dev, 'capwap'), airKey(me.wlc, 'capwap')];
    if (me.vlan === 0) out.push({ self: true, mid, to: airKey(me.wlc), tag: null });
    fromWlc(me.wlc, me.vlan, mid, me.host.id);
    return out;
  }
  // 有線側から AP へ: FlexConnect の端末宛て
  clients.filter((c) => c.flex && c.ap === dev && c.tag === (tag == null ? null : tag)).forEach((c) => radio(c, []));
  return out;
}

// トンネルを、実際に通る機器の列に置き換える(図の動き・ミラーリング判定用)
function expandTunnelPath(path) {
  if (!path || !airTunnels.size) return path;
  const out = [];
  path.forEach((key, i) => {
    out.push(key);
    const next = path[i + 1];
    if (!next || portIdFromPortKey(key) !== 'capwap' || portIdFromPortKey(next) !== 'capwap') return;
    const a = airTunnels.get(deviceIdFromPortKey(key));
    const b = airTunnels.get(deviceIdFromPortKey(next));
    out.push(...(a ? a.up : b ? b.down : []));
  });
  return out;
}

// ---- 設定の食い違い ----

/** WLC・FlexConnect の AP がつながるスイッチのポートが、必要な VLAN を運べるか */
function airIssues(net) {
  const issues = [];
  const checkPort = (dev, vlans, native, what) => {
    const peer = net.cables.get(airKey(dev));
    const s = peer ? getPort(net, peer) : {};
    if (!s.dev || s.dev.type !== 'switch' || !s.port || s.port.routed) return;
    const name = `${s.dev.name} ${s.port.name}`;
    if (s.port.mode !== 'trunk') {
      if (vlans.length) issues.push(`${name}(${dev.name} をつなぐポート)が access なので、${what}の VLAN ${vlans.join('・')} を運べません(trunk にします)`);
      return;
    }
    if (native && s.port.nativeVlan !== native) issues.push(`${dev.name} のネイティブVLAN(${native})と ${name} の native VLAN(${s.port.nativeVlan})が違います`);
    vlans.forEach((v) => {
      if (!trunkAllows(s.port, v)) issues.push(`${name}(${dev.name} をつなぐ trunk)の許可VLAN(${s.port.allowedVlans})に、${what}の VLAN ${v} が入っていません`);
      else if (!switchHasVlan(s.dev, v)) issues.push(`${s.dev.name} に VLAN ${v}(${what}で使う)が作られていません`);
    });
  };
  const joins = [...apJoins(net).values()].filter((j) => j.ok);
  net.devices.filter((d) => d.type === 'wlc').forEach((w) => {
    const on = w.wlc.wlans.filter((x) => x.enabled);
    const aps = joins.filter((j) => j.wlc === w);
    const uniq = (list) => [...new Set(list.map((x) => wlanVlan(w, x)).filter(Boolean))].sort((a, b) => a - b);
    checkPort(w, uniq(on.filter((x) => !x.flex || !aps.length || aps.some((j) => j.ap.ap.mode !== 'flexconnect'))), null, 'WLAN ');
    aps.filter((j) => j.ap.ap.mode === 'flexconnect').forEach((j) => {
      checkPort(j.ap, uniq(on.filter((x) => x.flex)).filter((v) => v !== j.ap.ap.nativeVlan), j.ap.ap.nativeVlan, 'FlexConnect の WLAN ');
    });
  });
  return issues;
}

// ---- 画面・コマンド用の情報 ----

function airInfo(devices, connections) {
  const net = makeNet(devices, connections);
  return { joins: apJoins(net), clients: airClients(net), issues: airIssues(net), assoc: net.assoc };
}

// AP のチャネル。自動のときは、AP ごとに重ならないように 36/40/44/48 を割り当てる(WLC の RRM の代わり)
function apAutoChannel(devices, ap) {
  return 36 + 4 * (Math.max(0, devices.filter((d) => d.type === 'ap').indexOf(ap)) % 4);
}

function apChannel(devices, ap) {
  return Number(ap.ap.channel) || apAutoChannel(devices, ap);
}

function apBssid(ap, wlan) {
  return ifaceMac(ap.id, `wlan${wlan.id}`);
}

function airSignal(ap, host) {
  return Math.round(Math.max(20, Math.min(99, 105 - airDistance(ap, host) / 9)));
}

/** 飛んでいる SSID の一覧(WS3 と AP)。@returns [{ ssid, broadcast, security, from, radios: [{ bssid, channel, name }] }] */
function airNetworks(devices, connections) {
  const list = devices.filter((d) => d.type === 'ws3' && d.ws3.wifi.enabled).map((d) => ({
    ssid: d.ws3.wifi.ssid, broadcast: d.ws3.wifi.broadcast, security: d.ws3.wifi.security === 'wpa2' ? 'wpa2' : 'open', from: 'ws3',
    radios: [{ bssid: ifaceMac(d.id, 'wlan'), channel: wifiChannel(d), dev: d }],
  }));
  if (!devices.some((d) => d.type === 'wlc')) return list;
  const joins = [...apJoins(makeNet(devices, connections)).values()].filter((j) => j.ok && j.ap.ap.radio);
  devices.filter((d) => d.type === 'wlc').forEach((w) => w.wlc.wlans.filter((x) => x.enabled && x.ssid).forEach((x) => {
    const radios = joins.filter((j) => j.wlc === w).map((j) => ({ bssid: apBssid(j.ap, x), channel: apChannel(devices, j.ap), dev: j.ap }));
    if (radios.length) list.push({ ssid: x.ssid, broadcast: x.broadcast, security: x.security, from: 'ap', radios });
  }));
  return list;
}

// ---- シミュレーションモード ----

/**
 * AP ↔ WLC のトンネルが通る区間。外側のヘッダー(outer)つき
 * @returns [{ from, to, tag, outer: { src, dst, ttl, srcMac, dstMac, up }, airNote }]
 */
function tunnelTxs(net, ap, up) {
  const j = apJoins(net).get(ap.id);
  if (!j || !j.ok) return [];
  const [src, dst] = up ? [ap, j.wlc] : [j.wlc, ap];
  const outs = new Map();
  (up ? j.goTrace : j.backTrace).forEach((t) => { if (t.outIf) outs.set(t.dev, t.outIf); });
  const list = simTxOf(net, up ? j.path : j.back);
  const res = [];
  let ttl = 255;
  let i = 0;
  while (i < list.length) {
    const dev = simDev(net, list[i].from);
    let k = i;
    while (k < list.length - 1 && simDev(net, list[k].to).type === 'switch' && !list[k].l3) k += 1;
    const seg = list.slice(i, k + 1).map((x) => ({ ...x }));
    const endKey = seg[seg.length - 1].l3 || seg[seg.length - 1].to;
    const outIf = isHost(dev) ? hostIface(dev) : outs.get(dev.id) || { tag: null, portId: portIdFromPortKey(seg[0].from) };
    simTagSegment(net, seg, outIf.tag, portKey(dev.id, outIf.portId));
    const outer = { src: src.ports[0].ip, dst: dst.ports[0].ip, ttl, up, srcMac: simMac(dev, outIf.portId), dstMac: simMac(simDev(net, endKey), portIdFromPortKey(endKey)) };
    seg.forEach((tx) => res.push({
      from: tx.from, to: tx.to, tag: tx.tag, outer,
      airNote: tx.to === endKey || tx.l3
        ? `外側の宛先 IP ${dst.ports[0].ip}(${dst.name})を見て転送する。中の端末のパケットは見ない`
        : `外側の宛先 MAC を見て運ぶ(普通の UDP パケットと同じ扱い。中の端末のフレームは見ない)`,
    }));
    ttl -= 1;
    i = k + 1;
  }
  return res;
}

const AIR_NOTES = {
  up: (c) => `端末 ${c.host.name} の 802.11 フレームを CAPWAP(UDP 5247)で包んで、WLC の ${c.wlc.name} へ送る`,
  flex: (c) => `FlexConnect のローカルスイッチング: WLC へは送らず、AP から直接 ${c.tag == null ? 'ネイティブVLAN(タグなし)' : `VLAN ${c.tag} のタグを付けて`}有線に出す`,
  wlc: (c) => `CAPWAP をはずして、端末のフレームを取り出す。WLAN「${c.wlan.ssid}」はインターフェース ${wlanIfaceName(c.wlc, c.wlan)} なので、${c.vlan ? `VLAN ${c.vlan} のタグを付けて` : 'タグなしで'}有線に出す`,
  back: (c) => `${c.host.name} は ${c.ap.name} につながっているので、CAPWAP で包んで ${c.ap.name} へ送る`,
  down: (c) => `CAPWAP をはずして、電波(802.11)で ${c.host.name} へ送る`,
};

// AP・WLC から有線に出すときのタグ(simTagSegment から呼ばれる)
function airOutTag(net, seg, i) {
  const next = seg[i + 1];
  if (!next) return null;
  const dev = simDev(net, seg[i].to);
  if (next.from !== airKey(dev)) return null;
  const c = airClientOf(net, deviceIdFromPortKey((dev.type === 'wlc' ? seg[i - 1] : seg[i]).from));
  return c ? c.tag : null;
}

// ユニキャストの区間の列: トンネルを実際の区間に広げて、AP・WLC の説明を付ける(シミュレーション用)
function airExpand(net, list) {
  if (!list.some((tx) => isAirDevice(simDev(net, tx.to)) || isAirDevice(simDev(net, tx.from)))) return list;
  const out = [];
  list.forEach((tx, i) => {
    const next = list[i + 1];
    const dev = simDev(net, tx.to);
    const client = (key) => airClientOf(net, deviceIdFromPortKey(key));
    if (portIdFromPortKey(tx.from) === 'capwap') {
      const up = dev.type === 'wlc';
      const chain = tunnelTxs(net, up ? simDev(net, tx.from) : dev, up);
      const last = chain[chain.length - 1];
      if (!last) return;
      if (!up) last.airNote = AIR_NOTES.down(client(next.to));
      else if (!next) last.airNote = '';
      else last.airNote = portIdFromPortKey(next.from) === 'capwap' ? `CAPWAP をはずす。相手の ${AIR_NOTES.back(client(list[i + 2].to))}` : AIR_NOTES.wlc(client(list[i - 1].from));
      out.push(...chain);
      return;
    }
    let note = '';
    if (next && dev.type === 'ap' && portIdFromPortKey(tx.to) === 'wlan') {
      const c = client(tx.from);
      note = portIdFromPortKey(next.from) === 'wlan' ? `同じ AP につながっている ${client(next.to).host.name} へ、電波で送る` : c.flex ? AIR_NOTES.flex(c) : AIR_NOTES.up(c);
    } else if (next && dev.type === 'ap') note = `電波(802.11)で ${client(next.to).host.name} へ送る`;
    else if (next && dev.type === 'wlc') note = AIR_NOTES.back(client(list[i + 2].to));
    out.push(note ? { ...tx, airNote: note } : tx);
  });
  return out;
}

/**
 * ブロードキャストが AP・WLC に着いたとき(simFlood から呼ばれる)
 * tx.tun = { rest: [残りの区間], arrive: { dir, wlc, ap, vlan, fromId } } はトンネルの途中
 * @returns { state: 'air' | 'end', airNote, next: [区間] }
 */
function airFlood(net, tx) {
  const clients = airClients(net);
  const dev = simDev(net, tx.to);
  const enter = (ap, up, arrive) => {
    const [first, ...rest] = tunnelTxs(net, ap, up);
    return first ? [{ ...first, tun: { rest, arrive } }] : [];
  };
  const wire = (d, tag) => {
    const to = net.cables.get(airKey(d));
    return to ? [{ from: airKey(d), to, tag }] : [];
  };
  const radio = (list) => list.map((c) => ({ from: airKey(c.ap, 'wlan'), to: airKey(c.host), tag: null }));
  const toAps = (wlc, vlan, fromId) => {
    const aps = [...new Set(clients.filter((c) => !c.flex && c.wlc === wlc && c.vlan === vlan && c.host.id !== fromId).map((c) => c.ap))];
    return aps.flatMap((ap) => enter(ap, false, { dir: 'down', ap, wlc, vlan, fromId }));
  };

  if (tx.tun) {
    const { rest, arrive } = tx.tun;
    if (rest.length) return { state: 'air', airNote: tx.airNote, next: [{ ...rest[0], tun: { rest: rest.slice(1), arrive } }] };
    if (arrive.dir === 'up') {
      const c = airClientOf(net, arrive.fromId);
      return { state: 'air', airNote: AIR_NOTES.wlc(c), deliver: arrive.vlan === 0, next: [...wire(arrive.wlc, c.tag), ...toAps(arrive.wlc, arrive.vlan, arrive.fromId)] };
    }
    const list = clients.filter((c) => !c.flex && c.ap === arrive.ap && c.vlan === arrive.vlan && c.host.id !== arrive.fromId);
    return { state: 'air', airNote: 'CAPWAP をはずして、同じ WLAN(VLAN)の端末へ電波で流す', next: radio(list) };
  }
  if (dev.type === 'wlc') {
    const next = toAps(dev, tx.tag || 0, null);
    return next.length ? { state: 'air', airNote: `${wlanVlanText(tx.tag || 0)} の端末がいる AP へ、CAPWAP で包んで送る`, next } : { state: 'end', next };
  }
  if (portIdFromPortKey(tx.to) === 'wlan') {
    const me = airClientOf(net, deviceIdFromPortKey(tx.from));
    if (!me) return { state: 'end', next: [] };
    if (!me.flex) return { state: 'air', airNote: AIR_NOTES.up(me), next: enter(dev, true, { dir: 'up', ap: dev, wlc: me.wlc, vlan: me.vlan, fromId: me.host.id }) };
    const near = clients.filter((c) => c.flex && c.ap === dev && c.tag === me.tag && c !== me);
    return { state: 'air', airNote: AIR_NOTES.flex(me), next: [...wire(dev, me.tag), ...radio(near)] };
  }
  const list = clients.filter((c) => c.flex && c.ap === dev && c.tag === tx.tag);
  return list.length ? { state: 'air', airNote: 'FlexConnect の端末へ電波で流す', next: radio(list) } : { state: 'end', next: [] };
}

Object.assign(window.NetLogic, {
  isAirDevice, newWlan, wlanVlan, wlanIfaceName, wlanVlanText, airInfo, airNetworks, airSignal, apChannel, apAutoChannel, apBssid,
});

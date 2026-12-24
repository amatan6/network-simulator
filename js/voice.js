/*
 * voice.js
 * IP 電話と音声 VLAN。判定とシミュレーションだけ。DOM は触らない(画面とコマンドは voice-ui.js)
 *
 *   IP 電話    type 'phone'。ポートは SW(スイッチ側)と PC(パソコンをつなぐ口)の2つ。中に小さなスイッチが入っている
 *              device.ext = 内線番号
 *   スイッチ   port.voiceVlan = 音声 VLAN の番号(switchport voice vlan)
 *              port.qosTrustPhone = 電話がいるときだけ印を信じる(mls qos trust device cisco-phone)
 *
 * 電話は、スイッチが CDP(または LLDP)で教えてくれた音声 VLAN を使い、自分の通信にそのタグを付ける。
 * 教えてもらえなければ、タグなし = PC と同じ VLAN に入る。PC の通信は、いつもタグなしで素通りさせる
 */

const phoneNow = new WeakMap(); // 電話 → { vlan(教わった音声 VLAN。無ければ null), by: 'CDP' | 'LLDP' | '', why, sw, port }

function isPhone(device) {
  return Boolean(device) && device.type === 'phone';
}

function normalizeVoice(device) {
  if (device.type === 'switch') {
    device.ports.concat(device.portChannels || []).forEach((p) => {
      if (!(Number.isInteger(p.voiceVlan) && p.voiceVlan >= 1 && p.voiceVlan <= 4094)) delete p.voiceVlan;
      if (!p.qosTrustPhone) delete p.qosTrustPhone;
    });
  }
  if (!isPhone(device)) return;
  Object.assign(device, { conn: 'wired', wifi: { ssid: '', password: '' }, traffic: [], openPorts: '', dhcpReleased: false, lldp: true });
  if (device.ipMode !== 'static') device.ipMode = 'dhcp';
  if (typeof device.dns !== 'string') device.dns = '';
  if (typeof device.ext !== 'string') device.ext = '';
  if (!device.mac) device.mac = macFromId(device.id);
}

// アクセスポートで働いている音声 VLAN(無ければ null)
function voiceVlanOf(port) {
  return port.mode !== 'trunk' && !port.routed && port.voiceVlan ? port.voiceVlan : null;
}

// そのポートを通る VLAN の一覧
function portVlans(sw, port) {
  if (port.mode === 'trunk') return sw.vlans.map((v) => v.id).filter((v) => trunkAllows(port, v));
  return [...new Set([accessVlanOf(port), voiceVlanOf(port)])].filter((v) => v !== null);
}

function phoneJudge(net, phone) {
  const no = (why, more) => ({ vlan: null, by: '', why, sw: null, port: null, ...more });
  const peer = net.cables.get(portKey(phone.id, phone.ports[0].id));
  if (!peer) {
    const wrong = net.cables.get(portKey(phone.id, phone.ports[1].id));
    return no(wrong && simDev(net, wrong).type === 'switch' ? `${phone.name} の PC ポートにスイッチがつながっています(スイッチは SW ポートへ)` : `${phone.name} の SW ポートにケーブルがつながっていません`);
  }
  const { dev: sw, port } = getPort(net, peer);
  if (sw.type !== 'switch' || port.routed) return no('スイッチのポートにつながっていないので、音声 VLAN はありません');
  const at = { sw, port };
  if (port.mode === 'trunk') return no(`${sw.name} ${port.name} がトランクなので、音声 VLAN は使えません(switchport mode access にする)`, at);
  if (!port.voiceVlan) return no(`${sw.name} ${port.name} に switchport voice vlan がありません`, at);
  const by = ['cdp', 'lldp'].find((p) => discOn(sw, port, p).tx);
  if (!by) return no(`${sw.name} ${port.name} の CDP も LLDP も止まっているので、音声 VLAN ${port.voiceVlan} を教えてもらえません`, at);
  return { vlan: port.voiceVlan, by: by.toUpperCase(), why: '', ...at };
}

function phoneUpdate(net) {
  net.devices.forEach((d) => { if (isPhone(d)) phoneNow.set(d, phoneJudge(net, d)); });
}

// 端末が自分の通信に付けるタグ(電話が音声 VLAN に入っているときだけ付く)
function hostTag(device) {
  return isPhone(device) && phoneNow.has(device) ? phoneNow.get(device).vlan : null;
}

// スイッチが、このポートの先に電話がいると CDP で知っているか(mls qos trust device cisco-phone 用)
function phoneSeen(net, sw, port) {
  const peer = net.cables.get(portKey(sw.id, port.id));
  return Boolean(peer) && isPhone(simDev(net, peer)) && portIdFromPortKey(peer) === simDev(net, peer).ports[0].id && discOn(sw, port, 'cdp').rx;
}

/**
 * 電話の中の小さなスイッチ。タグなしのフレームを、もう一方の口へそのまま渡す
 * @returns { from, to } か null(渡す先が無い)
 */
function phonePass(net, phone, inPortId, tag) {
  if (tag != null) return null;
  const out = phone.ports.find((p) => p.id !== inPortId);
  const from = portKey(phone.id, out.id);
  const to = net.cables.get(from);
  return to ? { from, to, name: out.name } : null;
}

// ブロードキャストが電話に着いたとき(simFlood 用)
function phoneFlood(net, phone, port, tx) {
  const mine = tx.tag === hostTag(phone);
  const pass = phonePass(net, phone, port.id, tx.tag);
  const text = pass ? `電話の中の小さなスイッチが、そのまま ${pass.name} ポートへ流す` : '';
  if (mine) return { at: { ...tx, state: 'end', passNote: text }, next: pass };
  if (pass) return { at: { ...tx, state: 'air', airNote: `電話あてではない(電話は VLAN ${hostTag(phone)} のタグが付いたものだけ受け取る)。${text}` }, next: pass };
  return { at: { ...tx, state: 'drop', why: tx.tag == null ? 'タグなしは PC 用。PC ポートに何もつながっていない' : `VLAN ${tx.tag} のタグが付いていて、自分の VLAN ではない` }, next: null };
}

/**
 * 画面・show 用: 電話が今どの VLAN にいるか
 * @returns { vlan, by, why, sw, port, inVlan(実際に入っている VLAN), noVlan(その VLAN がスイッチに無い) }
 */
function phoneInfo(devices, connections, id) {
  const net = makeNet(devices, connections);
  const s = phoneNow.get(net.deviceMap.get(id));
  const inVlan = s.vlan || (s.port && s.port.mode !== 'trunk' ? accessVlanOf(s.port) : null);
  return { ...s, inVlan, noVlan: Boolean(inVlan && !switchHasVlan(s.sw, inVlan)) };
}

// ---- 電話をかける ----

const CALL_KBPS = 80; // G.711 の1通話(片道)のおよその量

// 2台の電話が話している間だけ、お互いに音声を流す
function withCall(a, b, fn) {
  const keep = [a.traffic, b.traffic];
  const row = (to) => ({ kind: 'voice', ip: to.ports[0].ip, kbps: CALL_KBPS, mark: true });
  a.traffic = [row(b)];
  b.traffic = [row(a)];
  try {
    return fn();
  } finally {
    [a.traffic, b.traffic] = keep;
  }
}

/**
 * 内線番号へかける。親機(CUCM など)は置かず、電話どうしが直接つながるものとして見る
 * @returns { ok(両方の声が届く), good(音もきれい), text, to, go, back }
 */
function phoneCall(devices, connections, fromId, ext) {
  const me = findDevice(devices, fromId);
  const no = (text, more) => ({ ok: false, good: false, text, to: null, go: null, back: null, ...more });
  const hits = devices.filter((d) => isPhone(d) && d.ext && d.ext === ext);
  if (!ext || !hits.length) return no(`内線 ${ext || '(空)'} の電話がありません`);
  if (hits.length > 1) return no(`内線 ${ext} の電話が ${hits.length} 台あります(${hits.map((d) => d.name).join('、')})。番号を分けてください`);
  const to = hits[0];
  if (to === me) return no('自分の番号です');
  const net = makeNet(devices, connections);
  for (const p of [me, to]) {
    const why = hostSetupProblem(net, p);
    if (why) return no(`${p.name} が使えません: ${why}`, { to });
  }
  const { flows } = withCall(me, to, () => qosRun(devices, connections));
  const go = flows.find((f) => f.hostId === me.id);
  const back = flows.find((f) => f.hostId === to.id);
  const ok = go.ok && back.ok;
  const side = (f, who) => (f.ok ? `${who}の声: ${f.text}` : `${who}の声: 届かない(${f.why})`);
  return { ok, good: ok && go.good && back.good, text: `${side(go, me.name)} / ${side(back, to.name)}`, to, go, back };
}

// job: { type: 'call', srcId, dstId }
function simCall(net, b, o) {
  const [me, to] = [o.srcId, o.dstId].map((id) => net.deviceMap.get(id));
  return withCall(me, to, () => {
    const go = simFlow(net, b, { srcId: me.id, index: 0 });
    const back = simFlow(net, b, { srcId: to.id, index: 0 });
    return go.success ? back : go;
  });
}

Object.assign(window.NetLogic, { isPhone, voiceVlanOf, portVlans, phoneInfo, phoneCall, phoneSeen, hostTag, pathToDeviceIds });

/*
 * snmp.js
 * SNMP(監視サーバーから機器の状態を集める)の判定とシミュレーション。DOM は触らない
 *
 *   ルーター・スイッチ(エージェント)
 *     device.snmp  = { communities: [{ name, mode: 'ro' | 'rw', acl }], location, contact, hosts: [{ ip, version: '1' | '2c', community }], traps: [種類] }
 *   サーバー(マネージャー)
 *     device.snmpd = { enabled, community, targets: [IP] }
 *
 * 聞きに行く(GET / SET)= UDP 161。機器から知らせる(TRAP)= UDP 162。
 * コミュニティ名は合言葉のようなもので、暗号化されずにそのまま流れる。合わないときは返事をしないので、聞いた側には「時間切れ」にしか見えない
 */

const SNMP_PORT = 161;
const SNMP_TRAP_PORT = 162;
const SNMP_TRAPS = ['authentication', 'linkdown', 'linkup', 'config'];
const SNMP_TRAPS_JA = { authentication: '違うコミュニティ名で聞かれた', linkdown: 'ポートが落ちた', linkup: 'ポートが上がった', config: '設定モードで設定した' };

function normalizeSnmp(device) {
  if (isLogDevice(device)) device.snmp = Object.assign({ communities: [], location: '', contact: '', hosts: [], traps: [] }, device.snmp);
  if (device.type === 'server') device.snmpd = Object.assign({ enabled: false, community: '', targets: [] }, device.snmpd);
}

// ---- MIB(聞ける項目)----

const SNMP_ROOTS = {
  system: '1.3.6.1.2.1.1',
  sysDescr: '1.3.6.1.2.1.1.1',
  sysUpTime: '1.3.6.1.2.1.1.3',
  sysContact: '1.3.6.1.2.1.1.4',
  sysName: '1.3.6.1.2.1.1.5',
  sysLocation: '1.3.6.1.2.1.1.6',
  interfaces: '1.3.6.1.2.1.2',
  ifNumber: '1.3.6.1.2.1.2.1',
  ifTable: '1.3.6.1.2.1.2.2',
  ifDescr: '1.3.6.1.2.1.2.2.1.2',
  ifPhysAddress: '1.3.6.1.2.1.2.2.1.6',
  ifAdminStatus: '1.3.6.1.2.1.2.2.1.7',
  ifOperStatus: '1.3.6.1.2.1.2.2.1.8',
  ifName: '1.3.6.1.2.1.31.1.1.1.1',
  ifAlias: '1.3.6.1.2.1.31.1.1.1.18',
  'mib-2': '1.3.6.1.2.1',
};
const SNMP_ROOTS_JA = {
  sysDescr: '機種と OS', sysUpTime: '動き続けている時間', sysContact: '連絡先', sysName: '機器の名前', sysLocation: '置き場所',
  ifNumber: 'インターフェースの数', ifDescr: 'インターフェースの名前', ifPhysAddress: 'MAC アドレス', ifAdminStatus: '設定(shutdown していないか)', ifOperStatus: '実際の状態', ifName: '短い名前', ifAlias: 'description',
};

/**
 * 機器のインターフェースの番号(ifIndex)と状態
 * @returns [{ index, name, admin, oper, cfg, portId }]
 */
function snmpIfaces(devices, connections, device) {
  const list = [];
  const add = (index, name, cfg, oper, portId) => list.push({ index, name, admin: !cfg.shutdown, oper, cfg, portId });
  if (device.type === 'switch') {
    device.svis.forEach((v) => add(v.vlan, `Vlan${v.vlan}`, v, sviStatus(devices, connections, device, v) === 'up', `vlan${v.vlan}`));
    (device.portChannels || []).forEach((po) => add(5000 + po.id, `Po${po.id}`, po, !po.shutdown && device.ports.some((p) => p.channel && p.channel.group === po.id && portStatus(devices, connections, device.id, p.id) === 'up'), `po${po.id}`));
  }
  device.ports.forEach((p, i) => {
    const index = device.type === 'router' ? i + 1 : (/^Gi/.test(p.name) ? 10101 : 10001) + (Number((/(\d+)$/.exec(p.name) || [0, i + 1])[1]) - 1);
    add(index, p.name, p, portStatus(devices, connections, device.id, p.id) === 'up', p.id);
  });
  return list.sort((a, b) => a.index - b.index);
}

function snmpDescr(device) {
  const model = device.type === 'router' ? 'ISR Software (X86_64_LINUX_IOSD-UNIVERSALK9-M)' : isL3Switch(device) ? 'C3560 Software (C3560-IPSERVICESK9-M)' : 'C2960 Software (C2960-LANBASEK9-M)';
  return `Cisco IOS Software, ${model}, Version 15.2`;
}

function snmpUptime() {
  return Math.floor(performance.now() / 10); // 1/100 秒
}

function snmpTicks(t) {
  const p = (n) => String(n).padStart(2, '0');
  const s = Math.floor(t / 100);
  const d = Math.floor(s / 86400);
  return `${d ? `${d} day${d > 1 ? 's' : ''}, ` : ''}${Math.floor(s / 3600) % 24}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}.${p(t % 100)}`;
}

// 聞ける値の全部(OID の順)。set があるものは、rw のコミュニティなら書き換えられる
function snmpMib(devices, connections, device, ifFull) {
  const { snmp } = device;
  const L = [];
  const add = (name, sub, type, val, set) => L.push({ name: `${name}.${sub}`, item: name, oid: `${SNMP_ROOTS[name]}.${sub}`, type, val, set });
  const text = (key) => (v) => { snmp[key] = v; };
  add('sysDescr', 0, 'STRING', snmpDescr(device));
  add('sysUpTime', 0, 'Timeticks', snmpUptime());
  add('sysContact', 0, 'STRING', snmp.contact, { type: 's', run: text('contact') });
  add('sysName', 0, 'STRING', device.name, { type: 's', run: (v) => { device.name = v; }, check: (v) => /^[A-Za-z][\w-]{0,62}$/.test(v) });
  add('sysLocation', 0, 'STRING', snmp.location, { type: 's', run: text('location') });
  const ifs = snmpIfaces(devices, connections, device);
  add('ifNumber', 0, 'INTEGER', ifs.length);
  const col = (name, type, get, set) => ifs.forEach((x) => add(name, x.index, type, get(x), set && set(x)));
  col('ifDescr', 'STRING', (x) => ifFull(x.name));
  col('ifPhysAddress', 'STRING', (x) => ifaceMac(device.id, x.portId));
  col('ifAdminStatus', 'INTEGER', (x) => (x.admin ? 'up(1)' : 'down(2)'), (x) => ({ type: 'i', check: (v) => v === '1' || v === '2', iface: x }));
  col('ifOperStatus', 'INTEGER', (x) => (x.oper ? 'up(1)' : 'down(2)'));
  col('ifName', 'STRING', (x) => x.name);
  col('ifAlias', 'STRING', (x) => x.cfg.description || '', (x) => ({ type: 's', run: (v) => { x.cfg.description = v; } }));
  return L;
}

// "sysName" "sysName.0" "1.3.6.1.2.1.1.5.0" ".1.3…" → OID(分からなければ null)
function snmpOid(word) {
  const w = String(word || '').replace(/^\./, '').replace(/^[A-Z][\w-]*::/, '');
  if (/^\d+(\.\d+)*$/.test(w)) return w;
  const m = /^([a-z][\w-]*?)((?:\.\d+)*)$/i.exec(w);
  const key = m && Object.keys(SNMP_ROOTS).find((k) => k.toLowerCase() === m[1].toLowerCase());
  return key ? SNMP_ROOTS[key] + m[2] : null;
}

// ---- 聞く・書く ----

/**
 * 機器が、このコミュニティ名での問い合わせに答えるか
 * @returns { ok, mode, why, aclKey, badName(名前が違った) }
 */
function snmpAccess(device, community, srcIp) {
  const no = (why, more) => ({ ok: false, mode: '', why, ...more });
  if (!isLogDevice(device)) return no(`${device.name} では SNMP が動いていません(聞けるのはルーターとスイッチ)`);
  const { communities } = device.snmp;
  if (!communities.length) return no(`${device.name} で SNMP が動いていません(snmp-server community が無い)`);
  const c = communities.find((x) => x.name === community);
  if (!c) {
    const near = communities.find((x) => x.name.toLowerCase() === community.toLowerCase());
    return no(`コミュニティ名「${community}」が ${device.name} の設定と違います${near ? '(大文字と小文字も区別する)' : ''}。機器は返事をしないので、時間切れになります`, { badName: true });
  }
  if (!c.acl) return { ok: true, mode: c.mode, why: '' };
  const v = aclEvaluate(device, c.acl, { proto: 'udp', src: srcIp, dst: '0.0.0.0', srcPort: 49152, dstPort: SNMP_PORT });
  const aclKey = v.missing ? '' : aclHitKey(device.id, c.acl, v.entry ? v.entry.seq : 'implicit');
  if (!v.permit) return no(`${device.name} のコミュニティ「${c.name}」に付いた ACL ${c.acl} が、送信元 ${srcIp} を許可していません${v.implicit ? '(どの行にも当たらず、最後の「暗黙の deny any」)' : ''}`, { aclKey });
  return { ok: true, mode: c.mode, why: '', aclKey };
}

/**
 * fromId の機器から ip の機器へ、SNMP で聞く(届くか・答えるかまで)
 * @returns { ok, why, p, dev, mode, aclKey, badName }
 */
function snmpAsk(devices, connections, fromId, ip, community) {
  const p = udpProbe(devices, connections, fromId, ip, SNMP_PORT);
  if (p.self) return { ok: false, p, why: `${ip} は自分自身のアドレスです` };
  if (!p.arrived) return { ok: false, p, why: p.why };
  const a = snmpAccess(p.dev, community, p.seen);
  if (!a.ok) return { ...a, p, dev: p.dev };
  if (!p.back) return { ok: false, p, dev: p.dev, aclKey: a.aclKey, why: p.why };
  return { ok: true, p, dev: p.dev, mode: a.mode, aclKey: a.aclKey, why: '' };
}

// トラップが監視サーバーに届くか。UDP なので、返事は待たない
function snmpTrapProbe(devices, connections, device, ip) {
  const p = udpProbe(devices, connections, device.id, ip, SNMP_TRAP_PORT);
  if (p.self) return { ok: false, p, why: `${ip} は ${device.name} 自身のアドレスです` };
  if (!p.arrived) return { ok: false, p, why: p.why };
  if (p.dev.type !== 'server' || !p.dev.snmpd.enabled) return { ok: false, p, why: `${p.dev.name} で SNMP の監視サービスが動いていません` };
  return { ok: true, p, why: '' };
}

// ---- シミュレーション ----

// o: { srcId, dstIp, community, op: 'get' | 'walk' | 'set' | 'trap', what(聞いた項目), answer(返ってきた値), version, denied(書き込めない理由) }
function simSnmp(net, b, o) {
  const dev = net.deviceMap.get(o.srcId);
  const trap = o.op === 'trap';
  const r = trap ? snmpTrapProbe(net.devices, net.connections, dev, o.dstIp) : snmpAsk(net.devices, net.connections, o.srcId, o.dstIp, o.community);
  const { p } = r;
  const port = trap ? SNMP_TRAP_PORT : SNMP_PORT;
  const base = { type: 'SNMP', proto: 'UDP(17)' };
  const head = [['バージョン', `v${o.version || '2c'}`], ['コミュニティ名', `${o.community}(暗号化されない。途中でのぞけば読める)`]];
  const verb = { get: 'GetRequest', walk: 'GetNextRequest(終わりまで繰り返す)', set: 'SetRequest', trap: 'Trap' }[o.op];
  b.walk({
    ...base, path: p.path || [portKey(dev.id, dev.ports[0].id)], pkt: { src: p.srcIp || '0.0.0.0', dst: o.dstIp }, trace: simPhaseTrace(p.goTrace, 'udp', false),
    info: trap ? `トラップ: ${o.what}` : o.op === 'set' ? `${o.what} に書き換えて` : `${o.what} を教えて`, flow: 'snmp-go',
    l4: [['送信元ポート', 49152], ['宛先ポート', `${port}(${trap ? 'SNMP トラップ' : 'SNMP'})`], ...head, ['種類', verb], ['項目', o.what]],
    okNote: trap ? '画面に出す。UDP なので返事はしない(届いたかどうかは、送った機器には分からない)' : 'コミュニティ名(と、付いていれば ACL)を確かめて、答える',
    fail: r.ok || (!trap && r.dev && r.p.arrived && snmpAccess(r.dev, o.community, p.seen).ok) ? '' : r.why,
  });
  if (trap) return { success: r.ok, message: r.ok ? `${dev.name} のトラップが ${p.dev.name} に届きました` : r.why };
  if (!r.ok && !(r.dev && p.backPath && snmpAccess(r.dev, o.community, p.seen).ok)) return { success: false, message: r.why };
  b.walk({
    ...base, path: p.backPath, pkt: { src: o.dstIp, dst: p.seen }, trace: simPhaseTrace(p.backTrace, 'udp', true),
    info: o.denied ? `断る: ${o.denied}` : `答え: ${o.answer}`, flow: 'snmp-back',
    l4: [['送信元ポート', '161(SNMP)'], ['宛先ポート', 49152], ...head, ['種類', 'GetResponse'], ['値', o.denied || o.answer]],
    okNote: o.denied ? '書き換えは断られた' : '画面に出す', fail: r.ok ? '' : r.why,
  });
  return { success: r.ok && !o.denied, message: r.ok ? o.denied || `${p.dev.name} が答えました: ${o.answer}` : r.why };
}

Object.assign(window.NetLogic, {
  SNMP_TRAPS, SNMP_TRAPS_JA, SNMP_ROOTS, SNMP_ROOTS_JA, snmpIfaces, snmpMib, snmpOid, snmpTicks, snmpAccess, snmpAsk, snmpTrapProbe,
});

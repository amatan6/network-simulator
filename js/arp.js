/*
 * arp.js
 * ARP のなりすまし(ARP スプーフィング)と、それを止めるスイッチの機能(DAI = Dynamic ARP Inspection)の判定。DOM は触らない
 *
 *   PC・サーバー  device.arpSpoof = { enabled, ip } … 「ip は自分」と嘘の ARP を流す、練習用の攻撃役
 *   スイッチ      device.dai = { vlans: "1,10-20", validate: ['src-mac', ...], filters: [{ acl, vlans, static }] }
 *                 device.arpAcls = [{ name, entries: [{ action, ip, wc, mac(null = any) }] }]
 *   ポート        port.dai = { trust, rate }(Port-channel にも入る。何も無ければ持たない)
 *
 * 検査の順番(信頼しないポートに届いた ARP だけ):
 *   1. その VLAN に ARP ACL が付いていれば、上から順に見る。permit なら通す、deny なら捨てる(static なら、どれにも合わないときも捨てる)
 *   2. DHCP スヌーピングのバインディング表に、同じ IP・MAC・VLAN・ポートの組があれば通す。無ければ捨てる
 */

const DAI_VALIDATE = ['src-mac', 'dst-mac', 'ip'];

function newDai() {
  return { vlans: '', validate: [], filters: [] };
}

function normalizeArp(device) {
  if (device.type === 'switch') {
    device.dai = Object.assign(newDai(), device.dai);
    if (!Array.isArray(device.arpAcls)) device.arpAcls = [];
    device.ports.concat(device.portChannels || []).forEach((p) => {
      if (p.dai) p.dai = Object.assign({ trust: false, rate: null }, p.dai);
    });
  }
  if (device.type === 'pc' || device.type === 'server') device.arpSpoof = Object.assign({ enabled: false, ip: '' }, device.arpSpoof);
}

// 検査する VLAN の一覧
function daiVlans(sw) {
  return vlanNumbers(sw.dai && sw.dai.vlans);
}

function daiOn(sw, vlan) {
  return Boolean(sw.dai && sw.dai.vlans) && daiVlans(sw).includes(vlan);
}

function daiTrusted(sw, port) {
  if (port.dai && port.dai.trust) return true;
  const po = port.channel && (sw.portChannels || []).find((p) => p.id === port.channel.group);
  return Boolean(po && po.dai && po.dai.trust);
}

function daiFilter(sw, vlan) {
  return sw.dai.filters.find((f) => vlanNumbers(f.vlans).includes(vlan)) || null;
}

// ---- 数の記録(show ip arp inspection statistics)。保存はしない ----

const daiCounts = new WeakMap(); // スイッチ → { VLAN: { ok, ng, dhcpOk, dhcpNg, aclOk, aclNg } }

function daiStats(sw, vlan) {
  if (!daiCounts.has(sw)) daiCounts.set(sw, {});
  const all = daiCounts.get(sw);
  if (!all[vlan]) all[vlan] = { ok: 0, ng: 0, dhcpOk: 0, dhcpNg: 0, aclOk: 0, aclNg: 0 };
  return all[vlan];
}

// ---- 1つの ARP の検査 ----

// バインディング表に、この IP・MAC の組が、このポートで載っているか
function daiBound(net, sw, port, vlan, arp) {
  const group = ecGroupOf(net, portKey(sw.id, port.id));
  return net.devices.some((h) => isHost(h) && h.mac === arp.mac && h.ports[0].ip === arp.ip && h.ipMode === 'dhcp' && h.dhcpInfo && h.dhcpInfo.ok
    && (h.dhcpInfo.bind || []).some((b) => b.sw === sw.id && b.vlan === vlan
      && (b.port === port.id || (group !== null && ecGroupOf(net, portKey(sw.id, b.port)) === group))));
}

// 捨てた理由に付ける、直し方の手がかり
function daiHint(net, sw, vlan, arp, acl) {
  const host = net.devices.find((d) => isHost(d) && d.mac === arp.mac);
  if (host && host.arpSpoof && host.arpSpoof.enabled && host.arpSpoof.ip === arp.ip && host.ports[0].ip !== arp.ip) return `${host.name} のなりすまし`;
  if (!host) return 'ルーターやスイッチの側なら、このポートに ip arp inspection trust を入れる';
  if (host.ipMode !== 'dhcp') return `${host.name} は固定 IP なので表に載らない。${acl ? `arp access-list ${acl.name} の IP と MAC を確かめる` : 'arp access-list で許可するか、ポートを ip arp inspection trust にする'}`;
  if (!snoopOn(sw, vlan)) return `${sw.name} の VLAN ${vlan} で DHCP スヌーピングが動いていないので、表が空のまま`;
  return `${host.name} が DHCP でもらったときの記録が、このポートには無い`;
}

/**
 * スイッチのポートに届いた ARP(「ip は mac」という自己紹介)を通すか
 * @returns { ok, by: off | trust | acl | dhcp, why }
 */
function daiJudge(net, sw, port, vlan, arp) {
  if (!daiOn(sw, vlan)) return { ok: true, by: 'off', why: '' };
  if (daiTrusted(sw, port)) return { ok: true, by: 'trust', why: '' };
  const say = (text) => `${sw.name} の ARP 検査(DAI): ${port.name} に届いた「${arp.ip} は ${arp.mac}」が、${text}ので捨てる`;
  const f = daiFilter(sw, vlan);
  const acl = f && sw.arpAcls.find((a) => a.name === f.acl);
  if (acl) {
    const e = acl.entries.find((x) => (x.mac === null || x.mac === arp.mac) && wildcardMatch(arp.ip, x.ip, x.wc));
    if (e && e.action === 'permit') return { ok: true, by: 'acl', why: '' };
    if (e) return { ok: false, by: 'acl', why: say(`arp access-list ${acl.name} の deny に当たった`) };
    if (f.static) return { ok: false, by: 'acl', why: say(`arp access-list ${acl.name} のどの行にも合わない(static なので、バインディング表は見ない)`) };
  }
  if (daiBound(net, sw, port, vlan, arp)) return { ok: true, by: 'dhcp', why: '' };
  return { ok: false, by: 'dhcp', why: say(`${acl ? `arp access-list ${acl.name} にも、` : ''}バインディング表に${acl ? 'も' : ''}無い組(${daiHint(net, sw, vlan, arp, acl)})な`) };
}

// シミュレーションの説明: 検査しているスイッチが、なぜ通したか(検査していなければ空)
function daiNote(net, key, vlan, arp) {
  const { dev, port } = getPort(net, key);
  if (!dev || !port || dev.type !== 'switch') return '';
  const why = { trust: '信頼ポートなので、検査しないで通す', acl: `「${arp.ip} は ${arp.mac}」を arp access-list が許可しているので通す`, dhcp: `「${arp.ip} は ${arp.mac}」がバインディング表と合うので通す` }[daiJudge(net, dev, port, vlan, arp).by];
  return why ? `ARP 検査(DAI): ${why}。` : '';
}

// 検査して、数も数える。通るなら空、捨てるなら理由
function daiPass(net, sw, port, vlan, arp) {
  const r = daiJudge(net, sw, port, vlan, arp);
  if (!quietProbe && r.by !== 'off') {
    const s = daiStats(sw, vlan);
    s[r.ok ? 'ok' : 'ng'] += 1;
    if (r.by !== 'trust') s[`${r.by}${r.ok ? 'Ok' : 'Ng'}`] += 1;
  }
  return r.why;
}

// ---- 次の相手に渡す(ARP で MAC を調べてから、フレームを送る)----

/**
 * path(from → to)で、from の ARP Request と、to の ARP Reply が、途中のスイッチの検査を通るか
 * @returns 止まる理由(通るなら空)
 */
function arpHeld(net, path, startKey, startTag, from, to) {
  if (net.daiAny === undefined) net.daiAny = net.devices.some((d) => d.dai && d.dai.vlans);
  if (!net.daiAny) return '';
  const seg = simTxOf(net, path);
  if (!seg.length) return '';
  simTagSegment(net, seg, startTag, startKey);
  const l2 = (key) => {
    const { dev, port } = getPort(net, key);
    return dev && port && dev.type === 'switch' && !port.routed ? { dev, port } : null;
  };
  for (const tx of seg) {
    const p = l2(tx.to);
    const why = p && daiPass(net, p.dev, p.port, tx.vlan, from);
    if (why) return why;
  }
  for (let i = seg.length - 1; i >= 0; i--) {
    const p = l2(seg[i].from);
    const vlan = i ? seg[i - 1].vlan : isSviKey(net, startKey) ? Number(portIdFromPortKey(startKey).slice(4)) : null;
    const why = p && daiPass(net, p.dev, p.port, vlan, to);
    if (why) return why;
  }
  return '';
}

// 今、嘘の ARP を流している機器
function arpSpoofers(net) {
  if (!net.spoofers) net.spoofers = net.devices.filter((d) => d.arpSpoof && d.arpSpoof.enabled && isValidIp(d.arpSpoof.ip) && d.ports[0].ip !== d.arpSpoof.ip);
  return net.spoofers;
}

/**
 * 自分のインターフェース from から、同じネットワークの to へフレームを渡す(ARP で調べて、IP パケットを送る)
 * arpOnly: ARP だけを見る。false なら、途中の IP ソースガード(js/ipsg.js)も見る
 * @returns 渡せるなら { path }。渡せないなら { path: null, why(空なら L2 でつながっていない), at(届いてしまった所までの経路), spoof(吸い込んだ機器) }
 */
function arpSearch(net, from, to, arpOnly = false) {
  const startKey = portKey(from.deviceId, from.portId);
  const startTag = from.tag == null ? null : from.tag;
  const me = { ip: from.realIp || from.ip, mac: keyMac(net, startKey) };
  for (const a of arpSpoofers(net)) {
    if (a.arpSpoof.ip !== to.ip || a.id === from.deviceId || a.id === to.deviceId) continue;
    const p = l2Search(net, startKey, startTag, ifaceTarget(hostIface(a)));
    if (!p || arpHeld(net, p, startKey, startTag, me, { ip: to.ip, mac: a.mac })) continue;
    const held = !arpOnly && !isDhcpPkt(net.pkt) && ipsgHeld(net, p, startKey, startTag, ipsgSource(net, from));
    if (held) return { path: null, ...held };
    return { path: null, at: p, spoof: a, why: `${to.ip} の MAC アドレスが、${a.name} のものに書き換えられています(ARP のなりすまし)。通信が ${a.name} に吸い込まれて、本物には届きません` };
  }
  const path = l2Search(net, startKey, startTag, ifaceTarget(to));
  if (!path) return { path: null, why: '' };
  const why = arpHeld(net, path, startKey, startTag, me, { ip: to.ip, mac: to.mac || keyMac(net, portKey(to.deviceId, to.portId)) });
  if (why) return { path: null, why };
  const held = !arpOnly && !isDhcpPkt(net.pkt) && ipsgHeld(net, path, startKey, startTag, ipsgSource(net, from));
  return held ? { path: null, ...held } : { path };
}

// ARP だけを、数を増やさずに調べる(一覧や画面の表示用)
function arpSearchQuiet(net, from, to) {
  const keep = quietProbe;
  quietProbe = true;
  try {
    return arpSearch(net, from, to, true);
  } finally {
    quietProbe = keep;
  }
}

/**
 * スイッチに直接つながった機器のうち、ARP を捨てられているもの(お知らせ・設定パネル用)
 * @returns [{ sw, port, vlan, name, arp: { ip, mac }, why, spoof }]
 */
function daiDenied(devices, connections) {
  if (!devices.some((d) => d.dai && d.dai.vlans)) return [];
  const net = makeNet(devices, connections);
  const rows = [];
  devices.filter((d) => d.type !== 'switch').forEach((d) => {
    const list = isHost(d) ? [hostIface(d)] : l3Interfaces(d);
    if (arpSpoofers(net).includes(d)) list.push({ ...hostIface(d), ip: d.arpSpoof.ip, spoof: true });
    list.filter((i) => isValidIp(i.ip) && i.ip !== '0.0.0.0' && !i.ip.startsWith('169.254.')).forEach((i) => {
      const key = portKey(d.id, i.portId);
      const { dev, port } = getPort(net, net.cables.get(key) || '');
      if (!dev || !port || dev.type !== 'switch' || port.routed) return;
      const vlan = switchIngress(dev, port, i.tag == null ? null : i.tag);
      if (vlan === undefined || l2PortBlocked(net, dev, port.id, vlan)) return;
      const arp = { ip: i.ip, mac: keyMac(net, key) };
      const r = daiJudge(net, dev, port, vlan, arp);
      if (!r.ok) rows.push({ sw: dev, port, vlan, name: d.name, arp, by: r.by, why: r.why, spoof: Boolean(i.spoof) });
    });
  });
  return rows;
}

/**
 * デフォルトゲートウェイの MAC を、なりすましで書き換えられている PC・サーバー
 * @returns [{ host, by }]  by: なりすましている機器
 */
function arpPoisoned(devices, connections) {
  if (!devices.some((d) => d.arpSpoof && d.arpSpoof.enabled)) return [];
  const net = makeNet(devices, connections);
  if (!arpSpoofers(net).length) return [];
  const rows = [];
  devices.filter((d) => isHost(d) && isValidIp(d.gateway) && isValidIp(d.ports[0].ip) && sameSubnet(d.ports[0].ip, d.ports[0].mask, d.gateway)).forEach((host) => {
    const gw = findInterfacesByIp(net, host.gateway)[0];
    const by = gw && arpSearchQuiet(net, hostIface(host), gw).spoof;
    if (by) rows.push({ host, by });
  });
  return rows;
}

function daiClearStats(sw) {
  daiCounts.delete(sw);
}

Object.assign(window.NetLogic, { newDai, daiVlans, daiOn, daiTrusted, daiFilter, daiStats, daiClearStats, daiDenied, arpPoisoned, vlanNumbers, DAI_VALIDATE });

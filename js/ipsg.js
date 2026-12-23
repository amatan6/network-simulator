/*
 * ipsg.js
 * IP ソースガード(IP Source Guard。勝手な IP アドレスを名乗るパケットを、スイッチの入口で捨てる機能)の判定。DOM は触らない
 *
 *   ポート     port.ipsg = { mac }(ip verify source が入っているポートだけ持つ。mac は port-security 付き = MAC も見る)
 *   スイッチ   device.ipBindings = [{ mac, vlan, ip, port }](ip source binding で手書きした組)
 *
 * 見くらべる表 = DHCP スヌーピングのバインディング表 + 手書きの組。
 * ポートと VLAN が合う行に、送信元 IP があれば通す。DHCP のやり取りは、この検査をしない(スヌーピングが見る)。
 * 信頼ポート(ip dhcp snooping trust)と、スヌーピングが動いていない VLAN では、設定があっても働かない。
 * ARP の中身は見ない(それは ARP の検査 = js/arp.js の仕事)。IPv6 も見ない
 */

function normalizeIpsg(device) {
  if (device.type !== 'switch') return;
  if (!Array.isArray(device.ipBindings)) device.ipBindings = [];
  device.ports.forEach((p) => {
    if (p.ipsg) p.ipsg = { mac: Boolean(p.ipsg.mac) };
  });
}

/**
 * スイッチが見くらべる表
 * @returns [{ mac, ip, vlan, port, type: 'dhcp-snooping' | 'static', host(名前。分からなければ空) }]
 */
function ipsgTable(devices, sw) {
  const byId = (id) => sw.ports.find((p) => p.id === id);
  const rows = [];
  devices.filter((d) => isHost(d) && d.ipMode === 'dhcp' && d.dhcpInfo && d.dhcpInfo.ok).forEach((d) => {
    (d.dhcpInfo.bind || []).filter((b) => b.sw === sw.id && byId(b.port)).forEach((b) => {
      rows.push({ mac: d.mac, ip: d.ports[0].ip, vlan: b.vlan, port: byId(b.port), type: 'dhcp-snooping', host: d.name });
    });
  });
  sw.ipBindings.filter((b) => byId(b.port)).forEach((b) => {
    const host = devices.find((d) => isHost(d) && d.mac === b.mac);
    rows.push({ mac: b.mac, ip: b.ip, vlan: b.vlan, port: byId(b.port), type: 'static', host: host ? host.name : '' });
  });
  return rows.sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip));
}

// MAC も見るか。ポートセキュリティが動いていないと、port-security を付けても MAC は見ない
function ipsgByMac(port) {
  return Boolean(port.ipsg && port.ipsg.mac && port.psec && port.psec.enabled);
}

// なぜ表と合わなかったか
function ipsgHint(devices, sw, port, vlan, ip, mac, rows) {
  const where = (r) => `VLAN ${r.vlan} の ${r.port.name}`;
  const here = rows.filter((r) => r.port === port && r.vlan === vlan);
  if (here.some((r) => r.ip === ip)) return `IP は表と合うが、MAC ${mac} が違う`;
  const moved = rows.find((r) => r.ip === ip && r.type === 'static');
  if (moved) return `${ip} は ${where(moved)} の組として手書きされていて、このポートの組ではない`;
  const host = devices.find((d) => isHost(d) && d.mac === mac);
  const has = here.length ? `このポートの表にあるのは ${here.map((r) => r.ip).join('・')} だけ` : 'このポートの表は空';
  if (host && host.ipMode !== 'dhcp') return `${has}。${host.name} は固定 IP なので、正しい機器なら ip source binding で手書きする`;
  if (!host) return `${has}。ルーターやほかのスイッチの側のポートには ip verify source を入れない`;
  return has;
}

/**
 * ポートに届いた IP パケットを通すか
 * @returns { ok, by: off | trust | nosnoop | bound | deny, why }
 */
function ipsgJudge(net, sw, port, vlan, ip, mac) {
  if (!port.ipsg || port.routed || port.channel) return { ok: true, by: 'off', why: '' };
  if (snoopTrusted(sw, port)) return { ok: true, by: 'trust', why: '' };
  if (!snoopOn(sw, vlan)) return { ok: true, by: 'nosnoop', why: '' };
  const rows = ipsgTable(net.devices, sw);
  if (rows.some((r) => r.port === port && r.vlan === vlan && r.ip === ip && (!ipsgByMac(port) || r.mac === mac))) return { ok: true, by: 'bound', why: '' };
  return { ok: false, by: 'deny', why: `${sw.name} の IP ソースガード: ${port.name} に届いた送信元 ${ip} のパケットが、表と合わないので捨てる(${ipsgHint(net.devices, sw, port, vlan, ip, mac, rows)})` };
}

function ipsgAny(net) {
  if (net.ipsgAny === undefined) net.ipsgAny = net.devices.some((d) => d.type === 'switch' && d.ports.some((p) => p.ipsg));
  return net.ipsgAny;
}

// DHCP のメッセージか(IP ソースガードは DHCP を止めない)
function isDhcpPkt(pkt) {
  return Boolean(pkt) && pkt.proto === 'udp' && [67, 68].some((n) => n === pkt.srcPort || n === pkt.dstPort);
}

/**
 * path を通る IP パケット(送信元 ip)が、途中のスイッチの入口で捨てられるか
 * @returns null(通る)または { why, at: 捨てたポートまでの経路 }
 */
function ipsgHeld(net, path, startKey, startTag, ip) {
  if (!ipsgAny(net)) return null;
  const seg = simTxOf(net, path);
  if (!seg.length) return null;
  simTagSegment(net, seg, startTag, startKey);
  const mac = keyMac(net, startKey);
  for (const tx of seg) {
    const { dev, port } = getPort(net, tx.to);
    if (!dev || !port || dev.type !== 'switch' || port.routed) continue;
    const { why } = ipsgJudge(net, dev, port, tx.vlan, ip, mac);
    if (why) return { why, at: path.slice(0, path.indexOf(tx.to) + 1) };
  }
  return null;
}

// 今運んでいるパケットの送信元(分からなければ、送るインターフェースの IP)
function ipsgSource(net, from) {
  if (net.pkt) return net.pkt.src;
  return (net.flow && net.flow.src) || from.realIp || from.ip;
}

// シミュレーションの説明: 検査しているポートが、なぜ通したか(検査していなければ空)
function ipsgNote(net, key, vlan, ip, mac) {
  const { dev, port } = getPort(net, key);
  if (!dev || !port || dev.type !== 'switch') return '';
  return ipsgJudge(net, dev, port, vlan, ip, mac).by === 'bound' ? `IP ソースガード: 送信元 ${ip} が ${port.name} の表にあるので通す。` : '';
}

// シミュレーション用: 途中で捨てられたパケットが、本当はどこへ向かっていたか(ARP で MAC は分かっている)
function ipsgGoal(net, outIf, nh) {
  for (const to of findInterfacesByIp(net, nh)) {
    const r = arpSearchQuiet(net, outIf, to);
    if (r.path || r.at) return r.path || r.at;
  }
  return null;
}

// ---- 画面・show 用 ----

// そのポートを通る VLAN のうち、スヌーピングが動いているもの
function ipsgVlans(sw, port) {
  return snoopVlans(sw).filter((v) => snoopOn(sw, v) && switchHasVlan(sw, v) && (port.mode === 'trunk' ? trunkAllows(port, v) : accessVlanOf(port) === v));
}

/**
 * ip verify source が入っているポートの状態(show ip verify source)
 * @returns [{ port, type, mode, ip, mac, vlan }]
 */
function ipsgRows(devices, sw) {
  const table = ipsgTable(devices, sw);
  return sw.ports.filter((p) => p.ipsg && !p.routed).flatMap((port) => {
    const base = { port, type: port.ipsg.mac ? 'ip-mac' : 'ip', mode: 'active', ip: '', mac: '', vlan: '' };
    if (snoopTrusted(sw, port)) return [{ ...base, mode: 'inactive-trust-port' }];
    const vlans = ipsgVlans(sw, port);
    if (!vlans.length) return [{ ...base, mode: 'inactive-no-snooping-vlan' }];
    return vlans.flatMap((vlan) => {
      const rows = table.filter((r) => r.port === port && r.vlan === vlan);
      const mac = (m) => (!port.ipsg.mac ? '' : ipsgByMac(port) ? m : 'permit-all');
      return rows.length ? rows.map((r) => ({ ...base, ip: r.ip, mac: mac(r.mac), vlan })) : [{ ...base, ip: 'deny-all', mac: mac('deny-all'), vlan }];
    });
  });
}

/**
 * スイッチに直接つながった機器のうち、IP ソースガードに捨てられるもの(お知らせ・設定パネル用)
 * @returns [{ sw, port, vlan, name, ip, why }]
 */
function ipsgDenied(devices, connections) {
  if (!devices.some((d) => d.type === 'switch' && d.ports.some((p) => p.ipsg))) return [];
  const net = makeNet(devices, connections);
  const rows = [];
  devices.filter((d) => d.type !== 'switch').forEach((d) => {
    const list = isHost(d) ? [hostIface(d)] : l3Interfaces(d);
    list.filter((i) => isValidIp(i.ip) && i.ip !== '0.0.0.0' && !i.ip.startsWith('169.254.')).forEach((i) => {
      const key = portKey(d.id, i.portId);
      const { dev, port } = getPort(net, net.cables.get(key) || '');
      if (!dev || !port || dev.type !== 'switch' || port.routed) return;
      const vlan = switchIngress(dev, port, i.tag == null ? null : i.tag);
      if (vlan === undefined || l2PortBlocked(net, dev, port.id, vlan)) return;
      const { why } = ipsgJudge(net, dev, port, vlan, i.ip, keyMac(net, key));
      if (why) rows.push({ sw: dev, port, vlan, name: d.name, ip: i.ip, why });
    });
  });
  return rows;
}

Object.assign(window.NetLogic, { ipsgTable, ipsgRows, ipsgDenied, ipsgByMac });

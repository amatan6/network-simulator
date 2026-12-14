/*
 * network.js
 * IPアドレス計算・VLANを考慮したL2到達性チェック・pingの簡易ロジック
 * DOM操作には一切関与しない純粋ロジック層
 *
 * L2の考え方: フレームは「線上のタグ」(null=タグなし / 数値=802.1Qタグ)を持って流れる。
 * スイッチは受信ポートの設定で内部VLANを決め、同じVLANを送出できるポートへだけ転送する。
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
    if (!device.mirror) device.mirror = { destinationPort: null, sourcePorts: [] };
  }
  if (device.type === 'router') {
    if (!Array.isArray(device.subinterfaces)) device.subinterfaces = [];
    if (!Array.isArray(device.staticRoutes)) device.staticRoutes = [];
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
  let vlan;
  if (port.mode === 'trunk') {
    vlan = tag == null ? (port.nativeVlan || 1) : tag;
    if (!trunkAllows(port, vlan)) return undefined;
  } else {
    if (tag != null) return undefined; // アクセスポートはタグ付きフレームを受け付けない
    vlan = port.accessVlan || 1;
  }
  return switchHasVlan(sw, vlan) ? vlan : undefined;
}

// 送信: 内部VLAN -> 線上のタグ(null=タグなし)。送出しないなら undefined
function switchEgress(port, vlan) {
  if (port.mode === 'trunk') {
    if (!trunkAllows(port, vlan)) return undefined;
    return vlan === (port.nativeVlan || 1) ? null : vlan;
  }
  return (port.accessVlan || 1) === vlan ? null : undefined;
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

// ポートキーの配列を、連続重複を除いたデバイスID配列に変換(アニメーション用)
function pathToDeviceIds(pathKeys) {
  const ids = [];
  (pathKeys || []).forEach((k) => {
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

function makeNet(devices, connections) {
  const cables = new Map();
  connections.forEach((c) => {
    const a = portKey(c.fromDevice, c.fromPort);
    const b = portKey(c.toDevice, c.toPort);
    cables.set(a, b);
    cables.set(b, a);
  });
  const deviceMap = new Map(devices.map((d) => [d.id, d]));
  return { devices, connections, cables, deviceMap };
}

function getPort(net, key) {
  const dev = net.deviceMap.get(deviceIdFromPortKey(key));
  if (!dev) return { dev: null, port: null };
  return { dev, port: dev.ports.find((p) => p.id === portIdFromPortKey(key)) || null };
}

// ---- L2探索 ----

/**
 * VLANを考慮したL2経路探索
 * startKey のポートから startTag のフレームを送出し、isTarget(到着ポートキー, 線上タグ) を満たす所まで探す
 * @returns ポートキーの配列 / null
 */
function l2Search(net, startKey, startTag, isTarget) {
  const first = net.cables.get(startKey);
  if (!first) return null;
  const queue = [{ key: first, tag: startTag, path: [startKey, first] }];
  const visited = new Set([`${first}|${startTag}`]);

  while (queue.length > 0) {
    const { key, tag, path } = queue.shift();
    if (isTarget(key, tag)) return path;

    const { dev, port } = getPort(net, key);
    if (!dev || !port || dev.type !== 'switch') continue; // スイッチ以外はフレームを中継しない

    const vlan = switchIngress(dev, port, tag);
    if (vlan === undefined) continue;

    for (const outPort of dev.ports) {
      if (outPort.id === port.id) continue;
      const outKey = portKey(dev.id, outPort.id);
      const peer = net.cables.get(outKey);
      if (!peer) continue;
      const outTag = switchEgress(outPort, vlan);
      if (outTag === undefined) continue;
      const v = `${peer}|${outTag}`;
      if (visited.has(v)) continue;
      visited.add(v);
      queue.push({ key: peer, tag: outTag, path: [...path, outKey, peer] });
    }
  }
  return null;
}

// VLANを無視して、ケーブルとスイッチだけで物理的につながっているか
function physicallyConnected(net, startKey, targetKey) {
  const visited = new Set([startKey]);
  const queue = [startKey];
  while (queue.length > 0) {
    const key = queue.shift();
    const next = [];
    const peer = net.cables.get(key);
    if (peer) next.push(peer);
    const { dev } = getPort(net, key);
    if (dev && dev.type === 'switch' && key !== startKey) {
      dev.ports.forEach((p) => next.push(portKey(dev.id, p.id)));
    }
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
  const peer = net.cables.get(portKey(deviceId, portId));
  if (!peer) return 'ケーブル未接続';
  const { dev, port } = getPort(net, peer);
  if (!dev || !port) return '不明';
  if (dev.type !== 'switch') return `${dev.name} ${port.name}`;
  if (port.mode === 'trunk') {
    return `${dev.name} ${port.name} [trunk 許可:${port.allowedVlans} native:${port.nativeVlan}]`;
  }
  const exists = switchHasVlan(dev, port.accessVlan);
  return `${dev.name} ${port.name} [access VLAN ${port.accessVlan}${exists ? '' : ' ※VLAN未作成'}]`;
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
  const issues = [];
  net.connections.forEach((c) => {
    const a = getPort(net, portKey(c.fromDevice, c.fromPort));
    const b = getPort(net, portKey(c.toDevice, c.toPort));
    if (!a.dev || !b.dev || !a.port || !b.port) return;
    const la = `${a.dev.name} ${a.port.name}`;
    const lb = `${b.dev.name} ${b.port.name}`;
    if (a.dev.type === 'switch' && b.dev.type === 'switch') {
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
      if (hasSub && s.port.mode !== 'trunk') {
        issues.push(`${lr} はサブインターフェース(dot1Q)を使っていますが、接続先 ${ls} が access ポートです(trunk にする必要があります)`);
      }
    });
  });
  return issues;
}

function diagnoseL2(net, from, to) {
  const fromKey = portKey(from.deviceId, from.portId);
  const toKey = portKey(to.deviceId, to.portId);
  if (!net.cables.get(fromKey)) {
    return `${from.label} のポートにケーブルが接続されていません`;
  }
  if (!physicallyConnected(net, fromKey, toKey)) {
    return `${from.label} から ${to.label} まで物理的な経路(ケーブル)がありません`;
  }
  const issues = linkIssues(net);
  return `物理的にはつながっていますが、VLAN設定により通信できません`
    + ` (${from.label}: ${describeAttachment(net, from.deviceId, from.portId)}`
    + ` / ${to.label}: ${describeAttachment(net, to.deviceId, to.portId)})。`
    + (issues.length > 0
      ? `【設定の食い違い】${issues.join(' / ')}`
      : 'アクセスVLAN・トランクの許可VLAN・VLANデータベース・サブインターフェースのdot1Q番号を確認してください');
}

// ---- L3インターフェース ----

// 物理ポート(タグなし)とサブインターフェース(dot1Qタグ付き)を「L3インターフェース」として列挙
function l3Interfaces(device) {
  const list = [];
  if (device.type === 'switch') return list;
  device.ports.forEach((p) => {
    if (isValidIp(p.ip)) {
      list.push({ deviceId: device.id, portId: p.id, tag: null, ip: p.ip, mask: p.mask, label: `${device.name} ${p.name}` });
    }
  });
  if (device.type === 'router') {
    (device.subinterfaces || []).forEach((s) => {
      const parent = device.ports.find((p) => p.id === s.parentPort);
      if (parent && isValidIp(s.ip) && Number.isInteger(s.vlan)) {
        list.push({ deviceId: device.id, portId: s.parentPort, tag: s.vlan, ip: s.ip, mask: s.mask, label: `${device.name} ${parent.name}.${s.vlan}` });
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
  return result;
}

function ifaceTarget(iface) {
  const key = portKey(iface.deviceId, iface.portId);
  return (k, tag) => k === key && tag === iface.tag;
}

function hostIface(device) {
  const p = device.ports[0];
  return { deviceId: device.id, portId: p.id, tag: null, ip: p.ip, mask: p.mask, label: device.name };
}

// ---- ルーティング ----

/**
 * ルーターから宛先インターフェースまでの経路を探す(直接接続 → 静的ルート(最長一致))
 * @returns { success, portPath, message }
 */
function routeFromRouter(net, router, dstIf, visitedRouterIds, depth) {
  const routerStart = [portKey(router.id, router.ports[0].id)];
  if (depth > 8) {
    return { success: false, message: 'ルーティングのホップ数が多すぎます(ルーティングループの可能性)', portPath: routerStart };
  }
  const dstIp = dstIf.ip;
  const ifaces = l3Interfaces(router).filter((i) => isValidIp(i.mask));

  // 1. 直接接続されたネットワーク
  const connected = ifaces.find((i) => sameSubnet(i.ip, i.mask, dstIp));
  if (connected) {
    const startKey = portKey(router.id, connected.portId);
    const path = l2Search(net, startKey, connected.tag, ifaceTarget(dstIf));
    if (path) return { success: true, portPath: path };
    return {
      success: false,
      portPath: [startKey],
      message: `${connected.label} から ${dstIf.label}(${dstIp}) へ届きません: ${diagnoseL2(net, connected, dstIf)}`,
    };
  }

  // 2. 静的ルート(プレフィックス長が長いものを優先。0.0.0.0/0 はデフォルトルート)
  const routes = (router.staticRoutes || [])
    .filter((r) => isValidIp(r.network) && isValidIp(r.mask) && isValidIp(r.nextHop) && ipInNetwork(dstIp, r.network, r.mask))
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
      lastFailure = { success: false, portPath: routerStart, message: `${router.name} の静的ルートのネクストホップ(${route.nextHop})が、どのインターフェースとも同じセグメントにありません` };
      continue;
    }
    const nextHops = findInterfacesByIp(net, route.nextHop).filter((i) => {
      const d = net.deviceMap.get(i.deviceId);
      return d && d.type === 'router';
    });
    if (nextHops.length === 0) {
      lastFailure = { success: false, portPath: routerStart, message: `${router.name} のネクストホップ(${route.nextHop})を持つルーターが見つかりません` };
      continue;
    }
    for (const nh of nextHops) {
      if (visitedRouterIds.has(nh.deviceId)) {
        lastFailure = { success: false, portPath: routerStart, message: `ルーティングループが発生しています(${router.name} → ${net.deviceMap.get(nh.deviceId).name})` };
        continue;
      }
      const startKey = portKey(router.id, outIf.portId);
      const pathToNh = l2Search(net, startKey, outIf.tag, ifaceTarget(nh));
      if (!pathToNh) {
        lastFailure = { success: false, portPath: [startKey], message: `${outIf.label} からネクストホップ(${route.nextHop})へ届きません: ${diagnoseL2(net, outIf, nh)}` };
        continue;
      }
      const nextRouter = net.deviceMap.get(nh.deviceId);
      const newVisited = new Set(visitedRouterIds);
      newVisited.add(nextRouter.id);
      const result = routeFromRouter(net, nextRouter, dstIf, newVisited, depth + 1);
      if (result.success) {
        return { success: true, portPath: joinPaths(pathToNh, result.portPath) };
      }
      lastFailure = { success: false, portPath: joinPaths(pathToNh, result.portPath), message: result.message };
    }
  }
  return lastFailure;
}

/**
 * 片道の到達判定 (src機器 → dst機器)
 * @returns { success, message, portPath, via }
 */
function oneWay(net, src, dst) {
  const srcIf = hostIface(src);
  const dstIf = hostIface(dst);
  const startKey = portKey(src.id, srcIf.portId);

  if (!isValidIp(srcIf.mask)) {
    return { success: false, portPath: [startKey], message: `${src.name} にサブネットマスクが設定されていません` };
  }

  if (sameSubnet(srcIf.ip, srcIf.mask, dstIf.ip)) {
    const path = l2Search(net, startKey, null, ifaceTarget(dstIf));
    if (path) return { success: true, portPath: path, via: null };
    return { success: false, portPath: [startKey], message: `同一セグメントですが届きません: ${diagnoseL2(net, srcIf, dstIf)}` };
  }

  // 別セグメント -> デフォルトゲートウェイ経由
  if (!isValidIp(src.gateway)) {
    return { success: false, portPath: [startKey], message: `${dstIf.ip} は別セグメントですが、${src.name} にデフォルトゲートウェイが設定されていません` };
  }
  if (!sameSubnet(srcIf.ip, srcIf.mask, src.gateway)) {
    return { success: false, portPath: [startKey], message: `${src.name} のデフォルトゲートウェイ(${src.gateway})が自分(${srcIf.ip})と別のセグメントになっています` };
  }

  const gwIfs = findInterfacesByIp(net, src.gateway).filter((i) => {
    const d = net.deviceMap.get(i.deviceId);
    return d && d.type === 'router';
  });
  if (gwIfs.length === 0) {
    return { success: false, portPath: [startKey], message: `デフォルトゲートウェイ(${src.gateway})を持つルーターのインターフェースが見つかりません` };
  }

  let pathToGw = null;
  let gwIf = null;
  for (const g of gwIfs) {
    const p = l2Search(net, startKey, null, ifaceTarget(g));
    if (p) {
      pathToGw = p;
      gwIf = g;
      break;
    }
  }
  if (!pathToGw) {
    return { success: false, portPath: [startKey], message: `デフォルトゲートウェイ(${src.gateway})へ届きません: ${diagnoseL2(net, srcIf, gwIfs[0])}` };
  }

  const router = net.deviceMap.get(gwIf.deviceId);
  const result = routeFromRouter(net, router, dstIf, new Set([router.id]), 0);
  if (result.success) {
    return { success: true, portPath: joinPaths(pathToGw, result.portPath), via: router.name };
  }
  return { success: false, portPath: joinPaths(pathToGw, result.portPath), message: result.message };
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

  const forward = oneWay(net, src, dst);
  if (!forward.success) {
    return {
      success: false,
      message: `往路(Echo Request)失敗: ${forward.message}`,
      devicePath: pathToDeviceIds(forward.portPath),
      portPath: forward.portPath,
    };
  }

  const reply = oneWay(net, dst, src);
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
  return {
    success: true,
    message: `${via}疎通成功 (${srcIp} → ${dstIp} → ${srcIp})`,
    devicePath: pathToDeviceIds(joinPaths(forward.portPath, reply.portPath)),
    portPath: forward.portPath,
    replyPortPath: reply.portPath,
  };
}

/**
 * ping の経路がスイッチのポートミラーリング設定によってキャプチャ可能かを判定する
 * @returns [{ switchName, capturePortName, captureDeviceName, viaPortNames: [in, out] }]
 */
function findMirrorCaptures(devices, connections, portPath) {
  if (!portPath || portPath.length < 2) return [];
  const captures = [];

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

// グローバル公開 (type="module" を使わないため)
window.NetLogic = {
  isValidIp,
  ipToInt,
  sameSubnet,
  ipInNetwork,
  parseVlanList,
  normalizeDevice,
  attachedSwitchPort,
  portKey,
  pingCheck,
  findMirrorCaptures,
};

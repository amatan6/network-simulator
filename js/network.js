/*
 * network.js
 * IPアドレス計算・L2到達性チェック・pingの簡易ロジック
 * DOM操作には一切関与しない純粋ロジック層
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

// ---- ポート単位のグラフ構築 (ケーブル + スイッチ内部の素通し) ----

function portKey(deviceId, portId) {
  return `${deviceId}::${portId}`;
}

function buildPortGraph(devices, connections) {
  const graph = new Map();
  const addNode = (k) => {
    if (!graph.has(k)) graph.set(k, new Set());
  };
  const addEdge = (a, b) => {
    addNode(a);
    addNode(b);
    graph.get(a).add(b);
    graph.get(b).add(a);
  };

  devices.forEach((d) => {
    d.ports.forEach((p) => addNode(portKey(d.id, p.id)));
  });

  connections.forEach((c) => {
    addEdge(portKey(c.fromDevice, c.fromPort), portKey(c.toDevice, c.toPort));
  });

  // スイッチは全ポートが内部で素通し（同一L2セグメント）になる
  devices.filter((d) => d.type === 'switch').forEach((d) => {
    const keys = d.ports.map((p) => portKey(d.id, p.id));
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        addEdge(keys[i], keys[j]);
      }
    }
  });

  return graph;
}

// 幅優先探索で startKey から isTarget を満たすポートまでの経路(ポートキー配列)を返す
function bfsPortPath(graph, startKey, isTarget) {
  if (!graph.has(startKey)) return null;
  const visited = new Set([startKey]);
  const queue = [[startKey]];
  while (queue.length > 0) {
    const path = queue.shift();
    const last = path[path.length - 1];
    if (isTarget(last)) return path;
    const neighbors = graph.get(last) || new Set();
    for (const n of neighbors) {
      if (!visited.has(n)) {
        visited.add(n);
        queue.push([...path, n]);
      }
    }
  }
  return null;
}

function findDevice(devices, deviceId) {
  return devices.find((d) => d.id === deviceId) || null;
}

// IPアドレスを持つポートを機種を問わず全て探す -> [{deviceId, portId, ip}]
function findPortsByIp(devices, ip) {
  const result = [];
  devices.forEach((d) => {
    d.ports.forEach((p) => {
      if (p.ip && p.ip === ip) result.push({ deviceId: d.id, portId: p.id, device: d, port: p });
    });
  });
  return result;
}

function deviceIdFromPortKey(key) {
  return key.split('::')[0];
}

function portIdFromPortKey(key) {
  return key.split('::')[1];
}

// ポートキーの配列を、重複を除いたデバイスID配列に変換(アニメーション用)
function pathToDeviceIds(pathKeys) {
  const ids = [];
  pathKeys.forEach((k) => {
    const did = deviceIdFromPortKey(k);
    if (ids[ids.length - 1] !== did) ids.push(did);
  });
  return ids;
}

/**
 * ルーターから宛先への経路を探す(直接接続サブネット優先、なければ静的ルート)
 * @returns {success, portPath, message} / {success:false, message}
 */
function routeFromRouter(router, incomingPortId, dstDevice, dstIp, graph, visitedRouterIds, devices, depth) {
  if (depth > 6) return { success: false, message: 'ルーティングのホップ数が多すぎます(ループの可能性)' };

  const dstPortKey = portKey(dstDevice.id, dstDevice.ports[0].id);

  // 1. 直接接続されたサブネットに宛先がいるか
  for (const p of router.ports) {
    if (p.id === incomingPortId) continue;
    if (!isValidIp(p.ip) || !isValidIp(p.mask)) continue;
    if (sameSubnet(p.ip, p.mask, dstIp)) {
      const startKey = portKey(router.id, p.id);
      const path = bfsPortPath(graph, startKey, (k) => k === dstPortKey);
      if (path) {
        return { success: true, portPath: path };
      }
    }
  }

  // 2. 静的ルートを辿る
  const routes = router.staticRoutes || [];
  for (const route of routes) {
    if (!ipInNetwork(dstIp, route.network, route.mask)) continue;
    const nextHopMatches = findPortsByIp(devices, route.nextHop);
    for (const nh of nextHopMatches) {
      if (visitedRouterIds.has(nh.deviceId)) continue;
      // ルーター自身の他のポートからネクストホップへL2到達できるか調べる
      for (const p of router.ports) {
        if (p.id === incomingPortId) continue;
        const startKey = portKey(router.id, p.id);
        const nhKey = portKey(nh.deviceId, nh.portId);
        const pathToNextHop = bfsPortPath(graph, startKey, (k) => k === nhKey);
        if (pathToNextHop) {
          const nextRouter = findDevice(devices, nh.deviceId);
          if (!nextRouter || nextRouter.type !== 'router') continue;
          const newVisited = new Set(visitedRouterIds);
          newVisited.add(nextRouter.id);
          const result = routeFromRouter(
            nextRouter,
            nh.portId,
            dstDevice,
            dstIp,
            graph,
            newVisited,
            devices,
            depth + 1
          );
          if (result.success) {
            return { success: true, portPath: pathToNextHop.concat(result.portPath.slice(1)) };
          }
        }
      }
    }
  }

  return { success: false, message: 'ルーティングが設定されていないため宛先に到達できません(ルーティング設定が必要です)' };
}

/**
 * ping のメイン判定ロジック
 * @returns {
 *   success: boolean,
 *   message: string,
 *   devicePath: string[]   // アニメーションに使う、実際に到達したデバイスID列(失敗時は到達できた範囲まで)
 * }
 */
function pingCheck(devices, connections, srcDeviceId, dstDeviceId) {
  const src = findDevice(devices, srcDeviceId);
  const dst = findDevice(devices, dstDeviceId);
  if (!src || !dst) return { success: false, message: '機器が見つかりません', devicePath: [] };
  if (src.id === dst.id) return { success: false, message: '送信元と宛先が同じです', devicePath: [] };

  const srcPort = src.ports[0];
  const dstPort = dst.ports[0];
  const srcIp = srcPort.ip;
  const dstIp = dstPort.ip;

  if (!isValidIp(srcIp)) {
    return { success: false, message: `送信元(${src.name})にIPアドレスが設定されていません`, devicePath: [src.id] };
  }
  if (!isValidIp(dstIp)) {
    return { success: false, message: `宛先(${dst.name})にIPアドレスが設定されていません`, devicePath: [src.id] };
  }
  if (!isValidIp(srcPort.mask)) {
    return { success: false, message: `送信元(${src.name})にサブネットマスクが設定されていません`, devicePath: [src.id] };
  }

  const graph = buildPortGraph(devices, connections);
  const srcKey = portKey(src.id, srcPort.id);
  const dstKey = portKey(dst.id, dstPort.id);

  if (sameSubnet(srcIp, srcPort.mask, dstIp)) {
    const path = bfsPortPath(graph, srcKey, (k) => k === dstKey);
    if (path) {
      return {
        success: true,
        message: `同一セグメント内で疎通成功 (${srcIp} → ${dstIp})`,
        devicePath: pathToDeviceIds(path),
        portPath: path,
      };
    }
    return {
      success: false,
      message: '同一セグメントですが、ケーブルが接続されていないため到達できません',
      devicePath: [src.id],
    };
  }

  // 別セグメント -> デフォルトゲートウェイ経由
  if (!isValidIp(src.gateway)) {
    return {
      success: false,
      message: `別セグメント宛てですが、送信元(${src.name})にデフォルトゲートウェイが設定されていません`,
      devicePath: [src.id],
    };
  }

  const gwMatches = findPortsByIp(devices, src.gateway).filter((m) => {
    const dev = findDevice(devices, m.deviceId);
    return dev && dev.type === 'router';
  });
  if (gwMatches.length === 0) {
    return {
      success: false,
      message: `デフォルトゲートウェイ(${src.gateway})を持つルーターが見つかりません`,
      devicePath: [src.id],
    };
  }

  let pathToGw = null;
  let gwMatch = null;
  for (const m of gwMatches) {
    const gwKey = portKey(m.deviceId, m.portId);
    const p = bfsPortPath(graph, srcKey, (k) => k === gwKey);
    if (p) {
      pathToGw = p;
      gwMatch = m;
      break;
    }
  }
  if (!pathToGw) {
    return {
      success: false,
      message: `デフォルトゲートウェイ(${src.gateway})へケーブル経由で到達できません`,
      devicePath: [src.id],
    };
  }

  const router = findDevice(devices, gwMatch.deviceId);
  const result = routeFromRouter(
    router,
    gwMatch.portId,
    dst,
    dstIp,
    graph,
    new Set([router.id]),
    devices,
    0
  );

  if (result.success) {
    const fullPath = pathToGw.concat(result.portPath.slice(1));
    return {
      success: true,
      message: `ゲートウェイ(${router.name})経由で疎通成功 (${srcIp} → ${dstIp})`,
      devicePath: pathToDeviceIds(fullPath),
      portPath: fullPath,
    };
  }

  return {
    success: false,
    message: result.message,
    devicePath: pathToDeviceIds(pathToGw),
    portPath: pathToGw,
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
  buildPortGraph,
  bfsPortPath,
  portKey,
  pingCheck,
  findMirrorCaptures,
};

// OSPF のコマンドと設定パネル。計算は js/ospf.js

function newOspf(pid) {
  return { pid, routerId: '', networks: [], passive: [], active: [], passiveDefault: false, defaultOriginate: false, refBw: 100 };
}

async function cfgRouterOspf(c) {
  const { device, st } = c;
  if (!c.rest.length) return iosOut(device, '% Incomplete command.');
  const pid = Number(c.rest[0]);
  if (!Number.isInteger(pid) || pid < 1 || pid > 65535) return iosBad(c, 0);
  if (!window.NetLogic.canRoute(device)) return iosOut(device, 'IP routing not enabled', '(先に設定モードで ip routing を入れます)');
  if (!device.ospf) {
    device.ospf = newOspf(pid);
    iosApplied();
  } else if (device.ospf.pid !== pid) {
    await iosOut(device, `※ このシミュレーターは OSPF プロセスを1つだけ扱います。既存の router ospf ${device.ospf.pid} を設定します`);
  }
  st.mode = 'router';
}

async function cfgNoRouterOspf(c) {
  const pid = Number(c.rest[0]);
  if (!c.device.ospf) return;
  if (c.rest.length && pid !== c.device.ospf.pid) return;
  delete c.device.ospf;
  window.NetLogic.l3Configs(c.device).forEach(({ cfg }) => { if (cfg.ospf) ospfIfPut(cfg, 'area', undefined); });
  iosApplied();
}

function iosOspf(c) {
  return c.device.ospf;
}

async function ospfNetwork(c) {
  const N = window.NetLogic;
  const [addr, wc, areaKw, area] = c.rest;
  if (!addr || !wc || !areaKw || !area) {
    await iosOut(c.device, '% Incomplete command.  (例: network 192.168.1.0 0.0.0.255 area 0)');
    return;
  }
  if (!N.isValidIp(addr)) return iosBad(c, 0);
  if (!N.isValidIp(wc)) return iosBad(c, 1);
  if (!'area'.startsWith(areaKw.toLowerCase())) return iosBad(c, 2);
  if (!(/^\d+$/.test(area) && Number(area) <= 4294967295) && !N.isValidIp(area)) return iosBad(c, 3);
  const o = iosOspf(c);
  const same = o.networks.find((n) => n.network === addr && n.wildcard === wc);
  if (same) {
    if (String(same.area) !== area) await iosOut(c.device, `% OSPF: "network ${addr} ${wc}" is already configured in area ${same.area}`);
    return;
  }
  o.networks.push({ network: addr, wildcard: wc, area });
  iosApplied();
  if (((N.ipToInt(wc) + 1) & N.ipToInt(wc)) !== 0) log(`💡 ワイルドカード ${wc} は連続していない形です(よく使うのは 0.0.0.255 や 0.0.0.3。サブネットマスクを反転したもの)`);
}

async function ospfNoNetwork(c) {
  const [addr, wc] = c.rest;
  if (!addr || !wc) return iosOut(c.device, '% Incomplete command.');
  const o = iosOspf(c);
  const before = o.networks.length;
  o.networks = o.networks.filter((n) => !(n.network === addr && n.wildcard === wc));
  if (before !== o.networks.length) iosApplied();
}

async function ospfRouterIdCmd(c) {
  const ip = c.rest[0];
  if (!ip) return iosOut(c.device, '% Incomplete command.');
  if (!window.NetLogic.isValidIp(ip)) return iosBad(c, 0);
  const hadNbrs = window.NetLogic.ospfInfo(state.devices, state.connections, c.device.id).neighbors.length > 0;
  iosOspf(c).routerId = ip;
  iosApplied();
  if (hadNbrs) await iosOut(c.device, '※ 実機ではネイバーがいると clear ip ospf process まで反映されません(シミュレーターはすぐ反映します)');
}

async function ospfNoRouterId(c) {
  iosOspf(c).routerId = '';
  iosApplied();
}

async function ospfPassive(c, on) {
  if (!c.rest.length) return iosOut(c.device, '% Incomplete command.');
  if (c.rest[0].toLowerCase() === 'default') {
    Object.assign(iosOspf(c), { passiveDefault: on, passive: [], active: [] });
    iosApplied();
    if (on) log(`💡 ${c.device.name}: 全部のインターフェースを passive にしました。ネイバーを作るところだけ、no passive-interface <名前> で開けます`);
    return;
  }
  const name = iosL3Name(c.device, c.rest.join(''));
  if (!name) return iosBad(c, 0);
  const o = iosOspf(c);
  // passive-interface default のときは、「passive にしない」ほうを覚える
  const [key, add] = o.passiveDefault ? ['active', !on] : ['passive', on];
  o[key] = (o[key] || []).filter((n) => n !== name);
  if (add) o[key].push(name);
  iosApplied();
}

async function ospfDefaultOriginate(c, on) {
  iosOspf(c).defaultOriginate = on;
  iosApplied();
  const hasDefault = (c.device.staticRoutes || []).some((r) => r.network === '0.0.0.0' && r.mask === '0.0.0.0');
  if (on && !hasDefault) log(`💡 ${c.device.name}: デフォルトルート(ip route 0.0.0.0 0.0.0.0 ...)が無いと、default-information originate しても配られません`);
}

// コストの基準。全部のルーターでそろえないと、同じ線でもルーターごとに見え方が変わる
async function ospfAutoCost(c, on) {
  const o = iosOspf(c);
  if (on) {
    const v = c.rest[0];
    if (!v) return iosOut(c.device, '% Incomplete command.');
    if (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > 4294967) return iosBad(c, 0);
    o.refBw = Number(v);
  } else o.refBw = 100;
  iosApplied();
  if (on) await iosOut(c.device, '% OSPF: Reference bandwidth is changed.', '        Please ensure reference bandwidth is consistent across all routers.');
  return null;
}

function iosNoOspf(c) {
  return iosOut(c.device, '(OSPF は動いていません。router ospf 1 で設定します)');
}

async function showIpOspf(c) {
  const o = c.device.ospf;
  if (!o) return iosNoOspf(c);
  const info = window.NetLogic.ospfInfo(state.devices, state.connections, c.device.id);
  const areas = new Map();
  info.interfaces.forEach((i) => areas.set(i.area, (areas.get(i.area) || 0) + 1));
  const lines = [` Routing Process "ospf ${o.pid}" with ID ${info.routerId}`, ` Reference bandwidth unit is ${o.refBw} mbps`, ` Number of areas in this router is ${areas.size}. ${areas.size} normal 0 stub 0 nssa`];
  areas.forEach((n, a) => {
    lines.push(`    Area ${String(a) === '0' || a === '0.0.0.0' ? 'BACKBONE(0)' : a}`, `        Number of interfaces in this area is ${n}`);
  });
  await iosOut(c.device, ...lines);
}

// ネイバーの状態の書き方: FULL/DR、2WAY/DROTHER、FULL/  -(1対1)
const ospfNbrState = (n) => `${n.full ? 'FULL' : '2WAY'}/${n.role || '  -'}`;

async function showOspfNeighbor(c) {
  if (!c.device.ospf) return iosNoOspf(c);
  const info = window.NetLogic.ospfInfo(state.devices, state.connections, c.device.id);
  const lines = ['', 'Neighbor ID     Pri   State           Dead Time   Address         Interface'];
  info.neighbors.forEach((n) => {
    const left = Math.max(1, n.dead - 1 - (n.ip.length % 10));
    const time = [Math.floor(left / 3600), Math.floor(left / 60) % 60, left % 60].map((v) => String(v).padStart(2, '0')).join(':');
    lines.push(`${n.rid.padEnd(16)}${String(n.role ? n.prio : 0).padStart(3)}   ${ospfNbrState(n).padEnd(16)}${time}    ${n.ip.padEnd(16)}${fullIfName(n.ifName)}`);
  });
  if (!info.neighbors.length) lines.push('', '※ ネイバーがいません。相手も OSPF を設定し、同じセグメント・同じエリア・同じマスクにする必要があります');
  info.issues.forEach((t) => lines.push(`※ ${t}`));
  await iosOut(c.device, ...lines);
}

async function showOspfInterfaceBrief(c) {
  if (!c.device.ospf) return iosNoOspf(c);
  const N = window.NetLogic;
  const info = N.ospfInfo(state.devices, state.connections, c.device.id);
  const lines = [`${'Interface'.padEnd(13)}${'PID'.padEnd(6)}${'Area'.padEnd(16)}${'IP Address/Mask'.padEnd(19)}${'Cost'.padEnd(6)}${'State'.padEnd(6)}Nbrs F/C`];
  info.interfaces.forEach((i) => {
    lines.push(`${i.ifName.padEnd(13)}${String(c.device.ospf.pid).padEnd(6)}${String(i.area).padEnd(16)}${`${i.ip}/${N.maskLength(i.mask)}`.padEnd(19)}${String(i.cost).padEnd(6)}${(i.role === 'DROTHER' ? 'DROTH' : i.role).padEnd(6)}${i.full}/${i.nbrs}`);
  });
  if (!info.interfaces.length) lines.push('', '※ network コマンドに一致するインターフェースがありません(IPアドレスとワイルドカードを確認)');
  await iosOut(c.device, ...lines);
}

async function showOspfInterface(c) {
  if (!c.device.ospf) return iosNoOspf(c);
  const N = window.NetLogic;
  const info = N.ospfInfo(state.devices, state.connections, c.device.id);
  let list = info.interfaces;
  if (c.rest.length) {
    const name = iosL3Name(c.device, c.rest.join(''));
    if (!name) return iosBad(c, 0);
    list = list.filter((i) => i.ifName === name);
    if (!list.length) return iosOut(c.device, `%OSPF: OSPF not enabled on ${fullIfName(name)}`);
  }
  if (!list.length) return iosOut(c.device, '※ network コマンドに一致するインターフェースがありません(IPアドレスとワイルドカードを確認)');
  const lines = list.flatMap((i) => {
    const L = [
      `${fullIfName(i.ifName)} is ${i.up ? 'up' : 'down'}, line protocol is ${i.up ? 'up' : 'down'}`,
      `  Internet Address ${i.ip}/${N.maskLength(i.mask)}, Area ${i.area}, Attached via ${i.byIf ? 'Interface Enable' : 'Network Statement'}`,
      `  Process ID ${c.device.ospf.pid}, Router ID ${info.routerId}, Network Type ${i.p2p ? 'POINT_TO_POINT' : 'BROADCAST'}, Cost: ${i.cost}`,
      `  Transmit Delay is 1 sec, State ${i.p2p && i.up ? 'POINT_TO_POINT' : i.role}${i.p2p ? '' : `, Priority ${i.prio}`}`,
    ];
    if (i.up && !i.p2p) {
      L.push(i.dr ? `  Designated Router (ID) ${i.dr.rid}, Interface address ${i.dr.ip}` : '  No designated router on this network');
      L.push(i.bdr ? `  Backup Designated router (ID) ${i.bdr.rid}, Interface address ${i.bdr.ip}` : '  No backup designated router on this network');
    }
    L.push(`  Timer intervals configured, Hello ${i.hello}, Dead ${i.dead}, Wait ${i.dead}, Retransmit 5`);
    if (i.passive) L.push('    No Hellos (Passive interface)');
    L.push(`  Neighbor Count is ${i.nbrs}, Adjacent neighbor count is ${i.full}`);
    info.neighbors.filter((n) => n.ifName === i.ifName && n.full).forEach((n) => {
      L.push(`    Adjacent with neighbor ${n.rid}${n.role === 'DR' ? '  (Designated Router)' : n.role === 'BDR' ? '  (Backup Designated Router)' : ''}`);
    });
    return L;
  });
  return iosOut(c.device, ...lines);
}

async function showIpProtocols(c) {
  const o = c.device.ospf;
  if (!o) {
    await iosOut(c.device, '(動いているルーティングプロトコルはありません。静的ルートだけです)');
    return;
  }
  const info = window.NetLogic.ospfInfo(state.devices, state.connections, c.device.id);
  const lines = [
    `Routing Protocol is "ospf ${o.pid}"`,
    '  Outgoing update filter list for all interfaces is not set',
    '  Incoming update filter list for all interfaces is not set',
    `  Router ID ${info.routerId}`,
    '  Maximum path: 4',
    '  Routing for Networks:',
    ...o.networks.map((n) => `    ${n.network} ${n.wildcard} area ${n.area}`),
  ];
  const byIf = info.interfaces.filter((i) => i.byIf);
  [...new Set(byIf.map((i) => i.area))].forEach((a) => lines.push(`  Routing on Interfaces Configured Explicitly (Area ${a}):`, ...byIf.filter((i) => i.area === a).map((i) => `    ${fullIfName(i.ifName)}`)));
  const quiet = o.passiveDefault ? window.NetLogic.l3Configs(c.device).map((x) => x.name).filter((n) => !(o.active || []).includes(n)) : o.passive;
  if (quiet.length) lines.push('  Passive Interface(s):', ...quiet.map((n) => `    ${fullIfName(n)}`));
  lines.push('  Routing Information Sources:', '    Gateway         Distance      Last Update');
  [...new Set(info.neighbors.map((n) => n.rid))].forEach((rid) => lines.push(`    ${rid.padEnd(16)}${'110'.padStart(8)}      00:00:12`));
  lines.push('  Distance: (default is 110)');
  await iosOut(c.device, ...lines);
}

// OSPF のネイバーの変化(コマンドの前後で比べて、実機と同じログを出す)
function iosOspfSnapshot(device) {
  if (device.type !== 'router' && !device.layer3) return null;
  const info = window.NetLogic.ospfInfo(state.devices, state.connections, device.id);
  return { nbrs: new Map(info.neighbors.filter((n) => n.full).map((n) => [`${n.rid}|${n.ifName}`, n])), issues: info.issues };
}

function iosOspfDiff(device, before) {
  if (!before) return [];
  const after = iosOspfSnapshot(device);
  const pid = device.ospf ? device.ospf.pid : 1;
  const lines = [];
  after.nbrs.forEach((n, key) => {
    if (before.nbrs.has(key)) return;
    lines.push(`%OSPF-5-ADJCHG: Process ${pid}, Nbr ${n.rid} on ${fullIfName(n.ifName)} from LOADING to FULL, Loading Done`);
    log(`🤝 OSPF: ${device.name} と ${n.name}(${n.rid}) がネイバー(FULL)になりました`);
  });
  before.nbrs.forEach((n, key) => {
    if (after.nbrs.has(key)) return;
    lines.push(`%OSPF-5-ADJCHG: Process ${pid}, Nbr ${n.rid} on ${fullIfName(n.ifName)} from FULL to DOWN, Neighbor Down: Interface down or detached`);
    log(`💔 OSPF: ${device.name} と ${n.name}(${n.rid}) のネイバーが切れました`);
  });
  after.issues.filter((t) => !before.issues.includes(t)).forEach((t) => log(`⚠ OSPF: ${t}`));
  return lines;
}

function iosOspfConfigLines(device) {
  const o = device.ospf;
  if (!o) return [];
  const L = [`router ospf ${o.pid}`];
  if (window.NetLogic.isValidIp(o.routerId)) L.push(` router-id ${o.routerId}`);
  L.push(' log-adjacency-changes');
  if (o.refBw !== 100) L.push(` auto-cost reference-bandwidth ${o.refBw}`);
  if (o.passiveDefault) L.push(' passive-interface default', ...(o.active || []).map((n) => ` no passive-interface ${fullIfName(n)}`));
  (o.passive || []).forEach((n) => L.push(` passive-interface ${fullIfName(n)}`));
  (o.networks || []).forEach((n) => L.push(` network ${n.network} ${n.wildcard} area ${n.area}`));
  if (o.defaultOriginate) L.push(' default-information originate');
  L.push('!');
  return L;
}

function iosRouterTree() {
  const area = '<アドレス> <ワイルドカード> area <エリア>';
  return {
    k: {
      network: { h: 'OSPFを動かすネットワーク', arg: area, run: ospfNetwork },
      'router-id': { h: 'ルーターID', arg: '<A.B.C.D>', run: ospfRouterIdCmd },
      'passive-interface': { h: 'Helloを送らないインターフェース', arg: '<インターフェース名 | default>', run: (c) => ospfPassive(c, true) },
      'default-information': { h: 'デフォルトルートを配る', k: { originate: { h: '自分のデフォルトルートをOSPFで配る', run: (c) => ospfDefaultOriginate(c, true) } } },
      'log-adjacency-changes': { h: 'ネイバーの変化をログに出す(既定でON)', run: ifNoop },
      'auto-cost': { h: 'コストの決め方', k: { 'reference-bandwidth': { h: 'コストの基準(Mbps)。コスト = 基準 ÷ 線の速さ', arg: '<1-4294967>', run: (c) => ospfAutoCost(c, true) } } },
      no: {
        h: '設定を取り消す',
        k: {
          network: { h: 'network を消す', arg: area, run: ospfNoNetwork },
          'router-id': { h: 'ルーターIDを自動に戻す', arg: '<A.B.C.D>', run: ospfNoRouterId },
          'passive-interface': { h: 'passive を解除', arg: '<インターフェース名 | default>', run: (c) => ospfPassive(c, false) },
          'default-information': { h: 'デフォルトルートを配らない', k: { originate: { h: '配らない', run: (c) => ospfDefaultOriginate(c, false) } } },
          'auto-cost': { h: 'コストの基準を 100 に戻す', k: { 'reference-bandwidth': { h: '100 に戻す', arg: '[数]', run: (c) => ospfAutoCost(c, false) } } },
        },
      },
      ...iosCommonConfigKeys(),
    },
  };
}

// ---- インターフェースごとの設定(ip ospf ...)----

const OSPF_IF_NUM = {
  cost: { h: 'コスト(小さいほど通りたい道)', min: 1, max: 65535 },
  priority: { h: 'DR になる優先度(大きいほど強い。0 は DR にならない)', min: 0, max: 255 },
  'hello-interval': { h: 'Hello を送る間隔(秒)', min: 1, max: 65535, key: 'hello' },
  'dead-interval': { h: '相手が消えたとみなすまでの時間(秒)', min: 1, max: 65535, key: 'dead' },
};

function iosOspfIfKey(no) {
  const k = {};
  Object.entries(OSPF_IF_NUM).forEach(([word, d]) => {
    k[word] = { h: no ? `${d.h.split('(')[0]}を既定に戻す` : d.h, arg: no ? '[数]' : `<${d.min}-${d.max}>`, run: (c) => ifOspfNum(c, word, no) };
  });
  k.network = no
    ? { h: 'ネットワークの種類を broadcast に戻す', arg: '[種類]', run: (c) => ifOspfSet(c, 'type', undefined) }
    : {
      h: 'ネットワークの種類',
      k: {
        broadcast: { h: 'DR を決める(イーサネットの既定)', run: (c) => ifOspfSet(c, 'type', undefined) },
        'point-to-point': { h: '1対1の線。DR を決めない', run: (c) => ifOspfSet(c, 'type', 'point-to-point') },
      },
    };
  return { h: 'OSPF', arg: no ? '<プロセスID> area <エリア>' : '<プロセスID> area <エリア> (network を使わずに、ここで OSPF を動かす)', run: (c) => ifOspfArea(c, no), k };
}

function ospfIfPut(cfg, key, val) {
  const o = { ...cfg.ospf };
  if (val === undefined) delete o[key];
  else o[key] = val;
  if (Object.keys(o).length) cfg.ospf = o;
  else delete cfg.ospf;
}

function ifOspfSet(c, key, val) {
  iosCurL3(c).forEach((cfg) => ospfIfPut(cfg, key, val));
  iosApplied();
  if (key === 'priority') ospfDrHint(c.device);
}

async function ifOspfNum(c, word, no) {
  const d = OSPF_IF_NUM[word];
  const key = d.key || word;
  if (no) return ifOspfSet(c, key, undefined);
  if (!c.rest.length) return iosOut(c.device, '% Incomplete command.');
  const n = Number(c.rest[0]);
  if (!/^\d+$/.test(c.rest[0]) || n < d.min || n > d.max) return iosBad(c, 0);
  if (c.rest.length > 1) return iosBad(c, 1);
  ifOspfSet(c, key, key === 'priority' && n === 1 ? undefined : n); // 1 は既定なので、設定には残らない
  if (key === 'hello') log(`💡 ${c.device.name}: Hello を ${n} 秒にすると、Dead は自動でその4倍(${n * 4} 秒)になります。相手の機器も同じ間隔にそろえないと、ネイバーになれません`);
  return null;
}

// ip ospf 1 area 0: network を書かずに、このインターフェースで OSPF を動かす
async function ifOspfArea(c, no) {
  const { device } = c;
  if (no && !c.rest.length) return iosOut(device, '% Incomplete command.');
  if (c.rest.length < 3) return iosOut(device, '% Incomplete command.  (例: ip ospf 1 area 0)');
  const [pidText, kwArea, area] = c.rest;
  const pid = Number(pidText);
  if (!/^\d+$/.test(pidText) || pid < 1 || pid > 65535) return iosBad(c, 0);
  if (!'area'.startsWith(kwArea.toLowerCase())) return iosBad(c, 1);
  if (!(/^\d+$/.test(area) && Number(area) <= 4294967295) && !window.NetLogic.isValidIp(area)) return iosBad(c, 2);
  if (no) return ifOspfSet(c, 'area', undefined);
  if (!window.NetLogic.canRoute(device)) return iosOut(device, 'IP routing not enabled', '(先に設定モードで ip routing を入れます)');
  if (!device.ospf) device.ospf = newOspf(pid);
  else if (device.ospf.pid !== pid) await iosOut(device, `※ このシミュレーターは OSPF プロセスを1つだけ扱います。既存の router ospf ${device.ospf.pid} で動かします`);
  return ifOspfSet(c, 'area', area);
}

// 優先度を変えても、今の DR は交代しない。そのことをログで知らせる
function ospfDrHint(device) {
  const info = window.NetLogic.ospfInfo(state.devices, state.connections, device.id);
  info.interfaces.filter((i) => i.dr && i.ideal && i.nbrs && i.ideal.rid !== i.dr.rid).forEach((i) => {
    log(`💡 ${device.name} ${i.ifName}: 優先度だけ見れば ${i.ideal.name} が DR ですが、今の DR(${i.dr.name})は交代しません。DR の ${i.dr.name} で clear ip ospf process を打つと、選び直しになります`);
  });
}

function iosOspfIfLines(cfg, device) {
  const o = cfg.ospf || {};
  const L = [];
  if (o.type) L.push(` ip ospf network ${o.type}`);
  if (o.hello) L.push(` ip ospf hello-interval ${o.hello}`);
  if (o.dead) L.push(` ip ospf dead-interval ${o.dead}`);
  if (Number.isInteger(o.priority)) L.push(` ip ospf priority ${o.priority}`);
  if (o.area !== undefined && device.ospf) L.push(` ip ospf ${device.ospf.pid} area ${o.area}`);
  if (o.cost) L.push(` ip ospf cost ${o.cost}`);
  return L;
}

// clear ip ospf process
async function clearOspf(c) {
  const { device } = c;
  if (!device.ospf) return iosNoOspf(c);
  c.st.pending = {
    text: 'Reset ALL OSPF processes? [no]: ',
    run: async (v) => {
      if (!/^y/i.test(v)) return;
      const N = window.NetLogic;
      const before = N.ospfInfo(state.devices, state.connections, device.id);
      N.restartOspf(state.devices, state.connections, device.id);
      const after = N.ospfInfo(state.devices, state.connections, device.id);
      const lines = [];
      before.neighbors.filter((n) => n.full).forEach((n) => lines.push(`%OSPF-5-ADJCHG: Process ${device.ospf.pid}, Nbr ${n.rid} on ${fullIfName(n.ifName)} from FULL to DOWN, Neighbor Down: Interface down or detached`));
      after.neighbors.filter((n) => n.full).forEach((n) => lines.push(`%OSPF-5-ADJCHG: Process ${device.ospf.pid}, Nbr ${n.rid} on ${fullIfName(n.ifName)} from LOADING to FULL, Loading Done`));
      if (lines.length) iosMsg(device, ...lines);
      const moved = after.interfaces.filter((i) => i.dr).flatMap((i) => {
        const old = before.interfaces.find((x) => x.ifName === i.ifName);
        return old && old.dr && old.dr.rid !== i.dr.rid ? [`${i.ifName} の DR が ${old.dr.name} → ${i.dr.name}`] : [];
      });
      log(`🔄 ${device.name}: OSPF を起動し直しました。${moved.length ? `いない間に BDR が繰り上がり、${moved.join('、')} に交代` : 'DR の交代はありません'}`);
      iosApplied();
      ospfDrHint(device);
    },
  };
  return null;
}

// ---- 設定パネル ----

function renderOspfSummary(device) {
  let html = '<h4>OSPF</h4>';
  if (!device.ospf) {
    return `${html}<p class="cfg-note">未設定。CLI で <code>router ospf 1</code> → <code>network 192.168.1.0 0.0.0.255 area 0</code> のように設定します。</p>`;
  }
  const o = device.ospf;
  const info = window.NetLogic.ospfInfo(state.devices, state.connections, device.id);
  html += `<p class="cfg-note">router ospf ${o.pid} / ルーターID ${escapeHtml(info.routerId)}${o.routerId ? '' : '(自動)'} / コストの基準 ${o.refBw} Mbps</p>`;
  html += '<ul class="ospf-list">';
  o.networks.forEach((n) => { html += `<li>network ${escapeHtml(n.network)} ${escapeHtml(n.wildcard)} area ${escapeHtml(n.area)}</li>`; });
  html += '</ul>';
  if (info.interfaces.length) {
    html += '<table class="cfg-table ospf-if"><thead><tr><th>ポート</th><th title="小さいほど通りたい道。空欄は自動">コスト</th><th title="大きいほど DR になりやすい。0 はならない">優先度</th><th>役割</th></tr></thead><tbody>';
    info.interfaces.forEach((i) => {
      html += `<tr data-if="${escapeHtml(i.ifName)}">
        <td>${escapeHtml(i.ifName)}</td>
        <td><input class="ospf-num" data-key="cost" type="number" min="1" max="65535" value="${i.costSet ? i.cost : ''}" placeholder="${i.cost}"></td>
        <td><input class="ospf-num" data-key="priority" type="number" min="0" max="255" value="${i.prio}"></td>
        <td>${i.passive ? 'passive' : { DOWN: 'down', P2P: '1対1' }[i.role] || i.role}</td>
      </tr>`;
    });
    html += '</tbody></table>';
    if (info.interfaces.some((i) => i.dr && i.nbrs)) html += '<button id="ospf-restart" class="add-btn" title="clear ip ospf process">OSPF を起動し直す(DR を選び直す)</button>';
  }
  html += info.neighbors.length
    ? `<p class="cfg-note">ネイバー: ${info.neighbors.map((n) => `${escapeHtml(n.name)}(${n.rid}, ${n.ifName}, ${ospfNbrState(n)})`).join('、')}</p>`
    : '<p class="cfg-note">ネイバー: なし</p>';
  info.issues.forEach((t) => { html += `<p class="cfg-note warn">⚠ ${escapeHtml(t)}</p>`; });
  return html;
}

function bindOspf(device) {
  configContentEl.querySelectorAll('.ospf-num').forEach((el) => el.addEventListener('change', () => {
    const name = el.closest('tr').dataset.if;
    const hit = window.NetLogic.l3Configs(device).find((x) => x.name === name);
    if (!hit) return;
    const d = OSPF_IF_NUM[el.dataset.key];
    const text = el.value.trim();
    const n = text === '' ? undefined : Math.min(d.max, Math.max(d.min, Math.round(Number(text)) || d.min));
    ospfIfPut(hit.cfg, el.dataset.key, el.dataset.key === 'priority' && n === 1 ? undefined : n);
    iosLog(device, `interface ${fullIfName(name)} ; ${n === undefined ? `no ip ospf ${el.dataset.key}` : `ip ospf ${el.dataset.key} ${n}`}`);
    render();
    renderConfigPanel();
    autoSave();
    if (el.dataset.key === 'priority') ospfDrHint(device);
  }));
  const btn = document.getElementById('ospf-restart');
  if (btn) {
    btn.addEventListener('click', () => {
      iosLog(device, 'clear ip ospf process');
      window.NetLogic.restartOspf(state.devices, state.connections, device.id);
      log(`🔄 ${device.name}: OSPF を起動し直しました。いない間に、BDR が DR に繰り上がります`);
      render();
      renderConfigPanel();
      autoSave();
    });
  }
}

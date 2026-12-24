// STP の守りの設定(コマンドと設定パネル)と、止まった・戻ったのメッセージ。判定は js/stpguard.js

const STP_INC_NAMES = { root: 'ルートガード', loop: 'ループガード' };

function stpStopText(view) {
  return view.incons ? `${STP_INC_NAMES[view.incons]}が停止中` : 'ブロック中';
}

// ---- メッセージ ----

const stpIncLast = new WeakMap(); // device -> Map("ポート|VLAN" -> 'root' | 'loop')

function notifyStpGuard() {
  const N = window.NetLogic;
  state.devices.filter((d) => d.type === 'switch').forEach((d) => {
    const list = N.stpInconsistent(state.devices, state.connections, d.id);
    const last = stpIncLast.get(d);
    const next = new Map(list.map((x) => [`${x.name}|${x.vlan}`, x.kind]));
    stpIncLast.set(d, next);
    if (!last) return; // 読み込んだ直後は、変化ではない
    const said = new Map();
    const say = (name, vlan, kind, on) => {
      iosMsg(d, `%SPANTREE-2-${kind.toUpperCase()}GUARD_${on ? 'BLOCK' : 'UNBLOCK'}: ${kind === 'root' ? 'Root' : 'Loop'} guard ${on ? 'blocking' : 'unblocking'} port ${stpFullName(name)} on VLAN${String(vlan).padStart(4, '0')}.`);
      const key = `${name}|${kind}|${on}`;
      if (!said.has(key)) said.set(key, []);
      said.get(key).push(vlan);
    };
    next.forEach((kind, k) => {
      if (last.get(k) !== kind) say(...k.split('|'), kind, true);
    });
    last.forEach((kind, k) => {
      if (!next.has(k)) say(...k.split('|'), kind, false);
    });
    said.forEach((vlans, key) => {
      const [name, kind, on] = key.split('|');
      const at = `${d.name} ${name}(VLAN ${vlans.join(',')})`;
      if (on === 'false') log(`🛡 ${at}: ${STP_INC_NAMES[kind]}の停止が解けました(止まっていた理由が無くなると、自動で戻ります)`);
      else if (kind === 'root') log(`🛡 ${at}: 先のスイッチから、今より強い BPDU が来たので、ルートガードが止めました。来なくなれば自動で戻ります`);
      else log(`🛡 ${at}: 来るはずの BPDU が来ないので、ループガードが止めました。また来るようになれば自動で戻ります`);
    });
  });
}

function stpFullName(name) {
  return /^Po\d/.test(name) ? name.replace(/^Po/, 'Port-channel') : fullIfName(name);
}

// ---- 設定パネル ----

const STP_ROLES = { Root: 'ルートポート', Desg: '指定ポート', Altn: '控え(ブロック)', Back: '控え(ブロック)' };
const STP_GUARD_CHOICES = [['', 'なし'], ['edge', 'PC 用(PortFast + BPDU ガード)'], ['root', 'ルートガード'], ['loop', 'ループガード']];

// このポートに直接書いてある守り。画面の選択肢に無い組み合わせは 'other'
function stpGuardChoice(p) {
  const s = p.stp || {};
  const guard = s.guard || '';
  const extra = s.portfastTrunk || s.portfastOff || s.bpduguardOff || s.bpdufilter;
  if (!guard && !extra && !s.portfast && !s.bpduguard) return '';
  if (!guard && !extra && s.portfast && s.bpduguard) return 'edge';
  if (!extra && !s.portfast && !s.bpduguard && (guard === 'root' || guard === 'loop')) return guard;
  return 'other';
}

function stpGuardTargets(device) {
  const pos = (device.portChannels || []).filter((po) => !po.routed).map((po) => ({ id: `po${po.id}`, name: `Po${po.id}`, cfg: po }));
  const ports = device.ports.filter((p) => !p.routed && !p.channel && (findConnectionByPort(device.id, p.id) || stpGuardChoice(p))).map((p) => ({ id: p.id, name: p.name, cfg: p }));
  return [...ports, ...pos];
}

const STP_DEFAULTS = [
  ['portfastDefault', 'アクセスポートは、全部 PortFast にする', 'spanning-tree portfast default'],
  ['bpduguardDefault', 'PortFast のポートは、全部 BPDU ガードで守る', 'spanning-tree portfast bpduguard default'],
  ['loopguardDefault', 'ループガードを、全部のポートで使う', 'spanning-tree loopguard default'],
];

function renderStpGuard(device) {
  const N = window.NetLogic;
  let html = '<h4>STP の守り</h4>';
  STP_DEFAULTS.forEach(([key, text]) => {
    html += `<label class="checkbox-label"><input type="checkbox" class="sg-default" data-key="${key}"${device.stp[key] ? ' checked' : ''}> ${text}</label>`;
  });
  const list = stpGuardTargets(device);
  if (!list.length) return `${html}<p class="cfg-note">ポートに何かつなぐと、ここで守り方を選べます。</p>`;
  const info = N.stpInfo(state.devices, state.connections, device.id);
  html += '<table class="cfg-table stpguard-table"><tr><th>ポート</th><th>今の役割</th><th>守り</th></tr>';
  list.forEach((t) => {
    const seen = info.flatMap((v) => v.ports.filter((p) => p.id === t.id).map((p) => ({ vlan: v.vlan, ...p })));
    const inc = seen.find((p) => p.incons);
    const roles = [...new Set(seen.map((p) => (p.edge ? '端末用' : STP_ROLES[p.role])))].join(' / ');
    const now = t.cfg.errdis ? '<span class="stp-blk-text">err-disabled</span>' : inc ? `<span class="stp-blk-text">${STP_INC_NAMES[inc.incons]}が停止中</span>` : roles || '-';
    const cur = stpGuardChoice(t.cfg);
    const opts = [...STP_GUARD_CHOICES, ...(cur === 'other' ? [['other', 'CLI の設定']] : [])];
    html += `<tr data-id="${t.id}"><td>${t.name}</td><td>${now}</td><td><select class="sg-port">${opts.map(([v, text]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${text}</option>`).join('')}</select></td></tr>`;
  });
  html += '</table>';
  html += '<p class="cfg-note">ルートガードは「先のスイッチをルートブリッジにさせない」ポートに、ループガードは「控え」やルートポートに付けます。PC のポートは PortFast + BPDU ガードです。</p>';
  return html;
}

function bindStpGuard(device, refresh) {
  configContentEl.querySelectorAll('.sg-default').forEach((el) => {
    el.addEventListener('change', () => {
      const cmd = STP_DEFAULTS.find(([key]) => key === el.dataset.key)[2];
      if (el.checked) device.stp[el.dataset.key] = true;
      else delete device.stp[el.dataset.key];
      iosLog(device, `${el.checked ? '' : 'no '}${cmd}`);
      refresh();
    });
  });
  configContentEl.querySelectorAll('.stpguard-table tr[data-id]').forEach((tr) => {
    tr.querySelector('.sg-port').addEventListener('change', (e) => {
      const t = stpGuardTargets(device).find((x) => x.id === tr.dataset.id);
      const v = e.target.value;
      if (!t || v === 'other') return;
      const old = iosStpGuardPortLines(t.cfg.stp || {}).map((l) => `no ${l.trim().replace(/ (enable|disable|root|loop|none|trunk)$/, '')}`);
      const s = stpPortObj(t.cfg);
      ['portfastTrunk', 'portfastOff', 'bpduguardOff', 'bpdufilter', 'guard'].forEach((k) => delete s[k]);
      s.portfast = v === 'edge';
      s.bpduguard = v === 'edge';
      if (v === 'root' || v === 'loop') s.guard = v;
      iosLog(device, `interface ${t.name}`, ...old, ...iosStpGuardPortLines(s).map((l) => l.trim()));
      refresh();
    });
  });
}

// ---- IOS: 設定 ----

// interface のコマンド: (no) spanning-tree guard / bpdufilter。portfast edge は新しい IOS の書き方で、意味は同じ
function iosStpGuardIfKeys(k) {
  const on = k['spanning-tree'].k;
  const off = k.no.k['spanning-tree'].k;
  on.portfast.k.edge = { h: 'PC 用(新しい IOS の書き方。portfast と同じ)', run: (c) => ifPortfast(c, true), k: { trunk: { h: 'トランクでも使う', run: (c) => ifPortfast(c, 'trunk') } } };
  on.guard = {
    h: 'ルートガード・ループガード',
    k: {
      root: { h: 'ルートガード(先のスイッチをルートブリッジにさせない)', run: (c) => ifStpGuard(c, 'root') },
      loop: { h: 'ループガード(BPDU が急に来なくなったら止める)', run: (c) => ifStpGuard(c, 'loop') },
      none: { h: 'このポートではどちらも使わない', run: (c) => ifStpGuard(c, 'none') },
    },
  };
  on.bpdufilter = {
    h: 'BPDU フィルター(BPDU を送らず、受けても捨てる。ループに気づけなくなる)',
    k: { enable: { h: '有効にする', run: (c) => ifBpduFilter(c, 'enable') }, disable: { h: 'このポートでは使わない', run: (c) => ifBpduFilter(c, 'disable') } },
  };
  off.guard = { h: 'ルートガード・ループガードをやめる', run: (c) => ifStpGuard(c, null) };
  off.bpdufilter = { h: 'BPDU フィルターをやめる', run: (c) => ifBpduFilter(c, null) };
}

// 設定モードのコマンド: (no) spanning-tree portfast [bpduguard|bpdufilter] default / loopguard default
function iosStpGuardKeys(k) {
  const tree = (on) => {
    const leaf = (h, key) => ({ h, run: (c) => cfgStpDefault(c, key, on) });
    const k2 = {
      default: leaf('アクセスポートを全部 PortFast にする', 'portfastDefault'),
      bpduguard: { h: 'BPDU ガード', k: { default: leaf('PortFast のポートを全部 BPDU ガードで守る', 'bpduguardDefault') } },
      bpdufilter: { h: 'BPDU フィルター', k: { default: leaf('PortFast のポートから BPDU を送らない(受けたら自動でやめる)', 'bpdufilterDefault') } },
    };
    return {
      portfast: { h: 'PortFast の既定', k: { ...k2, edge: { h: '新しい IOS の書き方(意味は同じ)', k: k2 } } },
      loopguard: { h: 'ループガードの既定', k: { default: leaf('ループガードを全部のポートで使う', 'loopguardDefault') } },
    };
  };
  Object.assign(k['spanning-tree'].k, tree(true));
  Object.assign(k.no.k['spanning-tree'].k, tree(false));
}

async function ifStpGuard(c, kind) {
  if (c.rest.length) return iosBad(c, 0);
  const ports = iosCurPorts(c);
  const lines = [];
  ports.forEach((p) => {
    const s = stpPortObj(p);
    const old = s.guard;
    if (kind) s.guard = kind;
    else delete s.guard;
    const name = p.name ? fullIfName(p.name) : `Port-channel${p.id}`;
    if (kind === 'root' && old !== 'root') lines.push(`%SPANTREE-2-ROOTGUARD_CONFIG_CHANGE: Root guard enabled on port ${name}.`);
    if (old === 'root' && kind !== 'root') lines.push(`%SPANTREE-2-ROOTGUARD_CONFIG_CHANGE: Root guard disabled on port ${name}.`);
  });
  iosMsg(c.device, ...lines);
  iosApplied();
  // ルートブリッジへ向かう側に付けると、自分から本線を切ることになる
  const N = window.NetLogic;
  const cut = kind === 'root' && N.stpInconsistent(state.devices, state.connections, c.device.id).some((x) => ports.some((p) => p.name === x.name || `Po${p.id}` === x.name));
  if (cut) log(`💡 ${c.device.name}: 付けたとたんに止まったポートがあります。先にいるのが正しいルートブリッジなら、付ける場所が逆です。先のスイッチがルートになってはいけない場合は、守りが効いています`);
  return undefined;
}

async function ifBpduFilter(c, mode) {
  if (c.rest.length) return iosBad(c, 0);
  const ports = iosCurPorts(c);
  ports.forEach((p) => {
    const s = stpPortObj(p);
    if (mode) s.bpdufilter = mode;
    else delete s.bpdufilter;
  });
  iosApplied();
  if (mode === 'enable') log(`💡 ${c.device.name}: BPDU フィルターを入れたポートは、STP が無いのと同じです。先でループしても気づけず、BPDU ガードも働きません`);
  return undefined;
}

async function cfgStpDefault(c, key, on) {
  if (c.rest.length) return iosBad(c, 0);
  if (on) c.device.stp[key] = true;
  else delete c.device.stp[key];
  iosApplied();
  if (on && key === 'portfastDefault') {
    await iosOut(
      c.device,
      '%Warning: this command enables portfast by default on all interfaces. You',
      ' should now disable portfast explicitly on switched ports leading to hubs,',
      ' switches and bridges as they may create temporary bridging loops.',
    );
  }
  return undefined;
}

// running-config
function iosStpGuardPortLines(s) {
  const L = [];
  if (s.portfastOff) L.push(' spanning-tree portfast disable');
  else if (s.portfast) L.push(` spanning-tree portfast${s.portfastTrunk ? ' trunk' : ''}`);
  if (s.bpdufilter) L.push(` spanning-tree bpdufilter ${s.bpdufilter}`);
  if (s.bpduguardOff) L.push(' spanning-tree bpduguard disable');
  else if (s.bpduguard) L.push(' spanning-tree bpduguard enable');
  if (s.guard) L.push(` spanning-tree guard ${s.guard}`);
  return L;
}

function iosStpGuardGlobalLines(device) {
  const s = device.stp;
  return [
    s.loopguardDefault && 'spanning-tree loopguard default',
    s.portfastDefault && 'spanning-tree portfast default',
    s.bpduguardDefault && 'spanning-tree portfast bpduguard default',
    s.bpdufilterDefault && 'spanning-tree portfast bpdufilter default',
  ].filter(Boolean);
}

// ---- IOS: show ----

function iosStpGuardShowKeys(k) {
  k.inconsistentports = { h: 'ルートガード・ループガードで止まっているポート', run: showStpInconsistent };
  k.blockedports = { h: 'ブロック中のポートの一覧', run: showStpBlocked };
  k.summary = { h: '既定の設定と、状態ごとのポートの数', run: showStpSummary };
  k.root = { h: 'VLAN ごとのルートブリッジ', run: showStpRoot };
  k.interface = { h: 'ポート1つの状態', arg: '<インターフェース名> [detail]', run: showStpInterface };
}

const stpVlanName = (vlan) => `VLAN${String(vlan).padStart(4, '0')}`;

function stpInfoNow(device) {
  return window.NetLogic.stpInfo(state.devices, state.connections, device.id);
}

async function showStpInconsistent(c) {
  if (c.rest.length) return iosBad(c, 0);
  const list = window.NetLogic.stpInconsistent(state.devices, state.connections, c.device.id);
  return iosOut(
    c.device, '',
    'Name                 Interface                Inconsistency',
    '-------------------- ------------------------ ------------------',
    ...list.map((x) => `${stpVlanName(x.vlan).padEnd(21)}${stpFullName(x.name).padEnd(25)}${x.kind === 'root' ? 'Root' : 'Loop'} Inconsistent`),
    '', `Number of inconsistent ports (segments) in the system : ${list.length}`, '',
  );
}

async function showStpBlocked(c) {
  if (c.rest.length) return iosBad(c, 0);
  const list = stpInfoNow(c.device).map((v) => [v.vlan, v.ports.filter((p) => p.state !== 'FWD').map((p) => p.name)]).filter(([, names]) => names.length);
  return iosOut(
    c.device, '',
    'Name                 Blocked Interfaces List',
    '-------------------- ------------------------------------',
    ...list.map(([vlan, names]) => `${stpVlanName(vlan).padEnd(21)}${names.join(', ')}`),
    '', `Number of blocked ports (segments) in the system : ${list.reduce((n, [, names]) => n + names.length, 0)}`, '',
  );
}

async function showStpSummary(c) {
  if (c.rest.length) return iosBad(c, 0);
  const s = c.device.stp;
  const info = stpInfoNow(c.device).filter((v) => v.enabled);
  const word = (v) => (v ? 'enabled' : 'disabled');
  const row = (name, ports) => {
    const fwd = ports.filter((p) => p.state === 'FWD').length;
    return name.padEnd(22) + [ports.length - fwd, 0, 0, fwd, ports.length].map((n, i) => String(n).padStart([9, 10, 9, 11, 11][i])).join('');
  };
  const line = '---------------------- -------- --------- -------- ---------- ----------';
  return iosOut(
    c.device,
    `Switch is in ${s.mode} mode`,
    `Root bridge for: ${info.filter((v) => v.isRoot).map((v) => stpVlanName(v.vlan)).join(', ') || 'none'}`,
    'Extended system ID           is enabled',
    `Portfast Default             is ${word(s.portfastDefault)}`,
    `PortFast BPDU Guard Default  is ${word(s.bpduguardDefault)}`,
    `Portfast BPDU Filter Default is ${word(s.bpdufilterDefault)}`,
    `Loopguard Default            is ${word(s.loopguardDefault)}`,
    'EtherChannel misconfig guard is enabled',
    'Configured Pathcost method used is short', '',
    'Name                   Blocking Listening Learning Forwarding STP Active', line,
    ...info.map((v) => row(stpVlanName(v.vlan), v.ports)), line,
    row(`${info.length} vlan${info.length === 1 ? '' : 's'}`, info.flatMap((v) => v.ports)), '',
  );
}

async function showStpRoot(c) {
  if (c.rest.length) return iosBad(c, 0);
  return iosOut(
    c.device, '',
    '                                        Root    Hello Max Fwd',
    'Vlan                   Root ID          Cost    Time  Age Dly  Root Port',
    '---------------- -------------------- --------- ----- --- ---  ------------',
    ...stpInfoNow(c.device).filter((v) => v.enabled).map((v) => `${stpVlanName(v.vlan).padEnd(17)}${String(v.rootBid.prio).padStart(5)} ${ciscoMac(v.rootBid.mac)}${String(v.cost).padStart(10)}    2   20  15  ${v.rootPort ? v.rootPort.name : ''}`),
    '',
  );
}

async function showStpInterface(c) {
  const { device } = c;
  if (!c.rest.length) return iosOut(device, '% Incomplete command.');
  const words = [...c.rest];
  const last = words[words.length - 1].toLowerCase();
  const detail = words.length > 1 && last.length > 1 && 'detail'.startsWith(last);
  if (detail) words.pop();
  const po = parsePoToken(words.join(''));
  const r = po === null ? parseIfToken(device, words.join('')) : null;
  if (po === null ? !r || r.sub != null : !iosPo(device, po)) return iosBad(c, 0);
  const id = po === null ? r.port.id : `po${po}`;
  const list = stpInfoNow(device).filter((v) => v.enabled).flatMap((v) => v.ports.filter((p) => p.id === id).map((p) => ({ v, p })));
  if (!list.length) return iosOut(device, `no spanning tree info available for ${po === null ? fullIfName(r.port.name) : `Port-channel${po}`}`, '');
  const inc = { root: 'Root', loop: 'Loop' };
  if (!detail) {
    return iosOut(
      device, '',
      'Vlan             Role Sts Cost      Prio.Nbr Type', '---------------- ---- --- --------- -------- --------------------------------',
      ...list.map(({ v, p }) => `${stpVlanName(v.vlan).padEnd(17)}${p.role} ${p.state}${p.incons ? '*' : ' '}${String(p.cost).padEnd(10)}${`${p.prio}.${p.num}`.padEnd(9)}${p.edge ? 'P2p Edge' : 'P2p'}${p.incons ? ` *${p.incons.toUpperCase()}_Inc` : ''}`), '',
    );
  }
  const role = { Root: 'root', Desg: 'designated', Altn: 'alternate', Back: 'backup' };
  const s = device.stp;
  return iosOut(device, ...list.flatMap(({ v, p }) => {
    const cfg = (po === null ? r.port : iosPo(device, po)).stp || {};
    const g = p.guards;
    return [
      ` Port ${p.num} (${stpFullName(p.name)}) of ${stpVlanName(v.vlan)} is ${p.incons ? `broken  (${inc[p.incons]} Inconsistent)` : `${role[p.role]} ${p.state === 'FWD' ? 'forwarding' : 'blocking'}`}`,
      `   Port path cost ${p.cost}, Port priority ${p.prio}, Port Identifier ${p.prio}.${p.num}.`,
      `   Designated root has priority ${v.rootBid.prio}, address ${ciscoMac(v.rootBid.mac)}`,
      `   Designated bridge has priority ${p.desig.bid.prio}, address ${ciscoMac(p.desig.bid.mac)}`,
      `   Designated port id is ${p.desig.prio}.${p.desig.num}, designated path cost ${p.desig.cost}`,
      ...(p.edge ? [`   The port is in the portfast mode${cfg.portfast ? '' : ' by default'}`] : []),
      '   Link type is point-to-point by default',
      ...(g.bpduguard ? [`   Bpdu guard is enabled${cfg.bpduguard ? '' : ' by default'}`] : []),
      ...(g.bpdufilter ? ['   Bpdu filter is enabled'] : s.bpdufilterDefault && p.edge ? ['   Bpdu filter is enabled by default'] : []),
      ...(g.guard ? [`   ${inc[g.guard]} guard is enabled ${cfg.guard ? 'on the port' : 'by default on the port'}`] : []),
      '',
    ];
  }));
}

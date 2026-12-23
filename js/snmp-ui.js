/*
 * snmp-ui.js
 * SNMP の画面まわり: トラップを送る、PC・サーバーのコマンド(snmpget / snmpwalk / snmpset)、IOS のコマンド(ios.js の木に足す)、設定パネル(app.js から呼ぶ)
 * 判定は snmp.js
 */

// ---- 数えるもの・届いたトラップ(保存はしない)----

const snmpRuns = new WeakMap(); // 機器 → { in, bad, denied, get, set, out, hosts: Map(IP → { sent, ok }) }
const snmpBoxes = new WeakMap(); // サーバー → [{ from, name, kind, text }]
const SNMP_BOX_MAX = 100;
let snmpSimJob = null; // 今打ったコマンドで送ったトラップ(シミュレーション用)

function snmpRun(device) {
  if (!snmpRuns.has(device)) snmpRuns.set(device, { in: 0, bad: 0, denied: 0, get: 0, set: 0, out: 0, hosts: new Map() });
  return snmpRuns.get(device);
}

// ---- トラップ ----

function snmpTrapSend(device, kind, text) {
  const { snmp } = device;
  if (!snmp.traps.includes(kind) || !snmp.hosts.length) return;
  const run = snmpRun(device);
  snmp.hosts.forEach((h) => {
    const r = window.NetLogic.snmpTrapProbe(state.devices, state.connections, device, h.ip);
    if (!run.hosts.has(h.ip)) run.hosts.set(h.ip, { sent: 0, ok: null });
    const x = run.hosts.get(h.ip);
    x.sent += 1;
    run.out += 1;
    if (r.ok) {
      const sv = r.p.dev;
      if (!snmpBoxes.has(sv)) snmpBoxes.set(sv, []);
      const box = snmpBoxes.get(sv);
      box.push({ from: r.p.seen || r.p.srcIp, name: device.name, kind, text });
      if (box.length > SNMP_BOX_MAX) box.shift();
      if (getDevice(selectedDeviceId) === sv && !document.getElementById('config-content').contains(document.activeElement)) renderConfigPanel();
    }
    if (x.ok !== r.ok) log(r.ok ? `🔔 ${device.name} のトラップが、${r.p.dev.name}(${h.ip})に届いています` : `🔕 ${device.name} のトラップが、監視サーバー ${h.ip} に届きません — ${r.why}`);
    x.ok = r.ok;
    snmpSimJob = { type: 'snmp', op: 'trap', srcId: device.id, dstIp: h.ip, community: h.community, version: h.version, what: text };
  });
}

// IOS のメッセージから、トラップにするものを拾う(iosMsg から呼ばれる)
function snmpTrapMsgs(device, lines) {
  lines.forEach((line) => {
    const m = /^%LINK-\d-(?:UPDOWN|CHANGED): Interface (\S+), changed state to (up|down|administratively down)/.exec(line);
    if (m) snmpTrapSend(device, m[2] === 'up' ? 'linkup' : 'linkdown', `${m[2] === 'up' ? 'linkUp' : 'linkDown'} ${m[1]}`);
    else if (line.startsWith('%SYS-5-CONFIG_I')) snmpTrapSend(device, 'config', 'ciscoConfigManEvent(設定が変わった)');
  });
}

// ---- 聞く(画面とコマンドで共通。数え、ACL の当たり数を増やし、違うコミュニティ名ならトラップを出す)----

function snmpQuery(from, ip, community, op) {
  const r = window.NetLogic.snmpAsk(state.devices, state.connections, from.id, ip, community);
  if (r.aclKey) aclHitCounts.set(r.aclKey, (aclHitCounts.get(r.aclKey) || 0) + 1);
  if (r.dev && window.NetLogic.isLogDevice(r.dev) && r.dev.snmp.communities.length) {
    const run = snmpRun(r.dev);
    run.in += 1;
    if (r.badName) {
      run.bad += 1;
      snmpTrapSend(r.dev, 'authentication', `authenticationFailure(${r.p.seen} から)`);
    } else if (r.ok) run[op === 'set' ? 'set' : 'get'] += 1;
    else run.denied += 1;
  }
  return r;
}

function snmpMibOf(device) {
  return window.NetLogic.snmpMib(state.devices, state.connections, device, fullIfName);
}

// ---- PC・サーバーのコマンド ----

const SNMP_MODULE = { ifName: 'IF-MIB', ifAlias: 'IF-MIB', ifNumber: 'IF-MIB', ifDescr: 'IF-MIB', ifPhysAddress: 'IF-MIB', ifAdminStatus: 'IF-MIB', ifOperStatus: 'IF-MIB' };

function snmpLabel(x, numeric) {
  if (numeric) return `.${x.oid}`;
  if (x.item === 'sysUpTime') return 'DISMAN-EVENT-MIB::sysUpTimeInstance';
  return `${SNMP_MODULE[x.item] || 'SNMPv2-MIB'}::${x.name}`;
}

function snmpValue(x) {
  return x.type === 'Timeticks' ? `(${x.val}) ${window.NetLogic.snmpTicks(x.val)}` : x.val;
}

const snmpLine = (x, numeric) => `${snmpLabel(x, numeric)} = ${x.type}: ${snmpValue(x)}`;

async function cmdSnmp(device, cmd, args) {
  const N = window.NetLogic;
  const o = { v: '', c: '', numeric: false, rest: [] };
  for (let i = 0; i < args.length; i++) {
    const m = /^-([vc])(.*)$/.exec(args[i]);
    if (m && !o.rest.length) o[m[1]] = m[2] || args[++i] || '';
    else if (/^-On$/.test(args[i])) o.numeric = true;
    else o.rest.push(args[i]);
  }
  const [target, word, type] = o.rest;
  const value = o.rest.slice(3).join(' ').replace(/^"(.*)"$/, '$1');
  const set = cmd === 'snmpset';
  if (!target || !o.c || (cmd !== 'snmpwalk' && !word) || (set && (!type || o.rest.length < 4))) {
    const eg = { snmpwalk: ['<IP> [項目]', '192.168.1.2 system'], snmpget: ['<IP> <項目>', '192.168.1.2 sysName.0'], snmpset: ['<IP> <項目> <型 s=文字 i=数字> <値>', '192.168.1.2 sysLocation.0 s "Tokyo 2F"'] }[cmd];
    return say(device, `使い方: ${cmd} -v 2c -c <コミュニティ名> ${eg[0]}`, `例: ${cmd} -v 2c -c sample-${set ? 'rw' : 'ro'} ${eg[1]}`,
      '項目: system(機器の情報), sysName, sysUpTime, sysLocation, ifDescr(ポートの名前), ifOperStatus(ポートの状態), ifAdminStatus, ifAlias など。-On を付けると OID を数字で出す');
  }
  if (o.v === '3') return say(device, '※ このシミュレーターの SNMP は v1 と v2c だけです(v3 は未対応)');
  if (o.v !== '1' && o.v !== '2c') return say(device, `${cmd}: バージョンを -v 1 か -v 2c で指定してください`);
  const root = word ? N.snmpOid(word) : N.SNMP_ROOTS['mib-2'];
  if (!root) return say(device, `${word}: Unknown Object Identifier (Sub-id not found: (top) -> ${word})`);
  refreshDhcp();
  const t = resolveTarget(device, target);
  if (!t.ok) return say(device, `${cmd}: Unknown host (${target})`);
  if (!N.isValidIp(t.ip)) return say(device, '※ SNMP は IPv4 アドレスで試してください(IPv6 は未対応)');
  markContact(device, t.ip);
  const r = snmpQuery(device, t.ip, o.c, set ? 'set' : 'get');
  const job = { type: 'snmp', srcId: device.id, dstIp: t.ip, community: o.c, version: o.v, op: cmd.slice(4), what: word || 'mib-2(全部)', answer: '' };
  if (!r.ok) {
    if (!simStart([job]) && r.p.path) animatePing(pathToDeviceIds(r.p.path), false);
    log(`❌ ${device.name} → ${t.ip} の SNMP: ${r.why}`);
    return printLines(device, [{ text: `Timeout: No Response from ${t.ip}${set || cmd === 'snmpget' ? '.' : ''}`, delay: 1500 }]);
  }
  if (r.p.path) animatePing(pathToDeviceIds(r.p.path), true);
  const mib = snmpMibOf(r.dev);
  const name = `${snmpLabel(mib.find((x) => x.oid === root) || { item: '', name: word, oid: root }, o.numeric)}`;
  if (set) return snmpSet(device, r, job, mib.find((x) => x.oid === root), name, type, value);
  if (cmd === 'snmpget') {
    const hit = mib.find((x) => x.oid === root);
    const inst = mib.some((x) => root.startsWith(`${N.SNMP_ROOTS[x.item]}.`) || root === N.SNMP_ROOTS[x.item]);
    const text = hit ? snmpLine(hit, o.numeric) : `${word} = No Such ${inst ? 'Instance currently exists' : 'Object available on this agent'} at this OID`;
    simStart([{ ...job, answer: hit ? `${hit.name} = ${snmpValue(hit)}` : 'そんな項目は無い' }]);
    if (!hit && inst) log('💡 snmpget は1つの値だけを聞くので、最後の番号(.0 や、インターフェースの番号)まで書きます。番号が分からないときは snmpwalk で一覧を出します');
    return say(device, text);
  }
  const list = mib.filter((x) => x.oid === root || x.oid.startsWith(`${root}.`));
  simStart([{ ...job, answer: list.length ? `${list[0].name} = ${snmpValue(list[0])}${list.length > 1 ? ` ほか ${list.length - 1} 件` : ''}` : 'そんな項目は無い' }]);
  return say(device, ...(list.length ? list.map((x) => snmpLine(x, o.numeric)) : [`${word} = No Such Object available on this agent at this OID`]));
}

function snmpSet(device, r, job, x, name, type, value) {
  const refuse = (reason, why) => {
    simStart([{ ...job, what: `${job.what} = ${value}`, denied: reason }]);
    log(`❌ ${r.dev.name} は書き換えを断りました — ${why}`);
    return say(device, 'Error in packet.', `Reason: ${reason}`, `Failed object: ${name}`);
  };
  if (r.mode !== 'rw') return refuse('noAccess', `コミュニティ「${job.community}」は読むだけ(RO)です。書き換えられるのは RW のコミュニティだけ`);
  if (!x || !x.set) return refuse('notWritable (That object does not support modification)', 'この項目は、書き換えられない決まりです');
  if (type !== x.set.type) return refuse('wrongType (The set datatype does not match the data type the agent expects)', `値の型は ${x.set.type}(${x.set.type === 's' ? '文字' : '数字'})です`);
  if (x.set.check && !x.set.check(value)) return refuse('wrongValue (The set value is illegal or unsupported in some way)', 'その値は入れられません');
  // 先に返事をしてから設定が変わるので、流れは変える前の構成で見せる
  simStart([{ ...job, what: `${job.what} = ${value}`, answer: `${x.name} = ${value}` }]);
  if (x.set.iface) {
    const { cfg, portId } = x.set.iface;
    const svi = /^vlan(\d+)$/.exec(portId);
    ifShutdown({ device: r.dev, rest: [], st: svi ? { mode: 'svi', sviVlan: cfg.vlan } : { mode: 'if', ports: [cfg.id] } }, value === '2');
  } else {
    x.set.run(value);
    iosApplied();
  }
  log(`✏ ${device.name} が SNMP で ${r.dev.name} の ${x.name} を「${value}」に書き換えました`);
  const now = snmpMibOf(r.dev).find((y) => y.oid === x.oid);
  return say(device, snmpLine(now || x, false));
}

// ---- IOS: コマンドの木 ----

function iosSnmpConfigKeys(k) {
  const node = (no) => ({
    h: no ? 'SNMP の設定を消す(no snmp-server だけなら全部止める)' : 'SNMP(監視サーバーに状態を教える)',
    ...(no ? { run: (c) => (c.rest.length ? iosBad(c, 0) : cfgSnmpOff(c)) } : {}),
    k: {
      community: { h: 'コミュニティ名(聞くときの合言葉)', arg: no ? '<名前>' : '<名前> [ro | rw] [標準 ACL]', run: (c) => cfgSnmpCommunity(c, no) },
      location: { h: '機器の置き場所', arg: no ? '' : '<文字>', run: (c) => cfgSnmpText(c, 'location', no) },
      contact: { h: '管理者の連絡先', arg: no ? '' : '<文字>', run: (c) => cfgSnmpText(c, 'contact', no) },
      host: { h: 'トラップを送る監視サーバー', arg: no ? '<IPアドレス>' : '<IPアドレス> [traps] [version 1 | 2c] <コミュニティ名>', run: (c) => cfgSnmpHost(c, no) },
      enable: {
        h: 'トラップを出す',
        k: {
          traps: {
            h: no ? 'トラップを止める' : 'トラップを出す(種類を書かなければ全部)',
            run: (c) => (c.rest.length ? iosBad(c, 0) : cfgSnmpTraps(c, window.NetLogic.SNMP_TRAPS, no)),
            k: {
              snmp: { h: '基本のトラップ', arg: '[authentication] [linkdown] [linkup]', run: (c) => cfgSnmpTrapWords(c, no) },
              config: { h: '設定が変わったとき', run: (c) => (c.rest.length ? iosBad(c, 0) : cfgSnmpTraps(c, ['config'], no)) },
            },
          },
        },
      },
    },
  });
  k['snmp-server'] = node(false);
  k.no.k['snmp-server'] = node(true);
}

function iosSnmpShowKeys(k) {
  k.snmp = {
    h: 'SNMP の状態と数',
    run: showSnmp,
    k: {
      community: { h: 'コミュニティ名の一覧', run: showSnmpCommunity },
      host: { h: 'トラップの送り先', run: showSnmpHost },
      location: { h: '置き場所', run: (c) => (c.rest.length ? iosBad(c, 0) : iosOut(c.device, c.device.snmp.location)) },
      contact: { h: '連絡先', run: (c) => (c.rest.length ? iosBad(c, 0) : iosOut(c.device, c.device.snmp.contact)) },
    },
  };
}

// ---- IOS: 設定 ----

async function cfgSnmpOff(c) {
  Object.assign(c.device.snmp, { communities: [], location: '', contact: '', hosts: [], traps: [] });
  iosApplied();
}

async function cfgSnmpCommunity(c, no) {
  const { device } = c;
  const { snmp } = device;
  const [name] = c.rest;
  if (!name) return iosOut(device, '% Incomplete command.');
  if (name.length > 64 || /@/.test(name)) return iosBad(c, 0);
  let mode = 'ro';
  let acl = '';
  let i = 1;
  if (!no) {
    if (c.rest[i] !== undefined && /^r[ow]$/i.test(c.rest[i])) mode = c.rest[i++].toLowerCase();
    if (c.rest[i] !== undefined) {
      if (/^\d+$/.test(c.rest[i]) && !(Number(c.rest[i]) >= 1 && Number(c.rest[i]) <= 99) && !(Number(c.rest[i]) >= 1300 && Number(c.rest[i]) <= 1999)) return iosBad(c, i);
      if (!/^[A-Za-z0-9][\w-]*$/.test(c.rest[i])) return iosBad(c, i);
      acl = c.rest[i++];
    }
    if (c.rest.length > i) return iosBad(c, i);
  }
  const at = snmp.communities.findIndex((x) => x.name === name);
  if (no) {
    if (at < 0) return iosOut(device, `%Community string ${name} is not configured`);
    snmp.communities.splice(at, 1);
  } else if (at >= 0) Object.assign(snmp.communities[at], { mode, acl });
  else snmp.communities.push({ name, mode, acl });
  iosApplied();
  if (no) return undefined;
  if (acl && !window.NetLogic.findAcl(device, acl)) log(`💡 ${device.name}: ACL ${acl} はまだ作られていません。中身が無い間は、だれからでも聞けます`);
  else if (mode === 'rw' && !acl) log(`💡 ${device.name}: RW は設定まで書き換えられます。送信元を ACL で絞っておくと安全です`);
  return undefined;
}

async function cfgSnmpText(c, key, no) {
  if (!no && !c.rest.length) return iosOut(c.device, '% Incomplete command.');
  c.device.snmp[key] = no ? '' : c.rest.join(' ');
  iosApplied();
  return undefined;
}

async function cfgSnmpHost(c, no) {
  const { device } = c;
  const { snmp } = device;
  const [ip] = c.rest;
  if (!ip) return iosOut(device, '% Incomplete command.');
  if (!window.NetLogic.isValidIp(ip)) return iosBad(c, 0);
  let i = 1;
  let version = '1';
  if (c.rest[i] && c.rest[i].length > 3 && 'traps'.startsWith(c.rest[i].toLowerCase())) i += 1;
  if (c.rest[i] && c.rest[i].toLowerCase() === 'informs') return iosOut(device, '※ informs(届いたか確かめる方式)は、このシミュレーターでは未対応です。traps を使ってください');
  if (c.rest[i] && c.rest[i].length > 2 && 'version'.startsWith(c.rest[i].toLowerCase())) {
    const v = (c.rest[i + 1] || '').toLowerCase();
    if (!v) return iosOut(device, '% Incomplete command.');
    if (v === '3') return iosOut(device, '※ SNMPv3 は、このシミュレーターでは未対応です');
    if (v !== '1' && v !== '2c') return iosBad(c, i + 1);
    version = v;
    i += 2;
  }
  const community = c.rest[i];
  if (!community && !no) return iosOut(device, '% Incomplete command.');
  if (c.rest.length > i + 1) return iosBad(c, i + 1);
  const had = snmp.hosts.length;
  snmp.hosts = snmp.hosts.filter((h) => h.ip !== ip);
  if (no && snmp.hosts.length === had) return iosOut(device, `%Host ${ip} is not configured`);
  if (!no) snmp.hosts.push({ ip, version, community });
  snmpRun(device).hosts.delete(ip); // 届くかどうかを、もう一度知らせる
  iosApplied();
  if (!no && !snmp.traps.length) log(`💡 ${device.name}: 送り先は決まりましたが、snmp-server enable traps を入れるまで、トラップは1つも出ません`);
  return undefined;
}

async function cfgSnmpTraps(c, kinds, no) {
  const { snmp } = c.device;
  snmp.traps = window.NetLogic.SNMP_TRAPS.filter((x) => (kinds.includes(x) ? !no : snmp.traps.includes(x)));
  iosApplied();
  if (!no && !snmp.hosts.length) log(`💡 ${c.device.name}: トラップの送り先(snmp-server host)がまだありません`);
}

async function cfgSnmpTrapWords(c, no) {
  const base = ['authentication', 'linkdown', 'linkup'];
  const kinds = [];
  for (let i = 0; i < c.rest.length; i++) {
    const hit = base.filter((x) => x.startsWith(c.rest[i].toLowerCase()));
    if (hit.length !== 1) return iosBad(c, i);
    kinds.push(hit[0]);
  }
  return cfgSnmpTraps(c, kinds.length ? kinds : base, no);
}

// ---- IOS: running-config ----

function iosSnmpLines(device) {
  const { snmp } = device;
  const L = [];
  snmp.communities.forEach((x) => L.push(`snmp-server community ${x.name} ${x.mode.toUpperCase()}${x.acl ? ` ${x.acl}` : ''}`));
  if (snmp.location) L.push(`snmp-server location ${snmp.location}`);
  if (snmp.contact) L.push(`snmp-server contact ${snmp.contact}`);
  const base = snmp.traps.filter((x) => x !== 'config');
  if (base.length) L.push(`snmp-server enable traps snmp ${base.join(' ')}`);
  if (snmp.traps.includes('config')) L.push('snmp-server enable traps config');
  snmp.hosts.forEach((h) => L.push(`snmp-server host ${h.ip} ${h.version === '1' ? '' : `version ${h.version} `}${h.community}`));
  if (L.length) L.push('!');
  return L;
}

// ---- IOS: show ----

const snmpActive = (device) => device.snmp.communities.length > 0 || device.snmp.hosts.length > 0;

async function showSnmp(c) {
  if (c.rest.length) return iosBad(c, 0);
  const { device } = c;
  const { snmp } = device;
  if (!snmpActive(device)) return iosOut(device, '%SNMP agent not enabled');
  const run = snmpRun(device);
  await iosOut(
    device,
    ...(snmp.contact ? [`Contact: ${snmp.contact}`] : []),
    ...(snmp.location ? [`Location: ${snmp.location}`] : []),
    `${run.in} SNMP packets input`,
    '    0 Bad SNMP version errors',
    `    ${run.bad} Unknown community name`,
    '    0 Illegal operation for community name supplied',
    `    ${run.get} Get-request PDUs`,
    `    ${run.set} Set-request PDUs`,
    `${run.get + run.set + run.out} SNMP packets output`,
    `    ${run.get + run.set} Response PDUs`,
    `    ${run.out} Trap PDUs`,
    `SNMP logging: ${snmp.hosts.length && snmp.traps.length ? 'enabled' : 'disabled'}`,
    ...snmp.hosts.map((h) => `    Logging to ${h.ip}.162, 0/10, ${(run.hosts.get(h.ip) || { sent: 0 }).sent} sent, 0 dropped.`),
  );
  snmp.hosts.forEach((h) => {
    const r = window.NetLogic.snmpTrapProbe(state.devices, state.connections, device, h.ip);
    if (!r.ok) log(`💡 ${device.name}: ${h.ip} にはトラップが届きません — ${r.why}`);
  });
  if (snmp.hosts.length && !snmp.traps.length) log(`💡 ${device.name}: snmp-server enable traps が無いので、トラップは1つも出ません`);
  if (run.bad) log(`💡 ${device.name}: Unknown community name は、違うコミュニティ名で聞かれた数です(聞いた側は「時間切れ」にしか見えない)`);
  return undefined;
}

async function showSnmpCommunity(c) {
  if (c.rest.length) return iosBad(c, 0);
  const { communities } = c.device.snmp;
  if (!communities.length) return iosOut(c.device, '%SNMP agent not enabled');
  return iosOut(c.device, ...communities.flatMap((x) => ['', `Community name: ${x.name}`, `Community Index: ${x.name}`, `Community SecurityName: ${x.name}`, `storage-type: nonvolatile        active${x.acl ? `  access-list: ${x.acl}` : ''}`]));
}

async function showSnmpHost(c) {
  if (c.rest.length) return iosBad(c, 0);
  return iosOut(c.device, ...c.device.snmp.hosts.flatMap((h) => [`Notification host: ${h.ip}      udp-port: 162   type: trap`, `user: ${h.community}        security model: v${h.version}`, '']));
}

// ---- 設定パネル: ルーター・スイッチ ----

function renderSnmp(device) {
  const N = window.NetLogic;
  const { snmp } = device;
  const inp = (id, v, ph) => `<input id="${id}" value="${escapeHtml(v || '')}" placeholder="${ph}" autocomplete="off">`;
  const com = (mode) => snmp.communities.find((x) => x.mode === mode);
  const host = snmp.hosts[0];
  let html = '<h4>監視(SNMP)</h4>';
  html += '<p class="cfg-note">監視サーバーが、この機器の状態を集めるための入口です。コミュニティ名は合言葉のようなもの(暗号化されずに流れます)。</p>';
  html += `<label>読むだけのコミュニティ名(RO)${inp('sn-ro', (com('ro') || {}).name, '例: sample-ro。空欄 = 使わない')}</label>`;
  html += `<label>書き換えもできるコミュニティ名(RW)${inp('sn-rw', (com('rw') || {}).name, '例: sample-rw。空欄 = 使わない(おすすめ)')}</label>`;
  html += `<label>聞いてよい相手を絞る ACL(標準)${inp('sn-acl', (snmp.communities.find((x) => x.acl) || {}).acl, '例: 10。空欄 = だれでも')}</label>`;
  const more = snmp.communities.filter((x) => x !== com('ro') && x !== com('rw'));
  if (more.length) html += `<p class="cfg-note">ほかのコミュニティ: ${escapeHtml(more.map((x) => `${x.name}(${x.mode.toUpperCase()})`).join(', '))}(CLI で設定)</p>`;
  html += `<label>置き場所(location)${inp('sn-loc', snmp.location, '例: Tokyo-2F')}</label>`;
  html += `<label>トラップの送り先(監視サーバー)${inp('sn-host', host && host.ip, '例: 10.0.0.10。空欄 = 送らない')}</label>`;
  if (snmp.hosts.length > 1) html += `<p class="cfg-note">2台目から: ${escapeHtml(snmp.hosts.slice(1).map((h) => h.ip).join(', '))}(CLI で設定)</p>`;
  if (host) {
    const r = N.snmpTrapProbe(state.devices, state.connections, device, host.ip);
    html += r.ok ? `<p class="port-status"><span class="lamp up"></span>${escapeHtml(r.p.dev.name)} に届きます</p>` : `<p class="port-status warn">⚠ 届きません: ${escapeHtml(r.why)}</p>`;
    if (!snmp.traps.length) html += '<p class="port-status warn">⚠ 知らせる種類を選ぶまで、トラップは出ません</p>';
  }
  html += '<p class="cfg-note">知らせる種類(トラップ):</p>';
  N.SNMP_TRAPS.forEach((x) => {
    html += `<label class="check-label"><input type="checkbox" class="sn-trap" data-kind="${x}"${snmp.traps.includes(x) ? ' checked' : ''}> ${N.SNMP_TRAPS_JA[x]}(${x})</label>`;
  });
  return html;
}

function bindSnmp(device, refresh) {
  const $ = (id) => document.getElementById(id);
  if (!$('sn-ro')) return;
  const N = window.NetLogic;
  const { snmp } = device;
  const on = (id, fn) => $(id).addEventListener('change', (e) => { if (fn(e.target.value.trim(), e.target) !== false) refresh(); });
  const bad = (el, msg) => {
    el.classList.add('invalid');
    log(`⚠ ${msg}`);
    return false;
  };
  const acl = () => (snmp.communities.find((x) => x.acl) || {}).acl || '';
  const line = (x) => `snmp-server community ${x.name} ${x.mode.toUpperCase()}${x.acl ? ` ${x.acl}` : ''}`;
  ['ro', 'rw'].forEach((mode) => on(`sn-${mode}`, (v, el) => {
    if (/[\s@]/.test(v)) return bad(el, 'コミュニティ名に、空白と @ は使えません');
    const old = snmp.communities.find((x) => x.mode === mode);
    if (v && snmp.communities.some((x) => x !== old && x.name === v)) return bad(el, `コミュニティ名「${v}」は、もう使っています`);
    const next = { name: v, mode, acl: old ? old.acl : acl() };
    if (old) iosLog(device, `no snmp-server community ${old.name}`);
    if (old && v) Object.assign(old, next);
    else if (old) snmp.communities.splice(snmp.communities.indexOf(old), 1);
    else if (v) snmp.communities.push(next);
    if (v) iosLog(device, line(next));
    return true;
  }));
  on('sn-acl', (v, el) => {
    const n = Number(v);
    if (v && !(/^\d+$/.test(v) ? (n >= 1 && n <= 99) || (n >= 1300 && n <= 1999) : /^[A-Za-z][\w-]*$/.test(v))) return bad(el, '標準 ACL の番号(1〜99)か名前を入れてください');
    if (!snmp.communities.length) return bad(el, '先にコミュニティ名を入れてください');
    snmp.communities.forEach((x) => { x.acl = v; });
    iosLog(device, ...snmp.communities.map(line));
    if (v && !N.findAcl(device, v)) log(`💡 ${device.name}: ACL ${v} はまだ作られていません。中身が無い間は、だれからでも聞けます`);
    return true;
  });
  on('sn-loc', (v) => {
    snmp.location = v;
    iosLog(device, v ? `snmp-server location ${v}` : 'no snmp-server location');
  });
  on('sn-host', (v, el) => {
    if (v && !N.isValidIp(v)) return bad(el, 'IPアドレスの形式が正しくありません(例: 10.0.0.10)');
    const old = snmp.hosts[0];
    const community = (old && old.community) || (snmp.communities[0] || {}).name || 'sample-ro';
    const version = (old && old.version) || '2c';
    if (old) iosLog(device, `no snmp-server host ${old.ip}`);
    snmp.hosts = [...(v ? [{ ip: v, version, community }] : []), ...snmp.hosts.slice(1).filter((h) => h.ip !== v)];
    if (v) {
      snmpRun(device).hosts.delete(v);
      iosLog(device, `snmp-server host ${v} ${version === '1' ? '' : `version ${version} `}${community}`);
    }
    return true;
  });
  document.querySelectorAll('.sn-trap').forEach((el) => el.addEventListener('change', () => {
    const { kind } = el.dataset;
    snmp.traps = N.SNMP_TRAPS.filter((x) => (x === kind ? el.checked : snmp.traps.includes(x)));
    iosLog(device, `${el.checked ? '' : 'no '}snmp-server enable traps ${kind === 'config' ? 'config' : `snmp ${kind}`}`);
    refresh();
  }));
}

// ---- 設定パネル: サーバー(監視する側)----

function renderSnmpServer(device) {
  if (device.type !== 'server') return '';
  const N = window.NetLogic;
  const { snmpd } = device;
  let html = '<h4>監視サーバー(SNMP)</h4>';
  html += pathCheck(device, 'snmpd.enabled', '監視サービスを動かす(機器の状態を集めて、トラップを受け取る)');
  if (!snmpd.enabled) return html;
  html += `<label>コミュニティ名(機器の設定と同じもの)${pathInput(device, 'snmpd.community', '例: sample-ro', { rerender: true })}</label>`;
  html += `<label>監視する機器の IP(カンマで区切る)<input id="snmpd-targets" value="${escapeHtml(snmpd.targets.join(', '))}" placeholder="例: 192.168.1.1, 192.168.1.2"></label>`;
  if (snmpd.targets.length) {
    html += '<div class="snmp-list">';
    snmpd.targets.forEach((ip) => {
      const r = N.snmpAsk(state.devices, state.connections, device.id, ip, snmpd.community);
      if (!r.ok) {
        html += `<div class="snmp-card bad"><b><span class="lamp down"></span>${escapeHtml(ip)}</b> 応答なし<br><span>${escapeHtml(r.why)}</span></div>`;
        return;
      }
      const ifs = N.snmpIfaces(state.devices, state.connections, r.dev);
      const names = (list) => escapeHtml(list.map((x) => x.name).join(', ') || 'なし');
      html += `<div class="snmp-card"><b><span class="lamp up"></span>${escapeHtml(r.dev.name)}</b> ${escapeHtml(ip)}${r.dev.snmp.location ? ` / ${escapeHtml(r.dev.snmp.location)}` : ''}`
        + `<br><span>up: ${names(ifs.filter((x) => x.oper))}</span><br><span>down: ${names(ifs.filter((x) => x.admin && !x.oper))}</span><br><span>shutdown: ${names(ifs.filter((x) => !x.admin))}</span></div>`;
    });
    html += '</div><button id="snmpd-poll" class="add-btn">今の状態を聞きに行く</button>';
  }
  const box = snmpBoxes.get(device) || [];
  html += '<p class="cfg-note"><b>届いたトラップ</b></p>';
  if (!box.length) return `${html}<p class="cfg-note">まだ届いていません。機器の側で snmp-server host と snmp-server enable traps を設定すると、ここに出ます。</p>`;
  html += '<div class="syslog-box"><table class="cfg-table"><thead><tr><th>送信元</th><th>種類</th><th>内容</th></tr></thead><tbody>';
  box.slice().reverse().forEach((x) => {
    html += `<tr class="sev-${x.kind === 'linkdown' ? 'high' : x.kind === 'authentication' ? 'mid' : 'low'}"><td>${escapeHtml(x.from)}<br>${escapeHtml(x.name)}</td><td>${escapeHtml(x.kind)}</td><td>${escapeHtml(x.text)}<br>${N.SNMP_TRAPS_JA[x.kind]}</td></tr>`;
  });
  return `${html}</tbody></table></div><button id="snmpd-clear" class="add-btn">届いたトラップを消す(${box.length} 件)</button>`;
}

function bindSnmpServer(device) {
  const $ = (id) => document.getElementById(id);
  if ($('snmpd-targets')) $('snmpd-targets').addEventListener('change', (e) => {
    const list = e.target.value.split(/[\s,、]+/).filter(Boolean);
    const bad = list.find((x) => !window.NetLogic.isValidIp(x));
    if (bad) {
      e.target.classList.add('invalid');
      log(`⚠ IPアドレスの形式が正しくありません: ${bad}`);
      return;
    }
    device.snmpd.targets = [...new Set(list)];
    autoSave();
    renderConfigPanel();
  });
  if ($('snmpd-poll')) $('snmpd-poll').addEventListener('click', () => {
    refreshDhcp();
    const { community, targets } = device.snmpd;
    const jobs = targets.map((ip) => {
      const r = snmpQuery(device, ip, community, 'get');
      log(r.ok ? `📊 ${device.name} が ${r.dev.name}(${ip})の状態を集めました` : `❌ ${device.name} → ${ip} の SNMP: ${r.why}`);
      return { type: 'snmp', srcId: device.id, dstIp: ip, community, version: '2c', op: 'walk', what: 'system と interfaces', answer: r.ok ? `${r.dev.name} の名前・動いている時間・ポートの状態` : '', keep: true };
    });
    simStart(jobs);
    renderConfigPanel();
  });
  if ($('snmpd-clear')) $('snmpd-clear').addEventListener('click', () => {
    snmpBoxes.delete(device);
    renderConfigPanel();
  });
}

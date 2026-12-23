/*
 * dot1x-ui.js
 * 802.1X の画面まわり: IOS のコマンド(ios.js の木に足す)、PC のコマンド(console.js から呼ぶ)、設定パネル(app.js から呼ぶ)、認証の結果のお知らせ
 * 判定は dot1x.js
 */

const DOT1X_EVENTS = {
  fail: { cmd: 'fail', label: '認証に失敗したとき' },
  critical: { cmd: 'server dead', label: 'RADIUS から返事が無いとき' },
  guest: { cmd: 'no-response', label: '802.1X を使えない機器' },
};

function dot1xObj(p) {
  p.dot1x = Object.assign(window.NetLogic.newDot1xPort(), p.dot1x);
  return p.dot1x;
}

// 何も設定が残っていなければ、ポートの dot1x ごと消す
function dot1xTidy(p) {
  const d = p.dot1x;
  if (d && d.control === 'force-authorized' && !d.pae && !d.guest && !d.fail && !d.critical) delete p.dot1x;
}

function dot1xInUse(p) {
  return Boolean(p.dot1x && p.dot1x.control !== 'force-authorized');
}

// ---- 認証の結果のお知らせ(refreshDhcp から呼ばれる)----

const dot1xSeen = new Map(); // "機器|ポート" → 前に知らせた状態
const dot1xKnown = new WeakSet(); // 読み込んだばかりの構成では、最初の1回は知らせない

function dot1xLogLines(sw, p, st) {
  const full = p.name;
  const who = `client (${st.mac ? ciscoMac(st.mac) : 'Unknown MAC'}) on Interface ${full}`;
  const dead = st.tries.filter((t) => !t.answered && t.path).map((t) => `%RADIUS-4-RADIUS_DEAD: RADIUS server ${t.ip}:${t.port},${sw.dot1x.servers.find((s) => s.name === t.name).acctPort} is not responding.`);
  const up = [`%AUTHMGR-5-SUCCESS: Authorization succeeded for ${who}`, `%LINEPROTO-5-UPDOWN: Line protocol on Interface ${fullIfName(full)}, changed state to up`];
  if (st.by === 'server') return [...dead, `%DOT1X-5-SUCCESS: Authentication successful for ${who}`, ...up];
  if (st.status === 'auth') return [...dead, `%DOT1X-5-FAIL: Authentication failed for ${who}`, `%AUTHMGR-5-VLANASSIGN: VLAN ${st.vlan} assigned to Interface ${full}`, ...up];
  if (st.code === 'force') return [];
  const vlan = st.code === 'novlan' ? ['%DOT1X_SWITCH-5-ERR_VLAN_NOT_FOUND: Attempt to assign non-existent or shutdown VLAN to 802.1x port ' + full] : [];
  return [...dead, `%DOT1X-5-FAIL: Authentication failed for ${who}`, ...vlan, `%AUTHMGR-5-FAIL: Authorization failed for ${who}`];
}

function notifyDot1x() {
  const N = window.NetLogic;
  state.devices.filter((d) => d.type === 'switch').forEach((sw) => {
    const silent = !dot1xKnown.has(sw);
    dot1xKnown.add(sw);
    sw.ports.forEach((p) => {
      const st = N.dot1xState(p);
      const key = `${sw.id}|${p.id}`;
      const sig = st && st.status !== 'down' ? `${st.status}|${st.by}|${st.vlan}|${st.text}` : '';
      if ((dot1xSeen.get(key) || '') === sig) return;
      dot1xSeen.set(key, sig);
      if (silent || !sig) return;
      getConsole(sw).lines.push(...dot1xLogLines(sw, p, st));
      log(`${st.blocked ? '🔒' : '🔓'} ${sw.name} ${p.name}(${st.host.name}): ${st.blocked ? '802.1X で閉じています — ' : ''}${st.text}`);
    });
  });
}

// ---- IOS: コマンドの木 ----

function iosDot1xConfigKeys(no) {
  return {
    aaa: {
      h: no ? 'AAA の設定を消す' : 'AAA(認証・許可・記録)の設定',
      k: {
        'new-model': { h: no ? 'AAA をやめる(下の設定も消える)' : 'AAA を使えるようにする(ほかの aaa より先に入れる)', run: (c) => cfgAaaNewModel(c, !no) },
        authentication: { h: '認証(だれなのかを確かめる)の方法', k: { dot1x: { h: '802.1X の認証', arg: 'default group radius', run: (c) => cfgAaaList(c, 'method', !no) } } },
        authorization: { h: '許可(何をさせるか)の方法', k: { network: { h: 'RADIUS が指定した VLAN などを使う', arg: 'default group radius', run: (c) => cfgAaaList(c, 'authz', !no) } } },
      },
    },
    radius: { h: 'RADIUS の設定', k: { server: { h: no ? 'RADIUS サーバーの登録を消す' : 'RADIUS サーバーを登録する/設定する', arg: '<名前>', run: (c) => cfgRadiusServer(c, no) } } },
    dot1x: { h: '802.1X の設定', k: { 'system-auth-control': { h: no ? 'スイッチ全体で 802.1X を止める(全ポート素通し)' : 'スイッチ全体で 802.1X を動かす', run: (c) => cfgDot1xGlobal(c, !no) } } },
  };
}

function iosRadiusTree() {
  return {
    k: {
      address: { h: 'サーバーのアドレス', k: { ipv4: { h: 'IPv4', arg: '<IPアドレス> [auth-port 1812] [acct-port 1813]', run: radiusAddress } } },
      key: { h: '共有キー(サーバー側と同じ文字)', arg: '<キー>', run: radiusKey },
      no: {
        h: '設定を取り消す',
        k: {
          address: { h: 'アドレスを消す', k: { ipv4: { h: 'IPv4', arg: '[IPアドレス]', run: (c) => radiusSet(c, { ip: '', authPort: 1645, acctPort: 1646 }) } } },
          key: { h: '共有キーを消す', arg: '[キー]', run: (c) => radiusSet(c, { key: '' }) },
        },
      },
      ...iosCommonConfigKeys(),
    },
  };
}

function iosDot1xIfKeys(no) {
  const control = {
    h: no ? 'いつも開いておく設定(既定)に戻す' : '認証でポートを開け閉めする',
    ...(no ? { arg: '[auto]', run: (c) => ifDot1xControl(c, 'force-authorized') } : {
      k: {
        auto: { h: '認証に成功したら開ける', run: (c) => ifDot1xControl(c, 'auto') },
        'force-authorized': { h: 'いつも開いておく(既定)', run: (c) => ifDot1xControl(c, 'force-authorized') },
        'force-unauthorized': { h: 'いつも閉じておく', run: (c) => ifDot1xControl(c, 'force-unauthorized') },
      },
    }),
  };
  const ev = (key, h, more) => ({ h, arg: no ? '[action authorize vlan N]' : 'action authorize vlan <VLAN番号>', run: (c) => ifDot1xEvent(c, key, no), ...more });
  return {
    authentication: {
      h: '認証の設定',
      k: {
        'port-control': control,
        event: {
          h: '認証できなかったときに入れる VLAN',
          k: {
            fail: ev('fail', '認証に失敗したとき'),
            'no-response': ev('guest', '802.1X に答えない機器(ゲスト VLAN)'),
            server: { h: 'RADIUS サーバー', k: { dead: ev('critical', '返事が無いとき') } },
          },
        },
      },
    },
    dot1x: {
      h: '802.1X の設定',
      k: {
        pae: { h: 'ポートの役', k: { authenticator: { h: no ? '認証する側の役をやめる' : '認証する側(EAPOL を受け付ける)', run: (c) => ifDot1xPae(c, !no) } } },
        'port-control': { ...control, h: `旧書式。authentication port-control と同じ` },
      },
    },
  };
}

function iosDot1xShowKeys() {
  return {
    dot1x: {
      h: '802.1X の状態',
      run: (c) => showDot1x(c, false),
      k: { all: { h: '全ポート', run: (c) => showDot1x(c, true) }, interface: { h: 'ポートごと', arg: '<インターフェース名>', run: showDot1xIf } },
    },
    authentication: { h: '認証の状態', k: { sessions: { h: 'ポートごとの認証の結果', run: showAuthSessions, k: { interface: { h: 'くわしく', arg: '<インターフェース名>', run: showAuthSessionIf } } } } },
    aaa: { h: 'AAA', k: { servers: { h: 'RADIUS サーバーの状態', run: showAaaServers } } },
  };
}

// clear / test / dot1x(特権 EXEC)
function iosDot1xExecKeys(k) {
  k.clear.k.authentication = { h: '認証の結果', k: { sessions: { h: '消して、認証をやり直す', arg: '[interface <名前>]', run: (c) => iosReauth(c, true) } } };
  k.test.k.aaa = { h: 'AAA', k: { group: { h: 'サーバーのグループ', k: { radius: { h: 'RADIUS に、この人を通すか聞いてみる', arg: '<ユーザー名> <パスワード> new-code|legacy', run: iosTestAaa } } } } };
  k.dot1x = { h: '802.1X の操作', k: { 're-authenticate': { h: '認証をやり直す', arg: 'interface <名前>', run: (c) => iosReauth(c, false) } } };
}

// ---- IOS: 設定 ----

async function cfgAaaNewModel(c, on) {
  if (c.rest.length) return iosBad(c, 0);
  c.device.dot1x.aaa = on;
  if (!on) Object.assign(c.device.dot1x, { method: false, authz: false });
  iosApplied();
  return undefined;
}

async function cfgAaaList(c, key, on) {
  const d = c.device.dot1x;
  if (!d.aaa) {
    await iosOut(c.device, "% Invalid input detected at '^' marker.");
    log('💡 aaa authentication / aaa authorization は、先に aaa new-model を入れないと使えません');
    return undefined;
  }
  const r = c.rest.map((x) => x.toLowerCase());
  if (on && r.length < 3) return iosOut(c.device, '% Incomplete command.');
  const want = ['default', 'group', 'radius'];
  const bad = r.findIndex((x, i) => i >= 3 || !want[i].startsWith(x));
  if (bad >= 0) {
    await iosBad(c, bad);
    if (bad < 3) log('💡 このシミュレーターで使える書き方は default group radius だけです');
    return undefined;
  }
  d[key] = on;
  iosApplied();
  return undefined;
}

async function cfgDot1xGlobal(c, on) {
  if (c.rest.length) return iosBad(c, 0);
  c.device.dot1x.enabled = on;
  iosApplied();
  return undefined;
}

async function cfgRadiusServer(c, no) {
  const name = c.rest[0];
  if (!name) return iosOut(c.device, '% Incomplete command.');
  if (c.rest.length > 1) return iosBad(c, 1);
  const list = c.device.dot1x.servers;
  const at = list.findIndex((s) => s.name === name);
  if (no) {
    if (at < 0) return iosOut(c.device, `% radius server ${name} はありません`);
    list.splice(at, 1);
    iosApplied();
    return undefined;
  }
  if (at < 0) {
    list.push({ name, ip: '', authPort: 1645, acctPort: 1646, key: '' });
    iosApplied();
  }
  c.st.mode = 'radius';
  c.st.radius = name;
  return undefined;
}

function radiusSet(c, values) {
  const s = c.device.dot1x.servers.find((x) => x.name === c.st.radius);
  if (!s) return iosOut(c.device, '% この RADIUS サーバーの登録は消されています(exit してやり直してください)');
  Object.assign(s, values);
  iosApplied();
  return Promise.resolve();
}

async function radiusAddress(c) {
  const [ip, ...more] = c.rest;
  if (!ip) return iosOut(c.device, '% Incomplete command.');
  if (!window.NetLogic.isValidIp(ip)) return iosBad(c, 0);
  const v = { ip, authPort: 1645, acctPort: 1646 };
  let given = false;
  for (let i = 0; i < more.length; i += 2) {
    const w = more[i].toLowerCase();
    const key = w.length > 1 && 'auth-port'.startsWith(w) ? 'authPort' : w.length > 1 && 'acct-port'.startsWith(w) ? 'acctPort' : '';
    if (!key) return iosBad(c, i + 1);
    if (more[i + 1] === undefined) return iosOut(c.device, '% Incomplete command.');
    const n = Number(more[i + 1]);
    if (!Number.isInteger(n) || n < 1 || n > 65535) return iosBad(c, i + 2);
    v[key] = n;
    if (key === 'authPort') given = true;
  }
  await radiusSet(c, v);
  if (!given) log('💡 auth-port を書かないと、Cisco の昔からの番号 1645 に送ります。今の RADIUS サーバーは 1812 で待っていることが多いので、auth-port 1812 acct-port 1813 と書くのが確実です');
  return undefined;
}

async function radiusKey(c) {
  const r = c.rest.slice();
  if (r.length > 1 && r[0] === '7') return iosOut(c.device, '(暗号化済みのキー(key 7)は、このシミュレーターでは使えません。そのままの文字で入れてください)');
  if (r.length > 1 && r[0] === '0') r.shift();
  if (!r.length) return iosOut(c.device, '% Incomplete command.');
  return radiusSet(c, { key: r.join(' ') });
}

// 802.1X を入れてよいポートか。だめなら理由を出して false
async function dot1xPortOk(c, ports) {
  const lines = [];
  let tip = '';
  ports.forEach((p) => {
    const full = fullIfName(p.name);
    if (p.channel || /^Port-channel/.test(p.name)) lines.push(`Command rejected: ${full} は EtherChannel なので、802.1X は使えません`);
    else if (p.mode === 'trunk') {
      lines.push(`Command rejected: ${full} is a trunk port.`);
      tip = '💡 802.1X は、PC をつなぐアクセスポートで使います。スイッチどうしのトランクでは使いません';
    } else if (!p.modeSet && p.accessVlan === 1) {
      lines.push(`Command rejected: ${full} is a dynamic port.`);
      tip = '💡 802.1X は、先に switchport mode access でアクセスポートに決めてから使います';
    }
  });
  if (lines.length) await iosOut(c.device, ...lines);
  if (tip) log(tip);
  return !lines.length;
}

async function ifDot1xControl(c, control) {
  const ports = iosCurPorts(c);
  if (control === 'force-authorized') {
    ports.forEach((p) => {
      if (p.dot1x) p.dot1x.control = control;
      dot1xTidy(p);
    });
    iosApplied();
    return;
  }
  if (c.rest.length) {
    await iosBad(c, 0);
    return;
  }
  if (!(await dot1xPortOk(c, ports))) return;
  ports.forEach((p) => { dot1xObj(p).control = control; });
  iosApplied();
  if (!c.device.dot1x.enabled) log(`💡 ${c.device.name} は dot1x system-auth-control がまだ無いので、認証なしで全部通ります(グローバル設定で入れます)`);
}

async function ifDot1xPae(c, on) {
  if (c.rest.length) {
    await iosBad(c, 0);
    return;
  }
  const ports = iosCurPorts(c);
  if (on && !(await dot1xPortOk(c, ports))) return;
  ports.forEach((p) => {
    if (on || p.dot1x) dot1xObj(p).pae = on;
    dot1xTidy(p);
  });
  iosApplied();
}

async function ifDot1xEvent(c, key, no) {
  const ports = iosCurPorts(c);
  if (no) {
    ports.forEach((p) => {
      if (p.dot1x) p.dot1x[key] = null;
      dot1xTidy(p);
    });
    iosApplied();
    return undefined;
  }
  const want = ['action', 'authorize', 'vlan'];
  const r = c.rest.map((x) => x.toLowerCase());
  const bad = r.slice(0, 3).findIndex((x, i) => !want[i].startsWith(x));
  if (bad >= 0) return iosBad(c, bad);
  if (r.length < 4) return iosOut(c.device, '% Incomplete command.');
  const v = Number(r[3]);
  if (!Number.isInteger(v) || v < 1 || v > 4094) return iosBad(c, 3);
  if (r.length > 4) return iosBad(c, 4);
  if (!(await dot1xPortOk(c, ports))) return undefined;
  ports.forEach((p) => { dot1xObj(p)[key] = v; });
  iosApplied();
  if (!c.device.vlans.some((x) => x.id === v)) log(`💡 VLAN ${v} がまだありません。vlan ${v} で作らないと、入れる先が無いのでポートは閉じたままになります`);
  return undefined;
}

// ---- IOS: running-config ----

function iosDot1xGlobalLines(device) {
  const d = device.dot1x;
  const L = [];
  if (d.aaa) L.push('aaa new-model', '!');
  if (d.method) L.push('aaa authentication dot1x default group radius');
  if (d.authz) L.push('aaa authorization network default group radius');
  if (d.method || d.authz) L.push('!');
  if (d.enabled) L.push('dot1x system-auth-control', '!');
  return L;
}

function iosRadiusLines(device) {
  return device.dot1x.servers.flatMap((s) => [
    `radius server ${s.name}`,
    ...(s.ip ? [` address ipv4 ${s.ip} auth-port ${s.authPort} acct-port ${s.acctPort}`] : []),
    ...(s.key ? [` key ${s.key}`] : []),
    '!',
  ]);
}

function iosDot1xPortLines(p) {
  const d = p.dot1x;
  if (!d) return [];
  const L = ['fail', 'critical', 'guest'].filter((k) => d[k]).map((k) => ` authentication event ${DOT1X_EVENTS[k].cmd} action authorize vlan ${d[k]}`);
  if (d.control !== 'force-authorized') L.push(` authentication port-control ${d.control}`);
  if (d.pae) L.push(' dot1x pae authenticator');
  return L;
}

// ---- IOS: 確認・操作 ----

function dot1xList(c) {
  return window.NetLogic.dot1xPorts(state.devices, state.connections, c.device.id);
}

function dot1xIfArg(c, k = 0) {
  const r = parseIfToken(c.device, c.rest.slice(k).join(''));
  return r && r.port;
}

// 設定はあるのに動いていないときの注意
function dot1xOffNote(c, list) {
  return !c.device.dot1x.enabled && list.some((x) => x.cfg.control !== 'force-authorized')
    ? ['', '※ dot1x system-auth-control が無いので、802.1X は動いていません(認証なしで全部通ります)'] : [];
}

function dot1xInfoLines({ port, cfg }) {
  return [
    '', `Dot1x Info for ${fullIfName(port.name)}`, '-----------------------------------',
    `PAE                       = ${cfg.pae ? 'AUTHENTICATOR' : 'NONE'}`,
    'QuietPeriod               = 60', 'ServerTimeout             = 0', 'SuppTimeout               = 30',
    'ReAuthMax                 = 2', 'MaxReq                    = 2', 'TxPeriod                  = 30',
  ];
}

async function showDot1x(c, all) {
  if (c.rest.length) return iosBad(c, 0);
  const list = dot1xList(c);
  return iosOut(
    c.device,
    `Sysauthcontrol              ${c.device.dot1x.enabled ? 'Enabled' : 'Disabled'}`,
    'Dot1x Protocol Version      3',
    ...(all ? list.flatMap(dot1xInfoLines) : []),
    ...dot1xOffNote(c, list),
    ...(all ? ['', '(認証の結果は show authentication sessions で見ます)'] : []),
  );
}

async function showDot1xIf(c) {
  const port = dot1xIfArg(c);
  if (!port) return iosBad(c, 0);
  const x = dot1xList(c).find((y) => y.port === port);
  return iosOut(c.device, ...(x ? dot1xInfoLines(x) : [`(${fullIfName(port.name)} に 802.1X の設定はありません)`]));
}

function sessionId(sw, st) {
  const ip = (window.NetLogic.l3Interfaces(sw)[0] || {}).ip || '0.0.0.0';
  const hex = (n, w) => n.toString(16).toUpperCase().padStart(w, '0');
  return `${ip.split('.').map((x) => hex(Number(x), 2)).join('')}${hex(parseInt((st.mac || '0').replace(/:/g, '').slice(-8), 16), 8)}0001A2B3`;
}

async function showAuthSessions(c) {
  if (c.rest.length) return iosBad(c, 0);
  const list = dot1xList(c);
  const rows = list.filter((x) => x.st && x.st.status !== 'down');
  if (!rows.length) return iosOut(c.device, 'No Auth Manager contexts currently exist', ...dot1xOffNote(c, list));
  return iosOut(
    c.device,
    '', 'Interface  MAC Address     Method   Domain   Status         Session ID',
    ...rows.map(({ port, st }) => `${port.name.padEnd(11)}${(st.mac ? ciscoMac(st.mac) : '(unknown)').padEnd(16)}${(st.by === 'server' || st.tries.length ? 'dot1x' : 'N/A').padEnd(9)}${(st.blocked ? 'UNKNOWN' : 'DATA').padEnd(9)}${(st.blocked ? 'Authz Failed' : 'Authz Success').padEnd(15)}${sessionId(c.device, st)}`),
    '', ...rows.map(({ port, st }) => `※ ${port.name}: ${st.text}`),
  );
}

async function showAuthSessionIf(c) {
  const port = dot1xIfArg(c);
  if (!port) return iosBad(c, 0);
  const list = dot1xList(c);
  const x = list.find((y) => y.port === port);
  if (!x || !x.st || x.st.status === 'down') return iosOut(c.device, `No Auth Manager contexts match supplied criteria`, ...dot1xOffNote(c, list));
  const { st } = x;
  const row = (k, v) => `${k.padStart(21)}:  ${v}`;
  const by = { server: 'Authentication Server', guest: 'Guest Vlan', fail: 'Auth Fail Vlan', critical: 'Critical Auth' }[st.by];
  const ran = st.tries.length > 0;
  return iosOut(
    c.device,
    row('Interface', fullIfName(port.name)),
    row('MAC Address', st.mac ? ciscoMac(st.mac) : 'Unknown'),
    row('IP Address', (window.NetLogic.isValidIp(st.host.ports[0].ip) && !st.blocked && st.host.ports[0].ip) || 'Unknown'),
    ...(st.user ? [row('User-Name', st.user)] : []),
    row('Status', st.blocked ? 'Authz Failed' : 'Authz Success'),
    row('Domain', st.blocked ? 'UNKNOWN' : 'DATA'),
    row('Oper host mode', 'single-host'),
    row('Oper control dir', 'both'),
    ...(by ? [row('Authorized By', by)] : []),
    row('Vlan Policy', st.vlan || 'N/A'),
    row('Session timeout', 'N/A'),
    row('Common Session ID', sessionId(c.device, st)),
    '', 'Runnable methods list:', '       Method   State',
    `       dot1x    ${st.by === 'server' ? 'Authc Success' : ran ? 'Authc Failed' : 'Not run'}`,
    '', `※ ${st.text}`,
  );
}

async function showAaaServers(c) {
  if (c.rest.length) return iosBad(c, 0);
  const { servers } = c.device.dot1x;
  if (!servers.length) return iosOut(c.device, '(radius server が登録されていません)');
  const tries = new Map();
  dot1xList(c).forEach((x) => ((x.st && x.st.tries) || []).forEach((t) => tries.set(t.name, t)));
  return iosOut(c.device, ...servers.flatMap((s, i) => {
    const t = tries.get(s.name);
    const stText = !t ? 'current UP(まだ問い合わせていません)' : t.answered ? 'current UP' : 'current DEAD';
    return [
      ...(i ? [''] : []),
      `RADIUS: id ${i + 1}, priority ${i + 1}, host ${s.ip || '(未設定)'}, auth-port ${s.authPort}, acct-port ${s.acctPort}`,
      `     State: ${stText}`,
      ...(t && !t.answered ? [`     ※ 返事が無い理由: ${t.why}`] : []),
    ];
  }));
}

async function iosTestAaa(c) {
  const [user, pass, how] = c.rest;
  if (!pass) return iosOut(c.device, '% Incomplete command.');
  if (how && !['new-code', 'legacy'].some((x) => x.startsWith(how.toLowerCase()))) return iosBad(c, 2);
  if (!how) return iosOut(c.device, '% Incomplete command.  (最後に new-code か legacy を付けます)');
  if (!c.device.dot1x.servers.length) return iosOut(c.device, '(radius server が登録されていません)');
  await iosOut(c.device, `Attempting authentication test to server-group radius using radius`);
  const { tries, answer } = window.NetLogic.radiusAsk(state.devices, state.connections, c.device, user, pass);
  if (answer) await iosOut(c.device, answer.accept ? 'User was successfully authenticated.' : 'User rejected');
  else await printLines(c.device, [{ text: 'No authoritative response from any server.', delay: 1500 }]);
  tries.filter((t) => t.why).forEach((t) => log(`💡 ${t.name}(${t.ip || 'アドレスなし'}): ${t.why}`));
  return undefined;
}

async function iosReauth(c, optional) {
  let list = dot1xList(c).filter((x) => x.active && x.st && x.st.status !== 'down');
  if (c.rest.length) {
    if (!'interface'.startsWith(c.rest[0].toLowerCase())) return iosBad(c, 0);
    if (c.rest.length < 2) return iosOut(c.device, '% Incomplete command.');
    const port = dot1xIfArg(c, 1);
    if (!port) return iosBad(c, 1);
    list = list.filter((x) => x.port === port);
    if (!list.length) return iosOut(c.device, `(${fullIfName(port.name)} では 802.1X が動いていません)`);
  } else if (!optional) return iosOut(c.device, '% Incomplete command.  (例: dot1x re-authenticate interface f0/1)');
  list.forEach((x) => dot1xSeen.delete(`${c.device.id}|${x.port.id}`)); // 結果が同じでも、もう一度知らせる
  iosApplied();
  const hosts = list.map((x) => x.st.host).filter(isHostDevice);
  if (hosts.length) simStart([{ type: 'dot1x', srcId: hosts[0].id }]);
  return undefined;
}

// ---- PC のコマンド ----

async function cmdNetshLan(device, a) {
  const show = a[1] === 'show' && /^interfaces?$/.test(a[2] || '');
  if (!show && a[1] !== 'reconnect') {
    await say(device, '使い方: netsh lan show interfaces  /  netsh lan reconnect');
    return;
  }
  if (device.conn === 'wifi') {
    await say(device, '', '※ この機器は Wi-Fi を使っています(netsh lan は有線の 802.1X 用。Wi-Fi は netsh wlan show interfaces)');
    return;
  }
  if (!device.dot1x.enabled) {
    await say(device, '', '有線 AutoConfig サービス (dot3svc) が実行されていません。', '', '※ この PC の 802.1X が OFF です。設定パネルの「802.1X 認証」で ON にできます');
    if (!show) simStart([{ type: 'dot1x', srcId: device.id }]);
    return;
  }
  const h = window.NetLogic.dot1xHost(state.devices, state.connections, device.id);
  if (!show) {
    if (h) dot1xSeen.delete(`${h.sw.id}|${h.port.id}`);
    refreshDhcp();
    simStart([{ type: 'dot1x', srcId: device.id }]);
    await say(device, '', `インターフェイス "${adapterName(device)}" の再接続要求は正常に完了しました。`, '(結果は netsh lan show interfaces で見られます)');
    renderDevices();
    return;
  }
  const st = h && h.st;
  const text = !h ? '切断されました' : !st ? '接続されました(スイッチは認証を求めていません)'
    : st.by === 'server' ? '接続されました。ネットワーク認証に成功しました' : st.blocked ? '接続されました。ネットワーク認証に失敗しました' : `接続されました。ネットワーク認証に失敗しました(VLAN ${st.vlan} だけ使えます)`;
  await say(
    device, '', 'システムに 1 インターフェイスがあります:', '',
    `    名前                   : ${adapterName(device)}`,
    `    物理アドレス           : ${dashedMac(device.mac)}`,
    `    状態                   : ${text}`,
    ...(st ? ['', `※ ${st.text}`] : []),
  );
}

// ---- 設定パネル: PC・サーバー ----

function renderDot1xHost(device) {
  let html = '';
  if (device.conn !== 'wifi') {
    html += '<h4>802.1X 認証(有線)</h4>';
    html += pathCheck(device, 'dot1x.enabled', '802.1X を使う(スイッチに聞かれたら名乗る)');
    if (device.dot1x.enabled) {
      html += `<label>ユーザー名${pathInput(device, 'dot1x.user', '例: staff1', { rerender: true, attrs: 'autocomplete="off"' })}</label>`;
      html += `<label>パスワード${pathInput(device, 'dot1x.password', '見本の文字(例: sample-pass1)', { rerender: true, attrs: 'autocomplete="off"' })}</label>`;
    }
    const h = window.NetLogic.dot1xHost(state.devices, state.connections, device.id);
    if (h && h.st) {
      html += h.st.blocked ? `<p class="port-status warn">🔒 ${escapeHtml(h.sw.name)} ${escapeHtml(h.port.name)} が閉じています: ${escapeHtml(h.st.text)}</p>`
        : `<p class="port-status"><span class="lamp up"></span>${escapeHtml(h.st.text)}</p>`;
      html += '<button id="dot1x-again" class="add-btn">認証をやり直す</button>';
    } else if (h && device.dot1x.enabled) html += `<p class="cfg-note">${escapeHtml(h.sw.name)} ${escapeHtml(h.port.name)} は認証を求めていないので、そのまま通ります。</p>`;
    else if (!h && device.dot1x.enabled) html += '<p class="cfg-note">スイッチにつなぐと、認証が始まります。</p>';
  }
  return device.type === 'server' ? html + renderRadius(device) : html;
}

function renderRadius(device) {
  const r = device.radius;
  let html = '<h4>RADIUS サーバー</h4>';
  html += pathCheck(device, 'radius.enabled', 'RADIUS サービスを動かす(802.1X の確認役)');
  if (!r.enabled) return html;
  html += `<label>待ち受けポート(UDP)${pathInput(device, 'radius.port', '1812', { num: true, check: 'radiusport', rerender: true })}</label>`;
  html += '<p class="cfg-note"><b>クライアント</b> = 問い合わせてくるスイッチ。ここに無い相手や、共有キーが違う相手には返事をしません。</p>';
  html += '<table class="cfg-table radius-table"><tr><th>スイッチの IP</th><th>共有キー</th><th></th></tr>';
  r.clients.forEach((c, i) => {
    html += `<tr><td>${pathInput(device, `radius.clients.${i}.ip`, '192.168.1.2', { ip: true, rerender: true })}</td><td>${pathInput(device, `radius.clients.${i}.key`, 'sample-key1', { rerender: true })}</td><td><button class="row-delete radius-del" data-list="clients" data-i="${i}" title="消す">×</button></td></tr>`;
  });
  html += '</table><button class="add-btn radius-add" data-list="clients">+ クライアントを追加</button>';
  html += '<p class="cfg-note"><b>ユーザー</b> = 通してよい人。VLAN を書くと、スイッチにその VLAN へ入れてもらえます(空欄ならポートの設定のまま)。</p>';
  html += '<table class="cfg-table radius-table users"><tr><th>ユーザー名</th><th>パスワード</th><th>VLAN</th><th></th></tr>';
  r.users.forEach((u, i) => {
    html += `<tr><td>${pathInput(device, `radius.users.${i}.name`, 'staff1', { rerender: true })}</td><td>${pathInput(device, `radius.users.${i}.password`, 'sample-pass1', { rerender: true })}</td><td><input class="radius-vlan" data-i="${i}" value="${u.vlan == null ? '' : escapeHtml(u.vlan)}" placeholder="なし" inputmode="numeric"></td><td><button class="row-delete radius-del" data-list="users" data-i="${i}" title="消す">×</button></td></tr>`;
  });
  html += '</table><button class="add-btn radius-add" data-list="users">+ ユーザーを追加</button>';
  html += '<p class="cfg-note">練習用です。本物のパスワードは入れないでください(保存ファイルにそのまま残ります)。</p>';
  return html;
}

function bindDot1xHost(device) {
  const again = document.getElementById('dot1x-again');
  if (again) again.addEventListener('click', () => {
    const h = window.NetLogic.dot1xHost(state.devices, state.connections, device.id);
    if (h) dot1xSeen.delete(`${h.sw.id}|${h.port.id}`);
    afterConfigChange(true);
    simStart([{ type: 'dot1x', srcId: device.id }]);
  });
  configContentEl.querySelectorAll('.radius-add').forEach((el) => el.addEventListener('click', () => {
    device.radius[el.dataset.list].push(el.dataset.list === 'clients' ? { ip: '', key: '' } : { name: '', password: '', vlan: null });
    afterConfigChange(true);
  }));
  configContentEl.querySelectorAll('.radius-del').forEach((el) => el.addEventListener('click', () => {
    device.radius[el.dataset.list].splice(Number(el.dataset.i), 1);
    afterConfigChange(true);
  }));
  configContentEl.querySelectorAll('.radius-vlan').forEach((el) => el.addEventListener('change', () => {
    const t = el.value.trim();
    const v = Number(t);
    if (t && (!Number.isInteger(v) || v < 1 || v > 4094)) {
      el.classList.add('invalid');
      log('⚠ VLAN 番号は 1〜4094 で入力してください(空欄ならポートの設定のまま)');
      return;
    }
    device.radius.users[Number(el.dataset.i)].vlan = t ? v : null;
    afterConfigChange(true);
  }));
}

// ---- 設定パネル: スイッチ ----

function renderDot1xSwitch(device) {
  const N = window.NetLogic;
  const d = device.dot1x;
  let html = '<h4>802.1X 認証</h4>';
  html += '<p class="cfg-note">つないだ人を RADIUS サーバーで確かめてから、ポートを開ける機能。</p>';
  html += `<label class="check-label"><input type="checkbox" id="dot1x-on"${d.enabled ? ' checked' : ''}> スイッチ全体で使う(dot1x system-auth-control)</label>`;
  const ports = N.dot1xPorts(state.devices, state.connections, device.id);
  const used = ports.some((x) => x.cfg.control !== 'force-authorized');
  if (!d.enabled && used) html += '<p class="port-status warn">⚠ 全体が OFF なので、ポートの設定があっても認証なしで全部通ります</p>';
  if (d.enabled && !d.method) html += '<p class="port-status warn">⚠ aaa authentication dot1x default group radius が無いので、確認する方法が決まっていません <button id="dot1x-aaa" class="add-btn">入れる</button></p>';
  if (!d.enabled && !used && !d.servers.length) return html;

  html += `<label class="check-label"><input type="checkbox" id="dot1x-authz"${d.authz ? ' checked' : ''}> RADIUS が指定した VLAN に入れる(aaa authorization network)</label>`;
  html += '<table class="cfg-table radius-table servers"><tr><th>名前</th><th>サーバーの IP</th><th>UDP</th><th>共有キー</th><th></th></tr>';
  d.servers.forEach((s, i) => {
    html += `<tr data-i="${i}"><td>${escapeHtml(s.name)}</td><td><input class="rs-ip" value="${escapeHtml(s.ip)}" placeholder="192.168.1.100"></td><td><input class="rs-port" value="${s.authPort}" inputmode="numeric"></td><td><input class="rs-key" value="${escapeHtml(s.key)}" placeholder="sample-key1"></td><td><button class="row-delete rs-del" title="消す">×</button></td></tr>`;
  });
  html += '</table><button id="rs-add" class="add-btn">+ RADIUS サーバーを追加</button>';

  html += '<div class="psec-list">';
  device.ports.filter((p) => !p.routed && p.mode === 'access' && !p.channel).forEach((p) => {
    const c = Object.assign(N.newDot1xPort(), p.dot1x);
    const on = c.control !== 'force-authorized';
    const st = N.dot1xState(p);
    html += `<div class="psec-row dot1x-row${on ? ' on' : ''}" data-port="${p.id}">
      <label class="psec-name"><input type="checkbox" class="dx-on"${on ? ' checked' : ''}> ${p.name}</label>`;
    if (on) {
      const vl = (key) => `<label>${DOT1X_EVENTS[key].label} <select class="dx-vlan" data-key="${key}"><option value="">閉じたまま</option>${device.vlans.map((v) => v.id).concat(c[key] && !N.switchHasVlan(device, c[key]) ? [c[key]] : []).map((v) => `<option value="${v}"${v === c[key] ? ' selected' : ''}>VLAN ${v}</option>`).join('')}</select></label>`;
      html += `<div class="psec-body">
        <label>開け方 <select class="dx-control"><option value="auto"${c.control === 'auto' ? ' selected' : ''}>auto(認証できたら開ける)</option><option value="force-unauthorized"${c.control === 'force-unauthorized' ? ' selected' : ''}>force-unauthorized(いつも閉じる)</option></select></label>
        ${vl('guest')}${vl('fail')}${vl('critical')}`;
      if (d.enabled && st) html += st.status === 'down' ? '<p class="cfg-note">何もつながっていません</p>' : `<p class="dx-state ${st.blocked ? 'ng' : 'ok'}">${st.blocked ? '🔒 閉' : '🔓 開'} ${escapeHtml(st.host.name)}: ${escapeHtml(st.text)}</p>`;
      html += '</div>';
    }
    html += '</div>';
  });
  return `${html}</div>`;
}

function bindDot1xSwitch(device, refresh) {
  const d = device.dot1x;
  const $ = (id) => document.getElementById(id);
  const onAaa = () => {
    const cmds = [];
    if (!d.aaa) cmds.push('aaa new-model');
    if (!d.method) cmds.push('aaa authentication dot1x default group radius');
    Object.assign(d, { aaa: true, method: true });
    return cmds;
  };
  $('dot1x-on').addEventListener('change', (e) => {
    d.enabled = e.target.checked;
    iosLog(device, ...(d.enabled ? [...onAaa(), 'dot1x system-auth-control'] : ['no dot1x system-auth-control']));
    refresh();
  });
  if ($('dot1x-aaa')) $('dot1x-aaa').addEventListener('click', () => {
    iosLog(device, ...onAaa());
    refresh();
  });
  if (!$('rs-add')) return;
  $('dot1x-authz').addEventListener('change', (e) => {
    d.authz = e.target.checked;
    iosLog(device, ...(d.authz && !d.aaa ? ['aaa new-model'] : []), `${d.authz ? '' : 'no '}aaa authorization network default group radius`);
    if (d.authz) d.aaa = true;
    refresh();
  });
  $('rs-add').addEventListener('click', () => {
    let n = 1;
    while (d.servers.some((s) => s.name === `RAD${n}`)) n += 1;
    d.servers.push({ name: `RAD${n}`, ip: '', authPort: 1812, acctPort: 1813, key: '' });
    iosLog(device, `radius server RAD${n}`);
    refresh();
  });
  configContentEl.querySelectorAll('.radius-table tr[data-i]').forEach((tr) => {
    const s = d.servers[Number(tr.dataset.i)];
    if (!s) return;
    const say1 = (...cmds) => {
      iosLog(device, `radius server ${s.name}`, ...cmds);
      refresh();
    };
    const bad = (el, msg) => {
      el.classList.add('invalid');
      log(`⚠ ${msg}`);
    };
    const addr = () => `address ipv4 ${s.ip} auth-port ${s.authPort} acct-port ${s.acctPort}`;
    tr.querySelector('.rs-ip').addEventListener('change', (e) => {
      const v = e.target.value.trim();
      if (v && !window.NetLogic.isValidIp(v)) return bad(e.target, 'IPアドレスの形式が正しくありません(例: 192.168.1.100)');
      s.ip = v;
      return say1(v ? addr() : 'no address ipv4');
    });
    tr.querySelector('.rs-port').addEventListener('change', (e) => {
      const v = Number(e.target.value.trim());
      if (!Number.isInteger(v) || v < 1 || v > 65535) return bad(e.target, 'ポート番号は 1〜65535 で入力してください(ふつうは 1812)');
      s.authPort = v;
      return say1(addr());
    });
    tr.querySelector('.rs-key').addEventListener('change', (e) => {
      s.key = e.target.value.trim();
      say1(s.key ? `key ${s.key}` : 'no key');
    });
    tr.querySelector('.rs-del').addEventListener('click', () => {
      d.servers.splice(d.servers.indexOf(s), 1);
      iosLog(device, `no radius server ${s.name}`);
      refresh();
    });
  });
  configContentEl.querySelectorAll('.dot1x-row').forEach((row) => {
    const port = device.ports.find((p) => p.id === row.dataset.port);
    const ifCmd = `interface ${port.name}`;
    row.querySelector('.dx-on').addEventListener('change', (e) => {
      if (e.target.checked) {
        Object.assign(dot1xObj(port), { control: 'auto', pae: true });
        port.modeSet = true;
        iosLog(device, ifCmd, 'switchport mode access', 'authentication port-control auto', 'dot1x pae authenticator');
      } else {
        delete port.dot1x;
        iosLog(device, ifCmd, 'no authentication port-control', 'no dot1x pae authenticator');
      }
      refresh();
    });
    const ctl = row.querySelector('.dx-control');
    if (ctl) ctl.addEventListener('change', () => {
      Object.assign(dot1xObj(port), { control: ctl.value, pae: true });
      iosLog(device, ifCmd, `authentication port-control ${ctl.value}`);
      refresh();
    });
    row.querySelectorAll('.dx-vlan').forEach((el) => el.addEventListener('change', () => {
      const { key } = el.dataset;
      dot1xObj(port)[key] = el.value ? Number(el.value) : null;
      iosLog(device, ifCmd, `${el.value ? '' : 'no '}authentication event ${DOT1X_EVENTS[key].cmd}${el.value ? ` action authorize vlan ${el.value}` : ''}`);
      refresh();
    }));
  });
}

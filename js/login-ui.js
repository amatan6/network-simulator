/*
 * login-ui.js
 * ログイン(console / telnet / SSH)の画面まわり: リモートの画面、PC の ssh / telnet、IOS のコマンド(ios.js の木に足す)、設定パネル(app.js から呼ぶ)
 * 判定は login.js
 *
 * リモートの画面: つないだ側のコンソール(cs)の remote に、つないだ先の画面を入れる。
 *   cs.remote = { hostId(窓を出している機器), from, parent(つないだ側の cs), target, ip, proto, user, line(vty の番号), srcIp, monitor, cs }
 *   先の cs は、行(lines)だけをつないだ側と共有する。ルーターからさらに次のルーターへ、とつなげられる
 */

// ---- リモートの画面 ----

// 窓 cs から先につながっている画面を、手前から順に
function remoteChain(cs) {
  const list = [];
  for (let r = cs.remote; r; r = r.cs.remote) list.push(r);
  return list;
}

// この機器の vty に入っている画面(つなぐ途中のものも入れる)
function vtySessions(device) {
  return Object.values(consoleState).flatMap(remoteChain).filter((s) => s.target === device);
}

// 使用中の vty の番号(判定だけのときは、だれも使っていないことにする)
function vtyUsed(device) {
  return quietProbe ? [] : vtySessions(device).map((s) => s.line);
}

const TCP_PORT_OF = { ssh: 22, telnet: 23 };
const PROTO_LABEL = { ssh: 'SSH', telnet: 'telnet' };

/**
 * つないで、ログインの質問を出すところまで
 * @returns { ok, r(tcpFrom の結果) }
 */
function openRemote(from, proto, ip, user) {
  const port = TCP_PORT_OF[proto];
  const r = tcpFrom(state.devices, state.connections, from.id, ip, port);
  if (r.reach && isIosDevice(r.dev)) {
    const { aclKey } = mgmtTcp(r.dev, port, r.seen);
    if (aclKey) aclHitCounts.set(aclKey, (aclHitCounts.get(aclKey) || 0) + 1);
  }
  if (!r.success) {
    simStart([{ type: 'tcp', srcId: from.id, dstIp: ip, port }]);
    log(`❌ ${from.name} → ${ip} に ${PROTO_LABEL[proto]} でつながりません: ${r.message}`);
    return { ok: false, r };
  }
  if (!isIosDevice(r.dev)) return { ok: false, r, other: true };
  const parent = getConsole(from);
  const cs = { lines: parent.lines, history: [], histIdx: 0, busy: false, stop: false, seen: new Set(), ios: newIosState() };
  const s = {
    hostId: parent.session ? parent.session.hostId : from.id, from, parent, target: r.dev, ip, proto, user,
    line: mgmtTcp(r.dev, port, r.seen).line, srcIp: r.seen, monitor: false, cs,
  };
  cs.session = s;
  parent.remote = s;
  return { ok: true, r, s };
}

function closeRemote(s, how) {
  if (s.parent.remote !== s) return;
  s.parent.remote = null;
  const { lines } = s.cs;
  if (isIosDevice(s.from)) lines.push('', `[Connection to ${s.ip} closed by foreign host]`);
  else if (how === 'cut') lines.push('', s.proto === 'ssh' ? 'client_loop: send disconnect: Connection reset' : 'ホストとの接続が切断されました。', '');
  else if (how === 'denied') lines.push('');
  else lines.push('', s.proto === 'ssh' ? `Connection to ${s.ip} closed.` : 'ホストとの接続が切断されました。', '');
  if (vtyNow.get(s.target.id) === s.cs) vtyNow.delete(s.target.id);
  const host = getDevice(s.hostId);
  if (host) paintWindow(host);
}

// つないだ道が切れていないか。切れていたら閉じる。@returns 閉じたら true
function cutDeadRemotes(cs, byCommand) {
  const dead = remoteChain(cs).find((s) => {
    if (getDevice(s.target.id) !== s.target || !getDevice(s.from.id)) return true;
    return !tcpFrom(state.devices, state.connections, s.from.id, s.ip, TCP_PORT_OF[s.proto]).reach;
  });
  if (!dead) return false;
  closeRemote(dead, 'cut');
  log(byCommand
    ? `✂ ${dead.target.name}: 今のコマンドで、自分がつながっている道(${dead.ip})が切れました。遠くの機器でこれをやると、現地に行ってコンソールで直すことになります`
    : `✂ ${dead.from.name} → ${dead.target.name}(${dead.ip})の接続が切れました。道が通じていません`);
  return true;
}

// リモートの画面に打った1行を実行する
async function runRemote(windowDev, raw) {
  const own = ownConsole(windowDev);
  if (consoleTop(windowDev).cs.busy) return;
  if (cutDeadRemotes(own, false)) return;
  const top = consoleTop(windowDev);
  await onConsole(top, () => runIosCommand(top.dev, raw));
  if (own.remote) cutDeadRemotes(own, true);
  paintWindow(windowDev);
  focusConsole(windowDev);
}

// ---- 名前とパスワードを聞く ----

function bannerLines(device) {
  return device.login.banner ? ['', device.login.banner] : [];
}

/**
 * Username: / Password: を聞く(console と telnet で共通)。3回まちがえたら giveUp
 * ok(user, priv, password) / giveUp(why, user, password)
 */
function askLogin(device, cs, line, proto, ok, giveUp) {
  let tries = 0;
  const askUser = () => { cs.ios.pending = { text: 'Username: ', run: async (u) => { askPass(u); } }; };
  const askPass = (user) => {
    cs.ios.pending = {
      text: 'Password: ',
      secret: true,
      run: async (pw) => {
        const a = loginAuth(device, line, proto, user, pw);
        if (a.ok) {
          ok(line.login === 'local' ? user : '', a.priv, pw);
          return;
        }
        tries += 1;
        if (line.login === 'local') cs.lines.push('% Login invalid', '');
        if (tries >= 3) {
          if (line.login === 'line') cs.lines.push('% Bad passwords');
          giveUp(a.why, user, pw);
        } else first();
      },
    };
  };
  const first = () => (line.login === 'local' ? askUser() : askPass(''));
  cs.lines.push('', 'User Access Verification', '');
  first();
}

function loginDone(s, user, priv, password) {
  Object.assign(s.cs.ios, { mode: priv >= 15 ? 'priv' : 'user', priv, user });
  s.user = user;
  log(`🔑 ${s.from.name} → ${s.target.name} に ${PROTO_LABEL[s.proto]} でログインしました(vty ${s.line}${user ? `、ユーザー ${user}` : ''}、権限レベル ${priv})${s.proto === 'telnet' ? '。telnet は、パスワードもコマンドもそのまま流れます' : ''}`);
  loginSim(s, user, password, true, '');
}

function loginSim(s, user, password, ok, why) {
  const mode = s.target.login.vty[s.line].login;
  simStart([{ type: 'tcp', srcId: s.from.id, dstIp: s.ip, port: TCP_PORT_OF[s.proto], login: { proto: s.proto, user, password, ok, why, mode } }]);
}

function loginFailed(s, user, password, why) {
  log(`❌ ${s.from.name} → ${s.target.name}: ログインできません — ${why}`);
  loginSim(s, user, password, false, why);
}

// telnet: つながった後
function startTelnetLogin(s) {
  const line = s.target.login.vty[s.line];
  s.cs.lines.push(...bannerLines(s.target));
  if (line.login === 'none') {
    loginDone(s, '', line.priv, '');
    log(`⚠ ${s.target.name}: vty が no login なので、だれでもパスワードなしで入れます`);
    return;
  }
  if (line.login === 'line' && !line.password) {
    s.cs.lines.push('', 'Password required, but none set');
    closeRemote(s, 'exit');
    log(`❌ ${s.target.name}: vty が login なのに password が決まっていないので、だれも入れません(line vty で password を入れるか、login local にする)`);
    return;
  }
  askLogin(s.target, s.cs, line, 'telnet', (u, priv, pw) => loginDone(s, u, priv, pw), (why, u, pw) => {
    loginFailed(s, u, pw, why);
    closeRemote(s, 'exit');
  });
}

// SSH: つながった後。初めての相手なら、公開鍵の指紋を確かめる(PC だけ)
function startSshLogin(s) {
  const { cs, target } = s;
  const pc = !isIosDevice(s.from);
  let tries = 0;
  const ask = () => {
    cs.ios.pending = {
      text: pc ? `${s.user}@${s.ip}'s password: ` : 'Password: ',
      secret: true,
      run: async (pw) => {
        const a = loginAuth(target, target.login.vty[s.line], 'ssh', s.user, pw);
        if (a.ok) {
          cs.lines.push(...bannerLines(target), '');
          loginDone(s, s.user, a.priv, pw);
          return;
        }
        tries += 1;
        if (tries < 3) {
          if (pc) cs.lines.push('Permission denied, please try again.');
          if (tries === 1) log(`❌ ${s.from.name} → ${target.name}: ログインできません — ${a.why}(実機は、理由を教えてくれません)`);
          ask();
          return;
        }
        cs.lines.push(pc ? `${s.user}@${s.ip}: Permission denied (publickey,keyboard-interactive,password).` : '% Authentication failed.');
        loginFailed(s, s.user, pw, a.why);
        closeRemote(s, 'denied');
      },
    };
  };
  const print = fakeMd5Crypt(`${target.login.rsa.id}`).slice(8);
  const known = s.parent.known || (s.parent.known = {});
  if (!pc || known[s.ip] === print) {
    ask();
    return;
  }
  cs.lines.push(`The authenticity of host '${s.ip} (${s.ip})' can't be established.`, `RSA key fingerprint is SHA256:${print}.`);
  const yes = async (t) => {
    const w = t.toLowerCase();
    if (w === 'yes') {
      known[s.ip] = print;
      cs.lines.push(`Warning: Permanently added '${s.ip}' (RSA) to the list of known hosts.`);
      ask();
    } else if (w === 'no') {
      cs.lines.push('Host key verification failed.');
      closeRemote(s, 'denied');
    } else cs.ios.pending = { text: "Please type 'yes', 'no' or the fingerprint: ", run: yes };
  };
  cs.ios.pending = { text: 'Are you sure you want to continue connecting (yes/no/[fingerprint])? ', run: yes };
  log(`💡 初めてつなぐ相手なので、本物かどうかを聞かれています。yes と打つと、${target.name} の公開鍵を覚えて先に進みます`);
}

// console: 回線に login があれば、画面を開いたときとログアウトしたときに聞く
function consoleLogin(device, cs) {
  const line = device.login && device.login.con;
  if (!line || line.login === 'none') return;
  if (line.login === 'line' && !line.password) {
    cs.lines.push('', 'Password required, but none set');
    const again = async () => { consoleLogin(device, cs); };
    cs.ios.pending = { text: '', run: again };
    log(`❌ ${device.name}: line con 0 が login なのに password が無いので、コンソールから入れません(右の設定パネルの「ログインと SSH」で直せます)`);
    return;
  }
  cs.lines.push(...bannerLines(device));
  askLogin(device, cs, line, 'console', (user, priv) => {
    Object.assign(cs.ios, { mode: priv >= 15 ? 'priv' : 'user', priv, user });
  }, (why) => {
    log(`❌ ${device.name}: コンソールのログインに3回失敗しました — ${why}`);
    consoleLogin(device, cs);
  });
}

// ---- PC の ssh / telnet ----

async function cmdRemote(device, proto, args) {
  const usage = proto === 'ssh' ? ['使い方: ssh <ユーザー名>@<IPアドレス>   または   ssh -l <ユーザー名> <IPアドレス>', '例: ssh admin@192.168.1.1'] : ['使い方: telnet <IPアドレス>', '例: telnet 192.168.1.1'];
  let user = '';
  let target = '';
  let bad = false;
  for (let i = 0; i < args.length; i++) {
    if (proto === 'ssh' && args[i] === '-l') user = args[++i] || '';
    else if (args[i].startsWith('-') || target) bad = true;
    else target = args[i];
  }
  if (proto === 'ssh' && target.includes('@')) {
    user = target.slice(0, target.lastIndexOf('@'));
    target = target.slice(target.lastIndexOf('@') + 1);
  }
  if (bad || !target) return say(device, ...usage);
  refreshDhcp();
  const t = resolveTarget(device, target);
  if (!t.ok) return printLines(device, [{ text: proto === 'ssh' ? `ssh: Could not resolve hostname ${target}: Name or service not known` : `${target} へ接続中...ホストへ接続できませんでした。`, delay: 800 }]);
  if (!window.NetLogic.isValidIp(t.ip)) return say(device, '※ ssh / telnet は IPv4 アドレスで試してください(IPv6 は未対応)');
  markContact(device, t.ip);
  const port = TCP_PORT_OF[proto];
  if (proto === 'telnet') await say(device, `${t.ip} へ接続中...`);
  const { ok, r, other, s } = openRemote(device, proto, t.ip, user || 'user');
  if (other) return say(device, `※ ${t.ip}(${r.dev ? r.dev.name : 'インターネット側'})の TCP/${port} にはつながりましたが、この相手へのログインは未対応です(ルーターとスイッチだけ)`);
  if (!ok) {
    const text = proto === 'ssh' ? `ssh: connect to host ${t.ip} port 22: ${r.reach ? 'Connection refused' : 'Connection timed out'}` : `ホストへ接続できませんでした。 ポート番号: 23: 接続に失敗しました`;
    return printLines(device, [{ text, delay: r.reach ? 400 : 2000 }]);
  }
  if (proto === 'telnet') return startTelnetLogin(s);
  if (window.NetLogic.sshVersion(s.target) === '1.5') {
    log(`❌ ${s.target.name} は SSH バージョン 1 しか使えません(${s.target.login.rsa.bits < 768 ? '鍵が短い' : 'ip ssh version 1'})。今の PC は、バージョン 2 しか使いません`);
    s.cs.lines.push('Protocol major versions differ: 2 vs. 1');
    return closeRemote(s, 'denied');
  }
  return startSshLogin(s);
}

// ---- IOS: コマンドの木 ----

function iosLoginConfigKeys(k, device) {
  Object.assign(k, {
    username: { h: 'ログインするユーザーを作る', arg: '<名前> [privilege 0-15] secret|password <パスワード>', run: cfgUsername },
    line: {
      h: 'ログインの入口(回線)の設定に入る',
      k: {
        console: { h: 'コンソール(機器に直接つなぐ口)', arg: '0', run: (c) => cfgLine(c, 'con') },
        vty: { h: 'リモートの入口(telnet / SSH)', arg: '<最初の番号> [最後の番号] 例: 0 4', run: (c) => cfgLine(c, 'vty') },
      },
    },
    crypto: {
      h: '暗号の鍵',
      k: {
        key: {
          h: '鍵を作る・消す',
          k: {
            generate: { h: '鍵を作る', k: { rsa: { h: 'RSA の鍵(SSH に使う)', arg: '[general-keys] [modulus <360-4096>]', run: cfgRsa } } },
            zeroize: { h: '鍵を消す', k: { rsa: { h: 'RSA の鍵', run: cfgRsaZero } } },
          },
        },
      },
    },
    banner: { h: 'ログインの前に出すお知らせ', k: { motd: { h: 'つないだ人全員に出す', arg: '<区切り文字><文><区切り文字> 例: #No entry#', run: cfgBanner } } },
  });
  Object.assign(k.no.k, {
    username: { h: 'ユーザーを消す', arg: '<名前>', run: cfgNoUsername },
    banner: { h: 'お知らせを消す', k: { motd: { h: 'motd', run: async (c) => { c.device.login.banner = ''; iosApplied(); } } } },
  });
  const domain = (no) => ({ h: no ? 'ドメイン名を消す' : 'ドメイン名(RSA の鍵の名前に使う)', arg: no ? '' : '<名前 例: example.local>', run: (c) => cfgDomain(c, no) });
  [[k, false], [k.no.k, true]].forEach(([at, no]) => {
    at.ip.k['domain-name'] = domain(no);
    at.ip.k.domain = { h: 'ドメイン', k: { name: domain(no) } };
    at.ip.k.ssh = {
      h: 'SSH の設定',
      k: { version: { h: no ? '1 と 2 の両方に戻す' : '使うバージョン(2 がおすすめ)', arg: no ? '' : '<1 | 2>', run: (c) => cfgSshVersion(c, no) } },
    };
    if (!at.service) at.service = { h: 'サービスの設定', k: {} };
    at.service.k['password-encryption'] = { h: no ? 'password をそのまま表示する(既定)' : 'password を読みにくい形で表示する(弱い)', run: async (c) => { c.device.login.encrypt = !no; iosApplied(); } };
  });
  // L2 スイッチ: access-class に使う ACL
  if (!k['access-list']) {
    k['access-list'] = { h: '番号付きACL(vty の access-class に使う)', arg: '<番号> permit|deny|remark ...', run: cfgAccessList };
    k.no.k['access-list'] = { h: 'ACL を消す(番号付きは全体が消える)', arg: '<番号>', run: cfgNoAccessList };
    const named = (run) => ({ h: '名前付きACL', k: { standard: { h: '標準ACL', arg: '<名前>', run: run('standard') }, extended: { h: '拡張ACL', arg: '<名前>', run: run('extended') } } });
    k.ip.k['access-list'] = named((type) => (c) => cfgIpAccessList(c, type));
    k.no.k.ip.k['access-list'] = named(() => cfgNoIpAccessList);
  }
}

function iosLineTree() {
  const set = (key, no) => (c) => lineSet(c, key, no);
  const vtyOnly = (run) => (c) => (c.st.line.kind === 'vty' ? run(c) : iosOut(c.device, '% この設定は line vty で使います'));
  const node = (no) => ({
    login: {
      h: no ? '確認なしで入れる(危ない)' : '回線のパスワードを聞く(login local ならユーザー名も)',
      run: (c) => lineLogin(c, no ? 'none' : 'line'),
      k: { local: { h: 'username で作ったユーザーで確かめる(SSH に必要)', run: (c) => lineLogin(c, no ? 'none' : 'local') } },
    },
    password: { h: no ? '回線のパスワードを消す' : '回線のパスワード', arg: no ? '' : '<パスワード>', run: set('password', no) },
    'access-class': { h: no ? '送信元の制限をやめる' : '入ってよい送信元を ACL で決める', arg: '<ACL> in', run: vtyOnly(set('acl', no)) },
    privilege: { h: '入った直後の権限', k: { level: { h: '15 なら最初から #', arg: no ? '' : '<0-15>', run: set('priv', no) } } },
    'exec-timeout': { h: '何も打たないと切れるまでの時間(覚えるだけ)', arg: no ? '' : '<分> [秒]', run: set('timeout', no) },
    logging: { h: 'ログの出し方', k: { synchronous: { h: '入力中の行をログで崩さない(覚えるだけ)', run: set('sync', no) } } },
    transport: { h: '受け付ける方法', k: { input: { h: no ? '既定(全部)に戻す' : '入ってくる接続', arg: no ? '' : 'ssh | telnet | telnet ssh | all | none', run: vtyOnly(set('transport', no)) } } },
  });
  return { k: { ...node(false), no: { h: '設定を取り消す', k: node(true) }, ...iosCommonConfigKeys() } };
}

function iosLoginShowKeys(k, device, priv) {
  k.ip.k.ssh = { h: 'SSH が動いているか・バージョン', run: showIpSsh };
  k.ssh = { h: '今つながっている SSH', run: showSsh };
  k.users = { h: 'ログインしている人', run: showUsers };
  k.privilege = { h: '今の権限レベル', run: showPrivilege };
  if (priv) k.crypto = { h: '暗号の鍵', k: { key: { h: '鍵', k: { mypubkey: { h: '自分の公開鍵', k: { rsa: { h: 'RSA', run: showRsa } } } } } } };
  if (!k['access-lists']) {
    k['access-lists'] = { h: 'ACL の一覧と当たった数', arg: '<ACL 番号/名前>', run: showAccessLists };
    k.ip.k['access-lists'] = k['access-lists'];
  }
}

function iosLoginExecKeys(k, priv) {
  k.ssh = { h: 'ほかの機器に SSH で入る', arg: '-l <ユーザー名> <IPアドレス>', run: execSsh };
  k.telnet = { h: 'ほかの機器に telnet で入る', arg: '<IPアドレス>', run: execTelnet };
  if (!priv) return;
  k.terminal = {
    h: 'この画面の設定',
    k: {
      monitor: { h: 'リモートの画面にもログを出す', run: (c) => execMonitor(c, true) },
      no: { h: 'やめる', k: { monitor: { h: 'リモートの画面にログを出さない', run: (c) => execMonitor(c, false) } } },
    },
  };
  k.clear.k.line = { h: 'ログインしている人を切る', k: { vty: { h: 'リモートの回線', arg: '<番号>', run: clearVty } } };
}

// ---- IOS: 設定 ----

const isWord = (w, full, min = 1) => Boolean(w) && w.length >= min && full.startsWith(w.toLowerCase());

async function cfgUsername(c) {
  const { device } = c;
  const [name, ...rest] = c.rest;
  if (!name) return iosOut(device, '% Incomplete command.');
  const { users } = device.login;
  const old = users.find((u) => u.name === name);
  const u = old ? { ...old } : { name, priv: 1, pass: '', hash: '', kind: 'password' };
  let i = 0;
  if (isWord(rest[i], 'privilege', 2)) {
    const n = rest[i + 1];
    if (n === undefined) return iosOut(device, '% Incomplete command.');
    if (!/^\d+$/.test(n) || Number(n) > 15) return iosBad(c, i + 2);
    u.priv = Number(n);
    i += 2;
  }
  if (rest[i] !== undefined) {
    const kind = isWord(rest[i], 'secret') ? 'secret' : isWord(rest[i], 'password', 2) ? 'password' : '';
    if (!kind) return iosBad(c, i + 1);
    let words = rest.slice(i + 1);
    if (!words.length) return iosOut(device, '% Incomplete command.');
    Object.assign(u, { kind, pass: '', hash: '' });
    if (words.length > 1 && words[0] === '0') words = words.slice(1);
    else if (words.length > 1 && kind === 'secret' && words[0] === '5') u.hash = words[1];
    else if (words.length > 1 && kind === 'password' && words[0] === '7') {
      words = [type7Read(words[1])];
      if (words[0] === null) return iosOut(device, 'Invalid encrypted password: ' + rest[i + 2]);
    }
    if (!u.hash) u.pass = words.join(' ');
    else if (old && old.pass && fakeMd5Crypt(old.pass) === u.hash) Object.assign(u, { pass: old.pass, hash: '' });
  }
  if (old) Object.assign(old, u);
  else users.push(u);
  iosApplied();
  if (u.kind === 'password' && (u.pass || !u.hash)) log(u.pass ? `💡 ${device.name}: username は password より secret がおすすめ。password は、show running-config で読めてしまいます` : `⚠ ${device.name}: ユーザー「${name}」にはパスワードがありません(secret を付ける)`);
  return undefined;
}

async function cfgNoUsername(c) {
  const [name] = c.rest;
  if (!name) return iosOut(c.device, '% Incomplete command.');
  c.device.login.users = c.device.login.users.filter((u) => u.name !== name);
  iosApplied();
  return undefined;
}

async function cfgDomain(c, no) {
  const [name] = c.rest;
  if (!no && !name) return iosOut(c.device, '% Incomplete command.');
  if (!no && (c.rest.length > 1 || !/^[A-Za-z0-9.-]+$/.test(name))) return iosBad(c, c.rest.length > 1 ? 1 : 0);
  c.device.login.domain = no ? '' : name;
  iosApplied();
  return undefined;
}

async function cfgSshVersion(c, no) {
  const { login } = c.device;
  const [v] = c.rest;
  if (!no) {
    if (!v) return iosOut(c.device, '% Incomplete command.');
    if (!/^[12]$/.test(v)) return iosBad(c, 0);
  }
  login.sshVer = no ? 0 : Number(v);
  iosApplied();
  if (login.sshVer === 2 && (!login.rsa || login.rsa.bits < 768)) await iosOut(c.device, 'Please create RSA keys (of at least 768 bits size) to enable SSH v2.');
  return undefined;
}

async function cfgBanner(c) {
  const text = c.line.replace(/^\s*\S+\s+\S+\s*/, '');
  if (!text) return iosOut(c.device, '% Incomplete command.');
  const mark = text.startsWith('^C') ? '^C' : text[0];
  const end = text.indexOf(mark, mark.length);
  if (end < 0) return iosOut(c.device, `※ 1行で書いてください。文の最後にも、同じ区切り文字「${mark}」を付けます(例: banner motd #No entry#)`);
  c.device.login.banner = text.slice(mark.length, end).trim();
  iosApplied();
  return undefined;
}

async function makeRsa(c, bits) {
  const { device } = c;
  const had = sshVersion(device);
  await printLines(device, [{ text: `% Generating ${bits} bit RSA keys, keys will be non-exportable...` }, { text: '[OK] (elapsed time was 1 seconds)', delay: 500 }]);
  device.login.rsa = { bits, name: `${device.name}.${device.login.domain}`, id: `${device.id}-${bits}-${Date.now()}` };
  iosApplied();
  const now = sshVersion(device);
  if (now && now !== had) iosMsg(device, '', `%SSH-5-ENABLED: SSH ${now} has been enabled`);
  if (bits < 768) log(`💡 ${device.name}: ${bits} ビットでは短すぎて、SSH バージョン 2 が使えません。2048 で作り直します`);
}

async function cfgRsa(c) {
  const { device, rest } = c;
  const { login } = device;
  let i = 0;
  if (isWord(rest[i], 'general-keys')) i += 1;
  let bits = null;
  if (rest[i] !== undefined) {
    if (!isWord(rest[i], 'modulus')) return iosBad(c, i);
    if (rest[i + 1] === undefined) return iosOut(device, '% Incomplete command.');
    bits = Number(rest[i + 1]);
    if (!Number.isInteger(bits) || bits < 360 || bits > 4096) return iosBad(c, i + 1);
  }
  if (/^(router|switch)$/i.test(device.name)) return iosOut(device, `% Please define a hostname other than ${device.name}.`);
  if (!login.domain) return iosOut(device, '% Please define a domain-name first.');
  const name = `${device.name}.${login.domain}`;
  if (bits) {
    if (login.rsa) await iosOut(device, `% You already have RSA keys defined named ${login.rsa.name}.`, '% They will be replaced.');
    await iosOut(device, `The name for the keys will be: ${name}`, '', `% The key modulus size is ${bits} bits`);
    return makeRsa(c, bits);
  }
  const askBits = () => {
    c.st.pending = {
      text: 'How many bits in the modulus [512]: ',
      run: async (t) => {
        const n = t === '' ? 512 : Number(t);
        if (!Number.isInteger(n) || n < 360 || n > 4096) {
          await iosOut(device, '% A decimal number between 360 and 4096.');
          askBits();
          return;
        }
        await makeRsa(c, n);
      },
    };
  };
  const start = async () => {
    await iosOut(device, `The name for the keys will be: ${name}`, 'Choose the size of the key modulus in the range of 360 to 4096 for your', '  General Purpose Keys. Choosing a key modulus greater than 512 may take', '  a few minutes.', '');
    askBits();
  };
  if (!login.rsa) return start();
  await iosOut(device, `% You already have RSA keys defined named ${login.rsa.name}.`);
  c.st.pending = { text: '% Do you really want to replace them? [yes/no]: ', run: async (t) => { if (/^y/i.test(t)) await start(); } };
  return undefined;
}

async function cfgRsaZero(c) {
  const { device } = c;
  if (!device.login.rsa) return iosOut(device, '% No Signature RSA Keys found in configuration.');
  await iosOut(device, '% All RSA keys will be removed.', '% All router certs issued using these keys will also be removed.');
  c.st.pending = {
    text: 'Do you really want to remove these keys? [yes/no]: ',
    run: async (t) => {
      if (!/^y/i.test(t)) return;
      const v = sshVersion(device);
      device.login.rsa = null;
      iosApplied();
      if (v) iosMsg(device, '', `%SSH-5-DISABLED: SSH ${v} has been disabled`);
    },
  };
  return undefined;
}

// ---- IOS: line のモード ----

async function cfgLine(c, kind) {
  const { device } = c;
  const [a, b] = c.rest;
  if (a === undefined) return iosOut(device, '% Incomplete command.');
  if (!/^\d+$/.test(a) || (kind === 'con' ? a !== '0' : Number(a) > 15)) return iosBad(c, 0);
  if (b !== undefined && (kind === 'con' || !/^\d+$/.test(b) || Number(b) > 15 || Number(b) < Number(a))) return iosBad(c, 1);
  if (c.rest.length > 2) return iosBad(c, 2);
  const to = Number(b === undefined ? a : b);
  const { vty } = device.login;
  if (kind === 'vty') while (vty.length <= to) vty.push(newLine('line'));
  c.st.mode = 'line';
  c.st.line = { kind, from: Number(a), to };
  return undefined;
}

function curLines(c) {
  const { kind, from, to } = c.st.line;
  return kind === 'con' ? [c.device.login.con] : c.device.login.vty.slice(from, to + 1);
}

async function lineLogin(c, how) {
  if (c.rest.length) return iosBad(c, 0);
  const { kind, from } = c.st.line;
  const lines = curLines(c);
  lines.forEach((l) => { l.login = how; });
  iosApplied();
  if (how === 'line') {
    const L = lines.map((l, i) => [l, (kind === 'con' ? 0 : 2) + from + i]).filter(([l]) => !l.password).map(([, n]) => `% Login disabled on line ${n}, until 'password' is set`);
    if (L.length) await iosOut(c.device, ...L);
  }
  if (how === 'local' && !c.device.login.users.length) log(`💡 ${c.device.name}: login local にしましたが、ユーザーがまだいません。username <名前> secret <パスワード> で作らないと、だれも入れません`);
  return undefined;
}

async function lineSet(c, key, no) {
  const { rest, device } = c;
  const base = newLine('line');
  let v;
  if (no) {
    if (key === 'transport') v = { telnet: true, ssh: true };
    else v = { [key]: base[key] };
  } else if (key === 'sync') v = { sync: true };
  else if (!rest.length) return iosOut(device, '% Incomplete command.');
  else if (key === 'password') {
    let words = rest;
    if (words.length > 1 && words[0] === '0') words = words.slice(1);
    else if (words.length > 1 && words[0] === '7') {
      words = [type7Read(words[1])];
      if (words[0] === null) return iosOut(device, `Invalid encrypted password: ${rest[1]}`);
    }
    v = { password: words.join(' ') };
  } else if (key === 'acl') {
    if (rest[1] === undefined) return iosOut(device, '% Incomplete command.');
    if (rest[1].toLowerCase() !== 'in') return isWord(rest[1], 'out') ? iosOut(device, '※ access-class の out は未対応です(in を使います)') : iosBad(c, 1);
    v = { acl: rest[0] };
  } else if (key === 'priv') {
    if (!/^\d+$/.test(rest[0]) || Number(rest[0]) > 15) return iosBad(c, 0);
    v = { priv: Number(rest[0]) };
  } else if (key === 'timeout') {
    if (!/^\d+$/.test(rest[0])) return iosBad(c, 0);
    if (rest[1] !== undefined && !/^\d+$/.test(rest[1])) return iosBad(c, 1);
    v = { timeout: [Number(rest[0]), Number(rest[1] || 0)] };
  } else {
    v = { telnet: false, ssh: false };
    for (let i = 0; i < rest.length; i++) {
      if (isWord(rest[i], 'all')) v = { telnet: true, ssh: true };
      else if (isWord(rest[i], 'telnet')) v.telnet = true;
      else if (isWord(rest[i], 'ssh')) v.ssh = true;
      else if (!isWord(rest[i], 'none')) return iosBad(c, i);
    }
  }
  curLines(c).forEach((l) => Object.assign(l, v));
  iosApplied();
  if (key === 'acl' && !no && !window.NetLogic.findAcl(device, rest[0])) log(`💡 ${device.name}: ACL ${rest[0]} はまだ作られていません。中身が無い間は、だれでも通ります`);
  if (key === 'transport' && !no && v.ssh && !v.telnet && !device.login.rsa) log(`💡 ${device.name}: SSH だけにしましたが、RSA の鍵がまだありません。鍵を作るまで、リモートからは入れません`);
  return undefined;
}

// ---- IOS: running-config ----

function iosLoginHeadLines(device) {
  const { login } = device;
  const L = [];
  if (login.domain) L.push(`ip domain-name ${login.domain}`, '!');
  login.users.forEach((u) => {
    const priv = u.priv === 1 ? '' : ` privilege ${u.priv}`;
    const pw = u.kind === 'secret' ? ` secret 5 ${u.hash || fakeMd5Crypt(u.pass)}` : u.pass ? ` password ${login.encrypt ? `7 ${type7(u.pass)}` : `0 ${u.pass}`}` : '';
    L.push(`username ${u.name}${priv}${pw}`);
  });
  if (login.users.length) L.push('!');
  if (login.sshVer) L.push(`ip ssh version ${login.sshVer}`, '!');
  return L;
}

function iosLineLines(device) {
  const { login } = device;
  const body = (l, vty) => {
    const L = [];
    if (l.acl) L.push(` access-class ${l.acl} in`);
    if (l.timeout) L.push(` exec-timeout ${l.timeout.join(' ')}`);
    if (l.priv !== 1) L.push(` privilege level ${l.priv}`);
    if (l.password) L.push(` password ${login.encrypt ? `7 ${type7(l.password)}` : l.password}`);
    if (l.sync) L.push(' logging synchronous');
    if (l.login === 'local') L.push(' login local');
    else if (l.login === 'line') L.push(' login');
    else if (vty) L.push(' no login');
    if (vty && !(l.telnet && l.ssh)) L.push(` transport input ${l.telnet ? 'telnet' : l.ssh ? 'ssh' : 'none'}`);
    return L;
  };
  const L = [];
  if (login.banner) L.push(`banner motd ^C${login.banner}^C`, '!');
  L.push('line con 0', ...body(login.con, false), '!');
  // 同じ設定が続く所は1つにまとめる(0〜4 と 5〜15 は、IOS と同じくいつも分ける)
  for (let i = 0; i < login.vty.length;) {
    const text = body(login.vty[i], true).join('\n');
    let j = i;
    while (j + 1 < login.vty.length && j + 1 !== 5 && body(login.vty[j + 1], true).join('\n') === text) j += 1;
    L.push(`line vty ${i}${j > i ? ` ${j}` : ''}`, ...body(login.vty[i], true));
    i = j + 1;
  }
  L.push('!');
  return L;
}

// "%SYS-5-CONFIG_I" の「だれが・どこから」
function configBy(device) {
  const cs = getConsole(device);
  const user = cs.ios && cs.ios.user;
  if (cs.session) return `${user ? `${user} on ` : ''}vty${cs.session.line} (${cs.session.srcIp})`;
  return user ? `${user} on console` : 'console';
}

// ---- IOS: EXEC ----

async function iosRemote(c, proto, ip, user) {
  const { device } = c;
  const N = window.NetLogic;
  if (!N.isValidIp(ip)) return iosNameError(c, ip);
  refreshDhcp();
  if (proto === 'telnet') await iosOut(device, `Trying ${ip} ...`);
  const { ok, r, other, s } = openRemote(device, proto, ip, user);
  if (other) return iosOut(device, `※ ${r.dev.name} の TCP/${TCP_PORT_OF[proto]} にはつながりましたが、この相手へのログインは未対応です(ルーターとスイッチだけ)`);
  if (!ok) return printLines(device, [{ text: r.reach ? '% Connection refused by remote host' : r.noRoute ? '% Destination unreachable; gateway or host down' : '% Connection timed out; remote host not responding', delay: r.reach ? 300 : 1500 }]);
  if (proto === 'ssh') return startSshLogin(s);
  s.cs.lines[s.cs.lines.length - 1] = `Trying ${ip} ... Open`;
  return startTelnetLogin(s);
}

async function execSsh(c) {
  let user = c.st.user || '';
  let ip = '';
  for (let i = 0; i < c.rest.length; i++) {
    const w = c.rest[i].toLowerCase();
    if (w === '-l') user = c.rest[++i] || '';
    else if (w === '-v' && c.rest[i + 1] === '2') i += 1;
    else if (w.startsWith('-') || ip) return iosBad(c, i);
    else ip = c.rest[i];
  }
  if (!ip) return iosOut(c.device, '% Incomplete command.  (例: ssh -l admin 10.0.12.2)');
  if (!user) return iosOut(c.device, '% No user specified nor available for SSH client  (例: ssh -l admin 10.0.12.2)');
  return iosRemote(c, 'ssh', ip, user);
}

async function execTelnet(c) {
  const [ip] = c.rest;
  if (!ip) return iosOut(c.device, '% Incomplete command.  (例: telnet 10.0.12.2)');
  if (c.rest.length > 1) return iosBad(c, 1);
  return iosRemote(c, 'telnet', ip, '');
}

async function execMonitor(c, on) {
  if (c.cs.session) c.cs.session.monitor = on;
  else if (on) await iosOut(c.device, '% Console already monitors');
}

async function clearVty(c) {
  const n = c.rest[0];
  if (n === undefined) return iosOut(c.device, '% Incomplete command.');
  if (!/^\d+$/.test(n) || Number(n) >= c.device.login.vty.length) return iosBad(c, 0);
  await iosOut(c.device, '[OK]');
  vtySessions(c.device).filter((s) => s.line === Number(n)).forEach((s) => {
    closeRemote(s, 'cut');
    log(`✂ ${c.device.name}: vty ${n}(${s.srcIp})の接続を切りました`);
  });
  return undefined;
}

// ---- IOS: show ----

async function showIpSsh(c) {
  const { device } = c;
  const v = sshVersion(device);
  const { rsa, sshVer } = device.login;
  const tail = 'Authentication timeout: 120 secs; Authentication retries: 3';
  if (v) return iosOut(device, `SSH Enabled - version ${v}`, tail, 'Minimum expected Diffie Hellman key size : 1024 bits', `IOS Keys in SECSH format(ssh-rsa, base64 encoded): ${rsa.name}`);
  await iosOut(device, `SSH Disabled - version ${sshVer ? `${sshVer}.0` : '1.99'}`, '%Please create RSA keys to enable SSH (and of atleast 768 bits for SSH v2).', tail);
  return undefined;
}

async function showSsh(c) {
  const list = vtySessions(c.device).filter((s) => s.proto === 'ssh');
  if (!list.length) return iosOut(c.device, '%No SSHv2 server connections running.', '%No SSHv1 server connections running.');
  const row = (s, mode) => `${String(s.line).padEnd(11)}2.0     ${mode.padEnd(5)}aes256-ctr  hmac-sha2-256   ${(s.cs.ios.pending ? 'Authenticating' : 'Session started').padEnd(18)}${s.user}`;
  return iosOut(c.device, 'Connection Version Mode Encryption  Hmac            State             Username', ...list.flatMap((s) => [row(s, 'IN'), row(s, 'OUT')]), '%No SSHv1 server connections running.');
}

async function showUsers(c) {
  const { device } = c;
  const me = c.cs.session;
  const con = ownConsole(device);
  const row = (mine, n, line, user, from) => `${mine ? '*' : ' '}${String(n).padStart(3)} ${line.padEnd(10)}${(user || '').padEnd(11)}${'idle'.padEnd(21)}00:00:00 ${from}`;
  const L = ['    Line      User       Host(s)              Idle     Location'];
  if (!me || (con.ios && !con.ios.pending)) L.push(row(!me, 0, 'con 0', con.ios && con.ios.user, ''));
  vtySessions(device).sort((a, b) => a.line - b.line).forEach((s) => L.push(row(s === me, s.line + 2, `vty ${s.line}`, s.cs.ios.pending ? '' : s.user, s.srcIp)));
  return iosOut(device, ...L);
}

function showPrivilege(c) {
  return iosOut(c.device, `Current privilege level is ${c.st.mode === 'user' ? Math.min(14, c.st.priv || 1) : 15}`);
}

async function showRsa(c) {
  const { rsa } = c.device.login;
  if (!rsa) return undefined;
  const hex = [...fakeMd5Crypt(rsa.id + rsa.bits)].map((ch) => ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')).join('');
  return iosOut(c.device, `% Key pair was generated at: ${new Date(Number(rsa.id.split('-').pop())).toLocaleString('ja-JP')}`, `Key name: ${rsa.name}`, 'Key type: RSA KEYS', ' Storage Device: private-config', ' Usage: General Purpose Key', ' Key is not exportable.', ' Key Data (見本。本物の鍵ではありません):', `  ${hex.slice(0, 56).match(/.{8}/g).join(' ')}`);
}

// ---- 設定パネル ----

function renderLogin(device) {
  const N = window.NetLogic;
  const { login } = device;
  const v0 = login.vty[0];
  const opt = (list, now) => list.map(([v, t]) => `<option value="${v}"${v === now ? ' selected' : ''}>${t}</option>`).join('');
  const miss = N.sshMissing(device);
  const ip = (N.l3Interfaces(device)[0] || {}).ip;
  const u = login.users[0];
  let html = '<h4>ログインと SSH</h4>';
  if (!miss.length) {
    html += `<p class="port-status"><span class="lamp up"></span>SSH で入れます。PC の画面で: <code>ssh ${escapeHtml(u.name)}@${escapeHtml(ip)}</code></p>`;
    if (!device.ios.enableSecret && u.priv < 15) html += '<p class="port-status warn">⚠ enable secret が無いので、リモートで入った後に設定モードへ進めません</p>';
  } else html += `<p class="cfg-note">SSH で入るのに足りないもの: ${escapeHtml(miss.join(' / '))}</p>`;
  if (v0.telnet && v0.login === 'none') html += '<p class="port-status warn">⚠ リモートから、だれでもパスワードなしで入れます</p>';
  html += `<label>enable secret(設定モードに進むときのパスワード)<input id="lg-enable" value="${escapeHtml(device.ios.enableSecret)}" placeholder="見本の文字(例: sample-enable1)" autocomplete="off"></label>`;
  html += '<p class="cfg-note"><b>ユーザー</b>(login local で使う)。レベル 15 なら、入ってすぐ # になります。</p>';
  html += '<table class="cfg-table radius-table users"><tr><th>ユーザー名</th><th>パスワード</th><th>レベル</th><th></th></tr>';
  login.users.forEach((x, i) => {
    html += `<tr data-i="${i}"><td><input class="lg-name" value="${escapeHtml(x.name)}" placeholder="admin"></td><td><input class="lg-pass" value="${escapeHtml(x.pass)}" placeholder="${x.hash ? '(暗号化済み)' : 'sample-pass1'}"></td><td><input class="lg-priv" value="${x.priv}" inputmode="numeric"></td><td><button class="row-delete lg-del" title="消す">×</button></td></tr>`;
  });
  html += '</table><button id="lg-add" class="add-btn">+ ユーザーを追加</button>';
  html += `<label>ドメイン名(鍵の名前に使う)<input id="lg-domain" value="${escapeHtml(login.domain)}" placeholder="例: example.local"></label>`;
  html += login.rsa ? `<p class="cfg-note">RSA の鍵: ${escapeHtml(login.rsa.name)}(${login.rsa.bits} ビット) <button id="lg-nokey" class="add-btn">消す</button></p>` : '<button id="lg-key" class="add-btn">RSA の鍵を作る(2048 ビット)</button>';
  html += `<label class="check-label"><input type="checkbox" id="lg-v2"${login.sshVer === 2 ? ' checked' : ''}> SSH はバージョン 2 だけにする(ip ssh version 2)</label>`;
  html += `<label>リモートの入口(vty)の確かめ方<select id="lg-vty">${opt([['line', '回線のパスワード(login)'], ['local', 'ユーザー名とパスワード(login local)'], ['none', '確認なし(no login)']], v0.login)}</select></label>`;
  if (v0.login === 'line') html += `<label>vty のパスワード<input id="lg-vtypass" value="${escapeHtml(v0.password)}" placeholder="空欄 = だれも入れない" autocomplete="off"></label>`;
  html += `<label>vty が受け付ける方法<select id="lg-trans">${opt([['both', 'telnet と SSH'], ['ssh', 'SSH だけ(おすすめ)'], ['telnet', 'telnet だけ'], ['none', 'どれも通さない']], v0.telnet && v0.ssh ? 'both' : v0.ssh ? 'ssh' : v0.telnet ? 'telnet' : 'none')}</select></label>`;
  if (v0.acl) html += `<p class="cfg-note">送信元の制限: access-class ${escapeHtml(v0.acl)} in(CLI で設定)</p>`;
  html += `<label>コンソールの確かめ方<select id="lg-con">${opt([['none', '確認なし(既定)'], ['line', '回線のパスワード(login)'], ['local', 'ユーザー名とパスワード(login local)']], login.con.login)}</select></label>`;
  if (login.con.login === 'line') html += `<label>コンソールのパスワード<input id="lg-conpass" value="${escapeHtml(login.con.password)}" placeholder="空欄 = だれも入れない" autocomplete="off"></label>`;
  html += '<p class="cfg-note">練習用です。本物のパスワードは入れないでください(保存ファイルにそのまま残ります)。</p>';
  return html;
}

function bindLogin(device, refresh) {
  const $ = (id) => document.getElementById(id);
  if (!$('lg-enable')) return;
  const { login } = device;
  const on = (id, fn) => {
    const el = $(id);
    if (el) el.addEventListener(el.tagName === 'BUTTON' ? 'click' : 'change', () => {
      fn(el.type === 'checkbox' ? el.checked : el.value.trim(), el);
      refresh();
    });
  };
  const bad = (el, msg) => {
    el.classList.add('invalid');
    log(`⚠ ${msg}`);
  };
  const vtyLog = (...cmds) => iosLog(device, `line vty 0 ${login.vty.length - 1}`, ...cmds);
  on('lg-enable', (v) => {
    device.ios.enableSecret = v;
    iosLog(device, v ? `enable secret ${v}` : 'no enable secret');
  });
  on('lg-add', () => login.users.push({ name: '', priv: 1, pass: '', hash: '', kind: 'secret' }));
  on('lg-domain', (v) => {
    login.domain = v.replace(/[^A-Za-z0-9.-]/g, '');
    iosLog(device, login.domain ? `ip domain-name ${login.domain}` : 'no ip domain-name');
  });
  on('lg-key', () => {
    if (!login.domain || /^(router|switch)$/i.test(device.name)) {
      log(login.domain ? `⚠ 機器の名前が ${device.name} のままでは鍵を作れません。先に名前を変えます` : '⚠ 先にドメイン名を決めてください(鍵の名前が「機器の名前.ドメイン名」になるため)');
      return;
    }
    login.rsa = { bits: 2048, name: `${device.name}.${login.domain}`, id: `${device.id}-2048-${Date.now()}` };
    iosLog(device, 'crypto key generate rsa modulus 2048');
    iosMsg(device, `%SSH-5-ENABLED: SSH ${sshVersion(device)} has been enabled`);
  });
  on('lg-nokey', () => {
    login.rsa = null;
    iosLog(device, 'crypto key zeroize rsa');
  });
  on('lg-v2', (v) => {
    login.sshVer = v ? 2 : 0;
    iosLog(device, v ? 'ip ssh version 2' : 'no ip ssh version');
  });
  on('lg-vty', (v) => {
    login.vty.forEach((l) => { l.login = v; });
    vtyLog({ line: 'login', local: 'login local', none: 'no login' }[v]);
  });
  on('lg-vtypass', (v) => {
    login.vty.forEach((l) => { l.password = v; });
    vtyLog(v ? `password ${v}` : 'no password');
  });
  on('lg-trans', (v) => {
    login.vty.forEach((l) => Object.assign(l, { telnet: v === 'both' || v === 'telnet', ssh: v === 'both' || v === 'ssh' }));
    vtyLog(`transport input ${v === 'both' ? 'all' : v}`);
  });
  on('lg-con', (v) => {
    login.con.login = v;
    iosLog(device, 'line console 0', { line: 'login', local: 'login local', none: 'no login' }[v]);
    const cs = ownConsole(device);
    if (v === 'none' && cs.ios) cs.ios.pending = null; // 入れなくなった画面を開け直す
  });
  on('lg-conpass', (v) => {
    login.con.password = v;
    iosLog(device, 'line console 0', v ? `password ${v}` : 'no password');
    const cs = ownConsole(device);
    if (cs.ios && cs.ios.pending && cs.ios.pending.text === '') consoleLogin(device, cs);
  });
  document.querySelectorAll('#config-content tr[data-i] .lg-name').forEach((nameEl) => {
    const tr = nameEl.closest('tr');
    const u = login.users[Number(tr.dataset.i)];
    const cmd = () => { if (u.name && (u.pass || u.hash)) iosLog(device, `username ${u.name}${u.priv === 1 ? '' : ` privilege ${u.priv}`} secret ${u.pass || `5 ${u.hash}`}`); };
    const field = (cls, apply) => {
      const el = tr.querySelector(cls);
      el.addEventListener('change', () => {
        if (apply(el.value.trim(), el) === false) return;
        cmd();
        refresh();
      });
    };
    field('.lg-name', (v, el) => {
      if (/\s/.test(v) || login.users.some((x) => x !== u && x.name === v && v)) return bad(el, 'ユーザー名に空白は使えません。同じ名前も2つは作れません') || false;
      u.name = v;
      return true;
    });
    field('.lg-pass', (v) => {
      Object.assign(u, { pass: v, hash: '', kind: 'secret' });
      return true;
    });
    field('.lg-priv', (v, el) => {
      if (!/^\d+$/.test(v) || Number(v) > 15) return bad(el, 'レベルは 0〜15 で入力してください') || false;
      u.priv = Number(v);
      return true;
    });
    tr.querySelector('.lg-del').addEventListener('click', () => {
      login.users.splice(login.users.indexOf(u), 1);
      if (u.name) iosLog(device, `no username ${u.name}`);
      refresh();
    });
  });
}

/*
 * ios.js
 * ルーター/スイッチの Cisco IOS 風 CLI (CCNA 学習用のシミュレーション)
 * 画面(パネル内/大きいウィンドウ)は console.js のものを使う
 *
 * - モード: ユーザーEXEC(>) / 特権EXEC(#) / グローバル設定 / インターフェース / サブインターフェース / VLAN
 * - コマンドは省略形OK(conf t, sh ip int br, int g0/0 など)。? でヘルプ、Tab で補完
 * - 設定コマンドは機器のデータを書き換えるので、GUI の設定パネルや ping の判定にそのまま反映される
 */

const IOS_QUICK = {
  l3switch: ['enable', 'configure terminal', 'show ip interface brief', 'show ip route', 'show vlan brief', 'show interfaces trunk', 'show interfaces status', 'show ip ospf neighbor', 'show ip dhcp binding', 'show standby brief', 'show spanning-tree', 'show logging', 'show ntp status', 'show snmp', 'show running-config', 'copy running-config startup-config', 'end'],
  router: ['enable', 'configure terminal', 'show ip interface brief', 'show ip route', 'show ip ospf neighbor', 'show access-lists', 'show ip nat translations', 'show ip dhcp binding', 'show standby brief', 'show ipv6 interface brief', 'show ipv6 route', 'show logging', 'show ntp status', 'show snmp', 'show running-config', 'end'],
  switch: ['enable', 'configure terminal', 'show vlan brief', 'show interfaces trunk', 'show spanning-tree', 'show etherchannel summary', 'show mac address-table', 'show ip dhcp snooping', 'show ip verify source', 'show ip arp inspection', 'show logging', 'show ntp status', 'show snmp', 'show running-config', 'end'],
};

const IOS_MODE_SUFFIX = {
  user: '>',
  priv: '#',
  config: '(config)#',
  if: '(config-if)#',
  range: '(config-if-range)#',
  subif: '(config-subif)#',
  svi: '(config-if)#',
  vlan: '(config-vlan)#',
  router: '(config-router)#',
  'nacl-std': '(config-std-nacl)#',
  'nacl-ext': '(config-ext-nacl)#',
  dhcp: '(dhcp-config)#',
  radius: '(config-radius-server)#',
  'arp-nacl': '(config-arp-nacl)#',
  line: '(config-line)#',
  cmap: '(config-cmap)#',
  pmap: '(config-pmap)#',
  'pmap-c': '(config-pmap-c)#',
};

const IOS_SUB_MODES = ['if', 'range', 'subif', 'svi', 'vlan', 'router', 'nacl-std', 'nacl-ext', 'dhcp', 'radius', 'arp-nacl', 'line', 'cmap', 'pmap', 'pmap-c'];

// [入力の先頭, 機器上の略称, 正式名]
const IF_TYPES = [
  ['gigabitethernet', 'Gi', 'GigabitEthernet'],
  ['fastethernet', 'Fa', 'FastEthernet'],
];

function isIosDevice(device) {
  return Boolean(device) && (device.type === 'router' || device.type === 'switch');
}

// user: ログインしたユーザー名 / priv: その権限レベル
function newIosState() {
  return { mode: 'user', ports: [], subId: null, vlans: [], pending: null, tries: 0, arp: new Set(), user: '', priv: 1 };
}

function iosState(device) {
  const cs = getConsole(device);
  if (!cs.ios) {
    cs.ios = newIosState();
    consoleLogin(device, cs); // js/login-ui.js
  }
  return cs.ios;
}

function iosPrompt(device) {
  const st = iosState(device);
  if (st.pending) return st.pending === 'enable' ? 'Password: ' : st.pending.text;
  return device.name + IOS_MODE_SUFFIX[st.mode];
}

function iosInConfig(st) {
  return st.mode !== 'user' && st.mode !== 'priv';
}

// ---- 名前・表記 ----

function fullIfName(name) {
  if (/^Po\d/.test(name)) return `Port-channel${name.slice(2)}`;
  for (const [, ab, full] of IF_TYPES) {
    if (name.startsWith(ab)) return full + name.slice(ab.length);
  }
  return name;
}

function cdpIfName(name) {
  return name.replace(/^Gi/, 'Gig ').replace(/^Fa/, 'Fas ');
}

function ciscoMac(mac) {
  const h = String(mac).replace(/[:-]/g, '').toLowerCase();
  return `${h.slice(0, 4)}.${h.slice(4, 8)}.${h.slice(8, 12)}`;
}

// "g0/0" "Gig 0/1" "fa0/3" "GigabitEthernet0/0.10" -> { port, sub }
function parseIfToken(device, text) {
  const m = String(text).replace(/\s+/g, '').match(/^([a-z]+)(\d+\/\d+)(?:\.(\d+))?$/i);
  if (!m) return null;
  const t = IF_TYPES.find(([long]) => long.startsWith(m[1].toLowerCase()));
  if (!t) return null;
  const port = device.ports.find((p) => p.name.toLowerCase() === (t[1] + m[2]).toLowerCase());
  if (!port) return null;
  return { port, sub: m[3] != null ? Number(m[3]) : null };
}

// "fa0/1 - 4 , fa0/6" -> [port, ...]
function parseIfRange(device, text) {
  const parts = String(text).replace(/\s+/g, '').split(',').filter(Boolean);
  const ports = [];
  for (const part of parts) {
    const m = part.match(/^([a-z]+)(\d+)\/(\d+)(?:-(\d+))?$/i);
    if (!m) return null;
    const a = Number(m[3]);
    const b = m[4] ? Number(m[4]) : a;
    if (b < a) return null;
    for (let n = a; n <= b; n++) {
      const r = parseIfToken(device, `${m[1]}${m[2]}/${n}`);
      if (!r) return null;
      if (!ports.includes(r.port)) ports.push(r.port);
    }
  }
  return ports.length ? ports : null;
}

function vlanSetText(set) {
  if (set === 'all') return 'all';
  const ids = [...set].sort((a, b) => a - b);
  if (ids.length >= 4094) return 'all';
  if (!ids.length) return 'none';
  const parts = [];
  let a = ids[0];
  let b = ids[0];
  ids.slice(1).forEach((v) => {
    if (v === b + 1) b = v;
    else {
      parts.push(a === b ? `${a}` : `${a}-${b}`);
      a = v;
      b = v;
    }
  });
  parts.push(a === b ? `${a}` : `${a}-${b}`);
  return parts.join(',');
}

function vlanSetOf(text) {
  const s = window.NetLogic.parseVlanList(text);
  if (s === 'all') return new Set(Array.from({ length: 4094 }, (_, i) => i + 1));
  return s || new Set();
}

function validMask(mask) {
  const N = window.NetLogic;
  if (!N.isValidIp(mask)) return false;
  const inv = ~N.ipToInt(mask) >>> 0;
  return (inv & (inv + 1)) === 0;
}

// enable secret の表示用(本物のハッシュではない)
function fakeMd5Crypt(text) {
  const chars = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let h = 2166136261;
  let out = '';
  for (let i = 0; i < 26; i++) {
    for (const c of `${text}#${i}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    out += chars[h % 64];
  }
  return `$1$${out.slice(0, 4)}$${out.slice(4)}`;
}

// enable secret は、入れた文字か、設定ファイルから戻したハッシュ($1$…)で持つ
const enableHash = (text) => (/^\$1\$/.test(text) ? text : fakeMd5Crypt(text));

function iosPortById(device, id) {
  return device.ports.find((p) => p.id === id);
}

function iosCurPorts(c) {
  const ports = c.st.ports.map((id) => iosPortById(c.device, id)).filter(Boolean);
  // interface port-channel N のときは、Port-channel 自身とメンバー全部に同じ設定を入れる
  if (c.st.mode === 'if' && c.st.po != null) {
    const po = iosPo(c.device, c.st.po);
    if (po) ports.push(po);
  }
  return ports;
}

function iosCurSvi(c) {
  return (c.device.svis || []).find((v) => v.vlan === c.st.sviVlan);
}

// "vlan10" "Vlan 10" "vl10" -> 10
function parseSviToken(text) {
  const m = String(text).replace(/\s+/g, '').match(/^vl(?:an?)?(\d+)$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= 4094 ? n : null;
}

// "g0/1" "g0/0.10" "vlan 10" -> 設定に使う名前(Gi0/1 / Gi0/0.10 / Vlan10)。読めなければ null
function iosL3Name(device, text) {
  const vlan = device.type === 'switch' ? parseSviToken(text) : null;
  if (vlan) return `Vlan${vlan}`;
  const po = window.NetLogic.isL3Switch(device) ? parsePoToken(text) : null;
  if (po && iosPo(device, po)) return `Po${po}`;
  const r = parseIfToken(device, text);
  if (!r || (r.sub != null && device.type !== 'router')) return null;
  return r.sub != null ? `${r.port.name}.${r.sub}` : r.port.name;
}

function iosCurSub(c) {
  return (c.device.subinterfaces || []).find((s) => s.id === c.st.subId);
}

function iosStatus(device, port) {
  return window.NetLogic.portStatus(state.devices, state.connections, device.id, port.id);
}

// 設定を変えたら画面と保存に反映
function iosApplied() {
  if (quietApply) return;
  refreshDhcp();
  renderDevices();
  renderCables();
  renderConfigPanel();
  updateDock();
  autoSave();
}

// ---- 出力 ----

function iosOut(device, ...lines) {
  return say(device, ...lines);
}

function iosCaret(c, k) {
  const tok = c.toks[c.base + k];
  const at = tok ? tok.at : c.line.length;
  return [`${' '.repeat(c.pw + at)}^`, "% Invalid input detected at '^' marker."];
}

function iosBad(c, k) {
  return iosOut(c.device, ...iosCaret(c, k));
}

// ---- コマンドの木(省略形・? ヘルプ・Tab 補完に使う) ----
// ノード: { h: 説明, k: { キーワード: ノード }, run: 実行関数, arg: 引数の説明(あれば自由入力を受け付ける) }

function iosShowTree(device, priv) {
  const sw = device.type === 'switch';
  const l3 = window.NetLogic.isL3Switch(device);
  const k = {
    ip: { h: 'IPの情報', k: { interface: { h: 'インターフェースのIP', k: { brief: { h: 'IPと状態の一覧', run: showIpIntBrief } } } } },
    interfaces: { h: 'インターフェースの詳しい状態', arg: '<インターフェース名>', run: showInterfaces },
    cdp: { h: 'CDP(隣のCisco機器)の情報', k: { neighbors: { h: '直接つながっているCisco機器', run: showCdpNeighbors } } },
    version: { h: '機種とソフトウェアのバージョン', run: showVersion },
    history: { h: '入力したコマンドの履歴', run: showHistory },
  };
  if (sw) {
    k.interfaces.k = {
      trunk: { h: 'トランクポートの一覧', run: showIfTrunk },
      status: { h: 'ポートの接続状態とVLAN', run: showIfStatus, k: { 'err-disabled': { h: '自動で止まったポートと理由', run: showErrDisabled } } },
    };
    k.vlan = { h: 'VLANの一覧', run: showVlanBrief, k: { brief: { h: 'VLANと所属ポートの一覧', run: showVlanBrief } } };
    k.mac = { h: 'MACアドレス', k: { 'address-table': { h: 'MACアドレステーブル', run: showMacTable } } };
    k['mac-address-table'] = { h: 'MACアドレステーブル(旧書式)', run: showMacTable };
    k['port-security'] = {
      h: 'ポートセキュリティの状態',
      run: showPortSecurity,
      k: {
        interface: { h: 'ポートごとの詳しい状態', arg: '<インターフェース名>', run: showPortSecurityIf },
        address: { h: '登録した MAC の一覧', run: showPortSecurityAddress },
      },
    };
    Object.assign(k, iosDot1xShowKeys());
    k.monitor = { h: 'SPAN(ポートミラーリング)', run: showMonitor, k: { session: { h: 'セッション番号', arg: '<1-66>', run: showMonitor } } };
    k['spanning-tree'] = {
      h: 'STP(スパニングツリー)の状態',
      run: (c) => showSpanningTree(c, false),
      k: { vlan: { h: 'VLAN を指定', arg: '<VLAN番号>', run: (c) => showSpanningTree(c, true) } },
    };
    k.etherchannel = {
      h: 'EtherChannel の状態',
      run: showEtherchannel,
      arg: '[グループ番号] summary | port-channel',
      k: {
        summary: { h: '一覧(P = 束ねている)', run: showEtherchannel },
        'load-balance': { h: '負荷分散の方式', run: showEcLoadBalance },
        'port-channel': { h: '線ごとの受け持ち(Load)', run: (c) => showEcPortChannel(c, null) },
      },
    };
  }
  if (!sw || l3) {
    k.ip.k.route = { h: 'ルーティングテーブル', run: showIpRoute };
    k.ipv6 = iosV6ShowKey();
    k.standby = { h: 'HSRP の状態', arg: '[インターフェース名]', run: showStandby, k: { brief: { h: '一覧', run: showStandbyBrief } } };
    k.ip.k.ospf = {
      h: 'OSPFの情報',
      run: showIpOspf,
      k: {
        neighbor: { h: 'OSPFのネイバー', run: showOspfNeighbor },
        interface: { h: 'OSPFが動いているインターフェース', run: showOspfInterface, k: { brief: { h: '一覧', run: showOspfInterface } } },
      },
    };
    k.ip.k.protocols = { h: '動いているルーティングプロトコル', run: showIpProtocols };
    k.ip.k.interface.arg = '<インターフェース名>';
    k.ip.k.interface.run = showIpInterface;
    k.ip.k['access-lists'] = { h: 'ACL の一覧と当たった数', arg: '<ACL 番号/名前>', run: showAccessLists };
    k.ip.k.nat = {
      h: 'NAT の情報',
      k: {
        translations: { h: 'NAT の変換表', run: showNatTranslations },
        statistics: { h: 'NAT の設定と統計', run: showNatStatistics },
      },
    };
    k.ip.k.dhcp = {
      h: 'DHCP サーバーの情報',
      k: {
        binding: { h: '配ったアドレスの一覧', run: showDhcpBinding },
        pool: { h: 'プールの設定と使用数', arg: '<プール名>', run: showDhcpPool },
        conflict: { h: '重なっていたアドレス', run: showDhcpConflict },
        server: { h: 'DHCP の統計', k: { statistics: { h: 'メッセージの数', run: showDhcpStats } } },
      },
    };
    k['access-lists'] = { h: 'ACL の一覧と当たった数', arg: '<ACL 番号/名前>', run: showAccessLists };
    k.arp = { h: 'ARPテーブル', run: showArp };
    k.ip.k.arp = { h: 'ARPテーブル', run: showArp };
    if (sw) { // L3 スイッチでは NAT と IPv6 は扱わない
      delete k.ip.k.nat;
      delete k.ipv6;
    }
  }
  if (sw) iosAddDhcpKey(k, 'snooping', iosSnoopShowKey()); // js/snoop-ui.js
  if (sw) iosDaiShowKeys(k); // js/arp-ui.js
  if (sw) iosIpsgShowKeys(k); // js/ipsg-ui.js
  iosTimelogShowKeys(k); // js/timelog-ui.js
  iosLoginShowKeys(k, device, priv); // js/login-ui.js
  iosSnmpShowKeys(k); // js/snmp-ui.js
  iosQosShowKeys(k, device); // js/qos-ui.js
  if (priv) {
    k['running-config'] = { h: '今動いている設定', run: showRunningConfig };
    k['startup-config'] = { h: '保存済みの設定(起動時に読み込む)', run: showStartupConfig };
  }
  return k;
}

function iosExecTree(device, priv) {
  const k = {
    enable: { h: '特権EXECモード(#)に入る', run: iosEnable },
    exit: { h: 'ログアウトする', run: iosLogout },
    logout: { h: 'ログアウトする', run: iosLogout },
    ping: { h: '疎通確認 (ping <IP> [repeat 回数])', arg: '<IPアドレス>', run: iosPing },
    traceroute: { h: '経由するルーターを表示', arg: '<IPアドレス>', run: iosTraceroute },
    show: { h: '状態を表示する', k: iosShowTree(device, priv) },
  };
  if (priv) {
    Object.assign(k, {
      disable: { h: 'ユーザーEXECモード(>)に戻る', run: iosDisable },
      configure: { h: '設定モードに入る (configure terminal)', run: iosConfigure, k: { terminal: { h: 'このコンソールから設定する', run: iosConfigure } } },
      write: { h: '設定を保存する (write memory)', run: iosWrite, k: { memory: { h: 'startup-config に保存する', run: iosWrite } } },
    });
    iosBackupExecKeys(k, device); // js/backup-ui.js
    if (device.type === 'switch') {
      k.test = {
        h: '動作を試す',
        k: {
          etherchannel: {
            h: 'EtherChannel',
            k: { 'load-balance': { h: 'どの線を通るか調べる', k: { interface: { h: '調べる束', arg: 'port-channel <番号> ip|mac <送信元> <宛先>', run: iosTestEc } } } },
          },
        },
      };
      const clr = (type, h) => ({ h, run: (c) => clearPortSecurity(c, type), arg: '[interface <名前>]' });
      k.clear = {
        h: '表やカウンターを消す',
        k: {
          'port-security': {
            h: '登録した MAC を消す',
            k: { all: clr('all', '全部'), configured: clr('static', '手で登録した分'), dynamic: clr('dynamic', '自動で覚えた分'), sticky: clr('sticky', 'sticky の分') },
          },
        },
      };
      iosDot1xExecKeys(k);
    }
    if (device.type === 'router' || window.NetLogic.isL3Switch(device)) {
      k.clear = {
        h: '表やカウンターを消す',
        k: {
          ...(k.clear ? k.clear.k : {}),
          ip: {
            h: 'IP',
            k: {
              nat: { h: 'NAT', k: { translation: { h: '変換表', k: { '*': { h: '全部消す', run: clearNat } } } } },
              dhcp: { h: 'DHCP', k: { binding: { h: '配ったアドレス', k: { '*': { h: '全部消す(PC は取り直す)', run: clearDhcpBinding } } } } },
            },
          },
          'access-list': { h: 'ACL', k: { counters: { h: '当たった数を0にする', arg: '<ACL>', run: clearAclCounters } } },
        },
      };
      if (device.type === 'switch') delete k.clear.k.ip.k.nat;
    }
    if (device.type === 'switch') iosDaiExecKeys(k); // js/arp-ui.js
    iosTimelogExecKeys(k); // js/timelog-ui.js
  }
  iosLoginExecKeys(k, priv); // js/login-ui.js
  return { k };
}

function iosCommonConfigKeys() {
  return {
    end: { h: '特権EXECモード(#)に戻る', run: iosEnd },
    exit: { h: '1つ上のモードに戻る', run: iosExit },
    do: { h: '設定モードからEXECコマンドを実行 (do show ...)', arg: '<コマンド>', run: iosDo },
  };
}

function iosConfigTree(device) {
  const sw = device.type === 'switch';
  const l3 = window.NetLogic.isL3Switch(device);
  const k = {
    hostname: { h: '機器の名前を変える', arg: '<名前>', run: cfgHostname },
    interface: { h: 'インターフェースの設定に入る', arg: '<インターフェース名 例: g0/0>', run: cfgInterface },
    ip: { h: 'IPの設定', k: { 'domain-lookup': { h: '名前解決を使う(既定でON)', run: (c) => cfgDomainLookup(c, true) } } },
    enable: {
      h: 'enable のパスワード',
      k: {
        secret: { h: '暗号化して保存するパスワード', arg: '<パスワード>', run: cfgEnableSecret },
        password: { h: 'パスワード(secret を推奨)', arg: '<パスワード>', run: cfgEnableSecret },
      },
    },
    no: {
      h: '設定を取り消す',
      k: {
        ip: { h: 'IPの設定', k: { 'domain-lookup': { h: '名前解決を使わない', run: (c) => cfgDomainLookup(c, false) } } },
        enable: { h: 'enable のパスワードを消す', k: { secret: { h: 'secret を消す', run: cfgNoEnableSecret }, password: { h: 'password を消す', run: cfgNoEnableSecret } } },
      },
    },
    ...iosCommonConfigKeys(),
  };
  if (sw) {
    k.interface.k = { range: { h: '複数ポートをまとめて設定', arg: '<範囲 例: fa0/1 - 4>', run: cfgIfRange } };
    k.vlan = { h: 'VLANを作る/設定する', arg: '<VLAN番号 例: 10 / 10,20>', run: cfgVlan };
    Object.assign(k, iosDot1xConfigKeys(false));
    Object.assign(k.no.k, iosDot1xConfigKeys(true));
    k.monitor = { h: 'SPAN(ポートミラーリング)', k: { session: { h: 'セッション', arg: '<1> source|destination interface <ポート>', run: cfgMonitor } } };
    k.no.k.vlan = { h: 'VLANを消す', arg: '<VLAN番号>', run: cfgNoVlan };
    k.ip.k['default-gateway'] = { h: '管理用のデフォルトゲートウェイ', arg: '<IPアドレス>', run: cfgDefaultGateway };
    k.no.k.ip.k['default-gateway'] = { h: 'デフォルトゲートウェイを消す', arg: '<IPアドレス>', run: cfgNoDefaultGateway };
    k.no.k.interface = { h: 'SVI(interface vlan)・Port-channel を消す', arg: '<vlan 番号 | port-channel 番号>', run: cfgNoInterface };
    k.no.k.monitor = { h: 'SPANを消す', k: { session: { h: 'セッション', arg: '<1>', run: cfgNoMonitor } } };
    k['spanning-tree'] = {
      h: 'STP(スパニングツリー)の設定',
      k: {
        mode: {
          h: 'STP の種類',
          k: {
            pvst: { h: 'PVST+(VLAN ごとの STP。既定)', run: (c) => cfgStpMode(c, 'pvst') },
            'rapid-pvst': { h: 'Rapid PVST+(RSTP。切り替えが速い)', run: (c) => cfgStpMode(c, 'rapid-pvst') },
            mst: { h: 'MST(未対応)', run: (c) => cfgStpMode(c, 'mst') },
          },
        },
        vlan: { h: 'VLAN ごとの設定', arg: '<VLAN> priority <0-61440> | root primary|secondary', run: cfgStpVlan },
      },
    };
    const lbHelp = { 'src-mac': '送信元 MAC(既定)', 'dst-mac': '宛先 MAC', 'src-dst-mac': '送信元と宛先の MAC', 'src-ip': '送信元 IP', 'dst-ip': '宛先 IP', 'src-dst-ip': '送信元と宛先の IP' };
    k['port-channel'] = {
      h: 'EtherChannel 全体の設定',
      k: { 'load-balance': { h: '束のどの線を使うかの決め方', k: Object.fromEntries(window.NetLogic.EC_METHODS.map((m) => [m, { h: lbHelp[m], run: (c) => cfgEcLoadBalance(c, m) }])) } },
    };
    k.no.k['port-channel'] = { h: 'EtherChannel 全体の設定を戻す', k: { 'load-balance': { h: '既定(src-mac)に戻す', run: (c) => cfgEcLoadBalance(c, 'src-mac') } } };
    k.no.k['spanning-tree'] = { h: 'STP の設定を戻す', k: { vlan: { h: 'VLAN の STP を止める / priority を戻す', arg: '<VLAN> [priority|root]', run: cfgNoStpVlan } } };
  }
  if (!sw || l3) {
    k.ip.k.route = { h: '静的ルート', arg: '<宛先> <マスク> <ネクストホップ>', run: cfgIpRoute };
    k.ip.k.routing = { h: 'ルーティングを有効にする(既定でON)', run: () => Promise.resolve() };
    if (l3) {
      k.ip.k.routing = { h: 'ルーティングを有効にする(L3 スイッチは既定でOFF)', run: (c) => cfgIpRouting(c, true) };
      k.no.k.ip.k.routing = { h: 'ルーティングを止める(L2 スイッチと同じ動きに戻る)', run: (c) => cfgIpRouting(c, false) };
    }
    k.no.k.ip.k.route = { h: '静的ルートを消す', arg: '<宛先> <マスク> [ネクストホップ]', run: cfgNoIpRoute };
    if (!sw) k.no.k.interface = { h: 'サブインターフェースを消す', arg: '<名前 例: g0/0.10>', run: cfgNoInterface };
    k.router = { h: 'ルーティングプロトコルの設定', k: { ospf: { h: 'OSPF', arg: '<プロセスID 例: 1>', run: cfgRouterOspf } } };
    k.no.k.router = { h: 'ルーティングプロトコルを消す', k: { ospf: { h: 'OSPF', arg: '<プロセスID>', run: cfgNoRouterOspf } } };
    k['access-list'] = { h: '番号付きACL(1-99 標準 / 100-199 拡張)', arg: '<番号> permit|deny|remark ...', run: cfgAccessList };
    k.no.k['access-list'] = { h: 'ACL を消す(番号付きは全体が消える)', arg: '<番号>', run: cfgNoAccessList };
    k.ip.k['access-list'] = {
      h: '名前付きACL',
      k: {
        standard: { h: '標準ACL(送信元だけ見る)', arg: '<名前>', run: (c) => cfgIpAccessList(c, 'standard') },
        extended: { h: '拡張ACL(プロトコル・宛先・ポートも見る)', arg: '<名前>', run: (c) => cfgIpAccessList(c, 'extended') },
      },
    };
    k.no.k.ip.k['access-list'] = {
      h: '名前付きACLを消す',
      k: { standard: { h: '標準ACL', arg: '<名前>', run: cfgNoIpAccessList }, extended: { h: '拡張ACL', arg: '<名前>', run: cfgNoIpAccessList } },
    };
    const natSource = (stat, list) => ({ h: 'inside のアドレスを変換', k: { source: { h: '送信元を変換', k: { static: { h: '静的NAT(1対1)', arg: '<内側のIP> <外側のIP>', run: stat }, list: { h: 'ACL に当たるアドレスを変換', arg: '<ACL> interface <IF> overload | pool <名前> [overload]', run: list } } } } });
    k.ip.k.dhcp = {
      h: 'DHCP サーバー',
      k: {
        pool: { h: 'アドレスを配るプールを作る/設定する', arg: '<プール名>', run: cfgDhcpPool },
        'excluded-address': { h: '配らないアドレス(ルーターやサーバーの分)', arg: '<開始IP> [終了IP]', run: cfgDhcpExcluded },
      },
    };
    k.no.k.ip.k.dhcp = {
      h: 'DHCP サーバーの設定を消す',
      k: {
        pool: { h: 'プールを消す', arg: '<プール名>', run: cfgNoDhcpPool },
        'excluded-address': { h: '除外をやめる', arg: '<開始IP> [終了IP]', run: cfgNoDhcpExcluded },
      },
    };
    k.ipv6 = iosV6ConfigKey(false);
    k.no.k.ipv6 = iosV6ConfigKey(true);
    iosAddDhcpKey(k, 'relay', iosRelayInfoKey(false, false)); // js/snoop-ui.js
    iosAddDhcpKey(k.no.k, 'relay', iosRelayInfoKey(true, false));
    k.service = { h: 'サービスの設定', k: { dhcp: { h: 'DHCP サーバー/リレーを動かす(既定でON)', run: (c) => cfgServiceDhcp(c, true) } } };
    k.no.k.service = { h: 'サービスを止める', k: { dhcp: { h: 'DHCP サーバー/リレーを止める', run: (c) => cfgServiceDhcp(c, false) } } };
    k.ip.k.nat = {
      h: 'NAT',
      k: {
        inside: natSource(natStaticCmd, natListCmd),
        pool: { h: '変換に使うアドレスの範囲', arg: '<名前> <開始IP> <終了IP> netmask <マスク>', run: natPoolCmd },
      },
    };
    k.no.k.ip.k.nat = {
      h: 'NAT の設定を消す',
      k: {
        inside: natSource(noNatStatic, noNatList),
        pool: { h: 'プールを消す', arg: '<名前>', run: noNatPool },
      },
    };
    if (sw) {
      delete k.ip.k.nat;
      delete k.no.k.ip.k.nat;
      delete k.ipv6;
      delete k.no.k.ipv6;
    }
  }
  if (sw) {
    iosAddDhcpKey(k, 'snooping', iosSnoopConfigKey(false)); // js/snoop-ui.js
    iosAddDhcpKey(k.no.k, 'snooping', iosSnoopConfigKey(true));
    iosDaiConfigKeys(k); // js/arp-ui.js
    iosIpsgConfigKeys(k); // js/ipsg-ui.js
  }
  iosTimelogConfigKeys(k); // js/timelog-ui.js
  iosLoginConfigKeys(k, device); // js/login-ui.js
  iosSnmpConfigKeys(k); // js/snmp-ui.js
  iosQosConfigKeys(k, device); // js/qos-ui.js
  iosBackupConfigKeys(k); // js/backup-ui.js
  return { k };
}

// L3 スイッチのポート: L2 用のコマンドは switchport のポートだけ、L3 用は no switchport のポートだけで使える
function iosPortKindGuard(node, routed) {
  if (!node) return;
  if (node.run) {
    const { run } = node;
    node.run = (c) => {
      const po = c.st.mode === 'if' && c.st.po != null ? iosPo(c.device, c.st.po) : null;
      const list = routed ? iosCurL3(c) : [po, ...iosCurPorts(c)].filter(Boolean);
      const member = routed && list.find((p) => p.routed && p.channel);
      if (member) return iosOut(c.device, `% ${fullIfName(member.name)} は Port-channel${member.channel.group} のメンバーです。IP などの設定は interface port-channel ${member.channel.group} に入れます`);
      const bad = list.find((p) => Boolean(p.routed) !== routed);
      return bad ? iosPortKindError(c, bad, routed) : run(c);
    };
  }
  Object.values(node.k || {}).forEach((n) => iosPortKindGuard(n, routed));
}

async function iosPortKindError(c, port, needRouted) {
  const full = fullIfName(port.name);
  if (needRouted) {
    await iosOut(c.device, /address/i.test(c.line) ? '% IP addresses may not be configured on L2 links.' : `Command rejected: ${full} is a switching port.`);
    log(`💡 ${c.device.name} ${port.name} は L2 のポート(switchport)です。IP の設定を入れるなら、先に no switchport。VLAN のゲートウェイにするなら interface vlan に入れます`);
    return;
  }
  await iosOut(c.device, `Command rejected: ${full} not a switching port.`);
  log(`💡 ${c.device.name} ${port.name} は no switchport で L3 のポートになっています。VLAN や trunk の設定を入れるには、先に switchport と打って L2 に戻します`);
}

// no switchport(L3 のポートにする)/ switchport(L2 に戻す)
async function ifSwitchport(c, on) {
  const { device } = c;
  if (c.st.po != null) {
    const po = iosPo(device, c.st.po);
    if (!po || Boolean(po.routed) !== on) return;
    const n = setPoRouted(device, po, !on);
    iosApplied();
    if (n) log(`💡 ${device.name}: メンバーのポート ${n} 本も${on ? ' switchport(L2)' : ' no switchport(L3)'}に合わせました。実機では、先に物理ポートを ${on ? 'switchport' : 'no switchport'} にしてから channel-group に入れるのが確実です`);
    return;
  }
  const ports = iosCurPorts(c);
  const member = ports.find((p) => poKindConflict(device, p, !on));
  if (member) {
    await iosOut(device, `% ${fullIfName(member.name)} は Port-channel${member.channel.group}(${on ? 'L3' : 'L2'})のメンバーです`);
    log(`💡 束ごと切り替えるなら interface port-channel ${member.channel.group} で ${on ? 'switchport' : 'no switchport'}、このポートだけなら先に no channel-group で外します`);
    return;
  }
  const lines = [];
  ports.forEach((p) => {
    if (Boolean(p.routed) !== on) return;
    const up = iosStatus(device, p) === 'up';
    setPortRouted(p, !on);
    const full = fullIfName(p.name);
    if (up) lines.push(`%LINEPROTO-5-UPDOWN: Line protocol on Interface ${full}, changed state to down`, `%LINEPROTO-5-UPDOWN: Line protocol on Interface ${full}, changed state to up`);
  });
  iosApplied();
  if (lines.length) iosMsg(device, '', ...lines);
}

// メンバーのポートを、Port-channel と違う種類(L2 / L3)にしようとしているか
function poKindConflict(device, port, routed) {
  const po = port.channel ? iosPo(device, port.channel.group) : null;
  return Boolean(po) && Boolean(po.routed) !== routed;
}

// Port-channel とメンバー全部を L3 / L2 に切り替える。@returns 一緒に変わったメンバーの数
function setPoRouted(device, po, routed) {
  const members = device.ports.filter((p) => p.channel && p.channel.group === po.id && Boolean(p.routed) !== routed);
  [po, ...members].forEach((p) => setPortRouted(p, routed));
  return members.length;
}

// 切り替えると、反対側の設定(L3 なら IP・ACL など、L2 ならポートセキュリティ)は消える
function setPortRouted(p, routed) {
  if (routed) {
    p.routed = true;
    delete p.psec;
    delete p.dot1x;
    delete p.snoop;
    delete p.dai;
    delete p.ipsg;
    return;
  }
  delete p.routed;
  p.ip = '';
  p.mask = '';
  ['aclIn', 'aclOut', 'helpers', 'relayTrusted', 'hsrp'].forEach((key) => delete p[key]);
}

function iosInterfaceTree(device, mode) {
  const sw = device.type === 'switch';
  const l3 = window.NetLogic.isL3Switch(device);
  const cfg = iosConfigTree(device).k;
  const k = {
    description: { h: '説明を付ける', arg: '<説明>', run: ifDescription },
    shutdown: { h: 'ポートを止める', run: (c) => ifShutdown(c, true) },
    duplex: { h: 'デュプレックス(この画面では変化なし)', arg: '<auto|full|half>', run: ifNoop },
    speed: { h: '速度(この画面では変化なし)', arg: '<auto|10|100|1000>', run: ifNoop },
    interface: cfg.interface,
    no: {
      h: '設定を取り消す',
      k: {
        shutdown: { h: 'ポートを使えるようにする', run: (c) => ifShutdown(c, false) },
        description: { h: '説明を消す', arg: '<説明>', run: ifNoDescription },
      },
    },
    ...iosCommonConfigKeys(),
  };
  if (sw && mode === 'svi') {
    k.ip = { h: 'IPの設定', k: { address: { h: '管理用のIPアドレス', arg: '<IPアドレス> <サブネットマスク>', run: ifIpAddress } } };
    k.no.k.ip = { h: 'IPの設定', k: { address: { h: 'IPアドレスを消す', arg: '<IPアドレス> <マスク>', run: ifNoIpAddress } } };
  } else if (sw) {
    k.switchport = {
      h: 'スイッチポートの設定',
      k: {
        mode: {
          h: 'ポートのモード',
          k: {
            access: { h: 'アクセスポート(1つのVLAN)', run: (c) => spMode(c, 'access') },
            trunk: { h: 'トランクポート(複数VLANをタグ付きで通す)', run: (c) => spMode(c, 'trunk') },
            dynamic: { h: 'DTP(この画面は未対応)', arg: '<auto|desirable>', run: spUnsupported },
          },
        },
        access: { h: 'アクセスポートの設定', k: { vlan: { h: '所属VLAN', arg: '<VLAN番号>', run: spAccessVlan } } },
        trunk: {
          h: 'トランクポートの設定',
          k: {
            allowed: { h: '通すVLAN', k: { vlan: { h: '通すVLAN', arg: '<10,20 | add 30 | remove 20 | all | except 5 | none>', run: spAllowed } } },
            native: { h: 'ネイティブVLAN', k: { vlan: { h: 'タグなしで送るVLAN', arg: '<VLAN番号>', run: spNative } } },
            encapsulation: { h: 'カプセル化', k: { dot1q: { h: 'IEEE 802.1Q', run: ifNoop } } },
          },
        },
        nonegotiate: { h: 'DTPを送らない', run: ifNoop },
        'port-security': {
          h: 'ポートセキュリティ(つなげる MAC を決める)',
          run: (c) => psecEnable(c, true),
          k: {
            maximum: { h: '許可する MAC の数', arg: '<1-132>', run: (c) => psecMaximum(c, false) },
            'mac-address': { h: '許可する MAC', arg: '<H.H.H>', run: (c) => psecMac(c, 'static'), k: { sticky: { h: '覚えた MAC を設定に残す', arg: '[H.H.H]', run: (c) => psecMac(c, 'sticky') } } },
            violation: {
              h: '違反したときの動き',
              k: {
                protect: { h: '違反のフレームだけ捨てる(記録なし)', run: (c) => psecViolation(c, 'protect') },
                restrict: { h: '違反のフレームだけ捨てる(ログと数を残す)', run: (c) => psecViolation(c, 'restrict') },
                shutdown: { h: 'ポートを止める(err-disabled。既定)', run: (c) => psecViolation(c, 'shutdown') },
              },
            },
            aging: { h: '時間切れで消す設定(この画面は未対応)', arg: '<time 分>', run: psecAging },
          },
        },
      },
    };
    k['spanning-tree'] = {
      h: 'STP のポート設定',
      k: {
        portfast: { h: 'PortFast(PC 用。すぐ転送を始める)', run: (c) => ifPortfast(c, true), k: { disable: { h: 'PortFast をやめる', run: (c) => ifPortfast(c, false) } } },
        bpduguard: { h: 'BPDU ガード(スイッチがつながったら止める)', k: { enable: { h: '有効にする', run: (c) => ifBpduGuard(c, true) }, disable: { h: '無効にする', run: (c) => ifBpduGuard(c, false) } } },
        cost: { h: 'ポートのコスト', arg: '<1-200000000>', run: (c) => ifStpCost(c, false) },
        'port-priority': { h: 'ポートの優先度(16 刻み)', arg: '<0-240>', run: (c) => ifStpPriority(c, false) },
      },
    };
    Object.assign(k, iosDot1xIfKeys(false));
    Object.assign(k.no.k, iosDot1xIfKeys(true));
    k['channel-group'] = { h: 'EtherChannel に入れる', arg: '<1-6> mode active|passive|desirable|auto|on', run: ifChannelGroup };
    k['channel-protocol'] = { h: 'EtherChannel のプロトコル(mode で決まる)', arg: '<lacp|pagp>', run: ifNoop };
    k.no.k['spanning-tree'] = {
      h: 'STP のポート設定を戻す',
      k: {
        portfast: { h: 'PortFast をやめる', run: (c) => ifPortfast(c, false) },
        bpduguard: { h: 'BPDU ガードをやめる', run: (c) => ifBpduGuard(c, false) },
        cost: { h: 'コストを既定に戻す', run: (c) => ifStpCost(c, true) },
        'port-priority': { h: '優先度を 128 に戻す', run: (c) => ifStpPriority(c, true) },
      },
    };
    k.no.k['channel-group'] = { h: 'EtherChannel から外す', run: ifNoChannelGroup };
    k.no.k.switchport = {
      h: 'スイッチポートの設定を戻す',
      k: {
        'port-security': {
          h: 'ポートセキュリティをやめる',
          run: (c) => psecEnable(c, false),
          k: {
            maximum: { h: '1 に戻す', arg: '[数]', run: (c) => psecMaximum(c, true) },
            'mac-address': { h: '登録した MAC を消す', arg: '<H.H.H>', run: (c) => psecNoMac(c, 'static'), k: { sticky: { h: 'sticky をやめる / sticky の MAC を消す', arg: '[H.H.H]', run: (c) => psecNoMac(c, 'sticky') } } },
            violation: { h: 'shutdown に戻す', arg: '[モード]', run: (c) => psecViolation(c, 'shutdown') },
          },
        },
        mode: { h: 'access に戻す', arg: '<access|trunk>', run: (c) => spMode(c, 'access') },
        access: { h: 'アクセスVLAN', k: { vlan: { h: 'VLAN 1 に戻す', arg: '<VLAN番号>', run: spNoAccessVlan } } },
        trunk: {
          h: 'トランク',
          k: {
            allowed: { h: '通すVLAN', k: { vlan: { h: 'all に戻す', arg: '<一覧>', run: spNoAllowed } } },
            native: { h: 'ネイティブVLAN', k: { vlan: { h: '1 に戻す', arg: '<VLAN番号>', run: spNoNative } } },
          },
        },
      },
    };
  }
  if (!sw || l3) {
    k.ip = {
      h: 'IPの設定',
      k: {
        address: { h: 'IPアドレスを付ける', arg: '<IPアドレス> <サブネットマスク>', run: ifIpAddress },
        'access-group': { h: 'ACL をこのインターフェースに付ける', arg: '<ACL> in|out', run: ifAccessGroup },
        nat: { h: 'NAT の内側/外側', k: { inside: { h: '内側(プライベート側)', run: (c) => ifNat(c, 'inside') }, outside: { h: '外側(インターネット側)', run: (c) => ifNat(c, 'outside') } } },
        'helper-address': { h: 'DHCP リレー(ブロードキャストをこの DHCP サーバーへ中継)', arg: '<DHCP サーバーのIP>', run: ifHelper },
      },
    };
    k.no.k.ip = {
      h: 'IPの設定',
      k: {
        address: { h: 'IPアドレスを消す', arg: '<IPアドレス> <マスク>', run: ifNoIpAddress },
        'access-group': { h: 'ACL を外す', arg: '[ACL] in|out', run: ifNoAccessGroup },
        nat: { h: 'NAT の内側/外側をやめる', k: { inside: { h: '内側をやめる', run: (c) => ifNat(c, '') }, outside: { h: '外側をやめる', run: (c) => ifNat(c, '') } } },
        'helper-address': { h: 'DHCP リレーをやめる', arg: '[IPアドレス]', run: ifNoHelper },
      },
    };
    k.ipv6 = iosV6IfKey(false);
    k.no.k.ipv6 = iosV6IfKey(true);
    iosAddDhcpKey(k, 'relay', iosRelayInfoKey(false, true));
    iosAddDhcpKey(k.no.k, 'relay', iosRelayInfoKey(true, true));
    k.standby = {
      h: 'HSRP(ゲートウェイの二重化)',
      arg: '<グループ番号> ip <仮想IP> | priority <0-255> | preempt | track <IF> [減らす値]',
      run: (c) => ifStandby(c, false),
      k: { version: { h: 'HSRP のバージョン', arg: '<1|2>', run: ifStandbyVersion } },
    };
    k.no.k.standby = {
      h: 'HSRP の設定を消す',
      arg: '<グループ番号> [ip | priority | preempt | track <IF>]',
      run: (c) => ifStandby(c, true),
      k: { version: { h: 'バージョン 1 に戻す', run: ifNoStandbyVersion } },
    };
    if (mode === 'subif') {
      k.encapsulation = { h: 'カプセル化', k: { dot1Q: { h: 'IEEE 802.1Q(VLANタグ)', arg: '<VLAN番号>', run: ifEncapsulation } } };
    }
    if (sw) {
      delete k.ip.k.nat;
      delete k.no.k.ip.k.nat;
      delete k.ipv6;
      delete k.no.k.ipv6;
      if (mode !== 'svi') {
        [k.switchport, k['spanning-tree'], k.authentication, k.dot1x, k.no.k.switchport, k.no.k['spanning-tree'], k.no.k.authentication, k.no.k.dot1x].forEach((n) => iosPortKindGuard(n, false));
        [k.ip, k.no.k.ip, k.standby, k.no.k.standby].forEach((n) => iosPortKindGuard(n, true));
        k.switchport.run = (c) => ifSwitchport(c, true);
        k.switchport.h = 'スイッチポートの設定(だけで打つと L2 のポートに戻す)';
        k.no.k.switchport.run = (c) => ifSwitchport(c, false);
        k.no.k.switchport.h = 'L3 のポート(routed port)にする / スイッチポートの設定を戻す';
      }
    }
  }
  if (sw && mode !== 'svi') { // 上の「L3 のポートだけ」の制限を付けた後に足す(js/snoop-ui.js)
    const [on, off] = [iosSnoopIfKey(false), iosSnoopIfKey(true)];
    if (l3) [on, off].forEach((n) => iosPortKindGuard(n, false));
    iosAddDhcpKey(k, 'snooping', on);
    iosAddDhcpKey(k.no.k, 'snooping', off);
    iosDaiIfKeys(k, l3 ? (n) => iosPortKindGuard(n, false) : null); // js/arp-ui.js
    iosIpsgIfKeys(k, l3 ? (n) => iosPortKindGuard(n, false) : null); // js/ipsg-ui.js
  }
  iosQosIfKeys(k, device, mode); // js/qos-ui.js
  return { k };
}

function iosVlanTree() {
  return {
    k: {
      name: { h: 'VLANの名前', arg: '<名前>', run: vlanName },
      no: { h: '設定を取り消す', k: { name: { h: '名前を既定に戻す', run: vlanNoName } } },
      ...iosCommonConfigKeys(),
    },
  };
}

function iosRouterTree() {
  return {
    k: {
      network: { h: 'OSPFを動かすネットワーク', arg: '<アドレス> <ワイルドカード> area <エリア>', run: ospfNetwork },
      'router-id': { h: 'ルーターID', arg: '<A.B.C.D>', run: ospfRouterIdCmd },
      'passive-interface': { h: 'Helloを送らないインターフェース', arg: '<インターフェース名>', run: (c) => ospfPassive(c, true) },
      'default-information': { h: 'デフォルトルートを配る', k: { originate: { h: '自分のデフォルトルートをOSPFで配る', run: (c) => ospfDefaultOriginate(c, true) } } },
      'log-adjacency-changes': { h: 'ネイバーの変化をログに出す(既定でON)', run: ifNoop },
      'auto-cost': { h: '参照帯域幅(この画面では変化なし)', arg: '<reference-bandwidth 値>', run: ifNoop },
      no: {
        h: '設定を取り消す',
        k: {
          network: { h: 'network を消す', arg: '<アドレス> <ワイルドカード> area <エリア>', run: ospfNoNetwork },
          'router-id': { h: 'ルーターIDを自動に戻す', arg: '<A.B.C.D>', run: ospfNoRouterId },
          'passive-interface': { h: 'passive を解除', arg: '<インターフェース名>', run: (c) => ospfPassive(c, false) },
          'default-information': { h: 'デフォルトルートを配らない', k: { originate: { h: '配らない', run: (c) => ospfDefaultOriginate(c, false) } } },
        },
      },
      ...iosCommonConfigKeys(),
    },
  };
}

function iosTree(device, mode) {
  if (mode === 'user') return iosExecTree(device, false);
  if (mode === 'priv') return iosExecTree(device, true);
  if (mode === 'config') return iosConfigTree(device);
  if (mode === 'vlan') return iosVlanTree(device);
  if (mode === 'router') return iosRouterTree(device);
  if (mode === 'nacl-std') return iosAclTree('standard');
  if (mode === 'nacl-ext') return iosAclTree('extended');
  if (mode === 'dhcp') return iosDhcpPoolTree();
  if (mode === 'radius') return iosRadiusTree();
  if (mode === 'arp-nacl') return iosArpAclTree();
  if (mode === 'line') return iosLineTree(); // js/login-ui.js
  if (mode === 'cmap') return iosClassMapTree(); // js/qos-ui.js
  if (mode === 'pmap' || mode === 'pmap-c') return iosPolicyTree(mode);
  return iosInterfaceTree(device, mode);
}

function iosTokens(line) {
  const toks = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(line))) toks.push({ t: m[0], at: m.index });
  return toks;
}

function iosMatch(node, word) {
  const w = word.toLowerCase();
  const keys = Object.keys(node.k || {});
  const exact = keys.find((k) => k.toLowerCase() === w);
  return exact ? [exact] : keys.filter((k) => k.toLowerCase().startsWith(w));
}

// 木をたどる。{ node, i(使ったトークン数), error: invalid|ambiguous|incomplete }
function iosWalk(root, toks) {
  let node = root;
  let i = 0;
  while (i < toks.length && node.k) {
    const cands = iosMatch(node, toks[i].t);
    if (cands.length === 1) {
      node = node.k[cands[0]];
      i++;
      continue;
    }
    if (cands.length > 1) return { node, i, error: 'ambiguous' };
    if (node.arg) break;
    return { node, i, error: 'invalid' };
  }
  if (i < toks.length && !node.k && !node.arg) return { node, i, error: 'invalid' };
  if (!node.run) return { node, i, error: 'incomplete' };
  return { node, i };
}

// ---- 実行 ----

async function iosError(c, w) {
  const { device, st } = c;
  if (device.type === 'switch' && !device.layer3 && iosInConfig(st) && /^\s*(no\s+)?(ip\s+rout\w*\b|switchport\s*$|router\s)/i.test(c.line)) {
    log(`💡 ${device.name} は L2 スイッチなので、ルーティングの設定はできません。左の部品から「L3 スイッチ」を置くと使えます`);
  }
  if (w.error === 'ambiguous') return iosOut(device, `% Ambiguous command:  "${c.line.trim()}"`);
  if (w.error === 'incomplete') return iosOut(device, '% Incomplete command.');
  // EXECモードで知らない単語 → IOS はホスト名とみなして名前解決しようとする
  if (!iosInConfig(st) && !c.viaDo && w.i === 0) {
    const word = c.toks[0].t;
    if (device.ios.domainLookup) {
      await iosOut(device, `Translating "${word}"...domain server (255.255.255.255)`);
      log(`💡 ${device.name}: IOS は知らないコマンドをホスト名とみなして名前解決を試みます(待たされる)。設定モードで no ip domain-lookup にすると、すぐエラーになります`);
      await printLines(device, [{ text: '% Unknown command or computer name, or unable to find computer address', delay: 2500 }]);
      return null;
    }
    return iosOut(device, '% Unknown command or computer name, or unable to find computer address');
  }
  return iosOut(device, ...iosCaret(c, w.i));
}

// "show run | include xxx" の | 以降(include / exclude / begin / section)
function iosParsePipe(line) {
  const m = line.match(/^(.*?)\s\|\s*(\S+)\s*(.*)$/);
  if (!m) return { line, filter: null };
  const kinds = ['include', 'exclude', 'begin', 'section'];
  const kind = kinds.find((k) => k.startsWith(m[2].toLowerCase()));
  return { line: m[1], filter: kind ? { kind, re: m[3] } : { kind: null } };
}

function iosApplyPipe(lines, filter) {
  let re;
  try {
    re = new RegExp(filter.re, 'i');
  } catch (e) {
    re = { test: (t) => t.toLowerCase().includes(filter.re.toLowerCase()) };
  }
  if (filter.kind === 'include') return lines.filter((t) => re.test(t));
  if (filter.kind === 'exclude') return lines.filter((t) => !re.test(t));
  if (filter.kind === 'begin') {
    const i = lines.findIndex((t) => re.test(t));
    return i < 0 ? [] : lines.slice(i);
  }
  // section: 一致した行と、その下の字下げされた行
  const res = [];
  let inSec = false;
  lines.forEach((t) => {
    if (!/^\s/.test(t)) inSec = re.test(t);
    if (inSec) res.push(t);
  });
  return res;
}

async function iosExecute(device, rawLine, pw) {
  const cs = getConsole(device);
  const { line, filter } = iosParsePipe(rawLine);
  if (filter && (!filter.kind || !filter.re)) {
    await iosOut(device, filter.kind ? '% Incomplete command.' : "% Invalid input detected at '^' marker.  (| の後は include / exclude / begin / section)");
    return;
  }
  const start = cs.lines.length;
  await iosExecuteLine(device, line, pw);
  if (filter) {
    const added = cs.lines.splice(start).map((l) => (typeof l === 'string' ? l : l.text));
    cs.lines.push(...iosApplyPipe(added, filter));
  }
}

async function iosExecuteLine(device, line, pw) {
  const st = iosState(device);
  const toks = iosTokens(line);
  const c = { device, st, cs: getConsole(device), line, pw, toks, base: 0 };
  let w = iosWalk(iosTree(device, st.mode), toks);
  // サブモードでグローバル設定のコマンドを打ったら、グローバル設定モードに出て実行する(IOS と同じ)
  if (w.error === 'invalid' && IOS_SUB_MODES.includes(st.mode)) {
    const g = iosWalk(iosConfigTree(device), toks);
    if (!g.error) {
      st.mode = 'config';
      w = g;
    }
  }
  if (w.error) {
    await iosError(c, w);
    return;
  }
  c.base = w.i;
  c.rest = toks.slice(w.i).map((x) => x.t);
  await w.node.run(c);
}

async function iosHelp(device, text) {
  const st = iosState(device);
  const tree = iosTree(device, st.mode);
  const toks = iosTokens(text);
  const partial = text !== '' && !/\s$/.test(text);
  const walkToks = partial ? toks.slice(0, -1) : toks;
  const w = iosWalk(tree, walkToks);
  if (w.error === 'invalid' || w.error === 'ambiguous') {
    await iosOut(device, '% Unrecognized command');
    return;
  }
  const node = w.node;
  if (w.i < walkToks.length) {
    await iosOut(device, `  ${node.arg || 'WORD'}`, '  <cr>');
    return;
  }
  const keys = Object.keys(node.k || {}).sort();
  if (partial) {
    const prefix = toks[toks.length - 1].t.toLowerCase();
    const hits = keys.filter((k) => k.toLowerCase().startsWith(prefix));
    if (!hits.length && !node.arg) {
      await iosOut(device, '% Unrecognized command');
      return;
    }
    await iosOut(device, hits.length ? hits.join('  ') : `  ${node.arg}`);
    return;
  }
  const lines = keys.map((k) => `  ${padEndW(k, 17)}${node.k[k].h || ''}`);
  if (node.arg) lines.push(`  ${node.arg}`);
  if (node.run && walkToks.length) lines.push('  <cr>');
  await iosOut(device, ...lines);
}

// Tab 補完: 補完後の文字列 / null
function iosComplete(device, text) {
  if (!text || /\s$/.test(text)) return null;
  const st = iosState(device);
  const toks = iosTokens(text);
  const w = iosWalk(iosTree(device, st.mode), toks.slice(0, -1));
  if (w.error === 'invalid' || w.error === 'ambiguous' || w.i < toks.length - 1) return null;
  const last = toks[toks.length - 1];
  const hits = iosMatch(w.node, last.t);
  if (hits.length !== 1) return null;
  return `${text.slice(0, last.at)}${hits[0]} `;
}

// 入力欄で ? を押したとき(Enter を待たずにヘルプを出す)
async function iosHelpKey(device, text) {
  const cs = getConsole(device);
  if (cs.busy) return;
  cs.lines.push({ text: `${iosPrompt(device)}${text}?`, cls: 'c-prompt' });
  cs.busy = true;
  try {
    await iosHelp(device, text);
  } finally {
    cs.busy = false;
    paintConsole(device);
  }
}

// Ctrl+Z: 設定モードから特権EXECへ
function iosCtrlZ(device) {
  const cs = getConsole(device);
  const st = iosState(device);
  if (cs.busy || !iosInConfig(st)) return;
  cs.lines.push({ text: `${iosPrompt(device)}^Z`, cls: 'c-prompt' });
  st.mode = 'priv';
  iosMsg(device, `%SYS-5-CONFIG_I: Configured from console by ${configBy(device)}`);
  paintConsole(device);
}

async function runIosCommand(device, raw) {
  const cs = getConsole(device);
  const st = iosState(device);
  if (cs.busy) return;

  // enable のパスワード入力中(入力した文字は表示しない)
  if (st.pending === 'enable') {
    cs.lines.push({ text: 'Password: ', cls: 'c-prompt' });
    if (fakeMd5Crypt(raw.trim()) === enableHash(device.ios.enableSecret)) {
      st.pending = null;
      st.mode = 'priv';
    } else if (++st.tries >= 3) {
      st.pending = null;
      cs.lines.push('% Bad secrets');
      log(`❌ ${device.name}: enable のパスワードが3回違いました`);
    }
    paintConsole(device);
    focusConsole(device);
    return;
  }

  // コマンドの途中で聞かれたことへの答え(Output Interface: など)
  if (st.pending && st.pending.run) {
    const ask = st.pending;
    st.pending = null;
    cs.lines.push({ text: ask.secret ? ask.text : ask.text + raw.trim(), cls: 'c-prompt' });
    cs.busy = true;
    cs.stop = false;
    try {
      await ask.run(raw.trim());
    } finally {
      cs.busy = false;
      cs.stop = false;
      paintConsole(device);
      focusConsole(device);
    }
    return;
  }

  const line = raw.replace(/\s+$/, '');
  const prompt = iosPrompt(device);
  if (line.endsWith('?')) {
    await iosHelpKey(device, line.slice(0, -1));
    setConsoleInput(device, line.slice(0, -1));
    return;
  }
  cs.lines.push({ text: prompt + line, cls: 'c-prompt' });
  if (!line.trim()) {
    paintConsole(device);
    return;
  }
  cs.history.push(line.trim());
  cs.histIdx = cs.history.length;
  cs.busy = true;
  cs.stop = false;
  paintConsole(device);
  const simBefore = sim.jobs;
  syslogSimJob = null;
  snmpSimJob = null;
  const ospfBefore = iosOspfSnapshot(device);
  const ecBefore = device.type === 'switch' ? iosEcSnapshot() : null;
  try {
    await iosExecute(device, line, textWidth(prompt));
    const adj = iosOspfDiff(device, ospfBefore);
    if (adj.length) iosMsg(device, ...adj);
    if (ecBefore) {
      const ec = iosEcDiff(device, ecBefore);
      if (ec.length) iosMsg(device, ...ec);
    }
    syslogSimAfter(device, simBefore); // js/timelog-ui.js
  } finally {
    if (cs.lines.length > 600) cs.lines.splice(0, cs.lines.length - 600);
    cs.busy = false;
    cs.stop = false;
    paintConsole(device);
    focusConsole(device);
  }
}

// クイックボタン: 設定モード中の show は do を付けて実行する
function iosQuickCommand(device, cmd) {
  const st = iosState(device);
  if (iosInConfig(st) && /^show /.test(cmd)) return `do ${cmd}`;
  return cmd;
}

// ---- EXEC のコマンド ----

async function iosEnable(c) {
  if (c.st.mode !== 'user') return;
  if (c.device.ios.enableSecret) {
    c.st.pending = 'enable';
    c.st.tries = 0;
    return;
  }
  if (c.cs.session) { // リモートからは、enable secret が無いと上がれない
    await iosOut(c.device, '% No password set');
    log(`💡 ${c.device.name}: enable secret が決まっていないので、リモートからは特権モード(#)に上がれません。コンソールで enable secret を入れるか、ユーザーを privilege 15 にします`);
    return;
  }
  c.st.mode = 'priv';
}

async function iosDisable(c) {
  c.st.mode = 'user';
}

async function iosLogout(c) {
  if (c.cs.session) {
    closeRemote(c.cs.session, 'exit'); // js/login-ui.js
    return;
  }
  Object.assign(c.st, { mode: 'user', user: '', priv: 1 });
  await iosOut(c.device, '', '', `${c.device.name} con0 is now available`, '', '', '', 'Press RETURN to get started.', '');
  consoleLogin(c.device, c.cs);
}

async function iosConfigure(c) {
  c.st.mode = 'config';
  await iosOut(c.device, 'Enter configuration commands, one per line.  End with CNTL/Z.');
}

function iosEnd(c) {
  c.st.mode = 'priv';
  iosMsg(c.device, `%SYS-5-CONFIG_I: Configured from console by ${configBy(c.device)}`);
  return Promise.resolve();
}

function iosExit(c) {
  if (c.st.mode === 'config') return iosEnd(c);
  c.st.mode = c.st.mode === 'pmap-c' ? 'pmap' : 'config';
  return Promise.resolve();
}

async function iosDo(c) {
  const toks = c.toks.slice(c.base);
  const w = iosWalk(iosExecTree(c.device, true), toks);
  const sub = { ...c, toks, base: 0, viaDo: true };
  if (w.error) {
    await iosError(sub, w);
    return;
  }
  sub.base = w.i;
  sub.rest = toks.slice(w.i).map((x) => x.t);
  await w.node.run(sub);
}

async function iosWrite(c) {
  c.device.ios.startup = iosRunningConfig(c.device);
  autoSave();
  await printLines(c.device, [{ text: 'Building configuration...' }, { text: '[OK]', delay: 600 }]);
}

function iosParseTarget(c) {
  const target = c.rest[0];
  if (!target) return { error: 'incomplete' };
  if (!window.NetLogic.isValidIp(target)) return { error: 'name', target };
  let count = 5;
  for (let i = 1; i < c.rest.length; i++) {
    const a = c.rest[i].toLowerCase();
    if ('repeat'.startsWith(a) && a.length >= 1) count = Math.min(100, Math.max(1, Number(c.rest[++i]) || 5));
  }
  return { ip: target, count };
}

async function iosNameError(c, target) {
  if (c.device.ios.domainLookup) {
    await iosOut(c.device, `Translating "${target}"...domain server (255.255.255.255)`);
    await printLines(c.device, [{ text: '% Unrecognized host or address, or protocol not running.', delay: 2000 }]);
    log(`💡 ${c.device.name}: このシミュレーターのルーター/スイッチは名前解決できません。IPアドレスで指定してください`);
  } else {
    await iosOut(c.device, '% Unrecognized host or address, or protocol not running.');
  }
}

async function iosPing(c) {
  const { device, cs, st } = c;
  if (await iosV6Reach(c, iosPing6)) return;
  const t = iosParseTarget(c);
  if (t.error === 'incomplete') {
    await iosOut(device, '% Incomplete command.  (例: ping 192.168.1.1)');
    return;
  }
  if (t.error === 'name') {
    await iosNameError(c, t.target);
    return;
  }
  await iosOut(device, 'Type escape sequence to abort.', `Sending ${t.count}, 100-byte ICMP Echos to ${t.ip}, timeout is 2 seconds:`);

  refreshDhcp();
  const r = window.NetLogic.routerPing(state.devices, state.connections, device.id, t.ip);
  simStart([{ type: 'icmp', srcId: device.id, dstIp: t.ip }]);
  log(`📡 ${device.name}# ping ${t.ip}`);
  showPingResult(r);

  // ARP を引く前の1発目は落ちる(IOS でおなじみの .!!!!)
  const nextHop = r.hops && r.hops.length ? r.hops[0].ip : t.ip;
  const firstDrop = r.success && !r.self && !iosArpKnown(device, nextHop);
  if (r.success) st.arp.add(nextHop);

  cs.lines.push('');
  const rtts = [];
  let sent = 0;
  for (let i = 0; i < t.count; i++) {
    const ok = r.success && !(firstDrop && i === 0);
    if (await waitOrStop(cs, ok ? 150 : 700)) break;
    sent++;
    if (ok) rtts.push(r.self ? 1 : 1 + Math.floor(Math.random() * 3));
    // ACL で止められたときは、止めたルーターが unreachable を返すので U(実機と同じ)
    cs.lines[cs.lines.length - 1] += ok ? '!' : r.aclDenied ? 'U' : '.';
    paintConsole(device);
  }
  if (!sent) cs.lines.pop();
  const pct = sent ? Math.floor((rtts.length / sent) * 100) : 0;
  let summary = `Success rate is ${pct} percent (${rtts.length}/${sent})`;
  if (rtts.length) {
    const avg = Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length);
    summary += `, round-trip min/avg/max = ${Math.min(...rtts)}/${avg}/${Math.max(...rtts)} ms`;
  }
  await iosOut(device, summary);
  if (r.aclDenied) log('💡 「U」は、途中のルーターが ACL で止めて「到達できません(unreachable)」を返したしるしです');
  if (firstDrop) log(`💡 1発目の「.」は、${nextHop} のMACアドレスをARPで調べている間に1つ目のパケットを捨てたためです(2回目からは !!!!!)`);
}

async function iosTraceroute(c) {
  const { device, cs } = c;
  if (await iosV6Reach(c, iosTrace6)) return;
  const t = iosParseTarget(c);
  if (t.error === 'incomplete') {
    await iosOut(device, '% Incomplete command.  (例: traceroute 192.168.1.1)');
    return;
  }
  if (t.error === 'name') {
    await iosNameError(c, t.target);
    return;
  }
  await iosOut(device, 'Type escape sequence to abort.', `Tracing the route to ${t.ip}`, 'VRF info: (vrf in name/id, vrf out name/id)');
  refreshDhcp();
  const r = window.NetLogic.routerPing(state.devices, state.connections, device.id, t.ip);
  log(`🧭 ${device.name}# traceroute ${t.ip}: ${r.hops.map((h) => `${h.name}(${h.ip})`).join(' → ') || '(応答なし)'}`);
  if (!r.success) log(`❌ ${r.message}`);
  animatePing(r.devicePath, r.success, true);
  const ms = () => `${Math.floor(Math.random() * 3)} msec`;
  let n = 0;
  for (const h of r.hops) {
    n++;
    if (await waitOrStop(cs, 400)) break;
    cs.lines.push(`  ${n} ${h.ip} ${ms()} ${ms()} ${ms()}`);
    paintConsole(device);
  }
  if (!r.success && !cs.stop) {
    for (let k = 0; k < 3; k++) {
      n++;
      if (await waitOrStop(cs, 900)) break;
      cs.lines.push(`  ${n}  *  *  * `);
      paintConsole(device);
    }
    if (!cs.stop) cs.lines.push('  (この先も 30 ホップまで * が続くため省略。Ctrl+Shift+6 で中断するのと同じ)');
  }
  paintConsole(device);
}

function iosArpKnown(device, ip) {
  const st = iosState(device);
  if (st.arp.has(ip)) return true;
  // このルーターをデフォルトゲートウェイにしている PC/サーバーは、ARP でお互いを知っている扱い
  const myIps = window.NetLogic.l3Interfaces(device).map((i) => i.ip);
  return state.devices.some((d) => isHostDevice(d) && d.ports[0].ip === ip && myIps.includes(d.gateway));
}

// ---- show ----

async function showIpIntBrief(c) {
  const { device } = c;
  const N = window.NetLogic;
  const row = (name, ip, method, status, proto) => `${padEndW(name, 23)}${padEndW(ip, 16)}YES ${padEndW(method, 7)}${padEndW(status, 22)}${proto}`;
  const word = (s) => (s === 'admin' ? ['administratively down', 'down'] : s === 'up' ? ['up', 'up'] : ['down', 'down']);
  const lines = [`${padEndW('Interface', 23)}${padEndW('IP-Address', 16)}OK? Method Status                Protocol`];
  device.ports.forEach((p) => {
    const s = iosStatus(device, p);
    const ok = (device.type === 'router' || p.routed) && N.isValidIp(p.ip);
    lines.push(row(fullIfName(p.name), ok ? p.ip : 'unassigned', ok ? 'manual' : 'unset', ...(s === 'up' && N.dot1xBlocked(p) ? ['up', 'down'] : word(s))));
    if (device.type === 'router') {
      device.subinterfaces.filter((x) => x.parentPort === p.id)
        .sort((a, b) => N.subifNum(a) - N.subifNum(b))
        .forEach((x) => {
          const sok = N.isValidIp(x.ip);
          const [st, pr] = word(s);
          lines.push(row(`${fullIfName(p.name)}.${N.subifNum(x)}`, sok ? x.ip : 'unassigned', sok ? 'manual' : 'unset', st, Number.isInteger(x.vlan) ? pr : 'down'));
        });
    }
  });
  if (device.type === 'switch') {
    device.portChannels.forEach((po) => {
      const ok = po.routed && N.isValidIp(po.ip);
      lines.push(row(`Port-channel${po.id}`, ok ? po.ip : 'unassigned', ok ? 'manual' : 'unset', ...word(iosStatus(device, { id: `po${po.id}` }))));
    });
    device.svis.forEach((v) => {
      const s = N.sviStatus(state.devices, state.connections, device, v);
      const [st, pr] = s === 'admin' ? ['administratively down', 'down'] : s === 'up' ? ['up', 'up'] : s === 'updown' ? ['up', 'down'] : ['down', 'down'];
      const ok = N.isValidIp(v.ip);
      lines.push(row(`Vlan${v.vlan}`, ok ? v.ip : 'unassigned', ok ? 'manual' : 'unset', st, pr));
    });
  }
  await iosOut(device, ...lines);
}

function classfulOf(ip) {
  const N = window.NetLogic;
  const first = Number(ip.split('.')[0]);
  const len = first < 128 ? 8 : first < 192 ? 16 : 24;
  const mask = len === 8 ? 0xff000000 : len === 16 ? 0xffff0000 : 0xffffff00;
  return { net: N.intToIp((N.ipToInt(ip) & mask) >>> 0), len };
}

async function showIpRoute(c) {
  const { device } = c;
  const N = window.NetLogic;
  if (!N.canRoute(device)) {
    const gw = device.ios.defaultGateway;
    await iosOut(device, `Default gateway is ${N.isValidIp(gw) ? gw : 'not set'}`, '', 'Host               Gateway           Last Use    Total Uses  Interface', 'ICMP redirect cache is empty');
    log(`💡 ${device.name} は ip routing が無効なので、ルーティングテーブルがありません。設定モードで ip routing を入れます(L3 スイッチは最初 OFF)`);
    return;
  }
  const entries = N.routingTable(state.devices, state.connections, device.id);
  const def = entries.find((e) => e.code === 'S*') || entries.find((e) => e.code === 'O*E2');
  const lines = [
    'Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP',
    '       D - EIGRP, EX - EIGRP external, O - OSPF, IA - OSPF inter area',
    '       E1 - OSPF external type 1, E2 - OSPF external type 2',
    '       * - candidate default, U - per-user static route, o - ODR',
    '',
    def ? `Gateway of last resort is ${def.nextHop} to network 0.0.0.0` : 'Gateway of last resort is not set',
    '',
  ];
  const text = (e) => {
    if (e.code === 'C' || e.code === 'L') return `is directly connected, ${fullIfName(e.iface)}`;
    if (e.ad === 110) return `[110/${e.metric}] via ${e.nextHop}, 00:00:${String(10 + (N.ipToInt(e.network) % 50)).padStart(2, '0')}, ${fullIfName(e.iface)}`;
    return `[1/0] via ${e.nextHop}`;
  };
  if (def) lines.push(`${def.code.padEnd(6)}0.0.0.0/0 ${text(def)}`);
  const groups = new Map();
  entries.filter((e) => e !== def).forEach((e) => {
    const cf = classfulOf(e.network);
    const key = cf.net;
    if (!groups.has(key)) groups.set(key, { cf, list: [] });
    groups.get(key).list.push(e);
  });
  [...groups.values()]
    .sort((a, b) => N.ipToInt(a.cf.net) - N.ipToInt(b.cf.net))
    .forEach(({ cf, list }) => {
      list.sort((a, b) => N.ipToInt(a.network) - N.ipToInt(b.network) || N.maskLength(a.mask) - N.maskLength(b.mask));
      const lens = new Set(list.map((e) => N.maskLength(e.mask)));
      if (list.length === 1 && N.maskLength(list[0].mask) === cf.len) {
        const e = list[0];
        lines.push(`${e.code.padEnd(6)}${e.network}/${N.maskLength(e.mask)} ${text(e)}`);
        return;
      }
      if (lens.size === 1) {
        lines.push(`      ${cf.net}/${[...lens][0]} is subnetted, ${list.length} subnets`);
      } else {
        lines.push(`      ${cf.net}/${cf.len} is variably subnetted, ${list.length} subnets, ${lens.size} masks`);
      }
      list.forEach((e) => lines.push(`${e.code.padEnd(9)}${e.network}/${N.maskLength(e.mask)} ${text(e)}`));
    });
  const missing = (device.staticRoutes || []).filter((rt) => [rt.network, rt.mask, rt.nextHop].every(N.isValidIp)
    && !entries.some((e) => e.ad === 1 && e.nextHop === rt.nextHop && e.network === rt.network && e.mask === rt.mask));
  if (missing.length) {
    lines.push('', `※ ip route ${missing[0].network} ${missing[0].mask} ${missing[0].nextHop} などはテーブルに載っていません(ネクストホップが、up しているインターフェースのセグメントにありません)`);
  }
  await iosOut(device, ...lines);
}

async function showArp(c) {
  const { device } = c;
  const all = window.NetLogic.routerArp(state.devices, state.connections, device.id);
  const list = all.filter((x) => x.own || iosArpKnown(device, x.ip));
  const lines = [`Protocol  ${padEndW('Address', 17)}Age (min)  Hardware Addr   Type   Interface`];
  list.forEach((x) => {
    lines.push(`Internet  ${padEndW(x.ip, 17)}${(x.own ? '-' : '0').padStart(9)}   ${padEndW(ciscoMac(x.mac), 16)}ARPA   ${fullIfName(x.ifName)}`);
  });
  if (list.length < all.length) lines.push('', '※ まだ通信していない相手は載りません(このルーターから ping すると増えます)');
  await iosOut(device, ...lines);
}

async function showCdpNeighbors(c) {
  const { device } = c;
  const list = window.NetLogic.cdpNeighbors(state.devices, state.connections, device.id);
  const lines = [
    'Capability Codes: R - Router, T - Trans Bridge, B - Source Route Bridge',
    '                  S - Switch, H - Host, I - IGMP, r - Repeater, P - Phone',
    '',
    'Device ID        Local Intrfce     Holdtme    Capability  Platform  Port ID',
  ];
  list.forEach((n) => {
    const cap = { router: 'R', l3switch: 'R S I', ap: 'T', wlc: 'H' }[n.type] || 'S I';
    const plat = { router: 'ISR4331', l3switch: 'WS-C3560', ap: 'AIR-AP', wlc: 'AIR-CT' }[n.type] || 'WS-C2960';
    lines.push(`${padEndW(n.name, 17)}${padEndW(cdpIfName(n.localPort), 18)}${padEndW('150', 11)}${cap.padStart(10)}   ${padEndW(plat, 10)}${cdpIfName(n.peerPort)}`);
  });
  lines.push('', `Total cdp entries displayed : ${list.length}`);
  await iosOut(device, ...lines);
}

async function showVersion(c) {
  const { device } = c;
  const router = device.type === 'router';
  const min = Math.max(1, Math.round(performance.now() / 60000));
  await iosOut(
    device,
    'Cisco IOS Software (NetSim シミュレーション), Version 15.2',
    '',
    `${device.name} uptime is ${Math.floor(min / 60)} hours, ${min % 60} minutes`,
    `cisco ${router ? 'ISR4331' : device.layer3 ? 'WS-C3560-8PC' : 'WS-C2960-8TC'} (シミュレーション)`,
    `${device.ports.length} ${router ? 'Gigabit Ethernet' : 'FastEthernet'} interfaces`,
    'Configuration register is 0x2102',
  );
}

async function showHistory(c) {
  await iosOut(c.device, ...c.cs.history.slice(-10).map((h) => `  ${h}`));
}

async function showInterfaces(c) {
  const { device } = c;
  const N = window.NetLogic;
  let ports = device.ports;
  let sub = null;
  const vlanNo = device.type === 'switch' && c.rest.length ? parseSviToken(c.rest.join('')) : null;
  if (vlanNo) {
    const v = device.svis.find((x) => x.vlan === vlanNo);
    if (!v) {
      await iosOut(device, `% Vlan${vlanNo} はありません(interface vlan ${vlanNo} で作ります)`);
      return;
    }
    const s = N.sviStatus(state.devices, state.connections, device, v);
    const head = s === 'admin' ? 'is administratively down, line protocol is down'
      : s === 'up' ? 'is up, line protocol is up' : s === 'updown' ? 'is up, line protocol is down' : 'is down, line protocol is down';
    const mac = ciscoMac(N.ifaceMac(device.id, `vlan${vlanNo}`));
    const lines = [`Vlan${vlanNo} ${head}`, `  Hardware is EtherSVI, address is ${mac} (bia ${mac})`];
    if (v.description) lines.push(`  Description: ${v.description}`);
    if (N.isValidIp(v.ip) && N.isValidIp(v.mask)) lines.push(`  Internet address is ${v.ip}/${N.maskLength(v.mask)}`);
    lines.push('  MTU 1500 bytes, BW 1000000 Kbit/sec, DLY 10 usec,');
    await iosOut(device, ...lines);
    return;
  }
  const poNo = device.type === 'switch' && c.rest.length ? parsePoToken(c.rest.join('')) : null;
  if (poNo !== null) {
    if (!iosPo(device, poNo)) {
      await iosOut(device, `% Port-channel${poNo} はありません(channel-group か interface port-channel ${poNo} で作ります)`);
      return;
    }
    await iosOut(device, ...iosPoLines(device, poNo));
    return;
  }
  if (c.rest.length) {
    const r = parseIfToken(device, c.rest.join(''));
    if (!r || (r.sub != null && device.type !== 'router')) {
      await iosBad(c, 0);
      return;
    }
    ports = [r.port];
    if (r.sub != null) {
      sub = device.subinterfaces.find((x) => x.parentPort === r.port.id && N.subifNum(x) === r.sub);
      if (!sub) {
        await iosOut(device, `% ${fullIfName(r.port.name)}.${r.sub} はありません`);
        return;
      }
    }
  }
  const lines = [];
  const qosRes = qosNow(); // js/qos-ui.js
  ports.forEach((p) => {
    const s = iosStatus(device, p);
    const name = sub ? `${fullIfName(p.name)}.${N.subifNum(sub)}` : fullIfName(p.name);
    const head = s === 'admin' ? 'is administratively down, line protocol is down (disabled)'
      : s === 'err' ? 'is down, line protocol is down (err-disabled)'
        : s === 'up' && N.dot1xBlocked(p) ? 'is up, line protocol is down (notconnect)'
          : s === 'up' ? 'is up, line protocol is up (connected)' : 'is down, line protocol is down (notconnect)';
    const mac = ciscoMac(N.ifaceMac(device.id, p.id));
    lines.push(`${name} ${head}`);
    lines.push(`  Hardware is ${device.type === 'router' ? 'CN Gigabit Ethernet' : 'Fast Ethernet'}, address is ${mac} (bia ${mac})`);
    if (p.description && !sub) lines.push(`  Description: ${p.description}`);
    const ip = sub ? sub.ip : p.ip;
    const mask = sub ? sub.mask : p.mask;
    if ((device.type === 'router' || p.routed) && N.isValidIp(ip) && N.isValidIp(mask)) lines.push(`  Internet address is ${ip}/${N.maskLength(mask)}`);
    lines.push(`  MTU 1500 bytes, BW ${s === 'up' && Number.isFinite(portCapNow(device, p)) ? portCapNow(device, p) : device.type === 'router' ? '1000000' : '100000'} Kbit/sec, DLY 10 usec,`);
    if (sub) lines.push(`  Encapsulation 802.1Q Virtual LAN, Vlan ID  ${Number.isInteger(sub.vlan) ? sub.vlan : '(未設定)'}.`);
    else lines.push('  Encapsulation ARPA, loopback not set');
    if (!sub) lines.push(s === 'up' ? `  Full-duplex, ${(Number.isFinite(portCapNow(device, p)) ? portCapNow(device, p) : 1000000) / 1000}Mb/s, media type is RJ45` : `  Auto-duplex, ${p.speed ? `${p.speed}Mb/s` : 'Auto-speed'}, media type is RJ45`);
    if (!sub) lines.push(...iosQosIfStats(device, p, qosRes)); // js/qos-ui.js
  });
  if (!c.rest.length && device.type === 'switch') device.portChannels.forEach((po) => lines.push(...iosPoLines(device, po.id)));
  await iosOut(device, ...lines);
}

// show interfaces port-channel N。帯域(BW)は、束ねている本数の合計になる
function iosPoLines(device, group) {
  const N = window.NetLogic;
  const po = iosPo(device, group);
  const g = N.etherChannelInfo(state.devices, state.connections, device.id).find((x) => x.group === group);
  const act = g.members.filter((m) => m.flag === 'P').map((m) => m.name);
  const s = iosStatus(device, { id: `po${group}` });
  const mac = ciscoMac(N.ifaceMac(device.id, `po${group}`));
  const lines = [
    `Port-channel${group} ${s === 'admin' ? 'is administratively down, line protocol is down (disabled)' : s === 'up' ? 'is up, line protocol is up (connected)' : 'is down, line protocol is down (notconnect)'}`,
    `  Hardware is EtherChannel, address is ${mac} (bia ${mac})`,
  ];
  if (po.description) lines.push(`  Description: ${po.description}`);
  if (po.routed && N.isValidIp(po.ip) && N.isValidIp(po.mask)) lines.push(`  Internet address is ${po.ip}/${N.maskLength(po.mask)}`);
  lines.push(`  MTU 1500 bytes, BW ${100000 * Math.max(1, act.length)} Kbit/sec, DLY 100 usec,`, '  Encapsulation ARPA, loopback not set');
  if (s === 'up') lines.push('  Full-duplex, 100Mb/s, link type is auto, media type is unknown', `  Members in this channel: ${act.join(' ')}`);
  return lines;
}

async function showIfTrunk(c) {
  const { device } = c;
  const N = window.NetLogic;
  const ecs = N.etherChannelInfo(state.devices, state.connections, device.id);
  const bundled = new Set(ecs.flatMap((g) => g.members.filter((m) => m.flag === 'P').map((m) => m.id)));
  const trunks = device.ports.filter((p) => p.mode === 'trunk' && !p.routed && iosStatus(device, p) === 'up' && !bundled.has(p.id));
  ecs.filter((g) => g.up && g.po && g.po.mode === 'trunk' && !g.po.routed).forEach((g) => trunks.push({ ...g.po, name: `Po${g.group}`, stpId: `po${g.group}` }));
  // STP でブロックしている VLAN は「forwarding state」の欄から外す
  const stp = N.stpInfo(state.devices, state.connections, device.id);
  const fwd = (p) => vlanSetText(new Set([...vlanSetOf(p.allowedVlans)].filter((v) => device.vlans.some((x) => x.id === v)
    && !stp.some((s) => s.vlan === v && s.ports.some((x) => x.id === (p.stpId || p.id) && x.state === 'BLK')))));
  if (!trunks.length) {
    await iosOut(device, '', '(trunking 中のポートはありません。switchport mode trunk にして、ケーブルの相手も up になっている必要があります)');
    return;
  }
  const existing = device.vlans.map((v) => v.id);
  const active = (p) => vlanSetText(new Set([...vlanSetOf(p.allowedVlans)].filter((v) => existing.includes(v))));
  const lines = ['', `${'Port'.padEnd(12)}${'Mode'.padEnd(17)}${'Encapsulation'.padEnd(15)}${'Status'.padEnd(14)}Native vlan`];
  trunks.forEach((p) => lines.push(`${p.name.padEnd(12)}${'on'.padEnd(17)}${'802.1q'.padEnd(15)}${'trunking'.padEnd(14)}${p.nativeVlan}`));
  lines.push('', `${'Port'.padEnd(12)}Vlans allowed on trunk`);
  trunks.forEach((p) => lines.push(`${p.name.padEnd(12)}${p.allowedVlans === 'all' ? '1-4094' : p.allowedVlans}`));
  lines.push('', `${'Port'.padEnd(12)}Vlans allowed and active in management domain`);
  trunks.forEach((p) => lines.push(`${p.name.padEnd(12)}${active(p)}`));
  lines.push('', `${'Port'.padEnd(12)}Vlans in spanning tree forwarding state and not pruned`);
  trunks.forEach((p) => lines.push(`${p.name.padEnd(12)}${fwd(p)}`));
  await iosOut(device, ...lines);
}

async function showIfStatus(c) {
  const { device } = c;
  const lines = ['', `${'Port'.padEnd(10)}${'Name'.padEnd(19)}${'Status'.padEnd(13)}${'Vlan'.padEnd(11)}Duplex  Speed Type`];
  device.ports.forEach((p) => {
    const s = iosStatus(device, p);
    const st = s === 'admin' ? 'disabled' : s === 'err' ? 'err-disabled' : s === 'up' && !window.NetLogic.dot1xBlocked(p) ? 'connected' : 'notconnect';
    const vlan = p.routed ? 'routed' : p.mode === 'trunk' ? 'trunk' : String(window.NetLogic.accessVlanOf(p));
    const dup = s === 'up' ? 'a-full  a-100' : '  auto   auto';
    lines.push(`${p.name.padEnd(10)}${padEndW((p.description || '').slice(0, 18), 19)}${st.padEnd(13)}${vlan.padEnd(11)}${dup} 10/100BaseTX`);
  });
  window.NetLogic.etherChannelInfo(state.devices, state.connections, device.id).forEach((g) => {
    const vlan = g.po && g.po.routed ? 'routed' : g.po && g.po.mode === 'trunk' ? 'trunk' : String(g.po ? g.po.accessVlan : 1);
    lines.push(`${`Po${g.group}`.padEnd(10)}${padEndW(((g.po && g.po.description) || '').slice(0, 18), 19)}${(g.up ? 'connected' : 'notconnect').padEnd(13)}${vlan.padEnd(11)}${g.up ? 'a-full  a-100' : '  auto   auto'}`);
  });
  await iosOut(device, ...lines);
}

async function showVlanBrief(c) {
  const { device } = c;
  const lines = [
    '',
    'VLAN Name                             Status    Ports',
    '---- -------------------------------- --------- -------------------------------',
  ];
  device.vlans.slice().sort((a, b) => a.id - b.id).forEach((v) => {
    const ports = device.ports.filter((p) => p.mode === 'access' && !p.routed && window.NetLogic.accessVlanOf(p) === v.id).map((p) => p.name);
    const chunks = [];
    for (let i = 0; i < ports.length; i += 4) chunks.push(ports.slice(i, i + 4).join(', '));
    lines.push(`${String(v.id).padEnd(5)}${padEndW(v.name, 33)}${'active'.padEnd(10)}${chunks[0] || ''}`);
    chunks.slice(1).forEach((ch) => lines.push(`${' '.repeat(48)}${ch}`));
  });
  [[1002, 'fddi-default'], [1003, 'token-ring-default'], [1004, 'fddinet-default'], [1005, 'trnet-default']]
    .forEach(([id, name]) => lines.push(`${String(id).padEnd(5)}${name.padEnd(33)}act/unsup`));
  const orphan = device.ports.filter((p) => p.mode === 'access' && !p.routed && !device.vlans.some((v) => v.id === p.accessVlan));
  if (orphan.length) lines.push('', `※ ${orphan.map((p) => `${p.name}(VLAN ${p.accessVlan})`).join(', ')} は所属VLANが無いため一覧に出ません(inactive。通信できません)`);
  const routed = device.ports.filter((p) => p.routed).map((p) => p.name);
  if (routed.length) lines.push('', `※ no switchport のポート(${routed.join(', ')})は、どの VLAN にも入らないので出ません`);
  const trunks = device.ports.filter((p) => p.mode === 'trunk' && !p.routed).map((p) => p.name);
  if (trunks.length) lines.push('', `※ トランクポート(${trunks.join(', ')})はこの一覧に出ません(show interfaces trunk で確認)`);
  await iosOut(device, ...lines);
}

async function showMacTable(c) {
  const { device } = c;
  const rows = window.NetLogic.macTable(state.devices, state.connections, device.id);
  const lines = [
    '          Mac Address Table',
    '-------------------------------------------',
    '',
    'Vlan    Mac Address       Type        Ports',
    '----    -----------       --------    -----',
  ];
  rows.forEach((r) => lines.push(`${String(r.vlan).padStart(4)}    ${ciscoMac(r.mac).padEnd(18)}${(r.secure ? 'STATIC' : 'DYNAMIC').padEnd(12)}${r.portName}`));
  lines.push(`Total Mac Addresses for this criterion: ${rows.length}`);
  if (rows.length) lines.push('', '※ シミュレーションのため、L2でつながっている機器はすべて学習済みとして表示しています');
  await iosOut(device, ...lines);
}

async function showMonitor(c) {
  const { device } = c;
  const m = ensureMirror(device);
  const name = (id) => (iosPortById(device, id) || {}).name;
  if (!m.destinationPort && !m.sourcePorts.length) {
    await iosOut(device, '(SPANセッションは設定されていません)');
    return;
  }
  await iosOut(
    device,
    'Session 1',
    '---------',
    'Type                   : Local Session',
    'Source Ports           :',
    `    Both               : ${m.sourcePorts.map(name).filter(Boolean).join(',') || 'None'}`,
    `Destination Ports      : ${name(m.destinationPort) || 'None'}`,
    '    Encapsulation      : Native',
    '          Ingress      : Disabled',
  );
}

function iosOspfConfigLines(device) {
  const o = device.ospf;
  if (!o) return [];
  const L = [`router ospf ${o.pid}`];
  if (window.NetLogic.isValidIp(o.routerId)) L.push(` router-id ${o.routerId}`);
  L.push(' log-adjacency-changes');
  (o.passive || []).forEach((n) => L.push(` passive-interface ${fullIfName(n)}`));
  (o.networks || []).forEach((n) => L.push(` network ${n.network} ${n.wildcard} area ${n.area}`));
  if (o.defaultOriginate) L.push(' default-information originate');
  L.push('!');
  return L;
}

function iosRouteConfigLines(device) {
  return ['ip classless', ...(device.staticRoutes || []).filter((r) => [r.network, r.mask, r.nextHop].every(window.NetLogic.isValidIp))
    .map((r) => `ip route ${r.network} ${r.mask} ${r.nextHop}`)];
}

function iosRunningConfig(device) {
  const N = window.NetLogic;
  const L = ['!', 'version 15.2', ...iosStampLines(device), '!', `hostname ${device.name}`, '!', ...iosTimelogHeadLines(device), ...iosLoginHeadLines(device)];
  if (device.ios.enableSecret) L.push(`enable secret 5 ${enableHash(device.ios.enableSecret)}`, '!');
  if (!device.ios.domainLookup) L.push('no ip domain-lookup', '!');
  const l3 = N.isL3Switch(device);
  if (device.type === 'switch') L.push(...iosDot1xGlobalLines(device), ...iosSnoopGlobalLines(device), ...iosIpsgGlobalLines(device), ...iosDaiGlobalLines(device));
  if (l3 && device.ipRouting) L.push('ip routing', '!');
  L.push(...iosBackupLines(device)); // js/backup-ui.js
  L.push(...iosQosGlobalLines(device)); // js/qos-ui.js
  if (device.type === 'router' || l3) L.push(...iosDhcpConfigLines(device));
  if (device.type === 'router' && device.v6.routing) L.push('ipv6 unicast-routing', '!');
  if (device.type === 'router') {
    device.ports.forEach((p) => {
      L.push(`interface ${fullIfName(p.name)}`);
      if (p.description) L.push(` description ${p.description}`);
      L.push(N.isValidIp(p.ip) && N.isValidIp(p.mask) ? ` ip address ${p.ip} ${p.mask}` : ' no ip address');
      L.push(...iosIfAclNatLines(p));
      if (p.shutdown) L.push(' shutdown');
      L.push(' duplex auto', ` speed ${p.speed || 'auto'}`, ...iosV6IfLines(p), ...iosQosPortLines(p), '!');
      device.subinterfaces.filter((s) => s.parentPort === p.id)
        .sort((a, b) => N.subifNum(a) - N.subifNum(b))
        .forEach((s) => {
          L.push(`interface ${fullIfName(p.name)}.${N.subifNum(s)}`);
          if (Number.isInteger(s.vlan)) L.push(` encapsulation dot1Q ${s.vlan}`);
          L.push(N.isValidIp(s.ip) && N.isValidIp(s.mask) ? ` ip address ${s.ip} ${s.mask}` : ' no ip address');
          L.push(...iosIfAclNatLines(s), ...iosV6IfLines(s));
          L.push('!');
        });
    });
    L.push(...iosOspfConfigLines(device));
    L.push(...iosNatConfigLines(device));
    L.push(...iosRouteConfigLines(device));
    L.push(...iosV6RouteLines(device));
    L.push('!');
    L.push(...iosAclConfigLines(device));
  } else {
    L.push(...iosStpGlobalLines(device));
    (device.portChannels || []).forEach((po) => {
      L.push(`interface Port-channel${po.id}`);
      if (po.description) L.push(` description ${po.description}`);
      if (po.routed) L.push(' no switchport', N.isValidIp(po.ip) && N.isValidIp(po.mask) ? ` ip address ${po.ip} ${po.mask}` : ' no ip address', ...iosIfAclNatLines(po));
      else L.push(...iosSwitchportLines(po), ...iosStpPortLines(po), ...iosSnoopPortLines(po), ...iosDaiPortLines(po));
      if (po.shutdown) L.push(' shutdown');
      L.push('!');
    });
    device.ports.forEach((p) => {
      L.push(`interface ${fullIfName(p.name)}`);
      if (p.description) L.push(` description ${p.description}`);
      if (p.routed && p.channel) L.push(' no switchport', ' no ip address', ` channel-group ${p.channel.group} mode ${p.channel.mode}`);
      else if (p.routed) L.push(' no switchport', N.isValidIp(p.ip) && N.isValidIp(p.mask) ? ` ip address ${p.ip} ${p.mask}` : ' no ip address', ...iosIfAclNatLines(p));
      else L.push(...iosSwitchportLines(p), ...iosPsecLines(p), ...iosDot1xPortLines(p), ...iosStpPortLines(p), ...iosSnoopPortLines(p), ...iosIpsgPortLines(p), ...iosDaiPortLines(p));
      if (p.speed) L.push(` speed ${p.speed}`);
      L.push(...iosQosPortLines(p));
      if (p.shutdown) L.push(' shutdown');
      L.push('!');
    });
    device.svis.forEach((v) => {
      L.push(`interface Vlan${v.vlan}`);
      if (v.description) L.push(` description ${v.description}`);
      L.push(N.isValidIp(v.ip) && N.isValidIp(v.mask) ? ` ip address ${v.ip} ${v.mask}` : ' no ip address');
      if (l3) L.push(...iosIfAclNatLines(v));
      if (v.shutdown) L.push(' shutdown');
      L.push('!');
    });
    if (N.isValidIp(device.ios.defaultGateway)) L.push(`ip default-gateway ${device.ios.defaultGateway}`, '!');
    if (l3) L.push(...iosOspfConfigLines(device), ...iosRouteConfigLines(device), '!');
    L.push(...iosAclConfigLines(device));
    const m = ensureMirror(device);
    const name = (id) => (iosPortById(device, id) || {}).name;
    if (m.sourcePorts.length) L.push(`monitor session 1 source interface ${m.sourcePorts.map(name).filter(Boolean).join(' , ')}`);
    if (m.destinationPort) L.push(`monitor session 1 destination interface ${name(m.destinationPort)}`);
    if (m.sourcePorts.length || m.destinationPort) L.push('!');
    L.push(...iosRadiusLines(device));
  }
  L.push(...iosSnmpLines(device)); // js/snmp-ui.js
  L.push(...iosTimelogTailLines(device)); // js/timelog-ui.js
  L.push(...iosLineLines(device), 'end'); // js/login-ui.js
  return L;
}

function configBytes(lines) {
  return lines.join('\n').length;
}

async function showRunningConfig(c) {
  const cfg = iosRunningConfig(c.device);
  await iosOut(c.device, 'Building configuration...', '', `Current configuration : ${configBytes(cfg)} bytes`, ...cfg);
}

async function showStartupConfig(c) {
  const cfg = c.device.ios.startup;
  if (!cfg) {
    await iosOut(c.device, 'startup-config is not present', '(copy running-config startup-config か write memory で保存します)');
    return;
  }
  await iosOut(c.device, `Using ${configBytes(cfg)} out of 262136 bytes`, ...cfg);
}

// ---- グローバル設定 ----

async function cfgHostname(c) {
  const name = c.rest[0];
  if (!name) {
    await iosOut(c.device, '% Incomplete command.');
    return;
  }
  if (c.rest.length > 1) {
    await iosBad(c, 1);
    return;
  }
  if (!/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(name)) {
    await iosOut(c.device, '% Hostname contains one or more illegal characters.', '(英字で始まり、英数字とハイフンのみ。例: R1, SW-Floor2)');
    return;
  }
  c.device.name = name;
  iosApplied();
}

async function cfgInterface(c) {
  const { device, st } = c;
  if (!c.rest.length) {
    await iosOut(device, '% Incomplete command.');
    return;
  }
  st.po = null;
  const poNo = device.type === 'switch' ? parsePoToken(c.rest.join('')) : null;
  if (poNo !== null) {
    if (poNo < 1 || poNo > 6) return iosBad(c, 0);
    if (!iosPo(device, poNo)) {
      device.portChannels.push(window.NetLogic.newPortChannel(poNo, null));
      device.portChannels.sort((a, b) => a.id - b.id);
      iosApplied();
    }
    st.mode = 'if';
    st.po = poNo;
    st.ports = device.ports.filter((p) => p.channel && p.channel.group === poNo).map((p) => p.id);
    return;
  }
  const vlanNo = device.type === 'switch' ? parseSviToken(c.rest.join('')) : null;
  if (vlanNo) {
    let v = device.svis.find((x) => x.vlan === vlanNo);
    if (!v) {
      v = { vlan: vlanNo, ip: '', mask: '', shutdown: false };
      device.svis.push(v);
      device.svis.sort((a, b) => a.vlan - b.vlan);
      iosApplied();
    }
    st.mode = 'svi';
    st.sviVlan = vlanNo;
    st.ports = [];
    return;
  }
  const r = parseIfToken(device, c.rest.join(''));
  if (!r || (r.sub != null && device.type !== 'router')) {
    await iosBad(c, 0);
    return;
  }
  if (r.sub != null) {
    if (r.sub < 1 || r.sub > 4294967295) {
      await iosBad(c, 0);
      return;
    }
    const N = window.NetLogic;
    let s = device.subinterfaces.find((x) => x.parentPort === r.port.id && N.subifNum(x) === r.sub);
    if (!s) {
      s = { id: `sub${idCounter++}`, parentPort: r.port.id, num: r.sub, vlan: null, ip: '', mask: '' };
      device.subinterfaces.push(s);
      iosApplied();
    }
    st.mode = 'subif';
    st.subId = s.id;
    st.ports = [r.port.id];
    return;
  }
  st.mode = 'if';
  st.ports = [r.port.id];
}

async function cfgIfRange(c) {
  const ports = parseIfRange(c.device, c.rest.join(' '));
  if (!ports) {
    await iosBad(c, 0);
    return;
  }
  c.st.mode = 'range';
  c.st.po = null;
  c.st.ports = ports.map((p) => p.id);
}

async function cfgNoInterface(c) {
  const poNo = c.device.type === 'switch' ? parsePoToken(c.rest.join('')) : null;
  if (poNo !== null) {
    c.device.portChannels = c.device.portChannels.filter((p) => p.id !== poNo);
    c.device.ports.forEach((p) => {
      if (p.channel && p.channel.group === poNo) delete p.channel;
    });
    iosApplied();
    return;
  }
  const vlanNo = c.device.type === 'switch' ? parseSviToken(c.rest.join('')) : null;
  if (vlanNo) {
    if (vlanNo === 1) {
      Object.assign(c.device.svis.find((x) => x.vlan === 1), { ip: '', mask: '', shutdown: true });
    } else {
      c.device.svis = c.device.svis.filter((x) => x.vlan !== vlanNo);
    }
    iosApplied();
    return;
  }
  const r = parseIfToken(c.device, c.rest.join(''));
  if (!r) {
    await iosBad(c, 0);
    return;
  }
  if (r.sub == null) {
    await iosOut(c.device, '% Removal of physical interfaces is not permitted');
    return;
  }
  const N = window.NetLogic;
  const before = c.device.subinterfaces.length;
  c.device.subinterfaces = c.device.subinterfaces.filter((x) => !(x.parentPort === r.port.id && N.subifNum(x) === r.sub));
  if (before !== c.device.subinterfaces.length) iosApplied();
}

async function cfgDomainLookup(c, on) {
  c.device.ios.domainLookup = on;
  autoSave();
}

async function cfgEnableSecret(c) {
  let words = c.rest;
  if (words[0] === '5' && words.length > 1 && !/^\$1\$/.test(words[1])) {
    await iosOut(c.device, 'ERROR: The secret you entered is not a valid encrypted secret.', 'To enter an UNENCRYPTED secret, do not specify type 5 encryption.');
    return;
  }
  if (words.length > 1 && (words[0] === '0' || words[0] === '5')) words = words.slice(1);
  if (!words.length) {
    await iosOut(c.device, '% Incomplete command.');
    return;
  }
  c.device.ios.enableSecret = words.join(' ');
  autoSave();
}

async function cfgNoEnableSecret(c) {
  c.device.ios.enableSecret = '';
  autoSave();
}

async function cfgIpRouting(c, on) {
  const { device } = c;
  if (Boolean(device.ipRouting) === on) return;
  device.ipRouting = on;
  iosApplied();
  if (on && window.NetLogic.isValidIp(device.ios.defaultGateway)) log(`💡 ${device.name}: ip routing を入れると ip default-gateway は使われません。外へのルートは ip route 0.0.0.0 0.0.0.0 <次のルーター> で設定します`);
  if (!on) log(`💡 ${device.name}: ルーティングを止めました。VLAN どうしの通信も、このスイッチでは転送しません`);
}

async function cfgIpRoute(c) {
  const N = window.NetLogic;
  const [net, mask, nh] = c.rest;
  if (!net || !mask || !nh) {
    await iosOut(c.device, '% Incomplete command.');
    return;
  }
  if (!N.isValidIp(net)) return iosBad(c, 0);
  if (!validMask(mask)) return iosBad(c, 1);
  if (!N.isValidIp(nh)) {
    if (iosL3Name(c.device, c.rest.slice(2).join(''))) {
      await iosOut(c.device, '※ 出口インターフェースでの指定はこのシミュレーターでは未対応です。ネクストホップのIPアドレスで指定してください');
      return;
    }
    await iosBad(c, 2);
    return;
  }
  if (((N.ipToInt(net) & N.ipToInt(mask)) >>> 0) !== N.ipToInt(net)) {
    await iosOut(c.device, '%Inconsistent address and mask');
    return;
  }
  const routes = c.device.staticRoutes;
  if (!routes.some((r) => r.network === net && r.mask === mask && r.nextHop === nh)) {
    routes.push({ network: net, mask, nextHop: nh });
    iosApplied();
    if (!N.canRoute(c.device)) log(`💡 ${c.device.name}: ip routing が無効なので、このルートはまだ使われません(設定モードで ip routing を入れます)`);
  }
}

async function cfgNoIpRoute(c) {
  const [net, mask, nh] = c.rest;
  if (!net || !mask) {
    await iosOut(c.device, '% Incomplete command.');
    return;
  }
  const before = c.device.staticRoutes.length;
  c.device.staticRoutes = c.device.staticRoutes.filter((r) => !(r.network === net && r.mask === mask && (!nh || r.nextHop === nh)));
  if (before === c.device.staticRoutes.length) {
    await iosOut(c.device, '%No matching route to delete');
    return;
  }
  iosApplied();
}

async function cfgVlan(c) {
  const { device, st } = c;
  const set = window.NetLogic.parseVlanList(c.rest.join(''));
  if (!c.rest.length) {
    await iosOut(device, '% Incomplete command.');
    return;
  }
  if (set === null || set === 'all') {
    await iosBad(c, 0);
    return;
  }
  const ids = [...set].sort((a, b) => a - b);
  if (ids.some((v) => v >= 1002 && v <= 1005)) {
    await iosOut(device, '%Default VLAN 1002-1005 may not be modified.');
    return;
  }
  ids.forEach((id) => {
    if (!device.vlans.some((v) => v.id === id)) device.vlans.push({ id, name: `VLAN${String(id).padStart(4, '0')}` });
  });
  st.mode = 'vlan';
  st.vlans = ids;
  iosApplied();
}

async function cfgNoVlan(c) {
  const { device } = c;
  const set = window.NetLogic.parseVlanList(c.rest.join(''));
  if (!c.rest.length || set === null || set === 'all') {
    await iosBad(c, 0);
    return;
  }
  if (set.has(1)) {
    await iosOut(device, '%Default VLAN 1 may not be deleted.');
    return;
  }
  device.vlans = device.vlans.filter((v) => !set.has(v.id));
  const orphan = device.ports.filter((p) => p.mode === 'access' && set.has(p.accessVlan));
  iosApplied();
  if (orphan.length) {
    await iosOut(device, `※ ${orphan.map((p) => p.name).join(', ')} は所属VLANが無くなったため通信できなくなりました(inactive)`);
  }
}

async function cfgMonitor(c) {
  const { device } = c;
  const kw = (tok, word) => Boolean(tok) && word.startsWith(tok.toLowerCase());
  const [num, dir, ifKw, ...rest] = c.rest;
  if (!num || !dir) {
    await iosOut(device, '% Incomplete command.');
    return;
  }
  if (num !== '1') {
    await iosOut(device, '※ このシミュレーターは monitor session 1 だけ対応しています');
    return;
  }
  const isSrc = kw(dir, 'source');
  const isDst = kw(dir, 'destination');
  if (!isSrc && !isDst) return iosBad(c, 1);
  if (!kw(ifKw, 'interface')) return ifKw ? iosBad(c, 2) : iosOut(device, '% Incomplete command.');
  const words = rest.slice();
  let note = '';
  if (words.length && /^(both|rx|tx)$/i.test(words[words.length - 1])) {
    const d = words.pop().toLowerCase();
    if (d !== 'both') note = `※ 方向(${d})はシミュレーターでは both として扱います`;
  }
  const ports = parseIfRange(device, words.join(' '));
  if (!ports) {
    if (!words.length) return iosOut(device, '% Incomplete command.');
    return iosBad(c, 3);
  }
  const m = ensureMirror(device);
  if (isDst) {
    if (ports.length !== 1) return iosBad(c, 3);
    if (m.sourcePorts.includes(ports[0].id)) {
      await iosOut(device, `% Interface(s) ${ports[0].name} already configured as source`);
      return;
    }
    m.destinationPort = ports[0].id;
  } else {
    if (ports.some((p) => p.id === m.destinationPort)) {
      await iosOut(device, `% Interface(s) ${ports.map((p) => p.name).join(',')} already configured as destination`);
      return;
    }
    ports.forEach((p) => {
      if (!m.sourcePorts.includes(p.id)) m.sourcePorts.push(p.id);
    });
  }
  iosApplied();
  if (note) await iosOut(device, note);
}

async function cfgNoMonitor(c) {
  const m = ensureMirror(c.device);
  m.destinationPort = null;
  m.sourcePorts = [];
  iosApplied();
}

// ---- インターフェース設定 ----

async function ifNoop() {}

async function ifDescription(c) {
  if (c.st.mode === 'svi') iosCurSvi(c).description = c.rest.join(' ');
  iosCurPorts(c).forEach((p) => {
    p.description = c.rest.join(' ');
  });
  iosApplied();
}

async function ifNoDescription(c) {
  if (c.st.mode === 'svi') iosCurSvi(c).description = '';
  iosCurPorts(c).forEach((p) => {
    p.description = '';
  });
  iosApplied();
}

async function ifShutdown(c, down) {
  const { device } = c;
  if (c.st.mode === 'subif') {
    await iosOut(device, '※ サブインターフェースの shutdown は未対応です(親のインターフェースで shutdown してください)');
    return;
  }
  if (c.st.mode === 'svi') {
    const v = iosCurSvi(c);
    const was = v.shutdown;
    v.shutdown = down;
    iosApplied();
    const name = `Vlan${v.vlan}`;
    if (down && !was) iosMsg(device, '', `%LINK-5-CHANGED: Interface ${name}, changed state to administratively down`);
    if (!down && was) {
      const st = window.NetLogic.sviStatus(state.devices, state.connections, device, v);
      const lines = ['', `%LINK-5-CHANGED: Interface ${name}, changed state to up`];
      if (st === 'up') lines.push(`%LINEPROTO-5-UPDOWN: Line protocol on Interface ${name}, changed state to up`);
      iosMsg(device, ...lines);
      if (st !== 'up') log(`💡 ${device.name} ${name}: VLAN ${v.vlan} ${st === 'down' ? 'が作られていない' : 'に up しているポートが無い'}ため、line protocol は down のままです`);
    }
    return;
  }
  const msgs = [];
  const N = window.NetLogic;
  iosCurPorts(c).forEach((p) => {
    const before = iosStatus(device, p);
    p.shutdown = down;
    // err-disabled は shutdown → no shutdown で戻す(原因が残っていれば、またすぐ止まる)
    if (down) {
      delete p.errdis;
      if (p.psec) p.psec.count = 0;
    }
    const full = fullIfName(p.name);
    let viol = [];
    if (!down && before === 'admin') {
      const trips = N.updateErrDisable(state.devices, state.connections);
      notifyErrDisable(trips.filter((t) => t.port !== p));
      const mine = trips.filter((t) => t.port === p);
      mine.forEach(errDisableLog);
      if (p.errdis) {
        msgs.push(`%LINK-5-CHANGED: Interface ${full}, changed state to up`, ...mine.flatMap(errDisableLines), `%LINK-3-UPDOWN: Interface ${full}, changed state to down`);
        return;
      }
      viol = mine.flatMap(errDisableLines);
    }
    const after = iosStatus(device, p);
    if (down && before !== 'admin') {
      msgs.push(`%LINK-5-CHANGED: Interface ${full}, changed state to administratively down`);
      if (before === 'up') msgs.push(`%LINEPROTO-5-UPDOWN: Line protocol on Interface ${full}, changed state to down`);
    }
    if (!down && before === 'admin') {
      if (after === 'up') {
        msgs.push(`%LINK-5-CHANGED: Interface ${full}, changed state to up`, `%LINEPROTO-5-UPDOWN: Line protocol on Interface ${full}, changed state to up`);
      } else {
        msgs.push(`%LINK-3-UPDOWN: Interface ${full}, changed state to down`);
      }
    }
    msgs.push(...viol);
  });
  iosApplied();
  if (msgs.length) iosMsg(device, '', ...msgs);
}

// 同じ機器のほかのインターフェースで、ネットワークが重なっているもの
function iosIpClash(device, self, ip, mask) {
  const N = window.NetLogic;
  return N.l3Configs(device).find(({ cfg: x }) => x !== self && N.isValidIp(x.ip) && N.isValidIp(x.mask) && (N.sameSubnet(x.ip, x.mask, ip) || N.sameSubnet(ip, mask, x.ip)));
}

async function ifIpAddress(c) {
  const { device, st } = c;
  const N = window.NetLogic;
  const [ip, mask] = c.rest;
  if (!ip || !mask) {
    await iosOut(device, '% Incomplete command.');
    return;
  }
  if (!N.isValidIp(ip)) return iosBad(c, 0);
  if (!validMask(mask) || mask === '0.0.0.0') return iosBad(c, 1);
  if (c.rest.length > 2 && c.rest[2].toLowerCase() !== 'secondary') return iosBad(c, 2);
  const len = N.maskLength(mask);
  const host = (N.ipToInt(ip) & (~N.ipToInt(mask) >>> 0)) >>> 0;
  if (len < 31 && (host === 0 || host === (~N.ipToInt(mask) >>> 0))) {
    await iosOut(device, `Bad mask /${len} for address ${ip}`);
    return;
  }
  if (st.mode === 'svi') {
    const v = iosCurSvi(c);
    const clash = iosIpClash(device, v, ip, mask);
    if (clash) {
      await iosOut(device, `% ${N.intToIp((N.ipToInt(ip) & N.ipToInt(mask)) >>> 0)} overlaps with ${fullIfName(clash.name)}`);
      return;
    }
    v.ip = ip;
    v.mask = mask;
    iosApplied();
    if (v.shutdown) log(`💡 ${device.name} Vlan${v.vlan} は shutdown 中です。no shutdown で使えるようになります(Vlan1 は最初 shutdown)`);
    else if (!device.vlans.some((x) => x.id === v.vlan)) log(`💡 ${device.name}: VLAN ${v.vlan} がまだありません。設定モードで vlan ${v.vlan} と打って作るまで、Vlan${v.vlan} は down のままです`);
    return;
  }
  const sub = st.mode === 'subif' ? iosCurSub(c) : null;
  if (st.mode === 'subif' && !(sub && Number.isInteger(sub.vlan))) {
    await iosOut(
      device,
      '',
      '% Configuring IP routing on a LAN subinterface is only allowed if that',
      'subinterface is already configured as part of an IEEE 802.10, IEEE 802.1Q,',
      'or ISL vLAN.',
      '',
      '(先に encapsulation dot1Q <VLAN番号> を設定します)',
    );
    return;
  }
  const port = iosCurL3(c)[0];
  // 同じルーターの他のインターフェースとセグメントが重なっていないか
  const clash = iosIpClash(device, sub || port, ip, mask);
  if (clash) {
    const netAddr = N.intToIp((N.ipToInt(ip) & N.ipToInt(mask)) >>> 0);
    await iosOut(device, `% ${netAddr} overlaps with ${fullIfName(clash.name)}`);
    return;
  }
  if (sub) {
    sub.ip = ip;
    sub.mask = mask;
  } else {
    port.ip = ip;
    port.mask = mask;
  }
  iosApplied();
  if (!sub && port.shutdown) log(`💡 ${device.name} ${port.name} は shutdown 中です。no shutdown で使えるようになります`);
}

async function ifNoIpAddress(c) {
  const target = iosCurL3(c)[0];
  target.ip = '';
  target.mask = '';
  iosApplied();
}

async function ifEncapsulation(c) {
  const { device } = c;
  const N = window.NetLogic;
  const v = Number(c.rest[0]);
  if (!c.rest.length) {
    await iosOut(device, '% Incomplete command.');
    return;
  }
  if (!Number.isInteger(v) || v < 1 || v > 4094) return iosBad(c, 0);
  const sub = iosCurSub(c);
  const dup = device.subinterfaces.find((s) => s !== sub && s.parentPort === sub.parentPort && s.vlan === v);
  if (dup) {
    const parent = iosPortById(device, sub.parentPort);
    await iosOut(
      device,
      '',
      `Configuration of multiple subinterfaces of the same main interface with the same VID (${v}) is not permitted.`,
      `This VID is already configured on ${fullIfName(parent.name)}.${N.subifNum(dup)}.`,
    );
    return;
  }
  if (!Number.isInteger(sub.num)) sub.num = N.subifNum(sub); // 名前(.10 など)は変えない
  sub.vlan = v;
  iosApplied();
}

// ---- switchport ----

async function spUnsupported(c) {
  await iosOut(c.device, '※ このシミュレーターは switchport mode access / trunk のみ対応しています');
}

async function spMode(c, mode) {
  const reset = c.line.trim().toLowerCase().startsWith('no');
  const guarded = mode === 'trunk' && iosCurPorts(c).find(dot1xInUse);
  if (guarded) {
    await iosOut(c.device, `Command rejected: ${fullIfName(guarded.name)} is Dot1x enabled port.`);
    log('💡 802.1X を使うポートはトランクにできません。先に no authentication port-control を入れます');
    return;
  }
  iosCurPorts(c).forEach((p) => {
    p.mode = mode;
    p.modeSet = !reset;
  });
  iosApplied();
}

function iosVlanArg(c, k) {
  const v = Number(c.rest[k]);
  return Number.isInteger(v) && v >= 1 && v <= 4094 ? v : null;
}

async function spAccessVlan(c) {
  const { device } = c;
  if (!c.rest.length) return iosOut(device, '% Incomplete command.');
  const v = iosVlanArg(c, 0);
  if (v === null) return iosBad(c, 0);
  if (!device.vlans.some((x) => x.id === v)) {
    device.vlans.push({ id: v, name: `VLAN${String(v).padStart(4, '0')}` });
    await iosOut(device, '% Access VLAN does not exist. Creating vlan ' + v);
  }
  iosCurPorts(c).forEach((p) => {
    p.accessVlan = v;
  });
  iosApplied();
  const trunks = iosCurPorts(c).filter((p) => p.mode === 'trunk');
  if (trunks.length) log(`💡 ${trunks.map((p) => p.name).join(', ')} は trunk モードのため、access vlan は switchport mode access にするまで効きません`);
}

async function spNoAccessVlan(c) {
  iosCurPorts(c).forEach((p) => {
    p.accessVlan = 1;
  });
  iosApplied();
}

async function spAllowed(c) {
  const { device } = c;
  const N = window.NetLogic;
  if (!c.rest.length) return iosOut(device, '% Incomplete command.');
  const op = c.rest[0].toLowerCase();
  const ports = iosCurPorts(c);
  if (op === 'all' || op === 'none') {
    ports.forEach((p) => {
      p.allowedVlans = op;
    });
    iosApplied();
    return;
  }
  const isOp = ['add', 'remove', 'except'].includes(op);
  const listText = (isOp ? c.rest.slice(1) : c.rest).join('');
  const list = N.parseVlanList(listText);
  if (!listText || list === null || list === 'all') return iosBad(c, isOp ? 1 : 0);
  ports.forEach((p) => {
    let set;
    if (op === 'add') set = p.allowedVlans === 'all' ? 'all' : new Set([...vlanSetOf(p.allowedVlans), ...list]);
    else if (op === 'remove') set = new Set([...vlanSetOf(p.allowedVlans)].filter((v) => !list.has(v)));
    else if (op === 'except') set = new Set([...vlanSetOf('all')].filter((v) => !list.has(v)));
    else set = list;
    p.allowedVlans = vlanSetText(set);
  });
  iosApplied();
}

async function spNoAllowed(c) {
  iosCurPorts(c).forEach((p) => {
    p.allowedVlans = 'all';
  });
  iosApplied();
}

async function spNative(c) {
  if (!c.rest.length) return iosOut(c.device, '% Incomplete command.');
  const v = iosVlanArg(c, 0);
  if (v === null) return iosBad(c, 0);
  iosCurPorts(c).forEach((p) => {
    p.nativeVlan = v;
  });
  iosApplied();
}

async function spNoNative(c) {
  iosCurPorts(c).forEach((p) => {
    p.nativeVlan = 1;
  });
  iosApplied();
}

// ---- VLAN モード ----

async function vlanName(c) {
  const { device, st } = c;
  const name = c.rest[0];
  if (!name) return iosOut(device, '% Incomplete command.');
  if (name.length > 32) return iosBad(c, 0);
  if (st.vlans.includes(1)) {
    await iosOut(device, '%Default VLAN 1 may not have its name changed.');
    return;
  }
  device.vlans.filter((v) => st.vlans.includes(v.id)).forEach((v) => {
    v.name = name;
  });
  iosApplied();
}

async function vlanNoName(c) {
  c.device.vlans.filter((v) => c.st.vlans.includes(v.id) && v.id !== 1).forEach((v) => {
    v.name = `VLAN${String(v.id).padStart(4, '0')}`;
  });
  iosApplied();
}

// ---- スイッチの管理IP ----

async function cfgDefaultGateway(c) {
  const ip = c.rest[0];
  if (!ip) return iosOut(c.device, '% Incomplete command.');
  if (!window.NetLogic.isValidIp(ip)) return iosBad(c, 0);
  c.device.ios.defaultGateway = ip;
  iosApplied();
}

async function cfgNoDefaultGateway(c) {
  c.device.ios.defaultGateway = '';
  iosApplied();
}

// ---- OSPF ----

async function cfgRouterOspf(c) {
  const { device, st } = c;
  if (!c.rest.length) return iosOut(device, '% Incomplete command.');
  const pid = Number(c.rest[0]);
  if (!Number.isInteger(pid) || pid < 1 || pid > 65535) return iosBad(c, 0);
  if (!window.NetLogic.canRoute(device)) return iosOut(device, 'IP routing not enabled', '(先に設定モードで ip routing を入れます)');
  if (!device.ospf) {
    device.ospf = { pid, routerId: '', networks: [], passive: [], defaultOriginate: false };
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
    await iosOut(c.device, '※ passive-interface default はこのシミュレーターでは未対応です(インターフェースごとに指定してください)');
    return;
  }
  const name = iosL3Name(c.device, c.rest.join(''));
  if (!name) return iosBad(c, 0);
  const o = iosOspf(c);
  o.passive = (o.passive || []).filter((n) => n !== name);
  if (on) o.passive.push(name);
  iosApplied();
}

async function ospfDefaultOriginate(c, on) {
  iosOspf(c).defaultOriginate = on;
  iosApplied();
  const hasDefault = (c.device.staticRoutes || []).some((r) => r.network === '0.0.0.0' && r.mask === '0.0.0.0');
  if (on && !hasDefault) log(`💡 ${c.device.name}: デフォルトルート(ip route 0.0.0.0 0.0.0.0 ...)が無いと、default-information originate しても配られません`);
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
  const lines = [` Routing Process "ospf ${o.pid}" with ID ${info.routerId}`, ' Reference bandwidth unit is 100 mbps', ` Number of areas in this router is ${areas.size}. ${areas.size} normal 0 stub 0 nssa`];
  areas.forEach((n, a) => {
    lines.push(`    Area ${String(a) === '0' || a === '0.0.0.0' ? 'BACKBONE(0)' : a}`, `        Number of interfaces in this area is ${n}`);
  });
  await iosOut(c.device, ...lines);
}

async function showOspfNeighbor(c) {
  if (!c.device.ospf) return iosNoOspf(c);
  const info = window.NetLogic.ospfInfo(state.devices, state.connections, c.device.id);
  const lines = ['', 'Neighbor ID     Pri   State           Dead Time   Address         Interface'];
  info.neighbors.forEach((n) => {
    lines.push(`${n.rid.padEnd(16)}${'1'.padStart(3)}   ${`FULL/${n.role}`.padEnd(16)}${'00:00:3' + (n.ip.length % 10)}    ${n.ip.padEnd(16)}${fullIfName(n.ifName)}`);
  });
  if (!info.neighbors.length) lines.push('', '※ ネイバーがいません。相手も OSPF を設定し、同じセグメント・同じエリア・同じマスクにする必要があります');
  info.issues.forEach((t) => lines.push(`※ ${t}`));
  await iosOut(c.device, ...lines);
}

async function showOspfInterface(c) {
  if (!c.device.ospf) return iosNoOspf(c);
  const N = window.NetLogic;
  const info = window.NetLogic.ospfInfo(state.devices, state.connections, c.device.id);
  const lines = [`${'Interface'.padEnd(13)}${'PID'.padEnd(6)}${'Area'.padEnd(16)}${'IP Address/Mask'.padEnd(19)}${'Cost'.padEnd(6)}${'State'.padEnd(6)}Nbrs F/C`];
  info.interfaces.forEach((i) => {
    lines.push(`${i.ifName.padEnd(13)}${String(c.device.ospf.pid).padEnd(6)}${String(i.area).padEnd(16)}${`${i.ip}/${N.maskLength(i.mask)}`.padEnd(19)}${'1'.padEnd(6)}${i.role.padEnd(6)}${i.nbrs}/${i.nbrs}`);
  });
  if (!info.interfaces.length) lines.push('', '※ network コマンドに一致するインターフェースがありません(IPアドレスとワイルドカードを確認)');
  await iosOut(c.device, ...lines);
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
  if ((o.passive || []).length) lines.push('  Passive Interface(s):', ...o.passive.map((n) => `    ${fullIfName(n)}`));
  lines.push('  Routing Information Sources:', '    Gateway         Distance      Last Update');
  [...new Set(info.neighbors.map((n) => n.rid))].forEach((rid) => lines.push(`    ${rid.padEnd(16)}${'110'.padStart(8)}      00:00:12`));
  lines.push('  Distance: (default is 110)');
  await iosOut(c.device, ...lines);
}

// OSPF のネイバーの変化(コマンドの前後で比べて、実機と同じログを出す)
function iosOspfSnapshot(device) {
  if (device.type !== 'router' && !device.layer3) return null;
  const info = window.NetLogic.ospfInfo(state.devices, state.connections, device.id);
  return { nbrs: new Map(info.neighbors.map((n) => [`${n.rid}|${n.ifName}`, n])), issues: info.issues };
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

// ---- ACL(アクセスリスト) ----

const ACL_ACTIONS = ['permit', 'deny', 'remark'];

function aclActionOf(word) {
  const w = String(word || '').toLowerCase();
  const hits = ACL_ACTIONS.filter((a) => a.startsWith(w));
  return w && hits.length === 1 ? hits[0] : null;
}

function iosCurAcl(c) {
  return window.NetLogic.findAcl(c.device, c.st.acl);
}

// ACL に1行足す。words は permit/deny の後ろ、offset は words の先頭が c.rest の何番目か
async function aclAddEntry(c, acl, action, words, offset, seq) {
  const N = window.NetLogic;
  let entry;
  if (action === 'remark') {
    if (!words.length) return iosOut(c.device, '% Incomplete command.');
    entry = { action: 'remark', remark: words.join(' ') };
  } else {
    const r = N.parseAclEntry(acl.type, words);
    if (r.incomplete) return iosOut(c.device, '% Incomplete command.');
    if (r.bad != null) return iosBad(c, offset + r.bad);
    entry = { action, ...r.entry };
  }
  if (seq != null) {
    if (acl.entries.some((e) => e.seq === seq)) return iosOut(c.device, '% Duplicate sequence number');
    entry.seq = seq;
  } else {
    const text = N.aclEntryText(acl, entry, 'cfg');
    if (action !== 'remark' && acl.entries.some((e) => N.aclEntryText(acl, e, 'cfg') === text)) return null;
    entry.seq = acl.entries.reduce((m, e) => Math.max(m, e.seq), 0) + 10;
  }
  acl.entries.push(entry);
  acl.entries.sort((a, b) => a.seq - b.seq);
  iosApplied();
  const rules = acl.entries.filter((e) => e.action !== 'remark');
  if (action === 'deny' && rules.every((e) => e.action === 'deny') && !acl.hinted) {
    acl.hinted = true;
    log(`💡 ACL ${acl.name}: ACL の最後には見えない「deny any」があります。permit の行が1つも無いと、全部止まります`);
  }
  if (acl.type === 'standard' && action !== 'remark' && !acl.placeHint) {
    acl.placeHint = true;
    log('💡 インターフェースに付けるなら: 標準ACLは送信元しか見ないので、宛先の近く(宛先側のルーターの出口)に付けるのが基本です。拡張ACLは送信元の近くに付けます');
  }
  return null;
}

async function cfgAccessList(c) {
  const N = window.NetLogic;
  const [name, act] = c.rest;
  if (!name) return iosOut(c.device, '% Incomplete command.  (例: access-list 1 permit 192.168.1.0 0.0.0.255)');
  const type = N.aclTypeOfNumber(name);
  if (!type) {
    await iosBad(c, 0);
    await iosOut(c.device, '(番号は 1-99 = 標準ACL、100-199 = 拡張ACL。名前を付けるときは ip access-list standard|extended <名前>)');
    return null;
  }
  if (!act) return iosOut(c.device, '% Incomplete command.');
  const action = aclActionOf(act);
  if (!action) return iosBad(c, 1);
  let acl = N.findAcl(c.device, name);
  if (!acl) {
    acl = { name, type, named: false, entries: [] };
    c.device.acls.push(acl);
  }
  return aclAddEntry(c, acl, action, c.rest.slice(2), 2);
}

async function cfgNoAccessList(c) {
  const name = c.rest[0];
  if (!name) return iosOut(c.device, '% Incomplete command.');
  const before = c.device.acls.length;
  c.device.acls = c.device.acls.filter((a) => a.name !== name);
  if (before !== c.device.acls.length) {
    iosApplied();
    if (c.rest.length > 1) log(`💡 番号付きACLでは「no access-list ${name} ...」は1行だけでなく ACL ${name} 全体を消します(1行だけ消すには ip access-list で入って no <番号>)`);
  }
  return null;
}

async function cfgIpAccessList(c, type) {
  const N = window.NetLogic;
  const name = c.rest[0];
  if (!name) return iosOut(c.device, '% Incomplete command.');
  if (c.rest.length > 1) return iosBad(c, 1);
  const numType = N.aclTypeOfNumber(name);
  if ((numType && numType !== type) || (/^\d+$/.test(name) && !numType)) return iosOut(c.device, '% Invalid access list name.');
  let acl = N.findAcl(c.device, name);
  if (acl && acl.type !== type) return iosOut(c.device, `% A named ${acl.type} IP access list with this name already exists`);
  if (!acl) {
    acl = { name, type, named: !numType, entries: [] };
    c.device.acls.push(acl);
    iosApplied();
  }
  c.st.mode = type === 'standard' ? 'nacl-std' : 'nacl-ext';
  c.st.acl = name;
  return null;
}

async function cfgNoIpAccessList(c) {
  const name = c.rest[0];
  if (!name) return iosOut(c.device, '% Incomplete command.');
  c.device.acls = c.device.acls.filter((a) => a.name !== name);
  iosApplied();
  return null;
}

// ip access-list のモードで「10 permit ...」のように番号付きで書いた行(番号でなければグローバル設定のコマンドとして試す)
async function aclSeqLine(c) {
  const first = c.rest[0] || '';
  if (!/^\d+$/.test(first)) {
    const g = iosWalk(iosConfigTree(c.device), c.toks);
    if (!g.error) {
      c.st.mode = 'config';
      const sub = { ...c, base: g.i, rest: c.toks.slice(g.i).map((x) => x.t) };
      return g.node.run(sub);
    }
    return iosError(c, { error: 'invalid', i: 0 });
  }
  const seq = Number(first);
  if (seq < 1 || seq > 2147483647) return iosBad(c, 0);
  if (!c.rest[1]) return iosOut(c.device, '% Incomplete command.');
  const action = aclActionOf(c.rest[1]);
  if (!action) return iosBad(c, 1);
  return aclAddEntry(c, iosCurAcl(c), action, c.rest.slice(2), 2, seq);
}

async function aclLine(c, action) {
  return aclAddEntry(c, iosCurAcl(c), action, c.rest, 0);
}

async function aclNoLine(c) {
  const N = window.NetLogic;
  const acl = iosCurAcl(c);
  if (!c.rest.length) return iosOut(c.device, '% Incomplete command.');
  if (/^\d+$/.test(c.rest[0])) {
    const seq = Number(c.rest[0]);
    acl.entries = acl.entries.filter((e) => e.seq !== seq);
    iosApplied();
    return null;
  }
  const action = aclActionOf(c.rest[0]);
  if (!action || action === 'remark') return iosBad(c, 0);
  const r = N.parseAclEntry(acl.type, c.rest.slice(1));
  if (r.incomplete) return iosOut(c.device, '% Incomplete command.');
  if (r.bad != null) return iosBad(c, 1 + r.bad);
  const text = N.aclEntryText(acl, { action, ...r.entry }, 'cfg');
  acl.entries = acl.entries.filter((e) => N.aclEntryText(acl, e, 'cfg') !== text);
  iosApplied();
  return null;
}

function iosAclTree(type) {
  const what = type === 'standard'
    ? '<送信元>  any / host 192.168.1.10 / 192.168.1.0 0.0.0.255'
    : '<プロトコル ip|icmp|tcp|udp> <送信元> [eq ポート] <宛先> [eq ポート]';
  return {
    arg: '<シーケンス番号> permit|deny ...',
    run: aclSeqLine,
    k: {
      permit: { h: '通す条件', arg: what, run: (c) => aclLine(c, 'permit') },
      deny: { h: '止める条件', arg: what, run: (c) => aclLine(c, 'deny') },
      remark: { h: 'メモ(動作には関係なし)', arg: '<メモ>', run: (c) => aclLine(c, 'remark') },
      no: { h: '行を消す', arg: '<シーケンス番号> | permit ... | deny ...', run: aclNoLine },
      ...iosCommonConfigKeys(),
    },
  };
}

// 今設定しているインターフェース(ポート / サブインターフェース / SVI / Port-channel)の、IP などの設定データ
function iosCurL3(c) {
  if (c.st.mode === 'subif') return [iosCurSub(c)].filter(Boolean);
  if (c.st.mode === 'svi') return [iosCurSvi(c)].filter(Boolean);
  if (c.st.mode === 'if' && c.st.po != null) return [iosPo(c.device, c.st.po)].filter(Boolean); // メンバーには入れない
  return iosCurPorts(c);
}

function aclDirOf(word) {
  const w = String(word || '').toLowerCase();
  if (w && 'in'.startsWith(w)) return 'in';
  if (w && 'out'.startsWith(w)) return 'out';
  return null;
}

async function ifAccessGroup(c) {
  const N = window.NetLogic;
  const [name, d] = c.rest;
  if (!name || !d) return iosOut(c.device, '% Incomplete command.  (例: ip access-group 1 out)');
  const dir = aclDirOf(d);
  if (!dir) return iosBad(c, 1);
  iosCurL3(c).forEach((x) => {
    if (dir === 'in') x.aclIn = name;
    else x.aclOut = name;
  });
  iosApplied();
  const acl = N.findAcl(c.device, name);
  if (!acl) await iosOut(c.device, `※ ACL ${name} はまだありません(無い ACL を付けると、IOS と同じく全部通します)`);
  else if (!acl.entries.some((e) => e.action === 'permit')) log(`⚠ ACL ${name} に permit がありません。このインターフェースの${dir === 'in' ? '入ってくる' : '出ていく'}通信は全部止まります(最後の暗黙の deny any)`);
  return null;
}

async function ifNoAccessGroup(c) {
  const d = c.rest[c.rest.length - 1];
  if (!d) return iosOut(c.device, '% Incomplete command.');
  const dir = aclDirOf(d);
  if (!dir) return iosBad(c, c.rest.length - 1);
  iosCurL3(c).forEach((x) => {
    if (dir === 'in') delete x.aclIn;
    else delete x.aclOut;
  });
  iosApplied();
  return null;
}

async function ifNat(c, role) {
  iosCurL3(c).forEach((x) => {
    x.nat = role;
  });
  iosApplied();
  return null;
}

// ---- NAT ----

async function natStaticCmd(c) {
  const N = window.NetLogic;
  const [local, global] = c.rest;
  if (!local || !global) return iosOut(c.device, '% Incomplete command.  (例: ip nat inside source static 192.168.1.100 203.0.113.5)');
  if (!N.isValidIp(local)) return iosBad(c, 0);
  if (!N.isValidIp(global)) return iosBad(c, 1);
  if (c.rest.length > 2) return iosBad(c, 2);
  const nat = c.device.nat;
  const dup = nat.statics.find((s) => s.local === local || s.global === global);
  if (dup) return iosOut(c.device, `% similar static entry (${dup.local} -> ${dup.global}) already exists`);
  nat.statics.push({ local, global });
  iosApplied();
  return null;
}

async function natListCmd(c) {
  const N = window.NetLogic;
  const [acl, kw] = c.rest;
  if (!acl || !kw) return iosOut(c.device, '% Incomplete command.  (例: ip nat inside source list 1 interface g0/1 overload)');
  const words = c.rest.slice(2);
  const overload = words.length > 0 && 'overload'.startsWith(words[words.length - 1].toLowerCase()) && words[words.length - 1].length >= 2;
  const target = overload ? words.slice(0, -1) : words;
  const k = kw.toLowerCase();
  let rule;
  if (k.length >= 1 && 'interface'.startsWith(k)) {
    const r = parseIfToken(c.device, target.join(''));
    if (!r) return target.length ? iosBad(c, 2) : iosOut(c.device, '% Incomplete command.');
    rule = { acl, iface: r.sub != null ? `${r.port.name}.${r.sub}` : r.port.name, overload: true };
    if (!overload) await iosOut(c.device, '※ interface を使う NAT は overload(PAT)として動かします');
  } else if (k.length >= 1 && 'pool'.startsWith(k)) {
    if (target.length !== 1) return target.length ? iosBad(c, 3) : iosOut(c.device, '% Incomplete command.');
    rule = { acl, pool: target[0], overload };
  } else {
    return iosBad(c, 1);
  }
  const nat = c.device.nat;
  nat.rules = nat.rules.filter((x) => x.acl !== acl);
  nat.rules.push(rule);
  iosApplied();
  if (!N.findAcl(c.device, acl)) log(`💡 ACL ${acl} がまだありません。NAT するアドレスを ACL で決めます(例: access-list ${acl} permit 192.168.1.0 0.0.0.255)`);
  if (rule.pool && !nat.pools.some((p) => p.name === rule.pool)) log(`💡 NAT プール ${rule.pool} がまだありません(ip nat pool ${rule.pool} <開始> <終了> netmask <マスク>)`);
  return null;
}

async function natPoolCmd(c) {
  const N = window.NetLogic;
  const [name, start, end, kw, m] = c.rest;
  if (!name || !start || !end || !kw || !m) return iosOut(c.device, '% Incomplete command.  (例: ip nat pool PUB 203.0.113.10 203.0.113.14 netmask 255.255.255.248)');
  if (!N.isValidIp(start)) return iosBad(c, 1);
  if (!N.isValidIp(end)) return iosBad(c, 2);
  let mask;
  if ('netmask'.startsWith(kw.toLowerCase())) {
    if (!validMask(m)) return iosBad(c, 4);
    mask = m;
  } else if ('prefix-length'.startsWith(kw.toLowerCase())) {
    const n = Number(m);
    if (!Number.isInteger(n) || n < 1 || n > 32) return iosBad(c, 4);
    mask = N.intToIp(n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0);
  } else {
    return iosBad(c, 3);
  }
  if (N.ipToInt(start) > N.ipToInt(end)) return iosOut(c.device, '%End address less than start address');
  if (!N.sameSubnet(start, mask, end)) return iosOut(c.device, '%Start and end addresses on different subnets');
  const nat = c.device.nat;
  nat.pools = nat.pools.filter((p) => p.name !== name);
  nat.pools.push({ name, start, end, mask });
  iosApplied();
  return null;
}

async function noNatStatic(c) {
  const [local, global] = c.rest;
  if (!local || !global) return iosOut(c.device, '% Incomplete command.');
  c.device.nat.statics = c.device.nat.statics.filter((s) => !(s.local === local && s.global === global));
  iosApplied();
  return null;
}

async function noNatList(c) {
  const acl = c.rest[0];
  if (!acl) return iosOut(c.device, '% Incomplete command.');
  c.device.nat.rules = c.device.nat.rules.filter((r) => r.acl !== acl);
  iosApplied();
  return null;
}

async function noNatPool(c) {
  const name = c.rest[0];
  if (!name) return iosOut(c.device, '% Incomplete command.');
  if (c.device.nat.rules.some((r) => r.pool === name)) return iosOut(c.device, `%Pool ${name} in use, cannot destroy`);
  c.device.nat.pools = c.device.nat.pools.filter((p) => p.name !== name);
  iosApplied();
  return null;
}

function natRuleText(r) {
  return `ip nat inside source list ${r.acl} ${r.iface ? `interface ${fullIfName(r.iface)}` : `pool ${r.pool}`}${r.overload ? ' overload' : ''}`;
}

// ---- show / clear ----

async function showAccessLists(c) {
  const N = window.NetLogic;
  const want = c.rest[0];
  const acls = c.device.acls.filter((a) => !want || a.name === want);
  if (!acls.length) {
    await iosOut(c.device, want ? `(ACL ${want} はありません)` : '(ACL はありません。access-list か ip access-list で作ります)');
    return;
  }
  const lines = [];
  acls.forEach((a) => {
    const hits = N.aclMatches(c.device.id, a.name);
    lines.push(`${a.type === 'standard' ? 'Standard' : 'Extended'} IP access list ${a.name}`);
    a.entries.filter((e) => e.action !== 'remark').forEach((e) => {
      const m = hits[e.seq] ? ` (${hits[e.seq]} match${hits[e.seq] > 1 ? 'es' : ''})` : '';
      lines.push(`    ${e.seq} ${N.aclEntryText(a, e, 'show')}${m}`);
    });
    if (hits.implicit) lines.push(`    (暗黙の deny any で止まった数: ${hits.implicit}。実機では表示されません)`);
  });
  await iosOut(c.device, ...lines);
}

function iosL3List(device) {
  return window.NetLogic.l3Configs(device).map((x) => ({ name: x.name, cfg: x.cfg, port: { id: x.portId } }));
}

async function showIpInterface(c) {
  const N = window.NetLogic;
  const { device } = c;
  let list = iosL3List(device);
  if (c.rest.length) {
    const name = iosL3Name(device, c.rest.join(''));
    if (!name) return iosBad(c, 0);
    list = list.filter((x) => x.name === name);
    if (!list.length) return iosBad(c, 0);
  }
  const lines = [];
  list.forEach(({ name, cfg, port }) => {
    const s = iosStatus(device, port);
    const st = s === 'admin' ? 'administratively down, line protocol is down' : s === 'up' ? 'up, line protocol is up' : 'down, line protocol is down';
    lines.push(`${fullIfName(name)} is ${st}`);
    if (!N.isValidIp(cfg.ip) || !N.isValidIp(cfg.mask)) {
      lines.push('  Internet protocol processing disabled');
      return;
    }
    lines.push(
      `  Internet address is ${cfg.ip}/${N.maskLength(cfg.mask)}`,
      '  Broadcast address is 255.255.255.255',
      '  MTU is 1500 bytes',
      `  Helper address is ${(cfg.helpers || []).join(', ') || 'not set'}`,
      `  Outgoing access list is ${cfg.aclOut || 'not set'}`,
      `  Inbound  access list is ${cfg.aclIn || 'not set'}`,
      '  Proxy ARP is enabled',
      '  Security level is default',
      '  ICMP redirects are always sent',
      '  ICMP unreachables are always sent',
    );
    lines.push(cfg.nat ? `  Network address translation is enabled, interface in domain ${cfg.nat}` : '  Network address translation is disabled');
  });
  await iosOut(device, ...lines);
}

async function showNatTranslations(c) {
  const N = window.NetLogic;
  const list = N.natTranslations(state.devices, c.device.id);
  const col = (t) => padEndW(t, 22);
  const ap = (ip, port) => (port != null ? `${ip}:${port}` : ip);
  const lines = [`Pro  ${col('Inside global')}${col('Inside local')}${col('Outside local')}Outside global`];
  list.forEach((e) => {
    if (!e.proto) {
      lines.push(`---  ${col(e.global)}${col(e.local)}${col('---')}---`);
      return;
    }
    const o = ap(e.outside, e.outsidePort);
    lines.push(`${padEndW(e.proto, 5)}${col(ap(e.global, e.globalPort))}${col(ap(e.local, e.localPort))}${col(o)}${o}`);
  });
  if (!list.length) lines.push('', '(変換はまだありません。inside のPCから outside へ ping などをすると増えます)');
  await iosOut(c.device, ...lines);
}

async function showNatStatistics(c) {
  const N = window.NetLogic;
  const { device } = c;
  const nat = device.nat;
  const list = N.natTranslations(state.devices, device.id);
  const statics = list.filter((e) => e.type === 'static' && !e.proto).length;
  const ext = list.filter((e) => e.proto).length;
  const ifs = iosL3List(device);
  const lines = [
    `Total active translations: ${list.length} (${statics} static, ${list.length - statics} dynamic; ${ext} extended)`,
    'Outside interfaces:',
    ...ifs.filter((x) => x.cfg.nat === 'outside').map((x) => `  ${fullIfName(x.name)}`),
    'Inside interfaces:',
    ...ifs.filter((x) => x.cfg.nat === 'inside').map((x) => `  ${fullIfName(x.name)}`),
    `Hits: ${ext}  Misses: 0`,
    'Dynamic mappings:',
    '-- Inside Source',
  ];
  nat.rules.forEach((r, i) => {
    lines.push(`[Id: ${i + 1}] access-list ${r.acl} ${r.iface ? `interface ${fullIfName(r.iface)}` : `pool ${r.pool}`}${r.overload ? ' overload' : ''} refcount ${list.filter((e) => e.proto).length}`);
    const p = r.pool && nat.pools.find((x) => x.name === r.pool);
    if (p) {
      const total = N.natPoolAddrs(p).length;
      const used = list.filter((e) => e.type === 'dynamic' && !e.proto && N.natPoolAddrs(p).includes(e.global)).length;
      lines.push(` pool ${p.name}: netmask ${p.mask}`, `\tstart ${p.start} end ${p.end}`, `\ttype generic, total addresses ${total}, allocated ${used} (${total ? Math.floor((used / total) * 100) : 0}%), misses 0`);
    }
  });
  await iosOut(device, ...lines);
}

async function clearNat(c) {
  window.NetLogic.clearNatTranslations(c.device.id);
  return null;
}

async function clearAclCounters(c) {
  window.NetLogic.clearAclMatches(c.device.id);
  return null;
}

// running-config: インターフェースの ACL / NAT の行
function iosIfAclNatLines(cfg) {
  const L = [];
  if (cfg.relayTrusted) L.push(' ip dhcp relay information trusted');
  (cfg.helpers || []).forEach((h) => L.push(` ip helper-address ${h}`));
  if (cfg.aclIn) L.push(` ip access-group ${cfg.aclIn} in`);
  if (cfg.aclOut) L.push(` ip access-group ${cfg.aclOut} out`);
  if (cfg.nat) L.push(` ip nat ${cfg.nat}`);
  L.push(...iosHsrpLines(cfg));
  return L;
}

// running-config: NAT と ACL の行(グローバル)
function iosNatConfigLines(device) {
  const nat = device.nat;
  const L = [];
  nat.pools.forEach((p) => L.push(`ip nat pool ${p.name} ${p.start} ${p.end} netmask ${p.mask}`));
  nat.rules.forEach((r) => L.push(natRuleText(r)));
  nat.statics.forEach((s) => L.push(`ip nat inside source static ${s.local} ${s.global}`));
  return L;
}

function iosAclConfigLines(device) {
  const N = window.NetLogic;
  const L = [];
  device.acls.filter((a) => a.named).forEach((a) => {
    L.push(`ip access-list ${a.type} ${a.name}`);
    a.entries.forEach((e) => L.push(` ${N.aclEntryText(a, e, 'cfg')}`));
  });
  device.acls.filter((a) => !a.named).forEach((a) => {
    a.entries.forEach((e) => L.push(`access-list ${a.name} ${N.aclEntryText(a, e, 'cfg')}`));
  });
  if (L.length) L.push('!');
  return L;
}

// ---- STP / EtherChannel ----

function iosPo(device, group) {
  return (device.portChannels || []).find((p) => p.id === group) || null;
}

// "po1" "Port-channel 1" -> 1
function parsePoToken(text) {
  const m = String(text).replace(/\s+/g, '').match(/^([a-z-]+)(\d+)$/i);
  if (!m || m[1].length < 2 || !'port-channel'.startsWith(m[1].toLowerCase())) return null;
  return Number(m[2]);
}

function stpPortObj(p) {
  if (!p.stp) p.stp = { portfast: false, bpduguard: false, cost: null, priority: 128 };
  return p.stp;
}

// Port-channel の up/down(全スイッチ分)。設定の前後で比べてログを出す
function iosEcSnapshot() {
  const snap = new Map();
  state.devices.filter((d) => d.type === 'switch').forEach((sw) => {
    window.NetLogic.etherChannelInfo(state.devices, state.connections, sw.id).forEach((g) => snap.set(`${sw.id}|${g.group}`, g.up));
  });
  return snap;
}

function iosEcDiff(device, before) {
  const after = iosEcSnapshot();
  const mine = [];
  after.forEach((up, key) => {
    const was = Boolean(before.get(key));
    if (up === was) return;
    const [swId, group] = key.split('|');
    const name = `Port-channel${group}`;
    const lines = up
      ? [`%LINK-5-CHANGED: Interface ${name}, changed state to up`, `%LINEPROTO-5-UPDOWN: Line protocol on Interface ${name}, changed state to up`]
      : [`%LINEPROTO-5-UPDOWN: Line protocol on Interface ${name}, changed state to down`, `%LINK-3-UPDOWN: Interface ${name}, changed state to down`];
    if (swId === device.id) mine.push(...lines);
    else {
      const other = state.devices.find((d) => d.id === swId);
      if (other) iosMsg(other, ...lines);
    }
  });
  return mine;
}

async function ifChannelGroup(c) {
  const { device, st } = c;
  if (st.po != null) {
    await iosOut(device, '% channel-group はメンバーにする物理ポート(interface fa0/1 など)で設定します');
    return;
  }
  const [num, kw, modeWord] = c.rest;
  if (!num) return iosOut(device, '% Incomplete command.');
  const group = Number(num);
  if (!Number.isInteger(group) || group < 1 || group > 6) return iosBad(c, 0);
  if (!kw) return iosOut(device, '% Incomplete command.');
  if (!'mode'.startsWith(kw.toLowerCase())) return iosBad(c, 1);
  if (!modeWord) return iosOut(device, '% Incomplete command.');
  const modes = ['active', 'passive', 'desirable', 'auto', 'on'].filter((m) => m.startsWith(modeWord.toLowerCase()));
  if (modes.length > 1) return iosOut(device, `% Ambiguous command:  "${c.line.trim()}"`);
  if (!modes.length || c.rest.length > 3) return iosBad(c, modes.length ? 3 : 2);
  const mode = modes[0];
  const ports = iosCurPorts(c);
  const N = window.NetLogic;
  const secured = ports.find((p) => p.psec && p.psec.enabled);
  if (secured) {
    await iosOut(device, `% ${fullIfName(secured.name)} はポートセキュリティが有効なので、EtherChannel に入れられません(先に no switchport port-security)`);
    return;
  }
  const authed = ports.find(dot1xInUse);
  if (authed) {
    await iosOut(device, `% ${fullIfName(authed.name)} は 802.1X が有効なので、EtherChannel に入れられません(先に no authentication port-control)`);
    return;
  }
  const guarded = ports.find((p) => p.ipsg);
  if (guarded) {
    await iosOut(device, `% ${fullIfName(guarded.name)} は IP ソースガードが有効なので、EtherChannel に入れられません(先に no ip verify source)`);
    return;
  }
  // 同じグループの中で LACP と PAgP は混ぜられない
  const others = device.ports.filter((p) => p.channel && p.channel.group === group && !ports.includes(p));
  const proto = (m) => ({ active: 'lacp', passive: 'lacp', desirable: 'pagp', auto: 'pagp', on: 'on' }[m]);
  if (others.some((p) => proto(p.channel.mode) !== proto(mode))) {
    await iosOut(device, `Command rejected (Port-channel${group}, ${ports[0].name}): Invalid etherchnl mode`, `(Port-channel${group} のほかのポートは ${others[0].channel.mode} です。LACP・PAgP・on は混ぜられません)`);
    return;
  }
  let po = iosPo(device, group);
  // L2 のポートと L3 のポートは、同じ束に入れられない
  const l3 = Boolean((po || ports[0]).routed);
  const odd = ports.find((p) => Boolean(p.routed) !== l3);
  if (odd) {
    await iosOut(device, `Command rejected (Port-channel${group}, ${odd.name}): Either port is L2 and port-channel is L3, or vice-versa`);
    log(`💡 ${device.name}: ${odd.name} は ${odd.routed ? 'L3(no switchport)' : 'L2(switchport)'}、Port-channel${group} は ${l3 ? 'L3' : 'L2'} なので混ぜられません。先に ${odd.name} を ${l3 ? 'no switchport' : 'switchport'} にそろえます`);
    return;
  }
  if (!po) {
    po = N.newPortChannel(group, ports[0]);
    device.portChannels.push(po);
    device.portChannels.sort((a, b) => a.id - b.id);
    await iosOut(device, `Creating a port-channel interface Port-channel ${group}`);
  }
  ports.forEach((p) => {
    // Port-channel の設定(access/trunk・VLAN)をメンバーにも合わせる
    Object.assign(p, { mode: po.mode, accessVlan: po.accessVlan, allowedVlans: po.allowedVlans, nativeVlan: po.nativeVlan });
    p.channel = { group, mode };
    if (p.routed) {
      if (N.isValidIp(p.ip)) log(`💡 ${device.name} ${p.name} の IP アドレス ${p.ip} は消えました。束ねたあとは interface port-channel ${group} に付けます`);
      setPortRouted(p, false);
      setPortRouted(p, true);
    }
  });
  iosApplied();
  if (mode === 'passive' || mode === 'auto') log(`💡 ${mode} は自分からは誘わない待ちのモードです。相手が ${mode === 'passive' ? 'active' : 'desirable'} でないと束ねられません`);
}

async function ifNoChannelGroup(c) {
  iosCurPorts(c).forEach((p) => {
    delete p.channel;
  });
  iosApplied();
}

async function ifPortfast(c, on) {
  const ports = iosCurPorts(c);
  ports.forEach((p) => {
    stpPortObj(p).portfast = on;
  });
  iosApplied();
  if (!on) return;
  const lines = [
    '%Warning: portfast should only be enabled on ports connected to a single',
    ' host. Connecting hubs, concentrators, switches, bridges, etc... to this',
    ' interface  when portfast is enabled, can cause temporary bridging loops.',
    ' Use with CAUTION',
    '',
  ];
  ports.filter((p) => p.name).forEach((p) => {
    lines.push(`%Portfast has been configured on ${fullIfName(p.name)} but will only`, ' have effect when the interface is in a non-trunking mode.');
  });
  await iosOut(c.device, ...lines);
}

async function ifBpduGuard(c, on) {
  iosCurPorts(c).forEach((p) => {
    stpPortObj(p).bpduguard = on;
  });
  iosApplied();
}

async function ifStpCost(c, reset) {
  let v = null;
  if (!reset) {
    if (!c.rest.length) return iosOut(c.device, '% Incomplete command.');
    v = Number(c.rest[0]);
    if (!Number.isInteger(v) || v < 1 || v > 200000000) return iosBad(c, 0);
  }
  iosCurPorts(c).forEach((p) => {
    stpPortObj(p).cost = v;
  });
  iosApplied();
}

async function ifStpPriority(c, reset) {
  let v = 128;
  if (!reset) {
    if (!c.rest.length) return iosOut(c.device, '% Incomplete command.');
    v = Number(c.rest[0]);
    if (!Number.isInteger(v) || v < 0 || v > 240) return iosBad(c, 0);
    if (v % 16) {
      await iosOut(c.device, '% Port Priority in increments of 16 is required', 'Allowed values are:', '  0   16  32  48  64  80  96  112 128 144 160 176 192 208 224 240');
      return;
    }
  }
  iosCurPorts(c).forEach((p) => {
    stpPortObj(p).priority = v;
  });
  iosApplied();
}

async function cfgStpMode(c, mode) {
  if (mode === 'mst') {
    await iosOut(c.device, '※ このシミュレーターは pvst と rapid-pvst に対応しています(MST は未対応)');
    return;
  }
  c.device.stp.mode = mode;
  iosApplied();
}

// spanning-tree vlan <一覧> [priority <値> | root primary|secondary]
async function cfgStpVlan(c) {
  const { device } = c;
  const N = window.NetLogic;
  if (!c.rest.length) return iosOut(device, '% Incomplete command.');
  const set = N.parseVlanList(c.rest[0]);
  if (!set || set === 'all') return iosBad(c, 0);
  const vlans = [...set].sort((a, b) => a - b);
  const kw = (c.rest[1] || '').toLowerCase();
  if (!kw) {
    device.stp.disabled = device.stp.disabled.filter((v) => !set.has(v));
    iosApplied();
    return;
  }
  if ('priority'.startsWith(kw)) {
    if (!c.rest[2]) return iosOut(device, '% Incomplete command.');
    const v = Number(c.rest[2]);
    if (!Number.isInteger(v) || v < 0 || v > 61440) return iosBad(c, 2);
    if (v % 4096) {
      await iosOut(device, '% Bridge Priority must be in increments of 4096.', '% Allowed values are:',
        '  0     4096  8192  12288 16384 20480 24576 28672',
        '  32768 36864 40960 45056 49152 53248 57344 61440');
      return;
    }
    vlans.forEach((vl) => { device.stp.priorities[vl] = v; });
    iosApplied();
    return;
  }
  if ('root'.startsWith(kw) && kw.length >= 2) {
    const which = (c.rest[2] || '').toLowerCase();
    if (!which) return iosOut(device, '% Incomplete command.');
    const primary = 'primary'.startsWith(which);
    if (!primary && !'secondary'.startsWith(which)) return iosBad(c, 2);
    for (const vl of vlans) {
      if (!primary) {
        device.stp.priorities[vl] = 28672;
        continue;
      }
      // root primary: 24576。ほかにもっと小さいスイッチがあれば、それより 4096 小さくする
      const others = state.devices.filter((d) => d.type === 'switch' && d.id !== device.id && d.vlans.some((x) => x.id === vl))
        .map((d) => (Number.isInteger(d.stp.priorities[vl]) ? d.stp.priorities[vl] : 32768));
      const low = others.length ? Math.min(...others) : 32768;
      const target = low > 24576 ? 24576 : low - 4096;
      if (target < 0) {
        await iosOut(device, `% Failed to make the bridge root for vlan ${vl}`);
        continue;
      }
      device.stp.priorities[vl] = target;
    }
    iosApplied();
    return;
  }
  await iosBad(c, 1);
}

async function cfgNoStpVlan(c) {
  const { device } = c;
  if (!c.rest.length) return iosOut(device, '% Incomplete command.');
  const set = window.NetLogic.parseVlanList(c.rest[0]);
  if (!set || set === 'all') return iosBad(c, 0);
  const kw = (c.rest[1] || '').toLowerCase();
  if (kw) {
    if (!'priority'.startsWith(kw) && !'root'.startsWith(kw)) return iosBad(c, 1);
    set.forEach((v) => { delete device.stp.priorities[v]; });
  } else {
    set.forEach((v) => { if (!device.stp.disabled.includes(v)) device.stp.disabled.push(v); });
    log(`⚠ ${device.name}: VLAN ${[...set].join(',')} の STP を止めました。スイッチ間にループがあるとブロードキャストストームになります`);
  }
  iosApplied();
}

function stpBidLines(bid) {
  return ciscoMac(bid.mac);
}

async function showSpanningTree(c, vlanFilter) {
  const { device } = c;
  const N = window.NetLogic;
  let filter = null;
  if (vlanFilter) {
    if (!c.rest.length) return iosOut(device, '% Incomplete command.');
    filter = Number(c.rest[0]);
    if (!Number.isInteger(filter) || filter < 1 || filter > 4094) return iosBad(c, 0);
  }
  const all = N.stpInfo(state.devices, state.connections, device.id);
  const list = all.filter((v) => filter === null || v.vlan === filter);
  if (filter !== null && !list.length) {
    await iosOut(device, `Spanning tree instance(s) for vlan ${filter} does not exist.`);
    return;
  }
  if (!list.length) {
    await iosOut(device, 'No spanning tree instance exists.', '(up しているポートがありません)');
    return;
  }
  const proto = device.stp.mode === 'rapid-pvst' ? 'rstp' : 'ieee';
  const timers = 'Hello Time  2 sec  Max Age 20 sec  Forward Delay 15 sec';
  const lines = [];
  list.forEach((v) => {
    const vname = `VLAN${String(v.vlan).padStart(4, '0')}`;
    if (!v.enabled) {
      lines.push(vname, '  Spanning tree disabled (no spanning-tree vlan)', '');
      return;
    }
    lines.push(vname, `  Spanning tree enabled protocol ${proto}`);
    lines.push(`  Root ID    Priority    ${v.rootBid.prio}`, `             Address     ${stpBidLines(v.rootBid)}`);
    if (v.isRoot) lines.push('             This bridge is the root');
    else lines.push(`             Cost        ${v.cost}`, `             Port        ${v.rootPort.num}(${fullIfName(v.rootPort.name).replace(/^Po(\d+)$/, 'Port-channel$1')})`);
    lines.push(`             ${timers}`, '');
    lines.push(`  Bridge ID  Priority    ${v.bid.prio}  (priority ${v.priority} sys-id-ext ${v.vlan})`, `             Address     ${stpBidLines(v.bid)}`);
    lines.push(`             ${timers}`, '             Aging Time  20', '');
    lines.push('Interface        Role Sts Cost      Prio.Nbr Type', '---------------- ---- --- --------- -------- --------------------------------');
    v.ports.forEach((p) => {
      lines.push(`${padEndW(p.name, 17)}${p.role} ${p.state} ${String(p.cost).padEnd(10)}${`${p.prio}.${p.num}`.padEnd(9)}${p.edge ? 'P2p Edge' : 'P2p'}`);
    });
    lines.push('');
  });
  await iosOut(device, ...lines);
  const blk = list.filter((v) => v.enabled).flatMap((v) => v.ports.filter((p) => p.state === 'BLK').map((p) => `VLAN ${v.vlan} ${p.name}`));
  if (blk.length) log(`💡 ${device.name}: ${blk.join(', ')} は Altn BLK(ループを防ぐためにブロック中)。ルートポートが切れると代わりに使われます`);
}

// ---- EtherChannel の負荷分散 ----

async function cfgEcLoadBalance(c, method) {
  if (method === 'src-mac') delete c.device.ecLb;
  else c.device.ecLb = method;
  iosApplied();
  log(`💡 ${c.device.name}: 負荷分散の方式は ${method}。このスイッチから出る向きだけに効きます(戻りは相手のスイッチの設定)。スイッチ全体の設定なので、全部の Port-channel に効きます`);
}

async function showEcLoadBalance(c) {
  const m = window.NetLogic.ecMethod(c.device);
  const word = (unit) => {
    const w = m.startsWith('src-dst') ? 'Source XOR Destination' : m.startsWith('src') ? 'Source' : 'Destination';
    return `${w} ${unit} address`;
  };
  const ip = m.endsWith('ip') ? 'IP' : 'MAC';
  await iosOut(
    c.device,
    'EtherChannel Load-Balancing Configuration:', `        ${m}`, '',
    'EtherChannel Load-Balancing Addresses Used Per-Protocol:',
    `Non-IP: ${word('MAC')}`, `  IPv4: ${word(ip)}`, `  IPv6: ${word(ip)}`,
  );
}

async function showEcPortChannel(c, only) {
  const N = window.NetLogic;
  const { device } = c;
  const groups = N.etherChannelInfo(state.devices, state.connections, device.id).filter((g) => only === null || g.group === only);
  const lines = ['                Channel-group listing:', '                ----------------------', ''];
  groups.forEach((g) => {
    const loads = N.ecLoads(state.devices, state.connections, device.id, g.group);
    lines.push(
      `Group: ${g.group}`, '----------', `Port-channel: Po${g.group}`, '------------',
      `Number of ports = ${loads.length}`, `Port state      = Port-channel ${g.up ? 'Ag-Inuse' : 'Ag-Not-Inuse'}`, `Protocol        = ${g.protocol}`, '',
      'Ports in the Port-channel:', '', 'Index   Load   Port     EC state        No of bits', '------+------+------+------------------+-----------',
      ...loads.map((l, i) => `${String(i).padStart(3)}     ${l.load}     ${l.name.padEnd(9)}${'Active'.padEnd(19)}${l.buckets.length}`), '',
    );
  });
  await iosOut(device, ...lines);
  if (groups.some((g) => g.up)) log('💡 Load は、0〜7 の箱のどれを受け持つかを 2進数の位置で表した 16進数です(55 = 0・2・4・6 番、AA = 1・3・5・7 番)');
}

// test etherchannel load-balance interface port-channel 1 ip 10.1.1.1 10.1.1.2
async function iosTestEc(c) {
  const N = window.NetLogic;
  const at = c.rest.findIndex((w) => /^(ip|mac)$/i.test(w));
  const group = at > 0 ? parsePoToken(c.rest.slice(0, at).join('')) : null;
  if (group === null) {
    await iosBad(c, 0);
    return;
  }
  const mac = c.rest[at].toLowerCase() === 'mac';
  const [s, d] = c.rest.slice(at + 1).map((w) => (mac ? parseCiscoMac(w) : N.isValidIp(w) ? w : null));
  if (!s || !d) {
    await iosBad(c, s ? at + 2 : at + 1);
    return;
  }
  const { device } = c;
  if (!iosPo(device, group)) {
    await iosOut(device, `% Port-channel${group} はありません`);
    return;
  }
  const m = N.ecMethod(device);
  const pick = N.ecTest(state.devices, state.connections, device.id, group, mac ? { srcMac: s, dstMac: d } : { srcIp: s, dstIp: d });
  if (!pick) {
    await iosOut(device, `% Port-channel${group} は、束ねているポートがありません`);
    return;
  }
  if (m.endsWith('ip') === mac) {
    await iosOut(device, `% 今の方式は ${m} なので、${mac ? 'ip' : 'mac'} のアドレスで調べます`);
    return;
  }
  await iosOut(device, `Would select ${pick.port.name} of Po${group}`);
  log(`💡 ${device.name} Po${group}: ${pick.text}`);
}

async function showEtherchannel(c) {
  const { device } = c;
  // show etherchannel 1 [summary | port-channel]
  const only = c.rest && c.rest.length ? Number(c.rest[0]) : null;
  if (only !== null) {
    const sub = (c.rest[1] || 'summary').toLowerCase();
    if (!Number.isInteger(only) || !iosPo(device, only)) {
      await iosBad(c, 0);
      return;
    }
    if (sub.length > 1 && 'port-channel'.startsWith(sub)) {
      await showEcPortChannel(c, only);
      return;
    }
    if (!'summary'.startsWith(sub)) {
      await iosBad(c, 1);
      return;
    }
  }
  const groups = window.NetLogic.etherChannelInfo(state.devices, state.connections, device.id).filter((g) => only === null || g.group === only);
  const lines = [
    'Flags:  D - down        P - bundled in port-channel',
    '        I - stand-alone s - suspended',
    '        H - Hot-standby (LACP only)',
    '        R - Layer3      S - Layer2',
    '        U - in use      f - failed to allocate aggregator',
    '',
    '        M - not in use, minimum links not met',
    '        u - unsuitable for bundling',
    '        w - waiting to be aggregated',
    '        d - default port',
    '',
    '',
    `Number of channel-groups in use: ${groups.length}`,
    `Number of aggregators:           ${groups.length}`,
    '',
    'Group  Port-channel  Protocol    Ports',
    '------+-------------+-----------+----------------------------------------------',
  ];
  groups.forEach((g) => {
    const po = `Po${g.group}(${g.po && g.po.routed ? 'R' : 'S'}${g.up ? 'U' : 'D'})`;
    const ports = g.members.map((m) => `${m.name}(${m.flag})`).join(' ');
    lines.push(`${String(g.group).padEnd(7)}${po.padEnd(18)}${g.protocol.padEnd(8)}${ports}`);
  });
  await iosOut(device, ...lines);
  groups.forEach((g) => g.members.filter((m) => m.flag !== 'P' && m.why).forEach((m) => log(`💡 ${device.name} ${m.name}(${m.flag}): ${m.why}`)));
}

// running-config: スイッチポートの L2 設定
function iosSwitchportLines(p) {
  const L = [];
  if (p.mode === 'trunk') {
    if (p.nativeVlan !== 1) L.push(` switchport trunk native vlan ${p.nativeVlan}`);
    if (p.allowedVlans !== 'all') L.push(` switchport trunk allowed vlan ${p.allowedVlans}`);
    L.push(' switchport mode trunk');
  } else if (p.accessVlan !== 1 || p.modeSet) {
    if (p.accessVlan !== 1) L.push(` switchport access vlan ${p.accessVlan}`);
    L.push(' switchport mode access');
  }
  return L;
}

function iosStpPortLines(p) {
  const L = [];
  if (p.channel) L.push(` channel-group ${p.channel.group} mode ${p.channel.mode}`);
  const s = p.stp || {};
  if (s.portfast) L.push(' spanning-tree portfast');
  if (s.bpduguard) L.push(' spanning-tree bpduguard enable');
  if (s.cost) L.push(` spanning-tree cost ${s.cost}`);
  if (Number.isInteger(s.priority) && s.priority !== 128) L.push(` spanning-tree port-priority ${s.priority}`);
  return L;
}

function iosStpGlobalLines(device) {
  const L = [...(device.ecLb ? [`port-channel load-balance ${device.ecLb}`, '!'] : []), `spanning-tree mode ${device.stp.mode}`, 'spanning-tree extend system-id'];
  Object.keys(device.stp.priorities).map(Number).sort((a, b) => a - b)
    .forEach((v) => L.push(`spanning-tree vlan ${v} priority ${device.stp.priorities[v]}`));
  device.stp.disabled.slice().sort((a, b) => a - b).forEach((v) => L.push(`no spanning-tree vlan ${v}`));
  L.push('!');
  return L;
}

// ---- DHCP サーバー / リレー ----

function iosDhcp(device) {
  if (!device.dhcp) device.dhcp = { pools: [], excluded: [], disabled: false };
  return device.dhcp;
}

function iosCurPool(c) {
  return iosDhcp(c.device).pools.find((p) => p.name === c.st.pool) || null;
}

async function cfgDhcpPool(c) {
  const name = c.rest[0];
  if (!name) return iosOut(c.device, '% Incomplete command.');
  if (c.rest.length > 1) return iosBad(c, 1);
  const d = iosDhcp(c.device);
  if (!d.pools.some((p) => p.name === name)) {
    d.pools.push({ name, network: '', mask: '', defaultRouter: '', dns: [], domain: '', lease: '' });
    iosApplied();
  }
  c.st.mode = 'dhcp';
  c.st.pool = name;
  return null;
}

async function cfgNoDhcpPool(c) {
  const name = c.rest[0];
  if (!name) return iosOut(c.device, '% Incomplete command.');
  const d = iosDhcp(c.device);
  if (!d.pools.some((p) => p.name === name)) return iosOut(c.device, `%DHCP pool ${name} does not exist.`);
  d.pools = d.pools.filter((p) => p.name !== name);
  iosApplied();
  return null;
}

function dhcpRangeArgs(c) {
  const N = window.NetLogic;
  const [a, b] = c.rest;
  if (!a) return { err: iosOut(c.device, '% Incomplete command.  (例: ip dhcp excluded-address 192.168.10.1 192.168.10.10)') };
  if (!N.isValidIp(a)) return { err: iosBad(c, 0) };
  if (b != null && !N.isValidIp(b)) return { err: iosBad(c, 1) };
  if (b != null && N.ipToInt(b) < N.ipToInt(a)) return { err: iosOut(c.device, '% Low address is greater than high address') };
  return { start: a, end: b || a };
}

async function cfgDhcpExcluded(c) {
  const r = dhcpRangeArgs(c);
  if (r.err) return r.err;
  const d = iosDhcp(c.device);
  if (!d.excluded.some((e) => e.start === r.start && e.end === r.end)) d.excluded.push({ start: r.start, end: r.end });
  iosApplied();
  return null;
}

async function cfgNoDhcpExcluded(c) {
  const r = dhcpRangeArgs(c);
  if (r.err) return r.err;
  const d = iosDhcp(c.device);
  d.excluded = d.excluded.filter((e) => !(e.start === r.start && e.end === r.end));
  iosApplied();
  return null;
}

async function cfgServiceDhcp(c, on) {
  iosDhcp(c.device).disabled = !on;
  iosApplied();
  return null;
}

// network 192.168.10.0 255.255.255.0 / network 192.168.10.0 /24
async function dhcpNetwork(c) {
  const N = window.NetLogic;
  const pool = iosCurPool(c);
  const [net, m] = c.rest;
  if (!net || !m) return iosOut(c.device, '% Incomplete command.  (例: network 192.168.10.0 255.255.255.0)');
  if (!N.isValidIp(net)) return iosBad(c, 0);
  let mask = m;
  if (/^\/\d+$/.test(m)) {
    const len = Number(m.slice(1));
    if (len < 1 || len > 30) return iosBad(c, 1);
    mask = N.intToIp(len === 0 ? 0 : (0xffffffff << (32 - len)) >>> 0);
  }
  if (!validMask(mask)) return iosBad(c, 1);
  const base = N.intToIp((N.ipToInt(net) & N.ipToInt(mask)) >>> 0);
  if (base !== net) return iosOut(c.device, `% ${net} はネットワークアドレスではありません(${base} を指定します)`);
  const other = iosDhcp(c.device).pools.find((p) => p !== pool && p.network === base && p.mask === mask);
  if (other) return iosOut(c.device, `% ${base}/${N.maskLength(mask)} は、ほかのプール(${other.name})で使っています`);
  pool.network = base;
  pool.mask = mask;
  iosApplied();
  return null;
}

async function dhcpDefaultRouter(c) {
  const N = window.NetLogic;
  const pool = iosCurPool(c);
  if (!c.rest[0]) return iosOut(c.device, '% Incomplete command.');
  if (!N.isValidIp(c.rest[0])) return iosBad(c, 0);
  pool.defaultRouter = c.rest[0];
  iosApplied();
  if (pool.network && !N.ipInNetwork(c.rest[0], pool.network, pool.mask)) {
    log(`⚠ default-router ${c.rest[0]} は、プール ${pool.name} のネットワーク(${pool.network})の外です。PC はゲートウェイに届きません`);
  }
  return null;
}

async function dhcpDnsServer(c) {
  const N = window.NetLogic;
  const pool = iosCurPool(c);
  if (!c.rest.length) return iosOut(c.device, '% Incomplete command.');
  const bad = c.rest.findIndex((x) => !N.isValidIp(x));
  if (bad >= 0) return iosBad(c, bad);
  pool.dns = c.rest.slice(0, 8);
  iosApplied();
  return null;
}

async function dhcpDomainName(c) {
  if (!c.rest[0]) return iosOut(c.device, '% Incomplete command.');
  iosCurPool(c).domain = c.rest[0];
  iosApplied();
  return null;
}

async function dhcpLease(c) {
  const v = c.rest.join(' ');
  if (!v) return iosOut(c.device, '% Incomplete command.');
  if (!/^(infinite|\d+( \d+){0,2})$/i.test(v)) return iosBad(c, 0);
  iosCurPool(c).lease = v.toLowerCase();
  iosApplied();
  return null;
}

// option 43: Lightweight AP に WLC の IP を教える。hex は f1(種類)+ 04(長さ)+ IP の16進
async function dhcpOption(c) {
  const N = window.NetLogic;
  const [code, kind, ...rest] = c.rest;
  if (!code || !kind || !rest.length) return iosOut(c.device, '% Incomplete command.  (例: option 43 ip 192.168.10.5 / option 43 hex f104.c0a8.0a05)');
  if (code !== '43') return iosOut(c.device, '% このシミュレーターで使えるのは option 43(WLC の IP を AP に教える)だけです');
  let ip = '';
  if (/^ip$/i.test(kind)) {
    if (!N.isValidIp(rest[0])) return iosBad(c, 2);
    [ip] = rest;
  } else if (/^h(ex?)?$/i.test(kind)) {
    const m = rest.join('').replace(/[.:]/g, '').toLowerCase().match(/^f104([0-9a-f]{8})$/);
    if (!m) return iosOut(c.device, '% option 43 の hex は、f104 のあとに WLC の IP を16進で続けます(192.168.10.5 → f104.c0a8.0a05)');
    ip = N.intToIp(parseInt(m[1], 16));
  } else return iosBad(c, 1);
  const pool = iosCurPool(c);
  pool.option43 = ip;
  pool.option43Hex = !/^ip$/i.test(kind);
  iosApplied();
  return null;
}

function dhcpOption43Text(pool) {
  if (!pool.option43Hex) return `ip ${pool.option43}`;
  const h = pool.option43.split('.').map((x) => Number(x).toString(16).padStart(2, '0')).join('');
  return `hex f104.${h.slice(0, 4)}.${h.slice(4)}`;
}

function dhcpNoField(field, empty) {
  return async (c) => {
    iosCurPool(c)[field] = empty;
    iosApplied();
    return null;
  };
}

function iosDhcpPoolTree() {
  return {
    k: {
      network: { h: '配るネットワーク', arg: '<ネットワーク> <マスク | /長さ>', run: dhcpNetwork },
      'default-router': { h: 'PC に教えるデフォルトゲートウェイ', arg: '<IPアドレス>', run: dhcpDefaultRouter },
      'dns-server': { h: 'PC に教える DNS サーバー', arg: '<IPアドレス> [IPアドレス...]', run: dhcpDnsServer },
      'domain-name': { h: 'PC に教えるドメイン名', arg: '<名前>', run: dhcpDomainName },
      lease: { h: '貸す期間(この画面では期限切れなし)', arg: '<日 [時間 [分]] | infinite>', run: dhcpLease },
      option: { h: 'DHCP オプション(43 = AP に WLC の IP を教える)', arg: '43 <ip <WLCのIP> | hex f104...>', run: dhcpOption },
      no: {
        h: '設定を取り消す',
        k: {
          option: { h: 'オプションを消す', arg: '43', run: dhcpNoField('option43', '') },
          network: { h: 'ネットワークを消す', arg: '[ネットワーク マスク]', run: async (c) => { const p = iosCurPool(c); p.network = ''; p.mask = ''; iosApplied(); return null; } },
          'default-router': { h: 'ゲートウェイを消す', arg: '[IPアドレス]', run: dhcpNoField('defaultRouter', '') },
          'dns-server': { h: 'DNS サーバーを消す', arg: '[IPアドレス]', run: dhcpNoField('dns', []) },
          'domain-name': { h: 'ドメイン名を消す', arg: '[名前]', run: dhcpNoField('domain', '') },
          lease: { h: '期間を既定(1日)に戻す', run: dhcpNoField('lease', '') },
        },
      },
      ...iosCommonConfigKeys(),
    },
  };
}

async function ifHelper(c) {
  const N = window.NetLogic;
  const ip = c.rest[0];
  if (!ip) return iosOut(c.device, '% Incomplete command.');
  if (!N.isValidIp(ip)) return iosBad(c, 0);
  iosCurL3(c).forEach((x) => {
    if (!x.helpers) x.helpers = [];
    if (!x.helpers.includes(ip)) x.helpers.push(ip);
  });
  iosApplied();
  return null;
}

async function ifNoHelper(c) {
  const ip = c.rest[0];
  iosCurL3(c).forEach((x) => {
    x.helpers = ip ? (x.helpers || []).filter((h) => h !== ip) : [];
    if (!x.helpers.length) delete x.helpers;
  });
  iosApplied();
  return null;
}

async function showDhcpBinding(c) {
  const N = window.NetLogic;
  refreshDhcp();
  const list = N.dhcpBindings(state.devices, c.device.id);
  const lines = [
    'Bindings from all pools not associated with VRF:',
    'IP address       Client-ID/              Lease expiration        Type',
    '                 Hardware address',
  ];
  list.forEach((b) => {
    lines.push(`${b.ip.padEnd(17)}${('01' + ciscoMac(b.mac).replace(/\./g, '')).replace(/(.{4})/g, '$1.').replace(/\.$/, '').padEnd(24)}${'--'.padEnd(24)}Automatic`);
  });
  if (list.length) {
    lines.push('');
    list.forEach((b) => lines.push(`※ ${b.ip} = ${b.host}${b.relay ? `(${b.relay} からリレー)` : ''}`));
  }
  await iosOut(c.device, ...lines);
}

async function showDhcpPool(c) {
  const N = window.NetLogic;
  refreshDhcp();
  const want = c.rest[0];
  const d = iosDhcp(c.device);
  const pools = d.pools.filter((p) => !want || p.name === want);
  if (want && !pools.length) return iosOut(c.device, `%DHCP pool ${want} does not exist.`);
  const binds = N.dhcpBindings(state.devices, c.device.id);
  const lines = [];
  pools.forEach((p) => {
    lines.push('', `Pool ${p.name} :`);
    lines.push(' Utilization mark (high/low)    : 100 / 0');
    lines.push(' Subnet size (first/next)       : 0 / 0');
    if (!p.network) {
      lines.push(' Total addresses                : 0', ' Leased addresses               : 0', ' Pending event                  : none', ' 0 subnet is currently in the pool :');
      return;
    }
    const size = Math.max(0, 2 ** (32 - N.maskLength(p.mask)) - 2);
    const used = binds.filter((b) => b.pool === p.name).length;
    const first = N.ipToInt(p.network) + 1;
    const last = N.ipToInt(p.network) + size;
    lines.push(` Total addresses                : ${size}`);
    lines.push(` Leased addresses               : ${used}`);
    lines.push(' Pending event                  : none');
    lines.push(' 1 subnet is currently in the pool :');
    lines.push(' Current index        IP address range                    Leased addresses');
    const next = binds.filter((b) => b.pool === p.name).reduce((m, b) => Math.max(m, N.ipToInt(b.ip) + 1), first);
    lines.push(` ${N.intToIp(next).padEnd(21)}${(N.intToIp(first) + '      - ' + N.intToIp(last)).padEnd(36)}${used}`);
  });
  if (!pools.length) lines.push('% DHCP プールがありません(ip dhcp pool <名前> で作ります)');
  await iosOut(c.device, ...lines);
}

async function showDhcpConflict(c) {
  await iosOut(c.device, 'IP address        Detection method   Detection time          VRF', '※ このシミュレーターでは、使用中のアドレスは最初から配らないため、重なりは起きません');
}

async function showDhcpStats(c) {
  const n = window.NetLogic.dhcpBindings(state.devices, c.device.id).length;
  await iosOut(c.device,
    `Memory usage         ${4096 + n * 512}`,
    `Address pools        ${iosDhcp(c.device).pools.length}`,
    'Database agents      0',
    `Automatic bindings   ${n}`,
    'Manual bindings      0',
    'Expired bindings     0',
    'Malformed messages   0',
    'Secure arp entries   0',
    '',
    'Message              Received',
    `DHCPDISCOVER         ${n}`,
    `DHCPREQUEST          ${n}`,
    'DHCPDECLINE          0',
    'DHCPRELEASE          0',
    'DHCPINFORM           0',
    '',
    'Message              Sent',
    `DHCPOFFER            ${n}`,
    `DHCPACK              ${n}`,
    'DHCPNAK              0');
}

async function clearDhcpBinding(c) {
  refreshDhcp();
  log(`${c.device.name}: clear ip dhcp binding * — 配った記録を消しました。PC は取り直します(このシミュレーターでは同じアドレスになります)`);
  return null;
}

// running-config: DHCP サーバー
function iosDhcpConfigLines(device) {
  const d = device.dhcp;
  if (!d) return [];
  const L = [];
  if (d.disabled) L.push('no service dhcp', '!');
  if (d.relayTrustAll) L.push('ip dhcp relay information trust-all', '!');
  d.excluded.forEach((e) => L.push(`ip dhcp excluded-address ${e.start}${e.end !== e.start ? ` ${e.end}` : ''}`));
  if (d.excluded.length) L.push('!');
  d.pools.forEach((p) => {
    L.push(`ip dhcp pool ${p.name}`);
    if (p.network) L.push(` network ${p.network} ${p.mask}`);
    if (p.defaultRouter) L.push(` default-router ${p.defaultRouter}`);
    if (p.dns && p.dns.length) L.push(` dns-server ${p.dns.join(' ')}`);
    if (p.domain) L.push(` domain-name ${p.domain}`);
    if (p.option43) L.push(` option 43 ${dhcpOption43Text(p)}`);
    if (p.lease) L.push(` lease ${p.lease}`);
  });
  if (d.pools.length) L.push('!');
  return L;
}

// ---- ポートセキュリティ ----

function psecObj(p) {
  p.psec = Object.assign(window.NetLogic.newPsec(), p.psec);
  return p.psec;
}

// 止めると、自動で覚えた分と違反の数は消える(手で登録した分と sticky は設定に残る)
function psecTurnOff(p) {
  const s = psecObj(p);
  Object.assign(s, { enabled: false, macs: s.macs.filter((m) => m.type !== 'dynamic'), count: 0, last: null, blocked: [] });
}

// sticky を有効にすると、もう自動で覚えた MAC も sticky に変わる(やめると逆)
function psecSetSticky(p, on) {
  const s = psecObj(p);
  s.sticky = on;
  s.macs.forEach((m) => {
    if (m.type === (on ? 'dynamic' : 'sticky')) m.type = on ? 'sticky' : 'dynamic';
  });
}

function parseCiscoMac(text) {
  const m = String(text || '').toLowerCase().match(/^([0-9a-f]{4})\.([0-9a-f]{4})\.([0-9a-f]{4})$/);
  return m ? m.slice(1).join('').match(/../g).join(':') : null;
}

// Port-channel では使えないので、物理ポートだけ返す
async function psecPorts(c) {
  const ports = iosCurPorts(c);
  if (c.st.po == null && !ports.some((p) => p.channel)) return ports;
  await iosOut(c.device, '% EtherChannel(Port-channel とメンバーのポート)では、ポートセキュリティは使えません');
  return null;
}

async function psecEnable(c, on) {
  if (c.rest.length) return iosBad(c, 0);
  const ports = await psecPorts(c);
  if (!ports) return undefined;
  const lines = [];
  ports.forEach((p) => {
    if (!on) {
      psecTurnOff(p);
      return;
    }
    // 実機の初期値は DTP(dynamic auto)なので、先に mode access / trunk を決めておく必要がある
    if (p.mode === 'access' && !p.modeSet && p.accessVlan === 1) {
      lines.push(`Command rejected: ${fullIfName(p.name)} is a dynamic port.`);
      return;
    }
    psecObj(p).enabled = true;
  });
  if (lines.length) {
    await iosOut(c.device, ...lines);
    log('💡 ポートセキュリティは、先に switchport mode access でアクセスポートに決めてから有効にします');
  }
  iosApplied();
  return undefined;
}

async function psecMaximum(c, reset) {
  const n = reset ? 1 : Number(c.rest[0]);
  if (!reset && !c.rest.length) return iosOut(c.device, '% Incomplete command.');
  if (!Number.isInteger(n) || n < 1 || n > 132) return iosBad(c, 0);
  if (c.rest.length > 1) return iosBad(c, 1);
  const ports = await psecPorts(c);
  if (!ports) return undefined;
  const lines = [];
  ports.forEach((p) => {
    const s = psecObj(p);
    if (n < s.macs.length) {
      lines.push(`Maximum is less than number of currently secured mac-addresses. (${p.name}: ${s.macs.length})`);
      return;
    }
    s.max = n;
  });
  if (lines.length) await iosOut(c.device, ...lines);
  iosApplied();
  return undefined;
}

async function psecViolation(c, mode) {
  const ports = await psecPorts(c);
  if (!ports) return;
  ports.forEach((p) => { psecObj(p).violation = mode; });
  iosApplied();
}

async function psecMac(c, type) {
  if (type === 'static' && !c.rest.length) return iosOut(c.device, '% Incomplete command.');
  const mac = c.rest.length ? parseCiscoMac(c.rest[0]) : null;
  if (c.rest.length && (!mac || c.rest.length > 1)) return iosBad(c, mac ? 1 : 0);
  const ports = await psecPorts(c);
  if (!ports) return undefined;
  const lines = [];
  ports.forEach((p) => {
    const s = psecObj(p);
    if (type === 'sticky' && !mac) {
      psecSetSticky(p, true);
      return;
    }
    if (type === 'sticky' && !s.sticky) {
      lines.push(`% ${p.name}: 先に switchport port-security mac-address sticky で sticky を有効にします`);
      return;
    }
    const cur = s.macs.find((m) => m.mac === mac);
    const other = window.NetLogic.psecElsewhere(c.device, p, mac);
    if (cur) cur.type = type;
    else if (other) lines.push(`Found duplicate mac-address ${ciscoMac(mac)}. (${other.name} に登録済み)`);
    else if (s.macs.length >= s.max) lines.push(`Total secure mac-addresses on interface ${fullIfName(p.name)} has reached maximum limit.`);
    else s.macs.push({ mac, vlan: p.mode === 'trunk' ? p.nativeVlan : p.accessVlan, type });
  });
  if (lines.length) await iosOut(c.device, ...lines);
  iosApplied();
  return undefined;
}

async function psecNoMac(c, type) {
  if (type === 'static' && !c.rest.length) return iosOut(c.device, '% Incomplete command.');
  const mac = c.rest.length ? parseCiscoMac(c.rest[0]) : null;
  if (c.rest.length && (!mac || c.rest.length > 1)) return iosBad(c, mac ? 1 : 0);
  const ports = await psecPorts(c);
  if (!ports) return undefined;
  const lines = [];
  ports.forEach((p) => {
    const s = psecObj(p);
    if (!mac) {
      psecSetSticky(p, false);
      return;
    }
    const n = s.macs.length;
    s.macs = s.macs.filter((m) => !(m.mac === mac && m.type === type));
    if (s.macs.length === n) lines.push(`% ${p.name} に ${type === 'sticky' ? 'sticky の ' : '手で登録した '}${ciscoMac(mac)} はありません`);
  });
  if (lines.length) await iosOut(c.device, ...lines);
  iosApplied();
  return undefined;
}

async function psecAging(c) {
  await iosOut(c.device, '※ aging(時間切れ)はこのシミュレーターでは未対応です。覚えた MAC は、リンクが落ちるか clear port-security まで残ります');
}

async function clearPortSecurity(c, type) {
  let ports = c.device.ports;
  if (c.rest.length) {
    if (!'interface'.startsWith(c.rest[0].toLowerCase())) return iosBad(c, 0);
    const r = parseIfToken(c.device, c.rest.slice(1).join(''));
    if (!r) return iosBad(c, 1);
    ports = [r.port];
  }
  ports.filter((p) => p.psec).forEach((p) => {
    p.psec.macs = p.psec.macs.filter((m) => type !== 'all' && m.type !== type);
  });
  iosApplied();
  return undefined;
}

function iosPsecLines(p) {
  const s = p.psec;
  if (!s) return [];
  const L = [];
  const pre = ' switchport port-security';
  if (s.max !== 1) L.push(`${pre} maximum ${s.max}`);
  if (s.violation !== 'shutdown') L.push(`${pre} violation ${s.violation}`);
  if (s.sticky) L.push(`${pre} mac-address sticky`);
  s.macs.filter((m) => m.type !== 'dynamic').forEach((m) => L.push(`${pre} mac-address ${m.type === 'sticky' ? 'sticky ' : ''}${ciscoMac(m.mac)}`));
  if (s.enabled) L.push(pre);
  return L;
}

const PSEC_MODES = { shutdown: 'Shutdown', restrict: 'Restrict', protect: 'Protect' };

async function showPortSecurity(c) {
  if (c.rest.length) return iosBad(c, 0);
  const ports = c.device.ports.filter((p) => p.psec && p.psec.enabled);
  const bar = '-'.repeat(75);
  // 「1ポート1個」を除いた数
  const extra = ports.reduce((n, p) => n + Math.max(0, p.psec.macs.length - 1), 0);
  await iosOut(
    c.device,
    'Secure Port  MaxSecureAddr  CurrentAddr  SecurityViolation  Security Action',
    '                (Count)       (Count)          (Count)',
    bar,
    ...ports.map((p) => `${p.name.padStart(11)}${String(p.psec.max).padStart(15)}${String(p.psec.macs.length).padStart(13)}${String(p.psec.count).padStart(19)}${PSEC_MODES[p.psec.violation].padStart(17)}`),
    bar,
    `Total Addresses in System (excluding one mac per port)     : ${extra}`,
    'Max Addresses limit in System (excluding one mac per port) : 8192',
  );
  return undefined;
}

async function showPortSecurityIf(c) {
  if (!c.rest.length) return iosOut(c.device, '% Incomplete command.');
  const r = parseIfToken(c.device, c.rest.join(''));
  if (!r) return iosBad(c, 0);
  const p = r.port;
  const s = Object.assign(window.NetLogic.newPsec(), p.psec);
  const st = p.errdis === 'psecure-violation' ? 'Secure-shutdown' : s.enabled && iosStatus(c.device, p) === 'up' ? 'Secure-up' : 'Secure-down';
  const row = (k, v) => `${k.padEnd(27)}: ${v}`;
  const n = (t) => s.macs.filter((m) => m.type === t).length;
  await iosOut(
    c.device,
    row('Port Security', s.enabled ? 'Enabled' : 'Disabled'),
    row('Port Status', st),
    row('Violation Mode', PSEC_MODES[s.violation]),
    row('Aging Time', '0 mins'),
    row('Aging Type', 'Absolute'),
    row('SecureStatic Address Aging', 'Disabled'),
    row('Maximum MAC Addresses', s.max),
    row('Total MAC Addresses', s.macs.length),
    row('Configured MAC Addresses', n('static')),
    row('Sticky MAC Addresses', n('sticky')),
    row('Last Source Address:Vlan', s.last ? `${ciscoMac(s.last.mac)}:${s.last.vlan}` : '0000.0000.0000:0'),
    row('Security Violation Count', s.count),
  );
  return undefined;
}

async function showPortSecurityAddress(c) {
  const lines = [
    '               Secure Mac Address Table',
    '-'.repeat(77),
    'Vlan    Mac Address       Type                          Ports   Remaining Age',
    '                                                                   (mins)',
    '----    -----------       ----                          -----   -------------',
  ];
  const types = { static: 'SecureConfigured', sticky: 'SecureSticky', dynamic: 'SecureDynamic' };
  const ports = c.device.ports.filter((p) => p.psec && p.psec.enabled);
  ports.forEach((p) => p.psec.macs.forEach((m) => {
    const vlan = p.mode === 'trunk' ? m.vlan : p.accessVlan;
    lines.push(`${String(vlan).padStart(4)}    ${ciscoMac(m.mac).padEnd(18)}${types[m.type].padEnd(30)}${p.name.padEnd(8)}     -`);
  }));
  lines.push('-'.repeat(77));
  lines.push(`Total Addresses in System (excluding one mac per port)     : ${ports.reduce((n, p) => n + Math.max(0, p.psec.macs.length - 1), 0)}`);
  lines.push('Max Addresses limit in System (excluding one mac per port) : 8192');
  await iosOut(c.device, ...lines);
}

async function showErrDisabled(c) {
  const rows = c.device.ports.filter((p) => p.errdis && !p.shutdown);
  await iosOut(
    c.device,
    '',
    `${'Port'.padEnd(10)}${'Name'.padEnd(19)}${'Status'.padEnd(13)}Reason`,
    ...rows.map((p) => `${p.name.padEnd(10)}${padEndW((p.description || '').slice(0, 18), 19)}${'err-disabled'.padEnd(13)}${p.errdis}`),
  );
}

// ---- HSRP(standby) ----

function iosHsrpLines(cfg) {
  const L = [];
  if (!cfg.hsrp) return L;
  if (cfg.hsrp.version === 2) L.push(' standby version 2');
  cfg.hsrp.groups.slice().sort((a, b) => a.group - b.group).forEach((g) => {
    const pre = ` standby ${g.group}`;
    if (g.vip) L.push(`${pre} ip ${g.vip}`);
    if (g.priority !== 100) L.push(`${pre} priority ${g.priority}`);
    if (g.preempt) L.push(`${pre} preempt`);
    g.track.forEach((t) => L.push(`${pre} track ${fullIfName(t.ifName)}${t.dec === 10 ? '' : ` ${t.dec}`}`));
  });
  return L;
}

function hsrpDrop(cfg) {
  if (cfg.hsrp && !cfg.hsrp.groups.length && cfg.hsrp.version !== 2) delete cfg.hsrp;
}

async function ifStandbyVersion(c) {
  const v = Number(c.rest[0]);
  if (!c.rest.length) return iosOut(c.device, '% Incomplete command.');
  if (v !== 1 && v !== 2) return iosBad(c, 0);
  const over = iosCurL3(c).find((x) => v === 1 && x.hsrp && x.hsrp.groups.some((g) => g.group > 255));
  if (over) return iosOut(c.device, '% バージョン 1 で使えるグループ番号は 0〜255 です(256 以上のグループを先に消します)');
  iosCurL3(c).forEach((x) => {
    x.hsrp = Object.assign({ groups: [] }, x.hsrp, { version: v });
    hsrpDrop(x);
  });
  iosApplied();
  return undefined;
}

function ifNoStandbyVersion(c) {
  c.rest = ['1'];
  return ifStandbyVersion(c);
}

// standby [グループ] ip|priority|preempt|track ...(グループを省くと 0)
async function ifStandby(c, no) {
  const N = window.NetLogic;
  const { device } = c;
  const w = c.rest;
  if (!w.length) return iosOut(device, '% Incomplete command.');
  let at = 0;
  let group = 0;
  const cfgs = iosCurL3(c);
  if (/^\d+$/.test(w[0])) {
    group = Number(w[0]);
    const max = cfgs.every((x) => x.hsrp && x.hsrp.version === 2) ? 4095 : 255;
    if (group > max) {
      await iosBad(c, 0);
      if (group <= 4095) log('💡 HSRP のグループ番号は、バージョン 1 では 0〜255。256 以上は先に standby version 2 にします');
      return undefined;
    }
    at = 1;
  }
  const word = w[at];
  if (word == null) {
    if (!no) return iosOut(device, '% Incomplete command.');
    cfgs.forEach((x) => {
      if (!x.hsrp) return;
      x.hsrp.groups = x.hsrp.groups.filter((g) => g.group !== group);
      hsrpDrop(x);
    });
    iosApplied();
    return undefined;
  }
  const cands = ['ip', 'priority', 'preempt', 'track', 'timers', 'authentication', 'name'].filter((k) => k.startsWith(word.toLowerCase()));
  if (cands.length > 1) return iosOut(device, `% Ambiguous command:  "${c.line.trim()}"`);
  if (!cands.length) return iosBad(c, at);
  const key = cands[0];
  const arg = w.slice(at + 1);
  if (key === 'timers' || key === 'authentication' || key === 'name') {
    return iosOut(device, `※ standby の ${key} はこのシミュレーターでは未対応です(Hello 3 秒・Hold 10 秒、認証なしとして動きます)`);
  }
  if (no && !cfgs.some((x) => x.hsrp && x.hsrp.groups.some((g) => g.group === group))) {
    return iosOut(device, `% グループ ${group} は設定されていません`);
  }

  let change = null;
  if (key === 'ip') {
    if (!no) {
      if (!arg.length) return iosOut(device, '% Incomplete command.');
      if (!N.isValidIp(arg[0])) return iosBad(c, at + 1);
      if (arg.length > 1) return iosBad(c, at + 2);
      const cfg = cfgs[0];
      if (!N.isValidIp(cfg.ip) || !N.isValidIp(cfg.mask)) return iosOut(device, '% 先に ip address でインターフェースの IP アドレスを設定します');
      if (cfg.ip === arg[0]) return iosOut(device, `% Address ${arg[0]} in group ${group} - interface has the same address`, '(仮想 IP は、どのルーターの IP とも違う、空いているアドレスにします)');
      if (!N.sameSubnet(cfg.ip, cfg.mask, arg[0])) await iosOut(device, '% Warning: address is not within a subnet on this interface');
    }
    change = (g) => { g.vip = no ? '' : arg[0]; };
  } else if (key === 'priority') {
    const v = Number(arg[0]);
    if (!no) {
      if (!arg.length) return iosOut(device, '% Incomplete command.');
      if (!Number.isInteger(v) || v < 0 || v > 255) return iosBad(c, at + 1);
      if (arg.length > 1) return iosBad(c, at + 2);
    }
    change = (g) => { g.priority = no ? 100 : v; };
  } else if (key === 'preempt') {
    if (arg.length) return iosBad(c, at + 1);
    change = (g) => { g.preempt = !no; };
  } else {
    if (!arg.length) return iosOut(device, '% Incomplete command.');
    if (/^\d+$/.test(arg[0])) return iosOut(device, '※ track オブジェクト(track 1 interface ...)は未対応です。standby 1 track g0/1 20 のように、インターフェースを直接指定します');
    // 「g0/1 20」「gigabitethernet 0/1 20」「g0/1 decrement 20」のどれでも受ける
    const rest = arg.slice();
    let name = rest.shift();
    if (/^[a-z]+$/i.test(name) && rest.length) name += rest.shift();
    const ifName = iosL3Name(device, name);
    if (!ifName) return iosBad(c, at + 1);
    if (rest.length > 1 && 'decrement'.startsWith(rest[0].toLowerCase())) rest.shift();
    const dec = rest.length ? Number(rest[0]) : 10;
    if (!no && (!Number.isInteger(dec) || dec < 1 || dec > 255 || rest.length > 1)) return iosBad(c, w.length - 1);
    change = (g) => {
      g.track = g.track.filter((t) => t.ifName !== ifName);
      if (!no) g.track.push({ ifName, dec });
    };
  }

  cfgs.forEach((x) => {
    if (!x.hsrp) x.hsrp = { version: 1, groups: [] };
    let g = x.hsrp.groups.find((y) => y.group === group);
    if (!g) {
      g = N.newHsrpGroup(group);
      x.hsrp.groups.push(g);
    }
    change(g);
    // 全部既定に戻ったグループは消す
    if (no && !g.vip && g.priority === 100 && !g.preempt && !g.track.length) x.hsrp.groups = x.hsrp.groups.filter((y) => y !== g);
    hsrpDrop(x);
  });
  iosApplied();
  return undefined;
}

async function showStandby(c) {
  const { device } = c;
  const N = window.NetLogic;
  let { list, issues } = N.hsrpInfo(state.devices, state.connections, device.id);
  if (c.rest.length) {
    const name = iosL3Name(device, c.rest.join(''));
    if (!name) return iosBad(c, 0);
    list = list.filter((g) => g.ifName === name);
    issues = [];
  }
  const lines = [];
  list.forEach((g) => {
    const mac = ciscoMac(g.mac);
    const who = (p) => (!p ? 'unknown' : p.local ? 'local' : `${p.ip}, priority ${p.prio}`);
    lines.push(
      `${fullIfName(g.ifName)} - Group ${g.group}${g.version === 2 ? ' (version 2)' : ''}`,
      `  State is ${g.state}`,
      `    ${g.changes} state changes`,
      `  Virtual IP address is ${g.vip || 'unknown'}`,
      `  Active virtual MAC address is ${g.active ? mac : 'unknown'}`,
      `    Local virtual MAC address is ${mac} (v${g.version} default)`,
      '  Hello time 3 sec, hold time 10 sec',
      `  Preemption ${g.preempt ? 'enabled' : 'disabled'}`,
      `  Active router is ${who(g.active)}`,
      `  Standby router is ${who(g.standby)}`,
      `  Priority ${g.prio} (${g.configured === 100 ? 'default 100' : `configured ${g.configured}`})`,
    );
    g.tracks.forEach((t) => lines.push(`    Track interface ${fullIfName(t.ifName)} state ${t.up ? 'Up' : 'Down'} decrement ${t.dec}`));
    lines.push(`  Group name is "hsrp-${g.ifName}-${g.group}" (default)`);
  });
  issues.forEach((t) => lines.push('', `※ ${t}`));
  await iosOut(device, ...lines);
  return undefined;
}

async function showStandbyBrief(c) {
  const { list } = window.NetLogic.hsrpInfo(state.devices, state.connections, c.device.id);
  const who = (p) => (!p ? 'unknown' : p.local ? 'local' : p.ip);
  await iosOut(
    c.device,
    '                     P indicates configured to preempt.',
    '                     |',
    'Interface   Grp  Pri P State   Active          Standby         Virtual IP',
    ...list.map((g) => `${g.ifName.padEnd(12)}${String(g.group).padEnd(5)}${String(g.prio).padEnd(4)}${g.preempt ? 'P' : ' '} ${g.state.padEnd(8)}${who(g.active).padEnd(16)}${who(g.standby).padEnd(16)}${g.vip || 'unknown'}`),
  );
}

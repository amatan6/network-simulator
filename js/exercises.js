// CCNA 風の練習問題(構成を読み込み → 問題文どおりに設定 → 自動で採点)
// 問題を足すときは EXERCISES に1つ追加する。
//   build(b)   … 構成を作る(b は exBuilder のヘルパー)。機器は名前で ctx.dev('PC1') のように引ける
//   checks     … { label, test(ctx) }。fault: true は故障の原因(直すまで名前を伏せる)
//   answer     … 解答例。{ dev, cli: [コマンド] } か { dev, gui: '説明', apply(d) }(apply は動作確認用)

const EXERCISE_STORE = 'netsim-exercise-v1';

// 交換前の PC の MAC(例として使ってよい範囲 00-00-5E-00-53-xx)
const EX_OLD_MAC = '00:00:5e:00:53:01';

const EXERCISES = [
  {
    id: 'ip-basic',
    kind: '設定',
    level: 1,
    title: 'IPアドレスを付けて ping',
    goal: [
      'PC1 に <code>192.168.1.10 / 255.255.255.0</code>、PC2 に <code>192.168.1.20 / 255.255.255.0</code> を設定する',
      'PC1 から PC2 に ping が通ることを確かめる(PC1 の設定パネル下のコマンドプロンプトで <code>ping 192.168.1.20</code>)',
    ],
    build(b) {
      const sw = b.sw('SW1', 750, 200);
      const pc1 = b.pc('PC1', 600, 400);
      const pc2 = b.pc('PC2', 900, 400);
      b.link(pc1, 'NIC', sw, 'Fa0/1');
      b.link(pc2, 'NIC', sw, 'Fa0/2');
    },
    checks: [
      { label: 'PC1 の IP が 192.168.1.10 /24', test: (x) => x.hostIp('PC1', '192.168.1.10', '255.255.255.0') },
      { label: 'PC2 の IP が 192.168.1.20 /24', test: (x) => x.hostIp('PC2', '192.168.1.20', '255.255.255.0') },
      { label: 'PC1 → PC2 に ping が通る', test: (x) => x.ping('PC1', 'PC2') },
    ],
    hints: [
      'PC をクリックすると右に設定パネルが開きます。IPアドレスとサブネットマスクを入れます',
      '同じスイッチにつながっていて、同じネットワーク(192.168.1.0/24)なら、デフォルトゲートウェイが無くても通信できます',
    ],
    answer: [
      { dev: 'PC1', gui: '設定パネルで IP 192.168.1.10、マスク 255.255.255.0', apply: (d) => Object.assign(d.ports[0], { ip: '192.168.1.10', mask: '255.255.255.0' }) },
      { dev: 'PC2', gui: '設定パネルで IP 192.168.1.20、マスク 255.255.255.0', apply: (d) => Object.assign(d.ports[0], { ip: '192.168.1.20', mask: '255.255.255.0' }) },
    ],
  },
  {
    id: 'vlan-basic',
    kind: '設定',
    level: 1,
    title: 'VLAN の基本(アクセスポート)',
    goal: [
      'SW1 に VLAN 10(名前 <code>SALES</code>)と VLAN 20(名前 <code>ENG</code>)を作る',
      'Fa0/1・Fa0/2 を VLAN 10、Fa0/3・Fa0/4 を VLAN 20 のアクセスポートにする',
      'PC はすべて同じネットワーク(192.168.1.0/24)。同じ VLAN どうしだけ通信できることを確かめる',
    ],
    build(b) {
      const sw = b.sw('SW1', 800, 180);
      ['PC1', 'PC2', 'PC3', 'PC4'].forEach((n, i) => {
        const pc = b.pc(n, 560 + i * 160, 400, `192.168.1.${11 + i}`, '255.255.255.0');
        b.link(pc, 'NIC', sw, `Fa0/${i + 1}`);
      });
    },
    checks: [
      { label: 'VLAN 10 の名前が SALES', test: (x) => x.vlanName('SW1', 10) === 'SALES' },
      { label: 'VLAN 20 の名前が ENG', test: (x) => x.vlanName('SW1', 20) === 'ENG' },
      { label: 'Fa0/1・Fa0/2 が VLAN 10 のアクセスポート', test: (x) => x.access('SW1', 'Fa0/1', 10) && x.access('SW1', 'Fa0/2', 10) },
      { label: 'Fa0/3・Fa0/4 が VLAN 20 のアクセスポート', test: (x) => x.access('SW1', 'Fa0/3', 20) && x.access('SW1', 'Fa0/4', 20) },
      { label: 'PC1 → PC2、PC3 → PC4 は ping が通る', test: (x) => x.ping('PC1', 'PC2') && x.ping('PC3', 'PC4') },
      { label: 'PC1 → PC3 は通らない(VLAN で分かれている)', test: (x) => !x.ping('PC1', 'PC3') },
    ],
    hints: [
      'SW1 の CLI で <code>enable</code> → <code>configure terminal</code> → <code>vlan 10</code> → <code>name SALES</code>',
      '2つのポートをまとめて設定するときは <code>interface range f0/1 - 2</code>',
      '<code>switchport mode access</code> → <code>switchport access vlan 10</code>。最後に <code>show vlan brief</code> で確認',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'vlan 10', 'name SALES', 'vlan 20', 'name ENG', 'interface range f0/1 - 2', 'switchport mode access', 'switchport access vlan 10', 'interface range f0/3 - 4', 'switchport mode access', 'switchport access vlan 20', 'end', 'show vlan brief'] },
    ],
  },
  {
    id: 'trunk',
    kind: '設定',
    level: 2,
    title: 'スイッチ2台をトランクでつなぐ',
    goal: [
      'VLAN とアクセスポートは設定済み(PC1・PC3 が VLAN 10、PC2・PC4 が VLAN 20)',
      'SW1 と SW2 をつなぐ Fa0/8 を、両側ともトランクにする',
      'トランクで通す VLAN は 10 と 20 だけにする(allowed vlan)',
      'ネイティブ VLAN は両側とも 99 にそろえる',
    ],
    build(b) {
      const sw1 = b.sw('SW1', 600, 180);
      const sw2 = b.sw('SW2', 1000, 180);
      b.link(sw1, 'Fa0/8', sw2, 'Fa0/8');
      [sw1, sw2].forEach((sw) => {
        b.vlan(sw, 10, 'SALES');
        b.vlan(sw, 20, 'ENG');
        b.vlan(sw, 99, 'NATIVE');
        b.access(sw, 'Fa0/1', 10);
        b.access(sw, 'Fa0/2', 20);
      });
      b.link(b.pc('PC1', 500, 400, '192.168.10.11', '255.255.255.0'), 'NIC', sw1, 'Fa0/1');
      b.link(b.pc('PC2', 700, 400, '192.168.20.12', '255.255.255.0'), 'NIC', sw1, 'Fa0/2');
      b.link(b.pc('PC3', 900, 400, '192.168.10.13', '255.255.255.0'), 'NIC', sw2, 'Fa0/1');
      b.link(b.pc('PC4', 1100, 400, '192.168.20.14', '255.255.255.0'), 'NIC', sw2, 'Fa0/2');
    },
    checks: [
      { label: 'SW1・SW2 の Fa0/8 がトランク', test: (x) => x.trunk('SW1', 'Fa0/8') && x.trunk('SW2', 'Fa0/8') },
      { label: '通す VLAN が 10 と 20 だけ(両側)', test: (x) => x.allowed('SW1', 'Fa0/8') === '10,20' && x.allowed('SW2', 'Fa0/8') === '10,20' },
      { label: 'ネイティブ VLAN が 99(両側)', test: (x) => x.port('SW1', 'Fa0/8').nativeVlan === 99 && x.port('SW2', 'Fa0/8').nativeVlan === 99 },
      { label: 'PC1 → PC3(VLAN 10)に ping が通る', test: (x) => x.ping('PC1', 'PC3') },
      { label: 'PC2 → PC4(VLAN 20)に ping が通る', test: (x) => x.ping('PC2', 'PC4') },
    ],
    hints: [
      '<code>interface f0/8</code> → <code>switchport mode trunk</code>',
      '<code>switchport trunk allowed vlan 10,20</code>、<code>switchport trunk native vlan 99</code>',
      '<code>show interfaces trunk</code> で、モード・ネイティブ VLAN・通す VLAN を確認できます。SW2 も同じ設定が必要です',
    ],
    answer: ['SW1', 'SW2'].map((dev) => ({
      dev,
      cli: ['enable', 'configure terminal', 'interface f0/8', 'switchport mode trunk', 'switchport trunk allowed vlan 10,20', 'switchport trunk native vlan 99', 'end', 'show interfaces trunk'],
    })),
  },
  {
    id: 'roas',
    kind: '設定',
    level: 2,
    title: 'Router-on-a-Stick で VLAN 間ルーティング',
    goal: [
      'SW1 の VLAN とアクセスポートは設定済み(PC1 = VLAN 10、PC2 = VLAN 20)',
      'SW1 の Fa0/8(R1 へのケーブル)をトランクにする',
      'R1 の Gi0/0 にサブインターフェースを作る: Gi0/0.10 = VLAN 10・<code>192.168.10.1/24</code>、Gi0/0.20 = VLAN 20・<code>192.168.20.1/24</code>',
      'PC1(VLAN 10)と PC2(VLAN 20)が R1 経由で通信できるようにする',
    ],
    build(b) {
      const r1 = b.router('R1', 800, 100);
      const sw = b.sw('SW1', 800, 260);
      b.link(r1, 'Gi0/0', sw, 'Fa0/8');
      b.vlan(sw, 10, 'SALES');
      b.vlan(sw, 20, 'ENG');
      b.access(sw, 'Fa0/1', 10);
      b.access(sw, 'Fa0/2', 20);
      b.link(b.pc('PC1', 650, 430, '192.168.10.11', '255.255.255.0', '192.168.10.1'), 'NIC', sw, 'Fa0/1');
      b.link(b.pc('PC2', 950, 430, '192.168.20.12', '255.255.255.0', '192.168.20.1'), 'NIC', sw, 'Fa0/2');
    },
    checks: [
      { label: 'SW1 の Fa0/8 がトランク', test: (x) => x.trunk('SW1', 'Fa0/8') },
      { label: 'R1 に VLAN 10 のサブインターフェース(192.168.10.1/24)', test: (x) => x.subif('R1', 10, '192.168.10.1', '255.255.255.0') },
      { label: 'R1 に VLAN 20 のサブインターフェース(192.168.20.1/24)', test: (x) => x.subif('R1', 20, '192.168.20.1', '255.255.255.0') },
      { label: 'PC1 → PC2 に ping が通る', test: (x) => x.ping('PC1', 'PC2') },
      { label: 'PC2 → PC1 に ping が通る', test: (x) => x.ping('PC2', 'PC1') },
    ],
    hints: [
      'ルーターのサブインターフェースは <code>interface g0/0.10</code> で作ります',
      'サブインターフェースでは IP より先に <code>encapsulation dot1Q 10</code> が必要です',
      'SW1 側は <code>interface f0/8</code> → <code>switchport mode trunk</code>。R1 では <code>show ip interface brief</code>、PC では <code>tracert</code> で確認',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'interface f0/8', 'switchport mode trunk', 'end'] },
      { dev: 'R1', cli: ['enable', 'configure terminal', 'interface g0/0', 'no shutdown', 'interface g0/0.10', 'encapsulation dot1Q 10', 'ip address 192.168.10.1 255.255.255.0', 'interface g0/0.20', 'encapsulation dot1Q 20', 'ip address 192.168.20.1 255.255.255.0', 'end', 'show ip interface brief'] },
    ],
  },
  {
    id: 'static-route',
    kind: '設定',
    level: 2,
    title: '静的ルートとデフォルトルート',
    goal: [
      'IP アドレスは設定済み。ルーターは直接つながったネットワークしか知らない',
      'R1 と R3 は、R2 へ向けたデフォルトルート(<code>0.0.0.0 0.0.0.0</code>)を書く',
      'R2 は 192.168.1.0/24(R1 の先)と 192.168.3.0/24(R3 の先)への静的ルートを書く',
      'OSPF は使わない。PC1 から PC3 に ping が通るようにする',
    ],
    build(b) {
      const r = b.chain3();
      b.link(b.pc('PC1', 520, 400, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', r.r1, 'Gi0/0');
      b.link(b.pc('PC3', 1080, 400, '192.168.3.10', '255.255.255.0', '192.168.3.1'), 'NIC', r.r3, 'Gi0/0');
    },
    checks: [
      { label: 'R1 にデフォルトルート(→ 10.0.12.2)', test: (x) => x.route('R1', '0.0.0.0', '0.0.0.0', '10.0.12.2') },
      { label: 'R3 にデフォルトルート(→ 10.0.23.1)', test: (x) => x.route('R3', '0.0.0.0', '0.0.0.0', '10.0.23.1') },
      { label: 'R2 に 192.168.1.0/24 と 192.168.3.0/24 へのルート', test: (x) => x.route('R2', '192.168.1.0', '255.255.255.0') && x.route('R2', '192.168.3.0', '255.255.255.0') },
      { label: 'OSPF を使っていない', test: (x) => ['R1', 'R2', 'R3'].every((n) => !x.dev(n).ospf) },
      { label: 'PC1 → PC3 に ping が通る', test: (x) => x.ping('PC1', 'PC3') },
    ],
    hints: [
      '静的ルートは <code>ip route &lt;宛先ネットワーク&gt; &lt;マスク&gt; &lt;ネクストホップ&gt;</code>',
      'R1 のネクストホップは、R2 のうち R1 側のアドレス 10.0.12.2。R3 からは 10.0.23.1',
      'ping は行きと帰りの両方の道が要ります。片方だけ通らないときは、帰り道の側のルーターで <code>show ip route</code>',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'ip route 0.0.0.0 0.0.0.0 10.0.12.2', 'end'] },
      { dev: 'R2', cli: ['enable', 'configure terminal', 'ip route 192.168.1.0 255.255.255.0 10.0.12.1', 'ip route 192.168.3.0 255.255.255.0 10.0.23.2', 'end', 'show ip route'] },
      { dev: 'R3', cli: ['enable', 'configure terminal', 'ip route 0.0.0.0 0.0.0.0 10.0.23.1', 'end'] },
    ],
  },
  {
    id: 'ospf',
    kind: '設定',
    level: 3,
    title: 'OSPF(シングルエリア)',
    goal: [
      'IP アドレスは設定済み。R1・R2・R3 で OSPF を動かして、経路を自動で覚えさせる',
      'プロセス番号は 1、すべてエリア 0',
      'ルーター ID は R1 = <code>1.1.1.1</code>、R2 = <code>2.2.2.2</code>、R3 = <code>3.3.3.3</code>',
      'PC がつながる Gi0/0 は passive-interface にする(Hello を出さない)',
      '静的ルートは使わない',
    ],
    build(b) {
      const r = b.chain3();
      b.ip(r.r2, 'Gi0/0', '192.168.2.1', '255.255.255.0');
      b.link(b.pc('PC1', 520, 400, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', r.r1, 'Gi0/0');
      b.link(b.pc('PC2', 800, 330, '192.168.2.10', '255.255.255.0', '192.168.2.1'), 'NIC', r.r2, 'Gi0/0');
      b.link(b.pc('PC3', 1080, 400, '192.168.3.10', '255.255.255.0', '192.168.3.1'), 'NIC', r.r3, 'Gi0/0');
    },
    checks: [
      { label: 'ルーター ID が指定どおり', test: (x) => x.rid('R1') === '1.1.1.1' && x.rid('R2') === '2.2.2.2' && x.rid('R3') === '3.3.3.3' },
      { label: 'R2 のネイバーが2つ(R1・R3 と FULL)', test: (x) => x.nbrs('R2') === 2 },
      { label: '3台とも Gi0/0 が passive-interface', test: (x) => ['R1', 'R2', 'R3'].every((n) => x.passive(n, 'Gi0/0')) },
      { label: '静的ルートを使っていない', test: (x) => ['R1', 'R2', 'R3'].every((n) => !x.dev(n).staticRoutes.length) },
      { label: 'PC1 → PC2、PC1 → PC3 に ping が通る', test: (x) => x.ping('PC1', 'PC2') && x.ping('PC1', 'PC3') },
    ],
    hints: [
      '<code>router ospf 1</code> → <code>router-id 1.1.1.1</code>',
      '<code>network 192.168.1.0 0.0.0.255 area 0</code> のように、ワイルドカード(マスクの反転)で書きます。/30 なら 0.0.0.3',
      '<code>passive-interface g0/0</code>。確認は <code>show ip ospf neighbor</code> と <code>show ip route</code>(O が付いた経路)',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'router ospf 1', 'router-id 1.1.1.1', 'network 192.168.1.0 0.0.0.255 area 0', 'network 10.0.12.0 0.0.0.3 area 0', 'passive-interface g0/0', 'end'] },
      { dev: 'R2', cli: ['enable', 'configure terminal', 'router ospf 1', 'router-id 2.2.2.2', 'network 192.168.2.0 0.0.0.255 area 0', 'network 10.0.12.0 0.0.0.3 area 0', 'network 10.0.23.0 0.0.0.3 area 0', 'passive-interface g0/0', 'end', 'show ip ospf neighbor'] },
      { dev: 'R3', cli: ['enable', 'configure terminal', 'router ospf 1', 'router-id 3.3.3.3', 'network 192.168.3.0 0.0.0.255 area 0', 'network 10.0.23.0 0.0.0.3 area 0', 'passive-interface g0/0', 'end', 'show ip route'] },
    ],
  },
  {
    id: 'svi',
    kind: '設定',
    level: 1,
    title: 'スイッチの初期設定と管理IP',
    goal: [
      'SW1 の名前を <code>SW-OFFICE</code> にする',
      '<code>enable secret</code> で特権モードのパスワードを設定する(文字は自由)',
      'Vlan1 に <code>192.168.1.2 / 255.255.255.0</code> を付けて有効にする',
      'デフォルトゲートウェイを <code>192.168.1.1</code>(R1)にして、別のネットワークの PC2 からも SW1 に ping が通るようにする',
    ],
    build(b) {
      const r1 = b.router('R1', 950, 120);
      const sw = b.sw('SW1', 700, 230);
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '10.0.0.1', '255.255.255.0');
      b.link(r1, 'Gi0/0', sw, 'Fa0/8');
      b.link(b.pc('PC1', 560, 420, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', sw, 'Fa0/1');
      b.link(b.pc('PC2', 1100, 380, '10.0.0.10', '255.255.255.0', '10.0.0.1'), 'NIC', r1, 'Gi0/1');
    },
    checks: [
      { label: '名前が SW-OFFICE', test: (x) => x.dev('SW1').name === 'SW-OFFICE' },
      { label: 'enable secret が設定されている', test: (x) => Boolean(x.dev('SW1').ios.enableSecret) },
      { label: 'Vlan1 が 192.168.1.2/24 で有効(no shutdown)', test: (x) => x.svi('SW1', 1, '192.168.1.2', '255.255.255.0') },
      { label: 'PC1 → 192.168.1.2(SW1)に ping が通る', test: (x) => x.pingIp('PC1', '192.168.1.2') },
      { label: 'デフォルトゲートウェイが 192.168.1.1', test: (x) => x.dev('SW1').ios.defaultGateway === '192.168.1.1' },
      { label: 'PC2(別のネットワーク)→ SW1 に ping が通る', test: (x) => x.pingIp('PC2', '192.168.1.2') },
    ],
    hints: [
      '<code>hostname SW-OFFICE</code>、<code>enable secret cisco</code>',
      '<code>interface vlan 1</code> → <code>ip address 192.168.1.2 255.255.255.0</code> → <code>no shutdown</code>(Vlan1 は最初 shutdown)',
      'スイッチはルーティングしないので、別のネットワークへ返事をするには <code>ip default-gateway 192.168.1.1</code> が必要です',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'hostname SW-OFFICE', 'enable secret cisco', 'interface vlan 1', 'ip address 192.168.1.2 255.255.255.0', 'no shutdown', 'exit', 'ip default-gateway 192.168.1.1', 'end', 'show ip interface brief'] },
    ],
  },
  {
    id: 'acl-standard',
    kind: '設定',
    level: 2,
    title: '標準ACL で PC2 だけサーバーに行かせない',
    goal: [
      'PC2(192.168.1.20)からサーバー(10.0.0.10)への通信だけを止める。PC1 は今までどおり',
      '番号 <code>1</code> の標準ACLを使う',
      '標準ACLは送信元しか見ないので、<b>宛先の近く</b>に付ける: R1 の Gi0/1(サーバー側)の <code>out</code>',
      'PC2 からルーター(192.168.1.1)への ping など、ほかの通信は止めない',
    ],
    build(b) {
      b.aclTopo();
    },
    checks: [
      { label: 'ACL 1 が標準ACL', test: (x) => (x.acl('R1', '1') || {}).type === 'standard' },
      { label: 'R1 Gi0/1 の out に ACL 1', test: (x) => x.port('R1', 'Gi0/1').aclOut === '1' },
      { label: 'PC1 → サーバー に ping が通る', test: (x) => x.ping('PC1', 'Server') },
      { label: 'PC2 → サーバー は止まる', test: (x) => !x.ping('PC2', 'Server') },
      { label: 'PC2 → R1(192.168.1.1)は通る', test: (x) => x.pingIp('PC2', '192.168.1.1') },
    ],
    hints: [
      '<code>access-list 1 deny host 192.168.1.20</code> で PC2 を止めます',
      'ACL の最後には見えない「deny any」があります。<code>access-list 1 permit any</code> が無いと全部止まります',
      '<code>interface g0/1</code> → <code>ip access-group 1 out</code>。<code>show access-lists</code> で当たった数(matches)を確認できます',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'access-list 1 deny host 192.168.1.20', 'access-list 1 permit any', 'interface g0/1', 'ip access-group 1 out', 'end', 'show access-lists'] },
    ],
  },
  {
    id: 'acl-extended',
    kind: '設定',
    level: 3,
    title: '拡張ACL で Web と ping だけ通す',
    goal: [
      'LAN(192.168.1.0/24)からサーバー(10.0.0.10)へは、<b>HTTP(80)・HTTPS(443)・ping だけ</b>通す。SSH(22)などは止める',
      '名前付きの拡張ACL <code>WEB-ONLY</code> を作る',
      '拡張ACLは<b>送信元の近く</b>に付ける: R1 の Gi0/0(LAN 側)の <code>in</code>',
      'PC のコマンドプロンプトで <code>tnc 10.0.0.10 -Port 80</code> / <code>-Port 22</code> を試して確認',
    ],
    build(b) {
      b.aclTopo();
    },
    checks: [
      { label: '名前付き拡張ACL WEB-ONLY がある', test: (x) => (x.acl('R1', 'WEB-ONLY') || {}).type === 'extended' },
      { label: 'R1 Gi0/0 の in に WEB-ONLY', test: (x) => x.port('R1', 'Gi0/0').aclIn === 'WEB-ONLY' },
      { label: 'PC1 → サーバーの TCP 80・443 は通る', test: (x) => x.tcp('PC1', '10.0.0.10', 80) && x.tcp('PC1', '10.0.0.10', 443) },
      { label: 'PC1 → サーバーの TCP 22(SSH)は止まる', test: (x) => !x.tcp('PC1', '10.0.0.10', 22) },
      { label: 'PC1・PC2 → サーバー に ping が通る', test: (x) => x.ping('PC1', 'Server') && x.ping('PC2', 'Server') },
    ],
    hints: [
      '<code>ip access-list extended WEB-ONLY</code> で ACL のモードに入ります',
      '<code>permit tcp 192.168.1.0 0.0.0.255 host 10.0.0.10 eq www</code>(www = 80)。443 も同じように書きます',
      'ping は <code>permit icmp 192.168.1.0 0.0.0.255 any</code>。最後に <code>interface g0/0</code> → <code>ip access-group WEB-ONLY in</code>',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'ip access-list extended WEB-ONLY', 'permit tcp 192.168.1.0 0.0.0.255 host 10.0.0.10 eq www', 'permit tcp 192.168.1.0 0.0.0.255 host 10.0.0.10 eq 443', 'permit icmp 192.168.1.0 0.0.0.255 any', 'interface g0/0', 'ip access-group WEB-ONLY in', 'end', 'show access-lists'] },
    ],
  },
  {
    id: 'nat-pat',
    kind: '設定',
    level: 2,
    title: 'PAT(NAT overload)でインターネットへ',
    goal: [
      'LAN はプライベートアドレス(192.168.1.0/24)。プロバイダーのルーター ISP は、プライベートアドレスへの帰り道を知らない',
      'R1 で PAT を設定して、PC1・PC2 が WEB サーバー(198.51.100.10)と通信できるようにする',
      'Gi0/0 が inside、Gi0/1 が outside。変換後のアドレスは Gi0/1 のアドレス(203.0.113.2)を共有する',
      'ISP には何も設定しない(静的ルートを足すのは反則)',
    ],
    build(b) {
      b.natTopo(false);
    },
    checks: [
      { label: 'R1 Gi0/0 が inside、Gi0/1 が outside', test: (x) => x.port('R1', 'Gi0/0').nat === 'inside' && x.port('R1', 'Gi0/1').nat === 'outside' },
      { label: 'ISP に設定を足していない', test: (x) => !x.dev('ISP').staticRoutes.length && !x.dev('ISP').ospf },
      { label: 'PC1 → WEB に ping が通る', test: (x) => x.ping('PC1', 'WEB') },
      { label: 'PC2 → WEB に ping が通る', test: (x) => x.ping('PC2', 'WEB') },
      { label: 'PC1 → WEB の TCP 80 につながる', test: (x) => x.tcp('PC1', '198.51.100.10', 80) },
    ],
    hints: [
      'まず NAT しないで PC1 から ping。WEB まで届いても、ISP が 192.168.1.10 への帰り道を知らないので返事が戻りません',
      '変換するアドレスを ACL で決めます: <code>access-list 1 permit 192.168.1.0 0.0.0.255</code>。インターフェースに <code>ip nat inside</code> / <code>ip nat outside</code>',
      '<code>ip nat inside source list 1 interface g0/1 overload</code>。ping の後に <code>show ip nat translations</code> で変換表を見られます',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'access-list 1 permit 192.168.1.0 0.0.0.255', 'interface g0/0', 'ip nat inside', 'interface g0/1', 'ip nat outside', 'exit', 'ip nat inside source list 1 interface g0/1 overload', 'end'] },
    ],
  },
  {
    id: 'nat-static',
    kind: '設定',
    level: 2,
    title: '静的NAT で社内サーバーを公開',
    goal: [
      '社内の WEB サーバー(192.168.1.100)を、外から <code>203.0.113.5</code> で見えるようにする(静的NAT)',
      'R1 の Gi0/0 が inside、Gi0/1 が outside',
      '外の EXT-PC(198.51.100.10)から 203.0.113.5 に ping と TCP 80 が通ることを確かめる',
    ],
    build(b) {
      b.natTopo(true);
    },
    checks: [
      { label: '静的NAT 192.168.1.100 ⇔ 203.0.113.5', test: (x) => x.dev('R1').nat.statics.some((s) => s.local === '192.168.1.100' && s.global === '203.0.113.5') },
      { label: 'R1 Gi0/0 が inside、Gi0/1 が outside', test: (x) => x.port('R1', 'Gi0/0').nat === 'inside' && x.port('R1', 'Gi0/1').nat === 'outside' },
      { label: 'EXT-PC → 203.0.113.5 に ping が通る', test: (x) => x.pingIp('EXT-PC', '203.0.113.5') },
      { label: 'EXT-PC → 203.0.113.5 の TCP 80 につながる', test: (x) => x.tcp('EXT-PC', '203.0.113.5', 80) },
      { label: 'WEB → EXT-PC に ping が通る', test: (x) => x.pingIp('WEB', '198.51.100.10') },
    ],
    hints: [
      '<code>ip nat inside source static 192.168.1.100 203.0.113.5</code>',
      'NAT はインターフェースに <code>ip nat inside</code> / <code>ip nat outside</code> が無いと動きません',
      '203.0.113.5 は R1 と ISP の間のネットワーク(203.0.113.0/29)の中なので、ISP は R1 に届けられます',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'ip nat inside source static 192.168.1.100 203.0.113.5', 'interface g0/0', 'ip nat inside', 'interface g0/1', 'ip nat outside', 'end', 'show ip nat translations'] },
    ],
  },
  {
    id: 'dhcp-server',
    kind: '設定',
    level: 2,
    title: 'ルーターを DHCP サーバーにする',
    goal: [
      'PC1・PC2 は「自動で取得(DHCP)」になっているが、まだ DHCP サーバーが無い(169.254.x.x になっている)',
      'R1 に DHCP プール <code>LAN10</code> を作り、<code>192.168.10.0/24</code> を配る。ゲートウェイは <code>192.168.10.1</code>、DNS サーバーは <code>192.168.10.10</code>(Server)',
      '<code>192.168.10.1</code>〜<code>192.168.10.10</code> はルーターやサーバー用に残しておき、配らない',
      'PC1 から Server と PC2 に ping が通るようにする',
    ],
    build(b) {
      const r1 = b.router('R1', 800, 120);
      const sw = b.sw('SW1', 800, 270);
      b.ip(r1, 'Gi0/0', '192.168.10.1', '255.255.255.0');
      b.link(r1, 'Gi0/0', sw, 'Fa0/8');
      b.link(b.dhcpPc('PC1', 620, 430), 'NIC', sw, 'Fa0/1');
      b.link(b.dhcpPc('PC2', 800, 430), 'NIC', sw, 'Fa0/2');
      b.link(b.server('Server', 980, 430, '192.168.10.10', '255.255.255.0', '192.168.10.1', '53,80'), 'NIC', sw, 'Fa0/3');
    },
    checks: [
      { label: '192.168.10.1〜192.168.10.10 を配らない(excluded-address)', test: (x) => x.dhcpExcl('R1', '192.168.10.1') && x.dhcpExcl('R1', '192.168.10.10') },
      { label: 'プールが 192.168.10.0/24、default-router 192.168.10.1、dns-server 192.168.10.10', test: (x) => { const p = x.dhcpPool('R1', '192.168.10.0'); return Boolean(p) && p.mask === '255.255.255.0' && p.defaultRouter === '192.168.10.1' && p.dns[0] === '192.168.10.10'; } },
      { label: 'PC1・PC2 が DHCP で 192.168.10.11 以降のアドレスをもらう', test: (x) => ['PC1', 'PC2'].every((n) => x.dhcpGot(n, '192.168.10.0', '255.255.255.0', '192.168.10.11')) },
      { label: 'PC1 にゲートウェイと DNS サーバーが配られている', test: (x) => x.dev('PC1').gateway === '192.168.10.1' && x.dnsOf('PC1') === '192.168.10.10' },
      { label: 'PC1 → Server、PC1 → PC2 に ping が通る', test: (x) => x.ping('PC1', 'Server') && x.ping('PC1', 'PC2') },
    ],
    hints: [
      '先に配らないアドレスを決めます: <code>ip dhcp excluded-address 192.168.10.1 192.168.10.10</code>',
      '<code>ip dhcp pool LAN10</code> でプールのモード <code>(dhcp-config)#</code> に入り、<code>network 192.168.10.0 255.255.255.0</code> → <code>default-router 192.168.10.1</code> → <code>dns-server 192.168.10.10</code>',
      '<code>show ip dhcp binding</code> で配ったアドレスを確認。PC 側は <code>ipconfig /all</code> か <code>ipconfig /renew</code>',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'ip dhcp excluded-address 192.168.10.1 192.168.10.10', 'ip dhcp pool LAN10', 'network 192.168.10.0 255.255.255.0', 'default-router 192.168.10.1', 'dns-server 192.168.10.10', 'end', 'show ip dhcp binding'] },
    ],
  },
  {
    id: 'dhcp-relay',
    kind: '設定',
    level: 3,
    title: 'DHCP リレー(ip helper-address)',
    goal: [
      'DHCP サーバーは R2 だけに置く方針。R2 の LAN(PC3)にはもう配っている',
      'R2 に、R1 の LAN 用のプール <code>LAN1</code>(<code>192.168.1.0/24</code>、ゲートウェイ <code>192.168.1.1</code>)を作る。<code>192.168.1.1</code>〜<code>192.168.1.10</code> は配らない',
      'DHCP の Discover はブロードキャストなので R1 を越えられない。R1 の Gi0/0 で R2(<code>10.0.12.2</code>)へ中継させる',
      'PC1・PC2 がアドレスをもらい、PC1 から PC3 に ping が通るようにする',
    ],
    build(b) {
      b.relayTopo(true);
    },
    checks: [
      { label: 'R2 にプール 192.168.1.0/24(default-router 192.168.1.1)', test: (x) => { const p = x.dhcpPool('R2', '192.168.1.0'); return Boolean(p) && p.mask === '255.255.255.0' && p.defaultRouter === '192.168.1.1'; } },
      { label: 'R2 が 192.168.1.1〜192.168.1.10 を配らない', test: (x) => x.dhcpExcl('R2', '192.168.1.1') && x.dhcpExcl('R2', '192.168.1.10') },
      { label: 'R1 Gi0/0 の ip helper-address が 10.0.12.2', test: (x) => x.helper('R1', 'Gi0/0').includes('10.0.12.2') },
      { label: 'PC1・PC2 が 192.168.1.11 以降のアドレスをもらう', test: (x) => ['PC1', 'PC2'].every((n) => x.dhcpGot(n, '192.168.1.0', '255.255.255.0', '192.168.1.11')) },
      { label: 'PC1 → PC3 に ping が通る', test: (x) => x.ping('PC1', 'PC3') },
    ],
    hints: [
      'R2 で <code>ip dhcp excluded-address 192.168.1.1 192.168.1.10</code> → <code>ip dhcp pool LAN1</code> → <code>network 192.168.1.0 255.255.255.0</code> → <code>default-router 192.168.1.1</code>',
      'R1 で <code>interface g0/0</code> → <code>ip helper-address 10.0.12.2</code>。PC から届いたブロードキャストを、R2 宛てのユニキャストにして送ります',
      'R2 はリレーしてきたパケットの giaddr(R1 Gi0/0 の 192.168.1.1)を見て、どのプールから配るかを決めます。<code>show ip dhcp binding</code> で確認',
    ],
    answer: [
      { dev: 'R2', cli: ['enable', 'configure terminal', 'ip dhcp excluded-address 192.168.1.1 192.168.1.10', 'ip dhcp pool LAN1', 'network 192.168.1.0 255.255.255.0', 'default-router 192.168.1.1', 'end'] },
      { dev: 'R1', cli: ['enable', 'configure terminal', 'interface g0/0', 'ip helper-address 10.0.12.2', 'end'] },
      { dev: 'R2', cli: ['show ip dhcp binding'] },
    ],
  },
  {
    id: 'stp-root',
    kind: '設定',
    level: 3,
    title: 'STP のルートブリッジを決める',
    goal: [
      'SW1・SW2・SW3 が三角形につながっている。STP(PVST+)が1本をブロックしてループを防いでいる',
      '今は前任者の設定で SW3 がルートブリッジになっている',
      'VLAN 1 のルートブリッジを SW1 にする(<code>root primary</code>)。SW2 は予備のルート(<code>root secondary</code>)にする',
      'SW3 に入っている priority の設定は消して、既定(32768)に戻す',
    ],
    build(b) {
      const t = b.triangle();
      t.sw3.stp.priorities[1] = 28672;
    },
    checks: [
      { label: 'SW1 が VLAN 1 のルートブリッジ', test: (x) => x.isRoot('SW1', 1) },
      { label: 'SW2 の priority が 28672(予備のルート)', test: (x) => x.stpPrio('SW2', 1) === 28672 },
      { label: 'SW3 の priority が既定の 32768', test: (x) => x.stpPrio('SW3', 1) === 32768 },
      { label: 'SW2 と SW3 の間で、SW3 側のポート(Fa0/2)がブロック(Altn)', test: (x) => x.stpRole('SW3', 'Fa0/2', 1) === 'Altn' },
      { label: 'PC1 → PC2 に ping が通る', test: (x) => x.ping('PC1', 'PC2') },
    ],
    hints: [
      'まず各スイッチで <code>show spanning-tree</code>。「This bridge is the root」が出るスイッチがルートです',
      'ルートブリッジは priority が小さいスイッチ(同じなら MAC アドレスが小さい方)。SW1 で <code>spanning-tree vlan 1 root primary</code>、SW2 で <code>spanning-tree vlan 1 root secondary</code>',
      'SW3 は <code>no spanning-tree vlan 1 priority</code> で既定に戻ります。ブロックされるのは、ルートから遠い側の、ブリッジIDが大きいスイッチのポートです',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'spanning-tree vlan 1 root primary', 'end', 'show spanning-tree'] },
      { dev: 'SW2', cli: ['enable', 'configure terminal', 'spanning-tree vlan 1 root secondary', 'end'] },
      { dev: 'SW3', cli: ['enable', 'configure terminal', 'no spanning-tree vlan 1 priority', 'end', 'show spanning-tree'] },
    ],
  },
  {
    id: 'etherchannel',
    kind: '設定',
    level: 3,
    title: 'EtherChannel(LACP)でスイッチ間を束ねる',
    goal: [
      'SW1 と SW2 は2本のケーブルでつながっているが、STP が1本をブロックしているので1本分しか使えない',
      'SW1 の Fa0/7・Fa0/8 と SW2 の Fa0/1・Fa0/2 を LACP で束ねて Port-channel 1 にする(SW1 は <code>active</code>、SW2 は <code>passive</code>)',
      'Port-channel 1 を両側ともトランクにする',
      'PC1 と PC2 は VLAN 10(設定済み)。PC1 から PC2 に ping が通るようにする',
    ],
    build(b) {
      b.ecTopo();
    },
    checks: [
      { label: 'SW1 の Port-channel 1 が2本とも束ねている(P)', test: (x) => x.bundled('SW1', 1, 2) },
      { label: 'SW2 の Port-channel 1 が2本とも束ねている(P)', test: (x) => x.bundled('SW2', 1, 2) },
      { label: 'プロトコルが LACP', test: (x) => x.ec('SW1', 1).protocol === 'LACP' && x.ec('SW2', 1).protocol === 'LACP' },
      { label: 'Port-channel 1 がトランク(両側)', test: (x) => x.po('SW1', 1).mode === 'trunk' && x.po('SW2', 1).mode === 'trunk' },
      { label: 'SW1・SW2 間で STP がブロックしているポートがない', test: (x) => x.noBlocked(['SW1', 'SW2'], 1) && x.noBlocked(['SW1', 'SW2'], 10) },
      { label: 'PC1 → PC2(VLAN 10)に ping が通る', test: (x) => x.ping('PC1', 'PC2') },
    ],
    hints: [
      '2本まとめて設定するので <code>interface range f0/7 - 8</code>(SW2 は <code>f0/1 - 2</code>)',
      'LACP は <code>channel-group 1 mode active</code>(自分から誘う)か <code>passive</code>(誘われたら応じる)。片方は active が必要です',
      'トランクは <code>interface port-channel 1</code> → <code>switchport mode trunk</code>。メンバーのポートにも同じ設定が入ります。<code>show etherchannel summary</code> で (P) になれば OK',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'interface range f0/7 - 8', 'channel-group 1 mode active', 'interface port-channel 1', 'switchport mode trunk', 'end'] },
      { dev: 'SW2', cli: ['enable', 'configure terminal', 'interface range f0/1 - 2', 'channel-group 1 mode passive', 'interface port-channel 1', 'switchport mode trunk', 'end', 'show etherchannel summary'] },
    ],
  },
  {
    id: 'trouble-ping',
    kind: '故障',
    level: 1,
    title: 'PC1 から PC2 に ping が通らない',
    goal: [
      '「PC1 から PC2(192.168.2.10)に ping が通らない」と連絡が来た',
      '原因は <b>3つ</b>。調べて直す',
      '使えるコマンドの例: PC の <code>ipconfig</code>・<code>ping</code>・<code>tracert</code>、スイッチの <code>show vlan brief</code>、ルーターの <code>show ip interface brief</code>',
    ],
    build(b) {
      const r1 = b.router('R1', 900, 110);
      const sw = b.sw('SW1', 680, 240);
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '192.168.2.1', '255.255.255.0');
      b.port(r1, 'Gi0/1').shutdown = true;
      b.vlan(sw, 20, 'VLAN0020');
      b.access(sw, 'Fa0/1', 20);
      b.link(r1, 'Gi0/0', sw, 'Fa0/8');
      b.link(b.pc('PC1', 540, 420, '192.168.1.10', '255.255.255.0', '192.168.1.254'), 'NIC', sw, 'Fa0/1');
      b.link(b.pc('PC2', 1060, 380, '192.168.2.10', '255.255.255.0', '192.168.2.1'), 'NIC', r1, 'Gi0/1');
    },
    checks: [
      { label: 'PC1 → PC2 に ping が通る', test: (x) => x.ping('PC1', 'PC2') },
      { label: 'PC2 → PC1 に ping が通る', test: (x) => x.ping('PC2', 'PC1') },
      { fault: true, label: 'PC1 のデフォルトゲートウェイの間違い(192.168.1.254 → 192.168.1.1)', test: (x) => x.dev('PC1').gateway === '192.168.1.1' },
      { fault: true, label: 'SW1 Fa0/1 が別の VLAN(20)に入っていた', test: (x) => x.pingIp('PC1', '192.168.1.1') },
      { fault: true, label: 'R1 Gi0/1 が shutdown されていた', test: (x) => !x.port('R1', 'Gi0/1').shutdown },
    ],
    hints: [
      'まず PC1 で <code>ipconfig</code>。デフォルトゲートウェイは R1 のアドレスと合っている?',
      'PC1 から R1 の 192.168.1.1 に ping。通らなければ PC1 と R1 の間(スイッチ)を <code>show vlan brief</code> で確認',
      'R1 で <code>show ip interface brief</code>。administratively down は <code>no shutdown</code> で戻します',
    ],
    answer: [
      { dev: 'PC1', gui: 'デフォルトゲートウェイを 192.168.1.1 に直す', apply: (d) => { d.gateway = '192.168.1.1'; } },
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'interface f0/1', 'switchport access vlan 1', 'end'] },
      { dev: 'R1', cli: ['enable', 'configure terminal', 'interface g0/1', 'no shutdown', 'end'] },
    ],
  },
  {
    id: 'trouble-vlan',
    kind: '故障',
    level: 2,
    title: 'VLAN 間で通信できない',
    goal: [
      'Router-on-a-Stick の構成。PC1(VLAN 10)と PC2(VLAN 20)が通信できない',
      '原因は <b>3つ</b>。調べて直す',
      'ヒントになるコマンド: <code>show interfaces trunk</code>、<code>show running-config</code>、<code>show ip interface brief</code>、PC の <code>ipconfig</code>',
    ],
    build(b) {
      const r1 = b.router('R1', 800, 100);
      const sw = b.sw('SW1', 800, 260);
      b.link(r1, 'Gi0/0', sw, 'Fa0/8');
      b.vlan(sw, 10, 'SALES');
      b.vlan(sw, 20, 'ENG');
      b.access(sw, 'Fa0/1', 10);
      b.access(sw, 'Fa0/2', 20);
      b.trunk(sw, 'Fa0/8', '10');
      b.subif(r1, 'Gi0/0', 10, 10, '192.168.10.1', '255.255.255.0');
      b.subif(r1, 'Gi0/0', 20, 30, '192.168.20.1', '255.255.255.0');
      b.link(b.pc('PC1', 650, 430, '192.168.10.11', '255.255.255.0', '192.168.10.1'), 'NIC', sw, 'Fa0/1');
      b.link(b.pc('PC2', 950, 430, '192.168.20.12', '255.255.255.0', '192.168.20.254'), 'NIC', sw, 'Fa0/2');
    },
    checks: [
      { label: 'PC1 → PC2 に ping が通る', test: (x) => x.ping('PC1', 'PC2') },
      { label: 'PC2 → PC1 に ping が通る', test: (x) => x.ping('PC2', 'PC1') },
      { fault: true, label: 'R1 Gi0/0.20 の dot1Q が 30 になっていた(→ 20)', test: (x) => x.subif('R1', 20, '192.168.20.1', '255.255.255.0') },
      { fault: true, label: 'SW1 のトランクで VLAN 20 を通していなかった(allowed vlan)', test: (x) => x.allowsVlan('SW1', 'Fa0/8', 20) },
      { fault: true, label: 'PC2 のデフォルトゲートウェイの間違い(→ 192.168.20.1)', test: (x) => x.dev('PC2').gateway === '192.168.20.1' },
    ],
    hints: [
      'SW1 で <code>show interfaces trunk</code>。「Vlans allowed on trunk」に 20 はある?',
      'R1 で <code>show running-config | section interface</code>。Gi0/0.20 の encapsulation dot1Q の番号は?',
      'PC2 で <code>ipconfig</code>。ゲートウェイは R1 のサブインターフェースのアドレス?',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'interface f0/8', 'switchport trunk allowed vlan add 20', 'end'] },
      { dev: 'R1', cli: ['enable', 'configure terminal', 'interface g0/0.20', 'encapsulation dot1Q 20', 'end'] },
      { dev: 'PC2', gui: 'デフォルトゲートウェイを 192.168.20.1 に直す', apply: (d) => { d.gateway = '192.168.20.1'; } },
    ],
  },
  {
    id: 'trouble-ospf',
    kind: '故障',
    level: 3,
    title: 'OSPF のネイバーができない',
    goal: [
      'R1・R2・R3 で OSPF を設定したが、ネイバーができず PC どうしが通信できない',
      '原因は <b>3つ</b>。静的ルートは使わずに直す',
      'ヒントになるコマンド: <code>show ip ospf neighbor</code>、<code>show ip ospf interface brief</code>、<code>show ip protocols</code>、<code>show ip interface brief</code>',
    ],
    build(b) {
      const r = b.chain3();
      b.ip(r.r2, 'Gi0/0', '192.168.2.1', '255.255.255.0');
      b.ip(r.r3, 'Gi0/1', '10.0.23.2', '255.255.255.0');
      b.ospf(r.r1, { routerId: '1.1.1.1', networks: [b.net('192.168.1.0', '0.0.0.255', '0'), b.net('10.0.12.0', '0.0.0.3', '0')], passive: ['Gi0/0', 'Gi0/1'] });
      b.ospf(r.r2, { routerId: '2.2.2.2', networks: [b.net('192.168.2.0', '0.0.0.255', '0'), b.net('10.0.12.0', '0.0.0.3', '1'), b.net('10.0.23.0', '0.0.0.3', '0')], passive: ['Gi0/0'] });
      b.ospf(r.r3, { routerId: '3.3.3.3', networks: [b.net('192.168.3.0', '0.0.0.255', '0'), b.net('10.0.23.0', '0.0.0.255', '0')], passive: ['Gi0/0'] });
      b.link(b.pc('PC1', 520, 400, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', r.r1, 'Gi0/0');
      b.link(b.pc('PC2', 800, 330, '192.168.2.10', '255.255.255.0', '192.168.2.1'), 'NIC', r.r2, 'Gi0/0');
      b.link(b.pc('PC3', 1080, 400, '192.168.3.10', '255.255.255.0', '192.168.3.1'), 'NIC', r.r3, 'Gi0/0');
    },
    checks: [
      { label: 'R2 のネイバーが2つ(FULL)', test: (x) => x.nbrs('R2') === 2 },
      { label: 'PC1 → PC2、PC1 → PC3 に ping が通る', test: (x) => x.ping('PC1', 'PC2') && x.ping('PC1', 'PC3') },
      { label: '静的ルートを使っていない', test: (x) => ['R1', 'R2', 'R3'].every((n) => !x.dev(n).staticRoutes.length) },
      { fault: true, label: 'R2 の 10.0.12.0 が area 1 になっていた(R1 は area 0)', test: (x) => x.areaOf('R2', '10.0.12.1') === '0' },
      { fault: true, label: 'R1 の Gi0/1(R2 へのリンク)が passive-interface だった', test: (x) => !x.passive('R1', 'Gi0/1') },
      { fault: true, label: 'R3 Gi0/1 のマスクが /24 だった(R2 側は /30)', test: (x) => x.port('R3', 'Gi0/1').mask === '255.255.255.252' },
    ],
    hints: [
      'R2 で <code>show ip ospf neighbor</code>。ネイバーになれない理由が下に出ます',
      'R1 で <code>show ip protocols</code>。Passive Interface に R2 へのリンクが入っていない?',
      'R3 で <code>show ip interface brief</code> と <code>show running-config | section interface</code>。リンクの両端でマスクがそろっている?',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'router ospf 1', 'no passive-interface g0/1', 'end'] },
      { dev: 'R2', cli: ['enable', 'configure terminal', 'router ospf 1', 'no network 10.0.12.0 0.0.0.3 area 1', 'network 10.0.12.0 0.0.0.3 area 0', 'end'] },
      { dev: 'R3', cli: ['enable', 'configure terminal', 'interface g0/1', 'ip address 10.0.23.2 255.255.255.252', 'end', 'show ip ospf neighbor'] },
    ],
  },
  {
    id: 'trouble-acl',
    kind: '故障',
    level: 2,
    title: 'ACL を入れたら全部止まった',
    goal: [
      '「PC2 からサーバーへの SSH(22)だけ止めたい」と ACL 110 を入れたら、Web も ping も全部止まった',
      '目標: PC2 → サーバーの SSH だけ止めて、ほかは通す',
      '原因は <b>2つ</b>。R1 で <code>show access-lists</code>、<code>show ip interface g0/0</code>、<code>show running-config</code> を見て直す',
    ],
    build(b) {
      const { r1 } = b.aclTopo();
      b.acl(r1, '110', 'extended', ['deny tcp host 192.168.1.20 host 10.0.0.10 eq 22']);
      b.port(r1, 'Gi0/0').aclOut = '110';
    },
    checks: [
      { label: 'PC1・PC2 → サーバーの TCP 80 が通る', test: (x) => x.tcp('PC1', '10.0.0.10', 80) && x.tcp('PC2', '10.0.0.10', 80) },
      { label: 'PC1 → サーバーの TCP 22 は通る', test: (x) => x.tcp('PC1', '10.0.0.10', 22) },
      { label: 'PC2 → サーバーの TCP 22 は止まる', test: (x) => !x.tcp('PC2', '10.0.0.10', 22) },
      { label: 'PC1・PC2 → サーバー に ping が通る', test: (x) => x.ping('PC1', 'Server') && x.ping('PC2', 'Server') },
      { fault: true, label: 'ACL 110 に permit が無かった(最後の暗黙の deny any で全部止まる)', test: (x) => x.aclPermits('R1', '110', { proto: 'tcp', src: '192.168.1.10', dst: '10.0.0.10', srcPort: 49152, dstPort: 80 }) },
      { fault: true, label: 'ACL 110 の向きが逆だった(Gi0/0 の out → in)', test: (x) => x.port('R1', 'Gi0/0').aclIn === '110' && !x.port('R1', 'Gi0/0').aclOut },
    ],
    hints: [
      '<code>show access-lists</code>。permit の行はある? ACL の最後には見えない deny any があります',
      '<code>show ip interface g0/0</code> で「Outgoing / Inbound access list」を確認。Gi0/0 の out は、サーバーから PC へ戻る通信です',
      '送信元(PC2)からの通信を見たいなら、PC 側から入ってくる Gi0/0 の <code>in</code> に付けます',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'access-list 110 permit ip any any', 'interface g0/0', 'no ip access-group 110 out', 'ip access-group 110 in', 'end', 'show access-lists'] },
    ],
  },
  {
    id: 'trouble-nat',
    kind: '故障',
    level: 3,
    title: 'NAT したのにインターネットへ出られない',
    goal: [
      'R1 で PAT を設定したはずなのに、PC1・PC2 から WEB サーバー(198.51.100.10)へ通信できない',
      '原因は <b>3つ</b>。ISP には設定を足さずに、R1 だけで直す',
      'ヒントになるコマンド: <code>show ip nat statistics</code>、<code>show ip nat translations</code>、<code>show access-lists</code>、<code>show ip route</code>',
    ],
    build(b) {
      const { r1 } = b.natTopo(false);
      r1.staticRoutes = [];
      b.acl(r1, '1', 'standard', ['permit 192.168.10.0 0.0.0.255']);
      b.port(r1, 'Gi0/0').nat = 'outside';
      b.port(r1, 'Gi0/1').nat = 'inside';
      r1.nat.rules.push({ acl: '1', iface: 'Gi0/1', overload: true });
    },
    checks: [
      { label: 'PC1 → WEB に ping が通る', test: (x) => x.ping('PC1', 'WEB') },
      { label: 'PC2 → WEB に ping が通る', test: (x) => x.ping('PC2', 'WEB') },
      { label: 'ISP に設定を足していない', test: (x) => !x.dev('ISP').staticRoutes.length && !x.dev('ISP').ospf },
      { fault: true, label: 'R1 にデフォルトルートが無かった', test: (x) => x.route('R1', '0.0.0.0', '0.0.0.0') },
      { fault: true, label: 'ACL 1 のアドレスが違った(192.168.10.0 → 192.168.1.0)', test: (x) => x.aclPermits('R1', '1', { proto: 'icmp', src: '192.168.1.10', dst: '198.51.100.10' }) && x.aclPermits('R1', '1', { proto: 'icmp', src: '192.168.1.20', dst: '198.51.100.10' }) },
      { fault: true, label: 'inside と outside が逆だった', test: (x) => x.port('R1', 'Gi0/0').nat === 'inside' && x.port('R1', 'Gi0/1').nat === 'outside' },
    ],
    hints: [
      'R1 で <code>show ip route</code>。WEB(198.51.100.10)への道はある?',
      '<code>show ip nat statistics</code> の Inside / Outside interfaces は、PC 側と ISP 側で合っている?',
      '<code>show access-lists</code>。NAT する送信元(192.168.1.0/24)が ACL 1 に当たる?',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'ip route 0.0.0.0 0.0.0.0 203.0.113.1', 'no access-list 1', 'access-list 1 permit 192.168.1.0 0.0.0.255', 'interface g0/0', 'ip nat inside', 'interface g0/1', 'ip nat outside', 'end', 'show ip nat statistics'] },
    ],
  },
  {
    id: 'trouble-dhcp',
    kind: '故障',
    level: 3,
    title: 'DHCP でアドレスがもらえない',
    goal: [
      'R2 が DHCP サーバー、R1 がリレー。PC3(R2 側)はアドレスをもらえるが、PC1・PC2 は 169.254.x.x になってしまう',
      '原因は <b>3つ</b>。直したあと、PC1 から PC3 に ping が通るようにする',
      'ヒントになるコマンド: PC で <code>ipconfig /renew</code>、R1・R2 で <code>show running-config</code>、<code>show ip dhcp pool</code>、<code>show ip route</code>',
    ],
    build(b) {
      const { r1, r2 } = b.relayTopo(false);
      r2.dhcp.excluded.push({ start: '192.168.1.1', end: '192.168.1.10' });
      b.pool(r2, 'LAN1', '192.168.1.0', '255.255.255.0', '192.168.1.254');
      b.port(r1, 'Gi0/0').helpers = ['10.0.12.6'];
    },
    checks: [
      { label: 'PC1・PC2 が 192.168.1.0/24 のアドレスをもらう', test: (x) => ['PC1', 'PC2'].every((n) => x.dhcpGot(n, '192.168.1.0', '255.255.255.0')) },
      { label: 'PC1 → PC3 に ping が通る', test: (x) => x.ping('PC1', 'PC3') },
      { fault: true, label: 'R1 Gi0/0 の ip helper-address が 10.0.12.6(R2 は 10.0.12.2)だった', test: (x) => x.helper('R1', 'Gi0/0').includes('10.0.12.2') && !x.helper('R1', 'Gi0/0').includes('10.0.12.6') },
      { fault: true, label: 'R2 に 192.168.1.0/24 へのルートが無く、DHCP の返事が R1 に戻れなかった', test: (x) => x.route('R2', '192.168.1.0', '255.255.255.0', '10.0.12.1') || Boolean(x.dev('R2').ospf) },
      { fault: true, label: 'プール LAN1 の default-router が 192.168.1.254(R1 は 192.168.1.1)だった', test: (x) => (x.dhcpPool('R2', '192.168.1.0') || {}).defaultRouter === '192.168.1.1' },
    ],
    hints: [
      'PC1 で <code>ipconfig /renew</code>。下のログに、DHCP がどこで止まったかが出ます',
      'リレーは「R1 → R2」の行きだけでなく、「R2 → giaddr(192.168.1.1)」の帰り道も要ります。R2 で <code>show ip route</code>',
      'アドレスがもらえても、ほかのネットワークに行けないときは PC で <code>ipconfig /all</code>。デフォルトゲートウェイは R1 のアドレス?',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'interface g0/0', 'no ip helper-address 10.0.12.6', 'ip helper-address 10.0.12.2', 'end'] },
      { dev: 'R2', cli: ['enable', 'configure terminal', 'ip route 192.168.1.0 255.255.255.0 10.0.12.1', 'ip dhcp pool LAN1', 'default-router 192.168.1.1', 'end', 'show ip dhcp binding'] },
    ],
  },
  {
    id: 'trouble-stp',
    kind: '故障',
    level: 2,
    title: 'ループでネットワーク全体が止まった',
    goal: [
      'SW1・SW2・SW3 が三角形につながっている。PC1 と PC2 がまったく通信できない',
      '前任者が「スイッチが重いから」と STP を止めたらしい。直して、ループを防げるようにする',
      'ヒントになるコマンド: <code>show spanning-tree</code>、<code>show running-config | include spanning</code>',
    ],
    build(b) {
      const t = b.triangle();
      [t.sw1, t.sw2, t.sw3].forEach((sw) => sw.stp.disabled.push(1));
    },
    checks: [
      { label: 'PC1 → PC2 に ping が通る', test: (x) => x.ping('PC1', 'PC2') },
      { label: 'どこか1つのポートが STP でブロック(Altn)されている', test: (x) => ['SW1', 'SW2', 'SW3'].some((n) => (x.stp(n, 1) || { ports: [] }).ports.some((p) => p.state === 'BLK')) },
      { fault: true, label: '3台とも VLAN 1 の STP が止められていた(no spanning-tree vlan 1)', test: (x) => ['SW1', 'SW2', 'SW3'].every((n) => !x.dev(n).stp.disabled.includes(1)) },
    ],
    hints: [
      'スイッチを三角形につなぐと、ブロードキャストがぐるぐる回り続けます(ブロードキャストストーム)。それを止めるのが STP です',
      '<code>show spanning-tree</code> で何も出ないなら、STP が止まっています。<code>show running-config | include spanning</code> で確認',
      '<code>spanning-tree vlan 1</code> で STP がもう一度動きます。3台ともそろえましょう',
    ],
    answer: ['SW1', 'SW2', 'SW3'].map((dev) => ({ dev, cli: ['enable', 'configure terminal', 'spanning-tree vlan 1', 'end'] })),
  },
  {
    id: 'trouble-etherchannel',
    kind: '故障',
    level: 3,
    title: 'EtherChannel が束ならない',
    goal: [
      'SW1 の Fa0/7・Fa0/8 と SW2 の Fa0/1・Fa0/2 を Port-channel 1 で束ねたはずが、うまくいっていない',
      '原因は <b>2つ</b>。2本とも束ねられる(P)ようにする',
      'ヒントになるコマンド: <code>show etherchannel summary</code>、<code>show running-config</code>、<code>show interfaces trunk</code>',
    ],
    build(b) {
      const t = b.ecTopo();
      b.trunk(t.sw1, 'Fa0/7');
      b.trunk(t.sw1, 'Fa0/8');
      b.trunk(t.sw2, 'Fa0/1');
      b.channel(t.sw1, ['Fa0/7', 'Fa0/8'], 1, 'passive');
      b.channel(t.sw2, ['Fa0/1', 'Fa0/2'], 1, 'passive');
    },
    checks: [
      { label: 'SW1 の Port-channel 1 が2本とも束ねている(P)', test: (x) => x.bundled('SW1', 1, 2) },
      { label: 'SW2 の Port-channel 1 が2本とも束ねている(P)', test: (x) => x.bundled('SW2', 1, 2) },
      { label: 'PC1 → PC2(VLAN 10)に ping が通る', test: (x) => x.ping('PC1', 'PC2') },
      { fault: true, label: '両側とも passive だった(LACP は片側に active が必要)', test: (x) => (x.port('SW1', 'Fa0/7').channel || {}).mode === 'active' || (x.port('SW2', 'Fa0/1').channel || {}).mode === 'active' },
      { fault: true, label: 'SW2 の Fa0/2 だけ access になっていて suspended(Port-channel 1 は trunk)', test: (x) => x.port('SW2', 'Fa0/2').mode === 'trunk' },
    ],
    hints: [
      '<code>show etherchannel summary</code> の印: P = 束ねている、I = 相手とまとまらず単独、s = suspended(設定が合わない)',
      'LACP の passive は「誘われたら応じる」だけ。両側とも passive だと、どちらも誘わないので束なりません',
      'メンバーのポートは Port-channel と同じ設定(access/trunk・VLAN)でないと suspended になります。<code>show running-config</code> で SW2 の Fa0/1 と Fa0/2 を見比べてみましょう',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'interface range f0/7 - 8', 'channel-group 1 mode active', 'end'] },
      { dev: 'SW2', cli: ['enable', 'configure terminal', 'interface f0/2', 'switchport mode trunk', 'end', 'show etherchannel summary'] },
    ],
  },
  {
    id: 'trouble-bpduguard',
    kind: '故障',
    level: 2,
    title: 'スイッチを増設したら、そのポートが止まった',
    goal: [
      '席を増やすため、SW1 の Fa0/8 に SW2 をつないだ。SW2 の PC2 が PC1 と通信できない',
      'Fa0/8 は前に PC をつないでいたポート。SW2 をつないだまま通信できるようにする',
      'ヒントになるコマンド: <code>show interfaces status</code>、<code>show running-config</code>',
    ],
    build(b) {
      const sw1 = b.sw('SW1', 760, 150);
      const sw2 = b.sw('SW2', 1040, 300);
      Object.assign(b.port(sw1, 'Fa0/8'), { stp: { portfast: true, bpduguard: true, cost: null, priority: 128 } });
      b.link(sw1, 'Fa0/8', sw2, 'Fa0/1');
      b.link(b.pc('PC1', 620, 420, '192.168.1.10', '255.255.255.0'), 'NIC', sw1, 'Fa0/1');
      b.link(b.pc('PC2', 1160, 460, '192.168.1.20', '255.255.255.0'), 'NIC', sw2, 'Fa0/8');
    },
    checks: [
      { label: 'PC2 → PC1 に ping が通る', test: (x) => x.ping('PC2', 'PC1') },
      { fault: true, label: 'SW1 Fa0/8 に BPDU ガードが入っていた(スイッチをつなぐポートでは外す)', test: (x) => !(x.port('SW1', 'Fa0/8').stp || {}).bpduguard },
      { fault: true, label: 'err-disabled から戻していなかった(shutdown → no shutdown)', test: (x) => !x.port('SW1', 'Fa0/8').errdis && !x.port('SW1', 'Fa0/8').shutdown },
    ],
    hints: [
      'SW1 で <code>show interfaces status</code>。Fa0/8 の Status が err-disabled になっていませんか',
      'PortFast と BPDU ガードは PC 用のポートの設定。スイッチ(BPDU を出す機器)がつながると、ループを防ぐためにポートを止めます',
      '<code>interface f0/8</code> → <code>no spanning-tree bpduguard</code>(PortFast も外す)。止まったポートは <code>shutdown</code> → <code>no shutdown</code> で戻します',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'interface f0/8', 'no spanning-tree bpduguard', 'no spanning-tree portfast', 'shutdown', 'no shutdown', 'end', 'show interfaces status'] },
    ],
  },
  {
    id: 'port-security',
    kind: '設定',
    level: 2,
    title: 'ポートセキュリティ(つなげる機器を決める)',
    goal: [
      'SW1 の Fa0/1: PC1 だけがつなげるようにする。MAC は1つまで、覚えた MAC は設定に残す(sticky)。違反したらポートを止める(既定の shutdown)',
      'SW1 の Fa0/2: 先にいる PC2・PC3 の2台まで許可する。違反した機器のフレームだけ捨てて、記録を残す(restrict)',
      '使っていない Fa0/3 は <code>shutdown</code> しておく',
      '設定したら <code>show port-security</code> で確認。PC1 → SV に ping すると、つながったままなのが分かる',
    ],
    build(b) {
      const sw1 = b.sw('SW1', 800, 150);
      const sw2 = b.sw('SW2', 860, 320);
      b.link(b.pc('PC1', 560, 330, '192.168.1.11', '255.255.255.0'), 'NIC', sw1, 'Fa0/1');
      b.link(sw1, 'Fa0/2', sw2, 'Fa0/8');
      b.link(b.pc('PC2', 760, 480, '192.168.1.12', '255.255.255.0'), 'NIC', sw2, 'Fa0/1');
      b.link(b.pc('PC3', 960, 480, '192.168.1.13', '255.255.255.0'), 'NIC', sw2, 'Fa0/2');
      b.link(b.server('SV', 1080, 170, '192.168.1.100', '255.255.255.0', '', '80'), 'NIC', sw1, 'Fa0/8');
    },
    checks: [
      { label: 'Fa0/1 でポートセキュリティが有効(最大1、違反時 shutdown)', test: (x) => x.psec('SW1', 'Fa0/1', 1, 'shutdown') },
      { label: 'Fa0/1 が sticky で PC1 の MAC を覚えている', test: (x) => x.secureMac('SW1', 'Fa0/1', x.dev('PC1').mac, 'sticky') },
      { label: 'Fa0/2 でポートセキュリティが有効(最大2、違反時 restrict)', test: (x) => x.psec('SW1', 'Fa0/2', 2, 'restrict') },
      { label: 'Fa0/3 が shutdown', test: (x) => Boolean(x.port('SW1', 'Fa0/3').shutdown) },
      { label: 'PC1・PC2・PC3 → SV に ping が通る', test: (x) => ['PC1', 'PC2', 'PC3'].every((n) => x.ping(n, 'SV')) },
    ],
    hints: [
      '先に <code>switchport mode access</code>。これが無いと <code>Command rejected: ... is a dynamic port.</code> と断られます(実機の初期値は DTP の dynamic auto)',
      '最大数・違反時の動き・sticky を先に決めて、最後に <code>switchport port-security</code> で有効にします。逆の順だと、Fa0/2 は有効にした瞬間に2台目が違反になって止まります',
      '止まってしまったら <code>shutdown</code> → <code>no shutdown</code> で戻します',
    ],
    answer: [
      { dev: 'SW1', cli: [
        'enable', 'configure terminal',
        'interface f0/1', 'switchport mode access', 'switchport port-security mac-address sticky', 'switchport port-security',
        'interface f0/2', 'switchport mode access', 'switchport port-security maximum 2', 'switchport port-security violation restrict', 'switchport port-security',
        'interface f0/3', 'shutdown',
        'end', 'show port-security',
      ] },
    ],
  },
  {
    id: 'trouble-port-security',
    kind: '故障',
    level: 2,
    title: '故障した PC を交換したら、つながらない',
    goal: [
      'PC1 が故障したので、同じ IP アドレスを付けた新しい PC1 に交換した。でも SV と通信できない',
      'SW1 の Fa0/1 はポートセキュリティを使っている。<b>ポートセキュリティは有効なまま</b>、新しい PC1 を使えるようにする',
      'ヒントになるコマンド: <code>show interfaces status</code>、<code>show port-security interface f0/1</code>、<code>show running-config</code>',
    ],
    build(b) {
      const sw1 = b.sw('SW1', 800, 180);
      Object.assign(b.port(sw1, 'Fa0/1'), {
        modeSet: true,
        psec: Object.assign(window.NetLogic.newPsec(), { enabled: true, sticky: true, macs: [{ mac: EX_OLD_MAC, vlan: 1, type: 'sticky' }] }),
      });
      b.link(b.pc('PC1', 620, 400, '192.168.1.11', '255.255.255.0'), 'NIC', sw1, 'Fa0/1');
      b.link(b.pc('PC2', 800, 400, '192.168.1.12', '255.255.255.0'), 'NIC', sw1, 'Fa0/2');
      b.link(b.server('SV', 980, 400, '192.168.1.100', '255.255.255.0', '', '80'), 'NIC', sw1, 'Fa0/8');
    },
    checks: [
      { label: 'PC1 → SV に ping が通る', test: (x) => x.ping('PC1', 'SV') },
      { label: 'Fa0/1 のポートセキュリティは有効なまま(最大1、違反時 shutdown)', test: (x) => x.psec('SW1', 'Fa0/1', 1, 'shutdown') },
      { fault: true, label: 'Fa0/1 に前の PC の MAC(sticky)が残っていた', test: (x) => !(x.port('SW1', 'Fa0/1').psec || { macs: [] }).macs.some((m) => m.mac === EX_OLD_MAC) },
      { fault: true, label: 'err-disabled から戻していなかった(shutdown → no shutdown)', test: (x) => !x.port('SW1', 'Fa0/1').errdis && !x.port('SW1', 'Fa0/1').shutdown },
    ],
    hints: [
      'SW1 で <code>show interfaces status</code>。Fa0/1 が err-disabled になっています。<code>show port-security interface f0/1</code> の Port Status も Secure-shutdown のはず',
      '<code>show running-config</code> の Fa0/1 に <code>mac-address sticky 0000.5e00.5301</code>。これは前の PC の MAC で、PC1 の今の MAC(設定パネルに出ている)と違います',
      '<code>interface f0/1</code> → <code>no switchport port-security mac-address sticky 0000.5e00.5301</code> で古い MAC を消してから、<code>shutdown</code> → <code>no shutdown</code>。先に戻しても、古い MAC が残っているとまた止まります',
    ],
    answer: [
      { dev: 'SW1', cli: [
        'enable', 'configure terminal', 'interface f0/1', 'no switchport port-security mac-address sticky 0000.5e00.5301',
        'shutdown', 'no shutdown', 'end', 'show port-security interface f0/1',
      ] },
    ],
  },
  {
    id: 'hsrp',
    kind: '設定',
    level: 3,
    title: 'HSRP(ゲートウェイの二重化)',
    goal: [
      'R1 と R2 で、仮想 IP <code>192.168.1.254</code> を共有する(どちらも Gi0/0、グループ 1)。OSPF は設定済み',
      'ふだんは R1 が Active: R1 の優先度を <code>110</code>、R2 は既定(100)のまま。どちらにも preempt を付ける',
      'R1 の上流(Gi0/1)が落ちたら R2 に切り替わるように、R1 で Gi0/1 を監視して、落ちたら優先度を <code>20</code> 下げる',
      'PC1・PC2 のデフォルトゲートウェイを仮想 IP にする',
      'できたら R1 の Gi0/1 を <code>shutdown</code> して、R2 が Active になっても PC1 → SV が通るか試す(採点の前に <code>no shutdown</code> で戻す)',
    ],
    build(b) {
      b.hsrpTopo('192.168.1.2');
    },
    checks: [
      { label: 'R1 が Active(グループ 1、仮想 IP 192.168.1.254、優先度 110、preempt)', test: (x) => { const g = x.hsrp('R1', 'Gi0/0', 1); return g.state === 'Active' && g.vip === '192.168.1.254' && g.configured === 110 && g.preempt; } },
      { label: 'R2 が Standby(優先度は既定の 100、preempt)', test: (x) => { const g = x.hsrp('R2', 'Gi0/0', 1); return g.state === 'Standby' && g.vip === '192.168.1.254' && g.configured === 100 && g.preempt; } },
      { label: 'R1 が Gi0/1 を監視している(落ちたら 20 下げる)', test: (x) => (x.hsrp('R1', 'Gi0/0', 1).tracks || []).some((t) => t.ifName === 'Gi0/1' && t.dec === 20) },
      { label: 'PC1・PC2 のデフォルトゲートウェイが仮想 IP', test: (x) => ['PC1', 'PC2'].every((n) => x.dev(n).gateway === '192.168.1.254') },
      { label: 'PC1 → SV に ping が通る', test: (x) => x.ping('PC1', 'SV') },
      { label: 'R1 の上流(Gi0/1)が落ちても、PC1 → SV が通る', test: (x) => x.dev('PC1').gateway === '192.168.1.254' && x.pingIf((d) => { d('R1').ports.find((p) => p.name === 'Gi0/1').shutdown = true; }, 'PC1', 'SV') },
      { label: 'R1 の LAN 側(Gi0/0)が落ちても、PC1 → SV が通る', test: (x) => x.pingIf((d) => { d('R1').ports.find((p) => p.name === 'Gi0/0').shutdown = true; }, 'PC1', 'SV') },
    ],
    hints: [
      'どちらのルーターも <code>interface g0/0</code> で <code>standby 1 ip 192.168.1.254</code>。仮想 IP は、R1(.2)とも R2(.3)とも違うアドレスです',
      'R1 に <code>standby 1 priority 110</code>、両方に <code>standby 1 preempt</code>。preempt が無いと、優先度が高くなっても Active を奪い返しません',
      '監視は R1 の <code>standby 1 track g0/1 20</code>。落ちると 110 − 20 = 90 になり、R2(100)が勝ちます。<code>show standby brief</code> で確認',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'interface g0/0', 'standby 1 ip 192.168.1.254', 'standby 1 priority 110', 'standby 1 preempt', 'standby 1 track g0/1 20', 'end', 'show standby brief'] },
      { dev: 'R2', cli: ['enable', 'configure terminal', 'interface g0/0', 'standby 1 ip 192.168.1.254', 'standby 1 preempt', 'end', 'show standby brief'] },
      { dev: 'PC1', gui: '設定パネルでデフォルトゲートウェイを 192.168.1.254', apply: (d) => { d.gateway = '192.168.1.254'; } },
      { dev: 'PC2', gui: '設定パネルでデフォルトゲートウェイを 192.168.1.254', apply: (d) => { d.gateway = '192.168.1.254'; } },
    ],
  },
  {
    id: 'trouble-hsrp',
    kind: '故障',
    level: 3,
    title: '上流の回線が切れたのに、R2 に切り替わらない',
    goal: [
      'R1・R2 で HSRP を組んである(仮想 IP 192.168.1.254、ふだんは R1 が Active)。R1 と R3 の間の回線が切れたら、PC から SV に通信できなくなった',
      '<b>回線は工事中なので、つなぎ直さない</b>。R2 に自動で切り替わるように直す',
      'R1 の優先度(110)と R2 の優先度(100)は変えない',
      'ヒントになるコマンド: <code>show standby</code>、<code>show standby brief</code>、<code>show ip route</code>',
    ],
    build(b) {
      const t = b.hsrpTopo('192.168.1.254');
      b.hsrp(t.r1, 'Gi0/0', 1, '192.168.1.254', { priority: 110, preempt: true, state: 'Active' });
      b.hsrp(t.r2, 'Gi0/0', 1, '192.168.1.254', { state: 'Standby' });
      const up = b.port(t.r1, 'Gi0/1').id;
      state.connections = state.connections.filter((c) => !((c.fromDevice === t.r1.id && c.fromPort === up) || (c.toDevice === t.r1.id && c.toPort === up)));
    },
    checks: [
      { label: 'PC1 → SV に ping が通る', test: (x) => x.ping('PC1', 'SV') },
      { label: 'R2 が Active になっている', test: (x) => x.hsrp('R2', 'Gi0/0', 1).state === 'Active' },
      { label: '優先度の設定は R1 = 110、R2 = 100 のまま', test: (x) => x.hsrp('R1', 'Gi0/0', 1).configured === 110 && x.hsrp('R2', 'Gi0/0', 1).configured === 100 },
      { fault: true, label: 'R1 が上流(Gi0/1)を監視していなかった(standby 1 track)', test: (x) => { const g = x.hsrp('R1', 'Gi0/0', 1); return (g.tracks || []).some((t) => t.ifName === 'Gi0/1' && g.configured - t.dec < 100); } },
      { fault: true, label: 'R2 に preempt が無く、優先度で勝っても交代しなかった', test: (x) => Boolean(x.hsrp('R2', 'Gi0/0', 1).preempt) },
    ],
    hints: [
      'R1 で <code>show standby</code>。LAN 側は生きているので、R1 は Active のままです。でも <code>show ip route</code> を見ると、SV(172.16.0.0/24)へのルートがありません',
      'HSRP は、そのままだと LAN 側のインターフェースしか見ていません。R1 で <code>standby 1 track g0/1 20</code> とすると、上流が落ちたときに優先度が 110 → 90 に下がります',
      'それでも R2 が Active にならないときは、R2 の Preemption を見ます。<code>standby 1 preempt</code> が無いと、相手が生きている間は奪いません',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'interface g0/0', 'standby 1 track g0/1 20', 'end'] },
      { dev: 'R2', cli: ['enable', 'configure terminal', 'interface g0/0', 'standby 1 preempt', 'end', 'show standby brief'] },
    ],
  },
  {
    id: 'floating-static',
    kind: '設定',
    level: 2,
    title: '光が切れたら衛星へ(フローティングスタティック)',
    goal: [
      '支店の R1 と本社の R2 は、光(<code>Gi0/1</code>、10.0.12.0/30)と衛星(<code>Gi0/2</code>、10.0.99.0/30)の2本でつながっている。IP アドレスは設定済みで、ルートはまだ無い',
      '<b>ふだんは光</b>: R1 に 192.168.2.0/24、R2 に 192.168.1.0/24 への静的ルートを入れる(ネクストホップは相手の光側)',
      '<b>切れたら衛星</b>: 同じ宛先に、衛星側をネクストホップにした控えのルートを、AD(優先度)<code>200</code> で入れる。R1 と R2 の両方に要る',
      'できたら R1 の <code>Gi0/1</code> を <code>shutdown</code> して、<code>show ip route</code> と PC1 → SV を試す(採点の前に <code>no shutdown</code> で戻す)',
    ],
    build(b) {
      b.twoLines();
    },
    checks: [
      { label: 'ふだんは光を通る(R1 → 10.0.12.2、R2 → 10.0.12.1)', test: (x) => x.via('R1', '192.168.2.10') === '10.0.12.2' && x.via('R2', '192.168.1.10') === '10.0.12.1' },
      { label: 'R1 に、AD 200 の控えのルート(→ 10.0.99.2)がある', test: (x) => x.routeAd('R1', '192.168.2.0', '10.0.99.2') === 200 },
      { label: 'R2 に、AD 200 の控えのルート(→ 10.0.99.1)がある', test: (x) => x.routeAd('R2', '192.168.1.0', '10.0.99.1') === 200 },
      { label: 'PC1 → SV に ping が通る', test: (x) => x.ping('PC1', 'SV') },
      { label: '光が切れても、PC1 → SV が通る', test: (x) => x.pingIf((d) => { d('R1').ports.find((p) => p.name === 'Gi0/1').shutdown = true; }, 'PC1', 'SV') },
    ],
    hints: [
      '光側は、いつもの静的ルート。R1 なら <code>ip route 192.168.2.0 255.255.255.0 10.0.12.2</code>。最後に何も書かなければ AD は 1 です',
      '控えは、同じ宛先でネクストホップだけ変えて、最後に数字を付けます: <code>ip route 192.168.2.0 255.255.255.0 10.0.99.2 200</code>。数字が大きいほうが後回しです',
      '控えは、光が生きている間は <code>show ip route</code> に出ません(<code>show running-config</code> には出ます)。帰り道の R2 にも同じように2本入れないと、切れたときに返事が戻れません',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'ip route 192.168.2.0 255.255.255.0 10.0.12.2', 'ip route 192.168.2.0 255.255.255.0 10.0.99.2 200', 'end', 'show ip route'] },
      { dev: 'R2', cli: ['enable', 'configure terminal', 'ip route 192.168.1.0 255.255.255.0 10.0.12.1', 'ip route 192.168.1.0 255.255.255.0 10.0.99.1 200', 'end'] },
      { dev: 'R1', cli: ['configure terminal', 'interface g0/1', 'shutdown', 'do show ip route', 'do ping 192.168.2.10 source g0/0', 'no shutdown', 'end', 'show ip route'] },
    ],
  },
  {
    id: 'trouble-floating',
    kind: '故障',
    level: 3,
    title: '光が生きているのに衛星ばかり使い、光が切れると通信できない',
    goal: [
      '支店の R1 と本社の R2 は、光(<code>Gi0/1</code>)と衛星(<code>Gi0/2</code>)の2本でつながっている。<b>光では OSPF</b> を動かし、<b>衛星は控えの静的ルート</b>にしたはずだった',
      'ところが、光が生きているのに、R1 から本社への通信が<b>衛星を通っていて遅い</b>。しかも、光が切れる試験をしたら<b>通信できなくなった</b>',
      'ふだんは行きも帰りも光(OSPF)、光が切れたら衛星に切り替わるように直す。原因は <b>3つ</b>',
      '衛星の回線(<code>Gi0/2</code>)では OSPF を動かさない。控えの静的ルートは消さずに使う',
      'ヒントになるコマンド: <code>show ip route</code>、<code>show ip protocols</code>、<code>show running-config</code>、<code>traceroute</code>',
    ],
    build(b) {
      const { r1, r2 } = b.twoLines();
      const wan = b.net('10.0.12.0', '0.0.0.3', 0);
      b.ospf(r1, { routerId: '1.1.1.1', networks: [wan, b.net('192.168.1.0', '0.0.0.255', 0)], passive: ['Gi0/0'] });
      b.ospf(r2, { routerId: '2.2.2.2', networks: [wan], passive: ['Gi0/0'] });
      r1.staticRoutes.push({ network: '192.168.2.0', mask: '255.255.255.0', nextHop: '10.0.99.2', ad: 100 });
      r2.staticRoutes.push({ network: '192.168.1.0', mask: '255.255.255.0', nextHop: '10.0.99.3', ad: 200 });
    },
    checks: [
      { label: 'ふだんは、行きも帰りも光を通る', test: (x) => x.via('R1', '192.168.2.10') === '10.0.12.2' && x.via('R2', '192.168.1.10') === '10.0.12.1' && x.ping('PC1', 'SV') },
      { label: '光が切れても、PC1 → SV が通る', test: (x) => x.pingIf((d) => { d('R1').ports.find((p) => p.name === 'Gi0/1').shutdown = true; }, 'PC1', 'SV') },
      { label: '衛星の回線(Gi0/2)では OSPF を動かしていない', test: (x) => ['R1', 'R2'].every((r) => !x.ospfIf(r, 'Gi0/2')) },
      { fault: true, label: 'R1 の控えの AD が 100 で、OSPF(110)より小さかった', test: (x) => x.routeAd('R1', '192.168.2.0', '10.0.99.2') > 110 && x.routeAd('R1', '192.168.2.0', '10.0.99.2') < 255 },
      { fault: true, label: 'R2 の OSPF に、本社の LAN(192.168.2.0)が入っていなかった', test: (x) => Boolean(x.ospfIf('R2', 'Gi0/0')) },
      { fault: true, label: 'R2 の控えのネクストホップが、いない相手(10.0.99.3)になっていた', test: (x) => x.routeAd('R2', '192.168.1.0', '10.0.99.1') > 110 && x.routeAd('R2', '192.168.1.0', '10.0.99.3') === null },
    ],
    hints: [
      'R1 の <code>show ip route</code>。192.168.2.0 の行の <code>[100/0]</code> の左が AD です。OSPF は 110。控えにするには、OSPF より<b>大きく</b>します(同じルートを、数字だけ変えて打ち直せば上書きになる)',
      'AD を直してもまだ衛星を通るなら、OSPF がそのネットワークを教えてくれていません。R2 の <code>show ip protocols</code> の <code>Routing for Networks</code> に、本社の LAN はありますか?',
      '控えは、ふだんは使われないので、まちがっていても気づけません。R2 の <code>show running-config</code> で、控えのネクストホップが R1 の衛星側(<code>10.0.99.1</code>)になっているか見ます',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'show ip route', 'configure terminal', 'ip route 192.168.2.0 255.255.255.0 10.0.99.2 200', 'do show ip route', 'end'] },
      { dev: 'R2', cli: ['enable', 'show ip protocols', 'configure terminal', 'router ospf 1', 'network 192.168.2.0 0.0.0.255 area 0', 'exit', 'no ip route 192.168.1.0 255.255.255.0 10.0.99.3', 'ip route 192.168.1.0 255.255.255.0 10.0.99.1 200', 'end'] },
      { dev: 'R1', cli: ['show ip route', 'traceroute 192.168.2.10'] },
    ],
  },
  {
    id: 'ospf-dr',
    kind: '設定',
    level: 3,
    title: 'OSPF の代表ルーター(DR / BDR)を決める',
    goal: [
      'R1・R2・R3 が、同じスイッチ(10.0.0.0/24)につながって OSPF で動いている。今は、たまたまルーターID が大きい R3 が代表(<b>DR</b>)になっている',
      '性能のよい R1 を <b>DR</b>、R2 を控えの <b>BDR</b> にする。<code>Gi0/0</code> の優先度を、R1 は <code>200</code>、R2 は <code>100</code> にする',
      '性能の低い R3 は、<b>何があっても DR にも BDR にもならない</b>ようにする',
      '1 Gbps と 100 Mbps の線が同じコスト 1 になっているので、3台とも<b>コストの基準</b>を <code>1000</code>(Mbps)にそろえて、差が付くようにする',
    ],
    build(b) {
      b.ospfLan();
    },
    checks: [
      { label: 'R1 が DR(優先度 200)', test: (x) => { const i = x.ospfIf('R1', 'Gi0/0') || {}; return i.role === 'DR' && i.prio === 200 && i.nbrs === 2; } },
      { label: 'R2 が BDR(優先度 100)', test: (x) => { const i = x.ospfIf('R2', 'Gi0/0') || {}; return i.role === 'BDR' && i.prio === 100; } },
      { label: 'R3 は DR にも BDR にもならない(優先度 0)', test: (x) => { const i = x.ospfIf('R3', 'Gi0/0') || {}; return i.role === 'DROTHER' && i.prio === 0; } },
      { label: 'コストの基準が、3台とも 1000', test: (x) => ['R1', 'R2', 'R3'].every((r) => x.dev(r).ospf && x.dev(r).ospf.refBw === 1000) },
      { label: 'PC1 → PC3 に ping が通る', test: (x) => x.ping('PC1', 'PC3') },
    ],
    hints: [
      'インターフェースの設定で <code>ip ospf priority 200</code>。大きいほうが DR になります。<code>0</code> は「絶対にならない」という意味です',
      '優先度を変えても、<b>今の DR はすぐには交代しません</b>。<code>show ip ospf neighbor</code> で、だれが DR かを見て、その DR で <code>clear ip ospf process</code>(聞かれたら <code>yes</code>)を打つと選び直しになります',
      'DR が抜けると、まず BDR が繰り上がります。1回で狙いどおりにならなければ、新しい DR でもう一度選び直します',
      'コストの基準は <code>router ospf 1</code> の中で <code>auto-cost reference-bandwidth 1000</code>。確認は <code>show ip ospf interface brief</code> の Cost',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'show ip ospf neighbor', 'configure terminal', 'interface g0/0', 'ip ospf priority 200', 'router ospf 1', 'auto-cost reference-bandwidth 1000', 'end'] },
      { dev: 'R2', cli: ['enable', 'configure terminal', 'interface g0/0', 'ip ospf priority 100', 'router ospf 1', 'auto-cost reference-bandwidth 1000', 'end'] },
      { dev: 'R3', cli: ['enable', 'configure terminal', 'interface g0/0', 'ip ospf priority 0', 'router ospf 1', 'auto-cost reference-bandwidth 1000', 'end', 'show ip ospf neighbor'] },
      { dev: 'R2', cli: ['clear ip ospf process', 'yes', 'show ip ospf neighbor', 'show ip ospf interface brief'] },
      { dev: 'R1', cli: ['show ip ospf interface g0/0'] },
    ],
  },
  {
    id: 'trouble-ospf-cost',
    kind: '故障',
    level: 3,
    title: '速い回線があるのに、OSPF が遅い回線ばかり使う',
    goal: [
      'R1 と R2 の間には、<b>10 Mbps の直結</b>(<code>Gi0/1</code>)と、<b>R3 を通る 1 Gbps の道</b>がある。速い R3 のほうを通ってほしいのに、PC1 から SV への通信は行きも帰りも遅い直結を通っている',
      'ふだんは行きも帰りも R3 を通り、R3 が止まったときだけ直結を使うように直す。原因は <b>3つ</b>',
      '遅い直結は、控えとして残す(止めない、<code>speed</code> も変えない、OSPF のネイバーもそのまま)。静的ルートは使わない',
      'ヒントになるコマンド: <code>show ip route</code>、<code>show ip ospf neighbor</code>、<code>show ip ospf interface</code>、<code>show ip ospf interface brief</code>',
    ],
    build(b) {
      const { r1, r2, r3 } = b.ospfTriangle();
      b.port(r1, 'Gi0/1').ospf = { cost: 1 };
      b.port(r1, 'Gi0/2').ospf = { hello: 5 };
      b.port(r2, 'Gi0/2').ospf = { priority: 0 };
      b.port(r3, 'Gi0/2').ospf = { priority: 0 };
    },
    checks: [
      { label: 'R1 から SV へは R3(10.0.13.2)を通る', test: (x) => x.via('R1', '172.16.0.10') === '10.0.13.2' },
      { label: 'R2 から PC1 へも R3(10.0.23.1)を通る', test: (x) => x.via('R2', '192.168.1.10') === '10.0.23.1' },
      { label: 'R3 が止まっても、直結で PC1 → SV が通る', test: (x) => x.pingIf((d) => { d('R3').ports.forEach((p) => { p.shutdown = true; }); }, 'PC1', 'SV') },
      { label: '直結の speed 10 はそのまま。静的ルートも使っていない', test: (x) => ['R1', 'R2'].every((r) => x.port(r, 'Gi0/1').speed === 10 && !x.port(r, 'Gi0/1').shutdown) && ['R1', 'R2', 'R3'].every((r) => !x.dev(r).staticRoutes.length) },
      { fault: true, label: 'R1 の Gi0/1(遅い直結)に ip ospf cost 1 が入っていて、速い線に見えていた', test: (x) => (x.ospfIf('R1', 'Gi0/1') || { cost: 0 }).cost > 2 },
      { fault: true, label: 'R1 の Gi0/2 の Hello が 5 秒で、R3(10 秒)と合わず、ネイバーになれなかった', test: (x) => { const [a, c] = [x.ospfIf('R1', 'Gi0/2'), x.ospfIf('R3', 'Gi0/1')]; return Boolean(a && c) && a.hello === c.hello && a.dead === c.dead; } },
      { fault: true, label: 'R2 と R3 の間が両方とも優先度 0 で、DR が決まらず 2WAY で止まっていた', test: (x) => { const i = x.ospfIf('R2', 'Gi0/2'); return Boolean(i) && i.full === 1; } },
    ],
    hints: [
      '<code>show ip ospf neighbor</code> を3台で見ます。R1 と R3 は一覧に出ない、R2 と R3 は <code>2WAY</code> のまま。どちらも、下に理由が出ます',
      'R1 と R3 は、<code>show ip ospf interface g0/2</code> の Hello の秒数を見比べます。既定は 10 秒なので、<code>no ip ospf hello-interval</code> で戻します',
      '2台しかいない線で、両方が <code>ip ospf priority 0</code> だと、DR になれる人がいません。どちらか片方だけでも <code>no ip ospf priority</code> で直ります',
      '最後にコスト。<code>show ip ospf interface brief</code> の Cost は、10 Mbps なら 10、1 Gbps なら 1 になるはずです。R1 の Gi0/1 は?',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'show ip ospf neighbor', 'show ip ospf interface brief', 'configure terminal', 'interface g0/1', 'no ip ospf cost', 'interface g0/2', 'no ip ospf hello-interval', 'end'] },
      { dev: 'R2', cli: ['enable', 'show ip ospf neighbor', 'configure terminal', 'interface g0/2', 'no ip ospf priority', 'end', 'show ip ospf neighbor'] },
      { dev: 'R1', cli: ['show ip route', 'traceroute 172.16.0.10'] },
    ],
  },
  {
    id: 'voice-vlan',
    kind: '設定',
    level: 2,
    title: '1つのポートに IP 電話と PC をつなぐ(音声 VLAN)',
    goal: [
      '机の LAN の口は1つだけ。SW1 の <code>Fa0/1</code> に IP 電話 TEL1 をつなぎ、その電話の PC ポートに PC1 をつないである(<code>Fa0/2</code> の TEL2・PC2 も同じ)。今は電話も PC も VLAN 10 に入っている',
      'SW1 に VLAN <code>20</code>(名前 <code>VOICE</code>)を作り、<b>電話だけ</b> VLAN 20 に入れる。PC は VLAN 10 のまま',
      '音声を優先できるように、SW1 で QoS を使い、<code>Fa0/1</code> と <code>Fa0/2</code> は「<b>IP 電話がいるときだけ</b>、来た印(DSCP)を信じる」にする',
      'R1(ルーター)と、SW1 と R1 の間のトランクは設定済み。VLAN 20 の DHCP も R1 が配る',
    ],
    build(b) {
      const { sw } = b.voiceTopo();
      b.phoneSeat(sw, 'Fa0/1', 1, 560);
      b.phoneSeat(sw, 'Fa0/2', 2, 800);
    },
    checks: [
      { label: 'SW1 に VLAN 20(名前 VOICE)がある', test: (x) => x.vlanName('SW1', 20) === 'VOICE' },
      { label: 'TEL1・TEL2 が音声 VLAN 20 に入り、192.168.20.x をもらっている', test: (x) => ['TEL1', 'TEL2'].every((n) => x.phone(n).vlan === 20 && x.gotNet(n, '192.168.20.')) },
      { label: 'PC1・PC2 は VLAN 10 のまま、192.168.10.x をもらっている', test: (x) => ['Fa0/1', 'Fa0/2'].every((p) => x.access('SW1', p, 10)) && ['PC1', 'PC2'].every((n) => x.gotNet(n, '192.168.10.')) },
      { label: 'SW1 で QoS が動き、Fa0/1・Fa0/2 は IP 電話がいるときだけ DSCP を信じる', test: (x) => x.dev('SW1').mlsQos && ['Fa0/1', 'Fa0/2'].every((p) => x.port('SW1', p).qosTrust && x.port('SW1', p).qosTrustPhone) },
      { label: 'TEL1 → 内線 102(TEL2)に電話がつながる', test: (x) => x.call('TEL1', '102').good },
    ],
    hints: [
      'インターフェースの設定で <code>switchport voice vlan 20</code>。PC 用の <code>switchport access vlan 10</code> は、そのまま残します',
      '電話は、スイッチから CDP で「音声 VLAN は 20」と教わって、自分の通信に VLAN 20 のタグを付けます。確認は <code>show interfaces fa0/1 switchport</code> の Voice VLAN と、<code>show vlan brief</code>(Fa0/1 が両方の VLAN に出る)',
      'QoS は、まず設定モードで <code>mls qos</code>。インターフェースで <code>mls qos trust device cisco-phone</code>(条件)と <code>mls qos trust dscp</code>(信じるもの)の2つを入れます',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'show cdp neighbors', 'configure terminal', 'vlan 20', 'name VOICE', 'exit', 'mls qos', 'interface range fa0/1 - 2', 'switchport voice vlan 20', 'mls qos trust device cisco-phone', 'mls qos trust dscp', 'end', 'show interfaces fa0/1 switchport', 'show vlan brief', 'show mls qos interface fa0/1', 'show mac address-table'] },
    ],
  },
  {
    id: 'trouble-voice',
    kind: '故障',
    level: 3,
    title: '電話がつながらない(PC は使える席もある)',
    goal: [
      '本社の SW1 に TEL1(内線 101)と PC1、別の階の SW2 に TEL2(内線 102)と PC2 がつながっている。データは VLAN 10、音声は VLAN 20 の決まり',
      'TEL1 から TEL2 に電話がつながらない。PC1 は使えるが、PC2 も使えない',
      '電話2台が VLAN 20 の <code>192.168.20.x</code> をもらって、内線 101 から 102 に電話がつながるように直す。原因は <b>3つ</b>',
      'SW2 <code>Fa0/1</code> の<b>ポートセキュリティは、やめずに使い続ける</b>。R1 の設定は正しい',
      'ヒントになるコマンド: <code>show interfaces fa0/1 switchport</code>、<code>show cdp interface</code>、<code>show interfaces trunk</code>、<code>show port-security interface fa0/1</code>',
    ],
    build(b) {
      const { sw } = b.voiceTopo(560);
      const sw2 = b.sw('SW2', 790, 250);
      [sw, sw2].forEach((s) => b.vlan(s, 20, 'VOICE'));
      b.vlan(sw2, 10, 'DATA');
      b.link(sw, 'Fa0/7', sw2, 'Fa0/8');
      b.trunk(sw, 'Fa0/7', '10');
      b.trunk(sw2, 'Fa0/8');
      b.phoneSeat(sw, 'Fa0/1', 1, 560);
      b.phoneSeat(sw2, 'Fa0/1', 2, 790);
      b.port(sw, 'Fa0/1').voiceVlan = 20;
      b.port(sw2, 'Fa0/1').voiceVlan = 20;
      b.port(sw, 'Fa0/1').cdpOff = true;
      Object.assign(b.port(sw2, 'Fa0/1'), { modeSet: true, psec: { enabled: true, max: 1, violation: 'shutdown', sticky: false, macs: [], count: 0, last: null, blocked: [] } });
    },
    checks: [
      { label: 'TEL1 と TEL2 が、音声 VLAN 20 で 192.168.20.x をもらっている', test: (x) => ['TEL1', 'TEL2'].every((n) => x.phone(n).vlan === 20 && x.gotNet(n, '192.168.20.')) },
      { label: 'TEL1 → 内線 102 に電話がつながる', test: (x) => x.call('TEL1', '102').good },
      { label: 'PC1 → PC2 に ping が通る(どちらも VLAN 10)', test: (x) => ['PC1', 'PC2'].every((n) => x.gotNet(n, '192.168.10.')) && x.ping('PC1', 'PC2') },
      { label: 'SW2 Fa0/1 のポートセキュリティは、動いたまま(数を増やしすぎない。3 以下)', test: (x) => { const s = x.port('SW2', 'Fa0/1').psec; return Boolean(s && s.enabled) && s.max <= 3; } },
      { fault: true, label: 'SW1 Fa0/1 に no cdp enable が入っていて、TEL1 が音声 VLAN を教えてもらえず、VLAN 10 に入っていた', test: (x) => x.phone('TEL1').vlan === 20 },
      { fault: true, label: 'SW1 Fa0/7 のトランクが VLAN 10 しか通さず、SW2 側の音声 VLAN 20 が R1 に届いていなかった', test: (x) => x.allowsVlan('SW1', 'Fa0/7', 20) && x.allowsVlan('SW1', 'Fa0/7', 10) },
      { fault: true, label: 'SW2 Fa0/1 のポートセキュリティが最大 1 台で、電話と PC の2台目の MAC で err-disabled になっていた', test: (x) => x.port('SW2', 'Fa0/1').psec.max >= 2 && x.linked('SW2', 'Fa0/1') },
    ],
    hints: [
      'まず PC2 も使えない理由から。SW2 で <code>show interfaces status</code> を見ると、Fa0/1 が <code>err-disabled</code> です。電話と PC で、MAC は2つあります',
      'err-disabled は、原因を直してから <code>shutdown</code> → <code>no shutdown</code> で戻します',
      'TEL1 は IP をもらえていますが、<code>192.168.10.x</code>(PC の VLAN)です。電話は音声 VLAN の番号を、何で教わるのでしたか?',
      'TEL2 は VLAN 20 のタグを付けているのに、DHCP の返事が来ません。R1 までの道のトランクを、両側とも <code>show interfaces trunk</code> で見ます',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'show interfaces fa0/1 switchport', 'show cdp neighbors', 'show interfaces trunk', 'configure terminal', 'interface fa0/1', 'cdp enable', 'interface fa0/7', 'switchport trunk allowed vlan add 20', 'end', 'show cdp neighbors'] },
      { dev: 'SW2', cli: ['enable', 'show interfaces status', 'show port-security interface fa0/1', 'configure terminal', 'interface fa0/1', 'switchport port-security maximum 2', 'shutdown', 'no shutdown', 'end', 'show port-security interface fa0/1'] },
    ],
  },
  {
    id: 'stp-guard',
    kind: '設定',
    level: 2,
    title: '持ち込みのスイッチから STP を守る(ルートガード・BPDU ガード)',
    goal: [
      '社内の SW1・SW2・SW3 は三角形。ルートブリッジは SW1 の決まり(<code>priority 24576</code>)。別の部署の SW4 を SW3 の <code>Fa0/3</code> につないだら、SW4 がルートブリッジになってしまった',
      'SW3 の <code>Fa0/3</code> に<b>ルートガード</b>を入れて、SW4 がどんな設定でも SW1 がルートのままになるようにする',
      'PC1 のポート(SW2 <code>Fa0/1</code>)と PC2 のポート(SW3 <code>Fa0/8</code>)は、<b>PortFast</b> と <b>BPDU ガード</b>にする',
      'ルートガードを入れると、SW4 の PC3 が通信できなくなる(守りが効いた証拠)。SW4 の priority を既定(32768)に戻して、PC3 からも PC1 へ ping が通るようにする',
    ],
    build(b) {
      const { sw3 } = b.guardTopo();
      const sw4 = b.sw('SW4', 640, 440);
      b.link(sw3, 'Fa0/3', sw4, 'Fa0/1');
      b.link(b.pc('PC3', 680, 560, '192.168.1.30', '255.255.255.0'), 'NIC', sw4, 'Fa0/8');
      sw4.stp.priorities[1] = 4096;
    },
    checks: [
      { label: 'SW3 Fa0/3 にルートガードが入っている', test: (x) => x.guards('SW3', 'Fa0/3').guard === 'root' },
      { label: 'SW1 が VLAN 1 のルートブリッジ(SW2・SW3 から見ても)', test: (x) => ['SW1', 'SW2', 'SW3'].every((n) => x.stp(n, 1).rootName === 'SW1') },
      { label: 'PC1・PC2 のポートが、PortFast と BPDU ガード', test: (x) => [['SW2', 'Fa0/1'], ['SW3', 'Fa0/8']].every(([sw, p]) => x.guards(sw, p).edge && x.guards(sw, p).bpduguard) },
      { label: 'SW4 の priority が既定の 32768', test: (x) => x.stpPrio('SW4', 1) === 32768 },
      { label: 'PC1 → PC2、PC3 → PC1 に ping が通る', test: (x) => x.ping('PC1', 'PC2') && x.ping('PC3', 'PC1') },
    ],
    hints: [
      'まず SW1 で <code>show spanning-tree</code>。「This bridge is the root」が出ず、ルートは別のスイッチです。priority は小さいほど強いので、4096 の SW4 が 24576 の SW1 に勝っています',
      '守りは、ルートになってほしくないスイッチがいる側のポートに入れます。<code>interface fa0/3</code> → <code>spanning-tree guard root</code>。止まったポートは <code>show spanning-tree inconsistentports</code> で見えます',
      'PC のポートは <code>spanning-tree portfast</code> と <code>spanning-tree bpduguard enable</code>',
      'SW4 は <code>no spanning-tree vlan 1 priority</code>。ルートガードは err-disabled と違って、原因が無くなれば自動で戻ります(shutdown は要りません)',
    ],
    answer: [
      { dev: 'SW3', cli: ['enable', 'show spanning-tree', 'configure terminal', 'interface fa0/3', 'spanning-tree guard root', 'interface fa0/8', 'spanning-tree portfast', 'spanning-tree bpduguard enable', 'end', 'show spanning-tree inconsistentports', 'show spanning-tree'] },
      { dev: 'SW2', cli: ['enable', 'configure terminal', 'interface fa0/1', 'spanning-tree portfast', 'spanning-tree bpduguard enable', 'end', 'show spanning-tree interface fa0/1 detail'] },
      { dev: 'SW4', cli: ['enable', 'configure terminal', 'no spanning-tree vlan 1 priority', 'end', 'show spanning-tree'] },
    ],
  },
  {
    id: 'trouble-stp-guard',
    kind: '故障',
    level: 3,
    title: 'STP の守りを入れたら、サーバーに届かなくなった',
    goal: [
      'SW1(ルートブリッジ)・SW2・SW3 が三角形につながっている。前任者が「STP の守り」をいろいろ入れたあと、PC1 も PC2 も、SW1 のサーバー SV1 に届かなくなった',
      'PC1・PC2 から SV1 に ping が通り、どこか1つのポートがブロックされて、ループも防げている状態に直す。原因は <b>3つ</b>',
      'PC1 のポート(SW2 <code>Fa0/1</code>)と PC2 のポート(SW3 <code>Fa0/8</code>)の BPDU ガードは正しい設定。<b>消さない</b>',
      '1つ直すと、もっとひどくなることがある。あわてずに続ける',
      'ヒントになるコマンド: <code>show interfaces status</code>、<code>show spanning-tree inconsistentports</code>、<code>show running-config | section interface</code>',
    ],
    build(b) {
      const { sw1, sw2, sw3 } = b.guardTopo();
      b.link(b.server('SV1', 800, 110, '192.168.1.100', '255.255.255.0'), 'NIC', sw1, 'Fa0/8');
      b.stpPort(sw2, 'Fa0/1', { portfast: true, bpduguard: true });
      b.stpPort(sw3, 'Fa0/8', { portfast: true, bpduguard: true });
      b.stpPort(sw2, 'Fa0/8', { bpduguard: true });
      b.stpPort(sw2, 'Fa0/7', { bpdufilter: 'enable' });
      b.stpPort(sw3, 'Fa0/1', { guard: 'root' });
    },
    checks: [
      { label: 'PC1 → SV1、PC2 → SV1 に ping が通る', test: (x) => x.ping('PC1', 'SV1') && x.ping('PC2', 'SV1') },
      { label: 'SW2 と SW3 の間が、STP でブロック(Altn)されている', test: (x) => x.stpRole('SW3', 'Fa0/2', 1) === 'Altn' || x.stpRole('SW2', 'Fa0/7', 1) === 'Altn' },
      { label: 'PC1・PC2 のポートの BPDU ガードは入ったまま', test: (x) => [['SW2', 'Fa0/1'], ['SW3', 'Fa0/8']].every(([sw, p]) => x.guards(sw, p).bpduguard) },
      { fault: true, label: 'SW2 Fa0/8(SW1 へ向かう線)に BPDU ガードが入っていて、err-disabled になっていた', test: (x) => !x.guards('SW2', 'Fa0/8').bpduguard && x.linked('SW2', 'Fa0/8') },
      { fault: true, label: 'SW3 Fa0/1(ルートブリッジへ向かう線)にルートガードが入っていて、root-inconsistent で止まっていた', test: (x) => x.guards('SW3', 'Fa0/1').guard !== 'root' },
      { fault: true, label: 'SW2 Fa0/7 に BPDU フィルターが入っていて、SW3 が BPDU を受け取れず、ループに気づけなかった', test: (x) => !x.guards('SW2', 'Fa0/7').bpdufilter },
    ],
    hints: [
      'SW2 で <code>show interfaces status</code>。Fa0/8 が <code>err-disabled</code> です。先にいるのは SW1(スイッチ)なので、BPDU が来るのは当たり前のポートです',
      'SW3 で <code>show spanning-tree inconsistentports</code>。ルートガードは「ルートになってほしくないスイッチ」の側に付けるもの。ルートブリッジへ向かう側に付けると、自分で本線を切ってしまいます',
      '2つ直したらストームが起きた? 三角形なのに、どこもブロックしていません。STP は BPDU を受け取って初めてループに気づきます。BPDU を止めているポートを探します',
      'SW2 の <code>show running-config | section interface</code> で、Fa0/7 の <code>bpdufilter</code> を見つけます',
    ],
    answer: [
      { dev: 'SW2', cli: ['enable', 'show interfaces status', 'show running-config | section interface', 'configure terminal', 'interface fa0/7', 'no spanning-tree bpdufilter', 'interface fa0/8', 'no spanning-tree bpduguard', 'shutdown', 'no shutdown', 'end', 'show spanning-tree'] },
      { dev: 'SW3', cli: ['enable', 'show spanning-tree inconsistentports', 'configure terminal', 'interface fa0/1', 'no spanning-tree guard', 'end', 'show spanning-tree'] },
    ],
  },
  {
    id: 'ipv6-basic',
    kind: '設定',
    level: 2,
    title: 'IPv6 の基本(アドレスと自動設定)',
    goal: [
      'R1 で IPv6 の転送を有効にする',
      'R1 の Gi0/0 に <code>2001:db8:1::1/64</code>、Gi0/1 に <code>2001:db8:2::1/64</code> を付ける',
      'R1 の Gi0/0 と Gi0/1 のリンクローカルアドレスを、どちらも <code>fe80::1</code> にする',
      'PC1 は自動設定(SLAAC)のまま。R1 の設定ができると、アドレスとゲートウェイが自動で入る',
      'SV は手動で、アドレス <code>2001:db8:2::10</code>、プレフィックス長 <code>64</code>、デフォルトゲートウェイ <code>fe80::1</code>',
      'PC1 から SV に <code>ping 2001:db8:2::10</code> が通ることを確かめる',
    ],
    build(b) {
      const sw = b.sw('SW1', 600, 300);
      const r1 = b.router('R1', 780, 150);
      b.link(r1, 'Gi0/0', sw, 'Fa0/8');
      b.link(b.pc('PC1', 520, 460), 'NIC', sw, 'Fa0/1');
      b.link(b.server('SV', 1000, 320, '', '', '', '80'), 'NIC', r1, 'Gi0/1');
    },
    checks: [
      { label: 'R1 で IPv6 の転送が有効', test: (x) => x.dev('R1').v6.routing === true },
      { label: 'R1 Gi0/0 が 2001:db8:1::1/64', test: (x) => x.v6Has('R1', 'Gi0/0', '2001:db8:1::1', 64) },
      { label: 'R1 Gi0/1 が 2001:db8:2::1/64', test: (x) => x.v6Has('R1', 'Gi0/1', '2001:db8:2::1', 64) },
      { label: 'Gi0/0・Gi0/1 のリンクローカルが fe80::1', test: (x) => x.v6If('R1', 'Gi0/0').ll === 'fe80::1' && x.v6If('R1', 'Gi0/1').ll === 'fe80::1' },
      { label: 'PC1 が自動設定で 2001:db8:1::/64 のアドレスを持っている', test: (x) => x.dev('PC1').v6.mode === 'auto' && x.v6Info('PC1').iface.addrs.some((a) => a.ip.startsWith('2001:db8:1:')) },
      { label: 'SV が 2001:db8:2::10/64、ゲートウェイ fe80::1', test: (x) => { const i = x.v6Info('SV'); return x.dev('SV').v6.mode === 'static' && i.iface.addrs.some((a) => a.ip === '2001:db8:2::10' && a.len === 64) && i.gateway === 'fe80::1'; } },
      { label: 'PC1 → SV に IPv6 の ping が通る', test: (x) => x.ping6('PC1', '2001:db8:2::10') },
    ],
    hints: [
      'IPv6 の転送は、最初は止まっています。グローバル設定で <code>ipv6 unicast-routing</code>。これが無いと、PC に配る RA(ルーター広告)も出ません',
      '<code>interface g0/0</code> → <code>ipv6 address 2001:db8:1::1/64</code> → <code>ipv6 address fe80::1 link-local</code>。リンクローカルは、同じリンクの中だけのアドレスなので、別のインターフェースで同じ値を使えます',
      'PC1 のコマンドプロンプトで <code>ipconfig</code> を打つと、自動で付いたアドレスを見られます。SV は設定パネルの「IPv6」を「手動で設定」にします',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'ipv6 unicast-routing', 'interface g0/0', 'ipv6 address 2001:db8:1::1/64', 'ipv6 address fe80::1 link-local', 'interface g0/1', 'ipv6 address 2001:db8:2::1/64', 'ipv6 address fe80::1 link-local', 'end', 'show ipv6 interface brief'] },
      { dev: 'SV', gui: '設定パネルの IPv6 を「手動で設定」にして、2001:db8:2::10、64、ゲートウェイ fe80::1', apply: (d) => { d.v6 = { mode: 'static', ip: '2001:db8:2::10', len: 64, gateway: 'fe80::1' }; } },
    ],
  },
  {
    id: 'ipv6-static',
    kind: '設定',
    level: 2,
    title: 'IPv6 の静的ルート',
    goal: [
      'R1・R2 の IPv6 アドレスと、<code>ipv6 unicast-routing</code> は設定済み。R1 と R2 の間は <code>2001:db8:12::/64</code>',
      'R1 に、SV のネットワーク <code>2001:db8:2::/64</code> への静的ルートを書く。ネクストホップは R2 のグローバルアドレス <code>2001:db8:12::2</code>',
      'R2 に、デフォルトルート <code>::/0</code> を書く。ネクストホップは R1 の<b>リンクローカルアドレス</b> <code>fe80::1</code>(出口は Gi0/1)',
      'PC1 から SV(<code>2001:db8:2::10</code>)に ping が通ることを確かめる',
    ],
    build(b) {
      const { r1, r2 } = b.v6Topo('fe80::2');
      r1.v6.routing = true;
      r2.v6.routing = true;
    },
    checks: [
      { label: 'R1 に 2001:db8:2::/64 への静的ルート(→ 2001:db8:12::2)', test: (x) => (x.v6Route('R1', '2001:db8:2::', 64) || {}).nextHop === '2001:db8:12::2' },
      { label: 'R2 に ::/0 のデフォルトルート(→ Gi0/1 の fe80::1)', test: (x) => { const e = x.v6Route('R2', '::', 0); return Boolean(e) && e.nextHop === 'fe80::1' && e.iface.ifName === 'Gi0/1'; } },
      { label: 'PC1 → SV に IPv6 の ping が通る', test: (x) => x.ping6('PC1', '2001:db8:2::10') },
    ],
    hints: [
      '書き方は IPv4 とほぼ同じで、マスクの代わりに /長さ を付けます: <code>ipv6 route 2001:db8:2::/64 2001:db8:12::2</code>',
      'リンクローカルをネクストホップにするときは、出口のインターフェースも書きます: <code>ipv6 route ::/0 g0/1 fe80::1</code>。どのリンクにも fe80:: があるので、出口が無いと決められません',
      '<code>show ipv6 route</code> で S の行が出ているか確認します',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'ipv6 route 2001:db8:2::/64 2001:db8:12::2', 'end', 'show ipv6 route'] },
      { dev: 'R2', cli: ['enable', 'configure terminal', 'ipv6 route ::/0 g0/1 fe80::1', 'end', 'show ipv6 route'] },
    ],
  },
  {
    id: 'trouble-ipv6',
    kind: '故障',
    level: 3,
    title: 'IPv6 で PC1 から SV に通信できない',
    goal: [
      'PC1 から SV(<code>2001:db8:2::10</code>)に ping が通らない。原因を<b>3つ</b>見つけて直す',
      'アドレスの割り当て: PC1 側 <code>2001:db8:1::/64</code>、R1–R2 間 <code>2001:db8:12::/64</code>、SV 側 <code>2001:db8:2::/64</code>。インターフェースのアドレスは正しい',
      'ヒントになるコマンド: <code>show ipv6 route</code>、<code>show ipv6 interface g0/0</code>、PC の <code>tracert</code>、<code>ipconfig</code>',
    ],
    build(b) {
      const { r1, r2 } = b.v6Topo('2001:db8:2::254');
      r1.v6.routing = true;
      r1.v6.routes.push({ prefix: '2001:db8:2::', len: 64, nextHop: '2001:db8:21::2', ifName: '', dist: 1 });
      r2.v6.routes.push({ prefix: '2001:db8:1::', len: 64, nextHop: '2001:db8:12::1', ifName: '', dist: 1 });
    },
    checks: [
      { label: 'PC1 → SV に IPv6 の ping が通る', test: (x) => x.ping6('PC1', '2001:db8:2::10') },
      { fault: true, label: 'R1 の静的ルートのネクストホップが間違い(2001:db8:21::2 → 2001:db8:12::2)', test: (x) => { const e = x.v6Route('R1', '2001:db8:2::', 64); return Boolean(e) && ['2001:db8:12::2', 'fe80::2'].includes(e.nextHop); } },
      { fault: true, label: 'R2 に ipv6 unicast-routing が無く、転送していなかった', test: (x) => x.dev('R2').v6.routing === true },
      { fault: true, label: 'SV のデフォルトゲートウェイが、存在しない 2001:db8:2::254 だった', test: (x) => ['2001:db8:2::1', 'fe80::2'].includes(x.v6Info('SV').gateway) },
    ],
    hints: [
      'まず R1 で <code>show ipv6 route</code>。静的ルート(S)がテーブルに載っていなければ、ネクストホップのアドレスを見直します。間違ったルートは <code>no ipv6 route …</code> で消します',
      '次に R2。アドレスもルートもあるのに通さないときは、<code>show running-config</code> の先頭のほうに <code>ipv6 unicast-routing</code> があるか見ます',
      '最後に SV。行きは届いても、返事を出すゲートウェイが間違っていると戻れません。R2 の Gi0/0 のアドレス(<code>2001:db8:2::1</code> か <code>fe80::2</code>)にします',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'no ipv6 route 2001:db8:2::/64 2001:db8:21::2', 'ipv6 route 2001:db8:2::/64 2001:db8:12::2', 'end', 'show ipv6 route'] },
      { dev: 'R2', cli: ['enable', 'configure terminal', 'ipv6 unicast-routing', 'end'] },
      { dev: 'SV', gui: '設定パネルの IPv6 で、デフォルトゲートウェイを 2001:db8:2::1', apply: (d) => { d.v6.gateway = '2001:db8:2::1'; } },
    ],
  },
  {
    id: 'l3sw-svi',
    kind: '設定',
    level: 2,
    title: 'L3 スイッチの SVI で VLAN 間ルーティング',
    goal: [
      'MSW1 は L3 スイッチ。VLAN 10・20 とアクセスポートは設定済み(PC1 = VLAN 10、PC2 = VLAN 20)',
      'MSW1 でルーティングを有効にする(<code>ip routing</code>)',
      'VLAN ごとのゲートウェイを SVI で作る: Vlan10 = <code>192.168.10.1/24</code>、Vlan20 = <code>192.168.20.1/24</code>',
      'PC1(VLAN 10)と PC2(VLAN 20)が、ルーター無しで通信できるようにする',
    ],
    build(b) {
      const msw = b.l3sw('MSW1', 800, 200);
      b.vlan(msw, 10, 'SALES');
      b.vlan(msw, 20, 'ENG');
      b.access(msw, 'Fa0/1', 10);
      b.access(msw, 'Fa0/2', 20);
      b.link(b.pc('PC1', 660, 400, '192.168.10.11', '255.255.255.0', '192.168.10.1'), 'NIC', msw, 'Fa0/1');
      b.link(b.pc('PC2', 940, 400, '192.168.20.12', '255.255.255.0', '192.168.20.1'), 'NIC', msw, 'Fa0/2');
    },
    checks: [
      { label: 'MSW1 で ip routing が有効', test: (x) => x.routes('MSW1') },
      { label: 'Vlan10 が 192.168.10.1/24 で up', test: (x) => x.svi('MSW1', 10, '192.168.10.1', '255.255.255.0') && x.sviUp('MSW1', 10) },
      { label: 'Vlan20 が 192.168.20.1/24 で up', test: (x) => x.svi('MSW1', 20, '192.168.20.1', '255.255.255.0') && x.sviUp('MSW1', 20) },
      { label: 'PC1 → PC2 に ping が通る', test: (x) => x.ping('PC1', 'PC2') },
      { label: 'PC2 → PC1 に ping が通る', test: (x) => x.ping('PC2', 'PC1') },
    ],
    hints: [
      'SVI(Switch Virtual Interface)は VLAN の中にある仮想のポート。<code>interface vlan 10</code> → <code>ip address …</code> で作り、PC のデフォルトゲートウェイにします',
      'L3 スイッチは、最初は <code>ip routing</code> が OFF。入れないと VLAN どうしは転送されません',
      '<code>show ip interface brief</code> で Vlan10・Vlan20 が up/up か、<code>show ip route</code> で C(直接接続)が2つ出るかを確認。サブインターフェースも encapsulation も要らないのが、Router-on-a-Stick との違いです',
    ],
    answer: [
      { dev: 'MSW1', cli: ['enable', 'configure terminal', 'ip routing', 'interface vlan 10', 'ip address 192.168.10.1 255.255.255.0', 'interface vlan 20', 'ip address 192.168.20.1 255.255.255.0', 'end', 'show ip route'] },
    ],
  },
  {
    id: 'l3sw-routed-port',
    kind: '設定',
    level: 3,
    title: 'L3 スイッチをルーターにつなぐ(no switchport)',
    goal: [
      'MSW1 の VLAN 10・20 の SVI と ip routing は設定済み(PC どうしは通信できる)。R1 は IP だけ設定済み',
      'MSW1 の Fa0/8(R1 へのケーブル)を L3 のポートにして、<code>10.0.0.2/30</code> を付ける',
      'MSW1 に R1(<code>10.0.0.1</code>)へのデフォルトルートを作る',
      'R1 に、VLAN 10・20 のネットワークへ戻るルートを作る(静的ルートでも OSPF でもよい)',
      'PC1・PC2 から SV(<code>172.16.0.10</code>)に通信できるようにする',
    ],
    build(b) {
      const { msw } = b.l3Topo();
      b.vlan(msw, 10, 'SALES');
      b.vlan(msw, 20, 'ENG');
      msw.ipRouting = true;
      const r1 = b.router('R1', 960, 130);
      b.ip(r1, 'Gi0/0', '10.0.0.1', '255.255.255.252');
      b.ip(r1, 'Gi0/1', '172.16.0.1', '255.255.255.0');
      b.link(msw, 'Fa0/8', r1, 'Gi0/0');
      b.link(b.server('SV', 1090, 300, '172.16.0.10', '255.255.255.0', '172.16.0.1', '80'), 'NIC', r1, 'Gi0/1');
    },
    checks: [
      { label: 'MSW1 の Fa0/8 が L3 のポートで、10.0.0.2/30', test: (x) => x.routedPort('MSW1', 'Fa0/8', '10.0.0.2', '255.255.255.252') },
      { label: 'MSW1 に SV のネットワークへのルートがある', test: (x) => x.hasRoute('MSW1', '172.16.0.10') },
      { label: 'R1 に VLAN 10・20 のネットワークへのルートがある', test: (x) => x.hasRoute('R1', '192.168.10.11') && x.hasRoute('R1', '192.168.20.12') },
      { label: 'PC1 → SV に ping が通る', test: (x) => x.ping('PC1', 'SV') },
      { label: 'PC2 → SV に ping が通る', test: (x) => x.ping('PC2', 'SV') },
    ],
    hints: [
      'スイッチのポートは、最初は L2。<code>interface f0/8</code> で <code>no switchport</code> を先に打たないと、<code>ip address</code> はエラーになります',
      'デフォルトルートは <code>ip route 0.0.0.0 0.0.0.0 10.0.0.1</code>。<code>ip default-gateway</code> は、ip routing が有効なときは使われません',
      'R1 は 192.168.10.0/24 と 192.168.20.0/24 の場所を知らないので、<code>ip route 192.168.10.0 255.255.255.0 10.0.0.2</code> のように教えます。無いと「行きは届くのに返事が戻れない」になります',
    ],
    answer: [
      { dev: 'MSW1', cli: ['enable', 'configure terminal', 'interface f0/8', 'no switchport', 'ip address 10.0.0.2 255.255.255.252', 'exit', 'ip route 0.0.0.0 0.0.0.0 10.0.0.1', 'end', 'show ip route'] },
      { dev: 'R1', cli: ['enable', 'configure terminal', 'ip route 192.168.10.0 255.255.255.0 10.0.0.2', 'ip route 192.168.20.0 255.255.255.0 10.0.0.2', 'end', 'show ip route'] },
    ],
  },
  {
    id: 'trouble-l3sw',
    kind: '故障',
    level: 3,
    title: 'L3 スイッチを入れたのに VLAN 間で通信できない',
    goal: [
      'PC1(VLAN 10)と PC2(VLAN 20)が通信できない。原因を<b>3つ</b>見つけて直す',
      'ゲートウェイは MSW1 の SVI(Vlan10 = <code>192.168.10.1</code>、Vlan20 = <code>192.168.20.1</code>)。SVI の IP アドレスは正しい',
      'MSW1 ↔ SW1 はトランク。SW1 の設定は正しい',
      'ヒントになるコマンド: <code>show ip interface brief</code>、<code>show vlan brief</code>、<code>show ip route</code>、PC の <code>ipconfig</code>',
    ],
    build(b) {
      const { msw } = b.l3Topo('192.168.20.254');
      b.vlan(msw, 10, 'SALES');
    },
    checks: [
      { label: 'PC1 → PC2 に ping が通る', test: (x) => x.ping('PC1', 'PC2') },
      { fault: true, label: 'MSW1 に VLAN 20 が無く、Vlan20(SVI)が down だった', test: (x) => x.sviUp('MSW1', 20) },
      { fault: true, label: 'MSW1 で ip routing が無効だった', test: (x) => x.routes('MSW1') },
      { fault: true, label: 'PC2 のデフォルトゲートウェイが 192.168.20.254 だった(正しくは 192.168.20.1)', test: (x) => x.dev('PC2').gateway === '192.168.20.1' },
    ],
    hints: [
      'MSW1 で <code>show ip interface brief</code>。Vlan10 は up/up なのに Vlan20 が down なら、<code>show vlan brief</code> に VLAN 20 があるか見ます(<code>interface vlan 20</code> を作っても、VLAN そのものは作られません)',
      'SVI が両方 up でも通らないときは <code>show ip route</code>。ルーティングテーブルではなく「Default gateway is not set」と出たら、<code>ip routing</code> が入っていません',
      '最後に PC2 の <code>ipconfig</code>。デフォルトゲートウェイが SVI の IP と合っているか確認します',
    ],
    answer: [
      { dev: 'MSW1', cli: ['enable', 'configure terminal', 'vlan 20', 'name ENG', 'exit', 'ip routing', 'end', 'show ip interface brief', 'show ip route'] },
      { dev: 'PC2', gui: '設定パネルでデフォルトゲートウェイを 192.168.20.1', apply: (d) => { d.gateway = '192.168.20.1'; } },
    ],
  },
  {
    id: 'l3-etherchannel',
    kind: '設定',
    level: 3,
    title: 'L3 EtherChannel で L3 スイッチどうしを束ねる',
    goal: [
      'MSW1 と MSW2 は2本のケーブルでつながっている。SVI(Vlan10 = 192.168.10.1、Vlan20 = 192.168.20.1)と ip routing は設定済み',
      'MSW1 の Fa0/7・Fa0/8 と MSW2 の Fa0/1・Fa0/2 を LACP で束ねて、<b>L3 の</b> Port-channel 1 にする',
      'Port-channel 1 に IP を付ける: MSW1 = <code>10.0.0.1/30</code>、MSW2 = <code>10.0.0.2/30</code>',
      'お互いの VLAN へのルートを作る(OSPF でも静的ルートでもよい)',
      'PC1 から PC2 に ping が通り、ケーブルが1本切れても通信が続くようにする',
    ],
    build(b) {
      b.l3Pair();
    },
    checks: [
      { label: 'MSW1 の Port-channel 1 が L3 で、2本とも束ねている(RU / P)', test: (x) => x.po('MSW1', 1).routed === true && x.bundled('MSW1', 1, 2) },
      { label: 'MSW2 の Port-channel 1 が L3 で、2本とも束ねている(RU / P)', test: (x) => x.po('MSW2', 1).routed === true && x.bundled('MSW2', 1, 2) },
      { label: 'プロトコルが LACP', test: (x) => x.ec('MSW1', 1).protocol === 'LACP' && x.ec('MSW2', 1).protocol === 'LACP' },
      { label: 'Port-channel 1 の IP が 10.0.0.1/30(MSW1)と 10.0.0.2/30(MSW2)', test: (x) => x.poIp('MSW1', 1, '10.0.0.1', '255.255.255.252') && x.poIp('MSW2', 1, '10.0.0.2', '255.255.255.252') },
      { label: 'お互いの VLAN へのルートがある', test: (x) => x.hasRoute('MSW1', '192.168.20.12') && x.hasRoute('MSW2', '192.168.10.11') },
      { label: 'PC1 → PC2 に ping が通る', test: (x) => x.ping('PC1', 'PC2') },
      { label: 'MSW1 の Fa0/7 が切れても、PC1 → PC2 に ping が通る', test: (x) => x.pingIf((d) => { d('MSW1').ports.find((p) => p.name === 'Fa0/7').shutdown = true; }, 'PC1', 'PC2') },
    ],
    hints: [
      '順番が大事: <code>interface range f0/7 - 8</code> → <code>no switchport</code>(先に L3 にする)→ <code>channel-group 1 mode active</code>。L3 のポートから作ると、Port-channel も L3 になります',
      'IP アドレスは物理ポートではなく <code>interface port-channel 1</code> に付けます。<code>show etherchannel summary</code> で <code>Po1(RU)</code> なら L3 で使えている、<code>Po1(SU)</code> なら L2 のまま',
      'OSPF なら両方で <code>router ospf 1</code> → <code>network 10.0.0.0 0.0.0.3 area 0</code> と、自分の VLAN の network。2本を1つの口として見るので、ネイバーは1つだけです',
    ],
    answer: [
      { dev: 'MSW1', cli: ['enable', 'configure terminal', 'interface range f0/7 - 8', 'no switchport', 'channel-group 1 mode active', 'interface port-channel 1', 'ip address 10.0.0.1 255.255.255.252', 'router ospf 1', 'network 10.0.0.0 0.0.0.3 area 0', 'network 192.168.10.0 0.0.0.255 area 0', 'end'] },
      { dev: 'MSW2', cli: ['enable', 'configure terminal', 'interface range f0/1 - 2', 'no switchport', 'channel-group 1 mode passive', 'interface port-channel 1', 'ip address 10.0.0.2 255.255.255.252', 'router ospf 1', 'network 10.0.0.0 0.0.0.3 area 0', 'network 192.168.20.0 0.0.0.255 area 0', 'end', 'show etherchannel summary', 'show ip ospf neighbor', 'show ip route'] },
    ],
  },
  {
    id: 'trouble-l3-etherchannel',
    kind: '故障',
    level: 3,
    title: 'L3 EtherChannel の先に通信できない',
    goal: [
      'MSW1 の Fa0/7・Fa0/8 と MSW2 の Fa0/1・Fa0/2 を L3 の Port-channel 1 で束ねて、OSPF で経路を交換しているはずが、PC1 から PC2 に ping が通らない',
      '束ねるはずの2本のうち1本も、うまく入っていない。原因を<b>3つ</b>見つけて直す',
      'Port-channel 1 の IP は MSW1 = <code>10.0.0.1/30</code>、MSW2 = <code>10.0.0.2/30</code> にする約束。MSW1 の IP は正しい',
      'ヒントになるコマンド: <code>show etherchannel summary</code>、<code>show ip ospf neighbor</code>、<code>show ip protocols</code>、<code>show running-config</code>',
    ],
    build(b) {
      const { m1, m2 } = b.l3Pair();
      b.poL3(m1, ['Fa0/7', 'Fa0/8'], 1, 'active', '10.0.0.1', '255.255.255.252');
      b.poL3(m2, ['Fa0/1', 'Fa0/2'], 1, 'passive', '10.0.0.2', '255.255.255.0');
      delete b.port(m2, 'Fa0/2').routed;
      b.ospf(m1, { networks: [b.net('10.0.0.0', '0.0.0.3', '0'), b.net('192.168.10.0', '0.0.0.255', '0')], passive: ['Vlan10', 'Po1'] });
      b.ospf(m2, { networks: [b.net('10.0.0.0', '0.0.0.3', '0'), b.net('192.168.20.0', '0.0.0.255', '0')], passive: ['Vlan20'] });
    },
    checks: [
      { label: 'PC1 → PC2 に ping が通る', test: (x) => x.ping('PC1', 'PC2') },
      { fault: true, label: 'MSW2 の Fa0/2 だけ L2(switchport)のままで、束に入れず suspended だった', test: (x) => x.bundled('MSW2', 1, 2) && x.po('MSW2', 1).routed === true },
      { fault: true, label: 'MSW2 の Port-channel 1 のマスクが /24 だった(正しくは /30)', test: (x) => x.poIp('MSW2', 1, '10.0.0.2', '255.255.255.252') },
      { fault: true, label: 'MSW1 の Port-channel 1 が passive-interface で、OSPF の Hello を送っていなかった', test: (x) => !x.dev('MSW1').ospf.passive.includes('Po1') && x.nbrs('MSW1') === 1 },
    ],
    hints: [
      'まず両方で <code>show etherchannel summary</code>。(s) は suspended = Port-channel と設定が違う印。MSW2 の <code>show running-config</code> で、Fa0/1 と Fa0/2 の <code>no switchport</code> を見比べます',
      '次に OSPF。<code>show ip ospf neighbor</code> が空なら、Hello が出ていないか、条件が合っていません。MSW1 の <code>show ip protocols</code> の Passive Interface に、あってはいけないものがあります',
      'Hello が届いても、サブネットマスクが両端で違うとネイバーになりません。<code>show interfaces port-channel 1</code> の /長さ を見比べます',
    ],
    answer: [
      { dev: 'MSW2', cli: ['enable', 'configure terminal', 'interface f0/2', 'no switchport', 'interface port-channel 1', 'ip address 10.0.0.2 255.255.255.252', 'end', 'show etherchannel summary'] },
      { dev: 'MSW1', cli: ['enable', 'configure terminal', 'router ospf 1', 'no passive-interface port-channel 1', 'end', 'show ip ospf neighbor', 'show ip route'] },
    ],
  },
  {
    id: 'etherchannel-lb',
    kind: '設定',
    level: 3,
    title: 'EtherChannel の負荷分散を変えて、2本とも使う',
    goal: [
      'PC1・PC2(VLAN 10)は、R1 を通ってサーバー SV1・SV2(VLAN 20)と通信する。SW1 と SW2 は2本を束ねてある(設定済み)',
      'ところが SW1 からサーバーへ向かう通信は、全部同じ1本に集まっている。方式が既定の <code>src-mac</code> で、送信元 MAC がどれも R1 のものになるため',
      'SW1 と SW2 の両方で、負荷分散の方式を<b>送信元と宛先の IP</b>で決めるものに変える',
      'PC とサーバーの通信が、行きも帰りも2本に分かれるようにする',
    ],
    build(b) {
      b.lbTopo();
    },
    checks: [
      { label: 'SW1 の方式が src-dst-ip', test: (x) => x.lbMethod('SW1') === 'src-dst-ip' },
      { label: 'SW2 の方式が src-dst-ip', test: (x) => x.lbMethod('SW2') === 'src-dst-ip' },
      { label: 'SW1 → SW2 の通信が2本に分かれている', test: (x) => x.lbPorts('SW1', 1).length === 2 },
      { label: 'SW2 → SW1 の通信が2本に分かれている', test: (x) => x.lbPorts('SW2', 1).length === 2 },
      { label: 'PC1・PC2 → SV1・SV2 に ping が通る', test: (x) => ['PC1', 'PC2'].every((p) => ['SV1', 'SV2'].every((s) => x.ping(p, s))) },
    ],
    hints: [
      'まず SW1 をクリックして「EtherChannel の負荷分散」→「通信ごとの行き先を表示」。サーバーへ向かう通信が1本に集まっているのが見えます',
      'ルーターを通ると、MAC アドレスはルーターのものに付け替わりますが、IP アドレスは PC とサーバーのままです。だから IP で決めると分かれます',
      '設定モード(どの interface にも入らない)で <code>port-channel load-balance src-dst-ip</code>。どの線を通るかは <code>test etherchannel load-balance interface port-channel 1 ip 192.168.10.11 192.168.20.21</code> で調べられます',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'show etherchannel load-balance', 'configure terminal', 'port-channel load-balance src-dst-ip', 'end', 'test etherchannel load-balance interface port-channel 1 ip 192.168.10.11 192.168.20.21', 'test etherchannel load-balance interface port-channel 1 ip 192.168.10.11 192.168.20.22'] },
      { dev: 'SW2', cli: ['enable', 'configure terminal', 'port-channel load-balance src-dst-ip', 'end', 'show etherchannel port-channel'] },
    ],
  },
  {
    id: 'trouble-etherchannel-lb',
    kind: '故障',
    level: 3,
    title: '線を2本に増やしたのに速くならない',
    goal: [
      'SW1 と SW2 の間を2本に増やしたが、「PC とサーバーの通信が前と同じ速さのまま」と言われた。ping は通っている',
      '調べると、どの通信も同じ1本を通っている。原因を<b>3つ</b>見つけて直す',
      'PC1・PC2(VLAN 10)と SV1・SV2(VLAN 20)の間は R1 がつないでいる',
      'ヒントになるコマンド: <code>show etherchannel summary</code>、<code>show etherchannel load-balance</code>、<code>show running-config</code>',
    ],
    build(b) {
      const { sw1, sw2 } = b.lbTopo();
      delete b.port(sw1, 'Fa0/8').channel;
      sw2.ecLb = 'dst-mac';
    },
    checks: [
      { label: 'PC1・PC2 → SV1・SV2 に ping が通る', test: (x) => ['PC1', 'PC2'].every((p) => ['SV1', 'SV2'].every((s) => x.ping(p, s))) },
      { fault: true, label: 'SW1 の Fa0/8 が channel-group に入っておらず、1本しか束ねていなかった', test: (x) => x.bundled('SW1', 1, 2) && x.bundled('SW2', 1, 2) },
      { fault: true, label: 'SW1 が src-mac。R1 を通った通信は、送信元 MAC が全部 R1 なので1本に集まっていた', test: (x) => x.lbPorts('SW1', 1).length === 2 },
      { fault: true, label: 'SW2 が dst-mac。戻りの通信は、宛先 MAC が全部 R1 なので1本に集まっていた', test: (x) => x.lbPorts('SW2', 1).length === 2 },
    ],
    hints: [
      'まず <code>show etherchannel summary</code>。SW1 のメンバーが1本しか無く、SW2 側では片方が (I)(単独)になっています',
      '2本そろっても、方式しだいで1本に集まります。スイッチをクリックして「通信ごとの行き先を表示」を押すと、線ごとの件数が図に出ます',
      'ルーターをはさむと、SW1 から出るフレームの送信元 MAC も、SW2 から出るフレームの宛先 MAC も R1 だけ。PC とサーバーで変わるのは IP です。<code>port-channel load-balance src-dst-ip</code>',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'interface f0/8', 'channel-group 1 mode active', 'exit', 'port-channel load-balance src-dst-ip', 'end', 'show etherchannel summary'] },
      { dev: 'SW2', cli: ['enable', 'configure terminal', 'port-channel load-balance src-dst-ip', 'end', 'show etherchannel load-balance'] },
    ],
  },
  {
    id: 'dot1x',
    kind: '設定',
    level: 3,
    title: '802.1X(つないだ人を確かめてから通す)',
    goal: [
      '社員の PC1 は、ユーザー名とパスワードを確かめてから通す。来客の PC2(802.1X を使えない)は、社内とは別の VLAN 99 にだけ入れる',
      'RADIUS サーバー <code>SV</code>(192.168.1.100)は設定済み: UDP <code>1812</code> で待ち受け、SW1(192.168.1.2)の共有キーは <code>sample-key1</code>。PC1 の 802.1X も設定済み',
      'SW1: AAA を有効にして、802.1X の確認を RADIUS にまかせる。RADIUS サーバーは名前 <code>RAD1</code> で登録',
      'SW1 の Fa0/1・Fa0/2: 認証できたら開けるポートにする。Fa0/2 は、答えない機器をゲスト VLAN <code>99</code>(作成済み)に入れる',
      '確認は <code>show authentication sessions</code>。シミュレーションを ON にして PC1 で <code>netsh lan reconnect</code> を打つと、やりとりを1段ずつ見られる',
    ],
    build(b) {
      const sw = b.sw('SW1', 590, 180);
      b.mgmt(sw, '192.168.1.2');
      b.vlan(sw, 99, 'GUEST');
      b.access(sw, 'Fa0/7', 99);
      const pc1 = b.pc('PC1', 420, 400, '192.168.1.11', '255.255.255.0');
      b.supplicant(pc1, 'staff1', 'sample-pass1');
      const sv = b.server('SV', 810, 400, '192.168.1.100', '255.255.255.0', '', '80');
      b.radius(sv, [['192.168.1.2', 'sample-key1']], [['staff1', 'sample-pass1']]);
      b.link(pc1, 'NIC', sw, 'Fa0/1');
      b.link(b.pc('PC2', 550, 400, '192.168.99.12', '255.255.255.0'), 'NIC', sw, 'Fa0/2');
      b.link(b.server('GUEST-SV', 680, 400, '192.168.99.100', '255.255.255.0', '', '80'), 'NIC', sw, 'Fa0/7');
      b.link(sv, 'NIC', sw, 'Fa0/8');
    },
    checks: [
      { label: 'SW1 で 802.1X が動いている(dot1x system-auth-control)', test: (x) => x.dev('SW1').dot1x.enabled },
      { label: 'SW1 が RADIUS サーバーに確認できる(staff1 が通る)', test: (x) => x.radius('SW1', 'staff1', 'sample-pass1') },
      { label: 'Fa0/1・Fa0/2 が、認証できたら開けるポート(auto)', test: (x) => x.dot1x('SW1', 'Fa0/1') && x.dot1x('SW1', 'Fa0/2') },
      { label: 'PC1 が staff1 として認証されて、SV と通信できる', test: (x) => x.dot1xBy('SW1', 'Fa0/1') === 'server' && x.ping('PC1', 'SV') },
      { label: 'パスワードが違う人は、Fa0/1 につないでも通れない', test: (x) => x.dot1xBy('SW1', 'Fa0/1') === 'server' && !x.pingIf((d) => { d('PC1').dot1x.password = 'wrong'; }, 'PC1', 'SV') },
      { label: 'PC2 はゲスト VLAN 99 に入って、GUEST-SV と通信できる', test: (x) => x.dot1xBy('SW1', 'Fa0/2') === 'guest' && x.ping('PC2', 'GUEST-SV') },
    ],
    hints: [
      '順番は、AAA(<code>aaa new-model</code>)→ RADIUS サーバー → ポート → 最後に <code>dot1x system-auth-control</code>。最後のを忘れると、認証なしで全部通ります',
      '<code>radius server RAD1</code> に入って <code>address ipv4 192.168.1.100 auth-port 1812 acct-port 1813</code> と <code>key sample-key1</code>。auth-port を書かないと 1645 番に送ってしまい、返事が来ません',
      'ポートは <code>switchport mode access</code> → <code>authentication port-control auto</code> → <code>dot1x pae authenticator</code>。ゲスト VLAN は <code>authentication event no-response action authorize vlan 99</code>',
      'SV をつないだ Fa0/8 には 802.1X を入れません。確認役までの道が閉じて、だれも認証できなくなります',
    ],
    answer: [
      { dev: 'SW1', cli: [
        'enable', 'configure terminal', 'aaa new-model', 'aaa authentication dot1x default group radius',
        'radius server RAD1', 'address ipv4 192.168.1.100 auth-port 1812 acct-port 1813', 'key sample-key1', 'exit',
        'interface f0/1', 'switchport mode access', 'authentication port-control auto', 'dot1x pae authenticator',
        'interface f0/2', 'switchport mode access', 'authentication event no-response action authorize vlan 99', 'authentication port-control auto', 'dot1x pae authenticator', 'exit',
        'dot1x system-auth-control', 'end', 'show authentication sessions',
      ] },
    ],
  },
  {
    id: 'trouble-dot1x',
    kind: '故障',
    level: 3,
    title: '802.1X を入れたら、社員の PC がつながらない',
    goal: [
      'SW1 に 802.1X を入れたら、PC1(staff1)も PC2(staff2)もつながらなくなった。<b>802.1X は有効なまま</b>、2台とも SV と通信できるようにする',
      'RADIUS サーバー <code>SV</code> の登録は正しい(変えない)。共有キーは <code>sample-key1</code>、ユーザーは staff1 / <code>sample-pass1</code> と staff2 / <code>sample-pass2</code>',
      'ヒントになるコマンド: <code>show authentication sessions</code>、<code>test aaa group radius staff1 sample-pass1 new-code</code>、<code>show running-config</code>',
    ],
    build(b) {
      const sw = b.sw('SW1', 590, 180);
      b.mgmt(sw, '192.168.1.2');
      Object.assign(sw.dot1x, { aaa: true, method: true, enabled: true, servers: [{ name: 'RAD1', ip: '192.168.1.100', authPort: 1812, acctPort: 1813, key: 'sample-key2' }] });
      ['Fa0/1', 'Fa0/2'].forEach((p) => Object.assign(b.port(sw, p), { modeSet: true, dot1x: Object.assign(window.NetLogic.newDot1xPort(), { control: 'auto', pae: true }) }));
      const pc1 = b.pc('PC1', 420, 400, '192.168.1.11', '255.255.255.0');
      const pc2 = b.pc('PC2', 590, 400, '192.168.1.12', '255.255.255.0');
      b.supplicant(pc1, 'staff1', 'sample-pass1');
      b.supplicant(pc2, 'staff2', 'sample-pass1');
      const sv = b.server('SV', 770, 400, '192.168.1.100', '255.255.255.0', '', '80');
      b.radius(sv, [['192.168.1.2', 'sample-key1']], [['staff1', 'sample-pass1'], ['staff2', 'sample-pass2']]);
      b.link(pc1, 'NIC', sw, 'Fa0/1');
      b.link(pc2, 'NIC', sw, 'Fa0/2');
      b.link(sv, 'NIC', sw, 'Fa0/8');
    },
    checks: [
      { label: 'PC1 → SV に ping が通る', test: (x) => x.ping('PC1', 'SV') },
      { label: 'PC2 → SV に ping が通る', test: (x) => x.ping('PC2', 'SV') },
      { label: 'Fa0/1・Fa0/2 の 802.1X は有効なまま', test: (x) => x.dev('SW1').dot1x.enabled && x.dot1x('SW1', 'Fa0/1') && x.dot1x('SW1', 'Fa0/2') },
      { label: 'SV の RADIUS の登録は変えていない', test: (x) => x.radiusConf('SV') === '192.168.1.2/sample-key1 staff1/sample-pass1 staff2/sample-pass2' },
      { fault: true, label: 'SW1 の共有キーが SV と違っていた', test: (x) => x.dev('SW1').dot1x.servers.some((s) => s.ip === '192.168.1.100' && s.key === 'sample-key1') },
      { fault: true, label: 'PC2 のパスワードが違っていた', test: (x) => x.dev('PC2').dot1x.user === 'staff2' && x.dev('PC2').dot1x.password === 'sample-pass2' },
    ],
    hints: [
      '失敗には2種類あります。「RADIUS から返事が無い」ならスイッチとサーバーの間、「断られた(User rejected)」なら PC の名前かパスワードの問題です',
      '<code>test aaa group radius staff1 sample-pass1 new-code</code> が <code>No authoritative response</code> なら、返事が来ていません。ping は通るのに返事が無いときは、共有キー・ポート番号・サーバー側のクライアント登録を見くらべます',
      '<code>radius server RAD1</code> → <code>key sample-key1</code> で直すと、PC1 は通ります。PC2 はまだ断られるので、PC2 の設定パネルの「802.1X 認証」でパスワードを直します',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'test aaa group radius staff1 sample-pass1 new-code', 'configure terminal', 'radius server RAD1', 'key sample-key1', 'end', 'show authentication sessions'] },
      { dev: 'PC2', gui: '設定パネルの「802.1X 認証」でパスワードを sample-pass2 に直す', apply: (d) => { d.dot1x.password = 'sample-pass2'; } },
    ],
  },
  {
    id: 'dhcp-snooping',
    kind: '設定',
    level: 3,
    title: 'DHCP スヌーピング(偽の DHCP サーバーを使わせない)',
    goal: [
      '正しい DHCP サーバーは R1(<code>192.168.1.0/24</code>)。だれかが SW1 の Fa0/3 に家庭用ルーター(ROGUE)をつないだ。R1 より近くて返事が先に届くので、PC1・PC2 が <code>192.168.66.x</code> をもらってしまい、SV に届かない',
      'ROGUE は<b>つないだまま・設定も変えず</b>に、SW1 の DHCP スヌーピング(VLAN <code>1</code>)で防ぐ。信頼するのは、SW2・R1 の側の Fa0/8 だけ(SW2 は設定しない)',
      'R1 は、スイッチが付ける「オプション82」付きの Discover を受け取らない。SW1 で付けないようにする',
      '確認は <code>show ip dhcp snooping binding</code>。シミュレーションを ON にして PC1 で <code>ipconfig /renew</code> を打つと、Discover がどこへ流れるか見られる',
    ],
    build(b) {
      const { sw } = b.snoopTopo();
      const rogue = b.router('ROGUE', 740, 420);
      b.ip(rogue, 'Gi0/0', '192.168.66.1', '255.255.255.0');
      b.pool(rogue, 'HOME', '192.168.66.0', '255.255.255.0', '192.168.66.1', '192.168.66.1');
      b.link(rogue, 'Gi0/0', sw, 'Fa0/3');
      b.link(b.dhcpPc('PC1', 440, 420), 'NIC', sw, 'Fa0/1');
      b.link(b.dhcpPc('PC2', 580, 420), 'NIC', sw, 'Fa0/2');
    },
    checks: [
      { label: 'SW1 の VLAN 1 で DHCP スヌーピングが動いている', test: (x) => x.snooping('SW1', 1) },
      { label: '信頼ポートは Fa0/8 だけ', test: (x) => x.trusted('SW1') === 'Fa0/8' },
      { label: 'ROGUE はつながったまま、DHCP サーバーとして動いている', test: (x) => x.linked('ROGUE', 'Gi0/0') && !x.dev('ROGUE').dhcp.disabled && Boolean(x.dhcpPool('ROGUE', '192.168.66.0')) },
      { label: 'PC1・PC2 が R1 から 192.168.1.x をもらう', test: (x) => ['PC1', 'PC2'].every((n) => x.dhcpGot(n, '192.168.1.0', '255.255.255.0')) },
      { label: 'PC1 → SV に ping が通る', test: (x) => x.ping('PC1', 'SV') },
    ],
    hints: [
      '全体の <code>ip dhcp snooping</code> と、VLAN の <code>ip dhcp snooping vlan 1</code>。両方そろって初めて動きます',
      '最初は全ポートが「信頼しない」。R1 の側の <code>interface f0/8</code> に <code>ip dhcp snooping trust</code> を入れないと、正しいサーバーにも届きません',
      'ここまでで PC が 169.254.x.x になったら、R1 がオプション82付きの Discover を捨てています。<code>no ip dhcp snooping information option</code>(または R1 で <code>ip dhcp relay information trust-all</code>)',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'ip dhcp snooping vlan 1', 'no ip dhcp snooping information option', 'interface f0/8', 'ip dhcp snooping trust', 'exit', 'ip dhcp snooping', 'end', 'show ip dhcp snooping', 'show ip dhcp snooping binding'] },
    ],
  },
  {
    id: 'trouble-dhcp-snooping',
    kind: '故障',
    level: 3,
    title: 'DHCP スヌーピングを入れたら、だれもアドレスをもらえない',
    goal: [
      'SW1・SW2 に DHCP スヌーピングを入れたら、PC1(SW1)も PC2(SW2)も <code>169.254.x.x</code> になった。DHCP サーバーは R1',
      '原因は <b>2つ</b>。<b>スヌーピングは2台とも動かしたまま</b>、PC1・PC2 が R1 からアドレスをもらい、SV に ping が通るようにする',
      'ヒントになるコマンド: PC で <code>ipconfig /renew</code>、SW1・SW2 で <code>show ip dhcp snooping</code>、<code>show running-config</code>',
    ],
    build(b) {
      const { sw, sw2 } = b.snoopTopo();
      [sw, sw2].forEach((s) => Object.assign(s.snoop, { enabled: true, vlans: '1' }));
      b.port(sw, 'Fa0/7').snoop = { trust: true, rate: null };
      b.port(sw2, 'Fa0/8').snoop = { trust: true, rate: null };
      b.link(b.dhcpPc('PC1', 480, 420), 'NIC', sw, 'Fa0/1');
      b.link(b.dhcpPc('PC2', 700, 420), 'NIC', sw2, 'Fa0/2');
    },
    checks: [
      { label: 'PC1・PC2 が R1 から 192.168.1.x をもらう', test: (x) => ['PC1', 'PC2'].every((n) => x.dhcpGot(n, '192.168.1.0', '255.255.255.0')) },
      { label: 'PC1 → SV、PC2 → SV に ping が通る', test: (x) => x.ping('PC1', 'SV') && x.ping('PC2', 'SV') },
      { label: 'スヌーピングは SW1・SW2 とも動いたまま(PC のポートは信頼しない)', test: (x) => x.snooping('SW1', 1) && x.snooping('SW2', 1) && !x.trusted('SW1').includes('Fa0/1') && !x.trusted('SW2').includes('Fa0/2') },
      { fault: true, label: 'SW1 の信頼ポートが Fa0/7 で、R1 の側(Fa0/8)ではなかった', test: (x) => x.trusted('SW1') === 'Fa0/8' },
      { fault: true, label: 'オプション82付きの Discover が、SW2(信頼しないポート)と R1 で捨てられていた', test: (x) => ['PC1', 'PC2'].every((n) => x.dhcpGot(n, '192.168.1.0', '255.255.255.0')) },
    ],
    hints: [
      'PC1 で <code>ipconfig /renew</code>。下のログに、Discover がどのスイッチのどのポートで止まったかが出ます',
      '信頼ポートは「DHCP サーバーに向かう側」です。SW1 から見て R1 はどのポートの先? <code>show ip dhcp snooping</code> の Interface の欄と見くらべます',
      '信頼ポートを直しても PC がもらえないときはオプション82。R1 は、オプション82付きで giaddr が 0 の Discover を捨てます。SW1・SW2 の両方で <code>no ip dhcp snooping information option</code>',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'no ip dhcp snooping information option', 'interface f0/7', 'no ip dhcp snooping trust', 'interface f0/8', 'ip dhcp snooping trust', 'end'] },
      { dev: 'SW2', cli: ['enable', 'configure terminal', 'no ip dhcp snooping information option', 'end', 'show ip dhcp snooping binding'] },
    ],
  },
  {
    id: 'ip-source-guard',
    kind: '設定',
    level: 3,
    title: 'IP ソースガードで、勝手な固定 IP を使わせない',
    goal: [
      '<code>192.168.1.50</code> は管理者用に空けてある IP。R1 の ACL は、この IP からだけ SV の TCP/22 を通す。ところが、GUEST が勝手に <code>192.168.1.50</code> を付けて、ACL をすり抜けている(GUEST で <code>Test-NetConnection 10.0.0.10 -Port 22</code> を試そう)',
      'GUEST は<b>つないだまま・設定も変えず</b>に、SW1 の IP ソースガードで止める。検査するのは、機器をつなぐ <code>Fa0/1</code>・<code>Fa0/2</code>・<code>Fa0/3</code>・<code>Fa0/5</code>。DHCP スヌーピングは設定済み(SW2 は設定しない)',
      'PRT(プリンター、<code>Fa0/3</code>)は固定 IP <code>192.168.1.5</code> なので、DHCP の表に載らない。<code>ip source binding</code> で組を手書きして、PC1 から使えるようにする',
      '確認は <code>show ip verify source</code>。シミュレーションを ON にして GUEST から ping すると、ARP は通るのに、そのあとのパケットが捨てられるのが見られる',
    ],
    build(b) {
      const { sw, r1 } = b.snoopTopo();
      b.snoopOn(sw, 'Fa0/8');
      state.devices.find((d) => d.name === 'SV').openPorts = '22,53,80';
      b.acl(r1, '100', 'extended', ['permit tcp host 192.168.1.50 host 10.0.0.10 eq 22', 'deny tcp any host 10.0.0.10 eq 22', 'permit ip any any']);
      b.port(r1, 'Gi0/0').aclIn = '100';
      b.link(b.dhcpPc('PC1', 430, 420), 'NIC', sw, 'Fa0/1');
      b.link(b.dhcpPc('PC2', 550, 420), 'NIC', sw, 'Fa0/2');
      b.printer(670, 420, sw, 'Fa0/3');
      b.link(b.pc('GUEST', 790, 420, '192.168.1.50', '255.255.255.0', '192.168.1.1'), 'NIC', sw, 'Fa0/5');
    },
    checks: [
      { label: 'SW1 の Fa0/1・2・3・5 で IP ソースガードが動いている', test: (x) => ['Fa0/1', 'Fa0/2', 'Fa0/3', 'Fa0/5'].every((p) => x.sourceGuard('SW1', p)) },
      { label: 'GUEST はつながったまま、192.168.1.50 を名乗っている', test: (x) => x.linked('GUEST', 'NIC') && x.dev('GUEST').ports[0].ip === '192.168.1.50' },
      { label: 'GUEST から SV には、ping も TCP/22 も届かない', test: (x) => !x.ping('GUEST', 'SV') && !x.tcp('GUEST', '10.0.0.10', 22) },
      { label: 'PC1・PC2 → SV に ping が通る', test: (x) => x.ping('PC1', 'SV') && x.ping('PC2', 'SV') },
      { label: 'PC1 → PRT に ping が通る(手書きの組で許可)', test: (x) => x.sourceBound('SW1', '192.168.1.5', 'Fa0/3') && x.ping('PC1', 'PRT') },
    ],
    hints: [
      '<code>interface range f0/1 - 3 , f0/5</code> に入って <code>ip verify source</code>。R1 の側の Fa0/8 には入れません(R1 は、ほかのネットワークの IP も運んでくるため)',
      'PC1・PC2 は DHCP の表に載っているので、そのまま通ります。止まるのは固定 IP の GUEST と PRT。<code>show ip verify source</code> で <code>deny-all</code> になっているポートがそうです',
      'PRT の MAC は、PRT の <code>ipconfig /all</code> で分かります。組は <code>ip source binding 0000.5e00.5305 vlan 1 192.168.1.5 interface f0/3</code>(MAC・VLAN・IP・ポートの順)',
    ],
    answer: [
      { dev: 'GUEST', cli: ['Test-NetConnection 10.0.0.10 -Port 22'] },
      { dev: 'SW1', cli: ['enable', 'show ip dhcp snooping binding', 'configure terminal', 'ip source binding 0000.5e00.5305 vlan 1 192.168.1.5 interface f0/3', 'interface range f0/1 - 3 , f0/5', 'ip verify source', 'end', 'show ip verify source', 'show ip source binding'] },
      { dev: 'GUEST', cli: ['Test-NetConnection 10.0.0.10 -Port 22'] },
    ],
  },
  {
    id: 'trouble-ip-source-guard',
    kind: '故障',
    level: 3,
    title: 'IP ソースガードを入れたら、プリンターだけ使えない',
    goal: [
      'SW1・SW2 に IP ソースガードを入れたら、PRT(固定 IP のプリンター <code>192.168.1.5</code>、SW1 の Fa0/5)が使えなくなった。PC1(SW1)からも PC2(SW2)からも ping が通らない。PC どうしや SV へは通る',
      '原因は <b>2つ</b>。<b>PC と PRT のポートの検査は動かしたまま</b>、PC1・PC2・SV から PRT に ping が通るようにする',
      'ヒントになるコマンド: SW1・SW2 で <code>show ip verify source</code>、<code>show ip source binding</code>',
    ],
    build(b) {
      const { sw, sw2 } = b.snoopTopo();
      [sw, sw2].forEach((s) => b.snoopOn(s, 'Fa0/8'));
      [[sw, 'Fa0/1'], [sw, 'Fa0/5'], [sw2, 'Fa0/1'], [sw2, 'Fa0/2']].forEach(([s, p]) => { b.port(s, p).ipsg = { mac: false }; });
      sw.ipBindings.push({ mac: '00:00:5e:00:53:05', vlan: 1, ip: '192.168.1.5', port: b.port(sw, 'Fa0/6').id });
      b.link(b.dhcpPc('PC1', 430, 420), 'NIC', sw, 'Fa0/1');
      b.printer(570, 420, sw, 'Fa0/5');
      b.link(b.dhcpPc('PC2', 720, 420), 'NIC', sw2, 'Fa0/2');
    },
    checks: [
      { label: 'PC1 → PRT に ping が通る', test: (x) => x.ping('PC1', 'PRT') },
      { label: 'PC2 → PRT、SV → PRT に ping が通る', test: (x) => x.ping('PC2', 'PRT') && x.ping('SV', 'PRT') },
      { label: '検査は動いたまま(SW1 の Fa0/1・Fa0/5、SW2 の Fa0/2)、PC1・PC2 → SV も通る', test: (x) => x.sourceGuard('SW1', 'Fa0/1') && x.sourceGuard('SW1', 'Fa0/5') && x.sourceGuard('SW2', 'Fa0/2') && x.ping('PC1', 'SV') && x.ping('PC2', 'SV') },
      { fault: true, label: 'SW1 の PRT の組が、Fa0/5 ではなく Fa0/6 で登録されていた', test: (x) => x.sourceBound('SW1', '192.168.1.5', 'Fa0/5') },
      { fault: true, label: 'SW2 の SW1 につながるポート(Fa0/1)でも検査していて、表に無い PRT を捨てていた', test: (x) => !x.sourceGuard('SW2', 'Fa0/1') || x.sourceBound('SW2', '192.168.1.5', 'Fa0/1') },
    ],
    hints: [
      'PC1 から PRT に ping すると、下のログに「どのスイッチの、どのポートで捨てたか」が出ます。行きは届いていて、捨てられているのは PRT の<b>返事</b>です',
      'SW1 の <code>show ip verify source</code> で、Fa0/5 が <code>deny-all</code>。<code>show ip source binding</code> の PRT の行の Interface と、実際につながっているポートを見くらべます',
      'SW1 を直すと PC1 からは通るのに、PC2 と SV からはまだだめ。IP ソースガードは「機器を直接つなぐポート」に入れるものです。スイッチどうしをつなぐ SW2 の Fa0/1 は <code>no ip verify source</code>',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'show ip verify source', 'show ip source binding', 'configure terminal', 'no ip source binding 0000.5e00.5305 vlan 1 192.168.1.5 interface f0/6', 'ip source binding 0000.5e00.5305 vlan 1 192.168.1.5 interface f0/5', 'end'] },
      { dev: 'SW2', cli: ['enable', 'show ip verify source', 'configure terminal', 'interface f0/1', 'no ip verify source', 'end'] },
    ],
  },
  {
    id: 'arp-inspection',
    kind: '設定',
    level: 3,
    title: 'ARP の検査(DAI)で、なりすましを止める',
    goal: [
      'ATTACKER が「<code>192.168.1.1</code>(ゲートウェイ)は自分」という嘘の ARP を流している。だまされた PC1・PC2 は、SV に ping が通らない。PC1 の <code>arp -a</code> で、ゲートウェイの MAC を見てみよう',
      'ATTACKER は<b>つないだまま・設定も変えず</b>に、SW1 の ARP の検査(VLAN <code>1</code>)で止める。DHCP スヌーピングは設定済み。信頼するのは、R1 の側の Fa0/8 だけ(SW2 は設定しない)',
      'PRT(プリンター)は固定 IP <code>192.168.1.5</code> なので、DHCP の表に載らない。ポートは信頼せず、ARP ACL <code>STATIC-HOSTS</code> で「IP と MAC の組」を許可して、PC1 から使えるようにする',
      '確認は <code>show ip arp inspection</code>。シミュレーションを ON にして PC1 から ping すると、嘘の ARP がどこで捨てられるか見られる',
    ],
    build(b) {
      const { sw } = b.snoopTopo();
      b.snoopOn(sw, 'Fa0/8');
      b.link(b.dhcpPc('PC1', 430, 420), 'NIC', sw, 'Fa0/1');
      b.link(b.dhcpPc('PC2', 550, 420), 'NIC', sw, 'Fa0/2');
      b.printer(670, 420, sw, 'Fa0/3');
      const bad = b.dhcpPc('ATTACKER', 790, 420);
      Object.assign(bad.arpSpoof, { enabled: true, ip: '192.168.1.1' });
      b.link(bad, 'NIC', sw, 'Fa0/5');
    },
    checks: [
      { label: 'SW1 の VLAN 1 で ARP の検査が動いている(DHCP スヌーピングも動いたまま)', test: (x) => x.arpCheck('SW1', 1) && x.snooping('SW1', 1) },
      { label: 'ARP の検査の信頼ポートは Fa0/8 だけ', test: (x) => x.arpTrusted('SW1') === 'Fa0/8' },
      { label: 'ATTACKER はつながったまま、嘘の ARP を流している', test: (x) => x.linked('ATTACKER', 'NIC') && x.spoofing('ATTACKER', '192.168.1.1') },
      { label: 'PC1・PC2 → SV に ping が通る', test: (x) => x.ping('PC1', 'SV') && x.ping('PC2', 'SV') },
      { label: 'PC1 → PRT に ping が通る(ARP ACL で許可)', test: (x) => x.arpPermit('SW1', '192.168.1.5', '00:00:5e:00:53:05') && x.ping('PC1', 'PRT') },
    ],
    hints: [
      '検査を始めるのは <code>ip arp inspection vlan 1</code>。R1 の IP は DHCP の表に無いので、<code>interface f0/8</code> に <code>ip arp inspection trust</code> も入れないと、本物のゲートウェイの ARP まで捨てられます',
      'PRT の MAC は、PRT の <code>ipconfig /all</code> で分かります。IOS では <code>xxxx.xxxx.xxxx</code> の形で書きます(<code>00-00-5e-00-53-05</code> → <code>0000.5e00.5305</code>)',
      '<code>arp access-list STATIC-HOSTS</code> → <code>permit ip host 192.168.1.5 mac host 0000.5e00.5305</code>。作っただけでは働かないので、<code>ip arp inspection filter STATIC-HOSTS vlan 1</code> で VLAN に付けます',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'arp access-list STATIC-HOSTS', 'permit ip host 192.168.1.5 mac host 0000.5e00.5305', 'exit', 'ip arp inspection filter STATIC-HOSTS vlan 1', 'interface f0/8', 'ip arp inspection trust', 'exit', 'ip arp inspection vlan 1', 'end', 'show ip arp inspection', 'show ip arp inspection interfaces'] },
    ],
  },
  {
    id: 'trouble-arp-inspection',
    kind: '故障',
    level: 3,
    title: 'ARP の検査を入れたら、SV にもプリンターにも届かない',
    goal: [
      'SW1・SW2 に ARP の検査(DAI)を入れたら、PC1(SW1)も PC2(SW2)も SV に ping が通らなくなった。PRT(固定 IP のプリンター <code>192.168.1.5</code>)も使えない。PC は R1 からアドレスをもらえている',
      '原因は <b>2つ</b>。<b>検査は2台とも動かしたまま</b>、PC1・PC2 から SV と PRT に ping が通るようにする。PC と PRT のポートは信頼しない',
      'ヒントになるコマンド: SW1・SW2 で <code>show ip arp inspection interfaces</code>、<code>show arp access-list</code>、PRT で <code>ipconfig /all</code>',
    ],
    build(b) {
      const { sw, sw2 } = b.snoopTopo();
      [sw, sw2].forEach((s) => {
        b.snoopOn(s, 'Fa0/8');
        s.dai.vlans = '1';
      });
      b.port(sw, 'Fa0/8').dai = { trust: true, rate: null };
      b.port(sw2, 'Fa0/1').dai = { trust: true, rate: null };
      sw.arpAcls.push({ name: 'STATIC-HOSTS', entries: [{ action: 'permit', ip: '192.168.1.5', wc: '0.0.0.0', mac: '00:00:5e:00:53:50' }] });
      sw.dai.filters.push({ acl: 'STATIC-HOSTS', vlans: '1', static: false });
      b.link(b.dhcpPc('PC1', 430, 420), 'NIC', sw, 'Fa0/1');
      b.printer(570, 420, sw, 'Fa0/5');
      b.link(b.dhcpPc('PC2', 720, 420), 'NIC', sw2, 'Fa0/2');
    },
    checks: [
      { label: 'PC1 → SV、PC2 → SV に ping が通る', test: (x) => x.ping('PC1', 'SV') && x.ping('PC2', 'SV') },
      { label: 'PC1 → PRT、PC2 → PRT に ping が通る', test: (x) => x.ping('PC1', 'PRT') && x.ping('PC2', 'PRT') },
      { label: '検査は SW1・SW2 とも動いたまま(PC と PRT のポートは信頼しない)', test: (x) => x.arpCheck('SW1', 1) && x.arpCheck('SW2', 1) && !/Fa0\/[15]/.test(x.arpTrusted('SW1')) && !x.arpTrusted('SW2').includes('Fa0/2') },
      { fault: true, label: 'SW2 の R1 の側(Fa0/8)が信頼ポートではなく、ゲートウェイの ARP が捨てられていた', test: (x) => x.arpTrusted('SW2').includes('Fa0/8') },
      { fault: true, label: 'SW1 の ARP ACL に書いた PRT の MAC が違っていた', test: (x) => x.arpPermit('SW1', '192.168.1.5', '00:00:5e:00:53:05') },
    ],
    hints: [
      'PC1 から SV に ping すると、下のログに「どのスイッチの、どのポートに届いた ARP を捨てたか」が出ます。捨てられているのは PC の ARP? それとも R1 の ARP?',
      '信頼ポートは DHCP スヌーピングと ARP の検査で<b>別々</b>の設定です。SW2 の <code>show ip dhcp snooping</code> と <code>show ip arp inspection interfaces</code> を見くらべます',
      'PRT は固定 IP なので、ARP ACL の「IP と MAC の組」だけが頼りです。<code>show arp access-list</code> の MAC と、PRT の <code>ipconfig /all</code> の MAC を1文字ずつ見くらべます',
    ],
    answer: [
      { dev: 'SW2', cli: ['enable', 'configure terminal', 'interface f0/8', 'ip arp inspection trust', 'end', 'show ip arp inspection interfaces'] },
      { dev: 'SW1', cli: ['enable', 'show arp access-list', 'configure terminal', 'arp access-list STATIC-HOSTS', 'no permit ip host 192.168.1.5 mac host 0000.5e00.5350', 'permit ip host 192.168.1.5 mac host 0000.5e00.5305', 'end', 'show ip arp inspection statistics'] },
    ],
  },
  {
    id: 'ntp-syslog',
    kind: '設定',
    level: 2,
    title: '時計を合わせて(NTP)、ログをサーバーに集める(Syslog)',
    goal: [
      'SV(<code>10.0.0.10</code>)では、NTP と Syslog のサービスが動いている。IP アドレスと経路は設定済み',
      '<b>時計</b>: R1 は SV に、SW1 は R1(<code>192.168.1.1</code>)に、NTP で合わせる。どちらも日本時間(<code>JST</code>、UTC+9)で表示する',
      '<b>ログ</b>: R1 と SW1 のログに日付と時刻(ミリ秒まで)を付けて、SV へ送る。送るのは <code>notifications</code>(レベル 5)まで',
      '終わったら SW1 の<code>Fa0/3</code>(PC2)で <code>shutdown</code> → <code>no shutdown</code> して、SV の画面にログが届くのを見る',
    ],
    build(b) {
      b.logTopo();
    },
    checks: [
      { label: 'R1 が SV(10.0.0.10)に NTP で同期している', test: (x) => x.ntpRef('R1') === '10.0.0.10' },
      { label: 'SW1 が R1(192.168.1.1)に NTP で同期している', test: (x) => x.ntpRef('SW1') === '192.168.1.1' },
      { label: 'R1 と SW1 の時計が日本時間(JST、UTC+9)', test: (x) => ['R1', 'SW1'].every((n) => x.dev(n).clock.zone.name === 'JST' && x.dev(n).clock.zone.min === 540) },
      { label: 'R1 と SW1 のログに、日付と時刻(ミリ秒まで)が付く', test: (x) => ['R1', 'SW1'].every((n) => x.logStamp(n)) },
      { label: 'R1 と SW1 のログが SV に届く', test: (x) => x.logTo('R1', '10.0.0.10') && x.logTo('SW1', '10.0.0.10') },
      { label: 'SV へ送るのは notifications(5)まで', test: (x) => ['R1', 'SW1'].every((n) => x.dev(n).logging.trap === 5) },
    ],
    hints: [
      '時計: グローバル設定モードで <code>clock timezone JST 9</code> と <code>ntp server &lt;IP&gt;</code>。<code>show clock</code> と <code>show ntp status</code> で確かめます',
      'NTP は上から順に合わせます。R1 が合っていないと、R1 は SW1 に時刻を教えられません。階層(stratum)は SV が 1、R1 が 2、SW1 が 3 になります',
      '時刻を付けるのは <code>service timestamps log datetime msec</code>。<code>localtime</code> も付けると、日本時間で出ます(付けないと UTC)',
      '送り先は <code>logging host &lt;IP&gt;</code>、レベルは <code>logging trap notifications</code>。<code>show logging</code> で確かめます',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'clock timezone JST 9', 'ntp server 10.0.0.10', 'service timestamps log datetime msec localtime', 'logging host 10.0.0.10', 'logging trap notifications', 'end', 'show clock', 'show ntp status', 'show logging'] },
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'clock timezone JST 9', 'ntp server 192.168.1.1', 'service timestamps log datetime msec localtime', 'logging host 10.0.0.10', 'logging trap notifications', 'interface f0/3', 'shutdown', 'no shutdown', 'end', 'show ntp associations'] },
    ],
  },
  {
    id: 'trouble-ntp-syslog',
    kind: '故障',
    level: 3,
    title: 'SW1 のログがサーバーに届かず、時刻も 1993 年のまま',
    goal: [
      'R1 と SW1 の時計を NTP で合わせて、ログを SV(<code>10.0.0.10</code>)に集める設定を入れた。ところが <b>SW1 のログだけ</b> SV に届かず、R1 も SW1 も時計が 1993 年のまま。ping は通る',
      '原因は <b>2つ</b>(どちらも R1 の設定)。SW1 のログが SV に届き、R1 と SW1 の時計が合うようにする。R1 の <code>Gi0/0</code> の ACL 100 は付けたままにする',
      'ヒントになるコマンド: R1 で <code>show ntp associations</code>、<code>show access-lists</code>、SW1 で <code>show logging</code>、<code>show ntp status</code>',
    ],
    build(b) {
      const { sw, r1 } = b.logTopo();
      r1.ntp.servers.push({ ip: '10.0.0.100', prefer: false });
      sw.ntp.servers.push({ ip: '192.168.1.1', prefer: false });
      [r1, sw].forEach((d) => {
        d.clock.zone = { name: 'JST', min: 540 };
        d.logging.hosts.push('10.0.0.10');
        d.logging.stamp = { kind: 'datetime', msec: true, local: true, zone: false, year: false };
      });
      b.acl(r1, '100', 'extended', ['permit icmp any any', 'permit tcp any any', 'permit udp any any eq ntp']);
      b.port(r1, 'Gi0/0').aclIn = '100';
    },
    checks: [
      { label: 'SW1 と R1 のログが SV に届く', test: (x) => x.logTo('SW1', '10.0.0.10') && x.logTo('R1', '10.0.0.10') },
      { label: 'R1 は SV に、SW1 は R1 に同期している', test: (x) => x.ntpRef('R1') === '10.0.0.10' && x.ntpRef('SW1') === '192.168.1.1' },
      { label: 'R1 の Gi0/0 に ACL 100 が付いたままで、ほかの UDP(TFTP など)は止めている', test: (x) => x.port('R1', 'Gi0/0').aclIn === '100' && !x.udpArrives('SW1', '10.0.0.10', 69) },
      { fault: true, label: 'R1 の NTP サーバーの IP が違っていた(10.0.0.100 → 10.0.0.10)', test: (x) => x.dev('R1').ntp.servers.some((s) => s.ip === '10.0.0.10') },
      { fault: true, label: 'R1 の ACL 100 が、Syslog(UDP 514)を止めていた', test: (x) => x.udpArrives('SW1', '10.0.0.10', 514) },
    ],
    hints: [
      'SW1 の <code>show logging</code> では、送った数だけは増えます。Syslog は UDP で返事が無いので、届いていなくても SW1 は気づきません。途中で止めている物を探します',
      'R1 の <code>show access-lists</code> を見ます。ping(ICMP)と TCP と NTP は許可。では Syslog の番号(UDP 514)は?',
      'SW1 の時計が合わないのは、教える側の R1 が合っていないから。R1 の <code>show ntp associations</code> で、相手の IP と reach(届いたしるし。0 は一度も届いていない)を見ます',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'show logging', 'show ntp status'] },
      { dev: 'R1', cli: ['enable', 'show ntp associations', 'show access-lists', 'configure terminal', 'no ntp server 10.0.0.100', 'ntp server 10.0.0.10', 'access-list 100 permit udp any host 10.0.0.10 eq syslog', 'end', 'show ntp associations'] },
      { dev: 'SW1', cli: ['configure terminal', 'end', 'show clock'] },
    ],
  },
  {
    id: 'snmp-monitor',
    kind: '設定',
    level: 2,
    title: '監視サーバーから機器の状態を集める(SNMP)',
    goal: [
      '監視サーバー SV(<code>10.0.0.10</code>)から、R1(<code>192.168.1.1</code>)と SW1(<code>192.168.1.2</code>)の状態を SNMP で見られるようにする。IP アドレスと経路は設定済み',
      '<b>聞かれたら答える</b>: コミュニティ名は <code>sample-ro</code>、読むだけ(RO)。答える相手は、標準 ACL <code>10</code> で SV だけにする(R1 も SW1 も)',
      '<b>置き場所</b>: R1 は <code>Tokyo-3F</code>、SW1 は <code>Tokyo-2F</code> と書いておく',
      '<b>機器から知らせる(トラップ)</b>: ポートが落ちた・上がったとき、R1 と SW1 から SV へ、バージョン 2c で知らせる',
      '終わったら SV の画面で2台の状態を見て、SW1 の <code>Fa0/3</code> を <code>shutdown</code> して、トラップが届くのを見る',
    ],
    build(b) {
      const { sv } = b.logTopo();
      Object.assign(sv.snmpd, { enabled: true, community: 'sample-ro', targets: ['192.168.1.1', '192.168.1.2'] });
    },
    checks: [
      { label: 'SV から、R1 と SW1 の状態を SNMP で聞ける(sample-ro)', test: (x) => x.snmp('SV', '192.168.1.1', 'sample-ro').ok && x.snmp('SV', '192.168.1.2', 'sample-ro').ok },
      { label: 'sample-ro は読むだけ(RO)で、書き換えはできない', test: (x) => ['192.168.1.1', '192.168.1.2'].every((ip) => x.snmp('SV', ip, 'sample-ro').mode === 'ro') },
      { label: 'PC1 からは、正しいコミュニティ名でも聞けない(ACL 10)', test: (x) => ['R1', 'SW1'].every((n) => x.dev(n).snmp.communities.length) && !x.snmp('PC1', '192.168.1.1', 'sample-ro').ok && !x.snmp('PC1', '192.168.1.2', 'sample-ro').ok },
      { label: '置き場所(location)が R1 は Tokyo-3F、SW1 は Tokyo-2F', test: (x) => x.dev('R1').snmp.location === 'Tokyo-3F' && x.dev('SW1').snmp.location === 'Tokyo-2F' },
      { label: 'ポートの up / down のトラップが、R1 と SW1 から SV に届く(バージョン 2c)', test: (x) => ['R1', 'SW1'].every((n) => x.trapTo(n, '10.0.0.10', ['linkdown', 'linkup'], '2c')) },
    ],
    hints: [
      '先に ACL を作ります。<code>access-list 10 permit host 10.0.0.10</code>',
      'グローバル設定モードで <code>snmp-server community sample-ro ro 10</code>。最後の <code>10</code> が、答えてよい相手の ACL です',
      '置き場所は <code>snmp-server location &lt;文字&gt;</code>',
      'トラップは2つ必要です。送り先の <code>snmp-server host 10.0.0.10 version 2c sample-ro</code> と、出すことを決める <code>snmp-server enable traps</code>',
      '確かめるには、SV のコマンドで <code>snmpwalk -v 2c -c sample-ro 192.168.1.2 system</code>',
    ],
    answer: [
      ...['R1', 'SW1'].map((dev) => ({ dev, cli: ['enable', 'configure terminal', 'access-list 10 permit host 10.0.0.10', 'snmp-server community sample-ro ro 10', `snmp-server location Tokyo-${dev === 'R1' ? 3 : 2}F`, 'snmp-server host 10.0.0.10 version 2c sample-ro', 'snmp-server enable traps snmp linkdown linkup', 'end', 'show snmp community'] })),
      { dev: 'SV', cli: ['snmpwalk -v 2c -c sample-ro 192.168.1.2 system', 'snmpwalk -v 2c -c sample-ro 192.168.1.1 ifOperStatus'] },
      { dev: 'SW1', cli: ['configure terminal', 'interface f0/3', 'shutdown', 'no shutdown', 'end', 'show snmp'] },
    ],
  },
  {
    id: 'trouble-snmp',
    kind: '故障',
    level: 3,
    title: '監視サーバーから機器が見えず、障害の知らせも来ない',
    goal: [
      '監視サーバー SV(<code>10.0.0.10</code>)で R1(<code>192.168.1.1</code>)と SW1(<code>192.168.1.2</code>)を SNMP で監視したい。ping は通るのに、<b>2台とも「応答なし」</b>で、SW1 のポートを抜いても<b>トラップが来ない</b>',
      '原因は <b>3つ</b>(R1 に1つ、SW1 に2つ)。コミュニティ名は <code>sample-ro</code>(読むだけ)。答える相手を ACL 10 で絞っているのは残す',
      'ヒントになるコマンド: R1 と SW1 で <code>show snmp</code>、<code>show snmp community</code>、<code>show access-lists</code>、SV で <code>snmpget -v 2c -c sample-ro 192.168.1.1 sysName.0</code>',
    ],
    build(b) {
      const { sw, r1, sv } = b.logTopo();
      Object.assign(sv.snmpd, { enabled: true, community: 'sample-ro', targets: ['192.168.1.1', '192.168.1.2'] });
      b.acl(r1, '10', 'standard', ['permit 192.168.1.0 0.0.0.255']);
      b.acl(sw, '10', 'standard', ['permit host 10.0.0.10']);
      const host = { ip: '10.0.0.10', version: '2c', community: 'sample-ro' };
      Object.assign(r1.snmp, { communities: [{ name: 'sample-ro', mode: 'ro', acl: '10' }], location: 'Tokyo-3F', hosts: [{ ...host }], traps: ['linkdown', 'linkup'] });
      Object.assign(sw.snmp, { communities: [{ name: 'Sample-ro', mode: 'ro', acl: '10' }], location: 'Tokyo-2F', hosts: [{ ...host }] });
    },
    checks: [
      { label: 'SV から R1 と SW1 の状態を聞ける(sample-ro、読むだけ)', test: (x) => ['192.168.1.1', '192.168.1.2'].every((ip) => x.snmp('SV', ip, 'sample-ro').ok && x.snmp('SV', ip, 'sample-ro').mode === 'ro') },
      { label: 'SW1 のポートの up / down のトラップが SV に届く', test: (x) => x.trapTo('SW1', '10.0.0.10', ['linkdown', 'linkup']) },
      { label: '答える相手は ACL 10 で絞ったまま(R1 も SW1 も)', test: (x) => ['R1', 'SW1'].every((n) => x.dev(n).snmp.communities.every((c) => c.acl === '10') && x.dev(n).acls.some((a) => a.name === '10')) && !x.snmp('PC2', '192.168.1.2', 'sample-ro').ok },
      { fault: true, label: 'R1 の ACL 10 が、SV(10.0.0.10)を許可していなかった', test: (x) => x.snmp('SV', '192.168.1.1', 'sample-ro').ok },
      { fault: true, label: 'SW1 のコミュニティ名が違っていた(Sample-ro → sample-ro。大文字と小文字は別のもの)', test: (x) => x.dev('SW1').snmp.communities.some((c) => c.name === 'sample-ro') },
      { fault: true, label: 'SW1 に snmp-server enable traps が無かった', test: (x) => ['linkdown', 'linkup'].every((k) => x.dev('SW1').snmp.traps.includes(k)) },
    ],
    hints: [
      'SNMP は、コミュニティ名が違っても ACL で断られても、返事をしません。SV からはどちらも「Timeout」に見えるので、機器の側で調べます',
      'R1 の <code>show snmp</code> の <code>Unknown community name</code> は 0 のまま。名前は合っています。では <code>show access-lists</code> の ACL 10 は、だれを許可している?',
      'SW1 で SV から聞いてみると <code>Unknown community name</code> が増えます。<code>show snmp community</code> の名前を、1文字ずつ見くらべます',
      'トラップは、送り先(<code>snmp-server host</code>)だけでは出ません。<code>show snmp</code> の <code>SNMP logging</code> が <code>disabled</code> なら、出す設定(<code>snmp-server enable traps</code>)がありません',
    ],
    answer: [
      { dev: 'SV', cli: ['snmpget -v 2c -c sample-ro 192.168.1.1 sysName.0', 'snmpget -v 2c -c sample-ro 192.168.1.2 sysName.0'] },
      { dev: 'R1', cli: ['enable', 'show snmp', 'show access-lists', 'configure terminal', 'access-list 10 permit host 10.0.0.10', 'end'] },
      { dev: 'SW1', cli: ['enable', 'show snmp', 'show snmp community', 'configure terminal', 'no snmp-server community Sample-ro', 'snmp-server community sample-ro ro 10', 'snmp-server enable traps snmp linkdown linkup', 'end'] },
      { dev: 'SV', cli: ['snmpget -v 2c -c sample-ro 192.168.1.1 sysName.0', 'snmpget -v 2c -c sample-ro 192.168.1.2 sysName.0'] },
    ],
  },
  {
    id: 'lldp-map',
    kind: '設定',
    level: 2,
    title: 'メーカーの違う隣の機器を見つけて、外には自分を教えない(CDP / LLDP)',
    goal: [
      'SW1 には、R1(Cisco)、SW2(<b>他社製</b>)、PC1 がつながっている。R1 の <code>Gi0/1</code> の先は、よその会社(ISP)のルーター',
      '<b>見つける</b>: 他社製の SW2 は CDP(Cisco 専用)では見えない。SW1 と R1 で LLDP を動かして、SW1 の <code>show lldp neighbors</code> に R1 と SW2 の両方が出るようにする',
      '<b>書いておく</b>: LLDP で分かった SW2 の管理用の IP を、SW1 の SW2 につながるポートの <code>description</code> に書く(IP だけ)',
      '<b>外に教えない</b>: 名前・機種・IP は、攻撃のヒントになる。R1 の ISP 側 <code>Gi0/1</code> では、CDP も LLDP の送信・受信も止める',
      '<b>利用者にも教えない</b>: SW1 の PC1 のポート <code>Fa0/1</code> では、CDP と LLDP の送信を止める',
    ],
    build(b) {
      b.discTopo();
    },
    checks: [
      { label: 'SW1 の show lldp neighbors に、R1 と SW2 が出る', test: (x) => x.seen('SW1', 'lldp', ['R1', 'SW2']) },
      { label: 'SW1 と R1 は、CDP でもお互いが見える', test: (x) => x.seen('SW1', 'cdp', ['R1']) && x.seen('R1', 'cdp', ['SW1']) },
      { label: 'SW1 の Fa0/5 の description に、SW2 の管理用の IP(192.168.1.3)が書いてある', test: (x) => (x.port('SW1', 'Fa0/5').description || '').trim() === '192.168.1.3' },
      { label: 'R1 の Gi0/1 では、CDP も LLDP も送らず、受け取らない(R1 の IP アドレスとポートはそのまま)', test: (x) => { const p = x.port('R1', 'Gi0/1'); return Boolean(p.cdpOff && p.lldpNoTx && p.lldpNoRx) && !p.shutdown && p.ip === '203.0.113.2'; } },
      { label: 'SW1 の Fa0/1 では、CDP と LLDP を送らない', test: (x) => { const p = x.port('SW1', 'Fa0/1'); return Boolean(p.cdpOff && p.lldpNoTx) && !p.shutdown; } },
    ],
    hints: [
      'まず SW1 で <code>show cdp neighbors</code>。R1 は出ますが、SW2 は出ません。<code>show lldp neighbors</code> は <code>% LLDP is not enabled</code> です',
      'LLDP は、最初は止まっています。SW1 と R1 の設定モードで <code>lldp run</code>(両方に要ります)',
      '<code>show lldp neighbors detail</code> の <code>Management Addresses</code> が、相手の管理用の IP。<code>Local Intf</code> が、自分のどのポートの先かです',
      'ポートごとに止めるには、CDP は <code>no cdp enable</code>、LLDP は <code>no lldp transmit</code>(送らない)と <code>no lldp receive</code>(聞かない)',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'show cdp neighbors', 'configure terminal', 'lldp run', 'interface g0/1', 'no cdp enable', 'no lldp transmit', 'no lldp receive', 'end', 'show cdp neighbors', 'show lldp interface g0/1'] },
      { dev: 'SW1', cli: ['enable', 'show cdp neighbors', 'configure terminal', 'lldp run', 'do show lldp neighbors', 'do show lldp neighbors detail', 'interface f0/5', 'description 192.168.1.3', 'interface f0/1', 'no cdp enable', 'no lldp transmit', 'end', 'show lldp neighbors'] },
    ],
  },
  {
    id: 'trouble-lldp',
    kind: '故障',
    level: 2,
    title: 'つながっているのに、隣の機器の一覧に出てこない',
    goal: [
      '配線図を作るため、SW1 で隣の機器を調べた。ところが <code>show lldp neighbors</code> には<b>1台も出ず</b>、<code>show cdp neighbors</code> にも<b>1台も出ない</b>。PC1 から R1 や SW2 への ping は通る',
      'SW1 の LLDP に R1 と SW2(他社製)の両方、SW1 の CDP に R1 が出るようにする',
      '原因は <b>3つ</b>(SW1 に2つ、R1 に1つ)。R1 の ISP 側 <code>Gi0/1</code> は、CDP も LLDP も止めたままにする',
      'ヒントになるコマンド: <code>show lldp</code>、<code>show lldp interface</code>、<code>show cdp interface</code>、<code>show running-config</code>',
    ],
    build(b) {
      const { sw, r1 } = b.discTopo();
      sw.disc.lldp = true;
      b.port(sw, 'Fa0/5').lldpNoRx = true;
      b.port(sw, 'Fa0/8').cdpOff = true;
      Object.assign(b.port(sw, 'Fa0/1'), { cdpOff: true, lldpNoTx: true });
      Object.assign(b.port(r1, 'Gi0/1'), { cdpOff: true, lldpNoTx: true, lldpNoRx: true });
    },
    checks: [
      { label: 'SW1 の show lldp neighbors に、R1 と SW2 が出る', test: (x) => x.seen('SW1', 'lldp', ['R1', 'SW2']) },
      { label: 'SW1 の show cdp neighbors に、R1 が出る', test: (x) => x.seen('SW1', 'cdp', ['R1']) },
      { label: 'R1 の Gi0/1 では、CDP も LLDP も止めたまま', test: (x) => { const p = x.port('R1', 'Gi0/1'); return Boolean(p.cdpOff && p.lldpNoTx && p.lldpNoRx); } },
      { fault: true, label: 'R1 に lldp run が無かった(LLDP は、最初は止まっている)', test: (x) => x.dev('R1').disc.lldp },
      { fault: true, label: 'SW1 の Fa0/5 に no lldp receive が入っていて、SW2 の話を聞いていなかった', test: (x) => !x.port('SW1', 'Fa0/5').lldpNoRx },
      { fault: true, label: 'SW1 の Fa0/8 に no cdp enable が入っていて、R1 と CDP で話していなかった', test: (x) => !x.port('SW1', 'Fa0/8').cdpOff },
    ],
    hints: [
      'LLDP は「相手が送る」と「自分が聞く」の両方がそろって、はじめて一覧に出ます。1台ずつ、R1 と SW1 の両方で見ます',
      'R1 の <code>show lldp</code> は <code>% LLDP is not enabled</code>。では SW2 は? SW2(他社製)は、最初から LLDP を送っています。SW1 の <code>show lldp interface f0/5</code> の <code>Rx</code> は?',
      'CDP は、<code>show cdp interface</code> に出てこないポートがあれば、そこだけ止まっています(<code>no cdp enable</code>)',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'show lldp neighbors', 'show lldp interface f0/5', 'show cdp interface', 'configure terminal', 'interface f0/5', 'lldp receive', 'interface f0/8', 'cdp enable', 'end'] },
      { dev: 'R1', cli: ['enable', 'show lldp', 'configure terminal', 'lldp run', 'end'] },
      { dev: 'SW1', cli: ['show lldp neighbors', 'show cdp neighbors'] },
    ],
  },
  {
    id: 'config-backup',
    kind: '設定',
    level: 2,
    title: '設定をサーバーにバックアップして、交換した機器に戻す(TFTP / FTP)',
    goal: [
      'ファイルサーバー SV(<code>10.0.0.10</code>)で、TFTP と FTP のサービスが動いている',
      '<b>バックアップ(TFTP)</b>: R1 の今の設定を、TFTP で <code>r1-confg</code> という名前で SV に保存する',
      '<b>バックアップ(FTP)</b>: SW1 の今の設定を、FTP で <code>sw1-confg</code> という名前で SV に保存する。FTP のユーザー名は <code>backup</code>、パスワードは <code>sample-pass1</code>',
      '<b>復元</b>: SW2 は故障して新品に交換した(名前は <code>Switch</code>、設定は空)。前の SW2 の設定が SV に <code>sw2-confg</code> の名前である。SW2 に仮の IP(VLAN 1、<code>192.168.1.3/24</code>)とゲートウェイ(<code>192.168.1.1</code>)を付けて、TFTP で戻す',
      '戻したら、SW2 の電源を切っても消えないように保存する。PC1 と PC2(どちらも VLAN 10)が通信できれば完成',
    ],
    build(b) {
      const { sw, sw2, sv } = b.backupTopo();
      [[sw, 'Fa0/7'], [sw2, 'Fa0/8']].forEach(([d, p]) => {
        b.vlan(d, 10, 'SALES');
        b.access(d, 'Fa0/1', 10);
        b.trunk(d, p);
      });
      ['PC1', 'PC2'].forEach((n, i) => {
        const pc = state.devices.find((d) => d.name === n);
        Object.assign(pc.ports[0], { ip: `192.168.10.${i + 1}0` });
        pc.gateway = '';
      });
      sw2.ios.enableSecret = 'sample-enable1';
      b.port(sw2, 'Fa0/1').description = 'PC2';
      sv.filed.list.push({ name: 'sw2-confg', lines: iosRunningConfig(sw2), from: 'SW2' });
      sw2.ios.vlanDatGone = true;
      factoryReset(sw2);
    },
    checks: [
      { label: 'SV に r1-confg があり、R1 の設定が入っている', test: (x) => x.fileHas('SV', 'r1-confg', ['hostname R1', ' ip address 10.0.0.1 255.255.255.0']) },
      { label: 'SV に sw1-confg があり、SW1 の設定が入っている', test: (x) => x.fileHas('SV', 'sw1-confg', ['hostname SW1', ' ip address 192.168.1.2 255.255.255.0']) },
      { label: 'SW1 に FTP のユーザー名 backup とパスワードが設定されている', test: (x) => x.dev('SW1').ftpc.user === 'backup' && x.dev('SW1').ftpc.pass === 'sample-pass1' },
      { label: 'SW2 が、前の設定に戻っている(名前・Fa0/1 の VLAN 10・Fa0/8 のトランク)', test: (x) => x.dev('SW2').name === 'SW2' && x.port('SW2', 'Fa0/1').accessVlan === 10 && x.port('SW2', 'Fa0/8').mode === 'trunk' },
      { label: 'PC1 から PC2 へ ping が通る', test: (x) => x.ping('PC1', 'PC2') },
      { label: 'SW2 の設定が保存してある(startup-config)', test: (x) => (x.dev('SW2').ios.startup || []).includes('hostname SW2') },
    ],
    hints: [
      'R1 の特権モード(#)で <code>copy running-config tftp:</code>。サーバーの IP とファイル名を聞かれます。<code>[ ]</code> の中の値でよければ、Enter だけで進みます',
      'FTP は、先に設定モードで <code>ip ftp username backup</code> と <code>ip ftp password sample-pass1</code>。それから <code>copy running-config ftp:</code>',
      'SW2 は IP が無いので、まだ SV と話せません。<code>interface vlan 1</code> に IP を付けて <code>no shutdown</code>、<code>ip default-gateway 192.168.1.1</code>',
      '戻すのは <code>copy tftp: running-config</code>。元のファイル名(<code>sw2-confg</code>)は、自分で打ちます',
      '最後に <code>copy running-config startup-config</code>(または <code>write memory</code>)。戻した設定は、まだ「今動いている設定」にしか入っていません。戻した SW2 で enable のパスワードを聞かれたら <code>sample-enable1</code>',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'copy running-config tftp:', '10.0.0.10', 'r1-confg'] },
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'ip ftp username backup', 'ip ftp password sample-pass1', 'end', 'copy running-config ftp:', '10.0.0.10', 'sw1-confg'] },
      { dev: 'SW2', cli: ['enable', 'configure terminal', 'interface vlan 1', 'ip address 192.168.1.3 255.255.255.0', 'no shutdown', 'exit', 'ip default-gateway 192.168.1.1', 'end', 'copy tftp: running-config', '10.0.0.10', 'sw2-confg', 'running-config', 'copy running-config startup-config', 'startup-config', 'show startup-config'] },
    ],
  },
  {
    id: 'trouble-restore',
    kind: '故障',
    level: 3,
    title: '交換したルーターに設定を戻したのに、通信もバックアップもできない',
    goal: [
      'R1 を新しい機械に交換し、SV(<code>10.0.0.10</code>)にあった設定を <code>copy tftp: running-config</code> で戻した。ところが <b>PC1 から SV に届かない</b>。バックアップを取り直そうとしても、うまくいかない',
      '直して、次の3つができるようにする。① PC1 から SV に ping が通る ② SW1 の設定を TFTP で <code>sw1-confg</code> として SV に保存 ③ R1 の設定を FTP で <code>r1-confg</code> として SV に保存(ユーザー名 <code>backup</code>、パスワード <code>sample-pass1</code>)',
      '原因は <b>3つ</b>(全部 R1)。R1 の Gi0/0 の ACL 100 は付けたままにする。直した R1 は、電源を切っても消えないように保存する',
      'ヒントになるコマンド: R1 で <code>show ip interface brief</code>、<code>show access-lists</code>、<code>show running-config | include ftp</code>',
    ],
    build(b) {
      const { sw, sw2, r1 } = b.backupTopo();
      state.connections = state.connections.filter((c) => c.fromDevice !== sw2.id && c.toDevice !== sw2.id);
      state.devices = state.devices.filter((d) => d !== sw2 && d.name !== 'PC2');
      b.acl(r1, '100', 'extended', ['permit icmp any any', 'permit tcp any any']);
      b.port(r1, 'Gi0/0').aclIn = '100';
      b.port(r1, 'Gi0/1').shutdown = true;
      Object.assign(r1.ftpc, { user: 'backup', pass: 'Sample-pass1' });
      sw.ios.startup = iosRunningConfig(sw);
    },
    checks: [
      { label: 'PC1 から SV へ ping が通る', test: (x) => x.ping('PC1', 'SV') },
      { label: 'SW1 の設定が、SV に sw1-confg として保存されている(TFTP)', test: (x) => x.fileHas('SV', 'sw1-confg', ['hostname SW1']) && x.fileAsk('SW1', 'tftp', '10.0.0.10').ok },
      { label: 'R1 の設定が、SV に r1-confg として保存されている(FTP)', test: (x) => x.fileHas('SV', 'r1-confg', ['hostname R1']) && x.fileAsk('R1', 'ftp', '10.0.0.10').ok },
      { label: 'R1 の Gi0/0 に ACL 100 が付いたまま', test: (x) => x.port('R1', 'Gi0/0').aclIn === '100' },
      { label: 'R1 の直した設定が保存してある(startup-config)', test: (x) => { const s = x.dev('R1').ios.startup || []; return s.includes('ip ftp password sample-pass1') && !s.includes(' shutdown'); } },
      { fault: true, label: 'R1 の Gi0/1 が shutdown のままだった(設定ファイルに no shutdown は書かれないので、重ねても up にならない)', test: (x) => !x.port('R1', 'Gi0/1').shutdown },
      { fault: true, label: 'R1 の ACL 100 が、TFTP(UDP/69)を通していなかった', test: (x) => x.fileAsk('SW1', 'tftp', '10.0.0.10').ok },
      { fault: true, label: 'R1 の FTP のパスワードが違っていた(Sample-pass1 → sample-pass1)', test: (x) => x.dev('R1').ftpc.pass === 'sample-pass1' },
    ],
    hints: [
      '<code>show ip interface brief</code> の Status を見ます。<code>administratively down</code> は、だれかが shutdown したか、まだ no shutdown していないという意味です',
      'PC1 から ping が通るようになっても、SW1 の TFTP は <code>Timed out</code>。R1 の Gi0/0 に入る所で、何が許可されている? TFTP は UDP の 69 番です。<code>access-list 100 permit udp any any eq tftp</code>',
      'FTP の <code>Incorrect Login/Password</code> は、届いているけれど、名前かパスワードが違うという意味。1文字ずつ見くらべます',
      '最後は R1 で <code>copy running-config startup-config</code>',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'show ip interface brief', 'configure terminal', 'interface g0/1', 'no shutdown', 'exit', 'access-list 100 permit udp any any eq tftp', 'ip ftp password sample-pass1', 'end', 'copy running-config ftp:', '10.0.0.10', 'r1-confg', 'copy running-config startup-config', 'startup-config'] },
      { dev: 'SW1', cli: ['enable', 'copy running-config tftp:', '10.0.0.10', 'sw1-confg'] },
    ],
  },
  {
    id: 'qos-voice',
    kind: '設定',
    level: 3,
    title: '混んだ回線で、音声とビデオ会議を優先する(QoS)',
    goal: [
      '東京(PC1・PC2)と大阪(PC3)をつなぐ R1─R2 の回線は <b>10 Mbps</b>。PC2 が大きなファイルをコピーすると回線があふれて、PC1 の音声(電話 20 人分で 2 Mbps)とビデオ会議(3 Mbps)が途切れる',
      'R1 で、音声とビデオを優先する。PC1 は、音声に <code>ef</code>、ビデオに <code>af41</code> の印(DSCP)を付けて送っている',
      '<b>分ける</b>: クラス <code>VOICE</code> は DSCP <code>ef</code>、クラス <code>VIDEO</code> は DSCP <code>af41</code>',
      '<b>扱いを決める</b>: ポリシー <code>WAN</code> で、VOICE は最優先(<code>priority</code>)で 2000 kbps、VIDEO は最低 3000 kbps を約束(<code>bandwidth</code>)、残り(<code>class-default</code>)は公平に分ける(<code>fair-queue</code>)',
      '<b>付ける</b>: R1 の回線側 <code>Gi0/1</code> の、出ていく向き',
    ],
    build(b) {
      b.qosTopo();
    },
    checks: [
      { label: 'PC1 の音声が途切れない(捨てられる分が 0 で、待ち時間が 10 ミリ秒より短い)', test: (x) => { const f = x.flow('PC1', 'voice'); return f.ok && f.loss === 0 && f.delay < 10; } },
      { label: 'PC1 のビデオ会議が乱れない', test: (x) => { const f = x.flow('PC1', 'video'); return f.ok && f.loss === 0; } },
      { label: 'PC2 のファイルのコピーも、残りの帯域(4 Mbps 以上)で続いている', test: (x) => { const f = x.flow('PC2', 'file'); return f.ok && f.got >= 4000; } },
      { label: 'R1 の Gi0/1 の出口に、ポリシー WAN が付いている', test: (x) => x.port('R1', 'Gi0/1').qosOut === 'WAN' },
      { label: 'VOICE が priority 2000、VIDEO が bandwidth 3000、class-default が fair-queue', test: (x) => { const c = (n) => x.policyClass('R1', 'WAN', n); return (c('VOICE').priority || {}).kbps === 2000 && (c('VIDEO').bandwidth || {}).kbps === 3000 && Boolean(c('class-default').fair); } },
    ],
    hints: [
      '3段階で作ります。<code>class-map</code>(分ける)→ <code>policy-map</code>(どう扱うか)→ <code>service-policy</code>(付ける)',
      '<code>class-map match-all VOICE</code> に入って <code>match ip dscp ef</code>。VIDEO は <code>match ip dscp af41</code>',
      '<code>policy-map WAN</code> → <code>class VOICE</code> → <code>priority 2000</code>。続けて <code>class VIDEO</code> → <code>bandwidth 3000</code>、<code>class class-default</code> → <code>fair-queue</code>',
      '混むのは、速い LAN から遅い回線へ<b>出ていく所</b>。<code>interface g0/1</code> で <code>service-policy output WAN</code>',
      '<code>show policy-map interface</code> で、クラスごとに捨てた量(drop rate)を確かめます。PC1 の設定の「通信を流す」にも結果が出ます',
    ],
    answer: [
      {
        dev: 'R1',
        cli: ['enable', 'show interfaces g0/1', 'configure terminal', 'class-map match-all VOICE', 'match ip dscp ef', 'class-map match-all VIDEO', 'match ip dscp af41', 'exit',
          'policy-map WAN', 'class VOICE', 'priority 2000', 'class VIDEO', 'bandwidth 3000', 'class class-default', 'fair-queue', 'exit', 'exit', 'interface g0/1', 'service-policy output WAN', 'end', 'show policy-map interface g0/1'],
      },
    ],
  },
  {
    id: 'trouble-qos',
    kind: '故障',
    level: 3,
    title: 'QoS を入れたのに、電話の音声が途切れる',
    goal: [
      '東京(PC1)から大阪(PC3)への音声(電話 20 人分で 2 Mbps)が途切れないように、SW1 と R1 に QoS を入れた。ところが、PC2 がファイルをコピーすると、<b>やっぱり途切れる</b>',
      '原因は <b>3つ</b>(SW1 に1つ、R1 に2つ)。R1─R2 の回線は 10 Mbps。SW1 の <code>mls qos</code> は入れたままにする',
      'ヒントになるコマンド: SW1 で <code>show mls qos interface f0/1</code>、R1 で <code>show policy-map interface</code>、<code>show running-config</code>',
    ],
    build(b) {
      const { sw, r1, pc1 } = b.qosTopo();
      pc1.traffic = pc1.traffic.filter((t) => t.kind === 'voice');
      sw.mlsQos = true;
      b.port(sw, 'Fa0/8').qosTrust = true;
      r1.qos = {
        classes: [{ name: 'VOICE', any: false, matches: [{ kind: 'dscp', val: [46] }] }],
        policies: [{ name: 'WAN', classes: [{ name: 'VOICE', priority: { kbps: 500 } }, { name: 'class-default' }] }],
      };
      b.port(r1, 'Gi0/0').qosOut = 'WAN';
    },
    checks: [
      { label: 'PC1 の音声が途切れない(捨てられる分が 0 で、待ち時間が 10 ミリ秒より短い)', test: (x) => { const f = x.flow('PC1', 'voice'); return f.ok && f.loss === 0 && f.delay < 10; } },
      { label: 'PC2 のファイルのコピーも続いている(7 Mbps 以上)', test: (x) => { const f = x.flow('PC2', 'file'); return f.ok && f.got >= 7000; } },
      { label: 'SW1 の mls qos は入ったままで、PC2 のポート(Fa0/3)の印は信じていない', test: (x) => x.dev('SW1').mlsQos && !x.port('SW1', 'Fa0/3').qosTrust },
      { fault: true, label: 'SW1 の Fa0/1 に mls qos trust dscp が無く、音声の印(ef)が消されていた', test: (x) => Boolean(x.port('SW1', 'Fa0/1').qosTrust) },
      { fault: true, label: 'R1 のポリシーが、LAN 側(Gi0/0)の出口に付いていた(混むのは回線側の Gi0/1)', test: (x) => x.port('R1', 'Gi0/1').qosOut === 'WAN' },
      { fault: true, label: 'VOICE の priority が 500 kbps で、音声の量(2000 kbps)に足りなかった', test: (x) => { const p = x.policyClass('R1', 'WAN', 'VOICE').priority || {}; return (p.kbps || (p.percent || 0) * 100) >= 2000; } },
    ],
    hints: [
      'まず R1 の <code>show policy-map interface</code>。VOICE のクラスに、通信が1つも入っていません。ポリシーが付いている場所と向きは、混んでいる所と合っている?',
      '付ける場所を直しても VOICE は 0 のまま。印(DSCP)が途中で消えています。<code>mls qos</code> が入ったスイッチは、信じていないポートから来た印を 0 にします。SW1 の <code>show mls qos interface f0/1</code> を見ます',
      'VOICE に通信が入っても、まだ捨てられます。<code>priority</code> は「最優先」と同時に「混んだらここまで」という上限です。音声の量と見くらべます',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'show policy-map interface', 'configure terminal', 'interface g0/0', 'no service-policy output WAN', 'interface g0/1', 'service-policy output WAN', 'end', 'show policy-map interface g0/1'] },
      { dev: 'SW1', cli: ['enable', 'show mls qos interface f0/1', 'configure terminal', 'interface f0/1', 'mls qos trust dscp', 'end'] },
      { dev: 'R1', cli: ['show policy-map interface g0/1', 'configure terminal', 'policy-map WAN', 'class VOICE', 'priority 2000', 'end', 'show policy-map interface g0/1'] },
    ],
  },
  {
    id: 'ssh-login',
    kind: '設定',
    level: 2,
    title: 'ルーターに SSH で入れるようにする(telnet は止める)',
    goal: [
      'IP アドレスは設定済み。PC1(管理者の PC)から R1(<code>192.168.1.1</code>)に、SSH で入って設定できるようにする',
      '<b>ユーザー</b>: 名前 <code>admin</code>、パスワード <code>sample-pass1</code>。暗号化して保存する方(<code>secret</code>)で、権限は最高(<code>privilege 15</code>)',
      '<b>SSH</b>: ドメイン名 <code>example.local</code>、RSA の鍵は 2048 ビット、使うのはバージョン 2 だけ',
      '<b>リモートの入口</b>(<code>line vty 0 4</code>): ユーザー名とパスワードで確かめる。telnet は受け付けない',
      '終わったら PC1 の画面で <code>ssh admin@192.168.1.1</code> と打って、入れるか試す。<code>telnet 192.168.1.1</code> は断られるはず',
    ],
    build(b) {
      b.sshTopo();
    },
    checks: [
      { label: 'R1 に admin が secret で登録されていて、権限レベルが 15', test: (x) => x.dev('R1').login.users.some((u) => u.name === 'admin' && u.kind === 'secret' && u.priv === 15) },
      { label: 'R1 の RSA の鍵が 2048 ビットで、名前が R1.example.local', test: (x) => { const k = x.dev('R1').login.rsa; return k.bits === 2048 && /\.example\.local$/.test(k.name); } },
      { label: 'SSH はバージョン 2 だけ', test: (x) => x.sshVer('R1') === '2.0' },
      { label: 'PC1 から R1 に、SSH(admin / sample-pass1)で入れる', test: (x) => x.login('PC1', '192.168.1.1', 'ssh', 'admin', 'sample-pass1').ok },
      { label: 'R1 は telnet を断る', test: (x) => x.dev('R1').login.vty.slice(0, 5).every((v) => !v.telnet && v.ssh && v.login === 'local') },
    ],
    hints: [
      '鍵の名前は「機器の名前.ドメイン名」になるので、先に <code>ip domain-name example.local</code>。そのあと <code>crypto key generate rsa</code> で、長さを聞かれたら <code>2048</code>',
      'ユーザーは <code>username admin privilege 15 secret sample-pass1</code>。<code>password</code> だと、設定を見た人に読まれます',
      '入口は <code>line vty 0 4</code> に入って <code>login local</code> と <code>transport input ssh</code>。<code>login</code> だけだと回線のパスワードを聞く設定で、SSH では使えません',
      '<code>show ip ssh</code> で動いているか、PC1 から入った後に <code>show users</code> で、だれが入っているかを確かめます',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'ip domain-name example.local', 'username admin privilege 15 secret sample-pass1', 'crypto key generate rsa modulus 2048', 'ip ssh version 2', 'line vty 0 4', 'login local', 'transport input ssh', 'end', 'show ip ssh'] },
      { dev: 'PC1', cli: ['ssh admin@192.168.1.1', 'yes', 'sample-pass1', 'show users', 'exit'] },
    ],
  },
  {
    id: 'trouble-ssh',
    kind: '故障',
    level: 3,
    title: '管理者の PC から R1 に SSH で入れない',
    goal: [
      'R1 は「管理者の PC1(<code>192.168.1.10</code>)だけが、SSH で入れる」ように設定したはずなのに、PC1 からも入れない。ping は通る',
      '原因は <b>2つ</b>(どちらも R1 の設定)。PC1 から <code>ssh admin@192.168.1.1</code>(パスワード <code>sample-pass1</code>)で入れるようにする',
      '<b>PC2 からは入れないまま</b>、telnet も止めたままにする。R1 の画面(コンソール)は、直接開ける',
      'ヒントになるコマンド: R1 で <code>show ip ssh</code>、<code>show access-lists</code>、<code>show running-config | section line vty</code>',
    ],
    build(b) {
      const { r1 } = b.sshTopo();
      b.sshOn(r1, 'admin', 'sample-pass1');
      b.acl(r1, '10', 'standard', ['permit host 192.168.1.1']);
      r1.login.vty.forEach((v) => Object.assign(v, { login: 'line', password: 'sample-pass1', telnet: false, acl: '10' }));
    },
    checks: [
      { label: 'PC1 から R1 に、SSH(admin / sample-pass1)で入れる', test: (x) => x.login('PC1', '192.168.1.1', 'ssh', 'admin', 'sample-pass1').ok },
      { label: 'PC2 からの SSH は、R1 が断る', test: (x) => x.login('PC2', '192.168.1.1', 'ssh', 'admin', 'sample-pass1').stage === 'tcp' && x.pingIp('PC2', '192.168.1.1') },
      { label: 'R1 は telnet を断る', test: (x) => x.dev('R1').login.vty.every((v) => !v.telnet) },
      { fault: true, label: 'ACL 10 が、PC1 ではなく R1 自身のアドレスを許可していた', test: (x) => x.dev('R1').login.vty.slice(0, 5).every((v) => v.acl) && x.login('PC1', '192.168.1.1', 'ssh', 'admin', 'sample-pass1').stage !== 'tcp' },
      { fault: true, label: 'vty が login のままで、username のユーザーを見ていなかった(login local にする)', test: (x) => x.dev('R1').login.vty.slice(0, 5).every((v) => v.login === 'local') },
    ],
    hints: [
      'PC1 で SSH すると「Connection refused」。届いてはいるけれど、R1 が断っています。鍵が無い? 方法が違う? それとも送信元で断っている?',
      '<code>show access-lists</code> の ACL 10 を見ます。<code>access-class</code> の ACL は「入ってくる側(送信元)」のアドレスで決めます',
      'つながるようになっても、正しいパスワードで「Permission denied」。vty が <code>login</code> だと、回線のパスワードの設定です。SSH はユーザー名で確かめるので…',
    ],
    answer: [
      { dev: 'PC1', cli: ['ssh admin@192.168.1.1'] },
      { dev: 'R1', cli: ['enable', 'show ip ssh', 'show access-lists', 'configure terminal', 'no access-list 10', 'access-list 10 permit host 192.168.1.10', 'line vty 0 4', 'login local', 'end'] },
      { dev: 'PC1', cli: ['ssh admin@192.168.1.1', 'yes', 'sample-pass1', 'show users', 'exit'] },
    ],
  },
  {
    id: 'wlan-basic',
    kind: '設定',
    level: 2,
    title: 'WLC で SSID を作って、ノート PC をつなぐ',
    goal: [
      'AP1 は WLC1 に登録済み。SW1 のトランクと R1(ゲートウェイ・DHCP)も設定済み',
      'WLC1 に、社員用のダイナミックインターフェース <code>staff</code>(VLAN 10)を作る',
      'WLAN 1 を作って電波を出す: SSID <code>OFFICE</code>、WPA2-PSK、パスワード <code>sample-pass1</code>、つなぐ先は <code>staff</code>',
      'NOTE1 を SSID <code>OFFICE</code> につなぎ、DHCP で 192.168.10.x をもらって SV(<code>172.16.0.10</code>)に ping が通る',
    ],
    build(b) {
      b.wlanTopo();
    },
    checks: [
      { label: 'WLC1 に VLAN 10 のインターフェースがある', test: (x) => x.dev('WLC1').wlc.interfaces.some((i) => i.vlan === 10) },
      { label: 'WLAN「OFFICE」が有効で、WPA2 + PSK になっている', test: (x) => { const w = x.wlan('WLC1', 'OFFICE'); return w.enabled && w.security === 'wpa2' && w.psk === 'sample-pass1'; } },
      { label: 'WLAN「OFFICE」が VLAN 10 につながっている', test: (x) => x.wlanVlan('WLC1', 'OFFICE') === 10 },
      { label: 'NOTE1 が AP1 につながり、DHCP で 192.168.10.x をもらえた', test: (x) => x.onAp('NOTE1') === 'AP1' && x.dhcpGot('NOTE1', '192.168.10.0', '255.255.255.0') },
      { label: 'NOTE1 → SV に ping が通る', test: (x) => x.ping('NOTE1', 'SV') },
    ],
    hints: [
      'SSID と VLAN の対応は、AP ではなく WLC で決めます。WLC1 の設定パネルか CLI で、先にインターフェース(VLAN)、次に WLAN の順に作ります',
      'CLI なら <code>config interface create staff 10</code> → <code>config wlan create 1 OFFICE</code> → <code>config wlan interface 1 staff</code> → <code>config wlan security wpa akm psk set-key ascii sample-pass1 1</code> → <code>config wlan enable 1</code>',
      'NOTE1 は設定パネルで接続先 SSID とパスワードを入れます。つながったか・どの VLAN に入ったかは WLC1 の <code>show client summary</code> で確認',
    ],
    answer: [
      { dev: 'WLC1', cli: ['config interface create staff 10', 'config wlan create 1 OFFICE', 'config wlan interface 1 staff', 'config wlan security wpa akm psk set-key ascii sample-pass1 1', 'config wlan enable 1', 'show wlan summary'] },
      { dev: 'NOTE1', gui: '設定パネルで接続先 SSID を OFFICE、Wi-Fiパスワードを sample-pass1', apply: (d) => { d.wifi = { ssid: 'OFFICE', password: 'sample-pass1' }; } },
    ],
  },
  {
    id: 'wlan-capwap',
    kind: '設定',
    level: 3,
    title: '別のネットワークにいる AP を WLC に登録する(オプション43)',
    goal: [
      'AP1 は支店側(<code>192.168.50.0/24</code>)、WLC1(<code>192.168.1.5</code>)は本社側。AP1 は R1 の DHCP で IP をもらえるが、WLC の場所が分からず登録できない',
      'R1 の DHCP プール <code>AP</code> に<b>オプション43</b>を足して、WLC1 の IP を AP1 に教える',
      'SW1 の Fa0/7(WLC1 をつなぐポート)を<b>トランク</b>にする。WLAN「OFFICE」は VLAN 10 につながっている',
      'NOTE1(設定済み)が AP1 につながり、支店にいるのに本社の VLAN 10(<code>192.168.10.x</code>)の IP をもらって、SV に ping が通る',
    ],
    build(b) {
      const { r1, sw } = b.wlanTopo({ branch: true, noTrunk: true });
      b.wlan('WLC1', 'OFFICE', 'staff', 10);
      b.noteWifi('NOTE1', 'OFFICE', 'sample-pass1');
      const sw2 = b.sw('SW2', 1010, 250);
      b.ip(r1, 'Gi0/2', '192.168.50.1', '255.255.255.0');
      b.link(sw2, 'Fa0/8', r1, 'Gi0/2');
      b.link(b.add('ap', 1010, 400, 'AP1'), 'Gi0', sw2, 'Fa0/1');
      r1.dhcp.excluded.push({ start: '192.168.50.1', end: '192.168.50.10' });
      b.pool(r1, 'AP', '192.168.50.0', '255.255.255.0', '192.168.50.1');
      return sw;
    },
    checks: [
      { label: 'R1 のプール AP に、オプション43(192.168.1.5)が入っている', test: (x) => x.dhcpPool('R1', '192.168.50.0').option43 === '192.168.1.5' },
      { label: 'AP1 が WLC1 に登録できた', test: (x) => x.joined('AP1') === 'WLC1' },
      { label: 'SW1 の Fa0/7 がトランクで、VLAN 10 を通す', test: (x) => x.trunk('SW1', 'Fa0/7') && x.allowsVlan('SW1', 'Fa0/7', 10) },
      { label: 'NOTE1 が AP1 につながり、192.168.10.x をもらえた', test: (x) => x.onAp('NOTE1') === 'AP1' && x.dhcpGot('NOTE1', '192.168.10.0', '255.255.255.0') },
      { label: 'NOTE1 → SV に ping が通る', test: (x) => x.ping('NOTE1', 'SV') },
    ],
    hints: [
      'AP は、同じネットワークへのブロードキャストで WLC を探します。ブロードキャストはルーターを越えないので、別のネットワークの WLC は DHCP のオプション43 で教えます',
      'R1 で <code>ip dhcp pool AP</code> → <code>option 43 ip 192.168.1.5</code>(実機でよく使う書き方は <code>option 43 hex f104.c0a8.0105</code>。f1 = 種類、04 = 長さ、後ろが IP の16進)。結果は AP1 の <code>show capwap client rcb</code>',
      'WLC は VLAN 10 の通信をタグ付きで出します。SW1 の Fa0/7 が access のままだと捨てられます。<code>interface fa0/7</code> → <code>switchport mode trunk</code>',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'ip dhcp pool AP', 'option 43 hex f104.c0a8.0105', 'end'] },
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'interface fa0/7', 'switchport mode trunk', 'end'] },
      { dev: 'WLC1', cli: ['show ap summary', 'show client summary'] },
    ],
  },
  {
    id: 'trouble-wlan',
    kind: '故障',
    level: 3,
    title: 'Wi-Fi につないだのに社内サーバーが使えない',
    goal: [
      'NOTE1 を SSID <code>OFFICE</code> につないで、SV(<code>172.16.0.10</code>)を使いたい。原因を<b>3つ</b>見つけて直す',
      '正しい状態: OFFICE は VLAN 10(<code>staff</code>)につながり、パスワードは <code>sample-pass1</code>。NOTE1 は 192.168.10.x をもらう',
      'R1 の設定は正しい。AP1 は WLC1 に登録できている',
      'ヒントになるコマンド: WLC1 の <code>show wlan summary</code>・<code>show client summary</code>、SW1 の <code>show interfaces trunk</code>、NOTE1 の <code>netsh wlan show interfaces</code>・<code>ipconfig</code>',
    ],
    build(b) {
      const { sw } = b.wlanTopo();
      b.wlan('WLC1', 'OFFICE', 'staff', 10).iface = 'mgmt';
      b.noteWifi('NOTE1', 'OFFICE', 'sample-pass2');
      b.trunk(sw, 'Fa0/7', '1,20');
    },
    checks: [
      { label: 'NOTE1 → SV に ping が通る', test: (x) => x.onAp('NOTE1') === 'AP1' && x.ping('NOTE1', 'SV') },
      { fault: true, label: 'NOTE1 の Wi-Fi パスワードが違った(正しくは sample-pass1)', test: (x) => x.dev('NOTE1').wifi.password === 'sample-pass1' && x.wlan('WLC1', 'OFFICE').psk === 'sample-pass1' },
      { fault: true, label: 'WLAN「OFFICE」が staff(VLAN 10)ではなく management につながっていた', test: (x) => x.wlanVlan('WLC1', 'OFFICE') === 10 },
      { fault: true, label: 'SW1 の Fa0/7(WLC1 側のトランク)が VLAN 10 を通していなかった', test: (x) => x.allowsVlan('SW1', 'Fa0/7', 10) },
    ],
    hints: [
      'まず Wi-Fi につながっているか。NOTE1 の <code>netsh wlan show interfaces</code> に「切断されました」と理由が出ます',
      'つながったら <code>ipconfig</code>。192.168.1.x(管理用の VLAN)をもらっていたら、WLAN のつなぎ先が違います。WLC1 の <code>show wlan summary</code> の Interface Name を確認し、<code>config wlan interface 1 staff</code> で直します',
      '169.254.x.x になったら、VLAN 10 の DHCP に届いていません。WLC1 と SW1 の間のトランクが VLAN 10 を許可しているか、SW1 の <code>show interfaces trunk</code> で確認します',
    ],
    answer: [
      { dev: 'NOTE1', gui: '設定パネルで Wi-Fiパスワードを sample-pass1', apply: (d) => { d.wifi.password = 'sample-pass1'; } },
      { dev: 'WLC1', cli: ['show wlan summary', 'config wlan interface 1 staff', 'show client summary'] },
      { dev: 'SW1', cli: ['enable', 'show interfaces trunk', 'configure terminal', 'interface fa0/7', 'switchport trunk allowed vlan add 10', 'end'] },
    ],
  },
  {
    id: 'ws3-firewall',
    kind: '業務',
    level: 2,
    title: 'WS3 のファイアウォールで 443 だけ外へ出す',
    goal: [
      'PC1 は WS3 → 衛星 → インターネットにつながっている(DHCP)',
      'WS3 のファイアウォールで、PC1 から外へ出る TCP は <b>443(HTTPS)だけ</b>にする。80(HTTP)や 853 などは止める',
      'DNS(UDP 53)と ping は使えるままにする',
      'PC1 のコマンドプロンプトで <code>tnc www.google.com -Port 443</code> / <code>-Port 80</code> を試して確認',
    ],
    build(b) {
      const inet = b.add('internet', 1100, 120, 'インターネット');
      const sat = b.add('satellite', 850, 80, '衛星');
      const ws3 = b.add('ws3', 750, 260, 'WS3-1');
      const pc = b.pc('PC1', 620, 430);
      pc.ipMode = 'dhcp';
      b.link(pc, 'NIC', ws3, 'LAN');
      b.link(ws3, 'アンテナ', sat, '端末側');
      b.link(sat, '地上局側', inet, '回線');
    },
    checks: [
      { label: 'ファイアウォールが有効', test: (x) => x.dev('WS3-1').ws3.firewall.enabled },
      { label: 'TCP 443(www.google.com)は通る', test: (x) => x.tcp('PC1', '142.250.196.100', 443) },
      { label: 'TCP 80(www.google.com)は止まる', test: (x) => !x.tcp('PC1', '142.250.196.100', 80) },
      { label: 'TCP 853(8.8.8.8)も止まる(443 以外は全部)', test: (x) => !x.tcp('PC1', '8.8.8.8', 853) },
      { label: 'DNS の名前解決はできる', test: (x) => x.dns('PC1', 'www.google.com') },
      { label: 'ping 8.8.8.8 は通る', test: (x) => x.pingIp('PC1', '8.8.8.8') },
    ],
    hints: [
      'WS3 をクリック → 設定パネルの「ファイアウォール」。ルールは<b>上から順に</b>見て、最初に当たったものが使われます',
      '1行目に「TCP・許可・ポート 443」、2行目に「TCP・拒否・ポート空欄(全部)」',
      'IP の欄を空にすると「すべて」の意味になります。ping(ICMP)と DNS(UDP)は TCP のルールに当たりません',
    ],
    answer: [
      {
        dev: 'WS3-1',
        gui: 'ファイアウォールを有効にして、ルール1: TCP・許可・ポート 443〜443、ルール2: TCP・拒否・ポート空欄(IP はどちらも空欄)',
        apply: (d) => {
          d.ws3.firewall.enabled = true;
          d.ws3.firewall.rules = [
            { protocol: 'TCP', action: 'allow', srcStart: '', srcEnd: '', dstStart: '', dstEnd: '', portStart: 443, portEnd: 443 },
            { protocol: 'TCP', action: 'deny', srcStart: '', srcEnd: '', dstStart: '', dstEnd: '', portStart: 0, portEnd: 0 },
          ];
        },
      },
    ],
  },
];

// ---- 構成を作るヘルパー ----
function exBuilder(ids) {
  const port = (dev, name) => dev.ports.find((p) => p.name === name);
  const b = {
    dev: (name) => state.devices.find((d) => d.id === ids[name]),
    add(type, x, y, name) {
      const d = createDevice(type, x, y, name);
      ids[name] = d.id;
      return d;
    },
    pc(name, x, y, ip = '', mask = '', gw = '') {
      const d = b.add('pc', x, y, name);
      Object.assign(d.ports[0], { ip, mask });
      d.gateway = gw;
      return d;
    },
    server(name, x, y, ip, mask, gw, ports) {
      const d = b.add('server', x, y, name);
      Object.assign(d.ports[0], { ip, mask });
      d.gateway = gw;
      if (ports) d.openPorts = ports;
      return d;
    },
    sw: (name, x, y) => b.add('switch', x, y, name),
    l3sw: (name, x, y) => b.add('l3switch', x, y, name),
    // スイッチの管理用 IP(Vlan1)
    mgmt(sw, ip) {
      Object.assign(sw.svis.find((v) => v.vlan === 1), { ip, mask: '255.255.255.0', shutdown: false });
    },
    // 802.1X: PC の名前とパスワード / RADIUS サーバーの登録([[スイッチの IP, 共有キー]], [[ユーザー, パスワード, VLAN]])
    supplicant: (d, user, password) => Object.assign(d.dot1x, { enabled: true, user, password }),
    radius: (d, clients, users) => Object.assign(d.radius, {
      enabled: true,
      clients: clients.map(([ip, key]) => ({ ip, key })),
      users: users.map(([name, password, vlan = null]) => ({ name, password, vlan })),
    }),
    // SVI(interface vlan)に IP を付ける
    svi(sw, vlan, ip, mask) {
      sw.svis.push({ vlan, ip, mask, shutdown: false });
    },
    // MSW1(L3 スイッチ)─ trunk ─ SW1 ─ PC1(VLAN 10)・PC2(VLAN 20)
    l3Topo(gw2 = '192.168.20.1') {
      const msw = b.l3sw('MSW1', 700, 150);
      const sw = b.sw('SW1', 700, 320);
      b.link(msw, 'Fa0/1', sw, 'Fa0/8');
      b.vlan(sw, 10, 'SALES');
      b.vlan(sw, 20, 'ENG');
      b.trunk(msw, 'Fa0/1');
      b.trunk(sw, 'Fa0/8');
      b.access(sw, 'Fa0/1', 10);
      b.access(sw, 'Fa0/2', 20);
      b.svi(msw, 10, '192.168.10.1', '255.255.255.0');
      b.svi(msw, 20, '192.168.20.1', '255.255.255.0');
      b.link(b.pc('PC1', 570, 490, '192.168.10.11', '255.255.255.0', '192.168.10.1'), 'NIC', sw, 'Fa0/1');
      b.link(b.pc('PC2', 830, 490, '192.168.20.12', '255.255.255.0', gw2), 'NIC', sw, 'Fa0/2');
      return { msw, sw };
    },
    // PC1(VLAN 10)─ MSW1 = 2本 = MSW2 ─ PC2(VLAN 20)。どちらも L3 スイッチで、SVI と ip routing は設定済み
    l3Pair() {
      const side = (n, x, vlan, pc, ip) => {
        const m = b.l3sw(`MSW${n}`, x, n === 1 ? 110 : 270); // 斜めに置いて、2本のケーブルが重ならないようにする
        b.vlan(m, vlan, n === 1 ? 'SALES' : 'ENG');
        b.access(m, pc, vlan);
        b.svi(m, vlan, `192.168.${vlan}.1`, '255.255.255.0');
        m.ipRouting = true;
        b.link(b.pc(`PC${n}`, n === 1 ? x - 10 : x + 70, n === 1 ? 330 : 460, ip, '255.255.255.0', `192.168.${vlan}.1`), 'NIC', m, pc);
        return m;
      };
      const m1 = side(1, 560, 10, 'Fa0/1', '192.168.10.11');
      const m2 = side(2, 780, 20, 'Fa0/8', '192.168.20.12');
      b.link(m1, 'Fa0/7', m2, 'Fa0/1');
      b.link(m1, 'Fa0/8', m2, 'Fa0/2');
      return { m1, m2 };
    },
    // L3 の Port-channel(メンバーも no switchport)
    poL3(sw, pnames, group, mode, ip, mask) {
      pnames.forEach((n) => { port(sw, n).routed = true; });
      b.channel(sw, pnames, group, mode);
      Object.assign(sw.portChannels.find((p) => p.id === group), { ip, mask });
    },
    router: (name, x, y) => b.add('router', x, y, name),
    port,
    link(a, ap, c, cp) {
      connectPorts(a, port(a, ap).id, c, port(c, cp).id);
    },
    ip(dev, pname, ip, mask) {
      Object.assign(port(dev, pname), { ip, mask });
    },
    vlan(sw, id, name) {
      if (!sw.vlans.some((v) => v.id === id)) sw.vlans.push({ id, name });
      sw.vlans.sort((p, q) => p.id - q.id);
    },
    access(sw, pname, vlan) {
      Object.assign(port(sw, pname), { mode: 'access', accessVlan: vlan });
    },
    trunk(sw, pname, allowed = 'all', native = 1) {
      Object.assign(port(sw, pname), { mode: 'trunk', allowedVlans: allowed, nativeVlan: native });
    },
    subif(r, pname, num, vlan, ip, mask) {
      r.subinterfaces.push({ id: `sub${idCounter++}`, parentPort: port(r, pname).id, num, vlan, ip, mask });
    },
    net: (network, wildcard, area) => ({ network, wildcard, area }),
    // ACL を IOS の書き方で作る(例: ['deny host 192.168.1.20', 'permit any'])
    acl(r, name, type, lines) {
      const N = window.NetLogic;
      const acl = { name, type, named: !N.aclTypeOfNumber(name), entries: [] };
      lines.forEach((line, i) => {
        const [action, ...words] = line.split(/\s+/);
        acl.entries.push({ seq: (i + 1) * 10, action, ...N.parseAclEntry(type, words).entry });
      });
      r.acls.push(acl);
      return acl;
    },
    // PC1・PC2 ─ SW1 ─ R1 ─ Server(10.0.0.10。22/80/443 で待ち受け)
    aclTopo() {
      const sw = b.sw('SW1', 560, 270);
      const r1 = b.router('R1', 780, 140);
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '10.0.0.1', '255.255.255.0');
      b.link(sw, 'Fa0/8', r1, 'Gi0/0');
      b.link(b.pc('PC1', 450, 430, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', sw, 'Fa0/1');
      b.link(b.pc('PC2', 670, 430, '192.168.1.20', '255.255.255.0', '192.168.1.1'), 'NIC', sw, 'Fa0/2');
      b.link(b.server('Server', 1020, 320, '10.0.0.10', '255.255.255.0', '10.0.0.1', '22,80,443'), 'NIC', r1, 'Gi0/1');
      return { sw, r1 };
    },
    // LAN(192.168.1.0/24)─ R1 ─(203.0.113.0/29)─ ISP ─ 198.51.100.0/24。R1 は ISP へのデフォルトルートあり、ISP は LAN を知らない
    // serverInside: true なら LAN に WEB(192.168.1.100)、外に EXT-PC。false なら LAN に PC1・PC2、外に WEB
    dhcpPc(name, x, y) {
      const d = b.add('pc', x, y, name);
      d.ipMode = 'dhcp';
      return d;
    },
    pool(r, name, network, mask, gw, dns) {
      r.dhcp.pools.push({ name, network, mask, defaultRouter: gw || '', dns: dns ? [dns] : [], domain: '', lease: '' });
    },
    // PC1・PC2(DHCP)─ SW1 ─ R1 ─(10.0.12.0/30)─ R2 ─ SW2 ─ PC3(DHCP)
    // R2 が DHCP サーバー(LAN2 のプールあり)。R1 → R2 はデフォルトルート
    relayTopo(r2RouteBack = true) {
      const r1 = b.router('R1', 620, 130);
      const r2 = b.router('R2', 980, 130);
      const sw1 = b.sw('SW1', 620, 280);
      const sw2 = b.sw('SW2', 980, 280);
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '10.0.12.1', '255.255.255.252');
      b.ip(r2, 'Gi0/1', '10.0.12.2', '255.255.255.252');
      b.ip(r2, 'Gi0/0', '192.168.2.1', '255.255.255.0');
      b.link(r1, 'Gi0/1', r2, 'Gi0/1');
      b.link(sw1, 'Fa0/8', r1, 'Gi0/0');
      b.link(sw2, 'Fa0/8', r2, 'Gi0/0');
      r1.staticRoutes.push({ network: '0.0.0.0', mask: '0.0.0.0', nextHop: '10.0.12.2' });
      if (r2RouteBack) r2.staticRoutes.push({ network: '192.168.1.0', mask: '255.255.255.0', nextHop: '10.0.12.1' });
      r2.dhcp.excluded.push({ start: '192.168.2.1', end: '192.168.2.10' });
      b.pool(r2, 'LAN2', '192.168.2.0', '255.255.255.0', '192.168.2.1');
      b.link(b.dhcpPc('PC1', 520, 430), 'NIC', sw1, 'Fa0/1');
      b.link(b.dhcpPc('PC2', 720, 430), 'NIC', sw1, 'Fa0/2');
      b.link(b.dhcpPc('PC3', 980, 430), 'NIC', sw2, 'Fa0/1');
      return { r1, r2 };
    },
    // SW1 ─ SW2 ─ R1(DHCP サーバー 192.168.1.0/24)─ SV(10.0.0.10)
    snoopTopo() {
      const sw = b.sw('SW1', 460, 220);
      const sw2 = b.sw('SW2', 680, 260);
      const r1 = b.router('R1', 710, 90);
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '10.0.0.1', '255.255.255.0');
      r1.dhcp.excluded.push({ start: '192.168.1.1', end: '192.168.1.10' });
      b.pool(r1, 'LAN', '192.168.1.0', '255.255.255.0', '192.168.1.1', '10.0.0.10');
      b.link(sw, 'Fa0/8', sw2, 'Fa0/1');
      b.link(sw2, 'Fa0/8', r1, 'Gi0/0');
      b.link(b.server('SV', 860, 100, '10.0.0.10', '255.255.255.0', '10.0.0.1', '53,80'), 'NIC', r1, 'Gi0/1');
      return { sw, sw2, r1 };
    },
    // PC1・PC2 ─ SW1(管理用 192.168.1.2)─ R1
    sshTopo() {
      const sw = b.sw('SW1', 560, 270);
      const r1 = b.router('R1', 720, 120);
      b.mgmt(sw, '192.168.1.2');
      sw.ios.defaultGateway = '192.168.1.1';
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.link(sw, 'Fa0/8', r1, 'Gi0/0');
      b.link(b.pc('PC1', 480, 420, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', sw, 'Fa0/1');
      b.link(b.pc('PC2', 680, 420, '192.168.1.20', '255.255.255.0', '192.168.1.1'), 'NIC', sw, 'Fa0/3');
      return { sw, r1 };
    },
    // SSH を使えるようにしておく(vty の設定は別に入れる)
    sshOn(d, user, pass) {
      Object.assign(d.login, { domain: 'example.local', sshVer: 2, rsa: { bits: 2048, name: `${d.name}.example.local`, id: `${d.id}-2048-${Date.now()}` } });
      d.login.users.push({ name: user, priv: 15, pass, hash: '', kind: 'secret' });
    },
    // PC1 ─ SW1(管理用 192.168.1.2)─ R1 ─ SV(10.0.0.10。NTP と Syslog のサービス)
    logTopo() {
      const sw = b.sw('SW1', 520, 270);
      const r1 = b.router('R1', 680, 120);
      b.mgmt(sw, '192.168.1.2');
      sw.ios.defaultGateway = '192.168.1.1';
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '10.0.0.1', '255.255.255.0');
      b.link(sw, 'Fa0/8', r1, 'Gi0/0');
      b.link(b.pc('PC1', 460, 420, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', sw, 'Fa0/1');
      b.link(b.pc('PC2', 620, 420, '192.168.1.20', '255.255.255.0', '192.168.1.1'), 'NIC', sw, 'Fa0/3');
      const sv = b.server('SV', 850, 200, '10.0.0.10', '255.255.255.0', '10.0.0.1');
      Object.assign(sv.ntpd, { enabled: true, stratum: 1 });
      sv.syslogd.enabled = true;
      b.link(sv, 'NIC', r1, 'Gi0/1');
      return { sw, r1, sv };
    },
    // PC1 ─ SW1 ─ R1 ─ ISP(よその会社)、SW1 ─ SW2(他社製)
    discTopo() {
      const r1 = b.router('R1', 540, 120);
      const isp = b.router('ISP', 800, 120);
      const sw = b.sw('SW1', 540, 280);
      const sw2 = b.sw('SW2', 800, 330);
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '203.0.113.2', '255.255.255.252');
      b.ip(isp, 'Gi0/1', '203.0.113.1', '255.255.255.252');
      b.mgmt(sw, '192.168.1.2');
      b.mgmt(sw2, '192.168.1.3');
      sw2.maker = 'other';
      Object.assign(sw2.disc, { cdp: false, lldp: true });
      b.link(sw, 'Fa0/8', r1, 'Gi0/0');
      b.link(r1, 'Gi0/1', isp, 'Gi0/1');
      b.link(b.pc('PC1', 460, 430, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', sw, 'Fa0/1');
      b.link(sw, 'Fa0/5', sw2, 'Fa0/2');
      return { r1, isp, sw, sw2 };
    },
    // PC1 ─ SW1 ─ R1 ─ SV(TFTP / FTP)、SW1 ═ SW2 ─ PC2
    backupTopo() {
      const r1 = b.router('R1', 540, 120);
      const sw = b.sw('SW1', 540, 280);
      const sw2 = b.sw('SW2', 800, 330);
      const sv = b.server('SV', 790, 130, '10.0.0.10', '255.255.255.0', '10.0.0.1');
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '10.0.0.1', '255.255.255.0');
      b.mgmt(sw, '192.168.1.2');
      b.mgmt(sw2, '192.168.1.3');
      [sw, sw2].forEach((d) => { d.ios.defaultGateway = '192.168.1.1'; });
      b.link(r1, 'Gi0/1', sv, 'NIC');
      b.link(sw, 'Fa0/8', r1, 'Gi0/0');
      b.link(b.pc('PC1', 460, 430, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', sw, 'Fa0/1');
      b.link(sw, 'Fa0/7', sw2, 'Fa0/8');
      b.link(b.pc('PC2', 790, 460, '192.168.1.20', '255.255.255.0', '192.168.1.1'), 'NIC', sw2, 'Fa0/1');
      Object.assign(sv.filed, { tftp: true, ftp: true, users: [{ name: 'backup', pass: 'sample-pass1' }] });
      return { r1, sw, sw2, sv };
    },
    // 東京(PC1・PC2)─ R1 ═10 Mbps═ R2 ─ 大阪(PC3)。PC1 は音声とビデオ、PC2 はファイルを流し続ける
    qosTopo() {
      const sw = b.sw('SW1', 540, 280);
      const r1 = b.router('R1', 540, 120);
      const r2 = b.router('R2', 790, 120);
      const pc1 = b.pc('PC1', 460, 430, '192.168.1.10', '255.255.255.0', '192.168.1.1');
      const pc2 = b.pc('PC2', 620, 430, '192.168.1.20', '255.255.255.0', '192.168.1.1');
      const pc3 = b.pc('PC3', 790, 290, '192.168.2.10', '255.255.255.0', '192.168.2.1');
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '10.0.12.1', '255.255.255.252');
      b.ip(r2, 'Gi0/1', '10.0.12.2', '255.255.255.252');
      b.ip(r2, 'Gi0/0', '192.168.2.1', '255.255.255.0');
      r1.staticRoutes.push({ network: '192.168.2.0', mask: '255.255.255.0', nextHop: '10.0.12.2' });
      r2.staticRoutes.push({ network: '192.168.1.0', mask: '255.255.255.0', nextHop: '10.0.12.1' });
      [r1, r2].forEach((r) => { b.port(r, 'Gi0/1').speed = 10; });
      b.link(pc1, 'NIC', sw, 'Fa0/1');
      b.link(pc2, 'NIC', sw, 'Fa0/3');
      b.link(sw, 'Fa0/8', r1, 'Gi0/0');
      b.link(r1, 'Gi0/1', r2, 'Gi0/1');
      b.link(r2, 'Gi0/0', pc3, 'NIC');
      pc1.traffic.push({ kind: 'voice', ip: '192.168.2.10', kbps: 2000, mark: true }, { kind: 'video', ip: '192.168.2.10', kbps: 3000, mark: true });
      pc2.traffic.push({ kind: 'file', ip: '192.168.2.10', kbps: 20000, mark: false });
      return { sw, r1, r2, pc1, pc2, pc3 };
    },
    // DHCP スヌーピングを、VLAN 1 で動かしておく(R1 が受け取れるように、オプション82は付けない)
    snoopOn(sw, trustPort) {
      Object.assign(sw.snoop, { enabled: true, vlans: '1', option82: false });
      b.port(sw, trustPort).snoop = { trust: true, rate: null };
    },
    // 固定 IP のプリンター。MAC は見本用の番号(00:00:5e:00:53:xx)
    printer(x, y, sw, portName) {
      const prt = b.server('PRT', x, y, '192.168.1.5', '255.255.255.0', '192.168.1.1', '9100');
      prt.mac = '00:00:5e:00:53:05';
      b.link(prt, 'NIC', sw, portName);
      return prt;
    },
    // R1(Gi0/0 = 管理 192.168.1.0/24、.10 = VLAN 10、.20 = VLAN 20。DHCP あり)─ SW1 ─ WLC1(Fa0/7)・AP1(Fa0/1)。R1 の先に SV
    // branch: AP1 は置かない(支店側に別に置く)、noTrunk: WLC1 のポートを access のままにする
    wlanTopo(opt = {}) {
      const r1 = b.router('R1', 800, 110);
      const sw = b.sw('SW1', 640, 250);
      b.link(sw, 'Fa0/8', r1, 'Gi0/0');
      b.trunk(sw, 'Fa0/8');
      b.vlan(sw, 10, 'STAFF');
      b.vlan(sw, 20, 'GUEST');
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.subif(r1, 'Gi0/0', 10, 10, '192.168.10.1', '255.255.255.0');
      b.subif(r1, 'Gi0/0', 20, 20, '192.168.20.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '172.16.0.1', '255.255.255.0');
      b.link(b.server('SV', 1040, 110, '172.16.0.10', '255.255.255.0', '172.16.0.1', '80,443'), 'NIC', r1, 'Gi0/1');
      [['MGMT', '192.168.1'], ['STAFF', '192.168.10'], ['GUEST', '192.168.20']].forEach(([name, n]) => {
        r1.dhcp.excluded.push({ start: `${n}.1`, end: `${n}.10` });
        b.pool(r1, name, `${n}.0`, '255.255.255.0', `${n}.1`);
      });
      const wlc = b.add('wlc', 440, 160, 'WLC1');
      Object.assign(wlc.ports[0], { ip: '192.168.1.5', mask: '255.255.255.0' });
      wlc.gateway = '192.168.1.1';
      b.link(wlc, 'Gi1', sw, 'Fa0/7');
      if (!opt.noTrunk) b.trunk(sw, 'Fa0/7');
      if (!opt.branch) b.link(b.add('ap', 560, 400, 'AP1'), 'Gi0', sw, 'Fa0/1');
      const note = b.dhcpPc('NOTE1', opt.branch ? 1010 : 560, 550);
      note.conn = 'wifi';
      return { r1, sw, wlc, note };
    },
    // WLC1 に WLAN 1 を作って、VLAN につなぐ
    wlan(name, ssid, ifName, vlan) {
      const w = Object.assign(window.NetLogic.newWlan(1), { profile: ssid, ssid, psk: 'sample-pass1', enabled: true, iface: '1' });
      b.dev(name).wlc.interfaces.push({ id: 1, name: ifName, vlan });
      b.dev(name).wlc.wlans.push(w);
      return w;
    },
    noteWifi(name, ssid, password) {
      b.dev(name).wifi = { ssid, password };
    },
    natTopo(serverInside) {
      const sw = b.sw('SW1', 540, 280);
      const r1 = b.router('R1', 720, 140);
      const isp = b.router('ISP', 980, 140);
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '203.0.113.2', '255.255.255.248');
      b.ip(isp, 'Gi0/1', '203.0.113.1', '255.255.255.248');
      b.ip(isp, 'Gi0/0', '198.51.100.1', '255.255.255.0');
      b.link(sw, 'Fa0/8', r1, 'Gi0/0');
      b.link(r1, 'Gi0/1', isp, 'Gi0/1');
      r1.staticRoutes.push({ network: '0.0.0.0', mask: '0.0.0.0', nextHop: '203.0.113.1' });
      b.link(b.pc('PC1', 440, 440, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', sw, 'Fa0/1');
      if (serverInside) {
        b.link(b.server('WEB', 660, 440, '192.168.1.100', '255.255.255.0', '192.168.1.1', '80,443'), 'NIC', sw, 'Fa0/2');
        b.link(b.pc('EXT-PC', 1120, 330, '198.51.100.10', '255.255.255.0', '198.51.100.1'), 'NIC', isp, 'Gi0/0');
      } else {
        b.link(b.pc('PC2', 840, 440, '192.168.1.20', '255.255.255.0', '192.168.1.1'), 'NIC', sw, 'Fa0/2');
        b.link(b.server('WEB', 1120, 330, '198.51.100.10', '255.255.255.0', '198.51.100.1', '80,443'), 'NIC', isp, 'Gi0/0');
      }
      return { sw, r1, isp };
    },
    // EtherChannel のメンバーにする(Port-channel も作る)
    channel(sw, pnames, group, mode) {
      pnames.forEach((n) => { port(sw, n).channel = { group, mode }; });
      if (!sw.portChannels.some((p) => p.id === group)) sw.portChannels.push(window.NetLogic.newPortChannel(group, port(sw, pnames[0])));
    },
    // SW1・SW2・SW3 の三角形(VLAN 1)。PC1 は SW2、PC2 は SW3
    triangle() {
      const sw1 = b.sw('SW1', 800, 110);
      const sw2 = b.sw('SW2', 580, 290);
      const sw3 = b.sw('SW3', 1020, 290);
      b.link(sw1, 'Fa0/1', sw2, 'Fa0/8');
      b.link(sw1, 'Fa0/2', sw3, 'Fa0/1');
      b.link(sw2, 'Fa0/7', sw3, 'Fa0/2');
      b.link(b.pc('PC1', 480, 460, '192.168.1.10', '255.255.255.0'), 'NIC', sw2, 'Fa0/1');
      b.link(b.pc('PC2', 1130, 460, '192.168.1.20', '255.255.255.0'), 'NIC', sw3, 'Fa0/8');
      return { sw1, sw2, sw3 };
    },
    // SW1(ルート)・SW2・SW3 の三角形。PC1 ─ SW2、PC2 ─ SW3
    guardTopo() {
      const sw1 = b.sw('SW1', 660, 110);
      const sw2 = b.sw('SW2', 560, 270);
      const sw3 = b.sw('SW3', 780, 270);
      b.link(sw1, 'Fa0/1', sw2, 'Fa0/8');
      b.link(sw1, 'Fa0/2', sw3, 'Fa0/1');
      b.link(sw2, 'Fa0/7', sw3, 'Fa0/2');
      b.link(b.pc('PC1', 520, 440, '192.168.1.10', '255.255.255.0'), 'NIC', sw2, 'Fa0/1');
      b.link(b.pc('PC2', 840, 440, '192.168.1.20', '255.255.255.0'), 'NIC', sw3, 'Fa0/8');
      sw1.stp.priorities[1] = 24576;
      sw2.stp.priorities[1] = 28672;
      return { sw1, sw2, sw3 };
    },
    stpPort(sw, pname, conf) {
      b.port(sw, pname).stp = { portfast: false, bpduguard: false, cost: null, priority: 128, ...conf };
    },
    // SW1(Fa0/7・Fa0/8)═ SW2(Fa0/1・Fa0/2)の2本。PC1・PC2 は VLAN 10
    ecTopo() {
      const sw1 = b.sw('SW1', 600, 200);
      const sw2 = b.sw('SW2', 980, 200);
      b.link(sw1, 'Fa0/7', sw2, 'Fa0/1');
      b.link(sw1, 'Fa0/8', sw2, 'Fa0/2');
      [[sw1, 'Fa0/1'], [sw2, 'Fa0/8']].forEach(([sw, pn]) => {
        b.vlan(sw, 10, 'SALES');
        b.access(sw, pn, 10);
      });
      b.link(b.pc('PC1', 500, 420, '192.168.10.11', '255.255.255.0'), 'NIC', sw1, 'Fa0/1');
      b.link(b.pc('PC2', 1080, 420, '192.168.10.12', '255.255.255.0'), 'NIC', sw2, 'Fa0/8');
      return { sw1, sw2 };
    },
    // PC1・PC2(VLAN 10)─ SW1 = 2本 = SW2 ─ SV1・SV2(VLAN 20)。VLAN の間は SW1 につないだ R1 が通す
    lbTopo() {
      const r1 = b.router('R1', 640, 70);
      const sw1 = b.sw('SW1', 600, 220);
      const sw2 = b.sw('SW2', 790, 430);
      b.ip(r1, 'Gi0/0', '192.168.10.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '192.168.20.1', '255.255.255.0');
      [sw1, sw2].forEach((sw) => {
        b.vlan(sw, 10, 'PC');
        b.vlan(sw, 20, 'SERVER');
      });
      b.link(r1, 'Gi0/0', sw1, 'Fa0/1');
      b.link(r1, 'Gi0/1', sw1, 'Fa0/2');
      [['Fa0/1', 10], ['Fa0/2', 20], ['Fa0/3', 10], ['Fa0/4', 10]].forEach(([p, v]) => b.access(sw1, p, v));
      [1, 2].forEach((n) => {
        b.link(b.pc(`PC${n}`, 440 + n * 100, 400, `192.168.10.1${n}`, '255.255.255.0', '192.168.10.1'), 'NIC', sw1, `Fa0/${n + 2}`);
        b.access(sw2, `Fa0/${n + 2}`, 20);
        b.link(b.server(`SV${n}`, 650 + n * 110, 600, `192.168.20.2${n}`, '255.255.255.0', '192.168.20.1'), 'NIC', sw2, `Fa0/${n + 2}`);
      });
      [[sw1, ['Fa0/7', 'Fa0/8'], 'active'], [sw2, ['Fa0/1', 'Fa0/2'], 'passive']].forEach(([sw, ports, mode]) => {
        ports.forEach((p) => b.trunk(sw, p));
        b.channel(sw, ports, 1, mode);
      });
      b.link(sw1, 'Fa0/7', sw2, 'Fa0/1');
      b.link(sw1, 'Fa0/8', sw2, 'Fa0/2');
      return { r1, sw1, sw2 };
    },
    // PC1・PC2 ─ SW1 ─ R1(.2)・R2(.3)─ R3 ─ SV。OSPF は設定済み(LAN 側は passive)
    // R1(VLAN 10 と 20 のゲートウェイと DHCP)─ trunk ─ SW1
    voiceTopo(x = 680) {
      const r1 = b.router('R1', x, 110);
      const sw = b.sw('SW1', x, 250);
      b.vlan(sw, 10, 'DATA');
      b.link(r1, 'Gi0/0', sw, 'Fa0/8');
      b.trunk(sw, 'Fa0/8');
      [[10, 'DATA'], [20, 'VOICE']].forEach(([v, name]) => {
        b.subif(r1, 'Gi0/0', v, v, `192.168.${v}.1`, '255.255.255.0');
        b.pool(r1, name, `192.168.${v}.0`, '255.255.255.0', `192.168.${v}.1`);
        r1.dhcp.excluded.push({ start: `192.168.${v}.1`, end: `192.168.${v}.10` });
      });
      return { r1, sw };
    },
    // 1つの席: スイッチ ─ IP 電話 TELn(内線 10n)─ PCn。ポートは VLAN 10
    phoneSeat(sw, pname, n, x) {
      const t = b.add('phone', x, 380, `TEL${n}`);
      t.ext = `10${n}`;
      b.access(sw, pname, 10);
      b.link(sw, pname, t, 'SW');
      b.link(t, 'PC', b.dhcpPc(`PC${n}`, x, 500), 'NIC');
      return t;
    },
    // R1・R2・R3 が同じスイッチにつながる。PC1 ─ R1、PC3 ─ R3
    ospfLan() {
      const sw = b.sw('SW1', 680, 260);
      const core = b.net('10.0.0.0', '0.0.0.255', 0);
      const rs = [[560, 110], [800, 110], [680, 420]].map(([x, y], i) => {
        const n = i + 1;
        const r = b.router(`R${n}`, x, y);
        b.ip(r, 'Gi0/0', `10.0.0.${n}`, '255.255.255.0');
        b.ip(r, 'Gi0/1', `192.168.${n}.1`, '255.255.255.0');
        b.ospf(r, { routerId: `${n}.${n}.${n}.${n}`, networks: [core, b.net(`192.168.${n}.0`, '0.0.0.255', 0)], passive: ['Gi0/1'] });
        b.link(r, 'Gi0/0', sw, `Fa0/${n + 5}`);
        return r;
      });
      b.link(b.pc('PC1', 560, 480, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', rs[0], 'Gi0/1');
      b.link(b.pc('PC3', 800, 480, '192.168.3.10', '255.255.255.0', '192.168.3.1'), 'NIC', rs[2], 'Gi0/1');
      return { sw, rs };
    },
    // R1 ─ 10 Mbps の直結 ─ R2、R1 ─ R3 ─ R2(1 Gbps)。PC1 ─ R1、SV ─ R2
    ospfTriangle() {
      const r1 = b.router('R1', 560, 280);
      const r2 = b.router('R2', 800, 280);
      const r3 = b.router('R3', 680, 120);
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '10.0.12.1', '255.255.255.252');
      b.ip(r1, 'Gi0/2', '10.0.13.1', '255.255.255.252');
      b.ip(r2, 'Gi0/0', '172.16.0.1', '255.255.255.0');
      b.ip(r2, 'Gi0/1', '10.0.12.2', '255.255.255.252');
      b.ip(r2, 'Gi0/2', '10.0.23.2', '255.255.255.252');
      b.ip(r3, 'Gi0/1', '10.0.13.2', '255.255.255.252');
      b.ip(r3, 'Gi0/2', '10.0.23.1', '255.255.255.252');
      port(r1, 'Gi0/1').speed = 10;
      port(r2, 'Gi0/1').speed = 10;
      const core = b.net('10.0.0.0', '0.0.255.255', 0);
      b.ospf(r1, { routerId: '1.1.1.1', networks: [core, b.net('192.168.1.0', '0.0.0.255', 0)], passive: ['Gi0/0'] });
      b.ospf(r2, { routerId: '2.2.2.2', networks: [core, b.net('172.16.0.0', '0.0.0.255', 0)], passive: ['Gi0/0'] });
      b.ospf(r3, { routerId: '3.3.3.3', networks: [core] });
      b.link(r1, 'Gi0/1', r2, 'Gi0/1');
      b.link(r1, 'Gi0/2', r3, 'Gi0/1');
      b.link(r3, 'Gi0/2', r2, 'Gi0/2');
      b.link(b.pc('PC1', 560, 450, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', r1, 'Gi0/0');
      b.link(b.server('SV', 800, 450, '172.16.0.10', '255.255.255.0', '172.16.0.1', '80'), 'NIC', r2, 'Gi0/0');
      return { r1, r2, r3 };
    },
    // PC1 ─ SW1 ─ R1 = 光(Gi0/1)と衛星(Gi0/2)= R2 ─ SV
    twoLines() {
      const sw = b.sw('SW1', 560, 330);
      const r1 = b.router('R1', 560, 180);
      const r2 = b.router('R2', 800, 180);
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '10.0.12.1', '255.255.255.252');
      b.ip(r1, 'Gi0/2', '10.0.99.1', '255.255.255.252');
      b.ip(r2, 'Gi0/0', '192.168.2.1', '255.255.255.0');
      b.ip(r2, 'Gi0/1', '10.0.12.2', '255.255.255.252');
      b.ip(r2, 'Gi0/2', '10.0.99.2', '255.255.255.252');
      [r1, r2].forEach((r) => {
        port(r, 'Gi0/1').description = 'HIKARI';
        port(r, 'Gi0/2').description = 'SATELLITE';
      });
      b.link(r1, 'Gi0/0', sw, 'Fa0/8');
      b.link(r1, 'Gi0/1', r2, 'Gi0/1');
      b.link(r1, 'Gi0/2', r2, 'Gi0/2');
      b.link(b.pc('PC1', 560, 480, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', sw, 'Fa0/1');
      b.link(b.server('SV', 800, 340, '192.168.2.10', '255.255.255.0', '192.168.2.1', '80'), 'NIC', r2, 'Gi0/0');
      return { sw, r1, r2 };
    },
    hsrpTopo(gw) {
      const sw = b.sw('SW1', 780, 420);
      const r1 = b.router('R1', 640, 260);
      const r2 = b.router('R2', 940, 260);
      const r3 = b.router('R3', 790, 90);
      b.ip(r1, 'Gi0/0', '192.168.1.2', '255.255.255.0');
      b.ip(r2, 'Gi0/0', '192.168.1.3', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '10.0.13.1', '255.255.255.252');
      b.ip(r3, 'Gi0/1', '10.0.13.2', '255.255.255.252');
      b.ip(r2, 'Gi0/1', '10.0.23.1', '255.255.255.252');
      b.ip(r3, 'Gi0/2', '10.0.23.2', '255.255.255.252');
      b.ip(r3, 'Gi0/0', '172.16.0.1', '255.255.255.0');
      const lan = b.net('192.168.1.0', '0.0.0.255', 0);
      const core = b.net('10.0.0.0', '0.0.255.255', 0);
      b.ospf(r1, { routerId: '1.1.1.1', networks: [lan, core], passive: ['Gi0/0'] });
      b.ospf(r2, { routerId: '2.2.2.2', networks: [lan, core], passive: ['Gi0/0'] });
      b.ospf(r3, { routerId: '3.3.3.3', networks: [core, b.net('172.16.0.0', '0.0.0.255', 0)], passive: ['Gi0/0'] });
      b.link(r1, 'Gi0/0', sw, 'Fa0/7');
      b.link(r2, 'Gi0/0', sw, 'Fa0/8');
      b.link(r1, 'Gi0/1', r3, 'Gi0/1');
      b.link(r2, 'Gi0/1', r3, 'Gi0/2');
      b.link(b.server('SV', 1080, 100, '172.16.0.10', '255.255.255.0', '172.16.0.1', '80'), 'NIC', r3, 'Gi0/0');
      b.link(b.pc('PC1', 680, 570, '192.168.1.11', '255.255.255.0', gw), 'NIC', sw, 'Fa0/1');
      b.link(b.pc('PC2', 880, 570, '192.168.1.12', '255.255.255.0', gw), 'NIC', sw, 'Fa0/2');
      return { sw, r1, r2, r3 };
    },
    hsrp(r, pname, group, vip, cfg) {
      const N = window.NetLogic;
      port(r, pname).hsrp = { version: 1, groups: [Object.assign(N.newHsrpGroup(group), { vip }, cfg)] };
    },
    // ルーターのポートに IPv6 を付ける。addrs: ['2001:db8:1::1/64']、ll: リンクローカル
    v6(r, pname, addrs, ll) {
      port(r, pname).v6 = Object.assign(window.NetLogic.newV6If(), {
        addrs: addrs.map((t) => ({ ip: t.split('/')[0], len: Number(t.split('/')[1]), eui: false })), linkLocal: ll || '',
      });
    },
    v6Host(d, ip, gateway) {
      d.v6 = { mode: 'static', ip, len: 64, gateway };
    },
    // PC1(自動設定)─ SW1 ─ R1 ─(2001:db8:12::/64)─ R2 ─ SV(2001:db8:2::10)。アドレスは設定済み
    v6Topo(gw) {
      const sw = b.sw('SW1', 540, 300);
      const r1 = b.router('R1', 680, 150);
      const r2 = b.router('R2', 960, 150);
      b.link(r1, 'Gi0/0', sw, 'Fa0/8');
      b.link(r1, 'Gi0/1', r2, 'Gi0/1');
      b.v6(r1, 'Gi0/0', ['2001:db8:1::1/64'], 'fe80::1');
      b.v6(r1, 'Gi0/1', ['2001:db8:12::1/64'], 'fe80::1');
      b.v6(r2, 'Gi0/1', ['2001:db8:12::2/64'], 'fe80::2');
      b.v6(r2, 'Gi0/0', ['2001:db8:2::1/64'], 'fe80::2');
      b.link(b.pc('PC1', 460, 460), 'NIC', sw, 'Fa0/1');
      const sv = b.server('SV', 1060, 330, '', '', '', '80');
      b.v6Host(sv, '2001:db8:2::10', gw);
      b.link(sv, 'NIC', r2, 'Gi0/0');
      return { r1, r2 };
    },
    ospf(r, cfg) {
      r.ospf = Object.assign(newOspf(1), cfg);
    },
    // R1 ─ R2 ─ R3(リンクは /30。LAN 側は 192.168.1.1 / 192.168.3.1)
    chain3() {
      const r1 = b.router('R1', 560, 180);
      const r2 = b.router('R2', 800, 120);
      const r3 = b.router('R3', 1040, 180);
      b.link(r1, 'Gi0/1', r2, 'Gi0/1');
      b.link(r2, 'Gi0/2', r3, 'Gi0/1');
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '10.0.12.1', '255.255.255.252');
      b.ip(r2, 'Gi0/1', '10.0.12.2', '255.255.255.252');
      b.ip(r2, 'Gi0/2', '10.0.23.1', '255.255.255.252');
      b.ip(r3, 'Gi0/1', '10.0.23.2', '255.255.255.252');
      b.ip(r3, 'Gi0/0', '192.168.3.1', '255.255.255.0');
      return { r1, r2, r3 };
    },
  };
  return b;
}

// ---- 採点用のヘルパー(機器は問題を作ったときの名前で引く。hostname で名前を変えても大丈夫) ----
function exContext(ids) {
  const N = window.NetLogic;
  const dev = (name) => state.devices.find((d) => d.id === ids[name]);
  const port = (name, pname) => dev(name).ports.find((p) => p.name === pname);
  const all = () => [state.devices, state.connections];
  const x = {
    dev,
    port,
    hostIp: (name, ip, mask) => port(name, 'NIC').ip === ip && port(name, 'NIC').mask === mask,
    ping: (a, c) => N.pingCheck(...all(), dev(a).id, dev(c).id).success,
    pingIp: (a, ip) => N.pingIp(...all(), dev(a).id, ip, 1).success,
    tcp: (a, ip, p) => N.tcpTest(...all(), dev(a).id, ip, p).success,
    dns: (a, name) => Boolean(N.nslookup(...all(), dev(a).id, name).success),
    vlanName: (sw, id) => ((dev(sw).vlans.find((v) => v.id === id) || {}).name || ''),
    access: (sw, pname, vlan) => port(sw, pname).mode === 'access' && port(sw, pname).accessVlan === vlan,
    trunk: (sw, pname) => port(sw, pname).mode === 'trunk',
    psec(sw, pname, max, violation) {
      const s = port(sw, pname).psec;
      return Boolean(s && s.enabled && s.max === max && s.violation === violation);
    },
    // 802.1X のポートか(auto + 認証する側の役)/ 何で開いているか(閉じていれば空)/ RADIUS に聞いて通るか
    dot1x(sw, pname) {
      const d = port(sw, pname).dot1x;
      return Boolean(d && d.control === 'auto' && d.pae);
    },
    // DHCP スヌーピング: その VLAN で動いているか / 信頼ポートの一覧 / ケーブルがつながっているか
    snooping: (sw, vlan) => N.snoopOn(dev(sw), vlan),
    trusted: (sw) => dev(sw).ports.filter((p) => N.snoopTrusted(dev(sw), p)).map((p) => p.name).join(','),
    // IP ソースガード: そのポートで働いているか / その IP がポートの表にあるか
    sourceGuard: (sw, port) => N.ipsgRows(state.devices, dev(sw)).some((r) => r.port.name === port && r.mode === 'active'),
    sourceBound: (sw, ip, port) => N.ipsgTable(state.devices, dev(sw)).some((r) => r.port.name === port && r.ip === ip),
    // ARP の検査: その VLAN で動いているか / 信頼ポートの一覧 / IP と MAC の組を ARP ACL で許可しているか / 嘘の ARP を流しているか
    arpCheck: (sw, vlan) => N.daiOn(dev(sw), vlan),
    arpTrusted: (sw) => dev(sw).ports.filter((p) => N.daiTrusted(dev(sw), p)).map((p) => p.name).join(','),
    arpPermit: (sw, ip, mac) => dev(sw).arpAcls.some((a) => a.entries.some((e) => e.action === 'permit' && e.mac === mac && N.wildcardMatch(ip, e.ip, e.wc))),
    spoofing: (name, ip) => dev(name).arpSpoof.enabled && dev(name).arpSpoof.ip === ip,
    // 動いている SSH のバージョン / telnet・SSH でログインできるか({ ok, priv, stage, why })
    sshVer: (name) => N.sshVersion(dev(name)),
    login: (a, ip, proto, user, pass) => N.loginTry(...all(), dev(a).id, ip, proto, user, pass),
    // NTP で合わせている相手(していなければ空)/ ログに日付と時刻が付くか / ログがサーバーに届くか / UDP のその番号が届くか
    ntpRef(name) {
      const s = N.ntpState(dev(name));
      return s && s.synced ? s.ref : '';
    },
    logStamp(name) {
      const s = dev(name).logging.stamp;
      return Boolean(s && s.kind === 'datetime' && s.msec);
    },
    logTo(name, ip) {
      const l = dev(name).logging;
      return l.on && l.trap !== null && l.hosts.includes(ip) && N.syslogProbe(...all(), dev(name), ip).ok;
    },
    // CDP / LLDP: 一覧に、この機器が全部出るか
    seen: (name, proto, list) => { const s = N.discNeighbors(...all(), dev(name).id, proto).map((n) => n.name); return list.every((n) => s.includes(n)); },
    // 設定のバックアップ: ファイルにこの行が全部あるか / 今つなげるか
    fileHas: (name, file, lines) => { const f = N.fileOf(dev(name), file); return Boolean(f) && lines.every((l) => f.lines.includes(l)); },
    fileAsk: (name, proto, ip) => N.fileAsk(...all(), dev(name), { proto, ip, op: 'put', name: 'x', ...dev(name).ftpc }),
    // QoS: その PC が流している通信の結果 / ポリシーの中のクラス
    flow: (name, kind) => N.qosRun(...all()).flows.find((f) => f.hostId === dev(name).id && f.row.kind === kind) || { ok: false },
    policyClass: (name, policy, cls) => (((dev(name).qos.policies.find((p) => p.name === policy) || {}).classes || []).find((c) => c.name === cls)) || {},
    // SNMP: a から ip の機器に聞けるか / トラップがサーバーに届くか
    snmp: (a, ip, community) => N.snmpAsk(...all(), dev(a).id, ip, community),
    trapTo(name, ip, kinds, version) {
      const s = dev(name).snmp;
      const h = s.hosts.find((y) => y.ip === ip);
      return Boolean(h) && (!version || h.version === version) && kinds.every((k) => s.traps.includes(k)) && N.snmpTrapProbe(...all(), dev(name), ip).ok;
    },
    udpArrives: (name, ip, p) => N.udpProbe(...all(), dev(name).id, ip, p).arrived,
    linked: (name, pname) => N.portStatus(...all(), dev(name).id, port(name, pname).id) === 'up',
    dot1xBy(sw, pname) {
      const s = (N.dot1xPorts(...all(), dev(sw).id).find((p) => p.port.name === pname) || {}).st;
      return s && !s.blocked ? s.by : '';
    },
    radius(sw, user, password) {
      const { answer } = N.radiusAsk(...all(), dev(sw), user, password);
      return Boolean(answer && answer.accept);
    },
    radiusConf: (name) => [...dev(name).radius.clients.map((c) => `${c.ip}/${c.key}`), ...dev(name).radius.users.map((u) => `${u.name}/${u.password}`)].join(' '),
    secureMac: (sw, pname, mac, type) => ((port(sw, pname).psec || {}).macs || []).some((m) => m.mac === mac && m.type === type),
    allowed(sw, pname) {
      const s = N.parseVlanList(port(sw, pname).allowedVlans);
      return s === 'all' || !s ? String(s) : [...s].sort((p, q) => p - q).join(',');
    },
    allowsVlan(sw, pname, vlan) {
      const s = N.parseVlanList(port(sw, pname).allowedVlans);
      return s === 'all' || Boolean(s && s.has(vlan));
    },
    subif: (r, vlan, ip, mask) => dev(r).subinterfaces.some((s) => s.vlan === vlan && s.ip === ip && s.mask === mask),
    route: (r, network, mask, nextHop) => dev(r).staticRoutes.some((s) => s.network === network && s.mask === mask && (!nextHop || s.nextHop === nextHop)),
    // その IP 宛てに今使うネクストホップ / 静的ルートの AD(無ければ null)/ OSPF が動いているインターフェース
    via(r, ip) {
      const hit = N.routingTable(...all(), dev(r).id).filter((e) => N.ipInNetwork(ip, e.network, e.mask)).sort((p, q) => N.maskLength(q.mask) - N.maskLength(p.mask));
      const top = hit.filter((e) => e.mask === hit[0].mask);
      return top.length === 1 ? top[0].nextHop || '' : top.map((e) => e.nextHop).join(',');
    },
    routeAd(r, network, nextHop) {
      const s = dev(r).staticRoutes.find((e) => e.network === network && e.nextHop === nextHop);
      return s ? N.staticAd(s) : null;
    },
    // IP 電話: 今いる VLAN / 内線へかけた結果 / もらったアドレスの前半
    phone: (name) => N.phoneInfo(...all(), dev(name).id),
    call: (name, ext) => N.phoneCall(...all(), dev(name).id, ext),
    gotNet: (name, head) => Boolean(dev(name).dhcpInfo && dev(name).dhcpInfo.ok) && dev(name).ports[0].ip.startsWith(head),
    ospfIf: (r, ifName) => N.ospfInfo(...all(), dev(r).id).interfaces.find((i) => i.ifName === ifName) || null,
    rid: (r) => N.ospfInfo(...all(), dev(r).id).routerId,
    nbrs: (r) => N.ospfInfo(...all(), dev(r).id).neighbors.length,
    passive: (r, ifName) => Boolean(dev(r).ospf && (dev(r).ospf.passive || []).includes(ifName)),
    areaOf(r, ip) {
      const o = dev(r).ospf;
      const n = o && o.networks.find((k) => N.wildcardMatch(ip, k.network, k.wildcard));
      return n ? String(n.area) : null;
    },
    hsrp: (r, ifName, group) => N.hsrpInfo(...all(), dev(r).id).list.find((g) => g.ifName === ifName && g.group === group) || {},
    // もし fn のように変わったら(ケーブル断など)、a → c に ping が通るか。今の構成は変えない
    pingIf(fn, a, c) {
      const s = JSON.parse(JSON.stringify({ devices: state.devices, connections: state.connections }));
      fn((name) => s.devices.find((d) => d.id === ids[name]));
      N.updateHsrp(s.devices, s.connections);
      return N.pingCheck(s.devices, s.connections, dev(a).id, dev(c).id).success;
    },
    ping6: (a, ip) => N.ping6(...all(), dev(a).id, ip).success,
    v6If: (r, ifName) => N.v6Interfaces(...all(), dev(r).id).find((i) => i.ifName === ifName) || { ll: '', addrs: [] },
    v6Has: (r, ifName, ip, len) => x.v6If(r, ifName).addrs.some((a) => a.ip === ip && a.len === len),
    v6Info: (name) => N.v6HostInfo(...all(), dev(name).id),
    v6Route: (r, prefix, len) => N.v6Routes(...all(), dev(r).id).list.find((e) => e.code === 'S' && N.fmt6(e.prefix) === prefix && e.len === len) || null,
    svi: (sw, vlan, ip, mask) => dev(sw).svis.some((v) => v.vlan === vlan && v.ip === ip && v.mask === mask && !v.shutdown),
    sviUp: (sw, vlan) => N.portStatus(...all(), dev(sw).id, `vlan${vlan}`) === 'up',
    routes: (sw) => N.canRoute(dev(sw)),
    routedPort: (sw, pname, ip, mask) => Boolean(port(sw, pname).routed) && port(sw, pname).ip === ip && port(sw, pname).mask === mask,
    // その IP 宛てのルートを持っているか(直接接続・静的・OSPF のどれでも)
    hasRoute: (r, ip) => N.routingTable(...all(), dev(r).id).some((e) => N.ipInNetwork(ip, e.network, e.mask)),
    acl: (r, name) => N.findAcl(dev(r), name),
    aclPermits: (r, name, pkt) => Boolean(N.findAcl(dev(r), name)) && N.aclEvaluate(dev(r), name, pkt).permit,
    stp: (sw, vlan) => N.stpInfo(...all(), dev(sw).id).find((v) => v.vlan === vlan),
    isRoot: (sw, vlan) => Boolean((x.stp(sw, vlan) || {}).isRoot),
    guards: (sw, pname) => N.stpPortGuards(dev(sw), port(sw, pname)),
    stpPrio: (sw, vlan) => (Number.isInteger(dev(sw).stp.priorities[vlan]) ? dev(sw).stp.priorities[vlan] : 32768),
    stpRole(sw, pname, vlan) {
      const v = x.stp(sw, vlan);
      const p = v && v.ports.find((q) => q.name === pname);
      return p ? p.role : null;
    },
    noBlocked: (sws, vlan) => sws.every((n) => (x.stp(n, vlan) || { ports: [] }).ports.every((p) => p.state !== 'BLK')),
    ec: (sw, group) => N.etherChannelInfo(...all(), dev(sw).id).find((g) => g.group === group) || { members: [], protocol: '-' },
    bundled: (sw, group, n) => x.ec(sw, group).up === true && x.ec(sw, group).members.filter((m) => m.flag === 'P').length >= n,
    po: (sw, group) => dev(sw).portChannels.find((p) => p.id === group) || {},
    poIp: (sw, group, ip, mask) => x.po(sw, group).ip === ip && x.po(sw, group).mask === mask,
    lbMethod: (sw) => N.ecMethod(dev(sw)),
    // PC・サーバーの通信が、束のどの線から出ているか(使われている線の名前)
    lbPorts: (sw, group) => [...new Set(N.ecFlows(...all(), dev(sw).id).list.filter((f) => f.group === group).map((f) => f.port))],
    // DHCP でもらえたか(net を渡すと、そのネットワークのアドレスか・min 以上かも見る)
    dhcpGot(name, network, mask, min) {
      const d = dev(name);
      const ip = d.ports[0].ip;
      if (!(d.ipMode === 'dhcp' && d.dhcpInfo && d.dhcpInfo.ok)) return false;
      if (network && !N.ipInNetwork(ip, network, mask)) return false;
      return !min || N.ipToInt(ip) >= N.ipToInt(min);
    },
    dhcpPool: (r, network) => (dev(r).dhcp.pools || []).find((p) => p.network === network) || null,
    dhcpExcl(r, ip) {
      const n = N.ipToInt(ip);
      return dev(r).dhcp.excluded.some((e) => n >= N.ipToInt(e.start) && n <= N.ipToInt(e.end));
    },
    helper: (r, pname) => (port(r, pname).helpers || []).slice(),
    dnsOf: (name) => N.hostDnsServer(dev(name)),
    wlan: (name, ssid) => dev(name).wlc.wlans.find((w) => w.ssid === ssid) || {},
    wlanVlan(name, ssid) {
      const w = x.wlan(name, ssid);
      return w.id ? N.wlanVlan(dev(name), w) : null;
    },
    // その AP が登録している WLC の名前 / その端末がつながっている AP の名前(なければ空)
    joined: (name) => ((N.airInfo(...all()).joins.get(dev(name).id) || {}).wlc || {}).name || '',
    onAp(name) {
      const a = N.wifiAssociate(...all(), dev(name));
      return a && a.ok && a.ap ? a.ap.name : '';
    },
  };
  return x;
}

// ---- 画面 ----
let exActive = null; // { id, ids, hint, showAnswer, results }

function exStore() {
  try {
    return JSON.parse(localStorage.getItem(EXERCISE_STORE)) || {};
  } catch (e) {
    return {};
  }
}

function exSave(patch) {
  const s = Object.assign(exStore(), patch);
  try {
    localStorage.setItem(EXERCISE_STORE, JSON.stringify(s));
  } catch (e) { /* 保存できなくても続ける */ }
}

function exFind(id) {
  return EXERCISES.find((e) => e.id === id);
}

function exStars(n) {
  return '★'.repeat(n) + '☆'.repeat(3 - n);
}

function openExerciseList() {
  const cleared = new Set(exStore().cleared || []);
  const modal = document.getElementById('ex-list-modal');
  const rows = EXERCISES.map((e, i) => `
    <button class="ex-item" data-id="${e.id}">
      <span class="ex-num">${i + 1}</span>
      <span class="ex-kind kind-${e.kind}">${e.kind}</span>
      <span class="ex-title">${escapeHtml(e.title)}</span>
      <span class="ex-level" title="難しさ">${exStars(e.level)}</span>
      <span class="ex-done">${cleared.has(e.id) ? '✅' : ''}</span>
    </button>`).join('');
  modal.querySelector('.ex-list').innerHTML = rows;
  modal.classList.remove('hidden');
  modal.querySelectorAll('.ex-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      modal.classList.add('hidden');
      startExercise(btn.dataset.id);
    });
  });
}

async function startExercise(id, skipConfirm) {
  const ex = exFind(id);
  if (!ex) return;
  if (!skipConfirm && state.devices.length > 0
    && !(await askConfirm(`今の構成を破棄して、練習問題「${ex.title}」を読み込みますか？(必要なら先に「書き出し」で保存してください)`, '問題を読み込む'))) return;
  state = { devices: [], connections: [] };
  idCounter = 1;
  selectedDeviceId = null;
  pendingPort = null;
  pendingPingDevice = null;
  Object.keys(consoleState).forEach((k) => delete consoleState[k]);
  window.NetLogic.clearNatTranslations();
  window.NetLogic.clearAclMatches();
  const ids = {};
  ex.build(exBuilder(ids));
  if (typeof refreshDhcp === 'function') refreshDhcp();
  exActive = { id, ids, hint: 0, showAnswer: false, results: null };
  exSave({ active: { id, ids } });
  setMode('select');
  render();
  renderExercisePanel();
  const wrap = document.getElementById('canvas-wrap');
  if (wrap) wrap.scrollTo(0, 0);
  autoSave();
  log(`📝 練習問題「${ex.title}」を読み込みました。左上の問題文を見ながら設定して、「採点」を押してください`);
}

function gradeExercise() {
  const ex = exFind(exActive.id);
  if (typeof refreshDhcp === 'function') refreshDhcp();
  const ctx = exContext(exActive.ids);
  exActive.results = ex.checks.map((c) => {
    try {
      return Boolean(c.test(ctx));
    } catch (e) {
      return false;
    }
  });
  const ok = exActive.results.filter(Boolean).length;
  if (ok === ex.checks.length) {
    const cleared = new Set(exStore().cleared || []);
    cleared.add(ex.id);
    exSave({ cleared: [...cleared] });
    log(`🎉 練習問題「${ex.title}」クリア!`);
  } else {
    log(`📝 採点: ${ok} / ${ex.checks.length}`);
  }
  renderExercisePanel();
}

function exAnswerText(ex) {
  return ex.answer.map((a) => (a.cli ? `${a.dev}:\n${a.cli.map((c) => `  ${c}`).join('\n')}` : `${a.dev}: ${a.gui}`)).join('\n\n');
}

function exitExercise() {
  exActive = null;
  exSave({ active: null });
  renderExercisePanel();
}

function renderExercisePanel() {
  let panel = document.getElementById('ex-panel');
  if (!exActive) {
    if (panel) panel.remove();
    return;
  }
  const ex = exFind(exActive.id);
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'ex-panel';
    panel.className = 'ex-panel';
    document.querySelector('.main').appendChild(panel);
  }
  const res = exActive.results;
  const total = ex.checks.length;
  const passed = res ? res.filter(Boolean).length : 0;
  let html = `<div class="ex-head">
    <span class="ex-kind kind-${ex.kind}">${ex.kind}</span>
    <b class="ex-head-title">${escapeHtml(ex.title)}</b>
    <button class="ex-min" title="たたむ/ひらく">${exActive.min ? '▢' : '－'}</button>
    <button class="ex-close" title="問題を終わる">×</button>
  </div>`;
  if (!exActive.min) {
    html += '<div class="ex-body">';
    html += `<ol class="ex-goal">${ex.goal.map((g) => `<li>${g}</li>`).join('')}</ol>`;
    html += `<div class="ex-actions">
      <button class="ex-grade primary">✔ 採点</button>
      <button class="ex-hint"${exActive.hint >= ex.hints.length ? ' disabled' : ''}>💡 ヒント (${exActive.hint}/${ex.hints.length})</button>
      <button class="ex-answer-btn">📖 解答例</button>
      <button class="ex-reset">↺ 最初から</button>
      <button class="ex-list-btn">一覧</button>
    </div>`;
    if (res) {
      html += `<div class="ex-score${passed === total ? ' clear' : ''}">${passed === total ? '🎉 クリア! ' : ''}${passed} / ${total}</div>`;
      html += '<ul class="ex-results">';
      ex.checks.forEach((c, i) => {
        const label = c.fault && !res[i] ? `原因${ex.checks.slice(0, i + 1).filter((k) => k.fault).length}: ？(まだ見つかっていません)` : c.label;
        html += `<li class="${res[i] ? 'ok' : 'ng'}">${res[i] ? '○' : '×'} ${escapeHtml(label)}</li>`;
      });
      html += '</ul>';
    } else {
      html += '<ul class="ex-results pending">';
      ex.checks.forEach((c, i) => {
        const label = c.fault ? `原因${ex.checks.slice(0, i + 1).filter((k) => k.fault).length}: ？` : c.label;
        html += `<li>・${escapeHtml(label)}</li>`;
      });
      html += '</ul>';
    }
    if (exActive.hint > 0) {
      html += `<div class="ex-hints">${ex.hints.slice(0, exActive.hint).map((h, i) => `<p>💡${i + 1}. ${h}</p>`).join('')}</div>`;
    }
    if (exActive.showAnswer) {
      html += `<pre class="ex-answer">${escapeHtml(exAnswerText(ex))}</pre>`;
    }
    html += '</div>';
  }
  panel.innerHTML = html;
  panel.querySelector('.ex-min').addEventListener('click', () => {
    exActive.min = !exActive.min;
    renderExercisePanel();
  });
  panel.querySelector('.ex-close').addEventListener('click', async () => {
    if (await askConfirm('練習問題を終わりますか？(構成はそのまま残ります)', '終わる')) exitExercise();
  });
  if (exActive.min) return;
  panel.querySelector('.ex-grade').addEventListener('click', gradeExercise);
  panel.querySelector('.ex-hint').addEventListener('click', () => {
    exActive.hint = Math.min(ex.hints.length, exActive.hint + 1);
    renderExercisePanel();
  });
  panel.querySelector('.ex-answer-btn').addEventListener('click', async () => {
    if (!exActive.showAnswer && !(await askConfirm('解答例を表示しますか？', '表示する'))) return;
    exActive.showAnswer = !exActive.showAnswer;
    renderExercisePanel();
  });
  panel.querySelector('.ex-reset').addEventListener('click', async () => {
    if (await askConfirm('この問題を最初の状態に戻しますか？(今の設定は消えます)', '最初から')) startExercise(exActive.id, true);
  });
  panel.querySelector('.ex-list-btn').addEventListener('click', openExerciseList);
}

// 別の構成を読み込んだら、問題の表示を終わる
function exWatchTopology() {
  if (!exActive) return;
  const ids = Object.values(exActive.ids);
  if (!state.devices.some((d) => ids.includes(d.id))) exitExercise();
}

function initExercises() {
  const modal = document.createElement('div');
  modal.id = 'ex-list-modal';
  modal.className = 'modal hidden';
  modal.innerHTML = `<div class="modal-box ex-list-box">
    <p id="ex-list-title"><b>📝 練習問題</b>(CCNA の範囲。選ぶと構成が読み込まれます)</p>
    <div class="ex-list"></div>
    <div class="modal-actions"><button class="ex-list-close">閉じる</button></div>
  </div>`;
  document.body.appendChild(modal);
  modal.querySelector('.ex-list-close').addEventListener('click', () => modal.classList.add('hidden'));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.add('hidden');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') modal.classList.add('hidden');
  });
  document.getElementById('btn-exercises').addEventListener('click', openExerciseList);

  const baseRender = render;
  render = function renderWithExercise(...args) {
    baseRender.apply(this, args);
    exWatchTopology();
  };

  const saved = exStore().active;
  if (saved && exFind(saved.id) && state.devices.some((d) => Object.values(saved.ids).includes(d.id))) {
    exActive = { id: saved.id, ids: saved.ids, hint: 0, showAnswer: false, results: null };
    renderExercisePanel();
  }
}

document.addEventListener('DOMContentLoaded', initExercises);

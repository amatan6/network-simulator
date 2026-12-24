// サブネット計算の練習: 問題を作る・答え合わせをする(画面は js/subnet-ui.js)
// 問題 q: { kind, level, text, fields: [{ key, label, type, answer, traps }], steps: [説明の HTML], bits }
//   type: ip / net(アドレスだけでも /番号 付きでも可)/ cidr(/番号 も必要)/ prefix / num / choice
//   traps: { よくある間違いの値: ひとこと }。間違えたときに、なぜ違うかのヒントに使う

const SN_KINDS = [
  { id: 'mask', name: 'マスクと /番号', from: 1 },
  { id: 'hosts', name: '使える台数', from: 1 },
  { id: 'net', name: 'ネットワークとブロードキャスト', from: 1 },
  { id: 'range', name: '使える IP の範囲', from: 1 },
  { id: 'same', name: '同じネットワークか', from: 1 },
  { id: 'wild', name: 'ワイルドカードマスク', from: 2 },
  { id: 'need', name: '台数から /番号 を決める', from: 2 },
  { id: 'split', name: 'サブネットに分ける', from: 2 },
  { id: 'sum', name: 'ルートをまとめる(集約)', from: 3 },
  { id: 'vlsm', name: '部署ごとに割り当てる(VLSM)', from: 3 },
];

const SN_LEVELS = [
  { id: 1, name: 'やさしい', note: '/24〜/30' },
  { id: 2, name: 'ふつう', note: '/17〜/30' },
  { id: 3, name: 'むずかしい', note: '/9〜/30' },
];

// 2の32乗をまたぐ計算があるので、ビット演算ではなく割り算で切り捨てる
const snSize = (p) => 2 ** (32 - p);
const snNet = (ip, p) => Math.floor(ip / snSize(p)) * snSize(p);
const snBcast = (ip, p) => snNet(ip, p) + snSize(p) - 1;
const snMask = (p) => 2 ** 32 - snSize(p);
const snIp = (n) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');
const snOct = (n, i) => Math.floor(n / 256 ** (3 - i)) % 256;

// ---- 答えの読み取り ----

// 全角の数字や記号、余分な空白を直してから読む。読めなければ null
function snParse(type, text, prefix) {
  const t = String(text == null ? '' : text).normalize('NFKC').replace(/[。、]/g, '.').replace(/\s+/g, '');
  const ip = (s) => {
    const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return null;
    const o = m.slice(1).map(Number);
    return o.every((x) => x <= 255) ? o.join('.') : null;
  };
  const pre = (s) => (/^\d{1,2}$/.test(s) && Number(s) <= 32 ? String(Number(s)) : null);
  if (type === 'choice') return t || null;
  if (type === 'num') return /^[\d,]+$/.test(t) && /\d/.test(t) ? String(Number(t.replace(/,/g, ''))) : null;
  if (type === 'prefix') return pre(t.replace(/^\//, ''));
  if (type === 'ip') return ip(t);
  const [a, b, more] = t.split('/');
  if (more !== undefined || ip(a) === null) return null;
  if (b === undefined) return type === 'net' ? ip(a) : null;
  if (pre(b) === null) return null;
  if (type === 'net') return Number(b) === prefix ? ip(a) : `${ip(a)}/${pre(b)}`;
  return `${ip(a)}/${pre(b)}`;
}

const SN_FORMATS = {
  ip: '192.168.1.0 のように、数字4つを点で区切って入れてください',
  net: '192.168.1.0 のように、数字4つを点で区切って入れてください',
  cidr: '192.168.1.0/26 のように、/番号 まで入れてください',
  prefix: '0〜32 の番号を入れてください(例: 26)',
  num: '数字だけで入れてください',
  choice: 'どちらかを選んでください',
};

// 欄ごとに { ok, bad, value, note }。bad は「読めない」で、間違いには数えない
function snCheck(q, values) {
  return q.fields.map((f) => {
    const raw = values[f.key];
    const v = snParse(f.type, raw, f.prefix);
    if (v === null) return { ok: false, bad: true, value: raw || '', note: String(raw || '').trim() ? SN_FORMATS[f.type] : '空欄です' };
    if (v === f.answer) return { ok: true, bad: false, value: v, note: '' };
    const swap = q.fields.find((g) => g !== f && g.type === f.type && g.answer === v);
    return { ok: false, bad: false, value: v, note: (f.traps && f.traps[v]) || (swap ? `それは「${swap.label}」の答えです` : '') };
  });
}

// ---- 解き方の説明 ----

const snB = (x) => `<b>${x}</b>`;

// マスクの「区切りのオクテット」に注目する解き方。ip を渡すと、どのかたまりに入るかまで書く
function snBlockSteps(p, ip) {
  const mask = snIp(snMask(p));
  if (p % 8 === 0) {
    const k = p / 8;
    return [`/${p} のマスクは ${snB(mask)}。ちょうど点の切れ目なので、前の ${k} つの数字がネットワーク、残りの ${4 - k} つがホスト`];
  }
  const i = Math.floor(p / 8);
  const m = snOct(snMask(p), i);
  const size = 256 - m;
  const L = [
    `/${p} のマスクは ${snB(mask)}。255 でも 0 でもない、${snB(`${i + 1} 番目の数字(${m})`)}に注目する`,
    `かたまりの大きさ = 256 − ${m} = ${snB(size)}。${i + 1} 番目の数字は ${size} ずつ区切られる`,
  ];
  if (ip === undefined) return L;
  const v = snOct(ip, i);
  const at = Math.floor(v / size) * size;
  const all = Array.from({ length: 256 / size }, (_, n) => n * size);
  const n = all.indexOf(at);
  const from = all.length <= 8 ? 0 : Math.max(0, n - 2);
  const to = all.length <= 8 ? all.length : Math.min(all.length, n + 3);
  const text = all.slice(from, to).map((x) => (x === at ? snB(x) : x)).join(', ');
  L.push(`区切りは ${from ? '…, ' : ''}${text}${to < all.length ? ', …' : ''}。${v} は ${snB(at === at + size - 1 ? at : `${at}〜${at + size - 1}`)} のかたまりに入る`);
  return L;
}

// ---- 問題を作る ----

function snRandom(rnd) {
  const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  const pick = (list) => list[int(0, list.length - 1)];
  // プライベートアドレスの中から選ぶ
  const ip = (p) => {
    const bases = [['10.0.0.0', 8, 10 * 2 ** 24], ['172.16.0.0', 12, (172 * 256 + 16) * 65536], ['192.168.0.0', 16, (192 * 256 + 168) * 65536]].filter(([, bp]) => bp <= p);
    const [, bp, base] = pick(bases);
    return base + int(0, snSize(bp) - 1);
  };
  const host = (net, p) => net + int(1, snSize(p) - 2);
  return { int, pick, ip, host };
}

function snPrefix(r, level) {
  if (level === 1) return r.int(24, 30);
  if (level === 2) return r.pick([r.int(17, 23), r.int(17, 30)]);
  return r.pick([r.int(9, 15), r.int(17, 23), r.int(9, 30)]);
}

const SN_MAKERS = {
  mask(r, level) {
    const p = snPrefix(r, level);
    const mask = snIp(snMask(p));
    const full = Math.floor(p / 8);
    const rest = p % 8;
    const table = '1の数 → 値: 1→128、2→192、3→224、4→240、5→248、6→252、7→254、8→255';
    if (r.int(0, 1)) {
      return {
        text: `<b>/${p}</b> を、ふつうのサブネットマスクで書くと?`,
        fields: [{ key: 'mask', label: 'サブネットマスク', type: 'ip', answer: mask, traps: { [snIp(snSize(p) - 1)]: 'それはワイルドカードマスク(0 と 1 が逆)です' } }],
        steps: [`/${p} は「左から 1 が ${p} 個」という意味。8個ごとに区切ると、255 が ${snB(full)} つ${rest ? `と、余りの 1 が ${snB(rest)} 個` : 'ちょうど'}`, ...(rest ? [`1 が ${rest} 個 = ${snB(snOct(snMask(p), full))}(${table})`] : []), `答えは ${snB(mask)}`],
        bits: { prefix: p, rows: [['マスク', snMask(p)]] },
      };
    }
    return {
      text: `サブネットマスク <b>${mask}</b> は、/番号 で書くと?`,
      fields: [{ key: 'prefix', label: '/番号', type: 'prefix', answer: String(p), traps: { [32 - p]: 'それは 0 の数(ホスト部)です。/番号 は 1 の数' } }],
      steps: [`255 が ${full} つで、1 が ${full * 8} 個`, ...(rest ? [`${snB(snOct(snMask(p), full))} は 1 が ${snB(rest)} 個(${table})`] : []), `合わせて ${snB(`/${p}`)}`],
      bits: { prefix: p, rows: [['マスク', snMask(p)]] },
    };
  },

  hosts(r, level) {
    const p = snPrefix(r, level);
    const n = snSize(p);
    return {
      text: `<b>/${p}</b>(${snIp(snMask(p))})のネットワークで、機器に付けられる IP アドレスはいくつ?`,
      fields: [{
        key: 'num', label: '使える数', type: 'num', answer: String(n - 2),
        traps: { [n]: 'ネットワークアドレスとブロードキャストの2つを引くのを忘れています', [n - 1]: '引くのは2つです(ネットワークアドレスとブロードキャスト)' },
      }],
      steps: [`ホスト部は 32 − ${p} = ${snB(32 - p)} ビット`, `アドレスの数は 2 の ${32 - p} 乗 = ${snB(n.toLocaleString('en-US'))}`, `最初(ネットワークアドレス)と最後(ブロードキャスト)は機器に付けられないので、${n.toLocaleString('en-US')} − 2 = ${snB((n - 2).toLocaleString('en-US'))}`],
    };
  },

  net(r, level) {
    const p = snPrefix(r, level);
    const net = snNet(r.ip(p), p);
    const ip = r.host(net, p);
    return {
      text: `<b>${snIp(ip)}/${p}</b> の、ネットワークアドレスとブロードキャストアドレスは?`,
      fields: [
        { key: 'net', label: 'ネットワークアドレス', type: 'net', prefix: p, answer: snIp(net), traps: { [snIp(net + 1)]: 'それは最初に使える IP です。ネットワークアドレスはその1つ前' } },
        { key: 'bcast', label: 'ブロードキャスト', type: 'net', prefix: p, answer: snIp(net + snSize(p) - 1), traps: { [snIp(net + snSize(p) - 2)]: 'それは最後に使える IP です。ブロードキャストはその1つ後', [snIp(net + snSize(p))]: 'それは次のネットワークの始まりです。その1つ前がブロードキャスト' } },
      ],
      steps: [...snBlockSteps(p, ip), `ネットワークアドレスは、かたまりの最初 = ${snB(snIp(net))}`, `ブロードキャストは、次のかたまりの1つ前 = ${snB(snIp(net + snSize(p) - 1))}`],
      bits: { prefix: p, rows: [['IP', ip], ['マスク', snMask(p)], ['ネットワーク', net], ['ブロードキャスト', net + snSize(p) - 1]] },
    };
  },

  range(r, level) {
    const p = snPrefix(r, level);
    const net = snNet(r.ip(p), p);
    const ip = r.host(net, p);
    const last = net + snSize(p) - 1;
    return {
      text: `<b>${snIp(ip)}/${p}</b> と同じネットワークで、機器に付けられる最初の IP と最後の IP は?`,
      fields: [
        { key: 'first', label: '最初の IP', type: 'ip', answer: snIp(net + 1), traps: { [snIp(net)]: 'それはネットワークアドレスなので、機器には付けられません' } },
        { key: 'last', label: '最後の IP', type: 'ip', answer: snIp(last - 1), traps: { [snIp(last)]: 'それはブロードキャストなので、機器には付けられません', [snIp(last + 1)]: 'それは次のネットワークの始まりです' } },
      ],
      steps: [...snBlockSteps(p, ip), `ネットワークアドレスは ${snIp(net)}、ブロードキャストは ${snIp(last)}`, `使えるのはその間。最初は1つ足して ${snB(snIp(net + 1))}、最後は1つ引いて ${snB(snIp(last - 1))}`],
      bits: { prefix: p, rows: [['IP', ip], ['マスク', snMask(p)], ['最初', net + 1], ['最後', last - 1]] },
    };
  },

  same(r, level) {
    const p = level === 1 ? r.int(25, 30) : snPrefix(r, level);
    const net = snNet(r.ip(p - 1), p); // となりのかたまりも、プライベートアドレスに収まるように選ぶ
    const yes = r.int(0, 1) === 1;
    // 違うほうは、となり合うかたまり(1つ大きいネットワークの、もう半分)から選ぶ
    const parent = snNet(net, p - 1);
    const other = yes ? net : parent + (net === parent ? snSize(p) : 0);
    const a = r.host(net, p);
    let b = r.host(other, p);
    if (b === a) b = a === net + 1 ? a + 1 : a - 1;
    return {
      text: `PC-A は <b>${snIp(a)}/${p}</b>、PC-B は <b>${snIp(b)}/${p}</b>。ルーターなしで直接通信できる(同じネットワークにいる)?`,
      fields: [{ key: 'same', label: '答え', type: 'choice', choices: ['できる', 'できない'], answer: yes ? 'できる' : 'できない' }],
      steps: [...snBlockSteps(p, a), `PC-A のネットワークは ${snB(snIp(net))}、PC-B のネットワークは ${snB(snIp(other))}`, yes ? '同じなので、直接通信<b>できる</b>' : '違うので、間にルーター(デフォルトゲートウェイ)が要る。直接は<b>できない</b>'],
      bits: { prefix: p, rows: [['PC-A', a], ['PC-B', b], ['マスク', snMask(p)]] },
    };
  },

  wild(r, level) {
    const p = snPrefix(r, level);
    const net = snNet(r.ip(p), p);
    const wild = snIp(snSize(p) - 1);
    const use = r.pick([
      `OSPF で <code>network ${snIp(net)} ???? area 0</code> と書きたい`,
      `ACL で <code>access-list 1 permit ${snIp(net)} ????</code> と書きたい`,
    ]);
    return {
      text: `${use}。<b>${snIp(net)}/${p}</b> を表すワイルドカードマスクは?`,
      fields: [{ key: 'wild', label: 'ワイルドカードマスク', type: 'ip', answer: wild, traps: { [snIp(snMask(p))]: 'それはサブネットマスクです。ワイルドカードは 0 と 1 が逆' } }],
      steps: [`/${p} のサブネットマスクは ${snB(snIp(snMask(p)))}`, `ワイルドカードマスクは、4つの数字をそれぞれ 255 から引く: ${[0, 1, 2, 3].map((i) => `255−${snOct(snMask(p), i)}`).join('、')}`, `答えは ${snB(wild)}(0 は「同じでないとだめ」、1 は「何でもよい」の意味)`],
      bits: { prefix: p, rows: [['マスク', snMask(p)], ['ワイルドカード', snSize(p) - 1]] },
    };
  },

  need(r, level) {
    const h = r.int(3, level === 3 ? 12 : 9);
    const max = 2 ** h - 2;
    const min = 2 ** (h - 1) - 1;
    // 境目(ちょうど入る・1台だけあふれる)を多めに出す
    const n = r.pick([max, min, r.int(min, max), r.int(min, max)]);
    const p = 32 - h;
    return {
      text: `ルーターの分も入れて、IP アドレスが <b>${n.toLocaleString('en-US')} 個</b>要る。むだがいちばん少ないサブネットは?`,
      fields: [
        { key: 'prefix', label: '/番号', type: 'prefix', answer: String(p), traps: { [p + 1]: `/${p + 1} で使えるのは ${2 ** (h - 1) - 2} 個。足りません`, [p - 1]: '入りますが、もう1つ小さくても足ります', [h]: 'それはホスト部のビット数です。32 から引きます' } },
        { key: 'mask', label: 'サブネットマスク', type: 'ip', answer: snIp(snMask(p)) },
      ],
      steps: [`2 の n 乗 − 2 が ${n} 以上になる、いちばん小さい n を探す`, `n = ${h - 1} だと ${2 ** (h - 1) - 2} 個で足りない。n = ${snB(h)} なら ${2 ** h - 2} 個で足りる`, `/番号 = 32 − ${h} = ${snB(`/${p}`)}、マスクは ${snB(snIp(snMask(p)))}`],
    };
  },

  split(r, level) {
    const child = level === 3 ? r.int(18, 30) : r.int(25, 30);
    const bits = r.int(1, level === 3 ? 5 : child - 24);
    const parent = child - bits;
    const base = snNet(r.ip(parent), parent);
    const count = 2 ** bits;
    const nth = r.int(2, count);
    const at = base + (nth - 1) * snSize(child);
    const i = Math.floor((child - 1) / 8);
    const step = 2 ** (7 - ((child - 1) % 8));
    return {
      text: `<b>${snIp(base)}/${parent}</b> を <b>/${child}</b> のサブネットに分ける。全部で何個できる? また、前から <b>${nth} 番目</b>のネットワークアドレスは?`,
      fields: [
        { key: 'count', label: 'サブネットの数', type: 'num', answer: String(count), traps: { [bits]: `${bits} は増えたビット数です。2 の ${bits} 乗が個数`, [count - 2]: 'サブネットの数からは2を引きません(引くのは台数のとき)' } },
        { key: 'net', label: `${nth} 番目のネットワーク`, type: 'net', prefix: child, answer: snIp(at), traps: { [snIp(at + snSize(child))]: `それは ${nth + 1} 番目です。1番目は ${snIp(base)} から数えます` } },
      ],
      steps: [`/${parent} から /${child} へ、${snB(bits)} ビット増える。2 の ${bits} 乗 = ${snB(`${count} 個`)}`, `/${child} の区切りは、${i + 1} 番目の数字が ${snB(step)} ずつ増える`, `1番目は ${snIp(base)}。${nth} 番目は ${step} × ${nth - 1} = ${step * (nth - 1)} 進んで ${snB(snIp(at))}${parent < 8 * i ? '(256 になるたびに、1つ左の数字へ 1 繰り上がる)' : ''}`],
      bits: { prefix: child, rows: [['1番目', base], [`${nth}番目`, at]] },
    };
  },

  sum(r) {
    const child = r.int(18, 27);
    const bits = r.int(1, 3);
    const p = child - bits;
    const base = snNet(r.ip(p), p);
    const list = Array.from({ length: 2 ** bits }, (_, n) => snIp(base + n * snSize(child)));
    return {
      text: `次の ${list.length} つのルートを、ちょうど1つにまとめると?<ul class="sq-routes">${list.map((x) => `<li>${x}/${child}</li>`).join('')}</ul>`,
      fields: [{ key: 'sum', label: 'まとめたルート', type: 'cidr', answer: `${snIp(base)}/${p}`, traps: { [`${snIp(base)}/${child}`]: 'それは最初の1つだけです。もっと短い /番号 にします', [`${snIp(base)}/${p - 1}`]: '広すぎて、ほかのネットワークまで入ってしまいます', [`${snIp(base)}/${p + 1}`]: 'それでは半分しか入りません' } }],
      steps: [`${list.length} つ = 2 の ${bits} 乗なので、${snB(bits)} ビット分まとめられる`, `/番号 は ${child} − ${bits} = ${snB(`/${p}`)}`, `アドレスは最初のネットワークを使って ${snB(`${snIp(base)}/${p}`)}`],
      bits: { prefix: p, rows: list.slice(0, 8).map((x, n) => [`${n + 1}つ目`, base + n * snSize(child)]) },
    };
  },

  vlsm(r) {
    const base = snNet(r.ip(24), 24);
    const sizes = r.pick([[7, 6, 5], [7, 6, 4], [7, 5, 4], [6, 6, 5], [6, 5, 4], [6, 5, 5], [6, 4, 3], [7, 5, 3]]);
    const used = new Set();
    const need = sizes.map((h) => {
      let n;
      do n = r.int(2 ** (h - 1) - 1, 2 ** h - 2); while (used.has(n));
      used.add(n);
      return { h, n };
    }).sort((a, b) => b.n - a.n);
    let at = base;
    need.forEach((x) => {
      x.net = at;
      x.p = 32 - x.h;
      at += 2 ** x.h;
    });
    const names = ['営業部', '総務部', '工事部'];
    for (let i = 2; i > 0; i--) {
      const j = r.int(0, i);
      [names[i], names[j]] = [names[j], names[i]];
    }
    need.forEach((x, i) => { x.name = names[i]; });
    const shown = ['営業部', '総務部', '工事部'].map((name) => need.find((x) => x.name === name));
    return {
      text: `<b>${snIp(base)}/24</b> を、${shown.map((x) => `${x.name} <b>${x.n} 個</b>`).join('、')} の IP が要る3つの部署に分ける。<b>数の多い順</b>に、前からすき間なく、むだがいちばん少ない大きさで割り当てると?`,
      fields: shown.map((x) => ({ key: x.name, label: `${x.name}(${x.n} 個)`, type: 'cidr', answer: `${snIp(x.net)}/${x.p}`, traps: { [`${snIp(x.net)}/${x.p + 1}`]: `/${x.p + 1} では ${2 ** (x.h - 1) - 2} 個しか使えません`, [`${snIp(x.net)}/${x.p - 1}`]: '大きすぎます。もう1つ小さくても足ります' } })),
      steps: [`大きい順に並べる: ${need.map((x) => `${x.name} ${x.n}`).join(' → ')}(大きいものから置くと、区切りがずれない)`, ...need.map((x) => `${x.name}: ${x.n} 個 → 2 の ${x.h} 乗 − 2 = ${2 ** x.h - 2} 個の /${x.p}。${snB(`${snIp(x.net)}/${x.p}`)}(${snIp(x.net + 2 ** x.h - 1)} まで使う)`)],
    };
  },
};

function snKindsFor(level) {
  return SN_KINDS.filter((k) => k.from <= level);
}

function snMake(kind, level, rnd = Math.random) {
  return { kind, level, ...SN_MAKERS[kind](snRandom(rnd), level) };
}

// おまかせ: まだ解いていない種類と、正解率の低い種類を多めに出す。同じ種類は続けない
function snPickKind(level, stats, last, rnd = Math.random) {
  const list = snKindsFor(level).filter((k) => k.id !== last).map((k) => {
    const s = stats[k.id] || { ok: 0, ng: 0 };
    return { id: k.id, w: 0.25 + (s.ng + 1) / (s.ok + s.ng + 2) };
  });
  let x = rnd() * list.reduce((n, k) => n + k.w, 0);
  return (list.find((k) => { x -= k.w; return x < 0; }) || list[list.length - 1]).id;
}

window.SubnetQuiz = { KINDS: SN_KINDS, LEVELS: SN_LEVELS, kindsFor: snKindsFor, make: snMake, check: snCheck, pickKind: snPickKind, ip: snIp };

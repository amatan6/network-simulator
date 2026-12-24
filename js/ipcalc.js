// 作業用の IP 計算機: IP 計算・つながらないときのチェック・割り振り(判定だけ。画面は js/ipcalc-ui.js)
// アドレスは 0〜2^32-1 の数で持つ。計算の部品(snNet など)は js/subnet.js のものを使う
// 入れた値はこの端末の中だけで使い、保存も送信もしない

const icClean = (t) => String(t == null ? '' : t).normalize('NFKC').replace(/。/g, '.').trim();

function icIp(text) {
  const m = icClean(text).replace(/\s*\.\s*/g, '.').match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.some((x) => x > 255) ? null : o.reduce((n, x) => n * 256 + x, 0);
}

// "27" "/27" "255.255.255.224" -> { p } / 読めなければ { err }
function icMask(text) {
  const t = icClean(text).replace(/^\//, '').trim();
  if (/^\d{1,2}$/.test(t)) return Number(t) <= 32 ? { p: Number(t) } : { err: `/${t} は使えません(0〜32 まで)` };
  const n = icIp(t);
  if (n === null) return { err: 'マスクが読めません。/27 か 255.255.255.224 の形で入れてください' };
  const isMask = (x) => { const inv = 2 ** 32 - 1 - x; return Number.isInteger(Math.log2(inv + 1)); };
  if (isMask(n)) return { p: 32 - Math.log2(2 ** 32 - n) };
  if (isMask(2 ** 32 - 1 - n)) return { err: `${t} はワイルドカードマスクです。サブネットマスクなら ${snIp(2 ** 32 - 1 - n)}` };
  return { err: `${t} はマスクに使えない値です(1 が左から続いていない)。打ち間違いがないか見てください` };
}

// "192.168.10.77/27" "192.168.10.77 255.255.255.224" "192.168.10.77" -> { ip, p(無ければ null) } / { err } / 空欄は null
function icRead(text) {
  const t = icClean(text);
  if (!t) return null;
  const m = t.match(/^([\d.]+)(?:\s*\/\s*|\s+)(.+)$/);
  const ip = icIp(m ? m[1] : t);
  if (ip === null) return { err: `「${t}」は IP アドレスとして読めません` };
  if (!m) return { ip, p: null };
  const k = icMask(m[2]);
  return k.err ? { err: k.err } : { ip, p: k.p };
}

const icFirst = (ip, p) => (p >= 31 ? snNet(ip, p) : snNet(ip, p) + 1);
const icLast = (ip, p) => (p >= 31 ? snBcast(ip, p) : snBcast(ip, p) - 1);
const icUsable = (p) => (p >= 31 ? snSize(p) : snSize(p) - 2);
const icRange = (ip, p) => (p === 32 ? snIp(ip) : `${snIp(icFirst(ip, p))} 〜 ${snIp(icLast(ip, p))}`);
const icSame = (a, b, p) => snNet(a, p) === snNet(b, p);

// アドレスの種類
function icKind(ip) {
  const inNet = (net, p) => icSame(ip, icIp(net), p);
  if (inNet('10.0.0.0', 8) || inNet('172.16.0.0', 12) || inNet('192.168.0.0', 16)) return { id: 'private', text: 'プライベート(社内・家の中で使う)' };
  if (inNet('169.254.0.0', 16)) return { id: 'apipa', text: '自動構成(DHCP でもらえなかったときに、機器が自分で付ける)' };
  if (inNet('127.0.0.0', 8)) return { id: 'loop', text: 'ループバック(自分自身)' };
  if (inNet('100.64.0.0', 10)) return { id: 'cgn', text: '通信事業者の内側用(CGNAT)' };
  if (inNet('224.0.0.0', 4)) return { id: 'multi', text: 'マルチキャスト(機器には付けられない)' };
  if (inNet('0.0.0.0', 8)) return { id: 'zero', text: '特別なアドレス(機器には付けられない)' };
  if (inNet('240.0.0.0', 4)) return { id: 'multi', text: '予約済み(機器には付けられない)' };
  return { id: 'global', text: 'グローバル(インターネットで使う)' };
}

// ---- 1. IP 計算 ----

function icInfo(ip, p) {
  const net = snNet(ip, p);
  const bcast = snBcast(ip, p);
  const size = snSize(p);
  let here = `使える IP の ${(ip - icFirst(ip, p) + 1).toLocaleString('en-US')} 番目`;
  if (p <= 30 && ip === net) here = 'ネットワークアドレスそのもの(機器には付けられない)';
  if (p <= 30 && ip === bcast) here = 'ブロードキャストそのもの(機器には付けられない)';
  const near = (n) => (n >= 0 && n < 2 ** 32 ? `${snIp(n)}/${p}` : null);
  return {
    net, bcast, p, here,
    usable: icUsable(p),
    kind: icKind(ip).text,
    rows: [
      ['ネットワーク', `${snIp(net)}/${p}`],
      ['使える範囲', icRange(ip, p)],
      ['使える台数', icUsable(p).toLocaleString('en-US')],
      ['ブロードキャスト', p >= 31 ? null : snIp(bcast)],
      ['サブネットマスク', snIp(snMask(p))],
      ['ワイルドカード', snIp(size - 1)],
      ['1つ前のネットワーク', near(net - size)],
      ['次のネットワーク', near(net + size)],
    ].filter(([, v]) => v !== null),
  };
}

// ---- 2. つながらないときのチェック ----

// 2つの IP が両方とも機器に付けられて、同じネットワークになる、いちばん長い /番号(マスクの打ち間違いの手がかり)
function icFit(a, b) {
  for (let p = 30; p >= 16; p--) {
    if (icSame(a, b, p) && [a, b].every((x) => x !== snNet(x, p) && x !== snBcast(x, p))) return p;
  }
  return null;
}

// a / b: { ip, p, gw }。無い値は null。相手(b)のマスクとゲートウェイは、分からなくてもよい
function icCheck(a, b) {
  const items = [];
  const ng = (text, fix) => items.push({ level: 'ng', text, fix });
  const warn = (text, fix) => items.push({ level: 'warn', text, fix });
  const ok = (text) => items.push({ level: 'ok', text });
  const at = (x) => `${snIp(x.ip)}/${x.p}`;

  const address = (x, who) => {
    const kind = icKind(x.ip).id;
    if (kind === 'apipa') ng(`${who}の IP ${snIp(x.ip)} は、DHCP からもらえなかったときに自分で付けたアドレスです`, 'DHCP サーバーまでの線・VLAN を見るか、IP を手で設定します');
    else if (kind === 'multi' || kind === 'zero' || kind === 'loop') ng(`${who}の IP ${snIp(x.ip)} は、機器には付けられない種類のアドレスです`);
    if (x.p === null || x.p > 30) return;
    const bad = x.ip === snNet(x.ip, x.p) ? 'ネットワークアドレス' : x.ip === snBcast(x.ip, x.p) ? 'ブロードキャスト' : null;
    if (bad) ng(`${who}の IP ${snIp(x.ip)} は、/${x.p} の${bad}です。機器には付けられません`, `${icRange(x.ip, x.p)} の中から選びます`);
  };
  const gateway = (x, who) => {
    if (x.gw === null || x.p === null) return;
    if (x.gw === x.ip) {
      ng(`${who}のゲートウェイが、自分の IP と同じ ${snIp(x.gw)} になっています`, 'ゲートウェイにはルーターの IP を入れます');
      return;
    }
    if (!icSame(x.gw, x.ip, x.p)) {
      const fit = icFit(x.ip, x.gw);
      ng(
        `${who}のゲートウェイ ${snIp(x.gw)} が、別のネットワークにいます。${at(x)} の範囲は ${icRange(x.ip, x.p)} です`,
        `ゲートウェイか IP の打ち間違いを見ます。${fit !== null ? `マスクの間違いなら、/${fit}(${snIp(snMask(fit))})かそれより短い番号で同じネットワークになります` : ''}`,
      );
      return;
    }
    if (x.p <= 30 && (x.gw === snNet(x.gw, x.p) || x.gw === snBcast(x.gw, x.p))) {
      ng(`${who}のゲートウェイ ${snIp(x.gw)} は、/${x.p} の${x.gw === snNet(x.gw, x.p) ? 'ネットワークアドレス' : 'ブロードキャスト'}です`, `${icRange(x.ip, x.p)} の中の、ルーターの IP を入れます`);
      return;
    }
    ok(`${who}のゲートウェイ ${snIp(x.gw)} は、同じネットワークの中にいます`);
  };

  address(a, 'この機器');
  gateway(a, 'この機器');
  if (!b) {
    if (a.gw === null) items.push({ level: 'info', text: 'ゲートウェイや相手の IP も入れると、つながるかどうかまで見ます' });
    return { items, bad: items.some((x) => x.level === 'ng'), route: null };
  }
  if (a.ip === b.ip) {
    ng(`この機器と相手が、同じ IP ${snIp(a.ip)} です(重複)`, 'どちらかを別の IP に変えます');
    return { items, bad: true, route: null };
  }
  address(b, '相手');
  gateway(b, '相手');

  const go = icSame(a.ip, b.ip, a.p); // この機器から見て、相手は同じネットワークか
  const back = b.p === null ? null : icSame(a.ip, b.ip, b.p); // 相手から見て
  if (b.p === null && go && a.p <= 30 && (b.ip === snNet(b.ip, a.p) || b.ip === snBcast(b.ip, a.p))) {
    ng(`相手の IP ${snIp(b.ip)} は、/${a.p} の${b.ip === snNet(b.ip, a.p) ? 'ネットワークアドレス' : 'ブロードキャスト'}です。機器には付けられません`, '相手の IP かマスクを確かめます');
  }
  if (back !== null && go !== back) {
    const [near, far] = go ? ['この機器', '相手'] : ['相手', 'この機器'];
    ng(
      `マスクが食い違っています。${near}は「同じネットワークだから直接」、${far}は「別のネットワークだからゲートウェイへ」と考えます(この機器 /${a.p}、相手 /${b.p})`,
      '両方のマスクをそろえます。片方だけ通る、たまに通る、という症状になりがちです',
    );
  } else if (go) {
    ok(b.ip === a.gw ? '相手はゲートウェイ自身です。直接届くはずです' : '相手は同じネットワークにいます。ルーターを通らず、直接届くはずです');
    if (back && a.p !== b.p) warn(`マスクが違います(この機器 /${a.p}、相手 /${b.p})。2台どうしは通じますが、ほかの機器と通じないことがあります`, 'ふつうは、同じネットワークの機器のマスクは全部同じにします');
    if (a.gw !== null && b.gw !== null && a.gw !== b.gw && b.ip !== a.gw && a.ip !== b.gw) warn(`ゲートウェイが違います(この機器 ${snIp(a.gw)}、相手 ${snIp(b.gw)})`, 'ルーターが2台ある構成でなければ、どちらかが間違いです');
  } else {
    if (a.gw === null) {
      ng(`相手 ${snIp(b.ip)} は別のネットワークにいます(この機器の範囲は ${icRange(a.ip, a.p)})。ゲートウェイが無いと届きません`, 'デフォルトゲートウェイを設定します。同じネットワークのつもりなら、IP かマスクの打ち間違いです');
    } else ok(`相手 ${snIp(b.ip)} は別のネットワークなので、ゲートウェイ ${snIp(a.gw)} に渡します`);
    if (icKind(b.ip).id !== 'global') {
      if (b.p !== null && b.gw === null) warn('相手のゲートウェイが空です。相手にも設定が無いと、返事が戻ってきません', '相手側のゲートウェイを確かめます');
      if (b.p === null) items.push({ level: 'info', text: '相手のマスクとゲートウェイも入れると、帰り道も確かめられます' });
    }
  }
  const bad = items.some((x) => x.level === 'ng');
  return { items, bad, route: go ? 'direct' : 'gateway' };
}

// ---- 3. 割り振り ----

// "営業 50" "50" "2階:20台" を1つずつ読む
function icNeeds(text) {
  const list = [];
  const errs = [];
  icClean(text).split(/[\n,、;]+/).map((s) => s.trim()).filter(Boolean).forEach((s) => {
    const m = s.match(/^(.*?)(\d+)\s*(?:台|個|人|名)?$/);
    const n = m ? Number(m[2]) : 0;
    if (!m || n < 1 || n > 2 ** 24) errs.push(`「${s}」の台数が読めません(例: 営業 50)`);
    else list.push({ name: m[1].replace(/[\s::=]+$/, '').trim() || `${list.length + 1}つ目`, n });
  });
  return { list, errs };
}

// 使用中の範囲: "192.168.1.0/26" "192.168.1.100-120" "192.168.1.100-192.168.1.120" "192.168.1.5"
function icUsed(text) {
  const list = [];
  const errs = [];
  icClean(text).split(/[\n,、;]+/).map((s) => s.trim()).filter(Boolean).forEach((s) => {
    const r = s.split(/\s*[-~〜–ー−]\s*/);
    if (r.length === 2) {
      const from = icIp(r[0]);
      const to = from !== null && /^\d{1,3}$/.test(r[1]) && Number(r[1]) <= 255 ? snNet(from, 24) + Number(r[1]) : icIp(r[1]);
      if (from !== null && to !== null && from <= to) list.push({ from, to, text: s });
      else errs.push(`使用中の「${s}」が読めません(例: 192.168.1.100-120)`);
      return;
    }
    const a = icRead(s);
    if (r.length > 2 || !a || a.err) errs.push(`使用中の「${s}」が読めません(例: 192.168.1.0/26)`);
    else list.push(a.p === null ? { from: a.ip, to: a.ip, text: s } : { from: snNet(a.ip, a.p), to: snBcast(a.ip, a.p), text: s });
  });
  return { list, errs };
}

// すき間 from〜to を、ネットワークとして使える形(CIDR)に切り分ける
function icBlocks(from, to) {
  const L = [];
  for (let at = from; at <= to;) {
    let p = 0;
    while (at % snSize(p) !== 0 || at + snSize(p) - 1 > to) p += 1;
    L.push({ net: at, p });
    at += snSize(p);
  }
  return L;
}

/**
 * 大きい順に、前から空いている所へ置く。needs: [{ name, n }]、extra: 1つごとに足す数(ルーターの分)
 * 返り値の rows は入れた順。入らなかったものは net が null
 */
function icAllocate(base, p, needs, used, extra) {
  const start = snNet(base, p);
  const end = snBcast(base, p);
  const busy = used.filter((u) => u.to >= start && u.from <= end).map((u) => ({ from: Math.max(u.from, start), to: Math.min(u.to, end) }));
  const outside = used.filter((u) => u.to < start || u.from > end);
  const rows = needs.map((x, i) => {
    let h = 2;
    while (2 ** h - 2 < x.n + extra) h += 1;
    return { ...x, i, need: x.n + extra, p: 32 - h, net: null };
  });
  [...rows].sort((a, b) => a.p - b.p || a.i - b.i).forEach((r) => {
    const size = snSize(r.p);
    let at = start;
    while (r.p >= p && at + size - 1 <= end) {
      const top = at + size - 1;
      const hit = busy.filter((u) => u.to >= at && u.from <= top);
      if (!hit.length) {
        r.net = at;
        busy.push({ from: at, to: top });
        return;
      }
      at = Math.ceil((Math.max(...hit.map((u) => u.to)) + 1) / size) * size;
    }
  });
  const free = [];
  let at = start;
  [...busy].sort((a, b) => a.from - b.from).forEach((u) => {
    if (u.from > at) free.push(...icBlocks(at, u.from - 1));
    at = Math.max(at, u.to + 1);
  });
  if (at <= end) free.push(...icBlocks(at, end));
  return { rows, free, outside, left: free.reduce((n, f) => n + snSize(f.p), 0), total: snSize(p) };
}

window.IpCalc = { ip: icIp, mask: icMask, read: icRead, info: icInfo, check: icCheck, needs: icNeeds, used: icUsed, allocate: icAllocate, range: icRange, usable: icUsable };

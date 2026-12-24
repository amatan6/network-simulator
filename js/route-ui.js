// 静的ルートの設定(コマンドと設定パネル)と、控えの経路への切り替わりのログ。選び方は js/route.js

async function cfgIpRoute(c) {
  const N = window.NetLogic;
  const { device } = c;
  const [net, mask, nh, adText] = c.rest;
  if (!net || !mask || !nh) return iosOut(device, '% Incomplete command.');
  if (!N.isValidIp(net)) return iosBad(c, 0);
  if (!validMask(mask)) return iosBad(c, 1);
  if (!N.isValidIp(nh)) {
    if (iosL3Name(device, c.rest.slice(2).join('')) || iosL3Name(device, nh)) {
      return iosOut(device, '※ 出口インターフェースでの指定はこのシミュレーターでは未対応です。ネクストホップのIPアドレスで指定してください');
    }
    return iosBad(c, 2);
  }
  if (adText !== undefined && !/^\d+$/.test(adText)) {
    if (/^(track|name|permanent|tag)$/i.test(adText)) return iosOut(device, `※ ${adText} はこのシミュレーターでは未対応です。AD(1〜255)だけ書けます`);
    return iosBad(c, 3);
  }
  const ad = adText === undefined ? 1 : Number(adText);
  if (ad < 1 || ad > 255) return iosBad(c, 3);
  if (c.rest.length > 4) return iosBad(c, 4);
  if (((N.ipToInt(net) & N.ipToInt(mask)) >>> 0) !== N.ipToInt(net)) return iosOut(device, '%Inconsistent address and mask');
  const routes = device.staticRoutes;
  const same = routes.find((r) => r.network === net && r.mask === mask && r.nextHop === nh);
  if (same && N.staticAd(same) === ad) return null;
  // 同じルートを AD だけ変えて打つと、上書きになる(実機と同じ)
  if (same) setStaticAd(same, ad);
  else routes.push(ad === 1 ? { network: net, mask, nextHop: nh } : { network: net, mask, nextHop: nh, ad });
  iosApplied();
  if (!N.canRoute(device)) log(`💡 ${device.name}: ip routing が無効なので、このルートはまだ使われません(設定モードで ip routing を入れます)`);
  else routeHint(device, routes.find((r) => r.network === net && r.mask === mask && r.nextHop === nh));
  return null;
}

function setStaticAd(rt, ad) {
  if (ad === 1) delete rt.ad;
  else rt.ad = ad;
}

// 入れたルートが今使われるのかを、ひとこと添える
function routeHint(device, rt) {
  const N = window.NetLogic;
  const ad = N.staticAd(rt);
  const text = `${rt.network}/${N.maskLength(rt.mask)}`;
  if (ad === 255) {
    log(`💡 ${device.name}: AD 255 は「信用しない」という意味で、ほかに道が無くても使われません。控えなら 254 までにします`);
    return;
  }
  const wait = N.standbyRoutes(state.devices, state.connections, device.id).find((x) => x.route === rt);
  if (wait) {
    log(`💡 ${device.name}: ${text} → ${rt.nextHop} は控えです(AD ${ad})。今は AD ${wait.best.ad} のルート(${wait.best.nextHop})を使うので、show ip route には出ません`);
    return;
  }
  const twins = device.staticRoutes.filter((r) => r.network === rt.network && r.mask === rt.mask && N.staticAd(r) === ad);
  if (twins.length > 1) log(`💡 ${device.name}: ${text} に AD ${ad} のルートが ${twins.length} 本あります。どちらかを控えにするのではなく、両方に振り分けて使います。控えにするなら、最後に大きい AD(例: 200)を付けます`);
}

async function cfgNoIpRoute(c) {
  const N = window.NetLogic;
  const { device } = c;
  const [net, mask, nh, adText] = c.rest;
  if (!net || !mask) return iosOut(device, '% Incomplete command.');
  const before = device.staticRoutes.length;
  device.staticRoutes = device.staticRoutes.filter((r) => !(r.network === net && r.mask === mask && (!nh || r.nextHop === nh) && (adText === undefined || N.staticAd(r) === Number(adText))));
  if (before === device.staticRoutes.length) return iosOut(device, '%No matching route to delete');
  iosApplied();
  return null;
}

function iosRouteConfigLines(device) {
  const N = window.NetLogic;
  return ['ip classless', ...(device.staticRoutes || []).filter((r) => [r.network, r.mask, r.nextHop].every(N.isValidIp))
    .map((r) => `ip route ${r.network} ${r.mask} ${r.nextHop}${N.staticAd(r) === 1 ? '' : ` ${N.staticAd(r)}`}`)];
}

// ---- 切り替わりのログ ----
const floatingLast = new WeakMap(); // 機器 → Map(宛先 → 使っているルート)

function notifyFloating() {
  const N = window.NetLogic;
  state.devices.filter((d) => N.canRoute(d) && (d.staticRoutes || []).some((r) => N.staticAd(r) > 1)).forEach((d) => {
    const last = floatingLast.get(d) || new Map();
    const next = new Map();
    N.floatingNow(state.devices, state.connections, d.id).forEach(({ key, route, others }) => {
      const now = { ad: route ? route.ad : null, nextHop: route ? route.nextHop : '' };
      next.set(key, now);
      const old = last.get(key);
      if (!old || others < 2 || (old.nextHop === now.nextHop && old.ad === now.ad)) return;
      const how = (r) => `${r.nextHop}(AD ${r.ad})`;
      if (!route) log(`🔀 ${d.name}: ${key} へ行く道が、控えも含めて全部なくなりました`);
      else if (old.ad === null || now.ad < old.ad) log(`🔀 ${d.name}: ${key} への道が ${how(now)} に${old.ad === null ? 'なりました' : `戻りました。${old.nextHop} は控えに下がります`}`);
      else log(`🔀 ${d.name}: ${key} への道が、控えの ${how(now)} に切り替わりました(さっきまでは ${how(old)})`);
    });
    floatingLast.set(d, next);
  });
}

// ---- 設定パネル ----

function renderStaticRoutes(device) {
  const N = window.NetLogic;
  const wait = N.canRoute(device) ? N.standbyRoutes(state.devices, state.connections, device.id) : [];
  let html = '<h4>静的ルート</h4>';
  html += '<table class="route-table"><thead><tr><th>宛先</th><th>マスク</th><th>ネクストホップ</th><th title="優先度。小さいほど優先。空欄は 1">AD</th><th></th></tr></thead><tbody>';
  (device.staticRoutes || []).forEach((route, idx) => {
    const w = wait.find((x) => x.route === route);
    html += `<tr data-idx="${idx}"${w ? ' class="route-wait"' : ''}>
      <td><input class="route-network" value="${escapeHtml(route.network)}" placeholder="10.0.0.0"></td>
      <td><input class="route-mask" value="${escapeHtml(route.mask)}" placeholder="255.255.255.0"></td>
      <td><input class="route-nexthop" value="${escapeHtml(route.nextHop)}" placeholder="192.168.1.2"></td>
      <td><input class="route-ad" type="number" min="1" max="255" value="${N.staticAd(route)}"></td>
      <td><button class="route-delete" data-idx="${idx}">×</button></td>
    </tr>`;
    if (w) html += `<tr class="route-wait-note"><td colspan="5">↑ 控え。今は ${w.best.nextHop}(AD ${w.best.ad})を使っている</td></tr>`;
  });
  html += '</tbody></table>';
  html += '<button id="cfg-add-route">+ ルートを追加</button>';
  return html;
}

function bindStaticRoutes(device) {
  const N = window.NetLogic;
  configContentEl.querySelectorAll('.route-network, .route-mask, .route-nexthop, .route-ad').forEach((el) => {
    if (!el.classList.contains('route-ad')) el.addEventListener('input', () => validateIpField(el));
    el.addEventListener('change', (e) => {
      const route = device.staticRoutes[Number(e.target.closest('tr').dataset.idx)];
      if (!route) return;
      const v = e.target.value.trim();
      if (e.target.classList.contains('route-network')) route.network = v;
      if (e.target.classList.contains('route-mask')) route.mask = v;
      if (e.target.classList.contains('route-nexthop')) route.nextHop = v;
      if (e.target.classList.contains('route-ad')) setStaticAd(route, Math.min(255, Math.max(1, Math.round(Number(v)) || 1)));
      const ok = [route.network, route.mask, route.nextHop].every(N.isValidIp);
      if (ok) iosLog(device, `ip route ${route.network} ${route.mask} ${route.nextHop}${N.staticAd(route) === 1 ? '' : ` ${N.staticAd(route)}`}`);
      if (ok) {
        render();
        renderConfigPanel();
        routeHint(device, route);
      }
      autoSave();
    });
  });
  configContentEl.querySelectorAll('.route-delete').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      device.staticRoutes.splice(Number(e.target.dataset.idx), 1);
      render();
      renderConfigPanel();
      autoSave();
    });
  });
  const add = document.getElementById('cfg-add-route');
  if (add) {
    add.addEventListener('click', () => {
      device.staticRoutes.push({ network: '', mask: '', nextHop: '' });
      renderConfigPanel();
    });
  }
}

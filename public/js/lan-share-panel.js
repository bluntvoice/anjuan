import { api, el } from './api.js';

export function lanSharePanel() {
  const badge = el('span', { class: 'sync-pill' }, '正在读取…');
  const summary = el('span', { class: 'sync-summary' });
  const status = el('div', { class: 'sync-status-bar', role: 'status' }, badge, summary);
  const detail = el('p', { class: 'muted' });
  const enabled = el('input', { type: 'checkbox', name: 'enabled' });
  const port = el('input', { type: 'number', name: 'port', min: 1024, max: 65535, step: 1, required: '', value: 3800 });
  const save = el('button', { type: 'submit', class: 'btn primary' }, '保存并应用');
  const refresh = el('button', { type: 'button', class: 'btn', onclick: () => load() }, '刷新本机 IP');
  const feedback = el('p', { class: 'muted lan-feedback', role: 'status' });
  const controls = el('div', { hidden: '' },
    el('label', { class: 'settings-row' },
      el('span', { class: 'label' }, '允许同一局域网（同 WiFi）下的同事通过浏览器访问本机案卷'), enabled),
    el('label', { class: 'settings-row' }, el('span', { class: 'label' }, '监听端口'), port));
  const form = el('form', {}, controls, el('div', { class: 'settings-actions' }, save, refresh,
    el('a', { class: 'btn', href: '/users.html' }, '管理同事账号')), feedback);
  const title = el('h3');
  const list = el('div', { class: 'lan-addresses' });
  const tips = el('ul', { class: 'muted lan-tips' },
    el('li', {}, '同事须连接同一公司 WiFi 或内网，用独立账号登录。建议单独建号并分配权限。'),
    el('li', {}, '本机休眠、合盖或退出软件会断开访问。连不上时，请检查 Windows 防火墙端口和 WiFi 客户端隔离。'),
    el('li', {}, '局域网直连使用 HTTP 明文传输，仅限可信公司内网。'));
  let current;
  save.hidden = true;

  function addressRow(row) {
    const code = el('code', {}, row.url);
    const copy = el('button', { type: 'button', class: 'btn', onclick: async () => {
      try {
        await navigator.clipboard.writeText(row.url);
        feedback.textContent = '已复制 ' + row.url;
      } catch {
        window.getSelection?.()?.selectAllChildren(code);
        feedback.textContent = '无法自动复制，请选中地址后按 Ctrl+C 或长按复制。';
      }
    } }, '复制地址');
    const label = row.interfaceName + (row.virtual ? ' · 虚拟网卡' : row.recommended ? ' · 推荐' : '');
    return el('div', { class: 'lan-address' + (row.recommended ? ' is-recommended' : '') },
      el('div', {}, el('span', { class: 'muted' }, label), code), copy);
  }

  function render(state) {
    current = state;
    controls.hidden = save.hidden = tips.hidden = !state.supported;
    enabled.checked = state.enabled;
    port.value = String(state.port);
    badge.className = 'sync-pill' + (state.error ? ' is-conflict' : state.running ? ' is-ok' : '');
    badge.textContent = !state.supported ? '只读' : state.error ? '启动异常' :
      state.running ? '已开启 · 局域网可访问' : '未开启 · 仅本机可访问';
    summary.textContent = (state.running || state.mode === 'remote-server' ? '监听端口 ' : '配置端口 ') + state.actual_port;
    detail.textContent = state.disabled_reason || state.error || '';
    title.textContent = state.running ? '同事访问地址' : state.supported ? '本机地址预览（未开放）' : '本机地址参考';
    list.replaceChildren();
    for (const row of state.addresses) list.append(addressRow(row));
    if (!state.addresses.length) list.append(el('p', { class: 'muted' }, '未检测到可用局域网 IPv4 地址，请检查 WiFi 或网线连接后点击刷新'));
  }

  async function load(body) {
    save.disabled = refresh.disabled = enabled.disabled = port.disabled = true;
    feedback.textContent = '';
    try {
      if (body) {
        const ifMatch = '"lan-' + Number(current.enabled) + '-' + current.port + '"';
        render(await api('/lan-share/config', { method: 'PUT', body, ifMatch }));
        feedback.textContent = '已保存并应用';
      } else {
        render(await api('/lan-share/state'));
      }
    } catch (error) {
      if (error.data?.addresses) render(error.data);
      else {
        if (!current) badge.textContent = '读取失败';
        feedback.textContent = error.message || '请刷新后重试';
      }
    } finally { save.disabled = refresh.disabled = enabled.disabled = port.disabled = false; }
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!current?.supported || save.disabled) return;
    return load({ enabled: enabled.checked, port: Number(port.value) });
  });
  load();
  return el('section', { class: 'panel', id: 'lan-share-panel' },
    el('div', { class: 'p-head' }, el('h2', { class: 'p-title' }, '局域网共享（本机服务）')),
    el('div', { class: 'panel-body' }, status, detail, form, title, list, tips));
}

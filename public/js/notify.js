import { api, el } from './api.js';
import { iconEl } from './icons.js';

const statusLabel = { delivered: '已投递', late: '停机或延迟补发', failed: '投递失败', unknown: '结果不明' };
const notificationTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short',
});
export const showBeijingTime = iso => notificationTime.format(new Date(iso));
let mounted = false;

export function mountNotifications(nav) {
  if (mounted) return;
  mounted = true;
  const badge = el('span', { class: 'notify-count', hidden: '' });
  const button = el('button', { class: 'iconbtn notify-button', type: 'button', title: '提醒', 'aria-label': '提醒', 'aria-expanded': 'false' }, iconEl('bell'), badge);
  const hint = el('p', { class: 'muted notify-hint' }, '软件关闭或电脑关机期间可能错过准时提醒。');
  const state = el('p', { class: 'muted notify-status-note', role: 'status', hidden: '' });
  const list = el('div', { class: 'notify-list' }, el('span', { class: 'muted' }, '暂无提醒'));
  const allRead = el('button', { class: 'btn ghost small notify-read-all', type: 'button' }, '全部标为已读');
  const history = el('button', { class: 'btn ghost small notify-history', type: 'button' }, '加载较早通知');
  history.hidden = true;
  const head = el('div', { class: 'notify-head' },
    el('div', { class: 'notify-head-copy' }, hint, state),
    allRead);
  const dropdown = el('div', { class: 'notify-dropdown', hidden: '' }, head, list, history);
  const wrap = el('div', { class: 'notify-wrap' }, button, dropdown);
  nav.querySelector('.spacer')?.after(wrap);

  let next = null;
  let refreshId = 0;
  let framePending = false;
  const showing = new Set();

  function fitDropdown() {
    if (!dropdown.style?.setProperty) return;
    dropdown.style.setProperty('--notify-shift-x', '0px');
    if (dropdown.hidden || typeof dropdown.getBoundingClientRect !== 'function') return;
    const viewportWidth = typeof innerWidth === 'number' ? innerWidth : 0;
    if (viewportWidth <= 720) return;
    const rect = dropdown.getBoundingClientRect();
    if (!rect || !rect.width) return;
    const pad = 12;
    let shift = 0;
    if (rect.left < pad) shift = Math.ceil(pad - rect.left);
    else if (rect.right > viewportWidth - pad) shift = -Math.ceil(rect.right - (viewportWidth - pad));
    if (shift) dropdown.style.setProperty('--notify-shift-x', `${shift}px`);
  }

  async function markShown() {
    if (dropdown.hidden || document.hidden) return;
    const bounds = list.getBoundingClientRect();
    for (const item of list.querySelectorAll('[data-unshown]')) {
      const rowBounds = item.getBoundingClientRect();
      const id = item.dataset.unshown;
      if (rowBounds.bottom <= bounds.top || rowBounds.top >= Math.min(bounds.bottom, innerHeight) || showing.has(id)) continue;
      showing.add(id);
      try {
        await api(`/notifications/${id}/shown`, { method: 'POST' });
        delete item.dataset.unshown;
      } catch { /* The next visible render can confirm it. */ }
      finally { showing.delete(id); }
      if (dropdown.hidden || document.hidden) break;
    }
  }

  function afterPaint() {
    if (framePending) return;
    framePending = true;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      framePending = false;
      fitDropdown();
      markShown();
    }));
  }

  function render(row) {
    const links = row.case_id ? el('a', { class: 'notify-case', href: `/case.html?id=${row.case_id}` }, row.case_name || '打开案件') : null;
    const read = row.read_at ? el('span', { class: 'muted notify-read-done' }, '已读') :
      el('button', { class: 'btn ghost small notify-read-btn', type: 'button', onclick: async () => {
        try { await api(`/notifications/${row.id}/read`, { method: 'POST' }); await refresh(); } catch { /* api reports errors */ }
      } }, '标为已读');
    return el('div', { class: 'notify-item', 'data-unshown': row.shown_at ? null : row.id },
      el('strong', { class: 'notify-title' }, row.title),
      row.body && row.body !== row.title ? el('p', { class: 'notify-body' }, row.body) : null,
      el('div', { class: 'notify-meta' },
        el('small', { class: 'notify-time' }, showBeijingTime(row.planned_at), ' 北京时间'),
        links),
      el('div', { class: 'notify-foot' },
        el('span', { class: 'notify-status' }, statusLabel[row.status] || row.status),
        read));
  }

  async function refresh() {
    const id = ++refreshId;
    try {
      const [rows, info] = await Promise.all([api('/notifications'), api('/notifications/status')]);
      if (id !== refreshId) return;
      badge.textContent = info.unread || '';
      badge.hidden = !info.unread;
      allRead.disabled = !info.unread;
      state.textContent = [info.enabled ? '' : '自动提醒已关闭', info.overdue ? `当前有 ${info.overdue} 项逾期待办或期限` : ''].filter(Boolean).join('。');
      state.hidden = !state.textContent;
      if (dropdown.hidden) return;
      list.replaceChildren(...(rows.length ? rows.map(render) : [el('span', { class: 'muted' }, '暂无提醒')]));
      next = rows.length === 30 ? rows.at(-1).id : null;
      history.hidden = !next;
      afterPaint();
    } catch {
      state.textContent = '暂时无法读取通知';
      state.hidden = false;
    }
  }

  history.addEventListener('click', async () => {
    history.disabled = true;
    const id = refreshId;
    try {
      const rows = await api(`/notifications?before=${next}`);
      if (id !== refreshId) return;
      list.append(...rows.map(render));
      next = rows.length === 30 ? rows.at(-1).id : null;
      history.hidden = !next;
      afterPaint();
    } catch { /* api reports errors */ }
    finally { history.disabled = false; }
  });
  list.addEventListener('scroll', afterPaint);
  allRead.addEventListener('click', async () => {
    try { await api('/notifications/read-all', { method: 'POST' }); await refresh(); } catch { /* api reports errors */ }
  });
  function setOpen(open) {
    dropdown.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) {
      fitDropdown();
      refresh();
    } else if (dropdown.style?.setProperty) {
      dropdown.style.setProperty('--notify-shift-x', '0px');
    }
  }
  button.addEventListener('click', () => setOpen(dropdown.hidden));
  window.addEventListener?.('resize', fitDropdown);
  document.addEventListener('click', event => { if (!wrap.contains(event.target)) setOpen(false); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') setOpen(false); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

  if (window.EventSource) {
    const stream = new EventSource('/api/notifications/stream');
    // SSE announces a change. Exposure is confirmed when a row becomes visible in the center.
    let refreshTimer;
    stream.addEventListener('reminder', () => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(refresh, 150);
    });
    window.addEventListener('pagehide', () => { clearTimeout(refreshTimer); stream.close(); }, { once: true });
  }
  refresh();
}

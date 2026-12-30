// 复用原顶栏结构，链接仅指向当前已开放的页面。
import { api, el } from './api.js';
import { iconEl } from './icons.js';
import { initSkinSwitcher } from './skin.js';
import { mountNotifications } from './notify.js';

const LINKS = [
  ['/', '今日', 'today'],
  ['/cases.html', '案件', 'cases'],
  ['/calendar.html', '日历', 'calendar'],
  ['/overview.html', '统计总览', 'stats'],
  ['/profile.html', '用户中心', 'user'],
  ['/about.html', '关于', 'info'],
];

export const ROLE_LABEL = { admin: '管理员', editor: '编辑人员', viewer: '只读人员' };
export const mayWriteCases = user => user.role_key === 'admin' || user.role_key === 'editor';

export async function logout() {
  await api('/logout', { method: 'POST' });
  location.replace('/login.html');
}

// 皮肤三键：专业(亮·默认) · 纸感(亮) · 深色(暗)。
// auto 不占键位——它由「未设置 data-skin」表达，切到 auto 走 profile 页的皮肤卡。
const SKIN_KEYS = [
  ['pro',   '专业', '专业：亮色扁平，等宽数字'],
  ['paper', '纸感', '纸感：暖白纸底，衬线排印'],
  ['jade',  '深色', '深色：中性暗灰表面，高对比易读'],
];

// 顶栏导航 = 纯文字（图标只留给移动端下拉：纵向菜单里图标才是有效的扫读辅助）
function navLink(href, label, path, ic) {
  return el('a', {
    href,
    class: href === path ? 'active' : '',
    'aria-current': href === path ? 'page' : undefined,
  }, ic ? iconEl(ic) : null, label);
}

export async function mountNav({ localOnly = false, session } = {}) {
  // 部署指引由 pageAuth 检查登录态，页面本身不读取账号或轮询提醒。
  const user = localOnly ? null : (session ?? await api('/auth/me')).user;
  let path = location.pathname === '/index.html' ? '/' : location.pathname;
  if (path === '/case.html' || path === '/case-board.html') path = '/cases.html';
  if (path === '/users.html') path = '/profile.html';

  const hamburger = el('button', { class: 'hamburger', 'aria-label': '菜单', 'aria-expanded': 'false' }, iconEl('menu'));
  const dropdown = el('div', { class: 'nav-dropdown' },
    LINKS.map(([href, label, ic]) => navLink(href, label, path, ic))
  );
  const nav = el('nav', { class: 'topnav' },
    hamburger,
    el('a', { class: 'brand', href: '/' },
      el('span', { class: 'seal', 'aria-hidden': 'true' }, '卷'),
      el('b', {}, '案卷')
    ),
    el('div', { class: 'links' },
      LINKS.map(([href, label]) => navLink(href, label, path))
    ),
    el('div', { class: 'spacer' }),
    el('div', { class: 'skins', role: 'group', 'aria-label': '主题皮肤切换' },
      SKIN_KEYS.map(([value, label, title]) => el('button', {
        class: 'sk',
        type: 'button',
        'data-skin-value': value,
        'aria-pressed': 'false',   // 真值由 skin.js 接管（auto 时点亮实际生效的那枚）
        title,
      }, label))
    ),
    user && el('span', { class: 'navbadge', id: 'nav-identity' }, `${user.display_name} · ${ROLE_LABEL[user.role_key]}`),
    user && el('button', {
      class: 'iconbtn', 'aria-label': '退出登录', title: '退出登录',
      onclick: async event => {
        const button = event.currentTarget;
        button.disabled = true;
        try { await logout(); } catch { button.disabled = false; }
      },
    }, iconEl('logout')),
    dropdown
  );

  document.body.prepend(nav);
  initHamburger(hamburger, dropdown);
  initSkinSwitcher(nav);
  if (user) {
    mountNotifications(nav);
    mountSyncIndicator(nav, user);
  }
  mountUpdateIndicator(nav);
  return user;
}

function mountUpdateIndicator(nav) {
  const bridge = window.anjianUpdaterStatus;
  if (!bridge) return;
  const label = el('span');
  const badge = el('a', { class: 'nav-update-badge', href: '/about.html#update', hidden: '' },
    el('span', { class: 'nav-update-dot', 'aria-hidden': 'true' }), label);
  const identity = nav.querySelector('#nav-identity');
  if (identity) identity.before(badge);
  else nav.append(badge);
  function render({ status, latestVersion, percent }) {
    const value = {
      available: '有新版本 v' + latestVersion,
      downloading: percent == null ? '更新中' : '更新中 ' + percent + '%',
      verifying: '校验中', ready_to_install: '更新就绪', installing: '启动安装中',
      download_failed: '更新异常', verify_failed: '更新异常', install_failed: '更新异常',
    }[status];
    badge.hidden = !value;
    label.textContent = value || '';
    badge.classList.toggle('is-error', value === '更新异常');
    badge.classList.toggle('is-ready', status === 'ready_to_install');
  }
  let changed = false;
  bridge.onState(state => { changed = true; render(state); });
  bridge.getState().then(state => { if (!changed) render(state); }).catch(() => { badge.hidden = true; });
}

function mountSyncIndicator(nav, user) {
  if (user.role_key !== 'admin') return;
  let active = false;
  try { active = localStorage.getItem('anjuan-sync-active') === '1'; } catch { active = false; }
  if (!active) return;

  const badge = el('a', {
    class: 'nav-sync-badge',
    href: '/profile.html#sync-panel',
    title: '双向数据同步状态',
  }, el('span', { class: 'nav-sync-dot', 'aria-hidden': 'true' }), el('span', { class: 'nav-sync-text' }, '同步'));
  const identityEl = nav.querySelector('#nav-identity');
  if (identityEl) nav.insertBefore(badge, identityEl);
  else nav.append(badge);

  async function refreshBadge() {
    try {
      const state = await api('/sync/state');
      const d = state?.desktop || {};
      if (state?.mode !== 'desktop' || !d.enabled) {
        try { localStorage.setItem('anjuan-sync-active', '0'); } catch { /* ignore */ }
        badge.remove();
        return;
      }
      badge.className = 'nav-sync-badge';
      const labelEl = badge.querySelector('.nav-sync-text');
      if (d.conflict) {
        badge.classList.add('is-conflict');
        if (labelEl) labelEl.textContent = '同步冲突';
      } else if (state.busy) {
        badge.classList.add('is-busy');
        if (labelEl) labelEl.textContent = '同步中';
      } else if (d.last_error) {
        badge.classList.add('is-warn');
        if (labelEl) labelEl.textContent = '同步异常';
      } else if (d.local_dirty) {
        badge.classList.add('is-warn');
        if (labelEl) labelEl.textContent = '待同步';
      } else {
        badge.classList.add('is-ok');
        if (labelEl) labelEl.textContent = d.base_revision > 0 ? `已同步 #${d.base_revision}` : '已启用同步';
      }
    } catch { /* ignore transient errors */ }
  }
  refreshBadge();
}

// 移动端汉堡菜单：展开/收起 + 外点关闭 + Escape 关闭 + 点链接自收
function initHamburger(hamburger, dropdown) {
  hamburger.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = dropdown.classList.toggle('open');
    hamburger.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', (e) => {
    if (!dropdown.contains(e.target) && !hamburger.contains(e.target)) {
      dropdown.classList.remove('open');
      hamburger.setAttribute('aria-expanded', 'false');
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      dropdown.classList.remove('open');
      hamburger.setAttribute('aria-expanded', 'false');
    }
  });
  dropdown.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => {
      dropdown.classList.remove('open');
      hamburger.setAttribute('aria-expanded', 'false');
    });
  });
}

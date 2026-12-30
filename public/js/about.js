import { api, el } from './api.js';
import { mountNav } from './nav.js';
import { renderReleaseNotes } from './release-notes.js';

const session = await api('/auth/me');
await mountNav({ session });
const byId = id => document.getElementById('update-' + id);
const hint = byId('hint');
const summary = byId('summary');
const actions = byId('actions');
const errorDetail = byId('error');
const updater = window.anjianUpdater;

function showError(message) {
  errorDetail.hidden = !message;
  errorDetail.querySelector('p').textContent = message || '';
}

function bytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 ** 2) return (n / 1024).toFixed(1) + ' KiB';
  return (n / 1024 ** 2).toFixed(2) + ' MiB';
}

function button(label, onclick, primary = false) {
  return el('button', { type: 'button', class: primary ? 'btn primary' : 'btn', onclick }, label);
}

async function mountDesktop() {
  const title = el('h2', { id: 'update-title' });
  const meta = el('p');
  const notes = el('div', { class: 'update-release-notes', tabindex: '0', 'aria-label': '更新日志' });
  const progress = el('progress', { class: 'update-progress-track', max: '100', 'aria-label': '下载进度' });
  const statusText = el('p', { role: 'status' });
  const detail = el('p', { class: 'update-error-detail', role: 'alert' });
  const footer = el('div', { class: 'update-actions' });
  const dialog = el('dialog', { class: 'update-dialog', 'aria-labelledby': title.id },
    title, meta, notes, statusText, progress, detail, footer);
  const confirm = el('dialog', { class: 'update-dialog update-confirm', 'aria-labelledby': 'update-confirm-title' },
    el('h2', { id: 'update-confirm-title' }, '确认启动安装？'),
    el('p', {}, '请先保存工作。安装向导启动后案卷将退出，安装完成后请手动打开案卷。'),
    el('div', { class: 'update-actions' }, button('暂不安装', () => confirm.close()),
      button('确认安装', () => { confirm.close(); return invoke('install'); }, true)));
  document.body.append(dialog, confirm);
  let state;
  const show = () => { if (!dialog.open) dialog.showModal(); };
  const showFromHash = () => { if (location.hash === '#update' && state && state.status !== 'idle') show(); };
  const check = button('检查更新', () => invoke('check'), true);
  const view = button('查看更新', show);
  actions.append(check, view);
  const close = button('关闭', () => dialog.close());
  const github = button('在 GitHub 查看', () => invoke('openReleasePage'));
  const labels = {
    idle: '尚未检查更新', checking: '正在检查更新…', latest: '已是最新正式版或更高版本',
    available: '发现新版本', downloading: '正在下载', verifying: '正在校验安装包…',
    ready_to_install: '更新就绪，SHA-256 校验通过', installing: '正在启动安装向导…',
    check_failed: '检查更新失败', download_failed: '下载失败', verify_failed: '校验失败', install_failed: '安装向导启动失败',
  };

  async function invoke(method) {
    try {
      const result = await updater[method]();
      if (method === 'check' && result.status === 'available') show();
    } catch (error) {
      showError(error.message);
      detail.textContent = error.message;
      detail.hidden = false;
    }
  }

  function render(next) {
    const previous = state;
    state = next;
    const { status, currentVersion, latestVersion, percent, receivedBytes, totalBytes, error } = state;
    byId('version').textContent = '当前版本 v' + currentVersion;
    if (!state.supported) {
      actions.hidden = true;
      hint.textContent = state.disabledReason || '软件内更新仅适用于 Windows 桌面安装版。';
      return;
    }
    hint.textContent = '仅在你点击检查或下载时连接 GitHub，不发送案件或账号信息。安装包未代码签名，SHA-256 仅校验文件完整性。';
    const downloading = status === 'downloading';
    const busy = downloading || status === 'verifying' || status === 'installing';
    check.disabled = busy || status === 'checking';
    view.hidden = !latestVersion;
    const amount = downloading ? ' · ' + bytes(receivedBytes) +
      (totalBytes ? ' / ' + bytes(totalBytes) + ' · ' + percent + '%' : '') : '';
    summary.textContent = statusText.textContent = labels[status] + (status === 'available' ? ' v' + latestVersion : '') + amount;
    showError(error);
    detail.hidden = !error;
    detail.textContent = error || '';
    progress.hidden = !downloading && status !== 'verifying';
    if (downloading && percent != null) progress.setAttribute('value', percent);
    else progress.removeAttribute('value');
    if (previous?.status === status && previous.latestVersion === latestVersion) return;
    title.textContent = latestVersion ? 'v' + currentVersion + ' → v' + latestVersion : '软件更新';
    meta.textContent = latestVersion ? '发布于 ' + (state.publishedAt?.slice(0, 10) || '未知日期') +
      ' · 安装包 ' + bytes(state.size) + ' · 未代码签名' : '';
    notes.hidden = !latestVersion;
    if (previous?.latestVersion !== latestVersion) {
      notes.replaceChildren(...renderReleaseNotes(state.notes || '暂无更新日志', el));
    }
    footer.replaceChildren(close);
    if (latestVersion) footer.append(github);
    if (downloading) footer.append(button('取消下载', () => invoke('cancel')));
    if (['available', 'download_failed', 'verify_failed'].includes(status)) {
      footer.append(button(status === 'available' ? '立即更新' : '重新下载', () => invoke('download'), true));
    }
    if (status === 'ready_to_install' || status === 'install_failed') {
      footer.append(button(status === 'install_failed' ? '重试安装' : '启动安装', () => confirm.showModal(), true));
    }
    if (status === 'check_failed') footer.append(button('重新检查', () => invoke('check'), true));
  }
  updater.onState(render);
  const snapshot = await updater.getState();
  if (!state) render(snapshot);
  window.addEventListener('hashchange', showFromHash);
  document.querySelector('.nav-update-badge')?.addEventListener('click', showFromHash);
  showFromHash();
}

if (updater) {
  await mountDesktop().catch(error => showError(error.message));
} else {
  byId('version').textContent = session.app_version ? '当前服务端版本 v' + session.app_version : '当前运行版本未知';
  hint.append('软件内下载安装仅适用于 Windows 桌面端，服务器部署版请参考',
    el('a', { href: '/deploy.html' }, '部署指引'), '或',
    el('a', { href: 'https://github.com/bluntvoice/anjuan/releases', target: '_blank', rel: 'noopener noreferrer' },
      'GitHub Releases'), '升级。');
}

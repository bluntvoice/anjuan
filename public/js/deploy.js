import { el } from './api.js';
import { mountNav } from './nav.js';
import { modes, audit, deployment, markdown } from './deploy-config.js';

await mountNav({ localOnly: true });
const field = name => document.getElementById('deploy-' + name);
const mode = field('mode');
const origin = field('origin');
const port = field('port');
const dir = field('dir');
const proxy = field('proxy');
const download = field('download');
const feedback = field('feedback');
const steps = field('steps');
const error = field('error');
const route = field('route');
let feedbackTimer;

function announce(message) {
  clearTimeout(feedbackTimer);
  feedback.textContent = message;
  feedbackTimer = setTimeout(() => { feedback.textContent = ''; }, 3500);
}

function codeBlock([title, , content]) {
  const code = el('code', {}, content);
  const copy = el('button', { type: 'button', class: 'btn small', 'aria-label': '复制 ' + title,
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(content);
        announce('已复制 · ' + title);
      } catch {
        const selection = window.getSelection();
        selection?.selectAllChildren(code);
        announce('无法自动复制，请长按选区或按 Ctrl+C 复制。');
      }
    },
  }, '复制');
  return el('div', { class: 'deploy-block' },
    el('div', { class: 'deploy-file' }, el('h3', {}, title), copy),
    el('pre', { tabindex: '0', 'aria-label': title }, code));
}

function card({ title, note, blocks, checks }, i) {
  return el('section', { class: 'panel deploy-step' },
    el('div', { class: 'p-head' },
      el('span', { class: 'deploy-index' }, '0' + (i + 1)), el('h2', { class: 'p-title' }, title)),
    el('div', { class: 'panel-body' }, el('p', {}, note), blocks.map(codeBlock),
      checks ? el('ul', {}, checks.map(text => el('li', {}, text))) : null));
}

function render() {
  const trial = mode.value === 'trial';
  field('proxy-field').hidden = trial;
  route.classList.toggle('is-trial', trial);
  download.disabled = true;
  steps.replaceChildren();
  route.textContent = '';
  let plan;
  try {
    plan = deployment({ mode: mode.value, origin: origin.value, dir: dir.value, port: port.value, proxy: proxy.value });
  } catch (e) {
    error.textContent = e.message;
    error.hidden = false;
    return;
  }
  error.hidden = true;
  error.textContent = '';
  route.textContent = plan.route;
  steps.replaceChildren(...plan.steps.map(card));
  download.disabled = false;
  return plan;
}

field('audit').replaceChildren(...audit.map(([label, text]) =>
  el('li', {}, el('strong', {}, label), el('p', {}, text))));
for (const [value, label] of Object.entries(modes)) mode.append(el('option', { value }, label));

// 切回公司方案时保留已填写的域名，试用数据默认单独存放。仅保存在本页内存。
const company = { origin: origin.value, dir: dir.value, port: port.value };
const trial = { origin: 'http://203.0.113.10:3000', dir: '/srv/anjuan/trial', port: '3000' };
let current = company;
mode.addEventListener('change', () => {
  Object.assign(current, { origin: origin.value, dir: dir.value, port: port.value });
  current = mode.value === 'trial' ? trial : company;
  origin.value = current.origin;
  dir.value = current.dir;
  port.value = current.port;
  render();
});
proxy.addEventListener('change', render);
for (const input of [origin, dir, port]) input.addEventListener('input', render);
download.addEventListener('click', () => {
  const plan = render();
  if (!plan) return;
  const blob = new Blob([markdown(plan)], { type: 'text/markdown;charset=utf-8' });
  const href = URL.createObjectURL(blob);
  const link = el('a', { href, download: '案卷-IT交付清单.md' });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
});
render();

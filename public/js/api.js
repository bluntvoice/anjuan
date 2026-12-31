export async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(opts.ifMatch ? { 'If-Match': opts.ifMatch } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) {
    // 带业务错误码的 401 交给调用方处理，只有会话失效才跳转登录。
    let body = null;
    try { body = await res.clone().json(); } catch { /* body 不是 JSON，按无 code 处理 */ }
    if (!body || typeof body.code !== 'string' || !body.code) {
      location.href = '/login.html';
      throw new Error('unauthorized');
    }
  }
  if (!res.ok) {
    let data = null;
    let msg = res.status === 403 ? '权限不足，暂无操作权限' : '操作未能完成，请稍后重试';
    try {
      data = await res.json();
      msg = data?.error || msg;
    } catch { /* noop */ }
    toast('❌ ' + msg);
    const error = new Error(msg);
    error.status = res.status;
    error.code = data?.code || '';
    error.data = data;
    throw error;
  }
  return res.json();
}

export function toast(msg, ms = 2200) {
  let t = document.getElementById('toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.remove('has-action');
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), ms);
}

// 带「撤销」按钮的提示条：一点就生效的动作（完成 / 放弃）误点后可在 ms 内退回。
// 撤销只触发一次；新的 toast 会顶掉旧按钮。
export function toastUndo(msg, onUndo, ms = 5000) {
  toast(msg, ms);
  const t = document.getElementById('toast');
  const btn = el('button', {
    class: 'toast-action', type: 'button',
    onclick: async () => {
      btn.disabled = true;
      clearTimeout(t._timer);
      t.classList.remove('show', 'has-action');
      try { await onUndo(); } catch (error) { if (!error.status) toast('❌ ' + error.message); }
    },
  }, '撤销');
  t.append(btn);
  t.classList.add('has-action');
}

export function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) n.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined) continue;
    n.append(c.nodeType ? c : document.createTextNode(c));
  }
  return n;
}

export function fmtDaysLeft(n) {
  if (n < 0) return `逾期 ${-n} 日`;
  if (n === 0) return '今日截止';
  return `剩 ${n} 日`;
}

export function todayStr() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
}

export const SEV_LABEL = { critical: '紧急', high: '重要', normal: '一般' };
export const STATUS_LABEL = { pending: '在追', done: '已完成', missed: '已错过', waived: '已放弃' };

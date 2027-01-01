import { el } from './api.js';
import { iconEl } from './icons.js';
import { CURRENCIES, DEFAULT_CURRENCY, currencyShortLabel, formatMoneyFen } from './currency.js';

function removeButton(label, remove) {
  return el('button', { type: 'button', class: 'btn small ghost claim-remove', title: label, 'aria-label': label,
    onclick: remove }, iconEl('trash'));
}

export const dispositionLabels = { judgment: '判决', mediation: '调解', ruling: '裁定' };

export function itemEditor(container, add, title, items = []) {
  function renumber() {
    [...container.children].forEach((row, i) => {
      row.firstChild.textContent = (i + 1) + '.';
      row.querySelector('textarea').setAttribute('aria-label', title + ' ' + (i + 1));
    });
    add.disabled = container.children.length >= 100;
  }
  function append(content = '') {
    const input = el('textarea', { rows: 2, placeholder: '逐项填写，每项最多 1000 字' });
    input.value = content;
    input.addEventListener('input', () => {
      const invalid = [...input.value.trim()].length > 1000 || /\p{Cc}/u.test(input.value.replaceAll('\n', ''));
      input.setCustomValidity(invalid ? title + '每项最多 1000 字，不能包含控制字符' : '');
    });
    const row = el('div', { class: 'claim-row' }, el('span', { class: 'meta' }), input,
      removeButton('删除' + title, () => { row.remove(); renumber(); }));
    container.append(row);
    return input;
  }
  add.prepend(iconEl('circlePlus'));
  add.addEventListener('click', () => {
    if (container.children.length >= 100) return;
    const input = append();
    renumber();
    input.focus();
  });
  function fill(items) {
    container.replaceChildren();
    if (!items.length) append();
    for (const item of items) append(item.content);
    renumber();
  }
  fill(items);
  const read = () => [...container.querySelectorAll('textarea')].map(input => input.value.trim()).filter(Boolean);
  return { fill, read };
}

function groupedAmount(value) {
  return value.replace(/\B(?=(\d{3})+\.)/g, ',');
}

function subtotal(items) {
  const sums = new Map();
  for (const { currency, amount } of items) {
    const parts = /^\+?(0|[1-9]\d{0,13})(?:\.(\d{1,2}))?$/.exec(amount);
    if (!parts) return '请填写非负金额，最多两位小数';
    const fen = BigInt(parts[1]) * 100n + BigInt((parts[2] || '').padEnd(2, '0'));
    const sum = (sums.get(currency) ?? 0n) + fen;
    if (sum > BigInt(Number.MAX_SAFE_INTEGER)) return currency + ' 合计超出安全整数范围';
    sums.set(currency, sum);
  }
  return '小计 ' + CURRENCIES.filter(c => sums.has(c.code))
    .map(c => c.code + ' ' + groupedAmount(formatMoneyFen(sums.get(c.code), c.code))).join(' + ');
}

function amountEditor(block, getPrimary, setPrimary) {
  const rows = block.querySelector('[data-amount-rows]');
  const add = block.querySelector('[data-add-amount]');
  const summary = block.querySelector('.claim-subtotal');
  const title = block.getAttribute('aria-label');
  function readItems() {
    return [...rows.children].map(row => ({
      currency: row.querySelector('select').value,
      amount: row.querySelector('.claim-money').value.trim(),
      label: row.querySelector('.claim-label').value.trim(),
    })).filter(item => item.amount || item.label);
  }
  function refresh() {
    const items = readItems();
    add.disabled = rows.children.length >= 100;
    summary.textContent = items.length > 1 ? subtotal(items) : '';
  }
  function append(item = {}) {
    const select = el('select', { 'aria-label': title + '币种' },
      CURRENCIES.map(c => el('option', { value: c.code, title: c.optionLabel }, c.shortLabel)));
    select.value = item.currency || getPrimary();
    const amount = el('input', { class: 'claim-money', inputmode: 'decimal', 'aria-label': title + '数额', placeholder: '金额', oninput: refresh });
    amount.value = item.amount || '';
    const label = el('input', { class: 'claim-label', 'aria-label': title + '名目', placeholder: '名目，如本金（可选）', oninput: refresh });
    label.value = item.label || '';
    const row = el('div', { class: 'claim-amount-row' }, select, amount, label,
      removeButton('删除' + title, () => {
        const first = row === rows.firstChild;
        row.remove();
        if (first && rows.firstChild) setPrimary?.(rows.querySelector('select').value);
        refresh();
      }));
    select.addEventListener('change', () => {
      if (row === rows.firstChild) setPrimary?.(select.value);
      refresh();
    });
    rows.append(row);
    return amount;
  }
  add.prepend(iconEl('plus'));
  add.addEventListener('click', () => { append().focus(); refresh(); });
  function fill(items, fallback) {
    rows.replaceChildren();
    if (items?.length) items.forEach(append);
    else append({ amount: fallback });
    refresh();
  }
  function updateDefault(old, currency, follow) {
    for (const row of rows.children) {
      const select = row.querySelector('select');
      const empty = !row.querySelector('.claim-money').value && !row.querySelector('.claim-label').value;
      if (select.value === old && (follow || empty)) {
        select.value = currency;
      }
    }
    refresh();
  }
  return { fill, read: readItems, updateDefault };
}

export function bindCaseClaims(form) {
  const lists = { claims: itemEditor(form.querySelector('[data-claim-rows]'), form.querySelector('[data-add-claim]'), '诉讼请求') };
  for (const block of form.querySelectorAll('[data-disposition-kind]')) {
    const kind = block.dataset.dispositionKind;
    lists[kind + '_items'] = itemEditor(block.querySelector('[data-disposition-rows]'),
      block.querySelector('[data-add-disposition]'), dispositionLabels[kind]);
  }
  const editors = {};
  let primary, initial;
  // 只换主币种时，服务端会同步原本全为旧主币种的资金明细。按该结果预览和比较，避免误提交其他数组。
  function expected(key, currency) {
    const value = initial[key];
    if (key === 'claim_items' || key === 'currency' || Object.hasOwn(lists, key) || !value.every(item => item.currency === initial.currency)) return value;
    return value.map(item => ({ ...item, currency }));
  }
  function changePrimary(currency) {
    for (const [kind, editor] of Object.entries(editors)) {
      if (kind === 'claim') continue;
      const key = kind + '_items';
      const follow = initial[key].every(item => item.currency === initial.currency)
        && JSON.stringify(editor.read()) === JSON.stringify(expected(key, primary));
      editor.updateDefault(primary, currency, follow);
    }
    primary = currency;
  }
  for (const block of form.querySelectorAll('[data-amount-kind]')) {
    const kind = block.getAttribute('data-amount-kind');
    editors[kind] = amountEditor(block, () => primary, kind === 'claim' ? changePrimary : null);
  }
  function read() {
    const values = { currency: primary };
    for (const [key, editor] of Object.entries(lists)) values[key] = editor.read();
    for (const [kind, editor] of Object.entries(editors)) values[kind + '_items'] = editor.read();
    const items = values.claim_items;
    if (items.length && !items.some(item => item.currency === primary)) values.currency = items[0].currency;
    return values;
  }
  function fill(c = {}) {
    primary = c.currency || DEFAULT_CURRENCY;
    for (const [key, editor] of Object.entries(lists)) editor.fill(c[key] || []);
    for (const [kind, editor] of Object.entries(editors)) editor.fill(c[kind + '_items'], c[kind + '_amount']);
    initial = read();
  }
  function changes() {
    const values = read();
    const patch = {};
    for (const key of Object.keys(values)) {
      if (JSON.stringify(values[key]) !== JSON.stringify(expected(key, values.currency))) patch[key] = values[key];
    }
    if (patch.claim_items) patch.currency = values.currency;
    return patch;
  }
  fill();
  return { fill, read, changes };
}

export function amountSummary(c, kind = 'claim') {
  const items = c[kind + '_items'] || [];
  if (!items.length) {
    const code = c.currency || DEFAULT_CURRENCY;
    if (c[kind + '_amount_fen'] != null) return code + ' ' + groupedAmount(formatMoneyFen(c[kind + '_amount_fen'], code));
    return c[kind + '_amount'] ? currencyShortLabel(code) + groupedAmount(c[kind + '_amount']) : '';
  }
  return items.map(({ currency, amount_fen, label }, i) => {
    const prefix = items.length > 1 ? (i + 1) + '. ' : '';
    const amount = groupedAmount(formatMoneyFen(amount_fen, currency));
    return prefix + currency + ' ' + amount + (label ? ' · ' + label : '');
  }).join('\n');
}

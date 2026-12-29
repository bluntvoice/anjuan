import { el } from './api.js';
import { iconEl } from './icons.js';
import { CURRENCIES, DEFAULT_CURRENCY, currencyShortLabel, formatMoneyFen } from './currency.js';

function removeButton(label, remove) {
  return el('button', { type: 'button', class: 'btn small ghost claim-remove', title: label, 'aria-label': label,
    onclick: remove }, iconEl('trash'));
}

export function claimEditor(container, add, claims = []) {
  function renumber() {
    [...container.children].forEach((row, i) => {
      row.firstChild.textContent = (i + 1) + '.';
      row.querySelector('textarea').setAttribute('aria-label', '诉讼请求 ' + (i + 1));
    });
    add.disabled = container.children.length >= 100;
  }
  function append(content = '') {
    const input = el('textarea', { rows: 2, placeholder: '逐项填写，每项最多 1000 字' });
    input.value = content;
    const row = el('div', { class: 'claim-row' }, el('span', { class: 'meta' }), input,
      removeButton('删除诉讼请求', () => { row.remove(); renumber(); }));
    container.append(row);
    return input;
  }
  add.prepend(iconEl('circlePlus'));
  add.addEventListener('click', () => {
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
  fill(claims);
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

export function bindCaseClaims(form) {
  const claims = claimEditor(form.querySelector('[data-claim-rows]'), form.querySelector('[data-add-claim]'));
  const rows = form.querySelector('[data-amount-rows]');
  const add = form.querySelector('[data-add-amount]');
  const summary = form.querySelector('.claim-subtotal');
  let primary, initial;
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
    for (const tag of form.querySelectorAll('[data-case-currency-tag]')) tag.textContent = currencyShortLabel(primary);
  }
  function append(item = {}) {
    const select = el('select', { 'aria-label': '标的额币种' },
      CURRENCIES.map(c => el('option', { value: c.code, title: c.optionLabel }, c.shortLabel)));
    select.value = item.currency || primary;
    const amount = el('input', { class: 'claim-money', inputmode: 'decimal', 'aria-label': '标的金额', placeholder: '金额', oninput: refresh });
    amount.value = item.amount || '';
    const label = el('input', { class: 'claim-label', 'aria-label': '标的名目', placeholder: '名目，如本金（可选）', oninput: refresh });
    label.value = item.label || '';
    const row = el('div', { class: 'claim-amount-row' }, select, amount, label,
      removeButton('删除标的额', () => {
        const first = row === rows.firstChild;
        row.remove();
        if (first && rows.firstChild) primary = rows.querySelector('select').value;
        refresh();
      }));
    select.addEventListener('change', () => {
      if (row === rows.firstChild) primary = select.value;
      refresh();
    });
    rows.append(row);
    return amount;
  }
  add.prepend(iconEl('plus'));
  add.addEventListener('click', () => { append().focus(); refresh(); });
  function read() {
    const claim_items = readItems();
    const currency = claim_items.length && !claim_items.some(i => i.currency === primary) ? claim_items[0].currency : primary;
    return { claims: claims.read(), claim_items, currency };
  }
  function fill(c = {}) {
    primary = c.currency || DEFAULT_CURRENCY;
    claims.fill(c.claims || []);
    rows.replaceChildren();
    if (c.claim_items?.length) c.claim_items.forEach(append);
    else append({ amount: c.claim_amount });
    refresh();
    initial = read();
  }
  function changes() {
    const values = read();
    const patch = {};
    for (const key of ['claims', 'claim_items', 'currency']) {
      if (JSON.stringify(values[key]) !== JSON.stringify(initial[key])) patch[key] = values[key];
    }
    if (patch.claim_items) patch.currency = values.currency;
    // 仅切换首笔币种时也保留其他明细。
    if (patch.currency && values.claim_items.length) patch.claim_items = values.claim_items;
    return patch;
  }
  fill();
  return { fill, read, changes };
}

export function amountSummary(c) {
  const items = c.claim_items || [];
  if (!items.length) {
    const code = c.currency || DEFAULT_CURRENCY;
    if (c.claim_amount_fen != null) return code + ' ' + groupedAmount(formatMoneyFen(c.claim_amount_fen, code));
    return c.claim_amount ? currencyShortLabel(code) + groupedAmount(c.claim_amount) : '';
  }
  return items.map(({ currency, amount_fen, label }, i) => {
    const prefix = items.length > 1 ? (i + 1) + '. ' : '';
    const amount = groupedAmount(formatMoneyFen(amount_fen, currency));
    return prefix + currency + ' ' + amount + (label ? ' · ' + label : '');
  }).join('\n');
}

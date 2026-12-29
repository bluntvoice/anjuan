import { crc32, deflateRawSync } from 'node:zlib';
import { overviewModel } from '../../public/js/overview-model.js';

const model = overviewModel();
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006';

// Seven in-memory parts with known sizes. ZIP32, UTF-8, raw DEFLATE, fixed DOS date.
function zip(parts) {
  const files = [], directory = [];
  let offset = 0;
  for (const [path, content] of Object.entries(parts)) {
    const name = Buffer.from(path);
    const bytes = Buffer.from(xml + content);
    const compressed = deflateRawSync(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0x21, 12); // 1980-01-01
    local.writeUInt32LE(crc32(bytes), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    files.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    directory.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const end = Buffer.alloc(22);
  const count = Object.keys(parts).length;
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(directory.reduce((n, b) => n + b.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...directory, end]);
}

const styles = `<styleSheet xmlns="${main}">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>
  <fonts count="2">
    <font><sz val="10"/><name val="Arial"/><family val="2"/></font>
    <font><b/><sz val="10"/><color rgb="FF243447"/><name val="Arial"/><family val="2"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEDF1F5"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="3">
    <border/>
    <border><bottom style="thin"><color rgb="FFADB9C6"/></bottom></border>
    <border>${['left', 'right', 'top', 'bottom'].map(side =>
      `<${side} style="hair"><color rgb="FFDDE3EA"/></${side}>`).join('')}</border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="2" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="2" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function column(i) {
  let name = '';
  for (let n = i + 1; n; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
  return name;
}

function safeText(value) {
  const text = String(value ?? '').toWellFormed().replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/gu, '');
  return /^\s*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(text) ? "'" + text : text;
}

function escapeXml(text) {
  // Protect literal SpreadsheetML escape sequences as well as XML entities.
  return text.replace(/_x[0-9a-f]{4}_/gi, token => '_x005F_' + token.slice(1))
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;').replaceAll('\r', '&#13;');
}

function displayWidth(text) {
  let width = 0, longest = 0;
  for (const ch of text) {
    if (ch === '\n' || ch === '\r') width = 0;
    else width += ch.codePointAt(0) > 255 ? 2 : 1;
    longest = Math.max(longest, width);
  }
  return longest;
}

function worksheet(headers, rows, filter = false) {
  const widths = headers.map(label => Math.max(12, displayWidth(label) + 5));
  const letters = headers.map((_, i) => column(i));
  function row(values, index) {
    const cells = values.map((value, i) => {
      const ref = letters[i] + index;
      if (value?.decimal != null) {
        widths[i] = Math.max(widths[i], value.decimal.length + 7);
        return `<c r="${ref}" t="n" s="3"><v>${value.decimal}</v></c>`;
      }
      if (typeof value === 'number') return `<c r="${ref}" t="n" s="2"><v>${value}</v></c>`;
      const text = safeText(value);
      widths[i] = Math.min(60, Math.max(widths[i], displayWidth(text) + 3));
      return `<c r="${ref}" t="inlineStr" s="${index === 1 ? 1 : 2}"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
    });
    return `<row r="${index}"${index === 1 ? ' ht="24" customHeight="1"' : ''}>${cells.join('')}</row>`;
  }
  const body = [row(headers, 1)];
  for (const values of rows) body.push(row(values, body.length + 1));
  const range = 'A1:' + letters.at(-1) + body.length;
  const columns = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`);
  return `<worksheet xmlns="${main}"><dimension ref="${range}"/>
    <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
    <cols>${columns.join('')}</cols><sheetData>${body.join('')}</sheetData>
    ${filter ? `<autoFilter ref="${range}"/>` : ''}</worksheet>`;
}

// Keep both fractional digits in the Excel precision budget. Never coerce money to Number.
function amount(fen) {
  if (fen == null || fen === '') return '';
  const decimal = model.yuan(fen);
  return String(fen).replace(/^-?0*/, '').length <= 15 ? { decimal } : decimal;
}

function caseAmount(c, key) {
  const bucket = key.endsWith('_amount_fen') ? model.amountBucket(c, key) : c[key.replace(/_fen$/, '_by_currency')];
  const codes = model.sortCodes(Object.keys(bucket || {}));
  if (!codes.length) return amount(c[key]);
  if (codes.length === 1 && codes[0] === (c.currency || 'CNY')) return amount(bucket[codes[0]]);
  return codes.map(code => code + ' ' + model.yuan(bucket[code])).join(' + ');
}

// Keep one row per case even when the numbered requests exceed Excel's cell limit.
function claimColumns(claims = []) {
  const parts = [''];
  claims.forEach(({ content }, i) => {
    const line = (i + 1) + '. ' + content;
    const last = parts.at(-1);
    if (last.length + 1 + line.length > 32767) parts.push(line);
    else parts[parts.length - 1] = last ? last + '\n' + line : line;
  });
  return parts;
}

function ledger(cases) {
  const keys = Object.keys(model.columns);
  const headers = keys.map(key => model.columns[key] + (key.endsWith('_fen') ? '（原币）' : ''));
  const claims = cases.map(c => claimColumns(c.claims));
  const count = claims.reduce((max, parts) => Math.max(max, parts.length), 1);
  headers.push('诉讼请求');
  for (let i = 1; i < count; i++) headers.push(`诉讼请求（续${i}）`);
  function* rows() {
    for (const [i, c] of cases.entries()) {
      const values = keys.map(key => key.endsWith('_fen') ? caseAmount(c, key) : model.display(key, c[key]));
      yield [...values, ...claims[i]];
    }
  }
  return worksheet(headers, rows(), true);
}

function statistics({ today, scope_label, filters, summary: s, fx }) {
  const selected = Object.entries(filters).map(([key, value]) =>
    (model.dimensions[key] || '关键词') + '：' + (model.display(key, value) || value || '未填写'));
  const rows = [
    ['统计日', today], ['统计范围', scope_label], ['当前筛选条件', selected.join('\n') || '全部'],
    ['案件总数', s.total_cases], ['在办', s.active_cases], ['已结', s.closed_cases], ['搁置', s.shelved_cases],
    ['重大风险', s.major_risk_cases], ['重要风险', s.important_risk_cases],
    ['期限达标率', s.deadline_compliance_rate == null ? '暂无到期项' : s.deadline_compliance_rate + '%',
      `按期完成 ${s.deadlines_on_time} / 应完成 ${s.deadlines_due_total}`],
  ];
  const metrics = [
    ['claim', '诉讼标的额'], ['exposure', '风险敞口'], ['award', '裁判或调解额'], ['settled', '已回款或赔付'],
    ['lawyer_fee_payable', '律师费应付'], ['lawyer_fee_paid', '律师费已付'], ['lawyer_fee_unpaid', '律师费未付'],
    ['expense_total', '案件费用'], ['expense_paid', '费用已付'], ['expense_unpaid', '费用未付'],
  ];
  for (const [key, label] of metrics) {
    const bucket = s[key + '_by_currency'];
    const codes = model.sortCodes(Object.keys(bucket));
    if (!codes.length) rows.push([label, '—', '无汇总金额']);
    for (const code of codes) rows.push([label, amount(bucket[code]), code]);
  }
  if (fx?.enabled) {
    if (!fx.rates) {
      rows.push(['折合人民币', '暂无官方汇率快照，仅列原币']);
    } else {
      rows.push(['汇率日期', fx.pboc_date || '未提供', '中国人民银行授权中国外汇交易中心公布的人民币汇率中间价']);
      if (s.fx_used_boc) rows.push(['汇率日期', fx.boc_date || '未提供', '中国银行外汇牌价中行折算价（越南盾）']);
      if (fx.stale) rows.push(['汇率状态', '使用历史缓存']);
      for (const [key, label] of metrics) {
        const converted = s[key + '_cny'];
        const missing = Object.keys(converted.missing);
        rows.push([label + '（折合人民币）', amount(converted.cny_fen),
          missing.length ? '部分合计，缺少汇率未计入：' + missing.join('、') : 'CNY']);
      }
    }
  }
  return worksheet(['指标', '统计值', '币种 / 说明'], rows);
}

function relationships(entries) {
  return `<Relationships xmlns="${pkg}/relationships">` + entries.map(([type, target], i) =>
    `<Relationship Id="rId${i + 1}" Type="${rel}/${type}" Target="${target}"/>`).join('') + '</Relationships>';
}

export function overviewXlsx(data) {
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  return zip({
    '[Content_Types].xml': `<Types xmlns="${pkg}/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${mime}sheet.main+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="${mime}styles+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}worksheet+xml"/>
      <Override PartName="/xl/worksheets/sheet2.xml" ContentType="${mime}worksheet+xml"/>
    </Types>`,
    '_rels/.rels': relationships([['officeDocument', 'xl/workbook.xml']]),
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${rel}"><bookViews><workbookView/></bookViews><sheets>
      <sheet name="案件台账" sheetId="1" r:id="rId1"/><sheet name="汇总统计" sheetId="2" r:id="rId2"/>
    </sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': relationships([
      ['worksheet', 'worksheets/sheet1.xml'], ['worksheet', 'worksheets/sheet2.xml'], ['styles', 'styles.xml'],
    ]),
    'xl/styles.xml': styles,
    'xl/worksheets/sheet1.xml': ledger(data.cases),
    'xl/worksheets/sheet2.xml': statistics(data),
  });
}

import fs from 'node:fs';
import { overviewModel } from '../../public/js/overview-model.js';
import { renderOverview } from '../../public/js/overview-render.js';

const css = fs.readFileSync(new URL('../../public/css/overview.css', import.meta.url), 'utf8');

export function overviewHtml(data, { layout = 'auto' } = {}) {
  // Escape slashes too, so even URLs in user notes stay inert and never appear as literal URLs.
  const json = JSON.stringify(data).replace(/[<>&/\u2028\u2029]/g,
    ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
  const layoutAttr = layout === 'mobile' ? ' data-layout="mobile"' : '';
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>案卷 · 企业法务统计总览</title><style>${css}</style></head>
<body class="offline"${layoutAttr}><main id="overview"></main>
<script type="application/json" id="anjuan-report-data">${json}</script>
<script>
${overviewModel.toString()}
${renderOverview.toString()}
renderOverview(JSON.parse(document.getElementById('anjuan-report-data').textContent), overviewModel());
</script></body></html>`;
}

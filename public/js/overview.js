import { mountNav } from './nav.js';
import { api } from './api.js';
import { overviewModel } from './overview-model.js';
import { renderOverview } from './overview-render.js';

await mountNav();
renderOverview(await api('/case-overview'), overviewModel(), {
  open: id => { location.href = '/case.html?id=' + id; },
  download: (format, filters, layout) => {
    const params = new URLSearchParams(filters);
    if (layout && layout !== 'auto') params.set('layout', layout);
    location.href = '/api/case-overview/export.' + format + '?' + params;
  },
});

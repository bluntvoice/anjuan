import { mountNav } from './nav.js';
import { api } from './api.js';
import { overviewModel } from './overview-model.js';
import { renderOverview } from './overview-render.js';

await mountNav();
renderOverview(await api('/case-overview'), overviewModel(), {
  open: id => { location.href = '/case.html?id=' + id; },
  download: (format, filters) => {
    location.href = '/api/case-overview/export.' + format + '?' + new URLSearchParams(filters);
  },
});

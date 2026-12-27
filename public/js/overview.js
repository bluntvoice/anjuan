import { mountNav } from './nav.js';
import { api } from './api.js';
import { overviewModel } from './overview-model.js';
import { renderOverview } from './overview-render.js';

await mountNav();
const model = overviewModel();
async function mount(initialData) {
  const root = document.getElementById('overview');
  root.replaceChildren();
  renderOverview(initialData, model, {
    open: id => { location.href = '/case.html?id=' + id; },
    download: (format, filters, layout) => {
      const params = new URLSearchParams(filters);
      if (layout && layout !== 'auto') params.set('layout', layout);
      location.href = '/api/case-overview/export.' + format + '?' + params;
    },
    refreshFx: async () => {
      await api('/fx-rates/refresh', { method: 'POST', body: {} });
      await mount(await api('/case-overview'));
    },
  });
}
await mount(await api('/case-overview'));

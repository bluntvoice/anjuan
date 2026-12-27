import { api, toast } from './api.js';

export function bindDisplayName(form, user, render) {
  const input = form.elements.display_name;
  const save = form.querySelector('button');
  function paint() {
    input.value = user.display_name;
    render();
  }
  paint();
  save.disabled = false;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    input.readOnly = true;
    try {
      const data = await api('/auth/profile', {
        method: 'PATCH', body: { display_name: input.value, version: user.version },
      });
      Object.assign(user, data.user);
      paint();
      toast('昵称已更新');
    } catch (error) {
      if (!error.status) toast('昵称保存失败，请稍后重试');
    } finally {
      input.readOnly = false;
      save.disabled = false;
    }
  });
}

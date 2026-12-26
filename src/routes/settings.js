import { Router } from 'express';
import { db, audit } from '../db.js';
import { decryptSecret, encryptSecret, maskSecret, resolveMasterKey } from '../lib/secret-box.js';
import { resolveReminderSettings } from '../lib/reminder-plan.js';
import { settingsEvents } from '../lib/settings-events.js';

export function createSettingsRouter() {
  const r = Router();

  const ALLOWED = [
    'name', 'license_no', 'firm', 'phone', 'email', 'address',
    'remind_enabled', 'remind_hearing_eve_time', 'remind_hearing_day_time',
    'remind_deadline_days_before', 'remind_deadline_time', 'remind_task_minutes_before',
    'im_wecom_enabled', 'im_wecom_bot_id', 'im_wecom_remind_mode',
  ];
  const IM_SECRET_KEY = 'im_wecom_secret_encrypted';

  function validateReminderFields(body) {
    const has = (key) => Object.hasOwn(body, key);
    const values = {};
    const timeKeys = ['remind_hearing_eve_time', 'remind_hearing_day_time', 'remind_deadline_time'];
    const integerKeys = [
      ['remind_deadline_days_before', 0, 30],
      ['remind_task_minutes_before', 0, 1440],
    ];
    if (has('remind_enabled')) {
      const v = body.remind_enabled;
      if (!['true', 'false', true, false].includes(v)) return { ok: false, error: 'remind_enabled 必须是 true 或 false' };
      values.remind_enabled = v === false || v === 'false' ? 'false' : 'true';
    }
    for (const key of timeKeys) {
      if (!has(key)) continue;
      const v = String(body[key] ?? '').trim();
      if (v !== '' && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v)) return { ok: false, error: `${key} 必须是 HH:MM 或空串` };
      values[key] = v;
    }
    for (const [key, min, max] of integerKeys) {
      if (!has(key)) continue;
      const v = String(body[key] ?? '').trim();
      if (v !== '' && (!/^\d+$/.test(v) || Number(v) < min || Number(v) > max)) return { ok: false, error: `${key} 必须是 ${min}-${max} 的整数或空串` };
      values[key] = v;
    }
    return { ok: true, values };
  }

  function validateImFields(body) {
    const values = {};
    if (Object.hasOwn(body, 'im_wecom_enabled')) {
      if (!['true', 'false', true, false].includes(body.im_wecom_enabled)) return { ok: false, error: 'im_wecom_enabled 必须是 true 或 false' };
      values.im_wecom_enabled = body.im_wecom_enabled === true || body.im_wecom_enabled === 'true' ? 'true' : 'false';
    }
    if (Object.hasOwn(body, 'im_wecom_bot_id')) {
      const value = String(body.im_wecom_bot_id ?? '').trim();
      if (!value || value.length > 128 || !/^[A-Za-z0-9_-]+$/.test(value)) return { ok: false, error: 'im_wecom_bot_id 格式非法' };
      values.im_wecom_bot_id = value;
    }
    if (Object.hasOwn(body, 'im_wecom_secret')) {
      if (typeof body.im_wecom_secret !== 'string') return { ok: false, error: 'im_wecom_secret 必须是字符串' };
      const raw = body.im_wecom_secret;
      if (raw.length > 4096) return { ok: false, error: 'im_wecom_secret 过长' };
      if (raw.length > 0 && !raw.trim()) return { ok: false, error: 'im_wecom_secret 不能是纯空白字符' };
      values[IM_SECRET_KEY] = raw.trim() ? encryptSecret(raw.trim(), resolveMasterKey()) : '';
    }
    if (Object.hasOwn(body, 'im_wecom_remind_mode')) {
      const mode = String(body.im_wecom_remind_mode ?? '').trim();
      if (!['off', 'preview', 'live'].includes(mode)) return { ok: false, error: 'im_wecom_remind_mode 必须是 off、preview 或 live' };
      values.im_wecom_remind_mode = mode;
    }
    return { ok: true, values };
  }

  function buildSettingsView() {
    const rows = db.prepare('SELECT key, value FROM settings').all();
    const view = Object.fromEntries(
      rows
        .filter((row) => row.key !== IM_SECRET_KEY && !row.key.startsWith('agent_'))
        .map((row) => [row.key, row.value])
    );
    const envBot = String(process.env.ANJIAN_WECOM_BOT_ID || '').trim();
    const envSecret = String(process.env.ANJIAN_WECOM_BOT_SECRET || '');
    const storedSecret = rows.find((row) => row.key === IM_SECRET_KEY)?.value || '';
    let storedValue = '';
    if (storedSecret) { try { storedValue = decryptSecret(storedSecret, resolveMasterKey()); } catch { storedValue = ''; } }
    const imConfigured = envBot || envSecret || rows.some((row) => row.key.startsWith('im_wecom_'));
    if (imConfigured) {
      view.im_wecom_secret_configured = !!(envSecret || storedValue);
      view.im_wecom_secret_source = envSecret ? 'env' : storedValue ? 'stored' : 'none';
      view.im_wecom_secret_masked = (envSecret || storedValue) ? maskSecret(envSecret || storedValue) : null;
      view.im_wecom_bot_id_source = envBot ? 'env' : view.im_wecom_bot_id ? 'stored' : 'none';
      if (envBot) view.im_wecom_bot_id = envBot;
    }
    Object.assign(view, resolveReminderSettings(rows));
    return view;
  }

  r.get('/settings', (req, res) => {
    res.json(buildSettingsView());
  });

  r.put('/settings', (req, res) => {
    const body = req.body || {};

    const reminderKeys = ALLOWED.filter((key) => key.startsWith('remind_'));
    const touchesReminderKey = reminderKeys.some((key) => Object.hasOwn(body, key));
    let reminderValues = {};
    if (touchesReminderKey) {
      const validated = validateReminderFields(body);
      if (!validated.ok) return res.status(400).json({ error: validated.error });
      reminderValues = validated.values;
    }
    const touchesImKey = ['im_wecom_enabled', 'im_wecom_bot_id', 'im_wecom_secret', 'im_wecom_remind_mode'].some((key) => Object.hasOwn(body, key));
    let imValues = {};
    if (touchesImKey) {
      const validated = validateImFields(body);
      if (!validated.ok) return res.status(400).json({ error: validated.error });
      imValues = validated.values;
    }

    const upsert = db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    const pairs = [
      ...ALLOWED
        .filter((k) => Object.prototype.hasOwnProperty.call(body, k))
        .filter((k) => !k.startsWith('remind_'))
        .filter((k) => k !== IM_SECRET_KEY)
        .map((k) => [k, String(body[k] ?? '')]),
      ...Object.entries(reminderValues),
      ...Object.entries(imValues),
    ];
    // 逐键 upsert，整体一个事务：要么这一批键全落，要么一个都不落。
    const written = db.transaction((rows) => {
      for (const [k, v] of rows) upsert.run(k, v);
      return rows.map(([k]) => k);
    })(pairs);

    audit(req.actor, 'update', 'settings', null, written.join(','));
    if (written.some((key) => key.startsWith('im_wecom_'))) settingsEvents.emit('changed', written.filter((key) => key.startsWith('im_wecom_')));

    res.json(buildSettingsView());
  });

  return r;
}

export default createSettingsRouter;

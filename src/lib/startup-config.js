import net from 'node:net';
import { assertPassphraseStrength } from './secret-box.js';

export const DEFAULT_HOST = '127.0.0.1';

export function resolveReminderConfig(env = process.env) {
  const pollRaw = env.ANJIAN_REMIND_POLL_SECONDS ?? '30';
  const catchupRaw = env.ANJIAN_REMIND_CATCHUP_MINUTES ?? '60';
  const pollSeconds = Number(pollRaw);
  const catchupMinutes = Number(catchupRaw);
  if (!/^\d+$/.test(String(pollRaw)) || !Number.isInteger(pollSeconds) || pollSeconds < 1) {
    throw new Error('ANJIAN_REMIND_POLL_SECONDS 必须是大于等于 1 的整数');
  }
  if (!/^\d+$/.test(String(catchupRaw)) || !Number.isInteger(catchupMinutes) || catchupMinutes < 0) {
    throw new Error('ANJIAN_REMIND_CATCHUP_MINUTES 必须是非负整数');
  }
  return Object.freeze({ pollSeconds, catchupMinutes });
}

function configured(value) {
  return typeof value === 'string' && value.length > 0;
}

export function isLoopbackHost(value) {
  const host = String(value || '').trim();
  if (host === '::1') return true;
  return net.isIP(host) === 4 && host.split('.')[0] === '127';
}

export function resolvePublicOrigins(raw) {
  const origins = new Set();
  const hosts = new Set();
  if (raw !== undefined && raw !== '') {
    for (const [index, item] of String(raw).split(',').entries()) {
      const value = item.trim();
      // URL 会折叠点路径、反斜杠和空认证段，先检查原始输入。
      if (!/^https?:\/\/[^\s\\/?#@]+\/?$/i.test(value) || /:\/?$/.test(value)
          || /[\x00-\x1f\x7f]/.test(value) || !URL.canParse(value)) {
        throw new Error('ANJIAN_PUBLIC_ORIGIN 第 ' + (index + 1) + ' 项必须是 HTTP(S) 源，不能含账号、密码、路径、查询或片段');
      }
      const url = new URL(value);
      origins.add(url.origin);
      hosts.add(url.host.toLowerCase());
    }
  }
  return { publicOrigins: Object.freeze([...origins]), publicHosts: Object.freeze([...hosts]) };
}

function validateWecomWsUrl(raw) {
  if (raw === undefined || raw === '') return;
  let parsed;
  try { parsed = new URL(String(raw)); } catch { throw new Error('ANJIAN_WECOM_WS_URL 必须是合法的 WebSocket URL'); }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  const loopback = hostname === 'localhost' || hostname === '::1' || isLoopbackHost(hostname);
  if (parsed.protocol !== 'wss:' && !(parsed.protocol === 'ws:' && loopback)) {
    throw new Error('ANJIAN_WECOM_WS_URL 必须使用 wss://；仅允许回环地址使用 ws://');
  }
}

export function resolveWecomConfig(env = process.env) {
  const bot = String(env.ANJIAN_WECOM_BOT_ID ?? '').trim();
  const secret = String(env.ANJIAN_WECOM_BOT_SECRET ?? '');
  if ((bot && !secret) || (!bot && secret)) throw new Error('ANJIAN_WECOM_BOT_ID 与 ANJIAN_WECOM_BOT_SECRET 必须同时配置');
  validateWecomWsUrl(env.ANJIAN_WECOM_WS_URL);
  return Object.freeze({ botId: bot, secret, wsUrl: String(env.ANJIAN_WECOM_WS_URL || '') });
}

export function unsafeNoAuthAllowed(env = process.env) {
  const host = String(env.HOST || DEFAULT_HOST).trim();
  const nodeEnv = String(env.NODE_ENV || 'development');
  return env.ANJIAN_UNSAFE_NO_AUTH === '1'
    && !env.ANJIAN_PUBLIC_ORIGIN
    && nodeEnv.toLowerCase() !== 'production'
    && isLoopbackHost(host);
}

export function resolveStartupConfig(env = process.env, { identityMode = false } = {}) {
  const host = String(env.HOST || DEFAULT_HOST).trim();
  const nodeEnv = String(env.NODE_ENV || 'development');
  const unsafeRaw = env.ANJIAN_UNSAFE_NO_AUTH;

  if (nodeEnv.toLowerCase() === 'production' && nodeEnv !== 'production') {
    throw new Error('NODE_ENV=production 必须使用小写，避免安全策略解释不一致');
  }
  if (unsafeRaw !== undefined && unsafeRaw !== '' && unsafeRaw !== '1') {
    throw new Error('ANJIAN_UNSAFE_NO_AUTH 只接受精确值 1；不需要时请删除该变量');
  }

  const unsafeNoAuth = unsafeRaw === '1';
  const { publicOrigins, publicHosts } = resolvePublicOrigins(env.ANJIAN_PUBLIC_ORIGIN);
  if (unsafeNoAuth && publicOrigins.length) {
    throw new Error('ANJIAN_UNSAFE_NO_AUTH=1 禁止与 ANJIAN_PUBLIC_ORIGIN 同时启用');
  }
  if (unsafeNoAuth && nodeEnv.toLowerCase() === 'production') {
    throw new Error('production 禁止 ANJIAN_UNSAFE_NO_AUTH=1');
  }
  if (unsafeNoAuth && !isLoopbackHost(host)) {
    throw new Error('ANJIAN_UNSAFE_NO_AUTH=1 只允许绑定 127.0.0.0/8 或 ::1');
  }

  const hasUser = configured(env.ANJIAN_USER);
  const hasHash = configured(env.ANJIAN_PASS_HASH);
  if (!identityMode && !unsafeNoAuth && hasUser !== hasHash) {
    throw new Error('ANJIAN_USER 与 ANJIAN_PASS_HASH 必须同时配置');
  }
  if (!identityMode && !unsafeNoAuth && !hasUser) {
    throw new Error('未配置登录凭据；本机开发如需无鉴权，须显式设置 ANJIAN_UNSAFE_NO_AUTH=1');
  }
  if (!identityMode && !unsafeNoAuth && !isLoopbackHost(host) && !configured(env.ANJIAN_INTERNAL_KEY)) {
    throw new Error('非回环监听必须配置 ANJIAN_INTERNAL_KEY');
  }
  if (identityMode && !isLoopbackHost(host) && !publicOrigins.length) throw new Error('案卷首版仅支持回环监听');

  // 企业微信凭据使用的主密钥在启动时校验，未配置时仍由 secret.key 兜底。
  if (configured(env.ANJIAN_SECRET)) {
    try {
      assertPassphraseStrength(env.ANJIAN_SECRET);
    } catch (error) {
      throw new Error(`ANJIAN_SECRET 配置非法：${error.message}`);
    }
  }

  const wecom = resolveWecomConfig(env);

  return Object.freeze({
    host,
    publicOrigins,
    publicHosts,
    nodeEnv,
    unsafeNoAuth,
    authConfigured: hasUser && hasHash,
    reminders: resolveReminderConfig(env),
    wecom,
  });
}

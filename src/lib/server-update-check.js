import https from 'node:https';

const latest = 'https://api.github.com/repos/bluntvoice/anjuan/releases/latest';
const maxBytes = 2 * 1024 * 1024;

// Only the installed version may be a preview. A stable release wins a numeric tie.
function isNewer(version, currentVersion) {
  const current = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:alpha|beta|rc)\.(0|[1-9]\d*))?$/.exec(currentVersion);
  if (!current) throw new Error('当前版本号格式无效');
  const parts = version.split('.');
  for (let i = 0; i < parts.length; i++) {
    const a = parts[i], b = current[i + 1];
    if (a !== b) return a.length === b.length ? a > b : a.length > b.length;
  }
  return current[4] !== undefined;
}

function request(url, options) {
  return new Promise((resolve, reject) => {
    https.get(url, options, resolve).once('error', reject);
  });
}

async function fetchLatest(requestImpl, currentVersion) {
  const signal = AbortSignal.timeout(15_000);
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'AnJuan-Updater/' + currentVersion };
  let url = new URL(latest);
  for (let hops = 0; ; hops++) {
    if (url.protocol !== 'https:' || url.host !== 'api.github.com' || url.username || url.password) {
      throw new Error('拒绝非官方更新地址');
    }
    signal.throwIfAborted();
    const response = await requestImpl(url.href, { method: 'GET', headers, signal });
    if (response.statusCode !== 200) {
      response.destroy();
      if (![301, 302, 303, 307, 308].includes(response.statusCode) || !response.headers.location) {
        throw new Error('GitHub 请求失败');
      }
      if (hops >= 5) throw new Error('重定向次数超过限制');
      url = new URL(response.headers.location, url);
      continue;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      signal.throwIfAborted();
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > maxBytes) throw new Error('响应超过大小限制');
      chunks.push(bytes);
    }
    signal.throwIfAborted();
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
}

export async function checkServerUpdate({ currentVersion, requestImpl = request }) {
  const data = await fetchLatest(requestImpl, currentVersion);
  if (!data || data.draft || data.prerelease || typeof data.tag_name !== 'string' ||
      !/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(data.tag_name)) {
    throw new Error('仅支持正式发布版本');
  }
  const latestVersion = data.tag_name.slice(1);
  const releaseUrl = 'https://github.com/bluntvoice/anjuan/releases/tag/' + data.tag_name;
  if (data.html_url !== releaseUrl) throw new Error('发布页地址无效');
  if (!isNewer(latestVersion, currentVersion)) {
    return { currentVersion, status: 'latest', latestVersion: '', publishedAt: '', releaseUrl: '', notes: '' };
  }
  return { currentVersion, status: 'available', latestVersion, releaseUrl,
    publishedAt: typeof data.published_at === 'string' ? data.published_at : '',
    notes: typeof data.body === 'string' ? data.body : '' };
}

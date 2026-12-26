import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'anqi-im-e2e-'));
process.env.DB_PATH = path.join(scratch, 'e2e.db');
const { runMigrations, db } = await import('../src/db.js');
const { createImHub } = await import('../src/lib/im/hub.js');
const { createWecomTransport } = await import('../src/lib/im/wecom-transport.js');
const { createWecomMockServer } = await import('./lib/wecom-mock-server.js');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, timeoutMs = 1500) { const deadline = Date.now() + timeoutMs; while (Date.now() < deadline) { if (predicate()) return true; await sleep(10); } return predicate(); }
runMigrations(db);
db.prepare("INSERT INTO settings(key,value) VALUES ('im_wecom_enabled','true'),('im_wecom_remind_mode','preview')").run();
const mock = await createWecomMockServer();
const env = { ANJIAN_WECOM_BOT_ID: 'bot_test_0001', ANJIAN_WECOM_BOT_SECRET: 'secret-test-not-real', ANJIAN_WECOM_WS_URL: mock.url };
const hub = createImHub({ db, env, transportFactory: (options) => createWecomTransport(options) });
await hub.start();
assert.ok(await waitFor(() => hub.status().connection.state === 'ready'));
const challenge = hub.bindStart('e2e-test');
mock.pushMessage({ msgid: 'e2e-bind', userid: 'zhangsan_test', content: challenge.code });
assert.ok(await waitFor(() => hub.status().binding.bound));
assert.ok(await waitFor(() => mock.receivedBy('aibot_respond_msg').length === 1));
for (const msgtype of ['text', 'voice']) {
  const before = mock.receivedBy('aibot_respond_msg').length;
  const message = { msgid: 'e2e-' + msgtype, msgtype, userid: 'zhangsan_test', content: '请记住这一条' };
  mock.pushMessage(message);
  mock.pushMessage(message);
  assert.ok(await waitFor(() => mock.receivedBy('aibot_respond_msg').length > before));
  const stream = mock.receivedBy('aibot_respond_msg')[before].body.stream;
  assert.equal(stream.finish, true);
  assert.equal(stream.content, '当前版本未内置 AI 助理，企业微信仅支持案件提醒推送。');
}
assert.ok(await waitFor(() => hub.status().counters.answered === 2));
assert.equal(mock.receivedBy('aibot_respond_msg').length, 3);
const after = mock.receivedBy('aibot_respond_msg').length;
mock.pushMessage({ msgid: 'e2e-other', userid: 'lisi_test', content: '不应处理' });
await sleep(100);
assert.equal(mock.receivedBy('aibot_respond_msg').length, after);
await hub.stop();
await mock.close();
db.close();
fs.rmSync(scratch, { recursive: true, force: true });
console.log('IM end-to-end SDK/mock/hub flow passed');

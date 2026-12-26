import assert from 'node:assert/strict';
import fs from 'node:fs';
const html = fs.readFileSync('public/profile.html', 'utf8');
const js = fs.readFileSync('public/js/profile.js', 'utf8');
const notify = fs.readFileSync('public/js/notify.js', 'utf8');
const style = fs.readFileSync('public/css/style.css', 'utf8');
// 当前账户界面仅提供站内提醒，企业微信绑定和投递由 IM HTTP 与模拟服务测试覆盖。
assert.doesNotMatch(html + js, /im-wecom-|im_wecom_secret|\/api\/im\/wecom/);
for (const endpoint of ['/notifications', '/notifications/status', '/notifications/read-all']) {
  assert.ok(notify.includes(endpoint), endpoint);
}
assert.match(style, /@media \(max-width: 767px\)/);
for (const dir of ['public', 'public/js']) {
  for (const name of fs.readdirSync(dir).filter((file) => /\.(html|js)$/.test(file))) {
    const source = fs.readFileSync(dir + '/' + name, 'utf8');
    assert.doesNotMatch(source, /agent-(?:drawer|model-options)\.js|\/api\/agent\b|\/agent\/start|agent_enabled/, name);
  }
}
console.log('站内提醒、移动端样式与已移除助理入口检查通过');

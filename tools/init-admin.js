import { parseArgs } from 'node:util';
import { newPasswordError } from '../public/js/password-policy.js';

async function main() {
  const { values } = parseArgs({ options: {
    username: { type: 'string', default: 'admin' },
    'display-name': { type: 'string' },
    'password-stdin': { type: 'boolean' },
  } });
  let password = process.env.ANJIAN_INIT_PASSWORD;
  delete process.env.ANJIAN_INIT_PASSWORD;
  if (values['password-stdin']) {
    password = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) password += chunk;
    password = password.replace(/\r?\n$/, '');
    if (/[\r\n]/.test(password)) throw new Error('请通过标准输入提供单行密码');
  }
  if (!password) throw new Error('请用 --password-stdin 或 ANJIAN_INIT_PASSWORD 提供密码');
  const error = newPasswordError(password);
  if (error) throw new Error(error);

  const { db } = await import('../src/db.js');
  try {
    const { identity } = await import('../src/lib/identity.js');
    // bootstrap 在同一立即事务内检查初始化状态、已有账号和旧库迁移要求。
    identity.bootstrap({ username: values.username, display_name: values['display-name'], password });
    console.log('首位管理员已创建');
  } finally {
    db.close();
  }
}

main().catch(error => {
  const message = error.code?.startsWith('ERR_PARSE_ARGS')
    ? '参数错误，用法见 docs/SERVER-DEPLOYMENT.md' : error.message;
  console.error('初始化失败：' + message);
  process.exitCode = 1;
});

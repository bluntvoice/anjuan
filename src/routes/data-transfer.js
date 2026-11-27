import crypto from 'node:crypto';
import { Router } from 'express';
import { audit, db, withChangeContext, withImmediateTransaction } from '../db.js';
import { createDataTransfer } from '../lib/data-transfer.js';
import { identity } from '../lib/identity.js';
import { identityError } from '../lib/identity-service.js';
import { parseCookies } from '../middleware/auth.js';
import { fields, handled } from './auth.js';

const errors = {
  unsafe_path: '请选择独立的普通本地目录，路径中不能包含链接或不受支持的名称。',
  source_changed: '备份期间源数据发生变化。请等待其他修改完成后重新备份。',
  source_configuration: '当前数据位置或密钥来源不支持统一备份。',
  private_directory_failed: '无法为新目录设置并核验私有访问权限。',
  ENOSPC: '目标磁盘剩余空间不足。',
  EACCES: '无法访问所选目录或文件。',
  EPERM: '所选文件权限不足或正被占用。',
  EBUSY: '文件正被其他程序使用。',
  ENOENT: '所选目录、备份清单或必要文件不存在。',
  EEXIST: '目标已存在，请重新开始此操作。',
  DATA_PATH_UNSUPPORTED: '所选目录过深，无法安全保存备份或恢复文件。',
  DATA_PATH_INVALID: '所选路径的实际位置不符合要求。',
  invalid_manifest: '备份不完整、格式无效或与本版本不兼容。',
  manifest_mismatch: '备份文件或对象数量与清单不一致。',
  checksum_mismatch: '备份文件摘要不一致。',
  incompatible_schema: '备份数据库与当前版本不兼容。',
  database_integrity: '数据库完整性或外键检查未通过。',
  database_identity: '备份数据库没有可用的管理员身份。',
  attachment_missing: '无法找到数据库引用的案件附件。',
  key_missing: '备份缺少读取现有加密配置所需的密钥。',
  key_invalid: '密钥不完整或无法解开备份配置。',
  config_invalid: '备份的必要配置不完整。',
  backup_changed: '所选备份已变化，请重新检查。',
  interrupted: '上次运行在回执写入前中断，请核验产物后重新执行。',
};
const message = code => errors[code] || '无法完成操作。原数据仍保留，请检查目录及备份后重试。';
const idFormat = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;

export function createDataTransferRouter() {
  const router = Router();
  const transfer = createDataTransfer({ db });
  const phases = new Map();
  let running;
  let closing = false;
  db.prepare(`UPDATE data_transfer_jobs SET state='unknown',phase='interrupted',failure='interrupted',updated_at=?
    WHERE state='running'`).run(new Date().toISOString());
  const select = 'SELECT id,kind,state,phase,failure,result_path,created_at,updated_at FROM data_transfer_jobs';
  const job = id => db.prepare(select + ' WHERE id=?').get(id);

  function view(row) {
    return { ...row, phase: phases.get(row.id) || row.phase, error: row.failure ? message(row.failure) : null };
  }

  function admin(req, res, next) {
    if (req.user.role_key !== 'admin') return res.status(403).json({ code: 'system_forbidden', error: '此操作仅限管理员' });
    return next();
  }

  function start(req, res, kind) {
    if (closing) throw identityError(409, 'closing', '应用正在退出');
    const input = fields(req.body, kind === 'backup' ? ['parent', 'request_key'] : ['backup', 'backupId', 'parent', 'request_key', 'confirm']);
    if (!idFormat.test(input.request_key) || typeof input.parent !== 'string' || (kind === 'restore' &&
      (!idFormat.test(input.backupId) || typeof input.backup !== 'string' || input.confirm !== true))) {
      throw identityError(400, 'transfer_fields', '请选择目录并确认操作');
    }
    const user = identity.session(parseCookies(req).anjian_sess)?.user;
    if (!user || user.role_key !== 'admin') throw identityError(403, 'system_forbidden', '此操作仅限管理员');
    const digest = crypto.createHash('sha256').update(JSON.stringify([kind, input.parent, input.backup, input.backupId])).digest('hex');
    const stamp = new Date().toISOString();
    let created = false;
    const context = { actor: user.id, authenticatedUser: user, requestId: req.requestId };
    const id = withImmediateTransaction(() => {
      const previous = db.prepare('SELECT id,request_digest FROM data_transfer_jobs WHERE actor_user_id=? AND request_key=?').get(user.id, input.request_key);
      if (previous) {
        if (previous.request_digest !== digest) throw identityError(409, 'transfer_key_conflict', '本次请求编号已用于其他操作');
        return previous.id;
      }
      if (db.prepare("SELECT 1 FROM data_transfer_jobs WHERE state='running'").get()) {
        throw identityError(409, 'transfer_active', '已有备份或恢复正在运行');
      }
      const id = crypto.randomUUID();
      db.prepare(`INSERT INTO data_transfer_jobs(id,actor_user_id,request_key,request_digest,kind,state,phase,created_at,updated_at)
        VALUES (?,?,?,?,?,'running','starting',?,?)`).run(id, user.id, input.request_key, digest, kind, stamp, stamp);
      withChangeContext(context, () => audit(user.id, kind + '_start', 'data-transfer', null, id));
      created = true;
      return id;
    });

    if (created) {
      const change = (state, phase, code, output) => withChangeContext(context, () => {
        db.prepare('UPDATE data_transfer_jobs SET state=?,phase=?,failure=?,result_path=?,updated_at=? WHERE id=?')
          .run(state, phase, code, output, new Date().toISOString(), id);
        audit(user.id, kind + '_' + state, 'data-transfer', null, id + (code ? ' ' + code : ''));
      });
      const phase = value => phases.set(id, value);
      running = transfer[kind]({ ...input, id, phase }).then(
        output => change('succeeded', 'complete', null, output),
        error => change('failed', phases.get(id) || 'starting', Object.hasOwn(errors, error.code) ? error.code : 'transfer_failed', null)
      ).catch(() => {
        // Leave an unresolved durable job for startup to classify if the receipt cannot commit.
        console.error('data transfer receipt could not be recorded');
      }).finally(() => { phases.delete(id); running = undefined; });
    }
    res.status(created ? 202 : 200).json(view(job(id)));
  }

  router.post('/data-transfers/inspect', admin, async (req, res, next) => {
    try {
      const input = fields(req.body, ['backup']);
      res.json(await transfer.inspect(input.backup));
    } catch (error) {
      if (error.status) return next(error);
      res.status(400).json({ code: 'backup_invalid', error: message(error.code) });
    }
  });
  router.get('/data-transfers', admin, (_req, res) => res.json(db.prepare(select + ' ORDER BY created_at DESC LIMIT 20').all().map(view)));
  router.get('/data-transfers/:id', admin, handled((req, res) => {
    const row = idFormat.test(req.params.id) && job(req.params.id);
    if (!row) throw identityError(404, 'transfer_not_found', '操作记录不存在');
    res.json(view(row));
  }));
  router.post('/data-transfers/backup', admin, handled((req, res) => start(req, res, 'backup')));
  router.post('/data-transfers/restore', admin, handled((req, res) => start(req, res, 'restore')));

  async function stop() {
    closing = true;
    if (!running) return;
    let timer;
    try {
      await Promise.race([running, new Promise(resolve => { timer = setTimeout(resolve, 2500); })]);
    } finally { clearTimeout(timer); }
  }
  return { router, stop, active: () => Boolean(running) };
}

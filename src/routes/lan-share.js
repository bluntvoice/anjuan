import { Router } from 'express';
import { audit } from '../db.js';
import { identityError } from '../lib/identity-error.js';
import { apiAuth } from '../middleware/auth.js';
import { caseRead, caseWrite } from '../middleware/phase2-http.js';
import { fields, handled } from './auth.js';

export function createLanShareRouter(share) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  }, apiAuth, caseRead, (req, res, next) => {
    if (req.user?.role_key !== 'admin') return res.status(403).json({ code: 'lan_share_admin_required', error: '仅管理员可管理局域网共享' });
    next();
  });
  router.get('/state', (_req, res) => res.json(share.state()));
  router.put('/config', handled(async (req, res) => {
    const input = fields(req.body, ['enabled', 'port']);
    const state = await share.apply(input, req.get('If-Match'), save => caseWrite(req, (actor, user) => {
      if (user.role_key !== 'admin') throw identityError(403, 'lan_share_admin_required', '仅管理员可管理局域网共享');
      audit(actor, 'update', 'lan-share', null, input.enabled ? '申请开启局域网共享' : '关闭局域网共享');
      save();
    }));
    res.status(state.error ? 409 : 200).set('ETag', share.tag()).json(state);
  }));
  return router;
}

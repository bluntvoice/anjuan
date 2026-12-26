import { identityError } from './identity-error.js';

const labels = {
  subsidiary: '分子公司归属', department: '所属部门', inhouse_lead: '企业法务负责人', external_counsel: '代理律师', law_firm: '代理律所',
};
export const attributionFields = Object.freeze(Object.keys(labels));
const dimensions = ['subsidiary', 'department'];
export const userScopeFields = ['data_scope', 'scope_subsidiary', 'scope_department'];

export function normalizeAttributionValue(value, label) {
  if (typeof value !== 'string' || !value.isWellFormed() || /[\x00-\x1f\x7f]/u.test(value)
      || Array.from(value.trim()).length > 100) {
    throw identityError(400, 'attribution_invalid', label + '须为不含控制字符的文本，最多 100 个字符');
  }
  return value.trim();
}

export function normalizeUserScope(input, role, current = {}) {
  const mode = Object.hasOwn(input, 'data_scope') ? input.data_scope : (role === 'admin' ? 'all' : current.data_scope || 'all');
  if (!['all', 'scoped'].includes(mode) || (role === 'admin' && mode !== 'all')) {
    throw identityError(400, 'user_scope_invalid', '数据范围无效，管理员须可访问全部案件');
  }
  const scope = { data_scope: mode };
  for (const field of dimensions) {
    const key = 'scope_' + field;
    const value = Object.hasOwn(input, key) ? input[key] : current[key] ?? '';
    scope[key] = mode === 'all' ? '' : normalizeAttributionValue(value, labels[field]);
  }
  if (mode === 'scoped' && !scope.scope_subsidiary && !scope.scope_department) {
    throw identityError(400, 'user_scope_required', '限定归属账号须填写所属分子公司或部门');
  }
  return scope;
}

export function isGlobalScope(user) {
  return Boolean(user && (user.role_key === 'admin' || (user.data_scope || 'all') === 'all'));
}

// Writes store trimmed values. Both SQL and in-memory checks use the same exact constraints.
function constraints(user) {
  if (user?.data_scope !== 'scoped') return [];
  const pairs = [];
  for (const field of dimensions) {
    const value = user['scope_' + field] ?? '';
    if (typeof value !== 'string') return [];
    if (value.trim()) pairs.push([field, value.trim()]);
  }
  return pairs;
}

export function canAccessCase(user, caseRow) {
  if (!user || !caseRow) return false;
  if (isGlobalScope(user)) return true;
  const pairs = constraints(user);
  return pairs.length > 0 && pairs.every(([field, value]) => caseRow[field] === value);
}

export function caseScopeSql(user, alias = 'c') {
  if (isGlobalScope(user)) return { clause: '1=1', params: [] };
  const pairs = constraints(user);
  if (!pairs.length) return { clause: '1=0', params: [] };
  return {
    clause: pairs.map(([field]) => `${alias}.${field} = ?`).join(' AND '),
    params: pairs.map(([, value]) => value),
  };
}

export function assertCaseScope(user, caseRow) {
  if (!canAccessCase(user, caseRow)) {
    throw identityError(403, 'case_scope_forbidden', '当前账号无权访问该归属范围外的案件');
  }
}

export function enforceScopedCaseWrite(user, input, existingCase = null) {
  if (existingCase) assertCaseScope(user, existingCase);
  const values = {};
  for (const field of attributionFields) {
    if (Object.hasOwn(input, field)) values[field] = normalizeAttributionValue(input[field], labels[field]);
  }
  if (!isGlobalScope(user)) {
    if (!existingCase) {
      for (const [field, value] of constraints(user)) values[field] ||= value;
    }
    assertCaseScope(user, { ...existingCase, ...values });
  }
  return values;
}

export function recordCaseFieldOptions(db, values, context = null) {
  const insert = db.prepare('INSERT OR IGNORE INTO case_field_options(field_key, value) VALUES (?, ?)');
  for (const field of attributionFields) {
    if (!Object.hasOwn(values, field)) continue;
    const value = normalizeAttributionValue(values[field], labels[field]);
    if (value) insert.run(field, value);
    // Preserve provenance for personal suggestions even after a name is replaced.
    if (context && !dimensions.includes(field) && value !== (context.previous?.[field] ?? '')) {
      db.prepare(`INSERT INTO change_log(entity,entity_id,case_id,action,field,old_value,new_value,actor)
        VALUES ('case',?,?,?,?,?,?,?)`).run(context.id, context.id, context.previous ? 'update' : 'insert',
        field, context.previous?.[field] ?? null, value, context.actor);
    }
  }
}

export function listCaseFieldOptions(db, user) {
  const { clause, params } = caseScopeSql(user);
  const global = isGlobalScope(user);
  const fixed = global ? {} : Object.fromEntries(constraints(user));
  const result = {};
  for (const field of attributionFields) {
    if (fixed[field]) {
      result[field] = [fixed[field]];
      continue;
    }
    let sql = `SELECT DISTINCT c.${field} AS value FROM cases c WHERE c.${field}<>'' AND ${clause}`;
    const args = [...params];
    if (global) {
      sql += " UNION SELECT value FROM case_field_options WHERE field_key=? AND value<>''";
      args.push(field);
      if (dimensions.includes(field)) sql += ` UNION SELECT scope_${field} FROM users WHERE scope_${field}<>''`;
    } else if (!dimensions.includes(field) && user?.id) {
      sql += ` UNION SELECT l.new_value FROM change_log l JOIN cases c ON c.id=l.case_id
        WHERE l.entity='case' AND l.actor=? AND l.field=? AND l.new_value<>'' AND ${clause}`;
      args.push(user.id, field, ...params);
    }
    result[field] = db.prepare(sql + ' ORDER BY value').pluck().all(...args);
  }
  return result;
}

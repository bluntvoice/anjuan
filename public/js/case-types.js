export const CASE_TYPES=['民事','刑事','行政','非诉','其他','未分类'];
export const CASE_TYPE_FORM_ORDER = ['民事', '非诉', '行政', '刑事', '其他', '未分类'];
export const caseType=row=>CASE_TYPES.includes(row.case_type)?row.case_type:'未分类';
export const typeClass=row=>'case-type-'+CASE_TYPES.indexOf(caseType(row));
export const typeOrder=(a,b)=>CASE_TYPES.indexOf(caseType(a))-CASE_TYPES.indexOf(caseType(b));
export const procedureLabel=value=>({'一审':'民事一审','二审':'民事二审'}[value]||value||'程序待补');
export const inferCaseType = (procedure = '') => procedure.startsWith('刑事') ? '刑事' : procedure.startsWith('行政') ? '行政' : '未分类';

export function procedureCategory(proc = '') {
  if (proc.startsWith('刑事')) return 'criminal';
  if (proc.startsWith('行政')) return 'admin';
  return proc === '非诉' ? 'nonlit' : 'civil';
}

export function sortProceduresCivilFirst(list) {
  const rank = { civil: 0, nonlit: 1, admin: 2, criminal: 3 };
  return [...list].sort((a, b) => rank[procedureCategory(a)] - rank[procedureCategory(b)]);
}

export function proceduresForCaseType(allProcedures, type, current = '') {
  const sorted = sortProceduresCivilFirst(allProcedures);
  const categories = { 民事: ['civil'], 非诉: ['civil', 'nonlit'], 行政: ['admin'], 刑事: ['criminal'] }[type];
  const filtered = categories ? sorted.filter(p => categories.includes(procedureCategory(p))) : sorted;
  if (!filtered.length) return sorted;
  // 回填历史案件时保留跨类型的原程序，主动切换类型时只提供匹配的选项。
  if (current && sorted.includes(current) && !filtered.includes(current)) return [current, ...filtered];
  return filtered;
}

// 双向数据同步配置、状态监控、冲突裁决与令牌管理面板（仅管理员可见）
import { api, el } from './api.js';
import { showBeijingTime } from './notify.js';

const SYNC_ACTIVE_KEY = 'anjuan-sync-active';

const DIRECTION_LABEL = {
  push: '桌面端 → 服务器',
  pull: '服务器 → 桌面端',
  resolve_use_desktop: '冲突裁决（以桌面端为准）',
  resolve_use_server: '冲突裁决（以服务器端为准）',
  receive_push: '接收桌面端推送',
  none: '已是最新',
};

const TRIGGER_LABEL = {
  manual: '手动同步',
  auto: '变更后自动同步',
  resolve: '人工冲突裁决',
};

const ARCHIVE_REASON_LABEL = {
  'before-desktop-push': '桌面端推送前自动归档',
  'before-server-pull': '拉取服务器前自动归档',
  'conflict-desktop-wins': '冲突裁决（桌面端覆盖前归档）',
  'conflict-server-wins': '冲突裁决（服务器端覆盖前归档）',
};

const ROLE_LABEL = { admin: '管理员', editor: '编辑人员', viewer: '只读人员' };
const STATUS_LABEL = { active: '在办', shelved: '搁置', closed: '已结' };

const AUDIT_ACTION_LABEL = {
  create: '新建',
  update: '修改',
  delete: '删除',
  complete: '完成',
  reopen: '重开',
  cancel: '取消',
  waive: '豁免',
  'derive-deadline': '派生期限',
  'derive-task': '派生待办',
  'stage-change': '切换阶段',
  'sync_receive_push': '接收桌面同步',
  'sync_pair': '同步配对',
  'sync_config_update': '修改同步配置',
  'sync_token_create': '签发同步令牌',
  'sync_token_revoke': '吊销同步令牌',
  'backup_succeeded': '完成备份',
  'restore_succeeded': '完成恢复',
  'user_create': '新建账号',
  'user_update': '修改账号',
  'user_password': '重置密码',
};

const AUDIT_ENTITY_LABEL = {
  case: '案件',
  deadline: '期限',
  task: '待办',
  event: '程序事件',
  worklog: '工作日志',
  contact: '联系人',
  fee: '律师费',
  expense: '案件费用',
  fact: '案情事实',
  attachment: '附件',
  user: '账号',
  sync: '双向同步',
  'data-transfer': '备份恢复',
  settings: '系统设置',
};

function fmtTime(iso) {
  if (!iso) return '—';
  try { return showBeijingTime(iso); } catch { return String(iso); }
}

function fmtBytes(n) {
  if (n == null || !Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function settingRow(label, input) {
  return el('label', { class: 'settings-row' }, el('span', { class: 'label' }, label), input);
}

function formatAuditEntry(item) {
  const act = AUDIT_ACTION_LABEL[item.action] || item.action || '变更';
  const ent = AUDIT_ENTITY_LABEL[item.entity] || item.entity || '';
  const verb = ent && !act.includes(ent) ? `${act}${ent}` : act;
  const target = item.case_name ? `《${item.case_name}》` : '';
  return `${fmtTime(item.at)} · ${item.actor || '系统'} · ${verb}${target}`.trim();
}

function renderAuditList(audits) {
  const list = el('ul', { class: 'sync-audit-list' });
  if (!audits || !audits.length) {
    list.append(el('li', { class: 'muted' }, '暂无最近业务变更记录'));
    return list;
  }
  for (const item of audits.slice(0, 5)) {
    list.append(el('li', {}, formatAuditEntry(item)));
  }
  return list;
}

function renderCaseDiffRows(casesDiff) {
  const rows = [];
  for (const item of casesDiff.only_local || []) {
    const meta = [item.case_no, STATUS_LABEL[item.status] || item.status, [item.procedure, item.stage].filter(Boolean).join('·')].filter(Boolean).join(' · ');
    rows.push(el('li', { class: 'sync-diff-row' },
      el('span', { class: 'sync-diff-tag is-local' }, '仅桌面端'),
      el('div', { class: 'sync-diff-main' },
        el('strong', {}, item.name || `案件 #${item.id}`),
        meta ? el('span', { class: 'muted' }, meta) : null,
      ),
    ));
  }
  for (const item of casesDiff.only_remote || []) {
    const meta = [item.case_no, STATUS_LABEL[item.status] || item.status, [item.procedure, item.stage].filter(Boolean).join('·')].filter(Boolean).join(' · ');
    rows.push(el('li', { class: 'sync-diff-row' },
      el('span', { class: 'sync-diff-tag is-remote' }, '仅服务器端'),
      el('div', { class: 'sync-diff-main' },
        el('strong', {}, item.name || `案件 #${item.id}`),
        meta ? el('span', { class: 'muted' }, meta) : null,
      ),
    ));
  }
  for (const item of casesDiff.changed || []) {
    const details = [...(item.reasons || [])];
    if (item.local_updated_at || item.remote_updated_at) {
      details.push(`更新：桌面 ${fmtTime(item.local_updated_at)} vs 服务器 ${fmtTime(item.remote_updated_at)}`);
    }
    rows.push(el('li', { class: 'sync-diff-row' },
      el('span', { class: 'sync-diff-tag is-changed' }, '双端不同'),
      el('div', { class: 'sync-diff-main' },
        el('strong', {}, item.name || `案件 #${item.id}`),
        el('span', { class: 'muted' }, details.join(' · ')),
      ),
    ));
  }
  return rows;
}

function renderFileDiffRows(filesDiff) {
  const rows = [];
  for (const f of filesDiff.only_local || []) {
    rows.push(el('li', { class: 'sync-diff-row' },
      el('span', { class: 'sync-diff-tag is-local' }, '仅桌面端'),
      el('div', { class: 'sync-diff-main' }, el('code', {}, f.path), el('span', { class: 'muted' }, fmtBytes(f.size))),
    ));
  }
  for (const f of filesDiff.only_remote || []) {
    rows.push(el('li', { class: 'sync-diff-row' },
      el('span', { class: 'sync-diff-tag is-remote' }, '仅服务器端'),
      el('div', { class: 'sync-diff-main' }, el('code', {}, f.path), el('span', { class: 'muted' }, fmtBytes(f.size))),
    ));
  }
  for (const f of filesDiff.changed || []) {
    rows.push(el('li', { class: 'sync-diff-row' },
      el('span', { class: 'sync-diff-tag is-changed' }, '内容不同'),
      el('div', { class: 'sync-diff-main' },
        el('code', {}, f.path),
        el('span', { class: 'muted' }, `桌面 ${fmtBytes(f.local_size)} vs 服务器 ${fmtBytes(f.remote_size)}`),
      ),
    ));
  }
  return rows;
}

function renderConflictDiff(diff) {
  if (!diff || typeof diff !== 'object') return [];
  const sections = [];
  const cDiff = diff.cases || {};
  const fDiff = diff.files || {};
  const uDiff = diff.users || {};

  const onlyLocalN = (cDiff.only_local || []).length;
  const onlyRemoteN = (cDiff.only_remote || []).length;
  const changedCasesN = (cDiff.changed || []).length;
  const filesDiffN = (fDiff.only_local || []).length + (fDiff.only_remote || []).length + (fDiff.changed || []).length;
  const usersDiffN = (uDiff.only_local || []).length + (uDiff.only_remote || []).length + (uDiff.changed || []).length;

  // 1) 顶部差异总览胶囊条
  const pills = [
    el('span', { class: 'sync-diff-pill' + (onlyLocalN ? ' is-local' : '') }, `仅桌面端案件 +${onlyLocalN}`),
    el('span', { class: 'sync-diff-pill' + (onlyRemoteN ? ' is-remote' : '') }, `仅服务器端案件 +${onlyRemoteN}`),
    el('span', { class: 'sync-diff-pill' + (changedCasesN ? ' is-changed' : '') }, `双端不同案件 ${changedCasesN}`),
    el('span', { class: 'sync-diff-pill' + (filesDiffN ? ' is-changed' : '') }, `附件差异 ${filesDiffN} 份`),
    el('span', { class: 'sync-diff-pill' + (uDiff.has_diff ? ' is-warn' : '') }, uDiff.has_diff ? `账号差异 ${usersDiffN} 项` : '两端账号一致'),
  ];
  sections.push(el('div', { class: 'sync-diff-overview' }, ...pills));

  // 2) 账号覆盖强提醒（如有差异）
  if (uDiff.has_diff) {
    const details = [];
    if ((uDiff.only_local || []).length) {
      details.push('仅桌面端账号：' + uDiff.only_local.map(u => `${u.username}（${ROLE_LABEL[u.role_key] || u.role_key}）`).join('、'));
    }
    if ((uDiff.only_remote || []).length) {
      details.push('仅服务器端账号：' + uDiff.only_remote.map(u => `${u.username}（${ROLE_LABEL[u.role_key] || u.role_key}）`).join('、'));
    }
    for (const u of uDiff.changed || []) {
      details.push(`账号 ${u.username}：${(u.reasons || []).join('；')}`);
    }
    sections.push(el('div', { class: 'sync-account-warning', role: 'alert' },
      el('strong', {}, '注意：两端登录账号不一致，覆盖后双方所有账号、角色与登录密码将统一以所选端为准'),
      ...details.map(line => el('p', {}, line)),
    ));
  }

  // 3) 逐案差异明细
  const caseRows = renderCaseDiffRows(cDiff);
  if (caseRows.length) {
    const preview = caseRows.slice(0, 10);
    const rest = caseRows.slice(10);
    const block = el('div', { class: 'sync-diff-block' },
      el('div', { class: 'sync-diff-head' },
        el('strong', {}, `案件差异明细（共 ${caseRows.length} 宗）`),
        cDiff.same_count ? el('span', { class: 'muted' }, `另有 ${cDiff.same_count} 宗案件双端完全一致`) : null,
      ),
      el('ul', { class: 'sync-diff-list' }, ...preview),
    );
    if (rest.length) {
      block.append(el('details', { class: 'sync-diff-more' },
        el('summary', {}, `展开其余 ${rest.length} 宗差异案件`),
        el('ul', { class: 'sync-diff-list' }, ...rest),
      ));
    }
    sections.push(block);
  } else if (cDiff.same_count) {
    sections.push(el('p', { class: 'muted sync-diff-note' }, `全部 ${cDiff.same_count} 宗案件核心内容一致（本次冲突由附件、账号或系统记录变化触发）。`));
  }

  // 4) 附件差异清单
  const fileRows = renderFileDiffRows(fDiff);
  if (fileRows.length) {
    const preview = fileRows.slice(0, 8);
    const rest = fileRows.slice(8);
    const block = el('div', { class: 'sync-diff-block' },
      el('div', { class: 'sync-diff-head' },
        el('strong', {}, `附件差异明细（共 ${fileRows.length} 份）`),
        fDiff.same_count ? el('span', { class: 'muted' }, `另有 ${fDiff.same_count} 份附件双端一致`) : null,
      ),
      el('ul', { class: 'sync-diff-list' }, ...preview),
    );
    if (rest.length) {
      block.append(el('details', { class: 'sync-diff-more' },
        el('summary', {}, `展开其余 ${rest.length} 份差异附件`),
        el('ul', { class: 'sync-diff-list' }, ...rest),
      ));
    }
    sections.push(block);
  }

  return sections;
}

export function syncPanel() {
  const pill = el('span', { class: 'sync-pill' }, '读取中…');
  const summaryText = el('p', { class: 'muted sync-summary', role: 'status', 'aria-live': 'polite' }, '正在读取同步状态…');
  const syncNowBtn = el('button', { class: 'btn primary', type: 'button', disabled: '' }, '立即同步');
  const refreshBtn = el('button', { class: 'btn', type: 'button' }, '刷新状态');
  const headerBar = el('div', { class: 'sync-status-bar' },
    el('div', { class: 'sync-status-meta' }, pill, summaryText),
    el('div', { class: 'settings-actions' }, syncNowBtn, refreshBtn),
  );

  // ── 冲突裁决卡片 ──────────────────────────────────────────────────
  const conflictBox = el('div', { class: 'sync-conflict-box', hidden: '' });

  // ── 桌面端：快捷配对表单 ──────────────────────────────────────────
  const pairUrl = el('input', { type: 'url', placeholder: '例如 https://legal.example.com', autocomplete: 'off', spellcheck: 'false' });
  const pairUser = el('input', { type: 'text', placeholder: '服务器管理员用户名', autocomplete: 'username' });
  const pairPass = el('input', { type: 'password', placeholder: '服务器管理员密码（仅配对校验，不保存）', autocomplete: 'current-password' });
  const pairLabel = el('input', { type: 'text', value: '办公电脑桌面端', maxLength: 60 });
  const pairBtn = el('button', { class: 'btn primary', type: 'submit' }, '配对并获取同步令牌');
  const pairStatus = el('span', { class: 'muted', role: 'status' });
  const pairForm = el('form', { class: 'sync-form' },
    settingRow('服务器地址', pairUrl),
    settingRow('管理员账号', pairUser),
    settingRow('管理员密码', pairPass),
    settingRow('本机设备名称', pairLabel),
    el('div', { class: 'settings-actions' }, pairBtn, pairStatus),
  );

  // ── 桌面端：同步开关与防抖设置 ────────────────────────────────────
  const enabledInput = el('input', { type: 'checkbox' });
  const autoSyncInput = el('input', { type: 'checkbox' });
  const debounceSecInput = el('input', { type: 'number', min: 3, max: 300, step: 1, value: '8' });
  const cfgUrlInput = el('input', { type: 'url', placeholder: 'https://legal.example.com', autocomplete: 'off', spellcheck: 'false' });
  const cfgTokenInput = el('input', { type: 'password', placeholder: '留空则沿用已保存令牌；或粘贴服务端生成的 anjuan_sync_...', autocomplete: 'off' });
  const tokenHint = el('div', { class: 'muted sync-token-hint' });
  const cfgSaveBtn = el('button', { class: 'btn primary', type: 'submit' }, '保存同步策略');
  const cfgStatus = el('span', { class: 'muted', role: 'status' });
  const cfgForm = el('form', { class: 'sync-form' },
    settingRow('启用桌面端 ↔ 服务器双向同步（关闭时保持 100% 离线）', enabledInput),
    settingRow('数据变更后自动同步（防抖合并连续编辑）', autoSyncInput),
    settingRow('自动同步防抖延迟（秒，3–300）', debounceSecInput),
    settingRow('目标服务器地址', cfgUrlInput),
    settingRow('手工同步令牌（可选）', cfgTokenInput),
    tokenHint,
    el('div', { class: 'settings-actions' }, cfgSaveBtn, cfgStatus),
  );

  const desktopWrap = el('div', { class: 'sync-section' },
    el('h3', {}, '连接服务器（快捷配对）'),
    el('p', { class: 'muted' }, '填写已部署的案卷服务器地址与管理员凭据，系统将向服务器申请专属同步令牌并以 AES-256-GCM 加密保存在本机，不保存明文密码。'),
    pairForm,
    el('h3', {}, '同步策略与开关'),
    cfgForm,
  );

  // ── 服务器端：同步令牌管理 ────────────────────────────────────────
  const serverInfo = el('p', { class: 'muted' });
  const newTokenLabel = el('input', { type: 'text', placeholder: '例如：法务部电脑 A', maxLength: 60 });
  const createTokenBtn = el('button', { class: 'btn primary', type: 'submit' }, '生成新同步令牌');
  const freshTokenBox = el('div', { class: 'sync-fresh-token', hidden: '' });
  const tokenListEl = el('div', { class: 'sync-token-list' });
  const createTokenForm = el('form', { class: 'sync-inline-form' }, newTokenLabel, createTokenBtn);
  const serverDetails = el('details', { class: 'fx-rate-fold' },
    el('summary', {}, '服务端同步令牌管理（供服务器管理员手工签发 / 吊销）'),
    el('div', { class: 'sync-fold-body' }, serverInfo, createTokenForm, freshTokenBox, tokenListEl),
  );

  // ── 历史记录与自动归档 ────────────────────────────────────────────
  const historyListEl = el('div', { class: 'sync-history-list' });
  const archiveListEl = el('div', { class: 'sync-archive-list' });
  const historyDetails = el('details', { class: 'fx-rate-fold' },
    el('summary', {}, '同步记录与自动归档备份'),
    el('div', { class: 'sync-fold-body' },
      el('h4', {}, '最近同步记录'),
      historyListEl,
      el('h4', {}, '自动安全归档（每次覆盖前自动留存，最多保留 10 份）'),
      archiveListEl,
    ),
  );

  let currentState = null;
  let submitting = false;

  function setActiveStorageFlag(state) {
    try {
      const active = state?.mode === 'desktop' && Boolean(state?.desktop?.enabled);
      localStorage.setItem(SYNC_ACTIVE_KEY, active ? '1' : '0');
    } catch { /* ignore */ }
  }

  function renderConflict(conflict) {
    conflictBox.replaceChildren();
    if (!conflict) {
      conflictBox.hidden = true;
      return;
    }
    conflictBox.hidden = false;

    const useDesktopBtn = el('button', { class: 'btn danger', type: 'button' }, '以桌面端为准（覆盖服务器）');
    const useServerBtn = el('button', { class: 'btn danger', type: 'button' }, '以服务器端为准（覆盖桌面端）');
    const resolveStatus = el('span', { class: 'muted', role: 'status' });

    async function resolve(direction) {
      const label = direction === 'use_desktop'
        ? '确认以【桌面端】数据覆盖服务器端？服务器端当前数据库和差异附件将先自动归档备份。'
        : '确认以【服务器端】数据覆盖本机桌面端？本机当前数据库和差异附件将先自动归档备份。';
      if (!confirm(label)) return;
      submitting = true;
      useDesktopBtn.disabled = useServerBtn.disabled = syncNowBtn.disabled = true;
      resolveStatus.textContent = '正在自动归档并执行双向同步裁决…';
      try {
        const res = await api('/sync/resolve', { method: 'POST', body: { resolution: direction } });
        renderState(res.state);
        summaryText.textContent = direction === 'use_desktop'
          ? `冲突已解决：已以桌面端覆盖服务器（版本 #${res.result.revision}），服务器旧版已自动归档。`
          : `冲突已解决：已以服务器端覆盖本机（版本 #${res.result.revision}），本机旧版已自动归档。`;
      } catch (error) {
        resolveStatus.textContent = error.message || '裁决失败';
      } finally {
        submitting = false;
        useDesktopBtn.disabled = useServerBtn.disabled = false;
        if (currentState) renderState(currentState);
      }
    }

    useDesktopBtn.addEventListener('click', () => resolve('use_desktop'));
    useServerBtn.addEventListener('click', () => resolve('use_server'));

    const localUsersPart = conflict.local?.users_count != null ? ` · 账号数：${conflict.local.users_count}` : '';
    const remoteUsersPart = conflict.remote?.users_count != null ? ` · 账号数：${conflict.remote.users_count}` : '';
    const localCard = el('div', { class: 'sync-side-card' },
      el('h4', {}, '桌面端当前版本'),
      el('p', {}, `案件数：${conflict.local?.cases_count ?? 0}（在办 ${conflict.local?.active_cases ?? 0}） · 附件数：${conflict.local?.files_count ?? 0}${localUsersPart}`),
      el('p', { class: 'muted' }, `最近改动：${fmtTime(conflict.local?.updated_at)} · ${conflict.local?.updated_by || '桌面端'}`),
      renderAuditList(conflict.local?.recent_audits),
    );
    const remoteCard = el('div', { class: 'sync-side-card' },
      el('h4', {}, `服务器端当前版本（#${conflict.remote?.revision ?? 0}）`),
      el('p', {}, `案件数：${conflict.remote?.cases_count ?? 0}（在办 ${conflict.remote?.active_cases ?? 0}） · 附件数：${conflict.remote?.files_count ?? 0}${remoteUsersPart}`),
      el('p', { class: 'muted' }, `最近改动：${fmtTime(conflict.remote?.updated_at)} · ${conflict.remote?.updated_by || '服务器端'}`),
      renderAuditList(conflict.remote?.recent_audits),
    );

    conflictBox.append(
      el('h3', { class: 'sync-conflict-title' }, '检测到双端数据冲突，需要人工确认'),
      el('p', {}, '桌面端与服务器端均存在未同步的修改，为避免误覆盖已暂停自动同步。请选择保留哪一端版本，另一端将先自动完整归档到 sync-archive 目录。'),
      ...renderConflictDiff(conflict.diff),
      el('div', { class: 'sync-compare-grid' }, localCard, remoteCard),
      el('div', { class: 'settings-actions' }, useDesktopBtn, useServerBtn, resolveStatus),
    );
  }

  function renderTokens(tokens) {
    const items = (tokens || []).map(t => {
      const revokeBtn = el('button', { class: 'btn danger small', type: 'button' }, '吊销');
      revokeBtn.addEventListener('click', async () => {
        if (!confirm(`确定吊销同步令牌「${t.label}」？吊销后对应桌面端将无法继续同步。`)) return;
        revokeBtn.disabled = true;
        try {
          const res = await api(`/sync/tokens/${encodeURIComponent(t.id)}`, { method: 'DELETE' });
          renderState(res.state);
        } catch (error) {
          revokeBtn.disabled = false;
          alert(error.message || '吊销失败');
        }
      });
      return el('div', { class: 'settings-row' },
        el('div', {},
          el('strong', {}, `${t.label}（${t.preview}）`),
          el('p', { class: 'muted' }, `创建于 ${fmtTime(t.created_at)} · 最近使用 ${fmtTime(t.last_used_at)}`),
        ),
        revokeBtn,
      );
    });
    tokenListEl.replaceChildren(...(items.length ? items : [el('p', { class: 'muted' }, '暂未签发同步令牌')]));
  }

  function renderHistory(desktopHistory, serverHistory) {
    const combined = [...(desktopHistory || []), ...(serverHistory || [])]
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .slice(0, 15);
    const rows = combined.map(item => {
      const parts = [
        DIRECTION_LABEL[item.direction] || item.direction,
        item.trigger ? (TRIGGER_LABEL[item.trigger] || item.trigger) : null,
        item.revision != null ? `版本 #${item.revision}` : null,
        item.uploaded_files != null ? `上传附件 ${item.uploaded_files}/${item.total_files ?? 0}` : null,
        item.downloaded_files != null ? `下载附件 ${item.downloaded_files}/${item.total_files ?? 0}` : null,
      ].filter(Boolean);
      return el('div', { class: 'settings-row' },
        el('div', {},
          el('strong', {}, fmtTime(item.at)),
          el('p', { class: 'muted' }, parts.join(' · ')),
        ),
      );
    });
    historyListEl.replaceChildren(...(rows.length ? rows : [el('p', { class: 'muted' }, '暂无同步记录')]));
  }

  function renderArchives(archives) {
    const rows = (archives || []).map(a => {
      const info = [
        ARCHIVE_REASON_LABEL[a.reason] || a.reason,
        a.cases_count != null ? `${a.cases_count} 宗案件` : null,
        a.archived_files ? `${a.archived_files} 份差异附件` : null,
      ].filter(Boolean).join(' · ');
      return el('div', { class: 'settings-row' },
        el('div', {},
          el('strong', {}, `${fmtTime(a.created_at)} · ${info}`),
          el('p', {}, el('code', {}, a.path)),
        ),
      );
    });
    archiveListEl.replaceChildren(...(rows.length ? rows : [el('p', { class: 'muted' }, '暂无自动归档记录')]));
  }

  function renderState(state) {
    currentState = state;
    setActiveStorageFlag(state);
    const d = state.desktop || {};
    const s = state.server || {};
    const isServer = state.mode === 'server';

    if (isServer) {
      serverDetails.open = true;
    }

    // 状态胶囊与摘要
    pill.className = 'sync-pill';
    if (state.busy || submitting) {
      pill.textContent = '同步中…';
      pill.classList.add('is-busy');
    } else if (d.conflict) {
      pill.textContent = '存在双端冲突';
      pill.classList.add('is-conflict');
    } else if (isServer) {
      pill.textContent = s.initialized ? `服务端就绪 · #${s.revision}` : '服务端待首次同步';
      pill.classList.add(s.initialized ? 'is-ok' : 'is-idle');
    } else if (!d.enabled) {
      pill.textContent = '未启用（离线）';
      pill.classList.add('is-idle');
    } else if (d.last_error) {
      pill.textContent = '上次同步异常';
      pill.classList.add('is-warn');
    } else if (d.local_dirty) {
      pill.textContent = '有待同步变更';
      pill.classList.add('is-warn');
    } else {
      pill.textContent = d.base_revision > 0 ? `已同步 · #${d.base_revision}` : '已配置 · 待首次同步';
      pill.classList.add('is-ok');
    }

    const summaryParts = [];
    if (isServer) {
      summaryParts.push(s.initialized
        ? `当前服务端数据版本 #${s.revision}，最近更新 ${fmtTime(s.updated_at)}（${s.updated_by || '系统'}）`
        : '当前服务器尚未接收桌面端首次推送，可直接在桌面端配对并推送已有数据。');
    } else {
      if (d.server_url) summaryParts.push(`目标服务器：${d.server_url}`);
      if (d.last_sync_at) {
        summaryParts.push(`上次同步：${fmtTime(d.last_sync_at)}（${DIRECTION_LABEL[d.last_sync_direction] || '完成'}）`);
      }
      if (d.local_dirty) {
        summaryParts.push(`本地有未同步改动（${fmtTime(d.local_dirty_at)}）`);
      }
      if (d.last_error) {
        summaryParts.push(`提示：${d.last_error}`);
      }
      if (!summaryParts.length) {
        summaryParts.push('默认关闭并保持 100% 离线。配置服务器后，可把本机已有数据一键推送到服务器，并支持后续双向同步。');
      }
    }
    summaryText.textContent = summaryParts.join(' · ');

    // 表单回填（仅在不处于输入中或刚加载时更新）
    if (document.activeElement !== pairUrl && !pairUrl.value && d.server_url) pairUrl.value = d.server_url;
    if (document.activeElement !== cfgUrlInput) cfgUrlInput.value = d.server_url || '';
    enabledInput.checked = Boolean(d.enabled);
    autoSyncInput.checked = d.auto_sync !== false;
    if (document.activeElement !== debounceSecInput) {
      debounceSecInput.value = String(Math.round((d.debounce_ms || 8000) / 1000));
    }
    tokenHint.textContent = d.has_token
      ? `已加密保存同步令牌（尾号 ${d.token_preview}）`
      : '尚未保存同步令牌，可通过上方「快捷配对」自动获取，或在此粘贴服务端生成的令牌。';

    syncNowBtn.hidden = isServer;
    syncNowBtn.disabled = submitting || state.busy || !d.server_url || !d.has_token;
    desktopWrap.hidden = isServer;

    serverInfo.textContent = `服务端当前版本 #${s.revision ?? 0} · ${s.initialized ? '已初始化' : '未初始化'} · 最近更新 ${fmtTime(s.updated_at)}`;

    renderConflict(d.conflict);
    renderTokens(s.tokens);
    renderHistory(d.history, s.history);
    renderArchives(state.archives);
  }

  async function refresh() {
    refreshBtn.disabled = true;
    try {
      const state = await api('/sync/state');
      renderState(state);
    } catch {
      pill.textContent = '状态不可用';
      summaryText.textContent = '暂时无法读取同步状态';
    } finally {
      refreshBtn.disabled = false;
    }
  }

  syncNowBtn.addEventListener('click', async () => {
    submitting = true;
    syncNowBtn.disabled = true;
    summaryText.textContent = '正在执行双向同步（校验版本与附件差量）…';
    try {
      const res = await api('/sync/now', { method: 'POST', body: {} });
      renderState(res.state);
      const r = res.result;
      if (r.status === 'pushed') {
        summaryText.textContent = `同步完成：已推送桌面端至服务器（版本 #${r.revision}，差量上传 ${r.uploaded_files} 份附件）。`;
      } else if (r.status === 'pulled') {
        summaryText.textContent = `同步完成：已从服务器拉取最新数据（版本 #${r.revision}，差量下载 ${r.downloaded_files} 份附件）。`;
      } else if (r.status === 'up_to_date') {
        summaryText.textContent = `双端数据已是最新（版本 #${r.revision}），无需传输。`;
      } else if (r.status === 'conflict') {
        summaryText.textContent = '检测到双端冲突，请在下方对比卡片中选择保留方向。';
      }
    } catch (error) {
      summaryText.textContent = error.message || '同步失败';
      await refresh();
    } finally {
      submitting = false;
      if (currentState) renderState(currentState);
    }
  });

  refreshBtn.addEventListener('click', refresh);

  pairForm.addEventListener('submit', async event => {
    event.preventDefault();
    pairBtn.disabled = true;
    pairStatus.textContent = '正在连接服务器配对…';
    try {
      const state = await api('/sync/connect', {
        method: 'POST',
        body: {
          server_url: pairUrl.value.trim(),
          username: pairUser.value.trim(),
          password: pairPass.value,
          label: pairLabel.value.trim() || '办公电脑桌面端',
        },
      });
      pairPass.value = '';
      pairStatus.textContent = '配对成功！已加密保存同步令牌，点击「立即同步」即可将本机数据同步至服务器。';
      renderState(state);
    } catch (error) {
      pairStatus.textContent = error.message || '配对失败';
    } finally {
      pairBtn.disabled = false;
    }
  });

  cfgForm.addEventListener('submit', async event => {
    event.preventDefault();
    cfgSaveBtn.disabled = true;
    cfgStatus.textContent = '正在保存…';
    try {
      const body = {
        enabled: enabledInput.checked,
        auto_sync: autoSyncInput.checked,
        debounce_ms: Math.round(Number(debounceSecInput.value || 8) * 1000),
        server_url: cfgUrlInput.value.trim(),
      };
      if (cfgTokenInput.value.trim()) body.sync_token = cfgTokenInput.value.trim();
      const state = await api('/sync/config', { method: 'PUT', body });
      cfgTokenInput.value = '';
      cfgStatus.textContent = '同步策略已保存';
      renderState(state);
    } catch (error) {
      cfgStatus.textContent = error.message || '保存失败';
    } finally {
      cfgSaveBtn.disabled = false;
    }
  });

  createTokenForm.addEventListener('submit', async event => {
    event.preventDefault();
    createTokenBtn.disabled = true;
    try {
      const res = await api('/sync/tokens', { method: 'POST', body: { label: newTokenLabel.value.trim() || '桌面端设备' } });
      newTokenLabel.value = '';
      const copyBtn = el('button', { class: 'btn small', type: 'button' }, '复制令牌');
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(res.token);
          copyBtn.textContent = '已复制';
        } catch {
          copyBtn.textContent = '请手动选中复制';
        }
      });
      freshTokenBox.replaceChildren(
        el('p', {}, '新同步令牌仅明文展示这一次，请立即复制并在桌面端保存：'),
        el('div', { class: 'sync-token-copy' }, el('code', {}, res.token), copyBtn),
      );
      freshTokenBox.hidden = false;
      renderState(res.state);
    } catch (error) {
      alert(error.message || '生成失败');
    } finally {
      createTokenBtn.disabled = false;
    }
  });

  refresh();

  return el('section', { class: 'panel', id: 'sync-panel' },
    el('div', { class: 'p-head' }, el('h2', { class: 'p-title' }, '双向数据同步（桌面端 ↔ 服务器）')),
    el('div', { class: 'panel-body' },
      el('p', { class: 'muted' }, '保留桌面端离线操作体验，支持一键将本机已有数据推送至服务器并持续双向同步（数据库快照 + 案件夹附件按 SHA-256 差量传输）。双端冲突时不静默覆盖，由人工确认且自动归档另一端备份。'),
      headerBar,
      conflictBox,
      desktopWrap,
      serverDetails,
      historyDetails,
    ),
  );
}

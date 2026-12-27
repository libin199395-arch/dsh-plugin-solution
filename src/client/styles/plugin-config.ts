/**
 * 首页「插件配置」弹窗专属样式（sw-pcfg-* 作用域前缀）。
 *
 * 复刻清爽极简的单层分段 Tab + 4 格统计条 + 筛选搜索栏 + 可折叠分类分组卡片 + 整组/单项即时 Toggle 风格，
 * 全面适配浅色（3 套配色）与深色模式及中/小屏响应式布局。
 */
export const PLUGIN_CONFIG_CSS = `
/* ---- 弹窗容器 ---- */
.sw-sheet.sw-pcfg-sheet{width:min(940px,95vw);height:min(86vh,820px);max-height:92vh}
.sw-sheet.sw-pcfg-sheet>.sw-sheet-b{display:flex;flex-direction:column;min-height:0;overflow:hidden;padding:0;background:var(--sw-soft,#f8fafc)}
.sw-pcfg-head-acts{display:inline-flex;align-items:center;gap:6px;flex:none}
.sw-pcfg-reset-confirm{display:inline-flex;align-items:center;gap:6px;padding:2px 6px 2px 10px;border-radius:8px;border:1px solid #fecaca;background:#fef2f2;color:#991b1b;font-size:12px;font-weight:500}
.sw-pcfg-reset-confirm .sw-mini{height:24px;min-height:24px;padding:0 8px;font-size:12px}

/* ---- 单层分段 Tab 栏 ---- */
.sw-pcfg-tabbar{flex:none;padding:12px 18px 10px;background:var(--sw-card,#ffffff);border-bottom:1px solid var(--sw-line,#e5e7eb)}
.sw-pcfg-tabs{display:inline-flex;align-items:center;gap:3px;padding:3px;border-radius:10px;background:var(--sw-seg-bg,#f1f5f9);max-width:100%;overflow-x:auto;scrollbar-width:none;box-sizing:border-box}
.sw-pcfg-tabs::-webkit-scrollbar{display:none}
.sw-pcfg-tab{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border:none;border-radius:8px;background:transparent;color:var(--sw-seg-fg,#475569);font:inherit;font-size:13px;font-weight:500;cursor:pointer;white-space:nowrap;flex:none;transition:background-color .14s,color .14s,box-shadow .14s}
.sw-pcfg-tab:hover:not(.on){background:rgba(255,255,255,.65);color:var(--sw-ink,#0f172a)}
.sw-pcfg-tab.on{background:var(--sw-seg-on-bg,#ffffff);color:var(--sw-seg-on-fg,#0f172a);font-weight:600;box-shadow:var(--sw-seg-on-shadow,0 1px 3px rgba(15,23,42,.10))}
.sw-pcfg-tab-badge{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:19px;padding:0 6px;border-radius:999px;background:rgba(15,23,42,.08);color:var(--sw-mut,#475569);font-size:12px;font-weight:600;line-height:1;font-variant-numeric:tabular-nums;box-sizing:border-box}
.sw-pcfg-tab.on .sw-pcfg-tab-badge{background:#eff6ff;color:#1d4ed8}

/* ---- 内容滚动主体 ---- */
.sw-pcfg-body{flex:1;min-height:0;overflow-y:auto;padding:16px 18px 24px;display:flex;flex-direction:column;gap:14px;box-sizing:border-box}
.sw-pcfg-body>*{flex-shrink:0}
.sw-pcfg-err{padding:9px 12px;border-radius:9px;border:1px solid #fecaca;background:#fef2f2;color:#b91c1c;font-size:12.5px;line-height:1.5}
.sw-pcfg-loading{padding:36px 16px;text-align:center;color:var(--sw-mut,#64748b);font-size:13px}

/* ---- AI 模型配置卡片 ---- */
.sw-pcfg-model-refresh{display:inline-flex;align-items:center;gap:6px}
.sw-pcfg-model-refresh.is-spin svg{animation:sw-spin .75s linear infinite}
.sw-pcfg-model-meta-pill{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;background:var(--sw-seg-bg,#f1f5f9);color:var(--sw-mut,#475569);font-size:12px;font-weight:500;font-variant-numeric:tabular-nums}
.sw-pcfg-model-eff-hint{font-size:12px;color:var(--sw-mut,#475569);font-weight:500}
.sw-pcfg-model-list{display:flex;flex-direction:column}
.sw-pcfg-model-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 16px;border-top:1px solid var(--sw-line,#eef2f7);flex-wrap:wrap}
.sw-pcfg-model-row:first-child{border-top:none}
.sw-pcfg-model-row.is-primary{padding:16px}
.sw-pcfg-model-info{flex:1 1 300px;min-width:0;display:flex;flex-direction:column;gap:4px}
.sw-pcfg-model-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sw-pcfg-model-name{font-size:13.5px;font-weight:600;color:var(--sw-ink,#0f172a);line-height:1.4}
.sw-pcfg-model-badge{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;font-size:12px;font-weight:500;white-space:nowrap;flex:none}
.sw-pcfg-model-badge.is-inherit{background:var(--sw-seg-bg,#f1f5f9);color:var(--sw-mut,#475569);border:1px solid var(--sw-line,#e2e8f0)}
.sw-pcfg-model-badge.is-custom{background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe}
.sw-pcfg-model-desc{font-size:12.5px;color:var(--sw-mut,#475569);line-height:1.5}
.sw-pcfg-model-sub{font-size:12px;color:var(--sw-mut,#64748b);line-height:1.4;font-family:var(--sw-font-mono)}
.sw-pcfg-model-ctrl{display:inline-flex;align-items:center;justify-content:flex-end;gap:8px;flex:0 0 auto;flex-wrap:wrap}
.sw-pcfg-model-reset{height:28px;min-height:28px;padding:0 10px;font-size:12px;white-space:nowrap}

/* ---- 通用卡片（「基础与并发」隔离边界 & 项目并发设置） ---- */
.sw-pcfg-card{flex-shrink:0;background:var(--sw-card,#ffffff);border:1px solid var(--sw-line,#e5e7eb);border-radius:12px;overflow:hidden;overflow:clip;box-shadow:0 1px 2px rgba(15,23,42,.03)}
.sw-pcfg-card-hd{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;border-bottom:1px solid var(--sw-line,#eef2f7);background:var(--sw-card,#ffffff);flex-wrap:wrap}
.sw-pcfg-card-titlewrap{display:flex;align-items:center;gap:8px;min-width:0}
.sw-pcfg-card-t{font-size:14px;font-weight:600;color:var(--sw-ink,#0f172a)}
.sw-pcfg-live-pill{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;background:#ecfdf5;border:1px solid #a7f3d0;color:#047857;font-size:12px;font-weight:500}
.sw-pcfg-switch-list{display:flex;flex-direction:column}
.sw-pcfg-switch-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 16px;border-top:1px solid var(--sw-line,#eef2f7)}
.sw-pcfg-switch-row:first-child{border-top:none}
.sw-pcfg-switch-info{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}
.sw-pcfg-switch-title{font-size:13.5px;font-weight:600;color:var(--sw-ink,#0f172a);line-height:1.4}
.sw-pcfg-switch-desc{font-size:12.5px;color:var(--sw-mut,#64748b);line-height:1.5}

/* ---- 项目并发区 ---- */
.sw-pcfg-pool-hint{padding:10px 16px;font-size:12.5px;color:var(--sw-mut,#64748b);background:var(--sw-soft,#f8fafc);border-bottom:1px solid var(--sw-line,#eef2f7);line-height:1.5}
.sw-pcfg-pool-list{display:flex;flex-direction:column}
.sw-pcfg-pool-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 16px;border-top:1px solid var(--sw-line,#eef2f7);flex-wrap:wrap}
.sw-pcfg-pool-row:first-child{border-top:none}
.sw-pcfg-pool-meta{flex:1 1 260px;min-width:0;display:flex;flex-direction:column;gap:2px}
.sw-pcfg-pool-name{font-size:13.5px;font-weight:600;color:var(--sw-ink,#0f172a);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-pcfg-pool-dir{font-size:12px;color:var(--sw-mut,#64748b);font-family:var(--sw-font-mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-pcfg-pool-fields{display:inline-flex;align-items:center;gap:12px;flex:none}
.sw-pcfg-pool-field{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:var(--sw-ink,#334155);font-weight:500;white-space:nowrap}
.sw-pcfg-pool-input{width:68px;height:30px;padding:0 8px;border:1px solid var(--sw-btn-bd,#d1d5db);border-radius:7px;background:var(--sw-card,#ffffff);color:var(--sw-ink,#0f172a);font:inherit;font-size:13px;font-variant-numeric:tabular-nums;box-sizing:border-box;text-align:center}
.sw-pcfg-pool-input:focus{outline:none;border-color:var(--sw-accent,#2563eb);box-shadow:0 0 0 2px rgba(37,99,235,.14)}
.sw-pcfg-pool-empty{padding:26px 16px;text-align:center;font-size:13px;color:var(--sw-mut,#64748b)}

/* ---- 角色定位说明条 ---- */
.sw-pcfg-notice{flex-shrink:0;display:flex;align-items:flex-start;gap:8px;padding:10px 14px;border-radius:10px;border:1px solid var(--sw-line,#e2e8f0);background:var(--sw-card,#ffffff);color:var(--sw-mut,#475569);font-size:12.5px;line-height:1.55}
.sw-pcfg-notice.is-im{border-color:#bfdbfe;background:#eff6ff;color:#1e40af}
.sw-pcfg-notice-ic{flex:none;margin-top:2px;display:inline-flex;align-items:center}

/* ---- 4 格统计概览条 ---- */
.sw-pcfg-stats{flex-shrink:0;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));background:var(--sw-card,#ffffff);border:1px solid var(--sw-line,#e5e7eb);border-radius:12px;overflow:hidden;box-shadow:0 1px 2px rgba(15,23,42,.03)}
.sw-pcfg-stat{display:flex;align-items:baseline;justify-content:center;gap:5px;padding:12px 10px;border-left:1px solid var(--sw-line,#eef2f7);min-width:0}
.sw-pcfg-stat:first-child{border-left:none}
.sw-pcfg-stat-val{font-size:18px;font-weight:700;color:var(--sw-ink,#0f172a);font-variant-numeric:tabular-nums;line-height:1.2}
.sw-pcfg-stat.is-on .sw-pcfg-stat-val{color:#059669}
.sw-pcfg-stat.is-custom .sw-pcfg-stat-val{color:#2563eb}
.sw-pcfg-stat-lbl{font-size:12.5px;color:var(--sw-mut,#64748b);white-space:nowrap}

/* ---- 筛选与操作工具栏 ---- */
.sw-pcfg-toolbar{flex-shrink:0;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sw-pcfg-select{height:34px;padding:0 10px;border:1px solid var(--sw-btn-bd,#dbe1ea);border-radius:8px;background:var(--sw-card,#ffffff);color:var(--sw-ink,#1e293b);font:inherit;font-size:13px;cursor:pointer;box-sizing:border-box}
.sw-pcfg-select:focus{outline:none;border-color:var(--sw-accent,#2563eb)}
.sw-pcfg-search-wrap{position:relative;display:flex;align-items:center;flex:1 1 200px;min-width:160px;height:34px;padding:0 10px;border:1px solid var(--sw-btn-bd,#dbe1ea);border-radius:8px;background:var(--sw-card,#ffffff);box-sizing:border-box;transition:border-color .14s,box-shadow .14s}
.sw-pcfg-search-wrap:focus-within{border-color:var(--sw-accent,#2563eb);box-shadow:0 0 0 2px rgba(37,99,235,.12)}
.sw-pcfg-search-ic{color:var(--sw-mut,#64748b);display:inline-flex;align-items:center;margin-right:6px;flex:none}
.sw-pcfg-search-in{flex:1;min-width:0;border:none;outline:none;background:transparent;color:var(--sw-ink,#0f172a);font:inherit;font-size:13px}
.sw-pcfg-search-clr{border:none;background:transparent;color:var(--sw-mut,#64748b);font-size:15px;line-height:1;padding:0 3px;cursor:pointer;flex:none}
.sw-pcfg-search-clr:hover{color:var(--sw-ink,#0f172a)}
.sw-pcfg-icbtn{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;padding:0;border:1px solid var(--sw-btn-bd,#dbe1ea);border-radius:8px;background:var(--sw-card,#ffffff);color:var(--sw-btn-fg,#334155);font:inherit;font-size:16px;font-weight:500;cursor:pointer;flex:none;transition:background-color .12s,border-color .12s,color .12s}
.sw-pcfg-icbtn:hover:not(:disabled){background:var(--sw-btn-hov-bg,#f8fafc);border-color:var(--sw-btn-hov-bd,#cbd5e1);color:var(--sw-ink,#0f172a)}
.sw-pcfg-icbtn.on{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-pcfg-icbtn:disabled{opacity:.5;cursor:not-allowed}
.sw-pcfg-icbtn.is-spin svg{animation:sw-spin .75s linear infinite}

/* ---- 行内添加外部工具表单 ---- */
.sw-pcfg-addbox{flex-shrink:0;display:flex;flex-direction:column;gap:8px;padding:12px 14px;border-radius:10px;border:1px solid #bfdbfe;background:var(--sw-card,#ffffff);box-shadow:0 1px 3px rgba(37,99,235,.06)}
.sw-pcfg-addrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sw-pcfg-addinput{flex:1 1 220px;min-width:180px;height:34px;padding:0 10px;border:1px solid var(--sw-btn-bd,#cbd5e1);border-radius:8px;background:var(--sw-card,#ffffff);color:var(--sw-ink,#0f172a);font-family:var(--sw-font-mono);font-size:13px;box-sizing:border-box}
.sw-pcfg-addinput:focus{outline:none;border-color:var(--sw-accent,#2563eb);box-shadow:0 0 0 2px rgba(37,99,235,.14)}
.sw-pcfg-adderr{font-size:12.5px;color:#b91c1c;line-height:1.4}

/* ---- 可折叠分类分组卡片 ---- */
.sw-pcfg-groups{flex-shrink:0;display:flex;flex-direction:column;gap:12px}
.sw-pcfg-grp{flex-shrink:0;background:var(--sw-card,#ffffff);border:1px solid var(--sw-line,#e5e7eb);border-radius:12px;overflow:hidden;overflow:clip;box-shadow:0 1px 2px rgba(15,23,42,.03)}
.sw-pcfg-grp-hd{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 16px;background:var(--sw-card,#ffffff);user-select:none}
.sw-pcfg-grp-hd.is-open{border-bottom:1px solid var(--sw-line,#eef2f7)}
.sw-pcfg-grp-toggle{display:inline-flex;align-items:center;gap:8px;flex:1;min-width:0;border:none;background:transparent;padding:0;text-align:left;font:inherit;color:var(--sw-ink,#0f172a);cursor:pointer}
.sw-pcfg-grp-chev{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;color:var(--sw-mut,#64748b);transition:transform .15s;flex:none}
.sw-pcfg-grp-chev.is-closed{transform:rotate(-90deg)}
.sw-pcfg-grp-lbl{font-size:13.5px;font-weight:600;color:var(--sw-ink,#0f172a)}
.sw-pcfg-grp-cnt{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;background:var(--sw-seg-bg,#f1f5f9);color:var(--sw-mut,#475569);font-size:12px;font-weight:500;font-variant-numeric:tabular-nums}
.sw-pcfg-grp-body{display:flex;flex-direction:column}

/* ---- 组内工具行 ---- */
.sw-pcfg-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:11px 16px;border-top:1px solid var(--sw-line,#f1f5f9);transition:background-color .12s}
.sw-pcfg-row:first-child{border-top:none}
.sw-pcfg-row:hover{background:var(--sw-soft,#f8fafc)}
.sw-pcfg-row-main{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}
.sw-pcfg-row-top{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
.sw-pcfg-tname{font-family:var(--sw-font-mono);font-size:13px;font-weight:600;color:var(--sw-ink,#0f172a);word-break:break-all}
.sw-pcfg-src{display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:6px;background:var(--sw-seg-bg,#f1f5f9);color:var(--sw-mut,#475569);font-size:12px;font-weight:500;white-space:nowrap;flex:none}
.sw-pcfg-src.is-registry{background:#ecfdf5;color:#047857}
.sw-pcfg-src.is-observed{background:#f0f9ff;color:#0369a1}
.sw-pcfg-src.is-custom{background:#eff6ff;color:#1d4ed8}
.sw-pcfg-tdesc{font-size:12.5px;color:var(--sw-mut,#64748b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.45}

/* ---- 平滑 Toggle 开关 ---- */
.sw-pcfg-switch{position:relative;display:inline-flex;align-items:center;width:40px;height:22px;padding:2px;border:none;border-radius:999px;background:#cbd5e1;cursor:pointer;flex:none;box-sizing:border-box;transition:background-color .16s,opacity .16s}
.sw-pcfg-switch:hover:not(:disabled){background:#94a3b8}
.sw-pcfg-switch.on{background:#18181b}
.sw-pcfg-switch.on:hover:not(:disabled){background:#27272a}
.sw-pcfg-switch:focus-visible{outline:2px solid var(--sw-accent,#2563eb);outline-offset:2px}
.sw-pcfg-switch:disabled{opacity:.5;cursor:not-allowed}
.sw-pcfg-switch-knob{display:block;width:18px;height:18px;border-radius:50%;background:#ffffff;box-shadow:0 1px 2px rgba(15,23,42,.24);transform:translateX(0);transition:transform .16s ease}
.sw-pcfg-switch.on .sw-pcfg-switch-knob{transform:translateX(18px)}

/* ---- 空态 ---- */
.sw-pcfg-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:34px 16px;border-radius:12px;border:1px dashed var(--sw-line,#cbd5e1);background:var(--sw-card,#ffffff);color:var(--sw-mut,#64748b);font-size:13px;text-align:center}

/* ---- 底部可折叠运行诊断条 ---- */
.sw-pcfg-diag{flex-shrink:0;background:var(--sw-card,#ffffff);border:1px solid var(--sw-line,#e5e7eb);border-radius:10px;overflow:hidden;font-size:12px}
.sw-pcfg-diag-sum{padding:9px 14px;cursor:pointer;color:var(--sw-mut,#475569);font-weight:500;user-select:none;list-style:none;display:flex;align-items:center;gap:6px}
.sw-pcfg-diag-sum::-webkit-details-marker{display:none}
.sw-pcfg-diag-sum::before{content:'▸';font-size:12px;color:var(--sw-mut,#64748b);transition:transform .14s}
.sw-pcfg-diag[open]>.sw-pcfg-diag-sum::before{transform:rotate(90deg)}
.sw-pcfg-diag[open]>.sw-pcfg-diag-sum{border-bottom:1px solid var(--sw-line,#eef2f7)}
.sw-pcfg-diag-body{padding:10px 14px;display:flex;flex-direction:column;gap:6px;background:var(--sw-soft,#f8fafc)}
.sw-pcfg-diag-row{display:flex;align-items:baseline;gap:10px;line-height:1.5;flex-wrap:wrap}
.sw-pcfg-diag-k{width:104px;flex:none;color:var(--sw-mut,#475569);font-weight:500}
.sw-pcfg-diag-v{flex:1;min-width:160px;color:var(--sw-ink,#0f172a);word-break:break-word;font-variant-numeric:tabular-nums}
.sw-pcfg-diag-v.is-mono{font-family:var(--sw-font-mono)}

/* ---- 深色模式适配（严格对齐全站四阶中性炭灰：L0 #222224 / L1 #252527 / L2 #2d2d2f / L3 #353538） ---- */
[data-sw-theme="dark"] .sw-sheet.sw-pcfg-sheet>.sw-sheet-b{background:var(--sw-modal-stage,#222224)}
[data-sw-theme="dark"] .sw-pcfg-tabbar{background:var(--sw-modal-bg,#2d2d2f);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-pcfg-tabs{background:rgba(0,0,0,.22);border-color:transparent}
[data-sw-theme="dark"] .sw-pcfg-tab{color:#a1a1aa}
[data-sw-theme="dark"] .sw-pcfg-tab:hover:not(.on){background:rgba(255,255,255,.06);color:#f4f4f6}
[data-sw-theme="dark"] .sw-pcfg-tab.on{background:#3f3f46;color:#f4f4f6;box-shadow:0 1px 2px rgba(0,0,0,.42)}
[data-sw-theme="dark"] .sw-pcfg-tab-badge{background:rgba(255,255,255,.10);color:#d4d4d8}
[data-sw-theme="dark"] .sw-pcfg-tab.on .sw-pcfg-tab-badge{background:rgba(59,130,246,.22);color:#93c5fd}
[data-sw-theme="dark"] .sw-pcfg-card,
[data-sw-theme="dark"] .sw-pcfg-stats,
[data-sw-theme="dark"] .sw-pcfg-grp,
[data-sw-theme="dark"] .sw-pcfg-empty,
[data-sw-theme="dark"] .sw-pcfg-notice,
[data-sw-theme="dark"] .sw-pcfg-diag{background:var(--sw-modal-card,#353538);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-pcfg-diag[open]>.sw-pcfg-diag-sum{border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-pcfg-diag-sum,
[data-sw-theme="dark"] .sw-pcfg-diag-k{color:#a1a1aa}
[data-sw-theme="dark"] .sw-pcfg-diag-body{background:var(--sw-modal-side,#252527)}
[data-sw-theme="dark"] .sw-pcfg-diag-v{color:#ececf1}
[data-sw-theme="dark"] .sw-pcfg-card-hd,
[data-sw-theme="dark"] .sw-pcfg-grp-hd{background:transparent;border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-pcfg-pool-hint{background:var(--sw-modal-side,#252527);border-color:var(--sw-hairline);color:#a1a1aa}
[data-sw-theme="dark"] .sw-pcfg-switch-row,
[data-sw-theme="dark"] .sw-pcfg-pool-row,
[data-sw-theme="dark"] .sw-pcfg-stat,
[data-sw-theme="dark"] .sw-pcfg-row{border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-pcfg-row:hover{background:rgba(255,255,255,.05)}
[data-sw-theme="dark"] .sw-pcfg-notice.is-im{background:rgba(37,99,235,.14);border-color:rgba(59,130,246,.32);color:#bfdbfe}
[data-sw-theme="dark"] .sw-pcfg-live-pill{background:rgba(16,185,129,.16);border-color:transparent;color:#6ee7b7}
[data-sw-theme="dark"] .sw-pcfg-stat.is-on .sw-pcfg-stat-val{color:#34d399}
[data-sw-theme="dark"] .sw-pcfg-stat.is-custom .sw-pcfg-stat-val{color:#60a5fa}
[data-sw-theme="dark"] .sw-pcfg-select,
[data-sw-theme="dark"] .sw-pcfg-search-wrap,
[data-sw-theme="dark"] .sw-pcfg-addbox,
[data-sw-theme="dark"] .sw-pcfg-pool-input,
[data-sw-theme="dark"] .sw-pcfg-addinput{background:var(--sw-modal-side,#252527);border-color:var(--sw-modal-bd,#3c3c40);color:#ececf1}
[data-sw-theme="dark"] .sw-pcfg-icbtn{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-pcfg-icbtn:hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-pcfg-icbtn.on{background:rgba(59,130,246,.2);border-color:transparent;color:#93c5fd}
[data-sw-theme="dark"] .sw-pcfg-addbox{border-color:rgba(59,130,246,.42)}
[data-sw-theme="dark"] .sw-pcfg-grp-cnt,
[data-sw-theme="dark"] .sw-pcfg-src{background:rgba(255,255,255,.08);color:#d4d4d8}
[data-sw-theme="dark"] .sw-pcfg-src.is-registry{background:rgba(16,185,129,.16);color:#6ee7b7}
[data-sw-theme="dark"] .sw-pcfg-src.is-observed{background:rgba(14,165,233,.16);color:#7dd3fc}
[data-sw-theme="dark"] .sw-pcfg-src.is-custom{background:rgba(59,130,246,.2);color:#93c5fd}
[data-sw-theme="dark"] .sw-pcfg-switch{background:#52525b}
[data-sw-theme="dark"] .sw-pcfg-switch:hover:not(:disabled){background:#63636e}
[data-sw-theme="dark"] .sw-pcfg-switch.on{background:#3b82f6}
[data-sw-theme="dark"] .sw-pcfg-switch.on:hover:not(:disabled){background:#60a5fa}
[data-sw-theme="dark"] .sw-pcfg-switch-knob{background:#ffffff}
[data-sw-theme="dark"] .sw-pcfg-err,
[data-sw-theme="dark"] .sw-pcfg-reset-confirm{background:rgba(220,38,38,.14);border-color:rgba(248,113,113,.35);color:#fca5a5}
[data-sw-theme="dark"] .sw-pcfg-adderr{color:#fca5a5}
[data-sw-theme="dark"] .sw-pcfg-model-row{border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-pcfg-model-row:hover{background:rgba(255,255,255,.05)}
[data-sw-theme="dark"] .sw-pcfg-model-name{color:#f4f4f6}
[data-sw-theme="dark"] .sw-pcfg-model-desc{color:#c4c4cc}
[data-sw-theme="dark"] .sw-pcfg-model-sub,
[data-sw-theme="dark"] .sw-pcfg-model-eff-hint{color:#a1a1aa}
[data-sw-theme="dark"] .sw-pcfg-model-meta-pill,
[data-sw-theme="dark"] .sw-pcfg-model-badge.is-inherit{background:rgba(255,255,255,.07);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-pcfg-model-badge.is-custom{background:rgba(59,130,246,.20);border-color:transparent;color:#93c5fd}

/* ---- 中/小屏响应式（断点统一对齐 768px，手机端满屏铺开无外边框留白） ---- */
@media (max-width:768px){
  .sw-sheet.sw-pcfg-sheet{width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0;border:none}
  .sw-sheet.sw-pcfg-sheet>.sw-sheet-h{padding-top:calc(8px + env(safe-area-inset-top, 0px))}
  .sw-sheet.sw-pcfg-sheet>.sw-sheet-b{padding-bottom:env(safe-area-inset-bottom, 0px)}
  .sw-pcfg-tabbar{padding:10px 12px 8px}
  .sw-pcfg-body{padding:12px 12px calc(24px + env(safe-area-inset-bottom, 0px))}
  .sw-pcfg-stats{grid-template-columns:repeat(2,minmax(0,1fr))}
  .sw-pcfg-stat:nth-child(3){border-left:none}
  .sw-pcfg-stat:nth-child(n+3){border-top:1px solid var(--sw-line,#eef2f7)}
  .sw-pcfg-pool-fields{width:100%;justify-content:flex-start}
  .sw-pcfg-model-ctrl{width:100%;justify-content:flex-start}
}
`

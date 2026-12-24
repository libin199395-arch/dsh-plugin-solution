/**
 * 首页右侧「待办事项 ⇄ 备忘便签」分段切换器与实体便签卡片专属样式：
 * 严格遵循 .sw- 作用域前缀与 >=12px 字号门禁，全面适配 3 套浅色配色（soft-print / warm-print / crisp-slate）与暗黑模式。
 */
export const MEMOS_CSS = `
/* ---- 首页独立便签栏头与恢复计数徽章 ---- */
.sw-memo-head .sw-home-head-l{min-width:0;gap:7px}
.sw-memo-head .sw-todo-swap-btn,.sw-memo-head .sw-todo-collapse-btn,.sw-todo-head .sw-todo-swap-btn,.sw-todo-head .sw-todo-collapse-btn{padding:0 8px;font-size:12px}
.sw-memo-head-asr{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);padding:0 8px;border-radius:7px;border:1px solid var(--sw-line);background:transparent;color:var(--sw-mut);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;box-sizing:border-box;transition:background .12s,border-color .12s,color .12s}
.sw-memo-head-asr:hover{background:#ffffff;border-color:#93c5fd;color:#1d4ed8}
.sw-home-memo-restore .sw-memo-nav-cnt{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:#d97706;color:#ffffff;font-size:12px;font-weight:600;line-height:1;font-variant-numeric:tabular-nums}

/* ---- 便签列主体（低饱和莫兰迪细边框 + 3px 优雅左侧色条，与左待办/中项目和谐统一） ---- */
.sw-memo-col-in{gap:12px}
.sw-memo-composer-wrap{position:relative;margin-top:2px;z-index:4}
.sw-memo-composer{display:flex;flex-direction:column;gap:8px;padding:10px 12px 9px;border-radius:10px;border:1px solid var(--sw-line,#e2e8f0);border-left-width:3px;border-left-color:#cbd5e1;background:#ffffff;box-shadow:0 1px 2px rgba(15,23,42,.03);transition:background .16s,border-color .16s,box-shadow .16s}
.sw-memo-composer:focus-within{border-color:#93b4fb;box-shadow:0 0 0 3px rgba(37,99,235,.08)}
.sw-memo-composer.is-color-paper{background:#ffffff;border-color:#e2e8f0;border-left-color:#cbd5e1}
.sw-memo-composer.is-color-butter{background:#fdfbf5;border-color:#ece4ce;border-left-color:#d6b872}
.sw-memo-composer.is-color-mint{background:#f5faf7;border-color:#d8e8df;border-left-color:#7eb59d}
.sw-memo-composer.is-color-sky{background:#f5f9fd;border-color:#d8e5f3;border-left-color:#7fa6d4}
.sw-memo-composer.is-color-peach{background:#fdf7f6;border-color:#f0dcd9;border-left-color:#d9968e}
.sw-memo-composer-ta{width:100%;min-height:54px;max-height:180px;border:none;outline:none;resize:none;background:transparent;color:var(--sw-ink,#1e293b);font:inherit;font-size:13px;line-height:1.55;padding:0;box-sizing:border-box}
.sw-memo-composer-ta::placeholder{color:#6b7280}
.sw-memo-composer-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:6px;border-top:1px solid rgba(15,23,42,.07)}
.sw-memo-composer-l{display:flex;align-items:center;gap:8px;min-width:0;flex:1}
.sw-memo-composer-r{display:flex;align-items:center;gap:6px;flex:none}
.sw-memo-charcnt{font-size:12px;color:var(--sw-mut,#5e6673);font-variant-numeric:tabular-nums}
.sw-memo-dot-row{display:inline-flex;align-items:center;gap:6px}
.sw-memo-dot{width:13px;height:13px;padding:0;border-radius:50%;border:1px solid rgba(15,23,42,.14);cursor:pointer;flex:none;box-sizing:border-box;transition:transform .12s,box-shadow .12s,border-color .12s}
.sw-memo-dot:hover{transform:scale(1.12)}
.sw-memo-dot.on{border-color:#64748b;box-shadow:0 0 0 2px #ffffff,0 0 0 3px #64748b}
.sw-memo-dot.is-color-paper,.sw-memo-sdot.is-color-paper{background:#e2e0da}
.sw-memo-dot.is-color-butter,.sw-memo-sdot.is-color-butter{background:#e2cb8b}
.sw-memo-dot.is-color-mint,.sw-memo-sdot.is-color-mint{background:#8ec1aa}
.sw-memo-dot.is-color-sky,.sw-memo-sdot.is-color-sky{background:#8fb4de}
.sw-memo-dot.is-color-peach,.sw-memo-sdot.is-color-peach{background:#dfa29b}
.sw-memo-proj-btn{display:inline-flex;align-items:center;height:24px;padding:0 7px;border-radius:6px;border:1px solid rgba(15,23,42,.12);background:rgba(255,255,255,.62);color:var(--sw-mut,#4b5563);font:inherit;font-size:12px;cursor:pointer;max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;transition:background .12s,border-color .12s,color .12s}
.sw-memo-proj-btn:hover{background:#ffffff;color:var(--sw-ink,#2b3037)}
.sw-memo-proj-btn.has-val{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8;font-weight:500}
.sw-memo-add-btn{height:26px;padding:0 11px;border:none;border-radius:6px;background:var(--sw-pri-bg,#2563eb);color:#ffffff;font:inherit;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;transition:background .12s,opacity .12s}
.sw-memo-add-btn:hover:not(:disabled){background:var(--sw-pri-hov,#1d4ed8)}
.sw-memo-add-btn:disabled{opacity:.48;cursor:not-allowed}

/* ---- 筛选条 ---- */
.sw-memo-filterbar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.sw-memo-search-wrap{position:relative;display:flex;align-items:center;flex:1 1 140px;min-width:120px;height:32px;padding:0 8px;border-radius:8px;border:1px solid var(--sw-line,#dce1e8);background:var(--sw-card,#ffffff);box-sizing:border-box;transition:border-color .14s}
.sw-memo-search-wrap:focus-within{border-color:#93b4fb}
.sw-memo-search-ic{color:var(--sw-mut,#64748b);display:inline-flex;align-items:center;margin-right:5px;flex:none}
.sw-memo-search-in{flex:1;min-width:0;border:none;outline:none;background:transparent;color:var(--sw-ink,#2b3037);font:inherit;font-size:12.5px}
.sw-memo-search-in::placeholder{color:#6b7280}
.sw-memo-search-clr{border:none;background:transparent;color:var(--sw-mut,#64748b);font-size:14px;line-height:1;padding:0 3px;cursor:pointer}
.sw-memo-search-clr:hover{color:var(--sw-ink,#2b3037)}
.sw-memo-fdot-row{display:inline-flex;align-items:center;gap:5px;flex:none}
.sw-memo-fall-btn{height:24px;padding:0 7px;border-radius:999px;border:1px solid var(--sw-line,#dce1e8);background:var(--sw-card,#ffffff);color:var(--sw-mut,#5e6673);font:inherit;font-size:12px;cursor:pointer;transition:background .12s,border-color .12s,color .12s}
.sw-memo-fall-btn.on{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8;font-weight:600}

/* ---- 实体便签卡片流 ---- */
.sw-memo-list{display:flex;flex-direction:column;gap:10px}
.sw-memo-empty{padding:28px 16px;border-radius:10px;border:1px dashed var(--sw-line,#dce1e8);background:var(--sw-card,#ffffff);text-align:center;display:flex;flex-direction:column;align-items:center;gap:6px}
.sw-memo-empty-t{font-size:13.5px;font-weight:600;color:var(--sw-ink,#2b3037)}
.sw-memo-empty-sub{font-size:12.5px;color:var(--sw-mut,#5e6673);line-height:1.55}
.sw-memo-reset-btn{margin-top:4px;height:28px;padding:0 12px;border-radius:7px;border:1px solid #bfdbfe;background:#eff6ff;color:#1d4ed8;font:inherit;font-size:12px;font-weight:600;cursor:pointer}
.sw-memo-reset-btn:hover{background:#dbeafe}

.sw-memo-card{position:relative;display:flex;flex-direction:column;gap:7px;padding:10px 12px 10px;border-radius:10px;border:1px solid #e2e8f0;border-left-width:3px;border-left-color:#cbd5e1;background:#ffffff;color:var(--sw-ink,#1e293b);box-shadow:0 1px 2px rgba(15,23,42,.03);transition:box-shadow .14s,border-color .14s,background .14s}
.sw-memo-card:hover{box-shadow:0 4px 12px rgba(15,23,42,.06)}
.sw-memo-card.is-editing{box-shadow:0 0 0 2px rgba(37,99,235,.18),0 4px 14px rgba(15,23,42,.07)}
.sw-memo-card.is-color-paper{background:#ffffff;border-color:#e2e8f0;border-left-color:#cbd5e1;color:var(--sw-ink,#1e293b)}
.sw-memo-card.is-color-butter{background:#fdfbf5;border-color:#ece4ce;border-left-color:#d6b872;color:#363022}
.sw-memo-card.is-color-mint{background:#f5faf7;border-color:#d8e8df;border-left-color:#7eb59d;color:#1f352c}
.sw-memo-card.is-color-sky{background:#f5f9fd;border-color:#d8e5f3;border-left-color:#7fa6d4;color:#1e3147}
.sw-memo-card.is-color-peach{background:#fdf7f6;border-color:#f0dcd9;border-left-color:#d9968e;color:#402624}

.sw-memo-card-hd{display:flex;align-items:center;justify-content:space-between;gap:6px;min-height:22px}
.sw-memo-card-hl{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.sw-memo-pin-badge{display:inline-flex;align-items:center;height:20px;padding:0 6px;border-radius:4px;background:rgba(37,99,235,.12);color:#1d4ed8;font-size:12px;font-weight:600;line-height:1}
.sw-memo-voice-tag{display:inline-flex;align-items:center;gap:3px;height:20px;padding:0 6px;border-radius:999px;background:rgba(15,23,42,.08);color:inherit;font-size:12px;font-weight:500;line-height:1}
.sw-memo-card-dots{display:inline-flex;align-items:center;gap:4px;opacity:0;transition:opacity .12s}
.sw-memo-card:hover .sw-memo-card-dots,.sw-memo-card:focus-within .sw-memo-card-dots,.sw-memo-card.is-editing .sw-memo-card-dots{opacity:1}
@media (pointer:coarse){.sw-memo-card-dots{opacity:1}}
.sw-memo-sdot{width:11px;height:11px;padding:0;border-radius:50%;border:1px solid rgba(15,23,42,.16);cursor:pointer;box-sizing:border-box;transition:transform .1s,box-shadow .1s}
.sw-memo-sdot:hover{transform:scale(1.15)}
.sw-memo-sdot.on{border-color:#64748b;box-shadow:0 0 0 1.5px #ffffff,0 0 0 2.5px #64748b}

.sw-memo-card-acts{display:inline-flex;align-items:center;gap:2px;opacity:0;flex:none;transition:opacity .12s}
.sw-memo-card:hover .sw-memo-card-acts,.sw-memo-card:focus-within .sw-memo-card-acts,.sw-memo-card-acts.is-vis{opacity:1}
@media (pointer:coarse){.sw-memo-card-acts{opacity:1}}
.sw-memo-icbtn{width:24px;height:24px;border:none;border-radius:5px;background:transparent;color:rgba(30,41,59,.68);font:inherit;font-size:14px;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;transition:background .12s,color .12s}
.sw-memo-icbtn:hover{background:rgba(15,23,42,.09);color:#0f172a}
.sw-memo-icbtn.on{color:#2563eb;background:rgba(37,99,235,.10)}
.sw-memo-icbtn.is-del:hover{background:rgba(220,38,38,.12);color:#dc2626}

.sw-memo-card-body{display:flex;flex-direction:column;gap:4px;cursor:text;min-height:24px}
.sw-memo-card-title{font-size:13.5px;font-weight:600;line-height:1.45;word-break:break-word}
.sw-memo-card-txt{font-size:13px;line-height:1.58;white-space:pre-wrap;word-break:break-word}
.sw-memo-card-placeholder{font-size:12.5px;opacity:.62;font-style:italic}

.sw-memo-edit-box{display:flex;flex-direction:column;gap:6px}
.sw-memo-edit-title{width:100%;height:28px;padding:0 8px;border-radius:6px;border:1px solid rgba(15,23,42,.18);background:rgba(255,255,255,.78);color:#1e293b;font:inherit;font-size:13px;font-weight:600;outline:none;box-sizing:border-box}
.sw-memo-edit-title:focus{border-color:#2563eb;background:#ffffff}
.sw-memo-edit-ta{width:100%;min-height:64px;max-height:280px;padding:6px 8px;border-radius:6px;border:1px solid rgba(15,23,42,.18);background:rgba(255,255,255,.84);color:#1e293b;font:inherit;font-size:13px;line-height:1.55;resize:none;outline:none;box-sizing:border-box}
.sw-memo-edit-ta:focus{border-color:#2563eb;background:#ffffff}
.sw-memo-edit-hint{font-size:12px;opacity:.72}

.sw-memo-audio-wrap{margin-top:2px}
.sw-memo-audio{width:100%;height:32px;display:block;border-radius:6px}
.sw-memo-tr-err{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:6px;background:rgba(217,119,6,.10);color:#92400e;font-size:12px;line-height:1.45;flex-wrap:wrap}
.sw-memo-tr-err-txt{min-width:120px;flex:1;word-break:break-word}
.sw-memo-tr-acts{display:inline-flex;align-items:center;gap:6px;flex:none}
.sw-memo-tr-cfg{height:24px;padding:0 8px;border-radius:5px;border:1px solid rgba(180,83,9,.28);background:transparent;color:#92400e;font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap}
.sw-memo-tr-cfg:hover{background:rgba(255,255,255,.72)}
.sw-memo-tr-retry{height:24px;padding:0 8px;border-radius:5px;border:1px solid rgba(180,83,9,.35);background:rgba(255,255,255,.78);color:#92400e;font:inherit;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;flex:none}
.sw-memo-tr-retry:hover:not(:disabled){background:#ffffff}
.sw-memo-tr-retry:disabled{opacity:.6;cursor:wait}

.sw-memo-card-ft{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:4px;border-top:1px dashed rgba(15,23,42,.10);min-height:22px}
.sw-memo-card-fl{display:flex;align-items:center;gap:6px;min-width:0;flex:1}
.sw-memo-proj-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;border:1px solid rgba(15,23,42,.14);background:rgba(255,255,255,.68);color:#334155;font:inherit;font-size:12px;line-height:1.35;cursor:pointer;max-width:100%;min-width:0;box-sizing:border-box;transition:border-color .12s,background .12s,color .12s}
.sw-memo-proj-chip:hover:not(:disabled){border-color:#93c5fd;background:#eff6ff;color:#1d4ed8}
.sw-memo-proj-chip:disabled{cursor:default}
.sw-memo-link-btn{height:22px;padding:0 6px;border-radius:5px;border:1px solid transparent;background:transparent;color:rgba(30,41,59,.62);font:inherit;font-size:12px;cursor:pointer;opacity:0;transition:opacity .12s,background .12s,color .12s}
.sw-memo-card:hover .sw-memo-link-btn,.sw-memo-card:focus-within .sw-memo-link-btn{opacity:1}
@media (pointer:coarse){.sw-memo-link-btn{opacity:1}}
.sw-memo-link-btn:hover{background:rgba(255,255,255,.72);color:#0f172a}
.sw-memo-time{font-size:12px;opacity:.68;white-space:nowrap;font-variant-numeric:tabular-nums;flex:none}

/* ---- 浅色三套配色细调 ---- */
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-memo-card.is-color-paper,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-memo-composer.is-color-paper{background:#ffffff;border-color:#ddd7ca}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-memo-card{box-shadow:0 2px 6px rgba(15,23,42,.07)}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-memo-search-wrap,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-memo-empty{border-color:#cbd5e1}

/* ---- 暗黑模式高对比适配 ---- */
[data-sw-theme="dark"] .sw-memo-head-asr{background:transparent;border-color:transparent;color:var(--sw-mut)}
[data-sw-theme="dark"] .sw-memo-head-asr:hover{background:rgba(255,255,255,.07);border-color:transparent;color:#f4f4f6}

[data-sw-theme="dark"] .sw-memo-composer.is-color-paper,
[data-sw-theme="dark"] .sw-memo-card.is-color-paper{background:#353538;border-color:var(--sw-hairline);border-left-color:#7c8594;color:#f2f2f5}
[data-sw-theme="dark"] .sw-memo-composer.is-color-butter,
[data-sw-theme="dark"] .sw-memo-card.is-color-butter{background:#3a362c;border-color:#4f4837;border-left-color:#cca95c;color:#f4eee0}
[data-sw-theme="dark"] .sw-memo-composer.is-color-mint,
[data-sw-theme="dark"] .sw-memo-card.is-color-mint{background:#2d3934;border-color:#3d5249;border-left-color:#6fb396;color:#e6f4ed}
[data-sw-theme="dark"] .sw-memo-composer.is-color-sky,
[data-sw-theme="dark"] .sw-memo-card.is-color-sky{background:#2d3541;border-color:#3e4d63;border-left-color:#7aa3d4;color:#e8f0fa}
[data-sw-theme="dark"] .sw-memo-composer.is-color-peach,
[data-sw-theme="dark"] .sw-memo-card.is-color-peach{background:#3c3032;border-color:#544043;border-left-color:#cf8a82;color:#f7e7e9}
[data-sw-theme="dark"] .sw-memo-composer:focus-within{border-color:#3b82f6;box-shadow:0 0 0 3px rgba(59,130,246,.16)}

[data-sw-theme="dark"] .sw-memo-composer-ta{background:transparent;border:none;color:#f3f4f6}
[data-sw-theme="dark"] .sw-memo-composer-ta::placeholder{color:#8e8e98}
[data-sw-theme="dark"] .sw-memo-composer-bar,
[data-sw-theme="dark"] .sw-memo-card-ft{border-top-color:rgba(255,255,255,.10)}
[data-sw-theme="dark"] .sw-memo-dot.on,[data-sw-theme="dark"] .sw-memo-sdot.on{border-color:#cbd5e1;box-shadow:0 0 0 2px #353538,0 0 0 3px #94a3b8}
[data-sw-theme="dark"] .sw-memo-proj-btn{background:rgba(255,255,255,.07);border-color:rgba(255,255,255,.14);color:#d4d4dc}
[data-sw-theme="dark"] .sw-memo-proj-btn:hover{background:rgba(255,255,255,.12);color:#ffffff}
[data-sw-theme="dark"] .sw-memo-proj-btn.has-val{background:rgba(59,130,246,.22);border-color:rgba(96,165,250,.45);color:#93c5fd}
[data-sw-theme="dark"] .sw-memo-search-wrap{background:#353538;border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-memo-search-wrap:focus-within{border-color:#3b82f6;box-shadow:0 0 0 3px rgba(59,130,246,.16)}
[data-sw-theme="dark"] .sw-memo-search-in{background:transparent;border:none;color:#f2f2f5}
[data-sw-theme="dark"] .sw-memo-search-in::placeholder{color:#8e8e98}
[data-sw-theme="dark"] .sw-memo-fall-btn{background:#353538;border-color:var(--sw-hairline);color:#d4d4dc}
[data-sw-theme="dark"] .sw-memo-fall-btn.on{background:rgba(59,130,246,.22);border-color:rgba(96,165,250,.45);color:#93c5fd}
[data-sw-theme="dark"] .sw-memo-empty{background:#353538;border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-memo-empty-t{color:#ececf1}
[data-sw-theme="dark"] .sw-memo-empty-sub{color:#a1a1ad}
[data-sw-theme="dark"] .sw-memo-pin-badge{background:rgba(96,165,250,.20);color:#93c5fd}
[data-sw-theme="dark"] .sw-memo-voice-tag{background:rgba(255,255,255,.12);color:#e4e4ec}
[data-sw-theme="dark"] .sw-memo-audio{color-scheme:dark;background:#141418;border:1px solid #2e2e38;border-radius:8px}
[data-sw-theme="dark"] .sw-memo-icbtn{color:#c4c4d0}
[data-sw-theme="dark"] .sw-memo-icbtn:hover{background:rgba(255,255,255,.10);color:#ffffff}
[data-sw-theme="dark"] .sw-memo-icbtn.on{color:#60a5fa;background:rgba(59,130,246,.20)}
[data-sw-theme="dark"] .sw-memo-icbtn.is-del:hover{background:rgba(239,68,68,.20);color:#f87171}
[data-sw-theme="dark"] .sw-memo-edit-title,
[data-sw-theme="dark"] .sw-memo-edit-ta{background:#252528;border-color:#3b82f6;color:#f4f4f6}
[data-sw-theme="dark"] .sw-memo-proj-chip{background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.16);color:#d4d4dc}
[data-sw-theme="dark"] .sw-memo-proj-chip:hover:not(:disabled){background:rgba(59,130,246,.22);border-color:rgba(96,165,250,.45);color:#93c5fd}
[data-sw-theme="dark"] .sw-memo-link-btn{color:#b8b8c4}
[data-sw-theme="dark"] .sw-memo-link-btn:hover{background:rgba(255,255,255,.10);color:#ffffff}
[data-sw-theme="dark"] .sw-memo-tr-err{background:rgba(245,158,11,.16);color:#fde68a}
[data-sw-theme="dark"] .sw-memo-tr-cfg{border-color:rgba(253,230,138,.28);color:#fde68a}
[data-sw-theme="dark"] .sw-memo-tr-cfg:hover{background:rgba(255,255,255,.08)}
[data-sw-theme="dark"] .sw-memo-tr-retry{background:rgba(255,255,255,.08);border-color:rgba(253,230,138,.35);color:#fde68a}

/* ---- 便签语音配置入口、卡片重转与定位高亮 ---- */
.sw-memo-asr-btn{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 9px;border-radius:7px;border:1px solid var(--sw-line,#dce1e8);background:var(--sw-card,#ffffff);color:var(--sw-mut,#5e6673);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .12s,border-color .12s,color .12s}
.sw-memo-asr-btn:hover{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8}
.sw-memo-retrans-row{display:flex;align-items:center;justify-content:flex-end;gap:6px;margin-top:2px}
.sw-memo-retrans-btn{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 9px;border-radius:6px;border:1px solid rgba(15,23,42,.16);background:rgba(255,255,255,.76);color:#1e293b;font:inherit;font-size:12px;font-weight:500;cursor:pointer;transition:background .12s,border-color .12s,color .12s}
.sw-memo-retrans-btn:hover:not(:disabled){border-color:#93c5fd;background:#eff6ff;color:#1d4ed8}
.sw-memo-retrans-btn:disabled{opacity:.6;cursor:wait}
.sw-memo-card.is-highlight{box-shadow:0 0 0 2.5px #2563eb,0 8px 20px rgba(37,99,235,.18)}

/* ---- 长按工作台助手语音 HUD 与落盘轻提示 ---- */
.sw-im-fab.is-voice-recording{background:#dc2626 !important;border-color:#ef4444 !important;color:#ffffff !important;box-shadow:0 0 0 6px rgba(220,38,38,.22),0 10px 26px rgba(220,38,38,.32) !important}
.sw-voice-portal{position:fixed;inset:0;pointer-events:none;z-index:12600}
.sw-voice-hud{pointer-events:auto;position:fixed;left:50%;bottom:96px;transform:translateX(-50%);min-width:264px;max-width:min(360px,92vw);padding:14px 18px;border-radius:14px;background:rgba(15,23,42,.92);color:#f8fafc;border:1px solid rgba(255,255,255,.14);box-shadow:0 18px 42px rgba(15,23,42,.34);display:flex;flex-direction:column;align-items:center;gap:10px;backdrop-filter:blur(10px);box-sizing:border-box}
.sw-voice-hud.is-cancel{background:rgba(153,27,27,.95);border-color:rgba(252,165,165,.45)}
.sw-voice-hud-row{display:flex;align-items:center;gap:10px;font-size:13px;font-weight:500}
.sw-voice-hud-top{width:100%;display:flex;align-items:center;justify-content:space-between;gap:10px}
.sw-voice-dot{width:9px;height:9px;border-radius:50%;background:#ef4444;box-shadow:0 0 0 4px rgba(239,68,68,.28);flex:none}
.sw-voice-timer{font-size:14px;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:.02em;color:#ffffff}
.sw-voice-lock-btn{height:26px;padding:0 10px;border-radius:999px;border:1px solid rgba(255,255,255,.28);background:rgba(255,255,255,.12);color:#ffffff;font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap}
.sw-voice-lock-btn:hover{background:rgba(255,255,255,.24)}
.sw-voice-lock-tag{height:24px;padding:0 9px;border-radius:999px;background:rgba(59,130,246,.32);color:#bfdbfe;font-size:12px;font-weight:600;display:inline-flex;align-items:center}
.sw-voice-waves{height:32px;display:flex;align-items:center;justify-content:center;gap:4px}
.sw-voice-bar{width:4px;min-height:6px;border-radius:999px;background:#60a5fa;transition:height .08s linear}
.sw-voice-hud.is-cancel .sw-voice-bar{background:#fca5a5}
.sw-voice-hud-hint{font-size:12.5px;color:rgba(241,245,249,.9);text-align:center}
.sw-voice-hud-acts{width:100%;display:flex;align-items:center;justify-content:center;gap:10px;padding-top:2px}
.sw-voice-act-btn{height:30px;padding:0 14px;border-radius:8px;border:none;font:inherit;font-size:12.5px;font-weight:600;cursor:pointer}
.sw-voice-act-btn.is-cancel{background:rgba(255,255,255,.14);color:#f8fafc}
.sw-voice-act-btn.is-cancel:hover{background:rgba(255,255,255,.24)}
.sw-voice-act-btn.is-done{background:#2563eb;color:#ffffff}
.sw-voice-act-btn.is-done:hover{background:#1d4ed8}
.sw-voice-spin{width:16px;height:16px;border-radius:50%;border:2px solid rgba(255,255,255,.28);border-top-color:#ffffff;animation:sw-voice-rot .75s linear infinite}
@keyframes sw-voice-rot{to{transform:rotate(360deg)}}

.sw-voice-toast{pointer-events:auto;position:fixed;right:24px;bottom:86px;width:min(380px,92vw);padding:12px 14px;border-radius:12px;background:var(--sw-card,#ffffff);color:var(--sw-ink,#2b3037);border:1px solid var(--sw-line,#dce1e8);box-shadow:0 14px 34px rgba(15,23,42,.16);display:flex;flex-direction:column;gap:8px;box-sizing:border-box}
.sw-voice-toast-hd{display:flex;align-items:center;justify-content:space-between;gap:8px}
.sw-voice-toast-hd-l{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.sw-voice-toast-badge{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:999px;background:#eff6ff;color:#1d4ed8;font-size:12px;font-weight:600}
.sw-voice-toast-x{width:24px;height:24px;border:none;border-radius:6px;background:transparent;color:var(--sw-mut,#5e6673);font-size:15px;line-height:1;cursor:pointer}
.sw-voice-toast-x:hover{background:var(--sw-soft,#f6f7f9);color:var(--sw-ink,#2b3037)}
.sw-voice-toast-txt{font-size:13px;line-height:1.5;color:var(--sw-ink,#2b3037);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.sw-voice-toast-warn{font-size:12px;line-height:1.45;color:#b45309;background:#fffbeb;border:1px solid #fde68a;border-radius:7px;padding:5px 8px}
.sw-voice-toast-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-top:2px}
.sw-voice-tbtn{height:28px;padding:0 10px;border-radius:7px;border:1px solid var(--sw-line,#dce1e8);background:var(--sw-card,#ffffff);color:var(--sw-ink,#2b3037);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .12s,border-color .12s,color .12s}
.sw-voice-tbtn:hover:not(:disabled){border-color:#93c5fd;background:#eff6ff;color:#1d4ed8}
.sw-voice-tbtn.is-pri{background:#2563eb;border-color:#2563eb;color:#ffffff;font-weight:600}
.sw-voice-tbtn.is-pri:hover{background:#1d4ed8;border-color:#1d4ed8;color:#ffffff}
.sw-voice-tbtn.is-cfg{border-color:#fcd34d;background:#fffbeb;color:#92400e;font-weight:600}
.sw-voice-tbtn.is-cfg:hover{background:#fef3c7;color:#78350f}

/* ---- DeepSeek ASR 密钥配置紧凑弹窗 ---- */
.sw-asr-mask{pointer-events:auto;position:fixed;inset:0;background:rgba(15,23,42,.38);display:flex;align-items:center;justify-content:center;padding:16px;z-index:130}
.sw-asr-modal{width:min(460px,94vw);border-radius:12px;background:var(--sw-card,#ffffff);color:var(--sw-ink,#2b3037);border:1px solid var(--sw-line,#dce1e8);box-shadow:0 20px 50px rgba(15,23,42,.24);overflow:hidden;display:flex;flex-direction:column}
.sw-asr-hd{display:flex;align-items:center;justify-content:space-between;padding:13px 16px;border-bottom:1px solid var(--sw-line,#e6eaf0)}
.sw-asr-title{font-size:14.5px;font-weight:600;color:var(--sw-ink,#2b3037)}
.sw-asr-x{width:28px;height:28px;border:none;border-radius:6px;background:transparent;color:var(--sw-mut,#5e6673);font-size:16px;cursor:pointer}
.sw-asr-x:hover{background:var(--sw-soft,#f6f7f9);color:var(--sw-ink,#2b3037)}
.sw-asr-body{padding:14px 16px;display:flex;flex-direction:column;gap:12px}
.sw-asr-status{padding:8px 10px;border-radius:8px;background:var(--sw-soft,#f6f7f9);border:1px solid var(--sw-line,#e6eaf0);font-size:12.5px;color:var(--sw-mut,#5e6673)}
.sw-asr-status.is-ok{background:#ecfdf5;border-color:#a7f3d0;color:#065f46;font-weight:500}
.sw-asr-field{display:flex;flex-direction:column;gap:5px}
.sw-asr-lbl{font-size:12.5px;font-weight:600;color:var(--sw-ink,#2b3037)}
.sw-asr-in{height:34px;padding:0 10px;border-radius:7px;border:1px solid var(--sw-line,#cbd5e1);background:var(--sw-card,#ffffff);color:var(--sw-ink,#2b3037);font:inherit;font-size:13px;outline:none;box-sizing:border-box}
.sw-asr-in:focus{border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.10)}
.sw-asr-sync-opt{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--sw-line,#e6eaf0);background:var(--sw-soft,#f8fafc);cursor:pointer;user-select:none}
.sw-asr-sync-chk{width:15px;height:15px;margin:0;accent-color:#2563eb;cursor:pointer;flex:none}
.sw-asr-sync-txt{font-size:13px;font-weight:500;color:var(--sw-ink,#2b3037);line-height:1.4}
.sw-asr-note{font-size:12px;line-height:1.5;color:var(--sw-mut,#5e6673)}
.sw-asr-warn{font-size:12px;line-height:1.45;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:7px;padding:6px 9px}
.sw-asr-err{font-size:12px;color:#dc2626;background:#fef2f2;border:1px solid #fecaca;border-radius:7px;padding:7px 10px}
.sw-asr-ft{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 16px;border-top:1px solid var(--sw-line,#e6eaf0);background:var(--sw-soft,#f8fafc)}
.sw-asr-ft-r{display:flex;align-items:center;gap:8px}

/* ---- 语音与速记设置：双模式分段开关与次级折叠区 ---- */
.sw-asr-modes{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.sw-asr-mode{display:flex;flex-direction:column;align-items:flex-start;gap:5px;padding:10px 11px;border-radius:9px;border:1.5px solid var(--sw-line,#dce1e8);background:var(--sw-soft,#f8fafc);color:var(--sw-ink,#2b3037);text-align:left;font:inherit;cursor:pointer;box-sizing:border-box;transition:background .14s,border-color .14s,box-shadow .14s}
.sw-asr-mode:hover:not(:disabled){border-color:#93c5fd;background:#ffffff}
.sw-asr-mode.on{border-color:#2563eb;background:#eff6ff;box-shadow:0 0 0 2px rgba(37,99,235,.12)}
.sw-asr-mode:disabled{opacity:.6;cursor:not-allowed}
.sw-asr-mode-hd{width:100%;display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
.sw-asr-mode-name{font-size:13px;font-weight:600;color:var(--sw-ink,#1e293b);line-height:1.3}
.sw-asr-mode-tag{display:inline-flex;align-items:center;height:20px;padding:0 6px;border-radius:999px;background:rgba(15,23,42,.08);color:var(--sw-mut,#475569);font-size:12px;font-weight:500;line-height:1;white-space:nowrap}
.sw-asr-mode-tag.is-free{background:#dcfce7;color:#15803d;font-weight:600}
.sw-asr-mode-desc{font-size:12px;line-height:1.48;color:var(--sw-mut,#5e6673)}
.sw-asr-fold-btn{width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:8px;border:1px dashed var(--sw-line,#cbd5e1);background:var(--sw-soft,#f8fafc);color:var(--sw-mut,#475569);font:inherit;font-size:12.5px;cursor:pointer;box-sizing:border-box;transition:background .12s,border-color .12s,color .12s}
.sw-asr-fold-btn:hover{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8}
.sw-asr-fold-l{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
.sw-asr-fold-r{flex:none;font-size:12px;font-weight:600}
.sw-asr-sec{display:flex;flex-direction:column;gap:10px;padding:10px 11px;border-radius:9px;border:1px solid var(--sw-line,#e2e8f0);background:var(--sw-soft,#f8fafc)}
@media (max-width:520px){.sw-asr-modes{grid-template-columns:1fr}}

/* ---- 贴键盘极速速记条（系统输入法语音 · 0 费用） ---- */
.sw-qc-mask{pointer-events:auto;position:fixed;inset:0;z-index:125;background:rgba(15,23,42,.34);display:flex;align-items:flex-end;justify-content:center;padding:12px 14px calc(28px + var(--sw-qc-kb,0px));box-sizing:border-box;transition:padding-bottom .12s ease-out}
.sw-qc-mask.has-kb{padding-bottom:calc(8px + var(--sw-qc-kb,0px))}
[data-sw-im-dock="1"] .sw-asr-mask,
[data-sw-im-dock="1"] .sw-qc-mask{top:var(--sw-im-dock-top,44px);left:calc(var(--sw-im-dock-left,0px) + var(--sw-im-dock-reserve-l,0px));right:var(--sw-im-dock-reserve-r,0px);bottom:0;width:auto;height:auto;box-sizing:border-box}
.sw-qc-sheet{width:min(560px,100%);max-height:calc(100vh - var(--sw-qc-kb,0px) - 24px);border-radius:13px;border:1px solid var(--sw-line,#dce1e8);border-left-width:3px;border-left-color:#cbd5e1;background:var(--sw-card,#ffffff);color:var(--sw-ink,#1e293b);box-shadow:0 18px 46px rgba(15,23,42,.22);display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box}
.sw-qc-sheet.is-color-paper{background:#ffffff;border-color:#dce1e8;border-left-color:#cbd5e1}
.sw-qc-sheet.is-color-butter{background:#fdfbf5;border-color:#ece4ce;border-left-color:#d6b872}
.sw-qc-sheet.is-color-mint{background:#f5faf7;border-color:#d8e8df;border-left-color:#7eb59d}
.sw-qc-sheet.is-color-sky{background:#f5f9fd;border-color:#d8e5f3;border-left-color:#7fa6d4}
.sw-qc-sheet.is-color-peach{background:#fdf7f6;border-color:#f0dcd9;border-left-color:#d9968e}
.sw-qc-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px 8px;border-bottom:1px solid rgba(15,23,42,.08)}
.sw-qc-title-wrap{min-width:0;display:flex;align-items:center;gap:6px;flex:1}
.sw-qc-title{font-size:13px;font-weight:600;color:var(--sw-ink,#1e293b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-qc-hacts{display:inline-flex;align-items:center;gap:6px;flex:none}
.sw-qc-rec-btn,.sw-qc-cfg-btn{height:26px;padding:0 9px;border-radius:6px;border:1px solid rgba(15,23,42,.14);background:rgba(255,255,255,.72);color:var(--sw-mut,#475569);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .12s,border-color .12s,color .12s}
.sw-qc-rec-btn:hover:not(:disabled),.sw-qc-cfg-btn:hover:not(:disabled){background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-qc-rec-btn:disabled,.sw-qc-cfg-btn:disabled{opacity:.5;cursor:not-allowed}
.sw-qc-x{width:26px;height:26px;border:none;border-radius:6px;background:transparent;color:var(--sw-mut,#5e6673);font-size:16px;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer}
.sw-qc-x:hover:not(:disabled){background:rgba(15,23,42,.08);color:var(--sw-ink,#1e293b)}
.sw-qc-body{padding:10px 12px 6px;display:flex;flex-direction:column}
.sw-qc-ta{width:100%;min-height:76px;max-height:200px;border:none;outline:none;resize:none;background:transparent;color:var(--sw-ink,#1e293b);font:inherit;font-size:14px;line-height:1.58;padding:0;box-sizing:border-box}
.sw-qc-ta::placeholder{color:#6b7280}
.sw-qc-ft{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 12px 10px;border-top:1px solid rgba(15,23,42,.08)}
.sw-qc-ftl{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
.sw-qc-proj{display:inline-flex;align-items:center;gap:4px;max-width:170px;height:24px;padding:0 5px 0 8px;border-radius:999px;border:1px solid #93c5fd;background:#eff6ff;color:#1d4ed8;font-size:12px;font-weight:500;box-sizing:border-box}
.sw-qc-proj-txt{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-qc-proj-x{width:18px;height:18px;padding:0;border:none;border-radius:50%;background:transparent;color:#1d4ed8;font-size:13px;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex:none}
.sw-qc-proj-x:hover{background:rgba(37,99,235,.16)}
.sw-qc-ftr{display:inline-flex;align-items:center;gap:6px;margin-left:auto;flex:none}
.sw-qc-btn{height:30px;padding:0 11px;border-radius:7px;border:1px solid rgba(15,23,42,.15);background:rgba(255,255,255,.86);color:var(--sw-ink,#1e293b);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .12s,border-color .12s,color .12s,opacity .12s}
.sw-qc-btn:hover:not(:disabled){border-color:#93c5fd;background:#eff6ff;color:#1d4ed8}
.sw-qc-btn.is-pri{border-color:var(--sw-pri-bg,#2563eb);background:var(--sw-pri-bg,#2563eb);color:#ffffff;font-weight:600}
.sw-qc-btn.is-pri:hover:not(:disabled){border-color:var(--sw-pri-hov,#1d4ed8);background:var(--sw-pri-hov,#1d4ed8);color:#ffffff}
.sw-qc-btn:disabled{opacity:.48;cursor:not-allowed}
@media (max-width:600px){.sw-qc-mask{padding:8px 8px calc(10px + var(--sw-qc-kb,0px))}.sw-qc-mask.has-kb{padding-bottom:calc(6px + var(--sw-qc-kb,0px))}.sw-qc-sheet{border-radius:12px}.sw-qc-btn{height:32px;padding:0 10px;font-size:12.5px}}

[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-qc-sheet.is-color-paper{background:#ffffff;border-color:#ddd7ca}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-qc-sheet{box-shadow:0 18px 46px rgba(15,23,42,.26)}

[data-sw-theme="dark"] .sw-memo-asr-btn{background:#1b1b1f;border-color:#2c2c35;color:#c2c2cc}
[data-sw-theme="dark"] .sw-memo-asr-btn:hover{background:rgba(59,130,246,.22);border-color:rgba(96,165,250,.45);color:#93c5fd}
[data-sw-theme="dark"] .sw-memo-retrans-btn{background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.16);color:#ececf1}
[data-sw-theme="dark"] .sw-memo-retrans-btn:hover:not(:disabled){background:rgba(59,130,246,.22);border-color:rgba(96,165,250,.45);color:#93c5fd}
[data-sw-theme="dark"] .sw-voice-toast{background:#1c1c21;border-color:#32323c;color:#ececf1;box-shadow:0 16px 40px rgba(0,0,0,.5)}
[data-sw-theme="dark"] .sw-voice-toast-badge{background:rgba(59,130,246,.22);color:#93c5fd}
[data-sw-theme="dark"] .sw-voice-toast-x{color:#c2c2cc}
[data-sw-theme="dark"] .sw-voice-toast-x:hover{background:rgba(255,255,255,.10);color:#ffffff}
[data-sw-theme="dark"] .sw-voice-toast-txt{color:#ececf1}
[data-sw-theme="dark"] .sw-voice-toast-warn{background:rgba(245,158,11,.15);border-color:rgba(251,191,36,.32);color:#fde68a}
[data-sw-theme="dark"] .sw-voice-tbtn{background:#25252c;border-color:#353542;color:#ececf1}
[data-sw-theme="dark"] .sw-voice-tbtn:hover:not(:disabled){background:rgba(59,130,246,.22);border-color:rgba(96,165,250,.45);color:#93c5fd}
[data-sw-theme="dark"] .sw-voice-tbtn.is-cfg{background:rgba(245,158,11,.18);border-color:rgba(251,191,36,.35);color:#fde68a}
[data-sw-theme="dark"] .sw-asr-modal{background:#1c1c21;border-color:#32323c;color:#ececf1}
[data-sw-theme="dark"] .sw-asr-hd,[data-sw-theme="dark"] .sw-asr-ft{border-color:#2c2c35}
[data-sw-theme="dark"] .sw-asr-title,[data-sw-theme="dark"] .sw-asr-lbl{color:#f4f4f6}
[data-sw-theme="dark"] .sw-asr-x{color:#c2c2cc}
[data-sw-theme="dark"] .sw-asr-x:hover{background:rgba(255,255,255,.10);color:#ffffff}
[data-sw-theme="dark"] .sw-asr-ft{background:#17171b}
[data-sw-theme="dark"] .sw-asr-ft .sw-btn:not(.pri){background:#25252d;border-color:#383844;color:#ececf1}
[data-sw-theme="dark"] .sw-asr-ft .sw-btn:not(.pri):hover:not(:disabled){background:#2e2e38;border-color:#4b4b5a;color:#ffffff}
[data-sw-theme="dark"] .sw-asr-status{background:#23232a;border-color:#32323c;color:#c2c2cc}
[data-sw-theme="dark"] .sw-asr-status.is-ok{background:rgba(16,185,129,.16);border-color:rgba(52,211,153,.35);color:#6ee7b7}
[data-sw-theme="dark"] .sw-asr-in{background:#141418;border-color:#353542;color:#f4f4f6}
[data-sw-theme="dark"] .sw-asr-sync-opt{background:#23232a;border-color:#32323c}
[data-sw-theme="dark"] .sw-asr-sync-txt{color:#ececf1}
[data-sw-theme="dark"] .sw-asr-note{color:#a8a8b5}
[data-sw-theme="dark"] .sw-asr-warn{background:rgba(245,158,11,.15);border-color:rgba(251,191,36,.32);color:#fde68a}
[data-sw-theme="dark"] .sw-asr-err{background:rgba(239,68,68,.16);border-color:rgba(248,113,113,.36);color:#fca5a5}
[data-sw-theme="dark"] .sw-asr-mode{background:#23232a;border-color:#32323c;color:#ececf1}
[data-sw-theme="dark"] .sw-asr-mode:hover:not(:disabled){background:#292932;border-color:rgba(96,165,250,.5)}
[data-sw-theme="dark"] .sw-asr-mode.on{background:rgba(59,130,246,.18);border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.18)}
[data-sw-theme="dark"] .sw-asr-mode-name{color:#f4f4f6}
[data-sw-theme="dark"] .sw-asr-mode-tag{background:rgba(255,255,255,.10);color:#d4d4dc}
[data-sw-theme="dark"] .sw-asr-mode-tag.is-free{background:rgba(34,197,94,.20);color:#86efac}
[data-sw-theme="dark"] .sw-asr-mode-desc{color:#b8b8c4}
[data-sw-theme="dark"] .sw-asr-fold-btn{background:#23232a;border-color:#3a3a46;color:#d4d4dc}
[data-sw-theme="dark"] .sw-asr-fold-btn:hover{background:rgba(59,130,246,.16);border-color:rgba(96,165,250,.5);color:#93c5fd}
[data-sw-theme="dark"] .sw-asr-sec{background:#18181d;border-color:#2e2e38}
[data-sw-theme="dark"] .sw-qc-mask{background:rgba(0,0,0,.56)}
[data-sw-theme="dark"] .sw-qc-sheet{box-shadow:0 20px 52px rgba(0,0,0,.58)}
[data-sw-theme="dark"] .sw-qc-sheet.is-color-paper{background:#1b1c21;border-color:#32323c;border-left-color:#64748b;color:#ececf1}
[data-sw-theme="dark"] .sw-qc-sheet.is-color-butter{background:#222019;border-color:#3a3524;border-left-color:#bfa362;color:#f0ead8}
[data-sw-theme="dark"] .sw-qc-sheet.is-color-mint{background:#18221e;border-color:#263b33;border-left-color:#6ca38b;color:#e0f1e9}
[data-sw-theme="dark"] .sw-qc-sheet.is-color-sky{background:#18202b;border-color:#27364a;border-left-color:#7298c4;color:#e2ecf8}
[data-sw-theme="dark"] .sw-qc-sheet.is-color-peach{background:#251c1d;border-color:#402c2f;border-left-color:#c4847d;color:#f5e3e5}
[data-sw-theme="dark"] .sw-qc-hd,[data-sw-theme="dark"] .sw-qc-ft{border-color:rgba(255,255,255,.10)}
[data-sw-theme="dark"] .sw-qc-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-qc-rec-btn,[data-sw-theme="dark"] .sw-qc-cfg-btn{background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.16);color:#d4d4dc}
[data-sw-theme="dark"] .sw-qc-rec-btn:hover:not(:disabled),[data-sw-theme="dark"] .sw-qc-cfg-btn:hover:not(:disabled){background:rgba(59,130,246,.22);border-color:rgba(96,165,250,.45);color:#93c5fd}
[data-sw-theme="dark"] .sw-qc-x{color:#b8b8c4}
[data-sw-theme="dark"] .sw-qc-x:hover:not(:disabled){background:rgba(255,255,255,.10);color:#ffffff}
[data-sw-theme="dark"] .sw-qc-ta{color:#f4f4f6}
[data-sw-theme="dark"] .sw-qc-ta::placeholder{color:#a8a8b5}
[data-sw-theme="dark"] .sw-qc-proj{background:rgba(59,130,246,.22);border-color:rgba(96,165,250,.48);color:#93c5fd}
[data-sw-theme="dark"] .sw-qc-proj-x{color:#93c5fd}
[data-sw-theme="dark"] .sw-qc-proj-x:hover{background:rgba(96,165,250,.24)}
[data-sw-theme="dark"] .sw-qc-btn:not(.is-pri){background:#25252d;border-color:#383844;color:#ececf1}
[data-sw-theme="dark"] .sw-qc-btn:not(.is-pri):hover:not(:disabled){background:rgba(59,130,246,.22);border-color:rgba(96,165,250,.45);color:#93c5fd}
[data-sw-theme="dark"] .sw-qc-btn.is-pri{background:#2563eb;border-color:#2563eb;color:#ffffff}
[data-sw-theme="dark"] .sw-qc-btn.is-pri:hover:not(:disabled){background:#1d4ed8;border-color:#1d4ed8;color:#ffffff}
`

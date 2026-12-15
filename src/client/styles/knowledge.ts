/**
 * 全局知识库（Global Knowledge Base）专属样式表：
 * 严格遵循全仓设计规范（与全局预览/单节点正文编辑共用 .sw-edseg 浏览|编辑双态、.sw-ed-ribbon 与 .sw-be-sheets / .sw-be-sheet A4 纸面，
 * 与节点管理共用 .sw-nlm-row / .sw-nlm-tagcats / .sw-nlm-azrail，所有字号 >= 12px，全面适配亮暗色主题变量）。
 */
export const KNOWLEDGE_CSS = `
.sw-kb-headacts{display:flex;align-items:center;gap:8px;flex:none}
.sw-kb-headtools{display:inline-flex;align-items:center;gap:8px;flex:none}
.sw-kb-sheet .sw-nlm-body{min-height:560px}
.sw-kb-sheet .sw-nlm-edit{display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden;background:var(--sw-bg,#f8fafc)}
.sw-kb-sheet .sw-edwork{flex:1 1 auto;min-height:0;overflow:auto}
.sw-kb-sheet .sw-edpane-prev.is-paper-canvas{border:none;border-radius:0}

.sw-kb-row-badge{display:inline-flex;align-items:center;gap:3px;height:20px;padding:0 7px;border-radius:999px;font-size:12px;font-weight:600;white-space:nowrap;flex:none}
.sw-kb-row-badge.is-proj{background:#dcfce7;color:#166534;border:1px solid #86efac}
.sw-kb-row-badge.is-chap{background:#f3e8ff;color:#6b21a8;border:1px solid #d8b4fe}
.sw-kb-row-badge.is-unit{background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe}
.sw-kb-row-badge.is-rev{background:#fef3c7;color:#b45309;border:1px solid #fcd34d}

.sw-kb-proj-toggle{display:inline-flex;align-items:center;gap:5px;height:30px;padding:0 11px;border-radius:7px;font-size:12.5px;font-weight:600;cursor:pointer;border:1px solid var(--sw-line,#cbd5e1);background:var(--sw-card,#fff);color:var(--sw-ink,#0f172a);white-space:nowrap;transition:all .14s}
.sw-kb-proj-toggle:hover{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8}
.sw-kb-proj-toggle.is-on{background:#dcfce7;border-color:#86efac;color:#166534}
.sw-kb-proj-toggle.is-on:hover{background:#bbf7d0;border-color:#4ade80}

.sw-kb-tagdrawer{display:flex;flex-direction:column;gap:6px;padding:8px 18px 10px;background:var(--sw-card,#fff);border-bottom:1px solid var(--sw-line,#e2e8f0);flex:none}
.sw-kb-quicktags{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--sw-mut,#64748b)}
.sw-kb-qtag{display:inline-flex;align-items:center;gap:2px;height:24px;padding:0 4px 0 9px;border-radius:999px;font-size:12px;border:1px dashed var(--sw-line,#cbd5e1);background:var(--sw-bg,#f8fafc);color:var(--sw-ink2,#475569);cursor:pointer;transition:all .12s}
.sw-kb-qtag.is-btn{padding:0 9px}
.sw-kb-qtag:hover,.sw-kb-qtag.on{border-style:solid;border-color:#93c5fd;background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-kb-qtag-main{display:inline-flex;align-items:center;height:100%;padding:0 2px 0 0;border:none;background:transparent;color:inherit;font:inherit;cursor:pointer}
.sw-kb-qtag-x{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;padding:0;border:none;border-radius:999px;background:transparent;color:var(--sw-mut,#64748b);font-size:12px;line-height:1;cursor:pointer;transition:background .12s,color .12s}
.sw-kb-qtag-x:hover{background:rgba(220,38,38,.12);color:#b91c1c}
.sw-kb-preset-badge{display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:999px;font-size:12px;font-weight:600;background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;white-space:nowrap}

.sw-kb-onboard{max-width:760px;margin:28px auto;padding:24px 28px;border-radius:12px;background:var(--sw-card,#fff);border:1px solid var(--sw-line,#e2e8f0);box-shadow:0 2px 8px rgba(15,23,42,.04);display:flex;flex-direction:column;gap:18px}
.sw-kb-onboard-hd{display:flex;flex-direction:column;gap:4px}
.sw-kb-onboard-t{font-size:16px;font-weight:700;color:var(--sw-ink,#0f172a)}
.sw-kb-onboard-sub{font-size:13px;color:var(--sw-mut,#64748b);line-height:1.6}
.sw-kb-onboard-sec{display:flex;flex-direction:column;gap:8px}
.sw-kb-onboard-sect{font-size:13px;font-weight:700;color:var(--sw-ink2,#334155)}
.sw-kb-onboard-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px}
.sw-kb-onboard-card{padding:11px 13px;border-radius:9px;border:1px solid var(--sw-line,#e2e8f0);background:var(--sw-bg,#f8fafc);display:flex;flex-direction:column;gap:4px;font-size:12.5px;color:var(--sw-mut,#64748b);line-height:1.55}
.sw-kb-onboard-card b{font-size:13px;color:var(--sw-ink,#0f172a)}
.sw-kb-onboard-acts{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding-top:4px}

.sw-kb-rev-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 9px;border-radius:999px;font-size:12px;font-weight:600;background:#fef3c7;color:#b45309;border:1px solid #fcd34d;cursor:pointer;white-space:nowrap}
.sw-kb-rev-pill:hover{background:#fde68a}
.sw-kb-unit-list{display:flex;flex-direction:column;gap:6px;margin-top:8px}
.sw-kb-ref-row{display:flex;align-items:center;gap:8px;padding:7px 10px;border:1px solid var(--sw-line,#e2e8f0);border-radius:7px;background:var(--sw-bg,#f8fafc);font-size:13px;flex-wrap:wrap}
.sw-kb-ref-row.is-revised{border-color:#fcd34d;background:#fffbeb}
.sw-kb-ref-row.is-inherited{border-style:dashed;background:var(--sw-card,#fff)}
.sw-kb-ref-title{font-weight:600;color:var(--sw-ink,#0f172a);flex:1 1 160px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-kb-inherit-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:12px;background:#f3e8ff;color:#6b21a8;border:1px solid #d8b4fe;white-space:nowrap}
.sw-scn-kb-topbtn{display:inline-flex;align-items:center;gap:5px}
.sw-scn-kb-topbtn.on{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-scn-kb-topcnt{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:999px;background:#2563eb;color:#fff;font-size:12px;font-weight:700;line-height:1}
.sw-scn-kb-badge{display:inline-flex;align-items:center;height:18px;padding:0 5px;border-radius:999px;font-size:12px;font-weight:600;background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;white-space:nowrap;flex:none}
.sw-scn-kb-body{display:flex;flex-direction:column;gap:8px}
.sw-scn-kb-chips{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-scn-kb-chip{display:inline-flex;align-items:center;gap:4px;max-width:100%;padding:3px 6px 3px 10px;border-radius:999px;font-size:12.5px;background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe}
.sw-scn-kb-chip.is-missing{background:#fef2f2;color:#b91c1c;border-color:#fecaca}
.sw-scn-kb-chip-t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:260px}
.sw-scn-kb-chip-x{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;padding:0;border:none;border-radius:999px;background:transparent;color:inherit;font-size:12px;cursor:pointer}
.sw-scn-kb-chip-x:hover{background:rgba(220,38,38,.14);color:#b91c1c}
.sw-scn-kb-inh{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-top:6px;border-top:1px dashed var(--sw-line,#e2e8f0);font-size:12px;color:var(--sw-mut,#64748b)}
.sw-scn-kb-inh-lbl{font-weight:600;color:var(--sw-ink2,#475569)}
.sw-kb-chap-pop{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:6px 18px;background:var(--sw-bg,#f8fafc);border-bottom:1px solid var(--sw-line,#e2e8f0);font-size:12px;color:var(--sw-mut,#64748b)}

.sw-kb-pickcard{display:flex;flex-direction:column;gap:5px;padding:10px 12px;border:1px solid var(--sw-line,#e2e8f0);border-radius:8px;background:var(--sw-card,#fff);cursor:pointer;transition:border-color .14s,background .14s}
.sw-kb-pickcard:hover{border-color:#93c5fd}
.sw-kb-pickcard.on{border-color:#2563eb;background:rgba(37,99,235,.04)}
.sw-kb-pickcard-h{display:flex;align-items:center;gap:7px;font-size:13.5px;font-weight:600;color:var(--sw-ink,#0f172a)}
.sw-kb-pickcard-sum{font-size:12px;color:var(--sw-mut,#64748b);line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.sw-kb-pickcard-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--sw-mut,#64748b)}

.sw-kb-diff-sheet .sw-sheet{width:min(960px,95vw);max-height:88vh}
.sw-kb-diff-wrap{display:flex;flex-direction:column;gap:10px;padding:14px 16px;overflow:auto;max-height:68vh}
.sw-kb-diff-hunk{border:1px solid var(--sw-line,#e2e8f0);border-radius:8px;overflow:hidden;font-size:12.5px;font-family:var(--sw-font-mono)}
.sw-kb-diff-hh{padding:5px 10px;background:var(--sw-bg,#f1f5f9);color:var(--sw-mut,#64748b);font-size:12px;border-bottom:1px solid var(--sw-line,#e2e8f0)}
.sw-kb-diff-ln{padding:3px 10px;white-space:pre-wrap;word-break:break-word;line-height:1.55}
.sw-kb-diff-ln.add{background:rgba(22,163,74,.11);color:#15803d}
.sw-kb-diff-ln.del{background:rgba(220,38,38,.10);color:#b91c1c;text-decoration:line-through}
.sw-kb-diff-ln.ctx{color:var(--sw-ink2,#475569)}

.sw-kb-ins-sheet .sw-sheet{width:min(1080px,95vw);max-height:88vh}
.sw-kb-ins-grid{display:grid;grid-template-columns:280px minmax(0,1fr);min-height:480px;max-height:72vh;overflow:hidden}
.sw-kb-ins-left{border-right:1px solid var(--sw-line,#e2e8f0);display:flex;flex-direction:column;min-height:0;background:var(--sw-bg,#f8fafc)}
.sw-kb-ins-list{flex:1 1 auto;overflow:auto;padding:6px;display:flex;flex-direction:column;gap:3px}
.sw-kb-ins-right{display:flex;flex-direction:column;min-width:0;min-height:0;overflow:auto;padding:14px 18px;gap:12px;background:var(--sw-bg,#f8fafc)}
.sw-kb-sec-pills{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-kb-sec-pill{height:26px;padding:0 10px;border-radius:999px;font-size:12px;border:1px solid var(--sw-line,#cbd5e1);background:var(--sw-card,#fff);color:var(--sw-ink2,#334155);cursor:pointer}
.sw-kb-sec-pill.on{border-color:#2563eb;background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-kb-ins-prev{padding:18px 24px;border:1px solid var(--sw-line,#e2e8f0);border-radius:10px;background:var(--sw-card,#fff);max-height:280px;overflow:auto}
.sw-kb-snippet-box{width:100%;min-height:150px;padding:10px 12px;border:1px solid var(--sw-line,#cbd5e1);border-radius:8px;background:var(--sw-card,#fff);color:var(--sw-ink,#0f172a);font-size:13.5px;line-height:1.65;resize:vertical;box-sizing:border-box}
.sw-kb-ai-box{display:flex;flex-direction:column;gap:8px;padding:12px 14px;border-radius:9px;border:1px solid #bfdbfe;background:#f8fbff}

.sw-h1-kb-dot{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;margin-left:4px;border-radius:999px;background:#f59e0b;color:#fff;font-size:12px;font-weight:700;line-height:1}

.sw-dark .sw-kb-row-badge.is-proj,.sw-dark .sw-kb-proj-toggle.is-on{background:rgba(22,163,74,.22);border-color:rgba(74,222,128,.45);color:#86efac}
.sw-dark .sw-kb-row-badge.is-chap,.sw-dark .sw-kb-inherit-pill{background:rgba(147,51,234,.22);border-color:rgba(192,132,252,.45);color:#e9d5ff}
.sw-dark .sw-kb-row-badge.is-unit,.sw-dark .sw-kb-preset-badge,.sw-dark .sw-scn-kb-badge,.sw-dark .sw-scn-kb-chip,.sw-dark .sw-scn-kb-topbtn.on{background:rgba(37,99,235,.22);border-color:rgba(96,165,250,.4);color:#93c5fd}
.sw-dark .sw-kb-row-badge.is-rev,.sw-dark .sw-kb-rev-pill{background:rgba(245,158,11,.18);border-color:rgba(245,158,11,.45);color:#fcd34d}
.sw-dark .sw-kb-ai-box{background:rgba(30,58,138,.22);border-color:rgba(96,165,250,.35);color:#dbeafe}
.sw-dark .sw-kb-qtag.on,.sw-dark .sw-kb-sec-pill.on{background:rgba(37,99,235,.24);color:#93c5fd;border-color:#3b82f6}
.sw-dark .sw-kb-qtag-x:hover,.sw-dark .sw-scn-kb-chip-x:hover{background:rgba(239,68,68,.24);color:#fca5a5}
.sw-dark .sw-kb-diff-ln.add{background:rgba(34,197,94,.18);color:#86efac}
.sw-dark .sw-kb-diff-ln.del{background:rgba(239,68,68,.18);color:#fca5a5}

[data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-kb-sheet){padding:0;background:var(--sw-bg,#ffffff);align-items:stretch;justify-content:stretch}
[data-sw-im-dock="1"] .sw-kb-sheet,
[data-sw-im-dock="1"] .sw-kb-sheet.is-fullscreen{width:100%;max-width:100%;height:100%;max-height:100%;border-radius:0;border:none;box-shadow:none}
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-kb-sheet){background:#141416;backdrop-filter:none}

@media (max-width:860px){
  .sw-kb-ins-grid{grid-template-columns:1fr}
}
@media (max-width:768px){
  .sw-sheet.sw-kb-sheet>.sw-sheet-h{flex-wrap:wrap;align-items:center;gap:6px;padding:calc(8px + env(safe-area-inset-top, 0px)) 12px 8px}
  .sw-sheet.sw-kb-sheet>.sw-sheet-h>.sw-sheet-t{order:1;flex:0 0 auto;white-space:nowrap;font-size:15.5px;line-height:1.35}
  .sw-sheet.sw-kb-sheet>.sw-sheet-h>.sw-grow{display:none}
  .sw-sheet.sw-kb-sheet>.sw-sheet-h>.sw-kb-headacts{display:contents}
  .sw-sheet.sw-kb-sheet>.sw-sheet-h .sw-info-help{order:2;flex:none;margin-left:auto}
  .sw-sheet.sw-kb-sheet>.sw-sheet-h>.sw-x{order:3;flex:none}
  .sw-sheet.sw-kb-sheet>.sw-sheet-h>.sw-sheet-s,.sw-sheet.sw-kb-sheet>.sw-sheet-h>.sw-sheet-sub{order:4;flex:1 0 100%;width:100%;margin:0;font-size:12px;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sw-sheet.sw-kb-sheet>.sw-sheet-h .sw-kb-headtools{order:5;flex:1 0 100%;width:100%;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding-top:2px;box-sizing:border-box}
  .sw-kb-headtools>.sw-btn{width:100%;min-width:0;height:34px;min-height:34px;padding:0 10px;justify-content:center;font-size:13px;white-space:nowrap}
  .sw-kb-sheet .sw-nlm-body{min-height:0}
  .sw-kb-sheet .sw-edwork{padding-bottom:calc(84px + env(safe-area-inset-bottom, 0px))}
  .sw-kb-sheet .sw-kb-onboard{margin:12px;padding:14px}
  .sw-kb-sheet .sw-nlm-sticky{height:auto;min-height:44px;flex-wrap:wrap;gap:6px 8px;padding:8px 12px}
  .sw-kb-sheet .sw-nlm-sticky-l{flex:1 0 100%;width:100%}
  .sw-kb-sheet .sw-kb-tagdrawer{padding:8px 12px}
  .sw-kb-sheet .sw-kb-chap-pop{padding:6px 12px}
}
`

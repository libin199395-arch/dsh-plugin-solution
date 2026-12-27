/**
 * 全局知识库（Global Knowledge Base）专属样式表：
 * 严格遵循全仓设计规范（与全局预览/单节点正文编辑共用 .sw-edseg 浏览|编辑双态、.sw-ed-ribbon 与 .sw-be-sheets / .sw-be-sheet A4 纸面，
 * 与节点管理共用 .sw-nlm-row / .sw-nlm-tagcats / .sw-nlm-azrail，所有字号 >= 12px，全面适配亮暗色主题变量）。
 */
export const KNOWLEDGE_CSS = `
.sw-kb-headacts{display:flex;align-items:center;gap:8px;flex:none}
.sw-kb-headtools{display:inline-flex;align-items:center;gap:8px;flex:none}
.sw-kb-sheet .sw-nlm-body{min-height:560px}
.sw-kb-ltop{display:flex;flex-direction:column;gap:8px;padding:10px 10px 8px;border-bottom:1px solid var(--sw-hairline,var(--sw-line,#e5e7eb));background:var(--sw-card,#fff);flex:none;box-sizing:border-box}
.sw-kb-lsearch{display:flex;align-items:center;gap:6px;min-width:0}
.sw-kb-ltags{display:flex;align-items:center;gap:5px;flex-wrap:wrap;max-height:72px;overflow-y:auto;scrollbar-width:thin;min-width:0}
.sw-kb-ltags .sw-nlm-tagcat.is-proj.on{border-color:#86efac;background:#dcfce7;color:#166534}
.sw-kb-ltags .sw-nlm-tagcat.is-proj.on .sw-nlm-tagcat-c{color:#15803d}
.sw-kb-lmode{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0}
.sw-kb-lmode-cnt{font-size:12px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-kb-lmode .sw-nlm-vseg{height:26px;box-sizing:border-box}
.sw-kb-lmode .sw-nlm-vseg button{height:100%;padding:0 8px;display:inline-flex;align-items:center;justify-content:center;font-size:12px}
.sw-kb-sheet .sw-nlm-edit{display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden;background:var(--sw-pane-main)}
.sw-kb-sheet .sw-edwork{flex:1 1 auto;min-height:0;overflow:auto}
.sw-kb-sheet .sw-edpane-prev.is-paper-canvas{border:none;border-radius:0}

/* 编辑态格式丝带：清零 preview.ts 负边距，防止在 padding:0 的知识库右栏被吸顶栏切半或裁切左右边缘 */
.sw-kb-sheet .sw-ed-ribbon{margin:0;padding:0 14px;height:40px;min-height:40px;box-sizing:border-box}
.sw-kb-sheet .sw-ed-ribbon .sw-ribbon-scroll-wrap{--sw-hscroll-bg:#f8fafc}
.sw-kb-sheet .sw-ed-ribbon .sw-ribbon-fixed-r{display:inline-flex;align-items:center;gap:6px;flex:none;white-space:nowrap}

/* 详情吸顶栏：紧凑贴合左栏 48px 基准高度、清晰标题与只读标签胶囊、副行元数据与 28px 等高操作组 */
.sw-kb-sheet .sw-nlm-sticky{height:auto;min-height:46px;padding:5px 16px;gap:6px 12px;align-items:center;flex-wrap:wrap;box-sizing:border-box}
.sw-kb-sheet .sw-nlm-sticky-l{gap:1px;flex:1 1 260px;min-width:0}
.sw-kb-sheet .sw-nlm-sticky-top{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.sw-kb-sheet .sw-nlm-title-btn{font-size:15px;font-weight:700;line-height:1.25;color:var(--sw-ink,#0f172a);padding:1px 6px;margin-left:-6px;border:1px solid transparent;border-radius:6px;max-width:min(460px,100%);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;transition:background .14s,border-color .14s}
.sw-kb-sheet .sw-nlm-title-btn:hover{background:var(--sw-soft,#f1f5f9);border-color:var(--sw-line,#cbd5e1)}
.sw-kb-sheet .sw-nlm-tag{height:20px;padding:0 7px;font-size:12px;font-weight:500;line-height:1;box-sizing:border-box}
.sw-kb-sheet .sw-nlm-belong{height:20px;padding:0 6px;font-size:12px;line-height:1;box-sizing:border-box}
.sw-kb-sheet .sw-nlm-tag.sw-kb-tag-pill:hover{background:#dbeafe;border-color:#93c5fd;color:#1e40af}
.sw-kb-sheet .sw-nlm-belong.sw-kb-tag-pill:hover{background:#e2e8f0;border-color:#cbd5e1;color:#334155}

.sw-kb-sheet .sw-kb-meta-row{display:flex;align-items:center;gap:4px 8px;flex-wrap:wrap;font-size:12px;line-height:1.3;color:var(--sw-mut,#64748b);white-space:normal;overflow:visible}
.sw-kb-meta-prov{color:inherit;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-kb-meta-sep{color:#cbd5e1;user-select:none;flex:none}
.sw-kb-meta-chap{color:#6b21a8;font-weight:500}
.sw-kb-meta-unit{color:#1d4ed8;font-weight:500}

.sw-kb-det-acts{display:inline-flex;align-items:center;justify-content:flex-start;gap:6px;flex:none;flex-wrap:wrap}
.sw-kb-det-acts>.sw-edseg,
.sw-kb-det-acts>.sw-btn,
.sw-kb-det-acts>.sw-mini,
.sw-kb-det-acts>.sw-kb-proj-toggle,
.sw-kb-det-acts>.sw-kb-rev-pill,
.sw-kb-det-acts>.sw-kb-del-btn,
.sw-kb-det-acts>.sw-inline-confirm{height:28px;min-height:28px;box-sizing:border-box;line-height:1}
.sw-kb-det-acts>.sw-edseg{display:inline-flex;align-items:center;padding:2px}
.sw-kb-det-acts>.sw-edseg>.sw-edseg-b{height:100%;padding:0 10px;line-height:1}
.sw-kb-det-acts>.sw-btn{padding:0 10px;font-size:12.5px}
.sw-kb-det-acts>.sw-mini{padding:0 9px;font-size:12.5px}
.sw-kb-det-acts>.sw-kb-rev-pill{padding:0 9px;font-size:12px}
.sw-kb-sheet .sw-kb-del-btn{border-color:#fecaca;background:#fff;color:#dc2626;font-weight:500;transition:background .14s,border-color .14s,color .14s}
.sw-kb-sheet .sw-kb-del-btn:hover:not(:disabled){background:#fef2f2;border-color:#f87171;color:#b91c1c}
.sw-kb-sheet .sw-mini.danger{background:var(--sw-danger-bg,#dc2626);border-color:var(--sw-danger-bg,#dc2626);color:#fff;font-weight:600}
.sw-kb-sheet .sw-mini.danger:hover:not(:disabled){background:var(--sw-danger-hov,#b91c1c);border-color:var(--sw-danger-hov,#b91c1c);color:#fff}
.sw-kb-sheet .sw-mini.danger:disabled,.sw-kb-sheet .sw-mini.danger:disabled:hover{background:var(--sw-danger-bg,#dc2626);border-color:var(--sw-danger-bg,#dc2626);color:#fff;opacity:.45;cursor:not-allowed}

.sw-kb-row-badge{display:inline-flex;align-items:center;gap:3px;height:20px;padding:0 7px;border-radius:999px;font-size:12px;font-weight:600;white-space:nowrap;flex:none}
.sw-kb-row-badge.is-proj{background:#dcfce7;color:#166534;border:1px solid #86efac}
.sw-kb-row-badge.is-chap{background:#f3e8ff;color:#6b21a8;border:1px solid #d8b4fe}
.sw-kb-row-badge.is-unit{background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe}
.sw-kb-row-badge.is-rev{background:#fef3c7;color:#b45309;border:1px solid #fcd34d}

.sw-kb-proj-toggle{display:inline-flex;align-items:center;gap:5px;height:30px;padding:0 11px;border-radius:7px;font-size:12.5px;font-weight:600;cursor:pointer;border:1px solid var(--sw-line,#cbd5e1);background:var(--sw-card,#fff);color:var(--sw-ink,#0f172a);white-space:nowrap;transition:all .14s}
.sw-kb-proj-toggle:hover{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8}
.sw-kb-proj-toggle.is-on{background:#dcfce7;border-color:#86efac;color:#166534}
.sw-kb-proj-toggle.is-on:hover{background:#bbf7d0;border-color:#4ade80}

.sw-kb-tmgr-body{padding:14px 18px;display:flex;flex-direction:column;gap:14px;max-height:68vh;overflow:auto;box-sizing:border-box}
.sw-kb-tmgr-sec{display:flex;flex-direction:column;gap:8px}
.sw-kb-tmgr-sec.is-current{padding:10px 12px;border-radius:10px;border:1px solid var(--sw-line,#e2e8f0);background:var(--sw-bg,#f8fafc)}
.sw-kb-tmgr-sech{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.sw-kb-tmgr-sect{font-size:13px;font-weight:700;color:var(--sw-ink,#0f172a);white-space:nowrap}
.sw-kb-tmgr-cur{display:inline-flex;align-items:center;max-width:240px;height:22px;padding:0 8px;border-radius:6px;background:var(--sw-card,#fff);border:1px solid var(--sw-line,#e2e8f0);font-size:12px;font-weight:600;color:var(--sw-ink2,#334155);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-kb-tmgr-hint{font-size:12px;color:var(--sw-mut,#64748b);white-space:nowrap}
.sw-kb-tmgr-add{display:flex;align-items:center;gap:8px;padding-bottom:8px;border-bottom:1px solid var(--sw-line,#e2e8f0)}
.sw-kb-tmgr-add>.sw-input{flex:1 1 auto;min-width:0}
.sw-kb-tmgr-add>.sw-btn{flex:none;white-space:nowrap}
.sw-kb-tmgr-list{display:flex;flex-direction:column;gap:6px}
.sw-kb-tmgr-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border:1px solid var(--sw-line,#e2e8f0);border-radius:8px;background:var(--sw-card,#fff);box-sizing:border-box;min-width:0}
.sw-kb-tmgr-list>.sw-nlm-tmgr-row+.sw-nlm-tmgr-row{margin-top:0}
.sw-kb-tmgr-info{display:flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0}
.sw-kb-tmgr-name{font-size:13.5px;font-weight:600;color:var(--sw-ink,#0f172a);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.sw-kb-tmgr-cnt{font-size:12px;color:var(--sw-mut,#64748b);white-space:nowrap;flex:none;margin-left:auto;font-variant-numeric:tabular-nums}
.sw-kb-tmgr-rin{flex:1 1 auto;min-width:0;height:28px;font-size:12.5px}
.sw-kb-tmgr-ask{font-size:12.5px;font-weight:600;color:#b91c1c;line-height:1.45;word-break:break-word}
.sw-kb-tmgr-acts{display:inline-flex;align-items:center;justify-content:flex-end;gap:6px;flex:none}
.sw-kb-tmgr-acts>.sw-mini{height:28px;min-height:28px;padding:0 9px;font-size:12px;line-height:1;box-sizing:border-box;white-space:nowrap}
.sw-kb-tmgr-del{border-color:#fecaca;background:var(--sw-card,#fff);color:#dc2626;font-weight:500}
.sw-kb-tmgr-del:hover:not(:disabled){background:#fef2f2;border-color:#f87171;color:#b91c1c}
.sw-kb-tmgr-acts>.sw-mini.danger{background:var(--sw-danger-bg,#dc2626);border-color:var(--sw-danger-bg,#dc2626);color:#fff;font-weight:600}
.sw-kb-tmgr-acts>.sw-mini.danger:hover:not(:disabled){background:var(--sw-danger-hov,#b91c1c);border-color:var(--sw-danger-hov,#b91c1c);color:#fff}
.sw-kb-quicktags{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--sw-mut,#64748b)}
.sw-kb-qtag{display:inline-flex;align-items:center;gap:2px;height:24px;padding:0 4px 0 9px;border-radius:999px;font-size:12px;border:1px dashed var(--sw-line,#cbd5e1);background:var(--sw-bg,#f8fafc);color:var(--sw-ink2,#475569);cursor:pointer;transition:all .12s}
.sw-kb-qtag.is-btn{padding:0 9px}
.sw-kb-qtag:hover,.sw-kb-qtag.on{border-style:solid;border-color:#93c5fd;background:#eff6ff;color:#1d4ed8;font-weight:600}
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
.sw-kb-ref-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 12px;border:1px solid var(--sw-line,#e2e8f0);border-radius:8px;background:var(--sw-bg,#f8fafc);font-size:13px;flex-wrap:wrap}
.sw-kb-ref-row.is-revised{border-color:#fcd34d;background:#fffbeb}
.sw-kb-ref-row.is-inherited{border-style:dashed;background:var(--sw-card,#fff)}
.sw-kb-ref-main{display:flex;align-items:center;gap:8px;flex:1 1 220px;min-width:0;flex-wrap:wrap}
.sw-kb-ref-title{flex:0 1 auto;max-width:100%;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;color:var(--sw-ink,#0f172a)}
.sw-kb-ref-meta{font-size:12px;color:var(--sw-mut,#64748b);white-space:nowrap;flex:none}
.sw-kb-ref-acts{display:inline-flex;align-items:center;gap:6px;flex:none;margin-left:auto}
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

.sw-kb-pickcard{display:flex;flex-direction:column;gap:5px;padding:10px 12px;border:1px solid var(--sw-line,#e2e8f0);border-radius:8px;background:var(--sw-card,#fff);cursor:pointer;transition:border-color .14s,background .14s}
.sw-kb-pickcard:hover{border-color:#93c5fd}
.sw-kb-pickcard.on{border-color:#2563eb;background:rgba(37,99,235,.04)}
.sw-kb-pickcard-h{display:flex;align-items:center;gap:7px;font-size:13.5px;font-weight:600;color:var(--sw-ink,#0f172a)}
.sw-kb-pickcard-sum{font-size:12px;color:var(--sw-mut,#64748b);line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.sw-kb-pickcard-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--sw-mut,#64748b)}

.sw-sheet.sw-kb-diff-sheet{width:min(960px,95vw);max-height:88vh}
.sw-kb-diff-wrap{display:flex;flex-direction:column;gap:10px;padding:14px 16px;overflow:auto;max-height:68vh}
.sw-kb-diff-hunk{border:1px solid var(--sw-line,#e2e8f0);border-radius:8px;overflow:hidden;font-size:12.5px;font-family:var(--sw-font-mono)}
.sw-kb-diff-hh{padding:5px 10px;background:var(--sw-bg,#f1f5f9);color:var(--sw-mut,#64748b);font-size:12px;border-bottom:1px solid var(--sw-line,#e2e8f0)}
.sw-kb-diff-ln{padding:3px 10px;white-space:pre-wrap;word-break:break-word;line-height:1.55}
.sw-kb-diff-ln.add{background:rgba(22,163,74,.11);color:#15803d}
.sw-kb-diff-ln.del{background:rgba(220,38,38,.10);color:#b91c1c;text-decoration:line-through}
.sw-kb-diff-ln.ctx{color:var(--sw-ink2,#475569)}

.sw-sheet.sw-kb-ins-sheet{width:min(1080px,95vw);max-height:88vh}
.sw-sheet.sw-kb-ins-sheet>.sw-sheet-b{display:flex;flex-direction:column;min-height:0;padding:0;overflow:hidden}
.sw-kb-ins-grid{display:grid;grid-template-columns:280px minmax(0,1fr);min-height:480px;max-height:72vh;overflow:hidden}
.sw-kb-ins-left{border-right:1px solid var(--sw-line,#e2e8f0);display:flex;flex-direction:column;min-height:0;background:var(--sw-bg,#f8fafc)}
.sw-kb-ins-list{flex:1 1 auto;overflow:auto;padding:6px;display:flex;flex-direction:column;gap:3px}
.sw-kb-ins-right{display:flex;flex-direction:column;min-width:0;min-height:0;overflow:auto;padding:14px 18px;gap:12px;background:var(--sw-bg,#f8fafc)}
.sw-kb-sec-pills{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-kb-sec-pill{height:26px;padding:0 10px;border-radius:999px;font-size:12px;border:1px solid var(--sw-line,#cbd5e1);background:var(--sw-card,#fff);color:var(--sw-ink2,#334155);cursor:pointer}
.sw-kb-sec-pill.on{border-color:#2563eb;background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-kb-ins-prev{padding:18px 24px;border:1px solid var(--sw-line,#e2e8f0);border-radius:10px;background:var(--sw-card,#fff);max-height:280px;overflow:auto}
.sw-kb-rep-prev{flex:1 1 auto;min-height:240px;max-height:none}
.sw-kb-rep-target{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:9px;border:1px solid var(--sw-line,#e2e8f0);background:var(--sw-card,#fff);flex:none}
.sw-kb-rep-target-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.sw-kb-rep-target-lbl{font-size:12.5px;font-weight:600;color:var(--sw-ink2,#334155);white-space:nowrap;flex:none}
.sw-kb-rep-target-name{font-size:13.5px;font-weight:700;color:var(--sw-ink,#0f172a);flex:1 1 180px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-kb-rep-select{flex:1 1 220px;min-width:0;height:32px;font-size:13px}
.sw-kb-rep-warn{font-size:12px;line-height:1.45;color:#b45309;background:#fffbeb;border:1px solid #fde68a;border-radius:7px;padding:5px 9px}
.sw-kb-rep-warn.is-danger{color:#b91c1c;background:#fef2f2;border-color:#fecaca}
.sw-kb-rep-empty{padding:12px 14px;border-radius:9px;border:1px dashed var(--sw-line,#cbd5e1);background:var(--sw-card,#fff);font-size:13px;color:var(--sw-mut,#64748b);line-height:1.5}
.sw-kb-rep-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;flex:none}
.sw-kb-rep-meta-t{font-size:12.5px;font-weight:600;color:var(--sw-ink2,#334155)}
.sw-kb-adapt-toggle{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:500;color:var(--sw-ink2,#334155);cursor:pointer;user-select:none;white-space:nowrap}
.sw-kb-adapt-toggle>input{margin:0;width:14px;height:14px;accent-color:#2563eb;cursor:pointer}
.sw-kb-snippet-box{width:100%;min-height:150px;padding:10px 12px;border:1px solid var(--sw-line,#cbd5e1);border-radius:8px;background:var(--sw-card,#fff);color:var(--sw-ink,#0f172a);font-size:13.5px;line-height:1.65;resize:vertical;box-sizing:border-box}
.sw-kb-ai-box{display:flex;flex-direction:column;gap:8px;padding:12px 14px;border-radius:9px;border:1px solid #bfdbfe;background:#f8fbff}

.sw-h1-kb-dot{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;margin-left:4px;border-radius:999px;background:#f59e0b;color:#fff;font-size:12px;font-weight:700;line-height:1}

[data-sw-theme="dark"] .sw-kb-row-badge.is-proj,[data-sw-theme="dark"] .sw-kb-proj-toggle.is-on,
.sw-dark .sw-kb-row-badge.is-proj,.sw-dark .sw-kb-proj-toggle.is-on{background:rgba(22,163,74,.22);border-color:transparent;color:#86efac}
[data-sw-theme="dark"] .sw-kb-row-badge.is-chap,[data-sw-theme="dark"] .sw-kb-inherit-pill,
.sw-dark .sw-kb-row-badge.is-chap,.sw-dark .sw-kb-inherit-pill{background:rgba(147,51,234,.22);border-color:transparent;color:#e9d5ff}
[data-sw-theme="dark"] .sw-kb-row-badge.is-unit,[data-sw-theme="dark"] .sw-kb-preset-badge,[data-sw-theme="dark"] .sw-scn-kb-badge,[data-sw-theme="dark"] .sw-scn-kb-chip,[data-sw-theme="dark"] .sw-scn-kb-topbtn.on,
.sw-dark .sw-kb-row-badge.is-unit,.sw-dark .sw-kb-preset-badge,.sw-dark .sw-scn-kb-badge,.sw-dark .sw-scn-kb-chip,.sw-dark .sw-scn-kb-topbtn.on{background:rgba(37,99,235,.22);border-color:transparent;color:#93c5fd}
[data-sw-theme="dark"] .sw-kb-row-badge.is-rev,[data-sw-theme="dark"] .sw-kb-rev-pill,
.sw-dark .sw-kb-row-badge.is-rev,.sw-dark .sw-kb-rev-pill{background:rgba(245,158,11,.18);border-color:transparent;color:#fcd34d}
[data-sw-theme="dark"] .sw-kb-ai-box,
.sw-dark .sw-kb-ai-box{background:rgba(30,58,138,.22);border-color:rgba(96,165,250,.32);color:#dbeafe}
[data-sw-theme="dark"] .sw-kb-qtag.on,[data-sw-theme="dark"] .sw-kb-sec-pill.on,
.sw-dark .sw-kb-qtag.on,.sw-dark .sw-kb-sec-pill.on{background:rgba(37,99,235,.24);color:#93c5fd;border-color:transparent}
[data-sw-theme="dark"] .sw-scn-kb-chip-x:hover,.sw-dark .sw-scn-kb-chip-x:hover{background:rgba(239,68,68,.24);color:#fca5a5}
[data-sw-theme="dark"] .sw-kb-diff-ln.add,
.sw-dark .sw-kb-diff-ln.add{background:rgba(34,197,94,.18);color:#86efac}
[data-sw-theme="dark"] .sw-kb-diff-ln.del,
.sw-dark .sw-kb-diff-ln.del{background:rgba(239,68,68,.18);color:#fca5a5}

[data-sw-theme="dark"] .sw-kb-sheet .sw-ed-ribbon{background:var(--sw-modal-bg,#2d2d2f);border-bottom-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-kb-sheet .sw-ed-ribbon .sw-ribbon-scroll-wrap{--sw-hscroll-bg:#2d2d2f !important}
[data-sw-theme="dark"] .sw-kb-sheet .sw-ed-ribbon .sw-ribbon-div{background:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-kb-sheet .sw-nlm-sticky{background:var(--sw-modal-bg,#2d2d2f);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-kb-sheet .sw-nlm-edit{background:var(--sw-modal-stage,#222224)}
[data-sw-theme="dark"] .sw-kb-sheet .sw-nlm-title-btn{color:#f4f4f6}
[data-sw-theme="dark"] .sw-kb-sheet .sw-nlm-title-btn:hover{background:rgba(255,255,255,.07);border-color:transparent}
[data-sw-theme="dark"] .sw-kb-sheet .sw-nlm-tag.sw-kb-tag-pill:hover{background:rgba(37,99,235,.32);border-color:transparent;color:#bfdbfe}
[data-sw-theme="dark"] .sw-kb-sheet .sw-nlm-belong.sw-kb-tag-pill:hover{background:rgba(255,255,255,.12);border-color:transparent;color:#f4f4f6}
[data-sw-theme="dark"] .sw-kb-onboard,
[data-sw-theme="dark"] .sw-kb-pickcard,
[data-sw-theme="dark"] .sw-kb-rep-target,
[data-sw-theme="dark"] .sw-kb-rep-empty,
[data-sw-theme="dark"] .sw-kb-ins-prev{background:var(--sw-modal-card,#353538);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-kb-pickcard:hover{border-color:#60a5fa}
[data-sw-theme="dark"] .sw-kb-pickcard.on{border-color:#60a5fa;background:rgba(59,130,246,.18)}
[data-sw-theme="dark"] .sw-kb-onboard-card{background:var(--sw-modal-side,#252527);border-color:var(--sw-hairline);color:#a1a1aa}
[data-sw-theme="dark"] .sw-kb-ins-left{background:var(--sw-modal-side,#252527);border-right-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-kb-ins-right{background:var(--sw-modal-stage,#222224)}
[data-sw-theme="dark"] .sw-kb-sec-pill{background:rgba(255,255,255,.06);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-kb-diff-hunk{border-color:var(--sw-hairline);background:var(--sw-modal-side,#252527)}
[data-sw-theme="dark"] .sw-kb-diff-hh{background:var(--sw-modal-bg,#2d2d2f);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-kb-tmgr-sec.is-current{background:var(--sw-modal-side,#252527);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-kb-tmgr-sect{color:#f4f4f6}
[data-sw-theme="dark"] .sw-kb-tmgr-cur{background:rgba(255,255,255,.08);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-kb-tmgr-hint{color:#a1a1aa}
[data-sw-theme="dark"] .sw-kb-tmgr-add{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-kb-tmgr-row,[data-sw-theme="dark"] .sw-nlm-tmgr-row{background:var(--sw-modal-card,#353538);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-kb-tmgr-name{color:#f4f4f6}
[data-sw-theme="dark"] .sw-kb-tmgr-cnt{color:#a1a1aa}
[data-sw-theme="dark"] .sw-kb-tmgr-ask{color:#fca5a5}
[data-sw-theme="dark"] .sw-kb-tmgr-del{background:rgba(255,255,255,.06);border-color:transparent;color:#fca5a5}
[data-sw-theme="dark"] .sw-kb-tmgr-del:hover:not(:disabled){background:rgba(239,68,68,.18);border-color:transparent;color:#fecaca}
[data-sw-theme="dark"] .sw-kb-tmgr-acts>.sw-mini.danger{background:#dc2626;border-color:#dc2626;color:#fff}
[data-sw-theme="dark"] .sw-kb-tmgr-acts>.sw-mini.danger:hover:not(:disabled){background:#ef4444;border-color:#ef4444;color:#fff}
[data-sw-theme="dark"] .sw-kb-mob-back{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-kb-mob-back:hover{background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-kb-qtag{background:rgba(255,255,255,.06);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-kb-qtag:hover,[data-sw-theme="dark"] .sw-kb-qtag.on{background:rgba(37,99,235,.24);color:#93c5fd;border-color:transparent}
[data-sw-theme="dark"] .sw-kb-sheet .sw-kb-meta-row{color:#a1a1aa}
[data-sw-theme="dark"] .sw-kb-meta-sep{color:#52525b}
[data-sw-theme="dark"] .sw-kb-meta-chap{color:#d8b4fe}
[data-sw-theme="dark"] .sw-kb-meta-unit{color:#93c5fd}
[data-sw-theme="dark"] .sw-kb-proj-toggle{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-kb-proj-toggle:hover{border-color:transparent;background:rgba(37,99,235,.2);color:#93c5fd}
[data-sw-theme="dark"] .sw-kb-proj-toggle.is-on{background:rgba(22,163,74,.22);border-color:transparent;color:#86efac}
[data-sw-theme="dark"] .sw-kb-proj-toggle.is-on:hover{background:rgba(22,163,74,.32);border-color:transparent;color:#bbf7d0}
[data-sw-theme="dark"] .sw-kb-sheet .sw-kb-del-btn{background:rgba(255,255,255,.06);border-color:transparent;color:#fca5a5}
[data-sw-theme="dark"] .sw-kb-sheet .sw-kb-del-btn:hover:not(:disabled){background:rgba(239,68,68,.18);border-color:transparent;color:#fecaca}
[data-sw-theme="dark"] .sw-kb-sheet .sw-mini.danger{background:#dc2626;border-color:#dc2626;color:#fff}
[data-sw-theme="dark"] .sw-kb-sheet .sw-mini.danger:hover:not(:disabled){background:#ef4444;border-color:#ef4444;color:#fff}
[data-sw-theme="dark"] .sw-kb-rep-warn{background:rgba(245,158,11,.14);border-color:rgba(245,158,11,.35);color:#fcd34d}
[data-sw-theme="dark"] .sw-kb-rep-warn.is-danger{background:rgba(239,68,68,.16);border-color:rgba(248,113,113,.38);color:#fca5a5}
[data-sw-theme="dark"] .sw-kb-adapt-toggle{color:#e4e4e7}
[data-sw-theme="dark"] .sw-kb-ref-row{background:var(--sw-modal-card,#353538);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-kb-ref-row.is-inherited{background:var(--sw-modal-side,#252527);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-kb-ref-row.is-revised{background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.38)}
[data-sw-theme="dark"] .sw-kb-ref-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-kb-ref-meta{color:#a1a1aa}
[data-sw-theme="dark"] .sw-kb-inherit-pill{background:rgba(147,51,234,.22);border-color:transparent;color:#e9d5ff}
[data-sw-theme="dark"] .sw-kb-ltop{background:var(--sw-modal-side,#252527);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-kb-ltags .sw-nlm-tagcat{background:rgba(255,255,255,.06);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-kb-ltags .sw-nlm-tagcat:hover{background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-kb-ltags .sw-nlm-tagcat.on{background:rgba(59,130,246,.20);border-color:transparent;color:#93c5fd}
[data-sw-theme="dark"] .sw-kb-ltags .sw-nlm-tagcat.on .sw-nlm-tagcat-c{color:#93c5fd}
[data-sw-theme="dark"] .sw-kb-ltags .sw-nlm-tagcat.is-proj.on{background:rgba(22,163,74,.22);border-color:transparent;color:#86efac}
[data-sw-theme="dark"] .sw-kb-ltags .sw-nlm-tagcat.is-proj.on .sw-nlm-tagcat-c{color:#86efac}
[data-sw-theme="dark"] .sw-kb-lmode-cnt{color:#a1a1aa}
[data-sw-theme="dark"] .sw-kb-rev-pill{background:rgba(245,158,11,.18);border-color:transparent;color:#fcd34d}
[data-sw-theme="dark"] .sw-kb-rev-pill:hover{background:rgba(245,158,11,.28)}
.sw-sheet.sw-kb-sheet.sw-split-sheet .sw-nlm-body{min-height:0}
.sw-sheet.sw-kb-sheet.sw-split-sheet .sw-kb-ltop,
[data-sw-theme="dark"] .sw-sheet.sw-kb-sheet.sw-split-sheet .sw-kb-ltop{background:transparent}
.sw-sheet.sw-kb-sheet.sw-split-sheet .sw-nlm-edit,
[data-sw-theme="dark"] .sw-sheet.sw-kb-sheet.sw-split-sheet .sw-nlm-edit{background:transparent;border:none;overflow:visible}
.sw-sheet.sw-kb-sheet.sw-split-sheet .sw-kb-det-head{flex-wrap:wrap;gap:6px 10px}
.sw-sheet.sw-kb-sheet.sw-split-sheet .sw-split-body-island .sw-edwork{flex:1 1 auto;min-height:0;overflow:auto;background:transparent}

@media (min-width:769px) and (max-width:1180px){
  .sw-sheet.sw-kb-sheet:not(.is-fullscreen){width:min(1440px,96vw);height:min(92vh,920px);max-height:94vh}
  .sw-kb-sheet .sw-nlm-body{flex-direction:row}
  .sw-kb-sheet .sw-nlm-left{flex:0 0 248px;width:248px;min-width:220px;max-height:none;border-right:1px solid var(--sw-line,#e5e7eb);border-bottom:none}
  .sw-sheet.sw-kb-sheet.sw-split-sheet .sw-nlm-left{border:1px solid var(--sw-hairline)}
  .sw-kb-sheet .sw-kb-ltop{padding:8px 10px;gap:6px}
  .sw-kb-sheet .sw-nlm-sticky{padding:5px 14px;gap:6px 10px}
  .sw-kb-sheet .sw-kb-det-acts{justify-content:flex-start}
}

[data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-kb-sheet){padding:var(--sw-dock-gap,8px);background:var(--sw-canvas);align-items:stretch;justify-content:stretch;box-sizing:border-box}
[data-sw-im-dock="1"] .sw-kb-sheet,
[data-sw-im-dock="1"] .sw-kb-sheet.is-fullscreen,
[data-sw-im-dock="1"] .sw-sheet.sw-kb-sheet:not(.is-fullscreen){width:100%;max-width:100%;height:100%;max-height:100%;border-radius:var(--sw-card-rad,12px);border:1px solid var(--sw-hairline);box-shadow:var(--sw-pane-shadow);overflow:hidden;box-sizing:border-box}
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-kb-sheet){background:var(--sw-canvas);backdrop-filter:none}
@container sw-leftpane (max-width:800px){
  .sw-kb-sheet .sw-nlm-body{flex-direction:column}
  .sw-kb-sheet .sw-nlm-left{flex:none;width:100%;min-width:0;max-height:36vh;border-right:none;border-bottom:1px solid var(--sw-line,#e5e7eb)}
  .sw-sheet.sw-kb-sheet.sw-split-sheet .sw-nlm-left{border:1px solid var(--sw-hairline)}
}

@media (max-width:860px){
  .sw-kb-ins-grid{grid-template-columns:1fr;min-height:0;max-height:none;flex:1 1 auto;overflow-y:auto}
  .sw-kb-ins-left{max-height:36vh;border-right:none;border-bottom:1px solid var(--sw-hairline,var(--sw-line,#e2e8f0))}
  .sw-kb-ins-right{overflow:visible;flex:0 0 auto}
}
@media (max-width:768px),(max-width:960px) and (max-height:520px){
  .sw-sheetwrap:has(>.sw-sheet.sw-kb-sheet),
  .sw-sheetwrap:has(>.sw-sheet.sw-kb-diff-sheet),
  .sw-sheetwrap:has(>.sw-sheet.sw-kb-ins-sheet){padding:0;align-items:stretch;justify-content:stretch}
  .sw-sheet.sw-kb-sheet,.sw-sheet.sw-kb-sheet.is-fullscreen,
  .sw-sheet.sw-kb-diff-sheet,.sw-sheet.sw-kb-ins-sheet{width:100vw;max-width:100vw;height:100dvh;max-height:100dvh;border-radius:0;border:none}
  .sw-kb-ins-grid{min-height:0;max-height:none;flex:1 1 auto;overflow-y:auto}
  .sw-kb-diff-wrap{max-height:none;flex:1 1 auto}
  .sw-sheet.sw-kb-sheet>.sw-sheet-h{flex-wrap:wrap;align-items:center;gap:5px 6px;padding:calc(6px + env(safe-area-inset-top, 0px)) 12px 6px}
  .sw-sheet.sw-kb-sheet>.sw-sheet-h>.sw-sheet-t{order:1;flex:0 0 auto;white-space:nowrap;font-size:15px;line-height:1.3}
  .sw-sheet.sw-kb-sheet>.sw-sheet-h>.sw-grow{display:none}
  .sw-sheet.sw-kb-sheet>.sw-sheet-h>.sw-kb-headacts{display:contents}
  .sw-sheet.sw-kb-sheet>.sw-sheet-h .sw-info-help{order:2;flex:none;margin-left:auto}
  .sw-sheet.sw-kb-sheet>.sw-sheet-h>.sw-x{order:3;flex:none}
  .sw-sheet.sw-kb-sheet>.sw-sheet-h>.sw-sheet-s,.sw-sheet.sw-kb-sheet>.sw-sheet-h>.sw-sheet-sub{order:4;flex:1 0 100%;width:100%;margin:0;font-size:12px;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sw-sheet.sw-kb-sheet>.sw-sheet-h .sw-kb-headtools{order:5;flex:1 0 100%;width:100%;display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:6px;padding-top:0;box-sizing:border-box}
  .sw-kb-headtools>.sw-split-more-wrap{width:100%;min-width:0;display:flex}
  .sw-kb-headtools>.sw-btn,.sw-kb-headtools>.sw-uip-btn,.sw-kb-headtools>.sw-split-more-wrap>.sw-btn{width:100%;min-width:0;height:32px;min-height:32px;padding:0 6px;justify-content:center;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sw-sheet.sw-kb-sheet.is-mob-detail>.sw-sheet-h{flex-wrap:nowrap;gap:8px;padding:calc(6px + env(safe-area-inset-top, 0px)) 10px 6px;min-height:40px}
  .sw-sheet.sw-kb-sheet.is-mob-detail>.sw-sheet-h>.sw-kb-mob-back{order:0;flex:none;height:28px;min-height:28px;padding:0 9px;font-size:12.5px;font-weight:500;white-space:nowrap}
  .sw-sheet.sw-kb-sheet.is-mob-detail>.sw-sheet-h>.sw-sheet-t{order:1;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14.5px;font-weight:600}
  .sw-sheet.sw-kb-sheet.is-mob-detail>.sw-sheet-h>.sw-x{width:28px;height:28px;min-width:28px;min-height:28px}
  .sw-kb-sheet .sw-nlm-body{min-height:0}
  .sw-kb-sheet .sw-kb-ltop{padding:8px 10px;gap:6px}
  .sw-kb-sheet .sw-kb-ltags{flex-wrap:nowrap;max-height:none;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none}
  .sw-kb-sheet .sw-kb-ltags::-webkit-scrollbar{display:none}
  .sw-kb-sheet .sw-edwork{padding-bottom:calc(84px + env(safe-area-inset-bottom, 0px))}
  .sw-kb-sheet .sw-edpane-prev{border:none;border-radius:0;padding:12px 14px calc(24px + env(safe-area-inset-bottom, 0px))}
  .sw-kb-sheet .sw-kb-onboard{margin:12px;padding:14px}
  .sw-kb-sheet .sw-nlm-sticky{height:auto;min-height:0;flex-wrap:wrap;gap:4px 6px;padding:6px 12px}
  .sw-kb-sheet .sw-nlm-sticky-l{flex:1 0 100%;width:100%;gap:2px;min-width:0}
  .sw-kb-sheet .sw-nlm-sticky-top{flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;gap:5px}
  .sw-kb-sheet .sw-nlm-sticky-top::-webkit-scrollbar{display:none}
  .sw-kb-sheet .sw-nlm-title-btn{font-size:14px;max-width:none;min-width:72px;flex:0 1 auto}
  .sw-kb-sheet .sw-kb-meta-row{flex-wrap:nowrap;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;width:100%;max-width:100%;min-width:0}
  .sw-kb-sheet .sw-kb-det-acts{width:100%;justify-content:flex-start;flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-webkit-overflow-scrolling:touch;gap:6px}
  .sw-kb-sheet .sw-kb-det-acts::-webkit-scrollbar{display:none}
  .sw-kb-sheet .sw-kb-det-acts>*{flex:none}
  .sw-kb-sheet .sw-kb-det-acts .sw-split-row-hoveracts{opacity:1;pointer-events:auto}
}
@media (min-width:600px) and (max-width:960px) and (max-height:520px){
  .sw-sheet.sw-kb-sheet.is-mob-detail>.sw-sheet-h{padding:calc(4px + env(safe-area-inset-top, 0px)) 10px 4px;min-height:36px}
  .sw-kb-sheet.is-mob-detail .sw-nlm-sticky{flex-wrap:nowrap;padding:4px 12px;gap:8px}
  .sw-kb-sheet.is-mob-detail .sw-nlm-sticky-l{flex:1 1 auto;width:auto;min-width:0}
  .sw-kb-sheet.is-mob-detail .sw-kb-det-acts{width:auto;flex:none}
}
@media (max-width:600px){
  .sw-kb-tmgr-body{padding:10px 12px;gap:10px;max-height:76dvh}
  .sw-kb-tmgr-add{gap:6px}
  .sw-kb-tmgr-add>.sw-btn{padding:0 10px;font-size:12.5px}
  .sw-kb-tmgr-row,.sw-nlm-tmgr-row{flex-direction:column;align-items:stretch;gap:6px;padding:8px 10px;border-radius:8px;border:1px solid var(--sw-line,#e2e8f0)}
  .sw-kb-tmgr-info{width:100%;flex-wrap:nowrap;gap:6px}
  .sw-kb-tmgr-name{white-space:normal;word-break:break-word;overflow:visible;text-overflow:clip;line-height:1.35}
  .sw-kb-tmgr-acts{width:100%;justify-content:flex-start;flex-wrap:wrap;gap:6px}
  .sw-kb-tmgr-acts>.sw-mini{height:28px;min-height:28px;padding:0 9px;font-size:12px}
  .sw-kb-ref-row{align-items:flex-start;gap:8px;padding:8px 10px}
  .sw-kb-ref-main{flex:1 1 100%;width:100%;gap:6px}
  .sw-kb-ref-acts{width:100%;justify-content:flex-end;flex-wrap:wrap;margin-left:0}
}
`

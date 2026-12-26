/** PPT 汇报工作台专属样式：顶栏紧凑选色/分段切换、36px 画布工具条、悬浮版式面板、连页卡片流 */
export const PPT_CSS = `
.sw-ppt-topbar{height:48px;flex:none;background:#fff;border-bottom:1px solid #e2e8f0;padding:0 12px;display:flex;align-items:center;gap:8px;min-width:0;box-sizing:border-box}
.sw-ppt-topbar.is-embedded{height:var(--sw-pane-hd-h,48px);min-height:var(--sw-pane-hd-h,48px);padding:0 16px;justify-content:space-between;gap:10px;border-bottom:1px solid var(--sw-line)}
.sw-ppt-topbar.is-embedded .sw-ppt-trigger{height:28px}
.sw-ppt-topbar-l,.sw-ppt-topbar-r{display:flex;align-items:center;gap:var(--sw-bar-gap,6px);flex:none;min-width:0}
.sw-ppt-seg{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:8px;background:#f1f5f9;border:1px solid #e2e8f0;flex:none}
.sw-ppt-seg-btn{height:26px;padding:0 10px;border:none;border-radius:6px;background:transparent;color:var(--sw-mut,#64748b);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background-color .12s,color .12s,box-shadow .12s}
.sw-ppt-seg-btn:hover{color:#0f172a}
.sw-ppt-seg-btn.on{background:#fff;color:#0f172a;font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.08)}
.sw-ppt-pop-wrap{position:relative;display:inline-flex;align-items:center;flex:none}
.sw-ppt-trigger{height:30px;padding:0 10px;border-radius:7px;border:1px solid #e2e8f0;background:#fff;color:#0f172a;font:inherit;font-size:12px;font-weight:500;display:inline-flex;align-items:center;gap:6px;cursor:pointer;white-space:nowrap;transition:border-color .12s,background-color .12s}
.sw-ppt-trigger:hover{background:#f8fafc;border-color:#cbd5e1}
.sw-ppt-trigger.on{border-color:#2563eb;background:#eff6ff;color:#1d4ed8}
.sw-ppt-trigger-sm{height:26px;padding:0 9px;font-size:11.5px;border-radius:6px}
.sw-ppt-popover{position:absolute;top:calc(100% + 6px);left:0;z-index:45;background:#fff;border:1px solid #e2e8f0;border-radius:10px;box-shadow:0 12px 32px rgba(15,23,42,.14);padding:8px;box-sizing:border-box}
.sw-ppt-theme-dots{display:inline-flex;align-items:center;gap:3px;flex:none}
.sw-ppt-dot-lg{width:12px;height:12px;border-radius:50%;display:inline-block;border:1px solid rgba(15,23,42,.12)}
.sw-ppt-dot-sm{width:8px;height:8px;border-radius:50%;display:inline-block;border:1px solid rgba(15,23,42,.12)}
.sw-ppt-canvasbar{flex:none;background:#fff;border-bottom:1px solid #e2e8f0;padding:6px 12px;display:flex;flex-direction:column;gap:6px;min-width:0;box-sizing:border-box}
.sw-ppt-themes{display:flex;align-items:center;gap:5px;min-width:0;max-width:100%;overflow-x:auto;scrollbar-width:none;padding:1px 0}
.sw-ppt-themes::-webkit-scrollbar{display:none}
.sw-ppt-theme-pill{height:26px;padding:0 9px 0 7px;border-radius:999px;border:1px solid #e2e8f0;background:#fff;color:#334155;font:inherit;font-size:11.5px;font-weight:500;display:inline-flex;align-items:center;gap:5px;cursor:pointer;white-space:nowrap;flex:none;transition:border-color .12s,background-color .12s,color .12s,box-shadow .12s}
.sw-ppt-theme-pill:hover{background:#f8fafc;border-color:#cbd5e1;color:#0f172a}
.sw-ppt-theme-pill.on{border-color:#60a5fa;background:#eff6ff;color:#1d4ed8;font-weight:600;box-shadow:0 0 0 1px rgba(59,130,246,.16)}
.sw-ppt-theme-name{max-width:96px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-ppt-theme-add{width:26px;height:26px;min-width:26px;padding:0;border-radius:999px;border:1px dashed #cbd5e1;background:#f8fafc;color:var(--sw-ink2,#475569);font:inherit;font-size:15px;font-weight:600;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex:none;transition:border-color .12s,background-color .12s,color .12s}
.sw-ppt-theme-add:hover{border-color:#60a5fa;background:#eff6ff;color:#1d4ed8}
.sw-ppt-canvasbar-row{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px 10px;min-width:0}
.sw-ppt-subbar{height:36px;flex:none;background:#fff;border-bottom:1px solid #e2e8f0;padding:0 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0}
.sw-ppt-subbar-l{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0}
.sw-ppt-subbar-r{display:flex;align-items:center;flex-wrap:wrap;gap:6px;flex:0 1 auto;min-width:0;margin-left:auto}
.sw-ppt-zoom{display:inline-flex;align-items:center;gap:5px;flex:none}
.sw-ppt-layout-pop{width:348px;display:flex;flex-direction:column;gap:10px;padding:10px}
.sw-ppt-layout-grp-t{font-size:11px;font-weight:700;color:var(--sw-mut,#64748b);margin-bottom:5px}
.sw-ppt-layout-grid4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:5px}
.sw-ppt-layout-grid3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px}
.sw-ppt-layout-chip{padding:6px 4px;border-radius:6px;border:1px solid #e2e8f0;background:#fff;color:#334155;font:inherit;font-size:11px;font-weight:500;cursor:pointer;white-space:nowrap;text-align:center;transition:border-color .1s,background-color .1s,color .1s}
.sw-ppt-layout-chip:hover{background:#f8fafc;border-color:#cbd5e1;color:#0f172a}
.sw-ppt-layout-chip.on{border-color:#2563eb;background:#eff6ff;color:#1d4ed8;font-weight:700}
.sw-ppt-fontctl{display:inline-flex;align-items:center;border:1px solid #e2e8f0;border-radius:6px;background:#f8fafc;overflow:hidden;height:26px;flex:none}
.sw-ppt-fontctl-btn{width:24px;height:100%;border:none;background:transparent;color:#334155;font:inherit;font-size:13px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;transition:background-color .1s,color .1s}
.sw-ppt-fontctl-btn:hover:not(:disabled){background:#e2e8f0;color:#0f172a}
.sw-ppt-fontctl-btn:disabled{opacity:.38;cursor:not-allowed}
.sw-ppt-fontctl-val{height:100%;min-width:44px;padding:0 6px;border:none;border-left:1px solid #e2e8f0;border-right:1px solid #e2e8f0;background:#fff;color:#0f172a;font:inherit;font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;cursor:pointer;white-space:nowrap}
.sw-ppt-fontctl-val:hover{background:#eff6ff;color:#1d4ed8}
.sw-ppt-fontctl-val.manual{color:#1d4ed8;background:#eff6ff}
.sw-ppt-pager{display:inline-flex;align-items:center;gap:4px;font-size:11.5px;color:var(--sw-ink2,#475569);font-variant-numeric:tabular-nums;flex:none}
.sw-ppt-pager-btn{width:24px;height:24px;border-radius:6px;border:1px solid #e2e8f0;background:#fff;color:#334155;font:inherit;font-size:13px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0}
.sw-ppt-pager-btn:hover:not(:disabled){background:#f8fafc;border-color:#cbd5e1;color:#0f172a}
.sw-ppt-pager-btn:disabled{opacity:.38;cursor:not-allowed}
.sw-ppt-stage-single{flex:1;min-height:0;overflow:auto;display:flex;padding:18px 24px;box-sizing:border-box}
.sw-ppt-stage-cont{flex:1;min-height:0;overflow:auto;padding:18px 24px 36px;display:flex;flex-direction:column;align-items:flex-start;gap:20px;box-sizing:border-box}
.sw-ppt-cont-item{width:100%;display:flex;flex-direction:column;gap:6px;cursor:pointer;border-radius:12px;padding:6px;border:2px solid transparent;transition:border-color .14s,background-color .14s;box-sizing:border-box}
.sw-ppt-cont-item:hover{background:rgba(255,255,255,.55)}
.sw-ppt-cont-item.on{border-color:#2563eb;background:rgba(239,246,255,.72)}
.sw-ppt-cont-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 4px;font-size:11.5px;color:var(--sw-ink2,#475569)}
.sw-ppt-cont-badge{display:inline-flex;align-items:center;gap:6px;font-weight:600;color:#334155;font-variant-numeric:tabular-nums}
.sw-ppt-cont-item.on .sw-ppt-cont-badge{color:#1d4ed8}
.sw-ppt-inspector{width:320px;flex:none;background:#fff;border-left:1px solid #e2e8f0;display:flex;flex-direction:column;overflow-y:auto;padding:12px 14px;gap:12px;box-sizing:border-box}
.sw-ppt-notes-resizer{position:relative;height:6px;flex:none;cursor:row-resize;background:transparent;display:flex;align-items:center;justify-content:center;touch-action:none;user-select:none;transition:background-color .12s}
.sw-ppt-notes-resizer::before{content:'';width:36px;height:2px;border-radius:999px;background:#cbd5e1;transition:background-color .12s,width .12s}
.sw-ppt-notes-resizer:hover,.sw-ppt-notes-resizer.is-dragging{background:rgba(37,99,235,.08)}
.sw-ppt-notes-resizer:hover::before,.sw-ppt-notes-resizer.is-dragging::before{width:48px;background:#2563eb}
.sw-ppt-embedded{flex:1;min-width:0;min-height:0;width:100%;height:100%;display:flex;flex-direction:column;background:#f8fafc;overflow:hidden}
.sw-ppt-nav{width:246px;flex-shrink:0;background:#ffffff;border-right:1px solid #e2e8f0;display:flex;flex-direction:column;overflow:hidden}
.sw-ppt-nav-hd{padding:10px 10px 8px;border-bottom:1px solid #f1f5f9;display:flex;flex-direction:column;gap:6px}
.sw-ppt-nav-list{flex:1;overflow:auto;padding:6px;display:flex;flex-direction:column;gap:3px}
.sw-ppt-nav-list.is-dragging-list,.sw-ppt-inspector.is-dragging-list{cursor:grabbing;user-select:none}
.sw-ppt-drag-grip{display:inline-flex;align-items:center;justify-content:center;width:14px;min-width:14px;height:20px;border-radius:4px;color:var(--sw-mut,#64748b);font-size:12px;line-height:1;letter-spacing:-1px;cursor:grab;flex-shrink:0;touch-action:none;user-select:none;transition:color .12s,background-color .12s,opacity .12s}
.sw-ppt-nav-item .sw-ppt-drag-grip{opacity:.48}
.sw-ppt-nav-item:hover .sw-ppt-drag-grip,
.sw-ppt-nav-item.on .sw-ppt-drag-grip,
.sw-ppt-nav-item:focus-within .sw-ppt-drag-grip{opacity:1}
.sw-ppt-drag-grip:hover{color:#1e293b;background:#f1f5f9}
.sw-ppt-drag-grip:active{cursor:grabbing;color:#2563eb;background:#eff6ff}
.sw-ppt-drag-grip.is-disabled{opacity:.3;cursor:default;pointer-events:none}
.sw-ppt-nav-item{position:relative;min-height:32px;padding:5px 6px;border-radius:6px;border:1px solid #e2e8f0;background:#ffffff;cursor:pointer;display:flex;flex-direction:row;align-items:center;gap:5px;min-width:0;box-sizing:border-box;user-select:none;transition:border-color .12s,background-color .12s,opacity .12s,box-shadow .12s}
.sw-ppt-nav-item:hover{background:#f8fafc;border-color:#cbd5e1}
.sw-ppt-nav-item.on{border:1.5px solid #2563eb;background:#eff6ff}
.sw-ppt-nav-item.is-confirm-del{background:#fef2f2;border-color:#fca5a5}
.sw-ppt-nav-item.is-confirm-del:hover{background:#fef2f2;border-color:#f87171}
.sw-ppt-nav-tail{display:inline-flex;align-items:center;gap:4px;flex-shrink:0;white-space:nowrap}
.sw-ppt-nav-meta{font-size:12px;color:var(--sw-mut,#64748b);max-width:56px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-ppt-nav-dot{width:6px;height:6px;border-radius:50%;flex-shrink:0;display:inline-block}
.sw-ppt-nav-dot.is-stale{width:7px;height:7px;background:#f59e0b}
.sw-ppt-nav-dot.is-gen{background:#10b981}
.sw-ppt-nav-del,
.sw-ppt-item-del{width:20px;min-width:20px;height:20px;min-height:20px;padding:0;border:none;border-radius:5px;background:transparent;color:var(--sw-mut,#64748b);font:inherit;font-size:14px;font-weight:500;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0;transition:background-color .12s,color .12s,opacity .12s}
.sw-ppt-nav-del:hover:not(:disabled),
.sw-ppt-item-del:hover:not(:disabled){background:#fee2e2;color:#dc2626}
.sw-ppt-nav-del:disabled,
.sw-ppt-item-del:disabled{opacity:.32;cursor:not-allowed}
@media (hover:hover) and (pointer:fine){
  .sw-ppt-nav-del{display:none}
  .sw-ppt-nav-item.has-del:not(.is-confirm-del):hover .sw-ppt-nav-meta,
  .sw-ppt-nav-item.has-del:not(.is-confirm-del):focus-within .sw-ppt-nav-meta{display:none}
  .sw-ppt-nav-item.has-del:not(.is-confirm-del):hover .sw-ppt-nav-del,
  .sw-ppt-nav-item.has-del:not(.is-confirm-del):focus-within .sw-ppt-nav-del{display:inline-flex}
}
@media (pointer:coarse){
  .sw-ppt-nav-item .sw-ppt-drag-grip{opacity:.85}
  .sw-ppt-nav-del{display:inline-flex}
}
.sw-ppt-nav-del-ok{height:20px;padding:0 6px;border-radius:4px;border:1px solid #dc2626;background:#dc2626;color:#ffffff;font:inherit;font-size:12px;font-weight:600;line-height:1;cursor:pointer;white-space:nowrap;transition:background-color .12s,border-color .12s}
.sw-ppt-nav-del-ok:hover{background:#b91c1c;border-color:#b91c1c}
.sw-ppt-nav-del-cancel{height:20px;padding:0 6px;border-radius:4px;border:1px solid #cbd5e1;background:#ffffff;color:#334155;font:inherit;font-size:12px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;transition:background-color .12s,border-color .12s}
.sw-ppt-nav-del-cancel:hover{background:#f8fafc;border-color:#94a3b8;color:#0f172a}
.sw-ppt-nav-item.is-dragging{opacity:.48;box-shadow:0 6px 18px rgba(15,23,42,.16);border-color:#93c5fd;cursor:grabbing}
.sw-ppt-item-card{position:relative;border:1px solid #e2e8f0;border-radius:6px;padding:7px 8px;background:#ffffff;display:flex;flex-direction:column;gap:5px;min-width:0;box-sizing:border-box;transition:border-color .12s,background-color .12s,opacity .12s,box-shadow .12s}
.sw-ppt-item-card.is-toc{padding:6px 7px;gap:4px}
.sw-ppt-item-card.is-dragging{opacity:.48;box-shadow:0 6px 18px rgba(15,23,42,.16);border-color:#93c5fd}
.sw-ppt-nav-item.is-drop-before::before,
.sw-ppt-nav-item.is-drop-after::before,
.sw-ppt-item-card.is-drop-before::before,
.sw-ppt-item-card.is-drop-after::before{content:'';position:absolute;left:6px;right:0;height:2px;background:#2563eb;border-radius:1px;pointer-events:none;z-index:5}
.sw-ppt-nav-item.is-drop-before::after,
.sw-ppt-nav-item.is-drop-after::after,
.sw-ppt-item-card.is-drop-before::after,
.sw-ppt-item-card.is-drop-after::after{content:'';position:absolute;left:0;width:8px;height:8px;border-radius:50%;background:#2563eb;box-shadow:0 0 0 2px #ffffff;pointer-events:none;z-index:6}
.sw-ppt-nav-item.is-drop-before::before{top:-3px}
.sw-ppt-nav-item.is-drop-before::after{top:-6px}
.sw-ppt-nav-item.is-drop-after::before{bottom:-3px}
.sw-ppt-nav-item.is-drop-after::after{bottom:-6px}
.sw-ppt-item-card.is-drop-before::before{top:-4px}
.sw-ppt-item-card.is-drop-before::after{top:-7px}
.sw-ppt-item-card.is-drop-after::before{bottom:-4px}
.sw-ppt-item-card.is-drop-after::after{bottom:-7px}
.sw-ppt-nav-idx{font-size:12px;font-weight:700;color:var(--sw-mut,#64748b);min-width:18px;flex-shrink:0;font-variant-numeric:tabular-nums}
.sw-ppt-nav-item.on .sw-ppt-nav-idx{color:#1d4ed8}
.sw-ppt-nav-kind{font-size:12px;line-height:1.3;padding:0 5px;border-radius:4px;background:#f1f5f9;color:var(--sw-ink2,#475569);flex-shrink:0;white-space:nowrap}
.sw-ppt-nav-kind.is-special{background:#e2e8f0}
.sw-ppt-nav-title{flex:1;min-width:0;font-size:12.5px;font-weight:500;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-ppt-nav-item.on .sw-ppt-nav-title{font-weight:600}
.sw-ppt-ctl-lbl{color:var(--sw-mut,#64748b)}
.sw-ppt-stalebar{background:#fffbeb;border-bottom:1px solid #fde68a;padding:7px 16px;display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px;color:#92400e;flex-shrink:0}
.sw-ppt-mobtabs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;padding:6px 10px;background:#f8fafc;border-bottom:1px solid #e5e7eb;flex:none;box-sizing:border-box}
.sw-ppt-mobtab{height:32px;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:13px;font-weight:500;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:background-color .12s,color .12s,border-color .12s}
.sw-ppt-mobtab.on{background:#fff;color:#1d4ed8;border-color:#bfdbfe;font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.06)}
.sw-ppt-nav.is-mobile{width:100%;flex:1;min-width:0;border-right:none}
.sw-ppt-nav.is-mobile>div:last-child{padding-bottom:72px}
.sw-ppt-inspector.is-mobile{width:100%;flex:1;min-width:0;border-left:none;padding:12px 14px 72px}
.sw-ppt-stage-col{flex:1;min-width:0;display:flex;flex-direction:column;background:var(--sw-paper-stage,#ebeef3);overflow:hidden}
.sw-ppt-notes{background:var(--sw-modal-bg,#ffffff);border-top:1px solid var(--sw-hairline,#e2e8f0);flex-shrink:0;display:flex;flex-direction:column;box-sizing:border-box;overflow:hidden}
.sw-ppt-dialog{background:var(--sw-modal-bg,#ffffff);border-radius:12px;border:1px solid var(--sw-hairline,#e2e8f0);box-shadow:0 20px 50px rgba(15,23,42,.18);display:flex;flex-direction:column;overflow:hidden;color:var(--sw-ink,#0f172a)}
.sw-ppt-dialog-hd{border-bottom:1px solid var(--sw-hairline,#e2e8f0);display:flex;align-items:center;justify-content:space-between;flex-shrink:0}
.sw-ppt-dialog-ft{border-top:1px solid var(--sw-hairline,#e2e8f0);background:var(--sw-modal-side,#f8fafc);display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-shrink:0}
.sw-ppt-logo-preview{object-fit:contain;border:1px solid var(--sw-hairline,#e2e8f0);border-radius:4px;padding:2px 5px;background:repeating-conic-gradient(rgba(148,163,184,.16) 0% 25%,rgba(148,163,184,.05) 0% 50%) 50%/10px 10px}
@media (max-width:768px){
  .sw-ppt-topbar{height:auto;min-height:42px;padding:6px 10px;flex-wrap:wrap;gap:6px}
  .sw-ppt-topbar.is-embedded{height:auto;min-height:42px;padding:6px 10px;flex-wrap:wrap;gap:6px}
  .sw-ppt-canvasbar{padding:6px 10px}
  .sw-ppt-stage-single{padding:12px 10px 72px}
  .sw-ppt-stage-cont{padding:12px 10px 72px;gap:14px}
  .sw-ppt-layout-pop{width:min(320px,calc(100vw - 24px))}
}
`

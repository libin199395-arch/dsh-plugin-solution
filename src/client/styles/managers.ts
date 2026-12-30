/** 管理页样式：表单概览/设计器、合稿弹窗、封面预览与管理、首页、版本中心（严格保持原声明顺序） */
export const MANAGERS_CSS = `
/* ==== 1. 表单概览与三栏 WYSIWYG 表单设计器 ==== */
.sw-fov{display:flex;flex-direction:column;gap:12px}
.sw-fov-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.sw-fov-main{display:flex;flex-direction:column;gap:6px;min-width:0;flex:1}
.sw-fov-title{font-size:15px;font-weight:650;color:var(--sw-ink);line-height:1.4}
.sw-fov-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-fov-acts{display:flex;align-items:center;gap:8px;flex:none;white-space:nowrap}
.sw-fov-acts .sw-btn{white-space:nowrap}
.sw-fov-groups{display:flex;flex-direction:column;gap:8px;border-top:1px solid var(--sw-line);padding-top:10px}
.sw-fov-grp{display:flex;align-items:flex-start;gap:8px}
.sw-fov-grpt{font-size:12px;font-weight:600;color:var(--sw-mut);flex:0 0 92px;padding-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-fov-chips{display:flex;flex-wrap:wrap;gap:5px;flex:1;min-width:0}
.sw-fov-chip{display:inline-flex;align-items:center;gap:3px;padding:2px 8px;border-radius:999px;border:1px solid var(--sw-line);background:var(--sw-soft);font-size:12px;color:var(--sw-ink);line-height:1.5}
.sw-fov-chip .sw-req{color:#dc2626}
.sw-sheet.sw-fdm-sheet{width:min(1320px,96vw);height:min(86vh,840px);max-height:92vh;max-width:96vw}
.sw-sheet.sw-fdm-sheet>.sw-sheet-b{padding:0;overflow:hidden;display:flex;flex-direction:column;min-height:0}
.sw-fdm{display:flex;flex-direction:column;flex:1;min-height:0;background:var(--sw-bg);overflow:hidden}
.sw-fdm-hd{display:flex;align-items:center;gap:10px;padding:10px 16px;border-bottom:1px solid var(--sw-line);background:var(--sw-card);flex:none;min-width:0}
.sw-fdm-hdt{font-size:15px;font-weight:700;color:var(--sw-ink);white-space:nowrap;flex:none}
.sw-fdm-scope{display:inline-flex;align-items:center;gap:5px;font-size:12px;padding:2px 9px;border-radius:999px;border:1px solid #bfdbfe;background:#eff6ff;color:#1d4ed8;white-space:nowrap;flex:none}
.sw-fdm-scope.proj{border-color:#fde68a;background:#fffbeb;color:#b45309}
.sw-fdm-sub{font-size:12.5px;color:var(--sw-mut);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
.sw-fdm-hdacts{display:flex;align-items:center;gap:8px;flex:none;white-space:nowrap}
.sw-fdm-hdacts .sw-btn{white-space:nowrap;display:inline-flex;align-items:center;gap:5px}
.sw-fdm-dot{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:999px;background:#ef4444;color:#fff;font-size:11px;font-weight:700;line-height:1}
.sw-fdm-banner{padding:8px 16px 0;flex:none}
.sw-fdm-preset-bar{padding:8px 16px 10px;border-bottom:1px solid var(--sw-line);background:var(--sw-bg);max-height:42vh;overflow:auto;flex:none}
.sw-fdm-preset-bar .sw-cmp{margin-top:0}
.sw-fdm-body{display:flex;flex:1;min-height:0;overflow:hidden}
.sw-fdm-left{flex:0 0 184px;width:184px;border-right:1px solid var(--sw-line);background:var(--sw-pane-side);overflow-y:auto;overflow-x:hidden;padding:12px 10px;display:flex;flex-direction:column;gap:14px;min-height:0;box-sizing:border-box}
.sw-fdm-sec-h{font-size:11.5px;font-weight:700;color:var(--sw-mut);letter-spacing:.3px;margin-bottom:6px;padding:0 2px}
.sw-fdm-pal{display:flex;flex-direction:column;gap:5px}
.sw-fdm-palbtn{display:flex;align-items:center;gap:8px;width:100%;padding:7px 9px;border:1px solid var(--sw-line);border-radius:7px;background:#fff;color:var(--sw-ink);font-size:12.5px;cursor:grab;text-align:left;transition:border-color .12s,background .12s;box-sizing:border-box;white-space:nowrap}
.sw-fdm-palbtn:hover{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8}
.sw-fdm-palbtn:active{cursor:grabbing}
.sw-fdm-palico{display:inline-flex;align-items:center;justify-content:center;width:22px;height:20px;border-radius:4px;background:var(--sw-soft);color:#334155;font-size:11.5px;font-weight:700;flex:none;font-family:var(--sw-font-mono)}
.sw-fdm-palbtn:hover .sw-fdm-palico{background:#dbeafe;color:#1d4ed8}
.sw-fdm-nav{display:flex;flex-direction:column;gap:3px}
.sw-fdm-navbtn{display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;padding:5px 8px;border:none;border-radius:6px;background:transparent;color:var(--sw-ink);font-size:12.5px;cursor:pointer;text-align:left;box-sizing:border-box}
.sw-fdm-navbtn:hover{background:var(--sw-soft)}
.sw-fdm-navt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
.sw-fdm-navc{font-size:11px;color:var(--sw-mut);background:var(--sw-soft);border-radius:999px;padding:0 6px;flex:none}
.sw-fdm-mid{flex:1;min-width:0;overflow-y:auto;overflow-x:hidden;padding:16px 20px 28px;background:#f4f6f9;min-height:0;box-sizing:border-box}
.sw-fdm-canvas{max-width:780px;margin:0 auto;background:#fff;border:1px solid var(--sw-line);border-radius:10px;padding:18px 20px 24px;box-shadow:0 1px 4px rgba(15,23,42,.04);display:flex;flex-direction:column;gap:16px}
.sw-fdm-formhd{padding:10px 12px;border-radius:8px;border:1.5px solid transparent;cursor:pointer;transition:border-color .12s,background .12s}
.sw-fdm-formhd:hover{background:#f8fafc;border-color:#cbd5e1}
.sw-fdm-formhd.on{background:#eff6ff;border-color:var(--sw-accent)}
.sw-fdm-formt{font-size:16px;font-weight:700;color:var(--sw-ink);line-height:1.4}
.sw-fdm-formintro{font-size:12.5px;color:var(--sw-mut);margin-top:4px;line-height:1.55}
.sw-fdm-formmat{display:inline-flex;align-items:center;gap:5px;margin-top:6px;font-size:11.5px;color:var(--sw-ink2,#475569);background:var(--sw-soft);border:1px dashed #cbd5e1;border-radius:6px;padding:2px 8px}
.sw-fdm-grp{display:flex;flex-direction:column;gap:10px;padding:4px 0;border-radius:8px;transition:background .12s}
.sw-fdm-grp.drag-over{background:#eff6ff;outline:1.5px dashed var(--sw-accent);outline-offset:4px}
.sw-fdm-grph{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:700;color:#334155}
.sw-fdm-grph::after{content:'';flex:1;height:1px;background:var(--sw-line)}
.sw-fdm-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.sw-fdm-card{position:relative;border:1.5px solid var(--sw-line);border-radius:8px;background:#fff;padding:10px 11px;cursor:pointer;display:flex;flex-direction:column;gap:6px;min-width:0;transition:border-color .12s,box-shadow .12s,background .12s}
.sw-fdm-card.wide{grid-column:1/-1}
.sw-fdm-card:hover{border-color:#93c5fd;background:#fcfdff}
.sw-fdm-card.on{border-color:var(--sw-accent);box-shadow:0 0 0 2px rgba(37,99,235,.14);background:#fafcff}
.sw-fdm-card.dragging{opacity:.42}
.sw-fdm-card.drop-before::before{content:'';position:absolute;left:0;right:0;top:-6px;height:3px;border-radius:2px;background:var(--sw-accent);pointer-events:none;z-index:4}
.sw-fdm-card.drop-after::after{content:'';position:absolute;left:0;right:0;bottom:-6px;height:3px;border-radius:2px;background:var(--sw-accent);pointer-events:none;z-index:4}
.sw-fdm-card-h{display:flex;align-items:center;gap:5px;min-width:0;padding-right:118px;min-height:20px}
.sw-fdm-card-lbl{font-size:13px;font-weight:600;color:var(--sw-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-fdm-card-tags{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.sw-fdm-tag{display:inline-flex;align-items:center;gap:2px;font-size:11px;padding:1px 6px;border-radius:999px;background:#fef3c7;color:#92400e;border:1px solid #fde68a;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-fdm-ops{position:absolute;top:6px;right:6px;display:inline-flex;align-items:center;gap:2px;flex-wrap:nowrap;white-space:nowrap;background:rgba(255,255,255,.94);border:1px solid var(--sw-line);border-radius:6px;padding:2px 3px;opacity:0;pointer-events:none;transition:opacity .12s;z-index:3;box-shadow:0 1px 3px rgba(15,23,42,.08)}
.sw-fdm-card:hover .sw-fdm-ops,.sw-fdm-card.on .sw-fdm-ops{opacity:1;pointer-events:auto}
.sw-fdm-op{display:inline-flex;align-items:center;justify-content:center;width:21px;height:21px;padding:0;border:none;border-radius:4px;background:transparent;color:var(--sw-ink2,#475569);font-size:12px;cursor:pointer;line-height:1;flex:none}
.sw-fdm-op:hover:not(:disabled){background:#eff6ff;color:#1d4ed8}
.sw-fdm-op.danger:hover:not(:disabled){background:#fef2f2;color:#dc2626}
.sw-fdm-op:disabled{opacity:.35;cursor:not-allowed}
.sw-fdm-op.drag{cursor:grab}
.sw-fdm-prev{pointer-events:none;user-select:none}
.sw-fdm-pbox{display:flex;align-items:center;gap:6px;height:30px;padding:0 9px;border:1px solid #d1d5db;border-radius:6px;background:#f8fafc;color:#94a3b8;font-size:12px;box-sizing:border-box}
.sw-fdm-pbox-val{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-fdm-pbox-val.filled{color:#334155}
.sw-fdm-pbox-unit{font-size:11.5px;color:var(--sw-mut,#64748b);flex:none}
.sw-fdm-pta{min-height:48px;padding:6px 9px;border:1px solid #d1d5db;border-radius:6px;background:#f8fafc;color:#94a3b8;font-size:12px;line-height:1.45;box-sizing:border-box}
.sw-fdm-pms{display:flex;flex-wrap:wrap;gap:5px}
.sw-fdm-ppill{display:inline-flex;align-items:center;gap:3px;padding:2px 8px;border-radius:999px;border:1px solid #d1d5db;background:#f8fafc;color:var(--sw-ink2,#475569);font-size:11.5px}
.sw-fdm-ppill.on{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8}
.sw-fdm-ptbl{border:1px solid #e2e8f0;border-radius:6px;overflow:hidden;background:#fff}
.sw-fdm-ptbl table{width:100%;border-collapse:collapse;font-size:11.5px}
.sw-fdm-ptbl th{background:#f8fafc;color:var(--sw-ink2,#475569);font-weight:600;text-align:left;padding:4px 7px;border-bottom:1px solid #e2e8f0;white-space:nowrap}
.sw-fdm-ptbl td{padding:5px 7px;color:#94a3b8;border-bottom:1px solid #f1f5f9}
.sw-fdm-ptbl-add{padding:4px 8px;font-size:11.5px;color:#2563eb;background:#f8fafc}
.sw-fdm-empty{border:1.5px dashed #cbd5e1;border-radius:8px;padding:28px 16px;text-align:center;color:var(--sw-mut);font-size:13px}
.sw-fdm-right{flex:0 0 340px;width:340px;border-left:1px solid var(--sw-line);background:var(--sw-pane-main);display:flex;flex-direction:column;min-height:0;box-sizing:border-box}
.sw-fdm-rtabs{display:flex;border-bottom:1px solid var(--sw-line);flex:none;background:#fafbfc}
.sw-fdm-rtab{flex:1;padding:9px 10px;border:none;border-bottom:2px solid transparent;background:transparent;font-size:13px;font-weight:600;color:var(--sw-mut);cursor:pointer;white-space:nowrap}
.sw-fdm-rtab.on{color:var(--sw-accent);border-bottom-color:var(--sw-accent);background:#fff}
.sw-fdm-rbody{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:12px 14px 20px;display:flex;flex-direction:column;gap:11px;box-sizing:border-box}
.sw-fdm-prop{display:flex;flex-direction:column;gap:4px}
.sw-fdm-plab{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:12px;font-weight:600;color:#374151}
.sw-fdm-keyrow{display:flex;align-items:center;gap:5px}
.sw-fdm-keyrow .sw-input{flex:1;min-width:0;font-family:var(--sw-font-mono);font-size:12px}
.sw-fdm-checks{display:flex;align-items:center;gap:14px;flex-wrap:wrap;padding:2px 0}
.sw-fdm-check{display:inline-flex;align-items:center;gap:5px;font-size:12.5px;color:var(--sw-ink);cursor:pointer}
.sw-fdm-optrow{display:flex;align-items:center;gap:4px}
.sw-fdm-optrow .sw-input{flex:1;min-width:0;padding:4px 7px;font-size:12.5px}
.sw-fdm-colcard{border:1px solid var(--sw-line);border-radius:6px;background:#fff;padding:7px 8px;display:flex;flex-direction:column;gap:6px}
.sw-fdm-colhd{display:flex;align-items:center;gap:4px}
.sw-fdm-colhd .sw-input{flex:1;min-width:0;padding:3px 6px;font-size:12px}
.sw-fdm-colgrid{display:grid;grid-template-columns:1fr 1fr;gap:5px}
.sw-fdm-colgrid .sw-input{padding:3px 6px;font-size:12px}
.sw-fdm-more{border:1px solid var(--sw-line);border-radius:8px;background:#fafbfc;overflow:hidden}
.sw-fdm-more-h{display:flex;align-items:center;justify-content:space-between;width:100%;padding:8px 10px;border:none;background:transparent;font-size:12.5px;font-weight:600;color:#334155;cursor:pointer;text-align:left}
.sw-fdm-more-h:hover{background:var(--sw-soft)}
.sw-fdm-more-b{padding:8px 10px 10px;border-top:1px solid var(--sw-line);display:flex;flex-direction:column;gap:9px;background:#fff}
@media (max-width:960px){
  .sw-sheet.sw-fdm-sheet{width:100vw;height:94vh;max-height:96vh;border-radius:8px}
  .sw-fdm-body{flex-direction:column;overflow-y:auto}
  .sw-fdm-left{flex:none;width:100%;border-right:none;border-bottom:1px solid var(--sw-line);overflow:visible;padding:8px 12px;gap:8px}
  .sw-fdm-pal,.sw-fdm-nav{flex-direction:row;flex-wrap:wrap}
  .sw-fdm-palbtn{width:auto;padding:5px 8px}
  .sw-fdm-navbtn{width:auto}
  .sw-fdm-mid{flex:none;overflow:visible;padding:12px}
  .sw-fdm-grid{grid-template-columns:minmax(0,1fr)}
  .sw-fdm-right{flex:none;width:100%;border-left:none;border-top:1px solid var(--sw-line);overflow:visible}
  .sw-fdm-rbody{overflow:visible}
}
.sw-nlm-empty{padding:36px 20px;font-size:13.5px;line-height:1.8;color:var(--sw-mut);text-align:center}
.sw-nlm-hidden-tip{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 8px 6px;padding:6px 8px;border-radius:6px;background:#eff6ff;border:1px solid #bfdbfe;color:#1e40af;font-size:12px;line-height:1.4;flex:none}
.sw-nlm-edit .sw-nlm-sticky{height:var(--sw-pane-hd-h,48px);min-height:var(--sw-pane-hd-h,48px);padding:0 18px;gap:10px;box-sizing:border-box;flex-wrap:nowrap;border-bottom:1px solid var(--sw-line)}
.sw-nlm-edit .sw-nlm-sticky-l{gap:1px;flex:1 1 auto;min-width:0}
.sw-nlm-edit .sw-nlm-sticky-top{gap:6px;flex-wrap:nowrap}
.sw-nlm-edit .sw-nlm-title-btn{padding:1px 6px;margin-left:-6px;font-size:14.5px;line-height:1.25}
.sw-nlm-edit .sw-nlm-sticky-path{font-size:11.5px;line-height:1.2}
.sw-nlm-canvas{width:100%;max-width:none;margin:0;padding:12px 16px 20px;box-sizing:border-box;display:flex;flex-direction:column;gap:10px}
.sw-nlm-canvas>.sw-block{margin:0;background:#fff;border-radius:10px;border:1px solid #e5e7eb;box-shadow:0 1px 2px rgba(15,23,42,.04);overflow:hidden;overflow:clip}
.sw-nlm-canvas>.sw-block>.sw-block-h{padding:6px 14px;min-height:36px;box-sizing:border-box;background:#fafbfc;border-bottom:1px solid #eef2f7;font-size:13.5px;font-weight:650}
.sw-nlm-canvas>.sw-block>.sw-block-h:last-child{border-bottom:none;border-radius:9px}
.sw-nlm-canvas>.sw-block>.sw-block-b{padding:10px 14px;font-size:13.5px;line-height:1.6}
.sw-nlm-canvas .sw-prompt-ta{border-radius:8px;border:1px solid #d1d5db;padding:10px 12px;font-size:13.5px;line-height:1.6;min-height:112px;transition:border-color .15s,box-shadow .15s}
.sw-nlm-canvas .sw-prompt-ta:focus{outline:none;border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.14)}
.sw-nlm-canvas .sw-input{font-size:13.5px;line-height:1.6}
.sw-nlm-prompts{display:flex;flex-direction:column;gap:10px}
.sw-block.sw-nlm-infoblock{overflow:visible}
.sw-block.sw-nlm-infoblock>.sw-block-h{padding:6px 14px;min-height:36px;box-sizing:border-box;border-radius:9px 9px 0 0}
.sw-block.sw-nlm-infoblock>.sw-block-h:last-child{border-bottom:none;border-radius:9px}
.sw-nlm-typebar-hd{display:inline-flex;align-items:center;gap:6px;flex:none}
.sw-nlm-typeseg{display:inline-flex;width:fit-content;max-width:100%}
.sw-nlm-typeseg button{font-size:12px;padding:2px 8px;line-height:1.5;white-space:nowrap}
.sw-nlm-lockbadge{font-size:11.5px;font-weight:500;padding:1px 8px;color:var(--sw-ink2,#475569);background:#f1f5f9;border-color:#cbd5e1}
.sw-block>.sw-block-b.sw-nlm-infobody,.sw-block-b.sw-nlm-infobody{padding:4px 12px;display:flex;flex-direction:column;gap:0}
.sw-nlm-infobody-rest{display:flex;flex-direction:column;border-top:1px solid var(--sw-hairline,#f1f5f9)}
.sw-nlm-infrow{display:flex;align-items:center;gap:8px;padding:4px 0;min-width:0}
.sw-nlm-infrow+.sw-nlm-infrow{border-top:1px solid #f1f5f9}
.sw-nlm-infk{flex:0 0 72px;text-align:left;display:inline-flex;align-items:center;gap:4px;font-size:12.5px;font-weight:600;color:var(--sw-ink2,#475569);line-height:24px;white-space:nowrap;cursor:help}
.sw-nlm-infv{display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:1;min-width:0}
.sw-nlm-infv-col{display:flex;flex-direction:column;gap:6px;flex:1;min-width:0}
.sw-nlm-infv-col>.sw-nlm-infv{flex:0 0 auto;width:100%}
.sw-nlm-infoblock>.sw-nlm-infobody,.sw-block.sw-nlm-infoblock>.sw-block-b.sw-nlm-infobody{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 18px;padding:10px 14px;align-items:start}
.sw-nlm-infoblock>.sw-nlm-infobody .sw-nlm-infobody-rest{display:contents;border-top:none}
.sw-nlm-infoblock>.sw-nlm-infobody .sw-nlm-infrow{flex-direction:column;align-items:stretch;gap:5px;padding:0;border-top:none}
.sw-nlm-infoblock>.sw-nlm-infobody .sw-nlm-infrow+.sw-nlm-infrow{border-top:none}
.sw-nlm-infoblock>.sw-nlm-infobody .sw-nlm-infrow.is-span2{grid-column:1 / -1}
.sw-nlm-infoblock>.sw-nlm-infobody .sw-nlm-infk{flex:none;width:auto;font-size:12px;font-weight:500;color:var(--sw-mut,#64748b);line-height:1.3}
.sw-nlm-infoblock>.sw-nlm-infobody .sw-nlm-infv{align-items:center;gap:6px;min-height:28px}
.sw-nlm-infoblock>.sw-nlm-infobody .sw-nlm-infrow>.sw-nlm-infv,.sw-nlm-infoblock>.sw-nlm-infobody .sw-nlm-infrow>.sw-nlm-infv-col{flex:0 0 auto;width:100%}
@media (max-width:679px){
  .sw-nlm-infoblock>.sw-nlm-infobody,.sw-block.sw-nlm-infoblock>.sw-block-b.sw-nlm-infobody{grid-template-columns:minmax(0,1fr);gap:10px;padding:10px 12px}
}
.sw-nlm-pchip{display:inline-flex;align-items:center;gap:0;max-width:100%;min-width:0;height:28px;padding:0 8px;border-radius:7px;border:1px solid #e2e8f0;background:#f8fafc;font-size:12px;color:var(--sw-ink);box-sizing:border-box}
.sw-nlm-pchip.edit{background:#fff;border-color:#cbd5e1;padding:0 4px 0 8px}
.sw-nlm-pchip.edit.main{padding:0 8px 0 6px}
.sw-nlm-pchip.edit:focus-within{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.12)}
.sw-nlm-pchip-tag{font-size:10.5px;line-height:1.3;padding:0 4px;margin-right:5px;border-radius:3px;background:#e2e8f0;color:var(--sw-ink2,#475569);flex:none}
.sw-nlm-pchip-name{flex:0 1 auto;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--sw-font-mono);font-size:12px}
.sw-nlm-pchip-sizer{display:inline-grid;align-items:center;flex:0 1 auto;min-width:12px;max-width:100%;overflow:hidden}
.sw-nlm-pchip-mirror{grid-area:1/1;font:12px/1.4 var(--sw-font-mono);letter-spacing:normal;padding:0;margin:0;border:none;min-width:0;box-sizing:border-box}
.sw-nlm-pchip-sizer>.sw-nlm-pchip-in{grid-area:1/1;font:12px/1.4 var(--sw-font-mono);letter-spacing:normal;padding:0;margin:0;border:none;box-sizing:border-box}
.sw-nlm-pchip-mirror{visibility:hidden;white-space:pre;pointer-events:none;overflow:hidden;max-width:100%;padding-right:2px}
.sw-nlm-pchip-sizer>.sw-nlm-pchip-in{width:0;min-width:100%;background:transparent;outline:none;color:var(--sw-ink)}
.sw-nlm-pchip-ext{font:11.5px/1.4 var(--sw-font-mono);color:var(--sw-mut,#64748b);flex:none}
.sw-nlm-pchip-x{border:none;background:transparent;color:#94a3b8;cursor:pointer;font-size:13px;line-height:1;padding:0 4px;margin-left:3px;border-radius:3px;flex:none}
.sw-nlm-pchip-x:hover{background:#fee2e2;color:#dc2626}
.sw-nlm-addbtn,.sw-mini.sw-nlm-addbtn{display:inline-flex;align-items:center;justify-content:center;height:28px;min-height:28px;padding:0 10px;border-radius:7px;font-size:12px;font-weight:500;line-height:1;border:1px solid transparent;background:var(--sw-pill-neutral-bg,rgba(15,23,42,.055));color:var(--sw-ink,#334155);box-sizing:border-box;cursor:pointer;transition:background-color .12s,color .12s}
.sw-nlm-addbtn:hover:not(:disabled),.sw-mini.sw-nlm-addbtn:hover:not(:disabled){background:rgba(15,23,42,.10);border-color:transparent;color:#0f172a}
.sw-nlm-addbtn.on,.sw-mini.sw-nlm-addbtn.on{background:var(--sw-pill-blue-bg,#eff6ff);border-color:transparent;color:var(--sw-pill-blue-fg,#1d4ed8);font-weight:600}
.sw-nlm-outadd .sw-outadd-menu{position:absolute;left:0;top:calc(100% + 4px);z-index:20;margin-top:0;white-space:nowrap}
.sw-nlm-skchip,.sw-dep-chip.sw-nlm-skchip{height:28px;padding:0 5px 0 9px;border-radius:7px;border:1px solid transparent;background:var(--sw-pill-blue-bg,#eff6ff);color:var(--sw-pill-blue-fg,#1d4ed8);font-size:12px;line-height:1;box-sizing:border-box}
.sw-nlm-skpick{margin-top:0;width:100%;min-width:0;box-sizing:border-box}
.sw-nlm-skpick .sw-dep-item{min-width:0;box-sizing:border-box}
.sw-nlm-skpick .sw-dep-item input{flex:none;width:14px;height:14px}
.sw-nlm-skpick .sw-dep-item .sw-dep-t{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-nlm-skpick .sw-dep-item .sw-hint{flex:0 1 55%;min-width:0;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-nlm-tagrow{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-top:2px;width:100%}
.sw-nlm-tag{display:inline-flex;align-items:center;gap:3px;font-size:11px;line-height:1.45;padding:0 6px;border-radius:999px;border:1px solid #bfdbfe;background:#eff6ff;color:#1d4ed8;max-width:140px;overflow:hidden;white-space:nowrap;flex:none}
.sw-nlm-tag.is-edit{padding:0 5px 0 9px;height:28px;border-radius:7px;border:1px solid transparent;background:var(--sw-pill-blue-bg,#eff6ff);color:var(--sw-pill-blue-fg,#1d4ed8);font-size:12px;font-weight:500;max-width:100%;box-sizing:border-box}
.sw-nlm-tagx{border:none;background:transparent;color:#3b82f6;cursor:pointer;font-size:12px;line-height:1;padding:0 3px;border-radius:999px;flex:none}
.sw-nlm-tagx:hover{background:#dbeafe;color:#dc2626}
.sw-nlm-belong{display:inline-flex;align-items:center;font-size:10.5px;line-height:1.45;padding:0 6px;border-radius:999px;border:1px solid #e2e8f0;background:#f1f5f9;color:var(--sw-mut,#64748b);max-width:140px;overflow:hidden;white-space:nowrap;flex:none}
.sw-nlm-tagbox{position:relative;display:inline-flex;align-items:center}
.sw-nlm-tagin{width:136px;height:28px;padding:0 9px;font-size:12px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:var(--sw-ink);outline:none;box-sizing:border-box}
.sw-nlm-tagin:focus{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.12)}
.sw-nlm-acclist{gap:5px}
.sw-nlm-accrow .sw-input{height:30px;min-height:30px;padding:0 9px;font-size:13px;box-sizing:border-box}
.sw-nlm-accrow .sw-mini{height:28px;min-height:28px;border-radius:7px}
.sw-nlm-tagdrop{position:absolute;left:0;top:calc(100% + 4px);z-index:40;min-width:180px;max-width:260px;max-height:200px;overflow-y:auto;background:#fff;border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 8px 20px rgba(15,23,42,.12);padding:4px;display:flex;flex-direction:column;gap:2px}
.sw-nlm-tagopt{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;border:none;background:transparent;color:var(--sw-ink);font:inherit;font-size:12px;padding:5px 8px;border-radius:6px;cursor:pointer;text-align:left}
.sw-nlm-tagopt:hover{background:#eff6ff;color:#1d4ed8}
.sw-nlm-tagopt-cnt{font-size:11px;color:var(--sw-mut,#64748b);flex:none}
.sw-nlm-tmgr-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border:1px solid var(--sw-line);border-radius:8px;background:#fff;box-sizing:border-box;min-width:0}
.sw-nlm-tmgr-row+.sw-nlm-tmgr-row{margin-top:6px}
@media (max-width:600px){.sw-nlm-tmgr-row{flex-direction:column;align-items:stretch;gap:6px;padding:8px 10px;border-radius:8px}}
.sw-nlm-qclr{position:absolute;right:5px;top:50%;transform:translateY(-50%);width:18px;height:18px;border:none;border-radius:999px;background:transparent;color:#94a3b8;font-size:13px;line-height:1;padding:0;display:inline-flex;align-items:center;justify-content:center;cursor:pointer}
.sw-nlm-qclr:hover{background:#f1f5f9;color:var(--sw-ink2,#475569)}
.sw-nlm-fltbtn{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:28px;padding:0 10px;border:1px solid #d1d5db;border-radius:7px;background:#fff;color:#334155;font:inherit;font-size:12px;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer;box-sizing:border-box;flex:none;transition:border-color .12s,background-color .12s,color .12s}
.sw-nlm-fltbtn:hover{border-color:#cbd5e1;background:#f8fafc;color:#0f172a}
.sw-nlm-fltbtn.on{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-nlm-fltbar{display:flex;align-items:center;gap:6px;padding:5px 12px;border-bottom:1px solid var(--sw-line);background:#f8fafc;flex:none;min-width:0}
.sw-nlm-fltchips{display:flex;align-items:center;gap:4px;flex-wrap:wrap;flex:1;min-width:0}
.sw-nlm-fltchip{display:inline-flex;align-items:center;gap:3px;max-width:100%;height:22px;padding:0 4px 0 8px;border-radius:999px;border:1px solid #bfdbfe;background:#eff6ff;color:#1d4ed8;font-size:11.5px;line-height:1.3;box-sizing:border-box;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-nlm-fltchip-x{border:none;background:transparent;color:#3b82f6;cursor:pointer;font-size:12px;line-height:1;padding:0 3px;border-radius:999px;flex:none}
.sw-nlm-fltchip-x:hover{background:#dbeafe;color:#dc2626}
.sw-nlm-fltclr{border:none;background:transparent;color:var(--sw-mut,#64748b);font:inherit;font-size:11.5px;font-weight:500;padding:2px 6px;border-radius:5px;cursor:pointer;white-space:nowrap;flex:none}
.sw-nlm-fltclr:hover{background:#e2e8f0;color:#0f172a}
.sw-nlm-fltpop-layer{position:fixed;inset:0;pointer-events:none;z-index:10090}
.sw-nlm-fltpop{position:fixed;pointer-events:auto;background:#fff;border:1px solid #e2e8f0;border-radius:10px;box-shadow:0 10px 28px rgba(15,23,42,.12),0 2px 6px rgba(15,23,42,.06);padding:10px 12px;box-sizing:border-box;max-height:min(420px,calc(100vh - 24px));overflow-y:auto;display:flex;flex-direction:column;gap:10px;color:#0f172a;scrollbar-width:thin}
.sw-nlm-fltsec{display:flex;flex-direction:column;gap:6px}
.sw-nlm-fltsec-t{font-size:11.5px;font-weight:600;color:var(--sw-mut,#64748b)}
.sw-nlm-fltpills{display:flex;flex-wrap:wrap;gap:5px}
.sw-nlm-fltpill{display:inline-flex;align-items:center;height:26px;padding:0 9px;border:1px solid #e2e8f0;border-radius:999px;background:#fff;color:#334155;font:inherit;font-size:12px;line-height:1;cursor:pointer;box-sizing:border-box;white-space:nowrap;transition:border-color .1s,background-color .1s,color .1s}
.sw-nlm-fltpill:hover{border-color:#cbd5e1;background:#f8fafc;color:#0f172a}
.sw-nlm-fltpill.on{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-nlm-fltpop-empty{display:flex;align-items:center;gap:8px;font-size:12px;color:#94a3b8}
.sw-nlm-fltpop-link{border:none;background:transparent;color:#2563eb;font:inherit;font-size:12px;font-weight:500;padding:1px 4px;border-radius:4px;cursor:pointer}
.sw-nlm-fltpop-link:hover{background:#eff6ff;text-decoration:underline}
.sw-nlm-fltpop-foot{display:flex;justify-content:flex-end;padding-top:8px;border-top:1px solid #f1f5f9}
.sw-nlm-tag.is-inline{font-size:10.5px;line-height:1.35;padding:0 6px;border-color:#dbeafe;background:#f8fbff;color:#2563eb;max-width:96px;margin-left:auto}
.sw-nlm-tagcats{display:flex;align-items:center;gap:5px;flex-wrap:wrap;padding:4px 12px 8px;border-bottom:1px solid var(--sw-hairline,var(--sw-line,#e5e7eb));background:var(--sw-card,#fff);flex:none;max-height:72px;overflow-y:auto;scrollbar-width:thin;box-sizing:border-box}
.sw-nlm-tagcat{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border-radius:999px;border:1px solid transparent;background:rgba(15,23,42,.05);color:var(--sw-ink,#334155);font:inherit;font-size:11.5px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;box-sizing:border-box;transition:border-color .12s,background-color .12s,color .12s}
.sw-nlm-tagcat:hover{border-color:transparent;background:rgba(15,23,42,.09);color:#0f172a}
.sw-nlm-tagcat.is-untagged{color:var(--sw-mut,#64748b)}
.sw-nlm-tagcat.on{border-color:transparent;background:#2563eb;color:#ffffff;font-weight:600}
.sw-nlm-tagcat-t{max-width:var(--sw-pill-text-cap,6em);overflow:hidden;text-overflow:clip;white-space:nowrap}
.sw-nlm-tagcat-c{font-size:10.5px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums}
.sw-nlm-tagcat.on .sw-nlm-tagcat-c{color:rgba(255,255,255,.88);font-weight:600}
.sw-nlm-listwrap{position:relative;flex:1 1 auto;min-height:0;display:flex;align-items:stretch;overflow:hidden}
.sw-nlm-listwrap>.sw-nlm-list,.sw-nlm-listwrap>.sw-fmt-list{flex:1 1 0;min-width:0;scrollbar-width:thin}
.sw-nlm-azsec+.sw-nlm-azsec{margin-top:4px}
.sw-nlm-azsec-h{position:sticky;top:-6px;z-index:2;display:flex;align-items:center;gap:6px;padding:4px 10px 3px;margin:0 -2px 1px;background:var(--sw-soft,#f8fafc);border-bottom:1px solid var(--sw-line,#eaeef4);font-size:11.5px;line-height:1.3;user-select:none}
.sw-nlm-azsec-l{font-weight:700;color:var(--sw-ink,#334155);letter-spacing:.02em;font-family:var(--sw-font-sans)}
.sw-nlm-azsec-c{font-size:10.5px;color:var(--sw-mut,#94a3b8);font-variant-numeric:tabular-nums}
.sw-nlm-azsec-sel{margin-left:auto;border:none;background:transparent;color:#2563eb;font:inherit;font-size:11px;font-weight:500;padding:1px 5px;border-radius:4px;cursor:pointer}
.sw-nlm-azsec-sel:hover{background:#eff6ff}
.sw-nlm-azrail{flex:0 0 20px;width:20px;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:4px 2px 4px 0;background:transparent;user-select:none;touch-action:none;z-index:3;box-sizing:border-box}
.sw-nlm-azbtn{width:16px;flex:0 1 18px;min-height:11px;max-height:18px;padding:0;border:none;border-radius:999px;background:transparent;color:var(--sw-ink2,#475569);font-family:var(--sw-font-sans);font-size:10px;font-weight:600;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;transition:background-color .1s,color .1s}
.sw-nlm-azbtn:hover:not(.is-empty){background:#e2e8f0;color:#0f172a}
.sw-nlm-azbtn.on{background:#2563eb;color:#ffffff;font-weight:700}
.sw-nlm-azbtn.is-empty{color:#cbd5e1;opacity:.55;cursor:default}
.sw-nlm-azhud{position:absolute;right:34px;top:50%;transform:translateY(-50%);width:42px;height:42px;border-radius:10px;background:rgba(15,23,42,.82);color:#ffffff;font-size:19px;font-weight:700;display:flex;align-items:center;justify-content:center;pointer-events:none;z-index:8;box-shadow:0 6px 18px rgba(15,23,42,.18)}
.sw-nlm-bmodal{padding:10px 16px 14px;display:flex;flex-direction:column;gap:10px;max-height:74vh;overflow-y:auto;box-sizing:border-box}
.sw-nlm-bflat{border:1px solid var(--sw-line);border-radius:10px;background:#fff;padding:4px 12px;display:flex;flex-direction:column}
.sw-nlm-bflat .sw-nlm-infrow{align-items:flex-start;padding:7px 0}
.sw-nlm-bflat .sw-nlm-infk{line-height:28px;cursor:default}
.sw-nlm-bsubrow{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.sw-nlm-bacc{border:1px solid var(--sw-line);border-radius:10px;background:#fff;overflow:hidden}
.sw-nlm-bacc.has-val{border-color:#93c5fd}
.sw-nlm-bacc-h{display:flex;align-items:center;gap:8px;width:100%;padding:8px 12px;border:none;background:#fafbfc;color:var(--sw-ink);font:inherit;font-size:13px;font-weight:600;cursor:pointer;text-align:left;box-sizing:border-box}
.sw-nlm-bacc-h:hover{background:#f1f5f9}
.sw-nlm-bacc-tag{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;font-size:11.5px;font-weight:500;line-height:1.4}
.sw-nlm-bacc-clr{border:none;background:transparent;color:var(--sw-mut,#64748b);font:inherit;font-size:12px;font-weight:500;padding:2px 6px;border-radius:5px;cursor:pointer}
.sw-nlm-bacc-clr:hover{background:#fee2e2;color:#dc2626}
.sw-nlm-bacc-b{padding:10px 12px 12px;border-top:1px solid #eef2f7;display:flex;flex-direction:column;gap:8px;background:#fff}
.sw-nlm-bacc-grid2{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.sw-nlm-prevagg{border:1px solid #bfdbfe;border-radius:10px;background:#f8fbff;padding:10px 12px;display:flex;flex-direction:column;gap:8px}
.sw-nlm-prevagg-h{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;font-weight:600;color:#1e40af}
.sw-nlm-prevagg-list{display:flex;flex-wrap:wrap;gap:6px}
.sw-nlm-prevagg-chip{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:6px;background:#fff;border:1px solid #dbeafe;color:#1e3a8a;font-size:12px;line-height:1.45}
.sw-nlm-prevagg-cnt{font-size:11.5px;color:#3b82f6;font-weight:600;font-variant-numeric:tabular-nums}
.sw-nlm-prevagg-togs{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sw-nlm-prevagg-detail{display:flex;flex-direction:column;gap:6px;max-height:220px;overflow-y:auto;padding-top:2px}
.sw-nlm-bdel{padding:10px 16px 14px;display:flex;flex-direction:column;gap:12px;max-height:70vh;overflow-y:auto;box-sizing:border-box}
.sw-nlm-bdel-loading{padding:26px 12px;text-align:center;font-size:13px;color:var(--sw-mut)}
.sw-nlm-bdel-errwrap{display:flex;flex-direction:column;align-items:flex-start;gap:10px}
.sw-nlm-bdel-sec{border:1px solid var(--sw-line);border-radius:10px;padding:10px 12px;background:#fff;display:flex;flex-direction:column;gap:8px}
.sw-nlm-bdel-sec.is-danger{border-color:#fecaca;background:#fffafa}
.sw-nlm-bdel-sec.is-warn{border-color:#fde68a;background:#fffbeb}
.sw-nlm-bdel-h{font-size:13.5px;font-weight:650;color:var(--sw-ink);line-height:1.4}
.sw-nlm-bdel-sec.is-danger .sw-nlm-bdel-h{color:#b91c1c}
.sw-nlm-bdel-sec.is-warn .sw-nlm-bdel-h{color:#92400e}
.sw-nlm-bdel-hint{font-size:12.5px;line-height:1.5;color:var(--sw-mut,#64748b)}
.sw-nlm-bdel-sec.is-warn .sw-nlm-bdel-hint{color:#92400e}
.sw-nlm-bdel-list{max-height:180px;overflow-y:auto;border:1px solid #eef2f7;border-radius:8px;background:#fff;display:flex;flex-direction:column}
.sw-nlm-bdel-item{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 10px;border-bottom:1px solid #f1f5f9;font-size:12.5px;line-height:1.45}
.sw-nlm-bdel-item:last-child{border-bottom:none}
.sw-nlm-bdel-title{font-weight:600;color:var(--sw-ink);min-width:0;overflow-wrap:anywhere}
.sw-nlm-bdel-id{font-family:var(--sw-font-mono);font-size:12px;color:var(--sw-mut,#64748b);flex:none}
.sw-nlm-bdel-refs{margin-left:auto;font-size:12px;color:#b45309;background:#fef3c7;border:1px solid #fde68a;border-radius:999px;padding:1px 8px;max-width:100%;overflow-wrap:anywhere}
@media (max-width:600px){
  .sw-nlm-batchfoot{flex-wrap:wrap;justify-content:flex-end;gap:6px}
  .sw-nlm-batchfoot>.sw-grow{display:none}
  .sw-nlm-batchfoot>.sw-btn{flex:1 1 auto;min-width:0;padding:0 10px;font-size:12.5px;justify-content:center}
  .sw-nlm-bdel-refs{margin-left:0}
  .sw-sheet.sw-nlm-sheet>.sw-sheet-fo{padding-bottom:calc(9px + env(safe-area-inset-bottom, 0px))}
}
@media (max-width:900px){
  .sw-sheet.sw-nlm-sheet{width:100vw;height:94vh;max-height:96vh;border-radius:8px}
  .sw-nlm-body{flex-direction:column}
  .sw-nlm-left{flex:none;width:100%;max-height:36vh;border-right:none;border-bottom:1px solid #e5e7eb}
  .sw-nlm-list{flex:1 1 auto;overflow:auto}
  .sw-nlm-edit .sw-nlm-sticky{padding:8px 14px}
  .sw-nlm-canvas{padding:10px 14px 20px}
  .sw-mep-trigger{max-width:100%}
  .sw-mep-t-model{max-width:160px}
  .sw-nlm-modeltag{max-width:86px}
}
.sw-instr-receipt{font-size:12.5px;color:var(--sw-mut);white-space:nowrap}
.sw-instr-receipt.dirty{color:#b45309;font-weight:600}
.sw-instr-receipt.bad{color:#b91c1c}
.sw-btn.warn{border-color:#fde68a;background:#fffbeb;color:#b45309}
.sw-closeguard{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 8px;padding:8px 10px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;font-size:13.5px;color:#92400e}
.sw-art-editmodal .sw-closeguard{background:#fef3c7;border-color:#fbbf24}
.sw-closeguard .sw-grow{flex:1}
.sw-reconfirm{font-size:12px;font-weight:400;line-height:1.6;padding:0 6px;border-radius:999px;border:1px solid #fde68a;background:#fffbeb;color:#b45309;flex:none;white-space:nowrap}
.sw-sheet-h{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--sw-line);flex:none}
.sw-sheet-t{font-size:15px;font-weight:650;white-space:nowrap;flex:none}
.sw-sheet-s{font-size:13px;color:var(--sw-mut);font-variant-numeric:tabular-nums;line-height:1.45}

/* ==== 3. 通用弹层布局、表单、级联插入与合稿弹窗 ==== */
.sw-sheet-b{flex:1;min-height:0;overflow:auto;padding:8px 0 10px}
.sw-sheet.cfg .sw-sheet-b{padding-left:16px;padding-right:16px}
.sw-sheet:focus,.sw-sheet-t:focus{outline:none}
.sw-sheet-t:focus-visible{outline:2px solid var(--sw-accent);outline-offset:3px;border-radius:4px}
@media(max-width:640px){
  .sw-sheetwrap{padding:10px}
  .sw-sheet{max-height:88vh}
  .sw-nlm-infrow{flex-wrap:wrap;align-items:flex-start;row-gap:4px}
  .sw-nlm-infk{flex:0 0 auto;min-width:64px;line-height:22px}
  .sw-nlm-infrow>.sw-nlm-infv,.sw-nlm-infrow>.sw-nlm-infv-col{flex:1 1 200px;min-width:0}
  .sw-nlm-skpick .sw-dep-item .sw-hint{flex:0 1 46%}
  .sw-nlm-bacc-grid2{grid-template-columns:minmax(0,1fr)}
}
@media(max-width:720px){
  .sw-sheetwrap{padding:0}
  .sw-sheet.cfg{width:100%;height:100%;max-height:100vh;border-radius:0}
}
@media (max-width:768px){
  .sw-sheet:where(:not(.sw-scned-sheet):not(.sw-transfer-sheet):not(.sw-nlm-sheet):not(.sw-kb-sheet):not(.sw-sheet-artedit):not(.sw-pdeps-sheet):not(.sw-asm-sheet):not(.sw-covlib-sheet))>.sw-sheet-h{flex-wrap:wrap;align-items:center;gap:4px 8px;padding:10px 12px}
  .sw-sheet:where(:not(.sw-scned-sheet):not(.sw-transfer-sheet):not(.sw-nlm-sheet):not(.sw-kb-sheet):not(.sw-sheet-artedit):not(.sw-pdeps-sheet):not(.sw-asm-sheet):not(.sw-covlib-sheet))>.sw-sheet-h>.sw-sheet-t,
  .sw-sheet:where(:not(.sw-scned-sheet):not(.sw-transfer-sheet):not(.sw-nlm-sheet):not(.sw-kb-sheet):not(.sw-sheet-artedit):not(.sw-pdeps-sheet):not(.sw-asm-sheet):not(.sw-covlib-sheet))>.sw-sheet-h>.sw-hdr-titlewrap{order:1;flex:0 1 auto;min-width:0;max-width:calc(100% - 44px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .sw-sheet:where(:not(.sw-scned-sheet):not(.sw-transfer-sheet):not(.sw-nlm-sheet):not(.sw-kb-sheet):not(.sw-sheet-artedit):not(.sw-pdeps-sheet):not(.sw-asm-sheet):not(.sw-covlib-sheet))>.sw-sheet-h>*:where(:not(.sw-sheet-t):not(.sw-hdr-titlewrap):not(.sw-sheet-s):not(.sw-x):not(.sw-mini.danger.solid)){order:2}
  .sw-sheet:where(:not(.sw-scned-sheet):not(.sw-transfer-sheet):not(.sw-nlm-sheet):not(.sw-kb-sheet):not(.sw-sheet-artedit):not(.sw-pdeps-sheet):not(.sw-asm-sheet):not(.sw-covlib-sheet))>.sw-sheet-h>.sw-grow{order:2;flex:1 1 auto}
  .sw-sheet:where(:not(.sw-scned-sheet):not(.sw-transfer-sheet):not(.sw-nlm-sheet):not(.sw-kb-sheet):not(.sw-sheet-artedit):not(.sw-pdeps-sheet):not(.sw-asm-sheet):not(.sw-covlib-sheet))>.sw-sheet-h>.sw-x,
  .sw-sheet:where(:not(.sw-scned-sheet):not(.sw-transfer-sheet):not(.sw-nlm-sheet):not(.sw-kb-sheet):not(.sw-sheet-artedit):not(.sw-pdeps-sheet):not(.sw-asm-sheet):not(.sw-covlib-sheet))>.sw-sheet-h>.sw-mini.danger.solid{order:3;flex:none;margin-left:auto}
  .sw-sheet:where(:not(.sw-scned-sheet):not(.sw-transfer-sheet):not(.sw-nlm-sheet):not(.sw-kb-sheet):not(.sw-sheet-artedit):not(.sw-pdeps-sheet):not(.sw-asm-sheet):not(.sw-covlib-sheet))>.sw-sheet-h>.sw-sheet-s{order:4;flex:1 0 100%;width:100%;font-size:12px;line-height:1.5;margin-top:2px;white-space:normal;word-break:break-word}
  .sw-sheet:where(:not(.wide):not(.cfg):not(.sw-transfer-sheet):not(.sw-cloudsync-sheet):not(.sw-scned-sheet):not(.sw-nlm-sheet):not(.sw-kb-sheet):not(.sw-covlib-sheet):not(.sw-fmt-sheet):not(.sw-fdm-sheet):not(.sw-sheet-artedit)){width:min(520px,calc(100vw - 24px));max-width:calc(100vw - 24px);max-height:88dvh}
}
.sw-form{display:flex;flex-direction:column;gap:9px;padding:4px 16px 2px}
.sw-form .sw-form{padding:0}
.sw-form-row{display:flex;flex-direction:column;gap:4px}
.sw-form-row>span{font-size:13px;color:var(--sw-mut)}
.sw-form-2{display:grid;grid-template-columns:1fr 1fr;gap:9px}
.sw-form-f{display:flex;gap:8px;justify-content:flex-end;margin-top:4px}
.sw-form-hint{font-size:13px;line-height:1.65;color:var(--sw-mut)}
.sw-prereq-box{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc}
.sw-prereq-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.sw-prereq-title{font-size:12.5px;font-weight:600;color:#0f172a}
.sw-prereq-picks{display:flex;flex-wrap:wrap;gap:6px}
.sw-prereq-pick{display:inline-flex;align-items:center;gap:6px;min-height:28px;padding:3px 10px;border:1px solid #e2e8f0;border-radius:6px;background:#fff;color:#334155;font:inherit;font-size:12px;cursor:pointer;transition:border-color .12s,background-color .12s,color .12s}
.sw-prereq-pick:hover:not(:disabled){border-color:#93c5fd;background:#f8fbff}
.sw-prereq-pick.on{border-color:#2563eb;background:#eff6ff;color:#1d4ed8;font-weight:500}
.sw-prereq-pick:disabled{opacity:.6;cursor:not-allowed}
.sw-prereq-pick-cnt{font-size:11px;color:var(--sw-mut,#64748b)}
.sw-prereq-pick.on .sw-prereq-pick-cnt{color:#2563eb}
.sw-prereq-preview{font-size:12px;line-height:1.55;color:var(--sw-ink2,#475569)}
.sw-prereq-foot{display:flex;justify-content:flex-end}
.sw-prereq-note{font-size:12.5px;line-height:1.55;color:var(--sw-mut,#64748b);padding:7px 10px;border:1px solid #e2e8f0;border-radius:7px;background:#f8fafc}
.sw-cascade-wrap{display:flex;flex-direction:column;border:1px solid #e2e8f0;border-radius:8px;background:#fff;overflow:hidden}
.sw-cascade-wrap.disabled{opacity:.48;pointer-events:none}
.sw-cascade-summary{font-size:12px;line-height:1.5;color:#334155;background:#f8fafc;border-bottom:1px solid #e2e8f0;padding:6px 10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-cascade-cols{display:flex;align-items:stretch;overflow-x:auto;min-height:168px;max-height:220px}
.sw-cascade-col{display:flex;flex-direction:column;min-width:196px;max-width:240px;flex:1 0 196px;border-right:1px solid #e2e8f0;overflow:hidden}
.sw-cascade-col:last-child{border-right:none}
.sw-cascade-col-h{font-size:11.5px;font-weight:600;color:var(--sw-mut,#64748b);background:#f8fafc;border-bottom:1px solid #e2e8f0;padding:5px 10px;flex:none}
.sw-cascade-list{display:flex;flex-direction:column;overflow-y:auto;padding:4px;gap:2px;flex:1}
.sw-cascade-item{display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;text-align:left;padding:5px 8px;border:none;border-radius:6px;background:transparent;color:#1e293b;font:inherit;font-size:12.5px;line-height:1.4;cursor:pointer}
.sw-cascade-item:hover{background:#f1f5f9}
.sw-cascade-item.path{background:#f0f6ff;color:#1d4ed8}
.sw-cascade-item.on{background:#dbeafe;color:#1d4ed8;font-weight:600}
.sw-cascade-item.slot{color:var(--sw-ink2,#475569);font-size:12px}
.sw-cascade-item.slot.on{color:#1d4ed8}
.sw-cascade-lbl{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-cascade-badge{flex:none;font-size:11px;color:#94a3b8;font-variant-numeric:tabular-nums}
.sw-cascade-item.on .sw-cascade-badge,.sw-cascade-item.path .sw-cascade-badge{color:#3b82f6}
.sw-cascade-sep{height:1px;background:#e2e8f0;margin:3px 4px;flex:none}
.sw-footdraft{color:var(--sw-mut);font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-form-warn{font-size:13.5px;line-height:1.7;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:8px 10px}
.sw-sheet.sw-asm-sheet{width:min(840px,94vw);max-width:860px;max-height:86vh}
.sw-sheet.sw-asm-sheet>.sw-sheet-h{gap:10px;padding:10px 16px;min-height:50px;box-sizing:border-box}
.sw-sheet.sw-asm-sheet>.sw-sheet-b{padding:14px 16px;background:var(--sw-pane-side,#f8fafc)}
.sw-asm-body{gap:12px}
.sw-asm-mode-wrap{min-width:0}
.sw-asm-mode-seg{max-width:100%}
.sw-asm-cfg-card>.sw-uip-card-h{padding:9px 14px}
.sw-asm-cfg-card>.sw-uip-card-b.sw-asm-cfg.sw-asm-cfg-in{background:transparent;border:none;border-radius:0;padding:12px 14px;gap:10px}
.sw-asm-chap-sec{padding-top:8px;border-top:1px solid var(--sw-hairline,rgba(15,23,42,.08))}
.sw-asm-cfg-card .sw-asm-fmtcust{height:32px;min-height:32px;padding:0 10px;border:1px solid transparent;border-radius:7px;background:rgba(15,23,42,.05);color:var(--sw-ink,#15171c);font-size:12.5px}
.sw-asm-cfg-card .sw-asm-fmtcust:hover:not(:disabled){background:rgba(15,23,42,.09);border-color:transparent;color:#0f172a}
.sw-asm-cfg-card .sw-asm-fmtcust.has-custom{background:rgba(37,99,235,.10);border-color:transparent;color:#1d4ed8}
.sw-asm-cfg-card .sw-asm-fmtcust.has-custom:hover:not(:disabled){background:rgba(37,99,235,.16);color:#1d4ed8}
.sw-asm-hist-card{gap:0;overflow:hidden}
.sw-asm-hist-card>.sw-asm-hist-head{padding:9px 14px;border-bottom:1px solid var(--sw-hairline,rgba(15,23,42,.08));gap:8px;background:transparent}
.sw-asm-hist-acts{display:inline-flex;align-items:center;gap:5px;flex:none}
.sw-asm-hist-acts .sw-mini{height:26px;min-height:26px;padding:0 9px;border:1px solid transparent;border-radius:6px;background:rgba(15,23,42,.045);color:var(--sw-ink2,#334155);font-size:12px;font-weight:500;transition:background-color .12s,color .12s}
.sw-asm-hist-acts .sw-mini:hover:not(:disabled){background:rgba(15,23,42,.09);border-color:transparent;color:#0f172a}
.sw-asm-hist-card>.sw-asm-list{border:none;border-radius:0;background:transparent;max-height:min(44vh,360px)}
.sw-asm-hist-card>.sw-asm-batch{margin:8px 12px 0}
.sw-asm-pdfjob-bar{margin:8px 12px 0;padding:7px 10px;justify-content:space-between;border-radius:8px;background:rgba(37,99,235,.07)}
.sw-asm-pdfjob-txt{display:inline-flex;align-items:center;gap:7px;min-width:0}
.sw-asm-pdfjob-lbl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-asm-inline-err{margin:8px 12px}
.sw-asm-row .sw-split-row-morebtn{width:26px;height:26px;min-width:26px;min-height:26px;border-radius:6px}
.sw-asm-status{display:flex;align-items:center;gap:8px;font-size:13px;min-width:0;flex-wrap:wrap}
.sw-asm-dot{width:8px;height:8px;border-radius:50%;background:var(--sw-mut);flex:none}
.sw-asm-running .sw-asm-dot{background:var(--sw-accent);box-shadow:0 0 0 3px rgba(37,99,235,.15)}
.sw-asm-ok .sw-asm-dot{background:#047857}
.sw-asm-bad .sw-asm-dot{background:#b91c1c}
.sw-asm-cfg{display:flex;flex-direction:column;gap:8px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px}
.sw-asm-cfg.sw-asm-cfg-collapsed{flex-direction:row;align-items:center;justify-content:space-between;gap:10px;padding:7px 10px}
.sw-asm-cfg-sum{font-size:12.5px;color:var(--sw-ink2,#475569);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
.sw-asm-cfg-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0}
.sw-asm-cfg-row.sw-asm-cfg-row-opts{align-items:flex-start}
.sw-asm-cfg-row.sw-asm-cfg-row-opts>.sw-asm-cfg-lbl{min-height:32px;display:inline-flex;align-items:center}
.sw-asm-cfg-lbl{min-width:56px;font-size:12px;font-weight:500;color:var(--sw-mut,#64748b);white-space:nowrap;flex:none}
.sw-input.sw-asm-sel,.sw-uisel-btn.sw-asm-sel{height:32px;min-height:32px;padding:0 8px;font-size:12.5px;line-height:1.2;box-sizing:border-box;width:auto;min-width:0;flex:1 1 220px;max-width:380px}
.sw-input.sw-asm-sel-base,.sw-uisel-btn.sw-asm-sel-base{flex:1 1 220px;max-width:380px}
.sw-asm-cfg-fold{margin-left:auto}
.sw-asm-opt-group{display:flex;flex-wrap:wrap;gap:10px;flex:1;min-width:0}
.sw-asm-opt-card{display:inline-flex;align-items:center;gap:7px;min-height:32px;padding:4px 11px;border:1px solid #e2e8f0;border-radius:7px;background:#fff;font-size:12.5px;color:#334155;cursor:pointer;user-select:none;white-space:nowrap;box-sizing:border-box;transition:border-color .12s,background-color .12s}
.sw-asm-opt-card:hover:not(.disabled){border-color:#93c5fd;background:#f8fbff}
.sw-asm-opt-card.checked,.sw-asm-opt-card.checked:hover:not(.disabled){border-color:#93c5fd;background:#eff6ff;color:#1d4ed8;font-weight:500}
.sw-asm-opt-card.disabled{opacity:.68;cursor:not-allowed}
.sw-asm-opt-card input{width:14px;height:14px;margin:0;cursor:pointer;accent-color:#2563eb;flex:none}
.sw-asm-opt-card.disabled input{cursor:not-allowed}
.sw-asm-opt-tag{font-size:10.5px;line-height:1.35;padding:0 5px;border-radius:4px;background:#dbeafe;color:#1d4ed8;font-weight:500;flex:none}
.sw-asm-pdf-err{font-size:13px;line-height:1.6;color:#9a3412;background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;padding:8px 10px}
.sw-asm-head,.sw-asm-filter-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;background:transparent;border:none;padding:0}
.sw-asm-headact{display:inline-flex;align-items:center;gap:6px;flex:none}
.sw-asm-headact .sw-mini{height:28px;min-height:28px;padding:0 9px;border:1px solid transparent;border-radius:7px;background:rgba(15,23,42,.045);color:#334155;font-size:12.5px;font-weight:500;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;transition:background-color .12s,color .12s}
.sw-asm-headact .sw-mini:hover:not(:disabled){background:rgba(15,23,42,.09);border-color:transparent;color:#0f172a}
.sw-asm-head label{margin:0;font-size:13px;font-weight:600;color:#0f172a}
.sw-asm-filter{display:inline-flex;align-items:center;gap:2px;background:#f1f5f9;padding:2px;border-radius:7px}
.sw-asm-flt-b{height:22px;padding:0 8px;border:none;border-radius:5px;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:11.5px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background-color .12s,color .12s,box-shadow .12s}
.sw-asm-flt-b:hover:not(.on){color:#0f172a}
.sw-asm-flt-b.on{background:#fff;color:#0f172a;font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.08)}
.sw-asm-list{display:flex;flex-direction:column;max-height:min(46vh,380px);overflow:auto;border:1px solid var(--sw-hairline);border-radius:10px;background:#fff}
.sw-asm-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;min-height:48px;box-sizing:border-box;border-bottom:1px solid var(--sw-hairline);transition:background-color .1s}
.sw-asm-row:last-child{border-bottom:none}
.sw-asm-row:hover{background:#f8fafc}
.sw-asm-row.selected{background:#eff6ff}
.sw-asm-row.hl{background:#eff6ff;box-shadow:inset 3px 0 0 #2563eb}
.sw-asm-chk{flex:none;width:14px;height:14px;margin:0;cursor:pointer;accent-color:#2563eb}
.sw-asm-batch{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:5px 8px;border:1px solid #e2e8f0;border-radius:7px;background:#f8fafc;font-size:12px;color:var(--sw-ink2,#475569)}
.sw-asm-batch-cnt{font-weight:600;color:#0f172a;white-space:nowrap}
.sw-asm-row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.sw-asm-row-top{display:flex;align-items:center;gap:6px;min-width:0}
.sw-asm-name{font-size:13px;font-weight:500;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:0 1 auto;min-width:0}
.sw-asm-name.can-rename{cursor:text}
.sw-asm-row.sw-asm-row-renaming{align-items:stretch}
.sw-asm-rename-box{display:flex;align-items:center;gap:6px;min-width:0;width:100%;flex-wrap:wrap}
.sw-asm-rename-field{display:inline-flex;align-items:center;flex:1 1 200px;min-width:140px;height:26px;box-sizing:border-box;border:1px solid #93c5fd;border-radius:6px;background:#fff;overflow:hidden;box-shadow:0 0 0 2px rgba(37,99,235,.12)}
.sw-asm-rename-field:focus-within{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.18)}
.sw-asm-rename-field.err{border-color:#ef4444;box-shadow:0 0 0 2px rgba(239,68,68,.12)}
.sw-input.sw-asm-rename-in{flex:1 1 auto;min-width:0;width:100%;height:100%;padding:0 7px;border:none;border-radius:0;background:transparent;font-size:12.5px;color:#0f172a;box-shadow:none;outline:none}
.sw-input.sw-asm-rename-in:focus{box-shadow:none;border:none}
.sw-asm-rename-ext{flex:none;height:100%;display:inline-flex;align-items:center;padding:0 7px;background:#f1f5f9;border-left:1px solid #e2e8f0;font-size:12px;font-weight:500;color:var(--sw-ink2,#475569);user-select:none;white-space:nowrap}
.sw-asm-rename-acts{display:inline-flex;align-items:center;gap:5px;flex:none}
.sw-asm-rename-err{font-size:11.5px;line-height:1.4;color:#b91c1c;word-break:break-word}
.sw-asm-tag{font-size:10.5px;line-height:1.4;padding:0 6px;border-radius:999px;background:#ecfdf5;color:#047857;border:1px solid #a7f3d0;flex:none}
.sw-asm-ext{font-size:10.5px;line-height:1.4;padding:0 5px;border-radius:4px;font-weight:600;flex:none}
.sw-asm-ext-word{background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe}
.sw-asm-ext-pdf{background:#fef2f2;color:#b91c1c;border:1px solid #fecaca}
.sw-asm-ext-xlsx{background:#ecfdf5;color:#047857;border:1px solid #a7f3d0}
.sw-asm-tabs{display:inline-flex;align-items:center;gap:2px;background:#f1f5f9;padding:3px;border-radius:8px;align-self:flex-start}
.sw-asm-tab{height:28px;padding:0 12px;border:none;border-radius:6px;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background-color .12s,color .12s,box-shadow .12s}
.sw-asm-tab:hover:not(.on){color:#0f172a}
.sw-asm-tab.on{background:#fff;color:#0f172a;font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.08)}
.sw-ax-root{display:flex;flex-direction:column;gap:12px;min-width:0}
.sw-ax-cfg-card>.sw-uip-card-h{padding:9px 14px}
.sw-ax-cfg-card>.sw-uip-card-b.sw-ax-cfg.sw-ax-cfg-in{background:transparent;border:none;border-radius:0;padding:11px 14px;gap:9px}
.sw-ax-list-card{gap:0;overflow:hidden}
.sw-ax-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sw-ax-list-card>.sw-ax-bar{padding:9px 12px;border-bottom:1px solid var(--sw-hairline,rgba(15,23,42,.08));flex-wrap:nowrap}
.sw-ax-searchbox.sw-split-search{flex:1 1 auto;min-width:140px;width:auto;height:28px;border-radius:7px;padding:0 6px 0 8px}
.sw-ax-searchbox.sw-split-search input.sw-split-search-in.sw-ax-search{height:100%;padding:0;border:none;background:transparent;box-shadow:none;font-size:12.5px}
.sw-input.sw-ax-search{height:28px;padding:0 9px;font-size:12.5px;flex:1 1 160px;min-width:140px;width:auto}
.sw-ax-stat{margin-left:auto;font-size:12px;color:var(--sw-mut,#64748b);white-space:nowrap;font-variant-numeric:tabular-nums;flex:none}
.sw-ax-card-msg{padding:10px 12px}
.sw-ax-cfg{display:flex;flex-direction:column;gap:8px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:9px 11px}
.sw-ax-cfg-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.sw-ax-seg{display:inline-flex;align-items:center;gap:2px;background:#f1f5f9;padding:2px;border-radius:7px;flex-wrap:wrap}
.sw-ax-seg-b{height:26px;padding:0 10px;border:none;border-radius:5px;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background-color .12s,color .12s,box-shadow .12s}
.sw-ax-seg-b:hover:not(.on){color:#0f172a}
.sw-ax-seg-b.on{background:#fff;color:#0f172a;font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.08)}
.sw-input.sw-ax-single-in{height:28px;padding:0 8px;font-size:12px;width:136px;flex:0 1 136px}
.sw-input.sw-ax-fname{height:28px;padding:0 8px;font-size:12.5px;flex:1 1 200px;min-width:160px;width:auto}
.sw-ax-save-opt{min-height:28px;padding:2px 9px;font-size:12px}
.sw-ax-list{display:flex;flex-direction:column;max-height:min(42vh,340px);overflow:auto;border:1px solid #e2e8f0;border-radius:8px;background:#fff}
.sw-ax-list-card>.sw-ax-list.sw-ax-list-in{border:none;border-radius:0;background:transparent;max-height:min(44vh,350px)}
.sw-ax-row{position:relative;display:flex;align-items:center;gap:8px;padding:8px 12px 8px 8px;border-bottom:1px solid var(--sw-hairline,#f1f5f9);min-height:48px;box-sizing:border-box;outline:none;transition:background-color .1s,opacity .12s}
.sw-ax-row:last-child{border-bottom:none}
.sw-ax-row:hover{background:#f8fafc}
.sw-ax-row:focus-visible{box-shadow:inset 0 0 0 1.5px var(--sw-accent,#2563eb)}
.sw-ax-row.checked{background:#f8fbff}
.sw-ax-row.is-dragging{opacity:.42}
.sw-ax-row.is-drop-before::before{content:'';position:absolute;left:8px;right:8px;top:-1px;height:2px;border-radius:2px;background:#2563eb;pointer-events:none;z-index:4}
.sw-ax-row.is-drop-after::after{content:'';position:absolute;left:8px;right:8px;bottom:-1px;height:2px;border-radius:2px;background:#2563eb;pointer-events:none;z-index:4}
.sw-ax-draggrip{width:14px;height:22px;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:4px;color:var(--sw-mut,#94a3b8);opacity:.38;cursor:grab;transition:opacity .12s,color .12s,background-color .12s}
.sw-ax-row:hover .sw-ax-draggrip,.sw-ax-row:focus-within .sw-ax-draggrip{opacity:.9;color:var(--sw-ink2,#475569)}
.sw-ax-draggrip:hover{opacity:1;background:rgba(15,23,42,.06)}
.sw-ax-draggrip:active{cursor:grabbing}
.sw-ax-draggrip.is-disabled{opacity:.20 !important;cursor:not-allowed;background:transparent !important}
.sw-ax-row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;cursor:pointer}
.sw-ax-row-top{display:flex;align-items:center;gap:6px;min-width:0}
.sw-ax-cap{font-size:12.5px;font-weight:500;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:0 1 auto;min-width:0}
.sw-ax-ch{font-size:11px;line-height:1.4;padding:0 6px;border-radius:4px;background:#f1f5f9;color:var(--sw-ink2,#475569);border:1px solid #e2e8f0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:160px;flex:none}
.sw-ax-ch-badge{max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:inline-block;line-height:20px}
.sw-ax-row-sub{display:flex;align-items:center;gap:6px;min-width:0;font-size:11.5px;color:var(--sw-mut,#64748b)}
.sw-ax-dim{white-space:nowrap;flex:none}
.sw-ax-fx-badge{font-size:10.5px;line-height:1.35;padding:0 5px;border-radius:4px;background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;font-weight:500;white-space:nowrap;flex:none}
.sw-ax-fx-uip{height:18px;padding:0 6px;font-size:11px}
.sw-ax-hdrs{color:#94a3b8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
.sw-ax-row-r{display:inline-flex;align-items:center;gap:5px;flex:none}
.sw-input.sw-ax-sheet-in{height:26px;padding:0 7px;font-size:11.5px;width:136px;flex:none}
.sw-ax-foot{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-top:2px}
.sw-ax-hint{font-size:12px;color:var(--sw-mut,#64748b)}
.sw-ax-saved{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:55%}
.sw-ax-saved-txt{font-size:12px;color:#047857;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-ax-foot-acts{display:inline-flex;align-items:center;gap:8px;flex:none}
@media (max-width:768px){
  .sw-sheet.sw-asm-sheet{width:100vw;max-width:100vw;max-height:100dvh;border-radius:0;border:none}
  .sw-sheet.sw-asm-sheet>.sw-sheet-h{flex-wrap:wrap;row-gap:8px;padding:calc(8px + env(safe-area-inset-top, 0px)) 12px 8px}
  .sw-sheet.sw-asm-sheet>.sw-sheet-h>.sw-sheet-t{order:1;min-width:0}
  .sw-sheet.sw-asm-sheet>.sw-sheet-h>.sw-sheet-s{order:2}
  .sw-sheet.sw-asm-sheet>.sw-sheet-h>.sw-grow{order:2;flex:1 1 auto}
  .sw-sheet.sw-asm-sheet>.sw-sheet-h>.sw-asm-headact{order:2}
  .sw-sheet.sw-asm-sheet>.sw-sheet-h>.sw-x{order:3;flex:none;margin-left:auto}
  .sw-sheet.sw-asm-sheet>.sw-sheet-h>.sw-asm-headseg{order:4;flex:1 0 100%;width:100%}
  .sw-sheet.sw-asm-sheet>.sw-sheet-h>.sw-asm-headseg .sw-asm-mode-seg{display:flex;width:100%}
  .sw-sheet.sw-asm-sheet>.sw-sheet-h>.sw-asm-headseg .sw-asm-mode-seg>.sw-uip-seg-btn{flex:1 1 0;min-width:0;padding:0 6px;font-size:12px}
  .sw-ax-list-card>.sw-ax-bar{flex-wrap:wrap;row-gap:6px}
  .sw-ax-mode-seg{max-width:100%;overflow-x:auto;scrollbar-width:none}
  .sw-ax-mode-seg::-webkit-scrollbar{display:none}
}
@media (max-width:600px){
  .sw-sheet.sw-asm-sheet>.sw-sheet-b{padding:10px 12px}
  .sw-asm-cfg-row,.sw-asm-cfg-row.sw-asm-cfg-row-opts,.sw-ax-cfg-row{flex-direction:column;align-items:stretch;gap:6px}
  .sw-asm-cfg-row>.sw-asm-cfg-lbl,.sw-asm-cfg-row.sw-asm-cfg-row-opts>.sw-asm-cfg-lbl,.sw-ax-cfg-row>.sw-asm-cfg-lbl{min-height:0;min-width:0}
  .sw-asm-cfg-row .sw-input.sw-asm-sel,.sw-asm-cfg-row .sw-uisel-btn.sw-asm-sel,.sw-asm-cfg-row .sw-asm-fmtcust{flex:0 0 auto;width:100%;max-width:none}
  .sw-asm-opt-group{flex-direction:column;gap:6px}
  .sw-asm-opt-card{width:100%;white-space:normal}
  .sw-asm-row{padding:8px 10px;gap:8px}
  .sw-asm-acts{gap:4px}
  .sw-asm-row .sw-mini{padding:0 7px}
  .sw-ax-mode-seg{display:flex;width:100%}
  .sw-ax-mode-seg>.sw-uip-seg-btn{flex:1 1 auto;min-width:0;padding:0 7px;font-size:12px}
  .sw-input.sw-ax-single-in,.sw-input.sw-ax-fname,.sw-ax-save-opt{flex:0 0 auto;width:100%;min-width:0;box-sizing:border-box}
  .sw-ax-list-card>.sw-ax-bar>.sw-ax-searchbox.sw-split-search{flex:1 0 100%;width:100%;min-width:0}
  .sw-ax-list-card>.sw-ax-bar>.sw-ax-stat{margin-left:0;margin-right:auto}
  .sw-ax-row{flex-wrap:wrap;row-gap:6px;padding:8px 10px 8px 8px}
  .sw-ax-row-main{flex:1 1 0;min-width:120px}
  .sw-ax-row>.sw-split-row-hoveracts{order:3;margin-left:auto}
  .sw-ax-row-r{order:4;flex:1 0 100%;width:100%;padding-left:44px;box-sizing:border-box}
  .sw-input.sw-ax-sheet-in{width:100%;flex:1 1 auto;min-width:0;height:28px;font-size:12px}
  .sw-ax-foot{flex-direction:column;align-items:stretch;gap:8px}
  .sw-ax-foot>.sw-grow{display:none}
  .sw-ax-saved{max-width:100%}
  .sw-ax-foot-acts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;width:100%}
  .sw-ax-foot-acts>.sw-uip-btn{width:100%;min-width:0;justify-content:center}
}
.sw-asm-meta{font-size:11.5px;color:var(--sw-mut,#64748b);line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-asm-acts{flex:none;display:inline-flex;align-items:center;gap:6px}
.sw-asm-acts .danger,.sw-asm-acts .sw-asm-del{margin-left:6px}
.sw-asm-body .sw-mini{height:26px;min-height:26px;padding:0 9px;font-size:12px;font-weight:500;border-color:#e2e8f0;background:#fff;color:#334155;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center}
.sw-asm-body .sw-mini:hover:not(:disabled),.sw-deliv-drawer .sw-mini:hover:not(:disabled){background:#f8fafc;border-color:#cbd5e1;color:#0f172a}
.sw-asm-body .sw-mini.pri{background:var(--sw-accent,#2563eb);border-color:var(--sw-accent,#2563eb);color:#fff;font-weight:600}
.sw-asm-body .sw-mini.pri:hover:not(:disabled){background:#1d4ed8;border-color:#1d4ed8;color:#fff}
.sw-asm-body .sw-mini.pri:disabled{opacity:.5;cursor:not-allowed}
.sw-deliv-drawer .sw-mini.sw-asm-del,.sw-asm-body .sw-mini.danger,.sw-deliv-drawer .sw-mini.danger,.sw-asm-body .sw-mini.danger.solid,
.sw-deliv-drawer .sw-mini.danger.solid{background:var(--sw-danger-bg);border-color:var(--sw-danger-bg);color:#fff;font-weight:600}
.sw-deliv-drawer .sw-mini.sw-asm-del:hover:not(:disabled),.sw-asm-body .sw-mini.danger:hover:not(:disabled),
.sw-deliv-drawer .sw-mini.danger:hover:not(:disabled),.sw-asm-body .sw-mini.danger.solid:hover:not(:disabled),
.sw-deliv-drawer .sw-mini.danger.solid:hover:not(:disabled){background:var(--sw-danger-hov);border-color:var(--sw-danger-hov);color:#fff}
.sw-deliv-drawer .sw-mini.sw-asm-del:disabled,.sw-asm-body .sw-mini.danger:disabled,.sw-deliv-drawer .sw-mini.danger:disabled,
.sw-asm-body .sw-mini.danger.solid:disabled,.sw-deliv-drawer .sw-mini.danger.solid:disabled{background:var(--sw-danger-bg);border-color:var(--sw-danger-bg);color:#fff;opacity:.45;cursor:not-allowed;box-shadow:none}
.sw-asm-row .sw-mini{height:26px;min-height:26px;padding:0 9px;border:1px solid transparent;border-radius:6px;background:rgba(15,23,42,.045);color:#334155;font-size:12px;font-weight:500;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;transition:background-color .12s,color .12s}
.sw-asm-row .sw-mini:hover:not(:disabled){background:rgba(15,23,42,.09);border-color:transparent;color:#0f172a}
.sw-asm-row .sw-mini.sw-asm-del{background:rgba(15,23,42,.045);border-color:transparent;color:#dc2626;font-weight:500}
.sw-asm-row .sw-mini.sw-asm-del:hover:not(:disabled){background:rgba(220,38,38,.10);border-color:transparent;color:#b91c1c}
.sw-asm-row .sw-mini.sw-asm-del:disabled{background:rgba(15,23,42,.03);border-color:transparent;color:#dc2626;opacity:.45;cursor:not-allowed;box-shadow:none}
.sw-deliv-drawer{width:380px;flex:none;border-left:1px solid #e2e8f0;background:#fff;display:flex;flex-direction:column;gap:0;padding:0;overflow:hidden;box-sizing:border-box}
.sw-deliv-drawer.is-overlay{width:100%;height:100%;flex:1;min-height:0;border-left:none}
.sw-deliv-drawer>.sw-asm-head{flex:none;height:var(--sw-pane-hd-h,48px);min-height:var(--sw-pane-hd-h,48px);padding:0 12px;border-bottom:1px solid #e2e8f0;gap:6px;flex-wrap:nowrap;box-sizing:border-box}
.sw-deliv-drawer-body{flex:1;min-height:0;overflow-y:auto;padding:10px 12px;display:flex;flex-direction:column;gap:8px;box-sizing:border-box}
.sw-deliv-drawer .sw-asm-row{padding:6px 8px;min-height:44px;gap:8px}
.sw-deliv-drawer .sw-asm-acts{gap:4px}
.sw-deliv-drawer .sw-mini{font-weight:500;border-color:#e2e8f0;background:#fff;color:#334155;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;padding:0 7px;height:24px;min-height:24px;font-size:11.5px}
.sw-deliv-drawer>.sw-asm-head .sw-mini{height:28px;min-height:28px;padding:0 9px;font-size:12.5px}
.sw-del-confirm-list{margin:0;padding:6px 10px 6px 24px;max-height:150px;overflow:auto;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;font-size:12.5px;line-height:1.55;color:#0f172a;word-break:break-all}
.sw-del-confirm-note{font-size:12.5px;line-height:1.55;color:var(--sw-ink2,#475569)}
.sw-asm-warns{font-size:13px;line-height:1.65;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:8px 10px;max-height:200px;overflow:auto}
.sw-asm-warns-h{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;font-weight:600;margin-bottom:4px}
.sw-asm-warns-sum{font-size:11.5px;font-weight:500;padding:1px 8px;border-radius:999px;background:#fef3c7;border:1px solid #fcd34d;color:#92400e;white-space:nowrap}
.sw-asm-warns ul{margin:0;padding-left:18px}
.sw-asm-warns-list{list-style:none;padding-left:0 !important;display:flex;flex-direction:column;gap:4px}
.sw-asm-warn-li{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;padding:3px 4px;border-radius:6px}
.sw-asm-warn-li:hover{background:rgba(245,158,11,.10)}
.sw-asm-warn-txt{flex:1;min-width:0;word-break:break-word}
.sw-asm-warn-jump{flex:none;height:22px;padding:0 8px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:var(--sw-pri,#2563eb);font:inherit;font-size:11.5px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;transition:background .12s,border-color .12s,color .12s}
.sw-asm-warn-jump:hover{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-md-img-vector{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:10px 14px;margin:4px auto;border:1px dashed #cbd5e1;border-radius:8px;background:#f8fafc;color:var(--sw-ink2,#475569);font-size:12.5px;line-height:1.5;max-width:100%;box-sizing:border-box}
.sw-asm-log{font-size:12.5px;color:var(--sw-mut)}
.sw-asm-log summary{cursor:pointer;user-select:none}
.sw-asm-log pre{margin:6px 0 0;max-height:200px;overflow:auto;white-space:pre-wrap;word-break:break-all;background:var(--sw-soft);border-radius:6px;padding:8px}
.sw-asm-fo{display:flex;flex-direction:column;gap:8px}
.sw-asm-blocker{display:flex;align-items:flex-start;gap:10px;padding:9px 11px;border-radius:8px;border:1px solid #fcd34d;background:#fffbeb;color:#92400e;font-size:12.5px;line-height:1.5}
.sw-asm-blocker.err{border-color:#fecaca;background:#fef2f2;color:#b91c1c}
.sw-asm-blocker-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:5px}
.sw-asm-blocker-h{font-weight:600;word-break:break-word}
.sw-asm-blocker-chips{display:flex;flex-wrap:wrap;gap:5px;max-height:76px;overflow:auto}
.sw-asm-blocker-chip{display:inline-flex;align-items:center;gap:4px;max-width:100%;padding:2px 8px;border-radius:999px;border:1px solid #f59e0b;background:#fff;color:#92400e;font:inherit;font-size:12px;line-height:1.4;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-asm-blocker-chip:hover{background:#fef3c7;border-color:#d97706}
.sw-asm-blocker-chip.unfinished{border-color:#fca5a5;color:#b91c1c}
.sw-asm-blocker-chip.unfinished:hover{background:#fee2e2;border-color:#ef4444}
.sw-asm-blocker-chip-tag{font-size:11px;opacity:.78;flex:none}
.sw-asm-blocker-err{color:#b91c1c;font-weight:500;word-break:break-word}
.sw-asm-blocker-acts{flex:none;display:flex;align-items:center;gap:6px;align-self:center}
.sw-fmat{display:flex;flex-direction:column;gap:7px;border:1px dashed #d1d5db;border-radius:10px;padding:10px 12px;background:#fafafa}
.sw-fmat-h{font-size:13.5px;font-weight:600;color:#374151}
.sw-fmat-list{font-size:12.5px;line-height:1.7;color:#374151;word-break:break-all;display:flex;flex-wrap:wrap;gap:5px}
.sw-fmat-name{font-size:12px;padding:1px 7px;border-radius:999px;border:1px solid var(--sw-line);background:#fff;color:#374151;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-fmat-acts{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
@media(max-width:640px){.sw-form-2{grid-template-columns:1fr}}
.sw-form2{display:flex;flex-direction:column;gap:16px;padding:2px 16px 14px}
.sw-fintro{font-size:13.5px;line-height:1.6;color:var(--sw-mut);margin-bottom:-4px}
.sw-fg{display:flex;flex-direction:column;gap:9px}
.sw-fg-h{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:650;color:var(--sw-ink);letter-spacing:.2px;margin-top:2px}
.sw-fg-h:after{content:"";flex:1;height:1px;background:var(--sw-line)}
.sw-fgrid{display:grid;grid-template-columns:1fr 1fr;gap:10px 14px}
.sw-fcell{display:flex;flex-direction:column;gap:4px;min-width:0}
.sw-fcell.wide{grid-column:1/-1}
.sw-flab{display:flex;align-items:baseline;gap:5px;font-size:13.5px;color:var(--sw-ink);line-height:1.4}
.sw-req{color:#b91c1c;font-weight:650}
.sw-funit{margin-left:auto;font-size:12.5px;color:var(--sw-mut);font-weight:400;white-space:nowrap}
.sw-fcell .sw-input{width:100%;box-sizing:border-box;height:34px;padding:6px 9px;font-size:14px}
.sw-fcell textarea.sw-input{height:auto;min-height:64px;resize:vertical;line-height:1.6}
.sw-fcell .sw-input:focus{border-color:#93b4fb;box-shadow:0 0 0 3px rgba(37,99,235,.10)}
.sw-fcell.bad .sw-input{border-color:#fca5a5;background:#fffdfd}
.sw-ferr{font-size:12.5px;line-height:1.45;color:#b91c1c}
.sw-covdesk{background:var(--sw-paper-stage,#ebeef3);border:none;border-radius:10px;padding:18px 14px;display:flex;flex-direction:column;align-items:center;gap:20px;min-width:0;box-sizing:border-box}
.sw-covslot{position:relative;background:#fff;border:1px solid #cbd5e1;border-radius:3px;box-shadow:0 4px 16px rgba(15,23,42,.10);overflow:hidden;flex:none}
.sw-covslot.over{border-color:#f59e0b}

/* ==== 4. 封面 A4 预览、封面管理与配套材料工作台 ==== */
.sw-covpage{position:absolute;top:0;left:0;width:21cm;min-height:29.7cm;padding:2.54cm 3.17cm;background:#fff;color:#111827;font-family:"SimHei",黑体,"Microsoft YaHei",sans-serif;box-sizing:border-box;transform-origin:top left}
.sw-covpage.landscape{width:29.7cm;min-height:21cm;padding:2.54cm 3.17cm}
.sw-covpage.a3{width:29.7cm;min-height:42cm;padding:2.54cm 3.17cm}
.sw-covpage.a3.landscape{width:42cm;min-height:29.7cm;padding:2.54cm 3.17cm}
.sw-covbg{position:absolute;inset:0;width:100%;height:29.7cm;object-fit:fill;pointer-events:none;z-index:0}
.sw-covpage.landscape .sw-covbg:not(.wm){height:21cm}
.sw-covpage.a3 .sw-covbg:not(.wm){height:42cm}
.sw-covpage.a3.landscape .sw-covbg:not(.wm){height:29.7cm}
.sw-covbg.wm{inset:auto;top:50%;left:50%;transform:translate(-50%,-50%);height:auto;max-width:100%;max-height:100%;object-fit:contain}
.sw-covhdr{position:absolute;top:0.35cm;left:0;right:0;z-index:1;pointer-events:none;display:flex;flex-direction:column;gap:4px}
.sw-covftr{position:absolute;bottom:0.35cm;left:0;right:0;z-index:1;pointer-events:none;display:flex;flex-direction:column;gap:4px}
.sw-covhdr-img,.sw-covftr-img{text-align:center;line-height:0}
.sw-covhdr-img img,.sw-covftr-img img{display:inline-block;max-width:100%;height:auto;vertical-align:top}
.sw-covbody{position:relative;z-index:2;display:block}
.sw-covbadges{position:absolute;top:8px;right:10px;z-index:3;display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end;pointer-events:none;max-width:calc(100% - 20px);box-sizing:border-box}
.sw-covbadge{flex-shrink:0;background:rgba(248,250,252,.94);border:1px solid #cbd5e1;color:var(--sw-ink2,#475569);border-radius:999px;padding:2px 9px;font-size:11.5px;line-height:1.45;font-family:var(--sw-font-sans);font-weight:500;box-shadow:0 1px 2px rgba(15,23,42,.06);white-space:nowrap}
.sw-covbadge.warn{background:rgba(255,251,235,.96);border-color:#f59e0b;color:#b45309;font-weight:650}
.sw-covruler{position:absolute;left:0;right:0;z-index:2;border-top:2px dashed #d97706;pointer-events:none;display:flex;justify-content:center}
.sw-covruler-tag{margin-top:-11px;background:#fffbeb;border:1px solid #f59e0b;color:#b45309;border-radius:999px;padding:1px 10px;font-size:11.5px;line-height:1.45;font-weight:600;font-family:var(--sw-font-sans);white-space:nowrap;box-shadow:0 1px 3px rgba(180,83,9,.14)}
.sw-covline{white-space:pre-wrap;word-break:break-word}
.sw-covblank{font-size:16pt;line-height:1.875}
.sw-covimg{text-align:center;margin:6px 0}
.sw-covimg img{display:inline-block;max-width:100%;height:auto;border-radius:2px;vertical-align:top}
.sw-covtbl{width:100%;border-collapse:collapse;margin:0;font-family:宋体,SimSun,"Microsoft YaHei",sans-serif;font-size:10.5pt;line-height:1.438;color:#111827}
.sw-covtbl th,.sw-covtbl td{box-sizing:border-box;border:1px solid #000;padding:3pt 5.4pt;vertical-align:middle;word-break:break-word;white-space:pre-wrap}
.sw-covtbl th{font-weight:400;background:transparent}
.sw-covtbl.noborder th,.sw-covtbl.noborder td{border:none;background:transparent;padding:2pt 4pt;font-weight:400}
.sw-covwarn{background:#fffbeb;border:1px solid #fde68a;color:#92400e;border-radius:8px;padding:7px 10px;font-size:12.5px;line-height:1.55}
.sw-covimport{display:flex;flex-direction:column;gap:8px;border:1px solid #e5e7eb;border-radius:8px;padding:10px;background:#f8fafc}
.sw-covimport-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sw-covimport-row .sw-input{flex:1;min-width:200px;height:34px}
.sw-sheet.sw-covlib-sheet{width:min(1560px,96vw);height:min(900px,calc(100vh - 64px));max-height:calc(100vh - 56px)}
.sw-sheetwrap.sw-mgr-fullwrap.is-maximized,.sw-sheetwrap.sw-mgr-fullwrap:has(>.sw-sheet.is-maximized){padding:48px 8px 8px;align-items:stretch;justify-content:center;-webkit-app-region:no-drag;app-region:no-drag}
.sw-sheet.sw-covlib-sheet.is-maximized{width:calc(100vw - 16px);height:calc(100vh - 56px);max-width:none;max-height:none}
.sw-sheetwrap.sw-mgr-fullwrap.is-fullscreen{padding:44px 0 0;-webkit-app-region:no-drag;app-region:no-drag}
.sw-sheet.sw-scned-sheet.is-fullscreen,.sw-sheet.sw-nlm-sheet.is-fullscreen,.sw-sheet.sw-kb-sheet.is-fullscreen,.sw-sheet.sw-orig-sheet.is-fullscreen,.sw-sheet.sw-covlib-sheet.is-fullscreen,.sw-sheet.sw-fmt-sheet.is-fullscreen,.sw-sheet.sw-pdeps-sheet.is-fullscreen{width:100vw;max-width:100vw;height:calc(100vh - 44px);max-height:calc(100vh - 44px);border-radius:0;border-left:none;border-right:none;border-bottom:none}
.sw-sheet.sw-covlib-sheet>.sw-sheet-h{gap:10px;padding:9px 16px;flex-wrap:nowrap;overflow:visible}
.sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-sheet-t,.sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-badge{white-space:nowrap;flex:none}
.sw-sheet.sw-covlib-sheet>.sw-sheet-b{padding:0;overflow:hidden;display:flex;flex-direction:column}
.sw-covlib-headr,.sw-covlib-hacts{display:flex;align-items:center;gap:var(--sw-bar-gap,6px);flex-wrap:nowrap;flex:none;white-space:nowrap}
.sw-covlib-hacts .sw-btn,.sw-covlib-hacts .sw-mini{height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);white-space:nowrap;flex-shrink:0}
.sw-covlib-col{position:relative;flex:1;min-width:0;display:flex;flex-direction:column;overflow:hidden}
.sw-covlib-subbar{flex:none;height:var(--sw-pane-hd-h,48px);min-height:var(--sw-pane-hd-h,48px);padding:0 16px;background:#fff;border-bottom:1px solid var(--sw-line);display:flex;align-items:center;box-sizing:border-box}
.sw-covlib-ribbon{height:40px;min-height:40px;max-height:40px;padding:0 16px;background:#f8fafc;border-bottom:1px solid #e2e8f0;display:flex;align-items:center;gap:8px;flex:none;box-sizing:border-box;overflow:hidden;font-family:var(--sw-font-sans);font-size:12.5px}
.sw-covlib-subbar-in{justify-content:space-between;gap:10px}
.sw-covlib-subbar-l,.sw-covlib-subbar-r{display:flex;align-items:center;gap:var(--sw-bar-gap,6px);flex:none;min-width:0}
.sw-covlib-subbar-r .sw-nlm-vseg button:disabled{opacity:.45;cursor:not-allowed}
.sw-btn.sw-btn-ai,.sw-mini.sw-btn-ai{background:var(--sw-btn-bg);border-color:var(--sw-btn-bd);color:var(--sw-btn-fg)}
.sw-btn.sw-btn-ai:hover:not(:disabled),.sw-mini.sw-btn-ai:hover:not(:disabled){background:var(--sw-btn-hov-bg);border-color:var(--sw-btn-hov-bd);color:var(--sw-btn-hov-fg)}
.sw-deliv-expwrap{position:relative;display:inline-flex;align-items:center}
.sw-deliv-expmenu{position:fixed;min-width:168px;background:#fff;border:1px solid #e2e8f0;border-radius:8px;box-shadow:0 8px 24px rgba(15,23,42,.14);padding:4px;z-index:82;display:flex;flex-direction:column;gap:2px}
.sw-deliv-expitem{display:flex;align-items:center;gap:8px;width:100%;text-align:left;border:none;background:transparent;color:var(--sw-ink);font:inherit;font-size:12.5px;padding:7px 10px;border-radius:6px;cursor:pointer;white-space:nowrap}
.sw-deliv-expitem:hover:not(:disabled){background:#f1f5f9;color:#0f172a}
.sw-deliv-expitem:disabled{opacity:.5;cursor:not-allowed}
.sw-covlib{position:relative;display:flex;flex:1;min-height:0;height:100%;overflow:hidden}
.sw-covlib-left{flex:0 0 272px;min-width:244px;display:flex;flex-direction:column;min-height:0;background:var(--sw-pane-side);border-right:1px solid var(--sw-line)}
.sw-covlib-left.is-in-drawer{flex:1 1 auto;width:100%;min-width:0;max-height:none;height:100%;border-right:none;border-bottom:none}
.sw-covlib-drawerhd{display:flex;align-items:center;gap:6px;padding:8px 10px 8px 12px;border-bottom:1px solid #e5e7eb;background:#fff;flex:none}
.sw-covlib-drawertitle{font-size:14px;font-weight:700;color:#0f172a;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-covlib-listtog.on{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-covlib-list{flex:1 1 auto;overflow-x:hidden;overflow-y:auto;scrollbar-gutter:stable;padding:8px;display:flex;flex-direction:column;gap:4px;min-height:0;box-sizing:border-box}
.sw-covlib-row{display:flex;flex-direction:column;align-items:stretch;gap:6px;width:100%;text-align:left;font:inherit;padding:9px 10px 9px 12px;border:1px solid transparent;border-radius:7px;background:transparent;cursor:pointer;color:var(--sw-ink);min-width:0;box-sizing:border-box;transition:background-color .12s,border-color .12s}
.sw-covlib-row:hover{background:#f1f5f9;border-color:#e2e8f0}
.sw-covlib-row.on{background:#fff;border-color:#bfdbfe;box-shadow:inset 3px 0 0 #2563eb,0 1px 3px rgba(15,23,42,.06)}
.sw-covlib-row.on .sw-covlib-rt{color:#1d4ed8;font-weight:600}
.sw-covlib-rmain{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}
.sw-covlib-rhead{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0}
.sw-covlib-rt{flex:1 1 auto;min-width:0;font-size:13.5px;font-weight:500;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-covlib-rbadge{flex:none;font-size:11px;line-height:1.4;padding:1px 6px;white-space:nowrap}
.sw-covlib-rsub{font-size:12px;color:var(--sw-mut,#64748b);line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-input.sw-covlib-rowin{width:100%;height:26px;padding:2px 6px;font-size:13px;font-weight:600;box-sizing:border-box}
.sw-covlib-rowacts{display:flex;align-items:center;justify-content:flex-start;flex-wrap:wrap;gap:6px;flex:none;border-top:1px solid #f1f5f9;padding-top:7px;margin-top:2px}
.sw-covlib-row.on .sw-covlib-rowacts{border-top-color:#e2e8f0}
.sw-cov-edtbl.active{outline:var(--sw-flt-active-outline);outline-offset:3px;border-radius:4px;cursor:default;overflow:visible}
.sw-covlib-main{flex:1;min-width:0;display:flex;flex-direction:column;overflow:hidden;background:#eef1f5}
.sw-covlib-canvas{flex:1;min-height:0;overflow:auto;padding:16px 20px 28px;display:flex;flex-direction:column;gap:12px;box-sizing:border-box}
.sw-covlib-canvas:not(.is-overlay):not(.is-empty){background:var(--sw-paper-stage,#ebeef3)}
.sw-covlib-canvas.is-overlay,.sw-covlib-canvas.is-empty{background:transparent}
.sw-covlib-canvas .sw-covdesk{background:transparent;border:none;border-radius:0;padding:4px 0 12px}
.sw-covlib-delbar{display:flex;flex-direction:column;gap:8px;border:1px solid #fecaca;background:#fef2f2;color:#991b1b;border-radius:8px;padding:10px 12px;font-size:13px;line-height:1.55}
.sw-covlib-dirtybar{display:flex;flex-direction:column;gap:8px;border:1px solid #fde68a;background:#fffbeb;color:#92400e;border-radius:8px;padding:10px 12px;font-size:13px;line-height:1.55}
.sw-covlib-delacts{display:flex;align-items:center;gap:8px;justify-content:flex-end}
.sw-twb-warnbar{flex:none;border:1px solid #fde68a;background:#fffbeb;color:#92400e;border-radius:8px;overflow:hidden;box-sizing:border-box}
.sw-twb-warnbar-h{display:flex;align-items:center;gap:8px;min-height:32px;padding:4px 10px;font-size:12.5px;line-height:1.35;min-width:0;box-sizing:border-box}
.sw-twb-warnbar-h.clickable{cursor:pointer;user-select:none}
.sw-twb-warnbar-h.clickable:hover{background:#fef3c7}
.sw-twb-warnbar-sum{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
.sw-twb-warnbar-tog{flex:none;border:1px solid #fcd34d;background:#fff;color:#92400e;border-radius:6px;height:22px;padding:0 8px;font:inherit;font-size:11.5px;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer;box-sizing:border-box}
.sw-twb-warnbar-tog:hover{background:#fef3c7;border-color:#f59e0b}
.sw-twb-warnbar-b{padding:6px 10px 8px;border-top:1px solid rgba(180,83,9,.14);background:#fff;color:#78350f;font-size:12.5px;line-height:1.55;max-height:180px;overflow-y:auto;display:flex;flex-direction:column;gap:2px}
.sw-twb-warnbar-item{white-space:pre-wrap;word-break:break-word}
.sw-cov-split-r{display:flex;flex-direction:column;gap:6px;min-width:0;max-height:74vh;overflow:auto;scroll-behavior:smooth}
.sw-cov-edblock{position:relative;border-radius:4px;outline:1.5px solid transparent;outline-offset:3px;transition:outline-color .12s,background-color .12s;cursor:text;pointer-events:auto}
.sw-cov-edblock:hover{outline:1.5px dashed #93c5fd}
.sw-cov-edblock.active{outline:var(--sw-flt-active-outline);outline-offset:3px;background:transparent}
.sw-cov-edwrap{position:relative;border-radius:4px;outline:var(--sw-flt-active-outline);outline-offset:3px;background:transparent;padding:0;overflow:visible}
.sw-cov-edwrap.is-live{outline:1.5px solid #2563eb;background:transparent}
.sw-cov-liveedit{outline:none;cursor:text;user-select:text;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;min-height:1em}
.sw-cov-liveedit.is-inline{display:inline;min-height:0}
.sw-cov-livevar{display:inline;font:inherit;color:inherit;letter-spacing:inherit;line-height:inherit;background:transparent;border:none;border-bottom:1px solid transparent;padding:0;margin:0;cursor:text;border-radius:0;transition:border-color .12s,background-color .12s}
.sw-cov-edblock:hover .sw-cov-livevar,.sw-cov-edwrap.active .sw-cov-livevar,.sw-cov-livevar:hover{border-bottom:1px dashed rgba(37,99,235,0.45)}
.sw-cov-livevar:hover{background:rgba(37,99,235,0.06)}
.sw-cov-livevar.is-missing{color:#b45309}
.sw-cov-varctx{position:fixed;z-index:10050;min-width:196px;max-width:280px;background:#fff;border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 10px 28px rgba(15,23,42,.18);padding:4px;font-family:var(--sw-font-sans);font-size:12.5px;color:#0f172a}
.sw-cov-varctx-hd{padding:5px 8px 6px;border-bottom:1px solid #f1f5f9;margin-bottom:3px;font-size:11.5px;color:var(--sw-mut,#64748b);line-height:1.4;word-break:break-all}
.sw-cov-varctx-hd strong{display:block;color:#1e293b;font-weight:600;margin-bottom:1px}
.sw-cov-varctx-btn{width:100%;display:flex;align-items:center;gap:6px;padding:6px 8px;border:none;border-radius:6px;background:transparent;color:#0f172a;font-size:12.5px;text-align:left;cursor:pointer;font-family:inherit}
.sw-cov-varctx-btn:hover{background:#eff6ff;color:#1d4ed8}
.sw-cov-livetoast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:12500;background:rgba(15,23,42,.92);color:#fff;padding:8px 16px;border-radius:999px;font-size:12.5px;line-height:1.4;box-shadow:0 8px 24px rgba(15,23,42,.24);pointer-events:none;font-family:var(--sw-font-sans);white-space:nowrap}
.sw-cov-edbar{flex-wrap:wrap;max-width:min(720px,calc(100vw - 24px))}
.sw-cov-edbtn{height:var(--sw-flt-btn-h);border:1px solid transparent;background:transparent;color:var(--sw-ink);border-radius:6px;padding:0 7px;font-size:var(--sw-flt-fs);line-height:1;cursor:pointer;font-family:inherit;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center}
.sw-cov-edbtn:hover{background:#f1f5f9;border-color:#e2e8f0}
.sw-cov-edbtn.on{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8;font-weight:600}
.sw-cov-edbtn.danger{color:#dc2626}
.sw-cov-edbtn.danger:hover{background:#fee2e2;border-color:#fca5a5;color:#b91c1c}
.sw-cov-edsep{width:1px;height:14px;background:#e2e8f0;margin:0 2px;flex:none}
.sw-cov-edlbl{font-size:var(--sw-flt-fs);color:var(--sw-mut,#64748b);padding:0 3px;white-space:nowrap}
.sw-cov-edsel{height:var(--sw-flt-btn-h);border-radius:6px;border:1px solid #e2e8f0;background:#fff;color:var(--sw-ink);font-size:var(--sw-flt-fs);padding:0 6px;cursor:pointer;max-width:150px}
.sw-cov-edsel:hover{background:#f8fafc;border-color:#cbd5e1}
.sw-cov-ednum{width:54px;height:var(--sw-flt-btn-h);border-radius:6px;border:1px solid #e2e8f0;background:#fff;color:var(--sw-ink);font-size:var(--sw-flt-fs);padding:0 5px;text-align:center}
.sw-cov-edinput{width:100%;box-sizing:border-box;border:none;outline:none;background:transparent;color:#111827;font-family:inherit;padding:0;margin:0}
.sw-cov-edarea{width:100%;box-sizing:border-box;border:none;outline:none;resize:none;overflow:hidden;background:transparent;color:#111827;font-family:inherit;padding:0;margin:0;display:block;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere}
.sw-cov-edblank{position:relative;border-radius:4px;outline:1px dashed transparent;cursor:pointer;transition:outline-color .12s,background-color .12s}
.sw-cov-edblank.active{outline-color:#93c5fd;background:rgba(239,246,255,.35)}
.sw-cov-blankbar{position:absolute;right:6px;top:50%;transform:translateY(-50%);display:none;align-items:center;gap:3px;background:var(--sw-flt-bg);color:var(--sw-ink);border:1px solid var(--sw-flt-bd);border-radius:var(--sw-flt-radius);padding:2px 5px;box-shadow:var(--sw-flt-shadow);font-family:var(--sw-font-sans);z-index:10}
.sw-cov-edblank.active .sw-cov-blankbar{display:flex}
@media (hover:hover) and (pointer:fine){
  .sw-cov-edblank:hover{outline-color:#93c5fd;background:rgba(239,246,255,.35)}
  .sw-cov-edblank:hover .sw-cov-blankbar{display:flex}
}
.sw-cov-edtbl{position:relative;border-radius:3px;outline:1.5px solid transparent;cursor:pointer;transition:outline-color .12s,background-color .12s}
.sw-cov-edtbl:hover{outline:1.5px dashed #2563eb;background:rgba(239,246,255,.32)}
.sw-cov-edtbl-tag{position:absolute;top:-11px;right:6px;display:none;background:#2563eb;color:#fff;font-size:11px;line-height:1.4;padding:1px 8px;border-radius:999px;font-family:var(--sw-font-sans);box-shadow:0 2px 6px rgba(37,99,235,.25);z-index:5}
.sw-cov-edtbl:hover .sw-cov-edtbl-tag{display:inline-block}
.sw-covslot-wrap{display:flex;flex-direction:column;align-items:center;gap:6px;flex:none}
.sw-cov-pageadd{display:flex;align-items:center;justify-content:center;gap:6px;opacity:.42;transition:opacity .15s;font-family:var(--sw-font-sans)}
.sw-covslot-wrap:hover .sw-cov-pageadd,.sw-cov-pageadd:hover{opacity:1}
.sw-cov-pageadd .sw-cov-edbtn{background:#fff;color:var(--sw-ink2,#475569);border-color:#cbd5e1;box-shadow:0 1px 2px rgba(15,23,42,.05)}
.sw-cov-pageadd .sw-cov-edbtn:hover{background:#f8fafc;border-color:#cbd5e1;color:#0f172a}
.sw-cov-empty-page{padding:28px 12px;text-align:center;color:#94a3b8;font-size:13px;font-family:var(--sw-font-sans);border:1px dashed #cbd5e1;border-radius:6px}
.sw-covbadge.act{pointer-events:auto;cursor:pointer;color:#1d4ed8;border-color:#bfdbfe;background:rgba(239,246,255,.95)}
.sw-covbadge.act:hover{background:#dbeafe}
.sw-covbadge.act.custom{background:#dbeafe;border-color:#60a5fa;color:#1e40af;font-weight:600}
.sw-covbadge.act.danger{color:#b91c1c;border-color:#fecaca;background:rgba(254,242,242,.95)}
.sw-covbadge.act.danger:hover{background:#fee2e2}
.sw-covmar-wrap{position:relative;pointer-events:auto}
.sw-covmar-pop{position:absolute;top:calc(100% + 6px);right:0;z-index:30;width:258px;max-width:calc(100vw - 16px);box-sizing:border-box;padding:10px 12px;background:#fff;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 10px 28px rgba(15,23,42,.18);display:flex;flex-direction:column;gap:8px;pointer-events:auto;color:#0f172a;font-family:var(--sw-font-sans)}
.sw-covmar-head{display:flex;align-items:center;justify-content:space-between;font-size:12px;font-weight:650;color:#1e293b}
.sw-covmar-cw{font-size:11px;font-weight:500;color:var(--sw-mut,#64748b)}
.sw-covmar-presets{display:grid;grid-template-columns:1fr 1fr;gap:5px}
.sw-covmar-preset{padding:4px 6px;border:1px solid #e2e8f0;border-radius:6px;background:#f8fafc;color:#334155;font-size:11px;line-height:1.35;cursor:pointer;text-align:center}
.sw-covmar-preset:hover{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-covmar-preset.on{background:#dbeafe;border-color:#60a5fa;color:#1e40af;font-weight:600}
.sw-covmar-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px 10px}
.sw-covmar-field{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--sw-ink2,#475569)}
.sw-covmar-field span{width:16px;flex:none;text-align:right;font-weight:600}
.sw-covmar-field input{flex:1;min-width:0;height:26px;padding:0 6px;border:1px solid #cbd5e1;border-radius:5px;font-size:12px;color:#0f172a;box-sizing:border-box}
.sw-covmar-field input:focus{outline:none;border-color:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,.15)}
.sw-covmar-foot{display:flex;align-items:center;justify-content:flex-end;gap:6px;padding-top:2px;border-top:1px solid #f1f5f9}
.sw-covmar-btn{padding:4px 10px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#334155;font-size:12px;cursor:pointer}
.sw-covmar-btn:hover{background:#f8fafc}
.sw-covmar-btn.pri{background:var(--sw-pri-bg);border-color:var(--sw-pri-bg);color:#fff;font-weight:600}
.sw-covmar-btn.pri:hover{background:var(--sw-pri-hov)}
@media (max-width:960px){.sw-sheet.sw-covlib-sheet{width:100vw;height:94vh;max-height:96vh;border-radius:8px}}
@media (max-width:760px){
  .sw-covlib{flex-direction:column}
  .sw-covlib-left{flex:none;max-height:32vh;border-right:none;border-bottom:1px solid #e5e7eb}
  .sw-covlib-ribbon{padding:0 10px}
  .sw-covlib-canvas{padding:12px}
}
.sw-sheet-fo{flex:none;padding:9px 16px;border-top:1px solid var(--sw-line);background:#fff}
.sw-sheet-f{display:flex;align-items:center;gap:8px;flex:1;min-width:0}
.sw-sheet-f .sw-btn{flex:none;white-space:nowrap}
.sw-batch{display:flex;flex-direction:column;gap:10px;padding:2px 14px}
.sw-batch .sw-block{margin:0}
.sw-batch-quick{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:48px;padding:8px 12px;border:1px solid var(--sw-line);border-radius:10px;background:#fff;box-sizing:border-box;flex-wrap:wrap}
.sw-batch-quick-l{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}
.sw-batch-quick-t{font-size:13.5px;font-weight:650;color:var(--sw-ink);white-space:nowrap}
.sw-batch-quick-r{display:flex;align-items:center;gap:6px;flex:none;flex-wrap:wrap}
.sw-batch-quick .sw-btn,.sw-batch-tools .sw-btn{height:30px;min-height:30px;padding:0 10px;font-size:12.5px;line-height:1;box-sizing:border-box}
.sw-batch-sec{display:flex;flex-direction:column;gap:8px;align-items:flex-start}
.sw-batch-tools{display:flex;align-items:center;gap:6px;flex-wrap:wrap;width:100%}
.sw-batch-foldgrp{display:inline-flex;align-items:center;gap:4px;flex:none}
.sw-input.sw-batch-q{flex:1 1 180px;min-width:0;width:auto;height:30px;min-height:30px;padding:0 10px;font-size:13px;box-sizing:border-box}
.sw-batch-cnt{font-size:12px;color:var(--sw-mut);font-variant-numeric:tabular-nums;white-space:nowrap;flex:none}
.sw-batch-list{width:100%;min-height:280px;max-height:46vh;overflow:auto;border:1px solid var(--sw-line);border-radius:8px;background:#fff;padding:6px 8px;box-sizing:border-box}
.sw-batch-mod{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:650;color:var(--sw-ink);padding:5px 6px 5px 4px;border-radius:6px;cursor:pointer;user-select:none;min-width:0;box-sizing:border-box;transition:background-color .1s}
.sw-batch-mod:hover{background:var(--sw-soft)}
.sw-batch-caret{flex:none;width:14px;display:inline-flex;align-items:center;justify-content:center;font-size:11px;color:var(--sw-mut)}
.sw-batch-mod-chk{margin:0;flex:none;cursor:pointer}
.sw-batch-mod-t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-batch-mod-cnt{flex:none;font-size:11.5px;font-weight:500;line-height:1.3;padding:1px 6px;border-radius:999px;background:rgba(15,23,42,.05);color:var(--sw-mut);font-variant-numeric:tabular-nums}
.sw-batch-mod-cnt.has-sel{background:rgba(37,99,235,.12);color:#1d4ed8;font-weight:600}
.sw-batch-num{flex:none;font:500 12px/1.4 var(--sw-font-mono);color:var(--sw-mut);font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-batch-num.is-mod{color:var(--sw-ink);font-weight:600}

/* ==== 5. 批处理、运行日志与上游受影响审计 ==== */
.sw-batch-row{display:flex;align-items:center;gap:7px;padding:4px 6px;border-radius:6px;cursor:pointer;min-width:0;box-sizing:border-box}
.sw-batch-row:hover{background:var(--sw-soft)}
.sw-batch-row.is-merged .sw-batch-t{font-weight:550}
.sw-batch-row input[type=checkbox]{margin:0;flex:none}
.sw-batch-t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}
.sw-batch-s{flex:none;font-size:12px;color:var(--sw-mut)}
.sw-footl{flex:1 1 auto;font-size:13px;color:var(--sw-mut);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-footl b{font-weight:650;color:var(--sw-ink)}
@media(max-width:720px){
  .sw-fgrid{grid-template-columns:1fr}
  .sw-sheet-f{flex-wrap:wrap;justify-content:flex-end}
  .sw-footl{flex:1 1 100%;white-space:normal;line-height:1.45}
}
.sw-log{--sw-log-gi:16px;height:100%;display:flex;flex-direction:column;min-height:0}
.sw-logh{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:0 14px 4px;flex:none;min-width:0;overflow-wrap:anywhere}
.sw-tabs{display:inline-flex;align-items:center;gap:2px;height:var(--sw-subbar-h,28px);padding:var(--sw-seg-pad,2px);border:none;border-radius:var(--sw-seg-rad,8px);background:var(--sw-seg-bg,#f1f5f9);flex:none;box-sizing:border-box}
.sw-tabs button{display:inline-flex;align-items:center;justify-content:center;height:100%;font:inherit;font-size:12.5px;font-weight:500;padding:0 10px;border:none;border-radius:var(--sw-seg-item-rad,6px);background:transparent;cursor:pointer;color:var(--sw-seg-fg,#64748b);line-height:1;white-space:nowrap;transition:background .12s ease,color .12s ease,box-shadow .12s ease}
.sw-tabs button:hover:not(.on):not(.active):not(:disabled){background:rgba(255,255,255,.55);color:#0f172a}
.sw-tabs button.on,.sw-tabs button.active{background:var(--sw-seg-on-bg,#ffffff);color:var(--sw-seg-on-fg,#0f172a);font-weight:600;box-shadow:var(--sw-seg-on-shadow,0 1px 2px rgba(15,23,42,.08))}
.sw-check{display:inline-flex;align-items:center;gap:5px;font-size:13px;color:var(--sw-mut);cursor:pointer;user-select:none}
.sw-check input{margin:0}
.sw-logsum{padding:2px 14px 7px;font-size:13px;color:var(--sw-mut);font-variant-numeric:tabular-nums;border-bottom:1px solid var(--sw-hairline);flex:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-logh-tip{font-size:12px;color:var(--sw-mut);opacity:.78;white-space:nowrap}
.sw-logbody{flex:1;min-height:0;overflow:auto;padding:3px 8px 6px}
.sw-empty{padding:16px 8px;font-size:13.5px;color:var(--sw-mut)}
.sw-lerr{padding:10px 8px;font-size:13.5px;color:#991b1b;white-space:pre-wrap}
.sw-laff-h{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1.05fr) minmax(110px,0.85fr) 74px 16px;column-gap:8px;align-items:center;height:28px;padding:0 6px;background:#fafbfc;border-bottom:1px solid var(--sw-hairline);color:var(--sw-mut);font-size:12px;font-weight:500;position:sticky;top:0;z-index:2}
.sw-laff-h>span,.sw-laff-r>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-laff-r{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1.05fr) minmax(110px,0.85fr) 74px 16px;column-gap:8px;align-items:center;min-height:36px;padding:0 6px;border-bottom:1px solid var(--sw-hairline);font-size:13px}
.sw-laff-r:last-child{border-bottom:none}
.sw-laff-r.click{cursor:pointer;border-radius:6px;transition:background .12s ease}
.sw-laff-r.click:hover{background:var(--sw-soft)}
.sw-laff-ti{color:var(--sw-ink)}
.sw-laff-num{display:inline-block;margin-right:6px;font:12px/1.4 var(--sw-font-mono);color:var(--sw-mut);font-variant-numeric:tabular-nums;opacity:.85}
.sw-laff-up{color:var(--sw-mut)}
.sw-laff-v{color:var(--sw-mut);font-variant-numeric:tabular-nums}
.sw-laff-d{display:inline-flex;align-items:center;justify-content:center;justify-self:center;max-width:100%;box-sizing:border-box;text-align:center;border:1px solid transparent;border-radius:6px;padding:2px 8px;font-size:12px;font-weight:500;line-height:1.35;background:rgba(15,23,42,.05);color:var(--sw-mut,#64748b)}
.sw-laff-k-content{background:rgba(220,38,38,.09);border-color:transparent;color:#dc2626}
.sw-laff-k-missing{background:rgba(217,119,6,.11);border-color:transparent;color:#b45309}
.sw-laff-go{text-align:right;font-size:15px;line-height:1;color:var(--sw-mut);opacity:.38;transition:opacity .12s ease,color .12s ease,transform .12s ease;user-select:none}
.sw-laff-r.click:hover .sw-laff-go{opacity:.95;color:var(--sw-ink);transform:translateX(1px)}
.sw-laff-unreg-list{margin-top:10px;opacity:.92}
.sw-laff-unreg-list:first-child{margin-top:0}
.sw-laff-unreg-toggle{display:inline-flex;align-items:center;gap:4px;border:none;border-radius:6px;background:transparent;color:var(--sw-mut);font:inherit;font-size:12px;line-height:1.4;padding:3px 8px;cursor:pointer;opacity:.85;transition:background .12s ease,color .12s ease,opacity .12s ease}
.sw-laff-unreg-toggle:hover,.sw-laff-unreg-toggle.is-open{background:var(--sw-soft);color:var(--sw-ink);opacity:1}
.sw-alert-banner{margin:0 12px 8px;padding:8px 10px;border-radius:8px;min-width:0;max-width:100%;box-sizing:border-box;overflow-wrap:anywhere;word-break:break-word}
.sw-alert-warning{border:1px solid #fde68a;background:#fffbeb;color:#92400e}
.sw-alert-banner.sw-rl-cmp-notice{display:flex;align-items:center;justify-content:center;text-align:center;flex:none;width:100%;margin:0;padding:6px 14px;border-radius:0;border-left:none;border-right:none;border-top:none;border-bottom:1px solid #fde68a;background:#fffbeb;color:#92400e;font-size:12.5px;font-weight:500;line-height:1.45}
.sw-alert-error{border:1px solid #fecaca;background:#fef2f2;color:#991b1b}
.sw-alert-info{border:1px solid #bfdbfe;background:#eff6ff;color:#1e40af}
.sw-alert-h{font-size:13.5px;font-weight:600;margin-bottom:4px}
.sw-lwarn{margin:0 12px 8px;padding:8px 10px;border:1px solid #fde68a;background:#fffbeb;border-radius:8px;min-width:0;max-width:100%;box-sizing:border-box;overflow-wrap:anywhere;word-break:break-word}
.sw-lwarn-i{font-size:13px;line-height:1.7;color:#92400e;overflow-wrap:anywhere;word-break:break-word}
.sw-lrow{border-bottom:1px solid var(--sw-hairline)}
.sw-lrow:last-child{border-bottom:none}
.sw-lwarn.hl{border-color:#f59e0b;box-shadow:0 0 0 3px rgba(245,158,11,.18);background:#fef3c7}
.sw-lwarn-i.hl{background:#fde68a;border-radius:4px;padding:0 4px}
.sw-lhead{display:grid;align-items:center;height:26px;padding:0 6px;background:#fafbfc;border-bottom:1px solid var(--sw-hairline);color:var(--sw-mut);font-size:12px;font-weight:500;position:sticky;top:0;z-index:2}
.sw-lhead>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-lrow-h{display:grid;align-items:center;min-height:34px;padding:0 6px;border-radius:5px;cursor:pointer;user-select:none;min-width:0}
.sw-lrow-h>span{min-width:0}
.sw-lrow-h:hover{background:var(--sw-soft)}
.sw-lrow-h.static{cursor:default}
.sw-lrow-h.static:hover{background:none}
.sw-lrow.hit .sw-lrow-h{background:#fff7ed;box-shadow:inset 2px 0 0 #f59e0b}
.sw-lgrid-units{grid-template-columns:minmax(0,1fr) 64px 106px 96px 46px minmax(0,1fr);column-gap:6px}
.sw-lgrid-events{grid-template-columns:8px 96px 110px minmax(150px,1fr) 82px 46px minmax(90px,1fr);column-gap:6px}
.sw-lc-dot{display:flex;justify-content:center}
.sw-lunit{display:flex;align-items:center;gap:6px;min-width:0;padding-left:calc(var(--sw-log-gi) * var(--sw-log-lv,0))}
.sw-lgrp{display:flex;align-items:center;gap:6px;min-height:30px;margin-top:3px;padding:2px 6px 2px calc(6px + var(--sw-log-gi) * var(--sw-log-lv,0));border:none;border-radius:5px;background:#f6f7f9;cursor:pointer;user-select:none;min-width:0}
.sw-lgrp:hover{background:#eceff3}
.sw-lgrp-t{font-size:13px;font-weight:650;color:var(--sw-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-lgrp-n{margin-left:auto;flex:none;font-size:12px;color:var(--sw-mut);font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-lgrp.bad{background:#fff7ed}
.sw-lgrp.bad .sw-lgrp-t{color:#9a3412}
.sw-lgrp.bad .sw-lgrp-n{color:#b45309}
.sw-lid{display:flex;align-items:center;gap:6px;margin:3px 0 6px;font-size:12.5px;color:var(--sw-mut);min-width:0}
.sw-lid-k{flex:none;font-size:12px;color:var(--sw-mut)}
.sw-lid-v{font:12.5px/1.5 var(--sw-font-mono);padding:1px 6px;border:1px solid var(--sw-line);border-radius:4px;background:#fff;color:var(--sw-ink);user-select:all;overflow:hidden;text-overflow:ellipsis}
.sw-lid-c{flex:none;font:inherit;font-size:12px;padding:0 6px;border:1px solid var(--sw-line);border-radius:4px;background:#fff;color:var(--sw-accent);cursor:pointer}
.sw-lid-c:hover{background:var(--sw-soft)}
.sw-lmeta{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12.5px;color:var(--sw-mut);margin:4px 0 6px}
.sw-lmeta-k{flex:none}
.sw-lmeta-v{font:12.5px/1.5 var(--sw-font-mono);color:#4b5563;word-break:break-all}
.sw-lrow-ti{flex:1;min-width:0;font-size:13.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-ltime{font:12px/1.5 var(--sw-font-mono);color:#4b5563;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-ldur{font:12px/1.5 var(--sw-font-mono);color:#4b5563;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.sw-lwhy{font-size:12.5px;color:var(--sw-mut);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-lwhy.muted{color:#9ca3af}
.sw-lwhy-box{margin:4px 0 7px;padding:6px 8px;border-radius:6px;background:#f8fafc;border:1px solid #eef0f4;font-size:12.5px;line-height:1.65;color:#374151}
.sw-lwhy-box.muted{color:#6b7280;background:#fafafa}
.sw-lwhy-k{display:inline-block;font-size:11.5px;font-weight:600;color:var(--sw-mut);margin-bottom:2px}
.sw-lwhy-v{white-space:pre-wrap;word-break:break-word}
.sw-lkind{display:inline-block;max-width:100%;font-size:12px;padding:0 5px;border:1px solid var(--sw-line);border-radius:4px;background:#fff;color:#374151;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:middle}
.sw-lbd{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;height:20px;max-width:100%;padding:0 6px;border-radius:4px;border:1px solid #e5e7eb;background:#f9fafb;color:#4b5563;font-size:12px;line-height:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-lbd.gray{color:#4b5563;border-color:#e5e7eb;background:#f9fafb}
.sw-lbd.muted{color:#9ca3af;border-color:#eef0f4;background:#fafafa}
.sw-lbd.green{color:var(--sw-done);border-color:#a7f3d0;background:#ecfdf5}
.sw-lbd.yellow{color:var(--sw-rework);border-color:#fde68a;background:#fffbeb}
.sw-lbd.blue{color:var(--sw-writing);border-color:#bfdbfe;background:#eff6ff}
.sw-lbd.red{color:var(--sw-blocked);border-color:#fecaca;background:#fef2f2}
.sw-lwarn-ids{display:flex;flex-wrap:wrap;gap:4px;margin:4px 0 1px}
.sw-lwarn-id{font:12px/1.6 var(--sw-font-mono);padding:0 5px;border:1px solid #fcd34d;border-radius:4px;background:#fff;color:#92400e;cursor:pointer}
.sw-lwarn-id:hover{background:#fef3c7;border-color:#f59e0b}
.sw-lwarn-gap{font-size:12.5px;line-height:1.6;color:#a16207;margin-top:5px;border-top:1px dashed #fde68a;padding-top:4px}
.sw-ldet{padding:2px 6px 9px calc(6px + var(--sw-log-gi) * var(--sw-log-lv,1));min-width:0}
.sw-ldet-ev{padding-left:20px}
.sw-ldet-h{font-size:12px;color:var(--sw-mut);margin:2px 0 3px}
.sw-ldet-e{font-size:13px;color:var(--sw-mut)}
.sw-latts{display:flex;flex-direction:column;border-left:2px solid #eef0f4;padding-left:8px;margin-left:2px}
.sw-latt{display:grid;grid-template-columns:96px 46px 82px minmax(120px,1fr);column-gap:6px;align-items:center;min-height:26px;min-width:0;font-size:13px;color:var(--sw-mut)}
.sw-latt-t{font:12px/1.5 var(--sw-font-mono);color:var(--sw-mut);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-latt-d{font:12px/1.5 var(--sw-font-mono);color:#4b5563;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.sw-latt-r{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-lrev{margin-top:9px;border:1px solid var(--sw-line);border-radius:8px;background:#fcfcfd;padding:6px 8px 2px;min-width:0}
.sw-lrev-h{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--sw-mut);margin-bottom:6px}
.sw-lrev-h b{font-size:13px;font-weight:600;color:var(--sw-ink)}
.sw-lrev-h .n{font-variant-numeric:tabular-nums}
.sw-lrev-tog{margin-left:auto;border:none;background:none;color:var(--sw-accent);font-size:12px;cursor:pointer;padding:0 2px;white-space:nowrap}
.sw-lrev-tog:hover{text-decoration:underline}
.sw-lrev-i{background:#fff;border:1px solid var(--sw-line);border-radius:6px;padding:5px 8px 6px;margin-bottom:6px;min-width:0}
.sw-lrev-top{display:flex;align-items:center;gap:6px;min-width:0}
.sw-lrev-num{flex:none;font:12px/1.6 var(--sw-font-mono);color:var(--sw-mut)}
.sw-lrev-w{flex:none;max-width:46%;font-size:12px;padding:0 5px;border-radius:3px;background:#f3f4f6;color:#4b5563;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-lrev-body{position:relative;min-width:0}
.sw-lrev-i.clip .sw-lrev-body{max-height:calc(1.75em * 3);overflow:hidden}
.sw-lrev-i.clip .sw-lrev-body::after{content:"";position:absolute;left:0;right:0;bottom:0;height:1.75em;background:linear-gradient(rgba(255,255,255,0),#fff)}
.sw-lrev-x{max-width:100%;font-size:13.5px;line-height:1.75;color:#1f2937;white-space:pre-wrap;word-break:break-word}
.sw-lrev-f{margin-top:4px;font-size:13px;line-height:1.7;color:#4b5563}
.sw-lrev-f ol{margin:2px 0 0;padding-left:18px}
.sw-lrev-f li{line-height:1.75}
.sw-lhuman{font-size:12.5px;color:var(--sw-mut);margin-top:7px}
.sw-pager{display:flex;align-items:center;gap:8px;padding:7px 14px 0;border-top:1px solid var(--sw-hairline);flex:none}
.sw-pager-n{font-size:13px;color:var(--sw-mut);font-variant-numeric:tabular-nums}
.sw-pager .sw-btn{padding:2px 9px}
@media(max-width:900px){
  .sw-lhead,.sw-lc-time,.sw-lc-dur,.sw-lc-why{display:none}
  .sw-lgrid-units{grid-template-columns:minmax(0,1fr) 60px minmax(72px,auto)}
  .sw-lgrid-events{grid-template-columns:8px 96px minmax(110px,1fr) minmax(72px,auto)}
  .sw-ldet{padding-left:calc(6px + var(--sw-log-gi) * var(--sw-log-lv,1))}
  .sw-latt{grid-template-columns:110px 42px 50px minmax(90px,1fr)}
}
@media(max-width:720px){
  .sw-log{--sw-log-gi:8px}
  .sw-lgrp{gap:4px}
}
.sw-depsbd{display:inline-flex;align-items:center;flex:none;font-size:12px;line-height:1.5;height:18px;padding:0 6px;border-radius:999px;border:1px solid #fecaca;background:#fef2f2;color:#b91c1c;white-space:nowrap}
.sw-depsbd.soft{border-style:dashed;border-color:#fecaca;background:#fff7f7;color:#9a3412}
.sw-depsbar{display:flex;flex-direction:column;gap:6px;flex:none;margin:8px 12px 4px;padding:8px 10px 8px 12px;background:#f0f7ff;border:1px solid #dbeafe;border-radius:8px;box-sizing:border-box}
.sw-depsbar-top{display:flex;align-items:center;gap:6px;min-width:0}
.sw-depsbar-ico{flex:none;color:#2563eb;display:block}
.sw-depsbar-main{color:#0f172a;font-weight:500;font-size:13px;line-height:1.4;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-depsbar-acts{display:flex;align-items:center;gap:8px;flex:none;flex-wrap:wrap}
.sw-depsbar-btn,.sw-depsbar-pri{display:inline-flex;align-items:center;justify-content:center;height:26px;min-height:26px;padding:0 10px;border-radius:6px;font:inherit;font-size:12.5px;line-height:1;white-space:nowrap;cursor:pointer;box-sizing:border-box}
.sw-depsbar-btn{background:#fff;border:1px solid #e2e8f0;color:#334155;box-shadow:none}
.sw-depsbar-btn:hover{background:#f8fafc;border-color:#cbd5e1;color:#0f172a}
.sw-depsbar-btn.on,.sw-depsbar-btn.on:hover{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8;box-shadow:inset 0 1px 2px rgba(37,99,235,.12)}
.sw-depsbar-pri{background:var(--sw-danger-bg,#dc2626);border:1px solid var(--sw-danger-bg,#dc2626);color:#fff;font-weight:600;box-shadow:none}
.sw-depsbar-pri:hover:not(:disabled){background:var(--sw-danger-hov,#b91c1c);border-color:var(--sw-danger-hov,#b91c1c);color:#fff}
.sw-depsbar-pri:disabled,.sw-depsbar-pri:disabled:hover{background:var(--sw-danger-bg,#dc2626);border-color:var(--sw-danger-bg,#dc2626);color:#fff;opacity:.48;cursor:not-allowed;box-shadow:none}
.sw-depsbar-x{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;min-width:24px;min-height:24px;padding:0;margin-left:auto;border:none;border-radius:6px;background:transparent;color:var(--sw-mut,#64748b);font-size:16px;line-height:1;cursor:pointer;box-sizing:border-box;flex:none}
.sw-depsbar-x:hover{background:rgba(15,23,42,.06);color:#334155}
@container sw-main (min-width:460px){
  .sw-depsbar{flex-direction:row;align-items:center;gap:8px;padding:7px 10px 7px 12px}
  .sw-depsbar-top{display:contents}
  .sw-depsbar-main{flex:1 1 auto;min-width:0}
  .sw-depsbar-acts{order:2;flex-wrap:nowrap;gap:6px}
  .sw-depsbar-x{order:9;margin-left:auto}
}
/* Prompt 710：目录树浮岛顶部直白运行异常与未填前置表单提醒条（与 .sw-depsbar 同体系、三套语义色阶） */
.sw-runbar{display:flex;flex-direction:column;gap:6px;flex:none;margin:8px 12px 4px;padding:8px 10px 8px 12px;border:1px solid transparent;border-radius:8px;box-sizing:border-box;min-width:0}
.sw-runbar.is-blocked{background:#fef2f2;border-color:#fecaca;color:#991b1b}
.sw-runbar.is-stale{background:#fffbeb;border-color:#fde68a;color:#92400e}
.sw-runbar.is-form{background:#eff6ff;border-color:#bfdbfe;color:#1e40af}
.sw-runbar-top{display:flex;align-items:flex-start;gap:6px;min-width:0}
.sw-runbar-ico{flex:none;display:block;margin-top:2px}
.sw-runbar.is-blocked .sw-runbar-ico{color:#dc2626}
.sw-runbar.is-stale .sw-runbar-ico{color:#d97706}
.sw-runbar.is-form .sw-runbar-ico{color:#2563eb}
.sw-runbar-main{color:inherit;font-weight:500;font-size:12.5px;line-height:1.45;flex:1;min-width:0;white-space:normal;overflow-wrap:anywhere}
.sw-runbar-acts{display:flex;align-items:center;gap:6px;flex:none;flex-wrap:wrap}
.sw-runbar-btn,.sw-runbar-pri{display:inline-flex;align-items:center;justify-content:center;height:26px;min-height:26px;padding:0 10px;border-radius:6px;font:inherit;font-size:12.5px;line-height:1;white-space:nowrap;cursor:pointer;box-sizing:border-box}
.sw-runbar-btn{background:#fff;border:1px solid rgba(15,23,42,.14);color:#334155;box-shadow:none}
.sw-runbar-btn:hover{background:#f8fafc;border-color:rgba(15,23,42,.24);color:#0f172a}
.sw-runbar.is-blocked .sw-runbar-pri{background:#dc2626;border:1px solid #dc2626;color:#fff;font-weight:600;box-shadow:none}
.sw-runbar.is-blocked .sw-runbar-pri:hover:not(:disabled){background:#b91c1c;border-color:#b91c1c;color:#fff}
.sw-runbar.is-stale .sw-runbar-pri{background:#b45309;border:1px solid #b45309;color:#fff;font-weight:600;box-shadow:none}
.sw-runbar.is-stale .sw-runbar-pri:hover:not(:disabled){background:#92400e;border-color:#92400e;color:#fff}
.sw-runbar.is-form .sw-runbar-pri{background:#2563eb;border:1px solid #2563eb;color:#fff;font-weight:600;box-shadow:none}
.sw-runbar.is-form .sw-runbar-pri:hover:not(:disabled){background:#1d4ed8;border-color:#1d4ed8;color:#fff}
.sw-runbar-pri:disabled,.sw-runbar-pri:disabled:hover{opacity:.48;cursor:not-allowed;box-shadow:none}
.sw-runbar-x{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;min-width:24px;min-height:24px;padding:0;margin-left:auto;border:none;border-radius:6px;background:transparent;color:inherit;opacity:.72;font-size:16px;line-height:1;cursor:pointer;box-sizing:border-box;flex:none}
.sw-runbar-x:hover{background:rgba(15,23,42,.08);opacity:1}
@container sw-main (min-width:460px){
  .sw-runbar{flex-direction:row;align-items:center;gap:8px;padding:7px 10px 7px 12px}
  .sw-runbar-top{display:contents}
  .sw-runbar-ico{margin-top:0}
  .sw-runbar-main{flex:1 1 auto;min-width:0}
  .sw-runbar-acts{order:2;flex-wrap:nowrap;gap:6px}
  .sw-runbar-x{order:9;margin-left:auto}
}
.sw-setup{padding:22px 18px;display:flex;flex-direction:column;gap:14px}
.sw-setup-t{font-size:17px;font-weight:650}
.sw-setup-d{font-size:14px;color:var(--sw-mut);line-height:1.7}
.sw-field{display:flex;flex-direction:column;gap:5px}
.sw-field label{font-size:13px;color:var(--sw-mut)}
.sw-input{font:inherit;font-size:14.5px;padding:7px 10px;border:1px solid var(--sw-line);border-radius:8px;background:#fff;color:var(--sw-ink);outline:none;box-sizing:border-box}
input.sw-input,select.sw-input{height:34px;padding:0 10px;font-size:13.5px;box-sizing:border-box}
textarea.sw-input{height:auto;padding:7px 10px}
.sw-newrow>.sw-btn,.sw-newrow>.sw-mini,.sw-covimport-row>.sw-btn,.sw-covimport-row>.sw-mini{height:34px;min-height:34px}
.sw-input:focus{border-color:#c7d2fe;box-shadow:0 0 0 3px rgba(37,99,235,.08)}
.sw-hint{font-size:13px;color:var(--sw-mut)}
@keyframes sw-toast-in{from{opacity:0;transform:translate(-50%,-6px)}to{opacity:1;transform:translate(-50%,0)}}
.sw-toast{position:fixed;left:50%;top:64px;bottom:auto;transform:translateX(-50%);background:#111827;color:#fff;font-size:13.5px;padding:7px 14px;border-radius:8px;box-shadow:0 8px 24px rgba(15,23,42,.18);z-index:12500;pointer-events:none;white-space:nowrap;max-width:90vw;overflow:hidden;text-overflow:ellipsis;animation:sw-toast-in .16s ease-out}
.sw-hbtn{width:28px;height:28px;border:none;background:transparent;border-radius:7px;color:var(--dsw-alias-label-secondary,#6b7280);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex:none}
.sw-hbtn:hover{background:var(--dsw-alias-interactive-bg-hover,#f2f3f5);color:var(--dsw-alias-label-primary,#15171c)}
.sw-rel{position:relative;width:100%;height:100%;min-width:0;display:flex;flex-direction:column;min-height:0}
.sw-sheet.sw-transfer-sheet{width:min(720px,92vw);max-width:720px;height:auto;max-height:84vh}
.sw-sheet.sw-transfer-sheet>.sw-sheet-h{gap:10px;padding:10px 16px;flex-wrap:nowrap}
.sw-sheet.sw-transfer-sheet>.sw-sheet-h .sw-sheet-t{white-space:nowrap;flex:none}
.sw-sheet.sw-transfer-sheet>.sw-sheet-b{padding:0;overflow:auto;display:flex;flex-direction:column}
.sw-tr-hacts{display:inline-flex;align-items:center;gap:8px;flex:none}
.sw-tr-body{padding:16px;display:flex;flex-direction:column;gap:14px;overflow:auto;flex:1;box-sizing:border-box}
.sw-tr-card{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:8px;box-sizing:border-box}
.sw-tr-warnbox{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:6px;background:#fffbeb;border:1px solid #f59e0b;font-size:12.5px;color:#92400e}
.sw-tr-sel{width:min(240px,100%);max-width:100%;flex:0 1 240px;min-width:0}
@media (max-width:720px){
  .sw-sheet.sw-transfer-sheet{width:min(720px,96vw);max-height:90vh}
  .sw-sheet.sw-transfer-sheet>.sw-sheet-h{flex-wrap:wrap;align-items:center;gap:8px 6px;padding:10px 12px}
  .sw-sheet.sw-transfer-sheet>.sw-sheet-h>.sw-sheet-t{order:1;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .sw-sheet.sw-transfer-sheet>.sw-sheet-h>.sw-grow{display:none}
  .sw-sheet.sw-transfer-sheet>.sw-sheet-h>.sw-tr-hacts{display:contents}
  .sw-sheet.sw-transfer-sheet>.sw-sheet-h .sw-info-help{order:2;flex:none}
  .sw-sheet.sw-transfer-sheet>.sw-sheet-h>.sw-x{order:3;flex:none}
  .sw-sheet.sw-transfer-sheet>.sw-sheet-h .sw-tr-tabs{order:4;flex:1 0 100%;width:100%;display:flex;overflow-x:auto;-webkit-overflow-scrolling:touch;scrollbar-width:none;box-sizing:border-box}
  .sw-sheet.sw-transfer-sheet>.sw-sheet-h .sw-tr-tabs::-webkit-scrollbar{display:none}
  .sw-sheet.sw-transfer-sheet>.sw-sheet-h .sw-tr-tabs>button{flex:1 0 auto;white-space:nowrap;padding:4px 8px;font-size:12.5px}
  .sw-tr-sel{flex:1 1 180px;width:100%}
}
.sw-tr-cfhead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.sw-tr-bulk{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-tr-cflist{display:flex;flex-direction:column;gap:6px;max-height:210px;overflow:auto}
.sw-tr-cfrow{display:flex;align-items:center;gap:8px;padding:7px 9px;border-radius:6px;background:#f8fafc;border:1px solid #e2e8f0;font-size:12px;cursor:pointer;transition:background .12s,border-color .12s}
.sw-tr-cfrow:hover{background:#f1f5f9}
.sw-tr-cfrow.on{background:#eff6ff;border-color:#93c5fd}
.sw-tr-cfmain{flex:1;min-width:0;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-tr-cftitle{font-weight:600;color:#0f172a;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-tr-badges{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap}
.sw-tr-badge{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;font-size:11px;line-height:1.45;background:#eef2ff;color:#3730a3;border:1px solid #c7d2fe;white-space:nowrap}
.sw-tr-badge.is-tagonly{background:#f1f5f9;color:var(--sw-ink2,#475569);border-color:#cbd5e1}
.sw-tr-badge.is-id{background:#fffbeb;color:#b45309;border-color:#fde68a}
.sw-tr-tagbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 10px;border-radius:6px;background:#f8fafc;border:1px solid #e2e8f0;font-size:12px;color:#334155}
.sw-tr-diffbox{border:1px solid #cbd5e1;border-radius:8px;background:#fff;overflow:hidden;display:flex;flex-direction:column}
.sw-tr-diffhead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 10px;background:#f8fafc;border-bottom:1px solid #e2e8f0}
.sw-tr-diffhead-l{display:inline-flex;align-items:center;gap:6px;min-width:0}
.sw-tr-difftitle{font-size:12.5px;font-weight:700;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-tr-diffbody{max-height:260px;overflow:auto;padding:10px}
.sw-tr-redline{font-family:var(--sw-font-mono);font-size:12px;line-height:1.6;white-space:pre-wrap;word-break:break-word;color:#1e293b}
.sw-tr-del{background:#fee2e2;color:#b91c1c;text-decoration:line-through;border-radius:2px;padding:0 1px}
.sw-tr-ins{background:#dcfce7;color:#15803d;border-radius:2px;padding:0 1px}
.sw-tr-cfgtable{width:100%;border-collapse:collapse;font-size:12px;table-layout:fixed}
.sw-tr-cfgtable th{text-align:left;padding:6px 8px;background:#f8fafc;border-bottom:1px solid #e2e8f0;color:var(--sw-ink2,#475569);font-weight:600}
.sw-tr-cfgtable td{padding:6px 8px;border-bottom:1px solid #f1f5f9;vertical-align:top;white-space:pre-wrap;word-break:break-word;line-height:1.5}
.sw-tr-cfgtable tr:last-child td{border-bottom:none}
.sw-tr-cfg-k{width:92px;color:#334155;font-weight:600}
.sw-tr-cfg-loc{background:#fef2f2;color:#991b1b}
.sw-tr-cfg-inc{background:#f0fdf4;color:#166534}

/* ==== 7. 全局合稿格式管理 ==== */
.sw-fmt-body{flex:1;display:grid;grid-template-columns:200px var(--sw-fmt-mid-w,520px) 6px minmax(280px,1fr);min-height:0;height:100%}
.sw-fmt-left,.sw-fmt-mid,.sw-fmt-prev{min-width:0;min-height:0}
.sw-fmt-left,.sw-kb-left,.sw-orig-left{background:var(--sw-pane-side)}
.sw-fmt-prev{background:var(--sw-paper-stage,#ebeef3)}
.sw-fmt-dragh{position:relative;cursor:col-resize;background:transparent;touch-action:none;user-select:none;display:flex;align-items:center;justify-content:center;z-index:2}
.sw-fmt-dragh::before{content:"";position:absolute;top:0;bottom:0;left:2px;width:1px;background:#e5e7eb;transition:background-color .12s,width .12s}
.sw-fmt-dragh:hover::before,.sw-fmt-dragh.dragging::before{left:1px;width:3px;background:#3b82f6}
.sw-fmt-anchors{height:var(--sw-pane-hd-h,48px);min-height:var(--sw-pane-hd-h,48px);box-sizing:border-box;display:flex;gap:2px;padding:0 8px;border-bottom:1px solid var(--sw-line);align-items:center;flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none;background:#fff;flex:none}
.sw-fmt-anchors button{padding:3px 6px;font-size:12px;line-height:1.35;white-space:nowrap;flex:none}
.sw-fmt-anchors::-webkit-scrollbar{display:none}
@media (min-width:1024px) and (max-width:1439px){.sw-fmt-body{grid-template-columns:176px var(--sw-fmt-mid-w,460px) 6px minmax(220px,1fr)}}
@media (min-width:769px) and (max-width:1023px){.sw-fmt-body{grid-template-columns:156px var(--sw-fmt-mid-w,minmax(380px,1.45fr)) 6px minmax(180px,0.7fr)}}
.sw-fmt-list{flex:1 1 0;min-width:0;min-height:0;overflow-y:auto;padding:6px 8px;box-sizing:border-box}
.sw-fmt-row{display:flex;flex-direction:row;align-items:center;gap:6px;padding:8px 10px 8px 12px;border-radius:7px;cursor:pointer;margin-bottom:4px;border:1px solid transparent;background:transparent;transition:background-color .12s,border-color .12s;box-sizing:border-box}
.sw-fmt-row:hover{background:#f1f5f9;border-color:#e2e8f0}
.sw-fmt-row.on{background:#eff6ff;border-color:#bfdbfe;box-shadow:inset 3px 0 0 #2563eb}
.sw-fmt-row.on .sw-fmt-rt{color:#1d4ed8;font-weight:600}
.sw-fmt-left-top{height:var(--sw-pane-hd-h,48px);min-height:var(--sw-pane-hd-h,48px);box-sizing:border-box;padding:0 8px;display:flex;align-items:center;background:#fff;border-bottom:1px solid var(--sw-line);flex:none}
.sw-fmt-prev-hd{height:var(--sw-pane-hd-h,48px);min-height:var(--sw-pane-hd-h,48px);box-sizing:border-box;flex:none;background:#fff;border-bottom:1px solid var(--sw-line);padding:0 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none}
.sw-fmt-prev-hd::-webkit-scrollbar{display:none}
.sw-fmt-prev-hdl{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 auto}
.sw-fmt-prev-t{font-size:13px;font-weight:600;color:var(--sw-ink);white-space:nowrap}
.sw-fmt-prev-hd .sw-badge{font-size:11.5px;line-height:18px;padding:0 7px;white-space:nowrap;flex:none}
.sw-fmt-prev-zoom{display:flex;align-items:center;gap:4px;flex:none}
.sw-fmt-prev-hd .sw-nlm-vseg{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);flex:none}
.sw-fmt-prev-hd .sw-nlm-vseg button{height:100%;min-height:0;padding:0 8px;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap}
.sw-fmt-createbtn{width:100%;height:30px;min-height:30px;font-size:12.5px}
.sw-fmt-row-top{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0}
.sw-fmt-rt{font-weight:500;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
.sw-fmt-row-sub{font-size:11.5px;color:var(--sw-mut,#64748b);margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-fmt-projcard{padding:10px;border:1px solid #bfdbfe;border-radius:8px;background:#f8fbff;display:flex;flex-direction:column;gap:7px;min-width:0}
.sw-fmt-projcard-hd{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0}
.sw-fmt-projcard-t{font-size:12.5px;font-weight:600;color:#1e3a8a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.sw-fmt-projcard-badge{white-space:nowrap;flex:none;font-size:11px;line-height:18px;padding:0 6px}
.sw-fmt-projcard-name{font-size:12px;font-weight:600;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-fmt-projcard-meta{display:flex;flex-direction:column;gap:2px;min-width:0}
.sw-fmt-projcard-base{font-size:11.5px;line-height:1.4;color:#334155;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-fmt-projcard-sub{font-size:11px;line-height:1.4;color:var(--sw-mut,#64748b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-fmt-projcard-pills{display:flex;flex-wrap:wrap;gap:4px}
.sw-fmt-projcard-pill{white-space:nowrap;font-size:11px;line-height:18px;padding:0 6px}
.sw-fmt-projcard-acts{display:flex;flex-direction:column;gap:5px;padding-top:7px;border-top:1px dashed #cbd5e1}
.sw-fmt-proj-btn{width:100%;height:28px;justify-content:center;font-size:12px;padding:0 8px}
.sw-fmt-proj-sec{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11.5px;font-weight:600;color:var(--sw-mut,#64748b);margin-top:2px;padding:8px 4px 2px;border-top:1px solid var(--sw-line, #e5e7eb);white-space:nowrap}
.sw-fmt-proj-sec-cnt{font-size:11px;font-weight:400;color:#94a3b8}
.sw-fmt-rulerow{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;padding:6px;border-radius:6px;background:#f8fafc;border:1px solid #e2e8f0;box-sizing:border-box;min-width:0;max-width:100%;overflow:hidden}
.sw-fmt-row-acts{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:6px;padding-top:6px;border-top:1px dashed #cbd5e1}
.sw-fmt-act{display:inline-flex;align-items:center;justify-content:center;gap:3px;height:24px;padding:0 7px;border:1px solid var(--sw-btn-bd);border-radius:6px;background:var(--sw-btn-bg);font:inherit;font-size:11.5px;color:var(--sw-btn-fg);cursor:pointer;white-space:nowrap;box-sizing:border-box;transition:background-color .12s,border-color .12s,color .12s}
.sw-fmt-act:hover:not(:disabled){background:var(--sw-btn-hov-bg);border-color:var(--sw-btn-hov-bd);color:var(--sw-btn-hov-fg)}
.sw-fmt-act:disabled{opacity:.45;cursor:not-allowed}
.sw-fmt-act.danger{background:var(--sw-danger-bg);border-color:var(--sw-danger-bg);color:#fff;font-weight:600}
.sw-fmt-act.danger:hover:not(:disabled){background:var(--sw-danger-hov);border-color:var(--sw-danger-hov);color:#fff}
.sw-fmt-msgbar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:8px 10px 0;padding:7px 10px;border-radius:7px;font-size:12.5px;line-height:1.4;flex:none}
.sw-fmt-msgbar.is-ok{background:#f0fdf4;border:1px solid #bbf7d0;color:#166534}
.sw-fmt-msgbar.is-err{background:#fef2f2;border:1px solid #fecaca;color:#b91c1c}
.sw-fmt-msgbar.is-info{background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8}
.sw-fmt-msgbar-t{flex:1;min-width:0;word-break:break-word}
.sw-fmt-msgbar-x{border:none;background:transparent;color:inherit;font-size:15px;line-height:1;cursor:pointer;padding:0 4px;flex:none}
.sw-fmt-creator{margin:8px 10px 0;border:1px solid #bfdbfe;border-radius:9px;background:#fff;box-shadow:0 4px 14px rgba(37,99,235,.08);overflow:hidden;flex:none}
.sw-fmt-creator-h{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;background:#f8fafc;border-bottom:1px solid #e2e8f0}
.sw-fmt-creator-b{padding:10px 12px;display:flex;flex-direction:column;gap:8px}
.sw-fmt-creator-modes{display:flex;flex-direction:column;gap:5px}
.sw-fmt-radio{display:flex;align-items:center;gap:6px;padding:6px 8px;border:1px solid #e2e8f0;border-radius:6px;font-size:12px;color:#334155;cursor:pointer;background:#fff}
.sw-fmt-radio.on{border-color:#93c5fd;background:#eff6ff;color:#1e3a8a}
.sw-fmt-radio input{margin:0;flex:none}
.sw-fmt-creator-f{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:2px}
.sw-fmt-drop{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:14px 12px;border:1.5px dashed #93c5fd;border-radius:8px;background:#f8faff;cursor:pointer;text-align:center}
.sw-fmt-drop:hover{background:#eff6ff;border-color:#2563eb}
.sw-fmt-drop-t{font-size:13px;font-weight:600;color:#1d4ed8}
.sw-fmt-drop-s{font-size:11.5px;color:var(--sw-mut,#64748b);line-height:1.45}
.sw-fmt-docxres{display:flex;flex-direction:column;gap:8px;padding-top:4px;border-top:1px dashed #e2e8f0}
.sw-fmt-docxsum{display:flex;flex-direction:column;gap:4px;padding:8px 10px;border-radius:7px;background:#f8fafc;border:1px solid #e2e8f0}
.sw-fmt-diffpills{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:2px}
.sw-fmt-card{border:1px solid #e2e8f0;border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:8px;background:#fff}
.sw-fmt-card.is-inherited{flex-direction:row;align-items:center;justify-content:space-between;padding:8px 10px;background:#fcfdff;border-style:dashed;border-color:#cbd5e1}
.sw-fmt-inh-l{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.sw-fmt-inh-s{font-size:11.5px;color:var(--sw-mut,#64748b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-fmt-card-h{display:flex;align-items:center;gap:6px;min-width:0}
.sw-fmt-card-t{font-size:13px;font-weight:600;color:#0f172a;white-space:nowrap}
.sw-fmt-ovr-tag{font-size:11px;padding:1px 6px;border-radius:999px;background:#eff6ff;color:#1d4ed8;font-weight:500;white-space:nowrap}
.sw-fmt-card-b{display:flex;flex-direction:column;gap:8px}
.sw-fmt-presets{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.sw-fmt-presets-l{font-size:11.5px;color:var(--sw-mut,#64748b);white-space:nowrap}
.sw-fmt-presetbtn{border:1px solid #d1d5db;border-radius:5px;background:#fff;color:#334155;font:inherit;font-size:11px;padding:2px 7px;cursor:pointer;white-space:nowrap}
.sw-fmt-presetbtn:hover{background:#f8fafc;border-color:#93c5fd}
.sw-fmt-presetbtn.on{background:#eff6ff;border-color:#60a5fa;color:#1d4ed8;font-weight:600}
.sw-fmt-grid4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;min-width:0}
.sw-fmt-grid4.is-wide-first{grid-template-columns:minmax(88px,1.35fr) repeat(3,minmax(0,1fr))}
.sw-fmt-hitem{display:flex;flex-direction:column;gap:4px}
.sw-fmt-hrow{display:grid;gap:4px;align-items:center;font-size:12px;grid-template-columns:20px 24px 1fr 94px 28px 56px}
.sw-fmt-hexp{border:none;background:transparent;color:var(--sw-mut,#64748b);cursor:pointer;padding:0;width:20px;height:24px;display:inline-flex;align-items:center;justify-content:center;border-radius:4px;font-size:11px}
.sw-fmt-hexp:hover{background:#f1f5f9;color:#0f172a}
.sw-fmt-hlv{font-size:12px;font-weight:600;color:var(--sw-ink2,#475569);font-variant-numeric:tabular-nums}
.sw-fmt-boldbtn{height:30px;width:28px;padding:0;border:1px solid #d1d5db;border-radius:5px;background:#fff;color:var(--sw-ink2,#475569);font:700 12px/1 Georgia,serif;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.sw-fmt-boldbtn.on{background:#eff6ff;border-color:#60a5fa;color:#1d4ed8}
.sw-fmt-hdet{display:grid;grid-template-columns:1fr 1fr 1fr 1.2fr;gap:6px;padding:6px 8px;margin-left:20px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px}
.sw-fmt-subbox{display:flex;flex-direction:column;gap:6px;padding:7px 8px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;min-width:0;box-sizing:border-box}
.sw-fmt-subbox-h{font-size:11.5px;font-weight:600;color:var(--sw-ink2,#475569)}
.sw-fmt-subbox .sw-tb-selwrap{display:flex;width:100%;min-width:0}
.sw-fmt-subbox .sw-tb-selbtn{width:100%;max-width:none;min-width:0}
.sw-fmt-toc-item{display:flex;flex-direction:column;gap:5px;padding:6px 7px;background:#ffffff;border:1px solid #e2e8f0;border-radius:6px;min-width:0;box-sizing:border-box}
.sw-fmt-toc-r1{display:grid;grid-template-columns:30px minmax(0,1fr) minmax(0,1fr) minmax(98px,1.15fr) 28px;gap:5px;align-items:center;min-width:0}
.sw-fmt-toc-r1.no-badge{grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(98px,1.15fr) 28px}
.sw-fmt-toc-r2{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px;align-items:center;min-width:0}
.sw-fmt-toc-r2.with-badge{padding-left:35px}
.sw-fmt-toc-field{display:flex;align-items:center;gap:5px;min-width:0;font-size:11.5px;color:var(--sw-ink2,#475569)}
.sw-fmt-toc-field>span{flex:none;white-space:nowrap}
.sw-fmt-toc-field>input,.sw-fmt-toc-field>.sw-tb-selwrap{flex:1 1 auto;min-width:0}
.sw-fmt-subtoggle{align-self:flex-start;border:none;background:transparent;padding:4px 8px;font:inherit;font-size:12px;font-weight:500;color:#2563eb;cursor:pointer;border-radius:6px;transition:background-color .12s,color .12s}
.sw-fmt-subtoggle:hover{background:#eff6ff;color:#1d4ed8}
.sw-fmt-subtoggle.is-open,.sw-fmt-subtoggle[aria-expanded="true"]{background:rgba(37,99,235,.08);color:#1d4ed8}
.sw-covlib-canvas .sw-alert-banner,.sw-vc-reader-b .sw-alert-banner{margin:0 0 10px}
.sw-entry{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden;background:var(--sw-canvas);padding:var(--sw-dock-gap,8px);gap:var(--sw-dock-gap,8px);box-sizing:border-box}
.sw-home-topbar{flex:none;height:var(--sw-topbar-h);min-height:var(--sw-topbar-h);padding:0 16px;background:var(--sw-pane-main);border:1px solid var(--sw-hairline);border-radius:var(--sw-card-rad,12px);box-shadow:var(--sw-pane-shadow);overflow:visible;position:relative;z-index:8;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:nowrap;box-sizing:border-box}
.sw-home-topbar-l{display:flex;align-items:center;gap:8px;min-width:0;flex:none;flex-wrap:nowrap}
.sw-home-brand-t{font-size:17px;line-height:1.3;font-weight:700;letter-spacing:.2px;color:var(--sw-ink);white-space:nowrap}
.sw-home-ver{font-size:11.5px;line-height:1.4;padding:1px 7px;border-radius:99px;background:#f1f5f9;border:1px solid #e2e8f0;color:var(--sw-mut,#64748b);white-space:nowrap;font-variant-numeric:tabular-nums}
.sw-home-topbar-r{display:flex;align-items:center;gap:3px;flex:0 1 auto;min-width:0;margin-left:auto;flex-wrap:nowrap;justify-content:flex-start;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none}
.sw-home-topbar-r::-webkit-scrollbar{display:none}
.sw-home-navbtn{display:inline-flex;align-items:center;gap:var(--sw-topbtn-gap);height:var(--sw-topbtn-h);min-height:var(--sw-topbtn-h);padding:0 9px;border:1px solid transparent;border-radius:var(--sw-topbtn-rad);background:transparent;color:var(--sw-ink);font:inherit;font-size:var(--sw-topbtn-fs);font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;flex:none;box-sizing:border-box;transition:background .12s,color .12s}
.sw-home-navbtn:hover:not(:disabled){background:var(--sw-soft)}
.sw-home-navbtn:disabled{color:var(--sw-btn-off-fg);cursor:not-allowed}
.sw-home-ic{flex:none;width:var(--sw-topbtn-ico);height:var(--sw-topbtn-ico);display:inline-flex;align-items:center;justify-content:center;color:var(--sw-mut)}
.sw-home-ic svg{width:100%;height:100%;display:block}
.sw-home-ic-wrap{position:relative}
.sw-home-cloudbtn{gap:6px}
.sw-cloud-dot{position:absolute;right:-1px;bottom:-1px;width:5.5px;height:5.5px;border-radius:99px;background:#16a34a;box-shadow:0 0 0 1.5px #fff}
.sw-cloud-dot.ok{background:#16a34a}
.sw-cloud-dot.local{background:#2563eb}
.sw-cloud-dot.syncing{background:#2563eb;animation:swCloudPulse 1.2s ease-in-out infinite}
.sw-cloud-dot.warn{background:#f59e0b}
@keyframes swCloudPulse{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.25);opacity:.55}}
.sw-home-navbtn:hover:not(:disabled) .sw-home-ic{color:var(--sw-ink)}
.sw-home-cnt{flex:none;font-size:11px;line-height:17px;padding:0 5px;border-radius:99px;background:var(--sw-soft);color:var(--sw-mut);font-variant-numeric:tabular-nums}
.sw-home-grp-wrap{position:relative;display:inline-flex;align-items:center;flex:none}
.sw-home-grp-btn.on{background:var(--sw-soft);color:var(--sw-ink)}
.sw-home-grp-caret{display:inline-flex;align-items:center;justify-content:center;color:var(--sw-mut);margin-left:-1px;transition:transform .14s ease}
.sw-home-grp-wrap.is-open .sw-home-grp-caret{transform:rotate(180deg);color:var(--sw-ink)}
.sw-home-nav-sep{width:1px;height:16px;background:var(--sw-line);margin:0 4px;flex:none}
.sw-home-more-wrap{display:none;position:relative;align-items:center;flex:none}
.sw-home-more-btn.on{background:var(--sw-soft);color:var(--sw-ink)}
.sw-home-topbar-mobquick{display:none;align-items:center;gap:4px;flex:none;margin-left:auto}
.sw-home-mobqbtn{display:inline-flex;align-items:center;gap:5px;height:32px;min-height:32px;padding:0 8px;border:1px solid transparent;border-radius:var(--sw-topbtn-rad,8px);background:transparent;color:var(--sw-ink);font:inherit;font-size:12.5px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;flex:none;box-sizing:border-box;transition:background .12s,color .12s}
.sw-home-mobqbtn:hover:not(:disabled){background:var(--sw-soft)}
.sw-home-mobqbtn.sw-home-cloudbtn{gap:6px}
.sw-home-mobmore-wrap{position:relative;display:inline-flex;align-items:center;flex:none}
.sw-home-more-menu{position:fixed;z-index:114;min-width:184px;padding:5px;background:#ffffff;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 12px 28px rgba(15,23,42,.15),0 2px 6px rgba(15,23,42,.05);display:flex;flex-direction:column;gap:2px;box-sizing:border-box;font-family:var(--sw-font-sans)}
[data-sw-im-dock="1"] .sw-home-more-menu{max-width:calc(100vw - var(--sw-im-dock-w,0px) - 16px)}
.sw-home-more-menu.is-mobile-grid{min-width:0;max-width:none;padding:10px;border-radius:12px;gap:8px;max-height:72vh;overflow-y:auto}
.sw-home-more-hd{font-size:12px;font-weight:600;color:var(--sw-mut);padding:0 2px 2px;user-select:none}
.sw-home-more-list{display:flex;flex-direction:column;gap:2px}
.sw-home-more-item{display:flex;align-items:center;gap:8px;width:100%;min-height:36px;padding:6px 10px;border:none;border-radius:7px;background:transparent;color:var(--sw-ink);font:inherit;font-size:13px;font-weight:500;text-align:left;cursor:pointer;box-sizing:border-box;transition:background .12s,color .12s}
.sw-home-more-item:hover:not(:disabled){background:#f1f5f9;color:#0f172a}
.sw-home-more-item:disabled{color:var(--sw-btn-off-fg);opacity:.55;cursor:not-allowed}
.sw-home-more-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.sw-home-more-grid-item{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;min-height:60px;padding:8px 6px;border:1px solid var(--sw-line);border-radius:9px;background:var(--sw-soft);color:var(--sw-ink);font:inherit;font-size:12.5px;font-weight:500;text-align:center;cursor:pointer;box-sizing:border-box;position:relative;transition:background .12s,border-color .12s,color .12s}
.sw-home-more-grid-item:hover:not(:disabled){background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-home-more-grid-item:disabled{color:var(--sw-btn-off-fg);opacity:.5;cursor:not-allowed}
.sw-home-more-ic{flex:none;color:var(--sw-mut)}
.sw-home-more-grid-item:hover:not(:disabled) .sw-home-more-ic,.sw-home-more-item:hover:not(:disabled) .sw-home-more-ic{color:currentColor}
.sw-home-more-lbl{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.sw-home-more-cnt{margin-left:auto}
.sw-home-more-grid-item .sw-home-more-cnt{position:absolute;top:5px;right:5px;margin-left:0}
.sw-home-main{flex:1;min-width:0;min-height:0;overflow-y:auto;display:flex;flex-direction:column;background:var(--sw-pane-main);border:1px solid var(--sw-hairline);border-radius:var(--sw-card-rad,12px);box-shadow:var(--sw-pane-shadow);box-sizing:border-box;container-type:inline-size;container-name:sw-homemain;position:relative}
.sw-home-main-in{width:100%;max-width:1120px;margin:0 auto;padding:28px 32px 40px;display:flex;flex-direction:column;gap:18px;box-sizing:border-box;flex:1}
.sw-home-head{display:flex;align-items:center;justify-content:space-between;gap:10px 12px;flex-wrap:wrap;flex:none;min-height:32px}
.sw-home-head-l{display:flex;align-items:baseline;gap:10px;min-width:0;flex-wrap:wrap}
.sw-home-h1{margin:0;font-size:21px;line-height:1.3;font-weight:700;color:var(--sw-ink);white-space:nowrap;flex:none}
.sw-home-stat{font-size:13px;color:var(--sw-mut);font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-home-acts{display:flex;align-items:center;gap:8px;flex:none;white-space:nowrap}
.sw-home-acts .sw-btn:not(.blue),.sw-home-empty-acts .sw-btn:not(.blue){background:#fff;border:1px solid #e2e8f0;color:#334155;font-weight:500}
.sw-home-acts .sw-btn:not(.blue):hover:not(:disabled),.sw-home-empty-acts .sw-btn:not(.blue):hover:not(:disabled){background:#f8fafc;border-color:#cbd5e1;color:#0f172a}
.sw-home-acts .sw-btn.pri,.sw-home-empty-acts .sw-btn.pri{background:var(--sw-pri-bg);border:1px solid var(--sw-pri-bg);color:#fff;font-weight:600;box-shadow:none}
.sw-home-acts .sw-btn.pri:hover:not(:disabled),.sw-home-empty-acts .sw-btn.pri:hover:not(:disabled){background:var(--sw-pri-hov);border-color:var(--sw-pri-hov);color:#fff}
.sw-home-acts .sw-btn.pri:disabled,.sw-home-empty-acts .sw-btn.pri:disabled{background:var(--sw-btn-off-bg);border-color:var(--sw-btn-off-bd);color:var(--sw-btn-off-fg);opacity:.48;cursor:not-allowed;box-shadow:none}
.sw-home-filterbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:2px;position:relative;z-index:2;flex:none}
.sw-home-combosearch{position:relative;display:flex;align-items:center;height:36px;min-height:36px;flex:1 1 240px;min-width:180px;max-width:380px;background:#fff;border:1px solid var(--sw-line);border-radius:9px;box-sizing:border-box;transition:border-color .14s,box-shadow .14s}
.sw-home-combosearch:focus-within{border-color:#93b4fb;box-shadow:0 0 0 3px rgba(37,99,235,.08)}
.sw-home-scn-wrap{position:relative;display:flex;align-items:center;height:36px;flex:0 1 auto;max-width:100%}
.sw-home-scn-trigger{display:inline-flex;align-items:center;gap:6px;height:36px;min-height:36px;max-width:100%;padding:0 10px 0 12px;border:1px solid var(--sw-line);border-radius:9px;background:#fff;color:var(--sw-ink);font:inherit;font-size:13px;font-weight:500;cursor:pointer;white-space:nowrap;box-sizing:border-box;transition:background .12s,border-color .12s,color .12s}
.sw-home-scn-trigger:hover{background:#f8fafc;border-color:#cbd5e1}
.sw-home-scn-trigger.open{border-color:#93b4fb}
.sw-home-scn-trigger.active{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-home-scn-trigger.active:hover{background:#dbeafe;border-color:#60a5fa}
.sw-home-scn-lbl{display:inline-block;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-home-scn-caret{flex:none;display:inline-flex;align-items:center;justify-content:center;font-size:11px;line-height:1;color:var(--sw-mut)}
.sw-home-scn-clr{flex:none;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:99px;font-size:13px;line-height:1;color:#1d4ed8;transition:background .12s}
.sw-home-scn-clr:hover{background:rgba(37,99,235,.16)}
.sw-home-scn-menu{position:absolute;top:calc(100% + 6px);left:0;min-width:230px;max-width:min(320px,86vw);max-height:280px;overflow-y:auto;z-index:30;padding:4px;background:#fff;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 10px 28px rgba(15,23,42,.14);display:flex;flex-direction:column;gap:2px;box-sizing:border-box}
.sw-home-scn-opt{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:7px 9px;border:none;border-radius:7px;background:transparent;color:var(--sw-ink);font:inherit;font-size:13px;text-align:left;cursor:pointer;box-sizing:border-box;transition:background .12s}
.sw-home-scn-opt:hover{background:#f1f5f9}
.sw-home-scn-opt.on{background:#eff6ff;color:#1d4ed8;font-weight:500}
.sw-home-scn-opt.zero{color:#94a3b8}
.sw-home-scn-opt-l{display:inline-flex;align-items:center;gap:5px;min-width:0;flex:1}
.sw-home-scn-opt-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-home-scn-hist{flex:none;font-size:10.5px;line-height:16px;padding:0 5px;border-radius:4px;background:#f1f5f9;color:var(--sw-mut,#64748b);font-weight:500}
.sw-home-scn-opt-r{display:inline-flex;align-items:center;gap:6px;flex:none}
.sw-home-scn-opt-cnt{display:inline-flex;align-items:center;justify-content:center;height:20px;min-width:22px;padding:0 6px;border-radius:999px;background:rgba(15,23,42,.06);color:var(--sw-mut,#64748b);font-size:12px;font-weight:500;line-height:1;font-variant-numeric:tabular-nums;box-sizing:border-box;flex:none}
.sw-home-scn-opt.on .sw-home-scn-opt-cnt{background:rgba(37,99,235,.12);color:#1d4ed8;font-weight:600}
.sw-home-scn-opt.zero .sw-home-scn-opt-cnt{background:rgba(15,23,42,.035);color:#94a3b8}
.sw-home-scn-chk{color:#2563eb;display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;line-height:1;flex:none}
.sw-home-unified-menu{max-height:360px;min-width:236px}
.sw-home-menu-sep{height:1px;background:#e2e8f0;margin:4px 4px}
.sw-home-menu-grp{padding:4px 9px 2px;font-size:11.5px;font-weight:500;color:var(--sw-mut,#64748b);user-select:none}
.sw-home-combo-in{flex:1;min-width:0;height:100%;display:flex;align-items:center;gap:7px;padding:0 8px 0 11px;box-sizing:border-box}
.sw-home-combo-ic{flex:none;width:14px;height:14px;color:#94a3b8;display:inline-flex;align-items:center;justify-content:center}
.sw-home-combo-input{flex:1;min-width:0;width:100%;height:100%;border:none;outline:none;background:transparent;color:var(--sw-ink);font:inherit;font-size:13.5px;padding:0;box-sizing:border-box}
.sw-home-combo-input::placeholder{color:#94a3b8}
.sw-home-search-clr{flex:none;border:none;background:transparent;color:var(--sw-mut);cursor:pointer;font-size:15px;line-height:1;padding:2px 5px;border-radius:4px}
.sw-home-search-clr:hover{background:var(--sw-soft);color:var(--sw-ink)}
.sw-home-empty{margin:28px auto;width:100%;max-width:460px;padding:36px 24px;border:1px dashed var(--sw-line);border-radius:12px;background:#fff;text-align:center;display:flex;flex-direction:column;align-items:center;gap:10px;box-sizing:border-box}
.sw-home-empty-t{font-size:15.5px;font-weight:600;color:var(--sw-ink)}
.sw-home-empty-d{font-size:13px;color:var(--sw-mut);line-height:1.6}
.sw-home-empty-acts{display:flex;align-items:center;justify-content:center;gap:8px;margin-top:6px;flex-wrap:wrap}
.sw-scn-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:8px;max-height:240px;overflow-y:auto;padding:2px 1px}
.sw-scn-grid .sw-scn{flex:none;min-width:0;width:100%}
.sw-linkbtn{border:none;background:none;padding:0;font:inherit;font-size:12.5px;color:var(--sw-accent);cursor:pointer}
.sw-linkbtn:hover{text-decoration:underline}
.sw-create-go{font-size:13px;font-weight:600;height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);box-shadow:none}
.sw-scn{flex:0 0 208px;min-width:176px;text-align:left;font:inherit;display:flex;flex-direction:column;gap:3px;padding:9px 11px;border:1px solid var(--sw-line);border-radius:9px;background:#fff;cursor:pointer;color:var(--sw-ink);box-sizing:border-box}
.sw-scn:hover{border-color:#c7d2fe;background:#fbfcff}
.sw-scn.on{border-color:#93b4fb;background:#f5f8ff;box-shadow:inset 0 0 0 1px #93b4fb}
.sw-scn-t{font-size:14.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.sw-scn-d{font-size:12.5px;color:var(--sw-mut);line-height:1.55;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.sw-newrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sw-newrow .sw-input{flex:1;min-width:200px}
.sw-input:disabled{background:#f5f6f8;color:var(--sw-mut);cursor:not-allowed}
.sw-btn.blue{background:var(--sw-pri-bg);border-color:var(--sw-pri-bg);color:#fff;font-weight:600}
.sw-btn.blue:hover:not(:disabled){background:var(--sw-pri-hov);border-color:var(--sw-pri-hov);color:#fff}
.sw-btn.blue:disabled{background:var(--sw-btn-off-bg);border-color:var(--sw-btn-off-bd);color:var(--sw-btn-off-fg);opacity:.48;cursor:not-allowed;box-shadow:none}
.sw-badge-muted{background:var(--sw-pill-neutral-bg,rgba(15,23,42,.055));border-color:transparent;color:var(--sw-pill-neutral-fg,var(--sw-mut,#64748b))}
.sw-pi-drop{border:1.5px dashed #cbd5e1;border-radius:10px;padding:28px 18px;text-align:center;background:#f8fafc;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:8px;transition:border-color .15s,background .15s}
.sw-pi-drop:hover,.sw-pi-drop.over{border-color:#2563eb;background:#eff6ff}
.sw-pi-drop-t{font-size:14.5px;font-weight:600;color:var(--sw-ink)}
.sw-pi-drop-s{font-size:12.5px;color:var(--sw-mut)}
.sw-pi-stats{font-size:12.5px;color:var(--sw-mut);background:#f8fafc;border:1px solid var(--sw-line);border-radius:7px;padding:6px 10px;line-height:1.5}
.sw-pi-warn{background:#fffbeb;border:1px solid #fcd34d;color:#92400e;border-radius:7px;padding:8px 10px;font-size:12.5px;line-height:1.55;display:flex;flex-direction:column;gap:3px}
.sw-pi-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sw-pi-tree{max-height:360px;overflow:auto;border:1px solid var(--sw-line);border-radius:8px;background:#fff;display:flex;flex-direction:column}
.sw-pi-row{display:flex;align-items:center;gap:6px;padding:5px 8px;border-bottom:1px solid #f1f5f9;font-size:13px}
.sw-pi-row:last-child{border-bottom:none}
.sw-pi-row.off{opacity:.52}
.sw-pi-title{flex:1;min-width:120px;border:1px solid transparent;border-radius:5px;padding:2px 6px;font:inherit;color:var(--sw-ink);background:transparent}
.sw-pi-title:hover,.sw-pi-title:focus{border-color:#cbd5e1;background:#fff;outline:none}
.sw-pi-pill{flex:none;font-size:11.5px;line-height:18px;padding:0 7px;border-radius:99px;border:1px solid #cbd5e1;background:#f8fafc;color:#334155;cursor:pointer}
.sw-pi-pill.mod{border-color:#bfdbfe;background:#eff6ff;color:#1d4ed8}
.sw-pi-tag{flex:none;font-size:11.5px;line-height:18px;padding:0 6px;border-radius:5px;white-space:nowrap}
.sw-pi-tag.ok{background:#ecfdf5;color:#047857}
.sw-pi-tag.blank{background:#f1f5f9;color:var(--sw-mut,#64748b)}
.sw-pi-tag.lead{background:#eff6ff;color:#1d4ed8}
.sw-pi-tag.sub{background:#f1f5f9;color:#334155;border:1px solid #e2e8f0}
.sw-pi-depth-note{font-size:12px;line-height:1.5;color:var(--sw-ink2,#475569);padding:0 2px}
.sw-pi-depth-wrap{display:inline-flex;align-items:center;gap:6px;flex:none}
.sw-pi-depth-lbl{font-size:12px;font-weight:600;color:#334155;white-space:nowrap}
.sw-pi-depth-seg{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:7px;background:#f1f5f9;border:1px solid #e2e8f0}
.sw-pi-depth-btn{border:1px solid transparent;border-radius:5px;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12px;line-height:22px;padding:0 8px;cursor:pointer;white-space:nowrap;box-shadow:none}
.sw-pi-depth-btn:hover:not(:disabled):not(.on){color:#0f172a}
.sw-pi-depth-btn.on{background:#fff;border-color:#cbd5e1;color:#0f172a;font-weight:600;box-shadow:none}
.sw-pi-depth-btn:disabled{opacity:.55;cursor:default}
.sw-pi-lib{flex:none;display:inline-flex;align-items:center;gap:3px;font-size:11.5px;color:var(--sw-ink2,#475569);cursor:pointer;white-space:nowrap}
.sw-pi-lib-banner{font-size:12.5px;color:#047857;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:7px;padding:6px 10px;line-height:1.5;font-weight:500}
.sw-pi-prereq{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 10px;background:#f8fafc;border:1px solid var(--sw-line);border-radius:7px}
.sw-pi-prereq-sel{border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:var(--sw-ink);font:inherit;font-size:12.5px;padding:3px 8px;min-width:190px}
.sw-ml-list{max-height:320px;overflow:auto;border:1px solid var(--sw-line);border-radius:8px;background:#fff;display:flex;flex-direction:column}
.sw-ml-row{display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid #f1f5f9;font-size:12.5px}
.sw-ml-row:last-child{border-bottom:none}
.sw-ml-row.skip{opacity:.62}
.sw-ml-title{flex:1;min-width:110px;color:var(--sw-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-ml-key{color:var(--sw-mut);font-size:11.5px;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-create-err{font-size:13.5px;line-height:1.6;color:#991b1b;background:#fef2f2;border:1px solid #fecaca;border-radius:7px;padding:6px 9px;white-space:pre-wrap;word-break:break-word}
.sw-dlgs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.sw-dlg{display:flex;flex-direction:column;justify-content:space-between;gap:10px;padding:16px 18px 14px;border-radius:12px;background:#fff;border:1px solid #e8ecf2;box-shadow:0 1px 3px rgba(15,23,42,.04);transition:border-color .15s,box-shadow .15s,transform .15s;cursor:pointer;box-sizing:border-box;min-width:0}
.sw-dlg:hover{border-color:#cbd5e1;box-shadow:0 8px 20px rgba(15,23,42,.08);transform:translateY(-1px)}
.sw-dlg:hover .sw-dlg-n,.sw-dlg:focus-visible .sw-dlg-n{color:#0f172a}
.sw-dlg:focus-visible{outline:2px solid var(--sw-accent);outline-offset:1px}
.sw-dlg-top{display:flex;align-items:flex-start;min-width:0;justify-content:space-between;gap:8px}
.sw-dlg-n{font-size:15.5px;font-weight:600;line-height:1.45;color:var(--sw-ink);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;white-space:normal;word-break:break-word;transition:color .12s}
.sw-dlg-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.sw-dlg-meta .sw-badge{display:inline-block;max-width:72%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-dlg-foot{display:flex;flex-direction:column;gap:7px;padding-top:10px;border-top:1px solid #f1f5f9;min-width:0}
.sw-dlg-sub{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.sw-dlg-m{font-size:12.5px;color:var(--sw-mut);font-variant-numeric:tabular-nums;flex:none;white-space:nowrap}
.sw-dlg-pct{font-size:12.5px;font-weight:600;color:#334155;font-variant-numeric:tabular-nums;flex:none;white-space:nowrap}
.sw-dlg-pct.full{color:#15803d}
.sw-dlg-prog{width:100%;height:4px;border-radius:999px;background:#f1f5f9;overflow:hidden}
.sw-dlg-prog-bar{height:100%;border-radius:999px;background:#22c55e;transition:width .25s ease}
.sw-dlg-prog-bar.full{background:#16a34a}
.sw-dlg.is-running,[data-sw-palette]:not([data-sw-theme="dark"]) .sw-dlg.is-running{border-color:#86efac;box-shadow:0 0 0 2px rgba(34,197,94,.14),0 4px 14px rgba(22,163,74,.08)}
.sw-dlg.is-running:hover,[data-sw-palette]:not([data-sw-theme="dark"]) .sw-dlg.is-running:hover{border-color:#4ade80;box-shadow:0 0 0 3px rgba(34,197,94,.18),0 8px 20px rgba(22,163,74,.12)}
.sw-dlg.is-approval-pulse,[data-sw-palette]:not([data-sw-theme="dark"]) .sw-dlg.is-approval-pulse{border-color:#f59e0b;box-shadow:0 0 0 2px rgba(245,158,11,.18),0 4px 14px rgba(217,119,6,.10);animation:sw-dlg-appr-glow 1.8s ease-in-out infinite}
.sw-dlg.is-approval-pulse:hover,[data-sw-palette]:not([data-sw-theme="dark"]) .sw-dlg.is-approval-pulse:hover{border-color:#d97706}
@keyframes sw-dlg-appr-glow{0%,100%{box-shadow:0 0 0 2px rgba(245,158,11,.22),0 4px 14px rgba(217,119,6,.10)}50%{box-shadow:0 0 0 4px rgba(245,158,11,.12),0 6px 18px rgba(217,119,6,.14)}}
.sw-dlg-run-badge{display:inline-flex;align-items:center;gap:5px;padding:1px 8px;border-radius:999px;background:var(--sw-pill-green-bg,rgba(5,150,105,.10));color:var(--sw-pill-green-fg,#047857);border:none;font-size:12px;font-weight:600;line-height:1.5;white-space:nowrap;flex:none;font-variant-numeric:tabular-nums}
.sw-dlg-run-dot{width:7px;height:7px;border-radius:999px;background:#22c55e;box-shadow:0 0 0 2.5px rgba(34,197,94,.24);flex:none;animation:sw-pulse 1.5s ease-in-out infinite}
.sw-dlg-appr-badge{display:inline-flex;align-items:center;gap:4px;padding:1px 8px;border-radius:999px;background:var(--sw-pill-amber-bg,rgba(217,119,6,.12));color:var(--sw-pill-amber-fg,#b45309);border:none;font-size:12px;font-weight:600;line-height:1.5;white-space:nowrap;flex:none;font-variant-numeric:tabular-nums;animation:sw-pulse 1.4s ease-in-out infinite}
.sw-dlg-blk-badge{display:inline-flex;align-items:center;gap:4px;padding:1px 8px;border-radius:999px;background:var(--sw-pill-red-bg,rgba(220,38,38,.10));color:var(--sw-pill-red-fg,#b91c1c);border:none;font-size:12px;font-weight:600;line-height:1.5;white-space:nowrap;flex:none;font-variant-numeric:tabular-nums}
.sw-dlg-prog-bar.is-running,[data-sw-palette]:not([data-sw-theme="dark"]) .sw-dlg-prog .sw-dlg-prog-bar.is-running{min-width:16%;background:linear-gradient(90deg,#16a34a 0%,#34d399 45%,#10b981 100%);background-size:200% 100%;animation:sw-dlg-prog-flow 1.8s linear infinite}
@keyframes sw-dlg-prog-flow{0%{background-position:200% 0}100%{background-position:-200% 0}}
.sw-ed-tag{flex:none;font-size:11.5px;line-height:18px;padding:0 6px;border-radius:5px;border:1px solid #cbd5e1;background:#f8fafc;color:var(--sw-ink2,#475569);white-space:nowrap}
.sw-ed-tag.task{border-color:#bfdbfe;background:#eff6ff;color:#1d4ed8}
.sw-ed-opt{flex:none;font-size:11.5px;line-height:18px;padding:0 6px;border-radius:5px;border:1px solid #fde68a;background:#fffbeb;color:#92400e;white-space:nowrap}
.sw-mod-h.on{background:#eef4ff;box-shadow:inset 2px 0 0 var(--sw-accent)}
.sw-ed-check{display:flex;align-items:center;gap:7px;font-size:13.5px;color:#374151}
.sw-ed-check input{width:15px;height:15px}
.sw-ed-banner{font-size:13px;line-height:1.65;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:7px;padding:6px 9px;white-space:pre-wrap;word-break:break-word}
.sw-sheet.sw-scned-sheet{width:min(1400px,95vw);height:min(880px,90vh);max-height:92vh;font-family:var(--sw-font-sans)}
.sw-sheet.sw-scned-sheet input,.sw-sheet.sw-scned-sheet textarea,.sw-sheet.sw-scned-sheet select,.sw-sheet.sw-scned-sheet button{font-family:inherit}
.sw-sheet.sw-scned-sheet>.sw-sheet-h{gap:10px;padding:9px 16px;flex-wrap:nowrap;overflow:visible;position:relative;z-index:12}
.sw-sheet.sw-scned-sheet>.sw-sheet-h>.sw-sheet-t{font-size:15px;font-weight:650;white-space:nowrap;flex:none}
.sw-sheet.sw-scned-sheet>.sw-sheet-b{padding:0;overflow:hidden;display:flex;flex-direction:column;min-height:0}
.sw-scned{display:flex;flex-direction:column;flex:1;min-height:0;height:100%;font-family:var(--sw-font-sans)}
.sw-scned input,.sw-scned textarea,.sw-scned select,.sw-scned button{font-family:inherit}
.sw-scned-headl{display:flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0;white-space:nowrap}
.sw-scned-namepill{max-width:220px;overflow:hidden;white-space:nowrap;background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe}
.sw-uisel-btn{display:inline-flex;align-items:center;justify-content:space-between;gap:6px;height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);padding:0 9px;border:1px solid transparent;border-radius:7px;background:rgba(15,23,42,.045);color:#334155;font:inherit;font-size:12.5px;font-weight:500;line-height:1;cursor:pointer;box-sizing:border-box;min-width:0;max-width:210px;transition:background-color .12s,border-color .12s,color .12s}
.sw-uisel-btn:hover:not(:disabled){background:rgba(15,23,42,.09);color:#0f172a}
.sw-uisel-btn.is-open{background:rgba(15,23,42,.09);border-color:rgba(37,99,235,.32);color:#0f172a}
.sw-uisel-btn:focus-visible{outline:2px solid var(--sw-accent,#2563eb);outline-offset:1px}
.sw-uisel-btn:disabled{background:rgba(15,23,42,.025);color:#94a3b8;opacity:.68;cursor:not-allowed}
.sw-uisel-lbl{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left}
.sw-uisel-caret{flex:none;width:11px;height:11px;opacity:.72;transition:transform .14s ease,opacity .14s ease}
.sw-uisel-btn:hover:not(:disabled) .sw-uisel-caret,.sw-uisel-btn.is-open .sw-uisel-caret{opacity:1}
.sw-uisel-btn.is-open .sw-uisel-caret{transform:rotate(180deg)}
.sw-uisel-menu{position:fixed;z-index:10095;background:#ffffff;border:1px solid var(--sw-hairline,rgba(15,23,42,.12));border-radius:10px;padding:4px;box-shadow:0 12px 30px rgba(15,23,42,.16),0 2px 6px rgba(15,23,42,.06);max-height:min(320px,60vh);overflow-y:auto;box-sizing:border-box;display:flex;flex-direction:column;gap:2px;font-family:var(--sw-font-sans);color:#0f172a;color-scheme:light}
.sw-uisel-opt{display:flex;align-items:center;gap:8px;width:100%;min-height:30px;padding:5px 9px;border:none;border-radius:7px;background:transparent;color:#1e293b;font:inherit;font-size:12.5px;font-weight:450;line-height:1.35;text-align:left;cursor:pointer;box-sizing:border-box;transition:background-color .1s,color .1s}
.sw-uisel-opt:hover:not(:disabled),.sw-uisel-opt.is-active:not(:disabled){background:#f1f5f9;color:#0f172a}
.sw-uisel-opt.on{background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-uisel-opt:disabled{color:#94a3b8;opacity:.6;cursor:not-allowed}
.sw-uisel-opt-lbl{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-uisel-opt-badge{flex:none;font-size:11px;line-height:16px;padding:0 5px;border-radius:4px;background:rgba(15,23,42,.06);color:var(--sw-mut,#64748b);font-weight:500}
.sw-uisel-chk{flex:none;display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;color:#2563eb}
.sw-uisel-btn.is-block{width:100%;max-width:none;height:34px;min-height:34px;padding:0 10px;border:1px solid #cbd5e1;border-radius:7px;background:#ffffff;color:#0f172a;font-size:13px;font-weight:400}
.sw-uisel-btn.is-block:hover:not(:disabled){border-color:#94a3b8;background:#ffffff;color:#0f172a}
.sw-uisel-btn.is-block.is-open{border-color:#3b82f6;background:#ffffff;color:#0f172a;box-shadow:0 0 0 2px rgba(59,130,246,.14)}
.sw-uisel-menu.is-searchable{overflow:hidden}
.sw-uisel-searchwrap{flex:none;padding:4px 4px 6px;border-bottom:1px solid var(--sw-hairline,rgba(15,23,42,.08));margin-bottom:2px}
.sw-uisel-search{width:100%;height:28px;padding:0 8px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;color:#0f172a;font:inherit;font-size:12.5px;box-sizing:border-box;outline:none;transition:border-color .12s,background-color .12s}
.sw-uisel-search:focus{border-color:#3b82f6;background:#ffffff}
.sw-uisel-list{flex:1 1 auto;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:2px}
.sw-uisel-empty{padding:12px 8px;text-align:center;font-size:12px;color:#94a3b8}
.sw-uisel-btn.sw-vc-selbtn{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);min-width:62px;max-width:152px;padding:0 8px 0 9px;font-size:12.5px;font-weight:500;font-variant-numeric:tabular-nums;flex:none}
.sw-uisel-btn.sw-vc-ver-sel{min-width:0;width:auto;justify-content:center;gap:4px;padding:0 6px 0 8px}
.sw-uisel-btn.sw-vc-ver-sel .sw-uisel-lbl{flex:0 1 auto}
.sw-uisel-btn.sw-cmp-sel{height:28px;min-height:28px;flex:1 1 0;min-width:0;max-width:none;padding:0 8px 0 9px;font-size:12px;font-weight:500}
.sw-uisel-btn.sw-vc-sel{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);min-width:110px;max-width:210px;padding:0 8px 0 9px;font-size:12.5px;font-weight:500;flex:0 1 auto}
.sw-uisel-btn.is-block.sw-ftbl-sel{height:30px;min-height:30px;min-width:86px;padding:0 8px;font-size:12.5px}
.sw-uisel-btn.sw-svge-sel{height:26px;min-height:26px;max-width:136px;padding:0 7px 0 8px;font-size:12px;font-weight:500;flex:none}
.sw-uisel-btn.sw-script-sample{max-width:210px;flex:0 1 auto}
.sw-uisel-btn.sw-skm-strat-sel{height:32px;min-height:32px;min-width:104px;max-width:150px;padding:0 10px;font-size:12.5px}
.sw-uisel-btn.sw-tr-sel{width:min(240px,100%);max-width:260px;flex:0 1 240px;min-width:140px;height:32px;min-height:32px;padding:0 10px;font-size:12.5px}
.sw-uisel-btn.sw-tr-cf-sel{width:192px;max-width:210px;flex:none;height:28px;min-height:28px;padding:0 9px;font-size:12px}
.sw-uisel-btn.is-block.sw-rev-select.grow{flex:1 1 0;min-width:0;height:32px;min-height:32px;font-size:12.5px}
.sw-sheet select.sw-input,.sw-fmt-body select,.sw-sheet.sw-fmt-sheet select{appearance:none;-webkit-appearance:none;height:30px;padding:0 28px 0 9px;border:1px solid #cbd5e1;border-radius:7px;font-size:12.5px;line-height:1.3;box-sizing:border-box;background-color:#ffffff;color:#0f172a;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%2364748b' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 9px center;background-size:12px 12px;cursor:pointer;transition:border-color .12s,background-color .12s,box-shadow .12s}
.sw-sheet select.sw-input:hover:not(:disabled),.sw-fmt-body select:hover:not(:disabled),.sw-sheet.sw-fmt-sheet select:hover:not(:disabled){border-color:#94a3b8}
.sw-sheet select.sw-input:focus,.sw-fmt-body select:focus,.sw-sheet.sw-fmt-sheet select:focus{outline:none;border-color:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,.14)}
.sw-fmt-body input:not([type="checkbox"]):not([type="radio"]):not([type="color"]){padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;font-size:12.5px;background:#ffffff;color:#0f172a;box-sizing:border-box;transition:border-color .12s,box-shadow .12s}
.sw-fmt-body input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):focus{outline:none;border-color:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,.14)}
.sw-scned-scnsel,.sw-scned-fwsel,.sw-scned-fmtsel{max-width:210px}
.sw-scned-more-btn{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);padding:0 9px;font-size:12.5px;line-height:1}
.sw-scned-more-btn.on{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-scned-more-item{display:flex;align-items:center;width:100%;height:32px;padding:0 10px;border:none;border-radius:7px;background:transparent;color:#1e293b;font:inherit;font-size:13px;font-weight:500;text-align:left;cursor:pointer;white-space:nowrap;box-sizing:border-box}
.sw-scned-more-item:hover:not(:disabled){background:#f1f5f9;color:#0f172a}
.sw-scned-more-item:disabled{color:#94a3b8;cursor:not-allowed}
.sw-scned-more-item.danger{color:#dc2626}
.sw-scned-more-item.danger:hover:not(:disabled){background:#fef2f2;color:#b91c1c}
.sw-scned-more-item.danger:disabled{color:#fca5a5}
.sw-scned-dirty{font-size:11.5px;padding:0 7px;line-height:20px;background:#fffbeb;color:#b45309;border-color:#fde68a;font-weight:600}
.sw-scned-headr{display:flex;align-items:center;gap:8px;flex:none;white-space:nowrap}
.sw-scned-headr .sw-btn,.sw-scned-headr .sw-mini{white-space:nowrap}
.sw-scned-banners{flex:none;padding:8px 16px;display:flex;flex-direction:column;gap:6px;background:#fff;border-bottom:1px solid #e5e7eb}
.sw-scned-banners .sw-closeguard{margin:0}
.sw-scned-left{flex:0 0 392px;width:392px;min-width:280px;display:flex;flex-direction:column;min-height:0;background:var(--sw-pane-side);border-right:1px solid var(--sw-line);box-sizing:border-box}
.sw-scned-ltop{display:flex;align-items:center;gap:5px;height:var(--sw-pane-hd-h,48px);min-height:var(--sw-pane-hd-h,48px);padding:0 10px;border-bottom:1px solid var(--sw-line);flex:none;flex-wrap:nowrap;background:#fff;box-sizing:border-box}
.sw-scned-searchbox{position:relative;flex:1 1 0;min-width:96px;display:flex;align-items:center}
.sw-scned-q{width:100%;height:28px;padding:0 24px 0 8px;background:#fff;border-radius:7px;font-size:12.5px;box-sizing:border-box}
.sw-scned-qclr{position:absolute;right:4px;border:none;background:transparent;color:#94a3b8;cursor:pointer;font-size:14px;line-height:1;padding:2px 5px;border-radius:4px}
.sw-scned-qclr:hover{background:#f1f5f9;color:#0f172a}
.sw-scned-foldbtn,.sw-scned-addbtn{flex:none;white-space:nowrap;height:28px;min-height:28px;padding:0 8px;font-size:12px}
.sw-scned-tree{flex:1 1 auto;min-height:0;overflow-x:hidden;overflow-y:auto;scrollbar-gutter:stable;padding:6px 0 14px;background:var(--sw-pane-side)}
.sw-scned-mod{display:flex;flex-direction:column}
.sw-scned-tree>.sw-scned-mod+.sw-scned-mod>.sw-scned-row.lv-0{margin-top:5px}
.sw-scned-kids{display:flex;flex-direction:column;margin-left:13px;padding-left:6px;border-left:1px solid #e2e8f0}
.sw-scned-kids.lv-0{margin-left:19px}
.sw-scned-row{position:relative;display:flex;align-items:center;gap:6px;padding:5px 8px 5px 6px;margin:1px 6px 1px 0;border-radius:6px;cursor:pointer;color:var(--sw-ink);min-width:0;box-sizing:border-box;border-bottom:none;transition:background-color .1s,color .1s,opacity .12s,box-shadow .12s}
.sw-scned-draggrip{flex:none;width:12px;height:16px;display:inline-flex;align-items:center;justify-content:center;color:#94a3b8;opacity:0;cursor:grab;transition:opacity .12s,color .12s;margin-left:-2px}
.sw-scned-row:hover .sw-scned-draggrip,.sw-scned-row.on .sw-scned-draggrip{opacity:.72}
.sw-scned-draggrip:hover{opacity:1 !important;color:var(--sw-ink2,#475569)}
.sw-scned-row.is-dragging{opacity:.42}
.sw-scned-row.is-drop-before::before{content:'';position:absolute;left:4px;right:4px;top:-2px;height:2px;border-radius:2px;background:#2563eb;pointer-events:none;z-index:4}
.sw-scned-row.is-drop-after::after{content:'';position:absolute;left:4px;right:4px;bottom:-2px;height:2px;border-radius:2px;background:#2563eb;pointer-events:none;z-index:4}
.sw-scned-row.is-drop-inside{background:rgba(37,99,235,.10) !important;box-shadow:inset 0 0 0 1.5px #2563eb !important}
.sw-scned-row.is-mod.lv-0{margin:1px 6px;padding:6px 8px 6px 6px;background:#f1f5f9;font-size:13.5px;font-weight:650;color:#0f172a}
.sw-scned-row.is-mod.lv-sub{background:transparent;font-size:13px;font-weight:550;color:#1e293b}
.sw-scned-row.is-task{background:transparent;font-size:12.5px;font-weight:400;color:var(--sw-ink2,#475569);padding-left:7px}
.sw-scned-row:hover{background:#f1f5f9}
.sw-scned-row.is-mod.lv-0:hover{background:#e8eef6}
.sw-scned-row.on,.sw-scned-row.is-mod.lv-0.on{background:#eff6ff;box-shadow:inset 2.5px 0 0 #2563eb}
.sw-scned-row.on .sw-scned-rt{color:#1d4ed8;font-weight:600}
.sw-scned-row.on .sw-scned-num{color:#2563eb}
.sw-scned-row.on .sw-scned-num.lv-0{color:#1d4ed8;font-weight:600}
.sw-scned-row.on .sw-scned-dot{background:#2563eb}
.sw-scned-caret{flex:none;width:16px;height:18px;display:inline-flex;align-items:center;justify-content:center;color:var(--sw-mut,#64748b);font-size:11px;border-radius:4px;user-select:none}
.sw-scned-caret:hover{background:#dbeafe;color:#1d4ed8}
.sw-scned-dot{flex:none;width:4px;height:4px;border-radius:50%;background:#cbd5e1;margin:0 3px}
.sw-scned-num{flex:none;font-family:inherit;font-size:12.5px;font-weight:500;line-height:1.4;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-scned-num.lv-0{font-size:inherit;font-weight:inherit;line-height:1.4;color:inherit}
.sw-scned-rt{flex:1;min-width:80px;font-size:inherit;font-weight:inherit;color:inherit;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-scned-rt.mod{font-weight:inherit;color:inherit}
.sw-scned-kind{flex:none;font-size:10.5px;font-weight:500;line-height:16px;padding:0 5px;border-radius:4px;white-space:nowrap}
.sw-scned-kind.is-pre{background:#eff6ff;color:#2563eb;border:1px solid #dbeafe}
.sw-scned-kind.is-deliv{background:#f0fdf4;color:#15803d;border:1px solid #dcfce7}
.sw-scned-row .sw-scned-opt{font-size:10.5px;color:#94a3b8;background:transparent;border:none;padding:0 2px;font-weight:400}
.sw-scned-cnt{flex:none;font-size:11px;font-weight:500;color:#94a3b8;background:transparent;padding:0 2px;line-height:1.4;font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-scned-cnt.sub{color:#cbd5e1}
.sw-scned-row:hover .sw-scned-cnt{color:var(--sw-mut,#64748b)}
.sw-scned-dep{flex:none;font-size:11px;line-height:1.4;padding:0 2px;border-radius:999px;white-space:nowrap;font-variant-numeric:tabular-nums}
.sw-scned-dep.has{color:#94a3b8;background:transparent;border:none;font-weight:400}
.sw-scned-row:hover .sw-scned-dep.has,.sw-scned-row.on .sw-scned-dep.has{color:var(--sw-ink2,#475569)}
.sw-scned-dep.miss{color:#b91c1c;background:#fef2f2;border:1px solid #fecaca;padding:1px 6px;font-weight:600}
.sw-scned-missbadge{flex:none;font-size:11px;line-height:1.4;padding:0 5px;border-radius:4px;background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;white-space:nowrap}
.sw-scned-hl{background:#fef08a;color:#0f172a;border-radius:2px;padding:0 1px}
.sw-scned-main{flex:1;min-width:0;min-height:0;overflow:hidden;background:var(--sw-pane-main);display:flex;flex-direction:column}
.sw-scned-sticky-l{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.sw-scned-sticky-top{display:flex;align-items:center;gap:6px;flex-wrap:nowrap;min-width:0}
.sw-scned-sticky-t{font-size:14px;font-weight:650;color:#0f172a;line-height:1.25;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-scned-sticky-path{display:flex;align-items:center;gap:3px;flex-wrap:nowrap;overflow:hidden;font-size:12px;line-height:1.35;color:var(--sw-mut,#64748b);min-width:0}
.sw-scned-crumb{border:none;background:transparent;padding:0 3px;color:var(--sw-mut,#64748b);font-size:12px;cursor:pointer;border-radius:4px;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-scned-crumb:hover{color:#1d4ed8;background:#eff6ff}
.sw-scned-crumb-sep{color:#cbd5e1;user-select:none}
.sw-scned-sticky-acts{display:flex;align-items:center;gap:6px;flex-wrap:nowrap;flex:none}
.sw-scned-canvas{flex:1;min-height:0;width:100%;max-width:none;padding:14px 20px 16px;overflow:auto;box-sizing:border-box;display:flex;flex-direction:column;gap:12px}
.sw-scned-canvas>.sw-block{flex:none;margin:0;background:#fff;border-radius:10px;border:1px solid #e5e7eb;box-shadow:0 1px 2px rgba(15,23,42,.04);overflow:hidden;overflow:clip}
.sw-scned-canvas>.sw-block:last-child{flex:1;min-height:0;display:flex;flex-direction:column}
.sw-scned-canvas>.sw-block>.sw-block-h{flex:none;display:flex;align-items:center;gap:8px;padding:9px 16px;min-height:40px;background:#fafbfc;border-bottom:1px solid #eef2f7;font-size:13.5px;font-weight:650;box-sizing:border-box}
.sw-scned-canvas>.sw-block>.sw-block-b{padding:14px 16px;font-size:13.5px;line-height:1.55}
.sw-scned-canvas>.sw-block:last-child>.sw-block-b{flex:1;min-height:0;display:flex;flex-direction:column}
.sw-scned-canvas>.sw-block>.sw-block-b.sw-scned-listb{padding:6px 8px}
.sw-scned-grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 16px}
.sw-scned-grid2 .sw-field label{font-size:12.5px;font-weight:600;color:var(--sw-ink2,#475569)}
.sw-scned-grid2 .sw-input{width:100%;box-sizing:border-box;height:34px;font-size:13.5px;padding:4px 10px}
.sw-scned-optrow{margin-top:12px;padding-top:10px;border-top:1px solid var(--sw-hairline,#e2e8f0);display:flex;align-items:center}
.sw-scned-optchk{display:inline-flex;align-items:center;gap:7px;font-size:12.5px;line-height:1.45;color:var(--sw-ink2,#334155);cursor:pointer;user-select:none}
.sw-scned-optchk>input[type="checkbox"]{margin:0;width:14px;height:14px;accent-color:#2563eb;cursor:pointer;flex:none}
.sw-scned-keypill{margin-left:auto;font-family:inherit;font-size:11.5px;font-weight:500;color:var(--sw-mut,#64748b);background:#f1f5f9;border:1px solid #e2e8f0;border-radius:6px;padding:1px 8px;max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-scned-subempty{padding:20px 12px;font-size:13px;color:var(--sw-mut);text-align:center}
.sw-scned-sublist{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:2px}
.sw-scned-subrow{display:flex;align-items:center;gap:8px;width:100%;text-align:left;padding:8px 10px;border:1px solid transparent;border-radius:7px;background:transparent;cursor:pointer;color:var(--sw-ink);box-sizing:border-box;transition:background-color .1s,border-color .1s}
.sw-scned-subrow:hover{background:#f8fafc;border-color:#e2e8f0}
.sw-scned-subidx{flex:none;width:22px;text-align:right;font-size:12px;color:#94a3b8;font-variant-numeric:tabular-nums}
.sw-scned-subt{flex:1;min-width:0;font-size:13.5px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-scned-subarr{flex:none;color:#cbd5e1;font-size:15px;line-height:1;padding-left:2px}
.sw-scned-subrow:hover .sw-scned-subarr{color:#2563eb}
.sw-scned-depbody{flex:1;min-height:0;display:flex;flex-direction:column;gap:12px}
.sw-scned-depempty{flex:none;font-size:13px;color:var(--sw-mut,#64748b);padding:8px 10px;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:8px}
.sw-scned-deppick{flex:1;min-height:0;display:flex;flex-direction:column;gap:8px;padding-top:10px;border-top:1px solid #eef2f7}
.sw-scned-deptools{flex:none;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sw-scned-depcnt{font-size:12px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums;white-space:nowrap;flex:none}
.sw-scned-deplist{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;flex:1;min-height:180px;align-content:start;overflow-x:hidden;overflow-y:auto;padding-right:2px}
.sw-scned-depitem{display:flex;align-items:center;gap:7px;padding:6px 9px;border:1px solid #e5e7eb;border-radius:7px;background:#fff;cursor:pointer;font-size:13px;min-width:0;box-sizing:border-box;transition:border-color .1s,background-color .1s}
.sw-scned-depitem:hover{background:#f8fafc;border-color:#cbd5e1}
.sw-scned-depitem.on{background:#eff6ff;border-color:#93c5fd}
.sw-scned-depitem input{flex:none;margin:0;accent-color:#2563eb}
.sw-scned-depitem-t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--sw-ink)}
.sw-scned-depitem-m{display:inline-flex;align-items:center;flex:none;max-width:110px;font-size:11px;color:var(--sw-mut,#64748b);background:#f1f5f9;border-radius:4px;padding:1px 6px;overflow:hidden;white-space:nowrap}
@media (max-width:960px){
  .sw-sheet.sw-scned-sheet{width:100vw;height:94vh;max-height:96vh;border-radius:8px}
  .sw-sheet.sw-scned-sheet>.sw-sheet-h{flex-wrap:wrap;gap:6px 8px;padding:8px 12px}
  .sw-scned-headl,.sw-scned-headr{flex-wrap:wrap;gap:6px}
  .sw-scned-headr{margin-left:auto}
  .sw-scned-left{flex:none;width:100%;min-width:0;max-height:38vh;border-right:none;border-bottom:1px solid #e5e7eb}
  .sw-scned-grid2,.sw-scned-deplist{grid-template-columns:1fr}
  .sw-scned-canvas{padding:10px 14px 20px}
}
@media (max-width:900px){
  .sw-scned-fwsel,.sw-scned-headl .sw-uisel-btn{max-width:150px}
  .sw-scned-fmtsel,.sw-scned-headr .sw-uisel-btn{max-width:148px}
}
.sw-scned-helprow{display:flex;align-items:baseline;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px solid var(--sw-hairline,rgba(15,23,42,.08));font-size:13px}
.sw-scned-helplbl{flex:none;color:var(--sw-mut,#64748b);font-size:12.5px}
.sw-scned-helpval{min-width:0;color:var(--sw-ink,#0f172a);font-weight:500;text-align:right;overflow-wrap:anywhere}
@media (max-width:768px){
  .sw-sheet.sw-scned-sheet>.sw-sheet-h{flex-wrap:nowrap;align-items:center;gap:6px;padding:calc(6px + env(safe-area-inset-top, 0px)) 10px 6px;min-height:44px}
  .sw-sheet.sw-scned-sheet>.sw-sheet-h>.sw-sheet-t,.sw-sheet.sw-scned-sheet>.sw-sheet-h>.sw-hdr-titlewrap{order:1;flex:none}
  .sw-sheet.sw-scned-sheet>.sw-sheet-h>.sw-scned-headl{order:2;flex:1 1 0;min-width:0;flex-wrap:nowrap;gap:5px}
  .sw-sheet.sw-scned-sheet>.sw-sheet-h>.sw-scned-headl .sw-scned-scnsel,.sw-sheet.sw-scned-sheet>.sw-sheet-h>.sw-scned-headl .sw-scned-fwsel,.sw-sheet.sw-scned-sheet>.sw-sheet-h>.sw-scned-headl .sw-uisel-btn{flex:1 1 0;min-width:0;max-width:none;width:auto}
  .sw-sheet.sw-scned-sheet>.sw-sheet-h>.sw-scned-headl .sw-scned-namepill{flex:0 1 auto;min-width:0;max-width:none}
  .sw-sheet.sw-scned-sheet>.sw-sheet-h>.sw-scned-mob-treeacts{order:3;display:inline-flex;align-items:center;gap:5px;flex:none}
  .sw-sheet.sw-scned-sheet>.sw-sheet-h>.sw-x{order:4;flex:none;margin-left:0;width:32px;height:32px;min-width:32px;min-height:32px}
  .sw-sheet.sw-scned-sheet>.sw-sheet-h>.sw-grow{display:none}
  .sw-sheet.sw-scned-sheet.is-mob-detail>.sw-sheet-h>.sw-scned-mob-headl{order:0;display:inline-flex;align-items:center;gap:6px;flex:none}
  .sw-sheet.sw-scned-sheet.is-mob-detail>.sw-sheet-h>.sw-sheet-t,.sw-sheet.sw-scned-sheet.is-mob-detail>.sw-sheet-h>.sw-hdr-titlewrap{order:1;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14.5px;font-weight:600}
  .sw-sheet.sw-scned-sheet.is-mob-detail>.sw-sheet-h>.sw-hdr-titlewrap>.sw-sheet-t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px}
  .sw-sheet.sw-scned-sheet.is-mob-detail>.sw-sheet-h>.sw-scned-mob-detacts{order:2;display:inline-flex;align-items:center;gap:6px;flex:none}
  .sw-sheet.sw-scned-sheet.is-mob-detail>.sw-sheet-h>.sw-x{order:3;flex:none}
  .sw-sheet.sw-scned-sheet>.sw-sheet-h>.sw-scned-headr{order:4;flex:1 0 100%;width:100%;margin-left:0;flex-wrap:nowrap;justify-content:flex-start;gap:6px;min-width:0}
  .sw-scned-headr .sw-scned-fmtsel,.sw-scned-headr .sw-uisel-btn{flex:1 1 0;min-width:0;max-width:none;width:100%}
  .sw-scned-headr .sw-mini,.sw-scned-headr .sw-btn{flex:none;padding:0 8px}
}
@media (max-width:640px){
  .sw-scned-ltop{gap:4px;padding:0 8px}
  .sw-scned-searchbox{min-width:0}
  .sw-scned-q{padding:0 20px 0 7px;font-size:12px}
  .sw-scned-foldbtn,.sw-scned-addbtn{padding:0 6px;gap:3px;font-size:12px}
}
@media (max-width:820px){.sw-dlgs{grid-template-columns:1fr}}
@media (min-width:769px) and (max-width:1279px){
  .sw-home-topbar{padding:0 12px;gap:8px}
  .sw-home-topbar-r{gap:2px;padding-right:4px}
  .sw-home-topbar-r .sw-home-navbtn{padding:0 7px;font-size:13px;gap:4px}
  .sw-home-topbar-r .sw-home-navbtn.sw-home-cloudbtn{gap:6px}
  .sw-home-nav-sep{margin:0 2px}
}
@media (min-width:769px) and (max-width:960px){
  .sw-home-topbar{padding:0 8px;gap:6px}
  .sw-home-brand-t{font-size:15px}
  .sw-home-ver{display:none}
  .sw-home-topbar-r{gap:1px;padding-right:0}
  .sw-home-topbar-r .sw-home-navbtn{padding:0 5px;font-size:12.5px;gap:3px}
  .sw-home-topbar-r .sw-home-navbtn.sw-home-cloudbtn{gap:5px}
  .sw-home-topbar-r .sw-home-ic{width:14px;height:14px}
}
@media (min-width:769px) and (max-width:900px){
  .sw-home-topbar-r .sw-theme-trigger{padding:0 7px}
  .sw-home-topbar-r .sw-theme-trigger>span:last-child{display:none}
}
@media (max-width:768px){
  .sw-home-topbar{height:var(--sw-topbar-h);min-height:var(--sw-topbar-h);padding:0 10px 0 12px;gap:6px;flex-wrap:nowrap;flex-direction:row;align-items:center;justify-content:space-between}
  .sw-home-topbar-l{order:1;gap:6px}
  .sw-home-brand-t{font-size:15.5px}
  .sw-home-ver{font-size:11px;padding:1px 6px}
  .sw-home-topbar-mobquick{display:inline-flex;order:2;margin-left:auto;gap:2px;flex:none}
  .sw-home-topbar-mobquick .sw-home-navbtn,.sw-home-topbar-mobquick .sw-home-mobqbtn{height:32px;min-height:32px;padding:0 7px;font-size:12.5px;gap:4px}
  .sw-home-topbar-mobquick .sw-home-cloudbtn{gap:6px}
  .sw-home-topbar .sw-home-topbar-r{display:none}
  .sw-home-main-in{padding:16px 14px calc(88px + env(safe-area-inset-bottom, 0px));gap:14px}
  .sw-home-head{gap:10px}
  .sw-home-proj-col .sw-home-acts{flex-wrap:wrap;width:100%;gap:8px}
  .sw-home-proj-col .sw-home-acts .sw-btn,.sw-home-proj-col .sw-home-acts .sw-create-go{min-height:34px;height:34px;padding:0 11px;font-size:13px}
  .sw-home-filterbar{gap:8px}
  .sw-home-combosearch{order:-1;flex:1 0 100%;min-width:0;max-width:100%}
  .sw-home-filterbar>.sw-home-scn-wrap{flex:1 1 calc(50% - 4px);min-width:0;max-width:none}
  .sw-home-filterbar>.sw-home-scn-wrap>.sw-home-scn-trigger{width:100%;justify-content:space-between}
  .sw-home-scn-lbl{max-width:none;min-width:0;flex:1;text-align:left}
}
@media (max-width:400px){
  .sw-home-topbar{padding:0 8px 0 10px;gap:4px}
  .sw-home-ver{display:none}
  .sw-home-topbar-mobquick .sw-home-navbtn,.sw-home-topbar-mobquick .sw-home-mobqbtn{padding:0 5.5px;font-size:12px}
  .sw-home-more-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media (max-width:359px){.sw-home-topbar-mobquick .sw-home-cloudbtn>span:last-child{display:none}}

/* ==== 10. 内容版本中心、红线修订与版本对比 ==== */
.sw-vc{flex:1;min-height:0;display:flex;flex-direction:column;background:var(--sw-bg)}
.sw-vc-head{display:flex;align-items:center;gap:8px;padding:8px 14px;border-bottom:1px solid var(--sw-line);background:var(--sw-card);flex:none}
.sw-vc-tabseg{margin-left:8px;flex:none}
.sw-vc-tabseg>button{height:100%;padding:0 11px;font-size:13px}
.sw-vc-body{flex:1;min-height:0;display:flex;overflow:hidden}
.sw-vc-side{flex:0 0 264px;min-width:220px;display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--sw-line);background:var(--sw-card)}
.sw-vc-side-top{padding:8px;border-bottom:1px solid var(--sw-line);display:flex;flex-direction:column;gap:6px}
.sw-vc-search{width:100%;box-sizing:border-box}
.sw-vc-batch-bar{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 8px;border-radius:6px;background:var(--sw-accent-soft,#eff6ff);border:1px solid rgba(37,99,235,.22)}
.sw-vc-batch-label{font-size:12px;font-weight:600;color:var(--sw-accent,#2563eb);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-vc-filters{display:flex;align-items:center;gap:6px}
.sw-vc-filters .sw-nlm-vseg{flex:1;min-width:0;height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);box-sizing:border-box}
.sw-vc-filters .sw-nlm-vseg button{flex:1;height:100%;min-height:0;padding:0 8px;display:inline-flex;align-items:center;justify-content:center;line-height:1}
.sw-vc-side-top .sw-vc-filters .sw-mini,.sw-vc-side-top .sw-vc-filters>:not(.sw-nlm-vseg) button,.sw-vc-filters>button{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;line-height:1;flex:none}
.sw-vc-fold-acts{display:inline-flex;align-items:center;gap:5px;flex:none}
.sw-vc-fold-acts .sw-mini{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);padding:0 9px;font-size:12.5px;box-sizing:border-box}
.sw-vc-list{flex:1;overflow:auto;padding:5px 6px 10px;display:flex;flex-direction:column;gap:1px}
.sw-vc-tmod{display:flex;flex-direction:column}
.sw-vc-chap{display:flex;align-items:center;gap:6px;min-height:30px;padding:3px 6px;border-radius:6px;cursor:pointer;user-select:none;color:#334155;font-size:13px;font-weight:500;line-height:1.4;min-width:0;box-sizing:border-box}
.sw-vc-chap.is-root{color:#0f172a;font-size:13.5px;font-weight:600;margin-top:2px}
.sw-vc-chap:hover,.sw-vc-leaf:hover{background:var(--sw-soft)}
.sw-vc-caret{width:16px;flex:none;color:var(--sw-mut);font-size:11.5px;display:inline-flex;align-items:center;justify-content:center;line-height:1}
.sw-vc-chap-t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-vc-tkids{display:flex;flex-direction:column;gap:1px}
.sw-vc-leaf{display:flex;align-items:center;gap:6px;min-height:30px;padding:3px 6px;border-radius:6px;cursor:pointer;border:1px solid transparent;box-sizing:border-box;min-width:0;color:var(--sw-ink);transition:background-color .1s,border-color .1s}
.sw-vc-leaf.on{background:#eff6ff;border-color:transparent;box-shadow:inset 2px 0 0 var(--sw-accent);color:#1e3a8a;font-weight:500}
.sw-vc-leaf-t{flex:1;min-width:0;font-size:13px;font-weight:400;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-vc-leaf.is-root .sw-vc-leaf-t{font-size:13.5px;font-weight:600;color:#0f172a}
.sw-vc-hnum{color:var(--sw-mut,#64748b);font-size:.92em;font-weight:500;margin-right:5px;font-variant-numeric:tabular-nums;flex:none}
.sw-vc-chap.is-root .sw-vc-hnum,.sw-vc-leaf.is-root .sw-vc-hnum{font-weight:inherit;color:inherit;font-size:1em}
.sw-vc-leaf.on .sw-vc-hnum{color:#3b82f6}
.sw-vc-leaf-ver{flex:none;font-size:11.5px;font-variant-numeric:tabular-nums;line-height:1;padding:2px 5px;border-radius:4px;white-space:nowrap}
.sw-vc-leaf-ver.is-multi{color:#2563eb;background:#eff6ff;font-weight:600}
.sw-vc-leaf-ver.is-single{color:#94a3b8;background:transparent}
.sw-vc-leaf-ver.is-empty{color:#cbd5e1;background:transparent}
.sw-vc-mid{flex:0 0 320px;min-width:260px;max-width:380px;display:flex;flex-direction:column;min-height:0;overflow:hidden;border-right:1px solid var(--sw-line);background:var(--sw-bg)}
.sw-vc-main-in{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.sw-vc-reader-pane{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0;overflow:hidden;background:var(--sw-card)}
.sw-vc-reader-in{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.sw-vc-reader-b{flex:1;min-height:0;overflow:auto;padding:16px 22px 24px;background:var(--sw-card)}
.sw-vc-vrow-top{display:flex;align-items:center;gap:6px;flex-wrap:nowrap;width:100%;min-width:0;flex:none}
.sw-vc-vrow-sub{flex:none;font-size:12px;color:var(--sw-mut);font-variant-numeric:tabular-nums;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-vc-vrow .sw-vnote-bar{margin-top:2px;padding:4px 8px;font-size:12px;line-height:1.45}
.sw-vc-inline-bar{margin:8px 14px 0;flex:none;width:auto}
.sw-vc-mob-backbar{height:auto;min-height:44px;padding:5px 10px}
.sw-vc-mob-tw{flex:1;min-width:0}
.sw-vc-hero,.sw-vc-mid-h{height:var(--sw-pane-hd-h,48px);min-height:var(--sw-pane-hd-h,48px);box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 12px;border-bottom:1px solid var(--sw-line);background:var(--sw-card);flex:none}
.sw-vc-hero-t{flex:1;min-width:0;font-size:14.5px;font-weight:650;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-vc-empty{padding:22px 16px;font-size:13.5px;line-height:1.8;color:var(--sw-mut)}
.sw-vc-svg-wrap{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.sw-vc-svg-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:8px 14px;border-bottom:1px solid var(--sw-line);background:var(--sw-card);flex:none}
.sw-vc-svg-bgseg{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px)}
.sw-vc-svg-bgseg button{height:100%;padding:0 9px;font-size:12px}
.sw-vc-svg-zoom{display:inline-flex;align-items:center;gap:4px}
.sw-vc-svg-card{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--sw-line);border-radius:8px;background:var(--sw-card)}
.sw-vc-svg-card.is-single{border:none;border-radius:0;position:relative}
.sw-vc-svg-card-h{display:flex;align-items:center;gap:6px;padding:7px 10px;border-bottom:1px solid var(--sw-line);background:var(--sw-soft);font-size:12.5px;flex:none}
.sw-vc-svg-tag{font-size:11.5px;padding:1px 6px;border-radius:4px;background:#eef2ff;color:#3730a3;font-weight:600}
.sw-vc-svg-stage{flex:1;min-height:180px;overflow:auto;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;padding-bottom:54px}
.sw-vc-svg-stage.is-zoomed{align-items:flex-start;justify-content:flex-start}
.sw-vc-svg-stage.is-checker{background-color:#f8fafc;background-image:linear-gradient(45deg,#e2e8f0 25%,transparent 25%),linear-gradient(-45deg,#e2e8f0 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#e2e8f0 75%),linear-gradient(-45deg,transparent 75%,#e2e8f0 75%);background-size:16px 16px;background-position:0 0,0 8px,8px -8px,-8px 0}
.sw-vc-svg-stage.is-white{background:#ffffff}
.sw-vc-svg-img{max-width:100%;max-height:100%;height:auto;object-fit:contain;display:block;border-radius:4px;box-shadow:0 1px 4px rgba(15,23,42,.08);background:transparent}
.sw-vc-svg-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 14px;border-top:1px solid var(--sw-line);background:var(--sw-card);font-size:12px;color:var(--sw-mut);flex:none;flex-wrap:wrap}
.sw-vc-svg-fname{font-weight:500;color:var(--sw-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-vc-svg-err{font-size:13px;color:var(--sw-mut);text-align:center;padding:16px}
.sw-vc-svg-cmp-heads{flex:none}
.sw-vc-svg-cmp{flex:1;min-height:0;overflow:auto;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;padding:12px 14px;box-sizing:border-box}
.sw-vc-svg-wrap.is-compact .sw-vc-svg-cmp,.sw-vc-svg-wrap.is-compact .sw-vc-svg-cmp-heads{grid-template-columns:minmax(0,1fr)}
.sw-vc-toolbar{display:flex;align-items:center;padding:6px 12px;border-bottom:1px solid var(--sw-line);background:var(--sw-card);flex:none}
.sw-vc-toolbar .sw-hscroll-inner.sw-vc-cmp{justify-content:safe center}
.sw-vc-cmp{display:inline-flex;align-items:center;gap:5px;font-size:13px;color:var(--sw-mut);flex-wrap:nowrap}
.sw-vc-sel{min-height:var(--sw-subbar-h,28px);height:var(--sw-subbar-h,28px);padding:0 8px;border-radius:7px;font-size:12.5px;background:var(--sw-btn-bg);border:1px solid var(--sw-btn-bd);color:var(--sw-btn-fg);box-sizing:border-box;transition:background-color .12s,border-color .12s,color .12s}
.sw-vc-sel:hover:not(:disabled){background:var(--sw-btn-hov-bg);border-color:var(--sw-btn-hov-bd);color:var(--sw-btn-hov-fg)}
.sw-vc-mobbar{flex:none;padding:6px 10px;background:#f8fafc;border-bottom:1px solid var(--sw-line);box-sizing:border-box}
.sw-vc-vlist{flex:1;min-height:0;overflow:auto;padding:8px 12px;display:flex;flex-direction:column;gap:6px}
.sw-vc-vrow{display:flex;flex-direction:column;align-items:stretch;gap:3px;padding:8px 10px;border:1px solid var(--sw-line);border-radius:8px;background:var(--sw-card);cursor:pointer;transition:background-color .1s,border-color .1s}
.sw-vc-vrow:hover{background:#f8fafc}
.sw-vc-vn{font-size:13.5px;font-weight:650;font-variant-numeric:tabular-nums;color:var(--sw-ink);flex:none}
.sw-vc-vat,.sw-vc-vsize,.sw-vc-vkind{font-size:12px;color:var(--sw-mut)}
.sw-vc-vkind{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:0 1 auto}
.sw-vc-vbadges{display:inline-flex;align-items:center;gap:4px;flex:none}
.sw-badge-cur{background:#eef2ff;color:#3730a3}
.sw-badge-ok{background:#ecfdf5;color:#047857}
.sw-badge-warn{background:#fffbeb;color:#b45309}
.sw-vc-confirm{display:flex;align-items:center;gap:6px;flex-wrap:wrap;width:100%}
.sw-mini.danger,.sw-mini.danger.solid{background:var(--sw-danger-bg);border-color:var(--sw-danger-bg);color:#fff;font-weight:600}
.sw-mini.danger:hover:not(:disabled),.sw-mini.danger.solid:hover:not(:disabled){background:var(--sw-danger-hov);border-color:var(--sw-danger-hov);color:#fff}
.sw-mini.danger:disabled,.sw-mini.danger:disabled:hover,.sw-mini.danger.solid:disabled,.sw-mini.danger.solid:disabled:hover{background:var(--sw-danger-bg);border-color:var(--sw-danger-bg);color:#fff;opacity:.45;cursor:not-allowed;box-shadow:none}
.sw-vc-cmpbox{margin:8px 14px;border:1px solid var(--sw-line);border-radius:9px;background:var(--sw-card);display:flex;flex-direction:column;min-height:0;flex:1}
.sw-vc-reader-h{height:var(--sw-pane-hd-h,48px);min-height:var(--sw-pane-hd-h,48px);box-sizing:border-box;display:flex;align-items:center;flex-wrap:nowrap;gap:6px;padding:0 14px;border-bottom:1px solid var(--sw-line);background:var(--sw-card);font-size:13px;flex:none}
.sw-vc-reader-hl{display:inline-flex;align-items:center;gap:6px;flex:0 0 auto;white-space:nowrap}
.sw-vc-reader-acts{display:inline-flex;align-items:center;gap:6px;margin-left:auto;flex:0 0 auto;white-space:nowrap}
.sw-vc-reader-h b,.sw-vc-reader-h .sw-badge,.sw-vc-reader-h .sw-mini,.sw-vc-reader-h button{white-space:nowrap;flex-shrink:0}
.sw-vc-merge{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column}
.sw-rl{display:flex;flex-direction:column;min-height:0;flex:1;overflow:hidden}
.sw-rl-top{display:flex;align-items:center;gap:8px;padding:7px 14px;border-bottom:1px solid var(--sw-line);font-size:12.5px;color:var(--sw-mut);flex-wrap:wrap;flex:none;background:var(--sw-card)}
.sw-rl-body{flex:1;min-height:0;overflow:auto;padding:0;font-size:14px;line-height:1.75;background:var(--sw-card)}
.sw-rl-body.rendered{-webkit-font-smoothing:auto;-moz-osx-font-smoothing:auto;text-rendering:optimizeLegibility}
.sw-rl-body.source{font-family:var(--sw-font-mono);font-size:12.5px;line-height:1.7}
.sw-rl-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:stretch;width:100%}
.sw-rl-head{position:sticky;top:0;z-index:2;background:#f3f4f6;color:var(--sw-ink);font-family:var(--sw-font-sans);font-size:12.5px;font-weight:700;height:42px;min-height:42px;padding:0 14px;border-bottom:1px solid var(--sw-line);display:flex;align-items:center;gap:6px;box-sizing:border-box;flex:none}
.sw-rl-head-t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.sw-rl-head.left{border-right:1px solid var(--sw-line)}
.sw-rl-row{display:contents}
.sw-rl-cell{padding:6px 16px;border-bottom:1px solid rgba(15,23,42,.06);white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;color:var(--sw-ink);min-height:1.75em}
.sw-rl-cell.is-h{padding-top:10px;padding-bottom:6px;font-weight:650;line-height:1.5}
.sw-rl-cell.is-h1{font-size:16px}
.sw-rl-cell.is-h2{font-size:15px}
.sw-rl-cell.is-h3{font-size:14.5px}
.sw-rl-cell.is-h4,.sw-rl-cell.is-h5,.sw-rl-cell.is-h6{font-size:14px}
.sw-rl-cell.is-p{text-align:justify;text-justify:inter-ideograph}
.sw-rl-cell.is-cap,.sw-rl-cell.is-caption{text-align:center;font-size:12.5px;font-weight:600;color:var(--sw-ink)}
.sw-rl-cell.is-code{font-family:var(--sw-font-mono);font-size:12.5px;line-height:1.6;background:rgba(15,23,42,.02)}
.sw-rl-cell.is-table-row{padding:3px 10px}
.sw-rl-cell.is-table-block{padding:8px 12px;white-space:normal;overflow-wrap:normal;word-break:normal;min-width:0}
.sw-rl-tblwrap{overflow-x:auto;-webkit-overflow-scrolling:touch;max-width:100%;width:100%;box-sizing:border-box;border-radius:4px}
table.sw-rl-tbl{--sw-rl-tbl-border:#cbd5e1;--sw-rl-tbl-strong:#334155;--sw-rl-tbl-th-bg:#f3f4f6;border-collapse:collapse;width:100%;font-size:12.5px;line-height:1.5;table-layout:auto;color:var(--sw-ink);background:var(--sw-card)}
table.sw-rl-tbl th,table.sw-rl-tbl td{padding:5px 8px;min-width:56px;white-space:pre-wrap;word-break:break-word;overflow-wrap:break-word;vertical-align:middle;box-sizing:border-box}
table.sw-rl-tbl.is-wide th,table.sw-rl-tbl.is-wide td{min-width:74px;padding:4px 7px;font-size:12px}
table.sw-rl-tbl th{background:var(--sw-rl-tbl-th-bg);font-weight:700;text-align:center}
table.sw-rl-tbl.is-grid th,table.sw-rl-tbl.is-grid td{border:1px solid var(--sw-rl-tbl-border)}
table.sw-rl-tbl.is-doubleouter{border:3px double var(--sw-rl-tbl-strong)}
table.sw-rl-tbl.is-doubleouter th,table.sw-rl-tbl.is-doubleouter td{border:1px solid var(--sw-rl-tbl-border)}
table.sw-rl-tbl.is-threeline{border-top:2px solid var(--sw-rl-tbl-strong);border-bottom:2px solid var(--sw-rl-tbl-strong);border-left:none;border-right:none}
table.sw-rl-tbl.is-threeline th{border:none;border-bottom:1px solid var(--sw-rl-tbl-strong);background:transparent}
table.sw-rl-tbl.is-threeline td{border:none}
table.sw-rl-tbl.is-borderless,table.sw-rl-tbl.is-borderless th,table.sw-rl-tbl.is-borderless td{border:none;background:transparent}
table.sw-rl-tbl .sw-rl-tr.is-del td,table.sw-rl-tbl .sw-rl-tr.is-del th{background:#fef2f2;color:#991b1b}
table.sw-rl-tbl .sw-rl-tr.is-ins td,table.sw-rl-tbl .sw-rl-tr.is-ins th{background:#eff6ff;color:#1d4ed8}
table.sw-rl-tbl .sw-rl-td.is-del:not(.has-shading){background:#fef2f2;color:#991b1b}
table.sw-rl-tbl .sw-rl-td.is-ins:not(.has-shading){background:#eff6ff;color:#1d4ed8}
table.sw-rl-tbl .sw-rl-td.is-chg-l:not(.has-shading){background:#fff5f5}
table.sw-rl-tbl .sw-rl-td.is-chg-r:not(.has-shading){background:#f0f7ff}
table.sw-rl-tbl .sw-rl-td.is-fmt:not(.has-shading){background:#fffbeb}
table.sw-rl-tbl .sw-rl-td.has-shading.is-del,table.sw-rl-tbl .sw-rl-td.has-shading.is-chg-l{box-shadow:inset 0 0 0 2px rgba(220,38,38,.55)}
table.sw-rl-tbl .sw-rl-td.has-shading.is-ins,table.sw-rl-tbl .sw-rl-td.has-shading.is-chg-r{box-shadow:inset 0 0 0 2px rgba(37,99,235,.55)}
table.sw-rl-tbl .sw-rl-td.has-shading.is-fmt{box-shadow:inset 0 0 0 2px rgba(217,119,6,.65)}
table.sw-rl-tbl .sw-rl-td.is-jump-active,table.sw-rl-tbl .sw-rl-tr.is-jump-active td,table.sw-rl-tbl .sw-rl-tr.is-jump-active th{box-shadow:inset 0 0 0 2px #2563eb;background-image:linear-gradient(0deg,rgba(59,130,246,.12),rgba(59,130,246,.12))}
.sw-rl-cell.is-directive{padding:6px 14px;white-space:normal}
.sw-rl-directive{display:flex;align-items:center;gap:10px;width:100%;padding:2px 0;user-select:none}
.sw-rl-directive-line{flex:1;height:0;border-top:1px dashed #cbd5e1}
.sw-rl-directive-pill{flex:none;display:inline-flex;align-items:center;padding:2px 10px;border-radius:999px;font-size:12px;font-weight:600;line-height:1.4;color:var(--sw-ink2,#475569);background:#f1f5f9;border:1px solid #cbd5e1}
.sw-rl-directive.is-del .sw-rl-directive-line{border-top-color:#fca5a5}
.sw-rl-directive.is-del .sw-rl-directive-pill{color:#b91c1c;background:#fee2e2;border-color:#fca5a5;text-decoration:line-through}
.sw-rl-directive.is-ins .sw-rl-directive-line{border-top-color:#93c5fd}
.sw-rl-directive.is-ins .sw-rl-directive-pill{color:#1d4ed8;background:#dbeafe;border-color:#93c5fd}
.sw-rl-directive.is-rep-l .sw-rl-directive-line{border-top-color:#fca5a5}
.sw-rl-directive.is-rep-l .sw-rl-directive-pill{color:#991b1b;background:#fef2f2;border-color:#fca5a5}
.sw-rl-directive.is-rep-r .sw-rl-directive-line{border-top-color:#93c5fd}
.sw-rl-directive.is-rep-r .sw-rl-directive-pill{color:#1d4ed8;background:#eff6ff;border-color:#93c5fd}
.sw-rl-block-wrap{display:flex;flex-direction:column;gap:4px}
.sw-rl-ai-bar{display:flex;align-items:center;gap:6px;margin-bottom:3px;text-align:left}
.sw-rl-ai-badge{display:inline-flex;align-items:center;padding:1px 8px;border-radius:999px;font-size:12px;font-weight:600;line-height:1.4;color:#4338ca;background:#eef2ff;border:1px solid #c7d2fe}
.sw-rl-ai-ph{display:flex;flex-direction:column;gap:4px}
.sw-rl-ai-ph-body{font-size:13px;color:var(--sw-mut);font-style:italic}
.sw-rl-imgbox{display:flex;flex-direction:column;align-items:center;gap:4px;padding:4px 0}
.sw-rl-img{max-width:100%;max-height:220px;object-fit:contain;border:1px solid var(--sw-line);border-radius:4px;background:#fff}
.sw-rl-imgcap{font-size:12px;color:var(--sw-mut)}
.sw-rl-cell.left{border-right:1px solid var(--sw-line)}
.sw-rl-cell.same{color:var(--sw-ink);background:var(--sw-card)}
.sw-rl-cell.del{background:#fef2f2;color:#991b1b}
.sw-rl-cell.ins{background:#eff6ff;color:#1d4ed8}
.sw-rl-cell.rep-l{background:#fff7f7;color:var(--sw-ink)}
.sw-rl-cell.rep-r{background:#f5f9ff;color:var(--sw-ink)}
.sw-rl-cell.empty{background:repeating-linear-gradient(-45deg,#f8fafc,#f8fafc 6px,#f1f5f9 6px,#f1f5f9 12px);color:transparent;user-select:none}
.sw-rl-samebar{grid-column:1 / -1;display:block;width:100%;border:none;border-bottom:1px solid var(--sw-line);background:#f8fafc;color:var(--sw-mut);font:inherit;font-size:12px;padding:6px 14px;text-align:center;cursor:pointer}
.sw-rl-samebar:hover{background:#eef2ff;color:#1d4ed8}
.sw-rl-empty{grid-column:1 / -1;padding:24px 16px;text-align:center;color:var(--sw-mut);font-size:13px}
.sw-rl-delto{color:#b91c1c;text-decoration:line-through;background:#fee2e2;border-radius:2px;padding:0 1px}
.sw-rl-insto{color:#1d4ed8;background:#dbeafe;border-radius:2px;padding:0 1px}
.sw-rl-fmt{background:#fef3c7;border-bottom:1.5px dashed #d97706;border-radius:2px;padding:0 1px;cursor:help}
.sw-rl-fmt-bar{display:flex;flex-wrap:wrap;align-items:center;gap:4px;margin-bottom:4px;text-align:left}
.sw-rl-fmt-tag{display:inline-flex;align-items:center;margin-right:6px;padding:1px 7px;border-radius:999px;background:#fef3c7;border:1px solid #f59e0b;color:#92400e;font-size:11px;font-weight:600;vertical-align:middle;line-height:1.5}
.sw-rl-fmt-bar .sw-rl-fmt-tag{margin-right:0}
.sw-rl-jump{display:inline-flex;align-items:center;gap:4px;flex:none}
.sw-rl-jump-pos{font-size:12px;color:var(--sw-mut);font-variant-numeric:tabular-nums;white-space:nowrap;padding:0 2px}
.sw-rl-cell.is-jump-active{box-shadow:inset 0 2px 0 #3b82f6,inset 0 -2px 0 #3b82f6;background-image:linear-gradient(0deg,rgba(59,130,246,.07),rgba(59,130,246,.07))}
.sw-rl-cell.is-jump-active .sw-rl-delto,.sw-rl-cell.is-jump-active .sw-rl-insto,.sw-rl-cell.is-jump-active .sw-rl-fmt{outline:2px solid #f59e0b;outline-offset:1px}
.sw-rl-compact-h{gap:8px;flex-wrap:wrap}
.sw-rl-compact-h .sw-rl-stats{font-size:12px;color:var(--sw-mut);font-weight:400;white-space:nowrap}
.sw-rl-head-pick{display:flex;align-items:center;gap:6px;width:100%;min-width:0}
.sw-rl-head-lbl{flex:none;font-size:12px;font-weight:600;color:var(--sw-mut)}
.sw-rl-head-pick .sw-cmp-sel{flex:1;min-width:0;max-width:none;height:28px;font-size:12px}
.sw-rl-swap{flex:none;padding:2px 7px;min-width:26px}
.sw-rl-edit-scroll{flex:1;min-height:0;overflow:auto;padding:14px 16px 32px;font-size:14px;line-height:1.75;background:#fff}
.sw-rl-edit-scroll.rendered{-webkit-font-smoothing:auto;-moz-osx-font-smoothing:auto;text-rendering:optimizeLegibility}
.sw-vc-vrow.on{border-color:#93c5fd;background:#f0f6ff}
.sw-vc-merge .sw-vc-vrow{flex-direction:row;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 8px}
.sw-vc-merge .sw-vc-vrow>.sw-vnote-bar,.sw-vc-merge .sw-vc-vrow>.sw-vnote-edit{flex:0 0 100%}
.sw-vc-nodechg{border-top:1px solid var(--sw-line);flex:none;display:flex;flex-direction:column;min-height:0;max-height:26%;background:var(--sw-card)}
.sw-vc-nodechg.collapsed{max-height:none}
.sw-vc-nodechg-list{overflow:auto;padding:4px 14px 8px}
.sw-vc-nodechg-row{display:flex;align-items:center;gap:8px;padding:2px 0;font-size:12.5px}
.sw-vc-nodechg-t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-vc-restore{overflow:auto;padding:6px 12px;max-height:40vh;border-bottom:1px dashed var(--sw-line)}
@media (max-width:1280px){
  .sw-vc-side{flex:0 0 200px;min-width:170px}
  .sw-vc-mid{flex:0 0 280px;min-width:230px;max-width:320px}
}
@media (max-width:860px){
  .sw-vc-body{flex-direction:column}
  .sw-vc-body:not(.sw-mob-single)>.sw-vc-side{flex:0 0 auto;max-height:28vh;border-right:none;border-bottom:1px solid var(--sw-line)}
  .sw-vc-body:not(.sw-mob-single)>.sw-vc-mid{flex:0 0 auto;max-height:32vh;max-width:none;border-right:none;border-bottom:1px solid var(--sw-line)}
}
.sw-sheet.sw-cloudsync-sheet{width:min(760px,94vw);max-width:760px;height:auto;max-height:86vh}
.sw-sheet.sw-cloudsync-sheet>.sw-sheet-b{padding:14px 16px 18px;overflow-y:auto}
.sw-cs-body{display:flex;flex-direction:column;gap:14px}
.sw-cs-err{margin:0}
.sw-cs-prog{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:10px;background:#eff6ff;border:1px solid #bfdbfe}
.sw-cs-prog-top{display:flex;align-items:center;justify-content:space-between;gap:10px}
.sw-cs-prog-info{min-width:0;flex:1;display:flex;flex-direction:column;gap:2px}
.sw-cs-prog-title{font-size:13px;font-weight:600;color:#1e3a8a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-cs-prog-status{font-size:12px;color:#1d4ed8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}
.sw-cs-prog-cancel{flex:none}
.sw-cs-prog-track{position:relative;height:6px;border-radius:99px;background:#dbeafe;overflow:hidden}
.sw-cs-prog-fill{height:100%;border-radius:99px;background:linear-gradient(90deg,#2563eb,#3b82f6);transition:width .24s ease}
.sw-cs-prog-fill.indet{width:38%;position:absolute;left:0;top:0;animation:swCsIndet 1.2s ease-in-out infinite}
.sw-cs-prog-hint{font-size:12px;color:#3b82f6;line-height:1.4}
@keyframes swCsIndet{0%{transform:translateX(-110%)}100%{transform:translateX(280%)}}
.sw-cs-card{background:#fff;border:1px solid var(--sw-line);border-radius:10px;padding:12px 14px}
.sw-cs-conn{background:#f8fafc}
.sw-cs-conn-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.sw-cs-acc{display:flex;align-items:center;gap:10px;min-width:0;flex:1}
.sw-cs-dot-ok{width:9px;height:9px;border-radius:99px;background:#16a34a;box-shadow:0 0 0 3px rgba(22,163,74,.16);flex:none}
.sw-cs-acc-info{min-width:0;display:flex;flex-direction:column;gap:2px}
.sw-cs-acc-name{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:14px;color:var(--sw-ink)}
.sw-cs-provider-badge{display:inline-flex;align-items:center;padding:1px 7px;border-radius:99px;font-size:11.5px;font-weight:600;line-height:18px;background:#dbeafe;color:#1d4ed8;border:1px solid #bfdbfe;flex:none;white-space:nowrap}
.sw-cs-provider-badge.obs{background:#fef2f2;color:#b91c1c;border-color:#fecaca}
.sw-cs-provider-badge.hwdrive{background:#ecfdf5;color:#047857;border-color:#a7f3d0}
.sw-cs-acc-mail{font-size:12.5px;color:var(--sw-mut);word-break:break-all}
.sw-cs-acc-quota{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:11.5px;font-weight:500;line-height:18px;background:var(--sw-pill-neutral-bg,rgba(15,23,42,.055));color:var(--sw-pill-neutral-fg,var(--sw-ink2,#475569));border:1px solid transparent;font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-cs-acc-root{font-size:12px;color:var(--sw-ink2,#475569);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-cs-conn-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-cs-autosync{margin-top:10px;padding-top:10px;border-top:1px dashed var(--sw-line);display:flex;align-items:center;justify-content:space-between;gap:12px}
.sw-cs-autosync-info{min-width:0;flex:1;display:flex;flex-direction:column;gap:2px}
.sw-cs-autosync-right{display:flex;align-items:center;gap:8px;flex:none}
.sw-cs-bg-bar{margin-top:8px;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:8px;font-size:12.5px;line-height:1.45}
.sw-cs-bg-bar.syncing{background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8}
.sw-cs-bg-bar.err{background:#fffbeb;border:1px solid #fde68a;color:#92400e}
.sw-cs-bg-bar-txt{min-width:0;flex:1;word-break:break-word;display:flex;align-items:center;gap:7px}
.sw-cs-bg-dot{width:7px;height:7px;border-radius:99px;background:#2563eb;flex:none;animation:swCsPulse 1.2s ease-in-out infinite}
@keyframes swCsPulse{0%,100%{opacity:1}50%{opacity:.35}}
.sw-cs-autosync-title{font-size:13px;font-weight:600;color:var(--sw-ink)}
.sw-cs-autosync-desc{font-size:12px;color:var(--sw-mut,#64748b);line-height:1.45}
.sw-cs-switch{position:relative;flex:none;width:40px;height:22px;padding:2px;border:none;border-radius:99px;background:#cbd5e1;cursor:pointer;transition:background-color .16s ease;display:inline-flex;align-items:center}
.sw-cs-switch.on{background:#2563eb}
.sw-cs-switch:disabled{opacity:.6;cursor:default}
.sw-cs-switch-thumb{width:18px;height:18px;border-radius:99px;background:#fff;box-shadow:0 1px 2px rgba(15,23,42,.24);transform:translateX(0);transition:transform .16s ease}
.sw-cs-switch.on .sw-cs-switch-thumb{transform:translateX(18px)}
.sw-cs-conflict-bar{margin-top:6px;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 11px;border-radius:8px;background:#fffbeb;border:1px solid #fde68a;color:#92400e;font-size:12.5px}
.sw-cs-conflict-bar-txt{min-width:0;flex:1;line-height:1.45}
.sw-cs-conflict-bar-acts{display:flex;align-items:center;gap:6px;flex:none}
.sw-cs-conflict-bar-x{border:none;background:transparent;color:#b45309;font:inherit;font-size:15px;line-height:1;padding:2px 5px;border-radius:5px;cursor:pointer}
.sw-cs-conflict-bar-x:hover{background:#fef3c7}
.sw-cs-cfg-wrap{margin-top:12px;padding-top:12px;border-top:1px dashed var(--sw-line)}
.sw-cs-cfg{display:flex;flex-direction:column;gap:10px}
.sw-cs-provider-tabs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;padding:3px;border-radius:9px;background:#e2e8f0;border:1px solid #cbd5e1}
.sw-cs-provider-tab{height:32px;padding:0 8px;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:background-color .14s,color .14s,border-color .14s,box-shadow .14s}
.sw-cs-provider-tab:hover:not(:disabled){color:#0f172a;background:rgba(255,255,255,.55)}
.sw-cs-provider-tab.active{background:#fff;color:#1d4ed8;border-color:#bfdbfe;font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.08)}
.sw-cs-provider-tab:disabled{opacity:.6;cursor:default}
.sw-cs-secret-row{display:flex;align-items:center;gap:6px;min-width:0}
.sw-cs-secret-in{flex:1;min-width:0}
.sw-cs-secret-toggle{flex:none;height:32px;padding:0 10px}
.sw-cs-cfg-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.sw-cs-cfg-title{font-size:14px;font-weight:600;color:var(--sw-ink)}
.sw-cs-guide-btn{border:none;background:transparent;color:#2563eb;font:inherit;font-size:12.5px;cursor:pointer;padding:2px 4px;border-radius:5px}
.sw-cs-guide-btn:hover{background:#eff6ff}
.sw-cs-guide{margin:0;padding:8px 12px 8px 26px;background:#fff;border:1px solid #dbeafe;border-radius:8px;font-size:12.5px;line-height:1.65;color:#334155}
.sw-cs-form-grid{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:10px}
.sw-cs-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.sw-cs-lbl{font-size:12px;font-weight:500;color:var(--sw-ink2,#475569)}
.sw-cs-cfg-acts{display:flex;align-items:center;justify-content:flex-end;gap:8px}
.sw-cs-device{background:#fff;border:1px solid #bfdbfe;border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:10px}
.sw-cs-device-h{font-size:13px;font-weight:600;color:#1e3a8a}
.sw-cs-code-row{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.sw-cs-code{display:inline-flex;align-items:center;justify-content:center;padding:8px 16px;border-radius:8px;background:#eff6ff;border:1px dashed #60a5fa;color:#1d4ed8;font-family:var(--sw-font-mono);font-size:24px;font-weight:700;letter-spacing:3.5px;user-select:all}
.sw-cs-code-acts{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sw-cs-linkbtn{text-decoration:none;display:inline-flex;align-items:center;justify-content:center}
.sw-cs-poll-row{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.sw-cs-poll-hint{font-size:12.5px;color:var(--sw-ink2,#475569)}
.sw-cs-hw-fallback{display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:1px dashed #cbd5e1}
.sw-cs-hw-fallback-lbl{font-size:12px;color:var(--sw-ink2,#475569);line-height:1.45}
.sw-cs-sec{display:flex;flex-direction:column;gap:8px}
.sw-cs-sec-h{display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap}
.sw-cs-sec-t{font-size:14.5px;font-weight:700;color:var(--sw-ink)}
.sw-cs-sec-sub{font-size:12px;color:var(--sw-mut)}
.sw-cs-empty{padding:18px 12px;text-align:center;font-size:13px;color:var(--sw-mut);background:#f8fafc;border:1px dashed var(--sw-line);border-radius:9px}
.sw-cs-list{display:flex;flex-direction:column;gap:8px}
.sw-cs-item{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 13px;background:#fff;border:1px solid var(--sw-line);border-radius:10px;transition:border-color .12s,background-color .12s}
.sw-cs-item:hover{border-color:#cbd5e1}
.sw-cs-item.current{border-color:#93c5fd;background:#f8fbff;box-shadow:inset 3px 0 0 #2563eb}
.sw-cs-item-main,.sw-cs-assets-main{min-width:0;flex:1;display:flex;flex-direction:column;gap:4px}
.sw-cs-item-top{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}
.sw-cs-item-name{font-size:14px;font-weight:600;color:var(--sw-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.sw-cs-cur-tag{font-size:11px;font-weight:600;line-height:18px;padding:0 6px;border-radius:99px;background:#dbeafe;color:#1d4ed8;flex:none}
.sw-cs-pill{display:inline-flex;align-items:center;font-size:11.5px;font-weight:600;line-height:19px;padding:0 8px;border-radius:99px;flex:none;white-space:nowrap}
.sw-cs-pill.ok{background:#ecfdf5;color:#047857;border:1px solid #a7f3d0}
.sw-cs-pill.local{background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe}
.sw-cs-pill.remote{background:#fffbeb;color:#b45309;border:1px solid #fde68a}
.sw-cs-pill.conflict{background:#fef2f2;color:#b91c1c;border:1px solid #fecaca}
.sw-cs-pill.remote-only{background:#f0f9ff;color:#0369a1;border:1px solid #bae6fd}
.sw-cs-pill.local-only{background:#f1f5f9;color:var(--sw-ink2,#475569);border:1px solid #e2e8f0}
.sw-cs-meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums}
.sw-cs-ver{color:#334155;font-weight:500}
.sw-cs-time{color:var(--sw-mut,#64748b)}
.sw-cs-acts{display:flex;align-items:center;gap:6px;flex:none;flex-wrap:wrap}
.sw-cs-actbtn{min-height:32px;padding:0 11px;font-size:13px;white-space:nowrap}
.sw-btn.sw-cs-delbtn{color:#dc2626;border-color:#fecaca;background:#fff}
.sw-btn.sw-cs-delbtn:hover:not(:disabled){background:#fef2f2;border-color:#fca5a5;color:#b91c1c}
.sw-cs-assets{display:flex;align-items:center;justify-content:space-between;gap:12px}
.sw-cs-assets-hint{font-size:12px;color:var(--sw-mut,#64748b)}
.sw-cs-conflict-body{display:flex;flex-direction:column;gap:10px}
.sw-cs-conflict-desc{margin:0;font-size:13px;line-height:1.6;color:#334155}
.sw-cs-conflict-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.sw-cs-cf-cell{background:#f8fafc;border:1px solid var(--sw-line);border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:2px;align-items:center}
.sw-cs-cf-l{font-size:11.5px;color:var(--sw-mut,#64748b)}
.sw-cs-cf-v{font-size:16px;color:var(--sw-ink);font-variant-numeric:tabular-nums}
.sw-mob-backbar{display:flex;align-items:center;gap:8px;height:40px;min-height:40px;padding:0 10px;background:var(--sw-pane-main,#fff);border-bottom:1px solid var(--sw-hairline,#e5e7eb);flex:none;box-sizing:border-box}
.sw-mob-backbtn{display:inline-flex;align-items:center;gap:4px;height:28px;min-height:28px;padding:0 9px;border:1px solid transparent;border-color:transparent;border-radius:7px;background:rgba(15,23,42,.055);color:var(--sw-ink,#15171c);font:inherit;font-size:13px;font-weight:600;white-space:nowrap;cursor:pointer;flex:none;box-sizing:border-box;transition:background-color .14s ease,color .14s ease}
.sw-mob-backbtn:hover{background:rgba(15,23,42,.10);border-color:transparent;color:var(--sw-ink,#0f172a)}
.sw-mob-drawerbtn{height:28px;min-height:28px;border:1px solid transparent;border-color:transparent;border-radius:7px;background:rgba(15,23,42,.055);color:var(--sw-ink,#15171c)}
.sw-mob-drawerbtn:hover{background:rgba(15,23,42,.10);border-color:transparent;color:var(--sw-ink,#0f172a)}
.sw-mob-drawerbtn.on{background:rgba(37,99,235,.11);border-color:transparent;color:#1d4ed8}
.sw-mob-backtitle{flex:1;min-width:0;font-size:13.5px;font-weight:600;color:var(--sw-ink,#0f172a);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-fmt-mobtabs{display:flex;align-items:center;padding:6px 10px;background:var(--sw-pane-main,#fff);border-bottom:1px solid var(--sw-hairline,#e5e7eb);flex:none;box-sizing:border-box}
@media (max-width:768px){
  .sw-sheetwrap.sw-mgr-fullwrap,.sw-sheetwrap.sw-mgr-fullwrap.is-maximized,.sw-sheetwrap.sw-mgr-fullwrap:has(>.sw-sheet.is-maximized),
  .sw-sheetwrap.sw-mgr-fullwrap.is-fullscreen,.sw-sheetwrap:has(.sw-sheet.wide),.sw-sheetwrap:has(.sw-sheet.cfg){padding:0}
  .sw-sheet.sw-covlib-sheet.is-maximized,.sw-sheet.sw-covlib-sheet.is-fullscreen,.sw-sheet.sw-orig-sheet.is-fullscreen{width:100vw;max-width:100vw;height:100dvh;max-height:100dvh;border-radius:0;border:none}
  .sw-sheet.wide,.sw-sheet.cfg{width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0;border:none}
  .sw-sheet.wide>.sw-sheet-h,.sw-sheet.cfg>.sw-sheet-h,.sw-sheet.sw-covlib-sheet>.sw-sheet-h,.sw-sheet.sw-scned-sheet>.sw-sheet-h,
  .sw-sheet.sw-fmt-sheet>.sw-sheet-h,.sw-sheet.sw-kb-sheet>.sw-sheet-h{padding-top:calc(8px + env(safe-area-inset-top, 0px))}
  .sw-sheet.wide>.sw-sheet-fo,.sw-sheet.cfg>.sw-sheet-fo{padding-bottom:calc(9px + env(safe-area-inset-bottom, 0px))}
  .sw-sheet.wide>.sw-sheet-b:last-child,.sw-sheet.cfg>.sw-sheet-b:last-child,.sw-sheet.sw-covlib-sheet>.sw-sheet-b,.sw-sheet.sw-scned-sheet>.sw-sheet-b,
  .sw-sheet.sw-nlm-sheet>.sw-sheet-b,.sw-sheet.sw-fmt-sheet>.sw-sheet-b,.sw-sheet.sw-kb-sheet>.sw-sheet-b{padding-bottom:env(safe-area-inset-bottom, 0px)}
  .sw-sheet.sw-fdm-sheet{width:100vw;max-width:100vw;height:100vh;max-height:100vh;border-radius:0}
  .sw-sheet.sw-covlib-sheet,.sw-sheet.sw-scned-sheet,.sw-sheet.sw-nlm-sheet{width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0;border:none}
  .sw-sheet.sw-fmt-sheet,.sw-sheet.sw-kb-sheet{width:100vw;max-width:100vw;height:100dvh;max-height:100dvh;border-radius:0;border:none}
  .sw-sheet.sw-cloudsync-sheet{width:100vw;max-width:100vw;height:100vh;max-height:100vh;border-radius:0}
  .sw-cs-provider-tabs{grid-template-columns:repeat(auto-fit,minmax(120px,1fr))}
  .sw-cs-provider-tab{font-size:12px;padding:0 6px}
  .sw-log .sw-lhead{display:none}
  .sw-laff-h{display:none}
  .sw-laff-r{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;padding:8px 6px;min-height:0}
  .sw-laff-r>.sw-laff-ti{order:1;flex:1 1 calc(100% - 24px);min-width:0;white-space:normal;line-height:1.4;font-weight:500}
  .sw-laff-r>.sw-laff-go{order:2;flex:none;margin-left:auto}
  .sw-laff-r>.sw-laff-up{order:3;flex:1 1 120px;min-width:0;font-size:12px}
  .sw-laff-r>.sw-laff-v{order:4;flex:none;font-size:12px}
  .sw-laff-r>.sw-laff-d{order:5;flex:none;margin-left:auto}
  .sw-lrow-h.sw-lgrid-units{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;padding:7px 8px;min-height:0}
  .sw-lrow-h.sw-lgrid-units::after{content:'';flex-basis:100%;height:0;order:4}
  .sw-lrow-h.sw-lgrid-units>.sw-lc-unit{order:1;flex:1 1 0;min-width:120px}
  .sw-lrow-h.sw-lgrid-units>.sw-lc-stage{order:2;flex:none}
  .sw-lrow-h.sw-lgrid-units>.sw-lc-res{order:3;flex:none}
  .sw-lrow-h.sw-lgrid-units>.sw-lc-time{display:inline-flex;order:5;flex:none;font-size:11.5px;color:var(--sw-mut);padding-left:calc(14px + var(--sw-log-gi,8px) * var(--sw-log-lv,0))}
  .sw-lrow-h.sw-lgrid-units>.sw-lc-dur{display:inline-flex;order:6;flex:none;font-size:11.5px;color:var(--sw-mut);text-align:left}
  .sw-lrow-h.sw-lgrid-units>.sw-lc-why{display:block;order:7;flex:1 1 120px;min-width:0;font-size:11.5px;color:var(--sw-mut)}
  .sw-lrow-h.sw-lgrid-events{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;padding:7px 8px;min-height:0}
  .sw-lrow-h.sw-lgrid-events::after{content:'';flex-basis:100%;height:0;order:5}
  .sw-lrow-h.sw-lgrid-events>.sw-lc-dot{order:1;flex:none}
  .sw-lrow-h.sw-lgrid-events>.sw-lc-kind{order:2;flex:none}
  .sw-lrow-h.sw-lgrid-events>.sw-lc-unit{order:3;flex:1 1 0;min-width:100px;padding-left:0}
  .sw-lrow-h.sw-lgrid-events>.sw-lc-res{order:4;flex:none}
  .sw-lrow-h.sw-lgrid-events>.sw-lc-time{display:inline-flex;order:6;flex:none;font-size:11.5px;color:var(--sw-mut);padding-left:14px}
  .sw-lrow-h.sw-lgrid-events>.sw-lc-dur{display:inline-flex;order:7;flex:none;font-size:11.5px;color:var(--sw-mut);text-align:left}
  .sw-lrow-h.sw-lgrid-events>.sw-lc-why{display:block;order:8;flex:1 1 120px;min-width:0;font-size:11.5px;color:var(--sw-mut)}
  .sw-ldet,.sw-ldet-ev{padding:6px 10px 10px 12px}
  .sw-latt{display:flex;flex-wrap:wrap;align-items:center;gap:3px 6px;padding:4px 0}
  .sw-latt-r{flex:1 1 100%}
  .sw-cs-form-grid{grid-template-columns:1fr}
  .sw-cs-item,.sw-cs-assets{flex-direction:column;align-items:stretch;gap:10px}
  .sw-cs-acts,.sw-cs-code-acts,.sw-cs-conn-acts{width:100%}
  .sw-cs-actbtn,.sw-cs-code-acts .sw-btn{flex:1;min-height:38px;justify-content:center}
  .sw-cs-code-row{flex-direction:column;align-items:stretch}
  .sw-cs-code{font-size:26px;letter-spacing:4px;text-align:center}
  .sw-cs-conn-acts .sw-mini{flex:1;min-height:36px;justify-content:center}
  .sw-nlm-body,.sw-covlib{flex-direction:column}
  .sw-scned-left,.sw-nlm-left,.sw-covlib-left{flex:none;width:100%;min-width:0;max-height:36vh;border-right:none;border-bottom:1px solid var(--sw-line)}
  .sw-scned-main,.sw-nlm-edit,.sw-covlib-main{flex:1;min-height:0;width:100%}
  .sw-mob-single>.sw-scned-left,.sw-mob-single>.sw-nlm-left,.sw-mob-single>.sw-covlib-left,.sw-mob-single>.sw-fmt-left{flex:1 1 auto;width:100%;height:100%;max-height:none;min-height:0;border-right:none !important;border-bottom:none}
  .sw-mob-single>.sw-scned-main,.sw-mob-single>.sw-nlm-edit,.sw-mob-single>.sw-covlib-main,.sw-mob-single>.sw-fmt-mid,.sw-mob-single>.sw-fmt-prev{flex:1 1 auto;width:100%;height:100%;max-height:none;min-height:0;border-right:none !important}
  .sw-covlib.sw-mob-single .sw-covlib-subbar{flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch;scrollbar-width:none;gap:6px;padding:0 10px}
  .sw-covlib.sw-mob-single .sw-covlib-subbar.is-compact{height:38px;min-height:38px}
  .sw-covlib.sw-mob-single .sw-covlib-subbar-in{justify-content:flex-start;gap:6px}
  .sw-covlib.sw-mob-single .sw-covlib-subbar::-webkit-scrollbar{display:none}
  .sw-covlib.sw-mob-single .sw-covlib-subbar-l,.sw-covlib.sw-mob-single .sw-covlib-subbar-r{flex:none;flex-wrap:nowrap}
  .sw-sheet.sw-covlib-sheet>.sw-sheet-h{flex-wrap:nowrap;gap:6px;padding:calc(6px + env(safe-area-inset-top, 0px)) 10px 6px;min-height:44px;overflow:hidden;box-sizing:border-box}
  .sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-covlib-listtog{order:0;flex:none;padding:0 8px}
  .sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-hdr-titlewrap,.sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-sheet-t{order:1;flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-hdr-titlewrap>.sw-sheet-t{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px}
  .sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-grow{display:none}
  .sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-covlib-hacts{order:2;flex:none;gap:5px}
  .sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-svge-head{order:2}
  .sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-x{order:3;flex:none;width:32px;height:32px;min-width:32px;min-height:32px}
  .sw-vc-body.sw-mob-single{flex-direction:column;overflow:hidden}
  .sw-vc-body.sw-mob-single>.sw-vc-side,.sw-vc-body.sw-mob-single>.sw-vc-reader-pane,.sw-vc-body.sw-mob-single>.sw-vc-merge{flex:1 1 auto;width:100%;height:100%;max-height:none;min-height:0;border-right:none;border-bottom:none}
  .sw-vc-body.sw-mob-single .sw-vc-reader-b{padding:12px 12px 24px}
  .sw-vc-head{padding:calc(8px + env(safe-area-inset-top, 0px)) 10px 8px}
  .sw-vc{padding-bottom:env(safe-area-inset-bottom, 0px);box-sizing:border-box}
  .sw-sheet.wide.sw-sheet-cmp{width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0}
  .sw-fmt-body{display:flex !important;flex-direction:column !important;overflow-y:auto}
  .sw-fmt-body.sw-mob-single{overflow:hidden}
  .sw-fmt-left{flex:none;width:100%;max-height:30vh;border-right:none !important;border-bottom:1px solid var(--sw-line)}
  .sw-fmt-mid{flex:none;width:100%;border-right:none !important;border-bottom:1px solid var(--sw-line)}
  .sw-fmt-prev{flex:none;width:100%;min-height:360px}
  .sw-fmt-body.sw-mob-single>.sw-fmt-left,.sw-fmt-body.sw-mob-single>.sw-fmt-mid,.sw-fmt-body.sw-mob-single>.sw-fmt-prev{flex:1 1 auto;height:100%;max-height:none;min-height:0;border-bottom:none}
  .sw-fmt-grid4,.sw-fmt-grid4.is-wide-first,.sw-fmt-hdet{grid-template-columns:repeat(2,minmax(0,1fr));margin-left:0}
  .sw-fmt-hrow{grid-template-columns:22px 28px minmax(0,1fr) 76px 30px;gap:6px}
  .sw-fmt-hrow>*:nth-child(1){grid-column:1;grid-row:1}
  .sw-fmt-hrow>*:nth-child(2){grid-column:2;grid-row:1}
  .sw-fmt-hrow>*:nth-child(3){grid-column:3 / 6;grid-row:1;min-width:0}
  .sw-fmt-hrow>*:nth-child(4){grid-column:1 / 4;grid-row:2;min-width:0}
  .sw-fmt-hrow>*:nth-child(6){grid-column:4;grid-row:2;min-width:0}
  .sw-fmt-hrow>*:nth-child(5){grid-column:5;grid-row:2;justify-self:end}
  .sw-fmt-toc-r1{grid-template-columns:32px minmax(0,1fr) minmax(0,1fr) 30px;gap:6px}
  .sw-fmt-toc-r1>*:nth-child(1){grid-column:1;grid-row:1}
  .sw-fmt-toc-r1>*:nth-child(2){grid-column:2;grid-row:1;min-width:0}
  .sw-fmt-toc-r1>*:nth-child(3){grid-column:3 / 5;grid-row:1;min-width:0}
  .sw-fmt-toc-r1>*:nth-child(4){grid-column:1 / 4;grid-row:2;min-width:0}
  .sw-fmt-toc-r1>*:nth-child(5){grid-column:4;grid-row:2;justify-self:end}
  .sw-fmt-toc-r1.no-badge{grid-template-columns:minmax(0,1fr) minmax(0,1fr) 30px;gap:6px}
  .sw-fmt-toc-r1.no-badge>*:nth-child(1){grid-column:1;grid-row:1;min-width:0}
  .sw-fmt-toc-r1.no-badge>*:nth-child(2){grid-column:2 / 4;grid-row:1;min-width:0}
  .sw-fmt-toc-r1.no-badge>*:nth-child(3){grid-column:1 / 3;grid-row:2;min-width:0}
  .sw-fmt-toc-r1.no-badge>*:nth-child(4){grid-column:3;grid-row:2;justify-self:end}
  .sw-fmt-toc-r2.with-badge{padding-left:0}
  .sw-sheet.sw-nlm-sheet>.sw-sheet-h{flex-wrap:wrap;align-items:center;gap:6px 6px;padding:calc(8px + env(safe-area-inset-top, 0px)) 12px 8px}
  .sw-sheet.sw-nlm-sheet>.sw-sheet-h>.sw-sheet-t,.sw-sheet.sw-nlm-sheet>.sw-sheet-h>.sw-hdr-titlewrap{order:1;flex:0 0 auto;min-width:0;white-space:nowrap}
  .sw-sheet.sw-nlm-sheet>.sw-sheet-h>.sw-grow{display:none}
  .sw-sheet.sw-nlm-sheet>.sw-sheet-h>.sw-nlm-headacts{display:contents}
  .sw-sheet.sw-nlm-sheet>.sw-sheet-h>.sw-nlm-hacts:not(.sw-kb-headacts){order:2;margin-left:auto;display:inline-flex;align-items:center;gap:6px;flex:none}
  .sw-sheet.sw-nlm-sheet>.sw-sheet-h .sw-info-help{order:2;flex:none;margin-left:auto}
  .sw-sheet.sw-nlm-sheet>.sw-sheet-h>.sw-x{order:3;flex:none}
  .sw-sheet.sw-nlm-sheet>.sw-sheet-h>.sw-sheet-s{order:4;flex:1 0 100%;width:100%;margin:0;font-size:12px;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sw-sheet.sw-nlm-sheet>.sw-sheet-h .sw-nlm-headtools{order:5;flex:1 0 100%;width:100%;display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:6px;box-sizing:border-box}
  .sw-nlm-headtools>.sw-mini,.sw-nlm-headtools>.sw-btn,.sw-nlm-headtools>.sw-uip-btn{width:100%;min-width:0;height:32px;min-height:32px;padding:0 6px;justify-content:center;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sw-sheet.sw-nlm-sheet.is-mob-detail>.sw-sheet-h{flex-wrap:nowrap;gap:8px;padding:calc(6px + env(safe-area-inset-top, 0px)) 10px 6px;min-height:44px}
  .sw-sheet.sw-nlm-sheet.is-mob-detail>.sw-sheet-h>.sw-mob-backbtn{order:0;flex:none}
  .sw-sheet.sw-nlm-sheet.is-mob-detail>.sw-sheet-h>.sw-sheet-t{order:1;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14.5px;font-weight:600}
  .sw-sheet.sw-nlm-sheet.is-mob-detail>.sw-sheet-h>.sw-nlm-mob-detacts{order:2;display:inline-flex;align-items:center;gap:6px;flex:none}
  .sw-sheet.sw-nlm-sheet.is-mob-detail>.sw-sheet-h>.sw-x{order:3;flex:none;width:32px;height:32px;min-width:32px;min-height:32px}
  .sw-nlm-tagcats{flex-wrap:nowrap;max-height:none;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none;padding:6px 12px;gap:6px}
  .sw-nlm-tagcats::-webkit-scrollbar{display:none}
  .sw-nlm-tagcats>.sw-uip-pills{flex-wrap:nowrap;flex:none;gap:6px}
  .sw-nlm-tagcat,.sw-nlm-tagcats .sw-uip-pill{flex:none;height:26px;padding:0 9px;font-size:12px}
  .sw-nlm-lsearch{height:auto;min-height:44px;padding:6px 12px}
  .sw-nlm-lfilters{height:auto;min-height:38px;padding:5px 12px}
  .sw-nlm-edit .sw-nlm-sticky{height:auto;min-height:44px;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 12px}
  .sw-nlm-edit .sw-nlm-sticky-l{flex:1 0 100%;width:100%}
  .sw-nlm-edit .sw-nlm-sticky-acts{width:100%;display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end}
  .sw-nlm-list{padding:6px 8px calc(84px + env(safe-area-inset-bottom, 0px))}
  .sw-nlm-canvas{padding:10px 12px calc(88px + env(safe-area-inset-bottom, 0px))}
}

/* ==== 12. PPT 工作台与首页 AI 账单弹层 ==== */
.sw-ppt-mask{position:fixed;inset:0;z-index:56;background:rgba(15,23,42,.42);padding:48px 16px 16px;box-sizing:border-box;display:flex;align-items:stretch;justify-content:center;-webkit-app-region:no-drag;app-region:no-drag}
.sw-ppt-shell{width:min(1480px,100%);height:100%;border-radius:12px;background:#f8fafc;border:1px solid #e2e8f0;box-shadow:0 20px 50px rgba(15,23,42,.18);display:flex;flex-direction:column;overflow:hidden;margin:0 auto;-webkit-app-region:no-drag;app-region:no-drag}
@media (max-width:768px){
  .sw-ppt-mask{padding:0}
  .sw-ppt-shell{width:100%;height:100%;border-radius:0;border:none;box-shadow:none}
}
.sw-bill-mask{position:fixed;inset:0;z-index:56;background:rgba(15,23,42,.38);padding:48px 16px 16px;box-sizing:border-box;display:flex;align-items:center;justify-content:center;-webkit-app-region:no-drag;app-region:no-drag}
.sw-bill-shell{width:min(1040px,100%);max-height:calc(100vh - 64px);max-height:calc(100dvh - 64px);border-radius:12px;background:#fff;border:1px solid #e2e8f0;box-shadow:0 20px 48px rgba(15,23,42,.18);display:flex;flex-direction:column;overflow:hidden;color:#0f172a;-webkit-app-region:no-drag;app-region:no-drag}
.sw-bill-hd{flex:none;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid #e2e8f0;background:#fff;flex-wrap:wrap}
.sw-bill-hd-l{display:flex;align-items:center;gap:12px;flex-wrap:wrap;min-width:0}
.sw-bill-hd-r{display:flex;align-items:center;gap:8px;flex:none}
.sw-bill-title{margin:0;font-size:15.5px;font-weight:700;color:#0f172a;letter-spacing:-.01em}
.sw-bill-seg{display:inline-flex;align-items:center;gap:2px;padding:3px;border-radius:8px;background:#f1f5f9;border:1px solid #e2e8f0;max-width:100%;overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch;box-sizing:border-box}
.sw-bill-seg::-webkit-scrollbar{display:none}
.sw-bill-seg-btn{height:26px;padding:0 10px;border:none;border-radius:6px;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background-color .12s,color .12s,box-shadow .12s}
.sw-bill-seg-btn:hover:not(:disabled){color:#0f172a}
.sw-bill-seg-btn.on{background:#fff;color:#0f172a;font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.08)}
.sw-bill-body{flex:1;min-height:0;overflow-y:auto;padding:14px 16px 16px;display:flex;flex-direction:column;gap:14px;background:#fff}
.sw-bill-err{margin:0}
.sw-bill-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
.sw-bill-obs-card{gap:10px}
.sw-bill-obs-hd{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.sw-bill-obs-hd-l{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}
.sw-bill-obs-hd-r{display:flex;align-items:center;gap:6px;flex:none}
.sw-bill-obs-badge{display:inline-flex;align-items:center;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 7px;border-radius:99px;font-size:11.5px;font-weight:500;color:#334155;background:#f1f5f9;border:1px solid #e2e8f0;font-family:var(--sw-font-mono)}
.sw-bill-obs-badge.tier{font-family:inherit;color:var(--sw-ink2,#475569);background:#f8fafc}
.sw-bill-obs-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
.sw-bill-obs-cell{background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px;display:flex;flex-direction:column;gap:4px;min-width:0}
.sw-bill-obs-cell-l{font-size:12px;font-weight:500;color:var(--sw-ink2,#475569)}
.sw-bill-obs-cell-v{font-size:17px;font-weight:700;color:#0f172a;line-height:1.25;font-variant-numeric:tabular-nums;display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}
.sw-bill-obs-cell-cost{font-size:12.5px;font-weight:600;color:var(--sw-ink2,#475569)}
.sw-bill-obs-cell-sub{font-size:11.5px;color:var(--sw-mut,#64748b);line-height:1.4;font-variant-numeric:tabular-nums}
.sw-bill-obs-pack{margin-top:4px;display:flex;flex-direction:column;gap:3px}
.sw-bill-obs-pack-top{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;color:var(--sw-ink2,#475569);font-variant-numeric:tabular-nums}
.sw-bill-obs-over{color:#b91c1c;font-weight:600}
.sw-bill-obs-pack-track{height:5px;border-radius:99px;background:#e2e8f0;overflow:hidden}
.sw-bill-obs-pack-fill{height:100%;border-radius:99px;background:#10b981;transition:width .2s ease}
.sw-bill-obs-pack-fill.over{background:#dc2626}
.sw-bill-obs-cfg{margin-top:2px;padding:12px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;display:flex;flex-direction:column;gap:10px}
.sw-bill-obs-cfg-tier{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.sw-bill-obs-cfg-l{font-size:12px;font-weight:600;color:#334155;flex:none}
.sw-bill-obs-cfg-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.sw-bill-obs-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.sw-bill-obs-field>span{font-size:12px;color:var(--sw-ink2,#475569);font-weight:500}
.sw-bill-obs-field>input{height:30px;padding:0 9px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#0f172a;font:inherit;font-size:12.5px;font-variant-numeric:tabular-nums;box-sizing:border-box;width:100%}
.sw-bill-obs-field>input:focus{outline:none;border-color:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,.15)}
.sw-bill-obs-form-err{font-size:12px;color:#b91c1c;background:#fef2f2;border:1px solid #fecaca;border-radius:6px;padding:6px 10px}
.sw-bill-obs-cfg-acts{display:flex;align-items:center;justify-content:flex-end;gap:8px}
.sw-bill-obs-save-btn{background:#0f172a;color:#fff;border-color:#0f172a}
.sw-bill-obs-save-btn:hover:not(:disabled){background:#1e293b;border-color:#1e293b}
.sw-bill-obs-foot{font-size:11.5px;color:var(--sw-mut,#64748b);line-height:1.45}
.sw-bill-kpi{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:4px;min-width:0}
.sw-bill-kpi-l{font-size:12px;font-weight:500;color:var(--sw-ink2,#475569)}
.sw-bill-kpi-v{font-size:21px;font-weight:700;color:#0f172a;line-height:1.25;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-bill-kpi-sub{font-size:11.5px;color:var(--sw-mut,#64748b);line-height:1.4;font-variant-numeric:tabular-nums}
.sw-bill-save{color:#047857 !important;font-weight:600}
.sw-bill-charts{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.15fr);gap:12px}
.sw-bill-card{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:10px;min-width:0}
.sw-bill-card-h{display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap}
.sw-bill-card-t{font-size:13.5px;font-weight:600;color:#0f172a}
.sw-bill-card-sub{font-size:12px;color:var(--sw-mut,#64748b)}
.sw-bill-catlist{display:flex;flex-direction:column;gap:9px}
.sw-bill-catrow{display:flex;flex-direction:column;gap:4px}
.sw-bill-catrow.dim{opacity:.52}
.sw-bill-catrow-top{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px}
.sw-bill-cat-name{display:inline-flex;align-items:center;gap:6px;color:#0f172a;font-weight:500;min-width:0}
.sw-bill-cat-dot{width:8px;height:8px;border-radius:99px;flex:none}
.sw-bill-cat-val{display:inline-flex;align-items:baseline;gap:6px;font-variant-numeric:tabular-nums;color:#0f172a;flex:none}
.sw-bill-cat-pct{font-size:11.5px;color:var(--sw-mut,#64748b);min-width:40px;text-align:right}
.sw-bill-bar-track{height:6px;border-radius:99px;background:#f1f5f9;overflow:hidden}
.sw-bill-bar-fill{height:100%;border-radius:99px;transition:width .2s ease}
.sw-bill-catrow-meta{font-size:11.5px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums}
.sw-bill-svgwrap{display:flex;flex-direction:column;gap:6px;flex:1;justify-content:center}
.sw-bill-chart-hover{min-height:18px;font-size:12px;color:#334155;font-variant-numeric:tabular-nums;display:flex;align-items:center}
.sw-bill-muted{color:var(--sw-mut,#64748b)}
.sw-bill-svg{width:100%;height:auto;max-height:210px;display:block;overflow:visible}
.sw-bill-bar-g{cursor:pointer}
.sw-bill-chart-empty,.sw-bill-empty{padding:26px 12px;text-align:center;font-size:13px;color:var(--sw-mut,#64748b);background:#f8fafc;border:1px dashed #e2e8f0;border-radius:8px}
.sw-bill-table-card{padding:12px 14px}
.sw-bill-table-hd{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.sw-bill-tblwrap{width:100%;overflow-x:auto}
.sw-bill-tbl{width:100%;border-collapse:collapse;font-size:12.5px}
.sw-bill-tbl th{text-align:left;font-weight:600;color:var(--sw-ink2,#475569);padding:8px 10px;border-bottom:1px solid #e2e8f0;background:#f8fafc;white-space:nowrap}
.sw-bill-tbl td{padding:8px 10px;border-bottom:1px solid #f1f5f9;color:#0f172a;vertical-align:middle}
.sw-bill-tbl th.num,.sw-bill-tbl td.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-bill-tbl td.strong{font-weight:600}
.sw-bill-tbl td.mono{font-family:var(--sw-font-mono);font-size:12px}
.sw-bill-tbl td.nowrap{white-space:nowrap}
.sw-bill-clip{max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-bill-row-link{cursor:pointer;transition:background-color .1s}
.sw-bill-row-link:hover{background:#f8fafc}
.sw-bill-proj-cell{display:flex;align-items:center;gap:7px;min-width:140px}
.sw-bill-proj-name{font-weight:500;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:260px}
.sw-bill-open-hint{font-size:11.5px;color:#2563eb;opacity:0;transition:opacity .12s;flex:none}
.sw-bill-row-link:hover .sw-bill-open-hint{opacity:1}
.sw-bill-tag{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;font-size:11px;font-weight:600;background:var(--sw-pill-neutral-bg,rgba(15,23,42,.055));color:var(--sw-pill-neutral-fg,var(--sw-ink2,#475569));border:1px solid transparent;flex:none}
.sw-bill-tag.muted{color:#94a3b8}
.sw-bill-cat-pill{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:11.5px;color:var(--sw-pill-neutral-fg,var(--sw-ink2,#475569));background:var(--sw-pill-neutral-bg,rgba(15,23,42,.055));border:1px solid transparent;border-left-width:3px}
.sw-bill-filterbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-bill-pill{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 10px;border-radius:999px;border:1px solid transparent;background:rgba(15,23,42,.05);color:var(--sw-ink,#334155);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background-color .12s,border-color .12s,color .12s}
.sw-bill-pill:hover:not(:disabled){border-color:transparent;background:rgba(15,23,42,.09);color:#0f172a}
.sw-bill-pill.on{background:#2563eb;border-color:transparent;color:#ffffff;font-weight:600}
.sw-bill-pill.on.ext{background:#0f766e;border-color:transparent;color:#ffffff}
.sw-bill-pill.on.model{cursor:default;background:var(--sw-pill-blue-bg,rgba(37,99,235,.10));border-color:transparent;color:var(--sw-pill-blue-fg,#1d4ed8)}
.sw-bill-pill-meta{font-size:11.5px;opacity:.8;font-variant-numeric:tabular-nums}
.sw-bill-prov-badge{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;font-size:11px;font-weight:600;line-height:1.45;flex:none;white-space:nowrap;border:1px solid transparent}
.sw-bill-prov-badge.official{background:var(--sw-pill-blue-bg,rgba(37,99,235,.10));color:var(--sw-pill-blue-fg,#1d4ed8);border-color:transparent}
.sw-bill-prov-badge.ext{background:var(--sw-pill-green-bg,rgba(5,150,105,.10));color:var(--sw-pill-green-fg,#047857);border-color:transparent}
.sw-bill-seg-sm .sw-bill-seg-btn{height:23px;padding:0 8px;font-size:12px}
.sw-bill-modelrow{padding:5px 7px;margin:0 -7px;border-radius:8px;cursor:pointer;transition:background-color .12s}
.sw-bill-modelrow:hover{background:#f8fafc}
.sw-bill-modelrow.on,.sw-bill-row-active{background:#eff6ff}
.sw-bill-model-id{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:220px}
.sw-bill-recent-model{display:inline-flex;align-items:center;gap:5px}
.sw-bill-act-cell{display:inline-flex;align-items:center;justify-content:flex-end;gap:5px}
.sw-bill-mp-row>td{padding:8px 10px 10px;background:#f8fafc;border-bottom:1px solid #e2e8f0}
.sw-bill-mp-cfg{padding:10px 12px;border-radius:8px;background:#fff;border:1px solid #e2e8f0;display:flex;flex-direction:column;gap:9px}
.sw-bill-ft{flex:none;padding:9px 16px;border-top:1px solid #e2e8f0;background:#f8fafc;display:flex;align-items:center;justify-content:center}
.sw-bill-note{font-size:12px;color:var(--sw-mut,#64748b);text-align:center}
@media (max-width:920px){
  .sw-bill-kpis,.sw-bill-obs-grid,.sw-bill-obs-cfg-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .sw-bill-charts{grid-template-columns:minmax(0,1fr)}
}
@media (max-width:560px){
  .sw-bill-obs-grid,.sw-bill-obs-cfg-grid{grid-template-columns:minmax(0,1fr)}
  .sw-bill-obs-cfg-tier .sw-bill-seg{display:flex;flex-wrap:wrap;width:100%;overflow-x:visible}
  .sw-bill-obs-cfg-tier .sw-bill-seg-btn{flex:1 1 100%;height:auto;min-height:30px;padding:4px 8px;white-space:normal;text-align:left;line-height:1.35}
}
@media (max-width:768px){
  .sw-bill-mask{padding:0}
  .sw-bill-shell{width:100%;height:100%;max-height:100dvh;border-radius:0;border:none;box-shadow:none}
  .sw-bill-hd{padding:calc(10px + env(safe-area-inset-top, 0px)) 12px 10px;gap:8px;align-items:center}
  .sw-bill-hd-l{display:contents}
  .sw-bill-hd-l>.sw-bill-title{order:1;flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sw-bill-hd-r{order:2;flex:none;margin-left:auto;gap:6px}
  .sw-bill-hd-l>.sw-bill-seg{order:3;flex:1 0 100%;width:100%}
  .sw-bill-seg{max-width:100%;overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch;box-sizing:border-box}
  .sw-bill-ft{padding-bottom:calc(9px + env(safe-area-inset-bottom, 0px))}
}
[data-sw-im-dock="1"] .sw-sheet.sw-covlib-sheet,[data-sw-im-dock="1"] .sw-sheet.sw-nlm-sheet,[data-sw-im-dock="1"] .sw-sheet.sw-kb-sheet,
[data-sw-im-dock="1"] .sw-sheet.sw-orig-sheet,[data-sw-im-dock="1"] .sw-sheet.sw-scned-sheet,[data-sw-im-dock="1"] .sw-sheet.sw-fmt-sheet,
[data-sw-im-dock="1"] .sw-sheet.sw-fdm-sheet{width:100%;max-width:100%;height:100%;max-height:100%;border-radius:var(--sw-card-rad,12px);border:1px solid var(--sw-hairline);box-shadow:var(--sw-pane-shadow);overflow:hidden;box-sizing:border-box}
[data-sw-im-dock="1"] .sw-sheet.sw-covlib-sheet.is-maximized,[data-sw-im-dock="1"] .sw-sheet.sw-covlib-sheet.is-fullscreen,[data-sw-im-dock="1"] .sw-sheet.sw-scned-sheet.is-fullscreen,[data-sw-im-dock="1"] .sw-sheet.sw-nlm-sheet.is-fullscreen,[data-sw-im-dock="1"] .sw-sheet.sw-kb-sheet.is-fullscreen,[data-sw-im-dock="1"] .sw-sheet.sw-orig-sheet.is-fullscreen,[data-sw-im-dock="1"] .sw-sheet.sw-fmt-sheet.is-fullscreen,[data-sw-im-dock="1"] .sw-sheet.sw-pdeps-sheet.is-fullscreen{width:100%;max-width:100%;height:100%;max-height:100%;border-radius:var(--sw-card-rad,12px);border:1px solid var(--sw-hairline);box-shadow:var(--sw-pane-shadow);overflow:hidden;box-sizing:border-box}
[data-sw-im-dock="1"] .sw-sheet.sw-covlib-sheet>.sw-sheet-h,[data-sw-im-dock="1"] .sw-sheet.sw-nlm-sheet>.sw-sheet-h,
[data-sw-im-dock="1"] .sw-sheet.sw-kb-sheet>.sw-sheet-h,[data-sw-im-dock="1"] .sw-sheet.sw-orig-sheet>.sw-sheet-h,
[data-sw-im-dock="1"] .sw-sheet.sw-scned-sheet>.sw-sheet-h,[data-sw-im-dock="1"] .sw-sheet.sw-fmt-sheet>.sw-sheet-h,[data-sw-im-dock="1"] .sw-fdm-hd{min-height:var(--sw-topbar-h,52px);box-sizing:border-box}
[data-sw-im-dock="1"] .sw-ppt-mask,[data-sw-im-dock="1"] .sw-bill-mask{top:var(--sw-im-dock-top,44px);left:calc(var(--sw-im-dock-left,0px) + var(--sw-im-dock-reserve-l,0px));right:var(--sw-im-dock-reserve-r,0px);bottom:0;width:auto;height:auto;padding:var(--sw-dock-gap,8px);background:var(--sw-canvas);align-items:stretch;justify-content:stretch;box-sizing:border-box;container-type:inline-size;container-name:sw-leftpane}
[data-sw-im-dock="1"] .sw-ppt-mask>.sw-ppt-shell,[data-sw-im-dock="1"] .sw-bill-mask>.sw-bill-shell{width:100%;max-width:100%;height:100%;max-height:100%;border-radius:var(--sw-card-rad,12px);border:1px solid var(--sw-hairline);box-shadow:var(--sw-pane-shadow);overflow:hidden;box-sizing:border-box}
@container sw-leftpane (max-width:1160px){
  .sw-nlm-left{flex:0 0 256px;width:256px}
  .sw-scned-left{flex:0 0 284px;width:284px;min-width:220px}
  .sw-fmt-body{grid-template-columns:168px var(--sw-fmt-mid-w,minmax(360px,1.35fr)) 6px minmax(200px,0.85fr)}
}
@container sw-leftpane (max-width:940px){
  .sw-bill-obs-grid,.sw-bill-obs-cfg-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .sw-sheet.sw-scned-sheet>.sw-sheet-h{flex-wrap:wrap;gap:6px 8px;padding:8px 12px}
  .sw-scned-headl,.sw-scned-headr{flex-wrap:wrap;gap:6px}
  .sw-fmt-body{grid-template-columns:148px var(--sw-fmt-mid-w,minmax(300px,1.4fr)) 6px minmax(170px,0.75fr)}
  .sw-fdm-body{flex-direction:column;overflow-y:auto}
  .sw-fdm-left,.sw-fdm-right{flex:none;width:100%;border-left:none;border-right:none}
}
@container sw-leftpane (max-width:800px){
  .sw-nlm-body{flex-direction:column}
  .sw-nlm-left,.sw-scned-left{flex:none;width:100%;min-width:0;max-height:36vh;border-right:none;border-bottom:1px solid #e5e7eb}
  .sw-scned-grid2,.sw-scned-deplist{grid-template-columns:1fr}
}
.sw-scned-pickbar{display:flex;gap:6px;align-items:center}
.sw-scned-picksearch.sw-split-search{flex:1 1 auto;min-width:0;width:auto;height:34px}
.sw-scned-picklist{max-height:min(46vh,360px);overflow-y:auto;border:1px solid var(--sw-line);border-radius:8px;background:#fff;padding:4px;box-sizing:border-box}
.sw-scned-pickempty{padding:20px 12px;text-align:center;font-size:12.5px}
.sw-scned-pickrow{width:100%;flex-shrink:0;min-height:34px;height:auto;padding:6px 10px;align-items:center;justify-content:space-between;gap:6px 10px;flex-wrap:wrap}
.sw-scned-pickrow+.sw-scned-pickrow{margin-top:2px}
.sw-scned-picktags{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;max-width:100%}
.sw-dlg-acts{display:inline-flex;align-items:center;gap:2px;flex:none;margin-left:auto}
.sw-dlg-star{width:28px;height:28px;border:none;border-radius:7px;background:transparent;color:#cbd5e1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;opacity:0;transition:opacity .14s ease,color .14s ease,background-color .14s ease,transform .12s ease}
.sw-dlg:hover .sw-dlg-star,.sw-dlg:focus-within .sw-dlg-star,.sw-dlg-star.on{opacity:1}
.sw-dlg-star:hover:not(:disabled){background:rgba(15,23,42,.05);color:#d97706}
.sw-dlg-star.on{color:#e09f1f}
.sw-dlg-star.on:hover:not(:disabled){background:rgba(15,23,42,.06);color:#b45309}
.sw-dlg-star:active:not(:disabled){transform:scale(.92)}
.sw-dlg-badges{display:inline-flex;align-items:center;gap:6px;min-width:0;flex:1;flex-wrap:wrap}
.sw-dlg-badges .sw-badge{max-width:220px}
.sw-dlg-cat-add{display:inline-flex;align-items:center;height:22px;padding:0 7px;border-radius:6px;border:1px dashed #cbd5e1;background:transparent;color:var(--sw-mut,#64748b);font:inherit;font-size:11.5px;line-height:1;cursor:pointer;white-space:nowrap;opacity:0;transition:opacity .14s ease,border-color .12s ease,color .12s ease,background .12s ease}
.sw-dlg:hover .sw-dlg-cat-add,.sw-dlg:focus-within .sw-dlg-cat-add{opacity:1}
.sw-dlg-cat-add:hover{border-color:#93c5fd;background:#f8fafc;color:#1d4ed8}
.sw-home-star-ic{color:#f59e0b;font-size:12.5px;line-height:1;flex:none}
.sw-home-sort-wrap{margin-left:auto}
.sw-home-sort-menu{left:auto;right:0;min-width:190px}
.sw-cat-picks{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:4px}
.sw-cat-pick{display:inline-flex;align-items:center;height:26px;padding:0 10px;border-radius:999px;border:1px solid #cbd5e1;background:#f8fafc;color:#334155;font:inherit;font-size:12px;cursor:pointer;white-space:nowrap;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sw-cat-pick:hover:not(:disabled){background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-cat-pick.on{background:#eff6ff;border-color:#2563eb;color:#1d4ed8;font-weight:600}
@media (max-width:768px){
  .sw-dlg-star,.sw-dlg-cat-add{opacity:1}
  .sw-home-sort-wrap{margin-left:0}
  .sw-home-sort-menu{left:auto;right:0}
}
.sw-home-catsecs{display:flex;flex-direction:column;gap:28px;margin-top:4px}

/* ==== 13. 首页分类分栏与三栏待办/便签布局 ==== */
.sw-home-catsec{position:relative;border:none;border-radius:0;background:transparent;box-shadow:none;overflow:visible;transition:background-color .14s ease,opacity .14s ease}
.sw-home-catsec.is-cat-dragging{opacity:.48}
.sw-home-catsec.is-cat-drop-before::before{content:'';position:absolute;left:0;right:0;top:-15px;height:2px;border-radius:999px;background:var(--sw-accent,#2563eb);pointer-events:none;z-index:3}
.sw-home-catsec.is-cat-drop-after::after{content:'';position:absolute;left:0;right:0;bottom:-15px;height:2px;border-radius:999px;background:var(--sw-accent,#2563eb);pointer-events:none;z-index:3}
.sw-home-catsec.is-drop-target{border-radius:10px;background:rgba(37,99,235,.04);outline:1.5px dashed rgba(37,99,235,.45);outline-offset:8px}
.sw-home-catsec.is-collapsed{margin-bottom:-10px}
.sw-home-catsec-hd{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:0 0 8px 0;background:transparent;border-bottom:1px solid #e6eaf0;box-sizing:border-box;flex-wrap:wrap;min-height:36px}
.sw-home-catsec-hd.is-draggable{cursor:grab}
.sw-home-catsec-hd.is-draggable:active{cursor:grabbing}
.sw-home-catsec-hd.is-draggable .sw-home-catsec-acts button{cursor:pointer}
.sw-home-catsec-grip{width:14px;height:18px;display:inline-flex;align-items:center;justify-content:center;color:var(--sw-mut,#64748b);opacity:.28;flex:none;margin-right:-4px;transition:opacity .14s ease,color .14s ease}
.sw-home-catsec-hd:hover .sw-home-catsec-grip,.sw-home-catsec.is-cat-dragging .sw-home-catsec-grip{opacity:.82;color:var(--sw-ink)}
@media (-webkit-min-device-pixel-ratio:1.25),(min-resolution:1.25dppx){.sw-home-catsec-hd{border-bottom-width:.5px}}
.sw-home-catsec.is-drop-target>.sw-home-catsec-hd{border-bottom-color:#2563eb}
.sw-home-catsec-tog{display:inline-flex;align-items:center;gap:7px;border:none;background:transparent;padding:2px 4px 2px 0;margin:0;color:var(--sw-ink);font:inherit;cursor:pointer;min-width:0;text-align:left}
.sw-home-catsec-chev{font-size:13px;line-height:1;color:var(--sw-mut,#64748b);display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;transition:transform .15s ease,color .12s ease}
.sw-home-catsec-tog:hover .sw-home-catsec-chev{color:var(--sw-ink)}
.sw-home-catsec-chev.is-folded{transform:rotate(-90deg)}
.sw-home-catsec-title{font-size:17px;font-weight:600;color:var(--sw-ink);letter-spacing:.01em;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:420px}
.sw-home-catsec.is-uncat .sw-home-catsec-title{color:#434a54;font-weight:600}
.sw-home-catsec-cnt{display:inline-flex;align-items:center;justify-content:center;padding:0;background:transparent;color:var(--sw-mut,#64748b);font-size:14px;font-weight:500;line-height:1;font-variant-numeric:tabular-nums;flex:none}
.sw-home-catsec-run{width:7px;height:7px;border-radius:999px;background:#22c55e;box-shadow:0 0 0 2.5px rgba(34,197,94,.22);flex:none;display:inline-block;margin-left:2px;animation:sw-pulse 1.5s ease-in-out infinite}
.sw-home-catsec-acts{display:inline-flex;align-items:center;gap:3px;flex-wrap:wrap;margin-left:auto}
.sw-home-catsec-btn{height:25px;min-height:25px;padding:0 8px;border-radius:6px;border:none;background:transparent;color:#5e6673;font:inherit;font-size:12.5px;font-weight:450;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;box-sizing:border-box;transition:background .12s ease,color .12s ease}
.sw-home-catsec-btn:hover:not(:disabled){background:rgba(15,23,42,.05);color:var(--sw-ink)}
.sw-home-catsec-btn.is-muted:hover:not(:disabled){background:rgba(220,38,38,.08);color:#dc2626}
.sw-home-catsec-btn:disabled{opacity:.42;cursor:not-allowed}
.sw-home-catsec-addbtn{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;min-width:22px;min-height:22px;padding:0;border:none;border-radius:6px;background:transparent;color:var(--sw-mut,#64748b);cursor:pointer;flex:none;box-sizing:border-box;transition:background-color .12s,color .12s}
.sw-home-catsec-addbtn:hover:not(:disabled){background:rgba(15,23,42,.08);color:var(--sw-ink,#0f172a)}
.sw-home-catsec-addbtn:disabled{opacity:.42;cursor:not-allowed}
.sw-home-catsec-acts.sw-split-row-hoveracts>.sw-split-row-hoveracts{opacity:1;pointer-events:inherit}
.sw-home-catsec-body{padding:14px 0 0}
.sw-home-catsec-empty{padding:20px 16px;border:1px dashed #cbd5e1;border-radius:10px;background:rgba(255,255,255,.6);color:#5e6673;font-size:13px;line-height:1.6;text-align:center;display:flex;align-items:center;justify-content:center;gap:6px;flex-wrap:wrap}
.sw-dlg[data-sw-dragging="1"]{opacity:.46;transform:scale(.99)}
.sw-home-cat-dropnew{display:flex;align-items:center;justify-content:center;gap:7px;flex-wrap:wrap;padding:10px 14px;border:1px dashed #dfe5ee;border-radius:10px;background:transparent;color:#5e6673;cursor:pointer;user-select:none;transition:background .14s ease,border-color .14s ease,color .14s ease}
.sw-home-cat-dropnew:hover,.sw-home-cat-dropnew:focus-visible{background:rgba(15,23,42,.03);border-color:#94a3b8;color:var(--sw-ink);outline:none}
.sw-home-cat-dropnew.is-drop-target{background:rgba(37,99,235,.06);border-color:#2563eb;border-style:solid;color:#2563eb}
.sw-home-cat-dropnew-t{font-size:12.5px;font-weight:500}
.sw-home-cat-dropnew-sub{font-size:12.5px;color:inherit}
.sw-catmgr-list-hd{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.sw-catmgr-filter{width:180px;height:28px;font-size:12.5px;padding:0 9px}
.sw-catmgr-list{max-height:280px;overflow-y:auto;border:1px solid var(--sw-line);border-radius:9px;background:#ffffff;padding:4px;display:flex;flex-direction:column;gap:2px;box-sizing:border-box}
.sw-catmgr-empty{padding:18px 12px;text-align:center;font-size:12.5px;color:var(--sw-mut,#64748b)}
.sw-catmgr-row{display:flex;align-items:center;gap:9px;padding:7px 10px;border-radius:7px;cursor:pointer;font-size:13px;color:var(--sw-ink);transition:background .12s ease}
.sw-catmgr-row:hover{background:#f8fafc}
.sw-catmgr-row.on{background:#eff6ff}
.sw-catmgr-row input{margin:0;flex:none}
.sw-catmgr-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
.sw-catmgr-tag{flex:none;font-size:11.5px;padding:1px 7px;border-radius:999px;background:#eff6ff;border:1px solid #dbeafe;color:#1d4ed8;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-catmgr-tag.is-uncat{background:#f1f5f9;border-color:#e2e8f0;color:var(--sw-mut,#64748b)}
.sw-catmgr-tag.is-other{background:#fffbeb;border-color:#fde68a;color:#b45309}
.sw-catmgr-err{padding:8px 11px;border-radius:8px;border:1px solid #fecaca;background:#fef2f2;color:#b91c1c;font-size:12.5px;line-height:1.5}
@container sw-homemain (max-width:680px){
  .sw-home-main-in{padding:16px 14px calc(88px + env(safe-area-inset-bottom, 0px))}
  .sw-home-grid .sw-home-head,.sw-home-grid .sw-home-catsec-hd{height:auto;min-height:32px;flex-wrap:wrap}
  .sw-home-proj-col .sw-home-acts{flex-wrap:wrap;width:100%;gap:8px}
  .sw-home-proj-col .sw-home-acts .sw-btn,.sw-home-proj-col .sw-home-acts .sw-create-go{min-height:34px;height:34px;padding:0 11px;font-size:13px}
  .sw-home-combosearch{order:-1;flex:1 0 100%;min-width:0;max-width:100%}
  .sw-home-filterbar>.sw-home-scn-wrap{flex:1 1 calc(50% - 4px);min-width:0;max-width:none}
  .sw-home-filterbar>.sw-home-scn-wrap>.sw-home-scn-trigger{width:100%;justify-content:space-between}
  .sw-home-scn-lbl{max-width:none;min-width:0;flex:1;text-align:left}
  .sw-home-sort-wrap{margin-left:0}
  .sw-home-sort-menu{left:auto;right:0}
}
@media (max-width:768px){
  .sw-home-grid .sw-home-head,.sw-home-grid .sw-home-catsec-hd{height:auto;min-height:32px;flex-wrap:wrap}
  .sw-home-catsec-hd{padding:0 0 8px}
  .sw-home-catsec-body{padding:12px 0 0}
  .sw-home-catsec-title{max-width:200px}
}
.sw-home-main-in.has-both-sides{max-width:1760px}
.sw-home-main-in.has-one-side{max-width:1380px}
.sw-home-grid{display:block;width:100%}
.sw-home-grid.has-left-col.has-right-col{display:grid;grid-template-columns:332px minmax(0,1fr) 332px;gap:26px;align-items:start}
.sw-home-grid.has-left-col:not(.has-right-col){display:grid;grid-template-columns:356px minmax(0,1fr);gap:32px;align-items:start}
.sw-home-grid.has-right-col:not(.has-left-col){display:grid;grid-template-columns:minmax(0,1fr) 356px;gap:32px;align-items:start}
.sw-home-proj-col{display:flex;flex-direction:column;gap:18px;min-width:0}
.sw-home-todo-col,.sw-home-memo-col{position:sticky;top:0;min-width:0}
.sw-todo-col-in{display:flex;flex-direction:column;gap:18px;min-width:0}
.sw-home-grid .sw-home-head{height:32px;min-height:32px;flex-wrap:nowrap;box-sizing:border-box}
.sw-todo-head,.sw-memo-head{flex-wrap:nowrap}
.sw-todo-head .sw-home-acts,.sw-memo-head .sw-home-acts{gap:2px;flex:none}
.sw-home-grid .sw-home-catsec-hd{height:36px;min-height:36px;padding:0 0 8px 0;align-items:center;flex-wrap:nowrap;box-sizing:border-box}
.sw-home-todo-restore,.sw-home-memo-restore{display:none;align-items:center;gap:6px}
.sw-home-todo-restore.is-vis,.sw-home-memo-restore.is-vis{display:inline-flex}
.sw-todo-nav-cnt{display:inline-flex;align-items:center;justify-content:center;min-width:17px;height:17px;padding:0 5px;border-radius:999px;background:#2563eb;color:#fff;font-size:11px;font-weight:600;line-height:1;font-variant-numeric:tabular-nums}
.sw-todo-swap-btn,.sw-todo-collapse-btn{display:inline-flex;align-items:center;justify-content:center;gap:0;width:26px;height:26px;min-width:26px;min-height:26px;padding:0;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--sw-mut);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;box-sizing:border-box;transition:background .12s,border-color .12s,color .12s}
.sw-todo-swap-btn:hover,.sw-todo-collapse-btn:hover{background:rgba(15,23,42,.06);border-color:transparent;color:var(--sw-ink)}
.sw-todo-quickbar-wrap{position:relative;margin-top:2px;z-index:3;flex:none}
.sw-todo-quickbar{height:36px;min-height:36px;display:flex;align-items:center;gap:3px;padding:0 5px 0 11px;border-radius:9px;border:1px solid var(--sw-line);background:#fff;box-sizing:border-box;transition:border-color .14s,box-shadow .14s}
.sw-todo-quickbar:focus-within{border-color:#93b4fb;box-shadow:0 0 0 3px rgba(37,99,235,.08)}
.sw-todo-plus-ic{color:#94a3b8;flex:none;display:inline-flex;align-items:center;justify-content:center}
.sw-todo-in{flex:1;min-width:0;width:100%;height:100%;border:none;outline:none;background:transparent;color:var(--sw-ink);font:inherit;font-size:13px;padding:0 4px;box-sizing:border-box}
.sw-todo-in::placeholder{color:#94a3b8}
.sw-todo-opt-pill{display:inline-flex;align-items:center;gap:3px;height:24px;padding:0 6px;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--sw-mut);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap;max-width:104px;overflow:hidden;text-overflow:ellipsis;flex:none;box-sizing:border-box;transition:background .12s,color .12s,border-color .12s}
.sw-todo-opt-pill.is-icon{width:24px;min-width:24px;padding:0;justify-content:center}
.sw-todo-at-ic{font-size:13px;font-weight:600;line-height:1}
.sw-todo-opt-pill:hover{background:var(--sw-soft);color:var(--sw-ink)}
.sw-todo-opt-pill.has-val{background:#eff6ff;border-color:#bfdbfe;color:#1d4ed8;font-weight:500}
.sw-todo-enter-btn{height:26px;padding:0 9px;border-radius:6px;border:none;background:var(--sw-pri-bg,#2563eb);color:#fff;font:inherit;font-size:12px;font-weight:600;cursor:pointer;flex:none;white-space:nowrap;transition:background .12s}
.sw-todo-enter-btn:hover:not(:disabled){background:var(--sw-pri-hov,#1d4ed8)}
.sw-todo-pop{position:absolute;top:calc(100% + 6px);right:0;width:252px;max-width:88vw;max-height:280px;overflow-y:auto;padding:5px;border-radius:10px;border:1px solid #cbd5e1;background:#fff;box-shadow:0 12px 30px rgba(15,23,42,.15);z-index:45;display:flex;flex-direction:column;gap:2px;box-sizing:border-box}
.sw-todo-pop-hd{padding:4px 8px 3px;font-size:11.5px;font-weight:600;color:var(--sw-mut,#64748b);user-select:none}
.sw-todo-pop-opt{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:6px 8px;border:none;border-radius:6px;background:transparent;color:var(--sw-ink);font:inherit;font-size:12.5px;text-align:left;cursor:pointer;box-sizing:border-box;transition:background .12s}
.sw-todo-pop-opt:hover{background:#f1f5f9}
.sw-todo-pop-opt.on{background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-todo-pop-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
.sw-dt-pop{position:absolute;top:calc(100% + 6px);right:0;width:296px;max-width:90vw;padding:11px 12px 12px;border-radius:10px;border:1px solid #cbd5e1;background:#fff;box-shadow:0 14px 34px rgba(15,23,42,.16),0 2px 8px rgba(15,23,42,.05);z-index:46;display:flex;flex-direction:column;gap:10px;user-select:none;box-sizing:border-box}
.sw-home-side-left .sw-todo-pop,.sw-home-side-left .sw-dt-pop{left:0;right:auto}
.sw-dt-presets{display:grid;grid-template-columns:repeat(4,1fr);gap:5px}
.sw-dt-preset{height:25px;padding:0 4px;border-radius:5px;border:1px solid var(--sw-line);background:var(--sw-soft);color:var(--sw-ink);font:inherit;font-size:11.5px;cursor:pointer;white-space:nowrap;transition:border-color .1s,background .1s,color .1s}
.sw-dt-preset:hover{border-color:#94a3b8}
.sw-dt-preset.on{border-color:#2563eb;background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-dt-nav{display:flex;align-items:center;justify-content:space-between;padding:2px 2px 0}
.sw-dt-title{font-size:13px;font-weight:600;color:var(--sw-ink);font-variant-numeric:tabular-nums}
.sw-dt-arrows{display:inline-flex;align-items:center;gap:3px}
.sw-dt-navbtn{height:22px;min-width:22px;padding:0 6px;border:1px solid var(--sw-line);border-radius:5px;background:transparent;color:var(--sw-mut);font:inherit;font-size:11.5px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.sw-dt-navbtn:hover{background:var(--sw-soft);color:var(--sw-ink)}
.sw-dt-weekdays{display:grid;grid-template-columns:repeat(7,1fr);text-align:center;font-size:11px;color:#94a3b8;font-weight:500}
.sw-dt-days{display:grid;grid-template-columns:repeat(7,1fr);gap:2px}
.sw-dt-day{height:30px;border:none;border-radius:6px;background:transparent;color:var(--sw-ink);font:inherit;font-size:12px;font-variant-numeric:tabular-nums;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;position:relative;padding:0}
.sw-dt-day:hover{background:var(--sw-soft)}
.sw-dt-day.is-other{color:#94a3b8;opacity:.48}
.sw-dt-day.is-today{color:#2563eb;font-weight:700}
.sw-dt-day.is-today::after{content:"";position:absolute;bottom:3px;width:4px;height:4px;border-radius:50%;background:#2563eb}
.sw-dt-day.is-sel{background:#2563eb;color:#fff;font-weight:600}
.sw-dt-day.is-sel::after{background:#fff}
.sw-dt-timesec{display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:1px solid var(--sw-line)}
.sw-dt-timetop{display:flex;align-items:center;justify-content:space-between;gap:8px}
.sw-dt-timelbl{font-size:11.5px;color:var(--sw-mut);font-weight:500}
.sw-dt-timein{height:24px;padding:0 6px;border-radius:5px;border:1px solid #cbd5e1;background:var(--sw-soft);color:var(--sw-ink);font-size:12px;font-family:var(--sw-font-mono);outline:none;box-sizing:border-box}
.sw-dt-timein:focus{border-color:#2563eb;background:#fff}
.sw-dt-timechips{display:grid;grid-template-columns:repeat(5,1fr);gap:4px}
.sw-dt-timechip{height:23px;border-radius:5px;border:1px solid var(--sw-line);background:transparent;color:var(--sw-mut);font:inherit;font-size:11px;font-variant-numeric:tabular-nums;cursor:pointer;padding:0}
.sw-dt-timechip:hover{background:var(--sw-soft);color:var(--sw-ink)}
.sw-dt-timechip.on{border-color:#bfdbfe;background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-dt-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:6px;border-top:1px solid var(--sw-line)}
.sw-dt-sum{font-size:11.5px;color:var(--sw-mut);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-todo-sec{margin-top:4px;margin-bottom:0}
.sw-todo-done-tog{height:24px;min-height:24px;padding:0 7px;border:none;border-radius:6px;background:transparent;color:var(--sw-mut,#64748b);font:inherit;font-size:12px;font-weight:500;line-height:1;font-variant-numeric:tabular-nums;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;box-sizing:border-box;transition:background-color .12s ease,color .12s ease,opacity .12s ease}
.sw-todo-done-tog:hover{background:rgba(15,23,42,.055);color:var(--sw-ink,#0f172a)}
.sw-todo-done-tog.is-zero{opacity:.62}
.sw-todo-done-tog.is-zero:hover{opacity:1}
.sw-home-side-empty{padding:28px 12px}
.sw-home-catsec-btn.is-active-link{color:#2563eb;font-weight:600}
.sw-todo-card{position:relative;border-radius:10px;border:1px solid #dce1e8;background:#fff;box-shadow:0 1px 2px rgba(15,23,42,.02)}
.sw-todo-card.is-foot-only>.sw-todo-foot{border-top:none;border-radius:10px}
.sw-todo-empty{padding:28px 16px;font-size:13px;color:#8c95a3;text-align:center;line-height:1.6}
.sw-todo-item{position:relative;display:flex;align-items:flex-start;gap:10px;padding:11px 14px;border-bottom:1px solid var(--sw-line);transition:background .12s}
@media (-webkit-min-device-pixel-ratio:1.25),(min-resolution:1.25dppx){.sw-todo-item{border-bottom-width:.5px}}
.sw-todo-item:first-child{border-top-left-radius:10px;border-top-right-radius:10px}
.sw-todo-item:last-child{border-bottom:none;border-bottom-left-radius:10px;border-bottom-right-radius:10px}
.sw-todo-item:hover{background:var(--sw-soft)}
.sw-todo-chk{width:15px;height:15px;margin-top:3px;border-radius:4px;border:1.25px solid #94a3b8;background:#fff;color:#fff;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex:none;padding:0;box-sizing:border-box;transition:background .12s,border-color .12s}
.sw-todo-chk:hover{border-color:#2563eb}
.sw-todo-item.is-done .sw-todo-chk{background:#2563eb;border-color:#2563eb}
.sw-todo-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:5px}
.sw-todo-text{font-size:13.5px;line-height:1.48;color:var(--sw-ink);word-break:break-word}
.sw-todo-item.is-done .sw-todo-text{color:#94a3b8;text-decoration:line-through}
.sw-todo-edit-in{width:100%;height:26px;padding:0 7px;border-radius:5px;border:1px solid #2563eb;background:#fff;color:var(--sw-ink);font:inherit;font-size:13px;outline:none;box-sizing:border-box}
.sw-todo-pin-dot{display:inline-block;width:5px;height:5px;border-radius:50%;background:#2563eb;margin-right:6px;vertical-align:middle}
.sw-todo-chip-txt{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-todo-proj-arr{flex:none;line-height:1}
.sw-todo-tags{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.sw-todo-proj-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;border:1px solid var(--sw-line);background:var(--sw-soft);color:var(--sw-mut);font:inherit;font-size:11.5px;line-height:1.35;cursor:pointer;max-width:100%;min-width:0;box-sizing:border-box;transition:border-color .12s,background .12s,color .12s}
.sw-todo-proj-chip:hover:not(:disabled){border-color:#bfdbfe;background:#eff6ff;color:#1d4ed8}
.sw-todo-proj-chip:disabled{cursor:default}
.sw-todo-due{display:inline-flex;align-items:center;gap:3px;padding:1px 7px;border-radius:4px;border:1px solid transparent;font:inherit;font-size:11px;background:var(--sw-soft);color:var(--sw-mut);font-variant-numeric:tabular-nums;cursor:pointer;transition:border-color .12s,color .12s}
.sw-todo-due:hover{border-color:#cbd5e1;color:var(--sw-ink)}
.sw-todo-due.is-today{background:rgba(217,119,6,.11);color:#b45309;font-weight:500}
.sw-todo-due.is-overdue{background:rgba(220,38,38,.10);color:#dc2626;font-weight:500}
.sw-todo-row-acts{position:absolute;top:8px;right:10px;z-index:4;display:inline-flex;align-items:center;gap:2px;padding:2px 4px;border-radius:7px;border:1px solid var(--sw-line,#e2e8f0);background:rgba(255,255,255,.94);backdrop-filter:blur(4px);box-shadow:0 2px 8px rgba(15,23,42,.08);opacity:0;pointer-events:none;transition:opacity .12s}
.sw-todo-item:hover .sw-todo-row-acts,.sw-todo-item:focus-within .sw-todo-row-acts,.sw-todo-row-acts.is-vis{opacity:1;pointer-events:auto}
.sw-todo-icbtn{width:22px;height:22px;border:none;border-radius:4px;background:transparent;color:#94a3b8;font:inherit;font-size:14px;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;transition:background .12s,color .12s}
.sw-todo-icbtn:hover{background:rgba(15,23,42,.06);color:var(--sw-ink)}
.sw-todo-icbtn.on{color:#2563eb}
.sw-todo-icbtn.is-del:hover{background:rgba(220,38,38,.10);color:#dc2626}
@media (pointer:coarse){
  .sw-todo-item{flex-wrap:wrap;row-gap:4px}
  .sw-todo-body{flex:1 1 calc(100% - 28px)}
  .sw-todo-row-acts{position:static;width:100%;margin-top:4px;padding:2px 0 0 25px;justify-content:flex-end;gap:6px;border:none;background:transparent;backdrop-filter:none;box-shadow:none;opacity:1;pointer-events:auto;box-sizing:border-box}
  [data-sw-theme="dark"] .sw-todo-item .sw-todo-row-acts{border:none;background:transparent;box-shadow:none}
  .sw-todo-icbtn{width:28px;height:28px;border-radius:6px}
}
.sw-todo-foot{display:flex;flex-direction:column;gap:6px;padding:11px 14px 12px;background:var(--sw-soft);border-top:1px solid var(--sw-line);border-bottom-left-radius:10px;border-bottom-right-radius:10px;font-size:11.5px;color:var(--sw-mut)}
.sw-todo-item+.sw-todo-foot{border-top:none}
.sw-todo-foot-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.sw-todo-foot-meta{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}
.sw-todo-foot-tag{display:inline-flex;align-items:center;padding:1px 6px;border-radius:4px;background:#eff6ff;border:1px solid #dbeafe;color:#1d4ed8;font-size:11px;font-weight:600;line-height:1.4;flex:none}
.sw-todo-foot-stat{font-size:11.5px;color:var(--sw-mut);font-variant-numeric:tabular-nums;line-height:1.4}
.sw-todo-foot-ctrl{display:inline-flex;align-items:center;gap:3px;flex:none}
.sw-todo-foot-pager{display:inline-flex;align-items:center;gap:2px;margin-right:2px}
.sw-todo-foot-pgbtn{width:18px;height:18px;padding:0;border:1px solid var(--sw-line);border-radius:4px;background:#fff;color:var(--sw-mut);font:inherit;font-size:12px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.sw-todo-foot-pgbtn:hover{border-color:#cbd5e1;color:var(--sw-ink)}
.sw-todo-foot-pgnum{font-size:11px;color:var(--sw-mut);font-variant-numeric:tabular-nums;padding:0 2px}
.sw-todo-foot-proj{border:none;background:transparent;padding:0;margin:0;color:var(--sw-ink);font:inherit;font-size:13px;font-weight:600;line-height:1.48;text-align:left;cursor:pointer;word-break:break-word;white-space:normal;transition:color .12s}
.sw-todo-foot-proj:hover{color:#2563eb}
.sw-todo-foot-arr{font-size:11.5px;font-weight:500;color:var(--sw-mut,#64748b)}
.sw-todo-foot-proj:hover .sw-todo-foot-arr{color:#2563eb}
.sw-todo-foot-actrow{display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:2px}
.sw-todo-foot-desc{font-size:11.5px;color:var(--sw-mut);line-height:1.4;min-width:0}
.sw-todo-sugbtn{border:none;background:transparent;color:#2563eb;font:inherit;font-size:11.5px;font-weight:500;cursor:pointer;padding:2px 6px;border-radius:4px;white-space:nowrap;flex:none}
.sw-todo-sugbtn:hover{background:#eff6ff}
.sw-todo-sugbtn.is-pill{height:24px;padding:0 9px;border-radius:6px;border:1px solid #bfdbfe;background:#fff;color:#1d4ed8;font-weight:600;display:inline-flex;align-items:center;justify-content:center;transition:background .12s,border-color .12s}
.sw-todo-sugbtn.is-pill:hover{background:#eff6ff;border-color:#93c5fd}
.sw-dlg-todo-badge{display:inline-flex;align-items:center;gap:3px;padding:1px 7px;border-radius:999px;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;font-size:11px;font-weight:500;line-height:1.5;white-space:nowrap}
.sw-dlg-todo-add{opacity:0;height:22px;padding:0 6px;border-radius:5px;border:1px solid var(--sw-line);background:var(--sw-soft);color:var(--sw-mut);font:inherit;font-size:11px;font-weight:500;cursor:pointer;white-space:nowrap;transition:opacity .12s,color .12s,border-color .12s,background .12s}
.sw-dlg:hover .sw-dlg-todo-add,.sw-dlg:focus-within .sw-dlg-todo-add{opacity:1}
.sw-dlg-todo-add:hover{border-color:#bfdbfe;background:#eff6ff;color:#1d4ed8}
.sw-todo-drawer-mask{position:fixed;inset:var(--sw-topbar-h,52px) 0 0 0;background:rgba(15,23,42,.26);z-index:54;display:flex;justify-content:flex-end}
.sw-todo-drawer-mask.is-left{justify-content:flex-start}
.sw-todo-drawer{width:min(400px,92vw);height:100%;background:var(--sw-surface,#fcfcfd);border-left:1px solid var(--sw-line);box-shadow:-8px 0 28px rgba(15,23,42,.12);padding:20px 18px 28px;overflow-y:auto;box-sizing:border-box}
.sw-todo-drawer-mask.is-left>.sw-todo-drawer{border-left:none;border-right:1px solid var(--sw-line);box-shadow:8px 0 28px rgba(15,23,42,.12)}
[data-sw-im-dock="1"] .sw-todo-drawer-mask{top:calc(var(--sw-im-dock-top,0px) + var(--sw-topbar-h,52px));left:calc(var(--sw-im-dock-left,0px) + var(--sw-im-dock-reserve-l,0px));right:var(--sw-im-dock-reserve-r,0px);bottom:0;width:auto;height:auto;box-sizing:border-box}
@container sw-homemain (max-width:1360px){
  .sw-home-main-in.has-both-sides{max-width:100%;padding:20px 18px calc(88px + env(safe-area-inset-bottom, 0px))}
  .sw-home-grid.has-left-col.has-right-col{grid-template-columns:272px minmax(0,1fr) 272px;gap:18px}
  .sw-home-grid.has-left-col:not(.has-right-col){grid-template-columns:308px minmax(0,1fr);gap:22px}
  .sw-home-grid.has-right-col:not(.has-left-col){grid-template-columns:minmax(0,1fr) 308px;gap:22px}
  .sw-home-grid.has-left-col.has-right-col .sw-dlgs{grid-template-columns:1fr}
  .sw-home-proj-col .sw-home-head,.sw-home-proj-col .sw-home-catsec-hd{height:auto;min-height:32px;flex-wrap:wrap}
  .sw-home-proj-col .sw-home-acts{flex-wrap:wrap}
  .sw-home-todo-col,.sw-home-memo-col{padding-bottom:calc(84px + env(safe-area-inset-bottom, 0px))}
  .sw-todo-head .sw-home-h1,.sw-memo-head .sw-home-h1{font-size:17px}
}
@container sw-homemain (max-width:1120px){
  .sw-home-main-in.has-both-sides{padding:16px 12px calc(88px + env(safe-area-inset-bottom, 0px))}
  .sw-home-grid.has-left-col.has-right-col{grid-template-columns:240px minmax(0,1fr) 240px;gap:12px}
  .sw-home-grid.has-left-col:not(.has-right-col){grid-template-columns:264px minmax(0,1fr);gap:16px}
  .sw-home-grid.has-right-col:not(.has-left-col){grid-template-columns:minmax(0,1fr) 264px;gap:16px}
  .sw-todo-head .sw-home-h1,.sw-memo-head .sw-home-h1{font-size:16px}
  .sw-todo-head .sw-home-acts,.sw-memo-head .sw-home-acts{gap:2px}
  .sw-todo-opt-pill:not(.is-icon){padding:0 5px}
  .sw-home-memo-col .sw-memo-dot-row{gap:4px}
  .sw-home-memo-col .sw-memo-composer{padding:9px 10px 8px}
  .sw-home-grid.has-left-col.has-right-col .sw-home-combosearch{order:-1;flex:1 0 100%;min-width:0;max-width:100%}
  .sw-home-grid.has-left-col.has-right-col .sw-home-filterbar>.sw-home-scn-wrap{flex:1 1 calc(50% - 4px);min-width:0;max-width:none}
  .sw-home-grid.has-left-col.has-right-col .sw-home-filterbar>.sw-home-scn-wrap>.sw-home-scn-trigger{width:100%;justify-content:space-between}
  .sw-home-grid.has-left-col.has-right-col .sw-home-sort-wrap{margin-left:0}
}
@container sw-homemain (max-width:840px){
  .sw-home-side-right{display:none}
  .sw-home-todo-restore.is-auto-compact-right,.sw-home-memo-restore.is-auto-compact-right{display:inline-flex}
  .sw-home-grid.has-left-col.has-right-col,.sw-home-grid.has-left-col:not(.has-right-col){grid-template-columns:256px minmax(0,1fr);gap:14px}
  .sw-home-grid.has-right-col:not(.has-left-col){display:block}
  .sw-dlgs{grid-template-columns:1fr}
}
@container sw-homemain (max-width:680px){
  .sw-home-side-left,.sw-home-side-right{display:none}
  .sw-home-todo-restore.is-auto-compact-left,.sw-home-memo-restore.is-auto-compact-left,.sw-home-todo-restore.is-auto-compact-right,
  .sw-home-memo-restore.is-auto-compact-right{display:inline-flex}
  .sw-home-grid.has-left-col.has-right-col,.sw-home-grid.has-left-col:not(.has-right-col),.sw-home-grid.has-right-col:not(.has-left-col){display:block}
  .sw-dlgs{grid-template-columns:1fr}
  .sw-home-main-in.has-both-sides{padding:16px 14px calc(88px + env(safe-area-inset-bottom, 0px))}
}
.sw-todo-drawer .sw-todo-head,.sw-todo-drawer .sw-memo-head{height:auto;min-height:32px;flex-wrap:nowrap;align-items:center;justify-content:space-between;gap:8px}
.sw-todo-drawer .sw-home-head>.sw-home-head-l{flex:1 1 auto;min-width:0;flex-wrap:nowrap;align-items:baseline;gap:6px;overflow:hidden}
.sw-todo-drawer .sw-home-h1{font-size:18px}
.sw-todo-drawer .sw-home-acts{width:auto;flex:none;flex-wrap:nowrap;gap:5px;margin-left:auto}
@media (max-width:1024px){
  .sw-home-main-in{padding-bottom:calc(88px + env(safe-area-inset-bottom, 0px))}
  .sw-home-todo-col,.sw-home-memo-col,.sw-todo-drawer{padding-bottom:calc(84px + env(safe-area-inset-bottom, 0px))}
  .sw-todo-drawer .sw-todo-item{flex-wrap:wrap;row-gap:4px}
  .sw-todo-drawer .sw-todo-body{flex:1 1 calc(100% - 28px)}
  .sw-todo-drawer .sw-todo-row-acts{position:static;width:100%;margin-top:4px;padding:2px 0 0 25px;justify-content:flex-end;gap:6px;border:none;background:transparent;backdrop-filter:none;box-shadow:none;opacity:1;pointer-events:auto;box-sizing:border-box}
  [data-sw-theme="dark"] .sw-todo-drawer .sw-todo-row-acts{border:none;background:transparent;box-shadow:none}
  .sw-todo-drawer .sw-todo-icbtn{width:28px;height:28px;border-radius:6px}
}
@media (max-width:768px){
  .sw-todo-drawer{padding:16px 14px;padding-bottom:calc(84px + env(safe-area-inset-bottom, 0px))}
  .sw-todo-drawer .sw-home-head .sw-todo-swap-btn,.sw-todo-drawer .sw-home-head .sw-todo-collapse-btn,.sw-todo-drawer .sw-memo-head-asr{width:30px;height:30px;min-width:30px;min-height:30px;padding:0}
  .sw-todo-drawer-mask{inset:var(--sw-topbar-h,52px) 0 0 0}
}
.sw-home-act-short{display:none}
.sw-home-act-full{display:inline}
@media (max-width:520px){
  .sw-home-proj-col .sw-home-acts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;width:100%}
  .sw-home-proj-col .sw-home-acts .sw-split-more-wrap{width:100%;min-width:0}
  .sw-home-proj-col .sw-home-acts .sw-btn,.sw-home-proj-col .sw-home-acts .sw-create-go{min-width:0;width:100%;padding:0 6px;gap:4px;font-size:12.5px;justify-content:center}
  .sw-home-proj-col .sw-home-acts .sw-home-act-full{display:none}
  .sw-home-proj-col .sw-home-acts .sw-home-act-short{display:inline}
}
@media (max-width:480px){
  .sw-home-catsec-hd{gap:6px}
  .sw-home-catsec-title{font-size:15.5px;max-width:140px}
  .sw-home-catsec-acts{gap:2px}
  .sw-home-catsec-btn{padding:0 6px;font-size:12px}
}
.sw-pdeps-infrow{align-items:flex-start}
.sw-pdeps-infv{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0;flex:1}
.sw-pdeps-infpills{display:flex;align-items:center;gap:5px;flex-wrap:wrap;min-width:0;flex:1}
.sw-pdeps-infpill{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:12px;line-height:1.45;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-pdeps-infpill.is-missing{background:#fef2f2;border-color:#fecaca;color:#b91c1c}
.sw-pdeps-infnone{font-size:12.5px;color:var(--sw-mut);line-height:24px}
.sw-pdeps-infbtn{flex:none}
.sw-sheet.sw-pdeps-sheet{width:min(1180px,94vw);height:min(820px,88vh);max-height:90vh;font-family:var(--sw-font-sans)}
.sw-sheet.sw-pdeps-sheet>.sw-sheet-b{padding:0;overflow:hidden;display:flex;flex-direction:column;min-height:0}
.sw-sheet.sw-pdeps-sheet.is-fullscreen .sw-pdeps-candlist,.sw-sheet.sw-pdeps-sheet.is-fullscreen .sw-pdeps-batchlist{max-height:min(460px,46vh)}
.sw-pdeps-dirtypill{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:11.5px;font-weight:600;background:#fffbeb;border:1px solid #fde68a;color:#b45309;white-space:nowrap}
.sw-pdeps-headleft{display:inline-flex;align-items:center;gap:8px;flex:none}
.sw-pdeps-hdsep{display:inline-block;width:1px;height:16px;background:var(--sw-hairline);margin:0 2px;flex:none}
.sw-pdeps-headact{display:inline-flex;align-items:center;gap:8px;flex:none}
.sw-pdeps-tabseg{flex:none}
.sw-pdeps-tabseg button{display:inline-flex;align-items:center;gap:5px}
.sw-pdeps-tabdot{width:6px;height:6px;border-radius:50%;background:#f59e0b;flex:none}
.sw-pdeps{display:flex;flex-direction:column;flex:1;min-height:0;height:100%}
.sw-pdeps-sync{flex:1;min-height:0;display:flex;flex-direction:column;gap:10px;padding:14px 16px;box-sizing:border-box;overflow:hidden;background:var(--sw-pane-main)}
.sw-pdeps-sync .sw-pi-stats,.sw-pdeps-sync .sw-pi-lib,.sw-pdeps-sync .sw-hint,.sw-pdeps-sync .sw-create-err{flex:none}
.sw-pdeps-sync .sw-ml-list{flex:1;min-height:0;max-height:none;overflow-y:auto}
.sw-pdeps-banners{flex:none;padding:8px 16px;background:#fff;border-bottom:1px solid var(--sw-line)}
.sw-pdeps-banners .sw-closeguard{margin:0}
.sw-pdeps-body{display:flex;flex:1;min-height:0;overflow:hidden}
.sw-pdeps-left{flex:0 0 340px;width:340px;min-width:250px;display:flex;flex-direction:column;min-height:0;background:var(--sw-pane-side);border-right:1px solid var(--sw-line);box-sizing:border-box}
.sw-pdeps-ltop{flex:none;display:flex;flex-direction:column;gap:8px;padding:10px 12px;background:#fff;border-bottom:1px solid var(--sw-line)}
.sw-pdeps-searchbox{position:relative;display:flex;align-items:center;flex:1;min-width:0}
.sw-pdeps-searchin{width:100%;height:30px;padding:0 26px 0 9px;font-size:12.5px;border-radius:7px;box-sizing:border-box}
.sw-pdeps-searchclr{position:absolute;right:4px;border:none;background:transparent;color:var(--sw-mut,#64748b);cursor:pointer;font-size:14px;line-height:1;padding:2px 5px;border-radius:4px}
.sw-pdeps-searchclr:hover{background:#f1f5f9;color:#0f172a}
.sw-pdeps-filters{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.sw-pdeps-fbtn{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:1px solid var(--sw-line);border-radius:999px;background:#fff;color:var(--sw-ink2,#475569);font:inherit;font-size:12px;cursor:pointer;transition:background .12s,border-color .12s,color .12s}
.sw-pdeps-fbtn:hover{background:#f8fafc;border-color:#cbd5e1;color:#0f172a}
.sw-pdeps-fbtn.on{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8;font-weight:600}
.sw-pdeps-fcnt{font-size:11px;opacity:.78;font-variant-numeric:tabular-nums}
.sw-pdeps-tree{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:8px 6px 14px;background:var(--sw-pane-side)}
.sw-pdeps-mod{display:flex;flex-direction:column}
.sw-pdeps-tree>.sw-pdeps-mod+.sw-pdeps-mod>.sw-pdeps-row.lv-0{margin-top:5px}
.sw-pdeps-kids{display:flex;flex-direction:column;margin-left:12px;padding-left:6px;border-left:1px solid #e2e8f0}
.sw-pdeps-kids.lv-0{margin-left:16px}
.sw-pdeps-row{display:flex;align-items:center;gap:6px;padding:6px 8px;margin:1px 0;border-radius:7px;cursor:pointer;color:var(--sw-ink);min-width:0;box-sizing:border-box;transition:background-color .1s,color .1s}
.sw-pdeps-row.is-mod.lv-0{background:#f1f5f9;font-size:13px;font-weight:650;color:#0f172a}
.sw-pdeps-row.is-mod.lv-sub{font-size:12.5px;font-weight:600;color:#1e293b}
.sw-pdeps-row.is-task{font-size:12.5px;color:#334155}
.sw-pdeps-row:hover{background:#f1f5f9}
.sw-pdeps-row.is-mod.lv-0:hover{background:#e2e8f0}
.sw-pdeps-row.on,.sw-pdeps-row.is-mod.lv-0.on{background:#eff6ff;box-shadow:inset 2.5px 0 0 #2563eb;color:#1d4ed8}
.sw-pdeps-row.on .sw-pdeps-rt,.sw-pdeps-row.on .sw-pdeps-num{color:#1d4ed8;font-weight:600}
.sw-pdeps-caret{flex:none;width:16px;height:18px;display:inline-flex;align-items:center;justify-content:center;color:var(--sw-mut,#64748b);font-size:11px;border-radius:4px;user-select:none}
.sw-pdeps-caret:hover{background:#dbeafe;color:#1d4ed8}
.sw-pdeps-bullet{flex:none;width:4px;height:4px;border-radius:50%;background:#cbd5e1;margin:0 3px}
.sw-pdeps-row.on .sw-pdeps-bullet{background:#2563eb}
.sw-pdeps-num{flex:none;font-size:12px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-pdeps-num.lv-0{color:inherit;font-size:inherit}
.sw-pdeps-rt{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.4}
.sw-pdeps-cnt{flex:none;font-size:11.5px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-pdeps-dot{flex:none;width:7px;height:7px;border-radius:50%;background:#f59e0b}
.sw-pdeps-depbadge{flex:none;min-width:22px;height:18px;padding:0 6px;border-radius:999px;font-size:11.5px;line-height:18px;text-align:center;font-variant-numeric:tabular-nums;box-sizing:border-box}
.sw-pdeps-depbadge.has{background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;font-weight:600}
.sw-pdeps-depbadge.none{background:#f8fafc;border:1px solid #e2e8f0;color:var(--sw-mut,#64748b)}
.sw-pdeps-depbadge.is-miss{background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;font-weight:600}
.sw-pdeps-main{flex:1;min-width:0;min-height:0;overflow:hidden;background:var(--sw-pane-main);display:flex;flex-direction:column}
.sw-pdeps-main-in{display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden}
.sw-pdeps-sticky{flex:none;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 18px;background:#fff;border-bottom:1px solid var(--sw-line)}
.sw-pdeps-sticky-l{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.sw-pdeps-sticky-top{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
.sw-pdeps-sticky-num{font-size:13px;font-weight:650;color:#2563eb;font-variant-numeric:tabular-nums}
.sw-pdeps-sticky-t{font-size:15px;font-weight:650;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-pdeps-sticky-sub{font-size:12px;color:var(--sw-mut)}
.sw-pdeps-modtag{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:11.5px;font-weight:600;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8}
.sw-pdeps-canvas{flex:1;min-height:0;overflow-y:auto;padding:14px 18px 18px;display:flex;flex-direction:column;gap:12px;box-sizing:border-box}
.sw-pdeps-card{background:#fff;border:1px solid #e5e7eb;border-radius:10px;box-shadow:0 1px 2px rgba(15,23,42,.04);overflow:hidden;overflow:clip;display:flex;flex-direction:column;flex:none}
.sw-pdeps-card-h{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 14px;background:#fafbfc;border-bottom:1px solid #eef2f7;font-size:13px;font-weight:650;color:#1e293b}
.sw-pdeps-card-sub{font-size:12px;font-weight:400;color:var(--sw-mut)}
.sw-pdeps-card-cnt{font-size:12px;font-weight:600;color:var(--sw-ink2,#475569);font-variant-numeric:tabular-nums}
.sw-pdeps-card-b{padding:12px 14px;display:flex;flex-direction:column;gap:10px}
.sw-pdeps-emptyhint{font-size:12.5px;color:var(--sw-mut);padding:4px 0}
.sw-pdeps-pills{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-pdeps-pill{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;font-size:12.5px;line-height:1.4;max-width:100%;box-sizing:border-box}
.sw-pdeps-pill.is-missing{background:#fef2f2;border-color:#fecaca;color:#b91c1c}
.sw-pdeps-pill.is-down{background:#f8fafc;border-color:#cbd5e1;color:#334155;cursor:pointer;font-family:inherit;transition:background .12s,border-color .12s,color .12s}
.sw-pdeps-pill.is-down:hover{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-pdeps-pill-t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:260px}
.sw-pdeps-pill-x{border:none;background:transparent;color:inherit;cursor:pointer;font-size:14px;line-height:1;padding:0 2px;border-radius:50%;opacity:.75}
.sw-pdeps-pill-x:hover{opacity:1;background:rgba(15,23,42,.08)}
.sw-pdeps-pill-go{font-size:12px;opacity:.7}
.sw-pdeps-pill-meta{font-size:11.5px;color:var(--sw-mut);padding-left:2px}
.sw-pdeps-candbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.sw-pdeps-onlychk{display:inline-flex;align-items:center;gap:5px;font-size:12.5px;color:#334155;cursor:pointer;white-space:nowrap;user-select:none}
.sw-pdeps-candlist,.sw-pdeps-batchlist{display:flex;flex-direction:column;max-height:280px;overflow-y:auto;border:1px solid #e5e7eb;border-radius:8px;background:#fff;padding:4px}
.sw-pdeps-candrow{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:6px;cursor:pointer;font-size:13px;color:#1e293b;transition:background .1s}
.sw-pdeps-candrow:hover{background:#f8fafc}
.sw-pdeps-candrow.is-checked{background:#eff6ff;color:#1d4ed8}
.sw-pdeps-candrow.is-cycle{opacity:.58;cursor:not-allowed;background:#f8fafc;color:var(--sw-mut,#64748b)}
.sw-pdeps-candrow input[type="checkbox"]{flex:none;width:15px;height:15px;margin:0}
.sw-pdeps-candnum{flex:none;font-size:12px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-pdeps-candt{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-pdeps-candmod{flex:none;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;color:var(--sw-mut,#64748b);background:#f1f5f9;padding:1px 6px;border-radius:4px}
.sw-pdeps-cycletag{flex:none;font-size:11.5px;font-weight:600;color:#b45309;background:#fffbeb;border:1px solid #fde68a;padding:1px 6px;border-radius:4px;white-space:nowrap}
.sw-pdeps-batchrow{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 9px;border-radius:6px;transition:background .1s}
.sw-pdeps-batchrow:hover{background:#f8fafc}
.sw-pdeps-batchinfo{display:flex;align-items:center;gap:7px;min-width:0;flex:1;font-size:13px;color:#1e293b}
.sw-pdeps-batchstat{flex:none;font-size:11.5px;color:#1d4ed8;background:#eff6ff;border:1px solid #bfdbfe;padding:1px 6px;border-radius:999px;font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-pdeps-batchacts{display:inline-flex;align-items:center;gap:6px;flex:none}
.sw-pdeps-listempty{padding:24px 12px;text-align:center;font-size:12.5px;color:var(--sw-mut)}
.sw-pdeps-empty{flex:1;display:flex;align-items:center;justify-content:center;gap:8px;padding:36px 20px;color:var(--sw-mut);font-size:13.5px}
.sw-pdeps-waves{flex:1;min-height:0;display:flex;flex-direction:column;background:#f4f6f9;overflow:hidden}
.sw-pdeps-waves-hd{flex:none;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 18px;background:#fff;border-bottom:1px solid var(--sw-line);flex-wrap:wrap}
.sw-pdeps-waves-sum{font-size:13px;color:#334155;font-weight:500}
.sw-pdeps-waves-grid{flex:1;min-height:0;overflow-y:auto;padding:14px 18px 20px;display:flex;flex-direction:column;gap:12px;box-sizing:border-box}
.sw-pdeps-wavecard{background:#fff;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;box-shadow:0 1px 2px rgba(15,23,42,.04);flex:none}
.sw-pdeps-wavecard.is-cycle{border-color:#fca5a5}
.sw-pdeps-wavecard-h{display:flex;align-items:center;gap:8px;padding:9px 14px;background:#fafbfc;border-bottom:1px solid #eef2f7}
.sw-pdeps-wavecard.is-cycle .sw-pdeps-wavecard-h{background:#fef2f2;border-bottom-color:#fecaca}
.sw-pdeps-wavenum{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;background:#2563eb;color:#fff;font-size:12px;font-weight:600}
.sw-pdeps-wavecard.is-cycle .sw-pdeps-wavenum{background:#dc2626}
.sw-pdeps-wavesub{font-size:12px;color:var(--sw-mut)}
.sw-pdeps-wavecard.is-cycle .sw-pdeps-wavesub{color:#b91c1c;font-weight:500}
.sw-pdeps-wavenodes{padding:10px 14px;display:flex;flex-wrap:wrap;gap:8px}
.sw-pdeps-wavenode{display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border:1px solid #e2e8f0;border-radius:8px;background:#fff;color:#1e293b;font:inherit;font-size:12.5px;cursor:pointer;max-width:100%;transition:border-color .12s,background .12s}
.sw-pdeps-wavenode:hover{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8}
.sw-pdeps-wavenode.is-dirty{border-color:#fcd34d;background:#fffbeb}
.sw-pdeps-wavenode-t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:240px;font-weight:500}
.sw-pdeps-wavenode-dep{font-size:11.5px;color:var(--sw-mut,#64748b);background:#f1f5f9;padding:1px 6px;border-radius:999px;white-space:nowrap;font-variant-numeric:tabular-nums}
.sw-pdeps-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;flex-wrap:wrap}
.sw-pdeps-foot-l{display:flex;align-items:center;gap:10px;min-width:0;flex:1;flex-wrap:wrap}
.sw-pdeps-foot-r{display:flex;align-items:center;gap:8px;flex:none}
.sw-pdeps-foot-stat{font-size:12.5px;color:var(--sw-mut);white-space:nowrap}
.sw-pdeps-foot-stat.is-dirty{color:#b45309;font-weight:600}
.sw-pdeps-foot-err{font-size:12.5px;color:#dc2626;font-weight:500;word-break:break-word}
.sw-pdeps-kindbadge{flex:none;height:18px;padding:0 6px;border-radius:999px;font-size:11px;line-height:18px;font-weight:600;white-space:nowrap}
.sw-pdeps-kindbadge.is-form{background:#ecfdf5;border:1px solid #a7f3d0;color:#047857}
.sw-pdeps-kindbadge.is-fixed{background:#f5f3ff;border:1px solid #ddd6fe;color:#6d28d9}
.sw-pdeps-kindbadge.is-script{background:#fffbeb;border:1px solid #fde68a;color:#b45309}
.sw-pncfg-pane{min-width:0}
.sw-pncfg-sticky-acts{display:inline-flex;align-items:center;gap:6px;flex:none}
.sw-pncfg-canvas{gap:10px}
.sw-pncfg-canvas>.sw-block{margin:0;border-radius:10px;border:1px solid #e5e7eb;background:#fff;box-shadow:0 1px 2px rgba(15,23,42,.04);overflow:hidden;overflow:clip;flex:none}
.sw-pncfg-canvas>.sw-block.sw-nlm-infoblock{overflow:visible}
.sw-pncfg-canvas>.sw-block>.sw-block-h{background:#fafbfc;border-bottom:1px solid #eef2f7;padding:6px 14px;min-height:36px;box-sizing:border-box}
.sw-pncfg-canvas>.sw-block>.sw-block-b{padding:10px 14px}
.sw-pncfg-titlerow{align-items:center}
.sw-pncfg-titlein{width:100%;max-width:560px;height:28px;padding:0 9px;font-size:13px;border-radius:7px;box-sizing:border-box}
.sw-pncfg-formbody{display:flex;flex-direction:column;gap:10px}
.sw-pncfg-formsum{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-pncfg-formpill{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:500;background:#f1f5f9;border:1px solid #e2e8f0;color:#334155}
.sw-pncfg-formgroups{display:flex;flex-direction:column;gap:8px}
.sw-pncfg-formgrp{display:flex;flex-direction:column;gap:6px;padding:9px 11px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0}
.sw-pncfg-formgrp-h{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;font-weight:600;color:#1e293b}
.sw-pncfg-formgrp-cnt{font-size:11.5px;font-weight:500;color:var(--sw-mut);font-variant-numeric:tabular-nums}
.sw-pncfg-formfields{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-pncfg-fieldchip{display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:6px;background:#fff;border:1px solid #e2e8f0;font-size:12px;color:#1e293b;line-height:1.4}
.sw-pncfg-fieldchip.is-req{border-color:#bfdbfe;background:#eff6ff}
.sw-pncfg-fieldlbl{font-weight:500}
.sw-pncfg-fieldreq{color:#dc2626;font-weight:700}
.sw-pncfg-fieldtype{font-size:11px;color:var(--sw-mut,#64748b);padding-left:2px}
/* Prompt 714：跨项目只读上游依赖（软依赖）配置卡、两步内联选择器、波次微标与节点配置页跨项目行 */
.sw-pdeps-extbadge{flex:none;height:20px;padding:0 6px;border-radius:999px;font-size:12px;line-height:20px;font-weight:600;white-space:nowrap;font-variant-numeric:tabular-nums;background:var(--sw-pill-blue-bg,rgba(37,99,235,.10));color:var(--sw-pill-blue-fg,#1d4ed8);border:1px solid transparent;box-sizing:border-box}
.sw-pdeps-extbadge.is-ready{background:var(--sw-pill-green-bg,rgba(5,150,105,.10));color:var(--sw-pill-green-fg,#047857)}
.sw-pdeps-extbadge.is-warn{background:var(--sw-pill-amber-bg,rgba(217,119,6,.11));color:var(--sw-pill-amber-fg,#b45309)}
.sw-pdeps-extbadge.is-missing{background:var(--sw-pill-red-bg,rgba(220,38,38,.10));color:var(--sw-pill-red-fg,#b91c1c)}
.sw-pdeps-extbadge.is-draft{background:var(--sw-pill-blue-bg,rgba(37,99,235,.10));color:var(--sw-pill-blue-fg,#1d4ed8)}
.sw-pdeps-ext-card-hl{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;min-width:0;flex:1}
.sw-pdeps-ext-card-hr{display:inline-flex;align-items:center;gap:8px;flex:none}
.sw-pdeps-ext-toggle{flex:none;white-space:nowrap;font-size:12px}
.sw-pdeps-ext-pills{gap:6px}
.sw-pdeps-ext-pill{gap:6px;max-width:100%;padding:3px 9px;font-size:12px;background:var(--sw-pill-neutral-bg,rgba(15,23,42,.055));border:1px solid var(--sw-hairline,var(--sw-line,#e2e8f0));color:var(--sw-ink,#0f172a)}
.sw-pdeps-ext-pill.is-green{background:var(--sw-pill-green-bg,rgba(5,150,105,.10));border-color:transparent;color:var(--sw-pill-green-fg,#047857)}
.sw-pdeps-ext-pill.is-amber{background:var(--sw-pill-amber-bg,rgba(217,119,6,.11));border-color:transparent;color:var(--sw-pill-amber-fg,#b45309)}
.sw-pdeps-ext-pill.is-red{background:var(--sw-pill-red-bg,rgba(220,38,38,.10));border-color:transparent;color:var(--sw-pill-red-fg,#b91c1c)}
.sw-pdeps-ext-pill.is-blue{background:var(--sw-pill-blue-bg,rgba(37,99,235,.10));border-color:transparent;color:var(--sw-pill-blue-fg,#1d4ed8)}
.sw-pdeps-ext-pill-t{max-width:300px}
.sw-pdeps-ext-st{display:inline-flex;align-items:center;flex:none;padding:0 6px;height:18px;line-height:18px;border-radius:999px;font-size:12px;font-weight:600;white-space:nowrap;background:var(--sw-pill-neutral-bg,rgba(15,23,42,.06));color:var(--sw-pill-neutral-fg,#475569)}
.sw-pdeps-ext-st.is-green{background:var(--sw-pill-green-bg,rgba(5,150,105,.12));color:var(--sw-pill-green-fg,#047857)}
.sw-pdeps-ext-st.is-amber{background:var(--sw-pill-amber-bg,rgba(217,119,6,.14));color:var(--sw-pill-amber-fg,#b45309)}
.sw-pdeps-ext-st.is-red{background:var(--sw-pill-red-bg,rgba(220,38,38,.12));color:var(--sw-pill-red-fg,#b91c1c)}
.sw-pdeps-ext-st.is-blue{background:var(--sw-pill-blue-bg,rgba(37,99,235,.12));color:var(--sw-pill-blue-fg,#1d4ed8)}
.sw-pdeps-ext-kind{display:inline-flex;align-items:center;flex:none;padding:0 6px;height:18px;line-height:18px;border-radius:999px;font-size:12px;white-space:nowrap;background:var(--sw-pill-purple-bg,rgba(124,58,237,.10));color:var(--sw-pill-purple-fg,#6d28d9)}
.sw-pdeps-ext-prod{display:inline-flex;align-items:center;flex:none;padding:0 6px;height:18px;line-height:18px;border-radius:999px;font-size:12px;white-space:nowrap;font-variant-numeric:tabular-nums;background:var(--sw-pill-neutral-bg,rgba(15,23,42,.06));color:var(--sw-pill-neutral-fg,#475569)}
.sw-pdeps-ext-picker{display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid var(--sw-hairline,var(--sw-line,#e2e8f0));border-radius:8px;background:var(--sw-pane-side,#f8fafc);min-width:0;max-width:100%;box-sizing:border-box}
.sw-pdeps-ext-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.sw-pdeps-ext-actbtn{flex:none;font-size:12px;white-space:nowrap}
.sw-pdeps-ext-errbox{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 10px;border-radius:7px;font-size:12px;line-height:1.45;background:var(--sw-pill-red-bg,rgba(220,38,38,.10));color:var(--sw-pill-red-fg,#b91c1c)}
.sw-pdeps-ext-projlist{display:flex;flex-direction:column;gap:4px;max-height:220px;overflow-y:auto;overflow-x:hidden;padding:4px;border:1px solid var(--sw-hairline,var(--sw-line,#e2e8f0));border-radius:7px;background:var(--sw-pane-main,#fff);box-sizing:border-box}
.sw-pdeps-ext-projrow{display:flex;align-items:center;gap:8px;width:100%;min-width:0;padding:7px 9px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--sw-ink,#0f172a);font:inherit;font-size:12.5px;text-align:left;cursor:pointer;box-sizing:border-box;transition:background-color .12s,border-color .12s}
.sw-pdeps-ext-projrow:hover{background:var(--sw-pill-blue-bg,rgba(37,99,235,.08));border-color:rgba(37,99,235,.22)}
.sw-pdeps-ext-projname{flex:1 1 auto;min-width:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-pdeps-ext-projscn{flex:none;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 7px;border-radius:999px;font-size:12px;background:var(--sw-pill-neutral-bg,rgba(15,23,42,.06));color:var(--sw-pill-neutral-fg,#475569)}
.sw-pdeps-ext-projmeta{flex:none;font-size:12px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-pdeps-ext-srcbar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0;padding:6px 9px;border-radius:7px;background:var(--sw-pane-main,#fff);border:1px solid var(--sw-hairline,var(--sw-line,#e2e8f0))}
.sw-pdeps-ext-srcname{flex:1 1 160px;min-width:0;font-size:12.5px;font-weight:600;color:var(--sw-ink,#0f172a);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-pdeps-ext-srcacts{display:inline-flex;align-items:center;gap:6px;flex:none}
.sw-pdeps-ext-kinds{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;flex:none}
.sw-pdeps-ext-limithint{padding:6px 10px;border-radius:7px;font-size:12px;line-height:1.45;background:var(--sw-pill-amber-bg,rgba(217,119,6,.11));color:var(--sw-pill-amber-fg,#b45309)}
.sw-pdeps-ext-unitlist{max-height:240px;overflow-x:hidden;box-sizing:border-box}
.sw-pdeps-ext-unitrow{min-width:0;flex-wrap:nowrap}
.sw-pdeps-ext-batchrow{min-width:0}
.sw-pdeps-ext-card .sw-pdeps-candmod,.sw-pdeps-ext-card .sw-pdeps-batchstat{font-size:12px}
.sw-pdeps-wavenode-ext{display:inline-flex;align-items:center;flex:none;padding:1px 6px;border-radius:999px;font-size:12px;font-weight:600;white-space:nowrap;font-variant-numeric:tabular-nums;background:var(--sw-pill-blue-bg,rgba(37,99,235,.10));color:var(--sw-pill-blue-fg,#1d4ed8)}
.sw-pdeps-wavenode-ext.is-ready{background:var(--sw-pill-green-bg,rgba(5,150,105,.10));color:var(--sw-pill-green-fg,#047857)}
.sw-pdeps-wavenode-ext.is-warn{background:var(--sw-pill-amber-bg,rgba(217,119,6,.11));color:var(--sw-pill-amber-fg,#b45309)}
.sw-pdeps-wavenode-ext.is-missing{background:var(--sw-pill-red-bg,rgba(220,38,38,.10));color:var(--sw-pill-red-fg,#b91c1c)}
.sw-pdeps-wavenode-ext.is-draft{background:var(--sw-pill-blue-bg,rgba(37,99,235,.10));color:var(--sw-pill-blue-fg,#1d4ed8)}
.sw-pncfg-extrow{align-items:flex-start}
.sw-pncfg-extpill{display:inline-flex;align-items:center;gap:5px;max-width:100%;padding:2px 8px;border-radius:999px;font-size:12px;line-height:1.45;border:1px solid transparent;background:var(--sw-pill-neutral-bg,rgba(15,23,42,.055));color:var(--sw-pill-neutral-fg,#475569);box-sizing:border-box}
.sw-pncfg-extpill.is-ready{background:var(--sw-pill-green-bg,rgba(5,150,105,.10));color:var(--sw-pill-green-fg,#047857);border-color:transparent}
.sw-pncfg-extpill.is-warn{background:var(--sw-pill-amber-bg,rgba(217,119,6,.11));color:var(--sw-pill-amber-fg,#b45309);border-color:transparent}
.sw-pncfg-extpill.is-missing{background:var(--sw-pill-red-bg,rgba(220,38,38,.10));color:var(--sw-pill-red-fg,#b91c1c);border-color:transparent}
.sw-pncfg-extpill.is-draft{background:var(--sw-pill-blue-bg,rgba(37,99,235,.10));color:var(--sw-pill-blue-fg,#1d4ed8);border-color:transparent}
.sw-pncfg-extpill-t{min-width:0;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-pncfg-extpill-st{flex:none;font-size:12px;font-weight:600;opacity:.92;white-space:nowrap}
@media (max-width:820px){
  .sw-sheet.sw-pdeps-sheet{width:96vw;height:90vh}
  .sw-sheet.sw-pdeps-sheet.is-fullscreen{width:100vw;max-width:100vw;height:100dvh;max-height:100dvh;border-radius:0;border:none}
  .sw-pdeps-body{flex-direction:column}
  .sw-pdeps-left{flex:0 0 auto;width:100%;max-height:38%;border-right:none;border-bottom:1px solid var(--sw-line)}
  .sw-pdeps-candmod{display:none}
  .sw-pdeps-ext-card .sw-pdeps-card-h{flex-wrap:wrap;align-items:flex-start}
  .sw-pdeps-ext-batchrow{flex-wrap:wrap;align-items:flex-start}
  .sw-pdeps-ext-projscn{display:none}
  .sw-pdeps-ext-pill-t,.sw-pncfg-extpill-t{max-width:180px}
}
@media (max-width:768px){
  .sw-sheet.sw-pdeps-sheet{width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0;border:none}
  .sw-sheet.sw-pdeps-sheet>.sw-sheet-h{flex-wrap:wrap;align-items:center;gap:6px 8px;padding:calc(8px + env(safe-area-inset-top, 0px)) 12px 8px}
  .sw-sheet.sw-pdeps-sheet>.sw-sheet-h>.sw-sheet-t{order:1;flex:0 1 auto;min-width:0;max-width:none}
  .sw-sheet.sw-pdeps-sheet>.sw-sheet-h>.sw-grow{display:none}
  .sw-sheet.sw-pdeps-sheet>.sw-sheet-h>.sw-pdeps-headact{order:2;margin-left:auto;flex:0 1 auto;min-width:0;flex-wrap:wrap;justify-content:flex-end;gap:6px}
  .sw-sheet.sw-pdeps-sheet>.sw-sheet-h>.sw-pdeps-headact .sw-seg{flex:none;max-width:100%}
  .sw-sheet.sw-pdeps-sheet>.sw-sheet-h>.sw-pdeps-headact .sw-seg>button{padding:3px 7px;font-size:12px;white-space:nowrap}
  .sw-sheet.sw-pdeps-sheet>.sw-sheet-h>.sw-pdeps-headact .sw-mini{height:28px;padding:0 8px;font-size:12px;white-space:nowrap}
  .sw-sheet.sw-pdeps-sheet>.sw-sheet-h>.sw-pdeps-headact .sw-split-winctls{flex:none;gap:4px}
  .sw-pdeps-hdsep,.sw-pdeps-headact .sw-split-winsep{display:none}
  .sw-sheet.sw-pdeps-sheet>.sw-sheet-h>.sw-pdeps-headleft{order:3;flex:1 0 100%;width:100%;min-width:0}
  .sw-pdeps-tabseg{width:100%;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));box-sizing:border-box}
  .sw-pdeps-tabseg button{width:100%;min-width:0;justify-content:center;padding:5px 4px;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sw-sheet.sw-pdeps-sheet>.sw-sheet-b{padding-bottom:env(safe-area-inset-bottom, 0px)}
  .sw-sheet.sw-pdeps-sheet>.sw-sheet-fo{padding-bottom:calc(9px + env(safe-area-inset-bottom, 0px))}
  .sw-pdeps-foot{flex-wrap:wrap;align-items:center;gap:6px 10px}
  .sw-pdeps-foot-l{flex:1 1 180px;min-width:0;gap:4px 8px}
  .sw-pdeps-foot-stat{white-space:normal;line-height:1.4;word-break:break-word}
  .sw-pdeps-foot-r{margin-left:auto;flex:none;flex-wrap:wrap;justify-content:flex-end;gap:6px}
  .sw-pdeps-sheet .sw-imp-fsbtn{display:none}
  .sw-pdeps-canvas{padding:10px 12px 14px}
  .sw-pdeps-ext-picker{padding:8px}
  .sw-pdeps-ext-unitrow{flex-wrap:wrap;gap:5px}
  .sw-pdeps-ext-bar,.sw-pdeps-ext-srcbar{gap:6px}
  .sw-pdeps-ext-pill-t,.sw-pncfg-extpill-t{max-width:100%}
}
@media (max-width:960px) and (max-height:520px){
  .sw-pdeps-left{max-height:34%}
  .sw-pdeps-ext-projlist,.sw-pdeps-ext-unitlist{max-height:150px}
}
.sw-sheet.sw-skm-sheet{width:min(940px,94vw);max-width:940px;height:min(82vh,760px);max-height:88vh}
.sw-sheet.sw-skm-sheet>.sw-sheet-h{gap:12px;padding:10px 16px}
.sw-sheet.sw-skm-sheet>.sw-sheet-h>.sw-sheet-s{font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-sheet.sw-skm-sheet>.sw-sheet-b{display:flex;flex-direction:column;min-height:0;overflow:hidden;padding:12px 16px 14px}
.sw-skm-wrap{display:flex;flex-direction:column;gap:10px;flex:1;min-height:0;overflow:hidden}
.sw-skm-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:none}
.sw-skm-search{position:relative;min-width:0;display:flex;align-items:center}
.sw-skm-search-in{width:100%;height:32px;padding:0;box-sizing:border-box;font-family:var(--sw-font-sans);font-size:12.5px}
.sw-skm-seg{display:inline-flex;align-items:center;padding:2px;border:1px solid var(--sw-line,#e2e8f0);border-radius:8px;background:#f8fafc;gap:2px;flex:none}
.sw-skm-seg-btn{border:none;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12.5px;padding:4px 10px;border-radius:6px;cursor:pointer;white-space:nowrap;transition:background-color .12s,color .12s}
.sw-skm-seg-btn:hover{color:#0f172a;background:#eef2f7}
.sw-skm-seg-btn.on{background:#fff;color:#1d4ed8;font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.08)}
.sw-skm-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-left:auto}
.sw-skm-strat{display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--sw-ink2,#475569);white-space:nowrap}
.sw-skm-strat-lbl{flex:none}
.sw-skm-strat-sel{height:32px;padding:0 8px;font-size:12.5px;min-width:96px;box-sizing:border-box}
.sw-skm-batchbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 12px;border-radius:9px;background:#eff6ff;border:1px solid #bfdbfe;flex:none}
.sw-skm-batch-cnt{font-size:13px;font-weight:600;color:#1d4ed8;margin-right:4px}
.sw-skm-batch-btn{min-height:28px;height:28px;padding:0 10px;font-size:12.5px}
.sw-skm-err{margin:0;flex:none;flex-shrink:0}
.sw-skm-list{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:8px;padding-right:2px}
.sw-skm-empty{padding:36px 16px;text-align:center;font-size:13.5px;color:var(--sw-mut,#64748b);background:#f8fafc;border:1px dashed var(--sw-line,#e2e8f0);border-radius:10px}
.sw-skm-card{display:flex;flex-direction:column;border:1px solid var(--sw-line,#e2e8f0);border-radius:10px;background:#fff;transition:border-color .12s,background-color .12s}
.sw-skm-card:hover{border-color:#cbd5e1}
.sw-skm-card.is-checked{border-color:#93c5fd;background:#f8fbff;box-shadow:inset 3px 0 0 #2563eb}
.sw-skm-card-row{display:flex;align-items:flex-start;gap:10px;padding:11px 13px}
.sw-skm-chk{display:inline-flex;align-items:center;justify-content:center;padding-top:3px;cursor:pointer;flex:none}
.sw-skm-chk input[type="checkbox"]{width:15px;height:15px;margin:0;accent-color:#2563eb;cursor:pointer}
.sw-skm-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.sw-skm-titleline{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}
.sw-skm-title{font-size:14px;font-weight:650;color:var(--sw-ink,#0f172a);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.sw-skm-id{font-family:var(--sw-font-sans);font-size:12px;color:var(--sw-pill-neutral-fg,var(--sw-ink2,#475569));background:var(--sw-pill-neutral-bg,rgba(15,23,42,.055));border:1px solid transparent;padding:1px 7px;border-radius:5px;white-space:nowrap}
.sw-skm-badge{display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:999px;font-size:11.5px;font-weight:600;white-space:nowrap;flex:none;box-sizing:border-box}
.sw-skm-badge.is-asset{background:#ecfdf5;border:1px solid #a7f3d0;color:#047857}
.sw-skm-badge.is-both{background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8}
.sw-skm-badge.is-host{background:#f1f5f9;border:1px solid #cbd5e1;color:var(--sw-ink2,#475569)}
.sw-skm-desc{font-size:12.5px;line-height:1.5;color:var(--sw-ink2,#475569);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.sw-skm-desc.is-empty{color:#94a3b8;font-style:italic}
.sw-skm-meta{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums}
.sw-skm-dot{color:#cbd5e1}
.sw-skm-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end;flex:none}
.sw-mini.sw-skm-delbtn{color:#dc2626;border-color:#fecaca;background:#fff}
.sw-mini.sw-skm-delbtn:hover:not(:disabled){background:#fef2f2;border-color:#fca5a5;color:#b91c1c}
.sw-skm-delconfirm{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:8px 13px;background:#fef2f2;border-top:1px solid #fecaca;border-radius:0 0 9px 9px}
.sw-skm-delconfirm-txt{font-size:12.5px;color:#991b1b;line-height:1.45;flex:1;min-width:200px}
.sw-skm-delconfirm-acts{display:flex;align-items:center;gap:6px;flex:none}
.sw-skm-files{border-top:1px dashed var(--sw-line,#e2e8f0);background:#f8fafc;padding:8px 13px 10px 38px;border-radius:0 0 9px 9px}
.sw-skm-files-msg{font-size:12.5px;color:var(--sw-mut,#64748b)}
.sw-skm-files-err{font-size:12.5px;color:#dc2626}
.sw-skm-files-list{display:flex;flex-direction:column;gap:3px;max-height:200px;overflow-y:auto}
.sw-skm-file-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:3px 6px;border-radius:5px;font-size:12px}
.sw-skm-file-row:hover{background:#eef2f7}
.sw-skm-file-rel{font-family:var(--sw-font-sans);color:#1e293b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.sw-skm-file-sz{flex:none;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-sheet.sw-skm-sheet.sw-split-sheet{width:min(1080px,94vw);max-width:1120px;height:min(84vh,780px);max-height:90vh;font-family:var(--sw-font-sans)}
.sw-sheet.sw-skm-sheet.sw-split-sheet code{font-family:var(--sw-font-sans)}
.sw-sheet.sw-skm-sheet.sw-split-sheet.is-fullscreen{width:100%;max-width:none;height:100%;max-height:none;border-radius:0;border:none}
.sw-sheet.sw-skm-sheet.sw-split-sheet>.sw-sheet-b{padding:8px;background:transparent}
.sw-sheet.sw-skm-sheet.sw-split-sheet .sw-nlm-left{flex:0 0 316px;width:316px;min-width:260px}
.sw-skm-ltop{display:flex;flex-direction:column;gap:7px;padding:8px 10px;border-bottom:1px solid var(--sw-hairline,var(--sw-line,#e2e8f0));background:transparent;flex:none}
.sw-skm-ltop .sw-split-search.sw-skm-search{flex:none;width:100%;min-width:0;height:32px;min-height:32px;max-height:32px;padding:0 6px 0 9px;box-sizing:border-box}
.sw-skm-ltop .sw-split-search.sw-skm-search input.sw-split-search-in.sw-skm-search-in{height:100%;padding:0;border:none;background:transparent;box-shadow:none;font-family:var(--sw-font-sans);font-size:12.5px}
.sw-skm-listcol{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;overflow:hidden}
.sw-skm-row{display:flex;align-items:center;gap:8px;padding:8px 10px;min-height:42px;box-sizing:border-box}
.sw-skm-row.is-checked{background:rgba(37,99,235,.06)}
.sw-skm-row-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}
.sw-skm-row-top{display:flex;align-items:center;gap:6px;min-width:0}
.sw-skm-row-t{flex:1 1 auto;min-width:0;font-size:13px;font-weight:500;color:var(--sw-ink,#0f172a);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-skm-row.on .sw-skm-row-t{color:#1d4ed8;font-weight:600}
.sw-skm-row-sub{font-size:11.5px;color:var(--sw-mut,#64748b);font-family:var(--sw-font-sans);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-skm-rowchk{width:15px;height:15px;margin:0;flex:none;accent-color:var(--sw-accent,#2563eb);cursor:pointer}
.sw-skm-batchbar-dock{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:8px 10px;border-top:1px solid var(--sw-hairline,var(--sw-line,#e2e8f0));background:var(--sw-split-side,#ffffff);flex:none}
.sw-skm-head-hl{display:flex;flex-direction:column;gap:3px;min-width:0}
.sw-skm-head-top{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}
.sw-skm-head-title{font-size:14.5px;font-weight:700;color:var(--sw-ink,#0f172a);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.sw-skm-head-meta{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums}
.sw-skm-detail-scroll{flex:1 1 auto;min-height:0;overflow-y:auto;padding:14px 16px 20px;display:flex;flex-direction:column;gap:12px;box-sizing:border-box}
.sw-skm-desc-full{font-size:13px;line-height:1.65;color:var(--sw-ink,#1e293b);white-space:pre-wrap;word-break:break-word}
.sw-skm-desc-full.is-empty{color:var(--sw-mut,#64748b);font-style:italic}
.sw-skm-detail-files{display:flex;flex-direction:column;gap:3px}
.sw-skm-mobbar{display:flex;flex-direction:column;flex-shrink:0;gap:8px;padding:10px 12px;border-radius:10px;border:1px solid var(--sw-hairline,rgba(15,23,42,.08));background:var(--sw-modal-card,var(--sw-card,#ffffff));box-sizing:border-box}
.sw-skm-mobbar-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.sw-skm-mobbar-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-skm-mob-delconfirm{display:flex;flex-direction:column;gap:8px;padding:8px 10px;border-radius:8px;background:rgba(220,38,38,.07);border:1px solid rgba(220,38,38,.20)}
.sw-skm-mob-delconfirm-txt{font-size:12.5px;line-height:1.45;color:#b91c1c;word-break:break-word}
.sw-skm-mob-delconfirm-acts{display:flex;align-items:center;justify-content:flex-end;gap:6px}
@media (max-width:768px){
  .sw-sheet.sw-skm-sheet{width:100vw;max-width:100vw;height:94vh;max-height:96vh;border-radius:10px 10px 0 0}
  .sw-sheet.sw-skm-sheet.sw-skm-split{width:100vw;max-width:100vw;height:100dvh;max-height:100dvh;border-radius:0;border:none}
  .sw-sheet.sw-skm-sheet.sw-skm-split>.sw-sheet-b{padding:0}
  .sw-sheet.sw-skm-sheet.sw-split-sheet .sw-nlm-left{flex:1 1 auto;width:100%;min-width:0}
  .sw-skm-detail-scroll{padding:12px 12px calc(28px + env(safe-area-inset-bottom, 0px))}
  .sw-skm-actions{margin-left:0;width:100%}
  .sw-skm-card-row{flex-wrap:wrap;padding:10px}
  .sw-skm-acts{width:100%;justify-content:flex-start;padding-left:25px}
  .sw-skm-files{padding-left:14px}
}
.sw-node-cover.is-standalone{margin-bottom:6px;border:none;background:transparent}
.sw-node-cover.is-standalone:hover{background:var(--sw-soft)}
.sw-node-cover.is-standalone.on{background:#eff6ff;box-shadow:inset 2px 0 0 var(--sw-accent)}
.sw-node-cover .sw-nt{font-size:14.5px;font-weight:600;color:#0f172a}
.sw-node .sw-node-more.sw-cover-more-spacer{visibility:hidden;pointer-events:none;opacity:0;background:transparent}
.sw-covpanel-src{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:11.5px;line-height:1.45;font-weight:500;background:#f1f5f9;color:var(--sw-ink2,#475569);border:1px solid transparent;border-color:transparent;white-space:nowrap}
.sw-covpanel-src.is-project{background:#eff6ff;color:#1d4ed8;border-color:transparent}
.sw-covpanel-src.is-library{background:#f0fdf4;color:#15803d;border-color:transparent}
.sw-covpanel-name{font-size:12.5px;color:var(--sw-mut);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.sw-covpanel-presetgrp{display:inline-flex;align-items:center;gap:4px;flex:none}
.sw-cov-seg{display:inline-flex;align-items:center;height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);box-sizing:border-box;border:1px solid transparent;border-color:transparent;border-radius:7px;padding:1px;background:rgba(15,23,42,.045);gap:2px;flex:none}
.sw-cov-seg>.sw-mini{display:inline-flex;align-items:center;justify-content:center;height:100%;min-height:0;box-sizing:border-box;border:none;background:transparent;color:var(--sw-mut);border-radius:5px;padding:0 8px;font-size:12.5px;line-height:1}
.sw-cov-seg>.sw-mini:hover:not(:disabled){color:var(--sw-ink);background:rgba(15,23,42,.04)}
.sw-cov-seg>.sw-mini.on{background:#fff;color:#0f172a;font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.08)}
.sw-covpanel .sw-panel-h-acts .sw-covpanel-sel{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);box-sizing:border-box;border:1px solid transparent;border-radius:7px;padding:0 8px 0 10px;font-size:12.5px;font-weight:500;line-height:1;max-width:220px;flex:none;width:auto;background:rgba(15,23,42,.045);color:var(--sw-ink)}
.sw-covpanel .sw-panel-h-acts .sw-covpanel-sel:hover:not(:disabled){background:rgba(15,23,42,.08)}
.sw-covpanel .sw-panel-h-acts .sw-covpanel-sel.is-open{background:rgba(15,23,42,.08);border-color:rgba(59,130,246,.35)}
.sw-covpanel .sw-panel-h-acts .sw-covpanel-sel:disabled{opacity:.48;cursor:not-allowed}
.sw-covpanel .sw-panel-h-acts .sw-covpanel-sel.is-staged{border-color:#60a5fa;background:#eff6ff;color:#1e3a8a}
.sw-covpanel .sw-panel-h-acts .sw-btn,.sw-covpanel .sw-panel-h-acts .sw-mini{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);box-sizing:border-box;border-radius:7px;line-height:1}
.sw-covpanel .sw-panel-h-acts .sw-cov-seg>.sw-mini{height:100%;min-height:0;border:none;border-radius:5px}
.sw-covpanel .sw-panel-h-acts .sw-panel-expand{width:var(--sw-subbar-h,28px);min-width:var(--sw-subbar-h,28px);padding:0}
@media (pointer:coarse){
  .sw-cov-seg,.sw-covpanel .sw-panel-h-acts .sw-covpanel-sel,.sw-covpanel .sw-panel-h-acts .sw-btn,.sw-covpanel .sw-panel-h-acts .sw-mini,
  .sw-covpanel .sw-panel-h-acts .sw-cov-seg,.sw-covpanel .sw-panel-h-acts .sw-uip-seg{height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px)}
  .sw-covpanel .sw-panel-h-acts .sw-panel-expand{width:var(--sw-bar-h,32px);min-width:var(--sw-bar-h,32px);height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px)}
  .sw-cov-seg>.sw-mini,.sw-covpanel .sw-panel-h-acts .sw-cov-seg>.sw-mini{height:100%;min-height:0}
}
.sw-covpanel-warnpill{display:inline-flex;align-items:center;gap:3px;height:20px;padding:0 7px;border-radius:999px;border:1px solid #fcd34d;background:#fffbeb;color:#92400e;font:inherit;font-size:11.5px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;flex:none;transition:background .15s,border-color .15s}
.sw-covpanel-warnpill:hover,.sw-covpanel-warnpill.on{background:#fef3c7;border-color:#f59e0b}
.sw-covpanel-warnpop{position:fixed;z-index:1260;width:min(380px,calc(100vw - 24px));max-height:min(320px,60vh);display:flex;flex-direction:column;border-radius:10px;border:1px solid #fcd34d;background:#fff;color:#0f172a;box-shadow:0 10px 28px rgba(15,23,42,.16);overflow:hidden}
.sw-covpanel-warnpop-h{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 11px;border-bottom:1px solid #fde68a;background:#fffbeb;color:#92400e;font-size:12px;font-weight:600}
.sw-covpanel-warnpop-x{border:none;background:transparent;color:inherit;font-size:16px;line-height:1;padding:0 2px;cursor:pointer;opacity:.75}
.sw-covpanel-warnpop-x:hover{opacity:1}
.sw-covpanel-warnpop-list{padding:8px 11px;overflow:auto;display:flex;flex-direction:column;gap:4px;font-size:12px;line-height:1.55;color:#78350f}
.sw-covpanel-warnpop-item{white-space:pre-wrap;word-break:break-word}
.sw-panel-b.sw-covpanel-body::before{display:none}
.sw-panel-b.sw-covpanel-body{display:flex;flex-direction:column;gap:0;padding:0;min-height:0;background:var(--sw-paper-stage,#ebeef3)}
.sw-covpanel-canvas{flex:1 1 auto;min-width:0;display:flex;flex-direction:column}
.sw-covpanel-canvas .sw-covdesk{background:transparent;border:none;border-radius:0;padding:20px 18px 28px;width:100%}
.sw-covpanel-body>.sw-covpanel-empty,.sw-covpanel-body>.sw-create-err{margin:16px}
.sw-covpanel-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:48px 20px;text-align:center;color:var(--sw-mut);border:1px dashed var(--sw-line);border-radius:10px;background:var(--sw-soft)}
.sw-covpanel-empty-t{font-size:14.5px;font-weight:600;color:var(--sw-ink)}
.sw-covpanel-empty-d{font-size:13px;max-width:360px;line-height:1.6}
.sw-vc-leaf-cover{margin-bottom:4px;border:1px solid var(--sw-line);background:var(--sw-soft);font-weight:600}
.sw-vc-leaf-cover .sw-vc-leaf-t{font-size:13.5px;font-weight:600}
.sw-vc-leaf-cover.on{border-color:#93c5fd;background:#eff6ff}
.sw-vc-cov-reader-b{padding:12px 14px 20px;background:var(--sw-paper-stage,#ebeef3)}
.sw-vc-covcmp{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;overflow:hidden}
.sw-vc-covcmp-pickers{display:inline-flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0}
.sw-vc-covcmp-pickers .sw-vc-sel{max-width:210px}
.sw-vc-covcmp-grid{flex:1 1 auto;min-height:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;padding:10px;overflow:hidden;background:var(--sw-paper-stage,#ebeef3)}
.sw-vc-covcmp-grid.is-compact{grid-template-columns:minmax(0,1fr);overflow:auto}
.sw-vc-covcmp-pane{min-width:0;min-height:0;display:flex;flex-direction:column;border:1px solid var(--sw-line);border-radius:8px;background:var(--sw-card,#fff);overflow:hidden}
.sw-vc-covcmp-pane-h{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--sw-line);background:var(--sw-card,#fff);flex:none;min-width:0}
.sw-vc-covcmp-name{font-size:13px;font-weight:600;color:var(--sw-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.sw-vc-covcmp-meta{margin-left:auto;font-size:11.5px;color:var(--sw-mut);white-space:nowrap;flex:none}
.sw-vc-covcmp-pane-b{flex:1 1 auto;min-height:0;overflow:auto;padding:10px 12px 18px;background:var(--sw-paper-stage,#ebeef3)}
.sw-script-ed{display:flex;flex-direction:column;gap:8px;min-width:0}
.sw-script-syncbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 10px;border-radius:8px;border:1px solid #93c5fd;background:#eff6ff;color:#1e40af;font-size:12.5px}
.sw-script-synctxt{font-weight:600}
.sw-script-sample{height:24px;max-width:190px;padding:0 6px;border:1px solid var(--sw-line);border-radius:6px;background:var(--sw-bg);color:var(--sw-ink);font-size:12px;font-weight:400}
.sw-script-code{width:100%;min-height:220px;box-sizing:border-box;padding:10px 12px;border:1px solid var(--sw-line,#cbd5e1);border-radius:8px;background:#f8fafc;color:var(--sw-ink,#0f172a);font-family:var(--sw-font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12.5px;line-height:1.6;resize:vertical;tab-size:2;white-space:pre;overflow:auto;scrollbar-width:thin;scrollbar-color:rgba(15,23,42,.16) transparent}
.sw-script-code::-webkit-scrollbar{width:6px;height:6px}
.sw-script-code::-webkit-scrollbar-track{background:transparent}
.sw-script-code::-webkit-scrollbar-thumb{background:rgba(15,23,42,.16);border-radius:999px}
.sw-script-code::-webkit-scrollbar-thumb:hover{background:rgba(15,23,42,.28)}
.sw-script-code:focus{outline:none;background:#ffffff;border-color:var(--sw-accent,#2563eb);box-shadow:0 0 0 2px rgba(37,99,235,.12)}
.sw-script-result{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:8px;border:1px solid var(--sw-line);background:#f8fafc}
.sw-script-result.is-ok{border-color:#a7f3d0;background:#f0fdf4}
.sw-script-result.is-err{border-color:#fecaca;background:#fef2f2}
.sw-script-reshead{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sw-script-resbadge{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600}
.sw-script-resbadge.is-ok{background:#dcfce7;color:#166534}
.sw-script-resbadge.is-err{background:#fee2e2;color:#991b1b}
.sw-script-resmeta{font-size:12px;color:var(--sw-ink2,#475569)}
.sw-script-reserrmsg{font-size:12.5px;color:#991b1b;line-height:1.5;white-space:pre-wrap;word-break:break-word}
.sw-script-subh{font-size:12px;font-weight:600;color:#334155;margin-bottom:4px}
.sw-script-pre{margin:0;padding:8px 10px;border-radius:6px;border:1px solid #e2e8f0;background:#fff;color:#0f172a;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.5;max-height:240px;overflow:auto;white-space:pre-wrap;word-break:break-word}
.sw-script-pre.is-log{max-height:120px;background:#f8fafc;color:#334155}
.sw-script-prods{display:flex;flex-direction:column;gap:4px}
.sw-script-prodrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
:root,.sw-root{--sw-split-canvas:var(--sw-canvas,#f1f5f9);--sw-split-side:#ffffff;--sw-split-bar:#ffffff;--sw-split-body:#ffffff;--sw-split-menu:#ffffff;--sw-split-pill-bg:rgba(255,255,255,.90);--sw-split-shadow:var(--sw-pane-shadow,0 2px 8px rgba(15,23,42,.06))}

/* ==== 15. 全站悬浮岛分栏底座（.sw-split-*）与原子小组件库（.sw-uip-*） ==== */
.sw-sheet.sw-split-sheet{background:var(--sw-split-canvas);border-color:var(--sw-hairline)}
.sw-sheet.sw-split-sheet>.sw-sheet-b{padding:8px;display:flex;flex-direction:column;flex:1 1 auto;min-width:0;width:100%;min-height:0;overflow:hidden;background:transparent;box-sizing:border-box}
.sw-sheet.sw-split-sheet .sw-nlm{background:transparent;gap:8px;min-width:0;width:100%;max-width:100%;box-sizing:border-box}
.sw-sheet.sw-split-sheet .sw-nlm-body{gap:8px;background:transparent;min-width:0;width:100%;max-width:100%;min-height:0;box-sizing:border-box}
.sw-sheet.sw-split-sheet .sw-nlm-left{border-radius:var(--sw-card-rad,12px);background:var(--sw-split-side);border:1px solid var(--sw-hairline);box-shadow:var(--sw-split-shadow);overflow:hidden}
.sw-split-side-h{display:flex;align-items:center;justify-content:space-between;gap:6px;height:44px;min-height:44px;padding:0 10px;border-bottom:1px solid var(--sw-hairline,var(--sw-line,#e5e7eb));background:transparent;flex:none;box-sizing:border-box}
.sw-split-side-hl{display:inline-flex;align-items:center;gap:6px;min-width:0;flex:1 1 auto}
.sw-split-side-t{font-size:14px;font-weight:700;color:var(--sw-ink,#0f172a);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-split-side-cnt{display:inline-flex;align-items:center;justify-content:center;height:20px;min-width:20px;padding:0 6px;border-radius:999px;background:rgba(15,23,42,.06);color:var(--sw-mut,#64748b);font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;flex:none;box-sizing:border-box}
.sw-split-side-acts{display:inline-flex;align-items:center;gap:5px;flex:none}
.sw-split-side-acts>.sw-btn,.sw-split-side-acts>.sw-mini,.sw-split-side-acts>.sw-split-more-wrap>.sw-btn,.sw-split-side-acts>.sw-split-more-wrap>.sw-mini{height:28px;min-height:28px;padding:0 8px;font-size:12px;line-height:1;border-radius:7px;box-sizing:border-box;white-space:nowrap}
.sw-sheet.sw-split-sheet .sw-nlm-edit{display:flex;flex-direction:column;min-width:0;max-width:100%;min-height:0;background:transparent;border:none;gap:8px;overflow:visible}
.sw-split-main-h{position:relative;z-index:6;min-width:0;max-width:100%;min-height:44px;padding:7px 14px;border-radius:var(--sw-card-rad,12px);background:var(--sw-split-bar);border:1px solid var(--sw-hairline);box-shadow:var(--sw-split-shadow);display:flex;align-items:center;gap:10px;flex:none;box-sizing:border-box;overflow:visible}
.sw-split-main-h.is-empty{justify-content:flex-end}
.sw-split-main-h.is-empty .sw-split-winsep{display:none}
.sw-split-main-hl{display:flex;flex-direction:column;gap:3px;flex:1 1 200px;min-width:0}
.sw-split-main-hr{display:inline-flex;align-items:center;gap:6px;flex:none;margin-left:auto;flex-wrap:wrap;justify-content:flex-end}
.sw-split-main-hr>.sw-btn,.sw-split-main-hr>.sw-mini,.sw-split-main-hr>a.sw-btn{height:28px;min-height:28px;padding:0 10px;font-size:12.5px;line-height:1;border-radius:7px;box-sizing:border-box;white-space:nowrap}
.sw-split-main-hr .sw-btn:not(.sw-split-more-item):not(.sw-deliv-expitem),.sw-split-main-hr .sw-mini:not(.sw-split-more-item):not(.sw-deliv-expitem),
.sw-split-main-hr .sw-uip-btn,.sw-split-main-hr .sw-uip-seg{height:28px;min-height:28px;box-sizing:border-box}
.sw-split-body-island{position:relative;flex:1 1 auto;min-width:0;max-width:100%;min-height:0;border-radius:var(--sw-card-rad,12px);background:var(--sw-split-body);border:1px solid var(--sw-hairline);box-shadow:var(--sw-split-shadow);display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box}
.sw-sheet.sw-split-sheet .sw-orig-ltop,.sw-sheet.sw-split-sheet .sw-kb-ltop,.sw-sheet.sw-split-sheet .sw-edwork{background:transparent}
.sw-sheet.sw-split-sheet .sw-nlm-azsec-h{background:var(--sw-split-side);border-bottom-color:var(--sw-hairline)}
.sw-split-winctls{display:inline-flex;align-items:center;gap:4px;flex:none;margin-left:2px}
.sw-split-winsep{width:1px;height:16px;background:var(--sw-hairline,var(--sw-line,#e2e8f0));margin:0 4px;flex:none}
.sw-split-winctls>.sw-x,.sw-split-winctls>.sw-imp-fsbtn,.sw-split-winctls .sw-info-help-btn{width:28px;height:28px;min-width:28px;min-height:28px;padding:0;border-radius:7px;flex:none}
.sw-split-more-wrap{position:relative;display:inline-flex;align-items:center;flex:none}
.sw-mini.sw-split-more-btn{height:28px;min-height:28px;min-width:28px;padding:0 8px;border-radius:7px;font-size:14px;font-weight:700;letter-spacing:1px;line-height:1;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box}
.sw-mini.sw-split-more-btn.on{background:var(--sw-btn-on-bg,#eff6ff);border-color:var(--sw-btn-on-bd,#93c5fd);color:var(--sw-btn-on-fg,#1d4ed8)}
.sw-split-more-menu{position:absolute;top:calc(100% + 6px);right:0;z-index:65;min-width:176px;max-width:min(280px,86vw);padding:5px;border-radius:10px;background:var(--sw-split-menu);border:1px solid var(--sw-modal-bd,var(--sw-line,#cbd5e1));box-shadow:0 12px 28px rgba(15,23,42,.18);display:flex;flex-direction:column;gap:2px;box-sizing:border-box;font-family:var(--sw-font-sans)}
.sw-split-more-menu button{font-family:inherit}
.sw-split-more-menu.is-portal{position:fixed;right:auto;z-index:1200}
.sw-split-more-menu.is-rich-menu{min-width:256px;max-width:min(328px,88vw);padding:6px;gap:2px}
.sw-split-more-grp{font-size:11px;font-weight:600;line-height:1.3;letter-spacing:.02em;color:var(--sw-mut,#64748b);padding:4px 10px 2px;user-select:none}
.sw-split-more-item{display:flex;align-items:center;gap:7px;width:100%;min-height:32px;padding:0 10px;border:none;border-radius:7px;background:transparent;color:var(--sw-ink,#1e293b);font:inherit;font-size:12.5px;font-weight:500;text-align:left;cursor:pointer;white-space:nowrap;box-sizing:border-box;transition:background-color .12s,color .12s}
.sw-split-more-item:hover:not(:disabled){background:rgba(15,23,42,.055);color:var(--sw-ink,#0f172a)}
.sw-split-more-item:disabled{opacity:.45;cursor:not-allowed}
.sw-split-more-item.is-rich{flex-direction:column;align-items:flex-start;justify-content:center;gap:2px;min-height:0;padding:7px 10px;border-radius:8px;white-space:normal}
.sw-split-more-item.is-rich.has-icon{flex-direction:row;align-items:center;justify-content:flex-start;gap:10px}
.sw-split-more-ico{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;min-width:26px;border-radius:7px;background:rgba(15,23,42,.05);color:var(--sw-ink2,#475569);flex:none;transition:background-color .12s,color .12s}
.sw-split-more-ico.is-compact{width:20px;height:20px;min-width:20px;border-radius:5px}
.sw-split-more-item:hover:not(:disabled) .sw-split-more-ico{background:rgba(37,99,235,.10);color:var(--sw-accent,#2563eb)}
.sw-split-more-txt{display:flex;flex-direction:column;align-items:flex-start;gap:2px;min-width:0;flex:1 1 auto}
.sw-split-more-item-t{font-size:13px;font-weight:600;line-height:1.35;color:var(--sw-ink,#0f172a);max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-split-more-item-sub{font-size:11.5px;font-weight:400;line-height:1.35;color:var(--sw-mut,#64748b);max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-split-more-item.danger{color:#dc2626}
.sw-split-more-item.danger:hover:not(:disabled){background:rgba(220,38,38,.09);color:#b91c1c}
.sw-split-more-sep{height:1px;margin:4px 6px;background:var(--sw-hairline,var(--sw-line,#e2e8f0))}
.sw-split-more-confirm{display:flex;flex-direction:column;gap:6px;padding:6px 8px;border-radius:7px;background:rgba(220,38,38,.06)}
.sw-split-more-confirm-t{font-size:12px;font-weight:600;color:#b91c1c;line-height:1.4;white-space:normal}
.sw-split-more-confirm-acts{display:flex;align-items:center;justify-content:flex-end;gap:6px}
.sw-split-search{position:relative;display:flex;align-items:center;width:100%;height:32px;border:1px solid var(--sw-line,#d5dce6);border-radius:8px;background:var(--sw-card,#ffffff);padding:0 6px 0 9px;gap:5px;box-sizing:border-box;transition:border-color .14s,background-color .14s,box-shadow .14s}
.sw-split-search:hover{border-color:#b8c4d4}
.sw-split-search:focus-within{border-color:var(--sw-accent,#2563eb);box-shadow:0 0 0 3px rgba(37,99,235,.12)}
.sw-split-search-ico{width:14px;height:14px;flex:none;color:var(--sw-mut,#64748b);pointer-events:none;transition:color .14s}
.sw-split-search:focus-within .sw-split-search-ico{color:var(--sw-accent,#2563eb)}
.sw-split-search input.sw-split-search-in{flex:1 1 auto;min-width:0;width:100%;height:100%;padding:0;margin:0;border:none;border-radius:0;background:transparent;outline:none;box-shadow:none;font:inherit;font-size:12.5px;color:var(--sw-ink,#0f172a)}
.sw-split-search input.sw-split-search-in::placeholder{color:var(--sw-mut,#64748b);opacity:.78}
.sw-split-search-clr{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;padding:0;border:none;border-radius:999px;background:rgba(15,23,42,.08);color:var(--sw-ink2,#475569);font-size:13px;line-height:1;cursor:pointer;flex:none;transition:background-color .12s,color .12s}
.sw-split-search-clr:hover{background:rgba(15,23,42,.16);color:var(--sw-ink,#0f172a)}
.sw-split-search-right{display:inline-flex;align-items:center;gap:4px;flex:none}
.sw-split-search-right>.sw-nlm-promptpill{height:22px;padding:0 7px;border-radius:6px;font-size:12px}
.sw-canvas-floatpill{position:absolute;right:16px;bottom:16px;z-index:12;display:inline-flex;align-items:center;gap:2px;padding:3px 6px;border-radius:999px;background:var(--sw-split-pill-bg);border:1px solid var(--sw-modal-bd,var(--sw-line));box-shadow:0 6px 20px rgba(0,0,0,.18);backdrop-filter:blur(8px);opacity:.48;transition:opacity .16s ease,box-shadow .16s ease}
.sw-canvas-floatpill:hover,.sw-canvas-floatpill:focus-within{opacity:1}
.sw-canvas-floatpill .sw-ap-zoom{background:transparent;border:none;box-shadow:none;height:26px;padding:0}
.sw-split-row-hoveracts{display:inline-flex;align-items:center;gap:3px;flex:none;opacity:0;pointer-events:none;transition:opacity .14s ease}
.sw-split-row-hoveracts.is-open,.sw-home-catsec-hd:hover .sw-split-row-hoveracts,.sw-home-catsec-hd:focus-within .sw-split-row-hoveracts,
.sw-nlm-row:hover .sw-split-row-hoveracts,.sw-nlm-row:focus-within .sw-split-row-hoveracts,.sw-scned-row:hover .sw-split-row-hoveracts,
.sw-scned-row:focus-within .sw-split-row-hoveracts,.sw-covlib-row:hover .sw-split-row-hoveracts,.sw-covlib-row:focus-within .sw-split-row-hoveracts,
.sw-fmt-row:hover .sw-split-row-hoveracts,.sw-fmt-row:focus-within .sw-split-row-hoveracts,.sw-vc-vrow:hover .sw-split-row-hoveracts,
.sw-vc-vrow:focus-within .sw-split-row-hoveracts,.sw-rev-card:hover .sw-split-row-hoveracts,.sw-rev-card:focus-within .sw-split-row-hoveracts{opacity:1;pointer-events:auto}
.sw-orig-row>.sw-split-row-hoveracts{align-self:center}
.sw-split-row-morebtn{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;min-width:22px;min-height:22px;padding:0;border:none;border-radius:6px;background:transparent;color:var(--sw-mut,#64748b);font-size:13px;font-weight:700;letter-spacing:.5px;line-height:1;cursor:pointer;flex:none;box-sizing:border-box;transition:background-color .12s,color .12s}
.sw-split-row-morebtn:hover,.sw-split-row-morebtn.on{background:rgba(15,23,42,.08);color:var(--sw-ink,#0f172a)}
.sw-nlm-row:focus-visible,.sw-scned-row:focus-visible,.sw-covlib-row:focus-visible,.sw-fmt-row:focus-visible,.sw-vc-vrow:focus-visible,
.sw-rev-card:focus-visible{outline:2px solid var(--sw-accent,#2563eb);outline-offset:-2px}
.sw-sheet.sw-split-sheet .sw-nlm-lsearch{background:transparent;padding:8px 10px 4px;min-height:0;border-bottom:none}
.sw-sheet.sw-split-sheet .sw-nlm-lfilters{background:transparent;padding:4px 10px 8px;min-height:0;border-bottom:1px solid var(--sw-hairline,var(--sw-line));gap:5px}
.sw-sheet.sw-split-sheet .sw-nlm-lfilters:has(+.sw-nlm-tagcats){border-bottom:none;padding-bottom:4px}
.sw-sheet.sw-split-sheet .sw-nlm-tagcats{background:transparent;padding:4px 10px 8px;border-bottom-color:var(--sw-hairline,var(--sw-line))}
.sw-sheet.sw-split-sheet .sw-nlm-tagcats>.sw-uip-pills{width:100%}
.sw-sheet.sw-split-sheet .sw-nlm-fltbar{background:transparent;border-bottom-color:var(--sw-hairline,var(--sw-line))}
.sw-sheet.sw-split-sheet .sw-nlm-scroll{flex:1 1 auto;min-height:0;overflow:auto;background:transparent;display:flex;flex-direction:column}
.sw-sheet.sw-split-sheet .sw-nlm-canvas{background:transparent}
.sw-sheet.sw-split-sheet .sw-nlm-title-btn{padding:1px 6px;margin-left:-6px;font-size:14px;line-height:1.25}
.sw-sheet.sw-split-sheet .sw-nlm-sticky-path{font-size:11.5px;line-height:1.2}
.sw-sheet.sw-split-sheet .sw-scned{background:transparent;gap:8px}
.sw-sheet.sw-split-sheet .sw-scned-left{flex:0 0 392px;width:392px;min-width:280px;border-radius:var(--sw-card-rad,12px);background:var(--sw-split-side);border:1px solid var(--sw-hairline);box-shadow:var(--sw-split-shadow);overflow:hidden}
.sw-sheet.sw-split-sheet .sw-scned-ltop{height:auto;min-height:0;padding:8px 10px;gap:6px;background:transparent;border-bottom:1px solid var(--sw-hairline,var(--sw-line))}
.sw-sheet.sw-split-sheet .sw-scned-ltop>.sw-split-search{flex:1 1 0;min-width:0}
.sw-sheet.sw-split-sheet .sw-scned-tree{background:transparent}
.sw-sheet.sw-split-sheet .sw-scned-main{display:flex;flex-direction:column;min-width:0;min-height:0;background:transparent;border:none;gap:8px;overflow:visible}
.sw-sheet.sw-split-sheet .sw-scned-canvas{background:transparent}
.sw-sheet.sw-split-sheet .sw-scned-banners{background:transparent;border-bottom-color:var(--sw-hairline,var(--sw-line));padding:8px 14px}
.sw-sheet.sw-split-sheet .sw-scned-fmtsel{height:28px;min-height:28px;max-width:196px;padding:0 9px;font-size:12.5px;border-radius:7px;background:rgba(15,23,42,.055);border-color:transparent;color:var(--sw-ink,#15171c)}
.sw-sheet.sw-split-sheet .sw-scned-fmtsel:hover:not(:disabled){background:rgba(15,23,42,.10);color:var(--sw-ink,#0f172a)}
.sw-scned-sidehead{display:inline-flex;align-items:center;gap:5px;min-width:0;flex:1 1 auto}
.sw-scned-sidehead .sw-uisel-btn{max-width:196px;min-width:0;flex:0 1 auto}
@media (min-width:769px) and (max-width:960px){
  .sw-sheet.sw-split-sheet .sw-nlm-left.sw-scned-left{flex:0 0 320px;width:320px;max-height:none;border-bottom:1px solid var(--sw-hairline)}
}
@media (hover:none),(pointer:coarse){
  .sw-canvas-floatpill{opacity:1}
  .sw-split-row-hoveracts{opacity:1;pointer-events:auto}
  .sw-dlg-todo-add,.sw-dlg-star,.sw-dlg-cat-add{opacity:1;pointer-events:auto}
}
@media (hover:none),(pointer:coarse),(max-width:768px){
  .sw-canvas-floatpill{opacity:1}
  .sw-split-row-hoveracts{opacity:1;pointer-events:auto}
}
.sw-skm-mobbar-acts .sw-split-row-hoveracts,.sw-rev-mobacts .sw-split-row-hoveracts,
.sw-sheet.is-mob-detail .sw-kb-det-acts .sw-split-row-hoveracts,.sw-sheet.is-mob-detail .sw-orig-det-acts .sw-split-row-hoveracts{opacity:1;pointer-events:auto}
.sw-uip-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;border:1px solid transparent;border-radius:7px;font:inherit;font-weight:500;line-height:1;white-space:nowrap;flex:none;cursor:pointer;box-sizing:border-box;text-decoration:none;transition:background-color .14s ease,border-color .14s ease,color .14s ease}
.sw-uip-btn.is-sm{height:28px;min-height:28px;padding:0 9px;font-size:12.5px}
.sw-uip-btn.is-md{height:32px;min-height:32px;padding:0 12px;font-size:13px}
.sw-uip-btn:focus-visible{outline:2px solid var(--sw-accent,#2563eb);outline-offset:1px}
.sw-uip-btn:disabled{opacity:.48;cursor:not-allowed}
.sw-uip-btn.is-soft{background:rgba(15,23,42,.055);border-color:transparent;color:var(--sw-ink,#15171c)}
.sw-uip-btn.is-soft:hover:not(:disabled){background:rgba(15,23,42,.10);color:var(--sw-ink,#0f172a)}
.sw-uip-btn.is-soft.on{background:rgba(37,99,235,.11);border-color:transparent;color:#1d4ed8;font-weight:600}
.sw-uip-btn.is-primary{background:var(--sw-pri-bg,#2563eb);border-color:transparent;color:#ffffff;font-weight:600}
.sw-uip-btn.is-primary:hover:not(:disabled){background:var(--sw-pri-hov,#1d4ed8);color:#ffffff}
.sw-uip-btn.is-danger{background:rgba(220,38,38,.08);border-color:transparent;color:#dc2626}
.sw-uip-btn.is-danger:hover:not(:disabled){background:rgba(220,38,38,.15);color:#b91c1c}
.sw-uip-btn.is-danger.on{background:var(--sw-danger-bg,#dc2626);color:#ffffff;font-weight:600}
.sw-uip-btn.is-ghost{background:transparent;border-color:transparent;color:var(--sw-mut,#6b7280)}
.sw-uip-btn.is-ghost:hover:not(:disabled){background:rgba(15,23,42,.06);color:var(--sw-ink,#0f172a)}
.sw-uip-btn.is-ghost.on{background:rgba(37,99,235,.10);color:#1d4ed8;font-weight:600}
.sw-uip-seg{display:inline-flex;align-items:center;gap:2px;padding:2px;border:1px solid transparent;border-radius:8px;background:rgba(15,23,42,.055);box-sizing:border-box;flex:none}
.sw-uip-seg.is-sm{height:28px;min-height:28px}
.sw-uip-seg.is-md{height:32px;min-height:32px}
.sw-uip-seg.is-block{display:flex;width:100%}
.sw-uip-seg.is-block>.sw-uip-seg-btn{flex:1 1 0;min-width:0}
.sw-uip-seg-btn{display:inline-flex;align-items:center;justify-content:center;height:100%;padding:0 10px;border:none;border-radius:6px;background:transparent;color:var(--sw-mut,#6b7280);font:inherit;font-size:12.5px;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer;box-sizing:border-box;transition:background-color .14s ease,color .14s ease,box-shadow .14s ease}
.sw-uip-seg.is-sm>.sw-uip-seg-btn{padding:0 9px;font-size:12px}
.sw-uip-seg-btn:hover:not(:disabled):not(.on){color:var(--sw-ink,#0f172a);background:rgba(15,23,42,.045)}
.sw-uip-seg-btn.on{background:#ffffff;color:var(--sw-ink,#0f172a);font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.08)}
.sw-uip-seg-btn:disabled{opacity:.45;cursor:not-allowed}
.sw-uip-seg-btn:focus-visible{outline:2px solid var(--sw-accent,#2563eb);outline-offset:-1px}
.sw-uip-pills{display:flex;align-items:center;gap:5px;flex-wrap:wrap;min-width:0}
.sw-uip-pills-hs{width:100%;flex:none;--sw-hscroll-bg:var(--sw-split-side,var(--sw-card,#ffffff))}
.sw-uip-pills-in{gap:5px;padding:1px 0}
.sw-uip-pill{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:25px;padding:0 9px;border:1px solid transparent;border-radius:999px;background:rgba(15,23,42,.05);color:var(--sw-ink,#334155);font:inherit;font-size:12px;font-weight:500;line-height:1;white-space:nowrap;flex:none;box-sizing:border-box;cursor:pointer;transition:background-color .12s ease,color .12s ease}
.sw-uip-pill:hover:not(.on){background:rgba(15,23,42,.09);color:var(--sw-ink,#0f172a)}
.sw-uip-pill.is-muted:not(.on){color:var(--sw-mut,#6b7280)}
.sw-uip-pill.on{background:#2563eb;border-color:transparent;color:#ffffff;font-weight:600}
.sw-uip-pill.on:hover{background:#1d4ed8;color:#ffffff}
.sw-uip-pill:focus-visible,.sw-uip-badge.is-clickable:focus-visible{outline:2px solid var(--sw-accent,#2563eb);outline-offset:1px}
.sw-uip-pill-lbl{max-width:var(--sw-pill-text-cap,6em);overflow:hidden;text-overflow:clip;white-space:nowrap}
.sw-uip-pill-cnt{flex:none;font-size:12px;color:var(--sw-mut,#6b7280);font-variant-numeric:tabular-nums}
.sw-uip-pill.on .sw-uip-pill-cnt{color:rgba(255,255,255,.88);font-weight:600}
.sw-kb-ltags>.sw-uip-pills{display:contents}
.sw-kb-ltags .sw-uip-pill.is-proj.on{background:rgba(22,163,74,.14);color:#166534}
.sw-kb-ltags .sw-uip-pill.is-proj.on:hover{background:rgba(22,163,74,.20);color:#14532d}
.sw-kb-ltags .sw-uip-pill.is-proj.on .sw-uip-pill-cnt{color:#15803d}
.sw-uip-badge{display:inline-flex;align-items:center;justify-content:center;gap:3px;border:1px solid transparent;border-radius:999px;font-weight:600;line-height:1;white-space:nowrap;flex:none;box-sizing:border-box}
.sw-uip-badge.is-xs{height:20px;padding:0 7px;font-size:12px;font-weight:500}
.sw-uip-badge.is-sm{height:22px;padding:0 8px;font-size:12px;font-weight:600}
.sw-uip-badge.is-clickable{cursor:pointer;font-family:inherit;transition:background-color .14s ease,color .14s ease}
.sw-uip-badge.is-neutral{background:var(--sw-pill-neutral-bg,rgba(15,23,42,.055));border-color:transparent;color:var(--sw-pill-neutral-fg,var(--sw-ink2,#475569))}
.sw-uip-badge.is-neutral.is-clickable:hover{background:rgba(15,23,42,.11);color:var(--sw-ink,#0f172a)}
.sw-uip-badge.is-blue{background:var(--sw-pill-blue-bg,rgba(37,99,235,.10));border-color:transparent;color:var(--sw-pill-blue-fg,#1d4ed8)}
.sw-uip-badge.is-blue.is-clickable:hover{background:rgba(37,99,235,.17);color:#1e40af}
.sw-uip-badge.is-green{background:var(--sw-pill-green-bg,rgba(5,150,105,.10));border-color:transparent;color:var(--sw-pill-green-fg,#047857)}
.sw-uip-badge.is-green.is-clickable:hover{background:rgba(5,150,105,.18);color:#065f46}
.sw-uip-badge.is-amber{background:var(--sw-pill-amber-bg,rgba(217,119,6,.11));border-color:transparent;color:var(--sw-pill-amber-fg,#b45309)}
.sw-uip-badge.is-amber.is-clickable:hover{background:rgba(217,119,6,.20);color:#92400e}
.sw-uip-badge.is-red{background:var(--sw-pill-red-bg,rgba(220,38,38,.10));border-color:transparent;color:var(--sw-pill-red-fg,#b91c1c)}
.sw-uip-badge.is-red.is-clickable:hover{background:rgba(220,38,38,.18);color:#991b1b}
.sw-uip-badge.is-purple{background:var(--sw-pill-purple-bg,rgba(124,58,237,.10));border-color:transparent;color:var(--sw-pill-purple-fg,#6d28d9)}
.sw-uip-badge.is-purple.is-clickable:hover{background:rgba(124,58,237,.18);color:#5b21b6}
.sw-uip-badge>.sw-mq-wrap,.sw-nlm-tag>.sw-mq-wrap,.sw-nlm-belong>.sw-mq-wrap,.sw-dep-chip-t.sw-mq-wrap,.sw-scned-depitem-m>.sw-mq-wrap{flex:0 1 auto;min-width:0;text-overflow:clip}
.sw-uip-pill:active .sw-mq-wrap.is-overflow>.sw-mq-inner,.sw-uip-pill:active .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner,.sw-uip-badge:active .sw-mq-wrap.is-overflow>.sw-mq-inner,.sw-uip-badge:active .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner,.sw-nlm-tag:active .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner,.sw-nlm-belong:active .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner,.sw-dep-chip:active .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner,.sw-scned-depitem-m:active .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner{animation-play-state:paused}
@media (hover: hover) and (pointer: fine){
  .sw-uip-pill:hover .sw-mq-wrap.is-overflow>.sw-mq-inner,.sw-uip-pill:hover .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner,.sw-uip-badge:hover .sw-mq-wrap.is-overflow>.sw-mq-inner,.sw-uip-badge:hover .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner,.sw-nlm-tag:hover .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner,.sw-nlm-belong:hover .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner,.sw-dep-chip:hover .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner,.sw-scned-depitem-m:hover .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner{animation-play-state:paused}
}
.sw-uip-card{display:flex;flex-direction:column;flex-shrink:0;border-radius:10px;border:1px solid var(--sw-hairline,rgba(15,23,42,.08));background:var(--sw-modal-card,var(--sw-card,#ffffff));overflow:hidden;overflow:clip;box-sizing:border-box}
.sw-uip-card-h{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;border-bottom:1px solid var(--sw-hairline,rgba(15,23,42,.07));background:transparent;box-sizing:border-box}
.sw-uip-card-hl{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto}
.sw-uip-card-t{font-size:13.5px;font-weight:600;line-height:1.35;color:var(--sw-ink,#15171c)}
.sw-uip-card-sub{font-size:12px;line-height:1.45;color:var(--sw-mut,#6b7280)}
.sw-uip-card-hr{display:inline-flex;align-items:center;gap:6px;flex:none}
.sw-uip-card-b{padding:12px 14px;display:flex;flex-direction:column;gap:10px;box-sizing:border-box}
.sw-uip-chkrow{display:flex;align-items:flex-start;gap:8px;padding:6px 0;cursor:pointer;user-select:none;color:var(--sw-ink,#15171c);font-size:13px;line-height:1.45;box-sizing:border-box}
.sw-uip-chkrow.has-topdiv{margin-top:6px;padding-top:10px;border-top:1px solid var(--sw-hairline,rgba(15,23,42,.08))}
.sw-uip-chkrow.is-disabled{opacity:.55;cursor:not-allowed}
.sw-uip-chkrow-in{width:15px;height:15px;margin:2px 0 0;flex:none;accent-color:var(--sw-accent,#2563eb);cursor:inherit}
.sw-uip-chkrow-txt{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto}
.sw-uip-chkrow-lbl{font-size:13px;font-weight:500;color:var(--sw-ink,#15171c)}
.sw-uip-chkrow-desc{font-size:12px;line-height:1.5;color:var(--sw-mut,#6b7280)}
.sw-uip-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:36px 20px;text-align:center;color:var(--sw-mut,#6b7280);box-sizing:border-box}
.sw-uip-empty.is-compact{padding:24px 14px;gap:5px}
.sw-uip-empty-t{font-size:13.5px;font-weight:500;line-height:1.6;color:var(--sw-mut,#6b7280)}
.sw-uip-empty-d{font-size:12.5px;line-height:1.6;color:var(--sw-mut,#6b7280);max-width:360px}
.sw-uip-empty-act{margin-top:6px;display:inline-flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap}
.sw-sheet.sw-split-sheet .sw-covlib{background:transparent;gap:8px;flex:1 1 auto;min-width:0;width:100%;max-width:100%;min-height:0;box-sizing:border-box}
.sw-sheet.sw-split-sheet .sw-covlib-left{flex:0 0 272px;width:272px;min-width:244px;border-radius:var(--sw-card-rad,12px);background:var(--sw-split-side);border:1px solid var(--sw-hairline);box-shadow:var(--sw-split-shadow);overflow:hidden}
.sw-sheet.sw-split-sheet .sw-covlib-left.is-in-drawer{flex:1 1 auto;width:100%;height:100%;min-width:0;min-height:0;max-height:none;border:none;border-radius:0;box-shadow:none;background:transparent;overflow:hidden}
.sw-sheet.sw-split-sheet .sw-covlib-left.is-in-drawer .sw-covlib-drawerhd{min-height:44px;background:transparent;border-bottom:1px solid var(--sw-hairline,var(--sw-line));flex:none;box-sizing:border-box}
.sw-sheet.sw-split-sheet .sw-covlib-left.is-in-drawer .sw-nlm-listwrap{flex:1 1 auto;min-height:0}
.sw-sheet.sw-split-sheet .sw-covlib-ltop{padding:8px 10px;border-bottom:1px solid var(--sw-hairline,var(--sw-line));background:transparent;flex:none}
.sw-sheet.sw-split-sheet .sw-covlib-list{padding:6px 8px;gap:3px;background:transparent}
.sw-sheet.sw-split-sheet .sw-covlib-row{flex-direction:row;align-items:center;gap:6px;padding:8px 8px 8px 10px}
.sw-sheet.sw-split-sheet .sw-covlib-main{background:transparent;border:none;overflow:visible}
.sw-sheet.sw-split-sheet .sw-covlib-subbar{height:40px;min-height:40px;padding:0 12px;background:transparent;border-bottom:1px solid var(--sw-hairline,var(--sw-line));--sw-hscroll-bg:var(--sw-split-body,#ffffff)}
.sw-sheet.sw-split-sheet .sw-covlib-canvas{padding:16px 20px 56px}
.sw-sheet.sw-split-sheet .sw-covlib-canvas:not(.is-overlay):not(.is-empty){background:var(--sw-paper-stage,#ebeef3)}
.sw-sheet.sw-split-sheet .sw-covlib-canvas.is-overlay,.sw-sheet.sw-split-sheet .sw-covlib-canvas.is-empty{background:transparent}
.sw-sheet.sw-split-sheet .sw-covlib-main-hl{flex-direction:row;align-items:center;gap:8px;min-width:0}
.sw-covlib-title-btn{display:inline-flex;align-items:center;max-width:100%;padding:2px 6px;margin-left:-6px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--sw-ink,#0f172a);font:inherit;font-size:14px;font-weight:700;line-height:1.25;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left;min-width:0}
.sw-covlib-title-btn:hover{background:rgba(15,23,42,.055)}
.sw-covlib-title-txt{font-size:14px;font-weight:700;color:var(--sw-ink,#0f172a);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.sw-covlib-title-in{width:min(280px,100%);height:28px;padding:0 8px;font-size:13.5px;font-weight:600;box-sizing:border-box}
.sw-covlib-pillsep{width:1px;height:16px;background:var(--sw-hairline,var(--sw-line,#cbd5e1));margin:0 4px;flex:none}
.sw-canvas-floatpill .sw-uip-seg{height:24px;min-height:24px;padding:1px;background:rgba(15,23,42,.06)}
.sw-canvas-floatpill .sw-uip-seg-btn{padding:0 8px;font-size:12px}
.sw-covlib-body-split{display:flex;flex-direction:row;flex:1 1 auto;min-height:0;min-width:0;width:100%;max-width:100%;overflow:hidden}
.sw-covlib-body-split>.sw-covlib-col{flex:1 1 0;min-width:0;overflow:hidden}
.sw-sheet.sw-split-sheet .sw-deliv-drawer:not(.is-overlay){width:clamp(280px,32%,360px);max-width:45%;min-width:240px;flex:0 0 auto;border-left:1px solid var(--sw-hairline,var(--sw-line));background:var(--sw-split-body)}
.sw-sheet.sw-split-sheet .sw-deliv-drawer:not(.is-overlay)>.sw-asm-head{height:40px;min-height:40px;min-width:0;border-bottom:1px solid var(--sw-hairline,var(--sw-line));background:transparent}
.sw-sheet.sw-split-sheet .sw-deliv-drawer:not(.is-overlay) .sw-asm-list{border:none;background:transparent;border-radius:0}
.sw-sheet.sw-split-sheet .sw-deliv-drawer:not(.is-overlay) .sw-asm-row{background:transparent;border-bottom:1px solid var(--sw-hairline);padding:8px 6px}
.sw-sheet.sw-split-sheet .sw-deliv-drawer:not(.is-overlay) .sw-asm-row:last-child{border-bottom:none}
.sw-sheet.sw-split-sheet .sw-deliv-drawer:not(.is-overlay) .sw-asm-row:hover{background:rgba(15,23,42,.035)}
.sw-sheet.sw-split-sheet .sw-deliv-drawer:not(.is-overlay) .sw-asm-row.selected,.sw-sheet.sw-split-sheet .sw-deliv-drawer:not(.is-overlay) .sw-asm-row.hl{background:rgba(37,99,235,.07)}
.sw-asm-row:hover .sw-split-row-hoveracts,.sw-asm-row:focus-within .sw-split-row-hoveracts,.sw-ax-row:hover .sw-split-row-hoveracts,.sw-ax-row:focus-within .sw-split-row-hoveracts,.sw-deliv-drawer .sw-asm-acts .sw-split-row-hoveracts,.sw-deliv-tpl-row:hover .sw-split-row-hoveracts,.sw-deliv-tpl-row:focus-within .sw-split-row-hoveracts{opacity:1;pointer-events:auto}
.sw-deliv-drawer .sw-asm-acts .sw-split-row-morebtn,.sw-deliv-tpl-row .sw-split-row-morebtn{width:28px;height:28px;min-width:28px;min-height:28px;border-radius:7px}
.sw-deliv-ai-prompt{min-height:76px;height:auto;padding:8px 10px;line-height:1.5;resize:vertical}
.sw-deliv-dep-list{display:flex;flex-wrap:wrap;gap:6px;max-height:148px;overflow-y:auto;padding:8px 10px;border:1px solid var(--sw-hairline,var(--sw-line));border-radius:8px;background:var(--sw-modal-side,transparent)}
.sw-deliv-dep-chip{display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:999px;border:1px solid var(--sw-hairline,var(--sw-line));background:var(--sw-modal-card,transparent);color:var(--sw-ink);font-size:12px;cursor:pointer;user-select:none;transition:background-color .12s,border-color .12s,color .12s}
.sw-deliv-dep-chip.on{border-color:var(--sw-btn-on-bd,#2563eb);background:var(--sw-btn-on-bg,rgba(37,99,235,.10));color:var(--sw-btn-on-fg,var(--sw-ink));font-weight:500}
.sw-deliv-dep-chip input{margin:0}
.sw-sheet.sw-split-sheet .sw-fmt-wrap{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;min-width:0;background:transparent}
.sw-sheet.sw-split-sheet .sw-fmt-left{flex:0 0 248px;width:248px;min-width:216px;border-radius:var(--sw-card-rad,12px);background:var(--sw-split-side);border:1px solid var(--sw-hairline);box-shadow:var(--sw-split-shadow);overflow:hidden;border-right:1px solid var(--sw-hairline)}
.sw-sheet.sw-split-sheet .sw-fmt-ltop{padding:8px 10px;border-bottom:1px solid var(--sw-hairline,var(--sw-line));background:transparent;flex:none}
.sw-sheet.sw-split-sheet .sw-fmt-list{flex:1 1 auto;min-height:0;overflow-y:auto;padding:6px 8px;background:transparent}
.sw-sheet.sw-split-sheet .sw-fmt-row{display:flex;flex-direction:row;align-items:center;gap:6px;padding:8px 8px 8px 10px;margin-bottom:3px}
.sw-fmt-row-main{display:flex;flex-direction:column;gap:2px;flex:1 1 auto;min-width:0}
.sw-sheet.sw-split-sheet .sw-fmt-main-hl{flex-direction:row;align-items:center;gap:8px;min-width:0;overflow:hidden}
.sw-fmt-main-title{font-size:14px;font-weight:700;color:var(--sw-ink,#0f172a);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:220px;flex:0 1 auto}
.sw-fmt-main-anchors{display:flex;align-items:center;gap:3px;min-width:0;flex:1 1 auto;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;padding:0 2px}
.sw-fmt-main-anchors::-webkit-scrollbar{display:none}
.sw-fmt-anchor-btn{height:24px;padding:0 8px;border:none;border-radius:999px;background:transparent;color:var(--sw-mut,#64748b);font:inherit;font-size:12px;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer;flex:none;transition:background-color .12s,color .12s}
.sw-fmt-anchor-btn:hover{background:rgba(15,23,42,.06);color:var(--sw-ink,#0f172a)}
.sw-fmt-anchor-btn.is-ovr{color:var(--sw-ink,#0f172a)}
.sw-fmt-anchor-btn.on{background:rgba(37,99,235,.11);color:#1d4ed8;font-weight:600}
.sw-sheet.sw-split-sheet .sw-split-body-island.sw-fmt-dual-island{background:transparent;border:none;box-shadow:none;overflow:visible;padding:0}
.sw-sheet.sw-split-sheet .sw-fmt-body.sw-fmt-dual{display:grid;grid-template-columns:var(--sw-fmt-mid-w,minmax(420px,1.25fr)) 8px minmax(260px,1fr);gap:0;flex:1 1 auto;min-height:0;min-width:0;height:100%;background:transparent}
.sw-sheet.sw-split-sheet .sw-fmt-mid{display:flex;flex-direction:column;min-width:0;min-height:0;border-radius:var(--sw-card-rad,12px);background:var(--sw-split-body);border:1px solid var(--sw-hairline);box-shadow:var(--sw-split-shadow);overflow:hidden}
.sw-sheet.sw-split-sheet .sw-fmt-prev{position:relative;display:flex;flex-direction:column;min-width:0;min-height:0;border-radius:var(--sw-card-rad,12px);background:var(--sw-paper-stage,#ebeef3);border:1px solid var(--sw-hairline);box-shadow:var(--sw-split-shadow);overflow:hidden}
.sw-sheet.sw-split-sheet .sw-fmt-dragh::before{left:3px;width:2px;background:transparent;border-radius:999px}
.sw-sheet.sw-split-sheet .sw-fmt-dragh:hover::before,.sw-sheet.sw-split-sheet .sw-fmt-dragh.dragging::before{left:2px;width:4px;background:var(--sw-accent,#3b82f6)}
.sw-fmt-form-scroll{flex:1 1 auto;min-height:0;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:10px;background:transparent}
.sw-fmt-chk{display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--sw-ink,#334155);cursor:pointer;user-select:none}
.sw-fmt-swatchbtn{height:24px;padding:0 8px;border:1px solid var(--sw-hairline,var(--sw-line,#d1d5db));border-radius:6px;background:var(--sw-card,#ffffff);color:var(--sw-ink,#334155);font:inherit;font-size:12px;line-height:1;cursor:pointer;white-space:nowrap;transition:background-color .12s,border-color .12s,color .12s}
.sw-fmt-swatchbtn:hover{background:rgba(15,23,42,.05);border-color:var(--sw-line,#cbd5e1)}
.sw-fmt-swatchbtn.on{background:rgba(37,99,235,.10);border-color:rgba(37,99,235,.40);color:#1d4ed8;font-weight:600}
.sw-fmt-docxsum-t{font-weight:600;font-size:12.5px;color:var(--sw-ink,#0f172a)}
.sw-fmt-docxsum-s{font-size:12px;color:var(--sw-mut,#475569);line-height:1.5}
.sw-fmt-docxsum-lbl{font-size:12px;color:var(--sw-mut,#64748b)}
.sw-uisel-btn.sw-fmt-uisel{height:30px;min-height:30px;padding:0 6px 0 8px;font-size:12px;border-radius:6px}
.sw-fmt-caprow{display:grid;grid-template-columns:1fr 96px 30px 58px;gap:5px;align-items:center}
@media (min-width:769px) and (max-width:1180px){
  .sw-sheet.sw-split-sheet .sw-fmt-left{flex:0 0 212px;width:212px;min-width:192px}
  .sw-sheet.sw-split-sheet .sw-fmt-body.sw-fmt-dual{grid-template-columns:var(--sw-fmt-mid-w,minmax(360px,1.35fr)) 8px minmax(200px,0.85fr)}
}
.sw-vc-modal.sw-split-shell,.sw-rev-modal.sw-split-shell{background:var(--sw-split-canvas);border-color:var(--sw-hairline);padding:8px;gap:8px;box-sizing:border-box}
.sw-vc.sw-split-shell{background:transparent;gap:8px}
.sw-vc-modal.sw-split-shell .sw-vc-body,.sw-vc.sw-split-shell .sw-vc-body{gap:8px;background:transparent}
.sw-vc-modal.sw-split-shell .sw-vc-side,.sw-vc.sw-split-shell .sw-vc-side,.sw-vc-modal.sw-split-shell .sw-vc-mid,.sw-vc.sw-split-shell .sw-vc-mid{border-radius:var(--sw-card-rad,12px);background:var(--sw-split-side);border:1px solid var(--sw-hairline);box-shadow:var(--sw-split-shadow);overflow:hidden}
.sw-vc-modal.sw-split-shell .sw-vc-side-top,.sw-vc.sw-split-shell .sw-vc-side-top,.sw-vc-modal.sw-split-shell .sw-vc-hero,.sw-vc.sw-split-shell .sw-vc-hero,
.sw-vc-modal.sw-split-shell .sw-vc-mid-h,.sw-vc.sw-split-shell .sw-vc-mid-h,.sw-vc-modal.sw-split-shell .sw-vc-toolbar,.sw-vc.sw-split-shell .sw-vc-toolbar,
.sw-vc-modal.sw-split-shell .sw-vc-reader-pane,.sw-vc.sw-split-shell .sw-vc-reader-pane,.sw-vc-modal.sw-split-shell .sw-vc-reader-b:not(.sw-vc-cov-reader-b),
.sw-vc.sw-split-shell .sw-vc-reader-b:not(.sw-vc-cov-reader-b),.sw-vc-modal.sw-split-shell .sw-vc-merge,.sw-vc.sw-split-shell .sw-vc-merge{background:transparent;border-color:var(--sw-hairline)}
.sw-vc-modal.sw-split-shell .sw-vc-cov-reader-b,.sw-vc.sw-split-shell .sw-vc-cov-reader-b{background:var(--sw-paper-stage,#ebeef3);border-color:var(--sw-hairline)}
.sw-vc-modal.sw-split-shell .sw-vc-hero,.sw-vc.sw-split-shell .sw-vc-hero{height:44px;min-height:44px}
.sw-vc-rightcol{flex:1 1 0;min-width:0;min-height:0;display:flex;flex-direction:column;gap:8px;background:transparent;overflow:visible}
.sw-vc-main-hl,.sw-rev-main-hl{flex-direction:row;align-items:center;gap:8px;min-width:0;overflow:hidden}
.sw-vc-main-title,.sw-rev-main-title{font-size:14px;font-weight:700;color:var(--sw-ink,#0f172a);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.sw-vc-main-sub{font-size:12px;color:var(--sw-mut,#64748b);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:0 1 auto}
.sw-vc-vrow-acts{display:inline-flex;align-items:center;gap:4px;margin-left:auto;flex:none}
.sw-vc-merge-side{flex:0 0 320px;min-width:260px}
.sw-rev-modal.sw-split-shell .sw-rev-body{gap:8px;background:transparent}
.sw-rev-modal.sw-split-shell .sw-rev-left{border-radius:var(--sw-card-rad,12px);background:var(--sw-split-side);border:1px solid var(--sw-hairline);box-shadow:var(--sw-split-shadow);overflow:hidden}
.sw-rev-modal.sw-split-shell .sw-rev-right{background:transparent;border:none;gap:8px;overflow:visible}
.sw-rev-lround{padding:8px 10px 4px;display:flex;align-items:center;gap:6px;background:transparent;flex:none}
.sw-rev-lround>span{flex:1 1 auto;min-width:0}
.sw-rev-lround .sw-rev-round-btn{width:100%;max-width:none}
.sw-rev-modal.sw-split-shell .sw-rev-tabs{height:auto;min-height:0;padding:4px 10px 8px;background:transparent;border-bottom-color:var(--sw-hairline)}
.sw-rev-modal.sw-split-shell .sw-rev-dbody{padding:14px 18px 20px;background:transparent}
.sw-rev-card-tail{display:inline-flex;align-items:center;gap:4px;margin-left:auto;flex:none}
.sw-rev-card-top .sw-rev-st{margin-left:0}
.sw-skm-toolbar .sw-split-search.sw-skm-search{flex:1 1 200px;min-width:160px;width:auto}
.sw-split-search input.sw-skm-search-in,.sw-split-search input.sw-vc-search{height:100%;padding:0;border:none;background:transparent;box-shadow:none}
@media (max-width:768px),(max-width:960px) and (max-height:520px){.sw-vc-modal.sw-split-shell,.sw-rev-modal.sw-split-shell{padding:0;gap:0}.sw-scned-canvas>.sw-block:last-child{flex:none;min-height:auto}.sw-scned-canvas>.sw-block:last-child>.sw-block-b{flex:none;min-height:auto}.sw-scned-deplist{min-height:160px;max-height:45vh}}
/* 769–900px 折叠屏展开/竖屏平板：6 大悬浮岛分栏弹窗保持窄双栏不塌缩成正方形方块 */
@media (min-width:769px) and (max-width:900px){
  .sw-sheet.sw-split-sheet .sw-nlm-body{flex-direction:row}
  .sw-sheet.sw-split-sheet .sw-nlm-left,.sw-sheet.sw-split-sheet .sw-nlm-left.sw-scned-left,.sw-sheet.sw-skm-sheet.sw-split-sheet .sw-nlm-left{flex:0 0 248px;width:248px;min-width:220px;max-height:none;border:1px solid var(--sw-hairline)}
  .sw-sheet.sw-split-sheet .sw-nlm-left.sw-covlib-left,.sw-sheet.sw-split-sheet .sw-covlib-left{flex:0 0 228px;width:228px;min-width:200px;max-height:none;border:1px solid var(--sw-hairline)}
  .sw-sheet.sw-split-sheet .sw-nlm-left.sw-fmt-left,.sw-sheet.sw-split-sheet .sw-fmt-left{flex:0 0 192px;width:192px;min-width:176px;max-height:none;border:1px solid var(--sw-hairline)}
  .sw-sheet.sw-split-sheet .sw-fmt-body.sw-fmt-dual{grid-template-columns:var(--sw-fmt-mid-w,minmax(280px,1.25fr)) 8px minmax(180px,0.85fr)}
}
/* 触屏与小屏高频微按钮热区升级（防列表行误触，详情关闭钮维持 >=32px 舒适热区） */
@media (pointer:coarse),(max-width:768px){
  .sw-split-row-morebtn,.sw-asm-row .sw-split-row-morebtn,.sw-deliv-drawer .sw-asm-acts .sw-split-row-morebtn,.sw-deliv-tpl-row .sw-split-row-morebtn{width:34px;height:34px;min-width:34px;min-height:34px;font-size:15px}
  .sw-sheet.sw-nlm-sheet.is-mob-detail>.sw-sheet-h>.sw-x,.sw-sheet.sw-scned-sheet>.sw-sheet-h>.sw-x{width:32px;height:32px;min-width:32px;min-height:32px}
}
/* 横屏矮手机（<=960px 且 <=520px）：与 JS useCompactMobile(768) 单栏切页严格对齐 */
@media (max-width:960px) and (max-height:520px){
  .sw-sheetwrap.sw-mgr-fullwrap,.sw-sheetwrap.sw-mgr-fullwrap.is-maximized,.sw-sheetwrap.sw-mgr-fullwrap:has(>.sw-sheet.is-maximized),
  .sw-sheetwrap.sw-mgr-fullwrap.is-fullscreen,.sw-sheetwrap:has(.sw-sheet.wide),.sw-sheetwrap:has(.sw-sheet.cfg){padding:0}
  .sw-sheet.wide,.sw-sheet.cfg,.sw-sheet.sw-covlib-sheet,.sw-sheet.sw-scned-sheet,.sw-sheet.sw-nlm-sheet,.sw-sheet.sw-fmt-sheet,.sw-sheet.sw-skm-sheet,.sw-sheet.sw-skm-sheet.sw-skm-split{width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0;border:none}
  .sw-sheet.sw-skm-sheet.sw-skm-split>.sw-sheet-b{padding:0}
  .sw-sheet.sw-covlib-sheet>.sw-sheet-h{flex-wrap:nowrap;gap:6px;padding:calc(6px + env(safe-area-inset-top, 0px)) 10px 6px;min-height:42px;overflow:hidden;box-sizing:border-box}
  .sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-covlib-listtog{order:0;flex:none;padding:0 8px}
  .sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-hdr-titlewrap,.sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-sheet-t{order:1;flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-hdr-titlewrap>.sw-sheet-t{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px}
  .sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-grow{display:none}
  .sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-covlib-hacts{order:2;flex:none;gap:5px}
  .sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-svge-head{order:2}
  .sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-x{order:3;flex:none;width:32px;height:32px;min-width:32px;min-height:32px}
  .sw-sheet.sw-scned-sheet>.sw-sheet-h{flex-wrap:nowrap;align-items:center;gap:6px;padding:calc(5px + env(safe-area-inset-top, 0px)) 10px 5px;min-height:42px}
  .sw-sheet.sw-scned-sheet>.sw-sheet-h>.sw-grow{display:none}
  .sw-sheet.sw-scned-sheet.is-mob-detail>.sw-sheet-h>.sw-scned-mob-headl{order:0;display:inline-flex;align-items:center;gap:6px;flex:none}
  .sw-sheet.sw-scned-sheet.is-mob-detail>.sw-sheet-h>.sw-sheet-t,.sw-sheet.sw-scned-sheet.is-mob-detail>.sw-sheet-h>.sw-hdr-titlewrap{order:1;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;font-weight:600}
  .sw-sheet.sw-scned-sheet.is-mob-detail>.sw-sheet-h>.sw-scned-mob-detacts{order:2;display:inline-flex;align-items:center;gap:6px;flex:none}
  .sw-sheet.sw-scned-sheet.is-mob-detail>.sw-sheet-h>.sw-x{order:3;flex:none}
  .sw-sheet.sw-nlm-sheet.is-mob-detail>.sw-sheet-h{flex-wrap:nowrap;gap:8px;padding:calc(5px + env(safe-area-inset-top, 0px)) 10px 5px;min-height:42px}
  .sw-sheet.sw-nlm-sheet.is-mob-detail>.sw-sheet-h>.sw-mob-backbtn{order:0;flex:none}
  .sw-sheet.sw-nlm-sheet.is-mob-detail>.sw-sheet-h>.sw-sheet-t{order:1;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;font-weight:600}
  .sw-sheet.sw-nlm-sheet.is-mob-detail>.sw-sheet-h>.sw-nlm-mob-detacts{order:2;display:inline-flex;align-items:center;gap:6px;flex:none}
  .sw-sheet.sw-nlm-sheet.is-mob-detail>.sw-sheet-h>.sw-x{order:3;flex:none;width:32px;height:32px;min-width:32px;min-height:32px}
  .sw-nlm-body,.sw-covlib{flex-direction:column}
  .sw-mob-single>.sw-scned-left,.sw-mob-single>.sw-nlm-left,.sw-mob-single>.sw-covlib-left,.sw-mob-single>.sw-fmt-left{flex:1 1 auto;width:100%;height:100%;max-height:none;min-height:0;border-right:none !important;border-bottom:none}
  .sw-mob-single>.sw-scned-main,.sw-mob-single>.sw-nlm-edit,.sw-mob-single>.sw-covlib-main,.sw-mob-single>.sw-fmt-mid,.sw-mob-single>.sw-fmt-prev{flex:1 1 auto;width:100%;height:100%;max-height:none;min-height:0;border-right:none !important}
  .sw-fmt-body{display:flex !important;flex-direction:column !important;overflow:hidden}
  .sw-fmt-body.sw-mob-single>.sw-fmt-left,.sw-fmt-body.sw-mob-single>.sw-fmt-mid,.sw-fmt-body.sw-mob-single>.sw-fmt-prev{flex:1 1 auto;width:100%;height:100%;max-height:none;min-height:0;border-bottom:none}
  .sw-covlib.sw-mob-single .sw-covlib-subbar{flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch;scrollbar-width:none;gap:6px;padding:0 10px}
  .sw-covlib.sw-mob-single .sw-covlib-subbar.is-compact{height:36px;min-height:36px}
  .sw-covlib.sw-mob-single .sw-covlib-subbar-in{justify-content:flex-start;gap:6px}
  .sw-covlib.sw-mob-single .sw-covlib-subbar::-webkit-scrollbar{display:none}
  .sw-covlib.sw-mob-single .sw-covlib-subbar-l,.sw-covlib.sw-mob-single .sw-covlib-subbar-r{flex:none;flex-wrap:nowrap}
  .sw-split-row-hoveracts{opacity:1;pointer-events:auto}
}
`

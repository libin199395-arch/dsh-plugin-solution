/** 预览与修订样式：导入方案页、全项目检索、合稿全文预览、意见修订中心、块级编辑器（严格保持原声明顺序） */
export const PREVIEW_CSS = `
/* ---- 共用弹层徽标与底栏（内容版本回滚等复用） ---- */
.sw-imp-badge{font-size:11.5px;padding:0 6px;border-radius:999px;white-space:nowrap}
.sw-imp-changed{background:#fef2f2;color:#b91c1c}
.sw-imp-applybar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 14px;border-top:1px solid var(--sw-line);background:var(--sw-card);flex:none}
/* v0.32.0 内容版本弹窗（内部仍是整页 VersionsPage，只是套一层弹窗壳） */
.sw-vc-modal{width:min(1480px,94vw);height:min(900px,90vh);background:var(--sw-card);color:var(--sw-ink);font-family:var(--sw-font-sans);border:1px solid rgba(255,255,255,.6);border-radius:14px;box-shadow:0 30px 80px rgba(15,23,42,.35),0 2px 8px rgba(15,23,42,.15);overflow:hidden;display:flex;flex-direction:column}
.sw-vc-modal button,.sw-vc-modal input,.sw-vc-modal textarea,.sw-vc-modal select{font-family:inherit}
.sw-vc-modal.is-fullscreen{width:100vw;max-width:100vw;height:calc(100vh - 44px);max-height:calc(100vh - 44px);border-radius:0;border-left:none;border-right:none;border-bottom:none}
.sw-vc-modal .sw-vc{flex:1;min-height:0}
@media (max-width:1100px){ .sw-vc-modal{width:98vw;height:94vh} }
/* Prompt 633：工作台助手直达版本对比（不渲染底层版本管理大窗口，加载期间仅展示极轻卡片） */
.sw-vc-direct-host,.sw-vc-direct-slot{display:contents}
.sw-vc-cmp-loading-card{display:flex;align-items:center;gap:12px;min-width:240px;max-width:min(420px,90vw);padding:14px 16px;border-radius:12px;background:var(--sw-pane-main);color:var(--sw-ink);border:1px solid var(--sw-hairline);box-shadow:var(--sw-pane-shadow,0 14px 36px rgba(15,23,42,.22));font-family:var(--sw-font-sans);box-sizing:border-box}
.sw-vc-cmp-loading-info{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.sw-vc-cmp-loading-t{font-size:13.5px;font-weight:600;color:var(--sw-ink);line-height:1.4}
.sw-vc-cmp-loading-sub{font-size:12px;color:var(--sw-mut);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.4}
/* 意见修订中心（MVP） */
.sw-rev-btn-badge{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 5px;margin-left:2px;border-radius:999px;background:#fee2e2;color:#dc2626;font-size:11px;font-weight:600;line-height:1}
.sw-rev-modal{width:min(1480px,95vw);height:min(900px,91vh);background:var(--sw-card);border:1px solid rgba(255,255,255,.6);border-radius:14px;box-shadow:0 30px 80px rgba(15,23,42,.35),0 2px 8px rgba(15,23,42,.15);display:flex;flex-direction:column;overflow:hidden;color:var(--sw-ink);font-family:var(--sw-font-sans)}
.sw-rev-modal button,.sw-rev-modal input,.sw-rev-modal textarea,.sw-rev-modal select{font-family:inherit}
.sw-rev-modal.is-fullscreen{width:100vw;max-width:100vw;height:calc(100vh - 44px);max-height:calc(100vh - 44px);border-radius:0;border-left:none;border-right:none;border-bottom:none}
.sw-rev-head{height:54px;flex:none;border-bottom:1px solid var(--sw-line);display:flex;align-items:center;justify-content:space-between;gap:var(--sw-bar-gap,6px);padding:0 16px;background:var(--sw-card);box-sizing:border-box}
.sw-rev-head.is-mobile{height:auto;flex-direction:column;align-items:stretch;gap:6px;padding:calc(8px + env(safe-area-inset-top, 0px)) 10px 8px}
.sw-rev-head-r1{display:flex;align-items:center;gap:var(--sw-bar-gap,6px);min-width:0}
.sw-rev-head-r2{display:flex;align-items:center;gap:var(--sw-bar-gap,6px);min-width:0}
.sw-rev-round-wrap{display:inline-flex;min-width:0;max-width:100%}
.sw-rev-head-r2 .sw-rev-select{flex:0 1 44%;min-width:0;max-width:200px}
.sw-rev-head-r2>.sw-rev-round-wrap{flex:0 1 auto;min-width:0;max-width:44%;display:inline-flex}
.sw-rev-head-r2 .sw-rev-round-btn{flex:0 1 auto;width:100%;min-width:0;max-width:100%}
.sw-rev-head-r2 .sw-rev-tabs-hs{width:auto;flex:1 1 0;min-width:0}
.sw-rev-title{font-size:15.5px;font-weight:700;white-space:nowrap;flex-shrink:0}
.sw-rev-select{height:var(--sw-bar-h,32px);border:1px solid var(--sw-line);border-radius:7px;background:#fff;padding:0 8px;font:inherit;font-size:12.5px;color:var(--sw-ink);max-width:340px;box-sizing:border-box}
.sw-rev-select.grow{flex:1;max-width:none}
.sw-rev-round-btn{display:inline-flex;align-items:center;gap:6px;height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);max-width:340px;min-width:0;padding:0 9px 0 10px;border:1px solid var(--sw-btn-bd);border-radius:7px;background:var(--sw-btn-bg);color:var(--sw-btn-fg);font:inherit;font-size:12.5px;cursor:pointer;box-sizing:border-box;transition:background-color .12s,border-color .12s,color .12s}
.sw-rev-round-btn:hover{background:var(--sw-btn-hov-bg);border-color:var(--sw-btn-hov-bd);color:var(--sw-btn-hov-fg)}
.sw-rev-round-btn.is-open{border-color:#3b82f6;background:var(--sw-btn-hov-bg)}
.sw-rev-round-lbl{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left;font-weight:500}
.sw-rev-round-prog{flex:none;font-size:11px;line-height:1.35;padding:1px 6px;border-radius:999px;background:#f1f5f9;color:var(--sw-ink2,#475569);font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-rev-round-prog.is-parsing{background:#dbeafe;color:#1d4ed8}
.sw-rev-round-prog.is-failed{background:#fee2e2;color:#b91c1c}
.sw-rev-round-prog.is-done{background:#dcfce7;color:#166534}
.sw-rev-round-caret{flex:none;font-size:10px;color:var(--sw-mut,#64748b);line-height:1}
.sw-rev-round-menu{position:fixed;z-index:120;background:#fff;border:1px solid #cbd5e1;border-radius:10px;padding:5px;box-shadow:0 12px 30px rgba(15,23,42,.16),0 2px 6px rgba(15,23,42,.06);max-height:min(320px,60vh);overflow-y:auto;display:flex;flex-direction:column;gap:2px;box-sizing:border-box;font-family:var(--sw-font-sans)}
.sw-rev-round-opt{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:7px 10px;border:none;border-radius:7px;background:transparent;color:#0f172a;font:inherit;font-size:12.5px;text-align:left;cursor:pointer;box-sizing:border-box;transition:background-color .1s,color .1s}
.sw-rev-round-opt:hover{background:#f1f5f9}
.sw-rev-round-opt.on{background:#eff6ff;color:#1d4ed8;font-weight:600;box-shadow:inset 2px 0 0 #2563eb}
.sw-rev-round-opt-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-rev-round-opt-prog{flex:none;font-size:11px;line-height:1.35;padding:1px 6px;border-radius:999px;background:#f1f5f9;color:var(--sw-ink2,#475569);font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-rev-round-opt.on .sw-rev-round-opt-prog{background:#dbeafe;color:#1d4ed8}
.sw-rev-round-opt-prog.is-parsing{background:#dbeafe;color:#1d4ed8}
.sw-rev-round-opt-prog.is-failed{background:#fee2e2;color:#b91c1c}
.sw-rev-round-opt-prog.is-done{background:#dcfce7;color:#166534}
.sw-rev-badge.kind{font-size:11px;padding:2px 7px;border-radius:999px;background:#eef2ff;color:#3730a3;font-weight:600;white-space:nowrap;flex-shrink:0}
.sw-rev-badge.err{font-size:11px;padding:2px 7px;border-radius:999px;background:#fee2e2;color:#b91c1c;font-weight:600;white-space:nowrap;flex-shrink:0}
.sw-rev-muted{font-size:12px;color:var(--sw-mut)}
.sw-rev-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:28px;color:var(--sw-mut);text-align:center}
.sw-rev-body{flex:1;min-height:0;display:flex;overflow:hidden}
.sw-rev-left{width:340px;flex:none;border-right:1px solid var(--sw-line);display:flex;flex-direction:column;background:var(--sw-bg)}
.sw-rev-tabs{height:var(--sw-pane-hd-h,48px);min-height:var(--sw-pane-hd-h,48px);box-sizing:border-box;display:flex;align-items:center;padding:0 10px;border-bottom:1px solid var(--sw-line);background:var(--sw-card);flex:none}
.sw-rev-tabs-hs{width:100%}
.sw-rev-tabs-in{gap:4px}
.sw-rev-tab{border:1px solid var(--sw-line);background:#fff;color:var(--sw-mut);border-radius:6px;padding:0 8px;height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);font:inherit;font-size:11.5px;cursor:pointer;white-space:nowrap;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box}
.sw-rev-tab.on{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8;font-weight:600}
.sw-rev-mobacts{flex:none;padding:6px 10px;background:#fff;border-bottom:1px solid var(--sw-line);box-sizing:border-box}
.sw-rev-list{flex:1;min-height:0;overflow:auto;padding:8px;display:flex;flex-direction:column;gap:7px}
.sw-rev-card{padding:10px 11px;border:1px solid var(--sw-line);border-radius:9px;background:var(--sw-card);cursor:pointer;transition:border-color .12s,box-shadow .12s}
.sw-rev-card:hover{border-color:#93c5fd}
.sw-rev-card.on{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.12);background:#f8fbff}
.sw-rev-card-top,.sw-rev-card-foot{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-rev-card-title{font-size:13px;font-weight:600;margin:5px 0 6px;line-height:1.4;color:var(--sw-ink)}
.sw-rev-code{font-size:11.5px;font-weight:700;color:#1d4ed8;background:#eff6ff;padding:1px 6px;border-radius:5px}
.sw-rev-code.lg{font-size:12.5px;padding:2px 8px}
.sw-rev-cat{display:inline-flex;align-items:center;max-width:100%;font-size:11px;color:var(--sw-ink2,#475569);background:#f1f5f9;padding:1px 6px;border-radius:5px;overflow:hidden;white-space:nowrap;flex:none;box-sizing:border-box}
.sw-rev-cat>.sw-mq-wrap{flex:0 1 auto;min-width:0;text-overflow:clip}
.sw-rev-cat:active .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner{animation-play-state:paused}
@media (hover: hover) and (pointer: fine){
  .sw-rev-cat:hover .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner{animation-play-state:paused}
}
.sw-rev-cat.lg{margin-left:6px;font-size:11.5px}
.sw-rev-st{margin-left:auto;font-size:11px;padding:1px 6px;border-radius:999px;font-weight:600}
.sw-rev-st.open{background:#fef3c7;color:#92400e}
.sw-rev-st.revising{background:#dbeafe;color:#1d4ed8}
.sw-rev-st.reviewing{background:#ede9fe;color:#5b21b6}
.sw-rev-st.closed{background:#dcfce7;color:#166534}
.sw-rev-mode{font-size:11px;padding:1px 6px;border-radius:5px;font-weight:600}
.sw-rev-mode.cross{background:#fee2e2;color:#991b1b}
.sw-rev-mode.single{background:#e0f2fe;color:#075985}
.sw-rev-mode.replace{background:#ecfccb;color:#3f6212}
.sw-rev-right{flex:1;min-width:0;overflow:hidden;padding:0;display:flex;flex-direction:column;background:#f8fafc}
.sw-rev-detail{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden;width:100%;max-width:none}
.sw-rev-dhead{height:var(--sw-pane-hd-h,48px);min-height:var(--sw-pane-hd-h,48px);box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:4px 18px;background:var(--sw-card);border-bottom:1px solid var(--sw-line);flex:none}
.sw-rev-dbody{flex:1;min-height:0;overflow-y:auto;padding:14px 20px 20px;display:flex;flex-direction:column;gap:14px;box-sizing:border-box}
.sw-rev-dhead-main{display:flex;align-items:center;gap:6px;min-width:0;flex:1 1 auto;overflow:hidden}
.sw-rev-dhead-main strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-rev-dhead-main .sw-rev-dhead-title{font-size:14.5px;font-weight:650;line-height:1.3;color:var(--sw-ink);white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.sw-rev-sec{border:1px solid var(--sw-line);border-radius:10px;padding:12px 14px;background:#fff;display:flex;flex-direction:column;gap:8px}
.sw-rev-sec-title{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px;font-weight:700;color:var(--sw-ink)}
.sw-rev-quote{padding:8px 10px;border-left:3px solid #f59e0b;background:#fffbeb;border-radius:0 6px 6px 0;font-size:12.5px;color:#78350f;line-height:1.5}
.sw-rev-field{font-size:12.5px;line-height:1.55;color:var(--sw-ink)}
.sw-rev-flabel{font-weight:650;color:#334155}
.sw-rev-meta-row{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
.sw-rev-meta-chip{font-size:11.5px;padding:2px 8px;border-radius:6px;background:#f1f5f9;color:#334155}
.sw-rev-meta-chip.warn{background:#fef3c7;color:#92400e}
.sw-rev-targets{display:flex;flex-direction:column;gap:6px}
.sw-rev-trow{border:1px solid var(--sw-line);border-radius:8px;padding:8px 10px;background:#f8fafc}
.sw-rev-trow.sel{background:#fff;border-color:#bfdbfe}
.sw-rev-trow-main{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.sw-rev-tcheck{display:flex;align-items:center;gap:6px;cursor:pointer;font-size:12.5px;min-width:0}
.sw-rev-ord{font-size:11px;font-weight:700;color:var(--sw-mut,#64748b);min-width:22px}
.sw-rev-hnum{font-size:11.5px;font-weight:700;color:#1e40af;background:#eff6ff;padding:1px 6px;border-radius:4px}
.sw-rev-ttitle{font-weight:600;color:var(--sw-ink)}
.sw-rev-trow-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-rev-src{font-size:11px;padding:1px 6px;border-radius:5px;font-weight:600}
.sw-rev-src.chap{background:#dbeafe;color:#1e40af}
.sw-rev-src.ai{background:#ede9fe;color:#5b21b6}
.sw-rev-src.kw{background:#fef3c7;color:#92400e}
.sw-rev-src.man{background:#f1f5f9;color:var(--sw-ink2,#475569)}
.sw-rev-tst{font-size:11px;padding:1px 6px;border-radius:999px;font-weight:600}
.sw-rev-tst.running{background:#dbeafe;color:#1d4ed8}
.sw-rev-tst.done{background:#dcfce7;color:#166534}
.sw-rev-tst.failed{background:#fee2e2;color:#991b1b}
.sw-rev-x{border:none;background:transparent;color:#94a3b8;font-size:16px;line-height:1;cursor:pointer;padding:0 4px}
.sw-rev-x:hover{color:#dc2626}
.sw-rev-tsum{margin-top:6px;font-size:12px;color:#334155;background:#f8fafc;border-radius:6px;padding:6px 8px;line-height:1.45}
.sw-rev-terr{margin-top:6px;font-size:12px;color:#b91c1c;background:#fef2f2;border-radius:6px;padding:6px 8px}
.sw-rev-addrow{display:flex;gap:8px;align-items:center;margin-top:4px}
.sw-rev-work{display:flex;flex-direction:column;gap:10px;min-width:0}
.sw-rev-diag{border:1px solid #c7d2fe;background:#f5f7ff;border-radius:9px;padding:10px 12px;display:flex;flex-direction:column;min-width:0;box-sizing:border-box}
.sw-rev-diag.collapsed{padding:8px 12px}
.sw-rev-diag-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;padding-bottom:6px;border-bottom:1px solid #dbe4ff;font-size:12.5px;color:#312e81;flex:none}
.sw-rev-diag.collapsed .sw-rev-diag-head{margin-bottom:0;padding-bottom:0;border-bottom:none}
.sw-rev-diag-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-rev-diag-body{flex:1;min-height:0;max-height:360px;overflow:auto;padding-right:4px;font-size:12.5px;line-height:1.65;color:#1e293b}
.sw-rev-diag-body .sw-md{font-size:12.5px;line-height:1.65;color:#1e293b}
.sw-rev-diag-body .sw-md-h{margin:8px 0 4px;color:#1e1b4b;font-weight:700}
.sw-rev-diag-body .sw-md-h:first-child{margin-top:0}
.sw-rev-diag-body .sw-md-h1{font-size:14px}
.sw-rev-diag-body .sw-md-h2{font-size:13.5px}
.sw-rev-diag-body .sw-md-h3,.sw-rev-diag-body .sw-md-h4,.sw-rev-diag-body .sw-md-h5,.sw-rev-diag-body .sw-md-h6{font-size:12.5px}
.sw-rev-diag-body .sw-md-p{margin:0 0 6px}
.sw-rev-diag-body .sw-md-p:last-child{margin-bottom:0}
.sw-rev-diag-body .sw-md-table{font-size:12px;background:#fff}
.sw-rev-diag-body .sw-md-code{font-size:11.5px;background:#fff;border:1px solid #dbe4ff}
.sw-rev-editor{display:flex;flex-direction:column;gap:6px;min-width:0;box-sizing:border-box}
.sw-rev-editor-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-height:26px;flex:none}
.sw-rev-editor-title{font-size:12.5px;font-weight:650;color:#334155}
.sw-rev-editor-meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sw-rev-editor-cnt{font-size:11.5px;color:var(--sw-mut);font-variant-numeric:tabular-nums}
.sw-rev-textarea{width:100%;box-sizing:border-box;border:1px solid var(--sw-line);border-radius:8px;padding:10px 12px;font:inherit;font-size:13px;line-height:1.65;min-height:340px;resize:vertical;background:#fff;color:var(--sw-ink)}
.sw-rev-textarea.full{overflow:hidden;resize:none}
.sw-rev-textarea:focus{outline:none;border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.12)}
.sw-rev-import-box .sw-rev-textarea{min-height:150px}
.sw-rev-actbar-hs{width:100%;margin-top:2px}
.sw-rev-actbar{display:flex;align-items:center;justify-content:space-between;gap:var(--sw-bar-gap,6px);flex-wrap:nowrap;margin-top:2px}
.sw-rev-actbar .sw-btn{white-space:nowrap;flex-shrink:0}
@media (min-width:1180px){
  .sw-rev-work.split{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;align-items:stretch}
  .sw-rev-work.split.has-full{align-items:start}
  .sw-rev-work.split .sw-rev-diag{min-height:360px;max-height:560px}
  .sw-rev-work.split .sw-rev-diag-body{max-height:none}
  .sw-rev-work.split .sw-rev-editor{min-height:360px;max-height:560px}
  .sw-rev-work.split .sw-rev-editor .sw-rev-textarea{flex:1;min-height:0;resize:none}
  .sw-rev-work.split .sw-rev-editor.full{max-height:none}
  .sw-rev-work.split .sw-rev-editor.full .sw-rev-textarea{flex:none;min-height:340px}
}
.sw-rev-suboverlay{position:fixed;inset:0;z-index:95;background:rgba(15,23,42,.5);display:flex;align-items:center;justify-content:center;padding:20px}
.sw-rev-import-box{width:min(680px,94vw);max-height:90vh;overflow:hidden;background:var(--sw-pane-main,#fff);border:1px solid var(--sw-hairline,var(--sw-line));border-radius:12px;padding:0;box-shadow:0 24px 64px rgba(15,23,42,.35);display:flex;flex-direction:column;gap:0}
.sw-rev-import-box>.sw-rev-dhead{height:var(--sw-pane-hd-h,48px);min-height:var(--sw-pane-hd-h,48px);padding:0 18px;border-bottom:1px solid var(--sw-hairline,var(--sw-line));background:var(--sw-pane-main,#fff);flex:none}
.sw-rev-import-body{flex:1;min-height:0;overflow:auto;padding:16px 18px 18px;display:flex;flex-direction:column;gap:12px;box-sizing:border-box}
.sw-rev-diff-box>.sw-rev-dhead{height:auto;min-height:36px;padding:0 0 8px}
.sw-rev-form-row{display:flex;flex-direction:column;gap:5px;font-size:12.5px;font-weight:600;color:#334155}
.sw-rev-input{height:34px;border:1px solid var(--sw-line);border-radius:7px;padding:0 10px;font:inherit;font-size:13px;color:var(--sw-ink)}
.sw-rev-dropzone{border:1.5px dashed #93c5fd;border-radius:9px;padding:18px;text-align:center;font-size:12.5px;color:#1e40af;background:#f8fbff;cursor:pointer}
.sw-rev-dropzone.over{background:#dbeafe;border-color:#2563eb}
.sw-rev-diff-box{width:min(1320px,95vw);height:min(860px,90vh);background:#fff;border-radius:12px;padding:14px 16px;box-shadow:0 24px 64px rgba(15,23,42,.35);display:flex;flex-direction:column;gap:10px;overflow:hidden}
.sw-rev-suboverlay.is-fullscreen{padding:44px 0 0;-webkit-app-region:no-drag;app-region:no-drag}
.sw-rev-diff-box.is-fullscreen{width:100vw;max-width:100vw;height:calc(100vh - 44px);max-height:calc(100vh - 44px);border-radius:0;box-sizing:border-box}
.sw-rev-diff-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
@media (max-width:1000px){ .sw-rev-body{flex-direction:column} .sw-rev-left{width:100%;max-height:38%} }
@media (max-width:768px){
  .sw-imp-overlay.sw-vc-overlay,.sw-imp-overlay.sw-rev-overlay{padding:0}
  .sw-vc-modal,.sw-rev-modal{width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0;border:none;box-shadow:none}
  .sw-rev-modal{padding-bottom:env(safe-area-inset-bottom, 0px);box-sizing:border-box}
  .sw-rev-body.sw-mob-single{flex-direction:column;overflow:hidden}
  .sw-rev-body.sw-mob-single>.sw-rev-left{flex:1 1 auto;width:100%;height:100%;max-height:none;min-height:0;border-right:none}
  .sw-rev-body.sw-mob-single>.sw-rev-right{flex:1 1 auto;width:100%;height:100%;max-height:none;min-height:0;padding:0;display:flex;flex-direction:column;overflow:hidden}
  .sw-rev-body.sw-mob-single>.sw-rev-right>.sw-rev-detail{flex:1;min-height:0;overflow:hidden;padding:0;box-sizing:border-box}
  .sw-rev-body.sw-mob-single .sw-rev-dbody{padding:12px 12px 24px}
  .sw-rev-suboverlay{padding:0}
  .sw-rev-import-box{width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0;border:none;box-sizing:border-box;padding:0}
  .sw-rev-import-box>.sw-rev-dhead{height:auto;min-height:48px;padding:calc(10px + env(safe-area-inset-top, 0px)) 16px 10px}
  .sw-rev-import-body{padding:14px 16px calc(16px + env(safe-area-inset-bottom, 0px))}
  .sw-rev-diff-box{width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0;box-sizing:border-box;padding-top:calc(12px + env(safe-area-inset-top, 0px));padding-bottom:calc(12px + env(safe-area-inset-bottom, 0px))}
}
/* 共用全屏弹层遮罩与全屏切换图标按钮（内容版本 / 意见修订 / 各大弹窗复用） */
.sw-imp-overlay{position:fixed;inset:0;z-index:80;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:2vh 2vw;box-sizing:border-box}
.sw-imp-overlay.is-fullscreen{padding:44px 0 0;-webkit-app-region:no-drag;app-region:no-drag}
.sw-imp-fsbtn{width:32px;height:32px;min-width:32px;min-height:32px;border:1px solid transparent;background:transparent;border-radius:7px;color:var(--sw-mut);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex:none;box-sizing:border-box;padding:0;transition:background-color .12s,border-color .12s,color .12s}
.sw-imp-fsbtn:hover{background:var(--sw-soft);color:var(--sw-ink)}
.sw-imp-fsbtn.on{background:var(--sw-btn-on-bg,#eff6ff);border-color:var(--sw-btn-on-bd,#93c5fd);color:var(--sw-btn-on-fg,#1d4ed8)}
@media (max-width:768px){
  .sw-imp-overlay{padding:0}
  .sw-imp-overlay.is-fullscreen{padding:0}
  .sw-imp-fsbtn{display:none}
  .sw-search-wrap{height:100%;flex:1;padding:10px 12px;gap:8px}
  .sw-rep-foot .sw-btn{flex:1 1 auto}
}
/* ---- 全项目节点内容搜索（仅当前版本） ---- */
mark.sw-hit{background:#fef08a;color:#111827;border-radius:2px;padding:0 1px;font-weight:inherit}
mark.sw-hit.cur{background:#f97316;color:#fff;box-shadow:0 0 0 2px rgba(249,115,22,.32)}
.sw-hit-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:6px 10px;margin-bottom:8px;background:#fff7ed;border:1px solid #fed7aa;border-radius:7px;font-size:12.5px;color:#9a3412}
.sw-hit-bar-q{font-weight:600;color:#7c2d12;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-hit-bar-pos{font-variant-numeric:tabular-nums;color:#c2410c;font-weight:600}
.sw-sheet.wide.sw-sheet-search{width:min(1040px,92vw);height:min(82vh,780px);max-height:90vh}
.sw-sheet.wide.sw-sheet-search>.sw-sheet-b{display:flex;flex-direction:column;min-height:0;overflow:hidden;padding:0}
.sw-sheet.wide.sw-sheet-search .sw-search-wrap{flex:1;height:100%;min-height:0}
.sw-search-modeseg{margin-left:6px;flex:none}
.sw-search-wrap{display:flex;flex-direction:column;gap:8px;min-height:0;height:min(82vh,780px);padding:12px 16px;box-sizing:border-box}
.sw-search-bar{display:flex;align-items:center;gap:8px;flex-wrap:nowrap}
.sw-search-lbl{flex:none;width:32px;font-size:12.5px;font-weight:600;color:var(--sw-mut);text-align:right;user-select:none}
.sw-search-inwrap{position:relative;flex:1;min-width:0;display:flex;align-items:center}
.sw-search-opts-scroll{flex:none;width:100%}
.sw-search-opts{display:inline-flex;align-items:center;justify-content:space-between;gap:14px;min-height:24px;min-width:100%;box-sizing:border-box}
.sw-search-opts-l{display:inline-flex;align-items:center;gap:12px;flex:none;white-space:nowrap}
.sw-search-in{width:100%;height:34px;padding:0 28px 0 10px;border:1px solid #bfdbfe;border-radius:7px;font:inherit;font-size:13.5px;color:var(--sw-ink);background:#fff;box-sizing:border-box;outline:none}
.sw-search-in:focus{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.15)}
.sw-search-clr{position:absolute;right:6px;width:20px;height:20px;border:none;background:transparent;color:var(--sw-mut);cursor:pointer;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:14px;line-height:1;padding:0}
.sw-search-clr:hover{background:var(--sw-soft);color:var(--sw-ink)}
.sw-search-opt{display:inline-flex;align-items:center;gap:4px;font-size:12.5px;color:var(--sw-ink);cursor:pointer;user-select:none;white-space:nowrap}
.sw-search-opt input{margin:0;cursor:pointer}
.sw-search-stat{display:inline-flex;align-items:center;gap:6px;flex:none;margin-left:auto;font-size:12.5px;color:var(--sw-ink);white-space:nowrap}
.sw-search-stat .sw-dim{font-size:12px}
.sw-search-list{flex:1;min-height:0;width:100%;box-sizing:border-box;overflow:auto;display:flex;flex-direction:column;gap:8px}
.sw-search-card{width:100%;box-sizing:border-box;border:1px solid var(--sw-line);border-radius:8px;background:#fff;overflow:hidden;flex:none}
.sw-search-card-h{display:flex;align-items:center;gap:8px;padding:7px 10px;background:#f8fafc;border-bottom:1px solid var(--sw-line);cursor:pointer;min-width:0;transition:background .12s ease}
.sw-search-card-h:hover{background:#eff6ff}
.sw-search-card-t{display:inline-flex;align-items:center;gap:6px;flex:1;min-width:0;overflow:hidden}
.sw-search-card-main{font-size:13.5px;font-weight:650;color:#0f172a;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-search-card-mod{flex:0 1 auto;max-width:42%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;font-weight:450;color:var(--sw-mut,#64748b);background:#f1f5f9;border:1px solid #e2e8f0;border-radius:999px;padding:0 7px;line-height:18px}
.sw-search-card-st{font-size:11.5px;padding:1px 6px;border-radius:9px;background:var(--sw-soft);color:#4b5563;flex:none;white-space:nowrap}
.sw-search-card-st.done{background:#dcfce7;color:#166534}
.sw-search-card-st.doing{background:#dbeafe;color:#1d4ed8}
.sw-search-card-st.blocked{background:#fee2e2;color:#b91c1c}
.sw-search-card-cnt{font-size:11.5px;font-weight:600;color:#1d4ed8;background:#eff6ff;border:1px solid #dbeafe;border-radius:999px;padding:0 7px;line-height:18px;font-variant-numeric:tabular-nums;flex:none;white-space:nowrap}
.sw-search-snips{display:flex;flex-direction:column}
.sw-search-snip{display:flex;align-items:baseline;gap:8px;padding:6px 10px;border-bottom:1px dashed var(--sw-line);cursor:pointer;font-size:13px;line-height:1.6;color:var(--sw-ink);text-align:left;background:transparent;border-left:none;border-right:none;border-top:none;width:100%;box-sizing:border-box;min-width:0;font-family:inherit;transition:background .12s ease}
.sw-search-snip:last-child{border-bottom:none}
.sw-search-snip:hover{background:#f0f6ff}
.sw-search-snip.is-svg{align-items:center}
.sw-search-kind{flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:46px;padding:0 6px;height:19px;line-height:19px;border-radius:4px;font-size:11px;font-weight:600;white-space:nowrap;box-sizing:border-box}
.sw-search-kind.is-para,.sw-search-kind.is-list{background:#f1f5f9;color:var(--sw-ink2,#475569)}
.sw-search-kind.is-tbl{background:#ecfeff;color:#0e7490}
.sw-search-kind.is-head{background:#eef2ff;color:#4338ca}
.sw-search-kind.is-cap{background:#fef3c7;color:#92400e}
.sw-search-kind.is-svg{background:#eff6ff;color:#1d4ed8}
.sw-search-svgfile{flex:none;font-size:11px;line-height:1.4;padding:1px 6px;border-radius:4px;background:#f8fafc;color:var(--sw-ink2,#475569);border:1px solid var(--sw-line);max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-search-svgedit{flex:none;margin-left:auto;font-size:11.5px;padding:1px 7px;white-space:nowrap}
.sw-search-ell{color:#94a3b8;user-select:none;padding:0 1px}
.sw-search-card.is-svgonly{opacity:.72}
.sw-search-svgonly-hint{padding:4px 10px;font-size:11.5px;color:#92400e;background:#fffbeb;border-bottom:1px dashed #fde68a}
.sw-search-txt{min-width:0;overflow-wrap:anywhere;word-break:break-word;color:#334155;flex:1}
.sw-search-more{padding:5px 10px;font-size:12px;color:#1d4ed8;background:#fafbfc;border:none;border-top:1px solid var(--sw-line);cursor:pointer;text-align:left;width:100%;box-sizing:border-box;font-family:inherit}
.sw-search-more:hover{background:#eff6ff}
.sw-search-empty{padding:32px 16px;text-align:center;color:var(--sw-mut);font-size:13px}
.sw-search-repbar{display:flex;align-items:center;gap:8px;flex-wrap:nowrap}
.sw-search-repbar .sw-search-in{border-color:#bbf7d0}
.sw-search-repbar .sw-search-in:focus{border-color:#16a34a;box-shadow:0 0 0 2px rgba(22,163,74,.15)}
.sw-search-reptools{width:100%;box-sizing:border-box;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:6px 10px;border:1px solid var(--sw-line);border-radius:7px;background:#f8fafc;font-size:12.5px}
.sw-search-card-chk{margin:0;cursor:pointer;flex:none;width:15px;height:15px}
.sw-search-card-chk:disabled{cursor:not-allowed;opacity:.5}
.sw-search-onebtn{flex:none;margin-left:4px;font-size:11.5px;padding:2px 7px}
.sw-rep-del{background:#fee2e2;color:#b91c1c;text-decoration:line-through;padding:0 3px;border-radius:3px}
.sw-rep-arrow{color:#94a3b8;padding:0 3px;font-size:11.5px;user-select:none}
.sw-rep-ins{background:#dcfce7;color:#166534;text-decoration:none;padding:0 3px;border-radius:3px;font-weight:600}
.sw-rep-ins.empty{background:#f1f5f9;color:var(--sw-mut,#64748b);font-style:normal;font-weight:500;font-size:11.5px;border-radius:999px;padding:0 6px}
.sw-rep-receipt{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 10px;border:1px solid #bbf7d0;border-radius:7px;background:#f0fdf4;color:#166534;font-size:12.5px}
.sw-rep-foot{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-top:6px;border-top:1px solid var(--sw-line)}
/* 升级版编辑生成内容弹窗：近全屏分栏预览 + 快捷格式工具栏 + 可视化表格编辑器 */
.sw-sheet.sw-sheet-artedit{width:min(1360px,94vw);height:min(86vh,860px);max-height:92vh}
.sw-sheet.sw-sheet-artedit>.sw-sheet-b{display:flex;flex-direction:column;min-height:0;overflow:hidden;padding:0}
.sw-artedit-submeta{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}
.sw-sheet.sw-sheet-artedit .sw-art-editmodal,.sw-ap-editbox .sw-art-editmodal{flex:1;min-height:0;padding:10px 14px;display:flex;flex-direction:column;gap:8px;overflow:hidden;box-sizing:border-box}
.sw-edhead-acts{display:inline-flex;align-items:center;gap:6px;flex-wrap:nowrap}
.sw-edhead-acts.is-mobile{max-width:100%;min-width:0;flex:0 1 auto}
.sw-edhead-acts-hs{flex:0 1 auto;min-width:0;max-width:100%}
.sw-edseg{display:inline-flex;align-items:center;gap:2px;height:var(--sw-subbar-h,28px);border:none;border-radius:var(--sw-seg-rad,8px);padding:var(--sw-seg-pad,2px);background:#f1f5f9;background:var(--sw-seg-bg,#f1f5f9);box-sizing:border-box}
.sw-sheet-h .sw-edseg{height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);box-sizing:border-box}
.sw-sheet.sw-sheet-artedit>.sw-sheet-h .sw-edhead-acts .sw-edseg,.sw-sheet.sw-sheet-artedit>.sw-sheet-h .sw-edhead-acts:not(.is-mobile) .sw-uip-seg,.sw-sheet.sw-sheet-artedit>.sw-sheet-h .sw-edhead-acts .sw-mini,.sw-sheet.sw-sheet-artedit>.sw-sheet-h .sw-edhead-acts .sw-btn{height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);box-sizing:border-box}
.sw-sheet.sw-sheet-artedit>.sw-sheet-h .sw-edhead-acts .sw-mini.on,.sw-sheet.sw-sheet-artedit>.sw-sheet-h .sw-edhead-acts .sw-imp-fsbtn.on{background:rgba(37,99,235,.12);border-color:transparent;color:#1d4ed8;box-shadow:none}
.sw-sheet.sw-sheet-artedit>.sw-sheet-h .sw-edhead-acts .sw-mini.on:hover:not(:disabled),.sw-sheet.sw-sheet-artedit>.sw-sheet-h .sw-edhead-acts .sw-imp-fsbtn.on:hover:not(:disabled){background:rgba(37,99,235,.18);border-color:transparent;color:#1d4ed8}
.sw-edseg-b{display:inline-flex;align-items:center;justify-content:center;height:100%;border:none;background:transparent;padding:0 10px;border-radius:var(--sw-seg-item-rad,6px);font:inherit;font-size:12px;font-weight:500;color:var(--sw-seg-fg,#64748b);cursor:pointer;line-height:1;white-space:nowrap;transition:background .12s ease,color .12s ease,box-shadow .12s ease}
.sw-edseg-b:hover:not(.on):not(.active):not(:disabled){background:rgba(255,255,255,.55);color:#0f172a}
.sw-edseg-b.on{background:#ffffff;color:#0f172a;font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.08)}
.sw-edseg-b.active{background:var(--sw-seg-on-bg,#ffffff);color:var(--sw-seg-on-fg,#0f172a);font-weight:600;box-shadow:var(--sw-seg-on-shadow,0 1px 2px rgba(15,23,42,.08))}
.sw-edbar{display:flex;align-items:center;gap:4px;flex-wrap:wrap;padding:5px 8px;border:1px solid var(--sw-line);border-radius:7px;background:#f8fafc;flex:none}
.sw-edbar-sep{width:1px;height:18px;background:var(--sw-line);margin:0 3px;flex:none}
.sw-edwork{position:relative;flex:1;min-height:0;display:flex;gap:10px;overflow:hidden}
.sw-edpane-prev{flex:1 1 0;min-width:0;min-height:0;overflow:auto;overflow-anchor:none;border:1px solid var(--sw-line);border-radius:8px;background:#fff;padding:14px 18px;box-sizing:border-box}
.sw-edpane-prev.is-paper-canvas{background:var(--sw-paper-stage,#ebeef3);padding:20px 24px 56px;overflow:auto;scrollbar-gutter:stable}
.sw-canvas-floatpill .sw-artedit-fitbtn{height:24px;min-height:24px;padding:0 8px;border-radius:999px;font-size:12px;font-weight:500;color:var(--sw-mut,#64748b)}
.sw-canvas-floatpill .sw-artedit-fitbtn:hover{background:rgba(15,23,42,.06);color:var(--sw-ink,#0f172a)}
.sw-canvas-floatpill .sw-artedit-fitbtn.on{background:rgba(37,99,235,.12);color:#1d4ed8;font-weight:600}
.sw-edpane-prev-empty{color:var(--sw-mut);font-size:13px;padding:24px 0;text-align:center}
.sw-artedit-moberr{margin:6px 12px 0;padding:6px 10px;border-radius:6px;background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;font-size:12px;line-height:1.4;flex:none}
/* 可视化 Markdown 表格编辑器弹窗 */
.sw-tbl-mask{position:fixed;inset:0;background:rgba(15,23,42,.48);display:flex;align-items:center;justify-content:center;padding:20px;z-index:50}
.sw-tbl-box{width:min(1120px,94vw);max-height:84vh;background:#fff;border-radius:12px;box-shadow:0 20px 52px rgba(15,23,42,.32);display:flex;flex-direction:column;overflow:hidden}
.sw-tbl-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 14px;border-bottom:1px solid var(--sw-line);background:#f8fafc;flex:none}
.sw-tbl-bar .sw-mini,.sw-tbl-bar .sw-flt-btn{height:30px;padding:0 10px;font-size:12.5px;display:inline-flex;align-items:center;justify-content:center;gap:4px}
.sw-tbl-body{flex:1;min-height:180px;overflow:auto;overflow-anchor:none;padding:14px 16px;background:#fafbfc}
.sw-be-tbl-sticky{position:sticky;top:8px;z-index:25;display:flex;align-items:center;gap:3px;flex-wrap:wrap;width:fit-content;max-width:min(calc(100vw - 32px),660px);margin:0 auto 8px;padding:4px 8px;background:rgba(255,255,255,.98);border:1px solid var(--sw-flt-bd);border-radius:var(--sw-flt-radius);box-shadow:var(--sw-flt-shadow);font-family:var(--sw-font-sans);text-indent:0}
.sw-tbl-ft{display:flex;align-items:center;gap:8px;padding:10px 16px;border-top:1px solid var(--sw-line);background:#f8fafc}
.sw-mdtbl-body{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.sw-mdtbl-canvas{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;align-items:center}
.sw-tbl-modal-paper{width:min(980px,100%);min-height:360px;margin:0 auto;padding:20px 24px 28px;box-sizing:border-box;display:flex;flex-direction:column;gap:8px;flex:none}
.sw-tbl-modal-paper .sw-utbl-modal-inner{overflow:visible;flex:none}
.sw-tbl-modal-paper .sw-tbl-body{background:transparent;padding:6px 0;min-height:140px}
/* 2026-12-02：版本记录渲染查看 / 任意版本对比栏 / 方案 A 块级就地编辑 */
.sw-vrender{max-height:56vh;overflow:auto;overflow-anchor:none;background:#fff;border:1px solid var(--sw-line);border-radius:6px;padding:12px 14px}
.sw-cmp-sel{height:28px;max-width:340px;min-width:160px;flex:1 1 200px;padding:0 8px;border:1px solid var(--sw-line);border-radius:6px;background:#fff;color:var(--sw-ink);font:inherit;font-size:12.5px}
.sw-inline-dirty{font-size:12px;color:#b45309;background:#fef3c7;border:1px solid #fde68a;border-radius:999px;padding:1px 8px}
.sw-be{display:flex;flex-direction:column;gap:0;overflow-anchor:none}
.sw-be-item{position:relative;border:none;border-radius:3px;padding:0;transition:outline-color .12s,background .12s;cursor:text}
.sw-be-item.is-table{cursor:pointer}
.sw-be-item:hover{outline:1px solid rgba(148,163,184,.35);outline-offset:2px}
.sw-be-item.active{outline:1px solid rgba(37,99,235,.28);outline-offset:2px;border-radius:3px;background:rgba(239,246,255,.45);cursor:default;z-index:8;overflow:visible}
.sw-be.is-quiet .sw-be-item:hover{outline:none}
.sw-be.is-quiet .sw-be-item.active{outline:1px solid rgba(59,130,246,.22);outline-offset:1px;background:rgba(239,246,255,.22)}
.sw-be.is-large-doc .sw-be-item:not(.active):not(:hover){content-visibility:auto;contain-intrinsic-size:auto 72px}
.sw-be.is-large-doc .sw-be-item.is-table:not(.active):not(:hover){contain-intrinsic-size:auto 280px}
.sw-ed-ribbon,.sw-ap-ribbon{height:40px;min-height:40px;max-height:40px;padding:0 12px;background:#f8fafc;border-bottom:1px solid #e2e8f0;display:flex;align-items:center;gap:8px;flex:none;box-sizing:border-box;overflow:hidden;font-family:var(--sw-font-sans);font-size:12.5px}
.sw-ed-ribbon,.sw-ap-ribbon,.sw-covlib-ribbon{--sw-flt-btn-h:var(--sw-subbar-h,28px)}
.sw-float-fmt-card,.sw-be-bar,.sw-cov-edbar{--sw-flt-btn-h:26px}
.sw-ribbon-scroll-wrap{position:relative;flex:1 1 auto;min-width:0;height:100%;display:flex;align-items:center;overflow:hidden}
.sw-ed-ribbon .sw-ribbon-scroll-wrap,.sw-ap-ribbon .sw-ribbon-scroll-wrap,.sw-covlib-ribbon .sw-ribbon-scroll-wrap{--sw-hscroll-bg:#f8fafc}
.sw-ribbon-scroller{flex:1 1 auto;min-width:0;height:100%;display:flex;align-items:center;gap:8px;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none;box-sizing:border-box}
.sw-ribbon-scroller::-webkit-scrollbar{display:none}
.sw-ribbon-scroller.is-dragging{cursor:grabbing;user-select:none}
.sw-ribbon-scroller>.sw-ribbon-slot{flex:0 0 auto;width:auto;overflow:visible}
.sw-ribbon-scroller .sw-ribbon-bar{width:auto;overflow:visible;flex:none}
.sw-ap-ribbon-scroll{flex:1 1 auto;min-width:0;height:100%;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none;display:flex;align-items:center;gap:8px;box-sizing:border-box}
.sw-ap-ribbon-scroll::-webkit-scrollbar{display:none}
.sw-ap-ribbon-scroll>.sw-ap-ribbon-slot{flex:0 0 auto;width:auto;overflow:visible}
.sw-ap-ribbon-scroll>.sw-ap-ribbon-slot .sw-ribbon-bar,.sw-ap-ribbon-scroll>.sw-ribbon-bar{width:auto;overflow:visible;flex:none}
.sw-ap-ribbon-acts{display:inline-flex;align-items:center;gap:6px;flex:0 0 auto;white-space:nowrap;padding-left:8px;border-left:1px solid #e2e8f0}
.sw-ap-ribbon-acts .sw-mini,.sw-ap-ribbon-acts .sw-btn{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);box-sizing:border-box}
.sw-ap-errbar{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:7px 12px;background:#fef2f2;border-bottom:1px solid #fecaca;color:#991b1b;font-family:var(--sw-font-sans);font-size:12.5px;line-height:1.5;flex:none;box-sizing:border-box}
.sw-ap-errbar-msg{flex:1 1 auto;min-width:0;white-space:normal;word-break:break-word;overflow-wrap:anywhere}
.sw-ap-errbar-acts{flex:0 0 auto;display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.sw-ap-errbar-del{height:26px;min-height:26px;padding:0 10px;border:1px solid #fca5a5;border-radius:6px;background:#ffffff;color:#b91c1c;font:inherit;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;box-sizing:border-box}
.sw-ap-errbar-del:hover:not(:disabled){background:#fee2e2;border-color:#f87171;color:#991b1b}
.sw-ap-errbar-del:disabled{opacity:.5;cursor:not-allowed}
.sw-ap-errbar-close{width:24px;height:24px;min-width:24px;padding:0;border:1px solid transparent;border-radius:6px;background:transparent;color:#b91c1c;font:inherit;font-size:16px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box}
.sw-ap-errbar-close:hover{background:#fee2e2;color:#7f1d1d}
.sw-ap-title-ribbon{display:inline-flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0;padding:0 2px;white-space:nowrap}
.sw-ap-title-ribbon .sw-mini{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);box-sizing:border-box}
.sw-ap-title-ribbon-lbl{font-size:12px;font-weight:600;color:var(--sw-ink2,#475569);white-space:nowrap;margin-right:2px}
.sw-sel-ribbon{display:inline-flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0;padding:0 2px;white-space:nowrap}
.sw-sel-ribbon .sw-mini{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);box-sizing:border-box}
.sw-sel-ribbon-lbl{font-size:12px;font-weight:600;color:var(--sw-ink2,#475569);white-space:nowrap;margin-right:2px;user-select:none}
.sw-sel-ribbon-del{border-color:#fecaca;background:#fef2f2;color:#dc2626;font-weight:500}
.sw-sel-ribbon-del:hover:not(:disabled){border-color:#fca5a5;background:#fee2e2;color:#b91c1c}
.sw-ap-top-sep{display:inline-block;width:1px;height:16px;background:#e2e8f0;margin:0 2px;flex:none}
.sw-ed-ribbon{margin:-10px -14px 0;padding:0 14px}
.sw-ed-ribbon:not(:first-child){margin-top:0}
.sw-ed-ribbon.is-bottom{margin:0 -14px -10px;border-bottom:none;border-top:1px solid #e2e8f0}
.sw-ap-ribbon.is-bottom,.sw-covlib-ribbon.is-bottom{border-bottom:none;border-top:1px solid #e2e8f0}
.sw-ed-ribbon.is-follow,.sw-ap-ribbon.is-follow,.sw-ed-ribbon.is-float,.sw-ap-ribbon.is-float{height:34px;min-height:34px;max-height:34px}
.sw-ribbon-follow-hint{font-size:12px;color:var(--sw-mut,#64748b);white-space:nowrap;user-select:none}
.sw-float-fmt-card{position:fixed;z-index:10010;display:inline-flex;align-items:flex-start;gap:4px;width:max-content;max-width:min(880px,calc(100vw - 24px));min-height:34px;height:auto;padding:4px 8px 4px 5px;background:var(--sw-flt-bg,#ffffff);color:var(--sw-ink,#0f172a);border:1px solid var(--sw-flt-bd,#cbd5e1);border-radius:var(--sw-flt-radius,10px);box-shadow:var(--sw-flt-shadow,0 10px 28px rgba(15,23,42,.18));overflow:visible;box-sizing:border-box;font-family:var(--sw-font-sans);font-size:12.5px}
.sw-float-fmt-card.is-dragging{border-color:#60a5fa;box-shadow:0 18px 42px rgba(15,23,42,.26);cursor:grabbing;user-select:none}
.sw-float-fmt-card .sw-ribbon-drag{margin-top:0;height:var(--sw-flt-btn-h,26px)}
.sw-float-fmt-card .sw-ribbon-slot{flex:1 1 auto;min-width:0;height:auto;overflow:visible}
.sw-float-fmt-card .sw-ribbon-bar{flex-wrap:wrap;white-space:normal;width:auto;height:auto;row-gap:3px;overflow:visible}
.sw-float-fmt-card .sw-ribbon-bar.is-placeholder .sw-be-btn:disabled,.sw-float-fmt-card .sw-ribbon-bar.is-placeholder .sw-be-sel:disabled,.sw-float-fmt-card .sw-ribbon-bar.is-placeholder .sw-be-sep{display:none}
.sw-float-fmt-card .sw-ribbon-bar.is-placeholder .sw-ribbon-hint{margin-left:4px;color:var(--sw-mut,#64748b)}
.sw-float-idle-pill{display:inline-flex;align-items:center;min-height:26px;padding:0 6px;font-size:12px;color:var(--sw-mut,#64748b);white-space:nowrap;user-select:none}
.sw-ribbon-drag{width:22px;height:28px;padding:0;border:none;border-radius:6px;background:transparent;color:#94a3b8;font:inherit;font-size:14px;line-height:1;letter-spacing:-2px;display:inline-flex;align-items:center;justify-content:center;cursor:grab;flex:none;touch-action:none;user-select:none}
.sw-ribbon-drag:hover{background:#e2e8f0;color:var(--sw-ink2,#475569)}
.sw-ribbon-drag.is-dragging{cursor:grabbing;background:#dbeafe;color:#1d4ed8}
.sw-tblayout-btn{display:inline-flex;align-items:center;gap:4px}
.sw-tblayout-ic{display:inline-flex;align-items:center;line-height:1}
.sw-tblayout-opt{display:flex;align-items:center;gap:6px}
.sw-tblayout-chk{display:inline-flex;width:12px;justify-content:center;font-weight:700;flex:none}
.sw-fp-btn{display:inline-flex;align-items:center;gap:4px}
.sw-fp-btn.is-compact{padding:0 6px;min-width:26px;gap:2px}
.sw-fp-ic{display:inline-flex;align-items:center;line-height:1}
.sw-fp-lock{font-size:10px;line-height:1;margin-left:1px}
.sw-be-btn.is-painter,.sw-flt-btn.is-painter,.sw-cov-edbtn.is-painter{background:#dbeafe;border-color:#3b82f6;color:#1d4ed8;font-weight:600;box-shadow:0 0 0 1px rgba(59,130,246,.22)}
.sw-be-btn.is-painter.is-locked,.sw-flt-btn.is-painter.is-locked,.sw-cov-edbtn.is-painter.is-locked{background:#2563eb;border-color:#1d4ed8;color:#ffffff}
.sw-be.is-format-painting,.sw-be.is-format-painting .sw-be-item,.sw-be.is-format-painting .sw-be-rich,.sw-be-tbl-active.is-format-painting .sw-utbl-cell,.sw-utbl-modal-inner.is-format-painting .sw-utbl-cell,.sw-ap-canvas.is-format-painting [data-block-idx],.sw-covdesk.is-format-painting,.sw-covdesk.is-format-painting .sw-covpage,.sw-covdesk.is-format-painting .sw-cov-edblock,.sw-covpage.is-format-painting,.sw-covpage.is-format-painting .sw-cov-edblock{cursor:crosshair !important}
.sw-ribbon-slot{flex:1 1 auto;min-width:0;height:100%;display:flex;align-items:center;overflow:hidden}
.sw-ribbon-bar{display:flex;align-items:center;flex-wrap:nowrap;white-space:nowrap;gap:3px;height:100%;width:100%;min-width:0;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none;text-indent:0}
.sw-ribbon-bar::-webkit-scrollbar{display:none}
.sw-ribbon-bar>*{flex:none}
.sw-ribbon-bar.is-placeholder .sw-be-sel:disabled,.sw-ribbon-bar.is-placeholder .sw-be-btn:disabled{opacity:.42;cursor:default}
.sw-ribbon-bar.is-placeholder .sw-tb-selbtn.sw-be-sel:disabled{background:#f8fafc;border-color:#e2e8f0;opacity:.55;cursor:default}
.sw-ribbon-hint{margin-left:8px;font-size:12px;color:#94a3b8;white-space:nowrap;user-select:none}
.sw-ribbon-div{width:1px;height:20px;background:#cbd5e1;flex:none}
.sw-ribbon-fixed-r{display:inline-flex;align-items:center;gap:6px;flex:none;white-space:nowrap}
.sw-ribbon-fixed-r .sw-mini,.sw-ribbon-fixed-r .sw-btn{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);box-sizing:border-box}
.sw-be-item.hl-hit{outline:1.5px solid rgba(37,99,235,.5);outline-offset:2px;background:#eff6ff}
.sw-be-acts{position:absolute;top:0;right:2px;display:none;align-items:center;gap:3px;padding:2px 4px;background:rgba(255,255,255,.95);border:1px solid var(--sw-flt-bd);border-radius:6px;box-shadow:0 2px 6px rgba(15,23,42,.08);z-index:4;font-family:var(--sw-font-sans);font-size:11.5px;font-weight:400;line-height:1.2;text-indent:0}
.sw-be-acts.open{display:inline-flex}
@media (hover:hover) and (pointer:fine){.sw-be-item:hover>.sw-be-acts{display:inline-flex}}
.sw-be-act{border:none;background:transparent;padding:2px 6px;border-radius:4px;font:inherit;font-size:11.5px;color:var(--sw-ink);cursor:pointer;white-space:nowrap}
.sw-be-act:hover{background:#eff6ff;color:#1d4ed8}
.sw-be-act.on{background:#dbeafe;color:#1d4ed8;font-weight:600}
.sw-be-act.danger:hover{background:#fee2e2;color:#b91c1c}
.sw-be-insmenu{position:absolute;top:28px;right:2px;z-index:20;display:inline-flex;align-items:center;gap:4px;padding:4px 6px;background:var(--sw-flt-bg);border:1px solid var(--sw-flt-bd);border-radius:var(--sw-flt-radius);box-shadow:var(--sw-flt-shadow);font-family:var(--sw-font-sans);text-indent:0}
.sw-be-bar{flex-wrap:wrap;white-space:normal;max-width:min(calc(100vw - 32px),880px);row-gap:3px}
.sw-be-dropmenu{position:absolute;top:calc(100% + 5px);right:0;z-index:30;min-width:108px;padding:4px;background:var(--sw-flt-bg);border:1px solid var(--sw-flt-bd);border-radius:var(--sw-flt-radius);box-shadow:var(--sw-flt-shadow);display:flex;flex-direction:column;gap:2px}
.sw-be-dropmenu .sw-flt-btn,.sw-be-dropmenu .sw-be-btn{width:100%;text-align:left;justify-content:flex-start;padding:0 8px}
.sw-be-sep{width:1px;height:14px;background:#e2e8f0;margin:0 2px;flex:none}
.sw-be-lbl{font-size:var(--sw-flt-fs);color:var(--sw-mut,#64748b);white-space:nowrap;padding:0 3px}
.sw-be-btn{height:var(--sw-flt-btn-h);padding:0 7px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--sw-ink);font:inherit;font-size:var(--sw-flt-fs);line-height:1;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box}
.sw-be-btn:hover:not(:disabled){background:#f1f5f9;border-color:#e2e8f0}
.sw-be-btn:disabled{opacity:.45;cursor:not-allowed}
.sw-be-btn.on,.sw-be-btn.pri{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8;font-weight:600}
.sw-be-btn.danger{color:#dc2626}
.sw-be-btn.danger:hover:not(:disabled){background:#fee2e2;border-color:#fca5a5;color:#b91c1c}
.sw-be-sel{height:var(--sw-flt-btn-h);padding:0 6px;border:1px solid #e2e8f0;border-radius:6px;background:#ffffff;color:var(--sw-ink);font:inherit;font-size:var(--sw-flt-fs);line-height:1;cursor:pointer;max-width:68px;box-sizing:border-box}
.sw-be-sel:hover{background:#f8fafc;border-color:#cbd5e1}
.sw-be-ta{width:100%;box-sizing:border-box;border:none;outline:none;resize:none;overflow:hidden;background:transparent;color:var(--sw-ink);font:inherit;line-height:1.75;padding:0;margin:0;display:block}
.sw-be-in{width:100%;box-sizing:border-box;border:none;outline:none;background:transparent;color:var(--sw-ink);font:inherit;padding:0;margin:0}
.sw-be-rich{width:100%;box-sizing:border-box;border:none;outline:none !important;box-shadow:none;background:transparent;color:inherit;white-space:pre-wrap;overflow-wrap:anywhere;cursor:text}
.sw-be-rich:focus,.sw-be-rich:focus-visible{outline:none !important;box-shadow:none}
.sw-be-tbl-active{position:relative;overflow:visible}
.sw-be-tbl-active .sw-md-tblwrap{overflow-x:auto;overflow-y:visible;-webkit-overflow-scrolling:touch;max-width:100%;border:none;border-radius:0}
.sw-be-tbl-active .sw-md-table{user-select:none}
.sw-utbl-scroll-shell{position:relative;max-width:100%;min-width:0;display:flex;flex-direction:column;flex:1;min-height:0}
.sw-utbl-scroll{overflow-x:auto;-webkit-overflow-scrolling:touch;max-width:100%}
.sw-utbl-scroll-shell::before,.sw-utbl-scroll-shell::after{content:"";position:absolute;top:0;bottom:0;width:22px;pointer-events:none;z-index:8;opacity:0;transition:opacity .15s ease}
.sw-utbl-scroll-shell::before{left:0;background:linear-gradient(to right,rgba(15,23,42,.12),rgba(15,23,42,0))}
.sw-utbl-scroll-shell::after{right:0;background:linear-gradient(to left,rgba(15,23,42,.14),rgba(15,23,42,0))}
.sw-utbl-scroll-shell.can-scroll-l::before,.sw-utbl-scroll-shell.can-scroll-r::after{opacity:1}
.sw-utbl-scroll-tip{position:absolute;right:8px;bottom:8px;z-index:9;pointer-events:none;padding:2px 9px;border-radius:999px;background:rgba(15,23,42,.72);color:#fff;font-size:11px;line-height:1.45;font-family:var(--sw-font-sans);box-shadow:0 2px 6px rgba(15,23,42,.18)}
.sw-be-tbl-active.range-mode .sw-utbl-cell,.sw-utbl-modal-inner.range-mode .sw-utbl-cell{cursor:cell;user-select:none}
.sw-utbl-range-btn.on{background:#dbeafe !important;border-color:#3b82f6 !important;color:#1d4ed8 !important;font-weight:600}
.sw-be-tbl-cell{position:relative;cursor:text;vertical-align:middle}
.sw-be-tbl-cell.sel{box-shadow:inset 0 0 0 1.5px #3b82f6;background-image:linear-gradient(rgba(59,130,246,.08),rgba(59,130,246,.08))}
.sw-be-tbl-cell.anc{box-shadow:inset 0 0 0 2px #2563eb}
.sw-utbl-cell{position:relative}
.sw-utbl-col-hdl{position:absolute;top:0;right:-3px;width:6px;height:100%;cursor:col-resize;z-index:4;touch-action:none}
.sw-utbl-col-hdl:hover{background:rgba(37,99,235,.32)}
.sw-utbl-row-hdl{position:absolute;left:0;bottom:-3px;width:100%;height:6px;cursor:row-resize;z-index:4;touch-action:none}
.sw-utbl-row-hdl:hover{background:rgba(37,99,235,.32)}
.sw-utbl-frame{position:relative;margin:0 auto;box-sizing:border-box}
.sw-utbl-resize-e{position:absolute;top:0;right:-5px;width:9px;height:100%;cursor:ew-resize;z-index:6;display:flex;align-items:center;justify-content:center;touch-action:none}
.sw-utbl-resize-e::after{content:"";width:3px;height:28px;max-height:50%;border-radius:2px;background:rgba(37,99,235,.45);transition:background .12s,transform .12s}
.sw-utbl-resize-e:hover::after{background:#2563eb;transform:scaleX(1.3)}
.sw-utbl-resize-s{position:absolute;left:0;bottom:-5px;width:100%;height:9px;cursor:ns-resize;z-index:6;display:flex;align-items:center;justify-content:center;touch-action:none}
.sw-utbl-resize-s::after{content:"";height:3px;width:36px;max-width:40%;border-radius:2px;background:rgba(37,99,235,.45);transition:background .12s,transform .12s}
.sw-utbl-resize-s:hover::after{background:#2563eb;transform:scaleY(1.3)}
.sw-utbl-resize-se{position:absolute;right:-6px;bottom:-6px;width:10px;height:10px;background:#fff;border:2px solid #2563eb;border-radius:2px;cursor:nwse-resize;z-index:7;box-shadow:0 1px 3px rgba(15,23,42,.22);box-sizing:border-box;transition:transform .12s,background .12s;touch-action:none}
.sw-utbl-resize-se:hover{background:#eff6ff;transform:scale(1.15)}
@media (pointer:coarse){
  .sw-utbl-col-hdl{width:16px;right:-8px;display:flex;align-items:center;justify-content:center}
  .sw-utbl-col-hdl::after{content:"";width:2px;height:100%;background:transparent;transition:background .12s}
  .sw-utbl-col-hdl:active::after{background:rgba(37,99,235,.65)}
  .sw-utbl-row-hdl{height:16px;bottom:-8px;display:flex;align-items:center;justify-content:center}
  .sw-utbl-row-hdl::after{content:"";height:2px;width:100%;background:transparent;transition:background .12s}
  .sw-utbl-row-hdl:active::after{background:rgba(37,99,235,.65)}
  .sw-utbl-resize-e{width:16px;right:-8px}
  .sw-utbl-resize-s{height:16px;bottom:-8px}
  .sw-utbl-resize-se{width:18px;height:18px;right:-9px;bottom:-9px}
  .sw-utbl-range-btn{min-height:32px;padding:0 10px}
}
.sw-utbl-resize-tip{position:absolute;right:8px;bottom:-28px;z-index:12;padding:2px 8px;border-radius:5px;background:rgba(15,23,42,.88);color:#fff;font-size:11px;font-weight:500;line-height:1.5;white-space:nowrap;pointer-events:none;box-shadow:0 2px 8px rgba(15,23,42,.22)}
.sw-utbl-modal-inner{display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden}
.sw-tbl-fxbar{display:flex;align-items:center;gap:6px;padding:4px 8px;margin-bottom:4px;background:#fff;border:1px solid #e2e8f0;border-radius:6px;font-family:var(--sw-font-sans);font-size:12px;line-height:1.4;flex:none}
.sw-tbl-fx-coord{min-width:44px;padding:1px 7px;border-radius:4px;background:#f1f5f9;border:1px solid #cbd5e1;color:#334155;font-family:var(--sw-font-mono);font-size:11.5px;font-weight:600;text-align:center;white-space:nowrap;flex:none}
.sw-tbl-fx-icon{font-style:italic;font-family:Georgia,"Times New Roman",serif;font-weight:700;font-size:12.5px;color:var(--sw-mut,#64748b);user-select:none;flex:none;padding:0 2px}
.sw-tbl-fx-input{flex:1;min-width:120px;height:24px;padding:0 7px;border:1px solid #e2e8f0;border-radius:4px;background:#f8fafc;color:#0f172a;font-size:12px;outline:none;box-sizing:border-box}
.sw-tbl-fx-input:focus{background:#fff;border-color:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,.14)}
.sw-tbl-fx-input.is-formula{font-family:var(--sw-font-mono);color:#0f766e}
.sw-tbl-fx-res{max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 7px;border-radius:4px;background:#f0fdf4;border:1px solid #bbf7d0;color:#15803d;font-size:11.5px;font-family:var(--sw-font-mono);flex:none}
.sw-tbl-fx-res.err{background:#fef2f2;border-color:#fecaca;color:#dc2626;font-weight:600}
.sw-tbl-fx-coordbtn{flex:none;height:24px;padding:0 8px;border:1px solid #cbd5e1;border-radius:4px;background:#fff;color:var(--sw-ink2,#475569);font-size:11.5px;cursor:pointer;white-space:nowrap}
.sw-tbl-fx-coordbtn:hover{background:#f8fafc;border-color:#94a3b8;color:#0f172a}
.sw-tbl-fx-coordbtn.on{background:#eff6ff;border-color:#60a5fa;color:#1d4ed8;font-weight:600}
.sw-tbl-fx-fmtgrp{display:inline-flex;align-items:center;gap:2px;flex:none}
.sw-tbl-fx-btn{flex:none;height:24px;min-width:26px;padding:0 6px;border:1px solid #cbd5e1;border-radius:4px;background:#fff;color:#334155;font-size:11.5px;font-weight:500;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center}
.sw-tbl-fx-btn:hover{background:#f8fafc;border-color:#94a3b8;color:#0f172a}
.sw-tbl-fx-btn.on{background:#eff6ff;border-color:#60a5fa;color:#1d4ed8;font-weight:600}
.sw-tbl-fx-sumbtn{padding:0 8px}
.sw-tbl-fx-ac{z-index:10050;max-height:240px;overflow-y:auto;background:#fff;border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 10px 28px rgba(15,23,42,.18);padding:4px;display:flex;flex-direction:column;gap:2px;box-sizing:border-box}
.sw-tbl-fx-ac-item{border:none;background:transparent;text-align:left;padding:5px 8px;border-radius:5px;cursor:pointer;display:flex;flex-direction:column;gap:2px;width:100%;box-sizing:border-box}
.sw-tbl-fx-ac-item:hover,.sw-tbl-fx-ac-item.act{background:#eff6ff}
.sw-tbl-fx-ac-hd{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}
.sw-tbl-fx-ac-name{font-family:var(--sw-font-mono);font-size:12px;font-weight:700;color:#1d4ed8}
.sw-tbl-fx-ac-sig{font-family:var(--sw-font-mono);font-size:11px;color:var(--sw-ink2,#475569)}
.sw-tbl-fx-ac-desc{font-size:11.5px;color:var(--sw-mut,#64748b);line-height:1.35}
.sw-tbl-fref-ring{position:absolute;inset:0;pointer-events:none;z-index:3;box-sizing:border-box}
.sw-tbl-fill-hdl{position:absolute;right:-3px;bottom:-3px;width:6px;height:6px;background:#2563eb;border:1px solid #fff;cursor:crosshair;z-index:8;box-sizing:content-box;border-radius:1px;box-shadow:0 1px 2px rgba(15,23,42,.25)}
.sw-tbl-fill-hdl:hover{transform:scale(1.25);background:#1d4ed8}
.sw-utbl-cell.fill-preview{background-color:rgba(59,130,246,.1) !important;outline:1.5px dashed #3b82f6;outline-offset:-2px}
.sw-tbl-xlsx-toast{display:inline-flex;align-items:center;padding:1px 8px;border-radius:999px;background:#f0fdf4;border:1px solid #bbf7d0;color:#15803d;font-size:11.5px;white-space:nowrap}
.sw-tbl-xlsx-mask{position:fixed;inset:0;z-index:10060;background:rgba(15,23,42,.42);display:flex;align-items:center;justify-content:center;padding:16px}
.sw-tbl-xlsx-box{width:min(420px,92vw);max-height:76vh;background:#fff;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 18px 46px rgba(15,23,42,.26);display:flex;flex-direction:column;overflow:hidden;font-family:var(--sw-font-sans)}
.sw-tbl-xlsx-hd{display:flex;align-items:center;gap:8px;padding:11px 14px;border-bottom:1px solid #e2e8f0;background:#fff}
.sw-tbl-xlsx-title{font-size:14px;font-weight:600;color:#0f172a;flex:none}
.sw-tbl-xlsx-sub{font-size:12px;color:var(--sw-mut,#64748b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
.sw-tbl-xlsx-list{flex:1;min-height:80px;overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:4px;background:#fff}
.sw-tbl-xlsx-item{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border:1px solid #e2e8f0;border-radius:6px;background:#fff;color:#0f172a;font-size:13px;cursor:pointer;text-align:left}
.sw-tbl-xlsx-item:hover{background:#f8fafc;border-color:#94a3b8}
.sw-tbl-xlsx-item.on{background:#eff6ff;border-color:#3b82f6;color:#1d4ed8;font-weight:600}
.sw-tbl-xlsx-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
.sw-tbl-xlsx-meta{font-size:11.5px;color:var(--sw-mut,#64748b);flex:none}
.sw-tbl-xlsx-ft{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:10px 14px;border-top:1px solid #e2e8f0;background:#f8fafc}
.sw-tbl-coord-hd th,.sw-tbl-coord-rn{background:#f8fafc !important;color:var(--sw-mut,#64748b) !important;font-family:var(--sw-font-mono) !important;font-size:11px !important;font-weight:600 !important;text-align:center !important;padding:2px 4px !important;border:1px solid #cbd5e1 !important;user-select:none;vertical-align:middle !important;cursor:pointer;transition:background-color .12s ease,color .12s ease}
.sw-tbl-coord-corner,.sw-tbl-coord-rn{width:30px;min-width:30px !important}
.sw-tbl-coord-corner{position:relative}
.sw-tbl-coord-corner::after{content:"";position:absolute;right:2px;bottom:2px;width:0;height:0;border-style:solid;border-width:0 0 7px 7px;border-color:transparent transparent #94a3b8 transparent;pointer-events:none}
.sw-tbl-coord-corner:hover,.sw-tbl-coord-th:hover,.sw-tbl-coord-rn:hover{background:#e2e8f0 !important;color:#0f172a !important}
.sw-tbl-coord-corner:hover::after{border-color:transparent transparent #475569 transparent}
.sw-tbl-coord-corner.act,.sw-tbl-coord-th.act,.sw-tbl-coord-rn.act{background:#dbeafe !important;color:#1d4ed8 !important}
.sw-tbl-coord-corner.act::after{border-color:transparent transparent #2563eb transparent}
.sw-utbl-cell.has-formula::before{content:"";position:absolute;top:0;right:0;width:0;height:0;border-style:solid;border-width:0 7px 7px 0;border-color:transparent #22c55e transparent transparent;pointer-events:none;z-index:2;opacity:.75}
.sw-utbl-cell.has-formula-err{background-color:#fef2f2 !important}
.sw-utbl-cell.has-formula-err::before{border-color:transparent #ef4444 transparent transparent;opacity:.95}
.sw-tbl-statsbar{position:absolute;right:8px;bottom:6px;z-index:10;padding:2px 9px;border-radius:999px;background:rgba(255,255,255,.94);border:1px solid #cbd5e1;color:#334155;font-size:11.5px;font-family:var(--sw-font-sans);line-height:1.5;box-shadow:0 2px 8px rgba(15,23,42,.12);pointer-events:none;white-space:nowrap}
.sw-be-tbl-cell .sw-be-rich{min-height:1.25em;user-select:text}
.sw-be-rich:empty::before{content:attr(data-placeholder);color:#94a3b8;pointer-events:none}
.sw-be-polishing{position:absolute;top:2px;right:4px;z-index:12;display:inline-flex;align-items:center;gap:5px;padding:2px 9px;border-radius:999px;background:#eff6ff;border:1px solid #93c5fd;color:#1d4ed8;font-size:11.5px;font-weight:600;pointer-events:none;box-shadow:0 2px 6px rgba(37,99,235,.15)}
.sw-be-frozen{background:rgba(59,130,246,.09) !important;outline:1.5px solid #60a5fa !important;border-radius:4px;user-select:none}
.sw-be-frozen .sw-be-rich{pointer-events:none;opacity:.86}
.sw-be-docked{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden;background:#fff}
.sw-be-dock{flex:none;height:auto;min-height:36px;padding:4px 10px;border-bottom:1px solid var(--sw-line);background:#f8fafc;display:flex;align-items:center;gap:4px;box-sizing:border-box;position:relative;z-index:10}
.sw-be-dock-inner{display:flex;align-items:center;flex-wrap:wrap;row-gap:4px;column-gap:3px;width:100%;min-width:0}
.sw-be-dock-hint{font-size:12px;color:var(--sw-mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-be-dock-body{flex:1;min-height:0;overflow:auto;padding:14px 16px 32px;gap:8px;background:#fff}
.sw-be-ctx{position:fixed;z-index:9999;min-width:160px;padding:5px;background:#fff;border:1px solid #cbd5e1;border-radius:9px;box-shadow:0 12px 32px rgba(15,23,42,.18);display:flex;flex-direction:column;gap:2px}
.sw-be-ctx-item{display:flex;align-items:center;gap:6px;border:none;background:transparent;padding:6px 10px;border-radius:6px;font:inherit;font-size:12.5px;color:var(--sw-ink);text-align:left;cursor:pointer;white-space:nowrap}
.sw-be-ctx-item:hover:not(:disabled){background:#f1f5f9}
.sw-be-ctx-item.on{background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-be-ctx-item.pri{color:#1d4ed8;font-weight:600}
.sw-be-ctx-item.pri:hover:not(:disabled){background:#eff6ff}
.sw-be-ctx-item.danger{color:#dc2626}
.sw-be-ctx-item.danger:hover:not(:disabled){background:#fef2f2;color:#b91c1c}
.sw-be-ctx-item:disabled{opacity:.45;cursor:not-allowed}
.sw-be-more-btn{white-space:nowrap}
.sw-be-hrow{display:flex;align-items:baseline;gap:4px}
.sw-be-hrow .sw-be-rich{flex:1;min-width:0}
.sw-be-capwrap{display:flex;align-items:center;gap:4px}
.sw-be-capwrap .sw-be-in,.sw-be-capwrap .sw-be-rich{flex:1;text-align:center}
.sw-be-code-ta{font:12px/1.6 var(--sw-font-mono);background:#f6f8fa;border:1px solid var(--sw-line);border-radius:6px;padding:8px}
.sw-be-tip{display:flex;align-items:baseline;gap:6px;padding:6px 9px;background:#fffbeb;border:1px dashed #f59e0b;border-radius:6px;color:#92400e;font-size:12.5px;line-height:1.6}
.sw-be-tip-active{background:#fffbeb;border-color:#f59e0b}
.sw-be-tip-badge{flex:none;font-size:11px;font-weight:600;color:#b45309;background:#fef3c7;border:1px solid #fde68a;border-radius:4px;padding:0 5px}
.sw-be-tip-txt{flex:1;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere}
.sw-be-tip-ta{color:#92400e;font-size:12.5px;line-height:1.6}
.sw-be-divider{display:flex;align-items:center;gap:8px;padding:6px 4px;margin:6px 0;color:var(--sw-ink2,#475569);font-size:11.5px;font-family:var(--sw-font-sans);text-indent:0;user-select:none}
.sw-be-divider-line{flex:1;border-top:1.5px dashed #94a3b8}
.sw-be-divider.is-section .sw-be-divider-line{border-top-color:#93c5fd}
.sw-be-divider-pill{flex:none;display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;background:#f8fafc;border:1px solid #cbd5e1;box-shadow:0 1px 3px rgba(15,23,42,.06)}
.sw-be-divider.is-section .sw-be-divider-pill{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-be-divider-tag{flex:none;font-weight:600;white-space:nowrap}
.sw-be-sheets{display:flex;flex-direction:column;align-items:center;width:100%;gap:0}
.sw-be-sheet{width:100%;max-width:calc(100vw - 32px);box-sizing:border-box;background:#fff;box-shadow:0 3px 14px rgba(15,23,42,.14),0 0 0 1px rgba(15,23,42,.06);border-radius:2px;position:relative;transition:width .18s ease}
.sw-be-sheets:not(.from-landscape) .sw-be-sheet.landscape{width:calc(100% * 1.4143);max-width:min(1123px,calc(100vw - 80px))}
.sw-be-sheets:not(.from-landscape) .sw-be-sheet.a3{width:calc(100% * 1.4143);max-width:min(1123px,calc(100vw - 80px))}
.sw-be-sheets:not(.from-landscape) .sw-be-sheet.a3.landscape{width:calc(100% * 1.65);max-width:min(1400px,calc(100vw - 80px))}
.sw-be-sheets.from-landscape .sw-be-sheet:not(.landscape){width:calc(100% * 0.7071);max-width:794px}
.sw-be-sheets.from-landscape .sw-be-sheet.a3{width:100%;max-width:min(1123px,calc(100vw - 80px))}
.sw-be-sheets.from-landscape .sw-be-sheet.a3.landscape{width:calc(100% * 1.35);max-width:min(1400px,calc(100vw - 80px))}
.sw-be-sheets.standalone{align-items:stretch}
.sw-be-sheets.standalone .sw-be-sheet{width:min(794px,100%);max-width:min(794px,calc(100vw - 32px));min-height:420px;margin:0 auto;transition:none}
.sw-md.sw-md-paper{gap:0;color:#111}
.sw-md.sw-md-paper .sw-md-tblwrap,.sw-be-sheet .sw-md-tblwrap{width:100%}
.sw-md.sw-md-paper .sw-md-table,.sw-be-sheet .sw-md-table{width:100%}
.sw-be-sheet .sw-md-p,.sw-be-sheet .sw-md-h,.sw-be-sheet .sw-md-cap{color:#111}
.sw-be-sheets.standalone .sw-be-sheet.landscape{width:min(1123px,calc(100% - 16px));max-width:min(1123px,calc(100vw - 32px));margin:0 auto}
.sw-be-sheets.standalone .sw-be-sheet.a3{width:min(1123px,calc(100% - 16px));max-width:min(1123px,calc(100vw - 32px));margin:0 auto}
.sw-be-sheets.standalone .sw-be-sheet.a3.landscape{width:min(1588px,calc(100% - 16px));max-width:min(1588px,calc(100vw - 32px));margin:0 auto}
.sw-be-sheets.standalone .sw-be-pagegap{background:transparent;box-shadow:none;padding:12px 0}
.sw-a4-paper{line-break:strict;text-justify:inter-ideograph;font-kerning:normal;text-autospace:normal;text-spacing-trim:space-all}
.sw-a4-paper .sw-ap-body{display:flex;flex-direction:column}
.sw-a4-paper .sw-ap-body>*{flex-shrink:0}
.sw-a4-paper.soft-flow-top .sw-ap-body>:first-child,.sw-a4-paper .sw-ap-page-in.soft-flow-top .sw-ap-body>:first-child{margin-top:0 !important}
.sw-a4-paper.sw-be-sheet{display:flex;flex-direction:column}
.sw-a4-paper.sw-be-sheet>.sw-be-item{display:flow-root;flex-shrink:0}
.sw-a4-paper.sw-be-sheet.soft-flow-top>.sw-be-item:first-child>:first-child{margin-top:0 !important}
.sw-a4-paper.sw-md-paper>*{flex-shrink:0}
.sw-a4-paper .sw-md-table th:not(.sw-tbl-coord-th):not(.sw-tbl-coord-corner):not(.sw-tbl-coord-rn),.sw-a4-paper .sw-md-table td:not(.sw-tbl-coord-rn){padding:3pt 5.4pt}
.sw-a4-paper .sw-md-img,.sw-a4-paper .sw-ap-img,.sw-a4-paper .sw-covimg,.sw-a4-paper .sw-covimg img{border:none;border-radius:0;background:transparent}
.sw-a4-paper .sw-md-img,.sw-a4-paper .sw-ap-img{max-height:760px}
.sw-a4-paper.landscape .sw-md-img,.sw-a4-paper.landscape .sw-ap-img{max-height:520px}
.sw-a4-paper.a3 .sw-md-img,.sw-a4-paper.a3 .sw-ap-img{max-height:1360px}
.sw-a4-paper.a3.landscape .sw-md-img,.sw-a4-paper.a3.landscape .sw-ap-img{max-height:900px}
.sw-be-sheet-badge{position:absolute;top:10px;left:14px;z-index:2;display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;font-family:var(--sw-font-sans);font-size:11px;font-weight:600;line-height:1.4;text-indent:0;pointer-events:none;user-select:none}
.sw-be-pagegap{width:100%;min-height:36px;padding:8px 0;background:#e8ecf1;display:flex;align-items:center;justify-content:center;position:relative;z-index:3;user-select:none;box-shadow:inset 0 6px 8px -6px rgba(15,23,42,.18),inset 0 -6px 8px -6px rgba(15,23,42,.18)}
.sw-be-pagegap-pill{display:inline-flex;align-items:center;gap:6px;padding:2px 10px;border-radius:999px;background:#fff;border:1px solid #cbd5e1;box-shadow:0 1px 4px rgba(15,23,42,.08);font-family:var(--sw-font-sans);font-size:11.5px;color:#334155;text-indent:0}
.sw-be-pagegap.is-section .sw-be-pagegap-pill,.sw-be-pagegap.is-auto-rule .sw-be-pagegap-pill{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8}
.sw-be-pagegap-lbl{font-weight:600;white-space:nowrap}
@media (max-width:1024px){
  .sw-be-sheets:not(.from-landscape) .sw-be-sheet.landscape,
  .sw-be-sheets:not(.from-landscape) .sw-be-sheet.a3,
  .sw-be-sheets:not(.from-landscape) .sw-be-sheet.a3.landscape,
  .sw-be-sheets.from-landscape .sw-be-sheet.a3,
  .sw-be-sheets.from-landscape .sw-be-sheet.a3.landscape{max-width:calc(100vw - 32px)}
}
@media (max-width:768px){
  .sw-be-sheets .sw-be-sheet,
  .sw-be-sheets:not(.from-landscape) .sw-be-sheet.landscape,
  .sw-be-sheets:not(.from-landscape) .sw-be-sheet.a3,
  .sw-be-sheets:not(.from-landscape) .sw-be-sheet.a3.landscape,
  .sw-be-sheets.from-landscape .sw-be-sheet:not(.landscape),
  .sw-be-sheets.from-landscape .sw-be-sheet.a3,
  .sw-be-sheets.from-landscape .sw-be-sheet.a3.landscape,
  .sw-be-sheets.standalone .sw-be-sheet,
  .sw-be-sheets.standalone .sw-be-sheet.landscape,
  .sw-be-sheets.standalone .sw-be-sheet.a3,
  .sw-be-sheets.standalone .sw-be-sheet.a3.landscape{width:100%;max-width:calc(100vw - 32px)}
}
.sw-ap-hf-editable{cursor:pointer;border-radius:4px;transition:background .12s,outline-color .12s}
.sw-ap-hf-editable:hover{background:rgba(37,99,235,.08);outline:1px dashed #60a5fa}
.sw-ap-hf-pop{position:fixed;z-index:70;width:min(440px,92vw);max-width:calc(100vw - 16px);box-sizing:border-box;background:#fff;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 14px 36px rgba(15,23,42,.24);padding:12px 14px;display:flex;flex-direction:column;gap:9px;font-family:var(--sw-font-sans);font-size:12.5px;color:var(--sw-ink)}
.sw-ap-rev-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 14px;background:#fff7ed;border-bottom:1px solid #fed7aa;font-size:12.5px;color:#9a3412;flex:none}
.sw-ap-rev-node{border:1px solid #fdba74;border-radius:6px;background:rgba(255,247,237,.55);padding:6px 8px;margin:4px 0}
.sw-ap-rev-node-hd{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px;padding-bottom:4px;border-bottom:1px dashed #fed7aa;font-family:var(--sw-font-sans);font-size:11.5px;color:#9a3412;text-indent:0}
.sw-ap-rev-del{background:#fee2e2;color:#b91c1c;text-decoration:line-through;padding:0 2px;border-radius:2px}
.sw-ap-rev-ins{background:#dbeafe;color:#1d4ed8;text-decoration:underline;padding:0 2px;border-radius:2px}
.sw-ap-rev-fmt{border-bottom:1.5px dashed #d97706;background:rgba(254,243,199,.45);border-radius:2px}
.sw-be-empty{padding:28px 16px;border:1px dashed var(--sw-line);border-radius:8px;background:#fafbfc;display:flex;flex-direction:column;align-items:center;gap:12px}
.sw-be-empty-t{font-size:13px;color:var(--sw-mut)}
.sw-be-empty-acts{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
/* 2026-12-02：合稿全文预览（安全留边居中浮层 / 仿真 A4 排版 / 目录 / 多页铺排 / 右键菜单 / 上层编辑弹窗） */
.sw-ap-mask{position:fixed;inset:0;z-index:42;background:rgba(15,23,42,.48);padding:44px 18px 16px;display:flex;align-items:center;justify-content:center;box-sizing:border-box}
.sw-ap-mask.is-fullscreen{padding:44px 0 0}
.sw-ap-dialog{width:min(1480px,96vw);height:calc(100vh - 60px);max-height:94vh;background:#e8ecf1;border-radius:12px;box-shadow:0 20px 56px rgba(15,23,42,.32);display:flex;flex-direction:column;overflow:hidden;font-family:var(--sw-font-sans)}
.sw-ap-dialog button,.sw-ap-dialog input,.sw-ap-dialog textarea,.sw-ap-dialog select{font-family:inherit}
.sw-ap-dialog.is-fullscreen{width:100vw;height:calc(100vh - 44px);max-height:calc(100vh - 44px);border-radius:0}
.sw-ap-top{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 14px;min-height:46px;background:#fff;border-bottom:1px solid #e2e8f0;box-shadow:0 1px 3px rgba(15,23,42,.04);flex:none;flex-wrap:nowrap;overflow:visible;box-sizing:border-box;font-family:var(--sw-font-sans)}
.sw-ap-draftbar{display:flex;align-items:center;gap:8px;padding:5px 14px;background:#f8fafc;border-bottom:1px solid #e2e8f0;flex:none;flex-wrap:wrap;font-size:12.5px}
.sw-ap-draft-pill{font-size:12px;font-weight:600;color:#1d4ed8;background:#eff6ff;border:1px solid #bfdbfe;border-radius:999px;padding:1px 9px;white-space:nowrap}
.sw-ap-draft-pill.has-del{color:#b91c1c;background:#fef2f2;border-color:#fecaca}
.sw-ap-top-l,.sw-ap-top-c,.sw-ap-top-r,.sw-ap-top-r-tools{display:flex;align-items:center;gap:8px;flex:none;white-space:nowrap}
.sw-ap-top-tools{display:flex;align-items:center;justify-content:center;gap:10px;flex:1 1 auto;min-width:0}
.sw-ap-top-tools-in{justify-content:center;gap:10px}
.sw-ap-top-r-tools{margin-left:auto}
.sw-ap-title{font-size:14.5px;font-weight:700;color:#0f172a;white-space:nowrap;flex:none}
.sw-ap-ghost{height:28px;min-height:28px;padding:0 9px;border:1px solid transparent;border-radius:7px;background:transparent;color:#334155;font:inherit;font-size:12.5px;font-weight:500;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:4px;box-sizing:border-box;box-shadow:none;transition:background-color .12s,color .12s;white-space:nowrap}
.sw-ap-ghost:hover:not(:disabled){background:#f1f5f9;color:#0f172a}
.sw-ap-ghost.on{background:#f1f5f9;color:#0f172a}
.sw-ap-ghost:disabled{opacity:.45;cursor:not-allowed}
.sw-ap-pri{height:28px;min-height:28px;padding:0 13px;border:1px solid var(--sw-pri-bg);border-radius:7px;background:var(--sw-pri-bg);color:#fff;font:inherit;font-size:12.5px;font-weight:600;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:5px;box-sizing:border-box;box-shadow:none;transition:background-color .12s,border-color .12s;white-space:nowrap}
.sw-ap-pri:hover:not(:disabled){background:var(--sw-pri-hov);border-color:var(--sw-pri-hov);box-shadow:none}
.sw-ap-pri:disabled{opacity:.5;cursor:not-allowed;box-shadow:none}
.sw-ap-seg{display:inline-flex;align-items:center;gap:2px;height:var(--sw-subbar-h,28px);background:var(--sw-seg-bg,#f1f5f9);padding:var(--sw-seg-pad,2px);border:none;border-radius:var(--sw-seg-rad,8px);box-sizing:border-box}
.sw-ap-seg-b{height:100%;padding:0 10px;border:none;border-radius:var(--sw-seg-item-rad,6px);background:transparent;color:var(--sw-seg-fg,#64748b);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;transition:background-color .12s,color .12s,box-shadow .12s;white-space:nowrap}
.sw-ap-seg-b:hover:not(.on):not(.active){background:rgba(255,255,255,.55);color:#0f172a}
.sw-ap-seg-b.on,.sw-ap-seg-b.active{background:var(--sw-seg-on-bg,#ffffff);color:var(--sw-seg-on-fg,#0f172a);font-weight:600;box-shadow:var(--sw-seg-on-shadow,0 1px 2px rgba(15,23,42,.08))}
.sw-ap-seg-b:disabled{opacity:.45;cursor:not-allowed}
.sw-ap-amber-badge{height:24px;padding:0 9px;border:1px solid #fde68a;border-radius:999px;background:#fffbeb;color:#b45309;font:inherit;font-size:11.5px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;white-space:nowrap;transition:background-color .12s}
.sw-ap-amber-badge:hover{background:#fef3c7}
.sw-ap-zoom{display:inline-flex;align-items:center;gap:1px}
.sw-ap-zoom .sw-tb-selbtn.sw-ap-zsel-bare{height:26px;padding:0 6px;border:none;border-radius:6px;background:transparent;color:#334155;font:inherit;font-size:12.5px;font-weight:500;box-shadow:none;gap:3px}
.sw-ap-zoom .sw-tb-selbtn.sw-ap-zsel-bare:hover:not(:disabled){background:#f1f5f9;border-color:transparent;color:#0f172a}
.sw-ap-zoom .sw-tb-selbtn.sw-ap-zsel-bare.on{background:#eff6ff;border-color:transparent;color:#1d4ed8}
.sw-ap-btn{height:28px;min-height:28px;padding:0 10px;border:1px solid #e2e8f0;border-radius:7px;background:#fff;color:#334155;font:inherit;font-size:12.5px;font-weight:500;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:5px;box-shadow:none;transition:background-color .12s,border-color .12s,color .12s;white-space:nowrap;box-sizing:border-box}
.sw-ap-btn:hover:not(:disabled){background:#f8fafc;border-color:#cbd5e1;color:#0f172a}
.sw-ap-btn.on{background:var(--sw-btn-on-bg);border-color:var(--sw-btn-on-bd);color:var(--sw-btn-on-fg);font-weight:600}
.sw-ap-btn:disabled{opacity:.45;cursor:not-allowed}
.sw-ap-btn svg{flex:none}
.sw-ap-fmtbox{display:inline-flex;align-items:center;height:28px;padding:0 6px 0 8px;border:1px solid #e2e8f0;border-radius:7px;background:#fff;box-sizing:border-box;font-family:var(--sw-font-sans);font-size:12.5px;line-height:1;transition:border-color .12s}
.sw-ap-fmtbox:hover{border-color:#cbd5e1}
.sw-ap-fmtlbl{display:inline-flex;align-items:center;height:14px;font-family:inherit;font-size:12.5px;font-weight:400;line-height:1;color:var(--sw-mut,#64748b);padding-right:7px;margin-right:2px;border-right:1px solid #e2e8f0;white-space:nowrap;flex:none}
.sw-ap-fmtbox .sw-flt-dropwrap{display:inline-flex;align-items:center;height:100%}
.sw-ap-fmtbox .sw-tb-selbtn.sw-ap-fmtsel{display:inline-flex;align-items:center;height:24px;max-width:156px;padding:0 6px;border:none;border-radius:5px;background:transparent;color:#334155;font-family:inherit;font-size:12.5px;font-weight:500;line-height:1;box-shadow:none;gap:4px}
.sw-ap-fmtbox .sw-tb-selbtn-lbl,
.sw-ap-fmtbox .sw-tb-selbtn-caret{display:inline-flex;align-items:center;line-height:1}
.sw-ap-fmtbox .sw-tb-selbtn.sw-ap-fmtsel:hover:not(:disabled),
.sw-ap-fmtbox .sw-tb-selbtn.sw-ap-fmtsel.on{background:#f1f5f9;border-color:transparent;color:#0f172a}
.sw-ap-fmtbox .sw-tb-selbtn.sw-ap-fmtsel:disabled{opacity:.5;cursor:not-allowed}
.sw-ap-fmtcust{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:24px;padding:0 7px;margin-left:3px;border:none;border-left:1px solid #e2e8f0;border-radius:0 5px 5px 0;background:transparent;color:#2563eb;font-family:inherit;font-size:12.5px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;flex:none;box-sizing:border-box;transition:background-color .12s,color .12s}
.sw-ap-fmtcust:hover:not(:disabled){background:#eff6ff;color:#1d4ed8}
.sw-ap-fmtcust.has-custom{color:#1d4ed8;font-weight:500}
.sw-ap-fmtcust:disabled{opacity:.45;cursor:not-allowed}
.sw-ap-fmtdot{display:inline-block;width:6px;height:6px;border-radius:999px;background:#2563eb;flex:none}
.sw-asm-fmtcust{display:inline-flex;align-items:center;gap:4px;flex:none}
.sw-asm-fmtcust.has-custom{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-ap-warnwrap{position:relative}
.sw-ap-warndrop{position:fixed;width:min(480px,80vw);max-height:52vh;overflow:auto;background:#fff;border:1px solid #fde68a;border-radius:8px;box-shadow:0 12px 28px rgba(15,23,42,.22);padding:8px;z-index:60;display:flex;flex-direction:column;gap:4px;white-space:normal;overflow-wrap:anywhere}
.sw-ap-warndrop-h{font-size:12px;font-weight:600;color:#b45309;padding:2px 6px 6px;border-bottom:1px solid #fef3c7}
.sw-ap-warnitem{font-size:12.5px;line-height:1.5;color:#78350f;padding:6px 8px;border-radius:6px;cursor:pointer}
.sw-ap-warnitem:hover{background:#fffbeb}
.sw-ap-warn-filters{display:flex;flex-wrap:wrap;gap:4px;padding:4px 4px 6px;border-bottom:1px solid #fef3c7}
.sw-ap-warn-flt{height:22px;padding:0 8px;border:1px solid #fde68a;border-radius:999px;background:#fffbeb;color:#92400e;font:inherit;font-size:11.5px;line-height:1;cursor:pointer;white-space:nowrap;transition:background .12s,border-color .12s,color .12s}
.sw-ap-warn-flt:hover{background:#fef3c7;border-color:#f59e0b}
.sw-ap-warn-flt.on{background:#d97706;border-color:#d97706;color:#fff;font-weight:600}
.sw-ap-pgctrl{display:inline-flex;align-items:center;gap:4px;font-size:12.5px;color:var(--sw-mut,#64748b);white-space:nowrap;font-variant-numeric:tabular-nums}
.sw-ap-pgin{width:38px;height:24px;padding:0 4px;border:1px solid #e2e8f0;border-radius:6px;text-align:center;font:inherit;font-size:12px;color:#0f172a;background:#fff}
.sw-ap-main{flex:1;min-height:0;display:flex;overflow:hidden}
.sw-ap-toc{width:268px;flex:none;background:#fff;border-right:1px solid var(--sw-line);display:flex;flex-direction:column;min-height:0}
/* 平板 / 窄屏合稿全文预览顶栏：<=1320px 折为对称双行（第 1 行标题+右侧主控/关闭固定右上角，第 2 行工具子栏左右均衡排布），<=960px 收窄目录栏 */
@media (max-width:1320px){
  .sw-ap-top{flex-wrap:wrap;row-gap:0;column-gap:8px;padding:0;height:auto;overflow:visible}
  .sw-ap-top-l{order:1;flex:0 1 auto;min-width:0;max-width:100%;gap:6px;padding:7px 0 7px 12px}
  .sw-ap-top-r{order:2;margin-left:auto;flex:none;gap:6px;padding:7px 12px 7px 0}
  .sw-ap-top-tools{order:3;flex:1 0 100%;width:100%;box-sizing:border-box;justify-content:space-between;flex-wrap:wrap;gap:6px 10px;padding:6px 12px;background:#f8fafc;border-top:1px solid #eef2f7}
  .sw-ap-top-tools-in{justify-content:space-between;gap:6px 10px}
  .sw-ap-top-c,.sw-ap-top-r-tools{flex:0 1 auto;min-width:0;max-width:100%;flex-wrap:wrap;gap:6px}
  .sw-ap-top-r-tools{margin-left:auto}
}
@media (max-width:960px){
  .sw-ap-toc{width:210px}
}
/* 移动端/平板窄屏合稿预览（<=1199px）：目录以浮层抽屉覆盖呈现，与全站 SideDrawer 共享动效与圆角，手机屏铺满视口减少边距 */
.sw-ap-main.is-toc-drawer{position:relative}
.sw-ap-toc-mask{position:absolute;inset:0;z-index:19;background:rgba(15,23,42,.38);animation:sw-sd-fade .18s ease-out}
.sw-ap-toc.is-drawer{position:absolute;top:0;bottom:0;left:0;z-index:20;width:min(280px,82vw);box-shadow:8px 0 28px rgba(15,23,42,.22);border-radius:0 12px 12px 0;animation:sw-sd-in-l .2s cubic-bezier(.22,1,.36,1)}
@media (prefers-reduced-motion:reduce){
  .sw-ap-toc-mask,.sw-ap-toc.is-drawer{animation:none}
}
@media (max-width:768px){
  .sw-ap-mask,.sw-ap-mask.is-fullscreen{padding:0}
  .sw-ap-dialog,.sw-ap-dialog.is-fullscreen{width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0}
  .sw-ap-top{padding-top:env(safe-area-inset-top, 0px)}
  .sw-ap-top-l{padding:6px 0 6px 10px;gap:5px}
  .sw-ap-top-r{padding:6px 10px 6px 0;gap:5px}
  .sw-ap-top-tools{flex-wrap:nowrap;justify-content:flex-start;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none;gap:6px;padding:5px 10px}
  .sw-ap-top-tools-in{justify-content:flex-start;gap:6px}
  .sw-ap-top-tools.has-overflow .sw-ap-top-tools-in{padding:0 18px}
  .sw-ap-top-tools .sw-hscroll-fade{width:22px}
  .sw-ap-top-tools .sw-hscroll-fade.left{padding-left:2px}
  .sw-ap-top-tools .sw-hscroll-fade.right{padding-right:2px}
  .sw-ap-top-tools .sw-hscroll-arrow{width:14px;height:14px;font-size:10px}
  .sw-ap-top-tools::-webkit-scrollbar{display:none}
  .sw-ap-hf-pop{left:8px;right:8px;width:auto;max-width:calc(100vw - 16px)}
  .sw-ap-top-c,.sw-ap-top-r-tools{flex:none;max-width:none;flex-wrap:nowrap;gap:6px}
  .sw-ap-top-r-tools{margin-left:0}
  .sw-ap-toc.is-drawer{padding-bottom:env(safe-area-inset-bottom, 0px)}
  .sw-ap-canvas{padding:12px 10px calc(32px + env(safe-area-inset-bottom, 0px))}
  /* 手机端单节点编辑页：100% 原生满屏贴合软键盘（visualViewport / 100dvh）+ 极简单行顶栏 + 全宽流式画布 */
  .sw-sheetwrap.sw-artedit-fullwrap{padding:0}
  .sw-sheet.sw-sheet-artedit{width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0;border:none}
  .sw-sheet.sw-sheet-artedit>.sw-sheet-h{min-height:44px;padding:calc(6px + env(safe-area-inset-top, 0px)) 10px 6px 12px;gap:6px;flex-wrap:nowrap}
  .sw-ap-editmask{padding:0}
  .sw-ap-editbox{width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0;border:none}
  .sw-sheetwrap.sw-artedit-fullwrap,.sw-ap-editmask{position:fixed;left:0;right:0;top:var(--sw-vv-top,0px);bottom:auto;height:var(--sw-vv-h,100dvh);max-height:var(--sw-vv-h,100dvh);align-items:stretch;justify-content:stretch;box-sizing:border-box}
  .sw-sheetwrap.sw-artedit-fullwrap>.sw-sheet.sw-sheet-artedit,.sw-ap-editmask>.sw-ap-editbox{height:100%;max-height:100%}
  .sw-sheetwrap.sw-artedit-fullwrap.is-vv-kb>.sw-sheet.sw-sheet-artedit>.sw-sheet-h{padding-top:6px}
  .sw-sheet.sw-sheet-artedit .sw-edhead-acts,.sw-ap-editbox .sw-edhead-acts{gap:5px;flex-wrap:nowrap;flex:none}
  .sw-sheet.sw-sheet-artedit .sw-edhead-acts .sw-edseg,.sw-ap-editbox .sw-edhead-acts .sw-edseg{height:var(--sw-bar-h,32px);padding:2px;flex:none}
  .sw-sheet.sw-sheet-artedit .sw-edhead-acts .sw-edseg-b,.sw-ap-editbox .sw-edhead-acts .sw-edseg-b{height:28px;padding:0 8px;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap}
  .sw-sheet.sw-sheet-artedit .sw-edhead-acts .sw-mini,.sw-sheet.sw-sheet-artedit .sw-edhead-acts .sw-btn,.sw-ap-editbox .sw-edhead-acts .sw-mini,.sw-ap-editbox .sw-edhead-acts .sw-btn{height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);white-space:nowrap;flex-shrink:0}
  .sw-artedit-mob-find,.sw-artedit-mob-rep{padding:0 8px}
  .sw-artedit-mob-save{padding:0 10px}
  .sw-sheet.sw-sheet-artedit .sw-art-editmodal,.sw-ap-editbox .sw-art-editmodal{padding:0;gap:0}
  .sw-ed-ribbon{margin:0;padding:0 8px;gap:6px}
  .sw-ap-ribbon{padding:0 8px;gap:6px}
  .sw-sheet.sw-sheet-artedit .sw-edbar,.sw-ap-editbox .sw-edbar{border-left:none;border-right:none;border-top:none;border-radius:0;padding:5px 10px;flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch;scrollbar-width:none}
  .sw-sheet.sw-sheet-artedit .sw-edbar::-webkit-scrollbar,.sw-ap-editbox .sw-edbar::-webkit-scrollbar{display:none}
  .sw-edpane-prev.is-paper-canvas{scrollbar-gutter:auto}
  .sw-sheet.sw-sheet-artedit .sw-edpane-prev,.sw-sheet.sw-sheet-artedit .sw-edpane-prev.is-paper-canvas,.sw-ap-editbox .sw-edpane-prev,.sw-ap-editbox .sw-edpane-prev.is-paper-canvas{background:#fff;border:none;border-radius:0;padding:12px 16px calc(24px + env(safe-area-inset-bottom, 0px))}
}
/* 平板/触控设备软键盘弹出时，单节点编辑弹窗同步贴合 visualViewport，防止顶栏被挤出视口或光标被键盘遮挡 */
.sw-sheetwrap.sw-artedit-fullwrap.is-vv-kb,.sw-ap-editmask.is-vv-kb{position:fixed;left:0;right:0;top:var(--sw-vv-top,0px);bottom:auto;height:var(--sw-vv-h,100dvh);max-height:var(--sw-vv-h,100dvh);padding:0;align-items:stretch;justify-content:stretch;box-sizing:border-box}
.sw-sheetwrap.sw-artedit-fullwrap.is-vv-kb>.sw-sheet.sw-sheet-artedit,.sw-ap-editmask.is-vv-kb>.sw-ap-editbox{width:100vw;max-width:100vw;height:100%;max-height:100%;border-radius:0;border:none}
.sw-ap-toc-h{padding:8px 10px 8px 12px;font-size:13px;font-weight:650;color:var(--sw-ink);border-bottom:1px solid var(--sw-line);background:#f8fafc;flex:none;display:flex;align-items:center;justify-content:space-between;gap:6px}
.sw-ap-toc-ht{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-ap-toc-hacts{display:inline-flex;align-items:center;gap:4px;flex:none}
.sw-ap-toc-hbtn{border:1px solid #cbd5e1;background:#fff;color:var(--sw-ink2,#475569);border-radius:4px;padding:1px 6px;font:inherit;font-size:11px;font-weight:500;line-height:1.45;cursor:pointer;white-space:nowrap}
.sw-ap-toc-hbtn:hover:not(:disabled){background:#f8fafc;border-color:#cbd5e1;color:#0f172a}
.sw-ap-toc-hbtn:disabled{opacity:.45;cursor:not-allowed}
.sw-ap-toc-b{flex:1;min-height:0;overflow:auto;padding:6px 4px}
.sw-ap-toc-spacer{width:100%;flex:none;pointer-events:none}
.sw-ap-toci{display:flex;align-items:center;gap:5px;padding:4px 8px 4px 6px;border-radius:6px;font-size:12.5px;line-height:1.45;color:var(--sw-ink);cursor:pointer}
.sw-ap-toci.is-virtual{height:28px;box-sizing:border-box}
.sw-ap-toci:hover{background:#eff6ff}
.sw-ap-toci.on{background:#dbeafe;color:#1d4ed8;font-weight:600}
.sw-ap-toc-caret{flex:none;width:16px;height:18px;padding:0;border:none;background:transparent;color:var(--sw-mut,#64748b);font:inherit;font-size:11px;line-height:1;display:inline-flex;align-items:center;justify-content:center;border-radius:4px;cursor:pointer}
.sw-ap-toc-caret:hover{background:#dbeafe;color:#1d4ed8}
.sw-ap-toc-caret-sp{flex:none;width:16px;height:18px;display:inline-block}
.sw-ap-tocilbl{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-ap-dot{width:7px;height:7px;border-radius:50%;flex:none}
.sw-ap-dot.ok{background:#22c55e}
.sw-ap-dot.unconf{background:#f59e0b}
.sw-ap-dot.empty{background:#cbd5e1}
.sw-ap-dot.sys{background:#3b82f6}
.sw-ap-toci-sys{font-weight:600}
.sw-ap-toc-sep{height:1px;background:var(--sw-line);margin:5px 8px}
.sw-ap-canvas-wrap{position:relative;flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.sw-ap-canvas{flex:1;min-width:0;min-height:0;overflow:auto;overflow-anchor:none;padding:22px 24px 48px;box-sizing:border-box;background:var(--sw-paper-stage,#ebeef3)}
.sw-ap-canvas.inline-loading{cursor:progress}
.sw-ap-inline-loading-pill{position:absolute;top:10px;left:50%;transform:translateX(-50%);z-index:35;pointer-events:none;padding:4px 12px;border-radius:999px;background:rgba(15,23,42,.78);color:#fff;font-size:12px;box-shadow:0 4px 14px rgba(15,23,42,.18);font-family:var(--sw-font-sans)}
.sw-ap-iconbtn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;font-size:15px}
.sw-ap-iconbtn.on{background:#eff6ff;color:#1d4ed8;border-color:#93c5fd}
.sw-ap-toc-toggle{background:rgba(37,99,235,.07);border-color:#bfdbfe;color:#2563eb}
.sw-ap-toc-toggle:hover:not(:disabled){background:#dbeafe;border-color:#60a5fa;color:#1d4ed8}
.sw-ap-toc-toggle.on{background:#eff6ff;border-color:#60a5fa;color:#2563eb;box-shadow:0 0 0 1px rgba(37,99,235,.10)}
.sw-ap-findbar{position:absolute;top:10px;right:18px;z-index:35;background:#fff;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 8px 24px rgba(15,23,42,.15);padding:6px 8px;display:flex;flex-direction:column;gap:6px;font-family:var(--sw-font-sans);font-size:12.5px}
.sw-ap-findrow{display:flex;align-items:center;gap:4px}
.sw-ap-findin{width:190px;height:28px;padding:0 8px;border:1px solid #cbd5e1;border-radius:6px;font-size:12.5px;color:#0f172a;outline:none;box-sizing:border-box}
.sw-ap-findin:focus{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.15)}
.sw-ap-findcnt{min-width:44px;text-align:center;font-size:12px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums}
.sw-ap-findcnt.none{color:#b91c1c}
.sw-ap-findbar .sw-x{width:28px;height:28px;min-width:28px;min-height:28px;font-size:16px}
.sw-ap-findbar .sw-mini.on{background:rgba(37,99,235,.12);border-color:transparent;color:#1d4ed8;box-shadow:none}
.sw-ap-findbar .sw-mini.on:hover:not(:disabled){background:rgba(37,99,235,.18);border-color:transparent;color:#1d4ed8}
.sw-ap-findbar .sw-mini.pri:not(:disabled){background:var(--sw-pri-bg);border-color:var(--sw-pri-bg);color:#ffffff}
.sw-ap-findbar .sw-mini.pri:hover:not(:disabled){background:var(--sw-pri-hov);border-color:var(--sw-pri-hov);color:#ffffff}
@media (max-width:768px){
  .sw-ap-findbar{left:8px;right:8px;top:8px;width:auto;max-width:calc(100% - 16px);box-sizing:border-box}
  .sw-ap-findrow{flex-wrap:wrap;gap:5px}
  .sw-ap-findin{flex:1 1 120px;width:auto;min-width:0}
}
.sw-ap-findbtn{min-width:24px;height:24px;padding:0 5px;border:1px solid transparent;border-radius:5px;background:transparent;color:#334155;cursor:pointer;font-size:12px;display:inline-flex;align-items:center;justify-content:center}
.sw-ap-findbtn:hover:not(:disabled){background:#f1f5f9;color:#0f172a}
.sw-ap-findbtn:disabled{opacity:.4;cursor:not-allowed}
.sw-ap-findbtn.on{background:#eff6ff;color:#1d4ed8;border-color:#93c5fd;font-weight:600}
.sw-ap-mark{background:#fef08a;color:inherit;border-radius:2px;padding:0 1px}
.sw-ap-mark.cur{background:#fb923c;color:#fff;box-shadow:0 0 0 1px #ea580c}
@keyframes sw-polish-pulse{0%,100%{background:#dbeafe;box-shadow:0 0 0 1px rgba(147,197,253,.85)}50%{background:#bfdbfe;box-shadow:0 0 0 2px rgba(59,130,246,.35)}}
@keyframes sw-ap-anchor-pulse-kf{0%{background-color:rgba(59,130,246,.22);box-shadow:0 0 0 3px rgba(59,130,246,.32)}45%{background-color:rgba(59,130,246,.14);box-shadow:0 0 0 2px rgba(59,130,246,.22)}100%{background-color:transparent;box-shadow:0 0 0 0 rgba(59,130,246,0)}}
@keyframes sw-ap-page-anchor-pulse-kf{0%{box-shadow:0 3px 14px rgba(15,23,42,.14),0 0 0 3px rgba(59,130,246,.45)}45%{box-shadow:0 3px 14px rgba(15,23,42,.14),0 0 0 2px rgba(59,130,246,.28)}100%{box-shadow:0 3px 14px rgba(15,23,42,.14),0 0 0 1px rgba(15,23,42,.06)}}
.sw-ap-anchor-pulse{border-radius:3px;animation:sw-ap-anchor-pulse-kf 1.2s ease-out both}
.sw-ap-page.sw-ap-anchor-pulse{animation:sw-ap-page-anchor-pulse-kf 1.2s ease-out both}
.sw-polish-lock{background:#dbeafe;border:1px solid #93c5fd;border-radius:3px;padding:0 2px;color:inherit;box-decoration-break:clone;-webkit-box-decoration-break:clone}
.sw-polish-lock.is-busy{animation:sw-polish-pulse 1.6s ease-in-out infinite}
.sw-polish-lock-tag{display:inline-flex;align-items:center;gap:4px;margin-left:4px;padding:0 5px;border-radius:999px;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;font-size:11px;line-height:1.5;vertical-align:middle;font-family:var(--sw-font-sans);font-weight:500;text-indent:0}
.sw-polish-lock-tag .sw-spin{width:10px;height:10px;border-width:1.5px}
.sw-ap-canvas.edit-mode .sw-ap-page.cover-page:not(.editing):hover{box-shadow:0 4px 16px rgba(15,23,42,.16),0 0 0 1px rgba(148,163,184,.45)}
.sw-ap-canvas.edit-mode .sw-ap-page [data-node-id]:not([data-node-id="__cover__"]):hover{outline:none}
.sw-ap-canvas.edit-mode .sw-ap-page [data-block-idx].sw-ap-p,.sw-ap-canvas.edit-mode .sw-ap-page [data-block-idx].sw-ap-h,.sw-ap-canvas.edit-mode .sw-ap-page [data-block-idx].sw-ap-cap,.sw-ap-canvas.edit-mode .sw-ap-page [data-block-idx].sw-ap-emptysec{cursor:text}
.sw-ap-inline-node.sw-ap-inline-blk{margin:0;padding:0}
.sw-ap-state{margin:60px auto;max-width:460px;padding:18px 20px;border-radius:10px;background:#fff;border:1px solid var(--sw-line);text-align:center;color:var(--sw-mut);font-size:13.5px}
.sw-ap-state.err{color:#b91c1c;border-color:#fecaca;background:#fef2f2}
.sw-ap-pages{overflow-anchor:none}
.sw-ap-pages.mode-single{display:flex;flex-direction:column;align-items:center;gap:20px}
.sw-ap-pages.mode-double{display:grid;grid-template-columns:repeat(2,auto);justify-content:center;gap:20px}
.sw-ap-pages.mode-multi{display:flex;flex-wrap:wrap;justify-content:center;align-items:flex-start;gap:18px}
.sw-ap-page-slot{position:relative;flex:none}
.sw-ap-page-slot.editing{max-width:100%}
.sw-ap-vspacer{flex:none;pointer-events:none;overflow-anchor:none}
.sw-ap-vspacer.is-multi{flex-basis:100%;grid-column:1/-1}
.sw-ap-pagegap{position:relative;z-index:6;display:flex;align-items:center;justify-content:center;height:20px;margin:-20px 0;max-width:100%;user-select:none;font-family:var(--sw-font-sans)}
.sw-ap-pagegap::before{content:"";position:absolute;left:12px;right:12px;top:50%;border-top:1px dashed transparent;pointer-events:none;transition:border-color .15s}
.sw-ap-pagegap.is-explicit::before{border-top-color:rgba(148,163,184,.55)}
.sw-ap-pagegap.is-explicit.is-section::before{border-top-color:rgba(59,130,246,.45)}
.sw-ap-pagegap.is-auto .sw-ap-pagegap-pill{opacity:0;pointer-events:none;transform:scale(.96);transition:opacity .15s ease,transform .15s ease}
.sw-ap-pagegap.is-auto:hover::before,.sw-ap-pagegap.is-auto:focus-within::before,.sw-ap-pagegap.is-auto.is-open::before{border-top-color:rgba(59,130,246,.35)}
.sw-ap-pagegap.is-auto:hover .sw-ap-pagegap-pill,.sw-ap-pagegap.is-auto:focus-within .sw-ap-pagegap-pill,.sw-ap-pagegap.is-auto.is-open .sw-ap-pagegap-pill{opacity:1;pointer-events:auto;transform:scale(1)}
.sw-ap-pagegap-pill{position:relative;z-index:1;display:inline-flex;align-items:center;gap:5px;padding:2px 9px;border-radius:999px;background:rgba(255,255,255,.96);border:1px solid #cbd5e1;box-shadow:0 2px 8px rgba(15,23,42,.1);font-size:11.5px;color:#334155}
.sw-ap-pagegap.is-section .sw-ap-pagegap-pill{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-ap-pagegap-lbl{font-weight:600;white-space:nowrap}
.sw-ap-pagegap-btn{height:20px;padding:0 7px;border:1px solid transparent;border-radius:999px;background:transparent;color:inherit;font:inherit;font-size:11.5px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center}
.sw-ap-pagegap-btn:hover{background:rgba(37,99,235,.1);color:#1d4ed8}
.sw-ap-pagegap-btn.danger{color:#dc2626}
.sw-ap-pagegap-btn.danger:hover{background:#fee2e2;color:#b91c1c}
.sw-ap-pages.mode-multi .sw-ap-page-slot.is-fullrow-editing,.sw-ap-pages.mode-multi .sw-ap-inline-cover-slot{flex-basis:100%;display:flex;flex-direction:column;align-items:center}
.sw-ap-pages.mode-double .sw-ap-page-slot.is-fullrow-editing,.sw-ap-pages.mode-double .sw-ap-inline-cover-slot{grid-column:1/-1;justify-self:center}
.sw-ap-page-slot-anchor{position:relative;flex:none}
.sw-ap-badges{z-index:8;right:10px;max-width:calc(100% - 20px);box-sizing:border-box}
.sw-ap-badges .sw-covbadge{flex-shrink:0}
.sw-ap-badges.is-compact{top:5px;right:6px;gap:4px;max-width:calc(100% - 12px)}
.sw-ap-badges.is-compact .sw-covbadge{padding:1px 6px;font-size:11px}
.sw-ap-badges.is-hover-acts .sw-ap-pageact{opacity:0;pointer-events:none;transition:opacity .15s ease}
.sw-ap-badges.is-hover-all{opacity:0;transition:opacity .15s ease}
.sw-ap-badges.is-hover-all .sw-ap-pageact{pointer-events:none}
.sw-ap-page-slot:hover .sw-ap-badges.is-hover-all,.sw-ap-page-slot:focus-within .sw-ap-badges.is-hover-all{opacity:1}
.sw-ap-page-slot:hover .sw-ap-badges .sw-ap-pageact,.sw-ap-page-slot:focus-within .sw-ap-badges .sw-ap-pageact{opacity:1;pointer-events:auto}
.sw-ap-page{position:absolute;top:0;left:0;transform-origin:top left;background:#fff;box-shadow:0 3px 14px rgba(15,23,42,.14),0 0 0 1px rgba(15,23,42,.06);border-radius:2px;box-sizing:border-box;overflow:hidden;color:#111827;font-family:"SimSun","宋体","Noto Serif SC",serif}
.sw-ap-page.editing{position:absolute;top:0;left:0;transform-origin:top left;height:auto;overflow:visible;background-color:#fff;background-image:repeating-linear-gradient(to bottom,transparent 0,transparent 1122px,rgba(148,163,184,.25) 1122px,rgba(148,163,184,.25) 1123px);background-position:0 0;box-shadow:0 3px 14px rgba(15,23,42,.14),0 0 0 1px rgba(15,23,42,.06)}
.sw-ap-page.editing:has(.sw-be-sheet),.sw-ap-page.editing.has-sheets{background:transparent;background-image:none;box-shadow:none}
.sw-ap-page.editing:has(.sw-be-sheet)>.sw-ap-page-in,.sw-ap-page.editing.has-sheets>.sw-ap-page-in{padding:0 !important}
.sw-ap-page.editing:has(.sw-be-sheet)>.sw-ap-page-in>.sw-ap-hdr,.sw-ap-page.editing.has-sheets>.sw-ap-page-in>.sw-ap-hdr{z-index:4}
.sw-ap-pre-sheet{width:100%;box-sizing:border-box;background:#fff;border-radius:2px 2px 0 0;box-shadow:0 -1px 0 1px rgba(15,23,42,.06),0 3px 14px rgba(15,23,42,.14)}
.sw-ap-pre-sheet+.sw-ap-inline-node .sw-be-sheet:first-child:not(.standalone-img){padding-top:0 !important;border-top-left-radius:0;border-top-right-radius:0}
.sw-ap-pre-sheet:has(+.sw-ap-inline-node .sw-be-sheets>.sw-be-sheet.standalone-img:first-child){border-radius:2px;margin-bottom:16px}
.sw-ap-page.editing .sw-ap-page-in{height:auto;min-height:inherit}
.sw-ap-page.editing .sw-ap-body{overflow:visible}
.sw-ap-page.editing .sw-ap-ftr{position:static;margin-top:24px}
.sw-ap-page.editing.is-standalone-fixed{background-image:none}
.sw-ap-page.editing.is-standalone-fixed .sw-ap-page-in{height:100%}
.sw-ap-page.editing.is-standalone-fixed .sw-ap-ftr{position:absolute;margin-top:0}
.sw-ap-inline-cover-slot{flex:none;max-width:100%;display:flex;flex-direction:column;align-items:center;gap:10px}
.sw-ap-inline-cover-inner{width:100%;max-width:100%;display:flex;flex-direction:column;gap:10px}
.sw-ap-inline-cover-inner .sw-covdesk{background:transparent;border:none;border-radius:0;padding:0;width:100%}
.sw-ap-inline-node{position:relative;margin:0;padding:0;border:none;outline:none;background:transparent}
.sw-ap-node-bar{position:absolute;top:-30px;right:0;z-index:18;display:inline-flex;align-items:center;gap:4px;padding:2px 4px;background:rgba(255,255,255,.96);border:1px solid #cbd5e1;border-radius:999px;box-shadow:0 4px 12px rgba(15,23,42,.14);font-family:var(--sw-font-sans);text-indent:0}
.sw-ap-node-act{height:24px;min-height:24px;padding:0 8px;border-radius:999px;font-size:12px;line-height:1;white-space:nowrap}
@media (pointer:coarse),(max-width:1024px){
  .sw-ap-node-bar{top:-36px;padding:3px 5px;gap:5px}
  .sw-ap-node-act{min-height:32px;height:32px;min-width:32px;padding:0 10px;font-size:12.5px}
  .sw-be-bar .sw-be-polish-btn,.sw-be-bar .sw-be-more-btn{min-height:32px;min-width:32px;padding:0 9px}
}
.sw-ap-inline-node .sw-be{display:block;gap:0}
.sw-ap-inline-bar-err{color:#dc2626;font-size:12px;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-ap-page.cover-page .sw-covpage{position:relative;top:auto;left:auto;width:100%;min-height:100%;height:100%;transform:none}
.sw-ap-page.cover-page .sw-covimg{margin:4px 0}
.sw-ap-page.cover-page .sw-covimg img{max-height:23.5cm;max-width:100%;object-fit:contain}
.sw-ap-page.cover-page .sw-covpage.landscape .sw-covimg img{max-height:15.2cm;max-width:100%;object-fit:contain}
.sw-ap-page-in{position:relative;width:100%;height:100%;box-sizing:border-box;display:flex;flex-direction:column}
.sw-ap-pagebadge{position:absolute;top:10px;right:14px;z-index:2;pointer-events:none;display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;font-family:var(--sw-font-sans);font-size:11px;font-weight:600;line-height:1.4}
.sw-ap-hdr{position:absolute;top:57px;left:120px;right:120px;font-size:9pt;color:#4b5563;border-bottom:1px solid #cbd5e1;padding-bottom:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-ap-ftr{position:absolute;bottom:48px;left:120px;right:120px;font-size:9pt;color:#4b5563;text-align:center}
.sw-ap-toctitle{font-size:16pt;font-weight:700;text-align:center;margin:6px 0 18px;font-family:"SimHei","黑体","Microsoft YaHei",sans-serif}
.sw-ap-toclist{display:flex;flex-direction:column;gap:6px}
.sw-ap-tocrow{display:flex;align-items:baseline;gap:6px;cursor:pointer;padding:2px 4px;border-radius:4px;font-size:11.5pt;line-height:1.5;font-weight:400}
.sw-ap-tocrow.lv1{font-weight:700}
.sw-ap-tocrow.sw-ap-tocrow-sub{font-weight:400;padding-left:0}
.sw-ap-tocrow:hover{background:#eff6ff;color:#1d4ed8}
.sw-ap-toctxt{flex:none;max-width:85%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-ap-tocdots{flex:1;border-bottom:1px dotted #94a3b8;min-width:16px}
.sw-ap-tocpg{flex:none;font-variant-numeric:tabular-nums;color:var(--sw-ink2,#475569)}
.sw-ap-body{flex:1;min-height:0;overflow:hidden}
.sw-ap-h{position:relative;font-family:"SimHei","黑体","Microsoft YaHei",sans-serif;line-height:1.45;border-radius:4px;transition:background .25s}
.sw-ap-h.hl{background:#fef08a;box-shadow:0 0 0 4px #fef08a}
.sw-ap-h-editable{cursor:text}
.sw-ap-h-editable:hover{background:rgba(37,99,235,.06);outline:1px dashed #60a5fa;outline-offset:2px}
.sw-ap-h.sw-ap-h-editing{display:flex;align-items:baseline;gap:6px;width:100%;box-sizing:border-box}
.sw-ap-h.sw-ap-h-editing>.sw-ap-h-num{flex:none;white-space:nowrap}
.sw-ap-h-input{font:inherit;color:inherit;text-align:inherit;background:#fff;border:1px solid #60a5fa;border-radius:4px;flex:1;min-width:0;width:100%;max-width:100%;padding:2px 8px;line-height:1.45;height:auto;outline:none;box-shadow:0 0 0 2px rgba(37,99,235,.15);box-sizing:border-box}
.sw-ap-unconf{display:inline-block;margin-left:8px;padding:1px 6px;border-radius:4px;background:#fef3c7;border:1px solid #fde68a;color:#b45309;font-size:10px;font-weight:600;vertical-align:middle;font-family:system-ui,sans-serif}
.sw-ap-emptysec{font-size:11pt;color:#94a3b8;font-style:italic;margin:4px 0 10px;font-family:system-ui,sans-serif}
.sw-ap-p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.sw-ap-fig{margin:6px 0;text-align:center}
.sw-ap-svghit{display:inline-flex;align-items:center;gap:4px;margin-top:4px;padding:2px 8px;border-radius:999px;font-family:var(--sw-font-sans);font-size:11.5px;line-height:1.4;background:#fef08a;color:#854d0e;border:1px solid #facc15;font-weight:600}
.sw-ap-svghit.cur{background:#f97316;color:#fff;border-color:#ea580c;box-shadow:0 0 0 2px rgba(249,115,22,.28)}
.sw-ap-img{width:100%;max-width:100%;height:auto;max-height:760px;object-fit:contain;display:block;margin:0 auto;border:none;border-radius:0;background:transparent}
.sw-ap-page.landscape .sw-ap-img{max-height:520px}
.sw-ap-page.a3 .sw-ap-img{max-height:1360px}
.sw-ap-page.a3.landscape .sw-ap-img{max-height:900px}
.sw-ap-inline-node .sw-md-img{width:100%;max-width:100%;height:auto;max-height:760px;object-fit:contain;display:block;margin:0 auto}
.sw-ap-page.landscape .sw-ap-inline-node .sw-md-img{max-height:520px}
.sw-ap-inline-node .sw-be-sheet.a3 .sw-md-img,.sw-ap-page.landscape .sw-ap-inline-node .sw-be-sheet.a3 .sw-md-img,.sw-ap-page.a3 .sw-ap-inline-node .sw-md-img{max-height:1360px}
.sw-ap-inline-node .sw-be-sheet.a3.landscape .sw-md-img,.sw-ap-page.landscape .sw-ap-inline-node .sw-be-sheet.a3.landscape .sw-md-img,.sw-ap-page.a3.landscape .sw-ap-inline-node .sw-md-img{max-height:900px}
.sw-detail:not(.wide) .sw-md-img{max-height:360px !important}
.sw-ap-cap{font-size:10.5pt;color:#111827;text-align:center;margin:4px 0 2px;font-family:"SimHei","黑体","Microsoft YaHei",sans-serif}
.sw-ap-tblbox{margin:6px 0}
.sw-ap-tblbox .sw-ap-cap{margin:0 0 4px}
.sw-ap-tbl{width:100%;border-collapse:collapse;font-family:"SimSun","宋体","Noto Serif SC",serif;font-size:10.5pt;line-height:1.438;color:#111827}
.sw-ap-tbl th,.sw-ap-tbl td{border:1px solid #475569;padding:3pt 5.4pt;vertical-align:middle;word-break:break-word;white-space:pre-wrap}
.sw-ap-tbl th{background:#f1f5f9;font-weight:700;text-align:center}
.sw-ap-tbl.borderless th,.sw-ap-tbl.borderless td{border:none;background:transparent;padding:2pt 4pt}
.sw-ap-tbl.threeline{border-bottom:1.5px solid #111827}
.sw-ap-tbl.threeline th,.sw-ap-tbl.threeline td{border:none;background:transparent}
.sw-ap-tbl.threeline tbody tr:first-child th,.sw-ap-tbl.threeline tbody tr:first-child td{border-top:1.5px solid #111827;border-bottom:1px solid #111827}
.sw-ap-ctx{position:fixed;z-index:60;min-width:184px;background:#fff;border:1px solid var(--sw-line);border-radius:8px;box-shadow:0 12px 30px rgba(15,23,42,.22);padding:4px;display:flex;flex-direction:column;gap:2px}
.sw-ap-ctx-item{width:100%;text-align:left;border:none;background:transparent;padding:7px 10px;border-radius:6px;font:inherit;font-size:13px;color:var(--sw-ink);cursor:pointer;display:flex;align-items:center;gap:6px}
.sw-ap-ctx-item:hover:not(:disabled){background:#eff6ff;color:#1d4ed8}
.sw-ap-ctx-item:disabled{opacity:.45;cursor:not-allowed}
.sw-ap-polish{position:fixed;z-index:10010;width:min(460px,92vw);max-height:78vh;overflow-y:auto;background:#fff;color:var(--sw-ink,#15171c);border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 14px 36px rgba(15,23,42,.24);padding:10px 12px;display:flex;flex-direction:column;gap:8px;box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif}
.sw-ap-polish-hd{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:650;color:var(--sw-ink,#15171c);cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;padding:1px 0}
.sw-ap-polish.is-dragging .sw-ap-polish-hd{cursor:grabbing}
.sw-ap-polish-grip{color:#94a3b8;font-size:12px;line-height:1;letter-spacing:-1px;flex:none}
.sw-ap-polish .sw-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);padding:0 12px;border:1px solid var(--sw-btn-bd,#e2e8f0);border-radius:7px;background:var(--sw-btn-bg,#ffffff);color:var(--sw-btn-fg,#334155);font:inherit;font-size:12.5px;font-weight:500;line-height:1;white-space:nowrap;flex-shrink:0;box-sizing:border-box;cursor:pointer;box-shadow:none}
.sw-ap-polish .sw-btn:hover:not(:disabled){background:var(--sw-btn-hov-bg,#f8fafc);border-color:var(--sw-btn-hov-bd,#cbd5e1);color:var(--sw-btn-hov-fg,#0f172a)}
.sw-ap-polish .sw-btn.pri{background:var(--sw-pri-bg,#2563eb);border-color:var(--sw-pri-bg,#2563eb);color:#fff;font-weight:600}
.sw-ap-polish .sw-btn.pri:hover:not(:disabled){background:var(--sw-pri-hov,#1d4ed8);border-color:var(--sw-pri-hov,#1d4ed8);color:#fff}
.sw-ap-polish .sw-btn:disabled,.sw-ap-polish .sw-btn.pri:disabled{background:var(--sw-btn-off-bg,#f1f5f9);border-color:var(--sw-btn-off-bd,#e2e8f0);color:var(--sw-btn-off-fg,#94a3b8);opacity:.55;cursor:not-allowed}
@media (max-width:768px){
  .sw-ap-polish:not(.is-dragged){left:8px !important;right:8px !important;bottom:max(8px,env(safe-area-inset-bottom)) !important;top:auto !important;width:auto !important;max-width:none;max-height:76dvh;max-height:min(76dvh,calc(var(--sw-vv-h,100dvh) - 16px));overflow-y:auto;border-radius:14px;transform:translateY(calc(-1 * var(--sw-kb-bottom,0px)))}
  .sw-ap-polish.is-dragged{width:min(460px,calc(100vw - 16px));max-height:min(76dvh,calc(var(--sw-vv-h,100dvh) - 16px));overflow-y:auto;right:auto;bottom:auto;transform:none}
}
.sw-ap-polish-chips{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.sw-ap-polish-chip{height:24px;padding:0 9px;border:1px solid #dbeafe;border-radius:999px;background:#eff6ff;color:#1d4ed8;font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
.sw-ap-polish-chip:hover:not(:disabled){background:#dbeafe;border-color:#93c5fd}
.sw-ap-polish-chip.on{background:#dbeafe;border-color:#3b82f6;font-weight:600}
.sw-ap-polish-chip:disabled{opacity:.45;cursor:not-allowed}
.sw-ap-polish-btnin{display:inline-flex;align-items:center;gap:5px}
.sw-ap-polish-loading{display:flex;align-items:center;gap:7px;padding:7px 10px;border-radius:7px;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;font-size:12px;font-weight:500}
.sw-ap-polish-row{display:flex;align-items:flex-start;gap:8px;width:100%;min-width:0}
.sw-ap-polish-in{flex:1;min-width:0;height:30px;padding:0 9px;border:1px solid #cbd5e1;border-radius:7px;font:inherit;font-size:12.5px;color:var(--sw-ink,#15171c);background:#fff;box-sizing:border-box}
.sw-ap-polish-in:focus{outline:none;border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.14)}
.sw-ap-polish-ta{flex:1 1 auto;min-width:0;min-height:66px;max-height:200px;padding:7px 9px;border:1px solid #cbd5e1;border-radius:7px;font:inherit;font-size:12.5px;line-height:1.5;color:var(--sw-ink,#15171c);background:#fff;box-sizing:border-box;resize:vertical;overflow-y:auto}
.sw-ap-polish-ta:focus{outline:none;border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.14)}
.sw-ap-cmt-quote{padding:6px 9px;border-left:3px solid #3b82f6;border-radius:4px;background:#f8fafc;color:var(--sw-ink2,#475569);font-size:12px;line-height:1.5;max-height:84px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}
.sw-ap-polish-diff{max-height:220px;overflow:auto;padding:8px 10px;border:1px solid #e2e8f0;border-radius:7px;background:#f8fafc;font-size:13px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;color:#111827}
.sw-ap-pol-del{background:#fee2e2;color:#b91c1c;text-decoration:line-through;border-radius:2px;padding:0 1px}
.sw-ap-pol-ins{background:#dcfce7;color:#166534;text-decoration:none;border-radius:2px;padding:0 1px}
.sw-ap-polish-pm{display:flex;flex-direction:column;gap:6px;max-height:300px;overflow:auto;padding:6px;border:1px solid #e2e8f0;border-radius:7px;background:#f8fafc}
.sw-ap-polish-pmrow{display:flex;align-items:flex-start;gap:5px}
.sw-ap-polish-ft{display:flex;align-items:center;gap:6px;justify-content:flex-end;flex-wrap:wrap;width:100%}
.sw-ap-editmask{position:fixed;inset:0;z-index:55;background:rgba(15,23,42,.52);display:flex;align-items:center;justify-content:center;padding:18px}
.sw-ap-editmask.is-fullscreen,.sw-sheetwrap.sw-artedit-fullwrap.is-fullscreen{padding:44px 0 0;-webkit-app-region:no-drag;app-region:no-drag}
.sw-ap-editbox{width:min(1320px,94vw);height:min(86vh,840px);background:#fff;border-radius:12px;box-shadow:0 24px 56px rgba(15,23,42,.36);display:flex;flex-direction:column;overflow:hidden}
.sw-ap-editbox.is-fullscreen,.sw-sheet.sw-sheet-artedit.is-fullscreen{width:100vw;max-width:100vw;height:calc(100vh - 44px);max-height:calc(100vh - 44px);border-radius:0;border-left:none;border-right:none;border-bottom:none}
.sw-ap-editft{display:flex;align-items:center;gap:8px;padding:10px 14px;border-top:1px solid var(--sw-line);background:#f8fafc;flex:none}
/* 2026-12-02：节点管理（NodeLibManager）分组折叠 / 技能徽标 / 吸顶头 / 空提示词胶囊 / 条目化自查清单 */
.sw-nlm-grp+.sw-nlm-grp{margin-top:2px}
.sw-nlm-grp-h{width:100%;max-width:100%;min-width:0;box-sizing:border-box;display:flex;align-items:center;gap:6px;padding:6px 8px;border:none;border-radius:7px;background:transparent;color:#334155;font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;text-align:left;transition:background-color .12s,color .12s}
.sw-nlm-grp-h:hover{background:#f1f5f9;color:#0f172a}
.sw-nlm-grp-h.is-open{background:#f8fafc}
.sw-nlm-grp-h.is-open:hover{background:#f1f5f9}
.sw-nlm-grp-h.is-active{color:#1d4ed8}
.sw-nlm-grp-caret{width:12px;text-align:center;font-size:11px;color:#94a3b8;flex:none;line-height:1}
.sw-nlm-grp-h.is-active .sw-nlm-grp-caret{color:#3b82f6}
.sw-nlm-grp-t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-nlm-grp-cnt{font-size:11px;font-weight:600;color:var(--sw-mut,#64748b);background:#eef2f6;border-radius:999px;padding:1px 7px;line-height:1.4;flex:none;font-variant-numeric:tabular-nums}
.sw-nlm-grp-h.is-active .sw-nlm-grp-cnt{background:#dbeafe;color:#1d4ed8}
.sw-nlm-grp-kids{margin:2px 0 4px 11px;padding-left:8px;border-left:1px solid #e2e8f0;display:flex;flex-direction:column;gap:1px}
.sw-nlm-skilltag{font-size:10.5px;color:#1d4ed8;background:#eff6ff;border:1px solid #bfdbfe;border-radius:4px;padding:0 5px;line-height:1.5;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-nlm-scripttag{font-size:10.5px;color:#7c3aed;background:#f5f3ff;border:1px solid #ddd6fe;border-radius:4px;padding:0 5px;line-height:1.5}
.sw-nlm-excerpt{font-size:11.5px;color:var(--sw-mut,#64748b);line-height:1.45;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;width:100%;text-align:left}
.sw-nlm-sticky{position:sticky;top:0;z-index:5;height:var(--sw-pane-hd-h,48px);min-height:var(--sw-pane-hd-h,48px);box-sizing:border-box;display:flex;align-items:center;gap:10px;flex-wrap:nowrap;padding:0 18px;background:#fff;border-bottom:1px solid var(--sw-line);box-shadow:0 1px 3px rgba(15,23,42,.03);flex:none}
.sw-nlm-sticky-l{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}
.sw-nlm-sticky-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.sw-nlm-title-btn{background:none;border:1px solid transparent;border-radius:6px;padding:2px 7px;margin-left:-7px;font-size:16px;font-weight:650;color:#0f172a;cursor:text;text-align:left;max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.4}
.sw-nlm-title-btn:hover{border-color:#cbd5e1;background:#f8fafc}
.sw-nlm-title-in{width:min(360px,42vw);height:30px;padding:2px 8px;font-size:15.5px;font-weight:650;color:#0f172a}
.sw-nlm-sticky-path{font-size:12px;line-height:1.45;color:var(--sw-mut,#64748b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-nlm-sticky-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:none}
.sw-nlm-savedbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:9px 14px;border:1px solid #bbf7d0;border-radius:10px;background:#f0fdf4;color:#166534;font-size:13px}
.sw-nlm-catpills{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-top:4px}
.sw-nlm-catpill{border:1px dashed #cbd5e1;background:#f8fafc;color:var(--sw-ink2,#475569);border-radius:999px;padding:3px 10px;font:inherit;font-size:12px;cursor:pointer}
.sw-nlm-catpill:hover{border-color:#60a5fa;background:#eff6ff;color:#1d4ed8}
.sw-nlm-dispatch{margin:0;padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;background:#f8fafc;font:12.5px/1.6 var(--sw-font-mono);white-space:pre-wrap;overflow-wrap:anywhere;max-height:280px;overflow:auto;color:var(--sw-ink)}
.sw-nlm-acclist{display:flex;flex-direction:column;gap:6px}
.sw-nlm-accrow{display:flex;align-items:center;gap:6px}
.sw-nlm-accrow .sw-input{flex:1;min-width:0}
.sw-nlm-accidx{font-size:11.5px;color:var(--sw-mut);width:20px;text-align:right;flex:none;font-variant-numeric:tabular-nums}
/* 2026-12-02：节点管理批量选择 + 两步批量修改向导 */
.sw-nlm-batchbar{display:flex;align-items:center;gap:6px;padding:5px 8px;border-bottom:1px solid var(--sw-line);background:#eff6ff;font-size:12px;color:#1d4ed8;flex:none}
.sw-nlm-bpill{border:1px solid #cbd5e1;background:#f8fafc;color:var(--sw-ink);border-radius:999px;padding:2px 9px;font:inherit;font-size:12px;cursor:pointer}
.sw-nlm-bpill.rm{border-color:#fca5a5;background:#fee2e2;color:#b91c1c;font-weight:600}
.sw-nlm-bpill.add{border-color:#93c5fd;background:#dbeafe;color:#1d4ed8;font-weight:600}
.sw-nlm-previtem{border:1px solid var(--sw-line);border-radius:7px;padding:8px 10px;background:#fff;display:flex;flex-direction:column;gap:6px}
.sw-nlm-prevdiff{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:4px}
.sw-nlm-prevdiff pre{margin:0;padding:6px 8px;border-radius:6px;font:12px/1.5 var(--sw-font-mono);white-space:pre-wrap;overflow-wrap:anywhere;max-height:180px;overflow:auto}
.sw-nlm-prevdiff .bef{background:#fef2f2;border:1px solid #fecaca;color:#7f1d1d}
.sw-nlm-prevdiff .aft{background:#f0fdf4;border:1px solid #bbf7d0;color:#14532d}
/* AI 生成块：轻量占位 / 纸面无缝渲染 / 点击弹配置浮窗 */
.sw-cov-ai-wrap{position:relative;cursor:pointer;margin:4pt 0}
.sw-cov-ai-placeholder{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:4px 10px;border-radius:6px;background:#f0f9ff;border:1px solid #bae6fd;font-family:var(--sw-font-sans);font-size:12px;line-height:1.4;transition:border-color .12s,background-color .12s}
.sw-cov-ai-placeholder:hover,.sw-cov-ai-placeholder.active{border-color:#60a5fa;background:#e0f2fe}
.sw-cov-ai-ph-key{font-weight:600;color:#0369a1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-cov-ai-ph-hint{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;color:var(--sw-mut,#64748b);white-space:nowrap;flex:none}
.sw-cov-ai-rendered{position:relative;border-radius:3px;transition:box-shadow .12s,background-color .12s}
.sw-cov-ai-rendered:hover,.sw-cov-ai-rendered.active{box-shadow:inset 3px 0 0 #93c5fd;background:rgba(240,249,255,.35)}
.sw-cov-ai-badge{position:absolute;top:-11px;right:4px;z-index:4;display:inline-flex;align-items:center;gap:4px;padding:1px 8px;border-radius:999px;background:#eff6ff;border:1px solid #93c5fd;color:#1d4ed8;font-family:var(--sw-font-sans);font-size:11px;font-weight:600;line-height:1.45;text-indent:0;opacity:.72;pointer-events:auto;cursor:pointer;transition:opacity .12s,background-color .12s,border-color .12s,color .12s}
.sw-cov-ai-badge:hover,.sw-cov-ai-badge.on{background:#dbeafe;border-color:#3b82f6;color:#1e40af;opacity:1}
.sw-cov-ai-rendered:hover .sw-cov-ai-badge,.sw-cov-ai-rendered.active .sw-cov-ai-badge,.sw-cov-ai-badge.busy{opacity:1}
.sw-cov-ai-cfgbtn:not(.on){color:#0369a1;font-weight:600}
.sw-cov-ai-pop{position:fixed;z-index:10020;width:min(520px,calc(100vw - 24px));max-height:min(520px,calc(100vh - 24px));background:#fff;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 16px 40px rgba(15,23,42,.26);padding:11px 13px;display:flex;flex-direction:column;gap:8px;overflow:hidden;box-sizing:border-box;font-family:var(--sw-font-sans);font-size:12px;line-height:1.45;text-align:left;text-indent:0;color:#0f172a;cursor:default}
.sw-cov-ai-pop-hd{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px}
.sw-cov-ai-pop-title{font-size:12.5px;font-weight:650;color:#0369a1}
.sw-cov-ai-pop-hacts{display:inline-flex;align-items:center;gap:4px}
.sw-cov-ai-pop-bd{flex:1 1 auto;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:8px;padding-right:2px}
.sw-cov-ai-pop-row{display:flex;align-items:center;gap:8px}
.sw-cov-ai-pop-field{display:flex;flex-direction:column;gap:4px}
.sw-cov-ai-pop-lbl{font-size:12px;font-weight:600;color:#334155}
.sw-cov-ai-pop-lbl.is-inline{white-space:nowrap}
.sw-cov-ai-pop-input{flex:1;font-size:12px;padding:4px 8px;background:#fff}
.sw-cov-ai-pop-ta{font-size:12px;padding:6px 8px;background:#fff;line-height:1.5;resize:vertical}
.sw-cov-ai-pop-ft{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:8px;border-top:1px solid #e2e8f0}
.sw-cov-ai-pop-gen{height:28px;padding:0 12px;font-size:12px;display:inline-flex;align-items:center;gap:5px}
.sw-cov-dep-pills{display:flex;align-items:center;flex-wrap:wrap;gap:4px;max-height:76px;overflow-y:auto}
.sw-cov-dep-pill{display:inline-flex;align-items:center;gap:4px;max-width:220px;padding:2px 6px 2px 8px;border-radius:999px;background:#eff6ff;border:1px solid #bfdbfe;color:#1e40af;font-size:11px;line-height:1.4}
.sw-cov-dep-pill-txt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-cov-dep-pill-x{border:none;background:transparent;color:#3b82f6;font:inherit;font-size:13px;line-height:1;padding:0 1px;cursor:pointer;flex:none}
.sw-cov-dep-pill-x:hover{color:#1d4ed8}
.sw-cov-dep-clear{border:none;background:transparent;color:var(--sw-mut,#64748b);font:inherit;font-size:11px;padding:2px 5px;border-radius:4px;cursor:pointer}
.sw-cov-dep-clear:hover{background:#f1f5f9;color:#0f172a}
.sw-cov-dep-search{position:relative;display:flex;align-items:center;gap:4px}
.sw-cov-dep-search .sw-input{flex:1;font-size:11.5px;padding:4px 8px;background:#fff}
.sw-cov-dep-cnt{font-size:11px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums;white-space:nowrap;flex:none}
.sw-cov-dep-sclr{border:none;background:transparent;color:var(--sw-mut,#64748b);font:inherit;font-size:14px;line-height:1;padding:2px 5px;border-radius:4px;cursor:pointer;flex:none}
.sw-cov-dep-sclr:hover{background:#f1f5f9;color:#0f172a}
.sw-cov-dep-list{max-height:210px;overflow-y:auto;background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;display:flex;flex-direction:column}
.sw-cov-dep-sec{display:flex;flex-direction:column}
.sw-cov-dep-grp{position:sticky;top:0;z-index:1;padding:3px 9px;background:#f1f5f9;border-bottom:1px solid #e2e8f0;font-size:11px;font-weight:600;color:var(--sw-ink2,#475569);line-height:1.45}
.sw-cov-dep-item{display:flex;align-items:center;gap:6px;padding:5px 9px;font-size:12px;color:#0f172a;cursor:pointer;border-bottom:1px solid #f1f5f9;transition:background-color .1s}
.sw-cov-dep-item:last-child{border-bottom:none}
.sw-cov-dep-item:hover{background:#eff6ff}
.sw-cov-dep-item.on{background:#f0f9ff}
.sw-cov-dep-item input[type=checkbox]{margin:0;flex:none;cursor:pointer}
.sw-cov-dep-dot{width:7px;height:7px;border-radius:50%;background:#cbd5e1;flex:none}
.sw-cov-dep-dot.ready{background:#16a34a}
.sw-cov-dep-num{font-family:var(--sw-font-mono);font-size:11px;color:var(--sw-mut,#64748b);flex:none;font-variant-numeric:tabular-nums}
.sw-cov-dep-title{color:#0f172a;min-width:0;word-break:break-word}
.sw-cov-dep-sub{color:#94a3b8;font-size:11px;white-space:nowrap;flex:none;margin-left:auto}
.sw-cov-dep-empty{padding:14px 10px;text-align:center;font-size:11.5px;color:var(--sw-mut,#64748b)}
/* 合稿全局预览：顶栏批注计数、右侧响应式批注侧栏、目录/章节批注角标与只读正文锚点高亮 */
.sw-ap-cmt-cnt{display:inline-flex;align-items:center;justify-content:center;min-width:17px;height:17px;padding:0 5px;border-radius:999px;background:#fef3c7;border:1px solid #fcd34d;color:#b45309;font-size:11px;font-weight:700;line-height:1;font-variant-numeric:tabular-nums;margin-left:3px}
.sw-ap-btn.on .sw-ap-cmt-cnt{background:#dbeafe;border-color:#93c5fd;color:#1d4ed8}
.sw-ap-main.is-cmt-drawer{position:relative}
.sw-ap-cmt-mask{position:absolute;inset:0;z-index:21;background:rgba(15,23,42,.34);animation:sw-sd-fade .18s ease-out}
.sw-ap-comments{width:320px;flex:none;background:#ffffff;border-left:1px solid var(--sw-hairline);display:flex;flex-direction:column;min-height:0;font-family:var(--sw-font-sans)}
.sw-ap-comments button,.sw-ap-comments input,.sw-ap-comments textarea,.sw-ap-comments select{font-family:inherit}
.sw-ap-comments.is-drawer{position:absolute;top:0;bottom:0;right:0;z-index:22;width:min(340px,86vw);box-shadow:-8px 0 28px rgba(15,23,42,.22);border-radius:12px 0 0 12px;animation:sw-sd-in-r .2s cubic-bezier(.22,1,.36,1);padding-bottom:env(safe-area-inset-bottom, 0px)}
.sw-ap-cmt-h{height:var(--sw-pane-hd-h,48px);min-height:var(--sw-pane-hd-h,48px);padding:0 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid var(--sw-hairline);background:#f8fafc;box-sizing:border-box;flex:none}
.sw-ap-cmt-ht{font-size:13.5px;font-weight:650;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.sw-ap-cmt-close{width:28px;height:28px;min-width:28px;min-height:28px;padding:0;flex:none}
.sw-ap-cmt-filters{padding:8px 10px;border-bottom:1px solid var(--sw-hairline);display:flex;flex-direction:column;gap:7px;background:#ffffff;flex:none}
.sw-ap-cmt-seg{display:grid;grid-template-columns:repeat(3,1fr);gap:2px;padding:2px;border-radius:8px;background:#f1f5f9}
.sw-ap-cmt-seg-b{border:none;background:transparent;border-radius:6px;height:26px;font:inherit;font-size:12px;font-weight:500;color:var(--sw-ink2,#475569);cursor:pointer;transition:background-color .12s,color .12s}
.sw-ap-cmt-seg-b.on{background:#ffffff;color:#0f172a;font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.08)}
.sw-ap-cmt-frow{display:flex;align-items:center;gap:6px}
.sw-ap-cmt-selbtn{flex:none;max-width:112px;height:28px;min-height:28px;border-radius:7px}
.sw-ap-cmt-q{flex:1;min-width:0;height:28px;box-sizing:border-box;border:1px solid #cbd5e1;border-radius:7px;padding:0 8px;background:#ffffff;font:inherit;font-size:12px;color:#0f172a;outline:none}
.sw-ap-cmt-q:focus{border-color:#60a5fa}
.sw-ap-comments .sw-split-search.sw-ap-cmt-search{flex:1 1 auto;min-width:0;width:auto;height:28px;border-radius:7px;padding:0 5px 0 8px}
.sw-ap-comments .sw-split-search.sw-ap-cmt-search input.sw-split-search-in.sw-ap-cmt-q{background:transparent;border:none;padding:0;height:100%;font-size:12px;box-shadow:none}
.sw-ap-cmt-list{flex:1;min-height:0;overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:8px;background:#f8fafc}
.sw-ap-cmt-empty{padding:28px 14px;text-align:center;font-size:12.5px;line-height:1.6;color:var(--sw-mut,#64748b)}
.sw-ap-cmt-card{border:1px solid #e2e8f0;border-radius:9px;background:#ffffff;padding:9px 10px;display:flex;flex-direction:column;gap:5px;cursor:pointer;transition:border-color .14s,background-color .14s}
.sw-ap-cmt-card:hover{border-color:#93c5fd}
.sw-ap-cmt-card.focused{border-color:#3b82f6;background:#f8fbff;box-shadow:0 0 0 2px rgba(59,130,246,.14)}
.sw-ap-cmt-card.closed{opacity:.76;background:#f8fafc}
.sw-ap-cmt-card-chap{font-size:12px;font-weight:650;color:#1e293b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-ap-cmt-card-meta{display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:11.5px;color:var(--sw-mut,#64748b)}
.sw-ap-cmt-card-quote{border-left:2.5px solid #f59e0b;padding:2px 0 2px 7px;font-size:12px;line-height:1.45;color:var(--sw-mut,#64748b);background:#fffbeb;border-radius:0 4px 4px 0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.sw-ap-cmt-card-txt{font-size:12.5px;line-height:1.5;color:#0f172a;white-space:pre-wrap;overflow-wrap:anywhere}
.sw-ap-cmt-card-acts{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:2px;padding-top:5px;border-top:1px solid #f1f5f9}
.sw-ap-cmt-chip{margin-left:8px;vertical-align:middle;display:inline-flex;align-items:center;padding:1px 7px;height:20px;border-radius:999px;border:1px solid #fcd34d;background:#fffbeb;color:#b45309;font-family:var(--sw-font-sans);font-size:11px;font-weight:600;line-height:1;cursor:pointer}
.sw-ap-cmt-chip:hover{background:#fef3c7;border-color:#f59e0b}
.sw-ap-toc-cmt{margin-left:auto;flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:17px;padding:0 5px;border-radius:999px;border:1px solid #fcd34d;background:#fffbeb;color:#b45309;font-size:10.5px;font-weight:700;line-height:1;cursor:pointer;font-variant-numeric:tabular-nums}
.sw-ap-toc-cmt:hover{background:#fef3c7;border-color:#f59e0b}
.sw-ap-cmt-anchor{background:rgba(254,243,199,.68);color:inherit;border-bottom:1.5px solid #f59e0b;border-radius:2px;padding:0 1px;cursor:pointer;transition:background-color .16s}
.sw-ap-cmt-anchor:hover{background:rgba(253,230,138,.92)}
.sw-ap-cmt-anchor.pulse{animation:sw-cmt-pulse 1.8s ease-out 1}
@keyframes sw-cmt-pulse{0%{background:rgba(245,158,11,.55);box-shadow:0 0 0 3px rgba(245,158,11,.35)}60%{background:rgba(253,230,138,.85);box-shadow:0 0 0 1px rgba(245,158,11,.2)}100%{background:rgba(254,243,199,.68);box-shadow:none}}
@media (prefers-reduced-motion:reduce){
  .sw-ap-cmt-mask,.sw-ap-comments.is-drawer,.sw-ap-cmt-anchor.pulse{animation:none}
}

/* 全场景右侧并排：合稿全文预览、内容版本中心、意见修订中心、工作表选择与单节/对比编辑弹层贴合左半屏且对齐宿主顶栏下沿 */
[data-sw-im-dock="1"] .sw-ap-mask,
[data-sw-im-dock="1"] .sw-imp-overlay,
[data-sw-im-dock="1"] .sw-rev-suboverlay,
[data-sw-im-dock="1"] .sw-ap-editmask,
[data-sw-im-dock="1"] .sw-tbl-xlsx-mask{top:var(--sw-im-dock-top,44px);left:calc(var(--sw-im-dock-left,0px) + var(--sw-im-dock-reserve-l,0px));right:var(--sw-im-dock-reserve-r,0px);bottom:0;width:auto;height:auto;padding:16px;box-sizing:border-box;container-type:inline-size;container-name:sw-leftpane}
[data-sw-im-dock="1"] .sw-ap-mask,
[data-sw-im-dock="1"] .sw-ap-mask.is-fullscreen,
[data-sw-im-dock="1"] .sw-imp-overlay,
[data-sw-im-dock="1"] .sw-imp-overlay.is-fullscreen,
[data-sw-im-dock="1"] .sw-rev-suboverlay.is-fullscreen,
[data-sw-im-dock="1"] .sw-rev-suboverlay:has(>.sw-rev-diff-box),
[data-sw-im-dock="1"] .sw-ap-editmask,
[data-sw-im-dock="1"] .sw-ap-editmask.is-fullscreen,
[data-sw-im-dock="1"] .sw-sheetwrap.sw-artedit-fullwrap,
[data-sw-im-dock="1"] .sw-sheetwrap.sw-artedit-fullwrap.is-fullscreen,
[data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-sheet-cmp){padding:var(--sw-dock-gap,8px);background:var(--sw-canvas);align-items:stretch;justify-content:stretch;box-sizing:border-box}
[data-sw-im-dock="1"] .sw-ap-mask>.sw-ap-dialog,[data-sw-im-dock="1"] .sw-ap-mask>.sw-ap-dialog.is-fullscreen,
[data-sw-im-dock="1"] .sw-imp-overlay>.sw-vc-modal,[data-sw-im-dock="1"] .sw-imp-overlay>.sw-vc-modal.is-fullscreen,
[data-sw-im-dock="1"] .sw-imp-overlay>.sw-rev-modal,[data-sw-im-dock="1"] .sw-imp-overlay>.sw-rev-modal.is-fullscreen,
[data-sw-im-dock="1"] .sw-rev-suboverlay>.sw-rev-diff-box,[data-sw-im-dock="1"] .sw-rev-suboverlay>.sw-rev-diff-box.is-fullscreen,
[data-sw-im-dock="1"] .sw-ap-editmask>.sw-ap-editbox,[data-sw-im-dock="1"] .sw-ap-editmask>.sw-ap-editbox.is-fullscreen,
[data-sw-im-dock="1"] .sw-sheetwrap.sw-artedit-fullwrap>.sw-sheet.sw-sheet-artedit,
[data-sw-im-dock="1"] .sw-sheetwrap.sw-artedit-fullwrap>.sw-sheet.sw-sheet-artedit.is-fullscreen,
[data-sw-im-dock="1"] .sw-sheetwrap>.sw-sheet.wide.sw-sheet-cmp,[data-sw-im-dock="1"] .sw-sheetwrap>.sw-sheet.wide.sw-sheet-cmp.is-fullscreen{width:100%;max-width:100%;height:100%;max-height:100%;border-radius:var(--sw-card-rad,12px);border:1px solid var(--sw-hairline);box-shadow:var(--sw-pane-shadow);overflow:hidden;box-sizing:border-box}
[data-sw-im-dock="1"] .sw-rev-suboverlay>.sw-rev-import-box{max-width:100%;max-height:100%}
[data-sw-im-dock="1"] .sw-imp-fsbtn{display:none !important}
[data-sw-im-dock="1"] .sw-ap-head{min-height:var(--sw-topbar-h,52px);box-sizing:border-box}
@container sw-leftpane (max-width:1080px){
  .sw-vc-side{flex:0 0 184px;min-width:160px}
  .sw-vc-mid{flex:0 0 252px;min-width:210px;max-width:290px}
}
@container sw-leftpane (max-width:820px){
  .sw-vc-body,.sw-rev-body{flex-direction:column}
  .sw-vc-side,.sw-vc-mid,.sw-rev-left{flex:0 0 auto;width:100%;max-width:none;max-height:30vh;border-right:none;border-bottom:1px solid var(--sw-line)}
}

/* Prompt 294 / Prompt 518 / Prompt 522：全屏双图同步对比灯箱（避让 44px 宿主顶栏与右侧助手分屏，Flex margin:auto 居中缩放，字号严格 >= 12px） */
.sw-rl-img,.sw-vc-svg-img{transition:box-shadow .14s,transform .14s}
.sw-rl-img:hover,.sw-vc-svg-img:hover{box-shadow:0 3px 12px rgba(37,99,235,.22)}
.sw-vc-imgcmp-mask{position:fixed;top:44px;left:0;right:0;bottom:0;z-index:120;background:rgba(15,23,42,.82);display:flex;align-items:stretch;justify-content:center;padding:10px 14px 14px;box-sizing:border-box;backdrop-filter:blur(2px);-webkit-app-region:no-drag;app-region:no-drag;font-family:var(--sw-font-sans)}
@media (pointer:coarse),(hover:none){
  .sw-vc-imgcmp-mask{backdrop-filter:none;-webkit-backdrop-filter:none}
}
[data-sw-im-dock="1"] .sw-vc-imgcmp-mask{top:var(--sw-im-dock-top,44px);left:calc(var(--sw-im-dock-left,0px) + var(--sw-im-dock-reserve-l,0px));right:var(--sw-im-dock-reserve-r,0px);bottom:0;width:auto;height:auto;box-sizing:border-box}
/* Prompt 522：右侧并排态外层遮罩禁用 backdrop-filter/transform/filter，确保全部一级与嵌套 position:fixed 遮罩统一以根视口为唯一包含块 */
[data-sw-im-dock="1"] :is(.sw-sheetwrap,.sw-imp-overlay,.sw-ap-mask,.sw-ppt-mask,.sw-bill-mask,.sw-rev-suboverlay){backdrop-filter:none;-webkit-backdrop-filter:none;transform:none;filter:none}
.sw-vc-imgcmp-box{width:100%;height:100%;max-width:100%;max-height:100%;background:#0f172a;color:#f8fafc;border:1px solid rgba(148,163,184,.24);border-radius:12px;box-shadow:0 24px 64px rgba(0,0,0,.5);display:flex;flex-direction:column;overflow:hidden;container-type:inline-size;container-name:sw-imgcmp}
.sw-vc-imgcmp-bar{display:flex;align-items:center;justify-content:space-between;gap:8px 10px;flex-wrap:wrap;padding:10px 14px;background:#1e293b;border-bottom:1px solid rgba(148,163,184,.2);flex:none;box-sizing:border-box}
.sw-vc-imgcmp-titlewrap{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 180px}
.sw-vc-imgcmp-title{font-size:14px;font-weight:650;color:#f8fafc;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-vc-imgcmp-ver{font-size:12.5px;color:#cbd5e1;font-variant-numeric:tabular-nums;white-space:nowrap;flex:none}
.sw-vc-imgcmp-badge{font-size:12px;font-weight:600;padding:2px 8px;border-radius:999px;white-space:nowrap;flex:none}
.sw-vc-imgcmp-badge.is-changed{background:rgba(245,158,11,.22);color:#fcd34d;border:1px solid rgba(251,191,36,.4)}
.sw-vc-imgcmp-badge.is-same{background:rgba(16,185,129,.2);color:#6ee7b7;border:1px solid rgba(52,211,153,.38)}
.sw-vc-imgcmp-tools{display:flex;align-items:center;justify-content:flex-end;gap:6px 8px;flex-wrap:wrap;flex:0 1 auto;min-width:0;max-width:100%}
.sw-vc-imgcmp-seg{display:inline-flex;align-items:center;background:#0f172a;border:1px solid rgba(148,163,184,.28);border-radius:7px;padding:2px;gap:2px;flex:none}
.sw-vc-imgcmp-seg button{border:none;background:transparent;color:#cbd5e1;font:inherit;font-size:12px;font-weight:500;height:26px;padding:0 10px;border-radius:5px;cursor:pointer;white-space:nowrap}
.sw-vc-imgcmp-seg button:hover{color:#ffffff;background:rgba(255,255,255,.08)}
.sw-vc-imgcmp-seg button.on{background:#2563eb;color:#ffffff;font-weight:600}
.sw-vc-imgcmp-zoom{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;min-width:0}
.sw-vc-imgcmp-btn{border:1px solid rgba(148,163,184,.28);background:#0f172a;color:#e2e8f0;font:inherit;font-size:12px;height:28px;min-width:28px;padding:0 8px;border-radius:6px;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;flex:none}
.sw-vc-imgcmp-btn:hover{background:#334155;border-color:#64748b;color:#ffffff}
.sw-vc-imgcmp-btn.on{background:#2563eb;border-color:#3b82f6;color:#ffffff;font-weight:600}
.sw-vc-imgcmp-zval{font-size:12px;color:#e2e8f0;font-variant-numeric:tabular-nums;padding:0 4px}
.sw-vc-imgcmp-close{border:1px solid rgba(148,163,184,.28);background:#0f172a;color:#f8fafc;width:30px;height:30px;min-width:30px;min-height:30px;border-radius:7px;font-size:18px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex:none;flex-shrink:0}
.sw-vc-imgcmp-close:hover{background:#dc2626;border-color:#ef4444;color:#ffffff}
@container sw-imgcmp (max-width:980px){
  .sw-vc-imgcmp-bar{padding:8px 12px;gap:6px 8px}
  .sw-vc-imgcmp-titlewrap{flex:1 1 150px;gap:6px}
  .sw-vc-imgcmp-tools{gap:5px 6px}
  .sw-vc-imgcmp-seg button{padding:0 8px}
  .sw-vc-imgcmp-zoom{gap:3px}
  .sw-vc-imgcmp-btn{min-width:26px;padding:0 6px}
}
.sw-vc-imgcmp-split{flex:1;min-height:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px;background:#334155;overflow:hidden}
.sw-vc-imgcmp-pane{position:relative;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden;background:#0f172a}
.sw-vc-imgcmp-corner{position:absolute;top:10px;z-index:5;font-size:12px;font-weight:600;padding:3px 9px;border-radius:6px;background:rgba(15,23,42,.82);color:#f8fafc;border:1px solid rgba(148,163,184,.35);pointer-events:none;white-space:nowrap}
.sw-vc-imgcmp-corner.is-left{left:12px}
.sw-vc-imgcmp-corner.is-right{right:12px}
.sw-vc-imgcmp-pane .sw-vc-imgcmp-corner.is-right{left:12px;right:auto}
.sw-vc-imgcmp-stage{flex:1;min-width:0;min-height:0;overflow:auto;display:flex;padding:38px 20px 20px;box-sizing:border-box}
.sw-vc-imgcmp-stage.is-pannable{cursor:grab}
.sw-vc-imgcmp-stage.is-dragging{cursor:grabbing;user-select:none}
.sw-vc-imgcmp-stage.is-white{background:#ffffff}
.sw-vc-imgcmp-stage.is-checker{background-color:#f8fafc;background-image:linear-gradient(45deg,#cbd5e1 25%,transparent 25%),linear-gradient(-45deg,#cbd5e1 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#cbd5e1 75%),linear-gradient(-45deg,transparent 75%,#cbd5e1 75%);background-size:18px 18px;background-position:0 0,0 9px,9px -9px,-9px 0}
.sw-vc-imgcmp-img{margin:auto;flex:none;max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;display:block;user-select:none}
.sw-vc-imgcmp-curtain-wrap{position:relative;flex:1;min-height:0;display:flex;overflow:hidden}
.sw-vc-imgcmp-curtain-stage{position:relative}
.sw-vc-imgcmp-curtain-box{position:relative;display:inline-grid;place-items:center;margin:auto;flex:none;max-width:100%;max-height:100%;user-select:none;line-height:0}
.sw-vc-imgcmp-curtain-box.is-dragging{cursor:ew-resize}
.sw-vc-imgcmp-curtain-img{grid-area:1 / 1;display:block;width:100%;height:100%;max-width:none;max-height:none;object-fit:contain;user-select:none;pointer-events:none}
.sw-vc-imgcmp-curtain-box:not(.has-size) .sw-vc-imgcmp-curtain-img{max-width:100%;max-height:calc(100vh - 180px);width:auto;height:auto}
.sw-vc-imgcmp-curtain-img.is-overlay.is-white{background:#ffffff}
.sw-vc-imgcmp-curtain-img.is-overlay.is-checker{background-color:#f8fafc;background-image:linear-gradient(45deg,#cbd5e1 25%,transparent 25%),linear-gradient(-45deg,#cbd5e1 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#cbd5e1 75%),linear-gradient(-45deg,transparent 75%,#cbd5e1 75%);background-size:18px 18px;background-position:0 0,0 9px,9px -9px,-9px 0}
.sw-vc-imgcmp-divider{position:absolute;top:0;bottom:0;z-index:6;width:2px;margin-left:-1px;background:#2563eb;cursor:ew-resize;touch-action:none;box-shadow:0 0 0 1px rgba(255,255,255,.7)}
.sw-vc-imgcmp-handle{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:34px;height:34px;border-radius:999px;background:#2563eb;color:#ffffff;border:2px solid #ffffff;box-shadow:0 4px 14px rgba(15,23,42,.38);display:inline-flex;align-items:center;justify-content:center;font-size:14px;font-weight:700;user-select:none}
.sw-vc-imgcmp-divider:focus-visible{outline:2px solid #60a5fa;outline-offset:2px}
.sw-vc-imgcmp-foot{flex:none;padding:7px 14px;background:#1e293b;border-top:1px solid rgba(148,163,184,.2);font-size:12px;color:#cbd5e1;text-align:center}
@media (max-width:768px), (max-width:960px) and (max-height:520px){
  .sw-vc-imgcmp-mask{top:0;left:0;right:0;bottom:0;padding:0}
  .sw-vc-imgcmp-box{border-radius:0;border:none}
  .sw-vc-imgcmp-bar{padding-top:calc(8px + env(safe-area-inset-top, 0px))}
  .sw-vc-imgcmp-foot{padding-bottom:calc(7px + env(safe-area-inset-bottom, 0px))}
}
@media (max-width:768px){
  .sw-vc-imgcmp-split{grid-template-columns:minmax(0,1fr);grid-template-rows:repeat(2,minmax(0,1fr))}
  .sw-vc-imgcmp-stage{padding:36px 12px 12px}
}

/* Prompt 324：版本差异对比顶栏分层 + 小屏/竖屏平板/横屏矮手机全屏零黑边与单栏适配 */
.sw-rl-compact-h.sw-rl-hdr{display:flex;flex-direction:column;align-items:stretch;gap:0;padding:0;flex-wrap:nowrap;background:var(--sw-card)}
.sw-rl-h-main{display:flex;align-items:center;gap:8px;min-height:44px;padding:6px 14px;box-sizing:border-box;min-width:0;flex:none}
.sw-rl-h-main>.sw-sheet-t{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-rl-h-main>.sw-sheet-s{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px}
.sw-rl-h-right{display:inline-flex;align-items:center;gap:6px;flex:none;margin-left:auto;white-space:nowrap}
.sw-rl-h-right>.sw-mini,.sw-rl-h-right>button{height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;flex-shrink:0}
.sw-rl-h-right>.sw-x{width:var(--sw-bar-h,32px);height:var(--sw-bar-h,32px);min-width:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);padding:0;flex-shrink:0}
.sw-rl-h-nav{display:flex;align-items:center;min-width:0;padding:5px 14px;border-top:1px solid var(--sw-line);background:#f8fafc;box-sizing:border-box;flex:none}
.sw-rl-h-nav-hs{width:100%;min-width:0}
.sw-rl-h-nav-in{display:inline-flex;align-items:center;justify-content:flex-start;flex-wrap:nowrap;gap:8px}
.sw-rl-h-nav .sw-rl-stats{font-size:12px;color:var(--sw-mut);font-weight:400;white-space:nowrap;flex-shrink:0}
.sw-rl-h-nav .sw-rl-apx{font-size:12px;white-space:nowrap;flex-shrink:0}
.sw-rl-h-nav .sw-rl-jump{display:inline-flex;align-items:center;gap:4px;flex-shrink:0}
.sw-rl-h-nav .sw-rl-jump>.sw-mini{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;flex-shrink:0}
[data-sw-theme="dark"] .sw-rl-compact-h.sw-rl-hdr{background:var(--sw-modal-bg,#2d2d2f);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-rl-h-nav{background:var(--sw-modal-bg,#2d2d2f);border-top-color:var(--sw-hairline)}
@media (max-width:1024px){
  .sw-rl-h-main{padding:6px 12px;gap:6px}
  .sw-rl-h-main>.sw-sheet-s{display:none}
  .sw-rl-h-nav{padding:5px 12px;overflow-x:auto;flex-wrap:nowrap;-webkit-overflow-scrolling:touch;scrollbar-width:none}
  .sw-rl-h-nav::-webkit-scrollbar{display:none}
}
@media (max-width:768px), (max-width:960px) and (max-height:520px){
  .sw-imp-overlay,.sw-imp-overlay.is-fullscreen,.sw-imp-overlay.sw-vc-overlay,.sw-imp-overlay.sw-vc-overlay.is-fullscreen{padding:0}
  .sw-vc-modal,.sw-vc-modal.is-fullscreen,.sw-rev-modal,.sw-rev-modal.is-fullscreen{width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0;border:none;box-shadow:none}
  .sw-sheetwrap:has(>.sw-sheet-cmp),.sw-sheetwrap.is-fullscreen:has(>.sw-sheet-cmp){padding:0}
  .sw-sheet.wide.sw-sheet-cmp,.sw-sheet.wide.sw-sheet-cmp.is-fullscreen{width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0;border:none;box-shadow:none}
  .sw-imp-fsbtn{display:none}
  .sw-vc-body.sw-mob-single{flex-direction:column;overflow:hidden}
  .sw-vc-body.sw-mob-single>.sw-vc-side,.sw-vc-body.sw-mob-single>.sw-vc-reader-pane,.sw-vc-body.sw-mob-single>.sw-vc-merge{flex:1 1 auto;width:100%;height:100%;max-height:none;min-height:0;border-right:none;border-bottom:none}
  .sw-rev-modal{padding-bottom:env(safe-area-inset-bottom, 0px);box-sizing:border-box}
  .sw-rev-body.sw-mob-single{flex-direction:column;overflow:hidden}
  .sw-rev-body.sw-mob-single>.sw-rev-left{flex:1 1 auto;width:100%;height:100%;max-height:none;min-height:0;border-right:none;border-bottom:none}
  .sw-rev-body.sw-mob-single>.sw-rev-right{flex:1 1 auto;width:100%;height:100%;max-height:none;min-height:0;padding:0;display:flex;flex-direction:column;overflow:hidden}
  .sw-rev-body.sw-mob-single>.sw-rev-right>.sw-rev-detail{flex:1;min-height:0;overflow:hidden;padding:0;box-sizing:border-box}
  .sw-rev-body.sw-mob-single .sw-rev-dbody{padding:12px 12px 24px}
  .sw-rev-suboverlay{padding:0}
  .sw-rev-import-box{width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0;border:none;box-sizing:border-box;padding:0}
  .sw-rev-import-box>.sw-rev-dhead{height:auto;min-height:48px;padding:calc(10px + env(safe-area-inset-top, 0px)) 16px 10px}
  .sw-rev-import-body{padding:14px 16px calc(16px + env(safe-area-inset-bottom, 0px))}
  .sw-rev-diff-box{width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0;box-sizing:border-box;padding-top:calc(12px + env(safe-area-inset-top, 0px));padding-bottom:calc(12px + env(safe-area-inset-bottom, 0px))}
  .sw-vc-head{padding:calc(8px + env(safe-area-inset-top, 0px)) 10px 8px}
  .sw-vc{padding-bottom:env(safe-area-inset-bottom, 0px);box-sizing:border-box}
  .sw-vc-list,.sw-vc-vlist{padding-bottom:calc(76px + env(safe-area-inset-bottom, 0px))}
  .sw-vc-body.sw-mob-single .sw-vc-reader-b{padding:12px 12px calc(76px + env(safe-area-inset-bottom, 0px))}
  .sw-rl-h-main{padding:calc(6px + env(safe-area-inset-top, 0px)) 10px 6px}
  .sw-rl-h-nav{padding:4px 10px}
  .sw-rl-body{padding-bottom:calc(68px + env(safe-area-inset-bottom, 0px))}
}
@media (max-width:960px) and (max-height:520px){
  .sw-vc-head{padding:calc(5px + env(safe-area-inset-top, 0px)) 10px 5px}
  .sw-vc-mob-backbar{min-height:38px;padding:4px 10px}
  .sw-vc-mobbar{padding:4px 10px}
  .sw-rl-h-main{min-height:38px;padding:calc(4px + env(safe-area-inset-top, 0px)) 10px 4px}
  .sw-rl-h-nav{padding:3px 10px}
}
@media (max-width:560px){
  .sw-rl-head{padding:0 6px;height:38px;min-height:38px;gap:4px}
  .sw-rl-head-pick{gap:4px}
  .sw-rl-head-lbl{display:none}
  .sw-rl-head-pick .sw-cmp-sel{min-width:96px;padding:0 4px;font-size:12px}
  .sw-rl-swap{padding:0 6px;min-width:0;font-size:12px}
  .sw-rl-cell{padding:6px 10px;font-size:13px}
}
/* 2026-12-17：全文预览删除章/节点强防呆保存确认弹窗 */
.sw-ap-delguard-box{width:min(560px,94vw)}
.sw-ap-delguard-title{color:#b91c1c}
.sw-ap-delguard-bd{gap:10px}
.sw-ap-delguard-warn{display:flex;align-items:flex-start;gap:8px;padding:9px 11px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:12.5px;line-height:1.55}
.sw-ap-delguard-warn-ico{flex:none;font-size:15px;line-height:1.3}
.sw-ap-delguard-warn-txt{flex:1;min-width:0}
.sw-ap-delguard-block{padding:8px 11px;border-radius:8px;background:#7f1d1d;color:#fff;font-size:12.5px;font-weight:600;line-height:1.5}
.sw-ap-delguard-list{max-height:220px;overflow:auto;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc;display:flex;flex-direction:column}
.sw-ap-delguard-row{display:flex;align-items:center;gap:8px;padding:7px 10px;border-bottom:1px solid #e2e8f0;font-size:12.5px;color:#1e293b}
.sw-ap-delguard-row:last-child{border-bottom:none}
.sw-ap-delguard-row.is-doing{background:#fef2f2}
.sw-ap-delguard-kind{flex:none;font-size:12px;font-weight:600;padding:1px 7px;border-radius:999px;border:1px solid #cbd5e1;background:#fff;color:#334155}
.sw-ap-delguard-kind.kind-module{border-color:#fca5a5;background:#fef2f2;color:#b91c1c}
.sw-ap-delguard-kind.kind-figure{border-color:#c4b5fd;background:#f5f3ff;color:#6d28d9}
.sw-ap-delguard-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
.sw-ap-delguard-badges{flex:none;display:inline-flex;align-items:center;gap:4px}
.sw-ap-delguard-badge{font-size:12px;padding:1px 6px;border-radius:999px;border:1px solid transparent;white-space:nowrap}
.sw-ap-delguard-badge.is-doing{background:#dc2626;color:#fff;font-weight:600}
.sw-ap-delguard-badge.is-conf{background:#ecfdf5;border-color:#a7f3d0;color:#047857}
.sw-ap-delguard-badge.is-body{background:#eff6ff;border-color:#bfdbfe;color:#1d4ed8}
.sw-ap-delguard-extra{display:flex;flex-direction:column;gap:6px;padding-top:2px}
.sw-ap-delguard-chk{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-radius:8px;border:1px solid #fecaca;background:#fff5f5;color:#7f1d1d;font-size:12.5px;font-weight:600;line-height:1.45;cursor:pointer;user-select:none}
.sw-ap-delguard-chk input{margin-top:2px;flex:none;accent-color:#dc2626}
.sw-ap-delguard-chk.is-disabled{opacity:.55;cursor:not-allowed}
.sw-ap-delguard-ft{flex-wrap:wrap}

/* Prompt 458-补 + Prompt 485 + Prompt 686：在线表格编辑弹窗（<Sheet> 外壳 + UnifiedDocRibbon + 共用 TableFormulaBar/StatsBar + 顶部可拖滚工作表标签栏） */
.sw-xlsx-body .sw-closeguard{margin:0}
.sw-xlsx-body .sw-tbl-fxbar{margin:0;border-radius:7px}
.sw-xlsx-stage{position:relative;flex:1 1 auto;min-height:0;display:flex;flex-direction:column;border:1px solid var(--sw-line);border-radius:8px;background:var(--sw-card,#ffffff);overflow:hidden}
.sw-xlsx-stage .sw-tbl-statsbar{bottom:calc(12px + env(safe-area-inset-bottom, 0px));right:12px}
.sw-xlsx-gridwrap{flex:1 1 auto;min-height:0;overflow:auto;position:relative;background:var(--sw-card,#ffffff)}
.sw-xlsx-empty{padding:36px 24px;text-align:center;color:var(--sw-mut);font-size:13px}
.sw-xlsx-table{border-collapse:separate;border-spacing:0;width:max-content;min-width:100%;font-size:12.5px;color:var(--sw-ink)}
.sw-xlsx-table.is-format-painting .sw-xlsx-cell{cursor:crosshair}
.sw-xlsx-table.range-mode .sw-xlsx-cell{cursor:cell;user-select:none}
.sw-xlsx-corner{position:sticky;top:0;left:0;z-index:4;width:44px;min-width:44px;padding:5px 6px;border-right:1px solid var(--sw-line);border-bottom:1px solid var(--sw-line);background:var(--sw-soft,#f8fafc);color:var(--sw-mut);text-align:center;font-size:12px;font-weight:600;user-select:none;cursor:pointer;box-sizing:border-box;transition:background-color .12s ease,color .12s ease}
.sw-xlsx-corner::after{content:"";position:absolute;right:2px;bottom:2px;width:0;height:0;border-style:solid;border-width:0 0 7px 7px;border-color:transparent transparent #94a3b8 transparent;pointer-events:none}
.sw-xlsx-colhd{position:sticky;top:0;z-index:3;min-width:112px;padding:5px 8px;border-right:1px solid var(--sw-line);border-bottom:1px solid var(--sw-line);background:var(--sw-soft,#f8fafc);color:var(--sw-mut);text-align:center;font-family:var(--sw-font-mono);font-size:12px;font-weight:600;user-select:none;cursor:pointer;box-sizing:border-box;transition:background-color .12s ease,color .12s ease}
.sw-xlsx-rowhd{position:sticky;left:0;z-index:2;width:44px;min-width:44px;padding:4px 6px;border-right:1px solid var(--sw-line);border-bottom:1px solid var(--sw-line);background:var(--sw-soft,#f8fafc);color:var(--sw-mut);text-align:center;font-family:var(--sw-font-mono);font-size:12px;user-select:none;cursor:pointer;box-sizing:border-box;transition:background-color .12s ease,color .12s ease}
.sw-xlsx-corner:hover,.sw-xlsx-colhd:hover,.sw-xlsx-rowhd:hover{background:#e2e8f0;color:#0f172a}
.sw-xlsx-corner:hover::after{border-color:transparent transparent #475569 transparent}
.sw-xlsx-corner.is-sel,.sw-xlsx-colhd.is-sel{background:#eff6ff;color:#1d4ed8}
.sw-xlsx-corner.is-sel::after{border-color:transparent transparent #2563eb transparent}
.sw-xlsx-rowhd.is-sel{background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-xlsx-cell{position:relative;padding:5px 8px;border-right:1px solid var(--sw-line);border-bottom:1px solid var(--sw-line);background:var(--sw-card,#ffffff);color:var(--sw-ink);max-width:280px;white-space:pre-wrap;word-break:break-word;cursor:cell;vertical-align:middle;line-height:1.45;box-sizing:border-box;user-select:none}
.sw-xlsx-table.is-readonly .sw-xlsx-cell{cursor:default;user-select:text}
.sw-xlsx-cell.is-bold{font-weight:700}
.sw-xlsx-cell.is-formula:not(.has-fill):not(.is-dirty){background:rgba(59,130,246,.05)}
.sw-xlsx-cell.is-dirty:not(.has-fill){background:rgba(245,158,11,.12)}
.sw-xlsx-cell.is-in-range{box-shadow:inset 0 0 0 999px rgba(37,99,235,.10)}
.sw-xlsx-cell.is-sel{outline:2px solid var(--sw-pri,#2563eb);outline-offset:-2px;z-index:1}
.sw-xlsx-cell.is-editing{padding:0;user-select:text}
.sw-xlsx-dirty-mark{position:absolute;top:0;left:0;width:0;height:0;border-top:7px solid #d97706;border-right:7px solid transparent;pointer-events:none}
.sw-xlsx-inline-in{width:100%;height:30px;padding:0 7px;border:none;outline:none;background:var(--sw-card,#ffffff);color:var(--sw-ink);font-family:var(--sw-font-mono);font-size:12.5px;box-sizing:border-box;display:block}
.sw-xlsx-tabs{--sw-xlsx-tabs-bg:var(--sw-soft,#f8fafc);flex:none;display:flex;align-items:stretch;padding:0 4px;border-bottom:1px solid var(--sw-line);background:var(--sw-xlsx-tabs-bg);touch-action:pan-x;box-sizing:border-box}
.sw-xlsx-tabs-hs{width:100%;flex:1 1 auto;min-width:0;overflow:hidden}
.sw-xlsx-tabs-hs .sw-hscroll{overflow-x:auto;overflow-y:hidden;touch-action:pan-x}
.sw-xlsx-tabs-in,.sw-xlsx-tabs-hs .sw-hscroll-inner.sw-xlsx-tabs-in{display:inline-flex;align-items:stretch;gap:2px;padding:0 4px}
.sw-xlsx-tabs-hs .sw-hscroll.is-sub>.sw-hscroll-inner>.sw-xlsx-tab{height:34px;min-height:34px}
.sw-xlsx-tab{position:relative;flex:none;height:34px;min-height:34px;padding:0 13px;border:none;border-left:1px solid transparent;border-right:1px solid transparent;background:transparent;color:var(--sw-mut);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;touch-action:pan-x;display:inline-flex;align-items:center;transition:background-color .12s ease,color .12s ease}
.sw-xlsx-tab:hover:not(.on){background:rgba(15,23,42,.04);color:var(--sw-ink)}
.sw-xlsx-tab.on{background:var(--sw-card,#ffffff);color:#1d4ed8;font-weight:600;border-left-color:var(--sw-line);border-right-color:var(--sw-line);box-shadow:inset 0 -2px 0 #2563eb}
@media (max-width:768px),(max-width:960px) and (max-height:520px){
  .sw-xlsx-body .sw-closeguard{margin:6px 10px}
  .sw-xlsx-body .sw-tbl-fxbar{border-left:none;border-right:none;border-top:none;border-radius:0;padding:5px 10px}
  .sw-xlsx-stage{border:none;border-radius:0}
  .sw-xlsx-gridwrap{padding-bottom:env(safe-area-inset-bottom, 0px);box-sizing:border-box}
}
/* Prompt 636：合稿全文预览桌面端「悬浮岛 2.0」三岛同色骨架、无硬框柔底按钮与右下角悬浮视图胶囊（严格限定 .sw-ap-modal.is-floating-islands，不改动基础受保护选择器） */
.sw-ap-modal.is-floating-islands{background:var(--sw-split-canvas);padding:8px;gap:8px;box-sizing:border-box}
.sw-ap-modal.is-floating-islands .sw-ap-top{border-radius:var(--sw-card-rad,12px);background:var(--sw-split-bar);border:1px solid var(--sw-hairline);box-shadow:var(--sw-split-shadow)}
.sw-ap-modal.is-floating-islands .sw-ap-top-tools.sw-hscroll-wrap,
.sw-ap-modal.is-floating-islands .sw-ap-top-tools .sw-hscroll-wrap{--sw-hscroll-bg:var(--sw-split-bar,#ffffff) !important}
.sw-ap-modal.is-floating-islands .sw-ap-ribbon:not(.is-float):not(.is-follow){border-radius:var(--sw-card-rad,12px);background:var(--sw-split-bar);border:1px solid var(--sw-hairline);box-shadow:var(--sw-split-shadow)}
.sw-ap-modal.is-floating-islands .sw-ap-ribbon:not(.is-float):not(.is-follow) .sw-ribbon-scroll-wrap{--sw-hscroll-bg:var(--sw-split-bar,#ffffff) !important}
.sw-ap-modal.is-floating-islands .sw-ap-draftbar{border-radius:var(--sw-card-rad,12px);background:var(--sw-split-bar);border:1px solid var(--sw-hairline);box-shadow:var(--sw-split-shadow)}
.sw-ap-modal.is-floating-islands .sw-ap-rev-bar{border-radius:var(--sw-card-rad,12px);border:1px solid #fed7aa}
.sw-ap-modal.is-floating-islands .sw-ap-errbar{border-radius:var(--sw-card-rad,12px);border:1px solid #fecaca}
.sw-ap-modal.is-floating-islands .sw-ap-main{gap:8px;background:transparent;min-width:0;min-height:0}
.sw-ap-modal.is-floating-islands .sw-ap-main:not(.is-toc-drawer):not(.is-cmt-drawer){overflow:visible}
.sw-ap-modal.is-floating-islands .sw-ap-main.is-toc-drawer,
.sw-ap-modal.is-floating-islands .sw-ap-main.is-cmt-drawer{border-radius:var(--sw-card-rad,12px)}
.sw-ap-modal.is-floating-islands .sw-ap-toc{border-radius:var(--sw-card-rad,12px);background:var(--sw-split-side);border:1px solid var(--sw-hairline);box-shadow:var(--sw-split-shadow);overflow:hidden}
.sw-ap-modal.is-floating-islands .sw-ap-toc.is-drawer{border-radius:var(--sw-card-rad,12px);box-shadow:8px 0 28px rgba(15,23,42,.24)}
.sw-ap-modal.is-floating-islands .sw-ap-toc-h{height:44px;min-height:44px;padding:0 10px 0 12px;background:transparent;border-bottom:1px solid var(--sw-hairline);box-sizing:border-box}
.sw-ap-modal.is-floating-islands .sw-ap-toc-hbtn{height:24px;padding:0 7px;border-color:transparent;border-radius:6px;background:rgba(15,23,42,.045);color:var(--sw-ink2,#475569);font-size:12px;line-height:1;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;transition:background-color .12s,color .12s}
.sw-ap-modal.is-floating-islands .sw-ap-toc-hbtn:hover:not(:disabled){background:rgba(15,23,42,.085);border-color:transparent;color:#0f172a}
.sw-ap-modal.is-floating-islands .sw-ap-toc-b{scrollbar-width:thin;scrollbar-color:rgba(15,23,42,.16) transparent}
.sw-ap-modal.is-floating-islands .sw-ap-toc-b::-webkit-scrollbar{width:4px;height:4px}
.sw-ap-modal.is-floating-islands .sw-ap-toc-b::-webkit-scrollbar-track{background:transparent}
.sw-ap-modal.is-floating-islands .sw-ap-toc-b::-webkit-scrollbar-thumb{background:rgba(15,23,42,.16);border-radius:999px}
.sw-ap-modal.is-floating-islands .sw-ap-toc-b::-webkit-scrollbar-thumb:hover{background:rgba(15,23,42,.28)}
.sw-ap-modal.is-floating-islands .sw-ap-canvas-wrap{position:relative;border-radius:var(--sw-card-rad,12px);background:var(--sw-split-body);border:1px solid var(--sw-hairline);box-shadow:var(--sw-split-shadow);overflow:hidden}
.sw-ap-modal.is-floating-islands .sw-ap-canvas{background:var(--sw-paper-stage,#ebeef3);padding:22px 24px 64px}
.sw-ap-modal.is-floating-islands .sw-ap-comments{background:var(--sw-split-side);border:1px solid var(--sw-hairline);border-radius:var(--sw-card-rad,12px);box-shadow:var(--sw-split-shadow);overflow:hidden;font-family:var(--sw-font-sans)}
.sw-ap-modal.is-floating-islands .sw-ap-comments.is-drawer{box-shadow:-8px 0 28px rgba(15,23,42,.24)}
.sw-ap-modal.is-floating-islands .sw-ap-cmt-h{height:44px;min-height:44px;padding:0 10px 0 12px;background:transparent;border-bottom:1px solid var(--sw-hairline);box-sizing:border-box}
.sw-ap-modal.is-floating-islands .sw-ap-cmt-ht{font-size:13px;font-weight:650;color:var(--sw-ink)}
.sw-ap-modal.is-floating-islands .sw-ap-cmt-filters{padding:8px 10px;background:transparent;border-bottom:1px solid var(--sw-hairline)}
.sw-ap-modal.is-floating-islands .sw-ap-cmt-selbtn{font-size:12px}
.sw-ap-modal.is-floating-islands .sw-ap-cmt-list{background:transparent;padding:8px 10px;scrollbar-width:thin;scrollbar-color:rgba(15,23,42,.16) transparent}
.sw-ap-modal.is-floating-islands .sw-ap-cmt-list::-webkit-scrollbar{width:4px;height:4px}
.sw-ap-modal.is-floating-islands .sw-ap-cmt-list::-webkit-scrollbar-track{background:transparent}
.sw-ap-modal.is-floating-islands .sw-ap-cmt-list::-webkit-scrollbar-thumb{background:rgba(15,23,42,.16);border-radius:999px}
.sw-ap-modal.is-floating-islands .sw-ap-cmt-list::-webkit-scrollbar-thumb:hover{background:rgba(15,23,42,.28)}
.sw-ap-modal.is-floating-islands .sw-ap-cmt-card{border-color:var(--sw-hairline);border-radius:10px;background:var(--sw-modal-card,var(--sw-card,#ffffff));box-shadow:0 1px 2px rgba(15,23,42,.04)}
.sw-ap-modal.is-floating-islands .sw-ap-cmt-card:hover{border-color:rgba(37,99,235,.32);background:#f8fafc}
.sw-ap-modal.is-floating-islands .sw-ap-cmt-card-acts{border-top-color:var(--sw-hairline)}
.sw-ap-modal.is-floating-islands .sw-ap-cmt-card-acts .sw-mini{height:24px;min-height:24px;padding:0 8px;border-color:transparent;border-radius:6px;background:rgba(15,23,42,.05);color:var(--sw-ink2,#475569);font-size:12px;font-weight:500}
.sw-ap-modal.is-floating-islands .sw-ap-cmt-card-acts .sw-mini:hover:not(:disabled){background:rgba(15,23,42,.095);border-color:transparent;color:#0f172a}
.sw-ap-modal.is-floating-islands .sw-ap-cmt-card-acts .sw-mini.danger{background:rgba(220,38,38,.09);color:#dc2626}
.sw-ap-modal.is-floating-islands .sw-ap-cmt-card-acts .sw-mini.danger:hover:not(:disabled){background:rgba(220,38,38,.16);color:#b91c1c}
.sw-ap-modal.is-floating-islands .sw-ap-btn{background:rgba(15,23,42,.045);border-color:transparent;color:#334155;border-radius:7px}
.sw-ap-modal.is-floating-islands .sw-ap-btn:hover:not(:disabled){background:rgba(15,23,42,.085);border-color:transparent;color:#0f172a}
.sw-ap-modal.is-floating-islands .sw-ap-btn.on{background:rgba(37,99,235,.12);border-color:transparent;color:#1d4ed8}
.sw-ap-modal.is-floating-islands .sw-ap-toc-toggle{background:rgba(15,23,42,.045);border-color:transparent;color:#334155;border-radius:7px;box-shadow:none}
.sw-ap-modal.is-floating-islands .sw-ap-toc-toggle:hover:not(:disabled){background:rgba(15,23,42,.085);border-color:transparent;color:#0f172a}
.sw-ap-modal.is-floating-islands .sw-ap-toc-toggle.on{background:rgba(37,99,235,.12);border-color:transparent;color:#1d4ed8;box-shadow:none}
.sw-ap-modal.is-floating-islands .sw-ap-fmtbox{background:rgba(15,23,42,.045);border-color:transparent;border-radius:7px}
.sw-ap-modal.is-floating-islands .sw-ap-fmtbox:hover{background:rgba(15,23,42,.065);border-color:transparent}
.sw-ap-modal.is-floating-islands .sw-ap-fmtlbl{border-right-color:var(--sw-hairline,rgba(15,23,42,.10))}
.sw-ap-modal.is-floating-islands .sw-ap-fmtbox .sw-tb-selbtn.sw-ap-fmtsel:hover:not(:disabled),
.sw-ap-modal.is-floating-islands .sw-ap-fmtbox .sw-tb-selbtn.sw-ap-fmtsel.on{background:rgba(15,23,42,.06);border-color:transparent;color:#0f172a}
.sw-ap-modal.is-floating-islands .sw-ap-fmtcust{border-left-color:var(--sw-hairline,rgba(15,23,42,.10))}
.sw-ap-modal.is-floating-islands .sw-ap-fmtcust:hover:not(:disabled){background:rgba(37,99,235,.10);color:#1d4ed8}
.sw-ap-modal.is-floating-islands .sw-ap-seg{background:rgba(15,23,42,.055);border-color:transparent}
.sw-ap-modal.is-floating-islands .sw-ap-seg-b:hover:not(.on):not(.active){background:rgba(15,23,42,.045);color:#0f172a}
.sw-ap-modal.is-floating-islands .sw-ap-seg-b.on,
.sw-ap-modal.is-floating-islands .sw-ap-seg-b.active{background:#ffffff;color:#0f172a;box-shadow:0 1px 2px rgba(15,23,42,.08)}
.sw-ap-modal.is-floating-islands .sw-ap-top-r .sw-ap-ghost.on{background:rgba(37,99,235,.12);border-color:transparent;color:#1d4ed8}
.sw-canvas-floatpill.sw-ap-floatpill{gap:4px;padding:3px 10px 3px 5px}
.sw-ap-modal.is-floating-islands .sw-ap-floatpill .sw-ap-seg{height:24px;min-height:24px;padding:1px;border-radius:999px;background:rgba(15,23,42,.06);border-color:transparent}
.sw-ap-modal.is-floating-islands .sw-ap-floatpill .sw-ap-seg-b{padding:0 9px;font-size:12px;border-radius:999px}
.sw-ap-modal.is-floating-islands .sw-ap-floatpill .sw-ap-zoom{height:24px}
.sw-ap-modal.is-floating-islands .sw-ap-floatpill .sw-ap-zoom .sw-ap-iconbtn{width:24px;height:24px;min-height:24px;border-radius:999px}
.sw-ap-modal.is-floating-islands .sw-ap-floatpill .sw-ap-zoom .sw-tb-selbtn.sw-ap-zsel-bare{height:24px;border-radius:999px}
.sw-ap-modal.is-floating-islands .sw-ap-floatpill .sw-ap-pgctrl{gap:4px;font-size:12px;color:var(--sw-ink2,#475569);padding-right:2px}
.sw-ap-modal.is-floating-islands .sw-ap-pgin{width:44px;height:22px;padding:0 4px;border:1px solid var(--sw-hairline,rgba(15,23,42,.12));border-radius:6px;background:rgba(15,23,42,.04);color:#0f172a;text-align:center;font-size:12px;box-sizing:border-box;outline:none;transition:border-color .14s,box-shadow .14s,background-color .14s}
.sw-ap-modal.is-floating-islands .sw-ap-pgin:focus{border-color:#2563eb;background:#ffffff;box-shadow:0 0 0 2px rgba(37,99,235,.14)}
@media (max-width:1320px){
  .sw-ap-modal.is-floating-islands .sw-ap-top-tools{background:transparent;border-top-color:var(--sw-hairline)}
}
@media (hover:none),(pointer:coarse){
  .sw-ap-pagegap.is-auto .sw-ap-pagegap-pill{opacity:1;pointer-events:auto;transform:scale(1)}
  .sw-ap-badges.is-hover-all{opacity:1}
  .sw-ap-badges.is-hover-all .sw-ap-pageact,
  .sw-ap-badges.is-hover-acts .sw-ap-pageact{opacity:1;pointer-events:auto}
}
@keyframes sw-ap-skel-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}
@keyframes sw-ap-sync-pulse{0%,100%{opacity:.45;transform:scale(.88)}50%{opacity:1;transform:scale(1)}}
.sw-ap-sync-hint{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;background:rgba(37,99,235,.07);color:var(--sw-mut,#64748b);font-size:12px;font-weight:500;line-height:1.4;white-space:nowrap;flex:none}
.sw-ap-sync-dot{width:6px;height:6px;border-radius:50%;background:#3b82f6;flex:none;animation:sw-ap-sync-pulse 1.5s ease-in-out infinite}
.sw-ap-toc-preview{display:flex;flex-direction:column;gap:1px}
.sw-ap-toci.is-skel-outline{opacity:.74;cursor:default;pointer-events:none}
.sw-ap-toc-skel{display:flex;flex-direction:column;gap:8px;padding:8px 8px 10px 4px}
.sw-ap-toc-skel-row{display:flex;align-items:center;gap:7px;height:22px;box-sizing:border-box}
.sw-ap-toc-skel-dot{width:6px;height:6px;border-radius:50%;background:rgba(15,23,42,.12);flex:none}
.sw-ap-skel-bar{display:block;border-radius:4px;background:linear-gradient(90deg,#eef2f6 25%,#e2e8f0 50%,#eef2f6 75%);background-size:200% 100%;animation:sw-ap-skel-shimmer 1.8s ease-in-out infinite}
.sw-ap-toc-skel-bar{height:11px;border-radius:4px}
.sw-ap-toc-skel-bar.is-l1{height:12.5px}
.sw-ap-skel-stage{display:flex;justify-content:center;align-items:flex-start;width:100%;padding:2px 0 24px;box-sizing:border-box}
.sw-ap-skel-sheet{position:relative;width:min(794px,100%);aspect-ratio:794/1123;min-height:min(960px,calc(100vh - 150px));background:#fff;border-radius:2px;box-shadow:0 3px 14px rgba(15,23,42,.14),0 0 0 1px rgba(15,23,42,.06);padding:clamp(28px,6vw,76px) clamp(22px,8vw,96px);box-sizing:border-box;display:flex;flex-direction:column;gap:22px;overflow:hidden}
.sw-ap-skel-status{align-self:center;display:inline-flex;align-items:center;gap:7px;padding:5px 13px;border-radius:999px;background:#f8fafc;border:1px solid #e2e8f0;color:var(--sw-ink2,#475569);font-family:var(--sw-font-sans);font-size:12.5px;font-weight:500;line-height:1.4}
.sw-ap-skel-hdr{display:flex;justify-content:flex-end;padding-bottom:8px;border-bottom:1px solid #e2e8f0}
.sw-ap-skel-hdr-bar{width:34%;height:10px}
.sw-ap-skel-h1-wrap{display:flex;justify-content:center;padding:8px 0 4px}
.sw-ap-skel-h1{width:44%;height:22px;border-radius:5px}
.sw-ap-skel-para{display:flex;flex-direction:column;gap:12px}
.sw-ap-skel-h2{width:32%;height:16px;margin-bottom:4px;border-radius:4px}
.sw-ap-skel-h2.is-narrow{width:26%}
.sw-ap-skel-line{width:100%;height:12px}
.sw-ap-skel-line.is-indent{width:calc(100% - 28px);margin-left:28px}
.sw-ap-skel-line.is-mid{width:84%}
.sw-ap-skel-line.is-short{width:62%}
.sw-ap-skel-tbl-wrap{display:flex;flex-direction:column;align-items:center;gap:10px;padding:6px 0}
.sw-ap-skel-cap{width:36%;height:12px}
.sw-ap-skel-tbl{width:100%;border:1px solid #e2e8f0;border-radius:4px;overflow:hidden;display:flex;flex-direction:column}
.sw-ap-skel-tbl-row{display:grid;grid-template-columns:1.1fr 1.6fr 1fr 1fr;gap:12px;padding:10px 12px;border-top:1px solid #eef2f6;box-sizing:border-box}
.sw-ap-skel-tbl-row.is-head{border-top:none;background:#f8fafc}
.sw-ap-skel-cell{width:85%;height:11px}
.sw-ap-skel-ftr{margin-top:auto;padding-top:16px;display:flex;justify-content:center}
.sw-ap-skel-ftr-bar{width:42px;height:10px}
@media (prefers-reduced-motion:reduce){
  .sw-ap-skel-bar,.sw-ap-sync-dot{animation:none !important}
  .sw-ap-skel-bar{background:#e2e8f0}
}
.sw-be-vspacer,.sw-md-vspacer{width:100%;flex:none;pointer-events:none;box-sizing:border-box;overflow-anchor:none}
.sw-utbl-grid,.sw-utbl-vspacer{overflow-anchor:none}
.sw-utbl-vspacer td{padding:0 !important;border:none !important;background:transparent !important;pointer-events:none}
.sw-art-view-suspended{min-height:1px;pointer-events:none}
`

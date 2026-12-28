/**
 * 全局原件管理（Global Originals Archive）专属样式表：
 * 复用全仓 .sw-nlm / .sw-nlm-left / .sw-nlm-edit / .sw-nlm-row 骨架与 .sw-kb-tmgr-* 统一标签弹窗样式，
 * 所有字号 >= 12px，全面适配三套亮色、暗黑模式、右侧并排停靠分屏及平板/手机竖横屏。
 */
export const ORIGINALS_CSS = `
.sw-orig-sheet>.sw-sheet-b{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;overflow:hidden}
.sw-orig-sheet .sw-nlm{position:relative;display:flex;flex-direction:column;flex:1 1 auto;min-height:0}
.sw-orig-sheet .sw-nlm-body{display:flex;flex:1 1 auto;min-height:560px}
.sw-orig-sheet .sw-nlm-edit{display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden;background:var(--sw-pane-main)}
.sw-orig-viewseg{margin-left:6px;flex:none}
.sw-orig-ltop{display:flex;flex-direction:column;gap:8px;padding:10px 10px 8px;border-bottom:1px solid var(--sw-line,#e5e7eb);background:var(--sw-card,#fff);flex:none;box-sizing:border-box}
.sw-orig-exp-toprow{display:flex;flex-direction:column;gap:8px;width:100%;min-width:0;box-sizing:border-box}
.sw-orig-search-box{position:relative;display:flex;align-items:center;width:100%;height:32px;border:1px solid #d5dce6;border-radius:8px;background:#f8fafc;padding:0 8px 0 10px;gap:6px;box-sizing:border-box;transition:border-color .14s,background-color .14s,box-shadow .14s}
.sw-orig-search-box:hover{border-color:#b8c4d4;background:#ffffff}
.sw-orig-search-box:focus-within{border-color:#2563eb;background:#ffffff;box-shadow:0 0 0 3px rgba(37,99,235,.12)}
.sw-orig-search-in{flex:1 1 auto;min-width:0;width:100%;height:100%;padding:0;margin:0;border:none;background:transparent;outline:none;box-shadow:none;font:inherit;font-size:12.5px;color:var(--sw-ink,#0f172a)}
.sw-orig-search-in::placeholder{color:#94a3b8}
.sw-uisel-btn.is-block.sw-orig-exp-sel{height:32px;min-height:32px;border-radius:8px;font-size:12.5px}
.sw-orig-proj-pill{display:inline-flex;align-items:center;height:21px;max-width:100%;padding:0 8px;border-radius:999px;background:var(--sw-pill-blue-bg,rgba(37,99,235,.10));border:1px solid transparent;color:var(--sw-pill-blue-fg,#1d4ed8);font-size:12px;font-weight:500;line-height:1;overflow:hidden;white-space:nowrap;flex:none;box-sizing:border-box}
.sw-orig-cat-pill{display:inline-flex;align-items:center;height:21px;padding:0 7px;border-radius:999px;background:var(--sw-pill-neutral-bg,rgba(15,23,42,.055));border:1px solid transparent;color:var(--sw-pill-neutral-fg,var(--sw-ink2,#475569));font-size:12px;font-weight:500;line-height:1;white-space:nowrap;flex:none;box-sizing:border-box}
.sw-orig-cat-pill.is-deliv{background:var(--sw-pill-amber-bg,rgba(217,119,6,.11));border-color:transparent;color:var(--sw-pill-amber-fg,#b45309)}
.sw-orig-sheet .sw-nlm-tag,.sw-orig-sheet .sw-nlm-belong{height:21px;padding:0 8px;border-radius:999px;font-size:12px;font-weight:500;line-height:1;box-sizing:border-box}

.sw-orig-kinds-hs{width:100%;flex:none;--sw-hscroll-bg:var(--sw-card,#ffffff)}
.sw-orig-tags-hs{padding-top:6px;border-top:1px dashed var(--sw-line,#e5e7eb)}
.sw-orig-kind-pill{display:inline-flex;align-items:center;justify-content:center;height:25px;padding:0 9px;border-radius:999px;border:1px solid transparent;background:rgba(15,23,42,.05);color:var(--sw-ink,#334155);font:inherit;font-size:12px;font-weight:500;line-height:1;white-space:nowrap;flex:none;box-sizing:border-box;cursor:pointer;transition:background .12s,border-color .12s,color .12s}
.sw-orig-kind-pill:hover{border-color:transparent;color:#0f172a;background:rgba(15,23,42,.09)}
.sw-orig-kind-pill.on{border-color:transparent;background:#2563eb;color:#ffffff;font-weight:600}
.sw-orig-tag-pill{display:inline-flex;align-items:center;gap:4px;height:25px;padding:0 9px;border-radius:999px;border:1px solid transparent;background:rgba(15,23,42,.05);color:var(--sw-ink,#334155);font:inherit;font-size:12px;font-weight:500;line-height:1;white-space:nowrap;flex:none;box-sizing:border-box;cursor:pointer;transition:background .12s,border-color .12s,color .12s}
.sw-orig-tag-pill:hover{border-color:transparent;background:rgba(15,23,42,.09);color:#0f172a}
.sw-orig-tag-pill.on{border-color:transparent;background:#2563eb;color:#ffffff;font-weight:600}

.sw-orig-badge{display:inline-flex;align-items:center;justify-content:center;height:20px;min-width:34px;padding:0 6px;border-radius:5px;font-size:12px;font-weight:600;line-height:1;white-space:nowrap;flex:none;box-sizing:border-box;border:1px solid transparent}
.sw-orig-badge.is-pdf{background:#fef2f2;border-color:#fecaca;color:#b91c1c}
.sw-orig-badge.is-doc{background:#eff6ff;border-color:#bfdbfe;color:#1d4ed8}
.sw-orig-badge.is-sheet{background:#ecfdf5;border-color:#a7f3d0;color:#047857}
.sw-orig-badge.is-image{background:#f3e8ff;border-color:#d8b4fe;color:#6b21a8}
.sw-orig-badge.is-vector{background:#eef2ff;border-color:#c7d2fe;color:#4338ca}
.sw-orig-badge.is-slide{background:#fff7ed;border-color:#fed7aa;color:#c2410c}
.sw-orig-badge.is-text,.sw-orig-badge.is-other{background:#f1f5f9;border-color:#cbd5e1;color:var(--sw-ink2,#475569)}

.sw-orig-row{display:flex;align-items:flex-start;gap:8px;width:100%;text-align:left;padding:8px 10px}
.sw-orig-row-body{display:flex;flex-direction:column;gap:3px;flex:1 1 auto;min-width:0}
.sw-orig-row-top{display:flex;align-items:center;gap:6px;min-width:0}
.sw-orig-row-title{font-size:13px;font-weight:600;color:var(--sw-ink,#0f172a);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1 1 auto;min-width:0}
.sw-orig-row-sub{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--sw-mut,#64748b);min-width:0}
.sw-orig-row-fname{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:150px}
.sw-orig-row-title.sw-mq-wrap.is-overflow,.sw-orig-row-title.sw-mq-wrap[data-sw-mq-state="overflow"],.sw-orig-row-fname.sw-mq-wrap.is-overflow,.sw-orig-row-fname.sw-mq-wrap[data-sw-mq-state="overflow"],.sw-orig-ref-fname.sw-mq-wrap.is-overflow,.sw-orig-ref-fname.sw-mq-wrap[data-sw-mq-state="overflow"],.sw-kb-ref-title.sw-mq-wrap[data-sw-mq-state="overflow"]{text-overflow:clip}
.sw-orig-pick-title{flex:1 1 auto;min-width:0}

.sw-orig-sheet .sw-orig-sticky{height:auto;min-height:0;padding:10px 18px;gap:6px;flex-direction:column;align-items:stretch;flex-wrap:nowrap;box-sizing:border-box}
.sw-orig-sheet .sw-orig-sticky .sw-nlm-sticky-l{display:flex;flex-direction:column;gap:4px;flex:none;width:100%;min-width:0}
.sw-orig-title-line{display:flex;align-items:center;gap:7px;min-width:0}
.sw-orig-title-line .sw-orig-badge{margin-top:0;flex:none}
.sw-orig-exp-title{flex:1 1 auto;min-width:0;max-width:100%;font-size:14.5px;font-weight:600;line-height:1.38;text-align:left;color:var(--sw-ink,#0f172a);display:block;overflow:hidden;white-space:nowrap;box-sizing:border-box}
.sw-orig-title-btn{flex:1 1 auto;min-width:0;max-width:100%;font:inherit;font-size:14.5px;font-weight:600;line-height:1.38;text-align:left;color:var(--sw-ink,#0f172a);padding:1px 6px;margin:-1px 0 -1px -6px;border:1px solid transparent;border-radius:6px;background:transparent;display:block;overflow:hidden;white-space:nowrap;cursor:pointer;box-sizing:border-box;transition:background .14s,border-color .14s}
.sw-orig-title-btn>.sw-mq-wrap{display:block;width:100%}
.sw-orig-title-btn:hover{background:var(--sw-soft,#f1f5f9);border-color:var(--sw-line,#cbd5e1)}
.sw-orig-title-btn:active .sw-mq-wrap.is-overflow>.sw-mq-inner,.sw-orig-title-btn:active .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner,.sw-orig-proj-pill:active .sw-mq-wrap.is-overflow>.sw-mq-inner,.sw-orig-proj-pill:active .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner,.sw-orig-row-tag:active .sw-mq-wrap.is-overflow>.sw-mq-inner,.sw-orig-row-tag:active .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner,.sw-orig-tags-meta .sw-uip-badge:active .sw-mq-wrap.is-overflow>.sw-mq-inner,.sw-orig-tags-meta .sw-uip-badge:active .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner{animation-play-state:paused}
@media (hover: hover) and (pointer: fine){
  .sw-orig-title-btn:hover .sw-mq-wrap.is-overflow>.sw-mq-inner,.sw-orig-title-btn:hover .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner,.sw-orig-proj-pill:hover .sw-mq-wrap.is-overflow>.sw-mq-inner,.sw-orig-proj-pill:hover .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner,.sw-orig-row-tag:hover .sw-mq-wrap.is-overflow>.sw-mq-inner,.sw-orig-row-tag:hover .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner,.sw-orig-tags-meta .sw-uip-badge:hover .sw-mq-wrap.is-overflow>.sw-mq-inner,.sw-orig-tags-meta .sw-uip-badge:hover .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner{animation-play-state:paused}
}
.sw-orig-title-in{font-size:14.5px;font-weight:600;height:30px;padding:0 8px;flex:1 1 auto;min-width:0;max-width:520px}
.sw-orig-tags-meta{display:flex;align-items:center;flex-wrap:wrap;gap:5px 7px;min-width:0;margin-top:2px}
.sw-orig-tags-meta .sw-orig-proj-pill{max-width:min(260px,100%);overflow:hidden}
.sw-orig-tags-meta .sw-uip-badge{max-width:200px;overflow:hidden}
.sw-orig-proj-pill>.sw-mq-wrap,.sw-orig-row-tag>.sw-mq-wrap,.sw-orig-tags-meta .sw-uip-badge>.sw-mq-wrap{flex:0 1 auto;min-width:0;max-width:100%;line-height:1.35}
.sw-orig-proj-pill>.sw-mq-wrap.sw-pill-mq,.sw-orig-row-tag>.sw-mq-wrap.sw-pill-mq,.sw-orig-tags-meta .sw-uip-badge>.sw-mq-wrap.sw-pill-mq{max-width:var(--sw-pill-text-cap,6em)}
.sw-orig-meta-txt{font-size:12px;line-height:1.4;color:var(--sw-dim,#6b7280);white-space:nowrap;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.sw-orig-det-acts{display:inline-flex;align-items:center;justify-content:flex-start;gap:6px;flex:none;flex-wrap:wrap}
.sw-orig-det-acts>.sw-uip-btn{height:28px;min-height:28px}
.sw-orig-det-acts>.sw-btn,
.sw-orig-det-acts>.sw-mini,
.sw-orig-det-acts>a.sw-btn,
.sw-orig-det-acts>.sw-inline-confirm{height:28px;min-height:28px;padding:0 10px;font-size:12.5px;line-height:1;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;text-decoration:none;white-space:nowrap}
.sw-orig-det-acts>.sw-btn:not(.pri),
.sw-orig-det-acts>a.sw-btn:not(.pri){background:var(--sw-card,#ffffff);border:1px solid var(--sw-btn-bd,#d1d5db);border-radius:7px;color:var(--sw-ink,#0f172a);font-weight:500}
.sw-orig-det-acts>.sw-btn:not(.pri):hover:not(:disabled),
.sw-orig-det-acts>a.sw-btn:not(.pri):hover:not(:disabled){background:var(--sw-soft,#f8fafc);border-color:#cbd5e1;color:var(--sw-ink,#0f172a)}
.sw-orig-det-acts>.sw-inline-confirm{padding:0;gap:5px}
.sw-orig-det-acts>.sw-inline-confirm>.sw-mini{height:30px;min-height:30px;padding:0 10px;font-size:12.5px;line-height:1;box-sizing:border-box}
.sw-orig-sheet .sw-mini.danger{background:var(--sw-danger-bg,#dc2626);border-color:var(--sw-danger-bg,#dc2626);color:#fff;font-weight:600}
.sw-orig-sheet .sw-mini.danger:hover:not(:disabled){background:var(--sw-danger-hov,#b91c1c);border-color:var(--sw-danger-hov,#b91c1c);color:#fff}

.sw-orig-note-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 18px;border-bottom:1px solid var(--sw-line,#e2e8f0);background:var(--sw-soft,#f8fafc);font-size:12.5px;color:var(--sw-ink2,#475569);flex:none}
.sw-orig-note-lbl{font-weight:600;color:var(--sw-ink2,#334155);white-space:nowrap;flex:none}
.sw-orig-note-txt{flex:1 1 220px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--sw-ink2,#475569)}
.sw-orig-note-txt.is-empty{color:var(--sw-mut,#64748b)}
.sw-orig-note-in{flex:1 1 240px;min-width:180px;height:30px;font-size:12.5px}
.sw-orig-note-add-btn{display:inline-flex;align-items:center;height:21px;padding:0 8px;border-radius:999px;border:1px dashed var(--sw-line,#cbd5e1);background:transparent;color:var(--sw-mut,#64748b);font-size:12px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;flex:none;box-sizing:border-box;transition:background .12s,border-color .12s,color .12s}
.sw-orig-note-add-btn:hover{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8}
.sw-orig-note-add-btn.is-has-note{border-style:solid;border-color:#bfdbfe;background:#eff6ff;color:#1d4ed8}
.sw-orig-note-inline{display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;border:1px solid var(--sw-line,#e2e8f0);background:var(--sw-card,#fff);font-size:12px;color:var(--sw-ink2,#475569);flex:none;box-sizing:border-box}
.sw-orig-note-inline-txt{flex:1 1 auto;min-width:0;line-height:1.45;word-break:break-word;color:var(--sw-ink2,#475569)}

.sw-orig-prev-wrap{flex:1 1 auto;min-height:0;overflow:auto;display:flex;flex-direction:column;padding:16px 18px;gap:12px;box-sizing:border-box}
.sw-orig-img-box{display:flex;flex-direction:column;gap:10px;flex:1 1 auto;min-height:260px}
.sw-orig-prev-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12.5px;color:var(--sw-mut,#64748b);flex:none}
.sw-orig-img-stage{flex:1 1 auto;min-height:260px;display:flex;align-items:center;justify-content:center;padding:18px;border-radius:10px;border:1px solid var(--sw-line,#e2e8f0);overflow:auto;cursor:zoom-in}
.sw-orig-img-stage.is-checker{background-color:#f1f5f9;background-image:linear-gradient(45deg,#e2e8f0 25%,transparent 25%),linear-gradient(-45deg,#e2e8f0 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#e2e8f0 75%),linear-gradient(-45deg,transparent 75%,#e2e8f0 75%);background-size:18px 18px;background-position:0 0,0 9px,9px -9px,-9px 0}
.sw-orig-img-stage.is-white{background:#ffffff}
.sw-orig-img-stage img{max-width:100%;max-height:62vh;object-fit:contain;border-radius:4px;box-shadow:0 2px 10px rgba(15,23,42,.08)}

.sw-orig-pdf-host{flex:1 1 auto;min-height:0;min-width:0;display:flex;flex-direction:column}
.sw-orig-pdf-wrap{flex:1 1 auto;min-height:420px;display:flex;flex-direction:column;gap:8px}
.sw-orig-pdf-bar-hint{flex:1 1 160px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-orig-pdf-bar-acts{display:inline-flex;align-items:center;gap:6px;flex:none;flex-wrap:wrap}
.sw-orig-pdf-frame{flex:1 1 auto;width:100%;min-height:420px;border:1px solid var(--sw-line,#e2e8f0);border-radius:10px;background:#fff}
.sw-orig-pdf-fs-mask{position:fixed;inset:0;z-index:10950;display:flex;flex-direction:column;background:var(--sw-bg,#ffffff);color:var(--sw-ink,#0f172a);font-family:var(--sw-font-sans);box-sizing:border-box}
.sw-orig-pdf-fs-hd{display:flex;align-items:center;gap:8px;flex:none;min-height:44px;padding:calc(6px + env(safe-area-inset-top, 0px)) 12px 6px;background:var(--sw-pane-main,#ffffff);border-bottom:1px solid var(--sw-hairline,rgba(15,23,42,.10));box-sizing:border-box;-webkit-app-region:no-drag;app-region:no-drag}
.sw-orig-pdf-fs-back{flex:none;font-weight:600}
.sw-orig-pdf-fs-title{flex:1 1 auto;min-width:0;font-size:14px;font-weight:600;line-height:1.35;color:var(--sw-ink,#0f172a)}
.sw-orig-pdf-fs-acts{display:inline-flex;align-items:center;gap:6px;flex:none}
.sw-orig-pdf-fs-close{width:30px;height:30px;min-width:30px;min-height:30px;padding:0;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:8px}
.sw-orig-pdf-fs-body{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;background:var(--sw-paper-stage,#ebeef3);padding-bottom:env(safe-area-inset-bottom, 0px);box-sizing:border-box}
.sw-orig-pdf-fs-frame{width:100%;height:100%;flex:1 1 auto;min-height:0;border:none;display:block;background:#ffffff}
body:has(.sw-orig-pdf-fs-mask) .sw-im-fab{opacity:0;pointer-events:none;transform:translateY(16px)}
[data-sw-im-dock="1"] .sw-orig-pdf-fs-mask{top:var(--sw-im-dock-top,44px);left:calc(var(--sw-im-dock-left,0px) + var(--sw-im-dock-reserve-l,0px));right:var(--sw-im-dock-reserve-r,0px);bottom:0}

.sw-orig-paper-canvas{background:var(--sw-paper-stage,#ebeef3);padding:20px 24px 48px}
.sw-orig-sheet .sw-edpane-prev.is-paper-canvas{border:none;border-radius:0}
.sw-orig-paper-canvas.is-quick{border-radius:10px;border:1px solid var(--sw-hairline,rgba(15,23,42,.08));padding:16px;min-height:360px}
.sw-orig-mob-md{background:transparent}
.sw-orig-paper-trunc{width:100%;max-width:794px;margin:0 auto;box-sizing:border-box}
.sw-orig-trunc-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 12px;border-radius:9px;border:1px solid var(--sw-hairline,rgba(15,23,42,.08));background:var(--sw-pill-amber-bg,rgba(217,119,6,.10));color:var(--sw-pill-amber-fg,#b45309);font-size:12.5px}
.sw-orig-trunc-foot{margin-top:16px;padding-top:12px;border-top:1px dashed var(--sw-line,#e5e7eb);text-align:center;font-size:12px;color:var(--sw-dim,#6b7280);line-height:1.5}

.sw-orig-rich-host{position:relative;flex:1 1 auto;min-height:0;min-width:0;display:flex;flex-direction:column;overflow:hidden}
.sw-orig-rich-host.is-quick{min-height:420px;max-height:66vh;border-radius:10px;border:1px solid var(--sw-hairline,rgba(15,23,42,.08))}
.sw-orig-coverdoc-stage.is-quick,.sw-orig-slide-stage.is-quick{border:none;border-radius:0;min-height:0}
.sw-orig-coverdoc-stage .sw-covdesk,.sw-orig-paper-canvas .sw-covdesk{background:transparent;border:none;border-radius:0;padding:0;width:100%}
.sw-orig-mixed-cover{width:100%;min-width:0;display:flex;flex-direction:column;align-items:center}
.sw-orig-mob-md .sw-covdesk{background:transparent;border:none;border-radius:0;padding:0;width:100%;gap:12px}
.sw-orig-mob-md .sw-be-pagegap{background:transparent !important;box-shadow:none;padding:10px 0}
.sw-orig-slide-stage{gap:14px;align-items:stretch}
.sw-orig-slide-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;width:100%;max-width:960px;margin:0 auto;padding:7px 12px;border-radius:10px;border:1px solid var(--sw-hairline,rgba(15,23,42,.08));background:var(--sw-card,#ffffff);box-sizing:border-box;flex:none}
.sw-orig-slide-bar-l{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;flex:1 1 240px}
.sw-orig-slide-bar-r{display:inline-flex;align-items:center;gap:6px;flex:none}
.sw-orig-slide-notice{font-size:12px;line-height:1.45;color:var(--sw-ink2,#475569)}
.sw-orig-slide-warnbadge{cursor:pointer}
.sw-orig-slide-warns{width:100%;max-width:960px;margin:0 auto;padding:8px 14px 8px 28px;border-radius:9px;border:1px solid var(--sw-hairline,rgba(15,23,42,.08));background:var(--sw-pill-amber-bg,rgba(217,119,6,.10));color:var(--sw-pill-amber-fg,#b45309);font-size:12px;line-height:1.55;box-sizing:border-box;flex:none}
.sw-orig-slide-single{display:flex;flex-direction:column;align-items:center;gap:14px;width:100%;min-width:0;flex:1 1 auto}
.sw-orig-slide-list{display:flex;flex-direction:column;align-items:center;gap:22px;width:100%;min-width:0;padding-bottom:24px}
.sw-orig-slide-item{display:flex;flex-direction:column;align-items:center;gap:8px;width:100%;min-width:0}
.sw-orig-slide-idx{width:100%;max-width:960px;font-size:12px;font-weight:500;color:var(--sw-ink2,#475569);line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-orig-slide-frame{min-width:0;margin:0 auto;box-sizing:border-box}
.sw-orig-slide-pager{display:inline-flex;align-items:center;justify-content:center;gap:12px;padding:6px 10px;border-radius:999px;border:1px solid var(--sw-hairline,rgba(15,23,42,.08));background:var(--sw-card,#ffffff);box-shadow:0 2px 10px rgba(15,23,42,.05);flex:none}
.sw-orig-slide-counter{min-width:56px;text-align:center;font-size:12.5px;font-weight:600;color:var(--sw-ink,#0f172a);font-variant-numeric:tabular-nums}
.sw-orig-slide-notes{width:100%;max-width:960px;border-radius:10px;border:1px solid var(--sw-hairline,rgba(15,23,42,.08));background:var(--sw-card,#ffffff);overflow:hidden;box-sizing:border-box;flex:none}
.sw-orig-slide-notes-hd{width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border:none;background:transparent;color:var(--sw-ink,#0f172a);font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;text-align:left;box-sizing:border-box}
.sw-orig-slide-notes-hd:hover{background:var(--sw-soft,#f8fafc)}
.sw-orig-slide-notes-t{color:var(--sw-ink,#0f172a)}
.sw-orig-slide-notes-tog{font-size:12px;font-weight:500;color:var(--sw-mut,#64748b)}
.sw-orig-slide-notes-body{padding:0 12px 10px;border-top:1px solid var(--sw-hairline,rgba(15,23,42,.08));padding-top:8px;font-size:12.5px;line-height:1.65;color:var(--sw-ink2,#475569);white-space:pre-wrap;word-break:break-word}

.sw-orig-sheet-wrap{padding:12px 16px;gap:10px;overflow:hidden}
.sw-orig-sheet-root{display:flex;flex-direction:column;gap:8px;flex:1 1 auto;min-height:0;min-width:0}
.sw-orig-sheet-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;flex:none}
.sw-orig-sheet-tabs{display:flex;align-items:center;gap:5px;overflow-x:auto;overflow-y:hidden;flex:1 1 auto;min-width:0;scrollbar-width:none;-webkit-overflow-scrolling:touch}
.sw-orig-sheet-tabs::-webkit-scrollbar{display:none}
.sw-orig-sheet-tab{display:inline-flex;align-items:center;height:26px;padding:0 11px;border-radius:999px;border:1px solid transparent;background:rgba(15,23,42,.05);color:var(--sw-ink2,#475569);font-size:12.5px;font-weight:500;white-space:nowrap;flex:none;cursor:pointer;transition:background .12s,border-color .12s,color .12s}
.sw-orig-sheet-tab:hover{border-color:transparent;color:var(--sw-ink,#0f172a);background:rgba(15,23,42,.09)}
.sw-orig-sheet-tab.on{border-color:transparent;background:#2563eb;color:#ffffff;font-weight:600}
.sw-orig-sheet-dim{font-size:12px;color:var(--sw-mut,#64748b);white-space:nowrap;flex:none;font-variant-numeric:tabular-nums}
.sw-orig-sheet-fxbar{display:flex;align-items:center;gap:8px;height:28px;min-height:28px;padding:0 10px;border-radius:8px;border:1px solid var(--sw-hairline,rgba(15,23,42,.10));background:var(--sw-card,#fff);box-sizing:border-box;flex:none;min-width:0;overflow:hidden}
.sw-orig-sheet-coord{display:inline-flex;align-items:center;justify-content:center;min-width:44px;max-width:110px;height:20px;padding:0 7px;border-radius:5px;background:var(--sw-pill-neutral-bg,rgba(15,23,42,.06));color:var(--sw-mut,#64748b);font-family:var(--sw-font-mono);font-size:12px;font-weight:600;line-height:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:none;box-sizing:border-box}
.sw-orig-sheet-coord.is-active{background:var(--sw-pill-blue-bg,rgba(37,99,235,.10));color:var(--sw-pill-blue-fg,#1d4ed8)}
.sw-orig-sheet-fxicon{font-family:Georgia,"Times New Roman",serif;font-style:italic;font-weight:700;font-size:12.5px;color:var(--sw-mut,#64748b);flex:none;user-select:none}
.sw-orig-sheet-fxicon.is-formula{color:var(--sw-accent,#2563eb)}
.sw-orig-sheet-fxplaceholder{flex:1 1 auto;min-width:0;font-size:12px;color:var(--sw-mut,#64748b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-orig-sheet-fxval{display:flex;align-items:center;gap:8px;flex:1 1 auto;min-width:0;overflow:hidden}
.sw-orig-sheet-fxtext{flex:1 1 auto;min-width:0;font-size:12.5px;color:var(--sw-ink,#0f172a);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-orig-sheet-fxtext.is-formula{font-family:var(--sw-font-mono);color:var(--sw-accent,#2563eb);font-weight:500}
.sw-orig-sheet-fxtext.is-empty{color:var(--sw-mut,#64748b)}
.sw-orig-sheet-fxres{flex:none;max-width:180px;font-size:12px;color:var(--sw-mut,#64748b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}
.sw-orig-sheet-copied{flex:none;padding:1px 7px;border-radius:999px;background:var(--sw-pill-green-bg,rgba(16,185,129,.12));color:var(--sw-pill-green-fg,#047857);font-size:12px;font-weight:500;line-height:1.4;white-space:nowrap}
.sw-orig-sheet-stage{position:relative;flex:1 1 auto;min-height:240px;min-width:0;display:flex;flex-direction:column;outline:none}
.sw-orig-sheet-stage .sw-tbl-statsbar{right:12px;bottom:10px;font-size:12px}
.sw-orig-sheet-scroll{flex:1 1 auto;min-height:240px;overflow:auto;border:1px solid var(--sw-line,#cbd5e1);border-radius:10px;background:var(--sw-card,#fff);box-shadow:0 1px 4px rgba(15,23,42,.04);-webkit-overflow-scrolling:touch}
.sw-orig-sheet-tbl{border-collapse:separate;border-spacing:0;width:max-content;min-width:100%;font-size:12.5px;line-height:1.45;color:var(--sw-ink,#0f172a);user-select:none}
.sw-orig-sheet-corner{position:sticky;top:0;left:0;z-index:4;width:44px;min-width:44px;background:#eef2f7;color:var(--sw-mut,#64748b);font-size:12px;font-weight:600;text-align:center;border-right:1px solid #cbd5e1;border-bottom:1px solid #cbd5e1;cursor:pointer;user-select:none;transition:background-color .12s,color .12s}
.sw-orig-sheet-corner:hover{background:#e2e8f0;color:var(--sw-ink,#0f172a)}
.sw-orig-sheet-corner.is-sel{background:#dbeafe;color:#1d4ed8}
.sw-orig-sheet-colh{position:sticky;top:0;z-index:3;min-width:88px;padding:5px 10px;background:#f1f5f9;color:var(--sw-ink2,#475569);font-weight:600;font-size:12px;text-align:center;border-right:1px solid #e2e8f0;border-bottom:1px solid #cbd5e1;user-select:none;cursor:pointer;transition:background-color .12s,color .12s}
.sw-orig-sheet-colh:hover{background:#e2e8f0;color:var(--sw-ink,#0f172a)}
.sw-orig-sheet-colh.is-sel{background:#dbeafe;color:#1d4ed8}
.sw-orig-sheet-rowh{position:sticky;left:0;z-index:2;width:44px;min-width:44px;padding:5px 6px;background:#f8fafc;color:var(--sw-mut,#64748b);font-weight:600;font-size:12px;text-align:center;font-variant-numeric:tabular-nums;border-right:1px solid #cbd5e1;border-bottom:1px solid #e2e8f0;user-select:none;cursor:pointer;transition:background-color .12s,color .12s}
.sw-orig-sheet-rowh:hover{background:#e2e8f0;color:var(--sw-ink,#0f172a)}
.sw-orig-sheet-rowh.is-sel{background:#dbeafe;color:#1d4ed8}
.sw-orig-sheet-td{position:relative;min-width:88px;max-width:340px;padding:6px 10px;border-right:1px solid #e2e8f0;border-bottom:1px solid #e2e8f0;background:var(--sw-card,#fff);color:var(--sw-ink,#0f172a);vertical-align:middle;white-space:pre-wrap;word-break:break-word;cursor:cell}
.sw-orig-sheet-tbl tbody tr:hover>.sw-orig-sheet-td:not(.has-fill):not(.is-in-range){background:#f8fbff}
.sw-orig-sheet-td.is-num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-orig-sheet-td.is-merged{background:#fafcff}
.sw-orig-sheet-td.has-fill,.sw-orig-sheet-tbl tbody tr:hover>.sw-orig-sheet-td.has-fill,.sw-orig-sheet-td.is-merged.has-fill{background:var(--sw-cell-bg)}
.sw-orig-sheet-td.has-fg{color:var(--sw-cell-fg)}
.sw-orig-sheet-td.is-bold{font-weight:700}
.sw-orig-sheet-td.is-in-range:not(.has-fill){background:rgba(37,99,235,.10)}
.sw-orig-sheet-td.is-in-range.has-fill{box-shadow:inset 0 0 0 9999px rgba(37,99,235,.16)}
.sw-orig-sheet-td.is-sel{box-shadow:inset 0 0 0 2px var(--sw-accent,#2563eb)}
.sw-orig-sheet-td.is-in-range.has-fill.is-sel{box-shadow:inset 0 0 0 2px var(--sw-accent,#2563eb),inset 0 0 0 9999px rgba(37,99,235,.16)}
.sw-orig-sheet-td.has-formula::after{content:'';position:absolute;top:0;right:0;width:0;height:0;border-style:solid;border-width:0 7px 7px 0;border-color:transparent #2563eb transparent transparent;opacity:.72;pointer-events:none}
.sw-orig-sheet-empty{padding:32px 16px;text-align:center;font-size:13px;color:var(--sw-mut,#64748b)}

.sw-orig-text-wrap{display:flex;flex-direction:column;gap:8px;flex:1 1 auto;min-height:240px}
.sw-orig-text-box{flex:1 1 auto;min-height:0;overflow:auto;padding:16px 18px;border-radius:10px;border:1px solid var(--sw-line,#e2e8f0);background:var(--sw-card,#fff);box-sizing:border-box}
.sw-orig-text-pre{margin:0;padding:16px 18px;border-radius:10px;border:1px solid var(--sw-line,#e2e8f0);background:var(--sw-card,#fff);color:var(--sw-ink,#0f172a);font-family:var(--sw-font-mono);font-size:12.5px;line-height:1.65;white-space:pre-wrap;word-break:break-word;flex:1 1 auto;overflow:auto}
.sw-orig-text-box .sw-orig-text-pre{padding:0;border:none;border-radius:0;background:transparent;overflow:visible;flex:none}

.sw-orig-unsup-card{max-width:520px;margin:28px auto;padding:24px 28px;border-radius:12px;border:1px solid var(--sw-hairline,rgba(15,23,42,.08));background:var(--sw-card,#fff);display:flex;flex-direction:column;align-items:center;text-align:center;gap:10px;box-shadow:0 1px 4px rgba(15,23,42,.04)}
.sw-orig-unsup-title{font-size:15px;font-weight:700;color:var(--sw-ink,#0f172a);word-break:break-word}
.sw-orig-unsup-meta{font-size:12.5px;color:var(--sw-mut,#64748b)}
.sw-orig-unsup-tip{font-size:13px;color:var(--sw-ink2,#475569);line-height:1.6}
.sw-orig-unsup-acts{display:inline-flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap;margin-top:4px}

.sw-orig-dropmask{position:absolute;inset:0;z-index:20;display:flex;align-items:center;justify-content:center;background:rgba(37,99,235,.10);backdrop-filter:blur(2px);pointer-events:none}
.sw-orig-dropmask-box{padding:22px 32px;border-radius:14px;border:2px dashed #2563eb;background:var(--sw-card,#fff);color:#1d4ed8;font-size:15px;font-weight:700;box-shadow:0 8px 28px rgba(37,99,235,.18);text-align:center}
.sw-orig-pick-body{position:relative;padding:14px 18px;display:flex;flex-direction:column;gap:10px;max-height:66vh;min-height:240px;overflow:hidden;box-sizing:border-box}
.sw-orig-pick-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:nowrap;flex:none;min-width:0}
.sw-orig-pick-search{flex:1 1 180px;min-width:0}
.sw-orig-pick-upbtn{flex:0 0 auto;white-space:nowrap;height:32px;min-height:32px;padding:0 12px;font-size:12.5px}
.sw-orig-pick-dropbar{flex:none;padding:6px 10px;border-radius:8px;border:1px dashed var(--sw-line,#cbd5e1);background:var(--sw-soft,#f8fafc);color:var(--sw-mut,#64748b);font-size:12px;line-height:1.45}
.sw-orig-pick-list{flex:1 1 auto;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:8px;padding-right:2px}
.sw-orig-pick-empty-drop{width:100%;padding:26px 18px;border-radius:10px;border:1.5px dashed var(--sw-line,#cbd5e1);background:var(--sw-soft,#f8fafc);color:var(--sw-ink,#0f172a);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;text-align:center;cursor:pointer;font:inherit;transition:border-color .15s,background-color .15s,box-shadow .15s;box-sizing:border-box}
.sw-orig-pick-empty-drop:hover:not(:disabled){border-color:#2563eb;background:rgba(37,99,235,.04)}
.sw-orig-pick-empty-drop:focus-visible{outline:2px solid #2563eb;outline-offset:2px}
.sw-orig-pick-empty-drop:disabled{opacity:.65;cursor:not-allowed}
.sw-orig-pick-empty-title{font-size:14px;font-weight:600;color:var(--sw-ink,#0f172a);line-height:1.4}
.sw-orig-pick-empty-sub{font-size:12.5px;color:var(--sw-mut,#64748b);line-height:1.55;max-width:460px}
.sw-orig-pick-notice{flex:none;padding:7px 10px;border-radius:8px;font-size:12.5px;line-height:1.45;word-break:break-word}
.sw-orig-pick-notice.is-err{background:var(--sw-pill-red-bg,rgba(239,68,68,.10));color:var(--sw-pill-red-fg,#b91c1c);border:1px solid rgba(239,68,68,.24)}
.sw-orig-pick-notice.is-ok{background:var(--sw-pill-green-bg,rgba(16,185,129,.10));color:var(--sw-pill-green-fg,#047857);border:1px solid rgba(16,185,129,.24)}
.sw-orig-pick-kinds{display:flex;align-items:center;gap:5px;flex-wrap:wrap;flex:none}
.sw-orig-ref-row{align-items:center}
.sw-orig-ref-fname{max-width:min(160px,100%);min-width:0;flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-orig-ref-unbind{min-width:24px;padding:0 6px;font-size:14px;line-height:1}
.sw-im-origpop-row{display:flex;align-items:center;gap:7px;padding:6px 8px;border-radius:6px;cursor:pointer;font-size:12px;color:#0f172a}
.sw-im-origpop-row:hover{background:#f8fafc}
.sw-im-origpop-info{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.sw-im-origpop-title{font-size:12.5px;font-weight:500;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-im-origpop-sub{font-size:12px;color:var(--sw-mut,#64748b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

[data-sw-theme="dark"] .sw-orig-ltop{background:var(--sw-modal-side,#252527);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-orig-search-box{background:var(--sw-modal-side,#252527);border-color:var(--sw-modal-bd,#3c3c40)}
[data-sw-theme="dark"] .sw-orig-search-box:hover{border-color:#52525a;background:var(--sw-modal-side,#252527)}
[data-sw-theme="dark"] .sw-orig-search-box:focus-within{border-color:#3b82f6;background:var(--sw-modal-side,#252527);box-shadow:0 0 0 3px rgba(59,130,246,.22)}
[data-sw-theme="dark"] .sw-sheet.sw-orig-sheet .sw-orig-ltop .sw-orig-search-box input.sw-orig-search-in{background:transparent;border:none;color:#ececf1;box-shadow:none}
[data-sw-theme="dark"] .sw-orig-search-in::placeholder{color:#71717a}
[data-sw-theme="dark"] .sw-uisel-btn.is-block.sw-orig-exp-sel{background:#252527;border-color:#3c3c40;color:#ececf1}
[data-sw-theme="dark"] .sw-uisel-btn.is-block.sw-orig-exp-sel:hover:not(:disabled){border-color:#52525a;background:#252527;color:#ffffff}
[data-sw-theme="dark"] .sw-uisel-btn.is-block.sw-orig-exp-sel.is-open{border-color:#60a5fa;background:#252527;color:#ffffff;box-shadow:0 0 0 2px rgba(96,165,250,.18)}
[data-sw-theme="dark"] .sw-orig-kinds-hs,[data-sw-theme="dark"] .sw-orig-tags-hs{--sw-hscroll-bg:#252527 !important}
[data-sw-theme="dark"] .sw-orig-tags-hs{border-top-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-orig-kind-pill{background:rgba(255,255,255,.06);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-orig-kind-pill:hover{border-color:transparent;color:#ffffff;background:rgba(255,255,255,.12)}
[data-sw-theme="dark"] .sw-orig-kind-pill.on{border-color:transparent;background:#2563eb;color:#ffffff}
[data-sw-theme="dark"] .sw-orig-tag-pill{background:rgba(255,255,255,.06);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-orig-tag-pill:hover{background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-orig-tag-pill.on{background:#2563eb;border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-orig-badge.is-pdf{background:rgba(239,68,68,.18);border-color:transparent;color:#fca5a5}
[data-sw-theme="dark"] .sw-orig-badge.is-doc{background:rgba(59,130,246,.2);border-color:transparent;color:#93c5fd}
[data-sw-theme="dark"] .sw-orig-badge.is-sheet{background:rgba(16,185,129,.18);border-color:transparent;color:#6ee7b7}
[data-sw-theme="dark"] .sw-orig-badge.is-image{background:rgba(168,85,247,.2);border-color:transparent;color:#d8b4fe}
[data-sw-theme="dark"] .sw-orig-badge.is-vector{background:rgba(99,102,241,.2);border-color:transparent;color:#c7d2fe}
[data-sw-theme="dark"] .sw-orig-badge.is-slide{background:rgba(249,115,22,.18);border-color:transparent;color:#fdba74}
[data-sw-theme="dark"] .sw-orig-badge.is-text,[data-sw-theme="dark"] .sw-orig-badge.is-other{background:rgba(255,255,255,.08);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-orig-row-title,[data-sw-theme="dark"] .sw-orig-title-btn,[data-sw-theme="dark"] .sw-orig-unsup-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-orig-title-btn:hover{background:rgba(255,255,255,.07);border-color:transparent}
[data-sw-theme="dark"] .sw-orig-row-sub,[data-sw-theme="dark"] .sw-orig-meta-txt,[data-sw-theme="dark"] .sw-orig-prev-bar,[data-sw-theme="dark"] .sw-orig-unsup-meta{color:#a1a1aa}
[data-sw-theme="dark"] .sw-orig-sheet .sw-orig-sticky{background:var(--sw-modal-bg,#2d2d2f);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-orig-note-bar{background:var(--sw-modal-bg,#2d2d2f);border-bottom-color:var(--sw-hairline);color:#d4d4d8}
[data-sw-theme="dark"] .sw-orig-note-lbl{color:#e4e4e7}
[data-sw-theme="dark"] .sw-orig-note-txt{color:#d4d4d8}
[data-sw-theme="dark"] .sw-orig-note-add-btn{border-color:var(--sw-modal-bd,#3c3c40);color:#a1a1aa}
[data-sw-theme="dark"] .sw-orig-note-add-btn:hover{border-color:rgba(96,165,250,.55);background:rgba(37,99,235,.2);color:#93c5fd}
[data-sw-theme="dark"] .sw-orig-note-add-btn.is-has-note{border-color:rgba(96,165,250,.45);background:rgba(37,99,235,.22);color:#93c5fd}
[data-sw-theme="dark"] .sw-orig-note-inline{background:var(--sw-modal-card,#353538);border-color:var(--sw-hairline);color:#d4d4d8}
[data-sw-theme="dark"] .sw-orig-note-inline-txt{color:#d4d4d8}
[data-sw-theme="dark"] .sw-orig-mob-back{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-orig-mob-back:hover{background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-orig-det-acts>.sw-btn:not(.pri),
[data-sw-theme="dark"] .sw-orig-det-acts>a.sw-btn:not(.pri){background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-orig-det-acts>.sw-btn:not(.pri):hover:not(:disabled),
[data-sw-theme="dark"] .sw-orig-det-acts>a.sw-btn:not(.pri):hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-orig-img-stage.is-checker{background-color:#222224;background-image:linear-gradient(45deg,#2c2c31 25%,transparent 25%),linear-gradient(-45deg,#2c2c31 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#2c2c31 75%),linear-gradient(-45deg,transparent 75%,#2c2c31 75%);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-orig-img-stage.is-white{background:#ffffff;border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-orig-paper-canvas{background:var(--sw-paper-stage,#222224)}
[data-sw-theme="dark"] .sw-orig-text-box,[data-sw-theme="dark"] .sw-orig-text-pre,[data-sw-theme="dark"] .sw-orig-unsup-card{background:var(--sw-modal-card,#353538);border-color:var(--sw-hairline);color:#e4e4e7;box-shadow:none}
[data-sw-theme="dark"] .sw-orig-text-box .sw-orig-text-pre{background:transparent;border:none}
[data-sw-theme="dark"] .sw-orig-sheet-tab{background:rgba(255,255,255,.06);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-orig-sheet-tab:hover{border-color:transparent;color:#ffffff;background:rgba(255,255,255,.12)}
[data-sw-theme="dark"] .sw-orig-sheet-tab.on{border-color:transparent;background:#2563eb;color:#ffffff}
[data-sw-theme="dark"] .sw-orig-sheet-dim,[data-sw-theme="dark"] .sw-orig-sheet-empty{color:#a1a1aa}
[data-sw-theme="dark"] .sw-orig-sheet-fxbar{background:var(--sw-modal-side,#252527);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-orig-sheet-coord{background:var(--sw-pill-neutral-bg);color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-orig-sheet-coord.is-active{background:var(--sw-pill-blue-bg);color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-orig-sheet-fxicon,[data-sw-theme="dark"] .sw-orig-sheet-fxplaceholder,[data-sw-theme="dark"] .sw-orig-sheet-fxres{color:#a1a1aa}
[data-sw-theme="dark"] .sw-orig-sheet-fxicon.is-formula,[data-sw-theme="dark"] .sw-orig-sheet-fxtext.is-formula{color:#60a5fa}
[data-sw-theme="dark"] .sw-orig-sheet-fxtext{color:#f2f2f5}
[data-sw-theme="dark"] .sw-orig-sheet-fxtext.is-empty{color:#a1a1aa}
[data-sw-theme="dark"] .sw-orig-sheet-copied{background:var(--sw-pill-green-bg);color:var(--sw-pill-green-fg)}
[data-sw-theme="dark"] .sw-orig-sheet-scroll{border-color:var(--sw-hairline);background:var(--sw-modal-side,#252527);box-shadow:none}
[data-sw-theme="dark"] .sw-orig-sheet-tbl{color:#e4e4e7}
[data-sw-theme="dark"] .sw-orig-sheet-corner{background:#2d2d2f;color:#a1a1aa;border-right-color:var(--sw-modal-bd,#3c3c40);border-bottom-color:var(--sw-modal-bd,#3c3c40)}
[data-sw-theme="dark"] .sw-orig-sheet-corner:hover,[data-sw-theme="dark"] .sw-orig-sheet-colh:hover,[data-sw-theme="dark"] .sw-orig-sheet-rowh:hover{background:#38383d;color:#f4f4f6}
[data-sw-theme="dark"] .sw-orig-sheet-corner.is-sel,[data-sw-theme="dark"] .sw-orig-sheet-colh.is-sel,[data-sw-theme="dark"] .sw-orig-sheet-rowh.is-sel{background:rgba(59,130,246,.22);color:#93c5fd}
[data-sw-theme="dark"] .sw-orig-sheet-colh{background:#2d2d2f;color:#d4d4d8;border-right-color:var(--sw-hairline);border-bottom-color:var(--sw-modal-bd,#3c3c40)}
[data-sw-theme="dark"] .sw-orig-sheet-rowh{background:#2a2a2d;color:#a1a1aa;border-right-color:var(--sw-modal-bd,#3c3c40);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-orig-sheet-td{background:var(--sw-modal-side,#252527);color:#e4e4e7;border-right-color:var(--sw-hairline);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-orig-sheet-tbl tbody tr:hover>.sw-orig-sheet-td:not(.has-fill):not(.is-in-range){background:rgba(255,255,255,.05)}
[data-sw-theme="dark"] .sw-orig-sheet-td.is-merged{background:#29292d}
[data-sw-theme="dark"] .sw-orig-sheet-td.has-fill,[data-sw-theme="dark"] .sw-orig-sheet-tbl tbody tr:hover>.sw-orig-sheet-td.has-fill,[data-sw-theme="dark"] .sw-orig-sheet-td.is-merged.has-fill{background:var(--sw-cell-bg)}
[data-sw-theme="dark"] .sw-orig-sheet-td.has-fg{color:var(--sw-cell-fg)}
[data-sw-theme="dark"] .sw-orig-sheet-td.is-in-range:not(.has-fill){background:rgba(59,130,246,.20)}
[data-sw-theme="dark"] .sw-orig-sheet-td.is-in-range.has-fill{box-shadow:inset 0 0 0 9999px rgba(59,130,246,.24)}
[data-sw-theme="dark"] .sw-orig-sheet-td.is-sel{box-shadow:inset 0 0 0 2px #60a5fa}
[data-sw-theme="dark"] .sw-orig-sheet-td.is-in-range.has-fill.is-sel{box-shadow:inset 0 0 0 2px #60a5fa,inset 0 0 0 9999px rgba(59,130,246,.24)}
[data-sw-theme="dark"] .sw-orig-sheet-td.has-formula::after{border-color:transparent #60a5fa transparent transparent}
[data-sw-theme="dark"] .sw-orig-unsup-tip{color:#cbd5e1}
[data-sw-theme="dark"] .sw-orig-trunc-bar{background:var(--sw-pill-amber-bg,rgba(245,158,11,.15));border-color:var(--sw-hairline);color:var(--sw-pill-amber-fg,#fde68a)}
[data-sw-theme="dark"] .sw-orig-trunc-foot{border-top-color:var(--sw-hairline);color:#a1a1aa}
[data-sw-theme="dark"] .sw-orig-coverdoc-stage .sw-covdesk,[data-sw-theme="dark"] .sw-orig-paper-canvas .sw-covdesk,[data-sw-theme="dark"] .sw-orig-mob-md .sw-covdesk{background:transparent !important}
[data-sw-theme="dark"] .sw-orig-slide-bar,[data-sw-theme="dark"] .sw-orig-slide-pager,[data-sw-theme="dark"] .sw-orig-slide-notes{background:var(--sw-modal-card,#353538);border-color:var(--sw-hairline);box-shadow:none}
[data-sw-theme="dark"] .sw-orig-slide-notice,[data-sw-theme="dark"] .sw-orig-slide-idx,[data-sw-theme="dark"] .sw-orig-slide-notes-body{color:#c8c8d0}
[data-sw-theme="dark"] .sw-orig-slide-counter,[data-sw-theme="dark"] .sw-orig-slide-notes-hd,[data-sw-theme="dark"] .sw-orig-slide-notes-t{color:#f2f2f5}
[data-sw-theme="dark"] .sw-orig-slide-notes-hd:hover{background:rgba(255,255,255,.05)}
[data-sw-theme="dark"] .sw-orig-slide-notes-tog{color:#a6a6b0}
[data-sw-theme="dark"] .sw-orig-slide-warns{background:var(--sw-pill-amber-bg,rgba(245,158,11,.15));border-color:var(--sw-hairline);color:var(--sw-pill-amber-fg,#fde68a)}
[data-sw-theme="dark"] .sw-orig-dropmask{background:rgba(37,99,235,.18)}
[data-sw-theme="dark"] .sw-orig-dropmask-box{background:var(--sw-modal-card,#353538);border-color:#60a5fa;color:#93c5fd}
[data-sw-theme="dark"] .sw-orig-pick-dropbar{background:rgba(255,255,255,.04);border-color:var(--sw-modal-bd,#3c3c40);color:#a1a1aa}
[data-sw-theme="dark"] .sw-orig-pick-empty-drop{background:rgba(255,255,255,.04);border-color:var(--sw-modal-bd,#3c3c40);color:#f4f4f6}
[data-sw-theme="dark"] .sw-orig-pick-empty-drop:hover:not(:disabled){border-color:#60a5fa;background:rgba(59,130,246,.14)}
[data-sw-theme="dark"] .sw-orig-pick-empty-drop:focus-visible{outline-color:#60a5fa}
[data-sw-theme="dark"] .sw-orig-pick-empty-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-orig-pick-empty-sub{color:#a1a1aa}
[data-sw-theme="dark"] .sw-orig-pick-notice.is-err{background:var(--sw-pill-red-bg,rgba(239,68,68,.18));color:var(--sw-pill-red-fg,#fca5a5);border-color:rgba(248,113,113,.32)}
[data-sw-theme="dark"] .sw-orig-pick-notice.is-ok{background:var(--sw-pill-green-bg,rgba(16,185,129,.18));color:var(--sw-pill-green-fg,#6ee7b7);border-color:rgba(52,211,153,.32)}
[data-sw-theme="dark"] .sw-im-origpop-row{color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-origpop-row:hover{background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-im-origpop-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-im-origpop-sub{color:#a1a1aa}
[data-sw-theme="dark"] .sw-orig-proj-pill{background:var(--sw-pill-blue-bg);border-color:transparent;color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-orig-cat-pill{background:var(--sw-pill-neutral-bg);border-color:transparent;color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-orig-cat-pill.is-deliv{background:var(--sw-pill-amber-bg);border-color:transparent;color:var(--sw-pill-amber-fg)}
[data-sw-theme="dark"] .sw-orig-exp-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-orig-pdf-frame{border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-orig-pdf-fs-mask{background:#141416;color:#f4f4f6}
[data-sw-theme="dark"] .sw-orig-pdf-fs-hd{background:#1f1f22;border-bottom-color:var(--sw-hairline,rgba(255,255,255,.08));color:#f4f4f6}
[data-sw-theme="dark"] .sw-orig-pdf-fs-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-orig-pdf-fs-body{background:#18181b}
[data-sw-theme="dark"] .sw-orig-pdf-fs-close{background:rgba(255,255,255,.06);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-orig-pdf-fs-close:hover{background:rgba(255,255,255,.12);color:#ffffff}
.sw-sheet.sw-orig-sheet.sw-split-sheet .sw-nlm-body{min-height:0}
.sw-sheet.sw-orig-sheet.sw-split-sheet .sw-orig-ltop,
[data-sw-theme="dark"] .sw-sheet.sw-orig-sheet.sw-split-sheet .sw-orig-ltop{background:transparent}
.sw-sheet.sw-orig-sheet.sw-split-sheet .sw-orig-paper-canvas{background:var(--sw-paper-stage,#ebeef3)}
[data-sw-theme="dark"] .sw-sheet.sw-orig-sheet.sw-split-sheet .sw-orig-paper-canvas{background:var(--sw-paper-stage,#222224)}
[data-sw-theme="dark"] .sw-sheet.sw-orig-sheet.sw-split-sheet .sw-orig-kinds-hs,
[data-sw-theme="dark"] .sw-sheet.sw-orig-sheet.sw-split-sheet .sw-orig-tags-hs{--sw-hscroll-bg:#2d2d2f !important}
.sw-sheet.sw-orig-sheet.sw-split-sheet .sw-nlm-edit,
[data-sw-theme="dark"] .sw-sheet.sw-orig-sheet.sw-split-sheet .sw-nlm-edit{background:transparent;border:none;overflow:visible}
.sw-sheet.sw-orig-sheet.sw-split-sheet .sw-split-main-h{flex-wrap:wrap;gap:6px 10px}
.sw-orig-side-segwrap{padding:8px 10px 0;flex:none;box-sizing:border-box}
.sw-orig-side-seg{width:100%;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));height:32px;min-height:32px;margin:0}
.sw-orig-side-seg>button{width:100%;height:100%;padding:0 8px;display:inline-flex;align-items:center;justify-content:center}

@media (min-width:769px) and (max-width:1180px){
  .sw-sheet.sw-orig-sheet:not(.is-fullscreen){width:min(1440px,96vw);height:min(92vh,920px);max-height:94vh}
  .sw-orig-sheet .sw-nlm-body{flex-direction:row}
  .sw-orig-sheet .sw-nlm-left{flex:0 0 248px;width:248px;min-width:220px;max-height:none;border-right:1px solid var(--sw-line,#e5e7eb);border-bottom:none}
  .sw-sheet.sw-orig-sheet.sw-split-sheet .sw-nlm-left{border:1px solid var(--sw-hairline)}
  .sw-orig-sheet .sw-orig-sticky{padding:8px 14px;gap:6px}
}

[data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-orig-sheet){padding:var(--sw-dock-gap,8px);background:var(--sw-canvas);align-items:stretch;justify-content:stretch;box-sizing:border-box}
[data-sw-im-dock="1"] .sw-orig-sheet,
[data-sw-im-dock="1"] .sw-orig-sheet.is-fullscreen,
[data-sw-im-dock="1"] .sw-sheet.sw-orig-sheet:not(.is-fullscreen){width:100%;max-width:100%;height:100%;max-height:100%;border-radius:var(--sw-card-rad,12px);border:1px solid var(--sw-hairline);box-shadow:var(--sw-pane-shadow);overflow:hidden;box-sizing:border-box}
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-orig-sheet){background:var(--sw-canvas);backdrop-filter:none}
@container sw-leftpane (max-width:800px){
  .sw-orig-sheet .sw-nlm-body{flex-direction:column}
  .sw-orig-sheet .sw-nlm-left{flex:none;width:100%;min-width:0;max-height:36vh;border-right:none;border-bottom:1px solid var(--sw-line,#e5e7eb)}
  .sw-sheet.sw-orig-sheet.sw-split-sheet .sw-nlm-left{border:1px solid var(--sw-hairline)}
  .sw-orig-sheet .sw-nlm-body.sw-mob-single{flex-direction:column;overflow:hidden}
  .sw-orig-sheet .sw-nlm-body.sw-mob-single>.sw-nlm-left,
  .sw-orig-sheet .sw-nlm-body.sw-mob-single>.sw-nlm-edit{flex:1 1 auto;width:100%;height:100%;max-height:none;min-height:0;border-right:none;border-bottom:none}
  .sw-orig-sheet .sw-nlm-body.sw-mob-single>.sw-nlm-left>.sw-nlm-list{flex:1 1 auto;min-height:0;overflow-y:auto}
  .sw-orig-paper-canvas{padding:14px 14px 24px}
}

@media (max-width:768px),(max-width:960px) and (max-height:520px){
  .sw-sheetwrap:has(>.sw-sheet.sw-orig-sheet){padding:0;align-items:stretch;justify-content:stretch}
  .sw-sheet.sw-orig-sheet,.sw-sheet.sw-orig-sheet.is-fullscreen{width:100vw;max-width:100vw;height:100dvh;max-height:100dvh;border-radius:0;border:none}
  .sw-sheet.sw-orig-sheet>.sw-sheet-h{flex-wrap:wrap;align-items:center;gap:5px 6px;padding:calc(6px + env(safe-area-inset-top, 0px)) 12px 6px}
  .sw-sheet.sw-orig-sheet>.sw-sheet-h>.sw-sheet-t{order:1;flex:0 0 auto;white-space:nowrap;font-size:15px;line-height:1.3}
  .sw-sheet.sw-orig-sheet>.sw-sheet-h>.sw-grow{display:none}
  .sw-sheet.sw-orig-sheet>.sw-sheet-h>.sw-kb-headacts{display:contents}
  .sw-sheet.sw-orig-sheet>.sw-sheet-h .sw-info-help{order:2;flex:none;margin-left:auto}
  .sw-sheet.sw-orig-sheet>.sw-sheet-h>.sw-x{order:3;flex:none}
  .sw-sheet.sw-orig-sheet>.sw-sheet-h>.sw-sheet-s,.sw-sheet.sw-orig-sheet>.sw-sheet-h>.sw-sheet-sub{order:4;flex:1 0 100%;width:100%;margin:0;font-size:12px;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sw-sheet.sw-orig-sheet>.sw-sheet-h>.sw-orig-viewseg{order:4;flex:1 0 100%;width:100%;height:32px;min-height:32px;margin:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
  .sw-sheet.sw-orig-sheet>.sw-sheet-h>.sw-orig-viewseg>button{width:100%;height:100%;padding:0 8px;justify-content:center}
  .sw-sheet.sw-orig-sheet>.sw-sheet-h .sw-kb-headtools{order:5;flex:1 0 100%;width:100%;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;padding-top:0;box-sizing:border-box}
  .sw-sheet.sw-orig-sheet>.sw-sheet-h .sw-kb-headtools>.sw-btn,.sw-sheet.sw-orig-sheet>.sw-sheet-h .sw-kb-headtools>.sw-uip-btn{height:32px;min-height:32px;font-size:12.5px}
  .sw-sheet.sw-orig-sheet>.sw-sheet-h .sw-kb-headtools.is-single{order:2;flex:none;width:auto;display:inline-flex;align-items:center;margin-left:auto}
  .sw-sheet.sw-orig-sheet>.sw-sheet-h .sw-kb-headtools.is-single>.sw-btn,.sw-sheet.sw-orig-sheet>.sw-sheet-h .sw-kb-headtools.is-single>.sw-uip-btn{width:auto;height:28px;min-height:28px;padding:0 10px;font-size:12px}
  .sw-sheet.sw-orig-sheet>.sw-sheet-h .sw-kb-headtools.is-single+.sw-info-help{order:2;margin-left:0}
  .sw-sheet.sw-orig-sheet.is-mob-detail>.sw-sheet-h{flex-wrap:nowrap;gap:8px;padding:calc(6px + env(safe-area-inset-top, 0px)) 10px 6px;min-height:40px}
  .sw-sheet.sw-orig-sheet.is-mob-detail>.sw-sheet-h>.sw-orig-mob-back{order:0;flex:none;height:28px;min-height:28px;padding:0 9px;font-size:12.5px;font-weight:500;white-space:nowrap}
  .sw-sheet.sw-orig-sheet.is-mob-detail>.sw-sheet-h>.sw-sheet-t{order:1;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14.5px;font-weight:600}
  .sw-sheet.sw-orig-sheet.is-mob-detail>.sw-sheet-h>.sw-x{width:28px;height:28px;min-width:28px;min-height:28px}
  .sw-orig-sheet .sw-orig-ltop{padding:8px 10px 6px;gap:6px}
  .sw-orig-exp-toprow{flex-direction:row;align-items:center;gap:6px}
  .sw-orig-exp-toprow>.sw-orig-search-box{flex:1 1 0;min-width:0;width:auto}
  .sw-orig-exp-toprow>.sw-orig-exp-sel{flex:0 0 42%;width:auto;max-width:156px;min-width:112px}
  .sw-orig-sheet .sw-nlm-body{min-height:0}
  .sw-orig-sheet .sw-nlm-body.sw-mob-single{flex-direction:column;overflow:hidden}
  .sw-orig-sheet .sw-nlm-body.sw-mob-single>.sw-nlm-left,
  .sw-orig-sheet .sw-nlm-body.sw-mob-single>.sw-nlm-edit{flex:1 1 auto;width:100%;height:100%;max-height:none;min-height:0;border-right:none;border-bottom:none}
  .sw-orig-sheet .sw-nlm-body.sw-mob-single>.sw-nlm-left>.sw-nlm-list{flex:1 1 auto;min-height:0;overflow-y:auto}
  .sw-orig-sheet .sw-nlm-list{padding-bottom:calc(84px + env(safe-area-inset-bottom, 0px))}
  .sw-orig-prev-wrap{padding:10px 12px calc(84px + env(safe-area-inset-bottom, 0px));gap:8px}
  .sw-orig-prev-wrap.sw-orig-paper-canvas{padding:10px 8px calc(84px + env(safe-area-inset-bottom, 0px))}
  .sw-orig-prev-wrap.sw-orig-sheet-wrap{padding:8px 10px calc(84px + env(safe-area-inset-bottom, 0px));overflow:auto}
  .sw-orig-sheet-stage,.sw-orig-sheet-scroll{min-height:300px}
  .sw-orig-mob-md{padding:12px 14px calc(84px + env(safe-area-inset-bottom, 0px))}
  .sw-orig-sheet .sw-orig-sticky{min-height:0;padding:5px 12px;gap:3px}
  .sw-orig-sheet .sw-orig-sticky .sw-nlm-sticky-l{gap:3px}
  .sw-orig-sheet .sw-orig-title-line{align-items:center;gap:6px}
  .sw-orig-sheet .sw-orig-title-line .sw-orig-badge{margin-top:0;height:18px;font-size:12px}
  .sw-orig-sheet .sw-orig-title-btn,.sw-orig-sheet .sw-orig-exp-title{font-size:13.5px;line-height:1.3;white-space:nowrap;overflow:hidden}
  .sw-orig-sheet .sw-orig-tags-meta{flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-webkit-overflow-scrolling:touch;gap:5px;margin-top:0}
  .sw-orig-sheet .sw-orig-tags-meta::-webkit-scrollbar{display:none}
  .sw-orig-sheet .sw-orig-tags-meta>*{flex:none}
  .sw-orig-sheet .sw-orig-tags-meta .sw-orig-proj-pill{max-width:140px;overflow:hidden;white-space:nowrap}
  .sw-orig-sheet .sw-orig-tags-meta .sw-orig-det-tag,.sw-orig-sheet .sw-orig-tags-meta .sw-uip-badge{max-width:140px;overflow:hidden}
  .sw-orig-prev-bar{flex-wrap:nowrap;gap:6px}
  .sw-orig-pdf-bar-acts{flex-wrap:nowrap;gap:5px}
  .sw-orig-pdf-fs-hd{min-height:40px;padding:calc(5px + env(safe-area-inset-top, 0px)) 10px 5px;gap:6px}
  .sw-orig-pdf-fs-title{font-size:13.5px}
  .sw-orig-det-acts{width:100%;justify-content:flex-start;flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-webkit-overflow-scrolling:touch;gap:5px}
  .sw-orig-det-acts::-webkit-scrollbar{display:none}
  .sw-orig-det-acts>.sw-btn,.sw-orig-det-acts>.sw-uip-btn,.sw-orig-det-acts>.sw-mini,.sw-orig-det-acts>a.sw-btn,.sw-orig-det-acts>a.sw-uip-btn,.sw-orig-det-acts>.sw-inline-confirm{height:28px;min-height:28px;padding:0 9px;font-size:12px;flex:none}
  .sw-orig-det-acts .sw-split-row-morebtn{width:28px;height:28px;min-width:28px;min-height:28px}
  .sw-orig-det-acts>.sw-inline-confirm{padding:0;gap:4px}
  .sw-orig-det-acts>.sw-inline-confirm>.sw-mini{height:28px;min-height:28px;padding:0 8px;font-size:12px}
  .sw-orig-trunc-bar{padding:5px 10px;font-size:12px;line-height:1.35}
  .sw-orig-det-acts .sw-split-row-hoveracts{opacity:1;pointer-events:auto}
  .sw-orig-note-bar{padding:6px 12px}
  .sw-orig-pdf-wrap,.sw-orig-pdf-frame{min-height:320px}
  .sw-orig-pick-body{padding:10px 12px;gap:8px;max-height:none;min-height:180px;overflow-y:auto}
  .sw-orig-pick-list{flex:none;overflow:visible;padding-right:0}
  .sw-orig-pick-toolbar{flex-wrap:wrap;gap:6px}
  .sw-orig-pick-search{flex:1 1 160px}
  .sw-orig-pick-upbtn{flex:0 0 auto;min-height:32px}
  .sw-orig-pick-empty-drop{padding:18px 12px}
}
@media (min-width:600px) and (max-width:960px) and (max-height:520px){
  .sw-sheet.sw-orig-sheet.is-mob-detail>.sw-sheet-h{padding:calc(4px + env(safe-area-inset-top, 0px)) 10px 4px;min-height:36px}
  .sw-orig-sheet.is-mob-detail .sw-orig-sticky{flex-direction:row;flex-wrap:nowrap;align-items:center;padding:5px 12px;gap:8px}
  .sw-orig-sheet.is-mob-detail .sw-orig-sticky .sw-nlm-sticky-l{flex:1 1 auto;width:auto;min-width:0}
  .sw-orig-sheet.is-mob-detail .sw-orig-det-acts{width:auto;flex:none}
  .sw-orig-sheet.is-mob-detail .sw-orig-pdf-wrap,.sw-orig-sheet.is-mob-detail .sw-orig-pdf-frame{min-height:200px}
  .sw-orig-sheet.is-mob-detail .sw-orig-sheet-stage,.sw-orig-sheet.is-mob-detail .sw-orig-sheet-scroll{min-height:180px}
}
@media (max-width:600px){
  .sw-orig-ref-row{align-items:flex-start}
  .sw-orig-ref-fname{max-width:100%}
}
`

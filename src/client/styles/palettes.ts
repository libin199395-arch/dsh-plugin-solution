/**
 * 浅色模式三套可切换高可读配色风格（严格作用于非深色态 .sw-* 作用域，零宿主全局污染，不干预真 A4 纸张与 PPT 画布）：
 *  - soft-print（柔和印刷，默认）：纯净纸白画布 + 书籍炭墨柔字 #2b3037 + 550 舒展中文卡片字重 + 1px 石墨分割细线；
 *  - warm-print（暖白纸墨）：1.5% 象牙微暖纸面 #faf9f6 + 温润书墨色 #2e2d2a，消除屏幕白光眩目感；
 *  - crisp-slate（清爽钢灰）：飞书 / GitHub Primer 风格明确冷灰阶差 #ebeef3 + 扎实钢灰实边 #cbd5e1。
 */
export const PALETTES_CSS = `
/* ---- 方案 A（默认）：柔和印刷（Soft Editorial Print） ---- */
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-root,
.sw-root[data-sw-palette="soft-print"]:not(.sw-dark){
  --sw-bg:#fcfcfd;--sw-surface:#fcfcfd;--sw-card:#ffffff;--sw-soft:#f6f7f9;
  --sw-line:#e6eaf0;--sw-ink:#2b3037;--sw-mut:#5e6673;
  --sw-seg-bg:#eaeef3;--sw-seg-fg:#5e6673;--sw-seg-on-bg:#ffffff;--sw-seg-on-fg:#2b3037;
  --sw-btn-bg:#ffffff;--sw-btn-bd:#dce1e8;--sw-btn-fg:#3b424c;
  --sw-btn-hov-bg:#f5f7f9;--sw-btn-hov-bd:#aeb7c4;--sw-btn-hov-fg:#1f242b;
}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-home-main{background:#fcfcfd}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-home-h1{color:#2b3037;font-weight:600}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-home-stat{color:#5e6673}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-home-scn-trigger,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-home-combo-in{border-color:#dce1e8;color:#3b424c}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-home-catsec-hd{border-bottom-color:#e6eaf0}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-home-catsec-title{color:#2b3037;font-weight:600}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-home-catsec.is-uncat .sw-home-catsec-title{color:#434a54;font-weight:550}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-dlg{background:#ffffff;border-color:#dce1e8;box-shadow:0 1px 2px rgba(15,23,42,.02)}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-dlg:hover{border-color:#aeb7c4;box-shadow:0 4px 12px rgba(15,23,42,.05)}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-dlg-n{color:#2b3037;font-weight:550;line-height:1.48;letter-spacing:.01em}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-dlg:hover .sw-dlg-n{color:#1d4ed8}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-dlg-m{color:#5e6673}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-dlg .sw-badge{background:#f5f7f9;border-color:#e6eaf0;color:#4e5663;font-weight:450}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-dlg-prog{background:#e6ebf0}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-dlg-prog-bar.full{background:#238636}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-dlg-pct.full{color:#238636;font-weight:600}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-modal{color:#2b3037;border-color:#dce1e8}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-side{background:#f6f7f9;border-right-color:#e6eaf0}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-ctxwrap,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-hd{border-bottom-color:#e6eaf0}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-ctxbar,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-hd-t,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-aibody,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-aibody .sw-md,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-ububble{color:#2b3037}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-item-t{color:#2b3037;font-weight:480}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-item.on{background:#ffffff;border-color:#d8dee6}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-item.on .sw-im-item-t{font-weight:580}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-item-sub,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-item-time{color:#5e6673}

/* ---- 方案 B：暖白纸墨（Warm Ivory Editorial） ---- */
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-root,
.sw-root[data-sw-palette="warm-print"]:not(.sw-dark){
  --sw-bg:#faf9f6;--sw-surface:#faf9f6;--sw-card:#ffffff;--sw-soft:#f4f3ef;
  --sw-line:#e6e3dc;--sw-ink:#2e2d2a;--sw-mut:#63605a;
  --sw-seg-bg:#e8e6df;--sw-seg-fg:#63605a;--sw-seg-on-bg:#ffffff;--sw-seg-on-fg:#2e2d2a;
  --sw-btn-bg:#ffffff;--sw-btn-bd:#dedad2;--sw-btn-fg:#464440;
  --sw-btn-hov-bg:#f4f3ef;--sw-btn-hov-bd:#b5b0a6;--sw-btn-hov-fg:#1e1d1b;
}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-topbar,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-head,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-tabbar{background:#fdfcfa;border-bottom-color:#e6e3dc}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-main,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-nlm-edit{background:#faf9f6}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-h1{color:#2e2d2a;font-weight:600}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-stat{color:#63605a}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-scn-trigger,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-combo-in{border-color:#dedad2;color:#464440;background:#ffffff}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-catsec-hd{border-bottom-color:#e5e1d8}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-catsec-title{color:#2e2d2a;font-weight:600}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-catsec.is-uncat .sw-home-catsec-title{color:#4a4843;font-weight:550}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-catsec-cnt,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-catsec-btn,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-catsec-icbtn{color:#63605a}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg{background:#ffffff;border-color:#dedad2;box-shadow:0 1px 2px rgba(24,24,27,.02)}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg:hover{border-color:#b5b0a6;box-shadow:0 4px 12px rgba(24,24,27,.05)}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg-n{color:#2e2d2a;font-weight:550;line-height:1.48;letter-spacing:.01em}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg:hover .sw-dlg-n{color:#1d4ed8}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg-m{color:#63605a}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg .sw-badge{background:#f5f4f0;border-color:#e6e3dc;color:#57534e;font-weight:450}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg-prog{background:#e7e4dd}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg-prog-bar.full{background:#258540}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg-pct.full{color:#258540;font-weight:600}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-cat-dropnew{border-color:#dedad0;color:#63605a}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-modal{color:#2e2d2a;border-color:#dedad2;background:#fdfcfa}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-main{background:#fdfcfa}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-side{background:#f4f3ef;border-right-color:#e6e3dc}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-ctxwrap,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-hd{border-bottom-color:#e6e3dc}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-ctxbar.is-switchable:hover,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-ctxbar.is-switchable.is-open,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-item:hover{background:#eae8e1}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-seg{background:#e8e6df}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-search,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-newbtn,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-comp{border-color:#dedad2;background:#ffffff}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-ctxbar,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-hd-t,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-aibody,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-aibody .sw-md,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-ububble{color:#2e2d2a}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-ububble{background:#f2f0ea}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-proc{background:#f6f5f1;border-color:#e6e3dc}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-item-t{color:#2e2d2a;font-weight:480}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-item.on{background:#ffffff;border-color:#dcd8d0}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-item.on .sw-im-item-t{font-weight:580}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-item-sub,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-item-time{color:#63605a}

/* ---- 方案 C：清爽钢灰（飞书 / GitHub Primer 高对比风） ---- */
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-root,
.sw-root[data-sw-palette="crisp-slate"]:not(.sw-dark){
  --sw-bg:#f4f6f9;--sw-surface:#ebeef3;--sw-card:#ffffff;--sw-soft:#f1f4f8;
  --sw-line:#d5dce6;--sw-ink:#0f172a;--sw-mut:#3b4758;
  --sw-seg-bg:#e2e7ef;--sw-seg-fg:#3b4758;--sw-seg-on-bg:#ffffff;--sw-seg-on-fg:#0f172a;
  --sw-btn-bg:#ffffff;--sw-btn-bd:#cbd5e1;--sw-btn-fg:#1e293b;
  --sw-btn-hov-bg:#f1f5f9;--sw-btn-hov-bd:#94a3b8;--sw-btn-hov-fg:#0f172a;
}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-main{background:#ebeef3}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-h1{color:#0f172a;font-weight:700}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-stat{color:#3b4758;font-weight:500}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-scn-trigger,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-combo-in{border-color:#cbd5e1;color:#1e293b;background:#ffffff}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-catsec-hd{border-bottom-color:#d6dde7}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-catsec-title{color:#0f172a;font-weight:650}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-catsec.is-uncat .sw-home-catsec-title{color:#1e293b;font-weight:600}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-catsec-cnt,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-catsec-btn,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-catsec-icbtn{color:#334155;font-weight:500}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-dlg{background:#ffffff;border-color:#cbd5e1;box-shadow:0 1px 3px rgba(15,23,42,.05)}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-dlg:hover{border-color:#64748b;box-shadow:0 6px 18px rgba(15,23,42,.09)}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-dlg-n{color:#0f172a;font-weight:600}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-dlg-m{color:#3b4758;font-weight:500}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-dlg .sw-badge{background:#f1f5f9;border-color:#cbd5e1;color:#1e293b;font-weight:500}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-dlg-prog{background:#dce3ec}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-dlg-prog-bar.full{background:#15803d}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-dlg-pct.full{color:#15803d;font-weight:700}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-cat-dropnew{border-width:1px;border-color:#cfd8e3;color:#334155;font-weight:500}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-modal{border-color:#cbd5e1;color:#0f172a}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-side{background:#f1f4f8;border-right-color:#d5dce6}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-ctxwrap,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-hd{border-bottom-color:#d5dce6}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-ctxbar.is-switchable:hover,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-ctxbar.is-switchable.is-open,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-item:hover{background:#e2e8f0}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-seg{background:#e2e7ef}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-search,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-newbtn,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-comp{border-color:#cbd5e1}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-item.on{background:#ffffff;border-color:#cbd5e1;box-shadow:0 1px 2px rgba(15,23,42,.06)}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-item-sub,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-item-time{color:#334155}

[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-todo-quickbar,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-todo-card{border-color:#dce1e8}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-todo-quickbar,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-todo-card{border-color:#dedad2;background:#ffffff}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-todo-drawer{background:#faf9f6}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-todo-quickbar,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-todo-card{border-color:#cbd5e1;box-shadow:0 1px 3px rgba(15,23,42,.05)}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-todo-drawer{background:#ebeef3}
`

/**
 * 浅色模式三套可切换高可读配色风格（严格作用于非深色态 .sw-* 作用域，零全局污染，不干预真 A4 纸张与 PPT 画布）：
 *  - soft-print（柔和印刷，默认）：纯净纸白画布 + 书籍炭墨柔字 #2b3037 + 550 舒展中文卡片字重 + 1px 石墨分割细线；
 *  - warm-print（暖白纸墨）：1.5% 象牙微暖纸面 #faf9f6 + 温润书墨色 #2e2d2a，消除屏幕白光眩目感；
 *  - crisp-slate（清爽钢灰）：明确冷灰阶差 #ebeef3 + 扎实钢灰实边 #cbd5e1。
 */
import {
  THEME_CANVAS_TOKENS,
  THEME_HAIRLINE_TOKENS,
  THEME_PANE_SHADOW_TOKENS,
  THEME_PAPER_STAGE_TOKENS,
  THEME_SURFACE_TOKENS,
} from '../theme-surfaces.js'

const SOFT_PRINT = THEME_SURFACE_TOKENS['soft-print']
const WARM_PRINT = THEME_SURFACE_TOKENS['warm-print']
const CRISP_SLATE = THEME_SURFACE_TOKENS['crisp-slate']
const SOFT_PRINT_CANVAS = THEME_CANVAS_TOKENS['soft-print']
const WARM_PRINT_CANVAS = THEME_CANVAS_TOKENS['warm-print']
const CRISP_SLATE_CANVAS = THEME_CANVAS_TOKENS['crisp-slate']
const SOFT_PRINT_PAPER_STAGE = THEME_PAPER_STAGE_TOKENS['soft-print']
const WARM_PRINT_PAPER_STAGE = THEME_PAPER_STAGE_TOKENS['warm-print']
const CRISP_SLATE_PAPER_STAGE = THEME_PAPER_STAGE_TOKENS['crisp-slate']
const SOFT_PRINT_HAIRLINE = THEME_HAIRLINE_TOKENS['soft-print']
const WARM_PRINT_HAIRLINE = THEME_HAIRLINE_TOKENS['warm-print']
const CRISP_SLATE_HAIRLINE = THEME_HAIRLINE_TOKENS['crisp-slate']
const LIGHT_PANE_SHADOW = THEME_PANE_SHADOW_TOKENS.light

export const PALETTES_CSS = `
/* ---- 方案 A（默认）：柔和印刷（Soft Editorial Print） ---- */
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-root,
.sw-root[data-sw-palette="soft-print"]:not(.sw-dark),
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-mask,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-modal,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-sheet,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-sheetwrap,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-mask,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-tabdrop,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-ap-mask,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-ap-editmask,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-imp-overlay,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-rev-suboverlay,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-ppt-mask,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-bill-mask{
  --sw-bg:#fcfcfd;--sw-surface:#fcfcfd;--sw-card:#ffffff;--sw-soft:#f6f7f9;
  --sw-canvas:${SOFT_PRINT_CANVAS};--sw-paper-stage:${SOFT_PRINT_PAPER_STAGE};--sw-pane-side:${SOFT_PRINT.paneSide};--sw-pane-main:${SOFT_PRINT.paneMain};
  --sw-line:${SOFT_PRINT.line};--sw-hairline:${SOFT_PRINT_HAIRLINE};--sw-pane-shadow:${LIGHT_PANE_SHADOW};--sw-ink:#2b3037;--sw-ink2:#434a54;--sw-mut:#5e6673;
  --sw-seg-bg:#eaeef3;--sw-seg-fg:#5e6673;--sw-seg-on-bg:#ffffff;--sw-seg-on-fg:#2b3037;
  --sw-btn-bg:#ffffff;--sw-btn-bd:#dce1e8;--sw-btn-fg:#3b424c;
  --sw-btn-hov-bg:#f5f7f9;--sw-btn-hov-bd:#aeb7c4;--sw-btn-hov-fg:#1f242b;
}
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
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-dlg:hover .sw-dlg-n,[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-dlg:focus-visible .sw-dlg-n{color:#0f172a}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-dlg-m{color:#5e6673}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-dlg .sw-badge{background:#f5f7f9;border-color:#e6eaf0;color:#4e5663;font-weight:450}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-dlg-prog{background:#e6ebf0}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-dlg-prog-bar.full{background:#238636}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-dlg-pct.full{color:#238636;font-weight:600}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-modal{color:#2b3037;border-color:#dce1e8}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-ctxbar,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-hd-t,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-aibody,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-aibody .sw-md,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-ububble{color:#2b3037}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-item-t{color:#2b3037;font-weight:480}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-item.on{background:rgba(15,23,42,.055);border-color:transparent;box-shadow:none}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-item.on .sw-im-item-t{font-weight:580}
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-item-sub,
[data-sw-palette="soft-print"]:not([data-sw-theme="dark"]) .sw-im-item-time{color:#5e6673}

/* ---- 方案 B：暖白纸墨（Warm Ivory Editorial） ---- */
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-root,
.sw-root[data-sw-palette="warm-print"]:not(.sw-dark),
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-mask,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-modal,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-sheet,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-sheetwrap,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-mask,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-tabdrop,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-ap-mask,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-ap-editmask,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-imp-overlay,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-rev-suboverlay,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-ppt-mask,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-bill-mask{
  --sw-bg:#faf9f6;--sw-surface:#faf9f6;--sw-card:#ffffff;--sw-soft:#f4f3ef;
  --sw-canvas:${WARM_PRINT_CANVAS};--sw-paper-stage:${WARM_PRINT_PAPER_STAGE};--sw-pane-side:${WARM_PRINT.paneSide};--sw-pane-main:${WARM_PRINT.paneMain};
  --sw-line:${WARM_PRINT.line};--sw-hairline:${WARM_PRINT_HAIRLINE};--sw-pane-shadow:${LIGHT_PANE_SHADOW};--sw-ink:#2e2d2a;--sw-ink2:#4a4843;--sw-mut:#63605a;
  --sw-seg-bg:#e8e6df;--sw-seg-fg:#63605a;--sw-seg-on-bg:#ffffff;--sw-seg-on-fg:#2e2d2a;
  --sw-btn-bg:#ffffff;--sw-btn-bd:#dedad2;--sw-btn-fg:#464440;
  --sw-btn-hov-bg:#f4f3ef;--sw-btn-hov-bd:#b5b0a6;--sw-btn-hov-fg:#1e1d1b;
}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-h1{color:#2e2d2a;font-weight:600}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-stat{color:#63605a}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-scn-trigger,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-combo-in{border-color:#dedad2;color:#464440;background:#ffffff}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-catsec-hd{border-bottom-color:#e5e1d8}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-catsec-title{color:#2e2d2a;font-weight:600}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-catsec.is-uncat .sw-home-catsec-title{color:#4a4843;font-weight:550}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-catsec-cnt,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-catsec-btn{color:#63605a}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg{background:#ffffff;border-color:#dedad2;box-shadow:0 1px 2px rgba(24,24,27,.02)}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg:hover{border-color:#b5b0a6;box-shadow:0 4px 12px rgba(24,24,27,.05)}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg-n{color:#2e2d2a;font-weight:550;line-height:1.48;letter-spacing:.01em}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg:hover .sw-dlg-n,[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg:focus-visible .sw-dlg-n{color:#0f172a}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg-m{color:#63605a}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg .sw-badge{background:#f5f4f0;border-color:#e6e3dc;color:#57534e;font-weight:450}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg-prog{background:#e7e4dd}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg-prog-bar.full{background:#258540}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-dlg-pct.full{color:#258540;font-weight:600}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-home-cat-dropnew{border-color:#dedad0;color:#63605a}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-modal{color:#2e2d2a;border-color:#dedad2}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-ctxbar.is-switchable:hover,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-ctxbar.is-switchable.is-open,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-item:hover{background:#eae8e1}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-seg{background:#e8e6df}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-search,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-newbtn{border-color:#dedad2;background:#ffffff}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-comp{border-color:var(--sw-hairline);background:#f7f5f0}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-comp:focus-within{border-color:#b5b0a6;background:#ffffff}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-ctxbar,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-hd-t,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-aibody,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-aibody .sw-md,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-ububble{color:#2e2d2a}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-ububble{background:rgba(46,45,42,.055)}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-proc{background:rgba(46,45,42,.04);border-color:transparent}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-item-t{color:#2e2d2a;font-weight:480}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-item.on{background:rgba(46,45,42,.065);border-color:transparent;box-shadow:none}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-item.on .sw-im-item-t{font-weight:580}
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-item-sub,
[data-sw-palette="warm-print"]:not([data-sw-theme="dark"]) .sw-im-item-time{color:#63605a}

/* ---- 方案 C：清爽钢灰（高对比冷灰风） ---- */
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-root,
.sw-root[data-sw-palette="crisp-slate"]:not(.sw-dark),
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-mask,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-modal,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-sheet,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-sheetwrap,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-mask,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-tabdrop,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-ap-mask,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-ap-editmask,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-imp-overlay,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-rev-suboverlay,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-ppt-mask,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-bill-mask{
  --sw-bg:#f4f6f9;--sw-surface:#ebeef3;--sw-card:#ffffff;--sw-soft:#f1f4f8;
  --sw-canvas:${CRISP_SLATE_CANVAS};--sw-paper-stage:${CRISP_SLATE_PAPER_STAGE};--sw-pane-side:${CRISP_SLATE.paneSide};--sw-pane-main:${CRISP_SLATE.paneMain};
  --sw-line:${CRISP_SLATE.line};--sw-hairline:${CRISP_SLATE_HAIRLINE};--sw-pane-shadow:${LIGHT_PANE_SHADOW};--sw-ink:#0f172a;--sw-ink2:#334155;--sw-mut:#3b4758;
  --sw-seg-bg:#e2e7ef;--sw-seg-fg:#3b4758;--sw-seg-on-bg:#ffffff;--sw-seg-on-fg:#0f172a;
  --sw-btn-bg:#ffffff;--sw-btn-bd:#cbd5e1;--sw-btn-fg:#1e293b;
  --sw-btn-hov-bg:#f1f5f9;--sw-btn-hov-bd:#94a3b8;--sw-btn-hov-fg:#0f172a;
}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-h1{color:#0f172a;font-weight:700}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-stat{color:#3b4758;font-weight:500}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-scn-trigger,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-combo-in{border-color:#cbd5e1;color:#1e293b;background:#ffffff}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-catsec-hd{border-bottom-color:#d6dde7}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-catsec-title{color:#0f172a;font-weight:650}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-catsec.is-uncat .sw-home-catsec-title{color:#1e293b;font-weight:600}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-catsec-cnt,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-home-catsec-btn{color:#334155;font-weight:500}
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
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-ctxbar.is-switchable:hover,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-ctxbar.is-switchable.is-open,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-item:hover{background:#e2e8f0}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-seg{background:#e2e7ef}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-search,
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-newbtn{border-color:#cbd5e1}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-comp{border-color:var(--sw-hairline)}
[data-sw-palette="crisp-slate"]:not([data-sw-theme="dark"]) .sw-im-item.on{background:rgba(15,23,42,.065);border-color:transparent;box-shadow:none}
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

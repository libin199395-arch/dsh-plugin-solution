/** Prompt 220 / Prompt 222：全工作台 DSH 原生中性炭灰深色模式（零蓝偏，严格限定 [data-sw-theme="dark"] .sw-*，绝不污染全局，不反色真实纸页与 PPT 画布） */
import {
  FLOATING_PANE_METRICS,
  THEME_CANVAS_TOKENS,
  THEME_HAIRLINE_TOKENS,
  THEME_PANE_SHADOW_TOKENS,
  THEME_SURFACE_TOKENS,
} from '../theme-surfaces.js'

const DARK_SURFACE = THEME_SURFACE_TOKENS.dark
const DARK_CANVAS = THEME_CANVAS_TOKENS.dark
const DARK_HAIRLINE = THEME_HAIRLINE_TOKENS.dark
const DARK_PANE_SHADOW = THEME_PANE_SHADOW_TOKENS.dark

export const DARK_CSS = `
/* ---- 1. 核心中性炭灰深色变量（对齐 DSH 原生暗色侧边栏，覆盖 .sw-root 与全部 createPortal 浮窗/弹层） ---- */
.sw-root[data-sw-theme="dark"],
[data-sw-theme="dark"] .sw-root,
[data-sw-theme="dark"] .sw-im-mask,
[data-sw-theme="dark"] .sw-im-modal,
[data-sw-theme="dark"] .sw-im-portal,
[data-sw-theme="dark"] .sw-im-libpop,
[data-sw-theme="dark"] .sw-im-fab,
[data-sw-theme="dark"] .sw-sheet,
[data-sw-theme="dark"] .sw-sheetwrap,
[data-sw-theme="dark"] .sw-mask,
[data-sw-theme="dark"] .sw-ppt-mask,
[data-sw-theme="dark"] .sw-ap-mask,
[data-sw-theme="dark"] .sw-ap-editmask,
[data-sw-theme="dark"] .sw-bill-mask,
[data-sw-theme="dark"] .sw-imp-overlay,
[data-sw-theme="dark"] .sw-rev-suboverlay,
[data-sw-theme="dark"] .sw-rev-round-menu,
[data-sw-theme="dark"] .sw-covpanel-selmenu,
[data-sw-theme="dark"] .sw-tbl-mask,
[data-sw-theme="dark"] .sw-vnote-mask,
[data-sw-theme="dark"] .sw-matview,
[data-sw-theme="dark"] .sw-mep-pop,
[data-sw-theme="dark"] .sw-mep-sub,
[data-sw-theme="dark"] .sw-flt-dropmenu,
[data-sw-theme="dark"] .sw-flt-color-pop,
[data-sw-theme="dark"] .sw-ctxmenu,
[data-sw-theme="dark"] .sw-be-ctx,
[data-sw-theme="dark"] .sw-ap-ctx,
[data-sw-theme="dark"] .sw-tabdrop,
[data-sw-theme="dark"] .sw-info-help-pop,
[data-sw-theme="dark"] .sw-theme-menu,
[data-sw-theme="dark"] .sw-home-more-menu,
[data-sw-theme="dark"] .sw-cov-varctx,
[data-sw-theme="dark"] .sw-covmar-pop,
[data-sw-theme="dark"] .sw-cov-ai-pop,
[data-sw-theme="dark"] .sw-cov-livetoast,
[data-sw-theme="dark"] .sw-tbl-xlsx-mask,
[data-sw-theme="dark"] .sw-tbl-fx-ac,
[data-sw-theme="dark"] .sw-ap-polish,
[data-sw-theme="dark"] .sw-ap-hf-pop,
[data-sw-theme="dark"] .sw-ap-editbox,
[data-sw-theme="dark"] .sw-nlm-fltpop,
[data-sw-theme="dark"] .sw-nlm-moremenu,
[data-sw-theme="dark"] .sw-nlm-tagdrop,
[data-sw-theme="dark"] .sw-voice-portal,
[data-sw-theme="dark"] .sw-asr-mask,
[data-sw-theme="dark"] .sw-asr-modal,
[data-sw-theme="dark"] .sw-qc-mask,
[data-sw-theme="dark"] .sw-voice-toast,
[data-sw-theme="dark"] .sw-float-fmt-card,
[data-sw-theme="dark"] .sw-ed-ribbon.is-float,
[data-sw-theme="dark"] .sw-ap-ribbon.is-float{
  color-scheme:dark;
  --sw-bg:#141416;
  --sw-surface:#141416;
  --sw-canvas:__SW_DARK_CANVAS__;
  --sw-pane-side:__SW_DARK_PANE_SIDE__;
  --sw-pane-main:__SW_DARK_PANE_MAIN__;
  --sw-card:__SW_DARK_PANE_MAIN__;
  --sw-soft:#252527;
  --sw-line:__SW_DARK_LINE__;
  --sw-hairline:__SW_DARK_HAIRLINE__;
  --sw-card-rad:__SW_CARD_RAD__;
  --sw-dock-gap:__SW_DOCK_GAP__;
  --sw-pane-shadow:__SW_DARK_PANE_SHADOW__;
  --sw-ink:#f2f2f5;
  --sw-mut:#a6a6b0;
  --sw-accent:#3b82f6;
  --sw-pri-bg:#2563eb;
  --sw-pri-hov:#3b82f6;
  --sw-danger-bg:#dc2626;
  --sw-danger-hov:#ef4444;
  --sw-seg-bg:#222224;
  --sw-seg-fg:#9a9aa3;
  --sw-seg-on-bg:#39393d;
  --sw-seg-on-fg:#f4f4f6;
  --sw-seg-on-shadow:0 1px 2px rgba(0,0,0,.45);
  --sw-btn-bg:#353538;
  --sw-btn-bd:#45454a;
  --sw-btn-fg:#ececf1;
  --sw-btn-hov-bg:#3e3e42;
  --sw-btn-hov-bd:#55555c;
  --sw-btn-hov-fg:#ffffff;
  --sw-btn-on-bg:rgba(59,130,246,.16);
  --sw-btn-on-fg:#93c5fd;
  --sw-btn-on-bd:#3b82f6;
  --sw-btn-off-bg:#28282b;
  --sw-btn-off-bd:#39393e;
  --sw-btn-off-fg:#8e8e98;
  --sw-flt-bg:#2d2d2f;
  --sw-flt-bd:#45454a;
  --sw-flt-shadow:0 8px 24px rgba(0,0,0,.55);
  --sw-hscroll-bg:#1b1b1e;
  --sw-bg2:#252527;
  --sw-bd:#3c3c40;
  --sw-fg:#f2f2f5;
  --sw-dim:#a6a6b0;
  --sw-pri:#3b82f6;
  --sw-pending:#9a9aa3;
  --sw-writing:#60a5fa;
  --sw-review:#a78bfa;
  --sw-done:#34d399;
  --sw-blocked:#f87171;
  --sw-rework:#fbbf24;
}

/* ---- 2. 全局表单控件、HScrollBar 渐隐、抽屉与通用弹层 ---- */
[data-sw-theme="dark"] .sw-root input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):not(.sw-cov-edinput):not(.sw-vc-search):not(.sw-home-combo-input):not(.sw-todo-in):not(.sw-memo-search-in):not(.sw-todo-edit-in):not(.sw-memo-edit-title),
[data-sw-theme="dark"] .sw-root textarea:not(.sw-cov-edarea):not(.sw-memo-composer-ta):not(.sw-memo-edit-ta),
[data-sw-theme="dark"] .sw-root select,
[data-sw-theme="dark"] .sw-sheet input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):not(.sw-vc-search),
[data-sw-theme="dark"] .sw-sheet textarea,
[data-sw-theme="dark"] .sw-sheet select,
[data-sw-theme="dark"] .sw-vc-modal input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):not(.sw-vc-search),
[data-sw-theme="dark"] .sw-vc-modal textarea,
[data-sw-theme="dark"] .sw-vc-modal select,
[data-sw-theme="dark"] .sw-input{
  background:#141416;
  color:#ececf1;
  border-color:#35353c;
}
[data-sw-theme="dark"] .sw-input:disabled{background:#1e1e22;color:#63636c;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-root select option,[data-sw-theme="dark"] .sw-sheet select option,[data-sw-theme="dark"] .sw-vc-modal select option{background:#1b1b1e;color:#ececf1}
[data-sw-theme="dark"] .sw-root ::placeholder,
[data-sw-theme="dark"] .sw-sheet ::placeholder,
[data-sw-theme="dark"] .sw-vc-modal ::placeholder,
[data-sw-theme="dark"] .sw-im-modal ::placeholder{color:#63636c}
[data-sw-theme="dark"] .sw-sheet,
[data-sw-theme="dark"] .sw-sheet-fo,
[data-sw-theme="dark"] .sw-sidedrawer-panel,
[data-sw-theme="dark"] .sw-info-help-pop,
[data-sw-theme="dark"] .sw-ctxmenu,
[data-sw-theme="dark"] .sw-tabdrop{
  background:var(--sw-pane-main);
  color:#ececf1;
  border-color:var(--sw-line);
}
[data-sw-theme="dark"] .sw-mask,
[data-sw-theme="dark"] .sw-sheetwrap,
[data-sw-theme="dark"] .sw-sidedrawer-mask,
[data-sw-theme="dark"] .sw-ppt-mask,
[data-sw-theme="dark"] .sw-bill-mask,
[data-sw-theme="dark"] .sw-imp-overlay,
[data-sw-theme="dark"] .sw-rev-suboverlay,
[data-sw-theme="dark"] .sw-tbl-mask,
[data-sw-theme="dark"] .sw-tbl-xlsx-mask,
[data-sw-theme="dark"] .sw-ap-mask,
[data-sw-theme="dark"] .sw-ap-editmask,
[data-sw-theme="dark"] .sw-vnote-mask,
[data-sw-theme="dark"] .sw-im-mask:not(.is-pinned){
  background:rgba(0,0,0,.76);
  backdrop-filter:blur(4px);
  -webkit-backdrop-filter:blur(4px);
}
[data-sw-theme="dark"] .sw-im-mask.is-pinned{background:transparent;backdrop-filter:none;-webkit-backdrop-filter:none}
[data-sw-theme="dark"] .sw-matview,
[data-sw-theme="dark"] .sw-im-imgbox{
  background:rgba(0,0,0,.84);
  backdrop-filter:blur(4px);
  -webkit-backdrop-filter:blur(4px);
}
@media (pointer:coarse),(hover:none){
  [data-sw-theme="dark"] .sw-mask,
  [data-sw-theme="dark"] .sw-sheetwrap,
  [data-sw-theme="dark"] .sw-sidedrawer-mask,
  [data-sw-theme="dark"] .sw-ppt-mask,
  [data-sw-theme="dark"] .sw-bill-mask,
  [data-sw-theme="dark"] .sw-imp-overlay,
  [data-sw-theme="dark"] .sw-rev-suboverlay,
  [data-sw-theme="dark"] .sw-tbl-mask,
  [data-sw-theme="dark"] .sw-tbl-xlsx-mask,
  [data-sw-theme="dark"] .sw-ap-mask,
  [data-sw-theme="dark"] .sw-ap-editmask,
  [data-sw-theme="dark"] .sw-vnote-mask,
  [data-sw-theme="dark"] .sw-im-mask:not(.is-pinned),
  [data-sw-theme="dark"] .sw-matview,
  [data-sw-theme="dark"] .sw-im-imgbox{
    backdrop-filter:none;
    -webkit-backdrop-filter:none;
  }
}
[data-sw-theme="dark"] .sw-btn:disabled,
[data-sw-theme="dark"] .sw-btn.pri:disabled,
[data-sw-theme="dark"] .sw-btn.warn:disabled,
[data-sw-theme="dark"] .sw-mini:disabled,
[data-sw-theme="dark"] .sw-mini.pri:disabled{opacity:.68}
[data-sw-theme="dark"] .sw-info-help-btn{background:#232327;border-color:#35353c;color:#9a9aa3}
[data-sw-theme="dark"] .sw-info-help-btn:hover{background:#2c2c31;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-info-help-btn.on,
[data-sw-theme="dark"] .sw-covlib-listtog.on{background:rgba(59,130,246,.16);border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-info-help-hd{color:#ececf1;border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-info-help-k{color:#9a9aa3}
[data-sw-theme="dark"] .sw-info-help-v{color:#ececf1}
[data-sw-theme="dark"] .sw-info-help-text{color:#d4d4d8}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-theme.on,
[data-sw-theme="dark"] .sw-home-navbtn.sw-theme-trigger.on{background:rgba(255,255,255,.09);color:#f4f4f6}
[data-sw-theme="dark"] .sw-theme-menu{background:#1b1b1e;border-color:#35353c;box-shadow:0 14px 34px rgba(0,0,0,.64)}
[data-sw-theme="dark"] .sw-theme-item{color:#e4e4e7}
[data-sw-theme="dark"] .sw-theme-item:hover{background:#222227;color:#ffffff}
[data-sw-theme="dark"] .sw-theme-item.on{background:#26262b;color:#f4f4f6}
[data-sw-theme="dark"] .sw-theme-item-sub{color:#9a9aa3}
[data-sw-theme="dark"] .sw-theme-item.on .sw-theme-item-sub{color:#9a9aa3}
[data-sw-theme="dark"] .sw-theme-item-chk{color:#3b82f6}
[data-sw-theme="dark"] .sw-theme-sep{background:#2a2a2f}
[data-sw-theme="dark"] .sw-theme-grp-hd{color:#8e8e98}
[data-sw-theme="dark"] .sw-theme-item-ic{color:#a1a1aa}
[data-sw-theme="dark"] .sw-theme-item.on .sw-theme-item-ic{color:#f4f4f6}
[data-sw-theme="dark"] .sw-theme-swatch{border-color:rgba(255,255,255,.26)}
[data-sw-theme="dark"] .sw-hscroll-wrap,[data-sw-theme="dark"] .sw-h1-scroll-wrap,[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-scroll-wrap,
[data-sw-theme="dark"] .sw-ed-ribbon .sw-ribbon-scroll-wrap,[data-sw-theme="dark"] .sw-ap-ribbon .sw-ribbon-scroll-wrap,[data-sw-theme="dark"] .sw-covlib-ribbon .sw-ribbon-scroll-wrap{--sw-hscroll-bg:#1b1b1e !important}
[data-sw-theme="dark"] .sw-workhead .sw-hscroll-wrap{--sw-hscroll-bg:var(--sw-pane-main) !important}
[data-sw-theme="dark"] .sw-ap-top-tools.sw-hscroll-wrap,
[data-sw-theme="dark"] .sw-ap-top-tools .sw-hscroll-wrap{--sw-hscroll-bg:#1b1b1e !important}
[data-sw-theme="dark"] .sw-hscroll-fade.left{background:linear-gradient(to right,var(--sw-hscroll-bg,#1b1b1e) 32%,rgba(20,20,22,0))}
[data-sw-theme="dark"] .sw-hscroll-fade.right{background:linear-gradient(to left,var(--sw-hscroll-bg,#1b1b1e) 32%,rgba(20,20,22,0))}
[data-sw-theme="dark"] .sw-hscroll-arrow{background:rgba(44,44,49,.94);color:#e4e4e7}
[data-sw-theme="dark"] .sw-hscroll-fade.on .sw-hscroll-arrow:hover{background:#3a3a42;color:#ffffff}
[data-sw-theme="dark"] .sw-toast{background:#0c0c0e;color:#f4f4f6;border:1px solid #2a2a2f}
[data-sw-theme="dark"] .sw-probe{background:#1b1b1e;border-color:#3b82f6;color:#93c5fd}

/* ---- 3. 首页（Entry）：统一画布底布 + 顶栏/主区双悬浮岛 + 三阶浮起卡片网格 ---- */
[data-sw-theme="dark"] .sw-entry{background:var(--sw-canvas)}
[data-sw-theme="dark"] .sw-home-topbar{background:var(--sw-pane-main);border-color:var(--sw-hairline);box-shadow:var(--sw-pane-shadow)}
[data-sw-theme="dark"] .sw-home-brand,
[data-sw-theme="dark"] .sw-home-h1{color:#f4f4f6}
[data-sw-theme="dark"] .sw-home-ver,
[data-sw-theme="dark"] .sw-home-cnt,
[data-sw-theme="dark"] .sw-home-bill-cnt{background:#141416;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-home-navbtn,
[data-sw-theme="dark"] .sw-home-mobqbtn{color:#d4d4d8}
[data-sw-theme="dark"] .sw-home-navbtn:hover:not(:disabled),
[data-sw-theme="dark"] .sw-home-mobqbtn:hover:not(:disabled),
[data-sw-theme="dark"] .sw-home-grp-btn.on,
[data-sw-theme="dark"] .sw-home-more-btn.on{background:rgba(255,255,255,.07);color:#ffffff}
[data-sw-theme="dark"] .sw-home-nav-sep{background:#2e2e36}
[data-sw-theme="dark"] .sw-home-more-menu{background:#1b1b1e;border-color:#35353c;box-shadow:0 14px 34px rgba(0,0,0,.64)}
[data-sw-theme="dark"] .sw-home-more-item{color:#e4e4e7}
[data-sw-theme="dark"] .sw-home-more-item:hover:not(:disabled){background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-home-more-grid-item{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-home-more-grid-item:hover:not(:disabled){background:#2c2c31;border-color:#46464f;color:#93c5fd}
[data-sw-theme="dark"] .sw-cloud-dot{box-shadow:0 0 0 1.5px #1b1b1e}
[data-sw-theme="dark"] .sw-home-main{background:var(--sw-pane-main);border-color:var(--sw-hairline);box-shadow:var(--sw-pane-shadow)}
[data-sw-theme="dark"] .sw-home-acts .sw-btn:not(.blue):not(.pri),
[data-sw-theme="dark"] .sw-home-empty-acts .sw-btn:not(.blue):not(.pri){background:var(--sw-btn-bg);border-color:var(--sw-btn-bd);color:#e4e4e7}
[data-sw-theme="dark"] .sw-home-acts .sw-btn:not(.blue):not(.pri):hover:not(:disabled),
[data-sw-theme="dark"] .sw-home-empty-acts .sw-btn:not(.blue):not(.pri):hover:not(:disabled){background:var(--sw-btn-hov-bg);border-color:var(--sw-btn-hov-bd);color:#ffffff}
[data-sw-theme="dark"] .sw-home-combosearch,
[data-sw-theme="dark"] .sw-home-scn-trigger,
[data-sw-theme="dark"] .sw-home-scn-menu,
[data-sw-theme="dark"] .sw-home-empty,
[data-sw-theme="dark"] .sw-dlg,
[data-sw-theme="dark"] .sw-scn,
[data-sw-theme="dark"] .sw-recent-item,
[data-sw-theme="dark"] .sw-pool-row,
[data-sw-theme="dark"] .sw-rebind-opt{
  background:#353538;
  border-color:var(--sw-hairline);
  color:#ececf1;
}
[data-sw-theme="dark"] .sw-home-combosearch:focus-within{border-color:#3b82f6;box-shadow:0 0 0 3px rgba(59,130,246,.16)}
[data-sw-theme="dark"] .sw-home-combo-input,
[data-sw-theme="dark"] .sw-todo-in{background:transparent;border:none;color:var(--sw-ink)}
[data-sw-theme="dark"] .sw-home-combo-input::placeholder,
[data-sw-theme="dark"] .sw-todo-in::placeholder{color:#8e8e98}
[data-sw-theme="dark"] .sw-home-scn-trigger:hover,
[data-sw-theme="dark"] .sw-home-scn-opt:hover,
[data-sw-theme="dark"] .sw-dlg:hover,
[data-sw-theme="dark"] .sw-scn:hover,
[data-sw-theme="dark"] .sw-rebind-opt:hover{background:#3d3d41;border-color:#52525a;color:#ffffff}
[data-sw-theme="dark"] .sw-home-scn-trigger.active,
[data-sw-theme="dark"] .sw-home-scn-opt.on,
[data-sw-theme="dark"] .sw-scn.on,
[data-sw-theme="dark"] .sw-rebind-opt.on{background:#26262b;border-color:#3f3f46;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-home-scn-opt-cnt{background:#141416;color:#9a9aa3}
[data-sw-theme="dark"] .sw-home-scn-opt.on .sw-home-scn-opt-cnt{background:#2c2c31;color:#e4e4e7}
[data-sw-theme="dark"] .sw-home-scn-opt.zero{color:#63636c}
[data-sw-theme="dark"] .sw-home-scn-opt.zero .sw-home-scn-opt-cnt{background:#18181b;color:#52525b}
[data-sw-theme="dark"] .sw-dlg-foot{border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-dlg-pct{color:#d4d4d8}
[data-sw-theme="dark"] .sw-dlg-prog{background:#141416}
[data-sw-theme="dark"] .sw-dlg-more{color:#9a9aa3}
[data-sw-theme="dark"] .sw-dlg-more:hover,
[data-sw-theme="dark"] .sw-dlg-more.open{background:#2c2c31;border-color:#35353c;color:#ffffff}
[data-sw-theme="dark"] .sw-badge{background:#212125;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-badge-ws{background:rgba(99,102,241,.16);border-color:rgba(129,140,248,.32);color:#c7d2fe}
[data-sw-theme="dark"] .sw-badge-muted{background:#212125;border-color:#2a2a2f;color:#9a9aa3}
[data-sw-theme="dark"] .sw-badge.mock{background:rgba(245,158,11,.14);border-color:rgba(245,158,11,.30);color:#fbbf24}
[data-sw-theme="dark"] .sw-badge.warn{background:rgba(234,88,12,.16);border-color:rgba(251,146,60,.34);color:#fdba74}
[data-sw-theme="dark"] .sw-create-err,
[data-sw-theme="dark"] .sw-scndel-bound{background:rgba(220,38,38,.14);border-color:rgba(248,113,113,.32);color:#fecaca}
[data-sw-theme="dark"] .sw-scndel-bound-t,
[data-sw-theme="dark"] .sw-scndel-bound-list,
[data-sw-theme="dark"] .sw-scndel-bound-tip{color:#fecaca}
[data-sw-theme="dark"] .sw-pi-drop,
[data-sw-theme="dark"] .sw-pi-stats{background:#212125;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-pi-drop:hover,
[data-sw-theme="dark"] .sw-pi-drop.over{background:rgba(59,130,246,.12);border-color:#3b82f6}
[data-sw-theme="dark"] .sw-pi-warn{background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.28);color:#fde68a}
[data-sw-theme="dark"] .sw-pi-tree{background:#1b1b1e;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-pi-row{border-bottom-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-pi-title:hover,
[data-sw-theme="dark"] .sw-pi-title:focus{background:#141416;border-color:#35353c;color:#ffffff}
[data-sw-theme="dark"] .sw-pi-pill{background:#212125;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-pi-pill.mod{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.32);color:#93c5fd}
[data-sw-theme="dark"] .sw-pi-tag.ok{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.28);color:#34d399}
[data-sw-theme="dark"] .sw-pi-tag.blank,
[data-sw-theme="dark"] .sw-pi-tag.sub{background:#212125;border-color:#2a2a2f;color:#9a9aa3}
[data-sw-theme="dark"] .sw-pi-tag.lead{background:rgba(59,130,246,.14);border-color:rgba(59,130,246,.30);color:#93c5fd}
[data-sw-theme="dark"] .sw-pi-depth-note,
[data-sw-theme="dark"] .sw-pi-depth-lbl,
[data-sw-theme="dark"] .sw-pi-lib{color:#d4d4d8}
[data-sw-theme="dark"] .sw-pi-depth-seg{background:#141416;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-pi-depth-btn{color:#9a9aa3}
[data-sw-theme="dark"] .sw-pi-depth-btn.on{background:#2c2c31;color:#f4f4f6}
[data-sw-theme="dark"] .sw-pi-lib-banner{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.3);color:#34d399}
[data-sw-theme="dark"] .sw-pi-prereq{background:#212125;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-pi-prereq-sel{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-ml-list{background:#1b1b1e;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-ml-row{border-bottom-color:#2a2a2f;color:#ececf1}

/* ---- 4. 项目工作台顶栏、页签条、统计条、目录树与详情栏 ---- */
[data-sw-theme="dark"] .sw-body,
[data-sw-theme="dark"] .sw-mid{background:var(--sw-canvas)}
[data-sw-theme="dark"] .sw-top-island{background:var(--sw-pane-main);border-color:var(--sw-hairline);box-shadow:var(--sw-pane-shadow)}
[data-sw-theme="dark"] .sw-left{background:transparent;border:none;box-shadow:none}
[data-sw-theme="dark"] .sw-left-ctrl-island,
[data-sw-theme="dark"] .sw-left-tree-island{background:var(--sw-pane-main);border-color:var(--sw-hairline);box-shadow:var(--sw-pane-shadow)}
[data-sw-theme="dark"] .sw-detail{background:var(--sw-pane-main);border-color:var(--sw-hairline);box-shadow:var(--sw-pane-shadow)}
[data-sw-theme="dark"] .sw-panel{background:var(--sw-pane-main)}
[data-sw-theme="dark"] .sw-head{background:var(--sw-pane-main);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-top-island>.sw-head{background:transparent;border-bottom:none}
[data-sw-theme="dark"] .sw-top-island>.sw-head .sw-h1-scroll-wrap{--sw-hscroll-bg:var(--sw-pane-main) !important}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-sep,
[data-sw-theme="dark"] .sw-h1-sep,
[data-sw-theme="dark"] .sw-tb-sep,
[data-sw-theme="dark"] .sw-panel-h-sep{background:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-nav{background:transparent;border-color:transparent;color:#e4e4e8}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-nav:hover:not(:disabled){background:rgba(255,255,255,.07);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-tool{color:#e4e4e8}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-tool:hover:not(:disabled){background:rgba(255,255,255,.07);color:#ffffff}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-tool:active:not(:disabled){background:rgba(255,255,255,.11)}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-sub{background:transparent;border-color:transparent;color:#e4e4e8}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-sub:hover:not(:disabled){background:rgba(255,255,255,.07);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-tool:disabled,
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-sub:disabled,
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-pri:disabled{background:#1e1e22;border-color:transparent;color:#63636c}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-out,[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-pri-dock{border-left-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-title-btn:hover{color:#ffffff;background:rgba(255,255,255,.07)}
[data-sw-theme="dark"] .sw-title-btn:active{background:rgba(255,255,255,.11)}

/* 页签条 & 全部项目下拉（位于顶部悬浮岛内，透明背景 + 顶缘极淡轻隔，激活页签用柔和亮底区分） */
[data-sw-theme="dark"] .sw-tabbar{background:transparent;border-bottom:none}
[data-sw-theme="dark"] .sw-top-island>.sw-tabbar{background:transparent;border-top-color:var(--sw-hairline);border-bottom:none}
[data-sw-theme="dark"] .sw-tab{background:transparent;border-color:transparent;color:#a1a1aa}
[data-sw-theme="dark"] .sw-tab:hover{background:rgba(255,255,255,.05);border-color:transparent;color:#ececf1}
[data-sw-theme="dark"] .sw-tab.on{background:rgba(255,255,255,.085);border-color:transparent;color:#f4f4f6;box-shadow:none}
[data-sw-theme="dark"] .sw-tab-p{color:#71717a}
[data-sw-theme="dark"] .sw-tab.on .sw-tab-p{color:#9a9aa3}
[data-sw-theme="dark"] .sw-tab-x{color:#9a9aa3}
[data-sw-theme="dark"] .sw-tab-x:hover{background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-tab.on .sw-tab-x:hover{background:#35353c;color:#ffffff}
[data-sw-theme="dark"] .sw-tabonly{background:transparent;border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-tabonly:hover{background:rgba(255,255,255,.06);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-tabonly.on{background:rgba(255,255,255,.09);border-color:transparent;color:#f4f4f6}
[data-sw-theme="dark"] .sw-tabbar-cur{background:#27272c;border-color:#3f3f46;color:#f4f4f6}
[data-sw-theme="dark"] .sw-tabdrop-hd{background:#212125;border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-tabdrop-in{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-tabdrop-row{color:#e4e4e7}
[data-sw-theme="dark"] .sw-tabdrop-row:hover{background:#222227;color:#ffffff}
[data-sw-theme="dark"] .sw-tabdrop-row.on{background:#26262b;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-tabdrop-hid{background:#141416;border-color:#2a2a2f;color:#9a9aa3}
[data-sw-theme="dark"] .sw-tabdrop-segb:hover:not(.on):not(.active),
[data-sw-theme="dark"] .sw-seg button:hover:not(.on):not(.active):not(:disabled),
[data-sw-theme="dark"] .sw-toolbar .sw-seg button:hover:not(.on){background:rgba(255,255,255,.06);color:#f4f4f6}

/* 统计条（Prompt 583 / Prompt 586：轻悬浮圆角胶囊条，#353538 轻浮于 #2d2d2f 悬浮岛之上） */
[data-sw-theme="dark"] .sw-stats{background:#353538;border-color:var(--sw-hairline);box-shadow:0 2px 8px rgba(0,0,0,.28), 0 1px 2px rgba(0,0,0,.18)}
[data-sw-theme="dark"] .sw-left-ctrl-island>.sw-stats{background:transparent;border:none;border-bottom:1px solid var(--sw-hairline);box-shadow:none}
[data-sw-theme="dark"] .sw-stat .n{color:#ececf1}
[data-sw-theme="dark"] .sw-stat .l{color:#9a9aa3}
[data-sw-theme="dark"] .sw-stat.clickable:hover{background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-stat.on{background:rgba(59,130,246,.18);box-shadow:none}
[data-sw-theme="dark"] .sw-stat.on:hover{background:rgba(59,130,246,.24)}
[data-sw-theme="dark"] .sw-stat.on .l{color:#f4f4f6}
[data-sw-theme="dark"] .sw-stat.w .n{color:#60a5fa}
[data-sw-theme="dark"] .sw-stat.r .n{color:#a78bfa}
[data-sw-theme="dark"] .sw-stat.ts .n{color:#fbbf24}
[data-sw-theme="dark"] .sw-stat.d .n{color:#34d399}
[data-sw-theme="dark"] .sw-stat.b .n,
[data-sw-theme="dark"] .sw-stat-blocked .n,
[data-sw-theme="dark"] .sw-stat.warn .n{color:#f87171}
[data-sw-theme="dark"] .sw-stat.zero .n,
[data-sw-theme="dark"] .sw-logcell-h.zero .n{color:#6e6e77}
[data-sw-theme="dark"] .sw-stat.zero .l,
[data-sw-theme="dark"] .sw-logcell-h.zero .l{color:#82828c}
[data-sw-theme="dark"] .sw-stat-log{background:transparent}
[data-sw-theme="dark"] .sw-stat-log:hover{background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-logcell-h:hover .n,
[data-sw-theme="dark"] .sw-logcell-h:hover .l,
[data-sw-theme="dark"] .sw-logcell-h:hover .sw-logcell-ico{color:#93c5fd}
[data-sw-theme="dark"] .sw-logcell-h.warn .n,
[data-sw-theme="dark"] .sw-logcell-h.warn .l{color:#f87171}

/* 工具条、全站分段开关选中态（无硬框柔和凹槽）、目录树与去边框墙状态微字 */
[data-sw-theme="dark"] .sw-workhead{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-left-ctrl-island .sw-workhead{border-bottom:none}
[data-sw-theme="dark"] .sw-seg,
[data-sw-theme="dark"] .sw-toolbar .sw-seg{background:rgba(0,0,0,.22);border:1px solid transparent}
[data-sw-theme="dark"] .sw-seg button,
[data-sw-theme="dark"] .sw-toolbar .sw-seg button{color:#9a9aa3}
[data-sw-theme="dark"] .sw-seg button.on,
[data-sw-theme="dark"] .sw-seg button.active,
[data-sw-theme="dark"] .sw-toolbar .sw-seg button.on,
[data-sw-theme="dark"] .sw-im-seg button.on,
[data-sw-theme="dark"] .sw-im-mode-sw button.on,
[data-sw-theme="dark"] .sw-tabs2 button.on,
[data-sw-theme="dark"] .sw-edseg-b.on,
[data-sw-theme="dark"] .sw-nlm-vseg button.on,
[data-sw-theme="dark"] .sw-tabdrop-segb.on,
[data-sw-theme="dark"] .sw-tabdrop-segb.active{
  background:var(--sw-seg-on-bg);
  color:var(--sw-seg-on-fg);
  box-shadow:0 1px 2px rgba(0,0,0,.45);
}
[data-sw-theme="dark"] .sw-mod-t,
[data-sw-theme="dark"] .sw-mod-t.pre,
[data-sw-theme="dark"] .sw-node-merged-top .sw-nt{color:#ececf1}
[data-sw-theme="dark"] .sw-hnum{color:#a6a6b0}
[data-sw-theme="dark"] .sw-mod-t>.sw-hnum,
[data-sw-theme="dark"] .sw-node-merged-top .sw-nt>.sw-hnum{color:inherit}
[data-sw-theme="dark"] .sw-cascade-wrap{border-color:#2c2c31;background:#18181b}
[data-sw-theme="dark"] .sw-cascade-summary{background:#1f1f24;border-bottom-color:#2c2c31;color:#d4d4d8}
[data-sw-theme="dark"] .sw-cascade-col{border-right-color:#2c2c31}
[data-sw-theme="dark"] .sw-cascade-col-h{background:#1c1c21;border-bottom-color:#2c2c31;color:#a1a1aa}
[data-sw-theme="dark"] .sw-cascade-item{color:#e4e4e7}
[data-sw-theme="dark"] .sw-cascade-item:hover{background:#242429}
[data-sw-theme="dark"] .sw-cascade-item.path{background:#20232d;color:#93c5fd}
[data-sw-theme="dark"] .sw-cascade-item.on{background:rgba(59,130,246,.22);color:#93c5fd}
[data-sw-theme="dark"] .sw-cascade-badge{color:#a1a1aa}
[data-sw-theme="dark"] .sw-mod-pre-tag{background:rgba(59,130,246,.14);border-color:rgba(59,130,246,.28);color:#93c5fd}
[data-sw-theme="dark"] .sw-mod-h:hover,
[data-sw-theme="dark"] .sw-node:hover{background:rgba(255,255,255,.055)}
[data-sw-theme="dark"] .sw-mod-h.drop{background:rgba(59,130,246,.14);outline:1px dashed #3b82f6}
[data-sw-theme="dark"] .sw-node.on{background:rgba(255,255,255,.09);box-shadow:inset 2px 0 0 #3b82f6;color:#f4f4f6}
[data-sw-theme="dark"] .sw-nt-edit{background:#141416;color:#ececf1}
[data-sw-theme="dark"] .sw-nd-chg{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.30);color:#fca5a5}
[data-sw-theme="dark"] .sw-nd-chg:hover{background:rgba(239,68,68,.24)}
[data-sw-theme="dark"] .sw-human{background:#212125;border-color:#2a2a2f;color:#9a9aa3}
[data-sw-theme="dark"] .sw-ns{background:transparent;border-color:transparent;color:#9a9aa3}
[data-sw-theme="dark"] .sw-ns.writing{background:rgba(59,130,246,.14);border-color:transparent;color:#60a5fa}
[data-sw-theme="dark"] .sw-ns.review{background:rgba(139,92,246,.14);border-color:transparent;color:#a78bfa}
[data-sw-theme="dark"] .sw-ns.done{background:transparent;border-color:transparent;color:#34d399;opacity:.72}
[data-sw-theme="dark"] .sw-ns.rework,
[data-sw-theme="dark"] .sw-ns.done.wait{background:transparent;border-color:transparent;color:#d9a043;opacity:.85}
[data-sw-theme="dark"] .sw-ns.rework::before,
[data-sw-theme="dark"] .sw-ns.done.wait::before{background:#d9a043}
[data-sw-theme="dark"] .sw-ns.blocked{background:rgba(239,68,68,.15);border-color:transparent;color:#f87171}
[data-sw-theme="dark"] .sw-node .sw-ns.is-dot-only{opacity:1}
[data-sw-theme="dark"] .sw-node .sw-ns.is-dot-only.done::before{background:#22c55e;opacity:1}
[data-sw-theme="dark"] .sw-node .sw-ns.is-dot-only.done.wait::before{background:#f59e0b;opacity:1}
[data-sw-theme="dark"] .sw-node:hover .sw-usage,[data-sw-theme="dark"] .sw-node:focus-within .sw-usage,[data-sw-theme="dark"] .sw-mod-h:hover .sw-usage,[data-sw-theme="dark"] .sw-mod-h:focus-within .sw-usage{color:#9a9aa3}
[data-sw-theme="dark"] .sw-mod-total-cost-l{color:#7e7e88}
[data-sw-theme="dark"] .sw-mod-total-cost-v{color:#9a9aa3}
[data-sw-theme="dark"] .sw-node-more{color:#9a9aa3}
[data-sw-theme="dark"] .sw-node-more:hover{background:rgba(255,255,255,.08);color:#ffffff}
[data-sw-theme="dark"] .sw-deliv-bd{background:rgba(99,102,241,.16);border-color:rgba(129,140,248,.32);color:#c7d2fe}
[data-sw-theme="dark"] .sw-ctxitem.danger{color:#f87171}
[data-sw-theme="dark"] .sw-ctxitem.danger:hover:not(:disabled){background:rgba(239,68,68,.16);color:#fecaca}
[data-sw-theme="dark"] .sw-wave,
[data-sw-theme="dark"] .sw-chipn,
[data-sw-theme="dark"] .sw-card2,
[data-sw-theme="dark"] .sw-dep-pick,
[data-sw-theme="dark"] .sw-outline-drawer,
[data-sw-theme="dark"] .sw-outline-pill{background:var(--sw-pane-main);border-color:var(--sw-line);color:#ececf1}
[data-sw-theme="dark"] .sw-wave-h,
[data-sw-theme="dark"] .sw-outline-hd,
[data-sw-theme="dark"] .sw-outline-flt{background:#212125;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-outline-title{color:#ececf1}
[data-sw-theme="dark"] .sw-outline-fold{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-outline-fold:hover:not(:disabled){background:#27272c;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-chipn:hover,
[data-sw-theme="dark"] .sw-card2:hover{background:#222227;border-color:#35353c}
[data-sw-theme="dark"] .sw-outline-pill.on{background:#26262b;border-color:#3f3f46;color:#f4f4f6}

/* 详情栏、信息横条与4类胶囊（高权重彻底压掉亮黄/纯白）、正文预览区、版本确认条、批注与附件 */
[data-sw-theme="dark"] .sw-panel-title,
[data-sw-theme="dark"] .sw-art-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini,
[data-sw-theme="dark"] .sw-panel-h-acts .sw-panel-expand{background:rgba(255,255,255,.05);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini:hover:not(:disabled),
[data-sw-theme="dark"] .sw-panel-h-acts .sw-panel-expand:hover:not(:disabled){background:rgba(255,255,255,.10);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini:disabled{background:#1c1c20;border-color:transparent;color:#52525b}
[data-sw-theme="dark"] .sw-panel-h-acts .sw-panel-expand.on{background:rgba(255,255,255,.11);border-color:transparent;color:#f4f4f6}
[data-sw-theme="dark"] .sw-panel-tocbtn{background:rgba(255,255,255,.05);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-panel-tocbtn:hover,
[data-sw-theme="dark"] .sw-panel-tocbtn.on{background:rgba(255,255,255,.10);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-panel-back,
[data-sw-theme="dark"] .sw-btn.sw-act-sec,
[data-sw-theme="dark"] .sw-btn.sw-act-regen{background:rgba(255,255,255,.055);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-panel-back:hover,
[data-sw-theme="dark"] .sw-btn.sw-act-sec:hover:not(:disabled){background:rgba(255,255,255,.11);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-btn.sw-act-regen:hover:not(:disabled){background:rgba(239,68,68,.12);border-color:transparent;color:#fca5a5}
[data-sw-theme="dark"] .sw-block,
[data-sw-theme="dark"] .sw-block-art,
[data-sw-theme="dark"] .sw-block-b,
[data-sw-theme="dark"] .sw-infobar-b,
[data-sw-theme="dark"] .sw-rvbar-b,
[data-sw-theme="dark"] .sw-tipsbar-b,
[data-sw-theme="dark"] .sw-vnote-box,
[data-sw-theme="dark"] .sw-artup-block,
[data-sw-theme="dark"] .sw-bf-block,
[data-sw-theme="dark"] .sw-ucmt-form,
[data-sw-theme="dark"] .sw-ucmt-item,
[data-sw-theme="dark"] .sw-att,
[data-sw-theme="dark"] .sw-mat-chip,
[data-sw-theme="dark"] .sw-mat-add,
[data-sw-theme="dark"] .sw-pick-row,
[data-sw-theme="dark"] .sw-outadd-menu,
[data-sw-theme="dark"] .sw-regen-row,
[data-sw-theme="dark"] .sw-sync-row{
  background:#1b1b1e;
  color:#ececf1;
  border-color:#2a2a2f;
}
[data-sw-theme="dark"] .sw-block-h,
[data-sw-theme="dark"] .sw-block-art>.sw-block-h,
[data-sw-theme="dark"] .sw-tabs2,
[data-sw-theme="dark"] .sw-vnote-ft,
[data-sw-theme="dark"] .sw-vtext,
[data-sw-theme="dark"] .sw-bf-drop,
[data-sw-theme="dark"] .sw-outdir,
[data-sw-theme="dark"] .sw-pathhint,
[data-sw-theme="dark"] .sw-cfg-lf-cnt,
[data-sw-theme="dark"] .sw-ucmt-item.closed,
[data-sw-theme="dark"] .sw-sync-orphans,
[data-sw-theme="dark"] .sw-sync-row.idle{
  background:#212125;
  color:#e4e4e7;
  border-color:#2a2a2f;
}
[data-sw-theme="dark"] .sw-detail .sw-block-art{border:none;border-radius:0;background:transparent}
[data-sw-theme="dark"] .sw-detail .sw-block-art>.sw-block-h{border-radius:0;background:var(--sw-pane-main);border-bottom:1px solid var(--sw-hairline)}
[data-sw-theme="dark"] .sw-detail .sw-block-art>.sw-block-b{background:transparent}
[data-sw-theme="dark"] .sw-art-btn{color:#d4d4d8}
[data-sw-theme="dark"] .sw-art-btn:hover:not(:disabled),
[data-sw-theme="dark"] .sw-art-btn.on,
[data-sw-theme="dark"] .sw-renderbtn.on,
[data-sw-theme="dark"] .sw-renderbtn:hover{background:rgba(255,255,255,.08);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-art-btn:disabled{color:#52525b}
[data-sw-theme="dark"] .sw-art-dot{background:#3f3f46}
[data-sw-theme="dark"] .sw-infobar{background:rgba(255,255,255,.03);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-infobar.is-ok{background:rgba(16,185,129,.08);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-infobar.is-warn{background:rgba(245,158,11,.08);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-infobar.is-info{background:rgba(59,130,246,.08);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-infobar.is-muted{background:rgba(255,255,255,.03);border-color:transparent;color:#a1a1aa}
[data-sw-theme="dark"] .sw-infobar-kind{background:rgba(255,255,255,.07);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-infobar.is-ok .sw-infobar-kind{background:rgba(16,185,129,.16);border-color:transparent;color:#34d399}
[data-sw-theme="dark"] .sw-infobar.is-warn .sw-infobar-kind{background:rgba(245,158,11,.16);border-color:transparent;color:#fbbf24}
[data-sw-theme="dark"] .sw-infobar.is-info .sw-infobar-kind{background:rgba(59,130,246,.16);border-color:transparent;color:#60a5fa}
[data-sw-theme="dark"] .sw-infobar.is-muted .sw-infobar-kind{background:rgba(255,255,255,.07);border-color:transparent;color:#a1a1aa}
[data-sw-theme="dark"] .sw-infobar-sum{color:#d4d4d8}
[data-sw-theme="dark"] .sw-infobar.is-muted .sw-infobar-sum{color:#a1a1aa}
[data-sw-theme="dark"] .sw-infobar-sum.is-empty{color:#63636c}
[data-sw-theme="dark"] .sw-infobar-btn{background:transparent;border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-infobar-btn:hover:not(:disabled){background:rgba(255,255,255,.08);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-tip-l{color:#fbbf24}
[data-sw-theme="dark"] .sw-vbd{background:#141416;border-color:#2a2a2f;color:#9a9aa3}
[data-sw-theme="dark"] .sw-vbd.ok{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.28);color:#34d399}
[data-sw-theme="dark"] .sw-vnote-bar{background:#212125;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-vnote-tag,
[data-sw-theme="dark"] .sw-vnote-recent{background:#212125;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-vnote-tag:hover,
[data-sw-theme="dark"] .sw-vnote-recent:hover{background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-vnote-tag.on{background:#26262b;border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-art-ta,
[data-sw-theme="dark"] .sw-prompt-ta,
[data-sw-theme="dark"] .sw-ucmt-ta{background:#141416;color:#ececf1;border-color:#35353c}
[data-sw-theme="dark"] .sw-ucmt-author,
[data-sw-theme="dark"] .sw-ucmt-text,
[data-sw-theme="dark"] .sw-att-name,
[data-sw-theme="dark"] .sw-mat-name,
[data-sw-theme="dark"] .sw-audit-l{color:#e4e4e7}
[data-sw-theme="dark"] .sw-ucmt-quote{border-left-color:#3f3f46;color:#9a9aa3}
[data-sw-theme="dark"] .sw-ucmt-src.docx_comments{background:rgba(245,158,11,.14);border-color:rgba(245,158,11,.30);color:#fbbf24}
[data-sw-theme="dark"] .sw-ucmt-src.inline{background:rgba(59,130,246,.14);border-color:rgba(59,130,246,.30);color:#60a5fa}
[data-sw-theme="dark"] .sw-ucmt-src.revision{background:rgba(139,92,246,.14);border-color:rgba(139,92,246,.30);color:#a78bfa}
[data-sw-theme="dark"] .sw-ucmt-st.done{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.28);color:#34d399}
[data-sw-theme="dark"] .sw-mat-ico{background:rgba(59,130,246,.16);color:#60a5fa}
[data-sw-theme="dark"] .sw-mat-ver{background:rgba(99,102,241,.16);border-color:rgba(129,140,248,.32);color:#c7d2fe}
[data-sw-theme="dark"] .sw-mat-src,
[data-sw-theme="dark"] .sw-mat-unlinked{background:#212125;border-color:#2a2a2f;color:#9a9aa3}
[data-sw-theme="dark"] .sw-mat-linked{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.28);color:#34d399}
[data-sw-theme="dark"] .sw-mat-chip:hover,
[data-sw-theme="dark"] .sw-att:hover,
[data-sw-theme="dark"] .sw-pick-row:hover,
[data-sw-theme="dark"] .sw-regen-row:hover,
[data-sw-theme="dark"] .sw-sync-row:hover{background:#222227;border-color:#35353c}
[data-sw-theme="dark"] .sw-sync-row.sel{background:#26262b}
[data-sw-theme="dark"] .sw-pick-row.dir{color:#93c5fd}
[data-sw-theme="dark"] .sw-chip,
[data-sw-theme="dark"] .sw-mono,
[data-sw-theme="dark"] .sw-path{color:#d4d4d8}
[data-sw-theme="dark"] .sw-md-code{background:#141416;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-md code{background:#141416;color:#93c5fd}
[data-sw-theme="dark"] .sw-md-table th{background:#212125;color:#ececf1;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-md-table td{border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)),
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-p,
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-h,
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-cap,
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table,
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table th,
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table td{font-family:var(--sw-font-sans) !important}
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table,
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table th,
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table td{border-color:#4a4a52 !important}
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table th[data-doc-default-hdr="1"],
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table td[data-doc-default-hdr="1"]{background-color:#353538 !important;color:#f4f4f7 !important}
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table td:not([style*="background-color"]),
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table th:not([style*="background-color"]){color:#f0f0f4 !important}
[data-sw-theme="dark"] .sw-err{color:#f87171}

/* 全站告警条、状态横幅与折叠提示 */
[data-sw-theme="dark"] .sw-warn,
[data-sw-theme="dark"] .sw-instr-err,
[data-sw-theme="dark"] .sw-vconfirm,
[data-sw-theme="dark"] .sw-vc-confirm-wrap,
[data-sw-theme="dark"] .sw-inline-confirm,
[data-sw-theme="dark"] .sw-closeguard,
[data-sw-theme="dark"] .sw-art-editmodal .sw-closeguard,
[data-sw-theme="dark"] .sw-form-warn,
[data-sw-theme="dark"] .sw-alert-warning,
[data-sw-theme="dark"] .sw-stalebar,
[data-sw-theme="dark"] .sw-cs-conflict-bar,
[data-sw-theme="dark"] .sw-sync-banner.warn,
[data-sw-theme="dark"] .sw-ed-banner,
[data-sw-theme="dark"] .sw-covwarn,
[data-sw-theme="dark"] .sw-covlib-dirtybar,
[data-sw-theme="dark"] .sw-twb-warnbar,
[data-sw-theme="dark"] .sw-asm-warns,
[data-sw-theme="dark"] .sw-asm-blocker,
[data-sw-theme="dark"] .sw-asm-pdf-err,
[data-sw-theme="dark"] .sw-be-tip,
[data-sw-theme="dark"] .sw-rl-discard,
[data-sw-theme="dark"] .sw-vrender-tips,
[data-sw-theme="dark"] .sw-hit-bar{
  background:rgba(245,158,11,.10);
  border-color:rgba(245,158,11,.28);
  color:#fde68a;
}
[data-sw-theme="dark"] .sw-alert-banner.sw-rl-cmp-notice{background:rgba(245,158,11,.12);border-top:none;border-left:none;border-right:none;border-bottom:1px solid rgba(245,158,11,.30);color:#fde68a}
[data-sw-theme="dark"] .sw-asm-warns-sum{background:rgba(245,158,11,.18);border-color:rgba(245,158,11,.36);color:#fde68a}
[data-sw-theme="dark"] .sw-inline-sub{color:#fcd34d}
[data-sw-theme="dark"] .sw-fdm-preset-bar{background:#16161a;border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-asm-warn-li:hover{background:rgba(245,158,11,.14)}
[data-sw-theme="dark"] .sw-asm-warn-jump{background:#232329;border-color:#3f3f46;color:#60a5fa}
[data-sw-theme="dark"] .sw-asm-warn-jump:hover{background:rgba(59,130,246,.16);border-color:rgba(96,165,250,.55);color:#93c5fd}
[data-sw-theme="dark"] .sw-md-img-vector{background:#1f2128;border-color:#3a3e4c;color:#cbd5e1}
[data-sw-theme="dark"] .sw-reconfirm,
[data-sw-theme="dark"] .sw-stalebd,
[data-sw-theme="dark"] .sw-btn.warn,
[data-sw-theme="dark"] .sw-sync-b-deps,
[data-sw-theme="dark"] .sw-sync-run{
  background:rgba(245,158,11,.16);
  border-color:rgba(245,158,11,.32);
  color:#fbbf24;
}
[data-sw-theme="dark"] .sw-alert-error,
[data-sw-theme="dark"] .sw-sync-banner.err,
[data-sw-theme="dark"] .sw-depsbd,
[data-sw-theme="dark"] .sw-depsbd.soft,
[data-sw-theme="dark"] .sw-covlib-delbar,
[data-sw-theme="dark"] .sw-asm-blocker.err,
[data-sw-theme="dark"] .sw-artedit-moberr,
[data-sw-theme="dark"] .sw-sync-b-cancel{
  background:rgba(239,68,68,.14);
  border-color:rgba(239,68,68,.30);
  color:#fca5a5;
}
[data-sw-theme="dark"] .sw-sync-banner.ok,
[data-sw-theme="dark"] .sw-sync-uptodate{
  background:rgba(16,185,129,.12);
  border-color:rgba(16,185,129,.28);
  color:#34d399;
}
[data-sw-theme="dark"] .sw-alert-info,
[data-sw-theme="dark"] .sw-freezebar,
[data-sw-theme="dark"] .sw-depsbar,
[data-sw-theme="dark"] .sw-inline-bar,
[data-sw-theme="dark"] .sw-sync-b-add{
  background:rgba(59,130,246,.10);
  border-color:rgba(59,130,246,.28);
  color:#bfdbfe;
}
[data-sw-theme="dark"] .sw-depsbar-main{color:#e4e4e7}
[data-sw-theme="dark"] .sw-freezebar .sw-mini,
[data-sw-theme="dark"] .sw-depsbar-btn,
[data-sw-theme="dark"] .sw-asm-blocker-chip{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-freezebar .sw-mini:hover,
[data-sw-theme="dark"] .sw-depsbar-btn:hover{background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-twb-warnbar-b{background:#1b1b1e;color:#fde68a}

/* ---- 5. 悬浮编辑器工具栏、下拉菜单与表格编辑器 ---- */
[data-sw-theme="dark"] .sw-flt-bar,
[data-sw-theme="dark"] .sw-flt-dropmenu,
[data-sw-theme="dark"] .sw-flt-color-pop,
[data-sw-theme="dark"] .sw-be-ctx,
[data-sw-theme="dark"] .sw-ap-ctx,
[data-sw-theme="dark"] .sw-edbar,
[data-sw-theme="dark"] .sw-ed-ribbon,
[data-sw-theme="dark"] .sw-ap-ribbon,
[data-sw-theme="dark"] .sw-be-acts{
  background:#1b1b1e;
  border-color:#35353c;
  color:#ececf1;
}
[data-sw-theme="dark"] .sw-ap-ribbon-acts{border-left-color:#35353c}
[data-sw-theme="dark"] .sw-ed-ribbon.is-bottom,
[data-sw-theme="dark"] .sw-ap-ribbon.is-bottom,
[data-sw-theme="dark"] .sw-covlib-ribbon.is-bottom{border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-ed-ribbon.is-float,
[data-sw-theme="dark"] .sw-ap-ribbon.is-float{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-float-fmt-card{background:rgba(27,27,30,.97);border-color:#3b3b44;color:#ececf1;box-shadow:0 14px 36px rgba(0,0,0,.58)}
[data-sw-theme="dark"] .sw-float-fmt-card.is-dragging{border-color:#60a5fa;box-shadow:0 18px 44px rgba(0,0,0,.72)}
[data-sw-theme="dark"] .sw-float-fmt-card .sw-ribbon-bar.is-placeholder .sw-ribbon-hint,
[data-sw-theme="dark"] .sw-float-idle-pill{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ribbon-drag{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ribbon-drag:hover{background:#2c2c31;color:#f4f4f6}
[data-sw-theme="dark"] .sw-ribbon-drag.is-dragging{background:rgba(37,99,235,.28);color:#bfdbfe}
[data-sw-theme="dark"] .sw-ribbon-follow-hint{color:#9a9aa3}
[data-sw-theme="dark"] .sw-be-btn.is-painter,
[data-sw-theme="dark"] .sw-flt-btn.is-painter,
[data-sw-theme="dark"] .sw-cov-edbtn.is-painter{background:rgba(37,99,235,.26);border-color:rgba(96,165,250,.58);color:#bfdbfe;box-shadow:0 0 0 1px rgba(96,165,250,.22)}
[data-sw-theme="dark"] .sw-be-btn.is-painter.is-locked,
[data-sw-theme="dark"] .sw-flt-btn.is-painter.is-locked,
[data-sw-theme="dark"] .sw-cov-edbtn.is-painter.is-locked{background:#2563eb;border-color:#60a5fa;color:#ffffff}
[data-sw-theme="dark"] .sw-ap-errbar{background:#2d1619;border-bottom-color:#7f1d1d;color:#fecaca}
[data-sw-theme="dark"] .sw-ap-errbar-del{background:rgba(220,38,38,.18);border-color:rgba(248,113,113,.45);color:#fecaca}
[data-sw-theme="dark"] .sw-ap-errbar-del:hover:not(:disabled){background:rgba(220,38,38,.32);border-color:rgba(248,113,113,.7);color:#ffffff}
[data-sw-theme="dark"] .sw-ap-errbar-close{color:#fca5a5}
[data-sw-theme="dark"] .sw-ap-errbar-close:hover{background:rgba(220,38,38,.28);color:#ffffff}
[data-sw-theme="dark"] .sw-flt-dropmenu[style*="background"]{background:#1b1b1e !important}
[data-sw-theme="dark"] .sw-flt-dropmenu.sw-tb-selmenu{background:#1b1b1e;border-color:#35353c;box-shadow:0 14px 36px rgba(0,0,0,.62),0 2px 8px rgba(0,0,0,.36)}
[data-sw-theme="dark"] .sw-flt-color-custom-row,
[data-sw-theme="dark"] .sw-flt-color-ft,
[data-sw-theme="dark"] .sw-flt-recent-sec{border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-flt-color-custom,
[data-sw-theme="dark"] .sw-svg-color-sec,
[data-sw-theme="dark"] .sw-flt-recent-lbl,
[data-sw-theme="dark"] .sw-flt-recent-clr{color:#9a9aa3}
[data-sw-theme="dark"] .sw-flt-recent-clr:hover{color:#ececf1}
[data-sw-theme="dark"] .sw-flt-color-custom input[type="color"],
[data-sw-theme="dark"] .sw-flt-color-native{border-color:#35353c;background:#141416}
[data-sw-theme="dark"] .sw-flt-color-input{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-flt-color-input:focus{background:#141416;border-color:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,.22)}
[data-sw-theme="dark"] .sw-flt-color-input.is-invalid{border-color:#ef4444;background:rgba(239,68,68,.12);color:#fca5a5}
[data-sw-theme="dark"] .sw-flt-color-bar.is-default{background:#e4e4e7}
[data-sw-theme="dark"] .sw-flt-colorbtn.on .sw-flt-color-bar.is-default{background:#93c5fd}
[data-sw-theme="dark"] .sw-flt-color-bar:not(.is-default){box-shadow:0 0 0 1px rgba(255,255,255,.22)}
[data-sw-theme="dark"] .sw-flt-color-bar.is-dark-tone{box-shadow:0 0 0 1px rgba(255,255,255,.68)}
[data-sw-theme="dark"] .sw-flt-swatch{border-color:rgba(255,255,255,.22)}
[data-sw-theme="dark"] .sw-flt-swatch.is-dark-tone{border-color:rgba(255,255,255,.52)}
[data-sw-theme="dark"] .sw-flt-swatch.on{outline-color:#60a5fa}
[data-sw-theme="dark"] .sw-flt-color-apply{background:#2563eb;border-color:#2563eb;color:#ffffff}
[data-sw-theme="dark"] .sw-flt-color-apply:hover:not(:disabled){background:#3b82f6;border-color:#3b82f6;color:#ffffff}
[data-sw-theme="dark"] .sw-flt-sep,
[data-sw-theme="dark"] .sw-flt-drop-sep,
[data-sw-theme="dark"] .sw-ribbon-div,
[data-sw-theme="dark"] .sw-be-sep,
[data-sw-theme="dark"] .sw-cov-edsep{background:#2a2a2f}
[data-sw-theme="dark"] .sw-flt-btn,
[data-sw-theme="dark"] .sw-tb-selopt,
[data-sw-theme="dark"] .sw-be-btn,
[data-sw-theme="dark"] .sw-cov-edbtn,
[data-sw-theme="dark"] .sw-be-ctx-item,
[data-sw-theme="dark"] .sw-ap-ctx-item{color:#e4e4e7}
[data-sw-theme="dark"] .sw-flt-btn:hover:not(:disabled),
[data-sw-theme="dark"] .sw-tb-selopt:hover:not(:disabled),
[data-sw-theme="dark"] .sw-be-btn:hover:not(:disabled),
[data-sw-theme="dark"] .sw-cov-edbtn:hover:not(:disabled),
[data-sw-theme="dark"] .sw-edbar-btn:hover,
[data-sw-theme="dark"] .sw-be-ctx-item:hover,
[data-sw-theme="dark"] .sw-ap-ctx-item:hover{background:#27272c;border-color:#35353c;color:#ffffff}
[data-sw-theme="dark"] .sw-flt-btn.on,
[data-sw-theme="dark"] .sw-flt-btn.pri,
[data-sw-theme="dark"] .sw-tb-selbtn.on,
[data-sw-theme="dark"] .sw-tb-selbtn.sw-be-sel.on,
[data-sw-theme="dark"] .sw-fs-group .sw-tb-selbtn.sw-fs-sel.on,
[data-sw-theme="dark"] .sw-be-btn.on,
[data-sw-theme="dark"] .sw-cov-edbtn.on{background:#2c2c31;border-color:#3f3f46;color:#93c5fd}
[data-sw-theme="dark"] .sw-tb-selopt.on{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-tb-selopt.on:hover:not(:disabled){background:rgba(59,130,246,.24);color:#bfdbfe}
[data-sw-theme="dark"] .sw-tb-selopt-chk{color:#60a5fa}
[data-sw-theme="dark"] .sw-fs-group .sw-tb-selbtn.sw-fs-sel.on{border-color:transparent}
[data-sw-theme="dark"] .sw-tb-selbtn:hover:not(:disabled),
[data-sw-theme="dark"] .sw-tb-selbtn.sw-be-sel:hover:not(:disabled),
[data-sw-theme="dark"] .sw-flt-sel:hover:not(:disabled),
[data-sw-theme="dark"] .sw-flt-sel:hover,
[data-sw-theme="dark"] .sw-cov-edsel:hover:not(:disabled),
[data-sw-theme="dark"] .sw-cov-edsel:hover,
[data-sw-theme="dark"] .sw-be-sel:hover,
[data-sw-theme="dark"] .sw-tbl-align:hover,
[data-sw-theme="dark"] .sw-tbl-fx-btn:hover,
[data-sw-theme="dark"] .sw-tbl-fx-coordbtn:hover,
[data-sw-theme="dark"] .sw-tbl-fx-ac-item:hover,
[data-sw-theme="dark"] .sw-be-act:hover,
[data-sw-theme="dark"] .sw-sync-act:hover:not(:disabled),
[data-sw-theme="dark"] .sw-fdm-op:hover:not(:disabled),
[data-sw-theme="dark"] .sw-nlm-fltbtn:hover,
[data-sw-theme="dark"] .sw-nlm-tmgrbtn:hover,
[data-sw-theme="dark"] .sw-nlm-acttxt:hover:not(:disabled),
[data-sw-theme="dark"] .sw-ppt-fontctl-val:hover{background:#27272c;border-color:#3f3f46;color:#ffffff}
[data-sw-theme="dark"] .sw-fs-group .sw-tb-selbtn.sw-fs-sel:hover:not(:disabled),
[data-sw-theme="dark"] .sw-fs-sel:hover{background:#27272c;border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-tb-selbtn-caret{color:#a1a1aa}
[data-sw-theme="dark"] .sw-tb-selbtn:hover:not(:disabled) .sw-tb-selbtn-caret{color:#ffffff}
[data-sw-theme="dark"] .sw-tb-selbtn.on .sw-tb-selbtn-caret{color:#93c5fd}
[data-sw-theme="dark"] .sw-be-ctx-item.danger,
[data-sw-theme="dark"] .sw-tb-selopt.danger{color:#f87171}
[data-sw-theme="dark"] .sw-flt-btn.danger,
[data-sw-theme="dark"] .sw-be-btn.danger,
[data-sw-theme="dark"] .sw-cov-edbtn.danger{color:#f87171}
[data-sw-theme="dark"] .sw-be-ctx-item.danger:hover:not(:disabled),
[data-sw-theme="dark"] .sw-tb-selopt.danger:hover:not(:disabled){background:rgba(239,68,68,.16);border-color:rgba(248,113,113,.38);color:#fca5a5}
[data-sw-theme="dark"] .sw-be-ctx-item.on{background:#2c2c31;color:#93c5fd;font-weight:600}
[data-sw-theme="dark"] .sw-para-layout-sec{color:#a1a1aa}
[data-sw-theme="dark"] .sw-para-layout-pill{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-para-layout-pill:hover{background:#2c2c31;border-color:#4b5563;color:#ffffff}
[data-sw-theme="dark"] .sw-para-layout-pill.on{background:rgba(37,99,235,.26);border-color:rgba(96,165,250,.58);color:#bfdbfe}
[data-sw-theme="dark"] .sw-flt-btn.danger:hover:not(:disabled),
[data-sw-theme="dark"] .sw-be-btn.danger:hover:not(:disabled),
[data-sw-theme="dark"] .sw-cov-edbtn.danger:hover:not(:disabled),
[data-sw-theme="dark"] .sw-be-act.danger:hover,
[data-sw-theme="dark"] .sw-fdm-op.danger:hover:not(:disabled),
[data-sw-theme="dark"] .sw-nlm-acttxt.danger:hover:not(:disabled),
[data-sw-theme="dark"] .sw-scned-more-item.danger:hover:not(:disabled),
[data-sw-theme="dark"] .sw-btn.sw-cs-delbtn:hover:not(:disabled){background:rgba(220,38,38,.22);border-color:rgba(248,113,113,.48);color:#fecaca}
[data-sw-theme="dark"] .sw-be-btn.pri,
[data-sw-theme="dark"] .sw-ap-node-bar .sw-mini.pri{background:rgba(37,99,235,.24);border-color:rgba(96,165,250,.52);color:#bfdbfe;font-weight:600}
[data-sw-theme="dark"] .sw-be-btn.pri:hover:not(:disabled),
[data-sw-theme="dark"] .sw-ap-node-bar .sw-mini.pri:hover:not(:disabled){background:rgba(37,99,235,.38);border-color:rgba(147,197,253,.72);color:#ffffff}
[data-sw-theme="dark"] .sw-ribbon-bar.is-placeholder .sw-be-btn.pri:disabled{background:#232733;border-color:#364156;color:#93c5fd;opacity:.82}
[data-sw-theme="dark"] .sw-ribbon-bar.is-placeholder .sw-tb-selbtn.sw-be-sel:disabled{background:#18181b;border-color:#2c2c32}
[data-sw-theme="dark"] .sw-tb-selbtn,
[data-sw-theme="dark"] .sw-flt-sel,
[data-sw-theme="dark"] .sw-fs-group,
[data-sw-theme="dark"] .sw-flt-num,
[data-sw-theme="dark"] .sw-cov-edsel,
[data-sw-theme="dark"] .sw-cov-ednum,
[data-sw-theme="dark"] .sw-drop-search-wrap,
[data-sw-theme="dark"] .sw-drop-search{
  background:#141416;
  border-color:#35353c;
  color:#ececf1;
}
[data-sw-theme="dark"] .sw-fs-step{color:#e4e4e7}
[data-sw-theme="dark"] .sw-fs-step:hover:not(:disabled){background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-fs-step-dec,
[data-sw-theme="dark"] .sw-fs-step-inc{border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-drop-grp-hd{background:#212125;color:#d4d4d8}
[data-sw-theme="dark"] .sw-drop-grp-hd:hover{background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-edseg{background:#141416;border:1px solid #2a2a2f}
[data-sw-theme="dark"] .sw-edseg-b{color:#9a9aa3}
[data-sw-theme="dark"] .sw-edseg-b:hover:not(.on){background:rgba(255,255,255,.06);color:#ffffff}
[data-sw-theme="dark"] .sw-edfind,
[data-sw-theme="dark"] .sw-be-dock,
[data-sw-theme="dark"] .sw-be-dock-body,
[data-sw-theme="dark"] .sw-be-docked,
[data-sw-theme="dark"] .sw-be-empty{background:#212125;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-be-code-ta{background:#141416;color:#e4e4e7;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-be-pagegap-pill{background:#1e1e22;border-color:#35353c;color:#d4d4d8;box-shadow:0 2px 8px rgba(0,0,0,.45)}
[data-sw-theme="dark"] .sw-be-pagegap.is-section .sw-be-pagegap-pill,
[data-sw-theme="dark"] .sw-be-pagegap.is-auto-rule .sw-be-pagegap-pill{background:#1b2434;border-color:rgba(96,165,250,.45);color:#93c5fd}
[data-sw-theme="dark"] .sw-be-pagegap-pill .sw-be-btn{color:#e4e4e7}
[data-sw-theme="dark"] .sw-be-pagegap-pill .sw-be-btn:hover:not(:disabled){background:rgba(255,255,255,.10);border-color:rgba(255,255,255,.18);color:#ffffff}
[data-sw-theme="dark"] .sw-be-pagegap-pill .sw-be-btn.danger{color:#fca5a5}
[data-sw-theme="dark"] .sw-be-pagegap-pill .sw-be-btn.danger:hover:not(:disabled){background:rgba(239,68,68,.24);border-color:rgba(248,113,113,.52);color:#fee2e2}
[data-sw-theme="dark"] .sw-be-divider{color:#a1a1aa}
[data-sw-theme="dark"] .sw-be-divider-line{border-top-color:#3f3f46}
[data-sw-theme="dark"] .sw-be-divider.is-section .sw-be-divider-line{border-top-color:rgba(96,165,250,.48)}
[data-sw-theme="dark"] .sw-be-divider-pill{background:#1e1e22;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-be-divider.is-section .sw-be-divider-pill{background:#1b2434;border-color:rgba(96,165,250,.45);color:#93c5fd}

/* 表格编辑器 & 公式栏 */
[data-sw-theme="dark"] .sw-tbl-box,
[data-sw-theme="dark"] .sw-tbl-body,
[data-sw-theme="dark"] .sw-tbl-scroll,
[data-sw-theme="dark"] .sw-tbl-xlsx-box,
[data-sw-theme="dark"] .sw-tbl-fx-ac,
[data-sw-theme="dark"] .sw-be-tbl-sticky{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-tbl-hd,
[data-sw-theme="dark"] .sw-tbl-tools,
[data-sw-theme="dark"] .sw-tbl-bar,
[data-sw-theme="dark"] .sw-tbl-ft,
[data-sw-theme="dark"] .sw-tbl-fxbar,
[data-sw-theme="dark"] .sw-tbl-xlsx-hd,
[data-sw-theme="dark"] .sw-tbl-xlsx-ft,
[data-sw-theme="dark"] .sw-tbl-statsbar{background:#212125;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-tbl-grid th,
[data-sw-theme="dark"] .sw-tbl-grid td{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-tbl-idx,
[data-sw-theme="dark"] .sw-tbl-hcell,
[data-sw-theme="dark"] .sw-tbl-coord-hd th,
[data-sw-theme="dark"] .sw-tbl-coord-rn{background:#212125 !important;border-color:#2a2a2f !important;color:#d4d4d8 !important}
[data-sw-theme="dark"] .sw-tbl-coord-corner::after{border-color:transparent transparent #71717a transparent}
[data-sw-theme="dark"] .sw-tbl-coord-corner:hover,
[data-sw-theme="dark"] .sw-tbl-coord-th:hover,
[data-sw-theme="dark"] .sw-tbl-coord-rn:hover{background:#2c2c31 !important;color:#ffffff !important}
[data-sw-theme="dark"] .sw-tbl-coord-corner:hover::after{border-color:transparent transparent #a1a1aa transparent}
[data-sw-theme="dark"] .sw-tbl-coord-corner.act,
[data-sw-theme="dark"] .sw-tbl-coord-th.act,
[data-sw-theme="dark"] .sw-tbl-coord-rn.act{background:rgba(59,130,246,.24) !important;color:#93c5fd !important}
[data-sw-theme="dark"] .sw-tbl-coord-corner.act::after{border-color:transparent transparent #60a5fa transparent}
[data-sw-theme="dark"] .sw-tbl-fx-coord,
[data-sw-theme="dark"] .sw-tbl-fx-input,
[data-sw-theme="dark"] .sw-tbl-fx-btn,
[data-sw-theme="dark"] .sw-tbl-align,
[data-sw-theme="dark"] .sw-be-altin{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-tbl-fx-input.is-formula{color:#5eead4}
[data-sw-theme="dark"] .sw-tbl-fx-icon{color:#a1a1aa}
[data-sw-theme="dark"] .sw-tbl-fx-coordbtn{background:#141416;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-tbl-fx-coordbtn:hover{background:#2c2c31;border-color:#4b4b55;color:#ffffff}
[data-sw-theme="dark"] .sw-tbl-fx-coordbtn.on,
[data-sw-theme="dark"] .sw-tbl-fx-btn.on{background:rgba(37,99,235,.26);border-color:rgba(96,165,250,.58);color:#bfdbfe}
[data-sw-theme="dark"] .sw-tbl-fx-res{background:rgba(22,163,74,.18);border-color:rgba(74,222,128,.36);color:#86efac}
[data-sw-theme="dark"] .sw-tbl-fx-res.err{background:rgba(220,38,38,.20);border-color:rgba(248,113,113,.44);color:#fca5a5}
[data-sw-theme="dark"] .sw-be:not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-utbl-grid th:not(.sw-tbl-coord-th):not(.sw-tbl-coord-corner):not(.sw-tbl-coord-rn):not([style*="background-color"]),
[data-sw-theme="dark"] .sw-be:not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-utbl-grid td:not(.sw-tbl-coord-rn):not([style*="background-color"]),
[data-sw-theme="dark"] .sw-utbl-modal-inner:not(.sw-a4-paper *) .sw-utbl-grid th:not(.sw-tbl-coord-th):not(.sw-tbl-coord-corner):not(.sw-tbl-coord-rn):not([style*="background-color"]),
[data-sw-theme="dark"] .sw-utbl-modal-inner:not(.sw-a4-paper *) .sw-utbl-grid td:not(.sw-tbl-coord-rn):not([style*="background-color"]){background:#1b1b1e;color:#ececf1;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-tbl-xlsx-item:hover{background:#27272c}

/* SVG 编辑器外框（保留内部画板白底以看清深色线条） */
[data-sw-theme="dark"] .sw-svge-bar,
[data-sw-theme="dark"] .sw-svge-ctx,
[data-sw-theme="dark"] .sw-svge-hint,
[data-sw-theme="dark"] .sw-svge-txtcard{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-svge-placebar{background:rgba(59,130,246,.14);border-color:#3b82f6;color:#bfdbfe}
[data-sw-theme="dark"] .sw-svge-stage{background:repeating-conic-gradient(#1b1b1e 0% 25%,#141416 0% 50%) 50%/20px 20px !important}

/* ---- 6. 工作台助手浮窗（IM）与悬浮胶囊 ---- */
[data-sw-theme="dark"] .sw-im-modal,
[data-sw-theme="dark"] .sw-im-main{background:var(--sw-pane-main);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-im-side{background:var(--sw-pane-side);border-right-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-im-search,
[data-sw-theme="dark"] .sw-im-newbtn,
[data-sw-theme="dark"] .sw-im-empty-btn,
[data-sw-theme="dark"] .sw-im-hd-edit,
[data-sw-theme="dark"] .sw-im-delconf-cancel,
[data-sw-theme="dark"] .sw-im-savepop select{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-im-newbtn:hover,
[data-sw-theme="dark"] .sw-im-empty-btn:hover,
[data-sw-theme="dark"] .sw-im-delconf-cancel:hover:not(:disabled){background:#2c2c31;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-im-seg,
[data-sw-theme="dark"] .sw-im-mode-sw{background:#141416}
[data-sw-theme="dark"] .sw-im-ctxwrap{border-bottom-color:var(--sw-hairline);background:transparent}
[data-sw-theme="dark"] .sw-im-ctxbar{background:transparent;color:#e8e8ed}
[data-sw-theme="dark"] .sw-im-ctxbar.is-home .sw-im-ctxbar-dot{background:#60a5fa}
[data-sw-theme="dark"] .sw-im-ctxbar.is-proj .sw-im-ctxbar-dot{background:#34d399}
[data-sw-theme="dark"] .sw-im-ctxbar.is-switchable:hover,[data-sw-theme="dark"] .sw-im-ctxbar.is-switchable.is-open{background:#242429;color:#ffffff}
[data-sw-theme="dark"] .sw-im-ctxbar-caret{background:transparent;color:#9e9ea8}
[data-sw-theme="dark"] .sw-im-ctxbar.is-switchable:hover .sw-im-ctxbar-caret,[data-sw-theme="dark"] .sw-im-ctxbar.is-open .sw-im-ctxbar-caret{background:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-im-side-undock{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-side-undock:hover{background:#2c2c31;border-color:#4b4b55;color:#ffffff}
[data-sw-theme="dark"] .sw-im-ctxmenu{background:#1c1c20;border-color:#34343c;box-shadow:0 14px 32px rgba(0,0,0,.55)}
[data-sw-theme="dark"] .sw-im-ctxsearch-wrap{border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-im-ctxsearch{background:#141416;border-color:#34343c;color:#f4f4f6}
[data-sw-theme="dark"] .sw-im-ctxsearch:focus{border-color:#60a5fa;background:#111113}
[data-sw-theme="dark"] .sw-im-ctxsep,[data-sw-theme="dark"] .sw-im-ctxempty{color:#71717a}
[data-sw-theme="dark"] .sw-im-ctxopt{color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-ctxopt:hover{background:#27272e;color:#ffffff}
[data-sw-theme="dark"] .sw-im-ctxopt.on{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-im-ctxopt.is-home .sw-im-ctxopt-dot{background:#60a5fa}
[data-sw-theme="dark"] .sw-im-ctxopt.is-proj .sw-im-ctxopt-dot{background:#34d399}
[data-sw-theme="dark"] .sw-im-ctxopt-chk{color:#60a5fa}
[data-sw-theme="dark"] .sw-im-kindtag{background:#2c2c31;color:#a1a1aa}
[data-sw-theme="dark"] .sw-im-seg button,
[data-sw-theme="dark"] .sw-im-mode-sw button{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-seg button:hover:not(.on),
[data-sw-theme="dark"] .sw-im-mode-sw button:hover:not(.on){color:#f4f4f6}
[data-sw-theme="dark"] .sw-im-seg-cnt{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-seg-cnt.is-alert{color:#f87171}
[data-sw-theme="dark"] .sw-im-item:hover{background:rgba(255,255,255,.04)}
[data-sw-theme="dark"] .sw-im-item.on{background:rgba(255,255,255,.065);border-color:transparent;box-shadow:none}
[data-sw-theme="dark"] .sw-im-item-t,
[data-sw-theme="dark"] .sw-im-hd-t{color:#ececf1}
[data-sw-theme="dark"] .sw-im-item-time,
[data-sw-theme="dark"] .sw-im-item-sub,
[data-sw-theme="dark"] .sw-im-empty,
[data-sw-theme="dark"] .sw-im-stream-empty,
[data-sw-theme="dark"] .sw-im-hd-st,
[data-sw-theme="dark"] .sw-im-ai-acts,
[data-sw-theme="dark"] .sw-im-ai-act,
[data-sw-theme="dark"] .sw-im-ai-proc,
[data-sw-theme="dark"] .sw-im-ai-model,
[data-sw-theme="dark"] .sw-im-thinking,
[data-sw-theme="dark"] .sw-im-metrics,
[data-sw-theme="dark"] .sw-im-metric-btn,
[data-sw-theme="dark"] .sw-nrow-phase{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-metric-tok:hover{color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-item-sub.is-alert,
[data-sw-theme="dark"] .sw-im-hd-st.is-alert,
[data-sw-theme="dark"] .sw-im-diag-tag{color:#f87171}
[data-sw-theme="dark"] .sw-im-hd-st.is-warn{color:#fbbf24}
[data-sw-theme="dark"] .sw-im-hd-st.is-btn{background:rgba(239,68,68,.14);border-color:rgba(248,113,113,.35);color:#fca5a5}
[data-sw-theme="dark"] .sw-im-hd-st.is-btn:hover{background:rgba(239,68,68,.24);border-color:rgba(248,113,113,.50)}
[data-sw-theme="dark"] .sw-im-hd-st.is-btn.is-warn{background:rgba(245,158,11,.14);border-color:rgba(251,191,36,.35);color:#fde68a}
[data-sw-theme="dark"] .sw-im-hd-st.is-btn.is-warn:hover{background:rgba(245,158,11,.24);border-color:rgba(251,191,36,.50)}
[data-sw-theme="dark"] .sw-im-item-del{background:rgba(27,27,30,.92);color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-item-del:hover{background:rgba(239,68,68,.20);color:#fca5a5}
[data-sw-theme="dark"] .sw-im-item.is-confirm-del,
[data-sw-theme="dark"] .sw-im-item.is-confirm-del:hover{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.32)}
[data-sw-theme="dark"] .sw-im-delconf-txt{color:#fecaca}
[data-sw-theme="dark"] .sw-im-hd{background:var(--sw-pane-main);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-im-hd-sep{background:#2a2a2f}
[data-sw-theme="dark"] .sw-im-back,
[data-sw-theme="dark"] .sw-im-hd-renbtn,
[data-sw-theme="dark"] .sw-im-hd-link,
[data-sw-theme="dark"] .sw-im-winctl{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-back:hover,
[data-sw-theme="dark"] .sw-im-hd-renbtn:hover,
[data-sw-theme="dark"] .sw-im-hd-link:hover,
[data-sw-theme="dark"] .sw-im-winctl:hover,
[data-sw-theme="dark"] .sw-im-metric-btn:hover,
[data-sw-theme="dark"] .sw-im-ai-act:hover{background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-im-hd-link.is-active,
[data-sw-theme="dark"] .sw-im-winctl-pin.is-on{background:#2c2c31;color:#93c5fd}
[data-sw-theme="dark"] .sw-im-hd-link.is-active:hover,
[data-sw-theme="dark"] .sw-im-winctl-pin.is-on:hover{background:#34343c;color:#bfdbfe}
[data-sw-theme="dark"] .sw-im-earlier-btn,
[data-sw-theme="dark"] .sw-im-earlier-all{background:#212126;border-color:#35353e;color:#d4d4dc}
[data-sw-theme="dark"] .sw-im-earlier-btn:hover,
[data-sw-theme="dark"] .sw-im-earlier-all:hover{background:#2c2c33;border-color:#4b5563;color:#ffffff}
[data-sw-theme="dark"] .sw-im-row-follow:hover:not(:disabled),
[data-sw-theme="dark"] .sw-im-expired-toggle:hover{background:#2c2c33;border-color:#45454f;color:#ffffff}
[data-sw-theme="dark"] .sw-im-alert-btn.is-danger:hover{background:rgba(220,38,38,.28);border-color:rgba(248,113,113,.55);color:#fecaca}
[data-sw-theme="dark"] .sw-im-hd-copy.is-copied{background:rgba(34,197,94,.16);color:#86efac}
[data-sw-theme="dark"] .sw-im-hd-copy.is-copied:hover{background:rgba(34,197,94,.24);color:#bbf7d0}
[data-sw-theme="dark"] .sw-im-winctl-close:hover{background:rgba(239,68,68,.24);color:#fca5a5}
[data-sw-theme="dark"] .sw-im-starter{background:#212125;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-starter:hover:not(:disabled){background:#2c2c31;border-color:#35353c;color:#ffffff}
[data-sw-theme="dark"] .sw-im-ububble{background:rgba(255,255,255,.065);border:none;color:#f4f4f6}
[data-sw-theme="dark"] .sw-im-ufile{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-im-ufile:hover:not(.is-missing){background:#212125;border-color:#35353c}
[data-sw-theme="dark"] .sw-im-ufile.is-missing{background:#141416;border-color:#2a2a2f;color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-ufile-name{color:#f4f4f6}
[data-sw-theme="dark"] .sw-im-ufile-meta{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-ufile-loc{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-ufile-loc:hover{background:#2a2a2f;color:#ffffff}
[data-sw-theme="dark"] .sw-im-fbadge{background:#212125;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-fbadge.is-blue{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.30);color:#93c5fd}
[data-sw-theme="dark"] .sw-im-fbadge.is-green{background:rgba(34,197,94,.14);border-color:rgba(34,197,94,.28);color:#86efac}
[data-sw-theme="dark"] .sw-im-fbadge.is-red{background:rgba(239,68,68,.15);border-color:rgba(239,68,68,.30);color:#fca5a5}
[data-sw-theme="dark"] .sw-im-fbadge.is-cyan{background:rgba(34,211,238,.14);border-color:rgba(34,211,238,.28);color:#67e8f9}
[data-sw-theme="dark"] .sw-im-fbadge.is-neutral{background:#212125;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-aibody,
[data-sw-theme="dark"] .sw-im-aibody .sw-md,
[data-sw-theme="dark"] .sw-im-aibody .sw-md-h{color:#ececf1}
[data-sw-theme="dark"] .sw-im-aibody .sw-md-code{background:#141416;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-aibody .sw-md code{background:#27272c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-aibody .sw-md .sw-md-code code,[data-sw-theme="dark"] .sw-im-aibody .sw-md pre code{padding:0;background:transparent;color:inherit}
[data-sw-theme="dark"] .sw-im-alertbar,
[data-sw-theme="dark"] .sw-im-savepop{background:#212125;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-proc{background:rgba(255,255,255,.035);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-alertbar.is-crit{background:rgba(239,68,68,.12);border-color:rgba(239,68,68,.30)}
[data-sw-theme="dark"] .sw-im-alertbar.is-warn{background:rgba(245,158,11,.10);border-color:rgba(245,158,11,.28)}
[data-sw-theme="dark"] .sw-im-alert-sum{color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-alertbar.is-crit .sw-im-alert-sum{color:#fecaca}
[data-sw-theme="dark"] .sw-im-alertbar.is-warn .sw-im-alert-sum{color:#fde68a}
[data-sw-theme="dark"] .sw-im-alert-btn{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-alert-btn:hover{background:rgba(255,255,255,.08);color:#ffffff}
[data-sw-theme="dark"] .sw-im-alert-body{background:#141416;border-top-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-proc-body{background:transparent;border-top-color:var(--sw-hairline);color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-proc-hd{color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-proc-hd:hover{background:rgba(255,255,255,.04);color:#ffffff}
[data-sw-theme="dark"] .sw-im-proc-tool{background:rgba(255,255,255,.05);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-proc-tool.is-err{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.30);color:#fca5a5}
[data-sw-theme="dark"] .sw-im-proc-txt,
[data-sw-theme="dark"] .sw-im-proc-brief{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-think{background:#1b1b1e;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-im-think-sum{color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-think-sum:hover{background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-im-think-body{background:#141416;border-top-color:#2a2a2f;color:#c4c4cc}
[data-sw-theme="dark"] .sw-im-proc-tool.is-clickable:hover{background:#27272c;border-color:#3a3a42;color:#ffffff}
[data-sw-theme="dark"] .sw-im-proc-tool.is-clickable.is-err:hover{background:rgba(239,68,68,.22);border-color:rgba(239,68,68,.45);color:#fecaca}
[data-sw-theme="dark"] .sw-im-tool-pill-dur,
[data-sw-theme="dark"] .sw-im-tool-caret,
[data-sw-theme="dark"] .sw-im-tool-dur,
[data-sw-theme="dark"] .sw-im-tool-lbl{color:#a1a1aa}
[data-sw-theme="dark"] .sw-im-tool-card{background:#1b1b1e;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-im-tool-name{background:#27272c;color:#f4f4f5}
[data-sw-theme="dark"] .sw-im-tool-stat.is-ok{background:rgba(16,185,129,.16);color:#6ee7b7}
[data-sw-theme="dark"] .sw-im-tool-stat.is-err{background:rgba(239,68,68,.18);color:#fca5a5}
[data-sw-theme="dark"] .sw-im-tool-code{background:#111114;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-arg-list,
[data-sw-theme="dark"] .sw-im-tool-preview,
[data-sw-theme="dark"] .sw-im-tool-modal-body{background:#111114;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-im-arg-list.is-modal{border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-im-arg-k{color:#a1a1aa}
[data-sw-theme="dark"] .sw-im-arg-v,
[data-sw-theme="dark"] .sw-im-tool-preview-txt,
[data-sw-theme="dark"] .sw-im-tool-modal-pre{color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-arg-v.is-multi{background:#18181b;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-im-arg-raw-sum{color:#60a5fa}
[data-sw-theme="dark"] .sw-im-arg-raw-sum:hover{color:#93c5fd}
[data-sw-theme="dark"] .sw-im-tool-more{background:rgba(59,130,246,.16);border-color:rgba(96,165,250,.38);color:#93c5fd}
[data-sw-theme="dark"] .sw-im-tool-more:hover{background:rgba(59,130,246,.26);border-color:#60a5fa;color:#dbeafe}
[data-sw-theme="dark"] .sw-im-tool-modal-pill{background:#27272c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-tool-modal-args{background:#1b1b1e;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-im-tool-modal-args-sum{color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-tool-modal-args-sum:hover{background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-im-tool-modal-state{color:#a1a1aa}
[data-sw-theme="dark"] .sw-im-tool-modal-err{background:rgba(220,38,38,.14);border-bottom-color:rgba(248,113,113,.35);color:#fca5a5}
[data-sw-theme="dark"] .sw-im-err{background:rgba(239,68,68,.13);border-color:rgba(248,113,113,.32);color:#fecaca}
[data-sw-theme="dark"] .sw-im-err-badge{background:#ef4444;color:#ffffff}
[data-sw-theme="dark"] .sw-im-err-title{color:#fecaca}
[data-sw-theme="dark"] .sw-im-err-advice{color:#fca5a5}
[data-sw-theme="dark"] .sw-im-err-act{background:rgba(239,68,68,.18);border-color:rgba(248,113,113,.45);color:#fecaca}
[data-sw-theme="dark"] .sw-im-err-act:hover{background:rgba(239,68,68,.30);border-color:#f87171;color:#ffffff}
[data-sw-theme="dark"] .sw-im-err-detail,
[data-sw-theme="dark"] .sw-im-err-detail-sum{color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-err-detail-sum:hover{color:#f4f4f5}
[data-sw-theme="dark"] .sw-im-err-detail-pre{background:rgba(0,0,0,.32);border-color:rgba(248,113,113,.26);color:#fecaca}
[data-sw-theme="dark"] .sw-im-comp{background:#141416;border-color:var(--sw-hairline);box-shadow:none}
[data-sw-theme="dark"] .sw-im-comp:focus-within{border-color:rgba(96,165,250,.48);box-shadow:0 3px 16px rgba(0,0,0,.42)}
[data-sw-theme="dark"] .sw-im-comp.is-dragover{background:rgba(59,130,246,.12);border-color:#3b82f6}
[data-sw-theme="dark"] .sw-im-pill{background:#212125;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-pill:hover{background:#2a2a2f;border-color:#3a3a42}
[data-sw-theme="dark"] .sw-im-pill-x{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-pill-x:hover{color:#fca5a5;background:rgba(239,68,68,.18)}
[data-sw-theme="dark"] .sw-im-ta{color:#ececf1}
[data-sw-theme="dark"] .sw-im-plus,
[data-sw-theme="dark"] .sw-im-attach{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-plus:hover,
[data-sw-theme="dark"] .sw-im-attach:hover:not(:disabled){background:#2c2c31;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-im-send:disabled{background:#27272c;color:#63636c}
[data-sw-theme="dark"] .sw-im-portal,
[data-sw-theme="dark"] .sw-im-libpop{background:#1b1b1e;border-color:#35353c;color:#ececf1;box-shadow:0 14px 36px rgba(0,0,0,.65)}
[data-sw-theme="dark"] .sw-im-portal-item,
[data-sw-theme="dark"] .sw-im-libpop-hd,
[data-sw-theme="dark"] .sw-im-libpop-row{color:#e4e4e7;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-im-portal-item:hover,
[data-sw-theme="dark"] .sw-im-libpop-row:hover,
[data-sw-theme="dark"] .sw-im-hd-x:hover{background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-im-libpop-srch{border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-im-libpop-srch input{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-mep-trigger.is-borderless{color:#9a9aa3}
[data-sw-theme="dark"] .sw-mep-trigger.is-borderless:hover:not(:disabled),
[data-sw-theme="dark"] .sw-mep-trigger.is-borderless.is-open{background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-im-ctx-btn{border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-ctx-btn:hover{background:#27272c;border-color:#46464f;color:#93c5fd}
[data-sw-theme="dark"] .sw-im-uiact{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-uiact:hover{background:#2c2c31;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-im-uiact.is-pri{background:#2563eb;border-color:#2563eb;color:#fff}
[data-sw-theme="dark"] .sw-im-uiact.is-pri:hover{background:#3b82f6;border-color:#3b82f6}
[data-sw-theme="dark"] .sw-im-uiact.is-soft-pri{background:rgba(37,99,235,.16);border-color:rgba(96,165,250,.38);color:#93c5fd}
[data-sw-theme="dark"] .sw-im-uiact.is-soft-pri:hover{background:rgba(37,99,235,.28);border-color:#60a5fa;color:#dbeafe}
[data-sw-theme="dark"] .sw-im-uiact.is-cancel{color:#a1a1aa}
[data-sw-theme="dark"] .sw-im-uiact.is-cancel:hover{background:rgba(239,68,68,.18);border-color:rgba(239,68,68,.38);color:#fca5a5}
[data-sw-theme="dark"] .sw-im-confirm-badge.is-confirmed{background:rgba(16,185,129,.16);border:1px solid rgba(16,185,129,.35);color:#6ee7b7}
[data-sw-theme="dark"] .sw-im-confirm-badge.is-cancelled,[data-sw-theme="dark"] .sw-im-confirm-badge.is-superseded,[data-sw-theme="dark"] .sw-im-confirm-badge.is-expired{background:#232327;border:1px solid #35353c;color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-confirm-donewrap{background:rgba(255,255,255,.03);border-color:transparent}
[data-sw-theme="dark"] .sw-im-confirm-donewrap.is-open>.sw-im-confirm-donebar{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-im-confirm-donebar{background:rgba(255,255,255,.04);border-color:transparent}
[data-sw-theme="dark"] .sw-im-confirm-donebar.is-confirmed{background:rgba(255,255,255,.038);border-color:transparent}
[data-sw-theme="dark"] .sw-im-confirm-donebar.is-clickable:hover{background:rgba(255,255,255,.065)}
[data-sw-theme="dark"] .sw-im-confirm-donebar.is-confirmed.is-clickable:hover{background:rgba(255,255,255,.065)}
[data-sw-theme="dark"] .sw-im-confirm-donebar-badge.is-confirmed{background:rgba(16,185,129,.10);color:#34d399}
[data-sw-theme="dark"] .sw-im-confirm-donebar-badge.is-cancelled,[data-sw-theme="dark"] .sw-im-confirm-donebar-badge.is-superseded,[data-sw-theme="dark"] .sw-im-confirm-donebar-badge.is-expired{background:#2a2b34;color:#a1a1aa}
[data-sw-theme="dark"] .sw-im-confirm-donebar-title{color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-confirm-donebar-toggle{background:transparent;border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-confirm-donebar-toggle:hover{background:rgba(255,255,255,.08);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-im-confirm-donewrap-list{background:transparent}
[data-sw-theme="dark"] .sw-im-row-follow{background:rgba(59,130,246,.14);border-color:transparent;color:#93c5fd}
[data-sw-theme="dark"] .sw-im-opt-next{background:rgba(255,255,255,.02);border-color:#35353c}
[data-sw-theme="dark"] .sw-im-opt-next-lbl{color:#a1a1aa}
[data-sw-theme="dark"] .sw-im-opt-btn{background:#232327;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-opt-btn:hover:not(:disabled){background:#2c2c31;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-im-sys-receipt{color:#a1a1aa}
[data-sw-theme="dark"] .sw-im-sys-receipt.is-search-active{color:#fcd34d}
[data-sw-theme="dark"] .sw-im-confirm-card{background:#1d1e24;border-color:#2e3748}
[data-sw-theme="dark"] .sw-im-confirm-card-title{color:#ececf1}
[data-sw-theme="dark"] .sw-im-confirm-card-toggle{color:#60a5fa}
[data-sw-theme="dark"] .sw-im-confirm-card-toggle:hover{background:rgba(59,130,246,.16)}
[data-sw-theme="dark"] .sw-im-confirm-card-list{background:#16161a;border-color:#2c2c34}
[data-sw-theme="dark"] .sw-im-confirm-card-item{color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-confirm-card-item+.sw-im-confirm-card-item{border-top-color:#26262e}
[data-sw-theme="dark"] .sw-im-confirm-group{background:#1b1b1f;border-color:#2e3748;box-shadow:0 1px 3px rgba(0,0,0,.35)}
[data-sw-theme="dark"] .sw-im-confirm-group-hd{background:#22232a;border-bottom-color:#2e2e36}
[data-sw-theme="dark"] .sw-im-confirm-group-title{color:#ececf1}
[data-sw-theme="dark"] .sw-im-confirm-row{border-bottom-color:#26262e}
[data-sw-theme="dark"] .sw-im-confirm-row:hover{background:#23242b}
[data-sw-theme="dark"] .sw-im-confirm-idx{background:#2a2b34;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-confirm-row-title{color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-row-toggle{background:#232327;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-row-toggle:hover{background:#2c2c31;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-im-confirm-sublist{background:#16161a;border-color:#2c2c34}
[data-sw-theme="dark"] .sw-im-confirm-donewrap>.sw-im-confirm-sublist{background:transparent}
[data-sw-theme="dark"] .sw-im-confirm-card>.sw-im-confirm-sublist{background:#1b1b1f}
[data-sw-theme="dark"] .sw-im-confirm-subrow{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-im-confirm-subrow:hover{background:#23242b}
[data-sw-theme="dark"] .sw-im-confirm-subidx{color:#a1a1aa}
[data-sw-theme="dark"] .sw-im-confirm-subtitle{color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-confirm-subsum{color:#a1a1aa}
[data-sw-theme="dark"] .sw-im-row-ok{background:rgba(37,99,235,.16);border-color:rgba(96,165,250,.38);color:#93c5fd}
[data-sw-theme="dark"] .sw-im-row-ok:hover:not(:disabled){background:rgba(37,99,235,.28);border-color:#60a5fa;color:#dbeafe}
[data-sw-theme="dark"] .sw-im-row-retry{background:rgba(239,68,68,.16);border-color:rgba(248,113,113,.42);color:#fca5a5}
[data-sw-theme="dark"] .sw-im-row-retry:hover:not(:disabled){background:rgba(239,68,68,.26);border-color:#f87171;color:#fecaca}
[data-sw-theme="dark"] .sw-im-row-feedback{background:rgba(37,99,235,.16);border-color:rgba(96,165,250,.42);color:#93c5fd}
[data-sw-theme="dark"] .sw-im-row-feedback:hover:not(:disabled){background:rgba(37,99,235,.28);border-color:#60a5fa;color:#dbeafe}
[data-sw-theme="dark"] .sw-im-confirm-group-more{background:#202128;border-top-color:#2e2e36;color:#60a5fa}
[data-sw-theme="dark"] .sw-im-confirm-group-more:hover{background:rgba(59,130,246,.16);color:#93c5fd}
[data-sw-theme="dark"] .sw-im-fab-badge{border-color:#141416}
[data-sw-theme="dark"] .sw-tab.is-approval-pulse{border-color:#f59e0b !important;background:rgba(245,158,11,.16) !important;color:#fde68a !important}
[data-sw-theme="dark"] .sw-im-imgbox-bar{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1;box-shadow:0 12px 32px rgba(0,0,0,.65)}
[data-sw-theme="dark"] .sw-im-imgbox-size{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-imgbox-btn{background:#212125;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-imgbox-btn:hover{background:#2a2a2f;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-im-imgbox-btn.is-close:hover{background:rgba(239,68,68,.22);border-color:rgba(239,68,68,.38);color:#fca5a5}
[data-sw-theme="dark"] .sw-im-imgbox-img{background:#141416;border:1px solid #2a2a2f}
[data-sw-theme="dark"] .sw-im-imgbox-err{background:#1b1b1e;border-color:#2a2a2f;color:#d4d4d8}

/* ---- 7. 配套材料、合稿弹窗与 PPT 工作台 ---- */
[data-sw-theme="dark"] .sw-asm-cfg,
[data-sw-theme="dark"] .sw-ax-cfg,
[data-sw-theme="dark"] .sw-asm-batch,
[data-sw-theme="dark"] .sw-prereq-box,
[data-sw-theme="dark"] .sw-prereq-note,
[data-sw-theme="dark"] .sw-del-confirm-list{background:#212125;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-prereq-title{color:#ececf1}
[data-sw-theme="dark"] .sw-prereq-preview{color:#a1a1aa}
[data-sw-theme="dark"] .sw-prereq-pick{background:#1b1b1e;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-prereq-pick:hover:not(:disabled){background:#222227;border-color:#3f3f46}
[data-sw-theme="dark"] .sw-prereq-pick.on{background:#26262b;border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-prereq-pick-cnt{color:#a1a1aa}
[data-sw-theme="dark"] .sw-prereq-pick.on .sw-prereq-pick-cnt{color:#93c5fd}
[data-sw-theme="dark"] .sw-asm-opt-card,
[data-sw-theme="dark"] .sw-asm-list,
[data-sw-theme="dark"] .sw-ax-list,
[data-sw-theme="dark"] .sw-deliv-drawer,
[data-sw-theme="dark"] .sw-deliv-expmenu,
[data-sw-theme="dark"] .sw-asm-head,
[data-sw-theme="dark"] .sw-batch-quick,
[data-sw-theme="dark"] .sw-batch-list,
[data-sw-theme="dark"] .sw-mob-backbar{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-asm-opt-card:hover,
[data-sw-theme="dark"] .sw-asm-row:hover,
[data-sw-theme="dark"] .sw-ax-row:hover,
[data-sw-theme="dark"] .sw-deliv-expitem:hover{background:#222227}
[data-sw-theme="dark"] .sw-asm-opt-card.checked,
[data-sw-theme="dark"] .sw-asm-row.selected,
[data-sw-theme="dark"] .sw-asm-row.hl,
[data-sw-theme="dark"] .sw-ax-row.checked{background:#26262b;border-color:#3f3f46;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-asm-row,
[data-sw-theme="dark"] .sw-ax-row{border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-asm-name,
[data-sw-theme="dark"] .sw-ax-cap,
[data-sw-theme="dark"] .sw-asm-head label,
[data-sw-theme="dark"] .sw-asm-batch-cnt,
[data-sw-theme="dark"] .sw-mob-backtitle{color:#ececf1}
[data-sw-theme="dark"] .sw-asm-filter,
[data-sw-theme="dark"] .sw-asm-tabs,
[data-sw-theme="dark"] .sw-ax-seg{background:#141416;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-asm-flt-b,
[data-sw-theme="dark"] .sw-asm-tab,
[data-sw-theme="dark"] .sw-ax-seg-b{color:#9a9aa3}
[data-sw-theme="dark"] .sw-asm-flt-b.on,
[data-sw-theme="dark"] .sw-asm-tab.on,
[data-sw-theme="dark"] .sw-ax-seg-b.on{background:#2c2c31;color:#f4f4f6}
[data-sw-theme="dark"] .sw-asm-body .sw-mini,
[data-sw-theme="dark"] .sw-deliv-drawer .sw-mini,
[data-sw-theme="dark"] .sw-mob-backbtn,
[data-sw-theme="dark"] .sw-mob-drawerbtn{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-asm-body .sw-mini:hover:not(:disabled),
[data-sw-theme="dark"] .sw-deliv-drawer .sw-mini:hover:not(:disabled),
[data-sw-theme="dark"] .sw-mob-backbtn:hover,
[data-sw-theme="dark"] .sw-mob-drawerbtn:hover{background:#2c2c31;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-asm-body .sw-mini.pri{background:#2563eb;border-color:#2563eb;color:#ffffff}
[data-sw-theme="dark"] .sw-asm-body .sw-mini.pri:hover:not(:disabled){background:#3b82f6;border-color:#3b82f6;color:#ffffff}
[data-sw-theme="dark"] .sw-asm-rename-field{background:#141416;border-color:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,.2)}
[data-sw-theme="dark"] .sw-asm-rename-field.err{border-color:#f87171;box-shadow:0 0 0 2px rgba(248,113,113,.2)}
[data-sw-theme="dark"] .sw-input.sw-asm-rename-in{background:transparent;color:#f4f4f6}
[data-sw-theme="dark"] .sw-asm-rename-ext{background:#232327;border-left-color:#35353c;color:#a1a1aa}
[data-sw-theme="dark"] .sw-asm-rename-err{color:#fca5a5}
[data-sw-theme="dark"] .sw-btn.sw-btn-ai,
[data-sw-theme="dark"] .sw-mini.sw-btn-ai{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-btn.sw-btn-ai:hover:not(:disabled),
[data-sw-theme="dark"] .sw-mini.sw-btn-ai:hover:not(:disabled){background:#2c2c31;border-color:#46464f;color:#ffffff}

/* PPT 工作台外框与控件（16:9 .sw-ppt-canvas 严格保持真画布原色） */
[data-sw-theme="dark"] .sw-ppt-shell,
[data-sw-theme="dark"] .sw-ppt-embedded{background:#141416;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-ppt-topbar,
[data-sw-theme="dark"] .sw-ppt-canvasbar,
[data-sw-theme="dark"] .sw-ppt-subbar,
[data-sw-theme="dark"] .sw-ppt-inspector,
[data-sw-theme="dark"] .sw-ppt-popover,
[data-sw-theme="dark"] .sw-ppt-nav{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-ppt-nav-hd{border-bottom-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-ppt-nav-item{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-ppt-nav-item:hover{background:#222227;border-color:#35353c}
[data-sw-theme="dark"] .sw-ppt-nav-item.on{background:#26262b;border-color:#3b82f6;color:#f4f4f6}
[data-sw-theme="dark"] .sw-ppt-nav-item.is-confirm-del{background:rgba(239,68,68,.14);border-color:rgba(248,113,113,.45)}
[data-sw-theme="dark"] .sw-ppt-nav-item.is-confirm-del:hover{background:rgba(239,68,68,.18);border-color:rgba(248,113,113,.62)}
[data-sw-theme="dark"] .sw-ppt-nav-del-ok{background:#dc2626;border-color:#ef4444;color:#ffffff}
[data-sw-theme="dark"] .sw-ppt-nav-del-ok:hover{background:#ef4444;border-color:#f87171}
[data-sw-theme="dark"] .sw-ppt-nav-del-cancel{background:#232327;border-color:#3f3f46;color:#e4e4e7}
[data-sw-theme="dark"] .sw-ppt-nav-del-cancel:hover{background:#2c2c31;border-color:#52525b;color:#ffffff}
[data-sw-theme="dark"] .sw-ppt-drag-grip{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ppt-drag-grip:hover{color:#f4f4f6;background:#2c2c31}
[data-sw-theme="dark"] .sw-ppt-drag-grip:active{color:#93c5fd;background:#1e3a5f}
[data-sw-theme="dark"] .sw-ppt-nav-item.is-dragging{opacity:.52;background:#232329;border-color:#60a5fa;box-shadow:0 8px 22px rgba(0,0,0,.48)}
[data-sw-theme="dark"] .sw-ppt-item-card{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-ppt-item-card.is-dragging{opacity:.52;background:#232329;border-color:#60a5fa;box-shadow:0 8px 22px rgba(0,0,0,.48)}
[data-sw-theme="dark"] .sw-ppt-nav-item.is-drop-before::before,
[data-sw-theme="dark"] .sw-ppt-nav-item.is-drop-after::before,
[data-sw-theme="dark"] .sw-ppt-item-card.is-drop-before::before,
[data-sw-theme="dark"] .sw-ppt-item-card.is-drop-after::before{background:#60a5fa}
[data-sw-theme="dark"] .sw-ppt-nav-item.is-drop-before::after,
[data-sw-theme="dark"] .sw-ppt-nav-item.is-drop-after::after,
[data-sw-theme="dark"] .sw-ppt-item-card.is-drop-before::after,
[data-sw-theme="dark"] .sw-ppt-item-card.is-drop-after::after{background:#60a5fa;box-shadow:0 0 0 2px #1b1b1e}
[data-sw-theme="dark"] .sw-ppt-nav-idx,
[data-sw-theme="dark"] .sw-ppt-nav-meta{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ppt-nav-del,
[data-sw-theme="dark"] .sw-ppt-item-del{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ppt-nav-del:hover:not(:disabled),
[data-sw-theme="dark"] .sw-ppt-item-del:hover:not(:disabled){background:rgba(239,68,68,.22);color:#fca5a5}
[data-sw-theme="dark"] .sw-ppt-nav-item.on .sw-ppt-nav-idx{color:#93c5fd}
[data-sw-theme="dark"] .sw-ppt-nav-kind,
[data-sw-theme="dark"] .sw-ppt-nav-kind.is-special{background:#2c2c31;color:#d4d4d8}
[data-sw-theme="dark"] .sw-ppt-nav-title{color:#ececf1}
[data-sw-theme="dark"] .sw-ppt-nav-item.on .sw-ppt-nav-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-ppt-ctl-lbl{color:#b4b4bd}
[data-sw-theme="dark"] .sw-ppt-stalebar{background:rgba(245,158,11,.12);border-bottom-color:rgba(245,158,11,.28);color:#fde68a}
[data-sw-theme="dark"] .sw-ppt-seg,
[data-sw-theme="dark"] .sw-ppt-fontctl{background:#141416;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-ppt-seg-btn{color:#b4b4bd}
[data-sw-theme="dark"] .sw-ppt-seg-btn:hover{color:#f4f4f6}
[data-sw-theme="dark"] .sw-ppt-seg-btn.on{background:#2c2c31;color:#f4f4f6}
[data-sw-theme="dark"] .sw-ppt-dot-lg,
[data-sw-theme="dark"] .sw-ppt-dot-sm{border-color:rgba(255,255,255,.24) !important}
[data-sw-theme="dark"] .sw-ppt-trigger,
[data-sw-theme="dark"] .sw-ppt-theme-pill,
[data-sw-theme="dark"] .sw-ppt-layout-chip,
[data-sw-theme="dark"] .sw-ppt-pager-btn,
[data-sw-theme="dark"] .sw-ppt-fontctl-val{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-ppt-theme-add{background:#1e1e22;border-color:#3f3f46;color:#a1a1aa}
[data-sw-theme="dark"] .sw-ppt-trigger:hover,
[data-sw-theme="dark"] .sw-ppt-theme-opt:hover,
[data-sw-theme="dark"] .sw-ppt-theme-pill:hover,
[data-sw-theme="dark"] .sw-ppt-theme-add:hover,
[data-sw-theme="dark"] .sw-ppt-layout-chip:hover,
[data-sw-theme="dark"] .sw-ppt-pager-btn:hover:not(:disabled),
[data-sw-theme="dark"] .sw-ppt-fontctl-btn:hover:not(:disabled){background:#2c2c31;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-ppt-trigger.on,
[data-sw-theme="dark"] .sw-ppt-theme-opt.on,
[data-sw-theme="dark"] .sw-ppt-theme-pill.on,
[data-sw-theme="dark"] .sw-ppt-layout-chip.on,
[data-sw-theme="dark"] .sw-ppt-fontctl-val.manual{background:#2c2c31;border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-ppt-fontctl-btn{color:#d4d4d8}
[data-sw-theme="dark"] .sw-ppt-pager{color:#d4d4d8}
[data-sw-theme="dark"] .sw-ppt-layout-grp-t,
[data-sw-theme="dark"] .sw-ppt-cont-meta{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ppt-cont-badge{color:#e4e4e7}
[data-sw-theme="dark"] .sw-ppt-cont-item:hover{background:rgba(39,39,44,.72)}
[data-sw-theme="dark"] .sw-ppt-cont-item.on{border-color:#3b82f6;background:#26262b}
[data-sw-theme="dark"] .sw-ppt-cont-item.on .sw-ppt-cont-badge{color:#93c5fd}
[data-sw-theme="dark"] .sw-ppt-notes-resizer::before{background:#3f3f46}
[data-sw-theme="dark"] .sw-ppt-notes-resizer:hover,
[data-sw-theme="dark"] .sw-ppt-notes-resizer.is-dragging{background:rgba(59,130,246,.16)}
[data-sw-theme="dark"] .sw-ppt-notes-resizer:hover::before,
[data-sw-theme="dark"] .sw-ppt-notes-resizer.is-dragging::before{background:#3b82f6}
/* PPT 编辑器内联样式兜底（同步覆盖全屏 .sw-ppt-shell 与嵌入 .sw-ppt-embedded，严格排除 .sw-ppt-canvas 及其内部全部节点） */
[data-sw-theme="dark"] .sw-ppt-shell [style*="background: rgb(255, 255, 255)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-shell [style*="background:#fff"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-shell [style*="background: #fff"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-embedded [style*="background: rgb(255, 255, 255)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-embedded [style*="background:#fff"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-embedded [style*="background: #fff"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *){background:#1b1b1e !important;border-color:#2a2a2f !important}
[data-sw-theme="dark"] .sw-ppt-shell [style*="background: rgb(248, 250, 252)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-embedded [style*="background: rgb(248, 250, 252)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *){background:#212125 !important;border-color:#2a2a2f !important}
[data-sw-theme="dark"] .sw-ppt-shell [style*="background: rgb(241, 245, 249)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-embedded [style*="background: rgb(241, 245, 249)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *){background:#101012 !important;border-color:#2a2a2f !important}
[data-sw-theme="dark"] .sw-ppt-shell [style*="background: rgb(226, 232, 240)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-embedded [style*="background: rgb(226, 232, 240)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *){background:#2c2c31 !important;border-color:#3a3a42 !important}
[data-sw-theme="dark"] .sw-ppt-shell [style*="background: rgb(239, 246, 255)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-embedded [style*="background: rgb(239, 246, 255)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *){background:#26262b !important;border-color:#3b82f6 !important}
[data-sw-theme="dark"] .sw-ppt-shell [style*="background: rgb(255, 251, 235)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-embedded [style*="background: rgb(255, 251, 235)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *){background:rgba(245,158,11,.12) !important;border-color:rgba(245,158,11,.28) !important}
[data-sw-theme="dark"] .sw-ppt-shell [style*="background: rgb(254, 243, 199)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-embedded [style*="background: rgb(254, 243, 199)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *){background:rgba(245,158,11,.16) !important;border-color:rgba(245,158,11,.32) !important}
[data-sw-theme="dark"] .sw-ppt-shell [style*="color: rgb(15, 23, 42)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-shell [style*="color: rgb(30, 41, 59)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-shell [style*="color: rgb(51, 65, 85)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-embedded [style*="color: rgb(15, 23, 42)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-embedded [style*="color: rgb(30, 41, 59)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-embedded [style*="color: rgb(51, 65, 85)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *){color:#ececf1 !important}
[data-sw-theme="dark"] .sw-ppt-shell [style*="color: rgb(71, 85, 105)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-embedded [style*="color: rgb(71, 85, 105)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *){color:#d4d4d8 !important}
[data-sw-theme="dark"] .sw-ppt-shell [style*="color: rgb(100, 116, 139)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-embedded [style*="color: rgb(100, 116, 139)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *){color:#a1a1aa !important}
[data-sw-theme="dark"] .sw-ppt-shell [style*="color: rgb(30, 58, 138)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-shell [style*="color: rgb(29, 78, 216)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-embedded [style*="color: rgb(30, 58, 138)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-ppt-embedded [style*="color: rgb(29, 78, 216)"]:not(.sw-ppt-canvas):not(.sw-ppt-canvas *){color:#93c5fd !important}

/* ---- 8. 样式/格式管理、封面管理、合稿全文预览外框 ---- */
[data-sw-theme="dark"] .sw-fmt-left-top,
[data-sw-theme="dark"] .sw-fmt-prev-hd,
[data-sw-theme="dark"] .sw-fmt-anchors,
[data-sw-theme="dark"] .sw-fmt-card,
[data-sw-theme="dark"] .sw-fmt-card.is-inherited,
[data-sw-theme="dark"] .sw-fmt-creator,
[data-sw-theme="dark"] .sw-fmt-toc-item,
[data-sw-theme="dark"] .sw-fmt-radio,
[data-sw-theme="dark"] .sw-fmt-presetbtn,
[data-sw-theme="dark"] .sw-fmt-boldbtn{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-fmt-left{background:var(--sw-pane-side);border-right-color:var(--sw-line) !important;color:#ececf1}
[data-sw-theme="dark"] .sw-fmt-mid{background:#141416 !important}
[data-sw-theme="dark"] .sw-fmt-dragh::before{background:#2a2a2f}
[data-sw-theme="dark"] .sw-fmt-row:hover,
[data-sw-theme="dark"] .sw-fmt-hexp:hover,
[data-sw-theme="dark"] .sw-fmt-presetbtn:hover{background:#222227;color:#ffffff}
[data-sw-theme="dark"] .sw-fmt-row.on,
[data-sw-theme="dark"] .sw-fmt-radio.on,
[data-sw-theme="dark"] .sw-fmt-presetbtn.on,
[data-sw-theme="dark"] .sw-fmt-boldbtn.on{background:#26262b;border-color:#3f3f46;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-fmt-row.on .sw-fmt-rt{color:#f4f4f6}
[data-sw-theme="dark"] .sw-fmt-row-sub{color:#9a9aa3}
[data-sw-theme="dark"] .sw-fmt-row-acts{border-top-color:#35353c}
[data-sw-theme="dark"] .sw-fmt-msgbar.is-ok{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.30);color:#6ee7b7}
[data-sw-theme="dark"] .sw-fmt-msgbar.is-err{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.30);color:#fca5a5}
[data-sw-theme="dark"] .sw-fmt-msgbar.is-info{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.34);color:#93c5fd}
[data-sw-theme="dark"] .sw-fmt-rulerow,
[data-sw-theme="dark"] .sw-fmt-creator-h,
[data-sw-theme="dark"] .sw-fmt-drop,
[data-sw-theme="dark"] .sw-fmt-docxres,
[data-sw-theme="dark"] .sw-fmt-hdet,
[data-sw-theme="dark"] .sw-fmt-subbox,
[data-sw-theme="dark"] .sw-fmt-mobtabs,
[data-sw-theme="dark"] .sw-ppt-mobtabs{background:#212125;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-fmt-card-t,
[data-sw-theme="dark"] .sw-fmt-hlv,
[data-sw-theme="dark"] .sw-fmt-rule-own{color:#ececf1}
[data-sw-theme="dark"] .sw-fmt-toc-field,
[data-sw-theme="dark"] .sw-fmt-subbox-h{color:#9a9aa3}
[data-sw-theme="dark"] .sw-fmt-ovr-tag{background:rgba(59,130,246,.16);color:#93c5fd}
[data-sw-theme="dark"] .sw-fmt-projcard{background:#1d2432;border-color:#2f4468;color:#e2e8f0}
[data-sw-theme="dark"] .sw-fmt-projcard-t{color:#93c5fd}
[data-sw-theme="dark"] .sw-fmt-projcard-name{color:#f4f4f6}
[data-sw-theme="dark"] .sw-fmt-projcard-base{color:#d4d4d8}
[data-sw-theme="dark"] .sw-fmt-projcard-sub,
[data-sw-theme="dark"] .sw-fmt-proj-sec{color:#a1a1aa}
[data-sw-theme="dark"] .sw-fmt-proj-sec{border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-fmt-proj-sec-cnt{color:#71717a}
[data-sw-theme="dark"] .sw-fmt-projcard-acts{border-top-color:#35353c}
[data-sw-theme="dark"] .sw-ap-fmtcust{border-left-color:#35353c;color:#93c5fd}
[data-sw-theme="dark"] .sw-ap-fmtcust:hover:not(:disabled){background:rgba(59,130,246,.16);color:#bfdbfe}
[data-sw-theme="dark"] .sw-asm-fmtcust.has-custom{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.38);color:#93c5fd}
[data-sw-theme="dark"] .sw-ap-fmtdot{background:#60a5fa}
[data-sw-theme="dark"] .sw-fmt-mobtab,
[data-sw-theme="dark"] .sw-ppt-mobtab{color:#9a9aa3}
[data-sw-theme="dark"] .sw-fmt-mobtab.on,
[data-sw-theme="dark"] .sw-ppt-mobtab.on{background:#2c2c31;border-color:#3f3f46;color:#f4f4f6}
[data-sw-theme="dark"] .sw-docpreview-tag{background:#1b1b1e !important;color:#d4d4d8 !important;border:1px solid #2a2a2f}

/* 封面管理 */
[data-sw-theme="dark"] .sw-covlib-subbar,
[data-sw-theme="dark"] .sw-covlib-drawerhd,
[data-sw-theme="dark"] .sw-covlib-top,
[data-sw-theme="dark"] .sw-cov-varctx,
[data-sw-theme="dark"] .sw-covmar-pop,
[data-sw-theme="dark"] .sw-cov-ai-pop,
[data-sw-theme="dark"] .sw-cov-pageadd .sw-cov-edbtn{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-covlib-ribbon,
[data-sw-theme="dark"] .sw-covimport{background:#212125;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-covlib-left{background:var(--sw-pane-side);border-color:var(--sw-line)}
[data-sw-theme="dark"] .sw-covlib-drawertitle,
[data-sw-theme="dark"] .sw-cov-varctx-hd,
[data-sw-theme="dark"] .sw-covmar-head{color:#ececf1;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-covlib-row:hover{background:#222227}
[data-sw-theme="dark"] .sw-covlib-row.on{background:#26262b;border-color:#3f3f46;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-covlib-row.on .sw-covlib-rt{color:#f4f4f6}
[data-sw-theme="dark"] .sw-covlib-rsub{color:#9a9aa3}
[data-sw-theme="dark"] .sw-covlib-rowacts{background:transparent;border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-covlib-row.on .sw-covlib-rowacts{border-top-color:#35353c}
[data-sw-theme="dark"] .sw-covlib-actbtn,
[data-sw-theme="dark"] .sw-covmar-preset,
[data-sw-theme="dark"] .sw-covmar-btn,
[data-sw-theme="dark"] .sw-cov-varctx-btn{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-covlib-actbtn:hover,
[data-sw-theme="dark"] .sw-covmar-preset:hover,
[data-sw-theme="dark"] .sw-covmar-btn:hover,
[data-sw-theme="dark"] .sw-cov-varctx-btn:hover{background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-cov-split-l .sw-covmd{background:#141416;color:#ececf1;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-cov-ai-cfgbtn:not(.on){color:#93c5fd}
[data-sw-theme="dark"] .sw-cov-ai-pop{background:#1b1b1e;border-color:#35353c;color:#ececf1;box-shadow:0 18px 46px rgba(0,0,0,.64)}
[data-sw-theme="dark"] .sw-cov-ai-pop-title{color:#93c5fd}
[data-sw-theme="dark"] .sw-cov-ai-pop-lbl{color:#e4e4e7}
[data-sw-theme="dark"] .sw-cov-ai-pop-input,
[data-sw-theme="dark"] .sw-cov-ai-pop-ta,
[data-sw-theme="dark"] .sw-cov-dep-search .sw-input{background:#141416;border-color:#35353c;color:#f4f4f6}
[data-sw-theme="dark"] .sw-cov-ai-pop-input:focus,
[data-sw-theme="dark"] .sw-cov-ai-pop-ta:focus,
[data-sw-theme="dark"] .sw-cov-dep-search .sw-input:focus{border-color:#3b82f6;background:#141416}
[data-sw-theme="dark"] .sw-cov-ai-pop-hint,
[data-sw-theme="dark"] .sw-cov-dep-cnt,
[data-sw-theme="dark"] .sw-cov-dep-empty{color:#9a9aa3}
[data-sw-theme="dark"] .sw-cov-ai-pop-ft{border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-cov-dep-pill{background:rgba(59,130,246,.20);border-color:rgba(96,165,250,.45);color:#bfdbfe}
[data-sw-theme="dark"] .sw-cov-dep-pill-x{color:#93c5fd}
[data-sw-theme="dark"] .sw-cov-dep-pill-x:hover{color:#ffffff}
[data-sw-theme="dark"] .sw-cov-dep-clear,
[data-sw-theme="dark"] .sw-cov-dep-sclr{color:#a1a1aa}
[data-sw-theme="dark"] .sw-cov-dep-clear:hover,
[data-sw-theme="dark"] .sw-cov-dep-sclr:hover{background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-cov-dep-list{background:#141416;border-color:#2e2e36}
[data-sw-theme="dark"] .sw-cov-dep-grp{background:#212125;border-bottom-color:#2e2e36;color:#d4d4d8}
[data-sw-theme="dark"] .sw-cov-dep-item{color:#ececf1;border-bottom-color:#232329}
[data-sw-theme="dark"] .sw-cov-dep-item:hover{background:#232329}
[data-sw-theme="dark"] .sw-cov-dep-item.on{background:rgba(59,130,246,.16)}
[data-sw-theme="dark"] .sw-cov-dep-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-cov-dep-num,
[data-sw-theme="dark"] .sw-cov-dep-sub{color:#a1a1aa}

/* 合稿全文预览外框（左侧目录、顶栏、右侧批注栏、查找条与 AI 润色浮层） */
[data-sw-theme="dark"] .sw-ap-top,
[data-sw-theme="dark"] .sw-ap-toc,
[data-sw-theme="dark"] .sw-ap-comments,
[data-sw-theme="dark"] .sw-ap-cmt-filters,
[data-sw-theme="dark"] .sw-ap-cmt-card,
[data-sw-theme="dark"] .sw-ap-findbar,
[data-sw-theme="dark"] .sw-ap-warndrop,
[data-sw-theme="dark"] .sw-ap-hf-pop,
[data-sw-theme="dark"] .sw-ap-node-bar,
[data-sw-theme="dark"] .sw-ap-inline-floatbar,
[data-sw-theme="dark"] .sw-ap-polish,
[data-sw-theme="dark"] .sw-ap-editbox,
[data-sw-theme="dark"] .sw-ap-state{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-sel-ribbon-del{background:rgba(220,38,38,.16);border-color:rgba(248,113,113,.38);color:#fca5a5}
[data-sw-theme="dark"] .sw-sel-ribbon-del:hover:not(:disabled){background:rgba(220,38,38,.28);border-color:rgba(248,113,113,.6);color:#fecaca}
[data-sw-theme="dark"] .sw-ap-warndrop-h{color:#fbbf24;border-bottom-color:rgba(245,158,11,.22)}
[data-sw-theme="dark"] .sw-ap-warnitem{color:#fde68a}
[data-sw-theme="dark"] .sw-ap-warnitem:hover{background:rgba(245,158,11,.14)}
[data-sw-theme="dark"] .sw-ap-warn-filters{border-bottom-color:rgba(245,158,11,.22)}
[data-sw-theme="dark"] .sw-ap-warn-flt{background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.32);color:#fde68a}
[data-sw-theme="dark"] .sw-ap-warn-flt:hover{background:rgba(245,158,11,.22);border-color:rgba(245,158,11,.5)}
[data-sw-theme="dark"] .sw-ap-warn-flt.on{background:#d97706;border-color:#f59e0b;color:#fff}
[data-sw-theme="dark"] .sw-ap-draftbar,
[data-sw-theme="dark"] .sw-ap-toc-h,
[data-sw-theme="dark"] .sw-ap-cmt-h,
[data-sw-theme="dark"] .sw-ap-cmt-list,
[data-sw-theme="dark"] .sw-ap-polish-hd,
[data-sw-theme="dark"] .sw-ap-edithd,
[data-sw-theme="dark"] .sw-ap-editft,
[data-sw-theme="dark"] .sw-ap-editbox-hd,
[data-sw-theme="dark"] .sw-ap-editbox-ft{background:#212125;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-ap-top-tools{background:transparent;border-color:transparent;color:#e4e4e7}
@media (max-width:1320px){
  [data-sw-theme="dark"] .sw-ap-top-tools{background:#212125;border-top-color:#2a2a2f}
  [data-sw-theme="dark"] .sw-ap-top-tools.sw-hscroll-wrap,
  [data-sw-theme="dark"] .sw-ap-top-tools .sw-hscroll-wrap{--sw-hscroll-bg:#212125 !important}
}
[data-sw-theme="dark"] .sw-ap-title,
[data-sw-theme="dark"] .sw-ap-title-ribbon-lbl,
[data-sw-theme="dark"] .sw-sel-ribbon-lbl,
[data-sw-theme="dark"] .sw-ap-cmt-h,
[data-sw-theme="dark"] .sw-ap-cmt-txt,
[data-sw-theme="dark"] .sw-ap-cmt-chap{color:#ececf1}
[data-sw-theme="dark"] .sw-ap-top-sep{background:#2a2a2f}
[data-sw-theme="dark"] .sw-ap-ghost{color:#d4d4d8}
[data-sw-theme="dark"] .sw-ap-ghost:hover,
[data-sw-theme="dark"] .sw-ap-ghost.on,
[data-sw-theme="dark"] .sw-ap-toci:hover{background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-ap-toc-toggle{background:rgba(59,130,246,.12);border-color:rgba(96,165,250,.36);color:#60a5fa}
[data-sw-theme="dark"] .sw-ap-toc-toggle.on{background:rgba(59,130,246,.22);border-color:rgba(96,165,250,.62);color:#60a5fa}
[data-sw-theme="dark"] .sw-ap-toc-toggle:hover:not(:disabled){background:rgba(59,130,246,.28);border-color:#60a5fa;color:#93c5fd}
[data-sw-theme="dark"] .sw-ap-toci.on{background:#26262b;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-ap-btn,
[data-sw-theme="dark"] .sw-ap-fmtbox,
[data-sw-theme="dark"] .sw-ap-pgin,
[data-sw-theme="dark"] .sw-ap-toc-hbtn,
[data-sw-theme="dark"] .sw-ap-findbar-in,
[data-sw-theme="dark"] .sw-ap-findbar-btn,
[data-sw-theme="dark"] .sw-ap-cmt-sel,
[data-sw-theme="dark"] .sw-ap-cmt-q,
[data-sw-theme="dark"] .sw-ap-polish-in,
[data-sw-theme="dark"] .sw-ap-polish-ta{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-ap-btn:hover:not(:disabled),
[data-sw-theme="dark"] .sw-ap-toc-hbtn:hover:not(:disabled),
[data-sw-theme="dark"] .sw-ap-findbar-btn:hover:not(:disabled),
[data-sw-theme="dark"] .sw-ap-findbtn:hover:not(:disabled),
[data-sw-theme="dark"] .sw-ap-toc-caret:hover,
[data-sw-theme="dark"] .sw-ap-polish-chip:hover:not(:disabled){background:#27272c;border-color:#45454f;color:#ffffff}
[data-sw-theme="dark"] .sw-ap-btn.on,
[data-sw-theme="dark"] .sw-ap-findbtn.on{background:rgba(59,130,246,.20);border-color:rgba(96,165,250,.55);color:#bfdbfe}
[data-sw-theme="dark"] .sw-ap-btn.on .sw-ap-cmt-cnt{background:rgba(59,130,246,.28);border-color:rgba(96,165,250,.55);color:#dbeafe}
[data-sw-theme="dark"] .sw-ap-fmtbox:hover{border-color:#45454f}
[data-sw-theme="dark"] .sw-ap-fmtlbl{color:#9a9aa3;border-right-color:#35353c}
[data-sw-theme="dark"] .sw-ap-fmtbox .sw-tb-selbtn.sw-ap-fmtsel{background:transparent;border-color:transparent;color:#ececf1}
[data-sw-theme="dark"] .sw-ap-fmtbox .sw-tb-selbtn.sw-ap-fmtsel:hover:not(:disabled),
[data-sw-theme="dark"] .sw-ap-fmtbox .sw-tb-selbtn.sw-ap-fmtsel.on{background:rgba(255,255,255,.07);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-ap-zoom .sw-tb-selbtn.sw-ap-zsel-bare{background:transparent;border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-ap-zoom .sw-tb-selbtn.sw-ap-zsel-bare:hover:not(:disabled),
[data-sw-theme="dark"] .sw-ap-zoom .sw-tb-selbtn.sw-ap-zsel-bare.on{background:rgba(255,255,255,.08);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-ap-fmtcust.has-custom{color:#93c5fd}
[data-sw-theme="dark"] .sw-ap-pgctrl{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ap-seg,
[data-sw-theme="dark"] .sw-ap-cmt-seg{background:#141416;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-ap-seg-b,
[data-sw-theme="dark"] .sw-ap-cmt-seg-b{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ap-seg-b:hover:not(.on):not(.active),
[data-sw-theme="dark"] .sw-ap-cmt-seg-b:hover:not(.on):not(.active){background:rgba(255,255,255,.08);color:#f4f4f6}
[data-sw-theme="dark"] .sw-ap-seg-b.on,
[data-sw-theme="dark"] .sw-ap-cmt-seg-b.on{background:#2c2c31;color:#f4f4f6}
[data-sw-theme="dark"] .sw-ap-cmt-card.focused{background:#26262b;border-color:#3b82f6}
[data-sw-theme="dark"] .sw-ap-cmt-card.closed{background:#212125;opacity:.75}
[data-sw-theme="dark"] .sw-ap-cmt-quote{background:#141416;color:#9a9aa3;border-left-color:#3f3f46}
[data-sw-theme="dark"] .sw-ap-inline-floatbar-title{color:#93c5fd}
[data-sw-theme="dark"] .sw-ap-amber-badge,
[data-sw-theme="dark"] .sw-ap-warnbtn,
[data-sw-theme="dark"] .sw-ap-unconf-pill,
[data-sw-theme="dark"] .sw-ap-rev-bar,
[data-sw-theme="dark"] .sw-ap-toc-cmt{background:rgba(245,158,11,.14);border-color:rgba(245,158,11,.30);color:#fbbf24}

/* ---- 9. 版本管理、意见修订中心、AI 账单与云同步 ---- */
[data-sw-theme="dark"] .sw-vc-modal,
[data-sw-theme="dark"] .sw-rev-modal{border-color:#35353c}
[data-sw-theme="dark"] .sw-vc-search{background:#222224;border-color:#424248;color:#f2f2f5}
[data-sw-theme="dark"] .sw-vc-mid{background:var(--sw-pane-side)}
[data-sw-theme="dark"] .sw-vc-toolbar.sw-hscroll-wrap,
[data-sw-theme="dark"] .sw-vc-toolbar .sw-hscroll-wrap{--sw-hscroll-bg:var(--sw-pane-main) !important}
[data-sw-theme="dark"] .sw-vc-toolbar select.sw-vc-sel,
[data-sw-theme="dark"] .sw-vc-covcmp-pickers select.sw-vc-sel,
[data-sw-theme="dark"] .sw-vc-mobbar select.sw-vc-sel{background:var(--sw-btn-bg);border-color:var(--sw-btn-bd);color:var(--sw-btn-fg)}
[data-sw-theme="dark"] .sw-vc-toolbar select.sw-vc-sel:hover:not(:disabled),
[data-sw-theme="dark"] .sw-vc-covcmp-pickers select.sw-vc-sel:hover:not(:disabled),
[data-sw-theme="dark"] .sw-vc-mobbar select.sw-vc-sel:hover:not(:disabled){background:var(--sw-btn-hov-bg);border-color:var(--sw-btn-hov-bd);color:var(--sw-btn-hov-fg)}
[data-sw-theme="dark"] .sw-vc-chap,
[data-sw-theme="dark"] .sw-vc-chap.is-root,
[data-sw-theme="dark"] .sw-vc-leaf.is-root .sw-vc-leaf-t{color:#ececf1}
[data-sw-theme="dark"] .sw-vc-chap:hover,
[data-sw-theme="dark"] .sw-vc-leaf:hover{background:#222227}
[data-sw-theme="dark"] .sw-vc-leaf{color:#e4e4e7}
[data-sw-theme="dark"] .sw-vc-leaf.on{background:#26262b;border-color:transparent;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-vc-caret,
[data-sw-theme="dark"] .sw-vc-hnum{color:#9a9aa3}
[data-sw-theme="dark"] .sw-vc-chap.is-root .sw-vc-hnum,
[data-sw-theme="dark"] .sw-vc-leaf.is-root .sw-vc-hnum{color:inherit}
[data-sw-theme="dark"] .sw-vc-leaf.on .sw-vc-hnum{color:#93c5fd}
[data-sw-theme="dark"] .sw-vc-leaf-ver.is-multi{background:rgba(59,130,246,.16);color:#93c5fd}
[data-sw-theme="dark"] .sw-vc-mobbar,
[data-sw-theme="dark"] .sw-rl-head,
[data-sw-theme="dark"] .sw-rl-samebar,
[data-sw-theme="dark"] .sw-rl-dock-sub,
[data-sw-theme="dark"] .sw-cmp-bar{background:#212125;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-vc-vrow:hover{background:#222227}
[data-sw-theme="dark"] .sw-vc-vrow.on{background:#26262b;border-color:#3f3f46;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-rl-edit-scroll,
[data-sw-theme="dark"] .sw-vrender,
[data-sw-theme="dark"] .sw-cmp-sel{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-rl-cell{border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-rl-cell.is-code{background:rgba(255,255,255,.03)}
[data-sw-theme="dark"] .sw-rl-cell.del,
[data-sw-theme="dark"] .sw-rl-cell.rep-l,
[data-sw-theme="dark"] .sw-rl-ref-line.del,
[data-sw-theme="dark"] .sw-rl-ref-line.rep-l{background:rgba(239,68,68,.14)}
[data-sw-theme="dark"] .sw-rl-cell.ins,
[data-sw-theme="dark"] .sw-rl-cell.rep-r{background:rgba(59,130,246,.14)}
[data-sw-theme="dark"] .sw-rl-cell.empty{background:repeating-linear-gradient(-45deg,#18181b,#18181b 6px,#212125 6px,#212125 12px)}
[data-sw-theme="dark"] .sw-rl-delto{color:#fca5a5;background:rgba(239,68,68,.28)}
[data-sw-theme="dark"] .sw-rl-insto{color:#93c5fd;background:rgba(59,130,246,.28)}
[data-sw-theme="dark"] .sw-rl-fmt{background:rgba(245,158,11,.24);border-bottom-color:#f59e0b;color:#fde68a}
[data-sw-theme="dark"] .sw-rl-fmt-tag{background:rgba(245,158,11,.18);border-color:rgba(245,158,11,.5);color:#fde68a}
[data-sw-theme="dark"] table.sw-rl-tbl{--sw-rl-tbl-border:#3f3f46;--sw-rl-tbl-strong:#a1a1aa;--sw-rl-tbl-th-bg:#27272a;background:#1b1b1e;color:#e4e4e7}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-tr.is-del td,
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-tr.is-del th,
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.is-del:not(.has-shading){background:rgba(239,68,68,.18);color:#fecaca}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-tr.is-ins td,
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-tr.is-ins th,
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.is-ins:not(.has-shading){background:rgba(59,130,246,.18);color:#bfdbfe}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.is-chg-l:not(.has-shading){background:rgba(239,68,68,.13)}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.is-chg-r:not(.has-shading){background:rgba(59,130,246,.13)}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.is-fmt:not(.has-shading){background:rgba(245,158,11,.16)}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.has-shading.is-del,
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.has-shading.is-chg-l{box-shadow:inset 0 0 0 2px rgba(248,113,113,.78)}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.has-shading.is-ins,
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.has-shading.is-chg-r{box-shadow:inset 0 0 0 2px rgba(96,165,250,.78)}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.has-shading.is-fmt{box-shadow:inset 0 0 0 2px rgba(251,191,36,.8)}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.is-jump-active,
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-tr.is-jump-active td,
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-tr.is-jump-active th{box-shadow:inset 0 0 0 2px #60a5fa;background-image:linear-gradient(0deg,rgba(96,165,250,.18),rgba(96,165,250,.18))}
[data-sw-theme="dark"] .sw-rl-directive-line{border-top-color:#3f3f46}
[data-sw-theme="dark"] .sw-rl-directive-pill{color:#d4d4d8;background:#27272a;border-color:#3f3f46}
[data-sw-theme="dark"] .sw-rl-directive.is-del .sw-rl-directive-line,
[data-sw-theme="dark"] .sw-rl-directive.is-rep-l .sw-rl-directive-line{border-top-color:rgba(248,113,113,.5)}
[data-sw-theme="dark"] .sw-rl-directive.is-del .sw-rl-directive-pill,
[data-sw-theme="dark"] .sw-rl-directive.is-rep-l .sw-rl-directive-pill{color:#fecaca;background:rgba(239,68,68,.2);border-color:rgba(248,113,113,.5)}
[data-sw-theme="dark"] .sw-rl-directive.is-ins .sw-rl-directive-line,
[data-sw-theme="dark"] .sw-rl-directive.is-rep-r .sw-rl-directive-line{border-top-color:rgba(96,165,250,.5)}
[data-sw-theme="dark"] .sw-rl-directive.is-ins .sw-rl-directive-pill,
[data-sw-theme="dark"] .sw-rl-directive.is-rep-r .sw-rl-directive-pill{color:#bfdbfe;background:rgba(59,130,246,.2);border-color:rgba(96,165,250,.5)}
[data-sw-theme="dark"] .sw-rl-ai-badge{color:#c7d2fe;background:rgba(99,102,241,.2);border-color:rgba(129,140,248,.45)}
[data-sw-theme="dark"] .sw-badge-cur{background:rgba(99,102,241,.16);color:#c7d2fe}
[data-sw-theme="dark"] .sw-badge-ok{background:rgba(16,185,129,.14);color:#34d399}
[data-sw-theme="dark"] .sw-badge-warn{background:rgba(245,158,11,.14);color:#fbbf24}
[data-sw-theme="dark"] .sw-vc-svg-tag{background:rgba(99,102,241,.18);color:#c7d2fe}
[data-sw-theme="dark"] .sw-vc-svg-stage.is-checker{background-color:#1e2028;background-image:linear-gradient(45deg,#2a2d38 25%,transparent 25%),linear-gradient(-45deg,#2a2d38 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#2a2d38 75%),linear-gradient(-45deg,transparent 75%,#2a2d38 75%)}
[data-sw-theme="dark"] .sw-vc-svg-stage.is-white{background:#ffffff}

/* 意见修订中心 */
[data-sw-theme="dark"] .sw-rev-right{background:#141416}
[data-sw-theme="dark"] .sw-rev-sec,
[data-sw-theme="dark"] .sw-rev-tab,
[data-sw-theme="dark"] .sw-rev-mobacts,
[data-sw-theme="dark"] .sw-rev-select,
[data-sw-theme="dark"] .sw-rev-textarea,
[data-sw-theme="dark"] .sw-rev-import-box,
[data-sw-theme="dark"] .sw-rev-diff-box{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-rev-tab.on,
[data-sw-theme="dark"] .sw-rev-card.on,
[data-sw-theme="dark"] .sw-rev-trow.sel{background:#26262b;border-color:#3f3f46;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-rev-trow,
[data-sw-theme="dark"] .sw-rev-tsum,
[data-sw-theme="dark"] .sw-rev-meta-chip,
[data-sw-theme="dark"] .sw-rev-dropzone{background:#212125;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-rev-quote{background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.28);color:#fde68a}
[data-sw-theme="dark"] .sw-rev-flabel,
[data-sw-theme="dark"] .sw-rev-editor-title,
[data-sw-theme="dark"] .sw-rev-form-row{color:#e4e4e7}
[data-sw-theme="dark"] .sw-rev-diag{background:#212125;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-rev-diag-head{background:#27272c;border-bottom-color:#2a2a2f;color:#f4f4f6}
[data-sw-theme="dark"] .sw-rev-diag-body{background:#1b1b1e;color:#e4e4e7}
[data-sw-theme="dark"] .sw-rev-diag-body .sw-md,
[data-sw-theme="dark"] .sw-rev-diag-body .sw-md-h{color:#ececf1}
[data-sw-theme="dark"] .sw-rev-diag-body .sw-md-table{background:#1b1b1e;color:#e4e4e7}
[data-sw-theme="dark"] .sw-rev-diag-body .sw-md-code{background:#141416;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-rev-terr{background:rgba(239,68,68,.14);color:#fca5a5}
[data-sw-theme="dark"] .sw-rev-btn-badge{background:rgba(239,68,68,.22);color:#fca5a5}
[data-sw-theme="dark"] .sw-rev-badge.kind{background:rgba(99,102,241,.18);color:#c7d2fe}
[data-sw-theme="dark"] .sw-rev-badge.err{background:rgba(239,68,68,.18);color:#fca5a5}
[data-sw-theme="dark"] .sw-rev-code{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-rev-cat{background:#27272c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-rev-st.open{background:rgba(245,158,11,.18);color:#fcd34d}
[data-sw-theme="dark"] .sw-rev-st.revising{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-rev-st.reviewing{background:rgba(139,92,246,.18);color:#c4b5fd}
[data-sw-theme="dark"] .sw-rev-st.closed{background:rgba(16,185,129,.16);color:#6ee7b7}
[data-sw-theme="dark"] .sw-rev-mode.cross{background:rgba(239,68,68,.18);color:#fca5a5}
[data-sw-theme="dark"] .sw-rev-mode.single{background:rgba(14,165,233,.18);color:#7dd3fc}
[data-sw-theme="dark"] .sw-rev-mode.replace{background:rgba(132,204,22,.16);color:#bef264}
[data-sw-theme="dark"] .sw-rev-meta-chip.warn{background:rgba(245,158,11,.16);color:#fcd34d}
[data-sw-theme="dark"] .sw-rev-hnum{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-rev-src.chap{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-rev-src.ai{background:rgba(139,92,246,.18);color:#c4b5fd}
[data-sw-theme="dark"] .sw-rev-src.kw{background:rgba(245,158,11,.16);color:#fcd34d}
[data-sw-theme="dark"] .sw-rev-src.man{background:#27272c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-rev-tst.running{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-rev-tst.done{background:rgba(16,185,129,.16);color:#6ee7b7}
[data-sw-theme="dark"] .sw-rev-tst.failed{background:rgba(239,68,68,.18);color:#fca5a5}
[data-sw-theme="dark"] .sw-rev-dropzone.over{background:rgba(59,130,246,.12);border-color:#3b82f6}
[data-sw-theme="dark"] .sw-rev-round-btn{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-rev-round-btn:hover{background:#2c2c31;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-rev-round-btn.is-open{background:#26262b;border-color:#3b82f6;color:#f4f4f6}
[data-sw-theme="dark"] .sw-rev-round-prog{background:#141416;color:#d4d4d8}
[data-sw-theme="dark"] .sw-rev-round-caret{color:#9a9aa3}
[data-sw-theme="dark"] .sw-rev-round-menu{background:#1b1b1e;border-color:#35353c;color:#ececf1;box-shadow:0 14px 34px rgba(0,0,0,.64)}
[data-sw-theme="dark"] .sw-rev-round-opt{color:#e4e4e7}
[data-sw-theme="dark"] .sw-rev-round-opt:hover{background:#222227;color:#ffffff}
[data-sw-theme="dark"] .sw-rev-round-opt.on{background:#26262b;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-rev-round-opt-prog{background:#141416;color:#9a9aa3}
[data-sw-theme="dark"] .sw-rev-round-opt.on .sw-rev-round-opt-prog{background:#2c2c31;color:#e4e4e7}
[data-sw-theme="dark"] .sw-rev-round-prog.is-parsing,
[data-sw-theme="dark"] .sw-rev-round-opt-prog.is-parsing{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-rev-round-prog.is-failed,
[data-sw-theme="dark"] .sw-rev-round-opt-prog.is-failed{background:rgba(239,68,68,.18);color:#fca5a5}
[data-sw-theme="dark"] .sw-rev-round-prog.is-done,
[data-sw-theme="dark"] .sw-rev-round-opt-prog.is-done{background:rgba(16,185,129,.16);color:#6ee7b7}

/* AI 账单弹窗 */
[data-sw-theme="dark"] .sw-bill-shell{background:#141416;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-bill-body{background:#141416;color:#ececf1}
[data-sw-theme="dark"] .sw-bill-hd,
[data-sw-theme="dark"] .sw-bill-ft,
[data-sw-theme="dark"] .sw-bill-kpi,
[data-sw-theme="dark"] .sw-bill-card{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-bill-title,
[data-sw-theme="dark"] .sw-bill-kpi-v,
[data-sw-theme="dark"] .sw-bill-card-t,
[data-sw-theme="dark"] .sw-bill-cat-name,
[data-sw-theme="dark"] .sw-bill-cat-val,
[data-sw-theme="dark"] .sw-bill-proj-name{color:#f4f4f6}
[data-sw-theme="dark"] .sw-bill-kpi-l,
[data-sw-theme="dark"] .sw-bill-kpi-sub,
[data-sw-theme="dark"] .sw-bill-card-sub,
[data-sw-theme="dark"] .sw-bill-cat-pct,
[data-sw-theme="dark"] .sw-bill-catrow-meta,
[data-sw-theme="dark"] .sw-bill-muted,
[data-sw-theme="dark"] .sw-bill-note{color:#9a9aa3}
[data-sw-theme="dark"] .sw-bill-chart-empty,
[data-sw-theme="dark"] .sw-bill-empty{background:#1b1b1e;border-color:#2a2a2f;color:#9a9aa3}
[data-sw-theme="dark"] .sw-bill-save{color:#34d399 !important}
[data-sw-theme="dark"] .sw-bill-open-hint{color:#60a5fa}
[data-sw-theme="dark"] .sw-bill-seg{background:#141416;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-bill-seg-btn{color:#9a9aa3}
[data-sw-theme="dark"] .sw-bill-seg-btn.on{background:#2c2c31;color:#f4f4f6}
[data-sw-theme="dark"] .sw-bill-bar-track,
[data-sw-theme="dark"] .sw-bill-chart-hover,
[data-sw-theme="dark"] .sw-bill-tag,
[data-sw-theme="dark"] .sw-bill-cat-pill{background:#141416;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-bill-tbl th{background:#212125;border-color:#2a2a2f;color:#9a9aa3}
[data-sw-theme="dark"] .sw-bill-tbl td{border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-bill-row-link:hover{background:#222227}
[data-sw-theme="dark"] .sw-bill-svg line{stroke:#2a2a2f !important}
[data-sw-theme="dark"] .sw-bill-svg text{fill:#9a9aa3 !important}
[data-sw-theme="dark"] .sw-bill-obs-badge{background:#141416;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-bill-obs-badge.tier{background:#212125;color:#a1a1aa}
[data-sw-theme="dark"] .sw-bill-obs-cell,
[data-sw-theme="dark"] .sw-bill-obs-cfg{background:#141416;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-bill-obs-cell-v{color:#f4f4f6}
[data-sw-theme="dark"] .sw-bill-obs-cell-l,
[data-sw-theme="dark"] .sw-bill-obs-cell-cost,
[data-sw-theme="dark"] .sw-bill-obs-cfg-l,
[data-sw-theme="dark"] .sw-bill-obs-field>span,
[data-sw-theme="dark"] .sw-bill-obs-pack-top{color:#b4b4bd}
[data-sw-theme="dark"] .sw-bill-obs-cell-sub,
[data-sw-theme="dark"] .sw-bill-obs-foot{color:#9a9aa3}
[data-sw-theme="dark"] .sw-bill-obs-pack-track{background:#2a2a2f}
[data-sw-theme="dark"] .sw-bill-obs-over{color:#f87171}
[data-sw-theme="dark"] .sw-bill-obs-field>input{background:#1b1b1e;border-color:#35353c;color:#f4f4f6}
[data-sw-theme="dark"] .sw-bill-obs-field>input:focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.2)}
[data-sw-theme="dark"] .sw-bill-obs-form-err{background:rgba(239,68,68,.12);border-color:rgba(239,68,68,.35);color:#fca5a5}
[data-sw-theme="dark"] .sw-bill-obs-save-btn{background:#2563eb;border-color:#2563eb;color:#fff}
[data-sw-theme="dark"] .sw-bill-obs-save-btn:hover:not(:disabled){background:#1d4ed8;border-color:#1d4ed8}
[data-sw-theme="dark"] .sw-bill-pill{background:#1b1b1e;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-bill-pill:hover:not(:disabled){background:#26262b;border-color:#3f3f46;color:#f4f4f6}
[data-sw-theme="dark"] .sw-bill-pill.on{background:#2563eb;border-color:#2563eb;color:#fff}
[data-sw-theme="dark"] .sw-bill-pill.on.ext{background:#0d9488;border-color:#0d9488;color:#fff}
[data-sw-theme="dark"] .sw-bill-pill.on.model{background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.45);color:#bfdbfe}
[data-sw-theme="dark"] .sw-bill-prov-badge.official{background:rgba(37,99,235,.18);border-color:rgba(96,165,250,.38);color:#93c5fd}
[data-sw-theme="dark"] .sw-bill-prov-badge.ext{background:rgba(13,148,136,.18);border-color:rgba(45,212,191,.38);color:#5eead4}
[data-sw-theme="dark"] .sw-bill-modelrow:hover{background:#222227}
[data-sw-theme="dark"] .sw-bill-modelrow.on,[data-sw-theme="dark"] .sw-bill-row-active{background:rgba(59,130,246,.14)}
[data-sw-theme="dark"] .sw-bill-mp-row>td{background:#141416;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-bill-mp-cfg{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}

/* 云同步弹窗 */
[data-sw-theme="dark"] .sw-cs-card,
[data-sw-theme="dark"] .sw-cs-item,
[data-sw-theme="dark"] .sw-cs-guide,
[data-sw-theme="dark"] .sw-cs-device{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-cs-conn,
[data-sw-theme="dark"] .sw-cs-empty,
[data-sw-theme="dark"] .sw-cs-cf-cell{background:#212125;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-cs-item:hover{background:#222227;border-color:#35353c}
[data-sw-theme="dark"] .sw-cs-item.current{background:#26262b;border-color:#3f3f46;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-cs-prog,
[data-sw-theme="dark"] .sw-cs-code{background:rgba(59,130,246,.14);border-color:rgba(59,130,246,.30);color:#bfdbfe}
[data-sw-theme="dark"] .sw-cs-prog-title,
[data-sw-theme="dark"] .sw-cs-device-h{color:#93c5fd}
[data-sw-theme="dark"] .sw-cs-prog-track{background:#141416}
[data-sw-theme="dark"] .sw-cs-prog-hint{color:#93c5fd}
[data-sw-theme="dark"] .sw-cs-acc-root,
[data-sw-theme="dark"] .sw-cs-lbl,
[data-sw-theme="dark"] .sw-cs-poll-hint,
[data-sw-theme="dark"] .sw-cs-ver,
[data-sw-theme="dark"] .sw-cs-conflict-desc{color:#d4d4d8}
[data-sw-theme="dark"] .sw-cs-switch{background:#3f3f46}
[data-sw-theme="dark"] .sw-cs-provider-tabs{background:#141416;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-cs-provider-tab{color:#a1a1aa}
[data-sw-theme="dark"] .sw-cs-provider-tab:hover:not(:disabled){color:#f4f4f5;background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-cs-provider-tab.active{background:#27272a;color:#93c5fd;border-color:#3b82f6;box-shadow:none}
[data-sw-theme="dark"] .sw-cs-provider-badge{background:rgba(59,130,246,.16);color:#93c5fd;border-color:rgba(59,130,246,.35)}
[data-sw-theme="dark"] .sw-cs-provider-badge.obs{background:rgba(239,68,68,.16);color:#fca5a5;border-color:rgba(239,68,68,.35)}
[data-sw-theme="dark"] .sw-cs-provider-badge.hwdrive{background:rgba(16,185,129,.16);color:#6ee7b7;border-color:rgba(16,185,129,.35)}
[data-sw-theme="dark"] .sw-cs-acc-quota{background:#27272a;color:#d4d4d8;border-color:#3f3f46}
[data-sw-theme="dark"] .sw-cs-hw-fallback{border-top-color:#3f3f46}
[data-sw-theme="dark"] .sw-cs-hw-fallback-lbl{color:#d4d4d8}
[data-sw-theme="dark"] .sw-cs-bg-bar.syncing{background:rgba(59,130,246,.14);border-color:rgba(59,130,246,.32);color:#93c5fd}
[data-sw-theme="dark"] .sw-cs-bg-bar.err{background:rgba(245,158,11,.14);border-color:rgba(245,158,11,.35);color:#fcd34d}
[data-sw-theme="dark"] .sw-cs-bg-dot{background:#60a5fa}

/* ---- 10. 节点库管理、场景编辑、表单设计、搜索、日志、导入与交接弹窗 ---- */
[data-sw-theme="dark"] .sw-nlm-left,
[data-sw-theme="dark"] .sw-scned-left,
[data-sw-theme="dark"] .sw-scned-tree,
[data-sw-theme="dark"] .sw-kb-left,
[data-sw-theme="dark"] .sw-orig-left,
[data-sw-theme="dark"] .sw-fdm-left{background:var(--sw-pane-side);border-color:var(--sw-line)}
[data-sw-theme="dark"] .sw-nlm-edit,
[data-sw-theme="dark"] .sw-scned-main,
[data-sw-theme="dark"] .sw-fdm-right{background:var(--sw-pane-main);border-color:var(--sw-line)}
[data-sw-theme="dark"] .sw-fdm-mid{background:#141416;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-nlm-lsearch,
[data-sw-theme="dark"] .sw-nlm-q,
[data-sw-theme="dark"] .sw-nlm-lfilters,
[data-sw-theme="dark"] .sw-nlm-sticky,
[data-sw-theme="dark"] .sw-nlm-canvas>.sw-block,
[data-sw-theme="dark"] .sw-nlm-fltpop,
[data-sw-theme="dark"] .sw-nlm-moremenu,
[data-sw-theme="dark"] .sw-nlm-tagdrop,
[data-sw-theme="dark"] .sw-mep-trigger,
[data-sw-theme="dark"] .sw-mep-pop,
[data-sw-theme="dark"] .sw-mep-sub,
[data-sw-theme="dark"] .sw-scned-standalone-h,
[data-sw-theme="dark"] .sw-scned-banners,
[data-sw-theme="dark"] .sw-scned-ltop,
[data-sw-theme="dark"] .sw-scned-q,
[data-sw-theme="dark"] .sw-scned-sticky,
[data-sw-theme="dark"] .sw-scned-canvas>.sw-block,
[data-sw-theme="dark"] .sw-scned-more-menu,
[data-sw-theme="dark"] .sw-scned-depitem,
[data-sw-theme="dark"] .sw-fdm-canvas,
[data-sw-theme="dark"] .sw-fdm-card,
[data-sw-theme="dark"] .sw-fdm-colcard,
[data-sw-theme="dark"] .sw-combo-menu,
[data-sw-theme="dark"] .sw-search-card,
[data-sw-theme="dark"] .sw-tr-diffbox,
[data-sw-theme="dark"] .sw-cmp-hunk,
[data-sw-theme="dark"] .sw-cat-cmp,
[data-sw-theme="dark"] .sw-cmp-row,
[data-sw-theme="dark"] .sw-cmp-tbl,
[data-sw-theme="dark"] .sw-cmp-tr,
[data-sw-theme="dark"] .sw-lrev-i{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-canvas>.sw-block>.sw-block-h,
[data-sw-theme="dark"] .sw-scned-canvas>.sw-block>.sw-block-h,
[data-sw-theme="dark"] .sw-scned-row.is-mod.lv-0,
[data-sw-theme="dark"] .sw-scned-keypill,
[data-sw-theme="dark"] .sw-scned-depempty,
[data-sw-theme="dark"] .sw-scned-deppick,
[data-sw-theme="dark"] .sw-fdm-pbox,
[data-sw-theme="dark"] .sw-fdm-rtabs,
[data-sw-theme="dark"] .sw-fdm-more,
[data-sw-theme="dark"] .sw-fdm-more-h,
[data-sw-theme="dark"] .sw-search-card-h,
[data-sw-theme="dark"] .sw-search-reptools,
[data-sw-theme="dark"] .sw-tr-cfrow,
[data-sw-theme="dark"] .sw-tr-tagbar,
[data-sw-theme="dark"] .sw-tr-diffhead,
[data-sw-theme="dark"] .sw-tr-cfgtable th,
[data-sw-theme="dark"] .sw-cmp,
[data-sw-theme="dark"] .sw-cmp-pre,
[data-sw-theme="dark"] .sw-cmp-tr.th,
[data-sw-theme="dark"] .sw-laff-h,
[data-sw-theme="dark"] .sw-lhead,
[data-sw-theme="dark"] .sw-lgrp,
[data-sw-theme="dark"] .sw-lwhy-box,
[data-sw-theme="dark"] .sw-lrev{background:#212125;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-nlm-vseg{background:rgba(0,0,0,.22);border:1px solid transparent}
[data-sw-theme="dark"] .sw-nlm-vseg button{color:#a6a6b0}
[data-sw-theme="dark"] .sw-nlm-vseg button:hover:not(.on):not(.active):not(:disabled){background:rgba(255,255,255,.06);color:#f4f4f6}
[data-sw-theme="dark"] .sw-nlm-title-btn,
[data-sw-theme="dark"] .sw-prompt-lbl,
[data-sw-theme="dark"] .sw-nlm-flbl,
[data-sw-theme="dark"] .sw-scned-sticky-t,
[data-sw-theme="dark"] .sw-scned-row.is-mod.lv-0,
[data-sw-theme="dark"] .sw-scned-row.lv-sub,
[data-sw-theme="dark"] .sw-tr-cftitle,
[data-sw-theme="dark"] .sw-tr-difftitle,
[data-sw-theme="dark"] .sw-tr-redline,
[data-sw-theme="dark"] .sw-search-card-main,
[data-sw-theme="dark"] .sw-fdm-grph,
[data-sw-theme="dark"] .sw-fdm-plab{color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-row:hover,
[data-sw-theme="dark"] .sw-nlm-grp-h:hover,
[data-sw-theme="dark"] .sw-mep-row:hover,
[data-sw-theme="dark"] .sw-mep-opt:hover,
[data-sw-theme="dark"] .sw-scned-row:hover,
[data-sw-theme="dark"] .sw-scned-more-item:hover,
[data-sw-theme="dark"] .sw-scned-depitem:hover,
[data-sw-theme="dark"] .sw-combo-opt:hover,
[data-sw-theme="dark"] .sw-search-card:hover,
[data-sw-theme="dark"] .sw-search-snip:hover,
[data-sw-theme="dark"] .sw-tr-cfrow:hover,
[data-sw-theme="dark"] .sw-lgrp:hover{background:#222227;color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-row.on,
[data-sw-theme="dark"] .sw-mep-row.on,
[data-sw-theme="dark"] .sw-mep-opt.on,
[data-sw-theme="dark"] .sw-scned-row.on,
[data-sw-theme="dark"] .sw-scned-depitem.on,
[data-sw-theme="dark"] .sw-combo-opt.sel,
[data-sw-theme="dark"] .sw-tr-cfrow.on,
[data-sw-theme="dark"] .sw-mod-h.on,
[data-sw-theme="dark"] .sw-cmp-row.sel,
[data-sw-theme="dark"] .sw-cmp-tr.sel{background:#26262b;border-color:#3f3f46;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-nlm-promptpill,
[data-sw-theme="dark"] .sw-nlm-fltbtn,
[data-sw-theme="dark"] .sw-nlm-tmgrbtn,
[data-sw-theme="dark"] .sw-nlm-fltpill,
[data-sw-theme="dark"] .sw-fdm-palbtn,
[data-sw-theme="dark"] .sw-lkind,
[data-sw-theme="dark"] .sw-lbd,
[data-sw-theme="dark"] .sw-lid-v,
[data-sw-theme="dark"] .sw-lid-c{background:#232327;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-lrow{border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-lrev.clip .sw-lrev-body::after{background:linear-gradient(rgba(27,27,30,0),#1b1b1e)}
[data-sw-theme="dark"] .sw-lmeta-v,
[data-sw-theme="dark"] .sw-ltime,
[data-sw-theme="dark"] .sw-ldur,
[data-sw-theme="dark"] .sw-latt-d,
[data-sw-theme="dark"] .sw-cmp-cell,
[data-sw-theme="dark"] .sw-search-txt,
[data-sw-theme="dark"] .sw-scned-row.is-task{color:#d4d4d8}
[data-sw-theme="dark"] .sw-scned-num{color:#94a3b8}
[data-sw-theme="dark"] .sw-scned-num.lv-0{color:inherit}
[data-sw-theme="dark"] .sw-scned-row.on .sw-scned-rt{color:#f4f4f6}
[data-sw-theme="dark"] .sw-scned-row.on .sw-scned-num{color:#93c5fd}
[data-sw-theme="dark"] .sw-scned-row.on .sw-scned-num.lv-0{color:inherit}
[data-sw-theme="dark"] .sw-tr-cfgtable td{border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-tr-badge{background:rgba(99,102,241,.18);border-color:rgba(129,140,248,.34);color:#c7d2fe}
[data-sw-theme="dark"] .sw-tr-badge.is-tagonly{background:#232327;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-tr-badge.is-id{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.32);color:#fcd34d}
[data-sw-theme="dark"] .sw-tr-cfg-k{color:#d4d4d8}
[data-sw-theme="dark"] .sw-tr-cfg-loc{background:rgba(239,68,68,.14);color:#fca5a5}
[data-sw-theme="dark"] .sw-tr-cfg-inc{background:rgba(16,185,129,.14);color:#6ee7b7}

/* 节点管理与模型选择器深度补齐（Prompt 249） */
[data-sw-theme="dark"] .sw-nlm-cntpill{background:#232327;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-nlm-grp-h{color:#d4d4d8}
[data-sw-theme="dark"] .sw-nlm-grp-h.is-open{background:#1e1e22;color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-grp-h.is-open:hover{background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-grp-h.is-active{color:#93c5fd}
[data-sw-theme="dark"] .sw-nlm-grp-caret{color:#9a9aa3}
[data-sw-theme="dark"] .sw-nlm-grp-h.is-active .sw-nlm-grp-caret{color:#60a5fa}
[data-sw-theme="dark"] .sw-nlm-grp-cnt{background:#232327;border:1px solid #35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-nlm-grp-h.is-active .sw-nlm-grp-cnt{background:rgba(59,130,246,.20);border-color:rgba(59,130,246,.38);color:#93c5fd}
[data-sw-theme="dark"] .sw-nlm-grp-kids{border-left-color:#2a2a2f}
[data-sw-theme="dark"] .sw-nlm-row.on .sw-nlm-rowt{color:#f4f4f6}
[data-sw-theme="dark"] .sw-nlm-rowid,
[data-sw-theme="dark"] .sw-nlm-excerpt,
[data-sw-theme="dark"] .sw-nlm-sticky-path,
[data-sw-theme="dark"] .sw-nlm-meta{color:#9a9aa3}
[data-sw-theme="dark"] .sw-nlm-rowid.is-match{background:rgba(245,158,11,.24);color:#fde68a}
[data-sw-theme="dark"] .sw-nlm-infrow+.sw-nlm-infrow{border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-nlm-infk{color:#a1a1aa}
[data-sw-theme="dark"] .sw-nlm-qtip{background:#2c2c31;color:#d4d4d8}
[data-sw-theme="dark"] .sw-nlm-qtip:hover{background:rgba(59,130,246,.22);color:#93c5fd}
[data-sw-theme="dark"] .sw-nlm-pchip{background:#232327;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-pchip.edit{background:#141416;border-color:#35353c}
[data-sw-theme="dark"] .sw-nlm-pchip-tag{background:#2c2c31;color:#d4d4d8}
[data-sw-theme="dark"] .sw-nlm-pchip-name,
[data-sw-theme="dark"] .sw-nlm-pchip-in,
[data-sw-theme="dark"] .sw-nlm-pchip-sizer>.sw-nlm-pchip-in{color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-pchip-ext,
[data-sw-theme="dark"] .sw-nlm-pchip-x{color:#9a9aa3}
[data-sw-theme="dark"] .sw-nlm-pchip-x:hover{background:rgba(239,68,68,.20);color:#fca5a5}
[data-sw-theme="dark"] .sw-nlm-kindtag.is-fixed{background:rgba(16,185,129,.16);color:#6ee7b7}
[data-sw-theme="dark"] .sw-nlm-kindtag.is-form{background:rgba(245,158,11,.16);color:#fcd34d}
[data-sw-theme="dark"] .sw-nlm-kindtag.is-fig{background:rgba(139,92,246,.16);color:#c4b5fd}
[data-sw-theme="dark"] .sw-nlm-efftag.is-high,
[data-sw-theme="dark"] .sw-nlm-efftag.is-medium{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.32);color:#93c5fd}
[data-sw-theme="dark"] .sw-nlm-efftag.is-max,
[data-sw-theme="dark"] .sw-nlm-efftag.is-xhigh{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.32);color:#fcd34d}
[data-sw-theme="dark"] .sw-nlm-efftag.is-off,
[data-sw-theme="dark"] .sw-nlm-efftag.is-low,
[data-sw-theme="dark"] .sw-nlm-efftag.is-none,
[data-sw-theme="dark"] .sw-nlm-efftag.is-minimal{background:#232327;border-color:#35353c;color:#a1a1aa}
[data-sw-theme="dark"] .sw-nlm-modeltag,
[data-sw-theme="dark"] .sw-nlm-tag,
[data-sw-theme="dark"] .sw-nlm-lockbadge,
[data-sw-theme="dark"] .sw-nlm-catpill,
[data-sw-theme="dark"] .sw-nlm-bacc-tag,
[data-sw-theme="dark"] .sw-nlm-prevagg-chip{background:#232327;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-nlm-skilltag{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.32);color:#93c5fd}
[data-sw-theme="dark"] .sw-nlm-scripttag{background:rgba(16,185,129,.16);border-color:rgba(16,185,129,.30);color:#6ee7b7}
[data-sw-theme="dark"] .sw-nlm-dirtypill{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.32);color:#fcd34d}
[data-sw-theme="dark"] .sw-nlm-belong{background:#212125;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-nlm-promptpill.on,
[data-sw-theme="dark"] .sw-nlm-fltbtn.on,
[data-sw-theme="dark"] .sw-nlm-fltpill.on,
[data-sw-theme="dark"] .sw-nlm-fltchip{background:rgba(59,130,246,.18);border-color:rgba(59,130,246,.38);color:#93c5fd}
[data-sw-theme="dark"] .sw-nlm-fltbar{background:#1b1b1e;border-bottom-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-nlm-tagcats{background:#18181b;border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-nlm-tagcat{background:#232327;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-nlm-tagcat:hover{background:#2c2c31;border-color:#45454e;color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-tagcat.on{background:rgba(59,130,246,.20);border-color:rgba(59,130,246,.42);color:#93c5fd}
[data-sw-theme="dark"] .sw-nlm-tagcat.on .sw-nlm-tagcat-c{color:#93c5fd}
[data-sw-theme="dark"] .sw-nlm-tag.is-inline{background:#232327;border-color:#35353c;color:#93c5fd}
[data-sw-theme="dark"] .sw-nlm-azsec-h{background:#161619;border-bottom-color:#26262c}
[data-sw-theme="dark"] .sw-nlm-azsec-l{color:#e4e4e7}
[data-sw-theme="dark"] .sw-nlm-azsec-c{color:#71717a}
[data-sw-theme="dark"] .sw-nlm-azsec-sel{color:#60a5fa}
[data-sw-theme="dark"] .sw-nlm-azsec-sel:hover{background:rgba(59,130,246,.16)}
[data-sw-theme="dark"] .sw-nlm-azbtn{color:#a1a1aa}
[data-sw-theme="dark"] .sw-nlm-azbtn:hover:not(.is-empty){background:#2c2c33;color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-azbtn.on{background:#2563eb;color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-azbtn.is-empty{color:#52525b;opacity:.45}
[data-sw-theme="dark"] .sw-nlm-azhud{background:rgba(37,99,235,.88);color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-tagin,
[data-sw-theme="dark"] .sw-nlm-title-in,
[data-sw-theme="dark"] .sw-nlm-acttxt{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-tagopt:hover,
[data-sw-theme="dark"] .sw-nlm-moreitem:hover:not(:disabled){background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-tmgr-row{border-bottom-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-savedbar{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.30);color:#6ee7b7}
[data-sw-theme="dark"] .sw-nlm-delbar{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.30);color:#fca5a5}
[data-sw-theme="dark"] .sw-nlm-dispatch,
[data-sw-theme="dark"] .sw-nlm-bsec,
[data-sw-theme="dark"] .sw-nlm-bflat,
[data-sw-theme="dark"] .sw-nlm-bacc,
[data-sw-theme="dark"] .sw-nlm-previtem{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-bsec.on{background:#222227;border-color:#3b82f6}
[data-sw-theme="dark"] .sw-nlm-batchbar,
[data-sw-theme="dark"] .sw-nlm-bacc-h,
[data-sw-theme="dark"] .sw-nlm-prevagg,
[data-sw-theme="dark"] .sw-nlm-prevsum{background:#212125;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-nlm-bacc-b{background:#1b1b1e;border-top-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-nlm-prevdiff .bef{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.30);color:#fca5a5}
[data-sw-theme="dark"] .sw-nlm-prevdiff .aft{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.30);color:#6ee7b7}
[data-sw-theme="dark"] .sw-nlm-bdel-sec{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-bdel-sec.is-danger{background:rgba(239,68,68,.10);border-color:rgba(239,68,68,.32)}
[data-sw-theme="dark"] .sw-nlm-bdel-sec.is-danger .sw-nlm-bdel-h{color:#fca5a5}
[data-sw-theme="dark"] .sw-nlm-bdel-sec.is-warn{background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.34)}
[data-sw-theme="dark"] .sw-nlm-bdel-sec.is-warn .sw-nlm-bdel-h,
[data-sw-theme="dark"] .sw-nlm-bdel-sec.is-warn .sw-nlm-bdel-hint{color:#fde68a}
[data-sw-theme="dark"] .sw-nlm-bdel-hint{color:#a1a1aa}
[data-sw-theme="dark"] .sw-nlm-bdel-list{background:#141416;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-nlm-bdel-item{border-bottom-color:#26262b}
[data-sw-theme="dark"] .sw-nlm-bdel-id{color:#a1a1aa}
[data-sw-theme="dark"] .sw-nlm-bdel-refs{background:rgba(245,158,11,.18);border-color:rgba(245,158,11,.38);color:#fde68a}
[data-sw-theme="dark"] .sw-mep-t-model.is-def{color:#d4d4d8}
[data-sw-theme="dark"] .sw-mep-t-dot{color:#63636c}
[data-sw-theme="dark"] .sw-mep-t-eff{color:#60a5fa}
[data-sw-theme="dark"] .sw-mep-t-eff.is-mut,
[data-sw-theme="dark"] .sw-mep-t-caret{color:#9a9aa3}
[data-sw-theme="dark"] .sw-mep-trigger.is-open{background:#26262b;border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-mep-row,
[data-sw-theme="dark"] .sw-mep-row-k,
[data-sw-theme="dark"] .sw-mep-opt,
[data-sw-theme="dark"] .sw-mep-drill-t{color:#ececf1}
[data-sw-theme="dark"] .sw-mep-row-v,
[data-sw-theme="dark"] .sw-mep-sub-hd,
[data-sw-theme="dark"] .sw-mep-grph,
[data-sw-theme="dark"] .sw-mep-opt-sub{color:#9a9aa3}
[data-sw-theme="dark"] .sw-mep-sub-hd,
[data-sw-theme="dark"] .sw-mep-drill-hd{border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-mep-sep{background:#2a2a2f}
[data-sw-theme="dark"] .sw-mep-opt.on{color:#93c5fd}
[data-sw-theme="dark"] .sw-mep-opt.is-saved-missing{background:rgba(245,158,11,.14);color:#fde68a}
[data-sw-theme="dark"] .sw-mep-opt.is-saved-missing .sw-mep-opt-sub{color:#fcd34d}

/* 全屏按钮、查找替换与添加/移除节点弹窗补齐 */
[data-sw-theme="dark"] .sw-imp-fsbtn{color:#a1a1aa}
[data-sw-theme="dark"] .sw-imp-fsbtn:hover{background:#27272c;color:#f4f4f6}
[data-sw-theme="dark"] .sw-imp-fsbtn.on{background:rgba(59,130,246,.20);border-color:rgba(59,130,246,.42);color:#93c5fd}
[data-sw-theme="dark"] .sw-ap-toc-hbtn:hover:not(:disabled){background:#27272c;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-imp-changed{background:rgba(239,68,68,.18);color:#fca5a5}
[data-sw-theme="dark"] .sw-search-in,
[data-sw-theme="dark"] .sw-edfind-in{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-search-card-h:hover{background:#27272c}
[data-sw-theme="dark"] .sw-search-card-mod{background:#232327;border-color:#35353c;color:#b4b4bd}
[data-sw-theme="dark"] .sw-search-card-st{background:#232327;color:#d4d4d8}
[data-sw-theme="dark"] .sw-search-card-st.done{background:rgba(16,185,129,.16);color:#6ee7b7}
[data-sw-theme="dark"] .sw-search-card-st.doing{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-search-card-st.blocked{background:rgba(239,68,68,.18);color:#fca5a5}
[data-sw-theme="dark"] .sw-search-card-cnt{background:rgba(59,130,246,.18);border-color:rgba(59,130,246,.34);color:#93c5fd}
[data-sw-theme="dark"] .sw-search-kind.is-para,
[data-sw-theme="dark"] .sw-search-kind.is-list{background:#27272c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-search-kind.is-tbl{background:rgba(6,182,212,.16);color:#67e8f9}
[data-sw-theme="dark"] .sw-search-kind.is-head{background:rgba(99,102,241,.18);color:#c7d2fe}
[data-sw-theme="dark"] .sw-search-kind.is-cap{background:rgba(245,158,11,.16);color:#fcd34d}
[data-sw-theme="dark"] .sw-search-kind.is-svg{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-search-svgfile{background:#232327;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-search-svgonly-hint{color:#9a9aa3}
[data-sw-theme="dark"] .sw-search-more{background:#232327;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-search-more:hover{background:#2c2c31;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-rep-del{background:rgba(239,68,68,.22);color:#fca5a5}
[data-sw-theme="dark"] .sw-rep-ins{background:rgba(16,185,129,.20);color:#6ee7b7}
[data-sw-theme="dark"] .sw-rep-ins.empty{background:#2c2c31;color:#d4d4d8}
[data-sw-theme="dark"] .sw-rep-confirm{background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.30);color:#fde68a}
[data-sw-theme="dark"] .sw-rep-receipt{background:rgba(16,185,129,.12);border-color:rgba(16,185,129,.30);color:#6ee7b7}
[data-sw-theme="dark"] .sw-edbar-btn.hi{background:rgba(59,130,246,.20);border-color:rgba(59,130,246,.40);color:#93c5fd}
[data-sw-theme="dark"] .sw-combo-badge{background:#232327;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-combo-badge.gen{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.34);color:#93c5fd}
[data-sw-theme="dark"] .sw-combo-badge.fix{background:rgba(16,185,129,.16);border-color:rgba(16,185,129,.32);color:#6ee7b7}
[data-sw-theme="dark"] .sw-combo-badge.form{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.32);color:#fcd34d}
[data-sw-theme="dark"] .sw-combo-inproj{background:#232327;border-color:#35353c;color:#9a9aa3}
[data-sw-theme="dark"] .sw-combo-foot{background:#212125;border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-combo-opt.inproj,
[data-sw-theme="dark"] .sw-combo-opt.inproj:hover,
[data-sw-theme="dark"] .sw-combo-opt.inproj.act{background:#18181b;color:#9a9aa3}
[data-sw-theme="dark"] .sw-lib-sum{background:#212125;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-lib-sum-id{color:#f4f4f6}
[data-sw-theme="dark"] .sw-lib-sum-path,
[data-sw-theme="dark"] .sw-lib-sum-meta{color:#9a9aa3}
[data-sw-theme="dark"] .sw-add-ta{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-rm-note{background:#212125;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-rm-st{background:#232327;border-color:#35353c;color:#a1a1aa}
[data-sw-theme="dark"] .sw-rm-st.ok{background:rgba(16,185,129,.16);border-color:rgba(16,185,129,.30);color:#6ee7b7}
[data-sw-theme="dark"] .sw-rm-st.done{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.32);color:#93c5fd}
[data-sw-theme="dark"] .sw-rm-st.doing{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.32);color:#fcd34d}
[data-sw-theme="dark"] .sw-rm-st.warn{background:rgba(239,68,68,.16);border-color:rgba(239,68,68,.32);color:#fca5a5}
[data-sw-theme="dark"] .sw-rm-block{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.32);color:#fca5a5}
[data-sw-theme="dark"] .sw-rm-impact{background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.30);color:#fde68a}
[data-sw-theme="dark"] .sw-rm-impact-h,
[data-sw-theme="dark"] .sw-rm-deps,
[data-sw-theme="dark"] .sw-rm-check{color:#fde68a}
[data-sw-theme="dark"] .sw-rm-check{border-top-color:rgba(245,158,11,.32)}
[data-sw-theme="dark"] .sw-ms-pill.on{background:rgba(59,130,246,.18);border-color:#3b82f6;color:#93c5fd}

/* 全站暗色弹窗浮起边框与深阴影（与遮罩及底层内容清晰分层） */
[data-sw-theme="dark"] .sw-sheet,
[data-sw-theme="dark"] .sw-imp-modal,
[data-sw-theme="dark"] .sw-vc-modal,
[data-sw-theme="dark"] .sw-rev-modal,
[data-sw-theme="dark"] .sw-rev-import-box,
[data-sw-theme="dark"] .sw-rev-diff-box,
[data-sw-theme="dark"] .sw-bill-shell,
[data-sw-theme="dark"] .sw-ppt-shell,
[data-sw-theme="dark"] .sw-ap-editbox,
[data-sw-theme="dark"] .sw-tbl-box,
[data-sw-theme="dark"] .sw-tbl-xlsx-box,
[data-sw-theme="dark"] .sw-vnote-box,
[data-sw-theme="dark"] .sw-im-modal{
  border-color:#3a3a42;
  box-shadow:0 24px 64px rgba(0,0,0,.76),0 0 0 1px rgba(255,255,255,.06);
}
[data-sw-theme="dark"] .sw-im-mask.is-pinned .sw-im-modal{
  border-color:#2a2a2f;
  box-shadow:0 12px 32px rgba(0,0,0,.52);
}
[data-sw-theme="dark"] .sw-sheet [style*="background: rgb(255, 255, 255)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *){background:#1b1b1e !important;border-color:#2a2a2f !important}
[data-sw-theme="dark"] .sw-sheet [style*="background: rgb(248, 250, 252)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *){background:#212125 !important;border-color:#2a2a2f !important}
[data-sw-theme="dark"] .sw-sheet [style*="background: rgb(241, 245, 249)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *){background:#141416 !important;border-color:#2a2a2f !important}
[data-sw-theme="dark"] .sw-sheet [style*="background: rgb(239, 246, 255)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *){background:#26262b !important;border-color:#3b82f6 !important}
[data-sw-theme="dark"] .sw-sheet [style*="background: rgb(255, 251, 235)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *){background:rgba(245,158,11,.12) !important;border-color:rgba(245,158,11,.28) !important}
[data-sw-theme="dark"] .sw-sheet [style*="background: rgb(254, 243, 199)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *){background:rgba(245,158,11,.16) !important;border-color:rgba(245,158,11,.32) !important}
[data-sw-theme="dark"] .sw-sheet [style*="background: rgb(236, 253, 245)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *){background:rgba(16,185,129,.14) !important;border-color:rgba(16,185,129,.30) !important}
[data-sw-theme="dark"] .sw-sheet [style*="background: rgb(254, 242, 242)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *){background:rgba(239,68,68,.14) !important;border-color:rgba(239,68,68,.30) !important}
[data-sw-theme="dark"] .sw-sheet [style*="color: rgb(15, 23, 42)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-sheet [style*="color: rgb(30, 41, 59)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-sheet [style*="color: rgb(51, 65, 85)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *){color:#ececf1 !important}
[data-sw-theme="dark"] .sw-sheet [style*="color: rgb(71, 85, 105)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *){color:#d4d4d8 !important}
[data-sw-theme="dark"] .sw-sheet [style*="color: rgb(100, 116, 139)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *){color:#a1a1aa !important}
[data-sw-theme="dark"] .sw-sheet [style*="color: rgb(29, 78, 216)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *),
[data-sw-theme="dark"] .sw-sheet [style*="color: rgb(30, 58, 138)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *){color:#93c5fd !important}

/* ---- 11. 唯一 .sw-a4-paper 真纸张 / 真幻灯片不反色护栏（外围画布托盘切纯中性暗幕 #101012，纸页与 16:9 幻灯片保持所见即所得） ---- */
[data-sw-theme="dark"] .sw-ap-dialog,
[data-sw-theme="dark"] .sw-ap-canvas,
[data-sw-theme="dark"] .sw-be-pagegap,
[data-sw-theme="dark"] .sw-covdesk,
[data-sw-theme="dark"] .sw-covlib-main,
[data-sw-theme="dark"] .sw-fmt-prev,
[data-sw-theme="dark"] .sw-edpane-prev.is-paper-canvas,
[data-sw-theme="dark"] .sw-ppt-stage-single,
[data-sw-theme="dark"] .sw-ppt-stage-cont{
  background:#101012 !important;
}
[data-sw-theme="dark"] .sw-a4-paper,
[data-sw-theme="dark"] .sw-ap-pre-sheet{
  background:#ffffff !important;
  color:#111827 !important;
  color-scheme:light;
  --sw-bg:#ffffff;
  --sw-card:#ffffff;
  --sw-soft:#f8fafc;
  --sw-line:#e8e9ed;
  --sw-ink:#111827;
  --sw-mut:#6b7280;
  box-shadow:0 8px 30px rgba(0,0,0,.55),0 0 0 1px rgba(255,255,255,.10);
}
[data-sw-theme="dark"] .sw-a4-paper input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):not(.sw-tbl-fx-input),
[data-sw-theme="dark"] .sw-a4-paper textarea,
[data-sw-theme="dark"] .sw-a4-paper .sw-cov-edinput,
[data-sw-theme="dark"] .sw-a4-paper .sw-cov-edarea{
  background:transparent;
  color:#111827;
}
[data-sw-theme="dark"] .sw-a4-paper .sw-md-table th,
[data-sw-theme="dark"] .sw-a4-paper .sw-utbl-grid th:not(.sw-tbl-coord-th):not(.sw-tbl-coord-corner):not(.sw-tbl-coord-rn):not([style*="background-color"]){background:#f5f6f8;color:#111827;border-color:#d1d5db}
[data-sw-theme="dark"] .sw-a4-paper .sw-utbl-grid th:not(.sw-tbl-coord-th):not(.sw-tbl-coord-corner):not(.sw-tbl-coord-rn){color:#111827;border-color:#d1d5db}
[data-sw-theme="dark"] .sw-a4-paper .sw-md-table td,
[data-sw-theme="dark"] .sw-a4-paper .sw-utbl-grid td:not(.sw-tbl-coord-rn){color:#111827;border-color:#d1d5db}
[data-sw-theme="dark"] .sw-a4-paper .sw-md-table td:not([style*="background-color"]),
[data-sw-theme="dark"] .sw-a4-paper .sw-utbl-grid td:not(.sw-tbl-coord-rn):not([style*="background-color"]){background:#ffffff;color:#111827}
[data-sw-theme="dark"] .sw-a4-paper .sw-utbl-grid .sw-be-rich{color:inherit}
[data-sw-theme="dark"] .sw-a4-paper .sw-md-code{background:#f6f8fa;color:#111827;border-color:#e5e7eb}
[data-sw-theme="dark"] .sw-a4-paper code,
[data-sw-theme="dark"] .sw-a4-paper .sw-md code,
[data-sw-theme="dark"] .sw-a4-paper .sw-be code{background:#f3f4f6;color:#111827}
[data-sw-theme="dark"] .sw-a4-paper .sw-md-code code,
[data-sw-theme="dark"] .sw-a4-paper pre code,
[data-sw-theme="dark"] .sw-a4-paper .sw-md pre code,
[data-sw-theme="dark"] .sw-a4-paper .sw-be pre code{background:transparent;color:inherit}
[data-sw-theme="dark"] .sw-a4-paper .sw-be-empty{background:#f8fafc;border-color:#cbd5e1;color:#334155}
[data-sw-theme="dark"] .sw-a4-paper .sw-be-divider{color:#475569}
[data-sw-theme="dark"] .sw-a4-paper .sw-be-divider-line{border-top-color:#94a3b8}
[data-sw-theme="dark"] .sw-a4-paper .sw-be-divider.is-section .sw-be-divider-line{border-top-color:#93c5fd}
[data-sw-theme="dark"] .sw-a4-paper .sw-be-divider-pill{background:#f8fafc;border-color:#cbd5e1;color:#334155}
[data-sw-theme="dark"] .sw-a4-paper .sw-be-divider.is-section .sw-be-divider-pill{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
[data-sw-theme="dark"] .sw-a4-paper .sw-be-divider .sw-be-btn{color:#334155}
[data-sw-theme="dark"] .sw-a4-paper .sw-be-divider .sw-be-btn:hover:not(:disabled){background:#e2e8f0;border-color:#cbd5e1;color:#0f172a}
[data-sw-theme="dark"] .sw-a4-paper .sw-be-divider .sw-be-btn.danger{color:#dc2626}
[data-sw-theme="dark"] .sw-a4-paper .sw-be-divider .sw-be-btn.danger:hover:not(:disabled){background:#fee2e2;border-color:#fca5a5;color:#b91c1c}
[data-sw-theme="dark"] .sw-ppt-canvas,
[data-sw-theme="dark"] .sw-ppt-slide{
  color-scheme:light;
  box-shadow:0 10px 32px rgba(0,0,0,.60),0 0 0 1px rgba(255,255,255,.10);
}
/* 工程图/SVG 透明底衬白，防止暗色模式下深色线条看不清 */
[data-sw-theme="dark"] .sw-md-img,
[data-sw-theme="dark"] .sw-rl-img,
[data-sw-theme="dark"] .sw-imp-mdimg img,
[data-sw-theme="dark"] .sw-matview-box img{background:#ffffff}

/* 场景管理添加节列表与首页星标/分类暗色模式 */
[data-sw-theme="dark"] .sw-scned-picklist{background:#141416;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-dlg.is-starred{border-color:#2a2a2f;box-shadow:none}
[data-sw-theme="dark"] .sw-dlg.is-starred:hover{border-color:#3f3f46}
[data-sw-theme="dark"] .sw-dlg-star{color:#52525b}
[data-sw-theme="dark"] .sw-dlg-star:hover:not(:disabled){background:rgba(245,158,11,.14);color:#fbbf24}
[data-sw-theme="dark"] .sw-dlg-star.on{color:#fbbf24}
[data-sw-theme="dark"] .sw-dlg-star.on:hover:not(:disabled){background:rgba(245,158,11,.22);color:#fcd34d}
[data-sw-theme="dark"] .sw-dlg-cat{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.32);color:#93c5fd}
[data-sw-theme="dark"] .sw-dlg-cat:hover,[data-sw-theme="dark"] .sw-dlg-cat.on{background:rgba(59,130,246,.26);border-color:#60a5fa;color:#dbeafe}
[data-sw-theme="dark"] .sw-dlg-cat-add{border-color:#35353c;color:#9a9aa3}
[data-sw-theme="dark"] .sw-dlg-cat-add:hover{border-color:#60a5fa;background:#222227;color:#93c5fd}
[data-sw-theme="dark"] .sw-home-menu-tip{color:#9a9aa3;border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-home-menu-sep{background:#2a2a2f}
[data-sw-theme="dark"] .sw-home-menu-grp{color:#8e8e98}
[data-sw-theme="dark"] .sw-home-catchip{background:#1b1b1e;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-home-catchip:hover{background:#222227;border-color:#35353c;color:#ffffff}
[data-sw-theme="dark"] .sw-home-catchip.on{background:rgba(59,130,246,.18);border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-home-catchip.is-star.on{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.42);color:#fcd34d}
[data-sw-theme="dark"] .sw-home-catchip-cnt{color:#9a9aa3}
[data-sw-theme="dark"] .sw-cat-pick{background:#212125;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-cat-pick:hover:not(:disabled){background:rgba(59,130,246,.16);border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-cat-pick.on{background:rgba(59,130,246,.22);border-color:#60a5fa;color:#dbeafe}

/* 工作台助手搜索暗色模式适配 */
[data-sw-theme="dark"] .sw-im-search-clr{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-search-clr:hover{background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-im-side-hl{background:rgba(250,204,21,.26);color:#fef08a}
[data-sw-theme="dark"] .sw-im-hitbadge{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-im-findbar{background:var(--sw-pane-side);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-im-find-ico,[data-sw-theme="dark"] .sw-im-find-cnt{color:#a1a1aa}
[data-sw-theme="dark"] .sw-im-find-cnt.is-zero{color:#f87171}
[data-sw-theme="dark"] .sw-im-find-in{background:#111113;border-color:#35353c;color:#f4f4f6}
[data-sw-theme="dark"] .sw-im-find-in:focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(59,130,246,.18)}
[data-sw-theme="dark"] .sw-im-find-nav,[data-sw-theme="dark"] .sw-im-find-x{background:#212125;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-find-nav:hover:not(:disabled),[data-sw-theme="dark"] .sw-im-find-x:hover{background:#2c2c31;border-color:#46464f;color:#ffffff}

/* 双侧并排停靠态与首页独立分类分栏暗色模式（Prompt 565：统一底布壳 + 双悬浮圆角卡片） */
[data-sw-theme="dark"] .sw-im-mask.is-docked .sw-im-modal.is-docked{
  background:var(--sw-canvas);
  border:none;
  border-radius:0;
  box-shadow:none;
}
[data-sw-theme="dark"] .sw-im-mask.is-docked .sw-im-modal.is-docked.is-docked-left{
  background:var(--sw-canvas);
  border:none;
}
[data-sw-theme="dark"] .sw-im-modal.is-docked .sw-im-side{
  background:var(--sw-pane-main);
  border:1px solid var(--sw-hairline);
  border-radius:var(--sw-card-rad,12px);
  box-shadow:var(--sw-pane-shadow);
}
[data-sw-theme="dark"] .sw-im-modal.is-docked .sw-im-main{
  background:var(--sw-pane-main);
  border:1px solid var(--sw-hairline);
  border-radius:var(--sw-card-rad,12px);
  box-shadow:var(--sw-pane-shadow);
}
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap.sw-mgr-fullwrap,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap.sw-svge-over,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-fdm-sheet),
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-kb-sheet),
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-orig-sheet),
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap.sw-artedit-fullwrap,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-sheet-cmp),
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap.is-fullscreen,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-imp-overlay,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-rev-suboverlay.is-fullscreen,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-rev-suboverlay:has(>.sw-rev-diff-box),
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ap-mask,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ap-editmask,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ppt-mask,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-bill-mask{background:var(--sw-canvas);backdrop-filter:none}
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-imp-overlay,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ap-mask,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ppt-mask,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-bill-mask,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-rev-suboverlay{backdrop-filter:none;-webkit-backdrop-filter:none;transform:none;filter:none}
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-covlib-sheet,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-nlm-sheet,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-kb-sheet,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-kb-sheet.is-fullscreen,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-orig-sheet,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-orig-sheet.is-fullscreen,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-scned-sheet,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-fmt-sheet,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-pdeps-sheet.is-fullscreen,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-fdm-sheet,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-sheet-artedit,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.wide.sw-sheet-cmp,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap.sw-svge-over>.sw-sheet,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-imp-overlay>.sw-vc-modal,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-imp-overlay>.sw-imp-modal,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-imp-overlay>.sw-rev-modal,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-rev-suboverlay>.sw-rev-diff-box,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ap-mask>.sw-ap-dialog,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ap-mask>.sw-ap-dialog.is-fullscreen,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ap-editmask>.sw-ap-editbox,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ppt-mask>.sw-ppt-shell,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-bill-mask>.sw-bill-shell{border:1px solid var(--sw-hairline);border-radius:var(--sw-card-rad,12px);box-shadow:var(--sw-pane-shadow)}
[data-sw-theme="dark"] .sw-home-newcat-btn{color:#e4e4e7}
[data-sw-theme="dark"] .sw-home-catsec{background:transparent;border:none;box-shadow:none}
[data-sw-theme="dark"] .sw-home-catsec.is-cat-drop-before::before,[data-sw-theme="dark"] .sw-home-catsec.is-cat-drop-after::after{background:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,.22)}
[data-sw-theme="dark"] .sw-home-catsec.is-drop-target{background:rgba(59,130,246,.08);outline:1.5px dashed rgba(96,165,250,.55);outline-offset:8px}
[data-sw-theme="dark"] .sw-home-catsec-hd{background:transparent;border-bottom-color:#26262c}
[data-sw-theme="dark"] .sw-home-catsec-grip{color:#8e8e98}
[data-sw-theme="dark"] .sw-home-catsec-hd:hover .sw-home-catsec-grip,[data-sw-theme="dark"] .sw-home-catsec.is-cat-dragging .sw-home-catsec-grip{color:#e8e8ed}
[data-sw-theme="dark"] .sw-home-catsec.is-drop-target>.sw-home-catsec-hd{border-bottom-color:#60a5fa}
[data-sw-theme="dark"] .sw-home-catsec-title{color:#e8e8ed}
[data-sw-theme="dark"] .sw-home-catsec.is-uncat .sw-home-catsec-title{color:#b4b4be}
[data-sw-theme="dark"] .sw-home-catsec-chev{color:#8e8e98}
[data-sw-theme="dark"] .sw-home-catsec-tog:hover .sw-home-catsec-chev{color:#e8e8ed}
[data-sw-theme="dark"] .sw-home-catsec-cnt{background:transparent;color:#8e8e98}
[data-sw-theme="dark"] .sw-home-catsec-btn{background:transparent;border:none;color:#b4b4c0}
[data-sw-theme="dark"] .sw-home-catsec-btn:disabled{color:#666673;opacity:1}
[data-sw-theme="dark"] .sw-home-catsec-btn:hover:not(:disabled){background:rgba(255,255,255,.07);color:#f4f4f6}
[data-sw-theme="dark"] .sw-home-catsec-btn.is-muted:hover:not(:disabled){background:rgba(239,68,68,.16);color:#fca5a5}
[data-sw-theme="dark"] .sw-home-catsec-empty{background:rgba(27,27,30,.5);border-color:#32323a;color:#9a9aa3}
[data-sw-theme="dark"] .sw-home-cat-dropnew{background:transparent;border-color:#34343c;color:#9e9ea8}
[data-sw-theme="dark"] .sw-home-cat-dropnew:hover,[data-sw-theme="dark"] .sw-home-cat-dropnew:focus-visible{background:rgba(255,255,255,.04);border-color:#52525e;color:#e8e8ed}
[data-sw-theme="dark"] .sw-home-cat-dropnew.is-drop-target{background:rgba(59,130,246,.14);border-color:#60a5fa;color:#93c5fd}
[data-sw-theme="dark"] .sw-home-cat-dropnew-sub{color:#9a9aa3}
[data-sw-theme="dark"] .sw-catmgr-list{background:#141416;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-catmgr-row:hover{background:#212125}
[data-sw-theme="dark"] .sw-catmgr-row.on{background:rgba(59,130,246,.16)}
[data-sw-theme="dark"] .sw-catmgr-tag{background:rgba(59,130,246,.18);border-color:rgba(59,130,246,.34);color:#93c5fd}
[data-sw-theme="dark"] .sw-catmgr-tag.is-uncat{background:#232327;border-color:#35353c;color:#a1a1aa}
[data-sw-theme="dark"] .sw-catmgr-tag.is-other{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.34);color:#fcd34d}
[data-sw-theme="dark"] .sw-catmgr-err{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.32);color:#fca5a5}

/* ---- 首页待办栏深色模式适配 ---- */
[data-sw-theme="dark"] .sw-todo-swap-btn,[data-sw-theme="dark"] .sw-todo-collapse-btn{border-color:transparent;background:transparent;color:var(--sw-mut)}
[data-sw-theme="dark"] .sw-todo-swap-btn:hover,[data-sw-theme="dark"] .sw-todo-collapse-btn:hover{background:rgba(255,255,255,.07);border-color:transparent;color:#f4f4f6}
[data-sw-theme="dark"] .sw-todo-quickbar{background:#353538;border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-todo-quickbar:focus-within{border-color:#3b82f6;box-shadow:0 0 0 3px rgba(59,130,246,.16)}
[data-sw-theme="dark"] .sw-todo-opt-pill{color:#9a9aa6}
[data-sw-theme="dark"] .sw-todo-opt-pill:hover{background:rgba(255,255,255,.08);color:#f4f4f6}
[data-sw-theme="dark"] .sw-todo-opt-pill.has-val{background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.38);color:#93c5fd}
[data-sw-theme="dark"] .sw-todo-pop,[data-sw-theme="dark"] .sw-dt-pop{background:#2d2d2f;border-color:#45454a;box-shadow:0 16px 38px rgba(0,0,0,.48)}
[data-sw-theme="dark"] .sw-todo-pop-opt{color:#e4e4ea}
[data-sw-theme="dark"] .sw-todo-pop-opt:hover{background:#39393d}
[data-sw-theme="dark"] .sw-todo-pop-opt.on{background:rgba(59,130,246,.20);color:#93c5fd}
[data-sw-theme="dark"] .sw-dt-preset{background:#353538;border-color:#45454a;color:#e4e4ea}
[data-sw-theme="dark"] .sw-dt-preset:hover{border-color:#55555c}
[data-sw-theme="dark"] .sw-dt-preset.on{background:rgba(59,130,246,.22);border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-dt-title,[data-sw-theme="dark"] .sw-dt-day{color:#ececf1}
[data-sw-theme="dark"] .sw-dt-day:hover,[data-sw-theme="dark"] .sw-dt-navbtn:hover,[data-sw-theme="dark"] .sw-dt-timechip:hover{background:#39393d;color:#fff}
[data-sw-theme="dark"] .sw-dt-day.is-today{color:#60a5fa}
[data-sw-theme="dark"] .sw-dt-day.is-today::after{background:#60a5fa}
[data-sw-theme="dark"] .sw-dt-day.is-sel{background:#2563eb;color:#fff}
[data-sw-theme="dark"] .sw-dt-timesec,[data-sw-theme="dark"] .sw-dt-foot{border-top-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-dt-timein{background:#252528;border-color:#45454a;color:#ececf1;color-scheme:dark}
[data-sw-theme="dark"] .sw-dt-timechip{border-color:#45454a;color:#9a9aa6}
[data-sw-theme="dark"] .sw-dt-timechip.on{background:rgba(59,130,246,.22);border-color:rgba(96,165,250,.4);color:#93c5fd}
[data-sw-theme="dark"] .sw-todo-card{background:#353538;border-color:var(--sw-hairline);box-shadow:none}
[data-sw-theme="dark"] .sw-todo-empty{color:var(--sw-mut)}
[data-sw-theme="dark"] .sw-todo-item{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-todo-item:hover{background:#3d3d41}
[data-sw-theme="dark"] .sw-todo-chk{background:#2d2d2f;border-color:#63636e}
[data-sw-theme="dark"] .sw-todo-item.is-done .sw-todo-chk{background:#2563eb;border-color:#2563eb}
[data-sw-theme="dark"] .sw-todo-text{color:#ececf1}
[data-sw-theme="dark"] .sw-todo-item.is-done .sw-todo-text{color:#6e6e7a}
[data-sw-theme="dark"] .sw-todo-edit-in{background:#252528;border-color:#3b82f6;color:#f4f4f6}
[data-sw-theme="dark"] .sw-todo-proj-chip{background:#2b2b2f;border-color:#45454c;color:#b8b8c2}
[data-sw-theme="dark"] .sw-todo-proj-chip:hover:not(:disabled){background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.38);color:#93c5fd}
[data-sw-theme="dark"] .sw-todo-due{background:#2b2b2f;border-color:#45454c;color:#b8b8c2}
[data-sw-theme="dark"] .sw-todo-due:hover{border-color:#585862;color:#f4f4f6}
[data-sw-theme="dark"] .sw-todo-due.is-today{background:rgba(245,158,11,.16);color:#fbbf24}
[data-sw-theme="dark"] .sw-todo-due.is-overdue{background:rgba(239,68,68,.16);color:#f87171}
[data-sw-theme="dark"] .sw-todo-row-acts{background:rgba(45,45,47,.94);border-color:#45454a;box-shadow:0 2px 10px rgba(0,0,0,.35)}
[data-sw-theme="dark"] .sw-todo-icbtn:hover{background:rgba(255,255,255,.08);color:#f4f4f6}
[data-sw-theme="dark"] .sw-todo-icbtn.on{color:#60a5fa}
[data-sw-theme="dark"] .sw-todo-foot{background:#2f2f32;border-top-color:var(--sw-hairline);color:var(--sw-mut)}
[data-sw-theme="dark"] .sw-todo-foot-tag{background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.35);color:#93c5fd}
[data-sw-theme="dark"] .sw-todo-foot-proj{color:#ececf1}
[data-sw-theme="dark"] .sw-todo-foot-proj:hover{color:#93c5fd}
[data-sw-theme="dark"] .sw-todo-foot-pgbtn{background:#26262e;border-color:#353540;color:#a1a1ad}
[data-sw-theme="dark"] .sw-todo-foot-pgbtn:hover{border-color:#4b4b57;color:#f4f4f6}
[data-sw-theme="dark"] .sw-todo-sugbtn{color:#60a5fa}
[data-sw-theme="dark"] .sw-todo-sugbtn:hover{background:rgba(59,130,246,.16)}
[data-sw-theme="dark"] .sw-todo-sugbtn.is-pill{background:#24242c;border-color:rgba(96,165,250,.4);color:#93c5fd}
[data-sw-theme="dark"] .sw-todo-sugbtn.is-pill:hover{background:rgba(59,130,246,.22);border-color:#60a5fa}
[data-sw-theme="dark"] .sw-dlg-todo-badge{background:rgba(59,130,246,.16);border-color:rgba(96,165,250,.34);color:#93c5fd}
[data-sw-theme="dark"] .sw-dlg-todo-add{background:#23232a;border-color:#32323c;color:#a1a1ad}
[data-sw-theme="dark"] .sw-dlg-todo-add:hover{background:rgba(59,130,246,.18);border-color:#60a5fa;color:#dbeafe}
[data-sw-theme="dark"] .sw-todo-drawer{background:#141417;border-left-color:#2a2a32}
[data-sw-theme="dark"] .sw-todo-drawer-mask.is-left>.sw-todo-drawer{border-right-color:#2a2a32}
[data-sw-theme="dark"] .sw-swipe-back-pill{background:rgba(36,36,44,.94);color:#f4f4f6;border-color:rgba(255,255,255,.18);box-shadow:0 10px 28px rgba(0,0,0,.5)}
[data-sw-theme="dark"] .sw-swipe-back-pill.is-ready{background:rgba(59,130,246,.95);border-color:rgba(147,197,253,.62);color:#ffffff;box-shadow:0 10px 28px rgba(37,99,235,.42)}
[data-sw-theme="dark"] .sw-ftpl-top{background:#1b1b1f;border-color:#2c2c34}
[data-sw-theme="dark"] .sw-ftpl-insmenu{background:#1c1c21;border-color:#32323c;box-shadow:0 12px 32px rgba(0,0,0,.5)}
[data-sw-theme="dark"] .sw-ftpl-institle,[data-sw-theme="dark"] .sw-ftpl-blbl,[data-sw-theme="dark"] .sw-ftpl-ailbl,[data-sw-theme="dark"] .sw-ftpl-aisummary,[data-sw-theme="dark"] .sw-ftpl-empty-sub,[data-sw-theme="dark"] .sw-ftpl-prev-aiguide{color:#a1a1aa}
[data-sw-theme="dark"] .sw-ftpl-insitem,[data-sw-theme="dark"] .sw-ftpl-insfull,[data-sw-theme="dark"] .sw-ftpl-bact{background:#232329;border-color:#353540;color:#e4e4e7}
[data-sw-theme="dark"] .sw-ftpl-insitem:hover,[data-sw-theme="dark"] .sw-ftpl-insfull:hover,[data-sw-theme="dark"] .sw-ftpl-bact:hover:not(:disabled){background:#2c2c34;border-color:#60a5fa;color:#93c5fd}
[data-sw-theme="dark"] .sw-ftpl-insitem.is-ai,[data-sw-theme="dark"] .sw-ftpl-insfull.is-ai{background:rgba(124,58,237,.18);border-color:rgba(167,139,250,.38);color:#ddd6fe}
[data-sw-theme="dark"] .sw-ftpl-insitem.is-ai:hover,[data-sw-theme="dark"] .sw-ftpl-insfull.is-ai:hover{background:rgba(124,58,237,.28);border-color:#a78bfa;color:#f5f3ff}
[data-sw-theme="dark"] .sw-ftpl-varlist,[data-sw-theme="dark"] .sw-ftpl-empty,[data-sw-theme="dark"] .sw-ftpl-rawcard,[data-sw-theme="dark"] .sw-ftpl-prev-raw{background:#141418;border-color:#2e2e36}
[data-sw-theme="dark"] .sw-ftpl-varrow{color:#e4e4e7}
[data-sw-theme="dark"] .sw-ftpl-varrow:hover{background:rgba(59,130,246,.2);color:#93c5fd}
[data-sw-theme="dark"] .sw-ftpl-varkey,[data-sw-theme="dark"] .sw-ftpl-varval{color:#a1a1aa}
[data-sw-theme="dark"] .sw-ftpl-stat{background:#232329;border-color:#32323c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-ftpl-missbadge{background:rgba(217,119,6,.16);border-color:rgba(245,158,11,.42);color:#fcd34d}
[data-sw-theme="dark"] .sw-ftpl-canvas,[data-sw-theme="dark"] .sw-ftpl-prev-doc{background:#16161a;border-color:#2c2c34;color:#e4e4e7}
[data-sw-theme="dark"] .sw-ftpl-blk:hover{border-color:#2e2e38;background:#1c1c22}
[data-sw-theme="dark"] .sw-ftpl-blk.active{border-color:#3b82f6;background:#19191f}
[data-sw-theme="dark"] .sw-ftpl-bbar{border-bottom-color:#2a2a33}
[data-sw-theme="dark"] .sw-ftpl-hd-view,[data-sw-theme="dark"] .sw-ftpl-hd-in,[data-sw-theme="dark"] .sw-ftpl-p-view,[data-sw-theme="dark"] .sw-ftpl-empty-t,[data-sw-theme="dark"] .sw-ftpl-aititle,[data-sw-theme="dark"] .sw-ftpl-prev-hd{color:#f4f4f6}
[data-sw-theme="dark"] .sw-ftpl-hd-tag{background:#26262e;color:#a1a1aa}
[data-sw-theme="dark"] .sw-ftpl-p-ta,[data-sw-theme="dark"] .sw-ftpl-raw-ta,[data-sw-theme="dark"] .sw-ftpl-aita{background:#141418;border-color:#353540;color:#f4f4f6}
[data-sw-theme="dark"] .sw-ftpl-varpill{background:rgba(59,130,246,.2);border-bottom-color:#60a5fa;color:#93c5fd}
[data-sw-theme="dark"] .sw-ftpl-varpill.is-ph{background:rgba(59,130,246,.22);border-color:rgba(96,165,250,.45)}
[data-sw-theme="dark"] .sw-ftpl-varpill.is-missing{background:rgba(217,119,6,.18);border-bottom-color:#fbbf24;color:#fcd34d}
[data-sw-theme="dark"] .sw-ftpl-aichip,[data-sw-theme="dark"] .sw-ftpl-prev-aichip{background:rgba(124,58,237,.22);border-color:rgba(167,139,250,.45);color:#ddd6fe}
[data-sw-theme="dark"] .sw-ftpl-aichip:hover{background:rgba(124,58,237,.34);border-color:#a78bfa;color:#f5f3ff}
[data-sw-theme="dark"] .sw-ftpl-aicard,[data-sw-theme="dark"] .sw-ftpl-aimodal,[data-sw-theme="dark"] .sw-ftpl-prev-aiblock{background:rgba(124,58,237,.12);border-color:rgba(167,139,250,.36)}
[data-sw-theme="dark"] .sw-ftpl-aimodal-h{color:#e9d5ff}
[data-sw-theme="dark"] .sw-ftpl-aibadge,[data-sw-theme="dark"] .sw-ftpl-aideps{background:rgba(124,58,237,.28);color:#ddd6fe}
[data-sw-theme="dark"] .sw-ftpl-tbl{background:#18181d}
[data-sw-theme="dark"] .sw-ftpl-tbl th,[data-sw-theme="dark"] .sw-ftpl-tbl td{border-color:#32323c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-ftpl-tbl th{background:#23232a;color:#f4f4f6}
[data-sw-theme="dark"] .sw-ftpl-tbl th:hover,[data-sw-theme="dark"] .sw-ftpl-tbl td:hover{background:#202028}
[data-sw-theme="dark"] .sw-ftpl-tbl th.is-editing,[data-sw-theme="dark"] .sw-ftpl-tbl td.is-editing{background:rgba(37,99,235,.18);outline-color:#60a5fa}
[data-sw-theme="dark"] .sw-ftpl-cell-ta{color:#f4f4f6}
[data-sw-theme="dark"] .sw-ftpl-card{background:#18181d;border-color:#2c2c34}
[data-sw-theme="dark"] .sw-ftpl-card-h{background:#1f1f26;border-bottom-color:#2c2c34}
[data-sw-theme="dark"] .sw-ftpl-card-body:hover{background:#1e1e25}
[data-sw-theme="dark"] .sw-ftpl-card-empty{color:#a1a1aa}
[data-sw-theme="dark"] .sw-ftpl-card-fade{background:linear-gradient(to bottom,rgba(24,24,29,0),#18181d)}
[data-sw-theme="dark"] .sw-ftpl-dirtystat{background:#26262e;color:#a1a1aa}
[data-sw-theme="dark"] .sw-ftpl-dirtystat.is-dirty{background:rgba(59,130,246,.22);color:#93c5fd}
[data-sw-theme="dark"] .sw-ftpl-msub{background:#1f1f25;border-bottom-color:#2c2c34}
[data-sw-theme="dark"] .sw-ftpl-okbar{background:rgba(22,163,74,.16);border-color:rgba(74,222,128,.36);color:#86efac}
[data-sw-theme="dark"] .sw-ftpl-stage{background:#111115}
[data-sw-theme="dark"] .sw-ftpl-paper{background:#ffffff;border-color:#32323c;color:#111827;box-shadow:0 10px 32px rgba(0,0,0,.45)}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-hd-view,[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-hd-in,[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-p-view,[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-prev-hd,[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-prev-p,[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-aititle{color:#111827}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-blk:hover{background:#f4f4f5;border-color:#d4d4d8}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-blk.active{background:#ffffff;border-color:#2563eb}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-p-ta,[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-raw-ta,[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-aita,[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-cell-ta{background:#ffffff;color:#111827;border-color:#d4d4d8}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-tbl{background:#ffffff}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-tbl th{background:var(--sw-ftpl-th-bg,#f4f4f5);color:#111827;border-color:#d4d4d8}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-tbl td{color:#18181b;border-color:#d4d4d8}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-bact{background:#ffffff;color:#18181b;border-color:#d4d4d8}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-empty{background:#f4f4f5;border-color:#d4d4d8}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-empty-t{color:#18181b}
[data-sw-theme="dark"] .sw-ftpl-popmenu{background:#1c1c21;border-color:#32323c;color:#ececf1;box-shadow:0 14px 38px rgba(0,0,0,.55)}
[data-sw-theme="dark"] .sw-ap-draft-pill{color:#93c5fd;background:rgba(59,130,246,.16);border-color:rgba(96,165,250,.32)}
[data-sw-theme="dark"] .sw-ap-draft-pill.has-del{color:#fca5a5;background:rgba(220,38,38,.20);border-color:rgba(248,113,113,.38)}
[data-sw-theme="dark"] .sw-ap-delguard-title{color:#f87171}
[data-sw-theme="dark"] .sw-ap-delguard-warn{background:rgba(220,38,38,.16);border-color:rgba(248,113,113,.34);color:#fecaca}
[data-sw-theme="dark"] .sw-ap-delguard-block{background:#991b1b;color:#fff}
[data-sw-theme="dark"] .sw-ap-delguard-list{background:#141418;border-color:#2e2e36}
[data-sw-theme="dark"] .sw-ap-delguard-row{border-bottom-color:#26262e;color:#e4e4e7}
[data-sw-theme="dark"] .sw-ap-delguard-row.is-doing{background:rgba(220,38,38,.16)}
[data-sw-theme="dark"] .sw-ap-delguard-kind{background:#23232a;border-color:#3a3a44;color:#d4d4d8}
[data-sw-theme="dark"] .sw-ap-delguard-kind.kind-module{background:rgba(220,38,38,.18);border-color:rgba(248,113,113,.36);color:#fca5a5}
[data-sw-theme="dark"] .sw-ap-delguard-kind.kind-figure{background:rgba(139,92,246,.18);border-color:rgba(167,139,250,.36);color:#c4b5fd}
[data-sw-theme="dark"] .sw-ap-delguard-badge.is-conf{background:rgba(16,185,129,.16);border-color:rgba(52,211,153,.32);color:#6ee7b7}
[data-sw-theme="dark"] .sw-ap-delguard-badge.is-body{background:rgba(59,130,246,.16);border-color:rgba(96,165,250,.32);color:#93c5fd}
[data-sw-theme="dark"] .sw-ap-delguard-chk{background:rgba(220,38,38,.14);border-color:rgba(248,113,113,.36);color:#fecaca}

/* Prompt 388：项目级「依赖配置」弹窗与基本信息依赖行暗色模式 */
[data-sw-theme="dark"] .sw-pdeps-infpill{background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.36);color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-infpill.is-missing{background:rgba(220,38,38,.18);border-color:rgba(248,113,113,.38);color:#fca5a5}
[data-sw-theme="dark"] .sw-pdeps-dirtypill{background:rgba(245,158,11,.18);border-color:rgba(245,158,11,.38);color:#fcd34d}
[data-sw-theme="dark"] .sw-pdeps-banners,
[data-sw-theme="dark"] .sw-pdeps-ltop,
[data-sw-theme="dark"] .sw-pdeps-sticky,
[data-sw-theme="dark"] .sw-pdeps-waves-hd{background:#1b1b1e;border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-pdeps-left{background:var(--sw-pane-side);border-right-color:var(--sw-line);border-bottom-color:var(--sw-line)}
[data-sw-theme="dark"] .sw-pdeps-tree{background:var(--sw-pane-side)}
[data-sw-theme="dark"] .sw-pdeps-kids{border-left-color:#2c2c34}
[data-sw-theme="dark"] .sw-pdeps-fbtn{background:#212125;border-color:#35353c;color:#c4c4cc}
[data-sw-theme="dark"] .sw-pdeps-fbtn:hover{background:#2a2a31;border-color:#4b4b57;color:#f4f4f6}
[data-sw-theme="dark"] .sw-pdeps-fbtn.on{background:rgba(59,130,246,.2);border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-searchclr{color:#9a9aa3}
[data-sw-theme="dark"] .sw-pdeps-searchclr:hover{background:#2c2c31;color:#fff}
[data-sw-theme="dark"] .sw-pdeps-row.is-mod.lv-0{background:#212126;color:#f4f4f6}
[data-sw-theme="dark"] .sw-pdeps-row.is-mod.lv-sub{color:#e4e4e7}
[data-sw-theme="dark"] .sw-pdeps-row.is-task{color:#d4d4d8}
[data-sw-theme="dark"] .sw-pdeps-row:hover{background:#24242a}
[data-sw-theme="dark"] .sw-pdeps-row.is-mod.lv-0:hover{background:#2a2a32}
[data-sw-theme="dark"] .sw-pdeps-row.on,
[data-sw-theme="dark"] .sw-pdeps-row.is-mod.lv-0.on{background:rgba(59,130,246,.18);box-shadow:inset 2.5px 0 0 #60a5fa;color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-row.on .sw-pdeps-rt,
[data-sw-theme="dark"] .sw-pdeps-row.on .sw-pdeps-num{color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-caret{color:#9a9aa3}
[data-sw-theme="dark"] .sw-pdeps-caret:hover{background:rgba(59,130,246,.2);color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-bullet{background:#52525b}
[data-sw-theme="dark"] .sw-pdeps-num,
[data-sw-theme="dark"] .sw-pdeps-cnt,
[data-sw-theme="dark"] .sw-pdeps-candnum{color:#9a9aa3}
[data-sw-theme="dark"] .sw-pdeps-depbadge.has{background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.36);color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-depbadge.none{background:#23232a;border-color:#353540;color:#9a9aa3}
[data-sw-theme="dark"] .sw-pdeps-depbadge.is-miss{background:rgba(220,38,38,.18);border-color:rgba(248,113,113,.38);color:#fca5a5}
[data-sw-theme="dark"] .sw-pdeps-main,
[data-sw-theme="dark"] .sw-pdeps-sync{background:var(--sw-pane-main)}
[data-sw-theme="dark"] .sw-pdeps-waves{background:#121215}
[data-sw-theme="dark"] .sw-pdeps-sticky-t,
[data-sw-theme="dark"] .sw-pdeps-waves-sum{color:#f4f4f6}
[data-sw-theme="dark"] .sw-pdeps-sticky-num{color:#60a5fa}
[data-sw-theme="dark"] .sw-pdeps-modtag{background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.36);color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-card,
[data-sw-theme="dark"] .sw-pdeps-wavecard{background:#1b1b1e;border-color:#2a2a2f;box-shadow:none}
[data-sw-theme="dark"] .sw-pdeps-card-h,
[data-sw-theme="dark"] .sw-pdeps-wavecard-h{background:#212126;border-bottom-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-pdeps-card-cnt{color:#b4b4bd}
[data-sw-theme="dark"] .sw-pdeps-wavecard.is-cycle{border-color:rgba(248,113,113,.45)}
[data-sw-theme="dark"] .sw-pdeps-wavecard.is-cycle .sw-pdeps-wavecard-h{background:rgba(220,38,38,.14);border-bottom-color:rgba(248,113,113,.32)}
[data-sw-theme="dark"] .sw-pdeps-wavecard.is-cycle .sw-pdeps-wavesub{color:#fca5a5}
[data-sw-theme="dark"] .sw-pdeps-pill{background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.36);color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-pill.is-missing{background:rgba(220,38,38,.18);border-color:rgba(248,113,113,.38);color:#fca5a5}
[data-sw-theme="dark"] .sw-pdeps-pill.is-down{background:#23232a;border-color:#353540;color:#e4e4e7}
[data-sw-theme="dark"] .sw-pdeps-pill.is-down:hover{background:rgba(59,130,246,.18);border-color:#60a5fa;color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-onlychk{color:#d4d4d8}
[data-sw-theme="dark"] .sw-pdeps-candlist,
[data-sw-theme="dark"] .sw-pdeps-batchlist{background:#141417;border-color:#2e2e36}
[data-sw-theme="dark"] .sw-pdeps-candrow,
[data-sw-theme="dark"] .sw-pdeps-batchinfo{color:#e4e4e7}
[data-sw-theme="dark"] .sw-pdeps-candrow:hover,
[data-sw-theme="dark"] .sw-pdeps-batchrow:hover{background:#212127}
[data-sw-theme="dark"] .sw-pdeps-candrow.is-checked{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-candrow.is-cycle{background:#18181c;color:#8e8e98}
[data-sw-theme="dark"] .sw-pdeps-candmod,
[data-sw-theme="dark"] .sw-pdeps-wavenode-dep{background:#24242b;color:#a1a1aa}
[data-sw-theme="dark"] .sw-pdeps-cycletag{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.36);color:#fcd34d}
[data-sw-theme="dark"] .sw-pdeps-batchstat{background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.36);color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-wavenode{background:#212126;border-color:#32323c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-pdeps-wavenode:hover{background:rgba(59,130,246,.18);border-color:#60a5fa;color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-wavenode.is-dirty{background:rgba(245,158,11,.14);border-color:rgba(245,158,11,.38)}
[data-sw-theme="dark"] .sw-pdeps-foot-stat.is-dirty{color:#fcd34d}
[data-sw-theme="dark"] .sw-pdeps-foot-err{color:#f87171}

/* Prompt 393：工作台「技能管理」弹窗暗色模式 */
[data-sw-theme="dark"] .sw-skm-seg{background:#141416;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-skm-seg-btn{color:#a1a1aa}
[data-sw-theme="dark"] .sw-skm-seg-btn:hover{background:#232329;color:#f4f4f6}
[data-sw-theme="dark"] .sw-skm-seg-btn.on{background:#2c2c34;color:#93c5fd;box-shadow:none}
[data-sw-theme="dark"] .sw-skm-search-clr{color:#9a9aa3}
[data-sw-theme="dark"] .sw-skm-search-clr:hover{background:#2c2c31;color:#fff}
[data-sw-theme="dark"] .sw-skm-strat{color:#b4b4bd}
[data-sw-theme="dark"] .sw-skm-batchbar{background:rgba(59,130,246,.16);border-color:rgba(96,165,250,.34)}
[data-sw-theme="dark"] .sw-skm-batch-cnt{color:#93c5fd}
[data-sw-theme="dark"] .sw-skm-empty{background:#1b1b1e;border-color:#2a2a2f;color:#9a9aa3}
[data-sw-theme="dark"] .sw-skm-card{background:#1b1b1e;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-skm-card:hover{border-color:#3a3a44}
[data-sw-theme="dark"] .sw-skm-card.is-checked{background:#222633;border-color:#3b82f6;box-shadow:inset 3px 0 0 #60a5fa}
[data-sw-theme="dark"] .sw-skm-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-skm-id{background:#24242b;border-color:#353540;color:#d4d4d8}
[data-sw-theme="dark"] .sw-skm-badge.is-asset{background:rgba(16,185,129,.16);border-color:rgba(52,211,153,.34);color:#6ee7b7}
[data-sw-theme="dark"] .sw-skm-badge.is-both{background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.36);color:#93c5fd}
[data-sw-theme="dark"] .sw-skm-badge.is-host{background:#24242b;border-color:#3a3a44;color:#b4b4bd}
[data-sw-theme="dark"] .sw-skm-desc{color:#b4b4bd}
[data-sw-theme="dark"] .sw-skm-desc.is-empty{color:#71717a}
[data-sw-theme="dark"] .sw-skm-meta{color:#9a9aa3}
[data-sw-theme="dark"] .sw-skm-dot{color:#52525b}
[data-sw-theme="dark"] .sw-mini.sw-skm-delbtn{background:#232327;border-color:rgba(248,113,113,.38);color:#fca5a5}
[data-sw-theme="dark"] .sw-mini.sw-skm-delbtn:hover:not(:disabled){background:rgba(220,38,38,.20);border-color:rgba(248,113,113,.6);color:#fecaca}
[data-sw-theme="dark"] .sw-skm-delconfirm{background:rgba(220,38,38,.14);border-top-color:rgba(248,113,113,.32)}
[data-sw-theme="dark"] .sw-skm-delconfirm-txt{color:#fecaca}
[data-sw-theme="dark"] .sw-skm-files{background:#151518;border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-skm-files-msg{color:#9a9aa3}
[data-sw-theme="dark"] .sw-skm-files-err{color:#fca5a5}
[data-sw-theme="dark"] .sw-skm-file-row:hover{background:#212127}
[data-sw-theme="dark"] .sw-skm-file-rel{color:#e4e4e7}
[data-sw-theme="dark"] .sw-skm-file-sz{color:#9a9aa3}
/* 目录树专属前置「封面」项 & 右侧「封面」工作区面板暗色适配 */
[data-sw-theme="dark"] .sw-node-cover.is-standalone{background:transparent;border:none}
[data-sw-theme="dark"] .sw-node-cover.is-standalone:hover{background:rgba(255,255,255,.055)}
[data-sw-theme="dark"] .sw-node-cover.is-standalone.on{background:rgba(255,255,255,.09);box-shadow:inset 2px 0 0 #3b82f6;color:#f4f4f6}
[data-sw-theme="dark"] .sw-node-cover .sw-nt{color:#ececf1}
[data-sw-theme="dark"] .sw-covpanel-src{background:#232327;color:#d4d4d8;border-color:transparent}
[data-sw-theme="dark"] .sw-covpanel-src.is-project{background:rgba(59,130,246,.16);color:#93c5fd;border-color:transparent}
[data-sw-theme="dark"] .sw-covpanel-src.is-library{background:rgba(16,185,129,.16);color:#6ee7b7;border-color:transparent}
[data-sw-theme="dark"] .sw-covpanel-name{color:#a1a1aa}
[data-sw-theme="dark"] .sw-cov-seg{background:rgba(255,255,255,.055);border-color:transparent}
[data-sw-theme="dark"] .sw-cov-seg>.sw-mini{background:transparent;color:#a1a1aa}
[data-sw-theme="dark"] .sw-cov-seg>.sw-mini:hover:not(:disabled){color:#ececf1;background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-cov-seg>.sw-mini.on{background:#3b3b40;color:#f4f4f6;box-shadow:none}
[data-sw-theme="dark"] .sw-covpanel .sw-panel-h-acts .sw-covpanel-sel{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-covpanel .sw-panel-h-acts .sw-covpanel-sel:hover:not(:disabled){background:rgba(255,255,255,.10);color:#ffffff}
[data-sw-theme="dark"] .sw-covpanel .sw-panel-h-acts .sw-covpanel-sel.is-open{background:rgba(255,255,255,.10);border-color:rgba(96,165,250,.45);color:#ffffff}
[data-sw-theme="dark"] .sw-covpanel .sw-panel-h-acts .sw-covpanel-sel.is-staged{border-color:#60a5fa;background:rgba(59,130,246,.16);color:#bfdbfe}
[data-sw-theme="dark"] .sw-covpanel-sel-caret{color:#9a9aa3}
[data-sw-theme="dark"] .sw-covpanel-selmenu{background:#1b1b1e;border-color:#35353c;color:#ececf1;box-shadow:0 14px 34px rgba(0,0,0,.64)}
[data-sw-theme="dark"] .sw-covpanel-selopt{color:#e4e4e7}
[data-sw-theme="dark"] .sw-covpanel-selopt:hover{background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-covpanel-selopt.on{background:#26262b;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-covpanel-selopt-chk{color:#60a5fa}
[data-sw-theme="dark"] .sw-covpanel-warnpill{background:rgba(245,158,11,.14);border-color:rgba(251,191,36,.34);color:#fde68a}
[data-sw-theme="dark"] .sw-covpanel-warnpill:hover,[data-sw-theme="dark"] .sw-covpanel-warnpill.on{background:rgba(245,158,11,.24);border-color:rgba(251,191,36,.55)}
[data-sw-theme="dark"] .sw-covpanel-warnpop{background:#1b1b1e;border-color:rgba(251,191,36,.38);color:#ececf1;box-shadow:0 12px 32px rgba(0,0,0,.5)}
[data-sw-theme="dark"] .sw-covpanel-warnpop-h{background:rgba(245,158,11,.14);border-color:rgba(251,191,36,.28);color:#fde68a}
[data-sw-theme="dark"] .sw-covpanel-warnpop-list{color:#fde68a}
[data-sw-theme="dark"] .sw-panel-b.sw-covpanel-body{background:#222224}
[data-sw-theme="dark"] .sw-covpanel-canvas .sw-covdesk{background:transparent !important;border:none;border-radius:0}
[data-sw-theme="dark"] .sw-covpanel-empty{background:#1b1b1e;border-color:#2a2a2f;color:#9a9aa3}
[data-sw-theme="dark"] .sw-covpanel-empty-t{color:#f4f4f6}
[data-sw-theme="dark"] .sw-vc-leaf-cover{background:#1b1b1e;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-vc-leaf-cover.on{background:#222633;border-color:#3b82f6}
[data-sw-theme="dark"] .sw-vc-cov-reader-b,[data-sw-theme="dark"] .sw-vc-covcmp-grid,[data-sw-theme="dark"] .sw-vc-covcmp-pane-b{background:#141416}
[data-sw-theme="dark"] .sw-vc-covcmp-pane,[data-sw-theme="dark"] .sw-vc-covcmp-pane-h{background:#1b1b1e;border-color:#2a2a2f}

/* Prompt 458-补：在线表格编辑弹窗深色模式 */
[data-sw-theme="dark"] .sw-xlsx-fxbar{background:#1b1b1e;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-xlsx-fxcoord{background:#212125;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-xlsx-fxtag{color:#9a9aa3}
[data-sw-theme="dark"] .sw-xlsx-fxinput{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-xlsx-fxinput:focus{border-color:#60a5fa;background:#111113;box-shadow:0 0 0 2px rgba(96,165,250,.22)}
[data-sw-theme="dark"] .sw-xlsx-stage,
[data-sw-theme="dark"] .sw-xlsx-gridwrap{background:#18181b;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-xlsx-corner,
[data-sw-theme="dark"] .sw-xlsx-colhd,
[data-sw-theme="dark"] .sw-xlsx-rowhd{background:#212125;border-color:#2a2a2f;color:#a1a1aa}
[data-sw-theme="dark"] .sw-xlsx-corner::after{border-color:transparent transparent #71717a transparent}
[data-sw-theme="dark"] .sw-xlsx-corner:hover,
[data-sw-theme="dark"] .sw-xlsx-colhd:hover,
[data-sw-theme="dark"] .sw-xlsx-rowhd:hover{background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-xlsx-corner:hover::after{border-color:transparent transparent #a1a1aa transparent}
[data-sw-theme="dark"] .sw-xlsx-corner.is-sel,
[data-sw-theme="dark"] .sw-xlsx-colhd.is-sel,
[data-sw-theme="dark"] .sw-xlsx-rowhd.is-sel{background:rgba(59,130,246,.20);color:#93c5fd}
[data-sw-theme="dark"] .sw-xlsx-corner.is-sel::after{border-color:transparent transparent #60a5fa transparent}
[data-sw-theme="dark"] .sw-xlsx-cell{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-xlsx-cell.is-formula:not(.has-fill):not(.is-dirty){background:rgba(59,130,246,.10)}
[data-sw-theme="dark"] .sw-xlsx-cell.is-dirty:not(.has-fill){background:rgba(245,158,11,.16)}
[data-sw-theme="dark"] .sw-xlsx-cell.is-sel{outline-color:#60a5fa}
[data-sw-theme="dark"] .sw-xlsx-cell.is-in-range{box-shadow:inset 0 0 0 999px rgba(96,165,250,.18)}
[data-sw-theme="dark"] .sw-xlsx-inline-in{background:#141416;color:#ececf1}
[data-sw-theme="dark"] .sw-xlsx-tabs{background:#18181b;border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-xlsx-tab{color:#a1a1aa}
[data-sw-theme="dark"] .sw-xlsx-tab:hover:not(.on){background:#232329;color:#f4f4f6}
[data-sw-theme="dark"] .sw-xlsx-tab.on{background:#24242b;color:#93c5fd;border-left-color:#2a2a2f;border-right-color:#2a2a2f;box-shadow:inset 0 -2px 0 #60a5fa}

/* Prompt 467：节点「直出脚本」编辑器与试运行结果面板深色模式 */
[data-sw-theme="dark"] .sw-sheet textarea.sw-script-code,
[data-sw-theme="dark"] .sw-script-code{background:#16161a;color:#e4e4e7;border-color:#2e2e36}
[data-sw-theme="dark"] .sw-sheet textarea.sw-script-code:focus,
[data-sw-theme="dark"] .sw-script-code:focus{background:#111114;border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.22)}
[data-sw-theme="dark"] .sw-script-syncbar{background:rgba(59,130,246,.14);border-color:rgba(96,165,250,.34);color:#bfdbfe}
[data-sw-theme="dark"] .sw-script-result{background:#18181c;border-color:#2e2e36;color:#e4e4e7}
[data-sw-theme="dark"] .sw-script-result.is-ok{background:rgba(16,185,129,.10);border-color:rgba(52,211,153,.32)}
[data-sw-theme="dark"] .sw-script-result.is-err{background:rgba(239,68,68,.10);border-color:rgba(248,113,113,.34)}
[data-sw-theme="dark"] .sw-script-resbadge.is-ok{background:rgba(16,185,129,.20);color:#6ee7b7}
[data-sw-theme="dark"] .sw-script-resbadge.is-err{background:rgba(239,68,68,.20);color:#fca5a5}
[data-sw-theme="dark"] .sw-script-resmeta{color:#a1a1aa}
[data-sw-theme="dark"] .sw-script-reserrmsg{color:#fca5a5}
[data-sw-theme="dark"] .sw-script-subh{color:#d4d4d8}
[data-sw-theme="dark"] .sw-script-pre{background:#141418;border-color:#2e2e36;color:#e4e4e7}
[data-sw-theme="dark"] .sw-script-pre.is-log{background:#18181d;color:#d4d4d8}
[data-sw-theme="dark"] .sw-nlm-ktag.is-script{background:rgba(139,92,246,.18);color:#c4b5fd;border-color:rgba(167,139,250,.32)}

/* Prompt 505：插件配置【AI 模型配置】页签深色模式高对比度补齐 */
[data-sw-theme="dark"] .sw-pcfg-model-row:hover{background:#202025}
[data-sw-theme="dark"] .sw-pcfg-model-reset{background:#232329;border-color:#3a3a44;color:#e4e4e7}
[data-sw-theme="dark"] .sw-pcfg-model-reset:hover:not(:disabled){background:#2d2d35;border-color:#52525e;color:#ffffff}

/* 合稿全文预览光标锚点 1.2s 脉冲高亮深色模式兼容 */
[data-sw-theme="dark"] .sw-ap-anchor-pulse:not(.sw-ap-page){animation:sw-ap-anchor-pulse-kf 1.2s ease-out both}
[data-sw-theme="dark"] .sw-ap-page.sw-ap-anchor-pulse{animation:sw-ap-page-anchor-pulse-kf 1.2s ease-out both}
`
  .replaceAll('__SW_DARK_CANVAS__', DARK_CANVAS)
  .replaceAll('__SW_DARK_PANE_SIDE__', DARK_SURFACE.paneSide)
  .replaceAll('__SW_DARK_PANE_MAIN__', DARK_SURFACE.paneMain)
  .replaceAll('__SW_DARK_LINE__', DARK_SURFACE.line)
  .replaceAll('__SW_DARK_HAIRLINE__', DARK_HAIRLINE)
  .replaceAll('__SW_CARD_RAD__', FLOATING_PANE_METRICS.cardRadius)
  .replaceAll('__SW_DOCK_GAP__', FLOATING_PANE_METRICS.dockGap)
  .replaceAll('__SW_DARK_PANE_SHADOW__', DARK_PANE_SHADOW)

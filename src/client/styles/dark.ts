/** Prompt 220 / Prompt 222：全工作台 DSH 原生中性炭灰深色模式（零蓝偏，严格限定 [data-sw-theme="dark"] .sw-*，绝不污染全局，不反色真实纸页与 PPT 画布） */
import {
  FLOATING_PANE_METRICS,
  THEME_CANVAS_TOKENS,
  THEME_HAIRLINE_TOKENS,
  THEME_PANE_SHADOW_TOKENS,
  THEME_PAPER_STAGE_TOKENS,
  THEME_SURFACE_TOKENS,
} from '../theme-surfaces.js'

const DARK_SURFACE = THEME_SURFACE_TOKENS.dark
const DARK_CANVAS = THEME_CANVAS_TOKENS.dark
const DARK_PAPER_STAGE = THEME_PAPER_STAGE_TOKENS.dark
const DARK_HAIRLINE = THEME_HAIRLINE_TOKENS.dark
const DARK_PANE_SHADOW = THEME_PANE_SHADOW_TOKENS.dark

export const DARK_CSS = `
/* ==== 1. 变量与根部 ==== */
.sw-root[data-sw-theme="dark"],[data-sw-theme="dark"] .sw-root,[data-sw-theme="dark"] .sw-im-mask,[data-sw-theme="dark"] .sw-im-modal,
[data-sw-theme="dark"] .sw-im-portal,[data-sw-theme="dark"] .sw-im-libpop,[data-sw-theme="dark"] .sw-im-fab,[data-sw-theme="dark"] .sw-sheet,
[data-sw-theme="dark"] .sw-sheetwrap,[data-sw-theme="dark"] .sw-mask,[data-sw-theme="dark"] .sw-ppt-mask,[data-sw-theme="dark"] .sw-ap-mask,
[data-sw-theme="dark"] .sw-ap-editmask,[data-sw-theme="dark"] .sw-bill-mask,[data-sw-theme="dark"] .sw-imp-overlay,
[data-sw-theme="dark"] .sw-rev-suboverlay,[data-sw-theme="dark"] .sw-rev-round-menu,
[data-sw-theme="dark"] .sw-uisel-menu,[data-sw-theme="dark"] .sw-tbl-mask,[data-sw-theme="dark"] .sw-vnote-mask,[data-sw-theme="dark"] .sw-matview,
[data-sw-theme="dark"] .sw-mep-pop,[data-sw-theme="dark"] .sw-mep-sub,[data-sw-theme="dark"] .sw-flt-dropmenu,[data-sw-theme="dark"] .sw-flt-color-pop,
[data-sw-theme="dark"] .sw-ctxmenu,[data-sw-theme="dark"] .sw-be-ctx,[data-sw-theme="dark"] .sw-ap-ctx,[data-sw-theme="dark"] .sw-tabdrop,
[data-sw-theme="dark"] .sw-info-help-pop,[data-sw-theme="dark"] .sw-aux-pop,[data-sw-theme="dark"] .sw-regen-pop,[data-sw-theme="dark"] .sw-h1-more-pop,
[data-sw-theme="dark"] .sw-theme-menu,[data-sw-theme="dark"] .sw-home-more-menu,[data-sw-theme="dark"] .sw-cov-varctx,
[data-sw-theme="dark"] .sw-covmar-pop,[data-sw-theme="dark"] .sw-cov-ai-pop,[data-sw-theme="dark"] .sw-cov-livetoast,
[data-sw-theme="dark"] .sw-tbl-xlsx-mask,[data-sw-theme="dark"] .sw-tbl-fx-ac,[data-sw-theme="dark"] .sw-ap-polish,[data-sw-theme="dark"] .sw-ap-hf-pop,
[data-sw-theme="dark"] .sw-ap-editbox,[data-sw-theme="dark"] .sw-nlm-fltpop,[data-sw-theme="dark"] .sw-split-more-menu,[data-sw-theme="dark"] .sw-ftpl-popmenu,
[data-sw-theme="dark"] .sw-nlm-tagdrop,[data-sw-theme="dark"] .sw-voice-portal,[data-sw-theme="dark"] .sw-asr-mask,[data-sw-theme="dark"] .sw-asr-modal,
[data-sw-theme="dark"] .sw-qc-mask,[data-sw-theme="dark"] .sw-voice-toast,[data-sw-theme="dark"] .sw-float-fmt-card,
[data-sw-theme="dark"] .sw-orig-pdf-fs-mask,
[data-sw-theme="dark"] .sw-ed-ribbon.is-float,[data-sw-theme="dark"] .sw-ap-ribbon.is-float{
  color-scheme:dark;
  --sw-bg:#141416;
  --sw-surface:#141416;
  --sw-canvas:__SW_DARK_CANVAS__;
  --sw-pane-side:__SW_DARK_PANE_SIDE__;
  --sw-pane-main:__SW_DARK_PANE_MAIN__;
  --sw-card:__SW_DARK_PANE_MAIN__;
  --sw-paper-stage:__SW_DARK_PAPER_STAGE__;
  --sw-modal-stage:#222224;
  --sw-modal-side:#252527;
  --sw-modal-bg:#2d2d2f;
  --sw-modal-card:#353538;
  --sw-modal-bd:#3c3c40;
  --sw-split-canvas:var(--sw-canvas,#1b1b1d);
  --sw-split-side:var(--sw-modal-bg,#2d2d2f);
  --sw-split-bar:var(--sw-modal-bg,#2d2d2f);
  --sw-split-body:var(--sw-modal-bg,#2d2d2f);
  --sw-split-menu:var(--sw-modal-card,#353538);
  --sw-split-pill-bg:rgba(45,45,47,.92);
  --sw-split-shadow:var(--sw-pane-shadow);
  --sw-soft:#252527;
  --sw-line:__SW_DARK_LINE__;
  --sw-hairline:__SW_DARK_HAIRLINE__;
  --sw-card-rad:__SW_CARD_RAD__;
  --sw-dock-gap:__SW_DOCK_GAP__;
  --sw-pane-shadow:__SW_DARK_PANE_SHADOW__;
  --sw-ink:#f2f2f5;
  --sw-ink2:#c8c8d0;
  --sw-mut:#a6a6b0;
  --sw-pill-neutral-bg:rgba(255,255,255,.075);
  --sw-pill-neutral-fg:#b4b4bd;
  --sw-pill-blue-bg:rgba(59,130,246,.18);
  --sw-pill-blue-fg:#93c5fd;
  --sw-pill-green-bg:rgba(16,185,129,.16);
  --sw-pill-green-fg:#6ee7b7;
  --sw-pill-amber-bg:rgba(245,158,11,.16);
  --sw-pill-amber-fg:#fcd34d;
  --sw-pill-red-bg:rgba(239,68,68,.16);
  --sw-pill-red-fg:#fca5a5;
  --sw-pill-purple-bg:rgba(139,92,246,.18);
  --sw-pill-purple-fg:#c4b5fd;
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

/* ==== 2. 全局控件与弹层 ==== */
[data-sw-theme="dark"] .sw-root input:where(:not([type="checkbox"]):not([type="radio"]):not([type="color"]):not(.sw-cov-edinput):not(.sw-vc-search):not(.sw-home-combo-input):not(.sw-todo-in):not(.sw-memo-search-in):not(.sw-todo-edit-in):not(.sw-memo-edit-title)),
[data-sw-theme="dark"] .sw-root textarea:where(:not(.sw-cov-edarea):not(.sw-memo-composer-ta):not(.sw-memo-edit-ta)),[data-sw-theme="dark"] .sw-root select,
[data-sw-theme="dark"] .sw-sheet input:where(:not([type="checkbox"]):not([type="radio"]):not([type="color"]):not(.sw-vc-search)),
[data-sw-theme="dark"] .sw-sheet textarea,[data-sw-theme="dark"] .sw-sheet select,
[data-sw-theme="dark"] .sw-vc-modal input:where(:not([type="checkbox"]):not([type="radio"]):not([type="color"]):not(.sw-vc-search)),
[data-sw-theme="dark"] .sw-vc-modal textarea,[data-sw-theme="dark"] .sw-vc-modal select,[data-sw-theme="dark"] .sw-input{background:#141416;color:#ececf1;border-color:#35353c}
[data-sw-theme="dark"] .sw-input:disabled{background:#1e1e22;color:#63636c;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-root select option{background:#1b1b1e;color:#ececf1}
[data-sw-theme="dark"] .sw-root ::placeholder{color:#63636c}
[data-sw-theme="dark"] .sw-sheet-fo,[data-sw-theme="dark"] .sw-sidedrawer-panel,[data-sw-theme="dark"] .sw-ctxmenu{background:var(--sw-pane-main);color:#ececf1;border-color:var(--sw-line)}
[data-sw-theme="dark"] .sw-mask,[data-sw-theme="dark"] .sw-sheetwrap,[data-sw-theme="dark"] .sw-sidedrawer-mask{background:rgba(0,0,0,.76);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
[data-sw-theme="dark"] .sw-matview{background:rgba(0,0,0,.84);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
[data-sw-theme="dark"] .sw-btn:disabled,[data-sw-theme="dark"] .sw-btn.pri:disabled,[data-sw-theme="dark"] .sw-btn.warn:disabled,
[data-sw-theme="dark"] .sw-mini:disabled,[data-sw-theme="dark"] .sw-mini.pri:disabled{opacity:.68}
[data-sw-theme="dark"] .sw-theme-menu{background:#1b1b1e;border-color:#35353c;box-shadow:0 14px 34px rgba(0,0,0,.64)}
[data-sw-theme="dark"] .sw-theme-item{color:#e4e4e7}
[data-sw-theme="dark"] .sw-theme-item:hover{background:#222227;color:#ffffff}
[data-sw-theme="dark"] .sw-theme-item.on{background:#26262b;color:#f4f4f6}
[data-sw-theme="dark"] .sw-theme-item-sub,[data-sw-theme="dark"] .sw-theme-item.on .sw-theme-item-sub{color:#9a9aa3}
[data-sw-theme="dark"] .sw-theme-item-chk{color:#3b82f6}
[data-sw-theme="dark"] .sw-theme-sep{background:#2a2a2f}
[data-sw-theme="dark"] .sw-theme-grp-hd{color:#8e8e98}
[data-sw-theme="dark"] .sw-theme-item-ic{color:#a1a1aa}
[data-sw-theme="dark"] .sw-theme-item.on .sw-theme-item-ic{color:#f4f4f6}
[data-sw-theme="dark"] .sw-theme-swatch{border-color:rgba(255,255,255,.26)}
[data-sw-theme="dark"] .sw-hscroll-wrap{--sw-hscroll-bg:var(--sw-pane-main,#2d2d2f)}
[data-sw-theme="dark"] .sw-workhead .sw-hscroll-wrap{--sw-hscroll-bg:var(--sw-pane-main) !important}
[data-sw-theme="dark"] .sw-hscroll-fade.left{background:linear-gradient(to right,var(--sw-hscroll-bg,#1b1b1e) 32%,rgba(20,20,22,0))}
[data-sw-theme="dark"] .sw-hscroll-fade.right{background:linear-gradient(to left,var(--sw-hscroll-bg,#1b1b1e) 32%,rgba(20,20,22,0))}
[data-sw-theme="dark"] .sw-hscroll-arrow{background:rgba(44,44,49,.94);color:#e4e4e7}
[data-sw-theme="dark"] .sw-hscroll-fade.on .sw-hscroll-arrow:hover{background:#3a3a42;color:#ffffff}
[data-sw-theme="dark"] .sw-toast{background:#0c0c0e;color:#f4f4f6;border:1px solid #2a2a2f}
[data-sw-theme="dark"] .sw-probe{background:#1b1b1e;border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-cloud-dot{box-shadow:0 0 0 1.5px #1b1b1e}
[data-sw-theme="dark"] .sw-create-err,[data-sw-theme="dark"] .sw-scndel-bound{background:rgba(220,38,38,.14);border-color:rgba(248,113,113,.32);color:#fecaca}
[data-sw-theme="dark"] .sw-scndel-bound-t,[data-sw-theme="dark"] .sw-scndel-bound-list,[data-sw-theme="dark"] .sw-scndel-bound-tip{color:#fecaca}
[data-sw-theme="dark"] .sw-ml-row{border-bottom-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-mid{background:var(--sw-canvas)}
[data-sw-theme="dark"] .sw-workhead{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-el{color:#93c5fd;font-weight:500}
[data-sw-theme="dark"] .sw-ctxitem.danger{color:#f87171}
[data-sw-theme="dark"] .sw-ctxitem.danger:hover:not(:disabled){background:rgba(239,68,68,.16);color:#fecaca}
[data-sw-theme="dark"] .sw-wave{background:var(--sw-pane-main);border-color:var(--sw-line);color:#ececf1}
[data-sw-theme="dark"] .sw-wave-h{background:#212125;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-pick-row,[data-sw-theme="dark"] .sw-outadd-menu{background:#1b1b1e;color:#ececf1;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-artup-target{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-artup-target-t{color:#c8c8d0}
[data-sw-theme="dark"] .sw-artup-path{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-artup-path-dir,[data-sw-theme="dark"] .sw-artup-target-desc,[data-sw-theme="dark"] .sw-artup-drop-s,[data-sw-theme="dark"] .sw-artup-filesub,[data-sw-theme="dark"] .sw-artup-drop-hint,[data-sw-theme="dark"] .sw-artup-foot-hint{color:#a1a1aa}
[data-sw-theme="dark"] .sw-artup-path-name,[data-sw-theme="dark"] .sw-artup-drop-t,[data-sw-theme="dark"] .sw-artup-filename,[data-sw-theme="dark"] .sw-artup-note-lbl{color:#f4f4f6}
[data-sw-theme="dark"] .sw-artup-drop{background:var(--sw-modal-side);border-color:#46464f;color:#ececf1}
[data-sw-theme="dark"] .sw-artup-drop:hover{background:rgba(59,130,246,.14);border-color:#3b82f6}
[data-sw-theme="dark"] .sw-artup-drop:focus-visible{border-color:#60a5fa;box-shadow:0 0 0 3px rgba(59,130,246,.24)}
[data-sw-theme="dark"] .sw-artup-drop.has-file,[data-sw-theme="dark"] .sw-artup-drop.has-file:hover{background:var(--sw-modal-side);border-color:var(--sw-hairline);box-shadow:none}
[data-sw-theme="dark"] .sw-artup-drop.is-error,[data-sw-theme="dark"] .sw-artup-drop.is-error:hover{background:rgba(239,68,68,.10);border-color:rgba(248,113,113,.42)}
[data-sw-theme="dark"] .sw-artup-drop.is-over,[data-sw-theme="dark"] .sw-artup-drop.has-file.is-over,[data-sw-theme="dark"] .sw-artup-drop.is-error.is-over{background:rgba(59,130,246,.14);border-color:#3b82f6;box-shadow:0 0 0 3px rgba(59,130,246,.18)}
[data-sw-theme="dark"] .sw-artup-drop-ico{background:var(--sw-pill-blue-bg);color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-artup-drop:hover .sw-artup-drop-ico,[data-sw-theme="dark"] .sw-artup-drop.is-over .sw-artup-drop-ico{background:rgba(59,130,246,.24)}
[data-sw-theme="dark"] .sw-artup-filecard{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-artup-drop.is-error .sw-artup-filecard{border-color:rgba(248,113,113,.38)}
[data-sw-theme="dark"] .sw-artup-fileico{background:var(--sw-pill-neutral-bg)}
[data-sw-theme="dark"] .sw-artup-act.is-remove:hover:not(:disabled){background:rgba(239,68,68,.16);border-color:rgba(248,113,113,.38);color:#fca5a5}
[data-sw-theme="dark"] .sw-artup-rename{background:rgba(59,130,246,.14);color:#93c5fd}
[data-sw-theme="dark"] .sw-artup-rename-src{color:#d4d4d8}
[data-sw-theme="dark"] .sw-artup-rename-arrow,[data-sw-theme="dark"] .sw-artup-rename-dst{color:#93c5fd}
[data-sw-theme="dark"] .sw-artup-ok{background:rgba(16,185,129,.14);color:#6ee7b7}
[data-sw-theme="dark"] .sw-artup-err{background:rgba(239,68,68,.14);border-color:rgba(248,113,113,.34);color:#fca5a5}
[data-sw-theme="dark"] .sw-artup-multi{color:#d4d4d8}
[data-sw-theme="dark"] .sw-pathhint{background:#212125;color:#e4e4e7;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-tip-l{color:#fbbf24}
[data-sw-theme="dark"] .sw-prompt-ta{background:#141416;color:#ececf1;border-color:#35353c}
[data-sw-theme="dark"] .sw-pick-row:hover{background:#222227;border-color:#35353c}
[data-sw-theme="dark"] .sw-pick-row.dir{color:#93c5fd}
[data-sw-theme="dark"] .sw-path{color:#d4d4d8}
[data-sw-theme="dark"] .sw-err{color:#f87171}
[data-sw-theme="dark"] .sw-warn,[data-sw-theme="dark"] .sw-instr-err,[data-sw-theme="dark"] .sw-vconfirm,[data-sw-theme="dark"] .sw-inline-confirm,
[data-sw-theme="dark"] .sw-closeguard,[data-sw-theme="dark"] .sw-form-warn,[data-sw-theme="dark"] .sw-alert-warning,[data-sw-theme="dark"] .sw-ed-banner,
[data-sw-theme="dark"] .sw-covwarn,[data-sw-theme="dark"] .sw-hit-bar{background:rgba(245,158,11,.10);border-color:rgba(245,158,11,.28);color:#fde68a}
[data-sw-theme="dark"] .sw-inline-sub{color:#fcd34d}
[data-sw-theme="dark"] .sw-btn.warn{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.32);color:#fbbf24}
[data-sw-theme="dark"] .sw-alert-error{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.30);color:#fca5a5}
[data-sw-theme="dark"] .sw-alert-info{background:rgba(59,130,246,.10);border-color:rgba(59,130,246,.28);color:#bfdbfe}
[data-sw-theme="dark"] .sw-float-idle-pill,[data-sw-theme="dark"] .sw-svg-color-sec{color:#9a9aa3}
[data-sw-theme="dark"] .sw-drop-search-wrap,[data-sw-theme="dark"] .sw-drop-search{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-drop-grp-hd{background:#212125;color:#d4d4d8}
[data-sw-theme="dark"] .sw-drop-grp-hd:hover{background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-nrow-phase{color:#9a9aa3}
[data-sw-theme="dark"] .sw-mob-backbar{background:var(--sw-pane-main);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-mob-backtitle{color:#ececf1}
[data-sw-theme="dark"] .sw-btn.sw-btn-ai,[data-sw-theme="dark"] .sw-mini.sw-btn-ai{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-btn.sw-btn-ai:hover:not(:disabled),[data-sw-theme="dark"] .sw-mini.sw-btn-ai:hover:not(:disabled){background:#2c2c31;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-docpreview-tag{background:#1b1b1e !important;color:#d4d4d8 !important;border:1px solid #2a2a2f}
[data-sw-theme="dark"] .sw-sel-ribbon-del{background:rgba(220,38,38,.16);border-color:rgba(248,113,113,.38);color:#fca5a5}
[data-sw-theme="dark"] .sw-sel-ribbon-del:hover:not(:disabled){background:rgba(220,38,38,.28);border-color:rgba(248,113,113,.6);color:#fecaca}
[data-sw-theme="dark"] .sw-sel-ribbon-lbl{color:#ececf1}
[data-sw-theme="dark"] .sw-cmp{background:#212125;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-prompt-lbl{color:#ececf1}
[data-sw-theme="dark"] .sw-combo-opt:hover{background:#222227;color:#ffffff}
[data-sw-theme="dark"] .sw-combo-opt.sel{background:#26262b;border-color:#3f3f46;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-lkind,[data-sw-theme="dark"] .sw-lbd{background:#232327;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-lrev.clip .sw-lrev-body::after{background:linear-gradient(rgba(27,27,30,0),#1b1b1e)}
[data-sw-theme="dark"] .sw-lmeta-v,[data-sw-theme="dark"] .sw-ltime,[data-sw-theme="dark"] .sw-ldur,[data-sw-theme="dark"] .sw-latt-d{color:#d4d4d8}
[data-sw-theme="dark"] .sw-rep-del{background:rgba(239,68,68,.22);color:#fca5a5}
[data-sw-theme="dark"] .sw-rep-ins{background:rgba(16,185,129,.20);color:#6ee7b7}
[data-sw-theme="dark"] .sw-rep-ins.empty{background:#2c2c31;color:#d4d4d8}
[data-sw-theme="dark"] .sw-rep-receipt{background:rgba(16,185,129,.12);border-color:rgba(16,185,129,.30);color:#6ee7b7}
[data-sw-theme="dark"] .sw-combo-badge{background:#232327;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-combo-badge.gen{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.34);color:#93c5fd}
[data-sw-theme="dark"] .sw-combo-badge.fix{background:rgba(16,185,129,.16);border-color:rgba(16,185,129,.32);color:#6ee7b7}
[data-sw-theme="dark"] .sw-combo-badge.form{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.32);color:#fcd34d}
[data-sw-theme="dark"] .sw-combo-inproj{background:#232327;border-color:#35353c;color:#9a9aa3}
[data-sw-theme="dark"] .sw-combo-foot{background:#212125;border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-combo-opt.inproj,[data-sw-theme="dark"] .sw-combo-opt.inproj:hover,[data-sw-theme="dark"] .sw-combo-opt.inproj.act{background:#18181b;color:#9a9aa3}
[data-sw-theme="dark"] .sw-lib-sum-id{color:#f4f4f6}
[data-sw-theme="dark"] .sw-lib-sum-path,[data-sw-theme="dark"] .sw-lib-sum-meta{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ms-pill.on{background:rgba(59,130,246,.18);border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-sheet{background:var(--sw-pane-main);color:#ececf1;border-color:#3a3a42;box-shadow:0 24px 64px rgba(0,0,0,.76),0 0 0 1px rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-sheet [style*="background: rgb(255, 255, 255)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *):not(.sw-xlsx-table):not(.sw-xlsx-table *):not(.sw-flt-swatch):not(.sw-flt-color-bar){background:#1b1b1e !important;border-color:#2a2a2f !important}
[data-sw-theme="dark"] .sw-sheet [style*="background: rgb(248, 250, 252)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *):not(.sw-xlsx-table):not(.sw-xlsx-table *):not(.sw-flt-swatch):not(.sw-flt-color-bar){background:#212125 !important;border-color:#2a2a2f !important}
[data-sw-theme="dark"] .sw-sheet [style*="background: rgb(241, 245, 249)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *):not(.sw-xlsx-table):not(.sw-xlsx-table *):not(.sw-flt-swatch):not(.sw-flt-color-bar){background:#141416 !important;border-color:#2a2a2f !important}
[data-sw-theme="dark"] .sw-sheet [style*="background: rgb(239, 246, 255)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *):not(.sw-xlsx-table):not(.sw-xlsx-table *):not(.sw-flt-swatch):not(.sw-flt-color-bar){background:#26262b !important;border-color:#3b82f6 !important}
[data-sw-theme="dark"] .sw-sheet [style*="background: rgb(255, 251, 235)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *):not(.sw-xlsx-table):not(.sw-xlsx-table *):not(.sw-flt-swatch):not(.sw-flt-color-bar){background:rgba(245,158,11,.12) !important;border-color:rgba(245,158,11,.28) !important}
[data-sw-theme="dark"] .sw-sheet [style*="background: rgb(254, 243, 199)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *):not(.sw-xlsx-table):not(.sw-xlsx-table *):not(.sw-flt-swatch):not(.sw-flt-color-bar){background:rgba(245,158,11,.16) !important;border-color:rgba(245,158,11,.32) !important}
[data-sw-theme="dark"] .sw-sheet [style*="background: rgb(236, 253, 245)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *):not(.sw-xlsx-table):not(.sw-xlsx-table *):not(.sw-flt-swatch):not(.sw-flt-color-bar){background:rgba(16,185,129,.14) !important;border-color:rgba(16,185,129,.30) !important}
[data-sw-theme="dark"] .sw-sheet [style*="background: rgb(254, 242, 242)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *):not(.sw-xlsx-table):not(.sw-xlsx-table *):not(.sw-flt-swatch):not(.sw-flt-color-bar){background:rgba(239,68,68,.14) !important;border-color:rgba(239,68,68,.30) !important}
[data-sw-theme="dark"] .sw-sheet [style*="color: rgb(15, 23, 42)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *):not(.sw-xlsx-table):not(.sw-xlsx-table *):not(.sw-flt-swatch):not(.sw-flt-color-bar),
[data-sw-theme="dark"] .sw-sheet [style*="color: rgb(30, 41, 59)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *):not(.sw-xlsx-table):not(.sw-xlsx-table *):not(.sw-flt-swatch):not(.sw-flt-color-bar),
[data-sw-theme="dark"] .sw-sheet [style*="color: rgb(51, 65, 85)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *):not(.sw-xlsx-table):not(.sw-xlsx-table *):not(.sw-flt-swatch):not(.sw-flt-color-bar){color:#ececf1 !important}
[data-sw-theme="dark"] .sw-sheet [style*="color: rgb(71, 85, 105)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *):not(.sw-xlsx-table):not(.sw-xlsx-table *):not(.sw-flt-swatch):not(.sw-flt-color-bar){color:#d4d4d8 !important}
[data-sw-theme="dark"] .sw-sheet [style*="color: rgb(100, 116, 139)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *):not(.sw-xlsx-table):not(.sw-xlsx-table *):not(.sw-flt-swatch):not(.sw-flt-color-bar){color:#a1a1aa !important}
[data-sw-theme="dark"] .sw-sheet [style*="color: rgb(29, 78, 216)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *):not(.sw-xlsx-table):not(.sw-xlsx-table *):not(.sw-flt-swatch):not(.sw-flt-color-bar),
[data-sw-theme="dark"] .sw-sheet [style*="color: rgb(30, 58, 138)"]:not(.sw-a4-paper):not(.sw-a4-paper *):not(.sw-ppt-canvas):not(.sw-ppt-canvas *):not(.sw-xlsx-table):not(.sw-xlsx-table *):not(.sw-flt-swatch):not(.sw-flt-color-bar){color:#93c5fd !important}
[data-sw-theme="dark"] .sw-catmgr-row:hover{background:#212125}
[data-sw-theme="dark"] .sw-catmgr-row.on{background:rgba(59,130,246,.16)}
[data-sw-theme="dark"] .sw-catmgr-tag{background:rgba(59,130,246,.18);border-color:rgba(59,130,246,.34);color:#93c5fd}
[data-sw-theme="dark"] .sw-catmgr-tag.is-uncat{background:#232327;border-color:#35353c;color:#a1a1aa}
[data-sw-theme="dark"] .sw-catmgr-tag.is-other{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.34);color:#fcd34d}
[data-sw-theme="dark"] .sw-catmgr-err{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.32);color:#fca5a5}
[data-sw-theme="dark"] .sw-dt-pop{background:#2d2d2f;border-color:#45454a;box-shadow:0 16px 38px rgba(0,0,0,.48)}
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
[data-sw-theme="dark"] .sw-swipe-back-pill{background:rgba(36,36,44,.94);color:#f4f4f6;border-color:rgba(255,255,255,.18);box-shadow:0 10px 28px rgba(0,0,0,.5)}
[data-sw-theme="dark"] .sw-swipe-back-pill.is-ready{background:rgba(59,130,246,.95);border-color:rgba(147,197,253,.62);color:#ffffff;box-shadow:0 10px 28px rgba(37,99,235,.42)}
[data-sw-theme="dark"] .sw-hdr-submeta .sw-hdr-dot{color:#52525b}
[data-sw-theme="dark"] .sw-review-where{color:#93c5fd;font-weight:600}
[data-sw-theme="dark"] .sw-pager{border-top-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-laff-h,[data-sw-theme="dark"] .sw-lhead{background:#252527;border-bottom-color:var(--sw-hairline);color:#9a9aa3}
[data-sw-theme="dark"] .sw-laff-r{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-laff-r.click:hover{background:rgba(255,255,255,.05)}
[data-sw-theme="dark"] .sw-laff-ti{color:#ececf1}
[data-sw-theme="dark"] .sw-laff-up,[data-sw-theme="dark"] .sw-laff-v,[data-sw-theme="dark"] .sw-laff-num,[data-sw-theme="dark"] .sw-laff-go{color:#9a9aa3}
[data-sw-theme="dark"] .sw-laff-r.click:hover .sw-laff-go{color:#ececf1}
[data-sw-theme="dark"] .sw-laff-d{background:rgba(255,255,255,.07);border-color:transparent;color:#a1a1aa}
[data-sw-theme="dark"] .sw-laff-k-content{background:rgba(248,113,113,.15);border-color:transparent;color:#fca5a5}
[data-sw-theme="dark"] .sw-laff-k-missing{background:rgba(251,191,36,.15);border-color:transparent;color:#fcd34d}
[data-sw-theme="dark"] .sw-laff-unreg-toggle{color:#9a9aa3}
[data-sw-theme="dark"] .sw-laff-unreg-toggle:hover,[data-sw-theme="dark"] .sw-laff-unreg-toggle.is-open{background:rgba(255,255,255,.06);color:#e4e4e7}
[data-sw-theme="dark"] .sw-uisel-btn{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-uisel-btn:hover:not(:disabled){background:rgba(255,255,255,.11);color:#ffffff}
[data-sw-theme="dark"] .sw-uisel-btn.is-open{background:rgba(255,255,255,.11);border-color:rgba(96,165,250,.45);color:#ffffff}
[data-sw-theme="dark"] .sw-uisel-btn:disabled{background:rgba(255,255,255,.03);color:#62626c;opacity:.78}
[data-sw-theme="dark"] .sw-uisel-menu{background:#353538;border-color:#3c3c40;color:#ececf1;color-scheme:dark;box-shadow:0 16px 40px rgba(0,0,0,.58),0 4px 12px rgba(0,0,0,.36)}
[data-sw-theme="dark"] .sw-uisel-opt{color:#e4e4e7}
[data-sw-theme="dark"] .sw-uisel-opt:hover:not(:disabled),[data-sw-theme="dark"] .sw-uisel-opt.is-active:not(:disabled){background:rgba(255,255,255,.07);color:#ffffff}
[data-sw-theme="dark"] .sw-uisel-opt.on{background:rgba(59,130,246,.16);color:#f4f4f6}
[data-sw-theme="dark"] .sw-uisel-opt:disabled{color:#62626c;opacity:.68}
[data-sw-theme="dark"] .sw-uisel-opt-badge{background:rgba(255,255,255,.08);color:#a1a1aa}
[data-sw-theme="dark"] .sw-uisel-chk{color:#60a5fa}
[data-sw-theme="dark"] .sw-sheet-h{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1;border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-sheet-f{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1;border-top-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-combo-menu,[data-sw-theme="dark"] .sw-lrev-i,[data-sw-theme="dark"] .sw-sheet .sw-block{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-sheet .sw-block>.sw-block-h{background:transparent;border-bottom-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-sheet .sw-block>.sw-block-b{background:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-ml-list,[data-sw-theme="dark"] .sw-covimport,[data-sw-theme="dark"] .sw-lwhy-box,[data-sw-theme="dark"] .sw-lrev,
[data-sw-theme="dark"] .sw-lib-sum,[data-sw-theme="dark"] .sw-catmgr-list{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-sheet input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):not(.sw-vc-search):not(.sw-orig-search-in):not(.sw-split-search-in):not(.sw-asm-rename-in):not(.sw-cov-edinput):not(.sw-xlsx-inline-in):not(.sw-tbl-fx-input):not(.sw-nlm-pchip-in):not(.sw-ap-findin),
[data-sw-theme="dark"] .sw-sheet textarea:not(.sw-cov-edarea),[data-sw-theme="dark"] .sw-sheet select,
[data-sw-theme="dark"] .sw-sheet .sw-input:not(.sw-asm-rename-in):not(.sw-vc-search){background:var(--sw-modal-side);border-color:var(--sw-modal-bd);color:#ececf1}
[data-sw-theme="dark"] .sw-sheet input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):not(.sw-vc-search):not(.sw-orig-search-in):not(.sw-split-search-in):not(.sw-asm-rename-in):not(.sw-cov-edinput):not(.sw-xlsx-inline-in):not(.sw-tbl-fx-input):not(.sw-nlm-pchip-in):not(.sw-ap-findin):hover:not(:disabled),
[data-sw-theme="dark"] .sw-sheet textarea:not(.sw-cov-edarea):hover:not(:disabled),
[data-sw-theme="dark"] .sw-sheet .sw-input:not(.sw-asm-rename-in):not(.sw-vc-search):hover:not(:disabled){border-color:#52525a}
[data-sw-theme="dark"] .sw-sheet input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):not(.sw-vc-search):not(.sw-orig-search-in):not(.sw-split-search-in):not(.sw-asm-rename-in):not(.sw-cov-edinput):not(.sw-xlsx-inline-in):not(.sw-tbl-fx-input):not(.sw-nlm-pchip-in):not(.sw-ap-findin):focus,
[data-sw-theme="dark"] .sw-sheet textarea:not(.sw-cov-edarea):focus,[data-sw-theme="dark"] .sw-sheet .sw-input:not(.sw-asm-rename-in):not(.sw-vc-search):focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.18);outline:none}
[data-sw-theme="dark"] .sw-sheet ::placeholder{color:#71717a}
[data-sw-theme="dark"] .sw-sheet .sw-mini:not(.pri):not(.danger):not(.on):not(.sw-btn-on),
[data-sw-theme="dark"] .sw-sheet .sw-btn:not(.pri):not(.danger):not(.blue):not(.on):not(.warn){background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-sheet .sw-mini:not(.pri):not(.danger):not(.on):not(.sw-btn-on):hover:not(:disabled),
[data-sw-theme="dark"] .sw-sheet .sw-btn:not(.pri):not(.danger):not(.blue):not(.on):not(.warn):hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-mob-backbtn,[data-sw-theme="dark"] .sw-mob-drawerbtn{background:rgba(255,255,255,.07);border-color:transparent;color:#e4e4e7;height:28px;border-radius:7px}
[data-sw-theme="dark"] .sw-mob-backbtn:hover,[data-sw-theme="dark"] .sw-mob-drawerbtn:hover{background:rgba(255,255,255,.13);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-mob-drawerbtn.on{background:rgba(59,130,246,.22);border-color:transparent;color:#93c5fd}
[data-sw-theme="dark"] .sw-sheet .sw-mini:not(.pri):not(.danger):disabled,[data-sw-theme="dark"] .sw-sheet .sw-mini:not(.pri):not(.danger):not(.on):not(.sw-btn-on):disabled,[data-sw-theme="dark"] .sw-sheet .sw-btn:not(.pri):not(.danger):not(.blue):disabled,[data-sw-theme="dark"] .sw-sheet .sw-btn:not(.pri):not(.danger):not(.blue):not(.on):not(.warn):disabled{background:rgba(255,255,255,.03);border-color:transparent;color:#62626c;opacity:.78}
[data-sw-theme="dark"] .sw-ed-tag,[data-sw-theme="dark"] .sw-ed-tag.task{background:rgba(255,255,255,.08);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-ed-opt{background:rgba(245,158,11,.16);border-color:transparent;color:#fcd34d}
[data-sw-theme="dark"] .sw-ed-check{color:#d4d4d8}
[data-sw-theme="dark"] .sw-uisel-btn.is-block{background:#252527;border-color:#3c3c40;color:#ececf1}
[data-sw-theme="dark"] .sw-uisel-btn.is-block:hover:not(:disabled){background:#252527;border-color:#52525a;color:#ffffff}
[data-sw-theme="dark"] .sw-uisel-btn.is-block.is-open{background:#252527;border-color:#60a5fa;color:#ffffff;box-shadow:0 0 0 2px rgba(96,165,250,.18)}
[data-sw-theme="dark"] .sw-uisel-searchwrap{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-uisel-search{background:#252527;border-color:#3c3c40;color:#ececf1;color-scheme:dark}
[data-sw-theme="dark"] .sw-uisel-search::placeholder{color:#71717a}
[data-sw-theme="dark"] .sw-uisel-search:focus{border-color:#60a5fa;background:#222224}
[data-sw-theme="dark"] .sw-uisel-empty{color:#9a9aa3}
[data-sw-theme="dark"] .sw-sheet select.sw-input{appearance:none;-webkit-appearance:none;background-color:#252527;border-color:#3c3c40;color:#ececf1;border-radius:7px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%239a9aa3' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 9px center;background-size:12px 12px}
[data-sw-theme="dark"] .sw-sheet select.sw-input:hover:not(:disabled){border-color:#52525a}
[data-sw-theme="dark"] .sw-sheet select.sw-input:focus{outline:none;border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.18)}
[data-sw-theme="dark"] .sw-sheet select option{background:#252527;color:#ececf1}
@media (pointer:coarse),(hover:none){
  [data-sw-theme="dark"] .sw-mask,[data-sw-theme="dark"] .sw-sheetwrap,[data-sw-theme="dark"] .sw-sidedrawer-mask,[data-sw-theme="dark"] .sw-ppt-mask,
  [data-sw-theme="dark"] .sw-bill-mask,[data-sw-theme="dark"] .sw-imp-overlay,[data-sw-theme="dark"] .sw-rev-suboverlay,[data-sw-theme="dark"] .sw-tbl-mask,
  [data-sw-theme="dark"] .sw-tbl-xlsx-mask,[data-sw-theme="dark"] .sw-ap-mask,[data-sw-theme="dark"] .sw-ap-editmask,[data-sw-theme="dark"] .sw-vnote-mask,
  [data-sw-theme="dark"] .sw-im-mask:not(.is-pinned),[data-sw-theme="dark"] .sw-matview,[data-sw-theme="dark"] .sw-im-imgbox{backdrop-filter:none;-webkit-backdrop-filter:none}
}

/* ==== 3. 首页 ==== */
[data-sw-theme="dark"] .sw-home-navbtn.sw-theme-trigger.on{background:rgba(255,255,255,.09);color:#f4f4f6}
[data-sw-theme="dark"] .sw-entry{background:var(--sw-canvas)}
[data-sw-theme="dark"] .sw-home-topbar{background:var(--sw-pane-main);border-color:var(--sw-hairline);box-shadow:var(--sw-pane-shadow)}
[data-sw-theme="dark"] .sw-home-brand,[data-sw-theme="dark"] .sw-home-h1{color:#f4f4f6}
[data-sw-theme="dark"] .sw-home-ver{background:rgba(255,255,255,.07);border-color:transparent;color:#a1a1aa}
[data-sw-theme="dark"] .sw-home-cnt{background:rgba(255,255,255,.08);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-home-navbtn,[data-sw-theme="dark"] .sw-home-mobqbtn{color:#d4d4d8}
[data-sw-theme="dark"] .sw-home-navbtn:hover:not(:disabled),[data-sw-theme="dark"] .sw-home-mobqbtn:hover:not(:disabled),
[data-sw-theme="dark"] .sw-home-grp-btn.on,[data-sw-theme="dark"] .sw-home-more-btn.on{background:rgba(255,255,255,.07);color:#ffffff}
[data-sw-theme="dark"] .sw-home-nav-sep{background:#2e2e36}
[data-sw-theme="dark"] .sw-home-more-menu{background:#1b1b1e;border-color:#35353c;box-shadow:0 14px 34px rgba(0,0,0,.64)}
[data-sw-theme="dark"] .sw-home-more-item{color:#e4e4e7}
[data-sw-theme="dark"] .sw-home-more-item:hover:not(:disabled){background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-home-more-grid-item{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-home-more-grid-item:hover:not(:disabled){background:#2c2c31;border-color:#46464f;color:#93c5fd}
[data-sw-theme="dark"] .sw-home-main{background:var(--sw-pane-main);border-color:var(--sw-hairline);box-shadow:var(--sw-pane-shadow)}
[data-sw-theme="dark"] .sw-home-acts .sw-btn:not(.blue):not(.pri),[data-sw-theme="dark"] .sw-home-empty-acts .sw-btn:not(.blue):not(.pri){background:var(--sw-btn-bg);border-color:var(--sw-btn-bd);color:#e4e4e7}
[data-sw-theme="dark"] .sw-home-acts .sw-btn:not(.blue):not(.pri):hover:not(:disabled),
[data-sw-theme="dark"] .sw-home-empty-acts .sw-btn:not(.blue):not(.pri):hover:not(:disabled){background:var(--sw-btn-hov-bg);border-color:var(--sw-btn-hov-bd);color:#ffffff}
[data-sw-theme="dark"] .sw-home-combosearch,[data-sw-theme="dark"] .sw-home-scn-trigger,[data-sw-theme="dark"] .sw-home-scn-menu,
[data-sw-theme="dark"] .sw-home-empty,[data-sw-theme="dark"] .sw-dlg{background:#353538;border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-home-combosearch:focus-within{border-color:#3b82f6;box-shadow:0 0 0 3px rgba(59,130,246,.16)}
[data-sw-theme="dark"] .sw-home-combo-input,[data-sw-theme="dark"] .sw-todo-in{background:transparent;border:none;color:var(--sw-ink)}
[data-sw-theme="dark"] .sw-home-combo-input::placeholder,[data-sw-theme="dark"] .sw-todo-in::placeholder{color:#8e8e98}
[data-sw-theme="dark"] .sw-home-scn-trigger:hover,[data-sw-theme="dark"] .sw-dlg:hover{background:#3d3d41;border-color:#52525a;color:#ffffff}
[data-sw-theme="dark"] .sw-dlg .sw-dlg-n{color:#ececf1}
[data-sw-theme="dark"] .sw-dlg:hover .sw-dlg-n,[data-sw-theme="dark"] .sw-dlg:focus-visible .sw-dlg-n{color:#ffffff}
[data-sw-theme="dark"] .sw-home-scn-trigger.active{background:#26262b;border-color:#3f3f46;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-home-scn-opt:hover{background:rgba(255,255,255,.07);color:#ffffff}
[data-sw-theme="dark"] .sw-home-scn-opt.on{background:rgba(59,130,246,.16);color:#f4f4f6;box-shadow:none}
[data-sw-theme="dark"] .sw-home-scn-chk{color:#60a5fa}
[data-sw-theme="dark"] .sw-home-scn-opt-cnt{background:rgba(255,255,255,.08);color:#a1a1aa}
[data-sw-theme="dark"] .sw-home-scn-opt.on .sw-home-scn-opt-cnt{background:rgba(59,130,246,.24);color:#93c5fd}
[data-sw-theme="dark"] .sw-home-scn-opt.zero{color:#71717a}
[data-sw-theme="dark"] .sw-home-scn-opt.zero .sw-home-scn-opt-cnt{background:rgba(255,255,255,.04);color:#6e6e78}
[data-sw-theme="dark"] .sw-home-scn-hist{background:rgba(255,255,255,.08);color:#a1a1aa}
[data-sw-theme="dark"] .sw-dlg-foot{border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-dlg-pct{color:#d4d4d8}
[data-sw-theme="dark"] .sw-dlg-prog{background:#141416}
[data-sw-theme="dark"] .sw-dlg-more{color:#9a9aa3}
[data-sw-theme="dark"] .sw-dlg-more:hover,[data-sw-theme="dark"] .sw-dlg-more.open{background:#2c2c31;border-color:#35353c;color:#ffffff}
[data-sw-theme="dark"] .sw-dlg.is-starred{border-color:#2a2a2f;box-shadow:none}
[data-sw-theme="dark"] .sw-dlg.is-starred:hover{border-color:#3f3f46}
[data-sw-theme="dark"] .sw-nav-ico-dot{border-color:#1b1b1e}
[data-sw-theme="dark"] .sw-nav-ico-dot.is-run{background:#4ade80;box-shadow:0 0 0 2.5px rgba(74,222,128,.34)}
[data-sw-theme="dark"] .sw-nav-ico-dot.is-approval{background:#fbbf24;box-shadow:0 0 0 2.5px rgba(251,191,36,.38)}
[data-sw-theme="dark"] .sw-nav-trail.is-run{background:rgba(74,222,128,.2);color:#86efac}
[data-sw-theme="dark"] .sw-nav-trail.is-approval{background:rgba(251,191,36,.22);color:#fde68a}
[data-sw-theme="dark"] .sw-dlg.is-running{border-color:rgba(74,222,128,.55);box-shadow:0 0 0 2px rgba(74,222,128,.16),0 6px 18px rgba(0,0,0,.28)}
[data-sw-theme="dark"] .sw-dlg.is-running:hover{border-color:#4ade80;box-shadow:0 0 0 3px rgba(74,222,128,.22),0 8px 22px rgba(0,0,0,.34)}
[data-sw-theme="dark"] .sw-dlg.is-approval-pulse{border-color:#f59e0b;box-shadow:0 0 0 2px rgba(245,158,11,.24),0 6px 18px rgba(0,0,0,.28)}
[data-sw-theme="dark"] .sw-dlg.is-approval-pulse:hover{border-color:#fbbf24}
[data-sw-theme="dark"] .sw-dlg-run-badge{background:var(--sw-pill-green-bg,rgba(16,185,129,.16));color:var(--sw-pill-green-fg,#6ee7b7)}
[data-sw-theme="dark"] .sw-dlg-run-dot{background:#4ade80;box-shadow:0 0 0 2.5px rgba(74,222,128,.30)}
[data-sw-theme="dark"] .sw-dlg-appr-badge{background:var(--sw-pill-amber-bg,rgba(245,158,11,.16));color:var(--sw-pill-amber-fg,#fcd34d)}
[data-sw-theme="dark"] .sw-dlg-blk-badge{background:var(--sw-pill-red-bg,rgba(239,68,68,.16));color:var(--sw-pill-red-fg,#fca5a5)}
[data-sw-theme="dark"] .sw-dlg-prog-bar.is-running{background:linear-gradient(90deg,#22c55e 0%,#4ade80 45%,#10b981 100%);background-size:200% 100%}
[data-sw-theme="dark"] .sw-home-catsec-run{background:#4ade80;box-shadow:0 0 0 2.5px rgba(74,222,128,.30)}
[data-sw-theme="dark"] .sw-dlg-star{color:#52525b}
[data-sw-theme="dark"] .sw-dlg-star:hover:not(:disabled){background:rgba(245,158,11,.14);color:#fbbf24}
[data-sw-theme="dark"] .sw-dlg-star.on{color:#fbbf24}
[data-sw-theme="dark"] .sw-dlg-star.on:hover:not(:disabled){background:rgba(245,158,11,.22);color:#fcd34d}
[data-sw-theme="dark"] .sw-dlg-cat{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.32);color:#93c5fd}
[data-sw-theme="dark"] .sw-dlg-cat:hover,[data-sw-theme="dark"] .sw-dlg-cat.on{background:rgba(59,130,246,.26);border-color:#60a5fa;color:#dbeafe}
[data-sw-theme="dark"] .sw-dlg-cat-add{border-color:#35353c;color:#9a9aa3}
[data-sw-theme="dark"] .sw-dlg-cat-add:hover{border-color:#60a5fa;background:#222227;color:#93c5fd}
[data-sw-theme="dark"] .sw-home-menu-sep{background:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-home-menu-grp{color:#8e8e98}
[data-sw-theme="dark"] .sw-cat-pick{background:#212125;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-cat-pick:hover:not(:disabled){background:rgba(59,130,246,.16);border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-cat-pick.on{background:rgba(59,130,246,.22);border-color:#60a5fa;color:#dbeafe}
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
[data-sw-theme="dark"] .sw-home-catsec-addbtn{color:#a1a1aa}
[data-sw-theme="dark"] .sw-home-catsec-addbtn:hover:not(:disabled){background:rgba(255,255,255,.10);color:#ffffff}
[data-sw-theme="dark"] .sw-todo-done-tog{background:transparent;border:none;color:#8e8e98}
[data-sw-theme="dark"] .sw-todo-done-tog:hover{background:rgba(255,255,255,.07);color:#f4f4f6}
[data-sw-theme="dark"] .sw-todo-done-tog.is-zero{color:#71717a;opacity:.78}
[data-sw-theme="dark"] .sw-todo-done-tog.is-zero:hover{color:#e4e4ea;opacity:1}
[data-sw-theme="dark"] .sw-home-catsec-empty{background:rgba(27,27,30,.5);border-color:#32323a;color:#9a9aa3}
[data-sw-theme="dark"] .sw-home-cat-dropnew{background:transparent;border-color:#34343c;color:#9e9ea8}
[data-sw-theme="dark"] .sw-home-cat-dropnew:hover,[data-sw-theme="dark"] .sw-home-cat-dropnew:focus-visible{background:rgba(255,255,255,.04);border-color:#52525e;color:#e8e8ed}
[data-sw-theme="dark"] .sw-home-cat-dropnew.is-drop-target{background:rgba(59,130,246,.14);border-color:#60a5fa;color:#93c5fd}
[data-sw-theme="dark"] .sw-home-cat-dropnew-sub{color:#9a9aa3}
[data-sw-theme="dark"] .sw-todo-swap-btn,[data-sw-theme="dark"] .sw-todo-collapse-btn{border-color:transparent;background:transparent;color:var(--sw-mut)}
[data-sw-theme="dark"] .sw-todo-swap-btn:hover,[data-sw-theme="dark"] .sw-todo-collapse-btn:hover{background:rgba(255,255,255,.07);border-color:transparent;color:#f4f4f6}
[data-sw-theme="dark"] .sw-todo-quickbar{background:#353538;border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-todo-quickbar:focus-within{border-color:#3b82f6;box-shadow:0 0 0 3px rgba(59,130,246,.16)}
[data-sw-theme="dark"] .sw-todo-opt-pill{color:#9a9aa6}
[data-sw-theme="dark"] .sw-todo-opt-pill:hover{background:rgba(255,255,255,.08);color:#f4f4f6}
[data-sw-theme="dark"] .sw-todo-opt-pill.has-val{background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.38);color:#93c5fd}
[data-sw-theme="dark"] .sw-todo-pop{background:#2d2d2f;border-color:#45454a;box-shadow:0 16px 38px rgba(0,0,0,.48)}
[data-sw-theme="dark"] .sw-todo-pop-opt{color:#e4e4ea}
[data-sw-theme="dark"] .sw-todo-pop-opt:hover{background:#39393d}
[data-sw-theme="dark"] .sw-todo-pop-opt.on{background:rgba(59,130,246,.20);color:#93c5fd}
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
[data-sw-theme="dark"] .sw-cat-cmp{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-dlg-scn{background:var(--sw-pill-neutral-bg);border-color:transparent;color:var(--sw-pill-neutral-fg)}

/* ==== 4. 项目工作台 ==== */
[data-sw-theme="dark"] .sw-info-help-pop,[data-sw-theme="dark"] .sw-tabdrop{background:var(--sw-pane-main);color:#ececf1;border-color:var(--sw-line)}
[data-sw-theme="dark"] .sw-info-help-btn{background:#232327;border-color:#35353c;color:#9a9aa3}
[data-sw-theme="dark"] .sw-info-help-btn:hover{background:#2c2c31;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-info-help-btn.on{background:rgba(59,130,246,.16);border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-info-help-hd{color:#ececf1;border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-info-help-k{color:#9a9aa3}
[data-sw-theme="dark"] .sw-info-help-v{color:#ececf1}
[data-sw-theme="dark"] .sw-info-help-text{color:#d4d4d8}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-theme.on{background:rgba(255,255,255,.09);color:#f4f4f6}
[data-sw-theme="dark"] .sw-h1-scroll-wrap,[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-scroll-wrap{--sw-hscroll-bg:#1b1b1e !important}
[data-sw-theme="dark"] .sw-pi-drop:hover,[data-sw-theme="dark"] .sw-pi-drop.over{background:rgba(59,130,246,.12);border-color:#3b82f6}
[data-sw-theme="dark"] .sw-pi-warn{background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.28);color:#fde68a}
[data-sw-theme="dark"] .sw-pi-row{border-bottom-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-pi-title:hover,[data-sw-theme="dark"] .sw-pi-title:focus{background:#141416;border-color:#35353c;color:#ffffff}
[data-sw-theme="dark"] .sw-pi-pill.mod{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.32);color:#93c5fd}
[data-sw-theme="dark"] .sw-pi-tag.ok{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.28);color:#34d399}
[data-sw-theme="dark"] .sw-pi-tag.blank{background:#212125;border-color:#2a2a2f;color:#9a9aa3}
[data-sw-theme="dark"] .sw-pi-tag.lead{background:rgba(59,130,246,.14);border-color:rgba(59,130,246,.30);color:#93c5fd}
[data-sw-theme="dark"] .sw-pi-depth-note,[data-sw-theme="dark"] .sw-pi-depth-lbl,[data-sw-theme="dark"] .sw-pi-lib{color:#d4d4d8}
[data-sw-theme="dark"] .sw-pi-depth-btn{color:#9a9aa3}
[data-sw-theme="dark"] .sw-pi-lib-banner{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.3);color:#34d399}
[data-sw-theme="dark"] .sw-body{background:var(--sw-canvas)}
[data-sw-theme="dark"] .sw-top-island{background:var(--sw-pane-main);border-color:var(--sw-hairline);box-shadow:var(--sw-pane-shadow)}
[data-sw-theme="dark"] .sw-left{background:transparent;border:none;box-shadow:none}
[data-sw-theme="dark"] .sw-left-ctrl-island,[data-sw-theme="dark"] .sw-left-tree-island,[data-sw-theme="dark"] .sw-detail{background:var(--sw-pane-main);border-color:var(--sw-hairline);box-shadow:var(--sw-pane-shadow)}
[data-sw-theme="dark"] .sw-panel{background:var(--sw-pane-main)}
[data-sw-theme="dark"] .sw-head{background:var(--sw-pane-main);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-top-island>.sw-head{background:transparent;border-bottom:none}
[data-sw-theme="dark"] .sw-top-island>.sw-head .sw-h1-scroll-wrap{--sw-hscroll-bg:var(--sw-pane-main) !important}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-sep,[data-sw-theme="dark"] .sw-h1-sep,[data-sw-theme="dark"] .sw-panel-h-sep{background:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-nav{background:transparent;border-color:transparent;color:#e4e4e8}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-nav:hover:not(:disabled){background:rgba(255,255,255,.07);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-tool{color:#e4e4e8}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-tool:hover:not(:disabled){background:rgba(255,255,255,.07);color:#ffffff}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-tool:active:not(:disabled){background:rgba(255,255,255,.11)}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-sub{background:transparent;border-color:transparent;color:#e4e4e8}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-sub:hover:not(:disabled){background:rgba(255,255,255,.07);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-tool:disabled,[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-sub:disabled,
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-pri:disabled{background:#1e1e22;border-color:transparent;color:#63636c}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-pri-dock{border-left-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-title-btn:hover{color:#ffffff;background:rgba(255,255,255,.07)}
[data-sw-theme="dark"] .sw-title-btn:active{background:rgba(255,255,255,.11)}
[data-sw-theme="dark"] .sw-tabbar{background:transparent;border-bottom:none}
[data-sw-theme="dark"] .sw-top-island>.sw-tabbar{background:transparent;border-top-color:var(--sw-hairline);border-bottom:none}
[data-sw-theme="dark"] .sw-tab{background:transparent;border-color:transparent;color:#a1a1aa}
[data-sw-theme="dark"] .sw-tab:hover{background:rgba(255,255,255,.05);border-color:transparent;color:#ececf1}
[data-sw-theme="dark"] .sw-tab.on{background:rgba(255,255,255,.085);border-color:transparent;color:#f4f4f6;box-shadow:none}
[data-sw-theme="dark"] .sw-tab-p{color:#71717a}
[data-sw-theme="dark"] .sw-tab.on .sw-tab-p,[data-sw-theme="dark"] .sw-tab-x{color:#9a9aa3}
[data-sw-theme="dark"] .sw-tab-x:hover{background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-tab.on .sw-tab-x:hover{background:#35353c;color:#ffffff}
[data-sw-theme="dark"] .sw-tabonly{background:transparent;border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-tabonly:hover{background:rgba(255,255,255,.06);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-tabonly.on{background:rgba(255,255,255,.09);border-color:transparent;color:#f4f4f6}
[data-sw-theme="dark"] .sw-tabbar-cur,[data-sw-theme="dark"] .sw-body.sw-mode-mobile .sw-tabbar-cur{background:#27272c;border-color:#3f3f46;color:#f4f4f6}
[data-sw-theme="dark"] .sw-tabbar-cur-p,[data-sw-theme="dark"] .sw-body.sw-mode-mobile .sw-tabbar-cur-p{color:#93c5fd}
[data-sw-theme="dark"] .sw-tabdrop-hd{background:#212125;border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-tabdrop-in{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-tabdrop-row{color:#e4e4e7}
[data-sw-theme="dark"] .sw-tabdrop-row:hover{background:#222227;color:#ffffff}
[data-sw-theme="dark"] .sw-tabdrop-row.on{background:#26262b;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-tabdrop-hid{background:#141416;border-color:#2a2a2f;color:#9a9aa3}
[data-sw-theme="dark"] .sw-tabdrop-segb:hover:not(.on):not(.active),[data-sw-theme="dark"] .sw-toolbar .sw-seg button:hover:not(.on){background:rgba(255,255,255,.06);color:#f4f4f6}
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
[data-sw-theme="dark"] .sw-stat.b .n,[data-sw-theme="dark"] .sw-stat-blocked .n,[data-sw-theme="dark"] .sw-stat.warn .n{color:#f87171}
[data-sw-theme="dark"] .sw-stat.zero .n{color:#6e6e77}
[data-sw-theme="dark"] .sw-stat.zero .l{color:#82828c}
[data-sw-theme="dark"] .sw-stat-log{background:transparent}
[data-sw-theme="dark"] .sw-stat-log:hover{background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-left-ctrl-island .sw-workhead{border-bottom:none}
[data-sw-theme="dark"] .sw-toolbar .sw-seg{background:rgba(0,0,0,.22);border:1px solid transparent}
[data-sw-theme="dark"] .sw-toolbar .sw-seg button{color:#9a9aa3}
[data-sw-theme="dark"] .sw-toolbar .sw-seg button.on,[data-sw-theme="dark"] .sw-tabdrop-segb.on,[data-sw-theme="dark"] .sw-tabdrop-segb.active{background:var(--sw-seg-on-bg);color:var(--sw-seg-on-fg);box-shadow:0 1px 2px rgba(0,0,0,.45)}
[data-sw-theme="dark"] .sw-mod-t,[data-sw-theme="dark"] .sw-mod-t.pre,[data-sw-theme="dark"] .sw-node-merged-top .sw-nt{color:#ececf1}
[data-sw-theme="dark"] .sw-hnum{color:#a6a6b0}
[data-sw-theme="dark"] .sw-mod-t>.sw-hnum,[data-sw-theme="dark"] .sw-node-merged-top .sw-nt>.sw-hnum{color:inherit}
[data-sw-theme="dark"] .sw-mod-pre-tag{background:rgba(59,130,246,.14);border-color:rgba(59,130,246,.28);color:#93c5fd}
[data-sw-theme="dark"] .sw-mod-h:hover,[data-sw-theme="dark"] .sw-node:hover{background:rgba(255,255,255,.055)}
[data-sw-theme="dark"] .sw-mod-h.drop{background:rgba(59,130,246,.14);outline:1px dashed #3b82f6}
[data-sw-theme="dark"] .sw-node.on{background:rgba(255,255,255,.09);box-shadow:inset 2px 0 0 #3b82f6;color:#f4f4f6}
[data-sw-theme="dark"] .sw-nt-edit{background:#141416;color:#ececf1}
[data-sw-theme="dark"] .sw-nd-chg{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.30);color:#fca5a5}
[data-sw-theme="dark"] .sw-nd-chg:hover{background:rgba(239,68,68,.24)}
[data-sw-theme="dark"] .sw-node.on .sw-el{color:#bfdbfe}
[data-sw-theme="dark"] .sw-ns{background:transparent;border-color:transparent;color:#9a9aa3}
[data-sw-theme="dark"] .sw-ns.writing{background:rgba(59,130,246,.14);border-color:transparent;color:#60a5fa}
[data-sw-theme="dark"] .sw-ns.review{background:rgba(139,92,246,.14);border-color:transparent;color:#a78bfa}
[data-sw-theme="dark"] .sw-ns.done{background:transparent;border-color:transparent;color:#34d399;opacity:.72}
[data-sw-theme="dark"] .sw-ns.rework,[data-sw-theme="dark"] .sw-ns.done.wait{background:transparent;border-color:transparent;color:#d9a043;opacity:.85}
[data-sw-theme="dark"] .sw-ns.rework::before,[data-sw-theme="dark"] .sw-ns.done.wait::before{background:#d9a043}
[data-sw-theme="dark"] .sw-ns.blocked{background:rgba(239,68,68,.15);border-color:transparent;color:#f87171}
[data-sw-theme="dark"] .sw-node .sw-ns.is-dot-only{opacity:1}
[data-sw-theme="dark"] .sw-node .sw-ns.is-dot-only.done::before{background:#22c55e;opacity:1}
[data-sw-theme="dark"] .sw-node .sw-ns.is-dot-only.done.wait::before{background:#f59e0b;opacity:1}
[data-sw-theme="dark"] .sw-node:hover .sw-usage,[data-sw-theme="dark"] .sw-node:focus-within .sw-usage,[data-sw-theme="dark"] .sw-mod-h:hover .sw-usage,
[data-sw-theme="dark"] .sw-mod-h:focus-within .sw-usage{color:#9a9aa3}
[data-sw-theme="dark"] .sw-mod-total-cost-l{color:#7e7e88}
[data-sw-theme="dark"] .sw-mod-total-cost-v,[data-sw-theme="dark"] .sw-node-more{color:#9a9aa3}
[data-sw-theme="dark"] .sw-node-more:hover{background:rgba(255,255,255,.08);color:#ffffff}
[data-sw-theme="dark"] .sw-chipn,[data-sw-theme="dark"] .sw-dep-pick,[data-sw-theme="dark"] .sw-outline-drawer{background:var(--sw-pane-main);border-color:var(--sw-line);color:#ececf1}
[data-sw-theme="dark"] .sw-outline-hd,[data-sw-theme="dark"] .sw-outline-flt{background:var(--sw-pane-main);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-outline-title{color:#ececf1}
[data-sw-theme="dark"] .sw-outline-cnt{background:var(--sw-pill-neutral-bg);color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-outline-overview{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-outline-overview:hover{background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-outline-fold{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-outline-fold:hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-outline-fold:disabled{background:rgba(255,255,255,.03);border-color:transparent;color:#62626c;opacity:.78}
[data-sw-theme="dark"] .sw-outline-pills.sw-uip-pills-hs{--sw-hscroll-bg:var(--sw-pane-main)}
[data-sw-theme="dark"] .sw-chipn:hover{background:#222227;border-color:#35353c}
[data-sw-theme="dark"] .sw-chipn-wait{background:var(--sw-pill-neutral-bg,rgba(255,255,255,.1));color:var(--sw-pill-neutral-fg,#d4d4d8)}
[data-sw-theme="dark"] .sw-chipn-wait.is-blocked{background:var(--sw-pill-red-bg,rgba(248,113,113,.2));color:var(--sw-pill-red-fg,#fca5a5)}
[data-sw-theme="dark"] .sw-chipn-wait.is-form{background:var(--sw-pill-amber-bg,rgba(251,191,36,.2));color:var(--sw-pill-amber-fg,#fcd34d)}
[data-sw-theme="dark"] .sw-chipn-ext{background:var(--sw-pill-blue-bg,rgba(59,130,246,.18));color:var(--sw-pill-blue-fg,#93c5fd)}
[data-sw-theme="dark"] .sw-chipn-ext.is-ready{background:var(--sw-pill-green-bg,rgba(16,185,129,.16));color:var(--sw-pill-green-fg,#6ee7b7)}
[data-sw-theme="dark"] .sw-chipn-ext.is-warn{background:var(--sw-pill-amber-bg,rgba(245,158,11,.16));color:var(--sw-pill-amber-fg,#fcd34d)}
[data-sw-theme="dark"] .sw-chipn-ext.is-missing{background:var(--sw-pill-red-bg,rgba(239,68,68,.16));color:var(--sw-pill-red-fg,#fca5a5)}
[data-sw-theme="dark"] .sw-unit-extdeps{background:var(--sw-modal-side,#252527);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-unit-extdeps-title,[data-sw-theme="dark"] .sw-unit-extdeps-row-t{color:#ececf1}
[data-sw-theme="dark"] .sw-unit-extdeps-cnt{background:var(--sw-pill-neutral-bg);color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-unit-extdeps-note{color:#a1a1aa}
[data-sw-theme="dark"] .sw-unit-extdeps-list{border-top-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-unit-extdeps-st.is-ready{background:var(--sw-pill-green-bg);color:var(--sw-pill-green-fg)}
[data-sw-theme="dark"] .sw-unit-extdeps-st.is-warn{background:var(--sw-pill-amber-bg);color:var(--sw-pill-amber-fg)}
[data-sw-theme="dark"] .sw-unit-extdeps-st.is-missing{background:var(--sw-pill-red-bg);color:var(--sw-pill-red-fg)}
[data-sw-theme="dark"] .sw-unit-extdeps-st.is-draft{background:var(--sw-pill-blue-bg);color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-unit-extdeps-kind{background:var(--sw-pill-purple-bg);color:var(--sw-pill-purple-fg)}
[data-sw-theme="dark"] .sw-unit-extdeps-warn{color:var(--sw-pill-amber-fg,#fcd34d)}
[data-sw-theme="dark"] .sw-outline-pill{background:rgba(255,255,255,.06);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-outline-pill.on{background:#2563eb;border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-panel-title,[data-sw-theme="dark"] .sw-art-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-toolbar .sw-mini:not(.pri):not(.danger),[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini,
[data-sw-theme="dark"] .sw-panel-h-acts .sw-panel-expand{background:rgba(255,255,255,.055);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-toolbar .sw-mini:not(.pri):not(.danger):hover:not(:disabled),[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini:hover:not(:disabled),
[data-sw-theme="dark"] .sw-panel-h-acts .sw-panel-expand:hover:not(:disabled){background:rgba(255,255,255,.11);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-toolbar .sw-mini:not(.pri):not(.danger):disabled,[data-sw-theme="dark"] .sw-toolbar .sw-mini.pri:disabled,
[data-sw-theme="dark"] .sw-toolbar .sw-mini.pri:disabled:hover,[data-sw-theme="dark"] .sw-toolbar .sw-mini.sw-tb-run-idle:disabled,
[data-sw-theme="dark"] .sw-toolbar .sw-mini.sw-tb-run-idle:disabled:hover,[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini:disabled,
[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini.pri:disabled,[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini.pri:disabled:hover,
[data-sw-theme="dark"] .sw-btn.sw-act-sec:disabled,[data-sw-theme="dark"] .sw-btn.sw-act-sec:disabled:hover{background:rgba(255,255,255,.03);border-color:transparent;color:#62626c;opacity:.78;font-weight:500;box-shadow:none}
[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini.pri:not(:disabled){background:var(--sw-pri-bg);border-color:var(--sw-pri-bg);color:#ffffff;font-weight:600}
[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini.pri:hover:not(:disabled){background:var(--sw-pri-hov);border-color:var(--sw-pri-hov);color:#ffffff}
[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini.danger,[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini.danger.solid{background:var(--sw-danger-bg);border-color:var(--sw-danger-bg);color:#ffffff;font-weight:600}
[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini.danger:hover:not(:disabled),[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini.danger.solid:hover:not(:disabled){background:var(--sw-danger-hov);border-color:var(--sw-danger-hov);color:#ffffff}
[data-sw-theme="dark"] .sw-toolbar .sw-mini.pri.sw-tb-run-blocked:not(:disabled),[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini.pri.sw-tb-run-blocked:not(:disabled){background:#dc2626;border-color:#ef4444;color:#ffffff;font-weight:600}
[data-sw-theme="dark"] .sw-toolbar .sw-mini.pri.sw-tb-run-blocked:hover:not(:disabled),[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini.pri.sw-tb-run-blocked:hover:not(:disabled){background:#ef4444;border-color:#f87171;color:#ffffff}
[data-sw-theme="dark"] .sw-toolbar .sw-mini.pri.sw-tb-run-stale:not(:disabled),[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini.pri.sw-tb-run-stale:not(:disabled){background:#f59e0b;border-color:#fbbf24;color:#18181b;font-weight:600}
[data-sw-theme="dark"] .sw-toolbar .sw-mini.pri.sw-tb-run-stale:hover:not(:disabled),[data-sw-theme="dark"] .sw-panel-h-acts .sw-mini.pri.sw-tb-run-stale:hover:not(:disabled){background:#fbbf24;border-color:#fcd34d;color:#18181b}
[data-sw-theme="dark"] .sw-tb-run-stale .sw-run-cnt{background:rgba(24,24,27,.2);color:#18181b}
[data-sw-theme="dark"] .sw-panel-h>.sw-panel-expand{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-panel-h>.sw-panel-expand:hover{background:rgba(255,255,255,.12);color:#ffffff}
[data-sw-theme="dark"] .sw-panel-h-acts .sw-panel-expand.on{background:rgba(255,255,255,.11);border-color:transparent;color:#f4f4f6}
[data-sw-theme="dark"] .sw-panel-tocbtn{background:rgba(255,255,255,.05);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-panel-tocbtn:hover,[data-sw-theme="dark"] .sw-panel-tocbtn.on{background:rgba(255,255,255,.10);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-panel-back,[data-sw-theme="dark"] .sw-btn.sw-act-sec,[data-sw-theme="dark"] .sw-btn.sw-act-regen{background:rgba(255,255,255,.055);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-panel-back:hover,[data-sw-theme="dark"] .sw-btn.sw-act-sec:hover:not(:disabled){background:rgba(255,255,255,.11);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-btn.sw-act-regen:hover:not(:disabled),[data-sw-theme="dark"] .sw-art-btn.sw-act-regen:hover:not(:disabled){background:rgba(239,68,68,.12);border-color:transparent;color:#fca5a5}
[data-sw-theme="dark"] .sw-block,[data-sw-theme="dark"] .sw-block-art,[data-sw-theme="dark"] .sw-block-b,[data-sw-theme="dark"] .sw-infobar-b,
[data-sw-theme="dark"] .sw-ucmt-form,[data-sw-theme="dark"] .sw-ucmt-item,[data-sw-theme="dark"] .sw-att,[data-sw-theme="dark"] .sw-sync-row{background:#1b1b1e;color:#ececf1;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-block-h,[data-sw-theme="dark"] .sw-block-art>.sw-block-h,[data-sw-theme="dark"] .sw-ucmt-item.closed,
[data-sw-theme="dark"] .sw-sync-orphans,[data-sw-theme="dark"] .sw-sync-row.idle{background:#212125;color:#e4e4e7;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-detail .sw-block-art{border:none;border-radius:0;background:transparent}
[data-sw-theme="dark"] .sw-detail .sw-block-art>.sw-block-h{border-radius:0;background:var(--sw-pane-main);border-bottom:1px solid var(--sw-hairline)}
[data-sw-theme="dark"] .sw-detail .sw-block-art>.sw-block-b{background:transparent}
[data-sw-theme="dark"] .sw-art-btn{background:rgba(255,255,255,.055);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-art-btn:hover:not(:disabled),[data-sw-theme="dark"] .sw-art-btn.on{background:rgba(255,255,255,.11);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-art-btn:disabled{background:rgba(255,255,255,.03);border-color:transparent;color:#62626c;opacity:.78}
[data-sw-theme="dark"] .sw-art-dot{background:#3f3f46}
[data-sw-theme="dark"] .sw-infobar{background:rgba(255,255,255,.03);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-infobar.is-ok{background:rgba(16,185,129,.08);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-infobar.is-warn{background:rgba(245,158,11,.08);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-infobar.is-info{background:rgba(59,130,246,.08);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-infobar.is-muted{background:rgba(255,255,255,.03);border-color:transparent;color:#a1a1aa}
[data-sw-theme="dark"] .sw-infobar-btn{background:transparent;border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-infobar-btn:hover:not(:disabled){background:rgba(255,255,255,.08);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-ucmt-ta{background:#141416;color:#ececf1;border-color:#35353c}
[data-sw-theme="dark"] .sw-ucmt-author,[data-sw-theme="dark"] .sw-ucmt-text,[data-sw-theme="dark"] .sw-att-name{color:#e4e4e7}
[data-sw-theme="dark"] .sw-ucmt-quote{border-left-color:#3f3f46;color:#9a9aa3}
[data-sw-theme="dark"] .sw-ucmt-src.docx_comments{background:rgba(245,158,11,.14);border-color:rgba(245,158,11,.30);color:#fbbf24}
[data-sw-theme="dark"] .sw-ucmt-src.inline{background:rgba(59,130,246,.14);border-color:rgba(59,130,246,.30);color:#60a5fa}
[data-sw-theme="dark"] .sw-ucmt-src.revision{background:rgba(139,92,246,.14);border-color:rgba(139,92,246,.30);color:#a78bfa}
[data-sw-theme="dark"] .sw-ucmt-st.done{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.28);color:#34d399}
[data-sw-theme="dark"] .sw-mat-ico{background:rgba(59,130,246,.16);color:#60a5fa}
[data-sw-theme="dark"] .sw-mat-ver{background:rgba(99,102,241,.16);border-color:rgba(129,140,248,.32);color:#c7d2fe}
[data-sw-theme="dark"] .sw-mat-linked{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.28);color:#34d399}
[data-sw-theme="dark"] .sw-att:hover,[data-sw-theme="dark"] .sw-sync-row:hover{background:#222227;border-color:#35353c}
[data-sw-theme="dark"] .sw-sync-row.sel{background:#26262b}
[data-sw-theme="dark"] .sw-chip{color:#d4d4d8}
[data-sw-theme="dark"] .sw-md-code{background:#141416;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-md code{background:#141416;color:#93c5fd}
[data-sw-theme="dark"] .sw-md-table th{background:#212125;color:#ececf1;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-md-table td{border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)),
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-p,
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-h,
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-cap{font-family:var(--sw-font-sans) !important}
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table,
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table th,
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table td{font-family:var(--sw-font-sans) !important;border-color:#4a4a52 !important}
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table th[data-doc-default-hdr="1"],
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table td[data-doc-default-hdr="1"]{background-color:#353538 !important;color:#f4f4f7 !important}
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table td:not([style*="background-color"]),
[data-sw-theme="dark"] .sw-md:not(.sw-md-paper):not(.sw-a4-paper):not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-md-table th:not([style*="background-color"]){color:#f0f0f4 !important}
[data-sw-theme="dark"] .sw-art-editmodal .sw-closeguard,[data-sw-theme="dark"] .sw-sync-banner.warn{background:rgba(245,158,11,.10);border-color:rgba(245,158,11,.28);color:#fde68a}
[data-sw-theme="dark"] .sw-md-img-vector{background:#1f2128;border-color:#3a3e4c;color:#cbd5e1}
[data-sw-theme="dark"] .sw-reconfirm,[data-sw-theme="dark"] .sw-sync-b-deps,[data-sw-theme="dark"] .sw-sync-run{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.32);color:#fbbf24}
[data-sw-theme="dark"] .sw-sync-banner.err,[data-sw-theme="dark"] .sw-depsbd,[data-sw-theme="dark"] .sw-depsbd.soft,[data-sw-theme="dark"] .sw-sync-b-cancel{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.30);color:#fca5a5}
[data-sw-theme="dark"] .sw-sync-banner.ok,[data-sw-theme="dark"] .sw-sync-uptodate{background:rgba(16,185,129,.12);border-color:rgba(16,185,129,.28);color:#34d399}
[data-sw-theme="dark"] .sw-sync-b-add{background:rgba(59,130,246,.10);border-color:rgba(59,130,246,.28);color:#bfdbfe}
[data-sw-theme="dark"] .sw-sync-act:hover:not(:disabled){background:#27272c;border-color:#3f3f46;color:#ffffff}
[data-sw-theme="dark"] .sw-tab.is-approval-pulse{border-color:#f59e0b !important;background:rgba(245,158,11,.16) !important;color:#fde68a !important}
[data-sw-theme="dark"] .sw-mod-h.on{background:#26262b;border-color:#3f3f46;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-lid-v{background:#232327;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-node-cover.is-standalone{background:transparent;border:none}
[data-sw-theme="dark"] .sw-node-cover.is-standalone:hover{background:rgba(255,255,255,.055)}
[data-sw-theme="dark"] .sw-node-cover.is-standalone.on{background:rgba(255,255,255,.09);box-shadow:inset 2px 0 0 #3b82f6;color:#f4f4f6}
[data-sw-theme="dark"] .sw-node-cover .sw-nt{color:#ececf1}
[data-sw-theme="dark"] .sw-covpanel-src{background:#232327;color:#d4d4d8;border-color:transparent}
[data-sw-theme="dark"] .sw-covpanel-src.is-project{background:rgba(59,130,246,.16);color:#93c5fd;border-color:transparent}
[data-sw-theme="dark"] .sw-covpanel-src.is-library{background:rgba(16,185,129,.16);color:#6ee7b7;border-color:transparent}
[data-sw-theme="dark"] .sw-covpanel-name{color:#a1a1aa}
[data-sw-theme="dark"] .sw-covpanel .sw-panel-h-acts .sw-covpanel-sel{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-covpanel .sw-panel-h-acts .sw-covpanel-sel:hover:not(:disabled){background:rgba(255,255,255,.10);color:#ffffff}
[data-sw-theme="dark"] .sw-covpanel .sw-panel-h-acts .sw-covpanel-sel.is-open{background:rgba(255,255,255,.10);border-color:rgba(96,165,250,.45);color:#ffffff}
[data-sw-theme="dark"] .sw-covpanel .sw-panel-h-acts .sw-covpanel-sel.is-staged{border-color:#60a5fa;background:rgba(59,130,246,.16);color:#bfdbfe}
[data-sw-theme="dark"] .sw-covpanel-mobbar{background:var(--sw-pane-main);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-covpanel-mobbar-hs{--sw-hscroll-bg:var(--sw-pane-main)}
[data-sw-theme="dark"] .sw-covpanel-mobbar .sw-covpanel-sel{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-covpanel-mobbar .sw-covpanel-sel:hover:not(:disabled){background:rgba(255,255,255,.10);color:#ffffff}
[data-sw-theme="dark"] .sw-covpanel-mobbar .sw-covpanel-sel.is-open{background:rgba(255,255,255,.10);border-color:rgba(96,165,250,.45);color:#ffffff}
[data-sw-theme="dark"] .sw-covpanel-mobbar .sw-covpanel-sel.is-staged{border-color:#60a5fa;background:rgba(59,130,246,.16);color:#bfdbfe}
[data-sw-theme="dark"] .sw-covpanel-mobbar .sw-mini:not(.pri):not(.danger){background:rgba(255,255,255,.055);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-covpanel-mobbar .sw-mini:not(.pri):not(.danger):hover:not(:disabled){background:rgba(255,255,255,.11);color:#ffffff}
[data-sw-theme="dark"] .sw-covpanel-warnpill{background:rgba(245,158,11,.14);border-color:rgba(251,191,36,.34);color:#fde68a}
[data-sw-theme="dark"] .sw-covpanel-warnpill:hover,[data-sw-theme="dark"] .sw-covpanel-warnpill.on{background:rgba(245,158,11,.24);border-color:rgba(251,191,36,.55)}
[data-sw-theme="dark"] .sw-covpanel-warnpop{background:#1b1b1e;border-color:rgba(251,191,36,.38);color:#ececf1;box-shadow:0 12px 32px rgba(0,0,0,.5)}
[data-sw-theme="dark"] .sw-covpanel-warnpop-h{background:rgba(245,158,11,.14);border-color:rgba(251,191,36,.28);color:#fde68a}
[data-sw-theme="dark"] .sw-covpanel-warnpop-list{color:#fde68a}
[data-sw-theme="dark"] .sw-panel-b.sw-covpanel-body{background:var(--sw-paper-stage,#222224)}
[data-sw-theme="dark"] .sw-covpanel-canvas .sw-covdesk{background:transparent !important;border:none;border-radius:0}
[data-sw-theme="dark"] .sw-covpanel-empty{background:#1b1b1e;border-color:#2a2a2f;color:#9a9aa3}
[data-sw-theme="dark"] .sw-covpanel-empty-t{color:#f4f4f6}
[data-sw-theme="dark"] .sw-panel-subh{background:var(--sw-pane-main);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-panel-subh-acts .sw-btn{background:rgba(255,255,255,.055);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-panel-subh-acts .sw-btn:hover:not(:disabled){background:rgba(255,255,255,.11);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-panel-subh-acts .sw-btn.pri:not(:disabled){background:var(--sw-pri-bg);border-color:var(--sw-pri-bg);color:#ffffff;font-weight:600}
[data-sw-theme="dark"] .sw-panel-subh-acts .sw-btn.pri:hover:not(:disabled){background:var(--sw-pri-hov);border-color:var(--sw-pri-hov);color:#ffffff}
[data-sw-theme="dark"] .sw-panel-subh-acts .sw-btn.warn:not(:disabled){background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.32);color:#fbbf24}
[data-sw-theme="dark"] .sw-panel-subh-acts .sw-btn.warn:hover:not(:disabled){background:rgba(245,158,11,.24);border-color:rgba(245,158,11,.46);color:#fde68a}
[data-sw-theme="dark"] .sw-panel-subh-acts .sw-btn.danger.solid:not(:disabled){background:var(--sw-danger-bg);border-color:var(--sw-danger-bg);color:#ffffff;font-weight:600}
[data-sw-theme="dark"] .sw-panel-subh-acts .sw-btn.danger.solid:hover:not(:disabled){background:var(--sw-danger-hov);border-color:var(--sw-danger-hov);color:#ffffff}
[data-sw-theme="dark"] .sw-panel-subh-acts .sw-btn.sw-act-regen:hover:not(:disabled){background:rgba(239,68,68,.12);border-color:transparent;color:#fca5a5}
[data-sw-theme="dark"] .sw-panel-subh-acts .sw-btn:disabled,[data-sw-theme="dark"] .sw-panel-subh-acts .sw-btn.pri:disabled,
[data-sw-theme="dark"] .sw-panel-subh-acts .sw-btn.warn:disabled,[data-sw-theme="dark"] .sw-panel-subh-acts .sw-btn.danger.solid:disabled,
[data-sw-theme="dark"] .sw-panel-subh-acts .sw-btn:disabled:hover{background:rgba(255,255,255,.03);border-color:transparent;color:#62626c;opacity:.78;font-weight:500;box-shadow:none}
[data-sw-theme="dark"] .sw-aux-pill{background:rgba(255,255,255,.055);color:#d4d4d8;border-color:transparent}
[data-sw-theme="dark"] .sw-aux-pill:hover{background:rgba(255,255,255,.10);color:#ffffff}
[data-sw-theme="dark"] .sw-aux-pill.is-muted{background:rgba(255,255,255,.045);color:#a1a1aa}
[data-sw-theme="dark"] .sw-aux-pill.is-muted:hover{background:rgba(255,255,255,.09);color:#e4e4e7}
[data-sw-theme="dark"] .sw-aux-pill.is-ok{background:rgba(16,185,129,.14);color:#6ee7b7}
[data-sw-theme="dark"] .sw-aux-pill.is-ok:hover{background:rgba(16,185,129,.22);color:#a7f3d0}
[data-sw-theme="dark"] .sw-aux-pill.is-warn{background:rgba(245,158,11,.15);color:#fcd34d}
[data-sw-theme="dark"] .sw-aux-pill.is-warn:hover{background:rgba(245,158,11,.23);color:#fde68a}
[data-sw-theme="dark"] .sw-aux-pill.is-info{background:rgba(59,130,246,.16);color:#93c5fd}
[data-sw-theme="dark"] .sw-aux-pill.is-info:hover{background:rgba(59,130,246,.24);color:#bfdbfe}
[data-sw-theme="dark"] .sw-aux-pill.active{border-color:#60a5fa;background:rgba(59,130,246,.20);color:#bfdbfe}
[data-sw-theme="dark"] .sw-aux-badge{background:rgba(255,255,255,.12);color:inherit}
[data-sw-theme="dark"] .sw-aux-badge.is-warn{background:rgba(245,158,11,.24);color:#fde68a}
[data-sw-theme="dark"] .sw-aux-badge.is-ok{background:rgba(16,185,129,.24);color:#6ee7b7}
[data-sw-theme="dark"] .sw-aux-badge.is-info{background:rgba(59,130,246,.24);color:#93c5fd}
[data-sw-theme="dark"] .sw-aux-pop{background:#353538;border-color:#3c3c40;color:#ececf1;color-scheme:dark;box-shadow:0 18px 46px rgba(0,0,0,.58),0 4px 14px rgba(0,0,0,.38)}
[data-sw-theme="dark"] .sw-aux-pop-h{background:#2d2d2f;border-bottom-color:#3c3c40}
[data-sw-theme="dark"] .sw-aux-tab{color:#a1a1aa}
[data-sw-theme="dark"] .sw-aux-tab:hover:not(.on){background:rgba(255,255,255,.06);color:#ececf1}
[data-sw-theme="dark"] .sw-aux-tab.on{background:#3b3b40;color:#f4f4f6;border-color:#4a4a52;box-shadow:none}
[data-sw-theme="dark"] .sw-aux-ctrl{color:#a1a1aa}
[data-sw-theme="dark"] .sw-aux-ctrl:hover{background:rgba(255,255,255,.08);color:#ffffff}
[data-sw-theme="dark"] .sw-aux-ctrl.on{background:rgba(59,130,246,.22);color:#93c5fd}
[data-sw-theme="dark"] .sw-aux-rv-meta{background:#2d2d2f}
[data-sw-theme="dark"] .sw-aux-rv-st.is-ok{background:rgba(16,185,129,.18);color:#6ee7b7}
[data-sw-theme="dark"] .sw-aux-rv-st.is-warn{background:rgba(245,158,11,.18);color:#fcd34d}
[data-sw-theme="dark"] .sw-aux-rv-st.is-info{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-aux-rv-st.is-muted{background:rgba(255,255,255,.08);color:#d4d4d8}
[data-sw-theme="dark"] .sw-aux-rv-at{color:#a1a1aa}
[data-sw-theme="dark"] .sw-aux-rv-item,[data-sw-theme="dark"] .sw-aux-rv-plain,[data-sw-theme="dark"] .sw-aux-cmt-item{background:#2d2d2f;border-color:#3c3c40;color:#ececf1}
[data-sw-theme="dark"] .sw-aux-rv-num{color:#9a9aa3}
[data-sw-theme="dark"] .sw-aux-rv-item .sw-review-fix{border-top-color:rgba(255,255,255,.08);color:#a1a1aa}
[data-sw-theme="dark"] .sw-aux-cmt-item.closed{background:#29292c;opacity:.85}
[data-sw-theme="dark"] .sw-aux-tip-item{background:#2d2d2f;border-color:#3c3c40;color:#e4e4e7}
[data-sw-theme="dark"] .sw-aux-tip-idx{color:#9a9aa3}
[data-sw-theme="dark"] .sw-aux-cmt-form{border-top-color:#3c3c40;background:transparent}
[data-sw-theme="dark"] .sw-aux-cmt-form .sw-ucmt-ta{background:#252527;border-color:#3c3c40;color:#ececf1;color-scheme:dark}
[data-sw-theme="dark"] .sw-aux-cmt-form .sw-ucmt-ta::placeholder{color:#71717a}
[data-sw-theme="dark"] .sw-aux-cmt-form .sw-mini.pri:disabled{background:#2c2c31;border-color:#3c3c40;color:#71717a;opacity:1}
[data-sw-theme="dark"] .sw-detail.is-dual-islands,[data-sw-theme="dark"] .sw-mid.is-swapped>.sw-detail.is-dual-islands,
[data-sw-theme="dark"] .sw-body.sw-detail-expanded .sw-detail.is-dual-islands,[data-sw-theme="dark"] .sw-detail.is-dual-islands>.sw-panel{background:transparent;border:none;box-shadow:none}
[data-sw-theme="dark"] .sw-detail.is-dual-islands .sw-detail-ctrl-island,[data-sw-theme="dark"] .sw-detail.is-dual-islands .sw-detail-body-island{background:var(--sw-pane-main);border-color:var(--sw-hairline);box-shadow:var(--sw-pane-shadow)}
[data-sw-theme="dark"] .sw-panel-h-titlewrap .sw-hdr-submeta,[data-sw-theme="dark"] .sw-panel-h-titlewrap .sw-hdr-submeta .sw-art-cnt,
[data-sw-theme="dark"] .sw-panel-h-titlewrap .sw-hdr-submeta .sw-art-at{color:#9a9aa3}
[data-sw-theme="dark"] .sw-aux-rz-bl::after,[data-sw-theme="dark"] .sw-aux-rz-br::after{border-color:#71717a}
[data-sw-theme="dark"] .sw-h1-tabs-zone>.sw-tabbar{background:transparent;border:none}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-more-btn{background:transparent;border-color:transparent;color:#e4e4e8}
[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-more-btn:hover,[data-sw-theme="dark"] .sw-h1.sw-h1-proj .sw-h1-more-btn.on{background:rgba(255,255,255,.08);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-h1-more-badge{background:rgba(245,158,11,.22);color:#fde68a}
[data-sw-theme="dark"] .sw-h1-more-pop{background:#353538;border-color:#3c3c40;color:#ececf1;box-shadow:0 18px 46px rgba(0,0,0,.58),0 4px 14px rgba(0,0,0,.38)}
[data-sw-theme="dark"] .sw-h1-more-pop .sw-cloud-dot{box-shadow:0 0 0 1.5px #353538}
[data-sw-theme="dark"] .sw-h1-more-sec{color:#9a9aa3}
[data-sw-theme="dark"] .sw-h1-more-sep{background:#3c3c40}
[data-sw-theme="dark"] .sw-h1-more-item{color:#e4e4e7}
[data-sw-theme="dark"] .sw-h1-more-item:hover:not(:disabled){background:rgba(255,255,255,.07);color:#ffffff}
[data-sw-theme="dark"] .sw-h1-more-item:disabled{color:#63636c}
[data-sw-theme="dark"] .sw-h1-more-ico{color:#a1a1aa}
[data-sw-theme="dark"] .sw-h1-more-item:hover:not(:disabled) .sw-h1-more-ico{color:#ffffff}
[data-sw-theme="dark"] .sw-h1-more-kbd,[data-sw-theme="dark"] .sw-h1-more-hint{color:#9a9aa3}
[data-sw-theme="dark"] .sw-h1-more-hint.is-warn{color:#fcd34d}
[data-sw-theme="dark"] .sw-h1-more-hint.is-info{color:#93c5fd}
[data-sw-theme="dark"] .sw-h1-more-theme-row{color:#e4e4e7}
[data-sw-theme="dark"] .sw-h1-more-theme-seg{background:#252527}
[data-sw-theme="dark"] .sw-h1-more-theme-opt{color:#a1a1aa}
[data-sw-theme="dark"] .sw-h1-more-theme-opt.on{background:#3f3f46;color:#f4f4f6;box-shadow:none}
[data-sw-theme="dark"] .sw-art-btn.sw-act-regen.active{background:rgba(239,68,68,.16);border-color:rgba(248,113,113,.32);color:#fca5a5}
[data-sw-theme="dark"] .sw-regen-pop{background:#353538;border-color:#3c3c40;color:#ececf1;color-scheme:dark;box-shadow:0 18px 46px rgba(0,0,0,.58),0 4px 14px rgba(0,0,0,.38)}
[data-sw-theme="dark"] .sw-regen-pop-h{background:#2d2d2f;border-bottom-color:#3c3c40}
[data-sw-theme="dark"] .sw-regen-pop-title{color:#ececf1}
[data-sw-theme="dark"] .sw-regen-tag{background:rgba(245,158,11,.18);color:#fcd34d}
[data-sw-theme="dark"] .sw-regen-tag.is-info{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-regen-pop-x{color:#a1a1aa}
[data-sw-theme="dark"] .sw-regen-pop-x:hover{background:rgba(255,255,255,.08);color:#ffffff}
[data-sw-theme="dark"] .sw-regen-ta{background:#252527;border-color:#3c3c40;color:#ececf1;color-scheme:dark}
[data-sw-theme="dark"] .sw-regen-ta::placeholder{color:#71717a}
[data-sw-theme="dark"] .sw-regen-ta:focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.18)}
[data-sw-theme="dark"] .sw-regen-pop-mode{color:#9a9aa3}
[data-sw-theme="dark"] .sw-regen-pop-mode.is-reject{color:#93c5fd}
[data-sw-theme="dark"] .sw-regen-cancel{background:rgba(255,255,255,.07);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-regen-cancel:hover{background:rgba(255,255,255,.12);color:#ffffff}
[data-sw-theme="dark"] .sw-pi-drop,[data-sw-theme="dark"] .sw-pi-stats,[data-sw-theme="dark"] .sw-pi-tree,[data-sw-theme="dark"] .sw-pi-prereq{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-pi-prereq-sel{background:var(--sw-modal-side);border-color:var(--sw-modal-bd);color:#ececf1}
[data-sw-theme="dark"] .sw-info-help-btn:not(.on){background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-info-help-btn:not(.on):hover{background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-pi-depth-seg{background:rgba(0,0,0,.22);border-color:transparent}
[data-sw-theme="dark"] .sw-pi-depth-btn.on{background:#3f3f46;border-color:transparent;color:#f4f4f6;box-shadow:0 1px 2px rgba(0,0,0,.42)}
[data-sw-theme="dark"] .sw-h1-more-theme-opt:hover:not(.on),[data-sw-theme="dark"] .sw-pi-depth-btn:hover:not(.on),
[data-sw-theme="dark"] .sw-pi-depth-btn:hover:not(:disabled):not(.on){color:#f4f4f6;background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-pi-pill,[data-sw-theme="dark"] .sw-pi-tag.sub,[data-sw-theme="dark"] .sw-human,[data-sw-theme="dark"] .sw-mat-unlinked,
[data-sw-theme="dark"] .sw-lid-c{background:var(--sw-pill-neutral-bg);border-color:transparent;color:var(--sw-pill-neutral-fg)}

/* ==== 5. 编辑器与表格 ==== */
/* 悬浮编辑器工具栏、块编辑器与封面直编 */
[data-sw-theme="dark"] .sw-ed-ribbon .sw-ribbon-scroll-wrap,[data-sw-theme="dark"] .sw-covlib-ribbon .sw-ribbon-scroll-wrap{--sw-hscroll-bg:var(--sw-modal-bg,#2d2d2f) !important}
[data-sw-theme="dark"] .sw-tb-sep{background:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-be-tip{background:rgba(245,158,11,.10);border-color:rgba(245,158,11,.28);color:#fde68a}
[data-sw-theme="dark"] .sw-artedit-moberr{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.30);color:#fca5a5}
[data-sw-theme="dark"] .sw-flt-bar,[data-sw-theme="dark"] .sw-flt-dropmenu,[data-sw-theme="dark"] .sw-flt-color-pop,[data-sw-theme="dark"] .sw-be-ctx,
[data-sw-theme="dark"] .sw-edbar{background:#1b1b1e;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-be-acts,[data-sw-theme="dark"] .sw-be-insmenu{background:#1b1b1e;border-color:#35353c;color:#ececf1;--sw-ink:#ececf1;--sw-ink2:#c8c8d0;--sw-mut:#9a9aa3;--sw-pill-neutral-bg:rgba(255,255,255,.075);--sw-pill-neutral-fg:#b4b4bd;--sw-pill-blue-bg:rgba(59,130,246,.18);--sw-pill-blue-fg:#93c5fd;--sw-pill-green-bg:rgba(16,185,129,.16);--sw-pill-green-fg:#6ee7b7;--sw-pill-amber-bg:rgba(245,158,11,.16);--sw-pill-amber-fg:#fcd34d;--sw-pill-red-bg:rgba(239,68,68,.16);--sw-pill-red-fg:#fca5a5;--sw-pill-purple-bg:rgba(139,92,246,.18);--sw-pill-purple-fg:#c4b5fd;box-shadow:0 4px 14px rgba(0,0,0,.38)}
[data-sw-theme="dark"] .sw-be-act{color:#e4e4e7}
[data-sw-theme="dark"] .sw-be-act.on{background:#2c2c31;color:#93c5fd;font-weight:600}
[data-sw-theme="dark"] .sw-be-act.danger{color:#f87171}
[data-sw-theme="dark"] .sw-be-insmenu .sw-be-btn{color:#e4e4e7}
[data-sw-theme="dark"] .sw-ed-ribbon.is-bottom{border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-ed-ribbon.is-float{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-float-fmt-card{background:rgba(27,27,30,.97);border-color:#3b3b44;color:#ececf1;box-shadow:0 14px 36px rgba(0,0,0,.58)}
[data-sw-theme="dark"] .sw-float-fmt-card.is-dragging{border-color:#60a5fa;box-shadow:0 18px 44px rgba(0,0,0,.72)}
[data-sw-theme="dark"] .sw-float-fmt-card .sw-ribbon-bar.is-placeholder .sw-ribbon-hint,[data-sw-theme="dark"] .sw-ribbon-drag{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ribbon-drag:hover{background:#2c2c31;color:#f4f4f6}
[data-sw-theme="dark"] .sw-ribbon-drag.is-dragging{background:rgba(37,99,235,.28);color:#bfdbfe}
[data-sw-theme="dark"] .sw-ribbon-follow-hint{color:#9a9aa3}
[data-sw-theme="dark"] .sw-be-btn.is-painter,[data-sw-theme="dark"] .sw-flt-btn.is-painter,[data-sw-theme="dark"] .sw-cov-edbtn.is-painter{background:rgba(37,99,235,.26);border-color:rgba(96,165,250,.58);color:#bfdbfe;box-shadow:0 0 0 1px rgba(96,165,250,.22)}
[data-sw-theme="dark"] .sw-be-btn.is-painter.is-locked,[data-sw-theme="dark"] .sw-flt-btn.is-painter.is-locked,
[data-sw-theme="dark"] .sw-cov-edbtn.is-painter.is-locked{background:#2563eb;border-color:#60a5fa;color:#ffffff}
[data-sw-theme="dark"] .sw-flt-dropmenu[style*="background"]{background:#353538 !important}
[data-sw-theme="dark"] .sw-flt-dropmenu.sw-tb-selmenu{background:#353538;border-color:#3c3c40;box-shadow:0 14px 36px rgba(0,0,0,.62),0 2px 8px rgba(0,0,0,.36)}
[data-sw-theme="dark"] .sw-flt-dropmenu input{background:#252527;border-color:#3c3c40;color:#ececf1;color-scheme:dark}
[data-sw-theme="dark"] .sw-flt-color-custom-row,[data-sw-theme="dark"] .sw-flt-color-ft,[data-sw-theme="dark"] .sw-flt-recent-sec{border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-flt-color-custom,[data-sw-theme="dark"] .sw-flt-recent-lbl,[data-sw-theme="dark"] .sw-flt-recent-clr{color:#9a9aa3}
[data-sw-theme="dark"] .sw-flt-recent-clr:hover{color:#ececf1}
[data-sw-theme="dark"] .sw-flt-color-custom input[type="color"],[data-sw-theme="dark"] .sw-flt-color-native{border-color:#35353c;background:#141416}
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
[data-sw-theme="dark"] .sw-flt-drop-sep,[data-sw-theme="dark"] .sw-ribbon-div,[data-sw-theme="dark"] .sw-be-sep,[data-sw-theme="dark"] .sw-cov-edsep{background:#2a2a2f}
[data-sw-theme="dark"] .sw-flt-btn,[data-sw-theme="dark"] .sw-tb-selopt,[data-sw-theme="dark"] .sw-be-btn,[data-sw-theme="dark"] .sw-cov-edbtn,
[data-sw-theme="dark"] .sw-be-ctx-item{color:#e4e4e7}
[data-sw-theme="dark"] .sw-flt-btn:hover:not(:disabled),[data-sw-theme="dark"] .sw-tb-selopt:hover:not(:disabled),
[data-sw-theme="dark"] .sw-be-btn:hover:not(:disabled),[data-sw-theme="dark"] .sw-cov-edbtn:hover:not(:disabled),
[data-sw-theme="dark"] .sw-be-ctx-item:hover{background:#27272c;border-color:#35353c;color:#ffffff}
[data-sw-theme="dark"] .sw-flt-btn.on,[data-sw-theme="dark"] .sw-flt-btn.pri,[data-sw-theme="dark"] .sw-tb-selbtn.on,
[data-sw-theme="dark"] .sw-tb-selbtn.sw-be-sel.on,[data-sw-theme="dark"] .sw-be-btn.on,[data-sw-theme="dark"] .sw-cov-edbtn.on{background:#2c2c31;border-color:#3f3f46;color:#93c5fd}
[data-sw-theme="dark"] .sw-tb-selopt.on{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-tb-selopt.on:hover:not(:disabled){background:rgba(59,130,246,.24);color:#bfdbfe}
[data-sw-theme="dark"] .sw-tb-selopt-chk{color:#60a5fa}
[data-sw-theme="dark"] .sw-fs-group .sw-tb-selbtn.sw-fs-sel.on{background:#2c2c31;color:#93c5fd;border-color:transparent}
[data-sw-theme="dark"] .sw-tb-selbtn:hover:not(:disabled),[data-sw-theme="dark"] .sw-tb-selbtn.sw-be-sel:hover:not(:disabled),
[data-sw-theme="dark"] .sw-flt-sel:hover:not(:disabled),[data-sw-theme="dark"] .sw-flt-sel:hover,[data-sw-theme="dark"] .sw-cov-edsel:hover:not(:disabled),
[data-sw-theme="dark"] .sw-cov-edsel:hover,[data-sw-theme="dark"] .sw-be-sel:hover,[data-sw-theme="dark"] .sw-be-act:hover{background:#27272c;border-color:#3f3f46;color:#ffffff}
[data-sw-theme="dark"] .sw-fs-group .sw-tb-selbtn.sw-fs-sel:hover:not(:disabled),[data-sw-theme="dark"] .sw-fs-sel:hover{background:#27272c;border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-tb-selbtn-caret{color:#a1a1aa}
[data-sw-theme="dark"] .sw-tb-selbtn:hover:not(:disabled) .sw-tb-selbtn-caret{color:#ffffff}
[data-sw-theme="dark"] .sw-tb-selbtn.on .sw-tb-selbtn-caret{color:#93c5fd}
[data-sw-theme="dark"] .sw-be-ctx-item.danger,[data-sw-theme="dark"] .sw-tb-selopt.danger{color:#f87171}
[data-sw-theme="dark"] .sw-flt-btn.danger,[data-sw-theme="dark"] .sw-be-btn.danger,[data-sw-theme="dark"] .sw-cov-edbtn.danger{color:#f87171}
[data-sw-theme="dark"] .sw-be-ctx-item.danger:hover:not(:disabled),[data-sw-theme="dark"] .sw-tb-selopt.danger:hover:not(:disabled){background:rgba(239,68,68,.16);border-color:rgba(248,113,113,.38);color:#fca5a5}
[data-sw-theme="dark"] .sw-be-ctx-item.on{background:#2c2c31;color:#93c5fd;font-weight:600}
[data-sw-theme="dark"] .sw-para-layout-sec{color:#a1a1aa}
[data-sw-theme="dark"] .sw-para-layout-pill{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-para-layout-pill:hover{background:#2c2c31;border-color:#4b5563;color:#ffffff}
[data-sw-theme="dark"] .sw-para-layout-pill.on{background:rgba(37,99,235,.26);border-color:rgba(96,165,250,.58);color:#bfdbfe}
[data-sw-theme="dark"] .sw-flt-btn.danger:hover:not(:disabled),[data-sw-theme="dark"] .sw-be-btn.danger:hover:not(:disabled),
[data-sw-theme="dark"] .sw-cov-edbtn.danger:hover:not(:disabled),[data-sw-theme="dark"] .sw-be-act.danger:hover{background:rgba(220,38,38,.22);border-color:rgba(248,113,113,.48);color:#fecaca}
[data-sw-theme="dark"] .sw-be-btn.pri{background:rgba(37,99,235,.24);border-color:rgba(96,165,250,.52);color:#bfdbfe;font-weight:600}
[data-sw-theme="dark"] .sw-be-btn.pri:hover:not(:disabled){background:rgba(37,99,235,.38);border-color:rgba(147,197,253,.72);color:#ffffff}
[data-sw-theme="dark"] .sw-ribbon-bar.is-placeholder .sw-be-btn.pri:disabled{background:#232733;border-color:#364156;color:#93c5fd;opacity:.82}
[data-sw-theme="dark"] .sw-ribbon-bar.is-placeholder .sw-tb-selbtn.sw-be-sel:disabled{background:#18181b;border-color:#2c2c32}
[data-sw-theme="dark"] .sw-tb-selbtn,[data-sw-theme="dark"] .sw-flt-sel,[data-sw-theme="dark"] .sw-fs-group,[data-sw-theme="dark"] .sw-cov-edsel,
[data-sw-theme="dark"] .sw-cov-ednum{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-fs-step{color:#e4e4e7}
[data-sw-theme="dark"] .sw-fs-step:hover:not(:disabled){background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-fs-step-dec,[data-sw-theme="dark"] .sw-fs-step-inc{border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-edseg-b{color:#9a9aa3}
[data-sw-theme="dark"] .sw-be-dock,[data-sw-theme="dark"] .sw-be-dock-body,[data-sw-theme="dark"] .sw-be-docked,[data-sw-theme="dark"] .sw-be-empty{background:#212125;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-be-code-ta{background:#141416;color:#e4e4e7;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-be-pagegap-pill{background:#1e1e22;border-color:#35353c;color:#d4d4d8;box-shadow:0 2px 8px rgba(0,0,0,.45)}
[data-sw-theme="dark"] .sw-be-pagegap.is-section .sw-be-pagegap-pill,[data-sw-theme="dark"] .sw-be-pagegap.is-auto-rule .sw-be-pagegap-pill{background:#1b2434;border-color:rgba(96,165,250,.45);color:#93c5fd}
[data-sw-theme="dark"] .sw-be-pagegap-pill .sw-be-btn{color:#e4e4e7}
[data-sw-theme="dark"] .sw-be-pagegap-pill .sw-be-btn:hover:not(:disabled){background:rgba(255,255,255,.10);border-color:rgba(255,255,255,.18);color:#ffffff}
[data-sw-theme="dark"] .sw-be-pagegap-pill .sw-be-btn.danger{color:#fca5a5}
[data-sw-theme="dark"] .sw-be-pagegap-pill .sw-be-btn.danger:hover:not(:disabled){background:rgba(239,68,68,.24);border-color:rgba(248,113,113,.52);color:#fee2e2}
[data-sw-theme="dark"] .sw-be-divider{color:#a1a1aa}
[data-sw-theme="dark"] .sw-be-divider-line{border-top-color:#3f3f46}
[data-sw-theme="dark"] .sw-be-divider.is-section .sw-be-divider-line{border-top-color:rgba(96,165,250,.48)}
[data-sw-theme="dark"] .sw-be-divider-pill{background:#1e1e22;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-be-divider.is-section .sw-be-divider-pill{background:#1b2434;border-color:rgba(96,165,250,.45);color:#93c5fd}
[data-sw-theme="dark"] .sw-be-tbl-sticky{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-cov-pageadd .sw-cov-edbtn{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-cov-varctx-hd,[data-sw-theme="dark"] .sw-covmar-head{color:#ececf1;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-cov-ai-pop-title{color:#93c5fd}
[data-sw-theme="dark"] .sw-cov-ai-pop-lbl{color:#e4e4e7}
[data-sw-theme="dark"] .sw-cov-ai-pop-input:focus,[data-sw-theme="dark"] .sw-cov-ai-pop-ta:focus{border-color:#3b82f6;background:#141416}
[data-sw-theme="dark"] .sw-cov-ai-pop-ft{border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-ed-ribbon{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-cov-varctx,[data-sw-theme="dark"] .sw-covmar-pop{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-cov-ai-pop{box-shadow:0 18px 46px rgba(0,0,0,.64);background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-cov-ai-pop-input,[data-sw-theme="dark"] .sw-cov-ai-pop-ta{background:var(--sw-modal-side);border-color:var(--sw-modal-bd);color:#ececf1}
[data-sw-theme="dark"] .sw-covmar-preset,[data-sw-theme="dark"] .sw-covmar-btn,[data-sw-theme="dark"] .sw-cov-varctx-btn{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-covmar-preset:hover,[data-sw-theme="dark"] .sw-covmar-btn:hover,[data-sw-theme="dark"] .sw-cov-varctx-btn:hover{background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-covmar-preset.on{background:rgba(59,130,246,.22);border-color:#60a5fa;color:#93c5fd}
[data-sw-theme="dark"] .sw-covmar-preset.on:hover{background:rgba(59,130,246,.30);border-color:#60a5fa;color:#dbeafe}
[data-sw-theme="dark"] .sw-covmar-btn.pri{background:var(--sw-pri-bg);border-color:var(--sw-pri-bg);color:#ffffff}
[data-sw-theme="dark"] .sw-covmar-btn.pri:hover{background:var(--sw-pri-hov);border-color:var(--sw-pri-hov);color:#ffffff}
[data-sw-theme="dark"] .sw-covmar-field{color:#c8c8d0}
[data-sw-theme="dark"] .sw-covmar-field input{background:var(--sw-modal-side,#252527);border-color:var(--sw-modal-bd,#3c3c40);color:#ececf1;color-scheme:dark}
[data-sw-theme="dark"] .sw-covmar-field input:focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.18)}
[data-sw-theme="dark"] .sw-covmar-foot{border-top-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-edseg{border:1px solid #2a2a2f;background:rgba(0,0,0,.22);border-color:transparent}
[data-sw-theme="dark"] .sw-edseg-b.on{background:#3f3f46;border-color:transparent;color:#f4f4f6;box-shadow:0 1px 2px rgba(0,0,0,.42)}
[data-sw-theme="dark"] .sw-edseg-b:hover:not(.on),[data-sw-theme="dark"] .sw-edseg-b:hover:not(.on):not(.active):not(:disabled){color:#f4f4f6;background:rgba(255,255,255,.06)}
/* 表格编辑器、在线表格、SVG 与直出脚本 */
[data-sw-theme="dark"] .sw-sheet textarea.sw-script-code,[data-sw-theme="dark"] .sw-script-code{background:#16161a;color:#e4e4e7;border-color:#2e2e36}
[data-sw-theme="dark"] .sw-tbl-mask,[data-sw-theme="dark"] .sw-tbl-xlsx-mask{background:rgba(0,0,0,.76);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
[data-sw-theme="dark"] .sw-tbl-fx-btn:hover,[data-sw-theme="dark"] .sw-tbl-fx-ac-item:hover,[data-sw-theme="dark"] .sw-tbl-fx-ac-item.act{background:#27272c;border-color:#3f3f46;color:#ffffff}
[data-sw-theme="dark"] .sw-tbl-fx-ac-name{color:#93c5fd}
[data-sw-theme="dark"] .sw-tbl-fx-ac-sig{color:#c8c8d0}
[data-sw-theme="dark"] .sw-tbl-body,[data-sw-theme="dark"] .sw-tbl-fx-ac{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-tbl-coord-hd th,[data-sw-theme="dark"] .sw-tbl-coord-rn{background:#212125 !important;border-color:#2a2a2f !important;color:#d4d4d8 !important}
[data-sw-theme="dark"] .sw-tbl-coord-corner::after{border-color:transparent transparent #71717a transparent}
[data-sw-theme="dark"] .sw-tbl-coord-corner:hover,[data-sw-theme="dark"] .sw-tbl-coord-th:hover,[data-sw-theme="dark"] .sw-tbl-coord-rn:hover{background:#2c2c31 !important;color:#ffffff !important}
[data-sw-theme="dark"] .sw-tbl-coord-corner:hover::after{border-color:transparent transparent #a1a1aa transparent}
[data-sw-theme="dark"] .sw-tbl-coord-corner.act,[data-sw-theme="dark"] .sw-tbl-coord-th.act,[data-sw-theme="dark"] .sw-tbl-coord-rn.act{background:rgba(59,130,246,.24) !important;color:#93c5fd !important}
[data-sw-theme="dark"] .sw-tbl-coord-corner.act::after{border-color:transparent transparent #60a5fa transparent}
[data-sw-theme="dark"] .sw-tbl-fx-coord,[data-sw-theme="dark"] .sw-tbl-fx-input,[data-sw-theme="dark"] .sw-tbl-fx-btn{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-tbl-fx-input.is-formula{color:#5eead4}
[data-sw-theme="dark"] .sw-tbl-fx-icon{color:#a1a1aa}
[data-sw-theme="dark"] .sw-tbl-fx-coordbtn{background:#141416;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-tbl-fx-coordbtn:hover{background:#2c2c31;border-color:#4b4b55;color:#ffffff}
[data-sw-theme="dark"] .sw-tbl-fx-coordbtn.on,[data-sw-theme="dark"] .sw-tbl-fx-btn.on{background:rgba(37,99,235,.26);border-color:rgba(96,165,250,.58);color:#bfdbfe}
[data-sw-theme="dark"] .sw-tbl-fx-res{background:rgba(22,163,74,.18);border-color:rgba(74,222,128,.36);color:#86efac}
[data-sw-theme="dark"] .sw-tbl-fx-res.err{background:rgba(220,38,38,.20);border-color:rgba(248,113,113,.44);color:#fca5a5}
[data-sw-theme="dark"] .sw-be:not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-utbl-grid th:not(.sw-tbl-coord-th):not(.sw-tbl-coord-corner):not(.sw-tbl-coord-rn):not([style*="background-color"]),
[data-sw-theme="dark"] .sw-be:not(.sw-a4-paper *):not(:has(.sw-a4-paper)) .sw-utbl-grid td:not(.sw-tbl-coord-rn):not([style*="background-color"]),
[data-sw-theme="dark"] .sw-utbl-modal-inner:not(.sw-a4-paper *) .sw-utbl-grid th:not(.sw-tbl-coord-th):not(.sw-tbl-coord-corner):not(.sw-tbl-coord-rn):not([style*="background-color"]),
[data-sw-theme="dark"] .sw-utbl-modal-inner:not(.sw-a4-paper *) .sw-utbl-grid td:not(.sw-tbl-coord-rn):not([style*="background-color"]){background:#1b1b1e;color:#ececf1;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-tbl-xlsx-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-tbl-xlsx-list{background:var(--sw-modal-side,#252527)}
[data-sw-theme="dark"] .sw-tbl-xlsx-item{background:var(--sw-modal-card,#353538);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-tbl-xlsx-item:hover{background:#3e3e43;border-color:var(--sw-modal-bd,#52525a);color:#ffffff}
[data-sw-theme="dark"] .sw-tbl-xlsx-item.on{background:rgba(59,130,246,.20);border-color:#60a5fa;color:#93c5fd}
[data-sw-theme="dark"] .sw-tbl-xlsx-toast{background:rgba(16,185,129,.16);border-color:rgba(52,211,153,.35);color:#6ee7b7}
[data-sw-theme="dark"] .sw-svge-txtcard{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-svge-placebar{background:rgba(59,130,246,.14);border-color:#3b82f6;color:#bfdbfe}
[data-sw-theme="dark"] .sw-svge-stage{background:repeating-conic-gradient(#1b1b1e 0% 25%,#141416 0% 50%) 50%/20px 20px !important}
[data-sw-theme="dark"] .sw-tbl-box,[data-sw-theme="dark"] .sw-tbl-xlsx-box{background:#1b1b1e;color:#ececf1;border-color:#3a3a42;box-shadow:0 24px 64px rgba(0,0,0,.76),0 0 0 1px rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-xlsx-stage,[data-sw-theme="dark"] .sw-xlsx-gridwrap{background:#18181b;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-xlsx-corner,[data-sw-theme="dark"] .sw-xlsx-colhd,[data-sw-theme="dark"] .sw-xlsx-rowhd{background:#212125;border-color:#2a2a2f;color:#a1a1aa}
[data-sw-theme="dark"] .sw-xlsx-corner::after{border-color:transparent transparent #71717a transparent}
[data-sw-theme="dark"] .sw-xlsx-corner:hover,[data-sw-theme="dark"] .sw-xlsx-colhd:hover,[data-sw-theme="dark"] .sw-xlsx-rowhd:hover{background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-xlsx-corner:hover::after{border-color:transparent transparent #a1a1aa transparent}
[data-sw-theme="dark"] .sw-xlsx-corner.is-sel,[data-sw-theme="dark"] .sw-xlsx-colhd.is-sel,[data-sw-theme="dark"] .sw-xlsx-rowhd.is-sel{background:rgba(59,130,246,.20);color:#93c5fd}
[data-sw-theme="dark"] .sw-xlsx-corner.is-sel::after{border-color:transparent transparent #60a5fa transparent}
[data-sw-theme="dark"] .sw-xlsx-cell{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-xlsx-cell.is-formula:not(.has-fill):not(.is-dirty){background:rgba(59,130,246,.10)}
[data-sw-theme="dark"] .sw-xlsx-cell.is-dirty:not(.has-fill){background:rgba(245,158,11,.16)}
[data-sw-theme="dark"] .sw-xlsx-cell.is-sel{outline-color:#60a5fa}
[data-sw-theme="dark"] .sw-xlsx-cell.is-in-range{box-shadow:inset 0 0 0 999px rgba(96,165,250,.18)}
[data-sw-theme="dark"] .sw-xlsx-inline-in{background:#141416;color:#ececf1}
[data-sw-theme="dark"] .sw-xlsx-tabs{--sw-xlsx-tabs-bg:#18181b;background:var(--sw-xlsx-tabs-bg);border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-xlsx-tab{color:#a1a1aa}
[data-sw-theme="dark"] .sw-xlsx-tab:hover:not(.on){background:#232329;color:#f4f4f6}
[data-sw-theme="dark"] .sw-xlsx-tab.on{background:#24242b;color:#93c5fd;border-left-color:#2a2a2f;border-right-color:#2a2a2f;box-shadow:inset 0 -2px 0 #60a5fa}
[data-sw-theme="dark"] .sw-sheet textarea.sw-script-code:focus,[data-sw-theme="dark"] .sw-script-code:focus{background:#111114;border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.22)}
[data-sw-theme="dark"] .sw-script-syncbar{background:rgba(59,130,246,.14);border-color:rgba(96,165,250,.34);color:#bfdbfe}
[data-sw-theme="dark"] .sw-script-result.is-ok{background:rgba(16,185,129,.10);border-color:rgba(52,211,153,.32)}
[data-sw-theme="dark"] .sw-script-result.is-err{background:rgba(239,68,68,.10);border-color:rgba(248,113,113,.34)}
[data-sw-theme="dark"] .sw-script-resbadge.is-ok{background:rgba(16,185,129,.20);color:#6ee7b7}
[data-sw-theme="dark"] .sw-script-resbadge.is-err{background:rgba(239,68,68,.20);color:#fca5a5}
[data-sw-theme="dark"] .sw-script-resmeta{color:#a1a1aa}
[data-sw-theme="dark"] .sw-script-reserrmsg{color:#fca5a5}
[data-sw-theme="dark"] .sw-script-subh{color:#d4d4d8}
[data-sw-theme="dark"] .sw-script-pre.is-log{background:#18181d;color:#d4d4d8}
[data-sw-theme="dark"] .sw-tbl-bar,[data-sw-theme="dark"] .sw-tbl-ft,[data-sw-theme="dark"] .sw-tbl-fxbar,[data-sw-theme="dark"] .sw-tbl-xlsx-hd,
[data-sw-theme="dark"] .sw-tbl-xlsx-ft,[data-sw-theme="dark"] .sw-tbl-statsbar,[data-sw-theme="dark"] .sw-svge-bar,[data-sw-theme="dark"] .sw-svge-ctx,
[data-sw-theme="dark"] .sw-svge-hint,[data-sw-theme="dark"] .sw-xlsx-fxbar{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-script-result{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-script-pre{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-sheet textarea.sw-script-code{background:var(--sw-modal-side);border-color:var(--sw-modal-bd);color:#ececf1}
[data-sw-theme="dark"] .sw-script-code{background:var(--sw-modal-side);border-color:var(--sw-modal-bd);color:#ececf1;scrollbar-color:rgba(255,255,255,.14) transparent}
[data-sw-theme="dark"] .sw-script-code::-webkit-scrollbar-thumb{background:rgba(255,255,255,.14)}
[data-sw-theme="dark"] .sw-script-code::-webkit-scrollbar-thumb:hover{background:rgba(255,255,255,.26)}
[data-sw-theme="dark"] .sw-uisel-btn.sw-svge-sel{background:rgba(255,255,255,.07);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-uisel-btn.sw-svge-sel:hover:not(:disabled){background:rgba(255,255,255,.12);color:#ffffff}
[data-sw-theme="dark"] .sw-uisel-btn.sw-svge-sel.is-open{background:rgba(255,255,255,.12);border-color:rgba(96,165,250,.48);color:#ffffff}

/* ==== 6. 预览与审阅 ==== */
/* 合稿全文预览外框、目录、批注、查找条与悬浮岛 2.0 */
[data-sw-theme="dark"] .sw-ap-mask,[data-sw-theme="dark"] .sw-ap-editmask{background:rgba(0,0,0,.76);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
[data-sw-theme="dark"] .sw-ap-ribbon .sw-ribbon-scroll-wrap,[data-sw-theme="dark"] .sw-ap-top-tools.sw-hscroll-wrap{--sw-hscroll-bg:#1b1b1e !important}
[data-sw-theme="dark"] .sw-ap-top-tools .sw-hscroll-wrap{--sw-hscroll-bg:#1b1b1e !important}
[data-sw-theme="dark"] .sw-ap-ctx{background:#1b1b1e;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-ap-ribbon-acts{border-left-color:#35353c}
[data-sw-theme="dark"] .sw-ap-ribbon.is-bottom{border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-ap-ribbon.is-float{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-ap-errbar{background:#2d1619;border-bottom-color:#7f1d1d;color:#fecaca}
[data-sw-theme="dark"] .sw-ap-errbar-del{background:rgba(220,38,38,.18);border-color:rgba(248,113,113,.45);color:#fecaca}
[data-sw-theme="dark"] .sw-ap-errbar-del:hover:not(:disabled){background:rgba(220,38,38,.32);border-color:rgba(248,113,113,.7);color:#ffffff}
[data-sw-theme="dark"] .sw-ap-errbar-close{color:#fca5a5}
[data-sw-theme="dark"] .sw-ap-errbar-close:hover{background:rgba(220,38,38,.28);color:#ffffff}
[data-sw-theme="dark"] .sw-ap-ctx-item{color:#e4e4e7}
[data-sw-theme="dark"] .sw-ap-ctx-item:hover{background:#27272c;border-color:#35353c;color:#ffffff}
[data-sw-theme="dark"] .sw-ap-node-bar .sw-mini.pri{background:rgba(37,99,235,.24);border-color:rgba(96,165,250,.52);color:#bfdbfe;font-weight:600}
[data-sw-theme="dark"] .sw-ap-node-bar .sw-mini.pri:hover:not(:disabled){background:rgba(37,99,235,.38);border-color:rgba(147,197,253,.72);color:#ffffff}
[data-sw-theme="dark"] .sw-ap-fmtcust{border-left-color:#35353c;color:#93c5fd}
[data-sw-theme="dark"] .sw-ap-fmtcust:hover:not(:disabled){background:rgba(59,130,246,.16);color:#bfdbfe}
[data-sw-theme="dark"] .sw-ap-fmtdot{background:#60a5fa}
[data-sw-theme="dark"] .sw-ap-hf-pop,[data-sw-theme="dark"] .sw-ap-node-bar,[data-sw-theme="dark"] .sw-ap-polish,
[data-sw-theme="dark"] .sw-ap-state{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-ap-findbar{background:var(--sw-modal-card,#353538);border-color:var(--sw-modal-bd,#3c3c40);color:#ececf1;box-shadow:0 12px 32px rgba(0,0,0,.52)}
[data-sw-theme="dark"] .sw-ap-findbar .sw-ap-findin{background:#252527;border-color:#3c3c40;color:#ececf1}
[data-sw-theme="dark"] .sw-ap-findbar .sw-ap-findin:focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.20);outline:none}
[data-sw-theme="dark"] .sw-ap-findcnt.none{color:#f87171}
[data-sw-theme="dark"] .sw-ap-findbar .sw-x:hover{background:rgba(255,255,255,.10);color:#ffffff}
[data-sw-theme="dark"] .sw-ap-findbar .sw-mini:not(.pri):not(.on):not(:disabled){background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-ap-findbar .sw-mini:not(.pri):not(.on):hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-ap-findbar .sw-mini.on{background:rgba(59,130,246,.22);border-color:transparent;color:#93c5fd;box-shadow:none}
[data-sw-theme="dark"] .sw-ap-findbar .sw-mini.on:hover:not(:disabled){background:rgba(59,130,246,.30);border-color:transparent;color:#bfdbfe}
[data-sw-theme="dark"] .sw-ap-findbar .sw-mini.pri:not(:disabled){background:var(--sw-pri-bg);border-color:var(--sw-pri-bg);color:#ffffff}
[data-sw-theme="dark"] .sw-ap-findbar .sw-mini.pri:hover:not(:disabled){background:var(--sw-pri-hov);border-color:var(--sw-pri-hov);color:#ffffff}
[data-sw-theme="dark"] .sw-ap-findbar .sw-mini:disabled,[data-sw-theme="dark"] .sw-ap-findbar .sw-mini.pri:disabled,[data-sw-theme="dark"] .sw-ap-findbar .sw-mini:disabled:hover,[data-sw-theme="dark"] .sw-ap-findbar .sw-mini.pri:disabled:hover{background:rgba(255,255,255,.03);border-color:transparent;color:#62626c;opacity:.78;cursor:not-allowed}
[data-sw-theme="dark"] .sw-ap-warndrop{background:#353538;border-color:#3c3c40;color:#ececf1;box-shadow:0 16px 40px rgba(0,0,0,.58),0 4px 12px rgba(0,0,0,.36)}
[data-sw-theme="dark"] .sw-ap-warndrop-h{color:#fbbf24;border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-ap-warnitem{color:#e4e4e7}
[data-sw-theme="dark"] .sw-ap-warnitem:hover{background:rgba(255,255,255,.06);color:#ffffff}
[data-sw-theme="dark"] .sw-ap-warn-filters{border-bottom-color:rgba(245,158,11,.22)}
[data-sw-theme="dark"] .sw-ap-warn-flt{background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.32);color:#fde68a}
[data-sw-theme="dark"] .sw-ap-warn-flt:hover{background:rgba(245,158,11,.22);border-color:rgba(245,158,11,.5)}
[data-sw-theme="dark"] .sw-ap-warn-flt.on{background:#d97706;border-color:#f59e0b;color:#fff}
[data-sw-theme="dark"] .sw-ap-polish-hd{background:#212125;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-ap-top-tools{background:transparent;border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-ap-title,[data-sw-theme="dark"] .sw-ap-title-ribbon-lbl{color:#ececf1}
[data-sw-theme="dark"] .sw-ap-top-sep{background:#2a2a2f}
[data-sw-theme="dark"] .sw-ap-ghost{color:#d4d4d8}
[data-sw-theme="dark"] .sw-ap-ghost:hover,[data-sw-theme="dark"] .sw-ap-ghost.on,[data-sw-theme="dark"] .sw-ap-toci:hover{background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-ap-toc-toggle{background:rgba(59,130,246,.12);border-color:rgba(96,165,250,.36);color:#60a5fa}
[data-sw-theme="dark"] .sw-ap-toc-toggle.on{background:rgba(59,130,246,.22);border-color:rgba(96,165,250,.62);color:#60a5fa}
[data-sw-theme="dark"] .sw-ap-toc-toggle:hover:not(:disabled){background:rgba(59,130,246,.28);border-color:#60a5fa;color:#93c5fd}
[data-sw-theme="dark"] .sw-ap-toci.on{background:#26262b;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-ap-btn,[data-sw-theme="dark"] .sw-ap-fmtbox,[data-sw-theme="dark"] .sw-ap-pgin,[data-sw-theme="dark"] .sw-ap-toc-hbtn,
[data-sw-theme="dark"] .sw-ap-findbar-btn,[data-sw-theme="dark"] .sw-ap-polish-in,[data-sw-theme="dark"] .sw-ap-polish-ta{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-ap-btn:hover:not(:disabled),[data-sw-theme="dark"] .sw-ap-findbar-btn:hover:not(:disabled),
[data-sw-theme="dark"] .sw-ap-findbtn:hover:not(:disabled),[data-sw-theme="dark"] .sw-ap-toc-caret:hover{background:#27272c;border-color:#45454f;color:#ffffff}
[data-sw-theme="dark"] .sw-ap-polish-chip{background:rgba(59,130,246,.16);border-color:rgba(96,165,250,.32);color:#93c5fd}
[data-sw-theme="dark"] .sw-ap-polish-chip:hover:not(:disabled){background:rgba(59,130,246,.24);border-color:rgba(96,165,250,.50);color:#dbeafe}
[data-sw-theme="dark"] .sw-ap-polish-chip.on{background:rgba(59,130,246,.28);border-color:#60a5fa;color:#dbeafe}
[data-sw-theme="dark"] .sw-ap-polish-loading{background:rgba(59,130,246,.14);border-color:rgba(96,165,250,.32);color:#93c5fd}
[data-sw-theme="dark"] .sw-ap-polish-diff,[data-sw-theme="dark"] .sw-ap-polish-pm{background:var(--sw-modal-side,#252527);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-ap-pol-del{background:rgba(239,68,68,.24);color:#fca5a5}
[data-sw-theme="dark"] .sw-ap-pol-ins{background:rgba(16,185,129,.22);color:#6ee7b7}
[data-sw-theme="dark"] .sw-ap-btn.on,[data-sw-theme="dark"] .sw-ap-findbtn.on{background:rgba(59,130,246,.20);border-color:rgba(96,165,250,.55);color:#bfdbfe}
[data-sw-theme="dark"] .sw-ap-btn.on .sw-ap-cmt-cnt{background:rgba(59,130,246,.28);border-color:rgba(96,165,250,.55);color:#dbeafe}
[data-sw-theme="dark"] .sw-ap-fmtbox:hover{border-color:#45454f}
[data-sw-theme="dark"] .sw-ap-fmtlbl{color:#9a9aa3;border-right-color:#35353c}
[data-sw-theme="dark"] .sw-ap-fmtbox .sw-tb-selbtn.sw-ap-fmtsel{background:transparent;border-color:transparent;color:#ececf1}
[data-sw-theme="dark"] .sw-ap-fmtbox .sw-tb-selbtn.sw-ap-fmtsel:hover:not(:disabled),[data-sw-theme="dark"] .sw-ap-fmtbox .sw-tb-selbtn.sw-ap-fmtsel.on{background:rgba(255,255,255,.07);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-ap-zoom .sw-tb-selbtn.sw-ap-zsel-bare{background:transparent;border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-ap-zoom .sw-tb-selbtn.sw-ap-zsel-bare:hover:not(:disabled),[data-sw-theme="dark"] .sw-ap-zoom .sw-tb-selbtn.sw-ap-zsel-bare.on{background:rgba(255,255,255,.08);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-ap-fmtcust.has-custom{color:#93c5fd}
[data-sw-theme="dark"] .sw-ap-pgctrl,[data-sw-theme="dark"] .sw-ap-seg-b{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ap-cmt-quote{background:#141416;color:#9a9aa3;border-left-color:#3f3f46}
[data-sw-theme="dark"] .sw-ap-amber-badge,[data-sw-theme="dark"] .sw-ap-rev-bar,[data-sw-theme="dark"] .sw-ap-toc-cmt{background:rgba(245,158,11,.14);border-color:rgba(245,158,11,.30);color:#fbbf24}
[data-sw-theme="dark"] .sw-ap-toc-hbtn:hover:not(:disabled){background:#27272c;border-color:#46464f;color:#ffffff}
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
[data-sw-theme="dark"] .sw-ap-anchor-pulse:not(.sw-ap-page){animation:sw-ap-anchor-pulse-kf 1.2s ease-out both}
[data-sw-theme="dark"] .sw-ap-page.sw-ap-anchor-pulse{animation:sw-ap-page-anchor-pulse-kf 1.2s ease-out both}
[data-sw-theme="dark"] .sw-ap-comments{background:#252527;border-left-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-ap-cmt-h{background:#2d2d2f;border-bottom-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-ap-cmt-ht{color:#f4f4f6}
[data-sw-theme="dark"] .sw-ap-cmt-filters{background:#2d2d2f;border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-ap-cmt-seg{background:rgba(0,0,0,.24);border:1px solid transparent}
[data-sw-theme="dark"] .sw-ap-cmt-seg-b{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ap-cmt-seg-b:hover:not(.on):not(.active){background:rgba(255,255,255,.08);color:#f4f4f6}
[data-sw-theme="dark"] .sw-ap-cmt-seg-b.on{background:#3f3f46;color:#f4f4f6;box-shadow:0 1px 2px rgba(0,0,0,.4)}
[data-sw-theme="dark"] .sw-ap-cmt-q{background:#252527;border-color:#3c3c40;color:#ececf1;color-scheme:dark}
[data-sw-theme="dark"] .sw-ap-cmt-q::placeholder{color:#71717a}
[data-sw-theme="dark"] .sw-ap-cmt-q:focus{border-color:#60a5fa}
[data-sw-theme="dark"] .sw-ap-comments .sw-split-search{background:#252527;border-color:#3c3c40}
[data-sw-theme="dark"] .sw-ap-comments .sw-split-search:hover{border-color:#52525a}
[data-sw-theme="dark"] .sw-ap-comments .sw-split-search:focus-within{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.18)}
[data-sw-theme="dark"] .sw-ap-comments .sw-split-search input.sw-split-search-in.sw-ap-cmt-q{background:transparent;border:none;color:#ececf1;box-shadow:none}
[data-sw-theme="dark"] .sw-ap-comments .sw-split-search input.sw-split-search-in.sw-ap-cmt-q::placeholder{color:#71717a;opacity:1}
[data-sw-theme="dark"] .sw-ap-cmt-list{background:#252527}
[data-sw-theme="dark"] .sw-ap-cmt-empty{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ap-cmt-card{background:#353538;border-color:#3c3c40;color:#ececf1}
[data-sw-theme="dark"] .sw-ap-cmt-card:hover{border-color:#52525a;background:#3b3b3f}
[data-sw-theme="dark"] .sw-ap-cmt-card.focused{background:#353538;border-color:#60a5fa;box-shadow:0 0 0 2px rgba(59,130,246,.22)}
[data-sw-theme="dark"] .sw-ap-cmt-card.closed{background:#2d2d2f;opacity:.78}
[data-sw-theme="dark"] .sw-ap-cmt-card-chap{color:#f4f4f6}
[data-sw-theme="dark"] .sw-ap-cmt-card-meta{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ap-cmt-card-txt{color:#e4e4e7}
[data-sw-theme="dark"] .sw-ap-cmt-card-quote{background:rgba(245,158,11,.10);border-left-color:#f59e0b;color:#d4d4d8}
[data-sw-theme="dark"] .sw-ap-cmt-card-acts{border-top-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-ap-ribbon,[data-sw-theme="dark"] .sw-ap-top{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-ap-editbox{box-shadow:0 24px 64px rgba(0,0,0,.76),0 0 0 1px rgba(255,255,255,.06);background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-ap-draftbar,[data-sw-theme="dark"] .sw-ap-editft{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-ap-toc,[data-sw-theme="dark"] .sw-ap-toc-h{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-ap-seg{background:rgba(0,0,0,.22);border-color:transparent}
[data-sw-theme="dark"] .sw-ap-seg-b.on{background:#3f3f46;border-color:transparent;color:#f4f4f6;box-shadow:0 1px 2px rgba(0,0,0,.42)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands{background:var(--sw-split-canvas) !important;border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-top{background:var(--sw-split-bar);border-color:var(--sw-hairline);box-shadow:var(--sw-split-shadow);color:#ececf1}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-top-tools.sw-hscroll-wrap,
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-top-tools .sw-hscroll-wrap{--sw-hscroll-bg:var(--sw-split-bar,#2d2d2f) !important}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-ribbon:not(.is-float):not(.is-follow),
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-draftbar{background:var(--sw-split-bar);border-color:var(--sw-hairline);box-shadow:var(--sw-split-shadow)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-ribbon:not(.is-float):not(.is-follow) .sw-ribbon-scroll-wrap{--sw-hscroll-bg:var(--sw-split-bar,#2d2d2f) !important}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-rev-bar{border-color:rgba(245,158,11,.30)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-errbar{border-color:#7f1d1d}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-toc{background:var(--sw-split-side);border-color:var(--sw-hairline);box-shadow:var(--sw-split-shadow);color:#ececf1}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-toc.is-drawer{box-shadow:0 12px 32px rgba(0,0,0,.55)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-toc-h{background:transparent;border-bottom-color:var(--sw-hairline);color:#f4f4f6}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-toc-hbtn{background:rgba(255,255,255,.06);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-toc-hbtn:hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-toc-hbtn:disabled{background:rgba(255,255,255,.03);border-color:transparent;color:#63636c;opacity:.72}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-toc-b{scrollbar-color:rgba(255,255,255,.14) transparent}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-toc-b::-webkit-scrollbar-thumb{background:rgba(255,255,255,.14)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-toc-b::-webkit-scrollbar-thumb:hover{background:rgba(255,255,255,.26)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-toci{color:#e4e4e7}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-toci:hover{background:rgba(255,255,255,.06);color:#ffffff}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-toci.on{background:rgba(59,130,246,.16);color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-toc-sep{background:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-canvas-wrap{background:var(--sw-split-body);border-color:var(--sw-hairline);box-shadow:var(--sw-split-shadow)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-canvas{background:var(--sw-paper-stage,#222224) !important}
[data-sw-theme="dark"] .sw-ap-sync-hint{background:rgba(59,130,246,.14);color:#a1a1aa}
[data-sw-theme="dark"] .sw-ap-sync-dot{background:#60a5fa}
[data-sw-theme="dark"] .sw-ap-toci.is-skel-outline{color:#a1a1aa;opacity:.82}
[data-sw-theme="dark"] .sw-ap-toc-skel-dot{background:rgba(255,255,255,.16)}
[data-sw-theme="dark"] .sw-ap-skel-bar{background:linear-gradient(90deg,rgba(255,255,255,.06) 25%,rgba(255,255,255,.13) 50%,rgba(255,255,255,.06) 75%);background-size:200% 100%}
[data-sw-theme="dark"] .sw-ap-skel-sheet{background:#2b2b2f;box-shadow:0 6px 24px rgba(0,0,0,.46),0 0 0 1px rgba(255,255,255,.08)}
[data-sw-theme="dark"] .sw-ap-skel-status{background:rgba(59,130,246,.14);border-color:rgba(96,165,250,.32);color:#dbeafe}
[data-sw-theme="dark"] .sw-ap-skel-hdr{border-bottom-color:rgba(255,255,255,.10)}
[data-sw-theme="dark"] .sw-ap-skel-tbl{border-color:rgba(255,255,255,.10)}
[data-sw-theme="dark"] .sw-ap-skel-tbl-row{border-top-color:rgba(255,255,255,.07)}
[data-sw-theme="dark"] .sw-ap-skel-tbl-row.is-head{background:rgba(255,255,255,.05)}
@media (prefers-reduced-motion:reduce){[data-sw-theme="dark"] .sw-ap-skel-bar{background:rgba(255,255,255,.09)}}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-comments{background:var(--sw-split-side);border-color:var(--sw-hairline);box-shadow:var(--sw-split-shadow);color:#ececf1}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-comments.is-drawer{box-shadow:-12px 0 32px rgba(0,0,0,.55)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-cmt-h{background:transparent;border-bottom-color:var(--sw-hairline);color:#f4f4f6}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-cmt-filters{background:transparent;border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-cmt-list{background:transparent;scrollbar-color:rgba(255,255,255,.14) transparent}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-cmt-list::-webkit-scrollbar-thumb{background:rgba(255,255,255,.14)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-cmt-list::-webkit-scrollbar-thumb:hover{background:rgba(255,255,255,.26)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-cmt-card{background:var(--sw-modal-card,#353538);border-color:var(--sw-hairline);box-shadow:none}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-cmt-card:hover{background:#3b3b3f;border-color:var(--sw-modal-bd,#3c3c40)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-cmt-card-acts .sw-mini{background:rgba(255,255,255,.06);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-cmt-card-acts .sw-mini:hover:not(:disabled){background:rgba(255,255,255,.12);color:#ffffff}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-cmt-card-acts .sw-mini.danger{background:rgba(239,68,68,.16);color:#fca5a5}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-cmt-card-acts .sw-mini.danger:hover:not(:disabled){background:rgba(239,68,68,.24);color:#fecaca}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-btn{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-btn:hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-btn.on{background:rgba(59,130,246,.22);border-color:transparent;color:#93c5fd}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-cmt-cnt{background:rgba(245,158,11,.18);border-color:transparent;color:#fcd34d}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-btn.on .sw-ap-cmt-cnt{background:rgba(59,130,246,.28);border-color:transparent;color:#dbeafe}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-toc-toggle{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px;box-shadow:none}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-toc-toggle:hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-toc-toggle.on{background:rgba(59,130,246,.22);border-color:transparent;color:#93c5fd;box-shadow:none}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-top-r .sw-ap-ghost{color:#a1a1aa}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-top-r .sw-ap-ghost:hover:not(:disabled){background:rgba(255,255,255,.10);color:#ffffff}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-top-r .sw-ap-ghost.on{background:rgba(59,130,246,.22);border-color:transparent;color:#93c5fd}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-fmtbox{background:rgba(255,255,255,.06);border-color:transparent;border-radius:7px}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-fmtbox:hover{background:rgba(255,255,255,.09);border-color:transparent}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-fmtlbl{color:#a1a1aa;border-right-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-fmtbox .sw-tb-selbtn.sw-ap-fmtsel{background:transparent;border-color:transparent;color:#ececf1}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-fmtbox .sw-tb-selbtn.sw-ap-fmtsel:hover:not(:disabled),
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-fmtbox .sw-tb-selbtn.sw-ap-fmtsel.on{background:rgba(255,255,255,.09);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-fmtcust{border-left-color:var(--sw-hairline);color:#60a5fa}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-fmtcust:hover:not(:disabled){background:rgba(59,130,246,.16);color:#93c5fd}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-fmtcust.has-custom{color:#93c5fd}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-seg{background:rgba(0,0,0,.22);border-color:transparent}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-seg-b{color:#a1a1aa}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-seg-b:hover:not(.on):not(.active){background:rgba(255,255,255,.06);color:#f4f4f6}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-seg-b.on,[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-seg-b.active{background:#3f3f46;color:#f4f4f6;box-shadow:0 1px 2px rgba(0,0,0,.42)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-floatpill .sw-ap-seg{background:rgba(0,0,0,.28);border-color:transparent}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-floatpill .sw-ap-zoom .sw-ap-ghost{color:#d4d4d8}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-floatpill .sw-ap-zoom .sw-ap-ghost:hover:not(:disabled){background:rgba(255,255,255,.10);color:#ffffff}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-floatpill .sw-ap-pgctrl{color:#a1a1aa}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-pgin{background:#252527;border-color:#3c3c40;color:#ececf1;text-align:center}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-pgin:hover{border-color:#52525a}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-pgin:focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.20);outline:none}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-findbar{background:var(--sw-modal-card,#353538);border-color:var(--sw-modal-bd,#3c3c40);box-shadow:0 12px 32px rgba(0,0,0,.52)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-findin{background:#252527;border-color:#3c3c40;color:#ececf1}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-findin:focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.20)}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-findbar .sw-mini:not(.pri):not(.on):not(:disabled){background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-findbar .sw-mini:not(.pri):not(.on):hover:not(:disabled){background:rgba(255,255,255,.12);color:#ffffff}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-findbar .sw-mini.on{background:rgba(59,130,246,.22);border-color:transparent;color:#93c5fd;box-shadow:none}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-findbar .sw-mini.pri:not(:disabled){background:var(--sw-pri-bg);border-color:var(--sw-pri-bg);color:#ffffff}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-findbar .sw-mini.pri:hover:not(:disabled){background:var(--sw-pri-hov);border-color:var(--sw-pri-hov);color:#ffffff}
[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-findbar .sw-mini:disabled,[data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-findbar .sw-mini.pri:disabled{background:rgba(255,255,255,.03);border-color:transparent;color:#62626c;opacity:.78;cursor:not-allowed}
[data-sw-theme="dark"] .sw-sheet.sw-sheet-artedit>.sw-sheet-h .sw-edhead-acts .sw-mini.on,[data-sw-theme="dark"] .sw-sheet.sw-sheet-artedit>.sw-sheet-h .sw-edhead-acts .sw-imp-fsbtn.on{background:rgba(59,130,246,.22);border-color:transparent;color:#93c5fd;box-shadow:none}
[data-sw-theme="dark"] .sw-sheet.sw-sheet-artedit>.sw-sheet-h .sw-edhead-acts .sw-mini.on:hover:not(:disabled),[data-sw-theme="dark"] .sw-sheet.sw-sheet-artedit>.sw-sheet-h .sw-edhead-acts .sw-imp-fsbtn.on:hover:not(:disabled){background:rgba(59,130,246,.30);border-color:transparent;color:#bfdbfe}
[data-sw-theme="dark"] .sw-sheet.sw-sheet-artedit .sw-ap-findbar .sw-mini:not(.pri):not(.on):not(:disabled){background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-sheet.sw-sheet-artedit .sw-ap-findbar .sw-mini:not(.pri):not(.on):hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-sheet.sw-sheet-artedit .sw-ap-findbar .sw-mini.on{background:rgba(59,130,246,.22);border-color:transparent;color:#93c5fd;box-shadow:none}
[data-sw-theme="dark"] .sw-sheet.sw-sheet-artedit .sw-ap-findbar .sw-mini.pri:not(:disabled){background:var(--sw-pri-bg);border-color:var(--sw-pri-bg);color:#ffffff}
[data-sw-theme="dark"] .sw-sheet.sw-sheet-artedit .sw-ap-findbar .sw-mini.pri:hover:not(:disabled){background:var(--sw-pri-hov);border-color:var(--sw-pri-hov);color:#ffffff}
[data-sw-theme="dark"] .sw-sheet.sw-sheet-artedit .sw-ap-findbar .sw-mini:disabled,[data-sw-theme="dark"] .sw-sheet.sw-sheet-artedit .sw-ap-findbar .sw-mini.pri:disabled{background:rgba(255,255,255,.03);border-color:transparent;color:#62626c;opacity:.78;cursor:not-allowed}
[data-sw-theme="dark"] .sw-ap-seg-b:hover:not(.on):not(.active),[data-sw-theme="dark"] .sw-ap-seg-b:hover:not(.on){color:#f4f4f6;background:rgba(255,255,255,.06)}
@media (max-width:1320px){
  [data-sw-theme="dark"] .sw-ap-top-tools{background:#212125;border-top-color:#2a2a2f}
  [data-sw-theme="dark"] .sw-ap-top-tools.sw-hscroll-wrap{--sw-hscroll-bg:#212125 !important}
  [data-sw-theme="dark"] .sw-ap-top-tools .sw-hscroll-wrap{--sw-hscroll-bg:#212125 !important}
  [data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-top-tools{background:transparent;border-top-color:var(--sw-hairline)}
  [data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-top-tools.sw-hscroll-wrap,
  [data-sw-theme="dark"] .sw-ap-modal.is-floating-islands .sw-ap-top-tools .sw-hscroll-wrap{--sw-hscroll-bg:var(--sw-split-bar,#2d2d2f) !important}
}
/* 版本管理与版本对比 */
[data-sw-theme="dark"] .sw-vc-modal select option{background:#1b1b1e;color:#ececf1}
[data-sw-theme="dark"] .sw-vc-confirm-wrap{background:rgba(245,158,11,.10);border-color:rgba(245,158,11,.28);color:#fde68a}
[data-sw-theme="dark"] .sw-vc-search{background:#222224;border-color:#424248;color:#f2f2f5}
[data-sw-theme="dark"] .sw-vc-toolbar.sw-hscroll-wrap,[data-sw-theme="dark"] .sw-vc-toolbar .sw-hscroll-wrap{--sw-hscroll-bg:var(--sw-pane-main) !important}
[data-sw-theme="dark"] .sw-vc-toolbar select.sw-vc-sel,[data-sw-theme="dark"] .sw-vc-covcmp-pickers select.sw-vc-sel,
[data-sw-theme="dark"] .sw-vc-mobbar select.sw-vc-sel{background:var(--sw-btn-bg);border-color:var(--sw-btn-bd);color:var(--sw-btn-fg)}
[data-sw-theme="dark"] .sw-vc-toolbar select.sw-vc-sel:hover:not(:disabled),[data-sw-theme="dark"] .sw-vc-covcmp-pickers select.sw-vc-sel:hover:not(:disabled),
[data-sw-theme="dark"] .sw-vc-mobbar select.sw-vc-sel:hover:not(:disabled){background:var(--sw-btn-hov-bg);border-color:var(--sw-btn-hov-bd);color:var(--sw-btn-hov-fg)}
[data-sw-theme="dark"] .sw-vc-chap,[data-sw-theme="dark"] .sw-vc-chap.is-root,[data-sw-theme="dark"] .sw-vc-leaf.is-root .sw-vc-leaf-t{color:#ececf1}
[data-sw-theme="dark"] .sw-vc-chap:hover,[data-sw-theme="dark"] .sw-vc-leaf:hover{background:#222227}
[data-sw-theme="dark"] .sw-vc-leaf{color:#e4e4e7}
[data-sw-theme="dark"] .sw-vc-leaf.on{background:#26262b;border-color:transparent;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-vc-caret{color:#9a9aa3}
[data-sw-theme="dark"] .sw-vc-hnum{color:#9a9aa3}
[data-sw-theme="dark"] .sw-vc-chap.is-root .sw-vc-hnum,[data-sw-theme="dark"] .sw-vc-leaf.is-root .sw-vc-hnum{color:inherit}
[data-sw-theme="dark"] .sw-vc-leaf.on .sw-vc-hnum{color:#93c5fd}
[data-sw-theme="dark"] .sw-vc-leaf-ver.is-multi{background:rgba(59,130,246,.16);color:#93c5fd}
[data-sw-theme="dark"] .sw-vc-svg-tag{background:rgba(99,102,241,.18);color:#c7d2fe}
[data-sw-theme="dark"] .sw-vc-svg-stage.is-checker{background-color:#1e2028;background-image:linear-gradient(45deg,#2a2d38 25%,transparent 25%),linear-gradient(-45deg,#2a2d38 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#2a2d38 75%),linear-gradient(-45deg,transparent 75%,#2a2d38 75%)}
[data-sw-theme="dark"] .sw-vc-svg-stage.is-white{background:#ffffff}
[data-sw-theme="dark"] .sw-vc-leaf-cover.on{background:#222633;border-color:#3b82f6}
[data-sw-theme="dark"] .sw-vc-modal{box-shadow:0 24px 64px rgba(0,0,0,.76),0 0 0 1px rgba(255,255,255,.06);background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-vc-covcmp-pane-h,[data-sw-theme="dark"] .sw-vc-head{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-vc-side{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-vc-side-top{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-vc-mid{background:var(--sw-pane-side);border-right-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-vc-cov-reader-b,[data-sw-theme="dark"] .sw-vc-covcmp-grid,[data-sw-theme="dark"] .sw-vc-covcmp-pane-b{background:var(--sw-paper-stage,#222224);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-vc-leaf-cover,[data-sw-theme="dark"] .sw-vc-covcmp-pane{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-vc-vrow:hover{background:rgba(255,255,255,.055)}
[data-sw-theme="dark"] .sw-vc-vrow.on{background:rgba(59,130,246,.16);border-color:transparent;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-vc-mobbar{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-vc-modal input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):not(.sw-vc-search),
[data-sw-theme="dark"] .sw-vc-modal textarea,[data-sw-theme="dark"] .sw-vc-modal select:not(.sw-vc-sel){background:var(--sw-modal-side);border-color:var(--sw-modal-bd);color:#ececf1}
[data-sw-theme="dark"] .sw-vc-modal input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):not(.sw-vc-search):hover:not(:disabled),
[data-sw-theme="dark"] .sw-vc-modal textarea:hover:not(:disabled){border-color:#52525a}
[data-sw-theme="dark"] .sw-vc-modal input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):not(.sw-vc-search):focus,
[data-sw-theme="dark"] .sw-vc-modal textarea:focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.18);outline:none}
[data-sw-theme="dark"] .sw-vc-modal ::placeholder{color:#71717a}
[data-sw-theme="dark"] .sw-vc-modal .sw-mini:not(.pri):not(.danger):not(.on),
[data-sw-theme="dark"] .sw-vc-modal .sw-btn:not(.pri):not(.danger):not(.blue):not(.on){background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-vc-modal .sw-mini:not(.pri):not(.danger):not(.on):hover:not(:disabled),
[data-sw-theme="dark"] .sw-vc-modal .sw-btn:not(.pri):not(.danger):not(.blue):not(.on):hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-vc-modal .sw-mini:not(.pri):not(.danger):disabled,
[data-sw-theme="dark"] .sw-vc-modal .sw-btn:not(.pri):not(.danger):not(.blue):disabled{background:rgba(255,255,255,.03);border-color:transparent;color:#62626c;opacity:.78}
[data-sw-theme="dark"] .sw-vc-modal.sw-split-shell{background:var(--sw-split-canvas);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-vc-modal.sw-split-shell .sw-vc-side,[data-sw-theme="dark"] .sw-vc.sw-split-shell .sw-vc-side,
[data-sw-theme="dark"] .sw-vc-modal.sw-split-shell .sw-vc-mid,[data-sw-theme="dark"] .sw-vc.sw-split-shell .sw-vc-mid{background:var(--sw-split-side);border-color:var(--sw-hairline);box-shadow:var(--sw-split-shadow)}
[data-sw-theme="dark"] .sw-vc-modal.sw-split-shell .sw-vc-side-top,[data-sw-theme="dark"] .sw-vc.sw-split-shell .sw-vc-side-top,
[data-sw-theme="dark"] .sw-vc-modal.sw-split-shell .sw-vc-hero,[data-sw-theme="dark"] .sw-vc.sw-split-shell .sw-vc-hero,
[data-sw-theme="dark"] .sw-vc-modal.sw-split-shell .sw-vc-toolbar,[data-sw-theme="dark"] .sw-vc.sw-split-shell .sw-vc-toolbar,
[data-sw-theme="dark"] .sw-vc-modal.sw-split-shell .sw-vc-reader-pane,[data-sw-theme="dark"] .sw-vc.sw-split-shell .sw-vc-reader-pane,
[data-sw-theme="dark"] .sw-vc-modal.sw-split-shell .sw-vc-reader-b:not(.sw-vc-cov-reader-b),[data-sw-theme="dark"] .sw-vc.sw-split-shell .sw-vc-reader-b:not(.sw-vc-cov-reader-b){background:transparent;border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-vc-modal.sw-split-shell .sw-vc-cov-reader-b,[data-sw-theme="dark"] .sw-vc.sw-split-shell .sw-vc-cov-reader-b{background:var(--sw-paper-stage,#222224);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-vc-modal.sw-split-shell .sw-vc-vrow,[data-sw-theme="dark"] .sw-vc.sw-split-shell .sw-vc-vrow{background:rgba(255,255,255,.03);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-vc-modal.sw-split-shell .sw-vc-vrow:hover,[data-sw-theme="dark"] .sw-vc.sw-split-shell .sw-vc-vrow:hover{background:rgba(255,255,255,.06);border-color:rgba(255,255,255,.12)}
[data-sw-theme="dark"] .sw-vc-modal.sw-split-shell .sw-vc-vrow.on,[data-sw-theme="dark"] .sw-vc.sw-split-shell .sw-vc-vrow.on{background:rgba(59,130,246,.14);border-color:rgba(96,165,250,.42);box-shadow:none}
[data-sw-theme="dark"] .sw-vc-main-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-vc-main-sub{color:#a1a1aa}
[data-sw-theme="dark"] .sw-vc-modal.sw-split-shell .sw-split-search input.sw-vc-search,
[data-sw-theme="dark"] .sw-vc.sw-split-shell .sw-split-search input.sw-vc-search{background:transparent;border:none;color:#ececf1;box-shadow:none}
[data-sw-theme="dark"] .sw-uisel-btn.sw-vc-sel{background:var(--sw-btn-bg);border-color:var(--sw-btn-bd);color:var(--sw-btn-fg)}
[data-sw-theme="dark"] .sw-uisel-btn.sw-vc-sel:hover:not(:disabled){background:var(--sw-btn-hov-bg);border-color:var(--sw-btn-hov-bd);color:var(--sw-btn-hov-fg)}
[data-sw-theme="dark"] .sw-uisel-btn.sw-vc-sel.is-open{background:var(--sw-btn-hov-bg);border-color:#60a5fa;color:#ffffff}
/* 意见修订中心 */
[data-sw-theme="dark"] .sw-rev-suboverlay{background:rgba(0,0,0,.76);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
[data-sw-theme="dark"] .sw-rev-tab{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-rev-mobacts{background:var(--sw-pane-main);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-rev-tab.on,[data-sw-theme="dark"] .sw-rev-card.on,[data-sw-theme="dark"] .sw-rev-trow.sel{background:#26262b;border-color:#3f3f46;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-rev-quote{background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.28);color:#fde68a}
[data-sw-theme="dark"] .sw-rev-flabel,[data-sw-theme="dark"] .sw-rev-editor-title,[data-sw-theme="dark"] .sw-rev-form-row{color:#e4e4e7}
[data-sw-theme="dark"] .sw-rev-diag-body .sw-md,[data-sw-theme="dark"] .sw-rev-diag-body .sw-md-h{color:#ececf1}
[data-sw-theme="dark"] .sw-rev-diag-body .sw-md-table{background:#1b1b1e;color:#e4e4e7}
[data-sw-theme="dark"] .sw-rev-diag-body .sw-md-code{background:#141416;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-rev-terr{background:rgba(239,68,68,.14);color:#fca5a5}
[data-sw-theme="dark"] .sw-rev-btn-badge{background:rgba(239,68,68,.22);color:#fca5a5}
[data-sw-theme="dark"] .sw-rev-mode.single{background:rgba(14,165,233,.18);color:#7dd3fc}
[data-sw-theme="dark"] .sw-rev-mode.replace{background:rgba(132,204,22,.16);color:#bef264}
[data-sw-theme="dark"] .sw-rev-dropzone.over{background:rgba(59,130,246,.12);border-color:#3b82f6}
[data-sw-theme="dark"] .sw-rev-round-btn{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-rev-round-btn.is-open{background:#26262b;border-color:#3b82f6;color:#f4f4f6}
[data-sw-theme="dark"] .sw-rev-round-prog{background:#141416;color:#d4d4d8}
[data-sw-theme="dark"] .sw-rev-round-caret{color:#9a9aa3}
[data-sw-theme="dark"] .sw-rev-round-opt{color:#e4e4e7}
[data-sw-theme="dark"] .sw-rev-round-opt:hover{background:#222227;color:#ffffff}
[data-sw-theme="dark"] .sw-rev-round-opt.on{background:#26262b;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-rev-round-opt-prog{background:#141416;color:#9a9aa3}
[data-sw-theme="dark"] .sw-rev-round-opt.on .sw-rev-round-opt-prog{background:#2c2c31;color:#e4e4e7}
[data-sw-theme="dark"] .sw-rev-round-prog.is-parsing,[data-sw-theme="dark"] .sw-rev-round-opt-prog.is-parsing{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-rev-round-prog.is-failed,[data-sw-theme="dark"] .sw-rev-round-opt-prog.is-failed{background:rgba(239,68,68,.18);color:#fca5a5}
[data-sw-theme="dark"] .sw-rev-round-prog.is-done,[data-sw-theme="dark"] .sw-rev-round-opt-prog.is-done{background:rgba(16,185,129,.16);color:#6ee7b7}
[data-sw-theme="dark"] .sw-rev-modal,[data-sw-theme="dark"] .sw-rev-import-box,[data-sw-theme="dark"] .sw-rev-diff-box{box-shadow:0 24px 64px rgba(0,0,0,.76),0 0 0 1px rgba(255,255,255,.06);background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-rev-head,[data-sw-theme="dark"] .sw-rev-dhead{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-rev-left{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-rev-right{background:var(--sw-modal-stage);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-rev-sec,[data-sw-theme="dark"] .sw-rev-diag{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-rev-round-menu{box-shadow:0 14px 34px rgba(0,0,0,.64);background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-rev-diag-head{background:transparent;border-bottom-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-rev-diag-body{background:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-rev-trow,[data-sw-theme="dark"] .sw-rev-tsum,[data-sw-theme="dark"] .sw-rev-dropzone{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-rev-select,[data-sw-theme="dark"] .sw-rev-textarea,
[data-sw-theme="dark"] .sw-rev-modal input:not([type="checkbox"]):not([type="radio"]):not([type="color"]),[data-sw-theme="dark"] .sw-rev-modal textarea,
[data-sw-theme="dark"] .sw-rev-modal select,[data-sw-theme="dark"] .sw-rev-import-box input:not([type="checkbox"]):not([type="radio"]):not([type="color"]),
[data-sw-theme="dark"] .sw-rev-import-box textarea,[data-sw-theme="dark"] .sw-rev-input{background:var(--sw-modal-side);border-color:var(--sw-modal-bd);color:#ececf1}
[data-sw-theme="dark"] .sw-rev-modal input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):hover:not(:disabled),
[data-sw-theme="dark"] .sw-rev-modal textarea:hover:not(:disabled),
[data-sw-theme="dark"] .sw-rev-import-box input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):hover:not(:disabled),
[data-sw-theme="dark"] .sw-rev-import-box textarea:hover:not(:disabled){border-color:#52525a}
[data-sw-theme="dark"] .sw-rev-modal input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):focus,
[data-sw-theme="dark"] .sw-rev-modal textarea:focus,
[data-sw-theme="dark"] .sw-rev-import-box input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):focus,
[data-sw-theme="dark"] .sw-rev-import-box textarea:focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.18);outline:none}
[data-sw-theme="dark"] .sw-rev-modal ::placeholder,[data-sw-theme="dark"] .sw-rev-import-box ::placeholder{color:#71717a}
[data-sw-theme="dark"] .sw-rev-modal .sw-mini:not(.pri):not(.danger):not(.on),
[data-sw-theme="dark"] .sw-rev-modal .sw-btn:not(.pri):not(.danger):not(.blue):not(.on),
[data-sw-theme="dark"] .sw-rev-import-box .sw-btn:not(.pri):not(.danger):not(.blue),
[data-sw-theme="dark"] .sw-rev-diff-box .sw-btn:not(.pri):not(.danger):not(.blue),[data-sw-theme="dark"] .sw-rev-round-btn:not(.is-open){background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-rev-round-btn:hover,[data-sw-theme="dark"] .sw-rev-modal .sw-mini:not(.pri):not(.danger):not(.on):hover:not(:disabled),
[data-sw-theme="dark"] .sw-rev-modal .sw-btn:not(.pri):not(.danger):not(.blue):not(.on):hover:not(:disabled),
[data-sw-theme="dark"] .sw-rev-import-box .sw-btn:not(.pri):not(.danger):not(.blue):hover:not(:disabled),
[data-sw-theme="dark"] .sw-rev-diff-box .sw-btn:not(.pri):not(.danger):not(.blue):hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-rev-modal .sw-mini:not(.pri):not(.danger):disabled,
[data-sw-theme="dark"] .sw-rev-modal .sw-btn:not(.pri):not(.danger):not(.blue):disabled{background:rgba(255,255,255,.03);border-color:transparent;color:#62626c;opacity:.78}
[data-sw-theme="dark"] .sw-rev-import-box>.sw-rev-dhead{background:var(--sw-modal-bg);border-bottom-color:var(--sw-hairline);color:#f4f4f6}
[data-sw-theme="dark"] .sw-rev-import-body{background:var(--sw-modal-bg);color:#ececf1}
[data-sw-theme="dark"] .sw-rev-modal.sw-split-shell{background:var(--sw-split-canvas);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-rev-modal.sw-split-shell .sw-rev-left{background:var(--sw-split-side);border-color:var(--sw-hairline);box-shadow:var(--sw-split-shadow)}
[data-sw-theme="dark"] .sw-rev-modal.sw-split-shell .sw-rev-right{background:transparent;border:none}
[data-sw-theme="dark"] .sw-rev-modal.sw-split-shell .sw-rev-tabs,[data-sw-theme="dark"] .sw-rev-modal.sw-split-shell .sw-rev-lround,
[data-sw-theme="dark"] .sw-rev-modal.sw-split-shell .sw-rev-dbody{background:transparent;border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-rev-modal.sw-split-shell .sw-rev-card{background:rgba(255,255,255,.03);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-rev-modal.sw-split-shell .sw-rev-card:hover{background:rgba(255,255,255,.06);border-color:rgba(255,255,255,.12)}
[data-sw-theme="dark"] .sw-rev-modal.sw-split-shell .sw-rev-card.on{background:rgba(59,130,246,.14);border-color:rgba(96,165,250,.42);box-shadow:none}
[data-sw-theme="dark"] .sw-rev-modal.sw-split-shell .sw-rev-sec{background:var(--sw-modal-card,#353538);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-rev-modal.sw-split-shell .sw-rev-trow{background:rgba(0,0,0,.16);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-rev-modal.sw-split-shell .sw-rev-trow.sel{background:rgba(255,255,255,.04);border-color:rgba(96,165,250,.38)}
[data-sw-theme="dark"] .sw-rev-modal.sw-split-shell .sw-rev-textarea,[data-sw-theme="dark"] .sw-rev-modal.sw-split-shell .sw-rev-input{background:var(--sw-modal-side,#252527);border-color:var(--sw-modal-bd,#3c3c40);color:#ececf1}
[data-sw-theme="dark"] .sw-rev-main-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-rev-meta-chip,[data-sw-theme="dark"] .sw-rev-cat,[data-sw-theme="dark"] .sw-rev-src.man{background:var(--sw-pill-neutral-bg);border-color:transparent;color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-rev-code,[data-sw-theme="dark"] .sw-rev-st.revising,[data-sw-theme="dark"] .sw-rev-hnum,[data-sw-theme="dark"] .sw-rev-src.chap,
[data-sw-theme="dark"] .sw-rev-tst.running{background:var(--sw-pill-blue-bg);border-color:transparent;color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-rev-st.closed,[data-sw-theme="dark"] .sw-rev-tst.done{background:var(--sw-pill-green-bg);border-color:transparent;color:var(--sw-pill-green-fg)}
[data-sw-theme="dark"] .sw-rev-st.open,[data-sw-theme="dark"] .sw-rev-meta-chip.warn,[data-sw-theme="dark"] .sw-rev-src.kw{background:var(--sw-pill-amber-bg);border-color:transparent;color:var(--sw-pill-amber-fg)}
[data-sw-theme="dark"] .sw-rev-badge.err,[data-sw-theme="dark"] .sw-rev-mode.cross,[data-sw-theme="dark"] .sw-rev-tst.failed{background:var(--sw-pill-red-bg);border-color:transparent;color:var(--sw-pill-red-fg)}
[data-sw-theme="dark"] .sw-rev-badge.kind,[data-sw-theme="dark"] .sw-rev-st.reviewing,[data-sw-theme="dark"] .sw-rev-src.ai{background:var(--sw-pill-purple-bg);border-color:transparent;color:var(--sw-pill-purple-fg)}
/* 红线修订与产物对比阅读 */
[data-sw-theme="dark"] .sw-vnote-mask{background:rgba(0,0,0,.76);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
[data-sw-theme="dark"] .sw-vnote-ft{background:#212125;color:#e4e4e7;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-vbd.ok{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.28);color:#34d399}
[data-sw-theme="dark"] .sw-vnote-bar{background:#212125;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-vnote-tag,[data-sw-theme="dark"] .sw-vnote-recent{background:#212125;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-vnote-tag:hover,[data-sw-theme="dark"] .sw-vnote-recent:hover{background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-vnote-tag.on{background:#26262b;border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-alert-banner.sw-rl-cmp-notice{background:rgba(245,158,11,.12);border-top:none;border-left:none;border-right:none;border-bottom:1px solid rgba(245,158,11,.30);color:#fde68a}
[data-sw-theme="dark"] .sw-cmp-sel{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-rl-cell.is-code{background:rgba(255,255,255,.03)}
[data-sw-theme="dark"] .sw-rl-cell.del,[data-sw-theme="dark"] .sw-rl-cell.rep-l{background:rgba(239,68,68,.14)}
[data-sw-theme="dark"] .sw-rl-cell.ins,[data-sw-theme="dark"] .sw-rl-cell.rep-r{background:rgba(59,130,246,.14)}
[data-sw-theme="dark"] .sw-rl-cell.empty{background:repeating-linear-gradient(-45deg,#18181b,#18181b 6px,#212125 6px,#212125 12px)}
[data-sw-theme="dark"] .sw-rl-delto{color:#fca5a5;background:rgba(239,68,68,.28)}
[data-sw-theme="dark"] .sw-rl-insto{color:#93c5fd;background:rgba(59,130,246,.28)}
[data-sw-theme="dark"] .sw-rl-fmt{background:rgba(245,158,11,.24);border-bottom-color:#f59e0b;color:#fde68a}
[data-sw-theme="dark"] .sw-rl-fmt-tag{background:rgba(245,158,11,.18);border-color:rgba(245,158,11,.5);color:#fde68a}
[data-sw-theme="dark"] table.sw-rl-tbl{--sw-rl-tbl-border:#3f3f46;--sw-rl-tbl-strong:#a1a1aa;--sw-rl-tbl-th-bg:#27272a;background:#1b1b1e;color:#e4e4e7}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-tr.is-del td,[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-tr.is-del th,
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.is-del:not(.has-shading){background:rgba(239,68,68,.18);color:#fecaca}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-tr.is-ins td,[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-tr.is-ins th,
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.is-ins:not(.has-shading){background:rgba(59,130,246,.18);color:#bfdbfe}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.is-chg-l:not(.has-shading){background:rgba(239,68,68,.13)}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.is-chg-r:not(.has-shading){background:rgba(59,130,246,.13)}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.is-fmt:not(.has-shading){background:rgba(245,158,11,.16)}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.has-shading.is-del,[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.has-shading.is-chg-l{box-shadow:inset 0 0 0 2px rgba(248,113,113,.78)}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.has-shading.is-ins,[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.has-shading.is-chg-r{box-shadow:inset 0 0 0 2px rgba(96,165,250,.78)}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.has-shading.is-fmt{box-shadow:inset 0 0 0 2px rgba(251,191,36,.8)}
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-td.is-jump-active,[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-tr.is-jump-active td,
[data-sw-theme="dark"] table.sw-rl-tbl .sw-rl-tr.is-jump-active th{box-shadow:inset 0 0 0 2px #60a5fa;background-image:linear-gradient(0deg,rgba(96,165,250,.18),rgba(96,165,250,.18))}
[data-sw-theme="dark"] .sw-rl-directive-line{border-top-color:#3f3f46}
[data-sw-theme="dark"] .sw-rl-directive-pill{color:#d4d4d8;background:#27272a;border-color:#3f3f46}
[data-sw-theme="dark"] .sw-rl-directive.is-del .sw-rl-directive-line,[data-sw-theme="dark"] .sw-rl-directive.is-rep-l .sw-rl-directive-line{border-top-color:rgba(248,113,113,.5)}
[data-sw-theme="dark"] .sw-rl-directive.is-del .sw-rl-directive-pill,[data-sw-theme="dark"] .sw-rl-directive.is-rep-l .sw-rl-directive-pill{color:#fecaca;background:rgba(239,68,68,.2);border-color:rgba(248,113,113,.5)}
[data-sw-theme="dark"] .sw-rl-directive.is-ins .sw-rl-directive-line,[data-sw-theme="dark"] .sw-rl-directive.is-rep-r .sw-rl-directive-line{border-top-color:rgba(96,165,250,.5)}
[data-sw-theme="dark"] .sw-rl-directive.is-ins .sw-rl-directive-pill,[data-sw-theme="dark"] .sw-rl-directive.is-rep-r .sw-rl-directive-pill{color:#bfdbfe;background:rgba(59,130,246,.2);border-color:rgba(96,165,250,.5)}
[data-sw-theme="dark"] .sw-rl-ai-badge{color:#c7d2fe;background:rgba(99,102,241,.2);border-color:rgba(129,140,248,.45)}
[data-sw-theme="dark"] .sw-cmp-pre{background:#212125;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-cmp-row.sel{background:#26262b;border-color:#3f3f46;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-rl-edit-scroll,[data-sw-theme="dark"] .sw-vrender{color:#ececf1;background:var(--sw-modal-stage);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-vnote-box{box-shadow:0 24px 64px rgba(0,0,0,.76),0 0 0 1px rgba(255,255,255,.06);background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-vnote-hd{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-vnote-in,[data-sw-theme="dark"] .sw-vnote-edit-in{background:var(--sw-modal-side,#252527);border-color:var(--sw-modal-bd,#3c3c40);color:#ececf1;color-scheme:dark}
[data-sw-theme="dark"] .sw-vnote-in:focus,[data-sw-theme="dark"] .sw-vnote-edit-in:focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.18)}
[data-sw-theme="dark"] .sw-vnote-in::placeholder,[data-sw-theme="dark"] .sw-vnote-edit-in::placeholder{color:#71717a}
[data-sw-theme="dark"] .sw-cmp-row{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-rl-head,[data-sw-theme="dark"] .sw-rl-samebar{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-rl-cell{border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-uisel-btn.sw-cmp-sel{background:#252527;border-color:#3c3c40;color:#ececf1}
[data-sw-theme="dark"] .sw-uisel-btn.sw-cmp-sel:hover:not(:disabled){background:#2d2d31;border-color:#52525a;color:#ffffff}
[data-sw-theme="dark"] .sw-uisel-btn.sw-cmp-sel.is-open{background:#2d2d31;border-color:#60a5fa;color:#ffffff}
[data-sw-theme="dark"] .sw-vbd{background:var(--sw-pill-neutral-bg);border-color:transparent;color:var(--sw-pill-neutral-fg)}
/* 真纸张（.sw-a4-paper）与真幻灯片不反色护栏（外围画布托盘切统一 L0 炭灰舞台 #222224，纸页与 16:9 幻灯片保持所见即所得） */
[data-sw-theme="dark"] .sw-ap-dialog,
[data-sw-theme="dark"] .sw-ap-canvas,
[data-sw-theme="dark"] .sw-be-pagegap,
[data-sw-theme="dark"] .sw-covdesk,
[data-sw-theme="dark"] .sw-covlib-main,
[data-sw-theme="dark"] .sw-fmt-prev,
[data-sw-theme="dark"] .sw-edpane-prev.is-paper-canvas,
[data-sw-theme="dark"] .sw-ppt-stage-single,
[data-sw-theme="dark"] .sw-ppt-stage-cont{
  background:var(--sw-paper-stage,#222224) !important;
}
[data-sw-theme="dark"] .sw-kb-sheet .sw-edpane-prev,
[data-sw-theme="dark"] .sw-edpane-prev:not(.sw-a4-paper),
[data-sw-theme="dark"] .sw-sheet.sw-sheet-artedit .sw-edpane-prev,
[data-sw-theme="dark"] .sw-ap-editbox .sw-edpane-prev{
  background:var(--sw-modal-stage,#222224);
  color:#ececf1;
  border-color:var(--sw-hairline);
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
  --sw-ink2:#475569;
  --sw-mut:#6b7280;
  --sw-pill-neutral-bg:rgba(15,23,42,.055);
  --sw-pill-neutral-fg:#475569;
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
[data-sw-theme="dark"] .sw-ppt-canvas{
  color-scheme:light;
  box-shadow:0 10px 32px rgba(0,0,0,.60),0 0 0 1px rgba(255,255,255,.10);
}
/* 工程图/SVG 透明底衬白，防止暗色模式下深色线条看不清 */
[data-sw-theme="dark"] .sw-md-img,[data-sw-theme="dark"] .sw-rl-img,[data-sw-theme="dark"] .sw-matview-box img{background:#ffffff}

/* ==== 7. 工作台助手 ==== */
/* 助手双栏浮窗、消息流、搜索与确认卡 */
[data-sw-theme="dark"] .sw-im-modal ::placeholder{color:#63636c}
[data-sw-theme="dark"] .sw-im-mask:not(.is-pinned){background:rgba(0,0,0,.76);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
[data-sw-theme="dark"] .sw-im-mask.is-pinned{background:transparent;backdrop-filter:none;-webkit-backdrop-filter:none}
[data-sw-theme="dark"] .sw-im-imgbox{background:rgba(0,0,0,.84);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
[data-sw-theme="dark"] .sw-im-seg button.on,[data-sw-theme="dark"] .sw-im-mode-sw button.on{background:var(--sw-seg-on-bg);color:var(--sw-seg-on-fg);box-shadow:0 1px 2px rgba(0,0,0,.45)}
[data-sw-theme="dark"] .sw-im-main{background:var(--sw-pane-main);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-im-side{background:var(--sw-pane-side);border-right-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-im-search,[data-sw-theme="dark"] .sw-im-newbtn,[data-sw-theme="dark"] .sw-im-empty-btn,[data-sw-theme="dark"] .sw-im-hd-edit,
[data-sw-theme="dark"] .sw-im-delconf-cancel,[data-sw-theme="dark"] .sw-im-savepop select{background:#141416;border-color:#35353c;color:#ececf1}
[data-sw-theme="dark"] .sw-im-newbtn:hover,[data-sw-theme="dark"] .sw-im-empty-btn:hover,[data-sw-theme="dark"] .sw-im-delconf-cancel:hover:not(:disabled){background:#2c2c31;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-im-seg,[data-sw-theme="dark"] .sw-im-mode-sw{background:#141416}
[data-sw-theme="dark"] .sw-im-ctxwrap{border-bottom-color:var(--sw-hairline);background:transparent}
[data-sw-theme="dark"] .sw-im-ctxbar{background:transparent;color:#e8e8ed}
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
[data-sw-theme="dark"] .sw-im-ctxopt-chk{color:#60a5fa}
[data-sw-theme="dark"] .sw-im-kindtag{background:#2c2c31;color:#a1a1aa}
[data-sw-theme="dark"] .sw-im-seg button,[data-sw-theme="dark"] .sw-im-mode-sw button,[data-sw-theme="dark"] .sw-im-seg-cnt{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-seg-cnt.is-alert{color:#f87171}
[data-sw-theme="dark"] .sw-im-seg-cnt.is-warn{color:#fbbf24}
[data-sw-theme="dark"] .sw-im-alert-strip{background:rgba(245,158,11,.12);border-color:rgba(251,191,36,.32)}
[data-sw-theme="dark"] .sw-im-alert-strip-txt{color:#fde68a}
[data-sw-theme="dark"] .sw-im-alert-strip-btn{background:rgba(245,158,11,.14);border-color:rgba(251,191,36,.38);color:#fde68a}
[data-sw-theme="dark"] .sw-im-alert-strip-btn:hover:not(:disabled){background:rgba(245,158,11,.24);border-color:rgba(251,191,36,.55);color:#fef3c7}
[data-sw-theme="dark"] .sw-im-item:hover{background:rgba(255,255,255,.04)}
[data-sw-theme="dark"] .sw-im-item.on{background:rgba(255,255,255,.065);border-color:transparent;box-shadow:none}
[data-sw-theme="dark"] .sw-im-item-t,[data-sw-theme="dark"] .sw-im-hd-t{color:#ececf1}
[data-sw-theme="dark"] .sw-im-item-time,[data-sw-theme="dark"] .sw-im-item-sub,[data-sw-theme="dark"] .sw-im-empty,
[data-sw-theme="dark"] .sw-im-stream-empty,[data-sw-theme="dark"] .sw-im-hd-st,[data-sw-theme="dark"] .sw-im-ai-acts,[data-sw-theme="dark"] .sw-im-ai-act,
[data-sw-theme="dark"] .sw-im-ai-model,[data-sw-theme="dark"] .sw-im-thinking,[data-sw-theme="dark"] .sw-im-metrics,
[data-sw-theme="dark"] .sw-im-metric-btn{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-metric-tok:hover{color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-item-sub.is-alert,[data-sw-theme="dark"] .sw-im-hd-st.is-alert{color:#f87171}
[data-sw-theme="dark"] .sw-im-hd-st.is-warn{color:#fbbf24}
[data-sw-theme="dark"] .sw-im-hd-st.is-btn{background:rgba(239,68,68,.14);border-color:rgba(248,113,113,.35);color:#fca5a5}
[data-sw-theme="dark"] .sw-im-hd-st.is-btn:hover{background:rgba(239,68,68,.24);border-color:rgba(248,113,113,.50)}
[data-sw-theme="dark"] .sw-im-hd-st.is-btn.is-warn{background:rgba(245,158,11,.14);border-color:rgba(251,191,36,.35);color:#fde68a}
[data-sw-theme="dark"] .sw-im-hd-st.is-btn.is-warn:hover{background:rgba(245,158,11,.24);border-color:rgba(251,191,36,.50)}
[data-sw-theme="dark"] .sw-im-item-del{background:rgba(27,27,30,.92);color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-item-del:hover{background:rgba(239,68,68,.20);color:#fca5a5}
[data-sw-theme="dark"] .sw-im-item.is-confirm-del,[data-sw-theme="dark"] .sw-im-item.is-confirm-del:hover{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.32)}
[data-sw-theme="dark"] .sw-im-delconf-txt{color:#fecaca}
[data-sw-theme="dark"] .sw-im-hd{background:var(--sw-pane-main);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-im-hd-sep{background:#2a2a2f}
[data-sw-theme="dark"] .sw-im-back,[data-sw-theme="dark"] .sw-im-hd-renbtn,[data-sw-theme="dark"] .sw-im-hd-link,[data-sw-theme="dark"] .sw-im-winctl{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-back:hover,[data-sw-theme="dark"] .sw-im-hd-renbtn:hover,[data-sw-theme="dark"] .sw-im-hd-link:hover,
[data-sw-theme="dark"] .sw-im-winctl:hover,[data-sw-theme="dark"] .sw-im-metric-btn:hover,[data-sw-theme="dark"] .sw-im-ai-act:hover{background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-im-hd-link.is-active,[data-sw-theme="dark"] .sw-im-winctl-pin.is-on{background:#2c2c31;color:#93c5fd}
[data-sw-theme="dark"] .sw-im-hd-link.is-active:hover,[data-sw-theme="dark"] .sw-im-winctl-pin.is-on:hover{background:#34343c;color:#bfdbfe}
[data-sw-theme="dark"] .sw-im-earlier-btn,[data-sw-theme="dark"] .sw-im-earlier-all{background:#212126;border-color:#35353e;color:#d4d4dc}
[data-sw-theme="dark"] .sw-im-earlier-btn:hover,[data-sw-theme="dark"] .sw-im-earlier-all:hover{background:#2c2c33;border-color:#4b5563;color:#ffffff}
[data-sw-theme="dark"] .sw-im-row-follow:hover:not(:disabled),[data-sw-theme="dark"] .sw-im-expired-toggle:hover{background:#2c2c33;border-color:#45454f;color:#ffffff}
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
[data-sw-theme="dark"] .sw-im-ufile-meta,[data-sw-theme="dark"] .sw-im-ufile-loc{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-ufile-loc:hover{background:#2a2a2f;color:#ffffff}
[data-sw-theme="dark"] .sw-im-fbadge{background:#212125;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-fbadge.is-blue{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.30);color:#93c5fd}
[data-sw-theme="dark"] .sw-im-fbadge.is-green{background:rgba(34,197,94,.14);border-color:rgba(34,197,94,.28);color:#86efac}
[data-sw-theme="dark"] .sw-im-fbadge.is-red{background:rgba(239,68,68,.15);border-color:rgba(239,68,68,.30);color:#fca5a5}
[data-sw-theme="dark"] .sw-im-fbadge.is-cyan{background:rgba(34,211,238,.14);border-color:rgba(34,211,238,.28);color:#67e8f9}
[data-sw-theme="dark"] .sw-im-fbadge.is-neutral{background:#212125;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-aibody,[data-sw-theme="dark"] .sw-im-aibody .sw-md,[data-sw-theme="dark"] .sw-im-aibody .sw-md-h{color:#ececf1}
[data-sw-theme="dark"] .sw-im-aibody .sw-md-code{background:#141416;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-aibody .sw-md code{background:#27272c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-aibody .sw-md .sw-md-code code,[data-sw-theme="dark"] .sw-im-aibody .sw-md pre code{padding:0;background:transparent;color:inherit}
[data-sw-theme="dark"] .sw-im-alertbar,[data-sw-theme="dark"] .sw-im-savepop{background:#212125;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-proc{background:rgba(255,255,255,.035);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-alertbar.is-crit{background:rgba(239,68,68,.12);border-color:rgba(239,68,68,.30)}
[data-sw-theme="dark"] .sw-im-alertbar.is-warn{background:rgba(245,158,11,.10);border-color:rgba(245,158,11,.28)}
[data-sw-theme="dark"] .sw-im-alert-sum{color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-alertbar.is-crit .sw-im-alert-sum{color:#fecaca}
[data-sw-theme="dark"] .sw-im-alertbar.is-warn .sw-im-alert-sum{color:#fde68a}
[data-sw-theme="dark"] .sw-im-alert-btn{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-alert-btn:hover{background:rgba(255,255,255,.08);color:#ffffff}
[data-sw-theme="dark"] .sw-im-alert-body{background:#141416;border-top-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-alert-body .sw-md-code{background:#1b1b1e;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-proc-body{background:transparent;border-top-color:var(--sw-hairline);color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-proc-hd{color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-proc-hd:hover{background:rgba(255,255,255,.04);color:#ffffff}
[data-sw-theme="dark"] .sw-im-proc-livefoot{color:#9a9aa3;border-top-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-im-thinking.is-clickable{background:rgba(255,255,255,.04);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-thinking.is-clickable:hover{background:rgba(255,255,255,.075);color:#ffffff}
[data-sw-theme="dark"] .sw-im-thinking.is-clickable.is-inline{background:transparent;border-color:transparent;color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-thinking.is-clickable.is-inline:hover{background:rgba(255,255,255,.05);color:#ffffff}
[data-sw-theme="dark"] .sw-im-thinking-tog{color:#a1a1aa}
[data-sw-theme="dark"] .sw-im-thinking.is-clickable:hover .sw-im-thinking-tog{color:#ffffff}
[data-sw-theme="dark"] .sw-im-thinking-card{background:rgba(255,255,255,.035);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-thinking-card>.sw-im-thinking.is-clickable{background:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-thinking-card>.sw-im-thinking.is-clickable:hover{background:rgba(255,255,255,.05);color:#ffffff}
[data-sw-theme="dark"] .sw-im-proc-tool{background:rgba(255,255,255,.05);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-proc-tool.is-err{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.30);color:#fca5a5}
[data-sw-theme="dark"] .sw-im-proc-txt,[data-sw-theme="dark"] .sw-im-proc-brief{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-think{background:#1b1b1e;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-im-think-sum{color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-think-sum:hover{background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-im-think-body{background:#141416;border-top-color:#2a2a2f;color:#c4c4cc}
[data-sw-theme="dark"] .sw-im-proc-tool.is-clickable:hover{background:#27272c;border-color:#3a3a42;color:#ffffff}
[data-sw-theme="dark"] .sw-im-proc-tool.is-clickable.is-err:hover{background:rgba(239,68,68,.22);border-color:rgba(239,68,68,.45);color:#fecaca}
[data-sw-theme="dark"] .sw-im-tool-pill-dur,[data-sw-theme="dark"] .sw-im-tool-caret,[data-sw-theme="dark"] .sw-im-tool-dur,[data-sw-theme="dark"] .sw-im-tool-lbl{color:#a1a1aa}
[data-sw-theme="dark"] .sw-im-tool-card{background:#1b1b1e;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-im-tool-name{background:#27272c;color:#f4f4f5}
[data-sw-theme="dark"] .sw-im-tool-stat.is-ok{background:rgba(16,185,129,.16);color:#6ee7b7}
[data-sw-theme="dark"] .sw-im-tool-stat.is-err{background:rgba(239,68,68,.18);color:#fca5a5}
[data-sw-theme="dark"] .sw-im-tool-code{background:#111114;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-arg-list,[data-sw-theme="dark"] .sw-im-tool-preview,[data-sw-theme="dark"] .sw-im-tool-modal-body{background:#111114;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-im-arg-list.is-modal{border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-im-arg-k{color:#a1a1aa}
[data-sw-theme="dark"] .sw-im-arg-v,[data-sw-theme="dark"] .sw-im-tool-preview-txt,[data-sw-theme="dark"] .sw-im-tool-modal-pre{color:#e4e4e7}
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
[data-sw-theme="dark"] .sw-im-err-detail,[data-sw-theme="dark"] .sw-im-err-detail-sum{color:#d4d4d8}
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
[data-sw-theme="dark"] .sw-im-plus,[data-sw-theme="dark"] .sw-im-attach{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-plus:hover,[data-sw-theme="dark"] .sw-im-attach:hover:not(:disabled){background:#2c2c31;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-im-send:disabled{background:#27272c;color:#63636c}
[data-sw-theme="dark"] .sw-im-portal,[data-sw-theme="dark"] .sw-im-libpop{background:#1b1b1e;border-color:#35353c;color:#ececf1;box-shadow:0 14px 36px rgba(0,0,0,.65)}
[data-sw-theme="dark"] .sw-im-portal-item,[data-sw-theme="dark"] .sw-im-libpop-hd,[data-sw-theme="dark"] .sw-im-libpop-row{color:#e4e4e7;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-im-portal-item:hover,[data-sw-theme="dark"] .sw-im-libpop-row:hover,[data-sw-theme="dark"] .sw-im-hd-x:hover{background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-im-libpop-srch{border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-im-libpop-srch input{background:#141416;border-color:#35353c;color:#ececf1}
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
[data-sw-theme="dark"] .sw-im-confirm-donewrap{background:rgba(255,255,255,.03);border-color:transparent}
[data-sw-theme="dark"] .sw-im-confirm-donewrap.is-open>.sw-im-confirm-donebar{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-im-confirm-donebar{background:rgba(255,255,255,.04);border-color:transparent}
[data-sw-theme="dark"] .sw-im-confirm-donebar.is-confirmed{background:rgba(255,255,255,.038);border-color:transparent}
[data-sw-theme="dark"] .sw-im-confirm-donebar.is-clickable:hover,[data-sw-theme="dark"] .sw-im-confirm-donebar.is-confirmed.is-clickable:hover{background:rgba(255,255,255,.065)}
[data-sw-theme="dark"] .sw-im-confirm-donebar-badge.is-confirmed{background:rgba(16,185,129,.10);color:#34d399}
[data-sw-theme="dark"] .sw-im-confirm-donebar-badge.is-cancelled,[data-sw-theme="dark"] .sw-im-confirm-donebar-badge.is-superseded,
[data-sw-theme="dark"] .sw-im-confirm-donebar-badge.is-expired{background:#2a2b34;color:#a1a1aa}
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
[data-sw-theme="dark"] .sw-im-imgbox-bar{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1;box-shadow:0 12px 32px rgba(0,0,0,.65)}
[data-sw-theme="dark"] .sw-im-imgbox-size{color:#9a9aa3}
[data-sw-theme="dark"] .sw-im-imgbox-btn{background:#212125;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-im-imgbox-btn:hover{background:#2a2a2f;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-im-imgbox-btn.is-close:hover{background:rgba(239,68,68,.22);border-color:rgba(239,68,68,.38);color:#fca5a5}
[data-sw-theme="dark"] .sw-im-imgbox-img{background:#141416;border:1px solid #2a2a2f}
[data-sw-theme="dark"] .sw-im-imgbox-err{background:#1b1b1e;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-im-modal{background:var(--sw-pane-main);color:#ececf1;border-color:#3a3a42;box-shadow:0 24px 64px rgba(0,0,0,.76),0 0 0 1px rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-im-mask.is-pinned .sw-im-modal{border-color:#2a2a2f;box-shadow:0 12px 32px rgba(0,0,0,.52)}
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
[data-sw-theme="dark"] .sw-im-mask.is-docked .sw-im-modal.is-docked{background:var(--sw-canvas);border:none;border-radius:0;box-shadow:none}
[data-sw-theme="dark"] .sw-im-mask.is-docked .sw-im-modal.is-docked.is-docked-left{background:var(--sw-canvas);border:none}
[data-sw-theme="dark"] .sw-im-modal.is-docked .sw-im-side,[data-sw-theme="dark"] .sw-im-modal.is-docked .sw-im-main{background:var(--sw-pane-main);border:1px solid var(--sw-hairline);border-radius:var(--sw-card-rad,12px);box-shadow:var(--sw-pane-shadow)}
[data-sw-theme="dark"] .sw-im-seg button:hover:not(.on),[data-sw-theme="dark"] .sw-im-mode-sw button:hover:not(.on){color:#f4f4f6;background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-im-confirm-badge.is-cancelled,[data-sw-theme="dark"] .sw-im-confirm-badge.is-superseded,
[data-sw-theme="dark"] .sw-im-confirm-badge.is-expired{border:1px solid #35353c;background:var(--sw-pill-neutral-bg);border-color:transparent;color:var(--sw-pill-neutral-fg)}
/* 双侧并排停靠态 */
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap.sw-mgr-fullwrap,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap.sw-svge-over,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-fdm-sheet),
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-kb-sheet),
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-orig-sheet),
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap.sw-artedit-fullwrap,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-sheet-cmp),[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap.is-fullscreen,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-rev-suboverlay.is-fullscreen,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-rev-suboverlay:has(>.sw-rev-diff-box),[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ap-editmask{background:var(--sw-canvas);backdrop-filter:none}
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-imp-overlay,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ap-mask,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ppt-mask,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-bill-mask{background:var(--sw-canvas)}
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-covlib-sheet,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-nlm-sheet,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-kb-sheet,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-kb-sheet.is-fullscreen,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-orig-sheet,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-orig-sheet.is-fullscreen,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-scned-sheet,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-fmt-sheet,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-pdeps-sheet.is-fullscreen,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-fdm-sheet,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.sw-sheet-artedit,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheet.wide.sw-sheet-cmp,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap.sw-svge-over>.sw-sheet,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-imp-overlay>.sw-vc-modal,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-imp-overlay>.sw-rev-modal,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-rev-suboverlay>.sw-rev-diff-box,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ap-mask>.sw-ap-dialog,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ap-mask>.sw-ap-dialog.is-fullscreen,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ap-editmask>.sw-ap-editbox,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ppt-mask>.sw-ppt-shell,
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-bill-mask>.sw-bill-shell{border:1px solid var(--sw-hairline);border-radius:var(--sw-card-rad,12px);box-shadow:var(--sw-pane-shadow)}
[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-sheetwrap,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-imp-overlay,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ap-mask,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-ppt-mask,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-bill-mask,[data-sw-theme="dark"][data-sw-im-dock="1"] .sw-rev-suboverlay{backdrop-filter:none;-webkit-backdrop-filter:none;transform:none;filter:none}

/* ==== 8. 通用悬浮岛与原子组件 ==== */
/* 悬浮岛分栏底座（.sw-split-*）与原子小组件库（.sw-uip-*） */
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet{background:var(--sw-split-canvas);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet>.sw-sheet-b{background:transparent}
[data-sw-theme="dark"] .sw-split-side-t{color:#f4f4f6}
[data-sw-theme="dark"] .sw-split-side-cnt{background:rgba(255,255,255,.08);color:#a1a1aa}
[data-sw-theme="dark"] .sw-split-main-h{background:var(--sw-split-bar);border-color:var(--sw-hairline);box-shadow:var(--sw-split-shadow);color:#ececf1}
[data-sw-theme="dark"] .sw-split-body-island{background:var(--sw-split-body);border-color:var(--sw-hairline);box-shadow:var(--sw-split-shadow)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-orig-ltop,[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-kb-ltop,
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-edwork{background:transparent}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-orig-kinds-hs,[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-orig-tags-hs{--sw-hscroll-bg:#2d2d2f !important}
[data-sw-theme="dark"] .sw-split-row-morebtn{color:#a1a1aa}
[data-sw-theme="dark"] .sw-split-row-morebtn:hover,[data-sw-theme="dark"] .sw-split-row-morebtn.on{background:rgba(255,255,255,.10);color:#ffffff}
[data-sw-theme="dark"] .sw-split-more-menu{background:var(--sw-split-menu);border-color:var(--sw-modal-bd);box-shadow:0 16px 36px rgba(0,0,0,.55)}
[data-sw-theme="dark"] .sw-split-more-grp{color:#8e8e98}
[data-sw-theme="dark"] .sw-split-more-item{color:#e4e4e7}
[data-sw-theme="dark"] .sw-split-more-item:hover:not(:disabled){background:rgba(255,255,255,.08);color:#ffffff}
[data-sw-theme="dark"] .sw-split-more-ico{background:rgba(255,255,255,.06);color:#a1a1aa}
[data-sw-theme="dark"] .sw-split-more-item:hover:not(:disabled) .sw-split-more-ico{background:rgba(96,165,250,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-split-more-item-t{color:#f4f4f6}
[data-sw-theme="dark"] .sw-split-more-item:hover:not(:disabled) .sw-split-more-item-t{color:#ffffff}
[data-sw-theme="dark"] .sw-split-more-item-sub{color:#a1a1aa}
[data-sw-theme="dark"] .sw-split-more-item:hover:not(:disabled) .sw-split-more-item-sub{color:#d4d4d8}
[data-sw-theme="dark"] .sw-split-more-item.danger{color:#fca5a5}
[data-sw-theme="dark"] .sw-split-more-item.danger:hover:not(:disabled){background:rgba(239,68,68,.18);color:#fecaca}
[data-sw-theme="dark"] .sw-split-more-confirm{background:rgba(239,68,68,.14)}
[data-sw-theme="dark"] .sw-split-more-confirm-t{color:#fca5a5}
[data-sw-theme="dark"] .sw-split-search{background:var(--sw-modal-side);border-color:var(--sw-modal-bd)}
[data-sw-theme="dark"] .sw-split-search:hover{border-color:#52525a}
[data-sw-theme="dark"] .sw-split-search:focus-within{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.18)}
[data-sw-theme="dark"] .sw-split-search-ico{color:#71717a}
[data-sw-theme="dark"] .sw-split-search:focus-within .sw-split-search-ico{color:#60a5fa}
[data-sw-theme="dark"] .sw-sheet .sw-split-search input.sw-split-search-in,[data-sw-theme="dark"] .sw-split-search input.sw-split-search-in{background:transparent;border:none;color:#ececf1;box-shadow:none}
[data-sw-theme="dark"] .sw-split-search input.sw-split-search-in::placeholder{color:#71717a;opacity:1}
[data-sw-theme="dark"] .sw-split-search-clr{background:rgba(255,255,255,.09);color:#d4d4d8}
[data-sw-theme="dark"] .sw-split-search-clr:hover{background:rgba(255,255,255,.16);color:#ffffff}
[data-sw-theme="dark"] .sw-canvas-floatpill{background:var(--sw-split-pill-bg);border-color:var(--sw-modal-bd);box-shadow:0 8px 24px rgba(0,0,0,.48)}
[data-sw-theme="dark"] .sw-canvas-floatpill .sw-artedit-fitbtn{color:#a1a1aa}
[data-sw-theme="dark"] .sw-canvas-floatpill .sw-artedit-fitbtn:hover{background:rgba(255,255,255,.08);color:#f4f4f6}
[data-sw-theme="dark"] .sw-canvas-floatpill .sw-artedit-fitbtn.on{background:rgba(59,130,246,.22);color:#93c5fd}
[data-sw-theme="dark"] .sw-uip-btn.is-soft{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-uip-btn.is-soft:hover:not(:disabled){background:rgba(255,255,255,.12);color:#ffffff}
[data-sw-theme="dark"] .sw-uip-btn.is-soft.on{background:rgba(59,130,246,.20);border-color:transparent;color:#93c5fd}
[data-sw-theme="dark"] .sw-uip-btn.is-primary{background:var(--sw-pri-bg,#2563eb);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-uip-btn.is-primary:hover:not(:disabled){background:var(--sw-pri-hov,#3b82f6);color:#ffffff}
[data-sw-theme="dark"] .sw-uip-btn.is-danger{background:rgba(239,68,68,.14);border-color:transparent;color:#fca5a5}
[data-sw-theme="dark"] .sw-uip-btn.is-danger:hover:not(:disabled){background:rgba(239,68,68,.24);color:#fecaca}
[data-sw-theme="dark"] .sw-uip-btn.is-danger.on{background:#dc2626;color:#ffffff}
[data-sw-theme="dark"] .sw-uip-btn.is-ghost{background:transparent;border-color:transparent;color:#a1a1aa}
[data-sw-theme="dark"] .sw-uip-btn.is-ghost:hover:not(:disabled){background:rgba(255,255,255,.08);color:#f4f4f6}
[data-sw-theme="dark"] .sw-uip-btn.is-ghost.on{background:rgba(59,130,246,.20);color:#93c5fd}
[data-sw-theme="dark"] .sw-uip-btn:disabled{opacity:.48;color:#71717a}
[data-sw-theme="dark"] .sw-uip-btn.is-primary:disabled{color:rgba(255,255,255,.72)}
[data-sw-theme="dark"] .sw-uip-seg{background:rgba(0,0,0,.22);border-color:transparent}
[data-sw-theme="dark"] .sw-uip-seg-btn{color:#a1a1aa}
[data-sw-theme="dark"] .sw-uip-seg-btn:hover:not(:disabled):not(.on){color:#f4f4f6;background:rgba(255,255,255,.05)}
[data-sw-theme="dark"] .sw-uip-seg-btn.on{background:#3f3f46;color:#f4f4f6;box-shadow:0 1px 2px rgba(0,0,0,.42)}
[data-sw-theme="dark"] .sw-uip-pills-hs{--sw-hscroll-bg:var(--sw-split-side,var(--sw-modal-bg,#2d2d2f))}
[data-sw-theme="dark"] .sw-uip-pill{background:rgba(255,255,255,.06);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-uip-pill:hover:not(.on){background:rgba(255,255,255,.12);color:#ffffff}
[data-sw-theme="dark"] .sw-uip-pill.is-muted:not(.on){color:#a1a1aa}
[data-sw-theme="dark"] .sw-uip-pill.on{background:#2563eb;border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-uip-pill.on:hover{background:#3b82f6;color:#ffffff}
[data-sw-theme="dark"] .sw-uip-pill-cnt{color:#a1a1aa}
[data-sw-theme="dark"] .sw-uip-pill.on .sw-uip-pill-cnt{color:rgba(255,255,255,.88)}
[data-sw-theme="dark"] .sw-kb-ltags .sw-uip-pill.is-proj.on{background:rgba(22,163,74,.22);color:#86efac}
[data-sw-theme="dark"] .sw-kb-ltags .sw-uip-pill.is-proj.on:hover{background:rgba(22,163,74,.30);color:#bbf7d0}
[data-sw-theme="dark"] .sw-kb-ltags .sw-uip-pill.is-proj.on .sw-uip-pill-cnt{color:#86efac}
[data-sw-theme="dark"] .sw-uip-badge.is-neutral{background:rgba(255,255,255,.075);border-color:transparent;color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-uip-badge.is-neutral.is-clickable:hover{background:rgba(255,255,255,.14);color:#ffffff}
[data-sw-theme="dark"] .sw-uip-badge.is-blue{background:rgba(59,130,246,.18);border-color:transparent;color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-uip-badge.is-blue.is-clickable:hover{background:rgba(59,130,246,.28);color:#bfdbfe}
[data-sw-theme="dark"] .sw-uip-badge.is-green{background:rgba(16,185,129,.16);border-color:transparent;color:var(--sw-pill-green-fg)}
[data-sw-theme="dark"] .sw-uip-badge.is-green.is-clickable:hover{background:rgba(16,185,129,.26);color:#a7f3d0}
[data-sw-theme="dark"] .sw-uip-badge.is-amber{background:rgba(245,158,11,.16);border-color:transparent;color:var(--sw-pill-amber-fg)}
[data-sw-theme="dark"] .sw-uip-badge.is-amber.is-clickable:hover{background:rgba(245,158,11,.26);color:#fde68a}
[data-sw-theme="dark"] .sw-uip-badge.is-red{background:rgba(239,68,68,.16);border-color:transparent;color:var(--sw-pill-red-fg)}
[data-sw-theme="dark"] .sw-uip-badge.is-red.is-clickable:hover{background:rgba(239,68,68,.26);color:#fecaca}
[data-sw-theme="dark"] .sw-uip-badge.is-purple{background:rgba(139,92,246,.18);border-color:transparent;color:var(--sw-pill-purple-fg)}
[data-sw-theme="dark"] .sw-uip-badge.is-purple.is-clickable:hover{background:rgba(139,92,246,.28);color:#ddd6fe}
[data-sw-theme="dark"] .sw-uip-card{background:var(--sw-modal-card,#353538);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-uip-card-h{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-uip-card-t{color:#f4f4f6}
[data-sw-theme="dark"] .sw-uip-card-sub{color:#a1a1aa}
[data-sw-theme="dark"] .sw-uip-chkrow{color:#e4e4e7}
[data-sw-theme="dark"] .sw-uip-chkrow.has-topdiv{border-top-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-uip-chkrow-lbl{color:#e4e4e7}
[data-sw-theme="dark"] .sw-uip-chkrow-desc,[data-sw-theme="dark"] .sw-uip-empty,[data-sw-theme="dark"] .sw-uip-empty-t{color:#a1a1aa}
[data-sw-theme="dark"] .sw-uip-empty-d{color:#8e8e98}
[data-sw-theme="dark"] .sw-canvas-floatpill .sw-uip-seg{background:rgba(0,0,0,.28)}
[data-sw-theme="dark"] .sw-vc.sw-split-shell{background:transparent}
[data-sw-theme="dark"] .sw-sheet .sw-split-search input.sw-skm-search-in{background:transparent;border:none;color:#ececf1;box-shadow:none}
/* 全站徽标与分段控件基元 */
[data-sw-theme="dark"] .sw-badge.mock{background:rgba(245,158,11,.14);border-color:rgba(245,158,11,.30);color:#fbbf24}
[data-sw-theme="dark"] .sw-badge.warn{background:rgba(234,88,12,.16);border-color:rgba(251,146,60,.34);color:#fdba74}
[data-sw-theme="dark"] .sw-seg button:hover:not(.on):not(.active):not(:disabled){background:rgba(255,255,255,.06);color:#f4f4f6}
[data-sw-theme="dark"] .sw-seg{background:rgba(0,0,0,.22);border:1px solid transparent}
[data-sw-theme="dark"] .sw-seg button{color:#9a9aa3}
[data-sw-theme="dark"] .sw-seg button.on,[data-sw-theme="dark"] .sw-seg button.active{background:var(--sw-seg-on-bg);color:var(--sw-seg-on-fg);box-shadow:0 1px 2px rgba(0,0,0,.45)}
[data-sw-theme="dark"] .sw-badge-cur{background:rgba(99,102,241,.16);color:#c7d2fe}
[data-sw-theme="dark"] .sw-badge-ok{background:rgba(16,185,129,.14);color:#34d399}
[data-sw-theme="dark"] .sw-badge-warn{background:rgba(245,158,11,.14);color:#fbbf24}
[data-sw-theme="dark"] .sw-tabs{background:rgba(0,0,0,.22);border-color:transparent}
[data-sw-theme="dark"] .sw-tabs button.on,[data-sw-theme="dark"] .sw-tabs button.active{background:#3f3f46;border-color:transparent;color:#f4f4f6;box-shadow:0 1px 2px rgba(0,0,0,.42)}
[data-sw-theme="dark"] .sw-tabs button:hover:not(.on),[data-sw-theme="dark"] .sw-tabs button:hover:not(.on):not(.active):not(:disabled){color:#f4f4f6;background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-badge,[data-sw-theme="dark"] .sw-badge-muted{background:var(--sw-pill-neutral-bg);border-color:transparent;color:var(--sw-pill-neutral-fg)}

/* ==== 9. 各业务弹窗专属 ==== */
/* 节点库管理与模型选择器 */
[data-sw-theme="dark"] .sw-nlm-fltbtn:hover{background:#27272c;border-color:#3f3f46;color:#ffffff}
[data-sw-theme="dark"] .sw-mep-trigger.is-borderless{color:#9a9aa3}
[data-sw-theme="dark"] .sw-mep-trigger.is-borderless:hover:not(:disabled),[data-sw-theme="dark"] .sw-mep-trigger.is-borderless.is-open{background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-left{background:var(--sw-pane-side);border-color:var(--sw-line)}
[data-sw-theme="dark"] .sw-mep-trigger{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-vseg{background:rgba(0,0,0,.22);border:1px solid transparent}
[data-sw-theme="dark"] .sw-nlm-vseg button{color:#a6a6b0}
[data-sw-theme="dark"] .sw-nlm-title-btn{color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-grp-h:hover,[data-sw-theme="dark"] .sw-mep-row:hover,[data-sw-theme="dark"] .sw-mep-opt:hover{background:#222227;color:#ffffff}
[data-sw-theme="dark"] .sw-mep-row.on{background:#26262b;border-color:#3f3f46;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-nlm-promptpill,[data-sw-theme="dark"] .sw-nlm-fltbtn,[data-sw-theme="dark"] .sw-nlm-fltpill{background:#232327;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-nlm-cntpill{background:rgba(255,255,255,.08);border-color:transparent;color:#a1a1aa}
[data-sw-theme="dark"] .sw-nlm-grp-h{color:#d4d4d8}
[data-sw-theme="dark"] .sw-nlm-grp-h.is-open{background:#1e1e22;color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-grp-h.is-open:hover{background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-grp-h.is-active{color:#93c5fd}
[data-sw-theme="dark"] .sw-nlm-grp-caret{color:#9a9aa3}
[data-sw-theme="dark"] .sw-nlm-grp-h.is-active .sw-nlm-grp-caret{color:#60a5fa}
[data-sw-theme="dark"] .sw-nlm-grp-h.is-active .sw-nlm-grp-cnt{background:rgba(59,130,246,.20);border-color:rgba(59,130,246,.38);color:#93c5fd}
[data-sw-theme="dark"] .sw-nlm-grp-kids{border-left-color:#2a2a2f}
[data-sw-theme="dark"] .sw-nlm-row.on .sw-nlm-rowt{color:#f4f4f6}
[data-sw-theme="dark"] .sw-nlm-excerpt,[data-sw-theme="dark"] .sw-nlm-sticky-path{color:#9a9aa3}
[data-sw-theme="dark"] .sw-nlm-infrow+.sw-nlm-infrow,[data-sw-theme="dark"] .sw-nlm-infobody-rest{border-top-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-nlm-infk{color:#a1a1aa}
[data-sw-theme="dark"] .sw-nlm-qtip{background:#2c2c31;color:#d4d4d8}
[data-sw-theme="dark"] .sw-nlm-qtip:hover{background:rgba(59,130,246,.22);color:#93c5fd}
[data-sw-theme="dark"] .sw-nlm-pchip,[data-sw-theme="dark"] .sw-nlm-pchip.main,[data-sw-theme="dark"] .sw-nlm-pchip.edit{background:var(--sw-modal-side);border-color:var(--sw-modal-bd);color:#e4e4e7}
[data-sw-theme="dark"] .sw-nlm-pchip.edit:focus-within{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.18)}
[data-sw-theme="dark"] .sw-nlm-pchip-tag{background:#2c2c31;color:#d4d4d8}
[data-sw-theme="dark"] .sw-nlm-pchip-name,[data-sw-theme="dark"] .sw-nlm-pchip-in,[data-sw-theme="dark"] .sw-nlm-pchip-sizer>.sw-nlm-pchip-in{color:#ececf1}
[data-sw-theme="dark"] .sw-sheet .sw-nlm-pchip input.sw-nlm-pchip-in,[data-sw-theme="dark"] .sw-nlm-pchip input.sw-nlm-pchip-in{background:transparent;border:none;box-shadow:none;color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-pchip-ext,[data-sw-theme="dark"] .sw-nlm-pchip-x{color:#9a9aa3}
[data-sw-theme="dark"] .sw-nlm-pchip-x:hover{background:rgba(239,68,68,.20);color:#fca5a5}
[data-sw-theme="dark"] .sw-nlm-kindtag.is-fixed{background:rgba(16,185,129,.16);color:#6ee7b7}
[data-sw-theme="dark"] .sw-nlm-kindtag.is-form{background:rgba(245,158,11,.16);color:#fcd34d}
[data-sw-theme="dark"] .sw-nlm-kindtag.is-fig{background:rgba(139,92,246,.16);color:#c4b5fd}
[data-sw-theme="dark"] .sw-nlm-efftag.is-high,[data-sw-theme="dark"] .sw-nlm-efftag.is-medium{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.32);color:#93c5fd}
[data-sw-theme="dark"] .sw-nlm-efftag.is-max,[data-sw-theme="dark"] .sw-nlm-efftag.is-xhigh{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.32);color:#fcd34d}
[data-sw-theme="dark"] .sw-nlm-efftag.is-off{background:#232327;border-color:#35353c;color:#a1a1aa}
[data-sw-theme="dark"] .sw-nlm-bacc-tag{background:#232327;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-nlm-promptpill.on,[data-sw-theme="dark"] .sw-nlm-fltbtn.on,[data-sw-theme="dark"] .sw-nlm-fltpill.on,
[data-sw-theme="dark"] .sw-nlm-fltchip{background:rgba(59,130,246,.18);border-color:rgba(59,130,246,.38);color:#93c5fd}
[data-sw-theme="dark"] .sw-nlm-tagcat{background:rgba(255,255,255,.06);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-nlm-tagcat:hover{background:rgba(255,255,255,.11);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-tagcat.on{background:#2563eb;border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-tagcat.on .sw-nlm-tagcat-c{color:rgba(255,255,255,.82)}
[data-sw-theme="dark"] .sw-nlm-row .sw-nlm-tag{background:rgba(255,255,255,.06);border-color:transparent;color:#9a9aa3}
[data-sw-theme="dark"] .sw-nlm-row.on .sw-nlm-tag,[data-sw-theme="dark"] .sw-nlm-row.on .sw-nlm-tag.is-inline{background:rgba(59,130,246,.18);border-color:transparent;color:#bfdbfe}
[data-sw-theme="dark"] .sw-nlm-azsec-l{color:#e4e4e7}
[data-sw-theme="dark"] .sw-nlm-azsec-c{color:#71717a}
[data-sw-theme="dark"] .sw-nlm-azsec-sel{color:#60a5fa}
[data-sw-theme="dark"] .sw-nlm-azsec-sel:hover{background:rgba(59,130,246,.16)}
[data-sw-theme="dark"] .sw-nlm-azbtn{color:#a1a1aa}
[data-sw-theme="dark"] .sw-nlm-azbtn:hover:not(.is-empty){background:#2c2c33;color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-azbtn.on{background:#2563eb;color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-azbtn.is-empty{color:#52525b;opacity:.45}
[data-sw-theme="dark"] .sw-nlm-azhud{background:rgba(37,99,235,.88);color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-tagopt:hover{background:#27272c;color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-tmgr-row{border-bottom-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-savedbar{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.30);color:#6ee7b7}
[data-sw-theme="dark"] .sw-nlm-prevdiff .bef{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.30);color:#fca5a5}
[data-sw-theme="dark"] .sw-nlm-prevdiff .aft{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.30);color:#6ee7b7}
[data-sw-theme="dark"] .sw-nlm-bdel-sec.is-danger{background:rgba(239,68,68,.10);border-color:rgba(239,68,68,.32)}
[data-sw-theme="dark"] .sw-nlm-bdel-sec.is-danger .sw-nlm-bdel-h{color:#fca5a5}
[data-sw-theme="dark"] .sw-nlm-bdel-sec.is-warn{background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.34)}
[data-sw-theme="dark"] .sw-nlm-bdel-sec.is-warn .sw-nlm-bdel-h,[data-sw-theme="dark"] .sw-nlm-bdel-sec.is-warn .sw-nlm-bdel-hint{color:#fde68a}
[data-sw-theme="dark"] .sw-nlm-bdel-hint{color:#a1a1aa}
[data-sw-theme="dark"] .sw-nlm-bdel-item{border-bottom-color:#26262b}
[data-sw-theme="dark"] .sw-nlm-bdel-id{color:#a1a1aa}
[data-sw-theme="dark"] .sw-nlm-bdel-refs{background:rgba(245,158,11,.18);border-color:rgba(245,158,11,.38);color:#fde68a}
[data-sw-theme="dark"] .sw-mep-t-model.is-def{color:#d4d4d8}
[data-sw-theme="dark"] .sw-mep-t-dot{color:#63636c}
[data-sw-theme="dark"] .sw-mep-t-eff{color:#60a5fa}
[data-sw-theme="dark"] .sw-mep-t-eff.is-mut,[data-sw-theme="dark"] .sw-mep-t-caret{color:#9a9aa3}
[data-sw-theme="dark"] .sw-mep-trigger.is-open{background:#26262b;border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-mep-row,[data-sw-theme="dark"] .sw-mep-row-k,[data-sw-theme="dark"] .sw-mep-opt,[data-sw-theme="dark"] .sw-mep-drill-t{color:#ececf1}
[data-sw-theme="dark"] .sw-mep-row-v,[data-sw-theme="dark"] .sw-mep-grph,[data-sw-theme="dark"] .sw-mep-opt-sub{color:#9a9aa3}
[data-sw-theme="dark"] .sw-mep-sub-hd{color:#9a9aa3;border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-mep-drill-hd{border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-mep-sep{background:#2a2a2f}
[data-sw-theme="dark"] .sw-mep-opt.on{background:#26262b;border-color:#3f3f46;box-shadow:inset 2px 0 0 #3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-mep-opt.is-saved-missing{background:rgba(245,158,11,.14);color:#fde68a}
[data-sw-theme="dark"] .sw-mep-opt.is-saved-missing .sw-mep-opt-sub{color:#fcd34d}
[data-sw-theme="dark"] .sw-nlm-sticky{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-lsearch,[data-sw-theme="dark"] .sw-nlm-lfilters,[data-sw-theme="dark"] .sw-nlm-fltbar,[data-sw-theme="dark"] .sw-nlm-tagcats,
[data-sw-theme="dark"] .sw-nlm-azsec-h{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-edit{background:var(--sw-modal-stage);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-nlm-canvas>.sw-block,[data-sw-theme="dark"] .sw-nlm-fltpop,[data-sw-theme="dark"] .sw-nlm-tagdrop,
[data-sw-theme="dark"] .sw-mep-pop,[data-sw-theme="dark"] .sw-mep-sub,[data-sw-theme="dark"] .sw-nlm-dispatch,[data-sw-theme="dark"] .sw-nlm-bflat,
[data-sw-theme="dark"] .sw-nlm-bacc,[data-sw-theme="dark"] .sw-nlm-previtem,[data-sw-theme="dark"] .sw-nlm-bdel-sec{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-canvas>.sw-block>.sw-block-h{border-color:#2a2a2f;background:transparent;border-bottom-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-bacc-b{border-top-color:#2a2a2f;background:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-nlm-canvas>.sw-block>.sw-block-b{background:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-nlm-row:hover{background:rgba(255,255,255,.06);color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-row.on{background:rgba(59,130,246,.16);border-color:transparent;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-nlm-batchbar,[data-sw-theme="dark"] .sw-nlm-bacc-h,[data-sw-theme="dark"] .sw-nlm-prevagg,
[data-sw-theme="dark"] .sw-nlm-bdel-list{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-nlm-q,[data-sw-theme="dark"] .sw-nlm-tagin,[data-sw-theme="dark"] .sw-nlm-title-in{background:var(--sw-modal-side);border-color:var(--sw-modal-bd);color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-promptpill:not(.on),[data-sw-theme="dark"] .sw-nlm-fltbtn:not(.on),
[data-sw-theme="dark"] .sw-mep-trigger:not(.is-borderless):not(.is-open){background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-nlm-promptpill:not(.on):hover,[data-sw-theme="dark"] .sw-nlm-fltbtn:not(.on):hover,
[data-sw-theme="dark"] .sw-mep-trigger:not(.is-borderless):hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-vseg button.on,[data-sw-theme="dark"] .sw-nlm-vseg button.active{background:#3f3f46;border-color:transparent;color:#f4f4f6;box-shadow:0 1px 2px rgba(0,0,0,.42)}
[data-sw-theme="dark"] .sw-nlm-list{scrollbar-color:rgba(255,255,255,.14) transparent}
[data-sw-theme="dark"] .sw-nlm-list::-webkit-scrollbar-thumb{background:rgba(255,255,255,.14)}
[data-sw-theme="dark"] .sw-nlm-list::-webkit-scrollbar-thumb:hover{background:rgba(255,255,255,.26)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-nlm-left{background:var(--sw-split-side);border-color:var(--sw-hairline);box-shadow:var(--sw-split-shadow)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-nlm-edit{background:transparent;border:none}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-nlm-azsec-h{background:var(--sw-split-side);border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-nlm-lsearch,[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-nlm-lfilters,
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-nlm-tagcats,[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-nlm-fltbar,
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-nlm-canvas{background:transparent}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-nlm-title-btn{color:#f4f4f6}
[data-sw-theme="dark"] .sw-nlm-vseg button:hover:not(.on):not(.active):not(:disabled),[data-sw-theme="dark"] .sw-nlm-vseg button:hover:not(.on){color:#f4f4f6;background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-nlm-qclr:hover{background:rgba(255,255,255,.10);color:#ececf1}
[data-sw-theme="dark"] .sw-nlm-grp-cnt{border:1px solid #35353c;background:var(--sw-pill-neutral-bg);border-color:transparent;color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-nlm-efftag.is-low,[data-sw-theme="dark"] .sw-nlm-efftag.is-none,[data-sw-theme="dark"] .sw-nlm-efftag.is-minimal,
[data-sw-theme="dark"] .sw-nlm-modeltag,[data-sw-theme="dark"] .sw-nlm-tag,[data-sw-theme="dark"] .sw-nlm-lockbadge,[data-sw-theme="dark"] .sw-nlm-catpill,
[data-sw-theme="dark"] .sw-nlm-prevagg-chip,[data-sw-theme="dark"] .sw-nlm-belong,[data-sw-theme="dark"] .sw-nlm-tag.is-inline,
[data-sw-theme="dark"] .sw-nlm-efftag{background:var(--sw-pill-neutral-bg);border-color:transparent;color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-nlm-skilltag{background:var(--sw-pill-blue-bg);border-color:transparent;color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-nlm-scripttag{background:var(--sw-pill-green-bg);border-color:transparent;color:var(--sw-pill-green-fg)}
[data-sw-theme="dark"] .sw-nlm-dirtypill{background:var(--sw-pill-amber-bg);border-color:transparent;color:var(--sw-pill-amber-fg)}
[data-sw-theme="dark"] .sw-nlm-infoblock>.sw-nlm-infobody .sw-nlm-infk{color:#a1a1aa}
[data-sw-theme="dark"] .sw-nlm-infoblock>.sw-nlm-infobody .sw-nlm-infobody-rest,[data-sw-theme="dark"] .sw-nlm-infoblock>.sw-nlm-infobody .sw-nlm-infrow+.sw-nlm-infrow{border-top:none}
[data-sw-theme="dark"] .sw-nlm-tag.is-edit,[data-sw-theme="dark"] .sw-dep-chip.sw-nlm-skchip{background:var(--sw-pill-blue-bg);border-color:transparent;color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-nlm-tag.is-edit .sw-nlm-tagx{color:var(--sw-pill-blue-fg);opacity:.82}
[data-sw-theme="dark"] .sw-nlm-tag.is-edit .sw-nlm-tagx:hover{background:rgba(239,68,68,.20);color:#fca5a5;opacity:1}
[data-sw-theme="dark"] .sw-nlm-addbtn,[data-sw-theme="dark"] .sw-mini.sw-nlm-addbtn{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-nlm-addbtn:hover:not(:disabled),[data-sw-theme="dark"] .sw-mini.sw-nlm-addbtn:hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-nlm-addbtn.on,[data-sw-theme="dark"] .sw-mini.sw-nlm-addbtn.on{background:var(--sw-pill-blue-bg);border-color:transparent;color:var(--sw-pill-blue-fg)}
/* 场景编辑 */
[data-sw-theme="dark"] .sw-scn{background:#353538;border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-scn:hover{background:#3d3d41;border-color:#52525a;color:#ffffff}
[data-sw-theme="dark"] .sw-scn.on{background:#26262b;border-color:#3f3f46;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-scned-left,[data-sw-theme="dark"] .sw-scned-tree{background:var(--sw-pane-side);border-color:var(--sw-line)}
[data-sw-theme="dark"] .sw-scned-sticky-t,[data-sw-theme="dark"] .sw-scned-row.lv-sub{color:#ececf1}
[data-sw-theme="dark"] .sw-scned-more-item:hover,[data-sw-theme="dark"] .sw-scned-depitem:hover{background:#222227;color:#ffffff}
[data-sw-theme="dark"] .sw-scned-depitem.on{background:#26262b;border-color:#3f3f46;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-scned-row.is-task{color:#d4d4d8}
[data-sw-theme="dark"] .sw-scned-num{color:#94a3b8}
[data-sw-theme="dark"] .sw-scned-num.lv-0{color:inherit}
[data-sw-theme="dark"] .sw-scned-row.on .sw-scned-rt{color:#f4f4f6}
[data-sw-theme="dark"] .sw-scned-row.on .sw-scned-num{color:#93c5fd}
[data-sw-theme="dark"] .sw-scned-row.on .sw-scned-num.lv-0{color:inherit}
[data-sw-theme="dark"] .sw-scned-banners,[data-sw-theme="dark"] .sw-scned-sticky{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-scned-ltop,[data-sw-theme="dark"] .sw-scned-side{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-scned-main{background:var(--sw-modal-stage);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-scned-canvas>.sw-block{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-scned-canvas>.sw-block>.sw-block-h{border-color:#2a2a2f;background:transparent;border-bottom-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-scned-canvas>.sw-block>.sw-block-b{background:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-scned-row.is-mod.lv-0{border-color:#2a2a2f;background:rgba(255,255,255,.045);color:#f4f4f6}
[data-sw-theme="dark"] .sw-scned-row:hover,[data-sw-theme="dark"] .sw-scned-row.is-mod.lv-0:hover{background:rgba(255,255,255,.06);color:#ffffff}
[data-sw-theme="dark"] .sw-scned-row.on,[data-sw-theme="dark"] .sw-scned-row.is-mod.lv-0.on{background:rgba(59,130,246,.16);border-color:transparent;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-scned-depitem,[data-sw-theme="dark"] .sw-scned-keypill,[data-sw-theme="dark"] .sw-scned-depempty,
[data-sw-theme="dark"] .sw-scned-picklist{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-scned-deppick{background:transparent;border-top-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-scned-q{background:var(--sw-modal-side);border-color:var(--sw-modal-bd);color:#ececf1}
[data-sw-theme="dark"] .sw-scned-kind.is-pre{background:rgba(59,130,246,.18);border-color:transparent;color:#93c5fd}
[data-sw-theme="dark"] .sw-scned-kind.is-deliv{background:rgba(16,185,129,.18);border-color:transparent;color:#6ee7b7}
[data-sw-theme="dark"] .sw-scned-row .sw-scned-opt{background:transparent;border-color:transparent;color:#9a9aa3}
[data-sw-theme="dark"] .sw-scned-namepill{background:rgba(59,130,246,.16);border-color:transparent;color:#93c5fd}
[data-sw-theme="dark"] .sw-scned-dirty{background:rgba(245,158,11,.16);border-color:transparent;color:#fcd34d}
[data-sw-theme="dark"] .sw-scned-dep.miss,[data-sw-theme="dark"] .sw-scned-missbadge{background:rgba(239,68,68,.16);border-color:transparent;color:#fca5a5}
[data-sw-theme="dark"] .sw-scned-kids{border-left-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-scned-subrow:hover{background:rgba(255,255,255,.06);border-color:transparent}
[data-sw-theme="dark"] .sw-scned-subidx,[data-sw-theme="dark"] .sw-scned-subarr,[data-sw-theme="dark"] .sw-scned-crumb{color:#9a9aa3}
[data-sw-theme="dark"] .sw-scned-crumb:hover{background:rgba(59,130,246,.16);color:#93c5fd}
[data-sw-theme="dark"] .sw-scned-grid2 .sw-field label{color:#b4b4bd}
[data-sw-theme="dark"] .sw-scned-more-btn.on,[data-sw-theme="dark"] .sw-scned-more-btn.on:hover{background:rgba(59,130,246,.20);border-color:rgba(96,165,250,.45);color:#bfdbfe}
[data-sw-theme="dark"] .sw-scned-more-item{color:#e4e4e7}
[data-sw-theme="dark"] .sw-scned-more-item:hover:not(:disabled){background:rgba(255,255,255,.07);color:#ffffff}
[data-sw-theme="dark"] .sw-scned-more-item:disabled{color:#63636c}
[data-sw-theme="dark"] .sw-scned-more-item.danger{color:#f87171}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-scned-fmtsel{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-scned-fmtsel:hover:not(:disabled){background:rgba(255,255,255,.12);color:#ffffff}
[data-sw-theme="dark"] .sw-scned-more-item.danger:hover:not(:disabled){border-color:rgba(248,113,113,.48);background:rgba(239,68,68,.16);color:#fca5a5}
[data-sw-theme="dark"] .sw-scned-more-item.danger:disabled{color:#7f4242}
[data-sw-theme="dark"] .sw-scned-depitem-m{background:rgba(255,255,255,.07);color:#a1a1aa}
[data-sw-theme="dark"] .sw-scned-depitem.on .sw-scned-depitem-m{background:rgba(59,130,246,.22);color:#bfdbfe}
[data-sw-theme="dark"] .sw-scned-optrow{border-top-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-scned-optchk{color:#d4d4d8}
[data-sw-theme="dark"] .sw-scned-draggrip{color:#71717a}
[data-sw-theme="dark"] .sw-scned-draggrip:hover{color:#d4d4d8}
[data-sw-theme="dark"] .sw-scned-row.is-drop-before::before,[data-sw-theme="dark"] .sw-scned-row.is-drop-after::after{background:#60a5fa}
[data-sw-theme="dark"] .sw-scned-row.is-drop-inside{background:rgba(59,130,246,.18) !important;box-shadow:inset 0 0 0 1.5px #60a5fa !important}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-scned-left{background:var(--sw-split-side);border-color:var(--sw-hairline);box-shadow:var(--sw-split-shadow)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-scned-main{background:transparent;border:none}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-scned-ltop,[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-scned-tree,
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-scned-canvas,[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-scned-banners{background:transparent}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-scned-sticky-t{color:#f4f4f6}
/* 依赖配置与节点同步 */
[data-sw-theme="dark"] .sw-rebind-opt{background:#353538;border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-rebind-opt:hover{background:#3d3d41;border-color:#52525a;color:#ffffff}
[data-sw-theme="dark"] .sw-rebind-opt.on{background:#26262b;border-color:#3f3f46;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-depsbar{background:rgba(59,130,246,.10);border-color:rgba(59,130,246,.28);color:#bfdbfe}
[data-sw-theme="dark"] .sw-depsbar-main{color:#e4e4e7}
[data-sw-theme="dark"] .sw-depsbar-btn{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-depsbar-btn:hover{background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-runbar.is-blocked{background:rgba(239,68,68,.14);border-color:rgba(248,113,113,.38);color:#fecaca}
[data-sw-theme="dark"] .sw-runbar.is-blocked .sw-runbar-ico{color:#f87171}
[data-sw-theme="dark"] .sw-runbar.is-stale{background:rgba(245,158,11,.14);border-color:rgba(251,191,36,.38);color:#fde68a}
[data-sw-theme="dark"] .sw-runbar.is-stale .sw-runbar-ico{color:#fbbf24}
[data-sw-theme="dark"] .sw-runbar.is-form{background:rgba(59,130,246,.14);border-color:rgba(96,165,250,.36);color:#bfdbfe}
[data-sw-theme="dark"] .sw-runbar.is-form .sw-runbar-ico{color:#60a5fa}
[data-sw-theme="dark"] .sw-runbar-main{color:#f4f4f6}
[data-sw-theme="dark"] .sw-runbar-btn{background:#232327;border-color:#3f3f46;color:#e4e4e7}
[data-sw-theme="dark"] .sw-runbar-btn:hover{background:#2e2e34;border-color:#52525b;color:#ffffff}
[data-sw-theme="dark"] .sw-runbar.is-blocked .sw-runbar-pri{background:#dc2626;border-color:#ef4444;color:#ffffff}
[data-sw-theme="dark"] .sw-runbar.is-blocked .sw-runbar-pri:hover:not(:disabled){background:#ef4444;border-color:#f87171;color:#ffffff}
[data-sw-theme="dark"] .sw-runbar.is-stale .sw-runbar-pri{background:#f59e0b;border-color:#fbbf24;color:#18181b}
[data-sw-theme="dark"] .sw-runbar.is-stale .sw-runbar-pri:hover:not(:disabled){background:#fbbf24;border-color:#fcd34d;color:#18181b}
[data-sw-theme="dark"] .sw-runbar.is-form .sw-runbar-pri{background:#2563eb;border-color:#3b82f6;color:#ffffff}
[data-sw-theme="dark"] .sw-runbar.is-form .sw-runbar-pri:hover:not(:disabled){background:#3b82f6;border-color:#60a5fa;color:#ffffff}
[data-sw-theme="dark"] .sw-runbar-x:hover{background:rgba(255,255,255,.10);color:#ffffff}
[data-sw-theme="dark"] .sw-prereq-title{color:#ececf1}
[data-sw-theme="dark"] .sw-prereq-preview{color:#a1a1aa}
[data-sw-theme="dark"] .sw-prereq-pick{background:#1b1b1e;border-color:#2a2a2f;color:#d4d4d8}
[data-sw-theme="dark"] .sw-prereq-pick:hover:not(:disabled){background:#222227;border-color:#3f3f46}
[data-sw-theme="dark"] .sw-prereq-pick.on{background:#26262b;border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-prereq-pick-cnt{color:#a1a1aa}
[data-sw-theme="dark"] .sw-prereq-pick.on .sw-prereq-pick-cnt{color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-infpill{background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.36);color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-infpill.is-missing{background:rgba(220,38,38,.18);border-color:rgba(248,113,113,.38);color:#fca5a5}
[data-sw-theme="dark"] .sw-pdeps-dirtypill{background:rgba(245,158,11,.18);border-color:rgba(245,158,11,.38);color:#fcd34d}
[data-sw-theme="dark"] .sw-pdeps-kids{border-left-color:#2c2c34}
[data-sw-theme="dark"] .sw-pdeps-fbtn{background:#212125;border-color:#35353c;color:#c4c4cc}
[data-sw-theme="dark"] .sw-pdeps-fbtn:hover{background:#2a2a31;border-color:#4b4b57;color:#f4f4f6}
[data-sw-theme="dark"] .sw-pdeps-fbtn.on{background:rgba(59,130,246,.2);border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-searchclr{color:#9a9aa3}
[data-sw-theme="dark"] .sw-pdeps-searchclr:hover{background:#2c2c31;color:#fff}
[data-sw-theme="dark"] .sw-pdeps-row.is-mod.lv-0{background:#212126;color:#f4f4f6}
[data-sw-theme="dark"] .sw-pdeps-row.is-mod.lv-sub{color:#e4e4e7}
[data-sw-theme="dark"] .sw-pdeps-row.is-task{color:#d4d4d8}
[data-sw-theme="dark"] .sw-pdeps-row.is-mod.lv-0:hover{background:#2a2a32}
[data-sw-theme="dark"] .sw-pdeps-row.on,[data-sw-theme="dark"] .sw-pdeps-row.is-mod.lv-0.on{background:rgba(59,130,246,.18);box-shadow:inset 2.5px 0 0 #60a5fa;color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-row.on .sw-pdeps-rt,[data-sw-theme="dark"] .sw-pdeps-row.on .sw-pdeps-num{color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-caret{color:#9a9aa3}
[data-sw-theme="dark"] .sw-pdeps-caret:hover{background:rgba(59,130,246,.2);color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-bullet{background:#52525b}
[data-sw-theme="dark"] .sw-pdeps-num,[data-sw-theme="dark"] .sw-pdeps-cnt,[data-sw-theme="dark"] .sw-pdeps-candnum{color:#9a9aa3}
[data-sw-theme="dark"] .sw-pdeps-depbadge.has{background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.36);color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-depbadge.none{background:#23232a;border-color:#353540;color:#9a9aa3}
[data-sw-theme="dark"] .sw-pdeps-depbadge.is-miss{background:rgba(220,38,38,.18);border-color:rgba(248,113,113,.38);color:#fca5a5}
[data-sw-theme="dark"] .sw-pdeps-sticky-t,[data-sw-theme="dark"] .sw-pdeps-waves-sum{color:#f4f4f6}
[data-sw-theme="dark"] .sw-pdeps-sticky-num{color:#60a5fa}
[data-sw-theme="dark"] .sw-pdeps-modtag{background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.36);color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-card-cnt{color:#b4b4bd}
[data-sw-theme="dark"] .sw-pdeps-wavecard.is-cycle{border-color:rgba(248,113,113,.45)}
[data-sw-theme="dark"] .sw-pdeps-wavecard.is-cycle .sw-pdeps-wavecard-h{background:rgba(220,38,38,.14);border-bottom-color:rgba(248,113,113,.32)}
[data-sw-theme="dark"] .sw-pdeps-wavecard.is-cycle .sw-pdeps-wavesub{color:#fca5a5}
[data-sw-theme="dark"] .sw-pdeps-pill{background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.36);color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-pill.is-missing{background:rgba(220,38,38,.18);border-color:rgba(248,113,113,.38);color:#fca5a5}
[data-sw-theme="dark"] .sw-pdeps-pill.is-down{background:#23232a;border-color:#353540;color:#e4e4e7}
[data-sw-theme="dark"] .sw-pdeps-pill.is-down:hover{background:rgba(59,130,246,.18);border-color:#60a5fa;color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-onlychk{color:#d4d4d8}
[data-sw-theme="dark"] .sw-pdeps-candrow,[data-sw-theme="dark"] .sw-pdeps-batchinfo{color:#e4e4e7}
[data-sw-theme="dark"] .sw-pdeps-candrow:hover,[data-sw-theme="dark"] .sw-pdeps-batchrow:hover{background:#212127}
[data-sw-theme="dark"] .sw-pdeps-candrow.is-checked{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-candrow.is-cycle{background:#18181c;color:#8e8e98}
[data-sw-theme="dark"] .sw-pdeps-candmod,[data-sw-theme="dark"] .sw-pdeps-wavenode-dep{background:#24242b;color:#a1a1aa}
[data-sw-theme="dark"] .sw-pdeps-cycletag{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.36);color:#fcd34d}
[data-sw-theme="dark"] .sw-pdeps-batchstat{background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.36);color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-wavenode{background:#212126;border-color:#32323c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-pdeps-wavenode:hover{background:rgba(59,130,246,.18);border-color:#60a5fa;color:#93c5fd}
[data-sw-theme="dark"] .sw-pdeps-wavenode.is-dirty{background:rgba(245,158,11,.14);border-color:rgba(245,158,11,.38)}
[data-sw-theme="dark"] .sw-pdeps-foot-stat.is-dirty{color:#fcd34d}
[data-sw-theme="dark"] .sw-pdeps-foot-err{color:#f87171}
[data-sw-theme="dark"] .sw-pdeps-kindbadge.is-form{background:rgba(16,185,129,.16);border-color:rgba(52,211,153,.36);color:#6ee7b7}
[data-sw-theme="dark"] .sw-pdeps-kindbadge.is-fixed{background:rgba(139,92,246,.16);border-color:rgba(167,139,250,.36);color:#c4b5fd}
[data-sw-theme="dark"] .sw-pdeps-kindbadge.is-script{background:rgba(245,158,11,.16);border-color:rgba(251,191,36,.36);color:#fcd34d}
[data-sw-theme="dark"] .sw-pncfg-titlein{background:#252527;border-color:#3f3f46;color:#f4f4f6}
[data-sw-theme="dark"] .sw-pncfg-titlein:focus{border-color:#60a5fa}
[data-sw-theme="dark"] .sw-pncfg-formpill{background:#353538;border-color:#45454b;color:#d4d4d8}
[data-sw-theme="dark"] .sw-pncfg-formgrp{background:#252527;border-color:#3b3b40}
[data-sw-theme="dark"] .sw-pncfg-formgrp-h{color:#ececf1}
[data-sw-theme="dark"] .sw-pncfg-fieldchip{background:#2d2d2f;border-color:#424248;color:#e4e4e7}
[data-sw-theme="dark"] .sw-pncfg-fieldchip.is-req{background:rgba(59,130,246,.18);border-color:rgba(96,165,250,.38);color:#bfdbfe}
[data-sw-theme="dark"] .sw-pncfg-fieldreq{color:#f87171}
[data-sw-theme="dark"] .sw-pncfg-fieldtype{color:#a1a1aa}
[data-sw-theme="dark"] .sw-pdeps-banners,[data-sw-theme="dark"] .sw-pdeps-sticky,[data-sw-theme="dark"] .sw-pdeps-waves-hd{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-pdeps-ltop,[data-sw-theme="dark"] .sw-pdeps-left,[data-sw-theme="dark"] .sw-pdeps-tree{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-pdeps-main,[data-sw-theme="dark"] .sw-pdeps-sync,[data-sw-theme="dark"] .sw-pdeps-waves{background:var(--sw-modal-stage);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-prereq-box,[data-sw-theme="dark"] .sw-prereq-note{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-pdeps-card,[data-sw-theme="dark"] .sw-pdeps-wavecard,[data-sw-theme="dark"] .sw-pncfg-canvas>.sw-block{box-shadow:none;background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-pdeps-card-h,[data-sw-theme="dark"] .sw-pdeps-wavecard-h,[data-sw-theme="dark"] .sw-pncfg-canvas>.sw-block>.sw-block-h{background:transparent;border-bottom-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-pncfg-canvas>.sw-block>.sw-block-b{background:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-pdeps-row:hover{background:rgba(255,255,255,.06);color:#ffffff}
[data-sw-theme="dark"] .sw-pdeps-candlist,[data-sw-theme="dark"] .sw-pdeps-batchlist{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-pdeps-fbtn:not(.on){background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-pdeps-fbtn:not(.on):hover{background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-pdeps-extbadge{background:var(--sw-pill-blue-bg);color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-pdeps-extbadge.is-ready{background:var(--sw-pill-green-bg);color:var(--sw-pill-green-fg)}
[data-sw-theme="dark"] .sw-pdeps-extbadge.is-warn{background:var(--sw-pill-amber-bg);color:var(--sw-pill-amber-fg)}
[data-sw-theme="dark"] .sw-pdeps-extbadge.is-missing{background:var(--sw-pill-red-bg);color:var(--sw-pill-red-fg)}
[data-sw-theme="dark"] .sw-pdeps-extbadge.is-draft{background:var(--sw-pill-blue-bg);color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-pdeps-ext-pill{background:var(--sw-pill-neutral-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-pdeps-ext-pill.is-green{background:var(--sw-pill-green-bg);border-color:transparent;color:var(--sw-pill-green-fg)}
[data-sw-theme="dark"] .sw-pdeps-ext-pill.is-amber{background:var(--sw-pill-amber-bg);border-color:transparent;color:var(--sw-pill-amber-fg)}
[data-sw-theme="dark"] .sw-pdeps-ext-pill.is-red{background:var(--sw-pill-red-bg);border-color:transparent;color:var(--sw-pill-red-fg)}
[data-sw-theme="dark"] .sw-pdeps-ext-pill.is-blue{background:var(--sw-pill-blue-bg);border-color:transparent;color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-pdeps-ext-st{background:var(--sw-pill-neutral-bg);color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-pdeps-ext-st.is-green{background:var(--sw-pill-green-bg);color:var(--sw-pill-green-fg)}
[data-sw-theme="dark"] .sw-pdeps-ext-st.is-amber{background:var(--sw-pill-amber-bg);color:var(--sw-pill-amber-fg)}
[data-sw-theme="dark"] .sw-pdeps-ext-st.is-red{background:var(--sw-pill-red-bg);color:var(--sw-pill-red-fg)}
[data-sw-theme="dark"] .sw-pdeps-ext-st.is-blue{background:var(--sw-pill-blue-bg);color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-pdeps-ext-kind{background:var(--sw-pill-purple-bg);color:var(--sw-pill-purple-fg)}
[data-sw-theme="dark"] .sw-pdeps-ext-prod{background:var(--sw-pill-neutral-bg);color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-pdeps-ext-picker{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-pdeps-ext-projlist,[data-sw-theme="dark"] .sw-pdeps-ext-srcbar{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-pdeps-ext-projrow{color:#ececf1}
[data-sw-theme="dark"] .sw-pdeps-ext-projrow:hover{background:rgba(59,130,246,.16);border-color:rgba(96,165,250,.36)}
[data-sw-theme="dark"] .sw-pdeps-ext-projscn{background:var(--sw-pill-neutral-bg);color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-pdeps-ext-projmeta{color:#a1a1aa}
[data-sw-theme="dark"] .sw-pdeps-ext-srcname{color:#f4f4f6}
[data-sw-theme="dark"] .sw-pdeps-ext-errbox{background:var(--sw-pill-red-bg);color:var(--sw-pill-red-fg)}
[data-sw-theme="dark"] .sw-pdeps-ext-limithint{background:var(--sw-pill-amber-bg);color:var(--sw-pill-amber-fg)}
[data-sw-theme="dark"] .sw-pdeps-wavenode-ext{background:var(--sw-pill-blue-bg);color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-pdeps-wavenode-ext.is-ready{background:var(--sw-pill-green-bg);color:var(--sw-pill-green-fg)}
[data-sw-theme="dark"] .sw-pdeps-wavenode-ext.is-warn{background:var(--sw-pill-amber-bg);color:var(--sw-pill-amber-fg)}
[data-sw-theme="dark"] .sw-pdeps-wavenode-ext.is-missing{background:var(--sw-pill-red-bg);color:var(--sw-pill-red-fg)}
[data-sw-theme="dark"] .sw-pdeps-wavenode-ext.is-draft{background:var(--sw-pill-blue-bg);color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-pncfg-extpill{background:var(--sw-pill-neutral-bg);border-color:transparent;color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-pncfg-extpill.is-ready{background:var(--sw-pill-green-bg);border-color:transparent;color:var(--sw-pill-green-fg)}
[data-sw-theme="dark"] .sw-pncfg-extpill.is-warn{background:var(--sw-pill-amber-bg);border-color:transparent;color:var(--sw-pill-amber-fg)}
[data-sw-theme="dark"] .sw-pncfg-extpill.is-missing{background:var(--sw-pill-red-bg);border-color:transparent;color:var(--sw-pill-red-fg)}
[data-sw-theme="dark"] .sw-pncfg-extpill.is-draft{background:var(--sw-pill-blue-bg);border-color:transparent;color:var(--sw-pill-blue-fg)}
/* 表单设计器 */
[data-sw-theme="dark"] .sw-fdm-preset-bar{background:#16161a;border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-fdm-op:hover:not(:disabled){background:#27272c;border-color:#3f3f46;color:#ffffff}
[data-sw-theme="dark"] .sw-fdm-op.danger:hover:not(:disabled){background:rgba(220,38,38,.22);border-color:rgba(248,113,113,.48);color:#fecaca}
[data-sw-theme="dark"] .sw-fdm-grph,[data-sw-theme="dark"] .sw-fdm-plab{color:#ececf1}
[data-sw-theme="dark"] .sw-ftpl-institle,[data-sw-theme="dark"] .sw-ftpl-blbl,[data-sw-theme="dark"] .sw-ftpl-ailbl,[data-sw-theme="dark"] .sw-ftpl-aisummary,
[data-sw-theme="dark"] .sw-ftpl-empty-sub,[data-sw-theme="dark"] .sw-ftpl-prev-aiguide{color:#a1a1aa}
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
[data-sw-theme="dark"] .sw-ftpl-prev-doc{background:#16161a;border-color:#2c2c34;color:#e4e4e7}
[data-sw-theme="dark"] .sw-ftpl-blk:hover{border-color:#2e2e38;background:#1c1c22}
[data-sw-theme="dark"] .sw-ftpl-blk.active{border-color:#3b82f6;background:#19191f}
[data-sw-theme="dark"] .sw-ftpl-bbar{border-bottom-color:#2a2a33}
[data-sw-theme="dark"] .sw-ftpl-hd-view,[data-sw-theme="dark"] .sw-ftpl-hd-in,[data-sw-theme="dark"] .sw-ftpl-p-view,[data-sw-theme="dark"] .sw-ftpl-empty-t,
[data-sw-theme="dark"] .sw-ftpl-aititle,[data-sw-theme="dark"] .sw-ftpl-prev-hd{color:#f4f4f6}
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
[data-sw-theme="dark"] .sw-ftpl-tbl td{border-color:#32323c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-ftpl-tbl th{border-color:#32323c;background:#23232a;color:#f4f4f6}
[data-sw-theme="dark"] .sw-ftpl-tbl th:hover,[data-sw-theme="dark"] .sw-ftpl-tbl td:hover{background:#202028}
[data-sw-theme="dark"] .sw-ftpl-tbl th.is-editing,[data-sw-theme="dark"] .sw-ftpl-tbl td.is-editing{background:rgba(37,99,235,.18);outline-color:#60a5fa}
[data-sw-theme="dark"] .sw-ftpl-cell-ta{color:#f4f4f6}
[data-sw-theme="dark"] .sw-ftpl-card-body:hover{background:#1e1e25}
[data-sw-theme="dark"] .sw-ftpl-card-empty{color:#a1a1aa}
[data-sw-theme="dark"] .sw-ftpl-card-fade{background:linear-gradient(to bottom,rgba(24,24,29,0),#18181d)}
[data-sw-theme="dark"] .sw-ftpl-dirtystat{background:#26262e;color:#a1a1aa}
[data-sw-theme="dark"] .sw-ftpl-dirtystat.is-dirty{background:rgba(59,130,246,.22);color:#93c5fd}
[data-sw-theme="dark"] .sw-ftpl-msub{background:#1f1f25;border-bottom-color:#2c2c34}
[data-sw-theme="dark"] .sw-ftpl-okbar{background:rgba(22,163,74,.16);border-color:rgba(74,222,128,.36);color:#86efac}
[data-sw-theme="dark"] .sw-ftpl-paper{background:#ffffff;border-color:#32323c;color:#111827;box-shadow:0 10px 32px rgba(0,0,0,.45)}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-hd-view,[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-hd-in,
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-p-view,[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-prev-hd,
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-prev-p,[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-aititle{color:#111827}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-blk:hover{background:#f4f4f5;border-color:#d4d4d8}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-blk.active{background:#ffffff;border-color:#2563eb}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-p-ta,[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-raw-ta,[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-aita,
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-cell-ta{background:#ffffff;color:#111827;border-color:#d4d4d8}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-tbl{background:#ffffff}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-tbl th{background:var(--sw-ftpl-th-bg,#f4f4f5);color:#111827;border-color:#d4d4d8}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-tbl td{color:#18181b;border-color:#d4d4d8}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-bact{background:#ffffff;color:#18181b;border-color:#d4d4d8}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-empty{background:#f4f4f5;border-color:#d4d4d8}
[data-sw-theme="dark"] .sw-ftpl-paper .sw-ftpl-empty-t{color:#18181b}
[data-sw-theme="dark"] .sw-fdm-left{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-fdm-mid{background:var(--sw-modal-stage);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-ftpl-stage{background:var(--sw-paper-stage,#222224);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-fdm-right{background:var(--sw-modal-bg);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-fdm-canvas,[data-sw-theme="dark"] .sw-fdm-card,[data-sw-theme="dark"] .sw-fdm-colcard,[data-sw-theme="dark"] .sw-ftpl-card{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-ftpl-popmenu{box-shadow:0 14px 38px rgba(0,0,0,.55);background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-ftpl-popmenu .sw-input{background:var(--sw-modal-side,#252527);border-color:var(--sw-modal-bd,#3c3c40);color:#ececf1;color-scheme:dark}
[data-sw-theme="dark"] .sw-ftpl-popmenu .sw-input::placeholder{color:#71717a}
[data-sw-theme="dark"] .sw-ftpl-popmenu .sw-input:focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.18)}
[data-sw-theme="dark"] .sw-ftpl-fbchk{color:#d4d4d8}
[data-sw-theme="dark"] .sw-ftpl-popmenu .sw-ftpl-institle{color:#b4b4bd}
[data-sw-theme="dark"] .sw-ftpl-varval.is-empty{color:#fcd34d}
[data-sw-theme="dark"] .sw-ftpl-card-h{background:transparent;border-bottom-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-fdm-pbox,[data-sw-theme="dark"] .sw-fdm-rtabs,[data-sw-theme="dark"] .sw-fdm-more,[data-sw-theme="dark"] .sw-fdm-more-h{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-fdm-palbtn{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-fdm-palbtn:hover{background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-fdm-ppill{background:rgba(255,255,255,.06);border-color:var(--sw-modal-bd);color:var(--sw-ink2)}
[data-sw-theme="dark"] .sw-fdm-ppill.on{background:rgba(59,130,246,.20);border-color:rgba(96,165,250,.42);color:#93c5fd}
[data-sw-theme="dark"] .sw-fdm-ptbl{background:var(--sw-modal-side);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-fdm-ptbl th{background:rgba(255,255,255,.05);border-bottom-color:var(--sw-hairline);color:var(--sw-ink2)}
[data-sw-theme="dark"] .sw-fdm-ptbl td{border-bottom-color:var(--sw-hairline);color:var(--sw-mut)}
[data-sw-theme="dark"] .sw-fdm-ptbl-add{background:rgba(255,255,255,.04);color:#60a5fa}
/* 合稿格式管理 */
[data-sw-theme="dark"] .sw-fmt-radio,[data-sw-theme="dark"] .sw-fmt-presetbtn,[data-sw-theme="dark"] .sw-fmt-boldbtn{background:#1b1b1e;border-color:#2a2a2f;color:#ececf1}
[data-sw-theme="dark"] .sw-fmt-dragh::before{background:#2a2a2f}
[data-sw-theme="dark"] .sw-fmt-hexp:hover,[data-sw-theme="dark"] .sw-fmt-presetbtn:hover{background:#222227;color:#ffffff}
[data-sw-theme="dark"] .sw-fmt-radio.on,[data-sw-theme="dark"] .sw-fmt-presetbtn.on,[data-sw-theme="dark"] .sw-fmt-boldbtn.on{background:#26262b;border-color:#3f3f46;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-fmt-row.on .sw-fmt-rt{color:#f4f4f6}
[data-sw-theme="dark"] .sw-fmt-row-sub{color:#9a9aa3}
[data-sw-theme="dark"] .sw-fmt-row-acts{border-top-color:#35353c}
[data-sw-theme="dark"] .sw-fmt-msgbar.is-ok{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.30);color:#6ee7b7}
[data-sw-theme="dark"] .sw-fmt-msgbar.is-err{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.30);color:#fca5a5}
[data-sw-theme="dark"] .sw-fmt-msgbar.is-info{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.34);color:#93c5fd}
[data-sw-theme="dark"] .sw-fmt-card-t,[data-sw-theme="dark"] .sw-fmt-hlv{color:#ececf1}
[data-sw-theme="dark"] .sw-fmt-toc-field,[data-sw-theme="dark"] .sw-fmt-subbox-h{color:#9a9aa3}
[data-sw-theme="dark"] .sw-fmt-ovr-tag{background:rgba(59,130,246,.16);color:#93c5fd}
[data-sw-theme="dark"] .sw-fmt-projcard{background:#1d2432;border-color:#2f4468;color:#e2e8f0}
[data-sw-theme="dark"] .sw-fmt-projcard-t{color:#93c5fd}
[data-sw-theme="dark"] .sw-fmt-projcard-name{color:#f4f4f6}
[data-sw-theme="dark"] .sw-fmt-projcard-base{color:#d4d4d8}
[data-sw-theme="dark"] .sw-fmt-projcard-sub{color:#a1a1aa}
[data-sw-theme="dark"] .sw-fmt-proj-sec{color:#a1a1aa;border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-fmt-proj-sec-cnt{color:#71717a}
[data-sw-theme="dark"] .sw-fmt-projcard-acts{border-top-color:#35353c}
[data-sw-theme="dark"] .sw-fmt-prev-hd,[data-sw-theme="dark"] .sw-fmt-anchors{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-fmt-left-top{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-fmt-left{border-color:var(--sw-hairline);color:#ececf1;background:var(--sw-modal-side);border-right-color:var(--sw-hairline) !important}
[data-sw-theme="dark"] .sw-fmt-main{background:var(--sw-modal-stage);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-fmt-mid{background:var(--sw-modal-stage) !important}
[data-sw-theme="dark"] .sw-fmt-card,[data-sw-theme="dark"] .sw-fmt-card.is-inherited,[data-sw-theme="dark"] .sw-fmt-creator,
[data-sw-theme="dark"] .sw-fmt-toc-item{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-fmt-row:hover{background:rgba(255,255,255,.06);color:#ffffff}
[data-sw-theme="dark"] .sw-fmt-row.on{background:rgba(59,130,246,.16);border-color:transparent;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-fmt-rulerow,[data-sw-theme="dark"] .sw-fmt-creator-h,[data-sw-theme="dark"] .sw-fmt-drop,[data-sw-theme="dark"] .sw-fmt-docxsum,
[data-sw-theme="dark"] .sw-fmt-hdet,[data-sw-theme="dark"] .sw-fmt-subbox{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-fmt-docxres{background:transparent;border-top-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-fmt-subtoggle{background:rgba(255,255,255,.05);color:#93c5fd}
[data-sw-theme="dark"] .sw-fmt-subtoggle:hover{background:rgba(59,130,246,.16);color:#bfdbfe}
[data-sw-theme="dark"] .sw-fmt-subtoggle.is-open,[data-sw-theme="dark"] .sw-fmt-subtoggle[aria-expanded="true"]{background:rgba(59,130,246,.20);color:#93c5fd}
[data-sw-theme="dark"] .sw-fmt-body input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):hover:not(:disabled){border-color:#52525a}
[data-sw-theme="dark"] .sw-fmt-radio:not(.on),[data-sw-theme="dark"] .sw-fmt-presetbtn:not(.on),[data-sw-theme="dark"] .sw-fmt-boldbtn:not(.on){background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-fmt-radio:not(.on):hover,[data-sw-theme="dark"] .sw-fmt-presetbtn:not(.on):hover,
[data-sw-theme="dark"] .sw-fmt-boldbtn:not(.on):hover{background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-fmt-mobtabs{background:var(--sw-pane-main);border-bottom-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-fmt-body select,[data-sw-theme="dark"] .sw-sheet.sw-fmt-sheet select{appearance:none;-webkit-appearance:none;background-color:#252527;border-color:#3c3c40;color:#ececf1;border-radius:7px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%239a9aa3' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 9px center;background-size:12px 12px}
[data-sw-theme="dark"] .sw-fmt-body select:hover:not(:disabled),[data-sw-theme="dark"] .sw-sheet.sw-fmt-sheet select:hover:not(:disabled){border-color:#52525a}
[data-sw-theme="dark"] .sw-fmt-body select:focus,[data-sw-theme="dark"] .sw-sheet.sw-fmt-sheet select:focus{outline:none;border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.18)}
[data-sw-theme="dark"] .sw-fmt-body select option{background:#252527;color:#ececf1}
[data-sw-theme="dark"] .sw-fmt-body input:not([type="checkbox"]):not([type="radio"]):not([type="color"]){background:#252527;border-color:#3c3c40;color:#ececf1}
[data-sw-theme="dark"] .sw-fmt-body input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):focus{outline:none;border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.18)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-fmt-left{background:var(--sw-split-side);border-color:var(--sw-hairline);border-right-color:var(--sw-hairline) !important;box-shadow:var(--sw-split-shadow)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-fmt-ltop,[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-fmt-list,
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-fmt-form-scroll{background:transparent}
[data-sw-theme="dark"] .sw-fmt-main-title,[data-sw-theme="dark"] .sw-fmt-docxsum-t{color:#f4f4f6}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-split-body-island.sw-fmt-dual-island{background:transparent;border:none;box-shadow:none}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-fmt-mid{background:var(--sw-split-body) !important;border-color:var(--sw-hairline);box-shadow:var(--sw-split-shadow)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-fmt-prev{background:var(--sw-paper-stage,#222224) !important;border-color:var(--sw-hairline);box-shadow:var(--sw-split-shadow)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-fmt-card{background:var(--sw-modal-card,#353538);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-fmt-card.is-inherited{background:rgba(255,255,255,.03);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-fmt-subbox,[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-fmt-hdet{background:rgba(0,0,0,.16);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-fmt-toc-item{background:rgba(255,255,255,.04);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-fmt-anchor-btn{color:#a1a1aa}
[data-sw-theme="dark"] .sw-fmt-anchor-btn:hover{background:rgba(255,255,255,.07);color:#f4f4f6}
[data-sw-theme="dark"] .sw-fmt-anchor-btn.is-ovr{color:#e4e4e7}
[data-sw-theme="dark"] .sw-fmt-anchor-btn.on{background:rgba(59,130,246,.22);color:#93c5fd}
[data-sw-theme="dark"] .sw-fmt-chk{color:#d4d4d8}
[data-sw-theme="dark"] .sw-fmt-docxsum-s,[data-sw-theme="dark"] .sw-fmt-docxsum-lbl{color:#a1a1aa}
[data-sw-theme="dark"] .sw-fmt-swatchbtn{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-fmt-swatchbtn:hover{background:rgba(255,255,255,.12);color:#ffffff}
[data-sw-theme="dark"] .sw-fmt-swatchbtn.on{background:rgba(59,130,246,.22);border-color:rgba(96,165,250,.45);color:#93c5fd}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-fmt-dragh::before{background:transparent}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-fmt-dragh:hover::before,[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-fmt-dragh.dragging::before{background:#60a5fa}
/* 封面管理与配套材料 */
[data-sw-theme="dark"] .sw-covlib-listtog.on{background:rgba(59,130,246,.16);border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-deliv-bd{background:rgba(99,102,241,.16);border-color:rgba(129,140,248,.32);color:#c7d2fe}
[data-sw-theme="dark"] .sw-covlib-dirtybar,[data-sw-theme="dark"] .sw-twb-warnbar{background:rgba(245,158,11,.10);border-color:rgba(245,158,11,.28);color:#fde68a}
[data-sw-theme="dark"] .sw-covlib-delbar{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.30);color:#fca5a5}
[data-sw-theme="dark"] .sw-twb-warnbar-b{background:#1b1b1e;color:#fde68a}
[data-sw-theme="dark"] .sw-covlib-ribbon.is-bottom{border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-deliv-expitem:hover{background:#222227}
[data-sw-theme="dark"] .sw-deliv-drawer .sw-mini{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-deliv-drawer .sw-mini:hover:not(:disabled){background:#2c2c31;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-covlib-drawertitle{color:#ececf1;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-covlib-row.on .sw-covlib-rt{color:#f4f4f6}
[data-sw-theme="dark"] .sw-covlib-rsub{color:#9a9aa3}
[data-sw-theme="dark"] .sw-covlib-rowacts{background:transparent;border-top-color:#2a2a2f}
[data-sw-theme="dark"] .sw-covlib-row.on .sw-covlib-rowacts{border-top-color:#35353c}
[data-sw-theme="dark"] .sw-cov-ai-cfgbtn:not(.on){color:#93c5fd}
[data-sw-theme="dark"] .sw-cov-dep-search .sw-input:focus{border-color:#3b82f6;background:#141416}
[data-sw-theme="dark"] .sw-cov-dep-cnt,[data-sw-theme="dark"] .sw-cov-dep-empty{color:#9a9aa3}
[data-sw-theme="dark"] .sw-cov-dep-pill{background:rgba(59,130,246,.20);border-color:rgba(96,165,250,.45);color:#bfdbfe}
[data-sw-theme="dark"] .sw-cov-dep-pill-x{color:#93c5fd}
[data-sw-theme="dark"] .sw-cov-dep-pill-x:hover{color:#ffffff}
[data-sw-theme="dark"] .sw-cov-dep-clear,[data-sw-theme="dark"] .sw-cov-dep-sclr{color:#a1a1aa}
[data-sw-theme="dark"] .sw-cov-dep-clear:hover,[data-sw-theme="dark"] .sw-cov-dep-sclr:hover{background:#2c2c31;color:#ffffff}
[data-sw-theme="dark"] .sw-cov-dep-item{color:#ececf1;border-bottom-color:#232329}
[data-sw-theme="dark"] .sw-cov-dep-item:hover{background:#232329}
[data-sw-theme="dark"] .sw-cov-dep-item.on{background:rgba(59,130,246,.16)}
[data-sw-theme="dark"] .sw-cov-dep-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-cov-dep-num,[data-sw-theme="dark"] .sw-cov-dep-sub{color:#a1a1aa}
[data-sw-theme="dark"] .sw-cov-seg{background:rgba(255,255,255,.055);border-color:transparent}
[data-sw-theme="dark"] .sw-cov-seg>.sw-mini{background:transparent;color:#a1a1aa}
[data-sw-theme="dark"] .sw-cov-seg>.sw-mini:hover:not(:disabled){color:#ececf1;background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-cov-seg>.sw-mini.on{background:#3b3b40;color:#f4f4f6;box-shadow:none}
[data-sw-theme="dark"] .sw-covlib-subbar,[data-sw-theme="dark"] .sw-covlib-drawerhd,[data-sw-theme="dark"] .sw-covlib-ribbon{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-covlib-left{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-deliv-drawer,[data-sw-theme="dark"] .sw-deliv-expmenu{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-covlib-row:hover{background:rgba(255,255,255,.06);color:#ffffff}
[data-sw-theme="dark"] .sw-covlib-row.on{background:rgba(59,130,246,.16);border-color:transparent;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-cov-dep-list,[data-sw-theme="dark"] .sw-cov-dep-grp{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-cov-dep-search .sw-input{background:var(--sw-modal-side);border-color:var(--sw-modal-bd);color:#ececf1}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-covlib-left{background:var(--sw-split-side);border-color:var(--sw-hairline);border-right-color:var(--sw-hairline) !important;box-shadow:var(--sw-split-shadow)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-covlib-left.is-in-drawer{background:transparent;border:none !important;border-right-color:transparent !important;box-shadow:none}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-covlib-left.is-in-drawer .sw-covlib-drawerhd{background:transparent;border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-covlib-main{background:transparent;border:none}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-covlib-subbar{background:transparent;border-bottom-color:var(--sw-hairline);--sw-hscroll-bg:var(--sw-split-body,#2d2d2f) !important}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-deliv-drawer:not(.is-overlay){background:var(--sw-split-body);border-left-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-deliv-drawer:not(.is-overlay)>.sw-asm-head{background:transparent;border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-deliv-drawer:not(.is-overlay) .sw-asm-list{border:none;background:transparent;border-radius:0}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-deliv-drawer:not(.is-overlay) .sw-asm-row{background:transparent;border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-deliv-drawer:not(.is-overlay) .sw-asm-row:hover{background:rgba(255,255,255,.05)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-deliv-drawer:not(.is-overlay) .sw-asm-row.selected,
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-deliv-drawer:not(.is-overlay) .sw-asm-row.hl{background:rgba(59,130,246,.14)}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-covlib-ltop,[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-covlib-canvas.is-overlay,[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-covlib-canvas.is-empty{background:transparent}
[data-sw-theme="dark"] .sw-sheet.sw-split-sheet .sw-covlib-canvas:not(.is-overlay):not(.is-empty){background:var(--sw-paper-stage,#222224)}
[data-sw-theme="dark"] .sw-covlib-title-btn,[data-sw-theme="dark"] .sw-covlib-title-txt{color:#f4f4f6}
[data-sw-theme="dark"] .sw-covlib-title-btn:hover{background:rgba(255,255,255,.07);color:#ffffff}
/* 合稿弹窗与表格合集 */
[data-sw-theme="dark"] .sw-asm-warns,[data-sw-theme="dark"] .sw-asm-blocker,[data-sw-theme="dark"] .sw-asm-pdf-err{background:rgba(245,158,11,.10);border-color:rgba(245,158,11,.28);color:#fde68a}
[data-sw-theme="dark"] .sw-asm-warns-sum{background:rgba(245,158,11,.18);border-color:rgba(245,158,11,.36);color:#fde68a}
[data-sw-theme="dark"] .sw-asm-warn-li:hover{background:rgba(245,158,11,.14)}
[data-sw-theme="dark"] .sw-asm-warn-jump{background:#232329;border-color:#3f3f46;color:#60a5fa}
[data-sw-theme="dark"] .sw-asm-warn-jump:hover{background:rgba(59,130,246,.16);border-color:rgba(96,165,250,.55);color:#93c5fd}
[data-sw-theme="dark"] .sw-asm-blocker.err{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.30);color:#fca5a5}
[data-sw-theme="dark"] .sw-asm-opt-card:hover,[data-sw-theme="dark"] .sw-ax-row:hover{background:#222227}
[data-sw-theme="dark"] .sw-asm-row.selected,[data-sw-theme="dark"] .sw-asm-row.hl,[data-sw-theme="dark"] .sw-ax-row.checked{background:#26262b;border-color:#3f3f46;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-ax-row{border-bottom-color:#2a2a2f}
[data-sw-theme="dark"] .sw-asm-name,[data-sw-theme="dark"] .sw-ax-cap,[data-sw-theme="dark"] .sw-asm-head label,[data-sw-theme="dark"] .sw-asm-batch-cnt{color:#ececf1}
[data-sw-theme="dark"] .sw-asm-flt-b,[data-sw-theme="dark"] .sw-asm-tab,[data-sw-theme="dark"] .sw-ax-seg-b{color:#9a9aa3}
[data-sw-theme="dark"] .sw-asm-body .sw-mini{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-asm-body .sw-mini:hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-asm-body .sw-mini.pri{background:#2563eb;border-color:#2563eb;color:#ffffff}
[data-sw-theme="dark"] .sw-asm-body .sw-mini.pri:hover:not(:disabled){background:#3b82f6;border-color:#3b82f6;color:#ffffff}
[data-sw-theme="dark"] .sw-asm-rename-field{background:#141416;border-color:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,.2)}
[data-sw-theme="dark"] .sw-asm-rename-field.err{border-color:#f87171;box-shadow:0 0 0 2px rgba(248,113,113,.2)}
[data-sw-theme="dark"] .sw-input.sw-asm-rename-in{background:transparent;color:#f4f4f6}
[data-sw-theme="dark"] .sw-asm-rename-ext{background:#232327;border-left-color:#35353c;color:#a1a1aa}
[data-sw-theme="dark"] .sw-asm-rename-err{color:#fca5a5}
[data-sw-theme="dark"] .sw-asm-fmtcust.has-custom{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.38);color:#93c5fd}
[data-sw-theme="dark"] .sw-asm-head,[data-sw-theme="dark"] .sw-asm-filter-bar{background:transparent;border:none}
[data-sw-theme="dark"] .sw-asm-list{background:#252527;border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-asm-row{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-asm-row:hover{background:rgba(255,255,255,.045)}
[data-sw-theme="dark"] .sw-asm-ext-word{background:rgba(59,130,246,.18);border-color:transparent;color:#93c5fd}
[data-sw-theme="dark"] .sw-asm-ext-pdf{background:rgba(248,113,113,.18);border-color:transparent;color:#fca5a5}
[data-sw-theme="dark"] .sw-asm-ext-xlsx{background:rgba(16,185,129,.18);border-color:transparent;color:#6ee7b7}
[data-sw-theme="dark"] .sw-asm-tag{background:rgba(16,185,129,.16);border-color:transparent;color:#6ee7b7}
[data-sw-theme="dark"] .sw-asm-row .sw-mini,[data-sw-theme="dark"] .sw-asm-headact .sw-mini{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-asm-row .sw-mini:hover:not(:disabled),[data-sw-theme="dark"] .sw-asm-headact .sw-mini:hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-asm-row .sw-mini.sw-asm-del{background:rgba(255,255,255,.06);border-color:transparent;color:#fca5a5}
[data-sw-theme="dark"] .sw-asm-row .sw-mini.sw-asm-del:hover:not(:disabled){background:rgba(239,68,68,.16);border-color:transparent;color:#fca5a5}
[data-sw-theme="dark"] .sw-asm-row .sw-mini.pri{background:#2563eb;border-color:#2563eb;color:#ffffff}
[data-sw-theme="dark"] .sw-asm-row .sw-mini.pri:hover:not(:disabled){background:#3b82f6;border-color:#3b82f6;color:#ffffff}
[data-sw-theme="dark"] .sw-asm-cfg,[data-sw-theme="dark"] .sw-ax-cfg,[data-sw-theme="dark"] .sw-asm-batch,[data-sw-theme="dark"] .sw-asm-opt-card{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-ax-list{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-asm-filter,[data-sw-theme="dark"] .sw-asm-tabs,[data-sw-theme="dark"] .sw-ax-seg{background:rgba(0,0,0,.22);border-color:transparent}
[data-sw-theme="dark"] .sw-asm-flt-b.on,[data-sw-theme="dark"] .sw-asm-tab.on,[data-sw-theme="dark"] .sw-ax-seg-b.on{background:#3f3f46;border-color:transparent;color:#f4f4f6;box-shadow:0 1px 2px rgba(0,0,0,.42)}
[data-sw-theme="dark"] .sw-asm-tab:hover:not(.on),[data-sw-theme="dark"] .sw-ax-seg-b:hover:not(.on),[data-sw-theme="dark"] .sw-asm-flt-b:hover:not(.on){color:#f4f4f6;background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-ax-ch{background:rgba(255,255,255,.07);border-color:transparent;color:#a1a1aa}
[data-sw-theme="dark"] .sw-ax-fx-badge{background:rgba(59,130,246,.18);border-color:transparent;color:#93c5fd}
[data-sw-theme="dark"] .sw-ax-stat,[data-sw-theme="dark"] .sw-ax-dim,[data-sw-theme="dark"] .sw-ax-hint,[data-sw-theme="dark"] .sw-ax-row-sub{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ax-hdrs{color:#8e8e98}
[data-sw-theme="dark"] .sw-ax-saved-txt{color:#6ee7b7}
[data-sw-theme="dark"] .sw-asm-opt-tag{background:rgba(59,130,246,.20);color:#93c5fd}
[data-sw-theme="dark"] .sw-asm-opt-card:hover:not(.disabled){background:rgba(255,255,255,.08);border-color:var(--sw-modal-bd);color:#f4f4f6}
[data-sw-theme="dark"] .sw-asm-opt-card.checked,[data-sw-theme="dark"] .sw-asm-opt-card.checked:hover:not(.disabled),
[data-sw-theme="dark"] .sw-ax-save-opt.checked,[data-sw-theme="dark"] .sw-ax-save-opt.checked:hover:not(.disabled){background:rgba(59,130,246,.16);border-color:rgba(96,165,250,.32);color:#dbeafe;box-shadow:none}
[data-sw-theme="dark"] .sw-asm-blocker-chip{background:var(--sw-pill-neutral-bg);border-color:transparent;color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-sheet.sw-asm-sheet>.sw-sheet-b{background:transparent}
[data-sw-theme="dark"] .sw-asm-cfg-card,[data-sw-theme="dark"] .sw-asm-hist-card,
[data-sw-theme="dark"] .sw-ax-cfg-card,[data-sw-theme="dark"] .sw-ax-list-card{background:var(--sw-modal-card);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-asm-cfg-card>.sw-uip-card-b.sw-asm-cfg.sw-asm-cfg-in,
[data-sw-theme="dark"] .sw-ax-cfg-card>.sw-uip-card-b.sw-ax-cfg.sw-ax-cfg-in{background:transparent;border:none}
[data-sw-theme="dark"] .sw-asm-cfg-card .sw-asm-fmtcust{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-asm-cfg-card .sw-asm-fmtcust:hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-asm-cfg-card .sw-asm-fmtcust.has-custom{background:rgba(59,130,246,.18);border-color:transparent;color:#93c5fd}
[data-sw-theme="dark"] .sw-asm-hist-card>.sw-asm-hist-head{border-bottom-color:var(--sw-hairline);background:transparent}
[data-sw-theme="dark"] .sw-asm-hist-acts .sw-mini{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7}
[data-sw-theme="dark"] .sw-asm-hist-acts .sw-mini:hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-asm-hist-card>.sw-asm-list{background:var(--sw-modal-side);border:none;border-radius:0}
[data-sw-theme="dark"] .sw-asm-hist-card .sw-asm-row.selected,
[data-sw-theme="dark"] .sw-asm-hist-card .sw-asm-row.hl{background:rgba(59,130,246,.14);border-color:var(--sw-hairline);box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-asm-pdfjob-bar{background:rgba(59,130,246,.14);color:#dbeafe}
[data-sw-theme="dark"] .sw-ax-list-card>.sw-ax-bar{border-bottom-color:var(--sw-hairline);background:transparent}
[data-sw-theme="dark"] .sw-ax-searchbox.sw-split-search{background:var(--sw-modal-side);border-color:var(--sw-modal-bd)}
[data-sw-theme="dark"] .sw-ax-searchbox.sw-split-search input.sw-split-search-in.sw-ax-search{background:transparent;border:none;box-shadow:none;color:#ececf1}
[data-sw-theme="dark"] .sw-ax-list-card>.sw-ax-list.sw-ax-list-in{background:var(--sw-modal-side);border:none;border-radius:0}
[data-sw-theme="dark"] .sw-ax-list-card .sw-ax-row{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-ax-list-card .sw-ax-row:hover{background:rgba(255,255,255,.045)}
[data-sw-theme="dark"] .sw-ax-list-card .sw-ax-row.checked{background:rgba(59,130,246,.12);border-color:var(--sw-hairline);box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-ax-draggrip{color:#8e8e98}
[data-sw-theme="dark"] .sw-ax-row:hover .sw-ax-draggrip,[data-sw-theme="dark"] .sw-ax-row:focus-within .sw-ax-draggrip{color:#e4e4e7}
[data-sw-theme="dark"] .sw-ax-draggrip:hover{background:rgba(255,255,255,.08)}
[data-sw-theme="dark"] .sw-ax-row.is-drop-before::before,[data-sw-theme="dark"] .sw-ax-row.is-drop-after::after{background:#60a5fa}
/* PPT 工作台（保留 .sw-ppt-canvas 真画布原色） */
[data-sw-theme="dark"] .sw-ppt-mask{background:rgba(0,0,0,.76);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
[data-sw-theme="dark"] .sw-ppt-nav-hd{border-bottom-color:#2a2a2f;color:#ececf1}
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
[data-sw-theme="dark"] .sw-ppt-nav-item.is-dragging,[data-sw-theme="dark"] .sw-ppt-item-card.is-dragging{opacity:.52;background:#232329;border-color:#60a5fa;box-shadow:0 8px 22px rgba(0,0,0,.48)}
[data-sw-theme="dark"] .sw-ppt-nav-item.is-drop-before::before,[data-sw-theme="dark"] .sw-ppt-nav-item.is-drop-after::before,
[data-sw-theme="dark"] .sw-ppt-item-card.is-drop-before::before,[data-sw-theme="dark"] .sw-ppt-item-card.is-drop-after::before{background:#60a5fa}
[data-sw-theme="dark"] .sw-ppt-nav-item.is-drop-before::after,[data-sw-theme="dark"] .sw-ppt-nav-item.is-drop-after::after,
[data-sw-theme="dark"] .sw-ppt-item-card.is-drop-before::after,[data-sw-theme="dark"] .sw-ppt-item-card.is-drop-after::after{background:#60a5fa;box-shadow:0 0 0 2px #1b1b1e}
[data-sw-theme="dark"] .sw-ppt-nav-idx,[data-sw-theme="dark"] .sw-ppt-nav-meta,[data-sw-theme="dark"] .sw-ppt-nav-del,[data-sw-theme="dark"] .sw-ppt-item-del{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ppt-nav-del:hover:not(:disabled),[data-sw-theme="dark"] .sw-ppt-item-del:hover:not(:disabled){background:rgba(239,68,68,.22);color:#fca5a5}
[data-sw-theme="dark"] .sw-ppt-nav-item.on .sw-ppt-nav-idx{color:#93c5fd}
[data-sw-theme="dark"] .sw-ppt-nav-kind,[data-sw-theme="dark"] .sw-ppt-nav-kind.is-special{background:#2c2c31;color:#d4d4d8}
[data-sw-theme="dark"] .sw-ppt-nav-title{color:#ececf1}
[data-sw-theme="dark"] .sw-ppt-nav-item.on .sw-ppt-nav-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-ppt-ctl-lbl{color:#b4b4bd}
[data-sw-theme="dark"] .sw-ppt-stalebar{background:rgba(245,158,11,.12);border-bottom-color:rgba(245,158,11,.28);color:#fde68a}
[data-sw-theme="dark"] .sw-ppt-seg-btn{color:#b4b4bd}
[data-sw-theme="dark"] .sw-ppt-seg-btn:hover{color:#f4f4f6}
[data-sw-theme="dark"] .sw-ppt-dot-lg,[data-sw-theme="dark"] .sw-ppt-dot-sm{border-color:rgba(255,255,255,.24) !important}
[data-sw-theme="dark"] .sw-ppt-trigger,[data-sw-theme="dark"] .sw-ppt-theme-pill,[data-sw-theme="dark"] .sw-ppt-layout-chip,
[data-sw-theme="dark"] .sw-ppt-fontctl-val{background:#232327;border-color:#35353c;color:#e4e4e7}
[data-sw-theme="dark"] .sw-ppt-theme-add{background:#1e1e22;border-color:#3f3f46;color:#a1a1aa}
[data-sw-theme="dark"] .sw-ppt-trigger:hover,[data-sw-theme="dark"] .sw-ppt-theme-pill:hover,[data-sw-theme="dark"] .sw-ppt-theme-add:hover,
[data-sw-theme="dark"] .sw-ppt-layout-chip:hover,[data-sw-theme="dark"] .sw-ppt-fontctl-btn:hover:not(:disabled){background:#2c2c31;border-color:#46464f;color:#ffffff}
[data-sw-theme="dark"] .sw-ppt-trigger.on,[data-sw-theme="dark"] .sw-ppt-theme-pill.on,[data-sw-theme="dark"] .sw-ppt-layout-chip.on,
[data-sw-theme="dark"] .sw-ppt-fontctl-val.manual{background:#2c2c31;border-color:#3b82f6;color:#93c5fd}
[data-sw-theme="dark"] .sw-ppt-fontctl-btn,[data-sw-theme="dark"] .sw-ppt-pager{color:#d4d4d8}
[data-sw-theme="dark"] .sw-ppt-layout-grp-t,[data-sw-theme="dark"] .sw-ppt-cont-meta{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ppt-cont-badge{color:#e4e4e7}
[data-sw-theme="dark"] .sw-ppt-cont-item:hover{background:rgba(39,39,44,.72)}
[data-sw-theme="dark"] .sw-ppt-cont-item.on{border-color:#3b82f6;background:#26262b}
[data-sw-theme="dark"] .sw-ppt-cont-item.on .sw-ppt-cont-badge{color:#93c5fd}
[data-sw-theme="dark"] .sw-ppt-notes-resizer::before{background:#3f3f46}
[data-sw-theme="dark"] .sw-ppt-notes-resizer:hover,[data-sw-theme="dark"] .sw-ppt-notes-resizer.is-dragging{background:rgba(59,130,246,.16)}
[data-sw-theme="dark"] .sw-ppt-notes-resizer:hover::before,[data-sw-theme="dark"] .sw-ppt-notes-resizer.is-dragging::before{background:#3b82f6}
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
[data-sw-theme="dark"] .sw-ppt-mobtab{color:#9a9aa3}
[data-sw-theme="dark"] .sw-ppt-shell{box-shadow:0 24px 64px rgba(0,0,0,.76),0 0 0 1px rgba(255,255,255,.06);background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-ppt-embedded,[data-sw-theme="dark"] .sw-ppt-topbar,[data-sw-theme="dark"] .sw-ppt-canvasbar,[data-sw-theme="dark"] .sw-ppt-subbar,
[data-sw-theme="dark"] .sw-ppt-inspector{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-ppt-nav{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-ppt-popover,[data-sw-theme="dark"] .sw-ppt-nav-item,[data-sw-theme="dark"] .sw-ppt-item-card{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-ppt-nav-item:hover{background:#3b3b3f;border-color:var(--sw-modal-bd)}
[data-sw-theme="dark"] .sw-ppt-shell input:not([type="checkbox"]):not([type="radio"]):not([type="color"]),[data-sw-theme="dark"] .sw-ppt-shell textarea,
[data-sw-theme="dark"] .sw-ppt-shell select{background:var(--sw-modal-side);border-color:var(--sw-modal-bd);color:#ececf1}
[data-sw-theme="dark"] .sw-ppt-shell input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):hover:not(:disabled),
[data-sw-theme="dark"] .sw-ppt-shell textarea:hover:not(:disabled){border-color:#52525a}
[data-sw-theme="dark"] .sw-ppt-shell input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):focus,
[data-sw-theme="dark"] .sw-ppt-shell textarea:focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.18);outline:none}
[data-sw-theme="dark"] .sw-ppt-shell ::placeholder{color:#71717a}
[data-sw-theme="dark"] .sw-ppt-pager-btn,[data-sw-theme="dark"] .sw-ppt-shell .sw-mini:not(.pri):not(.danger):not(.on),
[data-sw-theme="dark"] .sw-ppt-shell .sw-btn:not(.pri):not(.danger):not(.blue):not(.on),[data-sw-theme="dark"] .sw-ppt-trigger:not(.on),
[data-sw-theme="dark"] .sw-ppt-theme-pill:not(.on),[data-sw-theme="dark"] .sw-ppt-layout-chip:not(.on),[data-sw-theme="dark"] .sw-ppt-fontctl-val:not(.manual){background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-ppt-fontctl-val:hover,[data-sw-theme="dark"] .sw-ppt-pager-btn:hover:not(:disabled),
[data-sw-theme="dark"] .sw-ppt-shell .sw-mini:not(.pri):not(.danger):not(.on):hover:not(:disabled),
[data-sw-theme="dark"] .sw-ppt-shell .sw-btn:not(.pri):not(.danger):not(.blue):not(.on):hover:not(:disabled),
[data-sw-theme="dark"] .sw-ppt-trigger:not(.on):hover,[data-sw-theme="dark"] .sw-ppt-theme-pill:not(.on):hover,
[data-sw-theme="dark"] .sw-ppt-layout-chip:not(.on):hover{background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-ppt-shell .sw-mini:not(.pri):not(.danger):disabled,
[data-sw-theme="dark"] .sw-ppt-shell .sw-btn:not(.pri):not(.danger):not(.blue):disabled{background:rgba(255,255,255,.03);border-color:transparent;color:#62626c;opacity:.78}
[data-sw-theme="dark"] .sw-ppt-seg,[data-sw-theme="dark"] .sw-ppt-fontctl{background:rgba(0,0,0,.22);border-color:transparent}
[data-sw-theme="dark"] .sw-ppt-mobtabs{color:#d4d4d8;background:rgba(0,0,0,.22);border-color:transparent}
[data-sw-theme="dark"] .sw-ppt-seg-btn.on,[data-sw-theme="dark"] .sw-ppt-mobtab.on{background:#3f3f46;border-color:transparent;color:#f4f4f6;box-shadow:0 1px 2px rgba(0,0,0,.42)}
[data-sw-theme="dark"] .sw-ppt-seg-btn:hover:not(.on){color:#f4f4f6;background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-ppt-dialog{background:var(--sw-modal-bg);border-color:var(--sw-hairline);box-shadow:0 20px 50px rgba(0,0,0,.55);color:#f2f2f5}
[data-sw-theme="dark"] .sw-ppt-dialog-hd{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-ppt-dialog-ft{background:var(--sw-modal-side);border-top-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-ppt-logo-preview{border-color:var(--sw-modal-bd);background:repeating-conic-gradient(rgba(255,255,255,.14) 0% 25%,rgba(255,255,255,.05) 0% 50%) 50%/10px 10px}
/* AI 账单弹窗 */
[data-sw-theme="dark"] .sw-bill-mask{background:rgba(0,0,0,.76);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
[data-sw-theme="dark"] .sw-bill-title,[data-sw-theme="dark"] .sw-bill-kpi-v,[data-sw-theme="dark"] .sw-bill-card-t,[data-sw-theme="dark"] .sw-bill-cat-name,
[data-sw-theme="dark"] .sw-bill-cat-val,[data-sw-theme="dark"] .sw-bill-proj-name{color:#f4f4f6}
[data-sw-theme="dark"] .sw-bill-kpi-l,[data-sw-theme="dark"] .sw-bill-kpi-sub,[data-sw-theme="dark"] .sw-bill-card-sub,[data-sw-theme="dark"] .sw-bill-cat-pct,
[data-sw-theme="dark"] .sw-bill-catrow-meta,[data-sw-theme="dark"] .sw-bill-muted,[data-sw-theme="dark"] .sw-bill-note{color:#9a9aa3}
[data-sw-theme="dark"] .sw-bill-save{color:#34d399 !important}
[data-sw-theme="dark"] .sw-bill-open-hint{color:#60a5fa}
[data-sw-theme="dark"] .sw-bill-seg-btn{color:#9a9aa3}
[data-sw-theme="dark"] .sw-bill-svg text{fill:#9a9aa3 !important}
[data-sw-theme="dark"] .sw-bill-obs-cell-v{color:#f4f4f6}
[data-sw-theme="dark"] .sw-bill-obs-cell-l,[data-sw-theme="dark"] .sw-bill-obs-cell-cost,[data-sw-theme="dark"] .sw-bill-obs-cfg-l,
[data-sw-theme="dark"] .sw-bill-obs-field>span,[data-sw-theme="dark"] .sw-bill-obs-pack-top{color:#b4b4bd}
[data-sw-theme="dark"] .sw-bill-obs-cell-sub,[data-sw-theme="dark"] .sw-bill-obs-foot{color:#9a9aa3}
[data-sw-theme="dark"] .sw-bill-obs-pack-track{background:#2a2a2f}
[data-sw-theme="dark"] .sw-bill-obs-over{color:#f87171}
[data-sw-theme="dark"] .sw-bill-obs-field>input:focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.2)}
[data-sw-theme="dark"] .sw-bill-obs-form-err{background:rgba(239,68,68,.12);border-color:rgba(239,68,68,.35);color:#fca5a5}
[data-sw-theme="dark"] .sw-bill-obs-save-btn{background:#2563eb;border-color:#2563eb;color:#fff}
[data-sw-theme="dark"] .sw-bill-obs-save-btn:hover:not(:disabled){background:#1d4ed8;border-color:#1d4ed8}
[data-sw-theme="dark"] .sw-bill-modelrow.on,[data-sw-theme="dark"] .sw-bill-row-active{background:rgba(59,130,246,.14)}
[data-sw-theme="dark"] .sw-bill-shell{box-shadow:0 24px 64px rgba(0,0,0,.76),0 0 0 1px rgba(255,255,255,.06);background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-bill-hd,[data-sw-theme="dark"] .sw-bill-ft,[data-sw-theme="dark"] .sw-bill-modal{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-bill-body{color:#ececf1;background:var(--sw-modal-stage);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-bill-kpi,[data-sw-theme="dark"] .sw-bill-card,[data-sw-theme="dark"] .sw-bill-chart-empty,[data-sw-theme="dark"] .sw-bill-empty,
[data-sw-theme="dark"] .sw-bill-mp-cfg{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-bill-bar-track,[data-sw-theme="dark"] .sw-bill-chart-hover,[data-sw-theme="dark"] .sw-bill-tbl th,
[data-sw-theme="dark"] .sw-bill-obs-cell,[data-sw-theme="dark"] .sw-bill-obs-cfg,[data-sw-theme="dark"] .sw-bill-mp-row>td{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-bill-tbl td{color:#e4e4e7;border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-bill-row-link:hover,[data-sw-theme="dark"] .sw-bill-modelrow:hover{background:rgba(255,255,255,.055)}
[data-sw-theme="dark"] .sw-bill-svg line{stroke:#3c3c40 !important}
[data-sw-theme="dark"] .sw-bill-obs-field>input,[data-sw-theme="dark"] .sw-bill-shell input:not([type="checkbox"]):not([type="radio"]):not([type="color"]),
[data-sw-theme="dark"] .sw-bill-shell textarea,[data-sw-theme="dark"] .sw-bill-shell select{background:var(--sw-modal-side);border-color:var(--sw-modal-bd);color:#ececf1}
[data-sw-theme="dark"] .sw-bill-shell input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):hover:not(:disabled),
[data-sw-theme="dark"] .sw-bill-shell textarea:hover:not(:disabled){border-color:#52525a}
[data-sw-theme="dark"] .sw-bill-shell input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):focus,
[data-sw-theme="dark"] .sw-bill-shell textarea:focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.18);outline:none}
[data-sw-theme="dark"] .sw-bill-shell ::placeholder{color:#71717a}
[data-sw-theme="dark"] .sw-bill-shell .sw-mini:not(.pri):not(.danger):not(.on),
[data-sw-theme="dark"] .sw-bill-shell .sw-btn:not(.pri):not(.danger):not(.blue):not(.on),[data-sw-theme="dark"] .sw-bill-pill:not(.on){background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-bill-shell .sw-mini:not(.pri):not(.danger):not(.on):hover:not(:disabled),
[data-sw-theme="dark"] .sw-bill-shell .sw-btn:not(.pri):not(.danger):not(.blue):not(.on):hover:not(:disabled),
[data-sw-theme="dark"] .sw-bill-pill:not(.on):hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-bill-shell .sw-mini:not(.pri):not(.danger):disabled,
[data-sw-theme="dark"] .sw-bill-shell .sw-btn:not(.pri):not(.danger):not(.blue):disabled{background:rgba(255,255,255,.03);border-color:transparent;color:#62626c;opacity:.78}
[data-sw-theme="dark"] .sw-bill-seg{background:rgba(0,0,0,.22);border-color:transparent}
[data-sw-theme="dark"] .sw-bill-seg-btn.on{background:#3f3f46;border-color:transparent;color:#f4f4f6;box-shadow:0 1px 2px rgba(0,0,0,.42)}
[data-sw-theme="dark"] .sw-bill-seg-btn:hover:not(.on){color:#f4f4f6;background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-bill-tag,[data-sw-theme="dark"] .sw-bill-cat-pill,[data-sw-theme="dark"] .sw-bill-obs-badge,
[data-sw-theme="dark"] .sw-bill-obs-badge.tier{background:var(--sw-pill-neutral-bg);border-color:transparent;color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-bill-prov-badge.official{background:var(--sw-pill-blue-bg);border-color:transparent;color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-bill-prov-badge.ext{background:var(--sw-pill-green-bg);border-color:transparent;color:var(--sw-pill-green-fg)}
[data-sw-theme="dark"] .sw-bill-pill{border-radius:999px;background:rgba(255,255,255,.06);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-bill-pill:hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-bill-pill.on{background:#2563eb;border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-bill-pill.on.ext{background:#0d9488;border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-bill-pill.on.model{background:var(--sw-pill-blue-bg);border-color:transparent;color:var(--sw-pill-blue-fg)}
/* 云同步弹窗 */
[data-sw-theme="dark"] .sw-cs-conflict-bar{background:rgba(245,158,11,.10);border-color:rgba(245,158,11,.28);color:#fde68a}
[data-sw-theme="dark"] .sw-btn.sw-cs-delbtn:hover:not(:disabled){background:rgba(220,38,38,.22);border-color:rgba(248,113,113,.48);color:#fecaca}
[data-sw-theme="dark"] .sw-cs-item.current{background:#26262b;border-color:#3f3f46;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-cs-prog,[data-sw-theme="dark"] .sw-cs-code{background:rgba(59,130,246,.14);border-color:rgba(59,130,246,.30);color:#bfdbfe}
[data-sw-theme="dark"] .sw-cs-prog-title,[data-sw-theme="dark"] .sw-cs-device-h{color:#93c5fd}
[data-sw-theme="dark"] .sw-cs-prog-track{background:#141416}
[data-sw-theme="dark"] .sw-cs-prog-hint{color:#93c5fd}
[data-sw-theme="dark"] .sw-cs-acc-root,[data-sw-theme="dark"] .sw-cs-lbl,[data-sw-theme="dark"] .sw-cs-poll-hint,[data-sw-theme="dark"] .sw-cs-ver,
[data-sw-theme="dark"] .sw-cs-conflict-desc{color:#d4d4d8}
[data-sw-theme="dark"] .sw-cs-switch{background:#3f3f46}
[data-sw-theme="dark"] .sw-cs-provider-tab{color:#a1a1aa}
[data-sw-theme="dark"] .sw-cs-provider-tab:hover:not(:disabled){color:#f4f4f5;background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-cs-hw-fallback{border-top-color:#3f3f46}
[data-sw-theme="dark"] .sw-cs-hw-fallback-lbl{color:#d4d4d8}
[data-sw-theme="dark"] .sw-cs-bg-bar.syncing{background:rgba(59,130,246,.14);border-color:rgba(59,130,246,.32);color:#93c5fd}
[data-sw-theme="dark"] .sw-cs-bg-bar.err{background:rgba(245,158,11,.14);border-color:rgba(245,158,11,.35);color:#fcd34d}
[data-sw-theme="dark"] .sw-cs-bg-dot{background:#60a5fa}
[data-sw-theme="dark"] .sw-sheet.sw-cloudsync-sheet>.sw-sheet-b{background:var(--sw-modal-stage);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-cs-card,[data-sw-theme="dark"] .sw-cs-item,[data-sw-theme="dark"] .sw-cs-guide,[data-sw-theme="dark"] .sw-cs-device{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-cs-item:hover{background:#3b3b3f;border-color:var(--sw-modal-bd)}
[data-sw-theme="dark"] .sw-cs-conn,[data-sw-theme="dark"] .sw-cs-empty,[data-sw-theme="dark"] .sw-cs-cf-cell{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-cs-provider-tabs{background:rgba(0,0,0,.22);border-color:transparent}
[data-sw-theme="dark"] .sw-cs-provider-tab.active{background:#3f3f46;border-color:transparent;color:#f4f4f6;box-shadow:0 1px 2px rgba(0,0,0,.42)}
[data-sw-theme="dark"] .sw-cs-pill.local-only{background:rgba(255,255,255,.08);border-color:transparent;color:var(--sw-ink2)}
[data-sw-theme="dark"] .sw-cs-acc-quota{background:var(--sw-pill-neutral-bg);border-color:transparent;color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-cs-provider-badge{background:var(--sw-pill-blue-bg);border-color:transparent;color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-cs-provider-badge.hwdrive{background:var(--sw-pill-green-bg);border-color:transparent;color:var(--sw-pill-green-fg)}
[data-sw-theme="dark"] .sw-cs-provider-badge.obs{background:var(--sw-pill-red-bg);border-color:transparent;color:var(--sw-pill-red-fg)}
/* 技能管理弹窗 */
[data-sw-theme="dark"] .sw-skm-seg-btn{color:#a1a1aa}
[data-sw-theme="dark"] .sw-skm-seg-btn:hover{background:#232329;color:#f4f4f6}
[data-sw-theme="dark"] .sw-skm-strat{color:#b4b4bd}
[data-sw-theme="dark"] .sw-skm-batchbar{background:rgba(59,130,246,.16);border-color:rgba(96,165,250,.34)}
[data-sw-theme="dark"] .sw-skm-batch-cnt{color:#93c5fd}
[data-sw-theme="dark"] .sw-skm-card.is-checked{background:#222633;border-color:#3b82f6;box-shadow:inset 3px 0 0 #60a5fa}
[data-sw-theme="dark"] .sw-skm-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-skm-desc{color:#b4b4bd}
[data-sw-theme="dark"] .sw-skm-desc.is-empty{color:#71717a}
[data-sw-theme="dark"] .sw-skm-meta{color:#9a9aa3}
[data-sw-theme="dark"] .sw-skm-dot{color:#52525b}
[data-sw-theme="dark"] .sw-skm-delconfirm{background:rgba(220,38,38,.14);border-top-color:rgba(248,113,113,.32)}
[data-sw-theme="dark"] .sw-skm-delconfirm-txt{color:#fecaca}
[data-sw-theme="dark"] .sw-skm-mob-delconfirm{background:rgba(220,38,38,.14);border-color:rgba(248,113,113,.32)}
[data-sw-theme="dark"] .sw-skm-mob-delconfirm-txt{color:#fecaca}
[data-sw-theme="dark"] .sw-skm-files-msg{color:#9a9aa3}
[data-sw-theme="dark"] .sw-skm-files-err{color:#fca5a5}
[data-sw-theme="dark"] .sw-skm-file-row:hover{background:#212127}
[data-sw-theme="dark"] .sw-skm-file-rel{color:#e4e4e7}
[data-sw-theme="dark"] .sw-skm-file-sz{color:#9a9aa3}
[data-sw-theme="dark"] .sw-sheet.sw-skm-sheet>.sw-sheet-b{background:var(--sw-modal-stage);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-skm-empty,[data-sw-theme="dark"] .sw-skm-card{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-skm-card:hover{background:#3b3b3f;border-color:var(--sw-modal-bd)}
[data-sw-theme="dark"] .sw-skm-files{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-skm-search-in{background:var(--sw-modal-side);border-color:var(--sw-modal-bd);color:#ececf1}
[data-sw-theme="dark"] .sw-mini.sw-skm-delbtn{background:rgba(255,255,255,.06);border-color:transparent;color:#fca5a5}
[data-sw-theme="dark"] .sw-mini.sw-skm-delbtn:hover:not(:disabled){background:rgba(239,68,68,.18);border-color:transparent;color:#fecaca}
[data-sw-theme="dark"] .sw-skm-seg{background:rgba(0,0,0,.22);border-color:transparent}
[data-sw-theme="dark"] .sw-skm-seg-btn.on{background:#3f3f46;border-color:transparent;color:#f4f4f6;box-shadow:0 1px 2px rgba(0,0,0,.42)}
[data-sw-theme="dark"] .sw-skm-seg-btn:hover:not(.on){color:#f4f4f6;background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-skm-id,[data-sw-theme="dark"] .sw-skm-badge.is-host{background:var(--sw-pill-neutral-bg);border-color:transparent;color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-skm-badge.is-both{background:var(--sw-pill-blue-bg);border-color:transparent;color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-skm-badge.is-asset{background:var(--sw-pill-green-bg);border-color:transparent;color:var(--sw-pill-green-fg)}
[data-sw-theme="dark"] .sw-sheet.sw-skm-sheet.sw-split-sheet{background:var(--sw-split-canvas);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-sheet.sw-skm-sheet.sw-split-sheet>.sw-sheet-b{background:transparent;border-color:transparent}
[data-sw-theme="dark"] .sw-skm-ltop{background:transparent;border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-skm-ltop .sw-split-search.sw-skm-search{background:var(--sw-modal-side,#252527);border-color:var(--sw-modal-bd,#3c3c40)}
[data-sw-theme="dark"] .sw-skm-ltop .sw-split-search.sw-skm-search input.sw-split-search-in.sw-skm-search-in{background:transparent;border:none;color:#ececf1;box-shadow:none}
[data-sw-theme="dark"] .sw-skm-row.is-checked{background:rgba(59,130,246,.14)}
[data-sw-theme="dark"] .sw-skm-row-t,[data-sw-theme="dark"] .sw-skm-head-title{color:#f4f4f6}
[data-sw-theme="dark"] .sw-skm-row.on .sw-skm-row-t{color:#93c5fd}
[data-sw-theme="dark"] .sw-skm-row-sub,[data-sw-theme="dark"] .sw-skm-head-meta{color:#9a9aa3}
[data-sw-theme="dark"] .sw-skm-desc-full{color:#e4e4e7}
[data-sw-theme="dark"] .sw-skm-desc-full.is-empty{color:#8e8e98}
[data-sw-theme="dark"] .sw-skm-batchbar-dock{background:var(--sw-split-side);border-top-color:var(--sw-hairline)}
/* 知识库、文件管理与插件配置 */
[data-sw-theme="dark"] .sw-cfg-lf-cnt{background:#212125;color:#e4e4e7;border-color:#2a2a2f}
[data-sw-theme="dark"] .sw-kb-left,[data-sw-theme="dark"] .sw-orig-left{background:var(--sw-pane-side);border-color:var(--sw-line)}
[data-sw-theme="dark"] .sw-pcfg-model-row:hover{background:#202025}
[data-sw-theme="dark"] .sw-cfg-modal{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-orig-side{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-pcfg-model-reset{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-pcfg-model-reset:hover:not(:disabled){background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-orig-cat-pill{background:var(--sw-pill-neutral-bg);border-color:transparent;color:var(--sw-pill-neutral-fg)}
[data-sw-theme="dark"] .sw-orig-proj-pill{background:var(--sw-pill-blue-bg);border-color:transparent;color:var(--sw-pill-blue-fg)}
[data-sw-theme="dark"] .sw-orig-cat-pill.is-deliv{background:var(--sw-pill-amber-bg);border-color:transparent;color:var(--sw-pill-amber-fg)}
[data-sw-theme="dark"] .sw-orig-kind-pill,[data-sw-theme="dark"] .sw-orig-tag-pill{border-radius:999px;background:rgba(255,255,255,.06);border-color:transparent;color:#d4d4d8}
[data-sw-theme="dark"] .sw-orig-kind-pill:hover,[data-sw-theme="dark"] .sw-orig-tag-pill:hover{background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-orig-kind-pill.on,[data-sw-theme="dark"] .sw-orig-tag-pill.on{background:#2563eb;border-color:transparent;color:#ffffff}
/* 运行日志、批处理、搜索、导入与交接弹窗 */
[data-sw-theme="dark"] .sw-imp-overlay{background:rgba(0,0,0,.76);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
[data-sw-theme="dark"] .sw-logcell-h.zero .n{color:#6e6e77}
[data-sw-theme="dark"] .sw-logcell-h.zero .l{color:#82828c}
[data-sw-theme="dark"] .sw-logcell-h:hover .n,[data-sw-theme="dark"] .sw-logcell-h:hover .l,[data-sw-theme="dark"] .sw-logcell-h:hover .sw-logcell-ico{color:#93c5fd}
[data-sw-theme="dark"] .sw-logcell-h.has-warn .n{color:#f87171}
[data-sw-theme="dark"] .sw-logcell-h.has-warn:hover .n{color:#fca5a5}
[data-sw-theme="dark"] .sw-cascade-wrap{border-color:#2c2c31;background:#18181b}
[data-sw-theme="dark"] .sw-cascade-summary{background:#1f1f24;border-bottom-color:#2c2c31;color:#d4d4d8}
[data-sw-theme="dark"] .sw-cascade-col{border-right-color:#2c2c31}
[data-sw-theme="dark"] .sw-cascade-col-h{background:#1c1c21;border-bottom-color:#2c2c31;color:#a1a1aa}
[data-sw-theme="dark"] .sw-cascade-item{color:#e4e4e7}
[data-sw-theme="dark"] .sw-cascade-item:hover{background:#242429}
[data-sw-theme="dark"] .sw-cascade-item.path{background:#20232d;color:#93c5fd}
[data-sw-theme="dark"] .sw-cascade-item.on{background:rgba(59,130,246,.22);color:#93c5fd}
[data-sw-theme="dark"] .sw-cascade-badge{color:#a1a1aa}
[data-sw-theme="dark"] .sw-audit-l{color:#e4e4e7}
[data-sw-theme="dark"] .sw-search-reptools{background:#212125;border-color:#2a2a2f;color:#e4e4e7}
[data-sw-theme="dark"] .sw-tr-cftitle,[data-sw-theme="dark"] .sw-tr-difftitle,[data-sw-theme="dark"] .sw-tr-redline,[data-sw-theme="dark"] .sw-search-card-main{color:#ececf1}
[data-sw-theme="dark"] .sw-search-snip:hover,[data-sw-theme="dark"] .sw-lgrp:hover{background:#222227;color:#ffffff}
[data-sw-theme="dark"] .sw-tr-cfrow.on{background:#26262b;border-color:#3f3f46;color:#f4f4f6;box-shadow:inset 2px 0 0 #3b82f6}
[data-sw-theme="dark"] .sw-lrow{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-search-txt{color:#d4d4d8}
[data-sw-theme="dark"] .sw-tr-badge{background:rgba(99,102,241,.18);border-color:rgba(129,140,248,.34);color:#c7d2fe}
[data-sw-theme="dark"] .sw-tr-badge.is-id{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.32);color:#fcd34d}
[data-sw-theme="dark"] .sw-tr-cfg-k{color:#d4d4d8}
[data-sw-theme="dark"] .sw-tr-cfg-loc{background:rgba(239,68,68,.14);color:#fca5a5}
[data-sw-theme="dark"] .sw-tr-cfg-inc{background:rgba(16,185,129,.14);color:#6ee7b7}
[data-sw-theme="dark"] .sw-tr-del{background:rgba(239,68,68,.24);color:#fca5a5}
[data-sw-theme="dark"] .sw-tr-ins{background:rgba(16,185,129,.22);color:#6ee7b7}
[data-sw-theme="dark"] .sw-imp-fsbtn{color:#a1a1aa}
[data-sw-theme="dark"] .sw-imp-fsbtn:hover{background:#27272c;color:#f4f4f6}
[data-sw-theme="dark"] .sw-imp-fsbtn.on{background:rgba(59,130,246,.20);border-color:rgba(59,130,246,.42);color:#93c5fd}
[data-sw-theme="dark"] .sw-imp-changed{background:rgba(239,68,68,.18);color:#fca5a5}
[data-sw-theme="dark"] .sw-search-card-h:hover{background:#27272c}
[data-sw-theme="dark"] .sw-search-card-mod{background:#232327;border-color:#35353c;color:#b4b4bd}
[data-sw-theme="dark"] .sw-search-card-st{background:#232327;color:#d4d4d8}
[data-sw-theme="dark"] .sw-search-card-st.done{background:rgba(16,185,129,.16);color:#6ee7b7}
[data-sw-theme="dark"] .sw-search-card-st.doing{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-search-card-st.blocked{background:rgba(239,68,68,.18);color:#fca5a5}
[data-sw-theme="dark"] .sw-search-card-cnt{background:rgba(59,130,246,.18);border-color:rgba(59,130,246,.34);color:#93c5fd}
[data-sw-theme="dark"] .sw-search-kind.is-para,[data-sw-theme="dark"] .sw-search-kind.is-list{background:#27272c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-search-kind.is-tbl{background:rgba(6,182,212,.16);color:#67e8f9}
[data-sw-theme="dark"] .sw-search-kind.is-head{background:rgba(99,102,241,.18);color:#c7d2fe}
[data-sw-theme="dark"] .sw-search-kind.is-cap{background:rgba(245,158,11,.16);color:#fcd34d}
[data-sw-theme="dark"] .sw-search-kind.is-svg{background:rgba(59,130,246,.18);color:#93c5fd}
[data-sw-theme="dark"] .sw-search-svgfile{background:#232327;border-color:#35353c;color:#d4d4d8}
[data-sw-theme="dark"] .sw-search-svgonly-hint{background:rgba(245,158,11,.12);border-bottom-color:rgba(245,158,11,.30);color:#fde68a}
[data-sw-theme="dark"] .sw-rm-st{background:#232327;border-color:#35353c;color:#a1a1aa}
[data-sw-theme="dark"] .sw-rm-st.ok{background:rgba(16,185,129,.16);border-color:rgba(16,185,129,.30);color:#6ee7b7}
[data-sw-theme="dark"] .sw-rm-st.done{background:rgba(59,130,246,.16);border-color:rgba(59,130,246,.32);color:#93c5fd}
[data-sw-theme="dark"] .sw-rm-st.doing{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.32);color:#fcd34d}
[data-sw-theme="dark"] .sw-rm-st.warn{background:rgba(239,68,68,.16);border-color:rgba(239,68,68,.32);color:#fca5a5}
[data-sw-theme="dark"] .sw-rm-block{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.32);color:#fca5a5}
[data-sw-theme="dark"] .sw-rm-impact{background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.30);color:#fde68a}
[data-sw-theme="dark"] .sw-rm-impact-h,[data-sw-theme="dark"] .sw-rm-deps{color:#fde68a}
[data-sw-theme="dark"] .sw-rm-check{color:#fde68a;border-top-color:rgba(245,158,11,.32)}
[data-sw-theme="dark"] .sw-logsum{border-bottom-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-logh-tip{color:#9a9aa3}
[data-sw-theme="dark"] .sw-tr-diffhead{background:var(--sw-modal-bg);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-tr-body{background:var(--sw-modal-stage);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-del-confirm-list,[data-sw-theme="dark"] .sw-batch-quick,[data-sw-theme="dark"] .sw-search-card,[data-sw-theme="dark"] .sw-tr-diffbox,
[data-sw-theme="dark"] .sw-tr-cfrow,[data-sw-theme="dark"] .sw-tr-tagbar,[data-sw-theme="dark"] .sw-tr-card{background:var(--sw-modal-card);border-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-search-card-h{border-color:#2a2a2f;background:transparent;border-bottom-color:var(--sw-hairline);color:#ececf1}
[data-sw-theme="dark"] .sw-search-card:hover,[data-sw-theme="dark"] .sw-tr-cfrow:hover{color:#ffffff;background:#3b3b3f;border-color:var(--sw-modal-bd)}
[data-sw-theme="dark"] .sw-batch-list,[data-sw-theme="dark"] .sw-tr-cfgtable th,[data-sw-theme="dark"] .sw-lgrp,[data-sw-theme="dark"] .sw-rm-note{background:var(--sw-modal-side);border-color:var(--sw-hairline);color:#e4e4e7}
[data-sw-theme="dark"] .sw-tr-cfgtable td{color:#e4e4e7;border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-search-in,[data-sw-theme="dark"] .sw-add-ta{background:var(--sw-modal-side);border-color:var(--sw-modal-bd);color:#ececf1}
[data-sw-theme="dark"] .sw-search-more{background:rgba(255,255,255,.06);border-color:transparent;color:#e4e4e7;border-radius:7px}
[data-sw-theme="dark"] .sw-search-more:hover{background:rgba(255,255,255,.12);border-color:transparent;color:#ffffff}
[data-sw-theme="dark"] .sw-batch-mod{color:#ececf1}
[data-sw-theme="dark"] .sw-batch-mod:hover,[data-sw-theme="dark"] .sw-batch-row:hover{background:rgba(255,255,255,.06)}
[data-sw-theme="dark"] .sw-batch-num{color:#9a9aa3}
[data-sw-theme="dark"] .sw-batch-num.is-mod{color:#d4d4d8}
[data-sw-theme="dark"] .sw-batch-mod-cnt{background:rgba(255,255,255,.07);color:#a1a1aa}
[data-sw-theme="dark"] .sw-batch-mod-cnt.has-sel{background:rgba(59,130,246,.20);color:#93c5fd}
[data-sw-theme="dark"] .sw-tr-warnbox{background:rgba(245,158,11,.14);border-color:rgba(245,158,11,.36);color:#fde68a}
[data-sw-theme="dark"] .sw-tr-badge.is-tagonly{background:var(--sw-pill-neutral-bg);border-color:transparent;color:var(--sw-pill-neutral-fg)}
`
  .replaceAll('__SW_DARK_CANVAS__', DARK_CANVAS)
  .replaceAll('__SW_DARK_PAPER_STAGE__', DARK_PAPER_STAGE)
  .replaceAll('__SW_DARK_PANE_SIDE__', DARK_SURFACE.paneSide)
  .replaceAll('__SW_DARK_PANE_MAIN__', DARK_SURFACE.paneMain)
  .replaceAll('__SW_DARK_LINE__', DARK_SURFACE.line)
  .replaceAll('__SW_DARK_HAIRLINE__', DARK_HAIRLINE)
  .replaceAll('__SW_CARD_RAD__', FLOATING_PANE_METRICS.cardRadius)
  .replaceAll('__SW_DOCK_GAP__', FLOATING_PANE_METRICS.dockGap)
  .replaceAll('__SW_DARK_PANE_SHADOW__', DARK_PANE_SHADOW)

/** 基础样式：CSS 变量、布局框架、顶栏、按钮、表单、弹层（严格保持原声明顺序） */
import {
  FLOATING_PANE_METRICS,
  THEME_CANVAS_TOKENS,
  THEME_HAIRLINE_TOKENS,
  THEME_PANE_SHADOW_TOKENS,
  THEME_PAPER_STAGE_TOKENS,
  THEME_SURFACE_TOKENS,
} from '../theme-surfaces.js'

const DEFAULT_LIGHT_SURFACE = THEME_SURFACE_TOKENS['default-light']
const DEFAULT_LIGHT_CANVAS = THEME_CANVAS_TOKENS['default-light']
const DEFAULT_LIGHT_PAPER_STAGE = THEME_PAPER_STAGE_TOKENS['default-light']
const DEFAULT_LIGHT_HAIRLINE = THEME_HAIRLINE_TOKENS['default-light']
const DEFAULT_LIGHT_SHADOW = THEME_PANE_SHADOW_TOKENS.light

export const BASE_CSS = `
:root,.sw-root{
  --sw-font-sans:"PingFang SC","Microsoft YaHei UI","Microsoft YaHei",-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;
  --sw-font-mono:"Cascadia Mono",Consolas,"PingFang SC","Microsoft YaHei UI","Microsoft YaHei",ui-monospace,monospace;
  --sw-bg:#ffffff;--sw-card:#fff;--sw-canvas:${DEFAULT_LIGHT_CANVAS};--sw-paper-stage:${DEFAULT_LIGHT_PAPER_STAGE};--sw-pane-side:${DEFAULT_LIGHT_SURFACE.paneSide};--sw-pane-main:${DEFAULT_LIGHT_SURFACE.paneMain};--sw-line:${DEFAULT_LIGHT_SURFACE.line};--sw-hairline:${DEFAULT_LIGHT_HAIRLINE};--sw-card-rad:${FLOATING_PANE_METRICS.cardRadius};--sw-dock-gap:${FLOATING_PANE_METRICS.dockGap};--sw-pane-shadow:${DEFAULT_LIGHT_SHADOW};--sw-ink:#15171c;--sw-ink2:#475569;--sw-mut:#6b7280;--sw-soft:#f8fafc;
  /* Prompt 643：全站 6 组只读药丸/徽标语义色 Token（无硬边框柔和半透明底） */
  --sw-pill-neutral-bg:rgba(15,23,42,.055);--sw-pill-neutral-fg:var(--sw-ink2,#475569);
  --sw-pill-blue-bg:rgba(37,99,235,.10);--sw-pill-blue-fg:#1d4ed8;
  --sw-pill-green-bg:rgba(5,150,105,.10);--sw-pill-green-fg:#047857;
  --sw-pill-amber-bg:rgba(217,119,6,.11);--sw-pill-amber-fg:#b45309;
  --sw-pill-red-bg:rgba(220,38,38,.10);--sw-pill-red-fg:#b91c1c;
  --sw-pill-purple-bg:rgba(124,58,237,.10);--sw-pill-purple-fg:#6d28d9;
  --sw-pill-text-cap:6em;
  --sw-accent:#2563eb;
  /* Prompt 117 / Prompt 120：全站三类操作按钮、多列齐平高度与状态切换分段控件 Token */
  --sw-pri-bg:#2563eb;--sw-pri-hov:#1d4ed8;
  --sw-danger-bg:#dc2626;--sw-danger-hov:#b91c1c;
  --sw-pane-hd-h:48px;
  --sw-seg-bg:#f1f5f9;--sw-seg-pad:2px;--sw-seg-rad:8px;--sw-seg-fg:#64748b;--sw-seg-on-bg:#ffffff;--sw-seg-on-fg:#0f172a;--sw-seg-on-shadow:0 1px 2px rgba(15,23,42,.08);--sw-seg-item-rad:6px;
  /* Task O：全站基础按钮去蓝框蓝字，统一中性白底浅灰框 + 深板岩灰字；禁用态柔和浅灰 opacity: .48 */
  --sw-btn-bg:#ffffff;--sw-btn-bd:#e2e8f0;--sw-btn-fg:#334155;
  --sw-btn-hov-bg:#f8fafc;--sw-btn-hov-bd:#cbd5e1;--sw-btn-hov-fg:#0f172a;
  --sw-btn-on-bg:#eff6ff;--sw-btn-on-fg:#1d4ed8;--sw-btn-on-bd:#2563eb;
  --sw-btn-on-shadow:none;
  --sw-btn-off-bg:#f1f5f9;--sw-btn-off-bd:#e2e8f0;--sw-btn-off-fg:#94a3b8;
  --sw-pending:#737b88;--sw-writing:#1d4ed8;--sw-review:#7c3aed;--sw-done:#047857;--sw-blocked:#b91c1c;--sw-rework:#b45309;
  /* 控件统一口径：顶栏入口按钮与看板工具条同高同字号（改这一处，两行一起变） */
  --sw-ctl-h:32px;--sw-ctl-fs:13px;
  /* 双栏顶部共享高度真源：左侧控制岛统计栏（.sw-left-ctrl-island > .sw-stats）与右侧详情顶栏（.sw-panel-h）统一对齐 54px，第二行工具栏与右侧融合副栏统一对齐 42px */
  --sw-top-h:54px;
  --sw-subhead-h:42px;
  /* 工具栏统一等高规范：主顶栏/弹窗顶栏 32px，紧凑二级工具栏 28px，统一间隙 6px */
  --sw-bar-h:32px;--sw-subbar-h:28px;--sw-bar-gap:6px;
  /* Prompt 229：首页与项目工作台共享顶栏尺寸 Token（单一数据源，切屏像素级齐平） */
  --sw-topbar-h:52px;--sw-topbtn-h:34px;--sw-topbtn-fs:13.5px;--sw-topbtn-ico:15px;--sw-topbtn-gap:5px;--sw-topbtn-rad:8px;
  /* 统一悬浮工具栏设计规范（正文 blockeditor 与封面 coverblock 共用白底浅色轻阴影胶囊） */
  --sw-flt-bg:#ffffff;--sw-flt-bd:#e2e8f0;--sw-flt-shadow:0 4px 14px rgba(15,23,42,.10);--sw-flt-radius:8px;
  --sw-flt-btn-h:26px;--sw-flt-fs:12px;--sw-flt-active-outline:1.5px solid rgba(37,99,235,.4);
}
.sw-root{
  color:var(--sw-ink);background:var(--sw-bg);height:100%;display:flex;flex-direction:column;
  font-family:var(--sw-font-sans);-webkit-font-smoothing:auto;-moz-osx-font-smoothing:auto;font-size:14.5px;line-height:1.6;overflow:hidden;
  /* v0.15.0：面板跟着宿主给多宽就多宽 —— 宿主把插槽排成 flex 时，width:auto 会缩成内容宽，
     右侧留一大片空白；显式 100% + min-width:0 + border-box 才不会缩。 */
  width:100%;min-width:0;box-sizing:border-box;
  container-type:inline-size;container-name:sw-root;
}
.sw-root button,.sw-root input,.sw-root textarea,.sw-root select{font-family:inherit}
.sw-body{flex:1;min-height:0;display:flex;flex-direction:column;width:100%;min-width:0;background:var(--sw-canvas);container-type:inline-size;container-name:sw-body}
.sw-top-island{flex:none;margin:var(--sw-dock-gap,8px) var(--sw-dock-gap,8px) 0 var(--sw-dock-gap,8px);background:var(--sw-pane-main);border-radius:var(--sw-card-rad,12px);border:1px solid var(--sw-hairline);box-shadow:var(--sw-pane-shadow);overflow:visible;position:relative;z-index:8;box-sizing:border-box}
.sw-body.sw-im-docked>.sw-top-island{margin-left:calc(var(--sw-dock-gap,8px) + var(--sw-im-dock-reserve-l,0px));margin-right:calc(var(--sw-dock-gap,8px) + var(--sw-im-dock-reserve-r,0px))}
.sw-body.sw-im-docked>.sw-mid{padding-left:calc(var(--sw-dock-gap,8px) + var(--sw-im-dock-reserve-l,0px));padding-right:calc(var(--sw-dock-gap,8px) + var(--sw-im-dock-reserve-r,0px));box-sizing:border-box}
.sw-body.sw-im-docked:not(.sw-detail-expanded)>.sw-mid>.sw-detail{max-width:calc(100% - 260px)}
.sw-body.sw-im-docked:not(.sw-detail-expanded)>.sw-mid>.sw-left{min-width:240px}
.sw-body.sw-im-docked .sw-left-ctrl-island .sw-workhead{padding:2px 8px 3px}
.sw-body.sw-im-docked .sw-left .sw-toolbar{gap:6px}
.sw-body.sw-im-docked .sw-left .sw-toolbar .sw-mini{padding:0 7px}
.sw-root.sw-has-im-dock .sw-entry,[data-sw-im-dock="1"] .sw-entry{padding-left:calc(var(--sw-dock-gap,8px) + var(--sw-im-dock-reserve-l,0px));padding-right:calc(var(--sw-dock-gap,8px) + var(--sw-im-dock-reserve-r,0px));box-sizing:border-box}
.sw-mid{position:relative;flex:1;min-height:0;display:flex;flex-direction:row;width:100%;min-width:0;background:var(--sw-canvas);padding:var(--sw-dock-gap,8px);box-sizing:border-box}
.sw-mid.is-swapped{flex-direction:row-reverse}
.sw-mid.is-swapped>.sw-detail{border:1px solid var(--sw-hairline)}
/* Prompt 605：详情栏顶栏 .sw-panel-h 取消 is-swapped 反转，始终保持左标题 + 右核心动作自然阅读动线 */
/* Prompt 258：左目录右详情布局下，桌面端「生成内容」卡片头同步镜像对齐 */
.sw-mid.is-swapped>.sw-detail .sw-block-art>.sw-block-h{flex-direction:row-reverse}
.sw-mid.is-swapped>.sw-detail .sw-art-acts-scroll{margin-left:0;margin-right:auto}
.sw-mid.is-swapped>.sw-detail .sw-art-acts{justify-content:flex-start}
.sw-mid.is-swapped>.sw-detail .sw-art-titlewrap{align-items:flex-end;text-align:right}
.sw-mid.is-swapped>.sw-detail .sw-art-titlewrap .sw-art-submeta{justify-content:flex-end}
.sw-main{position:relative;flex:1;min-height:0;min-width:0;display:flex;flex-direction:column;container-type:inline-size;container-name:sw-main}
/* 两栏（Prompt 585）：.sw-left 退为透明列容器，内部 .sw-main 以统一 8px 呼吸缝承载上方控制台浮岛与下方纯净目录树浮岛 */
.sw-left{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;background:transparent;border:none;border-radius:0;box-shadow:none;overflow:visible;box-sizing:border-box}
.sw-left>.sw-main{gap:var(--sw-dock-gap,8px)}
.sw-left-ctrl-island{flex:none;display:flex;flex-direction:column;background:var(--sw-pane-main);border-radius:var(--sw-card-rad,12px);border:1px solid var(--sw-hairline);box-shadow:var(--sw-pane-shadow);overflow:hidden;box-sizing:border-box}
.sw-left-ctrl-island>.sw-stats{margin:0;padding:5px 6px 4px;min-height:var(--sw-top-h);background:transparent;border:none;border-radius:0;box-shadow:none;border-bottom:1px solid var(--sw-hairline);box-sizing:border-box}
.sw-left-ctrl-island .sw-workhead{padding:2px 10px 3px;min-height:var(--sw-subhead-h);box-sizing:border-box;display:flex;align-items:center;border-bottom:none}
.sw-left-tree-island{flex:1;min-height:0;min-width:0;display:flex;flex-direction:column;background:var(--sw-pane-main);border-radius:var(--sw-card-rad,12px);border:1px solid var(--sw-hairline);box-shadow:var(--sw-pane-shadow);overflow:hidden;box-sizing:border-box}
.sw-left-tree-island .sw-runbar,.sw-left-tree-island .sw-depsbar{margin:8px 10px 2px}
.sw-left-tree-island .sw-runbar+.sw-depsbar{margin-top:6px}
.sw-left-tree-island .sw-canvas{padding:10px 12px calc(18px + env(safe-area-inset-bottom, 0px))}
.sw-detail{flex:0 0 auto;width:clamp(560px,58vw,1100px);max-width:calc(100% - 360px);min-width:360px;min-height:0;display:flex;flex-direction:column;background:var(--sw-pane-main);border-radius:var(--sw-card-rad,12px);border:1px solid var(--sw-hairline);box-shadow:var(--sw-pane-shadow);overflow:hidden;box-sizing:border-box;container-type:inline-size;container-name:sw-detail}
/* 常驻详情栏里的面板：铺满整列、不要浮层的边框/阴影/滑入动画。
   v0.15.0 修：以前这条写在基础 .sw-panel 之前，被后面的 width:min(320px,86%) 反盖掉，
   于是 620px 宽的详情栏里只坐着 320px 的卡片，右边一大片空白 —— 这才是"右侧留白"的一半来源。 */
.sw-detail>.sw-panel{width:100%;min-width:0;border-left:none;border-right:none;box-shadow:none;animation:none;flex:1;min-height:0}
/* Prompt 597：右侧节点详情独立双浮岛（与左侧双浮岛上/中/下三道水平线像素级对齐，封面与空态保持单浮岛不受影响） */
.sw-detail.is-dual-islands,
.sw-mid.is-swapped>.sw-detail.is-dual-islands,
.sw-body.sw-detail-expanded .sw-detail.is-dual-islands,
.sw-body.sw-mode-tablet.sw-tablet-expanded .sw-detail.is-dual-islands{background:transparent;border:none;border-radius:0;box-shadow:none;overflow:visible}
.sw-detail.is-dual-islands>.sw-panel{background:transparent;overflow:visible;gap:var(--sw-dock-gap,8px)}
.sw-detail-ctrl-island{flex:none;display:flex;flex-direction:column;min-width:0}
.sw-detail-body-island{flex:1;min-height:0;min-width:0;display:flex;flex-direction:column}
.sw-detail.is-dual-islands .sw-detail-ctrl-island{background:var(--sw-pane-main);border-radius:var(--sw-card-rad,12px);border:1px solid var(--sw-hairline);box-shadow:var(--sw-pane-shadow);overflow:hidden;box-sizing:border-box}
.sw-detail.is-dual-islands .sw-detail-ctrl-island .sw-panel-subh{border-bottom:none}
.sw-detail.is-dual-islands .sw-detail-body-island{background:var(--sw-pane-main);border-radius:var(--sw-card-rad,12px);border:1px solid var(--sw-hairline);box-shadow:var(--sw-pane-shadow);overflow:hidden;box-sizing:border-box}
.sw-detail-empty{padding:18px 14px;font-size:13.5px;line-height:1.75;color:var(--sw-mut)}
.sw-detail-jump{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
/* Prompt 565：详情栏与目录间隐形呼吸缝隙 + 悬停居中胶囊拖拽柄 */
.sw-dragh{flex:0 0 var(--sw-dock-gap,8px);cursor:col-resize;position:relative;z-index:2;background:transparent;touch-action:none}
.sw-dragh::after{content:'';position:absolute;top:50%;bottom:auto;height:${FLOATING_PANE_METRICS.handleHeight};transform:translateY(-50%);left:2px;width:${FLOATING_PANE_METRICS.handleWidth};border-radius:999px;background:transparent;transition:background-color .14s ease,opacity .14s ease}
.sw-dragh:hover::after,.sw-dragh:active::after{background:var(--sw-btn-on-bd);opacity:.85}
/* 布局诊断徽标（默认不显示；localStorage['sw-debug']='1' 或 URL 带 ?swdebug=1 才出现） */
.sw-probe{font:12px/1.5 var(--sw-font-mono);padding:1px 6px;border:1px dashed #93b4fb;border-radius:5px;background:#eff6ff;color:#1e40af;cursor:pointer;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:none}
/* 整页打开时不要拉成一整屏宽：头部/统计都收在 1180px 内居中 */
.sw-scroll{flex:1;min-height:0;overflow:auto}

/* 头部（Prompt 566：项目工作台顶栏与页签条合包在 .sw-top-island 悬浮岛内，透明背景无缝融合） */
.sw-head{width:100%;box-sizing:border-box;min-height:var(--sw-topbar-h);padding:9px 16px 8px;border-bottom:1px solid var(--sw-hairline);background:var(--sw-pane-main);flex:none;position:relative;z-index:8}
.sw-top-island>.sw-head{background:transparent;border-bottom:none;padding:6px 12px;min-height:46px}
.sw-top-island>.sw-head .sw-h1-scroll-wrap{--sw-hscroll-bg:var(--sw-pane-main)}
/* 项目页签（R15 / Prompt 566）：居于顶部悬浮岛下方，仅以极淡细线与顶栏轻隔 */
.sw-proj{display:flex;flex-direction:column;height:100%;min-height:0}
.sw-tabbar{display:flex;align-items:center;gap:8px;padding:4px 12px 6px;background:transparent;border-bottom:none;flex:none;min-width:0;font-family:var(--sw-font-sans)}
.sw-top-island>.sw-tabbar{background:transparent;border-top:1px solid var(--sw-hairline);border-bottom:none;padding:5px 10px 6px}
.sw-tablist{display:flex;align-items:center;gap:5px;min-width:0;overflow-x:auto;overflow-y:hidden;padding:1px 4px;scrollbar-width:none;scroll-behavior:smooth}
.sw-tablist::-webkit-scrollbar{display:none}
.sw-tablist.can-right{-webkit-mask-image:linear-gradient(to right,#000 0%,#000 calc(100% - 26px),transparent 100%);mask-image:linear-gradient(to right,#000 0%,#000 calc(100% - 26px),transparent 100%)}
.sw-tablist.can-left{-webkit-mask-image:linear-gradient(to right,transparent 0%,#000 26px,#000 100%);mask-image:linear-gradient(to right,transparent 0%,#000 26px,#000 100%)}
.sw-tablist.can-left.can-right{-webkit-mask-image:linear-gradient(to right,transparent 0%,#000 26px,#000 calc(100% - 26px),transparent 100%);mask-image:linear-gradient(to right,transparent 0%,#000 26px,#000 calc(100% - 26px),transparent 100%)}
.sw-tab{position:relative;display:flex;align-items:center;gap:6px;flex:0 0 auto;min-width:108px;max-width:210px;height:29px;padding:0 6px 0 10px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--sw-ink2,#475569);cursor:pointer;font-size:13px;user-select:none;transition:background-color .12s,border-color .12s,color .12s,opacity .12s}
.sw-tab:hover{background:rgba(15,23,42,.05);border-color:transparent;color:#0f172a}
.sw-tab.on{background:rgba(37,99,235,.08);color:#1d4ed8;border-color:transparent;font-weight:600;box-shadow:none}
.sw-tab.dragging{opacity:.45}
.sw-tab.drop-before::before,.sw-tab.drop-after::after{content:'';position:absolute;top:3px;bottom:3px;width:2px;border-radius:2px;background:#2563eb;pointer-events:none;z-index:2}
.sw-tab.drop-before::before{left:-4px}
.sw-tab.drop-after::after{right:-4px}
.sw-tab-n{flex:1 1 auto;min-width:48px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-tab-p{font-size:11.5px;font-weight:500;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums;flex:none}
.sw-tab.on .sw-tab-p{color:#3b82f6}
.sw-tab-run{width:7px;height:7px;border-radius:50%;background:#22c55e;flex:none;box-shadow:0 0 0 3px rgba(34,197,94,.16);animation:sw-pulse 1.5s ease-in-out infinite}
@keyframes sw-pulse{0%,100%{opacity:1}50%{opacity:.35}}
.sw-nav-ico-wrap{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:none;line-height:0;vertical-align:middle}
.sw-nav-ico-wrap>svg{display:block;flex:none}
.sw-nav-ico-dot{position:absolute;top:-2px;right:-2px;width:7px;height:7px;border-radius:999px;pointer-events:none;box-sizing:border-box;border:1.5px solid var(--sw-pane-side,#ffffff)}
.sw-nav-ico-dot.is-run{background:#22c55e;box-shadow:0 0 0 2.5px rgba(34,197,94,.28);animation:sw-pulse 1.5s ease-in-out infinite}
.sw-nav-ico-dot.is-approval{background:#f59e0b;box-shadow:0 0 0 2.5px rgba(245,158,11,.34);animation:sw-pulse 1.15s ease-in-out infinite}
.sw-nav-trail{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;font-size:11px;font-weight:600;line-height:1;font-variant-numeric:tabular-nums;pointer-events:none;box-sizing:border-box;flex:none}
.sw-nav-trail.is-run{background:rgba(34,197,94,.16);color:#15803d}
.sw-nav-trail.is-approval{background:rgba(245,158,11,.18);color:#b45309}
@keyframes sw-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}
.sw-spin{display:inline-block;width:13px;height:13px;border:2px solid rgba(29,78,216,.24);border-top-color:#1d4ed8;border-radius:50%;animation:sw-spin .75s linear infinite;flex:none}
.sw-btn.pri .sw-spin{border-color:rgba(255,255,255,.35);border-top-color:#fff}
/* 关闭页签：平时弱化，悬停或激活时显现，减少一整排 × 的视觉杂乱 */
.sw-tab-x{border:none;background:none;color:#8b909a;cursor:pointer;font-size:13px;line-height:1;padding:2px 5px;border-radius:5px;flex:none;opacity:.25;transition:opacity .12s,background-color .12s,color .12s}
.sw-tab:hover .sw-tab-x,.sw-tab.on .sw-tab-x{opacity:1}
.sw-tab-x:hover{background:#dbe2ea;color:#0f172a}
.sw-tab.on .sw-tab-x:hover{background:#dbeafe;color:#1d4ed8}
.sw-tabbar-r{display:flex;align-items:center;gap:6px;flex:none}
.sw-tabbar-cur{display:none}
.sw-taball-lbl-short{display:none}
.sw-tabonly{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:8px;border:1px solid transparent;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12.5px;cursor:pointer;flex:none;white-space:nowrap;transition:background-color .12s,border-color .12s,color .12s}
.sw-tabonly:hover{background:rgba(15,23,42,.05);border-color:transparent;color:#0f172a}
.sw-tabonly.on{background:rgba(37,99,235,.09);border-color:transparent;color:#1d4ed8;font-weight:500;box-shadow:none}
.sw-tabonly-dot{width:6px;height:6px;border-radius:50%;background:#3b82f6;flex:none}
.sw-tabdrop{position:fixed;z-index:1200;width:330px;max-width:90vw;background:#fff;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 12px 32px rgba(15,23,42,.18);display:flex;flex-direction:column;overflow:hidden;font-family:var(--sw-font-sans)}
.sw-tabdrop-hd{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-bottom:1px solid #eef2f7;background:#f8fafc}
.sw-tabdrop-seg{display:grid;grid-template-columns:1fr 1fr;gap:2px;padding:var(--sw-seg-pad,2px);border-radius:var(--sw-seg-rad,8px);background:var(--sw-seg-bg,#f1f5f9);box-sizing:border-box}
.sw-tabdrop-segb{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:26px;padding:0 8px;border:none;border-radius:var(--sw-seg-item-rad,6px);background:transparent;color:var(--sw-seg-fg,#64748b);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background-color .12s,color .12s,box-shadow .12s}
.sw-tabdrop-segb:hover:not(.on):not(.active){background:rgba(255,255,255,.55);color:#0f172a}
.sw-tabdrop-segb.on,.sw-tabdrop-segb.active{background:var(--sw-seg-on-bg,#ffffff);color:var(--sw-seg-on-fg,#0f172a);font-weight:600;box-shadow:var(--sw-seg-on-shadow,0 1px 2px rgba(15,23,42,.08))}
.sw-tabdrop-in{width:100%;height:30px;padding:0 9px;border:1px solid #d1d5db;border-radius:7px;background:#fff;color:#0f172a;font:inherit;font-size:12.5px;box-sizing:border-box}
.sw-tabdrop-in:focus{outline:none;border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.14)}
.sw-tabdrop-list{max-height:360px;overflow-y:auto;padding:4px}
.sw-tabdrop-row{display:flex;align-items:center;gap:8px;width:100%;text-align:left;border:none;background:transparent;padding:7px 9px;border-radius:7px;cursor:pointer;font:inherit;color:#0f172a;box-sizing:border-box;min-width:0}
.sw-tabdrop-row:hover{background:#f1f5f9}
.sw-tabdrop-row.on{background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-tabdrop-rmain{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.sw-tabdrop-rn{font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-tabdrop-rs{font-size:11.5px;font-weight:400;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-tabdrop-hid{font-size:10.5px;font-weight:500;color:var(--sw-mut,#64748b);background:#f1f5f9;border:1px solid #e2e8f0;border-radius:4px;padding:0 5px;flex:none}
.sw-tabdrop-empty{padding:18px 12px;text-align:center;font-size:12.5px;color:var(--sw-mut,#64748b)}
/* v0.17.1：标题居中、返回靠最右 —— 用三栏 grid（左动作 1fr / 中间 auto / 右返回 1fr），flex 做不到真居中 */
.sw-h1{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:8px}
.sw-h1.sw-h1-proj{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:nowrap;min-height:var(--sw-topbtn-h);min-width:0}
/* Prompt 596：极简单行顶栏悬浮岛（左返回+内嵌多页签区，右高频出稿+「更多 ▾」聚合菜单） */
.sw-h1-tabs-zone{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:6px}
.sw-h1-tabs-zone>.sw-tabbar{flex:1 1 auto;min-width:0;padding:0;border:none;background:transparent;gap:6px}
.sw-h1-tabs-zone>.sw-tabbar .sw-tablist{flex:0 1 auto;min-width:0;max-width:100%;padding:1px 2px}
.sw-h1-tabs-zone>.sw-tabbar>.sw-grow{display:none}
.sw-h1-tabs-zone>.sw-tabbar .sw-tabbar-r{flex:none}
.sw-h1-right-acts{flex:none;display:inline-flex;align-items:center;gap:6px}
.sw-h1-right-acts .sw-h1-sep{margin:0 2px}
.sw-h1-right-acts .sw-h1-pri-dock{margin-left:0}
.sw-h1-more-wrap{position:relative;display:inline-flex;align-items:center;flex:none}
.sw-h1.sw-h1-proj .sw-h1-more-btn{gap:5px;padding:0 9px}
.sw-h1.sw-h1-proj .sw-h1-more-btn.on{background:rgba(15,23,42,.07);color:#0f172a}
.sw-h1-more-badge{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 5px;border-radius:999px;background:#fef3c7;color:#b45309;font-size:11px;font-weight:700;line-height:1;font-variant-numeric:tabular-nums;box-sizing:border-box}
.sw-h1-more-dot{width:7px;height:7px;border-radius:50%;flex:none;background:#f59e0b}
.sw-h1-more-dot.is-warn{background:#f59e0b;box-shadow:0 0 0 2px rgba(245,158,11,.22)}
.sw-h1-more-dot.is-info{background:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,.20)}
.sw-h1-more-dot.is-ok{background:#22c55e}
@keyframes sw-h1-more-in{from{opacity:0;transform:translateY(-4px) scale(.97)}to{opacity:1;transform:translateY(0) scale(1)}}
.sw-h1-more-pop{position:fixed;z-index:115;display:flex;flex-direction:column;gap:2px;padding:6px;background:var(--sw-pane-main,#ffffff);color:var(--sw-ink,#15171c);border:1px solid var(--sw-hairline,rgba(15,23,42,.10));border-radius:12px;box-shadow:0 16px 40px rgba(15,23,42,.16),0 4px 12px rgba(15,23,42,.08);overflow-y:auto;overscroll-behavior:contain;box-sizing:border-box;font-family:var(--sw-font-sans);animation:sw-h1-more-in 140ms ease-out both}
.sw-h1-more-sec{padding:5px 10px 3px;font-size:11.5px;font-weight:600;color:var(--sw-mut,#64748b);letter-spacing:.02em;user-select:none}
.sw-h1-more-sep{height:1px;background:var(--sw-hairline,rgba(15,23,42,.08));margin:4px 6px;flex:none}
.sw-h1-more-item{display:flex;align-items:center;gap:9px;width:100%;min-height:33px;padding:5px 10px;border:none;border-radius:7px;background:transparent;color:#1e293b;font:inherit;font-size:13px;font-weight:500;text-align:left;cursor:pointer;white-space:nowrap;box-sizing:border-box;transition:background-color .12s,color .12s}
.sw-h1-more-item:hover:not(:disabled){background:#f1f5f9;color:#0f172a}
.sw-h1-more-item:disabled{opacity:.45;cursor:not-allowed;color:#94a3b8}
.sw-h1-more-ico{width:15px;height:15px;flex:none;color:var(--sw-ink2,#475569)}
.sw-h1-more-item:hover:not(:disabled) .sw-h1-more-ico{color:#0f172a}
.sw-h1-more-item-lbl{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.sw-h1-more-kbd{font-size:11.5px;font-family:var(--sw-font-mono);color:#94a3b8;flex:none}
.sw-h1-more-hint{font-size:12px;font-weight:400;color:var(--sw-mut,#64748b);flex:none}
.sw-h1-more-hint.is-warn{color:#b45309;font-weight:500}
.sw-h1-more-hint.is-info{color:#2563eb;font-weight:500}
.sw-h1-more-deliv-fallback{display:none}
.sw-h1-more-theme-row{display:flex;align-items:center;gap:9px;min-height:34px;padding:4px 10px;color:#1e293b;font-size:13px;font-weight:500;box-sizing:border-box}
.sw-h1-more-theme-seg{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:7px;background:var(--sw-seg-bg,#f1f5f9);flex:none}
.sw-h1-more-theme-opt{display:inline-flex;align-items:center;justify-content:center;height:24px;padding:0 8px;border:none;border-radius:5px;background:transparent;color:var(--sw-seg-fg,#64748b);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background-color .12s,color .12s,box-shadow .12s}
.sw-h1-more-theme-opt:hover:not(.on){color:#0f172a}
.sw-h1-more-theme-opt.on{background:var(--sw-seg-on-bg,#ffffff);color:var(--sw-seg-on-fg,#0f172a);font-weight:600;box-shadow:var(--sw-seg-on-shadow,0 1px 2px rgba(15,23,42,.08))}
.sw-h1.sw-h1-proj .sw-h1-scroll-wrap{position:relative;flex:1 1 auto;min-width:0;display:flex;align-items:center;overflow:hidden;--sw-hscroll-bg:var(--sw-pane-main,#ffffff)}
.sw-h1.sw-h1-proj .sw-h1-scroll{flex:1 1 auto;min-width:0;width:100%;display:flex;align-items:center;gap:4px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none}
.sw-h1.sw-h1-proj .sw-h1-scroll::-webkit-scrollbar{display:none}
.sw-h1.sw-h1-proj .sw-h1-acts{gap:4px;flex:none;min-width:0;flex-wrap:nowrap}
.sw-h1.sw-h1-proj .sw-h1-pri-dock{flex:none;display:inline-flex;align-items:center;margin-left:6px}
.sw-h1.sw-h1-proj .sw-h1-mid{flex:none;justify-self:auto;margin-left:12px}
.sw-body.sw-im-docked .sw-h1.sw-h1-proj .sw-h1-mid{display:none}
.sw-h1.sw-h1-proj .sw-title{font-size:18px;letter-spacing:.4px}
.sw-h1.sw-h1-proj .sw-h1-sep{display:inline-block;width:1px;height:16px;background:var(--sw-hairline);margin:0 8px;flex:none}
.sw-h1.sw-h1-proj .sw-h1-ico{width:var(--sw-topbtn-ico);height:var(--sw-topbtn-ico);flex:none;stroke:currentColor;fill:none;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
.sw-h1.sw-h1-proj .sw-h1-nav,.sw-h1.sw-h1-proj .sw-h1-tool,.sw-h1.sw-h1-proj .sw-h1-sub,.sw-h1.sw-h1-proj .sw-h1-pri{display:inline-flex;align-items:center;justify-content:center;gap:var(--sw-topbtn-gap);height:var(--sw-topbtn-h);min-height:var(--sw-topbtn-h);padding:0 10px;border:1px solid transparent;border-radius:var(--sw-topbtn-rad);font-family:inherit;font-size:var(--sw-topbtn-fs);font-weight:500;line-height:1;white-space:nowrap;cursor:pointer;box-sizing:border-box;box-shadow:none;transition:background-color .12s,border-color .12s,color .12s}
.sw-h1.sw-h1-proj .sw-h1-nav{background:transparent;border:1px solid transparent;color:#334155;font-weight:500}
.sw-h1.sw-h1-proj .sw-h1-nav:hover:not(:disabled){background:rgba(15,23,42,.05);border-color:transparent;color:#0f172a}
.sw-h1.sw-h1-proj .sw-h1-nav:active:not(:disabled){background:rgba(15,23,42,.09);border-color:transparent}
.sw-h1.sw-h1-proj .sw-h1-tool{background:transparent;color:#334155}
.sw-h1.sw-h1-proj .sw-h1-tool:hover:not(:disabled){background:#f1f5f9;color:#0f172a}
.sw-h1.sw-h1-proj .sw-h1-tool:active:not(:disabled){background:#e2e8f0}
.sw-h1-cloud-ic,.sw-h1.sw-h1-proj .sw-h1-cloud-ic{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:16px}
.sw-h1.sw-h1-proj .sw-h1-theme-lbl{white-space:nowrap}
.sw-theme-wrap{position:relative;display:inline-flex;align-items:center;flex:none}
.sw-h1.sw-h1-proj .sw-h1-theme.on,.sw-home-navbtn.sw-theme-trigger.on{background:#f1f5f9;color:#0f172a}
.sw-theme-menu{position:fixed;z-index:112;min-width:224px;padding:5px;background:#ffffff;border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 12px 28px rgba(15,23,42,.14),0 2px 6px rgba(15,23,42,.05);display:flex;flex-direction:column;gap:2px;box-sizing:border-box;font-family:var(--sw-font-sans)}
[data-sw-im-dock="1"] .sw-theme-menu{max-width:calc(100vw - var(--sw-im-dock-w,0px) - 16px)}
.sw-theme-menu.is-abs{position:absolute;top:calc(100% + 6px);right:0}
.sw-theme-item{display:flex;align-items:center;gap:9px;width:100%;min-height:33px;padding:5px 10px;border:none;border-radius:6px;background:transparent;color:#1e293b;font:inherit;font-size:13px;font-weight:450;text-align:left;cursor:pointer;white-space:nowrap;box-sizing:border-box;transition:background-color .12s,color .12s}
.sw-theme-item:hover{background:#f1f5f9;color:#0f172a}
.sw-theme-item.on{background:#f1f5f9;color:#0f172a;font-weight:600}
.sw-theme-item-ic{display:inline-flex;align-items:center;justify-content:center;width:15px;flex:none;color:var(--sw-ink2,#475569)}
.sw-theme-item.on .sw-theme-item-ic{color:#0f172a}
.sw-theme-item-body{flex:1;min-width:0;display:flex;align-items:center;justify-content:space-between;gap:14px}
.sw-theme-item-lbl{flex:none}
.sw-theme-item-sub{font-size:12px;font-weight:400;color:var(--sw-mut,#64748b);flex:none;letter-spacing:.01em}
.sw-theme-item.on .sw-theme-item-sub{color:var(--sw-mut,#64748b);font-weight:400}
.sw-theme-item-chk{width:15px;height:15px;flex:none;display:inline-flex;align-items:center;justify-content:center;color:#2563eb}
.sw-theme-sep{height:1px;background:#e2e8f0;margin:4px 4px}
.sw-theme-grp-hd{padding:4px 10px 2px;font-size:12px;font-weight:500;color:var(--sw-mut,#64748b);user-select:none}
.sw-theme-swatch{width:14px;height:14px;margin:0 .5px;flex:none;display:inline-flex;border-radius:3px;overflow:hidden;border:1px solid rgba(15,23,42,.22);box-sizing:border-box}
.sw-theme-sw-paper{flex:1;height:100%}
.sw-theme-sw-ink{width:4px;height:100%;flex:none}
.sw-h1.sw-h1-proj .sw-rev-btn-badge{min-width:18px;height:18px;padding:0 6px;font-size:12px}
.sw-h1.sw-h1-proj .sw-h1-sub{background:transparent;border:1px solid transparent;color:#334155}
.sw-h1.sw-h1-proj .sw-h1-sub:hover:not(:disabled){background:rgba(15,23,42,.05);border-color:transparent;color:#0f172a}
.sw-h1.sw-h1-proj .sw-h1-sub:active:not(:disabled){background:rgba(15,23,42,.09);border-color:transparent}
.sw-h1.sw-h1-proj .sw-h1-sub+.sw-h1-pri{margin-left:6px}
.sw-h1.sw-h1-proj .sw-h1-pri{background:var(--sw-pri-bg);border:1px solid var(--sw-pri-bg);color:#fff;font-weight:600;padding:0 14px;box-shadow:none}
.sw-h1.sw-h1-proj .sw-h1-pri:hover:not(:disabled){background:var(--sw-pri-hov);border-color:var(--sw-pri-hov);box-shadow:none}
.sw-h1.sw-h1-proj .sw-h1-pri:active:not(:disabled){background:#1e40af;border-color:#1e40af;box-shadow:none}
.sw-h1.sw-h1-proj .sw-h1-tool:disabled,.sw-h1.sw-h1-proj .sw-h1-sub:disabled,.sw-h1.sw-h1-proj .sw-h1-pri:disabled{background:#f1f5f9;border-color:var(--sw-btn-off-bd);color:#94a3b8;box-shadow:none;cursor:not-allowed}
.sw-narrow .sw-h1.sw-h1-proj{gap:6px}
.sw-narrow .sw-h1.sw-h1-proj .sw-h1-acts{flex:none;gap:2px}
.sw-narrow .sw-h1.sw-h1-proj .sw-h1-sep{margin:0 4px}
.sw-narrow .sw-h1.sw-h1-proj .sw-h1-ico{width:14px;height:14px}
.sw-narrow .sw-h1.sw-h1-proj .sw-h1-nav,.sw-narrow .sw-h1.sw-h1-proj .sw-h1-tool,.sw-narrow .sw-h1.sw-h1-proj .sw-h1-sub{padding:0 8px;font-size:13px;gap:4px}
.sw-narrow .sw-h1.sw-h1-proj .sw-h1-pri{padding:0 11px;font-size:13px;gap:4px}
.sw-narrow .sw-h1.sw-h1-proj .sw-h1-sub+.sw-h1-pri{margin-left:2px}
.sw-narrow .sw-h1.sw-h1-proj .sw-h1-mid{display:none}
/* 平板 / 窄屏桌面窗口防遮挡：隐藏右侧装饰标题、紧凑按钮间距并将「配套材料 / 合稿」固定在顶栏右侧 */
@media (max-width:1280px){
  .sw-h1.sw-h1-proj{gap:6px}
  .sw-h1.sw-h1-proj .sw-h1-acts{flex:none;gap:2px}
  .sw-h1.sw-h1-proj .sw-h1-sep{margin:0 4px}
  .sw-h1.sw-h1-proj .sw-h1-ico{width:14px;height:14px}
  .sw-h1.sw-h1-proj .sw-h1-nav,.sw-h1.sw-h1-proj .sw-h1-tool,.sw-h1.sw-h1-proj .sw-h1-sub{padding:0 8px;font-size:13px;gap:4px}
  .sw-h1.sw-h1-proj .sw-h1-pri{padding:0 11px;font-size:13px;gap:4px}
  .sw-h1.sw-h1-proj .sw-h1-sub+.sw-h1-pri{margin-left:2px}
  .sw-h1.sw-h1-proj .sw-h1-mid{display:none}
}
@container sw-body (max-width:1080px){
  .sw-h1.sw-h1-proj{gap:6px}
  .sw-h1.sw-h1-proj .sw-h1-acts{flex:none;gap:2px}
  .sw-h1.sw-h1-proj .sw-h1-sep{margin:0 4px}
  .sw-h1.sw-h1-proj .sw-h1-ico{width:14px;height:14px}
  .sw-h1.sw-h1-proj .sw-h1-nav,.sw-h1.sw-h1-proj .sw-h1-tool,.sw-h1.sw-h1-proj .sw-h1-sub{padding:0 8px;font-size:13px;gap:4px}
  .sw-h1.sw-h1-proj .sw-h1-pri{padding:0 11px;font-size:13px;gap:4px}
  .sw-h1.sw-h1-proj .sw-h1-sub+.sw-h1-pri{margin-left:2px}
  .sw-h1.sw-h1-proj .sw-h1-mid{display:none}
}
.sw-h1-sep{display:inline-block;width:1px;height:16px;background:#e2e8f0;margin:0 4px;flex:none}
.sw-h1-acts{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.sw-h1-mid{display:flex;align-items:center;gap:8px;justify-self:center;min-width:0}
/* 2026-11-24（老板：场景名换到第二行）：场景编辑标题两行 —— 标题一行、场景名/未保存一行 */
.sw-h1-end{display:flex;align-items:center;gap:6px;justify-content:flex-end;min-width:0;flex-wrap:wrap}
.sw-title{font-size:22.5px;font-weight:700;letter-spacing:.6px;white-space:nowrap}
.sw-title-btn{background:transparent;border:none;padding:2px 6px;margin:-2px -6px;border-radius:6px;color:inherit;font-family:inherit;line-height:inherit;cursor:pointer;transition:color .12s,background-color .12s}
.sw-title-btn:hover{color:var(--sw-accent);background:#f1f5f9}
.sw-title-btn:active{background:#e2e8f0}
.sw-title-btn:focus-visible{outline:2px solid var(--sw-accent);outline-offset:2px}
.sw-rev{font-size:12px;color:var(--sw-mut);border:1px solid var(--sw-line);border-radius:5px;padding:0 5px}
.sw-grow{flex:1}
/* 共用悬浮工具栏（正文直编 / 封面直编统一视觉标准：居中防超界） */
.sw-flt-bar{position:absolute;left:50%;transform:translateX(calc(-50% + var(--sw-bar-shift,0px)));bottom:calc(100% + 8px);z-index:25;display:inline-flex;align-items:center;gap:2px;flex-wrap:wrap;width:max-content;max-width:min(880px,calc(100vw - 24px));min-height:32px;padding:2px 5px;background:var(--sw-flt-bg);color:var(--sw-ink);border:1px solid var(--sw-flt-bd);border-radius:var(--sw-flt-radius);box-shadow:var(--sw-flt-shadow);font-family:var(--sw-font-sans);font-size:var(--sw-flt-fs);font-weight:400;line-height:1.2;text-indent:0;box-sizing:border-box}
.sw-flt-bar.flip-below{bottom:auto;top:calc(100% + 8px)}
.sw-flt-bar.align-right{left:auto;right:0;transform:none}
.sw-flt-dropwrap{position:relative;display:inline-flex;align-items:center}
.sw-flt-dropmenu{position:absolute;left:0;top:calc(100% + 4px);z-index:40;min-width:144px;max-width:min(360px,calc(100vw - 16px));max-height:min(360px,60vh);overflow-y:auto;overscroll-behavior:contain;padding:5px;background:#ffffff;color:var(--sw-ink,#15171c);border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 8px 24px rgba(15,23,42,.14);display:flex;flex-direction:column;gap:2px;box-sizing:border-box;font-family:var(--sw-font-sans);font-size:var(--sw-flt-fs,12px);line-height:1.35}
.sw-flt-dropmenu.sw-tb-selmenu{border-radius:10px;padding:5px}
.sw-flt-dropmenu.right{left:auto;right:0}
.sw-flt-drop-sec{font-size:11px;font-weight:600;color:var(--sw-mut,#64748b);padding:4px 8px 2px;letter-spacing:.2px;user-select:none;flex:none}
.sw-flt-drop-sep{height:1px;background:#e2e8f0;margin:3px 2px;flex:none}
.sw-flt-dropmenu .sw-flt-btn,.sw-flt-dropmenu .sw-cov-edbtn,.sw-flt-dropmenu .sw-be-btn{justify-content:flex-start;width:100%;padding:0 8px;flex:none}
.sw-tb-selbtn{display:inline-flex;align-items:center;justify-content:space-between;gap:4px;height:var(--sw-flt-btn-h,26px);padding:0 6px;border:1px solid #e2e8f0;border-radius:6px;background:#ffffff;color:var(--sw-ink,#15171c);font:inherit;font-size:var(--sw-flt-fs,12px);line-height:1;cursor:pointer;white-space:nowrap;box-sizing:border-box;min-width:0;max-width:136px}
.sw-tb-selbtn:hover:not(:disabled){background:#f8fafc;border-color:#cbd5e1}
.sw-tb-selbtn.on{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-tb-selbtn:disabled{opacity:.42;cursor:default}
.sw-tb-selbtn.sw-be-sel{border-color:#e2e8f0;background:#ffffff;padding:0 6px;max-width:96px}
.sw-tb-selbtn.sw-be-sel:hover:not(:disabled){background:#f8fafc;border-color:#cbd5e1}
.sw-tb-selbtn.sw-be-sel.on{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-tb-selbtn.is-compact{height:22px;padding:0 5px;font-size:11.5px}
.sw-tb-selbtn-lbl{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left}
.sw-tb-selbtn-caret{flex:none;display:inline-flex;align-items:center;color:var(--sw-mut,#64748b);opacity:.85}
.sw-tb-selbtn.on .sw-tb-selbtn-caret{color:#1d4ed8;opacity:1}
.sw-fs-group .sw-flt-dropwrap{height:100%;min-height:0;display:inline-flex;align-items:stretch;box-sizing:border-box}
.sw-fs-group .sw-tb-selbtn.sw-fs-sel{height:100%;min-height:0;border:none;border-top:none;border-bottom:none;border-radius:0;background:transparent;padding:0 4px;max-width:86px;min-width:46px;box-sizing:border-box}
.sw-fs-group .sw-tb-selbtn.sw-fs-sel:hover:not(:disabled){background:#f8fafc;border-color:transparent}
.sw-fs-group .sw-tb-selbtn.sw-fs-sel.on{background:#eff6ff;color:#1d4ed8}
.sw-fs-group.is-compact .sw-tb-selbtn.sw-fs-sel{font-size:11.5px;max-width:74px;min-width:42px;padding:0 3px}
.sw-tb-selopt{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-height:28px;padding:6px 10px;border:none;border-radius:6px;background:transparent;color:#1e293b;font:inherit;font-size:12px;line-height:1.35;text-align:left;cursor:pointer;box-sizing:border-box;flex:none}
.sw-tb-selopt:hover:not(:disabled){background:#f1f5f9;color:#0f172a}
.sw-tb-selopt.on{background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-tb-selopt.danger{color:#dc2626}
.sw-tb-selopt.danger:hover:not(:disabled){background:#fef2f2;color:#b91c1c}
.sw-tb-selopt:disabled{opacity:.45;cursor:not-allowed}
.sw-tb-selopt-main{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-tb-selopt-sub{flex:0 1 auto;max-width:136px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;font-weight:400;color:#94a3b8}
.sw-tb-selopt.on .sw-tb-selopt-sub{color:#60a5fa}
.sw-tb-selopt-chk{flex:none;width:13px;font-size:11.5px;color:#1d4ed8;text-align:center}
.sw-drop-search-wrap{position:sticky;top:-5px;z-index:2;padding:4px 2px 6px;margin:-3px -2px 2px;background:#ffffff;border-bottom:1px solid #f1f5f9;flex:none}
.sw-drop-search{width:100%;height:26px;padding:0 8px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;color:#0f172a;font:inherit;font-size:12px;box-sizing:border-box;outline:none}
.sw-drop-search:focus{background:#ffffff;border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.14)}
.sw-drop-grp-hd{display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;padding:4px 8px;border:none;border-radius:5px;background:#f8fafc;color:var(--sw-ink2,#475569);font:inherit;font-size:11px;font-weight:600;text-align:left;cursor:pointer;box-sizing:border-box;flex:none;margin-top:2px}
.sw-drop-grp-hd:hover{background:#f1f5f9;color:#0f172a}
.sw-drop-grp-l{display:inline-flex;align-items:center;gap:4px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-drop-grp-cnt{font-size:10.5px;font-weight:500;color:#94a3b8;flex:none;font-variant-numeric:tabular-nums}
.sw-drop-empty{padding:10px 8px;font-size:11.5px;color:#94a3b8;text-align:center;line-height:1.45;flex:none}
.sw-flt-colorbtn{position:relative;padding:0 7px !important;min-width:26px}
.sw-flt-color-glyph{position:relative;display:inline-flex;align-items:center;justify-content:center;line-height:1}
.sw-flt-color-a{font-weight:700;font-size:var(--sw-flt-fs,12px);line-height:1}
.sw-flt-color-bar{position:absolute;left:50%;top:calc(100% + 1.5px);transform:translateX(-50%);width:14px;height:3px;border-radius:1.5px;pointer-events:none;box-sizing:border-box}
.sw-flt-color-bar.is-default{background:#1e293b}
.sw-flt-color-bar.is-light-tone{box-shadow:0 0 0 1px rgba(15,23,42,.32)}
.sw-flt-color-pop{position:absolute;left:50%;transform:translateX(-50%);top:calc(100% + 5px);z-index:45;padding:8px;background:#fff;border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 8px 24px rgba(15,23,42,.16);display:flex;flex-direction:column;gap:6px;min-width:196px;box-sizing:border-box}
.sw-flt-swatches{display:grid;grid-template-columns:repeat(6,20px);gap:5px}
.sw-flt-swatch{width:20px;height:20px;border-radius:4px;border:1px solid rgba(15,23,42,.2);cursor:pointer;padding:0}
.sw-flt-swatch.is-light-tone{border-color:rgba(15,23,42,.32)}
.sw-flt-swatch:hover{transform:scale(1.12)}
.sw-flt-swatch.on{outline:2px solid #2563eb;outline-offset:1px}
.sw-flt-recent-sec{display:flex;flex-direction:column;gap:4px;padding-top:5px;border-top:1px solid #e2e8f0}
.sw-flt-recent-inline{padding-top:4px;border-top:none}
.sw-flt-recent-head{display:flex;align-items:center;justify-content:space-between;gap:6px;line-height:1.2}
.sw-flt-recent-lbl{font-size:11px;font-weight:600;color:var(--sw-ink2,#475569)}
.sw-flt-recent-clr{padding:0 2px;border:none;background:transparent;color:var(--sw-mut,#64748b);font:inherit;font-size:11px;line-height:1.2;cursor:pointer}
.sw-flt-recent-clr:hover{color:#0f172a;text-decoration:underline}
.sw-flt-recent-swatches{grid-template-columns:repeat(8,18px);gap:4px}
.sw-flt-recent-swatches .sw-flt-swatch{width:18px;height:18px}
.sw-flt-recent-row{display:flex;flex-wrap:wrap;align-items:center;gap:4px}
.sw-flt-color-custom-row{display:flex;align-items:center;gap:6px;padding-top:5px;border-top:1px solid #e2e8f0}
.sw-flt-color-ft{display:flex;align-items:center;justify-content:space-between;gap:6px;padding-top:4px;border-top:1px solid #f1f5f9}
.sw-flt-color-custom{display:inline-flex;align-items:center;gap:4px;font-size:11.5px;color:var(--sw-ink2,#475569);cursor:pointer;flex:none}
.sw-flt-color-custom input[type="color"],.sw-flt-color-native{width:24px;height:24px;border:1px solid #cbd5e1;border-radius:4px;padding:1px;background:transparent;cursor:pointer;box-sizing:border-box;flex:none}
.sw-flt-color-input{flex:1;min-width:0;height:24px;padding:0 6px;border:1px solid #cbd5e1;border-radius:5px;background:#f8fafc;color:#0f172a;font-family:var(--sw-font-mono);font-size:11.5px;box-sizing:border-box;outline:none}
.sw-flt-color-input:focus{background:#ffffff;border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.14)}
.sw-flt-color-input.is-invalid{border-color:#dc2626;background:#fef2f2}
.sw-flt-color-apply{height:24px;padding:0 10px;font-size:11.5px;font-weight:600}
.sw-svg-color-sec{font-size:11px;font-weight:600;color:var(--sw-ink2,#475569);line-height:1.2}
.sw-flt-btn{height:var(--sw-flt-btn-h);padding:0 7px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--sw-ink);font:inherit;font-size:var(--sw-flt-fs);line-height:1;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box}
.sw-flt-btn:hover:not(:disabled){background:#f1f5f9;border-color:#e2e8f0}
.sw-flt-btn:disabled{opacity:.45;cursor:not-allowed}
.sw-flt-btn.on,.sw-flt-btn.pri{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8;font-weight:600}
.sw-flt-btn.danger{color:#dc2626}
.sw-flt-btn.danger:hover:not(:disabled){background:#fee2e2;border-color:#fca5a5;color:#b91c1c}
.sw-flt-sel{height:var(--sw-flt-btn-h);border-radius:6px;border:1px solid #e2e8f0;background:#fff;color:var(--sw-ink);font:inherit;font-size:var(--sw-flt-fs);padding:0 6px;cursor:pointer;box-sizing:border-box}
.sw-flt-sel:hover{background:#f8fafc;border-color:#cbd5e1}
/* 一体式字号步进胶囊组 [ A− | 字号 ▾ | A+ ]（正文直编 / 封面配套材料 / 表格编辑器共用） */
.sw-fs-group{display:inline-flex;align-items:stretch;height:var(--sw-flt-btn-h,26px);min-height:0;border:1px solid #e2e8f0;border-radius:6px;background:#fff;overflow:hidden;box-sizing:border-box;flex:none;vertical-align:middle}
.sw-fs-group:hover{border-color:#cbd5e1}
.sw-fs-group:focus-within{border-color:#93c5fd;box-shadow:0 0 0 2px rgba(37,99,235,.12)}
.sw-fs-group.is-compact{height:22px}
.sw-fs-step{height:100%;min-height:0;min-width:19px;padding:0 3px;border:none;border-top:none;border-bottom:none;background:transparent;color:var(--sw-ink);font:inherit;font-size:11.5px;font-weight:600;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex:none;white-space:nowrap;box-sizing:border-box;transition:background-color .1s,color .1s}
.sw-fs-step:hover:not(:disabled){background:#f1f5f9;color:#0f172a}
.sw-fs-step:active:not(:disabled){background:#e2e8f0}
.sw-fs-step:disabled{opacity:.38;cursor:not-allowed}
.sw-fs-step-dec{border-right:1px solid #eef2f7}
.sw-fs-step-inc{border-left:1px solid #eef2f7}
.sw-fs-sel{height:100%;border:none;outline:none;background:transparent;color:var(--sw-ink);font:inherit;font-size:var(--sw-flt-fs,12px);line-height:1;padding:0 3px;margin:0;cursor:pointer;max-width:84px;min-width:46px;box-sizing:border-box;flex:0 1 auto}
.sw-fs-sel:hover{background:#f8fafc}
.sw-fs-group.is-compact .sw-fs-step{min-width:18px;padding:0 3px;font-size:11px}
.sw-fs-group.is-compact .sw-fs-sel{font-size:11.5px;max-width:74px;min-width:42px;padding:0 3px}
.sw-tb-iconbtn{padding:0 5px;min-width:26px;gap:2px}
.sw-be-polish-btn,.sw-tb-cmt-btn{display:inline-flex;align-items:center;gap:4px}
.sw-para-layout-btn{display:inline-flex;align-items:center;gap:2px;padding:0 5px;min-width:30px}
.sw-para-layout-pop{min-width:238px;max-width:292px;padding:8px;gap:6px}
.sw-para-layout-grp{display:flex;flex-direction:column;gap:5px}
.sw-para-layout-sec{font-size:11px;font-weight:600;color:var(--sw-mut,#64748b);letter-spacing:.2px;line-height:1.2;user-select:none}
.sw-para-layout-pills{display:flex;flex-wrap:wrap;gap:4px}
.sw-para-layout-pill{height:24px;padding:0 8px;border:1px solid #e2e8f0;border-radius:6px;background:#f8fafc;color:#1e293b;font:inherit;font-size:11.5px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;box-sizing:border-box;transition:background-color .1s,border-color .1s,color .1s}
.sw-para-layout-pill:hover{background:#f1f5f9;border-color:#cbd5e1;color:#0f172a}
.sw-para-layout-pill.on{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8;font-weight:600}
/* 弱化说明文字（12 处使用，v0.22.2 前只有用法没有定义 → 灰字全按正文字号显示） */
.sw-dim{font-size:13px;color:var(--sw-mut)}
/* 运行失败一句话（项目顶栏 lastRun.error） */
.sw-err{font-size:13px;color:#b91c1c;line-height:1.6;overflow-wrap:anywhere;word-break:break-word}
/* 内容层编辑区的纵向容器（.sw-instr-edit / .sw-instr-f 两段；旧的路径行与复制按钮已删） */
.sw-instr{display:flex;flex-direction:column;gap:6px;min-width:0}
/* 日志行内格：只做收缩约束，宽度由日志行自己的栅格给 */
.sw-lc-unit,.sw-lc-kind,.sw-lc-res{min-width:0;overflow:hidden;text-overflow:ellipsis}
.sw-badge{font-size:12.5px;padding:0 7px;border-radius:999px;border:1px solid transparent;background:var(--sw-pill-neutral-bg,rgba(15,23,42,.055));color:var(--sw-pill-neutral-fg,var(--sw-ink2,#475569))}
.sw-badge.mock{color:#92400e;border-color:#fde68a;background:#fffbeb}
.sw-badge.warn{color:#9a3412;border-color:#fdba74;background:#fff7ed;cursor:pointer;font-family:inherit;line-height:1.5;transition:background .12s,border-color .12s}
.sw-badge.warn:hover{background:#ffedd5;border-color:#fb923c}
.sw-dlg .sw-dlg-top{justify-content:space-between;gap:8px}
.sw-dlg .sw-dlg-n{flex:1;min-width:0}
.sw-dlg-more{flex:none;width:26px;height:26px;margin:-2px -4px 0 0;padding:0;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--sw-mut,#64748b);font:600 15px/1 inherit;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;opacity:0;transition:opacity .12s,background .12s,color .12s,border-color .12s}
.sw-dlg:hover .sw-dlg-more,.sw-dlg:focus-within .sw-dlg-more,.sw-dlg-more.open,.sw-dlg-more:focus-visible{opacity:1}
.sw-dlg-more:hover,.sw-dlg-more.open{background:#f1f5f9;border-color:#e2e8f0;color:#0f172a}
@media (hover:none),(pointer:coarse),(max-width:768px){
  .sw-dlg-more{opacity:1}
}
.sw-scndel-bound{background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:10px 12px;color:#991b1b;font-size:13px;line-height:1.6;display:flex;flex-direction:column;gap:6px}
.sw-scndel-bound-t{font-weight:600;color:#7f1d1d}
.sw-scndel-bound-list{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:2px;max-height:140px;overflow-y:auto;color:#7f1d1d;font-weight:500}
.sw-scndel-bound-tip{font-size:12.5px;color:#991b1b}
.sw-rebind-opts{display:flex;flex-direction:column;gap:6px;max-height:280px;overflow-y:auto}
.sw-rebind-opt{display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--sw-line);border-radius:8px;background:#fff;cursor:pointer;transition:border-color .12s,background .12s;font-size:13.5px;color:var(--sw-ink)}
.sw-rebind-opt:hover{border-color:#cbd5e1;background:#f8fafc}
.sw-rebind-opt.on{border-color:var(--sw-accent);background:#eff6ff}
.sw-rebind-opt input{margin:0;flex:none}
.sw-rebind-opt-n{font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-rebind-opt-s{font-size:12px;color:var(--sw-mut);flex:none}
.sw-sub{margin-top:5px;display:flex;align-items:center;gap:6px;font-size:13.5px;color:var(--sw-mut);flex-wrap:wrap}
.sw-chip{font:13px/1.5 var(--sw-font-mono);background:var(--sw-soft);border-radius:5px;padding:0 6px;color:#4b5563}
/* v0.17.2：对话路径回到右侧（标题居中，路径贴右与标题分行） */
.sw-chip.sw-path{margin-left:auto;max-width:min(48vw,620px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* Prompt 583：顶部状态统计与运行日志条升级为轻悬浮圆角胶囊条（11px 圆角、极淡 hairline 轮廓与双层漫反射微阴影、内部胶囊交互） */
.sw-stats{display:flex;align-items:stretch;margin:10px 10px 4px;padding:3px;gap:2px;height:auto;min-height:44px;background:var(--sw-pane-main, #ffffff);border:1px solid var(--sw-hairline);border-radius:11px;box-shadow:0 2px 8px rgba(15,23,42,.05), 0 1px 2px rgba(15,23,42,.03);overflow:hidden;flex:none;box-sizing:border-box}
.sw-stat{flex:1 1 0;min-width:0;display:flex;align-items:center;justify-content:center;gap:6px;padding:4px 6px;background:transparent;border:none;border-radius:8px;transition:background .12s ease}
.sw-stat .n{font-size:15.5px;font-weight:600;line-height:1.2;color:#0f172a;font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-stat .l{font-size:12.5px;color:var(--sw-mut,#64748b);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-stat.clickable{cursor:pointer}
.sw-stat.clickable:hover{background:rgba(15,23,42,.04)}
.sw-stat.on{background:rgba(37,99,235,.09);box-shadow:none}
.sw-stat.on:hover{background:rgba(37,99,235,.13)}
.sw-stat.on .l{color:#1d4ed8;font-weight:500}
/* 克制低噪语义色：待生成 #0f172a / 生成中 #2563eb / 待审核 #6366f1 / 待确认 #d97706 / 已确认 #15803d / 阻塞·警告 #dc2626 */
.sw-stat.w .n{color:#2563eb}
.sw-stat.r .n{color:#6366f1}
.sw-stat.ts .n{color:#d97706}
.sw-stat.d .n{color:#15803d}
.sw-stat.b .n,.sw-stat-blocked .n{color:#dc2626}
.sw-stat-blocked{flex:0.82 1 0}
.sw-stat.warn .n{color:#dc2626}
/* 铁律：数字为 0 的状态项一律用极淡灰 #cbd5e1（放在各语义色之后以覆盖） */
.sw-stat.zero .n{color:#cbd5e1}
.sw-stat.zero .l{color:#94a3b8}
.sw-stat-log{flex:0 0 auto;position:relative;background:transparent;padding:4px 8px;margin-left:3px}
.sw-stat+.sw-stat.sw-stat-log{border-left:none}
.sw-stat+.sw-stat.sw-stat-log::before{content:'';position:absolute;left:-2px;top:50%;transform:translateY(-50%);width:1px;height:20px;background:var(--sw-hairline);pointer-events:none}
.sw-stat-log:hover{background:rgba(15,23,42,.045)}
.sw-logcell{display:flex;align-items:center;justify-content:center;gap:10px;min-width:0;width:100%}
.sw-logcell-h{display:inline-flex;align-items:center;gap:4px;cursor:pointer;min-width:0}
.sw-logcell-ico{flex:none;color:var(--sw-mut,#64748b);display:block}
.sw-logcell-h:hover .sw-logcell-ico{color:#1d4ed8}
.sw-logcell-h .n{white-space:nowrap}
.sw-logcell-h .l{overflow:visible;text-overflow:clip}
.sw-logcell-h.zero .n{color:#cbd5e1}
.sw-logcell-h.zero .l{color:#94a3b8}
.sw-logcell-h:hover .n,.sw-logcell-h:hover .l{color:#1d4ed8}
.sw-logcell-h.has-warn .n{color:#dc2626}
.sw-logcell-h.has-warn:hover .n{color:#b91c1c}
/* 统计条窄容器适配：.sw-main <= 660px 时改为紧凑上下双行，避免 520–660px 区间横向截字 */
@container sw-main (max-width:660px){
  .sw-stats{margin:8px 8px 2px;padding:3px;height:auto;min-height:44px;overflow-x:auto;scrollbar-width:none}
  .sw-stats::-webkit-scrollbar{display:none}
  .sw-stat{flex:1 1 0;min-width:46px;flex-direction:column;gap:1px;height:auto;padding:4px 2px}
  .sw-stat-blocked{flex:1 1 0}
  .sw-stat .n{font-size:13.5px;line-height:1.2}
  .sw-stat .l{font-size:11px;line-height:1.2;max-width:100%;overflow:visible;text-overflow:clip}
  .sw-stat-log{flex:1.15 1 0;min-width:52px;padding:4px 3px}
  .sw-logcell{gap:6px}
  .sw-logcell-h{flex-direction:column;gap:1px}
  .sw-logcell-ico{display:none}
}

/* 画布（底部留出系统手势安全区） */
.sw-canvas{padding:6px 12px calc(18px + env(safe-area-inset-bottom, 0px));position:relative}
/* 右侧控制条：空闲且无额外动作时走 .compact 收紧垂直空间，固定在顶部滚动区外 */
.sw-workhead{flex:none;padding:0 12px;background:transparent;border-bottom:1px solid var(--sw-hairline);position:relative;z-index:3}
.sw-filter-n{font-size:12.5px;color:var(--sw-mut,#64748b);padding:0 4px;white-space:nowrap}
.sw-toolbar{display:flex;flex-direction:row;align-items:center;flex-wrap:nowrap;gap:10px;padding:6px 0;margin-bottom:0;border-bottom:none;box-sizing:border-box}
.sw-toolbar.compact{gap:10px;padding:4px 0}
.sw-toolbar.compact .sw-toolbar-r1{flex-wrap:nowrap}
.sw-toolbar.compact .sw-toolbar-pri{flex:1 0 auto;flex-wrap:nowrap;min-width:max-content}
.sw-toolbar.compact .sw-toolbar-r2{min-height:22px;justify-content:flex-start}
.sw-toolbar.compact .sw-toolbar-r2 .sw-mini{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px)}
.sw-toolbar-r1,.sw-toolbar-r2{display:contents}
.sw-toolbar-pri{order:1;flex:1 0 auto;min-width:max-content;display:flex;align-items:center;gap:6px;flex-wrap:nowrap;margin-right:auto}
.sw-toolbar-r2{justify-content:flex-start;gap:8px;min-height:28px;flex-wrap:nowrap}
.sw-toolbar-aux{order:3;flex:none;display:flex;align-items:center;gap:8px;flex-wrap:nowrap}
.sw-tb-sep{width:1px;height:16px;background:var(--sw-hairline);margin:0 2px;flex:none}
/* Task O / Prompt 120：全站统一灰槽白卡分段切换控件（与独立边框动作按钮清晰区分） */
.sw-seg{display:inline-flex;align-items:center;gap:2px;padding:var(--sw-seg-pad,2px);border:none;border-radius:var(--sw-seg-rad,8px);background:#f1f5f9;background:var(--sw-seg-bg,#f1f5f9);box-sizing:border-box}
.sw-seg button{display:inline-flex;align-items:center;justify-content:center;font:inherit;font-size:13px;font-weight:500;padding:3px 10px;border:none;border-radius:var(--sw-seg-item-rad,6px);background:transparent;cursor:pointer;color:var(--sw-seg-fg,#64748b);line-height:1.35;white-space:nowrap;transition:background .12s ease,color .12s ease,box-shadow .12s ease}
.sw-seg button:hover:not(.on):not(.active):not(:disabled){background:rgba(255,255,255,.55);color:#0f172a}
.sw-seg button.on{background:var(--sw-seg-on-bg,#ffffff);color:var(--sw-seg-on-fg,#0f172a);font-weight:600;box-shadow:var(--sw-seg-on-shadow,0 1px 2px rgba(15,23,42,.08))}
.sw-seg button.active{background:var(--sw-seg-on-bg,#ffffff);color:var(--sw-seg-on-fg,#0f172a);font-weight:600;box-shadow:var(--sw-seg-on-shadow,0 1px 2px rgba(15,23,42,.08))}
.sw-mini{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);padding:0 9px;font:inherit;font-size:12.5px;line-height:1;white-space:nowrap;box-sizing:border-box;box-shadow:none;border:1px solid var(--sw-btn-bd);background:var(--sw-btn-bg);border-radius:7px;cursor:pointer;color:var(--sw-btn-fg)}
.sw-mini.pri{background:var(--sw-pri-bg);border-color:var(--sw-pri-bg);color:#fff;font-weight:600}
.sw-mini.pri:hover:not(:disabled){background:var(--sw-pri-hov);border-color:var(--sw-pri-hov);color:#fff}
/* Prompt 120：全站实心底色按钮统一 1px 边框占位、border-box 与零常态外扩投影，确保与同排白底普通按钮像素级等高 */
.sw-btn.pri,.sw-btn.blue,.sw-btn.danger,.sw-btn.danger.solid,.sw-mini.pri,.sw-mini.danger,.sw-mini.danger.solid,.sw-ap-pri,.sw-h1.sw-h1-proj .sw-h1-pri{border-width:1px;border-style:solid;box-sizing:border-box;box-shadow:none}
.sw-home-acts .sw-btn,.sw-home-empty-acts .sw-btn{height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);padding:0 12px;font-size:13px;line-height:1;box-sizing:border-box;box-shadow:none}
.sw-mini:disabled{background:var(--sw-btn-off-bg);border-color:var(--sw-btn-off-bd);color:var(--sw-btn-off-fg);opacity:.48;cursor:not-allowed;box-shadow:none}
/* 2026-11-24（老板：字体改为黑色）：首页「已有项目」标题行的两个按钮用墨色字；悬停仍给浅灰底 */
/* 2026-11-24（老板：红框的字体不要加粗）：标题行是 600，按钮继承过来会变粗 —— 这里压回 400 */
.sw-mini.ink,.sw-mini.ink:hover{color:var(--sw-ink);font-weight:400}
.sw-mini.ink:disabled,.sw-mini.ink:disabled:hover{color:var(--sw-btn-off-fg)}
.sw-mini.pri:disabled{background:var(--sw-btn-off-bg);border-color:var(--sw-btn-off-bd);color:var(--sw-btn-off-fg);opacity:.48}
.sw-mini:disabled:hover{background:var(--sw-btn-off-bg);border-color:var(--sw-btn-off-bd);color:var(--sw-btn-off-fg)}
.sw-mini.pri:disabled:hover{background:var(--sw-btn-off-bg);border-color:var(--sw-btn-off-bd);color:var(--sw-btn-off-fg)}
.sw-mini:hover{background:var(--sw-btn-hov-bg);border-color:var(--sw-btn-hov-bd);color:var(--sw-btn-hov-fg)}
/* 带状态（选中/开着）：按下去 —— 浅蓝底 + 内阴影（.sw-btn.on / .sw-mini.on 已在按钮段统一声明） */
.sw-mini.on:hover{background:var(--sw-btn-on-bg);border-color:var(--sw-btn-on-bd);color:var(--sw-btn-on-fg)}
/* 工具条里两类控件同高同字号：按钮（含主按钮）、分段切换（按模块/按依赖）。
   只作用在 .sw-toolbar 内，避免影响抽屉/弹层里同名的按钮尺寸。 */
.sw-toolbar .sw-mini{display:inline-flex;align-items:center;justify-content:center;gap:5px;box-sizing:border-box;height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);padding:0 10px;border-radius:7px;font-size:12.5px;font-weight:500;line-height:1;white-space:nowrap;box-shadow:none}
.sw-tb-ico{width:14px;height:14px;flex:none;stroke:currentColor;fill:none;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
/**
 * Prompt 601 / Prompt 604：双栏控制浮岛统一无硬框柔底微钮规范（与右侧第 1/2 行按钮 1:1 统一几何、圆角、字号与柔底色阶）；
 * 主行动蓝钮（.pri）与运行危险红钮（.danger）保持实心语义锚点不变，禁用态（含 pending/idle 开工）彻底去硬框。
 */
.sw-toolbar .sw-mini:not(.pri):not(.danger){background:rgba(15,23,42,.045);border:1px solid transparent;border-color:transparent;color:#334155}
.sw-toolbar .sw-mini:not(.pri):not(.danger):hover:not(:disabled){background:rgba(15,23,42,.09);border-color:transparent;color:#0f172a}
.sw-toolbar .sw-mini:not(.pri):not(.danger):disabled,
.sw-toolbar .sw-mini.pri:disabled,
.sw-toolbar .sw-mini.pri:disabled:hover,
.sw-toolbar .sw-mini.sw-tb-run-idle:disabled,
.sw-toolbar .sw-mini.sw-tb-run-idle:disabled:hover{background:rgba(15,23,42,.025);border-color:transparent;color:#94a3b8;opacity:.68;font-weight:500;cursor:not-allowed;box-shadow:none}
.sw-toolbar .sw-mini:not(.pri):not(.danger).on{border-color:var(--sw-btn-on-bd);color:var(--sw-btn-on-fg);background:var(--sw-btn-on-bg)}
/* Prompt 117 / Prompt 574 / Prompt 605：左侧工具栏辅助按钮、窄容器会话简称与贴近中缝的「收起目录」按钮 */
.sw-toolbar-r2 .sw-mini{height:28px;min-height:28px;font-size:12.5px;padding:0 10px}
.sw-toolbar .sw-tb-collapse-tree{order:9;margin-left:auto;flex:none;width:var(--sw-subbar-h,28px);min-width:var(--sw-subbar-h,28px);padding:0}
.sw-toolbar .sw-mini.danger,.sw-toolbar .sw-mini.danger.solid{background:var(--sw-danger-bg);border-color:var(--sw-danger-bg);color:#fff;font-weight:600}
.sw-toolbar .sw-mini.danger:hover:not(:disabled),.sw-toolbar .sw-mini.danger.solid:hover:not(:disabled){background:var(--sw-danger-hov);border-color:var(--sw-danger-hov);color:#fff}
.sw-toolbar .sw-mini.danger:disabled,.sw-toolbar .sw-mini.danger:disabled:hover,.sw-toolbar .sw-mini.danger.solid:disabled,.sw-toolbar .sw-mini.danger.solid:disabled:hover{background:var(--sw-danger-bg);border-color:var(--sw-danger-bg);color:#fff;opacity:.45;cursor:not-allowed;box-shadow:none}
/* Task K：中性灰槽白卡分段开关（按模块 | 按依赖），去掉蓝字蓝框 */
.sw-toolbar .sw-seg{order:2;flex:none;display:inline-flex;align-items:center;gap:2px;padding:2px;height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);box-sizing:border-box;border:none;border-radius:8px;background:var(--sw-seg-bg,#f1f5f9)}
.sw-toolbar .sw-seg button{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;height:100%;padding:0 9px;border:none;border-radius:6px;background:transparent;color:var(--sw-seg-fg,#64748b);font-size:12.5px;font-weight:500;line-height:1;white-space:nowrap;transition:background .12s ease,color .12s ease,box-shadow .12s ease}
.sw-toolbar .sw-seg button:hover{background:rgba(255,255,255,.55);color:#0f172a}
.sw-toolbar .sw-seg button.on{background:var(--sw-seg-on-bg,#fff);color:var(--sw-seg-on-fg,#0f172a);font-weight:600;box-shadow:var(--sw-seg-on-shadow,0 1px 2px rgba(15,23,42,.08))}
/* Prompt 130 / Prompt 172 / Prompt 313 / Prompt 316：目录控制条全尺寸统一单行横滑不换行，窄容器自动收紧间距，桌面左目录右详情保持镜像对齐 */
@media (min-width:769px){
  @container sw-main (max-width:620px){
    .sw-toolbar,.sw-toolbar.compact{gap:6px}
    .sw-toolbar-pri{gap:4px}
    .sw-toolbar-aux{gap:5px}
    .sw-toolbar .sw-mini,.sw-toolbar-r2 .sw-mini,.sw-toolbar.compact .sw-toolbar-r2 .sw-mini{padding:0 8px;font-size:12.5px}
    .sw-toolbar .sw-seg button{padding:0 7px;font-size:12.5px}
  }
}
/* 2026-11-24（老板：池子配置挪到首页）：首页弹窗里按项目排三槽；旧的工具条内联行已删 */
/* 2026-11-26 / Task O：添加 / 删除弹窗顶部的「节点 | 章」分段切换（继承灰槽白卡） */
.sw-modal-seg{align-self:flex-start;height:var(--sw-ctl-h);box-sizing:border-box}
.sw-modal-seg button{height:100%;padding:0 14px;font-size:var(--sw-ctl-fs);line-height:1}
.sw-modal-seg button:disabled,.sw-modal-seg button:disabled:hover{opacity:.48;cursor:not-allowed}
/* 2026-11-26：目录树右键快捷菜单（z-index 高于看板内容，低于 Sheet 弹层 30） */
.sw-ctxmenu{position:fixed;z-index:25;min-width:176px;max-width:260px;padding:4px;background:var(--sw-card);border:1px solid var(--sw-line);border-radius:8px;box-shadow:0 10px 28px rgba(16,24,40,.16),0 2px 6px rgba(16,24,40,.06);display:flex;flex-direction:column;gap:1px}
.sw-ctxitem{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;padding:6px 10px;border:none;border-radius:6px;background:transparent;color:var(--sw-ink);font:13.5px/1.4 inherit;text-align:left;cursor:pointer;white-space:nowrap}
.sw-ctxitem:hover:not(:disabled){background:var(--sw-soft)}
.sw-ctxitem.danger{color:#dc2626}
.sw-ctxitem.danger:hover:not(:disabled){background:#fef2f2;color:#b91c1c}
.sw-ctxitem:disabled{color:var(--sw-btn-off-fg);cursor:not-allowed}
.sw-ctxsep{height:1px;background:var(--sw-line);margin:3px 4px}

.sw-tree{position:relative}
.sw-mod{margin-bottom:6px}
.sw-mod-h.drop{background:#eff6ff;outline:1px dashed #93b4fb}
.sw-mod-h{display:flex;align-items:center;gap:6px;padding:3px 6px;border-radius:6px;cursor:pointer;user-select:none}
.sw-mod-h:hover{background:var(--sw-soft)}
.sw-caret{width:16px;flex:none;font-size:11.5px;color:var(--sw-mut);display:inline-flex;justify-content:center}
.sw-caret-empty{visibility:hidden}
.sw-mod-t{font-size:14.5px;font-weight:600;color:#0f172a}
.sw-hnum{font-variant-numeric:tabular-nums;color:var(--sw-mut,#64748b);font-weight:500;margin-right:5px;flex:none;font-size:.92em}
.sw-mod-t>.sw-hnum{font-weight:inherit;color:inherit;font-size:1em}
/* Task K：方案编写前置环节（p0）去掉大红标题，与其他章标题一致深板岩灰 + 精致「前置」小胶囊 */
.sw-mod-t.pre{font-size:14.5px;font-weight:600;color:#0f172a}
.sw-caret.pre{color:var(--sw-mut)}
.sw-mod-pre-tag{font-size:11px;font-weight:500;line-height:1.45;padding:0 6px;border-radius:999px;background:#eff6ff;color:#1d4ed8;border:1px solid #dbeafe;flex:none;white-space:nowrap}
.sw-mod-n{font-size:12.5px;color:var(--sw-mut);font-variant-numeric:tabular-nums}
.sw-kids{margin-left:0;padding-left:0}
.sw-mod-sub>.sw-kids{border-left:1px solid var(--sw-line);margin-left:var(--sw-tree-indent,16px)}
.sw-node{display:flex;align-items:center;gap:6px;padding:3px 6px;border-radius:6px;cursor:pointer;position:relative}
.sw-node:hover{background:var(--sw-soft)}
.sw-node.on{background:#eff6ff;box-shadow:inset 2px 0 0 var(--sw-accent)}
.sw-node.drop-before{box-shadow:inset 0 2px 0 var(--sw-accent)}
.sw-node.drop-after{box-shadow:inset 0 -2px 0 var(--sw-accent)}
.sw-node-merged-top{margin-bottom:6px}
.sw-node-merged-top .sw-nt{font-size:14.5px;font-weight:600;color:#0f172a}
.sw-node-merged-top .sw-nt>.sw-hnum{font-weight:inherit;color:inherit;font-size:1em}
/* v0.17.6：连接线方向修正 —— 从父级竖线（.sw-mod-sub>.sw-kids 的左边框）向右指向本行。
   旧写法是 left:-11px / width:9px，画在竖线左侧，看起来是 ⊣（方向反了）；
   顶层章的直接节点本来就没有竖线，所以不画连接线（只靠缩进表达层级）。 */
.sw-mod-sub>.sw-kids>.sw-node::before{content:"";position:absolute;left:0;top:50%;width:var(--sw-tree-line-w,14px);height:1px;background:var(--sw-line)}
.sw-dot{width:7px;height:7px;border-radius:50%;flex:none;background:var(--sw-pending)}
.sw-dot.writing{background:var(--sw-writing);box-shadow:0 0 0 3px rgba(29,78,216,.12)}
.sw-dot.rework{background:var(--sw-rework)}
.sw-dot.review{background:var(--sw-review)}
.sw-dot.done{background:var(--sw-done)}
.sw-dot.blocked{background:var(--sw-blocked)}
/* 标题 17px/700/#0f172a + 状态胶囊与类型标签单行紧凑；辅助按钮透明幽灵图标钮 */
.sw-panel-title{font-size:17px;font-weight:700;color:#0f172a;line-height:1.35;min-width:0;flex:0 1 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-kind{flex:none;font-size:11.5px;line-height:1.4;padding:0;border:none;color:#94a3b8;background:transparent;white-space:nowrap}
.sw-deliv-bd{flex:none;font-size:11.5px;font-weight:500;line-height:1.5;padding:0 7px;border-radius:999px;background:#eef2ff;color:#4338ca;border:1px solid #c7d2fe;white-space:nowrap}
/* 右侧动作簇：主操作按钮 + 细分隔线 + 紧凑幽灵文字按钮，单行 HScrollBar 横滑不折行、完整保留刚需按钮文字 */
.sw-panel-h-acts{margin-left:auto;flex:0 1 auto;min-width:0;max-width:100%}
.sw-panel-h-acts-in{display:inline-flex;align-items:center;gap:6px;flex-wrap:nowrap;justify-content:flex-end}
.sw-panel-h-acts .sw-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);padding:0 10px;border-radius:7px;font-size:12.5px;font-weight:500;line-height:1;white-space:nowrap;flex-shrink:0;box-sizing:border-box}
.sw-panel-h-acts .sw-btn.pri{font-weight:600}
.sw-panel-subh-acts .sw-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);padding:0 10px;border-radius:7px;font-size:12.5px;font-weight:500;line-height:1;white-space:nowrap;flex-shrink:0;box-sizing:border-box}
.sw-panel-subh-acts .sw-btn.pri{font-weight:600}
.sw-panel-h-sep{display:inline-block;width:1px;height:16px;background:var(--sw-hairline);margin:0 2px;flex:none}
.sw-panel-h-ico{width:14px;height:14px;flex:none;stroke:currentColor;fill:none;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
.sw-panel-h-acts .sw-mini{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);padding:0 10px;border:1px solid transparent;border-radius:7px;background:rgba(15,23,42,.045);color:#334155;font-size:12.5px;font-weight:500;box-shadow:none;white-space:nowrap;flex-shrink:0;box-sizing:border-box;transition:background-color .12s,border-color .12s,color .12s}
.sw-panel-h-acts .sw-mini:hover:not(:disabled){background:rgba(15,23,42,.09);border-color:transparent;color:#0f172a}
.sw-panel-h-acts .sw-mini:disabled{background:rgba(15,23,42,.025);border-color:transparent;color:#94a3b8;opacity:.68;cursor:not-allowed}
.sw-panel-h-acts .sw-mini.pri:not(:disabled){background:var(--sw-pri-bg);border-color:var(--sw-pri-bg);color:#fff;font-weight:600}
.sw-panel-h-acts .sw-mini.pri:hover:not(:disabled){background:var(--sw-pri-hov);border-color:var(--sw-pri-hov);color:#fff}
.sw-panel-h-acts .sw-mini.pri:disabled,.sw-panel-h-acts .sw-mini.pri:disabled:hover{background:rgba(15,23,42,.025);border-color:transparent;color:#94a3b8;opacity:.68;font-weight:500;cursor:not-allowed;box-shadow:none}
.sw-panel-h-acts .sw-mini.danger,.sw-panel-h-acts .sw-mini.danger.solid{background:var(--sw-danger-bg);border-color:var(--sw-danger-bg);color:#fff;font-weight:600}
.sw-panel-h-acts .sw-mini.danger:hover:not(:disabled),.sw-panel-h-acts .sw-mini.danger.solid:hover:not(:disabled){background:var(--sw-danger-hov);border-color:var(--sw-danger-hov);color:#fff}
/* Prompt 710：唯一「开工 / 继续开工」主按钮异常警示态（覆盖详情顶栏与窄屏工具栏）及异常计数微徽标 */
.sw-toolbar .sw-mini.pri.sw-tb-run-blocked:not(:disabled),
.sw-panel-h-acts .sw-mini.pri.sw-tb-run-blocked:not(:disabled){background:#dc2626;border-color:#dc2626;color:#fff;font-weight:600}
.sw-toolbar .sw-mini.pri.sw-tb-run-blocked:hover:not(:disabled),
.sw-panel-h-acts .sw-mini.pri.sw-tb-run-blocked:hover:not(:disabled){background:#b91c1c;border-color:#b91c1c;color:#fff}
.sw-toolbar .sw-mini.pri.sw-tb-run-stale:not(:disabled),
.sw-panel-h-acts .sw-mini.pri.sw-tb-run-stale:not(:disabled){background:#b45309;border-color:#b45309;color:#fff;font-weight:600}
.sw-toolbar .sw-mini.pri.sw-tb-run-stale:hover:not(:disabled),
.sw-panel-h-acts .sw-mini.pri.sw-tb-run-stale:hover:not(:disabled){background:#92400e;border-color:#92400e;color:#fff}
.sw-run-lbl{line-height:1;white-space:nowrap}
.sw-run-cnt{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 5px;border-radius:999px;background:rgba(255,255,255,.22);color:#fff;font-size:12px;font-weight:700;line-height:1;font-variant-numeric:tabular-nums;box-sizing:border-box;flex:none}
.sw-panel-h>.sw-panel-expand{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:5px;height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);padding:0 9px;border:1px solid transparent;border-radius:7px;background:rgba(15,23,42,.05);color:#334155;font-size:12.5px;font-weight:500;box-shadow:none;white-space:nowrap;box-sizing:border-box;transition:background-color .12s,color .12s}
.sw-panel-h>.sw-panel-expand:hover{background:rgba(15,23,42,.10);color:#0f172a}
.sw-panel-h-lbl{font-size:12.5px;line-height:1;white-space:nowrap}
/* Prompt 117 / Prompt 563 / Prompt 601：流程动作栏 —— 次级操作统一无硬框柔底微钮规范，主行动实心色保持清晰锚点 */
.sw-btn.sw-act-sec{background:rgba(15,23,42,.045);border:1px solid transparent;border-radius:7px;color:#334155;font-size:12.5px;font-weight:500;box-shadow:none}
.sw-btn.sw-act-sec:hover:not(:disabled){background:rgba(15,23,42,.09);border-color:transparent;color:#0f172a}
.sw-btn.sw-act-sec:disabled,.sw-btn.sw-act-sec:disabled:hover{background:rgba(15,23,42,.025);border-color:transparent;color:#94a3b8;opacity:.68}
.sw-btn.sw-act-danger{background:var(--sw-danger-bg);border:1px solid var(--sw-danger-bg);color:#fff;font-weight:600}
.sw-btn.sw-act-danger:hover:not(:disabled){background:var(--sw-danger-hov);border-color:var(--sw-danger-hov);color:#fff}
.sw-btn.sw-act-danger:disabled,.sw-btn.sw-act-danger:disabled:hover{background:var(--sw-danger-bg);border-color:var(--sw-danger-bg);color:#fff;opacity:.45;cursor:not-allowed;box-shadow:none}
.sw-nt{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px}
/* 2026-11-25（老板：双击节点改名）：行内输入框，尽量不改变行高 */
.sw-nt-edit{flex:1 1 auto;min-width:60px;height:22px;box-sizing:border-box;font-size:14px;line-height:1.4;color:var(--sw-ink);background:#fff;border:1px solid var(--sw-btn-on-bd);border-radius:4px;padding:0 5px;outline:none}
.sw-mod-edit{flex:0 1 220px;max-width:260px}
/* 2026-11-24（老板：这边再加上依赖关系的显示，就显示成「依赖节点：XXX、XXX」）：
   五改（老板：也加个类似右边这样有底色的外框吧）——依赖段套上跟 token 胶囊同一族的浅底圆角框：
   灰底 + 细边 + 小字号；宽度仍由右边的 .sw-trail 兜住，所以各行右边沿一致。 */
.sw-ntwrap{flex:1;min-width:0;display:flex;align-items:baseline;gap:10px;overflow:hidden}
.sw-nd{display:none;flex:0 1 auto;min-width:0;max-width:45%;font-size:11.5px;line-height:1.45;padding:0;border-radius:0;border:none;background:transparent;color:#94a3b8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:left}
.sw-node:hover>.sw-nd,.sw-node:focus-within>.sw-nd{display:inline-block}
.sw-nd-lbl,.sw-nd-sep,.sw-nd-item{color:inherit;font-weight:400}
.sw-nd-chg{display:inline-block;color:#dc2626;font-weight:600;font-size:11.5px;line-height:1.3;background:#fef2f2;border:1px solid #fecaca;border-radius:4px;padding:0 4px;margin:0 1px;cursor:pointer;transition:background .12s,border-color .12s}
.sw-nd-chg:hover{background:#fee2e2;border-color:#fca5a5}
/* 胶囊组：右贴、最小宽度固定 → 依赖列的右边界稳定 */
.sw-trail{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:none;min-width:185px}
/* 右侧大纲树窄宽度自适应：.sw-main <= 560px 时彻底隐藏依赖列、收紧层级缩进与箭头槽位、胶囊组取消 185px 最小宽 */
@container sw-main (max-width:560px){
  .sw-tree{--sw-tree-indent:10px;--sw-tree-line-w:8px}
  .sw-mod,.sw-node-merged-top{margin-bottom:4px}
  .sw-caret{width:12px}
  .sw-mod-h{gap:4px;padding:3px 4px;min-height:0}
  .sw-node{flex-wrap:nowrap;gap:4px;padding:3px 4px;min-height:0}
  .sw-mod-sub>.sw-kids>.sw-node::before{top:50%;width:8px}
  .sw-node>.sw-caret{order:1}
  .sw-ntwrap{order:2;flex:1 1 0;flex-direction:column;align-items:flex-start;gap:2px}
  .sw-nt{width:100%;max-width:100%}
  .sw-nt-edit{width:100%}
  .sw-trail{order:3;min-width:0;gap:5px;margin-left:auto}
  .sw-mod-t{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .sw-mod-ns-spacer{display:none}
  .sw-mod-total-cost{font-size:11.5px}
  .sw-nd,.sw-node:hover>.sw-nd,.sw-node:focus-within>.sw-nd{display:none}
}
@media (hover:hover) and (max-width:1024px){
  .sw-mod,.sw-node-merged-top{margin-bottom:4px}
  .sw-mod-h,.sw-node{min-height:0}
}
/* 2026-11-26：场景编辑 → 同步到项目弹窗（配置卡 / 列表头 / 项目卡 / 语义色徽章 / 内联同步结果） */
.sw-sync-cfg{display:flex;flex-direction:column;gap:7px;padding:9px 12px;border:1px solid var(--sw-line);border-radius:8px;background:var(--sw-soft)}
.sw-sync-groups{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px}
.sw-sync-groups-l{font-size:12.5px;font-weight:600;color:var(--sw-mut);flex:none;min-width:64px}
.sw-sync-g{display:inline-flex;align-items:center;gap:5px;font-size:13px;color:var(--sw-ink);cursor:pointer;user-select:none}
.sw-sync-g input{width:14px;height:14px;margin:0;cursor:pointer;flex:none}
.sw-sync-g.zero{color:var(--sw-mut);opacity:.78}
.sw-sync-cnt{font-weight:700;color:var(--sw-accent);font-variant-numeric:tabular-nums}
.sw-sync-opt{display:inline-flex;align-items:center;gap:6px;padding-left:78px;font-size:12.5px;color:var(--sw-mut);cursor:pointer;user-select:none}
.sw-sync-opt input{width:14px;height:14px;margin:0;cursor:pointer;flex:none}
.sw-sync-opt.dis{opacity:.5;cursor:not-allowed}
.sw-sync-opt.dis input{cursor:not-allowed}
.sw-sync-opt-n{color:#b45309;font-size:12px}
.sw-sync-banner{padding:8px 11px;border-radius:8px;font-size:13px;font-weight:600;display:flex;align-items:center;gap:8px}
.sw-sync-banner.ok{background:#ecfdf5;border:1px solid #a7f3d0;color:#047857}
.sw-sync-banner.warn{background:#fffbeb;border:1px solid #fcd34d;color:#92400e}
.sw-sync-banner.err{background:#fef2f2;border:1px solid #fecaca;color:#b91c1c}
.sw-sync-orphans{display:flex;flex-direction:column;gap:3px;padding:6px 10px;border:1px solid var(--sw-line);border-radius:7px;background:#fafbfc;font-size:12.5px}
.sw-sync-list-h{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:2px 2px 0}
.sw-sync-list-c{font-size:12.5px;color:var(--sw-mut);font-variant-numeric:tabular-nums}
.sw-sync-list-c b{color:var(--sw-ink);font-weight:650}
.sw-sync-list-acts{display:flex;align-items:center;gap:4px;flex:none}
.sw-sync-act{font:inherit;font-size:12px;color:var(--sw-accent);background:none;border:none;padding:2px 6px;border-radius:5px;cursor:pointer}
.sw-sync-act:hover:not(:disabled){background:#eff6ff}
.sw-sync-act:disabled{color:var(--sw-btn-off-fg);cursor:not-allowed}
.sw-sync-row{display:flex;align-items:flex-start;gap:9px;padding:9px 11px;border-bottom:1px solid #f1f2f4;background:#fff;min-width:0;cursor:pointer}
.sw-sync-row:last-child{border-bottom:none}
.sw-sync-row:hover{background:#fafbfd}
.sw-sync-row.sel{background:#f5f9ff}
.sw-sync-row.idle{cursor:default;background:#fcfcfd}
.sw-sync-row.idle:hover{background:#fcfcfd}
.sw-sync-row input[type=checkbox]{width:15px;height:15px;flex:none;cursor:pointer;margin:3px 0 0}
.sw-sync-row input[type=checkbox]:disabled{cursor:not-allowed;opacity:.45}
.sw-sync-done-ic{width:15px;height:15px;flex:none;margin-top:3px;display:inline-flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;color:#059669;line-height:1}
.sw-sync-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.sw-sync-pname{font-size:13.5px;font-weight:650;color:var(--sw-ink);overflow-wrap:anywhere}
.sw-sync-ver{font:11.5px/18px var(--sw-font-mono);padding:0 6px;border-radius:5px;border:1px solid var(--sw-line);background:var(--sw-soft);color:var(--sw-mut);flex:none}
.sw-sync-run{font-size:11.5px;font-weight:600;line-height:18px;padding:0 7px;border-radius:9px;border:1px solid #fed7aa;background:#fff7ed;color:#c2410c;flex:none}
.sw-sync-dir{font-size:11.5px;color:#9ca3af;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.sw-sync-badges{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:3px}
.sw-sync-b{font-size:11.5px;font-weight:600;line-height:18px;padding:0 7px;border-radius:9px;border:1px solid var(--sw-line);white-space:nowrap}
.sw-sync-b-add{background:#eff6ff;border-color:#bfdbfe;color:#1d4ed8}
.sw-sync-b-cancel{background:#fff1f2;border-color:#fecaca;color:#b91c1c}
.sw-sync-b-deps{background:#fffbeb;border-color:#fde68a;color:#b45309}
.sw-sync-b-meta{background:#f0fdfa;border-color:#99f6e4;color:#0f766e}
.sw-sync-uptodate{font-size:11.5px;line-height:18px;padding:0 7px;border-radius:9px;border:1px solid #d1fae5;background:#ecfdf5;color:#047857;white-space:nowrap}
.sw-sync-skip-hint{font-size:11.5px;color:var(--sw-mut)}
.sw-sync-subs{display:flex;flex-direction:column;gap:2px;margin-top:3px}
.sw-sync-sub{font-size:12px;color:var(--sw-mut);overflow-wrap:anywhere;line-height:1.5}
.sw-sync-res{margin-top:4px;font-size:12px;line-height:1.5;font-weight:500}
.sw-sync-res.ok{color:#047857}
.sw-sync-res.same{color:var(--sw-mut)}
.sw-sync-res.err{color:#b91c1c}
/* 单节点详情页独立「批注」区明细（头部统一复用 work.ts 的 .sw-infobar 规范） */
.sw-ucmt-form{padding:8px 10px;border-top:1px solid #e2e8f0;background:#ffffff;display:flex;flex-direction:column;gap:6px}
.sw-ucmt-ta{width:100%;box-sizing:border-box;border:1px solid #cbd5e1;border-radius:8px;padding:6px 8px;font:13px/1.5 inherit;background:#ffffff;color:#0f172a;color-scheme:light;resize:vertical;min-height:54px;outline:none}
.sw-ucmt-ta::placeholder{color:#94a3b8}
.sw-ucmt-ta:focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(59,130,246,.14)}
.sw-ucmt-form-acts{display:flex;justify-content:flex-end;gap:6px}
.sw-ucmt-item{padding:8px 10px;border-bottom:1px solid #f1f5f9;display:flex;flex-direction:column;gap:4px;background:#ffffff}
.sw-ucmt-item:last-child{border-bottom:none}
.sw-ucmt-item.closed{background:#f8fafc;opacity:.82}
.sw-ucmt-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px;color:var(--sw-mut,#64748b)}
.sw-ucmt-src{display:inline-flex;align-items:center;padding:0 6px;height:18px;border-radius:4px;font-size:11px;font-weight:600;flex:none}
.sw-ucmt-src.docx_comments{background:#fef3c7;border:1px solid #fde68a;color:#92400e}
.sw-ucmt-src.inline{background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8}
.sw-ucmt-src.revision{background:#f3e8ff;border:1px solid #e9d5ff;color:#6b21a8}
.sw-ucmt-author{font-weight:600;color:#334155}
.sw-ucmt-date{color:#94a3b8;font-variant-numeric:tabular-nums}
.sw-ucmt-st.done{padding:0 5px;height:17px;line-height:17px;border-radius:4px;background:#ecfdf5;border:1px solid #a7f3d0;color:#047857;font-size:11px}
.sw-ucmt-delask{display:inline-flex;align-items:center;gap:4px}
.sw-ucmt-quote{border-left:2.5px solid #cbd5e1;padding:2px 0 2px 8px;margin:1px 0;font-size:12px;line-height:1.45;color:var(--sw-mut,#64748b);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.sw-ucmt-text{font-size:13px;line-height:1.5;color:#0f172a;white-space:pre-wrap;overflow-wrap:anywhere}
.sw-ucmt-item.closed .sw-ucmt-text{color:var(--sw-mut,#64748b)}
.sw-pick{max-height:320px;overflow:auto;border:1px solid var(--sw-line);border-radius:8px}
.sw-pick-row{display:flex;align-items:flex-start;gap:8px;padding:6px 9px;font-size:13.5px;cursor:pointer;border-bottom:1px solid #f1f2f4;background:#fff;text-align:left;width:100%;border-left:none;border-right:none;border-top:none}
.sw-pick-row:hover{background:#f8faff}
.sw-pick-row.dir{font-weight:600;color:#1d4ed8;align-items:center}
.sw-path{font:13px/1.6 var(--sw-font-mono);color:#4b5563;overflow-wrap:anywhere;word-break:break-all;white-space:pre-wrap}
.sw-pick-ico{flex:none;width:18px;text-align:center;line-height:1.5}
.sw-pick-name{flex:1;min-width:0;overflow-wrap:anywhere;word-break:break-all}
.sw-empty-t{font-weight:600;color:var(--sw-ink);margin-bottom:3px}
.sw-empty-b{line-height:1.75}
.sw-empty-act{margin-top:8px;display:flex;gap:6px;flex-wrap:wrap}
.sw-mat-thumb{width:28px;height:28px;object-fit:cover;border-radius:6px;flex:none;background:#f3f4f6}
.sw-mat-ico{width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;border-radius:6px;background:#eaf1ff;color:#2563eb;font-size:13.5px;flex:none}
.sw-mat-x{border:none;background:transparent;color:var(--sw-mut);cursor:pointer;font-size:16px;line-height:1;padding:0 2px}
.sw-mat-x:hover{color:#b91c1c}
/* 三档自适应布局：平板（768~1024px）默认 52%/48%（支持拖动覆盖）；>=768px 全端支持一键收起/展开目录全宽阅读；手机（<768px）单栏主从切换 */
.sw-body.sw-mode-tablet .sw-detail{width:52%;min-width:300px;max-width:calc(100% - 300px)}
.sw-body.sw-mode-tablet .sw-tree .sw-nd,.sw-body.sw-mode-tablet .sw-tree .sw-node:hover>.sw-nd,.sw-body.sw-mode-tablet .sw-tree .sw-node:focus-within>.sw-nd{display:none}
/* 横竖屏触屏平板（含 1100~1366px 横屏 iPad / Android 平板）兜底隐藏节点树依赖列，避免挤压标题 */
@media (hover:none) and (max-width:1366px),(pointer:coarse) and (max-width:1366px){
  .sw-tree .sw-nd,.sw-tree .sw-node:hover>.sw-nd,.sw-tree .sw-node:focus-within>.sw-nd{display:none}
}
.sw-body.sw-detail-expanded .sw-detail,.sw-body.sw-mode-tablet.sw-tablet-expanded .sw-detail{width:100% !important;max-width:100%;border:1px solid var(--sw-hairline);border-radius:var(--sw-card-rad,12px)}
.sw-body.sw-detail-expanded .sw-dragh,.sw-body.sw-detail-expanded .sw-left,.sw-body.sw-mode-tablet.sw-tablet-expanded .sw-dragh,.sw-body.sw-mode-tablet.sw-tablet-expanded .sw-left{display:none}
.sw-body.sw-mode-mobile .sw-dragh{display:none}
.sw-body.sw-mode-mobile .sw-top-island{margin:0;border-radius:0;border-left:none;border-right:none;border-top:none;box-shadow:none}
.sw-body.sw-mode-mobile>.sw-mid{padding:0}
.sw-body.sw-mode-mobile .sw-left,.sw-body.sw-mode-mobile .sw-detail{border-radius:0;border:none;box-shadow:none}
.sw-body.sw-mode-mobile .sw-detail.is-dual-islands>.sw-panel{gap:0}
.sw-body.sw-mode-mobile .sw-detail.is-dual-islands .sw-detail-ctrl-island,
.sw-body.sw-mode-mobile .sw-detail.is-dual-islands .sw-detail-body-island{border-radius:0;border:none;box-shadow:none}
.sw-body.sw-mode-mobile .sw-detail.is-dual-islands .sw-detail-ctrl-island .sw-panel-subh{border-bottom:1px solid var(--sw-hairline)}
.sw-body.sw-mode-mobile .sw-left>.sw-main{gap:0}
.sw-body.sw-mode-mobile .sw-left-ctrl-island{border-radius:0;border-left:none;border-right:none;border-top:none;box-shadow:none}
.sw-body.sw-mode-mobile .sw-left-tree-island{border-radius:0;border:none;box-shadow:none}
@media (max-width:768px){
  .sw-body .sw-top-island{margin:0;border-radius:0;border-left:none;border-right:none;border-top:none;box-shadow:none}
  .sw-body>.sw-mid{padding:0}
  .sw-body .sw-left,.sw-body .sw-detail{border-radius:0;border:none;box-shadow:none}
  .sw-body .sw-left>.sw-main{gap:0}
  .sw-body .sw-left-ctrl-island{border-radius:0;border-left:none;border-right:none;border-top:none;box-shadow:none}
  .sw-body .sw-left-tree-island{border-radius:0;border:none;box-shadow:none}
}
.sw-body.sw-mode-mobile.sw-mobile-tree .sw-detail{display:none}
.sw-body.sw-mode-mobile.sw-mobile-tree .sw-left{flex:1;width:100%}
.sw-body.sw-mode-mobile.sw-mobile-detail .sw-detail{width:100% !important;min-width:0;max-width:100%;border:none;border-radius:0;box-shadow:none}
.sw-body.sw-mode-mobile.sw-mobile-detail:not(.sw-narrow) .sw-left{display:none}
.sw-body.sw-mode-mobile .sw-drawer{z-index:10}
.sw-body.sw-mode-mobile .sw-drawer>.sw-panel{width:100%;max-width:100%;border-left:none;box-shadow:none;animation:none}
.sw-panel-tocbtn{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:28px;min-height:28px;padding:0 9px;font-size:13px;font-weight:600;border-radius:7px;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;white-space:nowrap}
.sw-panel-tocbtn:hover{background:#dbeafe;border-color:#93c5fd;color:#1e40af}
.sw-panel-tocbtn.on{background:#dbeafe;border-color:#60a5fa;color:#1e40af}
.sw-panel-back{flex:none;display:inline-flex;align-items:center;justify-content:center;height:28px;min-height:28px;padding:0 9px;font-size:13px;font-weight:600;border-radius:7px;background:transparent;border:1px solid transparent;color:#1e293b;white-space:nowrap}
.sw-panel-back:hover{background:rgba(15,23,42,.06);border-color:transparent;color:#0f172a}
.sw-panel-h-acts .sw-panel-expand{width:var(--sw-subbar-h,28px);min-width:var(--sw-subbar-h,28px);height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);padding:0;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--sw-btn-fg)}
.sw-panel-h-acts .sw-panel-expand:hover:not(:disabled){background:rgba(15,23,42,.06);border-color:transparent;color:var(--sw-btn-hov-fg)}
.sw-panel-h-acts .sw-panel-expand.on{background:var(--sw-btn-on-bg);border-color:transparent;color:var(--sw-btn-on-fg)}
/* 手机模式项目顶栏：右侧固定蓝底「合稿预览」，其余全部工具与辅钮在左侧单行横滑轨内平滑滑动、零重叠 */
.sw-body.sw-mode-mobile .sw-head,.sw-body.sw-mode-mobile .sw-top-island>.sw-head{padding:7px 10px}
.sw-body.sw-mode-mobile .sw-h1.sw-h1-proj{gap:4px;padding:0}
.sw-body.sw-mode-mobile .sw-h1.sw-h1-proj .sw-h1-scroll{flex:1 1 auto;min-width:0;display:flex;align-items:center;flex-wrap:nowrap;gap:4px;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none;padding-right:14px;-webkit-mask-image:linear-gradient(to right,#000 0%,#000 calc(100% - 18px),transparent 100%);mask-image:linear-gradient(to right,#000 0%,#000 calc(100% - 18px),transparent 100%)}
.sw-body.sw-mode-mobile .sw-h1.sw-h1-proj .sw-h1-acts{flex:none;overflow:visible;margin-left:0;padding-left:0;border-left:none;gap:4px}
.sw-body.sw-mode-mobile .sw-h1.sw-h1-proj .sw-h1-nav{position:static;box-shadow:none;padding:0 6px}
.sw-body.sw-mode-mobile .sw-h1.sw-h1-proj .sw-h1-nav-lbl{display:none}
.sw-body.sw-mode-mobile .sw-h1-tabs-zone{gap:4px}
.sw-body.sw-mode-mobile .sw-h1-tabs-zone>.sw-tabbar{gap:4px;padding:0;border:none}
.sw-body.sw-mode-mobile .sw-h1-tabs-zone>.sw-tabbar .sw-tablist{display:none}
.sw-body.sw-mode-mobile .sw-h1-tabs-zone>.sw-tabbar .sw-tabbar-cur{display:flex;flex:1 1 auto;min-width:0}
.sw-body.sw-mode-mobile .sw-tabbar-cur{display:flex;flex:1 1 auto;min-width:0;align-items:center;gap:6px;height:29px;padding:0 8px;border:1px solid #bfdbfe;border-radius:8px;background:#eff6ff;color:#1d4ed8;font-size:13px;font-weight:600;box-sizing:border-box}
.sw-body.sw-mode-mobile .sw-tabbar-cur-n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-body.sw-mode-mobile .sw-tabbar-cur-p{flex:none;font-size:11.5px;font-weight:500;color:#3b82f6;font-variant-numeric:tabular-nums}
.sw-body.sw-mode-mobile .sw-taball-btn{padding:0 8px;font-size:12px}
.sw-body.sw-mode-mobile .sw-h1-tabs-zone>.sw-tabbar .sw-taball-lbl-full{display:none}
.sw-body.sw-mode-mobile .sw-h1-tabs-zone>.sw-tabbar .sw-taball-lbl-short{display:inline}
.sw-body.sw-mode-mobile .sw-h1-right-acts{gap:4px}
.sw-body.sw-mode-mobile .sw-h1.sw-h1-proj .sw-h1-sep{display:none}
.sw-body.sw-mode-mobile .sw-h1.sw-h1-proj .sw-h1-pri-dock{flex:none;margin-left:0;padding-left:4px;border-left:none}
.sw-body.sw-mode-mobile .sw-h1.sw-h1-proj .sw-h1-pri{flex:none;padding:0 10px;font-size:13px;white-space:nowrap}
/* 中/小屏首页底部安全留白（避让左下角「工作台助手」悬浮胶囊） */
@media (max-width:1024px){
  .sw-root .sw-home-main-in{padding-bottom:calc(88px + env(safe-area-inset-bottom, 0px))}
}
/* 移动端首页适配（<=768px）：单行顶栏 + 满铺零边距回退，卡片单列（与顶栏 <=768px 断点完全对齐） */
@media (max-width:768px){
  .sw-root .sw-entry{padding:0;gap:0}
  .sw-root .sw-home-topbar{height:var(--sw-topbar-h);min-height:var(--sw-topbar-h);flex-direction:row;flex-wrap:nowrap;align-items:center;justify-content:space-between;gap:6px;padding:0 10px 0 12px;border-radius:0;border-left:none;border-right:none;border-top:none;box-shadow:none}
  .sw-root .sw-home-main{border-radius:0;border:none;box-shadow:none}
  .sw-root .sw-home-topbar-r{display:none}
  .sw-root .sw-home-topbar-mobquick{display:inline-flex}
  .sw-root .sw-home-main-in{padding:16px 12px calc(88px + env(safe-area-inset-bottom, 0px));gap:14px}
  .sw-root .sw-dlgs{grid-template-columns:1fr;gap:10px}
  .sw-root .sw-dlg{width:100%;padding:14px 16px}
}
@container sw-root (max-width:768px){
  .sw-root .sw-entry{padding:0;gap:0}
  .sw-root .sw-home-topbar{height:var(--sw-topbar-h);min-height:var(--sw-topbar-h);flex-direction:row;flex-wrap:nowrap;align-items:center;justify-content:space-between;gap:6px;padding:0 10px 0 12px;border-radius:0;border-left:none;border-right:none;border-top:none;box-shadow:none}
  .sw-root .sw-home-main{border-radius:0;border:none;box-shadow:none}
  .sw-root .sw-home-topbar-r{display:none}
  .sw-root .sw-home-topbar-mobquick{display:inline-flex}
  .sw-root .sw-home-main-in{padding:16px 12px calc(88px + env(safe-area-inset-bottom, 0px));gap:14px}
  .sw-root .sw-dlgs{grid-template-columns:1fr;gap:10px}
  .sw-root .sw-dlg{width:100%;padding:14px 16px}
}
/* 手机端（<=768px）：弹出菜单自动转为贴底圆角 ActionSheet，配 44px 拇指舒适热区，绝不溢出视口 */
@media (max-width:768px){
  .sw-ctxmenu,.sw-be-ctx,.sw-ap-ctx{position:fixed;left:8px !important;right:8px !important;bottom:max(8px,env(safe-area-inset-bottom)) !important;top:auto !important;max-width:none;max-height:60vh;overflow-y:auto;border-radius:14px;padding:6px;z-index:9999;box-shadow:0 16px 40px rgba(15,23,42,.26),0 2px 10px rgba(15,23,42,.10)}
  .sw-ctxitem,.sw-be-ctx-item,.sw-ap-ctx-item{min-height:44px;padding:10px 14px;font-size:15px;border-radius:10px}
}
/* 竖屏手机 / 折叠屏外屏（<=720px）：统计条双行防截字 + 顶栏零横滚编排 + 单行当前项目切换条 */
@media (max-width:720px){
  .sw-stats{margin:8px 8px 2px;padding:3px;height:auto;min-height:44px;overflow-x:auto;scrollbar-width:none}
  .sw-stats::-webkit-scrollbar{display:none}
  .sw-stat{flex:1 1 0;min-width:46px;flex-direction:column;gap:1px;height:auto;padding:4px 2px}
  .sw-stat-blocked{flex:1 1 0}
  .sw-stat .n{font-size:13.5px;line-height:1.2}
  .sw-stat .l{font-size:11px;line-height:1.2;max-width:100%;overflow:visible;text-overflow:clip}
  .sw-stat-log{flex:1.15 1 0;min-width:52px;padding:4px 3px}
  .sw-logcell{gap:6px}
  .sw-logcell-h{flex-direction:column;gap:1px}
  .sw-logcell-ico{display:none}
  .sw-head,.sw-body.sw-mode-mobile .sw-head{padding:7px 10px}
  .sw-h1.sw-h1-proj,.sw-body.sw-mode-mobile .sw-h1.sw-h1-proj{gap:4px;padding:0}
  .sw-h1.sw-h1-proj .sw-h1-scroll{flex:1 1 auto;min-width:0;display:flex;align-items:center;flex-wrap:nowrap;gap:4px;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none;padding-right:14px;-webkit-mask-image:linear-gradient(to right,#000 0%,#000 calc(100% - 18px),transparent 100%);mask-image:linear-gradient(to right,#000 0%,#000 calc(100% - 18px),transparent 100%)}
  .sw-h1.sw-h1-proj .sw-h1-acts{flex:none;overflow:visible;margin-left:0;padding-left:0;border-left:none;gap:4px}
  .sw-h1.sw-h1-proj .sw-h1-nav,.sw-body.sw-mode-mobile .sw-h1.sw-h1-proj .sw-h1-nav{position:static;box-shadow:none;padding:0 8px}
  .sw-h1.sw-h1-proj .sw-h1-sep{display:none}
  .sw-h1.sw-h1-proj .sw-h1-pri-dock{flex:none;margin-left:0;padding-left:6px;border-left:1px solid var(--sw-line,#e2e8f0)}
  .sw-h1.sw-h1-proj .sw-h1-sub{padding:0 8px}
  .sw-h1.sw-h1-proj .sw-h1-pri{padding:0 10px;font-size:13px;white-space:nowrap}
  .sw-tabbar{gap:6px;padding:5px 10px 6px;border-bottom:1px solid #eef2f7}
  .sw-h1-tabs-zone>.sw-tabbar{padding:0;border-bottom:none;gap:4px}
  .sw-h1-tabs-zone{gap:4px}
  .sw-h1-right-acts{gap:4px}
  .sw-h1.sw-h1-proj .sw-h1-nav-lbl{display:none}
  .sw-h1.sw-h1-proj .sw-h1-pri-dock{border-left:none;padding-left:0}
  .sw-tabbar .sw-tablist,.sw-tabbar>.sw-grow{display:none}
  .sw-tabbar-cur{display:flex;flex:1;min-width:0;align-items:center;gap:6px;height:29px;padding:0 8px;border:1px solid #bfdbfe;border-radius:8px;background:#eff6ff;color:#1d4ed8;font-size:13px;font-weight:600;box-sizing:border-box}
  .sw-tabbar-cur-n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .sw-tabbar-cur-p{flex:none;font-size:11.5px;font-weight:500;color:#3b82f6;font-variant-numeric:tabular-nums}
  .sw-taball-lbl-full{display:none}
  .sw-taball-lbl-short{display:inline}
  .sw-taball-btn{padding:0 8px;font-size:12px}
}
@media (max-width:520px){
  .sw-h1.sw-h1-proj .sw-h1-sub{display:none}
  .sw-h1-more-deliv-fallback{display:flex}
}
/* 触屏设备友好：取消 hover 才显现的弱化并保证主要操作按钮最小热区舒适 */
@media (pointer:coarse){
  .sw-tab-x{opacity:.85;padding:4px 6px}
  .sw-btn,.sw-mini,.sw-home-navbtn,.sw-panel-back{min-height:36px}
  .sw-h1.sw-h1-proj .sw-h1-nav,.sw-h1.sw-h1-proj .sw-h1-tool,.sw-h1.sw-h1-proj .sw-h1-sub,.sw-h1.sw-h1-proj .sw-h1-pri{min-height:36px}
  .sw-node{min-height:38px;padding:5px 8px}
  .sw-mod-h{min-height:36px;padding:5px 8px}
  .sw-panel-h-acts .sw-btn,.sw-panel-h-acts .sw-mini{height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);padding:0 9px}
  .sw-panel-subh-acts .sw-btn,.sw-panel-subh-acts .sw-art-btn{height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);padding:0 9px}
  .sw-md-tblwrap,.sw-tbl-body{overflow-x:auto;-webkit-overflow-scrolling:touch;max-width:100%}
  .sw-dragh::before{content:'';position:absolute;top:0;bottom:0;left:-6px;right:-6px;background:transparent}
}
/* 小屏目录树紧凑化（<=768px）：收紧每层缩进至 10px、折叠箭头 12px、连接线 8px，释放标题展示宽度 */
@media (max-width:768px){
  .sw-tree{--sw-tree-indent:10px;--sw-tree-line-w:8px}
  .sw-tree .sw-caret{width:12px}
  .sw-tree .sw-mod-sub>.sw-kids>.sw-node::before{width:8px}
  .sw-tree .sw-mod-h,.sw-tree .sw-node{gap:4px;padding-right:4px}
}
/* 全局工具栏等高规范与通用横向可滑容器 HScrollBar（32px 主栏 / 28px 次栏 / 6px 间隙 / 严格单行不折字） */
/* 全站顶栏「主标题 + 副行状态」分层规范（总高 ~33px，非按钮状态标签/元数据统一收纳至标题正下方） */
.sw-hdr-titlewrap{display:flex;flex-direction:column;justify-content:center;gap:2px;min-width:0;flex:0 1 auto}
.sw-hdr-title{font-size:14.5px;font-weight:650;line-height:1.25;color:var(--sw-ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-hdr-submeta{display:flex;align-items:center;gap:6px;font-size:11.5px;line-height:1.2;color:var(--sw-mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.sw-hdr-submeta .sw-badge,.sw-hdr-submeta .sw-ns,.sw-hdr-submeta .sw-reconfirm,.sw-hdr-submeta .sw-deliv-bd,.sw-hdr-submeta .sw-depsbd,.sw-hdr-submeta .sw-rev-badge,.sw-hdr-submeta .sw-nlm-cntpill{padding:0 5px;height:17px;min-height:17px;line-height:17px;font-size:11px;border-radius:4px;display:inline-flex;align-items:center;box-sizing:border-box;flex:none;white-space:nowrap}
.sw-hdr-submeta .sw-kind{font-size:11px;line-height:17px;color:var(--sw-mut)}
.sw-hdr-submeta .sw-hdr-dot{color:#cbd5e1;flex:none;user-select:none}
.sw-hdr-submeta .sw-art-cnt,.sw-hdr-submeta .sw-art-at{font-size:11.5px;line-height:17px;color:var(--sw-mut);white-space:nowrap;font-variant-numeric:tabular-nums}
.sw-hdr-submeta .sw-vbd{height:17px;min-height:17px;line-height:15px;padding:0 6px;font-size:11px}
.sw-hdr-submeta .sw-nlm-qtip{width:14px;height:14px;font-size:10px}
.sw-panel-h-titlewrap{flex:1 1 0;min-width:0;max-width:100%;overflow:hidden}
.sw-panel-h-titlewrap .sw-hdr-submeta{flex-wrap:wrap;row-gap:3px;overflow:visible;white-space:normal}
.sw-panel-h-titlewrap .sw-panel-title{font-size:15.5px;font-weight:700;line-height:1.25}
.sw-sheet-h,.sw-sheet-f,.sw-rev-head,.sw-vc-head{gap:8px}
.sw-sheet-h>.sw-sheet-t{white-space:nowrap;flex:none}
.sw-sheet-h>.sw-btn,.sw-sheet-h>.sw-mini,.sw-sheet-h>button,.sw-sheet-h>select,.sw-sheet-h>.sw-seg,.sw-sheet-h>.sw-nlm-vseg,.sw-sheet-h .sw-edseg,
.sw-sheet-h .sw-edhead-acts>.sw-btn,.sw-sheet-h .sw-edhead-acts>.sw-mini,.sw-sheet-h .sw-edhead-acts>button,.sw-sheet-h .sw-edhead-acts>.sw-edseg,
.sw-sheet-f>.sw-btn,.sw-sheet-f>.sw-mini,.sw-sheet-f>select,.sw-sheet-h .sw-covlib-hacts>.sw-btn,.sw-sheet-h .sw-covlib-hacts>.sw-mini,
.sw-sheet-h .sw-covlib-hacts>button,.sw-sheet-h .sw-covlib-hacts>select,.sw-rev-head .sw-btn,.sw-rev-head .sw-mini,.sw-rev-head select,
.sw-rev-head .sw-seg,.sw-rev-head .sw-nlm-vseg,.sw-vc-head>.sw-btn,.sw-vc-head>.sw-mini,.sw-vc-head>button,.sw-vc-head>select,.sw-vc-head>.sw-seg,
.sw-vc-head>.sw-nlm-vseg,.sw-hscroll.is-bar>.sw-hscroll-inner>.sw-btn,.sw-hscroll.is-bar>.sw-hscroll-inner>.sw-mini,
.sw-hscroll.is-bar>.sw-hscroll-inner>button,.sw-hscroll.is-bar>.sw-hscroll-inner>select,.sw-hscroll.is-bar>.sw-hscroll-inner>.sw-seg,
.sw-hscroll.is-bar>.sw-hscroll-inner>.sw-nlm-vseg{height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;line-height:1;white-space:nowrap;flex-shrink:0}
.sw-sheet-h>.sw-x,.sw-rev-head .sw-x,.sw-vc-head>.sw-x{width:var(--sw-bar-h,32px);height:var(--sw-bar-h,32px);min-width:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);padding:0;flex-shrink:0}
.sw-rev-dhead>.sw-x{width:var(--sw-bar-h,32px);height:var(--sw-bar-h,32px);min-width:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);padding:0;flex-shrink:0}
.sw-covlib-subbar,.sw-hscroll{gap:var(--sw-bar-gap,6px)}
.sw-covlib-subbar .sw-btn,.sw-covlib-subbar .sw-mini,.sw-covlib-subbar select,.sw-covlib-subbar .sw-seg,.sw-covlib-subbar .sw-nlm-vseg,
.sw-covlib-subbar .sw-edseg,.sw-hscroll.is-sub>.sw-hscroll-inner>.sw-btn,.sw-hscroll.is-sub>.sw-hscroll-inner>.sw-mini,
.sw-hscroll.is-sub>.sw-hscroll-inner>button,.sw-hscroll.is-sub>.sw-hscroll-inner>select,.sw-hscroll.is-sub>.sw-hscroll-inner>.sw-seg,
.sw-hscroll.is-sub>.sw-hscroll-inner>.sw-nlm-vseg,.sw-hscroll.is-sub>.sw-hscroll-inner>.sw-edseg,.sw-hscroll.is-sub>.sw-hscroll-inner>.sw-ap-seg{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;line-height:1;white-space:nowrap;flex-shrink:0}
.sw-hscroll-inner>.sw-seg>button,.sw-hscroll-inner>.sw-nlm-vseg>button,.sw-hscroll-inner>.sw-edseg>button,.sw-hscroll-inner>.sw-ap-seg>button,.sw-covlib-subbar .sw-edseg>button,.sw-covlib-subbar .sw-nlm-vseg>button,.sw-sheet-h .sw-edseg>.sw-edseg-b{height:100%;min-height:0;line-height:1;white-space:nowrap;flex-shrink:0}
.sw-hscroll-wrap{position:relative;display:flex;align-items:center;min-width:0;max-width:100%;overflow:visible}
.sw-hscroll-wrap.has-overflow{overflow:hidden}
.sw-hscroll{display:flex;align-items:center;flex-wrap:nowrap;width:100%;min-width:0;overflow:visible;-webkit-overflow-scrolling:touch;scrollbar-width:none;box-sizing:border-box}
.sw-hscroll.is-scrollable{overflow-x:auto;overflow-y:hidden}
.sw-hscroll.is-dragging,.sw-h1.sw-h1-proj .sw-h1-scroll.is-dragging{cursor:grabbing;user-select:none}
.sw-hscroll::-webkit-scrollbar{display:none}
.sw-hscroll-inner{display:inline-flex;align-items:center;flex-wrap:nowrap;gap:var(--sw-bar-gap,6px);flex:none;min-width:100%;box-sizing:border-box}
.sw-hscroll-inner>*{flex-shrink:0}
.sw-hscroll-inner button,.sw-hscroll-inner select{white-space:nowrap;flex-shrink:0}
.sw-hscroll-inner.is-hinting{animation:sw-hscroll-hint .9s cubic-bezier(.22,.61,.36,1) 1}
@keyframes sw-hscroll-hint{0%{transform:translateX(0)}38%{transform:translateX(-14px)}100%{transform:translateX(0)}}
.sw-hscroll-fade{position:absolute;top:0;bottom:0;width:28px;pointer-events:none;z-index:2;display:flex;align-items:center;opacity:0;transition:opacity .18s ease}
.sw-hscroll-fade.left{left:0;justify-content:flex-start;padding-left:3px;background:linear-gradient(to right,var(--sw-hscroll-bg,#fff) 32%,rgba(255,255,255,0))}
.sw-hscroll-fade.right{right:0;justify-content:flex-end;padding-right:3px;background:linear-gradient(to left,var(--sw-hscroll-bg,#fff) 32%,rgba(255,255,255,0))}
.sw-hscroll-fade.on{opacity:1}
.sw-hscroll-arrow{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:999px;background:rgba(241,245,249,.9);color:rgba(71,85,105,.75);font-size:11px;font-weight:700;line-height:1;box-shadow:0 1px 2px rgba(15,23,42,.08);transition:background-color .12s,color .12s,box-shadow .12s}
.sw-hscroll-fade.on .sw-hscroll-arrow{pointer-events:auto;cursor:pointer}
.sw-hscroll-fade.on .sw-hscroll-arrow:hover{background:#e2e8f0;color:#0f172a;box-shadow:0 1px 4px rgba(15,23,42,.16)}
.sw-workhead-hs{width:100%;--sw-hscroll-bg:var(--sw-pane-main)}
.sw-workhead-hs .sw-hscroll-inner{display:inline-flex;width:max-content;min-width:100%}
.sw-workhead-hs .sw-toolbar,.sw-workhead-hs .sw-toolbar.compact{width:max-content;min-width:100%}
/* 全站共用左右浮层抽屉 SideDrawer（position:absolute 覆盖工作台容器，不挤压中间画布，支持 Esc 与遮罩关闭） */
.sw-sidedrawer{position:absolute;inset:0;z-index:35;display:flex;align-items:stretch;overflow:hidden}
.sw-sidedrawer.is-left{justify-content:flex-start}
.sw-sidedrawer.is-right{justify-content:flex-end}
.sw-sidedrawer-mask{position:absolute;inset:0;background:rgba(15,23,42,.38);animation:sw-sd-fade .18s ease-out}
.sw-sidedrawer-panel{position:relative;z-index:1;height:100%;min-height:0;max-width:100%;background:#fff;display:flex;flex-direction:column;overflow:hidden;padding-bottom:env(safe-area-inset-bottom, 0px);box-sizing:border-box}
.sw-sidedrawer.is-left>.sw-sidedrawer-panel{box-shadow:4px 0 24px rgba(15,23,42,.18);border-radius:0 12px 12px 0;animation:sw-sd-in-l .2s cubic-bezier(.22,1,.36,1)}
.sw-sidedrawer.is-right>.sw-sidedrawer-panel{box-shadow:-4px 0 24px rgba(15,23,42,.18);border-radius:12px 0 0 12px;animation:sw-sd-in-r .2s cubic-bezier(.22,1,.36,1)}
@keyframes sw-sd-in-l{from{transform:translateX(-100%)}to{transform:translateX(0)}}
@keyframes sw-sd-in-r{from{transform:translateX(100%)}to{transform:translateX(0)}}
@keyframes sw-sd-fade{from{opacity:0}to{opacity:1}}
@media (prefers-reduced-motion:reduce){
  .sw-hscroll-inner.is-hinting{animation:none}
  .sw-sidedrawer-mask,.sw-sidedrawer.is-left>.sw-sidedrawer-panel,.sw-sidedrawer.is-right>.sw-sidedrawer-panel{animation:none}
}
/* 全站共用轻量单色 SVG 图标与 ? 信息帮助气泡组件（InfoHelpButton） */
.sw-ui-ico{display:inline-block;flex:none;vertical-align:middle}
.sw-info-help{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:none}
.sw-info-help-btn{width:var(--sw-bar-h,32px);height:var(--sw-bar-h,32px);min-width:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);padding:0;border:1px solid #e2e8f0;border-radius:999px;background:#f8fafc;color:var(--sw-mut,#64748b);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;box-sizing:border-box;flex:none;transition:background-color .12s,border-color .12s,color .12s}
.sw-info-help-btn:hover{background:#f1f5f9;border-color:#cbd5e1;color:#0f172a}
.sw-info-help-btn.on{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-info-help-btn.is-compact,.sw-covlib-subbar .sw-info-help-btn,.sw-hscroll.is-sub .sw-info-help-btn,.sw-toolbar-r2 .sw-info-help-btn{width:var(--sw-subbar-h,28px);height:var(--sw-subbar-h,28px);min-width:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px)}
.sw-info-help-pop{position:fixed;z-index:110;min-width:220px;max-width:min(360px,calc(100vw - 16px));padding:10px 12px;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;box-shadow:0 12px 32px rgba(15,23,42,.16),0 2px 6px rgba(15,23,42,.06);color:var(--sw-ink);font-family:var(--sw-font-sans);font-size:12.5px;line-height:1.55;text-align:left;box-sizing:border-box;display:flex;flex-direction:column;gap:6px}
[data-sw-im-dock="1"] .sw-info-help-pop{max-width:min(360px,calc(100vw - var(--sw-im-dock-w,0px) - 16px))}
.sw-info-help-pop.is-abs{position:absolute;top:calc(100% + 6px);right:0}
.sw-info-help-pop.is-abs.align-left{right:auto;left:0}
.sw-info-help-hd{font-size:13px;font-weight:600;color:#0f172a;padding-bottom:5px;border-bottom:1px solid #f1f5f9}
.sw-info-help-list{display:flex;flex-direction:column;gap:5px}
.sw-info-help-kv{display:flex;align-items:baseline;justify-content:space-between;gap:12px;font-size:12.5px;line-height:1.45}
.sw-info-help-k{color:var(--sw-mut,#64748b);flex:none}
.sw-info-help-v{color:#0f172a;font-weight:500;text-align:right;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.sw-info-help-text{color:var(--sw-ink2,#475569);font-size:12.5px;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere}
/* 手机窄屏（<=768px）：隐藏模块树依赖副行、压缩顶栏/页签垂直留白、将控制条合并为单行 30px 横向可滑条 */
@media (max-width:768px){
  .sw-sheet-h,.sw-sheet-f,.sw-rev-head,.sw-vc-head{gap:var(--sw-bar-gap,6px)}
  .sw-hscroll-wrap{overflow:hidden}
  .sw-hscroll{overflow-x:auto;overflow-y:hidden}
  .sw-workhead-hs .sw-hscroll-inner{display:inline-flex;width:auto;min-width:100%}
  .sw-tree .sw-nd,.sw-tree .sw-node:hover>.sw-nd,.sw-tree .sw-node:focus-within>.sw-nd{display:none}
  .sw-head,.sw-body.sw-mode-mobile .sw-head{padding:5px 10px}
  .sw-h1.sw-h1-proj{min-height:30px;gap:4px;padding:0}
  .sw-h1.sw-h1-proj .sw-h1-scroll{flex:1 1 auto;min-width:0;display:flex;align-items:center;flex-wrap:nowrap;gap:4px;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none;padding-right:14px;-webkit-mask-image:linear-gradient(to right,#000 0%,#000 calc(100% - 18px),transparent 100%);mask-image:linear-gradient(to right,#000 0%,#000 calc(100% - 18px),transparent 100%)}
  .sw-h1.sw-h1-proj .sw-h1-acts{flex:none;overflow:visible;margin-left:0;padding-left:0;border-left:none;gap:4px}
  .sw-h1.sw-h1-proj .sw-h1-nav{position:static;box-shadow:none;padding:0 8px}
  .sw-h1.sw-h1-proj .sw-h1-sep{display:none}
  .sw-h1.sw-h1-proj .sw-h1-pri-dock{flex:none;margin-left:0;padding-left:6px;border-left:1px solid var(--sw-line,#e2e8f0)}
  .sw-h1.sw-h1-proj .sw-h1-nav,.sw-h1.sw-h1-proj .sw-h1-tool,.sw-h1.sw-h1-proj .sw-h1-sub,.sw-h1.sw-h1-proj .sw-h1-pri{height:30px;min-height:30px}
  .sw-h1.sw-h1-proj .sw-h1-pri{padding:0 10px;font-size:13px;white-space:nowrap}
  .sw-tabbar{padding:4px 10px}
  .sw-tabbar-cur{display:flex;flex:1;min-width:0;align-items:center;gap:6px;height:27px;padding:0 8px;border:1px solid #bfdbfe;border-radius:8px;background:#eff6ff;color:#1d4ed8;font-size:13px;font-weight:600;box-sizing:border-box}
  .sw-tabbar-cur-n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .sw-tabbar-cur-p{flex:none;font-size:11.5px;font-weight:500;color:#3b82f6;font-variant-numeric:tabular-nums}
  .sw-taball-btn{padding:0 8px;font-size:12px}
  .sw-tabonly{height:27px}
  .sw-stats{margin:5px 8px 2px}
  .sw-workhead{padding:0 8px}
  .sw-body .sw-toolbar,.sw-body .sw-toolbar.compact{flex-direction:row;align-items:center;flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none;gap:6px;padding:4px 0;height:auto}
  .sw-body .sw-workhead-hs .sw-toolbar,.sw-body .sw-workhead-hs .sw-toolbar.compact{overflow-x:visible;width:max-content;min-width:100%}
  .sw-body .sw-toolbar::-webkit-scrollbar{display:none}
  .sw-toolbar-r1,.sw-toolbar-r2,.sw-toolbar-pri,.sw-toolbar-aux{display:contents}
  .sw-toolbar-pri>.sw-mini,.sw-toolbar-pri>.sw-filter-n{order:1;flex:none}
  .sw-toolbar .sw-seg{order:2;flex:none;height:var(--sw-subbar-h,28px)}
  .sw-toolbar .sw-seg button{padding:0 8px;font-size:12.5px}
  .sw-toolbar-aux>.sw-mini,.sw-toolbar-aux>.sw-tb-fold-grp,.sw-toolbar-aux>.sw-tb-sep{order:3;flex:none}
  .sw-toolbar .sw-mini,.sw-toolbar.compact .sw-toolbar-r2 .sw-mini,.sw-toolbar-r2 .sw-mini{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);padding:0 9px;font-size:12.5px;flex:none}
  .sw-toolbar .sw-mini.sw-tb-run-idle{padding:0 8px}
}
/* 移动端页内全双向滑屏返回轻提示胶囊（仅触屏窄屏滑动越过提示阈值时浮现） */
.sw-swipe-back-pill{position:fixed;top:50%;z-index:140;pointer-events:none;opacity:0;padding:7px 13px;border-radius:999px;background:rgba(15,23,42,.84);color:#f8fafc;border:1px solid rgba(255,255,255,.16);box-shadow:0 8px 24px rgba(15,23,42,.22);font-size:12.5px;font-weight:600;line-height:1.2;letter-spacing:.01em;white-space:nowrap;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);transition:opacity .12s ease,background-color .14s ease,border-color .14s ease,color .14s ease;transform:translate3d(0,-50%,0)}
.sw-swipe-back-pill.is-left{left:10px;right:auto}
.sw-swipe-back-pill.is-right{right:10px;left:auto}
.sw-swipe-back-pill.is-show{opacity:.9}
.sw-swipe-back-pill.is-ready{background:rgba(37,99,235,.95);border-color:rgba(147,197,253,.55);color:#ffffff;box-shadow:0 10px 28px rgba(37,99,235,.34)}
/* Prompt 573：拖拽调整并排/详情宽度期间禁选字并暂停 transition，避免动画拖影与重绘卡顿 */
[data-sw-im-resizing="1"] .sw-root,[data-sw-im-resizing="1"] .sw-im-modal{user-select:none;-webkit-user-select:none}
[data-sw-im-resizing="1"] .sw-body,[data-sw-im-resizing="1"] .sw-body *,[data-sw-im-resizing="1"] .sw-im-modal,[data-sw-im-resizing="1"] .sw-im-modal *{transition:none !important}
/* 单行超长文本与动态胶囊统一自动平滑往返滚动（未溢出零动画，透明渐隐天然适配任意亮暗/胶囊底色） */
.sw-mq-wrap{display:block;max-width:100%;min-width:0;overflow:hidden;white-space:nowrap;box-sizing:border-box}
.sw-mq-wrap.is-inline{display:inline-block;vertical-align:middle}
.sw-mq-wrap.sw-pill-mq{max-width:var(--sw-pill-text-cap,6em);flex:0 1 auto;min-width:0;line-height:1.35;vertical-align:middle}
.sw-mq-inner{display:inline-block;white-space:nowrap;will-change:auto}
.sw-mq-wrap.is-overflow,.sw-mq-wrap[data-sw-mq-state="overflow"]{text-align:left;-webkit-mask-image:linear-gradient(90deg,#000 0,#000 calc(100% - 14px),transparent 100%);mask-image:linear-gradient(90deg,#000 0,#000 calc(100% - 14px),transparent 100%)}
.sw-mq-wrap.sw-pill-mq.is-overflow,.sw-mq-wrap.sw-pill-mq[data-sw-mq-state="overflow"]{-webkit-mask-image:linear-gradient(90deg,#000 0,#000 calc(100% - 10px),transparent 100%);mask-image:linear-gradient(90deg,#000 0,#000 calc(100% - 10px),transparent 100%)}
.sw-mq-wrap.is-overflow>.sw-mq-inner,.sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner{will-change:transform;animation:sw-marquee-pingpong var(--sw-mq-dur,8s) linear infinite}
.sw-mq-wrap.is-overflow:active>.sw-mq-inner,.sw-mq-wrap.is-overflow:focus-within>.sw-mq-inner,.sw-mq-wrap[data-sw-mq-state="overflow"]:active>.sw-mq-inner,.sw-mq-wrap[data-sw-mq-state="overflow"]:focus-within>.sw-mq-inner{animation-play-state:paused}
@media (hover: hover) and (pointer: fine){
  .sw-mq-wrap.is-overflow:hover>.sw-mq-inner,.sw-mq-wrap[data-sw-mq-state="overflow"]:hover>.sw-mq-inner{animation-play-state:paused}
}
.sw-mq-wrap.is-offscreen>.sw-mq-inner,.sw-mq-wrap[data-sw-mq-offscreen="1"]>.sw-mq-inner{animation-play-state:paused;will-change:auto}
@keyframes sw-marquee-pingpong{0%,16%{transform:translateX(0)}64%,82%{transform:translateX(var(--sw-mq-dist,0px))}100%{transform:translateX(0)}}
@media (prefers-reduced-motion:reduce){
  .sw-mq-wrap.is-overflow,.sw-mq-wrap[data-sw-mq-state="overflow"]{-webkit-mask-image:none;mask-image:none;text-overflow:ellipsis}
  .sw-mq-wrap.is-overflow>.sw-mq-inner,.sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner{animation:none;transform:none;will-change:auto;max-width:100%;overflow:hidden;text-overflow:ellipsis;vertical-align:bottom}
}
`

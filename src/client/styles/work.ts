/** 工作台样式：附件卡片、素材库、编辑/预览、节点库变更对比、树与详情栏（严格保持原声明顺序） */
export const WORK_CSS = `
/* ---- v0.16.0：附件卡片（节点补充内容（文件） + 补充内容（说明）历史 + 暂存区共用同一套外观） ---- */
.sw-mat-ver{flex:none;font-size:11px;line-height:1.5;padding:0 4px;border-radius:999px;border:1px solid #c7d2fe;background:#eef2ff;color:#3730a3;font-variant-numeric:tabular-nums}
.sw-atts{display:flex;flex-wrap:wrap;gap:6px}
.sw-att{display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:4px 6px 4px 4px;border:1px solid #e3e8ef;border-radius:10px;background:#fff;font-size:13.5px}
.sw-att:hover{border-color:#bfd3ff;background:#f8fbff}
.sw-att-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:150px;color:#1f2937}
.sw-att-b{display:flex;flex-direction:column;min-width:0}
.sw-att-meta{font-size:11.5px;color:var(--sw-mut);white-space:nowrap}
/* ---- v0.16.2：素材库弹层 = 固定素材库根目录（没有上一级 / 面包屑 / 子目录行） ---- */
.sw-mat-open{font:inherit;font-size:13px;line-height:1.4;color:var(--sw-mut);border:none;background:none;cursor:pointer;padding:2px 1px;white-space:nowrap;flex:none}
.sw-mat-open:hover:not(:disabled){color:#1d4ed8;text-decoration:underline}
.sw-mat-open:disabled{opacity:.5;cursor:not-allowed}
.sw-sheet-h .sw-mat-open{margin-left:2px}
.sw-mat-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;row-gap:6px;font-size:13px;color:var(--sw-mut);margin:0 0 5px}
.sw-mat-all{display:inline-flex;align-items:center;gap:6px;font-size:13.5px;color:var(--sw-ink);cursor:pointer;user-select:none;flex:none}
.sw-mat-all input,.sw-mat-row input{width:14px;height:14px;margin:0;accent-color:#2563eb;cursor:pointer;flex:none}
.sw-mat-cnt{color:var(--sw-mut);white-space:nowrap}
.sw-mat-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap;row-gap:6px;flex:none;margin-left:auto}
.sw-mat-acts .sw-btn{flex:none;white-space:nowrap;min-width:58px}
.sw-mat-sel{font-size:13.5px;color:var(--sw-ink);font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-mat-warn{font-size:13px;color:#b45309;white-space:nowrap}
.sw-mat-list{max-height:min(48vh,380px)}
.sw-mat-list .sw-pick-row{box-sizing:border-box}
.sw-mat-row{align-items:center}
.sw-mat-size{flex:none;font-size:12px;color:var(--sw-mut);white-space:nowrap;font-variant-numeric:tabular-nums}
/* P8：补充内容（文件）每行的关联状态徽标（已关联绿 / 未关联灰） */
.sw-mat-linked{flex:none;font-size:12px;line-height:1.5;padding:1px 6px;border-radius:999px;background:#dcfce7;color:#15803d;border:1px solid #bbf7d0;white-space:nowrap}
.sw-mat-unlinked{flex:none;font-size:12px;line-height:1.5;padding:1px 6px;border-radius:999px;background:#f3f4f6;color:#6b7280;border:1px solid #e5e7eb;white-space:nowrap}
.sw-mat-row .sw-pick-name{min-width:0}
.sw-matview{position:fixed;top:44px;left:0;right:0;bottom:0;background:rgba(15,23,42,.72);display:flex;align-items:center;justify-content:center;z-index:130;cursor:zoom-out;padding:20px 24px 24px;box-sizing:border-box;-webkit-app-region:no-drag;app-region:no-drag}
.sw-matview-box{position:relative;display:inline-flex;align-items:center;justify-content:center;min-width:0;min-height:0;max-width:100%;max-height:100%}
.sw-matview-box img{display:block;max-width:100%;max-height:100%;object-fit:contain;border-radius:8px;box-shadow:0 12px 40px rgba(0,0,0,.4);background:#fff;cursor:zoom-out}
.sw-matview-close{position:absolute;top:10px;right:10px;width:34px;height:34px;border-radius:999px;border:1px solid rgba(255,255,255,.28);background:rgba(15,23,42,.72);color:#fff;font-size:20px;line-height:1;display:flex;align-items:center;justify-content:center;cursor:pointer;z-index:131;transition:background .15s}
.sw-matview-close:hover{background:rgba(15,23,42,.92)}
.sw-pathhint{font-size:12.5px;color:#6b7280;background:#f9fafb;border:1px solid var(--sw-line);border-radius:6px;padding:4px 7px;margin:2px 0 4px}
/* 窄屏（<720px）：动作条整体换行，按钮保持原尺寸（不缩到点不着） */
@media(max-width:720px){
  .sw-mat-list{max-height:42vh}
  .sw-mat-acts{flex:1 1 100%;justify-content:flex-end;margin-left:0}
  .sw-mat-sel{margin-right:auto}
}
.sw-human{font-size:11.5px;padding:0 5px;border-radius:999px;border:1px solid transparent;background:var(--sw-pill-neutral-bg,rgba(15,23,42,.055));color:var(--sw-pill-neutral-fg,var(--sw-ink2,#475569));flex:none}.sw-el{font-size:12px;font-weight:500;color:#1d4ed8;font-variant-numeric:tabular-nums;white-space:nowrap;flex:none;margin-right:2px}.sw-ns{display:inline-flex;align-items:center;justify-content:center;gap:5px;font-size:12px;padding:0 6px;border-radius:999px;flex:none;border:1px solid transparent;color:var(--sw-mut);background:transparent}
/* Task K：节点行耗费去框去紫降噪 —— 轻量中性浅灰小字（2.32M · ¥0.25），悬停时略加深 */
.sw-usage{font-size:12px;color:#94a3b8;font-variant-numeric:tabular-nums;flex:none;white-space:nowrap;transition:color .12s ease}
.sw-node:hover .sw-usage,.sw-node.on .sw-usage{color:var(--sw-mut,#64748b)}
/* 目录树节点与封面行流量/累计消耗默认隐藏、行悬停/聚焦显现（浅色字面量由 P577 单测锁定，暗黑由 dark.ts 显式覆写为 #9a9aa3） */
.sw-node .sw-usage,.sw-mod-h .sw-usage{display:none}
.sw-node:hover .sw-usage,.sw-node:focus-within .sw-usage,.sw-mod-h:hover .sw-usage,.sw-mod-h:focus-within .sw-usage{display:inline-block;color:#64748b}
.sw-node .sw-ns:not(.is-dot-only){min-width:0;padding:0 6px;box-sizing:border-box;text-align:center}
/* 目录树节点/章节快捷操作按钮 ⋯：桌面 hover/选中轻显，触控端或 <=1024px 当前选中节点常显且保证 >=32px 易点热区 */
.sw-node-more{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:none;border-radius:6px;background:transparent;color:var(--sw-mut,#64748b);font-size:15px;font-weight:700;line-height:1;cursor:pointer;transition:opacity .12s ease,background-color .12s ease,color .12s ease}
.sw-node-more:hover,.sw-node-more:focus-visible{background:rgba(15,23,42,.08);color:#0f172a;opacity:1}
.sw-mod-h .sw-mod-more{margin-left:auto}
/* Prompt 136 / Prompt 570：首行累计消耗右对齐下层节点用量列（透明 18px 占位对齐纯状态灯列，⋯ 按钮对齐 .sw-node-more） */
.sw-mod-trail{margin-left:auto;min-width:0}
.sw-mod-h .sw-mod-trail .sw-mod-more{margin-left:0}
.sw-mod-ns-spacer{display:inline-block;width:18px;min-width:18px;flex:none}
.sw-mod-total-cost{font-size:12px;font-variant-numeric:tabular-nums;white-space:nowrap;cursor:default}
.sw-mod-total-cost-l{color:#94a3b8;font-weight:400}
.sw-mod-total-cost-v{color:var(--sw-mut,#64748b);font-weight:500}
.sw-wave-cost{padding-left:10px;border-left:1px solid var(--sw-line)}
@media (hover:hover){
  .sw-node .sw-node-more,.sw-mod-h .sw-node-more{opacity:0;pointer-events:none}
  .sw-node:hover .sw-node-more,.sw-node.on .sw-node-more,.sw-node:focus-within .sw-node-more,.sw-mod-h:hover .sw-node-more,.sw-mod-h:focus-within .sw-node-more{opacity:1;pointer-events:auto}
}
@media (pointer:coarse){
  .sw-node .sw-node-more{opacity:0;pointer-events:none;min-width:32px;min-height:32px;width:32px;height:32px;font-size:17px}
  .sw-node.on .sw-node-more,.sw-node:focus-within .sw-node-more{opacity:1;pointer-events:auto;background:rgba(37,99,235,.09);color:#1d4ed8}
  .sw-mod-h .sw-node-more{opacity:.75;pointer-events:auto;min-width:32px;min-height:32px;width:32px;height:32px;font-size:17px}
}
.sw-ns.writing{color:var(--sw-writing);border-color:transparent;background:rgba(37,99,235,.09)}
.sw-ns.review{color:var(--sw-review);border-color:transparent;background:rgba(124,58,237,.09)}
.sw-ns.done{color:#059669;border-color:transparent;background:transparent;opacity:.78}
.sw-ns.done::before{content:'';width:5px;height:5px;border-radius:50%;background:currentColor;opacity:.85;flex:none}
.sw-ns.rework{color:#b45309;border-color:transparent;background:transparent;opacity:.85}
.sw-ns.rework::before{content:'';width:6px;height:6px;border-radius:50%;background:#d97706;flex:none}
.sw-ns.blocked{color:var(--sw-blocked);border-color:transparent;background:rgba(220,38,38,.10)}
/* done 但未确认（服务端展示态「待确认」）：无底色无边框，前导 6px 柔和琥珀圆点 + 克制低饱和文字，彻底消除黄块墙 */
.sw-ns.done.wait{color:#b45309;border-color:transparent;background:transparent;opacity:.85}
.sw-ns.done.wait::before{content:'';width:6px;height:6px;border-radius:50%;background:#d97706;opacity:1;flex:none}
/* Prompt 570：目录树已确认 / 待确认 7px 纯状态灯（严格对齐全局预览 .sw-ap-dot 尺寸与配色） */
.sw-node .sw-ns.is-dot-only{width:18px;min-width:18px;height:18px;padding:0;gap:0;justify-content:center;opacity:1;box-sizing:border-box}
.sw-node .sw-ns.is-dot-only::before{content:'';width:7px;height:7px;border-radius:50%;opacity:1;flex:none}
.sw-node .sw-ns.is-dot-only.done::before{background:#22c55e}
.sw-node .sw-ns.is-dot-only.done.wait::before{background:#f59e0b}
/* Prompt 564：「重新生成 / 重试生成」中性次级态，消除与蓝色「确认」按钮红蓝撞色，仅 hover 柔和提示 */
.sw-btn.sw-act-regen{background:rgba(15,23,42,.045);border:1px solid transparent;color:#334155;font-weight:500}
.sw-btn.sw-act-regen:hover:not(:disabled),.sw-art-btn.sw-act-regen:hover:not(:disabled){background:rgba(220,38,38,.08);border-color:transparent;color:#b91c1c}
.sw-art-btn.sw-act-regen.active{background:rgba(220,38,38,.10);border-color:rgba(220,38,38,.28);color:#b91c1c;font-weight:600}
.sw-btn.sw-act-regen:disabled,.sw-btn.sw-act-regen:disabled:hover{background:var(--sw-btn-off-bg);border-color:transparent;color:var(--sw-btn-off-fg)}
.sw-dot.done.wait{background:var(--sw-rework);box-shadow:0 0 0 3px rgba(180,83,9,.10)}

/* 详情抽屉：不要遮罩、不要铺满 —— 只让面板本身可点，画布照常可点可滚。
   宽度只在这里给（浮层才要固定宽 + 阴影 + 滑入）；常驻栏里的面板由 .sw-detail>.sw-panel 铺满。 */
.sw-drawer{position:absolute;inset:0;pointer-events:none;display:flex;justify-content:flex-end}
.sw-panel{pointer-events:auto;width:100%;height:100%;min-height:0;overflow:hidden;background:var(--sw-pane-main);display:flex;flex-direction:column;min-width:0}
.sw-drawer>.sw-panel{width:clamp(420px,40vw,760px);max-width:100%;height:100%;border-left:1px solid var(--sw-line);box-shadow:-10px 0 24px rgba(16,24,40,.10);animation:sw-in .14s ease-out}
@media (max-width:720px){ .sw-drawer>.sw-panel{width:100%} }
@keyframes sw-in{from{transform:translateX(12px);opacity:.6}to{transform:none;opacity:1}}
/* 详情栏标题栏严格宽/窄二态：宽态单行不折行（标题受边界约束省略），<=780px 一步切换为规整左对齐双行态 */
.sw-panel-h{display:flex;align-items:center;flex-wrap:nowrap;gap:6px 8px;padding:6px 12px;min-height:var(--sw-top-h);height:auto;border-bottom:1px solid var(--sw-hairline);box-sizing:border-box;flex:none}
.sw-panel-h-top{display:flex;align-items:center;gap:6px;min-width:0;max-width:100%;overflow:hidden;flex:0 1 auto}
.sw-panel-h-top .sw-ns{flex:none;white-space:nowrap}
.sw-panel-h-titlewrap .sw-hdr-submeta{gap:5px;font-size:12px;line-height:1.3;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums}
.sw-panel-h-titlewrap .sw-hdr-submeta .sw-art-cnt,
.sw-panel-h-titlewrap .sw-hdr-submeta .sw-art-at{font-size:12px;line-height:1.3;color:var(--sw-mut,#64748b);font-weight:400;font-variant-numeric:tabular-nums}
.sw-panel-h-titlewrap .sw-hdr-submeta .sw-hdr-dot{color:#cbd5e1}
/* Prompt 595：右侧融合副栏（与左侧 .sw-workhead 共享 --sw-subhead-h 高度真源，左内容操作 + 右动态辅助胶囊） */
.sw-panel-subh{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 12px;min-height:var(--sw-subhead-h);border-bottom:1px solid var(--sw-hairline);background:var(--sw-pane-main);flex:none;box-sizing:border-box}
.sw-panel-subh-acts{flex:1 1 auto;min-width:0;max-width:100%}
.sw-panel-subh-acts-in{display:inline-flex;align-items:center;gap:6px;flex-wrap:nowrap}
.sw-aux-pills{display:inline-flex;align-items:center;gap:5px;flex:none;flex-wrap:nowrap;min-width:0}
.sw-aux-pill{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:26px;min-height:26px;padding:0 8px;border:1px solid transparent;border-radius:999px;background:rgba(15,23,42,.04);color:var(--sw-ink2,#475569);font:inherit;font-size:12px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;flex:none;box-sizing:border-box;transition:background-color .14s ease,border-color .14s ease,color .14s ease}
.sw-aux-pill:hover{background:rgba(15,23,42,.075);color:#0f172a}
.sw-aux-pill.is-muted{background:rgba(15,23,42,.035);color:var(--sw-mut,#64748b)}
.sw-aux-pill.is-muted:hover{background:rgba(15,23,42,.07);color:#334155}
.sw-aux-pill.is-ok{background:rgba(16,185,129,.10);color:#047857}
.sw-aux-pill.is-ok:hover{background:rgba(16,185,129,.16);color:#065f46}
.sw-aux-pill.is-warn{background:rgba(245,158,11,.13);color:#b45309}
.sw-aux-pill.is-warn:hover{background:rgba(245,158,11,.20);color:#92400e}
.sw-aux-pill.is-info{background:rgba(37,99,235,.10);color:#1d4ed8}
.sw-aux-pill.is-info:hover{background:rgba(37,99,235,.16);color:#1e40af}
.sw-aux-pill.active{border-color:var(--sw-accent,#2563eb);background:rgba(37,99,235,.11);color:#1d4ed8;font-weight:600}
.sw-aux-ico{width:13px;height:13px;flex:none;display:block}
.sw-aux-pill-lbl{line-height:1}
.sw-aux-badge{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 5px;border-radius:999px;font-size:11px;font-weight:600;line-height:1;font-variant-numeric:tabular-nums;background:rgba(15,23,42,.08);color:inherit;box-sizing:border-box}
.sw-aux-badge.is-warn{background:rgba(217,119,6,.18);color:#92400e}
.sw-aux-badge.is-ok{background:rgba(5,150,105,.16);color:#065f46}
.sw-aux-badge.is-info{background:rgba(37,99,235,.16);color:#1e40af}
@keyframes sw-aux-pop-in{from{opacity:0;transform:scale(.92) translateY(-6px)}to{opacity:1;transform:scale(1) translateY(0)}}
.sw-aux-pop{position:fixed;z-index:26;display:flex;flex-direction:column;background:var(--sw-pane-main,#ffffff);color:var(--sw-ink,#15171c);color-scheme:light;border:1px solid var(--sw-hairline,rgba(15,23,42,.10));border-radius:12px;box-shadow:0 16px 40px rgba(15,23,42,.16),0 4px 12px rgba(15,23,42,.08);overflow:hidden;box-sizing:border-box;font-family:var(--sw-font-sans);animation:sw-aux-pop-in 180ms cubic-bezier(.2,.9,.25,1.04) both;transition:width .18s ease,left .18s ease,max-height .18s ease}
.sw-aux-pop.is-interacting{transition:none;user-select:none}
.sw-aux-pop-h{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px 8px 12px;border-bottom:1px solid var(--sw-hairline,rgba(15,23,42,.08));background:var(--sw-soft,#f8fafc);flex:none;box-sizing:border-box}
.sw-aux-pop-h.is-draggable{cursor:grab}
.sw-aux-pop.is-dragging .sw-aux-pop-h.is-draggable{cursor:grabbing}
.sw-aux-rz{position:absolute;z-index:4;background:transparent;touch-action:none}
.sw-aux-rz-l{top:8px;bottom:14px;left:0;width:6px;cursor:ew-resize}
.sw-aux-rz-b{left:14px;right:14px;bottom:0;height:6px;cursor:ns-resize}
.sw-aux-rz-bl{left:0;bottom:0;width:14px;height:14px;cursor:nesw-resize}
.sw-aux-rz-br{right:0;bottom:0;width:14px;height:14px;cursor:nwse-resize}
.sw-aux-rz-bl::after,.sw-aux-rz-br::after{content:'';position:absolute;bottom:3px;width:6px;height:6px;opacity:.35;pointer-events:none;transition:opacity .12s}
.sw-aux-rz-bl::after{left:3px;border-left:1.5px solid #94a3b8;border-bottom:1.5px solid #94a3b8;border-bottom-left-radius:2px}
.sw-aux-rz-br::after{right:3px;border-right:1.5px solid #94a3b8;border-bottom:1.5px solid #94a3b8;border-bottom-right-radius:2px}
.sw-aux-rz-bl:hover::after,.sw-aux-rz-br:hover::after{opacity:.85}
.sw-aux-tabs{display:inline-flex;align-items:center;gap:4px;min-width:0;flex:1 1 auto;overflow-x:auto;scrollbar-width:none}
.sw-aux-tabs::-webkit-scrollbar{display:none}
.sw-aux-tab{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 10px;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;flex:none;box-sizing:border-box;transition:background-color .12s,color .12s,box-shadow .12s}
.sw-aux-tab:hover:not(.on){background:rgba(15,23,42,.05);color:#0f172a}
.sw-aux-tab.on{background:#ffffff;color:#0f172a;font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.08);border-color:rgba(15,23,42,.06)}
.sw-aux-pop-ctrls{display:inline-flex;align-items:center;gap:3px;flex:none}
.sw-aux-ctrl{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--sw-mut,#64748b);font:inherit;font-size:15px;line-height:1;cursor:pointer;box-sizing:border-box;transition:background-color .12s,color .12s}
.sw-aux-ctrl:hover{background:rgba(15,23,42,.06);color:#0f172a}
.sw-aux-ctrl.on{background:rgba(37,99,235,.12);color:#1d4ed8}
.sw-aux-pop-b{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:12px 14px 14px;box-sizing:border-box}
.sw-aux-sec{display:flex;flex-direction:column;gap:8px}
.sw-aux-rv-meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 8px;border-radius:8px;background:rgba(15,23,42,.03);box-sizing:border-box;width:100%}
.sw-aux-rv-st{display:inline-flex;align-items:center;padding:2px 8px;border-radius:6px;font-size:12px;font-weight:600}
.sw-aux-rv-st.is-ok{background:rgba(16,185,129,.12);color:#047857}
.sw-aux-rv-st.is-warn{background:rgba(245,158,11,.15);color:#b45309}
.sw-aux-rv-st.is-info{background:rgba(37,99,235,.12);color:#1d4ed8}
.sw-aux-rv-st.is-muted{background:rgba(15,23,42,.06);color:var(--sw-ink2,#475569)}
.sw-aux-rv-at{font-size:12px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums}
.sw-aux-rv-body{padding:0}
.sw-aux-rv-body .sw-review-list{list-style:none;margin:0;padding-left:0;display:flex;flex-direction:column;gap:8px}
.sw-aux-rv-item{padding:10px 12px;margin-bottom:0;border-radius:8px;background:#f8fafc;border:1px solid #eef2f7;box-sizing:border-box;width:100%}
.sw-aux-rv-item:last-child{margin-bottom:0}
.sw-aux-rv-num{font-weight:600;color:var(--sw-mut,#64748b);margin-right:6px;font-variant-numeric:tabular-nums}
.sw-aux-rv-item .sw-review-fix{margin-top:6px;padding-top:6px;border-top:1px dashed rgba(15,23,42,.08);color:var(--sw-ink2,#475569);font-size:12.5px;line-height:1.6}
.sw-aux-rv-plain{padding:10px 12px;border-radius:8px;background:#f8fafc;border:1px solid #eef2f7;font-size:13px;line-height:1.65;box-sizing:border-box;width:100%}
.sw-aux-tips-list{gap:6px}
.sw-aux-tip-item{display:flex;align-items:flex-start;gap:8px;padding:10px 12px;border-radius:8px;background:#f8fafc;border:1px solid #eef2f7;color:#1e293b;font-size:13px;line-height:1.65;white-space:pre-wrap;word-break:break-word;box-sizing:border-box}
.sw-aux-tip-idx{color:var(--sw-mut,#64748b);font-weight:600;font-variant-numeric:tabular-nums;flex:none}
.sw-aux-cmt-list{display:flex;flex-direction:column;gap:6px}
.sw-aux-cmt-item{border:1px solid #e2e8f0;border-radius:8px}
.sw-aux-cmt-form{padding:8px 0 0;border-top:1px solid #eef2f7;background:transparent}
.sw-aux-cmt-form.is-only{padding-top:0;border-top:none}
.sw-aux-cmt-form .sw-ucmt-ta{background:#ffffff;color:#0f172a;border-color:#cbd5e1;color-scheme:light}
.sw-aux-cmt-form .sw-ucmt-ta::placeholder{color:#94a3b8}
.sw-aux-cmt-form .sw-mini.pri:disabled{background:#e2e8f0;border-color:#cbd5e1;color:var(--sw-mut,#64748b);opacity:1}
.sw-panel-b{padding:0 12px 10px;overflow-y:auto;overflow-x:hidden;overflow-anchor:none;flex:1;min-height:0;overscroll-behavior:contain;padding-bottom:calc(24px + env(safe-area-inset-bottom, 0px))}
/* 2026-11-25（老板：标题上方露出一条被裁的正文，很难受）：滚动容器的上内边距会把 sticky 表头
   顶下去，正文从 padding 区露出来。上内边距改由可滚走的 ::before 承担，sticky 表头贴在 0，
   滚动时不再露出被裁的半行。 */
.sw-panel-b::before{content:'';display:block;height:10px;flex:none}
.sw-audit-l{line-height:1.55;color:#374151;word-break:break-all}
/* v0.34.7：/audit 读取失败的提示（一句话 + 重试按钮），不要挤成一段 */
.sw-audit-err{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sw-audit-err .sw-mini{min-height:24px;height:24px;padding:0 8px;font-size:12px}
/* Prompt 158 / Prompt 563：节点详情页辅助栏去硬框柔底化（AI 审核 / AI 建议 / 批注共用单行紧凑折叠条） */
.sw-infobar{margin:0 0 6px;border-radius:8px;border:1px solid transparent;background:rgba(15,23,42,.03);color:var(--sw-ink2,#475569);overflow:hidden;box-sizing:border-box}
.sw-infobar.is-ok{background:rgba(16,185,129,.07);border-color:transparent;color:#15803d}
.sw-infobar.is-warn{background:rgba(245,158,11,.09);border-color:transparent;color:#b45309}
.sw-infobar.is-info{background:rgba(37,99,235,.07);border-color:transparent;color:#1d4ed8}
.sw-infobar.is-muted{background:rgba(15,23,42,.03);border-color:transparent;color:var(--sw-mut,#64748b)}
.sw-infobar-h{display:flex;align-items:center;gap:8px;min-height:36px;padding:6px 10px;font-size:12.5px;line-height:1.35;flex-wrap:nowrap;min-width:0;box-sizing:border-box}
.sw-infobar-h.clickable{cursor:pointer;user-select:none}
.sw-infobar-h.clickable:hover{filter:brightness(.98)}
.sw-infobar-h>.sw-grow{flex:1 1 0;min-width:0}
.sw-infobar-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:24px;min-height:24px;padding:0 8px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--sw-ink2,#475569);font-size:12px;font-weight:500;line-height:1;white-space:nowrap;flex:none;box-shadow:none;box-sizing:border-box}
.sw-infobar-btn:hover:not(:disabled){background:rgba(15,23,42,.06);border-color:transparent;color:#0f172a;box-shadow:none}
.sw-infobar-btn:disabled{background:var(--sw-btn-off-bg);border-color:transparent;color:var(--sw-btn-off-fg);opacity:.48;box-shadow:none}
.sw-tips-lines{display:flex;flex-direction:column;gap:4px;font-size:13px}
.sw-tip-l{line-height:1.6;color:#78350f;white-space:pre-wrap;word-break:break-word;padding-left:0;border-left:none}
.sw-x{border:none;background:none;font-size:17px;line-height:1;color:var(--sw-mut);cursor:pointer;padding:4px 6px;min-width:32px;min-height:32px;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;border-radius:5px}
.sw-x:hover{background:var(--sw-soft);color:var(--sw-ink)}
.sw-block{border:1px solid var(--sw-line);border-radius:8px;margin:8px 0;background:#fff;overflow:hidden;overflow:clip}
.sw-block-h{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:6px 9px;background:#fafbfc;border-bottom:1px solid var(--sw-line);font-size:13.5px;font-weight:600}
/* 2026-11-24（老板截图：黄条挪到标题处）：块头左侧「标题 + 灰色说明」两行 */
/* 2026-11-24（老板：按钮文字不要加粗了）：块标题条是 600 字重，按钮 font:inherit 跟着变粗 —— 这里收回常规 */
.sw-block-h .sw-btn,.sw-block-h .sw-mini{font-weight:400}
/* AI 审核展开明细体（头部统一复用上方 .sw-infobar 规范） */
.sw-infobar-b{padding:8px 12px 10px;border-top:1px solid rgba(15,23,42,.08);background:#fff;color:#15171c;font-size:13px;line-height:1.65}
.sw-review-plain{white-space:pre-wrap;overflow-wrap:anywhere}
/* Task L / Prompt 563：「生成内容」基础样式与常驻详情栏去“框中框”拍平样式 */
.sw-block-art{overflow:visible;border:1px solid #e2e8f0;border-radius:10px;background:#fff}
.sw-block-art>.sw-block-h{position:sticky;top:0;z-index:2;border-radius:10px 10px 0 0;padding:7px 14px;background:#fafbfc;border-bottom:1px solid #eef2f7;gap:8px;flex-wrap:nowrap;justify-content:space-between}
.sw-block-art>.sw-block-b{padding:14px 16px}
.sw-block-art>.sw-block-b{min-width:0;max-width:100%;box-sizing:border-box}
.sw-detail .sw-block-art{border:none;border-radius:0;background:transparent;margin:4px 0}
.sw-detail .sw-block-art>.sw-block-h{border-radius:0;padding:7px 4px;background:var(--sw-pane-main);border-bottom:1px solid var(--sw-hairline)}
.sw-detail .sw-block-art>.sw-block-b{padding:14px 4px 16px;background:transparent}
.sw-detail .sw-block-art.sw-block-art-headless{margin:0}
.sw-detail .sw-block-art.sw-block-art-headless>.sw-block-b{padding:6px 4px 16px}
.sw-art-titlewrap{flex:0 1 auto;min-width:0;max-width:100%;overflow:hidden}
.sw-art-title{font-size:14px;font-weight:650;line-height:1.25;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-art-submeta{gap:4px;font-variant-numeric:tabular-nums;max-width:100%;overflow:hidden}
.sw-art-dot{color:#cbd5e1;flex:none;user-select:none}
.sw-art-acts-scroll{flex:0 1 auto;min-width:0;max-width:100%;margin-left:auto}
.sw-art-acts{display:inline-flex;align-items:center;gap:4px;flex-wrap:nowrap}
.sw-art-cnt{font-size:12px;font-weight:400;color:#94a3b8;font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-art-at{font-size:12px;font-weight:400;color:#94a3b8;font-variant-numeric:tabular-nums;white-space:nowrap}
.sw-art-submeta .sw-art-cnt,.sw-art-submeta .sw-art-at{font-size:11.5px}
.sw-art-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);padding:0 10px;border:1px solid transparent;border-radius:7px;background:rgba(15,23,42,.045);color:#334155;font:inherit;font-size:12.5px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;flex-shrink:0;box-sizing:border-box;box-shadow:none;transition:background-color .12s,border-color .12s,color .12s}
.sw-art-btn:hover:not(:disabled){background:rgba(15,23,42,.09);border-color:transparent;color:#0f172a}
.sw-art-btn.on{background:rgba(15,23,42,.09);border-color:transparent;color:#0f172a}
.sw-art-btn:disabled{background:rgba(15,23,42,.025);border-color:transparent;color:#94a3b8;opacity:.68;cursor:not-allowed}
@media (max-width:768px){
  .sw-panel-h{flex-wrap:nowrap;padding:6px 10px;gap:6px}
  .sw-panel-h-titlewrap{flex:1 1 0;min-width:0;max-width:100%;overflow:hidden;flex-direction:column;align-items:flex-start;justify-content:center;gap:2px;text-align:left}
  .sw-panel-h-titlewrap .sw-panel-h-top{flex:0 1 auto;min-width:0;max-width:100%;overflow:hidden}
  .sw-panel-h-titlewrap .sw-panel-title{font-size:15px}
  .sw-panel-h-titlewrap .sw-hdr-submeta{flex:none;flex-wrap:nowrap;gap:4px;overflow:hidden;white-space:nowrap;max-width:100%}
  .sw-panel-h-titlewrap .sw-kind{font-size:10.5px}
  .sw-panel-h-acts{flex:0 0 auto;max-width:none;margin-left:auto;margin-right:0}
  .sw-panel-h-acts-in{justify-content:flex-end;min-width:0}
  .sw-panel-h-acts .sw-btn{padding:0 8px}
  .sw-panel-h-acts .sw-mini{padding:0 6px}
  .sw-panel-h-acts .sw-panel-expand{margin-left:auto;padding:0}
  .sw-mid.is-swapped>.sw-detail .sw-panel-h{flex-direction:row}
  .sw-mid.is-swapped>.sw-detail .sw-panel-h-acts{margin-left:auto;margin-right:0}
  .sw-mid.is-swapped>.sw-detail .sw-panel-h-titlewrap{align-items:flex-start;justify-content:center;text-align:left}
  .sw-mid.is-swapped>.sw-detail .sw-panel-h-titlewrap .sw-panel-h-top,.sw-mid.is-swapped>.sw-detail .sw-panel-h-titlewrap .sw-hdr-submeta{justify-content:flex-start}
  .sw-block-art>.sw-block-h{flex-wrap:wrap;padding:6px 10px;gap:5px 6px}
  .sw-detail .sw-block-art>.sw-block-h{padding:6px 4px}
  .sw-art-titlewrap{flex:1 0 100%;width:100%;max-width:100%;overflow:hidden;flex-direction:row;align-items:center;justify-content:flex-start;gap:8px;flex-wrap:nowrap;text-align:left}
  .sw-art-acts-scroll{flex:1 0 100%;width:100%;max-width:100%;margin-left:0;margin-right:0}
  .sw-art-acts{justify-content:flex-start}
  .sw-art-acts .sw-art-btn{padding:0 7px;gap:4px;font-size:12.5px}
  .sw-mid.is-swapped>.sw-detail .sw-block-art>.sw-block-h{flex-direction:row}
  .sw-mid.is-swapped>.sw-detail .sw-art-acts-scroll{margin-left:0;margin-right:0}
  .sw-mid.is-swapped>.sw-detail .sw-art-titlewrap{align-items:center;justify-content:flex-start;text-align:left}
  .sw-mid.is-swapped>.sw-detail .sw-art-titlewrap .sw-art-submeta{justify-content:flex-start}
  .sw-infobar-h{padding:6px 8px;gap:6px}
  .sw-infobar-btn{padding:0 7px}
  .sw-panel-subh{flex-wrap:wrap;padding:5px 10px;gap:5px 6px}
  .sw-panel-subh-acts-in .sw-art-btn,.sw-panel-subh-acts-in .sw-btn{padding:0 7px;gap:4px;font-size:12.5px}
  .sw-aux-pills{flex-wrap:wrap;justify-content:flex-start}
  .sw-detail.is-dual-islands>.sw-panel{gap:0}
  .sw-detail.is-dual-islands .sw-detail-ctrl-island,
  .sw-detail.is-dual-islands .sw-detail-body-island{border-radius:0;border:none;box-shadow:none}
  .sw-detail.is-dual-islands .sw-detail-ctrl-island .sw-panel-subh{border-bottom:1px solid var(--sw-hairline)}
}
/* 节点详情顶栏中窄容器单行对齐（Prompt 662：单核心运行按钮稳居第 1 行右侧，元数据收于标题正下方副行） */
@container sw-detail (max-width:780px){
  .sw-panel-h{flex-wrap:nowrap;padding:6px 10px;gap:6px}
  .sw-panel-h-titlewrap{flex:1 1 0;min-width:0;max-width:100%;overflow:hidden;flex-direction:column;align-items:flex-start;justify-content:center;gap:2px;text-align:left}
  .sw-panel-h-titlewrap .sw-panel-h-top{flex:0 1 auto;min-width:0;max-width:100%;overflow:hidden}
  .sw-panel-h-titlewrap .sw-panel-title{font-size:15px}
  .sw-panel-h-titlewrap .sw-hdr-submeta{flex:none;flex-wrap:nowrap;gap:4px;overflow:hidden;white-space:nowrap;max-width:100%}
  .sw-panel-h-titlewrap .sw-kind{font-size:10.5px}
  .sw-panel-h-acts{flex:0 0 auto;max-width:none;margin-left:auto;margin-right:0}
  .sw-panel-h-acts-in{justify-content:flex-end;min-width:0}
  .sw-panel-h-acts .sw-btn{padding:0 8px}
  .sw-panel-h-acts .sw-mini{padding:0 6px}
  .sw-panel-h-acts .sw-panel-expand{margin-left:auto;padding:0}
  .sw-mid.is-swapped>.sw-detail .sw-panel-h{flex-direction:row}
  .sw-mid.is-swapped>.sw-detail .sw-panel-h-acts{margin-left:auto;margin-right:0}
  .sw-mid.is-swapped>.sw-detail .sw-panel-h-titlewrap{align-items:flex-start;justify-content:center;text-align:left}
  .sw-mid.is-swapped>.sw-detail .sw-panel-h-titlewrap .sw-panel-h-top,.sw-mid.is-swapped>.sw-detail .sw-panel-h-titlewrap .sw-hdr-submeta{justify-content:flex-start}
  .sw-covpanel .sw-panel-h-acts{flex:0 1 auto;min-width:0;max-width:calc(100% - 140px)}
}
/* 文档封面手机端二级横滑工具条（<=768px 渲染，收纳预设/模式/版本等次级操作，保持顶栏单行零溢出） */
.sw-covpanel-mobbar{display:flex;align-items:center;padding:5px 10px;min-height:var(--sw-subhead-h,42px);border-bottom:1px solid var(--sw-hairline);background:var(--sw-pane-main);flex:none;width:100%;min-width:0;box-sizing:border-box}
.sw-covpanel-mobbar-hs{width:100%;min-width:0;flex:1 1 auto;--sw-hscroll-bg:var(--sw-pane-main)}
.sw-covpanel-mobbar-in{display:inline-flex;align-items:center;gap:6px;flex-wrap:nowrap;min-width:0}
.sw-covpanel-mobbar .sw-covpanel-sel{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);box-sizing:border-box;border:1px solid transparent;border-radius:7px;padding:0 8px 0 10px;font-size:12.5px;font-weight:500;line-height:1;max-width:190px;flex:none;width:auto;background:rgba(15,23,42,.045);color:var(--sw-ink)}
.sw-covpanel-mobbar .sw-covpanel-sel:hover:not(:disabled){background:rgba(15,23,42,.08)}
.sw-covpanel-mobbar .sw-covpanel-sel.is-open{background:rgba(15,23,42,.08);border-color:rgba(59,130,246,.35)}
.sw-covpanel-mobbar .sw-covpanel-sel:disabled{opacity:.48;cursor:not-allowed}
.sw-covpanel-mobbar .sw-covpanel-sel.is-staged{border-color:#60a5fa;background:#eff6ff;color:#1e3a8a}
.sw-covpanel-mobbar .sw-btn,.sw-covpanel-mobbar .sw-mini{height:var(--sw-subbar-h,28px);min-height:var(--sw-subbar-h,28px);padding:0 10px;border-radius:7px;font-size:12.5px;line-height:1;box-sizing:border-box;white-space:nowrap;flex:none}
/* 节点内容栏严格宽/窄二态切换（Prompt 581：<=560px 切为规整左对齐双行，消除元信息挤碰按钮与操作条截断） */
@container sw-detail (max-width:560px){
  .sw-block-art>.sw-block-h{flex-wrap:wrap;padding:6px 10px;gap:5px 6px}
  .sw-detail .sw-block-art>.sw-block-h{padding:6px 4px}
  .sw-art-titlewrap{flex:1 0 100%;width:100%;max-width:100%;overflow:hidden;flex-direction:row;align-items:center;justify-content:flex-start;gap:8px;flex-wrap:nowrap;text-align:left}
  .sw-art-acts-scroll{flex:1 0 100%;width:100%;max-width:100%;margin-left:0;margin-right:0}
  .sw-art-acts{justify-content:flex-start}
  .sw-art-acts .sw-art-btn{padding:0 7px;gap:4px;font-size:12.5px}
  .sw-mid.is-swapped>.sw-detail .sw-block-art>.sw-block-h{flex-direction:row}
  .sw-mid.is-swapped>.sw-detail .sw-art-acts-scroll{margin-left:0;margin-right:0}
  .sw-mid.is-swapped>.sw-detail .sw-art-titlewrap{align-items:center;justify-content:flex-start;text-align:left}
  .sw-mid.is-swapped>.sw-detail .sw-art-titlewrap .sw-art-submeta{justify-content:flex-start}
  .sw-infobar-h{padding:6px 8px;gap:6px}
  .sw-infobar-btn{padding:0 7px}
  .sw-panel-subh{flex-wrap:wrap;padding:5px 10px;gap:5px 6px}
  .sw-panel-subh-acts-in .sw-art-btn,.sw-panel-subh-acts-in .sw-btn{padding:0 7px;gap:4px;font-size:12.5px}
  .sw-aux-pills{flex-wrap:wrap;justify-content:flex-start}
}
@media (pointer:coarse){
  .sw-infobar-btn{height:26px;min-height:26px}
  .sw-covpanel-mobbar .sw-covpanel-sel,.sw-covpanel-mobbar .sw-btn,.sw-covpanel-mobbar .sw-mini,.sw-covpanel-mobbar .sw-uip-seg{height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px)}
}
/* 生成内容版本：素雅中性灰小胶囊 */
.sw-vbd{font-size:11.5px;font-weight:500;color:var(--sw-pill-neutral-fg,var(--sw-mut,#64748b));background:var(--sw-pill-neutral-bg,rgba(15,23,42,.055));border:1px solid transparent;border-radius:999px;padding:0 7px;line-height:18px;flex:none;font-variant-numeric:tabular-nums}
.sw-vbd.ok{color:var(--sw-pill-green-fg,#047857);background:var(--sw-pill-green-bg,rgba(5,150,105,.10));border-color:transparent}
/* v0.34.1：历史/查看正文统一左右内缩（Sheet 正文区本身没有左右 padding，列表会顶到窗口边） */
.sw-vn{font-weight:700;min-width:34px;flex:none}
.sw-vb{color:var(--sw-mut,#64748b);min-width:58px;flex:none}
.sw-vo{min-width:38px;flex:none}
.sw-vo.check{color:#b45309}
.sw-vo.restore{color:#7c3aed}
.sw-vconfirm{display:flex;align-items:center;gap:8px;padding:8px;background:#fff7ed;border:1px solid #fed7aa;border-radius:6px;margin-top:8px;font-size:13px}
.sw-vconfirm-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sw-vconfirm-note{width:100%;box-sizing:border-box;font:inherit;font-size:12.5px;padding:4px 8px;border:1px solid #fdba74;border-radius:6px;background:#fff;color:var(--sw-ink);outline:none}
.sw-vconfirm-note:focus{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.12)}
.sw-vc-confirm-wrap{flex-basis:100%;display:flex;flex-direction:column;gap:6px;margin-top:4px;padding:6px 8px;background:#fff7ed;border:1px solid #fed7aa;border-radius:6px}
/* 版本修改备注：行内展示条 + 原地编辑条 + 全局轻量弹窗 */
.sw-vnote-bar{flex:0 0 auto;width:100%;box-sizing:border-box;padding:5px 9px;background:#f1f5f9;border:1px solid #e2e8f0;border-radius:6px;font-size:12.5px;line-height:1.55;color:#334155;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}
.sw-vnote-edit{flex:0 0 auto;width:100%;box-sizing:border-box;display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px}
.sw-vnote-edit-in{flex:1 1 200px;min-width:0;font:inherit;font-size:12.5px;padding:4px 8px;border:1px solid #93c5fd;border-radius:6px;background:#fff;color:var(--sw-ink);outline:none}
.sw-vnote-edit-in:focus{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.12)}
.sw-vnote-mask{position:fixed;inset:0;z-index:10080;background:rgba(15,23,42,.48);display:flex;align-items:center;justify-content:center;padding:18px}
.sw-vnote-box{width:min(480px,92vw);max-height:min(86vh,86dvh);background:#fff;border:1px solid var(--sw-line);border-radius:12px;box-shadow:0 18px 48px rgba(15,23,42,.24);display:flex;flex-direction:column;overflow:hidden}
.sw-vnote-hd{flex:none;display:flex;align-items:flex-start;gap:8px;padding:12px 14px 10px;border-bottom:1px solid var(--sw-line)}
.sw-vnote-hd-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.sw-vnote-title{font-size:15px;font-weight:700;color:var(--sw-ink)}
.sw-vnote-sub{font-size:12px;color:var(--sw-mut);overflow-wrap:anywhere}
.sw-vnote-bd{flex:1 1 auto;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:12px 14px;display:flex;flex-direction:column;gap:10px}
.sw-vnote-in{width:100%;box-sizing:border-box;resize:vertical;min-height:56px;max-height:160px;font:inherit;font-size:13.5px;line-height:1.5;padding:7px 10px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;color:var(--sw-ink);outline:none}
.sw-vnote-in:focus{border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.12)}
.sw-vnote-sec{display:flex;flex-direction:column;gap:5px}
.sw-vnote-lbl{font-size:12px;font-weight:600;color:var(--sw-mut)}
.sw-vnote-tags{display:flex;flex-wrap:wrap;gap:6px}
.sw-vnote-tag{font:inherit;font-size:12px;line-height:1.3;padding:3px 9px;border-radius:999px;border:1px solid #cbd5e1;background:#f8fafc;color:#334155;cursor:pointer;transition:background .12s,border-color .12s,color .12s}
.sw-vnote-tag:hover{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-vnote-tag.on{background:#eff6ff;border-color:#2563eb;color:#1d4ed8;font-weight:600}
.sw-vnote-tag:disabled{opacity:.5;cursor:not-allowed}
.sw-vnote-recents{display:flex;flex-direction:column;gap:4px}
.sw-vnote-recent{font:inherit;font-size:12.5px;line-height:1.45;text-align:left;padding:4px 8px;border:1px solid #e2e8f0;border-radius:6px;background:#f8fafc;color:#334155;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-vnote-recent:hover{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-vnote-recent:disabled{opacity:.5;cursor:not-allowed}
.sw-vnote-ft{flex:none;display:flex;align-items:center;gap:8px;padding:10px 14px;border-top:1px solid var(--sw-line);background:#fafbfc}
@media (max-width:768px){.sw-vnote-mask{padding:10px}.sw-vnote-box{max-height:calc(100dvh - 20px)}}
@media (max-width:960px) and (max-height:520px){.sw-vnote-mask{padding:10px}.sw-vnote-box{max-height:calc(100dvh - 20px)}}
/* 「按节点库重置」的页内二次确认：紧贴按钮的胶囊条（确认后直接回库默认） */
.sw-inline-confirm{display:inline-flex;align-items:center;gap:6px;padding:2px 4px 2px 9px;border:1px solid #fed7aa;background:#fff7ed;border-radius:999px;font-size:12.5px;color:#92400e;flex:none}
.sw-inline-confirm .sw-mini{min-height:24px;height:24px;padding:0 8px;font-size:12px}
.sw-inline-sub{font-size:12px;color:#b45309;white-space:nowrap}
.sw-preset-acts{display:inline-flex;align-items:center;gap:6px;flex:none;flex-wrap:wrap}
.sw-inline-txt{white-space:nowrap}
.sw-vempty{padding:10px 0;color:var(--sw-mut,#64748b);font-size:13px}
.sw-block-b{padding:8px 9px;font-size:13.5px;line-height:1.75;color:#15171c}
/* 正文不设 max-height：中部整块滚动，避免"内容卡在 340px、下面一大片空白"；
   但限宽 ~72 字符/行（长文档的可读行长），长路径/无空格串用 anywhere 强制换行而不是省略号吞掉 */
.sw-art{min-width:0;max-width:100%;white-space:pre-wrap;overflow-wrap:anywhere;word-break:normal}
.sw-art-view{min-width:0;max-width:100%;overflow-wrap:anywhere}
.sw-art a,.sw-md a{overflow-wrap:anywhere;word-break:break-word}
/* 2026-11-24（老板：生成文件时这里不能显示「不是文本文件（含 NUL 字节）」）：
   文件产物的那一行 = 图标 + 文件名 + 类型/大小 …… 右侧「打开文件」。
   浅底细框（--sw-soft + --sw-line），和详情栏其它块同一套描边；窄屏时按钮换行到下一行（flex-wrap）。 */
.sw-artfile{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;margin-bottom:8px;border:1px solid var(--sw-line);border-radius:8px;background:var(--sw-soft)}
.sw-artfile-ico{font-size:16px;line-height:1;flex:none}
.sw-artfile-name{font-size:13.5px;font-weight:600;color:var(--sw-ink);min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-artfile-meta{font-size:12.5px;color:var(--sw-mut);flex:none;font-variant-numeric:tabular-nums}
/* 图片产物：图在最上面，文件条退到图下面（上留 8px，不再压在图的正下方） */
.sw-artfile.after{margin:8px 0 0}
/* ---- v0.30.0：生成内容直接编辑 / 预览（表格、图片）/ 与上一版比较 ---- */
/* 2026-11-23：.sw-mini.on 的"选中=按下去"统一在按钮段声明，这里不再重复一份 */
/* v0.35.1：渲染开关的"开着"态跟其他蓝色按钮统一（2026-11-23 起 = 按下去的内阴影） */
/* Task L：源码/渲染视图切换走中性幽灵按钮（.sw-art-btn.on），去掉旧亮蓝按压框 */
.sw-art-edit{display:flex;flex-direction:column;gap:6px}
/* v0.35.4：编辑生成内容改成弹窗（大小同「与上一版比较」），正文区自己占满 */
.sw-art-editmodal{padding:0 14px;display:flex;flex-direction:column;gap:8px}
/* 直接上传节点产物弹层（目标路径摘要卡 + 全区拖拽导入 + 自动改名映射 + 版本备注） */
.sw-artup-sheet{width:min(580px,94vw);max-height:min(86vh,680px)}
.sw-artup{padding:12px 16px 6px;display:flex;flex-direction:column;gap:12px;box-sizing:border-box;min-width:0}
.sw-artup-target{border:1px solid var(--sw-hairline,var(--sw-line));border-radius:10px;padding:11px 13px;background:var(--sw-modal-side,var(--sw-soft,#f8fafc));display:flex;flex-direction:column;gap:7px;min-width:0;box-sizing:border-box}
.sw-artup-target-h{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
.sw-artup-target-t{font-size:12.5px;font-weight:600;color:var(--sw-ink2,#475569)}
.sw-artup-badges{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.sw-artup-badge{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:999px;border:1px solid transparent;font-size:12px;font-weight:600;line-height:1;white-space:nowrap;flex:none}
.sw-artup-badge.is-ext{background:var(--sw-pill-neutral-bg,rgba(15,23,42,.055));color:var(--sw-pill-neutral-fg,var(--sw-ink2,#475569));font-family:var(--sw-font-mono)}
.sw-artup-badge.is-auto{background:var(--sw-pill-blue-bg,rgba(37,99,235,.10));color:var(--sw-pill-blue-fg,#1d4ed8)}
.sw-artup-path{font:12.5px/1.55 var(--sw-font-mono);padding:7px 10px;border-radius:8px;border:1px solid var(--sw-hairline,var(--sw-line));background:var(--sw-modal-card,var(--sw-card,#ffffff));overflow-wrap:anywhere;word-break:break-word;min-width:0}
.sw-artup-path-dir{color:var(--sw-mut)}
.sw-artup-path-name{color:var(--sw-ink);font-weight:650}
.sw-artup-target-desc{font-size:12.5px;line-height:1.5;color:var(--sw-mut)}
.sw-artup-drop{border:1.5px dashed #cbd5e1;border-radius:10px;padding:26px 18px;text-align:center;background:var(--sw-modal-side,var(--sw-soft,#f8fafc));cursor:pointer;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-width:0;box-sizing:border-box;transition:border-color .15s ease,background-color .15s ease,box-shadow .15s ease;outline:none}
.sw-artup-drop:hover{border-color:#2563eb;background:#eff6ff}
.sw-artup-drop:focus-visible{border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.16)}
.sw-artup-drop.has-file,.sw-artup-drop.has-file:hover{padding:13px 14px;text-align:left;align-items:stretch;cursor:default;border-style:solid;border-color:var(--sw-hairline,var(--sw-line));background:var(--sw-modal-side,var(--sw-soft,#f8fafc))}
.sw-artup-drop.is-error,.sw-artup-drop.is-error:hover{border-color:#fca5a5;background:#fef2f2}
.sw-artup-drop.is-over,.sw-artup-drop.has-file.is-over,.sw-artup-drop.is-error.is-over{border-style:dashed;border-color:#2563eb;background:#eff6ff;box-shadow:0 0 0 3px rgba(37,99,235,.12)}
.sw-artup-drop-ico{width:42px;height:42px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;background:var(--sw-pill-blue-bg,rgba(37,99,235,.10));color:var(--sw-pill-blue-fg,#1d4ed8);transition:transform .15s ease,background-color .15s ease}
.sw-artup-drop:hover .sw-artup-drop-ico,.sw-artup-drop.is-over .sw-artup-drop-ico{transform:translateY(-1px);background:rgba(37,99,235,.16)}
.sw-artup-drop-t{font-size:14px;font-weight:600;color:var(--sw-ink);line-height:1.45}
.sw-artup-drop-s{font-size:12.5px;color:var(--sw-mut);line-height:1.5}
.sw-artup-filecard{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:9px;border:1px solid var(--sw-hairline,var(--sw-line));background:var(--sw-modal-card,var(--sw-card,#ffffff));min-width:0;box-sizing:border-box}
.sw-artup-drop.is-error .sw-artup-filecard{border-color:#fecaca}
.sw-artup-fileico{width:34px;height:34px;border-radius:8px;flex:none;display:inline-flex;align-items:center;justify-content:center;font-size:17px;line-height:1;background:var(--sw-pill-neutral-bg,rgba(15,23,42,.055))}
.sw-artup-filemeta{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}
.sw-artup-filename{font-size:13.5px;font-weight:600;color:var(--sw-ink);line-height:1.4;min-width:0;overflow-wrap:anywhere;word-break:break-word}
.sw-artup-filesub{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--sw-mut);font-variant-numeric:tabular-nums;line-height:1.4}
.sw-artup-reading{display:inline-flex;align-items:center;gap:5px;color:var(--sw-pill-blue-fg,#1d4ed8);font-weight:500}
.sw-artup-fileacts{display:inline-flex;align-items:center;gap:6px;flex:none}
.sw-artup-act.is-remove:hover:not(:disabled){color:#b91c1c;border-color:#fecaca;background:#fef2f2}
.sw-artup-rename{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-radius:8px;background:var(--sw-pill-blue-bg,rgba(37,99,235,.08));color:var(--sw-pill-blue-fg,#1d4ed8);font-size:12.5px;line-height:1.5;min-width:0;box-sizing:border-box}
.sw-artup-rename-map{flex:1 1 auto;min-width:0;display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 6px;font-family:var(--sw-font-mono);font-size:12px;overflow-wrap:anywhere;word-break:break-word}
.sw-artup-rename-src{color:var(--sw-ink2,#475569)}
.sw-artup-rename-arrow{color:var(--sw-pill-blue-fg,#1d4ed8);font-weight:700;flex:none}
.sw-artup-rename-dst{color:var(--sw-pill-blue-fg,#1d4ed8);font-weight:650}
.sw-artup-ok{display:flex;align-items:center;gap:7px;padding:8px 10px;border-radius:8px;background:var(--sw-pill-green-bg,rgba(5,150,105,.10));color:var(--sw-pill-green-fg,#047857);font-size:12.5px;font-weight:500;line-height:1.45}
.sw-artup-ok-ico{display:inline-flex;align-items:center;justify-content:center;flex:none}
.sw-artup-err{padding:8px 10px;border-radius:8px;border:1px solid #fecaca;background:#fef2f2;color:#b91c1c;font-size:12.5px;line-height:1.5;overflow-wrap:anywhere;word-break:break-word}
.sw-artup-multi{font-size:12px;line-height:1.45;color:var(--sw-ink2,#475569);padding:2px 2px 0;overflow-wrap:anywhere}
.sw-artup-drop-hint{font-size:12px;color:var(--sw-mut);text-align:center;padding-top:2px;line-height:1.4}
.sw-artup-note{display:flex;flex-direction:column;gap:6px;min-width:0}
.sw-artup-note-lbl{font-size:12.5px;font-weight:600;color:var(--sw-ink)}
.sw-artup-note-in{width:100%;box-sizing:border-box}
.sw-artup-foot-hint{font-size:12px;color:var(--sw-mut);min-width:0;line-height:1.4}
@media (max-width:768px){
  .sw-artup-sheet{width:min(580px,calc(100vw - 16px));max-height:calc(100dvh - 20px)}
  .sw-artup{padding:10px 12px 6px;gap:10px}
  .sw-artup-target{padding:10px 11px}
  .sw-artup-drop{padding:20px 14px}
  .sw-artup-drop.has-file,.sw-artup-drop.has-file:hover{padding:10px 11px}
  .sw-artup-filecard{flex-wrap:wrap;align-items:flex-start;padding:9px 10px}
  .sw-artup-filemeta{min-width:0;flex:1 1 160px}
  .sw-artup-fileacts{width:100%;justify-content:flex-end;padding-top:6px;border-top:1px solid var(--sw-hairline,var(--sw-line))}
  .sw-artup-rename{flex-direction:column;gap:5px}
  .sw-artup-foot{gap:6px 8px}
  .sw-artup-foot-hint{flex:1 1 100%;order:0}
  .sw-artup-foot>.sw-grow{display:none}
}
@media (max-width:960px) and (max-height:520px){
  .sw-artup-sheet{width:min(560px,calc(100vw - 20px));max-height:calc(100dvh - 16px)}
  .sw-artup{padding:8px 12px 4px;gap:8px}
  .sw-artup-target{padding:8px 11px;gap:5px}
  .sw-artup-drop{padding:14px 14px;gap:5px}
  .sw-artup-drop-ico{width:34px;height:34px}
}
/* 2026-11-25（老板：图片用 Visio 改完，保存时还得自己找产物目录）：回填弹层 ——
   上面列自动找到的同名新图，下面给「拖进来 / 选文件」；写回路径在页脚写明。 */
/* v0.34.0：与上一版比较弹窗 —— RedlineView 是 flex 列（自己滚），必须给确定高度 */
.sw-cmp-body{display:flex;flex-direction:column;min-height:0;height:min(72vh,740px);padding:0}
.sw-cmp-body.sw-cmp-body-merge{height:min(76vh,780px)}
.sw-md{display:flex;flex-direction:column;gap:6px;min-width:0;max-width:100%;overflow-wrap:anywhere;-webkit-font-smoothing:auto;-moz-osx-font-smoothing:auto;text-rendering:optimizeLegibility;font-size:14px;line-height:1.75}
.sw-md.sw-md-sidebar{gap:8px;font-size:14px;line-height:1.78}
/* 2026-11-24（老板：这个没有对齐是因为渲染问题吗）：不是数据问题 —— 是预览段落原来按左对齐，
   每行最后一个汉字停在哪取决于面板宽度（最多差一个字宽），而 Word 合稿用的是两端对齐。
   这里补上 justify，和合稿同一口径；text-justify 只有老引擎认，Chrome 忽略即可。 */
.sw-md-p{white-space:pre-wrap;overflow-wrap:anywhere;text-align:justify;text-justify:inter-ideograph}
.sw-md-h{font-weight:650;line-height:1.5;margin-top:4px}
.sw-md-h1{font-size:16px}.sw-md-h2{font-size:15px}.sw-md-h3{font-size:14.5px}.sw-md-h4,.sw-md-h5,.sw-md-h6{font-size:14px}
.sw-md-code{margin:0;padding:8px;background:#f6f8fa;border:1px solid var(--sw-line);border-radius:6px;white-space:pre-wrap;overflow:auto;font-family:var(--sw-font-mono);font-size:12px;line-height:1.6}
.sw-md code{font-family:var(--sw-font-mono);font-size:.92em;padding:1px 4px;border-radius:4px;background:#f3f4f6}
.sw-md-code code{padding:0;background:transparent;font-size:inherit}
.sw-md-tblwrap{max-width:100%;overflow:auto;overflow-x:auto;-webkit-overflow-scrolling:touch;box-sizing:border-box;border:1px solid var(--sw-line);border-radius:6px}
.sw-md-table{border-collapse:collapse;width:100%;font-size:12.5px}
.sw-md-table th,.sw-md-table td{border:1px solid var(--sw-line);padding:4px 8px;text-align:left;vertical-align:top;white-space:pre-wrap}
.sw-md-table th{background:#f5f6f8;font-weight:700}
.sw-md-fig{margin:4px 0;display:flex;flex-direction:column;align-items:center;gap:3px}
.sw-md-img{max-width:100%;max-height:360px;object-fit:contain;border:1px solid var(--sw-line);border-radius:6px;background:#fff}
.sw-md-cap{font-size:12px;color:var(--sw-mut);text-align:center}
.sw-panel-b .sw-block-b,.sw-panel-b .sw-art{max-width:none;width:100%;box-sizing:border-box}
/* 2026-11-25（老板：详情栏拉宽后右侧一大片空白）：宽态解除 72ch 行长限制，正文/图跟着面板走；
   默认宽度（<=520px）本来就不足 72ch，不受影响。图在宽态铺满容器，不再固定 360 高。 */
.sw-detail.wide .sw-panel-b .sw-block-b,
.sw-detail.wide .sw-panel-b .sw-art{max-width:none}
.sw-detail.wide .sw-panel-b .sw-md-img{width:100%;height:auto;max-height:none}
@media (max-width:960px){.sw-toolbar{height:auto;padding-top:6px;padding-bottom:6px}}
.sw-body.sw-narrow .sw-toolbar{height:auto;padding-top:6px;padding-bottom:6px}
.sw-warn{font-size:13.5px;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:7px;padding:6px 8px;margin-bottom:10px;overflow-wrap:anywhere;word-break:break-word}
.sw-warn.sw-warn-inline{padding:5px 10px;font-size:12.5px;line-height:1.45;margin:0 0 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* Prompt 714：节点详情页跨项目只读参考条（软依赖，无 backdrop-filter，全字号 >= 12px） */
.sw-unit-extdeps{display:flex;flex-direction:column;gap:6px;margin:0 0 8px;padding:8px 10px;border:1px solid var(--sw-hairline,var(--sw-line,#e2e8f0));border-radius:9px;background:var(--sw-pane-side,#f8fafc);color:var(--sw-ink,#0f172a);min-width:0;max-width:100%;box-sizing:border-box}
.sw-unit-extdeps-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
.sw-unit-extdeps-hl{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;flex:1 1 200px}
.sw-unit-extdeps-title{font-size:12.5px;font-weight:650;color:var(--sw-ink,#0f172a);white-space:nowrap}
.sw-unit-extdeps-cnt{display:inline-flex;align-items:center;padding:0 7px;height:20px;line-height:20px;border-radius:999px;font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;background:var(--sw-pill-neutral-bg,rgba(15,23,42,.06));color:var(--sw-pill-neutral-fg,#475569);white-space:nowrap}
.sw-unit-extdeps-st{display:inline-flex;align-items:center;flex:none;padding:0 7px;height:20px;line-height:20px;border-radius:999px;font-size:12px;font-weight:600;white-space:nowrap;background:var(--sw-pill-neutral-bg,rgba(15,23,42,.06));color:var(--sw-pill-neutral-fg,#475569)}
.sw-unit-extdeps-st.is-ready{background:var(--sw-pill-green-bg,rgba(5,150,105,.10));color:var(--sw-pill-green-fg,#047857)}
.sw-unit-extdeps-st.is-warn{background:var(--sw-pill-amber-bg,rgba(217,119,6,.11));color:var(--sw-pill-amber-fg,#b45309)}
.sw-unit-extdeps-st.is-missing{background:var(--sw-pill-red-bg,rgba(220,38,38,.10));color:var(--sw-pill-red-fg,#b91c1c)}
.sw-unit-extdeps-st.is-draft{background:var(--sw-pill-blue-bg,rgba(37,99,235,.10));color:var(--sw-pill-blue-fg,#1d4ed8)}
.sw-unit-extdeps-note{font-size:12px;color:var(--sw-mut,#64748b);white-space:nowrap}
.sw-unit-extdeps-acts{display:inline-flex;align-items:center;gap:6px;flex:none;flex-wrap:wrap}
.sw-unit-extdeps-toggle,.sw-unit-extdeps-btn{font-size:12px;white-space:nowrap}
.sw-unit-extdeps-list{display:flex;flex-direction:column;gap:5px;padding-top:4px;border-top:1px solid var(--sw-hairline,var(--sw-line,#e2e8f0));min-width:0}
.sw-unit-extdeps-row{display:flex;flex-direction:column;gap:2px;min-width:0}
.sw-unit-extdeps-row-main{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;font-size:12.5px;line-height:1.45}
.sw-unit-extdeps-row-t{flex:1 1 160px;min-width:0;color:var(--sw-ink,#0f172a);overflow-wrap:anywhere;word-break:break-word}
.sw-unit-extdeps-kind{display:inline-flex;align-items:center;flex:none;padding:0 6px;height:18px;line-height:18px;border-radius:999px;font-size:12px;background:var(--sw-pill-purple-bg,rgba(124,58,237,.10));color:var(--sw-pill-purple-fg,#6d28d9);white-space:nowrap}
.sw-unit-extdeps-warn{font-size:12px;line-height:1.45;color:var(--sw-pill-amber-fg,#b45309);padding-left:2px;overflow-wrap:anywhere;word-break:break-word}
/* 本节内容要求（v0.20.0）：模板/已自定义徽标 + 非受控 textarea（旧的路径行已删） */
.sw-instr-edit{display:flex;flex-direction:column;gap:6px}
/* 提示词六类子栏：标题固定、每类一个 textarea（空类不落盘） */
.sw-prompt-cat{display:flex;flex-direction:column;gap:4px}
.sw-prompt-h{font-size:12.5px;font-weight:650;color:var(--sw-ink);letter-spacing:.2px;display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.sw-prompt-ta{width:100%;box-sizing:border-box;resize:vertical;font-family:var(--sw-font-mono);font-size:13px;line-height:1.7;padding:7px 9px;border:1px solid var(--sw-line);border-radius:8px;background:#fff;color:var(--sw-ink);outline:none}
.sw-prompt-ta:focus{border-color:#c7d2fe;box-shadow:0 0 0 3px rgba(37,99,235,.08)}
.sw-nlm-promptgrid{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;min-width:0}
.sw-nlm-promptgrid>.sw-prompt-cat{min-width:0;display:flex;flex-direction:column}
.sw-nlm-promptgrid.is-multi>.sw-prompt-cat>.sw-prompt-ta{flex:1 1 auto;min-height:180px}
@media (min-width:1120px){
  .sw-nlm-promptgrid.is-multi{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 14px;align-items:stretch}
  .sw-nlm-promptgrid.is-multi>.sw-prompt-cat:last-child:nth-child(odd){grid-column:1 / -1}
  .sw-nlm-promptgrid.is-multi>.sw-prompt-cat>.sw-prompt-ta{flex:1 1 auto;min-height:220px}
}
.sw-instr-f{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-instr-f .sw-hint{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-instr-err{font-size:13.5px;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:7px;padding:6px 8px}
/* 节点库变更总览（B2，v0.24.0）：库模板预览 / 逐段对比 / 批量按节点库重置 */
.sw-cmp{margin-top:6px;border:1px solid var(--sw-line);border-radius:9px;background:#fbfcfe;padding:8px 9px;display:flex;flex-direction:column;gap:7px;min-width:0}
.sw-cmp-h{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-cmp-badge{font-size:12px;font-weight:600;line-height:18px;height:18px;padding:0 7px;border-radius:9px;border:1px solid var(--sw-line);background:#fff;color:var(--sw-mut);white-space:nowrap}
.sw-cmp-badge.new{border-color:#fcd34d;background:#fffbeb;color:#b45309}
.sw-cmp-two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px;min-width:0}
/* 按六类左右对比（2026-11-17）：一类一块，标题 + 一致/有差异徽标 */
.sw-cat-cmps{display:flex;flex-direction:column;gap:8px}
.sw-cat-cmp{border:1px solid var(--sw-line);border-radius:8px;padding:7px 8px;background:#fff}
.sw-cat-cmp-h{display:flex;align-items:center;gap:8px;margin-bottom:5px;font-size:13px}
.sw-cmp-col{min-width:0;display:flex;flex-direction:column;gap:2px}
.sw-cmp-t{font-size:12px;color:var(--sw-mut)}
.sw-cmp-pre{margin:0;max-height:150px;overflow:auto;font:13px/1.6 var(--sw-font-mono);white-space:pre-wrap;word-break:break-word;background:#f7f8fa;border-radius:6px;padding:5px 7px;color:var(--sw-ink)}
.sw-cmp-pre.sw-cmp-pre-tall{max-height:240px}
.sw-cmp-diffstrip{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-cmp-col.lib .sw-cmp-pre{background:#f3f7ff}
.sw-cmp-row{display:flex;align-items:flex-start;gap:7px;padding:6px 8px;border-bottom:1px solid #f1f2f4;background:#fff;min-width:0}
.sw-cmp-row.sel{background:#f8fbff}
.sw-cmp-row input[type=checkbox]{width:15px;height:15px;flex:none;cursor:pointer;margin-top:2px}
.sw-cmp-row input[type=checkbox]:disabled{cursor:default;opacity:.45}
.sw-cmp-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.sw-cmp-title{font-size:13.5px;font-weight:600;overflow-wrap:anywhere}
.sw-cmp-list{max-height:52vh;overflow:auto;border:1px solid var(--sw-line);border-radius:8px}
.sw-cmp-tags{display:flex;gap:4px;flex-wrap:wrap;margin-top:2px}
/* 本项目节点变更总览（R18）：一张表 —— 节 / 标题 / 场景预设（库） / 本项目改动 / 状态；没有差异的行不出现 */
/* Prompt 607：「重新生成」按钮正下方锚定动态浮窗（Portal 挂载，零正文挤压，复刻 .sw-aux-pop 浮起卡片体系） */
.sw-regen-pop{position:fixed;z-index:28;display:flex;flex-direction:column;border-radius:12px;background:var(--sw-pane-main,#ffffff);color:var(--sw-ink,#15171c);border:1px solid var(--sw-hairline,rgba(15,23,42,.10));box-shadow:0 16px 40px rgba(15,23,42,.16),0 4px 12px rgba(15,23,42,.08);color-scheme:light;overflow:hidden;box-sizing:border-box;font-family:var(--sw-font-sans);animation:sw-aux-pop-in 180ms cubic-bezier(.2,.9,.25,1.04) both}
.sw-regen-pop-h{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px 8px 12px;border-bottom:1px solid var(--sw-hairline,rgba(15,23,42,.08));background:var(--sw-soft,#f8fafc);flex:none;box-sizing:border-box}
.sw-regen-pop-titlewrap{display:inline-flex;align-items:center;gap:6px;min-width:0}
.sw-regen-pop-title{font-size:13px;font-weight:600;line-height:1.3;color:var(--sw-ink,#15171c);white-space:nowrap}
.sw-regen-tag{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:999px;font-size:11px;font-weight:600;line-height:1;white-space:nowrap;background:rgba(245,158,11,.13);color:#b45309}
.sw-regen-tag.is-info{background:rgba(37,99,235,.10);color:#1d4ed8}
.sw-regen-pop-x{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--sw-mut,#64748b);font:inherit;font-size:15px;line-height:1;cursor:pointer;flex:none;box-sizing:border-box;transition:background-color .12s,color .12s}
.sw-regen-pop-x:hover{background:rgba(15,23,42,.06);color:#0f172a}
.sw-regen-pop-b{padding:12px;display:flex;flex-direction:column;gap:8px;box-sizing:border-box}
.sw-regen-ta{width:100%;box-sizing:border-box;background:#ffffff;color:#0f172a;border:1px solid #cbd5e1;border-radius:8px;padding:8px 10px;font:13px/1.55 inherit;resize:vertical;min-height:74px;max-height:220px;outline:none;color-scheme:light;transition:border-color .14s,box-shadow .14s}
.sw-regen-ta::placeholder{color:#94a3b8}
.sw-regen-ta:focus{border-color:var(--sw-accent,#2563eb);box-shadow:0 0 0 2px rgba(37,99,235,.14)}
.sw-regen-pop-f{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 12px 12px;box-sizing:border-box}
.sw-regen-pop-mode{font-size:11.5px;line-height:1.35;color:var(--sw-mut,#64748b);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-regen-pop-mode.is-reject{color:#2563eb}
.sw-regen-pop-acts{display:inline-flex;align-items:center;gap:6px;flex:none}
.sw-regen-cancel{display:inline-flex;align-items:center;justify-content:center;height:28px;min-height:28px;padding:0 10px;border:1px solid transparent;border-radius:7px;background:rgba(15,23,42,.05);color:var(--sw-ink2,#475569);font:inherit;font-size:12.5px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;box-sizing:border-box;transition:background-color .12s,color .12s}
.sw-regen-cancel:hover{background:rgba(15,23,42,.09);color:#0f172a}
.sw-regen-pop-f .sw-btn.sw-regen-submit{height:28px;min-height:28px;padding:0 11px;font-size:12.5px;border-radius:7px}
/* Prompt 117 / Prompt 120：全站三类操作按钮 —— 普通白底浅灰框 / 重要蓝底白字加粗 / 危险红底白字加粗（统一 1px 边框占位与零投影像素级等高） */
.sw-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);padding:0 12px;font:inherit;font-size:13px;line-height:1;white-space:nowrap;box-sizing:border-box;box-shadow:none;border:1px solid var(--sw-btn-bd);background:var(--sw-btn-bg);border-radius:7px;cursor:pointer;color:var(--sw-btn-fg)}
.sw-btn:hover{background:var(--sw-btn-hov-bg);border-color:var(--sw-btn-hov-bd);color:var(--sw-btn-hov-fg)}
.sw-btn.pri{background:var(--sw-pri-bg);border-color:var(--sw-pri-bg);color:#fff;font-weight:600}
.sw-btn.pri:hover:not(:disabled){background:var(--sw-pri-hov);border-color:var(--sw-pri-hov);color:#fff}
.sw-btn.danger,.sw-btn.danger.solid{background:var(--sw-danger-bg);border-color:var(--sw-danger-bg);color:#fff;font-weight:600}
.sw-btn.danger:hover:not(:disabled),.sw-btn.danger.solid:hover:not(:disabled){background:var(--sw-danger-hov);border-color:var(--sw-danger-hov);color:#fff}
.sw-btn:disabled{background:var(--sw-btn-off-bg);border-color:var(--sw-btn-off-bd);color:var(--sw-btn-off-fg);opacity:.48;cursor:not-allowed;box-shadow:none}
.sw-btn.pri:disabled,.sw-btn.warn:disabled,.sw-mini:disabled,.sw-mini.pri:disabled{background:var(--sw-btn-off-bg);border-color:var(--sw-btn-off-bd);color:var(--sw-btn-off-fg);opacity:.48;cursor:not-allowed;box-shadow:none}
.sw-btn.danger:disabled,.sw-btn.danger:disabled:hover,.sw-btn.danger.solid:disabled,.sw-btn.danger.solid:disabled:hover{background:var(--sw-danger-bg);border-color:var(--sw-danger-bg);color:#fff;opacity:.45;cursor:not-allowed;box-shadow:none}
/* 带状态（选中/开着）：按下去 —— 浅蓝底 + 内阴影；:disabled 优先，灰底盖住它 */
.sw-btn.on,.sw-mini.on,.sw-btn[aria-pressed="true"],.sw-mini[aria-pressed="true"]{background:var(--sw-btn-on-bg);border-color:var(--sw-btn-on-bd);color:var(--sw-btn-on-fg);box-shadow:var(--sw-btn-on-shadow)}
.sw-btn.on:disabled,.sw-mini.on:disabled{background:var(--sw-btn-off-bg);border-color:var(--sw-btn-off-bd);color:var(--sw-btn-off-fg);box-shadow:none}
/* 顶栏入口（库维护 / 合稿 / 场景管理 / 节点管理 / 返回）与看板工具条同一套控件口径：
   同高（--sw-ctl-h）、同字号（--sw-ctl-fs），改一处两行一起变。 */
.sw-h1-acts .sw-btn,.sw-h1-end .sw-btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;height:var(--sw-ctl-h);min-height:var(--sw-ctl-h);padding:0 10px;font-size:var(--sw-ctl-fs);line-height:1;white-space:nowrap}
/* v0.17.2：顶栏动作（开工/回收/合稿…）放大一档，隔着项目也点得准 */
.sw-btn.lg{font-size:15px;padding:7px 16px;border-radius:8px;font-weight:600}
/* v0.24.3：顶栏两个动作（合稿 / 返回）加蓝底 —— 纯白顶栏上的白底按钮几乎没有存在感 */
.sw-h1-end .sw-btn{background:#2563eb;border-color:#2563eb;color:#fff}
.sw-h1-end .sw-btn:hover{background:#1d4ed8;border-color:#1d4ed8;color:#fff}

/* 就地编辑：展开在详情栏里，不弹窗、不做动画；窄屏（<=640px）标签与控件纵向堆叠 */
.sw-edit{margin-top:8px;padding:9px 10px;border:1px solid var(--sw-line);border-radius:9px;background:var(--sw-soft);display:flex;flex-direction:column;gap:7px}
/* 高级段的标签是 <label>：鼠标点标签也能聚焦对应输入框（原来只是 span，点了没反应） */
label.sw-edit-l{cursor:pointer}
/* 2026-11-25（老板：产物是添加，不是改现有的）：产物列表 + 添加产物（路径系统默认、只读） */
.sw-outadd{position:relative}
.sw-outadd summary{list-style:none;cursor:pointer;display:inline-flex;align-items:center;white-space:nowrap;flex:none}
.sw-outadd summary::-webkit-details-marker{display:none}
.sw-outadd[open] summary{background:var(--sw-btn-on-bg);border-color:var(--sw-btn-on-bd);color:var(--sw-btn-on-fg)}
.sw-outadd-menu{display:flex;gap:4px;margin-top:4px;background:#fff;border:1px solid var(--sw-line);border-radius:8px;padding:5px;box-shadow:0 4px 12px rgba(15,23,42,.08)}
.sw-acc-modeseg{display:inline-flex;height:var(--sw-subbar-h,28px);box-sizing:border-box;flex:none}
.sw-acc-modeseg button{display:inline-flex;align-items:center;justify-content:center;height:100%;padding:0 9px;font-size:12px;white-space:nowrap}

/* 泳道 */
.sw-waves{display:flex;flex-direction:column;gap:10px;padding:12px}
.sw-waves-bar{display:flex;align-items:center;gap:8px}
.sw-waves-bar .sw-wave-hint{margin-left:0;margin-right:auto}
.sw-wave{border:1px solid var(--sw-line);border-radius:10px;background:#fff;overflow:hidden}
.sw-wave.drop{border-color:#93b4fb;box-shadow:0 0 0 2px rgba(147,180,251,.25)}
.sw-wave-h{display:flex;align-items:center;gap:8px;padding:6px 10px;background:#fafbfc;border-bottom:1px solid var(--sw-line)}
.sw-wave-t{font-size:14px;font-weight:650}
.sw-wave-n{font-size:12.5px;color:var(--sw-mut)}
.sw-wave-hint{font-size:12.5px;color:var(--sw-mut);margin-left:auto}
.sw-wave-body{display:flex;flex-wrap:wrap;gap:6px;padding:9px 10px}
.sw-wave-empty{padding:8px 10px;font-size:13px;color:var(--sw-mut)}
.sw-chipn{display:inline-flex;align-items:center;gap:6px;max-width:min(320px,100%);box-sizing:border-box;padding:4px 9px;border:1px solid var(--sw-line);border-radius:8px;background:#fff;cursor:pointer;font-size:13.5px}
.sw-chipn:hover{border-color:#c7d2fe;background:#f8faff}
.sw-chipn-t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-chipn-t.sw-mq-wrap{flex:0 1 auto;min-width:0;text-overflow:clip}
.sw-chipn:active .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner{animation-play-state:paused}
@media (hover: hover) and (pointer: fine){
  .sw-chipn:hover .sw-mq-wrap[data-sw-mq-state="overflow"]>.sw-mq-inner{animation-play-state:paused}
}
.sw-chipn-s{font-size:12px;color:var(--sw-mut);flex:none}
.sw-chipn-wait{display:inline-flex;align-items:center;flex:none;white-space:nowrap;font-size:12px;line-height:1.25;font-weight:500;padding:1px 6px;border-radius:999px;background:var(--sw-pill-neutral-bg,rgba(100,116,139,.12));color:var(--sw-pill-neutral-fg,#475569)}
.sw-chipn-wait.is-blocked{background:var(--sw-pill-red-bg,rgba(220,38,38,.12));color:var(--sw-pill-red-fg,#b91c1c)}
.sw-chipn-wait.is-form{background:var(--sw-pill-amber-bg,rgba(217,119,6,.14));color:#92400e}
.sw-chipn-ext{display:inline-flex;align-items:center;flex:none;white-space:nowrap;font-size:12px;line-height:1.25;font-weight:600;padding:1px 6px;border-radius:999px;font-variant-numeric:tabular-nums;background:var(--sw-pill-blue-bg,rgba(37,99,235,.10));color:var(--sw-pill-blue-fg,#1d4ed8)}
.sw-chipn-ext.is-ready{background:var(--sw-pill-green-bg,rgba(5,150,105,.10));color:var(--sw-pill-green-fg,#047857)}
.sw-chipn-ext.is-warn{background:var(--sw-pill-amber-bg,rgba(217,119,6,.11));color:var(--sw-pill-amber-fg,#b45309)}
.sw-chipn-ext.is-missing{background:var(--sw-pill-red-bg,rgba(220,38,38,.10));color:var(--sw-pill-red-fg,#b91c1c)}

/* 弹层：运行日志（按钮唤醒，不占项目空间） */
.sw-sheetwrap{position:fixed;inset:0;background:rgba(16,24,40,.38);display:flex;align-items:center;justify-content:center;padding:44px 24px 20px;box-sizing:border-box;z-index:30}
.sw-sheetwrap.sw-asm-over{z-index:52}
.sw-sheetwrap.sw-artedit-over{z-index:55}
.sw-sheetwrap.sw-fmt-over{z-index:62}
.sw-sheetwrap.sw-svge-over{z-index:70}
.sw-sheetwrap.sw-vc-cmp-wrap{z-index:90;font-family:var(--sw-font-sans);color:var(--sw-ink)}
[data-sw-editing="1"]{visibility:hidden}
.sw-sheet{width:min(780px,94vw);max-height:82vh;background:var(--sw-pane-main);border-radius:12px;box-shadow:0 18px 48px rgba(16,24,40,.28);display:flex;flex-direction:column;overflow:hidden;font-family:var(--sw-font-sans)}
.sw-sheet button,.sw-sheet input,.sw-sheet textarea,.sw-sheet select{font-family:inherit}
.sw-sheet.wide{width:min(1000px,96vw)}
.sw-sheetwrap.is-fullscreen{padding:44px 0 0;-webkit-app-region:no-drag;app-region:no-drag}
/* 全场景双侧并排（Prompt 572）：全屏管理/对比遮罩改为统一画布底布 + 8px 呼吸缝，内层同步为 12px 圆角悬浮岛，左右严格对称 */
[data-sw-im-dock="1"] .sw-sheetwrap{top:var(--sw-im-dock-top,44px);left:calc(var(--sw-im-dock-left,0px) + var(--sw-im-dock-reserve-l,0px));right:var(--sw-im-dock-reserve-r,0px);bottom:0;width:auto;height:auto;padding:20px;box-sizing:border-box;container-type:inline-size;container-name:sw-leftpane}
[data-sw-im-dock="1"] .sw-sheetwrap.sw-vc-cmp-wrap{container-type:normal;container-name:none}
[data-sw-im-dock="1"] .sw-sheetwrap.sw-mgr-fullwrap,[data-sw-im-dock="1"] .sw-sheetwrap.sw-svge-over,[data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-fdm-sheet),[data-sw-im-dock="1"] .sw-sheetwrap.is-fullscreen,[data-sw-im-dock="1"] .sw-sheetwrap.sw-mgr-fullwrap.is-fullscreen,[data-sw-im-dock="1"] .sw-sheetwrap.sw-mgr-fullwrap.is-maximized,[data-sw-im-dock="1"] .sw-sheetwrap.sw-artedit-fullwrap,[data-sw-im-dock="1"] .sw-sheetwrap.sw-artedit-fullwrap.is-fullscreen,[data-sw-im-dock="1"] .sw-sheetwrap:has(>.sw-sheet.sw-sheet-cmp){padding:var(--sw-dock-gap,8px);background:var(--sw-canvas);align-items:stretch;justify-content:stretch;box-sizing:border-box}
[data-sw-im-dock="1"] .sw-sheetwrap>.sw-sheet{max-width:100%}
[data-sw-im-dock="1"] .sw-sheetwrap>.sw-sheet.wide,[data-sw-im-dock="1"] .sw-sheetwrap>.sw-sheet.cfg{width:100%;max-width:100%;max-height:calc(100% - 8px)}
[data-sw-im-dock="1"] .sw-sheetwrap>.sw-sheet.wide.sw-sheet-cmp,[data-sw-im-dock="1"] .sw-sheetwrap.is-fullscreen>.sw-sheet.wide.sw-sheet-cmp.is-fullscreen,[data-sw-im-dock="1"] .sw-sheetwrap.sw-artedit-fullwrap>.sw-sheet,[data-sw-im-dock="1"] .sw-sheetwrap.sw-artedit-fullwrap.is-fullscreen>.sw-sheet,[data-sw-im-dock="1"] .sw-sheetwrap.sw-svge-over>.sw-sheet{width:100%;max-width:100%;height:100%;max-height:100%;border-radius:var(--sw-card-rad,12px);border:1px solid var(--sw-hairline);box-shadow:var(--sw-pane-shadow);overflow:hidden;box-sizing:border-box}
[data-sw-im-dock="1"] .sw-vnote-mask,[data-sw-im-dock="1"] .sw-tbl-mask{top:var(--sw-im-dock-top,44px);left:calc(var(--sw-im-dock-left,0px) + var(--sw-im-dock-reserve-l,0px));right:var(--sw-im-dock-reserve-r,0px);bottom:0;width:auto;height:auto;box-sizing:border-box}
[data-sw-im-dock="1"] .sw-matview{top:var(--sw-im-dock-top,44px);left:calc(var(--sw-im-dock-left,0px) + var(--sw-im-dock-reserve-l,0px));right:var(--sw-im-dock-reserve-r,0px);bottom:0;width:auto;height:auto;padding:20px;box-sizing:border-box;-webkit-app-region:no-drag;app-region:no-drag}
[data-sw-im-dock="1"] .sw-matview-box,[data-sw-im-dock="1"] .sw-matview-box img{max-width:calc(100% - 32px);max-height:calc(100% - 32px);object-fit:contain}
@media (max-width:768px), (max-width:960px) and (max-height:520px){
  .sw-matview{top:0;padding:calc(16px + env(safe-area-inset-top, 0px)) 16px calc(16px + env(safe-area-inset-bottom, 0px))}
}
.sw-sheet.wide.sw-sheet-cmp{width:min(1680px,96vw);height:min(92vh,calc(100vh - 64px));max-height:calc(100vh - 64px)}
.sw-sheet.wide.sw-sheet-cmp.is-fullscreen{width:100vw;max-width:100vw;height:calc(100vh - 44px);max-height:calc(100vh - 44px);border-radius:0;border-left:none;border-right:none;border-bottom:none}
.sw-sheet.wide.sw-sheet-cmp>.sw-sheet-b{display:flex;flex-direction:column;min-height:0;overflow:hidden;padding:0}
.sw-sheet.wide.sw-sheet-cmp .sw-cmp-body{flex:1;height:100%;min-height:0}
/* v0.45.1：场景结构编辑弹窗：接近全屏（编辑器自己的标题行/工具条留在弹窗内） */
.sw-sheet.sw-editor-sheet{width:min(1400px,96vw);height:min(900px,90vh);max-height:94vh}
.sw-editor-sheet .sw-editor-b{padding:0;overflow:hidden;display:flex;flex-direction:column}
.sw-editor-sheet .sw-editor-b>.sw-body{flex:1;min-height:0;border-radius:0 0 12px 12px;overflow:hidden}
/* 节点配置弹层（2026-11-17）：正常屏 680px；只复用既有色板变量与灰阶，不引入新配色 */
/* 节点配置弹层（2026-11-17）：加宽到 980（六类左右对比要两栏），极窄屏占满 */
.sw-sheet.cfg{width:min(980px,96vw)}
/* 只读块的二级小标题（引用 / 验收） */
/* 依赖多选（2026-11-17）：已选 chips + 「选择依赖」展开的多选列表；不再有自由文本输入框 */
.sw-dep-chips{display:flex;flex-wrap:wrap;gap:6px}
.sw-dep-chip{display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:2px 4px 2px 8px;border:1px solid var(--sw-line);border-radius:999px;background:var(--sw-soft);font-size:12.5px;line-height:1.6}
.sw-dep-chip.miss{border-color:#fecaca;background:#fef2f2;color:#b91c1c}
.sw-dep-chip-t{max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-dep-x{border:none;background:transparent;color:var(--sw-mut);cursor:pointer;font-size:13px;line-height:1;padding:2px 5px;border-radius:999px;flex:none}
.sw-dep-x:hover{background:#e2e8f0;color:#111}
.sw-dep-pick{margin-top:6px;border:1px solid var(--sw-line);border-radius:8px;padding:7px;background:#fff;display:flex;flex-direction:column;gap:6px}
.sw-dep-list{max-height:220px;overflow:auto;display:flex;flex-direction:column;gap:2px}
.sw-dep-item{display:flex;align-items:center;gap:8px;padding:5px 6px;border-radius:6px;cursor:pointer;font-size:13px}
.sw-dep-item:hover{background:var(--sw-soft)}
.sw-dep-item input{flex:none;margin:0}
.sw-dep-t{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
/* 验收（只读列表）单独一栏，放在提示词块后面 */
.sw-review-list{margin:2px 0 0;padding-left:20px;line-height:1.75;font-size:13.5px}
.sw-review-where{font-weight:650;color:var(--sw-ink2,#475569);margin-right:6px}
.sw-review-fix{color:var(--sw-mut);font-size:12.5px;margin-top:1px}
/* 自查清单：显示带编号、整宽 textarea；说明不再挂框下 */
.sw-cfg-accept{margin:0}
.sw-cfg-accept-ta{min-height:96px}
/* Prompt 233：节点配置弹层内「本地文件（0 费用，不消耗 AI）」区块 */
.sw-cfg-lf-body{display:flex;flex-direction:column;gap:0;padding:10px 12px}
.sw-cfg-lf-sec{display:flex;flex-direction:column;gap:8px;min-width:0}
.sw-cfg-lf-sep{margin-top:10px;padding-top:10px;border-top:1px solid var(--sw-line)}
.sw-cfg-lf-body>.sw-cfg-lf-sec:first-child{margin-top:0;padding-top:0;border-top:none}
.sw-cfg-lf-row{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;min-width:0}
.sw-cfg-lf-meta{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 220px}
.sw-cfg-lf-title{display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:600;color:var(--sw-ink);line-height:1.4}
.sw-cfg-lf-cnt{font-size:11.5px;font-weight:500;color:var(--sw-mut);padding:0 6px;border-radius:999px;border:1px solid var(--sw-line);background:#f8fafc;font-variant-numeric:tabular-nums}
.sw-cfg-lf-hint{margin:0}
.sw-cfg-lf-mats{padding-top:2px}
/* v0.46.0 / v0.58.30：首页「节点管理」准全屏配置工作台（现代中文字体栈 + 左浅灰导航 + 右柔灰画布） */
.sw-sheet.sw-nlm-sheet{width:min(1400px,95vw);height:min(880px,90vh);max-height:92vh;font-family:var(--sw-font-sans)}
.sw-sheet.sw-nlm-sheet input,.sw-sheet.sw-nlm-sheet textarea,.sw-sheet.sw-nlm-sheet select,.sw-sheet.sw-nlm-sheet button{font-family:inherit}
.sw-sheet.sw-nlm-sheet>.sw-sheet-h{gap:10px;padding:9px 16px;flex-wrap:nowrap}
.sw-sheet.sw-nlm-sheet>.sw-sheet-h>.sw-sheet-t{font-size:15px;font-weight:650}
.sw-sheet.sw-nlm-sheet>.sw-sheet-b{padding:0;overflow:hidden;display:flex;flex-direction:column}
.sw-nlm-cntpill{display:inline-flex;align-items:center;padding:1px 8px;border-radius:999px;background:rgba(15,23,42,.06);border:1px solid transparent;color:var(--sw-ink2,#475569);font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;line-height:1.5}
.sw-nlm{display:flex;flex-direction:column;flex:1;min-height:0;height:100%}
.sw-nlm-headacts{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sw-nlm-headtools{display:inline-flex;align-items:center;gap:8px;flex-wrap:nowrap}
.sw-nlm-headtools>.sw-mini,.sw-nlm-headtools>.sw-btn{height:var(--sw-bar-h,32px);min-height:var(--sw-bar-h,32px);padding:0 11px;font-size:12.5px;line-height:1;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:5px;white-space:nowrap}
.sw-nlm-body{display:flex;flex:1;min-width:0;width:100%;min-height:0}
.sw-nlm-left{flex:0 0 346px;min-width:268px;display:flex;flex-direction:column;min-height:0;background:var(--sw-pane-side);border-right:1px solid var(--sw-line)}
.sw-nlm-lsearch{height:auto;min-height:40px;box-sizing:border-box;display:flex;align-items:center;gap:6px;padding:8px 12px 4px;border-bottom:none;background:#fff;flex:none}
.sw-nlm-q{flex:1 1 0;min-width:0;height:30px;background:#fff;border-radius:7px;font-size:13px;box-sizing:border-box}
.sw-nlm-promptpill{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:30px;padding:0 10px;border:1px solid #d1d5db;border-radius:7px;background:#fff;color:var(--sw-ink2,#475569);font:inherit;font-size:12px;font-weight:500;cursor:pointer;flex:none;white-space:nowrap;user-select:none;box-sizing:border-box;transition:border-color .12s,background-color .12s,color .12s}
.sw-nlm-promptpill:hover{border-color:#93c5fd;color:#1d4ed8;background:#f8fafc}
.sw-nlm-promptpill.on{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-nlm-lfilters{display:flex;align-items:center;gap:6px;height:auto;min-height:36px;padding:4px 12px 8px;border-bottom:1px solid var(--sw-hairline,var(--sw-line));background:#fff;box-sizing:border-box;flex:none}
.sw-nlm-lfilters:has(+.sw-nlm-tagcats){border-bottom:none;padding-bottom:4px}
.sw-nlm-lfilters .sw-nlm-vseg{height:28px;box-sizing:border-box}
.sw-nlm-lfilters .sw-nlm-vseg button{height:100%;padding:0 9px;display:inline-flex;align-items:center;justify-content:center}
.sw-nlm-vseg{display:inline-flex;align-items:center;gap:2px;background:#f1f5f9;background:var(--sw-seg-bg,#f1f5f9);border:none;border-radius:var(--sw-seg-rad,8px);padding:var(--sw-seg-pad,2px);flex:none;box-sizing:border-box}
.sw-nlm-vseg button{border:none;background:transparent;color:var(--sw-seg-fg,#64748b);font:inherit;font-size:12px;font-weight:500;padding:4px 10px;border-radius:var(--sw-seg-item-rad,6px);cursor:pointer;line-height:1.3;white-space:nowrap;transition:background .12s ease,color .12s ease,box-shadow .12s ease}
.sw-nlm-vseg button:hover:not(.on):not(.active):not(:disabled){background:rgba(255,255,255,.55);color:#0f172a}
.sw-nlm-vseg button.on{background:#ffffff;color:#0f172a;font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.08)}
.sw-nlm-vseg button.active{background:var(--sw-seg-on-bg,#ffffff);color:var(--sw-seg-on-fg,#0f172a);font-weight:600;box-shadow:var(--sw-seg-on-shadow,0 1px 2px rgba(15,23,42,.08))}
.sw-nlm-list{flex:1 1 auto;overflow-x:hidden;overflow-y:auto;scrollbar-gutter:stable;scrollbar-width:thin;scrollbar-color:rgba(15,23,42,.16) transparent;padding:6px 8px 12px;min-height:0}
.sw-nlm-list::-webkit-scrollbar{width:4px;height:4px}
.sw-nlm-list::-webkit-scrollbar-track{background:transparent}
.sw-nlm-list::-webkit-scrollbar-thumb{background:rgba(15,23,42,.16);border-radius:999px}
.sw-nlm-list::-webkit-scrollbar-thumb:hover{background:rgba(15,23,42,.28)}
.sw-nlm-row{display:flex;align-items:center;flex-shrink:0;gap:6px;width:100%;min-height:30px;text-align:left;font:inherit;padding:5px 10px;border:none;border-radius:6px;background:transparent;cursor:pointer;color:var(--sw-ink);min-width:0;box-sizing:border-box;transition:background-color .1s}
.sw-nlm-row:hover{background:#f1f5f9}
.sw-nlm-row.on{background:#eff6ff;box-shadow:inset 3px 0 0 #2563eb;color:#1e3a8a}
.sw-nlm-rowmain{display:flex;align-items:center;gap:6px;min-width:0;flex:1}
.sw-nlm-rowt{font-size:13px;font-weight:500;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.sw-nlm-row.on .sw-nlm-rowt{font-weight:600;color:#1d4ed8}
.sw-nlm-skdot{width:6px;height:6px;border-radius:50%;background:#60a5fa;flex:none}
.sw-nlm-kindtag{flex:none;font-size:11px;line-height:1.35;padding:1px 6px;border-radius:4px;white-space:nowrap;font-weight:500}
.sw-nlm-kindtag.is-fixed{background:#ecfdf5;color:#047857}
.sw-nlm-kindtag.is-form{background:#fffbeb;color:#b45309}
.sw-nlm-kindtag.is-fig{background:#f5f3ff;color:#6d28d9}
.sw-nlm-efftag{flex:none;font-size:10.5px;line-height:1.35;padding:1px 5px;border-radius:4px;white-space:nowrap;font-weight:600;font-variant-numeric:tabular-nums}
.sw-nlm-efftag.is-high{background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe}
.sw-nlm-efftag.is-max{background:#fef3c7;color:#b45309;border:1px solid #fde68a}
.sw-nlm-efftag.is-off{background:#f1f5f9;color:var(--sw-mut,#64748b);border:1px solid #e2e8f0}
.sw-nlm-efftag.is-low{background:#f8fafc;color:var(--sw-ink2,#475569);border:1px solid #e2e8f0}
.sw-nlm-efftag.is-medium{background:#eff6ff;color:#2563eb;border:1px solid #bfdbfe}
.sw-nlm-efftag.is-xhigh{background:#fef3c7;color:#b45309;border:1px solid #fde68a}
.sw-nlm-efftag.is-none,.sw-nlm-efftag.is-minimal{background:#f1f5f9;color:var(--sw-mut,#64748b);border:1px solid #e2e8f0}
.sw-nlm-modeltag{flex:none;max-width:112px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10.5px;line-height:1.35;padding:1px 6px;border-radius:4px;background:#f8fafc;color:#334155;border:1px solid #e2e8f0;font-weight:500}
/* 节点级「模型 + 推理等级」级联浮层选择器（Prompt 159） */
.sw-mep{display:inline-flex;align-items:center;max-width:100%;min-width:0}
.sw-mep-trigger{display:inline-flex;align-items:center;gap:6px;height:32px;max-width:100%;padding:0 10px;border-radius:8px;border:1px solid #e2e8f0;background:#fff;color:#0f172a;font:inherit;font-size:12.5px;font-weight:500;line-height:1.2;cursor:pointer;box-sizing:border-box;white-space:nowrap;min-width:0;transition:border-color .12s ease,background-color .12s ease,color .12s ease}
.sw-mep-trigger.is-compact{height:var(--sw-subbar-h,28px);padding:0 9px;font-size:12px;border-radius:7px}
.sw-mep-trigger:hover:not(:disabled){border-color:#cbd5e1;background:#f8fafc}
.sw-mep-trigger.is-open{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8}
.sw-mep-trigger:disabled{opacity:.5;cursor:not-allowed}
.sw-mep-t-model{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;max-width:220px;line-height:1;display:inline-flex;align-items:center}
.sw-mep-t-model.is-def{color:var(--sw-ink2,#475569);font-weight:450}
.sw-mep-t-dot{color:#cbd5e1;flex:none;line-height:1;display:inline-flex;align-items:center}
.sw-mep-t-eff{flex:none;color:#2563eb;font-weight:600;font-size:11.5px;line-height:1;display:inline-flex;align-items:center}
.sw-mep-t-eff.is-mut{color:#94a3b8;font-weight:400}
.sw-mep-t-caret{flex:none;color:var(--sw-mut,#64748b);display:inline-flex;align-items:center;justify-content:center;line-height:1;margin-left:1px}
.sw-mep-layer{position:fixed;inset:0;pointer-events:none;z-index:10090}
.sw-mep-pop,.sw-mep-sub{position:fixed;pointer-events:auto;background:#fff;border:1px solid #e2e8f0;border-radius:10px;box-shadow:0 10px 28px rgba(15,23,42,.12),0 2px 6px rgba(15,23,42,.06);box-sizing:border-box;color:#0f172a}
.sw-mep-pop{min-width:248px;padding:6px;overflow:hidden}
.sw-mep-rows{display:flex;flex-direction:column;gap:2px}
.sw-mep-row{display:flex;align-items:center;gap:8px;width:100%;min-height:36px;padding:6px 10px;border:none;border-radius:7px;background:transparent;color:#0f172a;font:inherit;font-size:13px;cursor:pointer;text-align:left;box-sizing:border-box;transition:background-color .1s ease}
.sw-mep-row:hover:not(:disabled),.sw-mep-row.on{background:#f1f5f9}
.sw-mep-row.is-dis,.sw-mep-row:disabled{opacity:.55;cursor:not-allowed}
.sw-mep-row-k{flex:none;font-weight:550;color:#0f172a}
.sw-mep-row-v{flex:1;min-width:0;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;color:var(--sw-mut,#64748b)}
.sw-mep-row-v.is-mut{color:#94a3b8}
.sw-mep-row-arr{flex:none;color:#94a3b8;font-size:14px;line-height:1}
.sw-mep-sub{width:280px;max-width:calc(100vw - 16px);padding:6px;display:flex;flex-direction:column;max-height:min(360px,calc(100vh - 24px))}
.sw-mep-sub-hd{padding:4px 10px 6px;font-size:11.5px;font-weight:600;color:var(--sw-mut,#64748b);border-bottom:1px solid #f1f5f9;margin-bottom:4px;flex:none}
.sw-mep-drill{display:flex;flex-direction:column;max-height:min(360px,calc(100vh - 24px))}
.sw-mep-drill-hd{display:flex;align-items:center;gap:8px;padding:4px 6px 6px;border-bottom:1px solid #f1f5f9;margin-bottom:4px;flex:none}
.sw-mep-back{border:none;background:transparent;color:#2563eb;font:inherit;font-size:12.5px;font-weight:500;padding:2px 6px;border-radius:6px;cursor:pointer}
.sw-mep-back:hover{background:#eff6ff}
.sw-mep-drill-t{font-size:12.5px;font-weight:600;color:#334155}
.sw-mep-scroll{overflow-y:auto;overflow-x:hidden;max-height:min(308px,calc(100vh - 80px));display:flex;flex-direction:column;gap:2px;scrollbar-width:thin}
.sw-mep-grph{padding:6px 10px 2px;font-size:11px;font-weight:600;color:var(--sw-mut,#64748b);letter-spacing:.02em}
.sw-mep-sep{height:1px;background:#f1f5f9;margin:4px 6px}
.sw-mep-opt{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:7px 10px;border:none;border-radius:7px;background:transparent;color:#0f172a;font:inherit;text-align:left;cursor:pointer;box-sizing:border-box;transition:background-color .1s ease}
.sw-mep-opt:hover{background:#f8fafc}
.sw-mep-opt.on{background:#eff6ff;color:#1d4ed8}
.sw-mep-opt.is-saved-missing{cursor:default;background:#fffbeb;color:#92400e}
.sw-mep-opt-main{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.sw-mep-opt-t{font-size:12.5px;font-weight:550;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-mep-opt-sub{font-size:11px;line-height:1.35;color:var(--sw-mut,#64748b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-mep-opt.on .sw-mep-opt-sub{color:#3b82f6}
.sw-mep-opt.is-saved-missing .sw-mep-opt-sub{color:#b45309}
.sw-mep-chk{flex:none;color:#2563eb;font-size:13px;font-weight:700;line-height:1}
.sw-mep-empty{padding:12px 10px;font-size:12px;color:var(--sw-mut,#64748b);text-align:center}
.sw-nlm-dirtypill{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;background:#fffbeb;color:#b45309;font-size:11.5px;font-weight:500;line-height:1.4;white-space:nowrap;flex:none}
.sw-nlm-dirtydot{width:6px;height:6px;border-radius:50%;background:#f59e0b;flex:none}
.sw-nlm-morewrap{position:relative;flex:none}
.sw-prompt-lbl{font-weight:650;color:#0f172a;cursor:help}
.sw-nlm-edit{flex:1;min-width:0;overflow:auto;background:var(--sw-pane-main);padding:0;display:flex;flex-direction:column}
.sw-nlm-typebar{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.sw-nlm-typebar .sw-seg{display:inline-flex;width:fit-content;max-width:100%}
.sw-nlm-typebar .sw-seg button{white-space:nowrap}
.sw-nlm-qtip{display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;border-radius:999px;background:#e2e8f0;color:var(--sw-mut,#64748b);font-size:10.5px;font-weight:700;cursor:help;line-height:1;flex:none}
.sw-nlm-qtip:hover{background:#dbeafe;color:#1d4ed8}
.sw-tpl{display:flex;flex-direction:column;gap:8px}
.sw-ftpl{display:flex;flex-direction:column;gap:8px;position:relative}
.sw-ftpl-inssec{display:flex;flex-direction:column;gap:6px}
.sw-ftpl-institle{font-size:11.5px;font-weight:600;color:var(--sw-mut,#64748b);letter-spacing:.02em}
.sw-ftpl-insgrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
.sw-ftpl-insitem,.sw-ftpl-insfull{padding:6px 9px;border:1px solid #e2e8f0;border-radius:7px;background:#fff;color:#0f172a;font-size:12.5px;text-align:left;cursor:pointer;font-family:inherit;line-height:1.35}
.sw-ftpl-insitem:hover,.sw-ftpl-insfull:hover{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-ftpl-insitem.is-ai,.sw-ftpl-insfull.is-ai{background:#f5f3ff;border-color:#ddd6fe;color:#5b21b6}
.sw-ftpl-insitem.is-ai:hover,.sw-ftpl-insfull.is-ai:hover{background:#ede9fe;border-color:#a78bfa;color:#4c1d95}
.sw-ftpl-varsearch{display:flex;flex-direction:column;gap:5px}
.sw-ftpl-varsearch .sw-input{height:28px;padding:0 8px;font-size:12px}
.sw-ftpl-fbchk{font-size:12px;color:var(--sw-ink,#334155)}
.sw-ftpl-varlist{max-height:180px;overflow-y:auto;display:flex;flex-direction:column;gap:3px;border:1px solid #e2e8f0;border-radius:7px;padding:4px;background:#f8fafc}
.sw-ftpl-varrow{display:flex;align-items:center;gap:6px;width:100%;padding:5px 7px;border:none;border-radius:5px;background:transparent;color:#0f172a;font-size:12px;text-align:left;cursor:pointer;font-family:inherit}
.sw-ftpl-varrow:hover{background:#eff6ff;color:#1d4ed8}
.sw-ftpl-varlbl{font-weight:600;white-space:nowrap;flex:none}
.sw-ftpl-varkey{font-family:var(--sw-font-mono);font-size:11px;color:var(--sw-ink2,#475569);flex:none}
.sw-ftpl-varval{margin-left:auto;color:var(--sw-mut,#64748b);font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:110px}
.sw-ftpl-varval.is-empty{color:#b45309}
.sw-ftpl-stat{font-size:12px;color:var(--sw-ink2,#475569);background:#fff;border:1px solid #e2e8f0;border-radius:999px;padding:2px 8px;white-space:nowrap}
.sw-ftpl-missbadge{font-size:12px;color:#b45309;background:#fffbeb;border:1px solid #fde68a;border-radius:999px;padding:2px 8px;white-space:nowrap;max-width:220px;overflow:hidden;text-overflow:ellipsis}
.sw-ftpl-aimodal{border:1px solid #c4b5fd;background:#faf8ff;border-radius:9px;padding:10px 12px;display:flex;flex-direction:column;gap:8px;box-shadow:0 6px 18px rgba(91,33,182,.08)}
.sw-ftpl-aimodal-h{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;font-size:13px;color:#3b0764}
.sw-ftpl-aimodal-f{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-ftpl-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:8px;padding:26px 12px;border:1.5px dashed #cbd5e1;border-radius:8px;background:#f8fafc}
.sw-ftpl-empty-t{font-size:13.5px;font-weight:600;color:#1e293b}
.sw-ftpl-empty-sub{font-size:12px;color:var(--sw-mut,#64748b);max-width:460px;line-height:1.5}
.sw-ftpl-empty-acts{display:flex;align-items:center;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:4px}
.sw-ftpl-list{display:flex;flex-direction:column;gap:10px}
.sw-ftpl-blk{position:relative;border:1px solid transparent;border-radius:8px;padding:6px 8px;transition:border-color .12s,background-color .12s}
.sw-ftpl-blk:hover{border-color:#e2e8f0;background:#fafbfd}
.sw-ftpl-blk.active{border-color:#3b82f6;background:#fff;box-shadow:0 0 0 2px rgba(59,130,246,.12)}
.sw-ftpl-bbar{display:flex;align-items:center;flex-wrap:wrap;gap:4px;margin-bottom:6px;padding-bottom:5px;border-bottom:1px solid #eef2f6}
.sw-ftpl-blbl{font-size:11.5px;font-weight:600;color:var(--sw-mut,#64748b);padding:0 4px}
.sw-ftpl-bact{height:24px;padding:0 7px;border:1px solid #e2e8f0;border-radius:5px;background:#fff;color:#1e293b;font-size:12px;line-height:1;cursor:pointer;font-family:inherit;white-space:nowrap}
.sw-ftpl-bact:hover:not(:disabled){background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-ftpl-bact.on{background:#eff6ff;border-color:#3b82f6;color:#1d4ed8;font-weight:600}
.sw-ftpl-bact.danger{color:#dc2626}
.sw-ftpl-bact.danger:hover:not(:disabled){background:#fef2f2;border-color:#fca5a5;color:#b91c1c}
.sw-ftpl-bact:disabled{opacity:.4;cursor:not-allowed}
.sw-ftpl-hd-view{display:flex;align-items:baseline;gap:7px;font-weight:700;color:#0f172a;line-height:1.4;cursor:text}
.sw-ftpl-hd-view.lv-2{font-size:16px}
.sw-ftpl-hd-view.lv-3{font-size:14.5px}
.sw-ftpl-hd-view.lv-4{font-size:13.5px}
.sw-ftpl-hd-tag{font-family:var(--sw-font-mono);font-size:11px;font-weight:600;color:var(--sw-mut,#64748b);background:#f1f5f9;padding:1px 5px;border-radius:4px;flex:none}
.sw-ftpl-hd-in{width:100%;box-sizing:border-box;border:none;outline:none;background:transparent;color:#0f172a;font-family:inherit;font-weight:700;padding:2px 0}
.sw-ftpl-hd-in.lv-2{font-size:16px}
.sw-ftpl-hd-in.lv-3{font-size:14.5px}
.sw-ftpl-hd-in.lv-4{font-size:13.5px}
.sw-ftpl-p-view{font-size:13.5px;line-height:1.7;color:#1e293b;white-space:pre-wrap;word-break:break-word;cursor:text;min-height:22px}
.sw-ftpl-p-ta,.sw-ftpl-raw-ta,.sw-ftpl-aita{width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#0f172a;font-size:13px;line-height:1.6;resize:vertical;font-family:inherit}
.sw-ftpl-raw-ta{font-family:var(--sw-font-mono);font-size:12px}
.sw-ftpl-p-ta:focus,.sw-ftpl-raw-ta:focus,.sw-ftpl-aita:focus{outline:none;border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.12)}
.sw-ftpl-varpill{display:inline;padding:1px 4px;border-radius:4px;background:rgba(37,99,235,.08);border-bottom:1.5px dashed rgba(37,99,235,.55);color:#1d4ed8;font-weight:500}
.sw-ftpl-varpill.is-ph{background:#eff6ff;border:1px solid #bfdbfe;border-bottom-style:solid;font-size:12.5px}
.sw-ftpl-varpill.is-missing{background:#fffbeb;border-bottom-color:#d97706;color:#b45309}
.sw-ftpl-aichip{display:inline-flex;align-items:center;gap:3px;padding:1px 7px;margin:0 2px;border:1px solid #c4b5fd;border-radius:999px;background:#f5f3ff;color:#5b21b6;font-size:12px;font-weight:600;line-height:1.45;cursor:pointer;font-family:inherit;vertical-align:baseline}
.sw-ftpl-aichip:hover{background:#ede9fe;border-color:#8b5cf6;color:#4c1d95}
.sw-ftpl-aicard{border:1px solid #c4b5fd;background:#faf8ff;padding:8px 10px}
.sw-ftpl-aicard:hover{border-color:#a78bfa;background:#f7f4ff}
.sw-ftpl-aicard.active{border-color:#7c3aed;background:#faf8ff;box-shadow:0 0 0 2px rgba(124,58,237,.14)}
.sw-ftpl-aibadge{font-size:11.5px;font-weight:700;color:#5b21b6;background:#ede9fe;padding:2px 7px;border-radius:999px}
.sw-ftpl-aititle{font-size:13px;font-weight:600;color:#1e293b}
.sw-ftpl-aideps{font-size:11.5px;color:#6d28d9;background:#f3e8ff;padding:1px 6px;border-radius:4px}
.sw-ftpl-aisummary{font-size:12.5px;color:var(--sw-ink2,#475569);line-height:1.55;cursor:pointer;padding:2px 2px 0}
.sw-ftpl-aiform{display:flex;flex-direction:column;gap:8px;padding-top:2px}
.sw-ftpl-airow{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.sw-ftpl-ailbl{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--sw-ink2,#475569);font-weight:500}
.sw-ftpl-tblwrap{width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch}
.sw-ftpl-tbl{width:100%;border-collapse:collapse;font-size:13px;background:#fff;min-width:320px}
.sw-ftpl-tbl th,.sw-ftpl-tbl td{border:1px solid #cbd5e1;padding:6px 8px;vertical-align:top;min-width:86px;line-height:1.55;color:#1e293b}
.sw-ftpl-tbl th{background:#f1f5f9;font-weight:700;color:#0f172a}
.sw-ftpl-tbl th:hover,.sw-ftpl-tbl td:hover{background:#f8fafc}
.sw-ftpl-tbl th.is-editing,.sw-ftpl-tbl td.is-editing{padding:3px 4px;background:#eff6ff;outline:1.5px solid #2563eb;outline-offset:-1px}
.sw-ftpl-cell-view{min-height:20px;cursor:text;word-break:break-word}
.sw-ftpl-cell-ta{width:100%;box-sizing:border-box;border:none;outline:none;background:transparent;color:#0f172a;font-family:inherit;font-size:13px;line-height:1.5;resize:vertical;padding:2px 4px;display:block}
.sw-ftpl-cell-ta.is-hd{font-weight:700}
.sw-ftpl-rawcard{border:1px dashed #cbd5e1;background:#f8fafc;padding:8px 10px}
.sw-ftpl-prev-doc{background:var(--sw-card,#fff);border:1px solid var(--sw-bd,#e5e7eb);border-radius:7px;padding:12px 14px;display:flex;flex-direction:column;gap:8px;max-height:360px;overflow:auto;color:#1e293b;font-size:13.5px;line-height:1.65}
.sw-ftpl-prev-hd{margin:2px 0 0;font-weight:700;color:#0f172a;line-height:1.4}
.sw-ftpl-prev-hd.lv-2{font-size:16px}
.sw-ftpl-prev-hd.lv-3{font-size:14.5px}
.sw-ftpl-prev-hd.lv-4{font-size:13.5px}
.sw-ftpl-prev-p{margin:0;white-space:pre-wrap;word-break:break-word}
.sw-ftpl-prev-raw{margin:0;padding:8px 10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;font-family:var(--sw-font-mono);font-size:12px;white-space:pre-wrap;word-break:break-word}
.sw-ftpl-prev-aiblock{display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:7px 10px;border:1px dashed #a78bfa;border-radius:7px;background:#faf8ff}
.sw-ftpl-prev-aichip{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;background:#ede9fe;border:1px solid #c4b5fd;color:#5b21b6;font-size:12px;font-weight:600}
.sw-ftpl-prev-aiguide{font-size:12px;color:var(--sw-mut,#64748b)}
.sw-ftpl-pvar{display:inline;color:inherit}
.sw-ftpl-pvar.is-ph{padding:1px 5px;border-radius:4px;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;font-size:.92em;font-weight:500}
.sw-ftpl-pvar.is-missing{padding:0 4px;border-radius:4px;background:#fffbeb;border-bottom:1.5px dashed #d97706;color:#b45309}
.sw-ftpl-card{border:1px solid var(--sw-bd,#d9dce3);border-radius:10px;background:var(--sw-card,#fff);overflow:hidden;display:flex;flex-direction:column}
.sw-ftpl-card-h{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:8px 11px;background:var(--sw-bg2,#f7f8fa);border-bottom:1px solid var(--sw-bd,#e4e6eb)}
.sw-ftpl-card-hl,.sw-ftpl-card-hr{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.sw-ftpl-card-body{position:relative;max-height:220px;overflow:hidden;padding:12px 14px;cursor:pointer;transition:background-color .12s}
.sw-ftpl-card-body:hover{background:#fafcff}
.sw-ftpl-card-body.is-empty{display:flex;align-items:center;justify-content:center;min-height:92px}
.sw-ftpl-card-empty{font-size:13px;color:var(--sw-mut,#64748b);text-align:center}
.sw-ftpl-card-fade{position:absolute;left:0;right:0;bottom:0;height:36px;pointer-events:none;background:linear-gradient(to bottom,rgba(255,255,255,0),var(--sw-card,#fff))}
.sw-ftpl-card-body .sw-ftpl-prev-doc{border:none;padding:0;max-height:none;overflow:visible;background:transparent}
.sw-ftpl-headl{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.sw-ftpl-dirtystat{font-size:11.5px;padding:2px 8px;border-radius:999px;background:#f1f5f9;color:var(--sw-mut,#64748b);white-space:nowrap}
.sw-ftpl-dirtystat.is-dirty{background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-ftpl-msub{flex:none;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:7px 14px;background:#f8fafc;border-bottom:1px solid #e2e8f0}
.sw-ftpl-msub-l,.sw-ftpl-msub-r{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.sw-ftpl-checkbar{margin:8px 14px 0}
.sw-ftpl-okbar{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;margin:8px 14px 0;padding:6px 10px;border:1px solid #bbf7d0;border-radius:8px;background:#f0fdf4;color:#166534;font-size:12.5px;font-weight:500}
.sw-ftpl-okbar-close{border:none;background:transparent;color:inherit;font-size:16px;line-height:1;cursor:pointer;padding:0 4px}
.sw-ftpl-stage{flex:1 1 auto;min-height:0;overflow:auto;background:var(--sw-paper-stage,#ebeef3);padding:24px;display:flex;flex-direction:column;align-items:center;box-sizing:border-box}
.sw-ftpl-paper-zoom{position:relative;flex:none}
.sw-ftpl-paper{width:794px;min-height:1123px;box-sizing:border-box;background:#fff;border:1px solid #d5dbe5;border-radius:3px;box-shadow:0 8px 28px rgba(15,23,42,.12);padding:56px 64px;color:#111827;font-family:var(--sw-ftpl-font,var(--sw-font-sans));font-size:var(--sw-ftpl-size,13.5px);line-height:var(--sw-ftpl-lh,1.7)}
.sw-ftpl-paper .sw-ftpl-prev-doc.is-paper{border:none;padding:0;max-height:none;overflow:visible;background:transparent;font-family:inherit;font-size:inherit;line-height:inherit;color:inherit}
.sw-ftpl-paper .sw-ftpl-tbl th{background:var(--sw-ftpl-th-bg,#f1f5f9);font-family:var(--sw-ftpl-tbl-font,inherit);font-size:var(--sw-ftpl-tbl-size,13px)}
.sw-ftpl-paper .sw-ftpl-tbl td{font-family:var(--sw-ftpl-tbl-font,inherit);font-size:var(--sw-ftpl-tbl-size,13px)}
.sw-ftpl-paper-inner{display:flex;flex-direction:column;gap:12px;min-height:900px}
.sw-ftpl-paper-empty{color:#94a3b8;font-size:13.5px;text-align:center;padding:48px 0}
.sw-ftpl-pageadd{margin-top:16px;padding-top:10px;border-top:1px dashed #e2e8f0;opacity:.72}
.sw-ftpl-pageadd:hover{opacity:1}
.sw-ftpl-popmenu{position:fixed;z-index:10065;width:min(368px,calc(100vw - 24px));max-height:420px;overflow-y:auto;background:#fff;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 14px 38px rgba(15,23,42,.22);padding:10px;display:flex;flex-direction:column;gap:10px;box-sizing:border-box;font-family:var(--sw-font-sans);color:#0f172a}
@media (max-width:768px){.sw-ftpl-airow,.sw-ftpl-insgrid{grid-template-columns:1fr}.sw-ftpl-msub{padding:7px 10px}.sw-ftpl-msub-l,.sw-ftpl-msub-r{overflow-x:auto;max-width:100%}.sw-ftpl-stage{padding:10px}.sw-ftpl-paper{width:100%;min-height:auto;padding:18px 14px}.sw-ftpl-paper-inner{min-height:320px}}
.sw-ms{display:flex;flex-wrap:wrap;gap:6px;padding:4px 0}
.sw-ms-pill{display:inline-flex;align-items:center;gap:4px;padding:4px 10px;border:1px solid var(--sw-bd,#d1d5db);border-radius:999px;background:var(--sw-card,#fff);color:var(--sw-fg,#222);font-size:12.5px;cursor:pointer}
.sw-ms-pill.on{border-color:var(--sw-pri,#2563eb);background:#eff6ff;color:var(--sw-pri,#1d4ed8);font-weight:600}
.sw-ftbl{display:flex;flex-direction:column;gap:6px;width:100%}
.sw-ftbl-wrap{overflow-x:auto;border:1px solid var(--sw-bd,#e5e7eb);border-radius:8px;background:var(--sw-card,#fff)}
.sw-ftbl table{width:100%;border-collapse:collapse;font-size:12.5px}
.sw-ftbl th,.sw-ftbl td{padding:5px 6px;border-bottom:1px solid var(--sw-bd,#eef0f3);text-align:left;vertical-align:middle}
.sw-ftbl th{background:var(--sw-bg2,#f7f8fa);font-weight:600;white-space:nowrap}
.sw-ftbl td .sw-input{width:100%;min-width:80px;box-sizing:border-box;padding:4px 6px;font-size:12.5px}
.sw-ftbl-ops{display:flex;gap:3px;white-space:nowrap}
.sw-fdes{display:flex;flex-direction:column;gap:10px}
.sw-fdes-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-fdes-sub{border:1px solid var(--sw-bd,#e5e7eb);border-radius:6px;padding:7px 9px;background:var(--sw-bg2,#f8f9fb);display:flex;flex-direction:column;gap:6px}
/* 添加节点弹窗：可搜索节点库 Combobox、形态徽标、只读库定义摘要 */
.sw-combo{position:relative;width:100%;display:flex;flex-direction:column}
.sw-combo-inwrap{position:relative;display:flex;align-items:center}
.sw-combo-in{width:100%;padding-right:30px;box-sizing:border-box}
.sw-combo-clr{position:absolute;right:6px;top:50%;transform:translateY(-50%);border:none;background:transparent;color:var(--sw-mut);font-size:15px;line-height:1;width:22px;height:22px;border-radius:4px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.sw-combo-clr:hover{background:#f1f5f9;color:var(--sw-ink)}
.sw-combo-menu{margin-top:4px;background:#fff;border:1px solid #d1d5db;border-radius:8px;box-shadow:0 6px 20px rgba(15,23,42,.09);overflow:hidden;display:flex;flex-direction:column}
.sw-combo-list{max-height:240px;overflow-y:auto;padding:4px 0}
.sw-combo-opt{display:flex;flex-direction:column;gap:2px;width:100%;text-align:left;padding:7px 10px;border:none;background:transparent;cursor:pointer;font:inherit;color:var(--sw-ink);box-sizing:border-box;transition:background .1s}
.sw-combo-opt:hover,.sw-combo-opt.act{background:#eff6ff}
.sw-combo-opt.sel{background:#f0f7ff}
.sw-combo-opt.inproj{opacity:.56;cursor:not-allowed;background:#fafafa}
.sw-combo-opt.inproj:hover,.sw-combo-opt.inproj.act{background:#f3f4f6}
.sw-combo-top{display:flex;align-items:center;gap:6px;min-width:0}
.sw-combo-title{font-size:13.5px;font-weight:500;color:var(--sw-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
.sw-combo-id{font:12px/1.3 var(--sw-font-mono);color:var(--sw-mut,#64748b);flex:none}
.sw-combo-sub{font-size:11.5px;color:#94a3b8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-combo-hl{background:#fef08a;color:inherit;border-radius:2px;padding:0 1px}
.sw-combo-badge{flex:none;font-size:11px;line-height:1.45;padding:0 6px;border-radius:999px;border:1px solid #e2e8f0;background:#f8fafc;color:var(--sw-ink2,#475569);white-space:nowrap}
.sw-combo-badge.gen{border-color:#bfdbfe;background:#eff6ff;color:#1d4ed8}
.sw-combo-badge.fix{border-color:#d1fae5;background:#ecfdf5;color:#047857}
.sw-combo-badge.form{border-color:#fde68a;background:#fffbeb;color:#b45309}
.sw-combo-inproj{flex:none;font-size:11px;line-height:1.45;padding:0 6px;border-radius:999px;border:1px solid #e5e7eb;background:#f3f4f6;color:#6b7280;white-space:nowrap}
.sw-combo-empty{padding:14px 12px;text-align:center;font-size:13px;color:var(--sw-mut)}
.sw-combo-foot{border-top:1px solid var(--sw-line);background:#fafbfc;padding:6px 8px}
.sw-combo-newbtn{width:100%;text-align:left;border:none;background:transparent;color:#2563eb;font:inherit;font-size:12.5px;font-weight:500;padding:5px 6px;border-radius:6px;cursor:pointer;display:flex;align-items:center;justify-content:space-between}
.sw-combo-newbtn:hover{background:#eff6ff;color:#1d4ed8}
.sw-lib-sum{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;padding:8px 10px;border:1px solid var(--sw-line);border-radius:8px;background:#f8fafc;font-size:12.5px;color:#334155}
.sw-lib-sum-id{font:600 12.5px/1.3 var(--sw-font-mono);color:#0f172a}
.sw-lib-sum-path{font:12px/1.4 var(--sw-font-mono);color:var(--sw-ink2,#475569);word-break:break-all}
.sw-lib-sum-meta{font-size:12px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums}
.sw-add-ta{width:100%;box-sizing:border-box;min-height:108px;resize:vertical;font:13px/1.6 inherit;border:1px solid var(--sw-line);border-radius:7px;padding:8px 10px;background:#fff;color:var(--sw-ink)}
.sw-add-ta:focus{outline:none;border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.14)}
/* 从项目移除弹窗：节点库口径提示、状态标签、影响面预览与解除依赖勾选 */
.sw-rm-note{padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc;color:var(--sw-ink2,#475569);font-size:13px;line-height:1.6}
.sw-rm-st{flex:none;font-size:11px;line-height:1.45;padding:0 6px;border-radius:999px;border:1px solid #e2e8f0;background:#f8fafc;color:var(--sw-mut,#64748b);white-space:nowrap}
.sw-rm-st.ok{border-color:#bbf7d0;background:#f0fdf4;color:#15803d}
.sw-rm-st.done{border-color:#bfdbfe;background:#eff6ff;color:#1d4ed8}
.sw-rm-st.doing{border-color:#fed7aa;background:#fff7ed;color:#c2410c}
.sw-rm-st.warn{border-color:#fecaca;background:#fef2f2;color:#b91c1c}
.sw-rm-block{padding:9px 11px;border:1px solid #fecaca;border-radius:8px;background:#fef2f2;color:#b91c1c;font-size:13px;line-height:1.6}
.sw-rm-impact{display:flex;flex-direction:column;gap:6px;padding:9px 11px;border:1px solid #fde68a;border-radius:8px;background:#fffbeb;color:#92400e;font-size:13px;line-height:1.6}
.sw-rm-impact-h{font-weight:600;color:#92400e}
.sw-rm-deps{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:2px;font-size:12.5px;color:#78350f}
.sw-rm-check{display:flex;align-items:flex-start;gap:7px;padding-top:6px;border-top:1px dashed #fcd34d;font-size:13px;font-weight:500;color:#78350f;cursor:pointer;user-select:none}
.sw-rm-check input{margin-top:3px;flex:none}
/* SVG 编辑器桌面基础布局与触控防遮挡文字卡片 */
.sw-svge-head{display:flex;align-items:center;gap:6px;flex-wrap:nowrap;flex-shrink:0}
.sw-svge-body{display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;position:relative}
.sw-svge-bar{padding:6px 14px;background:#f8fafc;border-bottom:1px solid #e2e8f0;display:flex;align-items:center;gap:8px;flex-wrap:nowrap;flex-shrink:0}
.sw-svge-placebar{display:flex;align-items:center;gap:8px;padding:6px 14px;background:#eff6ff;border-bottom:1px solid #bfdbfe;font-size:12px;color:#1d4ed8;flex-shrink:0}
.sw-svge-ctx{display:flex;align-items:center;gap:6px;padding:6px 14px;background:#fff;border-bottom:1px solid #e2e8f0;font-size:12px;flex-wrap:wrap;flex-shrink:0}
.sw-svge-hint{padding:6px 14px;background:#fff;border-bottom:1px solid #e2e8f0;font-size:12px;color:var(--sw-mut,#64748b);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex-shrink:0}
.sw-svge-stage{touch-action:none;background:repeating-conic-gradient(#f1f5f9 0% 25%,#fff 0% 50%) 50%/20px 20px}
.sw-svge-artboard{background:#ffffff;box-shadow:0 4px 18px rgba(15,23,42,.15)}
.sw-svge-txtcard{position:absolute;top:8px;left:8px;right:8px;z-index:30;background:rgba(255,255,255,.98);border:1.5px solid #2563eb;border-radius:10px;box-shadow:0 10px 28px rgba(15,23,42,.22);padding:8px 10px;display:flex;flex-direction:column;gap:8px;box-sizing:border-box}
.sw-svge-txtcard-h{display:flex;align-items:center;gap:6px}
.sw-svge-txtcard-t{font-size:13px;font-weight:600;color:#0f172a}
.sw-svge-txtcard-h .sw-mini,.sw-svge-txtcard-h .sw-btn{min-height:34px;height:34px;padding:0 12px;font-size:13px}
.sw-svge-txtcard-ta{width:100%;min-height:76px;max-height:160px;padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;color:#0f172a;font:16px/1.45 "Microsoft YaHei","PingFang SC",system-ui,sans-serif;resize:vertical;outline:none;box-sizing:border-box}
.sw-svge-txtcard-ta:focus{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.15)}
/* 合稿全文预览编辑态 SVG 触控编辑入口与独立图节点选中外框 */
.sw-ap-fig.sw-ap-fig-editable{position:relative}
.sw-ap-fig.sw-ap-fig-clickable{position:relative;cursor:pointer;border-radius:4px;transition:outline-color .12s ease,background-color .12s ease}
.sw-ap-fig.sw-ap-fig-clickable:hover{outline:1px dashed #60a5fa;outline-offset:4px;background:rgba(37,99,235,.03)}
.sw-ap-fig.sw-ap-fig-selected{position:relative;outline:2px solid #2563eb;outline-offset:4px;border-radius:4px;background:rgba(37,99,235,.04)}
.sw-ap-fig.sw-ap-fig-selected .sw-ap-fig-actions{top:10px;right:22px}
/* 全场景选中图片拖拽缩放手柄（四角 + 左右中点 + 实时尺寸浮标） */
.sw-img-resize-frame{position:relative;display:inline-block;max-width:100%;line-height:0;vertical-align:top;box-sizing:border-box;outline:1.5px solid #2563eb;outline-offset:1px;border-radius:2px}
.sw-img-resize-frame.is-dragging{outline-color:#1d4ed8;outline-width:2px;user-select:none}
.sw-img-resize-handle{position:absolute;z-index:8;box-sizing:border-box;touch-action:none;transition:transform .1s ease,background-color .1s ease}
.sw-img-resize-handle::after{content:"";position:absolute;inset:-8px}
.sw-img-resize-handle.is-nw,.sw-img-resize-handle.is-ne,.sw-img-resize-handle.is-sw,.sw-img-resize-handle.is-se{width:10px;height:10px;background:#ffffff;border:2px solid #2563eb;border-radius:2px;box-shadow:0 1px 3px rgba(15,23,42,.28)}
.sw-img-resize-handle.is-nw{top:-5px;left:-5px;cursor:nwse-resize}
.sw-img-resize-handle.is-ne{top:-5px;right:-5px;cursor:nesw-resize}
.sw-img-resize-handle.is-sw{bottom:-5px;left:-5px;cursor:nesw-resize}
.sw-img-resize-handle.is-se{bottom:-5px;right:-5px;cursor:nwse-resize}
.sw-img-resize-handle.is-w,.sw-img-resize-handle.is-e{top:50%;width:6px;height:28px;margin-top:-14px;background:#ffffff;border:1.5px solid #2563eb;border-radius:999px;box-shadow:0 1px 3px rgba(15,23,42,.24);cursor:ew-resize}
.sw-img-resize-handle.is-w{left:-4px}
.sw-img-resize-handle.is-e{right:-4px}
.sw-img-resize-handle:hover,.sw-img-resize-frame.is-dragging .sw-img-resize-handle{background:#eff6ff;border-color:#1d4ed8}
.sw-img-resize-handle.is-nw:hover,.sw-img-resize-handle.is-ne:hover,.sw-img-resize-handle.is-sw:hover,.sw-img-resize-handle.is-se:hover{transform:scale(1.18)}
.sw-img-resize-hud{position:absolute;right:10px;bottom:10px;z-index:9;pointer-events:none;padding:3px 8px;border-radius:6px;background:rgba(15,23,42,.88);color:#f8fafc;border:1px solid rgba(148,163,184,.35);font:600 12px/1.35 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums;white-space:nowrap;box-shadow:0 4px 12px rgba(15,23,42,.3)}
[data-sw-theme="dark"] .sw-img-resize-frame,.sw-dark .sw-img-resize-frame{outline-color:#60a5fa}
[data-sw-theme="dark"] .sw-img-resize-handle.is-nw,[data-sw-theme="dark"] .sw-img-resize-handle.is-ne,[data-sw-theme="dark"] .sw-img-resize-handle.is-sw,[data-sw-theme="dark"] .sw-img-resize-handle.is-se,[data-sw-theme="dark"] .sw-img-resize-handle.is-w,[data-sw-theme="dark"] .sw-img-resize-handle.is-e,.sw-dark .sw-img-resize-handle.is-nw,.sw-dark .sw-img-resize-handle.is-ne,.sw-dark .sw-img-resize-handle.is-sw,.sw-dark .sw-img-resize-handle.is-se,.sw-dark .sw-img-resize-handle.is-w,.sw-dark .sw-img-resize-handle.is-e{background:#1e293b;border-color:#60a5fa;box-shadow:0 1px 4px rgba(0,0,0,.55)}
[data-sw-theme="dark"] .sw-img-resize-hud,.sw-dark .sw-img-resize-hud{background:rgba(248,250,252,.94);color:#0f172a;border-color:rgba(37,99,235,.4)}
.sw-ap-fig-actions{position:absolute;top:8px;right:8px;z-index:4;display:inline-flex;align-items:center;gap:6px;opacity:0;pointer-events:none;transition:opacity .15s ease}
.sw-ap-fig.sw-ap-fig-editable:hover .sw-ap-fig-actions,.sw-ap-fig.sw-ap-fig-selected .sw-ap-fig-actions,.sw-ap-fig-actions:focus-within{opacity:1;pointer-events:auto}
.sw-ap-svgedit-btn{display:inline-flex;align-items:center;gap:4px;min-height:28px;padding:3px 10px;border-radius:999px;border:1px solid rgba(37,99,235,.32);background:rgba(255,255,255,.94);color:#1d4ed8;font:600 12px/1.2 var(--sw-font-sans);box-shadow:0 2px 8px rgba(15,23,42,.14);cursor:pointer;transition:background-color .15s ease,border-color .15s ease}
.sw-ap-svgedit-btn:hover{background:#eff6ff;border-color:#2563eb}
.sw-ap-imgdl-btn{color:#0f172a;border-color:rgba(148,163,184,.55)}
.sw-ap-imgdl-btn:hover{background:#f8fafc;border-color:#2563eb;color:#1d4ed8}
@media (pointer:coarse),(max-width:768px){
  .sw-ap-fig-actions{opacity:1;pointer-events:auto}
  .sw-ap-svgedit-btn{min-height:34px;padding:5px 12px;font-size:12.5px}
}
/* 手机/窄屏节点详情页左侧滑出目录抽屉（覆盖全屏详情层，点选节点即切节并自动收起） */
.sw-outline-wrap{position:absolute;inset:0;z-index:20;display:flex;align-items:stretch}
.sw-outline-mask{position:absolute;inset:0;background:rgba(15,23,42,.38);animation:sw-fade-in .16s ease-out}
.sw-outline-drawer{position:relative;z-index:1;width:min(84vw,340px);height:100%;background:var(--sw-pane-main);box-shadow:4px 0 24px rgba(15,23,42,.18);display:flex;flex-direction:column;overflow:hidden;animation:sw-slide-l .18s ease-out;padding-bottom:env(safe-area-inset-bottom, 0px);box-sizing:border-box}
@keyframes sw-slide-l{from{transform:translateX(-100%)}to{transform:translateX(0)}}
@keyframes sw-fade-in{from{opacity:0}to{opacity:1}}
.sw-outline-hd{display:flex;align-items:center;gap:6px;padding:8px 10px 8px 12px;border-bottom:1px solid var(--sw-hairline,var(--sw-line));background:var(--sw-pane-main);flex:none}
.sw-outline-title{font-size:14px;font-weight:700;color:#0f172a;white-space:nowrap}
.sw-outline-cnt{font-size:11.5px;font-weight:600;color:var(--sw-pill-neutral-fg,var(--sw-ink2,#475569));background:var(--sw-pill-neutral-bg,rgba(15,23,42,.055));border-radius:999px;padding:1px 7px;line-height:1.45;font-variant-numeric:tabular-nums;flex:none}
.sw-outline-overview{display:inline-flex;align-items:center;justify-content:center;gap:2px;height:26px;min-height:26px;padding:0 8px;border:1px solid transparent;border-radius:7px;background:rgba(15,23,42,.055);color:var(--sw-ink2,#475569);font:inherit;font-size:12px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;flex:none;box-sizing:border-box;transition:background-color .12s,color .12s}
.sw-outline-overview:hover{background:rgba(15,23,42,.10);color:#0f172a}
.sw-tb-fold-grp{display:inline-flex;align-items:center;gap:4px;flex:none}
.sw-tb-fold-btn{padding:0 8px}
.sw-outline-fold-grp{display:inline-flex;align-items:center;gap:4px;flex:none}
.sw-outline-fold{height:26px;min-height:26px;padding:0 8px;border:1px solid transparent;border-radius:7px;background:rgba(15,23,42,.055);color:var(--sw-ink2,#475569);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;flex:none;transition:background-color .12s,color .12s}
.sw-outline-fold:hover:not(:disabled){background:rgba(15,23,42,.10);color:#0f172a}
.sw-outline-fold:disabled{background:rgba(15,23,42,.025);color:#94a3b8;opacity:.68;cursor:not-allowed}
.sw-outline-flt{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-bottom:1px solid var(--sw-hairline,var(--sw-line));background:var(--sw-pane-main);flex:none}
.sw-outline-search.sw-split-search{height:30px;padding:0 6px 0 8px}
.sw-outline-search.sw-split-search input.sw-split-search-in.sw-outline-q{height:100%;padding:0;border:none;background:transparent;box-shadow:none;font-size:12.5px}
.sw-outline-pills.sw-uip-pills-hs{--sw-hscroll-bg:var(--sw-pane-main)}
.sw-outline-pill{flex:none;height:25px;padding:0 9px;border:1px solid transparent;border-radius:999px;background:rgba(15,23,42,.05);color:var(--sw-ink2,#475569);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background-color .12s,color .12s}
.sw-outline-pill.on{background:#2563eb;border-color:transparent;color:#ffffff;font-weight:600}
.sw-outline-body{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;padding:6px 6px 16px;--sw-tree-indent:10px;--sw-tree-line-w:8px}
.sw-outline-body .sw-caret{width:12px}
.sw-outline-body .sw-mod-sub>.sw-kids>.sw-node::before{width:8px}
.sw-outline-body .sw-mod-h{gap:4px;padding:4px 4px}
.sw-outline-body .sw-trail{min-width:0;gap:4px}
.sw-outline-body .sw-usage,.sw-outline-body .sw-node:hover .sw-usage,.sw-outline-body .sw-node:focus-within .sw-usage{display:none}
.sw-outline-body .sw-node{gap:4px;padding:6px 4px}
.sw-outline-empty{padding:24px 12px;text-align:center;font-size:13px;color:var(--sw-mut)}
/* 手机竖屏（<=768px）：节点变更总览宽表格横滑 + SVG 编辑器紧凑顶栏、单行横滑工具条与底部属性浮栏 */
@media (max-width:768px){
  .sw-body.sw-narrow .sw-toolbar,.sw-body.sw-narrow .sw-toolbar.compact{padding:4px 0}
  .sw-panel-h{padding:5px 10px;gap:5px 6px}
  .sw-panel-h-top{flex:1 1 auto;min-width:0;max-width:100%;overflow:hidden}
  .sw-panel-tocbtn,.sw-panel-back{height:30px;min-height:30px;padding:0 8px;font-size:12.5px}
  .sw-sheetwrap.sw-svge-over{padding:0}
  .sw-sheetwrap.sw-svge-over>.sw-sheet.sw-covlib-sheet{width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;border-radius:0}
  .sw-sheetwrap.sw-svge-over>.sw-sheet.sw-covlib-sheet>.sw-sheet-h{padding:calc(6px + env(safe-area-inset-top, 0px)) 8px 6px;gap:6px;flex-wrap:nowrap;overflow:hidden}
  .sw-sheetwrap.sw-svge-over>.sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-sheet-t{flex:0 1 auto;min-width:64px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px}
  .sw-sheetwrap.sw-svge-over>.sw-sheet.sw-covlib-sheet>.sw-sheet-h>.sw-grow{display:none}
  .sw-sheetwrap.sw-svge-over .sw-x{min-width:34px;min-height:34px;flex-shrink:0}
  .sw-svge-head{flex:0 1 auto;min-width:0;margin-left:auto;gap:4px;flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none}
  .sw-svge-head::-webkit-scrollbar{display:none}
  .sw-svge-head .sw-svge-lbl{display:none}
  .sw-svge-head .sw-edbar-sep{display:none}
  .sw-svge-head .sw-mini,.sw-svge-head .sw-btn{min-height:32px;height:32px;padding:0 7px;font-size:12px;white-space:nowrap;flex-shrink:0}
  .sw-svge-bar{padding:6px 10px;gap:6px;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none;flex-wrap:nowrap}
  .sw-svge-bar::-webkit-scrollbar{display:none}
  .sw-svge-bar>*{flex-shrink:0}
  .sw-svge-bar>.sw-grow{min-width:4px}
  .sw-svge-bar .sw-mini,.sw-svge-bar .sw-ap-seg-b{min-height:34px;height:34px;padding:0 9px;font-size:12.5px;white-space:nowrap}
  .sw-svge-placebar{padding:6px 10px;gap:6px}
  .sw-svge-placebar .sw-mini{min-height:34px;height:34px;white-space:nowrap;flex-shrink:0}
  .sw-svge-hint{display:none}
  .sw-svge-ctx{position:absolute;left:8px;right:8px;bottom:max(10px,env(safe-area-inset-bottom));z-index:25;flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none;padding:7px 10px;gap:6px;background:rgba(255,255,255,.96);backdrop-filter:blur(8px);border:1px solid #cbd5e1;border-radius:12px;box-shadow:0 8px 24px rgba(15,23,42,.18)}
  .sw-svge-ctx::-webkit-scrollbar{display:none}
  .sw-svge-ctx>*{flex-shrink:0}
  .sw-svge-ctx>.sw-grow{display:none}
  .sw-svge-ctx .sw-mini,.sw-svge-ctx select.sw-mini{min-height:34px;height:34px;padding:0 10px;font-size:12.5px;white-space:nowrap}
  .sw-svge-ctx input[type="number"]{height:34px;font-size:13px;box-sizing:border-box}
}
/* Prompt 290：Word / PDF 合稿弹窗可选章节树形勾选器（.sw-asm-chap-*，全字号 >= 12px，三套亮色 + 暗黑模式自适应） */
.sw-asm-chap{display:flex;flex-direction:column;gap:8px;min-width:0}
.sw-asm-chap-bar{display:flex;align-items:center;gap:10px;min-width:0;flex-wrap:wrap}
.sw-asm-chap-sum{flex:1 1 160px;min-width:0;font-size:12.5px;color:var(--sw-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-asm-chap-sum.is-partial{color:var(--sw-accent,#2563eb);font-weight:600}
.sw-asm-chap-sum.is-empty{color:#b91c1c;font-weight:600}
.sw-asm-chap-toggle{margin-left:auto;flex:none}
.sw-asm-chap-panel{display:flex;flex-direction:column;gap:8px;padding:8px 10px;border:1px solid var(--sw-line);border-radius:8px;background:var(--sw-card)}
.sw-asm-chap-tools{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.sw-input.sw-asm-chap-search{height:28px;padding:0 9px;font-size:12.5px;flex:1 1 150px;min-width:130px;width:auto}
.sw-asm-chap-quick,.sw-asm-chap-fold{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap}
.sw-asm-chap-fold{margin-left:auto}
.sw-asm-chap-tree{max-height:280px;overflow-y:auto;overflow-x:hidden;border:1px solid var(--sw-line);border-radius:7px;background:var(--sw-card);padding:4px 0}
.sw-asm-chap-empty{padding:16px 12px;text-align:center;font-size:12.5px;color:var(--sw-mut);border:1px dashed var(--sw-line);border-radius:7px;background:var(--sw-soft)}
.sw-asm-chap-row{display:flex;align-items:center;gap:6px;min-height:30px;padding:3px 10px 3px 8px;box-sizing:border-box;font-size:12.5px;color:var(--sw-ink);transition:background-color .1s}
.sw-asm-chap-row:hover{background:var(--sw-soft)}
.sw-asm-chap-row.is-checked{background:rgba(37,99,235,.045)}
.sw-asm-chap-mod{font-weight:600}
.sw-asm-chap-caret{flex:none;width:18px;height:18px;padding:0;border:none;border-radius:4px;background:transparent;color:var(--sw-mut);font-size:12px;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer}
.sw-asm-chap-caret:hover{background:var(--sw-seg-bg,rgba(15,23,42,.08));color:var(--sw-ink)}
.sw-asm-chap-caret-sp{flex:none;width:18px;height:18px}
.sw-asm-chap-chk{flex:none;width:14px;height:14px;margin:0;cursor:pointer;accent-color:var(--sw-accent,#2563eb)}
.sw-asm-chap-chk:disabled{cursor:not-allowed;opacity:.55}
.sw-asm-chap-main{flex:1;min-width:0;display:inline-flex;align-items:center;gap:6px;cursor:pointer;user-select:none}
.sw-asm-chap-num{flex:none;font-size:12px;font-variant-numeric:tabular-nums;color:var(--sw-mut);font-weight:500}
.sw-asm-chap-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-asm-chap-cnt{flex:none;font-size:12px;font-variant-numeric:tabular-nums;color:var(--sw-mut);padding:0 6px;border-radius:999px;background:var(--sw-soft);border:1px solid var(--sw-line)}
.sw-asm-chap-st{flex:none;font-size:12px;line-height:1.4;padding:0 7px;border-radius:999px;border:1px solid var(--sw-line);white-space:nowrap}
.sw-asm-chap-st.is-ok{background:#ecfdf5;border-color:#a7f3d0;color:#047857}
.sw-asm-chap-st.is-wait{background:#fffbeb;border-color:#fde68a;color:#b45309}
.sw-asm-chap-st.is-blocked{background:#fef2f2;border-color:#fecaca;color:#b91c1c;font-weight:600}
.sw-asm-chap-st.is-stale{background:#fffbeb;border-color:#fcd34d;color:#b45309;font-weight:600}
.sw-asm-chap-st.is-empty{background:var(--sw-soft);border-color:var(--sw-line);color:var(--sw-mut)}
.sw-asm-chap-opts{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding-top:4px;border-top:1px solid var(--sw-line)}
.sw-asm-chap-opt{display:inline-flex;align-items:center;gap:6px;min-height:28px;padding:2px 10px;border:1px solid var(--sw-line);border-radius:7px;background:var(--sw-card);font-size:12.5px;color:var(--sw-ink);cursor:pointer;user-select:none;white-space:nowrap;box-sizing:border-box;transition:border-color .12s,background-color .12s}
.sw-asm-chap-opt:hover:not(.disabled){border-color:#93c5fd;background:var(--sw-soft)}
.sw-asm-chap-opt.checked{border-color:#93c5fd;background:#eff6ff;color:#1d4ed8;font-weight:500}
.sw-asm-chap-opt.disabled{opacity:.65;cursor:not-allowed}
.sw-asm-chap-opt input{width:14px;height:14px;margin:0;cursor:pointer;accent-color:var(--sw-accent,#2563eb)}
.sw-asm-chap-note{font-size:12px;color:var(--sw-mut);margin-left:auto}
.sw-asm-chap-warn{font-size:12.5px;color:#b91c1c;white-space:nowrap}
[data-sw-theme="dark"] .sw-asm-chap-panel,[data-sw-theme="dark"] .sw-asm-chap-tree{background:var(--sw-modal-side,#252527);border-color:var(--sw-hairline)}
[data-sw-theme="dark"] .sw-asm-chap-empty{background:var(--sw-modal-card,#353538);border-color:var(--sw-hairline);color:#a1a1aa}
[data-sw-theme="dark"] .sw-asm-chap-sum.is-partial{color:#60a5fa}
[data-sw-theme="dark"] .sw-asm-chap-sum.is-empty,[data-sw-theme="dark"] .sw-asm-chap-warn{color:#f87171}
[data-sw-theme="dark"] .sw-asm-chap-row{color:#e4e4e7}
[data-sw-theme="dark"] .sw-asm-chap-row:hover{background:#27272d}
[data-sw-theme="dark"] .sw-asm-chap-row.is-checked{background:rgba(59,130,246,.14)}
[data-sw-theme="dark"] .sw-asm-chap-num,[data-sw-theme="dark"] .sw-asm-chap-caret,[data-sw-theme="dark"] .sw-asm-chap-note{color:#a1a1aa}
[data-sw-theme="dark"] .sw-asm-chap-caret:hover{background:#32323b;color:#f4f4f5}
[data-sw-theme="dark"] .sw-asm-chap-cnt{background:#27272d;border-color:#3f3f46;color:#d4d4d8}
[data-sw-theme="dark"] .sw-asm-chap-st.is-ok{background:rgba(16,185,129,.16);border-color:rgba(52,211,153,.35);color:#34d399}
[data-sw-theme="dark"] .sw-asm-chap-st.is-wait{background:rgba(245,158,11,.16);border-color:rgba(251,191,36,.35);color:#fbbf24}
[data-sw-theme="dark"] .sw-asm-chap-st.is-blocked{background:rgba(239,68,68,.2);border-color:rgba(248,113,113,.45);color:#fca5a5}
[data-sw-theme="dark"] .sw-asm-chap-st.is-stale{background:rgba(245,158,11,.2);border-color:rgba(251,191,36,.45);color:#fcd34d}
[data-sw-theme="dark"] .sw-asm-chap-st.is-empty{background:#27272d;border-color:#3f3f46;color:#a1a1aa}
[data-sw-theme="dark"] .sw-asm-chap-opts{border-top-color:#35353c}
[data-sw-theme="dark"] .sw-asm-chap-opt{background:#232329;border-color:#3f3f46;color:#e4e4e7}
[data-sw-theme="dark"] .sw-asm-chap-opt:hover:not(.disabled){background:#2c2c34;border-color:#60a5fa}
[data-sw-theme="dark"] .sw-asm-chap-opt.checked{background:rgba(59,130,246,.2);border-color:#60a5fa;color:#93c5fd}
/* Prompt 320：开工生成范围选择弹窗（.sw-runscope-*，复用 .sw-asm-chap-* 章节树样式） */
.sw-runscope-sheet{width:min(680px,94vw)}
.sw-runscope-body{display:flex;flex-direction:column;gap:10px;padding:12px 16px 14px;min-width:0}
.sw-runscope-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.sw-runscope-badge{display:inline-flex;align-items:center;height:22px;padding:0 9px;border-radius:999px;font-size:12px;font-weight:600;border:1px solid var(--sw-line);white-space:nowrap}
.sw-runscope-badge.is-all{background:#ecfdf5;border-color:#a7f3d0;color:#047857}
.sw-runscope-badge.is-partial{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}
.sw-runscope-badge.is-empty{background:#fef2f2;border-color:#fecaca;color:#b91c1c}
.sw-runscope-sum{font-size:12.5px;color:var(--sw-ink2,#475569);min-width:0}
.sw-runscope-alert{padding:8px 11px;border-radius:8px;border:1px solid #fecaca;background:#fef2f2;color:#991b1b;font-size:12.5px;line-height:1.5}
.sw-runscope-formbar{padding:8px 11px;border-radius:8px;border:1px solid #bfdbfe;background:#eff6ff;color:#1e40af;font-size:12.5px;line-height:1.5}
.sw-runscope-reason{flex:0 1 auto;max-width:44%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:#b91c1c;opacity:.92}
.sw-runscope-tree{max-height:min(46vh,380px)}
.sw-runscope-depbar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:8px 11px;border-radius:8px;border:1px solid #fde68a;background:#fffbeb;color:#92400e;font-size:12.5px;line-height:1.5}
.sw-runscope-deptxt{flex:1 1 260px;min-width:0}
.sw-runscope-depbtn{flex:none;white-space:nowrap}
.sw-runscope-foot{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
[data-sw-theme="dark"] .sw-runscope-badge.is-all{background:rgba(16,185,129,.18);border-color:rgba(52,211,153,.4);color:#34d399}
[data-sw-theme="dark"] .sw-runscope-badge.is-partial{background:rgba(59,130,246,.2);border-color:rgba(96,165,250,.45);color:#93c5fd}
[data-sw-theme="dark"] .sw-runscope-badge.is-empty{background:rgba(239,68,68,.18);border-color:rgba(248,113,113,.45);color:#fca5a5}
[data-sw-theme="dark"] .sw-runscope-sum{color:#cbd5e1}
[data-sw-theme="dark"] .sw-runscope-alert{background:rgba(239,68,68,.14);border-color:rgba(248,113,113,.38);color:#fecaca}
[data-sw-theme="dark"] .sw-runscope-formbar{background:rgba(59,130,246,.14);border-color:rgba(96,165,250,.38);color:#bfdbfe}
[data-sw-theme="dark"] .sw-runscope-reason{color:#fca5a5}
[data-sw-theme="dark"] .sw-runscope-depbar{background:rgba(245,158,11,.14);border-color:rgba(251,191,36,.38);color:#fde68a}
@media (max-width:768px){
  .sw-unit-extdeps{padding:7px 9px}
  .sw-unit-extdeps-note{white-space:normal}
  .sw-unit-extdeps-acts{margin-left:auto}
  .sw-chipn{flex-wrap:wrap;row-gap:4px}
  .sw-runscope-body{padding:10px 12px 12px}
  .sw-runscope-tree{max-height:44vh}
  .sw-runscope-depbtn{width:100%;justify-content:center}
  .sw-runscope-foot{white-space:normal}
}
`

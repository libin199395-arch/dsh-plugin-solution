/**
 * 全站移动端软键盘激活态统一适配样式表（仅挂在 `[data-sw-kb-open="1"] .sw-*` 作用域下，严禁污染基础布局或宿主元素）：
 *  - 全部全屏固定遮罩与弹窗壳贴合 `visualViewport`（`--sw-vv-top` / `--sw-vv-h`），同时根治 Overlay offsetTop=0 遮挡与 offsetTop>0 顶栏出界；
 *  - 居中紧凑弹窗自动压缩外层留白并夹紧最大高度，确保主体可平滑纵向滚动；
 *  - Overlay 模式下主根容器 `.sw-root` 固定贴合视觉视口，保护首页、项目工作台与大纲抽屉顶栏不顶出屏幕；
 *  - 隐藏悬浮助手胶囊 `.sw-im-fab` 防压盖批注/输入框，并将节点批注、页眉页脚、AI 块、重生成与润色浮层夹紧在可视安全区内；
 *  - 宽屏竖屏（421×616）与宽屏横屏（616×421）等极矮可视区下收紧冗余内边距并避免双栏堆叠挤压输入画布。
 */

export const MOBILE_KEYBOARD_CSS = `
@media (max-width:960px),(pointer:coarse){
  /* 1. 全站固定遮罩层统一贴合 visualViewport（兼容模式 A adjustResize 与模式 B1/B2 Overlay） */
  [data-sw-kb-open="1"] .sw-sheetwrap,
  [data-sw-kb-open="1"] .sw-im-mask,
  [data-sw-kb-open="1"] .sw-ap-mask,
  [data-sw-kb-open="1"] .sw-ap-editmask,
  [data-sw-kb-open="1"] .sw-imp-overlay,
  [data-sw-kb-open="1"] .sw-rev-suboverlay,
  [data-sw-kb-open="1"] .sw-tbl-mask,
  [data-sw-kb-open="1"] .sw-tbl-xlsx-mask,
  [data-sw-kb-open="1"] .sw-ppt-mask,
  [data-sw-kb-open="1"] .sw-bill-mask,
  [data-sw-kb-open="1"] .sw-todo-drawer-mask,
  [data-sw-kb-open="1"] .sw-vnote-mask,
  [data-sw-kb-open="1"] .sw-asr-mask,
  [data-sw-kb-open="1"] .sw-qc-mask{
    top:var(--sw-vv-top,0px);
    bottom:auto;
    height:var(--sw-vv-h,100dvh);
    max-height:var(--sw-vv-h,100dvh);
    box-sizing:border-box;
  }

  /* 2. 居中紧凑弹窗遮罩压缩留白至 8px；速记条因遮罩已贴合 visualViewport，清除双扣 --sw-qc-kb */
  [data-sw-kb-open="1"] .sw-sheetwrap,
  [data-sw-kb-open="1"] .sw-vnote-mask,
  [data-sw-kb-open="1"] .sw-asr-mask,
  [data-sw-kb-open="1"] .sw-tbl-mask,
  [data-sw-kb-open="1"] .sw-tbl-xlsx-mask{
    padding:8px;
  }
  [data-sw-kb-open="1"] .sw-qc-mask,
  [data-sw-kb-open="1"] .sw-qc-mask.has-kb{
    padding:8px !important;
  }

  /* 3. 全屏管理/工作台遮罩保持零留白铺满 visualViewport */
  [data-sw-kb-open="1"] .sw-im-mask,
  [data-sw-kb-open="1"] .sw-im-mask.is-pinned,
  [data-sw-kb-open="1"] .sw-ap-mask,
  [data-sw-kb-open="1"] .sw-ap-mask.is-fullscreen,
  [data-sw-kb-open="1"] .sw-ap-editmask,
  [data-sw-kb-open="1"] .sw-imp-overlay,
  [data-sw-kb-open="1"] .sw-imp-overlay.is-fullscreen,
  [data-sw-kb-open="1"] .sw-rev-suboverlay,
  [data-sw-kb-open="1"] .sw-rev-suboverlay.is-fullscreen,
  [data-sw-kb-open="1"] .sw-ppt-mask,
  [data-sw-kb-open="1"] .sw-bill-mask,
  [data-sw-kb-open="1"] .sw-sheetwrap.sw-mgr-fullwrap,
  [data-sw-kb-open="1"] .sw-sheetwrap.sw-artedit-fullwrap,
  [data-sw-kb-open="1"] .sw-sheetwrap.sw-svge-over,
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.wide),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.cfg),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-scned-sheet),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-nlm-sheet),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-kb-sheet),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-kb-diff-sheet),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-kb-ins-sheet),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-orig-sheet),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-covlib-sheet),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-fmt-sheet),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-skm-sheet),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-pcfg-sheet),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-pdeps-sheet),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-fdm-sheet),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-asm-sheet),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-cloudsync-sheet),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-sheet-artedit),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-sheet-cmp),
  [data-sw-kb-open="1"] .sw-sheetwrap:has(>.sw-sheet.sw-editor-sheet){
    padding:0;
    align-items:stretch;
    justify-content:stretch;
  }

  /* 4. 遮罩内全屏工作台/弹窗壳同步锁定 height:100% / max-height:100% */
  [data-sw-kb-open="1"] .sw-sheet.wide,
  [data-sw-kb-open="1"] .sw-sheet.cfg,
  [data-sw-kb-open="1"] .sw-sheet.sw-scned-sheet,
  [data-sw-kb-open="1"] .sw-sheet.sw-nlm-sheet,
  [data-sw-kb-open="1"] .sw-sheet.sw-kb-sheet,
  [data-sw-kb-open="1"] .sw-sheet.sw-kb-diff-sheet,
  [data-sw-kb-open="1"] .sw-sheet.sw-kb-ins-sheet,
  [data-sw-kb-open="1"] .sw-sheet.sw-orig-sheet,
  [data-sw-kb-open="1"] .sw-sheet.sw-covlib-sheet,
  [data-sw-kb-open="1"] .sw-sheet.sw-fmt-sheet,
  [data-sw-kb-open="1"] .sw-sheet.sw-skm-sheet,
  [data-sw-kb-open="1"] .sw-sheet.sw-pcfg-sheet,
  [data-sw-kb-open="1"] .sw-sheet.sw-pdeps-sheet,
  [data-sw-kb-open="1"] .sw-sheet.sw-fdm-sheet,
  [data-sw-kb-open="1"] .sw-sheet.sw-asm-sheet,
  [data-sw-kb-open="1"] .sw-sheet.sw-cloudsync-sheet,
  [data-sw-kb-open="1"] .sw-sheet.sw-sheet-artedit,
  [data-sw-kb-open="1"] .sw-sheet.sw-sheet-cmp,
  [data-sw-kb-open="1"] .sw-sheet.sw-editor-sheet,
  [data-sw-kb-open="1"] .sw-im-modal,
  [data-sw-kb-open="1"] .sw-im-modal.is-max,
  [data-sw-kb-open="1"] .sw-ap-dialog,
  [data-sw-kb-open="1"] .sw-ap-dialog.is-fullscreen,
  [data-sw-kb-open="1"] .sw-ap-editbox,
  [data-sw-kb-open="1"] .sw-vc-modal,
  [data-sw-kb-open="1"] .sw-rev-modal,
  [data-sw-kb-open="1"] .sw-rev-import-box,
  [data-sw-kb-open="1"] .sw-rev-diff-box,
  [data-sw-kb-open="1"] .sw-ppt-shell,
  [data-sw-kb-open="1"] .sw-bill-shell,
  [data-sw-kb-open="1"] .sw-todo-drawer{
    height:100% !important;
    max-height:100% !important;
    border-radius:0;
  }
  [data-sw-kb-open="1"] .sw-im-modal,
  [data-sw-kb-open="1"] .sw-im-modal.is-max{
    padding-bottom:0 !important;
  }
  [data-sw-kb-open="1"] .sw-im-comp-wrap{
    padding:4px 8px 6px;
  }

  /* 5. 居中紧凑弹窗（新建项目、版本备注、语音设置、速记条、表格/选表）夹紧高度并保障主体独立滚动 */
  [data-sw-kb-open="1"] .sw-sheet:not(.wide):not(.cfg):not(.sw-scned-sheet):not(.sw-nlm-sheet):not(.sw-kb-sheet):not(.sw-kb-diff-sheet):not(.sw-kb-ins-sheet):not(.sw-orig-sheet):not(.sw-covlib-sheet):not(.sw-fmt-sheet):not(.sw-skm-sheet):not(.sw-pcfg-sheet):not(.sw-pdeps-sheet):not(.sw-fdm-sheet):not(.sw-asm-sheet):not(.sw-cloudsync-sheet):not(.sw-sheet-artedit):not(.sw-sheet-cmp):not(.sw-editor-sheet),
  [data-sw-kb-open="1"] .sw-vnote-box,
  [data-sw-kb-open="1"] .sw-asr-modal,
  [data-sw-kb-open="1"] .sw-tbl-box,
  [data-sw-kb-open="1"] .sw-tbl-xlsx-box,
  [data-sw-kb-open="1"] .sw-qc-sheet{
    max-height:calc(var(--sw-vv-h,100dvh) - 16px) !important;
    box-sizing:border-box;
  }
  [data-sw-kb-open="1"] .sw-sheet:not(.sw-split-sheet):not(.sw-scned-sheet):not(.sw-nlm-sheet):not(.sw-kb-sheet):not(.sw-orig-sheet):not(.sw-covlib-sheet):not(.sw-fmt-sheet):not(.sw-skm-sheet):not(.sw-pcfg-sheet):not(.sw-pdeps-sheet):not(.sw-fdm-sheet):not(.sw-sheet-artedit):not(.sw-sheet-cmp):not(.sw-editor-sheet)>.sw-sheet-b,
  [data-sw-kb-open="1"] .sw-asr-body,
  [data-sw-kb-open="1"] .sw-qc-body{
    flex:1 1 auto;
    min-height:0;
    overflow-y:auto;
  }
  [data-sw-kb-open="1"] .sw-qc-ta{
    min-height:48px;
    max-height:calc(var(--sw-vv-h,100dvh) - 120px);
  }

  /* 6. Overlay 模式下锁定主根容器 .sw-root 至视觉视口，保护首页、项目工作台与大纲抽屉顶栏 */
  [data-sw-kb-open="1"][data-sw-kb-mode="overlay"] .sw-root{
    position:fixed;
    left:0;
    right:0;
    top:var(--sw-vv-top,0px);
    bottom:auto;
    height:var(--sw-vv-h,100dvh);
    max-height:var(--sw-vv-h,100dvh);
    overflow:hidden;
    box-sizing:border-box;
  }

  /* 7. 动态底部安全留白（仅在滚动容器滑到底仍不足以抬升输入框时临时挂载，失焦/收起即时清除） */
  [data-sw-kb-open="1"] [data-sw-kb-scrollpad="1"]{
    padding-bottom:calc(var(--sw-kb-pad,120px) + env(safe-area-inset-bottom,0px)) !important;
  }

  /* 8. 软键盘弹出时自动隐身悬浮助手胶囊，杜绝压盖批注框/底栏输入框 */
  [data-sw-kb-open="1"] .sw-im-fab{
    opacity:0 !important;
    pointer-events:none !important;
    transform:translateY(16px) !important;
  }

  /* 9. 浮动弹层夹紧至视觉视口安全带，确保批注/页眉页脚/AI 块/重生成与润色输入框 100% 露在键盘之上 */
  [data-sw-kb-open="1"] .sw-aux-pop,
  [data-sw-kb-open="1"] .sw-ap-hf-pop,
  [data-sw-kb-open="1"] .sw-cov-ai-pop,
  [data-sw-kb-open="1"] .sw-regen-pop{
    top:calc(var(--sw-vv-top,0px) + 8px) !important;
    bottom:auto !important;
    height:auto !important;
    max-height:calc(var(--sw-vv-h,100dvh) - 16px) !important;
    overflow-y:auto;
    box-sizing:border-box;
  }
  [data-sw-kb-open="1"] .sw-regen-pop-b{
    flex:1 1 auto;
    min-height:0;
    overflow-y:auto;
  }
  [data-sw-kb-open="1"] .sw-ap-polish:not(.is-dragged){
    top:auto !important;
    bottom:8px !important;
    max-height:calc(var(--sw-vv-h,100dvh) - 16px) !important;
    transform:translateY(calc(-1 * var(--sw-kb-bottom,0px))) !important;
  }
  [data-sw-kb-open="1"] .sw-ap-polish.is-dragged{
    top:calc(var(--sw-vv-top,0px) + 8px) !important;
    max-height:calc(var(--sw-vv-h,100dvh) - 16px) !important;
  }

  /* 10. 场景管理底栏卡片防塌陷与极矮可视区（421×616 / 616×421 等）紧凑护栏 */
  [data-sw-kb-open="1"] .sw-scned-canvas>.sw-block:last-child{
    flex:none;
    min-height:auto;
  }
  [data-sw-kb-open="1"] .sw-scned-canvas>.sw-block:last-child>.sw-block-b{
    flex:none;
    min-height:auto;
  }
  [data-sw-kb-open="1"] .sw-scned-deplist{
    min-height:140px;
    max-height:min(45vh,calc(var(--sw-vv-h,100dvh) * 0.45));
  }

  /* 11. 节点管理弹窗在窄屏/矮屏软键盘态下自动让位非聚焦侧，避免双栏堆叠挤扁输入画布 */
  [data-sw-kb-open="1"] .sw-pdeps-body:has(.sw-pdeps-main :focus-within)>.sw-pdeps-left{
    display:none;
  }
  [data-sw-kb-open="1"] .sw-pdeps-body:has(.sw-pdeps-left :focus-within)>.sw-pdeps-main{
    display:none;
  }
  [data-sw-kb-open="1"] .sw-pdeps-body:has(.sw-pdeps-left :focus-within)>.sw-pdeps-left{
    max-height:none;
    flex:1 1 auto;
    border-bottom:none;
  }
  [data-sw-kb-open="1"] .sw-sheet.sw-pdeps-sheet>.sw-sheet-h{
    padding:4px 10px;
    gap:4px 6px;
  }
  [data-sw-kb-open="1"] .sw-sheet.sw-pdeps-sheet>.sw-sheet-fo,
  [data-sw-kb-open="1"] .sw-sheet.wide>.sw-sheet-fo,
  [data-sw-kb-open="1"] .sw-sheet.cfg>.sw-sheet-fo{
    padding:6px 12px;
  }
  [data-sw-kb-open="1"] .sw-pdeps-sticky{
    padding:5px 12px;
  }
  [data-sw-kb-open="1"] .sw-pdeps-sticky-sub{
    display:none;
  }
  [data-sw-kb-open="1"] .sw-todo-drawer{
    padding-top:10px;
    padding-bottom:16px;
  }
  [data-sw-kb-open="1"] .sw-kb-sheet .sw-nlm-sticky,
  [data-sw-kb-open="1"] .sw-nlm-edit .sw-nlm-sticky,
  [data-sw-kb-open="1"] .sw-scned-sticky{
    min-height:0;
    padding:4px 12px;
    gap:4px 8px;
  }
  [data-sw-kb-open="1"] .sw-kb-sheet .sw-ed-ribbon,
  [data-sw-kb-open="1"] .sw-ed-ribbon{
    height:34px;
    min-height:34px;
  }
  [data-sw-kb-open="1"] .sw-kb-sheet .sw-edwork{
    padding-bottom:0;
  }
}
`

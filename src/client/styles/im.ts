/** Prompt 175：极简克制「双栏消息浮窗」及工作台实时步进/补充摘要条样式（样式隔离，不污染既有页面） */
export const IM_CSS = `
/* ---- 极简双栏消息浮窗（对齐 v4 原型美学） ---- */
.sw-im-mask{position:fixed;inset:0;z-index:11300;background:rgba(15,23,42,.36);display:flex;align-items:center;justify-content:center;padding:48px 12px 12px;box-sizing:border-box}
.sw-im-mask.is-pinned{background:transparent;pointer-events:none}
.sw-im-mask.is-pinned .sw-im-modal{pointer-events:auto;box-shadow:0 16px 44px rgba(15,23,42,.20),0 4px 12px rgba(15,23,42,.08);border-color:#cbd5e1}
.sw-im-modal{position:relative;width:min(1220px,92vw);height:min(840px,88vh);border-radius:16px;max-height:calc(100vh - 60px);background:var(--sw-pane-main);border:1px solid var(--sw-line);box-shadow:0 20px 50px rgba(15,23,42,.16),0 2px 8px rgba(15,23,42,.06);display:flex;overflow:hidden;color:#0f172a;font-family:var(--sw-font-sans);-webkit-font-smoothing:auto;-moz-osx-font-smoothing:auto;text-rendering:optimizeLegibility;-webkit-app-region:no-drag;app-region:no-drag;box-sizing:border-box;transition:width .18s ease,height .18s ease}
.sw-im-modal.is-max{width:min(1560px,96vw);height:calc(100vh - 60px)}
.sw-im-modal.is-interacting{transition:none;user-select:none;-webkit-user-select:none}
.sw-im-modal.is-narrow .sw-im-side{width:220px}
.sw-im-modal.is-compact-dock .sw-im-side{width:100%;border-right:none}
.sw-im-modal.is-compact-dock .sw-im-main{display:none}
.sw-im-modal.is-compact-dock.is-chat .sw-im-side{display:none}
.sw-im-modal.is-compact-dock.is-chat .sw-im-main{display:flex}
.sw-im-modal.is-compact-dock .sw-im-back{display:inline-flex;align-items:center}
.sw-im-modal *{box-sizing:border-box}
.sw-im-modal input,.sw-im-modal textarea,.sw-im-modal button,.sw-im-modal select{font-family:inherit}

/* Prompt 181：桌面/平板 8 向隐形缩放热区（纯透明零视觉干扰，不画斜杠图标） */
.sw-im-rz{position:absolute;z-index:12;background:transparent;touch-action:none}
.sw-im-rz-n{top:0;left:12px;right:12px;height:6px;cursor:ns-resize}
.sw-im-rz-s{bottom:0;left:12px;right:12px;height:6px;cursor:ns-resize}
.sw-im-rz-e{top:12px;bottom:12px;right:0;width:6px;cursor:ew-resize}
.sw-im-rz-w{top:12px;bottom:12px;left:0;width:6px;cursor:ew-resize}
.sw-im-rz-nw{top:0;left:0;width:12px;height:12px;z-index:13;cursor:nwse-resize}
.sw-im-rz-ne{top:0;right:0;width:12px;height:12px;z-index:13;cursor:nesw-resize}
.sw-im-rz-sw{bottom:0;left:0;width:12px;height:12px;z-index:13;cursor:nesw-resize}
.sw-im-rz-se{bottom:0;right:0;width:12px;height:12px;z-index:13;cursor:nwse-resize}

/* 左侧对话栏（272px，统一语义侧栏底色 + 极淡结构细线） */
.sw-im-side{width:272px;flex:none;background:var(--sw-pane-side);border-right:1px solid var(--sw-hairline);display:flex;flex-direction:column;min-height:0}
/* Prompt 248：侧栏顶部极简作用域标识（28px 单行省略，一眼分辨首页全局 vs 当前项目） */
.sw-im-ctxwrap{position:relative;flex:none;height:40px;padding:4px 8px;border-bottom:1px solid var(--sw-hairline);background:transparent;display:flex;align-items:center;justify-content:space-between;gap:6px;box-sizing:border-box}
.sw-im-ctxbar{height:32px;flex:0 1 auto;max-width:100%;padding:0 8px;border:none;border-radius:7px;background:transparent;display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:580;color:#0f172a;min-width:0;box-sizing:border-box}
.sw-im-ctxwrap:not(:has(.sw-im-side-ctls)) .sw-im-ctxbar{flex:1;justify-content:space-between}
.sw-im-ctxbar-txt{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-im-ctxbar.is-switchable{cursor:pointer;text-align:left;font-family:inherit;transition:background .14s ease,color .14s ease}
.sw-im-ctxbar.is-switchable:hover,.sw-im-ctxbar.is-switchable.is-open{background:#eef2f6;color:#0f172a}
.sw-im-ctxbar-caret{flex:none;width:16px;height:16px;border-radius:4px;display:inline-flex;align-items:center;justify-content:center;background:transparent;color:var(--sw-mut,#64748b);font-size:12px;line-height:1;transition:transform .15s ease,color .15s ease}
.sw-im-ctxbar.is-switchable:hover .sw-im-ctxbar-caret,.sw-im-ctxbar.is-open .sw-im-ctxbar-caret{background:transparent;color:#0f172a}
.sw-im-ctxbar.is-open .sw-im-ctxbar-caret{transform:rotate(180deg)}
.sw-im-side-ctls{display:inline-flex;align-items:center;gap:3px;flex:none;margin-left:auto}
.sw-im-side-undock{height:26px;padding:0 9px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#334155;font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sw-im-side-undock:hover{background:#f1f5f9;border-color:#64748b;color:#0f172a}
.sw-im-ctxmenu{position:absolute;top:calc(100% + 4px);left:8px;right:8px;z-index:40;background:#ffffff;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 12px 28px rgba(15,23,42,.16);overflow:hidden;display:flex;flex-direction:column;max-height:340px}
.sw-im-ctxsearch-wrap{padding:7px 8px 6px;border-bottom:1px solid #e2e8f0;flex:none}
.sw-im-ctxsearch{width:100%;height:26px;padding:0 8px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;color:#0f172a;font:inherit;font-size:12px;outline:none;box-sizing:border-box}
.sw-im-ctxsearch:focus{border-color:#2563eb;background:#fff}
.sw-im-ctxlist{overflow-y:auto;padding:4px;display:flex;flex-direction:column;gap:2px}
.sw-im-ctxsep{padding:5px 8px 3px;font-size:12px;font-weight:600;color:var(--sw-mut,#64748b);user-select:none}
.sw-im-ctxempty{padding:10px 8px;text-align:center;font-size:12px;color:var(--sw-mut,#64748b)}
.sw-im-ctxopt{width:100%;border:none;background:transparent;border-radius:7px;padding:6px 8px;display:flex;align-items:center;gap:7px;font:inherit;font-size:12.5px;color:#334155;cursor:pointer;text-align:left;transition:background .12s ease}
.sw-im-ctxopt:hover{background:#f1f5f9;color:#0f172a}
.sw-im-ctxopt.on{background:#eff6ff;color:#1d4ed8;font-weight:600}
.sw-im-ctxopt-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-im-ctxopt-chk{flex:none;font-size:12px;font-weight:700;color:#2563eb}
.sw-im-side-top{padding:8px 10px 8px;display:flex;align-items:center;gap:6px;flex:none}
.sw-im-search-wrap{flex:1;min-width:0;position:relative;display:flex;align-items:center}
.sw-im-search-ico{position:absolute;left:9px;color:var(--sw-mut,#64748b);pointer-events:none;display:inline-flex;align-items:center}
.sw-im-search{width:100%;height:28px;padding:0 8px 0 26px;border:1px solid #e2e8f0;border-radius:7px;background:#fff;color:#0f172a;font:inherit;font-size:12.5px;outline:none;transition:border-color .15s ease}
.sw-im-search::placeholder{color:var(--sw-mut,#64748b)}
.sw-im-search:focus{border-color:#94a3b8}
.sw-im-newbtn{width:28px;height:28px;flex:none;border:1px solid #e2e8f0;border-radius:7px;background:#fff;color:#0f172a;font-size:16px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;transition:background .15s ease,border-color .15s ease}
.sw-im-newbtn:hover{background:#f3f4f6;border-color:#cbd5e1}

/* 三分类分段切换（sw-seg 同款克制灰槽白卡） */
.sw-im-seg-wrap{padding:0 10px 8px;flex:none}
.sw-im-seg{display:grid;grid-template-columns:repeat(3,1fr);gap:2px;padding:2px;border-radius:8px;background:#f1f5f9}
.sw-im-seg.is-two{grid-template-columns:repeat(2,1fr)}
.sw-im-seg button{display:inline-flex;align-items:center;justify-content:center;gap:3px;height:24px;padding:0 4px;border:none;border-radius:6px;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .12s ease,color .12s ease}
.sw-im-seg button:hover:not(.on){color:#0f172a}
.sw-im-seg button.on{background:#fff;color:#0f172a;font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.08)}
.sw-im-seg-cnt{font-size:12px;color:var(--sw-ink2,#475569);font-variant-numeric:tabular-nums}
.sw-im-seg-cnt.is-alert{color:#dc2626;font-weight:600}
.sw-im-seg-cnt.is-warn{color:#b45309;font-weight:600}
.sw-im-alert-strip{margin:0 10px 6px;padding:5px 8px 5px 10px;border-radius:8px;border:1px solid rgba(217,119,6,.28);background:#fffbeb;display:flex;align-items:center;justify-content:space-between;gap:8px;flex:none;min-width:0}
.sw-im-alert-strip-txt{flex:1;min-width:0;font-size:12px;font-weight:500;line-height:1.4;color:#92400e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-im-alert-strip-btn{flex:none;height:22px;padding:0 8px;border:1px solid rgba(217,119,6,.36);border-radius:6px;background:#ffffff;color:#b45309;font:inherit;font-size:12px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sw-im-alert-strip-btn:hover:not(:disabled){background:#fef3c7;border-color:rgba(217,119,6,.55);color:#92400e}
.sw-im-alert-strip-btn:disabled{opacity:.55;cursor:default}

/* 左侧列表项（6px 状态点 + 标题/时间 + 单行摘要，选中柔和浅灰底） */
.sw-im-list{flex:1;min-height:0;overflow-y:auto;padding:2px 6px 10px;display:flex;flex-direction:column;gap:2px}
.sw-im-empty{padding:28px 14px;text-align:center;font-size:12.5px;color:var(--sw-mut,#64748b);line-height:1.6;display:flex;flex-direction:column;align-items:center;gap:10px}
.sw-im-empty-btn{height:28px;padding:0 12px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:#0f172a;font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;gap:4px;transition:background .12s ease,border-color .12s ease}
.sw-im-empty-btn:hover{background:#f8fafc;border-color:#94a3b8}
.sw-im-item{position:relative;display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-radius:9px;cursor:pointer;background:transparent;border:1px solid transparent;text-align:left;width:100%;font:inherit;color:inherit;transition:background .12s ease,border-color .12s ease}
.sw-im-item:hover{background:rgba(15,23,42,.04)}
.sw-im-item.on{background:rgba(15,23,42,.06);border-color:transparent;box-shadow:none}
.sw-im-dot{width:6px;height:6px;border-radius:999px;flex:none;margin-top:6px}
.sw-im-dot.is-alert{background:#dc2626}
.sw-im-dot.is-run{background:#2563eb;animation:sw-im-pulse 1.6s ease-in-out infinite}
.sw-im-dot.is-unread{background:#64748b}
.sw-im-dot.is-idle{background:transparent;border:1.5px solid #cbd5e1}
@keyframes sw-im-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.4;transform:scale(.85)}}
.sw-im-item-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.sw-im-item-r1{display:flex;align-items:center;gap:6px;min-width:0}
.sw-im-item-t{flex:1;min-width:0;font-size:13px;font-weight:500;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-im-item.on .sw-im-item-t{font-weight:600}
.sw-im-item-time{flex:none;font-size:12px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums}
.sw-im-item-sub{font-size:12px;color:var(--sw-ink2,#475569);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.45}
.sw-im-item-sub.is-alert{color:#dc2626}
.sw-im-kindtag{display:inline-block;padding:0 4px;margin-right:4px;border-radius:4px;background:#e2e8f0;color:var(--sw-ink2,#475569);font-size:12px;line-height:1.35;vertical-align:0}
.sw-im-item-del{position:absolute;right:6px;top:6px;width:18px;height:18px;border:none;border-radius:4px;background:rgba(248,250,252,.92);color:var(--sw-mut,#64748b);font-size:13px;line-height:1;cursor:pointer;display:none;align-items:center;justify-content:center;padding:0}
.sw-im-item:hover .sw-im-item-del{display:inline-flex}
.sw-im-item-del:hover{background:#fee2e2;color:#dc2626}
@media (hover:none),(pointer:coarse),(max-width:768px){
  .sw-im-item:not(.is-confirm-del){padding-right:38px}
  .sw-im-item-del{display:inline-flex;width:28px;height:28px;right:6px;top:50%;transform:translateY(-50%);font-size:15px}
}
/* Prompt 194：日常会话就地删除二次确认条（高对比度、220px 窄栏不溢出） */
.sw-im-item.is-confirm-del{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px 8px;padding:8px 9px;background:#fef2f2;border:1px solid #fecaca;cursor:default}
.sw-im-item.is-confirm-del:hover{background:#fef2f2}
.sw-im-delconf-txt{font-size:12px;font-weight:600;color:#991b1b;white-space:nowrap}
.sw-im-delconf-acts{display:inline-flex;align-items:center;gap:6px;flex:none;margin-left:auto}
.sw-im-delconf-ok{height:24px;padding:0 9px;border:1px solid #dc2626;border-radius:6px;background:#dc2626;color:#fff;font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .12s ease,border-color .12s ease}
.sw-im-delconf-ok:hover:not(:disabled){background:#b91c1c;border-color:#b91c1c}
.sw-im-delconf-ok:disabled{opacity:.55;cursor:default}
.sw-im-delconf-cancel{height:24px;padding:0 8px;border:1px solid #e2e8f0;border-radius:6px;background:#fff;color:var(--sw-ink2,#475569);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sw-im-delconf-cancel:hover:not(:disabled){background:#f8fafc;border-color:#cbd5e1;color:#0f172a}
.sw-im-delconf-cancel:disabled{opacity:.55;cursor:default}

/* 右侧聊天区（统一语义主面板底色） */
.sw-im-main{flex:1;min-width:0;background:var(--sw-pane-main);display:flex;flex-direction:column;min-height:0}
.sw-im-hd{height:40px;flex:none;padding:0 14px;background:var(--sw-pane-main);border-bottom:1px solid var(--sw-hairline);display:flex;align-items:center;gap:8px;min-width:0;user-select:none;-webkit-user-select:none;touch-action:none;-webkit-app-region:no-drag;app-region:no-drag}
.sw-im-modal.is-interacting .sw-im-hd{cursor:grabbing}
.sw-im-back{display:none;border:none;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12.5px;cursor:pointer;padding:2px 4px 2px 0;white-space:nowrap;flex:none}
.sw-im-back:hover{color:#0f172a}
.sw-im-hd-t{font-size:13.5px;font-weight:600;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.sw-im-hd-t.is-editable{cursor:text}
.sw-im-hd-edit{height:26px;min-width:120px;max-width:260px;padding:0 8px;border:1px solid #93c5fd;border-radius:6px;background:#fff;color:#0f172a;font:inherit;font-size:13px;font-weight:600;outline:none;box-shadow:0 0 0 2px rgba(37,99,235,.12)}
.sw-im-hd-renbtn{width:22px;height:22px;flex:none;border:none;border-radius:5px;background:transparent;color:var(--sw-mut,#64748b);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;transition:background .12s ease,color .12s ease}
.sw-im-hd-renbtn:hover{background:#f3f4f6;color:#0f172a}
.sw-im-mode-sw{display:inline-flex;align-items:center;gap:1px;padding:2px;border-radius:6px;background:#f1f5f9;flex:none}
.sw-im-mode-sw button{height:22px;padding:0 7px;border:none;border-radius:4px;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .12s ease,color .12s ease}
.sw-im-mode-sw button:hover:not(.on){color:#0f172a}
.sw-im-mode-sw button.on{background:#fff;color:#0f172a;font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.08)}
.sw-im-hd-st{font-size:12px;color:var(--sw-ink2,#475569);white-space:nowrap;flex:none}
.sw-im-hd-st.is-alert{color:#dc2626}
.sw-im-hd-st.is-warn{color:#b45309}
.sw-im-hd-st.is-run{color:#2563eb}
.sw-im-hd-st.is-btn{border:1px solid rgba(220,38,38,.28);background:#fef2f2;padding:2px 8px;border-radius:99px;font:inherit;font-size:12px;font-weight:500;cursor:pointer;-webkit-app-region:no-drag;app-region:no-drag;transition:background .12s ease,border-color .12s ease}
.sw-im-hd-st.is-btn:hover{background:#fee2e2;border-color:rgba(220,38,38,.45)}
.sw-im-hd-st.is-btn.is-warn{border-color:rgba(217,119,6,.32);background:#fffbeb;color:#b45309}
.sw-im-hd-st.is-btn.is-warn:hover{background:#fef3c7;border-color:rgba(217,119,6,.50)}
.sw-im-hd-grow{flex:1;min-width:8px}
.sw-im-hd-link{border:none;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12px;cursor:pointer;padding:3px 6px;border-radius:5px;white-space:nowrap;flex:none;transition:background .12s ease,color .12s ease}
.sw-im-hd-link:hover{background:#f3f4f6;color:#0f172a}
.sw-im-hd-link.is-active{color:#1d4ed8;background:#eff6ff;font-weight:500}
.sw-im-hd-link.is-active:hover{background:#dbeafe;color:#1d4ed8}
.sw-im-hd-copy{display:inline-flex;align-items:center;gap:4px;-webkit-app-region:no-drag;app-region:no-drag}
.sw-im-hd-copy.is-copied{color:#15803d;background:#f0fdf4;font-weight:500}
.sw-im-hd-copy.is-copied:hover{background:#dcfce7;color:#15803d}
.sw-im-hd-copy-chk{font-size:12px;line-height:1}
.sw-im-modal.is-narrow .sw-im-hd-copy-lbl{display:none}
.sw-im-hd-sep{width:1px;height:14px;background:#e2e8f0;flex:none;margin:0 2px}
.sw-im-winctls{display:inline-flex;align-items:center;gap:2px;flex:none}
.sw-im-winctl{width:28px;height:28px;flex:none;border:none;border-radius:6px;background:transparent;color:var(--sw-ink2,#475569);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;-webkit-app-region:no-drag;app-region:no-drag;transition:background-color .12s ease,color .12s ease}
.sw-im-winctl:hover{background:#f3f4f6;color:#0f172a}
.sw-im-winctl-pin.is-on{color:#2563eb;background:#eff6ff}
.sw-im-winctl-pin.is-on:hover{color:#1d4ed8;background:#dbeafe}
.sw-im-winctl-close:hover{background:#fee2e2;color:#dc2626}

/* 纯净消息流（无顶部横条、无中插横幅） */
.sw-im-stream{flex:1;min-height:0;overflow-y:auto;padding:16px 20px 10px;display:flex;flex-direction:column;gap:14px}
.sw-im-stream-empty{margin:auto 0;padding:24px 12px;text-align:center;color:var(--sw-mut,#64748b);font-size:13px;line-height:1.7;flex-shrink:0}
.sw-im-earlier-bar{display:flex;align-items:center;justify-content:center;gap:8px;padding:2px 0 4px;flex-shrink:0}
.sw-im-earlier-btn,.sw-im-earlier-all{display:inline-flex;align-items:center;padding:5px 12px;border:1px solid #e2e8f0;border-radius:999px;background:#f8fafc;color:var(--sw-ink2,#475569);font:inherit;font-size:12px;line-height:1.4;cursor:pointer;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sw-im-earlier-btn:hover,.sw-im-earlier-all:hover{background:#f1f5f9;border-color:#cbd5e1;color:#0f172a}
/* Prompt 196：日常会话空白页按阶段动态引导胶囊（极简白底灰框圆角，产出首条消息后自动隐藏） */
.sw-im-starters{margin:14px auto 0;max-width:560px;display:flex;flex-wrap:wrap;justify-content:center;gap:8px}
.sw-im-starter{display:inline-flex;align-items:center;padding:6px 12px;border:1px solid #e2e8f0;border-radius:999px;background:#fff;color:#334155;font:inherit;font-size:12.5px;line-height:1.45;cursor:pointer;text-align:left;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sw-im-starter:hover:not(:disabled){background:#f8fafc;border-color:#cbd5e1;color:#0f172a}
.sw-im-starter:disabled{opacity:.55;cursor:default}
.sw-im-msg{display:flex;flex-direction:column;max-width:100%;min-width:0;flex-shrink:0}
.sw-im-msg.is-user{align-items:flex-end}
.sw-im-msg.is-ai{align-items:flex-start}
.sw-im-ububble{max-width:78%;background:rgba(15,23,42,.045);border:none;color:#0f172a;border-radius:14px;padding:9px 13px;font-size:13.5px;line-height:1.65;white-space:pre-wrap;word-break:break-word}
/* Prompt 241：消息附件卡片（类型徽章不挤压 + 完整 2 行文件名 + 体积/提示 + 定位按钮） */
.sw-im-ufiles{display:flex;flex-direction:column;gap:6px;margin-top:6px;width:100%;min-width:0;white-space:normal}
.sw-im-ufiles:first-child{margin-top:0}
.sw-im-ufile{display:flex;align-items:center;gap:6px;width:100%;max-width:100%;min-width:0;padding:6px 8px;border-radius:10px;border:1px solid #e2e8f0;background:#fff;color:#0f172a;transition:background .12s ease,border-color .12s ease}
.sw-im-ufile:hover:not(.is-missing){background:#f8fafc;border-color:#cbd5e1}
.sw-im-ufile.is-missing{opacity:.72;background:#f8fafc;border-style:dashed}
.sw-im-ufile-main{flex:1;min-width:0;display:flex;align-items:center;gap:8px;border:none;background:transparent;padding:0;margin:0;text-align:left;color:inherit;font:inherit;cursor:pointer}
.sw-im-ufile-main:disabled{cursor:not-allowed}
.sw-im-fbadge{flex:none;min-width:38px;height:26px;padding:0 6px;border-radius:6px;border:1px solid #e2e8f0;background:#f1f5f9;color:var(--sw-ink2,#475569);display:inline-flex;align-items:center;justify-content:center;font-size:10.5px;font-weight:700;letter-spacing:.02em;line-height:1;white-space:nowrap}
.sw-im-fbadge.is-blue{background:#eff6ff;border-color:#dbeafe;color:#1d4ed8}
.sw-im-fbadge.is-green{background:#f0fdf4;border-color:#dcfce7;color:#15803d}
.sw-im-fbadge.is-red{background:#fef2f2;border-color:#fee2e2;color:#b91c1c}
.sw-im-fbadge.is-cyan{background:#ecfeff;border-color:#cffafe;color:#0e7490}
.sw-im-fbadge.is-neutral{background:#f1f5f9;border-color:#e2e8f0;color:var(--sw-ink2,#475569)}
.sw-im-fbadge.is-mini{min-width:28px;height:18px;padding:0 5px;border-radius:4px;font-size:9.5px}
.sw-im-ufile-info{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.sw-im-ufile-name{font-size:12.5px;font-weight:500;line-height:1.38;color:#0f172a;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word;overflow-wrap:anywhere}
.sw-im-ufile-meta{font-size:12px;line-height:1.35;color:var(--sw-mut,#64748b);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-im-ufile-loc{flex:none;width:26px;height:26px;border:none;border-radius:6px;background:transparent;color:var(--sw-mut,#64748b);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;transition:background .12s ease,color .12s ease}
.sw-im-ufile-loc:hover{background:#e2e8f0;color:#0f172a}
.sw-im-aibody{width:100%;color:#0f172a;font-size:13.5px;line-height:1.7}
.sw-im-aibody .sw-md{font-size:13.5px;line-height:1.7;color:#0f172a;gap:7px}
.sw-im-aibody .sw-md-p{text-align:left;text-justify:auto;margin:0}
.sw-im-aibody .sw-md-h{font-weight:600;line-height:1.45;margin-top:4px;color:#0f172a}
.sw-im-aibody .sw-md-h1{font-size:15px}
.sw-im-aibody .sw-md-h2{font-size:14.5px}
.sw-im-aibody .sw-md-h3,.sw-im-aibody .sw-md-h4,.sw-im-aibody .sw-md-h5,.sw-im-aibody .sw-md-h6{font-size:14px}
.sw-im-aibody .sw-md ul,.sw-im-aibody .sw-md ol{margin:0;padding-left:20px;font-size:13.5px;line-height:1.7}
.sw-im-aibody .sw-md-code{font-family:var(--sw-font-mono);font-size:12.5px;line-height:1.6;padding:9px 11px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0}
.sw-im-aibody .sw-md code{font-family:var(--sw-font-mono);font-size:12.5px;padding:1px 5px;border-radius:4px;background:#f1f5f9;color:#0f172a}
.sw-im-aibody .sw-md .sw-md-code code,.sw-im-aibody .sw-md pre code{padding:0;border-radius:0;background:transparent;color:inherit;font-size:inherit}
.sw-im-aibody .sw-md p{margin:0 0 8px}
.sw-im-aibody .sw-md p:last-child{margin-bottom:0}
/* Prompt 187：极简单行可折叠告警条（默认折叠，仅 critical 标红） */
.sw-im-alertbar{width:100%;border:1px solid #e2e8f0;border-radius:10px;background:#f8fafc;overflow:hidden;font-size:12px;color:#334155;flex-shrink:0}
.sw-im-alertbar.is-crit{border-color:#fecaca;background:#fef2f2}
.sw-im-alertbar.is-warn{border-color:#fde68a;background:#fffbeb}
.sw-im-alert-hd{display:flex;align-items:center;gap:7px;min-height:32px;padding:5px 10px}
.sw-im-alert-dot{width:6px;height:6px;border-radius:999px;flex:none;background:#64748b}
.sw-im-alertbar.is-crit .sw-im-alert-dot{background:#dc2626}
.sw-im-alertbar.is-warn .sw-im-alert-dot{background:#d97706}
.sw-im-alert-sum{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#334155;font-size:12px;line-height:1.4}
.sw-im-alertbar.is-crit .sw-im-alert-sum{color:#991b1b}
.sw-im-alertbar.is-warn .sw-im-alert-sum{color:#92400e}
.sw-im-alert-acts{display:inline-flex;align-items:center;gap:8px;flex:none}
.sw-im-alert-btn{border:none;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12px;cursor:pointer;padding:1px 3px;border-radius:4px;white-space:nowrap;transition:background .12s ease,color .12s ease}
.sw-im-alert-btn:hover{background:rgba(15,23,42,.06);color:#0f172a}
.sw-im-alert-btn.is-danger{color:#dc2626;font-weight:500}
.sw-im-alert-btn.is-danger:hover{background:#fee2e2;color:#b91c1c}
.sw-im-alert-body{padding:8px 12px 10px;border-top:1px solid rgba(15,23,42,.08);background:#fff;min-width:0;overflow-x:auto}
.sw-im-alert-body .sw-md-code{max-height:240px;overflow:auto;white-space:pre-wrap;word-break:break-word}
/* Prompt 193 / Prompt 563：执行过程无框柔底可折叠条（默认折叠，hover 微亮） */
.sw-im-proc{width:100%;border:1px solid transparent;border-radius:10px;background:rgba(15,23,42,.035);overflow:hidden;font-size:12px;color:var(--sw-ink2,#475569);margin-bottom:6px;flex-shrink:0;transition:background .12s ease}
.sw-im-proc-hd{width:100%;border:none;background:transparent;display:flex;align-items:center;gap:7px;min-height:32px;padding:6px 10px;cursor:pointer;text-align:left;font:inherit;font-size:12px;color:var(--sw-ink2,#475569);transition:background .12s ease,color .12s ease}
.sw-im-proc-hd:hover{background:rgba(15,23,42,.04);color:#0f172a}
.sw-im-proc-dot{width:6px;height:6px;border-radius:999px;flex:none;background:#64748b}
.sw-im-proc-dot.is-err{background:#dc2626}
.sw-im-proc-dot.is-run{background:#2563eb;animation:sw-im-pulse 1.4s ease-in-out infinite}
.sw-im-proc-dot.is-run.is-err{background:#dc2626}
.sw-im-proc-sum{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.45;font-weight:500}
.sw-im-proc-tog{flex:none;font-size:12px;color:var(--sw-ink2,#475569);white-space:nowrap}
.sw-im-proc-body{padding:8px 12px 10px;border-top:1px solid var(--sw-hairline);background:transparent;display:flex;flex-direction:column;gap:8px}
.sw-im-proc-step{display:flex;flex-direction:column;gap:4px}
.sw-im-proc-tools{display:flex;flex-wrap:wrap;gap:6px}
.sw-im-proc-tool{display:inline-flex;align-items:center;gap:4px;max-width:100%;min-width:0;padding:2px 8px;border-radius:999px;border:1px solid transparent;background:rgba(15,23,42,.045);font-size:12px;line-height:1.45;color:#334155}
.sw-im-proc-tool.is-err{border-color:#fecaca;background:#fef2f2;color:#b91c1c}
.sw-im-proc-mark{font-weight:600;color:#15803d}
.sw-im-proc-tool.is-err .sw-im-proc-mark{color:#dc2626}
.sw-im-proc-brief{color:var(--sw-mut,#64748b);font-size:12px;max-width:320px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-im-proc-txt{font-size:12.5px;line-height:1.55;color:var(--sw-ink2,#475569);white-space:pre-wrap;word-break:break-word;padding-left:2px}
.sw-im-proc-livefoot{display:flex;align-items:center;gap:6px;padding-top:4px;border-top:1px dashed var(--sw-hairline);font-size:12px;line-height:1.45;color:var(--sw-ink2,#475569)}
/* Prompt 405：思考过程折叠块与工具入参/返回原地展开详情卡 */
.sw-im-think{width:100%;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc;margin-bottom:4px;overflow:hidden;box-sizing:border-box;flex-shrink:0}
.sw-im-think-sum{list-style:none;display:flex;align-items:center;gap:6px;padding:5px 9px;cursor:pointer;font-size:12px;font-weight:500;color:var(--sw-ink2,#475569);user-select:none;transition:background .12s ease,color .12s ease}
.sw-im-think-sum::-webkit-details-marker{display:none}
.sw-im-think-sum:hover{background:#f1f5f9;color:#0f172a}
.sw-im-think-ico{display:inline-block;font-size:12px;line-height:1;transition:transform .14s ease}
.sw-im-think[open] .sw-im-think-ico{transform:rotate(90deg)}
.sw-im-think-body{padding:7px 10px 9px;border-top:1px solid #e2e8f0;background:#ffffff;color:var(--sw-ink2,#475569);font-size:12px;line-height:1.6;font-style:italic;white-space:pre-wrap;word-break:break-word;max-height:280px;overflow-y:auto}
.sw-im-tool-det{display:inline-block;max-width:100%}
.sw-im-tool-det[open]{flex:0 0 100%;width:100%}
.sw-im-tool-det>summary{list-style:none}
.sw-im-tool-det>summary::-webkit-details-marker{display:none}
.sw-im-proc-tool.is-clickable{cursor:pointer;user-select:none;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sw-im-proc-tool.is-clickable:hover{background:#f1f5f9;border-color:#cbd5e1;color:#0f172a}
.sw-im-proc-tool.is-clickable.is-err:hover{background:#fee2e2;border-color:#fca5a5;color:#991b1b}
.sw-im-tool-pill-dur{color:var(--sw-mut,#64748b);font-size:12px;font-variant-numeric:tabular-nums}
.sw-im-tool-caret{font-size:12px;line-height:1;color:var(--sw-mut,#64748b);transition:transform .14s ease}
.sw-im-tool-det[open] .sw-im-tool-caret{transform:rotate(180deg)}
.sw-im-tool-card{margin-top:6px;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc;display:flex;flex-direction:column;gap:8px;box-sizing:border-box}
.sw-im-tool-card-hd{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;font-size:12px}
.sw-im-tool-name{font-family:var(--sw-font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12px;font-weight:600;color:#0f172a;background:#e2e8f0;padding:1px 6px;border-radius:5px}
.sw-im-tool-stat{font-size:12px;font-weight:500;padding:1px 6px;border-radius:999px}
.sw-im-tool-stat.is-ok{background:#ecfdf5;color:#047857}
.sw-im-tool-stat.is-err{background:#fef2f2;color:#b91c1c}
.sw-im-tool-dur{font-size:12px;color:var(--sw-ink2,#475569);font-variant-numeric:tabular-nums}
.sw-im-tool-sec{display:flex;flex-direction:column;gap:4px}
.sw-im-tool-lbl{font-size:12px;font-weight:600;color:var(--sw-ink2,#475569)}
.sw-im-tool-code{margin:0;padding:7px 9px;border:1px solid #e2e8f0;border-radius:6px;background:#ffffff;color:#1e293b;font-family:var(--sw-font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-word;max-height:240px;overflow-y:auto}
.sw-im-tool-code.is-compact{max-height:none;overflow:visible}
.sw-im-arg-list{display:flex;flex-direction:column;gap:4px;padding:7px 9px;border:1px solid #e2e8f0;border-radius:6px;background:#ffffff}
.sw-im-arg-list.is-modal{border:none;border-top:1px solid #e2e8f0;border-radius:0;padding:8px 12px}
.sw-im-arg-row{display:flex;align-items:baseline;gap:8px;font-size:12px;line-height:1.5;min-width:0}
.sw-im-arg-row.is-multi{flex-direction:column;align-items:stretch;gap:3px}
.sw-im-arg-k{flex:none;min-width:52px;color:var(--sw-ink2,#475569);font-weight:600;white-space:nowrap}
.sw-im-arg-v{flex:1;min-width:0;color:#0f172a;word-break:break-word;font-family:var(--sw-font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12px}
.sw-im-arg-v.is-multi{padding:5px 7px;border-radius:5px;background:#f8fafc;border:1px solid #e2e8f0;white-space:pre-wrap}
.sw-im-arg-raw{margin-top:4px}
.sw-im-arg-raw-sum{font-size:12px;color:#2563eb;cursor:pointer;user-select:none;display:inline-flex;align-items:center;gap:4px}
.sw-im-arg-raw-sum:hover{color:#1d4ed8;text-decoration:underline}
.sw-im-arg-raw .sw-im-tool-code{margin-top:5px}
.sw-im-tool-preview{display:flex;flex-direction:column;gap:6px;padding:7px 9px;border:1px solid #e2e8f0;border-radius:6px;background:#ffffff}
.sw-im-tool-preview-txt{margin:0;color:#1e293b;font-family:var(--sw-font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12px;line-height:1.55;white-space:pre-wrap;word-break:break-word}
.sw-im-tool-preview-bar{display:flex;align-items:center;justify-content:flex-start}
.sw-im-tool-more{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 11px;border:1px solid #bfdbfe;border-radius:7px;background:#eff6ff;color:#1d4ed8;font:inherit;font-size:12px;font-weight:500;cursor:pointer;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sw-im-tool-more:hover{background:#dbeafe;border-color:#93c5fd;color:#1e40af}
.sw-sheet.sw-im-tool-sheet{width:min(1040px,95vw);height:min(86vh,840px);max-height:92vh}
.sw-sheet.sw-im-tool-sheet>.sw-sheet-b{display:flex;flex-direction:column;gap:10px;min-height:0;overflow:hidden;padding:14px 18px}
.sw-im-tool-modal-meta{flex:none;display:flex;align-items:center;flex-wrap:wrap;gap:8px;font-size:12px}
.sw-im-tool-modal-pill{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:999px;background:#f1f5f9;color:#334155;font-size:12px;font-variant-numeric:tabular-nums}
.sw-im-tool-modal-args{flex:none;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc;overflow:hidden}
.sw-im-tool-modal-args-sum{padding:7px 12px;font-size:12.5px;font-weight:600;color:#334155;cursor:pointer;user-select:none}
.sw-im-tool-modal-args-sum:hover{background:#f1f5f9;color:#0f172a}
.sw-im-tool-modal-body{flex:1;min-height:0;display:flex;flex-direction:column;border:1px solid #e2e8f0;border-radius:8px;background:#ffffff;overflow:hidden}
.sw-im-tool-modal-pre{flex:1;min-height:0;margin:0;padding:12px 14px;overflow:auto;color:#0f172a;font-family:var(--sw-font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12.5px;line-height:1.6;white-space:pre-wrap;word-break:break-word;box-sizing:border-box}
.sw-im-tool-modal-state{padding:28px 16px;text-align:center;color:var(--sw-ink2,#475569);font-size:13px}
.sw-im-tool-modal-errwrap{flex:1;min-height:0;display:flex;flex-direction:column}
.sw-im-tool-modal-err{flex:none;padding:10px 14px;background:#fef2f2;border-bottom:1px solid #fecaca;color:#b91c1c;font-size:12.5px;line-height:1.5}
.sw-im-tool-modal-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;width:100%}
.sw-im-ai-acts{margin-top:6px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:12px;color:var(--sw-ink2,#475569)}
.sw-im-ai-act{border:none;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12px;padding:0;cursor:pointer;display:inline-flex;align-items:center;gap:3px;transition:color .12s ease}
.sw-im-ai-act:hover{color:#0f172a}
.sw-im-ai-act.is-pri{color:#2563eb}
.sw-im-ai-act.is-pri:hover{color:#1d4ed8}
.sw-im-ai-act.is-danger{color:#dc2626}
.sw-im-ai-act.is-danger:hover{color:#b91c1c}
.sw-im-ai-model{color:var(--sw-mut,#64748b);font-size:12px;line-height:1.4;user-select:text;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:260px}
.sw-im-thinking{display:inline-flex;align-items:center;gap:7px;padding:4px 2px;font-size:12.5px;color:var(--sw-ink2,#475569);line-height:1.5;flex-shrink:0;max-width:100%;min-width:0}
.sw-im-thinking.is-clickable{width:100%;display:flex;align-items:center;gap:7px;min-height:32px;padding:6px 10px;border:1px solid transparent;border-radius:10px;background:rgba(15,23,42,.035);font:inherit;font-size:12.5px;color:var(--sw-ink2,#475569);cursor:pointer;text-align:left;transition:background .12s ease,color .12s ease,border-color .12s ease}
.sw-im-thinking.is-clickable:hover{background:rgba(15,23,42,.06);color:#0f172a}
.sw-im-thinking.is-clickable.is-inline{background:transparent;border-color:transparent;padding:4px 6px;min-height:28px;border-radius:8px}
.sw-im-thinking.is-clickable.is-inline:hover{background:rgba(15,23,42,.045);color:#0f172a}
.sw-im-thinking-txt{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-im-thinking-tog{flex:none;margin-left:auto;font-size:12px;color:var(--sw-ink2,#475569);white-space:nowrap}
.sw-im-thinking.is-clickable:hover .sw-im-thinking-tog{color:#0f172a}
.sw-im-thinking-card{width:100%;border:1px solid transparent;border-radius:10px;background:rgba(15,23,42,.035);overflow:hidden;flex-shrink:0;min-width:0;transition:background .12s ease}
.sw-im-thinking-card>.sw-im-thinking.is-clickable{background:transparent;border:none;border-radius:0}
.sw-im-thinking-card>.sw-im-thinking.is-clickable:hover{background:rgba(15,23,42,.04);color:#0f172a}
.sw-im-thinking-dot{width:6px;height:6px;border-radius:999px;background:#2563eb;flex:none;animation:sw-im-pulse 1.4s ease-in-out infinite}
.sw-im-err{padding:10px 12px;border-radius:10px;border:1px solid #fecaca;background:#fef2f2;color:#991b1b;font-size:12.5px;line-height:1.55;white-space:pre-wrap;word-break:break-word;flex-shrink:0}
.sw-im-err.is-model-card{display:flex;flex-direction:column;gap:6px;white-space:normal}
.sw-im-err-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.sw-im-err-hd-l{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}
.sw-im-err-badge{flex:none;display:inline-flex;align-items:center;padding:1px 8px;border-radius:999px;background:#dc2626;color:#ffffff;font-size:12px;font-weight:600;line-height:1.45;letter-spacing:.01em}
.sw-im-err-title{font-size:13px;font-weight:600;color:#991b1b;line-height:1.45}
.sw-im-err-act{flex:none;height:24px;padding:0 10px;border-radius:6px;border:1px solid #f87171;background:#ffffff;color:#b91c1c;font:inherit;font-size:12px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sw-im-err-act:hover{background:#fee2e2;border-color:#dc2626;color:#991b1b}
.sw-im-err-advice{font-size:12.5px;line-height:1.55;color:#7f1d1d}
.sw-im-err-detail,.sw-im-err-detail-sum{font-size:12px;line-height:1.5;color:var(--sw-mut,#64748b);word-break:break-word;user-select:text}
.sw-im-err-details{margin-top:1px}
.sw-im-err-detail-sum{cursor:pointer}
.sw-im-err-detail-sum:hover{color:var(--sw-ink2,#475569)}
.sw-im-err-detail-pre{margin:5px 0 0;padding:7px 9px;border-radius:7px;background:rgba(220,38,38,.05);border:1px solid rgba(220,38,38,.16);color:#7f1d1d;font-family:var(--sw-font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-word;max-height:160px;overflow:auto;user-select:text}

/* 「存入节点补充」轻量内联目标节点选择器 */
.sw-im-savepop{margin-top:6px;display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;padding:5px 8px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc;font-size:12px;color:#0f172a}
.sw-im-savepop select{height:24px;max-width:220px;border:1px solid #e2e8f0;border-radius:6px;background:#fff;color:#0f172a;font:inherit;font-size:12px;padding:0 6px;outline:none}
.sw-im-savepop .sw-uisel-btn{height:24px;min-height:24px;max-width:220px;font-size:12px;padding:0 7px}
.sw-im-uisel-menu{z-index:11530}
.sw-im-savepop-btn{height:24px;padding:0 9px;border:none;border-radius:6px;background:#2563eb;color:#fff;font:inherit;font-size:12px;cursor:pointer}
.sw-im-savepop-btn:disabled{opacity:.55;cursor:default}
.sw-im-savepop-cancel{height:24px;padding:0 6px;border:none;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12px;cursor:pointer}

/* DSH 原生同款一体化圆角输入区（无内部分割横线） */
.sw-im-comp-wrap{flex:none;padding:6px 16px 10px}
.sw-im-comp{border-radius:20px;border:1px solid var(--sw-hairline);background:var(--sw-soft,#f8fafc);box-shadow:none;padding:10px 12px 8px;display:flex;flex-direction:column;gap:6px;transition:border-color .15s ease,box-shadow .15s ease,background-color .15s ease}
.sw-im-comp:focus-within{border-color:#93c5fd;background:#fff;box-shadow:0 2px 12px rgba(37,99,235,.08)}
.sw-im-comp.is-dragover{border-color:#2563eb;background:#f8fbff;box-shadow:0 0 0 3px rgba(37,99,235,.12)}
.sw-im-staged{display:flex;flex-wrap:wrap;gap:6px}
.sw-im-pill{display:inline-flex;align-items:center;gap:4px;padding:3px 7px 3px 4px;border-radius:8px;border:1px solid #e2e8f0;background:#f8fafc;color:#0f172a;font-size:12px;max-width:min(340px,100%);transition:background .12s ease,border-color .12s ease}
.sw-im-pill:hover{background:#f1f5f9;border-color:#cbd5e1}
.sw-im-pill-body{flex:1;min-width:0;display:inline-flex;align-items:center;gap:5px;border:none;background:transparent;padding:0;margin:0;color:inherit;font:inherit;cursor:pointer;text-align:left}
.sw-im-pill-n{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.sw-im-pill-x{border:none;background:transparent;color:var(--sw-mut,#64748b);font-size:14px;line-height:1;cursor:pointer;padding:0 2px;flex:none;border-radius:4px;transition:background .12s ease,color .12s ease}
.sw-im-pill-x:hover{color:#dc2626;background:rgba(220,38,38,.08)}
.sw-im-ta{width:100%;min-height:24px;max-height:140px;border:none;outline:none;resize:none;background:transparent;color:#0f172a;font:inherit;font-size:13.5px;line-height:1.55;padding:0 2px;overflow-y:auto}
.sw-im-ta::placeholder{color:var(--sw-mut,#64748b)}
.sw-im-comp-bar{display:flex;align-items:center;justify-content:space-between;gap:8px}
.sw-im-comp-l{display:flex;align-items:center;gap:6px;min-width:0}
.sw-im-plus{width:28px;height:28px;flex:none;border-radius:999px;border:1px solid #e2e8f0;background:#fff;color:#0f172a;font-size:16px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;transition:background .12s ease,border-color .12s ease}
.sw-im-plus:hover{background:#f3f4f6;border-color:#cbd5e1}
.sw-im-attach{width:28px;height:28px;flex:none;border-radius:999px;border:1px solid #e2e8f0;background:#fff;color:var(--sw-ink2,#475569);line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sw-im-attach:hover:not(:disabled){background:#f3f4f6;border-color:#cbd5e1;color:#0f172a}
.sw-im-attach:disabled{opacity:.5;cursor:default}
.sw-im-send{width:28px;height:28px;flex:none;border-radius:999px;border:none;background:#2563eb;color:#fff;font-size:15px;font-weight:600;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;transition:background .15s ease,transform .1s ease}
.sw-im-send:hover:not(:disabled){background:#1d4ed8}
.sw-im-send:active:not(:disabled){transform:scale(.94)}
.sw-im-send:disabled{background:#bfdbfe;color:#fff;cursor:default}
.sw-im-stop{width:28px;height:28px;flex:none;border-radius:999px;border:1px solid #dc2626;background:#dc2626;color:#fff;font-size:12px;font-weight:700;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;box-shadow:none;transition:background .15s ease,border-color .15s ease,transform .1s ease}
.sw-im-stop:hover:not(:disabled){background:#b91c1c;border-color:#b91c1c}
.sw-im-stop:active:not(:disabled){transform:scale(.94)}
.sw-im-stop:disabled{background:#fca5a5;border-color:#fca5a5;color:#fff;cursor:default}

/* 纯白 Portal 菜单（+ 号浮层 & 项目附件快选） */
.sw-im-portal{position:fixed;z-index:11500;min-width:176px;background:#fff;border:1px solid #e2e8f0;border-radius:10px;box-shadow:0 12px 32px rgba(15,23,42,.14),0 2px 6px rgba(15,23,42,.05);padding:4px;display:flex;flex-direction:column;gap:2px;font-family:var(--sw-font-sans)}
.sw-im-portal-item{display:flex;align-items:center;gap:8px;width:100%;border:none;background:transparent;color:#0f172a;font:inherit;font-size:12.5px;padding:7px 9px;border-radius:7px;cursor:pointer;text-align:left;white-space:nowrap}
.sw-im-portal-item:hover{background:#f3f4f6}
.sw-im-portal-item svg{flex:none;color:var(--sw-ink2,#475569)}
.sw-im-libpop{position:fixed;z-index:11510;width:min(340px,88vw);max-height:340px;background:#fff;border:1px solid #e2e8f0;border-radius:10px;box-shadow:0 12px 32px rgba(15,23,42,.16);display:flex;flex-direction:column;overflow:hidden;font-family:var(--sw-font-sans)}
.sw-mep-layer.is-in-im{z-index:11520}
.sw-im-libpop-hd{padding:8px 10px;border-bottom:1px solid #e2e8f0;display:flex;align-items:center;justify-content:space-between;font-size:12.5px;font-weight:600;color:#0f172a}
.sw-im-hd-x{width:22px;height:22px;border:none;border-radius:5px;background:transparent;color:var(--sw-ink2,#475569);font-size:15px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0}
.sw-im-hd-x:hover{background:#f1f5f9;color:#0f172a}
.sw-im-libpop-srch{padding:6px 8px;border-bottom:1px solid #f1f5f9}
.sw-im-libpop-srch input{width:100%;height:26px;padding:0 8px;border:1px solid #e2e8f0;border-radius:6px;background:#f8fafc;color:#0f172a;font:inherit;font-size:12px;outline:none;box-sizing:border-box}
.sw-im-libpop-srch input:focus{border-color:#94a3b8;background:#fff}
.sw-im-libpop-list{flex:1;min-height:0;overflow-y:auto;padding:4px}
.sw-im-libpop-row{display:flex;align-items:center;gap:7px;padding:6px 8px;border-radius:6px;cursor:pointer;font-size:12px;color:#0f172a}
.sw-im-libpop-row:hover{background:#f8fafc}
.sw-im-libpop-row span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* 极简无框模型触发器（复用 ModelEffortPicker，28px 与 +/-/发送同轴对齐） */
.sw-mep-trigger.is-borderless{border:none;background:transparent;height:28px;min-height:28px;padding:0 6px;border-radius:6px;color:var(--sw-ink2,#475569);font-size:12.5px;line-height:1;box-shadow:none;gap:5px}
.sw-mep-trigger.is-borderless:hover:not(:disabled),.sw-mep-trigger.is-borderless.is-open{background:#f3f4f6;color:#0f172a;border:none}
.sw-mep-trigger.is-borderless .sw-mep-t-model,.sw-mep-trigger.is-borderless .sw-mep-t-dot,.sw-mep-trigger.is-borderless .sw-mep-t-eff,.sw-mep-trigger.is-borderless .sw-mep-t-caret{font-size:12.5px;line-height:1;display:inline-flex;align-items:center}
.sw-mep-trigger.is-borderless .sw-mep-t-model,.sw-mep-trigger.is-borderless .sw-mep-t-eff{color:inherit;font-weight:500}
.sw-mep-trigger.is-borderless .sw-mep-t-caret{justify-content:center}

/* 输入框正下方极简居中单行状态栏（无数据时自动隐藏不占位） */
.sw-im-metrics{flex:none;display:flex;align-items:center;justify-content:center;gap:4px 14px;flex-wrap:wrap;padding:0 14px 9px;margin-top:-4px;font-size:12px;color:var(--sw-ink2,#475569);line-height:1.4;font-variant-numeric:tabular-nums}
.sw-im-metric{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.sw-im-metric-tok{cursor:default;transition:color .12s ease}
.sw-im-metric-tok:hover{color:#0f172a}
.sw-im-metric-btn{border:none;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12px;padding:1px 4px;border-radius:5px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.sw-im-metric-btn:hover{background:#f3f4f6;color:#0f172a}
/* Prompt 214：日常会话高上下文轻提醒按钮（>=200k tok 时紧随 tok 展示，低干扰无阴影） */
.sw-im-ctx-btn{border:1px solid #cbd5e1;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12px;line-height:1.35;padding:1px 8px;border-radius:999px;cursor:pointer;display:inline-flex;align-items:center;white-space:nowrap;box-shadow:none;transition:color .12s ease,border-color .12s ease,background-color .12s ease}
.sw-im-ctx-btn:hover{color:#2563eb;border-color:#93c5fd;background:#eff6ff}

/* Prompt 178 / Prompt 182 / Prompt 202 / Prompt 216：蓝底白字全视口自由拖动「工作台助手」悬浮胶囊（符合全站主蓝 #2563eb，默认左下角） */
.sw-im-fab{position:fixed;left:20px;bottom:calc(24px + env(safe-area-inset-bottom, 0px));height:48px;min-width:148px;padding:0 22px;border-radius:999px;background:#2563eb;border:1px solid #2563eb;box-shadow:0 8px 24px rgba(37,99,235,.32),0 2px 6px rgba(15,23,42,.10);color:#fff;font-family:var(--sw-font-sans);font-size:15.5px;font-weight:600;line-height:1;display:inline-flex;align-items:center;justify-content:center;gap:8px;white-space:nowrap;cursor:grab;user-select:none;-webkit-user-select:none;touch-action:none;z-index:11200;box-sizing:border-box}
.sw-im-fab:not(.is-dragging){transition:background-color .15s ease,border-color .15s ease,box-shadow .15s ease,opacity .18s ease,transform .18s ease}
.sw-im-fab:hover:not(.is-dragging){background:#1d4ed8;border-color:#1d4ed8;box-shadow:0 8px 24px rgba(29,78,216,.34);color:#fff}
.sw-im-fab.is-dragging{cursor:grabbing;background:#1d4ed8;border-color:#1d4ed8;box-shadow:0 10px 28px rgba(29,78,216,.38);transition:none}
.sw-im-fab.is-hidden{opacity:0;transform:scale(.86);pointer-events:none}
.sw-im-fab-lbl{font-size:15.5px;font-weight:600;line-height:1;letter-spacing:.2px}
.sw-im-fab-badge{position:absolute;top:-5px;right:-4px;min-width:20px;height:20px;padding:0 6px;border-radius:999px;background:#dc2626;color:#fff;border:1.5px solid #fff;font-size:12px;font-weight:600;line-height:17px;display:inline-flex;align-items:center;justify-content:center;font-variant-numeric:tabular-nums;box-sizing:border-box;pointer-events:none}
.sw-im-fab-dot{width:8px;height:8px;border-radius:999px;background:#4ade80;box-shadow:0 0 0 2px rgba(74,222,128,.28);flex:none;box-sizing:border-box;pointer-events:none;animation:sw-im-pulse 1.6s ease-in-out infinite}
.sw-im-fab.is-approval-pulse:not(.is-dragging):not(.is-hidden){background:#d97706;border-color:#d97706;animation:sw-im-appr-bounce 1.35s ease-in-out infinite}
.sw-im-fab.is-approval-pulse:hover:not(.is-dragging){background:#b45309;border-color:#b45309}
.sw-im-fab-badge.is-approval{background:#dc2626;color:#fff}
.sw-im-fab.is-running-pulse:not(.is-dragging):not(.is-hidden){animation:sw-im-run-glow 2s ease-in-out infinite}
@keyframes sw-im-run-glow{0%,100%{box-shadow:0 8px 24px rgba(37,99,235,.34),0 0 0 0 rgba(34,197,94,.48)}50%{box-shadow:0 8px 26px rgba(37,99,235,.40),0 0 0 7px rgba(34,197,94,0)}}
@media (max-width:960px),(pointer:coarse){
  .sw-im-fab{height:38px;min-width:0;padding:0 13px;gap:6px;left:12px;bottom:calc(14px + env(safe-area-inset-bottom, 0px));font-size:13px;box-shadow:0 6px 18px rgba(37,99,235,.28),0 2px 5px rgba(15,23,42,.10)}
  .sw-im-fab-lbl{font-size:13px}
  .sw-im-fab svg{width:15px;height:15px;flex:none}
}
@keyframes sw-im-appr-bounce{0%,100%{transform:translateY(0);box-shadow:0 6px 20px rgba(217,119,6,.36),0 0 0 0 rgba(245,158,11,.55)}50%{transform:translateY(-4px);box-shadow:0 10px 24px rgba(217,119,6,.48),0 0 0 8px rgba(245,158,11,0)}}
.sw-tab.is-approval-pulse{border-color:#f59e0b !important;background:#fffbeb !important;color:#92400e !important;animation:sw-tab-appr-glow 1.4s ease-in-out infinite}
.sw-tab-appr{display:inline-flex;align-items:center;height:16px;padding:0 5px;border-radius:999px;background:#f59e0b;color:#fff;font-size:10.5px;font-weight:600;line-height:1;white-space:nowrap;flex:none}
@keyframes sw-tab-appr-glow{0%,100%{box-shadow:0 0 0 0 rgba(245,158,11,.45)}50%{box-shadow:0 0 0 4px rgba(245,158,11,.15)}}

/* 目录树运行中节点轻量步骤副行（无厚重边框） */
.sw-nrow-phase{padding:0 12px 4px 28px;font-size:12px;line-height:1.4;color:var(--sw-ink2,#475569);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none}

/* 手机竖屏（<=768px）与横屏矮手机（<=960px 且 <=520px 高）全屏弹层/贴底菜单开启时自动避让隐藏悬浮胶囊 */
@media (max-width:768px),(max-width:960px) and (max-height:520px){
  body:has(.sw-sheetwrap, .sw-ap-mask, .sw-ap-editmask, .sw-imp-overlay, .sw-rev-suboverlay, .sw-ppt-mask, .sw-bill-mask, .sw-tbl-xlsx-mask, .sw-vnote-mask, .sw-todo-drawer-mask, .sw-ctxmenu, .sw-be-ctx, .sw-ap-ctx) .sw-im-fab{opacity:0;pointer-events:none;transform:translateY(16px)}
}
/* 手机端响应式（<=768px 自动全屏单栏，顶部返回列表，隐藏桌面缩放热区与放大钮；全屏弹层/贴底菜单开启时自动避让隐藏悬浮胶囊） */
@media (max-width:768px){
  body:has(.sw-sheetwrap, .sw-ap-mask, .sw-ap-editmask, .sw-imp-overlay, .sw-rev-suboverlay, .sw-ppt-mask, .sw-bill-mask, .sw-tbl-xlsx-mask, .sw-vnote-mask, .sw-todo-drawer-mask, .sw-ctxmenu, .sw-be-ctx, .sw-ap-ctx) .sw-im-fab{opacity:0;pointer-events:none;transform:translateY(16px)}
  .sw-im-mask,.sw-im-mask.is-pinned{padding:0;pointer-events:auto;background:rgba(15,23,42,.36)}
  .sw-im-modal,.sw-im-modal.is-max{width:100vw !important;height:100dvh !important;max-width:100vw;max-height:100dvh;border-radius:0;border:none;transform:none !important;padding-bottom:env(safe-area-inset-bottom, 0px)}
  .sw-im-rz{display:none}
  .sw-im-side,.sw-im-modal.is-narrow .sw-im-side{width:100%;border-right:none}
  .sw-im-main{display:none}
  .sw-im-modal.is-chat .sw-im-side{display:none}
  .sw-im-modal.is-chat .sw-im-main{display:flex}
  .sw-im-back{display:inline-flex;align-items:center}
  .sw-im-hd{touch-action:auto}
  .sw-im-hd-copy-lbl{display:none}
  .sw-im-winctl-desk{display:none}
  .sw-im-stream{padding:12px 14px 8px}
  .sw-im-comp-wrap{padding:6px 10px 8px}
  .sw-im-metrics{gap:4px 10px;padding:0 10px 8px}
  .sw-im-metric-tok{white-space:normal;text-align:center}
}

/* Prompt 203 / Prompt 214：对话内 uiActions 紧凑跳转钮 */
.sw-im-uiacts{margin-top:8px;width:100%;max-width:100%;min-width:0;box-sizing:border-box;display:flex;flex-wrap:wrap;gap:6px}
.sw-im-uiact{display:inline-flex;align-items:center;height:28px;padding:0 11px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;color:#0f172a;font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sw-im-uiact:hover{background:#f8fafc;border-color:#94a3b8}
.sw-im-uiact.is-pri{background:#2563eb;border-color:#2563eb;color:#fff}
.sw-im-uiact.is-pri:hover{background:#1d4ed8;border-color:#1d4ed8;color:#fff}
.sw-im-uiact.is-soft-pri{background:#eff6ff;border-color:#bfdbfe;color:#1d4ed8}
.sw-im-uiact.is-soft-pri:hover{background:#dbeafe;border-color:#93c5fd;color:#1e40af}
.sw-im-uiact.is-cancel{color:var(--sw-mut,#64748b)}
.sw-im-uiact.is-cancel:hover{background:#fef2f2;border-color:#fecaca;color:#dc2626}
.sw-im-uiact:disabled{opacity:.55;cursor:not-allowed}
.sw-im-confirm-badge{display:inline-block;max-width:100%;height:28px;line-height:26px;padding:0 10px;border-radius:8px;font-size:12px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-sizing:border-box;vertical-align:middle}
.sw-im-confirm-badge.is-confirmed{background:#ecfdf5;border:1px solid #a7f3d0;color:#047857}
.sw-im-confirm-badge.is-cancelled,.sw-im-confirm-badge.is-superseded,.sw-im-confirm-badge.is-expired{background:#f1f5f9;border:1px solid #cbd5e1;color:var(--sw-mut,#64748b)}
.sw-im-confirm-badge.is-error{background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;max-width:260px}
.sw-im-confirm-err-line{padding:5px 8px;border-radius:7px;background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;font-size:12px;line-height:1.45;word-break:break-word}
.sw-im-confirm-card.is-error{border-color:#fecaca;background:#fffafa}
.sw-im-confirm-row.is-error{background:#fffafa}
.sw-im-row-retry{height:24px;padding:0 9px;background:#fef2f2;border-color:#fca5a5;color:#b91c1c;font-size:12px}
.sw-im-row-retry:hover:not(:disabled){background:#fee2e2;border-color:#f87171;color:#991b1b}
.sw-im-row-feedback{height:24px;padding:0 9px;background:#eff6ff;border-color:#93c5fd;color:#1d4ed8;font-size:12px}
.sw-im-row-feedback:hover:not(:disabled){background:#dbeafe;border-color:#60a5fa;color:#1e40af}
.sw-im-confirm-donewrap{flex-basis:100%;width:100%;max-width:100%;min-width:0;box-sizing:border-box;display:flex;flex-direction:column;border:1px solid transparent;border-radius:9px;background:rgba(15,23,42,.03);overflow:hidden}
.sw-im-confirm-donewrap>.sw-im-confirm-donebar{border:none;border-radius:0}
.sw-im-confirm-donewrap.is-open>.sw-im-confirm-donebar{border-bottom:1px solid var(--sw-hairline)}
.sw-im-confirm-donebar{flex-basis:100%;width:100%;max-width:100%;min-width:0;box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;flex-wrap:nowrap;gap:8px;padding:6px 10px;border:1px solid transparent;border-radius:9px;background:rgba(15,23,42,.035)}
.sw-im-confirm-donebar.is-confirmed{background:rgba(15,23,42,.032);border-color:transparent}
.sw-im-confirm-donebar.is-clickable{cursor:pointer;transition:background .12s ease}
.sw-im-confirm-donebar.is-clickable:hover{background:rgba(15,23,42,.055)}
.sw-im-confirm-donebar.is-confirmed.is-clickable:hover{background:rgba(15,23,42,.055)}
.sw-im-confirm-donebar-badge{flex:none;display:inline-flex;align-items:center;height:22px;padding:0 7px;border-radius:6px;font-size:12px;font-weight:600;white-space:nowrap}
.sw-im-confirm-donebar-badge.is-confirmed{background:rgba(16,185,129,.10);color:#059669}
.sw-im-confirm-donebar-badge.is-cancelled,.sw-im-confirm-donebar-badge.is-superseded,.sw-im-confirm-donebar-badge.is-expired{background:rgba(15,23,42,.07);color:var(--sw-ink2,#475569)}
.sw-im-confirm-donebar-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;font-weight:500;color:#1e293b}
.sw-im-confirm-donebar-acts{flex:none;display:inline-flex;align-items:center;gap:6px}
.sw-im-confirm-donebar-acts .sw-im-row-follow{height:24px;padding:0 9px;border-radius:7px;font-size:12px}
.sw-im-confirm-donebar-toggle{flex:none;display:inline-flex;align-items:center;height:24px;padding:0 8px;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--sw-ink2,#475569);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sw-im-confirm-donebar-toggle:hover{background:rgba(15,23,42,.06);border-color:transparent;color:#0f172a}
.sw-im-confirm-donewrap-list{background:transparent}
.sw-im-opt-next{flex-basis:100%;width:100%;max-width:100%;min-width:0;box-sizing:border-box;display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-top:2px;padding:5px 9px;border:1px dashed #cbd5e1;border-radius:8px;background:#fafbfc;font-size:12px}
.sw-im-opt-next-lbl{flex:none;font-size:12px;color:var(--sw-mut,#64748b);user-select:none}
.sw-im-opt-btn{display:inline-flex;align-items:center;height:24px;padding:0 9px;border:1px solid #cbd5e1;border-radius:999px;background:#fff;color:#334155;font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sw-im-opt-btn:hover:not(:disabled){background:#f1f5f9;border-color:#94a3b8;color:#0f172a}
.sw-im-opt-btn:disabled{opacity:.55;cursor:not-allowed}
.sw-im-sys-receipt{width:100%;min-height:22px;line-height:22px;display:flex;align-items:center;justify-content:center;gap:6px;padding:0 8px;font-size:12px;color:var(--sw-mut,#64748b);user-select:none;box-sizing:border-box;flex-shrink:0}
.sw-im-sys-receipt.is-search-active{color:#b45309;font-weight:600}
.sw-im-row-follow{height:28px;padding:0 10px;background:rgba(37,99,235,.08);border:1px solid transparent;color:#1d4ed8;font-size:12px;font-weight:500}
.sw-im-row-follow:hover:not(:disabled){background:rgba(37,99,235,.14);border-color:transparent;color:#1e40af}
.sw-im-expired-wrap{flex-basis:100%;display:flex;flex-direction:column;gap:6px;margin-top:2px}
.sw-im-expired-toggle{align-self:flex-start;display:inline-flex;align-items:center;height:26px;padding:0 10px;border:1px solid #e2e8f0;border-radius:7px;background:#f8fafc;color:var(--sw-mut,#64748b);font:inherit;font-size:12px;font-weight:500;cursor:pointer;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sw-im-expired-toggle:hover{background:#f1f5f9;border-color:#cbd5e1;color:#334155}
.sw-im-expired-list{display:flex;flex-wrap:wrap;gap:6px}
.sw-im-shortcut-list{max-height:240px;overflow-y:auto;display:flex;flex-direction:column;align-items:stretch;gap:4px;padding:6px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc}
.sw-im-shortcut-list .sw-im-uiact{justify-content:flex-start;text-align:left;height:auto;min-height:28px;padding:4px 10px;white-space:normal}
.sw-im-confirm-card{flex-basis:100%;width:100%;max-width:100%;min-width:0;box-sizing:border-box;display:flex;flex-direction:column;gap:6px;padding:8px 10px;border:1px solid #dbeafe;border-radius:9px;background:#f8fafc}
.sw-im-confirm-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.sw-im-confirm-card-title{font-size:12.5px;font-weight:600;color:#0f172a}
.sw-im-confirm-card-list{display:block;width:100%;max-width:100%;min-width:0;max-height:220px;overflow-y:auto;overflow-x:hidden;padding:6px 10px;border:1px solid #e2e8f0;border-radius:7px;background:#fff;box-sizing:border-box}
.sw-im-confirm-card-item{display:block;padding:2px 0;font-size:12px;line-height:1.5;color:#334155;white-space:normal;word-break:break-word}
.sw-im-confirm-card-item+.sw-im-confirm-card-item{border-top:1px dashed #f1f5f9;margin-top:2px;padding-top:3px}
.sw-im-confirm-card-btns{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.sw-im-confirm-group{flex-basis:100%;width:100%;max-width:100%;min-width:0;box-sizing:border-box;display:flex;flex-direction:column;border:1px solid #dbeafe;border-radius:10px;background:#fff;overflow:hidden;box-shadow:0 1px 2px rgba(15,23,42,.04)}
.sw-im-confirm-group-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 11px;background:#f8fafc;border-bottom:1px solid #e2e8f0}
.sw-im-confirm-group-title{font-size:12.5px;font-weight:600;color:#0f172a;line-height:1.4}
.sw-im-confirm-group-acts{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-im-confirm-list{width:100%;max-width:100%;min-width:0;box-sizing:border-box;display:flex;flex-direction:column}
.sw-im-confirm-row{width:100%;max-width:100%;min-width:0;box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px 10px;padding:7px 11px;border-bottom:1px solid #f1f5f9;transition:background .12s ease}
.sw-im-confirm-row:last-child{border-bottom:none}
.sw-im-confirm-row:hover{background:#f8fafc}
.sw-im-confirm-row-main{flex:1;min-width:0;display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.sw-im-confirm-row-main.is-clickable{cursor:pointer}
.sw-im-confirm-idx{flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:24px;height:20px;padding:0 5px;border-radius:6px;background:#f1f5f9;color:var(--sw-ink2,#475569);font-size:12px;font-weight:600;font-variant-numeric:tabular-nums}
.sw-im-confirm-row-title{flex:1;min-width:120px;font-size:12.5px;line-height:1.45;color:#1e293b;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.sw-im-confirm-row-acts{flex:none;display:inline-flex;align-items:center;flex-wrap:wrap;gap:5px;margin-left:auto}
.sw-im-row-ok{height:26px;padding:0 9px;background:#eff6ff;border-color:#bfdbfe;color:#1d4ed8;font-size:12px}
.sw-im-row-ok:hover:not(:disabled){background:#dbeafe;border-color:#93c5fd;color:#1e40af}
.sw-im-row-toggle{height:24px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:var(--sw-ink2,#475569);font-size:12px;font-weight:500}
.sw-im-row-toggle:hover{background:#f1f5f9;border-color:#94a3b8;color:#0f172a}
.sw-im-confirm-row-acts .sw-im-uiact.is-cancel{height:26px;padding:0 9px;font-size:12px}
.sw-im-confirm-row-acts .sw-im-confirm-badge{height:24px;line-height:22px;padding:0 8px;font-size:12px}
.sw-im-confirm-row-acts .sw-im-row-follow{height:24px;padding:0 8px;border-radius:7px;font-size:12px}
.sw-im-confirm-row-details{flex:0 0 calc(100% - 31px);width:calc(100% - 31px);max-width:calc(100% - 31px);min-width:0;margin:4px 0 2px 31px;box-sizing:border-box}
.sw-im-confirm-sublist{flex:0 0 calc(100% - 31px);width:calc(100% - 31px);max-width:calc(100% - 31px);min-width:0;margin:5px 0 2px 31px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc;overflow:hidden;box-sizing:border-box}
.sw-im-confirm-donewrap>.sw-im-confirm-sublist{flex:none;width:100%;max-width:100%;margin:0;border:none;border-radius:0;background:transparent}
.sw-im-confirm-card>.sw-im-confirm-sublist{flex:none;width:100%;max-width:100%;margin:2px 0 0;background:#fff}
.sw-im-confirm-subrow{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 10px;border-bottom:1px solid var(--sw-hairline);min-width:0;box-sizing:border-box;transition:background .12s ease}
.sw-im-confirm-subrow:last-child{border-bottom:none}
.sw-im-confirm-subrow:hover{background:#f1f5f9}
.sw-im-confirm-subrow-main{flex:1;min-width:0;display:flex;align-items:baseline;gap:5px;overflow:hidden;white-space:nowrap}
.sw-im-confirm-subidx{flex:none;font-size:12px;font-weight:600;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums}
.sw-im-confirm-subtitle{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;font-weight:500;color:#1e293b}
.sw-im-confirm-subsum{flex:0 10 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--sw-mut,#64748b)}
.sw-im-confirm-subrow-acts{flex:none;display:inline-flex;align-items:center;gap:5px;margin-left:auto}
.sw-im-confirm-subrow-acts .sw-im-row-follow{height:24px;padding:0 8px;border-radius:7px;font-size:12px}
.sw-im-confirm-group-more{width:100%;border:none;border-top:1px solid #e2e8f0;background:#f8fafc;color:#2563eb;font:inherit;font-size:12px;font-weight:500;padding:7px 10px;cursor:pointer;text-align:center;transition:background .12s ease,color .12s ease}
.sw-im-confirm-group-more:hover{background:#eff6ff;color:#1d4ed8}
@media (max-width:600px){
  .sw-im-confirm-group-hd{flex-direction:column;align-items:stretch;gap:6px;padding:8px 10px}
  .sw-im-confirm-group-acts{justify-content:flex-end}
  .sw-im-confirm-row{flex-direction:column;align-items:stretch;gap:6px;padding:8px 10px}
  .sw-im-confirm-row-main{width:100%}
  .sw-im-confirm-row-acts{width:100%;justify-content:flex-end}
  .sw-im-confirm-row-details{flex-basis:100%;width:100%;max-width:100%;margin-left:0}
  .sw-im-confirm-sublist{flex-basis:100%;width:100%;max-width:100%;margin-left:0}
  .sw-im-confirm-subrow{flex-wrap:wrap;gap:4px 8px;padding:6px 8px}
  .sw-im-confirm-subrow-acts{margin-left:auto}
}

/* Prompt 241：消息中心轻量内置图片预览灯箱 */
.sw-im-imgbox{position:fixed;inset:0;padding:20px;padding-top:48px;z-index:12000;-webkit-app-region:no-drag;app-region:no-drag;background:rgba(15,23,42,.72);backdrop-filter:blur(4px);display:flex;flex-direction:column;align-items:center;gap:14px;box-sizing:border-box;font-family:var(--sw-font-sans)}
.sw-im-imgbox-bar{width:min(960px,100%);flex:none;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:9px 14px;border-radius:12px;background:rgba(255,255,255,.96);border:1px solid #e2e8f0;color:#0f172a;box-shadow:0 10px 30px rgba(15,23,42,.22);box-sizing:border-box}
.sw-im-imgbox-meta{flex:1;min-width:0;display:flex;align-items:baseline;gap:8px}
.sw-im-imgbox-name{font-size:13px;font-weight:600;color:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sw-im-imgbox-size{flex:none;font-size:12px;color:var(--sw-mut,#64748b);font-variant-numeric:tabular-nums}
.sw-im-imgbox-acts{flex:none;display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
.sw-im-imgbox-btn{height:28px;padding:0 10px;border-radius:7px;border:1px solid #e2e8f0;background:#fff;color:#0f172a;font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sw-im-imgbox-btn:hover{background:#f3f4f6;border-color:#cbd5e1}
.sw-im-imgbox-btn.is-close:hover{background:#fee2e2;border-color:#fecaca;color:#dc2626}
.sw-im-imgbox-stage{flex:1;min-height:0;width:100%;display:flex;align-items:center;justify-content:center;overflow:auto}
.sw-im-imgbox-img{max-width:min(92vw,1280px);max-height:calc(100vh - 140px);object-fit:contain;border-radius:10px;background:#fff;box-shadow:0 18px 48px rgba(0,0,0,.38)}
.sw-im-imgbox-err{padding:16px 20px;border-radius:10px;background:#fff;border:1px solid #e2e8f0;color:var(--sw-ink2,#475569);font-size:13px}

/* 工作台助手双层搜索：左栏全文检索高亮 + 右栏紧凑会话内查找条 + CSS Custom Highlight */
.sw-im-search.has-val{padding-right:24px}
.sw-im-search-clr{position:absolute;right:5px;width:18px;height:18px;border:none;border-radius:999px;background:transparent;color:var(--sw-mut,#64748b);font-size:13px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;transition:background .12s ease,color .12s ease}
.sw-im-search-clr:hover{background:#e2e8f0;color:#0f172a}
.sw-im-side-hl{background:#fef08a;color:#854d0e;border-radius:3px;padding:0 2px;font-weight:600}
.sw-im-hitbadge{flex:none;font-size:12px;line-height:1.35;padding:0 6px;border-radius:999px;background:#eff6ff;color:#1d4ed8;font-weight:600;font-variant-numeric:tabular-nums}
.sw-im-hd-find{display:inline-flex;align-items:center;gap:4px}
.sw-im-findbar{flex:none;height:38px;padding:0 12px;border-bottom:1px solid var(--sw-hairline);background:var(--sw-pane-side);display:flex;align-items:center;gap:6px}
.sw-im-find-ico{flex:none;color:var(--sw-mut,#64748b);display:inline-flex;align-items:center}
.sw-im-find-in{flex:1;min-width:0;height:26px;padding:0 8px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#0f172a;font:inherit;font-size:12.5px;outline:none;transition:border-color .14s ease,box-shadow .14s ease}
.sw-im-find-in::placeholder{color:var(--sw-mut,#64748b)}
.sw-im-find-in:focus{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.10)}
.sw-im-find-cnt{flex:none;font-size:12px;color:var(--sw-ink2,#475569);font-variant-numeric:tabular-nums;white-space:nowrap;padding:0 4px}
.sw-im-find-cnt.is-zero{color:#dc2626}
.sw-im-find-nav,.sw-im-find-x{width:24px;height:24px;flex:none;border:1px solid #e2e8f0;border-radius:6px;background:#fff;color:var(--sw-ink2,#475569);font:inherit;font-size:12.5px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sw-im-find-nav:hover:not(:disabled),.sw-im-find-x:hover{background:#f1f5f9;border-color:#cbd5e1;color:#0f172a}
.sw-im-find-nav:disabled{opacity:.45;cursor:default}
.sw-im-msg.is-search-active>.sw-im-ububble{box-shadow:0 0 0 2px #f59e0b}
.sw-im-msg.is-search-active>.sw-im-aibody,.sw-im-msg.is-search-active>.sw-im-proc{border-radius:8px;box-shadow:0 0 0 2px rgba(245,158,11,.45)}
::highlight(sw-im-find){background-color:#fef08a;color:#0f172a}
::highlight(sw-im-find-active){background-color:#f97316;color:#ffffff}

/* 双侧并排停靠态（Prompt 565）：统一底布壳 + 双栏独立 12px 悬浮圆角卡片 + 隐藏式胶囊调宽手柄 */
.sw-im-mask.is-docked{padding:0;justify-content:flex-end;align-items:stretch;background:transparent;pointer-events:none}
.sw-im-mask.is-docked.is-docked-left{justify-content:flex-start}
.sw-im-mask.is-docked .sw-im-modal.is-docked{position:fixed;top:var(--sw-im-dock-top,0px);right:0;left:auto;bottom:0;height:auto !important;max-height:none !important;border-radius:0;border:none;background:var(--sw-canvas);box-shadow:none;padding:var(--sw-dock-gap,8px) var(--sw-dock-gap,8px) var(--sw-dock-gap,8px) 0;gap:var(--sw-dock-gap,8px);overflow:visible;transform:none !important;pointer-events:auto;transition:none}
.sw-im-mask.is-docked .sw-im-modal.is-docked.is-docked-left{left:var(--sw-im-dock-left,0px);right:auto;border:none;padding:var(--sw-dock-gap,8px) 0 var(--sw-dock-gap,8px) var(--sw-dock-gap,8px)}
.sw-im-modal.is-docked .sw-im-side{background:var(--sw-pane-main);border-radius:var(--sw-card-rad,12px);border:1px solid var(--sw-hairline);box-shadow:var(--sw-pane-shadow);overflow:hidden}
.sw-im-modal.is-docked .sw-im-main{background:var(--sw-pane-main);border-radius:var(--sw-card-rad,12px);border:1px solid var(--sw-hairline);box-shadow:var(--sw-pane-shadow);overflow:hidden}
.sw-im-modal.is-docked.is-compact-dock .sw-im-side{border:1px solid var(--sw-hairline)}
.sw-im-modal.is-docked .sw-im-hd{height:var(--sw-topbar-h,52px);min-height:var(--sw-topbar-h,52px);border-bottom-color:var(--sw-hairline)}
.sw-im-modal.is-docked .sw-im-ctxwrap{height:var(--sw-topbar-h,52px);min-height:var(--sw-topbar-h,52px);border-bottom-color:var(--sw-hairline)}
.sw-im-modal.is-docked .sw-im-rz-w{top:var(--sw-dock-gap,8px);bottom:var(--sw-dock-gap,8px);left:calc(-1 * var(--sw-dock-gap,8px));width:var(--sw-dock-gap,8px);cursor:col-resize}
.sw-im-modal.is-docked .sw-im-rz-w::after{content:'';position:absolute;top:50%;bottom:auto;height:44px;transform:translateY(-50%);left:2px;width:4px;border-radius:999px;background:transparent;transition:background-color .14s ease,opacity .14s ease}
.sw-im-modal.is-docked .sw-im-rz-w:hover::after,.sw-im-modal.is-docked.is-interacting .sw-im-rz-w::after{background:var(--sw-btn-on-bd,#2563eb);opacity:.85}
.sw-im-modal.is-docked.is-docked-left .sw-im-rz-e{top:var(--sw-dock-gap,8px);bottom:var(--sw-dock-gap,8px);right:calc(-1 * var(--sw-dock-gap,8px));width:var(--sw-dock-gap,8px);cursor:col-resize}
.sw-im-modal.is-docked.is-docked-left .sw-im-rz-e::after{content:'';position:absolute;top:50%;bottom:auto;height:44px;transform:translateY(-50%);left:2px;width:4px;border-radius:999px;background:transparent;transition:background-color .14s ease,opacity .14s ease}
.sw-im-modal.is-docked.is-docked-left .sw-im-rz-e:hover::after,.sw-im-modal.is-docked.is-docked-left.is-interacting .sw-im-rz-e::after{background:var(--sw-btn-on-bd,#2563eb);opacity:.85}
`

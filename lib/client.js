"use strict";
window.__ModuleLoader__.load({
    id: '@dsh-external/session-console',
    factory: (require) => {
        const API = '/dsh-session-manager/api';
        const React = require('react');
        const { useState, useEffect, useCallback, useMemo, useRef } = React;
        const primitives = require('@deepseek-ai/dsh-client-ui-primitives');
        /**
         * 图标解析：外层再包一层，避免图标缺失时把整个槽位注册炸掉。
         *
         * ⚠️ 官方 primitives 的图标**只导出两个变体**：`...Regular`（1px 细描边）
         * 与 `...Medium`（1.3px 中等描边）——**没有裸名**。例如存在
         * `IconListPenOutlineRegular` / `IconListPenOutlineMedium`，
         * 但**不存在** `IconListPenOutline`，也**不存在** `IconListPenOutline16`
         * （16 只是默认 size，从来不是名字的一部分）。
         *
         * 历史上这里写过 `primitives.IconListPenOutline16` → undefined → 被当 React
         * 组件渲染 → 整个槽位注册抛错、面板静默消失（桌面端与 web 端同样）；
         * 退成文字字符又会和官方 SVG 图标基线对不齐。所以先按官方命名取
         * Regular/Medium，取不到再退旧名，最后才降级成文字，任何一步都不抛错。
         */
        function resolveIcon(...names) {
            for (const name of names) {
                const candidate = primitives[name];
                if (typeof candidate === 'function' || (candidate !== null && typeof candidate === 'object'))
                    return candidate;
            }
            return null;
        }
        const IconListPen = resolveIcon('IconListPenOutlineRegular', 'IconListPenOutlineMedium', 'IconListPenOutline', 'IconListPenOutline16');
        if (IconListPen === null)
            console.warn('[session-console] 未找到可用的列表图标，入口退化为文字');
        const DSH_SM_CSS = [
            '.dshsm-panel{box-sizing:border-box;height:100%;min-height:0;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2328)}',
            '.dshsm-panel-head{box-sizing:border-box;flex:none;display:flex;align-items:center;gap:10px;min-height:50px;padding:0 20px;border-bottom:1px solid var(--dsw-alias-border-2,#eaecef)}',
            '.dshsm-panel-title{font-size:15px;font-weight:600;line-height:24px;letter-spacing:.01em}',
            '.dshsm-panel-body{flex:1;min-height:0;display:flex;flex-direction:column;padding:14px 18px 14px;overflow:hidden}',
            '.dshsm-body{box-sizing:border-box;color:var(--dsw-alias-label-primary,#1f2328);font-family:system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-size:13px;line-height:1.45;width:100%}',
            /* 顶部工具区 */
            '.dshsm-controls{flex:none;display:flex;flex-direction:column;gap:8px;margin-bottom:8px;padding-bottom:10px;border-bottom:1px solid var(--dsw-alias-border-2,#eceef2)}',
            '.dshsm-toolbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center}',
            '.dshsm-toolbar-top{flex-wrap:nowrap}',
            '.dshsm-toolbar-actions{justify-content:flex-start;gap:6px}',
            '.dshsm-toolbar-sep{flex:none;width:1px;height:18px;background:var(--dsw-alias-border-2,#e4e6eb);margin:0 4px}',
            '.dshsm-right-info{margin-left:auto;font-size:12px;color:var(--dsw-alias-label-tertiary,#8a919e);white-space:nowrap}',
            '.dshsm-status{font-size:12px;color:var(--dsw-alias-label-secondary,#646a73);margin:0 0 8px;display:flex;align-items:center;gap:6px;flex:none}',
            /* 输入与按钮 */
            '.dshsm-input{box-sizing:border-box;width:100%;height:30px;padding:0 11px;border-radius:8px;border:1px solid var(--dsw-alias-border-2,#d8dce3);background:var(--dsw-alias-bg-layer-1,#fff);color:inherit;font:inherit;font-size:12.5px;outline:none;transition:border-color .12s,box-shadow .12s}',
            '.dshsm-input:hover:not(:focus){border-color:#bcc3cf}',
            '.dshsm-input:focus{border-color:#4a6cf7;box-shadow:0 0 0 3px rgba(74,108,247,.12)}',
            '.dshsm-input.dshsm-num{width:68px;height:28px;padding:0 6px;flex:0 0 auto;text-align:center;font-variant-numeric:tabular-nums}',
            '.dshsm-input::placeholder{color:var(--dsw-alias-label-tertiary,#9ca3af)}',
            '.dshsm-search-wrap{position:relative;flex:1 1 260px;min-width:160px;max-width:460px;display:flex;align-items:center}',
            '.dshsm-search-clear{position:absolute;right:6px;width:20px;height:20px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:6px;background:transparent;color:inherit;opacity:.5;cursor:pointer;font-size:14px;line-height:1}',
            '.dshsm-search-clear:hover{opacity:.9;background:rgba(0,0,0,.06)}',
            '.dshsm-btn{cursor:pointer;box-sizing:border-box;height:30px;display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:0 11px;border-radius:8px;border:1px solid var(--dsw-alias-border-2,#d8dce3);background:var(--dsw-alias-bg-layer-1,#fff);color:inherit;font:inherit;font-size:12.5px;white-space:nowrap;transition:background .12s,border-color .12s,color .12s}',
            '.dshsm-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,#f4f5f7);border-color:#c4cbd6}',
            '.dshsm-btn:disabled{opacity:.4;cursor:not-allowed}',
            '.dshsm-btn[aria-pressed="true"]{border-color:rgba(74,108,247,.45);color:#4a6cf7;background:rgba(74,108,247,.07)}',
            '.dshsm-btn-primary{background:#4a6cf7;border-color:#4a6cf7;color:#fff}',
            '.dshsm-btn-primary:hover:not(:disabled){background:#3f5fe0;border-color:#3f5fe0;color:#fff}',
            '.dshsm-btn-danger{background:#fff;border-color:rgba(220,60,60,.4);color:#c9372c}',
            '.dshsm-btn-danger:hover:not(:disabled){background:rgba(220,60,60,.08);border-color:#c9372c;color:#c9372c}',
            '.dshsm-btn-ghost{border-color:transparent;background:transparent}',
            '.dshsm-btn-ghost:hover:not(:disabled){background:rgba(0,0,0,.045)}',
            /* 自定义下拉（绝对定位浮层，不走 popover top-layer） */
            '.dshsm-select-wrap{position:relative;flex:0 0 auto}',
            '.dshsm-select-trigger{box-sizing:border-box;display:inline-flex;align-items:center;gap:8px;height:30px;padding:0 11px;border-radius:8px;border:1px solid var(--dsw-alias-border-2,#d8dce3);background:var(--dsw-alias-bg-layer-1,#fff);color:inherit;font:inherit;font-size:12.5px;cursor:pointer;max-width:240px;min-width:130px;justify-content:space-between;transition:border-color .12s,background .12s}',
            '.dshsm-select-trigger:hover{background:#f7f8fa;border-color:#c4cbd6}',
            '.dshsm-select-trigger[aria-expanded="true"]{border-color:#4a6cf7;box-shadow:0 0 0 3px rgba(74,108,247,.1)}',
            '.dshsm-select-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
            '.dshsm-select-caret{font-size:10px;opacity:.5;flex:none}',
            '.dshsm-select-pop{position:absolute;top:calc(100% + 5px);left:0;margin:0;padding:5px;border:1px solid var(--dsw-alias-border-2,#e5e7eb);border-radius:10px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2328);box-shadow:0 10px 28px rgba(15,23,42,.13),0 2px 6px rgba(15,23,42,.06);max-height:300px;overflow-y:auto;min-width:230px;width:max-content;max-width:320px;z-index:1000;box-sizing:border-box}',
            '.dshsm-select-opt{display:flex;align-items:center;justify-content:space-between;gap:14px;width:100%;box-sizing:border-box;padding:7px 10px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:12.5px;cursor:pointer;text-align:left}',
            '.dshsm-select-opt:hover{background:#f4f5f7}',
            '.dshsm-select-opt[data-active="true"]{background:rgba(74,108,247,.09);color:#4a6cf7;font-weight:500}',
            '.dshsm-select-count{font-size:11px;opacity:.65;padding:0 6px;border-radius:999px;background:rgba(120,120,120,.1)}',
            /* 展开的功能面板 */
            '.dshsm-menu-panel{margin:2px 0 0;padding:12px 14px;border-radius:10px;background:var(--dsw-alias-bg-layer-2,#f7f8fa);border:1px solid var(--dsw-alias-border-2,#e6e8ec);display:flex;flex-direction:column;gap:10px;flex:none}',
            '.dshsm-menu-title{font-size:12.5px;font-weight:600;display:flex;align-items:center;justify-content:space-between;gap:8px}',
            '.dshsm-menu-row{display:flex;flex-wrap:wrap;align-items:center;gap:7px 8px}',
            '.dshsm-menu-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px 10px}',
            '.dshsm-chk{display:inline-flex;align-items:center;gap:7px;font-size:12.5px;cursor:pointer;user-select:none;padding:5px 10px;border-radius:7px;border:1px solid var(--dsw-alias-border-2,#e2e5ea);background:var(--dsw-alias-bg-layer-1,#fff);transition:background .12s,border-color .12s;box-sizing:border-box}',
            '.dshsm-chk:hover{background:#f4f6fb;border-color:#ccd5e5}',
            '.dshsm-chk input[type=checkbox]{width:14px;height:14px;margin:0;accent-color:#4a6cf7;cursor:pointer;flex:none}',
            '.dshsm-chk-inline{display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;user-select:none;padding:3px 4px;border-radius:6px;white-space:nowrap}',
            '.dshsm-chk-inline input[type=checkbox]{width:14px;height:14px;margin:0;accent-color:#4a6cf7;cursor:pointer;flex:none}',
            /* 设置卡片行 + 开关 */
            '.dshsm-policy-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:8px}',
            '.dshsm-policy-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 12px;border-radius:9px;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-2,#e8eaef);min-height:44px;box-sizing:border-box}',
            '.dshsm-policy-left{display:flex;flex-direction:column;gap:2px;min-width:0}',
            '.dshsm-policy-name{font-size:12.5px;font-weight:600;line-height:1.35}',
            '.dshsm-policy-desc{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a919e);line-height:1.35}',
            '.dshsm-policy-right{display:flex;align-items:center;gap:6px;flex-wrap:nowrap;flex:none;color:var(--dsw-alias-label-secondary,#646a73);font-size:11.5px;white-space:nowrap}',
            '.dshsm-switch{position:relative;display:inline-block;width:32px;height:18px;flex:0 0 32px;cursor:pointer;vertical-align:middle;margin-left:4px}',
            '.dshsm-switch input{position:absolute;left:0;top:0;width:32px;height:18px;opacity:0;margin:0;cursor:pointer;z-index:2}',
            '.dshsm-switch-track{position:absolute;left:0;top:0;width:32px;height:18px;box-sizing:border-box;border-radius:999px;background:#d1d5db;transition:background .15s;pointer-events:none}',
            '.dshsm-switch-track::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .15s}',
            '.dshsm-switch input:checked + .dshsm-switch-track{background:#4a6cf7}',
            '.dshsm-switch input:checked + .dshsm-switch-track::after{transform:translateX(14px)}',
            '.dshsm-switch input:disabled{cursor:not-allowed}',
            '.dshsm-switch[data-disabled="true"]{opacity:.4;cursor:not-allowed}',
            /* 分组头 */
            '.dshsm-group{display:flex;align-items:center;gap:8px;cursor:pointer;user-select:none;margin:12px 2px 6px;padding:6px 10px;border:0;width:calc(100% - 4px);border-radius:8px;background:rgba(120,130,150,.08);color:inherit;font:inherit;font-weight:600;font-size:12.5px;text-align:left;box-sizing:border-box}',
            '.dshsm-group:hover{background:rgba(120,130,150,.14)}',
            '.dshsm-group:first-child{margin-top:2px}',
            '.dshsm-group-caret{flex:none;width:12px;font-size:9px;opacity:.55;transition:transform .12s}',
            '.dshsm-group-caret[data-collapsed="true"]{transform:rotate(-90deg)}',
            '.dshsm-group-name{flex:none;max-width:40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
            '.dshsm-group-count{flex:none;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary,#646a73);padding:0 7px;line-height:18px;border-radius:999px;background:rgba(255,255,255,.8);border:1px solid rgba(0,0,0,.05)}',
            '.dshsm-group-path{min-width:0;flex:1;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:400;font-size:11px;color:var(--dsw-alias-label-tertiary,#8a919e);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}',
            /* 会话行：左勾选/图标 + 标题徽标行 + 元信息行 + 右侧操作 */
            '.dshsm-row{position:relative;display:flex;align-items:center;gap:10px;padding:9px 12px;border:1px solid var(--dsw-alias-border-2,#e8eaef);border-radius:10px;margin-bottom:6px;background:var(--dsw-alias-bg-layer-1,#fff);transition:border-color .12s,background .12s,box-shadow .12s}',
            '.dshsm-row:hover{border-color:#cfd6e4;background:#fafbfe;box-shadow:0 1px 4px rgba(15,23,42,.04)}',
            '.dshsm-row[data-selected="true"]{border-color:rgba(74,108,247,.5);background:rgba(74,108,247,.05)}',
            '.dshsm-row-check{flex:0 0 16px;width:16px;height:16px;cursor:pointer;margin:0;accent-color:#4a6cf7}',
            '.dshsm-row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}',
            '.dshsm-row-head{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}',
            '.dshsm-title{font-weight:600;font-size:13px;line-height:1.4;overflow-wrap:anywhere;max-width:100%}',
            '.dshsm-meta{font-size:11.5px;line-height:1.35;color:var(--dsw-alias-label-secondary,#6b7280);display:flex;flex-wrap:wrap;align-items:center;gap:3px 12px}',
            '.dshsm-meta-item{display:inline-flex;align-items:center;gap:3px;white-space:nowrap}',
            '.dshsm-id{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#9ca3af);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:360px}',
            '.dshsm-row-actions{display:flex;align-items:center;gap:4px;flex:none}',
            '.dshsm-open-btn{border:1px solid transparent;background:transparent;color:#4a6cf7;cursor:pointer;padding:4px 9px;border-radius:7px;font:inherit;font-size:12px;flex:none;transition:background .12s}',
            '.dshsm-open-btn:hover{background:rgba(74,108,247,.1)}',
            '.dshsm-more{border:0;background:transparent;color:inherit;cursor:pointer;flex:none;width:28px;height:28px;border-radius:7px;font-size:17px;line-height:1;opacity:.55;transition:opacity .12s,background .12s}',
            '.dshsm-more:hover,.dshsm-more[aria-expanded="true"]{opacity:1;background:rgba(0,0,0,.06)}',
            '.dshsm-more:disabled{opacity:.25;cursor:not-allowed}',
            /* 标签 chip */
            '.dshsm-chip{font-size:10.5px;line-height:16px;padding:0 6px;border-radius:999px;background:currentColor;border:1px solid currentColor;white-space:nowrap;font-weight:500}',
            '.dshsm-chip span{position:relative;color:var(--dsw-alias-bg-base,#fff)}',
            /* 行内菜单浮层（不用 popover，避免 UA 默认边框与居中样式） */
            '.dshsm-menu-wrap{position:fixed;margin:0;padding:5px;border:1px solid #e5e7eb;border-radius:10px;background:#fff;color:#1f2328;box-shadow:0 10px 28px rgba(15,23,42,.14),0 2px 6px rgba(15,23,42,.06);z-index:2000;box-sizing:border-box}',
            '.dshsm-menu{display:flex;flex-direction:column;min-width:160px;gap:2px}',
            '.dshsm-menu button{border:0;border-radius:6px;background:transparent;color:inherit;text-align:left;padding:7px 10px;cursor:pointer;font:inherit;font-size:12.5px}',
            '.dshsm-menu button:hover:not(:disabled){background:#f4f5f7}',
            '.dshsm-menu button:disabled{opacity:.38;cursor:not-allowed}',
            '.dshsm-menu .dshsm-menu-danger{color:#c9372c}',
            '.dshsm-menu .dshsm-menu-danger:hover:not(:disabled){background:rgba(201,55,44,.08)}',
            '.dshsm-menu-sep{height:1px;margin:4px 4px;background:#eef0f3}',
            /* 提示、错误、Toast */
            '.dshsm-muted{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a919e);line-height:1.45}',
            '.dshsm-note{font-size:11.5px;line-height:1.45;margin:0 0 8px;padding:7px 10px;border-radius:8px;background:#f7f8fa;border:1px solid #e8eaef;color:#5f6673}',
            '.dshsm-note-warn{color:#8a5a00;border-color:#f3d99b;background:rgba(245,180,40,.09)}',
            '.dshsm-note-ghost{color:#9a4d16;border-color:#f2c49b;background:rgba(235,130,60,.08)}',
            '.dshsm-error{color:#b42318;font-size:12px;margin-bottom:8px;padding:8px 11px;border-radius:8px;background:rgba(210,50,50,.07);border:1px solid rgba(210,50,50,.2)}',
            '.dshsm-toast{margin:0 0 8px;padding:8px 12px;border-radius:10px;border:1px solid #dfe4ee;background:#fff;box-shadow:0 4px 16px rgba(15,23,42,.1);display:flex;align-items:center;gap:8px;font-size:12.5px;line-height:1.45;flex:none}',
            '.dshsm-confirm-bar{margin:0 0 8px;padding:10px 12px;border-radius:10px;border:1px solid rgba(210,60,60,.35);background:rgba(210,60,60,.06);display:flex;flex-direction:column;gap:8px;flex-shrink:0}',
            '.dshsm-confirm-list{max-height:160px;overflow:auto;font-size:11.5px;white-space:pre-wrap;color:#4b5563;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;line-height:1.5}',
            '.dshsm-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:48px 16px;text-align:center;color:#6b7280}',
            '.dshsm-empty-text{font-size:13px;font-weight:500}',
            '.dshsm-spinner{width:13px;height:13px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;display:inline-block;animation:dshsm-spin .7s linear infinite;opacity:.6}',
            '@keyframes dshsm-spin{to{transform:rotate(360deg)}}',
            '@media(max-width:680px){.dshsm-group-path{display:none}.dshsm-id{display:none}.dshsm-toolbar-top{flex-wrap:wrap}.dshsm-search-wrap{flex:1 1 100%;max-width:none}}', ,
            /* ── UI 精调覆盖层 ── */
            '.dshsm-panel-body{padding:14px 22px 14px;gap:0}',
            '.dshsm-controls{gap:9px;padding-bottom:11px;margin-bottom:4px;border-bottom:1px solid var(--dsw-alias-border-2,#eceef2)}',
            '.dshsm-toolbar{gap:7px}',
            '.dshsm-select-trigger,.dshsm-btn,.dshsm-input{height:30px;border-radius:7px;font-size:12.5px}',
            '.dshsm-select-trigger{min-width:138px;max-width:250px;padding:0 10px 0 12px}',
            '.dshsm-search-wrap{max-width:440px}',
            '.dshsm-btn{box-shadow:0 1px 1px rgba(15,23,42,.02)}',
            '.dshsm-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,#f5f6f8);border-color:#c9d0dc}',
            '.dshsm-btn-ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05))}',
            '.dshsm-badge-count{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:999px;font-size:10.5px;font-weight:600;line-height:1;background:rgba(74,108,247,.13);color:#4a6cf7}',
            '.dshsm-menu-panel{background:var(--dsw-alias-bg-layer-2,#f7f8fa);border:1px solid var(--dsw-alias-border-2,#e7e9ee);border-radius:10px;padding:12px 14px;gap:11px;box-shadow:inset 0 1px 2px rgba(15,23,42,.02)}',
            '.dshsm-menu-grid{gap:8px}',
            '.dshsm-chk{border-radius:7px;padding:5px 10px;background:var(--dsw-alias-bg-layer-1,#fff);border-color:var(--dsw-alias-border-2,#e2e5eb)}',
            '.dshsm-chk:hover{background:var(--dsw-alias-interactive-bg-hover,#f3f5fa);border-color:#c7d2ee}',
            '.dshsm-chk-inline{padding:4px 6px;font-size:12px;color:var(--dsw-alias-label-secondary,#5b6270)}',
            '.dshsm-select-pop{background:var(--dsw-alias-bg-layer-1,#fff);border-color:var(--dsw-alias-border-2,#e5e7eb);border-radius:10px;padding:4px;z-index:1500}',
            '.dshsm-select-opt{padding:6px 9px;border-radius:6px}',
            '.dshsm-menu-wrap{background:var(--dsw-alias-bg-layer-1,#fff);border-color:var(--dsw-alias-border-2,#e5e7eb);border-radius:10px;padding:4px}',
            '.dshsm-menu button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,#f4f5f7)}',
            /* 分组头吸顶 + 更轻盈 */
            '.dshsm-group{position:sticky;top:0;z-index:4;margin:10px 0 6px;padding:6px 10px;border-radius:7px;background:var(--dsw-alias-bg-layer-2,#f2f4f7);border:1px solid rgba(120,130,150,.08);backdrop-filter:blur(6px)}',
            '.dshsm-group:hover{background:var(--dsw-alias-bg-layer-3,#eaeef4)}',
            '.dshsm-group:first-child{margin-top:4px}',
            '.dshsm-group-name{font-size:12.5px;color:var(--dsw-alias-label-primary,#1f2328)}',
            '.dshsm-group-count{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary,#646a73);border:1px solid rgba(120,130,150,.14)}',
            '.dshsm-group-path{font-size:11px;opacity:.85}',
            /* 会话行精调：层次更清楚、操作区紧凑 */
            '.dshsm-row{padding:9px 12px;border-radius:9px;margin-bottom:6px;gap:10px;background:var(--dsw-alias-bg-layer-1,#fff);border-color:var(--dsw-alias-border-2,#e8ebf0)}',
            '.dshsm-row:hover{background:var(--dsw-alias-bg-layer-1,#fff);border-color:#c8d4f5;box-shadow:0 2px 8px rgba(45,95,210,.06)}',
            '.dshsm-row[data-selected="true"]{background:rgba(74,108,247,.06);border-color:rgba(74,108,247,.45)}',
            '.dshsm-row-check{width:14px;height:14px;flex:0 0 14px}',
            '.dshsm-row-main{gap:3px}',
            '.dshsm-row-head{gap:6px;flex-wrap:nowrap}',
            '.dshsm-title{font-size:13px;font-weight:600;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}',
            '.dshsm-meta{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a919e);gap:2px 14px}',
            '.dshsm-id{opacity:.85;font-size:10.5px}',
            '.dshsm-row-actions{gap:4px;padding-left:0;border-left:none}',
            '.dshsm-open-btn{border:0;background:transparent;color:var(--dsw-alias-label-primary,#1f2328);padding:4px 8px;font-size:12px;font-weight:500;border-radius:6px}',
            '.dshsm-open-btn:hover{background:rgba(120,130,150,.12)}',
            '.dshsm-chip{line-height:16px;padding:0 6px;font-size:10px;border-radius:5px}',
            '.dshsm-chip span{color:inherit}',
            /* 确认框结构化列表 */
            '.dshsm-confirm-bar{margin:4px 0 10px;padding:14px 16px;border-radius:12px;border:1px solid rgba(210,60,60,.28);background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 4px 20px rgba(180,35,24,.06);display:flex;flex-direction:column;gap:10px;flex-shrink:0}',
            '.dshsm-confirm-head{display:flex;align-items:center;gap:9px}',
            '.dshsm-confirm-icon{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:#d93829;color:#fff;font-size:12px;font-weight:700;line-height:1;flex:none}',
            '.dshsm-confirm-title{font-size:13.5px;font-weight:600;color:var(--dsw-alias-label-primary,#1f2328)}',
            '.dshsm-confirm-notes{font-size:12px;color:#b42318;line-height:1.45;display:flex;flex-direction:column;gap:3px}',
            '.dshsm-confirm-items{display:flex;flex-direction:column;gap:2px;max-height:220px;overflow-y:auto;padding:4px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,#f7f8fa);border:1px solid var(--dsw-alias-border-2,#eceef2)}',
            '.dshsm-confirm-item{display:flex;align-items:center;justify-content:space-between;gap:14px;height:28px;min-height:28px;padding:0 10px;border-radius:6px;line-height:28px}',
            '.dshsm-confirm-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.035))}',
            '.dshsm-confirm-item-title{min-width:0;flex:1;font-size:12.5px;color:var(--dsw-alias-label-primary,#1f2328);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:28px}',
            '.dshsm-confirm-item-id{flex:none;max-width:46%;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--dsw-alias-label-tertiary,#8a919e);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:28px}',
            '.dshsm-confirm-foot{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a919e);line-height:1.45}',
            '.dshsm-confirm-actions{display:flex;justify-content:flex-end;align-items:center;gap:8px;padding-top:2px}',
            '.dshsm-btn-danger-solid{background:#d93829;border-color:#d93829;color:#fff}',
            '.dshsm-btn-danger-solid:hover:not(:disabled){background:#c12e20;border-color:#c12e20;color:#fff}',
            '.dshsm-btn-danger-solid:disabled{opacity:.5;cursor:not-allowed}',
            '.dshsm-note{margin:4px 0 6px;padding:6px 11px;border-radius:7px;font-size:11.5px;background:var(--dsw-alias-bg-layer-2,#f7f8fa);border:1px solid var(--dsw-alias-border-2,#eaecf0);color:var(--dsw-alias-label-secondary,#646a73)}',
            '.dshsm-status{margin:4px 0 4px;font-size:12px;color:var(--dsw-alias-label-tertiary,#8a919e)}',
            '.dshsm-scrollbar,div::-webkit-scrollbar{width:8px;height:8px}',
            'div::-webkit-scrollbar-thumb{background:rgba(120,130,150,.26);border-radius:99px;border:2px solid transparent;background-clip:padding-box}',
            'div::-webkit-scrollbar-thumb:hover{background:rgba(120,130,150,.45);background-clip:padding-box;border:2px solid transparent}', ,
            /* ── 终版细节收尾：深色模式适配 + 微交互 ── */
            '.dshsm-select-trigger:hover,.dshsm-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(120,130,150,.08))}',
            '.dshsm-select-opt:hover,.dshsm-menu button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(120,130,150,.1))}',
            '.dshsm-select-opt[data-active="true"]{background:color-mix(in srgb, #4a6cf7 11%, transparent)}',
            '.dshsm-select-pop,.dshsm-menu-wrap{box-shadow:0 10px 32px rgba(0,0,0,.16),0 2px 8px rgba(0,0,0,.06)}',
            '.dshsm-btn-danger{background:transparent}',
            '.dshsm-btn-danger:hover:not(:disabled){background:rgba(210,60,60,.09)}',
            '.dshsm-btn-danger-solid{color:#fff}',
            '.dshsm-btn-danger-solid:hover:not(:disabled){background:#c12e20;color:#fff}',
            '.dshsm-switch-track{background:color-mix(in srgb, var(--dsw-alias-label-primary,#333) 20%, transparent)}',
            '.dshsm-switch input:checked + .dshsm-switch-track{background:#4a6cf7}',
            '.dshsm-switch:focus-within .dshsm-switch-track{box-shadow:0 0 0 3px rgba(74,108,247,.2)}',
            '.dshsm-input.dshsm-num{appearance:textfield;-moz-appearance:textfield}',
            '.dshsm-input.dshsm-num::-webkit-outer-spin-button,.dshsm-input.dshsm-num::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}',
            '.dshsm-input.dshsm-num-invalid{border-color:#d93829;box-shadow:0 0 0 3px rgba(217,56,41,.12)}',
            '.dshsm-input.dshsm-num:focus{border-color:#4a6cf7}',
            '.dshsm-row:hover{background:color-mix(in srgb, var(--dsw-alias-bg-layer-1,#fff) 88%, #4a6cf7 12%);border-color:color-mix(in srgb, #4a6cf7 38%, transparent);box-shadow:none}',
            '.dshsm-row[data-selected="true"]{background:color-mix(in srgb, #4a6cf7 8%, transparent);border-color:color-mix(in srgb, #4a6cf7 45%, transparent)}',
            '.dshsm-policy-row{background:var(--dsw-alias-bg-layer-1,#fff);border-color:var(--dsw-alias-border-2,#e6e9ef)}',
            '.dshsm-policy-desc{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:280px}',
            '.dshsm-confirm-items,.dshsm-note{background:var(--dsw-alias-bg-layer-2,rgba(120,130,150,.06))}',
            '.dshsm-toast{background:var(--dsw-alias-bg-layer-1,#fff);border-color:var(--dsw-alias-border-2,#dfe4ee);box-shadow:0 6px 22px rgba(0,0,0,.12);padding:9px 12px}',
            '.dshsm-toast::before{content:"";width:6px;height:6px;border-radius:50%;background:#4a6cf7;flex:none}',
            '.dshsm-error{margin:4px 0 8px;background:rgba(210,50,50,.08)}',
            '.dshsm-empty{padding:56px 16px;gap:8px}',
            '.dshsm-empty-badge{display:inline-flex;align-items:center;justify-content:center;width:40px;height:40px;border-radius:12px;background:var(--dsw-alias-bg-layer-2,rgba(120,130,150,.08));color:var(--dsw-alias-label-tertiary,#9ca3af);font-size:22px;margin-bottom:2px}',
            '.dshsm-toolbar-sep{background:var(--dsw-alias-border-2,#e4e6eb);height:16px;margin:0 3px}', ,
            /* 快捷选择按钮选中态与只看已选 */
            '.dshsm-quick-btn[aria-pressed="true"]{background:#4a6cf7;border-color:#4a6cf7;color:#fff;box-shadow:0 1px 4px rgba(74,108,247,.25)}',
            '.dshsm-quick-btn[aria-pressed="true"]:hover:not(:disabled){background:#3f5fe0;border-color:#3f5fe0;color:#fff}',
            '.dshsm-only-btn{flex:none}',
            '.dshsm-only-pill{display:inline-flex;align-items:center;margin-left:4px;padding:1px 9px;height:22px;border-radius:999px;border:1px solid rgba(74,108,247,.35);background:color-mix(in srgb, #4a6cf7 9%, transparent);color:#4a6cf7;font:inherit;font-size:11.5px;font-weight:500;cursor:pointer;transition:background .12s,color .12s;box-sizing:border-box}',
            '.dshsm-only-pill:hover{background:color-mix(in srgb, #4a6cf7 16%, transparent)}',
            '.dshsm-only-pill[aria-pressed="true"]{background:#4a6cf7;border-color:#4a6cf7;color:#fff}',
            '.dshsm-right-info{display:inline-flex;align-items:center;gap:4px}',
            '.dshsm-menu-panel{position:relative}',
            '.dshsm-panel-close{position:absolute;top:8px;right:10px;width:24px;height:24px;border-radius:6px;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#8a919e);font-size:15px;line-height:24px;cursor:pointer;padding:0;display:inline-flex;align-items:center;justify-content:center}',
            '.dshsm-panel-close:hover{background:rgba(120,130,150,.12);color:var(--dsw-alias-label-primary,#1f2328)}',
            /* 分组头：文件夹图标 + 名称可折叠，右侧路径清晰可见可打开 */
            '.dshsm-group{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:5px 10px 5px 6px;width:100%}',
            '.dshsm-group-toggle{display:inline-flex;align-items:center;gap:8px;min-width:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;padding:2px 6px;border-radius:6px;flex:0 1 auto}',
            '.dshsm-group-toggle:hover{background:rgba(120,130,150,.1)}',
            '.dshsm-group-name{max-width:none}',
            '.dshsm-group-folder-area{display:flex;align-items:center;gap:6px;min-width:0;flex:0 1 auto}',
            '.dshsm-folder-btn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:24px;flex:none;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#5b6270);cursor:pointer;padding:0;transition:background .12s,color .12s}',
            '.dshsm-folder-btn:hover{background:rgba(74,108,247,.12);color:#4a6cf7}',
            '.dshsm-group-path-btn{border:0;background:transparent;padding:2px 6px;border-radius:5px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;font-weight:400;color:var(--dsw-alias-label-secondary,#545b66);max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:rtl;text-align:left;cursor:pointer;transition:background .12s,color .12s}',
            '.dshsm-group-path-btn:hover{background:rgba(74,108,247,.08);color:#4a6cf7}',
            '@media(max-width:680px){.dshsm-group-path-btn{max-width:180px}}',
            /* 文件夹与路径紧凑贴合 */
            '.dshsm-group-folder-area{gap:2px}',
            '.dshsm-folder-btn{width:20px;height:24px;color:var(--dsw-alias-label-secondary,#646a73)}',
            '.dshsm-group-path-btn{padding:2px 4px 2px 2px}',
        ].join('');
        if (typeof document !== 'undefined') {
            let tag = document.querySelector('style[data-dshsm="session-console"]');
            if (tag === null) {
                tag = document.createElement('style');
                tag.dataset.dshsm = 'session-console';
                document.head.appendChild(tag);
            }
            // HMR 热替换时必须覆盖已有 style 内容，否则旧样式残留、新类名裸奔
            tag.textContent = DSH_SM_CSS;
        }
        /**
         * 当前选中会话：host 进程没有 DSH_SESSION_ID（那是 agent 子进程的 env），
         * 所以面板把 client 侧 sessions 服务的 current 传给 host：这样「当前」标记与
         * 「不能删当前会话」的判断才准确。服务不可用时返回 null（host 会退回 env）。
         */
        let currentSessionProvider = null;
        /** 打开会话：由官方客户端 uiWorkspace.openSession 提供（内部自动解析子代理地址并切回对话面板）。 */
        let openSessionProvider = null;
        function openSessionInHost(id) {
            try {
                return openSessionProvider !== null && openSessionProvider(id);
            }
            catch {
                return false;
            }
        }
        function currentSessionId() {
            try {
                return currentSessionProvider === null ? null : currentSessionProvider();
            }
            catch {
                return null;
            }
        }
        async function readResponse(r) {
            if (r.status === 401)
                throw new Error('登录已失效，请从 Harness 启动窗口的链接重新打开页面。');
            let payload;
            try {
                payload = await r.json();
            }
            catch {
                throw new Error(`服务返回了无效数据（HTTP ${r.status}），请刷新重试。`);
            }
            if (!r.ok && !payload.error && !payload.results)
                throw new Error(`请求失败（HTTP ${r.status}）`);
            return payload;
        }
        async function apiGet(signal) {
            const current = currentSessionId();
            const suffix = current === null ? '' : `?current=${encodeURIComponent(current)}`;
            const r = await fetch(API + '/sessions' + suffix, { credentials: 'include', signal });
            return readResponse(r);
        }
        async function apiPost(path, body) {
            const r = await fetch(API + path, {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ ...body, current: currentSessionId() }),
            });
            return readResponse(r);
        }
        /** 在系统资源管理器（Finder / Explorer）中打开本地目录 */
        async function openFolderInSystem(targetPath) {
            const r = await fetch(API.replace('/api', '/open-folder'), {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ path: targetPath }),
            });
            return readResponse(r);
        }
        /** 自动清理策略：读写（host: /dsh-session-manager/policy） */
        async function policyGet() {
            const r = await fetch(API.replace('/api', '/policy'), { credentials: 'include' });
            return readResponse(r);
        }
        async function policyPost(body) {
            const r = await fetch(API.replace('/api', '/policy'), {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ ...body, current: currentSessionId() }),
            });
            return readResponse(r);
        }
        function relTime(ms) {
            if (!ms)
                return '—';
            const delta = Date.now() - ms;
            if (delta < 60_000)
                return '刚刚';
            if (delta < 3_600_000)
                return `${Math.floor(delta / 60_000)} 分钟前`;
            if (delta < 86_400_000)
                return `${Math.floor(delta / 3_600_000)} 小时前`;
            if (delta < 30 * 86_400_000)
                return `${Math.floor(delta / 86_400_000)} 天前`;
            return new Date(ms).toLocaleDateString();
        }
        function fmtSize(bytes) {
            if (bytes === null || bytes === undefined)
                return null;
            if (bytes < 1024)
                return `${bytes} B`;
            if (bytes < 1024 * 1024)
                return `${(bytes / 1024).toFixed(1)} KB`;
            return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
        }
        const chipColors = {
            当前: '#2f7d32',
            运行中: '#1a73e8',
            活动: '#1a73e8',
            空会话: '#b26a00',
            归档: '#777',
            子代理: '#7b1fa2',
            只读: '#8a6d3b',
            幽灵归档: '#a0522d',
        };
        function Chip(props) {
            const c = chipColors[props.label] ?? '#646a73';
            return React.createElement('span', {
                className: 'dshsm-chip',
                style: { color: c, backgroundColor: 'color-mix(in srgb, ' + c + ' 11%, transparent)', borderColor: 'color-mix(in srgb, ' + c + ' 22%, transparent)' },
            }, React.createElement('span', { style: { color: c } }, props.label));
        }
        /** 图 2 侧边栏同款：柔和圆角线条文件夹图标（描边色跟随主题文字色） */
        function FolderIcon() {
            return React.createElement('svg', {
                width: 16, height: 16, viewBox: '0 0 20 20', fill: 'none',
                'aria-hidden': 'true', style: { display: 'block' },
            }, 
            // 背板（带标签页折角），极浅暖灰填充 + 细描边，更有层次
            React.createElement('path', {
                d: 'M2.5 5.5A1.5 1.5 0 0 1 4 4h3.6l1.8 1.8H16A1.5 1.5 0 0 1 17.5 7.3v6.2A1.5 1.5 0 0 1 16 15H4a1.5 1.5 0 0 1-1.5-1.5v-8z',
                fill: 'currentColor', 'fill-opacity': 0.08,
                stroke: 'currentColor', strokeWidth: 1.25, strokeLinejoin: 'round',
            }), 
            // 前翻盖折面（中间斜切翻折线，经典文件夹细节）
            React.createElement('path', {
                d: 'M2.5 8.2h15M2.5 8.2l.6 5.3A1.5 1.5 0 0 0 4.6 15h10.8a1.5 1.5 0 0 0 1.5-1.5l.6-5.3',
                stroke: 'currentColor', strokeWidth: 1.15, strokeLinecap: 'round', strokeLinejoin: 'round',
                opacity: 0.85,
            }));
        }
        function rowFlags(s) {
            const out = [];
            if (s.current)
                out.push('当前');
            if (s.running)
                out.push('运行中');
            else if (s.live)
                out.push('已打开');
            if (s.blank)
                out.push('空会话');
            if (s.archived)
                out.push('归档');
            if (s.subagent)
                out.push('子代理');
            if (s.diskOnly)
                out.push('只读');
            if (s.ghost)
                out.push('幽灵归档');
            return out;
        }
        /**
         * 未分组会话的「疑似归属」：把会话 cwd 与各工作区路径比对（Windows 路径大小写不敏感）。
         *
         * 为什么需要它：DSH 的工作区归属只认工作区自己登记的 sessionIds，而
         * `attachSession()` 还会**强制校验**会话 header 的 cwd 必须 realpath 到工作区路径。
         * 分叉/历史会话一旦 cwd 与任何已登记工作区不相等（例如 cwd 指向一个已经不存在、
         * 或从未登记的子目录），它就永远落在"未分组"，面板这边能做的只有：
         *   1. 找出 cwd 恰好等于某个工作区路径的会话 → 给一键归入；
         *   2. 对不上号的，明确说明"为什么不能归入"，而不是给一个点了没反应的按钮。
         */
        function normalizePath(value) {
            if (typeof value !== 'string')
                return '';
            return value.trim().replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
        }
        function attachCandidates(row, workspaces) {
            const exact = [];
            const near = [];
            const cwd = normalizePath(row.cwd);
            const groupPath = normalizePath(row.groupPath);
            for (const workspace of workspaces) {
                if (String(workspace.id) === row.groupKey)
                    continue;
                const path = normalizePath(workspace.path);
                if (path === '')
                    continue;
                if (cwd !== '' && (path === cwd || path === groupPath))
                    exact.push(workspace);
                else if (cwd !== '' && (cwd.startsWith(path + '\\') || path.startsWith(cwd + '\\')))
                    near.push(workspace);
            }
            return { exact, near };
        }
        /** 开关样式（替代系统原生小方框）：label 包住隐藏 input + 轨道，键盘可达。 */
        function Switch(props) {
            return React.createElement('label', { className: 'dshsm-switch', 'data-disabled': props.disabled ? 'true' : 'false', title: props.label, 'aria-label': props.label }, React.createElement('input', {
                type: 'checkbox', checked: props.checked, disabled: props.disabled === true,
                onChange: (e) => props.onChange(e.target.checked),
            }), React.createElement('span', { className: 'dshsm-switch-track' }));
        }
        /**
         * 工作区下拉选择器：替代 Windows 原生 <select>（原生蓝高亮列表与页面风格冲突）。
         * 用 popover manual 浮层避免被面板 overflow 裁切；点击外部 / Escape / 选中后关闭。
         */
        function WorkspaceSelect(props) {
            const [open, setOpen] = useState(false);
            const wrapRef = useRef(null);
            useEffect(() => {
                if (!open)
                    return;
                const onDown = (e) => {
                    const t = e?.target;
                    if (t && wrapRef.current && !wrapRef.current.contains(t))
                        setOpen(false);
                };
                const onKey = (e) => { if (e?.key === 'Escape') {
                    e.stopPropagation();
                    setOpen(false);
                } };
                document.addEventListener('pointerdown', onDown);
                document.addEventListener('keydown', onKey);
                return () => {
                    document.removeEventListener('pointerdown', onDown);
                    document.removeEventListener('keydown', onKey);
                };
            }, [open]);
            const current = props.options.find((o) => o.value === props.value);
            const label = current ? current.label : '全部工作区';
            return React.createElement('div', { ref: wrapRef, className: 'dshsm-select-wrap' }, React.createElement('button', {
                type: 'button', className: 'dshsm-select-trigger', 'aria-expanded': open, 'aria-haspopup': 'listbox', 'aria-label': '筛选工作区',
                onClick: () => setOpen(!open),
            }, React.createElement('span', { className: 'dshsm-select-label' }, label), React.createElement('span', { className: 'dshsm-select-caret' }, open ? '▴' : '▾')), open ? React.createElement('div', { className: 'dshsm-select-pop', role: 'listbox' }, ...props.options.map((o) => React.createElement('button', {
                key: o.value, type: 'button', className: 'dshsm-select-opt', role: 'option',
                'aria-selected': o.value === props.value, 'data-active': o.value === props.value ? 'true' : 'false',
                onClick: () => { props.onChange(o.value); setOpen(false); },
            }, React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, (o.value === props.value ? '✓ ' : '') + o.label), o.count !== undefined && o.count !== null ? React.createElement('span', { className: 'dshsm-select-count' }, String(o.count)) : null))) : null);
        }
        function SessionRowView(props) {
            const { row, rowBusy, anyBusy, onDelete, onArchive, onRestore, onAttach, onOpen, workspaces, multiSelect, selected, selectable, onSelect, menuOpen, onMenu } = props;
            // 行内控件只看**本行**是否在忙；全局动作（prune/批量）用 anyBusy 兜底。
            const busy = rowBusy === true ? row.id : (anyBusy === true ? 'global' : null);
            const rowRef = useRef(null);
            const menuRef = useRef(null);
            const [menuPos, setMenuPos] = useState(null);
            useEffect(() => {
                if (!menuOpen)
                    return;
                const position = () => {
                    if (!rowRef.current)
                        return;
                    const btn = rowRef.current.querySelector('.dshsm-more');
                    const trigger = (btn ?? rowRef.current).getBoundingClientRect();
                    const menu = menuRef.current;
                    const mw = menu?.offsetWidth || 180;
                    const mh = menu?.offsetHeight || 180;
                    const left = Math.max(8, Math.min(trigger.right - mw, window.innerWidth - mw - 8));
                    const top = trigger.bottom + mh + 8 <= window.innerHeight ? trigger.bottom + 4 : Math.max(8, trigger.top - mh - 4);
                    setMenuPos({ left, top });
                };
                position();
                const closeOutside = (event) => { if (!rowRef.current?.contains(event.target))
                    onMenu(null); };
                const closeKey = (event) => { if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    onMenu(null);
                    rowRef.current?.querySelector('.dshsm-more')?.focus();
                } };
                document.addEventListener('pointerdown', closeOutside);
                document.addEventListener('scroll', position, true);
                window.addEventListener?.('resize', position);
                rowRef.current?.addEventListener('keydown', closeKey);
                return () => { document.removeEventListener('pointerdown', closeOutside); document.removeEventListener('scroll', position, true); window.removeEventListener?.('resize', position); rowRef.current?.removeEventListener('keydown', closeKey); };
            }, [menuOpen]);
            const meta = [];
            meta.push(React.createElement('span', { key: 'time', className: 'dshsm-meta-item', title: row.updatedAt ? new Date(row.updatedAt).toLocaleString() : undefined }, `最近活动 ${relTime(row.updatedAt)}`));
            if (row.turns > 0)
                meta.push(React.createElement('span', { key: 'turns', className: 'dshsm-meta-item' }, `${row.turns} 轮`));
            const size = fmtSize(row.sizeBytes);
            if (size !== null)
                meta.push(React.createElement('span', { key: 'size', className: 'dshsm-meta-item' }, size));
            if (row.dir === null && !row.ghost)
                meta.push(React.createElement('span', { key: 'nodir', className: 'dshsm-meta-item' }, '无日志目录'));
            const deletable = !row.current && !row.running && !row.ghost && !row.diskOnly;
            const blockedReason = row.ghost
                ? '归档集里有这条 id，但会话目录已经不存在了，没有可删的对象'
                : row.diskOnly
                    ? `${row.diskNote ?? '日志格式比当前 DSH 更新'}：只读展示，删除请到能读该格式的 DSH 里操作`
                    : row.current
                        ? '当前会话不能删除'
                        : row.running
                            ? '运行中的会话不能删除或归档。'
                            : null;
            const candidates = onAttach === undefined ? { exact: [], near: [] } : attachCandidates(row, workspaces);
            const canRestore = row.archived === true && !row.ghost;
            return React.createElement('div', {
                ref: rowRef,
                className: 'dshsm-row',
                'data-selected': selected ? 'true' : 'false',
                style: multiSelect && selectable ? { cursor: 'pointer' } : undefined,
                onClick: (e) => {
                    if (!multiSelect || !selectable || busy !== null)
                        return;
                    const tag = e?.target?.tagName;
                    if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'LABEL' || tag === 'A' || (typeof e?.target?.closest === 'function' && e.target.closest('.dshsm-menu-wrap')))
                        return;
                    onSelect(row.id);
                },
            }, multiSelect && React.createElement('input', {
                type: 'checkbox',
                className: 'dshsm-row-check',
                'aria-label': `选择 ${row.title ?? row.id}`,
                checked: selected,
                disabled: !selectable || busy !== null,
                title: selectable ? undefined : (blockedReason ?? '该条目不可操作，已排除'),
                onChange: () => onSelect(row.id),
            }), React.createElement('div', { className: 'dshsm-row-main' }, React.createElement('div', { className: 'dshsm-row-head' }, React.createElement('span', { className: 'dshsm-title' }, row.title ?? (row.ghost ? `（无对应会话）${row.id}` : row.diskOnly ? `（当前 DSH 读不到标题）${row.id}` : '（无标题会话）')), ...rowFlags(row).map((f) => React.createElement(Chip, { key: f, label: f }))), React.createElement('div', { className: 'dshsm-meta' }, ...meta, React.createElement('span', { className: 'dshsm-id', title: row.dir ? `日志目录: ${row.dir}` : row.id }, row.id.replace(/^session-/, ''))), row.diskOnly || row.ghost
                ? React.createElement('div', { className: 'dshsm-note ' + (row.ghost ? 'dshsm-note-ghost' : 'dshsm-note-warn'), style: { margin: '2px 0 0' } }, row.ghost ? '归档集里有这条 id，但会话目录已不存在（幽灵归档标记）' : `${row.diskNote}；升级网页端 DSH 到同一版本即可正常读写`)
                : null), React.createElement('div', { className: 'dshsm-row-actions' }, !row.ghost && !row.diskOnly ? React.createElement('button', {
                type: 'button', className: 'dshsm-open-btn', 'aria-label': '打开会话 ' + (row.title ?? row.id),
                title: '在对话视图中打开该会话', onClick: () => onOpen(row),
            }, '打开') : null, React.createElement('button', {
                type: 'button',
                className: 'dshsm-more',
                disabled: busy !== null,
                'aria-label': `更多操作 ${row.title ?? row.id}`,
                'aria-expanded': menuOpen,
                'aria-haspopup': 'menu',
                onClick: () => onMenu(menuOpen ? null : row.id),
            }, '⋯')), menuOpen ? React.createElement('div', {
                ref: menuRef,
                className: 'dshsm-menu-wrap',
                style: menuPos ? { left: menuPos.left + 'px', top: menuPos.top + 'px' } : { left: '0px', top: '0px', visibility: 'hidden' },
            }, React.createElement('div', { className: 'dshsm-menu', role: 'menu', 'aria-label': '会话操作' }, canRestore && React.createElement('button', { type: 'button', role: 'menuitem', disabled: busy !== null, onClick: () => { onMenu(null); onRestore === undefined ? onArchive(row) : onRestore(row); } }, '恢复归档'), React.createElement('button', { type: 'button', role: 'menuitem', disabled: busy !== null || row.archived || row.running || row.diskOnly || row.ghost, onClick: () => { onMenu(null); onArchive(row); } }, row.archived ? '已归档' : '归档'), row.groupKey === '' && !row.diskOnly && !row.ghost
                ? (candidates.exact.length > 0
                    ? candidates.exact.map((workspace) => React.createElement('button', {
                        key: 'attach-' + workspace.id,
                        type: 'button',
                        role: 'menuitem',
                        disabled: busy !== null,
                        onClick: () => { onMenu(null); onAttach(row, workspace); },
                    }, `归入「${workspace.title ?? workspace.id}」`))
                    : React.createElement('button', {
                        type: 'button',
                        role: 'menuitem',
                        disabled: true,
                        title: `它的 cwd 是 ${row.cwd || '(空)'}，与工作区路径不完全一致，无法直接归入`,
                    }, 'cwd 与工作区不一致'))
                : null, React.createElement('div', { className: 'dshsm-menu-sep' }), React.createElement('button', { type: 'button', role: 'menuitem', className: 'dshsm-menu-danger', disabled: !deletable || busy !== null, title: blockedReason ?? undefined, onClick: () => { onMenu(null); onDelete([row]); } }, '删除'))) : null);
        }
        function SessionConsoleBody(props) {
            const fill = props.fill === true;
            const [data, setData] = useState(null);
            const [status, setStatus] = useState('加载中…');
            const [error, setError] = useState(null);
            /**
             * 忙碌状态：`busyRowIds` 是**按行**的（正在删哪几行），`busy` 是全局动作
             * （prune / archive / 批量删除）。
             *
             * 以前是单一 `busy` 标志：删任意一行都会把**所有**行的「⋯」和工具栏按钮一起
             * 禁用，看起来像整个面板卡住。删一行时其余行不该失去交互能力。
             */
            const [busy, setBusy] = useState(null);
            // 不能写 useState<string[]>([])：React 是 any，未类型化调用不接受类型参数。
            const [busyRowIds, setBusyRowIds] = useState([]);
            /**
             * 删除时是否连带删除子代理会话（默认关）。
             *
             * 默认关是刻意的：删父会话时子代理目录会变成孤儿（parentSession 指向已不存在的 id），
             * 但"连带删掉"是破坏性更强的行为，必须由人显式选择。打开时确认框里会写明。
             */
            const [withSubagents, setWithSubagents] = useState(true);
            const [loading, setLoading] = useState(false);
            const [query, setQuery] = useState('');
            const [showBlank, setShowBlank] = useState(false);
            const [showArchived, setShowArchived] = useState(false);
            const [showSubagents, setShowSubagents] = useState(false);
            /**
             * 「显示只读（新版日志）」——官方语料读不出、由 host 磁盘兜底补回来的会话。
             * 单独一个开关，不塞进「显示归档」：这类条目是"当前 DSH 读不到"，
             * 和"用户主动归档"是两回事，混在一起会让人误判归档数量。
             */
            const [showReadOnly, setShowReadOnly] = useState(false);
            const [groupFilter, setGroupFilter] = useState('');
            const [collapsed, setCollapsed] = useState({});
            const [multiSelect, setMultiSelect] = useState(false);
            const [selected, setSelected] = useState([]);
            const [menuId, setMenuId] = useState(null);
            /** 自动清理策略 UI（对应 host 的 /dsh-session-manager/policy） */
            const [policy, setPolicy] = useState(null);
            const [policyBusy, setPolicyBusy] = useState(false);
            /** 数字输入草稿：只在 blur / Enter 时提交，避免逐键 POST 导致 disabled 失焦或空值回跳 */
            const [numDrafts, setNumDrafts] = useState({});
            const [policyError, setPolicyError] = useState(null);
            const [policyLoading, setPolicyLoading] = useState(false);
            /**
             * 工具栏下拉：'filter' 筛选 / 'cleanup' 清理 / 'batch' 批量 / 'settings' 设置
             * 用「就地展开的面板」而不是浮层，避免被容器 overflow 裁切。
             * 同一时刻只开一个。
             */
            const [menu, setMenu] = useState(null);
            const [onlySelected, setOnlySelected] = useState(false);
            const [toast, setToast] = useState(null);
            const [confirmReq, setConfirmReq] = useState(null);
            const toastTimer = useRef(null);
            const controlsRef = useRef(null);
            const showToast = (text, undo) => {
                if (toastTimer.current !== null)
                    clearTimeout(toastTimer.current);
                toastTimer.current = setTimeout(() => { toastTimer.current = null; if (mounted.current)
                    setToast(null); }, 6000);
                setToast({ text, undo: undo || null });
            };
            const mounted = useRef(true);
            const loadController = useRef(null);
            const actionLock = useRef(false);
            const load = useCallback(() => {
                loadController.current?.abort();
                const controller = new AbortController();
                loadController.current = controller;
                setLoading(true);
                return apiGet(controller.signal)
                    .then((p) => {
                    if (!mounted.current || controller.signal.aborted)
                        return;
                    if (!p.ok) {
                        setError(p.error || '读取失败');
                        setStatus('读取失败');
                        return;
                    }
                    setData(p);
                    setSelected((previous) => previous.filter((id) => p.sessions?.some((s) => s.id === id && !s.current && !s.running)));
                    setError(null);
                    const st = p.stats ?? {};
                    const parts = [`共 ${st.total ?? 0} 个会话`, `可见 ${st.visible ?? 0}`];
                    if (st.blank)
                        parts.push(`空会话 ${st.blank}`);
                    if (st.archived)
                        parts.push(`归档 ${st.archived}`);
                    if (st.subagent)
                        parts.push(`子代理 ${st.subagent}`);
                    if (st.ungrouped)
                        parts.push(`未分组 ${st.ungrouped}`);
                    if (st.unreachable)
                        parts.push(`只读·新版日志 ${st.unreachable}`);
                    if (st.orphanArchived)
                        parts.push(`幽灵归档 ${st.orphanArchived}`);
                    setStatus(parts.join(' · '));
                    if (Array.isArray(p.warnings) && p.warnings.length > 0)
                        setError(p.warnings.join('；'));
                    policyGet().then((pp) => { if (mounted.current) {
                        if (pp && pp.ok) {
                            setPolicy(pp.policy);
                            setPolicyError(null);
                        }
                        else
                            setPolicyError(pp?.error ?? '设置读取失败');
                    } }).catch((e) => { if (mounted.current)
                        setPolicyError(e?.message ?? String(e)); });
                })
                    .catch((e) => { if (mounted.current && !controller.signal.aborted) {
                    setError(e.message ?? String(e));
                    setStatus('读取失败');
                } })
                    .finally(() => { if (mounted.current && !controller.signal.aborted)
                    setLoading(false); });
            }, []);
            useEffect(() => {
                mounted.current = true;
                load();
                return () => { mounted.current = false; loadController.current?.abort(); };
            }, [load]);
            // 筛选/搜索/显示开关变化时只收起行内菜单，**不清空已选**：
            // 快捷选择会自动打开对应显示开关，若这里清 selected，刚选上的条目会被立刻归零；
            // 边搜索边勾选也是批量选择的正常用法。失效 id 由 load() 统一剔除。
            useEffect(() => { setMenuId(null); }, [query, showBlank, showArchived, showSubagents, showReadOnly, groupFilter]);
            // toast 计时器卸载清理
            useEffect(() => () => { if (toastTimer.current !== null)
                clearTimeout(toastTimer.current); }, []);
            // 工具栏下拉：Escape 或点击面板外部关闭（与多选状态无关，不触碰 selected）
            // 注意：面板是按钮行的兄弟节点，必须挂在共同的 controlsRef 容器内判断，
            // 否则点面板里的 checkbox / 输入框会被当成「点了外部」直接关掉面板。
            // 工具栏面板（筛选/清理/批量/设置）不再监听「点击外部自动关闭」：
            // 否则 pointerdown 卸载面板 → 下方列表上移 → 随后的 click 落空（面板关了、行也没勾上）。
            // 现在统一由「再次点击对应工具栏按钮」或「Esc」关闭，面板右侧另提供「收起」按钮。
            useEffect(() => {
                if (menu === null)
                    return;
                const onKey = (e) => { if (e && e.key === 'Escape')
                    setMenu(null); };
                document.addEventListener('keydown', onKey);
                return () => { document.removeEventListener('keydown', onKey); };
            }, [menu]);
            // 点开「设置」时若尚未加载到 policy，主动拉取并展示状态，避免按钮点了毫无反应
            const openMenu = (m) => {
                setMenu(m);
                if (m === 'settings' && policy === null) {
                    setPolicyLoading(true);
                    policyGet()
                        .then((pp) => { if (mounted.current && pp && pp.ok) {
                        setPolicy(pp.policy);
                        setPolicyError(null);
                    }
                    else
                        setPolicyError(pp?.error ?? '未知错误'); })
                        .catch((e) => { if (mounted.current)
                        setPolicyError(e?.message ?? String(e)); })
                        .finally(() => { if (mounted.current)
                        setPolicyLoading(false); });
                }
            };
            /**
             * 幽灵归档标记自愈（每次打开面板最多自动跑一次，避免与用户操作打架）。
             *
             * 背景：DSH 没有 unarchive API，删除会话目录后 `archivedSessionIds` 会永久残留，
             * 于是统计里的「归档 N」永远大于列表里能看到的归档行。host 提供
             * `POST /repair-archives` 把「既不在语料、也不在磁盘」的 id 摘掉；这里只在
             * 检测到幽灵时才触发，正常情况零开销。任何失败都只是不修，不影响列表可用性。
             */
            const repairTried = useRef(false);
            useEffect(() => {
                if (repairTried.current)
                    return;
                const ids = data?.orphanArchivedIds;
                if (!Array.isArray(ids) || ids.length === 0)
                    return;
                repairTried.current = true;
                apiPost('/repair-archives', {})
                    .then((r) => { if (r?.ok && Array.isArray(r.removed) && r.removed.length > 0)
                    load(); })
                    .catch(() => { });
            }, [data, load]);
            const runDelete = async (rows) => {
                if (actionLock.current || rows.length === 0)
                    return;
                actionLock.current = true;
                const ids = rows.map((row) => row.id);
                setBusy('delete');
                setBusyRowIds(ids);
                try {
                    const r = await apiPost('/delete', { ids, confirm: true, withSubagents });
                    const results = Array.isArray(r.results) ? r.results : [];
                    const successes = results.filter((x) => x.ok).map((x) => x.id);
                    setSelected((previous) => previous.filter((id) => !successes.includes(id)));
                    const failures = results.filter((x) => !x.ok);
                    if (failures.length)
                        showToast(`已删除 ${successes.length}/${rows.length} 个；失败：${failures.map((x) => x.id + '（' + (x.error || '失败') + '）').join('、')}`);
                    else
                        showToast(`已删除 ${successes.length} 个会话`);
                    await load();
                }
                catch (e) {
                    showToast('删除失败: ' + String(e instanceof Error ? e.message : e));
                }
                finally {
                    actionLock.current = false;
                    if (mounted.current) {
                        setBusy(null);
                        setBusyRowIds([]);
                    }
                }
            };
            // 删除不可恢复：用内联确认条二次确认（不再用阻塞式 window.confirm），确认后才发请求。
            const onDelete = (rows) => {
                if (actionLock.current || rows.length === 0)
                    return;
                const cleanTitle = (t) => String(t ?? '（无标题）').replace(/[\r\n\u2028\u2029\u0000-\u001f]+/g, ' ').trim();
                setConfirmReq({
                    title: `确定删除 ${rows.length} 个会话？`,
                    items: rows.map((row) => ({ title: cleanTitle(row.title), id: String(row.id) })),
                    notes: withSubagents ? ['已勾选「连带子代理」：这些会话的后代子代理会一并删除。'] : [],
                    footnote: '将关闭已打开的空闲会话并删除会话目录与工作区记录。删除不可恢复。',
                    confirmLabel: `确认删除（${rows.length}）`,
                    action: async () => { await runDelete(rows); },
                });
            };
            const runArchiveIds = async (ids) => {
                if (actionLock.current || ids.length === 0)
                    return;
                actionLock.current = true;
                setBusy('archive');
                setBusyRowIds(ids);
                const archivedOk = [];
                const failed = [];
                try {
                    for (const id of ids) {
                        try {
                            const r = await apiPost('/archive', { id });
                            if (r.ok)
                                archivedOk.push(id);
                            else
                                failed.push(id + '（' + (r.error || '归档失败') + '）');
                        }
                        catch (e) {
                            failed.push(id + '（' + String(e instanceof Error ? e.message : e) + '）');
                        }
                    }
                    setSelected((previous) => previous.filter((id) => !archivedOk.includes(id)));
                    if (archivedOk.length > 0) {
                        // 归档可逆：toast 提供「撤销」，一键取消归档刚归档成功的会话
                        const undo = async () => {
                            try {
                                const r = await apiPost('/restore-archive', { ids: archivedOk });
                                if (!r.ok)
                                    throw new Error(r.error || '恢复失败');
                                showToast('已撤销归档，恢复 ' + (Array.isArray(r.restored) ? r.restored.length : archivedOk.length) + ' 个会话');
                                await load();
                            }
                            catch (e) {
                                showToast('撤销归档失败: ' + String(e instanceof Error ? e.message : e));
                            }
                        };
                        showToast(`已归档 ${archivedOk.length} 个会话` + (failed.length ? `，${failed.length} 个失败` : ''), undo);
                    }
                    else {
                        showToast('归档失败：' + (failed.join('；') || '未知错误'));
                    }
                    await load();
                }
                finally {
                    actionLock.current = false;
                    if (mounted.current) {
                        setBusy(null);
                        setBusyRowIds([]);
                    }
                }
            };
            const onArchive = (row) => { void runArchiveIds([row.id]); };
            const runRestoreIds = async (ids) => {
                if (actionLock.current || ids.length === 0)
                    return;
                actionLock.current = true;
                setBusy('restore');
                setBusyRowIds(ids);
                try {
                    const r = await apiPost('/restore-archive', { ids });
                    if (!r.ok)
                        throw new Error(r.error || '恢复归档失败');
                    const restoredCount = Array.isArray(r.restored) ? r.restored.length : 0;
                    setSelected((previous) => previous.filter((id) => !ids.includes(id)));
                    showToast(restoredCount === 0 && r.note ? r.note : `已取消归档，恢复 ${restoredCount} 个会话`);
                    await load();
                }
                catch (e) {
                    showToast('恢复归档失败: ' + String(e instanceof Error ? e.message : e));
                }
                finally {
                    actionLock.current = false;
                    if (mounted.current) {
                        setBusy(null);
                        setBusyRowIds([]);
                    }
                }
            };
            const onRestore = (row) => { void runRestoreIds([row.id]); };
            /**
             * 把一条「未分组」会话正式归入工作区（官方 workspaceRegistry 写链）。
             */
            const onAttach = async (row, workspace) => {
                if (actionLock.current)
                    return;
                actionLock.current = true;
                setBusy('attach');
                setBusyRowIds([row.id]);
                try {
                    const r = await apiPost('/attach', { id: row.id, workspaceId: String(workspace.id) });
                    if (!r.ok)
                        throw new Error(r.error || '归入工作区失败');
                    showToast(`已归入工作区「${workspace.title ?? workspace.id}」`);
                    await load();
                }
                catch (e) {
                    showToast('归入工作区失败: ' + String(e instanceof Error ? e.message : e));
                }
                finally {
                    actionLock.current = false;
                    if (mounted.current) {
                        setBusy(null);
                        setBusyRowIds([]);
                    }
                }
            };
            const onPrune = async (kind) => {
                if (actionLock.current)
                    return;
                actionLock.current = true;
                setBusy(kind);
                const label = kind === 'subagents' ? '已归档子代理' : '已归档空会话';
                const endpoint = kind === 'subagents' ? '/prune-subagents' : '/prune';
                try {
                    const preview = await apiPost(endpoint, {});
                    if (!preview.ok)
                        throw new Error(preview.error || '无法预览待清理会话');
                    const targets = preview.targets ?? [];
                    if (targets.length === 0) {
                        showToast(`没有可清理的${label}`);
                        return;
                    }
                    setConfirmReq({
                        title: `清理全部工作区的 ${targets.length} 个${label}？`,
                        items: targets.map((t) => ({ title: String(t.title ?? '（无标题）').replace(/[\r\n\u2028\u2029]+/g, ' ').trim(), id: String(t.id) })),
                        notes: ['仅限已归档、非当前、非运行的会话。'],
                        footnote: (kind === 'subagents' ? '将删除子代理的会话日志，主会话不会删除。' : '') + '删除不可恢复。',
                        confirmLabel: `确认清理（${targets.length}）`,
                        action: async () => {
                            actionLock.current = true;
                            setBusy(kind);
                            try {
                                const r = await apiPost(endpoint, { confirm: true, ids: targets.map((t) => t.id) });
                                if (!r.ok)
                                    throw new Error(r.error || '清理失败');
                                const okCount = (r.deleted ?? []).filter((d) => d.ok).length;
                                const failed = (r.deleted ?? []).filter((d) => !d.ok);
                                showToast(`已清理 ${okCount}/${targets.length} 个${label}` + (failed.length ? '；失败：' + failed.map((d) => d.id).join('、') : ''));
                                await load();
                            }
                            catch (e) {
                                showToast('清理失败: ' + String(e instanceof Error ? e.message : e));
                            }
                            finally {
                                actionLock.current = false;
                                if (mounted.current)
                                    setBusy(null);
                            }
                        },
                    });
                }
                catch (e) {
                    showToast('清理预览失败: ' + String(e instanceof Error ? e.message : e));
                }
                finally {
                    actionLock.current = false;
                    if (mounted.current)
                        setBusy(null);
                }
            };
            const onOpen = (row) => {
                if (!openSessionInHost(row.id))
                    showToast('当前环境未提供官方会话切换服务，请在左侧列表中打开该会话');
            };
            const sessions = data?.sessions ?? [];
            const current = data?.current ?? null;
            const workspaces = data?.workspaces ?? [];
            /**
             * 「幽灵归档」：归档集（workspaceRegistry.archivedSessionIds）里有这条 id，
             * 但磁盘上既没有会话目录、也没有语料行。
             *
             * 为什么必须显式列出来：官方只有 archiveSession、**没有 unarchive**，所以删除
             * 会话目录后归档标记会永久残留。以前面板对这类 id 完全不显示，用户看到的是
             * "统计说归档 23 条，列表里只有 10 条"——正是"有的归档我看不见"的另一半原因。
             * 这类条目只是把标记本身展示出来（告诉你这个 id 已经没有任何东西可删），
             * 因此不可选中、不可删除，也不会干扰多选。
             */
            const ghostRows = useMemo(() => {
                const ids = Array.isArray(data?.orphanArchivedIds) ? data.orphanArchivedIds : [];
                return ids.map((id) => ({
                    id: String(id),
                    title: null,
                    groupKey: '',
                    groupLabel: '未分组',
                    groupPath: '',
                    cwd: '',
                    archived: true,
                    blank: false,
                    subagent: false,
                    parentSessionId: null,
                    live: false,
                    canClose: false,
                    running: false,
                    current: false,
                    seeded: false,
                    diskOnly: false,
                    ghost: true,
                    diskNote: null,
                    createdAt: 0,
                    updatedAt: 0,
                    lastPromptAt: null,
                    turns: 0,
                    steps: 0,
                    sizeBytes: null,
                    fileMtime: null,
                    dir: null,
                }));
            }, [data]);
            const listSessions = useMemo(() => (showArchived && !showReadOnly ? [...sessions.filter((s) => !s.diskOnly), ...ghostRows] : sessions), [sessions, ghostRows, showArchived, showReadOnly]);
            /**
             * 可见性谓词（列表与「全选」共用同一套规则，避免两处口径漂移）。
             *
             * `ignore` 用来在算「全选 X」作用域时**豁免 X 自己的那个开关**：
             * 「显示归档」没勾时，`全选归档` 仍然应该数得到归档——否则按钮永远是 0 且置灰，
             * 看起来就像"显示归档坏了"（真实踩坑：归档 10 条恰好全是子代理，
             * 子代理开关默认关，于是 `全选归档（0）`、而 `全选非归档（24）` 反把那 10 条
             * 归档算了进去，语义完全错乱）。豁免只针对按钮自己那一个维度，
             * 搜索/工作区筛选等正交条件一律照旧生效。
             */
            const matchesFilters = (s, ignore) => {
                if (s.diskOnly && !showReadOnly)
                    return false;
                if ((s.subagent && !showSubagents) && ignore !== 'subagent')
                    return false;
                if ((s.archived && !showArchived) && ignore !== 'archived')
                    return false;
                if (s.blank && !s.current && !showBlank && ignore !== 'blank')
                    return false;
                if (groupFilter === '~~~') {
                    if (s.groupKey !== '')
                        return false;
                }
                else if (groupFilter && s.groupKey !== groupFilter)
                    return false;
                const q = query.trim().toLowerCase();
                if (q) {
                    const hay = `${s.title ?? ''} ${s.id} ${s.groupLabel} ${s.cwd}`.toLowerCase();
                    if (!hay.includes(q))
                        return false;
                }
                return true;
            };
            const filteredBase = useMemo(() => listSessions.filter((s) => matchesFilters(s)), [listSessions, query, showBlank, showArchived, showSubagents, showReadOnly, groupFilter]);
            // 「只看已选」：只显示已勾选的会话；groups 由 filtered 派生，因此分组头也只保留含已选项的工作区
            const filtered = useMemo(() => (onlySelected ? filteredBase.filter((s) => selected.includes(s.id)) : filteredBase), [filteredBase, onlySelected, selected]);
            /** 仅在多选态需要：排除「已选中」的，就是「只选 X」的采集范围 */
            const notYetSelected = (rows) => rows.filter((r) => !selected.includes(r.id));
            const groups = useMemo(() => {
                const map = new Map();
                for (const s of filtered) {
                    const gkey = s.groupKey === '' ? `~${s.groupLabel}` : s.groupKey;
                    const bucket = map.get(gkey);
                    if (bucket)
                        bucket.rows.push(s);
                    else
                        map.set(gkey, {
                            key: gkey,
                            label: s.groupKey === '' ? `未分组 · ${s.groupLabel}` : s.groupLabel,
                            path: s.groupPath,
                            rows: [s],
                        });
                }
                // 工作区顺序沿用 host 的注册顺序（workspaces 数组），未分组置底
                const order = new Map();
                (data?.workspaces ?? []).forEach((w, i) => order.set(w.id, i));
                return [...map.values()].sort((a, b) => {
                    const ai = order.has(a.key) ? order.get(a.key) : 10_000;
                    const bi = order.has(b.key) ? order.get(b.key) : 10_000;
                    return ai - bi;
                });
            }, [filtered, data]);
            const toggleGroup = (key) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
            /** 保存策略并显示错误（不再静默 catch） */
            const commitPolicy = async (patch) => {
                setPolicyBusy(true);
                setPolicyError(null);
                try {
                    const r = await policyPost(patch);
                    if (r && r.ok && r.policy)
                        setPolicy(r.policy);
                    else
                        setPolicyError(r?.error ? String(r.error) : '保存失败');
                }
                catch (e) {
                    setPolicyError(String(e?.message ?? e));
                }
                finally {
                    setPolicyBusy(false);
                }
            };
            /**
             * 数字框本地草稿：输入过程只改 draft，不触发请求、不禁用输入框（避免失焦）；
             * blur 或 Enter 时才校验范围并提交；空值/非法值直接还原当前配置，不写盘。
             */
            const numLabels = { autoArchiveDays: '自动归档天数', autoDeleteDays: '自动清理天数', checkIntervalMin: '检查间隔（分钟）' };
            const numField = (key, max) => ({
                type: 'number', min: 1, max, value: numDrafts[key] ?? String(policy?.[key] ?? ''),
                'aria-label': numLabels[key] ?? key,
                className: 'dshsm-input dshsm-num' + (numDrafts[key] !== undefined && numDrafts[key].trim() !== '' && !Number.isFinite(Number(numDrafts[key])) ? ' dshsm-num-invalid' : ''),
                onChange: (e) => setNumDrafts((prev) => ({ ...prev, [key]: e.target.value })),
                onBlur: () => commitNumField(key, max),
                onKeyDown: (e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        e.target?.blur?.();
                        commitNumField(key, max);
                    }
                },
            });
            const commitNumField = async (key, max) => {
                const raw = numDrafts[key];
                if (raw === undefined)
                    return;
                setNumDrafts((prev) => { const next = { ...prev }; delete next[key]; return next; });
                const trimmed = raw.trim();
                if (trimmed === '')
                    return;
                const n = Number(trimmed);
                if (!Number.isFinite(n))
                    return;
                const v = Math.max(1, Math.min(max, Math.trunc(n)));
                if (v !== policy[key])
                    await commitPolicy({ [key]: v });
            };
            /** 是否是可批量删除的对象：跳过当前会话、运行中、幽灵归档与只读条目。 */
            const isSelectable = (s) => s.current !== true && s.running !== true && s.ghost !== true && s.diskOnly !== true;
            const selectable = filtered.filter(isSelectable);
            // 基于全集而非 filtered：搜索/切换筛选隐藏了已选行时，已选计数和「删除所选」仍对应全部已选，
            // 避免出现「计数只剩 1、实际点删除后另有 3 条暗中留着」的口径分裂。
            const selectedRows = sessions.filter((s) => isSelectable(s) && selected.includes(s.id));
            useEffect(() => { if (onlySelected && selectedRows.length === 0)
                setOnlySelected(false); }, [onlySelected, selectedRows.length]);
            const toggleSelected = (id) => setSelected((previous) => previous.includes(id) ? previous.filter((x) => x !== id) : [...previous, id]);
            /**
             * 快速全选：把满足条件的那部分**未选中**的行追加进选择集（不清空已选）。
             *
             * 为什么按条件而不是只留一个"全选当前结果"：面板里可见行经常混着归档、
             * 子代理、空会话三类，用户的实际诉求是"把归档的/子代理的全选出来删掉"，
             * 逐行勾太累；而一次把所有可见行（含正在用的主会话邻居）全勾上又太危险。
             * 所以给出一组收窄的全选按钮，删除前仍会二次确认。
             *
             * 作用域**不是**"当前可见行"（`filtered`），而是按维度豁免自己那个开关后的集合：
             * 「全选归档」在「显示归档」没勾时也要能圈到归档。同时点击时会把被藏住的维度
             * 自动打开（`reveal`），否则会出现"选中 10 条却只看得到 2 条"的悬空状态。
             * 删除前仍会逐条列出确认。
             */
            const selectMany = (rows, reveal) => {
                if (reveal?.archived === true && !showArchived)
                    setShowArchived(true);
                if (reveal?.subagent === true && !showSubagents)
                    setShowSubagents(true);
                if (reveal?.blank === true && !showBlank)
                    setShowBlank(true);
                const ids = rows.filter((r) => isSelectable(r)).map((r) => r.id);
                const idSet = new Set(ids);
                const allIn = ids.length > 0 && ids.every((id) => selected.includes(id));
                setSelected((previous) => {
                    if (allIn)
                        return previous.filter((id) => !idSet.has(id));
                    const next = new Set(previous);
                    for (const id of ids)
                        next.add(id);
                    return [...next];
                });
            };
            const scopeSelectedState = (rows) => {
                const ids = rows.filter((r) => isSelectable(r)).map((r) => r.id);
                if (ids.length === 0)
                    return 'none';
                const hit = ids.filter((id) => selected.includes(id)).length;
                return hit === ids.length ? 'all' : (hit > 0 ? 'some' : 'none');
            };
            /**
             * 各维度的"全选"作用域。归档与子代理是**两个独立维度**，交集必须单独给按钮：
             * `全选归档` 是归档 ∩ 全部，`全选归档子代理` 才是 归档 ∩ 子代理。
             *
             * 关键修正：作用域用 `matchesFilters(s, 豁免自己那个开关)` 计算，而不是直接复用
             * `filtered`。归档 10 条全是子代理时，若复用 `filtered`（子代理开关默认关），
             * `全选归档` 会算成 0，而 `全选非归档` 反而把这 10 条归档吞进去——正是用户
             * 反馈的"显示归档了却不能全选归档"。
             */
            const bulk = {
                /** 已归档（含其中的子代理） —— 「只选归档」的作用域 */
                archived: listSessions.filter((s) => isSelectable(s) && s.archived === true && matchesFilters(s, 'archived')),
                /** 空会话（含其中的子代理） —— 「只选空会话」的作用域 */
                blank: listSessions.filter((s) => isSelectable(s) && s.blank === true && matchesFilters(s, 'blank')),
                /** 子代理（全部，作为「连带」叠加项） */
                subagents: listSessions.filter((s) => isSelectable(s) && s.subagent === true && matchesFilters(s, 'subagent')),
                /**
                 * 孤儿子代理：父会话**已经被删除**、只剩自己的子代理。
                 *
                 * 为什么需要单独一类：正常删父会话时若没勾「连带子代理」，子代理会留下来变成
                 * 无主的孤儿——它们仍占磁盘、仍出现在列表里，但没有任何父会话可以顺藤摸瓜找到。
                 * 这类只能靠 `parentSessionId` 反查「语料里还有没有这个父」来识别。
                 */
                orphanSubagents: listSessions.filter((s) => isSelectable(s) && s.subagent === true
                    && typeof s.parentSessionId === 'string' && s.parentSessionId !== ''
                    && !listSessions.some((p) => p.id === s.parentSessionId)
                    && matchesFilters(s, 'subagent')),
                active: listSessions.filter((s) => isSelectable(s) && s.archived !== true && matchesFilters(s, 'archived')),
                archivedSubagents: listSessions.filter((s) => isSelectable(s) && s.archived === true && s.subagent === true && matchesFilters(s, 'archived')),
                activeSubagents: listSessions.filter((s) => isSelectable(s) && s.archived !== true && s.subagent === true && matchesFilters(s, 'archived')),
            };
            /**
             * 「只选 X」的最终集合：主作用域 + （可选的）其子代理。
             *
             * 用户要的是「只选归档 / 只选空会话，然后可以选择是否关联子代理」，
             * 不是一堆「全选归档子代理 / 全选非归档子代理」的组合按钮。
             * `withSubagents` 复选框就是那个总开关（文案：连带子代理）。
             */
            const expandScope = (rows) => {
                if (!withSubagents)
                    return rows;
                const ids = new Set(rows.map((s) => s.id));
                // 只连带**所选会话的后代**（含多级子代理），绝不把无关会话的子代理圈进来
                for (let grew = true; grew;) {
                    grew = false;
                    for (const s of sessions) {
                        if (!isSelectable(s) || s.subagent !== true || ids.has(s.id))
                            continue;
                        if (typeof s.parentSessionId === 'string' && ids.has(s.parentSessionId)) {
                            ids.add(s.id);
                            grew = true;
                        }
                    }
                }
                return sessions.filter((s) => ids.has(s.id));
            };
            /**
             * 「全选」按钮上的计数 = 实际会被选中的条数（`bulk.*`，已豁免该维度自己的显示开关）。
             *
             * 所以按钮数字与「显示归档/显示子代理」开关**无关**：截图里两个开关都没勾，
             * 按钮依然应显示 `全选归档（10）`，而不是恒为 0 的 0——那正是用户报的
             * "显示归档了却不能全选归档"（原实现把作用域绑在 `filtered` 上，而 `filtered`
             * 已经被开关裁过一遍）。
             *
             * 「有多少条现在看不到」用真实的 `sessions`／`filtered` 比较得出，不能用
             * `matchesFilters` 去算：那是**当前开关值**下的谓词，拿它过滤 `showArchived=false`
             * 得出的集合恒为空，提示会永远是 0。下面这两个提示是在渲染期现算的。
             */
            const hiddenByArchivedSwitch = sessions.filter((s) => bulk.archived.includes(s) && !filtered.includes(s)).length;
            const hiddenBySubagentSwitch = sessions.filter((s) => bulk.subagents.includes(s) && !filtered.includes(s)).length;
            const hiddenBySwitch = { archived: hiddenByArchivedSwitch, subagents: hiddenBySubagentSwitch };
            const bulkCounts = {
                archived: bulk.archived.length,
                blank: bulk.blank.length,
                /** 「只选归档」在连带子代理开启时的实际条数 */
                archivedWithSub: expandScope(bulk.archived).length,
                /** 「只选空会话」在连带子代理开启时的实际条数 */
                blankWithSub: expandScope(bulk.blank).length,
                active: bulk.active.length,
                subagents: bulk.subagents.length,
                orphanSubagents: bulk.orphanSubagents.length,
                archivedSubagents: bulk.archivedSubagents.length,
                activeSubagents: bulk.activeSubagents.length,
                selectable: selectable.length,
                selected: selectedRows.length,
            };
            const nodes = [];
            for (const group of groups) {
                const isCollapsed = collapsed[group.key] === true;
                nodes.push(React.createElement('div', {
                    key: 'g-' + group.key,
                    className: 'dshsm-group',
                    'data-collapsed': isCollapsed ? 'true' : 'false',
                }, React.createElement('button', {
                    type: 'button',
                    className: 'dshsm-group-toggle',
                    'aria-expanded': !isCollapsed,
                    onClick: () => toggleGroup(group.key),
                    title: (isCollapsed ? '展开' : '折叠') + '分组「' + group.label + '」',
                }, React.createElement('span', { className: 'dshsm-group-caret', 'data-collapsed': isCollapsed ? 'true' : 'false' }, '▼'), React.createElement('span', { className: 'dshsm-group-name' }, group.label), React.createElement('span', { className: 'dshsm-group-count' }, String(group.rows.length))), group.path
                    ? React.createElement('div', { className: 'dshsm-group-folder-area' }, React.createElement('button', {
                        type: 'button',
                        className: 'dshsm-folder-btn',
                        title: '在资源管理器中打开目录：' + group.path,
                        'aria-label': '打开目录 ' + group.path,
                        onClick: (e) => {
                            e.stopPropagation();
                            openFolderInSystem(group.path)
                                .then((r) => { if (!r || !r.ok)
                                showToast('打开目录失败：' + (r?.error ?? '未知错误')); })
                                .catch((err) => showToast('打开目录失败：' + (err?.message ?? String(err))));
                        },
                    }, React.createElement(FolderIcon)), React.createElement('button', {
                        type: 'button',
                        className: 'dshsm-group-path-btn',
                        title: '点击在资源管理器中打开：' + group.path,
                        onClick: () => {
                            openFolderInSystem(group.path)
                                .then((r) => { if (!r || !r.ok)
                                showToast('打开目录失败：' + (r?.error ?? '未知错误')); })
                                .catch((err) => showToast('打开目录失败：' + (err?.message ?? String(err))));
                        },
                    }, group.path))
                    : React.createElement('span', { className: 'dshsm-group-spacer' })));
                if (isCollapsed)
                    continue;
                for (const row of group.rows) {
                    nodes.push(React.createElement(SessionRowView, {
                        key: row.id,
                        row,
                        rowBusy: busyRowIds.includes(row.id),
                        // 全局动作（prune/清理子代理/批量删除）期间整表只读，避免并发写
                        anyBusy: busy === 'blank' || busy === 'subagents' || busy === 'delete',
                        onDelete,
                        onArchive,
                        onRestore,
                        onAttach,
                        onOpen,
                        workspaces,
                        multiSelect,
                        selectable: isSelectable(row),
                        selected: selected.includes(row.id),
                        onSelect: toggleSelected,
                        menuOpen: menuId === row.id,
                        onMenu: setMenuId,
                    }));
                }
            }
            if (nodes.length === 0 && loading) {
                nodes.push(React.createElement('div', { key: 'loading', className: 'dshsm-empty' }, React.createElement('div', { className: 'dshsm-empty-text' }, '加载中…'), React.createElement('div', { className: 'dshsm-muted' }, '正在读取会话列表')));
            }
            else if (nodes.length === 0 && error !== null && data === null) {
                nodes.push(React.createElement('div', { key: 'load-error', className: 'dshsm-empty' }, React.createElement('div', { className: 'dshsm-empty-text' }, '会话列表读取失败'), React.createElement('div', { className: 'dshsm-muted' }, error), React.createElement('button', { type: 'button', className: 'dshsm-btn', style: { marginTop: '6px' }, onClick: () => { void load(); } }, '重试')));
            }
            else if (nodes.length === 0 && !loading) {
                nodes.push(React.createElement('div', { key: 'empty', className: 'dshsm-empty' }, React.createElement('div', { className: 'dshsm-empty-badge', 'aria-hidden': 'true' }, '⌕'), React.createElement('div', { className: 'dshsm-empty-text' }, query.trim() !== '' ? `没有匹配「${query}」的会话` : '当前筛选下没有会话'), React.createElement('div', { className: 'dshsm-muted' }, query.trim() !== '' ? '换个关键词，或清除搜索条件后再试' : '可以在「筛选」里打开空会话、归档或子代理显示'), query.trim() !== ''
                    ? React.createElement('button', { type: 'button', className: 'dshsm-btn', style: { marginTop: '6px' }, onClick: () => setQuery('') }, '清空搜索')
                    : React.createElement('button', { type: 'button', className: 'dshsm-btn', style: { marginTop: '6px' }, onClick: () => openMenu('filter') }, '打开筛选')));
            }
            const listWrap = fill
                ? { flex: '1', minHeight: '0', overflowY: 'auto', padding: '2px 6px 2px 4px', margin: '0 -6px 0 -4px' }
                : { overflowY: 'auto', maxHeight: '420px', padding: '2px 6px 2px 4px', margin: '0 -6px 0 -4px' };
            const rootStyle = fill
                ? { flex: '1', minHeight: '0', display: 'flex', flexDirection: 'column' }
                : {};
            // 「清理」只针对**已归档**的会话（含已归档的子代理）。
            // 未归档的一律不算候选——归档是用户的明确取舍，清理只负责回收已归档的残骸。
            // 筛选按钮上的角标：当前开了几个显示开关
            const filterBadge = [showBlank, showArchived, showSubagents, showReadOnly].filter(Boolean).length;
            const blankCount = sessions.filter((s) => s.blank && s.archived && !s.running && !s.current).length;
            const inactiveCount = sessions.filter((s) => s.subagent && s.archived && !s.running && !s.current).length;
            const readOnlyCount = sessions.filter((s) => s.diskOnly === true).length;
            const ghostCount = Array.isArray(data?.orphanArchivedIds) ? data.orphanArchivedIds.length : 0;
            const toggle = (label, checked, onChange) => React.createElement('label', { className: 'dshsm-chk' }, React.createElement('input', { type: 'checkbox', checked, onChange: (e) => onChange(e.target.checked) }), label);
            return React.createElement('div', { className: 'dshsm-body', style: rootStyle }, 
            // 内联确认条（替代阻塞式 confirm）
            confirmReq !== null ? React.createElement('div', { className: 'dshsm-confirm-bar', role: 'alertdialog', 'aria-label': confirmReq.title }, React.createElement('div', { className: 'dshsm-confirm-head' }, React.createElement('span', { className: 'dshsm-confirm-icon', 'aria-hidden': 'true' }, '!'), React.createElement('span', { className: 'dshsm-confirm-title' }, confirmReq.title)), confirmReq.notes && confirmReq.notes.length > 0
                ? React.createElement('div', { className: 'dshsm-confirm-notes' }, ...confirmReq.notes.map((n, i) => React.createElement('div', { key: i }, n)))
                : null, React.createElement('div', { className: 'dshsm-confirm-items' }, ...confirmReq.items.map((it, i) => React.createElement('div', { key: it.id + '-' + i, className: 'dshsm-confirm-item' }, React.createElement('span', { className: 'dshsm-confirm-item-title', title: it.title }, it.title), React.createElement('span', { className: 'dshsm-confirm-item-id', title: it.id }, it.id.replace(/^session-/, ''))))), confirmReq.footnote ? React.createElement('div', { className: 'dshsm-confirm-foot' }, confirmReq.footnote) : null, React.createElement('div', { className: 'dshsm-confirm-actions' }, React.createElement('button', { type: 'button', className: 'dshsm-btn', disabled: busy !== null, onClick: () => setConfirmReq(null) }, '取消'), React.createElement('button', {
                type: 'button', className: 'dshsm-btn dshsm-btn-danger-solid', disabled: busy !== null,
                onClick: () => { const req = confirmReq; setConfirmReq(null); void req.action(); },
            }, busy !== null ? '处理中…' : confirmReq.confirmLabel))) : null, toast !== null ? React.createElement('div', { className: 'dshsm-toast', role: 'status', 'aria-live': 'polite' }, React.createElement('span', { style: { flex: '1 1 auto' } }, toast.text), toast.undo ? React.createElement('button', {
                type: 'button', className: 'dshsm-btn dshsm-btn-ghost',
                onClick: () => { const undo = toast.undo; setToast(null); if (undo)
                    void undo(); },
            }, '撤销') : null, React.createElement('button', { type: 'button', className: 'dshsm-btn dshsm-btn-ghost', 'aria-label': '关闭提示', onClick: () => setToast(null) }, '×')) : null, React.createElement('div', { ref: controlsRef, className: 'dshsm-controls' }, React.createElement('div', { className: 'dshsm-toolbar dshsm-toolbar-top' }, React.createElement(WorkspaceSelect, {
                value: groupFilter,
                options: [
                    { value: '', label: '全部工作区', count: sessions.length },
                    ...(data?.workspaces ?? []).map((w) => ({ value: w.id, label: w.title, count: w.count })),
                    { value: '~~~', label: '（仅未分组）', count: null },
                ],
                onChange: (v) => setGroupFilter(v),
            }), React.createElement('div', { className: 'dshsm-search-wrap' }, React.createElement('input', {
                className: 'dshsm-input',
                placeholder: '搜索标题 / id / 路径…',
                'aria-label': '搜索会话',
                value: query,
                onChange: (e) => setQuery(e.target.value),
            }), query !== '' ? React.createElement('button', {
                type: 'button', className: 'dshsm-search-clear', 'aria-label': '清空搜索',
                onClick: () => setQuery(''),
            }, '×') : null), React.createElement('button', { type: 'button', className: 'dshsm-btn', style: { marginLeft: 'auto' }, disabled: loading || busy !== null, onClick: load, title: '重新读取会话列表' }, loading ? '刷新中…' : '刷新')), React.createElement('div', { className: 'dshsm-toolbar dshsm-toolbar-actions' }, React.createElement('button', {
                type: 'button',
                className: 'dshsm-btn',
                'aria-pressed': menu === 'filter' || filterBadge > 0,
                'aria-expanded': menu === 'filter',
                title: '筛选：控制列表里显示哪几类会话',
                onClick: () => openMenu(menu === 'filter' ? null : 'filter'),
            }, React.createElement('span', null, '筛选'), filterBadge > 0 ? React.createElement('span', { className: 'dshsm-badge-count' }, String(filterBadge)) : null, React.createElement('span', { style: { fontSize: '10px', opacity: '.55' } }, menu === 'filter' ? '▴' : '▾')), React.createElement('button', {
                type: 'button',
                className: 'dshsm-btn',
                'aria-pressed': menu === 'cleanup',
                'aria-expanded': menu === 'cleanup',
                title: '清理：只清理「已归档」的会话，未归档的不会被删',
                onClick: () => openMenu(menu === 'cleanup' ? null : 'cleanup'),
            }, '清理' + (menu === 'cleanup' ? ' ▴' : ' ▾')), React.createElement('button', {
                type: 'button',
                className: 'dshsm-btn',
                'aria-pressed': menu === 'batch' || multiSelect,
                'aria-expanded': menu === 'batch',
                title: '批量操作：多选后归档 / 删除（收起面板不会清空已选）',
                onClick: () => { const nextOpen = menu !== 'batch'; setMenu(nextOpen ? 'batch' : null); if (nextOpen)
                    setMultiSelect(true); },
            }, '批量操作' + (multiSelect ? '（' + selectedRows.length + '）' : '') + (menu === 'batch' ? ' ▴' : ' ▾')), policy !== null ? React.createElement('button', {
                type: 'button',
                className: 'dshsm-btn',
                'aria-pressed': menu === 'settings',
                'aria-expanded': menu === 'settings',
                title: (policy.autoArchiveEnabled || policy.autoDeleteEnabled ? '已开启自动策略 · ' : '') + '设置：定期自动归档 / 自动清理',
                onClick: () => openMenu(menu === 'settings' ? null : 'settings'),
            }, '设置') : null, React.createElement('span', { className: 'dshsm-right-info' }, onlySelected
                ? '只看已选 · ' + filtered.length + ' 行 '
                : '共 ' + filtered.length + ' 行 ', bulkCounts.selected > 0
                ? React.createElement('button', {
                    type: 'button',
                    className: 'dshsm-only-pill',
                    'aria-pressed': onlySelected,
                    title: onlySelected ? '取消只看已选，显示全部会话' : '点击只看已选会话（列表只保留已选行和对应工作区）',
                    onClick: () => setOnlySelected(!onlySelected),
                }, (onlySelected ? '✓ 只看已选 ' : '已选 ') + bulkCounts.selected + (onlySelected ? '' : ' · 只看'))
                : null)), 
            // 筛选面板
            menu === 'filter' ? React.createElement('div', { className: 'dshsm-menu-panel' }, React.createElement('button', { type: 'button', className: 'dshsm-panel-close', title: '收起面板（Esc）', 'aria-label': '收起面板', onClick: () => setMenu(null) }, '×'), React.createElement('div', { className: 'dshsm-menu-title' }, '显示哪些会话'), React.createElement('div', { className: 'dshsm-menu-grid' }, toggle('空会话', showBlank, setShowBlank), toggle('归档会话', showArchived, setShowArchived), toggle('子代理会话', showSubagents, setShowSubagents), toggle('只读（新版日志）', showReadOnly, setShowReadOnly)), React.createElement('div', { className: 'dshsm-muted' }, '仅影响列表显示，不会删除任何数据。')) : null, 
            // 清理面板
            menu === 'cleanup' ? React.createElement('div', { className: 'dshsm-menu-panel' }, React.createElement('button', { type: 'button', className: 'dshsm-panel-close', title: '收起面板（Esc）', 'aria-label': '收起面板', onClick: () => setMenu(null) }, '×'), React.createElement('div', { className: 'dshsm-menu-title' }, '清理已归档会话'), React.createElement('div', { className: 'dshsm-menu-row' }, React.createElement('button', {
                type: 'button', className: 'dshsm-btn',
                disabled: blankCount === 0 || loading || busy !== null,
                title: '清理已归档的空会话（执行前会列出清单确认）',
                onClick: () => onPrune('blank'),
            }, busy === 'blank' ? '清理中…' : '清理已归档空会话（' + blankCount + '）'), React.createElement('button', {
                type: 'button', className: 'dshsm-btn',
                disabled: inactiveCount === 0 || loading || busy !== null,
                title: '清理已归档的子代理会话（主会话不会删）',
                onClick: () => onPrune('subagents'),
            }, busy === 'subagents' ? '清理中…' : '清理已归档子代理（' + inactiveCount + '）')), React.createElement('div', { className: 'dshsm-muted' }, '只清理已归档的会话，未归档会话永远不会被清理。删除不可恢复。')) : null, 
            // 批量面板
            menu === 'batch' ? React.createElement('div', { className: 'dshsm-menu-panel' }, React.createElement('button', { type: 'button', className: 'dshsm-panel-close', title: '收起面板（Esc）', 'aria-label': '收起面板', onClick: () => setMenu(null) }, '×'), React.createElement('div', { className: 'dshsm-menu-row' }, React.createElement('label', { className: 'dshsm-chk-inline' }, React.createElement('input', {
                type: 'checkbox',
                checked: selectable.length > 0 && selectedRows.length === selectable.length,
                disabled: busy !== null || !selectable.length,
                onChange: (e) => setSelected(e.target.checked ? selectable.map((s) => s.id) : []),
            }), '全选当前结果'), React.createElement('span', { className: 'dshsm-toolbar-sep' }), React.createElement('span', { className: 'dshsm-muted' }, '快捷选择'), ...[
                { key: 'archived', label: '归档', scope: expandScope(bulk.archived), count: withSubagents ? bulkCounts.archivedWithSub : bulkCounts.archived, disabled: bulkCounts.archived === 0, reveal: { archived: true, subagent: withSubagents }, hint: '已归档会话' },
                { key: 'blank', label: '空会话', scope: expandScope(bulk.blank), count: withSubagents ? bulkCounts.blankWithSub : bulkCounts.blank, disabled: bulkCounts.blank === 0, reveal: { archived: true, subagent: withSubagents, blank: true }, hint: '空会话' },
                { key: 'subagents', label: '子代理', scope: bulk.subagents, count: bulkCounts.subagents, disabled: bulkCounts.subagents === 0, reveal: { archived: true, subagent: true }, hint: '子代理' },
                { key: 'orphan', label: '孤儿', scope: bulk.orphanSubagents, count: bulkCounts.orphanSubagents, disabled: bulkCounts.orphanSubagents === 0, reveal: { archived: true, subagent: true }, hint: '父会话已删除的子代理' },
            ].map((item) => {
                const st = scopeSelectedState(item.scope);
                const pressed = st !== 'none';
                const tip = st === 'all'
                    ? `已选中 · 再次点击取消这 ${item.count} 条${item.hint}`
                    : st === 'some'
                        ? `已选其中一部分 · 点击选全 ${item.count} 条（选全后再点一次即可取消）`
                        : `点击选中 ${item.count} 条${item.hint}（自动打开对应显示开关）`;
                return React.createElement('button', {
                    key: item.key,
                    type: 'button',
                    className: 'dshsm-btn dshsm-quick-btn',
                    'aria-pressed': pressed,
                    'data-partial': st === 'some' ? 'true' : 'false',
                    disabled: busy !== null || item.disabled,
                    title: tip,
                    onClick: () => selectMany(item.scope, item.reveal),
                }, item.label + '（' + item.count + '）');
            })), React.createElement('div', { className: 'dshsm-menu-row' }, React.createElement('label', { className: 'dshsm-chk-inline' }, React.createElement('input', { type: 'checkbox', checked: withSubagents, onChange: (e) => setWithSubagents(e.target.checked) }), '连带子代理'), React.createElement('span', { className: 'dshsm-toolbar-sep' }), React.createElement('button', {
                type: 'button', className: 'dshsm-btn',
                disabled: busy !== null || selectedRows.filter((s) => !s.archived).length === 0,
                onClick: () => { void runArchiveIds(selectedRows.filter((s) => !s.archived).map((s) => s.id)); },
            }, busy === 'archive' ? '归档中…' : '归档所选（' + selectedRows.filter((s) => !s.archived).length + '）'), React.createElement('button', {
                type: 'button', className: 'dshsm-btn',
                disabled: busy !== null || selectedRows.filter((s) => s.archived).length === 0,
                onClick: () => { void runRestoreIds(selectedRows.filter((s) => s.archived).map((s) => s.id)); },
            }, busy === 'restore' ? '恢复中…' : '取消归档（' + selectedRows.filter((s) => s.archived).length + '）'), React.createElement('button', {
                type: 'button', className: 'dshsm-btn dshsm-btn-danger',
                disabled: !selectedRows.length || busy !== null || loading,
                onClick: () => onDelete(selectedRows),
            }, busy === 'delete' ? '删除中…' : '删除所选（' + selectedRows.length + '）'), React.createElement('button', { type: 'button', className: 'dshsm-btn dshsm-btn-ghost', disabled: busy !== null || selectedRows.length === 0, onClick: () => { setSelected([]); setOnlySelected(false); } }, '清空选择'), React.createElement('button', {
                type: 'button',
                className: 'dshsm-btn dshsm-only-btn',
                'aria-pressed': onlySelected,
                disabled: selectedRows.length === 0,
                title: onlySelected ? '点击恢复显示全部会话（保留当前勾选）' : '只显示已勾选的会话，方便核对后再批量操作',
                onClick: () => setOnlySelected(!onlySelected),
            }, onlySelected ? '✓ 只看已选' : '只看已选'), React.createElement('button', {
                type: 'button', className: 'dshsm-btn dshsm-btn-ghost', style: { marginLeft: 'auto' },
                disabled: busy !== null,
                onClick: () => { setSelected([]); setMultiSelect(false); setOnlySelected(false); setMenu(null); },
            }, '退出多选'))) : null, 
            // 设置面板
            menu === 'settings' && policy === null ? React.createElement('div', { className: 'dshsm-menu-panel' }, React.createElement('button', { type: 'button', className: 'dshsm-panel-close', title: '收起面板（Esc）', onClick: () => setMenu(null) }, '×'), React.createElement('div', { className: 'dshsm-muted', style: { padding: '4px 0' } }, policyLoading ? '正在读取自动清理设置…' : (policyError ? '读取设置失败：' + policyError : '尚未读取设置')), !policyLoading ? React.createElement('div', null, React.createElement('button', { type: 'button', className: 'dshsm-btn', onClick: () => openMenu('settings') }, '重新加载设置')) : null) : null, menu === 'settings' && policy !== null ? React.createElement('div', { className: 'dshsm-menu-panel' }, React.createElement('button', { type: 'button', className: 'dshsm-panel-close', title: '收起面板（Esc）', 'aria-label': '收起面板', onClick: () => setMenu(null) }, '×'), React.createElement('div', { className: 'dshsm-menu-title' }, React.createElement('span', null, '自动归档与自动清理'), policyBusy ? React.createElement('span', { className: 'dshsm-muted' }, '保存中…') : null), React.createElement('div', { className: 'dshsm-policy-list' }, React.createElement('div', { className: 'dshsm-policy-row' }, React.createElement('div', { className: 'dshsm-policy-left' }, React.createElement('span', { className: 'dshsm-policy-name' }, '自动归档'), React.createElement('span', { className: 'dshsm-policy-desc' }, policy.autoArchiveEnabled ? '超过设定天数未提问的会话自动归档' : '开启后按闲置天数自动归档')), React.createElement('div', { className: 'dshsm-policy-right' }, policy.autoArchiveEnabled ? React.createElement('input', numField('autoArchiveDays', 3650)) : null, policy.autoArchiveEnabled ? React.createElement('span', null, '天') : null, React.createElement(Switch, { checked: policy.autoArchiveEnabled === true, disabled: policyBusy, label: '自动归档', onChange: (n) => { void commitPolicy({ autoArchiveEnabled: n }); } }))), React.createElement('div', { className: 'dshsm-policy-row' }, React.createElement('div', { className: 'dshsm-policy-left' }, React.createElement('span', { className: 'dshsm-policy-name' }, '自动清理'), React.createElement('span', { className: 'dshsm-policy-desc' }, '仅删除已归档会话，未归档永不自动删除')), React.createElement('div', { className: 'dshsm-policy-right' }, policy.autoDeleteEnabled ? React.createElement('span', null, '归档满') : null, policy.autoDeleteEnabled ? React.createElement('input', numField('autoDeleteDays', 3650)) : null, policy.autoDeleteEnabled ? React.createElement('span', null, '天') : null, React.createElement(Switch, { checked: policy.autoDeleteEnabled === true, disabled: policyBusy, label: '自动清理', onChange: (n) => { void commitPolicy({ autoDeleteEnabled: n }); } }))), React.createElement('div', { className: 'dshsm-policy-row' }, React.createElement('div', { className: 'dshsm-policy-left' }, React.createElement('span', { className: 'dshsm-policy-name' }, '连带子代理'), React.createElement('span', { className: 'dshsm-policy-desc' }, policy.autoDeleteEnabled ? '自动清理时一并清理已归档子代理' : '需先开启「自动清理」')), React.createElement('div', { className: 'dshsm-policy-right' }, React.createElement(Switch, { checked: policy.autoDeleteSubagents === true, disabled: policyBusy || policy.autoDeleteEnabled !== true, label: '连带子代理', onChange: (n) => { void commitPolicy({ autoDeleteSubagents: n }); } }))), React.createElement('div', { className: 'dshsm-policy-row' }, React.createElement('div', { className: 'dshsm-policy-left' }, React.createElement('span', { className: 'dshsm-policy-name' }, '检查间隔'), React.createElement('span', { className: 'dshsm-policy-desc' }, '后台检查一次自动策略的频率')), React.createElement('div', { className: 'dshsm-policy-right' }, React.createElement('input', numField('checkIntervalMin', 1440)), React.createElement('span', null, '分钟'), React.createElement('button', {
                type: 'button', className: 'dshsm-btn', style: { marginLeft: '6px' }, disabled: policyBusy,
                onClick: async () => {
                    setPolicyBusy(true);
                    try {
                        const r = await policyPost({ run: true, confirm: false });
                        const res = r && r.result;
                        if (res)
                            showToast('预览（未执行任何操作）：可自动归档 ' + (res.archiveCandidates || []).length + ' 条，可自动清理 ' + (res.deleteCandidates || []).length + ' 条');
                    }
                    catch (e) {
                        showToast('预览失败: ' + String(e instanceof Error ? e.message : e));
                    }
                    finally {
                        setPolicyBusy(false);
                    }
                },
            }, policyBusy ? '…' : '预览一次')))), policyError ? React.createElement('div', { className: 'dshsm-error', style: { marginBottom: 0 } }, '保存失败：' + policyError) : null) : null), React.createElement('div', { role: 'status', 'aria-live': 'polite', className: 'dshsm-status' }, loading ? React.createElement('span', { className: 'dshsm-spinner' }) : null, React.createElement('span', null, status)), error !== null ? React.createElement('div', { role: 'alert', className: 'dshsm-error' }, '⚠ ' + error) : null, hiddenBySwitch.archived > 0
                ? React.createElement('div', { className: 'dshsm-note' }, `另有 ${hiddenBySwitch.archived} 条归档会话未显示在列表中（受「筛选」开关影响）；在「批量操作」里点「归档（${hiddenBySwitch.archived}）」会自动显示并选中它们。`)
                : null, readOnlyCount > 0 && !showReadOnly
                ? React.createElement('div', { className: 'dshsm-note dshsm-note-warn' }, `另有 ${readOnlyCount} 条会话的日志格式较新，当前版本读不出正文；可在「筛选」中勾选「只读（新版日志）」查看。`)
                : null, ghostCount > 0 && (showArchived || showReadOnly)
                ? React.createElement('div', { className: 'dshsm-note dshsm-note-ghost' }, `归档集里还有 ${ghostCount} 条 id 已经没有任何会话目录（历史删除留下的归档标记），已单独列出、不可删除。`)
                : null, React.createElement('div', { style: listWrap }, nodes));
        }
        /**
         * `sidebar.panellist` 的图标。
         *
         * 官方 `PluginsPanelIcon` 的写法就是**直接返回图标**，不自己套尺寸容器 ——
         * 28×28 的居中盒子由官方 `.panelGlyph` 提供。照抄这个写法，图标大小与
         * 文字起点才会和「插件」那一行逐像素一致（自己再加 width/height/line-height
         * 反而会和官方盒子的 flex 居中打架，出现基线偏移）。
         */
        function SessionConsoleGlyph(props) {
            const size = typeof props?.size === 'number' ? props.size : 16;
            if (IconListPen === null)
                return React.createElement('span', { 'aria-hidden': 'true' }, '≡');
            return React.createElement(IconListPen, { size });
        }
        /**
         * 全局面板本体：注册进 `main` 槽（keyed by PANEL_ID）。
         *
         * 切换靠侧边栏那一列（官方 `sidebar.panellist`），所以这里**不再放关闭按钮**：
         * 曾经那个 X 走 `ctx.layout.selectPanel(null)`，但 `ctx.slots.inject` 回调里拿到的
         * 是 slots 服务的子上下文，直接读 `ctx.layout` 会触发 cordis 的注入守卫抛错，
         * 又被自身的 catch 吞掉 —— 表现就是"点了没反应"。要去掉面板本来也只需点侧边栏
         * 的「对话」或「插件」，这个按钮属于多余控件，删掉更干净。
         */
        function SessionConsolePanel() {
            return React.createElement('div', { className: 'dshsm-panel', role: 'region', 'aria-label': '会话管理' }, React.createElement('div', { className: 'dshsm-panel-head' }, React.createElement('span', { className: 'dshsm-panel-title' }, '会话管理')), React.createElement('div', { className: 'dshsm-panel-body' }, React.createElement(SessionConsoleBody, { fill: true })));
        }
        /**
         * 设置分区「已归档会话」里的「会话管理」页。
         * 复用同一个 SessionConsoleBody（自包含：数据来自 host HTTP API），
         * 外层只补标题与内边距，样式沿用 dshsm-* 全局样式。
         */
        function SessionConsoleSettingsPage() {
            return React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } }, React.createElement('p', { className: 'dshsm-muted' }, '列出、检索、归档、删除会话（含子代理与空会话清理）。与侧边栏「会话管理」图标是同一份数据。'), React.createElement('div', { style: { minHeight: '420px', display: 'flex', flexDirection: 'column' } }, React.createElement(SessionConsoleBody, { fill: true })));
        }
        return {
            inject: ['slots'],
            apply: (ctx) => {
                const uiWorkspace = (() => {
                    try {
                        const s = typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : undefined;
                        if (s)
                            return s;
                    }
                    catch { /* 未注入 */ }
                    try {
                        return ctx.uiWorkspace;
                    }
                    catch {
                        return undefined;
                    }
                })();
                openSessionProvider = uiWorkspace && typeof uiWorkspace.openSession === 'function'
                    ? (id) => { uiWorkspace.openSession(id); return true; }
                    : null;
                currentSessionProvider = () => {
                    let sessions = undefined;
                    try {
                        sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined;
                    }
                    catch { /* 未注入 */ }
                    if (sessions === undefined || sessions === null) {
                        try {
                            sessions = ctx.sessions;
                        }
                        catch { /* 需要 inject：忽略 */ }
                    }
                    const snapshot = sessions && sessions.list && typeof sessions.list.getSnapshot === 'function'
                        ? sessions.list.getSnapshot()
                        : null;
                    const cur = snapshot ? snapshot.current : null;
                    return typeof cur === 'string' && cur !== '' ? cur : null;
                };
                /**
                 * 入口 = 「插件的兄弟」（侧边栏上部那一列的全局面板图标）。
                 *
                 * 为什么不挂 sidebar.footer.action：网页端那里上方是「设置」行，桌面端把设置
                 * 搬进了账号弹窗（`sidebar.settings` 变成账号芯片），底部那条不再是面板语义。
                 *
                 * 注意：old versions 的 `sidebar.panellist` 是**纯图标**槽（label 只用于原生
                 * tooltip 与 aria-label），文字行由官方 PanelRow 用 options.label 自己渲染。
                 */
                ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
                    name: 'sidebar.panellist',
                    id: 'session-console',
                    order: 10,
                    label: () => '会话管理',
                }, SessionConsoleGlyph));
                // 面板内容：keyed main 槽，entryKey 必须与上面的 id 一致
                ctx.slots.inject('main', () => ctx.slots.register({
                    name: 'main',
                    key: 'session-console',
                }, SessionConsolePanel));
                // 【2026-11-09 按用户要求移除】设置里的「会话管理」分区已删除，
                // 会话管理只保留侧栏图标这一处入口。
            },
        };
    },
});
//# sourceMappingURL=client.js.map
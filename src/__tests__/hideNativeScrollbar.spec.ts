// @vitest-environment jsdom
/**
 * Issue #55 验收：停靠右侧时隐藏思源原生「动态滚动指示条」(.protyle-scroll)。
 * -----------------------------------------------------------------------------
 * 现象：收起态的悬浮大纲与思源右侧的动态滚动指示条重叠（指示条的 ▲/▼ 与滑块
 *       被大纲竖条压住）。用户明确要求：**大纲停靠右侧时隐藏该指示条**。
 *
 * 方案（三层，均可在此文件内被断言）：
 *   1) 纯判定 shouldHideNativeScrollbar：仅在「可见 + 停靠右侧 + 开关开启」时为 true；
 *   2) 纯副作用 syncNativeScrollbarHiddenClass：幂等地给宿主加/移除标记类；
 *   3) 组件把标记类作用域化到 CSS（`:global(.siyuan-floating-toc-hide-scrollbar .protyle-scroll)`），
 *      并在 onDestroy 中强制移除类 —— 否则用户的滚动条会永久消失（必须防的回归）。
 *
 * 为什么第 3 层是「静态断言」：jsdom 不编译 .svelte，也不对 `<style>` 求值
 * （getComputedStyle 拿不到规则），因此把「源码不得出现的形态」固化为断言，
 * 与 scrollSelfOnly.regression.spec.ts 的做法保持一致（用 `?raw` 导入源码文本）。
 */
import { describe, it, expect } from "vitest";
import {
    shouldHideNativeScrollbar,
    syncNativeScrollbarHiddenClass,
    HIDE_SCROLLBAR_CLASS
} from "../utils/domUtils";
import SOURCE_TEXT from "../FloatingToc.svelte?raw";

/** 去掉注释后的源码（避免注释里的示例文字被误判为真实规则/调用） */
const SOURCE_NO_COMMENTS = SOURCE_TEXT.replace(/\/\*[\s\S]*?\*\//g, "").replace(/<!--[\s\S]*?-->/g, "");

/** `<style>` 块内容（去注释） */
const STYLE_BLOCK = (() => {
    const match = /<style[^>]*>([\s\S]*)<\/style>/.exec(SOURCE_NO_COMMENTS);
    return match ? match[1] : "";
})();

/** 解析形如 `选择器A, 选择器B { 声明 }` 的规则 */
function parseRules(css: string): { selector: string; body: string }[] {
    const rules: { selector: string; body: string }[] = [];
    const rulePattern = /([^{}]+)\{([^{}]*)\}/g;
    let match: RegExpExecArray | null;
    while ((match = rulePattern.exec(css)) !== null) {
        rules.push({ selector: match[1].trim(), body: match[2].trim() });
    }
    return rules;
}

/** 取出 onDestroy 回调的函数体文本（用于静态断言「销毁时恢复滚动条」） */
function extractOnDestroyBody(source: string): string {
    const start = source.indexOf("onDestroy(");
    if (start < 0) return "";
    const end = source.indexOf("\n  });", start);
    return end < 0 ? source.slice(start) : source.slice(start, end);
}

describe("shouldHideNativeScrollbar（真值表）", () => {
    it("1. 停靠右侧 + 开关开启 + 大纲可见 → 隐藏", () => {
        expect(shouldHideNativeScrollbar({ dockSide: "right", enabled: true, visible: true })).toBe(true);
    });

    it("2. 停靠左侧（无重叠）→ 不隐藏，即使开关开启且可见", () => {
        expect(shouldHideNativeScrollbar({ dockSide: "left", enabled: true, visible: true })).toBe(false);
    });

    it("3. 开关关闭 → 不隐藏（严格遵循用户意愿）", () => {
        expect(shouldHideNativeScrollbar({ dockSide: "right", enabled: false, visible: true })).toBe(false);
    });

    it("4. 大纲当前不可见 → 不隐藏（无遮挡问题）", () => {
        expect(shouldHideNativeScrollbar({ dockSide: "right", enabled: true, visible: false })).toBe(false);
    });

    it("5. 左侧 + 开关关闭 + 不可见 → 不隐藏", () => {
        expect(shouldHideNativeScrollbar({ dockSide: "left", enabled: false, visible: false })).toBe(false);
    });

    it("6. 左侧 + 开关关闭 + 可见 → 不隐藏", () => {
        expect(shouldHideNativeScrollbar({ dockSide: "left", enabled: false, visible: true })).toBe(false);
    });

    it("7. 右侧 + 开关关闭 + 不可见 → 不隐藏", () => {
        expect(shouldHideNativeScrollbar({ dockSide: "right", enabled: false, visible: false })).toBe(false);
    });

    it("8. 契约：忽略 dockSide 即视为缺陷 —— 左侧与右侧结果必须不同", () => {
        const right = shouldHideNativeScrollbar({ dockSide: "right", enabled: true, visible: true });
        const left = shouldHideNativeScrollbar({ dockSide: "left", enabled: true, visible: true });
        expect(right).toBe(true);
        expect(left).toBe(false);
        expect(right).not.toBe(left);
    });
});

describe("syncNativeScrollbarHiddenClass（幂等加/移除类）", () => {
    it("1. shouldHide=true 且无类 → 加类并返回 true", () => {
        const host = document.createElement("div");
        expect(syncNativeScrollbarHiddenClass(host, true)).toBe(true);
        expect(host.classList.contains(HIDE_SCROLLBAR_CLASS)).toBe(true);
    });

    it("2. 重复加类 → 幂等，返回 false（不产生无谓 DOM 变更）", () => {
        const host = document.createElement("div");
        expect(syncNativeScrollbarHiddenClass(host, true)).toBe(true);
        expect(syncNativeScrollbarHiddenClass(host, true)).toBe(false);
        expect(host.classList.contains(HIDE_SCROLLBAR_CLASS)).toBe(true);
    });

    it("3. shouldHide=false 且有类 → 移除类并返回 true", () => {
        const host = document.createElement("div");
        syncNativeScrollbarHiddenClass(host, true);
        expect(syncNativeScrollbarHiddenClass(host, false)).toBe(true);
        expect(host.classList.contains(HIDE_SCROLLBAR_CLASS)).toBe(false);
    });

    it("4. 重复移除 → 幂等，返回 false", () => {
        const host = document.createElement("div");
        expect(syncNativeScrollbarHiddenClass(host, false)).toBe(false);
        expect(syncNativeScrollbarHiddenClass(host, false)).toBe(false);
        expect(host.classList.contains(HIDE_SCROLLBAR_CLASS)).toBe(false);
    });

    it("5. host=null / undefined → 安全返回 false（不抛异常）", () => {
        expect(syncNativeScrollbarHiddenClass(null, true)).toBe(false);
        expect(syncNativeScrollbarHiddenClass(undefined, false)).toBe(false);
    });

    it("6. 移除时不得误删宿主上已有的其它类（保留思源的类）", () => {
        const host = document.createElement("div");
        host.className = "protyle protyle--readonly";
        syncNativeScrollbarHiddenClass(host, true);
        syncNativeScrollbarHiddenClass(host, false);
        expect(host.classList.contains("protyle")).toBe(true);
        expect(host.classList.contains("protyle--readonly")).toBe(true);
        expect(host.classList.contains(HIDE_SCROLLBAR_CLASS)).toBe(false);
    });
});

describe("DOM 级：宿主加类/移除类（.protyle > .protyle-scroll > .protyle-scroll__bar）", () => {
    /**
     * 构造与思源 3.8.5 一致的 DOM 结构：指示条容器 `.protyle-scroll` 内含
     * `__up`/`__down`/`__bar`。断言标记类只落在宿主 `.protyle` 上（供 CSS 作用域选择器命中）。
     */
    function buildProtyle(): { host: HTMLElement; bar: HTMLElement; scroll: HTMLElement } {
        const host = document.createElement("div");
        host.className = "protyle";
        const scroll = document.createElement("div");
        scroll.className = "protyle-scroll";
        const bar = document.createElement("div");
        bar.className = "protyle-scroll__bar";
        scroll.appendChild(bar);
        host.appendChild(scroll);
        document.body.appendChild(host);
        return { host, bar, scroll };
    }

    it("加类后宿主 classList 含标记类，且选择器可命中指示条（scoped selector 形态成立）", () => {
        const { host, scroll } = buildProtyle();
        syncNativeScrollbarHiddenClass(host, true);
        expect(host.classList.contains(HIDE_SCROLLBAR_CLASS)).toBe(true);
        // 组件里 CSS 为 `.siyuan-floating-toc-hide-scrollbar .protyle-scroll`：
        // 以「宿主后代」的等价选择器验证结构成立（jsdom 支持 querySelector）。
        expect(document.querySelector(`.${HIDE_SCROLLBAR_CLASS} .protyle-scroll`)).toBe(scroll);
        host.remove();
    });

    it("移除后宿主不含标记类，选择器不再命中指示条", () => {
        const { host } = buildProtyle();
        syncNativeScrollbarHiddenClass(host, true);
        syncNativeScrollbarHiddenClass(host, false);
        expect(host.classList.contains(HIDE_SCROLLBAR_CLASS)).toBe(false);
        expect(document.querySelector(`.${HIDE_SCROLLBAR_CLASS} .protyle-scroll`)).toBeNull();
        host.remove();
    });

    it("其它文档（未加类的宿主）的指示条不受影响", () => {
        const a = buildProtyle();
        const b = buildProtyle();
        syncNativeScrollbarHiddenClass(a.host, true);
        expect(document.querySelector(`.${HIDE_SCROLLBAR_CLASS} .protyle-scroll`)).toBe(a.scroll);
        expect(b.host.classList.contains(HIDE_SCROLLBAR_CLASS)).toBe(false);
        a.host.remove();
        b.host.remove();
    });
});

describe("静态断言：FloatingToc.svelte 的 CSS 作用域与销毁恢复（防回归）", () => {
    it("① 存在作用域规则 `:global(.siyuan-floating-toc-hide-scrollbar .protyle-scroll)` 且用 visibility: hidden 隐藏", () => {
        expect(STYLE_BLOCK).toContain(".siyuan-floating-toc-hide-scrollbar .protyle-scroll");
        const rule = parseRules(STYLE_BLOCK).find(r =>
            r.selector.includes(":global(.siyuan-floating-toc-hide-scrollbar .protyle-scroll)")
        );
        expect(rule).toBeTruthy();
        const body = (rule as { body: string }).body.replace(/\s+/g, " ");
        expect(body).toContain("visibility: hidden");
    });

    it("①b 该规则不得使用 display: none —— 否则 offsetParent 变 null，打断工具栏 ↑/↓ 的原生 .click() 路径", () => {
        // 为什么必须禁止 display:none：
        //   scrollToTop / scrollToBottom 先尝试 `.protyle-scroll__up/__down` 的原生 .click()，
        //   守卫正是 `offsetParent !== null`；display:none 会让 offsetParent 变 null → 原生路径被跳过，
        //   而 scrollToBottom 没有对称兜底（仅 data-eof==='2' 时才直接写 scrollTop），长文档上点 ↓ 会没反应。
        //   visibility:hidden 的 offsetParent 仍非 null → 原生路径与懒加载触发完整保留。
        const rule = parseRules(STYLE_BLOCK).find(r =>
            r.selector.includes(":global(.siyuan-floating-toc-hide-scrollbar .protyle-scroll)")
        );
        expect(rule).toBeTruthy();
        const body = (rule as { body: string }).body.replace(/\s+/g, " ");
        expect(body).not.toContain("display: none");
        expect(body).not.toMatch(/display\s*:\s*none/);
    });

    it("② 不存在全局 `.protyle-scroll { display: none }` 形态（会波及其它文档/用户）", () => {
        // 任何命中 .protyle-scroll 的规则，其选择器都必须带标记类祖先
        const scrollRules = parseRules(STYLE_BLOCK).filter(r => r.selector.includes(".protyle-scroll"));
        expect(scrollRules.length).toBeGreaterThan(0);
        for (const rule of scrollRules) {
            expect(rule.selector).toContain(".siyuan-floating-toc-hide-scrollbar .protyle-scroll");
        }

        // 正则兜底：`:global(.protyle-scroll)` 或裸选择器 `.protyle-scroll {` 均不允许
        // （前者是全局作用域逃逸，后者会直接作用到所有文档的指示条）
        expect(SOURCE_NO_COMMENTS).not.toMatch(/:global\(\s*\.protyle-scroll\s*\)/);
        expect(SOURCE_NO_COMMENTS).not.toMatch(/(^|[\s,}])\s*\.protyle-scroll\s*[,{]/m);
    });

    it("③ onDestroy 中调用 syncNativeScrollbarHiddenClass(targetElement, false) 恢复滚动条", () => {
        const destroyBody = extractOnDestroyBody(SOURCE_NO_COMMENTS);
        expect(destroyBody).not.toBe("");
        expect(destroyBody).toMatch(/syncNativeScrollbarHiddenClass\(\s*targetElement\s*,\s*false\s*\)/);
    });

    it("④ 组件暴露 hideNativeScrollbar prop 并在 reactive 语句中驱动同步", () => {
        expect(SOURCE_NO_COMMENTS).toMatch(/export\s+let\s+hideNativeScrollbar\s*:\s*boolean\s*=\s*true/);
        expect(SOURCE_NO_COMMENTS).toMatch(/\$:\s*syncNativeScrollbarHiddenClass\(/);
        expect(SOURCE_NO_COMMENTS).toContain("shouldHideNativeScrollbar({ dockSide, enabled: hideNativeScrollbar, visible })");
    });
});

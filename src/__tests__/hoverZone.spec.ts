// @vitest-environment jsdom
/**
 * Issue #54（问题一：鼠标在按钮区疯狂闪烁 / 反复展开收起）—— hover 离场判定纯函数。
 *
 * 背景：
 *   - mouseenter 绑在 .collapsed-strip（收起态的竖条），mouseleave 绑在整个 .floating-toc 容器，
 *     两个基准完全不同；
 *   - 收起态容器矩形（工具栏 4 行竖排 + .collapsed-strip 的 60px 透明 padding-top，高 152）与
 *     展开态容器矩形（工具栏 1 行横排，高 138）不重合，两态之间存在「互斥带」；
 *   - 鼠标落在互斥带里时：收起 → 展开（矩形变矮）→ 立刻 mouseleave → 收起（矩形恢复）→ 又 mouseenter → 死循环。
 *   - 原 onGlobalMouseMove 的 30px buffer 只在 mousemove 时求值，来不及拦 mouseenter/mouseleave 循环。
 *
 * 修复语义（isInsideHoverZone）：点落在「当前矩形 ∪ 进入瞬间的面板矩形快照（anchor）」各自外扩
 * HOVER_BUFFER 的并集内 → 视为未离开（忽略这次离开判定）。
 *
 * 本文件锁死三条验收判据：
 *   1. 互斥带内的离开判定被忽略（anchor 救回，不再闪烁）；
 *   2. 真正离开（离开当前矩形 + buffer 且远离 anchor）必须返回 false（不允许「永不收起」）；
 *   3. anchor 附近（± buffer）算命中。
 */
import { describe, it, expect } from "vitest";
import { HOVER_BUFFER, isInsideHoverZone, toHoverRect, type HoverRect } from "../utils/domUtils";

/** 收起态容器：右侧停靠 min bar，宽 32、高 152（工具栏 4 行竖排 + strip padding-top 60） */
const collapsedRect: HoverRect = { left: 1874, right: 1906, top: 80, bottom: 232 };
/** 展开态容器：宽 250、高 138（工具栏 1 行横排） */
const expandedRect: HoverRect = { left: 1656, right: 1906, top: 80, bottom: 218 };

describe("isInsideHoverZone - hover 离场判定（Issue #54）", () => {
    it("HOVER_BUFFER 契约为 30px（与既有 onGlobalMouseMove 的容差一致）", () => {
        expect(HOVER_BUFFER).toBe(30);
    });

    it("互斥带：只认当前（展开态）矩形会误判离场（死循环成因）", () => {
        // y=255 在展开态矩形下缘 218 + 30 = 248 之外 → 只看当前矩形判「已离开」
        expect(isInsideHoverZone(1880, 255, expandedRect, null)).toBe(false);
    });

    it("互斥带：带上进入瞬间的收起态快照后判定为「仍在区内」（闪烁被拦下）", () => {
        // 收起态下缘 232 + 30 = 262 ≥ 255 → anchor 命中
        expect(isInsideHoverZone(1880, 255, expandedRect, collapsedRect)).toBe(true);
    });

    it("容器高度骤降的场景（152 → 120）同样被 anchor 救回", () => {
        const shrunk: HoverRect = { left: 1656, right: 1906, top: 80, bottom: 200 };
        // 200 + 30 = 230 < 250 → 只看当前矩形 = 离场
        expect(isInsideHoverZone(1880, 250, shrunk, null)).toBe(false);
        // 232 + 30 = 262 ≥ 250 → 有 anchor 则命中
        expect(isInsideHoverZone(1880, 250, shrunk, collapsedRect)).toBe(true);
    });

    it("正常离开：远离当前矩形与 anchor（含 buffer）时必定返回 false（不会永不收起）", () => {
        // 鼠标移到正文区（面板左下方远处）
        expect(isInsideHoverZone(800, 400, expandedRect, collapsedRect)).toBe(false);
        // 屏幕上任意远离面板的位置
        expect(isInsideHoverZone(10, 10, expandedRect, collapsedRect)).toBe(false);
    });

    it("anchor 附近（± buffer）：切换面板后鼠标仍贴在原竖条附近时不算离开", () => {
        // 展开后的面板比 anchor 宽很多，但鼠标还停在原竖条位置（anchor 内）
        expect(isInsideHoverZone(1890, 150, expandedRect, collapsedRect)).toBe(true);
        // anchor 下缘外 10px（≤ 30 buffer）仍算命中
        expect(isInsideHoverZone(1890, 242, expandedRect, collapsedRect)).toBe(true);
        // anchor 外 31px 且不在当前矩形 + buffer 内 → 真正离开
        expect(isInsideHoverZone(1890, 232 + 31, expandedRect, collapsedRect)).toBe(false);
    });

    it("缓冲边界：恰好在矩形外扩 buffer 的边界上算命中，超过 1px 算离开", () => {
        expect(isInsideHoverZone(expandedRect.left - HOVER_BUFFER, 150, expandedRect, null)).toBe(true);
        expect(isInsideHoverZone(expandedRect.left - HOVER_BUFFER - 1, 150, expandedRect, null)).toBe(false);
        expect(isInsideHoverZone(1890, expandedRect.bottom + HOVER_BUFFER, expandedRect, null)).toBe(true);
        expect(isInsideHoverZone(1890, expandedRect.bottom + HOVER_BUFFER + 1, expandedRect, null)).toBe(false);
        expect(isInsideHoverZone(1890, expandedRect.top - HOVER_BUFFER, expandedRect, null)).toBe(true);
        expect(isInsideHoverZone(1890, expandedRect.top - HOVER_BUFFER - 1, expandedRect, null)).toBe(false);
    });

    it("矩形内部任意点恒为 true（包括 panel 内部与工具栏内部）", () => {
        expect(isInsideHoverZone(1700, 100, expandedRect, collapsedRect)).toBe(true);
        expect(isInsideHoverZone(1890, 100, expandedRect, null)).toBe(true);
        expect(isInsideHoverZone(1880, 90, null, collapsedRect)).toBe(true);
    });

    it("两个矩形都为 null（容器尚未挂载）→ false，由调用方按「真正离开」处理", () => {
        expect(isInsideHoverZone(1880, 150, null, null)).toBe(false);
        expect(isInsideHoverZone(1880, 150, null)).toBe(false);
    });

    it("buffer 可显式覆盖：buffer=0 时只在矩形内命中", () => {
        expect(isInsideHoverZone(1890, 240, expandedRect, null, 0)).toBe(false);
        expect(isInsideHoverZone(1890, 200, expandedRect, null, 0)).toBe(true);
    });

    it("并集语义：命中 anchor（与当前矩形互不重叠的远处矩形）也应返回 true", () => {
        const farAnchor: HoverRect = { left: 10, right: 42, top: 80, bottom: 232 };
        expect(isInsideHoverZone(20, 150, expandedRect, farAnchor)).toBe(true);
        expect(isInsideHoverZone(300, 150, expandedRect, farAnchor)).toBe(false);
    });
});

describe("toHoverRect - 矩形快照", () => {
    it("把 DOMRect 压成只含四边的纯对象", () => {
        const rect = { left: 10, right: 42, top: 80, bottom: 232, width: 32, height: 152, x: 10, y: 80 } as DOMRect;
        expect(toHoverRect(rect)).toEqual({ left: 10, right: 42, top: 80, bottom: 232 });
    });

    it("入参为 null/undefined 时返回 null", () => {
        expect(toHoverRect(null)).toBeNull();
        expect(toHoverRect(undefined)).toBeNull();
    });

    it("返回的是快照：原对象后续变化不影响已记录的值（展开/收起改尺寸不会污染 anchor）", () => {
        const source = { left: 1874, right: 1906, top: 80, bottom: 232 };
        const snapshot = toHoverRect(source);
        source.left = 1656;
        source.bottom = 218;
        expect(snapshot).toEqual({ left: 1874, right: 1906, top: 80, bottom: 232 });
    });
});

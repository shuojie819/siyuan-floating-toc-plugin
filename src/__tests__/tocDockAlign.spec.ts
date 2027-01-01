// @vitest-environment jsdom
/**
 * Issue #54（问题二：hover 展开时面板水平跳位、鼠标够不到）—— 展开态停靠对齐。
 *
 * 背景：
 *   - 收起态（右停靠）left = rect.right - miniTocWidth - edgeMargin，即锚「容器右缘」；
 *   - 展开态（右停靠）原逻辑 left = min(maxLeft, wRect.right + padRight/2)，锚「正文右缘」；
 *   - 非全宽（正文居中）文档下两锚点相差上百像素 → hover 展开瞬间面板向左跳走，鼠标脱离面板，
 *     随即收起、再次进入 → 与问题一叠加成闪烁。
 *
 * 修复语义：
 *   右停靠 hover 展开：left = min(maxLeft, max(idealLeft, dockLeft))，dockLeft = rect.right - edgeMargin - effectiveTocWidth
 *     （即展开态右缘与收起态右缘对齐：rect.right - edgeMargin）；固定态（isPinned）保持「贴正文右缘」不变。
 *   左停靠对称：left = min(maxLeft, min(dockLeft, max(minLeft, idealLeft)))，dockLeft = rect.left + edgeMargin。
 *
 * 约束：既有 tocPosition.spec.ts 的断言（744 / 6 / 350 / 954 / 14 / 938）不得被破坏。
 */
import { describe, it, expect } from "vitest";
import { calculateTocPosition, type TocPositionParams } from "../utils/domUtils";

const EDGE_MARGIN = 14;
const RESIZE_HANDLE_OFFSET = 6;
const MINI_WIDTH = 32;
const TOC_WIDTH = 250;

/** 1920 宽窗口下的容器矩形 */
const wideRect = { left: 0, right: 1920, top: 0, bottom: 1080, width: 1920, height: 1080 } as DOMRect;

function baseParams(overrides: Partial<TocPositionParams>): TocPositionParams {
    return {
        rect: wideRect,
        wRect: null,
        effectiveTocWidth: TOC_WIDTH,
        miniTocWidth: MINI_WIDTH,
        currentPaddingLeft: 0,
        currentPaddingRight: 0,
        isExpanded: true,
        isPinned: false,
        dockSide: "right",
        edgeMargin: EDGE_MARGIN,
        resizeHandleOffset: RESIZE_HANDLE_OFFSET,
        ...overrides
    };
}

describe("calculateTocPosition - 右停靠 hover 展开对齐 dock 位（Issue #54）", () => {
    it("1920 非全宽（正文居中，wRect.right 与 rect.right 相差 560）：left === rect.right - edgeMargin - effectiveTocWidth", () => {
        // 正文宽 800 居中 → wRect = [560, 1360]；收起态右缘 = 1920 - 14 = 1906
        const wRect = { left: 560, right: 1360, top: 0, bottom: 1080, width: 800, height: 1080 } as DOMRect;
        const result = calculateTocPosition(baseParams({ wRect, isPinned: false }));
        expect(result.left).toBe(wideRect.right - EDGE_MARGIN - TOC_WIDTH); // 1656
        // 展开态右缘 === 收起态右缘（dock 对齐，不再向左跳）
        expect(result.left + TOC_WIDTH).toBe(wideRect.right - EDGE_MARGIN);
        // 旧实现会贴在正文右缘 1360（相差 296px 的跳位）
        expect(result.left).not.toBe(wRect.right);
        // hover 展开停在 dock 位 → 未遮挡正文 → 不给正文加 padding
        expect(result.paddingNeeded).toBe(false);
    });

    it("固定态（isPinned）保持原行为：贴正文右缘（1360，不改成 dock 位 1656）", () => {
        const wRect = { left: 560, right: 1360, top: 0, bottom: 1080, width: 800, height: 1080 } as DOMRect;
        const result = calculateTocPosition(baseParams({ wRect, isPinned: true }));
        // 固定态：left = idealLeft = wRect.right（受 maxLeft = 1920 - 250 - 6 = 1664 收敛）→ 1360 不动
        expect(result.left).toBe(1360);
        // 面板恰好停在正文右缘，未遮挡正文 → 不需要给正文让位
        expect(result.paddingNeeded).toBe(false);
    });

    it("固定态 + 全宽（正文右缘 = 容器右缘）：left = maxLeft 且 paddingNeeded === true（历史语义不变）", () => {
        const wRect = { left: 0, right: 1920, top: 0, bottom: 1080, width: 1920, height: 1080 } as DOMRect;
        const result = calculateTocPosition(baseParams({ wRect, isPinned: true }));
        expect(result.left).toBe(wideRect.right - TOC_WIDTH - RESIZE_HANDLE_OFFSET);
        expect(result.paddingNeeded).toBe(true);
    });

    it("固定态：正文更靠右（wRect.right=1500）时仍贴正文右缘 1500（不改成 dock 位）", () => {
        const wRect = { left: 700, right: 1500, top: 0, bottom: 1080, width: 800, height: 1080 } as DOMRect;
        const result = calculateTocPosition(baseParams({ wRect, isPinned: true }));
        expect(result.left).toBe(1500);
    });

    it("正文右缘只比容器右缘窄 173（> dock 位 1656 所在处）：hover 展开被 maxLeft 收敛，不向左跳", () => {
        // wRect.right = 1920 - 173 = 1747 > dockLeft(1656) → 取 maxLeft = 1920 - 250 - 6 = 1664
        const wRect = { left: 947, right: 1747, top: 0, bottom: 1080, width: 800, height: 1080 } as DOMRect;
        const result = calculateTocPosition(baseParams({ wRect, isPinned: false }));
        expect(result.left).toBe(wideRect.right - TOC_WIDTH - RESIZE_HANDLE_OFFSET); // 1664
        // 关键：不得比 dock 位更靠左（旧语义下若正文右缘很远就会左跳）
        expect(result.left).toBeGreaterThanOrEqual(wideRect.right - EDGE_MARGIN - TOC_WIDTH);
        // 右缘不越过容器（留出拖拽手柄）
        expect(result.left + TOC_WIDTH).toBeLessThanOrEqual(wideRect.right - RESIZE_HANDLE_OFFSET);
    });

    it("全宽文档（wRect.right ≈ rect.right）：行为与旧逻辑一致（贴到 maxLeft）", () => {
        const wRect = { left: 0, right: 1920, top: 0, bottom: 1080, width: 1920, height: 1080 } as DOMRect;
        const result = calculateTocPosition(baseParams({ wRect, isPinned: false }));
        expect(result.left).toBe(1664);
        // 全宽下 left < naturalTextRight(1920) → 仍判定需要 padding（既有语义）
        expect(result.paddingNeeded).toBe(true);
    });

    it("满宽极端：rect.right = 1000、wRect.right = 1000 → left === 744（与旧实现一致）", () => {
        const narrowRect = { left: 0, right: 1000, top: 0, bottom: 800, width: 1000, height: 800 } as DOMRect;
        const wRect = { left: 0, right: 1000, top: 0, bottom: 800, width: 1000, height: 800 } as DOMRect;
        const result = calculateTocPosition(
            baseParams({ rect: narrowRect, wRect, isPinned: false })
        );
        expect(result.left).toBe(744);
    });

    it("maxLeft 边界：大纲比容器还宽时 left 仍不超过 maxLeft（不溢出容器右缘）", () => {
        const narrowRect = { left: 0, right: 1000, top: 0, bottom: 800, width: 1000, height: 800 } as DOMRect;
        const wRect = { left: 100, right: 900, top: 0, bottom: 800, width: 800, height: 800 } as DOMRect;
        const result = calculateTocPosition(
            baseParams({ rect: narrowRect, wRect, effectiveTocWidth: 1200, isPinned: false })
        );
        // maxLeft = 1000 - 1200 - 6 = -206；left 不得超过 maxLeft
        expect(result.left).toBeLessThanOrEqual(narrowRect.right - 1200 - RESIZE_HANDLE_OFFSET);
        expect(result.left).toBe(narrowRect.right - 1200 - RESIZE_HANDLE_OFFSET);
    });

    it("默认 edgeMargin / resizeHandleOffset（不传时 = 14 / 6）与显式传参结果一致", () => {
        const wRect = { left: 560, right: 1360, top: 0, bottom: 1080, width: 800, height: 1080 } as DOMRect;
        const explicit = calculateTocPosition(baseParams({ wRect, isPinned: false }));
        const implicit = calculateTocPosition({
            rect: wideRect, wRect, effectiveTocWidth: TOC_WIDTH, miniTocWidth: MINI_WIDTH,
            currentPaddingLeft: 0, currentPaddingRight: 0,
            isExpanded: true, isPinned: false, dockSide: "right"
        });
        expect(implicit.left).toBe(explicit.left);
    });

    it("当前已有 padding（currentPaddingRight > 0）时 dock 位不随 padding 漂移", () => {
        const wRect = { left: 560, right: 1360, top: 0, bottom: 1080, width: 800, height: 1080 } as DOMRect;
        const result = calculateTocPosition(baseParams({ wRect, isPinned: false, currentPaddingRight: 40 }));
        expect(result.left).toBe(wideRect.right - EDGE_MARGIN - TOC_WIDTH);
    });
});

describe("calculateTocPosition - 左停靠对称（Issue #54）", () => {
    it("hover 展开：left === rect.left + edgeMargin（与收起态左缘对齐）", () => {
        const wRect = { left: 560, right: 1360, top: 0, bottom: 1080, width: 800, height: 1080 } as DOMRect;
        const result = calculateTocPosition(baseParams({ wRect, dockSide: "left", isPinned: false }));
        expect(result.left).toBe(wideRect.left + EDGE_MARGIN); // 14
        // 旧实现会贴正文左缘 → 560 - 250 = 310，向左跳 296px
        expect(result.left).not.toBe(560 - TOC_WIDTH);
    });

    it("固定态：仍贴正文左缘（rect 1000 / wRect.left 600 → 350，与既有断言一致）", () => {
        const rect = { left: 0, right: 1000, top: 0, bottom: 800, width: 1000, height: 800 } as DOMRect;
        const wRect = { left: 600, right: 900, top: 0, bottom: 800, width: 300, height: 800 } as DOMRect;
        const result = calculateTocPosition(baseParams({ rect, wRect, dockSide: "left", isPinned: true }));
        expect(result.left).toBe(350);
        expect(result.paddingNeeded).toBe(true);
    });

    it("正文贴左缘（wRect.left 很小）时 hover 展开不越过 minLeft = rect.left + resizeHandleOffset", () => {
        const wRect = { left: 100, right: 900, top: 0, bottom: 1080, width: 800, height: 1080 } as DOMRect;
        const result = calculateTocPosition(baseParams({ wRect, dockSide: "left", isPinned: false }));
        expect(result.left).toBeGreaterThanOrEqual(wideRect.left + RESIZE_HANDLE_OFFSET);
        // idealLeft = 100 - 250 = -150 → max(6, -150) = 6 → min(dockLeft=14, 6) = 6
        expect(result.left).toBe(6);
    });

    it("左停靠 hover 展开时 left 不溢出容器右缘（maxLeft 约束）", () => {
        const rect = { left: 0, right: 1000, top: 0, bottom: 800, width: 1000, height: 800 } as DOMRect;
        const wRect = { left: 950, right: 1000, top: 0, bottom: 800, width: 50, height: 800 } as DOMRect;
        const result = calculateTocPosition(
            baseParams({ rect, wRect, dockSide: "left", isPinned: false })
        );
        expect(result.left).toBeLessThanOrEqual(rect.right - TOC_WIDTH); // 750
        expect(result.left).toBe(14);
    });
});

describe("calculateTocPosition - 全量扫描：右停靠 hover 展开不左跳、不溢出（Issue #54）", () => {
    it("正文右缘 0→1000 步长 50：展开态右缘恒 ≥ 收起态右缘，且 ≤ rect.right - resizeHandleOffset", () => {
        const rect = { left: 0, right: 1000, top: 0, bottom: 800, width: 1000, height: 800 } as DOMRect;
        // 收起态（右停靠）左缘与右缘
        const collapsed = calculateTocPosition(
            baseParams({ rect, wRect: null, isExpanded: false, isPinned: false, dockSide: "right" })
        );
        const collapsedRight = collapsed.left + MINI_WIDTH;
        expect(collapsedRight).toBe(rect.right - EDGE_MARGIN); // 986

        for (let textRight = 0; textRight <= 1000; textRight += 50) {
            const wRect = { left: 0, right: textRight, top: 0, bottom: 800, width: textRight, height: 800 } as DOMRect;
            const expanded = calculateTocPosition(baseParams({ rect, wRect, isPinned: false, dockSide: "right" }));
            const expandedRight = expanded.left + TOC_WIDTH;

            // 1. 不向左跳到正文：展开态右缘不得比收起态右缘更靠左（旧的贴正文逻辑在 textRight 很小时会远远左跳）
            expect(expandedRight).toBeGreaterThanOrEqual(collapsedRight);
            // 2. 不溢出容器右缘（给拖拽手柄留 6px）
            expect(expandedRight).toBeLessThanOrEqual(rect.right - RESIZE_HANDLE_OFFSET);
            // 3. left 落在 [rect.left, maxLeft] 区间
            expect(expanded.left).toBeGreaterThanOrEqual(rect.left);
            expect(expanded.left).toBeLessThanOrEqual(rect.right - TOC_WIDTH - RESIZE_HANDLE_OFFSET);
            // 4. 面板左缘不得越过「右侧停靠位」（dock 对齐语义）
            expect(expanded.left).toBeGreaterThanOrEqual(rect.right - EDGE_MARGIN - TOC_WIDTH);
        }
    });
});

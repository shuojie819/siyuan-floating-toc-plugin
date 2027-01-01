<script lang="ts">
  import { onMount, onDestroy, afterUpdate } from "svelte";
  import { getDocOutline, flattenOutline, checkBlockFold } from "./api";
  import { handleHeadingClick } from "./utils/scrollOrNavigate";
  import { calculateTocPosition, computeLeftDockPadding, isBazaarPanelShown, computeTocZIndex, findScrollableElement, computeBazaarInlineStyle, resolveBazaarScrollContainer, scrollItemWithinOwnScroller, computeRelativeOffset, scrollScrollerToOffset, shouldHideNativeScrollbar, syncNativeScrollbarHiddenClass, isInsideHoverZone, toHoverRect, HOVER_BUFFER } from "./utils/domUtils";
  import { bazaarSessionState, applyPinPersistence } from "./modules/protyleManager";
  import type { Heading, IProtyle } from "./types";
  import type { HoverRect } from "./utils/domUtils";

  export let plugin: any;
  // This is the DOM element of the protyle instance this TOC belongs to
  export let targetElement: HTMLElement;
  export let dockSide: 'left' | 'right' = 'right';
  export let followFocus: boolean = true;
  export let adaptiveHeight: boolean = false;
  // Issue #55：停靠右侧时隐藏思源原生「动态滚动指示条」(.protyle-scroll)，
  // 避免收起态的大纲竖条压住指示条的 ▲/▼ 与滑块。默认开启，可在设置页关闭。
  export let hideNativeScrollbar: boolean = true;
  export let miniTocWidth: number = 32;
  // 悬浮大纲的显示层级（z-index），可通过设置页配置
  export let tocZIndex: number = 20;
  // 悬浮大纲距窗口顶部的最小距离（px），可通过设置页配置
  export let tocTopOffset: number = 80;
  // 悬浮大纲与文档/窗口边缘之间的留白（px），可通过设置页配置
  export let tocEdgeMargin: number = 14;
  // 固定模式下大纲与正文的间距（px），可通过设置页配置（Issue #9）
  export let tocGap: number = 10;
  export let toolbarConfig: string[] = ["scrollToTop", "scrollToBottom", "refreshDoc"];
  export let overlayMode = false;
  export let smoothScroll = true;
  // 是否为集市场景（集市的文档对象不同：仅「切换侧栏」按钮由 CSS 隐藏，其余按钮均已有效）
  export let isBazaar = false;

  let headings: Heading[] = [];
  let focusedIds: Set<string> = new Set();
  let visible = true;
  let currentProtyle: IProtyle | null = null;

  export const toggle = () => {
      visible = !visible;
  };

  export const setVisible = (value: boolean) => {
      visible = value;
  };

  export const hasHeading = (id: string) => {
      return headings.some(h => h.id === id);
  };

  let currentDocId = "";
  let container: HTMLElement;

  // Docking state
  let isPinned = false;
  // let dockSide is now a prop
  let isHovering = false;
  // Issue #54：hover 进入瞬间的面板矩形快照。收起/展开两态矩形并不重合
  // （容器高度 152 → 138、宽度 miniTocWidth → tocWidth），离场判定必须同时认「当初进入时的矩形」，
  // 否则两态之间的互斥带会让 mouseenter/mouseleave 反复触发（闪烁）。收起时清空，不留死区。
  let hoverAnchor: HoverRect | null = null;
  let pinnedStyle = "";
  let resizeObserver: ResizeObserver | null = null;
  let appliedPadding = false;
  
  // Resizing state
  let tocWidth = 250;
  let isResizing = false;
  let startResizeX = 0;
  let startResizeWidth = 0;

  // Derived state
  $: isExpanded = isPinned || isHovering || isResizing;

  // Issue #55：同步「隐藏思源原生滚动指示条」的宿主类名。
  // 判定与副作用都是纯函数（见 utils/domUtils），此语句只负责在依赖变化时驱动它们：
  //   - 停靠右侧 + 大纲可见 + 开关开启 → 加类（CSS 隐藏 .protyle-scroll）；
  //   - 切到左侧 / 大纲隐藏 / 关闭开关 → 移除类，恢复思源默认显示。
  // 组件销毁时还会在 onDestroy 里强制移除，避免用户滚动条永久消失。
  $: syncNativeScrollbarHiddenClass(
      targetElement,
      shouldHideNativeScrollbar({ dockSide, enabled: hideNativeScrollbar, visible })
  );

  // 展开时立即同步滚动位置到当前活动标题（无动画）
  // ⚠️ 禁止使用「滚动到可视区」的原生 API（它会连带滚动目标的所有可滚动祖先）：
  //    集市场景下会把 #configBazaarReadme 面板/弹窗一起滚走（README 被推离、下方露白，
  //    TOC 连按钮被带出可视区）。改为只在 TOC 自己的列表容器（.toc-content）内滚动。
  $: if (isExpanded && activeHeadingId && container) {
      // 使用 tick 确保 DOM 已更新
      requestAnimationFrame(() => {
          const activeTocItem = container?.querySelector(`.toc-item[data-id="${activeHeadingId}"]`);
          if (activeTocItem) {
              scrollItemWithinOwnScroller(activeTocItem, container, 'center', 'auto');
          }
      });
  }

  // 获取有效的 TOC 宽度（考虑移动端适配）
  const getEffectiveTocWidth = () => window.innerWidth <= 768 ? 200 : tocWidth;

  // 检查是否为全宽模式
  const checkFullWidthMode = (wysiwyg: Element | null): boolean => {
      if (!wysiwyg) return false;
      const fullWidthAttr = wysiwyg.getAttribute("custom-sy-fullwidth");
      if (fullWidthAttr) return fullWidthAttr === "true";
      return !!(window as any).siyuan?.config?.editor?.fullWidth;
  };

  // 计算 TOC 位置（已抽取为 utils/domUtils 的纯函数 calculateTocPosition，便于单测）

  const updatePosition = () => {
      if (!targetElement || !document.contains(targetElement)) return;
      
      // 集市页面特殊处理
      if (isBazaarTarget()) {
          updateBazaarPosition();
          return;
      }
      
      const content = targetElement.querySelector('.protyle-content') as HTMLElement;
      if (!content) return;
      
      const wysiwyg = targetElement.querySelector('.protyle-wysiwyg');
      const rect = content.getBoundingClientRect();
      const wRect = wysiwyg?.getBoundingClientRect() || null;

      const top = Math.max(rect.top, tocTopOffset);
      const maxHeight = Math.min(rect.height, window.innerHeight - top - 20);
      const effectiveTocWidth = getEffectiveTocWidth();
      
      const currentPaddingLeft = parseFloat(content.style.paddingLeft) || 0;
      const currentPaddingRight = parseFloat(content.style.paddingRight) || 0;
      
      const { left, paddingNeeded } = calculateTocPosition({
          rect, wRect, effectiveTocWidth,
          miniTocWidth,
          currentPaddingLeft, currentPaddingRight,
          isExpanded, isPinned, dockSide,
          edgeMargin: tocEdgeMargin
      });
      
      const widthStyle = isExpanded ? `width: ${effectiveTocWidth}px;` : `width: ${miniTocWidth}px;`;
      const heightStyle = adaptiveHeight 
          ? `max-height: ${maxHeight}px; height: auto;` 
          : `height: ${maxHeight}px;`;

      // 层级：不再写死，改由思源自身计数器（window.siyuan.zIndex）取安全基线，
      // 保证「高于正文内容、但不高于思源原生浮层（菜单/停靠栏/对话框）」，修复 #44。
      const safeZIndex = computeTocZIndex(tocZIndex, (window as any).siyuan?.zIndex);
      pinnedStyle = `top: ${top}px; left: ${left}px; z-index: ${safeZIndex}; ${heightStyle} ${widthStyle}`;
      
      // 更新编辑器内边距
      if (overlayMode) {
          // 悬浮模式：不挤压正文，仅清理可能存在的旧 padding
          updateEditorPadding(targetElement, 0);
      } else {
          const isFullWidth = checkFullWidthMode(wysiwyg);
          if (!isFullWidth) {
              updateEditorPadding(targetElement, 0);
          } else if (isExpanded && wysiwyg) {
              if (isPinned && paddingNeeded) {
                  updateEditorPadding(
                      targetElement,
                      dockSide === 'left'
                          ? computeLeftDockPadding(effectiveTocWidth, tocGap, true)
                          : effectiveTocWidth
                  );
              } else if (dockSide === 'left') {
                  updateEditorPadding(
                      targetElement,
                      computeLeftDockPadding(isPinned ? effectiveTocWidth : miniTocWidth, tocGap, false)
                  );
              } else {
                  updateEditorPadding(targetElement, 0);
              }
          } else if (dockSide === 'left') {
              updateEditorPadding(
                  targetElement,
                  computeLeftDockPadding(isPinned ? effectiveTocWidth : miniTocWidth, tocGap, false)
              );
          } else {
              updateEditorPadding(targetElement, 0);
          }
      }
  };
    
  let bazaarContentObserver: MutationObserver | null = null;
  let bazaarVisibilityObserver: MutationObserver | null = null;
  let bazaarResizeObserver: ResizeObserver | null = null;

  const startBazaarContentObserver = () => {
      if (bazaarContentObserver) bazaarContentObserver.disconnect();
      if (bazaarVisibilityObserver) bazaarVisibilityObserver.disconnect();
      if (bazaarResizeObserver) bazaarResizeObserver.disconnect();
      if (!targetElement || !isBazaarTarget()) return;
      
      const readmeElement = targetElement.querySelector('.item__readme') || 
                           targetElement.querySelector('.b3-typography') ||
                           targetElement.querySelector('.item__main');
      
      if (readmeElement) {
          bazaarContentObserver = new MutationObserver((mutations) => {
              for (const mutation of mutations) {
                  if (mutation.type === 'childList' || mutation.type === 'subtree') {
                      updateHeadings(currentDocId);
                  }
              }
          });
          bazaarContentObserver.observe(readmeElement, { 
              childList: true, 
              subtree: true 
          });
      }
      
      // 监听集市面板的可见性
      bazaarVisibilityObserver = new MutationObserver(() => {
          checkBazaarVisibility();
      });
      bazaarVisibilityObserver.observe(targetElement, {
          attributes: true,
          attributeFilter: ['class'],
          childList: true,
          subtree: true
      });
      
      // 检查对话框的移除
      const dialog = targetElement.closest('.b3-dialog');
      if (dialog) {
          bazaarVisibilityObserver.observe(dialog, {
              childList: true,
              subtree: true
          });
      }
      
      // 监听对话框容器大小变化
      const dialogContainer = targetElement.closest('.b3-dialog__container') || 
                            targetElement.closest('.b3-dialog');
      if (dialogContainer) {
          bazaarResizeObserver = new ResizeObserver(() => {
              updatePosition();
          });
          bazaarResizeObserver.observe(dialogContainer);
      }
  };
  
  const checkBazaarVisibility = () => {
      if (!targetElement) {
          visible = false;
          return;
      }
      
      // 兼容 SiYuan ≤3.8.2 的 config-bazaar__readme--show 与 3.8.3+ 的 config__view--show
      const isPanelVisible = isBazaarPanelShown(targetElement);
      const isPanelInDom = document.contains(targetElement);
      
      // 必须双向同步：原实现只在「不可见」时置 false、从不置回 true，
      // 而 #configBazaarReadme 是常驻元素（只有 class 在切换），
      // 会导致「进入详情 → 返回列表 → 再进入详情」后再也看不到大纲。
      visible = isPanelVisible && isPanelInDom;
  };

  const updateBazaarPosition = () => {
      // 嵌入态（容器已挂进 #configBazaarReadme 滑入面板内部）：
      // **定位交给 CSS**（容器 absolute + top/right/bottom 锚定），JS 不做 left/top 计算；
      // 但 **尺寸仍必须由 JS 同步**，保证 tocWidth（拖拽改宽）/ miniTocWidth（设置项）/ adaptiveHeight 在集市里生效。
      // 注意：data-bazaar-inline 标记在「容器」上（container 是 .floating-toc），故需经最近的容器读取。
      const hostContainer = container?.closest?.('.siyuan-floating-toc-plugin-container') as HTMLElement | null;
      if (hostContainer?.dataset.bazaarInline === 'true') {
          pinnedStyle = computeBazaarInlineStyle({
              isExpanded,
              effectiveTocWidth: getEffectiveTocWidth(),
              miniTocWidth,
              adaptiveHeight
          });
          return;
      }
      // 回退路径（旧结构/未嵌入）：使用对话框容器或 item__main 元素的位置，而不是 README 元素的位置
      // 因为 README 元素会在容器内部滚动，导致位置不稳定
      const containerElement = targetElement.closest('.b3-dialog__container') || 
                              targetElement.closest('.b3-dialog') ||
                              targetElement.querySelector('.item__main') || 
                              targetElement;
      if (!containerElement) return;
      
      const rect = containerElement.getBoundingClientRect();
      const top = Math.max(rect.top, tocTopOffset);
      const maxHeight = Math.min(rect.height, window.innerHeight - top - 20);
      const effectiveTocWidth = getEffectiveTocWidth();
      
      let left: number;
      if (dockSide === 'left') {
          // 左侧定位：确保不与内容重叠
          left = Math.max(10, rect.left - (isExpanded ? effectiveTocWidth : miniTocWidth) - 10);
      } else {
          // 右侧定位：确保不与内容重叠，且不超出屏幕边界
          left = rect.right + 10;
          const maxLeft = window.innerWidth - (isExpanded ? effectiveTocWidth : miniTocWidth) - 10;
          left = Math.min(left, maxLeft);
          // 弹窗靠右时，避免 TOC 紧贴屏幕滚动条/边缘
          const rightSideWidth = isExpanded ? effectiveTocWidth : miniTocWidth;
          if (left + rightSideWidth + 14 > window.innerWidth) {
              left = window.innerWidth - rightSideWidth - 14;
          }
      }
      
      // 确保不超出屏幕边界
      const currentWidth = isExpanded ? effectiveTocWidth : miniTocWidth;
      left = Math.max(10, Math.min(left, window.innerWidth - currentWidth - 10));
      
      const widthStyle = isExpanded ? `width: ${effectiveTocWidth}px;` : `width: ${miniTocWidth}px;`;
      const heightStyle = `height: ${maxHeight}px;`;

      pinnedStyle = `top: ${top}px; left: ${left}px; z-index: ${tocZIndex}; ${heightStyle} ${widthStyle}`;
      
      // 启动内容观察者
      startBazaarContentObserver();
  };
    
   const updateEditorPadding = (protyleElement: HTMLElement, offset: number) => {
       const content = protyleElement.querySelector('.protyle-content') as HTMLElement;
       if (!content) return;
       
       if (offset > 0) {
           if (dockSide === 'left') {
               content.style.paddingLeft = `${offset}px`;
               content.style.paddingRight = '';
           } else {
               content.style.paddingRight = `${offset}px`;
               content.style.paddingLeft = '';
           }
           appliedPadding = true;
       } else if (appliedPadding) {
           content.style.paddingLeft = '';
           content.style.paddingRight = '';
           appliedPadding = false;
       }
   };

  // Observe attribute changes on wysiwyg element for Full Width toggle
  let attrObserver: MutationObserver | null = null;

  const startAttrObserver = () => {
      if (attrObserver) attrObserver.disconnect();
      if (!targetElement) return;
      
      const wysiwyg = targetElement.querySelector('.protyle-wysiwyg');
      if (wysiwyg) {
          attrObserver = new MutationObserver((mutations) => {
              for (const mutation of mutations) {
                  if (mutation.type === 'attributes' && mutation.attributeName === 'custom-sy-fullwidth') {
                      updatePosition();
                  }
              }
          });
          attrObserver.observe(wysiwyg, { attributes: true, attributeFilter: ['custom-sy-fullwidth'] });
      }
  };

  // Resize Handlers
  const onResizeStart = (e: MouseEvent) => {
      isResizing = true;
      startResizeX = e.clientX;
      startResizeWidth = tocWidth;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      window.addEventListener('mousemove', onResizeMove);
      window.addEventListener('mouseup', onResizeEnd);
  };

  const onResizeMove = (e: MouseEvent) => {
      if (!isResizing) return;
      const delta = e.clientX - startResizeX;
      let newWidth = startResizeWidth + (dockSide === 'left' ? delta : -delta);
      
      if (newWidth < 150) newWidth = 150;
      if (newWidth > 600) newWidth = 600;
      
      tocWidth = newWidth;
      updatePosition();
  };

  const onResizeEnd = () => {
      isResizing = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onResizeMove);
      window.removeEventListener('mouseup', onResizeEnd);
      saveData();
  };

  // Watch for changes
  $: if (targetElement || dockSide || isPinned || isHovering || tocWidth || visible || adaptiveHeight || overlayMode || smoothScroll) {
      if (visible) {
          updatePosition();
      } else {
          // If hidden, force remove padding if it was applied
          if (targetElement) {
              updateEditorPadding(targetElement, 0);
          }
      }
      
      if (resizeObserver) resizeObserver.disconnect();
      if (targetElement && visible) {
          resizeObserver = new ResizeObserver(() => {
              updatePosition();
          });
          resizeObserver.observe(targetElement);
      }
  }

  onMount(async () => {
      const savedData = plugin.data["config.json"];
      if (savedData) {
          // 固定状态按场景分流：
          //  - 集市：使用「会话级」状态（不读、不写全局配置），与文档固定互不影响；
          //  - 其它：沿用全局配置 isPinned。
          isPinned = isBazaar ? bazaarSessionState.pinned : (savedData.isPinned ?? false);
          dockSide = savedData.dockSide ?? 'right';
          tocWidth = savedData.tocWidth ?? 250;
          adaptiveHeight = savedData.adaptiveHeight ?? false;
      }
      
      window.addEventListener('resize', updatePosition);
      startAttrObserver(); // Start observing wysiwyg attributes
      startBazaarContentObserver(); // Start observing bazaar content changes
      updatePosition();
      
      // 集市页面立即更新标题，确保大纲显示
      if (isBazaarTarget()) {
          updateHeadings(currentDocId);
      }
  });
  
  afterUpdate(() => {
      // 定期检查集市面板的可见性
      if (isBazaarTarget()) {
          checkBazaarVisibility();
      }
  });
  
  onDestroy(() => {
      // Issue #55 回归防线：组件销毁（关闭文档/切文档/卸载插件）时必须移除宿主上的
      // 隐藏类，否则该 `.protyle` 元素会永久失去思源原生的动态滚动指示条。
      syncNativeScrollbarHiddenClass(targetElement, false);

      window.removeEventListener('resize', updatePosition);
      removeGlobalCheck();
      if (resizeObserver) resizeObserver.disconnect();
      if (attrObserver) attrObserver.disconnect();
      if (bazaarContentObserver) bazaarContentObserver.disconnect();
      if (bazaarVisibilityObserver) bazaarVisibilityObserver.disconnect();
      if (bazaarResizeObserver) bazaarResizeObserver.disconnect();
      
      if (targetElement && appliedPadding) {
          const content = targetElement.querySelector('.protyle-content');
          if (content) {
              content.style.paddingLeft = '';
              content.style.paddingRight = '';
          }
      }
      
      // 清理滚动监听器
      if (currentScrollElement) {
          currentScrollElement.removeEventListener("scroll", onScroll);
          currentScrollElement = null;
      }
      
      // 清理滚动定时器
      if (scrollTimer) {
          cancelAnimationFrame(scrollTimer);
          scrollTimer = null;
      }
  });

  // Display state
  let maxDepth = 6;

  const scrollToTop = () => {
      // 集市：滚动目标应为「实际可滚动的 README 容器」，而非文档专用元素。
      // 注意：targetElement 是 #configBazaarReadme 面板本体，滚动容器 .item__main 是其**后代**，
      // 故经 resolveBazaarScrollContainer（从 README 后代向上探测）解析，而非直接 findScrollableElement(targetElement)。
      // 找不到可滚动容器时回退到下方文档逻辑（此时目标为空、无副作用）。
      if (targetElement && isBazaarTarget()) {
          const scroller = resolveBazaarScrollContainer(targetElement);
          if (scroller) {
              scroller.scrollTo({ top: 0, behavior: smoothScroll ? 'smooth' : 'auto' });
              return;
          }
      }
      if (targetElement) {
          // 1. 尝试点击原生滚动条的上箭头
          const scrollUpBtn = targetElement.querySelector('.protyle-scroll__up') as HTMLElement;
          if (scrollUpBtn && scrollUpBtn.offsetParent !== null) {
              scrollUpBtn.click();
              return;
          }

          // 2. 尝试发送 Ctrl+Home 键盘事件
          const wysiwyg = targetElement.querySelector('.protyle-wysiwyg');
          if (wysiwyg) {
              wysiwyg.dispatchEvent(new KeyboardEvent('keydown', {
                  key: 'Home',
                  code: 'Home',
                  keyCode: 36,
                  ctrlKey: true,
                  bubbles: true,
                  cancelable: true,
                  composed: true
              }));
              // 给一点时间让事件处理
              setTimeout(() => {
                  const content = targetElement.querySelector(".protyle-content");
                  if (content && content.scrollTop > 0) {
                      content.scrollTop = 0;
                  }
              }, 100);
          } else {
              const content = targetElement.querySelector(".protyle-content");
              if (content) content.scrollTop = 0;
          }
      }
  };

  const scrollToBottom = () => {
      // 集市：滚动目标应为「实际可滚动的 README 容器」，而非文档专用元素。
      // 同 scrollToTop：面板本体不是滚动容器（.item__main 在其内部），经 resolveBazaarScrollContainer 解析。
      if (targetElement && isBazaarTarget()) {
          const scroller = resolveBazaarScrollContainer(targetElement);
          if (scroller) {
              scroller.scrollTo({ top: scroller.scrollHeight, behavior: smoothScroll ? 'smooth' : 'auto' });
              return;
          }
      }
      if (targetElement) {
          // 优化：检查文档是否已完全加载 (data-eof="2" 表示已到底部)
          const content = targetElement.querySelector(".protyle-content");
          if (content && content.getAttribute('data-eof') === '2') {
              content.scrollTop = content.scrollHeight;
              return;
          }

          // 1. 尝试点击原生滚动条的下箭头
          const scrollDownBtn = targetElement.querySelector('.protyle-scroll__down') as HTMLElement;
          if (scrollDownBtn && scrollDownBtn.offsetParent !== null) {
              scrollDownBtn.click();
              return;
          }

          // 2. 尝试发送 Ctrl+End 键盘事件
          const wysiwyg = targetElement.querySelector('.protyle-wysiwyg');
          if (wysiwyg) {
              wysiwyg.dispatchEvent(new KeyboardEvent('keydown', {
                  key: 'End',
                  code: 'End',
                  keyCode: 35,
                  ctrlKey: true,
                  bubbles: true,
                  cancelable: true,
                  composed: true
              }));
          } else {
              // Fallback
              const content = targetElement.querySelector(".protyle-content");
              if (content) content.scrollTop = content.scrollHeight;
          }
      }
  };

  let isRefreshing = false;
  const refreshDoc = () => {
      if (isRefreshing) return;
      // 集市（bazaar）：没有 Protyle 实例，文档式的「刷新/重载」语义不适用。
      // 其刷新语义 = 重新从 DOM 解析 README 大纲。
      if (isBazaarTarget()) {
          isRefreshing = true;
          Promise.resolve(updateHeadings(currentDocId)).finally(() => { isRefreshing = false; });
          return;
      }
      isRefreshing = true;

      // 尝试使用原生 API 刷新
      if (currentProtyle) {
          try {
              // IProtyle 接口通常有一个 getInstance 方法返回 Protyle 类实例
              if (typeof currentProtyle.getInstance === 'function') {
                  const instance = currentProtyle.getInstance();
                  if (instance && typeof instance.reload === 'function') {
                      // console.log("Floating TOC: Reloading using native API (Protyle.reload)");
                      instance.reload(false);
                      setTimeout(() => { isRefreshing = false; }, 500);
                      return;
                  }
              } 
              // 也许直接就是 Protyle 实例？
              else if (typeof currentProtyle.reload === 'function') {
                   // console.log("Floating TOC: Reloading using native API (Direct reload)");
                   currentProtyle.reload(false);
                   setTimeout(() => { isRefreshing = false; }, 500);
                   return;
              }
          } catch (e) {
              console.error("Floating TOC: Failed to reload using native API", e);
          }
      }

      const triggerF5 = () => {
          // Trigger F5 key event to refresh the document
          document.dispatchEvent(new KeyboardEvent('keydown', {
              key: 'F5',
              code: 'F5',
              keyCode: 116,
              bubbles: true
          }));
      };

      // 1. 尝试找到当前文档对应的菜单按钮
      let menuBtn: HTMLElement | null = null;
      
      // 通常在 layout__center 下的 header 中
      const center = targetElement?.closest('.layout__center');
      if (center) {
          const header = center.querySelector('.layout__center-header');
          if (header) {
              menuBtn = header.querySelector('[data-type="more"]');
          }
      }
      
      // 如果是在弹出窗口或浮动窗口中
      if (!menuBtn) {
           const wnd = targetElement?.closest('.b3-dialog__container') || targetElement?.closest('.layout__wnd');
           // ... (窗口查找逻辑可能比较复杂，暂时依赖 F5 回退)
      }

      if (menuBtn) {
          // 2. 点击打开菜单
          menuBtn.click();
          
          // 3. 等待菜单出现并查找刷新项
          setTimeout(() => {
              const menu = document.getElementById('commonMenu');
              let foundAndClicked = false;

              if (menu) {
                  const items = menu.querySelectorAll('.b3-menu__item');
                  let refreshBtn: HTMLElement | null = null;
                  
                  for (let i = 0; i < items.length; i++) {
                      const item = items[i] as HTMLElement;
                      const label = item.querySelector('.b3-menu__label')?.textContent?.trim();
                      if (label === "刷新" || label === "Refresh") {
                          refreshBtn = item;
                          break;
                      }
                  }
                  
                  if (refreshBtn) {
                      refreshBtn.click();
                      foundAndClicked = true;
                  } else {
                      // 未找到刷新按钮，关闭菜单
                      menuBtn?.click();
                  }
              }
              
              if (!foundAndClicked) {
                  // 如果未找到菜单或刷新按钮，执行 F5 回退
                  triggerF5();
              }

              setTimeout(() => { isRefreshing = false; }, 500);
          }, 0);
      } else {
          // 如果找不到按钮，回退到 F5 模拟
          triggerF5();
          setTimeout(() => { isRefreshing = false; }, 500);
      }
  };

  const collapseAll = () => {
      if (headings.length > 0) {
          // Find the minimum depth in the current headings, prioritizing valid headers (h1-h6)
          const validHeadings = headings.filter(h => h.subType && /^h[1-6]$/i.test(h.subType));
          const targetHeadings = validHeadings.length > 0 ? validHeadings : headings;
          
          const minDepth = targetHeadings.reduce((min, h) => (h.depth < min ? h.depth : min), 100);
          maxDepth = minDepth;
      } else {
          maxDepth = 1;
      }
  };

  const expandAll = () => {
      maxDepth = 6;
  };

  const saveData = () => {
      // 获取当前的全局配置中的默认位置，而不是使用当前的临时位置
      const currentConfig = plugin.data["config.json"] || {};
      const defaultDockSide = currentConfig.dockSide || 'right';
      
      const newData = { ...currentConfig, isPinned, dockSide: defaultDockSide, tocWidth, adaptiveHeight };
      plugin.data["config.json"] = newData;
      plugin.saveData("config.json", newData);
  };

  const togglePin = () => {
      isPinned = !isPinned;
      // 分仓持久化：集市只写会话态（不落全局配置）；文档写全局配置。
      // 先更新 isPinned 再调用，确保文档场景 saveData() 读取到最新值。
      applyPinPersistence(isPinned, {
          isBazaar,
          session: bazaarSessionState,
          persist: saveData
      });
  };

  const toggleDockSide = () => {
      dockSide = dockSide === 'right' ? 'left' : 'right';
      // 不保存到全局配置，使其仅对当前会话有效
      // saveData(); 
  };
  
  // Handlers for hover expansion
  // Issue #54：mouseenter 绑在 .collapsed-strip、mouseleave 绑在整个容器，两个基准不同；
  // 加上收起态（工具栏 4 行竖排 + strip 60px padding-top → 容器高 152）与展开态（工具栏 1 行横排 → 138）
  // 矩形不重合，两态之间出现「互斥带」：鼠标落在带内 → 展开使矩形变矮 → 立刻 mouseleave → 收起 →
  // 矩形恢复 → 又 mouseenter → 无限循环（疯狂闪烁）。修复分两步：
  //   1. 进入时快照容器矩形（hoverAnchor），作为「鼠标确实在面板上」的凭证；
  //   2. 离场判定统一走纯函数 isInsideHoverZone(anchor ∪ 当前矩形，各自外扩 HOVER_BUFFER)。
  // 真正收起时三处状态一起清理（isHovering / hoverAnchor / 全局 mousemove 监听）。
  const collapseHover = () => {
      isHovering = false;
      hoverAnchor = null;
      removeGlobalCheck();
  };

  const onMouseEnter = () => {
      if (!isPinned) {
          isHovering = true;
          hoverAnchor = toHoverRect(container?.getBoundingClientRect());
          addGlobalCheck();
      }
  };
  
  const onMouseLeave = (event?: MouseEvent) => {
      // 固定态不收；拖拽调宽时鼠标会滑出手柄区域，也不能收（否则拖到一半面板收起）
      if (isPinned || isResizing) return;
      // mouseleave 属 MouseEvent，clientX/clientY 一般有值；从窗口外离开（或合成事件）常见 0/0，
      // 无坐标可用时无法做容差判定 → 直接按「真正离开」收起，避免留下永不收起的死区。
      const x = event?.clientX ?? 0;
      const y = event?.clientY ?? 0;
      if (x === 0 && y === 0) {
          collapseHover();
          return;
      }
      if (isInsideHoverZone(x, y, toHoverRect(container?.getBoundingClientRect()), hoverAnchor, HOVER_BUFFER)) {
          return;
      }
      collapseHover();
  };

  const addGlobalCheck = () => {
      window.addEventListener('mousemove', onGlobalMouseMove);
  };
  
  const removeGlobalCheck = () => {
      window.removeEventListener('mousemove', onGlobalMouseMove);
  };
  
  const onGlobalMouseMove = (e: MouseEvent) => {
      if (isPinned || !isHovering || !container) {
          removeGlobalCheck();
          return;
      }
      // 拖拽调宽期间不判定离场（鼠标本就贴着手柄外缘移动）
      if (isResizing) return;
      
      // 与 onMouseLeave 共用同一判定纯函数，避免两处逻辑分叉（Issue #54）
      if (!isInsideHoverZone(e.clientX, e.clientY, toHoverRect(container.getBoundingClientRect()), hoverAnchor, HOVER_BUFFER)) {
          collapseHover();
      }
  };

  // Static decoder for performance
  const decoder = document.createElement('div');
  const getPlainText = (html: string) => {
      if (!html) return "";
      decoder.innerHTML = html;
      return decoder.textContent || decoder.innerText || "";
  };

  const isHistoryTarget = () => {
      if (!targetElement) return false;
      if (targetElement.classList.contains("history__text")) return true;
      if (targetElement.closest(".history__text")) return true;
      if (targetElement.closest(".history__panel, .history")) return true;
      if (targetElement.closest(".b3-dialog--open[data-key='dialog-history'], .b3-dialog--open[data-key='dialog-historydoc']")) return true;
      return false;
  };

  const isSearchTarget = () => {
      if (!targetElement) return false;
      if (targetElement.closest(".search__preview")) return true;
      if (targetElement.closest(".b3-dialog--open[data-key='dialog-search']")) return true;
      return false;
  };

  const isBazaarTarget = () => {
    if (!targetElement) return false;
    if (targetElement.id === "configBazaarReadme") return true;
    if (targetElement.closest("#configBazaarReadme")) return true;
    if (targetElement.classList.contains("config-bazaar__readme")) return true;
    if (targetElement.classList.contains("config-bazaar__panel")) return true;
    if (targetElement.closest(".config-bazaar__panel")) return true;
    if (targetElement.classList.contains("item__readme")) return true;
    return false;
  };

  const isSpecialMode = () => {
      return isHistoryTarget() || isSearchTarget() || isBazaarTarget();
  };

  const parseHeadingDepth = (el: HTMLElement, fallback: number) => {
      const tag = el.tagName ? el.tagName.toLowerCase() : "";
      if (/^h[1-6]$/.test(tag)) {
          return parseInt(tag.slice(1), 10);
      }
      const subtype =
          el.getAttribute("data-subtype") ||
          el.getAttribute("data-subType") ||
          el.getAttribute("data-type") ||
          "";
      const match = subtype.match(/h([1-6])/i);
      if (match) return parseInt(match[1], 10);
      const level =
          el.getAttribute("data-level") ||
          el.getAttribute("aria-level") ||
          "";
      const parsed = parseInt(level, 10);
      return Number.isFinite(parsed) ? parsed : fallback;
  };

  const collectHeadingsFromDom = (root: HTMLElement): Heading[] => {
      const contentRoot =
          (root.querySelector(".protyle-content") as HTMLElement | null) ||
          (root.querySelector(".item__readme") as HTMLElement | null) ||
          (root.querySelector(".b3-typography") as HTMLElement | null) ||
          root;
      
      const list: Heading[] = [];
      let syntheticIndex = 0;

      // 1. Collect standard headings
      const elements = Array.from(
          contentRoot.querySelectorAll('[data-type="NodeHeading"], h1, h2, h3, h4, h5, h6')
      ) as HTMLElement[];
      
      elements.forEach((el) => {
          if (el.tagName && /^h[1-6]$/i.test(el.tagName)) {
              const parentHeading = el.closest('[data-type="NodeHeading"]');
              if (parentHeading && parentHeading !== el) {
                  return;
              }
          }
          const id =
              el.getAttribute("data-node-id") ||
              el.getAttribute("data-id") ||
              el.getAttribute("data-oid") ||
              `__toc_dom_${syntheticIndex++}`;
          const depth = parseHeadingDepth(el, 1);
          const content = getPlainText(el.innerHTML || el.textContent || "");
          list.push({
              id,
              content: content || "Untitled",
              depth: depth || 1,
              subType:
                  el.getAttribute("data-subtype") ||
                  el.getAttribute("data-subType") ||
                  (el.tagName ? el.tagName.toLowerCase() : undefined),
              element: el
          });
      });

      // 2. Collect Database Groups
      const avGroups = Array.from(contentRoot.querySelectorAll('.av__group-title')) as HTMLElement[];
      avGroups.forEach((el) => {
          const icon = el.querySelector('.av__group-icon');
          const name = el.querySelector('.av__group-name');
          const counter = el.querySelector('.av__group-counter');
          // The ID is usually on the icon element for AV groups
          const id = icon?.getAttribute("data-id");
          
          if (id && name) {
              list.push({
                  id,
                  content: (name.textContent || "") + (counter ? ` ${counter.textContent}` : ""),
                  depth: 1, // Groups are top-level
                  subType: "av-group",
                  element: el
              });
          }
      });

      // Sort all items by document position
      list.sort((a, b) => {
          if (!a.element || !b.element) return 0;
          return (a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1;
      });

      return list;
  };

  export const updateHeadings = async (docId: string, protyle?: IProtyle | any) => {
    if (protyle) {
        currentProtyle = protyle;
    }
    if (docId) {
      currentDocId = docId;
    }
    
    // 清除之前的聚焦 ID
    focusedIds.clear();

    try {
      // 检查页面是否准备好（避免在页面未加载完成时调用 API）
      if (targetElement) {
        const loading = targetElement.getAttribute("data-loading");
        if (loading === "true") {
          return;
        }
      }

      // 历史记录模式：从 DOM 解析
      if (isHistoryTarget() && targetElement) {
        const domHeadings = collectHeadingsFromDom(targetElement);
        headings = [];
        await new Promise(resolve => setTimeout(resolve, 0));
        headings = domHeadings;
        return;
      }

      // 集市页面模式：从 DOM 解析
      if (isBazaarTarget() && targetElement) {
        const domHeadings = collectHeadingsFromDom(targetElement);
        headings = [];
        await new Promise(resolve => setTimeout(resolve, 0));
        headings = domHeadings;
        return;
      }

      // 检测聚焦模式
      let isFocusMode = false;
      let hasDatabaseGroups = false;

      if (targetElement) {
          const exitFocusBtn = targetElement.querySelector('.protyle-breadcrumb__icon[data-type="exit-focus"]');
          isFocusMode = !!(exitFocusBtn && !exitFocusBtn.classList.contains("fn__none"));
          hasDatabaseGroups = targetElement.querySelector('.av__group-title') !== null;
      }

      if (isFocusMode && targetElement) {
          if (followFocus || hasDatabaseGroups) {
              // 跟随聚焦：从 DOM 解析
              const domHeadings = collectHeadingsFromDom(targetElement);
              headings = [];
              await new Promise(resolve => setTimeout(resolve, 0));
              headings = domHeadings;
              return;
          } else {
              // 不跟随聚焦：获取完整大纲，但标记聚焦范围
              const domHeadings = collectHeadingsFromDom(targetElement);
              domHeadings.forEach(h => focusedIds.add(h.id));
              
              // 获取文档根 ID
              let rootId = "";
              if (currentProtyle?.block?.rootID) {
                  rootId = currentProtyle.block.rootID;
              } else {
                  const breadcrumb = targetElement.querySelector(".protyle-breadcrumb");
                  const firstItem = breadcrumb?.querySelector(".protyle-breadcrumb__item");
                  rootId = firstItem?.getAttribute("data-node-id") || "";
              }

              if (rootId) {
                  docId = rootId;
              }
          }
      }

      if (!docId) return;

      // 使用封装的 API 获取大纲
      const outlineData = await getDocOutline(docId);
      
      // 强制触发响应式更新
      headings = [];
      await new Promise(resolve => setTimeout(resolve, 0));
      
      const apiHeadings = flattenOutline(outlineData, decoder);
      
      // API 返回空数组时的 fallback
      if (apiHeadings.length === 0 && targetElement) {
          const domHeadings = collectHeadingsFromDom(targetElement);
          if (domHeadings.length > 0) {
              headings = domHeadings;
              return;
          }
      }
      
      headings = apiHeadings;
    } catch (error) {
      console.error("Failed to update headings:", error);
    }
  };

  /**
   * 在 DOM 中滚动到目标块并高亮
   */
  const scrollToBlockInDom = (targetBlock: Element) => {
    // console.log('DEBUG: scrollToBlockInDom - targetBlock:', targetBlock);
    const headingBlock = targetBlock.closest('[data-type="NodeHeading"]') || targetBlock;
    
    // ⚠️ 禁止使用「滚动到可视区」的原生 API（它会滚动目标的所有可滚动祖先）—— 集市场景下会把
    //    #configBazaarReadme 面板/弹窗一起滚走（README 被推离 + 下方露白、TOC 连按钮被带出可视区）。
    //    改为只滚动当前场景自己的滚动容器（文档 .protyle-content / 集市 README 容器）。
    const scroller = resolveScrollContainer();
    if (!scroller) return false; // 拿不到容器 → no-op，不做任何兜底

    // 目标块不在该滚动容器内（如宿主内多个 .protyle-content 且目标不在解析出的那个里）
    // → computeRelativeOffset 返回 null，此时差值只是无意义的视差数字，必须 no-op，
    //   否则会被钳制后真实写入 scrollTop → 静默跳到错误位置（比不滚更糟）。
    const offsetTop = computeRelativeOffset(headingBlock, scroller);
    if (offsetTop === null) return false;

    scrollScrollerToOffset(scroller, offsetTop, smoothScroll ? 'smooth' : 'auto');

    // 只对目标标题块应用高亮
    if (headingBlock.hasAttribute('data-node-id')) {
      const isTitleBlock = headingBlock.getAttribute('data-type') === 'NodeHeading';
      if (isTitleBlock) {
        headingBlock.classList.add('protyle-wysiwyg--hl');
        setTimeout(() => {
          headingBlock.classList.remove('protyle-wysiwyg--hl');
        }, 1024);
      }
    }
    return true;
  };

  /**
   * 在 DOM 中查找目标块
   */
  const findTargetBlockInDom = (heading: Heading): Element | null => {
    // console.log('DEBUG: findTargetBlockInDom - searching for:', heading.id);
    
    // 首先检查 heading.element 是否仍在 DOM 中
    if (heading.element && document.contains(heading.element)) {
      const el = heading.element as HTMLElement;
      // 确保元素可见
      if (el.offsetParent !== null && el.offsetWidth > 0 && el.offsetHeight > 0) {
        // console.log('DEBUG: findTargetBlockInDom - found via heading.element');
        return el;
      }
    }

    const searchRoot: ParentNode = targetElement || document;
    const targetElements = searchRoot.querySelectorAll(
      `[data-node-id="${heading.id}"], [data-id="${heading.id}"]`
    );
    
    // console.log('DEBUG: findTargetBlockInDom - querySelectorAll found:', targetElements.length, 'elements');
    
    for (const element of Array.from(targetElements)) {
      const el = element as HTMLElement;
      
      // 跳过嵌入块、不可见元素、面包屑元素、TOC自身元素
      if (el.closest('.protyle-embed') || 
          el.closest('.protyle-breadcrumb') ||
          el.closest('.siyuan-floating-toc-plugin-container') ||
          el.closest('.floating-toc') ||
          el.offsetParent === null || 
          el.offsetWidth === 0 || 
          el.offsetHeight === 0) {
        // console.log('DEBUG: findTargetBlockInDom - skipping element (embed/breadcrumb/toc/invisible)');
        continue;
      }
      
      // 优先选择标题类型元素
      if (el.getAttribute('data-type') === 'NodeHeading') {
        // console.log('DEBUG: findTargetBlockInDom - found NodeHeading');
        return el;
      }
      // 其次选择带有 data-node-id 的块元素
      else if (el.hasAttribute('data-node-id')) {
        // console.log('DEBUG: findTargetBlockInDom - found data-node-id element');
        return el;
      }
      // 支持数据库分组 (AV Groups)
      else if (el.hasAttribute('data-id')) {
        const groupTitle = el.closest('.av__group-title');
        // console.log('DEBUG: findTargetBlockInDom - found AV group');
        return groupTitle || el;
      }
    }
    
    // console.log('DEBUG: findTargetBlockInDom - NOT FOUND');
    return null;
  };

  /**
   * 标题跳转逻辑
   * 参考思源本体 Outline.ts，先检查块折叠状态再决定跳转方式
   */
  const handleClick = async (heading: Heading) => {
    // 文档标题点击 → 滚动到顶部
    if (heading.id === currentDocId) {
      if (targetElement) {
        const content = targetElement.querySelector(".protyle-content");
        if (content) {
          content.scrollTo({ top: 0, behavior: smoothScroll ? "smooth" : "auto" });
        }
      }
      return;
    }

    // 清除高亮和选区
    document.querySelectorAll('.protyle-wysiwyg--hl').forEach(el => {
      el.classList.remove('protyle-wysiwyg--hl');
    });
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      selection.removeAllRanges();
    }

    // 统一跳转分支（issue #34 搜索预览分支 · 已回退为 DOM-only）：
    // 数据库分组 / 历史记录 / 集市页面 / 搜索预览 仅做 DOM 滚动（搜索预览为只读预览表面，
    // 标题已渲染进 DOM，且 navigateToBlock 会驱动主编辑器跳转、打断预览，故不回退应用内跳转）；
    // 其余（普通文档）DOM 中找不到时再 checkBlockFold + navigateToBlock（动态加载外块可跳转）。
    // 核心逻辑提取至 utils/scrollOrNavigate.handleHeadingClick，便于单测覆盖搜索预览分支。
    await handleHeadingClick(heading, plugin, {
      findTargetBlockInDom,
      scrollToBlockInDom,
      checkBlockFold,
      isHistoryTarget,
      isBazaarTarget,
      isSearchTarget,
    });
  };


  let activeHeadingId = "";
  let scrollTimer: any = null;

  // Actions map
  const actionsMap = {
      scrollToTop: {
          icon: '<path fill="currentColor" d="M13,20H11V8L5.5,13.5L4.08,12.08L12,4.08L19.92,12.08L18.5,13.5L13,8V20Z" />',
          handler: () => scrollToTop(),
          title: "Scroll to Top"
      },
      scrollToBottom: {
          icon: '<path fill="currentColor" d="M13,4H11V16L5.5,10.5L4.08,12L12,20L19.92,12L18.5,10.5L13,16V4Z" />',
          handler: () => scrollToBottom(),
          title: "Scroll to Bottom"
      },
      refreshDoc: {
          icon: '<path fill="currentColor" d="M17.65 6.35C16.2 4.9 14.21 4 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08c-.82 2.33-3.04 4-5.65 4-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/>',
          handler: () => refreshDoc(),
          title: "Refresh Document",
          extraClass: (actionId: string) => isRefreshing ? "spinning" : ""
      },
      togglePin: {
          icon: () => isPinned 
            ? '<path fill="currentColor" d="M16,12V4H17V2H7V4H8V12L6,14V16H11.2V22H12.8V16H18V14L16,12Z" />'
            : '<path fill="currentColor" d="M16,12V4H17V2H7V4H8V12L6,14V16H11.2V22H12.8V16H18V14L16,12M8.8,14L10,12.8V4H14V12.8L15.2,14H8.8Z" />',
          handler: () => togglePin(),
          title: () => isPinned ? "Unpin (Collapse)" : (isBazaar ? "Pin (Keep Expanded)" : "Pin (Push Content)")
      },
      toggleDockSide: {
          icon: '<path fill="currentColor" d="M6.5,10L2,14.5L6.5,19V16H11V13H6.5V10M17.5,10V13H13V16H17.5V19L22,14.5L17.5,10Z" />',
          handler: () => toggleDockSide(),
          title: "Switch Side"
      },
      collapseAll: {
          icon: '<path fill="currentColor" d="M19,13H5V11H19V13Z" />',
          handler: () => collapseAll(),
          title: "Collapse All"
      },
      expandAll: {
          icon: '<path fill="currentColor" d="M19,13H13V19H11V13H5V11H11V5H13V11H19V13Z" />',
          handler: () => expandAll(),
          title: "Expand All"
      }
  };

  // 解析当前场景的「纵向滚动容器」：
  //  - 文档 / 历史 / 搜索：`.protyle-content`（原逻辑不变）；
  //  - 集市（bazaar）：经 resolveBazaarScrollContainer 按「实际可滚动」探测（从 README 后代向上取最近者可滚容器），
  //    不再硬编码 `.item__main || .item__readme`；注意不能直接对 targetElement（面板本体）向上探测，其滚动容器是后代；
  // 找不到返回 null（不挂监听 / 不做 scroll-spy）。
  const resolveScrollContainer = (): HTMLElement | null => {
      if (!targetElement) return null;
      const protyleContent = targetElement.querySelector(".protyle-content") as HTMLElement | null;
      if (protyleContent) return protyleContent;
      if (isBazaarTarget()) {
          return resolveBazaarScrollContainer(targetElement);
      }
      return null;
  };

  const onScroll = () => {
      if (scrollTimer) return;
      if (headings.length === 0) return; // Optimization: don't query if no headings
      
      scrollTimer = requestAnimationFrame(() => {
          scrollTimer = null;
          if (!targetElement) return;
          
          // 统一经 resolveScrollContainer 解析滚动容器（集市不再硬编码）
          const contentElement = resolveScrollContainer();
          
          if (!contentElement) return;
    
          const useDomHeadings = isHistoryTarget() || isBazaarTarget();
          const headingElements = useDomHeadings
              ? headings.map(h => h.element).filter((el): el is HTMLElement => !!el)
              : Array.from(contentElement.querySelectorAll('[data-type="NodeHeading"]')) as HTMLElement[];
          
          let currentActiveId = "";
          const contentRect = contentElement.getBoundingClientRect();
          const topOffset = contentRect.top + 100;
    
          for (const el of headingElements) {
              const rect = el.getBoundingClientRect();
              if (rect.top <= topOffset) {
                  if (useDomHeadings) {
                      const match = headings.find(h => h.element === el);
                      currentActiveId = match?.id || "";
                  } else {
                      currentActiveId = el.getAttribute("data-node-id") || "";
                  }
              } else {
                  break;
              }
          }
    
          if (currentActiveId && currentActiveId !== activeHeadingId) {
              activeHeadingId = currentActiveId;
              // ⚠️ 禁止使用「滚动到可视区」的原生 API（会连带滚动所有可滚动祖先 → 集市面板被滚走、TOC 被带出可视区）
              //    改为「只滚自己的列表容器」：展开态滚 .toc-content，折叠态滚 .collapsed-strip。
              const activeTocItem = container?.querySelector(`.toc-item[data-id="${activeHeadingId}"]`);
              if (activeTocItem) {
                  scrollItemWithinOwnScroller(activeTocItem, container, 'nearest', 'smooth');
              }
              const activeStripItem = container?.querySelector(`.strip-item[data-id="${activeHeadingId}"]`);
              if (activeStripItem) {
                  scrollItemWithinOwnScroller(activeStripItem, container, 'nearest', 'smooth');
              }
          }
      });
  };

  // 统一管理滚动监听器，避免重复添加和内存泄漏
  let currentScrollElement: Element | null = null;
  
  const attachScrollListener = (element: Element | null) => {
      if (element === currentScrollElement) return;
      
      // 移除旧的监听器
      if (currentScrollElement) {
          currentScrollElement.removeEventListener("scroll", onScroll);
      }
      
      // 添加新的监听器
      if (element) {
          element.addEventListener("scroll", onScroll, { passive: true });
      }
      
      currentScrollElement = element;
  };

  $: if (targetElement) {
      attachScrollListener(resolveScrollContainer());
  }
  
  afterUpdate(() => {
      if (targetElement) {
          attachScrollListener(resolveScrollContainer());
      }
  });
</script>

{#if visible}
  <div
    class="floating-toc {isPinned ? 'pinned ' + dockSide : (isExpanded ? 'expanded ' + dockSide : 'collapsed ' + dockSide)}"
    class:bazaar={isBazaar}
    style={pinnedStyle}
    bind:this={container}
    on:mouseleave={onMouseLeave}
    role="region"
    aria-label="Floating Table of Contents"
  >
      {#if isExpanded}
      <!-- Resize Handle -->
      <!-- svelte-ignore a11y-no-noninteractive-tabindex -->
      <!-- svelte-ignore a11y-no-static-element-interactions -->
      <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
      <div 
        class="resize-handle" 
        class:left={dockSide==='right'} 
        class:right={dockSide==='left'} 
        on:mousedown|stopPropagation={onResizeStart}
        role="separator"
        aria-label="Resize TOC"
        tabindex="0"
      ></div>
      {/if}
      
      <!-- Scroll Toolbar (Detached) -->
      <div class="scroll-toolbar">
          {#each toolbarConfig as actionId}
              {#if actionsMap[actionId]}
                  {@const action = actionsMap[actionId]}
                  <button 
                    class="scroll-btn" 
                    on:click={action.handler} 
                    title={typeof action.title === 'function' ? action.title() : action.title} 
                    aria-label={typeof action.title === 'function' ? action.title() : action.title}
                  >
                      <svg viewBox="0 0 24 24" width="16" height="16" class={action.extraClass ? action.extraClass(actionId) : ''}>
                        {@html typeof action.icon === 'function' ? action.icon() : action.icon}
                      </svg>
                  </button>
              {/if}
          {/each}
      </div>

      {#if isExpanded}
      <div class="toc-panel">
        <div class="toc-header">
            <div class="header-actions">
                <button class="action-btn" on:click={togglePin} title={isPinned ? "Unpin (Collapse)" : (isBazaar ? "Pin (Keep Expanded)" : "Pin (Push Content)")} aria-label="Toggle Pin">
                {#if isPinned}
                    <svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M16,12V4H17V2H7V4H8V12L6,14V16H11.2V22H12.8V16H18V14L16,12Z" /></svg>
                {:else}
                    <svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M16,12V4H17V2H7V4H8V12L6,14V16H11.2V22H12.8V16H18V14L16,12M8.8,14L10,12.8V4H14V12.8L15.2,14H8.8Z" /></svg>
                {/if}
                </button>
                <!-- dock-side-btn：集市 inline 态下 dockSide 不生效（定位由 CSS 锚定面板右侧），单独隐藏 -->
                <button class="action-btn dock-side-btn" on:click={toggleDockSide} title="Switch Side" aria-label="Switch Dock Side">
                    <svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M6.5,10L2,14.5L6.5,19V16H11V13H6.5V10M17.5,10V13H13V16H17.5V19L22,14.5L17.5,10Z" /></svg>
                </button>
                
                <button class="action-btn" on:click={collapseAll} title="Collapse All" aria-label="Collapse All">
                    <svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M19,13H5V11H19V13Z" /></svg>
                </button>
                <button class="action-btn" on:click={expandAll} title="Expand All" aria-label="Expand All">
                    <svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M19,13H13V19H11V13H5V11H11V5H13V11H19V13Z" /></svg>
                </button>
            </div>
        </div>
        <div class="toc-content">
            {#if headings.length === 0}
                <div class="toc-empty">No headings</div>
            {:else}
                {#each headings as heading}
                {#if heading.depth <= maxDepth}
                <div
                    class="toc-item level-{heading.depth}"
                    class:active={heading.id === activeHeadingId}
                    class:focused-scope={focusedIds.has(heading.id)}
                    data-id={heading.id}
                    on:click|stopPropagation={() => handleClick(heading)}
                    on:keydown|stopPropagation={(e) => e.key === 'Enter' && handleClick(heading)}
                    title={heading.content}
                    role="button"
                    tabindex="0"
                >
                    <div class="toc-text">{heading.content}</div>
                    {#if heading.subType}
                    <div class="toc-badge">{heading.subType.toUpperCase()}</div>
                    {/if}
                </div>
                {/if}
                {/each}
            {/if}
        </div>
      </div>
    {:else}
      <!-- Collapsed State: Mini-map with strips -->
       <!-- svelte-ignore a11y-no-static-element-interactions -->
       <div 
         class="collapsed-strip" 
         class:right-align={dockSide==='right'} 
         class:left-align={dockSide==='left'} 
         on:mouseenter={onMouseEnter} 
         role="region" 
         aria-label="Collapsed TOC"
       >
           <div class="strip-content">
               {#if headings.length === 0}
                   <!-- Show a placeholder dot if no headings -->
                   <div class="strip-placeholder"></div>
               {:else}
                   {#each headings as heading}
                       <div 
                           class="strip-item"
                           class:active={heading.id === activeHeadingId}
                           data-id={heading.id}
                           style="width: {Math.max(20, 100 - (heading.depth - 1) * 15)}%;"
                           on:click|stopPropagation={() => handleClick(heading)}
                           on:keydown|stopPropagation={(e) => e.key === 'Enter' && handleClick(heading)}
                           title={heading.content}
                           role="button"
                           tabindex="0"
                       ></div>
                   {/each}
               {/if}
           </div>
       </div>
    {/if}
  </div>
{/if}

<style lang="scss">
  :global(.siyuan-floating-toc-plugin-container) {
    position: absolute;
    width: 0;
    height: 0;
    overflow: visible;
    flex: none;
  }

  /* 集市（bazaar）详情弹窗场景：容器被挂到 document.body，
     需提升层级并改用 fixed 定位，避免被 .b3-dialog 弹窗盖住而无法点击。
     仅作用于「未嵌入面板」的 [data-bazaar="true"]（回退路径），不影响嵌入态、文档/搜索/历史等原场景。
     注意：该显式 z-index 会使容器成为层叠上下文，其内的 .floating-toc 层级相对本容器计算，
     因此两个集市页仍稳定压过 .b3-dialog —— 此项为集市场景的契约，勿改小。 */
  :global(.siyuan-floating-toc-plugin-container[data-bazaar="true"]:not([data-bazaar-inline="true"])) {
    position: fixed;
    z-index: 999;
  }

  /* 集市（bazaar）嵌入态：容器已挂进 #configBazaarReadme 滑入面板内部。
     由于面板自身 position:absolute（width:100%，右侧 -100% 滑入）→ 作为包含块成立。
     容器锚定面板内右侧（top/right/bottom 由面板撑开），TOC 随之与 README 上下对齐、
     并随面板滑入/滑出移动与显隐。base 规则的 width:0 保留（不挤压 README 布局）；
     此处 height:auto 覆盖 base 的 height:0，令 top+bottom 生效为「撑满」。 */
  :global(.siyuan-floating-toc-plugin-container[data-bazaar-inline="true"]) {
    position: absolute;
    top: 16px;
    right: 16px;
    bottom: 16px;
    width: 0;
    height: auto;
    overflow: visible;
    flex: none;
    z-index: 999;
  }

  /* 嵌入态的 TOC 本体：必须由 fixed 改为 absolute。
     原因（CSS 已知陷阱）：.floating-toc 原为 position:fixed，但滑入面板带 transform 过渡，
     处于带 transform 的祖先子树内时 fixed 会相对该祖先定位，导致 TOC 被甩到面板/弹窗边缘、与 README 脱节。
     改为 absolute 后相对容器（其右缘 = 面板右侧内边距处）定位，稳定贴合面板内部。
     ⚠️ 此处 **不写 width/height**：宽度（tocWidth / miniTocWidth / 拖拽）与高度（adaptiveHeight）
     由 JS 经 computeBazaarInlineStyle 内联同步（内联样式优先级高于本规则）；
     本规则只负责「把定位从 fixed 切换为 absolute + 贴容器右侧 / 顶部」。 */
  :global(.siyuan-floating-toc-plugin-container[data-bazaar-inline="true"] .floating-toc) {
    position: absolute;
    top: 0;
    right: 0;
    left: auto;
  }

  .floating-toc {
    position: fixed;
    /* 仅为首帧兜底：实际层级由 JS 通过 computeTocZIndex(取自 window.siyuan.zIndex) 内联写入，
       保证不高于思源原生浮层（修复 #44）。请勿把该值调高。 */
    z-index: 20;
    display: flex;
    flex-direction: column;
    font-family: var(--b3-font-family);
    transition: width 0.2s ease, opacity 0.2s ease, left 0.2s ease;
    gap: 4px;
  }
  
  .toc-panel {
    flex: 1;
    display: flex;
    flex-direction: column;
    background: var(--b3-theme-surface);
    border: 1px solid var(--b3-theme-border);
    border-radius: 8px;
    overflow: hidden;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
    transition: all 0.2s ease;
  }
  
  /* 固定状态样式 */
  .floating-toc.pinned .toc-panel {
    border-radius: 8px;
    box-shadow: none;
    border: 1px solid var(--b3-theme-border);
    background: var(--b3-theme-background);
  }
  
  /* 滚动工具栏样式 */
  .scroll-toolbar {
    display: grid;
    gap: 8px;
    padding: 2px;
    flex-shrink: 0;
    transition: all 0.2s ease;
  }
  
  .scroll-btn {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--b3-theme-surface);
    border: 1px solid var(--b3-theme-border);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    color: var(--b3-theme-on-surface-light);
    box-shadow: 0 2px 4px rgba(0,0,0,0.1);
    transition: all 0.2s ease;
    outline: none;
  }
  
  .scroll-btn:hover {
    background: var(--b3-theme-surface-light);
    color: var(--b3-theme-on-surface);
    transform: translateY(-1px);
    box-shadow: 0 4px 8px rgba(0,0,0,0.15);
  }
  
  /* 折叠状态调整 */
  .floating-toc.collapsed .scroll-toolbar {
    grid-template-rows: repeat(4, auto);
    grid-auto-flow: column;
    justify-content: center;
    gap: 4px;
    width: max-content;
  }
  
  .floating-toc.collapsed .scroll-btn {
    width: 20px;
    height: 20px;
    padding: 0;
  }
  
  .floating-toc.collapsed .scroll-btn svg {
    width: 12px;
    height: 12px;
  }

  /* 展开状态调整 */
  .floating-toc.expanded .scroll-toolbar, 
  .floating-toc.pinned .scroll-toolbar {
      grid-template-columns: repeat(4, auto);
      grid-auto-flow: row;
      justify-content: center;
  }


  /* 折叠状态面板 */
  .floating-toc.collapsed .toc-panel {
    background: transparent;
    border: none;
    box-shadow: none;
  }
  
  /* 折叠状态 */
  .floating-toc.collapsed {
    /* width: 32px !important; REMOVED: width is now handled by inline style */
    opacity: 0.8;
    background: transparent;
    border: none;
    box-shadow: none;
    cursor: pointer;
    transition: opacity 0.2s ease;
  }
  
  .floating-toc.collapsed:hover {
    opacity: 1;
  }
  
  /* 折叠条样式 */
  .collapsed-strip {
    flex: 1;
    width: 100%;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    padding: 60px 0 8px 0;
    scrollbar-width: none;
  }
  
  .collapsed-strip.right-align {
    align-items: flex-end;
  }

  .collapsed-strip.left-align {
    align-items: flex-start;
  }
  
  .collapsed-strip::-webkit-scrollbar {
    display: none;
  }
  
  .strip-content {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  
  /* Inherit alignment from parent */
  .collapsed-strip.right-align .strip-content {
    align-items: flex-end;
  }
  
  .collapsed-strip.left-align .strip-content {
    align-items: flex-start;
  }
  
  .strip-item {
    height: 4px;
    background-color: var(--b3-theme-on-surface-light);
    border-radius: 2px;
    opacity: 0.5;
    cursor: pointer;
    transition: all 0.2s ease;
    min-width: 4px;
  }
  
  .strip-item:hover {
    opacity: 1;
    background-color: var(--b3-theme-on-surface);
  }
  
  .strip-item.active {
    background-color: var(--b3-theme-primary);
    opacity: 1;
    height: 4px;
    box-shadow: 0 0 4px var(--b3-theme-primary);
    transition: all 0.3s ease;
  }

  /* 展开/固定状态 */
  .floating-toc.expanded, .floating-toc.pinned {
    /* 宽度由内联样式处理 */
  }
  
  /* 调整大小手柄 */
  .resize-handle {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 4px;
    cursor: col-resize;
    z-index: 1000;
    background: transparent;
    transition: background 0.2s ease;
  }
  
  .resize-handle:hover, .resize-handle:active {
    background: var(--b3-theme-on-surface-light);
    opacity: 0.3;
  }
  
  .resize-handle.left { left: 0; }
  .resize-handle.right { right: 0; }

  /* 标题栏样式 */
  .toc-header {
    padding: 8px 12px;
    background: var(--b3-theme-background-light);
    border-bottom: 1px solid var(--b3-theme-border);
    cursor: default;
    display: flex;
    justify-content: center;
    align-items: center;
    font-weight: bold;
    user-select: none;
    font-size: 14px;
    color: var(--b3-theme-on-surface);
  }
  
  .header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    justify-content: space-between;
  }
  
  .action-btn {
    background: transparent;
    border: none;
    cursor: pointer;
    color: var(--b3-theme-on-surface-light);
    padding: 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 4px;
    transition: all 0.2s ease;
    outline: none;
    width: 28px;
    height: 28px;
  }
  
  .action-btn:hover {
    background: var(--b3-theme-surface-light);
    color: var(--b3-theme-on-surface);
  }

  /* 内容区域 */
  .toc-content {
    overflow-y: auto;
    padding: 8px 0;
    flex: 1;
    scrollbar-width: none; /* Firefox: 完全隐藏滚动条 */
  }
  
  .toc-content::-webkit-scrollbar {
    width: 3px;
    background: transparent;
  }

  .toc-content::-webkit-scrollbar-track {
    background: transparent;
  }

  .toc-content::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 2px;
  }

  .toc-content:hover::-webkit-scrollbar-thumb {
    background: rgba(128, 128, 128, 0.15);
  }

  .toc-content:hover::-webkit-scrollbar-thumb:hover {
    background: rgba(128, 128, 128, 0.25);
  }

  .toc-empty {
    padding: 16px;
    text-align: center;
    color: var(--b3-theme-on-surface-light);
    font-size: 12px;
    font-style: italic;
  }

  .strip-placeholder {
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background-color: var(--b3-theme-on-surface-light);
    opacity: 0.5;
  }

  /* 标题项样式 */
  .toc-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 12px 6px 0;
    cursor: pointer;
    font-size: 14px;
    color: var(--b3-theme-on-surface);
    line-height: 1.5;
    border-left: 3px solid transparent;
    transition: all 0.2s ease;
    outline: none;
  }

  .toc-item:hover {
    background: var(--b3-theme-background-light);
  }

  .toc-item.active {
    background: var(--b3-theme-background-light);
    color: var(--b3-theme-primary);
    border-left-color: var(--b3-theme-primary);
    font-weight: 500;
    transition: all 0.3s ease;
  }

  /* 聚焦模式高亮范围 */
  .toc-item.focused-scope {
    background-color: var(--b3-theme-surface-lighter);
    border-right: 3px solid var(--b3-theme-primary-light);
  }
  
  /* 确保选中状态优先 */
  .toc-item.active.focused-scope {
    background: var(--b3-theme-background-light);
    border-left-color: var(--b3-theme-primary);
    border-right-color: var(--b3-theme-primary);
  }

  /* 标题文本样式 */
  .toc-text {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    margin-right: 8px;
  }

  /* 标题类型标签 */
  .toc-badge {
    font-size: 10px;
    color: var(--b3-theme-on-surface-light);
    background: var(--b3-theme-surface-light);
    padding: 1px 4px;
    border-radius: 4px;
    flex-shrink: 0;
    opacity: 0.6;
    transition: opacity 0.2s ease;
  }
  
  .toc-item:hover .toc-badge {
    opacity: 1;
  }

  /* 标题缩进级别 */
  .level-1 { padding-left: 8px; }
  .level-2 { padding-left: 16px; }
  .level-3 { padding-left: 24px; }
  .level-4 { padding-left: 32px; }
  .level-5 { padding-left: 40px; }
  .level-6 { padding-left: 48px; }
  
  /* 无障碍支持 */
  .toc-item:focus {
    outline: 2px solid var(--b3-theme-primary);
    outline-offset: -2px;
    border-radius: 4px;
  }

  .scroll-btn:focus {
    outline: 2px solid var(--b3-theme-primary);
    outline-offset: 1px;
  }

  .action-btn:focus {
    outline: 2px solid var(--b3-theme-primary);
    outline-offset: 1px;
    border-radius: 4px;
  }

  /* 响应式调整 */
  @media (max-width: 768px) {
    .floating-toc {
      /* Width is now handled by inline style via JS logic */
    }
    
    .toc-width {
      min-width: 150px;
      max-width: 300px;
    }
  }
  
  @keyframes spin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
  }
  
  .spinning {
    animation: spin 1s linear infinite;
    transform-origin: center;
  }

  /* 集市场景：只隐藏「确实无效」的按钮。
     ⚠️ 历史遗留曾把整个 .header-actions 与 .scroll-toolbar 隐藏（当年这些按钮在集市无效）。
     v0.1.31 之后：↑/↓ 已能真正滚动 README（resolveBazaarScrollContainer + 集市分支滚动），
     固定状态也已独立且会话级生效 —— 置顶/置底/刷新/图钉/折叠/展开均已有效，必须可见。
     仅「切换侧栏 Switch Side」在集市 inline 态下由 CSS 锚定在面板右侧、dockSide 不生效，故单独隐藏。 */
  .floating-toc.bazaar .dock-side-btn {
    display: none;
  }

  /* Issue #55：收起态悬浮大纲与思源右侧「动态滚动指示条」重叠（▲/▼ 与滑块被大纲竖条压住）。
     由 JS 在「停靠右侧 + 大纲可见 + 开关开启」时给宿主 .protyle 加上 .siyuan-floating-toc-hide-scrollbar，
     作用域严格限定在该类之下：只影响当前文档，不影响其它文档/其它用户/其它插件。
     ⚠️ 禁止写成全局 `.protyle-scroll { ... }`。

     ⚠️⚠️ 必须用 visibility: hidden，**绝不可改成 display: none**（改了会打断工具栏 ↑/↓）：
       - 本组件的 scrollToTop / scrollToBottom 会先尝试 `.protyle-scroll__up` / `.protyle-scroll__down`
         的**原生 .click()**（思源自带的上/下翻页 + 懒加载触发），其守卫是 `offsetParent !== null`；
       - `display: none` 会让 `offsetParent` 变为 null → 原生点击路径被整个跳过，
         scrollToBottom 又没有 `data-eof === '2'` 之外的兜底，长文档上「点 ↓ 没反应」；
       - `visibility: hidden` 的元素 `offsetParent` **仍非 null** → 原生点击路径完整保留，
         且视觉上一样完全隐藏；该元素绝对定位（right:12px、不参与文档流），不占位、不引起布局位移。 */
  :global(.siyuan-floating-toc-hide-scrollbar .protyle-scroll) {
    visibility: hidden;
  }
</style>

/**
 * 工业级 FLIP 拖拽避让核心调度引擎（带高精度中心线碰撞检测）
 * 复刻 dnd-kit 三重微任务调度 + WAAPI 硬件加速架构
 */
export class HighPerformanceFlipper {
  #indicesMap = new Map();       // 存储 DOM 节点与当前 index 信号的映射
  #previousIndices = new Map();  // 存储上一次稳定的 index 快照
  #animationsMap = new WeakMap(); // 存储每个 DOM 节点正在运行的 WAAPI 实例

  constructor(container) {
    this.container = container;
    this.isRendering = false;    
  }

  /**
   * 注册列表初始化状态
   */
  registerItems(elements) {
    elements.forEach((el, index) => {
      this.#indicesMap.set(el, index);
      this.#previousIndices.set(el, index);
    });
  }

  /**
   * 核心监听器：接管 dragover 宏任务（内置高精度碰撞检测）
   */
  onDragOver(event, sourceElement, targetElement) {
    const sourceIndex = this.#indicesMap.get(sourceElement);
    const targetIndex = this.#indicesMap.get(targetElement);
    
    if (sourceIndex === undefined || targetIndex === undefined || sourceIndex === targetIndex) return;

    // -------------------------------------------------------------
    // 【核心补全：基于鼠标坐标与目标中心线的高精度碰撞检测】
    // -------------------------------------------------------------
    const targetRect = targetElement.getBoundingClientRect();
    // 计算目标条目的物理中心线 (Y轴中点)
    const targetCenterY = targetRect.top + targetRect.height / 2;
    // 获取当前鼠标的真实 Y 轴物理坐标
    const mouseIndexY = event.clientY;

    // 判断当前拖拽方向
    const isMovingDown = sourceIndex < targetIndex;

    if (isMovingDown) {
      // 【向下滑动】：只有当鼠标（代表条目下边界趋势）越过目标条目的中心线时，才触发交换
      if (mouseIndexY < targetCenterY) return;
    } else {
      // 【向上滑动】：只有当鼠标（代表条目上边界趋势）升过目标条目的中心线时，才触发交换
      if (mouseIndexY > targetCenterY) return;
    }

    // -------------------------------------------------------------
    // 【层级 1：宏任务同步阶段放行】
    // 碰撞通过，抓取当前排队前的状态快照，用于后续防冲突核对（hasChanged）
    // -------------------------------------------------------------
    const snapshotIndices = new Map(this.#indicesMap);

    queueMicrotask(() => {
      // 细节 1：给上层业务/插件留出完美的同步拦截时间窗口
      if (event.defaultPrevented) return;

      // -------------------------------------------------------------
      // 【层级 2：第一层微任务 queueMicrotask】
      // -------------------------------------------------------------
      if (this.isRendering) return; 
      this.isRendering = true;

      Promise.resolve().then(() => {
        // 细节 2：终极防冲突核对（hasChanged）
        if (this.#hasChanged(snapshotIndices)) {
          this.isRendering = false;
          return;
        }

        // 【关键修复】在 DOM 重排前，记录所有元素的当前位置
        // 这样才能确保每次交换都基于前一个稳定状态，而不是拖动初始时的位置
        const currentElements = Array.from(this.container.children);
        currentElements.forEach((el) => {
          el.dataset.lastTop = el.getBoundingClientRect().top;
        });

        // -------------------------------------------------------------
        // 【核心操作：根据滑动方向，硬核原生重构 DOM】
        // -------------------------------------------------------------
        // 向下动插入到目标后面，向上动插入到目标前面
        const position = isMovingDown ? 'afterend' : 'beforebegin';
        targetElement.insertAdjacentElement(position, sourceElement);

        // -------------------------------------------------------------
        // 【层级 3：模拟 Signal 的 batch() 批量状态更新】
        // -------------------------------------------------------------
        this.#batchUpdateIndices();

        this.isRendering = false;
      });
    });
  }

  /**
   * 模拟 Signal 的 batch 更新与 Effect 触发
   */
  #batchUpdateIndices() {
    const currentElements = Array.from(this.container.children);
    
    // 1. 同步阶段：在内存账本中，抢先记录所有元素在【重排前】的真实绝对坐标
    // 这一步至关重要，它充当了 FLIP 中的 "First"（其实是最新坑位被占领前的历史位置记录）
    currentElements.forEach((el) => {
      if (!el.dataset.lastTop) {
        el.dataset.lastTop = el.getBoundingClientRect().top;
      }
    });

    // 2. 更新内存账本的 index 信号
    currentElements.forEach((el, newIndex) => {
      this.#indicesMap.set(el, newIndex);
    });

    // 3. 触发响应式 Effect：让所有条目的 animate 任务在微任务队列末尾排队
    currentElements.forEach((el) => {
      const index = this.#indicesMap.get(el);
      const prevIndex = this.#previousIndices.get(el);

      if (index !== prevIndex) {
        this.#previousIndices.set(el, index); // 状态追上
        
        // 丢进第三层最深微任务队列尾部，当做“收尸人”
        queueMicrotask(() => {
          this.#runFLIPAnimation(el);
        });
      }
    });
  }

  /**
   * 【层级 4：最后一层微任务】统一测算尺寸，WAAPI 硬件加速开跑
   */
  #runFLIPAnimation(el) {
    // 1. 绝对安全的空中接管：先停掉自身旧动画，保持纯净状态
    const activeAnim = this.#animationsMap.get(el);
    if (activeAnim) activeAnim.cancel();

    // 2. 测量 Last 位置：由于在微任务最末尾，DOM 树已经完全稳定，
    // 浏览器会把所有条目的 getBoundingClientRect 合并，直接白嫖缓存！
    const rect = el.getBoundingClientRect();
    const currentTop = rect.top;
    
    // 3. 计算 FLIP 差值
    const lastTop = el.dataset.lastTop ? parseFloat(el.dataset.lastTop) : currentTop;
    const deltaY = lastTop - currentTop;
    
    // 立即清除历史标记，为下一次 dragover 腾出干净的舞台
    el.removeAttribute('data-last-top'); 

    if (deltaY === 0) return;

    // 4. 发射 WAAPI：直接托管给 GPU 合成器线程，完美闭环
    const animation = el.animate(
      [
        { transform: `translateY(${deltaY}px)` },
        { transform: 'translateY(0)' }
      ],
      {
        duration: 220,
        easing: 'cubic-bezier(0.2, 0, 0, 1)', 
      }
    );

    this.#animationsMap.set(el, animation);
  }

  #hasChanged(snapshot) {
    for (const [el, idx] of snapshot.entries()) {
      if (this.#indicesMap.get(el) !== idx) return true;
    }
    return false;
  }
}
# dnd-kit 事件流 - 代码片段集合

这个文件包含了事件流中的关键代码片段，按执行流程组织。

## 📚 目录

1. [Sensor 层 - 原生事件捕获](#sensor-层---原生事件捕获)
2. [DragActions 层 - 事件转换](#dragactions-层---事件转换)
3. [碰撞检测层](#碰撞检测层)
4. [Monitor 层 - 事件分发](#monitor-层---事件分发)
5. [Plugin 层 - 业务处理](#plugin-层---业务处理)

---

## Sensor 层 - 原生事件捕获

### 文件位置

- **PointerSensor**: `packages/dom/src/core/sensors/pointer/PointerSensor.ts`
- **DragSensor**: `packages/dom/src/core/sensors/drag/DragSensor.ts`

### PointerSensor.bind() - 注册 pointerdown 监听

```typescript
// 🔗 packages/dom/src/core/sensors/pointer/PointerSensor.ts:134
public bind(source: Draggable, options = this.options): CleanupFunction {
  const unbind = effect(() => {
    const controller = new AbortController();
    const {signal} = controller;

    // ① 创建监听器回调
    const listener: EventListener = (event: Event) => {
      if (isPointerEvent(event)) {
        this.handlePointerDown(event, source, options);  // → 转到 handlePointerDown
      }
    };

    // ② 确定监听目标
    let targets = [source.handle ?? source.element];

    if (options?.activatorElements) {
      if (Array.isArray(options.activatorElements)) {
        targets = options.activatorElements;
      } else {
        targets = options.activatorElements(source);
      }
    }

    // ③ 为每个目标绑定 pointerdown 监听
    for (const target of targets) {
      if (!target) continue;

      patchWindow(target.ownerDocument.defaultView);
      target.addEventListener('pointerdown', listener, {signal});
    }

    return () => controller.abort();
  });

  return unbind;
}
```

### PointerSensor.handlePointerDown() - 评估激活条件

```typescript
// 🔗 packages/dom/src/core/sensors/pointer/PointerSensor.ts:170
protected handlePointerDown(
  event: PointerEvent,
  source: Draggable,
  options: PointerSensorOptions | undefined
) {
  // ✅ 验证条件
  if (
    this.disabled ||
    !event.isPrimary ||
    event.button !== 0 ||
    !isElement(event.target) ||
    source.disabled ||
    isCapturedBySensor(event) ||
    !this.manager.dragOperation.status.idle
  ) {
    return;
  }

  // ✅ 检查预防激活回调
  const {preventActivation = defaults.preventActivation} = options ?? {};

  if (preventActivation?.(event, source)) {
    return;
  }

  // ✅ 获取初始坐标
  const {target} = event;
  const offset = getFrameTransform(source.element);
  const {x, y} = getEventCoordinates(event);

  this.initialCoordinates = {
    x: x * offset.scaleX + offset.x,
    y: y * offset.scaleY + offset.y,
  };

  // ✅ 获取激活约束
  const constraints = this.activationConstraints(event, source, options);
  (event as any).sensor = this;  // 标记来自 sensor 的事件

  // ✅ 创建激活控制器
  // 这里等待激活约束满足 (delay, distance, tolerance)
  const controller = new ActivationController<PointerEvent>(
    constraints,
    (event) => this.handleStart(source, event)  // → 当激活时调用 handleStart
  );

  controller.signal.onabort = () => this.handleCancel(event);
  controller.onEvent(event);  // 评估激活条件

  this.controller = controller;

  // ✅ 绑定 pointermove、pointerup、pointercancel 监听
  const documents = getDocuments();
  const unbindListeners = this.listeners.bind(documents, [
    {
      type: 'pointermove',
      listener: (event: PointerEvent) =>
        this.handlePointerMove(event, source),  // → 转到 handlePointerMove
    },
    {
      type: 'pointerup',
      listener: this.handlePointerUp,  // → 转到 handlePointerUp
      options: {
        capture: true,
      },
    },
    {
      type: 'pointercancel',
      listener: this.handleCancel,
    },
    {
      type: 'dragstart',
      listener: isNativeDraggable ? this.handleCancel : preventDefault,
      options: {
        capture: true,
      },
    },
  ]);

  const cleanup = () => {
    unbindListeners();
    this.initialCoordinates = undefined;
  };

  this.#cleanup.add(cleanup);
}
```

### PointerSensor.handleStart() - 开始拖拽

```typescript
// 🔗 packages/dom/src/core/sensors/pointer/PointerSensor.ts:314
protected handleStart(source: Draggable, event: PointerEvent) {
  const {manager, initialCoordinates} = this;

  if (!initialCoordinates || !manager.dragOperation.status.idle) {
    return;
  }

  if (event.defaultPrevented) {
    return;
  }

  // ① 调用 DragActions.start()
  // → 转到 DragActions.start()
  const controller = manager.actions.start({
    coordinates: initialCoordinates,
    event,
    source,
  });

  if (controller.signal.aborted) return this.cleanup();

  event.preventDefault();

  // ② 设置指针捕获
  const ownerDocument = getDocument(event.target);
  const pointerCaptureTarget = ownerDocument.body;

  try {
    pointerCaptureTarget.setPointerCapture(event.pointerId);
  } catch {
    this.handleCancel(event);
    return;
  }

  // ③ 绑定额外的事件监听（阻止默认行为）
  const listenerTargets = isElement(event.target)
    ? [event.target, pointerCaptureTarget]
    : pointerCaptureTarget;

  const unbind = this.listeners.bind(listenerTargets, [
    {
      type: 'touchmove',
      listener: preventDefault,
      options: {
        passive: false,
      },
    },
    {
      type: 'click',
      listener: preventDefault,
    },
    {
      type: 'contextmenu',
      listener: preventDefault,
    },
    {
      type: 'keydown',
      listener: this.handleKeyDown,
    },
  ]);

  this.#cleanup.add(unbind);
}
```

### PointerSensor.handlePointerMove() - 处理指针移动

```typescript
// 🔗 packages/dom/src/core/sensors/pointer/PointerSensor.ts:266
protected handlePointerMove(event: PointerEvent, source: Draggable) {
  // ① 如果还未激活，继续检查激活条件
  if (this.controller?.activated === false) {
    this.controller?.onEvent(event);
    return;
  }

  // ② 如果已经开始拖拽
  if (this.manager.dragOperation.status.dragging) {
    // 获取指针坐标
    const coordinates = getEventCoordinates(event);

    // 处理 frame 变换 (iframe 等)
    const offset = getFrameTransform(source.element);

    coordinates.x = coordinates.x * offset.scaleX + offset.x;
    coordinates.y = coordinates.y * offset.scaleY + offset.y;

    // 阻止默认和冒泡
    event.preventDefault();
    event.stopPropagation();

    // ③ 存储最新坐标和事件
    this.latest.event = event;
    this.latest.coordinates = coordinates;

    // ④ 使用 scheduler 批量处理
    // (多个 pointermove 事件可能被合并成一次处理)
    scheduler.schedule(this.handleMove);  // → 转到 handleMove
  }
}

// 关联的 handleMove 方法
protected handleMove = () => {
  const {event, coordinates: to} = this.latest;

  if (!event || !to) {
    return;
  }

  // ⑤ 调用 DragActions.move()
  // → 转到 DragActions.move()
  this.manager.actions.move({event, to});
};
```

### PointerSensor.handlePointerUp() - 处理指针释放

```typescript
// 🔗 packages/dom/src/core/sensors/pointer/PointerSensor.ts (约 380 行)
private handlePointerUp(event: PointerEvent) {
  const {status} = this.manager.dragOperation;

  if (!status.idle) {
    event.preventDefault();
    event.stopPropagation();

    // 确定是否取消
    const canceled = !status.initialized;

    // ① 调用 DragActions.stop()
    // → 转到 DragActions.stop()
    this.manager.actions.stop({event, canceled});
  }
}
```

### DragSensor - 处理原生 Drag and Drop API

```typescript
// 🔗 packages/dom/src/core/sensors/drag/DragSensor.ts:32
public bind(source: Draggable, options: DragSensorOptions): CleanupFunction {
  const unbind = effect(() => {
    const target = source.handle ?? source.element;

    const listener: EventListener = (event: Event) => {
      if (event instanceof DragEvent) {
        this.handleDragStart(event, source, options);  // → 转到 handleDragStart
      }
    };

    if (target) {
      target.addEventListener('dragstart', listener);

      return () => {
        target.removeEventListener('dragstart', listener);
      };
    }
  });

  return unbind;
}

// 处理 dragstart
private handleDragStart = (
  event: DragEvent,
  source: Draggable,
  _options: DragSensorOptions
) => {
  if (!isElement(event.target)) {
    return;
  }

  if (source.disabled === true) {
    return;
  }

  const element = source.handle ?? source.element;

  if (!element) {
    return;
  }

  // ① 设置拖拽源
  this.manager.actions.setDragSource(source.id);

  event.stopImmediatePropagation();
  event.dataTransfer?.clearData();

  // ② 编码源信息到 dataTransfer
  const {width, height} = element.getBoundingClientRect();
  const data = encode({
    id: source.id,
    type: source.type,
    rect: {width, height},
  });

  event.dataTransfer?.setData(`application/dnd-kit;${data}`, ' ');

  // ③ 绑定 drag、dragover、dragend 监听
  this.unbind = this.listeners.bind(document, [
    {
      type: 'drag',
      listener: this.handlePointerMove.bind(this),  // → 处理移动
    },
    {
      type: 'dragover',
      listener: this.handleDragOver.bind(this),
    },
    {
      type: 'dragend',
      listener: this.handlePointerUp.bind(this),  // → 处理结束
    },
  ]);
};

// 处理 dragover
private handleDragOver(event: DragEvent) {
  event.preventDefault();

  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'move';
  }
}
```

---

## DragActions 层 - 事件转换

### 文件位置

- **DragActions**: `packages/abstract/src/core/manager/actions.ts`

### DragActions.start() - 开始拖拽操作

```typescript
// 🔗 packages/abstract/src/core/manager/actions.ts:53
start(args: {
  event?: Event;
  source?: T | UniqueIdentifier;
  coordinates: Coordinates;
}): AbortController {
  return untracked(() => {
    const {dragOperation} = this.manager;

    // ① 设置拖拽源
    if (args.source != null) {
      this.setDragSource(args.source);
    }

    const sourceInstance = dragOperation.source;

    if (!sourceInstance) {
      throw new Error('Cannot start a drag operation without a drag source');
    }

    if (!dragOperation.status.idle) {
      throw new Error(
        'Cannot start a drag operation while another is active'
      );
    }

    // ② 创建 AbortController
    const controller = new AbortController();

    const {event: nativeEvent, coordinates} = args;

    // ③ 批量设置状态
    batch(() => {
      dragOperation.status.set(StatusValue.InitializationPending);
      dragOperation.shape = null;
      dragOperation.canceled = false;
      dragOperation.activatorEvent = nativeEvent ?? null;
      dragOperation.position.reset(coordinates);
    });

    // ④ 分发 beforedragstart 事件 (可取消)
    const beforeStartEvent = defaultPreventable({
      operation: dragOperation.snapshot(),
    });

    this.manager.monitor.dispatch('beforedragstart', beforeStartEvent);

    // ⑤ 检查是否被取消
    if (beforeStartEvent.defaultPrevented) {
      dragOperation.reset();
      controller.abort();
      return controller;
    }

    // ⑥ 设置状态为 Initializing
    dragOperation.status.set(StatusValue.Initializing);
    dragOperation.controller = controller;

    // ⑦ 等待 renderer 完成，然后分发 dragstart
    this.manager.renderer.rendering.then(() => {
      if (controller.signal.aborted) return;

      const {status} = dragOperation;
      if (status.current !== StatusValue.Initializing) return;

      batch(() => {
        dragOperation.status.set(StatusValue.Dragging);

        // → 分发 dragstart 事件
        this.manager.monitor.dispatch('dragstart', {
          nativeEvent,
          operation: dragOperation.snapshot(),
          cancelable: false,
        });
      });
    });

    return controller;
  });
}
```

### DragActions.move() - 移动拖拽元素

```typescript
// 🔗 packages/abstract/src/core/manager/actions.ts:160
move(args: {
  by?: Coordinates;
  to?: Coordinates;
  event?: Event;
  cancelable?: boolean;
  propagate?: boolean;
}): void {
  return untracked(() => {
    const {dragOperation} = this.manager;
    const {status, controller} = dragOperation;

    // ① 检查拖拽状态
    if (!status.dragging || !controller || controller.signal.aborted) {
      return;
    }

    // ② 创建 dragmove 事件对象
    const event = defaultPreventable(
      {
        nativeEvent: args.event,
        operation: dragOperation.snapshot(),
        by: args.by,
        to: args.to,
      },
      args.cancelable ?? true
    );

    // ③ 分发 dragmove 事件
    if (args.propagate ?? true) {
      this.manager.monitor.dispatch('dragmove', event);  // → 到 Monitor
    }

    // ④ 在 microtask 中更新位置
    // 这会触发 CollisionObserver 响应式计算
    queueMicrotask(() => {
      if (event.defaultPrevented) {
        return;  // 事件被阻止，跳过位置更新
      }

      const coordinates = args.to ?? {
        x: dragOperation.position.current.x + (args.by?.x ?? 0),
        y: dragOperation.position.current.y + (args.by?.y ?? 0),
      };

      dragOperation.position.current = coordinates;  // ← 触发碰撞检测
    });
  });
}
```

### DragActions.setDropTarget() - 设置 Drop 目标

```typescript
// 🔗 packages/abstract/src/core/manager/actions.ts:126
setDropTarget(
  identifier: UniqueIdentifier | null | undefined
): Promise<boolean> {
  return untracked(() => {
    const {dragOperation} = this.manager;
    const id = identifier ?? null;

    // ① 检查 target 是否改变
    if (dragOperation.targetIdentifier === id) {
      return Promise.resolve(false);
    }

    // ② 更新 target 标识符
    dragOperation.targetIdentifier = id;

    // ③ 创建 dragover 事件对象
    const event = defaultPreventable({
      operation: dragOperation.snapshot(),
    });

    // ④ 只有在拖拽中才分发事件
    if (dragOperation.status.dragging) {
      this.manager.monitor.dispatch('dragover', event);  // → 到 Monitor
    }

    // ⑤ 返回 Promise，等待 renderer 完成
    return this.manager.renderer.rendering.then(() => event.defaultPrevented);
  });
}
```

### DragActions.stop() - 停止拖拽

```typescript
// 🔗 packages/abstract/src/core/manager/actions.ts:223
stop(
  args: {
    event?: Event;
    canceled?: boolean;
  } = {}
): void {
  return untracked(() => {
    const {dragOperation} = this.manager;
    const {controller} = dragOperation;

    if (!controller || dragOperation.status.idle) {
      return;
    }

    const {event: nativeEvent} = args;
    const canceled = args.canceled ?? false;

    const suspendedCallbacks: Array<
      () => void | Promise<void>
    > = [];

    const dragEndEvent = {
      operation: dragOperation.snapshot(),
      nativeEvent,
      canceled,
      suspend: () => {
        const token = {};
        suspendedCallbacks.push(() => {});

        return {
          resume: () => {},
          abort: () => {},
        };
      },
    };

    // ① 分发 dragend 事件
    this.manager.monitor.dispatch('dragend', dragEndEvent);

    // ② 重置操作状态
    dragOperation.reset();
    controller.abort();
  });
}
```

---

## 碰撞检测层

### 文件位置

- **CollisionObserver**: `packages/abstract/src/core/collision/observer.ts`
- **CollisionNotifier**: `packages/abstract/src/core/collision/notifier.ts`

### CollisionObserver.computeCollisions()

```typescript
// 🔗 packages/abstract/src/core/collision/observer.ts:87
public computeCollisions(
  entries?: Droppable[],
  collisionDetector?: CollisionDetector
) {
  const {registry, dragOperation} = this.manager;
  const {source, shape, status} = dragOperation;

  // ① 检查是否处于初始化状态
  if (!status.initialized || !shape) {
    return DEFAULT_VALUE;
  }

  const collisions: Collision[] = [];
  const potentialTargets = [];

  // ② 遍历所有 droppable 元素
  for (const entry of entries ?? registry.droppables) {
    // 检查是否被禁用
    if (entry.disabled) {
      continue;
    }

    // 检查 source 是否可被 droppable 接受
    if (source && !entry.accepts(source)) {
      continue;
    }

    // 获取碰撞检测器
    const detectCollision = collisionDetector ?? entry.collisionDetector;

    if (!detectCollision) {
      continue;
    }

    potentialTargets.push(entry);

    // ③ 使用碰撞检测器计算碰撞
    void entry.shape;  // 访问 shape 以追踪依赖

    const collision = untracked(() =>
      detectCollision({
        droppable: entry,
        dragOperation,
      })
    );

    if (collision) {
      if (entry.collisionPriority != null) {
        collision.priority = entry.collisionPriority;
      }

      collisions.push(collision);
    }
  }

  if (potentialTargets.length === 0) {
    return DEFAULT_VALUE;
  }

  // ④ 排序碰撞 (按优先级)
  return sortCollisions(collisions);
}
```

### CollisionNotifier - 响应碰撞变化

```typescript
// 🔗 packages/abstract/src/core/collision/notifier.ts:5
constructor(manager: DragDropManager<any, any>) {
  super(manager);

  const isEqual = (a: Collision[], b: Collision[]) =>
    a.map(({id}) => id).join('') === b.map(({id}) => id).join('');

  let previousCollisions: Collision[] = [];

  this.destroy = effects(
    // Effect 1: 监听初始化
    () => {
      const {dragOperation, collisionObserver} = manager;

      if (dragOperation.status.initializing) {
        previousCollisions = [];
        collisionObserver.enable();
      }
    },
    // Effect 2: 监听碰撞变化
    () => {
      const {collisionObserver, monitor} = manager;
      const {collisions} = collisionObserver;  // ← 响应式依赖

      if (collisionObserver.isDisabled()) {
        return;
      }

      if (Entity.pendingIdChanges) {
        return;
      }

      // ① 分发 collision 事件
      const event = defaultPreventable({
        collisions,
      });

      monitor.dispatch('collision', event);

      if (event.defaultPrevented) {
        return;
      }

      // ② 比较新旧碰撞
      if (isEqual(collisions, previousCollisions)) {
        return;  // 没变化，跳过后续处理
      } else {
        previousCollisions = collisions;
      }

      // ③ 提取最高优先级碰撞
      const [firstCollision] = collisions;

      untracked(() => {
        // ④ 检查是否与当前 target 不同
        if (firstCollision?.id !== manager.dragOperation.target?.id) {
          // ⑤ 禁用碰撞观察器 (防止重入)
          collisionObserver.disable();

          // ⑥ 调用 setDropTarget()，分发 dragover 事件
          // → 转到 DragActions.setDropTarget()
          manager.actions.setDropTarget(firstCollision?.id).then(() => {
            collisionObserver.enable();
          });
        }
      });
    }
  );
}
```

---

## Monitor 层 - 事件分发

### 文件位置

- **DragDropMonitor**: `packages/abstract/src/core/manager/events.ts`

### Monitor.addEventListener()

```typescript
// 🔗 packages/abstract/src/core/manager/events.ts:36
public addEventListener<U extends keyof T>(name: U, handler: T[U]) {
  const {registry} = this;

  // ① 获取该事件类型的所有监听器
  const listeners = new Set(registry.get(name));

  // ② 添加新监听器
  listeners.add(handler);
  registry.set(name, listeners);

  // ③ 返回移除函数
  return () => this.removeEventListener(name, handler);
}
```

### Monitor.dispatch()

```typescript
// 🔗 packages/abstract/src/core/manager/events.ts:59
protected dispatch<U extends keyof T>(name: U, ...args: any[]) {
  const {registry} = this;
  const listeners = registry.get(name);

  if (!listeners) {
    return;
  }

  // ① 同步调用所有监听器
  for (const listener of listeners) {
    listener(...args);  // → 转到各个 Plugin/Handler
  }
}
```

### 事件类型定义

```typescript
// 🔗 packages/abstract/src/core/manager/events.ts:79
export type DragDropEventMap<
  T extends Draggable,
  U extends Droppable,
  V extends DragDropManager<T, U>,
> = {
  collision: Preventable<{
    collisions: Collisions;
  }>;

  beforedragstart: Preventable<{
    operation: DragOperationSnapshot<T, U>;
    nativeEvent?: Event;
  }>;

  dragstart: {
    cancelable: false;
    operation: DragOperationSnapshot<T, U>;
    nativeEvent?: Event;
  };

  dragmove: Preventable<{
    operation: DragOperationSnapshot<T, U>;
    to?: Coordinates;
    by?: Coordinates;
    nativeEvent?: Event;
  }>;

  dragover: Preventable<{
    operation: DragOperationSnapshot<T, U>;
  }>;

  dragend: {
    operation: DragOperationSnapshot<T, U>;
    nativeEvent?: Event;
    canceled: boolean;
    suspend(): {resume(): void; abort(): void};
  };
};
```

---

## Plugin 层 - 业务处理

### 文件位置

- **OptimisticSortingPlugin**: `packages/dom/src/sortable/plugins/OptimisticSortingPlugin.ts`
- **DragDropProvider**: `packages/react/src/core/context/DragDropProvider.tsx`

### OptimisticSortingPlugin - 监听 dragover

```typescript
// 🔗 packages/dom/src/sortable/plugins/OptimisticSortingPlugin.ts:45
const unsubscribe = [
  manager.monitor.addEventListener('dragover', (event, manager) => {
    // ① 检查是否被禁用
    if (this.disabled) {
      return;
    }

    const {dragOperation} = manager;
    const {source, target} = dragOperation;

    // ② 检查源和目标是否都是 sortable
    if (!isSortable(source) || !isSortable(target)) {
      return;
    }

    // ③ 检查源和目标是否在同一个 sortable
    if (source.sortable === target.sortable) {
      return;
    }

    // ④ 获取 sortable 实例
    const instances = getSortableInstances();
    const sameGroup = source.sortable.group === target.sortable.group;
    const sourceInstances = instances.get(source.sortable.group);
    const targetInstances = sameGroup
      ? sourceInstances
      : instances.get(target.sortable.group);

    if (!sourceInstances || !targetInstances) return;

    // ⑤ 使用 queueMicrotask 异步处理
    queueMicrotask(() => {
      if (event.defaultPrevented) return;

      // ⑥ 等待 renderer 完成渲染
      // → 这确保 DOM 更新不会被 React 覆盖
      manager.renderer.rendering.then(() => {
        // ⑦ 重新获取 sortable 实例
        const newInstances = getSortableInstances();

        // ⑧ 验证索引和组没有改变
        for (const [group, sortableInstances] of instances.entries()) {
          const entries = Array.from(sortableInstances).entries();

          for (const [index, sortable] of entries) {
            if (
              sortable.index !== index ||
              sortable.group !== group ||
              !newInstances.get(group)?.has(sortable)
            ) {
              // 索引或组已改变，中止优化更新
              return;
            }
          }
        }

        // ⑨ 获取 DOM 元素
        const sourceElement = source.sortable.element;
        const targetElement = target.sortable.element;

        if (!targetElement || !sourceElement) {
          return;
        }

        if (!sameGroup && target.id === source.sortable.group) {
          return;
        }

        // ⑩ 获取排序后的 sortable 列表
        const orderedSourceSortables = sort(sourceInstances);
        const orderedTargetSortables = sameGroup
          ? orderedSourceSortables
          : sort(targetInstances);

        // ⑪ 计算新的排序状态
        const sourceGroup = source.sortable.group ?? defaultGroup;
        const targetGroup = target.sortable.group ?? defaultGroup;
        const state = {
          [sourceGroup]: orderedSourceSortables,
          [targetGroup]: orderedTargetSortables,
        };
        const newState = move(state, event);

        if (state === newState) return; // 没有变化

        // ⑫ 找到新的索引
        const sourceIndex = newState[targetGroup].indexOf(source.sortable);
        const targetIndex = newState[targetGroup].indexOf(target.sortable);

        // ⑬ 禁用碰撞观察器 (防止重复计算)
        manager.collisionObserver.disable();

        // ⑭ 调用 reorder() 重排 DOM 元素
        reorder(sourceElement, sourceIndex, targetElement, targetIndex);

        // ⑮ 使用 batch() 批量更新 sortable 状态
        batch(() => {
          for (const [index, sortable] of newState[sourceGroup].entries()) {
            sortable.index = index;
          }

          if (!sameGroup) {
            for (const [index, sortable] of newState[targetGroup].entries()) {
              sortable.group = target.sortable.group;
              sortable.index = index;
            }
          }
        });

        // ⑯ 重新启用碰撞观察器
        manager.actions
          .setDropTarget(source.id)
          .then(() => manager.collisionObserver.enable());
      });
    });
  }),
  // ... 其他事件监听器
];
```

### React DragDropProvider - 监听事件

```typescript
// 🔗 packages/react/src/core/context/DragDropProvider.tsx:100
useEffect(() => {
  if (!rendererRef.current) throw new Error('Renderer not found');

  const {renderer, trackRendering} = rendererRef.current;
  const {monitor} = manager;

  manager.renderer = renderer;

  // ① 监听多个事件
  const listeners = [
    // dragover 事件
    monitor.addEventListener('dragover', (event) => {
      const callback = handleDragOver.current;

      if (callback) {
        // 使用 trackRendering 通知系统有 UI 更新
        trackRendering(() => callback(event, manager));
      }
    }),

    // dragmove 事件
    monitor.addEventListener('dragmove', (event) => {
      const callback = handleDragMove.current;

      if (callback) {
        trackRendering(() => callback(event, manager));
      }
    }),

    // dragstart 事件
    monitor.addEventListener('dragstart', (event) =>
      handleDragStart.current?.(event, manager)
    ),

    // dragend 事件
    monitor.addEventListener('dragend', (event) => {
      const callback = handleDragEnd.current;

      if (callback) {
        trackRendering(() => callback(event, manager));
      }
    }),

    // collision 事件
    monitor.addEventListener('collision', (event) =>
      handleCollision.current?.(event, manager)
    ),
  ];

  // ② 清理函数
  return () => listeners.forEach((dispose) => dispose());
}, [manager]);
```

---

## 数据结构快速参考

### Preventable<T>

```typescript
interface Preventable<T> extends T {
  cancelable: boolean;
  defaultPrevented: boolean;
  preventDefault(): void;
}

// 使用方式
event.preventDefault(); // 设置 defaultPrevented = true
if (event.defaultPrevented) {
  // 跳过后续处理
  return;
}
```

### DragOperationSnapshot<T, U>

```typescript
interface DragOperationSnapshot<T extends Draggable, U extends Droppable> {
  source: T | null; // 被拖拽的元素
  target: U | null; // 当前 drop 目标
  sourceElement: Element | undefined;
  targetElement: Element | undefined;
  position: {x: number; y: number}; // 当前坐标
  shape: Shape | null; // 形状信息
  // ... 其他信息
}
```

### Collision

```typescript
interface Collision {
  id: UniqueIdentifier; // droppable 的 ID
  priority: number; // 优先级 (排序用)
  // ... 其他信息
}
```

---

## 辅助函数速查

### defaultPreventable()

```typescript
// 创建可防止的事件对象
const event = defaultPreventable(
  {
    operation: dragOperation.snapshot(),
    to: coordinates,
  },
  (cancelable = true) // 是否可以被 preventDefault
);

// 等价于
const event = {
  operation: dragOperation.snapshot(),
  to: coordinates,
  cancelable: true,
  defaultPrevented: false,
  preventDefault: function () {
    this.defaultPrevented = true;
  },
};
```

### batch()

```typescript
// 批量更新状态，减少响应式重新计算
batch(() => {
  sortable1.index = 0;
  sortable2.index = 1;
  sortable3.index = 2;
});
// 只触发一次响应式更新，而不是三次
```

### scheduler.schedule()

```typescript
// 合并多个更新请求
scheduler.schedule(handleMove);
scheduler.schedule(handleMove); // 可能被合并
// 只执行一次 handleMove()
```

### queueMicrotask()

```typescript
// 在 macrotask 之后、浏览器绘制之前执行
queueMicrotask(() => {
  // 执行微任务
  // 在 Promise.then() 同一个 microtask 队列
});
```

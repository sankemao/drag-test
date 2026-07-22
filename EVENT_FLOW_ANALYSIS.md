# dnd-kit 事件流追踪 - 完整分析

## 目录

1. [完整事件流程图](#完整事件流程图)
2. [详细流程说明](#详细流程说明)
3. [关键代码片段](#关键代码片段)
4. [dragover 事件完整流程](#dragover-事件完整流程)
5. [dragmove 事件完整流程](#dragmove-事件完整流程)

---

## 完整事件流程图

### 宏观视图

```mermaid
graph TD
    A["原生 DOM 事件<br/>(pointerdown/pointermove/dragstart)"]
    B["Sensor<br/>(PointerSensor/DragSensor)"]
    C["DragActions<br/>(start/move/stop)"]
    D["DragOperation 状态更新"]
    E["CollisionObserver<br/>(计算碰撞)"]
    F["CollisionNotifier<br/>(检测碰撞变化)"]
    G["DragDropMonitor<br/>(事件总线)"]
    H["Plugins/EventHandlers<br/>(OptimisticSortingPlugin)"]
    I["DOM 更新<br/>(重排、样式)"]

    A --> B
    B -->|actions.start(coords)| C
    B -->|actions.move(to/by)| C
    C --> D
    D --> E
    E --> F
    F -->|dragover 事件<br/>触发| G
    C -->|dragmove 事件| G
    G --> H
    H --> I

    style A fill:#e1f5ff
    style B fill:#fff3e0
    style C fill:#f3e5f5
    style D fill:#f3e5f5
    style E fill:#e8f5e9
    style F fill:#e8f5e9
    style G fill:#fce4ec
    style H fill:#fff9c4
    style I fill:#ffccbc
```

### 微观视图 - Pointer 事件链

```
┌─────────────────────────────────────────────────────────────┐
│ 1. 用户按下指针 (pointerdown)                                  │
└─────────────────┬───────────────────────────────────────────┘
                  │
                  ↓
┌─────────────────────────────────────────────────────────────┐
│ 2. PointerSensor.handlePointerDown()                         │
│    - 检查激活约束 (delay, distance, tolerance)              │
│    - 使用 ActivationController 判断是否满足激活条件       │
└─────────────────┬───────────────────────────────────────────┘
                  │
                  ├──→ 如果激活→ handleStart()
                  │    - 调用 actions.start({coordinates})
                  │    - 分发 'beforedragstart' 事件
                  │    - 分发 'dragstart' 事件
                  │
                  └──→ 如果未激活→ 绑定 pointermove 监听
                       (等待更多事件)
                  │
                  ↓
┌─────────────────────────────────────────────────────────────┐
│ 3. 用户移动指针 (pointermove)                                 │
└─────────────────┬───────────────────────────────────────────┘
                  │
                  ↓
┌─────────────────────────────────────────────────────────────┐
│ 4. PointerSensor.handlePointerMove()                         │
│    - 转换坐标 (考虑 frame 变换)                              │
│    - 将最新坐标存到 latest.coordinates                      │
│    - scheduler.schedule(handleMove)                          │
└─────────────────┬───────────────────────────────────────────┘
                  │
                  ↓
┌─────────────────────────────────────────────────────────────┐
│ 5. scheduler 执行 handleMove()                               │
│    - 调用 actions.move({to: coordinates})                   │
└─────────────────┬───────────────────────────────────────────┘
                  │
                  ↓
┌─────────────────────────────────────────────────────────────┐
│ 6. DragActions.move()                                        │
│    - 创建 dragmove 事件对象                                 │
│    - 分发 'dragmove' 事件到 monitor                         │
│    - queueMicrotask 更新 dragOperation.position             │
└─────────────────┬───────────────────────────────────────────┘
                  │
                  ├─→ CollisionObserver 计算碰撞 (响应式)
                  │    (当 dragOperation.position 改变时)
                  │
                  └─→ CollisionNotifier 检测碰撞变化
                       - 比较新旧碰撞列表
                       - 如果最高优先级碰撞变化
                       - 调用 actions.setDropTarget()
                  │
                  ↓
┌─────────────────────────────────────────────────────────────┐
│ 7. DragActions.setDropTarget()                               │
│    - 创建 dragover 事件对象                                 │
│    - 分发 'dragover' 事件到 monitor                         │
│    - 返回 Promise (await renderer.rendering)                │
└─────────────────┬───────────────────────────────────────────┘
                  │
                  ↓
┌─────────────────────────────────────────────────────────────┐
│ 8. DragDropMonitor.dispatch('dragover', event)              │
│    - 遍历所有注册的 dragover 监听器                         │
│    - 依次调用每个监听器 listener(event, manager)            │
└─────────────────┬───────────────────────────────────────────┘
                  │
                  ├─→ OptimisticSortingPlugin 监听 dragover
                  │    - queueMicrotask {
                  │      - 等待 renderer.rendering Promise
                  │      - 计算新的排序状态
                  │      - 调用 reorder() 重排 DOM 元素
                  │      - 使用 batch() 更新 sortable.index
                  │    }
                  │
                  └─→ React DragDropProvider 监听 dragover
                       - trackRendering(() =>
                         handleDragOver(event, manager)
                       )
                  │
                  ↓
┌─────────────────────────────────────────────────────────────┐
│ 9. 用户释放指针 (pointerup)                                   │
└─────────────────┬───────────────────────────────────────────┘
                  │
                  ↓
┌─────────────────────────────────────────────────────────────┐
│ 10. PointerSensor.handlePointerUp()                          │
│     - 调用 actions.stop({canceled: false})                  │
└─────────────────┬───────────────────────────────────────────┘
                  │
                  ↓
┌─────────────────────────────────────────────────────────────┐
│ 11. DragActions.stop()                                       │
│     - 分发 'dragend' 事件                                   │
│     - dragOperation.reset()                                  │
└─────────────────────────────────────────────────────────────┘
```

---

## 详细流程说明

### 阶段 1: Sensor 层 - 捕获原生事件

#### PointerSensor 的工作流程

**文件**: `packages/dom/src/core/sensors/pointer/PointerSensor.ts`

1. **绑定阶段** (`bind()` 方法)

   - 为每个可拖拽元素的 `pointerdown` 事件添加监听
   - 监听的目标：`source.handle ?? source.element`

2. **激活阶段** (`handlePointerDown()` 方法)

   - 检查是否满足激活约束 (delay, distance, tolerance)
   - 若满足：调用 `handleStart()`
   - 若不满足：使用 `ActivationController` 等待更多事件

3. **移动阶段** (`handlePointerMove()` 方法)
   - 获取指针坐标
   - 应用 frame 变换
   - 调用 `scheduler.schedule(handleMove)` (批量更新)

#### DragSensor 的工作流程

**文件**: `packages/dom/src/core/sensors/drag/DragSensor.ts`

- 监听原生 HTML Drag and Drop API 事件
- `dragstart` → `actions.setDragSource(source.id)`
- `drag` → `actions.move({to: {x, y}})`
- `dragend` → `actions.stop()`

### 阶段 2: DragActions 层 - 事件转换和分发

#### 关键方法：`start()`

```typescript
// 当激活约束满足时调用
actions.start({
  coordinates: initialCoordinates,
  event: nativeEvent,
  source: draggable,
});
```

**执行步骤**:

1. 设置 dragOperation 状态为 `InitializationPending`
2. 分发 `'beforedragstart'` 事件 (可取消)
3. 设置状态为 `Initializing`
4. 在 renderer 渲染完成后：
   - 设置状态为 `Dragging`
   - 分发 `'dragstart'` 事件

#### 关键方法：`move()`

```typescript
actions.move({
  to: coordinates, // 绝对坐标
  event: nativeEvent, // 原生事件
  cancelable: true, // 可取消
  propagate: true, // 是否分发 dragmove
});
```

**执行步骤**:

1. 创建 dragmove 事件对象
2. 分发 `'dragmove'` 事件
3. 使用 `queueMicrotask` 更新 `dragOperation.position.current`
   - 这会触发 CollisionObserver 的响应式计算

#### 关键方法：`setDropTarget()`

```typescript
setDropTarget(
  identifier: UniqueIdentifier | null | undefined
): Promise<boolean>
```

**执行步骤**:

1. 检查 drop target 是否改变
2. 更新 `dragOperation.targetIdentifier`
3. 创建 dragover 事件对象
4. 分发 `'dragover'` 事件
5. 返回 Promise (等待 renderer.rendering 完成)

### 阶段 3: 碰撞检测层

#### CollisionObserver 的工作机制

**文件**: `packages/abstract/src/core/collision/observer.ts`

```typescript
// 响应式追踪：当 dragOperation.position 改变时触发
computeCollisions(
  entries?: Droppable[],
  collisionDetector?: CollisionDetector
): Collision[]
```

**流程**:

1. 遍历所有 droppable 元素
2. 检查 source 是否可以接受到该 droppable
3. 使用 droppable 的 collisionDetector 计算碰撞
4. 返回排序后的碰撞列表

#### CollisionNotifier 的工作机制

**文件**: `packages/abstract/src/core/collision/notifier.ts`

```typescript
// 监听碰撞列表变化
effects(() => {
  const {collisions} = collisionObserver;

  // 分发 'collision' 事件
  monitor.dispatch('collision', event);

  // 提取最高优先级的碰撞
  const [firstCollision] = collisions;

  // 如果与当前 target 不同，更新 target
  if (firstCollision?.id !== dragOperation.target?.id) {
    actions
      .setDropTarget(firstCollision?.id)
      .then(() => collisionObserver.enable());
  }
});
```

**关键特性**:

- `collisionObserver.disable()`：暂停碰撞检测
- `collisionObserver.enable()`：恢复碰撞检测
- 这用于在 `setDropTarget()` 执行期间防止重入

### 阶段 4: 事件监听和分发层

#### DragDropMonitor 的事件系统

**文件**: `packages/abstract/src/core/manager/events.ts`

```typescript
class Monitor<T extends Events> {
  // 事件监听器注册表
  private registry = new Map<keyof T, Set<T[keyof T]>>();

  // 添加监听器
  addEventListener<U extends keyof T>(name: U, handler: T[U]) {
    const listeners = new Set(registry.get(name));
    listeners.add(handler);
    registry.set(name, listeners);

    // 返回移除函数
    return () => this.removeEventListener(name, handler);
  }

  // 分发事件
  protected dispatch<U extends keyof T>(name: U, ...args: any[]) {
    const listeners = registry.get(name);

    if (!listeners) return;

    for (const listener of listeners) {
      listener(...args); // 同步调用所有监听器
    }
  }
}
```

#### 事件类型定义

```typescript
export type DragDropEventMap<T, U, V> = {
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
  collision: Preventable<{
    collisions: Collisions;
  }>;
};
```

### 阶段 5: 插件层 - 业务逻辑处理

#### OptimisticSortingPlugin 处理 dragover

**文件**: `packages/dom/src/sortable/plugins/OptimisticSortingPlugin.ts`

```typescript
manager.monitor.addEventListener('dragover', (event, manager) => {
  // 1. 获取所有 sortable 实例
  const instances = getSortableInstances();

  // 2. 使用 queueMicrotask 异步处理
  queueMicrotask(() => {
    if (event.defaultPrevented) return;

    // 3. 等待 renderer 完成渲染
    manager.renderer.rendering.then(() => {
      // 4. 计算新的排序状态
      const newState = move(state, event);

      if (state === newState) return;

      // 5. 禁用碰撞观察器 (防止重入)
      manager.collisionObserver.disable();

      // 6. 调用 reorder() 重排 DOM 元素
      reorder(sourceElement, sourceIndex, targetElement, targetIndex);

      // 7. 使用 batch() 批量更新 sortable 索引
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

      // 8. 重新启用碰撞观察器
      manager.actions
        .setDropTarget(source.id)
        .then(() => manager.collisionObserver.enable());
    });
  });
});
```

#### React DragDropProvider 处理事件

**文件**: `packages/react/src/core/context/DragDropProvider.tsx`

```typescript
const listeners = [
  monitor.addEventListener('dragover', (event) => {
    const callback = handleDragOver.current;

    if (callback) {
      // 在 trackRendering 中执行 (告诉系统有 UI 更新)
      trackRendering(() => callback(event, manager));
    }
  }),
  monitor.addEventListener('dragmove', (event) => {
    const callback = handleDragMove.current;

    if (callback) {
      trackRendering(() => callback(event, manager));
    }
  }),
];
```

---

## 关键代码片段

### 1. PointerSensor - handlePointerMove

```typescript
protected handlePointerMove(event: PointerEvent, source: Draggable) {
  // 如果还未激活，继续检查激活条件
  if (this.controller?.activated === false) {
    this.controller?.onEvent(event);
    return;
  }

  // 如果已经在拖拽中
  if (this.manager.dragOperation.status.dragging) {
    // 1. 获取指针坐标
    const coordinates = getEventCoordinates(event);

    // 2. 获取 frame 变换 (处理 iframe 情况)
    const offset = getFrameTransform(source.element);

    // 3. 应用变换
    coordinates.x = coordinates.x * offset.scaleX + offset.x;
    coordinates.y = coordinates.y * offset.scaleY + offset.y;

    // 4. 阻止默认行为
    event.preventDefault();
    event.stopPropagation();

    // 5. 存储最新坐标
    this.latest.event = event;
    this.latest.coordinates = coordinates;

    // 6. 使用 scheduler 批量处理更新
    scheduler.schedule(this.handleMove);
  }
}

protected handleMove = () => {
  const {event, coordinates: to} = this.latest;

  if (!event || !to) {
    return;
  }

  // 调用 DragActions.move()
  this.manager.actions.move({event, to});
};
```

### 2. DragActions.move() - 分发 dragmove 和更新位置

```typescript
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

    if (!status.dragging || !controller || controller.signal.aborted) {
      return;
    }

    // 1. 创建事件对象 (带 preventable 功能)
    const event = defaultPreventable(
      {
        nativeEvent: args.event,
        operation: dragOperation.snapshot(),
        by: args.by,
        to: args.to,
      },
      args.cancelable ?? true
    );

    // 2. 分发 dragmove 事件
    if (args.propagate ?? true) {
      this.manager.monitor.dispatch('dragmove', event);
    }

    // 3. 在 microtask 中更新位置
    // 这会触发 CollisionObserver 的响应式计算
    queueMicrotask(() => {
      if (event.defaultPrevented) {
        return;
      }

      const coordinates = args.to ?? {
        x: dragOperation.position.current.x + (args.by?.x ?? 0),
        y: dragOperation.position.current.y + (args.by?.y ?? 0),
      };

      dragOperation.position.current = coordinates;  // ← 触发碰撞计算
    });
  });
}
```

### 3. DragActions.setDropTarget() - 分发 dragover

```typescript
setDropTarget(
  identifier: UniqueIdentifier | null | undefined
): Promise<boolean> {
  return untracked(() => {
    const {dragOperation} = this.manager;
    const id = identifier ?? null;

    // 如果 target 没变，直接返回
    if (dragOperation.targetIdentifier === id) {
      return Promise.resolve(false);
    }

    // 更新 target 标识符
    dragOperation.targetIdentifier = id;

    // 创建 dragover 事件对象
    const event = defaultPreventable({
      operation: dragOperation.snapshot(),
    });

    // 只有在拖拽中才分发事件
    if (dragOperation.status.dragging) {
      this.manager.monitor.dispatch('dragover', event);
    }

    // 返回 Promise，等待 renderer 完成
    return this.manager.renderer.rendering.then(() => event.defaultPrevented);
  });
}
```

### 4. CollisionNotifier - 检测碰撞变化

```typescript
constructor(manager: DragDropManager<any, any>) {
  super(manager);

  const isEqual = (a: Collision[], b: Collision[]) =>
    a.map(({id}) => id).join('') === b.map(({id}) => id).join('');

  let previousCollisions: Collision[] = [];

  this.destroy = effects(
    // 监听初始化阶段
    () => {
      const {dragOperation, collisionObserver} = manager;

      if (dragOperation.status.initializing) {
        previousCollisions = [];
        collisionObserver.enable();
      }
    },
    // 监听碰撞列表变化
    () => {
      const {collisionObserver, monitor} = manager;
      const {collisions} = collisionObserver;

      if (collisionObserver.isDisabled()) {
        return;
      }

      if (Entity.pendingIdChanges) {
        return;
      }

      // 1. 分发 collision 事件
      const event = defaultPreventable({
        collisions,
      });

      monitor.dispatch('collision', event);

      if (event.defaultPrevented) {
        return;
      }

      // 2. 比较新旧碰撞
      if (isEqual(collisions, previousCollisions)) {
        return;
      } else {
        previousCollisions = collisions;
      }

      // 3. 提取最高优先级碰撞
      const [firstCollision] = collisions;

      untracked(() => {
        // 4. 如果与当前 target 不同，更新 target
        if (firstCollision?.id !== manager.dragOperation.target?.id) {
          collisionObserver.disable();

          manager.actions.setDropTarget(firstCollision?.id).then(() => {
            collisionObserver.enable();
          });
        }
      });
    }
  );
}
```

### 5. DragDropMonitor.dispatch() - 同步分发事件

```typescript
protected dispatch<U extends keyof T>(name: U, ...args: any[]) {
  const {registry} = this;
  const listeners = registry.get(name);

  if (!listeners) {
    return;
  }

  // 同步调用所有监听器
  for (const listener of listeners) {
    listener(...args);
  }
}
```

---

## dragover 事件完整流程

### 触发链路

```
CollisionObserver 计算新碰撞
    ↓
CollisionNotifier 检测到碰撞变化
    ↓
actions.setDropTarget(firstCollision?.id)
    ↓
manager.monitor.dispatch('dragover', event)
    ↓
所有注册的 dragover 监听器同步执行：
    ├─→ OptimisticSortingPlugin.dragover 监听器
    │   └─→ queueMicrotask {
    │       - 等待 renderer.rendering
    │       - 计算新排序
    │       - 调用 reorder() 重排 DOM
    │       - batch() 更新 sortable.index
    │     }
    │
    ├─→ React DragDropProvider 的 dragover 监听器
    │   └─→ trackRendering(() => onDragOver(event, manager))
    │
    └─→ 其他自定义监听器...

    ↓
后续事件：dragmove 触发，回到碰撞检测
```

### 关键时序

```
t0: pointermove 事件
    ↓
t1: handlePointerMove() 存储坐标
    ↓
t2: scheduler 执行 handleMove()
    ↓
t3: actions.move({to: coordinates})
    ├─→ 分发 dragmove 事件
    └─→ queueMicrotask 更新 dragOperation.position
         ↓
t4: dragOperation.position 改变，触发 CollisionObserver 响应
    ↓
t5: CollisionNotifier 检测碰撞变化
    ├─→ 禁用 collisionObserver
    └─→ actions.setDropTarget(newTarget)
        ├─→ 分发 dragover 事件
        └─→ 返回 Promise (等待 renderer.rendering)
         ↓
t6: renderer 完成，Promise 解决
    ↓
t7: 重新启用 collisionObserver
```

### 事件对象结构

```typescript
const dragoverEvent = {
  operation: DragOperationSnapshot {
    source: Draggable | null,
    target: Droppable | null,
    position: {x, y},
    // ... 其他快照信息
  },
  cancelable: true,
  defaultPrevented: false,
  preventDefault(): void // 可以阻止后续处理
};
```

---

## dragmove 事件完整流程

### 触发链路

```
pointermove 原生事件
    ↓
PointerSensor.handlePointerMove()
    ├─→ 转换坐标
    ├─→ 存储到 latest.coordinates
    └─→ scheduler.schedule(handleMove)
        ↓
    handleMove()
        ↓
    actions.move({to: coordinates, propagate: true})
        ├─→ 创建 dragmove 事件
        ├─→ monitor.dispatch('dragmove', event)
        │
        └─→ 所有注册的 dragmove 监听器同步执行：
            ├─→ React DragDropProvider 的 dragmove 监听器
            │   └─→ trackRendering(() => onDragMove(event, manager))
            │
            └─→ 其他自定义监听器...

        ↓
        queueMicrotask 更新位置
            ↓
        dragOperation.position.current = coordinates
            ↓
        触发 CollisionObserver 响应式计算
            ↓
        计算新碰撞...
```

### dragmove 与 dragover 的区别

| 事件         | 触发频率            | 触发者            | 目的                              |
| ------------ | ------------------- | ----------------- | --------------------------------- |
| **dragmove** | 每次指针移动        | PointerSensor     | 通知位置变化、支持动画            |
| **dragover** | 当 drop target 变化 | CollisionNotifier | 通知 hover 目标变化、支持样式反馈 |

**时序关系**:

```
dragmove 更频繁发生（每帧）
  ↓
dragmove 中的位置更新触发碰撞检测
  ↓
如果碰撞列表改变 → dragover 才会被分发
```

---

## 事件流关键特性

### 1. 异步批量处理

```typescript
// Sensor 层：使用 scheduler 批量处理 pointermove
scheduler.schedule(handleMove);

// DragActions 层：使用 queueMicrotask 批量更新状态
queueMicrotask(() => {
  dragOperation.position.current = coordinates;
});

// Plugin 层：使用 queueMicrotask + renderer.rendering 等待
queueMicrotask(() => {
  manager.renderer.rendering.then(() => {
    // 安全地更新 DOM
  });
});
```

### 2. 事件可防止

```typescript
// dragmove、dragover、collision 事件可防止
event.preventDefault(); // 设置 defaultPrevented = true

// 在 move() 中检查：
queueMicrotask(() => {
  if (event.defaultPrevented) {
    return; // 跳过位置更新
  }
  dragOperation.position.current = coordinates;
});

// 在 setDropTarget() 中检查：
if (event.defaultPrevented) {
  return; // 跳过 target 变更
}
```

### 3. 碰撞观察器启用/禁用

```typescript
// 目的：防止在更新 target 期间重复触发碰撞检测
collisionObserver.disable();

// 执行 target 更新
manager.actions.setDropTarget(newTarget).then(() => {
  // 更新完成后重新启用
  collisionObserver.enable();
});
```

### 4. 响应式状态追踪

```typescript
// dragOperation.position 改变时自动触发碰撞计算
effects(() => {
  const collisions = this.computeCollisions();
  // 使用 collisions...
});

// dragOperation.status 改变时自动触发插件初始化
effects(() => {
  if (dragOperation.status.initializing) {
    // 初始化碰撞观察器
  }
});
```

---

## 完整示例：Pointer Sensor 驱动的 dragover 流程

```typescript
// 1️⃣ 用户按下指针
document.addEventListener('pointerdown', (nativeEvent) => {
  // PointerSensor.bind() 注册的监听器触发
  pointerSensor.handlePointerDown(nativeEvent, source);

  // 2️⃣ 检查激活约束
  if (meetActivationConstraints) {
    // 3️⃣ 调用 handleStart()
    manager.actions.start({
      coordinates: {x: 100, y: 200},
      event: nativeEvent,
      source: draggable
    });
    // → 分发 dragstart 事件
  }
});

// 4️⃣ 用户移动指针
document.addEventListener('pointermove', (nativeEvent) => {
  // PointerSensor.handlePointerMove() 触发
  const coordinates = {x: 150, y: 250};

  pointerSensor.latest = {event: nativeEvent, coordinates};
  scheduler.schedule(pointerSensor.handleMove);

  // 5️⃣ scheduler 执行 handleMove()
  setTimeout(() => {
    manager.actions.move({
      to: {x: 150, y: 250},
      event: nativeEvent
    });
    // → 分发 dragmove 事件

    // 6️⃣ queueMicrotask 更新位置
    queueMicrotask(() => {
      dragOperation.position.current = {x: 150, y: 250};
      // ↓ CollisionObserver 响应式计算触发
    });
  }, 0);
});

// 7️⃣ 碰撞检测响应
effects(() => {
  // dragOperation.position 改变时触发
  const collisions = collisionObserver.computeCollisions();
  collisionNotifier.#handleCollisionChange(collisions);

  // 8️⃣ CollisionNotifier 检测变化
  if (collisions[0]?.id !== dragOperation.target?.id) {
    collisionObserver.disable();

    manager.actions.setDropTarget(collisions[0]?.id);
    // → 创建并分发 dragover 事件
    // → 监听器同步执行（包括 OptimisticSortingPlugin）

    // → 返回 Promise，等待 renderer.rendering
    .then(() => {
      collisionObserver.enable();
    });
  }
});

// 9️⃣ OptimisticSortingPlugin 响应 dragover
manager.monitor.addEventListener('dragover', (dragoverEvent, manager) => {
  queueMicrotask(() => {
    manager.renderer.rendering.then(() => {
      // 计算新排序状态
      const newState = move(state, dragoverEvent);

      if (state !== newState) {
        // DOM 重排和状态更新
        reorder(sourceElement, sourceIndex, targetElement, targetIndex);

        batch(() => {
          for (const [index, sortable] of newState[group].entries()) {
            sortable.index = index;
          }
        });
      }
    });
  });
});

// 🔟 用户释放指针
document.addEventListener('pointerup', (nativeEvent) => {
  manager.actions.stop({canceled: false});
  // → 分发 dragend 事件
  // → dragOperation.reset()
});
```

---

## 总结

### 核心流程

1. **Sensor 捕获** → 原生 DOM 事件转换为 DragActions 调用
2. **Action 分发** → DragActions 分发 dragmove、dragover 等内部事件
3. **碰撞检测** → CollisionObserver 响应坐标变化，计算碰撞
4. **目标更新** → CollisionNotifier 检测碰撞变化，调用 setDropTarget()
5. **事件监听** → DragDropMonitor 分发事件到所有注册的监听器
6. **业务处理** → Plugins 和自定义处理器响应事件，更新 DOM

### 关键洞察

- **dragover 不是原生事件**，而是由 CollisionNotifier 在检测到碰撞变化时分发的
- **dragmove 事件较频繁**，dragover 事件相对较少（只在 target 变化时）
- **异步处理链**：使用 scheduler、queueMicrotask、renderer.rendering 等确保正确的执行时序
- **事件可防止**：通过 `preventDefault()` 可以阻止后续处理（如阻止位置更新、target 更新等）
- **碰撞观察器的启用/禁用**：防止在 target 更新期间重复触发碰撞检测

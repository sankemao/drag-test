# dnd-kit 事件流 - 快速参考和调试指南

## 📍 关键文件位置速查

### Sensor 层

| 文件                                                     | 功能               | 关键方法                                                          |
| -------------------------------------------------------- | ------------------ | ----------------------------------------------------------------- |
| `packages/dom/src/core/sensors/pointer/PointerSensor.ts` | 处理指针事件       | `handlePointerDown()`, `handlePointerMove()`, `handlePointerUp()` |
| `packages/dom/src/core/sensors/drag/DragSensor.ts`       | 处理 HTML Drag API | `handleDragStart()`, `handleDragOver()`                           |
| `packages/abstract/src/core/sensors/sensor.ts`           | Sensor 基类        | `bind()`                                                          |

### Action 层

| 文件                                              | 功能         | 关键方法                                                            |
| ------------------------------------------------- | ------------ | ------------------------------------------------------------------- |
| `packages/abstract/src/core/manager/actions.ts`   | 拖拽操作     | `start()`, `move()`, `stop()`, `setDropTarget()`, `setDragSource()` |
| `packages/abstract/src/core/manager/operation.ts` | 拖拽操作状态 | -                                                                   |

### 碰撞检测层

| 文件                                               | 功能         | 关键方法                               |
| -------------------------------------------------- | ------------ | -------------------------------------- |
| `packages/abstract/src/core/collision/observer.ts` | 计算碰撞     | `computeCollisions()`, `forceUpdate()` |
| `packages/abstract/src/core/collision/notifier.ts` | 检测碰撞变化 | (effects 中)                           |

### 事件系统层

| 文件                                            | 功能       | 关键方法                           |
| ----------------------------------------------- | ---------- | ---------------------------------- |
| `packages/abstract/src/core/manager/events.ts`  | 事件总线   | `addEventListener()`, `dispatch()` |
| `packages/abstract/src/core/manager/manager.ts` | 管理器主类 | -                                  |

### Plugin 层

| 文件                                                           | 功能         | 关键方法         |
| -------------------------------------------------------------- | ------------ | ---------------- |
| `packages/dom/src/sortable/plugins/OptimisticSortingPlugin.ts` | 优化排序更新 | (monitor 监听器) |
| `packages/react/src/core/context/DragDropProvider.tsx`         | React 集成   | (monitor 监听器) |

---

## 🎯 快速查找事件处理链

### 从原生事件追踪

```typescript
// 1. 找到 Sensor
// packages/dom/src/core/sensors/pointer/PointerSensor.ts:156
target.addEventListener('pointerdown', listener, {signal});

// 2. 追踪 handlePointerDown
// packages/dom/src/core/sensors/pointer/PointerSensor.ts:170
protected handlePointerDown(event: PointerEvent, source: Draggable, ...)

// 3. 如果激活，调用 handleStart
// packages/dom/src/core/sensors/pointer/PointerSensor.ts:314
protected handleStart(source: Draggable, event: PointerEvent)
  → this.manager.actions.start({coordinates})

// 4. 如果移动，调用 handlePointerMove
// packages/dom/src/core/sensors/pointer/PointerSensor.ts:266
protected handlePointerMove(event: PointerEvent, source: Draggable)
  → scheduler.schedule(this.handleMove)
  → this.manager.actions.move({event, to})

// 5. 追踪 actions.move
// packages/abstract/src/core/manager/actions.ts:180
public move(args: {...}): void
  → monitor.dispatch('dragmove', event)
  → queueMicrotask 更新 dragOperation.position

// 6. 追踪位置更新触发碰撞计算
// packages/abstract/src/core/collision/observer.ts:40
effects(() => {
  this.#collisions.value = this.computeCollisions();
})

// 7. CollisionNotifier 检测变化
// packages/abstract/src/core/collision/notifier.ts:40
effects(() => {
  actions.setDropTarget(firstCollision?.id)
  → monitor.dispatch('dragover', event)
})

// 8. Plugin 响应事件
// packages/dom/src/sortable/plugins/OptimisticSortingPlugin.ts:45
manager.monitor.addEventListener('dragover', (event, manager) => {...})
```

---

## 🔍 调试技巧

### 1. 追踪 dragover 触发时机

```typescript
// 在浏览器控制台添加断点或 console.log

// 方法 1: 打补丁 actions.setDropTarget
const originalSetDropTarget = manager.actions.setDropTarget;
manager.actions.setDropTarget = function (identifier) {
  console.log('setDropTarget called with:', identifier, {
    current: this.manager.dragOperation.targetIdentifier,
    stack: new Error().stack,
  });
  return originalSetDropTarget.call(this, identifier);
};

// 方法 2: 监听事件
manager.monitor.addEventListener('dragover', (event, manager) => {
  console.log('dragover event fired', {
    target: event.operation.target?.id,
    source: event.operation.source?.id,
    canceled: event.defaultPrevented,
  });
});

// 方法 3: 打印碰撞检测过程
manager.monitor.addEventListener('collision', (event, manager) => {
  console.log('collision detected', {
    collisions: event.collisions.map((c) => c.id),
    previousTarget: manager.dragOperation.target?.id,
  });
});
```

### 2. 追踪拖拽坐标变化

```typescript
// 监听 dragmove 事件
manager.monitor.addEventListener('dragmove', (event, manager) => {
  console.log('dragmove event', {
    to: event.to,
    by: event.by,
    position: manager.dragOperation.position.current,
  });
});

// 或者直接监听位置信号
effects(() => {
  const position = manager.dragOperation.position.current;
  console.log('position changed:', position);
});
```

### 3. 追踪事件分发流程

```typescript
// 打补丁 monitor.dispatch
const originalDispatch = manager.monitor.dispatch;
manager.monitor.dispatch = function (eventName, ...args) {
  console.log('monitor.dispatch', {
    event: eventName,
    target: args[0]?.operation?.target?.id,
    defaultPrevented: args[0]?.defaultPrevented,
  });
  return originalDispatch.call(this, eventName, ...args);
};
```

### 4. 追踪 Sensor 的激活和移动

```typescript
// PointerSensor 的调试
const pointerSensor = manager.sensors.find((s) => s instanceof PointerSensor);

// 追踪 handlePointerMove 调用
const handlePointerMoveOrig = pointerSensor.handlePointerMove;
pointerSensor.handlePointerMove = function (event, source) {
  console.log('handlePointerMove', {
    pointerId: event.pointerId,
    clientX: event.clientX,
    clientY: event.clientY,
    dragging: this.manager.dragOperation.status.dragging,
  });
  return handlePointerMoveOrig.call(this, event, source);
};
```

### 5. 追踪碰撞观察器状态

```typescript
// 打补丁 disable/enable
const observer = manager.collisionObserver;
const disableOrig = observer.disable;
const enableOrig = observer.enable;

observer.disable = function () {
  console.log('❌ collisionObserver.disable()');
  return disableOrig.call(this);
};

observer.enable = function () {
  console.log('✅ collisionObserver.enable()');
  return enableOrig.call(this);
};
```

---

## 📊 事件流时序图

### Pointer Sensor 场景

```
时间轴
│
├─ T0: pointerdown
│  └─ PointerSensor.handlePointerDown()
│     └─ ActivationController 等待
│
├─ T1: pointermove (Δx=0, Δy=5)
│  └─ PointerSensor.handlePointerMove()
│     └─ latest.coordinates = {x: 100, y: 205}
│     └─ scheduler.schedule(handleMove)
│
├─ T2: pointermove (Δx=0, Δy=10)
│  └─ PointerSensor.handlePointerMove()
│     └─ latest.coordinates = {x: 100, y: 215}  ← 覆盖之前的值
│     └─ scheduler.schedule(handleMove)  ← 可能被合并
│
├─ T3: scheduler 执行 handleMove() (批处理多个 move)
│  └─ actions.move({to: {x: 100, y: 215}})
│     ├─ 分发 dragmove 事件
│     │
│     └─ queueMicrotask
│        └─ dragOperation.position.current = {x: 100, y: 215}
│
├─ T4: CollisionObserver effects 响应
│  └─ computeCollisions() → [collision1, collision2]
│
├─ T5: CollisionNotifier effects 响应
│  ├─ 比较碰撞列表
│  ├─ 如果变化，collisionObserver.disable()
│  │
│  └─ actions.setDropTarget(collision1.id)
│     ├─ 分发 dragover 事件
│     │
│     └─ 返回 renderer.rendering.then(() => {
│        └─ collisionObserver.enable()
│        })
│
├─ T6: dragover 事件监听器同步执行
│  ├─ OptimisticSortingPlugin
│  │  └─ queueMicrotask {
│  │     renderer.rendering.then(() => {
│  │       reorder() + batch 更新
│  │     })
│  │  }
│  │
│  └─ React DragDropProvider
│     └─ trackRendering(() => onDragOver())
│
├─ T7: 回到 T1，继续 pointermove 事件处理
│
└─ T_END: pointerup
   └─ actions.stop({canceled: false})
      └─ 分发 dragend 事件
```

---

## 🚨 常见问题诊断

### Q1: dragover 事件为什么没有触发？

**可能原因**:

1. ❌ 没有碰撞检测到 (droppable 元素不存在或不可接受)
   - 检查: `manager.collisionObserver.collisions`
2. ❌ CollisionObserver 被禁用了
   - 检查: `manager.collisionObserver.isDisabled()`
3. ❌ setDropTarget 中 event.preventDefault() 被调用
   - 检查: `dragoverEvent.defaultPrevented`
4. ❌ dragOperation.status 不是 Dragging
   - 检查: `manager.dragOperation.status.current`

**诊断代码**:

```typescript
manager.monitor.addEventListener('dragover', (event) => {
  console.log('dragover triggered');
});

// 如果没有输出，运行：
console.log('Collisions:', manager.collisionObserver.collisions);
console.log('Observer disabled?', manager.collisionObserver.isDisabled());
console.log('Status:', manager.dragOperation.status.current);
```

### Q2: dragover 事件触发太频繁或不频繁？

**太频繁**:

- 这实际上不太可能，因为 dragover 只在碰撞列表改变时触发
- 可能问题：碰撞检测器配置不当，导致碰撞列表频繁变化

**太不频繁**:

- 检查是否禁用了 CollisionObserver: `isDisabled()`
- 检查碰撞检测器是否正确返回碰撞: `computeCollisions()`

### Q3: dragmove 和 dragover 的顺序不对？

**dragmove 应该先于 dragover 发生**：

```
dragmove → 位置更新 → 碰撞检测 → dragover
```

如果顺序反了，检查：

1. Scheduler 是否正确执行
2. queueMicrotask 的时序
3. CollisionNotifier 的 effects 优先级

### Q4: OptimisticSortingPlugin 中的 reorder() 不生效？

**可能原因**:

1. ❌ `event.defaultPrevented` 被设置为 true
   - 在 dragover 事件监听器中 preventDefault() 会导致 move 中跳过位置更新
2. ❌ 没有等待 `renderer.rendering` Promise

   - 在 renderer 完成前修改 DOM 可能被覆盖

3. ❌ collisionObserver 此时被禁用
   - OptimisticSortingPlugin 中应该显式禁用再启用

**诊断代码**:

```typescript
const originalReorder = reorder;
reorder = function (...args) {
  console.log('reorder called with:', args);
  return originalReorder.call(this, ...args);
};
```

---

## 💡 性能优化建议

### 1. 减少 dragmove 事件监听器

```typescript
// ❌ 不要在每个 dragmove 中做复杂计算
manager.monitor.addEventListener('dragmove', (event) => {
  // 这会在每帧执行！
  expensiveCalculation();
});

// ✅ 使用防抖
let timeout;
manager.monitor.addEventListener('dragmove', (event) => {
  clearTimeout(timeout);
  timeout = setTimeout(() => {
    expensiveCalculation();
  }, 50);
});
```

### 2. 合理使用碰撞观察器 disable/enable

```typescript
// ✅ 在更新 target 时禁用，避免重复计算
collisionObserver.disable();
await actions.setDropTarget(newId);
collisionObserver.enable();

// ❌ 不要长时间禁用，这会导致碰撞不更新
```

### 3. 使用 batch() 批量更新状态

```typescript
// ✅ 好
batch(() => {
  sortable1.index = 0;
  sortable2.index = 1;
  sortable3.index = 2;
});

// ❌ 不好
sortable1.index = 0; // 触发响应
sortable2.index = 1; // 触发响应
sortable3.index = 2; // 触发响应
```

---

## 🔗 相关类型定义

### DragDropEventMap

```typescript
type DragDropEventMap<T, U, V> = {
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

### DragOperationSnapshot

```typescript
interface DragOperationSnapshot<T extends Draggable, U extends Droppable> {
  source: T | null; // 被拖拽的元素
  target: U | null; // 当前 hover 的目标
  position: {x: number; y: number}; // 当前坐标
  shape: Shape | null; // 被拖拽元素的形状
  // ... 其他信息
}
```

---

## 📝 总结检查清单

### 当事件流不工作时，按以下步骤检查

- [ ] 是否正确初始化了 DragDropManager？
- [ ] Sensor 是否正确注册？ (`manager.sensors`)
- [ ] Draggable 元素是否正确注册？
- [ ] Droppable 元素是否正确注册？
- [ ] collisionDetector 是否配置？
- [ ] dragover 监听器是否注册？ (`monitor.addEventListener('dragover')`)
- [ ] 是否调用了 `preventDefault()`（导致后续流程跳过）？
- [ ] CollisionObserver 是否被意外禁用了？
- [ ] 坐标是否正确转换？ (frame transform)
- [ ] 时序是否正确？ (scheduler, microtask, Promise)

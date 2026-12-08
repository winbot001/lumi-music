'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const patrol = require('../lib/pet-patrol');

const PET = { width: 260, height: 236 };
const AREA = { x: 0, y: 0, width: 1920, height: 1040 };
const SECONDARY = { x: 1920, y: 0, width: 1280, height: 1024 };

function display(area, id = 1) {
  return { id, workArea: { ...area } };
}

test('巡航节奏守住低 CPU 红线：33ms / 3~6 秒 / 28~55 秒', () => {
  assert.equal(patrol.PATROL.stepMs, 33);
  assert.equal(patrol.PATROL.fps, 30);
  assert.ok(patrol.PATROL.walkMinMs >= 3000 && patrol.PATROL.walkMaxMs <= 6000);
  assert.ok(patrol.PATROL.restMinMs >= 28000 && patrol.PATROL.restMaxMs <= 55000);
  assert.equal(patrol.PATROL.bottomMargin, 12);
  assert.equal(patrol.PATROL.undulationPx, 16);
  assert.equal(patrol.PATROL.edgePeekPx, 18);
  assert.ok(patrol.PATROL.resumeMinMs < patrol.PATROL.restMinMs);
  assert.deepEqual(Object.keys(patrol.PHASES).sort(), ['IDLE', 'PAUSED', 'PEEKING', 'RESTING', 'WALKING']);
});

test('礼让规则逐条命中，优先级从模式到深夜', () => {
  const base = { enabled: true, hour: 14 };
  assert.equal(patrol.resolveYield(base), '');
  assert.equal(patrol.resolveYield({ ...base, isSnapshot: true }), patrol.YIELD_REASONS.SNAPSHOT);
  assert.equal(patrol.resolveYield({ ...base, isPetPreview: true }), patrol.YIELD_REASONS.PREVIEW);
  assert.equal(patrol.resolveYield({ ...base, enabled: false }), patrol.YIELD_REASONS.DISABLED);
  assert.equal(patrol.resolveYield({ ...base, presenceSuppressed: true }), patrol.YIELD_REASONS.PRESENCE);
  assert.equal(patrol.resolveYield({ ...base, hidden: true }), patrol.YIELD_REASONS.HIDDEN);
  assert.equal(patrol.resolveYield({ ...base, focusing: true }), patrol.YIELD_REASONS.FOCUS);
  assert.equal(patrol.resolveYield({ ...base, pointerHold: true }), patrol.YIELD_REASONS.POINTER);
  assert.equal(patrol.resolveYield({ ...base, cursorNear: true }), patrol.YIELD_REASONS.CURSOR);
  assert.equal(patrol.resolveYield({ ...base, hour: 23 }), patrol.YIELD_REASONS.LATE_NIGHT);
  // 快照 / 预览优先于「已关闭」，方便验收日志判断真正原因。
  assert.equal(
    patrol.resolveYield({ enabled: false, isSnapshot: true, hour: 2 }),
    patrol.YIELD_REASONS.SNAPSHOT
  );
  assert.ok(patrol.yieldReasonLabel(patrol.YIELD_REASONS.LATE_NIGHT).includes('深夜'));
});

test('深夜 23:00~05:59 安静陪伴，其余时段允许巡航', () => {
  for (const hour of [23, 0, 1, 5]) assert.equal(patrol.isLateNightHour(hour), true, 'hour=' + hour);
  for (const hour of [6, 12, 18, 22]) assert.equal(patrol.isLateNightHour(hour), false, 'hour=' + hour);
  assert.equal(patrol.isLateNightHour(-1), true);
  assert.equal(patrol.isLateNightHour(24), true);
  assert.equal(patrol.isLateNightHour('not-a-number'), false);
});

test('多屏：按重叠面积选屏，完全出界时退化到最近屏幕', () => {
  const displays = [display(AREA, 1), display(SECONDARY, 2)];
  const onPrimary = patrol.displayForPoint(displays, { x: 300, y: 500 }, PET);
  assert.equal(onPrimary.id, 1);
  const onSecondary = patrol.displayForPoint(displays, { x: 2100, y: 500 }, PET);
  assert.equal(onSecondary.id, 2);
  // 窗口中心落在第二屏（重叠面积更大）。
  const straddle = patrol.displayForPoint(displays, { x: 1850, y: 500 }, PET);
  assert.equal(straddle.id, 2);
  // 两块屏幕都不覆盖时，选中心距离最近的。
  const offscreen = patrol.displayForPoint(displays, { x: 9000, y: -3000 }, PET);
  assert.equal(offscreen.id, 2);
  assert.equal(patrol.displayForPoint([], { x: 0, y: 0 }, PET), null);
});

test('坐标钳制：任何异常坐标都落回 workArea 内', () => {
  const below = patrol.clampPoint({ x: -500, y: 99999 }, AREA, PET);
  assert.equal(below.x, AREA.x);
  assert.equal(below.y, AREA.y + AREA.height - PET.height);
  const right = patrol.clampPoint({ x: 123456, y: -20 }, AREA, PET);
  assert.equal(right.x, AREA.x + AREA.width - PET.width);
  assert.equal(right.y, AREA.y);
  // 没有可用工作区时保持原值，绝不产生 NaN。
  assert.deepEqual(patrol.clampPoint({ x: 12, y: 34 }, null, PET), { x: 12, y: 34 });
});

test('底部走廊：任务栏上方 12px，起伏不超过 ±16px', () => {
  const corridor = patrol.corridorFor(AREA, PET);
  assert.equal(corridor.baseY, AREA.y + AREA.height - PET.height - 12);
  // 起伏幅度 ±16px，但永远钳制在 workArea 内（底部走廊只剩 12px 余量）。
  assert.equal(corridor.minY, corridor.baseY - 16);
  assert.ok(corridor.maxY <= corridor.baseY + 16);
  assert.ok(corridor.maxY <= AREA.y + AREA.height - PET.height);
  for (let i = 0; i <= 20; i += 1) {
    const y = patrol.corridorYAt(corridor, i / 20);
    assert.ok(y >= corridor.minY && y <= corridor.maxY, 'y=' + y);
  }
  // 高度不足的小工作区里，走廊仍然钳制在屏幕内。
  const tiny = patrol.corridorFor({ x: 0, y: 0, width: 320, height: 240 }, PET);
  assert.ok(tiny.baseY >= 0 && tiny.baseY <= 4);
});

test('停靠点：左缘 / 中间 / 右缘全部落在安全范围内', () => {
  const spots = patrol.parkingSpots(AREA, PET);
  assert.ok(spots.left.x >= AREA.x);
  assert.equal(spots.left.x, AREA.x + patrol.PATROL.edgeInsetPx);
  assert.equal(spots.right.x, AREA.x + AREA.width - PET.width - patrol.PATROL.edgeInsetPx);
  assert.equal(spots.center.x, Math.round(AREA.x + (AREA.width - PET.width) / 2));
  for (const spot of [spots.left, spots.center, spots.right]) {
    assert.ok(spot.x >= AREA.x && spot.x <= AREA.x + AREA.width - PET.width);
    assert.equal(spot.y, patrol.corridorFor(AREA, PET).baseY);
  }
  // 目标点不会选成「原地不动」。
  const target = patrol.pickTargetSpot({ area: AREA, size: PET, fromX: spots.center.x, random: () => 0.4 });
  assert.ok(Math.abs(target.x - spots.center.x) > 10);
  // 验收 hint 可以指定方向。
  assert.equal(patrol.pickTargetSpot({ area: AREA, size: PET, fromX: 0, random: () => 0.9, hint: 'right' }).side, 'right');
});

test('贴边判定：距左右缘 ≤18px 才探头', () => {
  assert.equal(patrol.edgePeekSide({ x: AREA.x + 18, y: 700 }, AREA, PET), 'left');
  assert.equal(patrol.edgePeekSide({ x: AREA.x + 19, y: 700 }, AREA, PET), '');
  const rightX = AREA.x + AREA.width - PET.width - 18;
  assert.equal(patrol.edgePeekSide({ x: rightX, y: 700 }, AREA, PET), 'right');
  assert.equal(patrol.edgePeekSide({ x: rightX - 1, y: 700 }, AREA, PET), '');
});

test('巡航轨迹：33ms 缓入缓出、固定宽高、终点命中停靠点', () => {
  const plan = patrol.buildCruisePlan({
    area: AREA,
    size: PET,
    fromX: 900,
    targetX: patrol.parkingSpots(AREA, PET).left.x,
    durationMs: 4000,
    random: () => 0.5,
  });
  assert.equal(plan.stepMs, 33);
  assert.equal(plan.durationMs, 4000);
  assert.equal(plan.width, PET.width);
  assert.equal(plan.height, PET.height);
  assert.equal(plan.direction, 'left');
  assert.equal(plan.frames.length, Math.round(4000 / 33));
  // 每一帧都是固定宽高：DPI 120% / 150% 下不会越跑越大。
  for (const frame of plan.frames) {
    assert.equal(frame.width, 260);
    assert.equal(frame.height, 236);
    assert.ok(frame.x >= AREA.x && frame.x <= AREA.x + AREA.width - PET.width);
    const corridor = patrol.corridorFor(AREA, PET);
    assert.ok(frame.y >= corridor.minY && frame.y <= corridor.maxY);
  }
  assert.ok(Math.abs(plan.frames[plan.frames.length - 1].x - plan.targetX) <= 1);
  // 缓入：第一帧位移明显小于均匀步长，收尾同理。
  const firstStep = Math.abs(plan.frames[0].x - plan.fromX);
  const uniform = Math.abs(plan.targetX - plan.fromX) / plan.frames.length;
  assert.ok(firstStep < uniform || firstStep === 0);
  // 反向滑行方向正确。
  const right = patrol.buildCruisePlan({ area: AREA, size: PET, fromX: 100, targetX: 900, durationMs: 3000 });
  assert.equal(right.direction, 'right');
  // 时长被钳制在 3~6 秒。
  assert.equal(patrol.buildCruisePlan({ area: AREA, size: PET, fromX: 0, targetX: 100, durationMs: 100 }).durationMs, 3000);
  assert.equal(patrol.buildCruisePlan({ area: AREA, size: PET, fromX: 0, targetX: 100, durationMs: 99999 }).durationMs, 6000);
});

test('礼让刹车：最多 5 帧 / 44px，宽高保持不变', () => {
  const brake = patrol.buildBrakePlan({
    area: AREA,
    size: PET,
    fromX: 800,
    y: 700,
    direction: 'right',
    pxPerStep: 10,
  });
  assert.equal(brake.frames.length, patrol.PATROL.brakeSteps);
  assert.ok(brake.frames.length <= 5);
  for (const frame of brake.frames) {
    assert.equal(frame.width, PET.width);
    assert.equal(frame.height, PET.height);
  }
  const travelled = brake.frames[brake.frames.length - 1].x - 800;
  assert.ok(travelled > 0 && travelled <= patrol.PATROL.brakeMaxPx);
  // 越出屏幕边缘时被钳制。
  const clamped = patrol.buildBrakePlan({
    area: AREA,
    size: PET,
    fromX: AREA.x + AREA.width - PET.width - 2,
    y: 700,
    direction: 'right',
    pxPerStep: 100,
  });
  for (const frame of clamped.frames) {
    assert.ok(frame.x <= AREA.x + AREA.width - PET.width);
  }
  assert.deepEqual(patrol.buildBrakePlan({ area: AREA, size: PET, fromX: 0, y: 0 }).frames, []);
});

test('状态机：走完到边缘就探头，探头结束进入 28~55 秒休息', () => {
  const machine = patrol.createPatrolMachine({
    displays: [display(AREA)],
    size: PET,
    random: () => 0,
    now: () => 0,
    targetHint: 'left',
    initialArea: AREA,
    initialX: 900,
    initialY: 700,
  });
  const walk = machine.begin(0);
  assert.equal(walk.type, 'walk');
  assert.equal(walk.plan.durationMs, 3000);
  assert.equal(walk.plan.direction, 'left');
  assert.equal(machine.phase, 'walking');
  // 把最后一帧坐标写回后再结算。
  const last = walk.plan.frames[walk.plan.frames.length - 1];
  machine.place({ x: last.x, y: last.y });
  const afterWalk = machine.finishWalk(3000);
  assert.equal(afterWalk.type, 'peek');
  assert.equal(afterWalk.side, 'left');
  assert.equal(machine.phase, 'peeking');
  const rest = machine.finishPeek(5600);
  assert.equal(rest.type, 'rest');
  assert.equal(rest.delayMs, patrol.PATROL.restMinMs);
  assert.equal(machine.phase, 'resting');
});

test('状态机：随机节奏落在 3~6 秒 / 28~55 秒区间', () => {
  for (const unit of [0, 0.25, 0.5, 0.75, 0.999]) {
    const machine = patrol.createPatrolMachine({
      displays: [display(AREA)],
      size: PET,
      random: () => unit,
      now: () => 1000,
      initialArea: AREA,
      initialX: 900,
      initialY: 700,
    });
    const walk = machine.begin(1000);
    assert.ok(walk.plan.durationMs >= 3000 && walk.plan.durationMs <= 6000, 'unit=' + unit);
    machine.place({ x: walk.plan.targetX, y: walk.plan.frames[0].y });
    const after = machine.finishWalk(9000);
    if (after.type === 'rest') {
      assert.ok(after.delayMs >= 28000 && after.delayMs <= 55000, 'unit=' + unit);
    } else {
      const rest = machine.finishPeek(9000);
      assert.ok(rest.delayMs >= 28000 && rest.delayMs <= 55000);
    }
  }
});

test('状态机：礼让暂停后不再出发，恢复后先短歇再走', () => {
  const machine = patrol.createPatrolMachine({
    displays: [display(AREA)],
    size: PET,
    random: () => 0,
    now: () => 0,
    initialArea: AREA,
    initialX: 900,
    initialY: 700,
  });
  machine.pause(patrol.YIELD_REASONS.POINTER);
  assert.equal(machine.phase, 'paused');
  assert.deepEqual(machine.begin(0), { type: 'paused', reason: 'pointer' });
  const resumed = machine.resume(1000);
  assert.equal(resumed.type, 'rest');
  assert.equal(machine.phase, 'resting');
  const walk = machine.begin(1000 + resumed.delayMs);
  assert.equal(walk.type, 'walk');
  assert.equal(machine.phase, 'walking');
  // 已暂停时再次 pause 是幂等的。
  machine.pause('focusing');
  machine.pause('focusing');
  assert.equal(machine.snapshot().reason, 'focusing');
});

test('多屏拔插：副屏消失后坐标被拉回现存显示器，宽高不变', () => {
  const machine = patrol.createPatrolMachine({
    displays: [display(AREA, 1), display(SECONDARY, 2)],
    size: PET,
    random: () => 0,
    initialArea: SECONDARY,
    initialX: SECONDARY.x + 400,
    initialY: 700,
  });
  assert.equal(machine.getArea().x, SECONDARY.x);
  const next = machine.setDisplays([display(AREA, 1)]);
  assert.equal(next.x, AREA.x + AREA.width - PET.width);
  assert.equal(machine.getArea().x, AREA.x);
  // 切回双屏后仍然安全。
  machine.setDisplays([display(AREA, 1), display(SECONDARY, 2)]);
  machine.place({ x: SECONDARY.x + 200, y: 600 });
  assert.equal(machine.getArea().x, SECONDARY.x);
});

test('DPI 安全：同一台机器连续多段巡航，宽高始终 260x236', () => {
  const machine = patrol.createPatrolMachine({
    displays: [display(AREA)],
    size: PET,
    random: () => 0.5,
    initialArea: AREA,
    initialX: 600,
    initialY: 700,
  });
  for (let round = 0; round < 3; round += 1) {
    const walk = machine.begin(round * 10000);
    assert.equal(walk.type, 'walk');
    for (const frame of walk.plan.frames) {
      assert.deepEqual({ w: frame.width, h: frame.height }, { w: 260, h: 236 });
    }
    const last = walk.plan.frames[walk.plan.frames.length - 1];
    machine.place({ x: last.x, y: last.y });
    const after = machine.finishWalk(round * 10000 + walk.plan.durationMs);
    if (after.type === 'peek') machine.finishPeek(round * 10000 + 9000);
  }
});
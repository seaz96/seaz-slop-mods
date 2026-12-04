import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { activate } from "../mods/himars/mod.js";

test("VR drone launches, restores player view and completes an expanding explosion", () => {
  globalThis.window = new EventTarget();
  const session = new EventTarget();
  const left = { handedness: "left", gamepad: { axes: [0, 0, 0, 0] } };
  session.inputSources = [left];
  const sim = {
    player: { pos: new THREE.Vector3(), vel: new THREE.Vector3() },
    step() {
      this.player.pos.x += 10;
    },
  };
  const originalStep = sim.step;
  const body = new THREE.Group();
  const rig = new THREE.Group();
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 1.6, 0);
  rig.add(camera);
  const group = new THREE.Group();
  let update, action, unload, dispose;
  let craters = 0;
  let rayOrigin;
  const world = {
    group,
    bounds: { minX: -2000, maxX: 2000, minZ: -2000, maxZ: 2000 },
    heightAt: () => 0,
    raw: {
      collision: {
        raycast(origin) {
          rayOrigin = origin.clone();
          return { point: new THREE.Vector3(100, 0, 100) };
        },
      },
    },
    carveCrater() {
      craters++;
    },
    removeTreesInRadius() {},
    removeBuildingsInRadius() {
      return {
        specs: [
          {
            outer: [
              [90, 90],
              [110, 90],
              [110, 110],
              [90, 110],
            ],
            base: 0,
            top: 25,
            color: 0x999999,
          },
        ],
      };
    },
  };
  activate({
    THREE,
    raw: {
      camera,
      sim,
      game: { cape: { mesh: body } },
      renderer: { xr: { isPresenting: true, getSession: () => session } },
    },
    player: { position: new THREE.Vector3() },
    ui: { showBanner() {} },
    onWorldLoad(fn) {
      fn(world);
    },
    onWorldUnload(fn) {
      unload = fn;
    },
    onDispose(fn) {
      dispose = fn;
    },
    onUpdate(fn) {
      update = fn;
    },
    addAction(a) {
      action = a.run;
    },
  });
  const original = camera.position.clone();
  action();
  update(1 / 72);
  assert.ok(rayOrigin.y >= 180, "ray starts at the aerial drone");
  assert.ok(rayOrigin.distanceTo(new THREE.Vector3()) > 180);
  assert.ok(
    Math.abs(camera.getWorldDirection(new THREE.Vector3()).y) < 0.001,
    "view starts level",
  );
  assert.equal(body.visible, false);
  sim.step();
  assert.equal(sim.player.pos.x, 0, "body stays at original position");
  const beforeMove = rayOrigin.clone();
  left.gamepad.axes[3] = -1;
  update(0.1);
  assert.ok(
    rayOrigin.distanceTo(beforeMove) > 8,
    "left stick moves aerial observer",
  );
  left.gamepad.axes[3] = 0;
  assert.deepEqual(
    camera.position,
    original,
    "tracked headset pose stays unchanged",
  );
  session.dispatchEvent(new Event("selectstart"));
  assert.equal(camera.getObjectByName("himars-drone-hud").visible, false);
  assert.deepEqual(rig.position, new THREE.Vector3());
  assert.equal(sim.step, originalStep);
  assert.equal(body.visible, true);
  const positionAfterLaunch = camera.position.clone();
  update(3.3);
  assert.equal(craters, 1);
  const ruins = group.getObjectByName("himars-ruins");
  const rubble = ruins.getObjectByName("himars-building-fragments");
  assert.ok(rubble.count > 30, "building creates wall and floor fragments");
  const initialFragment = new THREE.Matrix4();
  rubble.getMatrixAt(0, initialFragment);
  const root = group.getObjectByName("himars-strike");
  const explosion = root.children.find(
    (child) =>
      child.children.some((o) => o.geometry?.type === "RingGeometry") &&
      child.children.length > 10,
  );
  const core = explosion.children[0];
  const initialScale = core.scale.x;
  update(0.5);
  const flyingFragment = new THREE.Matrix4();
  rubble.getMatrixAt(0, flyingFragment);
  assert.notDeepEqual(
    initialFragment.elements,
    flyingFragment.elements,
    "wall fragments fly away",
  );
  assert.ok(core.scale.x > initialScale, "fireball expands after impact");
  assert.deepEqual(
    camera.position,
    positionAfterLaunch,
    "flight does not take camera back",
  );
  update(8);
  assert.equal(
    group.getObjectByName("himars-strike"),
    undefined,
    "blast is cleaned up",
  );
  assert.ok(
    group.getObjectByName("himars-ruins"),
    "rubble and smoke persist after blast",
  );
  action();
  update(0.01);
  unload();
  assert.equal(
    group.children.length,
    0,
    "world unload clears persistent aftermath",
  );
  assert.deepEqual(rig.position, new THREE.Vector3());
  dispose();
});

import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { activate } from "../mods/himars/mod.js";

test("VR drone launches, restores player view and completes an expanding explosion", () => {
  globalThis.window = new EventTarget();
  const session = new EventTarget();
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
      return {};
    },
  };
  activate({
    THREE,
    raw: {
      camera,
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
  assert.deepEqual(
    camera.position,
    original,
    "tracked headset pose stays unchanged",
  );
  session.dispatchEvent(new Event("selectstart"));
  assert.equal(camera.getObjectByName("himars-drone-hud").visible, false);
  assert.deepEqual(rig.position, new THREE.Vector3());
  const positionAfterLaunch = camera.position.clone();
  update(3.3);
  assert.equal(craters, 1);
  const root = group.getObjectByName("himars-strike");
  const explosion = root.children.find(
    (child) =>
      child.children.some((o) => o.geometry?.type === "RingGeometry") &&
      child.children.length > 10,
  );
  const core = explosion.children[0];
  const initialScale = core.scale.x;
  update(0.5);
  assert.ok(core.scale.x > initialScale, "fireball expands after impact");
  assert.deepEqual(
    camera.position,
    positionAfterLaunch,
    "flight does not take camera back",
  );
  update(5);
  assert.equal(group.children.length, 0, "effect is cleaned up");
  action();
  update(0.01);
  unload();
  assert.deepEqual(rig.position, new THREE.Vector3());
  dispose();
});

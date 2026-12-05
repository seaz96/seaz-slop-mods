import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { activate } from "../mods/titan/mod.js";

function setup() {
  const group = new THREE.Group(),
    collision = new Set(),
    banners = [],
    impulses = [];
  const position = new THREE.Vector3();
  const blade = { a: new THREE.Vector3(), b: new THREE.Vector3() };
  let update, action, unload, dispose, load;
  const hand = {
    root: { visible: true },
    bladeSegment(a, b) {
      a.copy(blade.a);
      b.copy(blade.b);
      return true;
    },
  };
  const game = { hands: [hand], menu: { open: false } };
  const sim = { modeName: "odm" };
  const world = {
    group,
    heightAt: () => 10,
    bounds: { minX: -500, maxX: 500, minZ: -500, maxZ: 500 },
    raw: {
      collision: {
        addMesh: (m) => collision.add(m),
        removeMesh: (m) => collision.delete(m),
      },
    },
  };
  activate({
    THREE,
    raw: { game, sim },
    player: {
      position,
      lookDirection: (out) => out.set(0, 0, -1),
      applyImpulse: (p) => impulses.push(p),
    },
    ui: { showBanner: (...args) => banners.push(args) },
    onWorldLoad(fn) {
      load = fn;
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
  action();
  const root = group.getObjectByName("titan"),
    nape = root.getObjectByName("titan-nape");
  const moveBlade = (x, y = 0, z = 0) => {
    root.updateMatrixWorld(true);
    blade.a.copy(nape.localToWorld(new THREE.Vector3(x, y, z)));
    blade.b.copy(nape.localToWorld(new THREE.Vector3(x, y + 0.3, z)));
  };
  const tick = (seconds) => {
    for (let t = 0; t < seconds; t += 0.01) update(0.01);
  };
  const blast = (x = root.position.x, z = root.position.z, radius = 90) =>
    group.dispatchEvent({ type: "seaz-himars-impact", x, y: 10, z, radius });
  return {
    group,
    root,
    nape,
    collision,
    banners,
    impulses,
    position,
    game,
    sim,
    action,
    update,
    tick,
    moveBlade,
    blast,
    unload,
    dispose,
    load,
    world,
  };
}

test("four separate swept nape cuts kill; body, stationary blades and other heroes do not", () => {
  const h = setup();
  h.position.copy(h.root.localToWorld(new THREE.Vector3(0, 44, -7)));
  h.moveBlade(-2, -15);
  h.update(0.01);
  h.moveBlade(2, -15);
  h.update(0.01);
  assert.equal(h.banners.length, 1, "body is invulnerable");
  h.sim.modeName = "spider";
  h.moveBlade(-2);
  h.update(0.01);
  h.moveBlade(2);
  h.update(0.01);
  assert.equal(h.banners.length, 1);
  h.sim.modeName = "odm";
  for (let cut = 0; cut < 4; cut++) {
    h.moveBlade(-2);
    h.update(0.01);
    h.moveBlade(0);
    h.update(0.01);
    assert.match(h.banners.at(-1)[0], cut === 3 ? /повержен/ : /Попадание/);
    if (cut < 3) {
      const count = h.banners.length;
      h.tick(0.7);
      assert.equal(
        h.banners.length,
        count,
        "holding a blade cannot inflict repeated damage",
      );
      h.moveBlade(2);
      h.update(0.01);
      h.tick(0.5);
    }
  }
  assert.equal(h.collision.size, 0, "dead boss stops colliding immediately");
  h.tick(10.2);
  assert.equal(h.group.children.length, 0, "corpse disappears");
  h.dispose();
});

test("HIMARS hurts near the feet, ignores distant and invalid impacts, and combines with blades", () => {
  const h = setup();
  h.blast(400, 400);
  h.blast(NaN, 0);
  assert.equal(h.banners.length, 1);
  h.blast();
  assert.match(h.banners.at(-1)[1], /2/);
  h.position.copy(h.root.localToWorld(new THREE.Vector3(0, 44, -7)));
  h.tick(0.5);
  h.moveBlade(-2);
  h.update(0.01);
  h.moveBlade(2);
  h.update(0.01);
  assert.match(h.banners.at(-1)[1], /1/);
  h.blast();
  assert.match(h.banners.at(-1)[0], /повержен/);
  h.blast();
  assert.equal(h.banners.filter((b) => /повержен/.test(b[0])).length, 1);
  h.dispose();
});

test("two missiles kill and unload removes collision, resources and impact listener", () => {
  const h = setup();
  let disposed = 0;
  h.nape.geometry.addEventListener("dispose", () => disposed++);
  const initial = h.collision.size;
  assert.ok(initial > 20, "body is available to grapple collision");
  h.action();
  assert.equal(
    h.collision.size,
    initial,
    "cannot spawn multiple living bosses",
  );
  h.blast();
  h.blast();
  assert.match(h.banners.at(-1)[0], /повержен/);
  h.unload();
  h.dispose();
  assert.equal(h.collision.size, 0);
  assert.equal(h.group.children.length, 0);
  assert.equal(disposed, 1);
  const count = h.banners.length;
  h.blast();
  assert.equal(h.banners.length, count);
  h.load(h.world);
  h.action();
  assert.ok(h.group.getObjectByName("titan"));
  h.dispose();
});

test("telegraphed hand attack knocks the player away once per swipe", () => {
  const h = setup();
  h.position.copy(h.root.position).add(new THREE.Vector3(0, 24, 15));
  h.tick(2.95);
  // Attack is now in its active phase; intercept the real animated palm.
  const shoulder = h.root.children.find((o) => o.isGroup);
  const palm = shoulder.children[2];
  h.position.copy(palm.getWorldPosition(new THREE.Vector3()));
  h.update(0.01);
  assert.equal(h.impulses.length, 1);
  assert.ok(h.impulses[0].y > 0);
  h.position.copy(palm.getWorldPosition(new THREE.Vector3()));
  h.update(0.01);
  assert.equal(h.impulses.length, 1);
  h.dispose();
});

test("grapples follow the rotating body and release on boss death", () => {
  const h = setup();
  const mesh = h.root.children.find((o) => o.isMesh);
  const anchor = mesh.localToWorld(new THREE.Vector3(1, 0, 0));
  const hook = {
    state: "attached",
    anchor,
    release() {
      this.state = "idle";
    },
  };
  h.sim.modes = { odm: { hooks: [hook] } };
  const before = anchor.clone();
  h.position.copy(h.root.position).add(new THREE.Vector3(50, 20, 0));
  h.tick(0.5);
  assert.ok(anchor.distanceTo(before) > 0.01);
  assert.ok(
    mesh.worldToLocal(anchor.clone()).distanceTo(new THREE.Vector3(1, 0, 0)) <
      0.001,
  );
  h.blast();
  h.blast();
  assert.equal(hook.state, "idle");
  h.dispose();
});

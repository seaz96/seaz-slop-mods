import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { activate } from "../mods/titan/mod.js";

function setup({ physics = false } = {}) {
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
  if (physics) sim.player = { pos: position, vel: new THREE.Vector3() };
  const collisionApi = {
    meshes: collision,
    addMesh: (m) => collision.add(m),
    removeMesh: (m) => collision.delete(m),
    collideSphere() {
      assert.equal(
        collision.size,
        0,
        "host shell collision must not see titan solids",
      );
      return false;
    },
  };
  const originalCollide = collisionApi.collideSphere;
  const world = {
    group,
    heightAt: () => 10,
    bounds: { minX: -500, maxX: 500, minZ: -500, maxZ: 500 },
    raw: {
      collision: collisionApi,
    },
  };
  const raw = { game, sim };
  activate({
    THREE,
    raw,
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
    collisionApi,
    originalCollide,
    banners,
    impulses,
    position,
    game,
    sim,
    raw,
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
      const count = h.banners.filter((b) =>
        /Попадание|повержен/.test(b[0]),
      ).length;
      h.tick(0.7);
      assert.equal(
        h.banners.filter((b) => /Попадание|повержен/.test(b[0])).length,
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
  assert.ok(initial >= 18, "body is available to grapple collision");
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
  h.tick(2.8);
  // Attack is now in its active phase; intercept the real animated palm.
  const palm = h.root.getObjectByName("titan-left-palm");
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

test("titan pursues the player with articulated legs, swinging arms and a tracking head", () => {
  const h = setup();
  const start = h.root.position.clone();
  const leg = h.root.getObjectByName("titan-left-leg");
  const arm = h.root.getObjectByName("titan-right-arm");
  const head = h.root.getObjectByName("titan-head");
  const poses = [];
  for (let i = 0; i < 180; i++) {
    h.update(0.01);
    poses.push({
      leg: leg.rotation.x,
      knee: leg.children[1].rotation.x,
      arm: arm.rotation.x,
    });
  }
  assert.ok(
    h.root.position.distanceTo(start) > 2,
    "walks toward a distant player",
  );
  assert.ok(
    Math.max(...poses.map((p) => p.leg)) -
      Math.min(...poses.map((p) => p.leg)) >
      0.1,
  );
  assert.ok(
    Math.max(...poses.map((p) => p.knee)) -
      Math.min(...poses.map((p) => p.knee)) >
      0.05,
  );
  assert.ok(
    Math.max(...poses.map((p) => p.arm)) -
      Math.min(...poses.map((p) => p.arm)) >
      0.1,
  );
  h.position.copy(h.root.localToWorld(new THREE.Vector3(12, 50, 5)));
  h.tick(0.6);
  assert.ok(
    head.rotation.y > 0.3,
    "head turns independently to track a nearby player",
  );
  h.dispose();
});

function assertOutside(h, point, radius) {
  for (const mesh of h.collision) {
    const center = new THREE.Vector3(),
      rotation = new THREE.Quaternion(),
      size = new THREE.Vector3();
    mesh.matrixWorld.decompose(center, rotation, size);
    // Check clearance against the visible anatomical ellipsoid, independently
    // of the collision solver's inflated volumes.
    const local = point.clone().sub(center).applyQuaternion(rotation.invert());
    const clearance = size.clone().addScalar(radius);
    assert.ok(
      local.divide(clearance).length() >= 0.999,
      `player remained inside a body part at ${center.toArray()}`,
    );
  }
}

test("solid collision ejects a player from the torso core and overlapping neck/chest", () => {
  const h = setup({ physics: true });
  for (const location of [
    [0, 33, 0],
    [0, 41, 0],
    [0, 44, 0],
    [0, 49.5, 0.2],
    [-3.3, 16, 0],
  ]) {
    h.position.copy(h.root.localToWorld(new THREE.Vector3(...location)));
    const result = h.collisionApi.collideSphere(h.position, 0.35);
    assert.equal(result, true);
    assertOutside(h, h.position, 0.35);
  }
  h.dispose();
  assert.equal(
    h.collisionApi.collideSphere,
    h.originalCollide,
    "restores host collision on dispose",
  );
});

test("fast flight through a torso stops on the entry side and removes inward velocity", () => {
  const h = setup({ physics: true });
  h.position.copy(h.root.localToWorld(new THREE.Vector3(0, 33, 12)));
  h.collisionApi.collideSphere(h.position, 0.35);
  h.position.copy(h.root.localToWorld(new THREE.Vector3(0, 33, -12)));
  const velocity = new THREE.Vector3(0, 0, -100).applyAxisAngle(
    new THREE.Vector3(0, 1, 0),
    h.root.rotation.y,
  );
  h.collisionApi.collideSphere(h.position, 0.35, (normal) => {
    const speed = velocity.dot(normal);
    if (speed < 0) velocity.addScaledVector(normal, -speed);
  });
  assertOutside(h, h.position, 0.35);
  const local = h.root.worldToLocal(h.position.clone());
  assert.ok(local.z > 4, "does not pass through the body to the opposite side");
  assert.ok(velocity.length() < 1, "stops the normal component of velocity");
  h.dispose();
});

test("walking legs and sweeping palms do not leave the player inside the animated model", () => {
  const h = setup({ physics: true });
  h.position.copy(h.root.localToWorld(new THREE.Vector3(0, 33, 0)));
  h.update(0.1);
  assertOutside(h, h.position, 0.35);
  // Put the player into an animated limb each frame, including an active swipe.
  h.tick(2.7);
  for (let i = 0; i < 30; i++) {
    const palm = h.root.getObjectByName("titan-left-palm");
    h.position.copy(palm.getWorldPosition(new THREE.Vector3()));
    h.update(0.01);
    assertOutside(h, h.position, 0.35);
  }
  h.dispose();
});

test("walking stops before static buildings and map boundaries", () => {
  const h = setup();
  const start = h.root.position.clone();
  h.world.raw.collision.raycast = () => ({ distance: 4 });
  h.tick(1);
  assert.ok(h.root.position.distanceTo(start) < 0.01);
  h.world.raw.collision.raycast = () => null;
  h.world.bounds = {
    minX: -16,
    maxX: 16,
    minZ: start.z - 16,
    maxZ: start.z + 16,
  };
  h.tick(1);
  assert.ok(h.root.position.distanceTo(start) < 0.01);
  h.dispose();
});

test("body, feet and eye stay outside the solid union throughout intersecting anatomy", () => {
  const h = setup({ physics: true });
  // Deterministic scattered points, including deep penetration and seams.
  let seed = 193;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 250; i++) {
    const local = new THREE.Vector3(
      (random() - 0.5) * 18,
      1 + random() * 54,
      (random() - 0.5) * 12,
    );
    h.position.copy(h.root.localToWorld(local));
    h.update(0.001);
    assertOutside(h, h.position, 0.35);
    assertOutside(
      h,
      h.position.clone().add(new THREE.Vector3(0, 0.75, 0)),
      0.22,
    );
    assertOutside(
      h,
      h.position.clone().add(new THREE.Vector3(0, -0.6, 0)),
      0.3,
    );
    assert.ok(
      h.position.y - 0.9 >= 10 - 0.01,
      "escape must not push the feet below terrain",
    );
  }
  h.dispose();
});

test("collision corrections move the rendered camera and hands with the player in the same frame", () => {
  const h = setup({ physics: true });
  h.position.copy(h.root.localToWorld(new THREE.Vector3(0, 44, 0)));
  h.game.rig = new THREE.Group();
  h.raw.camera = new THREE.PerspectiveCamera();
  h.game.rig.position.copy(h.position);
  h.raw.camera.position.y = 0.75;
  h.game.rig.add(h.raw.camera);
  h.game.hands[0].root = new THREE.Group();
  h.game.hands[0].root.position.copy(h.position);
  const before = h.position.clone();
  h.update(0.01);
  const delta = h.position.clone().sub(before);
  assert.ok(delta.length() > 1, "regression starts inside the neck");
  assert.ok(h.game.rig.position.distanceTo(h.position) < 0.001);
  assert.ok(h.game.hands[0].root.position.distanceTo(h.position) < 0.001);
  assertOutside(h, h.raw.camera.getWorldPosition(new THREE.Vector3()), 0.22);
  h.dispose();
});

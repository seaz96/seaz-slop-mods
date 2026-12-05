// Procedural boss. Only the nape accepts blades; HIMARS is an explicit exception.
export function activate(api) {
  const T = api.THREE;
  let world = null,
    boss = null;
  const sounds = new Set();
  const up = new T.Vector3(0, 1, 0);
  const v = () => new T.Vector3();
  const clamp = T.MathUtils.clamp;
  const anchors = new Map();

  // The host treats meshes as triangle shells and compares local BVH distances
  // with world radii. It cannot safely resolve the inside of scaled, overlapping
  // body parts. Keep those meshes for grapple rays, but resolve their solid union.
  let collisionPatch = null;
  let sphereHistory = new WeakMap();

  function withoutTitan(fn) {
    const collision = world?.raw?.collision;
    const hidden = [];
    if (collision?.meshes && boss)
      for (const mesh of boss.colliders) {
        if (collision.meshes.delete(mesh)) hidden.push(mesh);
      }
    try {
      return fn();
    } finally {
      for (const mesh of hidden) collision.meshes.add(mesh);
    }
  }

  function refreshSolids() {
    if (!boss) return;
    boss.solids = boss.colliders.map((mesh) => {
      const center = v(),
        rotation = new T.Quaternion(),
        size = v();
      mesh.matrixWorld.decompose(center, rotation, size);
      return { center, rotation, size, inverses: new Map() };
    });
  }

  function solidInverse(shape, radius) {
    if (!shape.inverses.has(radius)) {
      // Slight extra clearance covers polygon edges and the player's head/body.
      const size = shape.size.clone().addScalar(radius * 1.2 + 0.04);
      shape.inverses.set(
        radius,
        new T.Matrix4().compose(shape.center, shape.rotation, size).invert(),
      );
    }
    return shape.inverses.get(radius);
  }

  function interval(start, direction, inverse) {
    const a = start.clone().applyMatrix4(inverse);
    const d = direction
      .clone()
      .applyMatrix3(new T.Matrix3().setFromMatrix4(inverse));
    const aa = d.lengthSq(),
      b = a.dot(d),
      c = a.lengthSq() - 1;
    const discriminant = b * b - aa * c;
    if (aa < 1e-12 || discriminant < 0) return null;
    const root = Math.sqrt(discriminant);
    return [(-b - root) / aa, (-b + root) / aa];
  }

  function resolveTitan(center, radius, onContact, previous = null) {
    if (!boss || boss.hp <= 0) return false;
    const bodyCenter = boss.root.position.clone().addScaledVector(up, 28);
    const nearest = previous
      ? new T.Line3(previous, center).closestPointToPoint(bodyCenter, true, v())
      : center;
    if (nearest.distanceToSquared(bodyCenter) > (55 + radius) ** 2)
      return false;
    const shapes = boss.solids.map((shape) => solidInverse(shape, radius));
    const start = center.clone();
    let hit = false;
    // Sweep from the last physics sample: a fast blade run must slide along the
    // titan, rather than tunnel through a thin limb between frames.
    if (previous && previous.distanceToSquared(center) < 10000) {
      const travel = center.clone().sub(previous),
        distance = travel.length();
      if (
        distance > 0.001 &&
        !shapes.some(
          (inv) => previous.clone().applyMatrix4(inv).lengthSq() < 0.999,
        )
      ) {
        const direction = travel.clone().divideScalar(distance);
        let first = distance,
          entry = null;
        for (const inverse of shapes) {
          const range = interval(previous, direction, inverse);
          if (range && range[0] >= 0 && range[0] < first && range[1] > 0) {
            first = range[0];
            entry = inverse;
          }
        }
        if (entry) {
          const contact = previous
            .clone()
            .addScaledVector(direction, Math.max(0, first - 0.002));
          const local = contact.clone().applyMatrix4(entry);
          const normal = local
            .applyMatrix3(
              new T.Matrix3().getNormalMatrix(
                new T.Matrix4().copy(entry).invert(),
              ),
            )
            .normalize();
          const remaining = center.clone().sub(contact);
          remaining.addScaledVector(
            normal,
            -Math.min(0, remaining.dot(normal)),
          );
          center.copy(contact).add(remaining);
          onContact?.(normal);
          hit = true;
        }
      }
    }
    const containing = shapes.filter(
      (inv) => center.clone().applyMatrix4(inv).lengthSq() < 1,
    );
    if (containing.length) {
      // Find an exit from the UNION. Sequentially pushing out of intersecting
      // shells traps the player between the chest, neck and shoulders.
      const directions = [
        v().set(1, 0, 0),
        v().set(-1, 0, 0),
        v().set(0, 1, 0),
        v().set(0, -1, 0),
        v().set(0, 0, 1),
        v().set(0, 0, -1),
      ];
      for (const inv of containing) {
        const local = center.clone().applyMatrix4(inv);
        if (local.lengthSq() > 1e-8)
          directions.push(
            local
              .applyMatrix3(
                new T.Matrix3().getNormalMatrix(
                  new T.Matrix4().copy(inv).invert(),
                ),
              )
              .normalize(),
          );
      }
      if (previous && previous.distanceToSquared(center) > 1e-6)
        directions.push(previous.clone().sub(center).normalize());
      let best = Infinity,
        outward = null;
      for (const direction of directions) {
        const ranges = shapes
          .map((inv) => interval(center, direction, inv))
          .filter(Boolean)
          .filter((r) => r[1] >= 0)
          .sort((a, b) => a[0] - b[0]);
        let exit = 0;
        for (const range of ranges) {
          if (range[0] > exit + 0.002) break;
          exit = Math.max(exit, range[1]);
        }
        const candidate = center
          .clone()
          .addScaledVector(direction, exit + 0.003);
        const terrain = world.heightAt(candidate.x, candidate.z);
        if (candidate.y - radius < terrain - 0.01) continue;
        if (exit < best) {
          best = exit;
          outward = direction;
        }
      }
      // Upward always escapes the body; retain it as a fallback for broken or
      // unloaded terrain samples instead of producing an infinite correction.
      if (!outward) {
        outward = up;
        best = Math.max(0, boss.root.position.y + 57 + radius - center.y);
      }
      center.addScaledVector(outward, best + 0.003);
      onContact?.(outward);
      hit = true;
    }
    return hit || center.distanceToSquared(start) > 1e-10;
  }

  function installCollision() {
    const collision = world?.raw?.collision;
    if (!collision?.collideSphere || !collision.meshes) return;
    const original = collision.collideSphere;
    const wrapped = function (center, radius, onContact) {
      // Vehicles reuse one temporary vector for several different hull spheres.
      // Only the player's persistent body position has a continuous trajectory.
      const previous =
        center === api.raw.sim?.player?.pos ? sphereHistory.get(center) : null;
      const engineHit = withoutTitan(() =>
        original.call(this, center, radius, onContact),
      );
      const titanHit = resolveTitan(center, radius, onContact, previous);
      // Recheck static geometry after the titan correction (e.g. nearby walls).
      if (titanHit)
        withoutTitan(() => original.call(this, center, radius, onContact));
      sphereHistory.set(center, center.clone());
      return engineHit || titanHit;
    };
    collision.collideSphere = wrapped;
    collisionPatch = () => {
      if (collision.collideSphere === wrapped)
        collision.collideSphere = original;
    };
  }

  function pushPlayer() {
    const player = api.raw.sim?.player;
    if (!player) return;
    const before = player.pos.clone(),
      cfg = api.raw.CFG || {};
    const contact = (normal) => {
      const speed = player.vel.dot(normal);
      if (speed < 0) player.vel.addScaledVector(normal, -speed);
    };
    let headOffset = new T.Vector3(0, cfg.eyeAboveCenter ?? 0.75, 0);
    if (api.raw.camera?.getWorldPosition) {
      const tracked = api.raw.camera.getWorldPosition(v()).sub(before);
      if (tracked.length() < 3) headOffset = tracked;
    }
    const offsets = [
      [v(), cfg.bodyR ?? 0.35],
      [new T.Vector3(0, -(cfg.feetOffset ?? 0.6), 0), cfg.feetR ?? 0.3],
      [headOffset, 0.22],
    ];
    for (let pass = 0; pass < 4; pass++) {
      let changed = false;
      for (const [offset, radius] of offsets) {
        const center = player.pos.clone().add(offset);
        if (resolveTitan(center, radius, contact)) {
          player.pos.copy(center).sub(offset);
          changed = true;
        }
      }
      if (!changed) break;
    }
    const delta = player.pos.clone().sub(before);
    if (delta.lengthSq() > 0.000001) sphereHistory = new WeakMap();
    sphereHistory.set(player.pos, player.pos.clone());
    // Mods update after placeRig/updateHands; keep this frame's view and blades
    // aligned with the corrected body instead of showing the inside for a frame.
    api.raw.game?.rig?.position.add(delta);
    api.raw.game?.rig?.updateMatrixWorld(true);
    for (const hand of api.raw.game?.hands || [])
      hand.root.position?.add(delta);
  }

  function releaseAnchors() {
    for (const hook of anchors.keys()) hook.release();
    anchors.clear();
  }

  function captureAnchors() {
    const hooks = Object.values(api.raw.sim?.modes || {}).flatMap(
      (mode) => mode.hooks || [],
    );
    for (const hook of hooks) {
      const saved = anchors.get(hook);
      if (
        saved &&
        (hook.state === "idle" || hook.anchor.distanceTo(saved.last) > 0.01)
      )
        anchors.delete(hook);
      if (anchors.has(hook) || !["attached", "flying"].includes(hook.state))
        continue;
      for (const mesh of boss.colliders) {
        const point = mesh.worldToLocal(hook.anchor.clone());
        // Grapple raycasts land on either a sphere or a box surface.
        const surface =
          mesh.geometry.type === "SphereGeometry"
            ? Math.abs(point.length() - 1) < 0.035
            : Math.abs(
                Math.max(
                  Math.abs(point.x),
                  Math.abs(point.y),
                  Math.abs(point.z),
                ) - 0.5,
              ) < 0.01;
        if (!surface) continue;
        anchors.set(hook, { mesh, point, last: hook.anchor.clone() });
        break;
      }
    }
  }

  function moveAnchors() {
    for (const [hook, anchor] of anchors) {
      hook.anchor.copy(anchor.mesh.localToWorld(anchor.point.clone()));
      anchor.last.copy(hook.anchor);
    }
  }

  function stopSounds() {
    for (const sound of sounds) sound();
    sounds.clear();
  }

  function roar(hurt = false) {
    const ctx = api.audio?.ctx,
      bus = api.audio?.sfxBus;
    if (!ctx || !bus || !boss) return;
    const distance = boss.root.position.distanceTo(api.player.position);
    const gain = ctx.createGain(),
      filter = ctx.createBiquadFilter();
    const oscillator = ctx.createOscillator();
    const t = ctx.currentTime,
      duration = hurt ? 0.8 : 2.4;
    oscillator.type = "sawtooth";
    oscillator.frequency.setValueAtTime(hurt ? 100 : 48, t);
    oscillator.frequency.exponentialRampToValueAtTime(26, t + duration);
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(hurt ? 1100 : 650, t);
    filter.frequency.exponentialRampToValueAtTime(100, t + duration);
    gain.gain.setValueAtTime(0.001, t);
    gain.gain.exponentialRampToValueAtTime(
      0.3 / (1 + distance / 100),
      t + 0.12,
    );
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    oscillator.connect(filter).connect(gain).connect(bus);
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      oscillator.stop();
      oscillator.disconnect();
      filter.disconnect();
      gain.disconnect();
      sounds.delete(stop);
    };
    sounds.add(stop);
    oscillator.onended = stop;
    oscillator.start();
    oscillator.stop(t + duration);
  }

  function clear() {
    sphereHistory = new WeakMap();
    stopSounds();
    releaseAnchors();
    if (!boss) return;
    for (const mesh of boss.colliders) world?.raw?.collision?.removeMesh(mesh);
    boss.root.removeFromParent();
    for (const resource of boss.resources) resource.dispose();
    boss = null;
  }

  function spawn() {
    if (!world) return;
    if (boss && boss.hp > 0) {
      api.ui.showBanner("Титан уже здесь", `Осталось ударов: ${boss.hp}`, 2);
      return;
    }
    clear();
    const root = new T.Group();
    root.name = "titan";
    const resources = [],
      colliders = [];
    const own = (r) => {
      resources.push(r);
      return r;
    };
    const mat = (color) =>
      own(new T.MeshLambertMaterial({ color, transparent: true }));
    const skin = mat(0xb78b70),
      muscle = mat(0x863e37),
      bone = mat(0xe4cfad);
    const dark = mat(0x251d1b),
      eye = mat(0xffdf8a),
      wound = mat(0xe53e32);
    const sphere = own(new T.SphereGeometry(1, 16, 12));
    const box = own(new T.BoxGeometry(1, 1, 1));
    function part(parent, geometry, material, position, scale, collide = true) {
      const mesh = new T.Mesh(geometry, material);
      mesh.position.set(...position);
      mesh.scale.set(...scale);
      parent.add(mesh);
      if (collide) colliders.push(mesh);
      return mesh;
    }
    const ellipsoid = (p, m, pos, size, c = true) =>
      part(p, sphere, m, pos, size, c);
    const legs = [];
    for (const side of [-1, 1]) {
      const hip = new T.Group(),
        knee = new T.Group();
      hip.name = side < 0 ? "titan-left-leg" : "titan-right-leg";
      hip.position.set(side * 3.3, 22, 0);
      root.add(hip);
      ellipsoid(hip, muscle, [0, -6, 0], [3, 6, 3]);
      knee.position.y = -11;
      hip.add(knee);
      ellipsoid(knee, skin, [0, -5.5, 0], [2.4, 5.5, 2.4]);
      const foot = ellipsoid(knee, skin, [0, -9.6, 1.8], [2.5, 1.4, 4.5]);
      legs.push({ hip, knee, foot, side });
    }
    ellipsoid(root, skin, [0, 23, 0], [6.5, 5, 4]);
    ellipsoid(root, muscle, [0, 33, 0], [8, 10, 4.5]);
    for (const side of [-1, 1]) {
      ellipsoid(root, skin, [side * 3.6, 37, 2.2], [4.1, 4, 3.1]);
      for (let i = 0; i < 4; i++)
        ellipsoid(root, skin, [side * 1.9, 26 + i * 2.4, 3.9], [1.8, 1.1, 0.9]);
    }
    ellipsoid(root, skin, [0, 44, 0], [2.5, 4, 2.6]);
    const headPartsStart = root.children.length;
    ellipsoid(root, skin, [0, 49.5, 0.2], [4, 5.5, 3.5]);
    ellipsoid(root, dark, [0, 47.8, 3.25], [2.6, 1.3, 0.5]);
    for (let i = -3; i <= 3; i++) {
      part(root, box, bone, [i * 0.65, 48.4, 3.68], [0.48, 0.65, 0.25], false);
      part(root, box, bone, [i * 0.65, 47.2, 3.68], [0.48, 0.55, 0.25], false);
    }
    for (const side of [-1, 1]) {
      ellipsoid(root, dark, [side * 1.55, 50.8, 3], [1.2, 0.75, 0.65]);
      ellipsoid(root, eye, [side * 1.55, 50.8, 3.5], [0.62, 0.32, 0.22]);
      ellipsoid(root, dark, [side * 1.55, 50.8, 3.7], [0.14, 0.28, 0.1]);
    }
    ellipsoid(root, skin, [0, 49.8, 3.45], [0.65, 1.35, 0.85]);
    const headParts = root.children.slice(headPartsStart);
    const head = new T.Group();
    head.name = "titan-head";
    head.position.y = 46;
    root.add(head);
    root.updateMatrixWorld(true);
    for (const mesh of headParts) head.attach(mesh);
    // Rear of the neck (-Z); the front and sides remain invulnerable.
    const nape = ellipsoid(
      root,
      wound,
      [0, 44, -2.55],
      [1.65, 1.35, 0.35],
      false,
    );
    nape.name = "titan-nape";
    const arms = [];
    for (const side of [-1, 1]) {
      const pivot = new T.Group(),
        elbow = new T.Group();
      pivot.name = side < 0 ? "titan-left-arm" : "titan-right-arm";
      pivot.position.set(side * 8, 39, 0);
      root.add(pivot);
      ellipsoid(pivot, skin, [0, -5, 0], [2.5, 6.5, 2.5]);
      elbow.position.y = -11;
      pivot.add(elbow);
      ellipsoid(elbow, muscle, [0, -3, 0], [2.1, 4.5, 2.2]);
      const palm = ellipsoid(elbow, skin, [0, -8, 0], [2.9, 3, 1.5]);
      palm.name = side < 0 ? "titan-left-palm" : "titan-right-palm";
      for (let i = 0; i < 4; i++)
        ellipsoid(elbow, skin, [-1.9 + i * 1.25, -11, 0.3], [0.55, 2.5, 0.65]);
      arms.push({
        pivot,
        elbow,
        palm,
        side,
        from: new T.Quaternion(),
        target: new T.Quaternion(),
        windup: new T.Quaternion(),
        follow: new T.Quaternion(),
        previous: null,
      });
    }
    const direction = api.player.lookDirection(v());
    direction.y = 0;
    if (direction.lengthSq() < 0.01) direction.set(0, 0, -1);
    direction.normalize();
    root.position.copy(api.player.position).addScaledVector(direction, 75);
    const bounds = world.bounds;
    if (bounds)
      for (const axis of ["x", "z"]) {
        const min = bounds[axis === "x" ? "minX" : "minZ"],
          max = bounds[axis === "x" ? "maxX" : "maxZ"];
        root.position[axis] =
          max - min > 40
            ? clamp(root.position[axis], min + 20, max - 20)
            : (min + max) / 2;
      }
    root.position.y = world.heightAt(root.position.x, root.position.z);
    root.rotation.y = Math.atan2(-direction.x, -direction.z);
    world.group.add(root);
    root.updateMatrixWorld(true);
    for (const mesh of colliders) world.raw?.collision?.addMesh(mesh);
    boss = {
      root,
      resources,
      colliders,
      solids: [],
      arms,
      legs,
      head,
      stride: 0,
      walking: 0,
      attackSide: 0,
      nape,
      wound,
      hp: 4,
      time: 0,
      lastHit: -10,
      blades: [null, null],
      nextAttack: 2,
      attack: null,
      roarAt: 6,
      death: 0,
    };
    refreshSolids();
    roar();
    api.ui.showBanner(
      "Титан появился!",
      "Четыре прохода клинком по красному затылку · HIMARS: −2",
      6,
    );
  }

  function damage(amount) {
    if (!boss || boss.hp <= 0) return;
    boss.hp = Math.max(0, boss.hp - amount);
    boss.lastHit = boss.time;
    roar(true);
    if (!boss.hp) {
      releaseAnchors();
      // Remove collision before the falling animation.
      for (const mesh of boss.colliders) world.raw?.collision?.removeMesh(mesh);
      boss.attack = null;
      api.ui.showBanner("Титан повержен!", "Затылок уничтожен", 5);
    } else
      api.ui.showBanner(
        "Попадание по титану",
        `Осталось ударов: ${boss.hp}`,
        2,
      );
  }

  // Sample a swept blade in world space, then test in the nape's unit sphere.
  function bladeContact(a, b, previous, dt) {
    const inverse = new T.Matrix4().copy(boss.nape.matrixWorld).invert();
    const travel = previous
      ? Math.max(a.distanceTo(previous.a), b.distanceTo(previous.b))
      : 0;
    if (!previous || travel > 30 || travel / dt < 1.5)
      return { contact: false, moving: false };
    const steps = Math.min(128, Math.max(1, Math.ceil(travel / 0.2)));
    let contact = false;
    for (let i = 0; i <= steps && !contact; i++) {
      const start = previous.a
        .clone()
        .lerp(a, i / steps)
        .applyMatrix4(inverse);
      const end = previous.b
        .clone()
        .lerp(b, i / steps)
        .applyMatrix4(inverse);
      const nearest = new T.Line3(start, end).closestPointToPoint(
        v(),
        true,
        v(),
      );
      contact = nearest.lengthSq() <= 1;
    }
    return { contact, moving: true };
  }

  function blades(dt) {
    const game = api.raw.game;
    if (api.raw.sim?.modeName !== "odm" || game?.menu?.open) {
      boss.blades = [null, null];
      return;
    }
    for (let i = 0; i < 2; i++) {
      const hand = game?.hands?.[i],
        a = v(),
        b = v(),
        previous = boss.blades[i];
      if (!hand?.root.visible || !hand.bladeSegment(a, b)) {
        boss.blades[i] = null;
        continue;
      }
      const hit = bladeContact(a, b, previous, dt);
      // Require leaving the wound before another pass; two blades in one pass count once.
      const localA = boss.nape.worldToLocal(a.clone()),
        localB = boss.nape.worldToLocal(b.clone());
      const touching =
        new T.Line3(localA, localB)
          .closestPointToPoint(v(), true, v())
          .lengthSq() <= 1;
      if (
        hit.contact &&
        !previous?.touching &&
        boss.time - boss.lastHit >= 0.45
      )
        damage(1);
      boss.blades[i] = { a, b, touching };
    }
  }

  function locomotion(dt) {
    const s = boss,
      relative = api.player.position.clone().sub(s.root.position);
    const distance = Math.hypot(relative.x, relative.z);
    const desiredYaw = Math.atan2(relative.x, relative.z);
    const delta = Math.atan2(
      Math.sin(desiredYaw - s.root.rotation.y),
      Math.cos(desiredYaw - s.root.rotation.y),
    );
    // Freeze the torso during the committed swipe; the head can still track.
    if (!s.attack) s.root.rotation.y += clamp(delta, -dt * 0.38, dt * 0.38);
    const forward = new T.Vector3(
      Math.sin(s.root.rotation.y),
      0,
      Math.cos(s.root.rotation.y),
    );
    let speed =
      distance > 20 && Math.abs(delta) < 0.8
        ? Math.min(4.5, (distance - 20) * 0.35)
        : 0;
    if (s.attack) speed *= 0.25;
    const candidate = s.root.position
      .clone()
      .addScaledVector(forward, speed * dt);
    const bounds = world.bounds;
    if (
      bounds &&
      (candidate.x < bounds.minX + 16 ||
        candidate.x > bounds.maxX - 16 ||
        candidate.z < bounds.minZ + 16 ||
        candidate.z > bounds.maxZ - 16)
    )
      speed = 0;
    const ground = world.heightAt(candidate.x, candidate.z);
    if (
      !Number.isFinite(ground) ||
      Math.abs(ground - world.heightAt(s.root.position.x, s.root.position.z)) >
        1
    )
      speed = 0;
    // Do not walk into city buildings and pin the player against them.
    if (speed && world.raw?.collision?.raycast) {
      const blocked = withoutTitan(() =>
        [5, 25, 43].some((height) => {
          const origin = s.root.position.clone();
          origin.y += height;
          return !!world.raw.collision.raycast(
            origin,
            forward,
            12 + speed * dt,
          );
        }),
      );
      if (blocked) speed = 0;
    }
    s.root.position.addScaledVector(forward, speed * dt);
    s.root.position.y = world.heightAt(s.root.position.x, s.root.position.z);
    s.walking = T.MathUtils.damp(s.walking, speed / 4.5, 5, dt);
    s.stride += (speed * dt) / 4;
    for (const leg of s.legs) {
      const phase = s.stride + (leg.side < 0 ? 0 : Math.PI);
      leg.hip.rotation.x = Math.sin(phase) * 0.28 * s.walking;
      leg.knee.rotation.x = Math.max(0, -Math.cos(phase)) * 0.45 * s.walking;
      leg.hip.position.y = 22;
      s.root.updateMatrixWorld(true);
      const bottom = leg.foot.localToWorld(new T.Vector3(0, -1, 0));
      const lift = Math.max(0, Math.cos(phase)) * 0.8 * s.walking;
      leg.hip.position.y += clamp(
        world.heightAt(bottom.x, bottom.z) + lift - bottom.y,
        -3,
        3,
      );
    }
    const yaw = clamp(
      Math.atan2(
        Math.sin(desiredYaw - s.root.rotation.y),
        Math.cos(desiredYaw - s.root.rotation.y),
      ),
      -0.85,
      0.85,
    );
    const scan = Math.sin(s.time * 0.8) * (distance > 100 ? 0.35 : 0.08);
    s.head.rotation.y = T.MathUtils.damp(s.head.rotation.y, yaw + scan, 4, dt);
    const pitch = -clamp(
      Math.atan2(relative.y - 49, Math.max(10, distance)),
      -0.3,
      0.45,
    );
    s.head.rotation.x = T.MathUtils.damp(s.head.rotation.x, pitch, 3, dt);
    for (let i = 0; i < s.arms.length; i++) {
      const arm = s.arms[i];
      if (s.attack?.index === i) continue;
      arm.pivot.rotation.set(
        Math.sin(s.stride + (i ? 0 : Math.PI)) * 0.45 * s.walking +
          Math.sin(s.time * 1.4 + i) * 0.15,
        Math.sin(s.time * 0.9 + i) * 0.12,
        arm.side * (0.25 + 0.1 * Math.sin(s.time * 1.7)),
      );
      arm.elbow.rotation.x = -0.18 - Math.sin(s.time * 1.8 + i) * 0.14;
    }
    s.root.updateMatrixWorld(true);
  }

  function attack() {
    const s = boss,
      player = api.player.position;
    if (
      !s.attack &&
      s.time >= s.nextAttack &&
      player.distanceTo(s.root.position) < 70
    ) {
      const index = s.attackSide++ % 2,
        arm = s.arms[index];
      const shoulder = arm.pivot.getWorldPosition(v());
      const target = player
        .clone()
        .sub(shoulder)
        .normalize()
        .applyAxisAngle(up, -s.root.rotation.y);
      const windup = target.clone().applyAxisAngle(up, arm.side * 1.35);
      windup.y += 0.65;
      windup.normalize();
      const follow = target.clone().applyAxisAngle(up, -arm.side * 1.1);
      arm.from.copy(arm.pivot.quaternion);
      arm.windup.setFromUnitVectors(new T.Vector3(0, -1, 0), windup);
      arm.target.setFromUnitVectors(new T.Vector3(0, -1, 0), target);
      arm.follow.setFromUnitVectors(new T.Vector3(0, -1, 0), follow);
      s.attack = { index, start: s.time, hit: false };
      arm.previous = null;
      roar();
    }
    if (!s.attack) return;
    const a = s.attack,
      arm = s.arms[a.index],
      t = s.time - a.start;
    const ease = (x) => x * x * (3 - 2 * x);
    if (t < 0.7)
      arm.pivot.quaternion.slerpQuaternions(
        arm.from,
        arm.windup,
        ease(t / 0.7),
      );
    else if (t < 1.05)
      arm.pivot.quaternion.slerpQuaternions(
        arm.windup,
        arm.target,
        ease((t - 0.7) / 0.35),
      );
    else if (t < 1.4)
      arm.pivot.quaternion.slerpQuaternions(
        arm.target,
        arm.follow,
        ease((t - 1.05) / 0.35),
      );
    else
      arm.pivot.quaternion.slerpQuaternions(
        arm.follow,
        arm.from,
        ease(clamp((t - 1.4) / 0.6, 0, 1)),
      );
    arm.elbow.rotation.x = -0.6 * Math.max(0, 1 - t / 1.05);
    s.root.updateMatrixWorld(true);
    const palm = arm.palm.getWorldPosition(v());
    const nearest = new T.Line3(arm.previous || palm, palm).closestPointToPoint(
      player,
      true,
      v(),
    );
    if (t >= 0.7 && t <= 1.45 && !a.hit && nearest.distanceTo(player) < 5) {
      a.hit = true;
      const impulse = player.clone().sub(s.root.position);
      impulse.y = 0;
      if (impulse.lengthSq() < 0.01) impulse.set(0, 0, 1);
      impulse.normalize().multiplyScalar(38);
      impulse.y = 16;
      api.player.applyImpulse(impulse);
      api.ui.showBanner(
        "Удар титана!",
        "Уклоняйся от рук и заходи со спины",
        2,
      );
      api.audio?.burst?.({ freq: 90, gain: 0.5, dur: 0.4, type: "lowpass" });
    }
    arm.previous = palm;
    if (t > 2) {
      s.attack = null;
      s.nextAttack = s.time + 0.65;
    }
  }

  function himars(event) {
    if (!boss || boss.hp <= 0) return;
    const { x, y, z, radius } = event;
    if (![x, y, z, radius].every(Number.isFinite) || radius <= 0) return;
    // Distance to the vertical body, so a ground strike beside the feet hurts too.
    const closest = boss.root.position.clone();
    closest.y = clamp(y, closest.y, closest.y + 55);
    if (closest.distanceTo(new T.Vector3(x, y, z)) <= radius + 7) damage(2);
  }

  function unload() {
    world?.group.removeEventListener("seaz-himars-impact", himars);
    clear();
    collisionPatch?.();
    collisionPatch = null;
    world = null;
  }
  api.onWorldLoad((w) => {
    unload();
    world = w;
    installCollision();
    world.group.addEventListener("seaz-himars-impact", himars);
  });
  api.onWorldUnload(unload);
  api.onDispose(unload);
  api.addAction({
    id: "spawn-titan",
    label: "Вызвать титана",
    icon: "warning",
    key: "KeyT",
    run: spawn,
  });
  api.onUpdate((dt) => {
    if (!boss || !world || !Number.isFinite(dt) || dt <= 0) return;
    dt = Math.min(dt, 0.1);
    const s = boss;
    s.time += dt;
    if (s.hp <= 0) {
      s.death += dt;
      s.root.rotation.x = (-Math.min(1, s.death / 3) * Math.PI) / 2;
      const fade = clamp(1 - (s.death - 5) / 5, 0, 1);
      s.root.traverse((o) => {
        if (o.material) o.material.opacity = fade;
      });
      s.root.updateMatrixWorld(true);
      if (s.death > 10) clear();
      return;
    }
    captureAnchors();
    // Small animation steps prevent a moving palm/leg from crossing the player
    // between collision checks, even when the render rate drops.
    const steps = Math.ceil(dt / (1 / 90));
    s.time -= dt;
    for (let i = 0; i < steps; i++) {
      s.time += dt / steps;
      locomotion(dt / steps);
      attack();
      refreshSolids();
      pushPlayer();
      moveAnchors();
    }
    blades(dt);
    if (s.hp <= 0) return;
    s.wound.color.setHex(s.time - s.lastHit < 0.2 ? 0xffffff : 0xe53e32);
    if (s.time >= s.roarAt) {
      roar();
      s.roarAt = s.time + 7 + Math.random() * 4;
    }
  });
}

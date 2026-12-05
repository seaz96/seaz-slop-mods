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
    for (const side of [-1, 1]) {
      ellipsoid(root, skin, [side * 3.3, 5.5, 0], [2.4, 5.5, 2.4]);
      ellipsoid(root, muscle, [side * 3, 16, 0], [3, 6, 3]);
      ellipsoid(root, skin, [side * 3.3, 1.4, 1.8], [2.5, 1.4, 4.5]);
    }
    ellipsoid(root, skin, [0, 23, 0], [6.5, 5, 4]);
    ellipsoid(root, muscle, [0, 33, 0], [8, 10, 4.5]);
    for (const side of [-1, 1]) {
      ellipsoid(root, skin, [side * 3.6, 37, 2.2], [4.1, 4, 3.1]);
      for (let i = 0; i < 4; i++)
        ellipsoid(
          root,
          skin,
          [side * 1.9, 26 + i * 2.4, 3.9],
          [1.8, 1.1, 0.9],
          false,
        );
    }
    ellipsoid(root, skin, [0, 44, 0], [2.5, 4, 2.6]);
    ellipsoid(root, skin, [0, 49.5, 0.2], [4, 5.5, 3.5]);
    ellipsoid(root, dark, [0, 47.8, 3.25], [2.6, 1.3, 0.5], false);
    for (let i = -3; i <= 3; i++) {
      part(root, box, bone, [i * 0.65, 48.4, 3.68], [0.48, 0.65, 0.25], false);
      part(root, box, bone, [i * 0.65, 47.2, 3.68], [0.48, 0.55, 0.25], false);
    }
    for (const side of [-1, 1]) {
      ellipsoid(root, dark, [side * 1.55, 50.8, 3], [1.2, 0.75, 0.65], false);
      ellipsoid(root, eye, [side * 1.55, 50.8, 3.5], [0.62, 0.32, 0.22], false);
      ellipsoid(root, dark, [side * 1.55, 50.8, 3.7], [0.14, 0.28, 0.1], false);
    }
    ellipsoid(root, skin, [0, 49.8, 3.45], [0.65, 1.35, 0.85], false);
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
      const pivot = new T.Group();
      pivot.position.set(side * 8, 39, 0);
      root.add(pivot);
      ellipsoid(pivot, skin, [0, -5, 0], [2.5, 6.5, 2.5]);
      ellipsoid(pivot, muscle, [0, -14, 0], [2.1, 4.5, 2.2]);
      const palm = ellipsoid(pivot, skin, [0, -19, 0], [2.9, 3, 1.5]);
      for (let i = 0; i < 4; i++)
        ellipsoid(pivot, skin, [-1.9 + i * 1.25, -22, 0.3], [0.55, 2.5, 0.65]);
      arms.push({
        pivot,
        palm,
        rest: new T.Quaternion(),
        from: new T.Quaternion(),
        target: new T.Quaternion(),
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
      arms,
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

  function attack(dt) {
    const s = boss,
      player = api.player.position;
    const relative = player.clone().sub(s.root.position);
    if (!s.attack && s.time >= s.nextAttack && relative.length() < 65) {
      const index = s.time % 2 < 1 ? 0 : 1,
        arm = s.arms[index];
      const shoulder = arm.pivot.getWorldPosition(v());
      const target = player
        .clone()
        .sub(shoulder)
        .normalize()
        .applyAxisAngle(up, -s.root.rotation.y);
      arm.from.copy(arm.pivot.quaternion);
      arm.target.setFromUnitVectors(new T.Vector3(0, -1, 0), target);
      s.attack = { index, start: s.time, hit: false };
      arm.previous = null;
      roar();
    }
    if (!s.attack) return;
    const a = s.attack,
      arm = s.arms[a.index],
      t = s.time - a.start;
    // Long visible wind-up, fast swipe, then recovery.
    const windup = arm.from
      .clone()
      .multiply(
        new T.Quaternion().setFromAxisAngle(
          new T.Vector3(0, 0, 1),
          a.index ? -0.65 : 0.65,
        ),
      );
    if (t < 0.9)
      arm.pivot.quaternion.slerpQuaternions(arm.from, windup, t / 0.9);
    else if (t < 1.25)
      arm.pivot.quaternion.slerpQuaternions(
        windup,
        arm.target,
        (t - 0.9) / 0.35,
      );
    else
      arm.pivot.quaternion.slerpQuaternions(
        arm.target,
        arm.rest,
        clamp((t - 1.25) / 0.8, 0, 1),
      );
    s.root.updateMatrixWorld(true);
    const palm = arm.palm.getWorldPosition(v());
    const nearest = new T.Line3(arm.previous || palm, palm).closestPointToPoint(
      player,
      true,
      v(),
    );
    if (t >= 0.9 && t <= 1.4 && !a.hit && nearest.distanceTo(player) < 5) {
      a.hit = true;
      const impulse = player.clone().sub(s.root.position);
      impulse.y = 0;
      if (impulse.lengthSq() < 0.01) impulse.set(0, 0, 1);
      impulse.normalize().multiplyScalar(28);
      impulse.y = 13;
      api.player.applyImpulse(impulse);
      api.ui.showBanner(
        "Удар титана!",
        "Уклоняйся от рук и заходи со спины",
        2,
      );
      api.audio?.burst?.({ freq: 90, gain: 0.5, dur: 0.4, type: "lowpass" });
    }
    arm.previous = palm;
    if (t > 2.05) {
      s.attack = null;
      s.nextAttack = s.time + 1.5;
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
    world = null;
  }
  api.onWorldLoad((w) => {
    unload();
    world = w;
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
    // Feet stay planted: turning only while resting keeps the telegraphed swipe fair.
    if (!s.attack) {
      const p = api.player.position.clone().sub(s.root.position);
      const yaw = Math.atan2(p.x, p.z);
      const delta = Math.atan2(
        Math.sin(yaw - s.root.rotation.y),
        Math.cos(yaw - s.root.rotation.y),
      );
      s.root.rotation.y += clamp(delta, -dt * 0.22, dt * 0.22);
    }
    s.root.position.y = world.heightAt(s.root.position.x, s.root.position.z);
    s.root.updateMatrixWorld(true);
    blades(dt);
    if (s.hp <= 0) return;
    attack(dt);
    moveAnchors();
    s.wound.color.setHex(s.time - s.lastHit < 0.2 ? 0xffffff : 0xe53e32);
    if (s.time >= s.roarAt) {
      roar();
      s.roarAt = s.time + 7 + Math.random() * 4;
    }
  });
}

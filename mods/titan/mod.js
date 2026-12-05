// Procedural boss. Only the nape accepts blades; HIMARS is an explicit exception.
export function activate(api) {
  const T = api.THREE;
  let world = null,
    boss = null;
  const sounds = new Set();
  const titans = [];
  let spawnCount = 0;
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
    if (collision?.meshes)
      for (const titan of titans)
        for (const mesh of titan.colliders) {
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
    const nearby = titans.filter((titan) => {
      if (titan.hp <= 0) return false;
      const bodyCenter = titan.root.position
        .clone()
        .addScaledVector(up, 28 * titan.scale);
      const nearest = previous
        ? new T.Line3(previous, center).closestPointToPoint(
            bodyCenter,
            true,
            v(),
          )
        : center;
      return (
        nearest.distanceToSquared(bodyCenter) <=
        (65 * titan.scale * titan.width + radius) ** 2
      );
    });
    if (!nearby.length) return false;
    const shapes = nearby.flatMap((titan) =>
      titan.solids.map((shape) => solidInverse(shape, radius)),
    );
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
        best =
          Math.max(
            ...nearby.map((titan) => titan.root.position.y + 65 * titan.scale),
            center.y,
          ) +
          radius -
          center.y;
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
    for (const [hook, anchor] of anchors)
      if (anchor.titan === boss) {
        hook.release();
        anchors.delete(hook);
      }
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
        anchors.set(hook, {
          titan: boss,
          mesh,
          point,
          last: hook.anchor.clone(),
        });
        break;
      }
    }
  }

  function moveAnchors() {
    for (const [hook, anchor] of anchors) {
      if (anchor.titan !== boss) continue;
      hook.anchor.copy(anchor.mesh.localToWorld(anchor.point.clone()));
      anchor.last.copy(hook.anchor);
    }
  }

  function stopSounds(owner = null) {
    for (const sound of sounds) if (!owner || sound.owner === owner) sound();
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
    const pitch = Math.sqrt(55 / boss.height);
    oscillator.frequency.setValueAtTime((hurt ? 100 : 48) * pitch, t);
    oscillator.frequency.exponentialRampToValueAtTime(
      (hurt ? 38 : 26) * pitch,
      t + duration,
    );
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
    const extras = [];
    if (api.audio.noise && ctx.createBufferSource) {
      const noise = ctx.createBufferSource(),
        level = ctx.createGain();
      noise.buffer = api.audio.noise;
      noise.loop = true;
      level.gain.value = 0.25;
      noise.connect(level).connect(filter);
      noise.start();
      noise.stop(t + duration);
      extras.push(noise, level);
    }
    if (ctx.createOscillator) {
      const growl = ctx.createOscillator(),
        depth = ctx.createGain();
      growl.frequency.value = hurt ? 23 : 14;
      depth.gain.value = 90;
      growl.connect(depth).connect(filter.frequency);
      growl.start();
      growl.stop(t + duration);
      extras.push(growl, depth);
    }
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      oscillator.stop();
      oscillator.disconnect();
      for (const node of extras) {
        node.stop?.();
        node.disconnect();
      }
      filter.disconnect();
      gain.disconnect();
      sounds.delete(stop);
    };
    stop.owner = boss;
    sounds.add(stop);
    oscillator.onended = stop;
    oscillator.start();
    oscillator.stop(t + duration);
  }

  function clear() {
    stopSounds(boss);
    releaseAnchors();
    if (!boss) return;
    for (const mesh of boss.colliders) world?.raw?.collision?.removeMesh(mesh);
    boss.root.removeFromParent();
    for (const resource of boss.resources) resource.dispose();
    titans.splice(titans.indexOf(boss), 1);
    boss = null;
  }

  function spawn() {
    if (!world) return;
    const types = [
      {
        id: "runner",
        title: "Проворный",
        min: 20,
        max: 35,
        width: 0.8,
        speed: 1.5,
        skin: 0xc3a285,
        muscle: 0x9a4f49,
        steam: false,
      },
      {
        id: "brute",
        title: "Тяжеловес",
        min: 45,
        max: 70,
        width: 1.3,
        speed: 0.7,
        skin: 0x9e8a73,
        muscle: 0x624f48,
        steam: false,
      },
      {
        id: "classic",
        title: "Обычный",
        min: 40,
        max: 70,
        width: 1,
        speed: 1,
        skin: 0xb78b70,
        muscle: 0x863e37,
        steam: false,
      },
      {
        id: "steam",
        title: "Паровой",
        min: 60,
        max: 85,
        width: 1.08,
        speed: 0.65,
        skin: 0xab5d50,
        muscle: 0x682b27,
        steam: true,
      },
    ];
    const type = types[Math.floor(Math.random() * types.length)];
    const height = type.min + Math.random() * (type.max - type.min);
    const scale = height / 55;
    const root = new T.Group();
    root.name = "titan";

    root.userData = { type: type.id, height, hits: 0 };
    const resources = [],
      colliders = [];
    const own = (r) => {
      resources.push(r);
      return r;
    };
    const mat = (color) =>
      own(new T.MeshLambertMaterial({ color, transparent: true }));
    const skin = mat(type.skin),
      muscle = mat(type.muscle),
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
      // Widen anatomy locally, keeping the animated skeleton uniformly scaled.
      // A stretched parent would shear rotating limbs and break solid collision.
      mesh.position.x *= type.width;
      mesh.scale.x *= type.width;
      parent.add(mesh);
      if (collide) {
        mesh.userData.titanBody = true;
        colliders.push(mesh);
      }
      return mesh;
    }
    const ellipsoid = (p, m, pos, size, c = true) =>
      part(p, sphere, m, pos, size, c);
    const legs = [];
    for (const side of [-1, 1]) {
      const hip = new T.Group(),
        knee = new T.Group();
      hip.name = side < 0 ? "titan-left-leg" : "titan-right-leg";
      hip.position.set(side * 3.3 * type.width, 22, 0);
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
      pivot.position.set(side * 8 * type.width, 39, 0);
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
    if (type.id === "brute") {
      for (const side of [-1, 1])
        for (let i = 0; i < 3; i++)
          ellipsoid(
            root,
            bone,
            [side * (5.5 - i), 39 - i * 2.7, 3.8],
            [2.4, 1.3, 1.4],
          );
      head.scale.set(1.15, 0.85, 1.1);
    } else if (type.id === "runner") {
      head.scale.set(0.85, 1.18, 0.9);
      for (const side of [-1, 1])
        ellipsoid(head, dark, [side * 2.8, 6, -1], [1.1, 2.4, 1.6]);
    } else if (type.steam) {
      for (const side of [-1, 1])
        for (let i = 0; i < 5; i++)
          ellipsoid(root, bone, [side * 4, 28 + i * 2.3, 3.8], [3, 0.55, 0.9]);
    }
    root.scale.setScalar(scale);
    const direction = api.player.lookDirection(v());
    direction.y = 0;
    if (direction.lengthSq() < 0.01) direction.set(0, 0, -1);
    direction.normalize();
    const angle = spawnCount++ * 2.399963;
    direction.applyAxisAngle(up, angle);
    root.position
      .copy(api.player.position)
      .addScaledVector(direction, 75 + height * 0.35);
    // Repeated summons spread around the player instead of sharing one body.
    for (let attempt = 0; attempt < 12; attempt++) {
      if (
        !titans.some(
          (t) =>
            t.hp > 0 &&
            Math.hypot(
              t.root.position.x - root.position.x,
              t.root.position.z - root.position.z,
            ) <
              14 * (scale + t.scale),
        )
      )
        break;
      direction.applyAxisAngle(up, 0.6);
      root.position
        .copy(api.player.position)
        .addScaledVector(direction, 75 + height * 0.35 + attempt * 15);
    }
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
      type,
      height,
      scale,
      width: type.width,
      cuts: [],
      steamAt: 4 + Math.random() * 3,
      steamTime: 0,
      steamCloud: null,
      lastCrush: root.position.clone().addScalar(100),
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
    titans.push(boss);
    refreshSolids();
    roar();
    api.ui.showBanner(
      `${type.title}: ${Math.round(height)} м`,
      "Четыре прохода по затылку · T — ещё титан",
      6,
    );
  }

  function addCut() {
    const index = boss.cuts.length;
    const y = -0.65 + index * 0.43,
      span = Math.sqrt(1 - y * y) * 0.88;
    const points = [];
    for (let i = 0; i <= 12; i++) {
      const x = -span + (span * 2 * i) / 12;
      const yy = y + x * 0.09;
      points.push(
        new T.Vector3(
          x,
          yy,
          -Math.sqrt(Math.max(0.01, 1 - x * x - yy * yy)) - 0.04,
        ),
      );
    }
    const curve = new T.CatmullRomCurve3(points);
    const group = new T.Group();
    group.name = "titan-neck-cut";
    for (const [radius, color] of [
      [0.08, 0x2a0808],
      [0.033, 0xf16a52],
    ]) {
      const geometry = new T.TubeGeometry(curve, 12, radius, 5, false);
      const material = new T.MeshBasicMaterial({ color, transparent: true });
      boss.resources.push(geometry, material);
      group.add(new T.Mesh(geometry, material));
    }
    boss.nape.add(group);
    boss.cuts.push(group);
  }

  function steam(dt) {
    const s = boss;
    if (!s.type.steam) return;
    if (!s.steamCloud) {
      const geometry = new T.SphereGeometry(1, 8, 6);
      const material = new T.MeshLambertMaterial({
        color: 0xe9e6db,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const cloud = new T.InstancedMesh(geometry, material, 24);
      cloud.name = "titan-steam";
      cloud.frustumCulled = false;
      cloud.instanceMatrix.setUsage(T.DynamicDrawUsage);
      s.resources.push(geometry, material, cloud);
      cloud.visible = false;
      s.root.add(cloud);
      s.steamCloud = cloud;
    }
    if (s.time >= s.steamAt && s.steamTime <= 0) {
      s.steamTime = 3.5;
      s.steamHitAt = 0;
      s.steamAt = s.time + 10 + Math.random() * 5;
      api.audio?.burst?.({
        freq: 1800,
        gain: 0.35,
        dur: 2.5,
        type: "bandpass",
      });
      roar();
    }
    s.steamTime = Math.max(0, s.steamTime - dt);
    s.steamCloud.visible = s.steamTime > 0;
    if (!s.steamCloud.visible) return;
    const elapsed = 3.5 - s.steamTime;
    const puff = new T.Object3D();
    for (let i = 0; i < 24; i++) {
      const angle = i * 2.399963,
        level = 22 + (i % 6) * 5,
        phase = i / 24;
      const radius = 7 + elapsed * 5 + phase * 6;
      puff.position.set(
        Math.cos(angle) * radius,
        level + elapsed * 4,
        Math.sin(angle) * radius,
      );
      puff.scale.setScalar(2.5 + elapsed * 2 + phase * 2);
      puff.updateMatrix();
      s.steamCloud.setMatrixAt(i, puff.matrix);
    }
    s.steamCloud.instanceMatrix.needsUpdate = true;
    s.steamCloud.material.opacity = Math.min(
      0.35,
      elapsed * 0.5,
      s.steamTime * 0.3,
    );
    const offset = api.player.position
      .clone()
      .sub(s.root.position)
      .addScaledVector(up, -32 * s.scale);
    if (
      elapsed > 0.8 &&
      s.time >= s.steamHitAt &&
      offset.length() < 30 * s.scale
    ) {
      s.steamHitAt = s.time + 0.8;
      offset.y = 0;
      if (offset.lengthSq() < 0.01) offset.set(1, 0, 0);
      offset.normalize().multiplyScalar(15);
      offset.y = 7;
      api.player.applyImpulse(offset);
    }
  }

  function damage(amount, source = "blade") {
    if (!boss || boss.hp <= 0) return;
    boss.hp = Math.max(0, boss.hp - amount);
    boss.lastHit = boss.time;
    boss.root.userData.hits = 4 - boss.hp;
    if (source === "blade") {
      addCut();
      api.audio?.burst?.({
        freq: 2200,
        gain: 0.22,
        dur: 0.15,
        type: "bandpass",
      });
    }
    roar(true);
    if (!boss.hp) {
      releaseAnchors();
      // Remove collision before the falling animation.
      for (const mesh of boss.colliders) world.raw?.collision?.removeMesh(mesh);
      boss.attack = null;
      api.ui.showBanner("Титан повержен!", "Затылок уничтожен", 5);
    }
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

  const buildings = new Set(),
    debris = [];
  let crushBudget = 2;

  function area(poly) {
    let sum = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i],
        b = poly[(i + 1) % poly.length];
      sum += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(sum) * 0.5;
  }

  function footprint(spec) {
    const outer = spec.outer.map((p) => new T.Vector2(...p));
    const holes = (spec.holes || []).map((r) =>
      r.map((p) => new T.Vector2(...p)),
    );
    const faces = T.ShapeUtils.triangulateShape(outer, holes);
    const points = [...outer, ...holes.flat()];
    return faces.map((face) => face.map((i) => [points[i].x, points[i].y]));
  }

  function clipHalf(poly, a, b, inside) {
    const result = [];
    const side = (p) =>
      (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i],
        q = poly[(i + 1) % poly.length],
        sp = side(p),
        sq = side(q);
      const pin = inside ? sp >= -1e-8 : sp <= 1e-8,
        qin = inside ? sq >= -1e-8 : sq <= 1e-8;
      if (pin) result.push(p);
      if (pin !== qin) {
        const t = sp / (sp - sq);
        result.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
    return result;
  }

  function subtract(poly, cutter) {
    let rest = poly;
    const kept = [];
    for (let i = 0; i < cutter.length && rest.length >= 3; i++) {
      const a = cutter[i],
        b = cutter[(i + 1) % cutter.length];
      const outside = clipHalf(rest, a, b, false);
      if (outside.length >= 3 && area(outside) > 0.001) kept.push(outside);
      rest = clipHalf(rest, a, b, true);
    }
    return {
      kept,
      removed: rest.length >= 3 && area(rest) > 0.001 ? [rest] : [],
    };
  }

  function removeRemnant(record, final = false) {
    if (record.mesh) {
      world?.raw?.collision?.removeMesh(record.mesh);
      record.mesh.removeFromParent();
      record.mesh.geometry.dispose();
      record.mesh = null;
    }
    if (final) {
      record.material?.dispose();
      buildings.delete(record);
    }
  }

  function rebuildRemnant(record) {
    removeRemnant(record);
    const positions = [],
      normals = [];
    for (const poly of record.parts) {
      const shape = new T.Shape(poly.map(([x, z]) => new T.Vector2(x, -z)));
      const geo = new T.ExtrudeGeometry(shape, {
        depth: record.spec.top - record.spec.base,
        bevelEnabled: false,
        steps: 1,
      });
      geo.rotateX(-Math.PI / 2);
      geo.translate(0, record.spec.base, 0);
      positions.push(...geo.attributes.position.array);
      normals.push(...geo.attributes.normal.array);
      geo.dispose();
    }
    const geometry = new T.BufferGeometry();
    geometry.setAttribute(
      "position",
      new T.Float32BufferAttribute(positions, 3),
    );
    geometry.setAttribute("normal", new T.Float32BufferAttribute(normals, 3));
    geometry.computeBoundingSphere();
    record.material ||= new T.MeshLambertMaterial({
      color: record.spec.color ?? 0x99918a,
    });
    const mesh = new T.Mesh(geometry, record.material);
    mesh.name = "titan-building-remnant";
    mesh.userData = {
      identity: true,
      originalArea: record.originalArea,
      remainingArea: record.parts.reduce((sum, p) => sum + area(p), 0),
    };
    world.group.add(mesh);
    mesh.updateMatrixWorld(true);
    world.raw?.collision?.addMesh(mesh);
    record.mesh = mesh;
  }

  function rubble(parts, spec, cx, cz) {
    if (!parts.length) return;
    const chunks = [];
    for (const poly of parts) {
      const count = Math.min(32, Math.max(3, Math.ceil(area(poly) / 5)));
      const cxp = poly.reduce((n, p) => n + p[0], 0) / poly.length,
        czp = poly.reduce((n, p) => n + p[1], 0) / poly.length;
      for (let i = 0; i < count && chunks.length < 240; i++) {
        const edge = poly[i % poly.length];
        const mix = Math.random();
        const x = T.MathUtils.lerp(cxp, edge[0], mix),
          z = T.MathUtils.lerp(czp, edge[1], mix);
        const angle = Math.atan2(z - cz, x - cx) + (Math.random() - 0.5);
        const speed = 4 + Math.random() * 12;
        chunks.push({
          position: new T.Vector3(
            x,
            T.MathUtils.lerp(spec.base, spec.top, Math.random()),
            z,
          ),
          velocity: new T.Vector3(
            Math.cos(angle) * speed,
            4 + Math.random() * 10,
            Math.sin(angle) * speed,
          ),
          size: new T.Vector3(
            1 + Math.random() * 3,
            0.4 + Math.random() * 1.5,
            1 + Math.random() * 3,
          ),
          spin: Math.random() * 3,
          angle: Math.random() * 6,
          settled: false,
        });
      }
    }
    if (!chunks.length) return;
    const geometry = new T.BoxGeometry(1, 1, 1),
      material = new T.MeshLambertMaterial({ color: spec.color ?? 0x90867b });
    const mesh = new T.InstancedMesh(geometry, material, chunks.length);
    mesh.name = "titan-building-rubble";
    mesh.frustumCulled = false;
    const dustGeo = new T.SphereGeometry(1, 8, 6),
      dustMat = new T.MeshBasicMaterial({
        color: 0xb8ab94,
        transparent: true,
        opacity: 0.25,
        depthWrite: false,
      });
    const dust = new T.Mesh(dustGeo, dustMat);
    dust.position.set(cx, spec.base + 2, cz);
    dust.scale.set(3, 2, 3);
    world.group.add(mesh, dust);
    const effect = {
      mesh,
      chunks,
      dust,
      time: 0,
      dispose() {
        mesh.removeFromParent();
        dust.removeFromParent();
        mesh.dispose();
        geometry.dispose();
        material.dispose();
        dustGeo.dispose();
        dustMat.dispose();
      },
    };
    debris.push(effect);
    if (debris.length > 24) debris.shift().dispose();
    updateDebris(0);
  }

  function updateDebris(dt) {
    const dummy = new T.Object3D();
    for (const effect of debris) {
      effect.time += dt;
      effect.chunks.forEach((f, i) => {
        if (!f.settled) {
          f.velocity.y -= 9.81 * dt;
          f.position.addScaledVector(f.velocity, dt);
          f.angle += f.spin * dt;
          const floor =
            world.heightAt(f.position.x, f.position.z) + f.size.y / 2;
          if (f.position.y <= floor) {
            f.position.y = floor;
            f.velocity.set(0, 0, 0);
            f.settled = true;
          }
        }
        dummy.position.copy(f.position);
        dummy.scale.copy(f.size);
        dummy.rotation.set(f.angle * 0.3, f.angle, 0);
        dummy.updateMatrix();
        effect.mesh.setMatrixAt(i, dummy.matrix);
      });
      effect.mesh.instanceMatrix.needsUpdate = true;
      effect.dust.visible = effect.time < 4;
      effect.dust.scale.set(
        3 + effect.time * 4,
        2 + effect.time * 2,
        3 + effect.time * 4,
      );
      effect.dust.material.opacity = Math.max(0, 0.3 - effect.time * 0.075);
    }
  }

  function damageBuilding(record, cx, cz, radius) {
    const b = record.bounds;
    if (
      b &&
      (b.minX > cx + radius ||
        b.maxX < cx - radius ||
        b.minZ > cz + radius ||
        b.maxZ < cz - radius)
    )
      return false;
    const cutter = Array.from({ length: 12 }, (_, i) => [
      cx + Math.cos((i * Math.PI) / 6) * radius,
      cz + Math.sin((i * Math.PI) / 6) * radius,
    ]);
    const next = [],
      broken = [];
    for (const part of record.parts) {
      const result = subtract(part, cutter);
      next.push(...result.kept);
      broken.push(...result.removed);
    }
    const removedArea = broken.reduce((sum, p) => sum + area(p), 0);
    if (removedArea < 0.01) return false;
    const remaining = next.reduce((sum, p) => sum + area(p), 0);
    if (remaining <= record.originalArea * 0.5) {
      rubble(record.parts, record.spec, cx, cz);
      removeRemnant(record, true);
    } else {
      record.parts = next;
      rebuildRemnant(record);
      rubble(broken, record.spec, cx, cz);
    }
    api.audio?.burst?.({ freq: 110, gain: 0.3, dur: 0.65, type: "lowpass" });
    return true;
  }

  function crush(s, forward) {
    if (!world.removeBuildingsInRadius || crushBudget <= 0) return;
    if (s.root.position.distanceTo(s.lastCrush) < 2 * s.scale) return;
    crushBudget--;
    s.lastCrush.copy(s.root.position);
    const point = s.root.position.clone().addScaledVector(forward, 4 * s.scale);
    const radius = 10 * s.scale * s.width;
    let removed = world.removeBuildingsInRadius(point.x, point.z, radius);
    // The host tests only building vertices/centroids. Long walls can miss a
    // small query, so probe the nearby block when a ray detects such a wall.
    if (!removed?.specs?.length && world.raw?.collision?.raycast) {
      const origin = point.clone();
      origin.y += 10 * s.scale;
      const hit = withoutTitan(() =>
        world.raw.collision.raycast(origin, forward, radius),
      );
      if (hit && !hit.object?.userData?.remainingArea)
        removed = world.removeBuildingsInRadius(
          point.x,
          point.z,
          Math.max(70, radius * 3),
        );
    }
    const newRecords = [];
    for (const spec of removed?.specs || []) {
      const parts = footprint(spec);
      const record = {
        spec,
        parts,
        originalArea: parts.reduce((sum, p) => sum + area(p), 0),
        mesh: null,
        material: null,
        bounds: {
          minX: Math.min(...spec.outer.map((p) => p[0])),
          maxX: Math.max(...spec.outer.map((p) => p[0])),
          minZ: Math.min(...spec.outer.map((p) => p[1])),
          maxZ: Math.max(...spec.outer.map((p) => p[1])),
        },
      };
      if (!record.originalArea || spec.top <= spec.base) continue;
      buildings.add(record);
      newRecords.push(record);
    }
    // Removed materials belong to Skystreet's cache; only dispose geometries.
    const geometries = new Set();
    removed?.mesh?.traverse((o) => {
      if (o.geometry) geometries.add(o.geometry);
    });
    for (const geometry of geometries) geometry.dispose();
    for (const record of [...buildings]) {
      const center = record.spec.base;
      const overlapsHeight =
        center <= s.root.position.y + s.height &&
        record.spec.top >= s.root.position.y;
      const changed =
        overlapsHeight && damageBuilding(record, point.x, point.z, radius);
      if (!changed && newRecords.includes(record)) rebuildRemnant(record);
    }
  }

  function clearBuildings() {
    for (const record of [...buildings]) removeRemnant(record, true);
    for (const effect of debris) effect.dispose();
    debris.length = 0;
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
      distance > 20 * s.scale && Math.abs(delta) < 0.8
        ? Math.min(
            4.5 * s.type.speed * Math.sqrt(s.scale),
            (distance - 20 * s.scale) * 0.35,
          )
        : 0;
    if (s.attack) speed *= 0.25;
    const candidate = s.root.position
      .clone()
      .addScaledVector(forward, speed * dt);
    const bounds = world.bounds;
    if (
      bounds &&
      (candidate.x < bounds.minX + 16 * s.scale ||
        candidate.x > bounds.maxX - 16 * s.scale ||
        candidate.z < bounds.minZ + 16 * s.scale ||
        candidate.z > bounds.maxZ - 16 * s.scale)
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
    if (
      speed &&
      !world.removeBuildingsInRadius &&
      world.raw?.collision?.raycast
    ) {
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
    if (speed) crush(s, forward);
    s.root.position.addScaledVector(forward, speed * dt);
    s.root.position.y = world.heightAt(s.root.position.x, s.root.position.z);
    s.walking = T.MathUtils.damp(s.walking, speed / 4.5, 5, dt);
    s.stride += (speed * dt) / (4 * s.scale);
    for (const leg of s.legs) {
      const phase = s.stride + (leg.side < 0 ? 0 : Math.PI);
      leg.hip.rotation.x = Math.sin(phase) * 0.28 * s.walking;
      leg.knee.rotation.x = Math.max(0, -Math.cos(phase)) * 0.45 * s.walking;
      leg.hip.position.y = 22;
      s.root.updateMatrixWorld(true);
      const bottom = leg.foot.localToWorld(new T.Vector3(0, -1, 0));
      const lift = Math.max(0, Math.cos(phase)) * 0.8 * s.walking;
      leg.hip.position.y += clamp(
        (world.heightAt(bottom.x, bottom.z) + lift - bottom.y) / s.scale,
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
      Math.atan2(relative.y - 49 * s.scale, Math.max(10, distance)),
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
      player.distanceTo(s.root.position) < 70 * s.scale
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
    if (
      t >= 0.7 &&
      t <= 1.45 &&
      !a.hit &&
      nearest.distanceTo(player) < 5 * s.scale
    ) {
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
    const { x, y, z, radius } = event;
    if (![x, y, z, radius].every(Number.isFinite) || radius <= 0) return;
    for (const record of [...buildings])
      damageBuilding(record, x, z, radius + 15);
    for (const titan of titans) {
      if (titan.hp <= 0) continue;
      const closest = titan.root.position.clone();
      closest.y = clamp(y, closest.y, closest.y + titan.height);
      if (
        closest.distanceTo(new T.Vector3(x, y, z)) <=
        radius + 7 * titan.scale
      ) {
        boss = titan;
        damage(2, "himars");
      }
    }
  }

  function unload() {
    world?.group.removeEventListener("seaz-himars-impact", himars);
    for (const titan of [...titans]) {
      boss = titan;
      clear();
    }
    stopSounds();
    clearBuildings();
    sphereHistory = new WeakMap();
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
    if (!world || !Number.isFinite(dt) || dt <= 0) return;
    dt = Math.min(dt, 0.1);
    crushBudget = 2;
    updateDebris(dt);
    const steps = Math.ceil(dt / (1 / 90));
    for (let step = 0; step < steps; step++) {
      for (const titan of [...titans]) {
        boss = titan;
        const s = titan;
        s.time += dt / steps;
        if (s.hp <= 0) {
          s.death += dt / steps;
          s.root.rotation.x = (-Math.min(1, s.death / 3) * Math.PI) / 2;
          const fade = clamp(1 - (s.death - 5) / 5, 0, 1);
          s.root.traverse((o) => {
            if (o.material) o.material.opacity = fade;
          });
          s.root.updateMatrixWorld(true);
          if (s.death > 10) clear();
          continue;
        }
        captureAnchors();
        locomotion(dt / steps);
        attack();
        steam(dt / steps);
        refreshSolids();
        moveAnchors();
      }
      if (titans.some((t) => t.hp > 0)) pushPlayer();
    }
    for (const titan of titans) {
      boss = titan;
      if (titan.hp <= 0) continue;
      blades(dt);
      if (titan.time >= titan.roarAt) {
        roar();
        titan.roarAt = titan.time + 7 + Math.random() * 4;
      }
    }
  });
}

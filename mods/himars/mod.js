// HIMARS: режим разведывательного БПЛА, управляемое наведение и удар по зданию.
// Управление: H — открыть дрон, WASD — переместить точку, Space — пуск, Esc — выход.
export function activate(api) {
  const T = api.THREE;
  const root = new T.Group();
  root.name = "himars-strike";
  const geometries = [],
    materials = [];
  let world = null;
  let state = null;
  let xrSession = null;
  let explosionBuffer = null;
  let explosionLoading = null;
  const soundNodes = new Set();

  function prepareExplosionSound() {
    const ctx = api.audio?.ctx;
    if (!ctx || explosionBuffer || explosionLoading || !api.readBytes) return;
    explosionLoading = api
      .readBytes("audio/explosion.wav")
      .then((bytes) => ctx.decodeAudioData(bytes.slice().buffer))
      .then((buffer) => {
        explosionBuffer = buffer;
      })
      .catch(() => {
        /* Keep synthesized blast available if decoding fails. */
      })
      .finally(() => {
        explosionLoading = null;
      });
  }

  function stopSounds() {
    for (const node of soundNodes) {
      try {
        node.stop?.();
      } catch {
        /* Source already ended. */
      }
      node.disconnect();
    }
    soundNodes.clear();
  }

  function playIncoming() {
    const ctx = api.audio?.ctx,
      bus = api.audio?.sfxBus;
    if (!ctx || !bus || !api.audio.noise) return;
    const start = ctx.currentTime;
    const source = ctx.createBufferSource();
    source.buffer = api.audio.noise;
    source.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.Q.value = 1.2;
    filter.frequency.setValueAtTime(1700, start);
    filter.frequency.exponentialRampToValueAtTime(240, start + 3.2);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.exponentialRampToValueAtTime(0.45, start + 3.05);
    gain.gain.exponentialRampToValueAtTime(0.001, start + 3.22);
    source.connect(filter).connect(gain).connect(bus);
    for (const node of [source, filter, gain]) soundNodes.add(node);
    source.onended = () => {
      for (const node of [source, filter, gain]) {
        node.disconnect();
        soundNodes.delete(node);
      }
    };
    source.start();
    source.stop(start + 3.25);
  }
  const aftermaths = [];

  function clearAftermaths() {
    for (const effect of aftermaths) effect.dispose();
    aftermaths.length = 0;
  }

  function createAftermath(specs, cx, cz) {
    const group = new T.Group();
    group.name = "himars-ruins";
    world.group.add(group);
    const resources = [];
    const own = (resource) => {
      resources.push(resource);
      return resource;
    };
    const fragments = [];
    // Sample actual building walls and floors, retaining their pre-impact positions.
    for (const spec of specs) {
      const ring = spec.outer || [];
      const height = Math.max(3, spec.top - spec.base);
      for (let edge = 0; edge < ring.length && fragments.length < 800; edge++) {
        const a = ring[edge],
          b = ring[(edge + 1) % ring.length];
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const columns = Math.max(1, Math.ceil(length / 5));
        const rows = Math.min(6, Math.ceil(height / 5));
        for (let row = 0; row < rows; row++)
          for (let col = 0; col < columns && fragments.length < 800; col++) {
            const x = T.MathUtils.lerp(a[0], b[0], (col + 0.5) / columns);
            const z = T.MathUtils.lerp(a[1], b[1], (col + 0.5) / columns);
            const angle =
              Math.atan2(z - cz, x - cx) + (Math.random() - 0.5) * 0.8;
            const speed = 12 + Math.random() * 32;
            const size = new T.Vector3(
              (length / columns) * 0.94,
              (height / rows) * 0.85,
              0.6 + Math.random() * 0.8,
            );
            // Every third fragment represents a heavy floor slab rather than a facade.
            if (fragments.length % 3 === 0)
              size.set(Math.max(2, size.x), 0.5, 3 + Math.random() * 5);
            fragments.push({
              x,
              z,
              y: spec.base + ((row + 0.5) * height) / rows,
              vx: Math.cos(angle) * speed,
              vz: Math.sin(angle) * speed,
              vy: 8 + Math.random() * 22,
              size,
              angle: Math.atan2(b[1] - a[1], b[0] - a[0]),
              spin: (Math.random() - 0.5) * 4,
              delay: Math.hypot(x - cx, z - cz) / 240,
              color: spec.color ?? 0x77716b,
            });
          }
      }
    }
    const geometry = own(new T.BoxGeometry(1, 1, 1));
    const corners = geometry.attributes.position;
    for (let i = 0; i < corners.count; i++) {
      const x = corners.getX(i),
        y = corners.getY(i),
        z = corners.getZ(i);
      const chip = Math.sin(x * 17 + y * 31 + z * 13) * 0.14;
      corners.setXYZ(i, x + chip, y + chip * 0.7, z - chip * 0.5);
    }
    geometry.computeVertexNormals();
    const material = own(new T.MeshLambertMaterial({ color: 0xb1a79a }));
    const rubble = new T.InstancedMesh(geometry, material, fragments.length);
    own(rubble);
    rubble.frustumCulled = false;
    rubble.name = "himars-building-fragments";
    group.add(rubble);
    const dummy = new T.Object3D();
    fragments.forEach((f, i) =>
      rubble.setColorAt(
        i,
        new T.Color(f.color).lerp(new T.Color(0x302a25), 0.42),
      ),
    );
    // Terrain-conforming scorch with a torn perimeter and raised, irregular ejecta ridge.
    const positions = [],
      colors = [],
      indices = [];
    const segments = 96,
      rings = 12;
    for (let r = 0; r <= rings; r++)
      for (let j = 0; j <= segments; j++) {
        const a = (j / segments) * Math.PI * 2;
        const noise =
          1 +
          0.1 * Math.sin(a * 7) +
          0.07 * Math.sin(a * 13 + 1.4) +
          0.04 * Math.sin(a * 23);
        const radius = (r / rings) * 135 * noise;
        const x = cx + Math.cos(a) * radius,
          z = cz + Math.sin(a) * radius;
        const ridge =
          Math.exp(-Math.pow((radius - 38) / 12, 2)) *
          (1.5 + Math.sin(a * 17) * 0.9);
        positions.push(x, ground(x, z) + 0.14 + ridge, z);
        const c = new T.Color().setHSL(
          0.07,
          0.12,
          0.045 + (0.12 * r) / rings + Math.random() * 0.035,
        );
        colors.push(c.r, c.g, c.b);
        if (r < rings && j < segments) {
          const i = r * (segments + 1) + j;
          indices.push(
            i,
            i + segments + 1,
            i + 1,
            i + 1,
            i + segments + 1,
            i + segments + 2,
          );
        }
      }
    const scorchGeometry = own(new T.BufferGeometry());
    scorchGeometry.setAttribute(
      "position",
      new T.Float32BufferAttribute(positions, 3),
    );
    scorchGeometry.setAttribute(
      "color",
      new T.Float32BufferAttribute(colors, 3),
    );
    scorchGeometry.setIndex(indices);
    scorchGeometry.computeVertexNormals();
    group.add(
      new T.Mesh(
        scorchGeometry,
        own(
          new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide }),
        ),
      ),
    );
    const cloudGeometry = own(new T.IcosahedronGeometry(1, 2));
    const vertices = cloudGeometry.attributes.position;
    for (let i = 0; i < vertices.count; i++) {
      const scale = 0.8 + Math.random() * 0.4;
      vertices.setXYZ(
        i,
        vertices.getX(i) * scale,
        vertices.getY(i) * scale,
        vertices.getZ(i) * scale,
      );
    }
    cloudGeometry.computeVertexNormals();
    const smokeMaterial = own(
      new T.MeshLambertMaterial({
        color: 0x242322,
        transparent: true,
        opacity: 0.88,
        depthWrite: false,
      }),
    );
    const fireMaterial = own(
      new T.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { time: { value: 0 }, heat: { value: 1 } },
        vertexShader: `varying vec3 p; uniform float time;
        void main(){p=position;vec3 v=position;
          v.xz*=1.0+.12*sin(position.y*9.0+time*11.0);
          gl_Position=projectionMatrix*modelViewMatrix*vec4(v,1.0);}`,
        fragmentShader: `varying vec3 p; uniform float time; uniform float heat;
        void main(){float n=sin(p.x*12.0+time*8.0)*sin(p.z*11.0-time*5.0)*sin(p.y*8.0-time*13.0);
          float h=clamp((p.y+1.0)*.5+n*.18,0.0,1.0);
          vec3 color=mix(vec3(1.0,.88,.25),vec3(1.0,.12,.005),h);
          float alpha=(1.0-smoothstep(.35,1.05,h))*(.75+n*.2)*heat;
          gl_FragColor=vec4(color,alpha);}`,
      }),
    );
    const smoke = [],
      flames = [];
    for (let i = 0; i < 48; i++) {
      const puff = new T.Mesh(cloudGeometry, smokeMaterial);
      group.add(puff);
      smoke.push({
        mesh: puff,
        phase: i / 48,
        angle: Math.random() * Math.PI * 2,
        radius: Math.random() * 55,
      });
    }
    for (let i = 0; i < 24; i++) {
      const flame = new T.Mesh(cloudGeometry, fireMaterial);
      group.add(flame);
      flames.push({
        mesh: flame,
        phase: Math.random(),
        x: cx + (Math.random() - 0.5) * 85,
        z: cz + (Math.random() - 0.5) * 85,
      });
    }
    let time = 0;
    const update = (dt) => {
      time += dt;
      fragments.forEach((f, i) => {
        const t = Math.max(0, time - f.delay);
        const flight =
          (f.vy +
            Math.sqrt(
              f.vy * f.vy + 19.6 * Math.max(0, f.y - ground(f.x, f.z)),
            )) /
          9.8;
        const u = Math.min(t, flight);
        const x = f.x + f.vx * u,
          z = f.z + f.vz * u;
        dummy.position.set(
          x,
          Math.max(ground(x, z) + f.size.y * 0.5, f.y + f.vy * u - 4.9 * u * u),
          z,
        );
        dummy.rotation.set(
          f.spin * u,
          f.angle + f.spin * u * 0.4,
          f.spin * u * 0.6,
        );
        dummy.scale.copy(f.size);
        dummy.updateMatrix();
        rubble.setMatrixAt(i, dummy.matrix);
      });
      rubble.instanceMatrix.needsUpdate = true;
      smokeMaterial.opacity =
        0.88 * Math.max(0, 1 - Math.max(0, time - 45) / 30);
      for (const puff of smoke) {
        const u = (time * 0.035 + puff.phase) % 1;
        const x = cx + Math.cos(puff.angle) * puff.radius + u * 70,
          z = cz + Math.sin(puff.angle) * puff.radius + u * 30;
        puff.mesh.position.set(x, ground(cx, cz) + 8 + u * 190, z);
        puff.mesh.scale.setScalar((9 + u * 30) * Math.sin(Math.PI * u) ** 0.35);
        puff.mesh.rotation.y = time * 0.08 + puff.phase * 6;
      }
      fireMaterial.uniforms.time.value = time;
      fireMaterial.uniforms.heat.value = Math.max(0, 1 - time / 40);
      for (const flame of flames) {
        const pulse = 0.7 + 0.3 * Math.sin(time * 8 + flame.phase * 20);
        flame.mesh.position.set(flame.x, ground(flame.x, flame.z) + 8, flame.z);
        flame.mesh.scale.set(
          4 * pulse,
          (12 + flame.phase * 15) * pulse,
          4 * pulse,
        );
        flame.mesh.visible = time < 40;
      }
    };
    const effect = {
      group,
      update,
      dispose() {
        group.removeFromParent();
        for (const resource of resources) resource.dispose();
      },
    };
    update(0);
    aftermaths.push(effect);
    if (aftermaths.length > 4) aftermaths.shift().dispose();
  }
  const keys = new Set();
  const v = new T.Vector3(),
    v2 = new T.Vector3(),
    q = new T.Quaternion();
  const camera = api.raw.camera;

  function restoreView() {
    if (!state?.view) return;
    const saved = state.view;
    if (state.sim && state.sim.step === state.frozenStep)
      state.sim.step = state.originalStep;
    if (state.sim && state.bodyPosition) {
      state.sim.player.pos.copy(state.bodyPosition);
      state.sim.player.vel.set(0, 0, 0);
    }
    for (const [object, visible] of state.hiddenObjects || [])
      object.visible = visible;
    camera.position.copy(saved.position);
    camera.quaternion.copy(saved.quaternion);
    camera.fov = saved.fov;
    if (camera.parent && saved.rigPosition) {
      camera.parent.position.copy(saved.rigPosition);
      camera.parent.quaternion.copy(saved.rigQuaternion);
    }
    camera.updateProjectionMatrix();
    camera.updateWorldMatrix(true, false);
    state.view = null;
    state.interference.mesh.visible = false;
    state.interference.hud.visible = false;
  }

  function placeDroneView() {
    if (api.raw.renderer.xr.isPresenting && camera.parent) {
      // WebXR owns the headset pose; move its parent, never the tracked camera.
      const rig = camera.parent;
      rig.quaternion.copy(state.droneOrientation);
      rig.updateWorldMatrix(true, true);
      const offset = state.dronePosition
        .clone()
        .sub(camera.getWorldPosition(new T.Vector3()));
      rig.position.add(offset);
      rig.updateWorldMatrix(true, true);
    } else {
      camera.position.copy(state.dronePosition);
      camera.parent?.worldToLocal(camera.position);
    }
  }

  function mat(opts) {
    const { emissive, ...basicOptions } = opts;
    const m = new T.MeshBasicMaterial(basicOptions);
    materials.push(m);
    return m;
  }
  function mesh(g, m) {
    geometries.push(g);
    return new T.Mesh(g, m);
  }
  function lines(g, m) {
    geometries.push(g);
    return new T.LineSegments(g, m);
  }
  function dispose() {
    stopSounds();
    restoreView();
    if (state?.interference?.mesh) state.interference.mesh.removeFromParent();
    if (state?.interference?.hud) state.interference.hud.removeFromParent();
    if (xrSession) {
      xrSession.removeEventListener("selectstart", xrSelect);
      xrSession.removeEventListener("squeezestart", xrSelect);
      xrSession = null;
    }
    root.removeFromParent();
    root.clear();
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    geometries.length = materials.length = 0;
    state = null;
  }
  function ground(x, z) {
    return world?.heightAt(x, z) ?? world?.baseHeightAt(x, z) ?? 0;
  }
  function clampTarget(x, z) {
    const b = world?.bounds;
    if (!b) return [x, z];
    const pad = 24;
    return [
      T.MathUtils.clamp(x, b.minX + pad, b.maxX - pad),
      T.MathUtils.clamp(z, b.minZ + pad, b.maxZ - pad),
    ];
  }
  function addReticle() {
    const group = new T.Group();
    const ring = mesh(
      new T.RingGeometry(8, 8.6, 48),
      mat({
        color: 0xffc72c,
        transparent: true,
        opacity: 0.9,
        side: T.DoubleSide,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    group.add(ring);
    const cross = lines(
      new T.BufferGeometry(),
      mat({ color: 0xffef76, transparent: true, opacity: 0.9 }),
    );
    const p = new Float32Array([-14, 0, 0, 14, 0, 0, 0, 0, -14, 0, 0, 14]);
    cross.geometry.setAttribute("position", new T.BufferAttribute(p, 3));
    group.add(cross);
    root.add(group);
    return { group, ring };
  }
  function addInterference() {
    const geo = new T.SphereGeometry(0.22, 16, 8);
    const m = mat({
      color: 0x8ac7ff,
      transparent: true,
      opacity: 0,
      side: T.BackSide,
      depthTest: false,
      depthWrite: false,
      fog: false,
    });
    const s = mesh(geo, m);
    s.renderOrder = 20;
    s.frustumCulled = false;
    api.raw.camera.add(s);
    const hud = new T.Group();
    hud.name = "himars-drone-hud";
    hud.position.set(0, 0, -1.6);
    const lineMat = mat({
      color: 0xffd34e,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
      depthWrite: false,
    });
    const circle = mesh(new T.RingGeometry(0.105, 0.112, 48), lineMat);
    hud.add(circle);
    const cross = lines(new T.BufferGeometry(), lineMat);
    cross.geometry.setAttribute(
      "position",
      new T.BufferAttribute(
        new Float32Array([
          -0.22, 0, 0, -0.055, 0, 0, 0.055, 0, 0, 0.22, 0, 0, 0, -0.22, 0, 0,
          -0.055, 0, 0, 0.055, 0, 0, 0.22, 0,
        ]),
        3,
      ),
    );
    hud.add(cross);
    for (let i = 0; i < 7; i++) {
      const scan = mesh(
        new T.PlaneGeometry(1.7, 0.006),
        mat({
          color: 0x9bd5ff,
          transparent: true,
          opacity: 0.055,
          depthTest: false,
          depthWrite: false,
        }),
      );
      scan.position.y = 0.36 - i * 0.12;
      hud.add(scan);
    }
    hud.renderOrder = 21;
    api.raw.camera.add(hud);
    return { mesh: s, mat: m, hud };
  }
  function buildDrone() {
    const g = new T.Group();
    const body = mesh(
      new T.BoxGeometry(4, 0.45, 2.2),
      mat({ color: 0x202a38, emissive: 0x101827 }),
    );
    g.add(body);
    const lens = mesh(
      new T.SphereGeometry(0.46, 12, 8),
      mat({ color: 0x74d9ff, emissive: 0x184b65 }),
    );
    lens.position.set(0, -0.2, 1.25);
    g.add(lens);
    for (const x of [-2.7, 2.7])
      for (const z of [-1.25, 1.25]) {
        const arm = mesh(
          new T.CylinderGeometry(0.08, 0.08, 2.1, 8),
          mat({ color: 0x566579 }),
        );
        arm.rotation.z = Math.PI / 2;
        arm.position.set(x / 2, 0, z);
        g.add(arm);
        const rotor = mesh(
          new T.TorusGeometry(0.48, 0.045, 6, 16),
          mat({ color: 0x61d7ff, transparent: true, opacity: 0.7 }),
        );
        rotor.rotation.x = Math.PI / 2;
        rotor.position.set(x, z > 0 ? 0.25 : -0.25, z);
        g.add(rotor);
      }
    return g;
  }
  function buildRocket() {
    const g = new T.Group();
    const body = mesh(
      new T.CylinderGeometry(0.55, 0.7, 5.2, 12),
      mat({ color: 0x56616d, emissive: 0x11151c }),
    );
    body.rotation.z = Math.PI / 2;
    g.add(body);
    const nose = mesh(
      new T.ConeGeometry(0.58, 1.4, 12),
      mat({ color: 0xb8c1c8, emissive: 0x202830 }),
    );
    nose.rotation.z = -Math.PI / 2;
    nose.position.x = 3.25;
    g.add(nose);
    const finMat = mat({ color: 0xb7372f });
    for (const z of [-0.65, 0.65]) {
      const fin = mesh(new T.BoxGeometry(1.0, 0.12, 0.9), finMat);
      fin.position.set(-1.5, 0, z);
      g.add(fin);
    }
    const flame = mesh(
      new T.ConeGeometry(0.48, 2.8, 12),
      mat({
        color: 0xff9b32,
        transparent: true,
        opacity: 0.85,
        blending: T.AdditiveBlending,
      }),
    );
    flame.rotation.z = Math.PI / 2;
    flame.position.x = -3.3;
    g.add(flame);
    return { group: g, flame };
  }
  function buildExplosion(cx, cz, y) {
    const g = new T.Group();
    g.position.set(cx, y, cz);
    const core = mesh(
      new T.SphereGeometry(1, 24, 16),
      mat({
        color: 0xffe6a0,
        emissive: 0xff5d18,
        transparent: true,
        opacity: 1,
        blending: T.AdditiveBlending,
      }),
    );
    g.add(core);
    const fire = mesh(
      new T.SphereGeometry(1, 20, 12),
      mat({
        color: 0xff641e,
        emissive: 0xff1a00,
        transparent: true,
        opacity: 0.9,
        blending: T.AdditiveBlending,
      }),
    );
    fire.scale.set(1, 1.2, 1);
    g.add(fire);
    const shock = mesh(
      new T.RingGeometry(2, 2.5, 64),
      mat({
        color: 0xffd26d,
        transparent: true,
        opacity: 0.9,
        side: T.DoubleSide,
        blending: T.AdditiveBlending,
      }),
    );
    shock.rotation.x = -Math.PI / 2;
    g.add(shock);
    const smoke = mesh(
      new T.SphereGeometry(1, 16, 10),
      mat({ color: 0x3c4651, transparent: true, opacity: 0.45 }),
    );
    smoke.position.y = 8;
    smoke.scale.set(1.4, 2.4, 1.4);
    g.add(smoke);
    const debris = [];
    for (let i = 0; i < 34; i++) {
      const piece = mesh(
        new T.BoxGeometry(
          0.8 + Math.random() * 1.8,
          0.7 + Math.random() * 2.2,
          0.8 + Math.random() * 1.8,
        ),
        mat({ color: 0x59616a, transparent: true, opacity: 0.95 }),
      );
      piece.visible = false;
      piece.userData = {
        x: (Math.random() - 0.5) * 8,
        z: (Math.random() - 0.5) * 8,
        vx: (Math.random() - 0.5) * 30,
        vz: (Math.random() - 0.5) * 30,
        vy: 12 + Math.random() * 28,
        spin: Math.random() * 5,
      };
      g.add(piece);
      debris.push(piece);
    }
    g.visible = false;
    root.add(g);
    const clouds = [];
    const cloudGeometry = new T.SphereGeometry(1, 12, 8);
    geometries.push(cloudGeometry);
    for (let i = 0; i < 48; i++) {
      const angle = (i * Math.PI * 2) / 48;
      const cloud = new T.Mesh(
        cloudGeometry,
        mat({
          color: i < 24 ? 0xff8425 : 0x36322e,
          transparent: true,
          opacity: 0,
          depthWrite: false,
        }),
      );
      cloud.userData = {
        angle,
        radius: 12 + Math.random() * 20,
        lift: 12 + Math.random() * 25,
        hot: i < 24,
      };
      g.add(cloud);
      clouds.push(cloud);
    }
    const dust = mesh(
      new T.TorusGeometry(1, 0.16, 8, 64),
      mat({
        color: 0xab9577,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
      }),
    );
    dust.rotation.x = Math.PI / 2;
    dust.position.y = 3;
    g.add(dust);
    const light = new T.PointLight(0xff9d36, 0, 360, 1);
    light.position.y = 20;
    g.add(light);
    return { g, core, fire, shock, smoke, debris, clouds, dust, light };
  }
  function audioBlast() {
    const ctx = api.audio?.ctx,
      bus = api.audio?.sfxBus;
    if (ctx && bus && explosionBuffer) {
      const source = ctx.createBufferSource();
      source.buffer = explosionBuffer;
      const gain = ctx.createGain();
      gain.gain.value = 0.85;
      source.connect(gain).connect(bus);
      soundNodes.add(source);
      soundNodes.add(gain);
      source.onended = () => {
        source.disconnect();
        gain.disconnect();
        soundNodes.delete(source);
        soundNodes.delete(gain);
      };
      source.start();
    }
    api.audio?.burst?.({ freq: 120, gain: 0.8, dur: 1.6, type: "lowpass" });
    api.audio?.burst?.({ freq: 900, gain: 0.4, dur: 0.35, type: "bandpass" });
  }
  function startDrone() {
    if (!world || state) return;
    prepareExplosionSound();
    const angle = Math.random() * Math.PI * 2;
    const distance = 160 + Math.random() * 240;
    const p = api.player.position,
      [x, z] = clampTarget(
        p.x + Math.cos(angle) * distance,
        p.z + Math.sin(angle) * distance,
      );
    world.group.add(root);
    const ret = addReticle(),
      drone = buildDrone(),
      interference = addInterference();
    root.add(drone);
    const view = {
      position: camera.position.clone(),
      quaternion: camera.quaternion.clone(),
      fov: camera.fov,
      rigPosition: camera.parent?.position.clone(),
      rigQuaternion: camera.parent?.quaternion.clone(),
    };
    const dronePosition = new T.Vector3(
      x + 16,
      ground(x, z) + 180 + Math.random() * 80,
      z + 100,
    );
    const droneOrientation =
      camera.parent?.quaternion.clone() || new T.Quaternion();
    state = {
      mode: "drone",
      t: 0,
      x,
      z,
      ret,
      drone,
      interference,
      rocket: null,
      explosion: null,
      impact: false,
      view,
      dronePosition,
      droneOrientation,
    };
    const sim = api.raw.sim;
    if (sim) {
      state.sim = sim;
      state.bodyPosition = sim.player.pos.clone();
      state.originalStep = sim.step;
      state.frozenStep = () => {
        sim.player.pos.copy(state.bodyPosition);
        sim.player.vel.set(0, 0, 0);
      };
      sim.step = state.frozenStep;
    }
    const game = api.raw.game;
    state.hiddenObjects = [
      game?.cape?.mesh,
      game?.belt?.group,
      ...(game?.hands || []).map((h) => h.root),
      ...(game?.cables || []).map((c) => c.group),
    ]
      .filter(Boolean)
      .map((object) => [object, object.visible]);
    state.drone.visible = false;
    placeDroneView();
    api.ui.showBanner(
      "БПЛА HIMARS",
      "WASD — выбрать точку · Space — пуск · Esc — отмена",
      4,
    );
  }
  function launch() {
    if (!state || state.mode !== "drone") return;
    if (!state.targetValid) {
      api.ui.showBanner(
        "Нет цели",
        "Посмотри на землю или здание, затем нажми курок",
        2,
      );
      return;
    }
    state.mode = "flight";
    playIncoming();
    state.t = 0;
    state.rocket = buildRocket();
    root.add(state.rocket.group);
    state.explosion = buildExplosion(
      state.x,
      state.z,
      ground(state.x, state.z),
    );
    restoreView();
    state.ret.group.visible = false;
    state.drone.visible = false;
    api.ui.showBanner("HIMARS: ракета запущена", "Удар по отмеченной точке", 2);
    api.audio?.click?.(110, 0.2, 0.5);
  }
  function xrSelect() {
    if (state?.mode === "drone") launch();
  }
  function updateXrSession() {
    const session = api.raw.renderer?.xr?.getSession?.();
    if (session === xrSession) return;
    if (xrSession) {
      xrSession.removeEventListener("selectstart", xrSelect);
      xrSession.removeEventListener("squeezestart", xrSelect);
    }
    xrSession = session;
    if (xrSession) {
      xrSession.addEventListener("selectstart", xrSelect);
      xrSession.addEventListener("squeezestart", xrSelect);
    }
  }
  function finish() {
    dispose();
    api.ui.showBanner("Удар завершён", "Квартал поражён ракетой HIMARS", 2);
  }
  function input(e, on) {
    if (on) keys.add(e.code);
    else keys.delete(e.code);
    if (on && e.code === "Escape" && state) {
      e.preventDefault();
      dispose();
    }
    if (on && e.code === "Space" && state?.mode === "drone") {
      e.preventDefault();
      launch();
    }
  }
  const keyDown = (e) => input(e, true),
    keyUp = (e) => input(e, false);
  window.addEventListener("keydown", keyDown);
  window.addEventListener("keyup", keyUp);
  api.onWorldLoad((w) => {
    world = w;
  });
  api.onWorldUnload(() => {
    dispose();
    clearAftermaths();
  });
  api.onDispose(() => {
    dispose();
    clearAftermaths();
    window.removeEventListener("keydown", keyDown);
    window.removeEventListener("keyup", keyUp);
  });
  api.addAction({
    id: "himars-strike",
    label: "Удар HIMARS",
    icon: "my_location",
    key: "KeyH",
    run: startDrone,
  });
  api.onUpdate((dt) => {
    for (const effect of aftermaths) effect.update(dt);
    if (!state || !world) return;
    state.t += dt;
    updateXrSession();
    if (state.mode === "drone") {
      for (const [object] of state.hiddenObjects) object.visible = false;
      if (state.sim) {
        state.sim.player.pos.copy(state.bodyPosition);
        state.sim.player.vel.set(0, 0, 0);
      }
      const speed = dt * 90;
      let dx = 0,
        dz = 0;
      if (keys.has("KeyA") || keys.has("ArrowLeft")) dx -= speed;
      if (keys.has("KeyD") || keys.has("ArrowRight")) dx += speed;
      if (keys.has("KeyW") || keys.has("ArrowUp")) dz -= speed;
      if (keys.has("KeyS") || keys.has("ArrowDown")) dz += speed;
      const sources = api.raw.renderer.xr.getSession?.()?.inputSources || [];
      let sideways = dx / speed || 0,
        forward = -dz / speed || 0,
        climb = 0;
      for (const source of sources) {
        const axes = source.gamepad?.axes || [];
        const axis = (index) =>
          Math.abs(axes[index] || 0) > 0.15 ? axes[index] : 0;
        if (source.handedness === "left") {
          sideways += axis(2);
          forward -= axis(3);
        }
        if (source.handedness === "right") {
          state.droneOrientation.premultiply(
            new T.Quaternion().setFromAxisAngle(
              new T.Vector3(0, 1, 0),
              -axis(2) * dt * 1.3,
            ),
          );
          climb = -axis(3) * speed;
        }
      }
      placeDroneView();
      const direction = camera.getWorldDirection(new T.Vector3());
      direction.y = 0;
      if (direction.lengthSq() < 0.001) direction.set(0, 0, -1);
      direction.normalize();
      const right = new T.Vector3().crossVectors(
        direction,
        new T.Vector3(0, 1, 0),
      );
      state.dronePosition
        .addScaledVector(direction, forward * speed)
        .addScaledVector(right, sideways * speed);
      [state.dronePosition.x, state.dronePosition.z] = clampTarget(
        state.dronePosition.x,
        state.dronePosition.z,
      );
      state.dronePosition.y = Math.max(
        ground(state.dronePosition.x, state.dronePosition.z) + 35,
        state.dronePosition.y + climb,
      );
      // В VR точка наведения следует за направлением головы: смотри на нужный квартал.
      {
        placeDroneView();
        const aim = camera.getWorldDirection(v2).normalize();
        const origin = camera.getWorldPosition(new T.Vector3());
        const hit = world.raw?.collision?.raycast?.(origin, aim, 3000);
        state.targetValid = Boolean(hit?.point);
        state.ret.group.visible = state.targetValid;
        if (hit?.point)
          [state.x, state.z] = clampTarget(hit.point.x, hit.point.z);
      }
      const y = ground(state.x, state.z);
      state.ret.group.position.set(state.x, y + 0.6, state.z);
      state.drone.position.set(state.x, y + 85, state.z);
      state.drone.rotation.y += dt * 1.5;
      placeDroneView();
      state.interference.mat.opacity = 0.1 + 0.1 * Math.random();
      state.interference.mesh.visible = true;
      state.interference.hud.children.forEach((o, i) => {
        if (o.material)
          o.material.opacity = i < 2 ? 0.9 : 0.045 + Math.random() * 0.045;
      });
    } else if (state.mode === "flight") {
      const u = T.MathUtils.clamp(state.t / 3.2, 0, 1),
        y = ground(state.x, state.z);
      const sx = state.x - 220,
        sz = state.z - 150;
      const pos = new T.Vector3(
        T.MathUtils.lerp(sx, state.x, u),
        T.MathUtils.lerp(y + 130, y + 2, u * u) + Math.sin(u * Math.PI) * 90,
        T.MathUtils.lerp(sz, state.z, u),
      );
      state.rocket.group.position.copy(pos);
      v2.set(state.x - pos.x, y - pos.y, state.z - pos.z).normalize();
      q.setFromUnitVectors(new T.Vector3(1, 0, 0), v2);
      state.rocket.group.quaternion.copy(q);
      state.rocket.flame.scale.x = 0.8 + Math.random() * 0.4;
      if (u >= 1 && !state.impact) {
        state.mode = "explosion";
        state.impact = true;
        state.rocket.group.visible = false;
        state.explosion.g.visible = true;
        state.t = 0;
        // Shared scene event: optional enemy mods can receive blast damage.
        world.group.dispatchEvent({
          type: "seaz-himars-impact",
          x: state.x,
          y,
          z: state.z,
          radius: 90,
        });
        world.carveCrater({
          x: state.x,
          z: state.z,
          radius: 34,
          depth: 7,
          wallPower: 1.8,
        });
        world.removeTreesInRadius(state.x, state.z, 90);
        const removed = world.removeBuildingsInRadius(state.x, state.z, 105, {
          buildMesh: false,
        });
        createAftermath(removed.specs || [], state.x, state.z);
        removed.mesh?.traverse((o) => o.geometry?.dispose());
        audioBlast();
        api.ui.showBanner(
          "HIMARS: попадание",
          "Здания в зоне поражения разрушены",
          3,
        );
      }
    }
    if (state.impact) {
      const e = state.t,
        ex = state.explosion;
      ex.core.scale.setScalar(8 + e * 20);
      ex.fire.scale.setScalar(6 + e * 16);
      ex.shock.scale.setScalar(1 + e * 8);
      ex.smoke.scale.setScalar(1 + e * 1.5);
      ex.core.material.opacity = Math.max(0, 1 - e / 1.4);
      ex.fire.material.opacity = Math.max(0, 0.9 - e / 2);
      ex.shock.material.opacity = Math.max(0, 0.8 - e / 2.5);
      ex.smoke.material.opacity = Math.max(0, 0.45 - e / 5);
      ex.core.position.y = 10 + e * 10;
      ex.fire.position.y = 14 + e * 15;
      ex.smoke.position.y = 20 + e * 20;
      ex.smoke.scale.set(18 + e * 7, 24 + e * 12, 18 + e * 7);
      ex.smoke.material.opacity = Math.max(0, 0.65 * (1 - e / 8));
      ex.shock.position.y = 2;
      ex.shock.scale.setScalar(1 + e * 28);
      ex.dust.scale.set(8 + e * 32, 8 + e * 32, 5 + e * 3);
      ex.dust.material.opacity = Math.max(0, 0.7 * (1 - e / 5));
      ex.light.intensity = 140 * Math.exp(-e * 3);
      for (const cloud of ex.clouds) {
        const d = cloud.userData,
          spread = d.radius + e * (d.hot ? 10 : 17);
        cloud.position.set(
          Math.cos(d.angle) * spread,
          8 + e * d.lift,
          Math.sin(d.angle) * spread,
        );
        cloud.scale.setScalar(4 + Math.sqrt(e) * (d.hot ? 13 : 18));
        cloud.material.opacity = Math.max(
          0,
          (d.hot ? 0.85 : 0.5) * (1 - e / (d.hot ? 2.8 : 8)),
        );
        if (d.hot)
          cloud.material.color.setHSL(
            0.07 * (1 - Math.min(e / 3, 1)),
            1,
            Math.max(0.15, 0.55 - e * 0.14),
          );
      }
      if (e > 8) {
        finish();
        return;
      }
      for (const piece of ex.debris) {
        const d = piece.userData;
        piece.visible = e < 4.2;
        piece.position.set(
          d.x + d.vx * e,
          Math.max(1, d.vy * e - 5 * e * e),
          d.z + d.vz * e,
        );
        piece.rotation.set(e * d.spin, e * d.spin * 0.7, e * d.spin * 0.4);
        piece.material.opacity = Math.max(0, 0.95 - e / 4.2);
      }
    }
  });
}

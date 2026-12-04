// HIMARS: режим разведывательного БПЛА, управляемое наведение и удар по зданию.
// Управление: H — открыть дрон, WASD — переместить точку, Space — пуск, Esc — выход.
export function activate(api) {
  const T = api.THREE;
  const root = new T.Group();
  root.name = 'himars-strike';
  const geometries = [], materials = [];
  let world = null;
  let state = null;
  let xrSession = null;
  const keys = new Set();
  const v = new T.Vector3(), v2 = new T.Vector3(), q = new T.Quaternion();
  const down = new T.Vector3(0, -1, 0);

  function mat(opts) { const m = new T.MeshBasicMaterial(opts); materials.push(m); return m; }
  function mesh(g, m) { geometries.push(g); return new T.Mesh(g, m); }
  function dispose() {
    if (state?.interference?.mesh) state.interference.mesh.removeFromParent();
    if (state?.interference?.hud) state.interference.hud.removeFromParent();
    if (xrSession) { xrSession.removeEventListener('selectstart', xrSelect); xrSession.removeEventListener('squeezestart', xrSelect); xrSession = null; }
    if (state?.origFov) { api.raw.camera.fov = state.origFov; api.raw.camera.updateProjectionMatrix(); }
    root.removeFromParent();
    root.clear();
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    geometries.length = materials.length = 0;
    state = null;
  }
  function ground(x, z) { return world?.heightAt(x, z) ?? world?.baseHeightAt(x, z) ?? 0; }
  function clampTarget(x, z) {
    const b = world?.bounds; if (!b) return [x, z];
    const pad = 24;
    return [T.MathUtils.clamp(x, b.minX + pad, b.maxX - pad), T.MathUtils.clamp(z, b.minZ + pad, b.maxZ - pad)];
  }
  function addReticle() {
    const group = new T.Group();
    const ring = mesh(new T.RingGeometry(8, 8.6, 48), mat({color: 0xffc72c, transparent: true, opacity: .9, side: T.DoubleSide}));
    ring.rotation.x = -Math.PI / 2; group.add(ring);
    const cross = mesh(new T.BufferGeometry(), mat({color: 0xffef76, transparent: true, opacity: .9}));
    const p = new Float32Array([-14,0,0,14,0,0,0,0,-14,0,0,14]); cross.geometry.setAttribute('position', new T.BufferAttribute(p,3));
    cross.rotation.x = -Math.PI / 2; group.add(cross); root.add(group);
    return {group, ring};
  }
  function addInterference() {
    const geo = new T.SphereGeometry(.22, 16, 8);
    const m = mat({color: 0x8ac7ff, transparent: true, opacity: 0, side: T.BackSide, depthTest: false, depthWrite: false, fog: false});
    const s = mesh(geo, m); s.renderOrder = 20; s.frustumCulled = false; api.raw.camera.add(s);
    const hud = new T.Group(); hud.name = 'himars-drone-hud'; hud.position.set(0, 0, -1.6);
    const lineMat = mat({color:0xffd34e, transparent:true, opacity:.9, depthTest:false, depthWrite:false});
    const circle = mesh(new T.RingGeometry(.105,.112,48), lineMat); hud.add(circle);
    const cross = mesh(new T.BufferGeometry(), lineMat); cross.geometry.setAttribute('position', new T.BufferAttribute(new Float32Array([-.22,0,0,-.055,0,0,.055,0,0,.22,0,0,0,-.22,0,0,.055,0,0,.22]),3)); hud.add(cross);
    for (let i=0;i<7;i++) { const scan=mesh(new T.PlaneGeometry(1.7,.006), mat({color:0x9bd5ff,transparent:true,opacity:.055,depthTest:false,depthWrite:false})); scan.position.y=.36-i*.12; hud.add(scan); }
    hud.renderOrder=21; api.raw.camera.add(hud); return {mesh:s, mat:m, hud};
  }
  function buildDrone() {
    const g = new T.Group();
    const body = mesh(new T.BoxGeometry(4, .45, 2.2), mat({color:0x202a38, emissive:0x101827})); g.add(body);
    const lens = mesh(new T.SphereGeometry(.46, 12, 8), mat({color:0x74d9ff, emissive:0x184b65})); lens.position.set(0,-.2,1.25); g.add(lens);
    for (const x of [-2.7,2.7]) for (const z of [-1.25,1.25]) {
      const arm = mesh(new T.CylinderGeometry(.08,.08,2.1,8), mat({color:0x566579})); arm.rotation.z=Math.PI/2; arm.position.set(x/2,0,z); g.add(arm);
      const rotor = mesh(new T.TorusGeometry(.48,.045,6,16), mat({color:0x61d7ff, transparent:true, opacity:.7})); rotor.rotation.x=Math.PI/2; rotor.position.set(x,z>0?.25:-.25,z); g.add(rotor);
    }
    return g;
  }
  function buildRocket() {
    const g = new T.Group();
    const body = mesh(new T.CylinderGeometry(.55,.7,5.2,12), mat({color:0x56616d, emissive:0x11151c})); body.rotation.z=Math.PI/2; g.add(body);
    const nose = mesh(new T.ConeGeometry(.58,1.4,12), mat({color:0xb8c1c8, emissive:0x202830})); nose.rotation.z=-Math.PI/2; nose.position.x=3.25; g.add(nose);
    const finMat=mat({color:0xb7372f}); for(const z of [-.65,.65]){const fin=mesh(new T.BoxGeometry(1.0,.12,.9),finMat);fin.position.set(-1.5,0,z);g.add(fin);}
    const flame = mesh(new T.ConeGeometry(.48,2.8,12), mat({color:0xff9b32, transparent:true, opacity:.85, blending:T.AdditiveBlending})); flame.rotation.z=Math.PI/2; flame.position.x=-3.3; g.add(flame);
    return {group:g, flame};
  }
  function buildExplosion(cx, cz, y) {
    const g=new T.Group(); g.position.set(cx,y,cz);
    const core=mesh(new T.SphereGeometry(1,24,16),mat({color:0xffe6a0,emissive:0xff5d18,transparent:true,opacity:1,blending:T.AdditiveBlending})); g.add(core);
    const fire=mesh(new T.SphereGeometry(1,20,12),mat({color:0xff641e,emissive:0xff1a00,transparent:true,opacity:.9,blending:T.AdditiveBlending})); fire.scale.set(1,1.2,1); g.add(fire);
    const shock=mesh(new T.RingGeometry(2,2.5,64),mat({color:0xffd26d,transparent:true,opacity:.9,side:T.DoubleSide,blending:T.AdditiveBlending})); shock.rotation.x=-Math.PI/2; g.add(shock);
    const smoke=mesh(new T.SphereGeometry(1,16,10),mat({color:0x3c4651,transparent:true,opacity:.45})); smoke.position.y=8; smoke.scale.set(1.4,2.4,1.4); g.add(smoke);
    const debris=[];
    for(let i=0;i<34;i++) {
      const piece=mesh(new T.BoxGeometry(.8+Math.random()*1.8,.7+Math.random()*2.2,.8+Math.random()*1.8),mat({color:0x59616a,transparent:true,opacity:.95}));
      piece.visible=false; piece.userData={x:(Math.random()-.5)*8,z:(Math.random()-.5)*8,vx:(Math.random()-.5)*30,vz:(Math.random()-.5)*30,vy:12+Math.random()*28,spin:Math.random()*5}; g.add(piece); debris.push(piece);
    }
    g.visible=false; root.add(g); return {g,core,fire,shock,smoke,debris};
  }
  function audioBlast() { api.audio?.burst?.({freq:120,gain:.8,dur:1.6,type:'lowpass'}); api.audio?.burst?.({freq:900,gain:.4,dur:.35,type:'bandpass'}); }
  function startDrone() {
    if (!world || state) return;
    const p=api.player.position, [x,z]=clampTarget(p.x,p.z-100);
    world.group.add(root);
    const ret=addReticle(), drone=buildDrone(), interference=addInterference(); root.add(drone);
    state={mode:'drone',t:0,x,z,ret,drone,interference,rocket:null,explosion:null,impact:false,done:false,origFov:api.raw.camera.fov};
    api.ui.showBanner('БПЛА HIMARS','WASD — выбрать точку · Space — пуск · Esc — отмена',4);
  }
  function launch() {
    if (!state || state.mode!=='drone') return;
    state.mode='flight'; state.t=0; state.rocket=buildRocket(); root.add(state.rocket.group); state.explosion=buildExplosion(state.x,state.z,ground(state.x,state.z));
    state.ret.group.visible=false; state.drone.visible=false; api.ui.showBanner('HIMARS: ракета запущена','Удар по отмеченной точке',2); api.audio?.click?.(110, .2, .5);
  }
  function xrSelect() { if (state?.mode === 'drone') launch(); }
  function updateXrSession() {
    const session = api.raw.renderer?.xr?.getSession?.();
    if (session === xrSession) return;
    if (xrSession) { xrSession.removeEventListener('selectstart', xrSelect); xrSession.removeEventListener('squeezestart', xrSelect); }
    xrSession = session;
    if (xrSession) { xrSession.addEventListener('selectstart', xrSelect); xrSession.addEventListener('squeezestart', xrSelect); }
  }
  function finish() { dispose(); api.ui.showBanner('Удар завершён','Квартал поражён ракетой HIMARS',2); }
  function input(e, on) { if (on) keys.add(e.code); else keys.delete(e.code); if (on && e.code==='Escape' && state) { e.preventDefault(); dispose(); } if (on && e.code==='Space' && state?.mode==='drone') { e.preventDefault(); launch(); } }
  const keyDown=e=>input(e,true), keyUp=e=>input(e,false);
  window.addEventListener('keydown',keyDown); window.addEventListener('keyup',keyUp);
  api.onWorldLoad(w=>{world=w;}); api.onWorldUnload(()=>dispose()); api.onDispose(()=>{dispose(); window.removeEventListener('keydown',keyDown); window.removeEventListener('keyup',keyUp);});
  api.addAction({id:'himars-strike',label:'Удар HIMARS',icon:'my_location',key:'KeyH',run:startDrone});
  api.onUpdate(dt=>{
    if (!state || !world) return;
    state.t+=dt;
    updateXrSession();
    if (state.mode==='drone') {
      const speed=dt*90; let dx=0,dz=0; if(keys.has('KeyA')||keys.has('ArrowLeft'))dx-=speed; if(keys.has('KeyD')||keys.has('ArrowRight'))dx+=speed; if(keys.has('KeyW')||keys.has('ArrowUp'))dz-=speed; if(keys.has('KeyS')||keys.has('ArrowDown'))dz+=speed;
      // В VR точка наведения следует за направлением головы: смотри на нужный квартал.
      if (api.raw.renderer?.xr?.isPresenting) {
        const aim = api.player.lookDirection(v2).normalize();
        const hit = world.raw?.collision?.raycast?.(api.player.position, aim, 1800);
        if (hit?.point) [state.x,state.z]=clampTarget(hit.point.x,hit.point.z);
      }
      [state.x,state.z]=clampTarget(state.x+dx,state.z+dz); const y=ground(state.x,state.z); state.ret.group.position.set(state.x,y+.6,state.z); state.drone.position.set(state.x,y+85,state.z); state.drone.rotation.y+=dt*1.5;
      api.raw.camera.position.set(state.x+16,y+78,state.z+24); v.set(state.x,y,state.z); api.raw.camera.lookAt(v); api.raw.camera.fov=52; api.raw.camera.updateProjectionMatrix();
      state.interference.mat.opacity=.10+.10*Math.random(); state.interference.mesh.visible=true;
      state.interference.hud.children.forEach((o,i)=>{ if (o.material) o.material.opacity = i===0 ? .9 : (.045 + Math.random()*.045); });
    } else if (state.mode==='flight') {
      const u=T.MathUtils.clamp(state.t/3.2,0,1), y=ground(state.x,state.z); const sx=state.x-220, sz=state.z-150;
      const pos=new T.Vector3(T.MathUtils.lerp(sx,state.x,u),T.MathUtils.lerp(y+130,y+2,u*u)+Math.sin(u*Math.PI)*90,T.MathUtils.lerp(sz,state.z,u)); state.rocket.group.position.copy(pos); v2.set(state.x-pos.x,y-pos.y,state.z-pos.z).normalize(); q.setFromUnitVectors(new T.Vector3(1,0,0),v2); state.rocket.group.quaternion.copy(q); state.rocket.flame.scale.x=.8+Math.random()*.4;
      api.raw.camera.position.set(state.x+18,y+68,state.z+26); v.set(state.x,y+10,state.z); api.raw.camera.lookAt(v); state.interference.mat.opacity=.08+.12*Math.random();
      if(u>=1 && !state.impact){state.impact=true; state.rocket.group.visible=false; state.explosion.g.visible=true; state.t=0; world.carveCrater({x:state.x,z:state.z,radius:34,depth:7,wallPower:1.8}); world.removeTreesInRadius(state.x,state.z,90); const removed=world.removeBuildingsInRadius(state.x,state.z,105,{buildMesh:false}); removed.mesh?.traverse(o=>o.geometry?.dispose()); audioBlast(); api.ui.showBanner('HIMARS: попадание','Здания в зоне поражения разрушены',3);}
    } else if (state.impact) {
      const e=state.t, ex=state.explosion, y=ground(state.x,state.z); ex.core.scale.setScalar(8+e*20); ex.fire.scale.setScalar(6+e*16); ex.shock.scale.setScalar(1+e*8); ex.smoke.scale.setScalar(1+e*1.5); ex.core.material.opacity=Math.max(0,1-e/1.4); ex.fire.material.opacity=Math.max(0,.9-e/2); ex.shock.material.opacity=Math.max(0,.8-e/2.5); ex.smoke.material.opacity=Math.max(0,.45-e/5); api.raw.camera.position.set(state.x+18,y+68,state.z+26); v.set(state.x,y+8,state.z); api.raw.camera.lookAt(v); if(e>5) finish();
      for (const piece of ex.debris) { const d=piece.userData; piece.visible=e<4.2; piece.position.set(d.x+d.vx*e, Math.max(1,d.vy*e-5*e*e), d.z+d.vz*e); piece.rotation.set(e*d.spin,e*d.spin*.7,e*d.spin*.4); piece.material.opacity=Math.max(0,.95-e/4.2); }
    }
  });
}

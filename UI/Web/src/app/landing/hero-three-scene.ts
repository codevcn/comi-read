import * as THREE from 'three';

export interface HeroPresentationState {
  progress: number;
  centering: number;
  retreat: number;
  framing: number;
}

export interface HeroSceneOptions {
  coverUrls: string[];
  initialActiveIndex: number;
}

interface FloatingVolume {
  position: THREE.Vector3;
  baseY: number;
  speed: number;
  phase: number;
  rot: THREE.Euler;
  rotVel: THREE.Vector3;
  scale: number;
  groupIdx: number;
  localIdx: number;
}

interface FloatingPage {
  position: THREE.Vector3;
  speed: number;
  phase: number;
  rot: THREE.Euler;
  rotVel: THREE.Vector3;
  scale: number;
}

function createPaperEdgeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ddd8cc';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let y = 0; y < canvas.height; y += 3) {
      ctx.fillStyle = y % 6 === 0 ? 'rgba(40, 48, 44, 0.22)' : 'rgba(255, 255, 255, 0.35)';
      ctx.fillRect(0, y, canvas.width, 1);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function createPageTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 192;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 128, 192);
    grad.addColorStop(0, 'rgba(232, 240, 236, 0.92)');
    grad.addColorStop(1, 'rgba(182, 212, 198, 0.72)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 192);
    // Minimal comic panel gutters (pure abstract texture, zero text)
    ctx.strokeStyle = 'rgba(20, 32, 28, 0.38)';
    ctx.lineWidth = 3;
    ctx.strokeRect(12, 12, 104, 62);
    ctx.strokeRect(12, 82, 48, 96);
    ctx.strokeRect(68, 82, 48, 44);
    ctx.strokeRect(68, 134, 48, 44);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createGlowDotTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 30);
    g.addColorStop(0, 'rgba(255, 255, 255, 1)');
    g.addColorStop(0.28, 'rgba(139, 236, 198, 0.72)');
    g.addColorStop(0.65, 'rgba(74, 198, 148, 0.16)');
    g.addColorStop(1, 'rgba(74, 198, 148, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildReticleLines(): THREE.LineSegments {
  const positions: number[] = [];
  const pushSeg = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) => {
    positions.push(x1, y1, z1, x2, y2, z2);
  };

  // Outer dashed reading reticle ring
  const radius = 2.65;
  const segs = 72;
  for (let i = 0; i < segs; i += 2) {
    const a1 = (i / segs) * Math.PI * 2;
    const a2 = ((i + 1) / segs) * Math.PI * 2;
    pushSeg(
      Math.cos(a1) * radius, Math.sin(a1) * radius, 0,
      Math.cos(a2) * radius, Math.sin(a2) * radius, 0
    );
  }

  // Fine radial ticks
  const ticks = 36;
  for (let i = 0; i < ticks; i++) {
    const a = (i / ticks) * Math.PI * 2;
    const inner = radius + 0.12;
    const outer = i % 3 === 0 ? radius + 0.34 : radius + 0.21;
    pushSeg(
      Math.cos(a) * inner, Math.sin(a) * inner, 0,
      Math.cos(a) * outer, Math.sin(a) * outer, 0
    );
  }

  // Subtle corner frame brackets around the book
  const bw = 1.56;
  const bh = 2.12;
  const bl = 0.34;
  const z = 0.22;
  [[-1, 1], [1, 1], [1, -1], [-1, -1]].forEach(([sx, sy]) => {
    pushSeg(sx * bw, sy * bh, z, sx * (bw - bl), sy * bh, z);
    pushSeg(sx * bw, sy * bh, z, sx * bw, sy * (bh - bl), z);
  });

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const mat = new THREE.LineBasicMaterial({
    color: 0x4ac694,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
  });
  return new THREE.LineSegments(geo, mat);
}

export class ComiHeroThreeScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly heroGroup = new THREE.Group();
  private readonly heroBook: THREE.Mesh;
  private readonly heroFrontMat: THREE.MeshStandardMaterial;
  private readonly reticle: THREE.LineSegments;
  private readonly coverTextures: THREE.Texture[] = [];
  private readonly disposableGeos: THREE.BufferGeometry[] = [];
  private readonly disposableMats: THREE.Material[] = [];
  private readonly disposableTex: THREE.Texture[] = [];
  private readonly instancedVolumes: THREE.InstancedMesh[] = [];
  private readonly volumeStates: FloatingVolume[] = [];
  private readonly pageMesh: THREE.InstancedMesh;
  private readonly pageStates: FloatingPage[] = [];
  private readonly dustPoints: THREE.Points;

  private readonly dummy = new THREE.Object3D();
  private readonly pointer = new THREE.Vector2(0, 0);
  private readonly pointerSmooth = new THREE.Vector2(0, 0);
  private presentation: HeroPresentationState = {progress: 0, centering: 0, retreat: 0, framing: 0};

  private activeIndex: number;
  private switchPulse = 0;
  private time = 0;
  private rafId = 0;
  private lastTs = 0;
  private disposed = false;
  private inViewport = true;
  private tabVisible = true;
  private width = 1280;
  private height = 720;

  private readonly resizeObserver: ResizeObserver;
  private readonly intersectionObserver: IntersectionObserver;
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerLeaveBound: () => void;
  private readonly onVisibilityChangeBound: () => void;

  constructor(private readonly container: HTMLElement, options: HeroSceneOptions) {
    this.activeIndex = options.initialActiveIndex;
    this.width = Math.max(container.clientWidth, 1);
    this.height = Math.max(container.clientHeight, 1);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.setSize(this.width, this.height, false);
    this.renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;outline:none;';
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.24;
    this.renderer.domElement.setAttribute('aria-hidden', 'true');
    container.appendChild(this.renderer.domElement);

    // Atmospheric deep charcoal-jade reading room fog
    this.scene.background = new THREE.Color('#0f1613');
    this.scene.fog = new THREE.FogExp2('#0f1613', 0.036);

    this.camera = new THREE.PerspectiveCamera(40, this.width / this.height, 0.1, 60);
    this.camera.position.set(0, 0, 8.6);

    // Lighting echoing Comi Read's palette (bright studio key, jade rim, warm peach bounce)
    this.scene.add(new THREE.AmbientLight('#5e7d70', 1.85));
    const keyLight = new THREE.DirectionalLight('#ecfff6', 3.4);
    keyLight.position.set(3.2, 4.5, 8.5);
    this.scene.add(keyLight);

    const rimJade = new THREE.DirectionalLight('#4ac694', 3.4);
    rimJade.position.set(-6, 3, -3.5);
    this.scene.add(rimJade);

    const rimPeach = new THREE.PointLight('#fca28a', 2.8, 22);
    rimPeach.position.set(4.5, -3.2, 3.0);
    this.scene.add(rimPeach);

    // Load local WebP covers
    const loader = new THREE.TextureLoader();
    const fallbackTex = createPaperEdgeTexture();
    this.disposableTex.push(fallbackTex);

    options.coverUrls.forEach(url => {
      const tex = loader.load(url, loaded => {
        loaded.needsUpdate = true;
      });
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = Math.min(this.renderer.capabilities.getMaxAnisotropy(), 4);
      this.coverTextures.push(tex);
      this.disposableTex.push(tex);
    });

    // Procedural textures
    const pageEdgeTex = createPaperEdgeTexture();
    const pageSheetTex = createPageTexture();
    const glowTex = createGlowDotTexture();
    this.disposableTex.push(pageEdgeTex, pageSheetTex, glowTex);

    // Hero physical 3D Manga Volume (box with crisp page edges + cover front)
    const bookGeo = new THREE.BoxGeometry(2.26, 3.39, 0.25);
    this.disposableGeos.push(bookGeo);

    const edgeMat = new THREE.MeshStandardMaterial({
      map: pageEdgeTex,
      roughness: 0.85,
      metalness: 0.02,
      color: '#e6e1d5',
    });
    const spineMat = new THREE.MeshStandardMaterial({
      color: '#192a23',
      roughness: 0.45,
      metalness: 0.15,
    });
    const backMat = new THREE.MeshStandardMaterial({
      color: '#141b18',
      roughness: 0.58,
      metalness: 0.12,
    });
    this.heroFrontMat = new THREE.MeshStandardMaterial({
      map: this.coverTextures[this.activeIndex] ?? fallbackTex,
      emissive: new THREE.Color('#ffffff'),
      emissiveMap: this.coverTextures[this.activeIndex] ?? fallbackTex,
      emissiveIntensity: 0.42,
      roughness: 0.34,
      metalness: 0.06,
    });
    this.disposableMats.push(edgeMat, spineMat, backMat, this.heroFrontMat);

    // BoxGeometry material order: +x (right/pages), -x (spine), +y (top/pages), -y (bottom/pages), +z (front), -z (back)
    this.heroBook = new THREE.Mesh(bookGeo, [
      edgeMat,
      spineMat,
      edgeMat,
      edgeMat,
      this.heroFrontMat,
      backMat,
    ]);
    this.heroGroup.add(this.heroBook);

    this.reticle = buildReticleLines();
    this.disposableGeos.push(this.reticle.geometry);
    this.disposableMats.push(this.reticle.material as THREE.Material);
    this.heroGroup.add(this.reticle);

    this.heroGroup.position.set(1.35, -0.05, 0.35);
    this.scene.add(this.heroGroup);

    // Background stream of floating manga volumes (3 InstancedMeshes, 1 per cover)
    const miniGeo = new THREE.BoxGeometry(1.18, 1.77, 0.12);
    this.disposableGeos.push(miniGeo);

    const perGroup = 7;
    const coverCount = Math.max(this.coverTextures.length, 1);
    let seed = 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let g = 0; g < coverCount; g++) {
      const mat = new THREE.MeshStandardMaterial({
        map: this.coverTextures[g] ?? fallbackTex,
        emissive: new THREE.Color('#dbeee6'),
        emissiveMap: this.coverTextures[g] ?? fallbackTex,
        emissiveIntensity: 0.28,
        roughness: 0.44,
        metalness: 0.06,
        color: '#dde8e3',
      });
      this.disposableMats.push(mat);

      const inst = new THREE.InstancedMesh(miniGeo, mat, perGroup);
      inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.instancedVolumes.push(inst);
      this.scene.add(inst);

      for (let i = 0; i < perGroup; i++) {
        const angle = ((g * perGroup + i) / (coverCount * perGroup)) * Math.PI * 2 + rand() * 0.45;
        const radius = 3.6 + rand() * 6.2;
        const z = -1.8 - rand() * 11.5;
        const baseY = (rand() - 0.5) * 8.4;
        const vol: FloatingVolume = {
          position: new THREE.Vector3(Math.cos(angle) * radius * 1.15, baseY, z),
          baseY,
          speed: 0.32 + rand() * 0.55,
          phase: rand() * Math.PI * 2,
          rot: new THREE.Euler(rand() * Math.PI, rand() * Math.PI, (rand() - 0.5) * 0.8),
          rotVel: new THREE.Vector3((rand() - 0.5) * 0.22, (rand() - 0.5) * 0.28, (rand() - 0.5) * 0.14),
          scale: 0.72 + rand() * 0.6,
          groupIdx: g,
          localIdx: i,
        };
        this.volumeStates.push(vol);
      }
    }

    // Drifting translucent manga/book pages
    const pageGeo = new THREE.PlaneGeometry(0.68, 0.98, 2, 3);
    const posAttr = pageGeo.attributes['position'] as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      const px = posAttr.getX(i);
      const py = posAttr.getY(i);
      posAttr.setZ(i, Math.sin(px * 2.2) * 0.08 + Math.cos(py * 1.8) * 0.04);
    }
    pageGeo.computeVertexNormals();
    this.disposableGeos.push(pageGeo);

    const pageMat = new THREE.MeshStandardMaterial({
      map: pageSheetTex,
      emissive: new THREE.Color('#77b99e'),
      emissiveIntensity: 0.14,
      transparent: true,
      opacity: 0.56,
      roughness: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.disposableMats.push(pageMat);

    const pageCount = 38;
    this.pageMesh = new THREE.InstancedMesh(pageGeo, pageMat, pageCount);
    this.pageMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.pageMesh);

    for (let i = 0; i < pageCount; i++) {
      this.pageStates.push({
        position: new THREE.Vector3(
          (rand() - 0.5) * 20,
          (rand() - 0.5) * 12,
          -0.6 - rand() * 14
        ),
        speed: 0.45 + rand() * 0.75,
        phase: rand() * Math.PI * 2,
        rot: new THREE.Euler(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI),
        rotVel: new THREE.Vector3((rand() - 0.5) * 0.42, (rand() - 0.5) * 0.48, (rand() - 0.5) * 0.28),
        scale: 0.65 + rand() * 0.85,
      });
    }

    // Luminous library firefly / dust motes
    const dustCount = 240;
    const dustPos = new Float32Array(dustCount * 3);
    const dustCol = new Float32Array(dustCount * 3);
    const jade = new THREE.Color('#4ac694');
    const peach = new THREE.Color('#fca28a');
    const mist = new THREE.Color('#cfece0');

    for (let i = 0; i < dustCount; i++) {
      dustPos[i * 3] = (rand() - 0.5) * 24;
      dustPos[i * 3 + 1] = (rand() - 0.5) * 14;
      dustPos[i * 3 + 2] = 2.6 - rand() * 16;
      const pick = rand();
      const c = pick < 0.58 ? jade : pick < 0.8 ? mist : peach;
      dustCol[i * 3] = c.r;
      dustCol[i * 3 + 1] = c.g;
      dustCol[i * 3 + 2] = c.b;
    }

    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
    dustGeo.setAttribute('color', new THREE.BufferAttribute(dustCol, 3));
    this.disposableGeos.push(dustGeo);

    const dustMat = new THREE.PointsMaterial({
      size: 0.22,
      map: glowTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.disposableMats.push(dustMat);
    this.dustPoints = new THREE.Points(dustGeo, dustMat);
    this.scene.add(this.dustPoints);

    // Events & Observers
    this.onPointerMoveBound = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    };
    this.onPointerLeaveBound = () => {
      this.pointer.set(0, 0);
    };
    this.onVisibilityChangeBound = () => {
      this.tabVisible = document.visibilityState === 'visible';
      if (this.tabVisible && this.inViewport && !this.disposed) {
        this.lastTs = performance.now();
        this.scheduleFrame();
      }
    };

    window.addEventListener('pointermove', this.onPointerMoveBound, {passive: true});
    document.addEventListener('pointerleave', this.onPointerLeaveBound);
    document.addEventListener('visibilitychange', this.onVisibilityChangeBound);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.intersectionObserver = new IntersectionObserver(
      entries => {
        const entry = entries[0];
        this.inViewport = Boolean(entry?.isIntersecting);
        if (this.inViewport && this.tabVisible && !this.disposed) {
          this.lastTs = performance.now();
          this.scheduleFrame();
        }
      },
      {rootMargin: '120px'}
    );
    this.intersectionObserver.observe(container);

    this.updateScene(0.016);
    this.renderer.render(this.scene, this.camera);
    this.lastTs = performance.now();
    this.scheduleFrame();
  }

  setActiveVolume(index: number): void {
    if (this.activeIndex === index || !this.coverTextures[index]) return;
    this.activeIndex = index;
    this.heroFrontMat.map = this.coverTextures[index];
    this.heroFrontMat.emissiveMap = this.coverTextures[index];
    this.heroFrontMat.needsUpdate = true;
    this.switchPulse = 1;
  }

  setPresentation(state: HeroPresentationState): void {
    this.presentation = state;
  }

  private handleResize(): void {
    if (this.disposed) return;
    const w = Math.max(this.container.clientWidth, 1);
    const h = Math.max(this.container.clientHeight, 1);
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    // Re-render immediately so resizing the drawing buffer never composites a blank frame
    this.renderer.render(this.scene, this.camera);
  }

  private scheduleFrame(): void {
    if (this.disposed || this.rafId) return;
    this.rafId = requestAnimationFrame(ts => this.tick(ts));
  }

  private tick(ts: number): void {
    this.rafId = 0;
    if (this.disposed || !this.inViewport || !this.tabVisible) return;

    const dt = Math.min((ts - this.lastTs) / 1000, 0.05);
    this.lastTs = ts;
    this.updateScene(dt);
    this.renderer.render(this.scene, this.camera);
    this.scheduleFrame();
  }

  private updateScene(dt: number): void {
    this.time += dt;
    const damp = 1 - Math.exp(-dt * 4.5);
    this.pointerSmooth.lerp(this.pointer, damp);

    const {centering, retreat, framing} = this.presentation;
    const parallaxFactor = 1 - centering * 0.85;

    // Camera glides smoothly deeper on scroll retreat (echoing blood-lab)
    const camTargetX = this.pointerSmooth.x * 0.72 * parallaxFactor;
    const camTargetY = -this.pointerSmooth.y * 0.42 * parallaxFactor;
    const camTargetZ = 8.6 + retreat * 2.8 + framing * 0.9;
    this.camera.position.x = THREE.MathUtils.lerp(this.camera.position.x, camTargetX, damp);
    this.camera.position.y = THREE.MathUtils.lerp(this.camera.position.y, camTargetY, damp);
    this.camera.position.z = THREE.MathUtils.lerp(this.camera.position.z, camTargetZ, damp);
    this.camera.lookAt(0, 0, 0);

    // Hero manga volume: sits cleanly between headline & glass panel, glides dead-center on scroll
    const isNarrow = this.width < 1024;
    const restX = isNarrow ? 0.0 : 1.05;
    const restY = isNarrow ? 0.35 : 0.02;
    this.heroGroup.position.x = THREE.MathUtils.lerp(this.heroGroup.position.x, THREE.MathUtils.lerp(restX, 0, centering), damp);
    this.heroGroup.position.y = THREE.MathUtils.lerp(
      this.heroGroup.position.y,
      THREE.MathUtils.lerp(restY, 0.04, centering) + Math.sin(this.time * 1.15) * 0.1,
      damp
    );
    this.heroGroup.position.z = THREE.MathUtils.lerp(this.heroGroup.position.z, 0.45 - retreat * 0.9, damp);

    // Decay gentle cover-switch pulse
    this.switchPulse = Math.max(0, this.switchPulse - dt * 2.6);
    const pulseRot = Math.sin(this.switchPulse * Math.PI) * 0.48;
    const pulseScale = 1 + Math.sin(this.switchPulse * Math.PI) * 0.06;

    const restRotY = isNarrow ? -0.1 : -0.34;
    const targetRotY = THREE.MathUtils.lerp(restRotY, Math.sin(this.time * 0.5) * 0.14, centering) + this.pointerSmooth.x * 0.22 * parallaxFactor + pulseRot;
    const targetRotX = THREE.MathUtils.lerp(0.08, 0.02, centering) + this.pointerSmooth.y * 0.12 * parallaxFactor;
    const targetRotZ = Math.sin(this.time * 0.6) * 0.025 * (1 - centering * 0.5);

    this.heroBook.rotation.y = THREE.MathUtils.lerp(this.heroBook.rotation.y, targetRotY, damp);
    this.heroBook.rotation.x = THREE.MathUtils.lerp(this.heroBook.rotation.x, targetRotX, damp);
    this.heroBook.rotation.z = THREE.MathUtils.lerp(this.heroBook.rotation.z, targetRotZ, damp);
    const targetBookScale = (isNarrow ? 0.88 : 1.0) * (1 + centering * 0.08 - framing * 0.06) * pulseScale;
    this.heroBook.scale.setScalar(targetBookScale);

    // Subtle HUD reticle rotation + pulse on cover switch or scroll focus
    this.reticle.rotation.z += dt * 0.075;
    this.reticle.scale.setScalar((isNarrow ? 0.84 : 1) * (1 + centering * 0.14 + this.switchPulse * 0.08));
    const retMat = this.reticle.material as THREE.LineBasicMaterial;
    retMat.opacity = 0.36 + centering * 0.28 + this.switchPulse * 0.24 - framing * 0.1;

    // Update instanced floating manga volumes
    for (const v of this.volumeStates) {
      v.position.x -= dt * v.speed * 0.55;
      v.position.y = v.baseY + Math.sin(this.time * 0.65 + v.phase) * 0.55;
      if (v.position.x < -12.5) v.position.x = 12.5;
      v.rot.x += dt * v.rotVel.x;
      v.rot.y += dt * v.rotVel.y;
      v.rot.z += dt * v.rotVel.z;

      this.dummy.position.copy(v.position);
      this.dummy.rotation.copy(v.rot);
      this.dummy.scale.setScalar(v.scale);
      this.dummy.updateMatrix();
      this.instancedVolumes[v.groupIdx]?.setMatrixAt(v.localIdx, this.dummy.matrix);
    }
    this.instancedVolumes.forEach(inst => {
      inst.instanceMatrix.needsUpdate = true;
    });

    // Update drifting book pages
    for (let i = 0; i < this.pageStates.length; i++) {
      const p = this.pageStates[i];
      p.position.x -= dt * p.speed * 0.82;
      p.position.y += Math.sin(this.time * 0.9 + p.phase) * dt * 0.24;
      if (p.position.x < -11.5) p.position.x = 11.5;
      p.rot.x += dt * p.rotVel.x;
      p.rot.y += dt * p.rotVel.y;
      p.rot.z += dt * p.rotVel.z;

      this.dummy.position.copy(p.position);
      this.dummy.rotation.copy(p.rot);
      this.dummy.scale.setScalar(p.scale);
      this.dummy.updateMatrix();
      this.pageMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.pageMesh.instanceMatrix.needsUpdate = true;

    // Gentle library firefly rotation
    this.dustPoints.rotation.y = this.time * 0.02;
    this.dustPoints.rotation.x = Math.sin(this.time * 0.12) * 0.04;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.resizeObserver.disconnect();
    this.intersectionObserver.disconnect();
    window.removeEventListener('pointermove', this.onPointerMoveBound);
    document.removeEventListener('pointerleave', this.onPointerLeaveBound);
    document.removeEventListener('visibilitychange', this.onVisibilityChangeBound);

    this.disposableGeos.forEach(g => g.dispose());
    this.disposableMats.forEach(m => m.dispose());
    this.disposableTex.forEach(t => t.dispose());
    this.instancedVolumes.forEach(inst => inst.dispose());
    this.pageMesh.dispose();

    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
}

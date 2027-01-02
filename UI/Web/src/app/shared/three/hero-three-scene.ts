import gsap from 'gsap';
import * as THREE from 'three';

export const DEFAULT_READING_ROOM_COVERS: readonly string[] = [
  'assets/images/landing/cover-webtoon.webp?v=2',
  'assets/images/landing/cover-manga.webp?v=2',
  'assets/images/landing/cover-novel.webp?v=2',
];

export type HeroSceneMode = 'hero' | 'ambient';

export interface HeroPresentationState {
  progress: number;
  centering: number;
  retreat: number;
  framing: number;
}

export interface HeroSceneOptions {
  coverUrls: string[];
  initialActiveIndex: number;
  quality?: 'desktop' | 'mobile';
  mode?: HeroSceneMode;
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
    ctx.fillRect(0, 0, canvas.width, canvas.height);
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
  private readonly ambientGroup = new THREE.Group();
  private readonly heroBook?: THREE.Mesh;
  private readonly heroFrontMat?: THREE.MeshStandardMaterial;
  private readonly reticle?: THREE.LineSegments;
  private readonly rimPeach: THREE.PointLight;
  private readonly cursorLight?: THREE.PointLight;
  private readonly coverTextures: THREE.Texture[] = [];
  private readonly volumeGroupMats: THREE.MeshStandardMaterial[] = [];
  private loadedCoverUrls: string[] = [];
  private coverUpdateToken = 0;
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
  private readonly pointerRig = {x: 0, y: 0, boost: 0};
  private readonly pointerXTo?: gsap.QuickToFunc;
  private readonly pointerYTo?: gsap.QuickToFunc;
  private readonly pointerBoostTo?: gsap.QuickToFunc;
  private readonly lastPointerRaw = new THREE.Vector2(0, 0);
  private hasPointerSample = false;
  private presentation: HeroPresentationState = {progress: 0, centering: 0, retreat: 0, framing: 0};

  private readonly isMobile: boolean;
  private readonly isAmbient: boolean;
  private readonly volumeWrapX: number;
  private readonly pageWrapX: number;
  private readonly baseCamZ: number;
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
  private readonly onPointerMoveBound?: (e: PointerEvent) => void;
  private readonly onPointerLeaveBound?: () => void;
  private readonly onVisibilityChangeBound: () => void;

  constructor(private readonly container: HTMLElement, options: HeroSceneOptions) {
    this.isMobile = options.quality === 'mobile';
    this.isAmbient = options.mode === 'ambient';
    this.volumeWrapX = this.isMobile ? 7.2 : 12.5;
    this.pageWrapX = this.isMobile ? 7.8 : 11.5;
    this.baseCamZ = this.isMobile ? 9.6 : this.isAmbient ? 8.1 : 8.6;
    this.activeIndex = options.initialActiveIndex;
    this.width = Math.max(container.clientWidth, 1);
    this.height = Math.max(container.clientHeight, 1);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isMobile,
      alpha: false,
      powerPreference: this.isMobile ? 'default' : 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.25 : 1.75));
    this.renderer.setSize(this.width, this.height, false);
    this.renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;outline:none;';
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = this.isAmbient ? 1.18 : 1.24;
    this.renderer.domElement.setAttribute('aria-hidden', 'true');
    container.appendChild(this.renderer.domElement);

    const bgHex = this.isAmbient ? '#0d1411' : '#0f1613';
    this.scene.background = new THREE.Color(bgHex);
    this.scene.fog = new THREE.FogExp2(bgHex, this.isAmbient ? 0.038 : 0.036);

    this.camera = new THREE.PerspectiveCamera(40, this.width / this.height, 0.1, 60);
    this.camera.position.set(0, 0, this.baseCamZ);

    this.scene.add(new THREE.AmbientLight('#5e7d70', this.isAmbient ? 1.7 : 1.85));
    const keyLight = new THREE.DirectionalLight('#ecfff6', this.isAmbient ? 3.0 : 3.4);
    keyLight.position.set(3.2, 4.5, 8.5);
    this.scene.add(keyLight);

    const rimJade = new THREE.DirectionalLight('#4ac694', 3.4);
    rimJade.position.set(-6, 3, -3.5);
    this.scene.add(rimJade);

    this.rimPeach = new THREE.PointLight('#fca28a', this.isAmbient ? 3.1 : 2.8, 22);
    this.rimPeach.position.set(4.5, -3.2, 3.0);
    this.scene.add(this.rimPeach);

    if (this.isAmbient && !this.isMobile) {
      this.cursorLight = new THREE.PointLight('#4ac694', 4.6, 20, 1.4);
      this.cursorLight.position.set(0, 0, 2.8);
      this.scene.add(this.cursorLight);
    }

    const loader = new THREE.TextureLoader();
    const fallbackTex = createPaperEdgeTexture();
    this.disposableTex.push(fallbackTex);
    this.loadedCoverUrls = [...options.coverUrls];

    options.coverUrls.forEach(url => {
      const tex = loader.load(url, loaded => {
        loaded.needsUpdate = true;
      });
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = this.isMobile ? 1 : Math.min(this.renderer.capabilities.getMaxAnisotropy(), 4);
      this.coverTextures.push(tex);
      this.disposableTex.push(tex);
    });

    const pageEdgeTex = createPaperEdgeTexture();
    const pageSheetTex = createPageTexture();
    const glowTex = createGlowDotTexture();
    this.disposableTex.push(pageEdgeTex, pageSheetTex, glowTex);

    // Hero physical 3D Manga Volume (only mounted in hero mode; hidden cleanly in ambient auth mode)
    if (!this.isAmbient) {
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
    }

    // Shared ambient world group (allows pronounced mouse-reactive depth tilt in ambient mode)
    this.scene.add(this.ambientGroup);

    const miniGeo = new THREE.BoxGeometry(1.18, 1.77, 0.12);
    this.disposableGeos.push(miniGeo);

    const perGroup = this.isMobile ? 2 : this.isAmbient ? 8 : 7;
    const coverCount = Math.max(this.coverTextures.length, 1);
    let seed = this.isAmbient ? 2027 : 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let g = 0; g < coverCount; g++) {
      const mat = new THREE.MeshStandardMaterial({
        map: this.coverTextures[g] ?? fallbackTex,
        emissive: new THREE.Color('#dbeee6'),
        emissiveMap: this.coverTextures[g] ?? fallbackTex,
        emissiveIntensity: this.isAmbient ? 0.3 : 0.28,
        roughness: 0.44,
        metalness: 0.06,
        color: '#dde8e3',
      });
      this.disposableMats.push(mat);
      this.volumeGroupMats.push(mat);

      const inst = new THREE.InstancedMesh(miniGeo, mat, perGroup);
      inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.instancedVolumes.push(inst);
      this.ambientGroup.add(inst);

      for (let i = 0; i < perGroup; i++) {
        const angle = ((g * perGroup + i) / (coverCount * perGroup)) * Math.PI * 2 + rand() * 0.45;
        const radius = this.isMobile ? 2.4 + rand() * 2.0 : (this.isAmbient ? 4.2 : 3.6) + rand() * 6.2;
        const xSpread = this.isMobile ? 0.78 : this.isAmbient ? 1.25 : 1.15;
        const z = this.isMobile ? -1.8 - rand() * 8.5 : -1.8 - rand() * 11.5;
        const baseY = (rand() - 0.5) * (this.isMobile ? 9.5 : this.isAmbient ? 9.2 : 8.4);
        this.volumeStates.push({
          position: new THREE.Vector3(Math.cos(angle) * radius * xSpread, baseY, z),
          baseY,
          speed: 0.32 + rand() * 0.55,
          phase: rand() * Math.PI * 2,
          rot: new THREE.Euler(rand() * Math.PI, rand() * Math.PI, (rand() - 0.5) * 0.8),
          rotVel: new THREE.Vector3((rand() - 0.5) * 0.22, (rand() - 0.5) * 0.28, (rand() - 0.5) * 0.14),
          scale: this.isMobile ? 0.62 + rand() * 0.38 : 0.72 + rand() * 0.6,
          groupIdx: g,
          localIdx: i,
        });
      }
    }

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
      opacity: this.isAmbient ? 0.62 : 0.56,
      roughness: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.disposableMats.push(pageMat);

    const pageCount = this.isMobile ? (this.isAmbient ? 14 : 12) : (this.isAmbient ? 44 : 38);
    this.pageMesh = new THREE.InstancedMesh(pageGeo, pageMat, pageCount);
    this.pageMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.ambientGroup.add(this.pageMesh);

    const pageSpanX = this.isMobile ? 13 : 22;
    const pageSpanY = this.isMobile ? 14 : 13;
    const pageSpanZ = this.isMobile ? 9 : 14;
    for (let i = 0; i < pageCount; i++) {
      this.pageStates.push({
        position: new THREE.Vector3(
          (rand() - 0.5) * pageSpanX,
          (rand() - 0.5) * pageSpanY,
          -0.6 - rand() * pageSpanZ
        ),
        speed: 0.45 + rand() * 0.75,
        phase: rand() * Math.PI * 2,
        rot: new THREE.Euler(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI),
        rotVel: new THREE.Vector3((rand() - 0.5) * 0.42, (rand() - 0.5) * 0.48, (rand() - 0.5) * 0.28),
        scale: this.isMobile ? 0.55 + rand() * 0.55 : 0.65 + rand() * 0.85,
      });
    }

    const dustCount = this.isMobile ? (this.isAmbient ? 72 : 64) : (this.isAmbient ? 280 : 240);
    const dustPos = new Float32Array(dustCount * 3);
    const dustCol = new Float32Array(dustCount * 3);
    const jade = new THREE.Color('#4ac694');
    const peach = new THREE.Color('#fca28a');
    const mist = new THREE.Color('#cfece0');

    const dustSpanX = this.isMobile ? 12 : 26;
    const dustSpanY = this.isMobile ? 15 : 15;
    const dustSpanZ = this.isMobile ? 10 : 16;
    for (let i = 0; i < dustCount; i++) {
      dustPos[i * 3] = (rand() - 0.5) * dustSpanX;
      dustPos[i * 3 + 1] = (rand() - 0.5) * dustSpanY;
      dustPos[i * 3 + 2] = 2.6 - rand() * dustSpanZ;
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
      size: this.isMobile ? 0.25 : 0.23,
      map: glowTex,
      vertexColors: true,
      transparent: true,
      opacity: this.isAmbient ? 0.72 : 0.65,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.disposableMats.push(dustMat);
    this.dustPoints = new THREE.Points(dustGeo, dustMat);
    this.ambientGroup.add(this.dustPoints);

    // Events & Observers
    if (!this.isMobile) {
      if (this.isAmbient) {
        // Use GSAP quickTo (reuses single tweens per axis) for silky high-amplitude pointer motion
        this.pointerXTo = gsap.quickTo(this.pointerRig, 'x', {duration: 0.55, ease: 'power3.out'});
        this.pointerYTo = gsap.quickTo(this.pointerRig, 'y', {duration: 0.55, ease: 'power3.out'});
        this.pointerBoostTo = gsap.quickTo(this.pointerRig, 'boost', {duration: 0.45, ease: 'power2.out'});
      }

      this.onPointerMoveBound = (e: PointerEvent) => {
        const rect = container.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const nx = THREE.MathUtils.clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
        const ny = THREE.MathUtils.clamp(((e.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
        this.pointer.set(nx, ny);

        if (this.isAmbient && this.pointerXTo && this.pointerYTo && this.pointerBoostTo) {
          this.pointerXTo(nx);
          this.pointerYTo(ny);
          if (this.hasPointerSample) {
            const speed = Math.hypot(nx - this.lastPointerRaw.x, ny - this.lastPointerRaw.y);
            this.pointerBoostTo(Math.min(1.8, speed * 14));
          }
          this.lastPointerRaw.set(nx, ny);
          this.hasPointerSample = true;
        }
      };
      this.onPointerLeaveBound = () => {
        this.pointer.set(0, 0);
        this.hasPointerSample = false;
        this.pointerXTo?.(0);
        this.pointerYTo?.(0);
        this.pointerBoostTo?.(0);
      };
      window.addEventListener('pointermove', this.onPointerMoveBound, {passive: true});
      document.addEventListener('pointerleave', this.onPointerLeaveBound);
    }

    this.onVisibilityChangeBound = () => {
      this.tabVisible = document.visibilityState === 'visible';
      if (this.tabVisible && this.inViewport && !this.disposed) {
        this.lastTs = performance.now();
        this.scheduleFrame();
      }
    };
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
    const count = this.coverTextures.length;
    if (!this.heroFrontMat || count === 0) return;
    const safeIdx = ((index % count) + count) % count;
    if (this.activeIndex === safeIdx) return;
    const tex = this.coverTextures[safeIdx];
    if (!tex) return;
    this.activeIndex = safeIdx;
    this.heroFrontMat.map = tex;
    this.heroFrontMat.emissiveMap = tex;
    this.heroFrontMat.needsUpdate = true;
    this.switchPulse = 1;
  }

  setCoverUrls(urls: string[]): void {
    if (this.disposed || urls.length === 0) return;
    if (
      urls.length === this.loadedCoverUrls.length &&
      urls.every((url, idx) => url === this.loadedCoverUrls[idx])
    ) {
      return;
    }
    this.loadedCoverUrls = [...urls];
    const token = ++this.coverUpdateToken;
    const loader = new THREE.TextureLoader();
    const nextTextures: THREE.Texture[] = [];
    const total = urls.length;
    const clampedActive = Math.min(Math.max(0, this.activeIndex), total - 1);
    this.activeIndex = clampedActive;

    urls.forEach((url, idx) => {
      loader.load(url, loaded => {
        if (this.disposed || token !== this.coverUpdateToken) {
          loaded.dispose();
          return;
        }
        loaded.colorSpace = THREE.SRGBColorSpace;
        loaded.anisotropy = this.isMobile ? 1 : Math.min(this.renderer.capabilities.getMaxAnisotropy(), 4);
        loaded.needsUpdate = true;
        nextTextures[idx] = loaded;
        this.disposableTex.push(loaded);
        this.coverTextures[idx] = loaded;

        if (this.heroFrontMat && idx === this.activeIndex) {
          this.heroFrontMat.map = loaded;
          this.heroFrontMat.emissiveMap = loaded;
          this.heroFrontMat.needsUpdate = true;
          this.switchPulse = 1;
        }
        this.volumeGroupMats.forEach((mat, gIdx) => {
          if (gIdx % total === idx) {
            mat.map = loaded;
            mat.emissiveMap = loaded;
            mat.needsUpdate = true;
          }
        });
      });
    });

    if (this.coverTextures.length > total) {
      this.coverTextures.length = total;
    }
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

    if (this.isAmbient) {
      const px = this.pointerRig.x;
      const py = this.pointerRig.y;
      // Gently decay pointer velocity impulse when cursor settles
      this.pointerRig.boost *= Math.exp(-dt * 3.0);
      const boost = this.pointerRig.boost;

      // Pronounced multi-layer camera orbit + dolly responsive to mouse position
      const camTargetX = px * 2.85;
      const camTargetY = -py * 1.65;
      const camTargetZ = this.baseCamZ - (Math.abs(px) + Math.abs(py)) * 0.45;
      this.camera.position.x = camTargetX;
      this.camera.position.y = camTargetY;
      this.camera.position.z = camTargetZ;
      this.camera.lookAt(-px * 0.55, py * 0.35, -3.2);

      // Whole room tilts and shifts cleanly opposite the cursor for dramatic parallax depth
      this.ambientGroup.rotation.y = px * 0.22;
      this.ambientGroup.rotation.x = py * 0.14;
      this.ambientGroup.position.x = -px * 0.65;
      this.ambientGroup.position.y = py * 0.42;

      // Dynamic emerald key light sweeps directly under the cursor across covers & floating pages
      if (this.cursorLight) {
        this.cursorLight.position.x = px * 6.5;
        this.cursorLight.position.y = -py * 4.0;
        this.cursorLight.intensity = 4.4 + boost * 1.6;
      }
      this.rimPeach.position.x = 4.5 - px * 3.2;
      this.rimPeach.position.y = -3.2 + py * 2.2;

      const speedScale = 1 + boost * 1.45;
      const driftDirX = Math.abs(px) > 0.15 ? -px * 0.9 : 0;

      for (const v of this.volumeStates) {
        v.position.x -= dt * (v.speed * 0.55 * speedScale - driftDirX * 0.6);
        v.position.y = v.baseY + Math.sin(this.time * 0.65 + v.phase) * 0.58 - py * 0.18;
        if (v.position.x < -this.volumeWrapX) v.position.x = this.volumeWrapX;
        if (v.position.x > this.volumeWrapX) v.position.x = -this.volumeWrapX;
        v.rot.x += dt * v.rotVel.x * speedScale;
        v.rot.y += dt * (v.rotVel.y * speedScale + px * 0.18);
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

      for (let i = 0; i < this.pageStates.length; i++) {
        const p = this.pageStates[i];
        p.position.x -= dt * (p.speed * 0.85 * speedScale - driftDirX * 1.15);
        p.position.y += Math.sin(this.time * 0.9 + p.phase) * dt * 0.28 - py * dt * 0.45;
        if (p.position.x < -this.pageWrapX) p.position.x = this.pageWrapX;
        if (p.position.x > this.pageWrapX) p.position.x = -this.pageWrapX;
        p.rot.x += dt * p.rotVel.x * (1 + boost * 1.6);
        p.rot.y += dt * p.rotVel.y * (1 + boost * 1.6);
        p.rot.z += dt * p.rotVel.z;

        this.dummy.position.copy(p.position);
        this.dummy.rotation.copy(p.rot);
        this.dummy.scale.setScalar(p.scale);
        this.dummy.updateMatrix();
        this.pageMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.pageMesh.instanceMatrix.needsUpdate = true;

      this.dustPoints.rotation.y = this.time * 0.024 + px * 0.26;
      this.dustPoints.rotation.x = Math.sin(this.time * 0.12) * 0.05 + py * 0.16;
      return;
    }

    // Hero mode (Landing Page — unchanged choreography)
    this.pointerSmooth.lerp(this.pointer, damp);
    const {centering, retreat, framing} = this.presentation;
    const parallaxFactor = 1 - centering * 0.85;

    const camTargetX = this.pointerSmooth.x * 0.72 * parallaxFactor;
    const camTargetY = -this.pointerSmooth.y * 0.42 * parallaxFactor;
    const camTargetZ = this.baseCamZ + retreat * (this.isMobile ? 2.1 : 2.8) + framing * 0.9;
    this.camera.position.x = THREE.MathUtils.lerp(this.camera.position.x, camTargetX, damp);
    this.camera.position.y = THREE.MathUtils.lerp(this.camera.position.y, camTargetY, damp);
    this.camera.position.z = THREE.MathUtils.lerp(this.camera.position.z, camTargetZ, damp);
    this.camera.lookAt(0, 0, 0);

    if (this.heroBook && this.reticle) {
      const isNarrow = this.width < 1024;
      const restX = this.isMobile ? 0.0 : isNarrow ? 0.0 : 1.05;
      const restY = this.isMobile ? -0.42 : isNarrow ? 0.35 : 0.02;
      this.heroGroup.position.x = THREE.MathUtils.lerp(this.heroGroup.position.x, THREE.MathUtils.lerp(restX, 0, centering), damp);
      this.heroGroup.position.y = THREE.MathUtils.lerp(
        this.heroGroup.position.y,
        THREE.MathUtils.lerp(restY, 0.04, centering) + Math.sin(this.time * 1.15) * 0.1,
        damp
      );
      this.heroGroup.position.z = THREE.MathUtils.lerp(this.heroGroup.position.z, 0.45 - retreat * 0.9, damp);

      this.switchPulse = Math.max(0, this.switchPulse - dt * 2.6);
      const pulseRot = Math.sin(this.switchPulse * Math.PI) * 0.48;
      const pulseScale = 1 + Math.sin(this.switchPulse * Math.PI) * 0.06;

      const restRotY = this.isMobile ? -0.12 + Math.sin(this.time * 0.55) * 0.18 : isNarrow ? -0.1 : -0.34;
      const targetRotY = THREE.MathUtils.lerp(restRotY, Math.sin(this.time * 0.5) * 0.14, centering) + this.pointerSmooth.x * 0.22 * parallaxFactor + pulseRot;
      const targetRotX = THREE.MathUtils.lerp(0.08, 0.02, centering) + this.pointerSmooth.y * 0.12 * parallaxFactor;
      const targetRotZ = Math.sin(this.time * 0.6) * 0.025 * (1 - centering * 0.5);

      this.heroBook.rotation.y = THREE.MathUtils.lerp(this.heroBook.rotation.y, targetRotY, damp);
      this.heroBook.rotation.x = THREE.MathUtils.lerp(this.heroBook.rotation.x, targetRotX, damp);
      this.heroBook.rotation.z = THREE.MathUtils.lerp(this.heroBook.rotation.z, targetRotZ, damp);
      const baseBookScale = this.isMobile ? 0.72 : isNarrow ? 0.88 : 1.0;
      this.heroBook.scale.setScalar(baseBookScale * (1 + centering * 0.08 - framing * 0.06) * pulseScale);

      this.reticle.rotation.z += dt * 0.075;
      this.reticle.scale.setScalar((this.isMobile ? 0.68 : isNarrow ? 0.82 : 1) * (1 + centering * 0.14 + this.switchPulse * 0.08));
      const retMat = this.reticle.material as THREE.LineBasicMaterial;
      retMat.opacity = (this.isMobile ? 0.42 : 0.36) + centering * 0.28 + this.switchPulse * 0.24 - framing * 0.1;
    }

    for (const v of this.volumeStates) {
      v.position.x -= dt * v.speed * 0.55;
      v.position.y = v.baseY + Math.sin(this.time * 0.65 + v.phase) * 0.55;
      if (v.position.x < -this.volumeWrapX) v.position.x = this.volumeWrapX;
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

    for (let i = 0; i < this.pageStates.length; i++) {
      const p = this.pageStates[i];
      p.position.x -= dt * p.speed * 0.82;
      p.position.y += Math.sin(this.time * 0.9 + p.phase) * dt * 0.24;
      if (p.position.x < -this.pageWrapX) p.position.x = this.pageWrapX;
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
    gsap.killTweensOf(this.pointerRig);
    this.pointerXTo?.tween.kill();
    this.pointerYTo?.tween.kill();
    this.pointerBoostTo?.tween.kill();
    this.resizeObserver.disconnect();
    this.intersectionObserver.disconnect();
    if (this.onPointerMoveBound) {
      window.removeEventListener('pointermove', this.onPointerMoveBound);
    }
    if (this.onPointerLeaveBound) {
      document.removeEventListener('pointerleave', this.onPointerLeaveBound);
    }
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

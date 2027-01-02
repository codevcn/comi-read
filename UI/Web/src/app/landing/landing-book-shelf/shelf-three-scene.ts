import * as THREE from 'three';

export interface ShelfBookData {
  seriesId: number;
  libraryId: number;
  name: string;
  author: string;
  formatLabel: string;
  genres: string[];
  pages: number;
  summary: string;
  primaryColor: string;
  secondaryColor: string;
  coverUrl: string;
}

export interface ShelfCanvasLabels {
  author: string;
  unknownAuthor: string;
  pages: string;
  pagesUnit: string;
  noSummary: string;
  locale: string;
  canvasAria: string;
}

export type ShelfMode = 'browse' | 'inspect';

export interface ShelfSceneOptions {
  items: ShelfBookData[];
  labels: ShelfCanvasLabels;
  initialIndex?: number;
  onActiveChange?: (index: number) => void;
  onModeChange?: (mode: ShelfMode) => void;
  onOpenChange?: (open: boolean) => void;
  onReady?: () => void;
}

interface BookEntry {
  index: number;
  data: ShelfBookData;
  thickness: number;
  group: THREE.Group;
  hinge: THREE.Group;
  backMat: THREE.MeshPhysicalMaterial;
  pageMat: THREE.MeshStandardMaterial;
  backTex: THREE.CanvasTexture;
  pageTex: THREE.CanvasTexture;
  open: number;
  openTo: number;
  wantOpen: boolean;
  hover: number;
}

const BOOK_W = 1.0;
const BOOK_H = 1.5;
const COVER_T = 0.015;
const CAMERA_FOV = 30;
const CAMERA_Z = 9.4;
const DRAG_THRESHOLD_PX = 7;

function clamp(val: number, min = 0, max = 1): number {
  return Math.min(max, Math.max(min, val));
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(t: number): number {
  const c = clamp(t);
  return c * c * (3 - 2 * c);
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1) : '1d3b32';
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function shadeHex(hex: string, amount: number): string {
  const [r, g, b] = parseHexRgb(hex);
  const adjust = (c: number) =>
    Math.round(amount < 0 ? c * (1 + amount) : c + (255 - c) * amount);
  const toHex = (c: number) => clamp(adjust(c), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function pickInkColor(hex: string): { ink: string; muted: string; hairline: string; chipBg: string } {
  const [r, g, b] = parseHexRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (luminance > 0.44) {
    return {
      ink: '#161b18',
      muted: 'rgba(22, 27, 24, 0.72)',
      hairline: 'rgba(22, 27, 24, 0.2)',
      chipBg: 'rgba(22, 27, 24, 0.08)',
    };
  }
  return {
    ink: '#f3f2ed',
    muted: 'rgba(243, 242, 237, 0.74)',
    hairline: 'rgba(243, 242, 237, 0.2)',
    chipBg: 'rgba(243, 242, 237, 0.1)',
  };
}

function bookThickness(pages: number): number {
  if (!Number.isFinite(pages) || pages <= 0) return 0.16;
  return clamp(0.115 + Math.log10(Math.max(10, pages)) * 0.036, 0.13, 0.24);
}

function makeCanvas(
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) draw(ctx, w, h);
  return canvas;
}

function truncateWithEllipsis(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  forceEllipsis: boolean,
): string {
  const ellipsis = '…';
  if (!forceEllipsis && ctx.measureText(text).width <= maxWidth) return text;
  let out = text.replace(/[\s.,;:!?-]+$/, '');
  while (out.length > 0 && ctx.measureText(`${out}${ellipsis}`).width > maxWidth) {
    out = out.slice(0, -1).replace(/[\s.,;:!?-]+$/, '');
  }
  return out ? `${out}${ellipsis}` : ellipsis;
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current) {
      lines.push(current);
      if (lines.length === maxLines) {
        lines[maxLines - 1] = truncateWithEllipsis(ctx, lines[maxLines - 1], maxWidth, true);
        return lines;
      }
      current = word;
    } else {
      lines.push(truncateWithEllipsis(ctx, word, maxWidth, false));
      if (lines.length === maxLines) return lines;
      current = '';
    }
  }
  if (current) lines.push(truncateWithEllipsis(ctx, current, maxWidth, false));
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export class ComiShelfThreeScene {
  private readonly container: HTMLElement;
  private readonly options: ShelfSceneOptions;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.1, 80);
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly maxAnisotropy: number;

  private readonly books: BookEntry[] = [];
  private readonly disposableGeos: THREE.BufferGeometry[] = [];
  private readonly disposableMats: THREE.Material[] = [];
  private readonly disposableTex: THREE.Texture[] = [];

  private readonly sharedEdgeTex: THREE.CanvasTexture;
  private readonly sharedEdgeHTex: THREE.CanvasTexture;
  private readonly sharedInnerTex: THREE.CanvasTexture;

  private readonly resizeObserver: ResizeObserver;
  private readonly intersectionObserver: IntersectionObserver;
  private readonly onVisibilityChangeBound: () => void;
  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerUpBound: (e: PointerEvent) => void;
  private readonly onPointerCancelBound: () => void;
  private readonly onWheelBound: (e: WheelEvent) => void;
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;

  private readonly tmpWp = new THREE.Vector3();
  private readonly tmpWq = new THREE.Quaternion();
  private readonly tmpTp = new THREE.Vector3();
  private readonly tmpTq = new THREE.Quaternion();
  private readonly tmpTs = new THREE.Vector3();
  private readonly tmpE = new THREE.Euler();
  private readonly tmpQ = new THREE.Quaternion();
  private readonly tmpV = new THREE.Vector3();

  private labels: ShelfCanvasLabels;
  private width = 1;
  private height = 1;
  private isCompact = false;
  private reduceMotion = false;
  private disposed = false;
  private inViewport = true;
  private tabVisible = true;
  private rafId = 0;
  private lastTs = 0;
  private wheelSnapTimer?: ReturnType<typeof setTimeout>;
  private readyTimer?: ReturnType<typeof setTimeout>;
  private needsRender = true;
  private readyEmitted = false;
  private coversSettled = 0;

  private pos = 0;
  private to = 0;
  private active = 0;
  private hoverIndex = -1;
  private mode: ShelfMode = 'browse';
  private inspect = 0;
  private dragRot = Math.PI / 2;
  private dragTo = Math.PI / 2;
  private dragVel = 0;
  private drag: {
    pointerId: number;
    x: number;
    y: number;
    lastX: number;
    lastT: number;
    startVal: number;
    moved: number;
    vel: number;
    hitBook: number;
    mode: ShelfMode;
    captured: boolean;
  } | null = null;

  constructor(container: HTMLElement, options: ShelfSceneOptions) {
    this.container = container;
    this.options = options;
    this.labels = options.labels;
    this.reduceMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.tabVisible = typeof document === 'undefined' ? true : !document.hidden;

    const canvas = document.createElement('canvas');
    canvas.className = 'cr-shelf-canvas';
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', options.labels.canvasAria);
    container.appendChild(canvas);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.setClearColor(0x000000, 0);
    this.maxAnisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());

    this.camera.position.set(0, 0, CAMERA_Z);
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.72));

    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.position.set(-3, 5, 7);
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0xb2e6d0, 1.38);
    rim.position.set(6, 2, -5);
    this.scene.add(rim);

    const fill = new THREE.DirectionalLight(0xffe9d4, 0.58);
    fill.position.set(4.5, -3, 6);
    this.scene.add(fill);

    this.sharedEdgeTex = this.registerTexture(
      makeCanvas(64, 512, (ctx, w, h) => {
        ctx.fillStyle = '#ede5d4';
        ctx.fillRect(0, 0, w, h);
        for (let i = 0; i < w; i += 2) {
          ctx.fillStyle = `rgba(110, 92, 66, ${(0.08 + ((i * 19) % 100) / 500).toFixed(2)})`;
          ctx.fillRect(i, 0, 1, h);
        }
      }),
    );
    this.sharedEdgeHTex = this.registerTexture(
      makeCanvas(512, 64, (ctx, w, h) => {
        ctx.fillStyle = '#ede5d4';
        ctx.fillRect(0, 0, w, h);
        for (let i = 0; i < h; i += 2) {
          ctx.fillStyle = `rgba(110, 92, 66, ${(0.08 + ((i * 19) % 100) / 500).toFixed(2)})`;
          ctx.fillRect(0, i, w, 1);
        }
      }),
    );
    this.sharedInnerTex = this.registerTexture(
      makeCanvas(8, 8, (ctx) => {
        ctx.fillStyle = '#eae2d0';
        ctx.fillRect(0, 0, 8, 8);
      }),
    );

    const initial = clamp(
      options.initialIndex ?? Math.floor((options.items.length - 1) / 2),
      0,
      Math.max(0, options.items.length - 1),
    );
    this.pos = initial;
    this.to = initial;
    this.active = initial;

    this.buildBooks(options.items);
    this.handleResize();

    for (const entry of this.books) {
      this.computeShelfTransform(entry.index - this.pos, entry.group.position, entry.group.quaternion);
      if (!this.reduceMotion) {
        entry.group.position.y -= 0.48;
      }
      entry.group.scale.setScalar(this.shelfScale());
    }

    this.onPointerDownBound = (e) => this.handlePointerDown(e);
    this.onPointerMoveBound = (e) => this.handlePointerMove(e);
    this.onPointerUpBound = (e) => this.handlePointerUp(e);
    this.onPointerCancelBound = () => this.handlePointerCancel();
    this.onWheelBound = (e) => this.handleWheel(e);
    this.onKeyDownBound = (e) => this.handleKeyDown(e);
    this.onVisibilityChangeBound = () => {
      this.tabVisible = !document.hidden;
      if (this.tabVisible && this.inViewport) {
        this.wake();
      } else {
        this.stopRaf();
      }
    };

    canvas.addEventListener('pointerdown', this.onPointerDownBound);
    window.addEventListener('pointermove', this.onPointerMoveBound);
    window.addEventListener('pointerup', this.onPointerUpBound);
    window.addEventListener('pointercancel', this.onPointerCancelBound);
    canvas.addEventListener('wheel', this.onWheelBound, { passive: false });
    canvas.addEventListener('keydown', this.onKeyDownBound);
    document.addEventListener('visibilitychange', this.onVisibilityChangeBound);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.intersectionObserver = new IntersectionObserver(
      (entries) => {
        this.inViewport = entries.some((entry) => entry.isIntersecting);
        if (this.inViewport && this.tabVisible) {
          this.wake();
        } else {
          this.stopRaf();
        }
      },
      { threshold: 0.02 },
    );
    this.intersectionObserver.observe(container);

    // Ensure spinner always clears even if one remote cover responds slowly
    this.readyTimer = setTimeout(() => this.emitReady(), 2600);
    if (options.items.length === 0) {
      this.emitReady();
    }

    this.options.onActiveChange?.(this.active);
    this.renderer.render(this.scene, this.camera);
    this.wake();
  }

  private emitReady(): void {
    if (this.readyEmitted || this.disposed) return;
    this.readyEmitted = true;
    clearTimeout(this.readyTimer);
    this.options.onReady?.();
  }

  private registerTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.maxAnisotropy;
    this.disposableTex.push(tex);
    return tex;
  }

  private createTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.maxAnisotropy;
    return tex;
  }

  private createCoverFallbackTexture(item: ShelfBookData): THREE.CanvasTexture {
    const bg = item.primaryColor;
    const darker = shadeHex(bg, -0.28);
    const palette = pickInkColor(bg);
    return this.registerTexture(
      makeCanvas(512, 768, (ctx, w, h) => {
        const grad = ctx.createLinearGradient(0, 0, w, h);
        grad.addColorStop(0, bg);
        grad.addColorStop(1, darker);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);

        ctx.strokeStyle = palette.hairline;
        ctx.lineWidth = 2;
        ctx.strokeRect(34, 34, w - 68, h - 68);

        ctx.fillStyle = palette.muted;
        ctx.font = '600 20px "Poppins", system-ui, sans-serif';
        ctx.fillText(item.formatLabel.toUpperCase(), 58, 92);

        ctx.fillStyle = palette.ink;
        ctx.font = '700 48px "Poppins", system-ui, sans-serif';
        let y = 260;
        for (const line of wrapText(ctx, item.name, w - 116, 4)) {
          ctx.fillText(line, 58, y);
          y += 60;
        }
        if (item.author) {
          ctx.fillStyle = palette.muted;
          ctx.font = '500 24px "Poppins", system-ui, sans-serif';
          ctx.fillText(truncateWithEllipsis(ctx, item.author, w - 116, false), 58, h - 76);
        }
      }),
    );
  }

  private createSpineTexture(item: ShelfBookData): THREE.CanvasTexture {
    const bg = item.primaryColor;
    const palette = pickInkColor(bg);
    return this.registerTexture(
      makeCanvas(192, 1024, (ctx, w, h) => {
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        const bevel = ctx.createLinearGradient(0, 0, w, 0);
        bevel.addColorStop(0, 'rgba(255,255,255,0.16)');
        bevel.addColorStop(0.14, 'rgba(255,255,255,0.03)');
        bevel.addColorStop(0.84, 'rgba(0,0,0,0.06)');
        bevel.addColorStop(1, 'rgba(0,0,0,0.28)');
        ctx.fillStyle = bevel;
        ctx.fillRect(0, 0, w, h);

        ctx.save();
        ctx.translate(w / 2, 56);
        ctx.rotate(Math.PI / 2);
        ctx.textBaseline = 'middle';

        const authorText = item.author.trim().toUpperCase();
        let authorWidth = 0;
        if (authorText) {
          ctx.font = '500 24px "Poppins", system-ui, sans-serif';
          const clippedAuthor = truncateWithEllipsis(ctx, authorText, 240, false);
          authorWidth = ctx.measureText(clippedAuthor).width;
          ctx.fillStyle = palette.muted;
          ctx.fillText(clippedAuthor, h - 165 - authorWidth, 0);
        }

        const titleMaxW = authorText ? Math.max(300, h - 255 - authorWidth) : h - 220;
        let fs = 54;
        ctx.font = `600 ${fs}px "Poppins", system-ui, sans-serif`;
        while (fs > 28 && ctx.measureText(item.name).width > titleMaxW) {
          fs -= 2;
          ctx.font = `600 ${fs}px "Poppins", system-ui, sans-serif`;
        }
        ctx.fillStyle = palette.ink;
        ctx.fillText(truncateWithEllipsis(ctx, item.name, titleMaxW, false), 0, 0);
        ctx.restore();

        ctx.fillStyle = palette.hairline;
        ctx.fillRect(w / 2 - 26, h - 86, 52, 3);
        ctx.fillStyle = palette.muted;
        ctx.textAlign = 'center';
        ctx.font = '700 22px "Spartan", "Poppins", sans-serif';
        ctx.fillText('CR', w / 2, h - 38);
      }),
    );
  }

  private createBackTexture(item: ShelfBookData): THREE.CanvasTexture {
    const bg = shadeHex(item.primaryColor, -0.18);
    const palette = pickInkColor(bg);
    return this.createTexture(
      makeCanvas(640, 960, (ctx, w, h) => {
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        const vignette = ctx.createLinearGradient(0, 0, w, h);
        vignette.addColorStop(0, 'rgba(255,255,255,0.06)');
        vignette.addColorStop(1, 'rgba(0,0,0,0.22)');
        ctx.fillStyle = vignette;
        ctx.fillRect(0, 0, w, h);

        ctx.strokeStyle = palette.hairline;
        ctx.lineWidth = 2;
        ctx.strokeRect(40, 40, w - 80, h - 80);

        const padX = 72;
        const contentW = w - padX * 2;

        ctx.fillStyle = palette.muted;
        ctx.font = '600 18px "Poppins", system-ui, sans-serif';
        ctx.textBaseline = 'top';
        ctx.fillText(item.formatLabel.toUpperCase(), padX, 78);

        ctx.fillStyle = palette.ink;
        ctx.font = '700 34px "Poppins", system-ui, sans-serif';
        let y = 114;
        for (const line of wrapText(ctx, item.name, contentW, 2)) {
          ctx.fillText(line, padX, y);
          y += 44;
        }

        const genres = item.genres.length > 0 ? item.genres : [item.formatLabel];
        y += 14;
        let chipX = padX;
        const chipH = 34;
        const chipGap = 10;
        ctx.font = '500 17px "Poppins", system-ui, sans-serif';
        ctx.textBaseline = 'middle';
        for (const rawGenre of genres.slice(0, 4)) {
          const label = truncateWithEllipsis(ctx, rawGenre, contentW - 24, false);
          const chipW = ctx.measureText(label).width + 26;
          if (chipX + chipW > padX + contentW) {
            chipX = padX;
            y += chipH + 8;
          }
          drawRoundedRect(ctx, chipX, y, chipW, chipH, 4);
          ctx.fillStyle = palette.chipBg;
          ctx.fill();
          ctx.strokeStyle = palette.hairline;
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.fillStyle = palette.ink;
          ctx.fillText(label, chipX + 13, y + chipH / 2 + 1);
          chipX += chipW + chipGap;
        }

        const dividerTopY = y + chipH + 28;
        ctx.fillStyle = palette.hairline;
        ctx.fillRect(padX, dividerTopY, contentW, 1.5);

        ctx.textBaseline = 'top';
        const summaryText = item.summary.trim() || this.labels.noSummary;
        ctx.fillStyle = item.summary.trim() ? palette.ink : palette.muted;
        ctx.font = item.summary.trim()
          ? '400 24px "Poppins", system-ui, sans-serif'
          : 'italic 400 22px "Poppins", system-ui, sans-serif';
        const footerRuleY = h - 186;
        const maxSummaryLines = Math.max(4, Math.floor((footerRuleY - dividerTopY - 46) / 38));
        let sy = dividerTopY + 26;
        for (const line of wrapText(ctx, summaryText, contentW, maxSummaryLines)) {
          ctx.fillText(line, padX, sy);
          sy += 38;
        }

        ctx.fillStyle = palette.hairline;
        ctx.fillRect(padX, footerRuleY, contentW, 1.5);

        const colY = footerRuleY + 24;
        const rightColW = 160;
        const leftColW = contentW - rightColW - 20;

        ctx.textAlign = 'left';
        ctx.fillStyle = palette.muted;
        ctx.font = '600 15px "Poppins", system-ui, sans-serif';
        ctx.fillText(this.labels.author.toUpperCase(), padX, colY);

        ctx.fillStyle = palette.ink;
        ctx.font = '600 22px "Poppins", system-ui, sans-serif';
        const authorDisplay = item.author.trim() || this.labels.unknownAuthor;
        let ay = colY + 26;
        for (const line of wrapText(ctx, authorDisplay, leftColW, 2)) {
          ctx.fillText(line, padX, ay);
          ay += 28;
        }

        ctx.textAlign = 'right';
        ctx.fillStyle = palette.muted;
        ctx.font = '600 15px "Poppins", system-ui, sans-serif';
        ctx.fillText(this.labels.pages.toUpperCase(), padX + contentW, colY);

        ctx.fillStyle = palette.ink;
        ctx.font = '600 24px "Poppins", system-ui, sans-serif';
        const pagesText =
          item.pages > 0
            ? `${item.pages.toLocaleString(this.labels.locale)} ${this.labels.pagesUnit}`
            : '—';
        ctx.fillText(pagesText, padX + contentW, colY + 26);

        ctx.textAlign = 'left';
        ctx.fillStyle = palette.muted;
        ctx.font = '600 14px "Spartan", "Poppins", sans-serif';
        ctx.fillText('COMI READ', padX, h - 68);
      }),
    );
  }

  private createPageTexture(item: ShelfBookData): THREE.CanvasTexture {
    return this.createTexture(
      makeCanvas(512, 768, (ctx, w, h) => {
        ctx.fillStyle = '#f3ede0';
        ctx.fillRect(0, 0, w, h);

        const gutter = ctx.createLinearGradient(0, 0, 84, 0);
        gutter.addColorStop(0, 'rgba(55, 42, 26, 0.28)');
        gutter.addColorStop(1, 'rgba(55, 42, 26, 0)');
        ctx.fillStyle = gutter;
        ctx.fillRect(0, 0, 84, h);

        ctx.fillStyle = '#1b1d1b';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';

        const authorDisplay = item.author.trim() || this.labels.unknownAuthor;
        ctx.font = '500 18px "Poppins", system-ui, sans-serif';
        ctx.fillText(truncateWithEllipsis(ctx, authorDisplay.toUpperCase(), w - 120, false), w / 2, 178);

        ctx.font = '700 42px "Poppins", system-ui, sans-serif';
        let y = 260;
        for (const line of wrapText(ctx, item.name, w - 120, 4)) {
          ctx.fillText(line, w / 2, y);
          y += 52;
        }

        ctx.font = '500 20px "Poppins", system-ui, sans-serif';
        ctx.fillStyle = '#4f5552';
        const pageLabel = !item.formatLabel || item.formatLabel === 'Manga' ? 'Comic' : item.formatLabel;
        ctx.fillText(pageLabel, w / 2, y + 18);

        ctx.fillStyle = '#1b1d1b';
        ctx.fillRect(w / 2 - 22, y + 60, 44, 2);

        ctx.fillStyle = '#5c635f';
        ctx.font = '700 16px "Spartan", "Poppins", sans-serif';
        ctx.fillText('COMI READ', w / 2, h - 98);
      }),
    );
  }

  private buildBooks(items: ShelfBookData[]): void {
    const frontGeo = new THREE.BoxGeometry(BOOK_W, BOOK_H, COVER_T);
    const backGeo = new THREE.BoxGeometry(BOOK_W, BOOK_H, COVER_T);
    const spineGeo = new THREE.BoxGeometry(COVER_T, BOOK_H, 1);
    const pagesGeo = new THREE.BoxGeometry(BOOK_W - 0.05, BOOK_H - 0.06, 1);
    this.disposableGeos.push(frontGeo, backGeo, spineGeo, pagesGeo);

    const innerMat = new THREE.MeshStandardMaterial({ map: this.sharedInnerTex, roughness: 0.94 });
    const edgeMat = new THREE.MeshStandardMaterial({ map: this.sharedEdgeTex, roughness: 0.95 });
    const edgeHMat = new THREE.MeshStandardMaterial({ map: this.sharedEdgeHTex, roughness: 0.95 });
    const creamMat = new THREE.MeshStandardMaterial({ color: 0xe9e1cf, roughness: 0.95 });
    this.disposableMats.push(innerMat, edgeMat, edgeHMat, creamMat);

    const loader = new THREE.TextureLoader();
    const total = items.length;
    const markCoverSettled = () => {
      this.coversSettled++;
      if (this.coversSettled >= total) {
        this.emitReady();
      }
      this.wake();
    };

    items.forEach((item, index) => {
      const group = new THREE.Group();
      const d = bookThickness(item.pages);

      const boardEdgeMat = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color(item.primaryColor),
        roughness: 0.62,
        metalness: 0,
        clearcoat: 0.24,
        clearcoatRoughness: 0.52,
      });
      const fallbackTex = this.createCoverFallbackTexture(item);
      const frontMat = new THREE.MeshPhysicalMaterial({
        map: fallbackTex,
        roughness: 0.58,
        metalness: 0,
        clearcoat: 0.28,
        clearcoatRoughness: 0.48,
      });
      const spineMat = new THREE.MeshPhysicalMaterial({
        map: this.createSpineTexture(item),
        roughness: 0.62,
        metalness: 0,
        clearcoat: 0.22,
        clearcoatRoughness: 0.54,
      });
      const backTex = this.createBackTexture(item);
      const backMat = new THREE.MeshPhysicalMaterial({
        map: backTex,
        roughness: 0.62,
        metalness: 0,
        clearcoat: 0.22,
        clearcoatRoughness: 0.52,
      });
      const pageTex = this.createPageTexture(item);
      const pageMat = new THREE.MeshStandardMaterial({ map: pageTex, roughness: 0.94 });

      this.disposableMats.push(boardEdgeMat, frontMat, spineMat, backMat, pageMat);

      loader.load(
        item.coverUrl,
        (tex) => {
          if (this.disposed) {
            tex.dispose();
            return;
          }
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = this.maxAnisotropy;
          this.disposableTex.push(tex);
          frontMat.map = tex;
          frontMat.needsUpdate = true;
          markCoverSettled();
        },
        undefined,
        () => {
          markCoverSettled();
        },
      );

      const front = new THREE.Mesh(frontGeo, [
        boardEdgeMat,
        boardEdgeMat,
        boardEdgeMat,
        boardEdgeMat,
        frontMat,
        innerMat,
      ]);
      front.position.set(BOOK_W / 2, 0, 0);

      const hinge = new THREE.Group();
      hinge.position.set(-BOOK_W / 2, 0, d / 2 - COVER_T / 2);
      hinge.add(front);
      group.add(hinge);

      const back = new THREE.Mesh(backGeo, [
        boardEdgeMat,
        boardEdgeMat,
        boardEdgeMat,
        boardEdgeMat,
        innerMat,
        backMat,
      ]);
      back.position.z = -d / 2 + COVER_T / 2;
      group.add(back);

      const spine = new THREE.Mesh(spineGeo, [
        innerMat,
        spineMat,
        boardEdgeMat,
        boardEdgeMat,
        boardEdgeMat,
        boardEdgeMat,
      ]);
      spine.scale.set(1, 1, d);
      spine.position.x = -BOOK_W / 2 + COVER_T / 2;
      group.add(spine);

      const pages = new THREE.Mesh(pagesGeo, [
        edgeMat,
        creamMat,
        edgeHMat,
        edgeHMat,
        pageMat,
        creamMat,
      ]);
      pages.scale.set(1, 1, Math.max(0.04, d - 2 * COVER_T - 0.004));
      pages.position.x = -0.012;
      group.add(pages);

      group.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          obj.userData['bookIndex'] = index;
        }
      });

      this.scene.add(group);
      this.books.push({
        index,
        data: item,
        thickness: d,
        group,
        hinge,
        backMat,
        pageMat,
        backTex,
        pageTex,
        open: 0,
        openTo: 0,
        wantOpen: false,
        hover: 0,
      });
    });
  }

  updateLabels(labels: ShelfCanvasLabels): void {
    this.labels = labels;
    this.renderer.domElement.setAttribute('aria-label', labels.canvasAria);
    for (const entry of this.books) {
      const nextBack = this.createBackTexture(entry.data);
      const nextPage = this.createPageTexture(entry.data);
      entry.backTex.dispose();
      entry.pageTex.dispose();
      entry.backTex = nextBack;
      entry.pageTex = nextPage;
      entry.backMat.map = nextBack;
      entry.backMat.needsUpdate = true;
      entry.pageMat.map = nextPage;
      entry.pageMat.needsUpdate = true;
    }
    this.wake();
  }

  goTo(index: number): void {
    if (this.books.length === 0) return;
    const clamped = clamp(Math.round(index), 0, this.books.length - 1);
    if (this.mode === 'inspect') {
      this.leaveInspect();
    }
    this.to = clamped;
    this.wake();
  }

  enterInspect(index?: number): void {
    if (this.books.length === 0) return;
    const target = clamp(Math.round(index ?? this.active), 0, this.books.length - 1);
    this.to = target;
    this.pos = target;
    if (this.active !== target) {
      this.active = target;
      this.options.onActiveChange?.(target);
    }
    this.mode = 'inspect';
    this.dragVel = 0;
    this.dragRot = Math.PI / 2;
    this.dragTo = -0.32;
    const entry = this.books[target];
    entry.wantOpen = false;
    entry.openTo = 0;
    this.options.onModeChange?.('inspect');
    this.options.onOpenChange?.(false);
    this.wake();
  }

  leaveInspect(): void {
    if (this.mode !== 'inspect') return;
    this.mode = 'browse';
    this.dragVel = 0;
    const entry = this.books[this.active];
    if (entry) {
      entry.wantOpen = false;
      entry.openTo = 0;
    }
    this.options.onModeChange?.('browse');
    this.options.onOpenChange?.(false);
    this.wake();
  }

  toggleOpen(): void {
    if (this.mode !== 'inspect') return;
    const entry = this.books[this.active];
    if (!entry) return;
    entry.wantOpen = !entry.wantOpen;
    if (entry.wantOpen) {
      const baseTurn = Math.round(this.dragTo / (Math.PI * 2)) * Math.PI * 2;
      this.dragTo = baseTurn + 0.34;
      this.dragVel = 0;
    }
    this.options.onOpenChange?.(entry.wantOpen);
    this.wake();
  }

  private worldHeightAt(z: number): number {
    return 2 * Math.max(1.5, CAMERA_Z - z) * Math.tan((CAMERA_FOV * Math.PI) / 360);
  }

  // Size books generously like book-archive.html while fitting cleanly inside narrow viewports
  private shelfScale(): number {
    const activeZ = this.isCompact ? 0.45 : 0.75;
    const worldH = this.worldHeightAt(activeZ);
    const byHeight = (worldH * (this.isCompact ? 0.62 : 0.73)) / BOOK_H;
    return this.isCompact ? Math.min(byHeight, 1.85) : Math.min(byHeight, 2.55);
  }

  private inspectScale(wantOpen: boolean): number {
    const aspect = this.width / Math.max(1, this.height);
    const z = wantOpen ? -0.35 : 0.4;
    const worldH = this.worldHeightAt(z);
    const worldW = worldH * aspect;
    if (wantOpen) {
      const byH = (worldH * 0.76) / BOOK_H;
      // Keep generous outer margin on both sides so tapping outside returns to the shelf easily
      const byW = (worldW * 0.72) / (BOOK_W * 2.04);
      return Math.min(byH, byW);
    }
    const byH = (worldH * 0.8) / BOOK_H;
    const byW = (worldW * 0.68) / BOOK_W;
    return Math.min(byH, byW);
  }

  private computeShelfTransform(o: number, posOut: THREE.Vector3, quatOut: THREE.Quaternion): void {
    const k = this.shelfScale();
    const a = clamp(1 - Math.abs(o));
    const gap = Math.sign(o) * clamp(Math.abs(o)) * (this.isCompact ? 0.28 : 0.34);
    const spacing = this.isCompact ? 0.23 : 0.255;
    const activeZ = this.isCompact ? 0.45 : 0.75;
    const backZ = this.isCompact ? -1.4 : -1.15;
    posOut.set((o * spacing + gap) * k, 0, mix(backZ, activeZ, a));
    this.tmpE.set(0, Math.PI / 2, 0, 'YXZ');
    quatOut.setFromEuler(this.tmpE);
  }

  private handleResize(): void {
    if (this.disposed) return;
    const rect = this.container.getBoundingClientRect();
    this.width = Math.max(1, Math.floor(rect.width));
    this.height = Math.max(1, Math.floor(rect.height));
    this.isCompact = typeof window !== 'undefined' ? window.innerWidth <= 767 : this.width <= 767;
    const dpr = Math.min(window.devicePixelRatio || 1, this.isCompact ? 1.5 : 2);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.width, this.height, false);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.wake();
  }

  private pickBook(clientX: number, clientY: number): number {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return -1;
    this.ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(((clientY - rect.top) / rect.height) * 2 - 1),
    );
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const targets =
      this.mode === 'inspect' && this.books[this.active]
        ? [this.books[this.active].group]
        : this.books.map((b) => b.group);
    const hit = this.raycaster.intersectObjects(targets, true)[0];
    const idx = hit?.object?.userData?.['bookIndex'];
    return typeof idx === 'number' ? idx : -1;
  }

  private handlePointerDown(e: PointerEvent): void {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const hitBook = this.pickBook(e.clientX, e.clientY);
    this.drag = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      lastX: e.clientX,
      lastT: performance.now(),
      startVal: this.mode === 'inspect' ? this.dragTo : this.to,
      moved: 0,
      vel: 0,
      hitBook,
      mode: this.mode,
      captured: false,
    };
    this.dragVel = 0;
  }

  private handlePointerMove(e: PointerEvent): void {
    if (this.disposed) return;
    if (this.drag && e.pointerId === this.drag.pointerId) {
      const dx = e.clientX - this.drag.x;
      const dy = e.clientY - this.drag.y;
      const dist = Math.hypot(dx, dy);
      this.drag.moved = Math.max(this.drag.moved, dist);

      if (!this.drag.captured && dist >= DRAG_THRESHOLD_PX) {
        if (Math.abs(dx) >= Math.abs(dy) * 0.8 || this.drag.mode === 'inspect') {
          this.drag.captured = true;
          try {
            this.renderer.domElement.setPointerCapture(e.pointerId);
          } catch {
            // Ignore capture errors on synthetic events
          }
          this.renderer.domElement.classList.add('is-dragging');
        } else {
          // Vertical scroll gesture: release drag immediately
          this.drag = null;
          return;
        }
      }

      if (!this.drag.captured) return;

      if (this.drag.mode === 'inspect') {
        this.dragTo = this.drag.startVal + (dx / Math.max(240, this.width)) * 7.2;
        const now = performance.now();
        const dt = Math.max(8, now - this.drag.lastT);
        this.drag.vel = (((e.clientX - this.drag.lastX) / Math.max(240, this.width)) * 7.2) / (dt / 1000);
        this.drag.lastX = e.clientX;
        this.drag.lastT = now;
      } else {
        const span = Math.max(200, this.width * (this.isCompact ? 0.28 : 0.13));
        this.to = clamp(this.drag.startVal - dx / span, -0.35, this.books.length - 0.65);
      }
      this.wake();
      return;
    }

    if (e.pointerType === 'mouse' && this.inViewport) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      const inside =
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;
      const nextHover = inside ? this.pickBook(e.clientX, e.clientY) : -1;
      if (nextHover !== this.hoverIndex) {
        this.hoverIndex = nextHover;
        this.renderer.domElement.classList.toggle('is-pointer', nextHover >= 0);
        if (this.mode === 'browse') {
          this.wake();
        }
      }
    }
  }

  private handlePointerUp(e: PointerEvent): void {
    if (!this.drag || e.pointerId !== this.drag.pointerId) return;
    const d = this.drag;
    this.drag = null;
    if (d.captured) {
      try {
        this.renderer.domElement.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore release errors
      }
    }
    this.renderer.domElement.classList.remove('is-dragging');

    if (d.mode === 'inspect') {
      if (d.moved < DRAG_THRESHOLD_PX) {
        if (d.hitBook === this.active) {
          this.toggleOpen();
        } else {
          this.leaveInspect();
        }
      } else {
        this.dragVel = clamp(d.vel, -8.5, 8.5);
        this.wake();
      }
      return;
    }

    if (d.moved < DRAG_THRESHOLD_PX) {
      if (d.hitBook >= 0) {
        if (d.hitBook === Math.round(this.pos)) {
          this.enterInspect(d.hitBook);
        } else {
          this.goTo(d.hitBook);
        }
      }
    } else {
      this.to = clamp(Math.round(this.to), 0, Math.max(0, this.books.length - 1));
      this.wake();
    }
  }

  private handlePointerCancel(): void {
    if (!this.drag) return;
    this.drag = null;
    this.renderer.domElement.classList.remove('is-dragging');
    if (this.mode === 'browse') {
      this.to = clamp(Math.round(this.to), 0, Math.max(0, this.books.length - 1));
    }
    this.wake();
  }

  private handleWheel(e: WheelEvent): void {
    // Only capture horizontal wheel/trackpad gestures so vertical page scrolling never gets trapped
    if (this.mode !== 'browse' || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    e.preventDefault();
    this.to = clamp(this.to + e.deltaX * 0.004, -0.3, Math.max(0, this.books.length - 0.7));
    clearTimeout(this.wheelSnapTimer);
    this.wheelSnapTimer = setTimeout(() => {
      if (!this.disposed) {
        this.to = clamp(Math.round(this.to), 0, Math.max(0, this.books.length - 1));
        this.wake();
      }
    }, 140);
    this.wake();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape' && this.mode === 'inspect') {
      e.preventDefault();
      this.leaveInspect();
      return;
    }
    if (this.mode === 'browse') {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.goTo(Math.round(this.to) + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.goTo(Math.round(this.to) - 1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        this.enterInspect();
      }
    } else {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.dragTo -= 0.55;
        this.wake();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.dragTo += 0.55;
        this.wake();
      } else if (e.key === 'o' || e.key === 'O' || e.key === 'Enter') {
        e.preventDefault();
        this.toggleOpen();
      }
    }
  }

  private wake(): void {
    if (this.disposed) return;
    this.needsRender = true;
    if (this.rafId || !this.inViewport || !this.tabVisible) return;
    this.lastTs = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
  }

  private stopRaf(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private readonly tick = (now: number): void => {
    this.rafId = 0;
    if (this.disposed || !this.inViewport || !this.tabVisible) return;

    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTs) / 1000));
    this.lastTs = now;

    const moving = this.updateState(dt);
    this.renderer.render(this.scene, this.camera);

    if (moving || this.needsRender) {
      this.needsRender = false;
      this.rafId = requestAnimationFrame(this.tick);
    }
  };

  private updateState(dt: number): boolean {
    const damp = this.reduceMotion ? 1 : 1 - Math.exp(-dt * 7.2);
    const fastDamp = this.reduceMotion ? 1 : 1 - Math.exp(-dt * 11);
    let moving = false;

    const nextPos = this.pos + (this.to - this.pos) * (this.reduceMotion ? 1 : 1 - Math.exp(-dt * 6.8));
    if (Math.abs(nextPos - this.to) > 0.0006) moving = true;
    this.pos = Math.abs(nextPos - this.to) <= 0.0006 ? this.to : nextPos;

    if (this.mode === 'browse' && this.books.length > 0) {
      const ni = clamp(Math.round(this.pos), 0, this.books.length - 1);
      if (ni !== this.active) {
        this.active = ni;
        this.options.onActiveChange?.(ni);
      }
    }

    const targetInspect = this.mode === 'inspect' ? 1 : 0;
    const nextInspect = this.inspect + (targetInspect - this.inspect) * (this.reduceMotion ? 1 : 1 - Math.exp(-dt * 5.6));
    if (Math.abs(nextInspect - targetInspect) > 0.0008) moving = true;
    this.inspect = Math.abs(nextInspect - targetInspect) <= 0.0008 ? targetInspect : nextInspect;

    if (!this.drag || this.drag.mode !== 'inspect') {
      if (Math.abs(this.dragVel) > 0.005) {
        this.dragTo += this.dragVel * dt;
        this.dragVel *= Math.exp(-dt * 2.8);
        moving = true;
      } else {
        this.dragVel = 0;
      }
    }
    const nextDragRot = this.dragRot + (this.dragTo - this.dragRot) * fastDamp;
    if (Math.abs(nextDragRot - this.dragTo) > 0.0008) moving = true;
    this.dragRot = Math.abs(nextDragRot - this.dragTo) <= 0.0008 ? this.dragTo : nextDragRot;

    const baseScale = this.shelfScale();
    const activeEntry = this.books[this.active];
    const openMode = this.mode === 'inspect' && Boolean(activeEntry?.wantOpen);
    const activeInspectScale = this.inspectScale(openMode);

    for (const entry of this.books) {
      const o = entry.index - this.pos;
      const hoverTarget = this.mode === 'browse' && entry.index === this.hoverIndex ? 1 : 0;
      entry.hover += (hoverTarget - entry.hover) * (this.reduceMotion ? 1 : Math.min(1, dt * 11));
      if (Math.abs(entry.hover - hoverTarget) > 0.002) moving = true;

      this.computeShelfTransform(o, this.tmpWp, this.tmpWq);
      this.tmpTp.copy(this.tmpWp);
      this.tmpTq.copy(this.tmpWq);
      let s = baseScale * (1 + entry.hover * 0.03);
      if (entry.hover > 0) this.tmpTp.y += entry.hover * 0.1;

      if (this.inspect > 0) {
        if (entry.index === this.active) {
          const offsetX = entry.wantOpen ? (BOOK_W * activeInspectScale) * 0.44 : 0;
          this.tmpV.set(offsetX, 0, entry.wantOpen ? -0.35 : 0.4);
          this.tmpTp.lerp(this.tmpV, this.inspect);
          s = mix(s, activeInspectScale, this.inspect);
          this.tmpE.set(0.04, this.dragRot, 0, 'YXZ');
          this.tmpQ.setFromEuler(this.tmpE);
          this.tmpTq.slerp(this.tmpQ, this.inspect);
          entry.openTo = entry.wantOpen && this.mode === 'inspect' ? 1 : 0;
        } else {
          // Gently push unselected books back into depth behind the inspected book
          const side = Math.sign(o) || 1;
          this.tmpV.set(
            this.tmpWp.x + side * (this.isCompact ? 2.1 : 3.4),
            this.tmpWp.y - 0.1,
            this.tmpWp.z - 5.2,
          );
          this.tmpTp.lerp(this.tmpV, this.inspect);
          s = mix(s, baseScale * 0.62, this.inspect);
          entry.openTo = 0;
        }
      } else {
        entry.openTo = 0;
      }

      this.tmpTs.setScalar(s);
      entry.group.position.lerp(this.tmpTp, damp);
      entry.group.quaternion.slerp(this.tmpTq, damp);
      entry.group.scale.lerp(this.tmpTs, damp);

      if (
        entry.group.position.distanceTo(this.tmpTp) > 0.002 ||
        1 - Math.abs(entry.group.quaternion.dot(this.tmpTq)) > 0.0002 ||
        Math.abs(entry.group.scale.x - s) > 0.002
      ) {
        moving = true;
      }

      const openTarget = entry.openTo;
      const nextOpen = entry.open + (openTarget - entry.open) * (this.reduceMotion ? 1 : 1 - Math.exp(-dt * 5.8));
      if (Math.abs(nextOpen - openTarget) > 0.001) moving = true;
      entry.open = Math.abs(nextOpen - openTarget) <= 0.001 ? openTarget : nextOpen;
      entry.hinge.rotation.y = -2.42 * smoothstep(entry.open);
    }

    return moving;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopRaf();
    clearTimeout(this.wheelSnapTimer);
    clearTimeout(this.readyTimer);
    this.resizeObserver.disconnect();
    this.intersectionObserver.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.onPointerDownBound);
    window.removeEventListener('pointermove', this.onPointerMoveBound);
    window.removeEventListener('pointerup', this.onPointerUpBound);
    window.removeEventListener('pointercancel', this.onPointerCancelBound);
    canvas.removeEventListener('wheel', this.onWheelBound);
    canvas.removeEventListener('keydown', this.onKeyDownBound);
    document.removeEventListener('visibilitychange', this.onVisibilityChangeBound);

    for (const entry of this.books) {
      entry.backTex.dispose();
      entry.pageTex.dispose();
    }
    this.disposableGeos.forEach((g) => g.dispose());
    this.disposableMats.forEach((m) => m.dispose());
    this.disposableTex.forEach((t) => t.dispose());

    this.renderer.dispose();
    this.renderer.forceContextLoss();
    canvas.remove();
  }
}

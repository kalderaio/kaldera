/**
 * The 3D view's drawing, on three.js. It draws a frame only when something changed, never on a timer: every setter
 * asks for one, and the browser is idle otherwise. Marks are points shaded as spheres, so 50 000 events cost one call,
 * and the time window and the slice are tested on the graphics card.
 */
import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Line,
  LineBasicMaterial,
  LineDashedMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Plane,
  Points,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Spherical,
  Sprite,
  SpriteMaterial,
  Texture,
  Vector3,
  WebGLRenderer,
  type Material,
  type Object3D,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { CAPTURE_EVENT } from "@openkaldera/ui";
import { niceStep, ticks } from "../geometry";
import { acrossSlice, cellIndices, contours, ellipsoidBasis, ellipsoidOf, groundProfile, heightRange, hillshade, nearestMark, ramp, RELIEF, sliceEnds, toWorld, type Grid, type Rgb, type Slice, type Uncertain } from "./maths";

export type StageMark = {
  key: string;
  id: string;
  x: number;
  y: number;
  up: number;
  /** 0 to 1 through the page's time range. */
  at: number;
  color: Rgb;
  /** Radius in pixels, as on the map. */
  radius: number;
  ring: boolean;
};
export type StageStation = { code: string; x: number; y: number; up: number };
export type StageTheme = { surface: string; fg: string; muted: string; line: string; accent: string };
export type StageBox = { half: number; top: number; bottom: number };
export type Preset = "perspective" | "top" | "south" | "east";
export type TerrainLook = { opacity: number; relief: boolean; contours: boolean };
export type StageText = { north: string; summitLevel: string; km: string };
export type StageEvents = { hover: (key: string | null, px: number, py: number) => void; select: (key: string | null) => void; lost: () => void };

const FOV = 32;
/** From above and from the sides the view is all but parallel, so positions read true against the axes at any depth. */
const FLAT_FOV = 3;
const halfTan = (fov: number) => Math.tan((fov * Math.PI) / 360);
/** Drawing order: marks first, so the ground can be laid over them as a tint, then lines and labels. */
const ORDER = { floor: 0, marks: 1, groundDepth: 2, ground: 3, lines: 4, ellipsoids: 5, plane: 6, stations: 8, labels: 9 };

const MARK_VERTEX = /* glsl */ `
  attribute vec3 tint; attribute float at; attribute float radius; attribute float ring;
  uniform vec2 window; uniform vec2 across; uniform vec2 slab; uniform float ratio; uniform float grow;
  varying vec3 vTint; varying float vRing; varying float vAge; varying float vRadius; varying float vHide;
  void main() {
    float side = dot(position.xz, across) - slab.x;
    vHide = (at < window.x - 1e-6 || at > window.y + 1e-6 || (slab.y >= 0.0 && abs(side) > slab.y)) ? 1.0 : 0.0;
    vTint = tint; vRing = ring; vAge = window.y > window.x ? clamp((at - window.x) / (window.y - window.x), 0.0, 1.0) : 1.0;
    vRadius = radius + grow;
    gl_Position = vHide > 0.5 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = 2.0 * (vRadius + 1.0) * ratio;
  }`;
const MARK_FRAGMENT = /* glsl */ `
  uniform vec3 paper; uniform vec3 rim; uniform float fade;
  varying vec3 vTint; varying float vRing; varying float vAge; varying float vRadius; varying float vHide;
  void main() {
    if (vHide > 0.5) discard;
    vec2 p = (gl_PointCoord - 0.5) * 2.0 * (vRadius + 1.0);
    float d = length(p);
    if (d > vRadius + 0.5) discard;
    if (vRing > 0.5 && d < vRadius - 1.6) discard;
    vec2 q = p / vRadius;
    float light = 0.72 + 0.38 * dot(normalize(vec3(q.x, -q.y, sqrt(max(0.0, 1.0 - dot(q, q))) + 0.35)), normalize(vec3(-0.5, 0.6, 0.75)));
    vec3 c = vRing > 0.5 ? vTint : mix(vTint * light, rim, d > vRadius - 0.9 ? 0.65 : 0.0);
    // Older events pale towards the page instead of turning see-through, which would need sorting.
    gl_FragColor = vec4(mix(paper, c, mix(1.0, 0.35 + 0.65 * vAge, fade)), 1.0);
  }`;
const LINK_VERTEX = /* glsl */ `
  attribute float at; attribute vec2 foot;
  uniform vec2 window; uniform vec2 across; uniform vec2 slab;
  void main() {
    float side = dot(foot, across) - slab.x;
    bool hide = at < window.x - 1e-6 || at > window.y + 1e-6 || (slab.y >= 0.0 && abs(side) > slab.y);
    gl_Position = hide ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
const LINK_FRAGMENT = /* glsl */ `uniform vec3 ink; void main() { gl_FragColor = vec4(ink, 1.0); }`;

/** Frees what a group holds on the graphics card, and empties it. */
function clear(group: Object3D): void {
  group.traverse((o) => {
    const m = o as Partial<Mesh>;
    m.geometry?.dispose();
    for (const mat of m.material ? ([] as Material[]).concat(m.material) : []) {
      (mat as SpriteMaterial).map?.dispose();
      mat.dispose();
    }
    if (o instanceof InstancedMesh) o.dispose();
  });
  group.clear();
}

export class Stage {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FOV, 1, 0.05, 1000);
  private readonly controls: OrbitControls;
  /** Everything in true kilometres; its vertical scale is the exaggeration. */
  private readonly world = new Group();
  private readonly groups = Object.fromEntries((["frame", "ground", "marks", "links", "ellipsoids", "plane", "stations", "focus"] as const).map((k) => [k, new Group()])) as Record<"frame" | "ground" | "marks" | "links" | "ellipsoids" | "plane" | "stations" | "focus", Group>;
  /** Parts of the frame that move to the side facing the reader. */
  private sides: { depth: Group; east: Group; north: Group; arrow: Group } | null = null;
  private readonly cut = new Plane(new Vector3(1, 0, 0), 1e6);
  private readonly uniforms = {
    window: { value: [0, 1] },
    across: { value: [1, 0] },
    slab: { value: [0, -1] },
    ratio: { value: 1 },
    grow: { value: 0 },
    fade: { value: 0 },
    paper: { value: new Color() },
    rim: { value: new Color() },
    ink: { value: new Color() },
  };
  private readonly abort = new AbortController();
  private theme: StageTheme;
  private box: StageBox = { half: 5, top: 3, bottom: -5 };
  private grid: Grid | null = null;
  private summitUp = 0;
  private look: TerrainLook = { opacity: 0.6, relief: true, contours: true };
  private marks: StageMark[] = [];
  private byKey = new Map<string, StageMark>();
  private slice: Slice | null = null;
  private window: [number, number] = [0, 1];
  private uncertain = new Map<string, Uncertain>();
  private allEllipsoids = false;
  private hovered: string | null = null;
  private selected: string | null = null;
  private exaggeration = 1;
  private frame = 0;
  private size = { w: 1, h: 1 };
  private dead = false;

  /** Throws when the browser cannot make a WebGL context. */
  constructor(
    private readonly canvas: HTMLCanvasElement,
    theme: StageTheme,
    private readonly text: StageText,
    private readonly events: StageEvents,
  ) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: "low-power" });
    this.renderer.localClippingEnabled = true;
    this.theme = theme;
    this.scene.add(this.world);
    this.world.add(...Object.values(this.groups));
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.zoomSpeed = 1.2;
    this.controls.addEventListener("change", this.request);
    const on = <K extends keyof HTMLElementEventMap>(type: K | string, fn: (e: HTMLElementEventMap[K]) => void) => canvas.addEventListener(type, fn as EventListener, { signal: this.abort.signal });
    on("webglcontextlost", (e: Event) => {
      e.preventDefault();
      this.dead = true;
      events.lost();
    });
    on(CAPTURE_EVENT, () => this.render());
    let down: [number, number] | null = null;
    on<"pointerdown">("pointerdown", (e) => (down = [e.clientX, e.clientY]));
    on<"pointermove">("pointermove", (e) => {
      if (e.buttons) return;
      const [px, py] = this.local(e);
      this.events.hover(this.pick(px, py), px, py);
    });
    on("pointerleave", () => this.events.hover(null, 0, 0));
    on<"pointerup">("pointerup", (e) => {
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) this.events.select(this.pick(...this.local(e)));
      down = null;
    });
    this.applyTheme();
  }

  dispose(): void {
    this.dead = true;
    cancelAnimationFrame(this.frame);
    this.abort.abort();
    this.controls.dispose();
    for (const g of Object.values(this.groups)) clear(g);
    this.renderer.dispose();
  }

  /** The next frame, once, however many things changed. */
  readonly request = (): void => {
    if (this.frame || this.dead) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  };

  render(): void {
    if (this.dead) return;
    this.faceReader();
    this.renderer.render(this.scene, this.camera);
  }

  resize(w: number, h: number): void {
    if (w < 1 || h < 1 || (w === this.size.w && h === this.size.h)) return;
    const first = this.size.w === 1;
    this.size = { w, h };
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.uniforms.ratio.value = ratio;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.scaleLabels();
    if (first) this.view("perspective");
    this.request();
  }

  setTheme(theme: StageTheme): void {
    this.theme = theme;
    this.applyTheme();
    this.drawFrame();
    this.drawGround();
    this.drawPlane();
    this.drawStations();
    this.drawFocus();
  }

  private applyTheme(): void {
    this.renderer.setClearColor(this.theme.surface);
    // The shaders write colours as they are, so they are kept as they are (no conversion to linear light).
    this.uniforms.paper.value.setStyle(this.theme.surface, "");
    this.uniforms.rim.value.setStyle(this.theme.surface, "");
    this.uniforms.ink.value.setStyle(this.theme.muted, "");
  }

  setBox(box: StageBox): void {
    this.box = box;
    this.drawFrame();
    this.drawPlane();
  }

  setGround(grid: Grid | null, summitUp: number): void {
    this.grid = grid;
    this.summitUp = summitUp;
    this.drawGround();
    this.drawPlane();
    this.drawFocus();
  }

  setLook(look: TerrainLook): void {
    const redraw = look.relief !== this.look.relief || look.contours !== this.look.contours;
    this.look = look;
    if (redraw) return this.drawGround();
    for (const o of this.groups.ground.children) if (o.name === "tint") ((o as Mesh).material as MeshBasicMaterial).opacity = look.opacity;
    for (const o of this.groups.ground.children) o.visible = o.name === "depth" ? look.opacity > 0.02 : true;
    this.request();
  }

  setStations(stations: StageStation[]): void {
    this.stationList = stations;
    this.drawStations();
  }
  private stationList: StageStation[] = [];

  setMarks(marks: StageMark[], links: [StageMark, StageMark][], uncertain: Map<string, Uncertain>): void {
    this.marks = marks;
    this.byKey = new Map(marks.map((m) => [m.key, m]));
    this.uncertain = uncertain;
    clear(this.groups.marks);
    clear(this.groups.links);
    if (marks.length) {
      const g = new BufferGeometry();
      g.setAttribute("position", new Float32BufferAttribute(marks.flatMap((m) => toWorld(m.x, m.y, m.up)), 3));
      g.setAttribute("tint", new Float32BufferAttribute(marks.flatMap((m) => m.color), 3));
      g.setAttribute("at", new Float32BufferAttribute(marks.map((m) => m.at), 1));
      g.setAttribute("radius", new Float32BufferAttribute(marks.map((m) => m.radius), 1));
      g.setAttribute("ring", new Float32BufferAttribute(marks.map((m) => (m.ring ? 1 : 0)), 1));
      const points = new Points(g, new ShaderMaterial({ vertexShader: MARK_VERTEX, fragmentShader: MARK_FRAGMENT, uniforms: this.uniforms }));
      points.frustumCulled = false;
      points.renderOrder = ORDER.marks;
      this.groups.marks.add(points);
    }
    if (links.length) {
      const g = new BufferGeometry();
      g.setAttribute("position", new Float32BufferAttribute(links.flatMap(([a, b]) => [...toWorld(a.x, a.y, a.up), ...toWorld(b.x, b.y, b.up)]), 3));
      g.setAttribute("at", new Float32BufferAttribute(links.flatMap(([a]) => [a.at, a.at]), 1));
      g.setAttribute("foot", new Float32BufferAttribute(links.flatMap(([a]) => [a.x, -a.y, a.x, -a.y]), 2));
      const lines = new LineSegments(g, new ShaderMaterial({ vertexShader: LINK_VERTEX, fragmentShader: LINK_FRAGMENT, uniforms: this.uniforms }));
      lines.frustumCulled = false;
      lines.renderOrder = ORDER.marks;
      this.groups.links.add(lines);
    }
    this.drawEllipsoids();
    this.drawFocus();
  }

  setFilter(window: [number, number], slice: Slice | null, fade: boolean): void {
    this.uniforms.fade.value = fade ? 1 : 0;
    this.window = window;
    const moved = slice !== this.slice;
    this.slice = slice;
    this.uniforms.window.value = window;
    const a = ((slice?.azimuth ?? 0) * Math.PI) / 180;
    this.uniforms.across.value = [Math.cos(a), Math.sin(a)]; // across = x cos a − y sin a, and z = −y
    this.uniforms.slab.value = slice ? [slice.offset, slice.thickness / 2] : [0, -1];
    if (moved) this.drawPlane();
    if (this.allEllipsoids) this.drawEllipsoids();
    this.request();
  }

  setEllipsoids(all: boolean): void {
    this.allEllipsoids = all;
    this.drawEllipsoids();
  }

  setFocus(hovered: string | null, selected: string | null): void {
    if (hovered === this.hovered && selected === this.selected) return;
    this.hovered = hovered;
    this.selected = selected;
    this.drawFocus();
  }

  /** A fuller uncertainty for one event (its ellipse's shorter axis and direction), once it is known. */
  setUncertain(key: string, u: Uncertain): void {
    this.uncertain.set(key, u);
    if (key === this.selected) this.drawFocus();
  }

  setExaggeration(k: number): void {
    if (k === this.exaggeration) return;
    const centre = this.controls.target.y / this.exaggeration;
    this.exaggeration = k;
    this.world.scale.y = k;
    const dy = centre * k - this.controls.target.y;
    this.controls.target.y += dy;
    this.camera.position.y += dy;
    this.controls.update();
    this.drawFrame();
  }

  // ---- the camera ------------------------------------------------------------------------------------------------

  view(preset: Preset): void {
    const { half, top, bottom } = this.box;
    const high = (top - bottom) * this.exaggeration;
    const target = new Vector3(0, ((top + bottom) / 2) * this.exaggeration, 0);
    const dir = { perspective: new Vector3(0.62, 0.42, 1), top: new Vector3(0, 1, 1e-4), south: new Vector3(0, 0.001, 1), east: new Vector3(1, 0.001, 0) }[preset].normalize();
    // What must fit: the box as the preset shows it, with room for the labels round it.
    const wide = preset === "perspective" ? half * 1.45 : half * 1.22;
    const tall = preset === "top" ? half * 1.22 : preset === "perspective" ? high * 0.5 + half * 0.62 : high * 0.5 * 1.25;
    this.camera.fov = preset === "perspective" ? FOV : FLAT_FOV;
    const t = halfTan(this.camera.fov);
    const near = preset === "top" ? high / 2 : preset === "perspective" ? half * 0.6 : half;
    const distance = Math.max(tall / t, wide / (t * this.camera.aspect)) + near;
    this.controls.target.copy(target);
    this.camera.position.copy(target).addScaledVector(dir, distance);
    this.camera.near = distance / 200;
    this.camera.far = distance * 12;
    this.camera.updateProjectionMatrix();
    this.controls.minDistance = (half / 20) * (halfTan(FOV) / t);
    this.controls.maxDistance = distance * 5;
    this.controls.update();
    this.scaleLabels();
    this.request();
  }

  /** Turns the view by degrees, as dragging does. */
  orbit(right: number, up: number): void {
    const offset = this.camera.position.clone().sub(this.controls.target);
    const s = new Spherical().setFromVector3(offset);
    s.theta += (right * Math.PI) / 180;
    s.phi = Math.max(1e-4, Math.min(Math.PI - 1e-4, s.phi - (up * Math.PI) / 180));
    this.camera.position.copy(this.controls.target).add(offset.setFromSpherical(s));
    this.controls.update();
    this.request();
  }

  zoom(factor: number): void {
    const offset = this.camera.position.clone().sub(this.controls.target);
    const d = Math.max(this.controls.minDistance, Math.min(this.controls.maxDistance, offset.length() * factor));
    this.camera.position.copy(this.controls.target).add(offset.setLength(d));
    this.controls.update();
    this.request();
  }

  // ---- choosing --------------------------------------------------------------------------------------------------

  private local(e: MouseEvent): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private shown(m: StageMark): boolean {
    return m.at >= this.window[0] - 1e-6 && m.at <= this.window[1] + 1e-6 && (!this.slice || Math.abs(acrossSlice(m.x, m.y, this.slice).across) <= this.slice.thickness / 2);
  }

  private pick(px: number, py: number): string | null {
    const v = new Vector3();
    const { marks, camera, size, exaggeration } = this;
    const shown = (m: StageMark) => this.shown(m);
    camera.updateMatrixWorld();
    function* candidates() {
      for (let i = 0; i < marks.length; i++) {
        const m = marks[i]!;
        if (!shown(m)) continue;
        v.set(m.x, m.up * exaggeration, -m.y).project(camera);
        if (v.z < -1 || v.z > 1) continue;
        yield { i, px: ((v.x + 1) / 2) * size.w, py: ((1 - v.y) / 2) * size.h, depth: v.z, r: m.radius };
      }
    }
    const i = nearestMark(candidates(), px, py);
    return i === null ? null : marks[i]!.key;
  }

  // ---- drawing ---------------------------------------------------------------------------------------------------

  private line(points: number[], color: string, opts: { opacity?: number; segments?: boolean; dashed?: number; order?: number; clip?: boolean } = {}): Line | LineSegments {
    const g = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(points, 3));
    const common = { color, transparent: (opts.opacity ?? 1) < 1, opacity: opts.opacity ?? 1, clippingPlanes: opts.clip ? [this.cut] : null };
    const m = opts.dashed ? new LineDashedMaterial({ ...common, dashSize: opts.dashed, gapSize: opts.dashed * 0.7 }) : new LineBasicMaterial(common);
    const l = opts.segments ? new LineSegments(g, m) : new Line(g, m);
    if (opts.dashed) l.computeLineDistances();
    l.renderOrder = opts.order ?? ORDER.lines;
    return l;
  }

  /** Text that keeps its size on the screen, haloed so it reads over anything. */
  private label(text: string, at: [number, number, number], o: { color?: string; anchor?: [number, number]; bold?: boolean; px?: number; mark?: boolean } = {}): Sprite {
    const px = o.px ?? 12;
    const c = document.createElement("canvas");
    const ctx = c.getContext("2d")!;
    const k = 2 * Math.min(2, window.devicePixelRatio || 1);
    const font = `${o.bold ? 600 : 400} ${px * k}px "Inter Variable", Inter, system-ui, sans-serif`;
    ctx.font = font;
    const pad = 3;
    const tri = o.mark ? 14 : 0;
    const w = Math.ceil(ctx.measureText(text).width / k) + 2 * pad + (text && tri ? 2 : 0) + tri;
    const h = px + 2 * pad + 2;
    c.width = w * k;
    c.height = h * k;
    ctx.font = font;
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3 * k;
    ctx.strokeStyle = this.theme.surface;
    if (o.mark) {
      ctx.beginPath();
      ctx.moveTo((pad + 6) * k, (h / 2 - 6) * k);
      ctx.lineTo((pad + 12) * k, (h / 2 + 4.5) * k);
      ctx.lineTo(pad * k, (h / 2 + 4.5) * k);
      ctx.closePath();
      ctx.stroke();
      ctx.fillStyle = this.theme.accent;
      ctx.fill();
    }
    const x = (pad + tri + (tri ? 2 : 0)) * k;
    ctx.strokeText(text, x, (h / 2 + 0.5) * k);
    ctx.fillStyle = o.color ?? this.theme.muted;
    ctx.fillText(text, x, (h / 2 + 0.5) * k);
    const map: Texture = new CanvasTexture(c);
    map.colorSpace = "srgb";
    const s = new Sprite(new SpriteMaterial({ map, transparent: true, depthTest: false, depthWrite: false, sizeAttenuation: false }));
    s.position.set(...at);
    const [ax, ay] = o.mark ? [(pad + 6) / w, 0.45] : (o.anchor ?? [0.5, 0.5]);
    s.center.set(ax!, ay!);
    s.userData.px = [w, h];
    s.renderOrder = ORDER.labels;
    this.scaleLabel(s);
    return s;
  }

  private scaleLabel(s: Sprite): void {
    const k = (2 * halfTan(this.camera.fov)) / this.size.h;
    const [w, h] = s.userData.px as [number, number];
    // Sprites take their parents' scale: undo the exaggeration.
    s.scale.set(w * k, (h * k) / this.exaggeration, 1);
  }

  private scaleLabels(): void {
    this.world.traverse((o) => {
      if (o instanceof Sprite) this.scaleLabel(o);
    });
  }

  private drawFrame(): void {
    const g = this.groups.frame;
    clear(g);
    const { half: h, top, bottom } = this.box;
    const { line, muted } = this.theme;
    const n = (v: number) => String(Math.round(v * 100) / 100).replace("-", "−");
    const across = ticks(-h, h, 6);
    const floor: number[] = [];
    for (const v of across) floor.push(...toWorld(v, -h, bottom), ...toWorld(v, h, bottom), ...toWorld(-h, v, bottom), ...toWorld(h, v, bottom));
    g.add(this.line(floor, line, { segments: true, order: ORDER.floor }));
    const c = [[-h, -h], [h, -h], [h, h], [-h, h]] as const;
    const edges: number[] = [];
    c.forEach(([x, y], i) => {
      const [x2, y2] = c[(i + 1) % 4]!;
      edges.push(...toWorld(x, y, bottom), ...toWorld(x2, y2, bottom), ...toWorld(x, y, bottom), ...toWorld(x, y, top));
    });
    g.add(this.line(edges, muted, { segments: true, opacity: 0.55, order: ORDER.floor }));

    // The axes, drawn at the origin and moved to the edges that face the reader.
    const depth = new Group();
    const east = new Group();
    const north = new Group();
    const tick = h * 0.025;
    for (const v of ticks(-top, -bottom, 6)) depth.add(this.label(n(v), [0, -v, 0], { anchor: [1.15, 0.5] }));
    depth.add(this.label(this.text.km, [0, top, 0], { anchor: [1.1, -0.3] }));
    for (const v of across) {
      if (Math.abs(v) > h * 0.97) continue;
      east.add(this.line([...toWorld(v, 0, bottom), ...toWorld(v, -tick, bottom)], muted, { order: ORDER.floor }), this.label(n(v), toWorld(v, -tick * 2.2, bottom)));
      north.add(this.line([...toWorld(0, v, bottom), ...toWorld(tick, v, bottom)], muted, { order: ORDER.floor }), this.label(n(v), toWorld(tick * 2.2, v, bottom)));
    }
    // North: an arrow on the floor beyond the box.
    const arrow = new Mesh(new ConeGeometry(h * 0.028, h * 0.1, 20), new MeshBasicMaterial({ color: this.theme.fg }));
    arrow.rotation.x = -Math.PI / 2;
    arrow.position.set(...toWorld(0, h * 1.12, bottom));
    const compass = new Group();
    compass.add(arrow, this.line([...toWorld(0, h * 1.01, bottom), ...toWorld(0, h * 1.08, bottom)], this.theme.fg), this.label(this.text.north, toWorld(0, h * 1.24, bottom), { bold: true, px: 14, color: this.theme.fg }));
    this.sides = { depth, east, north, arrow: compass };
    g.add(depth, east, north, compass);
    this.scaleLabels();
    this.request();
  }

  /** Puts the axes on the near edges, and cuts the ground on the reader's side of the slicing plane. */
  private faceReader(): void {
    this.camera.updateMatrixWorld();
    const eye = this.camera.position.clone().sub(this.controls.target);
    const h = this.box.half;
    if (this.sides) {
      const east = eye.x >= 0 ? 1 : -1;
      const south = eye.z >= 0 ? 1 : -1;
      this.sides.east.position.z = south * h;
      this.sides.east.scale.z = south;
      this.sides.north.position.x = east * h;
      this.sides.north.scale.x = east;
      // An axis seen end-on would pile its numbers on one spot.
      const along = eye.clone().normalize();
      this.sides.east.visible = Math.abs(along.x) < 0.985;
      this.sides.north.visible = this.sides.arrow.visible = Math.abs(along.z) < 0.985;
      this.sides.depth.visible = Math.abs(along.y) < 0.985;
      // The depth scale stands on the corner furthest to the left on the screen.
      const right = new Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
      let least = Infinity;
      for (const x of [-h, h]) {
        for (const z of [-h, h]) {
          const s = x * right.x + z * right.z;
          if (s < least) {
            least = s;
            this.sides.depth.position.set(x, 0, z);
          }
        }
      }
    }
    if (this.slice) {
      const a = (this.slice.azimuth * Math.PI) / 180;
      const n = new Vector3(Math.cos(a), 0, Math.sin(a));
      const near = n.dot(this.camera.position) - this.slice.offset > 0 ? -1 : 1;
      this.cut.set(n.multiplyScalar(near), -near * this.slice.offset);
    } else {
      this.cut.set(this.cut.normal.set(1, 0, 0), 1e6);
    }
  }

  private drawGround(): void {
    const g = this.groups.ground;
    clear(g);
    const { opacity } = this.look;
    if (this.grid) {
      const grid = this.grid;
      const pos = new Float32Array(grid.up.length * 3);
      const col = new Float32Array(grid.up.length * 3);
      const range = heightRange(grid) ?? [0, 1];
      const shade = hillshade(grid);
      const paint = new Color();
      for (let r = 0, i = 0; r < grid.rows; r++) {
        for (let c = 0; c < grid.cols; c++, i++) {
          const up = grid.up[i]!;
          pos.set(toWorld(grid.x0 + c * grid.step, grid.y0 + r * grid.step, Number.isNaN(up) ? 0 : up), i * 3);
          const base: Rgb = this.look.relief ? ramp(RELIEF, (up - range[0]) / Math.max(0.05, range[1] - range[0])) : [0.78, 0.78, 0.78];
          const k = 0.42 + 0.72 * shade[i]!;
          paint.setRGB(Math.min(1, base[0] * k), Math.min(1, base[1] * k), Math.min(1, base[2] * k), "srgb");
          col.set([paint.r, paint.g, paint.b], i * 3);
        }
      }
      const geometry = () => {
        const b = new BufferGeometry();
        b.setAttribute("position", new BufferAttribute(pos, 3));
        b.setAttribute("color", new BufferAttribute(col, 3));
        b.setIndex(new BufferAttribute(index, 1));
        return b;
      };
      const index = cellIndices(grid);
      // First only its depth, then its colour once: a ridge in front hides the slopes behind it, and the marks,
      // drawn before, show through as much as the opacity lets them.
      const depth = new Mesh(geometry(), new MeshBasicMaterial({ colorWrite: false, side: DoubleSide, clippingPlanes: [this.cut], polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, transparent: true }));
      depth.name = "depth";
      depth.renderOrder = ORDER.groundDepth;
      depth.visible = opacity > 0.02;
      const tint = new Mesh(geometry(), new MeshBasicMaterial({ vertexColors: true, transparent: true, opacity, side: DoubleSide, clippingPlanes: [this.cut], depthWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
      tint.name = "tint";
      tint.renderOrder = ORDER.ground;
      g.add(depth, tint);
      if (this.look.contours) {
        const minor: number[] = [];
        const major: number[] = [];
        for (const l of contours(grid).lines) for (let i = 0; i < l.xy.length; i += 2) (l.major ? major : minor).push(...toWorld(l.xy[i]!, l.xy[i + 1]!, l.up));
        g.add(this.line(minor, "#3a2f28", { segments: true, opacity: 0.35, clip: true }), this.line(major, "#3a2f28", { segments: true, opacity: 0.85, clip: true }));
      }
    } else {
      // No elevation model: a flat level at the summit's height, named as what it is.
      const h = this.box.half;
      const c = [[-h, -h], [h, -h], [h, h], [-h, h], [-h, -h]].flatMap(([x, y]) => toWorld(x!, y!, this.summitUp));
      const quad = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(c.slice(0, 12), 3));
      quad.setIndex([0, 1, 2, 0, 2, 3]);
      const m = new Mesh(quad, new MeshBasicMaterial({ color: this.theme.muted, transparent: true, opacity: 0.1, side: DoubleSide, depthWrite: false }));
      m.renderOrder = ORDER.ground;
      g.add(m, this.line(c, this.theme.muted, { dashed: h / 25 }), this.label(this.text.summitLevel, toWorld(-h, h, this.summitUp), { anchor: [0.5, -0.2] }));
    }
    this.scaleLabels();
    this.request();
  }

  private drawPlane(): void {
    const g = this.groups.plane;
    clear(g);
    const ends = this.slice && sliceEnds(this.slice, this.box.half);
    if (this.slice && ends) {
      const [[ax, ay], [bx, by]] = ends;
      const { top, bottom } = this.box;
      const ring = [toWorld(ax, ay, bottom), toWorld(bx, by, bottom), toWorld(bx, by, top), toWorld(ax, ay, top)];
      const quad = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(ring.flat(), 3));
      quad.setIndex([0, 1, 2, 0, 2, 3]);
      const m = new Mesh(quad, new MeshBasicMaterial({ color: this.theme.accent, transparent: true, opacity: 0.07, side: DoubleSide, depthWrite: false }));
      m.renderOrder = ORDER.plane;
      g.add(m, this.line([...ring, ring[0]!].flat(), this.theme.accent), this.label("A", toWorld(ax, ay, top), { bold: true, px: 13, color: this.theme.accent, anchor: [0.5, -0.1] }), this.label("B", toWorld(bx, by, top), { bold: true, px: 13, color: this.theme.accent, anchor: [0.5, -0.1] }));
      const profile = this.grid ? groundProfile(this.grid, this.slice, this.box.half) : [];
      if (profile.length > 1) g.add(this.line(profile.flatMap(([x, y, up]) => toWorld(x, y, up)), this.theme.fg));
    }
    this.scaleLabels();
    this.request();
  }

  private drawStations(): void {
    const g = this.groups.stations;
    clear(g);
    for (const s of this.stationList) g.add(this.label(s.code, toWorld(s.x, s.y, s.up), { mark: true, bold: true, px: 11, color: this.theme.fg }));
    this.scaleLabels();
    this.request();
  }

  private ellipsoid(m: StageMark): Matrix4 | null {
    const u = this.uncertain.get(m.key);
    const e = u && ellipsoidOf(u);
    if (!e) return null;
    const [a, b, c] = ellipsoidBasis(e).map((v) => new Vector3(...v)) as [Vector3, Vector3, Vector3];
    return new Matrix4().makeBasis(a, b, c).setPosition(...toWorld(m.x, m.y, m.up));
  }

  private drawEllipsoids(): void {
    const g = this.groups.ellipsoids;
    clear(g);
    if (this.allEllipsoids) {
      const list = this.marks.filter((m) => !m.ring && this.shown(m)).map((m) => [m, this.ellipsoid(m)] as const).filter((x): x is [StageMark, Matrix4] => x[1] !== null);
      if (list.length) {
        const mesh = new InstancedMesh(new SphereGeometry(1, 20, 12), new MeshBasicMaterial({ transparent: true, opacity: 0.09, depthWrite: false }), list.length);
        const c = new Color();
        list.forEach(([m, matrix], i) => {
          mesh.setMatrixAt(i, matrix);
          mesh.setColorAt(i, c.setRGB(...m.color, "srgb"));
        });
        mesh.frustumCulled = false;
        mesh.renderOrder = ORDER.ellipsoids;
        g.add(mesh);
      }
    }
    this.request();
  }

  /** The event under the pointer and the chosen one: a ring, and for the chosen one its ellipsoid and a plumb line. */
  private drawFocus(): void {
    const g = this.groups.focus;
    clear(g);
    for (const [key, chosen] of [[this.hovered, false], [this.selected, true]] as const) {
      const m = key === null ? undefined : this.byKey.get(key);
      if (!m) continue;
      const halo = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(toWorld(m.x, m.y, m.up), 3));
      const ink = new Color().setStyle(chosen ? this.theme.accent : this.theme.fg, "");
      halo.setAttribute("tint", new Float32BufferAttribute([ink.r, ink.g, ink.b], 3));
      halo.setAttribute("at", new Float32BufferAttribute([m.at], 1));
      halo.setAttribute("radius", new Float32BufferAttribute([m.radius], 1));
      halo.setAttribute("ring", new Float32BufferAttribute([1], 1));
      const p = new Points(halo, new ShaderMaterial({ vertexShader: MARK_VERTEX, fragmentShader: MARK_FRAGMENT, uniforms: { ...this.uniforms, grow: { value: 3.5 }, fade: { value: 0 } }, depthTest: false, transparent: true }));
      p.frustumCulled = false;
      p.renderOrder = ORDER.stations;
      g.add(p);
      if (!chosen) continue;
      const { top, bottom } = this.box;
      g.add(this.line([...toWorld(m.x, m.y, bottom), ...toWorld(m.x, m.y, top)], this.theme.accent, { dashed: (top - bottom) / 60 }));
      const matrix = this.ellipsoid(m);
      if (matrix) {
        const ball = new Mesh(new SphereGeometry(1, 40, 24), new MeshBasicMaterial({ color: this.theme.accent, transparent: true, opacity: 0.18, depthWrite: false, depthTest: false }));
        const rings: number[] = [];
        for (const plane of [0, 1, 2]) {
          for (let i = 0; i < 64; i++) {
            for (const k of [i, i + 1]) {
              const a = (k / 64) * 2 * Math.PI;
              const v = [Math.cos(a), Math.sin(a)];
              rings.push(...(plane === 0 ? [v[0]!, 0, v[1]!] : plane === 1 ? [v[0]!, v[1]!, 0] : [0, v[0]!, v[1]!]));
            }
          }
        }
        const cage = this.line(rings, this.theme.accent, { segments: true, opacity: 0.9 });
        (cage.material as LineBasicMaterial).depthTest = false;
        for (const o of [ball, cage]) {
          o.matrixAutoUpdate = false;
          o.matrix.copy(matrix);
          o.renderOrder = ORDER.ellipsoids;
          g.add(o);
        }
      }
    }
    this.request();
  }
}

/** A round number of kilometres for one square of the floor grid, as the axes use. */
export const gridStep = (half: number) => niceStep(2 * half, 6);

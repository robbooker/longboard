import {
  AmbientLight, BufferGeometry, DirectionalLight, DoubleSide, ExtrudeGeometry,
  Group, Mesh, MeshPhongMaterial, OrthographicCamera, Scene, Shape, WebGLRenderer, type Vector2,
} from "three";
import { SVGLoader } from "three/examples/jsm/loaders/SVGLoader.js";

// Points that all but touch (where a circle closes) would leave a nick in the edge.
function clean(points: Vector2[]) {
  const kept: Vector2[] = [];
  for (const p of points) if (!kept.length || p.distanceTo(kept[kept.length - 1]) > 0.05) kept.push(p);
  if (kept.length > 3 && kept[kept.length - 1].distanceTo(kept[0]) < 0.05) kept.pop();
  return kept;
}

function smooth(shape: Shape) {
  const { shape: outline, holes } = shape.extractPoints(48);
  const result = new Shape(clean(outline));
  result.holes = holes.map(hole => new Shape(clean(hole)));
  return result;
}

function buildPin(pin: Group, svg: SVGSVGElement) {
  const { paths } = new SVGLoader().parse(new XMLSerializer().serializeToString(svg));
  function layer(geometry: BufferGeometry, color: string, z: number, metal = false) {
    // Curve the reflections on the flat enamel faces.
    const { position, normal } = geometry.attributes;
    for (let i = 0; i < normal.count; i++) {
      if (normal.getZ(i) > 0.99) {
        normal.setXYZ(i, (position.getX(i) - 24) / 85, (position.getY(i) - 24) / 85, 1);
      }
    }
    const mesh = new Mesh(geometry, new MeshPhongMaterial({
      color, side: DoubleSide, specular: metal ? 0xffedc5 : 0x777777, shininess: metal ? 48 : 90,
    }));
    mesh.scale.y = -1;
    mesh.position.set(-24, 24, z);
    pin.add(mesh);
  }

  paths.forEach((path, i) => {
    const style = path.userData!.style;
    const shapes = style.fill === "none" || path.subPaths.every(p => p.curves.length === 1 && p.curves[0].type === "LineCurve")
      ? [] : SVGLoader.createShapes(path).map(smooth);
    function relief(color: string, z: number, depth: number, offset = 0, bevel = 0.13) {
      layer(new ExtrudeGeometry(shapes, {
        depth, bevelOffset: offset, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3,
      }), color, z, bevel > 0.2);
    }
    // Each drawing starts with a filled silhouette and a centered border.
    if (!i) {
      const half = style.strokeWidth / 2;
      relief("#d9ae65", -2.6, 4.6, half, 0.55);
      relief(style.stroke, 2.5, 0.25, half - 0.32, 0.27);
      relief(style.fill, 3, 0.14, -half);
      return;
    }
    const z = 3.3 + i * 0.24;
    if (style.fill !== "none" && shapes.length) relief(style.fill, 3.15, z - 3.15);
    if (style.stroke && style.stroke !== "none") {
      for (const sub of path.subPaths) {
        const raw = sub.getPoints(32);
        const points = clean(raw);
        // The same point first and last tells three the ring is closed.
        if (raw[0].distanceTo(raw[raw.length - 1]) < 0.05) points.push(points[0].clone());
        const stroke = SVGLoader.pointsToStroke(points, style);
        if (stroke) layer(stroke, style.stroke, z + 0.14);
      }
    }
  });
}

export function createBadgeScene(host: HTMLElement) {
  const renderer = new WebGLRenderer({ alpha: true, antialias: true });
  const canvas = renderer.domElement;
  const scene = new Scene();
  const camera = new OrthographicCamera(-24, 24, 24, -24, 1, 120);
  camera.position.z = 70;
  const pin = new Group();
  const key = new DirectionalLight(0xfff8ee, 1.95);
  key.position.set(-3, 4, 8);
  const edge = new DirectionalLight(0xffe0af, 2.5);
  edge.position.set(5, -2, -4);
  scene.add(pin, key, edge, new AmbientLight(0xffffff, 1.5));
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(160, 160, false);
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-keyshortcuts", "ArrowLeft ArrowRight");

  let frame = 0;
  let drag: { id: number; x: number; y: number } | undefined;
  function clear() {
    cancelAnimationFrame(frame);
    drag = undefined;
    for (const mesh of pin.children as Mesh<BufferGeometry, MeshPhongMaterial>[]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    pin.clear();
  }
  function draw() {
    renderer.render(scene, camera);
  }
  function turn(from: number, to: number, duration: number) {
    cancelAnimationFrame(frame);
    const start = performance.now();
    const tilt = pin.rotation.x;
    function step(now: number) {
      const t = Math.max(0, Math.min(1, (now - start) / duration));
      const ease = (1 - Math.cos(t * Math.PI)) / 2;
      pin.rotation.set(tilt * (1 - ease), from + (to - from) * ease, 0);
      if (t === 1) pin.rotation.set(0, 0, 0);
      else frame = requestAnimationFrame(step);
      draw();
    }
    frame = requestAnimationFrame(step);
  }
  const full = 2 * Math.PI;
  canvas.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0) return;
    e.stopPropagation();
    canvas.setPointerCapture(e.pointerId);
    cancelAnimationFrame(frame);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  canvas.onpointermove = e => {
    if (drag?.id !== e.pointerId) return;
    pin.rotation.y += (e.clientX - drag.x) * 0.025;
    pin.rotation.x = Math.max(-1.3, Math.min(1.3, pin.rotation.x + (e.clientY - drag.y) * 0.02));
    drag.x = e.clientX;
    drag.y = e.clientY;
    draw();
  };
  canvas.onlostpointercapture = () => {
    if (!drag) return;
    drag = undefined;
    const angle = pin.rotation.y;
    turn(angle, Math.round(angle / full) * full, 520);
  };
  canvas.onkeydown = e => {
    if (drag || !["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    e.preventDefault();
    const angle = pin.rotation.y;
    turn(angle, (e.key === "ArrowRight" ? Math.floor(angle / full) + 1 : Math.ceil(angle / full) - 1) * full, 1100);
  };
  function dispose() {
    clear();
    canvas.removeEventListener("webglcontextlost", dispose);
    canvas.remove();
    renderer.dispose();
    renderer.forceContextLoss();
  }
  canvas.addEventListener("webglcontextlost", dispose);
  return {
    show(svg: SVGSVGElement, name: string) {
      clear();
      buildPin(pin, svg);
      canvas.setAttribute("aria-label", name);
      pin.rotation.set(0, 0, 0);
      draw();
      if (!canvas.parentNode) host.append(canvas);
      turn(0, full, 1650);
    },
    dispose,
  };
}

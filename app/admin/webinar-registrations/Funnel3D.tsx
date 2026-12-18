"use client";

// The turnable 3D funnel on /admin/webinar-registrations. Loaded with next/dynamic (ssr: false) from
// this admin page only, so three.js never enters any other page's bundle. It is a showpiece: the
// bars beside it carry the exact numbers. Stage width is by area (square root of the share).

import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import type { FunnelStep } from "@/lib/webinar/charts";
import styles from "./WebinarCharts.module.css";

const STAGE_HEIGHT = 0.62;
const STAGE_GAP = 0.09;
const MAX_RADIUS = 1.55;
const MIN_RADIUS = 0.14;
const SIDES = 6;

function stageRadius(step: FunnelStep, fallback: number): number {
  if (step.ofRegistered === null) return fallback;
  return Math.max(MIN_RADIUS, Math.sqrt(step.ofRegistered) * MAX_RADIUS);
}

export default function Funnel3D({
  steps,
  active,
  onActive,
  onFail,
}: {
  steps: FunnelStep[];
  active: string | null;
  onActive: (key: string | null) => void;
  /** Called when WebGL cannot start, so the page keeps the bars only. */
  onFail: () => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const labelRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const activeRef = useRef<string | null>(active);
  const dirtyRef = useRef(true);
  const callbacks = useRef({ onActive, onFail });
  callbacks.current = { onActive, onFail };

  useEffect(() => {
    activeRef.current = active;
    dirtyRef.current = true;
  }, [active]);

  const shape = steps.map((step) => `${step.key}:${step.ofRegistered ?? "x"}`).join("|");

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
    } catch {
      callbacks.current.onFail();
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    const canvas = renderer.domElement;
    canvas.className = styles.stageCanvas;
    canvas.setAttribute("aria-hidden", "true");
    host.prepend(canvas);

    const css = getComputedStyle(host);
    const accent = new THREE.Color((css.getPropertyValue("--wr-accent") || "#a8342e").trim());
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
    scene.add(new THREE.AmbientLight(0xffffff, 1.5));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(3, 5, 4);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.6);
    fill.position.set(-4, 1, -2);
    scene.add(fill);

    const group = new THREE.Group();
    // Sits left of centre so the stage labels have room on the right.
    group.position.x = -1.05;
    scene.add(group);
    const totalHeight = steps.length * STAGE_HEIGHT + (steps.length - 1) * STAGE_GAP;
    const disposables: { dispose: () => void }[] = [];
    const meshes: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshStandardMaterial>[] = [];
    const radii: number[] = [];
    let previous = MAX_RADIUS;
    for (const step of steps) {
      previous = stageRadius(step, previous);
      radii.push(previous);
    }
    steps.forEach((step, i) => {
      const top = radii[i];
      const bottom = i + 1 < radii.length ? Math.max(radii[i + 1], top * 0.55) : top * 0.8;
      const geometry = new THREE.CylinderGeometry(top, Math.min(top, bottom), STAGE_HEIGHT, SIDES, 1, false);
      const color = accent.clone().offsetHSL(0, 0, 0.1 - i * 0.045);
      const material = new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.62, metalness: 0.05 });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.y = totalHeight / 2 - STAGE_HEIGHT / 2 - i * (STAGE_HEIGHT + STAGE_GAP);
      mesh.userData.key = step.key;
      mesh.userData.radius = top;
      group.add(mesh);
      meshes.push(mesh);
      disposables.push(geometry, material);
    });

    let yaw = 0.5;
    let tilt = 0.42;
    let spinning = true;
    let width = 0;
    let height = 0;

    const resize = () => {
      width = host.clientWidth;
      height = host.clientHeight;
      if (width <= 0 || height <= 0) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      // Pull back on narrow stages so the widest stage and its labels still fit.
      const distance = Math.max(8.6, 8.6 * (0.95 / camera.aspect));
      camera.position.set(0, 0, distance);
      camera.updateProjectionMatrix();
      dirtyRef.current = true;
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const point = new THREE.Vector3();
    const edgePoint = new THREE.Vector3();
    const placeLabels = () => {
      meshes.forEach((mesh, i) => {
        const label = labelRefs.current[i];
        if (!label) return;
        point.set(0, mesh.position.y, 0).applyEuler(group.rotation).add(group.position);
        edgePoint.copy(point);
        edgePoint.x += mesh.userData.radius as number;
        point.project(camera);
        edgePoint.project(camera);
        const y = (1 - (point.y + 1) / 2) * height;
        const edge = ((edgePoint.x + 1) / 2) * width;
        label.style.transform = `translate(${Math.round(edge + 10)}px, ${Math.round(y)}px) translateY(-50%)`;
        label.style.opacity = "1";
      });
    };

    const paint = () => {
      group.rotation.set(tilt, yaw, 0);
      for (const mesh of meshes) {
        const on = activeRef.current === mesh.userData.key;
        mesh.material.emissive.set(on ? 0xffffff : 0x000000);
        mesh.material.emissiveIntensity = on ? 0.22 : 0;
      }
      renderer.render(scene, camera);
      placeLabels();
    };

    let frame = 0;
    let last = performance.now();
    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      const dt = Math.min(64, now - last);
      last = now;
      if (spinning) {
        yaw += dt * 0.00035;
        dirtyRef.current = true;
      }
      if (dirtyRef.current && width > 0 && height > 0) {
        dirtyRef.current = false;
        paint();
      }
    };
    frame = requestAnimationFrame(loop);

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let drag: { x: number; y: number; id: number; touch: boolean } | null = null;
    let hovered: string | null = null;

    const pick = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObjects(meshes, false)[0];
      const next = hit ? (hit.object.userData.key as string) : null;
      if (next !== hovered) {
        hovered = next;
        callbacks.current.onActive(next);
      }
    };
    const onDown = (event: PointerEvent) => {
      spinning = false;
      drag = { x: event.clientX, y: event.clientY, id: event.pointerId, touch: event.pointerType === "touch" };
      pick(event);
    };
    const onMove = (event: PointerEvent) => {
      if (drag && drag.id === event.pointerId) {
        yaw += (event.clientX - drag.x) * 0.012;
        // A finger moving up or down scrolls the page (touch-action: pan-y), so only a mouse tilts.
        if (!drag.touch) tilt = Math.min(1.1, Math.max(-0.25, tilt + (event.clientY - drag.y) * 0.008));
        drag.x = event.clientX;
        drag.y = event.clientY;
        dirtyRef.current = true;
      } else if (event.pointerType !== "touch") {
        pick(event);
      }
    };
    const onUp = (event: PointerEvent) => {
      if (drag && drag.id === event.pointerId) drag = null;
    };
    const onLeave = () => {
      if (hovered !== null) {
        hovered = null;
        callbacks.current.onActive(null);
      }
    };
    const onLost = (event: Event) => {
      event.preventDefault();
      callbacks.current.onFail();
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerleave", onLeave);
    canvas.addEventListener("webglcontextlost", onLost);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("webglcontextlost", onLost);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      for (const item of disposables) item.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    };
    // Rebuilt only when the stage sizes change; hover and callbacks go through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape]);

  return (
    <div className={styles.stage3d} ref={hostRef} data-testid="funnel-3d">
      {steps.map((step, i) => (
        <span
          key={step.key}
          ref={(el) => {
            labelRefs.current[i] = el;
          }}
          className={active === step.key ? `${styles.stageLabel} ${styles.stageLabelOn}` : styles.stageLabel}
          aria-hidden="true"
        >
          <span className={styles.stageLabelCount}>{step.count === null ? "-" : step.count.toLocaleString("en-US")}</span>
          <span>{step.label}</span>
        </span>
      ))}
      <span className={styles.stageHint}>Drag to turn</span>
    </div>
  );
}

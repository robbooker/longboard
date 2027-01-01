import { BufferAttribute, BufferGeometry, Points, Scene, ShaderMaterial, Vector3 } from "three";

/** One burst at a time. The GPU moves the same points along their arcs each time. */
export function createSparks(scene: Scene, count: number) {
  const geometry = new BufferGeometry();
  const velocities = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const angle = i * 2.4;
    const speed = 1.2 + Math.random() * 2.6;
    velocities[i * 3] = Math.cos(angle) * speed;
    velocities[i * 3 + 1] = 2.6 + Math.random() * 3.5;
    velocities[i * 3 + 2] = Math.sin(angle) * speed;
    sizes[i] = 3 + Math.random() * 2.5;
  }
  geometry.setAttribute("position", new BufferAttribute(velocities, 3));
  geometry.setAttribute("size", new BufferAttribute(sizes, 1));
  const uniforms = { age: { value: 0 }, ratio: { value: 1 } };
  const material = new ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: `
      uniform float age, ratio;
      attribute float size;
      varying float warmth;
      void main() {
        vec3 offset = position * age;
        offset.y -= 4.9 * age * age;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(offset, 1.);
        gl_PointSize = size * ratio;
        warmth = (size - 3.) / 2.5;
      }`,
    fragmentShader: `
      uniform float age;
      varying float warmth;
      void main() {
        float r = length(gl_PointCoord - 0.5);
        vec3 gold = mix(vec3(1., .61, .04), vec3(1., .93, .45), warmth);
        vec3 color = mix(gold, vec3(.73, .34, .01), smoothstep(.21, .42, r));
        float fade = 1. - smoothstep(.48, 1.4, age);
        gl_FragColor = vec4(color, fade * (1. - smoothstep(.36, .5, r)));
      }`,
  });
  const points = new Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 4; // Ticker sprites draw at 6 and above.
  scene.add(points);
  const stats = { active: 0, glowId: -1 };
  let start = 0;
  function clear() {
    stats.active = 0;
    stats.glowId = -1;
    points.visible = false;
    geometry.setDrawRange(0, 0);
  }
  clear();

  return {
    stats,
    clear,
    fire(id: number, crown: Vector3, reduced: boolean, now: number, scale = 1) {
      clear();
      start = now;
      if (reduced) {
        stats.glowId = id;
        return;
      }
      points.position.copy(crown);
      points.scale.setScalar(scale);
      points.visible = true;
      stats.active = count;
      geometry.setDrawRange(0, count);
    },
    update(now: number, reduced: boolean, ratio: number) {
      if (!points.visible && stats.glowId < 0) return;
      const elapsed = now - start;
      if (elapsed >= (points.visible ? 1400 : 1000) || (points.visible && reduced)) return clear();
      uniforms.age.value = elapsed / 1000;
      uniforms.ratio.value = ratio;
    },
    dispose() {
      clear();
      scene.remove(points);
      geometry.dispose();
      material.dispose();
    },
  };
}

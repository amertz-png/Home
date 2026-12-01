// Graphics for Breach Night: the yard texture, the yard portal and a small geometry merge helper. Guns live in
// weapon/models.js (held, display and spare models), zombies in zombie/*, hands in player/hands.js, effects in fx/*.
import * as THREE from 'three';

// ---------------------------------------------------------------- helpers
function canvasTex(w, h, draw, repeat = false) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
export function merge(geos) { // concatenates non-indexed position/normal/color (+uv when every part has one)
  const parts = geos.map((g) => (g.index ? g.toNonIndexed() : g)), hasUv = parts.every((g) => g.attributes.uv);
  let n = 0; for (const g of parts) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3), uv = hasUv ? new Float32Array(n * 2) : null; let o = 0;
  for (const g of parts) {
    pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3);
    if (g.attributes.color) col.set(g.attributes.color.array, o * 3); else col.fill(1, o * 3, (o + g.attributes.position.count) * 3);
    if (uv) uv.set(g.attributes.uv.array, o * 2);
    o += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  if (uv) out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return out;
}
// ---------------------------------------------------------------- textures
export const TEX = {
  shadow: canvasTex(64, 64, (g) => { const r = g.createRadialGradient(32, 32, 4, 32, 32, 32); r.addColorStop(0, 'rgba(0,0,0,0.6)'); r.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); }),
  // moonlit yard seen through the openings
  outside: canvasTex(1024, 512, (g, w, h) => {
    const sky = g.createLinearGradient(0, 0, 0, h); sky.addColorStop(0, '#04070f'); sky.addColorStop(0.45, '#0e1d33'); sky.addColorStop(0.72, '#2b4a63'); sky.addColorStop(0.8, '#3d5f73'); sky.addColorStop(1, '#16242c'); g.fillStyle = sky; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 220; i++) { g.fillStyle = `rgba(255,255,255,${Math.random() * 0.8})`; g.fillRect(Math.random() * w, Math.random() * h * 0.6, 1.4, 1.4); }
    const mx = 700, my = 120, halo = g.createRadialGradient(mx, my, 10, mx, my, 190); halo.addColorStop(0, 'rgba(230,240,255,0.55)'); halo.addColorStop(1, 'rgba(230,240,255,0)'); g.fillStyle = halo; g.fillRect(0, 0, w, h);
    g.fillStyle = '#eef3fb'; g.beginPath(); g.arc(mx, my, 34, 0, 7); g.fill(); g.fillStyle = 'rgba(160,175,200,0.5)'; g.beginPath(); g.arc(mx - 10, my - 6, 8, 0, 7); g.arc(mx + 12, my + 10, 5, 0, 7); g.fill();
    for (let i = 0; i < 6; i++) { g.fillStyle = 'rgba(40,60,85,0.35)'; g.beginPath(); g.ellipse(Math.random() * w, 60 + Math.random() * 160, 120 + Math.random() * 160, 14 + Math.random() * 16, 0, 0, 7); g.fill(); }
    const hz = h * 0.8; // far tree line
    g.fillStyle = '#12222b'; g.beginPath(); g.moveTo(0, hz); for (let x = 0; x <= w; x += 8) g.lineTo(x, hz - 26 - Math.random() * 34 - 16 * Math.sin(x * 0.02)); g.lineTo(w, hz); g.fill();
    const tree = (x, s) => { g.strokeStyle = '#05090c'; const br = (x0, y0, a, len, wd) => { if (len < 7) return; const x1 = x0 + Math.cos(a) * len, y1 = y0 + Math.sin(a) * len; g.lineWidth = wd; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); br(x1, y1, a - 0.35 - Math.random() * 0.4, len * 0.7, wd * 0.65); br(x1, y1, a + 0.3 + Math.random() * 0.4, len * 0.68, wd * 0.65); }; br(x, hz + 14, -Math.PI / 2 + (Math.random() - 0.5) * 0.2, 70 * s, 9 * s); };
    for (let i = 0; i < 9; i++) tree(30 + i * 118 + Math.random() * 50, 0.9 + Math.random() * 0.8);
    g.fillStyle = '#070c10'; for (let x = 0; x < w; x += 26) { g.fillRect(x, hz - 16 + Math.sin(x) * 3, 5, 40); } g.fillRect(0, hz - 4, w, 4); g.fillRect(0, hz + 8, w, 3);
    const fog = g.createLinearGradient(0, hz - 70, 0, h); fog.addColorStop(0, 'rgba(70,105,125,0)'); fog.addColorStop(0.5, 'rgba(70,105,125,0.55)'); fog.addColorStop(1, 'rgba(22,36,44,1)'); g.fillStyle = fog; g.fillRect(0, hz - 70, w, h - hz + 70);
  }, true),
};
// the sky wraps around horizontally but not vertically: with repeat in v the top row filtered against the bottom (fog)
// rows and drew a grey band at the top of a door seen from close by
TEX.outside.wrapT = THREE.ClampToEdgeWrapping;
export const FOG = new THREE.Color(0x20343f);
const PORTAL_GAIN = 1.6; // the yard is graded with everything else (ACES + grade): lift it so the moonlit yard still reads

// View of the yard through an opening: parallax-correct, drawn first without depth so the horde paints over it.
export function portalMaterial(origin, right, normal) {
  return new THREE.ShaderMaterial({
    depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uGain: { value: PORTAL_GAIN }, map: { value: TEX.outside }, uO: { value: origin.clone() }, uR: { value: right.clone() }, uN: { value: normal.clone() }, uFog: { value: FOG } },
    vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: `uniform sampler2D map; uniform vec3 uO, uR, uN, uFog; uniform float uGain; varying vec3 vW;
      void main(){
        vec3 d = normalize(vW - cameraPosition); float dn = dot(d, -uN); vec3 col = uFog;
        if (dn > 0.02) {
          float tB = 16.0 / dn, tG = d.y < -0.002 ? -vW.y / d.y : 1e9;
          if (tG < tB) { vec3 q = vW + d * tG; float dist = dot(q - uO, -uN), lat = dot(q - uO, uR);
            float n = sin(lat * 7.0 + sin(dist * 3.0)) * sin(dist * 5.0 + lat * 2.0);
            vec3 dirt = vec3(0.010, 0.014, 0.011) + 0.004 * n; float path = smoothstep(1.3, 0.5, abs(lat)); dirt = mix(dirt, vec3(0.026, 0.023, 0.018), path * 0.7);
            col = mix(dirt, uFog, clamp(dist / 13.0, 0.0, 1.0)); }
          else { vec3 q = vW + d * tB; vec2 uv = vec2(dot(q - uO, uR) / 34.0 + 0.5, clamp(q.y / 11.0 + 0.2, 0.004, 0.996)); col = texture2D(map, uv).rgb; }
        }
        gl_FragColor = vec4(col * uGain, 1.0);   // opaque: covers the passthrough inside the opening (alpha 1)
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

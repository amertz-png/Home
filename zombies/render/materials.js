// Shared PBR material factory for Breach Night, built on the procedural sets in render/textures.js.
//
// API
//   materials                          the shared factory (uses the default texture library). Every call returns the SAME
//                                      MeshStandardMaterial instance for the same arguments: never mutate one per mesh.
//     materials.timber()               barricade planks (UV: 4 plank bands in V, see textures.js)
//     materials.frameWood()            door / window frames
//     materials.crateWood()            Mystery Crate boards
//     materials.gunmetal()             parkerised steel            } UV-mapped versions. For the procedural gun meshes use
//     materials.slideSteel()           brushed blued steel         } triplanar(materials.gunmetal()) etc.
//     materials.brass()                casings, sights             }
//     materials.polymer(tint?)         frames, furniture (tint default 0x26272a)      } tintable
//     materials.grip(tint?)            polymer with the full-depth stippling          }
//     materials.stationMetal(tint)     painted sheet metal; the tint colours the paint only, chips and rust keep their colour
//     materials.glove(tint?)           leather (default 0x2a241e)                     } tintable
//     materials.cloth(tint?)           woven cloth (default 0x8a8f96)                 } tintable
//     materials.glass()                dirty window pane: transparent, double sided (single pass), depthWrite off;
//                                      give panes renderOrder 2-4 (transparent list, before particles)
//     materials.ground()               yard concrete / dirt
//     materials.textures               the texture library in use
//     materials.dispose(alsoTextures)  disposes every material made here (and the library when alsoTextures is true)
//   createMaterials(library)           a separate factory on another texture library (tests, tools)
//
//   triplanar(material, scale = material.userData.triScale || 6, { samples = 3, wear = true } = {}) -> material
//       Returns a cached, patched CLONE (the original is untouched) that samples map / normalMap / packed ORM in OBJECT
//       space instead of UVs: scale = texture repeats per object-space unit (metre). Sticks to instanced and skinned
//       meshes (bind pose). samples 3 = blended (9 texture reads), samples 1 = dominant axis only with explicit gradients
//       (3 reads, a hard seam on rounded parts): use 1 on low quality tiers.
//       EDGE WEAR: geometry may carry a float attribute `wear` (0..1 per vertex). Worn areas become brighter, smoother and
//       more metallic (per-material: material.userData.wear = { color, roughness, metalness, strength, breakup }), broken up
//       by the noise in map.a. Geometry without the attribute reads 0 and is unaffected.
//       The packed ORM must be bound to roughnessMap (metalnessMap / aoMap, when set, are assumed to be the same texture).
//       Opaque materials only. Patched materials carry a customProgramCacheKey and share programs.
//   computeEdgeWear(geometry, gain = 2.5) -> geometry
//       Load-time helper that writes the `wear` attribute from mesh sharpness (welded-normal spread): flat 0, edges/corners 1.
//   upgradeLegacy(material, overrides?) -> MeshStandardMaterial
//       Maps a MeshLambert/MeshPhong colour material to a standard material (cached per source material, so shared legacy
//       materials stay shared): Lambert -> roughness 0.9; Phong -> roughness from shininess, metalness from specular.
//       Anything else (standard, basic, shader materials) is returned unchanged. Used during migration.
//
// Rules kept: no lights are added, toneMapped stays at its default (the game's inline tone mapper applies), everything
// works with scene.environment set or null, opaque materials write alpha 1, no THREE.AdditiveBlending anywhere.
import * as THREE from 'three';
import { textures as defaultTextures } from './textures.js?v=3';

// ---------------------------------------------------------------------------------------------------------- tunables
const LOOK = {
  timber: { set: 'timber', normalScale: 1 },
  frameWood: { set: 'frameWood', normalScale: 1 },
  crateWood: { set: 'crateWood', normalScale: 1 },
  gunmetal: { set: 'gunmetal', normalScale: 1, triScale: 9, wear: { color: 0x9da1a6, roughness: 0.32, metalness: 1, strength: 0.9, breakup: 0.9 } },
  slideSteel: { set: 'slideSteel', normalScale: 1, triScale: 9, wear: { color: 0xb9bec4, roughness: 0.22, metalness: 1, strength: 0.9, breakup: 0.9 } },
  brass: { set: 'brass', normalScale: 1, triScale: 12, wear: { color: 0xf0d892, roughness: 0.18, metalness: 1, strength: 0.7, breakup: 0.9 } },
  polymer: { set: 'polymer', normalScale: 0.35, tint: 0x26272a, triScale: 12, wear: { color: null, roughness: 0.42, metalness: 0, strength: 0.55, breakup: 0.9 } },
  grip: { set: 'polymer', normalScale: 1.2, tint: 0x26272a, triScale: 12, wear: { color: null, roughness: 0.4, metalness: 0, strength: 0.45, breakup: 0.9 } },
  stationMetal: { set: 'stationMetal', normalScale: 1, tint: 0x9a2a22, paint: true },
  glove: { set: 'glove', normalScale: 1, tint: 0x2a241e },
  cloth: { set: 'cloth', normalScale: 1, tint: 0x8a8f96 },
  ground: { set: 'ground', normalScale: 1 },
  glass: { set: 'glass' },
};
const WEAR_THRESHOLD = 0.5, WEAR_SHARPNESS = 6; // wear mask = saturate((wear + (noise - 0.5) * breakup - threshold) * sharpness)

// ---------------------------------------------------------------------------------------------------------- shader patch
const VERT_PARS = /* glsl */`
#if TRI_SAMPLES > 0
  uniform float uTriScale;
  varying vec3 vTriPos;
  varying vec3 vTriNrm;
  varying mat3 vTriN2V;
#endif
#ifdef TRI_WEAR
  attribute float wear;
  varying float vTriWear;
#endif
`;
const VERT_MAIN = /* glsl */`
#if TRI_SAMPLES > 0
  vTriPos = position * uTriScale;
  vTriNrm = normal;
  mat3 triM = mat3( 1.0 );
  #ifdef USE_SKINNING
    triM = mat3( skinMatrix );
  #endif
  #ifdef USE_INSTANCING
    mat3 triI = mat3( instanceMatrix );
    triM = mat3( triI[ 0 ] / dot( triI[ 0 ], triI[ 0 ] ), triI[ 1 ] / dot( triI[ 1 ], triI[ 1 ] ), triI[ 2 ] / dot( triI[ 2 ], triI[ 2 ] ) ) * triM;
  #endif
  vTriN2V = normalMatrix * triM;
#endif
#ifdef TRI_WEAR
  vTriWear = wear;
#endif
`;
const FRAG_PARS = /* glsl */`
#if TRI_SAMPLES > 0
  varying vec3 vTriPos;
  varying vec3 vTriNrm;
  varying mat3 vTriN2V;
  vec3 triN;
  vec4 triOrm;
  #if TRI_SAMPLES == 1
    int triAxis; vec2 triUv; vec2 triDx; vec2 triDy;
    vec4 triTex( sampler2D t ) { return textureGrad( t, triUv, triDx, triDy ); }
  #else
    vec3 triW;
    vec4 triTex( sampler2D t ) { return texture2D( t, vTriPos.zy ) * triW.x + texture2D( t, vTriPos.xz ) * triW.y + texture2D( t, vTriPos.xy ) * triW.z; }
  #endif
#endif
#ifdef TRI_WEAR
  varying float vTriWear;
  uniform vec3 uWearColor;
  uniform vec4 uWearK; // strength, roughness, metalness, breakup
  float triWear;
#endif
`;
const FRAG_MAP = /* glsl */`
#if TRI_SAMPLES > 0
  #ifdef FLAT_SHADED
    triN = normalize( cross( dFdx( vTriPos ), dFdy( vTriPos ) ) );
    if ( dot( triN, vTriNrm ) < 0.0 ) triN = - triN;
  #else
    triN = normalize( vTriNrm );
  #endif
  vec3 triA = abs( triN );
  #if TRI_SAMPLES == 1
    vec3 triPx = dFdx( vTriPos ), triPy = dFdy( vTriPos );
    if ( triA.x >= triA.y && triA.x >= triA.z ) { triAxis = 0; triUv = vTriPos.zy; triDx = triPx.zy; triDy = triPy.zy; }
    else if ( triA.y >= triA.z ) { triAxis = 1; triUv = vTriPos.xz; triDx = triPx.xz; triDy = triPy.xz; }
    else { triAxis = 2; triUv = vTriPos.xy; triDx = triPx.xy; triDy = triPy.xy; }
  #else
    triW = triA * triA; triW *= triW; triW /= ( triW.x + triW.y + triW.z );
  #endif
  #if defined( USE_ROUGHNESSMAP )
    triOrm = triTex( roughnessMap );
  #elif defined( USE_METALNESSMAP )
    triOrm = triTex( metalnessMap );
  #elif defined( USE_AOMAP )
    triOrm = triTex( aoMap );
  #else
    triOrm = vec4( 1.0 );
  #endif
#endif
#ifdef USE_MAP
  #if TRI_SAMPLES > 0
    vec4 sampledDiffuseColor = triTex( map );
  #else
    vec4 sampledDiffuseColor = texture2D( map, vMapUv );
  #endif
  #ifdef TRI_PAINT
    diffuseColor.rgb = sampledDiffuseColor.rgb * mix( vec3( 1.0 ), diffuseColor.rgb, sampledDiffuseColor.a );
  #else
    diffuseColor.rgb *= sampledDiffuseColor.rgb;
  #endif
#endif
#ifdef TRI_WEAR
  #ifdef USE_MAP
    float triBreak = sampledDiffuseColor.a;
  #else
    float triBreak = 0.5;
  #endif
  triWear = clamp( ( vTriWear + ( triBreak - 0.5 ) * uWearK.w - ${WEAR_THRESHOLD.toFixed(2)} ) * ${WEAR_SHARPNESS.toFixed(1)}, 0.0, 1.0 ) * uWearK.x;
  diffuseColor.rgb = mix( diffuseColor.rgb, uWearColor, triWear );
#endif
`;
const FRAG_ROUGH = /* glsl */`
#if TRI_SAMPLES > 0
  float roughnessFactor = roughness;
  #ifdef USE_ROUGHNESSMAP
    roughnessFactor *= triOrm.g;
  #endif
#else
  #include <roughnessmap_fragment>
#endif
#ifdef TRI_WEAR
  roughnessFactor = mix( roughnessFactor, uWearK.y, triWear );
#endif
`;
const FRAG_METAL = /* glsl */`
#if TRI_SAMPLES > 0
  float metalnessFactor = metalness;
  #ifdef USE_METALNESSMAP
    metalnessFactor *= triOrm.b;
  #endif
#else
  #include <metalnessmap_fragment>
#endif
#ifdef TRI_WEAR
  metalnessFactor = mix( metalnessFactor, uWearK.z, triWear );
#endif
`;
// Whiteout blend: each projection's tangent-space xy is added to the object-space normal along the axes its UVs run on.
const FRAG_NORMAL = /* glsl */`
#if TRI_SAMPLES > 0
  #ifdef USE_NORMALMAP
    vec3 triON;
    #if TRI_SAMPLES == 1
      vec3 triT = triTex( normalMap ).xyz * 2.0 - 1.0; triT.xy *= normalScale;
      if ( triAxis == 0 ) triON = vec3( abs( triT.z ) * triN.x, triT.y + triN.y, triT.x + triN.z );
      else if ( triAxis == 1 ) triON = vec3( triT.x + triN.x, abs( triT.z ) * triN.y, triT.y + triN.z );
      else triON = vec3( triT.xy + triN.xy, abs( triT.z ) * triN.z );
    #else
      vec3 triTX = texture2D( normalMap, vTriPos.zy ).xyz * 2.0 - 1.0; triTX.xy *= normalScale;
      vec3 triTY = texture2D( normalMap, vTriPos.xz ).xyz * 2.0 - 1.0; triTY.xy *= normalScale;
      vec3 triTZ = texture2D( normalMap, vTriPos.xy ).xyz * 2.0 - 1.0; triTZ.xy *= normalScale;
      triON = vec3( abs( triTX.z ) * triN.x, triTX.y + triN.y, triTX.x + triN.z ) * triW.x
            + vec3( triTY.x + triN.x, abs( triTY.z ) * triN.y, triTY.y + triN.z ) * triW.y
            + vec3( triTZ.xy + triN.xy, abs( triTZ.z ) * triN.z ) * triW.z;
    #endif
    normal = normalize( vTriN2V * triON );
    #ifdef FLIP_SIDED
      normal = - normal;
    #endif
    #ifdef DOUBLE_SIDED
      normal *= faceDirection;
    #endif
  #endif
#else
  #include <normal_fragment_maps>
#endif
`;
const FRAG_AO = /* glsl */`
#if TRI_SAMPLES > 0
  #ifdef USE_AOMAP
    float ambientOcclusion = ( triOrm.r - 1.0 ) * aoMapIntensity + 1.0;
    reflectedLight.indirectDiffuse *= ambientOcclusion;
    #if defined( USE_ENVMAP ) && defined( STANDARD )
      float dotNV = saturate( dot( geometryNormal, geometryViewDir ) );
      reflectedLight.indirectSpecular *= computeSpecularOcclusion( dotNV, ambientOcclusion, material.roughness );
    #endif
  #endif
#else
  #include <aomap_fragment>
#endif
`;

function swap(src, needle, replacement) {
  if (!src.includes(needle)) throw new Error(`materials: three.js shader no longer contains "${needle}"`); // fail loudly on a three upgrade
  return src.replace(needle, replacement);
}

/** Installs the patch on `material` in place. flags: { samples: 0|1|3, wear: bool, paint: bool, scale } */
function applyPatch(material, flags) {
  const w = material.userData.wear || {}, wearColor = new THREE.Color(w.color != null ? w.color : 0xa0a4a8);
  if (w.color == null && flags.wear) wearColor.copy(material.color).multiplyScalar(1.7).addScalar(0.02); // plastics: scuffed, lighter version of themselves
  const uniforms = {
    uTriScale: { value: flags.scale || 1 },
    uWearColor: { value: wearColor },
    uWearK: { value: new THREE.Vector4(w.strength != null ? w.strength : 0.9, w.roughness != null ? w.roughness : 0.3, w.metalness != null ? w.metalness : 1, w.breakup != null ? w.breakup : 0.9) },
  };
  const defines = `#define TRI_SAMPLES ${flags.samples | 0}\n${flags.wear ? '#define TRI_WEAR\n' : ''}${flags.paint ? '#define TRI_PAINT\n' : ''}`;
  const key = `bn-tri:${flags.samples | 0}:${flags.wear ? 1 : 0}:${flags.paint ? 1 : 0}`;
  material.bnPatch = { samples: flags.samples | 0, wear: !!flags.wear, paint: !!flags.paint, uniforms }; // not in userData: Material.clone() JSON-copies that
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTriScale = uniforms.uTriScale; shader.uniforms.uWearColor = uniforms.uWearColor; shader.uniforms.uWearK = uniforms.uWearK;
    let v = shader.vertexShader, f = shader.fragmentShader;
    v = swap(v, '#include <common>', `${defines}#include <common>\n${VERT_PARS}`);
    v = swap(v, '#include <defaultnormal_vertex>', `#include <defaultnormal_vertex>\n${VERT_MAIN}`);
    f = swap(f, '#include <common>', `${defines}#include <common>\n${FRAG_PARS}`);
    f = swap(f, '#include <map_fragment>', FRAG_MAP);
    f = swap(f, '#include <roughnessmap_fragment>', FRAG_ROUGH);
    f = swap(f, '#include <metalnessmap_fragment>', FRAG_METAL);
    f = swap(f, '#include <normal_fragment_maps>', FRAG_NORMAL);
    f = swap(f, '#include <aomap_fragment>', FRAG_AO);
    shader.vertexShader = v; shader.fragmentShader = f;
  };
  material.customProgramCacheKey = () => key;
  material.needsUpdate = true;
  return material;
}

const triCache = new WeakMap(); // source material -> Map(key -> patched clone)
export function triplanar(material, scale, { samples = 3, wear = true } = {}) {
  if (!material || !material.isMeshStandardMaterial) throw new Error('triplanar: needs a MeshStandardMaterial');
  const s = scale != null ? scale : material.userData.triScale || 6, n = samples === 1 ? 1 : 3, key = `${s}:${n}:${wear ? 1 : 0}`;
  let variants = triCache.get(material); if (!variants) { variants = new Map(); triCache.set(material, variants); }
  let m = variants.get(key);
  if (!m) {
    m = material.clone(); m.name = `${material.name || 'material'}.tri`;
    applyPatch(m, { samples: n, wear, paint: !!(material.bnPatch && material.bnPatch.paint), scale: s });
    variants.set(key, m); material.addEventListener('dispose', () => { m.dispose(); variants.delete(key); });
  }
  return m;
}

/** Load-time helper: writes the float `wear` attribute from mesh sharpness. Vertices that share a position are welded and
 *  wear = saturate((1 - |mean of their unit normals|) * gain): flat areas 0, a 90 degree edge ~0.75, a corner 1 (gain 2.5).
 *  Needs vertices along the edges (a bevel or a segmented box): wear is interpolated between vertices. */
export function computeEdgeWear(geometry, gain = 2.5) {
  const pos = geometry.attributes.position, nrm = geometry.attributes.normal, n = pos.count, acc = new Map(), keys = new Array(n), wear = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(pos.getX(i) * 2e4)},${Math.round(pos.getY(i) * 2e4)},${Math.round(pos.getZ(i) * 2e4)}`; keys[i] = k;
    let a = acc.get(k); if (!a) { a = [0, 0, 0, 0]; acc.set(k, a); }
    a[0] += nrm.getX(i); a[1] += nrm.getY(i); a[2] += nrm.getZ(i); a[3]++;
  }
  for (let i = 0; i < n; i++) { const a = acc.get(keys[i]); wear[i] = Math.min(1, Math.max(0, (1 - Math.hypot(a[0], a[1], a[2]) / a[3]) * gain)); }
  geometry.setAttribute('wear', new THREE.BufferAttribute(wear, 1));
  return geometry;
}

// ---------------------------------------------------------------------------------------------------------- legacy upgrade
const legacyCache = new WeakMap(), _c = new THREE.Color();
const COPY = ['name', 'side', 'transparent', 'opacity', 'alphaTest', 'depthWrite', 'depthTest', 'colorWrite', 'vertexColors', 'visible', 'fog', 'premultipliedAlpha',
  'polygonOffset', 'polygonOffsetFactor', 'polygonOffsetUnits', 'blending', 'blendSrc', 'blendDst', 'blendEquation', 'blendSrcAlpha', 'blendDstAlpha', 'blendEquationAlpha', 'toneMapped', 'dithering'];
export function upgradeLegacy(material, overrides) {
  if (!material || !(material.isMeshLambertMaterial || material.isMeshPhongMaterial)) return material; // standard, basic (unlit UI / glow) and shader materials pass through
  let m = legacyCache.get(material);
  if (!m) {
    m = new THREE.MeshStandardMaterial();
    for (const k of COPY) if (material[k] !== undefined) m[k] = material[k];
    if (material.color) m.color.copy(material.color);
    for (const k of ['map', 'alphaMap', 'aoMap', 'normalMap', 'bumpMap', 'emissiveMap', 'envMap', 'lightMap']) if (material[k]) m[k] = material[k];
    if (material.normalScale) m.normalScale.copy(material.normalScale);
    if (material.bumpScale !== undefined) m.bumpScale = material.bumpScale;
    if (material.flatShading !== undefined) m.flatShading = material.flatShading;
    if (material.emissive) { m.emissive.copy(material.emissive); m.emissiveIntensity = material.emissiveIntensity != null ? material.emissiveIntensity : 1; }
    if (material.isMeshPhongMaterial) {
      const sp = material.specular, lum = 0.2126 * sp.r + 0.7152 * sp.g + 0.0722 * sp.b, mx = Math.max(sp.r, sp.g, sp.b), sat = mx > 1e-4 ? (mx - Math.min(sp.r, sp.g, sp.b)) / mx : 0;
      m.roughness = Math.min(1, Math.max(0.25, Math.pow(2 / (material.shininess + 2), 0.25)));                                                         // Blinn-Phong exponent -> GGX alpha = roughness^2
      m.metalness = Math.min(1, Math.max(0, (lum - 0.04) * 1.5 + sat * 0.6));
      if (sat > 0.3) { _c.copy(sp).multiplyScalar(1 / mx); m.color.lerp(_c.multiply(material.color), m.metalness); }                                    // coloured highlight = coloured metal
    } else { m.roughness = 0.9; m.metalness = 0; }
    m.userData = { ...material.userData, legacy: material.type };
    legacyCache.set(material, m);
  }
  if (overrides) m.setValues(overrides);
  return m;
}

// ---------------------------------------------------------------------------------------------------------- factory
export function createMaterials(library = defaultTextures) {
  const cache = new Map();
  const cached = (key, make) => { let m = cache.get(key); if (!m) { m = make(); m.name = key; cache.set(key, m); } return m; };
  function pbr(kind, tint) {
    const L = LOOK[kind], hexTint = tint != null ? tint : L.tint;
    return cached(hexTint != null ? `${kind}:${(hexTint >>> 0).toString(16)}` : kind, () => {
      const set = library.get(L.set), m = new THREE.MeshStandardMaterial({ ...set.params, roughness: 1, metalness: 1 });
      m.normalScale.setScalar(L.normalScale);
      if (hexTint != null) m.color.setHex(hexTint).multiplyScalar(set.tintGain);
      if (L.triScale) m.userData.triScale = L.triScale;
      if (L.wear) m.userData.wear = L.wear;
      if (L.paint) applyPatch(m, { samples: 0, wear: false, paint: true });
      return m;
    });
  }
  const api = {
    textures: library,
    timber: () => pbr('timber'), frameWood: () => pbr('frameWood'), crateWood: () => pbr('crateWood'),
    gunmetal: () => pbr('gunmetal'), slideSteel: () => pbr('slideSteel'), brass: () => pbr('brass'),
    polymer: (tint) => pbr('polymer', tint), grip: (tint) => pbr('grip', tint),
    stationMetal: (tint) => pbr('stationMetal', tint), glove: (tint) => pbr('glove', tint), cloth: (tint) => pbr('cloth', tint), ground: () => pbr('ground'),
    glass: () => cached('glass', () => { const set = library.get('glass');
      return new THREE.MeshStandardMaterial({ map: set.map, alphaMap: set.alphaMap, roughnessMap: set.orm, roughness: 1, metalness: 0, transparent: true, side: THREE.DoubleSide, forceSinglePass: true, depthWrite: false, envMapIntensity: 1.6 }); }), // single pass: a pane is flat, two passes would double its draw calls and programs
    /** Names of the materials created so far. */
    list: () => [...cache.keys()],
    dispose(alsoTextures = false) { for (const m of cache.values()) m.dispose(); cache.clear(); if (alsoTextures) library.dispose(); },
  };
  return api;
}

export const materials = createMaterials();

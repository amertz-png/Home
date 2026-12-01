// horde.js — GPU-instanced, smooth-skinned zombie renderer with a realistic skin shader (three.js r187, WebGL2).
//
// One instanced draw call per layer (plus one per shadow-casting light): the LOD0 bodies, the LOD1 bodies and each gear
// layer are separate layers that all read their poses from ONE bone texture. Rows of that texture are stable zombie
// slots ("rows"): the game addresses everything by row and never compacts; update() rebuilds the per-layer instance lists.
//
//   * Bone texture: RGBA32F, (boneCount * 4) x maxInstances, row r = the boneCount column-major skinning matrices
//     (animatedWorld * inverseBind, mesh-local, root transform baked in) of zombie r. skeleton.js skin()/solvePose()
//     write exactly that; write straight into horde.boneData at boneOffset(row) and call markBonesDirty(row, row).
//   * Per-row look: skin tint, cloth A (shirt), cloth B (trousers) [linear RGB], params (decay 0..1, blood 0..1,
//     eye (glow + palette index, see setEye), fog 0..1), four bind-space wounds (xyz + radius), a seed (0..1) that
//     varies tears, hair, rot and blood patterns, visibility, LOD and a gear bitmask.
//   * Skin shader (MeshStandardMaterial + onBeforeCompile): skin detail normal + mask (render/textures.js 'skin', by the
//     body UVs), blotches, bruising, veins and rot driven by decay, sunken dark sockets, rotted lips, hair with
//     per-instance colour and balding, subsurface-style wrap lighting on skin, baked vertex AO (length of the normal),
//     cloth weave normal + albedo ('cloth' set) tinted per instance with grime, per-instance torn cloth exposing skin,
//     blood splatter that grows with `blood`, drool streaks from the mouth, wounds with gore cores, wet rims and drips
//     (lower roughness = wet specular), gore-painted stumps of zero-scaled bones, milky glossy eyes with emissive glow.
//   * Shadows: customDepthMaterial / customDistanceMaterial are patched with the skinning only (cheap).
//
// ATTRIBUTE BUDGET (WebGL2/ANGLE: 16 declared): per vertex position, normal, uv, skinIndex, skinWeight, hordeRegion (6)
//   + per instance hordeRow, hordeSkin, hordeClothA, hordeClothB, hordeParams, hordeWound0..3 (9) = 15. Do not add any.
//   A THREE.InstancedMesh would declare instanceMatrix (+4) and fail to link: layers are Mesh + InstancedBufferGeometry.
// VARYINGS added: vHordeBind, vHordeUv, vHordeTint, vHordeMisc (vec4), vHordeSkin (flat vec3), 4 flat wound vec4 = 9 rows;
//   MeshStandard adds vViewPosition + vNormal (+1 per shadow-casting light, +1 fog): 11 + shadows (WebGL2 minimum is 15).
//
// API
//   const horde = new HordeSkinned(bodyGeometry, { maxInstances = 64, lodGeometry, quality = 'medium', textures,
//                                                   look, castShadow = true, receiveShadow = true, upload = 'auto' })
//     bodyGeometry / lodGeometry: body.js buildBody({ lod: 0 }) / buildBody({ lod: 1 }) (or any geometry with position,
//     normal (length = AO), uv, skinIndex, skinWeight, region).
//   scene.add(horde.group)                               every layer mesh lives in this group (keep it at identity)
//   horde.setVisible(row, bool)   horde.setLod(row, 0|1)   horde.setSeed(row, 0..1)
//   horde.setSkinTint / setClothA / setClothB(row, r, g, b)            linear RGB multipliers
//   horde.setParams(row, decay, blood, eyeParam, fog)   horde.setParam(row, 0 decay|1 blood|2 eye|3 fog, v)
//   horde.setEye(row, glow, paletteIndex)                eye emissive = EYE_COLORS[index] * glow (glow 0..7.9)
//   horde.setWound(row, slot 0..3, x, y, z, radius)      bind-space centre (radius 0 disables)   horde.clearWounds(row)
//   horde.setBoneMatrices(row, Float32Array, offset = 0) or write boneData at boneOffset(row, bone) + markBonesDirty
//   const g = horde.addGear(geometry, { cloth, roughness, doubleSided, castShadow })   -> gear layer index
//   horde.setGear(row, g, on, r, g, b [, r2, g2, b2])    gear layer colours: region 1 = A, region 2 = B
//   horde.update(renderer)                               once per frame, before render: lists, attributes, bone upload
//   horde.setQuality('low'|'medium'|'high'|'ultra')      low: no detail maps (one noise, no texture reads); recompiles
//   horde.uniforms                                       shared uniform objects (colours from data/variants.js HORDE_LOOK)
//   horde.count = n                                      convenience: rows 0..n-1 visible, the rest hidden
//   horde.stats()                                        { rows, lod0, lod1, gear: [...] } instances drawn last update
//   horde.dispose()
//   new HordeGibs(gibGeometry, { maxInstances, ... })   same renderer for body.js buildGibs(): one draw call for all gibs
//     gibs.setGib(row, type, mat16, offset = 0)          type = body.GIB.*, mat16 = column-major transform of that gib
//                                                        (start with the zombie's skin matrix of GIB_INFO[type].sourceBone)
//     gibs.copyLook(row, horde, zombieRow)               tints / decay / blood / seed of the zombie it came from
//   patchHordeMaterial(material, uniforms, flags)        low-level patch ({ variation, depth, gear, cloth })
//   HORDE_REGION, HORDE_BONES, HORDE_BONE_COUNT
import * as THREE from 'three';
import { textures as defaultTextures } from '../render/textures.js?v=3';
import { HORDE_LOOK, HAIR_COLORS, EYE_COLORS, GEAR_LOOK } from '../data/variants.js?v=3';

export const HORDE_BONE_COUNT = 18;
export const HORDE_BONES = ['hips', 'spine', 'chest', 'neck', 'head', 'jaw', 'upperArmL', 'foreArmL', 'handL', 'upperArmR', 'foreArmR', 'handR', 'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR'];
export const HORDE_REGION = { SKIN: 0, SHIRT: 1, TROUSERS: 2, SHOES: 3, PLAIN: 4, EYES: 5 };

// ------------------------------------------------------------------------------------------------------ GLSL
const VERT_PARS = /* glsl */`
uniform highp sampler2D hordeBoneTex;
attribute vec4 skinIndex;
attribute vec4 skinWeight;
attribute float hordeRow;
#ifdef HORDE_VARIATION
	attribute float hordeRegion;
	attribute vec3 hordeSkin;
	attribute vec3 hordeClothA;
	attribute vec3 hordeClothB;
	attribute vec4 hordeParams;
	attribute vec4 hordeWound0;
	attribute vec4 hordeWound1;
	attribute vec4 hordeWound2;
	attribute vec4 hordeWound3;
	uniform float hordeWoundDepth;
	varying vec4 vHordeBind;
	varying vec4 vHordeUv;
	varying vec4 vHordeTint;
	varying vec4 vHordeMisc;
	flat varying vec3 vHordeSkin;
	flat varying vec4 vHordeW0;
	flat varying vec4 vHordeW1;
	flat varying vec4 vHordeW2;
	flat varying vec4 vHordeW3;
#endif
mat4 hordeBone( float bone, int row ) {
	int x = int( bone + 0.5 ) * 4;
	return mat4( texelFetch( hordeBoneTex, ivec2( x, row ), 0 ), texelFetch( hordeBoneTex, ivec2( x + 1, row ), 0 ),
		texelFetch( hordeBoneTex, ivec2( x + 2, row ), 0 ), texelFetch( hordeBoneTex, ivec2( x + 3, row ), 0 ) );
}
float hordeGoneBone( mat4 m ) { return step( dot( m[ 1 ].xyz, m[ 1 ].xyz ), 0.01 ); }
`;
const VERT_SKINBASE = /* glsl */`
int hordeR = int( hordeRow );
mat4 hordeB = hordeBone( skinIndex.x, hordeR );
mat4 hordeM = hordeB * skinWeight.x;
float hordeGone = hordeGoneBone( hordeB ) * skinWeight.x;
if ( skinWeight.y > 0.0 ) { hordeB = hordeBone( skinIndex.y, hordeR ); hordeM += hordeB * skinWeight.y; hordeGone += hordeGoneBone( hordeB ) * skinWeight.y; }
if ( skinWeight.z > 0.0 ) { hordeB = hordeBone( skinIndex.z, hordeR ); hordeM += hordeB * skinWeight.z; hordeGone += hordeGoneBone( hordeB ) * skinWeight.z; }
if ( skinWeight.w > 0.0 ) { hordeB = hordeBone( skinIndex.w, hordeR ); hordeM += hordeB * skinWeight.w; hordeGone += hordeGoneBone( hordeB ) * skinWeight.w; }
`;
const CRATER = (w) => /* glsl */`
	if ( ${w}.w > 0.0 ) {
		vec3 hordeDv = ( position - ${w}.xyz ) / ${w}.w;
		float hordeK = 1.0 - dot( hordeDv, hordeDv );
		if ( hordeK > 0.0 ) { hordeOff -= objectNormal * ( hordeK * hordeK * ${w}.w * hordeWoundDepth ); hordeTilt -= hordeDv * ( 4.0 * hordeK * hordeWoundDepth ); }
	}`;
// the normal attribute's length is baked ambient occlusion
const VERT_SKINNORMAL = /* glsl */`
float hordeAO = clamp( length( objectNormal ), 0.0, 1.0 );
objectNormal = hordeAO > 1e-6 ? objectNormal / hordeAO : vec3( 0.0, 1.0, 0.0 );
#ifdef HORDE_VARIATION
	vec3 hordeOff = vec3( 0.0 ), hordeTilt = vec3( 0.0 );
	${CRATER('hordeWound0')}${CRATER('hordeWound1')}${CRATER('hordeWound2')}${CRATER('hordeWound3')}
	objectNormal += hordeTilt;
#endif
objectNormal = mat3( hordeM ) * objectNormal;
float hordeNl = dot( objectNormal, objectNormal );
objectNormal = hordeNl > 1e-12 ? objectNormal * inversesqrt( hordeNl ) : vec3( 0.0, 1.0, 0.0 );
`;
const VERT_SKINNING = /* glsl */`
#ifdef HORDE_VARIATION
	vHordeBind = vec4( transformed, hordeRegion );
	transformed += hordeOff;
	float hordeRi = floor( hordeRegion + 0.002 );
	vHordeTint = vec4( hordeRi < 0.5 ? hordeSkin : hordeRi < 1.5 ? hordeClothA : hordeRi < 2.5 ? hordeClothB : vec3( 1.0 ), hordeRi > 4.5 ? hordeParams.z : 0.0 );
	vHordeSkin = hordeSkin;
	vHordeMisc = vec4( hordeParams.x, hordeParams.y, hordeParams.w, hordeGone );
	vHordeUv = vec4( uv, fract( hordeRow ), hordeAO );
	vHordeW0 = hordeWound0; vHordeW1 = hordeWound1; vHordeW2 = hordeWound2; vHordeW3 = hordeWound3;
#endif
transformed = ( hordeM * vec4( transformed, 1.0 ) ).xyz;
`;

const FRAG_PARS = /* glsl */`
#ifdef HORDE_VARIATION
	varying vec4 vHordeBind;
	varying vec4 vHordeUv;
	varying vec4 vHordeTint;
	varying vec4 vHordeMisc;
	flat varying vec3 vHordeSkin;
	flat varying vec4 vHordeW0;
	flat varying vec4 vHordeW1;
	flat varying vec4 vHordeW2;
	flat varying vec4 vHordeW3;
	uniform vec3 hordeBloodColor, hordeOldBlood, hordeGoreColor, hordeDecayColor, hordeBruiseColor, hordeVeinColor, hordeLipColor, hordeSocketColor;
	uniform vec3 hordeSssColor, hordeGrime, hordeShoeTint, hordeEyeCloud, hordeFogColor, hordeMouth, hordeEyeL;
	uniform vec3 hordePlain[ 4 ];
	uniform vec3 hordeHair[ ${HAIR_COLORS.length} ];
	uniform vec3 hordeEyes[ ${EYE_COLORS.length} ];
	uniform vec4 hordeRough; // skin, wet, cloth, shoe
	uniform vec4 hordeSss;   // wrap, strength, tear base, tear per decay
	uniform vec4 hordeDet;   // skin uv, cloth uv, skin normal, cloth normal
	uniform vec2 hordeBald;
	uniform float hordeClothGain;
	#ifdef HORDE_DETAIL
		uniform sampler2D hordeSkinN;
		uniform sampler2D hordeSkinMask;
		uniform sampler2D hordeClothMap;
		uniform sampler2D hordeClothN;
	#endif
	#ifdef HORDE_GEAR
		uniform float hordeGearRough;
	#endif
	vec3 hordeSssCol;
	float hordeWrapAmt;
	float hordeHash( ivec3 p ) {
		uint h = uint( p.x ) * 374761393u + uint( p.y ) * 668265263u + uint( p.z ) * 2246822519u;
		h = ( h ^ ( h >> 13 ) ) * 1274126177u;
		return float( ( h ^ ( h >> 16 ) ) & 65535u ) / 65535.0;
	}
	float hordeNoise( vec3 p ) {
		vec3 f = fract( p ); ivec3 c = ivec3( floor( p ) ); f = f * f * ( 3.0 - 2.0 * f );
		return mix( mix( mix( hordeHash( c ), hordeHash( c + ivec3( 1, 0, 0 ) ), f.x ), mix( hordeHash( c + ivec3( 0, 1, 0 ) ), hordeHash( c + ivec3( 1, 1, 0 ) ), f.x ), f.y ),
			mix( mix( hordeHash( c + ivec3( 0, 0, 1 ) ), hordeHash( c + ivec3( 1, 0, 1 ) ), f.x ), mix( hordeHash( c + ivec3( 0, 1, 1 ) ), hordeHash( c + ivec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );
	}
	// x: gore core, y: wet blood rim, z: drip below the wound
	vec3 hordeWound( vec4 w, vec3 p, float n, float streak ) {
		if ( w.w <= 0.0 ) return vec3( 0.0 );
		vec3 d = p - w.xyz;
		float r = length( d ) / w.w * ( 1.0 + ( n - 0.5 ) * 0.8 ) + ( streak - 0.5 ) * 0.25;
		float below = -d.y / w.w;
		float lat = length( d.xz ) / w.w;
		float drip = smoothstep( 0.2, 0.7, below ) * ( 1.0 - smoothstep( 2.5, 4.5 + 2.0 * streak, below ) ) * ( 1.0 - smoothstep( 0.25, 0.55, lat + ( streak - 0.5 ) * 0.35 ) ) * step( 0.55, streak + 0.25 );
		return vec3( 1.0 - smoothstep( 0.22, 0.55, r ), ( 1.0 - smoothstep( 0.6, 1.5, r ) ) * smoothstep( 0.25, 0.6, n + 0.55 - 0.35 * r ), drip );
	}
	mat3 hordeTbn( vec3 eyePos, vec3 n, vec2 uv, vec3 q0, vec3 q1, vec2 s0, vec2 s1 ) {
		vec3 q1p = cross( q1, n ), q0p = cross( n, q0 );
		vec3 t = q1p * s0.x + q0p * s1.x, b = q1p * s0.y + q0p * s1.y;
		float det = max( dot( t, t ), dot( b, b ) ), sc = det == 0.0 ? 0.0 : inversesqrt( det );
		return mat3( t * sc, b * sc, n );
	}
#endif
`;
const FRAG_RE = /* glsl */`
#ifdef HORDE_VARIATION
void RE_Direct_Horde( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
	RE_Direct_Physical( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
	float nl = dot( geometryNormal, directLight.direction );
	float w = hordeWrapAmt;
	float wrapd = max( ( nl + w ) / ( 1.0 + w ), 0.0 ) - max( nl, 0.0 );
	reflectedLight.directDiffuse += directLight.color * max( wrapd, 0.0 ) * hordeSssCol * RECIPROCAL_PI;
}
#undef RE_Direct
#define RE_Direct RE_Direct_Horde
#endif
`;
const FRAG_COLOR = /* glsl */`
#ifdef HORDE_VARIATION
	float hReg = floor( vHordeBind.w + 0.002 );
	float hFr = clamp( vHordeBind.w - hReg, 0.0, 1.0 );
	vec3 hP = vHordeBind.xyz;
	float hSeed = vHordeUv.z;
	vec3 hSp = hP + vec3( hSeed * 17.3, hSeed * 5.1, hSeed * 11.7 );
	float hN1 = hordeNoise( hSp * 33.0 );
	float hN2 = hordeNoise( hSp * 7.5 + 3.1 );
	float hDecay = vHordeMisc.x, hBlood = vHordeMisc.y;
	vec3 hAlb = vHordeTint.rgb;
	float hRough = hordeRough.x, hWet = 0.0, hAO = vHordeUv.w, hDetS = 0.0, hFray = 0.0;
	vec3 hDetN = vec3( 0.0, 0.0, 1.0 );
	hordeSssCol = vec3( 0.0 ); hordeWrapAmt = hordeSss.x;
	#ifdef HORDE_DETAIL
		vec2 hUvS = vHordeUv.xy * hordeDet.x, hUvC = vHordeUv.xy * hordeDet.y;
		vec4 hMask = texture2D( hordeSkinMask, hUvS );
		vec3 hSkinN = texture2D( hordeSkinN, hUvS ).xyz * 2.0 - 1.0;
		float hCloth = mix( 1.0 / hordeClothGain, texture2D( hordeClothMap, hUvC ).g, 0.28 );
		vec3 hClothN = texture2D( hordeClothN, hUvC ).xyz * 2.0 - 1.0;
	#else
		vec4 hMask = vec4( hN1 * 0.6, 0.3 + 0.4 * hN2, 0.3, 0.85 + 0.15 * hN1 );
		vec3 hSkinN = vec3( 0.0, 0.0, 1.0 );
		float hCloth = 0.75 + 0.3 * hN1;
		vec3 hClothN = vec3( 0.0, 0.0, 1.0 );
	#endif
	#ifndef HORDE_GEAR
	if ( hReg > 0.5 && hReg < 2.5 ) { // torn cloth exposes the skin underneath (per instance: decay + seed)
		float hTear = hordeSss.z + hordeSss.w * hDecay;
		float hT = hFr + ( hN2 - 0.5 ) * 0.5 + ( hN1 - 0.5 ) * 0.18;
		if ( hT > 1.0 - hTear ) { hReg = 0.0; hFr = 0.0; hAlb = vHordeSkin; hAO *= 0.8; }
		else hFray = smoothstep( 1.0 - hTear - 0.1, 1.0 - hTear, hT );
	}
	#endif
	if ( hReg < 0.5 ) { // ------------------------------------------------ skin
		hAlb *= 0.8 + 0.3 * hMask.g + 0.12 * ( hN2 - 0.5 );
		float hBruise = smoothstep( 0.55, 0.95, hN2 * 0.75 + hMask.g * 0.45 ) * ( 0.3 + 0.7 * hDecay );
		hAlb = mix( hAlb, hordeBruiseColor * ( 0.55 + dot( hAlb, vec3( 0.4 ) ) ), hBruise * 0.6 );
		float hVein = smoothstep( 0.55, 0.95, hMask.r ) * ( 0.1 + 0.9 * hDecay ) * smoothstep( 0.25, 0.6, hN2 + 0.2 * hDecay );
		hAlb = mix( hAlb, hordeVeinColor, hVein * 0.45 );
		float hRot = smoothstep( 0.74, 0.86, hN2 * 0.55 + hN1 * 0.45 + hDecay * 0.28 + hMask.r * 0.12 - 0.1 ) * smoothstep( 0.2, 0.65, hDecay );
		hAlb = mix( hAlb, hordeDecayColor * ( 0.4 + 0.6 * hN1 ), hRot );
		hWet = max( hWet, hRot * 0.75 + hMask.b * 0.2 );
		vec3 hE = vec3( abs( hP.x ), hP.yz );
		float hSock = 1.0 - smoothstep( 0.011, 0.032, length( ( hE - hordeEyeL ) * vec3( 1.0, 1.25, 1.0 ) ) );
		hAlb = mix( hAlb, hordeSocketColor, hSock * 0.75 );
		float hLip = 1.0 - smoothstep( 0.006, 0.026, length( ( hP - hordeMouth ) * vec3( 0.72, 1.7, 1.0 ) ) );
		hAlb = mix( hAlb, hordeLipColor, hLip * 0.8 ); hWet = max( hWet, hLip * 0.55 );
		hAlb *= mix( 0.84, 1.0, hMask.a );
		float hBald = mix( hordeBald.x, hordeBald.y, fract( hSeed * 7.31 ) );
		float hHair = smoothstep( 0.36, 0.7, hFr + ( hN1 - 0.5 ) * 0.42 + ( hN2 - 0.5 ) * 0.3 - hBald * 0.55 ) * step( 0.02, hFr );
		vec3 hHairC = hordeHair[ int( fract( hSeed * 3.71 ) * ${HAIR_COLORS.length}.0 - 0.001 ) ];
		hAlb = mix( hAlb, hHairC * ( 0.55 + 0.9 * hN1 * hMask.a ), hHair );
		hRough = mix( hordeRough.x - 0.1 * hMask.b, 0.72, hHair );
		hDetN = hSkinN; hDetS = hordeDet.z * ( 1.0 - 0.5 * hHair );
		hordeSssCol = hordeSssColor * hordeSss.y * ( 1.0 - hHair ) * ( 0.25 + 1.5 * hAlb );
		hAO *= mix( 0.88, 1.0, hMask.a );
	} else if ( hReg < 2.5 ) { // ---------------------------------------- cloth / gear
		#ifdef HORDE_GEAR
			#ifdef HORDE_GEAR_CLOTH
				hAlb *= hCloth * hordeClothGain; hDetN = hClothN; hDetS = hordeDet.w;
			#else
				hAlb *= 0.92 + 0.16 * hN1;
			#endif
			hRough = hordeGearRough * ( hReg > 1.5 ? 0.6 : 1.0 ) + 0.1 * ( hN2 - 0.5 );
		#else
			hAlb *= hCloth * hordeClothGain * ( 1.0 - 0.45 * hFray ); hDetN = hClothN; hDetS = hordeDet.w; hRough = hordeRough.z;
		#endif
		float hGr = clamp( ( 0.2 + 0.6 * hDecay ) * ( 0.3 * hN2 + 0.75 * smoothstep( 1.1, 0.05, hP.y ) ), 0.0, 1.0 );
		hAlb = mix( hAlb, hordeGrime * ( 0.75 + 0.4 * hN1 ), hGr * 0.55 );
	} else if ( hReg < 3.5 ) { // ---------------------------------------- shoes
		hAlb = hordeShoeTint * ( 0.7 + 0.6 * hN1 ) * ( hFr > 0.8 ? 0.45 : 1.0 );
		hRough = hordeRough.w + 0.3 * ( hN2 - 0.5 ) + ( hFr > 0.8 ? 0.2 : 0.0 ); hDetN = hClothN; hDetS = 0.35;
	} else if ( hReg < 4.5 ) { // ---------------------------------------- plain: teeth, bone, meat, gums, cavity
		vec3 hc = hFr < 0.35 ? mix( hordePlain[ 0 ], hordePlain[ 1 ], hFr / 0.35 ) : hFr < 0.6 ? mix( hordePlain[ 1 ], hordePlain[ 2 ], ( hFr - 0.35 ) / 0.25 ) : mix( hordePlain[ 2 ], hordePlain[ 3 ], ( hFr - 0.6 ) / 0.35 );
		hAlb = hc * ( 0.6 + 0.7 * hN1 );
		hAlb = mix( hAlb, hordeGoreColor * ( 0.6 + 0.6 * hN2 ), smoothstep( 0.2, 0.4, hFr ) * ( 1.0 - smoothstep( 0.5, 0.65, hFr ) ) * smoothstep( 0.35, 0.75, hN2 ) );
		hWet = smoothstep( 0.15, 0.32, hFr ) * ( 1.0 - smoothstep( 0.8, 0.95, hFr ) );
		hRough = 0.42;
	} else { // --------------------------------------------------------------- eyes
		vec3 hE = vec3( abs( hP.x ), hP.yz ) - hordeEyeL;
		float hIris = 1.0 - smoothstep( 0.0035, 0.0055, length( hE.xy ) );
		hAlb = hordeEyeCloud * ( 0.85 + 0.2 * hN1 ) * mix( 1.0, 0.45, hIris * step( 0.006, hE.z ) );
		hAlb = mix( hAlb, hordeBloodColor * 2.0, smoothstep( 0.55, 0.85, hN1 ) * 0.45 );
		hAlb *= mix( 1.0, 0.3, smoothstep( 0.0015, 0.008, hE.y ) ); // upper-lid shadow
		hAO *= mix( 1.0, 0.45, smoothstep( 0.0015, 0.008, hE.y ) );
		hRough = 0.22; hWet = 0.0;
	}
	if ( hReg < 4.5 ) { // ---------------------------------------------------- blood + wounds
		float hFront = smoothstep( 0.95, 1.4, hP.y ) * ( 1.0 - smoothstep( 1.45, 1.55, hP.y ) ) * smoothstep( 0.02, 0.1, hP.z );
		float hArms = smoothstep( 0.2, 0.27, abs( hP.x ) ) * smoothstep( 1.25, 0.95, hP.y );
		float hBr = min( hBlood, 0.62 ) * ( 0.25 + 0.6 * max( hFront, hArms ) ); // capped: the band never soaks through (wounds add their own)
		#ifdef HORDE_GEAR
			hBr *= 0.45;
		#endif
		float hBl = smoothstep( 1.0 - hBr, 1.1 - hBr, hN2 * 0.7 + hN1 * 0.3 ) * step( 0.001, hBlood );
		vec3 hdm = hP - hordeMouth;
		float hStreak = hordeNoise( vec3( hP.x * 140.0 + hSeed * 13.0, hP.y * 6.0, hP.z * 40.0 ) ) * ( 0.75 + 0.5 * hN1 );
		float hDrool = smoothstep( 0.012, -0.004, hdm.y ) * ( 1.0 - smoothstep( 0.015 + 0.05 * -hdm.y, 0.03 + 0.1 * -hdm.y, abs( hdm.x ) ) ) * step( 0.0, hP.z + 0.02 ) * smoothstep( -0.2 - 0.2 * hBlood, -0.03, hdm.y );
		hDrool *= smoothstep( 0.6, 0.75, hStreak + 0.12 * hBlood + 0.12 * smoothstep( -0.05, 0.0, hdm.y ) ) * smoothstep( 0.0, 0.3, hBlood + 0.1 );
		hDrool = max( hDrool, ( 1.0 - smoothstep( 0.0, 0.02, length( hdm * vec3( 0.7, 1.4, 1.0 ) ) ) ) * smoothstep( 0.0, 0.25, hBlood + 0.15 ) );
		vec3 hW = max( max( hordeWound( vHordeW0, hP, hN1, hStreak ), hordeWound( vHordeW1, hP, hN1, hStreak ) ), max( hordeWound( vHordeW2, hP, hN1, hStreak ), hordeWound( vHordeW3, hP, hN1, hStreak ) ) );
		float hStump = smoothstep( 0.02, 0.35, vHordeMisc.w );
		float hFresh = max( hW.y, hW.z );
		hBl = max( max( hBl, hDrool ), hFresh );
		vec3 hBloodC = mix( hordeOldBlood, hordeBloodColor, clamp( hFresh + hDrool * 0.6 * smoothstep( -0.12, 0.0, hdm.y ) + ( hN1 - 0.5 ) * 0.6, 0.0, 1.0 ) );
		hAlb = mix( hAlb, hBloodC * ( 0.65 + 0.5 * hN1 ), hBl * 0.94 );
		hWet = max( hWet, hBl * ( 0.25 + 0.75 * max( hFresh, hDrool ) ) );
		float hGore = max( hW.x, hStump );
		hAlb = mix( hAlb, hordeGoreColor * ( 0.45 + 0.7 * hN1 ), hGore );
		hWet = max( hWet, hGore );
		hDetS *= 1.0 - 0.7 * max( hBl, hGore );
		hordeSssCol *= 1.0 - max( hBl, hGore );
	}
	diffuseColor.rgb = hAlb;
#endif
`;
const FRAG_ROUGHNESS = /* glsl */`
#ifdef HORDE_VARIATION
	roughnessFactor = mix( clamp( hRough, 0.05, 1.0 ), hordeRough.y, clamp( hWet, 0.0, 1.0 ) );
#endif
`;
const FRAG_NORMAL = /* glsl */`
#ifdef HORDE_VARIATION
	{
		vec3 hq0 = dFdx( - vViewPosition ), hq1 = dFdy( - vViewPosition );
		vec2 hs0 = dFdx( vHordeUv.xy ), hs1 = dFdy( vHordeUv.xy );
		if ( hDetS > 0.0 ) {
			mat3 hTbn = hordeTbn( - vViewPosition, normal, vHordeUv.xy, hq0, hq1, hs0, hs1 );
			normal = normalize( hTbn * vec3( hDetN.xy * hDetS, max( hDetN.z, 0.2 ) ) );
		}
	}
#endif
`;
const FRAG_AO = /* glsl */`
#ifdef HORDE_VARIATION
	reflectedLight.indirectDiffuse *= hAO;
	reflectedLight.indirectSpecular *= hAO;
	reflectedLight.directDiffuse *= mix( 1.0, hAO, 0.5 );
	reflectedLight.directSpecular *= mix( 1.0, hAO, 0.6 );
#endif
`;
const FRAG_EMISSIVE = /* glsl */`
#ifdef HORDE_VARIATION
	if ( hReg > 4.5 ) {
		float hEi = floor( vHordeTint.a / 8.0 );
		float hGlow = vHordeTint.a - hEi * 8.0;
		vec3 hE2 = vec3( abs( hP.x ), hP.yz ) - hordeEyeL;
		totalEmissiveRadiance += hordeEyes[ int( clamp( hEi, 0.0, ${EYE_COLORS.length - 1}.0 ) ) ] * hGlow * ( 0.08 + 0.92 * ( 1.0 - smoothstep( 0.002, 0.0065, length( hE2.xy ) ) ) * step( 0.004, hE2.z ) );
	}
#endif
`;
const FRAG_FOG = /* glsl */`
#ifdef HORDE_VARIATION
	outgoingLight = mix( outgoingLight, hordeFogColor, vHordeMisc.z );
#endif
`;

const after = (src, chunk, add) => { const k = `#include <${chunk}>`; if (!src.includes(k)) throw new Error('horde: missing chunk ' + chunk); return src.replace(k, `${k}\n${add}`); };
const swap = (src, chunk, add) => { const k = `#include <${chunk}>`; if (!src.includes(k)) throw new Error('horde: missing chunk ' + chunk); return src.replace(k, add); };

/**
 * Patches a MeshStandardMaterial (or Depth / Distance material when flags.depth) for horde skinning.
 * flags: { variation (skin shader), depth (shadow pass: skinning only), gear (gear layer), cloth (gear: woven) }
 * uniforms: shared uniform objects; layerUniforms: per-layer extras (gear roughness).
 */
export function patchHordeMaterial(material, uniforms, flags = {}, layerUniforms = null) {
  const variation = !!flags.variation && !flags.depth, depth = !!flags.depth;
  material.defines = material.defines || {};
  if (variation) material.defines.HORDE_VARIATION = '';
  if (variation && flags.gear) material.defines.HORDE_GEAR = '';
  if (variation && flags.gear && flags.cloth) material.defines.HORDE_GEAR_CLOTH = '';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms); if (layerUniforms) Object.assign(shader.uniforms, layerUniforms);
    let v = shader.vertexShader;
    v = after(v, 'common', VERT_PARS);
    v = swap(v, 'skinbase_vertex', VERT_SKINBASE);
    if (v.includes('#include <skinnormal_vertex>')) v = swap(v, 'skinnormal_vertex', VERT_SKINNORMAL);
    v = swap(v, 'skinning_vertex', VERT_SKINNING);
    shader.vertexShader = v;
    if (variation) {
      let f = shader.fragmentShader;
      f = after(f, 'common', FRAG_PARS);
      f = after(f, 'lights_physical_pars_fragment', FRAG_RE);
      f = after(f, 'color_fragment', FRAG_COLOR);
      f = after(f, 'roughnessmap_fragment', FRAG_ROUGHNESS);
      f = after(f, 'normal_fragment_maps', FRAG_NORMAL);
      f = after(f, 'emissivemap_fragment', FRAG_EMISSIVE);
      f = f.replace('#include <aomap_fragment>', `${FRAG_AO}\n#include <aomap_fragment>`);
      f = f.replace('#include <opaque_fragment>', `${FRAG_FOG}\n#include <opaque_fragment>`);
      shader.fragmentShader = f;
    }
  };
  const key = `horde3:${variation ? 'v' : ''}${depth ? 'd' : ''}${flags.gear ? 'g' : ''}${flags.cloth ? 'c' : ''}:${material.type}`;
  material.customProgramCacheKey = () => key;
  material.needsUpdate = true;
  return material;
}

const col = (hex) => new THREE.Color().setHex(hex);
function makeUniforms(boneTex, look, lib) {
  const skin = lib.get('skin'), cloth = lib.get('cloth');
  return {
    hordeBoneTex: { value: boneTex },
    hordeWoundDepth: { value: look.woundDepth },
    hordeBloodColor: { value: col(look.bloodColor) }, hordeOldBlood: { value: col(look.oldBloodColor) }, hordeGoreColor: { value: col(look.goreColor) },
    hordeDecayColor: { value: col(look.decayColor) }, hordeBruiseColor: { value: col(look.bruiseColor) }, hordeVeinColor: { value: col(look.veinColor) },
    hordeLipColor: { value: col(look.lipColor) }, hordeSocketColor: { value: col(look.socketColor) }, hordeSssColor: { value: col(look.sssColor) },
    hordeGrime: { value: col(look.grimeColor) }, hordeShoeTint: { value: col(look.shoeTint) }, hordeEyeCloud: { value: col(look.eyeCloud) },
    hordeFogColor: { value: new THREE.Color(0, 0, 0) },
    hordeMouth: { value: new THREE.Vector3(0, 1.604, 0.1) }, hordeEyeL: { value: new THREE.Vector3(0.031, 1.667, 0.0745) },
    hordePlain: { value: look.plain.map(col) }, hordeHair: { value: HAIR_COLORS.map(col) }, hordeEyes: { value: EYE_COLORS.map(col) },
    hordeRough: { value: new THREE.Vector4(look.skinRoughness, look.wetRoughness, look.clothRoughness, look.shoeRoughness) },
    hordeSss: { value: new THREE.Vector4(look.sssWrap, look.sssStrength, look.tearBase, look.tearDecay) },
    hordeDet: { value: new THREE.Vector4(look.skinDetail, look.clothDetail, look.skinNormal, look.clothNormal) },
    hordeBald: { value: new THREE.Vector2(look.baldness[0], look.baldness[1]) },
    hordeClothGain: { value: cloth.tintGain || 1 },
    hordeSkinN: { value: skin.normalMap }, hordeSkinMask: { value: skin.maskMap }, hordeClothMap: { value: cloth.map }, hordeClothN: { value: cloth.normalMap },
  };
}

// attribute groups a row change touches (only those are re-uploaded, and only in the layers that draw the row)
const ATTR_ROW = 1, ATTR_TINT = 2, ATTR_PARAMS = 4, ATTR_WOUNDS = 8, ATTR_ALL = 15;
const INSTANCE_ATTRS = [['hordeRow', 1], ['hordeSkin', 3], ['hordeClothA', 3], ['hordeClothB', 3], ['hordeParams', 4], ['hordeWound0', 4], ['hordeWound1', 4], ['hordeWound2', 4], ['hordeWound3', 4]];

/** One layer: Mesh + InstancedBufferGeometry drawing a list of rows of the shared bone texture. */
export class HordeLayer {
  constructor(horde, geometry, o = {}) {
    this.horde = horde; this.kind = o.kind || 'body'; this.lod = o.lod || 0; this.gearIndex = o.gearIndex ?? -1;
    const n = this.maxInstances = horde.maxInstances;
    const g = this.geometry = new THREE.InstancedBufferGeometry();
    g.instanceCount = 0;
    for (const name of ['position', 'normal', 'uv', 'skinIndex', 'skinWeight']) {
      if (!geometry.attributes[name]) throw new Error(`HordeLayer: geometry needs a ${name} attribute`);
      g.setAttribute(name, geometry.attributes[name]);
    }
    g.setAttribute('hordeRegion', geometry.attributes.region || new THREE.BufferAttribute(new Float32Array(geometry.attributes.position.count), 1));
    g.setIndex(geometry.index);
    this.attr = {};
    for (const [name, size] of INSTANCE_ATTRS) { const a = new THREE.InstancedBufferAttribute(new Float32Array(n * size), size); a.setUsage(THREE.DynamicDrawUsage); this.attr[name] = a; g.setAttribute(name, a); }
    this.rows = new Int32Array(n); this.count = 0;
    this.slotOf = new Int32Array(n).fill(-1); // row -> instance slot in this layer (-1: not drawn here)
    this._names = Object.keys(this.attr); this._w = [this.attr.hordeWound0.array, this.attr.hordeWound1.array, this.attr.hordeWound2.array, this.attr.hordeWound3.array];
    this.layerUniforms = { hordeGearRough: { value: o.roughness ?? 0.6 } };
    const gear = this.kind === 'gear';
    const mat = o.material && o.material.isMaterial ? o.material : new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0, side: o.doubleSided ? THREE.DoubleSide : THREE.FrontSide });
    this.material = patchHordeMaterial(mat, horde.uniforms, { variation: true, gear, cloth: !!o.cloth }, this.layerUniforms);
    const mesh = this.mesh = new THREE.Mesh(g, this.material);
    mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; mesh.visible = false;
    mesh.castShadow = o.castShadow !== false; mesh.receiveShadow = o.receiveShadow !== false;
    mesh.raycast = () => {};
    mesh.name = gear ? `horde-gear-${this.gearIndex}` : `horde-body-lod${this.lod}`;
    mesh.customDepthMaterial = patchHordeMaterial(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), horde.uniforms, { depth: true });
    mesh.customDistanceMaterial = patchHordeMaterial(new THREE.MeshDistanceMaterial(), horde.uniforms, { depth: true });
  }
  /** Copies row `r` of the row store into instance slot k of this layer's attributes. */
  _copy(k, r) {
    const h = this.horde, A = this.attr, gear = this.kind === 'gear', w = this._w;
    const ra = A.hordeRow.array, sk = A.hordeSkin.array, ca = A.hordeClothA.array, cb = A.hordeClothB.array, pa = A.hordeParams.array;
    const srcA = gear ? h.gearTintA[this.gearIndex] : h.rowClothA, srcB = gear ? h.gearTintB[this.gearIndex] : h.rowClothB;
    ra[k] = r + Math.min(0.999, h.rowSeed[r]);
    for (let c = 0; c < 3; c++) { sk[k * 3 + c] = h.rowSkin[r * 3 + c]; ca[k * 3 + c] = srcA[r * 3 + c]; cb[k * 3 + c] = srcB[r * 3 + c]; }
    for (let c = 0; c < 4; c++) pa[k * 4 + c] = h.rowParams[r * 4 + c];
    if (gear) pa[k * 4 + 2] = 0;
    for (let s = 0; s < 4; s++) for (let c = 0; c < 4; c++) w[s][k * 4 + c] = h.rowWounds[r * 16 + s * 4 + c];
  }
  /** Copies the whole row store into this layer's instance attributes (after the instance lists changed). */
  gather() {
    const n = this.count;
    for (let k = 0; k < n; k++) this._copy(k, this.rows[k]);
    if (n > 0) for (let i = 0; i < this._names.length; i++) this.attr[this._names[i]].needsUpdate = true;
    this.geometry.instanceCount = n; this.mesh.visible = n > 0;
  }
  /** Copies only the listed rows that this layer draws; uploads only the attribute groups in `mask` (ATTR_*). */
  gatherRows(list, nList, mask) {
    let any = false;
    for (let i = 0; i < nList; i++) { const r = list[i], k = this.slotOf[r]; if (k >= 0) { this._copy(k, r); any = true; } }
    if (!any) return;
    const A = this.attr;
    if (mask & ATTR_ROW) A.hordeRow.needsUpdate = true;
    if (mask & ATTR_TINT) { A.hordeSkin.needsUpdate = true; A.hordeClothA.needsUpdate = true; A.hordeClothB.needsUpdate = true; }
    if (mask & ATTR_PARAMS) A.hordeParams.needsUpdate = true;
    if (mask & ATTR_WOUNDS) { A.hordeWound0.needsUpdate = true; A.hordeWound1.needsUpdate = true; A.hordeWound2.needsUpdate = true; A.hordeWound3.needsUpdate = true; }
  }
  dispose() { this.geometry.dispose(); this.material.dispose(); this.mesh.customDepthMaterial.dispose(); this.mesh.customDistanceMaterial.dispose(); }
}

export class HordeSkinned {
  constructor(geometry, o = {}) {
    this.maxInstances = o.maxInstances || 64;
    this.boneCount = o.boneCount || HORDE_BONE_COUNT;
    this.rowFloats = this.boneCount * 16;
    this.upload = o.upload || 'auto';
    const n = this.maxInstances, w = this.boneCount * 4;
    this.boneData = new Float32Array(w * n * 4);
    for (let i = 0; i < this.boneData.length; i += 16) this.boneData[i] = this.boneData[i + 5] = this.boneData[i + 10] = this.boneData[i + 15] = 1;
    const t = this.boneTexture = new THREE.DataTexture(this.boneData, w, n, THREE.RGBAFormat, THREE.FloatType);
    t.minFilter = t.magFilter = THREE.NearestFilter; t.generateMipmaps = false; t.flipY = false; t.unpackAlignment = 4; t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true;
    this._lo = Infinity; this._hi = -1;
    this.uploads = { partial: 0, viaThree: 0 };
    // ---- row store
    this.rowSkin = new Float32Array(n * 3).fill(1); this.rowClothA = new Float32Array(n * 3).fill(1); this.rowClothB = new Float32Array(n * 3).fill(1);
    this.rowParams = new Float32Array(n * 4); this.rowWounds = new Float32Array(n * 16); this.rowSeed = new Float32Array(n);
    for (let r = 0; r < n; r++) this.rowSeed[r] = ((r * 0.6180339887) % 1);
    this.rowVisible = new Uint8Array(n); this.rowLod = new Uint8Array(n); this.rowGear = new Uint32Array(n);
    this.gearTintA = []; this.gearTintB = [];
    this._lists = true; this._attrs = true; // instance lists / every attribute need rebuilding
    this._dirtyRow = new Uint8Array(n); this._dirtyList = new Int32Array(n); this._nDirty = 0; this._dirtyMask = 0; // rows changed since
    this.uniforms = makeUniforms(t, o.look || HORDE_LOOK, o.textures || defaultTextures);
    this.group = new THREE.Group(); this.group.name = 'horde';
    this.layers = []; this.gear = [];
    this.body = this._add(new HordeLayer(this, geometry, { kind: 'body', lod: 0, material: o.material, castShadow: o.castShadow, receiveShadow: o.receiveShadow }));
    this.mesh = this.body.mesh;
    this.lod1 = o.lodGeometry ? this._add(new HordeLayer(this, o.lodGeometry, { kind: 'body', lod: 1, castShadow: o.castShadow, receiveShadow: o.receiveShadow })) : null;
    this.quality = null; this.setQuality(o.quality || 'medium');
  }
  _add(layer) { this.layers.push(layer); this.group.add(layer.mesh); return layer; }

  /** Gear layer driven by the same bones. Returns its index for setGear(). o: { cloth, roughness, doubleSided, castShadow }. */
  addGear(geometry, o = {}) {
    const name = geometry.userData && geometry.userData.name, look = (name && GEAR_LOOK[name]) || {};
    const idx = this.gear.length, n = this.maxInstances;
    this.gearTintA.push(new Float32Array(n * 3).fill(1)); this.gearTintB.push(new Float32Array(n * 3).fill(0.2));
    const layer = this._add(new HordeLayer(this, geometry, { kind: 'gear', gearIndex: idx, cloth: o.cloth ?? look.cloth ?? !!(geometry.userData && geometry.userData.cloth), roughness: o.roughness ?? look.roughness ?? 0.7, doubleSided: o.doubleSided ?? !!(geometry.userData && geometry.userData.doubleSided), castShadow: o.castShadow, receiveShadow: o.receiveShadow }));
    this.gear.push(layer);
    if (look.secondary !== undefined) { const c = new THREE.Color().setHex(look.secondary); for (let r = 0; r < n; r++) { this.gearTintB[idx][r * 3] = c.r; this.gearTintB[idx][r * 3 + 1] = c.g; this.gearTintB[idx][r * 3 + 2] = c.b; } }
    if (this.quality) this.setQuality(this.quality, true);
    this._lists = true;
    return idx;
  }

  // ---- rows
  setVisible(row, on) { on = on ? 1 : 0; if (this.rowVisible[row] !== on) { this.rowVisible[row] = on; this._lists = true; } }
  setLod(row, lod) { lod = lod && this.lod1 ? 1 : 0; if (this.rowLod[row] !== lod) { this.rowLod[row] = lod; this._lists = true; } }
  /** Marks row's instance attributes for re-upload (groups: ATTR_* mask). Call after writing the row arrays directly. */
  touchRow(row, mask = ATTR_ALL) {
    if (!this._dirtyRow[row]) { this._dirtyRow[row] = 1; this._dirtyList[this._nDirty++] = row; }
    this._dirtyMask |= mask;
  }
  setSeed(row, s) { this.rowSeed[row] = s - Math.floor(s); this.touchRow(row, ATTR_ROW); }
  get count() { let c = 0; for (let r = 0; r < this.maxInstances; r++) c += this.rowVisible[r]; return c; }
  set count(v) { for (let r = 0; r < this.maxInstances; r++) this.setVisible(r, r < v); }
  _set3(a, row, r, g, b) { a[row * 3] = r; a[row * 3 + 1] = g; a[row * 3 + 2] = b; this.touchRow(row, ATTR_TINT); }
  setSkinTint(row, r, g, b) { this._set3(this.rowSkin, row, r, g, b); }
  setClothA(row, r, g, b) { this._set3(this.rowClothA, row, r, g, b); }
  setClothB(row, r, g, b) { this._set3(this.rowClothB, row, r, g, b); }
  setParams(row, decay, blood, eye, fog) { const p = this.rowParams, o = row * 4; p[o] = decay; p[o + 1] = blood; p[o + 2] = eye; p[o + 3] = fog; this.touchRow(row, ATTR_PARAMS); }
  setParam(row, which, v) { if (this.rowParams[row * 4 + which] === v) return; this.rowParams[row * 4 + which] = v; this.touchRow(row, ATTR_PARAMS); }
  /** Eye emission: palette index into EYE_COLORS (data/variants.js) and glow 0..7.9. */
  setEye(row, glow, index = 0) { this.setParam(row, 2, index * 8 + Math.min(7.9, Math.max(0, glow))); }
  setWound(row, slot, x, y, z, radius) { const o = row * 16 + slot * 4, w = this.rowWounds; w[o] = x; w[o + 1] = y; w[o + 2] = z; w[o + 3] = radius; this.touchRow(row, ATTR_WOUNDS); }
  clearWounds(row) { this.rowWounds.fill(0, row * 16, row * 16 + 16); this.touchRow(row, ATTR_WOUNDS); }
  /** Gear layer `g` on/off for a row, with its colours (region 1 = A, region 2 = B; linear RGB). */
  setGear(row, g, on, r, gg, b, r2, g2, b2) {
    const bit = 1 << g, cur = this.rowGear[row], next = on ? cur | bit : cur & ~bit;
    if (next !== cur) { this.rowGear[row] = next; this._lists = true; }
    if (r !== undefined) this._set3(this.gearTintA[g], row, r, gg, b);
    if (r2 !== undefined) this._set3(this.gearTintB[g], row, r2, g2, b2);
  }

  // ---- bones
  setBoneMatrices(row, m, offset = 0) {
    const n = this.rowFloats;
    this.boneData.set(offset === 0 && m.length === n ? m : m.subarray(offset, offset + n), row * n);
    if (row < this._lo) this._lo = row; if (row > this._hi) this._hi = row;
  }
  boneOffset(row, b = 0) { return row * this.rowFloats + b * 16; }
  markBonesDirty(first = 0, last = this.maxInstances - 1) { if (first < this._lo) this._lo = first; if (last > this._hi) this._hi = last; }

  /** Per frame, before rendering: rebuilds instance lists / attributes when something changed and uploads dirty bone rows. */
  update(renderer) {
    const L = this.layers;
    if (this._lists) {
      for (let i = 0; i < L.length; i++) { const l = L[i]; for (let k = 0; k < l.count; k++) l.slotOf[l.rows[k]] = -1; l.count = 0; }
      for (let r = 0; r < this.maxInstances; r++) {
        if (!this.rowVisible[r]) continue;
        const body = this.lod1 && this.rowLod[r] ? this.lod1 : this.body; body.slotOf[r] = body.count; body.rows[body.count++] = r;
        const gm = this.rowGear[r]; if (gm) for (let g = 0; g < this.gear.length; g++) if (gm & (1 << g)) { const l = this.gear[g]; l.slotOf[r] = l.count; l.rows[l.count++] = r; }
      }
      this._lists = false; this._attrs = true;
    }
    if (this._attrs) { for (let i = 0; i < L.length; i++) L[i].gather(); this._attrs = false; }
    else if (this._nDirty) for (let i = 0; i < L.length; i++) L[i].gatherRows(this._dirtyList, this._nDirty, this._dirtyMask);
    for (let i = 0; i < this._nDirty; i++) this._dirtyRow[this._dirtyList[i]] = 0;
    this._nDirty = 0; this._dirtyMask = 0;
    if (this._hi < this._lo) return;
    const lo = this._lo, hi = Math.min(this._hi, this.maxInstances - 1), t = this.boneTexture, w = this.boneCount * 4;
    this._lo = Infinity; this._hi = -1;
    if (this.upload === 'auto' && renderer) {
      const p = renderer.properties.get(t);
      if (p.__webglTexture && p.__version === t.version) {
        const gl = renderer.getContext(), st = renderer.state;
        st.bindTexture(gl.TEXTURE_2D, p.__webglTexture);
        st.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); st.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        st.pixelStorei(gl.UNPACK_ALIGNMENT, 4); st.pixelStorei(gl.UNPACK_ROW_LENGTH, 0); st.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0); st.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, lo, w, hi - lo + 1, gl.RGBA, gl.FLOAT, this.boneData, lo * this.rowFloats);
        this.uploads.partial++; return;
      }
    }
    t.needsUpdate = true; this.uploads.viaThree++;
  }

  /** 'low' drops the detail textures (no texture reads in the skin shader). Recompiles: call at load / settings time. */
  setQuality(tier, force) {
    const detail = tier !== 'low';
    if (!force && this.quality === tier) return; this.quality = tier;
    for (const l of this.layers) { const d = l.material.defines; const had = 'HORDE_DETAIL' in d; if (detail) d.HORDE_DETAIL = ''; else delete d.HORDE_DETAIL; if (had !== detail || force) l.material.needsUpdate = true; }
  }
  stats() { return { rows: this.count, lod0: this.body.count, lod1: this.lod1 ? this.lod1.count : 0, gear: this.gear.map((l) => l.count) }; }
  dispose() { for (const l of this.layers) l.dispose(); this.boneTexture.dispose(); }
}

/** Gibs (body.js buildGibs geometry: one bone per gib type) through the same renderer: one draw call for all of them. */
export class HordeGibs extends HordeSkinned {
  constructor(geometry, o = {}) { super(geometry, { ...o, boneCount: o.boneCount || (geometry.userData && geometry.userData.types) || 8, lodGeometry: null }); }
  /** Shows gib `type` in `row` with transform m[offset..+16] (column-major); every other type in the row collapses. */
  setGib(row, type, m, offset = 0) {
    const base = row * this.rowFloats; this.boneData.fill(0, base, base + this.rowFloats);
    for (let k = 0; k < 16; k++) this.boneData[base + type * 16 + k] = m[offset + k];
    this.markBonesDirty(row, row);
  }
  /** Copies the look (tints, decay, blood, seed) of zombie `zrow` of `horde` into gib `row`. */
  copyLook(row, horde, zrow) {
    for (let c = 0; c < 3; c++) { this.rowSkin[row * 3 + c] = horde.rowSkin[zrow * 3 + c]; this.rowClothA[row * 3 + c] = horde.rowClothA[zrow * 3 + c]; this.rowClothB[row * 3 + c] = horde.rowClothB[zrow * 3 + c]; }
    this.rowParams[row * 4] = horde.rowParams[zrow * 4]; this.rowParams[row * 4 + 1] = Math.max(0.5, horde.rowParams[zrow * 4 + 1]); this.rowParams[row * 4 + 2] = 0; this.rowParams[row * 4 + 3] = horde.rowParams[zrow * 4 + 3];
    this.rowSeed[row] = horde.rowSeed[zrow]; this.touchRow(row);
  }
}

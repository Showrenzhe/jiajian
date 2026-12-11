'use strict';

/* 佳剪 Route 3 Hybrid Liquid Glass Engine (v3 — Full Gooey SDF + Showcase Suite)
 * Adapted from bilalgursen/liquid-glass (MIT) for vanilla Electron (zero deps, strict CSP).
 *
 * WebGL2 Optical Shader (shared single GL2 context, 0% idle GPU/CPU):
 *   - Smooth-union SDF (`melt`) supporting:
 *     1. GlassActionButton: floating glass droplet beside button that stretches on a gooey bridge & melts in
 *     2. GlassSelect / GlassPopup: listbox/popover swelling out of its button on a stretching, snapping gooey neck
 *     3. GlassButtonGroup: single shared WebGL2 optical glass body around related toolbars + `reveal` hover labels
 *     4. Switch (flip + drag/flick), Tabs (travelling optical lens), RangeSlider (convex lens), Checkbox (glass cap)
 *     5. Hero GlassButton (optics + cursor-aimed specular rim + press LIGHT)
 *
 * Tactile Spring Physics (event-driven, 0% idle):
 *   - Gel-Pull (PULL rubber-band drag + orthogonal thinning + gel rebound)
 *   - Out-of-phase liquid wobble (HOVER_X / HOVER_Y)
 *   - GlassSearch budding clear droplet, GlassMenu staggered blur-in, GlassSweep theme wave
 *
 * Disables cleanly in data-glass="lite"|"off", software rendering, and a11y reduced modes.
 */
(() => {
  const root = document.documentElement;
  if (!root || typeof window === 'undefined') return;

  const SHADER_DPR_REF = 2.27;
  const QUAD = new Float32Array([-1, 1, 0, 1, -1, -1, 0, 0, 1, 1, 1, 1, -1, -1, 0, 0, 1, -1, 1, 0, 1, 1, 1, 1]);
  const VERTEX = `#version 300 es
in vec2 aPos;
in vec2 aUv;
out vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;
  const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

layout( std140 ) uniform Lens {
  vec2 uSize;
  float uUnit;
  vec2 uCenter;
  vec2 uStretch;
  vec2 uHalf;
  float uRadius;
  float uBevel;
  float uRefract;
  vec2 uShift;
  float uMag;
  float uDisp;
  float uBlurC;
  float uBlurE;
  float uBlurShift;
  vec3 uSurface;
  float uTopRefl;
  vec3 uFrostCenter;
  vec3 uFrostEdge;
  float uFrost;
  float uInner;
  vec2 uLightDir;
  float uLightMix;
  float uDevicePx;
  float uRim;
  float uCaustic;
  vec4 uLight;
  float uLensOn;
  float uFgHide;
  float uShSoft;
  float uShOff;
  float uShOp;
  vec4 uDrop;       // (offsetX, offsetY, radius, meltK) in local design units
  vec4 uBlob;       // (offsetX, offsetY, halfW, halfH) in local design units
  vec2 uBlobShape;  // (cornerRadius, meltK)
  vec4 uBlobNeck;   // (neckX, neckW, fadeAmount, fadeReach)
};
uniform sampler2D uBack;
uniform sampler2D uFront;

in vec2 vUv;
out vec4 outColor;

float sdRBox(vec2 lp, vec2 hb, float r) {
  vec2 q = abs(lp) - hb + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float melt(float a, float b, float k) {
  float kk = max(k, 0.001);
  float h = clamp(0.5 + 0.5 * (b - a) / kk, 0.0, 1.0);
  return mix(b, a, h) - kk * h * (1.0 - h);
}

float blobSoft(vec2 lp) {
  float k = uBlobShape.y;
  if (uBlobNeck.y > 0.0) {
    float n = (lp.x - uBlobNeck.x) / uBlobNeck.y;
    k *= exp(0.2 - sqrt(n * n + 0.04));
  }
  if (uBlobNeck.z > 0.0) {
    float back = smoothstep(-uHalf.y, -uHalf.y + 2.0 * uHalf.y * max(uBlobNeck.w, 0.01), lp.y * sign(uBlob.y));
    k *= mix(1.0, back, uBlobNeck.z);
  }
  return max(k, 0.001);
}

float glassSdf(vec2 lp) {
  float d = sdRBox(lp, uHalf, uRadius);
  if (uDrop.z > 0.01) {
    float dd = length(lp - uDrop.xy) - uDrop.z;
    d = uDrop.w > 0.01 ? melt(d, dd, uDrop.w) : min(d, dd);
  }
  if (uBlob.z > 0.01 && uBlob.w > 0.01) {
    float br = min(uBlobShape.x, min(uBlob.z, uBlob.w) - 0.5);
    float db = sdRBox(lp - uBlob.xy, uBlob.zw, max(br, 0.5));
    d = uBlobShape.y > 0.01 ? melt(d, db, blobSoft(lp)) : min(d, db);
  }
  return d;
}

float bevelHeight(float d) {
  return sqrt(1.0 - pow(1.0 - pow(clamp((-d) / uBevel, 0.0, 1.0), 0.7142857142857143), 2.0));
}

void main() {
  vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uSize;
  vec2 p = px / vec2(uUnit);
  vec4 base = texture(uBack, vUv);

  vec2 local = (p - uCenter) / uStretch;
  float dist = glassSdf(local);
  float dxSdf = glassSdf(local + vec2(1.25, 0.0));
  float dySdf = glassSdf(local + vec2(0.0, 1.25));

  float h = bevelHeight(dist);
  float hx = bevelHeight(dxSdf);
  float hy = bevelHeight(dySdf);
  vec3 normal = normalize(vec3(-(vec2(hx - h, hy - h) / 1.25) * 42.0, 1.0));
  float depth = clamp(1.0 - h, 0.0, 1.0);
  float edge = smoothstep(uBevel * 0.35, 0.0, -dist);
  vec2 grad = vec2(dxSdf - dist, dySdf - dist);
  vec2 sdfDir = length(grad) > 1e-5 ? normalize(grad) : vec2(0.0, -1.0);

  vec2 refr = -(sdfDir * uRefract * pow(edge, 1.6));
  vec2 origin = uCenter + uShift;
  vec2 magnified = local * (1.0 / (uMag * h + 1.0));
  vec2 atG = (origin + magnified + refr) * uUnit;
  vec2 uvG = clamp(vec2(atG.x / uSize.x, 1.0 - atG.y / uSize.y), vec2(0.0005), vec2(0.9995));
  float disp = uDisp * 0.35;
  vec2 atR = (origin + magnified + refr * (1.0 + disp)) * uUnit;
  vec2 uvR = clamp(vec2(atR.x / uSize.x, 1.0 - atR.y / uSize.y), vec2(0.0005), vec2(0.9995));
  vec2 atB = (origin + magnified + refr * (1.0 - disp)) * uUnit;
  vec2 uvB = clamp(vec2(atB.x / uSize.x, 1.0 - atB.y / uSize.y), vec2(0.0005), vec2(0.9995));

  float lod = max(mix(uBlurC, uBlurE, pow(edge, 1.3)) + uBlurShift, 0.0);
  vec4 texelR = textureLod(uBack, uvR, lod);
  vec4 texelG = textureLod(uBack, uvG, lod);
  vec4 texelB = textureLod(uBack, uvB, lod);
  vec3 glass = vec3(
    (texelR.rgb + (1.0 - texelR.a) * uSurface).r,
    (texelG.rgb + (1.0 - texelG.a) * uSurface).g,
    (texelB.rgb + (1.0 - texelB.a) * uSurface).b
  );

  float nx = clamp(local.x / max(uHalf.x, 1.0), -1.0, 1.0);
  float ny = clamp(local.y / max(uHalf.y, 1.0), -1.0, 1.0);
  glass *= pow(clamp(vec3(1.0) - vec3(1.0, 1.0, 0.72) * (((smoothstep(0.75, -0.05, ny) * (nx * -0.12 + 1.0)) * uTopRefl * 0.6) + 0.02), vec3(0.0), vec3(1.0)), vec3(0.45454545454545453));

  glass = mix(glass, mix(uFrostCenter, uFrostEdge, pow(depth, 1.6)), uFrost);

  float up = clamp(-sdfDir.y, 0.0, 1.0);
  float left = clamp(-sdfDir.x, 0.0, 1.0);
  float right = clamp(sdfDir.x, 0.0, 1.0);
  float down = clamp(sdfDir.y, 0.0, 1.0);
  glass *= vec3(pow(clamp(1.0 - smoothstep(uBevel * -0.19, uBevel * -0.024, dist) * (up + left * 0.6 + right * 0.3 + down * 0.15) * uInner * 2.2, 0.0, 1.0), 0.45454545454545453));
  glass *= vec3(pow(clamp(1.0 - smoothstep(uBevel * -0.73, uBevel * -0.13, dist) * left * uInner * 2.0, 0.0, 1.0), 0.45454545454545453));
  glass *= vec3(pow(clamp(1.0 - exp(-pow((dist + uBevel * 0.45) / (uBevel * 0.26), 2.0)) * (right * 0.9 + up * 0.5 + left * 0.4 + down * 0.3) * uInner * 1.5, 0.0, 1.0), 0.45454545454545453));

  float lightCos = dot(sdfDir, uLightDir);
  float facing = clamp(lightCos, 0.0, 1.0);
  vec3 rimCol = mix(vec3(1.0), mix(vec3(0.82, 0.9, 1.08), vec3(1.2, 0.95, 0.78), smoothstep(0.1, -0.5, nx)), down * 0.6);
  float away = clamp(-lightCos, 0.0, 1.0);
  float lean = uLightMix * 0.4;
  rimCol = mix(rimCol, vec3(0.12, 0.6, 1.2), mix(left, away, lean) * 0.85);
  float rimW = max(uDevicePx * 1.1, 1.0);
  glass += rimCol * ((smoothstep(rimW * 1.6, 0.0, abs(dist + rimW * 1.8)) * mix(pow(right, 2.0) * exp(-pow(local.y / 30.0, 2.0)) * 0.9 + pow(down, 2.0) * 0.2 + pow(left, 2.0) * 0.55, pow(facing, 2.0) * 0.9 + pow(away, 2.0) * 0.55, lean) * uRim) + (pow(clamp(1.0 - normal.z, 0.0, 1.0), 6.0) * mix(right, facing, lean) * 0.02));

  glass += vec3(1.0, 0.92, 0.86) * (smoothstep(0.72, 0.98, depth) * down * uCaustic);
  glass = mix(glass, vec3(1.0), uLight.w * max(1.0 - length((p - uCenter) - uLight.xy) / max(uLight.z, 0.001), 0.0));

  float aa = max(fwidth(dist), 0.0001);
  float mask = smoothstep(aa, -aa, dist) * uLensOn;

  float hideBg = step(uFgHide, -0.5);
  vec4 outsideBase = mix(base, vec4(0.0), hideBg);
  float fgMask = max(uFgHide, 0.0);
  vec4 fgTexel = texture(uFront, vUv);
  vec4 fg = fgTexel * (1.0 - (mask * (1.0 - uFrost) * fgMask));

  float dNear = glassSdf(local - vec2(0.0, uShOff));
  float dFar = glassSdf(local - vec2(0.0, uShOff * 1.6));
  float sh = ((1.0 - smoothstep(-6.0, uShSoft, dNear)) * uShOp + (1.0 - smoothstep(-10.0, uShSoft * 1.5, dFar)) * uShOp) * (smoothstep(-0.1, 0.9, ny) * 0.92 + 0.08) * smoothstep(-4.0, 14.0, dist);
  float borderFade = smoothstep(0.0, 14.0, min(min(px.x, px.y), min(uSize.x - px.x, uSize.y - px.y)));
  float keep = pow(clamp(1.0 - clamp(sh, 0.0, 0.85) * borderFade * uLensOn, 0.0, 1.0), 0.45454545454545453);

  vec4 col = fg + mix(vec4(outsideBase.rgb * keep, outsideBase.a + (1.0 - outsideBase.a) * (1.0 - keep)), vec4(clamp(glass, 0.0, 1.0), 1.0), mask) * (1.0 - fg.a);
  outColor = max(col, 0.0);
}
`;

  const UNIFORMS = [
    'uSize', 'uUnit', 'uCenter', 'uStretch', 'uHalf', 'uRadius', 'uBevel',
    'uRefract', 'uShift', 'uMag', 'uDisp', 'uBlurC', 'uBlurE', 'uBlurShift',
    'uSurface', 'uTopRefl', 'uFrostCenter', 'uFrostEdge', 'uFrost', 'uInner',
    'uLightDir', 'uLightMix', 'uDevicePx', 'uRim', 'uCaustic', 'uLight',
    'uLensOn', 'uFgHide', 'uShSoft', 'uShOff', 'uShOp',
    'uDrop', 'uBlob', 'uBlobShape', 'uBlobNeck',
  ];

  const TOKENS = {
    light: {
      surface: '#ffffff',
      track: '#c6c5c9',
      accent: '#3291FF',
      frostCenter: '#ffffff',
      frostEdge: '#e9ebef',
      text: '#1d1d1f',
      textMuted: '#6e6e75',
      well: 'rgba(0, 0, 0, 0.055)',
    },
    dark: {
      surface: '#202227',
      track: '#3a3d45',
      accent: '#3291FF',
      frostCenter: '#4e525c',
      frostEdge: '#3b3e47',
      text: '#f5f5f7',
      textMuted: '#a8aeb9',
      well: 'rgba(255, 255, 255, 0.08)',
    },
  };

  /* Exact springs from bilalgursen/liquid-glass/engine.ts */
  const PRESS = { omega: 16, zeta: 0.6 };
  const HOVER_X = { omega: 17, zeta: 0.42 };
  const HOVER_Y = { omega: 12, zeta: 0.34 };
  const SLIDE = { omega: 14, zeta: 0.75 };
  const DROPLET_OUT = { omega: 5.5, zeta: 0.72 };
  const DROPLET_IN = { omega: 13, zeta: 0.7 };
  const GOOEY = {
    weight: 6,
    openSpeed: 11,
    openDamping: 1,
    closeSpeed: 26,
    detachAt: 0.1,
    snapSpeed: 5.6,
    attachSpeed: 28,
    letGoSpeed: 16,
    neckSoftness: 50,
    neckPull: 11,
    kick: 6,
    recoilSpeed: 4,
    recoilDamping: 1,
    triggerSag: 6,
    itemsAt: 0.62,
    itemsGap: 0.04,
    itemsFade: 0.16,
    listOut: 0.045,
    settle: 0.11,
    quickOpen: 2.45,
    quickClose: 3.2,
    smallNeckSoftness: 14,
    smallEdgeFade: 1,
    smallEdgeReach: 0.5,
    smallNeck: 0.6,
    smallNeckWide: 1.2,
  };
  const PULL = {
    smallUntil: 72,
    smallReach: 4,
    smallReachPerPx: 0.14,
    reach: 3,
    reachPerPx: 0.035,
    reachMax: 9,
    resistance: 0.55,
    follow: 0.18,
    followPerPx: 5e-4,
    release: 0.48,
    releaseBounce: 0.42,
    stretch: 0.46,
    smallStretchMax: 0.16,
    stretchMax: 0.1,
  };

  const SLIDER_OPTICS = {
    refraction: 37,
    restRefraction: 6,
    bevelWidth: 62,
    cornerRadius: 126,
    magnification: 0,
    dispersion: 0.12,
    blurCenter: 0.35,
    blurEdge: 2.2,
    frostBlur: 4,
    rimIntensity: 0.55,
    topReflection: 0.3,
    innerShading: 0.1,
    causticStrength: 0.08,
    shadowOpacity: 0.12,
    shadowSoftness: 34,
    shadowOffset: 22,
  };

  const lerp = (a, b, t) => a + (b - a) * t;
  const saturate = (v) => Math.max(0, Math.min(1, v));
  const smooth = (a, b, v) => {
    const t = saturate((v - a) / (b - a));
    return t * t * (3 - 2 * t);
  };

  function rubberBand(offset, limit, resistance = 0.55) {
    if (!(limit > 0)) return 0;
    return Math.sign(offset) * limit * (1 - 1 / ((Math.abs(offset) * resistance) / limit + 1));
  }

  function hexToRgb(hex) {
    const h = hex.replace('#', '');
    const n = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h.slice(0, 6), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  function cssColorToRgb(colorStr, fallbackHex) {
    if (!colorStr) return hexToRgb(fallbackHex);
    if (colorStr.startsWith('#')) return hexToRgb(colorStr);
    const m = colorStr.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
    if (m) return [+m[1] / 255, +m[2] / 255, +m[3] / 255];
    return hexToRgb(fallbackHex);
  }

  function stepSpring(s, target, omega, zeta, dt) {
    const d = s.x - target;
    if (zeta > 0.9995) {
      const b = s.v + omega * d;
      const e = Math.exp(-omega * dt);
      s.x = target + (d + b * dt) * e;
      s.v = (s.v - omega * b * dt) * e;
    } else {
      const wd = omega * Math.sqrt(1 - zeta * zeta);
      const b = (s.v + zeta * omega * d) / wd;
      const e = Math.exp(-zeta * omega * dt);
      const cos = Math.cos(wd * dt);
      const sin = Math.sin(wd * dt);
      const x = (d * cos + b * sin) * e;
      s.x = target + x;
      s.v = e * wd * (b * cos - d * sin) - zeta * omega * x;
    }
    const scale = Math.max(1, Math.abs(target));
    const settled = Math.abs(s.x - target) < 5e-4 * scale && Math.abs(s.v) < 0.005 * scale;
    if (settled) {
      s.x = target;
      s.v = 0;
    }
    return !settled;
  }

  function scaleOptics(o, k) {
    return {
      ...o,
      refraction: o.refraction * k,
      restRefraction: o.restRefraction * k,
      bevelWidth: o.bevelWidth * k,
      shadowSoftness: o.shadowSoftness * k,
      shadowOffset: o.shadowOffset * k,
    };
  }

  function pressedLens(press, rest, lens, frostAtRest, o = SLIDER_OPTICS) {
    const p = Math.max(-0.12, Math.min(1.15, press));
    const pc = saturate(press);
    const hx = lerp(rest.w / 2, lens.w / 2, p);
    const hy = lerp(rest.h / 2, lens.h / 2, p);
    const frost = frostAtRest * (1 - pc);
    const clear = 1 - frost;
    return {
      hx,
      hy,
      radius: Math.min(lerp(rest.h / 2, o.cornerRadius, pc), Math.min(hx, hy) - 1),
      bevel: Math.max(lerp(rest.h * 0.42, o.bevelWidth, pc), 2),
      refract: lerp(o.restRefraction, o.refraction, pc) * lerp(0.06, 1, clear),
      mag: o.magnification * pc,
      disp: o.dispersion * clear,
      blurCenter: lerp(o.blurCenter, o.frostBlur, frost),
      blurEdge: lerp(o.blurEdge, o.frostBlur, frost),
      frost,
      rim: o.rimIntensity * lerp(0.04, 1, clear),
      caustic: o.causticStrength * clear,
      inner: o.innerShading * clear,
      topRefl: o.topReflection * clear,
      shadowOpacity: o.shadowOpacity * lerp(0.55, 1, pc) * clear,
      shadowSoftness: o.shadowSoftness * lerp(0.6, 1, pc),
      shadowOffset: o.shadowOffset * lerp(0.5, 1, pc),
    };
  }

  function roundRect(ctx, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.roundRect(x, y, Math.max(w, 0), Math.max(h, 0), rr);
  }

  function drawTrack(ctx, o) {
    const { x, y, length, height, fillEnd } = o;
    roundRect(ctx, x, y - height / 2, length, height, height / 2);
    ctx.fillStyle = o.track;
    ctx.fill();
    const end = Math.max(x + height, fillEnd);
    if (fillEnd <= x || (o.fillOpacity ?? 1) <= 0) return;
    ctx.save();
    ctx.globalAlpha = o.fillOpacity ?? 1;
    roundRect(ctx, x, y - height / 2, end - x, height, height / 2);
    ctx.fillStyle = o.accent;
    ctx.fill();
    ctx.restore();
  }

  const mqReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const mqReducedTransparency = window.matchMedia('(prefers-reduced-transparency: reduce)');
  const mqMoreContrast = window.matchMedia('(prefers-contrast: more)');
  const mqForcedColors = window.matchMedia('(forced-colors: active)');

  function isWebGLAllowed() {
    if (window.workbench?.softwareRenderingActive === true) return false;
    if (root.dataset.glass !== 'full') return false;
    if (mqReducedTransparency.matches || mqMoreContrast.matches || mqForcedColors.matches) return false;
    return true;
  }

  function isMotionAllowed() {
    return root.dataset.glass !== 'off' && !mqReducedMotion.matches && !mqForcedColors.matches;
  }

  function currentTheme() {
    return root.dataset.theme === 'dark' ? 'dark' : 'light';
  }

  function findOpaqueSurfaceRgb(el, theme) {
    let node = el;
    while (node && node.nodeType === 1) {
      const bg = getComputedStyle(node).backgroundColor;
      if (bg && bg !== 'transparent' && !/rgba\([^)]*,\s*0\s*\)$/.test(bg)) {
        const m = bg.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?/i);
        if (m && (m[4] === undefined || parseFloat(m[4]) >= 0.85)) {
          return [+m[1] / 255, +m[2] / 255, +m[3] / 255];
        }
      }
      node = node.parentElement;
    }
    return hexToRgb(TOKENS[theme].surface);
  }

  const EMPTY_LENS = {
    visible: false, x: 0, y: 0, hx: 1, hy: 1, radius: 1, bevel: 1,
    refract: 0, mag: 0, disp: 0, blurCenter: 0, blurEdge: 0, frost: 1,
    rim: 0, caustic: 0, inner: 0, topRefl: 0, shadowOpacity: 0, shadowSoftness: 1, shadowOffset: 0,
  };

  /* ═══════════════════════════════════════════════════════════════════════════
   * 1. Shared WebGL2 Runtime (with Smooth-Union Gooey SDF)
   * ═══════════════════════════════════════════════════════════════════════════ */
  function createRuntime() {
    const glCanvas = document.createElement('canvas');
    let gl = null;
    try {
      gl = glCanvas.getContext('webgl2', {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        failIfMajorPerformanceCaveat: true,
      });
    } catch {
      gl = null;
    }
    if (!gl) return null;

    let glW = 0;
    let glH = 0;
    let at = null;
    let block = new Float32Array(0);
    let alive = false;

    function setUp() {
      const compile = (type, src) => {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        return sh;
      };
      const vs = compile(gl.VERTEX_SHADER, VERTEX);
      const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT);
      const program = gl.createProgram();
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.bindAttribLocation(program, 0, 'aPos');
      gl.bindAttribLocation(program, 1, 'aUv');
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, QUAD, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
      const lens = gl.getUniformBlockIndex(program, 'Lens');
      gl.uniformBlockBinding(program, lens, 0);
      const offsets = gl.getActiveUniforms(program, gl.getUniformIndices(program, UNIFORMS), gl.UNIFORM_OFFSET);
      at = Object.fromEntries(UNIFORMS.map((name, i) => [name, offsets[i] / 4]));
      block = new Float32Array(gl.getActiveUniformBlockParameter(program, lens, gl.UNIFORM_BLOCK_DATA_SIZE) / 4);
      gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, gl.createBuffer());
      gl.bufferData(gl.UNIFORM_BUFFER, block.byteLength, gl.DYNAMIC_DRAW);
      gl.uniform1i(gl.getUniformLocation(program, 'uBack'), 0);
      gl.uniform1i(gl.getUniformLocation(program, 'uFront'), 1);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      return true;
    }

    alive = setUp();
    if (!alive) return null;

    function upload(tex, unitIdx, layer, mipmapped) {
      gl.activeTexture(gl.TEXTURE0 + unitIdx);
      if (!tex) {
        tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmapped ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      } else {
        gl.bindTexture(gl.TEXTURE_2D, tex);
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, layer);
      if (mipmapped) gl.generateMipmap(gl.TEXTURE_2D);
      return tex;
    }

    const views = new Set();
    let raf = 0;
    let last = 0;
    let enabled = isWebGLAllowed();

    const wake = () => {
      if (!enabled || !alive) return;
      if (!raf) raf = requestAnimationFrame(tick);
    };

    const syncMode = () => {
      enabled = isWebGLAllowed();
      root.dataset.lgWebgl = enabled ? 'on' : 'off';
      if (enabled) {
        for (const v of views) v.dirty = true;
        wake();
      } else if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
        last = 0;
      }
    };

    glCanvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      alive = false;
      root.dataset.lgWebgl = 'off';
    });
    glCanvas.addEventListener('webglcontextrestored', () => {
      for (const v of views) {
        v.bgTex = v.fgTex = null;
        v.dirty = true;
      }
      glW = glCanvas.width;
      glH = glCanvas.height;
      alive = setUp();
      syncMode();
    });

    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        for (const v of views) {
          if (v.canvas === entry.target) {
            v.visible = entry.isIntersecting;
            if (v.visible) v.dirty = true;
          }
        }
      }
      wake();
    });

    new MutationObserver(() => syncMode()).observe(root, {
      attributes: true,
      attributeFilter: ['data-glass', 'data-theme', 'data-theme-changing'],
    });
    for (const mq of [mqReducedTransparency, mqMoreContrast, mqForcedColors]) {
      mq.addEventListener('change', syncMode);
    }

    const pointer = { x: 0, y: 0, active: false, moved: false, mix: 0 };
    window.addEventListener('pointermove', (e) => {
      if (!enabled) return;
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
      pointer.moved = true;
      wake();
    }, { passive: true });
    document.documentElement.addEventListener('pointerleave', () => {
      pointer.active = false;
      pointer.moved = true;
      wake();
    });

    function resizeLayers(v, spec) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const devW = Math.max(2, Math.round(spec.width * dpr));
      const devH = Math.max(2, Math.round(spec.height * dpr));
      if (devW === v.devW && devH === v.devH && dpr === v.dpr) return;
      v.devW = devW;
      v.devH = devH;
      v.dpr = dpr;
      v.canvas.width = devW;
      v.canvas.height = devH;
      v.bgCanvas.width = v.fgCanvas.width = devW;
      v.bgCanvas.height = v.fgCanvas.height = devH;
    }

    function aimLight(v, spec) {
      const rect = v.canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      const dx = pointer.x - (rect.left + v.lensX * spec.unit);
      const dy = pointer.y - (rect.top + v.lensY * spec.unit);
      const d = Math.hypot(dx, dy);
      const aim = d > 0.5 ? Math.round(Math.atan2(dy, dx) * (360 / Math.PI)) : v.aim;
      const mix = spec.cursorLight ? pointer.mix : 0;
      const same = mix === v.u.lightMix && (mix === 0 || aim === v.aim);
      if (aim !== v.aim) {
        v.aim = aim;
        v.u.lightDir[0] = Math.cos((aim * Math.PI) / 360);
        v.u.lightDir[1] = Math.sin((aim * Math.PI) / 360);
      }
      v.u.lightMix = mix;
      return !same;
    }

    function present(v) {
      if (!alive || !v.bgTex || !v.fgTex || v.devW < 2 || v.devH < 2) return;
      if (glW < v.devW || glH < v.devH) {
        glW = glCanvas.width = Math.max(glW, v.devW);
        glH = glCanvas.height = Math.max(glH, v.devH);
      }
      gl.viewport(0, glH - v.devH, v.devW, v.devH);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, v.bgTex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, v.fgTex);

      const u = v.u;
      block.set(u.size, at.uSize);
      block[at.uUnit] = u.unit;
      block[at.uDevicePx] = u.devicePx;
      block[at.uBlurShift] = u.blurShift;
      block.set(u.center, at.uCenter);
      block.set(u.half, at.uHalf);
      block[at.uRadius] = u.radius;
      block[at.uBevel] = u.bevel;
      block[at.uRefract] = u.refract;
      block[at.uMag] = u.mag;
      block[at.uDisp] = u.disp;
      block[at.uBlurC] = u.blurC;
      block[at.uBlurE] = u.blurE;
      block[at.uFrost] = u.frost;
      block[at.uRim] = u.rim;
      block[at.uCaustic] = u.caustic;
      block[at.uInner] = u.inner;
      block[at.uTopRefl] = u.topRefl;
      block[at.uShOp] = u.shOp;
      block[at.uShSoft] = u.shSoft;
      block[at.uShOff] = u.shOff;
      block.set(u.stretch, at.uStretch);
      block.set(u.shift, at.uShift);
      block.set(u.frostCenter, at.uFrostCenter);
      block.set(u.frostEdge, at.uFrostEdge);
      block.set(u.surface, at.uSurface);
      block[at.uLensOn] = u.lensOn;
      block.set(u.lightDir, at.uLightDir);
      block[at.uLightMix] = u.lightMix;
      block.set(u.light, at.uLight);
      block[at.uFgHide] = u.fgHide;
      block.set(u.drop, at.uDrop);
      block.set(u.blob, at.uBlob);
      block.set(u.blobShape, at.uBlobShape);
      block.set(u.blobNeck, at.uBlobNeck);

      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, block);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      v.ctx.clearRect(0, 0, v.devW, v.devH);
      v.ctx.drawImage(glCanvas, 0, 0, v.devW, v.devH, 0, 0, v.devW, v.devH);
    }

    function render(v, refresh) {
      const spec = v.spec();
      if (!spec || spec.width < 2 || spec.height < 2) return;
      resizeLayers(v, spec);
      const theme = currentTheme();
      const tokens = TOKENS[theme];
      const bg = v.bgCanvas.getContext('2d');
      const fg = v.fgCanvas.getContext('2d');
      for (const ctx of [bg, fg]) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, v.devW, v.devH);
        ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
      }
      const lens = spec.draw(bg, fg, tokens, theme);
      if (!lens) return;
      v.bgTex = upload(v.bgTex, 0, v.bgCanvas, true);
      v.fgTex = upload(v.fgTex, 1, v.fgCanvas, false);

      const u = v.u;
      u.size[0] = v.devW;
      u.size[1] = v.devH;
      u.unit = spec.unit * v.dpr;
      u.devicePx = 1 / (spec.unit * v.dpr);
      u.blurShift = Math.log2(Math.max((spec.unit * v.dpr) / SHADER_DPR_REF, 1e-3));
      u.center[0] = lens.x;
      u.center[1] = lens.y;
      u.half[0] = Math.max(lens.hx, 0.5);
      u.half[1] = Math.max(lens.hy, 0.5);
      u.radius = Math.max(0, Math.min(lens.radius, Math.min(lens.hx, lens.hy) - 0.5));
      u.bevel = Math.max(lens.bevel, 1);
      u.refract = lens.refract;
      u.mag = lens.mag;
      u.disp = lens.disp;
      u.blurC = lens.blurCenter;
      u.blurE = lens.blurEdge;
      u.frost = lens.frost;
      u.rim = lens.rim;
      u.caustic = lens.caustic;
      u.inner = lens.inner;
      u.topRefl = lens.topRefl;
      u.shOp = lens.shadowOpacity;
      u.shSoft = lens.shadowSoftness;
      u.shOff = lens.shadowOffset;
      u.stretch[0] = lens.stretchX ?? 1;
      u.stretch[1] = lens.stretchY ?? 1;
      u.shift[0] = lens.shiftX ?? 0;
      u.shift[1] = 0;
      const lt = lens.light || [0, 0, 1, 0];
      u.light[0] = lt[0]; u.light[1] = lt[1]; u.light[2] = lt[2]; u.light[3] = lt[3];
      const dr = lens.drop || [0, 0, 0, 0];
      u.drop[0] = dr[0]; u.drop[1] = dr[1]; u.drop[2] = dr[2]; u.drop[3] = dr[3];
      const bl = lens.blob || [0, 0, 0, 0];
      u.blob[0] = bl[0]; u.blob[1] = bl[1]; u.blob[2] = bl[2]; u.blob[3] = bl[3];
      const bs = lens.blobShape || [0, 0];
      u.blobShape[0] = bs[0]; u.blobShape[1] = bs[1];
      const bn = lens.blobNeck || [0, 0, 0, 0];
      u.blobNeck[0] = bn[0]; u.blobNeck[1] = bn[1]; u.blobNeck[2] = bn[2]; u.blobNeck[3] = bn[3];

      const fc = cssColorToRgb(lens.frostCenter, tokens.frostCenter);
      const fe = cssColorToRgb(lens.frostEdge, tokens.frostEdge);
      u.frostCenter[0] = fc[0]; u.frostCenter[1] = fc[1]; u.frostCenter[2] = fc[2];
      u.frostEdge[0] = fe[0]; u.frostEdge[1] = fe[1]; u.frostEdge[2] = fe[2];
      if (refresh || !v.surfaceRgb) v.surfaceRgb = findOpaqueSurfaceRgb(v.canvas.parentElement, theme);
      u.surface[0] = v.surfaceRgb[0]; u.surface[1] = v.surfaceRgb[1]; u.surface[2] = v.surfaceRgb[2];
      u.lensOn = lens.visible === false ? 0 : 1;
      u.fgHide = spec.fgUnderLens ?? 0;
      v.lensX = lens.x;
      v.lensY = lens.y;
      aimLight(v, spec);
      present(v);
    }

    function tick(now) {
      raf = 0;
      if (!enabled || !alive) {
        last = 0;
        return;
      }
      const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
      last = now;
      const mixTarget = pointer.active ? 1 : 0;
      const mixBefore = pointer.mix;
      pointer.mix = mqReducedMotion.matches ? mixTarget : pointer.mix + (mixTarget - pointer.mix) * Math.min(1, dt * 6);
      if (Math.abs(pointer.mix - mixTarget) < 0.002) pointer.mix = mixTarget;
      const relight = pointer.moved || pointer.mix !== mixBefore;
      pointer.moved = false;
      let running = pointer.mix !== mixTarget;

      for (const v of views) {
        if (!v.canvas.isConnected) {
          views.delete(v);
          io.unobserve(v.canvas);
          continue;
        }
        const spec = v.spec();
        const moving = spec.step ? spec.step(dt, mqReducedMotion.matches) : false;
        if (moving) running = true;
        if (!v.visible) continue;
        if (moving || v.dirty) {
          const refresh = v.dirty;
          v.dirty = false;
          render(v, refresh);
        } else if (relight && v.devW > 0 && spec.cursorLight && aimLight(v, spec)) {
          present(v);
        }
      }
      if (running) raf = requestAnimationFrame(tick);
      else last = 0;
    }

    syncMode();

    return {
      wake,
      addView(canvas, specFn) {
        const view = {
          canvas,
          ctx: canvas.getContext('2d', { willReadFrequently: false }),
          spec: specFn,
          bgCanvas: document.createElement('canvas'),
          fgCanvas: document.createElement('canvas'),
          bgTex: null,
          fgTex: null,
          devW: 0,
          devH: 0,
          dpr: 0,
          dirty: true,
          visible: true,
          surfaceRgb: null,
          lensX: 0,
          lensY: 0,
          aim: 9999,
          u: {
            size: [1, 1], unit: 1, devicePx: 1, blurShift: 0,
            center: [0, 0], half: [1, 1], radius: 1, bevel: 1,
            refract: 0, mag: 0, disp: 0, blurC: 0.35, blurE: 2.2,
            frost: 0, rim: 0.55, caustic: 0.08, inner: 0.1, topRefl: 0.3,
            shOp: 0.12, shSoft: 34, shOff: 22, stretch: [1, 1], shift: [0, 0],
            frostCenter: [1, 1, 1], frostEdge: [0.91, 0.92, 0.94],
            surface: [1, 1, 1], lensOn: 1, lightDir: [0, -1], lightMix: 0,
            light: [0, 0, 1, 0], fgHide: 0,
            drop: [0, 0, 0, 0], blob: [0, 0, 0, 0], blobShape: [0, 0], blobNeck: [0, 0, 0, 0],
          },
        };
        views.add(view);
        io.observe(canvas);
        wake();
        return {
          invalidate() {
            view.dirty = true;
            wake();
          },
        };
      },
    };
  }

  /* ═══════════════════════════════════════════════════════════════════════════
   * 2. WebGL2 GlassActionButton — Real Gooey Separated Droplet Arrow!
   * ═══════════════════════════════════════════════════════════════════════════ */
  function enhanceActionButton(rt, btn, variant = 'tinted') {
    if (btn.dataset.lgActionBtn && btn.querySelector(':scope > .lg-btn-canvas')) return;
    btn.dataset.lgActionBtn = variant;
    btn.dataset.lgGlassBtn = variant;

    const DESIGN_H = 120;
    const MARGIN = variant === 'card' ? { x: 0, top: 0, bottom: 0 } : { x: 24, top: 18, bottom: 32 };
    const canvas = document.createElement('canvas');
    canvas.className = 'lg-gl-canvas lg-btn-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    btn.prepend(canvas);

    let dropGlyph = btn.querySelector(':scope > .lg-action-drop');
    if (!dropGlyph) {
      dropGlyph = document.createElement('span');
      dropGlyph.className = 'lg-action-drop';
      dropGlyph.setAttribute('aria-hidden', 'true');
      dropGlyph.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
      btn.appendChild(dropGlyph);
    }

    const s = {
      press: { x: 0, v: 0 },
      hoverX: { x: 0, v: 0 },
      hoverY: { x: 0, v: 0 },
      glow: { x: 0, v: 0 },
      drop: { x: 1, v: 0 }, // 1 = droplet floats apart, 0 = melted into body!
      hovered: false,
      pressed: false,
      mergedUntil: 0,
      px: 0,
      py: 0,
    };

    const handle = rt.addView(canvas, () => {
      const rect = btn.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 14) return { width: 2, height: 2, unit: 1, draw: () => EMPTY_LENS };
      const w = rect.width;
      const h = rect.height;
      const unit = h / DESIGN_H;
      const cw = w + MARGIN.x * 2;
      const ch = h + MARGIN.top + MARGIN.bottom;
      canvas.style.left = `${-MARGIN.x}px`;
      canvas.style.top = `${-MARGIN.top}px`;
      canvas.style.width = `${cw}px`;
      canvas.style.height = `${ch}px`;

      return {
        width: cw,
        height: ch,
        unit,
        cursorLight: true,
        fgUnderLens: -1,
        step(dt, reduced) {
          const now = performance.now();
          const activeMerge = s.pressed || now < s.mergedUntil;
          const apartTarget = activeMerge ? 0 : 1;
          const hov = s.hovered && !btn.disabled ? 1 : 0;
          const down = s.pressed && !btn.disabled ? 1 : 0;

          if (reduced) {
            s.press.x = down; s.press.v = 0;
            s.hoverX.x = hov; s.hoverX.v = 0;
            s.hoverY.x = hov; s.hoverY.v = 0;
            s.glow.x = down; s.glow.v = 0;
            s.drop.x = apartTarget; s.drop.v = 0;
            return false;
          }
          const a = stepSpring(s.press, down, PRESS.omega, PRESS.zeta, dt);
          const b = stepSpring(s.hoverX, hov, HOVER_X.omega, HOVER_X.zeta, dt);
          const c = stepSpring(s.hoverY, hov, HOVER_Y.omega, HOVER_Y.zeta, dt);
          const d = down
            ? stepSpring(s.glow, 1, (2 * Math.PI) / 0.24, 0.8, dt)
            : stepSpring(s.glow, 0, (2 * Math.PI) / 0.42, 1, dt);
          const dropSpring = apartTarget === 1 ? DROPLET_OUT : DROPLET_IN;
          const e = stepSpring(s.drop, apartTarget, dropSpring.omega, dropSpring.zeta, dt);
          return a || b || c || d || e || now < s.mergedUntil;
        },
        draw(bg, _fg, _tokens, theme) {
          const t = saturate(s.drop.x); // 1 = apart, 0 = merged
          const dropR = h * 0.48;
          const gapPx = Math.max(7, h * 0.22);
          // Reserve the droplet slot neatly inside the right end of the button so bounds never overflow
          const pullPx = (dropR * 2 + gapPx) * t;
          const bodyW = Math.max(h, w - pullPx);
          const bodyCx = MARGIN.x + bodyW / 2;
          const cy = MARGIN.top + h / 2;
          const pc = saturate(s.press.x);
          const scP = 1 + 0.05 * s.press.x;
          const gw = (bodyW + Math.min(bodyW * 0.04, 4) * s.hoverX.x) * scP;
          const gh = (h + Math.min(h * 0.05, 3.5) * s.hoverY.x) * scP;

          // Droplet center slides from inside right end of body to floating right end of button
          const dropCx = MARGIN.x + lerp(w - h * 0.52, w - dropR, t);
          // Sync DOM arrow icon right onto the droplet center!
          if (dropGlyph) {
            const dxFromRight = (MARGIN.x + w - dropR) - dropCx;
            dropGlyph.style.width = `${(dropR * 2).toFixed(1)}px`;
            dropGlyph.style.height = `${(dropR * 2).toFixed(1)}px`;
            dropGlyph.style.transform = `translate3d(${(-dxFromRight).toFixed(1)}px, -50%, 0) scale(${(0.92 + 0.08 * t).toFixed(3)})`;
          }

          // Paint rich tinted glass body + droplet backdrop
          const grad = bg.createLinearGradient(bodyCx, cy - gh / 2, bodyCx, cy + gh / 2);
          if (variant === 'dark-hero') {
            if (theme === 'dark') {
              grad.addColorStop(0, '#449eff');
              grad.addColorStop(0.55, '#3291ff');
              grad.addColorStop(1, '#1d7aef');
            } else {
              grad.addColorStop(0, '#2a2e38');
              grad.addColorStop(0.6, '#1c1f26');
              grad.addColorStop(1, '#121419');
            }
          } else {
            grad.addColorStop(0, '#449eff');
            grad.addColorStop(0.55, '#3291ff');
            grad.addColorStop(1, '#1d7aef');
          }
          bg.fillStyle = grad;
          roundRect(bg, MARGIN.x - 4, cy - gh / 2 - 4, w + 8, gh + 8, gh / 2);
          bg.fill();

          // Gooey bridge softness peaks mid-transition (smooth(0,0.18,t) * (1 - smooth(0.75,1,t)))!
          const bridgeU = (h * 0.42 / unit) * smooth(0, 0.18, t) * (1 - smooth(0.78, 1, t));
          const dropOffX = (dropCx - bodyCx) / unit;
          const dropRU = (dropR * scP) / unit;

          const hx = (gw / 2) / unit;
          const hy = (gh / 2) / unit;
          const shine = saturate(s.glow.x);
          const spanU = Math.min(180, Math.max(36, 0.9 * Math.max(gw, gh))) / unit;
          const strength = theme === 'dark' ? 0.24 : 0.34;
          const light = shine > 0 ? [s.px / unit, s.py / unit, spanU, shine * strength] : [0, 0, 1, 0];

          return {
            x: bodyCx / unit,
            y: cy / unit,
            hx,
            hy,
            radius: hy - 0.5,
            bevel: 48,
            refract: lerp(10, 18, pc),
            mag: 0,
            disp: 0.08,
            blurCenter: 0.2,
            blurEdge: 1.5,
            frost: 0,
            rim: 0.74,
            caustic: 0.09,
            inner: 0.08,
            topRefl: 0.22,
            shadowOpacity: 0.14 * lerp(0.55, 1, pc),
            shadowSoftness: 32 * lerp(0.65, 1, pc),
            shadowOffset: 20 * lerp(0.55, 1, pc),
            stretchX: 1,
            stretchY: 1,
            shiftX: 0,
            light,
            drop: t > 0.005 ? [dropOffX, 0, dropRU, bridgeU] : [0, 0, 0, 0],
          };
        },
      };
    });

    btn.addEventListener('pointerenter', () => { s.hovered = true; handle.invalidate(); });
    btn.addEventListener('pointerleave', () => { s.hovered = false; handle.invalidate(); });
    btn.addEventListener('pointerdown', (e) => {
      if (btn.disabled || e.button !== 0) return;
      const r = btn.getBoundingClientRect();
      s.px = e.clientX - (r.left + r.width / 2);
      s.py = e.clientY - (r.top + r.height / 2);
      s.pressed = true;
      s.mergedUntil = performance.now() + 950;
      handle.invalidate();
    });
    const up = () => {
      if (!s.pressed) return;
      s.pressed = false;
      handle.invalidate();
    };
    window.addEventListener('pointerup', up, { passive: true });
    window.addEventListener('pointercancel', up, { passive: true });
    new ResizeObserver(() => handle.invalidate()).observe(btn);
    new MutationObserver(() => handle.invalidate()).observe(btn, { attributes: true, attributeFilter: ['disabled', 'hidden'] });
  }

  /* ═══════════════════════════════════════════════════════════════════════════
   * 3. WebGL2 GlassSelect — Authentic Stretching & Snapping Gooey Neck Popup!
   *    Ported from bilalgursen/liquid-glass/glass-popup.tsx + glass-select.tsx:
   *    - Top-layer popover="manual" portal (works cleanly over modal <dialog>s too)
   *    - Exact near/far swelling, narrowing liquid thread (`blobSoft`), trigger sag &
   *      snap recoil jolt, staggered one-by-one option arrival, and frame-for-frame
   *      reverse closing with seamless mid-close re-open.
   * ═══════════════════════════════════════════════════════════════════════════ */
  function enhanceGlassSelect(rt, select) {
    if (select.dataset.lgSelect) return;
    select.dataset.lgSelect = '1';

    const isOverlay = Boolean(select.closest('.player-picker'));
    const wrap = document.createElement('div');
    wrap.className = isOverlay ? 'lg-select-host lg-select-overlay' : 'lg-select-host';
    if (select.id) wrap.dataset.lgFor = select.id;
    select.parentNode.insertBefore(wrap, select);
    wrap.appendChild(select);
    select.classList.add('lg-select-native');
    trigger.tabIndex = -1;
    trigger.setAttribute('aria-hidden', 'true');

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'lg-select-trigger';
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    if (select.getAttribute('aria-label')) trigger.setAttribute('aria-label', select.getAttribute('aria-label'));
    if (select.getAttribute('aria-describedby')) trigger.setAttribute('aria-describedby', select.getAttribute('aria-describedby'));

    const labelSpan = document.createElement('span');
    labelSpan.className = 'lg-select-value';
    const chev = document.createElement('span');
    chev.className = 'lg-select-chev';
    chev.setAttribute('aria-hidden', 'true');
    chev.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>';
    trigger.append(labelSpan, chev);
    wrap.appendChild(trigger);

    // Top-layer floating portal holding the unified WebGL2 canvas, trigger ghost, and listbox
    const portal = document.createElement('div');
    portal.className = 'lg-select-portal';
    portal.setAttribute('popover', 'manual');
    portal.dataset.lgPortalFor = select.id || '';

    const canvas = document.createElement('canvas');
    canvas.className = 'lg-gl-canvas lg-popup-canvas';
    canvas.setAttribute('aria-hidden', 'true');

    const ghost = document.createElement('div');
    ghost.className = isOverlay ? 'lg-select-ghost lg-select-ghost-overlay' : 'lg-select-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    const ghostVal = document.createElement('span');
    ghostVal.className = 'lg-select-value';
    const ghostChev = document.createElement('span');
    ghostChev.className = 'lg-select-chev';
    ghostChev.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>';
    ghost.append(ghostVal, ghostChev);

    const listbox = document.createElement('div');
    listbox.className = 'lg-select-listbox';
    listbox.setAttribute('role', 'listbox');
    portal.append(canvas, ghost, listbox);
    document.body.appendChild(portal);

    const s = {
      open: { x: 0, v: 0 },
      bridge: { x: 0, v: 0 },
      recoil: { x: 0, v: 0 },
      goal: 0,
      isShown: false,
      pushed: false,
      snapped: false,
      joined: false,
      wasJoined: false,
      reveal: 0,
      out: 0,
      rec: [],
      recT: 0,
      rewind: null,
      activeIdx: -1,
      typeahead: '',
      typeTimer: 0,
      trigRect: null,
      listW: 180,
      listH: 120,
      gap: 12,
      dir: 1,
      byKey: false,
    };

    function syncVisibility() {
      wrap.hidden = select.hidden;
    }

    function syncLabel() {
      const opt = select.selectedOptions[0] || select.options[select.selectedIndex];
      const text = opt ? opt.textContent : '';
      labelSpan.textContent = text;
      ghostVal.textContent = text;
      trigger.disabled = select.disabled;
      syncVisibility();
    }

    function setHighlighted(idx) {
      const items = [...listbox.querySelectorAll('.lg-select-option')];
      if (!items.length) return;
      const clamped = Math.max(0, Math.min(items.length - 1, idx));
      s.activeIdx = clamped;
      items.forEach((el, i) => {
        el.dataset.highlighted = i === clamped ? 'true' : 'false';
      });
      items[clamped]?.scrollIntoView({ block: 'nearest' });
    }

    function moveHighlight(step) {
      const items = [...listbox.querySelectorAll('.lg-select-option')];
      if (!items.length) return;
      let idx = s.activeIdx < 0 ? Math.max(select.selectedIndex, 0) : s.activeIdx;
      for (let tries = 0; tries < items.length; tries++) {
        idx = (idx + step + items.length) % items.length;
        if (!items[idx].disabled) {
          setHighlighted(idx);
          return;
        }
      }
    }

    function pickOption(i) {
      const opt = select.options[i];
      if (!opt || opt.disabled) return;
      if (select.selectedIndex !== i) {
        select.selectedIndex = i;
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
      syncLabel();
      closeMenu(true);
    }

    function buildOptions() {
      listbox.innerHTML = '';
      const opts = [...select.options];
      opts.forEach((opt, i) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'lg-select-option';
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(i === select.selectedIndex));
        item.disabled = opt.disabled;
        if (opt.disabled) item.dataset.disabled = '';
        item.style.setProperty('--lg-i', String(i));
        item.textContent = opt.textContent;
        item.addEventListener('pointerenter', () => { if (!opt.disabled) setHighlighted(i); });
        item.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          pickOption(i);
        });
        listbox.appendChild(item);
      });
      setHighlighted(Math.max(select.selectedIndex, 0));
    }

    function applyItemStyles(itemCount) {
      const fade = Math.max(GOOEY.itemsFade, 0.01);
      const maxReveal = Math.max(itemCount, 1) * GOOEY.itemsGap + fade;
      portal.style.setProperty('--lg-items', Math.min(s.reveal, maxReveal).toFixed(3));
      portal.style.setProperty('--lg-out', s.out.toFixed(3));
      portal.style.setProperty('--lg-gap', String(GOOEY.itemsGap));
      portal.style.setProperty('--lg-fade', String(fade));
    }

    function finishClose() {
      if (!s.isShown) return;
      s.isShown = false;
      s.open.x = s.open.v = s.bridge.x = s.bridge.v = s.recoil.x = s.recoil.v = 0;
      s.pushed = s.snapped = s.joined = s.wasJoined = false;
      s.reveal = 0;
      s.out = 0;
      s.rec = [];
      s.recT = 0;
      s.rewind = null;
      portal.classList.remove('lg-portal-open');
      try { if (portal.matches(':popover-open')) portal.hidePopover(); } catch { /* noop */ }
      trigger.classList.remove('lg-select-open', 'lg-select-covered');
      trigger.setAttribute('aria-expanded', 'false');
      // Subtle 160ms greeting settle swell on the trigger once the glass lands back in
      if (!isOverlay && isMotionAllowed()) {
        trigger.classList.add('lg-select-settle');
        setTimeout(() => trigger.classList.remove('lg-select-settle'), Math.round(GOOEY.settle * 1000));
      }
    }

    const PAD_X = 30;
    const PAD_TOP = 26;
    const PAD_BOTTOM = 50;

    const handle = rt.addView(canvas, () => {
      if (!s.isShown || !s.trigRect) return { width: 2, height: 2, unit: 1, draw: () => EMPTY_LENS };
      const tr = s.trigRect;
      const w = Math.max(tr.width, s.listW);
      const totalH = tr.height + s.gap + s.listH;
      const cw = w + PAD_X * 2;
      const ch = totalH + PAD_TOP + PAD_BOTTOM;
      const unit = Math.max(tr.height, 26) / 120;

      // Align portal cleanly with trigger while clamping inside viewport
      const trigOffInPortal = Math.max(0, Math.min(w - tr.width, (tr.left + tr.width / 2) - (Math.max(8, Math.min(window.innerWidth - w - 8, tr.left)) + w / 2)));
      const left = Math.max(8, Math.min(window.innerWidth - w - 8, tr.left - trigOffInPortal));
      const trigLocalLeft = tr.left - left;
      const top = s.dir === 1 ? tr.top : tr.bottom - totalH;
      const trigLocalTop = s.dir === 1 ? 0 : s.listH + s.gap;
      const listLocalTop = s.dir === 1 ? tr.height + s.gap : 0;

      portal.style.left = `${left}px`;
      portal.style.top = `${top}px`;
      portal.style.width = `${w}px`;
      portal.style.height = `${totalH}px`;

      canvas.style.left = `${-PAD_X}px`;
      canvas.style.top = `${-PAD_TOP}px`;
      canvas.style.width = `${cw}px`;
      canvas.style.height = `${ch}px`;

      ghost.style.left = `${trigLocalLeft}px`;
      ghost.style.top = `${trigLocalTop}px`;
      ghost.style.width = `${tr.width}px`;
      ghost.style.height = `${tr.height}px`;
      ghost.style.fontSize = getComputedStyle(trigger).fontSize;
      ghost.style.padding = getComputedStyle(trigger).padding;

      listbox.style.left = '0px';
      listbox.style.top = `${listLocalTop}px`;
      listbox.style.width = `${s.listW}px`;
      listbox.style.maxHeight = `${s.listH}px`;

      return {
        width: cw,
        height: ch,
        unit,
        cursorLight: true,
        fgUnderLens: -1,
        step(dt, reduced) {
          const itemCount = listbox.children.length;
          const still = reduced || s.byKey || !isWebGLAllowed();
          if (still) {
            s.open.x = s.goal; s.open.v = 0;
            s.bridge.x = 0; s.bridge.v = 0;
            s.recoil.x = 0; s.recoil.v = 0;
            s.reveal = s.goal ? 99 : 0;
            s.out = s.goal;
            applyItemStyles(itemCount);
            if (!s.goal) finishClose();
            return false;
          }

          // Quick tempo (Emil Kowalski ~220ms open / ~170ms close, snappy for desktop editing!)
          const paceDt = dt * (s.goal ? GOOEY.quickOpen : GOOEY.quickClose);

          // Closing: skip settled tail immediately so snap-back starts on frame 1!
          if (!s.goal && s.rewind === null && s.rec.length > 1 && s.open.x > 0.004) {
            let i = s.rec.length - 1;
            while (i > 0 && s.rec[i].open >= 0.96 && s.rec[i].bridge <= 0.04) i--;
            s.rewind = s.rec[Math.min(i + 1, s.rec.length - 1)].t;
          }
          // Reopened mid-close: seamlessly resume forward from this exact frame
          if (s.goal && s.rewind !== null) {
            const at = s.rewind;
            s.rec = s.rec.filter((f) => f.t <= at);
            s.recT = at;
            s.rewind = null;
            s.open.v = s.bridge.v = s.recoil.v = 0;
            s.pushed = s.open.x > 0.02;
          }
          if (s.rewind !== null) {
            s.rewind -= paceDt * (GOOEY.closeSpeed / Math.max(GOOEY.openSpeed, 0.1));
            if (s.rewind <= 0) {
              finishClose();
              return false;
            }
            let j = s.rec.length - 2;
            while (j > 0 && s.rec[j].t > s.rewind) j--;
            const f0 = s.rec[j];
            const f1 = s.rec[j + 1];
            const u = saturate((s.rewind - f0.t) / Math.max(f1.t - f0.t, 1e-4));
            s.open.x = lerp(f0.open, f1.open, u);
            s.bridge.x = lerp(f0.bridge, f1.bridge, u);
            s.recoil.x = lerp(f0.rc, f1.rc, u);
            s.snapped = f0.snapped;
            s.wasJoined = s.joined;
            s.reveal = lerp(f0.reveal, f1.reveal, u);
            s.out = Math.max(0, s.out - paceDt / GOOEY.listOut);
            applyItemStyles(itemCount);
            return true;
          }

          const weight = Math.max(GOOEY.weight, 0.1);
          const kick = GOOEY.kick / weight;
          const m1 = stepSpring(
            s.open,
            s.goal,
            s.goal ? GOOEY.openSpeed : GOOEY.closeSpeed,
            s.goal ? GOOEY.openDamping : 0.7,
            paceDt,
          );
          const attached = s.goal ? s.open.x < GOOEY.detachAt : true;
          const bOmega = (attached || !s.goal) ? GOOEY.attachSpeed : s.snapped ? GOOEY.letGoSpeed : GOOEY.snapSpeed;
          const m2 = stepSpring(s.bridge, attached ? 1 : 0, bOmega, 1, paceDt);

          // Authentic snap jolts (panel pushing out, neck snapping, panel bumping back)
          if (s.goal && !s.pushed && s.open.x > 0.02) {
            s.pushed = true;
            s.recoil.v += kick * 0.5;
          }
          if (!s.goal) { s.pushed = false; s.snapped = false; }
          if (s.wasJoined && !s.joined && s.goal && !s.snapped) {
            s.snapped = true;
            s.recoil.v += kick;
          }
          if (!s.wasJoined && s.joined && !s.goal) s.recoil.v += kick * 0.5;
          s.wasJoined = s.joined;

          let m3 = stepSpring(s.recoil, 0, GOOEY.recoilSpeed / Math.sqrt(weight), Math.min(GOOEY.recoilDamping, 0.999), paceDt);
          if (m3 && Math.abs(s.recoil.x) < 0.006 && Math.abs(s.recoil.v) < 0.02) {
            s.recoil.x = 0; s.recoil.v = 0; m3 = false;
          }

          // Sequential option arrival right as the neck snaps
          if (s.goal) {
            s.out = 1;
            if (s.open.x > GOOEY.itemsAt) s.reveal = Math.min(s.reveal + paceDt, 99);
          } else {
            s.out = Math.max(0, s.out - paceDt / GOOEY.listOut);
            if (!s.out) s.reveal = 0;
          }
          const arriving = s.goal ? s.reveal < (itemCount * GOOEY.itemsGap + GOOEY.itemsFade) : s.out > 0;
          applyItemStyles(itemCount);

          if (!s.goal && s.open.x < 0.008 && s.bridge.x < 0.01) {
            finishClose();
            return false;
          }
          const moving = m1 || m2 || m3 || arriving;
          if (s.goal && moving && s.rec.length < 1200) {
            s.recT += paceDt;
            s.rec.push({ t: s.recT, open: s.open.x, bridge: s.bridge.x, rc: s.recoil.x, reveal: s.reveal, snapped: s.snapped });
          }
          return moving;
        },
        draw(bg, _fg, _tokens, theme) {
          const y = Math.max(-0.04, Math.min(1.08, s.open.x));
          const t = saturate(y);
          const b = Math.max(0, Math.min(1.1, s.bridge.x));
          const rc = Math.round(s.recoil.x * 128) / 128;

          const trigCx = PAD_X + trigLocalLeft + tr.width / 2;
          const trigBaseCy = PAD_TOP + trigLocalTop + tr.height / 2;
          const hold = b * smooth(0, 0.6, t);
          const bodyCy = trigBaseCy + s.dir * GOOEY.triggerSag * hold;
          const bodyHx = tr.width / 2 - 1.5 * hold + 3.2 * rc;
          const bodyHy = tr.height / 2 + hold - 2 * rc;

          // Sync trigger ghost text & chevron to ride sag + recoil squash!
          const swayY = bodyCy - trigBaseCy;
          const swaySx = 1 + (3.2 * rc - 1.5 * hold) / Math.max(tr.width / 2, 1);
          const swaySy = 1 + (hold - 2 * rc) / Math.max(tr.height / 2, 1);
          ghost.style.transform = `translate3d(0, ${swayY.toFixed(2)}px, 0) scale(${swaySx.toFixed(4)}, ${swaySy.toFixed(4)})`;

          // Exact glass-popup.tsx near/far swelling geometry
          const edge = s.dir < 0 ? (PAD_TOP + trigLocalTop) : (PAD_TOP + trigLocalTop + tr.height);
          const panelNear = s.dir < 0 ? (PAD_TOP + listLocalTop + s.listH) : (PAD_TOP + listLocalTop);
          const panelFar = s.dir < 0 ? (PAD_TOP + listLocalTop) : (PAD_TOP + listLocalTop + s.listH);
          const near = lerp(edge - s.dir * 6, panelNear - s.dir * GOOEY.neckPull * b, smooth(0, 0.3, t));
          const far = lerp(edge - s.dir, panelFar, y);
          const blobHx = Math.max(lerp(tr.width * 0.3, s.listW / 2, y) * (1 - 0.012 * rc), 1);
          const blobHy = Math.max(Math.abs(far - near) / 2, 0.5);
          const blobCx = lerp(trigCx, PAD_X + s.listW / 2, t);
          const blobCy = (near + far) / 2;

          // Narrowing neck softness (`small` adapts cleanly for compact narrow triggers!)
          const small = 1 - smooth(2, 2.4, tr.width / Math.max(tr.height, 1));
          const neckK = Math.max(
            lerp(GOOEY.neckSoftness, GOOEY.smallNeckSoftness, small) * b * smooth(0, 90, s.dir * (far - edge)),
            0.05,
          );
          const gapNow = Math.max(s.dir * (near - (bodyCy + s.dir * bodyHy)), 0);
          s.joined = neckK > 2 * gapNow;

          const neckW = Math.max(
            tr.width * lerp(0.2, 0.6, saturate(b)),
            small * tr.height * lerp(GOOEY.smallNeck, GOOEY.smallNeckWide, saturate(b)),
          );
          const panelRad = Math.min(lerp(20, 34, saturate(b)), blobHx, blobHy);

          // Rich Card frosted fill behind unified WebGL2 SDF (dark < 0.25 luminance for AA contrast!)
          const grad = bg.createLinearGradient(PAD_X, PAD_TOP, PAD_X, PAD_TOP + totalH);
          if (theme === 'dark') {
            grad.addColorStop(0, 'rgba(36, 39, 48, 0.94)');
            grad.addColorStop(1, 'rgba(26, 28, 35, 0.96)');
          } else {
            grad.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
            grad.addColorStop(1, 'rgba(244, 246, 250, 0.96)');
          }
          bg.fillStyle = grad;
          roundRect(bg, PAD_X - 10, PAD_TOP - 10, w + 20, totalH + 20, 24);
          bg.fill();

          return {
            x: trigCx / unit,
            y: bodyCy / unit,
            hx: Math.max(bodyHx, 4) / unit,
            hy: Math.max(bodyHy, 4) / unit,
            radius: (Math.max(bodyHy, 4) / unit) - 0.5,
            bevel: 46,
            refract: lerp(18, 9, t),
            mag: 0,
            disp: lerp(0.11, 0.04, t),
            blurCenter: 0.3,
            blurEdge: 1.9,
            frost: lerp(0.06, 0.14, t),
            rim: lerp(0.68, 0.48, t),
            caustic: 0.08 * (1 - 0.5 * t),
            inner: 0.07,
            topRefl: 0.2,
            shadowOpacity: theme === 'dark' ? 0.28 : 0.13,
            shadowSoftness: 38,
            shadowOffset: 22,
            stretchX: 1,
            stretchY: 1,
            shiftX: 0,
            blob: y > 0.005 ? [
              (blobCx - trigCx) / unit,
              (blobCy - bodyCy) / unit,
              blobHx / unit,
              blobHy / unit,
            ] : [0, 0, 0, 0],
            blobShape: [panelRad / unit, neckK / unit],
            blobNeck: [0, neckW / unit, GOOEY.smallEdgeFade * small, GOOEY.smallEdgeReach],
          };
        },
      };
    });

    function openMenu(byKey = false) {
      if (select.disabled || !select.options.length) return;
      // Close any other open GlassSelect first
      document.dispatchEvent(new CustomEvent('lg-select-close-others', { detail: select }));
      buildOptions();
      const anchorEl = isOverlay ? (select.closest('.player-picker') || wrap) : trigger;
      s.trigRect = anchorEl.getBoundingClientRect();
      if (s.trigRect.width < 4 || s.trigRect.height < 4) return;
      // Measure widest option cleanly so long labels never clip
      let maxChars = 0;
      for (const opt of select.options) maxChars = Math.max(maxChars, (opt.textContent || '').length);
      const estW = Math.min(300, Math.max(s.trigRect.width, Math.min(260, maxChars * 13 + 48), 140));
      const optCount = Math.max(select.options.length, 1);
      s.listW = estW;
      s.listH = Math.min(276, optCount * 36 + 12);
      s.dir = (window.innerHeight - s.trigRect.bottom) < (s.listH + 28) ? -1 : 1;
      s.byKey = byKey;
      s.goal = 1;
      if (!s.isShown) {
        s.isShown = true;
        s.rec = [];
        s.recT = 0;
        s.rewind = null;
        s.pushed = false;
        s.snapped = false;
        s.joined = false;
        s.wasJoined = false;
        s.reveal = 0;
        s.out = 0;
        try { if (!portal.matches(':popover-open')) portal.showPopover(); } catch { /* noop */ }
      }
      portal.classList.add('lg-portal-open');
      portal.dataset.lgWebglState = isWebGLAllowed() ? 'on' : 'off';
      trigger.setAttribute('aria-expanded', 'true');
      trigger.classList.add('lg-select-open');
      if (!isOverlay && isWebGLAllowed()) trigger.classList.add('lg-select-covered');
      // Position listbox immediately for fallback / reduced motion
      if (!isWebGLAllowed() || mqReducedMotion.matches || byKey) {
        const w = Math.max(s.trigRect.width, s.listW);
        const totalH = s.trigRect.height + s.gap + s.listH;
        const left = Math.max(8, Math.min(window.innerWidth - w - 8, s.trigRect.left));
        const top = s.dir === 1 ? s.trigRect.top : s.trigRect.bottom - totalH;
        portal.style.left = `${left}px`;
        portal.style.top = `${top}px`;
        portal.style.width = `${w}px`;
        portal.style.height = `${totalH}px`;
        listbox.style.left = '0px';
        listbox.style.top = `${s.dir === 1 ? s.trigRect.height + s.gap : 0}px`;
        listbox.style.width = `${s.listW}px`;
        listbox.style.maxHeight = `${s.listH}px`;
        s.reveal = 99;
        s.out = 1;
        applyItemStyles(listbox.children.length);
      }
      handle.invalidate();
    }

    function closeMenu(returnFocus = false, byKey = false) {
      if (!s.isShown) return;
      s.goal = 0;
      s.byKey = byKey;
      trigger.setAttribute('aria-expanded', 'false');
      if (!isWebGLAllowed() || mqReducedMotion.matches || byKey) {
        finishClose();
      } else {
        handle.invalidate();
      }
      if (returnFocus) select.focus();
    }

    // Intercept mousedown on the transparent overlay <select> so:
    // 1. Native OS dropdown never opens in WebGL2 mode, our GlassSelect opens instead
    // 2. elementFromPoint() & automated clickVisible(select) hit <select> directly!
    select.addEventListener('mousedown', (e) => {
      if (!isWebGLAllowed() || e.button !== 0 || select.disabled) return;
      e.preventDefault();
      e.stopPropagation();
      select.focus();
      if (s.goal === 1) closeMenu(false, false);
      else openMenu(false);
    });
    select.addEventListener('click', (e) => {
      if (!isWebGLAllowed()) return;
      e.preventDefault();
      e.stopPropagation();
    });
    ghost.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true, false);
    });

    select.addEventListener('keydown', (e) => {
      if (!isWebGLAllowed()) return;
      if (s.goal === 0) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openMenu(true);
        }
        return;
      }
      if (e.key === 'ArrowDown') { e.preventDefault(); moveHighlight(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); moveHighlight(-1); }
      else if (e.key === 'Home') { e.preventDefault(); setHighlighted(0); }
      else if (e.key === 'End') { e.preventDefault(); setHighlighted(listbox.children.length - 1); }
      else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (s.activeIdx >= 0) pickOption(s.activeIdx);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeMenu(true, true);
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        s.typeahead += e.key.toLowerCase();
        clearTimeout(s.typeTimer);
        s.typeTimer = setTimeout(() => { s.typeahead = ''; }, 500);
        const match = [...select.options].findIndex((o) => !o.disabled && (o.textContent || '').trim().toLowerCase().startsWith(s.typeahead));
        if (match >= 0) setHighlighted(match);
      }
    });

    document.addEventListener('lg-select-close-others', (e) => {
      if (e.detail !== select && s.isShown) closeMenu(false, false);
    });
    document.addEventListener('pointerdown', (e) => {
      if (s.goal === 1 && !portal.contains(e.target) && !wrap.contains(e.target)) {
        closeMenu(false, false);
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && s.goal === 1) {
        e.preventDefault();
        e.stopPropagation();
        closeMenu(true, true);
      }
    }, true);
    window.addEventListener('resize', () => { if (s.isShown) closeMenu(false, true); }, { passive: true });
    window.addEventListener('scroll', (e) => {
      if (s.isShown && !portal.contains(e.target)) closeMenu(false, true);
    }, { passive: true, capture: true });

    select.addEventListener('change', syncLabel);
    new MutationObserver(syncLabel).observe(select, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'hidden', 'aria-label'],
    });
    const valDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    if (valDesc?.set && valDesc?.get) {
      Object.defineProperty(select, 'value', {
        configurable: true,
        get() { return valDesc.get.call(this); },
        set(v) { valDesc.set.call(this, v); syncLabel(); },
      });
    }
    const idxDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
    if (idxDesc?.set && idxDesc?.get) {
      Object.defineProperty(select, 'selectedIndex', {
        configurable: true,
        get() { return idxDesc.get.call(this); },
        set(v) { idxDesc.set.call(this, v); syncLabel(); },
      });
    }
    const hiddenDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'hidden');
    if (hiddenDesc?.set && hiddenDesc?.get) {
      Object.defineProperty(select, 'hidden', {
        configurable: true,
        get() { return hiddenDesc.get.call(this); },
        set(v) { hiddenDesc.set.call(this, v); syncVisibility(); },
      });
    }
    syncLabel();
  }

  /* ═══════════════════════════════════════════════════════════════════════════
   * 4. WebGL2 GlassButtonGroup — Single Shared Liquid Glass Body!
   * ═══════════════════════════════════════════════════════════════════════════ */
  function enhanceButtonGroup(rt, group, shape = 'pill') {
    if (group.dataset.lgGroup && group.querySelector(':scope > .lg-group-canvas')) return;
    group.dataset.lgGroup = shape;

    const MARGIN = { x: 16, top: 12, bottom: 22 };
    const canvas = document.createElement('canvas');
    canvas.className = 'lg-gl-canvas lg-group-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    group.prepend(canvas);

    const s = {
      hoverX: { x: 0, v: 0 },
      hoverY: { x: 0, v: 0 },
      press: { x: 0, v: 0 },
      glow: { x: 0, v: 0 },
      hovered: false,
      pressed: false,
      px: 0,
      py: 0,
    };

    const handle = rt.addView(canvas, () => {
      const rect = group.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 16) return { width: 2, height: 2, unit: 1, draw: () => EMPTY_LENS };
      const w = rect.width;
      const h = rect.height;
      const unit = Math.max(h, 28) / 120;
      const cw = w + MARGIN.x * 2;
      const ch = h + MARGIN.top + MARGIN.bottom;
      canvas.style.left = `${-MARGIN.x}px`;
      canvas.style.top = `${-MARGIN.top}px`;
      canvas.style.width = `${cw}px`;
      canvas.style.height = `${ch}px`;

      return {
        width: cw,
        height: ch,
        unit,
        cursorLight: true,
        fgUnderLens: -1,
        step(dt, reduced) {
          const hov = s.hovered ? 1 : 0;
          const down = s.pressed ? 1 : 0;
          if (reduced) {
            s.hoverX.x = hov; s.hoverX.v = 0;
            s.hoverY.x = hov; s.hoverY.v = 0;
            s.press.x = down; s.press.v = 0;
            s.glow.x = down; s.glow.v = 0;
            return false;
          }
          const a = stepSpring(s.hoverX, hov, HOVER_X.omega, HOVER_X.zeta, dt);
          const b = stepSpring(s.hoverY, hov, HOVER_Y.omega, HOVER_Y.zeta, dt);
          const c = stepSpring(s.press, down, PRESS.omega, PRESS.zeta, dt);
          const d = down
            ? stepSpring(s.glow, 1, (2 * Math.PI) / 0.24, 0.8, dt)
            : stepSpring(s.glow, 0, (2 * Math.PI) / 0.42, 1, dt);
          return a || b || c || d;
        },
        draw(bg, _fg, _tokens, theme) {
          const cx = MARGIN.x + w / 2;
          const cy = MARGIN.top + h / 2;
          const gw = w + Math.min(w * 0.025, 5) * s.hoverX.x + 2 * s.press.x;
          const gh = h + Math.min(h * 0.06, 3.5) * s.hoverY.x + 1.5 * s.press.x;
          const rad = shape === 'pill' ? gh / 2 : 16;

          const grad = bg.createLinearGradient(cx, cy - gh / 2, cx, cy + gh / 2);
          if (theme === 'dark') {
            grad.addColorStop(0, 'rgba(54, 58, 68, 0.88)');
            grad.addColorStop(1, 'rgba(38, 41, 49, 0.92)');
          } else {
            grad.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
            grad.addColorStop(1, 'rgba(243, 245, 249, 0.94)');
          }
          roundRect(bg, cx - gw / 2, cy - gh / 2, gw, gh, rad);
          bg.fillStyle = grad;
          bg.fill();

          const shine = saturate(s.glow.x);
          const spanU = Math.min(180, Math.max(40, 0.65 * w)) / unit;
          const light = shine > 0 ? [s.px / unit, s.py / unit, spanU, shine * (theme === 'dark' ? 0.2 : 0.3)] : [0, 0, 1, 0];

          return {
            x: cx / unit,
            y: cy / unit,
            hx: (gw / 2) / unit,
            hy: (gh / 2) / unit,
            radius: Math.min(rad / unit, (gh / 2) / unit - 0.5),
            bevel: 42,
            refract: 9,
            mag: 0,
            disp: 0.06,
            blurCenter: 0.25,
            blurEdge: 1.5,
            frost: 0.14,
            rim: 0.58,
            caustic: 0.06,
            inner: 0.06,
            topRefl: 0.18,
            shadowOpacity: 0.09,
            shadowSoftness: 24,
            shadowOffset: 12,
            stretchX: 1,
            stretchY: 1,
            shiftX: 0,
            light,
          };
        },
      };
    });

    group.addEventListener('pointerenter', () => { s.hovered = true; handle.invalidate(); });
    group.addEventListener('pointerleave', () => { s.hovered = false; handle.invalidate(); });
    group.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const r = group.getBoundingClientRect();
      s.px = e.clientX - (r.left + r.width / 2);
      s.py = e.clientY - (r.top + r.height / 2);
      s.pressed = true;
      handle.invalidate();
    });
    const up = () => {
      if (!s.pressed) return;
      s.pressed = false;
      handle.invalidate();
    };
    window.addEventListener('pointerup', up, { passive: true });
    window.addEventListener('pointercancel', up, { passive: true });
    new ResizeObserver(() => handle.invalidate()).observe(group);
  }

  /* ═══════════════════════════════════════════════════════════════════════════
   * 5. WebGL2 Switch (Drag + Flick), Tabs, Slider, Checkbox, GlassButton
   * ═══════════════════════════════════════════════════════════════════════════ */
  function enhanceSwitch(rt, label) {
    if (label.dataset.lgBound) return;
    const input = label.querySelector(':scope > input[type="checkbox"][role="switch"]');
    const track = label.querySelector(':scope > input + span');
    if (!input || !track) return;
    label.dataset.lgBound = 'switch';

    const TRACK = { w: 137, h: 60 };
    const KNOB = { w: 81, h: 51 };
    const PAD = (TRACK.h - KNOB.h) / 2;
    const MARGIN = { x: 26, top: 22, bottom: 48 };
    const trackH = 22;
    const unit = trackH / TRACK.h;
    const w = TRACK.w * unit;
    const h = TRACK.h * unit;
    const travel = TRACK.w - KNOB.w - PAD * 2;
    const cw = (TRACK.w + MARGIN.x * 2) * unit;
    const ch = (TRACK.h + MARGIN.top + MARGIN.bottom) * unit;
    const FLICK = { speed: 0.11, window: 80 };

    const canvas = document.createElement('canvas');
    canvas.className = 'lg-gl-canvas lg-switch-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.left = `${-MARGIN.x * unit}px`;
    canvas.style.top = `${-MARGIN.top * unit}px`;
    canvas.style.width = `${cw}px`;
    canvas.style.height = `${ch}px`;
    track.appendChild(canvas);

    const s = { pos: { x: input.checked ? 1 : 0, v: 0 }, press: { x: 0, v: 0 }, pressed: false, dragPos: null };
    let drag = null;
    let suppressClick = false;

    const handle = rt.addView(canvas, () => ({
      width: cw,
      height: ch,
      unit,
      cursorLight: true,
      step(dt, reduced) {
        const target = s.dragPos ?? (input.checked ? 1 : 0);
        if (reduced) {
          s.pos.x = target; s.pos.v = 0;
          s.press.x = s.pressed ? 1 : 0; s.press.v = 0;
          return false;
        }
        const travelling = s.dragPos === null && Math.abs(s.pos.x - target) > 0.08;
        const a = s.dragPos !== null ? stepSpring(s.pos, target, 40, 1, dt) : stepSpring(s.pos, target, 15, 0.7, dt);
        const b = stepSpring(s.press, s.pressed || travelling ? 1 : 0, PRESS.omega, PRESS.zeta, dt);
        return a || b;
      },
      draw(bg, _fg, tokens) {
        drawTrack(bg, {
          x: MARGIN.x * unit,
          y: (MARGIN.top + TRACK.h / 2) * unit,
          length: w,
          height: h,
          fillEnd: (MARGIN.x + TRACK.w) * unit,
          track: tokens.track,
          accent: tokens.accent,
          fillOpacity: saturate(s.pos.x),
        });
        const lensScale = 1.55;
        const k = (KNOB.h * lensScale) / 120;
        const o = { ...scaleOptics(SLIDER_OPTICS, k), refraction: 26, cornerRadius: 999 };
        const lens = pressedLens(s.press.x, KNOB, { w: KNOB.w * lensScale, h: KNOB.h * lensScale }, 1, o);
        return {
          ...lens,
          x: MARGIN.x + PAD + KNOB.w / 2 + s.pos.x * travel,
          y: MARGIN.top + TRACK.h / 2,
          stretchX: 1,
          stretchY: 1,
          shiftX: 0,
          frostCenter: '#ffffff',
          frostEdge: '#e9ebef',
        };
      },
    }));

    input.addEventListener('change', () => handle.invalidate());
    input.addEventListener('click', (e) => { if (suppressClick) { suppressClick = false; e.preventDefault(); } });

    label.addEventListener('pointerdown', (e) => {
      if (input.disabled || e.button !== 0 || drag) return;
      s.pressed = true;
      drag = { id: e.pointerId, startX: e.clientX, startPos: input.checked ? 1 : 0, moved: false, trail: [{ x: e.clientX, t: e.timeStamp }] };
      handle.invalidate();
    });
    window.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag.trail.push({ x: e.clientX, t: e.timeStamp });
      while (drag.trail.length > 2 && e.timeStamp - drag.trail[0].t > FLICK.window) drag.trail.shift();
      const dx = e.clientX - drag.startX;
      if (!drag.moved && Math.abs(dx) < 4) return;
      drag.moved = true;
      s.dragPos = saturate(drag.startPos + dx / (travel * unit));
      handle.invalidate();
    }, { passive: true });
    const endDrag = (e) => {
      if (!drag || (e.pointerId !== undefined && e.pointerId !== drag.id)) return;
      const d = drag;
      drag = null;
      s.pressed = false;
      if (d.moved && e.type !== 'pointercancel') {
        const first = d.trail[0];
        const span = e.timeStamp - first.t;
        const speed = span > 0 && span <= FLICK.window * 2 ? (e.clientX - first.x) / span : 0;
        const next = Math.abs(speed) >= FLICK.speed ? speed > 0 : (s.dragPos ?? 0) > 0.5;
        s.dragPos = null;
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 60);
        if (input.checked !== next) {
          input.checked = next;
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } else {
        s.dragPos = null;
      }
      handle.invalidate();
    };
    window.addEventListener('pointerup', endDrag, { passive: true });
    window.addEventListener('pointercancel', endDrag, { passive: true });

    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked');
    if (desc?.set && desc?.get) {
      Object.defineProperty(input, 'checked', {
        configurable: true,
        get() { return desc.get.call(this); },
        set(val) { desc.set.call(this, val); handle.invalidate(); },
      });
    }
  }

  function enhanceTabs(rt, container, mode = 'tablist') {
    if (container.dataset.lgBound) return;
    const getItems = () => {
      if (mode === 'views') return [...container.querySelectorAll(':scope > button')];
      if (mode === 'radios') return [...container.querySelectorAll(':scope > label')];
      return [...container.querySelectorAll(':scope > [role="tab"]')];
    };
    if (getItems().length < 2) return;
    container.dataset.lgBound = 'tabs';

    const MARGIN = { x: 18, top: 14, bottom: 26 };
    const OPTION_U = 80;
    const canvas = document.createElement('canvas');
    canvas.className = 'lg-gl-canvas lg-tabs-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    container.prepend(canvas);

    const s = { x: { x: 0, v: 0 }, w: { x: 60, v: 0 }, press: { x: 0, v: 0 }, inited: false, pressed: false };
    const isSelected = (el) => {
      if (mode === 'views') return el.getAttribute('aria-pressed') === 'true';
      if (mode === 'radios') return Boolean(el.querySelector('input[type="radio"]:checked'));
      return el.getAttribute('aria-selected') === 'true';
    };

    function measure() {
      const rect = container.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return null;
      const list = getItems();
      const active = list.find(isSelected) || list[0];
      if (!active) return null;
      const ar = active.getBoundingClientRect();
      if (ar.width < 4 || ar.height < 4) return null;
      const unit = Math.max(ar.height, 20) / OPTION_U;
      const items = list.map((b) => {
        const br = b.getBoundingClientRect();
        return { el: b, x: br.left - rect.left, y: br.top - rect.top, w: br.width, h: br.height, text: mode === 'tablist' ? b.textContent.trim() : '', selected: b === active };
      });
      return {
        barW: rect.width, barH: rect.height, unit,
        cw: rect.width + MARGIN.x * 2, ch: rect.height + MARGIN.top + MARGIN.bottom,
        targetX: (MARGIN.x + (ar.left - rect.left) + ar.width / 2) / unit,
        targetW: ar.width / unit,
        cy: (MARGIN.top + (ar.top - rect.top) + ar.height / 2) / unit,
        optH: ar.height / unit,
        items,
      };
    }

    let lastGeo = null;
    const OPTICS_SCALE = (OPTION_U * 1.35) / 120;
    const opts = { ...scaleOptics(SLIDER_OPTICS, OPTICS_SCALE), magnification: 0.14, refraction: 32 * OPTICS_SCALE, cornerRadius: 999 };

    const handle = rt.addView(canvas, () => {
      const geo = measure();
      if (!geo) return { width: 2, height: 2, unit: 1, draw: () => EMPTY_LENS };
      lastGeo = geo;
      canvas.style.left = `${-MARGIN.x}px`;
      canvas.style.top = `${-MARGIN.top}px`;
      canvas.style.width = `${geo.cw}px`;
      canvas.style.height = `${geo.ch}px`;
      if (!s.inited) { s.x.x = geo.targetX; s.x.v = 0; s.w.x = geo.targetW; s.w.v = 0; s.inited = true; }
      return {
        width: geo.cw, height: geo.ch, unit: geo.unit, cursorLight: true, fgUnderLens: mode === 'tablist' ? 1 : 0,
        step(dt, reduced) {
          if (!lastGeo) return false;
          if (reduced) {
            s.x.x = lastGeo.targetX; s.x.v = 0; s.w.x = lastGeo.targetW; s.w.v = 0; s.press.x = 0; s.press.v = 0;
            container.removeAttribute('data-lg-traveling');
            return false;
          }
          const ax = stepSpring(s.x, lastGeo.targetX, SLIDE.omega, SLIDE.zeta, dt);
          const aw = stepSpring(s.w, lastGeo.targetW, SLIDE.omega, SLIDE.zeta, dt);
          const travelling = Math.abs(s.x.x - lastGeo.targetX) > 3.5 || Math.abs(s.x.v) > 22;
          const ap = stepSpring(s.press, s.pressed || travelling ? 1 : 0, PRESS.omega, PRESS.zeta, dt);
          if (mode === 'tablist') {
            if (s.press.x > 0.08) container.setAttribute('data-lg-traveling', '');
            else container.removeAttribute('data-lg-traveling');
          }
          return ax || aw || ap;
        },
        draw(bg, fg, tokens, theme) {
          const g = lastGeo;
          roundRect(bg, MARGIN.x, MARGIN.top, g.barW, g.barH, g.barH / 2);
          bg.fillStyle = tokens.well;
          bg.fill();
          if (mode === 'tablist' && s.press.x > 0.08) {
            const sampleStyle = getComputedStyle(g.items[0].el);
            const font = `${sampleStyle.fontWeight || 600} ${sampleStyle.fontSize || '12px'} ${sampleStyle.fontFamily}`;
            for (const ctx of [bg, fg]) {
              ctx.font = font; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
              for (const item of g.items) {
                if (!item.text) continue;
                ctx.fillStyle = item.selected ? tokens.text : tokens.textMuted;
                ctx.fillText(item.text, MARGIN.x + item.x + item.w / 2, MARGIN.top + item.y + item.h / 2 + 0.5);
              }
            }
          }
          const rest = { w: Math.max(s.w.x, 18), h: g.optH };
          const held = { w: rest.w * 1.12, h: rest.h * 1.35 };
          const lens = pressedLens(s.press.x, rest, held, 1, opts);
          const restShadow = (theme === 'dark' ? 0.14 : 0.065) * lens.frost;
          return {
            ...lens,
            shadowOpacity: Math.max(lens.shadowOpacity, restShadow),
            shadowSoftness: lerp(lens.shadowSoftness, 10, lens.frost),
            shadowOffset: lerp(lens.shadowOffset, 3.5, lens.frost),
            x: s.x.x, y: g.cy, stretchX: 1, stretchY: 1, shiftX: 0,
            frostCenter: theme === 'dark' ? '#525660' : '#ffffff',
            frostEdge: theme === 'dark' ? '#43464f' : '#f4f5f8',
          };
        },
      };
    });

    new MutationObserver(() => handle.invalidate()).observe(container, { subtree: true, attributes: true, attributeFilter: ['aria-selected', 'aria-pressed', 'hidden'] });
    if (mode === 'radios') container.addEventListener('change', () => handle.invalidate());
    new ResizeObserver(() => { s.inited = false; handle.invalidate(); }).observe(container);
    container.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; s.pressed = true; handle.invalidate(); });
    const up = () => { if (!s.pressed) return; s.pressed = false; handle.invalidate(); };
    window.addEventListener('pointerup', up, { passive: true });
    window.addEventListener('pointercancel', up, { passive: true });
  }

  function enhanceSlider(rt, input) {
    if (input.dataset.lgBound) return;
    input.dataset.lgBound = 'slider';

    const wrap = document.createElement('span');
    wrap.className = 'lg-slider-wrap';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);

    const TRACK_U = 22;
    const LENS = { w: 215, h: 112 };
    const REST = { w: 126, h: 66 };
    const PRESS_LEAD = 18;
    const MARGIN = { x: 26, top: 24, bottom: 44 };
    const trackPx = 6;
    const unit = trackPx / TRACK_U;

    const canvas = document.createElement('canvas');
    canvas.className = 'lg-gl-canvas lg-slider-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    wrap.appendChild(canvas);

    const readFrac = () => {
      const min = parseFloat(input.min || '0');
      const max = parseFloat(input.max || '100');
      const val = parseFloat(input.value || String(min));
      return max > min ? saturate((val - min) / (max - min)) : 0;
    };

    const s = { value: { x: readFrac(), v: 0 }, press: { x: 0, v: 0 }, stretch: 0, pressed: false };

    const handle = rt.addView(canvas, () => {
      const areaW = Math.max(input.getBoundingClientRect().width, 60);
      const length = areaW / unit;
      const cw = areaW + MARGIN.x * 2 * unit;
      const ch = (MARGIN.top + MARGIN.bottom) * unit;
      canvas.style.left = `${-MARGIN.x * unit}px`;
      canvas.style.top = `calc(50% - ${MARGIN.top * unit}px)`;
      canvas.style.width = `${cw}px`;
      canvas.style.height = `${ch}px`;
      return {
        width: cw, height: ch, unit, cursorLight: true,
        step(dt, reduced) {
          const frac = readFrac();
          if (reduced) { s.value.x = frac; s.value.v = 0; s.press.x = s.pressed ? 1 : 0; s.press.v = 0; s.stretch = 0; return false; }
          const moving = stepSpring(s.value, frac, 30, 1, dt);
          const speed = s.value.v * length;
          const stretch = Math.max(-0.04, Math.min(0.04, speed * 3e-5 * 3));
          s.stretch += (stretch - s.stretch) * Math.min(1, dt * 18);
          const pressing = stepSpring(s.press, s.pressed ? 1 : 0, PRESS.omega, PRESS.zeta, dt);
          return moving || pressing || Math.abs(s.stretch) > 1e-4;
        },
        draw(bg, _fg, tokens) {
          const lens = pressedLens(s.press.x, REST, LENS, 1, SLIDER_OPTICS);
          const pc = saturate(s.press.x);
          const inset = lens.hx * (1 - 0.44 * pc);
          const cx = Math.min(length - inset, Math.max(inset, s.value.x * length - PRESS_LEAD * pc));
          drawTrack(bg, { x: MARGIN.x * unit, y: MARGIN.top * unit, length: areaW, height: trackPx, fillEnd: (MARGIN.x + cx) * unit, track: tokens.track, accent: tokens.accent, fillOpacity: 1 });
          const st = Math.abs(s.stretch);
          return { ...lens, x: MARGIN.x + cx, y: MARGIN.top, stretchX: 1 + st, stretchY: 1 - st * 0.5, shiftX: s.stretch * 60, frostCenter: '#ffffff', frostEdge: '#e9ebef' };
        },
      };
    });

    input.addEventListener('input', () => handle.invalidate());
    input.addEventListener('change', () => handle.invalidate());
    input.addEventListener('pointerdown', (e) => { if (input.disabled || e.button !== 0) return; s.pressed = true; handle.invalidate(); });
    const up = () => { if (!s.pressed) return; s.pressed = false; handle.invalidate(); };
    window.addEventListener('pointerup', up, { passive: true });
    window.addEventListener('pointercancel', up, { passive: true });
    new ResizeObserver(() => handle.invalidate()).observe(wrap);
  }

  function enhanceCheckbox(rt, input) {
    if (input.dataset.lgBound) return;
    input.dataset.lgBound = 'checkbox';

    const wrap = document.createElement('span');
    wrap.className = 'lg-check-wrap';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);

    const BOX = 100;
    const boxPx = 19;
    const unit = boxPx / BOX;
    const MARGIN = { x: 40, top: 40, bottom: 110 };
    const CAP = 1.2;
    const SWELL = 1.18;
    const REST_BEND = 0.55;
    const radius = 30;
    const cw = (BOX + MARGIN.x * 2) * unit;
    const ch = (BOX + MARGIN.top + MARGIN.bottom) * unit;

    const canvas = document.createElement('canvas');
    canvas.className = 'lg-gl-canvas lg-check-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.left = `${-MARGIN.x * unit}px`;
    canvas.style.top = `${-MARGIN.top * unit}px`;
    canvas.style.width = `${cw}px`;
    canvas.style.height = `${ch}px`;
    wrap.appendChild(canvas);

    const s = { fill: { x: input.checked ? 1 : 0, v: 0 }, press: { x: 0, v: 0 }, pressed: false };

    const handle = rt.addView(canvas, () => ({
      width: cw, height: ch, unit, cursorLight: true,
      step(dt, reduced) {
        const on = input.checked;
        if (reduced) { s.fill.x = on ? 1 : 0; s.fill.v = 0; s.press.x = s.pressed ? 1 : 0; s.press.v = 0; return false; }
        const a = stepSpring(s.fill, on ? 1 : 0, 18, 1, dt);
        const b = stepSpring(s.press, s.pressed ? 1 : 0, PRESS.omega, PRESS.zeta, dt);
        return a || b;
      },
      draw(bg, _fg, tokens) {
        const x = MARGIN.x * unit;
        const y = MARGIN.top * unit;
        const r = (radius / BOX) * boxPx;
        roundRect(bg, x, y, boxPx, boxPx, r);
        bg.fillStyle = tokens.well;
        bg.fill();
        const p = saturate(s.fill.x);
        if (p > 0.005) {
          bg.save();
          bg.globalAlpha = p;
          roundRect(bg, x, y, boxPx, boxPx, r);
          bg.fillStyle = tokens.accent;
          bg.fill();
          if (p > 0.02) {
            const cx = x + boxPx / 2;
            const cy = y + boxPx / 2;
            const pts = [[-0.27, 0.02], [-0.08, 0.2], [0.29, -0.2]].map(([px, py]) => [cx + px * boxPx, cy + py * boxPx]);
            const l1 = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
            const l2 = Math.hypot(pts[2][0] - pts[1][0], pts[2][1] - pts[1][1]);
            bg.strokeStyle = '#ffffff'; bg.lineWidth = boxPx * 0.14; bg.lineCap = 'round'; bg.lineJoin = 'round';
            bg.setLineDash([l1 + l2, l1 + l2]); bg.lineDashOffset = (l1 + l2) * (1 - p);
            bg.beginPath(); bg.moveTo(pts[0][0], pts[0][1]); bg.lineTo(pts[1][0], pts[1][1]); bg.lineTo(pts[2][0], pts[2][1]); bg.stroke();
          }
          bg.restore();
        }
        const scaled = scaleOptics(SLIDER_OPTICS, (BOX * CAP * SWELL) / 120);
        const o = { ...scaled, restRefraction: scaled.refraction * REST_BEND, cornerRadius: radius * CAP * SWELL };
        const lens = pressedLens(s.press.x, { w: BOX * CAP, h: BOX * CAP }, { w: BOX * CAP * SWELL, h: BOX * CAP * SWELL }, 0, o);
        lens.radius = radius * (lens.hy / (BOX / 2));
        return { ...lens, x: MARGIN.x + BOX / 2, y: MARGIN.top + BOX / 2, stretchX: 1, stretchY: 1, shiftX: 0 };
      },
    }));

    input.addEventListener('change', () => handle.invalidate());
    const label = input.closest('label') || wrap;
    label.addEventListener('pointerdown', (e) => { if (input.disabled || e.button !== 0) return; s.pressed = true; handle.invalidate(); });
    const up = () => { if (!s.pressed) return; s.pressed = false; handle.invalidate(); };
    window.addEventListener('pointerup', up, { passive: true });
    window.addEventListener('pointercancel', up, { passive: true });
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked');
    if (desc?.set && desc?.get) {
      Object.defineProperty(input, 'checked', {
        configurable: true,
        get() { return desc.get.call(this); },
        set(val) { desc.set.call(this, val); handle.invalidate(); },
      });
    }
  }

  function enhanceGlassButton(rt, btn, variant = 'tinted') {
    if (btn.dataset.lgGlassBtn && btn.querySelector(':scope > .lg-btn-canvas')) return;
    btn.dataset.lgGlassBtn = variant;

    const DESIGN_H = 120;
    const MARGIN = variant === 'card' ? { x: 0, top: 0, bottom: 0 } : { x: 24, top: 18, bottom: 32 };
    const canvas = document.createElement('canvas');
    canvas.className = 'lg-gl-canvas lg-btn-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    btn.prepend(canvas);

    const s = { press: { x: 0, v: 0 }, hoverX: { x: 0, v: 0 }, hoverY: { x: 0, v: 0 }, glow: { x: 0, v: 0 }, hovered: false, pressed: false, px: 0, py: 0 };

    const handle = rt.addView(canvas, () => {
      const rect = btn.getBoundingClientRect();
      if (rect.width < 12 || rect.height < 12) return { width: 2, height: 2, unit: 1, draw: () => EMPTY_LENS };
      const w = rect.width;
      const h = rect.height;
      const unit = h / DESIGN_H;
      const cw = w + MARGIN.x * 2;
      const ch = h + MARGIN.top + MARGIN.bottom;
      canvas.style.left = `${-MARGIN.x}px`;
      canvas.style.top = `${-MARGIN.top}px`;
      canvas.style.width = `${cw}px`;
      canvas.style.height = `${ch}px`;

      return {
        width: cw, height: ch, unit, cursorLight: true, fgUnderLens: -1,
        step(dt, reduced) {
          const hov = s.hovered && !btn.disabled ? 1 : 0;
          const down = s.pressed && !btn.disabled ? 1 : 0;
          if (reduced) { s.press.x = down; s.press.v = 0; s.hoverX.x = hov; s.hoverX.v = 0; s.hoverY.x = hov; s.hoverY.v = 0; s.glow.x = down; s.glow.v = 0; return false; }
          const a = stepSpring(s.press, down, PRESS.omega, PRESS.zeta, dt);
          const b = stepSpring(s.hoverX, hov, HOVER_X.omega, HOVER_X.zeta, dt);
          const c = stepSpring(s.hoverY, hov, HOVER_Y.omega, HOVER_Y.zeta, dt);
          const d = down ? stepSpring(s.glow, 1, (2 * Math.PI) / 0.24, 0.8, dt) : stepSpring(s.glow, 0, (2 * Math.PI) / 0.42, 1, dt);
          return a || b || c || d;
        },
        draw(bg, _fg, _tokens, theme) {
          const cx = MARGIN.x + w / 2;
          const cy = MARGIN.top + h / 2;
          const pc = saturate(s.press.x);
          const scP = 1 + 0.055 * s.press.x;
          const gw = (w + Math.min(w * 0.06, 6) * s.hoverX.x) * scP;
          const gh = (h + Math.min(h * 0.06, 4) * s.hoverY.x) * scP;
          const rad = variant === 'card' ? 14 : gh / 2;

          const grad = bg.createLinearGradient(cx, cy - gh / 2, cx, cy + gh / 2);
          if (variant === 'clear') {
            if (theme === 'dark') {
              grad.addColorStop(0, 'rgba(66, 72, 86, 0.84)');
              grad.addColorStop(1, 'rgba(46, 50, 60, 0.88)');
            } else {
              grad.addColorStop(0, 'rgba(255, 255, 255, 0.9)');
              grad.addColorStop(1, 'rgba(241, 244, 249, 0.9)');
            }
          } else {
            grad.addColorStop(0, '#449eff');
            grad.addColorStop(0.55, '#3291ff');
            grad.addColorStop(1, '#1d7aef');
          }
          roundRect(bg, cx - gw / 2, cy - gh / 2, gw, gh, rad);
          bg.fillStyle = grad;
          bg.fill();

          const hx = (gw / 2) / unit;
          const hy = (gh / 2) / unit;
          const shine = saturate(s.glow.x);
          const spanU = Math.min(180, Math.max(36, 0.9 * Math.max(gw, gh))) / unit;
          const light = shine > 0 ? [s.px / unit, s.py / unit, spanU, shine * (theme === 'dark' ? 0.24 : 0.34)] : [0, 0, 1, 0];

          return {
            x: cx / unit, y: cy / unit, hx, hy,
            radius: Math.min(rad / unit, hy - 0.5),
            bevel: 48, refract: lerp(8, 16, pc), mag: 0,
            disp: variant === 'clear' ? 0.1 : 0.06,
            blurCenter: 0.2, blurEdge: 1.5, frost: 0,
            rim: variant === 'clear' ? 0.65 : 0.72,
            caustic: 0.08, inner: 0.08,
            topRefl: variant === 'clear' ? 0.24 : 0.22,
            shadowOpacity: (variant === 'clear' ? 0.1 : 0.14) * lerp(0.55, 1, pc),
            shadowSoftness: 32 * lerp(0.65, 1, pc),
            shadowOffset: 20 * lerp(0.55, 1, pc),
            stretchX: 1, stretchY: 1, shiftX: 0, light,
          };
        },
      };
    });

    btn.addEventListener('pointerenter', () => { s.hovered = true; handle.invalidate(); });
    btn.addEventListener('pointerleave', () => { s.hovered = false; handle.invalidate(); });
    btn.addEventListener('pointerdown', (e) => {
      if (btn.disabled || e.button !== 0) return;
      const r = btn.getBoundingClientRect();
      s.px = e.clientX - (r.left + r.width / 2);
      s.py = e.clientY - (r.top + r.height / 2);
      s.pressed = true;
      handle.invalidate();
    });
    const up = () => { if (!s.pressed) return; s.pressed = false; handle.invalidate(); };
    window.addEventListener('pointerup', up, { passive: true });
    window.addEventListener('pointercancel', up, { passive: true });
    new ResizeObserver(() => handle.invalidate()).observe(btn);
    new MutationObserver(() => handle.invalidate()).observe(btn, { attributes: true, attributeFilter: ['disabled', 'hidden'] });
  }

  /* ═══════════════════════════════════════════════════════════════════════════
   * 6. GlassButtonGroup `reveal` (Icon-Only -> Word Reveals on Hover/Focus)
   * ═══════════════════════════════════════════════════════════════════════════ */
  function attachRevealLabel(btn, word) {
    if (!btn || btn.dataset.lgReveal) return;
    btn.dataset.lgReveal = word;
    const span = document.createElement('span');
    span.className = 'lg-reveal-word';
    span.setAttribute('aria-hidden', 'true');
    const inner = document.createElement('span');
    inner.textContent = word;
    span.appendChild(inner);
    btn.appendChild(span);
  }

  /* ═══════════════════════════════════════════════════════════════════════════
   * 7. Tactile Gel-Pull (PULL) + Out-of-Phase Wobble + GlassSearch + GlassSweep
   * ═══════════════════════════════════════════════════════════════════════════ */
  function createTactileEngine() {
    const active = new Map();
    let raf = 0;
    let last = 0;

    function ensure(el) {
      let st = active.get(el);
      if (!st) {
        st = { el, tx: { x: 0, v: 0 }, ty: { x: 0, v: 0 }, hx: { x: 0, v: 0 }, hy: { x: 0, v: 0 }, pr: { x: 0, v: 0 }, hovered: false, down: false, pullX: 0, pullY: 0, startX: 0, startY: 0, rect: null, pointerId: -1 };
        active.set(el, st);
      }
      return st;
    }

    const wake = () => { if (!raf) raf = requestAnimationFrame(stepAll); };

    function stepAll(now) {
      raf = 0;
      const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
      last = now;
      let any = false;

      for (const [el, st] of active) {
        if (!el.isConnected || !isMotionAllowed() || el.disabled) {
          el.style.removeProperty('--lg-tx'); el.style.removeProperty('--lg-ty');
          el.style.removeProperty('--lg-sx'); el.style.removeProperty('--lg-sy');
          active.delete(el);
          continue;
        }
        const rect = st.rect || el.getBoundingClientRect();
        const longer = Math.max(rect.width, rect.height, 24);
        const followOmega = (2 * Math.PI) / Math.max(0.06, PULL.follow + PULL.followPerPx * longer);
        const relOmega = (2 * Math.PI) / PULL.release;
        const relZeta = 1 - PULL.releaseBounce;

        const m1 = st.down ? stepSpring(st.tx, st.pullX, followOmega, 1, dt) : stepSpring(st.tx, 0, relOmega, relZeta, dt);
        const m2 = st.down ? stepSpring(st.ty, st.pullY, followOmega, 1, dt) : stepSpring(st.ty, 0, relOmega, relZeta, dt);
        const m3 = stepSpring(st.hx, st.hovered ? 1 : 0, HOVER_X.omega, HOVER_X.zeta, dt);
        const m4 = stepSpring(st.hy, st.hovered ? 1 : 0, HOVER_Y.omega, HOVER_Y.zeta, dt);
        const m5 = stepSpring(st.pr, st.down ? 1 : 0, PRESS.omega, PRESS.zeta, dt);

        const small = longer <= PULL.smallUntil;
        const maxStr = small ? PULL.smallStretchMax : PULL.stretchMax;
        const stretchX = Math.min(maxStr, (Math.abs(st.tx.x) / Math.max(rect.width, 24)) * PULL.stretch);
        const stretchY = Math.min(maxStr, (Math.abs(st.ty.x) / Math.max(rect.height, 24)) * PULL.stretch);

        const baseScale = 1 + 0.045 * st.pr.x;
        const sx = baseScale * (1 + 0.022 * st.hx.x) * (1 + stretchX) / Math.sqrt(1 + stretchY);
        const sy = baseScale * (1 + 0.026 * st.hy.x) * (1 + stretchY) / Math.sqrt(1 + stretchX);

        if (!m1 && !m2 && !m3 && !m4 && !m5 && !st.hovered && !st.down) {
          el.style.removeProperty('--lg-tx'); el.style.removeProperty('--lg-ty');
          el.style.removeProperty('--lg-sx'); el.style.removeProperty('--lg-sy');
          active.delete(el);
        } else {
          el.style.setProperty('--lg-tx', `${st.tx.x.toFixed(2)}px`);
          el.style.setProperty('--lg-ty', `${st.ty.x.toFixed(2)}px`);
          el.style.setProperty('--lg-sx', sx.toFixed(4));
          el.style.setProperty('--lg-sy', sy.toFixed(4));
          any = true;
        }
      }
      if (any) raf = requestAnimationFrame(stepAll);
      else last = 0;
    }

    const PULL_SELECTOR = [
      '.titlebar .glass',
      '#home-create',
      '#home-open-project',
      '#home-montage',
      '#home-local-tools .home-entry-card',
      '#project-new',
      '#scene-split-submit',
      '#import-materials',
      '#open-project',
      '#save-project',
      '#prepare-preview',
      '#export-settings-entry',
      '#start-export',
      '#panel-layout-toggle',
      '#player-play',
      '#timeline-more',
      '.lg-select-trigger',
    ].join(',');

    let heldState = null;

    document.addEventListener('pointerover', (e) => {
      if (!isMotionAllowed()) return;
      const btn = e.target.closest(PULL_SELECTOR);
      if (!btn || btn.disabled) return;
      const st = ensure(btn);
      st.hovered = true;
      st.rect = btn.getBoundingClientRect();
      wake();
    }, { passive: true });

    document.addEventListener('pointerout', (e) => {
      const btn = e.target.closest(PULL_SELECTOR);
      if (!btn || (e.relatedTarget && btn.contains(e.relatedTarget))) return;
      const st = active.get(btn);
      if (st) { st.hovered = false; wake(); }
    }, { passive: true });

    document.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !isMotionAllowed()) return;
      const btn = e.target.closest(PULL_SELECTOR);
      if (!btn || btn.disabled) return;
      const r = btn.getBoundingClientRect();
      btn.style.setProperty('--lg-press-x', `${Math.round(e.clientX - r.left)}px`);
      btn.style.setProperty('--lg-press-y', `${Math.round(e.clientY - r.top)}px`);
      btn.setAttribute('data-lg-pressed', '');

      const st = ensure(btn);
      st.down = true; st.rect = r; st.startX = e.clientX; st.startY = e.clientY; st.pullX = 0; st.pullY = 0; st.pointerId = e.pointerId;
      heldState = st;
      wake();
    }, { passive: true });

    window.addEventListener('pointermove', (e) => {
      if (heldState && e.pointerId === heldState.pointerId) {
        const r = heldState.rect;
        const longer = Math.max(r.width, r.height, 24);
        const small = longer <= PULL.smallUntil;
        const limit = small ? PULL.smallReach + PULL.smallReachPerPx * longer : Math.min(PULL.reachMax, PULL.reach + PULL.reachPerPx * longer);
        let dx = e.clientX - heldState.startX;
        let dy = e.clientY - heldState.startY;
        if (!small) {
          dx = e.clientX < r.left ? e.clientX - r.left : e.clientX > r.right ? e.clientX - r.right : dx * 0.28;
          dy = e.clientY < r.top ? e.clientY - r.top : e.clientY > r.bottom ? e.clientY - r.bottom : dy * 0.28;
        }
        heldState.pullX = rubberBand(dx, limit, PULL.resistance);
        heldState.pullY = rubberBand(dy, limit, PULL.resistance);
        wake();
      }
    }, { passive: true });

    const release = () => {
      for (const el of document.querySelectorAll('[data-lg-pressed]')) el.removeAttribute('data-lg-pressed');
      if (heldState) {
        heldState.down = false; heldState.pullX = 0; heldState.pullY = 0; heldState.pointerId = -1;
        heldState = null;
        wake();
      }
    };
    window.addEventListener('pointerup', release, { passive: true });
    window.addEventListener('pointercancel', release, { passive: true });
  }

  function bindGroupRimLight() {
    const GROUP_SEL = '.material-entry-actions, .timeline-header .track-toolbar, #player-transport, #home-local-tools, .workbench-actions .project-actions';
    let queued = false;
    let lastEvent = null;
    document.addEventListener('pointermove', (e) => {
      if (root.dataset.glass === 'off' || mqReducedMotion.matches) return;
      const group = e.target.closest(GROUP_SEL);
      if (!group) return;
      lastEvent = { group, x: e.clientX, y: e.clientY };
      if (!queued) {
        queued = true;
        requestAnimationFrame(() => {
          queued = false;
          if (!lastEvent || !lastEvent.group.isConnected) return;
          const r = lastEvent.group.getBoundingClientRect();
          lastEvent.group.style.setProperty('--lg-mx', `${Math.round(lastEvent.x - r.left)}px`);
          lastEvent.group.style.setProperty('--lg-my', `${Math.round(lastEvent.y - r.top)}px`);
        });
      }
    }, { passive: true });
  }

  function enhanceSearchBox(box) {
    if (box.dataset.lgSearch) return;
    const input = box.querySelector('input[type="search"]');
    if (!input) return;
    box.dataset.lgSearch = '1';

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'lg-search-clear';
    clearBtn.setAttribute('aria-label', '清空搜索');
    clearBtn.textContent = '×';
    box.appendChild(clearBtn);

    const sync = () => box.classList.toggle('lg-has-value', input.value.length > 0);
    input.addEventListener('input', sync);
    input.addEventListener('change', sync);
    clearBtn.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      input.value = ''; sync();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.focus();
    });
    sync();
  }

  function bindMenuStagger() {
    document.addEventListener('toggle', (e) => {
      const target = e.target;
      if (target?.matches?.('[popover]') && e.newState === 'open') {
        const items = [...target.querySelectorAll('button:not([hidden]), .menu-item')];
        items.forEach((item, idx) => item.style.setProperty('--lg-item-i', String(Math.min(idx, 10))));
      }
    }, true);
  }

  /* Subtle GlassSweep iridescent light wave when switching theme */
  function bindThemeSweep() {
    let lastTheme = root.dataset.theme;
    new MutationObserver(() => {
      const next = root.dataset.theme;
      if (!next || next === lastTheme) return;
      lastTheme = next;
      if (!isWebGLAllowed() || mqReducedMotion.matches) return;
      const existing = document.getElementById('lg-theme-sweep');
      if (existing) existing.remove();
      const wave = document.createElement('div');
      wave.id = 'lg-theme-sweep';
      wave.className = 'lg-theme-sweep';
      wave.setAttribute('aria-hidden', 'true');
      document.body.appendChild(wave);
      wave.addEventListener('animationend', () => wave.remove(), { once: true });
      setTimeout(() => wave.remove(), 650);
    }).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  }

  /* ═══════════════════════════════════════════════════════════════════════════
   * 8. Scan & Auto-Observe Dynamic Controls
   * ═══════════════════════════════════════════════════════════════════════════ */
  function init() {
    createTactileEngine();
    bindGroupRimLight();
    bindMenuStagger();
    bindThemeSweep();

    const rt = createRuntime();
    if (!rt) {
      root.dataset.lgWebgl = 'off';
      return;
    }

    function scan(scope) {
      if (!scope || scope.nodeType !== 1) return;

      for (const label of scope.querySelectorAll('label.p-switch:not([data-lg-bound])')) enhanceSwitch(rt, label);
      for (const tablist of scope.querySelectorAll('#inspector-tabs.p-segmented:not([data-lg-bound]), .timeline-header [role="tablist"]:not([data-lg-bound])')) enhanceTabs(rt, tablist, 'tablist');
      for (const views of scope.querySelectorAll('.draft-views:not([data-lg-bound])')) enhanceTabs(rt, views, 'views');
      for (const align of scope.querySelectorAll('#caption-align.caption-segments:not([data-lg-bound])')) enhanceTabs(rt, align, 'radios');
      for (const slider of scope.querySelectorAll('input[type="range"]:not([data-lg-bound]):not(#player-position):not(#track-playhead)')) {
        if (!slider.closest('.color-wheel-axis')) enhanceSlider(rt, slider);
      }
      for (const check of scope.querySelectorAll('label.check > input[type="checkbox"]:not([data-lg-bound]), #caption-guides:not([data-lg-bound]), #audio-skip:not([data-lg-bound]), #audio-fillers:not([data-lg-bound]), #audio-with-video:not([data-lg-bound])')) enhanceCheckbox(rt, check);
      for (const box of scope.querySelectorAll('.draft-search-box:not([data-lg-search]), .material-search-box:not([data-lg-search])')) enhanceSearchBox(box);

      // Upgrade all single-select dropdown menus across the app to WebGL2 GlassSelect
      // (keep #batch-reuse-filter native for the paired 1000-row benchmark harness)
      for (const sel of scope.querySelectorAll('select:not([multiple]):not([data-lg-select]):not(#batch-reuse-filter)')) {
        enhanceGlassSelect(rt, sel);
      }

      // Single-body WebGL2 GlassButtonGroups
      for (const grp of scope.querySelectorAll('.material-entry-actions')) enhanceButtonGroup(rt, grp, 'card');
      for (const grp of scope.querySelectorAll('.workbench-actions .project-actions, .timeline-header .track-toolbar')) enhanceButtonGroup(rt, grp, 'pill');

      // GlassButtonGroup `reveal` hover labels on icon-only buttons
      attachRevealLabel(scope.querySelector('#timeline-play'), '播放');
      attachRevealLabel(scope.querySelector('#track-undo'), '撤销');
      attachRevealLabel(scope.querySelector('#track-redo'), '重做');
      attachRevealLabel(scope.querySelector('#title-home'), '首页');

      // Flagship WebGL2 GlassActionButtons (with floating gooey droplet arrow!)
      const homeCreate = scope.querySelector('#home-create');
      if (homeCreate) enhanceActionButton(rt, homeCreate, 'dark-hero');
      const startExport = scope.querySelector('#start-export');
      if (startExport) enhanceActionButton(rt, startExport, 'tinted');

      // WebGL2 GlassButtons
      const homeOpen = scope.querySelector('#home-open-project');
      if (homeOpen) enhanceGlassButton(rt, homeOpen, 'clear');
      const homeMontage = scope.querySelector('#home-montage');
      if (homeMontage) enhanceGlassButton(rt, homeMontage, 'card');
    }

    scan(document.body);

    let scanQueued = false;
    new MutationObserver((records) => {
      for (const rec of records) {
        if (rec.addedNodes.length > 0 || rec.removedNodes.length > 0) {
          if (!scanQueued) {
            scanQueued = true;
            requestAnimationFrame(() => {
              scanQueued = false;
              scan(document.body);
            });
          }
          break;
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();

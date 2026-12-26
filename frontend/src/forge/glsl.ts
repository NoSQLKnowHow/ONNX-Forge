/** Shader code shared by the forge scene. */
export const NOISE = /* glsl */ `
float h31(vec3 p){ p = fract(p*vec3(.1031,.1030,.0973)); p += dot(p, p.yxz+33.33); return fract((p.x+p.y)*p.z); }
float vnoise(vec3 p){
  vec3 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(mix(h31(i),h31(i+vec3(1,0,0)),f.x),mix(h31(i+vec3(0,1,0)),h31(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h31(i+vec3(0,0,1)),h31(i+vec3(1,0,1)),f.x),mix(h31(i+vec3(0,1,1)),h31(i+vec3(1,1,1)),f.x),f.y),f.z);
}
float fbm(vec3 p){ float a=.5, s=0.; for(int i=0;i<4;i++){ s+=a*vnoise(p); p=p*2.03+vec3(1.7,9.2,3.1); a*=.5; } return s; }
`;

/** Steel colour by temperature. Every stop is a Redwood red, clay, orange or ochre, pushed into HDR as it gets hotter. */
export const HEAT_RAMP = /* glsl */ `
vec3 heatRamp(float t){
  t = clamp(t, 0., 1.15);
  vec3 c = mix(vec3(0.), vec3(.075,.007,.004), smoothstep(.04,.24,t));
  c = mix(c, vec3(.47,.028,.012), smoothstep(.22,.46,t));
  c = mix(c, vec3(1.15,.17,.02), smoothstep(.46,.66,t));
  c = mix(c, vec3(1.7,.43,.04), smoothstep(.64,.84,t));
  c = mix(c, vec3(3.0,1.38,.3), smoothstep(.84,1.12,t));
  return c;
}
`;

export const FLAME_VERT = /* glsl */ `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`;
export const FLAME_FRAG = /* glsl */ `
varying vec2 vUv; uniform float uTime, uFire, uSeed; ${NOISE}
void main(){
  vec2 p = vec2((vUv.x-.5)*2., vUv.y);
  float t = uTime*1.25 + uSeed*17.;
  float warp = fbm(vec3(p.x*2.2+uSeed, p.y*2.4 - t, t*.35)) - .47;
  float tongues = fbm(vec3((p.x+warp*.55)*4.2+uSeed*5., p.y*1.7 - t*1.55, t*.5));
  float edge = 1. - pow(abs(p.x + warp*.35*p.y), 2.6);
  float rise = p.y / (.28 + .72*uFire);
  float body = tongues*1.5 + .62 - rise*1.35;
  float a = smoothstep(.36, .98, body) * clamp(edge,0.,1.) * smoothstep(0.,.06,p.y);
  float hot = smoothstep(.62, 1.42, body);
  vec3 col = mix(vec3(.6,.075,.012), vec3(1.35,.38,.035), hot);
  col = mix(col, vec3(2.1,1.05,.25), smoothstep(.78,1.,hot));
  gl_FragColor = vec4(col*a*(.35+.65*uFire), a);
}`;

export const COAL_FRAG_PARS = /* glsl */ `uniform float uTime, uFire; varying vec3 vW; ${NOISE}`;

export const SPARK_VERT = /* glsl */ `
attribute vec3 iPos; attribute vec3 iVel; attribute vec3 iLook;
uniform vec2 uRes; varying float vT; varying vec2 vQ;
void main(){
  vT = iLook.x; vQ = position.xy;
  vec4 head = projectionMatrix*viewMatrix*vec4(iPos,1.);
  vec4 tail = projectionMatrix*viewMatrix*vec4(iPos - iVel*iLook.z,1.);
  if (iLook.x <= 0. || head.w < .1 || tail.w < .1) { gl_Position = vec4(2.,2.,2.,1.); return; }
  vec2 a = head.xy/head.w*uRes, b = tail.xy/tail.w*uRes;
  vec2 d = a-b; float l = length(d); d = l > .001 ? d/l : vec2(0.,1.);
  float w = max(iLook.y * uRes.y / head.w, 1.15); // never thinner than a pixel or so
  vec2 q = mix(b - d*w, a + d*w, position.y) + vec2(-d.y,d.x)*position.x*w;
  gl_Position = vec4(q/uRes*head.w, head.z, head.w);
}`;
export const SPARK_FRAG = /* glsl */ `
varying float vT; varying vec2 vQ; ${HEAT_RAMP}
void main(){
  float across = 1.-abs(vQ.x); float along = smoothstep(0.,.75,vQ.y)*smoothstep(1.02,.9,vQ.y);
  float a = across*across*along;
  gl_FragColor = vec4(heatRamp(.42 + vT*.72)*a*1.5, 1.);
}`;

export const EMBER_VERT = /* glsl */ `
attribute vec4 aSeed; uniform float uTime, uSize, uFire; varying float vA;
void main(){
  float life = fract(aSeed.x + uTime*(.06+.1*aSeed.y));
  vec3 p = position;
  p.y += life*(2.2+1.8*aSeed.z);
  p.x += sin(life*9.+aSeed.w*6.28)*.16 + life*(aSeed.z-.35)*1.1;
  p.z += cos(life*7.+aSeed.w*6.28)*.16 + life*1.6*aSeed.y;
  vA = smoothstep(0.,.08,life)*pow(1.-life,1.4)*(.5+.5*sin(uTime*(5.+9.*aSeed.y)+aSeed.w*20.))*uFire;
  vec4 mv = modelViewMatrix*vec4(p,1.);
  gl_Position = projectionMatrix*mv; gl_PointSize = uSize*(.5+aSeed.w)/-mv.z;
}`;
export const EMBER_FRAG = /* glsl */ `
varying float vA; void main(){ float d=length(gl_PointCoord-.5); float a=smoothstep(.5,.05,d)*vA; gl_FragColor=vec4(vec3(2.6,.72,.1)*a,1.); }`;

export const SMOKE_VERT = /* glsl */ `
attribute vec3 iPos; attribute vec4 iLook; varying vec2 vUv; varying vec4 vL;
void main(){
  vUv = uv; vL = iLook;
  vec4 mv = viewMatrix*vec4(iPos,1.);
  float c = cos(iLook.z), s = sin(iLook.z);
  mv.xy += mat2(c,-s,s,c)*position.xy*iLook.x;
  gl_Position = iLook.y <= 0. ? vec4(2.) : projectionMatrix*mv;
}`;
export const SMOKE_FRAG = /* glsl */ `
varying vec2 vUv; varying vec4 vL; uniform float uTime; uniform vec3 uCool, uWarm; ${NOISE}
void main(){
  vec2 p = vUv-.5; float d = length(p)*2.;
  float n = fbm(vec3(vUv*2.6 + vL.w*13., uTime*.22 + vL.w*7.));
  float wisp = smoothstep(.34, .78, n);
  float a = smoothstep(1., .15, d + (n-.5)*1.3) * vL.y * mix(.12, 1.15, wisp);
  gl_FragColor = vec4(mix(uCool, uWarm, clamp(vUv.x*.75+n*.35,0.,1.))*(.22+wisp*.75), a);
}`;

/** Last pass: heat shimmer, tone curve, vignette and film grain. */
export const GRADE_VERT = /* glsl */ `varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }`;
export const GRADE_FRAG = /* glsl */ `
varying vec2 vUv; uniform sampler2D tDiffuse; uniform float uTime, uPunch, uAspect, uFade; uniform vec4 uHazeA, uHazeB; ${NOISE}
float zone(vec4 h){ vec2 d = (vUv-h.xy)*vec2(uAspect,1.); d.y = d.y > 0. ? d.y*.42 : d.y*1.6; return h.w*smoothstep(h.z,0.,length(d)); }
vec3 tone(vec3 x){ // leaves midtones alone so Oracle red stays Oracle red, then rolls highlights over to white
  const float k=.62; vec3 over = max(x-k,0.); return mix(x, k + (1.-k)*(1.-exp(-over/(1.-k))), step(k,x));
}
void main(){
  float z = zone(uHazeA)+zone(uHazeB);
  vec2 wob = vec2(vnoise(vec3(vUv*vec2(26.*uAspect,26.)-vec2(0.,uTime*3.4),uTime*.9)), vnoise(vec3(vUv*vec2(26.*uAspect,26.)-vec2(4.,uTime*3.4),uTime*.9+5.)))-.5;
  vec2 uv = vUv + wob*z*.0075;
  vec2 ca = (vUv-.5)*uPunch*.0045;
  vec3 c = vec3(texture2D(tDiffuse,uv+ca).r, texture2D(tDiffuse,uv).g, texture2D(tDiffuse,uv-ca).b);
  vec2 v = vUv-.5; c *= 1.-smoothstep(.25,1.05,dot(v,v)*2.1)*.72;
  c = tone(c);
  c = mix(12.92*c, 1.055*pow(max(c,0.),vec3(1./2.4))-.055, step(.0031308,c));
  c += (h31(vec3(gl_FragCoord.xy, fract(uTime)*91.))-.5)*.026;
  gl_FragColor = vec4(c*uFade,1.);
}`;

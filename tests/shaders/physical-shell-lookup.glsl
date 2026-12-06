// Experimental GPU decoding of the physical shell atlas.
// Gas and optional deck are RGBA float textures, linear filter, no mipmaps.
// The CPU atlas baker packs adjacent slope/azimuth samples inside each tile.
// Optical depth uses a separate impact-by-shell texture, no star-angle dimension.
uniform sampler2D shellGasAtlas;
uniform sampler2D shellDeckAtlas;
uniform sampler2D shellTauAtlas;
uniform vec4 shellAtlasGrid; // impact count, slope count, azimuth count, shell count

float shellImpactCoord(float lo, float hi, float b2, bool grazing) {
  return grazing ? sqrt(clamp((b2-lo*lo)/(hi*hi-lo*lo),0.0,1.0))
    : 1.0-sqrt(clamp(1.0-b2/(lo*lo),0.0,1.0));
}
vec3 lookupShellSource(sampler2D table, float slot, float impact, float s, float a) {
  vec3 count = shellAtlasGrid.xyz;
  float i = clamp(impact,0.0,1.0)*(count.x-1.0);
  float first = floor(i), second = min(first+1.0,count.x-1.0);
  vec2 grid = vec2(count.x*count.z, shellAtlasGrid.w*4.0*count.y);
  vec2 xy = vec2((clamp(a,-1.0,1.0)*.5+.5)*(count.z-1.0)+.5,
    slot*count.y+(clamp(s,-1.0,1.0)*.5+.5)*(count.y-1.0)+.5);
  vec3 v0 = textureLod(table,(xy+vec2(first*count.z,0.0))/grid,0.0).rgb;
  vec3 v1 = textureLod(table,(xy+vec2(second*count.z,0.0))/grid,0.0).rgb;
  return mix(v0,v1,fract(i));
}
vec3 lookupShellTau(float shell, bool grazing, float impact) {
  vec2 grid = vec2(shellAtlasGrid.x,2.0*shellAtlasGrid.w);
  return textureLod(shellTauAtlas,vec2(.5+clamp(impact,0.0,1.0)*(grid.x-1.0),
    2.0*shell+(grazing?1.0:0.0)+.5)/grid,0.0).rgb;
}
vec3 segmentWeight(vec3 tau) {
  vec3 series=vec3(1.0)-tau*(.5-tau/6.0);
  return mix(series,(vec3(1.0)-exp(-tau))/max(tau,vec3(1e-6)),step(vec3(1e-3),tau));
}
void appendMixedShell(vec3 staticLight,vec3 staticTau,vec3 dynamicSource,vec3 dynamicTau,
  inout vec3 light,inout vec3 transmission) {
  vec3 tau=staticTau+dynamicTau;
  vec3 weight=segmentWeight(tau);
  light+=transmission*(staticLight*weight/segmentWeight(staticTau)+dynamicSource*weight);
  transmission*=exp(-tau);
}

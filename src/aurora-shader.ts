import { auroraWidth, auroraCurtainCount } from './aurora-field';
import { auroraIntegralLookup } from './aurora-integral';
import { auroraBands, auroraBandScales, auroraLatitudeRange, auroraMorphologies, nitrogenColor, quietOval } from './aurora-profile';

const { terrestrial: earth, giant } = auroraMorphologies;
const glsl3 = (values: readonly number[]) => values.map(x => x.toFixed(2)).join(', ');

// Requires ViewRay and the atmospheric layer uniforms declared by the host
// shader. The analytic ray-segment integrator remains shared by all species.
export const auroraShader = /* glsl */ `
    // A curtain and its height profile are locally Gaussian along a ray step.
    // Integrate their product instead of requiring a sample near every peak.
    float auroraErf(float x) {
      float t = 1.0 / (1.0 + 0.3275911 * abs(x));
      float polynomial = (((((1.061405429 * t - 1.453152027) * t + 1.421413741)
        * t - 0.284496736) * t + 0.254829592) * t);
      return sign(x) * (1.0 - polynomial * exp(-x * x));
    }

    ${auroraIntegralLookup}

    float auroraFade(float height) {
      return smoothstep(0.0, .05, height) * (1.0 - smoothstep(.88, 1.0, height));
    }

    float auroraGaussianInterval(vec2 bounds, vec2 lateral, vec2 altitude, vec2 vertical) {
      if (bounds.y <= bounds.x) return 0.0;
      // The original joint Gaussian rejects squared distance >16.
      // A single coordinate outside that support over the whole interval
      // suffices, before center/curvature, exp and integral-table work.
      vec2 l = lateral.x + lateral.y * bounds;
      vec2 v = vertical.x + vertical.y * bounds;
      vec2 guard = 1e-5 * (vec2(1.0) + abs(vec2(lateral.x, vertical.x))
        + 0.5 * abs(vec2(lateral.y, vertical.y)));
      if (min(l.x, l.y) > 4.0 + guard.x || max(l.x, l.y) < -4.0 - guard.x
        || min(v.x, v.y) > 4.0 + guard.y || max(v.x, v.y) < -4.0 - guard.y) return 0.0;
      vec2 offset = vec2(lateral.x, vertical.x);
      vec2 slope = vec2(lateral.y, vertical.y);
      float curvature = dot(slope, slope);
      float center = curvature > 1e-6 ? -dot(offset, slope) / curvature : 0.5 * (bounds.x + bounds.y);
      float nearest = clamp(center, bounds.x, bounds.y);
      vec2 closest = offset + slope * nearest;
      if (dot(closest, closest) > 16.0) return 0.0;
      // The thin fades at the layer boundaries vary slowly across most of
      // the Gaussian's energy. Evaluate them at its strongest contribution.
      float fade = auroraFade(altitude.x + altitude.y * nearest);
      if (curvature < .01) {
        vec2 middle = offset + slope * (0.5 * (bounds.x + bounds.y));
        return (bounds.y - bounds.x) * exp(-dot(middle, middle)) * fade;
      }
      float root = sqrt(curvature);
      vec2 residual = offset + slope * center;
      vec2 limits = root * (bounds - center);
      float area = auroraIntervalArea(limits);
      return 0.886226925 * area * exp(-dot(residual, residual)) * fade / root;
    }

    struct AuroraBandGeometry {
      vec2 first;
      vec2 second;
      float split;
    };

    // Every curtain has different lateral parameters but the same vertical
    // emission profile for a given species and ray step. Prepare it once.
    AuroraBandGeometry auroraBandGeometry(vec2 altitude, vec3 profile) {
      vec2 vertical = vec2(altitude.x - profile.x, altitude.y);
      if (abs(altitude.y) < 1e-5) {
        return AuroraBandGeometry(vertical / (altitude.x < profile.x ? profile.y : profile.z), vec2(0.0), .5);
      }
      float split = (profile.x - altitude.x) / altitude.y;
      float firstWidth = altitude.y > 0.0 ? profile.y : profile.z;
      float secondWidth = altitude.y > 0.0 ? profile.z : profile.y;
      if (split <= -.5) return AuroraBandGeometry(vertical / secondWidth, vec2(0.0), .5);
      if (split >= .5) return AuroraBandGeometry(vertical / firstWidth, vec2(0.0), .5);
      return AuroraBandGeometry(vertical / firstWidth, vertical / secondWidth, split);
    }

    float auroraBandColumn(vec2 lateral, vec2 altitude, AuroraBandGeometry band) {
      if (band.split >= .5) return auroraGaussianInterval(vec2(-.5, .5), lateral, altitude, band.first);
      return auroraGaussianInterval(vec2(-.5, band.split), lateral, altitude, band.first)
        + auroraGaussianInterval(vec2(band.split, .5), lateral, altitude, band.second);
    }

    float auroraLongitudeSamples(vec2 a, vec2 b) {
      // Longitude can change rapidly near the magnetic axis. Keep more
      // samples there so the local linear curtain approximation stays valid.
      float sweep = atan(abs(a.x * b.y - a.y * b.x), dot(a, b));
      return clamp(ceil(sweep * (${auroraWidth.toFixed(1)} / 6.2831853) / 2.0), 1.0, 48.0);
    }

    float auroraMinimumFootprint(vec2 start, vec2 span, float maxRadius) {
      float spanSquared = dot(span, span);
      float t = spanSquared > 0.0 ? clamp(-dot(start, span) / spanSquared, 0.0, 1.0) : 0.0;
      vec2 nearest = start + span * t;
      // Bound the dipole footprint cosine using the minimum distance to the
      // magnetic axis and the maximum radius anywhere along the segment.
      return dot(nearest, nearest) / (maxRadius * maxRadius * maxRadius);
    }

    bool mayCrossAurora(float minimumFootprint, vec4 parameters, bool hydrogen) {
      float minFootCosSquared = parameters.x * minimumFootprint;
      float bandEdge = cos(radians(max(0.0, parameters.y - (hydrogen ? ${giant.cutoff.toFixed(1)} : ${earth.cutoff.toFixed(1)}))));
      return minFootCosSquared <= bandEdge * bandEdge + 1e-5;
    }

    vec3 auroraEmission(vec3 magnetic, float radius, vec3 magneticStep, int layer) {
      vec4 parameters = layerParameters[layer];
      // Follow the dipole field line down to its footprint on the base of the curtain.
      bool hydrogen = isHydrogenAurora(layer);
      float horizontal = max(1e-6, dot(magnetic.xz, magnetic.xz));
      float footCos = sqrt(parameters.x / radius * horizontal);
      float latitudeOffset = degrees(acos(clamp(footCos, 0.0, 1.0))) - parameters.y;
      float radialStep = dot(magnetic, magneticStep);
      float latitudeStep = degrees(footCos / sqrt(max(1e-6, 1.0 - footCos * footCos))) *
        (1.5 * radialStep - dot(magnetic.xz, magneticStep.xz) / horizontal) / radius;
      if (abs(latitudeOffset) > (hydrogen ? ${giant.cutoff.toFixed(1)} : ${earth.cutoff.toFixed(1)}) + 0.5 * abs(latitudeStep)) return vec3(0.0);
      float height = (radius - parameters.x) / parameters.w;
      vec2 altitude = vec2(height, radialStep / parameters.w);
      AuroraBandGeometry primaryBand = auroraBandGeometry(altitude,
        hydrogen ? vec3(${auroraBands.hydrogen.join(', ')}) : vec3(${auroraBands.oxygenGreen.join(', ')}));
      AuroraBandGeometry redBand = primaryBand;
      AuroraBandGeometry nitrogenBand = primaryBand;
      if (!hydrogen) {
        redBand = auroraBandGeometry(altitude, vec3(${auroraBands.oxygenRed.join(', ')}));
        nitrogenBand = auroraBandGeometry(altitude, vec3(${auroraBands.nitrogen.join(', ')}));
      }
      vec3 column = vec3(0.0);
      #if ATMOSPHERE_HYDROGEN != 1
        float quiet = quietFraction[layer];
      #endif
      // The broad oval needs no longitudinal atlas. Keep the same band
      // geometry and path integral when active precipitation fades out.
      #if ATMOSPHERE_HYDROGEN != 1
        if (quiet < 1.0 && weatherReady)
      #endif
      {
        float longitude = atan(magnetic.x, magnetic.z) / 6.2831853;
        float longitudeStep = (magnetic.z * magneticStep.x - magnetic.x * magneticStep.z) /
          (6.2831853 * horizontal * radius);
        float row = weatherRows[layer] + (magnetic.y < 0.0 ? 0.5 : 1.5);
        float longitudeScale = ${auroraWidth.toFixed(1)} / weatherGrid.x;
        vec2 uv = vec2(longitude * longitudeScale + 0.5 / weatherGrid.x, row / weatherGrid.z);
        vec3 offsets = hydrogen ? vec3(${glsl3(giant.offsets)}) : vec3(${glsl3(earth.offsets)});
        vec3 strengths = hydrogen ? vec3(${giant.strengths.map(x => x.toFixed(2)).join(', ')}) : vec3(${earth.strengths.map(x => x.toFixed(2)).join(', ')});
        float diffuseWidth = hydrogen ? ${giant.diffuseWidth.toFixed(2)} : ${earth.diffuseWidth.toFixed(2)};
        float diffuseStrength = hydrogen ? ${giant.diffuseStrength.toFixed(2)} : ${earth.diffuseStrength.toFixed(2)};
        float capActivity = 0.0;
        vec2 shift = vec2(0.5 * longitudeStep * longitudeScale, 0.0);
        for (int curtain = 0; curtain < ${auroraCurtainCount}; curtain++) {
          vec2 sampleUv = uv + vec2(0.0, 2.0 * float(curtain) / weatherGrid.z);
          vec4 arc = textureLod(weatherMap, sampleUv, 0.0);
          capActivity += arc.g * strengths[curtain];
          float strength = strengths[curtain] * arc.b;
          float diffuse = strengths[curtain] * arc.g * diffuseStrength;
          // Preserve the polar contribution, but skip the two neighboring
          // atlas reads when no emission band would pass its original cutoff.
          if (strength <= .001 && diffuse <= .001
            && (hydrogen || diffuse + .09 * strength <= .001)) continue;
          float offset = latitudeOffset - offsets[curtain] - (arc.r * 2.0 - 1.0) * ${auroraLatitudeRange.toFixed(1)};
          // The two normalized atlas centers can differ by at most one.
          // Reject a curtain only when even that maximum slope cannot reach it.
          if (abs(offset) > 3.0 * diffuseWidth + 0.5 * (abs(latitudeStep) + ${(2 * auroraLatitudeRange).toFixed(1)}) + 1e-5) continue;
          // Use a symmetric secant of the moving curtain, rather than a
          // one-sided derivative, over the wider integration segment.
          float previousCenter = textureLod(weatherMap, sampleUv - shift, 0.0).r;
          float nextCenter = textureLod(weatherMap, sampleUv + shift, 0.0).r;
          float arcStep = latitudeStep - (nextCenter - previousCenter) * ${(2 * auroraLatitudeRange).toFixed(1)};
          if (abs(offset) > 3.0 * diffuseWidth + 0.5 * abs(arcStep)) continue;
          float width = (hydrogen ? ${giant.width.toFixed(2)} : ${earth.width.toFixed(2)})
            + arc.b * (hydrogen ? ${giant.widthActivity.toFixed(2)} : ${earth.widthActivity.toFixed(2)});
          vec2 lateral = vec2(offset, arcStep);
          // Sharp and diffuse bands have different widths. The wider
          // curtain rejection above is not sufficient to reject sharp bands.
          // A bound on the lateral coordinate avoids evaluating up to three
          // Gaussian columns whose original support is provably empty.
          bool sharp = abs(offset) <= 4.00001 * width + .5 * abs(arcStep)
            + 1e-5 * (1.0 + abs(offset) + .5 * abs(arcStep));
          if (hydrogen) {
            if (sharp && strength > .001) column.x += strength * auroraBandColumn(lateral / width, altitude, primaryBand);
            if (diffuse > .001) column.x += diffuse * auroraBandColumn(lateral / diffuseWidth, altitude, primaryBand);
          } else {
            if (sharp && strength > .001) {
              column.x += strength * auroraBandColumn(lateral / width, altitude, primaryBand);
              if (arc.a * arc.a * strength > .001) column.z += arc.a * arc.a * strength * auroraBandColumn(lateral / width, altitude, nitrogenBand);
            }
            // Upper oxygen emission is a broad veil, not a second sharp rim.
            if (diffuse > .001) column.x += .45 * diffuse * auroraBandColumn(lateral / diffuseWidth, altitude, primaryBand);
            if (diffuse + .09 * strength > .001) column.y += (diffuse + .09 * strength) * auroraBandColumn(lateral / diffuseWidth, altitude, redBand);
          }
        }
        // A broad, patchy polar component, especially important for giant
        // planets. Fade longitude dependence at the coordinate singularity.
        float capWidth = hydrogen ? ${giant.capWidth.toFixed(2)} : ${earth.capWidth.toFixed(2)};
        float capOffset = hydrogen ? ${giant.capOffset.toFixed(2)} : ${earth.capOffset.toFixed(2)};
        float capStrength = hydrogen ? ${giant.capStrength.toFixed(3)} : ${earth.capStrength.toFixed(3)};
        float capEnergy = capStrength * mix(.18, clamp(capActivity, 0.0, 1.0), smoothstep(.002, .025, horizontal));
        vec2 cap = vec2(latitudeOffset - capOffset, latitudeStep) / capWidth;
        column.x += capEnergy * auroraBandColumn(cap, altitude, primaryBand);
      }
      #if ATMOSPHERE_HYDROGEN != 1
        column *= 1.0 - quiet;
        if (quiet > 0.0 && abs(latitudeOffset) <= ${(4 * quietOval.width + .001).toFixed(3)} + .5 * abs(latitudeStep)) {
          // The widest supported Gaussian spans four widths on each side.
          // Reject only if the entire step misses the broad oval.
          vec2 lateral = vec2(latitudeOffset, latitudeStep) / ${quietOval.width};
          vec3 oval = vec3(auroraBandColumn(lateral, altitude, primaryBand),
            ${quietOval.red} * auroraBandColumn(lateral, altitude, redBand),
            ${quietOval.nitrogen} * auroraBandColumn(lateral, altitude, nitrogenBand));
          column += oval * (quiet * (.75 + .25 * magnetic.x));
        }
      #endif
      float scale = parameters.z / parameters.w;
      if (hydrogen) {
        return layerColors[layer] * (scale * ${auroraBandScales.hydrogen.toFixed(2)} * column.x);
      }
      return scale * (layerColors[layer] * (${auroraBandScales.oxygenGreen.toFixed(2)} * column.x)
        + upperColors[layer] * (${auroraBandScales.oxygenRed.toFixed(2)} * column.y)
        + vec3(${nitrogenColor.map(color => color.toFixed(2)).join(', ')}) * (${auroraBandScales.nitrogen.toFixed(2)} * nitrogenYield[layer] * column.z));
    }


`;

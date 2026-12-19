// The photorealistic view only consumes RailOps' existing geographic contract.
// Do not use imagery or tile geometry to create track, telemetry or measurements.
export function cityOverlays(st, geo, selected) {
  const valid = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
  const trains = st.trains.filter(t => t.match || t.id === selected).flatMap(t => {
    const coordinates = geo.lonlatOf(t);
    return valid(coordinates) ? [{ id: t.id, label: t.primary, coordinates, operator: t.operator, waiting: t.waiting, selected: t.id === selected, fitted: geo.isTrack(t.s), kmh: t.kmh }] : [];
  });
  const places = st.places.filter(p => p.match && ["hub", "station"].includes(p.kind)).flatMap(p => {
    const coordinates = geo.lonlatOf({ s: p.s, px: p.x, py: p.y });
    return valid(coordinates) ? [{ id: p.id, label: p.name, coordinates, fitted: geo.isTrack(p.s) }] : [];
  });
  return { trains, places };
}

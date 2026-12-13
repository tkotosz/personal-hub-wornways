// Made-up activities for the tests: a loop of points as a GPX file, no real person's data.

export type MadeUpActivity = {
  /** Start, UTC. */
  start: Date;
  /** Kilometres around the loop. */
  km: number;
  /** Seconds between points. */
  step?: number;
  /** Centre of the loop. */
  lat?: number;
  lon?: number;
  name?: string;
};

/** A GPX track going once around a wobbly loop at about 25 km/h. */
export function madeUpGpx({
  start,
  km,
  step = 2,
  lat = 39.57,
  lon = 2.65,
  name = 'Made-up ride',
}: MadeUpActivity): string {
  const metersPerSecond = 25 / 3.6;
  const seconds = Math.round((km * 1000) / metersPerSecond);
  const radius = (km * 1000) / (2 * Math.PI);
  const points: string[] = [];
  for (let t = 0; t <= seconds; t += step) {
    const angle = (2 * Math.PI * t) / seconds;
    const wobble = 1 + 0.15 * Math.sin(angle * 7);
    const dLat = (radius * wobble * Math.sin(angle)) / 111_320;
    const dLon = (radius * wobble * (1 - Math.cos(angle))) / (111_320 * Math.cos((lat * Math.PI) / 180));
    const time = new Date(start.getTime() + t * 1000).toISOString();
    const ele = (40 + 30 * Math.sin(angle * 3)).toFixed(1);
    points.push(
      `<trkpt lat="${(lat + dLat).toFixed(6)}" lon="${(lon + dLon).toFixed(6)}"><ele>${ele}</ele><time>${time}</time></trkpt>`,
    );
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="personal-hub-wornways tests" xmlns="http://www.topografix.com/GPX/1/1">
<trk><name>${name}</name><type>cycling</type><trkseg>
${points.join('\n')}
</trkseg></trk></gpx>
`;
}

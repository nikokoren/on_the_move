// The full view's payload, as a pure function so it can be checked offline
// against the real data (working method rule 1). Decisions S2, F1, V1.

import { STRINGS, fill } from "./strings.js";
import { PLACES } from "./places.js";
import REFERENCE_JOURNEYS from "../data/reference-journeys.json" with { type: "json" };

export const LIVE_DAYS = 14;
// A live fix this far from the stay its date implies, and within it of the previous
// home, counts as a late departure (legAt by position, not by date).
const LATE_KM = 250;        // R21: older than this is not live
const SEASON_DEG = 5;              // summer home this much further from the equator, or "staying"
const LOOK_BACK_DAYS = 60;          // how far a gap may fall back to the last known day
const MAX_LINE_POINTS = 40;         // per line; Nextbike: bare lists, ~28 bytes a point
const CYCLE_SECONDS = 15 * 60;      // "all" moves to the next species every refresh slot

export function km(a, b) {
  const r = Math.PI / 180;
  const dLat = (b[1] - a[1]) * r, dLng = (b[0] - a[0]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearing(a, b) {
  const r = Math.PI / 180;
  const y = Math.sin((b[0] - a[0]) * r) * Math.cos(b[1] * r);
  const x = Math.cos(a[1] * r) * Math.sin(b[1] * r) - Math.sin(a[1] * r) * Math.cos(b[1] * r) * Math.cos((b[0] - a[0]) * r);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

// Day of year 0..365 for a UTC date, the index the tables use.
export function doyOf(date) {
  const start = Date.UTC(date.getUTCFullYear(), 0, 1);
  return Math.floor((date.getTime() - start) / 86400000);
}

function dateOfDoy(doy, year) {
  return new Date(Date.UTC(year, 0, 1) + doy * 86400000);
}

function fmtDate(t, date, withYear) {
  return fill(withYear ? t.dayYear : t.day,
    { d: date.getUTCDate(), m: t.months[date.getUTCMonth()], y: date.getUTCFullYear() });
}

function fmtNum(n, lang, decimals = 0) {
  return Number(n).toLocaleString(lang === "de" ? "de-DE" : "en-GB",
    { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

const KM_PER_MI = 1.609344;

// A distance in the viewer's units (setting "units", owner 2026-09-29).
function fmtDist(t, km, lang, units) {
  return units === "imperial"
    ? `${fmtNum(Math.round(km / KM_PER_MI), lang)} ${t.units.mi}`
    : `${fmtNum(Math.round(km), lang)} ${t.units.km}`;
}

// Measurements in the sourced facts are written {metric|imperial}, e.g.
// "{5.6 km|3.5 mi}" or "{2.9-8.9 kg|6.5-19.8 lb}" (pipeline/species_curated.json):
// both values come from the source or are rounded from it, so an imperial source
// reads as it was written. The chosen side is formatted for the language.
// Units may be more than one word ("77 sq mi"; seen 2026-11-22, a golden eagle).
export function renderUnits(text, t, lang, units) {
  return String(text).replace(/\{([^{}|]+)\|([^{}|]+)\}/g, (all, metric, imperial) => {
    const m = (units === "imperial" ? imperial : metric).trim().match(/^([\d.]+)(?:-([\d.]+))?\s+(\S.*)$/);
    if (!m) return all;
    const num = (x) => fmtNum(Number(x), lang, (x.split(".")[1] || "").length);
    const value = m[2] ? fill(t.range, { a: num(m[1]), b: num(m[2]) }) : num(m[1]);
    return `${value} ${t.units[m[3]] || m[3]}`;
  });
}

const within = (d, from, to) => (from <= to ? d >= from && d <= to : d >= from || d <= to);
const ahead = (from, to) => (to - from + 366) % 366;

// Where the animal is in its year on day d: in a stay, or on a leg between two.
export function legAt(stays, d) {
  const n = stays.length;
  for (let i = 0; i < n; i++) {
    if (within(d, stays[i][0], stays[i][1])) {
      return { staying: true, prev: stays[(i - 1 + n) % n], here: stays[i], next: stays[(i + 1) % n] };
    }
  }
  // Travelling: the last stay that ended before d, and the next one to start after it.
  let prev = null, next = null, best = 999, bestN = 999;
  for (const s of stays) {
    const since = ahead(s[1], d), until = ahead(d, s[0]);
    if (since < best) { best = since; prev = s; }
    if (until < bestN) { bestN = until; next = s; }
  }
  return { staying: false, prev, here: null, next };
}

// The home stay that holds 15 January, or else the one whose middle lies nearest to it.
function isWinterHome(homes, stay) {
  const JAN15 = 14;
  const holding = homes.find((h) => within(JAN15, h[0], h[1]));
  if (holding) return holding === stay;
  const gap = (h) => { const mid = (h[0] + ((h[1] - h[0] + 366) % 366) / 2) % 366; const d = Math.abs(mid - JAN15); return Math.min(d, 366 - d); };
  return homes.reduce((a, b) => (gap(b) < gap(a) ? b : a)) === stay;
}
function homeStays(stays) {
  if (stays.length <= 2) return stays;
  const len = (s) => (s[1] - s[0] + 366) % 366 + 1;
  const [longest, second, ...rest] = [...stays].sort((a, b) => len(b) - len(a));
  // Two long stays can be in the same seasonal range. Prefer a stay in a
  // different latitude band when it exists (e.g. August's short stay in Denmark).
  const latGap = (a, b) => Math.abs(Math.abs(a[3]) - Math.abs(b[3]));
  const other = latGap(longest, second) < SEASON_DEG
    ? rest.find((s) => latGap(s, longest) >= SEASON_DEG && latGap(s, second) >= SEASON_DEG) || second
    : second;
  return stays.filter((s) => s === longest || s === other);
}

// The annual table takes the latest available point for each day. Select one
// historical journey before splitting its lines, and never bridge missing days
// or stitch together separate years. A journey may cross New Year's Day.
function recordedRoute(track, start, end, split) {
  const days = Array.from({ length: ahead(start, end) + 1 }, (_, i) => track[(start + i) % 366]);
  const pivot = ahead(start, split);
  let anchor = pivot;
  while (anchor > 0 && !days[anchor]) anchor--;
  if (!days[anchor]) anchor = days.findIndex(Boolean);
  if (anchor < 0) return { past: [], future: [], label: null };
  const year = days[anchor][2] - Math.floor((start + anchor) / 366);
  const past = [], future = [], years = new Set();
  for (let i = 0; i < days.length; i++) {
    const point = days[i];
    const expectedYear = year + Math.floor((start + i) / 366);
    if (!point || point[2] !== expectedYear) {
      // The 366th slot can contain a different year's leap-day table entry.
      // In a non-leap source year, 31 December already occupied slot 364.
      if ((start + i) % 366 === 365 && new Date(Date.UTC(expectedYear, 0, 366)).getUTCFullYear() !== expectedYear) continue;
      if (past.at(-1)) past.push(null);
      if (future.at(-1)) future.push(null);
      continue;
    }
    if (i <= pivot) past.push(point);
    if (i >= pivot) future.push(point);
    years.add(point[2]);
  }
  return { past, future, label: [...years].join("–") };
}

// When the arrival is missing, show the next departure only if one continuous
// stretch reaches both seasonal ranges. Scale the endpoint tolerance to the
// journey so the same check works for a short elk migration and a long flight.
function upcomingRoute(track, from, to) {
  const { future } = recordedRoute(track, from[1], to[0], from[1]);
  const gap = future.indexOf(null);
  const points = gap < 0 ? future : future.slice(0, gap);
  if (points.length < 2) return null;
  const departure = from.slice(2, 4), arrival = to.slice(2, 4);
  const first = points[0], last = points.at(-1);
  const distance = km(departure, arrival);
  if (km(first, departure) > distance / 3 || km(last, arrival) > distance / 3 ||
      km(first, last) < distance / 2) return null;
  const label = first[2] === last[2] ? String(first[2]) : `${first[2]}–${last[2]}`;
  return { points, label };
}

// Choose the most recent season start by month and day, then map the viewer's
// date onto that one recorded journey. The stored segments already omit gaps.
function referenceRoute(id, local) {
  const journeys = REFERENCE_JOURNEYS[id];
  if (!journeys) return null;
  const monthDay = local.toISOString().slice(5, 10);
  const journey = journeys.findLast((j) => j.start.slice(5) <= monthDay) || journeys.at(-1);
  const firstYear = Number(journey.start.slice(0, 4));
  const year = firstYear + Number(monthDay < journey.start.slice(5));
  const date = `${year}-${monthDay}`;
  const past = [], future = [];
  let point = null;
  for (const segment of journey.segments) {
    if (past.at(-1)) past.push(null);
    if (future.at(-1)) future.push(null);
    for (const [day, lng, lat] of segment) {
      if (day <= date) {
        point = { day, position: [lng, lat] };
        past.push(point.position);
      }
      if (day >= date) future.push([lng, lat]);
    }
  }
  const lastYear = Number(journey.end.slice(0, 4));
  const label = lastYear === firstYear ? String(firstYear) : `${firstYear}–${lastYear}`;
  const age = point ? (Date.parse(date) - Date.parse(point.day)) / 86400000 : Infinity;
  const destination = journey.arrived ? journey.segments.at(-1).at(-1).slice(1) : null;
  // Only editorially selected journeys can have connectors. Keep them out
  // of the route lines so the map can distinguish them from recorded travel.
  const gaps = journey.segments.slice(1).map((segment, i) => [
    journey.segments[i].at(-1).slice(1), segment[0].slice(1),
  ]);
  return { point, age, inSeason: date <= journey.end, destination, past, future, label, gaps };
}

function thin(pts, max) {
  if (pts.length <= max) return pts;
  const out = [];
  for (let i = 0; i < max; i++) out.push(pts[Math.round(i * (pts.length - 1) / (max - 1))]);
  return out;
}

// Longitudes continuous along a line, so a track across 180 degrees is not
// drawn the long way round the world.
function unwrap(pts, ref) {
  let last = ref;
  return pts.map(([lng, lat]) => {
    let x = lng;
    while (x - last > 180) x -= 360;
    while (x - last < -180) x += 360;
    last = x;
    return [Math.round(x * 100) / 100, Math.round(lat * 100) / 100];
  });
}

// Keep segment endpoints when thinning so the map still frames the route and
// cannot draw a shortcut across a gap. Break indices refer to the flat line.
function mapLine(points, here, reverse = false) {
  const segments = [];
  let segment = null;
  for (const point of points) {
    if (!point) { segment = null; continue; }
    if (!segment) { segment = []; segments.push(segment); }
    const last = segment.at(-1);
    if (!last || point[0] !== last[0] || point[1] !== last[1]) segment.push(point);
  }
  const interiors = segments.reduce((n, s) => n + Math.max(0, s.length - 2), 0);
  const budget = Math.max(0, MAX_LINE_POINTS - segments.reduce((n, s) => n + Math.min(2, s.length), 0));
  let seen = 0, kept = 0;
  const line = [], breaks = [];
  for (const s of segments) {
    seen += Math.max(0, s.length - 2);
    const next = interiors > budget ? Math.round(seen * budget / interiors) : seen;
    const coords = thin(s, Math.min(2, s.length) + next - kept);
    kept = next;
    if (line.length) breaks.push(line.length);
    line.push(...(reverse ? unwrap(coords.reverse(), here[0]).reverse() : unwrap(coords, here[0])));
  }
  return { line: line.length ? line : [unwrap([here], here[0])[0]], breaks: breaks.length ? breaks : undefined };
}

// Days of the year not inside any stay: the time it spends travelling.
function travelDays(stays) {
  let stayed = 0;
  for (const [from, to] of stays) stayed += (to - from + 366) % 366 + 1;
  return 366 - stayed;
}

// Seeded shuffle (mulberry32 + Fisher-Yates): the same turn always gives the
// same order, so every refresh in a cycle agrees without any stored state.
function shuffled(n, seed) {
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const idx = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return idx;
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}

// Fact n of the endless sequence for this pool: pools are shuffled per cycle,
// so every fact shows once before any repeats. Each new cycle is a fresh
// order, and its first fact is never the one the last cycle ended on.
export function factIndex(n, turn, key) {
  if (n <= 2) return turn % n;  // nothing to shuffle; alternating never repeats
  const cycle = Math.floor(turn / n), pos = turn % n;
  const order = shuffled(n, hash(key) ^ cycle);
  if (cycle > 0) {
    const before = shuffled(n, hash(key) ^ (cycle - 1));
    if (order[0] === before[n - 1]) [order[0], order[1]] = [order[1], order[0]];
  }
  return order[pos];
}

function factPool(t, lang, sp, a, units) {
  const f = a.facts;
  const days = travelDays(a.stays);
  const name = a.name || t.thisAnimal;
  return [
    // Owner-reviewed species facts, this language's short and long pools together
    // (decision R8f; every view holds 140 characters), then the animal's own numbers.
    ...((sp.facts && (sp.facts[lang] || sp.facts.en)) || []).map((x) => renderUnits(x.text, t, lang, units)),
    fill(t.facts.yearKm, { name, dist: fmtDist(t, f.yearKmMin, lang, units) }),
    fill(t.facts.span, { name, dist: fmtDist(t, f.spanKm, lang, units) }),
    a.stays.length > 1 && days >= 5 && days <= 300 ? fill(t.facts.travelDays, { name, n: days }) : null,
    ...individualFacts(t, a, lang)
  ].filter(Boolean);
}

// The animal's own record (owner, 2026-09-29): sex, when tracking ran, hatch
// year, and notes from its comment (2026-10-01); only what Movebank holds for
// it (pipeline/build_individuals.py).
function individualFacts(t, a, lang) {
  const i = a.individual || {};
  const name = a.name || t.thisAnimal;
  const ym = (s) => ({ name, month: t.monthsLong[Number(s.slice(5, 7)) - 1], year: s.slice(0, 4) });
  const out = [];
  if (i.sex === "f") out.push(fill(t.facts.female, { name }));
  if (i.sex === "m") out.push(fill(t.facts.male, { name }));
  if (i.trackedFrom) {
    const from = ym(i.trackedFrom);
    out.push(a.live || !i.trackedTo
      ? fill(t.facts.trackedSince, from)
      : fill(t.facts.trackedFromTo, { ...from, month2: ym(i.trackedTo).month, year2: ym(i.trackedTo).year }));
  }
  if (i.hatchYear) out.push(fill(i.hatchExact ? t.facts.hatched : t.facts.hatchedBy, { name, year: i.hatchYear }));
  // Hand-written notes from the record's free-text comment (pipeline/individuals_curated.json).
  for (const n of i.notes || []) out.push(n[lang] || n.en);
  return out;
}

function pickFact(t, lang, sp, a, turn, units) {
  const pool = factPool(t, lang, sp, a, units);
  return pool[factIndex(pool.length, turn, a.id)];
}

// Historical seasonal journeys use calendar dates, never annual-table indices:
// 1 March must still mean 1 March in a leap year. No look-back outside a journey.
function seasonalPoint(a, local) {
  const md = local.toISOString().slice(5, 10);
  return a.journey.points.findIndex((p) => p[0].slice(5) === md);
}

function seasonalView(sp, a, t, lang, local, turn, units, withFact) {
  const j = a.journey, i = seasonalPoint(a, local);
  if (i < 0) return null;
  const day = (p) => Date.parse(p[0] + "T12:00:00Z");
  // Stop both lines at an unrecorded gap; never join separated observations.
  let lo = i, hi = i;
  while (lo > 0 && day(j.points[lo]) - day(j.points[lo - 1]) === 86400000) lo--;
  while (hi + 1 < j.points.length && day(j.points[hi + 1]) - day(j.points[hi]) === 86400000) hi++;
  const coords = (pts) => pts.map((p) => p.slice(1, 3));
  const here = j.points[i].slice(1, 3), end = j.points.at(-1).slice(1, 3);
  const from = j.from[lang], to = j.to[lang];
  const where = fill(t.rowJourney, { from, to });
  const recorded = new Date(j.points[i][0] + "T12:00:00Z");
  const status = fill(j.points[i][3] === "i" ? t.recordedEstimate : t.recorded, { date: fmtDate(t, recorded, true) });
  const pool = [...sp.facts[lang].map((f) => renderUnits(f.text, t, lang, units)), ...individualFacts(t, a, lang)];
  const dest = hi === j.points.length - 1 && km(here, end) >= 50 ? end : null;
  const past = coords(j.points.slice(lo, i + 1)), ahead = coords(j.points.slice(i, hi + 1));
  return { state: "ok", kind: "seasonal", species: sp.names[lang], name: fill(t.named, { name: a.name }),
    status, where, short: where, focus: where, moving: i < j.points.length - 1,
    when: fill(t.recordedYear, { year: recorded.getUTCFullYear() }),
    fact: withFact ? pool[factIndex(pool.length, turn, a.id)] : "",
    toward: dest ? fill(t.toward, { place: to, dist: fmtDist(t, km(here, dest), lang, units) }) : "",
    geo: JSON.stringify({ pos: here, past: thin(past, MAX_LINE_POINTS), ahead: thin(ahead, MAX_LINE_POINTS), dest, zoom: sp.mapZoom === 3 ? undefined : sp.mapZoom,
      // Short journeys on a close-up map get a locator globe (owner, 2026-11-21); the template draws it on the full view only.
      globe: sp.globe ? 1 : undefined }) };
}

function seasonalMessage(pool, t, lang, local) {
  // An explicit seasonal-only choice remains that choice outside its season.
  const upcoming = pool.flatMap((sp) => sp.animals.map((a) => {
    const start = a.journey.start.slice(5);
    const date = new Date(`${local.getUTCFullYear()}-${start}T12:00:00Z`);
    if (start <= local.toISOString().slice(5, 10)) date.setUTCFullYear(date.getUTCFullYear() + 1);
    return { date, sp };
  })).sort((a, b) => a.date - b.date)[0];
  const multiple = pool.length > 1;
  const date = upcoming ? fill(t.day, { d: upcoming.date.getUTCDate(), m: t.monthsLong[upcoming.date.getUTCMonth()] }) : "";
  return { state: "seasonal", species: multiple ? t.seasonalTitle : upcoming?.sp.names[lang] || "", photo: "",
    status: upcoming ? fill(multiple ? t.outOfSeasonMany : t.outOfSeason, { date }) : t.noData,
    guidance: t.seasonalHelp };
}

// One animal on one day. Returns null when this animal has no position today.
function animalView(data, sp, a, t, lang, now, local, turn, lookBack = 0, units = "metric", withFact = true) {
  const places = data.places;
  // Short forms where the source name is long ("USA", "Pazifik"), and the "in"
  // form for sentences ("im Sudan"); src/places.js (owner, 2026-09-30).
  const cur = (i) => (i >= 0 && places[i] ? PLACES[places[i].en] || {} : null);
  const name = (i) => { const c = cur(i); return c ? c[lang] || places[i][lang] : t.somewhere; };
  const nameIn = (i) => { const c = cur(i); return c ? c[lang === "de" ? "inDe" : "inEn"] || `in ${name(i)}` : t.somewhereIn; };
  const lastFix = a.lastFix ? new Date(a.lastFix + "T12:00:00Z") : null;
  // Age in days must be 0..LIVE_DAYS: a fix from the viewer's future is not live
  // (the sweep caught this: every day before the snapshot counted as live).
  const age = lastFix ? (now - lastFix) / 86400000 : Infinity;
  const live = a.live && age >= -1 && age <= LIVE_DAYS;

  const reference = referenceRoute(a.id, local);
  const replay = !live && reference?.inSeason;
  if (replay && (!reference.point || reference.age > lookBack)) return null;
  // Use the last fix's day for a live card and the replayed day for a pinned
  // journey. A historical gap still gives another animal the normal first turn.
  const replayDate = replay ? new Date(reference.point.day + "T12:00:00Z") : null;
  const positionDate = replay ? new Date(local.getTime() - reference.age * 86400000) : local;
  let d = doyOf(live ? lastFix : positionDate);
  // With lookBack, a day without a position falls back to the last known day
  // before it, and says so (owner, 2026-09-29: the shrikes' tracks are blank
  // around the spring equinox; better their last position than none).
  let back = replay ? reference.age : 0;
  while (!live && !replay && !a.track[d] && back < lookBack) { d = (d - 1 + 366) % 366; back++; }
  const annualPosition = a.track[d]?.slice(0, 2);
  if (!live && !replay && !annualPosition) return null;
  const here = live ? a.lastPosition
    : replay || reference?.destination ? reference.point.position
    : annualPosition;
  if (!here) return null;
  // Legs run from home range to home range; a stopover on the way is part of the leg.
  const homes = homeStays(a.stays);
  let leg = legAt(homes, d);
  // A live animal still at the home it had usually left by this date (seen 2026-09-29:
  // the crane in Lithuania while last year's route was in Poland from that day). The
  // date's stay is then far from the fix; the leg follows the fix: still at the
  // earlier home, the date's stay next. Without this, both lines ran from the fix to
  // Poland and back (the "double line" on the owner's device).
  let late = false;
  if (live && leg.staying && km(here, [leg.here[2], leg.here[3]]) > LATE_KM && km(here, [leg.prev[2], leg.prev[3]]) <= LATE_KM) {
    leg = { staying: true, prev: leg.next, here: leg.prev, next: leg.here };
    late = true;
  }
  const stop = leg.staying ? null : a.stays.find((s) => !homes.includes(s) && within(d, s[0], s[1]));

  // Once at home, keep the completed journey through arrival. If a live fix
  // shows a late departure, show the next historical journey entirely ahead.
  const start = late ? leg.here[1] : leg.prev[1];
  const end = leg.staying && !late ? leg.here[0] : leg.next[0];
  const split = late ? start : leg.staying ? end : d;
  const route = reference || (leg.prev === leg.next && leg.here === leg.prev
    ? { past: [], future: [], label: null }
    : recordedRoute(a.track, start, end, split));
  const past = mapLine(!reference && late ? [] : route.past, here, true);
  const settled = !reference && leg.staying && !late;
  const hasPastLine = past.line.length > (past.breaks?.length ?? 0) + 1;
  const upcoming = settled && !hasPastLine && leg.here !== leg.next
    ? upcomingRoute(a.track, leg.here, leg.next) : null;
  const future = mapLine(settled ? upcoming?.points || [] : route.future, here);
  const year = upcoming?.label || route.label || a.track[d]?.[2];

  // A next home under 50 km away, or with the same name as this one, is not a journey worth
  // pointing at (seen: a blue whale "Pacific Ocean -> Pacific Ocean, 0 km").
  // Nor is one named like the place it is in now (seen: a loggerhead's pill
  // "Pacific Ocean · 691 km" while in the Pacific Ocean).
  const destination = reference ? reference.inSeason && reference.destination : [leg.next[2], leg.next[3]];
  const nextFar = destination && (!leg.staying || late) && km(here, destination) >= 50 &&
    !(leg.here && leg.here[4] === leg.next[4]) && name(leg.next[4]) !== name(late ? leg.here[4] : a.place[d]);
  const dest = nextFar ? destination : null;
  const arrive = leg.next ? dateOfDoy(leg.next[0], now.getUTCFullYear()) : null;
  const until = (s) => dateOfDoy((s[1] + 1) % 366, now.getUTCFullYear());

  const status = live
    ? [fill(t.live, { date: fmtDate(t, lastFix, true) }), route.label && fill(t.rowUsual, { year })].filter(Boolean).join(" · ")
    : fill(back ? t.usualLast : t.usual, { date: fmtDate(t, replayDate || dateOfDoy(d, now.getUTCFullYear()), false), year });
  const from = name(leg.prev[4]), to = name(leg.next[4]);
  const journey = from === to ? to : fill(reference && !reference.destination ? t.rowJourney : t.journey,
    { from, to, date: fmtDate(t, arrive, false) });
  const toward = dest ? fill(t.toward, { place: to, dist: fmtDist(t, km(here, dest), lang, units) }) : "";
  // The short forms for the multi view's list rows: where, and when (the date of
  // the last fix, or the year of the route used; D3).
  const moving = !leg.staying && !stop && from !== to;
  // Which home it is at: the one that holds mid-January is the winter range (for
  // southern wintering grounds too: the non-breeding season), the other the summer range.
  const winter = leg.staying && isWinterHome(homes, leg.here);
  // Only true seasons get the word (2026-10-01): the summer home must lie at least
  // SEASON_DEG further from the equator than the winter home. Two homes in one
  // country at the same latitude (a honey buzzard in the Central African Republic,
  // a turtle dove in Burkina Faso) say "staying" instead.
  const seasonal = homes.length === 2 && (() => {
    const w = isWinterHome(homes, homes[0]) ? homes[0] : homes[1], s = w === homes[0] ? homes[1] : homes[0];
    return Math.abs(s[3]) - Math.abs(w[3]) >= SEASON_DEG;
  })();
  const short = leg.staying ? fill(!seasonal ? t.rowStay : winter ? t.rowWinter : t.rowSummer, { in: nameIn(leg.here[4]) })
    : stop ? fill(t.rowStopover, { in: nameIn(stop[4]) })
    : moving ? fill(t.rowJourney, { from, to }) : to;
  const when = live ? fmtDate(t, lastFix, false) : fill(t.rowUsual, { year });
  // The text box and the expanded animal in the list (owner, 2026-09-30; every view
  // since 2026-10-01): the row's sentence with how long it usually stays
  // ("Wintering in Venezuela, usually until about 31 Jan"); a journey keeps its
  // line with the arrival.
  const where = leg.staying ? fill(t.focusUntil, { row: short, date: fmtDate(t, until(leg.here), false) })
    : stop ? fill(t.focusUntil, { row: short, date: fmtDate(t, until(stop), false) })
    : journey;
  const focus = where;

  const ref = here[0];
  return {
    state: "ok",
    kind: live ? "live" : "usual",
    species: sp.names[lang] || sp.names.en,
    // Individual names in quotes (owner, 2026-09-29): „Arvin“ / “Arvin”.
    name: a.name ? fill(t.named, { name: a.name }) : "",
    status,
    where,
    fact: withFact ? pickFact(t, lang, sp, a, turn, units) : "",
    toward,
    short,
    moving,
    when,
    focus,
    // Everything the map script needs, as one JSON string: Liquid prints it into
    // the script as is, the way Nextbike sends its map points.
    geo: JSON.stringify({
      pos: unwrap([here], ref)[0],
      past: past.line,
      ahead: future.line,
      pastBreaks: past.breaks,
      aheadBreaks: future.breaks,
      gaps: reference?.gaps.length ? { label: t.routeGap, lines: reference.gaps.map((gap) => unwrap(gap, ref)) } : undefined,
      replayPos: live && reference?.point ? unwrap([reference.point.position], ref)[0] : undefined,
      dest: dest ? unwrap([dest], ref)[0] : null,
      // Short annual journeys (elk, mule deer) bring their own zoom, like the
      // seasonal species; the rest keep the template's zoom 3.
      zoom: sp.mapZoom || undefined,
      globe: sp.globe ? 1 : undefined
    })
  };
}

// species: "all", one taxon, or a list of taxa (the multi select; an empty list
// means all). With more than one, they take turns, one per refresh slot.
// photoBase: where the species photos are served ("https://.../photo/"), or
// null when the viewer turned the photo off.
// layout "multi" (owner, 2026-09-29; TRMNL X only, the template decides): the
// payload also carries one short row per followed species, in the stable pool
// order, and which of them is shown in full (current). The template pages
// through the rows with its own page size.
export function buildFull(data, { species = "all", lang = "en", now = new Date(), utcOffset = 0, photoBase = null, units = "metric", layout = "single" }) {
  const t = STRINGS[lang] || STRINGS.en;
  lang = STRINGS[lang] ? lang : "en";
  const local = new Date(now.getTime() + utcOffset * 1000);
  const slot = Math.floor(now.getTime() / 1000 / CYCLE_SECONDS);

  const wanted = species === "all" ? [] : [].concat(species);
  let pool = data.species.filter((s) => wanted.includes(s.taxon));
  if (!pool.length) pool = data.species;
  const selected = pool;
  pool = pool.filter((sp) => !sp.seasonal || sp.animals.some((a) => seasonalPoint(a, local) >= 0));
  if (!pool.length) return seasonalMessage(selected, t, lang, local);
  // Slot plus day: 96 slots a day is a multiple of many pool sizes, so a device
  // refreshing at the same time every day would otherwise see the same species forever.
  const start = (slot + Math.floor(now.getTime() / 86400000)) % pool.length;
  const order = pool.map((_, i) => pool[(start + i) % pool.length]);
  // One turn per visit: every slot when following one species, once per round when
  // several take turns (each is shown once a round). The animal and its fact follow it.
  const turn = Math.floor(slot / pool.length);
  // No photo for a species without one yet (sp.photo, set by build_featured.py).
  const done = (sp, v) => ({ ...v, photo: photoBase && sp.photo ? photoBase + sp.taxon.toLowerCase().replace(/ /g, "_") + ".jpg" : "" });
  // The species' animals take turns, one per visit (owner, 2026-10-01): visit k
  // starts at animal k mod n and falls back to the others, in order, when that one
  // has no position today. Every row of the multi layout uses the same turn, so the
  // list and the animal in focus agree. Each animal counts its own visits for its
  // facts (turn / n), so its facts still rotate without repeats.
  const inTurn = (sp) => sp.animals.map((_, i) => sp.animals[(turn + i) % sp.animals.length]);
  const own = (sp) => Math.floor(turn / sp.animals.length);
  const first = (sp, lookBack, withFact) => {
    for (const a of inTurn(sp)) {
      const v = sp.seasonal ? seasonalView(sp, a, t, lang, local, own(sp), units, withFact)
        : animalView(data, sp, a, t, lang, now, local, own(sp), lookBack, units, withFact);
      if (v) return v;
    }
    return null;
  };
  const today = (sp, withFact = true) => first(sp, 0, withFact);
  // Nobody today: the last known position before the gap, in the same order.
  const before = (sp, withFact = true) => first(sp, LOOK_BACK_DAYS, withFact);
  // The next species in the pool with a position today; if none has one, the
  // next with a last known position.
  let shown = null, v = null;
  for (const sp of order) { v = today(sp); if (v) { shown = sp; break; } }
  if (!v) for (const sp of order) { v = before(sp); if (v) { shown = sp; break; } }
  if (!v) return { state: "empty", species: order[0] ? order[0].names[lang] : "", status: t.noData };
  const out = done(shown, v);
  if (layout === "multi" && pool.length > 1) {
    out.current = pool.indexOf(shown);
    out.rows = pool.map((sp) => {
      const r = sp === shown ? v : today(sp, false) || before(sp, false);
      return { species: sp.names[lang] || sp.names.en, name: r ? r.name : "", place: r ? r.short : "", moving: !!(r && r.moving), when: r ? r.when : "", r };
    });
    // The quadrant's two mini cards each draw a map: the pair holding the shown
    // species carries its map data and date; the other rows stay short.
    const pair = Math.min(out.current - (out.current % 2), out.rows.length - 2);
    // Both cards are equal (owner, 2026-09-30): each has its own map and its own date.
    out.rows = out.rows.map(({ r, ...row }, i) => (i === pair || i === pair + 1) && r ? { ...row, geo: r.geo, status: r.status } : row);
  }
  return out;
}

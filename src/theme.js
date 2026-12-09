// Dark mode for the Secret Santa pages: dark when the device asks for it, **or** when the sun is down where the
// visitor is. Many phones stay in light mode all evening, and a bright white page after dark is the thing to avoid.
//
// "Where the visitor is" comes from Cloudflare's own IP lookup (`request.cf`), which is city-level at best and needs
// no permission prompt. When it has nothing (local dev, some VPNs), the fallback is Chicago, the middle of US Central.
// The coordinates go only into the page served to that same visitor, rounded to two places (about a kilometre).
//
// The check runs in the page itself, in <head> before anything paints, and again every minute, so a page left open
// across sunset turns dark without a reload.

export const FALLBACK = { lat: 41.88, lon: -87.63 }; // Chicago

const coord = (v, max) => {
  const n = typeof v === "number" ? v : Number.parseFloat(v);
  return Number.isFinite(n) && Math.abs(n) <= max ? Math.round(n * 100) / 100 : null;
};

/** The visitor's approximate position from Cloudflare's request metadata, or the US Central fallback. */
export function whereFrom(cf) {
  const lat = coord(cf?.latitude, 90);
  const lon = coord(cf?.longitude, 180);
  return lat === null || lon === null ? { ...FALLBACK } : { lat, lon };
}

/**
 * True between sunset and sunrise at (lat, lon) at time `ms`. Low-precision solar position (good to a minute or
 * two, which is plenty for choosing colours): the sun counts as down once its centre is 0.833° below the horizon,
 * the standard sunset definition that allows for refraction and the sun's radius.
 *
 * Self-contained on purpose — its source text is what gets injected into the page.
 */
export function isNight(lat, lon, ms) {
  var rad = Math.PI / 180;
  var d = ms / 86400000 - 10957.5; // days since J2000.0 (2000-01-01 12:00 UTC)
  var g = (357.529 + 0.98560028 * d) * rad; // mean anomaly
  var q = 280.459 + 0.98564736 * d; // mean longitude, degrees
  var L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad; // ecliptic longitude
  var e = (23.439 - 0.00000036 * d) * rad; // obliquity
  var ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  var dec = Math.asin(Math.sin(e) * Math.sin(L));
  var gmst = 18.697374558 + 24.06570982441908 * d; // hours
  var ha = (gmst * 15 + lon) * rad - ra;
  var alt = Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha));
  return alt < -0.833 * rad;
}

/**
 * The <script> that sets `<html data-theme="light|dark">` and the browser's theme colour. Each page passes its own
 * theme-colour pair so the iOS status-bar tint matches its sky.
 */
export function themeScript(where, colors) {
  const cfg = JSON.stringify({ lat: where.lat, lon: where.lon, light: colors.light, dark: colors.dark });
  return `<script>(function(){var c=${cfg};var isNight=${isNight.toString()};` +
    `var mq=window.matchMedia?matchMedia("(prefers-color-scheme: dark)"):{matches:false};` +
    `function apply(){var dark=mq.matches||isNight(c.lat,c.lon,Date.now());var r=document.documentElement;` +
    `var t=dark?"dark":"light";if(r.getAttribute("data-theme")!==t)r.setAttribute("data-theme",t);` +
    `var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute("content",dark?c.dark:c.light);}` +
    `apply();if(mq.addEventListener)mq.addEventListener("change",apply);setInterval(apply,60000);` +
    `document.addEventListener("visibilitychange",apply);})();</script>`;
}

/** Puts the theme script where each page marks it: `<!--ss-theme-->`, inside <head>. */
export const MARK = "<!--ss-theme-->";
export const withTheme = (html, where, colors) => html.replace(MARK, themeScript(where, colors));

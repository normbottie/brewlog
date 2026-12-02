/* Baked-in project configuration. */
/* When true, Gemini calls go through the server's gemini-proxy,
 * which holds the API key server-side — signed-in users can render and read
 * labels without any key on their device. A personal key entered in
 * Settings still overrides this. */
export const GEMINI_PROXY = true;

/* The Brewlog server (see server/) answers on the same origin as the app.
 * An empty url means "this origin"; the key is not a secret and not checked. */
export const DEFAULT_SUPABASE = {
  url: '',
  key: 'brewlog',
};

/* Stadia Maps' "Alidade Smooth Dark" vector style, used for both the cafes
 * map and a single cafe's mini-map. Genuinely sharp at any zoom and any
 * device pixel ratio, unlike a plain raster tile source (Esri's free Dark
 * Gray Canvas has no @2x tiles, which is why it looked soft on a retina
 * screen). Get a free key at https://client.stadiamaps.com — the
 * non-commercial tier costs nothing, it just needs the key's "Allowed
 * domains" set to brewlog.norm.network (add localhost too for testing
 * locally). A blank/grey map where the pins still work means this key is
 * missing, wrong, or the domain restriction doesn't match. */
export const STADIA_API_KEY = '09890d52-b5b0-44d5-8d09-9f43ce2d8321';

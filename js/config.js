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


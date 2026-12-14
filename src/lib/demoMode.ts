/** The public demo build (the link the site sends people to) runs on the
 *  visitor's own device only: no sign-in, no server, and no credentials in the
 *  bundle. Everything that has to behave differently in that build reads this
 *  one flag. */
export const PUBLIC_DEMO = (import.meta as any).env?.VITE_PUBLIC_DEMO === '1';

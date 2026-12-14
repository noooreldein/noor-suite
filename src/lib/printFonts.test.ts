/**
 * The fonts are in the repo, and the print documents can reach them.
 *
 * Two failures this guards against, both of which shipped before:
 *   1. The family was requested from a CDN, so the desktop build, an offline machine
 *      and any network that blocks Google silently rendered system-ui.
 *   2. The print documents name the family in a window that never inherits the app's
 *      stylesheet, so printed invoices have always rendered in Tahoma.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { printFontFacesCSS } from './printFonts';
import { printHTML } from './print';

const facesCss = readFileSync('public/fonts/fonts.css', 'utf8');
const filesInCss = [...facesCss.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);

describe('the font files', () => {
  it('are in the repo, and every one fonts.css names exists', () => {
    expect(filesInCss.length).toBeGreaterThan(0);
    for (const file of filesInCss) {
      const bytes = readFileSync(`public/fonts/${file}`);
      expect(bytes.length, `${file} is empty`).toBeGreaterThan(1000);
      expect(bytes.subarray(0, 4).toString('latin1'), `${file} is not a woff2`).toBe('wOF2');
    }
  });

  it('cover the four weights the app asks for, in Arabic and Latin', () => {
    for (const weight of [400, 500, 600, 700]) {
      expect(filesInCss).toContain(`plex-arabic-${weight}.woff2`);
      expect(filesInCss).toContain(`plex-latin-${weight}.woff2`);
    }
  });

  it('ship their licences', () => {
    expect(readFileSync('public/fonts/LICENSE-IBM-Plex.txt', 'utf8')).toContain('SIL Open Font License');
    expect(readFileSync('public/fonts/LICENSE-JetBrainsMono.txt', 'utf8')).toContain('SIL Open Font License');
  });
});

describe('the print documents', () => {
  it('name every file fonts.css names, so the two cannot drift', () => {
    const printCss = printFontFacesCSS();
    for (const file of filesInCss) expect(printCss, `${file} missing from printFontFacesCSS()`).toContain(file);
  });

  it('declare the faces with absolute URLs, which a new window can fetch', () => {
    const css = printFontFacesCSS();
    expect(css).toContain('@font-face');
    expect(css).toContain("font-family:'IBM Plex Sans Arabic'");
    expect(css).toMatch(/src:url\(https?:\/\/[^)]+plex-arabic-400\.woff2\)/);
  });
});

describe('printHTML', () => {
  afterEach(() => vi.restoreAllMocks());

  it('puts the faces in the document it writes', () => {
    const written: string[] = [];
    vi.stubGlobal('window', {
      open: () => ({ document: { write: (s: string) => written.push(s), close: () => {} } }),
    });
    printHTML('t', '<p>x</p>');
    expect(written.join('')).toContain('@font-face');
    expect(written.join('')).toContain('plex-arabic-400.woff2');
  });
});

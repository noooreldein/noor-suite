/** Which failure the workspace screen is looking at. This decides the button, and a
 *  retry button that cannot work is how a person concludes the product is broken
 *  rather than the connection — so the distinction is tested, not assumed. */
import { describe, expect, it } from 'vitest';
import { isSessionError } from './Org';

describe('isSessionError', () => {
  it('reads a 401 as an ended session', () => {
    expect(isSessionError({ status: 401, message: 'invalid claim' })).toBe(true);
  });
  it('reads the auth library\'s own words as an ended session', () => {
    expect(isSessionError({ message: 'JWT expired' })).toBe(true);
    expect(isSessionError({ message: 'Auth session missing!' })).toBe(true);
  });
  it('does not mistake a network failure for a session problem', () => {
    expect(isSessionError({ message: 'TypeError: Failed to fetch' })).toBe(false);
    expect(isSessionError(new Error('500 Internal Server Error'))).toBe(false);
  });
  it('handles a failure with nothing on it', () => {
    expect(isSessionError(null)).toBe(false);
    expect(isSessionError(undefined)).toBe(false);
  });
});

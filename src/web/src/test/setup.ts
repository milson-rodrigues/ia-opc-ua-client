import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState({}, '', '/');
  try {
    if (typeof window.localStorage?.clear === 'function') {
      window.localStorage.clear();
    }
  } catch {
    // Ignore when localStorage is unavailable in Node/jsdom
  }
});

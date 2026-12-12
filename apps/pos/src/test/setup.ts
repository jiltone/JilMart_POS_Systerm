import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Remove what each test rendered before the next one starts
afterEach(() => cleanup());

// Node's BroadcastChannel keeps the test process alive; the customer display
// isn't part of these tests.
(globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = undefined;

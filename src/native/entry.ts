import { bootInjectedUi } from './inject.js';

declare const __ANTIBAR_VERSION__: string;
declare const __ANTIBAR_HASH__: string;

const version = typeof __ANTIBAR_VERSION__ === 'string' ? __ANTIBAR_VERSION__ : '2.42.0';
const hash = typeof __ANTIBAR_HASH__ === 'string' ? __ANTIBAR_HASH__ : 'dev';

if (document.body && document.head) {
  bootInjectedUi(version, hash);
} else {
  window.addEventListener('DOMContentLoaded', () => bootInjectedUi(version, hash), { once: true });
}

import type { Bridge } from '@shared/types';
import type { DetailedHTMLProps, HTMLAttributes } from 'react';

declare global {
  interface Window {
    boss: Bridge;
  }
}

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      webview: DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & { src?: string; partition?: string; allowpopups?: string };
    }
  }
}

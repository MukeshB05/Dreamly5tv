/// <reference types="vite/client" />

declare const Hls: any;
declare const shaka: any;

interface CSSStyleDeclaration {
  userDrag?: string;
}

interface Document {
  webkitFullscreenElement?: Element | null;
  mozFullScreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
  mozCancelFullScreen?: () => Promise<void> | void;
}

interface Element {
  webkitRequestFullscreen?: () => Promise<void> | void;
  mozRequestFullScreen?: () => Promise<void> | void;
}

interface ScreenOrientation {
  lock?: (orientation: string) => Promise<void>;
  unlock?: () => void;
}

interface UIEvent {
  sourceCapabilities?: {
    firesTouchEvents?: boolean;
  } | null;
}

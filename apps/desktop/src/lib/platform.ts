export const isAndroid = /\bAndroid\b/i.test(navigator.userAgent);
export const desktopFeatures = !isAndroid;
